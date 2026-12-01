# `supabase/`: backend guide

Everything Dwello's backend does lives in this folder: schema, business rules, background jobs, storage rules, and one Edge Function. There is no other API server. The browser talks to Supabase directly, and **Postgres enforces every rule** through RLS and SECURITY DEFINER functions.

**How to read this folder**

| You want… | Read |
|---|---|
| A map of the folder, the conventions, and how to change things safely | this file |
| An exact list of every table, column, policy, grant, function, trigger, job, bucket and Realtime table, and the migration that defines each | [CATALOG.md](CATALOG.md) (generated, always current) |
| Why it works this way, flows, state machines | [docs/design/backend-hld.md](../docs/design/backend-hld.md), [backend-lld.md](../docs/design/backend-lld.md) |
| Behaviour per feature, and business rules BR-001…013 | [docs/specs/features/](../docs/specs/README.md), [data-model.md](../docs/specs/data-model.md) |
| What's broken or undecided | [docs/specs/known-issues.md](../docs/specs/known-issues.md) |

---

## 1. Layout

```
supabase/
├── README.md               this guide (hand-written: update it when conventions or layout change)
├── CATALOG.md              generated reference: `npm run docs:supabase`, never edit by hand
├── config.toml             local stack config: API, auth (OTP, providers, e-mail templates), storage, seed
├── migrations/             the schema and all business logic, applied in filename order (see §3)
├── seed.sql                demo data, created by calling the real RPCs as each persona
├── templates/otp.html      e-mail template printing the 6-digit {{ .Token }} (sign-in, sign-up, e-mail change)
├── functions/
│   └── send-notifications/ Deno Edge Function: e-mail (Resend) and WhatsApp (stub) fan-out
├── snippets/               (empty) Studio SQL snippets
├── .branches/ .temp/       CLI state, git-ignored
```

Related scripts outside this folder: `scripts/pglite-supabase.mjs` (in-process Postgres with Supabase stubs), `scripts/test-db.mjs` (DB test suite), `scripts/concurrency-test.mjs` (real-stack race test), `scripts/gen-types.mjs` (TS types), `scripts/gen-supabase-catalog.mjs` (CATALOG.md).

## 2. Local workflow

| Command | What it does |
|---|---|
| `supabase start` | Starts the local stack in Docker. A fresh stack applies every migration and then `seed.sql`. API :54321, DB :54322, Studio :54323, Mailpit :54324 |
| `supabase migration up` | Applies new migrations and keeps your data (use this after adding a migration) |
| `supabase db reset` | Wipes the data, then re-applies every migration and the seed |
| `supabase status -o env` | Prints the URLs and keys (`ANON_KEY`, `SERVICE_ROLE_KEY`) |
| `npm run test:db` | Applies every migration and the seed in PGlite (no Docker), then runs about 255 assertions as real roles under RLS |
| `npm run test:concurrency` | Race tests against the running stack (`SUPABASE_URL`, `SUPABASE_ANON_KEY`) |
| `npm run gen:types` | Regenerates `src/lib/database.types.ts` from the migrations (offline) |
| `npm run docs:supabase` / `docs:supabase:check` | Regenerates CATALOG.md / fails if it is stale |
| `npm run check` | typecheck + test:db + catalog check: run it before every commit that touches `supabase/` |

### Hosted project (production)

Step-by-step for logging in, granting admin and adding data: [`docs/hosted-guide.md`](../docs/hosted-guide.md).

Project `dwello` (ref `jyqzhjqchxgdwnaqtrre`, region `ap-south-1`), linked via `supabase link`. The DB password is `SUPABASE_DB_PASSWORD` in `.env.local` (gitignored). Studio is the project dashboard; there is no Mailpit.

