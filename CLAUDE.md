# Dwello

React + Supabase rental platform. Every business rule is enforced in Postgres (RLS + SECURITY DEFINER RPCs); the UI only mirrors rules. Start with `supabase/README.md` for the backend and `docs/README`s for specs/design.

## Keep docs in sync with code (required)

When a change touches behaviour, update the docs **in the same change**, not later:

- **Anything under `supabase/`** (migration, function, policy, grant, trigger, cron job, bucket, Edge Function):
  1. run `npm run gen:types` if the schema or RPC signatures changed, and `npm run docs:supabase` (regenerates `supabase/CATALOG.md`; never hand-edit it);
  2. put a SQL comment above every new or redefined function. It becomes the function's description in the catalog;
  3. follow the "When you change X, update Y" table in `supabase/README.md` §8 (tests, error copy, notification copy/templates, Realtime, state machines).
- **Feature behaviour** (frontend or backend): update the matching spec in `docs/specs/features/`, and `docs/specs/data-model.md` for schema changes.
- **Architecture, flows, algorithms or state machines**: update the matching file in `docs/design/` (`system-*`, `frontend-*`, `backend-*` HLD/LLD).
- **A bug found or fixed**: record it in `docs/specs/known-issues.md`.
- **A new convention, folder or workflow in `supabase/`**: update `supabase/README.md`.

## Before finishing a change

Run `npm run check` (typecheck + `test:db` + catalog staleness check) and make sure it passes. Add `scripts/test-db.mjs` assertions for new or changed database behaviour.

## Migration rules

- Never edit an applied migration. Add a new `supabase/migrations/YYYYMMDDHHMMSS_<topic>.sql`.
- Redefine a function from its **latest** definition (see "Defined in" in `supabase/CATALOG.md`). Drop the old signature first if args or return type change.
- Grant EXECUTE explicitly: `revoke … from public, anon; grant … to authenticated`. Internal helpers, jobs and trigger functions get no client grant.
- New RPC error codes need copy in `ERRORS` (`src/lib/supabase.ts`).

## UI

Match the designs in `public/design-screens/` (S01–S27). Never add `tel:` links, call buttons, ratings or reviews. Use the server clock (`useServerNow`) for countdowns, and `formatINR`/`formatIST` for prices and times.
