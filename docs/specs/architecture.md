# Dwello — Architecture

Status: describes the code as of 2026-12-01 (Phases 1–6 built). Source of product intent: `DWELLO_LOVABLE_PROMPT (claude code).md` (PART A = BRD rules BR-001…BR-013, design conflicts #1–#10). Schema reference: [data-model.md](data-model.md). Behaviour per domain: [features/](features/).

---

## 1. System overview

```mermaid
flowchart LR
  subgraph Browser["Browser (React SPA, Vite)"]
    UI[features/* pages & drawers]
    RQ[TanStack Query cache]
    SB[supabase-js client]
    UI --> RQ --> SB
  end
  subgraph Supabase
    PR[PostgREST<br/>tables · views · RPC]
    GT[GoTrue Auth<br/>email OTP · phone OTP · OAuth]
    ST[Storage<br/>3 buckets · TUS]
    RT[Realtime<br/>postgres_changes]
    PG[(Postgres<br/>RLS + SECURITY DEFINER RPCs)]
    CR[pg_cron · pg_net]
    EF[Edge Function<br/>send-notifications]
    VA[Vault secrets]
  end
  SB -->|REST/RPC| PR --> PG
  SB --> GT
  SB --> ST
  SB <-->|websocket| RT
  RT --- PG
  CR -->|every minute| PG
  CR -->|net.http_post| EF
  VA -.url + service key.-> CR
  EF -->|claim_notifications_for_email| PG
  EF -->|e-mail| Resend[(Resend API)]
  EF -->|WhatsApp stub| WA[(WHATSAPP_API_URL)]
```

Core principle (README.md:5, migrations 0100 header): **every business rule lives in Postgres**. Clients read through RLS-filtered tables/views and change state only through `SECURITY DEFINER` RPCs that check the caller's role and the row's current state. The UI mirrors rules purely as convenience.

---

## 2. Tech stack (package.json)

| Layer | Package | Version (range) |
|---|---|---|
| UI runtime | react / react-dom | ^18.3.1 |
| Routing | react-router-dom | ^6.28.0 (`createBrowserRouter`) |
| Server state | @tanstack/react-query | ^5.62.0 |
| Backend SDK | @supabase/supabase-js | ^2.46.1 |
| Forms / validation | react-hook-form ^7.53.2, zod ^3.23.8, @hookform/resolvers ^3.9.1 | |
| Primitives | @radix-ui/react-{dialog ^1.1.2, dropdown-menu ^2.1.2, popover ^1.1.2, radio-group ^1.2.1, slider ^1.2.1, slot ^1.1.0, switch ^1.1.1, tabs ^1.1.1} | |
| Styling | tailwindcss ^3.4.15, tailwindcss-animate ^1.0.7, class-variance-authority ^0.7.1, clsx ^2.1.1, tailwind-merge ^2.5.4 | |
| Dates | date-fns ^4.1.0, @date-fns/tz ^1.2.0 (Asia/Kolkata) | |
| Maps | leaflet ^1.9.4, leaflet.markercluster ^1.5.3 (OSM tiles, no key) | |
| Uploads | tus-js-client ^4.3.1 (Supabase Storage resumable) | |
| Icons / toasts | lucide-react ^0.460.0, sonner ^1.7.0 | |
| Build | vite ^5.4.11, @vitejs/plugin-react ^4.3.4, typescript ^5.6.3, postcss ^8.4.49, autoprefixer ^10.4.20 | |
| Test DB | @electric-sql/pglite ^0.3.15 (in-process Postgres) | |
| Edge runtime | Deno; `https://esm.sh/@supabase/supabase-js@2.46.1` | |

npm scripts: `dev` (vite) · `build` (`tsc -b && vite build`) · `typecheck` · `preview` · `test:db` · `gen:types` · `test:concurrency`.

---

## 3. Repository layout

```
index.html, vite.config.ts, tailwind.config.ts, postcss.config.js, tsconfig.json
public/                  favicon.svg, design-screens/S01–S27 (*.jpg, reference designs)
src/
  main.tsx               providers + router mount
  index.css              Tailwind layers, Leaflet pin styles, grid view-transition CSS
  app/                   router.tsx, RootLayout.tsx, NotFound.tsx
  lib/                   supabase.ts (client, unwrap, AppError, error copy), database.types.ts (generated),
                         queryClient.ts, serverTime.ts, utils.ts (cn, en-IN/IST formatting), media.ts
  components/
    ui/                  button, input, dialog, dropdown, tabs, misc (+ index.ts barrel)
    layout/              AppShell, SettingsShell, ShellContext, ProfileMenu, DemoPersonaSwitcher
    map/                 leaflet.ts (OSM_TILES), ListingsMap, ListingPinMap, PinPicker
    illustrations.tsx    ShieldLogo, PottedPlant, Mailbox, … (placeholder SVGs)
  features/<domain>/     auth search listings favourites reservations owner creator leads wallet
                         calendar messaging moderation notifications settings admin
supabase/
  config.toml            local stack config (auth, OTP, SMS, OAuth, storage)
  migrations/            18 files, 20261130000100 … 20261130001800 (one per domain/phase)
  seed.sql               demo data (created via the real RPCs)
  templates/otp.html     e-mail template printing {{ .Token }}
  functions/send-notifications/index.ts
scripts/                 pglite-supabase.mjs, test-db.mjs, gen-types.mjs, concurrency-test.mjs
dist/                    build output (committed-untracked; not source)
```

**Feature-folder convention (NFR-05).** Each `src/features/<domain>/` owns its pages, components, hooks and data access. Data access lives in `api.ts` where a domain has one (`favourites`, `listings`, `search`, `calendar`, `messaging`, `moderation`, `notifications`, `reservations`); other domains keep `useQuery`/`useMutation` inline in the page component. Cross-domain imports are by public component/hook (e.g. `AppShell` imports `FavouritesDrawer`, `MessagesDrawer`, `NotificationBell`).

---

## 4. Frontend architecture

### 4.1 Bootstrapping (`src/main.tsx`)

Provider order, outermost first:

1. `QueryClientProvider` (`src/lib/queryClient.ts:4`)
2. `AuthProvider` (`src/features/auth/AuthProvider.tsx`) — session, profile, roles, `app_config`
3. `RouterProvider` (`src/app/router.tsx`) + sonner `Toaster` (top-center; success toasts styled teal for S15 "New code sent")

Inside the router, `RootLayout` (`src/app/RootLayout.tsx`) adds providers that need navigation: `AuthModalProvider` → `ShellProvider` → `<Outlet/>`, plus `DemoPersonaSwitcher` and `ScrollRestoration`.

### 4.2 Routes (`src/app/router.tsx`)

Persona areas are code-split with `React.lazy` + `Suspense(<Spinner/>)`; tenant home, shell, sign-up and role picker stay in the main bundle.

| Path | Element | Guard | Shell |
|---|---|---|---|
| `/signup` | SignUpPage (S06) | — | none |
| `/settings` → `/settings/personal` | redirect | — | SettingsShell |
| `/settings/personal` · `notifications` · `blocked` · `help` · `delete-account` | PersonalInfoPage · NotificationsPage · BlockedUsersPage · HelpPage · DeleteAccountPage | (pages handle auth) | SettingsShell |
| `/` | HomePage (S01/S02) | public | AppShell |
| `/map` | MapPage (lazy) | public | AppShell |
| `/listing/:id` · `/listing/:id/photos` | ListingDetailPage · PhotoTourPage (lazy) | public | AppShell |
| `/join` | RolePickerPage (S19) | — | AppShell |
| `/calendar` | CalendarPage | `RequireAuth` | AppShell |
| `/owner` · `/owner/new` | OwnerDashboard · OwnerRequestForm | `RequireRole owner` | AppShell |
| `/creator` · `/creator/assignment/:id` | CreatorDashboard · CreatorTaskPage | `RequireRole creator` | AppShell |
| `/broker` · `/broker/wallet` | BrokerDashboard · WalletPage | `RequireRole broker` | AppShell |
| `/admin` | AdminConsole | `RequireRole admin` | AppShell |
| `*` | NotFound | — | AppShell |

Guards (`src/features/auth/guards.tsx`) are UI-only: `RequireAuth` renders an EmptyState with "Log in or sign up" (opens the auth modal, never navigates); `RequireRole` redirects to `/join` for `owner`/`broker` and to `/` for `creator`/`admin`.

### 4.3 Shells & global UI state

- **AppShell** (`src/components/layout/AppShell.tsx`): 64–75 px fixed left icon rail on desktop, bottom tab bar on mobile. Rail items depend on `profiles.active_mode` (`railItems`, line 20):
  - tenant: Home, Favourites (drawer), Messages (drawer), Calendar, Map
  - owner: Home(`/owner`), Messages, Calendar
  - broker: Leads(`/broker`), Wallet, Messages, Calendar
  - creator: Requests(`/creator`) · admin: Admin(`/admin`)
  - Home ⇄ Map carry the current search params.
  - Also mounts `ProfileMenu`, `NotificationBell`, `RolePickerDialog`, `FavouritesDrawer`, `MessagesDrawer`, and `useNotificationStream` (Realtime INSERT on `notifications` → toast via `NOTIFY` copy + `invalidateQueries()`; `NEW_MESSAGE` only invalidates `['threads']`).
- **SettingsShell**: no rail; serif "Dwello" wordmark + breadcrumb; left nav (scrolling tab row on phones).
- **ShellContext** (`ShellContext.tsx`): `drawer: 'favourites'|'messages'|null`, `threadId`, `openMessages(threadId?)`, `rolePickerOpen`. Drawers close on route change.
- **AuthModalProvider** (`features/auth/AuthModal.tsx`): S15 modal; callers pass a reason and resume their action after login.
- **AuthProvider**: exposes `session, userId, profile, roles, hasRole, activeMode, config, needsProfile, refresh, signOut`; `MODE_HOME`/`MODE_LABEL` maps (line 10). If the loaded profile has `is_deleted`, it signs out and clears the cache (line 65–67).
- **DemoPersonaSwitcher**: rendered only when `app_config.demo_mode`; signs in with password `dwello-demo` as 7 seeded personas.

### 4.4 Data access conventions

- **Client**: `createClient<Database>(VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, { persistSession, autoRefreshToken, detectSessionInUrl })` (`src/lib/supabase.ts:12`). Logs an error (does not throw) when env vars are missing.
- **Typed calls**: `supabase.from('<table|view>')` and `supabase.rpc('<fn>', args)` are typed by `src/lib/database.types.ts`; helpers `Tables<>`, `Views<>`, `Enums<>`, `RpcReturns<>`, `RpcArgs<>` are used for component types (e.g. `features/listings/api.ts`).
- **`unwrap(res)`** (`supabase.ts:17`) returns `data` or throws `AppError`. `AppError.code` = text before the first `:` of the Postgres exception message (RPCs raise `CODE` or `CODE:detail`); `message` = `friendlyError()` copy from the `ERRORS` map (~60 codes, `supabase.ts:31–89`), else the raw message if < 120 chars, else a generic line.
- **Query client defaults** (`queryClient.ts`): `staleTime 30s`, `refetchOnWindowFocus`, `retry 1`; every mutation's default `onError` toasts the error message.
- **Query keys**: arrays, domain first, then sub-resource, then scoping args (usually `userId`), so invalidation by prefix works. Prefixes in use: `['listings', 'search'|'list'|'count'|'places'|'nearby', …]`, `['listing', id(, 'agent')]`, `['favourites', userId]`, `['reservations', 'mine', userId]`, `['calendar', userId]`, `['contact', eventId]`, `['threads', …]`, `['messages', threadId]`, `['owner', 'properties'|'calendar', userId]`, `['creator', 'profile'|'assignments'|'task', …]`, `['broker', 'inbox'|'metrics'|'profile'|'wallet'|'ledger'|'topups', userId]`, `['admin', 'requests'|'leads'|'reports'|'topups'|'brokers'|'user-search'|'unassigned-*', …]`, `['notifications', 'list'|'unread', userId]`, `['me', 'profile'|'roles'|'auth-methods', …]`, `['blocked-users', userId]`, `['app-config']`, `['auth-settings']`, `['server-offset']`, `['attachment', path]`.
- **Realtime subscriptions** (`supabase.channel(...).on('postgres_changes', …)`), each invalidating its domain prefix:

| Channel | Table / filter | Where |
|---|---|---|
| `notifications:{uid}` | notifications INSERT, `user_id=eq` | AppShell |
| `owner-notifs:{uid}` | notifications INSERT | OwnerDashboard |
| `creator-asg:{uid}` | creator_assignments *, `creator_id=eq` | CreatorDashboard |
| `lead-attempts:{uid}` | lead_attempts *, calendar_events * (`broker_id=eq`) | BrokerDashboard |
| `wallet:{uid}` | wallet_topup_requests *, wallet_transactions INSERT | WalletPage |
| `calendar:{uid}` | calendar_events *, visit_reservations * (RLS-filtered) | calendar/api.ts |
| `messages:{threadId}` | messages INSERT + UPDATE (read receipts), `thread_id=eq` | messaging/api.ts |

### 4.5 Server time (`src/lib/serverTime.ts`)

- `useServerOffset()` — calls RPC `server_now()`, offset = server − midpoint of request RTT; cached 5 min.
- `useServerNow(intervalMs=1000)` — ticking `Date.now() + offset`.
- `useCountdown(deadline)` → `{ ms, expired, label }` (`h m` or `mm:ss`).
Used for every lead/creator-offer countdown and "Contact details unlock at …". The client clock is used only for UI conveniences: the OTP Resend throttles (30 s in the login modal, 60 s in settings) and the owner form's "at least 2 hours ahead" pre-check (`OwnerRequestForm.tsx:42`). Servers re-check every deadline regardless.

### 4.6 Formatting & media (`src/lib/utils.ts`, `src/lib/media.ts`)

- `formatINR` / `formatRent` (`₹35,000/month`) / `formatNumber` — `Intl.NumberFormat('en-IN')`, null → `—`.
- `IST = 'Asia/Kolkata'`, `toIST`, `formatIST(d, 'EEE, d MMM · h:mm a')`, `istInstant(yyyy-MM-dd, h, m)`, `todayIST()`, `relativeTime`.
- `listingMeta()` → `"2 BHK · 1,200 sq.ft · Fully furnished"`; `FURNISHING_LABEL`, `PROPERTY_TYPE_LABEL`; `formatPhone('+91XXXXXXXXXX') → '+91-XXXXXXXXXX'`; `newIdempotencyKey()` = `crypto.randomUUID()`.
- `cn()` uses `extendTailwindMerge` so custom font-size (`text-display|h2|h3|body`) and radius tokens aren't mistaken for colours.
- `mediaUrl(path, 'thumb'|'card'|'detail'|'full')` widths 160/480/1200/2000. Unsplash URLs get `w`/`q`; storage paths use Supabase image transformations (`resize: cover, quality 70`); videos and `full` use the plain public URL. `avatarUrl()` → 160×160 transform from `avatars`.

### 4.7 Design system

`tailwind.config.ts` tokens:

| Token | Value |
|---|---|
| font `sans` / `serif` | Inter / Fraunces (settings wordmark) |
| sizes `display/h2/h3/body/sm/xs` | 28/22/18/16/14/12 px (display–h3 weight 600) |
| `primary` / `hover` / `soft` | `#2354B0` / `#1C4592` / `#E9F1FF` |
| `surface` / `muted` / `band` | `#FFFFFF` / `#F4F8FC` / `#F2F2F2` |
| `ink` / `ink-muted` / `line` | `#1A1A1A` / `#6B7280` / `#E5E7EB` |
| `danger` `success` `info` `neutral` `warn` (+`-soft`) | `#D92D20` `#067647` `#175CD3` `#475467` `#B54708` |
| `teal.bg/line/fg` | `#E8F7F4` / `#7CCFC0` / `#1F7A6A` (S10 notice) |
| radius `card/input/modal/img` | 12/10/16/12 px |
| shadow `card`, `pop`; spacing `rail` | 75 px |

`src/index.css`: global focus ring (`ring-2 ring-primary ring-offset-2`), Leaflet pin classes (`.dw-price-pin`, `.dw-cluster-pin`, `.dw-house-pin`), and the browse-grid filter transition (`.dw-stale` dimming, `.dw-progress` bar, View Transitions under `:root.dw-grid-vt`, reduced-motion fallback) driven by `features/search/gridTransition.tsx`.

UI primitives (`src/components/ui`): `Button` (cva variants `primary|outline|secondary|ghost|danger|danger-link|link`, sizes `sm|md|lg|icon|none`, pill-shaped), `Input`, `Textarea`, `Select`, `Label`, `Field`, `FloatingInput`, `Dialog`/`DialogContent`/`DialogFooter`/`DrawerContent`, `Menu*` (Radix dropdown), `Tabs*`, `StatusPill` (tones `success|info|neutral|warn|danger|primary`), `Switch`, `RangeSlider`, `RadioCards`/`RadioCard`, `Skeleton`, `Spinner`, `EmptyState`, `ErrorState`, `Avatar` (initials fallback), `DetailRows` (S09 table), `PageHeader`.

---

## 5. Backend architecture

### 5.1 Supabase services used

| Service | Use |
|---|---|
| Postgres + PostgREST | all data; RLS on every table; RPCs for every state change |
| Auth (GoTrue) | email OTP (6 digits), phone OTP (+91, needs SMS provider), Google/Apple (disabled until configured), password (demo accounts) |
| Storage | `listing-media` (public), `chat-attachments` (private, signed URLs 1 h), `avatars` (public); TUS resumable uploads, image transformations |
| Realtime | `postgres_changes` on 9 published tables (below) |
| pg_cron + pg_net | four every-minute jobs |
| Vault | `dwello_functions_url`, `dwello_service_role_key` for the notification job |
| Edge Functions | `send-notifications` (e-mail via Resend, WhatsApp stub) |

### 5.2 Security model

1. **RLS on every table**; SELECT policies scope rows to owner/participant/admin (see data-model §RLS).
2. **No client writes to status-bearing tables**: `revoke insert, update, delete … from anon, authenticated` on `user_roles, app_config, notifications, owner_requests, creator_profiles, creator_assignments, listings, broker_profiles, wallets, wallet_transactions, wallet_topup_requests, visit_reservations, leads, lead_attempts, blocks, calendar_events, threads, reports`. Exceptions with column-/policy-limited writes: `profiles` (UPDATE of `avatar_url` only since 1700; names/DOB via `update_legal_name`/`complete_signup`), `notification_prefs` (UPDATE of `messages_whatsapp, updates_whatsapp, updates_email`), `favourites` (own rows), `listing_media` (draft creator), `rooms` (DELETE by draft creator), `messages` (INSERT through the masking trigger).
3. **SECURITY DEFINER RPCs** with `set search_path = public`. Role gate `require_role(role)` (0100:110, final 1400:70) raises `AUTH_REQUIRED`, `ROLE_REQUIRED:<role>`, `ACCOUNT_DELETED`, or (non-admin) `ACCOUNT_SUSPENDED`. Each RPC re-validates current state (`FOR UPDATE` row locks, status guards) and raises a code the UI maps to copy.
4. **EXECUTE hardening**: 0900 revoked internal helpers/jobs/triggers from `public, anon, authenticated`. 1700 then restated every function's grants explicitly: EXECUTE is revoked from `PUBLIC` and `anon` (Postgres's default PUBLIC grant had left about 30 RPCs reachable by anon), and authenticated/service_role keep what they had. Anon keeps only the browse and RLS helpers (`server_now, cfg, get_listing_agent, can_see_listing, is_admin, is_draft_creator, lead_token_cost, event_host, event_unlocked, thread_unlocked, validate_visit_slot, is_* RLS predicates, has_attempt_on_lead`). `has_role` is not client-callable. `claim_notifications_for_email` / `release_notification_claim` are service-role only. **New functions must `revoke … from public, anon` and `grant … to authenticated` explicitly.**
5. **PII gate**: `profiles` readable by self/admin only; counterparts are shown through `profile_cards` (first name, last initial, avatar; hides a tenant from an agent before unlock) and RPCs that return first names only; phone/email only via `get_counterpart_contact` after `unlock_at`.
6. **Roles** live in `user_roles` only; self-serve roles are `owner`/`broker` (`choose_listing_role`); `creator` via `admin_grant_role`; `admin` via the database.

