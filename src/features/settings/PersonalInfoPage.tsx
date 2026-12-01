import * as React from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase, unwrap, friendlyError } from '@/lib/supabase';
import { formatPhone } from '@/lib/utils';
import { Avatar, Button, FloatingInput, Skeleton } from '@/components/ui';
import { SettingsHeading } from '@/components/layout/SettingsShell';
import { useAuth } from '@/features/auth/AuthProvider';
import { authErrorMessage } from '@/features/auth/authSettings';
import { AvatarCropDialog } from './AvatarCropDialog';

type Editing = 'name' | 'email' | 'phone' | 'password' | null;

/** Underlined text action ("Change", "Edit", "Cancel", "Resend"), 44px tall hit area. */
function TextAction({ children, className = '', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...props}
      className={`inline-flex min-h-[44px] items-center whitespace-nowrap rounded text-[15px] font-medium text-ink underline underline-offset-4 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:pointer-events-none disabled:opacity-40 ${className}`}>
      {children}
    </button>
  );
}

function SaveCancel({ onCancel, saving, disabled }: { onCancel: () => void; saving?: boolean; disabled?: boolean }) {
  return (
    <div className="flex items-center gap-6">
      <Button type="submit" size="lg" className="min-w-[86px]" loading={saving} disabled={disabled}>Save</Button>
      <TextAction onClick={onCancel}>Cancel</TextAction>
    </div>
  );
}

/** S20–S23 Personal information. */
export function PersonalInfoPage() {
  const { profile, loading } = useAuth();
  const navigate = useNavigate();
  const [editing, setEditing] = React.useState<Editing>(null);
  const methods = useQuery({
    queryKey: ['me', 'auth-methods'],
    queryFn: async () => unwrap(await supabase.rpc('my_auth_methods'))?.[0] ?? null,
  });

  if (loading || !profile) {
    return <div className="space-y-6" aria-busy><Skeleton className="h-14 w-80" /><Skeleton className="h-16 w-16 rounded-full" /><Skeleton className="h-64" /></div>;
  }
  const done = () => setEditing(null);
  const row = (k: Exclude<Editing, null>) => ({
    editing: editing === k, locked: editing !== null && editing !== k, onEdit: () => setEditing(k),
  });
  const name = [profile.first_name, profile.last_name].filter(Boolean).join(' ');

  return (
    <div>
      <SettingsHeading title="Personal Information" subtitle="Manage your personal details and keep your account information up to date" />
      <AvatarRow />
      <div className="max-w-[800px] divide-y divide-[#BDBDBD]">
        <Row label="Legal name" value={name || 'Not provided'} {...row('name')}
          helper="Make sure this matches the name on your government ID">
          <NameForm onDone={done} />
        </Row>
        <Row label="Email address" action={profile.email ? 'Edit' : 'Add'} {...row('email')}
          value={profile.email ? `${profile.email} ${profile.email_verified ? '(verified)' : '(not verified)'}` : 'Not provided'}
          helper="Use an address you'll always have access to.">
          <ContactForm kind="email" current={profile.email} onDone={done} />
        </Row>
        <Row label="Phone number" action={profile.phone ? 'Edit' : 'Add'} {...row('phone')}
          value={profile.phone ? formatPhone(profile.phone) : 'Not provided'}
          helper="Use a number you'll always have access to.">
          <ContactForm kind="phone" current={profile.phone} onDone={done} />
        </Row>
        {methods.data?.has_password && (
          <Row label="Update password" value="*******" action="Update" {...row('password')}
            helper="Use at least 8 characters. You'll stay logged in on this device.">
            <PasswordForm onDone={done} />
          </Row>
        )}
      </div>
      <button type="button" onClick={() => navigate('/settings/delete-account')} disabled={editing !== null}
        className="mt-10 min-h-[44px] rounded text-[17px] text-[#C62828] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-40">
        Delete my account
      </button>
    </div>
  );
}

function Row({ label, value, helper, action = 'Edit', editing, locked, onEdit, children }: {
  label: string; value: string; helper: string; action?: string; editing: boolean; locked: boolean; onEdit: () => void; children: React.ReactNode;
}) {
  const id = `row-${label.toLowerCase().replace(/\W+/g, '-')}`;
  return (
    <section aria-labelledby={id} className="py-6 first:pt-2">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id={id} className="text-[17px] font-medium leading-6 text-ink">{label}</h2>
          <p className="mt-1 break-words text-[15px] leading-5 text-ink-muted">{editing ? helper : value}</p>
        </div>
        {!editing && <TextAction className="mr-0 sm:mr-16" disabled={locked} onClick={onEdit} aria-label={`${action} ${label.toLowerCase()}`}>{action}</TextAction>}
      </div>
      {editing && <div className="mt-5">{children}</div>}
    </section>
  );
}

