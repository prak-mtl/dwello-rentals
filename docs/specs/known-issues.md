# Known Issues

These were found while writing the specs on 2026-12-01. Items marked **Fixed** were resolved the same day in `supabase/migrations/20261130001700_fixes.sql` plus frontend changes. Each fix has a test in the "1700 fixes" section of `scripts/test-db.mjs`. Feature specs' "Known gaps" sections describe the code as it was before these fixes. Use this page for the current status.

## Bugs

| # | Area | Issue | Status |
|---|---|---|---|
| 1 | Owner/creator | A cancelled request could still be worked on and published | **Fixed.** On cancel, the draft goes INACTIVE and the creator gets a `REQUEST_CANCELLED` notification. Triggers refuse any further creator work |
| 2 | Owner/creator | A replacement creator (after the first one deleted their account) couldn't upload media or edit rooms | **Fixed.** On accept, a trigger moves the draft's `creator_id` to the new creator |
| 3 | Reservations | Without-Broker reservations stayed `REQUESTED` forever if the owner never confirmed | **Fixed.** `unlock_event` moves REQUESTED → UNLOCKED, then handoff. Stuck rows are backfilled |
| 4 | Notifications | Bell badge could get stuck: six notification types had no bell copy (and no e-mail template) | **Fixed.** Copy and templates added for all of them. Admin items deep-link via `/admin?tab=` |
| 5 | Notifications | Failed e-mails were never retried | **Fixed.** The Edge Function releases the claim when a send fails, with up to 5 tries within a day (`send_attempts`) |
| 6 | Favourites | Undo after removing a "No longer available" favourite failed, and Undo reset the archived flag and position | **Fixed.** The delete is deferred until the Undo toast closes |
| 7 | UI copy | `SLOT_INVALID` said "7:30 PM" | **Fixed** (7:00 PM) |
| 8 | UI | Map was unreachable on mobile | **Fixed.** Floating "Map" button on Home (phones only). The tab bar has no room for a 7th item at 360 px |
| — | UI copy | Admin config hint said "1–5 min in demo mode" | **Fixed** |

## Security / privacy

| # | Issue | Status |
|---|---|---|
| 9 | Clients could write `profiles.first_name/last_name/date_of_birth` directly, bypassing validation | **Fixed.** Only `avatar_url` is client-writable |
| 10 | Suspended users could still schedule visits, fetch contacts and file reports | **Fixed** for those three (`require_active_user`). `cancel_reservation`, `block_user` and `mark_thread_read` stay allowed on purpose (protective/harmless) |
| 11 | `get_counterpart_contact` ignored blocks | **Fixed.** No contact either way while a block exists |
| 12 | Creators who were only offered a request could read its exact address | **Fixed.** RLS requires an accepted assignment. The inbox uses `my_creator_requests()` |
| 13 | `listing-media` bucket is public-read, so draft media can be fetched by path | **Open. Needs a decision**: a private bucket with signed URLs, or a `drafts/` path that isn't public. Paths are random UUIDs, so the risk is low |
| 14 | `has_role(role, uid)` was callable by anon | **Fixed.** Not client-callable at all |
| 15 | ~30 RPCs were executable by anon through the default PUBLIC grant | **Fixed.** Grants are restated explicitly, and anon only has the browse and RLS helpers. Verified on the local stack over HTTP |
| 16 | `submit_report` has no relationship check or rate limit | **Open. Needs a decision**: reporting a listing you can see is legitimate, so this is a policy question |
| 17 | An owner's Re-list undid an admin takedown | **Fixed.** `taken_down_at` blocks owner status changes (`LISTING_TAKEN_DOWN`) |

## Follow-ups fixed in `20261130001800_followups.sql`

| Issue | Fix |
|---|---|
| 1700 left `is_blocked_between(a, b)` callable by anon/authenticated, which disclosed who blocked whom | No longer client-callable. Every caller is SECURITY DEFINER |
| Owner account deletion cancelled requests directly, so the draft stayed DRAFT and the creator wasn't told | `owner_requests_cancelled` trigger now handles every cancel path |
| Reinstating an agent from the Agents table left `profiles.suspended_at` set, so they got leads they couldn't accept | `admin_set_broker_suspended(false)` clears both flags |

## Hosted (Supabase free tier)

- *Fixed:* email sign-in links landed on `https://prak-mtl.github.io/` (a GitHub 404) instead of the app. `signInWithOtp` sent no `emailRedirectTo`, so GoTrue fell back to the browser's Referer, which is trimmed to the bare origin. The user was signed in on the server, but the session was lost on the 404 page, and a second click showed `otp_expired`. `AuthModal.tsx` now passes `emailRedirectTo: window.location.href`.

- **Email sign-in codes:** the free tier rejects custom email templates while it uses Supabase's default mailer, so the hosted project still sends the stock magic-link emails, which have no `{{ .Token }}`. The S15 six-digit code screen can't be completed by email until a custom SMTP is set (Auth → SMTP, e.g. Resend) and the `otp.html` templates are pushed with `supabase config push`. The default mailer also allows only a few emails per hour.
- **Upload size:** the free tier caps every upload at 50 MiB, below the `listing-media` bucket's 200 MiB limit, so larger creator videos fail on the hosted project.
- **Public demo mode:** the hosted DB has the demo seed with `demo_mode = true`, so any visitor can sign in as any persona, **including admin**, through the persona switcher (password `dwello-demo`). Before real users, switch to the private setup in `docs/hosted-guide.md` §4B or start a fresh project.

## Still open (smaller / need a product call)

- Admin manual lead assignment skips the locality, balance and block checks. This may be intentional as an ops override.
- Offers withdrawn because of a block, suspension or account deletion count as REJECTED in the agent's acceptance rate.
- Visit completion uses all-time leads while the other metrics use 90 days.
- The owner form's slot grid, 30-day cap and BHK cap are only checked in the browser. Owner meetings only need to be ≥1 h ahead.
- The `updates_*` notification prefs have no effect, because no template uses the "updates" category yet.
- Files are orphaned when a chat attachment fails to send, and old avatars are never removed (no DELETE storage policies).
- Deleting a room doesn't recompute the card price. `rooms.status` is never set to OCCUPIED.
- The OTP resend cooldown is 30 s at login and 60 s in settings. The calendar starts weeks on Sunday, `MiniMonth` on Monday.
- `useMyReservations` / `useCancelReservation` are duplicated in `reservations/api.ts` and `calendar/api.ts`. `my_threads` is also cached under two keys (`['threads', uid]` and `['threads','mine',uid]`).
- *Fixed follow-up:* after the 1700 address-privacy fix, opening a pending or rejected assignment at `/creator/assignment/:id` showed a raw error. It now shows the "isn't assigned to you" screen without reading the owner request (`CreatorTaskPage.tsx`).
- The concurrency test's second case is labelled reject-vs-expiry but races two rejects.
- Untested: marking a listing rented and re-listing it, admin creator assignment, room and media edits, `complete_signup` validation. There are no UI tests.
- *Not a bug:* the spec reported that the S24 delete page shows raw errors. It doesn't: `unwrap` maps every error code to a friendly message.
