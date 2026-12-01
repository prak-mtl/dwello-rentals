# Spec: Account settings, notifications & account deletion

Status: implemented (Phase 6a/6b). Designs: S20–S27. This file describes what the code does today. Where the code differs from `DWELLO_LOVABLE_PROMPT (claude code).md`, §11 lists it.

---

## 1. Purpose & scope

This spec covers:

- **Settings shell** and its pages: Personal information (S20–S23), Delete account (S24), Notifications (S25), Blocked users (S26), Help & support (S27).
- **Profile edits:** avatar crop and upload, legal name, email and phone changes (OTP-verified through Supabase Auth), password.
- **Account deletion:** `delete_my_account`, what it does for each role, the auth ban and session revocation.
- **In-app notifications:** the `notifications` table, the `notify` / `notify_admins` writers, the bell, the unread summary, mark-read and Realtime toasts.
- **Out-of-app fan-out:** the `send-notifications` Edge Function (claim, e-mail via Resend, WhatsApp stub, prefs) and its pg_cron + Vault wiring.

Out of scope (each has its own spec): report and block mechanics in chat (`block_user` / `unblock_user` are only referenced here), sign-up/OTP login (S15), and the chat `NEW_MESSAGE` stream.

## 2. Rules covered

| Rule (PART A `<rules>` / BR) | How it is met here |
|---|---|
| Enforce in DB, UI is convenience | Clients can update only `profiles.first_name, last_name, date_of_birth, avatar_url` (`supabase/migrations/20261130000100_core.sql:292-293`). `email`/`phone` are written only by the auth-sync trigger. Clients can update only 3 columns of `notification_prefs` (`…0100_core.sql:308-309`). `notifications` has no client insert/update/delete (`…0100_core.sql:303`). |
| S25 "Account & security → Email" locked on | Column `account_email boolean default true check (account_email)` plus no column grant (`…0100_core.sql:157`, `:309`). |
| BR-006 / BR-012 never leak contact data | `my_blocked_users` returns only the first name and last initial (`supabase/migrations/20261130001500_settings_notifications.sql:36-37`). The deleted profile is wiped and auth sync can't re-fill it (`…1500:124-126`, `:136-144`). |
| Idempotent jobs | Notification claim uses `FOR UPDATE SKIP LOCKED` and sets `emailed_at` in the same statement (`supabase/migrations/20261130001400_calendar_chat_moderation.sql:281-295`). `delete_my_account` returns early when already deleted (`…1500:64`). |
| Server time | Every notification timestamp comes from DB `now()`. The only client clock is the 60 s OTP **Resend** cooldown (`src/features/settings/PersonalInfoPage.tsx:167-179`), a UI throttle backed by GoTrue `max_frequency = "30s"` (`supabase/config.toml:19`). |
| S24 copy conflict #8 | Shows the user's own avatar, first name and active role instead of "Rahul · Host" (`src/features/settings/DeleteAccountPage.tsx:43-46`). |
| BR-010 tokens only debited in `accept_lead` | Deletion never touches `wallets` or `wallet_transactions`. The agent copy says tokens can't be refunded (`DeleteAccountPage.tsx:12`). |

## 3. User flows

### 3.1 Change avatar (S20)
1. **Change** opens a hidden file input that accepts JPEG/PNG/WebP. The client rejects other types and files over 10 MB (`PersonalInfoPage.tsx:111-118`).
2. `AvatarCropDialog` shows a 280 px square under a circular mask. Drag or the arrow keys pan the image (Shift moves in 20 px steps, otherwise 6 px). The slider or `+`/`-` zooms between 1× and 3× around the centre. The image always covers the circle (`src/features/settings/AvatarCropDialog.tsx:5-47`, `:71-77`).
3. **Save photo** draws onto a 512×512 canvas with a white background and exports a JPEG at q = 0.9 (`AvatarCropDialog.tsx:49-59`).
4. The file uploads to `avatars/{userId}/avatar-{Date.now()}.jpg` with `upsert: true`. Then the client calls `profiles.update({ avatar_url: path })`, refreshes the auth context and toasts "Profile photo updated" (`PersonalInfoPage.tsx:119-132`).
5. Rendering goes through `avatarUrl(path)`, a public URL with a 160×160 cover transform (`src/lib/media.ts:29-32`). With no photo, `Avatar tone="teal"` shows one initial on a teal circle (`src/components/ui/misc.tsx:103-108`).

### 3.2 Legal name (S21)
- One field, "Full name on ID", max 120 characters. The client collapses whitespace and requires at least 2 characters (`PersonalInfoPage.tsx:144-165`).
- `update_legal_name(p_full_name)` puts the first word in `first_name` and the rest in `last_name` (null if empty). It rejects anything not matching `^[[:alpha:]][[:alpha:] .'-]*$`, which includes any name with digits (`…1500:5-19`).

