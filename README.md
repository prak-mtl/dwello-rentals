# Dwello: Phase 1 rental management

React 18 + TypeScript + Vite + Tailwind (shadcn-style primitives on Radix) on Supabase (Postgres, Auth, Storage, RLS, RPC, pg_cron, Realtime, Edge Functions).

Every business rule is enforced **in Postgres**: RLS on every table plus `SECURITY DEFINER` RPCs for every state transition. The UI only mirrors those rules for convenience. Clients have no `UPDATE` privilege on any status column.

## Run it

Needs Docker running and the Supabase CLI (`brew install supabase/tap/supabase`; checked with CLI 3.4).

```bash
npm install
supabase start                      # local stack in Docker; a fresh stack applies supabase/migrations/* and supabase/seed.sql
cp .env.example .env.local          # paste the Project URL and the Publishable key that `supabase start` prints
npm run dev                         # http://localhost:5173
```

The legacy `ANON_KEY` from `supabase status -o env` also works in `.env.local`. Studio (tables, SQL editor) is at http://127.0.0.1:54323 and Mailpit (sign-in codes) at http://127.0.0.1:54324.

| Command | What it does |
|---|---|
| `supabase status` | prints the URLs and keys again |
| `supabase migration up` | applies new migrations and keeps your local data |
| `supabase db reset` | wipes local data and re-applies every migration plus the seed |
| `supabase stop` | stops the containers; the data is kept for the next start (`--no-backup` deletes it) |
| `npm run gen:types` | regenerates `src/lib/database.types.ts` after a schema change (offline, no Docker) |
| `npm run docs:supabase` | regenerates `supabase/CATALOG.md` (every table, policy, grant, function, trigger, job); `npm run check` fails if it's stale |

**Demo:** the seed sets `app_config.demo_mode = true`, which shows a **Demo** persona switcher (bottom-right). Every seeded account uses the password `dwello-demo`:

| Persona | Email | What to look at |
|---|---|---|
| Tenant | tenant1@dwello.in | favourites with every pill, a scheduled visit, a pending reservation, a masked phone number in chat |
| Tenant | tenant3@dwello.in | an **unlocked** visit (counterpart phone visible), an UNASSIGNED reservation (Dwarka) |
| Owner | owner1@dwello.in | requests in DISPATCHING / CREATOR_ASSIGNED, listings, an owner calendar showing agent name + tenant first name |
| Creator | creator1@dwello.in | a live offer countdown, a half-finished 5-task checklist |
| Agent | agent1@dwello.in | top-ranked agent, live lead countdowns, wallet, metrics |
| Agent | agent4@dwello.in | low wallet (3 tokens), new-agent neutral metrics |
| Admin | admin@dwello.in | unassigned queues, broker metrics, config, reports |

### Auth setup (S15)

