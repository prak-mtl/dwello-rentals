# Dwello — Data Model Reference

Final schema after all 18 migrations in `supabase/migrations/` (later files alter earlier ones; the "src" column cites where each piece is finally defined). Generated client types: `src/lib/database.types.ts` (`npm run gen:types`). Architecture and security model: [architecture.md](architecture.md). Behaviour of each RPC: feature specs in [features/](features/):

- [auth-roles-shell.md](features/auth-roles-shell.md) · [search-listings-favourites.md](features/search-listings-favourites.md) · [owner-creator-publish.md](features/owner-creator-publish.md) · [reservations-leads-wallet.md](features/reservations-leads-wallet.md) · [calendar-messaging-moderation.md](features/calendar-messaging-moderation.md) · [settings-notifications-account.md](features/settings-notifications-account.md)

Conventions: `public` schema, snake_case, `uuid` PKs (`gen_random_uuid()`), `created_at`/`updated_at timestamptz not null default now()` on every table (omitted below), `updated_at` maintained by `touch_updated_at()` BEFORE UPDATE triggers (`*_touch`). User FKs point at `auth.users(id)`. "Client grants" = privileges for `anon`/`authenticated` beyond Supabase defaults after the explicit revokes.

---

> **Migrations 1700 (`20261130001700_fixes.sql`) and 1800 (`20261130001800_followups.sql`) change the final state described below.** 1800 makes `is_blocked_between` internal-only and adds the `owner_requests_cancelled` trigger (a cancelled request's draft goes INACTIVE and the accepted creator is notified, on every cancel path). It also makes `admin_set_broker_suspended(false)` clear `profiles.suspended_at` too. 1700:
> - `listings.taken_down_at timestamptz`: set by `admin_set_listing_inactive`. While it is set, `owner_set_listing_status` refuses with `LISTING_TAKEN_DOWN`.
> - `notifications.send_attempts int not null default 0`: incremented on each claim. The claim skips rows with ≥ 5 attempts, and `release_notification_claim(uuid)` (service_role only) hands a failed row back.
> - `profiles`: the only client-updatable column is now `avatar_url`. Names and date of birth go through `update_legal_name` / `complete_signup`.
> - `is_request_creator` now requires an ACCEPTED assignment, so offered creators can't read `owner_requests` until they accept. New `my_creator_requests()` gives offer facts with `address_line`/`pincode` set to null until acceptance.
> - New: `require_active_user()`, which refuses deleted or suspended users. It is used by `get_counterpart_contact`, `schedule_visit` and `submit_report`. `get_counterpart_contact` also returns nothing when either side has blocked the other.
> - New triggers: `creator_assignments_request_open` / `listings_request_open` raise `REQUEST_CANCELLED` when anyone works on a cancelled request, and `creator_assignments_accepted` moves the draft's `creator_id` to the accepting creator.
> - `unlock_event` also moves `REQUESTED` (Without-Broker) reservations to UNLOCKED.
> - Grants: every public function had its PUBLIC/anon EXECUTE revoked. Anon keeps only the browse and RLS helpers (`server_now`, `cfg`, `get_listing_agent`, `can_see_listing`, `is_*`, `event_*`, `thread_unlocked`, `validate_visit_slot`, `lead_token_cost`, `has_attempt_on_lead`). `has_role` is not client-callable. **New migrations must grant EXECUTE explicitly**: Postgres gives PUBLIC EXECUTE on new functions by default, so revoke it from `public, anon` and grant to `authenticated`.

## 1. ER diagram (core relations)

```mermaid
erDiagram
  AUTH_USERS ||--|| profiles : "id"
  AUTH_USERS ||--o{ user_roles : has
  AUTH_USERS ||--|| notification_prefs : has
  AUTH_USERS ||--o{ notifications : receives
  AUTH_USERS ||--o| creator_profiles : "creator"
  AUTH_USERS ||--o| broker_profiles : "broker"
  AUTH_USERS ||--o| wallets : "broker"
  owner_requests ||--o{ creator_assignments : "offers"
  owner_requests |o--o| creator_assignments : "current_assignment_id"
  owner_requests ||--o| listings : "request_id (unique)"
  listings ||--o{ rooms : "SHARED only"
  listings ||--o{ listing_media : has
  rooms |o--o{ listing_media : "room_id"
  listings ||--o{ favourites : ""
  listings ||--o{ visit_reservations : ""
  rooms |o--o{ visit_reservations : "room_id"
  listings ||--o{ leads : ""
  visit_reservations |o--o| leads : "TENANT_LEAD"
  leads ||--o{ lead_attempts : "sequential offers"
  leads |o--o| lead_attempts : "current_attempt_id"
  leads |o--o{ wallet_transactions : "≤1 DEBIT"
  wallets ||--o{ wallet_transactions : "broker_id"
  wallet_topup_requests |o--o| wallet_transactions : "transaction_id"
  leads |o--o{ calendar_events : ""
  visit_reservations |o--o{ calendar_events : ""
  listings ||--o{ threads : ""
  leads |o--o{ threads : ""
  visit_reservations |o--o{ threads : ""
  threads ||--o{ messages : ""
  threads |o--o{ reports : ""
  AUTH_USERS ||--o{ blocks : "blocker/blocked"
```

---

## 2. Enums

| Enum | Values | src |
|---|---|---|
| `app_role` | tenant, owner, broker, creator, admin | 0100:11 |
| `active_mode` | tenant, owner, broker, creator, admin | 0100:12 |
| `property_type` | HOME, FLAT, SHARED | 0100:13 |
| `broker_preference` | WITH_BROKER, WITHOUT_BROKER | 0100:14 |
| `owner_request_status` | SUBMITTED, DISPATCHING, CREATOR_ASSIGNED, ONSITE_DONE, PUBLISHED, UNASSIGNED, CANCELLED | 0100:15 |
| `availability_status` | AVAILABLE, UNAVAILABLE | 0100:17 |
| `decision` | PENDING, ACCEPTED, REJECTED, EXPIRED (creator offers + lead attempts) | 0100:18 |
| `payment_mode` | CASH, UPI | 0100:19 |
| `listing_status` | DRAFT, PUBLISHED, RENTED, INACTIVE (DRAFT never public) | 0100:21 |
| `furnishing` | FULLY, SEMI, UNFURNISHED | 0100:22 |
| `media_scope` | PROPERTY, AREA | 0100:23 |
| `media_type` | PHOTO, VIDEO | 0100:24 |
| `reservation_status` | REQUESTED, FINDING_AGENT, AGENT_ASSIGNED, SCHEDULED, UNLOCKED, HANDED_OFF_OFFLINE, CANCELLED, UNASSIGNED | 0100:25 |
| `lead_type` | TENANT_LEAD, HOUSE_OWNER_LEAD | 0100:27 |
| `lead_status` | DISPATCHING, ACCEPTED, UNASSIGNED, CANCELLED | 0100:28 |
| `wallet_txn_type` | CREDIT, DEBIT, ADJUSTMENT (added 1300:9) | 0100:29 |
| `event_type` | TENANT_VISIT, OWNER_MEETING | 0100:30 |
| `event_status` | DRAFT, SCHEDULED, UNLOCKED, HANDED_OFF_OFFLINE, CANCELLED | 0100:31 |
| `report_reason` | SPAM, FAKE_LISTING, INAPPROPRIATE, OTHER | 0100:32 |
| `report_status` | OPEN, REVIEWED, ACTIONED | 0100:33 |

Text-checked pseudo-enums: `rooms.status` ∈ {AVAILABLE, OCCUPIED}; `wallet_topup_requests.status` ∈ {PENDING, APPROVED, REJECTED, CANCELLED}; `owner_requests.collection_mode` = ON_SITE_CREATOR; `notifications.type` free text (values in §6).

---

## 3. Tables

### 3.1 Identity & config

#### `profiles` (0100:41, +`suspended_at` 1400:68)

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | uuid PK | no | | FK `auth.users` ON DELETE CASCADE |
| first_name, last_name | text | yes | | set by `complete_signup` / `update_legal_name`; "Deleted user"/null after deletion |
| date_of_birth | date | yes | | CHECK `adult_dob`: ≤ today − 18 y |
| email, phone | text | yes | | mirrored from `auth.users` by trigger only |
| email_verified, phone_verified | bool | no | false | mirrored |
| avatar_url | text | yes | | `avatars/{uid}/…` path or URL |
| active_mode | active_mode | no | 'tenant' | changed by `choose_listing_role` / `set_active_mode` |
| is_deleted | bool | no | false | soft delete |
| suspended_at | timestamptz | yes | | admin suspension; gates `require_role` (non-admin) and message sends |

Triggers: `on_auth_user_created` (AFTER INSERT auth.users → `handle_new_user`: profile, `tenant` role, `notification_prefs`), `on_auth_user_contact_updated` (AFTER UPDATE OF email/phone/confirmed_at → `handle_user_contact_update`, skips `is_deleted` rows, 1500).
RLS: SELECT `id = auth.uid() or is_admin()`; UPDATE own row. Grants: INSERT/DELETE revoked; UPDATE only `(first_name, last_name, date_of_birth, avatar_url)`.

#### `user_roles` (0100:61)
PK `(user_id, role)`; `user_id` FK auth.users CASCADE; `role app_role`. RLS SELECT own or admin. INSERT/UPDATE/DELETE revoked (writes via `handle_new_user`, `choose_listing_role`, `admin_grant_role`).

#### `app_config` (0100:70) — single row (`id boolean PK default true CHECK (id)`)

| Column | Type | Default | Constraint |
|---|---|---|---|
| broker_response_window_minutes | int | 15 | `broker_window_range`: 15–20, or 1–20 when `demo_mode` |
| creator_response_window_minutes | int | 60 | `creator_window_range`: 1–1440 |
| token_cost_tenant_lead / token_cost_house_owner_lead | int | 1 / 1 | ≥ 0 |
| w_accept / w_speed / w_complete | numeric | 0.4 / 0.3 / 0.3 | `weights_valid`: each ≥ 0, sum > 0 |
| prefer_listing_broker | bool | true | |
| unlock_hours | int | 4 | CHECK = 4 (BR-012) |
| onsite_fee_amount | int | 1500 | CHECK = 1500 (BR-002) |
| demo_mode | bool | false | seed sets true |

RLS SELECT `true` (anon too). Writes revoked; only `admin_update_config(jsonb)` (cannot touch `unlock_hours`, `onsite_fee_amount`). Read inside SQL via `cfg()`.

#### `notifications` (0100:129, +`emailed_at` 0900:482)
`user_id` FK CASCADE, `type text`, `payload jsonb default '{}'`, `read_at`, `emailed_at` (claimed by e-mail fan-out). Index `(user_id, created_at desc)`. RLS SELECT own. Writes revoked (via `notify`, `notify_admins`, `mark_notifications_read`). Realtime published.

#### `notification_prefs` (0100:155)
PK `user_id`; `messages_whatsapp` (true), `account_email` (true, CHECK `account_email` — always on), `updates_whatsapp` (false), `updates_email` (false). RLS SELECT/UPDATE own. Grants: UPDATE only `(messages_whatsapp, updates_whatsapp, updates_email)`.

### 3.2 Owner intake & creators

#### `owner_requests` (0200:7)

| Column | Type | Null | Default / check |
|---|---|---|---|
| owner_id | uuid | no | FK CASCADE |
| address_line, locality, city | text | no | |
| pincode | text | no | `^[1-9][0-9]{5}$` |
| lat, lng | float8 | yes | |
| property_type | property_type | no | |
| bhk | int | yes | 1–10 (required unless SHARED, in RPC) |
| available_from | date | no | not in past (RPC) |
| preferred_onsite_datetime | timestamptz | no | ≥ now + 2 h (RPC) |
| broker_preference | broker_preference | no | |
| fee_amount | int | no | 1500, CHECK = 1500 |
| collection_mode | text | no | 'ON_SITE_CREATOR', CHECK equal |
| status | owner_request_status | no | 'SUBMITTED' |
| current_assignment_id | uuid | yes | FK creator_assignments ON DELETE SET NULL |

Indexes: `owner_id`, `status`. RLS SELECT: owner, admin, or any creator with an assignment on it (`is_request_creator`). Writes revoked.

#### `creator_profiles` (0200:33)
PK `user_id`; `localities text[] default '{}'`, `availability_status default 'AVAILABLE'`, `weekly_slots jsonb default '{}'` (`{mon:["HH:MM-HH:MM"],…}`, validated in RPC), `last_assigned_at`. RLS SELECT own/admin. Writes revoked.

#### `creator_assignments` (0200:45, +1200:8)

| Column | Type | Null | Default / check |
|---|---|---|---|
| request_id | uuid | no | FK owner_requests CASCADE |
| creator_id | uuid | no | FK auth.users |
| dispatched_at | timestamptz | no | now() |
| deadline | timestamptz | no | dispatched + `creator_response_window_minutes` |
| decision | decision | no | 'PENDING' |
| responded_at | timestamptz | yes | |
| checklist | jsonb | no | `{listing_created, verification_done, property_media_done, area_media_done, payment_collected}` all false |
| payment_mode | payment_mode | yes | |
| payment_reference | text | yes | CHECK `upi_ref_only_for_upi` |
| payment_collected_at | timestamptz | yes | |
| payment_amount | int | yes | null or 1500 |
| platform_share_amount | int | yes | reserved (BR-002), unused |
| verification_notes | text | yes | |
| verification_checks | jsonb | no | '{}' → `{owner_identity, address_matches, terms_confirmed, checked_at}` |
| reject_reason | text | yes | ≤ 500 chars |
| submitted_at | timestamptz | yes | set by `creator_submit` |

Unique `(request_id, creator_id)` (one offer per creator per request). Partial index `(deadline) where decision='PENDING'`; index `creator_id`. RLS SELECT: creator, admin, request owner. Writes revoked. Realtime published.

### 3.3 Listings

#### `listings` (0300:7)

| Column | Type | Null | Default / check |
|---|---|---|---|
| request_id | uuid | yes | UNIQUE, FK owner_requests SET NULL |
| creator_id | uuid | yes | FK auth.users |
| owner_id | uuid | no | FK auth.users |
| assigned_broker_id | uuid | yes | set by accepted HOUSE_OWNER_LEAD |
| title, display_type | text | no | '' |
| property_type | property_type | no | |
| bhk, floor, total_floors | int | yes | |
| area_sqft | int | yes | > 0 |
| furnishing | furnishing | yes | |
| facing, parking, outdoor_spaces, description, address | text | yes | |
| building_amenities, in_unit_amenities, tags | text[] | no | '{}' (tags: FAMILY, PARKING, NEAR_METRO) |
| highlights | jsonb | no | '[]' (`[{title, description}]`, review words rejected) |
| rent_monthly | int | yes | > 0 (SHARED: min room rent) |
| security_deposit, maintenance_one_time, broker_fee_one_time, booking_token_amount | int | yes | ≥ 0 (display-only facts) |
| available_from | date | yes | |
| locality, city | text | no | |
| lat, lng | float8 | yes | India bounds enforced by `creator_set_address` |
| broker_preference | broker_preference | no | |
| verification_flag | bool | no | false ("Verified on-site") |
| status | listing_status | no | 'DRAFT' |
| published_at | timestamptz | yes | |

Indexes: `(status, city, locality)`, `(rent_monthly) where status='PUBLISHED'`. RLS SELECT: `status in (PUBLISHED, RENTED)` or owner/creator/assigned broker/admin. Writes revoked (content via creator RPCs, status via owner/admin RPCs).

#### `rooms` (0300:54)
`listing_id` FK CASCADE, `name`, `rent_monthly int > 0`, `security_deposit` (0, ≥0), `one_time_charge` (0, ≥0), `amenities text[]`, `status text` AVAILABLE|OCCUPIED (no RPC changes it), `sort_order`. Index `listing_id`. Trigger `rooms_checklist` (AFTER INSERT/DELETE → `on_media_change`). RLS SELECT `can_see_listing`; DELETE when `is_draft_creator`. Grants: DELETE only.

#### `listing_media` (0300:71)
`listing_id` FK CASCADE, `room_id` FK rooms SET NULL, `scope media_scope`, `media_type`, `section text` ("Bedroom", "Area"…), `storage_path` (bucket path or absolute URL), `poster_path`, `width`, `height`, `sort_order`. Index `(listing_id, scope, sort_order)`. Trigger `listing_media_checklist` (AFTER INSERT/DELETE). RLS SELECT `can_see_listing`; INSERT/UPDATE/DELETE when `is_draft_creator(listing_id)`. (No `updated_at` trigger.)

#### `favourites` (0300:87)
PK `(user_id, listing_id)`; `archived bool default false`. RLS: SELECT/UPDATE/DELETE own; INSERT own and `can_see_listing`. Client may write directly.

### 3.4 Brokers, wallet, reservations, leads

#### `broker_profiles` (0400:7)
PK `user_id`; `localities text[]`, `suspended bool default false`, `last_assigned_at` (updated on accept), cached metrics `cached_acceptance_rate, cached_speed_score, cached_visit_completion_rate, cached_score numeric, cached_dispatches_90d int, metrics_refreshed_at` (refreshed by `refresh_broker_metrics`; ranking uses live `broker_metrics()`). RLS SELECT own/admin. Writes revoked.

#### `wallets` (0400:25)
PK `broker_id`; `balance int default 0 CHECK >= 0`. RLS SELECT own/admin. Writes revoked.

#### `wallet_transactions` (0400:105)

| Column | Type | Null | Notes |
|---|---|---|---|
| broker_id | uuid | no | FK auth.users |
| lead_id | uuid | yes | FK leads; CHECK `debit_has_lead` |
| type | wallet_txn_type | no | CREDIT / DEBIT (accept_lead only) / ADJUSTMENT (admin correction) |
| tokens | int | no | ≥ 0 (always positive magnitude) |
| idempotency_key | text | no | UNIQUE (`seed-…`, `topup:<id>`, client UUIDs) |
| note | text | yes | required ≥3/≥5 chars for admin credit/correction |
| created_by | uuid | yes | actor |

Partial unique `wallet_transactions_one_debit_per_lead (lead_id) where type='DEBIT'` (BR-010). Index `(broker_id, created_at desc)`. RLS SELECT own/admin. Writes revoked. Realtime published.

#### `wallet_topup_requests` (1300:282)
`broker_id` FK CASCADE, `tokens int CHECK in (10,25,50)`, `status` default PENDING, `broker_note`/`admin_note` ≤ 300, `decided_by`, `decided_at`, `transaction_id` FK wallet_transactions. Partial unique `(broker_id) where status='PENDING'`. RLS SELECT own/admin. Writes revoked. Realtime published.

#### `visit_reservations` (0400:34)

| Column | Type | Null | Notes |
|---|---|---|---|
| listing_id | uuid | no | FK CASCADE |
| room_id | uuid | yes | FK rooms SET NULL; required for SHARED |
| tenant_id | uuid | no | FK CASCADE |
| reserved_visit_datetime | timestamptz | no | validated by `validate_visit_slot`; rewritten by `schedule_visit` |
| unlock_at | timestamptz | no | trigger `set_unlock_at`: reserved − 4 h |
| status | reservation_status | no | 'REQUESTED' |

Partial unique `visit_reservations_one_active (listing_id, tenant_id) where status not in (CANCELLED, HANDED_OFF_OFFLINE, UNASSIGNED)`; index `tenant_id`. RLS SELECT: tenant, listing owner, the lead's broker, admin. Writes revoked. Realtime published.

#### `leads` (0400:63)
`lead_type`, `listing_id` FK CASCADE, `reservation_id` FK CASCADE, `broker_id` (accepted broker), `status default 'DISPATCHING'`, `current_attempt_id` FK lead_attempts SET NULL, `accepted_at`. CHECK `tenant_lead_has_reservation`: `(lead_type = TENANT_LEAD) = (reservation_id is not null)`. Partial uniques: `leads_one_per_reservation`, `leads_one_house_owner_per_listing (listing_id) where HOUSE_OWNER_LEAD and status <> CANCELLED`. Index `status`. RLS SELECT: brokers with an attempt, admin, the reservation's tenant, listing owner (HOUSE_OWNER_LEAD). Writes revoked. Realtime published.

#### `lead_attempts` (0400:83)
`lead_id` FK CASCADE, `broker_id`, `rank_score numeric`, `dispatched_at`, `deadline` (= dispatched + `broker_response_window_minutes`), `decision default 'PENDING'`, `responded_at` (null on expiry), `reject_reason` (≤500 in RPC; system values `blocked by tenant`, `agent suspended`, `account deleted`), `manual bool` (admin assign). Indexes: `(deadline) where PENDING`, `(broker_id, dispatched_at desc)`, **unique `(lead_id) where PENDING`** (never two live offers). RLS SELECT own/admin. Writes revoked. Realtime published.

#### `blocks` (0400:123)
PK `(blocker_id, blocked_id)`, CHECK different, both FK CASCADE. RLS SELECT `blocker_id = auth.uid()` (policy added 0700). Writes revoked (via `block_user`/`unblock_user`). Checked symmetrically by `is_blocked_between(a, b)`.

### 3.5 Calendar, chat, moderation

#### `calendar_events` (0500:6)

| Column | Type | Null | Notes |
|---|---|---|---|
| lead_id | uuid | yes | FK CASCADE (null for Without-Broker visits) |
| reservation_id | uuid | yes | FK CASCADE (null for OWNER_MEETING) |
| listing_id | uuid | no | FK CASCADE |
| owner_id | uuid | no | |
| broker_id | uuid | yes | null → owner hosts (`event_host`) |
| tenant_id | uuid | yes | CHECK `visit_has_tenant` for TENANT_VISIT |
| event_type | event_type | no | |
| scheduled_datetime | timestamptz | yes | CHECK `scheduled_needs_time` unless DRAFT/CANCELLED |
| visitor_summary | text | yes | "Karthik R. (Agent) with Ananya" — no contact data |
| owner_notified_flag | bool | no | false |
| unlock_at | timestamptz | yes | trigger `set_unlock_at`: scheduled − 4 h |
| unlocked_4hr_flag | bool | no | false; set by `unlock_event`; NOT the access gate |
| status | event_status | no | 'DRAFT' |

Indexes: `(unlock_at) where not unlocked_4hr_flag`, `(owner_id|broker_id|tenant_id, scheduled_datetime)`. RLS SELECT participants or admin. Writes revoked. Realtime published.

#### `threads` (0600:207)
`listing_id` FK CASCADE, `participant_a`, `participant_b` (CHECK different), `lead_id` FK SET NULL, `reservation_id` FK SET NULL, `last_message_at`. Indexes on each participant. Created only by `accept_lead` (tenant↔broker / owner↔broker) and Without-Broker `reserve_visit` (tenant↔owner). RLS SELECT participants/admin. Writes revoked.

#### `messages` (0600:224, +1400:88)
`thread_id` FK CASCADE, `sender_id` (forced to `auth.uid()`), `body text` CHECK `length ≤ 4000 and (length ≥ 1 or attachment_path not null)`, `attachment_path` (must start `<thread_id>/`), `attachment_name` ≤ 200, `attachment_type` ∈ {image/jpeg, image/png, image/webp, application/pdf}, `read_at`. Index `(thread_id, created_at)`. Triggers: BEFORE INSERT `messages_mask` → `messages_before_insert` (participant, block, suspended/deleted sender, `RECIPIENT_DELETED`, listing RENTED/INACTIVE → `LISTING_UNAVAILABLE`, attachment folder, mask contact before unlock, bump `last_message_at`); AFTER INSERT `messages_notify` → `NEW_MESSAGE` notification. `replica identity full`. RLS SELECT participants/admin; INSERT `sender_id = auth.uid() and participant`. UPDATE/DELETE revoked (read receipts via `mark_thread_read`). Realtime published.

#### `reports` (0700:312)
`reporter_id` FK CASCADE, `thread_id`/`listing_id`/`reported_user_id` FK SET NULL (CHECK at least one), `reason report_reason`, `details` ≤ 2000, `status default 'OPEN'`, `reviewed_by`. RLS SELECT reporter/admin. Writes revoked.

---

## 4. Views

| View | Options | Columns | Rows | Grants |
|---|---|---|---|---|
| `listing_cards` (0300:284) | `security_invoker = true` | id, title, display_type, property_type, bhk, area_sqft, furnishing, rent_monthly, locality, city, lat, lng, tags, available_from, status, broker_preference, published_at, verification_flag, `cover_path` (first PROPERTY photo by sort_order) | listings with status PUBLISHED/RENTED (further filtered by listings RLS) | SELECT anon, authenticated |
| `profile_cards` (final 1300:242) | `security_barrier` | id, first_name, last_initial (`X.`), avatar_url, created_at, is_deleted — never phone/email | all profiles except where `tenant_hidden_from_viewer(id)` (viewer is an agent offered this tenant's lead and no visit has unlocked) | SELECT authenticated only |

---

## 5. Functions

Callers: **anon** = callable signed-out; **auth** = EXECUTE for `authenticated` (role checked inside — `require_role(x)` noted as *x*); **internal** = EXECUTE revoked from public/anon/authenticated (called only by other definer functions, triggers or cron); **service** = service role only. Unless noted, all are `SECURITY DEFINER`.

### 5.1 Core / auth → [auth-roles-shell.md](features/auth-roles-shell.md)

| Function | Returns | Caller | Purpose |
|---|---|---|---|
| `server_now()` | timestamptz | anon | DB clock for UI countdowns (not definer) |
| `cfg()` | app_config | anon | the config row |
| `has_role(role, user = auth.uid())` | bool | none (internal, since 1700) | role check inside definer functions |
| `is_admin()` | bool | anon | role check used by RLS |
| `require_role(role)` | uuid | auth | gate: AUTH_REQUIRED / ROLE_REQUIRED / ACCOUNT_DELETED / ACCOUNT_SUSPENDED |
| `complete_signup(first, last, dob)` | profiles | auth | S15 "Let's create your account" (names required, 18+) |
| `choose_listing_role(role, localities?)` | profiles | auth | self-serve owner/broker; creates broker profile + wallet; sets active_mode |
| `set_active_mode(mode)` | profiles | auth | S14 switch; must hold role |
| `admin_grant_role(user, role)` | void | auth *admin* | grant any role; creator/broker side rows |
| `admin_update_config(jsonb)` | app_config | auth *admin* | patch config (CHECKs enforce ranges) |
| `handle_new_user()`, `handle_user_contact_update()` | trigger | internal | auth.users sync |
| `touch_updated_at()`, `set_unlock_at()` | trigger | internal | timestamps; unlock_at = time − 4 h |

### 5.2 Owner intake, creators, listings → [owner-creator-publish.md](features/owner-creator-publish.md)

| Function | Returns | Caller | Purpose |
|---|---|---|---|
| `submit_owner_request(address_line, locality, city, pincode, type, bhk, available_from, onsite_at, broker_pref, lat?, lng?)` | owner_requests | auth *owner* | BR-001 intake, then `dispatch_creator` |
| `cancel_owner_request(request)` | void | auth *owner* | cancel while not ONSITE_DONE/PUBLISHED |
| `my_owner_requests()` | setof row | auth *owner* | "My properties" (creator name only once ACCEPTED, listing, agent) |
| `owner_set_listing_status(listing, status)` | listings | auth *owner* | PUBLISHED/RENTED/INACTIVE; RENTED/INACTIVE → `close_listing_pipeline` |
| `dispatch_creator(request)` | uuid | internal | BR-003: AVAILABLE creator in locality, fewest active jobs, LRU; else UNASSIGNED + admin notify |
| `creator_active_load(creator)` | int | internal | open offers + accepted unsubmitted jobs |
| `expire_creator_assignments()` | int | internal (cron) | expire + re-dispatch |
| `creator_set_availability(status, weekly_slots?, localities?)` | creator_profiles | auth *creator* | availability, slots (validated), localities |
| `creator_respond(assignment, accept, reason?)` | creator_assignments | auth *creator* | accept → CREATOR_ASSIGNED; reject → next creator |
| `creator_save_listing(assignment, jsonb)` | listings | auth *creator* | create/patch DRAFT listing (task a); rejects review words |
| `creator_set_address(assignment, address, lat, lng)` | listings | auth *creator* | exact address + pin inside India |
| `creator_upsert_room(listing, jsonb)` | rooms | auth *creator* | SHARED rooms; listing rent = min room rent |
| `creator_reorder_media(listing, ids[])`, `creator_tag_media(media, section, room?)` | void / listing_media | auth *creator* | media order/tagging on draft |
| `creator_mark_verified(assignment, notes, checks)` | creator_assignments | auth *creator* | task b; sets `verification_flag` |
| `record_onsite_payment(assignment, mode, reference?)` | creator_assignments | auth *creator* | task e, ₹1,500 recorded; idempotent |
| `refresh_creator_checklist(assignment)` | jsonb | internal | recompute tasks a/c/d from real rows |
| `creator_submit(assignment)` | listings | auth *creator* | BR-004 gate → PUBLISHED immediately (BR-005) → HOUSE_OWNER_LEAD if With-Broker (BR-007); idempotent |
| `assignment_for_listing(listing)`, `on_media_change()` | uuid / trigger | internal | checklist refresh on media/room insert/delete |
| `is_request_owner(req)`, `is_request_creator(req)` | bool | auth | RLS helpers |
| `can_see_listing(listing)`, `is_draft_creator(listing)` | bool | anon | RLS/storage helpers |
| `admin_assign_creator(request, creator)` | uuid | auth *admin* | manual offer for UNASSIGNED request |
| `admin_search_users(q)`, `admin_creators()`, `admin_set_creator_localities(creator, localities)`, `admin_requests(status?, city?, search?)` | setof / row | auth *admin* | admin console |

### 5.3 Search, listing detail, favourites → [search-listings-favourites.md](features/search-listings-favourites.md)

| Function | Returns | Caller | Purpose |
|---|---|---|---|
| `get_listing_agent(listing)` | setof row | anon | S11 "Meet your Agent": caller's accepted agent, else `assigned_broker_id`; no contact data |
| `my_favourites()` | setof row | auth | S03 cards incl. RENTED/INACTIVE (never DRAFT) |

(Search itself reads `listing_cards` with PostgREST filters.)

### 5.4 Reservations, leads, wallet → [reservations-leads-wallet.md](features/reservations-leads-wallet.md)

| Function | Returns | Caller | Purpose |
|---|---|---|---|
| `validate_visit_slot(ts)` | void | anon (not definer) | 30-min slots 09:00–19:00 IST, ≥ 2 h ahead, ≤ 60 days |
| `reserve_visit(listing, ts, room?)` | visit_reservations | auth *tenant* | With-Broker → FINDING_AGENT + TENANT_LEAD; Without-Broker → tenant↔owner thread + DRAFT event |
| `cancel_reservation(reservation)` | visit_reservations | auth (tenant) | until `unlock_at`; cancels lead/attempt/events |
| `my_reservations()` | setof row | auth | tenant "My visits" |
| `create_lead(listing, type, reservation?)` | uuid | internal | idempotent create + first dispatch |
| `dispatch_next_attempt(lead)` | uuid | internal | eligibility + ranking; none → UNASSIGNED |
| `lead_token_cost(type)` | int | anon | config token cost |
| `lead_counterparty(lead)` | uuid | internal | tenant (TENANT_LEAD) or owner |
| `broker_metrics(broker)`, `refresh_broker_metrics(broker)` | table / void | internal | acceptance, speed, completion, score (neutral 0.5 if < 5 dispatches) |
| `accept_lead(attempt, idempotency_key)` | jsonb | auth *broker* | only token DEBIT; thread + DRAFT event; replay-safe |
| `accept_result(lead)` | jsonb | internal | accept response payload |
| `reject_lead(attempt, reason?)` | uuid | auth *broker* | reject → next |
| `expire_and_advance()` | int | internal (cron) | expire PENDING attempts past deadline |
| `broker_lead_inbox()` | setof row | auth *broker* | offers + accepted leads; tenant name only after unlock |
| `my_broker_metrics()` | setof row | auth *broker* | private metrics |
| `set_broker_localities(text[])` | broker_profiles | auth *broker* | localities served |
| `broker_request_topup(tokens, note?)`, `broker_cancel_topup(request)` | row / void | auth *broker* | 10/25/50 packs, one pending |
| `my_wallet_ledger()` | setof row | auth *broker* | ledger with lead/listing links |
| `admin_decide_topup(request, approve, note?)` | row | auth *admin* | approve → CREDIT (`topup:<id>` key) |
| `admin_credit_wallet(broker, tokens, note, key)`, `admin_correct_wallet(broker, tokens, note, key)` | int | auth *admin* | CREDIT / ADJUSTMENT with note |
| `admin_assign_lead(lead, broker)` | uuid | auth *admin* | manual attempt for UNASSIGNED lead |
| `admin_set_broker_suspended(broker, bool)` | void | auth *admin* | toggle `broker_profiles.suspended` |
| `admin_broker_overview()`, `admin_leads(status?, type?)`, `admin_topup_requests(status = 'PENDING')` | setof | auth *admin* | monitors |
| `close_listing_pipeline(listing)` | void | internal | expire attempts, cancel leads/events/reservations, notify tenants |
| `is_listing_owner`, `is_reservation_broker`, `has_attempt_on_lead`, `is_reservation_tenant` | bool | anon + auth | RLS helpers |
| `is_blocked_between(a, b)` | bool | none (internal, since 1800) | block check inside definer functions |
| `tenant_unlocked_for_broker(lead, broker)` | bool | internal | agent privacy gate |
| `tenant_hidden_from_viewer(tenant)` | bool | auth | used by `profile_cards` |
| `visitor_summary(broker, tenant)` | text | internal | "First L. (Agent) with Tenantfirst" |

### 5.5 Calendar, chat, moderation → [calendar-messaging-moderation.md](features/calendar-messaging-moderation.md)

| Function | Returns | Caller | Purpose |
|---|---|---|---|
| `schedule_visit(event, ts)` | calendar_events | auth (event host) | BR-011 schedule/reschedule; notifies; unlocks immediately if < 4 h |
| `my_calendar(from = now−30d, to = now+90d)` | setof row | auth | events for any persona; agents see "You with a tenant" before unlock |
| `get_counterpart_contact(event)` | setof row | auth | BR-012: **no row** before `unlock_at`; then name, phone, email |
| `event_host(e)` | uuid | anon (immutable) | broker, else owner |
| `event_unlocked(e)` | bool | (default ACL; not definer) | flag set or `now() >= unlock_at` and not cancelled |
| `unlock_event(event)`, `process_calendar()` | bool / jsonb | internal (cron) | unlock notifications; HANDED_OFF_OFFLINE after visit time |
| `my_threads()` | setof row | auth | S04 rows: counterpart (masked "Tenant" for agents pre-unlock), role, unread, block/unlock/deleted flags |
| `mark_thread_read(thread)` | void | auth | read receipts |
| `is_thread_participant(thread)`, `thread_unlocked(thread)` | bool | auth | RLS/storage helper; masking gate |
| `mask_contact(text)` | text | none (internal, since 1400/1700) | phone/e-mail masking in the message trigger |
| `messages_before_insert()`, `messages_after_insert()` | trigger | internal | send rules; NEW_MESSAGE |
| `block_user(user)`, `unblock_user(user)` | void | auth | block also re-dispatches a live offer held by the blocked agent |
| `submit_report(reason, details?, thread?, listing?, user?)` | uuid | auth | S17; notifies admins |
| `admin_reports(status?)`, `admin_set_report_status(report, status)`, `admin_set_listing_inactive(listing, report?)`, `admin_suspend_user(user, bool, report?)` | | auth *admin* | reports queue + actions |

### 5.6 Settings, notifications, account → [settings-notifications-account.md](features/settings-notifications-account.md)

| Function | Returns | Caller | Purpose |
|---|---|---|---|
| `update_legal_name(full_name)` | profiles | auth | split first word / rest; letters, space, `.'-` only |
| `my_auth_methods()` | (has_password, providers[]) | auth | show "Update password" row |
| `my_blocked_users()` | setof row | auth | S26 list with role from shared thread |
| `delete_my_account()` | void | auth | S24 soft delete per role, anonymise, ban auth user, drop sessions; idempotent |
| `notify(user, type, payload)`, `notify_admins(type, payload)` | void | internal | insert notifications |
| `mark_notifications_read(ids[]? )` | void | auth | own unread → read |
| `my_notification_summary()` | (unread int) | auth | bell badge (excludes NEW_MESSAGE) |
| `claim_notifications_for_email(limit = 100)` | setof row | service | atomic claim for `send-notifications` |

---

## 6. Notification types (written by `notify` / `notify_admins`)

| Type | Recipient | Emitted by |
|---|---|---|
| REQUEST_OFFERED | creator | `dispatch_creator`, `admin_assign_creator` |
| REQUEST_UNASSIGNED | admins | `dispatch_creator` |
| REQUEST_CANCELLED | accepted creator | `owner_requests_cancelled` trigger (1800): `cancel_owner_request`, owner `delete_my_account` |
| CREATOR_ASSIGNED | owner | `creator_respond` (accept) |
| LISTING_PUBLISHED | owner | `creator_submit` |
| LEAD_OFFERED | broker | `dispatch_next_attempt`, `admin_assign_lead` |
| LEAD_UNASSIGNED | admins | `dispatch_next_attempt` |
| RESERVATION_UNASSIGNED | tenant | `dispatch_next_attempt` |
| AGENT_ASSIGNED | tenant | `accept_lead` (TENANT_LEAD) |
| AGENT_ASSIGNED_TO_LISTING | owner | `accept_lead` (HOUSE_OWNER_LEAD) |
| VISIT_REQUESTED | owner | `reserve_visit` (Without-Broker) |
| VISIT_SCHEDULED | tenant, owner | `schedule_visit` |
| VISIT_CANCELLED | broker, owner, tenant | `cancel_reservation`, `delete_my_account` |
| CONTACT_UNLOCKED | host + tenant/owner | `unlock_event` |
| LISTING_NO_LONGER_AVAILABLE | tenant | `close_listing_pipeline` |
| LISTING_DEACTIVATED | owner | `admin_set_listing_inactive` |
| NEW_MESSAGE | other participant | `messages_after_insert` |
| WALLET_CREDITED | broker | `admin_credit_wallet`, `admin_decide_topup` |
| TOPUP_REQUESTED | admins | `broker_request_topup` |
| TOPUP_REJECTED | broker | `admin_decide_topup` |
| REPORT_SUBMITTED | admins | `submit_report` |

---

## 7. State machines (summary)

```
owner_requests:  SUBMITTED → DISPATCHING ⇄ (reject/expiry → next creator) → CREATOR_ASSIGNED → ONSITE_DONE → PUBLISHED
                 DISPATCHING → UNASSIGNED → (admin_assign_creator) → DISPATCHING
                 {SUBMITTED, DISPATCHING, CREATOR_ASSIGNED, UNASSIGNED} → CANCELLED
listings:        DRAFT → PUBLISHED ⇄ RENTED / INACTIVE   (owner; admin → INACTIVE)
leads:           DISPATCHING → ACCEPTED | UNASSIGNED → (admin_assign_lead) DISPATCHING;  → CANCELLED
lead_attempts / creator_assignments:  PENDING → ACCEPTED | REJECTED | EXPIRED
visit_reservations (With-Broker):    REQUESTED → FINDING_AGENT → AGENT_ASSIGNED → SCHEDULED → UNLOCKED → HANDED_OFF_OFFLINE
                   (Without-Broker): REQUESTED → SCHEDULED → UNLOCKED → HANDED_OFF_OFFLINE
                   FINDING_AGENT → UNASSIGNED → (admin assign) FINDING_AGENT;  any pre-unlock → CANCELLED
calendar_events: DRAFT → SCHEDULED → UNLOCKED → HANDED_OFF_OFFLINE;  DRAFT/SCHEDULED → CANCELLED
wallet_topup_requests: PENDING → APPROVED | REJECTED | CANCELLED
reports:         OPEN → REVIEWED | ACTIONED
```

Details and guards: see the feature specs.