### 3.3 Email / phone change (S22, S23)
1. The user enters the new value.
   - Phone is normalised to `+91` followed by 10 digits starting 6–9. A leading `+91`, `91` or `0` is stripped (`PersonalInfoPage.tsx:199-201`, `:204`).
   - Email is lowercased and checked against a simple regex.
   - Entering the current value is refused: "That's already your …" (`:207`).
2. **Send verification code** calls `supabase.auth.updateUser({ email | phone })`. GoTrue sends an OTP to the **new** address only, because `double_confirm_changes = false` (`supabase/config.toml:22`). The `email_change` template prints `{{ .Token }}` (`config.toml:33-35`).
3. Once a code is sent, the address field is locked while the 60 s cooldown runs, and "Use a different address/number" resets the form (`PersonalInfoPage.tsx:249-258`).
4. **Resend** calls `auth.resend({ type: 'email_change' | 'phone_change' })` and is disabled during the cooldown (`:215-216`, `:266-268`).
5. **Save** needs exactly 6 digits and calls `auth.verifyOtp({ type: 'email_change' | 'phone_change' })`. Any error shows "That code didn't work or has expired…" (`:226-243`).
6. GoTrue updates `auth.users`. The trigger `on_auth_user_contact_updated` mirrors `email`, `phone` and the `*_verified` flags into `profiles` (`…0100_core.sql:185-195`, redefined in `…1500:136-144` to skip deleted profiles).
7. The row shows "(verified)" or "(not verified)" after the email (`PersonalInfoPage.tsx:63`).
- Phone changes need an SMS provider. Without one, `authErrorMessage` maps GoTrue's error to the "isn't set up" copy (`src/features/auth/authSettings.ts:37-41`).

### 3.4 Password
- The row is shown only when `my_auth_methods().has_password` is true (`PersonalInfoPage.tsx:39-42`, `:72-77`; `…1500:22-27`).
- The new password needs at least 8 characters and a matching confirmation. The client calls `auth.updateUser({ password })`. A reused password shows "Choose a password you haven't used before" (`PersonalInfoPage.tsx:276-302`).
- `secure_password_change = false` (`config.toml:23`), so no reauthentication or nonce is required.

### 3.5 Delete account (S24)
- Reached from **Delete my account** (red). The button is disabled while any row is being edited (`PersonalInfoPage.tsx:79-82`).
- The page shows copy for the user's active role (`DeleteAccountPage.tsx:9-15`), the avatar, first name (fallback "Friend") and `MODE_LABEL[activeMode]`.
- **Go back** returns to `/settings/personal`. **Continue** calls `rpc('delete_my_account')`, then `signOut()`, navigates to `/` (replace), and toasts "Your account has been deleted." (`:25-32`).
- If the RPC fails, the raw error message is shown in a `role="alert"` paragraph (`:49`).
- **Other open sessions:** a session open elsewhere has its refresh token deleted server-side. If it still reads `profiles.is_deleted = true`, `AuthProvider` signs out and clears the query cache (`src/features/auth/AuthProvider.tsx:64-68`).
- **Signing in again:** GoTrue returns "banned", which maps to "This account has been deleted, so you can't log in with it." (`authSettings.ts:43`; `src/features/auth/AuthModal.tsx:140`).

### 3.6 Notification prefs (S25)
- Loads `notification_prefs` for the user (`.single()`).
- Each toggle saves its column with `update` right away, using an optimistic cache update. On error it rolls back and toasts "Couldn't save that change. Try again."; on success it toasts "Notification settings saved" (`src/features/settings/NotificationsPage.tsx:20-35`).
- Groups and labels:

  | Group | Toggle | Column | Default |
  |---|---|---|---|
  | Messages: "Get notified when a property lister replies to you" | On Whatsapp | `messages_whatsapp` | true |
  | Account & security | On Email (Security alerts are always on) | `account_email` | locked on: rendered `checked disabled`, full colour, with an sr-only "Required…" note |
  | Dwello updates & offers | On Whatsapp | `updates_whatsapp` | false |
  | Dwello updates & offers | On Email | `updates_email` | false |

  Code: `NotificationsPage.tsx:44-53`, `:75-79`; `…0100_core.sql:155-162`.

### 3.7 Blocked users (S26)
- `rpc('my_blocked_users')` returns rows newest first. Each row shows an avatar (40 px), "First L." (fallback "Dwello user") and a role label (`src/features/settings/BlockedUsersPage.tsx:10`, `:39-47`).
- Role labels: broker = Agent, owner = Owner, tenant = Tenant, creator = Content creator, admin = Dwello.
- **Unblock** opens the shared `UnblockDialog` ("Unblock this user?"), which calls `unblock_user` and toasts "{name} unblocked" (`src/features/moderation/BlockDialog.tsx:40-50`).
- Empty state: an armchair illustration, "No blocked users", and "You haven't blocked anyone yet. If you ever block someone, you'll find them here." (`BlockedUsersPage.tsx:30-36`).

