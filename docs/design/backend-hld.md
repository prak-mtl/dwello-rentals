# Dwello — Backend High-Level Design

| | |
|---|---|
| Scope | Supabase backend of Dwello Phase 1 as built on 2026-12-01 (migrations 0100–1800) |
| Companion docs | [backend-lld](backend-lld.md) · [system-hld](system-hld.md) · [system-lld](system-lld.md) |
| Specs | [data-model](../specs/data-model.md) · [architecture](../specs/architecture.md) · [known-issues](../specs/known-issues.md) (authoritative current status) |

**Citations.** `Mxxxx:n` = `supabase/migrations/2026113000xxxx_*.sql` line *n* (e.g. `M0400:188` = `20261130000400_leads_wallet.sql:188`). `EF:n` = `supabase/functions/send-notifications/index.ts:n`. Later migrations redefine earlier functions; this doc always describes the **latest** definition.

| Code | File | Code | File |
|---|---|---|---|
| M0100 | `…000100_core.sql` | M1000 | `…001000_cron.sql` |
| M0200 | `…000200_owner_creator.sql` | M1100 | `…001100_favourite_cards.sql` |
| M0300 | `…000300_listings.sql` | M1200 | `…001200_creator_field_app.sql` |
| M0400 | `…000400_leads_wallet.sql` | M1300 | `…001300_reservations_leads_wallet.sql` |
| M0500 | `…000500_calendar.sql` | M1400 | `…001400_calendar_chat_moderation.sql` |
| M0600 | `…000600_messaging.sql` | M1500 | `…001500_settings_notifications.sql` |
| M0700 | `…000700_moderation_settings.sql` | M1600 | `…001600_notifications_cron_vault.sql` |
| M0800 | `…000800_storage.sql` | M1700 | `…001700_fixes.sql` |
| M0900 | `…000900_hardening.sql` | | |

---

## 1. Goals and non-functional requirements

| # | Requirement | How the backend meets it | Where |
|---|---|---|---|
| G1 | **Every business rule is enforced in the database** (BR-001…013, NFR-04) | RLS on every table. Status-bearing tables have no client INSERT/UPDATE/DELETE. Every transition is one `SECURITY DEFINER` plpgsql RPC that checks the caller's role and the row's current state | M0100:3-5, M0400:657 |
| G2 | **Idempotent jobs and RPCs** | Cron jobs use `FOR UPDATE SKIP LOCKED` plus status guards. Partial unique indexes make double-dispatch and double-debit impossible. `accept_lead` takes an idempotency key | M0400:99,119,279-347,366-385 |
| G3 | **Server time only** | Deadlines (`deadline`, `unlock_at`) are computed in SQL from `now()`. Access gates compare `now()` at read time and never depend on a job. Clients read `server_now()` | M0100:125, M0500:32, M1700:140 |
| G4 | **Privacy (BR-006/012)** | Contact data comes only from `get_counterpart_contact` after `unlock_at`. Chat is masked by a BEFORE INSERT trigger. Counterparts are seen through `profile_cards` (first name + initial). Agents see "Tenant" until unlock | M1700:123, M1500:182, M1300:233-247 |
| G5 | **Exactly-once money-like effects (BR-010)** | Tokens are debited only in `accept_lead`, under row locks, with a UNIQUE idempotency key and at most one DEBIT per lead | M0400:111,119, M1300:7-9 |
| G6 | **Fixed constants can't drift** | `unlock_hours = 4` and `onsite_fee_amount = 1500` are pinned by CHECK constraints, and `admin_update_config` doesn't touch them | M0100:80-81,277 |
| G7 | **Low ops overhead** | Managed Supabase. There is no app server: one Edge Function plus four pg_cron jobs | M1000, M1600 |
| G8 | **Least privilege on the RPC surface** | After 1700, every function's EXECUTE is restated explicitly. PUBLIC and anon are dropped, except for a browse/RLS-helper whitelist | M1700:304-331 |

---

## 2. Architecture overview