### 5.3 Migrations (apply in filename order)

| # | File | Purpose |
|---|---|---|
| 0100 | `20261130000100_core.sql` | pgcrypto; all base enums; `profiles`, `user_roles`, `app_config` (single row + CHECKs), `notifications`, `notification_prefs`; helpers `cfg, has_role, is_admin, require_role, server_now, notify, notify_admins, mark_notifications_read`; auth triggers `handle_new_user` (profile + tenant role + prefs), `handle_user_contact_update`; view `profile_cards`; RPCs `complete_signup, choose_listing_role, set_active_mode, admin_grant_role, admin_update_config` |
| 0200 | `…000200_owner_creator.sql` | `owner_requests`, `creator_profiles`, `creator_assignments`; `dispatch_creator` (BR-003), `submit_owner_request` (BR-001), `cancel_owner_request`, creator RPCs, `record_onsite_payment` (BR-002), `admin_assign_creator`, `expire_creator_assignments`; RLS helpers `is_request_owner/creator` |
| 0300 | `…000300_listings.sql` | `listings`, `rooms`, `listing_media`, `favourites`; `can_see_listing`, `is_draft_creator`; checklist (`refresh_creator_checklist`, media/room triggers); `creator_save_listing`, `creator_upsert_room`, `creator_submit` (BR-004/005/007), `owner_set_listing_status`; view `listing_cards` |
| 0400 | `…000400_leads_wallet.sql` | `broker_profiles`, `wallets`, `visit_reservations` (+`set_unlock_at` trigger), `leads`, `lead_attempts`, `wallet_transactions`, `blocks`; metrics/ranking (`broker_metrics`), `dispatch_next_attempt`, `create_lead`, `accept_lead` (only token debit), `reject_lead`, `expire_and_advance`, admin lead/wallet RPCs, `broker_lead_inbox`, `get_listing_agent`, `reserve_visit`, `cancel_reservation`, `close_listing_pipeline` |
| 0500 | `…000500_calendar.sql` | `calendar_events`; `unlock_event`, `process_calendar` (BR-012/013), `schedule_visit` (BR-011), `get_counterpart_contact`, `my_calendar`, `my_reservations` |
| 0600 | `…000600_messaging.sql` | `threads`, `messages`; `thread_unlocked`, `mask_contact`, `messages_before_insert` trigger, `mark_thread_read`, `my_threads` |
| 0700 | `…000700_moderation_settings.sql` | `reports`; `block_user`, `unblock_user`, `my_blocked_users`, `submit_report`, `admin_set_report_status`, first `delete_my_account` |
| 0800 | `…000800_storage.sql` | buckets `listing-media`, `chat-attachments`, `avatars` + `storage.objects` policies |
| 0900 | `…000900_hardening.sql` | EXECUTE revocations; Realtime publication; `notifications.emailed_at`; `claim_notifications_for_email` |
| 1000 | `…001000_cron.sql` | `pg_cron`, `pg_net`; schedules 4 jobs (send-notifications via `app.settings.*` GUCs — superseded by 1600) |
| 1100 | `…001100_favourite_cards.sql` | `my_favourites()` (cards survive INACTIVE listings) |
| 1200 | `…001200_creator_field_app.sql` | Phase 3: `creator_assignments.reject_reason, verification_checks`; `creator_active_load`; dispatch = fewest active jobs; new `creator_respond(…, p_reason)`, `creator_set_availability(…, p_localities)`, `creator_mark_verified(…, p_checks)`; stricter checklist (≥5 property photos, ≥2 area items, all S11 fields, 3 highlights); `creator_set_address`, `creator_reorder_media`, `creator_tag_media`; `my_owner_requests`; admin `admin_search_users, admin_set_creator_localities, admin_creators, admin_requests` |
| 1300 | `…001300_reservations_leads_wallet.sql` | Phase 4: `wallet_txn_type += ADJUSTMENT`; slot rule 09:00–19:00; Without-Broker → DRAFT event + `VISIT_REQUESTED`; cancel closes at `unlock_at`; `event_unlocked`, `tenant_unlocked_for_broker`, `tenant_hidden_from_viewer`; tenant masking in `broker_lead_inbox`, `my_calendar`, `my_threads`, `profile_cards`; richer `my_broker_metrics`; `wallet_topup_requests` + top-up RPCs; `admin_correct_wallet`, `my_wallet_ledger`, `admin_leads`, `admin_topup_requests`; Realtime += 3 tables |
| 1400 | `…001400_calendar_chat_moderation.sql` | Phase 5: contact gate returns no row before unlock; new `mask_contact` (Indian phone formats, `[at]/[dot]` e-mails); `profiles.suspended_at` + suspension in `require_role`; message attachments + listing-closed/suspended checks; `messages_after_insert` (`NEW_MESSAGE`); `replica identity full` on messages; `my_threads` (+`blocked_by_me`, `unlocked`); `block_user` re-dispatches; `admin_reports`, `admin_set_listing_inactive`, `admin_suspend_user`; claim fn returns WhatsApp prefs |
| 1500 | `…001500_settings_notifications.sql` | Phase 6: `update_legal_name`, `my_auth_methods`, `my_blocked_users` (+role), final `delete_my_account` (bans auth user, revokes sessions), contact-sync guard for deleted users, `my_threads` (+`counterpart_deleted`), `RECIPIENT_DELETED` in message trigger, `my_notification_summary` |
| 1600 | `…001600_notifications_cron_vault.sql` | re-schedules `dwello-send-notifications` to read URL + key from Vault |
| 1700 | `…001700_fixes.sql` | fixes from [known-issues](known-issues.md): cancelled-request guard, replacement creator, address privacy (`my_creator_requests`), Without-Broker unlock, block/suspension gates, takedown flag, e-mail retry, explicit EXECUTE grants (no PUBLIC), profile name grant removed |
| 1800 | `…001800_followups.sql` | `is_blocked_between` internal-only; `owner_requests_cancelled` trigger (draft offline + creator notified on every cancel path, incl. owner deletion); reinstating an agent clears both suspension flags |

