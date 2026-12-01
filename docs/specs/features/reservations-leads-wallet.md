# Spec: Reservations, lead engine, agent app & wallet

> Status: describes the code as built (migrations `0400`, `1300`, plus the related parts of `0100`, `0500`, `0900`, `1000`, `1400`, `1500`). If this document and the code disagree, the code is the source of truth. "Broker" in SQL is "Agent" in the UI.

## 1. Purpose & scope

This domain covers:

- a tenant reserving a visit slot on a published listing, and cancelling it;
- turning that reservation, or a With-Broker publish, into a **lead** that is offered **to one agent at a time**;
- agents accepting a lead (which charges prepaid **wallet tokens**) or rejecting it;
- the agent app: inbox, accepted leads, private performance metrics, localities;
- the wallet: ledger, top-up requests, admin credit and correction;
- the admin side: leads monitor, the unassigned-leads queue with manual assignment, top-up approvals, agent suspension and ranking config.

Out of scope here, covered by other specs: calendar scheduling and the 4-hour unlock (`schedule_visit`, `process_calendar`, `get_counterpart_contact`), which this spec mentions only where it changes reservation or lead state; chat; creator dispatch.

## 2. Business rules covered

| Rule | What it means here | Enforced at |
|---|---|---|
| BR-007 | Two lead types: `TENANT_LEAD` (from a With-Broker reservation) and `HOUSE_OWNER_LEAD` (from a With-Broker publish) | `leads.tenant_lead_has_reservation` CHECK `0400:74`; unique indexes `0400:76-78`; `reserve_visit` `1300:45-48`; `creator_submit` → `create_lead` `0300:262` |
| BR-008 | Each attempt has `deadline = dispatched_at + broker_response_window_minutes`. The window is 15–20 min, or 1–20 while `demo_mode` is on | `app_config.broker_window_range` `0100:86-88`; `dispatch_next_attempt` `0400:238-239`; `accept_lead` deadline check `0400:303`; `expire_and_advance` `0400:366` |
| BR-009 | Agents are ranked on performance metrics only; there are no ratings | `broker_metrics` `0400:137-161`; `my_broker_metrics` `1300:253`; `admin_broker_overview` `0400:432` |
| BR-010 | Prepaid wallet. Tokens are deducted **only** in `accept_lead`, at most once per lead. Short wallets are skipped during dispatch | `wallets.balance CHECK >= 0` `0400:27`; unique `idempotency_key` `0400:111`; `wallet_transactions_one_debit_per_lead` `0400:119`; `accept_lead` `0400:279-347`; client writes revoked `0400:657` |
| BR-012 (partial) | Before unlock, an agent never sees the tenant's name or contact details | `broker_lead_inbox` `1300:119-120`; `my_threads` / `my_calendar` masking `1300:155-159,197-199`; `profile_cards` view `1300:233-249` |
| Conflict #2(b) | A Without-Broker reservation creates no lead and charges no tokens. It opens a tenant↔owner thread plus a DRAFT event | `reserve_visit` `1300:49-60` |
| Lead-engine "prefer listing broker" | A tenant lead is offered first to the listing's `assigned_broker_id` | `dispatch_next_attempt` ORDER BY `0400:220` |

## 3. Personas & user flows

### Tenant: reserve a visit (With-Broker)

1. On `/listing/:id`, the price card shows **Reserve a visit** (`PriceCard.tsx:115`). A signed-out user gets the auth modal, and the picker reopens after login (`PriceCard.tsx:94`).
2. `ReserveVisitDialog` walks through *pick → confirm → done* (`ReserveVisitDialog.tsx:13`). The date comes from the S02 `MonthCalendar` (today to today+59). The slots are 21 half-hour times from 09:00 to 19:00 IST (`:16`). Slots less than 2 h ahead are disabled using the server clock (`:48`). Shared flats need an AVAILABLE room (`:50,138-151`).
3. **Confirm visit** calls `reserve_visit`. The reservation goes to `FINDING_AGENT` and the lead is dispatched to the first agent. The done screen says "Finding your agent…" (`:69-73`).
4. Once an agent accepts, the reservation becomes `AGENT_ASSIGNED`, the tenant gets a chat thread, and the price card shows a "Your visit" status box instead of the button (`PriceCard.tsx:98-112`). A **Message agent** outline button appears once a thread exists (`:117-121`).

### Tenant: reserve a visit (Without-Broker)

The same dialog runs. The reservation stays `REQUESTED` (label "Waiting for the owner"). The server creates a tenant↔owner thread and a DRAFT `TENANT_VISIT` event, and the owner is notified with `VISIT_REQUESTED`. The done screen offers **Message owner** (`ReserveVisitDialog.tsx:79`). The owner confirms the time through `schedule_visit` (calendar spec), which moves the reservation to `SCHEDULED`.

### Tenant: My visits & cancellation

On the rail **Calendar** (`/calendar`), `CalendarPage` merges `my_reservations()` with `my_calendar()`, using the `RESERVATION_LABEL` chips (`reservations/api.ts:13-22`). **Cancel visit** appears only while the status isn't UNLOCKED, HANDED_OFF_OFFLINE or CANCELLED **and** the server time is before `unlock_at` (`CalendarPage.tsx:230`). It asks for confirmation first, then calls `cancel_reservation`. The server re-checks the window (`CANCEL_WINDOW_CLOSED`).

### Agent: lead inbox → accept → my leads