function AvatarRow() {
  const { profile, userId, refresh } = useAuth();
  const input = React.useRef<HTMLInputElement>(null);
  const [file, setFile] = React.useState<File | null>(null);
  const [busy, setBusy] = React.useState(false);

  function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { toast.error('Use a JPG, PNG or WebP image.'); return; }
    if (f.size > 10 * 1024 * 1024) { toast.error('Choose an image under 10 MB.'); return; }
    setFile(f);
  }
  async function save(blob: Blob) {
    if (!userId) return;
    setBusy(true);
    try {
      const path = `${userId}/avatar-${Date.now()}.jpg`;
      const { error } = await supabase.storage.from('avatars').upload(path, blob, { upsert: true, contentType: 'image/jpeg' });
      if (error) throw error;
      unwrap(await supabase.from('profiles').update({ avatar_url: path }).eq('id', userId));
      await refresh();
      setFile(null);
      toast.success('Profile photo updated');
    } catch (err) { toast.error(friendlyError((err as Error).message)); }
    finally { setBusy(false); }
  }
  return (
    <div className="flex items-center gap-5 py-8">
      <Avatar tone="teal" first={profile?.first_name} last={profile?.last_name} src={profile?.avatar_url} size={64} />
      <TextAction onClick={() => input.current?.click()} aria-label="Change profile photo">Change</TextAction>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" tabIndex={-1} aria-hidden onChange={pick} />
      <AvatarCropDialog file={file} saving={busy} onCancel={() => setFile(null)} onConfirm={save} />
    </div>
  );
}

/** S21: one "Full name on ID" field; the server splits it into first / last name. */
function NameForm({ onDone }: { onDone: () => void }) {
  const { profile, refresh } = useAuth();
  const [value, setValue] = React.useState([profile?.first_name, profile?.last_name].filter(Boolean).join(' '));
  const [err, setErr] = React.useState<string>();
  const save = useMutation({
    mutationFn: async (full: string) => unwrap(await supabase.rpc('update_legal_name', { p_full_name: full })),
    onSuccess: async () => { await refresh(); toast.success('Legal name updated'); onDone(); },
    onError: (e) => setErr(friendlyError((e as Error).message)),
  });
  return (
    <form noValidate className="flex flex-col gap-6" onSubmit={(e) => {
      e.preventDefault();
      const v = value.trim().replace(/\s+/g, ' ');
      if (v.length < 2) { setErr('Enter your full name as it appears on your ID'); return; }
      setErr(undefined); save.mutate(v);
    }}>
      <FloatingInput id="pi-name" label="Full name on ID" autoComplete="name" autoFocus maxLength={120} className="max-w-[305px]"
        value={value} error={err} onChange={(e) => { setValue(e.target.value); setErr(undefined); }} />
      <SaveCancel onCancel={onDone} saving={save.isPending} />
    </form>
  );
}

const RESEND_SECONDS = 60;

/** Local ticking clock for the resend cooldown (a UI throttle; Supabase Auth rate-limits sends server-side). */
function useTick(active: boolean) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [active]);
  return now;
}

/**
 * S22 / S23: new address → "Send verification code" → 6-digit OTP (+ "Resend", 60 s cooldown) → Save.
 * Supabase keeps the old address on the account until verifyOtp succeeds, so nothing changes before a valid code.
 */