### 3.8 Help (S27)
Static design copy. `support@dwello.in` appears twice as a `mailto:` link (`src/features/settings/HelpPage.tsx:1-22`).

### 3.9 Bell
1. The bell sits on the desktop rail under the avatar area, and on the mobile tab bar as a compact button labelled "Alerts". It shows only when signed in (`src/components/layout/AppShell.tsx:112`, `:119`).
2. The badge shows `my_notification_summary().unread`, capped at "9+". It polls every 120 s (`src/features/notifications/api.ts:16-23`) and refetches when any Realtime insert invalidates queries.
3. Opening the popover fetches the newest 30 rows whose `type` is in `BELL_TYPES` (`api.ts:7-14`). If any are unread, it records their ids and calls `mark_notifications_read()` with no ids, which marks **all** of the user's unread rows (`NotificationBell.tsx:27-31`).
4. Rows that were unread at open time stay bold with a dot until the popover closes (`:40`, `:78-90`).
5. Clicking an item closes the popover and goes to its `href`. A `{ thread }` destination opens the Messages drawer instead (`:33-37`).
6. Footer link: "Notification settings" goes to `/settings/notifications` (`:98-104`).
7. **Realtime toasts:** `useNotificationStream` subscribes to `INSERT` on `notifications` filtered by `user_id` (`AppShell.tsx:34-53`).
   - `NEW_MESSAGE` only invalidates `['threads']`.
   - Other known types show `toast(meta.title(payload))` and invalidate every query.
   - `OwnerDashboard` also listens to the same inserts to refresh `['owner']` (`src/features/owner/OwnerDashboard.tsx:44-51`).
   - Inserts reach Realtime because `notifications` is in the `supabase_realtime` publication (`supabase/migrations/20261130000900_hardening.sql:36-42`).

## 4. Routes & screens

| Route | Component | Design | States |
|---|---|---|---|
| `/settings` | redirects to `personal` (`src/app/router.tsx:37`) | — | — |
| `/settings/*` layout | `SettingsShell` (`src/components/layout/SettingsShell.tsx:18-59`) | S20 | Wrapped in `RequireAuth reason="Log in to manage your account."`. Header has the serif `Wordmark` and the breadcrumb "Home > Account settings" (adds "> Delete my account" on S24). Left nav on desktop, 300 px wide, outline icons, active label underlined. Below `md` the nav becomes a horizontal scrolling tab row. |
| `/settings/personal` | `PersonalInfoPage` | S20–S23 | Skeleton while auth loads. Only one row can be edited at a time; other rows' actions are disabled. Each row has its own inline validation errors. Toasts on success. |
| `/settings/notifications` | `NotificationsPage` | S25 | Skeleton, `ErrorState` with retry, optimistic toggles |
| `/settings/blocked` | `BlockedUsersPage` | S26 | Skeleton list, error with retry, empty illustration, list |
| `/settings/help` | `HelpPage` | S27 | static |
| `/settings/delete-account` | `DeleteAccountPage` | S24 | No nav, content centred. Skeleton, then the page. Continue shows a loading state; errors show inline. |
| (rail / tab bar) | `NotificationBell` (`src/features/notifications/NotificationBell.tsx`) | none (designed in the same visual language) | Loading skeletons, `ErrorState`, empty state (Mailbox, "You're all caught up"), list |

All settings pages are lazily loaded with a `Suspense` spinner (`router.tsx:25-29`, `:30`).

## 5. Data

### 5.1 `profiles` (relevant columns): `…0100_core.sql:41-56`
- **Columns:** `first_name`, `last_name`, `date_of_birth` (CHECK: at least 18 years old), `email`, `email_verified`, `phone`, `phone_verified`, `avatar_url` (a storage path in `avatars`, not a URL), `active_mode`, `is_deleted`.
- **RLS:** `profiles_self_read` allows the user themself or an admin. `profiles_self_update` allows only `id = auth.uid()` (`…0100_core.sql:289-290`).
- **Grants:** `UPDATE (first_name, last_name, date_of_birth, avatar_url)` only. No insert or delete (`:292-294`).
- Created by `handle_new_user` on `auth.users` insert. It also creates the `tenant` role and a default `notification_prefs` row (`:169-182`).
- Counterparts read the PII-free view `profile_cards` (id, first_name, last_initial, avatar_url, created_at, is_deleted) (`:198-202`).