### 5.4 Timed jobs (pg_cron, all `* * * * *`)

| Job | Calls | Idempotency |
|---|---|---|
| `dwello-expire-and-advance` | `expire_and_advance()` — expire PENDING lead attempts past deadline, dispatch next | `FOR UPDATE SKIP LOCKED` + `decision='PENDING'` guard; `dispatch_next_attempt` no-ops if a PENDING attempt exists (+ partial unique index) |
| `dwello-expire-creator-offers` | `expire_creator_assignments()` | SKIP LOCKED + status guard; re-dispatch only if still the current assignment |
| `dwello-process-calendar` | `process_calendar()` — unlock notifications, then `UNLOCKED → HANDED_OFF_OFFLINE` once visit time passes | `unlocked_4hr_flag` guard; access never depends on this job (`get_counterpart_contact` checks `now() >= unlock_at`) |
| `dwello-send-notifications` | `net.http_post(<vault url>/send-notifications, Bearer <vault service key>)` | no-op until both Vault secrets exist; rows claimed by `emailed_at` in one `UPDATE … RETURNING … SKIP LOCKED` |

The cron migration is skipped by the PGlite harness; tests call the job functions directly.

### 5.5 Realtime publication `supabase_realtime`

`messages` (replica identity full → UPDATE payloads for read receipts), `notifications`, `lead_attempts`, `calendar_events`, `creator_assignments`, `visit_reservations` (0900:474), `wallet_topup_requests`, `wallet_transactions`, `leads` (1300:470). RLS applies to change delivery.