| Change | Command |
|---|---|
| New migration | `supabase db push --remote --yes` (never pushes `seed.sql`; the seed was loaded once by hand as a public demo, see `docs/hosted-guide.md` §4) |
| Edge Function | `supabase functions deploy send-notifications --yes` |
| Function secrets | `supabase secrets set RESEND_API_KEY=… MAIL_FROM='Dwello <no-reply@your-domain>'` (dry-run while unset) |
| Auth / storage config | `supabase config push --yes`. `[remotes.production]` in `config.toml` overrides `site_url` / redirect URLs for the hosted project. **Free tier:** custom email templates are rejected until a custom SMTP is configured (Auth → SMTP), so push from a copy of `config.toml` without the `[auth.email.template.*]` blocks and with `storage.file_size_limit = "50MiB"` (the free-tier cap); see known-issues |
| Cron fan-out | Vault secrets `dwello_functions_url` (`https://jyqzhjqchxgdwnaqtrre.supabase.co/functions/v1`) and `dwello_service_role_key` are set. The key must equal the function's `SUPABASE_SERVICE_ROLE_KEY`, which on this project is the **`sb_secret_…` key** (`supabase projects api-keys --reveal`), not the legacy JWT: the legacy JWT gets 403. Check with `select status_code, count(*) from net._http_response group by 1` |
| First admin | Sign up in the app, then in the SQL editor: `insert into public.user_roles(user_id, role) select id, 'admin' from auth.users where email = '<email>';` |
| Frontend | Push to `main`. `.github/workflows/deploy-pages.yml` builds with repo variables `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` (publishable key) |

## 3. Migrations

There is one file per domain or phase. **Later files redefine functions from earlier ones**, so the live definition of a function is the *last* migration listed under "Defined in" in [CATALOG.md](CATALOG.md#functions).

| # | File | Domain |
|---|---|---|
| 0100 | `core` | enums, `profiles`, `user_roles`, `app_config`, `notifications`, role helpers (`require_role`), sign-up, auth triggers |
| 0200 | `owner_creator` | owner intake (BR-001/002), creator dispatch (BR-003) |
| 0300 | `listings` | listings, rooms, media, favourites, checklist + publish (BR-004/005), owner status |
| 0400 | `leads_wallet` | agents, wallets, reservations, lead engine (BR-007…010) |
| 0500 | `calendar` | calendar events, 4-hour unlock, handoff (BR-011…013) |
| 0600 | `messaging` | threads, messages, masking trigger |
| 0700 | `moderation_settings` | blocks, reports, first account deletion |
| 0800 | `storage` | buckets + `storage.objects` policies |
| 0900 | `hardening` | EXECUTE revokes, Realtime publication, e-mail claim |
| 1000 | `cron` | pg_cron jobs (skipped by PGlite) |
| 1100 | `favourite_cards` | `my_favourites()` |
| 1200 | `creator_field_app` | Phase 3: creator app, stricter checklist, admin creator tools |
| 1300 | `reservations_leads_wallet` | Phase 4: slots, Without-Broker, tenant masking, top-ups, admin leads |
| 1400 | `calendar_chat_moderation` | Phase 5: contact gate, chat attachments/masking, suspension, reports |
| 1500 | `settings_notifications` | Phase 6: legal name, deletion (ban + sessions), bell summary |
| 1600 | `notifications_cron_vault` | e-mail job reads its URL and key from Vault |
| 1700 | `fixes` | fixes from known-issues (guards, privacy, retries, explicit grants) |
| 1800 | `followups` | follow-ups to 1700 (block-check privacy, cancel trigger, suspension flags) |

**Rules**

1. **Never edit a migration that has been applied anywhere**, including your local stack. Add a new file named `YYYYMMDDHHMMSS_<topic>.sql` with a timestamp later than the last one.
2. To change a function, `create or replace` it with the **full body copied from its latest definition** (find it via CATALOG "Defined in"), then edit. If the signature changes (argument types or count, or return type), `drop function if exists public.f(<old args>);` first, then grant again.
3. Start each file with a header block (`-- ===`, `-- Dwello · NNNN <topic>`, a line on what changes and why). CATALOG shows the header in its migrations table.
4. Keep migrations re-runnable where it's cheap (`if not exists`, `create or replace`), and backfill data the change depends on in the same file (see 1700's REQUESTED → UNLOCKED backfill).
5. Anything needing pg_cron/pg_net goes in a file whose name contains `_cron`. PGlite skips those files, so the jobs' functions must be callable directly for tests.