### 5.2 `notification_prefs`: `…0100_core.sql:155-165`
- One row per user (`user_id` PK).
- `messages_whatsapp` (default true), `account_email` (default true, `CHECK (account_email)`), `updates_whatsapp` (default false), `updates_email` (default false).
- **RLS:** select and update only your own row.
- **Grants:** `UPDATE (messages_whatsapp, updates_whatsapp, updates_email)` only. No insert or delete (`:305-309`).

### 5.3 `notifications`: `…0100_core.sql:129-138` and `…0900_hardening.sql:44`
- **Columns:** `id`, `user_id`, `type text` (free text, no enum), `payload jsonb`, `read_at`, `emailed_at` (added in 0900; this is the fan-out claim marker), `created_at`, `updated_at`.
- **Index:** `(user_id, created_at desc)`.
- **RLS:** `notifications_self` allows SELECT where `user_id = auth.uid()` (`:302`). Clients can't insert, update or delete (`:303`).
- Written only by the internal functions `notify(user, type, payload)` and `notify_admins(type, payload)` (fan-out to every `admin` role holder) (`:140-147`). Execute on both is revoked from `public`, `anon` and `authenticated` (`:315-316`; `…0900:10`).

### 5.4 `blocks` (read here)
- `blocks_self_read` allows the blocker only (`supabase/migrations/20261130000700_moderation_settings.sql:94`).
- Writes go through `block_user` / `unblock_user` (`…0700:24-34`).

### 5.5 Storage bucket `avatars`: `supabase/migrations/20261130000800_storage.sql:12`, `:31-35`
- Public bucket, 5 MB limit, JPEG/PNG/WebP only.
- Anyone can read.
- Authenticated users can INSERT and UPDATE only when the first folder in the path equals `auth.uid()`.
- There is **no delete policy**.

## 6. Server API

All RPCs are `SECURITY DEFINER` with `search_path` pinned. Client-callable ones are granted to `authenticated` only (`…1500:219-230`). The 0900 sweep revokes execute from `anon` on every mutating public function (`…0900:22-30`).

| RPC | Signature → returns | Caller | Preconditions | Effects | Errors |
|---|---|---|---|---|---|
| `update_legal_name` | `(p_full_name text) → profiles` | self | signed in, not deleted, 2–120 chars, letters/space/`.`/`'`/`-`, starting with a letter | Splits the name into first word and the rest; returns the updated row | `AUTH_REQUIRED`, `ACCOUNT_DELETED`, `INVALID_NAME` (`…1500:5-19`) |
| `my_auth_methods` | `() → (has_password bool, providers text[])` | self | — | Reads `auth.users.encrypted_password` and the distinct `auth.identities.provider` values | — (`…1500:22-27`) |
| `my_blocked_users` | `() → (user_id, first_name, last_initial, avatar_url, role, blocked_at)` | self | — | See role resolution below | — (`…1500:33-53`) |
| `block_user` / `unblock_user` | `(p_user uuid) → void` | self | not self | Inserts with on-conflict-do-nothing, or deletes | `AUTH_REQUIRED`, `CANNOT_BLOCK_SELF` (`…0700:24-34`) |
| `delete_my_account` | `() → void` | self | signed in | See §6.1 | `AUTH_REQUIRED`. A second call is a no-op (`…1500:59-133`). |
| `my_notification_summary` | `() → (unread int)` | self | — | Counts own unread rows where `type <> 'NEW_MESSAGE'` | — (`…1500:212-216`) |
| `mark_notifications_read` | `(p_ids uuid[] default null) → void` | self | — | Sets `read_at = now()` on own unread rows: all of them, or only `p_ids` | — (`…0100_core.sql:149-152`) |
| `claim_notifications_for_email` | `(p_limit int default 100) → (id, type, payload, email, phone, updates_email, messages_whatsapp, updates_whatsapp)` | **service role only** (revoked from all client roles) | — | See below | permission denied for clients (`…1400:280-296`) |

**`my_blocked_users` role resolution.** Looks at the most recent shared thread first:
- `broker` if the blocked user is the lead's broker;
- else `owner` if they own the listing;
- else `tenant`.

With no shared thread, it falls back to the user's highest role in the order broker → owner → creator → tenant → admin, then to `'tenant'`.

**`claim_notifications_for_email`.**
- Marks up to `p_limit` rows that are unclaimed (`emailed_at is null`), less than 1 day old and ordered by `created_at`, using `FOR UPDATE SKIP LOCKED`.
- Returns them joined to `profiles` (email, phone) and `notification_prefs`. Missing prefs fall back to `updates_email = false`, `messages_whatsapp = true`, `updates_whatsapp = false`.
- Rows for deleted profiles are filtered out of the result but stay claimed.

**Client-side table access (no RPC):**
- `notification_prefs` select and update (`NotificationsPage.tsx:22`, `:25`).
- `notifications` select (`api.ts:11`).
- `profiles` update of `avatar_url` (`PersonalInfoPage.tsx:126`).

