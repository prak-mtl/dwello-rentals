# Dwello — System Low-Level Design (combined FE + BE)

This doc covers the cross-layer contracts: how a frontend call becomes a database transition and how the result comes back. Module internals are in [frontend-lld](frontend-lld.md) and [backend-lld](backend-lld.md). Architecture rationale is in [system-hld](system-hld.md).

---

## 1. Interface contract

### 1.1 Transport surfaces

| Surface | Client API | Server | Auth |
|---|---|---|---|
| Tables / views (read) | `supabase.from(t).select()` → `GET /rest/v1/<t>` | PostgREST → RLS | anon or user JWT |
| Self-owned writes | `.insert/.update/.delete` on `favourites`, `messages`, `listing_media`, `notification_prefs`, `profiles(avatar_url)`, `rooms(delete)` | RLS + column grants + triggers | user JWT |
| RPC | `supabase.rpc(fn, args)` → `POST /rest/v1/rpc/<fn>` | SECURITY DEFINER plpgsql | EXECUTE grant + `require_role` / `require_active_user` |
| Auth | `signInWithOtp`, `verifyOtp`, `signInWithOAuth`, `signInWithPassword` (demo), `updateUser` | GoTrue | — |
| Storage | `storage.from(b).upload / createSignedUrl / getPublicUrl`; TUS `POST /storage/v1/upload/resumable` | Storage API + `storage.objects` RLS | user JWT |
| Realtime | `channel().on('postgres_changes', …)` | Realtime (WAL → RLS-filtered) | user JWT |
| Server → server | `net.http_post` (cron) → Edge Function → `rpc` with service role | — | service role key from Vault |

### 1.2 Typing

`npm run gen:types` boots the migrations in PGlite and writes `src/lib/database.types.ts`, which contains tables, views, enums, and every function `authenticated` can execute. All `from()`/`rpc()` calls are typed by it. A schema change means regenerating, after which `tsc` flags any call site that broke.

### 1.3 Error contract

```mermaid
flowchart LR
  P["plpgsql: raise exception 'CODE:detail'"] --> PR[PostgREST 4xx JSON<br/>message, code=SQLSTATE]
  PR --> U["unwrap(res)"] --> E["AppError<br/>.code = 'CODE'<br/>.message = friendlyError()"]
  E --> T[default mutation onError → toast]
  E --> C[component branches on .code<br/>e.g. LEAD_EXPIRED → refetch inbox]
```

- Codes are uppercase snake case and may carry a `:detail` suffix (`ROLE_REQUIRED:broker`, `CHECKLIST_INCOMPLETE:area_media_done`, `INVALID_STATE:PUBLISHED`).
- Postgres permission errors (`42501 permission denied …`) reach the user as the raw message if it's short, otherwise as generic copy.
- Copy lives in one map, `ERRORS` in `src/lib/supabase.ts`. Adding a new error code to an RPC means adding a line there.

Representative codes by layer:

| Gate | Codes |
|---|---|
| Identity | `AUTH_REQUIRED`, `ROLE_REQUIRED:<r>`, `ACCOUNT_DELETED`, `ACCOUNT_SUSPENDED` |
| Supply | `INVALID_STATE:<s>`, `NOT_PENDING`, `OFFER_EXPIRED`, `NOT_DRAFT`, `CHECKLIST_INCOMPLETE:<k>`, `PIN_OUTSIDE_INDIA`, `HIGHLIGHTS_MUST_NOT_REFERENCE_REVIEWS`, `REQUEST_CANCELLED` |
| Demand | `SLOT_INVALID`, `SLOT_TOO_SOON`, `SLOT_TOO_FAR`, `ALREADY_RESERVED`, `LISTING_UNAVAILABLE`, `ROOM_REQUIRED` |
| Lead / wallet | `LEAD_EXPIRED`, `NOT_CURRENT_ATTEMPT`, `INSUFFICIENT_BALANCE`, `IDEMPOTENCY_KEY_CONFLICT`, `NOTE_REQUIRED` |
| Chat / moderation | `BLOCKED`, `LISTING_UNAVAILABLE`, `RECIPIENT_DELETED`, `CANNOT_BLOCK_SELF` |
| Listings | `LISTING_TAKEN_DOWN`, `NOT_PUBLISHED_YET` |