### 5.6 Storage buckets (0800)

| Bucket | Public | Limit | MIME | Write rule |
|---|---|---|---|---|
| `listing-media` | yes | 200 MiB | jpeg, png, webp, mp4, quicktime, webm | INSERT/DELETE when first path segment is a listing id the caller is the DRAFT creator of |
| `chat-attachments` | no | 10 MiB | jpeg, png, webp, pdf | SELECT/INSERT when first segment is a thread id the caller participates in; message trigger also requires `attachment_path LIKE '<thread_id>/%'` |
| `avatars` | yes | 5 MiB | jpeg, png, webp | INSERT/UPDATE when first segment = `auth.uid()` |

Project-level `[storage] file_size_limit = "200MiB"`. Creator uploads use TUS (6 MB chunks) — see [features/owner-creator-publish.md](features/owner-creator-publish.md).

### 5.7 Edge Function `send-notifications` (`supabase/functions/send-notifications/index.ts`)

- Rejects requests whose `Authorization` ≠ `Bearer SUPABASE_SERVICE_ROLE_KEY` (403).
- Calls `claim_notifications_for_email(100)` (rows < 1 day old, not yet claimed, recipient not deleted).
- `TEMPLATES` map: 15 notification types → subject/body/category (`account` for all except `NEW_MESSAGE` = `messages`, e-mail disabled). No `updates` category templates exist yet.
- Channels: e-mail if category `account` (always) or `updates` & `updates_email`; WhatsApp if `messages_whatsapp` (or `updates_whatsapp` for updates).
- Without `RESEND_API_KEY` → dry-run log; without `WHATSAPP_API_URL`/`TOKEN` → masked-number log. `MAIL_FROM` default `Dwello <no-reply@dwello.in>`.
- Returns `{ claimed, emailed, whatsapped }`. Since 1700, a failed e-mail calls `release_notification_claim(id)`, so the next run retries it. The claim skips rows with `send_attempts ≥ 5`. Templates now cover every bell type, including admin queue types, `RESERVATION_UNASSIGNED` and `REQUEST_CANCELLED`.