```mermaid
flowchart LR
  subgraph Client["React SPA (supabase-js)"]
    Q[REST / RPC] ; A[Auth] ; S[Storage + TUS] ; R[Realtime WS]
  end
  subgraph SB["Supabase project"]
    GW[Kong gateway]
    PRST[PostgREST]
    GT[GoTrue Auth]
    STO[Storage API<br/>+ image transforms]
    RT[Realtime<br/>postgres_changes]
    subgraph PG["Postgres"]
      RLS[RLS policies]
      RPC[SECURITY DEFINER RPCs<br/>plpgsql]
      TRG[Triggers]
      CRON[pg_cron]
      NET[pg_net]
      VAULT[Vault secrets]
    end
    EF[Edge Function<br/>send-notifications · Deno]
  end
  Q --> GW --> PRST --> RLS & RPC
  A --> GW --> GT -->|auth.users triggers| TRG
  S --> GW --> STO -->|storage.objects RLS| RLS
  R <--> RT -->|WAL + RLS| PG
  CRON -->|every minute| RPC
  CRON --> NET -->|POST /functions/v1/send-notifications| EF
  VAULT -.url + service key.-> NET
  EF -->|service_role rpc claim / release| RPC
  EF --> RES[(Resend e-mail)]
  EF --> WA[(WhatsApp provider · stub)]
```

| Service | Used for | Config / source |
|---|---|---|
| Postgres + PostgREST | All data. Tables and views are read under RLS; every state change goes through an RPC. `[api] max_rows = 1000` | `supabase/config.toml:3-5` |
| Auth (GoTrue) | Email OTP (6 digits, 600 s, 30 s throttle), phone OTP (SMS enabled, Twilio off), Google/Apple (off until env set), password (demo personas). Deleted users are banned via `banned_until` | `config.toml:7-62`, M1500:130 |
| Storage | Three buckets (`listing-media`, `chat-attachments`, `avatars`), TUS resumable uploads, image transformations. Project limit 200 MiB | M0800, `config.toml:64-65` |
| Realtime | `postgres_changes` on 9 published tables, filtered by RLS | M0900:37-43, M1300:470-475 |
| pg_cron + pg_net | 4 every-minute jobs, one of which is an HTTP POST to the Edge Function | M1000:7-11, M1600:15-23 |
| Vault | `dwello_functions_url`, `dwello_service_role_key`. The fan-out job is a no-op until both exist | M1600:9-11,20-22 |
| Edge Function | `send-notifications`: claims notification rows, sends e-mail (Resend) and WhatsApp (stub) | EF:1-100 |

### 2.1 Key design decisions

| Decision | Rationale | Trade-off |
|---|---|---|
| Business logic in plpgsql, with no app server | One enforcement point that every client path (REST, RPC, Realtime, Storage) shares. Transactions and row locks come for free | Logic is harder to unit-test outside Postgres, so the PGlite harness exists for that |
| Sequential, one-at-a-time offers for both creators and agents | BR-003/BR-008 fairness. The partial unique index makes "two live offers" unrepresentable | Latency: a lead can take N × window before it is accepted |
| Computed gates plus jobs for side effects | `now() >= unlock_at` is checked at read time, so a late cron never delays access. Jobs only send notifications and advance statuses | Status columns can lag reality by up to one cron tick |
| Notifications are rows, and delivery is a separate pull | Producers stay transactional. The in-app view is real-time, and e-mail/WhatsApp are best-effort | At-least-once e-mail is possible if a send succeeds but its result is lost |
| Soft delete + GoTrue ban (100 y) instead of removing `auth.users` | Keeps FK history intact and stops silent re-registration with the same address | The e-mail address stays reserved |

---

## 3. Security model

### 3.1 Principals

| Principal | Source | Can do |
|---|---|---|
| `anon` | No JWT | SELECT `listing_cards`, `listings` (PUBLISHED/RENTED), `rooms`/`listing_media` via `can_see_listing`, and `app_config`. EXECUTE on the whitelist only: `server_now, cfg, get_listing_agent, can_see_listing, is_admin, is_draft_creator, lead_token_cost, event_host, validate_visit_slot, event_unlocked, thread_unlocked, is_listing_owner, is_request_creator, is_request_owner, is_reservation_broker, is_reservation_tenant, is_thread_participant, has_attempt_on_lead` (M1700:317-322) |
| `authenticated` | User JWT (`auth.uid()`) | RLS-scoped reads, a few self-owned writes (§3.3), EXECUTE on client RPCs. Each RPC checks the role internally |
| `service_role` | Service key (Edge Function only) | Bypasses RLS. The only principal with EXECUTE on `claim_notifications_for_email` and `release_notification_claim` (M1700:326-328) |
| App roles | `user_roles(user_id, role)` with PK `(user_id, role)` (M0100:61-67) | `tenant` (every sign-up, `handle_new_user`), `owner`/`broker` (self-serve via `choose_listing_role`), `creator` (`admin_grant_role`), `admin` (database only). Roles are never stored on the profile and never trusted from the client |