### 1.4 Idempotency contract

| Operation | Client key | Server guarantee |
|---|---|---|
| `accept_lead` | `sessionStorage['dwello:accept-key:<attempt>']`, a UUID that survives double-clicks, retries and reloads (`features/leads/BrokerDashboard.tsx:25`) | Unique `idempotency_key`; the same key returns the original result with `replayed: true`; partial unique index allows one DEBIT per lead |
| `admin_credit_wallet` / top-up decision | caller-supplied key / request id | credit applied once per key/request |
| `creator_submit`, `record_onsite_payment`, `delete_my_account` | — | a repeat call returns the existing state |
| Notification fan-out | — | claim = `UPDATE … SET emailed_at … FOR UPDATE SKIP LOCKED RETURNING`; release on failure; `send_attempts < 5` |
| Cron jobs | — | status guards + `SKIP LOCKED`; `dispatch_next_attempt` no-ops while a PENDING attempt exists |

### 1.5 Time contract

- The server is the only clock. `server_now()` → `useServerOffset` (offset = server − RTT midpoint, cached 5 min) → `useServerNow` / `useCountdown(deadline)`.
- Deadlines (`lead_attempts.deadline`, `creator_assignments.deadline`, `calendar_events.unlock_at`) are columns computed in SQL. The client only displays them, and the server re-checks on every action.
- Display is in Asia/Kolkata (`formatIST`). Slots are built client-side with `istInstant()` and validated server-side by `validate_visit_slot`: 30-minute grid from 09:00 to 19:00 IST, at least 2 h ahead, at most 60 days out.

## 2. End-to-end sequences

### 2.1 Sign-in and resume the interrupted action

```mermaid
sequenceDiagram
  actor U as Visitor
  participant FB as FavouriteButton / PriceCard
  participant AM as AuthModal
  participant GT as GoTrue
  participant DB as Postgres
  U->>FB: tap ♥ (or "Reserve a visit")
  FB->>AM: open(reason, onDone=resume)
  U->>AM: email → Continue
  AM->>GT: signInWithOtp(email)  (6-digit code → Mailpit / e-mail)
  U->>AM: code
  AM->>GT: verifyOtp(type:'email')
  GT->>DB: auth.users insert → handle_new_user (profile, tenant role, prefs)
  AM->>DB: select profiles.first_name
  alt new user
    AM->>DB: rpc complete_signup(first, last, dob)
  end
  AM-->>FB: onDone() → upsert favourite / open slot picker
```

### 2.2 Reserve a visit (With-Broker) → agent accepts

```mermaid
sequenceDiagram
  actor T as Tenant
  participant RV as ReserveVisitDialog
  participant DB as Postgres
  participant RT as Realtime
  participant BD as BrokerDashboard (agent)
  T->>RV: pick date + slot, Confirm
  RV->>DB: rpc reserve_visit(listing, at, room?)
  DB->>DB: validate_visit_slot · block checks · insert visit_reservations(FINDING_AGENT)
  DB->>DB: create_lead(TENANT_LEAD) → dispatch_next_attempt<br/>(eligible: locality, balance ≥ cost, not tried, not blocked, not suspended;<br/>rank by score, listing agent first, oldest last_assigned_at)
  DB->>DB: insert lead_attempts(PENDING, deadline = now + window) · notify(LEAD_OFFERED)
  RV-->>T: invalidate reservations/threads/calendar → "Finding your agent…"
  DB-->>RT: lead_attempts INSERT
  RT-->>BD: lead-attempts:{uid} → invalidate ['broker'] → inbox card + countdown
  BD->>DB: rpc accept_lead(attempt, key)
  DB->>DB: FOR UPDATE attempt + wallet · deadline/current/balance checks<br/>DEBIT txn · balance − cost · lead ACCEPTED · reservation AGENT_ASSIGNED<br/>thread(tenant↔agent) · calendar_events DRAFT · notify(AGENT_ASSIGNED)
  DB-->>BD: {status: ACCEPTED, tokens_charged, replayed}
  DB-->>RT: notifications INSERT (tenant)
  RT-->>T: toast "An agent accepted…" · invalidate all
```

