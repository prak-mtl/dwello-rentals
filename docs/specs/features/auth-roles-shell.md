# Auth, roles & app shell

> Spec for sign-in, account creation, roles and `active_mode`, route guards, the router, and the two layout shells. Written against the code as of 2026-12-01. `path:line` references point at the implementation.

## 1. Purpose & scope

This area covers:

- **Authentication** through Supabase GoTrue: email OTP, phone OTP (+91), Google/Apple OAuth, and the demo-only email+password personas.
- **Profile completion** ("Let's create your account": first name, last name, DOB, 18+).
- **Roles** (`user_roles`) and the **active mode** (`profiles.active_mode`), which drives the shell's navigation.
- **Role picker**: the S19 page `/join` and the S16 modal.
- **Client guards** `RequireAuth` / `RequireRole`. These are convenience only; the RPCs and RLS enforce access.
- **Router**, **AppShell** (desktop rail and mobile tab bar), **ShellContext**, **ProfileMenu**, **DemoPersonaSwitcher**, and the **SettingsShell** layout. The settings pages themselves are specified elsewhere.
- **Core migration `0100`**: enums, `profiles`, `user_roles`, `app_config`, the shared helpers, auth sync triggers and account RPCs. Also the privilege hardening in `0900`.

Out of scope here (specified in other docs): the settings pages (S20–S27), account deletion internals, notification fan-out, and the moderation suspend flow. They're referenced only where they change auth behaviour.

## 2. Business rules covered

| Rule | How this area touches it |
|---|---|
| BR-006 no calling / no PII leaks | `profiles` is readable only by its owner or an admin (`0100_core.sql:289`). Counterparts are read through `profile_cards`, which has no phone or email (`0100_core.sql:198`). Since `01300`, it also hides a tenant from an agent before unlock (`20261130001300_reservations_leads_wallet.sql:233-247`). |
| BR-008 decision window | `app_config.broker_window_range` CHECK: 15–20 min, or 1–20 min only while `demo_mode` (`0100_core.sql:86-88`). |
| BR-002 / BR-012 fixed values | `onsite_fee_amount CHECK = 1500`, `unlock_hours CHECK = 4` (`0100_core.sql:80-81`). `admin_update_config` doesn't touch either (`0100_core.sql:277`). |
| PART A roles rule | Roles live only in `user_roles`, and clients have no insert/update/delete on it (`0100_core.sql:297`). Only `owner` and `broker` are self-serve (`0100_core.sql:226`). |
| NFR-04 state via RPC | Clients can't update `active_mode`. The column grant covers only name, DOB and avatar (`0100_core.sql:292-293`), so the mode changes only through `set_active_mode` / `choose_listing_role`. |
| Server time rule | `server_now()` (`0100_core.sql:125`) feeds `useServerOffset` / `useServerNow` (`src/lib/serverTime.ts:10-35`). |

## 3. Personas & user flows

### 3.1 Sign in / sign up with email OTP (S15)
1. An action that needs auth calls `useAuthModal().open(reason?, { onSuccess })`. Examples: favourite, reserve, the rail avatar, `RequireAuth`. The modal never navigates (`src/features/auth/AuthModal.tsx:14-19`).
2. **Identify step.** The user types an email or phone number. zod accepts `EMAIL_RE`, or `PHONE_RE` = optional `+91` followed by a 10-digit number starting 6–9 (`AuthModal.tsx:60-68`). Emails are lowercased.
3. `signInWithOtp({ email, options: { shouldCreateUser: true } })` sends a 6-digit code (`AuthModal.tsx:114`). `config.toml` sets `otp_length = 6`, `otp_expiry = 600`, `max_frequency = "30s"` and `enable_confirmations = false` (`supabase/config.toml:13-19`). The email uses `supabase/templates/otp.html`, which prints `{{ .Token }}`.
4. **OTP step ("Confirm it's you").** The input keeps digits only, max 6. `verifyOtp({ email, token, type: 'email' })` checks it (`AuthModal.tsx:134-136`).
   - Error messages: "banned" means "This account has been deleted, so you can't log in with it."; "expired" means "That code has expired…". Anything else shows "That code didn't work…" (`AuthModal.tsx:140-141`).
   - "Send a new code" has a **30 s** client cooldown (`RESEND_SECONDS`, `AuthModal.tsx:28`) and toasts "New code sent".
