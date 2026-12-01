import { Bell, CalendarCheck, CalendarX, Camera, Flag, Home, Inbox, KeyRound, UserCheck, Wallet, type LucideIcon } from 'lucide-react';
import { formatIST } from '@/lib/utils';

type P = Record<string, unknown>;
export type NotifyMeta = {
  icon: LucideIcon;
  title: (p: P) => string;
  body?: (p: P) => string | null;
  /** In-app destination; `thread` opens the Messages drawer instead. */
  href: (p: P) => string | { thread: string };
};
const when = (v: unknown) => (typeof v === 'string' ? formatIST(v, "EEE d MMM, h:mm a") : null);

/** In-app bell + toast copy. NEW_MESSAGE is handled by the Messages drawer and never shown here. */
export const NOTIFY: Record<string, NotifyMeta> = {
  LEAD_OFFERED: {
    icon: Inbox,
    title: (p) => (p.lead_type === 'HOUSE_OWNER_LEAD' ? 'New owner lead offered to you' : 'New lead offered to you'),
    body: (p) => `${p.listing_title ? `${p.listing_title}. ` : ''}Respond before the timer runs out.`,
    href: () => '/broker',
  },
  REQUEST_OFFERED: {
    icon: Camera, title: () => 'New on-site request',
    body: (p) => `${p.locality ? `In ${p.locality}. ` : ''}Accept or pass before it moves to the next creator.`,
    href: () => '/creator',
  },
  AGENT_ASSIGNED: {
    icon: UserCheck, title: () => 'An agent accepted your visit request',
    body: () => 'They’ll confirm the visit time with you.',
    href: (p) => (typeof p.thread_id === 'string' ? { thread: p.thread_id } : '/calendar'),
  },
  AGENT_ASSIGNED_TO_LISTING: { icon: UserCheck, title: () => 'An agent is now handling your listing', href: () => '/owner' },
  CREATOR_ASSIGNED: {
    icon: Camera, title: () => 'A content creator accepted your request',
    body: (p) => (when(p.onsite_at) ? `On-site visit: ${when(p.onsite_at)}` : null), href: () => '/owner',
  },
  VISIT_REQUESTED: {
    icon: CalendarCheck, title: () => 'A tenant asked to visit your home',
    body: (p) => (when(p.visit_at) ? `${when(p.visit_at)}. Confirm the time in your calendar.` : 'Confirm the time in your calendar.'),
    href: () => '/calendar',
  },
  VISIT_SCHEDULED: {
    icon: CalendarCheck, title: () => 'Visit scheduled',
    body: (p) => [when(p.visit_at), typeof p.visitor_summary === 'string' ? p.visitor_summary : null].filter(Boolean).join(' · ') || null,
    href: () => '/calendar',
  },
  VISIT_CANCELLED: {
    icon: CalendarX, title: () => 'A visit was cancelled',
    body: (p) => (p.reason === 'agent_left' ? 'The agent is no longer on Dwello.' : null), href: () => '/calendar',
  },
  CONTACT_UNLOCKED: {
    icon: KeyRound, title: () => 'Contact details are unlocked',
    body: (p) => (when(p.visit_at) ? `For your visit on ${when(p.visit_at)}` : null), href: () => '/calendar',
  },
  LISTING_PUBLISHED: { icon: Home, title: () => 'Your listing is live on Dwello', body: (p) => (typeof p.title === 'string' ? p.title : null), href: () => '/owner' },
  LISTING_DEACTIVATED: { icon: Home, title: () => 'Dwello marked one of your listings unavailable following a report', href: () => '/owner' },
  LISTING_NO_LONGER_AVAILABLE: {
    icon: Home, title: () => 'A home you asked about is no longer available',
    href: (p) => (typeof p.listing_id === 'string' ? `/listing/${p.listing_id}` : '/'),
  },
  WALLET_CREDITED: { icon: Wallet, title: (p) => (p.tokens ? `${p.tokens} tokens added to your wallet` : 'Tokens were added to your wallet'), href: () => '/broker/wallet' },
  REQUEST_CANCELLED: {
    icon: CalendarX, title: () => 'An owner cancelled their on-site request',
    body: (p) => (p.locality ? `In ${p.locality}. You don’t need to visit.` : 'You don’t need to visit.'), href: () => '/creator',
  },
  RESERVATION_UNASSIGNED: {
    icon: CalendarX, title: () => 'We couldn’t find an agent for your visit',
    body: () => 'Dwello’s team is looking into it and will assign one.',
    href: () => '/calendar',
  },
  // admin queues
  REQUEST_UNASSIGNED: {
    icon: Camera, title: () => 'An owner request has no creator',
    body: (p) => (p.locality ? `In ${p.locality}. Assign one from the queue.` : 'Assign one from the queue.'), href: () => '/admin',
  },
  LEAD_UNASSIGNED: { icon: Inbox, title: () => 'A lead has no agent', body: () => 'Assign one from the queue.', href: () => '/admin' },
  TOPUP_REQUESTED: {
    icon: Wallet, title: (p) => (p.tokens ? `Top-up request: ${p.tokens} tokens` : 'New top-up request'), href: () => '/admin?tab=agents',
  },
  REPORT_SUBMITTED: { icon: Flag, title: () => 'New report to review', href: () => '/admin?tab=reports' },
  TOPUP_REJECTED: {
    icon: Wallet, title: () => 'Your top-up request was declined',
    body: (p) => (typeof p.note === 'string' ? p.note : null), href: () => '/broker/wallet',
  },
};
export const BELL_TYPES = Object.keys(NOTIFY);
export const FallbackIcon = Bell;