- **Email OTP works out of the box locally.** `supabase/config.toml` sets `otp_length = 6`, and the magic-link and confirmation emails use `supabase/templates/otp.html`, which prints `{{ .Token }}`. Local emails land in Mailpit (http://127.0.0.1:54324). On a hosted project, paste that template into **Auth → Email Templates → Magic Link** and **Confirm signup**, or Supabase sends a link instead of a code.
- **Phone OTP** is wired to `signInWithOtp({ phone })` / `verifyOtp({ type: 'sms' })` with +91 numbers. Until an SMS provider is configured (`[auth.sms.twilio]` or another provider), the modal says *"Phone sign-in isn't set up on Dwello yet. Please use your email address for now."* The app reads `GET /auth/v1/settings` and also maps GoTrue's provider errors.
- **Google / Apple** are disabled in `config.toml` until you set `GOOGLE_CLIENT_ID`/`GOOGLE_SECRET` (and the Apple equivalents) and flip `enabled = true`. While disabled, the buttons explain that they aren't set up. OAuth returns to the exact page the user was on (`additional_redirect_urls` allows every path).
- **Lands back where they were:** the modal never navigates. The action that prompted it resumes after login: favouriting saves the home, "Reserve a visit" opens the picker. `/signup?next=/path` returns to `next`, and only same-origin paths are accepted.

The demo switcher uses email + password, so it works without any of the above.

### Notification e-mail and WhatsApp

In-app notifications need nothing extra. E-mail and WhatsApp go out through the `send-notifications` Edge Function, which `supabase start` already serves. pg_cron calls it every minute, but only once two Vault secrets exist, so it's off until you create them (Studio SQL editor, or psql):

```sql
select vault.create_secret('http://kong:8000/functions/v1', 'dwello_functions_url');  -- hosted: https://<project-ref>.supabase.co/functions/v1
select vault.create_secret('<service_role key>', 'dwello_service_role_key');           -- local: SERVICE_ROLE_KEY from `supabase status -o env`
```

- Until `RESEND_API_KEY` is set it's a dry run: each e-mail is only logged (`docker logs supabase_edge_runtime_dwello`). WhatsApp only logs until `WHATSAPP_API_URL` / `WHATSAPP_API_TOKEN` are set. Set these and `MAIL_FROM` with `supabase secrets set` on a hosted project, or `supabase functions serve --env-file <file>` locally.
- Locally, leave it off unless you're testing it, because the seed accounts use real `@dwello.in` addresses. Switch it off with `delete from vault.secrets where name in ('dwello_functions_url', 'dwello_service_role_key');`.

### Owner → creator → publish (Phase 3)

- **Owner intake (BR-001)** `/owner/new`: address, locality, city, pincode, an optional map pin, type, BHK, available-from, the on-site date and slot, and broker preference. Nothing else; the RPC has no listing fields. **My properties** `/owner` shows the timeline Submitted → Creator assigned → On-site done → Published. It shows the creator's name once they accept, and a Rented / Unavailable action that closes open leads and visits.
- **Dispatch (BR-003)** `dispatch_creator`: picks an AVAILABLE creator who serves the locality, fewest active assignments first, then least recently assigned. A reject (with an optional reason) or an expiry (pg_cron `expire_creator_assignments`, every minute, `SKIP LOCKED`) moves it to the next creator. When none are left it goes to UNASSIGNED and the admin queue.
- **Creator app** `/creator`: availability toggle, localities served, weekly slots; inbox with live countdown and Accept / Reject. The workspace `/creator/assignment/:id` has the 5 tasks (BR-004), each computed server-side in `refresh_creator_checklist`:
  - (a) every S11 field, exactly 3 highlights, the exact address and pin, and rooms for shared flats
  - (b) owner identity, address and terms checks plus notes, which set `verification_flag`
  - (c) at least 5 property photos
  - (d) at least 2 area photos or videos
  - (e) the fixed ₹1,500 recorded as Cash or UPI

  "Submit & publish" publishes immediately (BR-005). A With-Broker listing creates a `HOUSE_OWNER_LEAD` (BR-007).
- **Flaky connections:** uploads use Supabase Storage's **TUS resumable** endpoint (`tus-js-client`, 6 MB chunks) with per-file progress, automatic retry with back-off, Retry/Cancel buttons and auto-retry when the browser comes back online. Re-picking the same file after a reload resumes from the last chunk. Large photos are downscaled to 2560 px before upload. The listing form autosaves a draft on the device and offers to restore it.
- **Admin** `/admin`: config editor (agent window 15–20 min, or 1–20 in demo mode), **All requests** with status, city and text filters, **Creators** (find a signed-up user, grant the creator role, set localities), and the unassigned queue with manual assignment (creators serving the locality are listed first).

### Reservations, leads, agent app, wallet (Phase 4)

- **Reserve a visit:** S02 calendar plus 30-minute slots from 9:00 AM to 7:00 PM IST, at least 2 hours ahead, then a confirm screen. For shared flats, the selected room is pre-filled and can be changed. **With a Broker** creates a `TENANT_LEAD` and shows "Finding your agent…". **Without a Broker** creates no lead and charges no tokens: it opens a tenant↔owner chat and gives the owner a DRAFT event to confirm. **My visits** (rail Calendar) lists upcoming and past visits with status chips; you can cancel until the unlock time (checked server-side).
- **Lead engine:** `create_lead` → `dispatch_next_attempt` (eligible agents ranked by score, listing-agent preference, oldest `last_assigned_at` wins ties, short wallets skipped). `accept_lead` takes row locks and an idempotency key, and a unique index allows one DEBIT per lead. `reject_lead` moves on immediately; `expire_and_advance` (pg_cron) uses `SKIP LOCKED` and status guards. When no agent is left, the lead goes to UNASSIGNED and the admin queue.
- **Agent app** `/broker`: Realtime inbox showing type, thumbnail, locality, rent, "Tenant · requested visit …", token cost and a live countdown from the server deadline. Accept / Reject, or "Top up to accept" when the balance is short. **My leads** shows the next action (Schedule visit / owner meeting). **Performance** shows acceptance rate, average response time and visit completion, private to the agent, with no ratings. Agents also edit the localities they serve.
- **Tenant privacy for agents (BR-012):** until a visit actually unlocks, the agent sees "Tenant" in the inbox, calendar, chats, the contact card and `profile_cards`. Phone and email come only from `get_counterpart_contact` after `unlock_at`.
- **Wallet** `/broker/wallet`: balance, a ledger with listing links, and **Request top-up** (10 / 25 / 50 packs). An admin approves, which credits the wallet once (idempotent per request). There is no payment gateway.
- **Admin:** a **Leads** monitor (each lead's attempts with agent, rank score, decision and response time), the unassigned-leads queue with manual assign, **top-up approvals**, **Adjust wallet** (credit, or correction, each with a mandatory note and the admin's id), and agent suspend.
  - *Decision to review:* the Phase 4 brief asks for a manual debit, but PART A says to never deduct tokens outside `accept_lead`. Corrections are therefore a separate `ADJUSTMENT` type, so `DEBIT` (one per lead) stays exclusive to `accept_lead`. Remove `admin_correct_wallet` if you'd rather have no manual deduction at all.

### Calendar, unlock, chat, report & block (Phase 5)

- **Calendar** (rail Calendar, every persona): Month, Week and Agenda views in IST. Owners see each visit with the listing, time, agent name and tenant first name. Agents see their visits and owner meetings and can **Schedule / Confirm**: the tenant's requested slot is pre-filled, and proposing another notifies the tenant and moves `unlock_at`. Tenants see their visits, including ones still "Finding your agent…". Every event counts down "Contact details unlock at …" on the server clock.
- **4-hour unlock (BR-012):** `get_counterpart_contact` returns no rows before `unlock_at` and the counterpart's name and phone after it. They show as plain text with Copy, never `tel:`, with "Coordinate your visit directly. Everything from here happens offline." pg_cron `process_calendar` sends the unlock notification (in-app, plus e-mail and WhatsApp through `send-notifications`) and moves events to `HANDED_OFF_OFFLINE` after the visit (BR-013). A lead accepted inside 4 hours unlocks immediately.
- **Chat** (S04, S07–S10): threads exist only per conflict #2. The list has search, unread badges, the listing name and relative time. Chat bubbles show "Seen" read receipts; you can attach an image or PDF (≤ 10 MB, private bucket, thread folder only, signed URLs); delivery is Realtime. Before unlock, a trigger masks phone numbers (+91 / 0 / spaced / dashed / dotted / one digit at a time) and e-mails (including "name [at] gmail [dot] com"); dates and prices are left alone. When the listing goes RENTED or INACTIVE, the S10 notice appears and sending is refused server-side.
- **Report (S17):** chat ⋯ → Report, or "Report this listing" under the price card. The admin **Reports** queue shows the context (reporter, reported person and roles, listing, last messages) with Reviewed / Actioned / **Mark listing INACTIVE** / **Suspend user**. A suspended user is locked out of every RPC except admin, can't send messages, and their live lead offers move on.
- **Block (S18):** chat ⋯ → Block, then the confirm dialog, then the red banner. Messages are refused by the trigger in both directions. A tenant blocking the agent who currently holds their lead moves it to the next agent, and blocked agents are never dispatched that tenant's leads. "Unblock this user?" (`UnblockDialog`) is shared by chat and Settings → Blocked users.
- **WhatsApp** is a stub in `supabase/functions/send-notifications`. It follows `notification_prefs` (Messages → WhatsApp, Updates → WhatsApp) and only logs until `WHATSAPP_API_URL` / `WHATSAPP_API_TOKEN` are set.
- *Copy note:* the S18 block dialog uses the design wording with "they" instead of "he" (we don't know a user's pronouns), and fixes the "recieve" typo.

### Account settings, notifications, deletion (Phase 6)

- **Settings shell (S20–S27):** the serif wordmark and "Home > Account settings" sit on one line. The left nav has outline icons, and the active item is underlined. On phones the nav becomes a scrolling tab row.
- **Personal information (S20–S23):**
  - **Change** opens a crop dialog: drag or use the arrow keys to pan, a slider to zoom. It exports a 512 px JPEG to `avatars/{user_id}/…`. With no photo, the avatar falls back to one initial on a teal circle.
  - **Legal name** is a single "Full name on ID" field. `update_legal_name` splits it into first / last name and rejects digits.
  - **Email / phone** work the same way: enter the new value, **Send verification code**, enter the 6-digit OTP (**Resend** after a 60 s cooldown), then **Save**. Supabase keeps the old value until `verifyOtp({ type: 'email_change' | 'phone_change' })` succeeds, and the profile only syncs from `auth.users`. Clients have no column grant on `profiles.email/phone`, so nothing changes without a valid code.
  - The phone field is a +91 input. The design's email placeholder there was a bug and is fixed.
  - `config.toml` sets `double_confirm_changes = false`, so the code goes to the new address only, and adds an `email_change` template that prints `{{ .Token }}`.
- **Update password** is shown only for accounts that have a password (`my_auth_methods`).
- **Delete my account (S24)** is the page `/settings/delete-account`. It shows the user's own photo/initial, first name and current role (not "Rahul · Host"). **Continue** calls `delete_my_account`, which:
  - **Tenant:** cancels open reservations, with their leads and offers.
  - **Owner:** takes only the owner's own listings offline (closing their pipelines) and cancels open intake requests.
  - **Agent:** passes pending offers to the next agent and cancels the agent's still-locked visits; the tenant and owner are notified.
  - **Creator:** re-dispatches the creator's open jobs.
  - **Personal data:** removes favourites, blocks and notifications; turns off optional alerts; anonymises the profile to "Deleted user".
  - **Sign-in:** bans the auth user (`banned_until` = now + 100 years) and deletes every session and refresh token. Signing in again fails with "This account has been deleted, so you can't log in with it."
  - **Other users:** their messages to the deleted account are refused (`RECIPIENT_DELETED`), and the chat shows it read-only. A session still open on another device is signed out as soon as it sees `is_deleted`.
- **Notifications (S25):**
  - Toggles for Messages → On Whatsapp, Account & security → On Email (locked on: column grant plus a CHECK) and Dwello updates & offers → On Whatsapp / On Email. They save to `notification_prefs`.
  - `send-notifications` reads them on every message: account mail always, updates mail only if opted in, WhatsApp per category.
- **Bell:** next to the profile avatar on the rail, and as "Alerts" on the mobile tab bar. It lists the newest 30 notifications (lead offers, acceptances, visit requests and scheduling, cancellations, unlocks, creator requests, listing and wallet events) with an unread badge (`my_notification_summary`, chat excluded). Opening the panel marks them read, and each item links to its page (or opens the chat). New items also toast live via Realtime.
- **Blocked users (S26):**
  - Empty state: armchair, "No blocked users", plus the design copy.
  - List: avatar, name (first name + last initial, as in chat) and the role they had in that conversation (Agent / Owner / Tenant).
  - **Unblock** asks "Unblock this user?" before acting.
- **Help & support (S27):** the design copy verbatim, with `mailto:support@dwello.in` links.

### Maps (S11 "Where you'll be", map view)

Leaflet with OpenStreetMap's standard tiles, so no API key is needed. The map view clusters price pins with `leaflet.markercluster`; clicking a pin opens the listing card. The search bar and filter chips use the same URL params as Home, and the rail keeps them when you switch between Home and Map. OSM's public tile servers are fine for development and demos. For production traffic, point `OSM_TILES` in `src/components/map/leaflet.ts` at a tile provider (OSM tile usage policy).

### Favourites (S03)

Pills are derived from data: **Contacted** = a reservation in REQUESTED / FINDING_AGENT / AGENT_ASSIGNED; **Visit Scheduled** = the tenant's calendar event is SCHEDULED / UNLOCKED; **No longer available** = listing RENTED / INACTIVE. When more than one applies, they win in reverse order (No longer available first). `my_favourites()` (migration `1100`) returns card fields for the caller's own favourites, so a listing that went INACTIVE (hidden by listings RLS) still shows its photo and title. Archive from the ⋯ menu or by swiping left on touch; both offer Undo.

### Search URL params (S01/S02)

`/?where=HSR+Layout&min=15000&max=25000&movein=2026-12-15&type=FLAT,HOME&bhk=2,4&furnishing=FULLY&tag=PARKING,NEAR_METRO`.
`bhk=4` means 4+. The budget slider's ends are open (₹5,000 = any minimum, ₹2,00,000 = ₹2,00,000+). Bad values are dropped rather than breaking the query. Results come in pages of 12 (infinite scroll, stable `published_at, id` order), and only `PUBLISHED` listings are searchable.

## Tests

`npm run test:db` boots an in-process Postgres (PGlite) with Supabase stubs for `auth`, `storage` and roles. It applies every migration and the seed, then runs **255 assertions** as real `authenticated` users under RLS. They cover:

- sequential dispatch
- reject/expiry advance, including two cron runs back to back
- skipping zero-balance brokers
- idempotent `accept_lead` (exactly one debit, replay returns the original result)
- the 4-hour unlock gate (including when the cron job is late)
- that owners never get tenant contact details
- the BR-004 checklist gate
- immediate publish
- the creator re-dispatch → admin queue path
- config guard rails
- that no client can grant roles, change status columns or call internal functions
- Phase 3: dispatch to the creator with the fewest active jobs; reject reason; full-listing, 5-photo and 2-area thresholds; the three verification checks setting `verification_flag`; pin inside India; media reorder; owners see the creator's name only once accepted; admin creators, user search and request filters
- Phase 4: the 09:00–19:00 slot window; a 1-minute demo window; reject moving on at once; an unanswered lead moving on once after the window; an expired attempt that can't be accepted; no second PENDING attempt (repeat dispatch plus a DB constraint); configured token cost charged exactly once (double-click and a second key replay; a second DEBIT is refused by a constraint); 0-token agents skipped; **no tenant name, phone or email in any agent response before unlock** (checked against a fresh tenant, across every agent-callable RPC and table); Without-Broker reservations (no lead or tokens; the owner confirms); cancellation closing at unlock; top-ups; admin corrections with a note; the leads monitor
- Phase 5: `get_counterpart_contact` returns **nothing** before T−4h for either side, and the phone at T−4h; the owner sees agent + tenant first name + time as soon as the agent schedules; rescheduling recomputes `unlock_at` and notifies the tenant; chat masking for Indian phone formats and emails (with dates and prices left alone); read receipts; blocked sends fail server-side in both directions; a blocked agent is excluded from that tenant's dispatch; reports reach the admin queue; suspend and deactivate actions; the composer is closed server-side on INACTIVE listings; account deletion works inside the unlock window
- Phase 6: legal-name split and validation; clients can't write profile email/phone; a pending email change leaves the profile untouched until verified; the account-security email can't be turned off; saved prefs reach the notification claim; the bell's unread count (chat excluded), read-only notifications, mark-read; blocked users carry a role and only a last initial; deleting a tenant cancels the reservation, lead and offer, anonymises, bans the login, revokes sessions, removes favourites and unpublishes nothing; deleting an owner unpublishes only their own listings and cancels their intake requests; deleting an agent cancels their locked visits (tenant notified) and passes on offers; nobody can message a deleted account; auth contact sync can't re-fill an anonymised profile; deletion is idempotent
- favourites drawer cards and pills (`my_favourites`, Contacted / Visit Scheduled / No longer available / Archived), and that tenants only see their own

pg_cron and pg_net aren't available in PGlite, so the cron migration is skipped there. The jobs' functions are called directly in the tests instead.

PGlite runs one transaction at a time, so it can't prove behaviour under real concurrency. `npm run test:concurrency` (with `SUPABASE_URL` and `SUPABASE_ANON_KEY` from `supabase status`) runs against a real local stack. It fires 25 simultaneous `accept_lead` calls at one lead (20 with distinct idempotency keys, 5 sharing one) plus a rival agent's call. It then asserts exactly one non-replayed success, exactly one DEBIT row, the balance down by exactly the token cost, and that two racing rejects never leave two PENDING attempts.

## Layout

```
supabase/
  migrations/   one per domain: core · owner_creator · listings · leads_wallet · calendar ·
                messaging · moderation_settings · storage · hardening · cron · favourite_cards ·
                creator_field_app · reservations_leads_wallet ·
                calendar_chat_moderation · settings_notifications
  seed.sql      25 listings (4 shared), 3 owners, 3 creators, 6 agents, 4 tenants, 1 admin, every status
  functions/send-notifications   e-mail fan-out (Resend); claimed atomically, idempotent
src/
  lib/          supabase client + generated types, INR/IST formatting, media sizing, server clock
  components/   ui primitives, layout (rail shell, settings shell, profile menu, demo switcher), illustrations
  features/     auth search listings favourites reservations owner creator leads wallet calendar
                messaging moderation notifications settings admin  (each owns its components, hooks, API calls)
scripts/        test-db.mjs, gen-types.mjs, pglite-supabase.mjs
```

## Business rules → where they're enforced

The Phase 6 QA pass checked every rule. The server enforces it in all cases; the UI column is only a convenience.

| Rule | Table / RLS | RPC / job | UI |
|---|---|---|---|
| BR-001 no owner listing form | `listings`: no insert/update grant for clients | Owners only have `submit_owner_request` and `owner_set_listing_status` (Rented / Unavailable). Content is written by `creator_save_listing` / `creator_upsert_room` (creator role). | `/owner/new` is the minimal intake form; My properties has only status actions |
| BR-002 ₹1,500 on-site | `owner_requests.fee_amount CHECK = 1500`, `app_config.onsite_fee_amount CHECK = 1500`, `platform_share_amount` nullable and unused | `record_onsite_payment` (mode Cash/UPI, optional reference, time) | Fixed notice on the intake form; creator task "₹1,500 collected" |
| BR-003 creator reassignment | One PENDING assignment per request (`current_assignment_id`) | `dispatch_creator` (one available creator in the locality, fewest active jobs); `creator_respond`; cron `expire_creator_assignments`; none left → `UNASSIGNED` → `admin_assign_creator`. A deleted creator's jobs are re-dispatched. | Creator Accept / Pass with countdown; admin Unassigned queue |
| BR-004 five deliverables | `creator_assignments.checklist` (computed, not client-writable) | `refresh_creator_checklist` from real rows; `creator_submit` refuses until all 5 are true | "Submit & publish" disabled until 5/5 |
| BR-005 no review gate | No approval table or state | `creator_submit` sets `PUBLISHED` in the same transaction | No admin publish action anywhere (checked) |
| BR-006 no calling | `profiles` readable only by self; `profile_cards` has no phone/email | `get_counterpart_contact` only after unlock; `messages_before_insert` masks phones/emails before unlock | No `tel:` / call buttons (codebase search: only comments). Phone shown as plain text with Copy. |
| BR-007 lead types | `leads_one_per_reservation`, `leads_one_house_owner_per_listing` | `reserve_visit` → `TENANT_LEAD` (With-Broker); `creator_submit` → `HOUSE_OWNER_LEAD` | Lead cards labelled by type |
| BR-008 decision window | `app_config` CHECK: 15–20, 1–20 only while `demo_mode` | `deadline = dispatched_at + window`; `accept_lead` re-checks `now() < deadline`; cron `expire_and_advance` (idempotent) | Server-clock countdown on the offer |
| BR-009 metrics only | No review/rating tables | `broker_metrics()` (internal), `my_broker_metrics`, `admin_broker_overview`; highlights with review words are rejected | No stars/ratings/review copy (codebase + seed search) |
| BR-010 wallet | `balance CHECK >= 0`, unique `idempotency_key`, one DEBIT per lead (partial unique index), no client writes to wallet tables | Debit only inside `accept_lead` (`FOR UPDATE`); dispatch skips short balances; admin corrections are `ADJUSTMENT`s with a note | Wallet ledger; top-up requests (no gateway) |
| BR-011 owner calendar | `calendar_events` RLS: participants only | `accept_lead` → DRAFT event; `schedule_visit` sets SCHEDULED and notifies the owner; `my_calendar` returns listing, time, `visitor_summary` (agent + tenant first name) | Calendar Month / Week / Agenda |
| BR-012 4-hour unlock | `unlock_at` maintained by trigger; tenant identity masked for agents until `event_unlocked()` | `get_counterpart_contact` checks `now() >= unlock_at` per call (cron-independent); `process_calendar` notifies; accepted < 4 h → immediate unlock | `ContactUnlockCard` countdown, then name + phone with Copy |
| BR-013 offline handoff | `event_status` `HANDED_OFF_OFFLINE` | `process_calendar` after the visit time | "Coordinate your visit directly. Everything from here happens offline." |

| `<rules>` | Where |
|---|---|
| Enforce in DB/RLS, UI is convenience | RLS on every table; status changes only through SECURITY DEFINER RPCs; `revoke insert/update/delete` on status-bearing tables; 255 assertions run as real users |
| Server time for deadlines / countdowns / unlock | `useServerNow` (offset from the DB clock) for every countdown; all deadlines computed in SQL. The only client clock is the 60 s OTP **Resend** throttle, which is UI-only (Auth rate-limits server-side). |
| Loading / empty / error / success states | Every data list was checked (home grid, map, detail, favourites, messages, chat, calendar, owner, creator, agent leads, wallet, admin tabs, blocked users, notification prefs, bell). Empty states use the design illustrations; mutations toast success or error. |
| Media performance | Resized variants for cards (`mediaUrl` sizes), full size only in the photo tour, lazy images with fixed aspect ratios, `preload="metadata"` + posters for video |
| Idempotent jobs, one RPC per state change | `expire_and_advance`, `expire_creator_assignments`, `process_calendar`, notification claim (`for update skip locked`), `delete_my_account` (repeat call is a no-op) |
| Demo persona switcher | `DemoPersonaSwitcher`, visible only when `app_config.demo_mode` |
| No `tel:` / calling, reviews, admin publish gate, owner listing form | See BR-001, 005, 006, 009 above |
| Never expose phone/email before unlock | `get_counterpart_contact`, masked `my_threads` / inbox / calendar / `profile_cards`; `my_blocked_users` returns first name + initial only; Phase 4/5 leak tests |
| No payment gateway, tenant payments or agreements | None exist; top-ups and the ₹1,500 are recorded offline |
| Tokens deducted only in `accept_lead` | DEBIT exists only there (constraint-backed); deletion never touches the wallet |
| Prices in en-IN | `formatINR` / `formatRent` / `formatNumber` / map pins all use `Intl.NumberFormat('en-IN')` (₹1,00,000); literal amounts are only the fixed "₹1,500" |
| Mobile at 360 px | Checked in a 360 × 780 viewport for every persona's pages: no horizontal scroll (the map list overflowed by 95 px; fixed) |

## Decisions and assumptions to review

- Screen designs live in `public/design-screens/` (S01–S27). Phase 1 screens (S01, S02, S06, S14, S15, S16, S19) have been matched against them; the owner/agent characters and the rail plant are still placeholder SVGs in the same slots.
- Added a `DRAFT` value to `listing_status` so the creator can build the listing while on site. Drafts are visible only to their creator and admin.
- `HANDED_OFF_OFFLINE` is set when the visit time passes after unlock, not at the moment of unlock. This keeps `visit_completion_rate` meaningful. It's a one-line change in `process_calendar` if you want handoff at unlock.
- `last_assigned_at` (the tie-breaker) is updated when a broker **accepts**.
- Tokens are **not refunded** if a tenant cancels after acceptance (the BRD defines no refund).
- Visit slots are every 30 minutes, 09:00–19:00 IST, from 2 hours ahead to 60 days out (`validate_visit_slot`).
- Without-Broker visits are hosted by the owner, who confirms the requested time (the event starts as DRAFT). The tenant↔owner contact unlock follows the same 4-hour rule.
- Seed media uses Unsplash URLs (resized via `w`/`q` params) and an MDN sample clip as a placeholder video. Real uploads use Supabase image transformations.
- **S24 copy per role:** the owner sees the design's line ("…get your listings activated…"). Tenants, agents and creators get the same sentence shape describing what they lose. Agents are told that wallet tokens aren't refundable.
- **S26 names:** the design shows full names ("Ravi Sharma"). The list uses first name + last initial, as chat does, so that blocking someone never reveals more of their name than you had already seen.
- **Deleted accounts** are banned, not removed from `auth.users`: `banned_until` is set 100 years out, because GoTrue can't parse `infinity`. The email stays in `auth.users` only, so the same address can't sign back in or silently re-register. The profile, metadata and contact fields are wiped. If you'd rather let people re-register with the address, scramble `auth.users.email` in `delete_my_account`.
- **Bell:** opening the panel marks everything read. It shows notification types the app knows. `NEW_MESSAGE` stays in the Messages drawer.