1. `/broker` (`BrokerDashboard`) has four tabs: **Offered to you**, **My leads**, **Past** and **Performance**.
2. An offer card shows the type pill, thumbnail, title, locality/city, rent (the room's rent for shared flats) and room name. A **tenant lead** reads "Tenant · requested visit …"; a **house-owner lead** reads "Owner {first name} · wants an agent…". The card also shows a live countdown and the token cost (`BrokerDashboard.tsx:126-197`).
3. **Accept · N tokens** calls `accept_lead(attempt, key)`. The key is stored in `sessionStorage` per attempt (`:24-33`), so double-clicks, retries and reloads replay instead of charging twice. When `balance < token_cost`, the button is replaced by **Top up to accept** (`:172-173`).
4. **Reject** opens a dialog with an optional reason (≤ 500 chars) and calls `reject_lead`.
5. When the countdown reaches 0, the card greys out and both actions are disabled. The server remains authoritative.
6. **My leads** shows each accepted lead's next action, derived from the event status: *Schedule visit / Schedule owner meeting* (DRAFT) → *Visit …* (SCHEDULED) → *Contact unlocked* → *Handed off · done*. It also has **Chat** and **View contact** (→ `/calendar`) buttons (`:200-238`).

### Agent: performance & localities

- **Performance** shows acceptance rate, average response time and visit completion. New agents (fewer than 5 decided offers in 90 days) see "New" (`:243-278`). The panel is labelled "Private to you and Dwello", and there are no stars or ratings.
- **Localities you serve** is a chip multi-select built from `SERVICE_LOCALITIES`, the listing localities, and the agent's current localities. Saving calls `set_broker_localities` (`:280-317`).

### Agent: wallet

`/broker/wallet` (`WalletPage`) shows the balance, the cost per accept from `app_config`, a **Request top-up** card (packs of 10 / 25 / 50 with an optional payment reference) or the pending request with **Cancel request**, the history of past requests, and a ledger with links to the listings (`WalletPage.tsx`).

### Admin

`/admin` (`AdminConsole`):

- **Queues → Unassigned leads**: pick any non-suspended agent → `admin_assign_lead` (`AdminConsole.tsx:118-133`).
- **Leads**: `LeadsMonitor`, filtered by status and type. Each lead expands to its attempt table: #, agent, rank score, offered at, decision, response time, and note/reject reason (`AdminLeads.tsx:23-97`).
- **Agents & wallets**: `TopUpApprovals` (approve & credit, or decline with a required note), then the agents table from `admin_broker_overview` (localities, tokens, 90-day offers, metrics, score, status) with **Adjust wallet** and **Suspend / Unsuspend** (`AdminConsole.tsx:156-204`).
- **Config**: the agent window, token costs, ranking weights and `prefer_listing_broker`, with client-side validation that mirrors the DB CHECKs (`AdminConsole.tsx:213-261`).
- **Reports → Suspend user** uses `admin_suspend_user`, which also moves live offers on (moderation spec).

## 4. Routes & screens

| Route / entry | Component | Guard | States |
|---|---|---|---|
| `/listing/:id` price card | `PriceActions`, `ReserveVisitDialog` (`features/listings/detail/PriceCard.tsx`, `features/reservations/ReserveVisitDialog.tsx`) | Auth modal on Reserve | RENTED/INACTIVE teal notice; "This is your listing" for owner, assigned agent and creator; an active-reservation status box; dialog steps pick / confirm (shows the server error inline) / done |
| `/calendar` | `CalendarPage` → `ItemCard` (`features/calendar/CalendarPage.tsx`) | `RequireAuth` | Reservation chips, cancel confirm dialog, `ContactUnlockCard` |
| `/broker` | `BrokerDashboard` (`features/leads/BrokerDashboard.tsx`) | `RequireRole role="broker"`; without the role → `/join` (`guards.tsx:24`) | Skeletons, `ErrorState` with retry, Mailbox empty states on every tab, expired-card greyscale, short-balance CTA |
| `/broker/wallet` | `WalletPage` (`features/wallet/WalletPage.tsx`) | `RequireRole broker` | Balance skeleton/error, pending request banner, empty ledger state |
| `/admin` tabs Queues / Leads / Agents & wallets / Config | `AdminConsole`, `LeadsMonitor`, `TopUpApprovals`, `AdjustWalletDialog` (`features/admin/*`) | `RequireRole admin` | Skeleton, ErrorState, empty queues ("Queue is clear"), "No eligible agent was found." row |

Routes are declared in `src/app/router.tsx:54-61`. Both persona areas are lazy-loaded.

## 5. Data

### Enums (`0100_core.sql:18-29`, `1300:9`)

- `reservation_status`: `REQUESTED | FINDING_AGENT | AGENT_ASSIGNED | SCHEDULED | UNLOCKED | HANDED_OFF_OFFLINE | CANCELLED | UNASSIGNED`
- `lead_type`: `TENANT_LEAD | HOUSE_OWNER_LEAD`
- `lead_status`: `DISPATCHING | ACCEPTED | UNASSIGNED | CANCELLED`
- `decision` (shared with creator assignments): `PENDING | ACCEPTED | REJECTED | EXPIRED`
- `wallet_txn_type`: `CREDIT | DEBIT | ADJUSTMENT` (`ADJUSTMENT` added in `1300:9`)

### `app_config` (single row; relevant columns, `0100:70-92`)

| Column | Default | Constraint |
|---|---|---|
| `broker_response_window_minutes` | 15 | 15–20, or 1–20 if `demo_mode` (`broker_window_range`) |
| `token_cost_tenant_lead`, `token_cost_house_owner_lead` | 1, 1 | `>= 0` |
| `w_accept`, `w_speed`, `w_complete` | 0.4, 0.3, 0.3 | each `>= 0`, sum `> 0` |
| `prefer_listing_broker` | true | |
| `unlock_hours` | 4 | `= 4` (not editable) |
| `demo_mode` | false (seed sets true) | |

Writes go through `admin_update_config(p jsonb)` (`0100:262-282`), which coalesces each key. Every client can read the table (`config_read using (true)`).

### Tables

**`broker_profiles`** (`0400:7-21`): PK `user_id`; `localities text[]`; `suspended bool`; `last_assigned_at` (the tie-breaker, set on **accept**, `0400:318`); and cached metrics (`cached_acceptance_rate`, `cached_speed_score`, `cached_visit_completion_rate`, `cached_score`, `cached_dispatches_90d`, `metrics_refreshed_at`). The cached metrics are informational: dispatch always recomputes them live with `broker_metrics()`. The row is created together with a `wallets` row when the broker role is granted (`0100:255-258`).

**`wallets`** (`0400:25-30`): PK `broker_id`; `balance int CHECK (balance >= 0)`.

**`visit_reservations`** (`0400:34-49`): `listing_id`, `room_id?` (`on delete set null`), `tenant_id`, `reserved_visit_datetime`, `unlock_at` and `status`.
- `unlock_at` is maintained by the trigger `set_unlock_at` as `reserved − unlock_hours`, on insert and on update of `reserved_visit_datetime` (`0400:51-61`).
- `visit_reservations_one_active` is a unique index on `(listing_id, tenant_id)` where status is not in CANCELLED, HANDED_OFF_OFFLINE or UNASSIGNED.

**`leads`** (`0400:63-81`): `lead_type`, `listing_id`, `reservation_id?`, `broker_id?`, `status`, `current_attempt_id` (FK to `lead_attempts`, `on delete set null`) and `accepted_at`.
- The CHECK `tenant_lead_has_reservation` holds that the lead is a `TENANT_LEAD` exactly when `reservation_id` is set.
- Unique indexes: `leads_one_per_reservation`; `leads_one_house_owner_per_listing` (where the type is HOUSE_OWNER_LEAD and the status isn't CANCELLED).

**`lead_attempts`** (`0400:83-101`): `lead_id`, `broker_id`, `rank_score` (the score at dispatch time), `dispatched_at`, `deadline`, `decision`, `responded_at`, `reject_reason`, and `manual` (true when an admin assigned it).
- Indexes: a partial index on `deadline` where the attempt is PENDING (for the cron job), `(broker_id, dispatched_at desc)`, and **`lead_attempts_one_pending_per_lead`**, a partial unique index on `lead_id` where the attempt is PENDING. This index is the DB-level guarantee of at most one live offer per lead.

**`wallet_transactions`** (`0400:105-120`): `broker_id`, `lead_id?`, `type`, `tokens int CHECK >= 0`, **`idempotency_key text UNIQUE NOT NULL`**, `note`, `created_by`.
- The CHECK `debit_has_lead` requires every DEBIT to have a lead.
- **`wallet_transactions_one_debit_per_lead`** is a partial unique index on `lead_id` where the type is DEBIT.

**`wallet_topup_requests`** (`1300:282-299`): `broker_id`; `tokens` (must be 10, 25 or 50); `status` (text CHECK: PENDING, APPROVED, REJECTED or CANCELLED); `broker_note`/`admin_note` (≤ 300 chars); `decided_by`; `decided_at`; and `transaction_id`, an FK to the CREDIT. `wallet_topup_one_pending` is a unique index on `broker_id` where the status is PENDING.

**`blocks`** (`0400:123-130`) is defined here because eligibility depends on it. `is_blocked_between(a, b)` checks both directions.

### RLS & grants

| Table | SELECT policy | Client writes |
|---|---|---|
| `broker_profiles` | self or admin (`0400:632`) | none (revoked `0400:657`) |
| `wallets` | self or admin (`:633`) | none |
| `wallet_transactions` | self or admin (`:634`) | none |
| `visit_reservations` | tenant, listing owner, the lead's broker, or admin (`:649-650`) | none |
| `leads` | any agent with an attempt on the lead, the reservation's tenant, the owner (house-owner leads only), or admin (`:651-654`) | none |
| `lead_attempts` | own attempts or admin (`:655`) | none |
| `wallet_topup_requests` | own or admin (`1300:298`) | none (`1300:299`) |

Internal functions can't be executed by `public`, `anon` or `authenticated` (`0900:9-21`): `create_lead`, `dispatch_next_attempt`, `expire_and_advance`, `broker_metrics`, `refresh_broker_metrics`, `lead_counterparty`, `accept_result`, `close_listing_pipeline`, `visitor_summary`, `set_unlock_at`, and `tenant_unlocked_for_broker` (`1300:451`). `anon` loses EXECUTE on every function except a small read allowlist that includes `validate_visit_slot`, `lead_token_cost` and `get_listing_agent` (`0900:24-34`). The Phase 4 RPCs are granted explicitly to `authenticated` (`1300:454-468`).

Realtime publication: `lead_attempts` and `visit_reservations` (`0900:40-41`); `wallet_topup_requests`, `wallet_transactions` and `leads` (`1300:470-475`).

## 6. Server API

Every RPC below is `SECURITY DEFINER` with `search_path = public`.

- **`require_role(role)`** (latest definition `1400:70-85`) raises `AUTH_REQUIRED`, `ROLE_REQUIRED:<role>`, `ACCOUNT_DELETED`, and, for any role except admin, `ACCOUNT_SUSPENDED` when `profiles.suspended_at` is set.
- **Errors** are raised as bare codes. `src/lib/supabase.ts:40-90` maps them to copy.

### Tenant

**`validate_visit_slot(p_dt timestamptz)`** (`1300:12-20`). Callable by anyone (anon allowlist).
- Errors: `SLOT_TOO_SOON` (less than now + 2 h), `SLOT_TOO_FAR` (more than now + 60 days), `SLOT_INVALID`.
- In IST, the minute must be :00 or :30 with 0 seconds, the time must be from 09:00 to 19:00, and 19:30 is refused.

**`reserve_visit(p_listing, p_visit_datetime, p_room default null) → visit_reservations`** (`1300:23-63`). Caller: `require_role('tenant')`.
- Preconditions, in order:
  1. The listing is `PUBLISHED`, else `LISTING_UNAVAILABLE`.
  2. The caller isn't the owner or the assigned broker, else `CANNOT_RESERVE_OWN_LISTING`.
  3. For SHARED listings an AVAILABLE room of that listing is required (`ROOM_REQUIRED`); for other types a room is refused (`ROOM_NOT_APPLICABLE`).
  4. The slot is valid.
  5. On a WITHOUT_BROKER listing, a block between the tenant and the owner raises `BLOCKED`.
  6. No live reservation exists for the same tenant and listing, else `ALREADY_RESERVED`.
- Effects for WITH_BROKER: insert as `REQUESTED`, set `FINDING_AGENT`, then `create_lead(listing, 'TENANT_LEAD', reservation)`.
- Effects for WITHOUT_BROKER: insert as `REQUESTED`; create a `threads` row (tenant, owner, reservation) and a `calendar_events` row (`TENANT_VISIT`, `DRAFT`, `scheduled_datetime` = the requested slot, `visitor_summary` = "{first} (tenant)", `owner_notified_flag = true`); notify the owner with `VISIT_REQUESTED` (including `thread_id`). The reservation **stays `REQUESTED`** until the owner calls `schedule_visit`.
- Returns the reloaded row.

**`cancel_reservation(p_reservation) → visit_reservations`** (`1300:66-85`). Caller: `auth.uid()` must be the reservation's tenant, else `NOT_FOUND`. There is no role check.
- Refuses with `INVALID_STATE:<s>` for UNLOCKED, HANDED_OFF_OFFLINE and CANCELLED, and with **`CANCEL_WINDOW_CLOSED` if `now() >= unlock_at`**. Both checks are computed and don't depend on the cron job.
- Effects:
  - sets the reservation to `CANCELLED`;
  - sets any PENDING attempts of its lead to `EXPIRED`;
  - sets the lead to `CANCELLED` if it was DISPATCHING or UNASSIGNED (an ACCEPTED lead keeps its status);
  - cancels DRAFT and SCHEDULED events, notifying their broker and owner with `VISIT_CANCELLED`.
- Tokens are **not refunded**.

**`my_reservations()`** (`0500:173-197`) lists the caller's reservations with the listing card fields, room name, the latest non-cancelled event id, the thread id, and the agent's first name.

**`get_listing_agent(p_listing)`** (`0400:499-523`) feeds the S11 "Meet your Agent" card. It uses the broker on the caller's accepted lead for that listing, or else the listing's `assigned_broker_id`. It returns the first name, last initial, avatar, areas and activity stats, never contact details.

### Agent

**`broker_lead_inbox()`** (`1300:101-137`). Caller: `require_role('broker')`.
- Returns one row per attempt the agent has ever received, PENDING first, then the newest: attempt and lead ids, type, decision, deadline, `is_current`, `lead_status`, `accepted_by_me`, `token_cost`, listing card fields, the room's rent and name, and the visit time.
- `tenant_first_name` is filled **only if this agent holds the lead and the event has unlocked** (`tenant_unlocked_for_broker`). `owner_first_name` is filled only for house-owner leads.
- `event_id`, `event_status`, `unlock_at` and `thread_id` are filled only when `accepted_by_me`.

**`accept_lead(p_attempt, p_idempotency_key) → jsonb`** (`0400:279-347`). Caller: `require_role('broker')`. This is the **only** place a DEBIT row is written.
1. A key shorter than 8 chars raises `IDEMPOTENCY_KEY_REQUIRED`.
2. **Replay by key:** if a transaction with this key exists, it must be this agent's DEBIT (else `IDEMPOTENCY_KEY_CONFLICT`). The call then returns `accept_result(lead) || {replayed: true}`.
3. `SELECT … FOR UPDATE` the attempt; it must belong to the caller, else `NOT_FOUND`. Then lock the lead `FOR UPDATE`.
4. **Replay by state:** if the lead is already `ACCEPTED` by the caller, the call returns `{replayed: true}`. This covers a second click with a new key.
5. The lead must be `DISPATCHING`, `current_attempt_id` must equal this attempt, and the decision must be `PENDING`, else `NOT_CURRENT_ATTEMPT`. Then `now() >= deadline` raises `LEAD_EXPIRED`, a suspended agent raises `BROKER_SUSPENDED`, and a block with the counterparty raises `BLOCKED`.
6. Lock the wallet `FOR UPDATE`; `balance < cost` raises `INSUFFICIENT_BALANCE`.
7. Insert the DEBIT (cost, key, note "Accepted <type>"), decrement the balance, set the attempt to `ACCEPTED`, set the lead to `ACCEPTED` with `broker_id` and `accepted_at`, and set `broker_profiles.last_assigned_at = now()`.
8. Then by lead type:
   - **HOUSE_OWNER_LEAD:** set `listings.assigned_broker_id`; create an owner↔agent thread and a DRAFT `OWNER_MEETING` event with no time yet; notify the owner with `AGENT_ASSIGNED_TO_LISTING`.
   - **TENANT_LEAD:** lock the reservation; create a tenant↔agent thread and a DRAFT `TENANT_VISIT` event at the reserved time, with `visitor_summary` = "Agent X. (Agent) with {tenant first}"; set the reservation to `AGENT_ASSIGNED`; notify the tenant with `AGENT_ASSIGNED`. If `reservation.unlock_at <= now()` (the visit is less than 4 h away), `unlock_event` runs right away.
9. `refresh_broker_metrics`, then return `{lead_id, status, lead_type, event_id, thread_id, tokens_charged, balance, replayed: false}`.

**`reject_lead(p_attempt, p_reason default null) → uuid`** (`0400:349-363`). Caller: broker.
- Locks the attempt and then the lead. Errors: `NOT_FOUND` (not the caller's attempt); `NOT_CURRENT_ATTEMPT` (not PENDING or not current).
- Sets the attempt to `REJECTED` (`responded_at`, reason truncated to 500), calls `dispatch_next_attempt` and refreshes metrics.
- Returns the next attempt id, or null.

**`my_broker_metrics()`** (`1300:253-268`) returns `dispatches_90d`, `acceptance_rate`, `speed_score`, `visit_completion_rate`, `score`, `avg_response_seconds` (90 d), `accepted_leads`, `completed_visits` and `is_new` (`dispatches_90d < 5`).

**`set_broker_localities(text[])`** (`1300:270-279`) raises `LOCALITIES_REQUIRED` for an empty list. It trims and dedupes, then drops blanks.

**`broker_request_topup(p_tokens, p_note)`** (`1300:301-312`).
- Errors: `INVALID_PACK` (anything but 10, 25 or 50); `TOPUP_ALREADY_PENDING`.
- The note is trimmed to 300 chars. Admins are notified with `TOPUP_REQUESTED`.

**`broker_cancel_topup(p_request)`** (`1300:314-321`) sets a PENDING request to `CANCELLED`; anything else raises `NOT_PENDING`.

**`my_wallet_ledger()`** (`1300:392-406`) returns the agent's transactions, newest first, capped at 500. Each row carries `lead_type`, `listing_id`/`listing_title` and `topup_request_id`.

Agents read their own balance straight from the table: `wallets.select('balance')`, allowed by RLS.

### Admin (all call `require_role('admin')` first)

| RPC | Location | Behaviour |
|---|---|---|
| `admin_assign_lead(p_lead, p_broker) → uuid` | `0400:388-406` | Errors: `NOT_A_BROKER`; `INVALID_STATE` unless the lead is `UNASSIGNED`. Inserts an attempt with `manual = true`, the live score as `rank_score` and a normal deadline. Sets the lead back to `DISPATCHING` and the reservation from `UNASSIGNED` to `FINDING_AGENT`. Notifies the agent with `LEAD_OFFERED{manual}`. **Doesn't check** locality, balance, suspension or blocks; `accept_lead` re-checks balance, suspension and blocks. |
| `admin_credit_wallet(p_broker, p_tokens, p_note, p_key) → int` | `1300:354-370` | Tokens must be 1–10 000 (`INVALID_AMOUNT`); the note needs at least 3 chars (`NOTE_REQUIRED`). If the key already exists, returns the current balance (idempotent). Upserts the wallet, locks it, inserts a CREDIT and notifies `WALLET_CREDITED`. |
| `admin_correct_wallet(p_broker, p_tokens, p_note, p_key) → int` | `1300:373-389` | Tokens must be 1–10 000; the note needs at least 5 chars; idempotent by key. Locks the wallet: `NOT_FOUND` if there's no wallet, `INSUFFICIENT_BALANCE` if it would go negative. Inserts an **ADJUSTMENT** (never a DEBIT) with `created_by`. No notification. |
| `admin_decide_topup(p_request, p_approve, p_note) → wallet_topup_requests` | `1300:324-351` | Locks the request. If it isn't PENDING, a replay of the same decision returns the row unchanged; a different decision raises `NOT_PENDING`. **Approve:** CREDIT with key `topup:<request id>` (so it can credit only once), status `APPROVED` with `transaction_id`, notify `WALLET_CREDITED`. **Decline:** needs a note (`NOTE_REQUIRED`), status `REJECTED`, notify `TOPUP_REJECTED`. |
| `admin_set_broker_suspended(p_broker, bool)` | `0400:425-430` | Flips `broker_profiles.suspended` only. |
| `admin_suspend_user(p_user, bool, p_report?)` | `1400:228-246` | Sets `profiles.suspended_at` and `broker_profiles.suspended`. On suspend, each PENDING attempt is set to `REJECTED` ("agent suspended") and re-dispatched. Optionally sets the report to `ACTIONED`. |
| `admin_broker_overview()` | `0400:432-446` | All agents with balance and live metrics, ordered by score descending. |
| `admin_leads(p_status?, p_type?)` | `1300:409-433` | Up to 300 leads, newest first. Each row includes `accepted_by`, `token_cost` and `attempts` as JSON (agent name, rank_score, decision, dispatched/deadline/responded, response_seconds, manual, reject_reason). |
| `admin_topup_requests(p_status default 'PENDING')` | `1300:435-448` | Requests joined with the agent's name and current balance. A null status returns all. |
| `admin_update_config(jsonb)` | `0100:262-282` | Ranking weights, window, costs, `prefer_listing_broker`, `demo_mode`. The CHECK constraints reject out-of-range values. |

### Internal (not client-callable)

**`create_lead(p_listing, p_type, p_reservation?) → uuid`** (`0400:247-264`)
- Runs `INSERT … ON CONFLICT DO NOTHING`. If a matching non-cancelled lead already exists, it returns that lead's id without dispatching again (idempotent).
- Otherwise it calls `dispatch_next_attempt`.

**`dispatch_next_attempt(p_lead) → uuid`** (`0400:188-245`)
- Locks the lead `FOR UPDATE`. It does nothing unless the status is DISPATCHING or UNASSIGNED **and** no PENDING attempt exists.
- **Eligible agents** satisfy all of the following:
  - they hold the `broker` role and have a `broker_profiles` row and a wallet;
  - `not suspended` and not `is_deleted`;
  - the listing's locality is in their localities (case-insensitive);
  - `balance >= lead_token_cost(type)`;
  - they aren't the listing owner or the counterparty (the tenant for tenant leads, the owner for house-owner leads);
  - they've never had an attempt on this lead;
  - there's no block in either direction with the counterparty.
- **Order:**
  1. the listing's `assigned_broker_id` first, if the lead is a TENANT_LEAD and `prefer_listing_broker` is on;
  2. `broker_metrics.score` descending;
  3. `last_assigned_at` ascending (NULLs first);
  4. `user_id` (a deterministic final tie-break).

  Takes `LIMIT 1`.
- **If nobody is eligible:** the lead goes to `UNASSIGNED` with `current_attempt_id = null`; a reservation in REQUESTED or FINDING_AGENT goes to `UNASSIGNED`, and the tenant is notified with `RESERVATION_UNASSIGNED`; admins are notified with `LEAD_UNASSIGNED`.
- **Otherwise:** inserts the attempt (`rank_score`, `deadline = now() + window`), sets the lead to `DISPATCHING` with the current attempt, and notifies the agent with `LEAD_OFFERED`.

**`broker_metrics(p_broker)`** (`0400:137-161`) is computed over the agent's **non-PENDING attempts in the last 90 days**:
- `acceptance_rate` = mean(decision = ACCEPTED).
- `speed_score` = mean(max(0, 1 − (coalesce(responded_at, deadline) − dispatched_at) / (deadline − dispatched_at))). Expired attempts therefore score 0.
- `visit_completion_rate` = distinct leads with a `HANDED_OFF_OFFLINE` event ÷ leads with status ACCEPTED (all time). It is 0 when there are no accepted leads.
- If `n < 5`, all three metrics are set to 0.5 (neutral).
- `score = w_accept·acc + w_speed·spd + w_complete·comp`, rounded to 4 places.

**`close_listing_pipeline(p_listing)`** (`0400:606-621`) runs when the owner marks the listing Rented/Unavailable, an admin deactivates it, or an owner deletes their account. It sets PENDING attempts to `EXPIRED`, DISPATCHING/UNASSIGNED leads to `CANCELLED`, and DRAFT/SCHEDULED events to `CANCELLED`. Every reservation not yet UNLOCKED, HANDED_OFF_OFFLINE or CANCELLED becomes `CANCELLED`, and its tenant is notified with `LISTING_NO_LONGER_AVAILABLE`.

## 7. Triggers & jobs

| Name | Kind | Behaviour |
|---|---|---|
| `visit_reservations_unlock` | BEFORE INSERT / UPDATE OF `reserved_visit_datetime` | Sets `unlock_at = reserved − 4h` (`0400:51-61`). `schedule_visit` updating the time therefore recomputes it. |
| `*_touch` | BEFORE UPDATE | Maintains `updated_at` on all the tables above. |
| `dwello-expire-and-advance` | pg_cron `* * * * *` (`1000:7`) | `expire_and_advance()` (`0400:366-385`) walks PENDING attempts with `deadline <= now()`, ordered by deadline, `FOR UPDATE SKIP LOCKED`. Each `UPDATE … WHERE decision = 'PENDING'` sets the attempt to EXPIRED (`responded_at = null`); only when that update hits a row does it call `dispatch_next_attempt` and `refresh_broker_metrics`. Returns the number expired. Overlapping or repeated runs never advance a lead twice. |
| `dwello-process-calendar` | pg_cron (calendar spec) | Moves a reservation `AGENT_ASSIGNED`/`SCHEDULED` → `UNLOCKED` → `HANDED_OFF_OFFLINE` via `unlock_event` and the handoff loop (`0500:40-83`), and refreshes broker metrics on handoff. |

The cron migration is skipped under PGlite, where the tests call the job functions directly.

## 8. State machines

### Reservation (`visit_reservations.status`)

```mermaid
stateDiagram-v2
  [*] --> REQUESTED: reserve_visit
  REQUESTED --> FINDING_AGENT: WITH_BROKER (same txn)
  REQUESTED --> SCHEDULED: owner schedule_visit (WITHOUT_BROKER)
  FINDING_AGENT --> AGENT_ASSIGNED: accept_lead
  FINDING_AGENT --> UNASSIGNED: dispatch finds no agent
  UNASSIGNED --> FINDING_AGENT: admin_assign_lead
  AGENT_ASSIGNED --> SCHEDULED: agent schedule_visit
  AGENT_ASSIGNED --> UNLOCKED: unlock_event (accepted < 4h / cron)
  SCHEDULED --> UNLOCKED: unlock_event at unlock_at
  UNLOCKED --> HANDED_OFF_OFFLINE: process_calendar after visit time
  REQUESTED --> CANCELLED: cancel_reservation (before unlock_at) / close_listing_pipeline / delete_my_account
  FINDING_AGENT --> CANCELLED
  AGENT_ASSIGNED --> CANCELLED
  SCHEDULED --> CANCELLED
  UNASSIGNED --> CANCELLED
```

`UNASSIGNED`, `CANCELLED` and `HANDED_OFF_OFFLINE` free the `visit_reservations_one_active` slot, so the tenant can reserve again.

### Lead (`leads.status`)

```mermaid
stateDiagram-v2
  [*] --> DISPATCHING: create_lead + first attempt
  [*] --> UNASSIGNED: create_lead, nobody eligible
  DISPATCHING --> DISPATCHING: reject / expiry → next attempt
  DISPATCHING --> UNASSIGNED: no eligible agent left
  UNASSIGNED --> DISPATCHING: admin_assign_lead
  DISPATCHING --> ACCEPTED: accept_lead
  DISPATCHING --> CANCELLED: cancel_reservation / close_listing_pipeline
  UNASSIGNED --> CANCELLED: cancel_reservation / close_listing_pipeline
  ACCEPTED --> CANCELLED: agent deletes account (locked visit cancelled, 1500:106)
```

### Attempt (`lead_attempts.decision`)

```mermaid
stateDiagram-v2
  [*] --> PENDING: dispatch_next_attempt / admin_assign_lead
  PENDING --> ACCEPTED: accept_lead (now < deadline)
  PENDING --> REJECTED: reject_lead / tenant blocks agent / admin_suspend_user / agent deletes account
  PENDING --> EXPIRED: expire_and_advance / cancel_reservation / close_listing_pipeline
```

### Top-up request

`PENDING → APPROVED` (CREDIT) · `PENDING → REJECTED` (with a note) · `PENDING → CANCELLED` (by the agent). At most one PENDING request per agent.

## 9. Notifications emitted

Every notification is written to `notifications` through `notify` / `notify_admins` (`0100:140-147`). Email and WhatsApp fan-out is covered by the notifications spec.

| Type | Recipient | Emitted by |
|---|---|---|
| `LEAD_OFFERED` | agent | `dispatch_next_attempt`, `admin_assign_lead` (`manual: true`) |
| `LEAD_UNASSIGNED` | all admins | `dispatch_next_attempt` |
| `RESERVATION_UNASSIGNED` | tenant | `dispatch_next_attempt` |
| `AGENT_ASSIGNED` | tenant | `accept_lead` (tenant lead) |
| `AGENT_ASSIGNED_TO_LISTING` | owner | `accept_lead` (house-owner lead) |
| `VISIT_REQUESTED` | owner | `reserve_visit` (Without-Broker) |
| `VISIT_CANCELLED` | agent + owner | `cancel_reservation` |
| `LISTING_NO_LONGER_AVAILABLE` | tenant | `close_listing_pipeline` |
| `TOPUP_REQUESTED` | all admins | `broker_request_topup` |
| `WALLET_CREDITED` | agent | `admin_credit_wallet`, `admin_decide_topup` (approve) |
| `TOPUP_REJECTED` | agent | `admin_decide_topup` (decline) |

The client also refreshes over Realtime:
- the inbox subscribes to `lead_attempts` and `calendar_events` filtered to `broker_id = me` (`BrokerDashboard.tsx:57-66`), and also polls every 60 s;
- the wallet subscribes to `wallet_topup_requests` and `wallet_transactions` INSERTs (`WalletPage.tsx:28-35`);
- the calendar subscribes to `calendar_events` and `visit_reservations` (`calendar/api.ts:46-61`);
- the admin leads monitor polls every 30 s.

## 10. Edge cases, concurrency & decisions

- **Double accept / races.** Every concurrent `accept_lead` call on one attempt serialises on the attempt's row lock. After the first commits, later calls see the lead `ACCEPTED` by the caller and replay. A shared key hits the replay-by-key branch. Even if a race slipped past both checks, the `idempotency_key` UNIQUE index and `wallet_transactions_one_debit_per_lead` would abort the second insert. Lock order is always attempt → lead → wallet in `accept_lead` and attempt → lead in `reject_lead`, so the two can't deadlock each other.
- **Two PENDING attempts** are impossible. `dispatch_next_attempt` locks the lead and checks for a live offer, and the partial unique index `lead_attempts_one_pending_per_lead` backs that check up.
- **Accept at the deadline.** `now() >= deadline` raises `LEAD_EXPIRED` even if the cron job hasn't run yet. Equally, a lead that the cron job has already expired raises `NOT_CURRENT_ATTEMPT`.
- **Short wallet.** Dispatch skips the agent. If the balance changes between dispatch and accept, `accept_lead` re-checks it. The UI swaps the Accept button for a top-up link.
- **Visit less than 4 h away when accepted.** The event unlocks inside `accept_lead`. Tokens are not refunded if the tenant cancels after acceptance (README decision).
- **Without-Broker** reservations never touch the wallet or the lead tables.
- **Blocks.** A block between agent and tenant excludes the agent from dispatch, and `accept_lead` re-checks it (`BLOCKED`). A tenant blocking the agent who currently holds their PENDING offer sets that attempt to `REJECTED` ("blocked by tenant") and re-dispatches (`1400:171-188`).
- **Suspension.** Suspended agents (`broker_profiles.suspended`) are skipped by dispatch, and `accept_lead` refuses them with `BROKER_SUSPENDED`. `profiles.suspended_at` makes `require_role` refuse every non-admin RPC.
- **Account deletion** (`1500:59-110`):
  - a tenant's open reservations are cancelled, bypassing the unlock-window rule;
  - a deleted agent's PENDING attempts are set to `REJECTED` and re-dispatched;
  - the agent's still-locked DRAFT/SCHEDULED events are cancelled, with the tenant and owner notified and the lead set to `CANCELLED`;
  - the wallet is never touched.
- **Client clock.** Every countdown and slot cutoff uses `useServerNow` / `useCountdown`. These measure the offset from the `server_now()` RPC with a round-trip midpoint and cache it for 5 min (`lib/serverTime.ts`).
- **Decisions recorded in code or README:**
  - `last_assigned_at` is updated on **accept**, not on dispatch;
  - admin removals of tokens are `ADJUSTMENT`, so `DEBIT` stays exclusive to `accept_lead`;
  - there is no payment gateway; top-ups are confirmed offline;
  - the bell doesn't render lead or top-up types it doesn't know.

## 11. Test coverage

**`npm run test:db`** (`scripts/test-db.mjs`) runs on PGlite as real `authenticated` users. Relevant assertions:

- **Seed sanity** (`:41-47`): reservations and leads exist in every status, and agent scores vary.
- **Core dispatch** (`:98-169`):
  - a With-Broker reservation goes to `FINDING_AGENT` with one PENDING TENANT_LEAD attempt;
  - the listing's agent is offered first;
  - the deadline is dispatch + 15 min, and only one agent holds the lead at a time;
  - reject advances to a different agent, and expiry advances exactly once across two cron runs;
  - nobody is offered the same lead twice, and the zero-balance agent is skipped;
  - accept deducts exactly 1 token, writes one DEBIT row, and creates a thread plus a DRAFT event;
  - reschedule recomputes `unlock_at`;
  - with no agent left, the lead goes to UNASSIGNED; admin manual assign works and still charges on accept;
  - admin credit is idempotent.
- **Phase 4 block** (`:285-430`):
  - the 19:00 last slot is valid;
  - in demo mode the window is 1 min;
  - **no tenant name, phone or email appears in any agent-callable response** before unlock, for both the offered and the accepted agent; after unlock the first name and phone appear;
  - reject moves on immediately; an unanswered offer moves on once;
  - a 0-token agent is skipped;
  - repeat dispatch can't create a second PENDING attempt, and the DB constraint refuses one;
  - a configured cost of 2 tokens is charged once, a double-click and a second key both replay, and the DEBIT constraint refuses a second row;
  - a Without-Broker reservation stays `REQUESTED` with no lead and no token change, gets a thread and a DRAFT event, and the owner's confirm sets `SCHEDULED`;
  - an approved top-up credits once and is linked in the ledger;
  - an admin correction is an `ADJUSTMENT` with `created_by`;
  - `admin_leads` returns the attempt history.
- **Elsewhere:**
  - a blocked agent is excluded from dispatch (`:518`);
  - suspension stops dispatch (`:537`);
  - deletion cancels the reservation, the lead and the pending offer (`:647`);
  - an agent's deletion cancels their locked visits and passes on their offers (`:681`).

**`npm run test:concurrency`** (`scripts/concurrency-test.mjs`) runs against a real stack through PostgREST:
1. 25 simultaneous `accept_lead` calls (20 with distinct keys, 5 sharing one) plus a rival agent's call. It asserts exactly one non-replayed success, `NOT_FOUND` for the rival, exactly one DEBIT row, and the balance down by exactly `token_cost`.
2. Two simultaneous `reject_lead` calls on the same attempt leave at most one PENDING attempt.

## 12. Known gaps / divergences from `DWELLO_LOVABLE_PROMPT (claude code).md`

| # | Observation | Where |
|---|---|---|
| 1 | The spec's "manual credit/debit" became credit plus an `ADJUSTMENT` correction. This is intentional (README). | `1300:7-9,373` |
| 2 | The spec says a 1–5 minute window is allowed in demo mode; the code allows **1–20**. The Config field's error text still says "(1–5 allowed only in demo mode)". | `0100:86-88`, `AdminConsole.tsx:226` |
| 3 | The `SLOT_INVALID` copy says "between 9:00 AM and 7:30 PM", but since `1300` the server's last slot is 19:00. The stale `0400` comment also says 19:30. | `src/lib/supabase.ts:61`, `0400:531` |
| 4 | **Without-Broker reservations the owner never confirms:** `unlock_event` only moves a reservation in AGENT_ASSIGNED or SCHEDULED to UNLOCKED, and the handoff step only moves UNLOCKED ones. A Without-Broker reservation still in `REQUESTED` therefore stays `REQUESTED` forever, even though its DRAFT event unlocks and is handed off. It also keeps occupying `visit_reservations_one_active`. | `0500:52,77` |
| 5 | `admin_set_broker_suspended` (Agents table → Suspend) only sets the flag. An offer the agent currently holds isn't moved on until it expires; `admin_suspend_user` (Reports) does move it on immediately. | `0400:425-430` vs `1400:228-246`; `AdminConsole.tsx:162` |
| 6 | `admin_assign_lead` doesn't check locality, balance, suspension, blocks or prior attempts. The admin dropdown lists every non-suspended agent, including ones with 0 tokens. `accept_lead` still guards balance, suspension and blocks. | `0400:388-406`, `AdminConsole.tsx:126` |
| 7 | Rejections caused by a block, a suspension or an account deletion are recorded as `REJECTED` with a `responded_at`, so they count against that agent's acceptance rate. | `1400:183,240`, `1500:93` |
| 8 | `RESERVATION_UNASSIGNED`, `LEAD_UNASSIGNED` and `TOPUP_REQUESTED` have no entry in `notifications/copy.ts`, so they never show in the bell. A tenant whose visit goes UNASSIGNED sees it only in My visits. | `features/notifications/copy.ts` |
| 9 | The spec lists "cached metrics" on `broker_profiles`. They are refreshed but never read; ranking always recomputes `broker_metrics()` per candidate. That's correct, but it costs O(agents × attempts) per dispatch. | `0400:204-217` |
| 10 | `visit_completion_rate` divides 90-day-agnostic handoffs by all-time ACCEPTED leads, while acceptance and speed are 90-day figures. | `0400:151-156` |
| 11 | The heading and comment of the concurrency script's second case say "reject + expiry", but it races two rejects. | `scripts/concurrency-test.mjs:81-88` |
| 12 | The hooks `useMyReservations` and `useCancelReservation` are duplicated in `features/reservations/api.ts` and `features/calendar/api.ts`, with the same query keys. | — |
| 13 | The date picker allows today+59 days; the server allows now+60 days. This is harmless. | `ReserveVisitDialog.tsx:118`, `1300:17` |
| 14 | The **Past** tab hides attempts where `accepted_by_me` is true. A lead the agent accepted that later became `CANCELLED` (for example after the agent deleted their account) appears in neither My leads nor Past. | `BrokerDashboard.tsx:70-71` |

## 13. Source index

| Area | Files |
|---|---|
| Schema & core RPCs | `supabase/migrations/20261130000400_leads_wallet.sql` |
| Phase 4 overrides (slots, reserve, cancel, privacy-masked feeds, metrics, top-ups, admin) | `supabase/migrations/20261130001300_reservations_leads_wallet.sql` |
| Config, `require_role`, notify | `supabase/migrations/20261130000100_core.sql`, `20261130001400_calendar_chat_moderation.sql:70-85` |
| Unlock / handoff / schedule | `supabase/migrations/20261130000500_calendar.sql` |
| Grants & Realtime | `supabase/migrations/20261130000900_hardening.sql` |
| Cron | `supabase/migrations/20261130001000_cron.sql` |
| Block / suspend / delete side-effects | `20261130001400_calendar_chat_moderation.sql:171-246`, `20261130001500_settings_notifications.sql:59-110` |
| Tenant UI | `src/features/reservations/{api.ts,ReserveVisitDialog.tsx}`, `src/features/listings/detail/PriceCard.tsx`, `src/features/calendar/{api.ts,CalendarPage.tsx}` |
| Agent UI | `src/features/leads/BrokerDashboard.tsx`, `src/features/wallet/WalletPage.tsx` |
| Admin UI | `src/features/admin/AdminLeads.tsx`, `src/features/admin/AdminConsole.tsx` (Queues, Agents, Config) |
| Server clock | `src/lib/serverTime.ts` |
| Error copy | `src/lib/supabase.ts` |
| Tests | `scripts/test-db.mjs`, `scripts/concurrency-test.mjs` |