5. On success, the modal reads `profiles.first_name`:
   - If it's missing, the flow goes to the profile step.
   - Otherwise it toasts "Welcome back, {first}" and runs `onDone()`, which closes the modal and calls the pending `onSuccess` on the next tick (`AuthModal.tsx:42-48, 144-149`).
6. **Profile step ("Let's create your account").** The user enters first name, last name (1–60 chars each) and DOB (≥ 1900-01-01, ≤ today − 18 y) (`AuthModal.tsx:71-78`). The form calls RPC `complete_signup`, toasts "Welcome to Dwello, {first}" and resumes the pending action (`AuthModal.tsx:158-166`).

### 3.2 Phone OTP
- Same flow, with `signInWithOtp({ phone: '+91XXXXXXXXXX', options: { channel: 'sms' } })` and `verifyOtp({ type: 'sms' })` (`AuthModal.tsx:113, 135`). Normalisation strips spaces, brackets, dashes and a leading `0` (`AuthModal.tsx:62, 122`).
- `useAuthSettings` fetches `GET {SUPABASE_URL}/auth/v1/settings` (`src/features/auth/authSettings.ts:15-27`).
  - If `external.phone === false`, the identify step shows the hint "Phone sign-in is coming soon…", and submitting fails with `PHONE_NOT_CONFIGURED` (`AuthModal.tsx:111, 196`).
  - GoTrue provider errors also map to that copy (`authErrorMessage`, `authSettings.ts:38-48`).
- `config.toml` enables SMS, but `[auth.sms.twilio] enabled = false` (`config.toml:37-49`).

### 3.3 OAuth (Google / Apple)
- From the modal, `signInWithOAuth({ provider, options: { redirectTo: window.location.href } })` returns the user to the exact URL they were on, search params included (`AuthModal.tsx:168-175`). `additional_redirect_urls` allows `http://localhost:5173/**` (`config.toml:10`).
- From `/signup`, the redirect goes to `origin + next` (`SignUpPage.tsx:38`).
- Both providers are disabled in `config.toml:53-62`. If settings report a provider as off, or the error matches `/not enabled|unsupported provider/`, the UI shows `oauthNotConfigured(p)`.
- **First OAuth sign-in:** the profile has no `first_name` yet, so `needsProfile` is true. The modal is then **forced open** on the profile step: it can't be dismissed by an outside click or Esc, and it offers "Not you? Log out" (`AuthModal.tsx:35-36, 53-55, 188, 244-248`).

