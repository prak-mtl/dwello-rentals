# Dwello — System High-Level Design (combined FE + BE)

| | |
|---|---|
| Scope | Dwello Phase 1 (rental management), as built on 2026-12-01 (migrations 0100–1800) |
| Companion docs | [frontend-hld](frontend-hld.md) · [backend-hld](backend-hld.md) · [system-lld](system-lld.md) · [frontend-lld](frontend-lld.md) · [backend-lld](backend-lld.md) |
| Specs | [docs/specs](../specs/README.md): product overview, architecture, data model, feature specs, known issues |

---

## 1. Problem & goals

Dwello connects **owners** with **tenants** through Dwello-run **creators**, who build listings on-site, and independent **agents**, who pay per lead. Phase 1 covers the loop from listing intake to the visit handoff:

```mermaid
flowchart LR
  O[Owner intake] --> C[Creator on-site<br/>5 tasks] --> P[Published<br/>no review gate]
  P --> T[Tenant reserves visit]
  T --> L[Lead offered to agents<br/>one at a time, ranked]
  L --> A[Agent accepts<br/>tokens debited]
  A --> S[Visit scheduled<br/>owner sees who/when]
  S --> U[T−4h contact unlock] --> H[Offline handoff]
```

| Goal | How the design meets it |
|---|---|
| Business rules can't be bypassed (BR-001…013) | Rules live in Postgres: RLS plus SECURITY DEFINER RPCs. The SPA is a thin client, and its checks are convenience only |
| Fair, fast lead routing (BR-007/008/009) | Server-side sequential dispatch with a ranking formula, deadlines, and an every-minute expiry job |
| Exactly-once money-like effects (BR-010) | `accept_lead` takes row locks, an idempotency key and a one-DEBIT-per-lead unique index |
| Privacy: no contact before T−4h, no calling (BR-006/012) | Contact is only returned by a gated RPC, chat masking happens in a DB trigger, and the client has no `tel:` links |
| Correct timers | All deadlines are computed in SQL. The client shows countdowns from a server-clock offset |
| Low ops overhead | Fully managed Supabase: no custom app server, one Edge Function, pg_cron jobs |
| Usable at 360 px through 1280 px | Responsive SPA: icon rail becomes a tab bar, drawers become sheets |

Out of scope: payment gateway, tenant payments, agreements, reviews/ratings, buy/sell.

## 2. Actors

| Actor | Channel | Primary capabilities |
|---|---|---|
| Visitor (anon) | Web | Browse/search, map, listing detail, photo tour |
| Tenant | Web | Favourites, reserve/cancel visits, chat, calendar, report/block, settings |
| Owner | Web | Intake request, My properties, mark Rented/Unavailable, calendar, chat (Without-Broker) |
| Agent (`broker`) | Web | Lead inbox (live), accept/reject, schedule visits, wallet & top-ups, metrics |
| Creator | Web (mobile-first) | Availability, offer inbox, 5-task workspace with resumable uploads, publish |
| Admin | Web | Config, queues, manual assign, top-ups, wallet adjust, reports, suspend |
| pg_cron | DB | Expire offers, process calendar, trigger notification fan-out (every minute) |
| Edge Function | Deno | E-mail (Resend) and WhatsApp (stub) fan-out |

## 3. System context

```mermaid
flowchart TB
  subgraph Clients
    B[Browser SPA<br/>React 18 · Vite]
  end
  subgraph Supabase[Supabase project]
    GW[API gateway<br/>Kong]
    AUTH[GoTrue Auth]
    REST[PostgREST]
    RT[Realtime]
    STO[Storage + TUS<br/>+ image transforms]
    DB[(Postgres<br/>RLS · RPC · triggers)]
    CRON[pg_cron + pg_net]
    VAULT[Vault]
    EF[Edge Function<br/>send-notifications]
  end
  OSM[(OSM tile servers)]
  RESEND[(Resend e-mail)]
  WA[(WhatsApp provider<br/>stub)]
  OAUTH[(Google / Apple<br/>disabled until configured)]
  SMS[(SMS provider<br/>not configured)]

  B -- HTTPS JWT --> GW
  GW --> AUTH & REST & STO & RT
  REST --> DB
  RT -- logical replication --> DB
  STO --> DB
  B -- tiles --> OSM
  AUTH -.-> OAUTH & SMS
  CRON --> DB
  CRON -- net.http_post --> EF
  VAULT -.secrets.-> CRON
  EF -- service role RPC --> REST
  EF --> RESEND & WA
```