If nobody responds, `expire_and_advance` (every minute) sets the attempt to `EXPIRED` and dispatches the next agent. When no eligible agent is left, the lead becomes `UNASSIGNED`, the reservation `UNASSIGNED`, and notifications go out to the tenant (`RESERVATION_UNASSIGNED`) and admins (`LEAD_UNASSIGNED`).

### 2.3 Schedule → unlock → handoff

```mermaid
sequenceDiagram
  participant A as Agent (ScheduleVisitDialog)
  participant DB as Postgres
  participant CR as pg_cron
  participant O as Owner calendar
  participant T as Tenant (ContactUnlockCard)
  A->>DB: rpc schedule_visit(event, at)
  DB->>DB: require_active_user · host check · slot rule<br/>SCHEDULED · set_unlock_at trigger (at − 4h) · visitor_summary
  DB-->>O: notify(VISIT_SCHEDULED, "agent + tenant first name")
  DB-->>T: notify(VISIT_SCHEDULED)
  Note over T: useCountdown(unlock_at) on server clock
  T->>DB: rpc get_counterpart_contact(event)  (enabled once countdown hits 0)
  DB-->>T: [] before unlock_at / blocked · else name + phone + email
  CR->>DB: process_calendar(): unlock_event → UNLOCKED + CONTACT_UNLOCKED notifications
  CR->>DB: after scheduled time: UNLOCKED → HANDED_OFF_OFFLINE (+ reservation) · refresh_broker_metrics
```

Access depends only on `now() >= unlock_at` inside the RPC. The cron job only sends notifications and moves statuses.

### 2.4 Creator upload → checklist → publish

```mermaid
sequenceDiagram
  participant MU as MediaUploader (creator)
  participant TUS as Storage TUS
  participant DB as Postgres
  participant O as Owner
  MU->>MU: downscale > 2560 px · queue item (pending)
  MU->>TUS: POST/PATCH /storage/v1/upload/resumable (6 MB chunks, retryDelays 0…60 s)
  Note over MU,TUS: offline → paused; online → auto-resume; reload → resume from fingerprint
  TUS->>DB: storage.objects insert (policy: first path segment = caller's DRAFT listing)
  MU->>DB: insert listing_media(listing, scope, type, section, path, sort)  (RLS: is_draft_creator)
  DB->>DB: on_media_change → refresh_creator_checklist (≥5 property photos, ≥2 area)
  MU->>DB: rpc creator_submit(assignment)
  DB->>DB: checklist 5/5 · guard request not CANCELLED<br/>listing PUBLISHED · request PUBLISHED · notify(LISTING_PUBLISHED)
  alt WITH_BROKER
    DB->>DB: create_lead(HOUSE_OWNER_LEAD) → dispatch
  end
  DB-->>O: bell "Your listing is live"
```

### 2.5 Chat message with attachment

```mermaid
sequenceDiagram
  participant CV as ChatView (sender)
  participant ST as Storage (chat-attachments, private)
  participant DB as Postgres
  participant RT as Realtime
  participant R as Recipient
  CV->>ST: upload <thread_id>/<uuid>-name (≤ 10 MB, image/PDF)
  CV->>DB: insert messages(thread, sender, body, attachment_*)
  DB->>DB: messages_before_insert: participant · not blocked · listing open ·<br/>sender not suspended · recipient not deleted · path in thread folder ·<br/>mask_contact(body) unless thread_unlocked
  DB->>DB: messages_after_insert → notify(NEW_MESSAGE)
  DB-->>RT: messages INSERT
  RT-->>R: messages:{thread} → append · ['threads'] unread badge
  R->>DB: rpc mark_thread_read(thread) → read_at
  DB-->>RT: messages UPDATE (replica identity full)
  RT-->>CV: "Seen"
  R->>ST: createSignedUrl(path, 3600) to view the attachment
```