### 3.4 Sign-up page `/signup` (S06)
1. If the user is already signed in with a complete profile, the page goes to `<Navigate to={next}>` (`SignUpPage.tsx:32`).
2. `next` comes from `?next=` through `safeNext`. It must start with `/` and must not start with `//` or `/\`; anything else becomes `/` (`SignUpPage.tsx:15-18`).
3. "Sign up with Google" starts OAuth. "Sign up with Email" opens the auth modal with `onSuccess: navigate(next)`. "or find a home" links to `next`.
4. The copy follows design conflict #8 ("Rent out your property with Dwello").

### 3.5 Choose a listing role (S19 `/join`, S16 modal)
1. A user clicks "Join as Owner" / "Join as Agent" on the page, or selects a card and clicks Continue in the modal.
2. If they aren't signed in, the auth modal opens with "Log in to start listing on Dwello." and resumes the pick on success (`RolePicker.tsx:48-52`).
3. **Owner:** `choose_listing_role('owner')` runs straight away.
4. **Agent without the broker role:** an extra step, "Which areas do you cover?", shows locality chips. The options are `SERVICE_LOCALITIES` (Koramangala, HSR Layout, Indiranagar, Whitefield, Sector 42, Dwarka) plus the localities from `usePlaces()`. At least one is required, then the step calls `choose_listing_role('broker', localities)` (`RolePicker.tsx:16, 56-91`).
5. On success the app refreshes `['me']`, toasts "You're now in listing mode as an Owner/Agent", closes the modal and navigates to `MODE_HOME[role]` (`RolePicker.tsx:40-45`).
6. If the user already has the role, the page button reads "Continue as Owner/Agent" (`RolePicker.tsx:119`).

### 3.6 Switch mode (S14 profile menu)
- When `activeMode` is `owner` or `broker`, the menu shows "Switch to renting", which calls `set_active_mode('tenant')`.
- Otherwise it shows "Switch to listing mode":
  - It switches to `owner` if the user holds that role, else to `broker`.
  - If the user has neither, it opens the S16 picker through `ShellContext.setRolePickerOpen(true)` (`ProfileMenu.tsx:44, 70-74`).
- Users who hold both owner and broker see "Switch to Agent/Owner" while in listing mode.
- Holders of `creator` / `admin` see "Creator workspace" / "Admin console".
- Each switch calls `refresh()` and then navigates to `MODE_HOME[mode]` (`ProfileMenu.tsx:28-31, 75-81`).
- The menu also has Settings (`/settings/personal`) and Log out (`signOut()`, clear the query cache, go to `/`).

### 3.7 Demo persona switcher
- Rendered only when `config.demo_mode` is true (`DemoPersonaSwitcher.tsx:25`). It's mounted in `RootLayout`, so it appears on every route, including settings and signup.
- Picking a persona signs out, then signs in with `signInWithPassword` using password `dwello-demo`, then navigates to that persona's home (`DemoPersonaSwitcher.tsx:27-36`).
- Personas: tenant1, tenant3, owner1, creator1, agent1, agent4, admin (all `@dwello.in`) (`:10-18`).
- "Sign out (browse logged out)" is also offered.

### 3.8 Session end for deleted accounts
- `AuthProvider` watches `profile.is_deleted`. When it's true, the app calls `supabase.auth.signOut()` and clears the cache (`AuthProvider.tsx:64-68`). This catches sessions still open on other devices after `delete_my_account`.
- New sign-ins fail because `delete_my_account` sets `banned_until` 100 years out (`20261130001500_settings_notifications.sql:131-133`).

## 4. Routes & screens

Defined in `src/app/router.tsx:32-65`. Every route renders inside `RootLayout`, which provides `AuthModalProvider`, `ShellProvider`, `DemoPersonaSwitcher` and `ScrollRestoration` (`src/app/RootLayout.tsx`). Lazy routes are wrapped in `<Suspense fallback={<Spinner/>}>`.

| Route | Component | Guard | Shell | Design |
|---|---|---|---|---|
| `/signup` | `features/auth/SignUpPage` | none (redirects if signed in) | none | S06 |
| `/settings` | → `Navigate personal` | `RequireAuth` (inside `SettingsShell`) | Settings | — |
| `/settings/personal` | `settings/PersonalInfoPage` (lazy) | RequireAuth | Settings | S20–S23 |
| `/settings/notifications` | `settings/NotificationsPage` | RequireAuth | Settings | S25 |
| `/settings/blocked` | `settings/BlockedUsersPage` | RequireAuth | Settings | S26 |
| `/settings/help` | `settings/HelpPage` | RequireAuth | Settings | S27 |
| `/settings/delete-account` | `settings/DeleteAccountPage` | RequireAuth | Settings (no nav, centred) | S24 |
| `/` | `search/HomePage` (eager) | public | App | S01/S02 |
| `/map` | `search/MapPage` | public | App | — |
| `/listing/:id` | `listings/ListingDetailPage` | public | App | S11/S12 |
| `/listing/:id/photos` | `listings/PhotoTourPage` | public | App | S13 |
| `/join` | `auth/RolePicker#RolePickerPage` (eager) | public (auth on pick) | App | S19 |
| `/calendar` | `calendar/CalendarPage` | `RequireAuth` ("Log in to see your visits.") | App | — |
| `/owner`, `/owner/new` | `owner/OwnerDashboard`, `owner/OwnerRequestForm` | `RequireRole owner` | App | — |
| `/creator`, `/creator/assignment/:id` | `creator/CreatorDashboard`, `creator/CreatorTaskPage` | `RequireRole creator` | App | — |
| `/broker`, `/broker/wallet` | `leads/BrokerDashboard`, `wallet/WalletPage` | `RequireRole broker` | App | — |
| `/admin` | `admin/AdminConsole` | `RequireRole admin` | App | — |
| `*` | `app/NotFound` ("We couldn't find that page", Mailbox) | — | App | — |