## 4. Security model (the five rules)

1. **RLS on every table.** SELECT policies scope rows to owner, participant or admin. Helper predicates (`is_admin`, `can_see_listing`, `is_thread_participant`, `is_request_creator`, …) are SECURITY DEFINER SQL functions.
2. **No client writes to status.** `revoke insert, update, delete … from anon, authenticated` on every status-bearing table. Direct client writes are limited to: `favourites` (own rows), `messages` (insert, via the trigger), `listing_media` (draft creator), `rooms` (delete, draft creator), `notification_prefs` (three toggle columns), `profiles.avatar_url`.
3. **Every state transition is one SECURITY DEFINER RPC** that checks the caller (`require_role(role)` or `require_active_user()`), locks the row (`FOR UPDATE`), validates the current state, writes, and calls `notify(...)`. It raises `CODE` or `CODE:detail` on failure.
4. **EXECUTE is granted explicitly.** Postgres gives `PUBLIC` EXECUTE on every new function, and Supabase additionally grants `anon`. Every new function must revoke both and grant to the roles that need it. Internal helpers, jobs and trigger functions get no client grant at all. Anon keeps only browse/RLS helpers (see CATALOG EXECUTE column).
5. **PII never leaves without a gate.** `profiles` is self/admin-only. Counterparts are shown via `profile_cards` / `my_*` RPCs (first name + last initial, tenant hidden from agents until unlock). Phone and e-mail come only from `get_counterpart_contact` after `unlock_at`, and only if neither side has blocked the other. Chat bodies are masked by the `messages_before_insert` trigger before unlock.

## 5. Writing a function: template

```sql
-- One or two lines saying what this does and which rule it enforces (BR-0xx).
-- This comment becomes the function's description in CATALOG.md.
create or replace function public.owner_do_thing(p_listing uuid, p_value text)
returns public.listings language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('owner');      -- or require_active_user()
        l public.listings;
begin
  select * into l from public.listings where id = p_listing for update;   -- lock what you change
  if l.id is null or l.owner_id <> v then raise exception 'NOT_FOUND'; end if;
  if l.status <> 'PUBLISHED' then raise exception 'INVALID_STATE:%', l.status; end if;
  update public.listings set ... where id = l.id returning * into l;
  perform public.notify(l.owner_id, 'SOME_TYPE', jsonb_build_object('listing_id', l.id));
  return l;
end $$;
revoke execute on function public.owner_do_thing(uuid, text) from public, anon;
grant execute on function public.owner_do_thing(uuid, text) to authenticated;
```

Conventions:
- **Names:** `my_*` returns the caller's own data; `admin_*` requires admin; `creator_*` / `owner_*` / `broker_*` are persona verbs; `is_*` / `can_*` are boolean predicates; `*_before_insert` / `on_*` are trigger functions.
- **Errors:** uppercase snake_case codes with an optional `:detail` suffix. Each new code needs copy in `ERRORS` in `src/lib/supabase.ts`.
- **Time:** use `now()` only. Deadlines are stored as columns computed in SQL. The client only displays server time.
- **Idempotency:** jobs guard on status and use `FOR UPDATE SKIP LOCKED`. Money-like effects get an idempotency key plus a unique index (see `accept_lead`).
- **Business-rule traceability:** reference `BR-0xx` / `conflict #n` in a comment at the line that enforces it.

## 6. Background work