## 4. Architecture style & key decisions

| # | Decision | Rationale | Consequence |
|---|---|---|---|
| D1 | **Backend-as-a-service (Supabase), no custom API server** | Postgres functions can hold every rule transactionally, which avoids a second source of truth | Business logic is plpgsql, and testing is SQL-level (PGlite harness) |
| D2 | **All state transitions are SECURITY DEFINER RPCs**; clients have no write grant on status columns | One enforcement point per transition, with role check plus state check plus locks | The UI calls `rpc('<verb>')`, and table writes are limited to a few self-owned rows |
| D3 | **RLS on every table**, with PII exposed only via narrow views/RPCs (`profile_cards`, `get_counterpart_contact`) | Least privilege for reads; privacy rules enforced on the server | Some screens use RPCs instead of joins |
| D4 | **Server time everywhere** (`server_now()` offset on the client) | Client clocks are untrusted (BR-008/012) | Countdowns can drift by at most one RTT, and the server re-checks every deadline |
| D5 | **Polling-free UX via Realtime** (`postgres_changes` → query invalidation) | Live lead inbox, chat, calendar, bell | Realtime delivers through RLS. Each event triggers a refetch instead of patching the cache |
| D6 | **Cron for time-based transitions; access never depends on cron** | Expiry/unlock must be correct even if the job is late | `get_counterpart_contact` checks `now() >= unlock_at` itself, and `accept_lead` re-checks the deadline |
| D7 | **Feature-folder SPA** with TanStack Query as the only server-state store | Matches the domain split; cache invalidation by key prefix | No global client store beyond Auth/Shell contexts and the URL |
| D8 | **URL as state for search** | Shareable, refresh-safe and back/forward-safe | `parseFilters`/`filtersToParams` are the contract |
| D9 | **Resumable uploads (TUS, 6 MB chunks) + local drafts** | Creators work on flaky mobile networks | Upload state machine on the client; the checklist is recomputed on the server from real rows |
| D10 | **Notifications as rows** (`notifications` table), with fan-out outside the transaction | In-app is immediate (Realtime). E-mail/WhatsApp go through a claimable queue (exactly-once claim, retry on failure) | E-mail can arrive up to ~1 min after the event |
| D11 | **Explicit EXECUTE grants** (1700) | The Postgres PUBLIC default had exposed RPCs to anon | Every new function must revoke PUBLIC/anon and grant to authenticated |

## 5. Logical architecture (layers)

```mermaid
flowchart TB
  subgraph FE[Frontend SPA]
    direction TB
    R[Router + guards] --> SH[AppShell / SettingsShell]
    SH --> F[Feature modules<br/>auth · search · listings · favourites · reservations · owner · creator<br/>leads · wallet · calendar · messaging · moderation · notifications · settings · admin]
    F --> Q[TanStack Query cache + Realtime invalidation]
    Q --> C[supabase-js typed client · unwrap/AppError]
  end
  subgraph BE[Backend - Postgres]
    direction TB
    API[PostgREST surface:<br/>views · RPCs · self-owned tables]
    SEC[Guards: require_role · require_active_user · RLS · column grants]
    DOM[Domain RPCs per bounded context]
    TRG[Triggers: masking · unlock_at · checklist · request guards · NEW_MESSAGE]
    JOB[Jobs: expire_and_advance · expire_creator_assignments · process_calendar]
    OUT[Outbox: notifications → claim/release → Edge Function]
    API --> SEC --> DOM --> TRG
    JOB --> DOM
    DOM --> OUT
  end
  C -->|REST / RPC / Storage / WS| API
```