**Guards** (`src/features/auth/guards.tsx`):

- `RequireAuth` shows a `Spinner` while `loading`. With no session, it shows an `EmptyState` (Mailbox, "Log in to continue", `reason`) and a "Log in or sign up" button that opens the modal (`:9-18`).
- `RequireRole` shows a `Spinner` while loading. With no session it falls back to `RequireAuth`. If the user lacks the role, it redirects with `<Navigate replace>`: to `/join` for owner/broker, or to `/` for creator/admin (`:20-26`).
- Neither guard checks `activeMode`. A user who holds a role can open its routes in any mode.

**Modal screens:**

- `AuthDialog` (S15): steps identify, otp, profile; `size="sm"`, centred.
- `RolePickerDialog` (S16): radio cards, then Continue; `size="lg"`.

## 5. Data

### 5.1 Enums (`0100_core.sql:11-33`)
`app_role` and `active_mode` both are `tenant | owner | broker | creator | admin`. The same migration also declares every domain enum used later: `property_type`, `broker_preference`, `owner_request_status`, `availability_status`, `decision`, `payment_mode`, `listing_status` (includes `DRAFT`), `furnishing`, `media_scope`, `media_type`, `reservation_status`, `lead_type`, `lead_status`, `wallet_txn_type`, `event_type`, `event_status`, `report_reason`, `report_status`.

### 5.2 `profiles` (`0100_core.sql:41-58`)
| Column | Notes |
|---|---|
| `id uuid PK` | FK `auth.users(id) on delete cascade` |
| `first_name`, `last_name`, `date_of_birth` | CHECK `adult_dob`: null or ≤ today − 18 y |
| `email`, `email_verified`, `phone`, `phone_verified` | Mirrored from `auth.users` by trigger. No client grant. |
| `avatar_url` | client-writable |
| `active_mode active_mode` | default `tenant`, no client grant |
| `is_deleted bool` | set by `delete_my_account` |
| `suspended_at timestamptz` | added in `20261130001400_calendar_chat_moderation.sql:68` |
| `created_at`, `updated_at` | `touch_updated_at` trigger |

RLS and grants (`0100_core.sql:289-294`):

- SELECT is allowed when `id = auth.uid()` or `is_admin()`.
- The UPDATE policy is self-only.
- **Column grant:** UPDATE only on `(first_name, last_name, date_of_birth, avatar_url)`.
- No INSERT or DELETE for anon or authenticated.

### 5.3 `user_roles` (`0100_core.sql:61-67`)
- Columns: `(user_id, role)` PK, FK to `auth.users` with cascade.
- RLS SELECT: self or admin.
- No client insert, update or delete (`:296-297`).
- Written only by `handle_new_user` (tenant), `choose_listing_role` (owner/broker) and `admin_grant_role`.

### 5.4 `app_config`: single row (`0100_core.sql:70-95`)
- PK `id boolean default true check (id)` means only one row can exist. `insert … default values` seeds it. The seed later sets `demo_mode = true`.

| Column | Default | Constraint |
|---|---|---|
| `broker_response_window_minutes` | 15 | 15–20, or 1–20 when `demo_mode` |
| `creator_response_window_minutes` | 60 | 1–1440 |
| `token_cost_tenant_lead`, `token_cost_house_owner_lead` | 1 | ≥ 0 |
| `w_accept`, `w_speed`, `w_complete` | 0.4 / 0.3 / 0.3 | each ≥ 0, sum > 0 |
| `prefer_listing_broker` | true | — |
| `unlock_hours` | 4 | `= 4` |
| `onsite_fee_amount` | 1500 | `= 1500` |
| `demo_mode` | false | — |

- RLS: `select using (true)`, so anon can read it too.
- No client writes (`:299-300`). Changes go through `admin_update_config` only.

### 5.5 `profile_cards` view
- Original definition: `0100_core.sql:198-202`.
- Redefined in `20261130001300_reservations_leads_wallet.sql:242-249`.
- Columns: `id, first_name, last_initial ('X.'), avatar_url, created_at, is_deleted`.
- `security_barrier`, owner-privileged, so it bypasses the `profiles` RLS on purpose. Any **authenticated** user can read a card for any id. Anon has no access.
- Since `0130` it filters out tenants for which `tenant_hidden_from_viewer(id)` is true: the viewer is an agent who was offered a TENANT_LEAD from that tenant, and none of their visits has unlocked yet.