---

## 6. Configuration

| Item | Where | Notes |
|---|---|---|
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | `.env.local` (template `.env.example`) | publishable/anon key from `supabase start` |
| `@` alias → `src` | `vite.config.ts` | only plugin: `@vitejs/plugin-react` |
| `[api] max_rows = 1000` | `supabase/config.toml` | |
| `site_url`, `additional_redirect_urls` `http://localhost:5173/**`, `127.0.0.1:5173/**` | config.toml `[auth]` | OAuth returns to the exact page |
| Email: `otp_length 6`, `otp_expiry 600`, `max_frequency 30s`, `enable_confirmations false`, `double_confirm_changes false`, `secure_password_change false`; templates magic_link / confirmation / email_change → `templates/otp.html` | `[auth.email]` | code, not link |
| SMS: enabled, `enable_confirmations true`, Twilio `enabled=false` | `[auth.sms]` | UI shows "Phone sign-in isn't set up…" |
| Google / Apple `enabled = false` (`env(GOOGLE_CLIENT_ID)` …) | `[auth.external.*]` | |
| `[db.seed] sql_paths = ["./seed.sql"]` | | applied by `supabase start`/`db reset` |
| Edge env | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `MAIL_FROM`, `WHATSAPP_API_URL`, `WHATSAPP_API_TOKEN` | `supabase secrets set` (hosted) |
| Vault | `dwello_functions_url`, `dwello_service_role_key` | enables the e-mail job |
| Runtime business config | `app_config` row (admin-editable via `admin_update_config`) | see data-model |
| Map tiles | `OSM_TILES` in `src/components/map/leaflet.ts` | swap for production |

