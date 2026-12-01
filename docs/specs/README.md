# Dwello Specs

Specifications for the Dwello Phase 1 codebase, written from the code as of 2026-12-01. Each feature spec documents what the code actually does, with `path:line` references, and lists divergences from the original build prompt (`DWELLO_LOVABLE_PROMPT (claude code).md`).

| Doc | Covers |
|---|---|
| [product-overview.md](product-overview.md) | Product, personas & roles, business rules BR-001…013, NFRs, design-conflict resolutions, screen inventory, lifecycle |
| [architecture.md](architecture.md) | Stack, repo layout, frontend & backend architecture, security model, migrations, cron, config, tooling, seed |
| [data-model.md](data-model.md) | Every enum, table, index, RLS policy, grant and function (final schema state), ER diagram |
| [features/auth-roles-shell.md](features/auth-roles-shell.md) | Auth (OTP/OAuth), profiles, roles & active mode, guards, app shell, routing, demo switcher |
| [features/search-listings-favourites.md](features/search-listings-favourites.md) | Search & filters, map, listing detail, rooms, photo tour, favourites |
| [features/owner-creator-publish.md](features/owner-creator-publish.md) | Owner intake, creator dispatch & field app, 5-task checklist, publish, admin requests/creators/config |
| [features/reservations-leads-wallet.md](features/reservations-leads-wallet.md) | Visit reservation, lead engine, agent app & metrics, wallet & top-ups, admin leads |
| [features/calendar-messaging-moderation.md](features/calendar-messaging-moderation.md) | Calendar & scheduling, 4-hour unlock, offline handoff, chat, masking, report & block |
| [known-issues.md](known-issues.md) | Bugs, security gaps and inconsistencies found while writing these specs |
| [features/settings-notifications-account.md](features/settings-notifications-account.md) | Account settings, account deletion, notification prefs, bell, `send-notifications` Edge Function |

HLD/LLD design docs (system, frontend, backend) are in [../design/](../design/README.md). The backend folder has its own guide, [supabase/README.md](../../supabase/README.md), and a generated reference, [supabase/CATALOG.md](../../supabase/CATALOG.md), kept current by `npm run docs:supabase` and enforced by `npm run check`.

Run/setup instructions stay in the root [README.md](../../README.md).

**Keeping specs current:** when a migration or feature changes behaviour, update the matching feature spec (and `data-model.md` for schema changes) in the same change.