| Mechanism | Where | Notes |
|---|---|---|
| pg_cron, every minute | `1000_cron`, `1600_notifications_cron_vault` | `expire_and_advance`, `expire_creator_assignments`, `process_calendar`, and the e-mail fan-out HTTP call. Correctness never depends on the jobs running on time: RPCs re-check deadlines and `unlock_at` themselves |
| Vault secrets | created by hand per environment | `dwello_functions_url`, `dwello_service_role_key`. Without them the fan-out job is a no-op. On Supabase `postgres` can't set `app.settings.*` GUCs, which is why the job reads from Vault |
| Edge Function `send-notifications` | `functions/send-notifications/index.ts` | claims rows (`claim_notifications_for_email`), sends via a template per type and the user's `notification_prefs`, and calls `release_notification_claim` on e-mail failure (≤ 5 tries within a day). Env: `RESEND_API_KEY`, `MAIL_FROM`, `WHATSAPP_API_URL/TOKEN`; dry-run logs when they're absent |
| Realtime | publication `supabase_realtime` (0900, 1300) | the client listens to `postgres_changes` and refetches. RLS filters what each user receives |

## 7. Seed (`seed.sql`)

The seed creates demo personas (password `dwello-demo`; fixed UUIDs `…a1` admin, `b*` owners, `c*` creators, `d*` agents, `e*` tenants), 24 listings across 6 localities, and live scenarios in every status. Most scenarios are produced **by calling the real RPCs as each persona** (`pg_temp.act_as`), so the seed doubles as a smoke test of the business logic: if a migration breaks a flow, `supabase db reset` or `npm run test:db` fails at seed time. Keep it that way: add new scenarios through RPCs, not raw inserts, unless you're setting up history.

## 8. When you change X, update Y

| Change | Also update |
|---|---|
| Any table, column, function, policy, grant, trigger, bucket, cron job or Edge Function | `npm run gen:types` (if the client uses it) and `npm run docs:supabase`; commit both generated files |
| New or changed RPC behaviour | tests in `scripts/test-db.mjs`; the domain's feature spec in `docs/specs/features/`; `docs/design/backend-lld.md` if the algorithm or state machine changed |
| New error code | `ERRORS` copy in `src/lib/supabase.ts` |
| New notification type | bell copy in `src/features/notifications/copy.ts`; template in `functions/send-notifications/index.ts`; notification list in `docs/specs/data-model.md` |
| New table the UI should see live | `alter publication supabase_realtime add table …` (guarded by `if exists (select 1 from pg_publication …)`), plus a client channel |
| New status value or state transition | the state machine in `docs/design/backend-lld.md`; the state↔UI map in `docs/design/system-lld.md` |
| Fixing or finding a bug | `docs/specs/known-issues.md` |
| New folder, convention or workflow | this README |

Before committing, run `npm run check`. It fails if the types don't compile, any DB assertion fails, or CATALOG.md is stale.

## 9. Gotchas

- **PUBLIC EXECUTE default.** Revoking only from `anon` leaves anon access through `PUBLIC` (this happened before 1700). Always `revoke … from public, anon`.
- **Changing a function's signature** creates an overload instead of replacing it. Drop the old signature explicitly.
- **SECURITY DEFINER bypasses RLS.** Check ownership and state yourself inside the function, and always `set search_path = public`.
- **Trigger functions** don't need client EXECUTE. Revoke it.
- **Realtime UPDATE payloads** only include the old row with `replica identity full` (set on `messages` for read receipts).
- **Banning** uses `banned_until = now() + 100 years`, because GoTrue can't parse `infinity`.
- **PGlite differences:** no pg_cron/pg_net and no real Realtime/Storage service. One transaction at a time, so use `test:concurrency` on the real stack for races.
- **Hosted e-mail templates:** `config.toml` templates apply only locally. Paste `templates/otp.html` into the hosted project's Auth → Email Templates (Magic Link, Confirm signup, Change email).