---

## 7. Tooling & tests

| Script | What it does |
|---|---|
| `scripts/pglite-supabase.mjs` | `bootDb({seed, log})`: in-process PGlite + pgcrypto, Supabase stubs (roles `anon/authenticated/service_role`; `auth.users/sessions/refresh_tokens/identities`, `auth.uid()` from `request.jwt.claim.sub`; `storage.buckets/objects`, `storage.foldername`; default privileges like Supabase), then every migration in order except `*_cron*`, then optional seed |
| `scripts/test-db.mjs` (`npm run test:db`) | 255 assertions run as real `authenticated`/`anon` users under RLS via `as(uid, fn)` (sets `request.jwt.claim.sub` + `set local role`), `expectError(uid, sql, params, code)`. Sections: seed shape · RLS/privacy · BR-012 unlock · BR-008/010 lead engine · BR-003/004/005 creator flow · config guard rails · Phase 3 · Phase 4 (1-min demo window) · Phase 5 · favourites · Phase 6 |
| `scripts/concurrency-test.mjs` (`npm run test:concurrency`) | Against a real local stack (`SUPABASE_URL`, `SUPABASE_ANON_KEY`): 25 concurrent `accept_lead` (20 distinct keys + 5 shared) + a rival agent → exactly one non-replayed success, one DEBIT, balance −cost; double concurrent `reject_lead` → ≤ 1 PENDING attempt |
| `scripts/gen-types.mjs` (`npm run gen:types`) | Offline type generation: boots PGlite, introspects enums/tables/views/FKs and functions with EXECUTE for `authenticated`, writes `src/lib/database.types.ts` in `supabase gen types` shape plus helpers `Tables, TablesInsert, TablesUpdate, Views, Enums, RpcReturns, RpcArgs` |