function ContactForm({ kind, current, onDone }: { kind: 'email' | 'phone'; current: string | null; onDone: () => void }) {
  const { refresh } = useAuth();
  const [value, setValue] = React.useState('');
  const [sentTo, setSentTo] = React.useState<string | null>(null);
  const [code, setCode] = React.useState('');
  const [cooldownUntil, setCooldownUntil] = React.useState(0);
  const now = useTick(cooldownUntil > Date.now());
  const [addrErr, setAddrErr] = React.useState<string>();
  const [codeErr, setCodeErr] = React.useState<string>();
  const [sending, setSending] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const otpRef = React.useRef<HTMLInputElement>(null);
  const wait = Math.min(RESEND_SECONDS, Math.max(0, Math.ceil((cooldownUntil - now) / 1000)));

  const normalized = () => kind === 'phone'
    ? '+91' + value.replace(/[\s-]/g, '').replace(/^(\+?91|0)(?=\d{10}$)/, '')
    : value.trim().toLowerCase();
  const validate = () => {
    const v = normalized();
    if (kind === 'phone' ? !/^\+91[6-9]\d{9}$/.test(v) : !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) {
      return kind === 'phone' ? 'Enter a valid 10-digit Indian mobile number' : 'Enter a valid email address';
    }
    if (current && v === current.toLowerCase()) return kind === 'phone' ? 'That’s already your phone number' : 'That’s already your email address';
    return undefined;
  };

  async function send(resend = false) {
    const target = resend && sentTo ? sentTo : normalized();
    if (!resend) { const e = validate(); if (e) { setAddrErr(e); return; } }
    setSending(true); setAddrErr(undefined); setCodeErr(undefined);
    const { error } = resend
      ? await supabase.auth.resend(kind === 'phone' ? { type: 'phone_change', phone: target } : { type: 'email_change', email: target })
      : await supabase.auth.updateUser(kind === 'phone' ? { phone: target } : { email: target });
    setSending(false);
    if (error) { (resend ? setCodeErr : setAddrErr)(authErrorMessage(error.message, kind)); return; }
    setSentTo(target);
    setCooldownUntil(Date.now() + RESEND_SECONDS * 1000);
    toast.success(kind === 'phone' ? `Code sent to ${formatPhone(target)}` : `Code sent to ${target}`);
    otpRef.current?.focus();
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!sentTo) { setAddrErr(kind === 'phone' ? 'Send a code to your new number first' : 'Send a code to your new address first'); return; }
    if (!/^\d{6}$/.test(code)) { setCodeErr('Enter the 6-digit code'); return; }
    setSaving(true); setCodeErr(undefined);
    const { error } = kind === 'phone'
      ? await supabase.auth.verifyOtp({ type: 'phone_change', phone: sentTo, token: code })
      : await supabase.auth.verifyOtp({ type: 'email_change', email: sentTo, token: code });
    setSaving(false);
    if (error) {
      // Supabase returns the same "expired or is invalid" error for both cases
      setCodeErr("That code didn't work or has expired. Check it, or tap Resend for a new one.");
      return;
    }
    await refresh();
    toast.success(kind === 'phone' ? 'Phone number updated and verified' : 'Email address updated and verified');
    onDone();
  }

  const label = kind === 'phone' ? 'Enter your new phone number' : 'Enter your new email address';
  return (
    <form noValidate onSubmit={save} className="flex flex-col gap-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-6">
        <FloatingInput id={`pi-${kind}`} label={label} className="sm:max-w-[305px]" autoFocus disabled={!!sentTo && wait > 0}
          prefix={kind === 'phone' ? '+91' : undefined} value={value} error={addrErr}
          type={kind === 'phone' ? 'tel' : 'email'} inputMode={kind === 'phone' ? 'numeric' : 'email'}
          autoComplete={kind === 'phone' ? 'tel-national' : 'email'} placeholder={kind === 'phone' ? '98765 43210' : 'name@example.com'}
          maxLength={kind === 'phone' ? 14 : 254}
          onChange={(e) => { setValue(kind === 'phone' ? e.target.value.replace(/[^\d\s-]/g, '') : e.target.value); setAddrErr(undefined); }} />
        <div className="sm:pt-[5px]">
          {sentTo && wait > 0
            ? <TextAction onClick={() => { setSentTo(null); setCode(''); setCooldownUntil(0); }}>Use a different {kind === 'phone' ? 'number' : 'address'}</TextAction>
            : <TextAction onClick={() => send(false)} disabled={sending}>{sending && !sentTo ? 'Sending…' : 'Send verification code'}</TextAction>}
        </div>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-6">
        <FloatingInput ref={otpRef} id={`pi-${kind}-otp`} label="Enter OTP" className="sm:max-w-[305px]" disabled={!sentTo}
          inputMode="numeric" autoComplete="one-time-code" placeholder="000000" maxLength={6} value={code} error={codeErr}
          onChange={(e) => { setCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setCodeErr(undefined); }} />
        <div className="sm:pt-[5px]" aria-live="polite">
          <TextAction onClick={() => send(true)} disabled={!sentTo || wait > 0 || sending}>
            {sentTo && wait > 0 ? `Resend in 0:${String(wait).padStart(2, '0')}` : 'Resend'}
          </TextAction>
        </div>
      </div>
      <SaveCancel onCancel={onDone} saving={saving} disabled={!sentTo || code.length !== 6} />
    </form>
  );
}

function PasswordForm({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [errs, setErrs] = React.useState<{ pw?: string; confirm?: string }>({});
  const save = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.auth.updateUser({ password: pw });
      if (error) throw new Error(/different from the old/i.test(error.message) ? 'Choose a password you haven’t used before' : friendlyError(error.message));
    },
    onSuccess: () => { toast.success('Password updated'); onDone(); },
    onError: (e) => setErrs({ pw: (e as Error).message }),
  });
  return (
    <form noValidate className="flex flex-col gap-4" onSubmit={(e) => {
      e.preventDefault();
      const next = { pw: pw.length < 8 ? 'Use at least 8 characters' : undefined, confirm: pw !== confirm ? "Passwords don't match" : undefined };
      setErrs(next);
      if (!next.pw && !next.confirm) save.mutate();
    }}>
      <FloatingInput id="pw-new" label="New password" type="password" autoComplete="new-password" autoFocus className="max-w-[305px]"
        value={pw} error={errs.pw} onChange={(e) => setPw(e.target.value)} />
      <FloatingInput id="pw-confirm" label="Confirm new password" type="password" autoComplete="new-password" className="max-w-[305px]"
        value={confirm} error={errs.confirm} onChange={(e) => setConfirm(e.target.value)} />
      <div className="mt-2"><SaveCancel onCancel={onDone} saving={save.isPending} /></div>
    </form>
  );
}
