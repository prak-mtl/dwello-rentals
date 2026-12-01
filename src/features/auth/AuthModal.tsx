import * as React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { subYears, format, isValid, parseISO } from 'date-fns';

import { supabase, friendlyError } from '@/lib/supabase';
import { Button, Dialog, DialogContent, Input } from '@/components/ui';
import { useAuth } from './AuthProvider';
import { AppleIcon, GoogleIcon, SocialButton } from './SocialButton';
import { authErrorMessage, oauthNotConfigured, PHONE_NOT_CONFIGURED, providerEnabled, useAuthSettings } from './authSettings';

/**
 * S15 auth: "Log in or sign up" → "Confirm it's you" (6-digit OTP) → "Let's create your account".
 * Phone OTP (India, +91) or email OTP via Supabase Auth; Google / Apple via OAuth.
 * The modal never navigates: the user stays on the page they were on, and the action that
 * prompted it (e.g. favouriting) resumes via `onSuccess`.
 */
type Step = 'identify' | 'otp' | 'profile';
type Target = { kind: 'phone' | 'email'; value: string };
export type OpenAuthOptions = { onSuccess?: () => void };
type AuthModalCtx = { open: (reason?: string, opts?: OpenAuthOptions) => void };
const Ctx = React.createContext<AuthModalCtx>({ open: () => {} });
export const useAuthModal = () => React.useContext(Ctx);

const DEFAULT_SUBTITLE = "Discover homes you'll love, save your favourites, and connect with listers.";
const RESEND_SECONDS = 30;

export function AuthModalProvider({ children }: { children: React.ReactNode }) {
  const { session, needsProfile } = useAuth();
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState<string>();
  const pending = React.useRef<OpenAuthOptions['onSuccess']>();
  // A signed-in user who hasn't finished their profile (e.g. first Google sign-in) always sees step 3.
  const forceProfile = !!session && needsProfile;

  const ctx = React.useMemo<AuthModalCtx>(() => ({
    open: (r, opts) => { setReason(r); pending.current = opts?.onSuccess; setOpen(true); },
  }), []);

  const done = React.useCallback(() => {
    setOpen(false);
    const cb = pending.current;
    pending.current = undefined;
    // Let the auth state + RLS-scoped queries settle before resuming the action.
    if (cb) setTimeout(cb, 0);
  }, []);

  return (
    <Ctx.Provider value={ctx}>
      {children}
      <AuthDialog open={open || forceProfile}
        onOpenChange={(o) => { if (!forceProfile) { setOpen(o); if (!o) pending.current = undefined; } }}
        reason={reason} initialStep={forceProfile ? 'profile' : 'identify'} forced={forceProfile} onDone={done} />
    </Ctx.Provider>
  );
}

const PHONE_RE = /^(?:\+?91)?[6-9]\d{9}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const normalisePhone = (v: string) => v.replace(/[\s()-]/g, '').replace(/^0/, '');

const identifySchema = z.object({
  identifier: z.string().trim().min(1, 'Enter a phone number or email').refine(
    (v) => EMAIL_RE.test(v) || PHONE_RE.test(normalisePhone(v)),
    'Enter a valid 10-digit Indian mobile number or an email address'),
});

const maxDob = () => format(subYears(new Date(), 18), 'yyyy-MM-dd');
const profileSchema = z.object({
  first_name: z.string().trim().min(1, 'Enter your first name').max(60, 'Keep it under 60 characters'),
  last_name: z.string().trim().min(1, 'Enter your last name').max(60, 'Keep it under 60 characters'),
  date_of_birth: z.string().min(1, 'Enter your date of birth')
    .refine((v) => isValid(parseISO(v)), 'Enter a valid date')
    .refine((v) => v >= '1900-01-01', 'Enter a valid date')
    .refine((v) => v <= maxDob(), 'You must be at least 18 to use Dwello'),
});

/** "+91 98765 43210" */
const prettyTarget = (t: Target) => (t.kind === 'phone' ? `+91 ${t.value.slice(3, 8)} ${t.value.slice(8)}` : t.value);