### 5.6 Also created in core (owned by other specs)
- `notifications` (`:129-138`): RLS self-select, no client writes.
- `notification_prefs` (`:155-165`): `account_email CHECK (account_email)`. Clients have a column grant on `messages_whatsapp, updates_whatsapp, updates_email` only (`:305-309`).

## 6. Server API

All functions are `SECURITY DEFINER` with `set search_path = public`. Errors are raised as `raise exception 'CODE[:detail]'`. The client maps the prefix before `:` to copy in `src/lib/supabase.ts:33-93`, and `AppError.code` holds that prefix.

| Function | Caller | Preconditions | Effects | Errors |
|---|---|---|---|---|
| `has_role(p_role app_role, p_user uuid = auth.uid()) → bool` | internal and RLS; **executable by anon** (excluded from the revoke list, `0900_hardening.sql:29`) | — | `exists` in `user_roles` | — |
| `is_admin() → bool` | RLS; anon-executable | — | `has_role('admin')` | — |
| `require_role(p_role) → uuid` | every role-gated RPC | signed in; holds the role; not deleted; not suspended unless `p_role = 'admin'` | returns `auth.uid()` | `AUTH_REQUIRED` (28000), `ROLE_REQUIRED:<role>` (42501), `ACCOUNT_DELETED`, `ACCOUNT_SUSPENDED` (added in `0140:70-85`) |
| `cfg() → app_config` | internal; anon-executable | — | the single config row | — |
| `server_now() → timestamptz` | client countdowns; anon-executable | — | `now()` | — |
| `complete_signup(p_first_name, p_last_name, p_dob date) → profiles` | AuthModal profile step | signed in; both names non-blank after trim; DOB ≥ 18 y | trims and sets first/last/DOB on own profile | `AUTH_REQUIRED`, `NAME_REQUIRED`, `MUST_BE_18` (also CHECK `adult_dob`) |
| `choose_listing_role(p_role, p_localities text[] = null) → profiles` | RolePicker | signed in; role ∈ {owner, broker} | upserts `user_roles`. For broker it upserts `broker_profiles(localities)`, keeping the existing value when `null` is passed, and inserts `wallets(balance 0)`. Then it sets `active_mode = p_role` (`0100_core.sql:221-236`). | `AUTH_REQUIRED`, `ROLE_NOT_SELF_SERVE` |
| `set_active_mode(p_mode) → profiles` | ProfileMenu | signed in; `has_role(p_mode)` | sets `active_mode` (`:239-247`) | `AUTH_REQUIRED`, `ROLE_REQUIRED:<mode>` |
| `admin_grant_role(p_user, p_role) → void` | admin console (creators tab) | `require_role('admin')` | upserts the role. A creator also gets `creator_profiles`; a broker also gets `broker_profiles` and `wallets` (`:249-260`). | from `require_role` |
| `admin_update_config(p jsonb) → app_config` | admin config editor | `require_role('admin')` | `coalesce`-patches `demo_mode`, the windows, token costs, weights and `prefer_listing_broker`. Never touches `unlock_hours` or `onsite_fee_amount` (`:262-280`). The table CHECKs validate the result. | CHECK violations `broker_window_range`, `creator_window_range`, `weights_valid`; cast errors on bad JSON values |
| `mark_notifications_read(p_ids uuid[] = null)` | bell | — (scoped to `auth.uid()`) | sets `read_at` | — |
| `my_auth_methods() → (has_password bool, providers text[])` | settings (S20) | — | reads `auth.users` and `auth.identities` (`0150:22-27`) | — |
| `notify`, `notify_admins` | internal only | revoked from clients (`0100:315-316`, `0900:10`) | insert notifications | — |

**Privilege hardening** (`20261130000900_hardening.sql`):

