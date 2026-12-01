import { createClient } from '@supabase/supabase-js';
import type { Database } from './database.types';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

if (!url || !anonKey) {
  // eslint-disable-next-line no-console
  console.error('Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY. Copy .env.example to .env.local.');
}

export const supabase = createClient<Database>(url ?? 'http://127.0.0.1:54321', anonKey ?? 'missing-key', {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

/** Unwrap a supabase-js response, throwing a friendly Error on failure. */
export function unwrap<T>(res: { data: T; error: { message: string; code?: string } | null }): T {
  if (res.error) throw new AppError(res.error.message, res.error.code);
  return res.data;
}

export class AppError extends Error {
  code?: string;
  constructor(raw: string, code?: string) {
    super(friendlyError(raw));
    this.code = raw.split(':')[0];
    this.name = 'AppError';
    if (code) this.cause = code;
  }
}

/** Map RPC exception codes (raised in supabase/migrations) to user-facing copy. */
const ERRORS: Record<string, string> = {
  AUTH_REQUIRED: 'Please log in to continue.',
  ROLE_REQUIRED: "Your account doesn't have access to this yet.",
  ROLE_NOT_SELF_SERVE: 'This role is assigned by Dwello.',
  ACCOUNT_DELETED: 'This account has been deleted.',
  RECIPIENT_DELETED: "This person has left Dwello, so you can't message them.",
  INVALID_NAME: 'Enter your full name as it appears on your ID, using letters only.',
  NOT_FOUND: "We couldn't find that. It may have been removed.",
  NOT_ALLOWED: "You can't do that right now.",
  INVALID_STATE: 'This has already been updated. Refresh to see the latest.',
  LEAD_EXPIRED: 'This lead has expired and moved to the next agent.',
  OFFER_EXPIRED: 'This request has expired and moved to the next creator.',
  NOT_CURRENT_ATTEMPT: 'This lead is no longer available to you.',
  NOT_PENDING: 'This request is no longer waiting on you.',
  INSUFFICIENT_BALANCE: "You don't have enough tokens. Ask Dwello to top up your wallet.",
  BROKER_SUSPENDED: 'Your agent account is suspended. Contact support@dwello.in.',
  BLOCKED: "You can't message this person.",
  IDEMPOTENCY_KEY_REQUIRED: 'Something went wrong. Please try again.',
  IDEMPOTENCY_KEY_CONFLICT: 'Something went wrong. Please try again.',
  CHECKLIST_INCOMPLETE: 'Finish all 5 tasks before submitting.',
  HIGHLIGHTS_MUST_NOT_REFERENCE_REVIEWS: 'Highlights must describe the property, not reviews or ratings.',
  NOT_DRAFT: 'This listing is already published.',
  LISTING_UNAVAILABLE: 'This home is no longer available.',
  CANNOT_RESERVE_OWN_LISTING: "You can't reserve a visit to your own listing.",
  ROOM_REQUIRED: 'Choose a room first.',
  ALREADY_RESERVED: 'You already have a visit reserved for this home.',
  SLOT_TOO_SOON: 'Pick a time at least 2 hours from now.',
  SLOT_TOO_FAR: 'Pick a date within the next 60 days.',
  SLOT_INVALID: 'Pick a slot between 9:00 AM and 7:00 PM.',
  REQUEST_CANCELLED: 'The owner cancelled this request, so it can no longer be worked on.',
  LISTING_TAKEN_DOWN: 'Dwello took this listing down after a report. Contact support@dwello.in to discuss it.',
  ONSITE_TOO_SOON: 'Pick an on-site time at least 2 hours from now.',
  AVAILABLE_FROM_IN_PAST: 'Available-from date cannot be in the past.',
  BHK_REQUIRED: 'Select the number of bedrooms.',
  NAME_REQUIRED: 'Enter your first and last name.',
  MUST_BE_18: 'You must be at least 18 to use Dwello.',
  CANNOT_BLOCK_SELF: "You can't block yourself.",
  NOT_A_PARTICIPANT: "You're not part of this conversation.",
  NOTES_REQUIRED: 'Add verification notes.',
  VERIFICATION_CHECKS_REQUIRED: 'Confirm all three verification checks first.',
  PIN_OUTSIDE_INDIA: 'Drop the pin on the property. It looks like it is outside India.',
  ADDRESS_REQUIRED: 'Enter the exact address.',
  INVALID_SLOTS: 'Check your weekly slots: each end time must be after its start time.',
  LOCALITIES_REQUIRED: 'Choose at least one locality.',
  NOT_A_CREATOR: 'That person is not a content creator yet.',
  ROOMS_ONLY_FOR_SHARED: 'Rooms are only for shared flats.',
  NOT_PUBLISHED_YET: "This listing isn't published yet.",
  INVALID_STATUS: "That status isn't allowed.",
  ACCOUNT_SUSPENDED: 'Your account is suspended. Contact support@dwello.in.',
  INVALID_ATTACHMENT: "That attachment couldn't be sent.",
  CANNOT_SUSPEND_SELF: "You can't suspend yourself.",
  CANCEL_WINDOW_CLOSED: 'Contact details have already been shared, so this visit can no longer be cancelled here. Let your agent or host know in chat.',
  INVALID_PACK: 'Choose a 10, 25 or 50 token pack.',
  TOPUP_ALREADY_PENDING: 'You already have a top-up request waiting for Dwello.',
  NOTE_REQUIRED: 'Add a note explaining this change.',
  INVALID_AMOUNT: 'Enter a whole number of tokens between 1 and 10,000.',
  NOT_A_BROKER: 'That person is not an agent.',
  ROOM_NOT_APPLICABLE: "This home isn't rented by room.",
};
export function friendlyError(raw: string): string {
  const code = raw.split(':')[0].trim();
  return ERRORS[code] ?? (raw.length < 120 ? raw : 'Something went wrong. Please try again.');
}