---

## 8. Seed data (`supabase/seed.sql`)

All accounts password `dwello-demo`; fixed UUIDs `…0000a1` (admin), `b1–b3` owners, `c1–c3` creators, `d1–d6` agents, `e1–e4` tenants.

| Entity | Seeded |
|---|---|
| Users | Admin Meera Iyer; owners Rahul Sharma, Priya Nair, Vikram Malhotra; creators Arjun Rao (Koramangala, HSR), Sneha Kulkarni (Indiranagar, Whitefield, Koramangala), Imran Qureshi (Sector 42, Dwarka; UNAVAILABLE); 6 agents with varied localities; 4 tenants |
| Wallets | opening CREDITs: d1 40, d2 25, d3 12, d4 3, d5 18, d6 0 (skipped by dispatch) |
| Listings | 24 static (Koramangala, HSR Layout, Indiranagar, Whitefield — Bangalore; Sector 42 — Gurugram; Dwarka — Delhi), 4 SHARED with rooms, 1 RENTED (Banyan Grove Villa), 1 INACTIVE (Cedar Lane Cottage), mixed With/Without broker, Unsplash photos + MDN sample video |
| History | backdated lead attempts per agent → varied `cached_score` |
| Live scenarios | executed through the real RPCs as the acting user (`pg_temp.act_as`): reservations, accepts (`seed-accept-<attempt>` keys), schedules, an unlocked visit, an UNASSIGNED lead, owner requests in DISPATCHING / CREATOR_ASSIGNED / UNASSIGNED / CANCELLED, a creator draft in progress, chat with masked numbers |
| Config | `demo_mode = true`, `broker_response_window_minutes = 15` |