1. EXECUTE is explicitly revoked from `public, anon, authenticated` on the internal functions (`:9-20`). These include `dispatch_*`, `create_lead`, `expire_*`, `process_calendar`, the trigger functions (`handle_new_user`, `handle_user_contact_update`, `touch_updated_at`, …) and `broker_metrics`.
2. EXECUTE is revoked from **anon** on every `public` function except an allow-list: `server_now, cfg, get_listing_agent, can_see_listing, is_admin, has_role, is_draft_creator, lead_token_cost, event_host, mask_contact, validate_visit_slot` (`:24-34`). Every mutating RPC therefore needs a signed-in user.
3. The Realtime publication `supabase_realtime` gains `messages, notifications, lead_attempts, calendar_events, creator_assignments, visit_reservations` (`:37-43`).
4. `notifications.emailed_at` and `claim_notifications_for_email` are service-role only (`:44-60`). That function is covered in the notifications spec.

**Client helpers** (`src/lib/supabase.ts`):

- `createClient<Database>` reads `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` and logs a console error if either is missing. It falls back to `http://127.0.0.1:54321` and `'missing-key'`. Options: `persistSession`, `autoRefreshToken`, `detectSessionInUrl`.
- `unwrap(res)` throws `AppError(friendlyError(msg))`.
- `friendlyError`: codes not in the map pass through when the message is under 120 characters; anything else becomes "Something went wrong. Please try again."

## 7. Triggers & jobs

| Trigger | Table / event | Function | Effect |
|---|---|---|---|
| `on_auth_user_created` | `auth.users` AFTER INSERT | `handle_new_user` (`0100:169-182`) | Inserts `profiles` with email, phone, verified flags and `raw_user_meta_data` first_name/last_name/avatar_url. Also inserts `user_roles('tenant')` and default `notification_prefs`. All `on conflict do nothing`. |
| `on_auth_user_contact_updated` | `auth.users` AFTER UPDATE OF email, phone, email_confirmed_at, phone_confirmed_at | `handle_user_contact_update` | Mirrors contact fields and verified flags into `profiles`. Redefined in `0150:136-145` to skip `is_deleted` rows, so an anonymised profile isn't re-filled. |
| `profiles_touch`, `app_config_touch`, `notification_prefs_touch` | BEFORE UPDATE | `touch_updated_at` | sets `updated_at = now()` |

No cron jobs belong to this area.

## 8. State machines

```mermaid
stateDiagram-v2
  [*] --> Anonymous
  Anonymous --> OTPSent: signInWithOtp (email/phone)
  OTPSent --> OTPSent: resend (30s cooldown)
  OTPSent --> SignedIn: verifyOtp ok
  Anonymous --> SignedIn: OAuth redirect / demo password
  SignedIn --> ProfileIncomplete: profiles.first_name is null
  ProfileIncomplete --> Ready: complete_signup
  SignedIn --> Ready: first_name present
  ProfileIncomplete --> Anonymous: "Not you? Log out"
  Ready --> Anonymous: signOut / is_deleted detected
```

**Active mode.** Every user starts as `tenant`.

```
tenant ──choose_listing_role(owner|broker)──▶ owner|broker
tenant|owner|broker|creator|admin ──set_active_mode(m) [has_role(m)]──▶ m
```

`MODE_HOME`: `tenant → /`, `owner → /owner`, `broker → /broker`, `creator → /creator`, `admin → /admin` (`AuthProvider.tsx:10-12`).

`MODE_LABEL`: Tenant, Owner, Agent, Content creator, Dwello admin (`:13-15`).

## 9. Notifications emitted

None from this area. Two related pieces live here:

- `AppShell.useNotificationStream` subscribes to `notifications` INSERTs for `user_id = me` (`AppShell.tsx:35-53`).
  - For `NEW_MESSAGE` it only invalidates `['threads']`.
  - For any other type it toasts `NOTIFY[type].title(payload)` when that copy exists, then invalidates every query.
- `AuthProvider` invalidates every query on every `onAuthStateChange` (`AuthProvider.tsx:39-42`).

## 10. Edge cases & decisions

- **Auth context state** (`AuthProvider.tsx`):
  - `loading` stays true until `getSession()` resolves, plus the profile and roles queries when a user is signed in.
  - `activeMode` falls back to `tenant` when signed out.
  - `needsProfile` means the profile row exists with no `first_name`.
  - `config` is loaded for everyone (anon included) with a 60 s `staleTime`.