### 3.2 Enforcement layers

```mermaid
flowchart TB
  C[Client request] --> G1{EXECUTE grant?}
  G1 -- no --> X1[permission denied]
  G1 -- yes --> G2{"Gate: require_role(r) / require_active_user() / auth.uid()"}
  G2 -- fail --> X2[AUTH_REQUIRED · ROLE_REQUIRED:r · ACCOUNT_DELETED · ACCOUNT_SUSPENDED]
  G2 -- ok --> G3{"Row lock + ownership + state guard<br/>(SELECT … FOR UPDATE)"}
  G3 -- fail --> X3[NOT_FOUND · INVALID_STATE:s · NOT_CURRENT_ATTEMPT …]
  G3 -- ok --> G4[Mutation inside the definer<br/>+ CHECK / UNIQUE / triggers]
  G4 --> N[notify / notify_admins rows]
```

| Mechanism | Rule | Source |
|---|---|---|
| RLS everywhere | Every `public` table has RLS enabled. SELECT is scoped to owner, participant or admin. Policies call definer helpers (`is_admin`, `is_request_owner`, `has_attempt_on_lead`, …) so they don't recurse | M0100:283-309, M0200:268-289, M0400:624-658 |
| No client writes on status tables | `revoke insert, update, delete … from anon, authenticated` on `user_roles, app_config, notifications, owner_requests, creator_profiles, creator_assignments, listings, broker_profiles, wallets, wallet_transactions, wallet_topup_requests, visit_reservations, leads, lead_attempts, blocks, calendar_events, threads, reports` | M0100:297-303, M0200:282-289, M0300:303, M0400:657, M0500:199, M0600:104, M0700:96, M1300:299 |
| Definer RPCs are the only transition path | Every RPC is `security definer set search_path = public` (`public, auth` for `delete_my_account`, `my_auth_methods`) | M1500:24,60 |
| `require_role(role)` | Raises `AUTH_REQUIRED`, `ROLE_REQUIRED:<role>`, `ACCOUNT_DELETED`, and for non-admin roles `ACCOUNT_SUSPENDED` | M1400:70-85 |
| `require_active_user()` | Raises `AUTH_REQUIRED`, `ACCOUNT_DELETED`, `ACCOUNT_SUSPENDED`. Used by `get_counterpart_contact`, `schedule_visit`, `submit_report` | M1700:6-16 |
| Deliberately ungated | `cancel_reservation`, `block_user`, `unblock_user`, `mark_thread_read`, `mark_notifications_read`, `delete_my_account` only check `auth.uid()`. They are protective or harmless, so suspended users keep them | M1300:66-73, known-issues #10 |
| Explicit EXECUTE (post-1700) | A loop restates every non-extension function: revoke PUBLIC/anon, re-grant `authenticated`/`service_role` where they had it, grant anon only to the whitelist. `has_role` is not client-callable at all. **New migrations must revoke PUBLIC and grant explicitly** | M1700:304-331 |
| Internal functions | `notify*`, dispatchers, jobs, trigger functions, `tenant_unlocked_for_broker`, `visitor_summary` … are revoked from `public, anon, authenticated` | M0900:6-21, M1200:345-347, M1300:451, M1400:299, M1700:329 |

### 3.3 Client-writable surface (exceptions)

| Table | Allowed | Guard |
|---|---|---|
| `profiles` | UPDATE `(avatar_url)` only | Column grant (M1700:294-295). Names and DOB go through `complete_signup` / `update_legal_name` |
| `notification_prefs` | UPDATE `(messages_whatsapp, updates_whatsapp, updates_email)` | Column grant. `account_email` is pinned by `CHECK (account_email)` (M0100:158,308-309) |
| `favourites` | Own rows. INSERT requires `can_see_listing` | M0300:317-320 |
| `listing_media` | INSERT/UPDATE/DELETE while `is_draft_creator(listing_id)` | M0300:310-315 |
| `rooms` | DELETE while `is_draft_creator` | M0300:305-308 |
| `messages` | INSERT where `sender_id = auth.uid()` and participant; the BEFORE trigger enforces the rest | M0600:107, M1500:182-207 |