---

## 9. Conventions & error handling

- **Error codes**: RPCs `raise exception 'CODE'` or `'CODE:detail'` (e.g. `ROLE_REQUIRED:broker`, `CHECKLIST_INCOMPLETE:area_media_done`, `INVALID_STATE:PUBLISHED`). UI maps via `ERRORS` in `src/lib/supabase.ts`; unknown codes fall through to the raw message. Adding a new RPC error → add its copy there.
- **One RPC per state change**; jobs and RPCs are idempotent (`accept_lead` idempotency key, `creator_submit` re-submit, `record_onsite_payment`, `admin_decide_topup`, `delete_my_account`, `create_lead` on-conflict).
- **Server time** for all deadlines; client countdowns use `useServerNow`.
- **States**: every list renders Skeleton/Spinner, `EmptyState` (design illustrations), `ErrorState` (with retry), and mutations toast success/error.
- **Copy rules**: "Agent" in UI for `broker`; no `tel:` links, call buttons, ratings or reviews; prices via `formatINR`; times in IST.
- **Code comments** reference BRD ids (`BR-0xx`) and design-conflict numbers (`conflict #n`) at the enforcing site.
- **Mobile**: layouts verified at 360 px; rail → bottom tab bar; drawers become full-width sheets that stop above the tab bar (`bottom-16`), so the tab bar stays visible. Tenants reach Map via a floating button on Home.