- **Resume after login:** `onSuccess` runs in `setTimeout(cb, 0)`, after `refresh()`, so the RLS-scoped queries settle first (`AuthModal.tsx:46-47`). Closing the modal manually drops the pending callback (`:54`).
- **Rail items per mode** (`AppShell.tsx:20-31`):
  - tenant (and logged-out): Home, Favourites (drawer), Messages (drawer), Calendar, Map.
  - broker: Leads (`/broker`), Wallet, Messages, Calendar.
  - owner: Home (`/owner`), Messages, Calendar.
  - creator: Requests (`/creator`) only.
  - admin: Admin (`/admin`) only.
  - Signed-out users always get the tenant set (`:64`).
- **Rail layout:**
  - Desktop: fixed 64 px rail (`w-rail`, `md:flex`). Logo at the top links to `MODE_HOME[activeMode]`. Then the items, the bell (signed-in only), the profile avatar, and the decorative `PottedPlant`.
  - Mobile: a bottom tab bar, 64 px tall with a safe-area inset. It shows **only the first 4 items** (`items.slice(0, 4)`, `AppShell.tsx:118`), plus "Alerts" (bell, signed-in only) and "Profile". The tenant **Map** item is therefore not on mobile.
- **Drawers:**
  - `ShellContext` holds `drawer ∈ {favourites, messages, null}`, `threadId` and `rolePickerOpen`.
  - `openFavourites` toggles. `openMessages(threadId?)` opens the drawer, straight into a thread if one is given.
  - Any `pathname` change closes the drawer (`AppShell.tsx:65`).
  - A NavLink only shows as active when no drawer is open.
- **Search carry-over:** going from `/` to `/map` (or back) keeps `location.search` (`AppShell.tsx:73-74`).
- **Accessibility:** a "Skip to content" link targets `#main`. Icon buttons have `aria-label`s. Touch targets are at least 44 px.
- **SettingsShell** (`SettingsShell.tsx`):
  - No rail.
  - Serif `Wordmark` and the breadcrumb "Home > Account settings" sit on one line. `/settings/delete-account` adds "> Delete my account".
  - Left nav: Personal information, Notifications, Blocked users, Help & support. The active item is underlined. On mobile the nav becomes a horizontally scrolling row.
  - The delete page drops the nav and centres its content.
  - `RequireAuth` wraps only the content area. The header renders even when the user is signed out.
  - `SettingsHeading` is the shared title and subtitle component.
- **Not-yet-configured providers** are detected up front through `/auth/v1/settings`. `providerEnabled` returns `undefined` when the settings are unknown, in which case the attempt goes ahead and the error mapping handles any failure.
- **Banned users** (deleted accounts): GoTrue's "banned" message maps to the "This account has been deleted…" copy in both `authErrorMessage` and the OTP step.
- **Demo switcher passwords:** seeded accounts use the shared password `dwello-demo`, which is visible in the bundle. That's acceptable only because the switcher renders only when `demo_mode` is on.

## 11. Test coverage (`scripts/test-db.mjs`)

**"▶ RLS / privacy"** (`:53-72`):

- anon can't read `profiles`.
- A tenant reads only their own profile.
- `profile_cards` has no phone or email.
- A client can't `UPDATE profiles.active_mode`.
- A client can't `INSERT user_roles`.
- `choose_listing_role('creator' | 'admin')` raises `ROLE_NOT_SELF_SERVE`.
- `create_lead` is internal-only.

**"▶ config guard rails"** (`:241-247`):

- A window over 20 is refused.
- A 3-minute window is refused outside `demo_mode` and allowed inside it.
- A non-admin `admin_update_config` raises `ROLE_REQUIRED`.

**Phase 3 admin** (`:277-279`): `admin_grant_role('creator')` plus localities; the user search finds users by email, with their roles.

**Phase 6** (`:582-583`, `:649-659`):

- A client can't set `profiles.email` / `profiles.phone`.
- Deleted accounts are refused by role-gated RPCs (`ACCOUNT_DELETED`).
- The contact sync can't re-fill an anonymised profile.

**Suspension** (`:532-538`): `ACCOUNT_SUSPENDED` from `require_role`.

