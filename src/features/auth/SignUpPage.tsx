import * as React from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Mail } from 'lucide-react';
import { ShieldLogo } from '@/components/illustrations';
import { mediaUrl } from '@/lib/media';
import { supabase } from '@/lib/supabase';
import { useAuth } from './AuthProvider';
import { useAuthModal } from './AuthModal';
import { GoogleIcon, SocialButton } from './SocialButton';
import { oauthNotConfigured, providerEnabled, useAuthSettings } from './authSettings';

const HERO = 'https://images.unsplash.com/photo-1518780664697-55e3ad937233?auto=format&fit=crop';

/** Only same-origin paths are allowed as a post-signup destination (no open redirects). */
export function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/';
  return raw;
}

/** S06 sign-up: split layout, Google / Email buttons, hero image right. Copy per conflict #8. */
export function SignUpPage() {
  const { session, needsProfile, loading } = useAuth();
  const { open } = useAuthModal();
  const settings = useAuthSettings();
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const next = safeNext(sp.get('next'));
  const [error, setError] = React.useState<string>();
  const [busy, setBusy] = React.useState(false);

  // Already signed in (or just finished signing up): go back to where they came from.
  if (!loading && session && !needsProfile) return <Navigate to={next} replace />;

  async function google() {
    setError(undefined);
    if (providerEnabled(settings.data, 'google') === false) { setError(oauthNotConfigured('google')); return; }
    setBusy(true);
    const { error: e } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: window.location.origin + import.meta.env.BASE_URL.replace(/\/$/, '') + next } });
    if (e) { setBusy(false); setError(/not enabled|unsupported provider/i.test(e.message) ? oauthNotConfigured('google') : e.message); }
  }

  return (
    <div className="grid min-h-screen bg-white lg:grid-cols-[46fr_54fr]">
      <div className="flex flex-col px-6 py-6 sm:px-6">
        <Link to="/" aria-label="Dwello home" className="w-fit rounded focus-visible:ring-2 focus-visible:ring-primary"><ShieldLogo size={28} /></Link>
        <main className="my-auto w-full max-w-[482px] py-12 sm:ml-[51px]">
          <h1 className="text-[18px] font-medium leading-7 text-ink">Sign up</h1>
          <p className="mt-1 text-body text-ink-muted">Rent out your property with Dwello</p>
          <div className="mt-8 flex flex-col gap-4">
            <SocialButton size="lg" icon={<GoogleIcon className="h-7 w-7" />} onClick={google} loading={busy}>Sign up with Google</SocialButton>
            <SocialButton size="lg" icon={<Mail className="h-6 w-6" strokeWidth={1.5} aria-hidden />}
              onClick={() => open('Sign up with your email address. We’ll send you a 6-digit code.', { onSuccess: () => navigate(next, { replace: true }) })}>
              Sign up with Email
            </SocialButton>
          </div>
          {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
          <p className="mt-10 text-body text-ink">or <Link to={next} className="underline underline-offset-4 hover:text-primary">find a home</Link></p>
        </main>
      </div>
      <div className="sticky top-0 hidden h-screen p-6 pl-0 lg:block">
        <img src={mediaUrl(HERO, 'detail')} alt="A small house standing alone on a green hillside"
          className="h-full w-full rounded-[24px] bg-surface-band object-cover" />
      </div>
    </div>
  );
}