function AuthDialog({ open, onOpenChange, reason, initialStep, forced, onDone }: {
  open: boolean; onOpenChange: (o: boolean) => void; reason?: string; initialStep: Step; forced: boolean; onDone: () => void;
}) {
  const { refresh, signOut } = useAuth();
  const settings = useAuthSettings();
  const [step, setStep] = React.useState<Step>(initialStep);
  const [target, setTarget] = React.useState<Target | null>(null);
  const [otp, setOtp] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [otpError, setOtpError] = React.useState<string>();
  const [oauthError, setOauthError] = React.useState<string>();
  const [oauthBusy, setOauthBusy] = React.useState<'google' | 'apple' | null>(null);
  const [cooldown, setCooldown] = React.useState(0);

  const idForm = useForm<z.infer<typeof identifySchema>>({ resolver: zodResolver(identifySchema), defaultValues: { identifier: '' } });
  const profileForm = useForm<z.infer<typeof profileSchema>>({ resolver: zodResolver(profileSchema), defaultValues: { first_name: '', last_name: '', date_of_birth: '' } });

  React.useEffect(() => {
    if (!open) return;
    setStep(initialStep); setOtpError(undefined); setOauthError(undefined); setOauthBusy(null);
  }, [open, initialStep]);
  React.useEffect(() => {
    if (cooldown <= 0) return;
    const id = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);

  async function sendCode(t: Target) {
    if (t.kind === 'phone' && providerEnabled(settings.data, 'phone') === false) throw new Error(PHONE_NOT_CONFIGURED);
    const { error } = t.kind === 'phone'
      ? await supabase.auth.signInWithOtp({ phone: t.value, options: { channel: 'sms' } })
      // emailRedirectTo: if the email carries a link (default template), it must return to this page.
      // Without it GoTrue falls back to the Referer, which browsers trim to the bare origin, so on
      // GitHub Pages (served under /dwello-rentals/) the link landed on prak-mtl.github.io/ (a 404).
      : await supabase.auth.signInWithOtp({ email: t.value, options: { shouldCreateUser: true, emailRedirectTo: window.location.href } });
    if (error) throw new Error(authErrorMessage(error.message, t.kind));
    setCooldown(RESEND_SECONDS);
  }

  const onIdentify = idForm.handleSubmit(async ({ identifier }) => {
    const v = identifier.trim();
    const t: Target = v.includes('@') ? { kind: 'email', value: v.toLowerCase() }
      : { kind: 'phone', value: '+91' + normalisePhone(v).replace(/^\+?91(?=\d{10}$)/, '') };
    setBusy(true);
    try { await sendCode(t); setTarget(t); setOtp(''); setOtpError(undefined); setStep('otp'); }
    catch (e) { idForm.setError('identifier', { message: (e as Error).message }); }
    finally { setBusy(false); }
  });

  async function onVerify(e: React.FormEvent) {
    e.preventDefault();
    if (!target) return;
    if (!/^\d{6}$/.test(otp)) { setOtpError('Enter the 6-digit code'); return; }
    setBusy(true); setOtpError(undefined);
    const { data, error } = target.kind === 'phone'
      ? await supabase.auth.verifyOtp({ phone: target.value, token: otp, type: 'sms' })
      : await supabase.auth.verifyOtp({ email: target.value, token: otp, type: 'email' });
    if (error || !data.user) {
      setBusy(false);
      const m = error?.message ?? '';
      setOtpError(/banned/i.test(m) ? authErrorMessage(m, target.kind)
        : /expired/i.test(m) ? 'That code has expired. Send a new code and try again.' : "That code didn't work. Check it and try again.");
      return;
    }
    const { data: prof } = await supabase.from('profiles').select('first_name').eq('id', data.user.id).maybeSingle();
    await refresh();
    setBusy(false);
    if (!prof?.first_name) { setStep('profile'); return; }
    toast.success(`Welcome back, ${prof.first_name}`);
    onDone();
  }

  async function resend() {
    if (!target || cooldown > 0) return;
    try { await sendCode(target); setOtp(''); setOtpError(undefined); toast.success('New code sent'); }
    catch (e) { setOtpError((e as Error).message); }
  }

  const onProfile = profileForm.handleSubmit(async (v) => {
    setBusy(true);
    const { error } = await supabase.rpc('complete_signup', { p_first_name: v.first_name.trim(), p_last_name: v.last_name.trim(), p_dob: v.date_of_birth });
    if (error) { setBusy(false); toast.error(friendlyError(error.message)); return; }
    await refresh();
    setBusy(false);
    toast.success(`Welcome to Dwello, ${v.first_name.trim()}`);
    onDone();
  });

  async function oauth(provider: 'google' | 'apple') {
    setOauthError(undefined);
    if (providerEnabled(settings.data, provider) === false) { setOauthError(oauthNotConfigured(provider)); return; }
    setOauthBusy(provider);
    // Returns to this exact URL (path + search filters) after the provider round-trip.
    const { error } = await supabase.auth.signInWithOAuth({ provider, options: { redirectTo: window.location.href } });
    if (error) { setOauthBusy(null); setOauthError(/not enabled|unsupported provider/i.test(error.message) ? oauthNotConfigured(provider) : error.message); }
  }

  const title = step === 'identify' ? 'Log in or sign up' : step === 'otp' ? "Confirm it's you" : "Let's create your account";
  const subtitle = step === 'identify' ? (reason ?? DEFAULT_SUBTITLE)
    : step === 'otp' && target ? <>We sent a code to <span className="text-ink">{prettyTarget(target)}</span></>
    : 'This information helps us set up your account so you can find a home or list a property.';
  const idError = idForm.formState.errors.identifier?.message;
  const pe = profileForm.formState.errors;
  const phoneOff = providerEnabled(settings.data, 'phone') === false;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} subtitle={subtitle} size="sm" layout="centered"
        onInteractOutside={(e) => { if (forced) e.preventDefault(); }} onEscapeKeyDown={(e) => { if (forced) e.preventDefault(); }}>
        {step === 'identify' && (
          <form onSubmit={onIdentify} className="flex flex-col px-6 pb-8 pt-5 sm:px-8" noValidate>
            <label htmlFor="auth-identifier" className="sr-only">Phone number or email</label>
            <Input id="auth-identifier" autoComplete="username" inputMode="email" autoFocus placeholder="Phone number or email"
              aria-invalid={!!idError} aria-describedby={idError ? 'auth-identifier-error' : phoneOff ? 'auth-identifier-hint' : undefined}
              {...idForm.register('identifier')} />
            {idError ? <p id="auth-identifier-error" role="alert" className="mt-1.5 text-xs text-danger">{idError}</p>
              : phoneOff ? <p id="auth-identifier-hint" className="mt-1.5 text-xs text-ink-muted">Phone sign-in is coming soon. Use your email for now.</p> : null}
            <Button type="submit" size="lg" loading={busy} className="mt-5 w-full">Continue</Button>
            <div className="my-5 flex items-center gap-3 text-xs text-ink-muted" aria-hidden><span className="h-px flex-1 bg-line" />OR<span className="h-px flex-1 bg-line" /></div>
            <div className="flex flex-col gap-3">
              <SocialButton icon={<GoogleIcon />} onClick={() => oauth('google')} loading={oauthBusy === 'google'} disabled={!!oauthBusy}>Continue with Google</SocialButton>
              <SocialButton icon={<AppleIcon />} onClick={() => oauth('apple')} loading={oauthBusy === 'apple'} disabled={!!oauthBusy}>Continue with Apple</SocialButton>
            </div>
            {oauthError && <p role="alert" className="mt-3 text-center text-xs text-danger">{oauthError}</p>}
          </form>
        )}

        {step === 'otp' && target && (
          <form onSubmit={onVerify} className="flex flex-col px-6 pb-8 pt-5 sm:px-8" noValidate>
            <label htmlFor="auth-otp" className="sr-only">6-digit code</label>
            <Input id="auth-otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} autoFocus placeholder="Enter code"
              aria-invalid={!!otpError} aria-describedby={otpError ? 'auth-otp-error' : undefined}
              className={otp ? 'tracking-[0.4em]' : undefined}
              onChange={(e) => { setOtp(e.target.value.replace(/\D/g, '').slice(0, 6)); setOtpError(undefined); }} />
            {otpError && <p id="auth-otp-error" role="alert" className="mt-1.5 text-xs text-danger">{otpError}</p>}
            <Button type="submit" size="lg" loading={busy} disabled={otp.length !== 6 && !busy} className="mt-5 w-full">Continue</Button>
            <p className="mt-5 text-center text-sm text-ink" aria-live="polite">
              Didn't get it?{' '}
              {cooldown > 0 ? (
                <span className="text-ink-muted">Send a new code in 0:{String(cooldown).padStart(2, '0')}</span>
              ) : (
                <button type="button" onClick={resend} className="font-medium underline underline-offset-2 hover:text-primary focus-visible:rounded focus-visible:ring-2 focus-visible:ring-primary">
                  Send a new code
                </button>
              )}
            </p>
            <button type="button" onClick={() => { setStep('identify'); setOtpError(undefined); }}
              className="mx-auto mt-2 min-h-[44px] text-xs text-ink-muted underline-offset-2 hover:underline">
              Use a different {target.kind === 'phone' ? 'number' : 'email'}
            </button>
          </form>
        )}

        {step === 'profile' && (
          <form onSubmit={onProfile} className="flex flex-col gap-3 px-6 pb-8 pt-5 sm:px-8" noValidate>
            <ProfileInput id="first_name" label="First name" autoComplete="given-name" error={pe.first_name?.message} {...profileForm.register('first_name')} />
            <ProfileInput id="last_name" label="Last name" autoComplete="family-name" error={pe.last_name?.message} {...profileForm.register('last_name')} />
            <DobInput error={pe.date_of_birth?.message} {...profileForm.register('date_of_birth')} />
            <Button type="submit" size="lg" loading={busy} className="mt-3 w-full">Agree and continue</Button>
            <p className="mt-2 text-xs leading-5 text-ink">
              By creating an account, you agree to our <span className="underline underline-offset-2">Terms of Service</span> and
              acknowledge our <span className="underline underline-offset-2">Privacy Policy</span>. Dwello never shares your phone number
              or email until 4 hours before a confirmed visit.
            </p>
            {forced && (
              <button type="button" onClick={() => signOut()} className="mx-auto min-h-[44px] text-xs text-ink-muted underline-offset-2 hover:underline">
                Not you? Log out
              </button>
            )}
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

type ProfileInputProps = React.InputHTMLAttributes<HTMLInputElement> & { id: string; label: string; error?: string };
const ProfileInput = React.forwardRef<HTMLInputElement, ProfileInputProps>(({ id, label, error, ...props }, ref) => (
  <div>
    <label htmlFor={id} className="sr-only">{label}</label>
    <Input ref={ref} id={id} placeholder={label} aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined} {...props} />
    {error && <p id={`${id}-error`} role="alert" className="mt-1.5 text-xs text-danger">{error}</p>}
  </div>
));
ProfileInput.displayName = 'ProfileInput';

/** Shows a "Date of birth" placeholder (S15) and switches to the native date picker on focus. */
const DobInput = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & { error?: string }>(
  ({ error, onBlur, onFocus, ...props }, ref) => {
    const [asDate, setAsDate] = React.useState(false);
    return (
      <div>
        <label htmlFor="dob" className="sr-only">Date of birth</label>
        <Input ref={ref} id="dob" type={asDate ? 'date' : 'text'} placeholder="Date of birth" autoComplete="bday"
          min="1900-01-01" max={maxDob()} aria-invalid={!!error} aria-describedby={error ? 'dob-error' : 'dob-hint'}
          onFocus={(e) => { setAsDate(true); onFocus?.(e); }}
          onBlur={(e) => { if (!e.target.value) setAsDate(false); onBlur?.(e); }}
          {...props} />
        {error ? <p id="dob-error" role="alert" className="mt-1.5 text-xs text-danger">{error}</p>
          : <p id="dob-hint" className="sr-only">You need to be at least 18. Other people won't see your birthday.</p>}
      </div>
    );
  });
DobInput.displayName = 'DobInput';
