# Dwello Design Docs

High-level (HLD) and low-level (LLD) design of Dwello Phase 1, from three angles. They describe the code as of 2026-12-01 (migrations 0100–1800).

| | HLD (what & why) | LLD (how) |
|---|---|---|
| **System (combined)** | [system-hld.md](system-hld.md): goals, context, architecture decisions, bounded contexts, deployment, cross-cutting concerns, failure modes | [system-lld.md](system-lld.md): FE↔BE interface, error/idempotency/time contracts, end-to-end sequences, state↔UI and cache↔Realtime maps, security enforcement chain |
| **Frontend** | [frontend-hld.md](frontend-hld.md): SPA architecture, modules, routing, shells, state & data-access strategy, design system | [frontend-lld.md](frontend-lld.md): per-module components, hooks, query keys, client state machines, algorithms, sequences |
| **Backend** | [backend-hld.md](backend-hld.md): Supabase architecture, security model, domains, jobs, storage, realtime, testing | [backend-lld.md](backend-lld.md): tables, every RPC, triggers, cron, algorithms, state machines, error catalogue |

Backend folder guide: [supabase/README.md](../../supabase/README.md). Generated schema/function catalog: [supabase/CATALOG.md](../../supabase/CATALOG.md).

Reference material these docs build on: [docs/specs](../specs/README.md) (product overview, architecture, data model, feature specs, known issues).