## 6. Bounded contexts (FE module ↔ BE domain)

| Context | FE modules | BE tables | Key RPCs / jobs |
|---|---|---|---|
| Identity & roles | `auth`, `components/layout` | `profiles`, `user_roles`, `app_config` | `complete_signup`, `choose_listing_role`, `set_active_mode`, `require_role` |
| Catalogue & search | `search`, `listings`, `favourites`, `components/map` | `listings`, `rooms`, `listing_media`, `favourites`; view `listing_cards` | `can_see_listing`, `my_favourites`, `get_listing_agent` |
| Supply (owner → creator → publish) | `owner`, `creator`, `admin/AdminRequests` | `owner_requests`, `creator_profiles`, `creator_assignments` | `submit_owner_request`, `dispatch_creator`, `creator_respond`, `creator_*`, `creator_submit`, `expire_creator_assignments` |
| Demand & lead engine | `reservations`, `leads`, `admin/AdminLeads` | `visit_reservations`, `leads`, `lead_attempts`, `broker_profiles` | `reserve_visit`, `create_lead`, `dispatch_next_attempt`, `accept_lead`, `reject_lead`, `expire_and_advance` |
| Wallet | `wallet` | `wallets`, `wallet_transactions`, `wallet_topup_requests` | `accept_lead` (only debit), `broker_request_topup`, `admin_decide_topup`, `admin_correct_wallet` |
| Calendar & unlock | `calendar` | `calendar_events` | `schedule_visit`, `my_calendar`, `get_counterpart_contact`, `process_calendar` |
| Messaging & moderation | `messaging`, `moderation` | `threads`, `messages`, `blocks`, `reports` | `messages_before_insert` (masking), `my_threads`, `block_user`, `submit_report`, `admin_suspend_user` |
| Notifications | `notifications` | `notifications`, `notification_prefs` | `notify`, `my_notification_summary`, `claim_notifications_for_email`, Edge Function |
| Account lifecycle | `settings` | `profiles` (+ `auth.users`) | `update_legal_name`, `delete_my_account` |

## 7. Core end-to-end flows (summary)

Full sequence diagrams are in [system-lld §2](system-lld.md#2-end-to-end-sequences).

| Flow | Trigger | Server path | Client feedback |
|---|---|---|---|
| Publish | Creator taps "Submit & publish" | `creator_submit` → checklist gate → `PUBLISHED` → (With-Broker) `create_lead(HOUSE_OWNER_LEAD)` | Owner bell `LISTING_PUBLISHED`; listing appears in search |
| Reserve (With-Broker) | Tenant confirms a slot | `reserve_visit` → `create_lead(TENANT_LEAD)` → `dispatch_next_attempt` | "Finding your agent…"; agent inbox lights up live |
| Accept | Agent taps Accept | `accept_lead(attempt, key)`: locks, debit, thread, DRAFT event | Tenant `AGENT_ASSIGNED`; chat opens |
| Expire | Every minute | `expire_and_advance` → next agent or `UNASSIGNED` | Card greys at 0 (server deadline) |
| Schedule | Agent confirms time | `schedule_visit` → SCHEDULED, `unlock_at` = t − 4h | Owner sees agent + tenant first name |
| Unlock / handoff | Time passes | RPC gate (`now() >= unlock_at`); `process_calendar` notifies, then `HANDED_OFF_OFFLINE` | `ContactUnlockCard` shows name + phone with Copy |
| Chat | Send message | Insert → trigger checks blocks/listing/suspension and masks before unlock | Realtime INSERT; "Seen" via UPDATE |

## 8. Deployment view

```mermaid
flowchart LR
  dev[Developer machine] -->|git push main| gha[GitHub Actions<br/>deploy-pages.yml]
  gha -->|npm run build, BASE_PATH=/dwello-rentals/| host[GitHub Pages<br/>prak-mtl.github.io/dwello-rentals<br/>404.html = SPA fallback]
  dev -->|supabase db push / migration up| proj[Supabase project]
  dev -->|supabase functions deploy| proj
  dev -->|supabase secrets set| proj
  user[Users] --> host
  user --> proj
```

| Environment | Frontend | Backend |
|---|---|---|
| Local | `vite` dev server on :5173 | `supabase start` (Docker/Colima): API :54321, DB :54322, Studio :54323, Mailpit :54324. Seed applied on start/reset |
| Hosted backend notes | Studio is the hosted project's dashboard; Mailpit has no hosted equivalent (auth mail goes through Supabase's built-in SMTP or a custom SMTP, notification mail through Resend) |
| Hosted | GitHub Pages at `https://prak-mtl.github.io/dwello-rentals/`, built by `.github/workflows/deploy-pages.yml` on every push to `main`. `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` come from repo **variables**; `BASE_PATH` sets Vite's `base` and the router `basename` | Supabase project: migrations, Edge Function, secrets (`RESEND_API_KEY`, `MAIL_FROM`, `WHATSAPP_*`), Vault secrets for the cron fan-out, auth providers & e-mail templates |