### 6.1 `delete_my_account`: per-role effects (`…1500:59-133`)

Everything below runs in one transaction. The order matters.

| Step | Lines | Effect |
|---|---|---|
| Guard | 63-64 | `AUTH_REQUIRED`. If the profile is already `is_deleted`, return (idempotent). |
| Tenant | 66-79 | For each own reservation not in `UNLOCKED / HANDED_OFF_OFFLINE / CANCELLED`: try `cancel_reservation`. If that raises (for example inside the unlock window), close it out directly: reservation `CANCELLED`, its events (`DRAFT / SCHEDULED / UNLOCKED`) `CANCELLED`, pending attempts `EXPIRED`, leads in `DISPATCHING / UNASSIGNED` `CANCELLED` with `current_attempt_id = null`. |
| Owner | 81-90 | Each own `PUBLISHED` listing becomes `INACTIVE`, then `close_listing_pipeline(listing)` runs. Pending creator assignments on the owner's open requests become `EXPIRED`. Open `owner_requests` (not `PUBLISHED / CANCELLED`) become `CANCELLED` with `current_assignment_id = null`. |
| Agent | 92-107 | The agent's `PENDING` lead attempts become `REJECTED` (`reject_reason = 'account deleted'`), and `dispatch_next_attempt(lead)` runs for each. The agent's `DRAFT / SCHEDULED` events that are not yet `event_unlocked` become `CANCELLED`. For each: the linked reservation is cancelled and the tenant gets `VISIT_CANCELLED {reservation_id, reason: 'agent_left'}`; the owner gets `VISIT_CANCELLED {event_id, reason: 'agent_left'}`; the lead, if `ACCEPTED`, becomes `CANCELLED`. **Unlocked visits are left alone.** |
| Creator | 109-117 | `creator_profiles.availability_status` becomes `UNAVAILABLE`. Assignments that are `PENDING`, or `ACCEPTED` but not yet submitted, on still-open requests become `REJECTED`. Each such request goes back to `DISPATCHING` and `dispatch_creator(request)` runs; it may end up `UNASSIGNED`, which puts it in the admin queue. |
| Personal data | 119-126 | Deletes own favourites, own outgoing blocks and own notifications. Turns off the 3 optional prefs. Profile becomes `is_deleted = true`, `first_name = 'Deleted user'`, and `last_name`, `phone`, `email`, `avatar_url`, `date_of_birth` become null; `email_verified` and `phone_verified` become false. |
| Auth | 128-132 | `auth.users.banned_until = now() + 100 years` (GoTrue can't parse `infinity`). `raw_user_meta_data` becomes `{}`. Deletes all `auth.refresh_tokens` and `auth.sessions` for the user. The auth email stays in `auth.users`, so the same address can't re-register. |

**After deletion:**
- `require_role` raises `ACCOUNT_DELETED` for every role-gated RPC (`…0100_core.sql:118-120`).
- `messages_before_insert` refuses messages sent by a deleted user (`ACCOUNT_SUSPENDED`) and messages sent to one (`RECIPIENT_DELETED`) (`…1500:193-196`).
- `my_threads` exposes `counterpart_deleted` so the chat renders read-only (`…1500:148-180`).
- `handle_user_contact_update` skips deleted profiles, so they can't be re-filled (`…1500:142`).
- The wallet is never touched.
- The user's own storage objects (avatars) are **not** removed.

## 7. Triggers, jobs & Edge Function

### 7.1 Triggers
- `on_auth_user_created` → `handle_new_user` creates the profile, the tenant role and default prefs (`…0100_core.sql:169-182`).
- `on_auth_user_contact_updated`, after update of `email`, `phone`, `email_confirmed_at` or `phone_confirmed_at` → `handle_user_contact_update` (`…0100_core.sql:194-195`, body in `…1500:136-144`). A pending change (`email_change` set, `email` unchanged) doesn't affect the profile; this is covered by a test.

### 7.2 Cron: `dwello-send-notifications`, every minute
- First defined in `supabase/migrations/20261130001000_cron.sql:13-20`, reading the `app.settings.*` GUCs. On Supabase the `postgres` role can't set those GUCs, so the job could never be switched on.
- Replaced by job name in `supabase/migrations/20261130001600_notifications_cron_vault.sql:15-23`. The new version reads `dwello_functions_url` and `dwello_service_role_key` from `vault.decrypted_secrets` and calls `net.http_post(url || '/send-notifications', Bearer key, '{}')` only when both secrets exist. Without them the job is a no-op.
- Enable it per environment with `vault.create_secret(...)`; the commands are in `…1600:9-11` and the README. Disable it by deleting the two secrets.
- PGlite tests skip this migration and call the job functions directly.

### 7.3 Edge Function `supabase/functions/send-notifications/index.ts`
- **Auth:** returns 403 unless the header is exactly `Authorization: Bearer ${SUPABASE_SERVICE_ROLE_KEY}` (`:50-52`).
- **Claim:** `rpc('claim_notifications_for_email', { p_limit: 100 })` with a service-role client (`:54-56`). It returns HTTP 500 with the error message if the RPC fails.
- **Per row:** finds `TEMPLATES[type]` and skips unknown types (`:63-66`). Channels depend on the template's category:

  | Category | E-mail | WhatsApp |
  |---|---|---|
  | `account` | always, if the profile has an email (unless the template sets `email: false`) | if `messages_whatsapp` |
  | `messages` (only `NEW_MESSAGE`, which sets `email: false`) | never | if `messages_whatsapp` |
  | `updates` (no templates use it today) | if `updates_email` | if `updates_whatsapp` |

  Code: `:67-68`.
- **E-mail:**
  - With `RESEND_API_KEY`, it POSTs to `https://api.resend.com/emails` with `{from, to, subject, text: body + "\n\n— Dwello"}`. On failure it logs `email failed <id> <body>` (`:69-77`).
  - Without the key it is a dry run: it logs `[dry-run email] <to> <subject>` and still counts the mail as sent.
- **WhatsApp:** `sendWhatsApp(to, text)`. Without `WHATSAPP_API_URL` and `WHATSAPP_API_TOKEN` it logs `[whatsapp stub]` with the number masked except the last 4 digits and the first 80 characters of the text. With both set, it POSTs `{to, text}` with a Bearer token (`:42-47`).
- **Response:** `{ claimed, emailed, whatsapped }` (`:81`).
- **Env:** `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`?, `MAIL_FROM` (default `Dwello <no-reply@dwello.in>`), `WHATSAPP_API_URL`?, `WHATSAPP_API_TOKEN`? (`:12-13`, `:59`).
- **Delivery:** at most once. A row is claimed before sending and never re-claimed, so a failed send is not retried. Overlapping runs can't double-send (`SKIP LOCKED` plus the `emailed_at` marker).
- **Time formatting:** `when()` formats the payload time as `en-IN` medium date and short time in Asia/Kolkata, followed by "IST" (`:18`).

## 8. Notification type catalogue

Sources cite the **latest** definition of each function; earlier migrations may hold older copies. **Bell** = in `BELL_TYPES` (`src/features/notifications/copy.ts:15-67`). **Edge** = has a `TEMPLATES` entry (`index.ts:20-40`, all `account` except `NEW_MESSAGE`).

| Type | Emitted by (source) | Recipient | Payload | Bell / toast | Edge (mail + WA) | Bell link |
|---|---|---|---|---|---|---|
| `LEAD_OFFERED` | `dispatch_next_attempt` (`…0400_leads_wallet.sql:242`); admin manual assign (`…0400:404`) | agent | lead_id, attempt_id, (manual) | ✓ "New lead offered to you" / "New owner lead…" | ✓ | `/broker` |
| `AGENT_ASSIGNED` | `accept_lead`, TENANT_LEAD (`…0400:340`) | tenant | reservation_id, thread_id | ✓ | ✓ | opens the thread, else `/calendar` |
| `AGENT_ASSIGNED_TO_LISTING` | `accept_lead`, HOUSE_OWNER_LEAD (`…0400:329`) | owner | listing_id, broker_id | ✓ | ✓ | `/owner` |
| `RESERVATION_UNASSIGNED` | `dispatch_next_attempt` when no agent is left (`…0400:231-232`) | tenant | reservation_id, listing_id | ✗ (not in `BELL_TYPES`) | ✗ (no template) | — |
| `LEAD_UNASSIGNED` | same (`…0400:234`) via `notify_admins` | admins | lead_id, listing_id | ✗ | ✗ | — |
| `VISIT_REQUESTED` | `reserve_visit`, Without-Broker (`supabase/migrations/20261130001300_reservations_leads_wallet.sql:58`) | owner | reservation_id, visit_at | ✓ | ✓ | `/calendar` |
| `VISIT_SCHEDULED` | `schedule_visit` (`supabase/migrations/20261130000500_calendar.sql:105`, `:107`); owner confirm (`…0400:578`) | tenant and owner | event_id / reservation_id, visit_at, visitor_summary | ✓ (body: time · visitor_summary) | ✓ | `/calendar` |
| `VISIT_CANCELLED` | `cancel_reservation` (`…1300:81-82`); `delete_my_account` agent branch (`…1500:103`, `:105`) | agent and owner; tenant on agent deletion | reservation_id / event_id, reason? | ✓ ("The agent is no longer on Dwello." if `agent_left`) | ✓ | `/calendar` |
| `CONTACT_UNLOCKED` | `unlock_event` via `process_calendar` or `schedule_visit` when less than 4 h away (`…0500:55-56`) | host (agent or owner) and tenant (or owner) | event_id, visit_at | ✓ | ✓ | `/calendar` |
| `LISTING_NO_LONGER_AVAILABLE` | `close_listing_pipeline` (`…0400:619`) | tenants with open reservations | reservation_id, listing_id | ✓ | ✓ | `/listing/:id` |
| `LISTING_PUBLISHED` | `creator_submit` (`supabase/migrations/20261130000300_listings.sql:258`) | owner | listing_id, title | ✓ | ✓ | `/owner` |
| `LISTING_DEACTIVATED` | admin report action (`…1400:223`) | owner | — | ✓ | ✓ | `/owner` |
| `REQUEST_OFFERED` | `dispatch_creator` (`supabase/migrations/20261130001200_creator_field_app.sql:58`); `admin_assign_creator` (`supabase/migrations/20261130000200_owner_creator.sql:240`) | creator | request_id, assignment_id, locality… | ✓ | ✓ | `/creator` |
| `CREATOR_ASSIGNED` | `creator_respond` accept (`…1200:79`) | owner | request_id, onsite_at | ✓ | ✓ | `/owner` |
| `REQUEST_UNASSIGNED` | `dispatch_creator` when no creator is left (`…1200:49`) | admins | request_id, locality | ✗ | ✗ | — |
| `WALLET_CREDITED` | top-up approval (`…1300:343`); admin credit (`…1300:368`) | agent | tokens, request_id? | ✓ | ✓ | `/broker/wallet` |
| `TOPUP_REJECTED` | top-up decline (`…1300:348`) | agent | request_id, note | ✓ | ✓ | `/broker/wallet` |
| `TOPUP_REQUESTED` | `request_topup` (`…1300:310`) | admins | request_id, broker_id, tokens | ✗ | ✗ | — |
| `REPORT_SUBMITTED` | `submit_report` (`…0700:57`) | admins | report_id, reason | ✗ | ✗ | — |
| `NEW_MESSAGE` | `messages_after_insert` (`…1400:127`) | other participant | thread_id, listing_id | excluded from the bell and the unread count; its insert only refreshes `['threads']` | WhatsApp only (`messages`) | — (Messages drawer) |

## 9. Edge cases & decisions

- **Email/phone are never client-written.** A pending change leaves the old value on the profile. Only a verified change in `auth.users` reaches `profiles` through the trigger.
- **Deletion inside the unlock window works.** `cancel_reservation` refuses there, so the tenant branch catches the exception and closes the reservation directly (`…1500:69-78`). This is tested.
- **An agent's already-unlocked visits survive deletion.** The handoff has already happened offline (`not event_unlocked(e)`, `…1500:98`).
- **Deletion bans; it doesn't remove.** The README lists scrambling `auth.users.email` as the alternative if re-registration should be allowed.
- **The blocked list shows only the first name and last initial**, as chat does, instead of the design's full names.
- **Bell open = mark all read**, including `NEW_MESSAGE` and every type not in `BELL_TYPES` (`p_ids` is null). Chat unread badges come from `messages.read_at`, so they are unaffected.
- **Phone input is `+91`-prefixed.** The design's email placeholder on the phone field is fixed (`PersonalInfoPage.tsx:250-253`).
- **The S24 role line uses `activeMode`**, not every role the user holds. The consequence copy is chosen per active mode.
- **"Messages → WhatsApp" also gates WhatsApp for every `account` alert** (visit, unlock, lead), not only chat replies (`index.ts:68`).
- **Avatar uploads use a fresh timestamped path each time.** Old files stay in the bucket because there is no delete policy.

## 10. Test coverage

PGlite tests, `scripts/test-db.mjs:573-690` ("Phase 6 settings, notifications, account deletion"):
- Legal-name split (`'  Ananya   Das Gupta '` → `Ananya` / `Das Gupta`); digits rejected with `INVALID_NAME`.
- The client can't update `profiles.email` or `profiles.phone`. A pending email change leaves the profile unchanged. After verification the new email syncs as verified.
- `my_auth_methods().has_password` is true for a seeded password user.
- `account_email = false` is refused. The other prefs save. Clients can't call `claim_notifications_for_email`. Claimed rows carry the saved prefs.
- The unread count ignores `NEW_MESSAGE`. Users can't read others' notifications. Direct updates of `notifications` are refused. `mark_notifications_read` clears the badge.
- `my_blocked_users` carries `role = 'broker'` and only a last initial. Unblock removes the row.
- Tenant deletion:
  - cancels the reservation, its lead and its pending offer;
  - anonymises the profile to "Deleted user";
  - sets `banned_until` more than 50 years ahead;
  - removes sessions and refresh tokens and clears the metadata;
  - removes favourites;
  - unpublishes nothing;
  - makes role-gated RPCs fail with `ACCOUNT_DELETED`;
  - stops auth sync from re-filling the profile;
  - is idempotent.
- Owner deletion takes only the owner's own listings offline and cancels their open intake requests.
- Agent deletion cancels their locked visits (the tenant gets `VISIT_CANCELLED`) and leaves no `PENDING` attempts. Nobody can message the deleted account (`RECIPIENT_DELETED`), and the thread shows `counterpart_deleted` and "Deleted user".
- Also `:92-95`: the `CONTACT_UNLOCKED` notification is sent exactly once to each side (the job is idempotent). `:466`: the tenant is notified on reschedule. `:544-546`: deletion works inside the unlock window.

Not covered by tests: the Edge Function itself (Resend/WhatsApp calls, 403 path), the Vault cron job, and the avatar storage policies.

## 11. Known gaps & divergences

1. **Unread badge vs. bell list mismatch (bug).**
   - `my_notification_summary` counts every non-chat type, but the list shows only `BELL_TYPES`. A tenant with an unread `RESERVATION_UNASSIGNED`, or an admin with `LEAD_UNASSIGNED`, `REQUEST_UNASSIGNED`, `TOPUP_REQUESTED` or `REPORT_SUBMITTED`, sees a badge with no matching rows.
   - Because mark-read only fires when a *listed* row is unread (`NotificationBell.tsx:29-30`), that badge never clears from the bell.
   - Fix: filter the summary to the same type list, or add copy for these types.
2. **The tenant is never told in-app or by e-mail when no agent is found.** `RESERVATION_UNASSIGNED` has neither bell copy nor an e-mail template. The reservation status still shows it in My visits.
3. **No retry on e-mail or WhatsApp failure.** Rows are claimed before sending, and anything older than 1 day is never claimed, so a backlog older than that is dropped silently.
4. **Stale header comment.** `index.ts:2` says the function is "invoked … by pg_cron (migration 1000_cron)"; the live schedule is in migration 1600.
5. **Admin notifications have no channel.** Admin types are written but appear neither in the bell nor in the fan-out.
6. **Avatar size limits disagree.** The client allows up to 10 MB before cropping, while the bucket limit is 5 MB. This is harmless, because only the 512 px JPEG is uploaded.
7. **Deletion keeps the avatar files.** It nulls `avatar_url` but leaves objects under `avatars/{uid}/`, and they are publicly readable if the path is known.
8. **Raw error on S24.** `DeleteAccountPage` shows `error.message` without `friendlyError`.
9. **WhatsApp categories.** PART A has "Messages → WhatsApp" covering message replies. The code also uses it for all account-category WhatsApp alerts. `updates_*` prefs are stored but no template uses the `updates` category yet.
10. **No standalone `UnblockDialog` in 5b.** PART A asks for one; it is implemented in `BlockDialog.tsx` and shared with chat (consistent with the spec).
11. **Email/phone go through Supabase Auth, not a custom OTP table.** This matches PART A's intent ("changes only apply after a valid OTP"). `double_confirm_changes = false` means the old address gets no confirmation.

## 12. Source index

| Area | Files |
|---|---|
| Migrations | `supabase/migrations/20261130000100_core.sql` (profiles, notifications, prefs, auth triggers, grants) · `…0700_moderation_settings.sql` (block/report, the superseded `delete_my_account`) · `…0800_storage.sql` (avatars bucket) · `…0900_hardening.sql` (`emailed_at`, Realtime publication, revokes) · `…1000_cron.sql` (original job) · `…1400_calendar_chat_moderation.sql` (current `claim_notifications_for_email`) · `…1500_settings_notifications.sql` (Phase 6 RPCs, current `delete_my_account`) · `…1600_notifications_cron_vault.sql` (Vault-backed job) |
| Edge Function | `supabase/functions/send-notifications/index.ts` |
| Auth config | `supabase/config.toml` (`[auth.email]`, templates, `[auth.sms]`), `supabase/templates/otp.html` |
| Settings UI | `src/components/layout/SettingsShell.tsx`, `src/features/settings/{PersonalInfoPage,AvatarCropDialog,DeleteAccountPage,NotificationsPage,BlockedUsersPage,HelpPage}.tsx` |
| Notifications UI | `src/features/notifications/{api.ts,copy.ts,NotificationBell.tsx}`, `src/components/layout/AppShell.tsx` (`useNotificationStream`, bell placement) |
| Shared | `src/features/auth/AuthProvider.tsx` (deleted-session sign-out), `src/features/auth/authSettings.ts` (error copy), `src/features/moderation/BlockDialog.tsx` (`UnblockDialog`), `src/lib/media.ts` (`avatarUrl`), `src/app/router.tsx` |
| Tests | `scripts/test-db.mjs:573-690` |