### 2.6 Notification pipeline

```mermaid
flowchart LR
  RPC[any RPC / trigger] -->|notify / notify_admins| N[(notifications row)]
  N -->|Realtime INSERT| SH[AppShell useNotificationStream<br/>toast + invalidate]
  N -->|my_notification_summary| BELL[NotificationBell badge / list]
  CR[pg_cron 1/min] -->|Vault url+key| EF[send-notifications]
  EF -->|claim_notifications_for_email| N
  EF -->|template + prefs| MAIL[Resend] & WA[WhatsApp stub]
  EF -->|on e-mail failure: release_notification_claim| N
```

Channel rules: `account` e-mail is always sent; `updates` e-mail only if `updates_email`; WhatsApp follows `messages_whatsapp`, or `updates_whatsapp` for the updates category. Every type the database emits has bell copy (`src/features/notifications/copy.ts`) and an e-mail template, except `NEW_MESSAGE`, which the Messages drawer handles (WhatsApp only).

## 3. State ↔ UI mapping

| DB state | Where it surfaces | UI rendering |
|---|---|---|
| `owner_requests.status` SUBMITTED/DISPATCHING → CREATOR_ASSIGNED → ONSITE_DONE → PUBLISHED (UNASSIGNED, CANCELLED) | Owner "My properties" (`my_owner_requests`) | Timeline Submitted → Creator assigned → On-site done → Published |
| `creator_assignments.decision` PENDING (current) | Creator inbox (`my_creator_requests` + assignments) | Offer card with countdown; address hidden until accepted |
| `listings.status` DRAFT / PUBLISHED / RENTED / INACTIVE | Search (`listing_cards`: PUBLISHED, RENTED), detail, favourites, chat | RENTED/INACTIVE → "No longer available" pill, S10 teal notice, composer closed |
| `visit_reservations.status` REQUESTED · FINDING_AGENT · AGENT_ASSIGNED | Tenant My visits, favourites | "Finding your agent…" / Contacted pill |
| … SCHEDULED · UNLOCKED · HANDED_OFF_OFFLINE · CANCELLED · UNASSIGNED | Calendar, favourites | Visit Scheduled pill; unlock countdown → contact card; "Everything from here happens offline" |
| `lead_attempts.decision` PENDING + `deadline` | Agent inbox (`broker_lead_inbox`) | Live countdown; greyed at 0; "Top up to accept" if balance < cost |
| `calendar_events.status` DRAFT/SCHEDULED/UNLOCKED/HANDED_OFF_OFFLINE/CANCELLED | Calendar Month/Week/Agenda (`my_calendar`) | Status chip + "Contact details unlock at …" |
| `blocks` row | Chat (`my_threads.blocked_by_me`), Settings → Blocked users | Red banner; composer disabled; Unblock dialog |
| `profiles.is_deleted` | AuthProvider, chat | Forced sign-out; "Deleted user" read-only thread |

## 4. Cache ↔ Realtime ↔ mutation matrix