The only CI is the Pages deploy (build only, no tests). Quality gates are `npm run typecheck`, `npm run test:db` (255 assertions, PGlite) and `npm run test:concurrency` (real stack).

## 9. Cross-cutting concerns

| Concern | Frontend | Backend |
|---|---|---|
| AuthN | supabase-js session (persisted, auto-refresh); auth modal resumes the pending action | GoTrue JWT; `auth.uid()` in every RPC; banned users can't sign in |
| AuthZ | `RequireAuth` / `RequireRole` (UI only) | `require_role`, `require_active_user`, RLS, column grants, explicit EXECUTE |
| Privacy | Never renders `tel:`; contact shown only from the gated RPC | `profile_cards`, tenant masking for agents, chat masking trigger, contact gate checks unlock + blocks |
| Consistency | Mutations invalidate by key prefix; Realtime invalidates | Single-transaction RPCs, `FOR UPDATE`, `SKIP LOCKED`, partial unique indexes, idempotency keys |
| Time | `useServerNow` / `useCountdown`; IST formatting | `now()` only; slot validation in IST |
| Errors | `AppError` → `friendlyError` copy; default mutation toast | `raise exception 'CODE[:detail]'` |
| Performance | Route-level code splitting, image size variants, lazy images, fixed aspect ratios, infinite scroll (12/page) | Indexed search, keyset ordering `published_at, id`, image transformations at the edge |
| Observability | Console only | Edge Function logs; DB logs; no metrics/alerting yet |
| Accessibility | Focus rings, aria labels, 44 px targets, text on status pills | — |

## 10. Quality attributes & failure modes

| Scenario | Behaviour |
|---|---|
| Cron job late or down | Leads/offers stay PENDING past their deadline but can't be accepted (re-check). Contacts still unlock on time. Handoff and e-mails are delayed |
| Two agents or a double-click accept | Exactly one success. Replays with the same key return the original result |
| Network drop during creator upload | TUS resumes from the last chunk, auto-retries when back online, and the draft is restored from the device |
| Realtime disconnect | UI falls back to TanStack Query refetch (focus, staleTime 30 s); state stays correct, only less live |
| E-mail provider failure | Row is released and retried (≤ 5 tries within a day); in-app notification is unaffected |
| User suspended / deleted mid-session | Role-gated and active-user-gated RPCs refuse. A deleted profile signs out on the next profile load |

## 11. Risks & open decisions

From [known-issues](../specs/known-issues.md): the public `listing-media` bucket exposes draft media by path; `submit_report` has no rate limit; CI only builds and deploys (no tests), and there is no monitoring or alerting; OSM public tiles aren't for production traffic; WhatsApp is a stub; there's no SMS provider; OAuth is disabled. Several metric and validation semantics need a product decision.