### 3.4 Lifecycle gates

| State | Effect |
|---|---|
| Suspended (`profiles.suspended_at`) | `require_role` (non-admin) and `require_active_user` refuse. The message trigger refuses sends. `admin_suspend_user` re-dispatches the user's live agent and creator offers (M1700:209-233) |
| Agent-suspended (`broker_profiles.suspended`) | Skipped by dispatch, refused by `accept_lead` (`BROKER_SUSPENDED`), live offers re-dispatched (M1700:194-207) |
| Deleted (`profiles.is_deleted`) | `require_role` refuses. The profile is anonymised, the auth user is banned for 100 years, and sessions and refresh tokens are deleted. The contact-sync trigger skips deleted rows (M1500:59-144) |

---

## 4. Domain decomposition

```mermaid
flowchart LR
  ID[Identity & roles] --> OI[Owner intake &<br/>creator dispatch]
  OI -->|creator_submit| LS[Listings & search]
  LS -->|With-Broker publish| LE[Reservations &<br/>lead engine]
  LS -->|reserve_visit| LE
  LE -->|accept_lead debit| WA[Wallet]
  LE -->|DRAFT event + thread| CA[Calendar & unlock]
  LE -->|thread| MM[Messaging & moderation]
  CA -->|thread_unlocked| MM
  MM -->|block / suspend → re-dispatch| LE
  OI & LS & LE & WA & CA & MM -->|notify| NO[Notifications]
  AL[Account lifecycle] -->|cancel / re-dispatch / anonymise| OI & LE & CA & MM
  NO -->|cron + Edge Fn| EXT[(e-mail · WhatsApp)]
```

| Domain | Tables owned | Client RPCs | Internal / jobs |
|---|---|---|---|
| **Identity & roles** | `profiles`, `user_roles`, `app_config`, view `profile_cards` | `complete_signup`, `choose_listing_role`, `set_active_mode`, `update_legal_name`, `my_auth_methods`, `admin_grant_role`, `admin_update_config`, `admin_search_users` | `handle_new_user`, `handle_user_contact_update`, `require_role`, `require_active_user`, `cfg`, `has_role` |
| **Listings & search** | `listings`, `rooms`, `listing_media`, `favourites`, view `listing_cards` | `get_listing_agent`, `my_favourites`, `owner_set_listing_status`, `admin_set_listing_inactive` (moderation). Search = PostgREST filters on `listing_cards` | `can_see_listing`, `is_draft_creator`, `close_listing_pipeline` |
| **Owner intake & creator dispatch** | `owner_requests`, `creator_profiles`, `creator_assignments` | `submit_owner_request`, `cancel_owner_request`, `my_owner_requests`, `my_creator_requests`, `creator_respond`, `creator_set_availability`, `creator_save_listing`, `creator_set_address`, `creator_upsert_room`, `creator_reorder_media`, `creator_tag_media`, `creator_mark_verified`, `record_onsite_payment`, `creator_submit`, `admin_assign_creator`, `admin_set_creator_localities`, `admin_creators`, `admin_requests` | `dispatch_creator`, `creator_active_load`, `refresh_creator_checklist`, `expire_creator_assignments` (cron), triggers `guard_cancelled_request`, `on_assignment_accepted`, `on_media_change` |
| **Reservations & lead engine** | `visit_reservations`, `leads`, `lead_attempts`, `broker_profiles` | `reserve_visit`, `cancel_reservation`, `my_reservations`, `accept_lead`, `reject_lead`, `broker_lead_inbox`, `my_broker_metrics`, `set_broker_localities`, `admin_assign_lead`, `admin_set_broker_suspended`, `admin_broker_overview`, `admin_leads` | `create_lead`, `dispatch_next_attempt`, `broker_metrics`, `refresh_broker_metrics`, `expire_and_advance` (cron), `validate_visit_slot` |
| **Wallet** | `wallets`, `wallet_transactions`, `wallet_topup_requests` | `broker_request_topup`, `broker_cancel_topup`, `my_wallet_ledger`, `admin_decide_topup`, `admin_credit_wallet`, `admin_correct_wallet`, `admin_topup_requests` | DEBIT only inside `accept_lead` |
| **Calendar & unlock** | `calendar_events` | `schedule_visit`, `get_counterpart_contact`, `my_calendar` | `unlock_event`, `process_calendar` (cron), `set_unlock_at` trigger, `event_unlocked`, `tenant_unlocked_for_broker` |
| **Messaging & moderation** | `threads`, `messages`, `blocks`, `reports` | `my_threads`, `mark_thread_read`, `block_user`, `unblock_user`, `my_blocked_users`, `submit_report`, `admin_reports`, `admin_set_report_status`, `admin_suspend_user` | `messages_before_insert` (mask + rules), `messages_after_insert` (`NEW_MESSAGE`), `mask_contact`, `thread_unlocked` |
| **Notifications** | `notifications`, `notification_prefs` | `mark_notifications_read`, `my_notification_summary` | `notify`, `notify_admins`, `claim_notifications_for_email`, `release_notification_claim` (service), cron `dwello-send-notifications`, Edge Function |
| **Account lifecycle** | (cross-cutting) | `delete_my_account` | bans `auth.users`, deletes `auth.sessions` and `auth.refresh_tokens` |