| Query key prefix | Filled by | Invalidated by mutation | Invalidated by Realtime |
|---|---|---|---|
| `['listings', …]`, `['listing', id]` | `listing_cards`, search RPC/queries | — | — (refetch on focus / staleTime 30 s) |
| `['favourites', uid]` | `my_favourites` | toggle / archive / deferred remove | global invalidate on any notification |
| `['reservations', …]`, `['calendar', uid]`, `['contact', id]` | `my_reservations`, `my_calendar`, `get_counterpart_contact` | reserve, cancel, schedule | `calendar:{uid}` (calendar_events, visit_reservations) |
| `['broker', …]` | `broker_lead_inbox`, `my_broker_metrics`, wallet RPCs | accept, reject, localities, top-up | `lead-attempts:{uid}`, `wallet:{uid}` |
| `['creator', …]` | assignments + `my_creator_requests`, task page | respond, save, upload, submit | `creator-asg:{uid}` |
| `['threads', …]`, `['messages', thread]` | `my_threads`, `messages` | send, mark read, block | `messages:{thread}`; `NEW_MESSAGE` notification → `['threads']` |
| `['notifications', …]` | `notifications` (RLS), `my_notification_summary` | mark read | `notifications:{uid}` |
| `['admin', …]` | admin RPCs | admin actions | — |

## 5. Security enforcement points (per request)

```mermaid
flowchart TB
  REQ[HTTP request + JWT] --> G1{EXECUTE grant?<br/>anon: browse/RLS helpers only}
  G1 -- no --> X1[42501 permission denied]
  G1 -- yes --> G2{require_role / require_active_user<br/>deleted? suspended?}
  G2 -- fail --> X2[AUTH_REQUIRED / ROLE_REQUIRED / ACCOUNT_*]
  G2 -- ok --> G3{row ownership + current state<br/>FOR UPDATE}
  G3 -- fail --> X3[NOT_FOUND / INVALID_STATE / …]
  G3 -- ok --> G4[write → triggers re-validate<br/>masking · request guards · unlock_at]
  G4 --> RES[result filtered for caller<br/>no PII before unlock]
```

| Data | Who can read | Mechanism |
|---|---|---|
| Phone / e-mail of the counterpart | Tenant ↔ host, only after `unlock_at`, not blocked, caller active | `get_counterpart_contact` |
| Own profile | Self, admin | `profiles` RLS; writes limited to `avatar_url`, plus RPCs |
| Others' names | First name + last initial | `profile_cards`, `my_threads`; tenant shown as "Tenant" to agents before unlock |
| Owner request address | Owner, admin, creator after accepting | `is_request_creator` (ACCEPTED) |
| Draft listings | Their creator, owner, admin | `can_see_listing` |
| Chat attachments | Thread participants | private bucket + folder policy + signed URLs (1 h) |
| Wallet / metrics | The agent, admin | RLS + `my_*` RPCs |

## 6. Configuration surfaces

| Config | Owner | Read by |
|---|---|---|
| `app_config` (single row): agent window 15–20 min (1–20 in demo), creator window, token costs, ranking weights, `prefer_listing_broker`, `unlock_hours = 4`, `onsite_fee_amount = 1500`, `demo_mode` | Admin via `admin_update_config` (CHECK constraints) | RPCs via `cfg()`; FE via `['app-config']` (demo switcher, config form) |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Deploy | SPA |
| Edge secrets `RESEND_API_KEY`, `MAIL_FROM`, `WHATSAPP_API_URL/TOKEN` | Deploy | Edge Function (dry-run when absent) |
| Vault `dwello_functions_url`, `dwello_service_role_key` | Deploy | cron fan-out (no-op when absent) |
| `supabase/config.toml` auth (OTP length, templates, providers) | Deploy | GoTrue |
| `OSM_TILES` | Code | Leaflet maps |

## 7. Testing across layers

| Level | Tool | Covers |
|---|---|---|
| Schema + rules | `npm run test:db`: PGlite + Supabase stubs, 255 assertions run as real roles under RLS | every BR, privileges, privacy leaks, state machines, 1700 fixes |
| Concurrency | `npm run test:concurrency` (real local stack) | 25 concurrent accepts → one debit; racing rejects → ≤ 1 PENDING |
| Types | `npm run typecheck` after `gen:types` | FE ↔ schema contract |
| UI | manual at 360 × 780 and 1280; no automated UI tests yet | — |