**Not covered:**

- `complete_signup` validation (`NAME_REQUIRED`, `MUST_BE_18`).
- `set_active_mode` without the role.
- `choose_listing_role('broker')` creating a wallet and broker profile.
- Any frontend auth flow. There are no UI or e2e tests.

## 12. Known gaps / divergences from `DWELLO_LOVABLE_PROMPT (claude code).md`

1. **Direct name writes skip validation.** The column grant still lets a client `UPDATE profiles SET first_name/last_name/date_of_birth/avatar_url` directly (`0100:293`). That bypasses `update_legal_name`'s letters-only rule and `complete_signup`'s non-blank check; only the `adult_dob` CHECK still applies to direct writes. It's harmless for business rules, but it's a validation bypass.
2. **Mode switches don't check account state.** `set_active_mode` and `choose_listing_role` check neither `is_deleted` nor `suspended_at`, unlike `require_role`. A suspended user can still switch mode or add a listing role. Any later role-gated RPC refuses them, so the impact is low.
3. **`has_role` leaks role membership.** It is executable by anon and takes an arbitrary `p_user`, so anyone holding a user id can test whether that user is, for example, an admin. Minor, because ids aren't public.
4. **Mobile tab bar drops Map.** The spec says "the icon rail becomes a bottom tab bar". The tab bar keeps the first 4 rail items, so Map isn't reachable from the tenant tab bar on mobile.
5. **Auth OTP resend is 30 s.** The auth modal uses 30 s, matching GoTrue's `max_frequency`. The settings email/phone change flow uses 60 s, so the two OTP flows differ.
6. **`active_mode` allows creator/admin.** The spec describes `active_mode` toggling between tenant and the listing role. The enum and `set_active_mode` also allow `creator` and `admin`, which the profile menu uses to reach those workspaces.
7. **Guards ignore `active_mode`.** `RequireRole` checks role membership only, so e.g. an owner in tenant mode can still open `/owner`.
8. **Apple OAuth exists only in the modal.** The S06 `/signup` page offers Google and Email only, as in the design.
9. **No auto-redirect after first role pick.** `/join` is public and redirects only after a pick. Signing in doesn't auto-route to the role's home; the mode home is used only from the menu, the switcher and the picker.

## 13. Source index

- `src/main.tsx`: QueryClient, AuthProvider, RouterProvider, sonner Toaster (teal success style).
- `src/app/router.tsx`, `src/app/RootLayout.tsx`, `src/app/NotFound.tsx`
- `src/features/auth/AuthProvider.tsx`: session, profile, roles, config context; `MODE_HOME`, `MODE_LABEL`.
- `src/features/auth/AuthModal.tsx`: S15 modal plus `useAuthModal`.
- `src/features/auth/SignUpPage.tsx`: S06 page; `safeNext`.
- `src/features/auth/RolePicker.tsx`: S19 page, S16 dialog, agent localities step.
- `src/features/auth/guards.tsx`: `RequireAuth`, `RequireRole`.
- `src/features/auth/authSettings.ts`: `/auth/v1/settings`, error copy.
- `src/features/auth/SocialButton.tsx`: social button plus Google/Apple icons.
- `src/components/layout/AppShell.tsx`, `ShellContext.tsx`, `ProfileMenu.tsx`, `DemoPersonaSwitcher.tsx`, `SettingsShell.tsx`
- `src/lib/supabase.ts`: client, `unwrap`, `AppError`, error-code copy map.
- `src/lib/queryClient.ts`: defaults (30 s stale, retry 1, global mutation error toast).
- `src/lib/serverTime.ts`: `useServerOffset`, `useServerNow`, `useCountdown`.
- `supabase/migrations/20261130000100_core.sql`, `20261130000900_hardening.sql`
- Later redefinitions:
  - `20261130001300_reservations_leads_wallet.sql:230-249`: `profile_cards`.
  - `20261130001400_calendar_chat_moderation.sql:68-85`: `suspended_at`, `require_role`.
  - `20261130001500_settings_notifications.sql:22-27, 136-145`: `my_auth_methods`, contact sync.
- `supabase/config.toml`, `supabase/templates/otp.html`
- `scripts/test-db.mjs`