---

## 5. ER overview

```mermaid
erDiagram
  AUTH_USERS ||--|| profiles : id
  AUTH_USERS ||--o{ user_roles : has
  AUTH_USERS ||--|| notification_prefs : has
  AUTH_USERS ||--o{ notifications : receives
  AUTH_USERS ||--o| creator_profiles : creator
  AUTH_USERS ||--o| broker_profiles : agent
  AUTH_USERS ||--o| wallets : agent
  owner_requests ||--o{ creator_assignments : "sequential offers"
  owner_requests |o--o| creator_assignments : current_assignment_id
  owner_requests ||--o| listings : "request_id UNIQUE"
  listings ||--o{ rooms : "SHARED"
  listings ||--o{ listing_media : has
  listings ||--o{ favourites : ""
  listings ||--o{ visit_reservations : ""
  visit_reservations |o--o| leads : "TENANT_LEAD"
  listings ||--o{ leads : ""
  leads ||--o{ lead_attempts : "one PENDING max"
  leads |o--o| lead_attempts : current_attempt_id
  wallets ||--o{ wallet_transactions : broker_id
  leads |o--o{ wallet_transactions : "≤1 DEBIT"
  wallet_topup_requests |o--o| wallet_transactions : transaction_id
  leads |o--o{ calendar_events : ""
  visit_reservations |o--o{ calendar_events : ""
  listings ||--o{ threads : ""
  threads ||--o{ messages : ""
  threads |o--o{ reports : ""
  AUTH_USERS ||--o{ blocks : "blocker / blocked"
```

---

## 6. State machines at a glance

