import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';
import { TZDate } from '@date-fns/tz';
import { format, formatDistanceToNowStrict } from 'date-fns';

// Teach tailwind-merge our custom tokens. Without this, `text-body`/`text-h3` (font sizes) are
// mistaken for text *colours* and silently drop e.g. `text-white` on primary buttons.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['display', 'h2', 'h3', 'body'] }],
      rounded: [{ rounded: ['card', 'input', 'modal', 'img'] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const IST = 'Asia/Kolkata';
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const num = new Intl.NumberFormat('en-IN');

/** ₹1,00,000 */
export const formatINR = (n: number | null | undefined) => (n == null ? '—' : inr.format(n));
/** ₹35,000/month */
export const formatRent = (n: number | null | undefined) => (n == null ? '—' : `${inr.format(n)}/month`);
export const formatNumber = (n: number | null | undefined) => (n == null ? '—' : num.format(n));

/** Date in IST regardless of the viewer's device timezone. */
export const toIST = (d: string | number | Date) => new TZDate(new Date(d).getTime(), IST);
export const formatIST = (d: string | number | Date | null | undefined, pattern = 'EEE, d MMM · h:mm a') =>
  d == null ? '—' : format(toIST(d), pattern);
export const relativeTime = (d: string | Date) => formatDistanceToNowStrict(new Date(d), { addSuffix: true });

/** Build an IST wall-clock instant: istInstant('2026-12-02', 11, 30) → Date */
export function istInstant(isoDate: string, hours: number, minutes = 0): Date {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(new TZDate(y, m - 1, d, hours, minutes, 0, IST).getTime());
}
/** today's date (yyyy-MM-dd) in IST */
export const todayIST = () => format(toIST(Date.now()), 'yyyy-MM-dd');

export const FURNISHING_LABEL = { FULLY: 'Fully furnished', SEMI: 'Semi furnished', UNFURNISHED: 'Unfurnished' } as const;
export const PROPERTY_TYPE_LABEL = { HOME: 'Home', FLAT: 'Flat', SHARED: 'Shared' } as const;

/** "2 BHK · 1,200 sq.ft · Fully furnished" */
export function listingMeta(l: { bhk?: number | null; area_sqft?: number | null; furnishing?: keyof typeof FURNISHING_LABEL | null; property_type?: string | null }) {
  return [
    l.bhk ? `${l.bhk} BHK` : l.property_type === 'SHARED' ? 'Shared rooms' : null,
    l.area_sqft ? `${formatNumber(l.area_sqft)} sq.ft` : null,
    l.furnishing ? FURNISHING_LABEL[l.furnishing] : null,
  ].filter(Boolean).join(' · ');
}

export const initials = (first?: string | null, last?: string | null) =>
  `${(first ?? '').charAt(0)}${(last ?? '').charAt(0)}`.toUpperCase() || '?';

/** Random idempotency key for RPCs that need one (accept_lead, admin_credit_wallet). */
export const newIdempotencyKey = () => crypto.randomUUID();

/** "+919818607978" → "+91-9818607978" (S20). */
export function formatPhone(p: string | null | undefined) {
  if (!p) return '';
  const m = p.replace(/[\s-]/g, '').match(/^\+91(\d{10})$/);
  return m ? `+91-${m[1]}` : p;
}
