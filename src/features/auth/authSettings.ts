import { useQuery } from '@tanstack/react-query';

/**
 * Which sign-in methods the Supabase project has switched on (GoTrue `GET /auth/v1/settings`).
 * Lets the UI explain "phone sign-in isn't set up yet" instead of failing after the user types.
 */
export type AuthSettings = {
  external: Partial<Record<'email' | 'phone' | 'google' | 'apple', boolean>>;
  disable_signup?: boolean;
};

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export function useAuthSettings() {
  return useQuery({
    queryKey: ['auth-settings'],
    staleTime: 10 * 60_000,
    retry: 0,
    enabled: !!url && !!anonKey,
    queryFn: async (): Promise<AuthSettings> => {
      const res = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: anonKey! } });
      if (!res.ok) throw new Error(`auth settings ${res.status}`);
      return res.json();
    },
  });
}

/** `undefined` = unknown (settings not loaded): let the attempt go through and rely on the error mapping. */
export const providerEnabled = (s: AuthSettings | undefined, p: keyof AuthSettings['external']) =>
  s ? s.external?.[p] !== false : undefined;

export const PHONE_NOT_CONFIGURED = "Phone sign-in isn't set up on Dwello yet. Please use your email address for now.";
export const oauthNotConfigured = (p: 'google' | 'apple') =>
  `${p === 'google' ? 'Google' : 'Apple'} sign-in isn't set up on Dwello yet. Please use your email address for now.`;

/** Map GoTrue errors for an unconfigured SMS provider / disabled phone auth to clear copy. */
export function authErrorMessage(raw: string, kind: 'phone' | 'email'): string {
  const m = raw.toLowerCase();
  if (kind === 'phone' && /(phone provider|sms|otp to provider|phone.*(disabled|not enabled)|phone signups|twilio|messagebird|vonage|textlocal|unsupported phone)/.test(m)) {
    return PHONE_NOT_CONFIGURED;
  }
  if (/banned/.test(m)) return "This account has been deleted, so you can't log in with it.";
  if (/rate limit|too many|for security purposes/.test(m)) return 'Too many attempts. Please wait a minute and try again.';
  if (kind === 'email' && /(error sending|smtp|magic link email)/.test(m)) return "We couldn't send the email right now. Please try again in a moment.";
  if (/signups? not allowed|signup.*disabled/.test(m)) return 'New sign-ups are paused right now. Please try again later.';
  return raw.length < 140 ? raw : 'Something went wrong. Please try again.';
}