Full diagrams with guards are in [backend-lld §12](backend-lld.md#12-state-machines).

| Entity | States | Driven by |
|---|---|---|
| `owner_requests.status` | SUBMITTED → DISPATCHING ⇄ UNASSIGNED → CREATOR_ASSIGNED → ONSITE_DONE → PUBLISHED; → CANCELLED | `dispatch_creator`, `creator_respond`, `creator_submit`, `cancel_owner_request`, cron |
| `creator_assignments.decision` | PENDING → ACCEPTED / REJECTED / EXPIRED (ACCEPTED → REJECTED on creator deletion) | `creator_respond`, cron, cancel, suspension, deletion |
| `listings.status` | DRAFT → PUBLISHED ⇄ RENTED / INACTIVE; admin takedown sets `taken_down_at`, which locks out the owner | `creator_submit`, `owner_set_listing_status`, `admin_set_listing_inactive` |
| `visit_reservations.status` | REQUESTED → FINDING_AGENT → AGENT_ASSIGNED → SCHEDULED → UNLOCKED → HANDED_OFF_OFFLINE; UNASSIGNED; CANCELLED | `reserve_visit`, dispatch, `accept_lead`, `schedule_visit`, `unlock_event`, `process_calendar` |
| `leads.status` | DISPATCHING → ACCEPTED / UNASSIGNED / CANCELLED | `create_lead`, `dispatch_next_attempt`, `accept_lead`, cancels |
| `lead_attempts.decision` | PENDING → ACCEPTED / REJECTED / EXPIRED | `accept_lead`, `reject_lead`, `expire_and_advance`, block/suspend/delete |
| `calendar_events.status` | DRAFT → SCHEDULED → UNLOCKED → HANDED_OFF_OFFLINE; → CANCELLED | `schedule_visit`, `unlock_event`, `process_calendar` |
| `wallet_topup_requests.status` | PENDING → APPROVED / REJECTED / CANCELLED | `admin_decide_topup`, `broker_cancel_topup` |
| `reports.status` | OPEN → REVIEWED / ACTIONED | `admin_set_report_status`, admin actions with `p_report` |

---

## 7. Background processing

| Job (pg_cron name) | Schedule | Calls | Idempotency |
|---|---|---|---|
| `dwello-expire-and-advance` | `* * * * *` | `expire_and_advance()` | `FOR UPDATE SKIP LOCKED` plus a `decision = 'PENDING'` re-check. `dispatch_next_attempt` locks the lead and no-ops while a PENDING attempt exists; the partial unique index `lead_attempts_one_pending_per_lead` backs this up (M1000:7, M0400:366-385) |
| `dwello-expire-creator-offers` | `* * * * *` | `expire_creator_assignments()` | SKIP LOCKED plus a status guard. It re-dispatches only when the expired row is still `current_assignment_id` and the request is DISPATCHING (M1000:8, M0200:245-265) |
| `dwello-process-calendar` | `* * * * *` | `process_calendar()` | Unlock pass: SKIP LOCKED, `unlocked_4hr_flag` guard. Handoff pass: a single `UPDATE … WHERE status = 'UNLOCKED'`. **Access never depends on this job** (M1000:9-11, M0500:61-82) |
| `dwello-send-notifications` | `* * * * *` | `net.http_post(<vault url>/send-notifications, Bearer <vault key>)` | `WHERE s.url IS NOT NULL AND s.key IS NOT NULL`, so it's a no-op until Vault is set up. Rows are claimed atomically by `UPDATE … RETURNING` with SKIP LOCKED (M1600:15-23, M1700:270-284) |

```mermaid
flowchart LR
  T[Domain RPC / trigger] -->|notify()| N[(notifications)]
  N -->|Realtime INSERT| UI[Bell / toast]
  CR[pg_cron every minute] -->|Vault url + key present?| P[pg_net POST]
  P --> EF[send-notifications]
  EF -->|"claim ≤100 (emailed_at=now, send_attempts+1)"| N
  EF -->|"e-mail fails"| REL["release_notification_claim (emailed_at=null)"]
  EF --> RS[(Resend)] & WA[(WhatsApp stub)]
```

The 1000 migration originally read `app.settings.*` GUCs. Hosted Supabase doesn't let the `postgres` role set those, so 1600 re-schedules the same job name (pg_cron upserts by name) to read from Vault instead (M1600:4-13).

---

## 8. Realtime

Publication `supabase_realtime`. Change delivery is filtered by each table's SELECT policy.

| Table | Added | Consumer |
|---|---|---|
| `messages` (`replica identity full` for read-receipt UPDATEs, M1400:134) | M0900:40 | chat thread |
| `notifications` | M0900:40 | bell / toasts, owner dashboard |
| `lead_attempts`, `calendar_events` | M0900:41 | agent inbox, calendars |
| `creator_assignments` | M0900:41 | creator dashboard |
| `visit_reservations` | M0900:41 | tenant visits, calendars |
| `wallet_topup_requests`, `wallet_transactions`, `leads` | M1300:473 | wallet page, admin |

---

## 9. Storage

| Bucket | Public | Size / MIME | Policies on `storage.objects` | Source |
|---|---|---|---|---|
| `listing-media` | yes (read) | 200 MiB; jpeg, png, webp, mp4, quicktime, webm | INSERT/DELETE when `is_draft_creator(foldername[1]::uuid)`. Path `{listing_id}/{property\|area}/{uuid}.{ext}`. Uploads use TUS (6 MB chunks) | M0800:8-22 |
| `chat-attachments` | no (signed URLs) | 10 MiB; jpeg, png, webp, pdf | SELECT/INSERT when `is_thread_participant(foldername[1]::uuid)`. The message trigger also requires `attachment_path LIKE '<thread_id>/%'` | M0800:11,24-29, M1500:199 |
| `avatars` | yes (read) | 5 MiB; jpeg, png, webp | INSERT/UPDATE when `foldername[1] = auth.uid()` | M0800:12,31-35 |

No bucket has a client DELETE policy except draft listing media, so failed chat attachments and old avatars are orphaned (known-issues "Still open").

---

## 10. Migration strategy

- **Append-only, timestamped, one file per domain or phase** (0100 core … 1700 fixes). Files apply in filename order. Later files change behaviour with `create or replace`, or with `drop function` + `create function` when the signature or return type changes (e.g. M1200:64, M1300:100, M1400:137, M1500:148, M1700:269).
- **Additive DDL** in later files uses `add column if not exists` (M1200:8-11, M1400:68, M1700:236,267) and `add value if not exists` for enums (M1300:9).
- **Data backfill is allowed inside a fix migration**, e.g. stuck Without-Broker reservations (M1700:118-120).
- **Grants travel with the function.** Every migration from 1100 on revokes PUBLIC/anon and grants `authenticated` per RPC. 1700 restates everything with a catalogue loop (M1700:304-324).
- **Cron/Vault files** are kept separate so that they can be skipped. Every file whose name contains `_cron` (M1000 and `…1600_notifications_cron_vault`) is skipped by the PGlite harness (`scripts/pglite-supabase.mjs:43`), and the tests call the job functions directly.
- **Types**: `npm run gen:types` boots the migrations in PGlite and introspects them offline (`scripts/gen-types.mjs`).

---

## 11. Environments, configuration and secrets

| Item | Local | Hosted |
|---|---|---|
| Stack | `supabase start` (CLI). `[db.seed]` applies `seed.sql` on start/reset (`config.toml:67-69`) | Supabase project |
| Frontend env | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (`.env.example`) | same, publishable key |
| Runtime business config | `app_config` single row (`id boolean PK CHECK (id)`): windows, token costs, ranking weights, `prefer_listing_broker`, `demo_mode`. Changed only by `admin_update_config`. Seed sets `demo_mode = true` and a 15-min window (`seed.sql:88,448`) | `demo_mode` must be false (it unlocks 1–20 min windows and the persona switcher) |
| Vault | `dwello_functions_url = http://kong:8000/functions/v1` | `https://<ref>.supabase.co/functions/v1` (M1600:9-11) |
| Edge secrets | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY` (absent means dry-run), `MAIL_FROM`, `WHATSAPP_API_URL`/`TOKEN` (absent means stub) (EF:13-14) | `supabase secrets set` |
| Auth providers | `GOOGLE_CLIENT_ID/SECRET`, `APPLE_*`, `SUPABASE_AUTH_SMS_TWILIO_AUTH_TOKEN` via `env()` in `config.toml:45-62` | set them and flip `enabled` |
| Redirects | `site_url` and `additional_redirect_urls` for `localhost:5173` / `127.0.0.1:5173` (`config.toml:8-10`) | production origin |

---

## 12. Testing strategy

| Layer | Tool | What it proves |
|---|---|---|
| Schema + rules under RLS | `npm run test:db` → `scripts/test-db.mjs` on **PGlite** (in-process Postgres + pgcrypto) with Supabase stubs: roles `anon/authenticated/service_role`, `auth.users/sessions/refresh_tokens/identities`, `auth.uid()` from `request.jwt.claim.sub`, `storage.buckets/objects`, `storage.foldername`, and Supabase-like default privileges (`scripts/pglite-supabase.mjs:9-36`) | All migrations and the seed apply cleanly. ~217 assertions run as real `authenticated`/`anon` users (`as()` sets the JWT sub and `set local role`, `test-db.mjs:10-19`; `expectError` matches error codes). Sections: seed shape, RLS/privacy, BR-012 unlock, lead engine, creator flow, config guard rails, Phases 3–6, favourites, "1700 fixes" (`test-db.mjs:691`). Jobs are called directly (e.g. `select expire_and_advance()` twice for idempotency, `test-db.mjs:123`) |
| Concurrency | `npm run test:concurrency` → `scripts/concurrency-test.mjs` against a real local stack through PostgREST | 25 concurrent `accept_lead` calls (20 distinct keys + 5 sharing one) plus a rival agent produce exactly one non-replayed success, one DEBIT row, a balance drop of exactly the token cost, and `NOT_FOUND` for the rival (lines 57-79). A double concurrent `reject_lead` leaves ≤ 1 PENDING attempt (lines 81-93; labelled "reject + expiry") |
| Seed as an integration test | `supabase/seed.sql` drives the live scenarios through the real RPCs as the acting user (`pg_temp.act_as`, `seed.sql:279`) | The seeded state is exactly what the app would produce |

Gaps: PGlite runs one transaction at a time, so races are only covered by the concurrency script. There are no tests for storage policies, the Edge Function, or cron scheduling itself.

---

## 13. Scalability and failure modes

| Concern | Current behaviour | Risk / mitigation path |
|---|---|---|
| Dispatch cost | `dispatch_next_attempt` calls `broker_metrics()` live for **every** eligible agent: O(agents × 90-day attempts) per dispatch. The `cached_*` columns are refreshed but never read (M0400:204-217) | Rank on `cached_score` once agent counts grow |
| Job throughput | All four jobs run once a minute in one database. The e-mail claim takes 100 rows per run (EF:63), so the ceiling is ~100 notifications/min; anything older than 1 day is never claimed (M1700:277) | Raise `p_limit`, run more often, or move to a queue |
| Cron outage | Offers don't advance, but `accept_lead` still refuses after `deadline` (`LEAD_EXPIRED`). Contact unlock still works (computed). Unlock notifications, handoffs and reservation status lag | Monitor `cron.job_run_details` |
| Fan-out failure | Resend failure: the row is released and retried, up to 5 claims within 1 day. WhatsApp failure: not retried. Missing Vault secret: the job no-ops silently | Alert on `send_attempts >= 5` |
| Row-lock contention | `accept_lead` locks attempt → lead → wallet; `reject_lead` locks attempt → lead. Same order, so no deadlock between them (M0400:295-309,353-355) | — |
| Search | `listing_cards` (`security_invoker`) has a correlated cover subquery. Indexes: `listings_search_idx(status, city, locality)` and the partial `listings_rent_idx` (M0300:49-50,284-292); `max_rows 1000` | Add full-text search / PostGIS if needed |
| Realtime | RLS is evaluated per subscriber per change. `messages` uses `replica identity full` | Fine at Phase-1 scale |
| Chat masking | Regex passes in the BEFORE INSERT trigger, ≤ 4000 chars per message | — |

---

## 14. Known risks and open decisions

| # | Item | Status |
|---|---|---|
| 1 | `listing-media` is public-read, so draft media is fetchable if someone knows the random path (known-issues #13) | Open: private bucket + signed URLs, or a non-public `drafts/` prefix |
| 2 | `submit_report` has no relationship check or rate limit (#16) | Open (policy question) |
| 3 | Admin manual lead assignment skips the locality, balance, block and prior-attempt checks (`admin_assign_lead`, M0400:388-406). `accept_lead` still guards balance, suspension and blocks | Possibly an intentional ops override |
| 4 | System rejections (block, suspension, deletion) count as REJECTED in the agent's acceptance rate. Completion uses all-time leads, while the other metrics use 90 days (M0400:143-156) | Open |
| 5 | `broker_profiles.suspended` is shared by two admin paths. Reinstating through `admin_set_broker_suspended` clears it while `profiles.suspended_at` may remain, so dispatch could then offer leads that `accept_lead` refuses | **Fixed in 1800**: reinstating clears both flags |
| 6 | `is_blocked_between(a, b)` is anon-executable with arbitrary ids (M1700:319), so anyone can learn whether two users blocked each other. This is the same class of leak that #14 fixed for `has_role` | **Fixed in 1800**: no longer client-callable (all callers are SECURITY DEFINER) |
| 7 | Owner-form slot grid, 30-day cap and BHK cap are browser-only. Owner meetings only need to be ≥ 1 h ahead (M1700:156) | Open |
| 8 | `updates_*` prefs have no effect: no template uses the `updates` category (EF:21-48) | Open |
| 9 | No token refund when a tenant cancels after acceptance. Deleted users are banned, not removed | Recorded decisions (README) |
