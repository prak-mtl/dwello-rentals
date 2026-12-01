# Dwello Phase 1 — Product Overview

Source of truth for intent: BRD-DWELLO-P1-001 v6.0 (26 Nov 2026), as restated in `DWELLO_LOVABLE_PROMPT (claude code).md` (PART A). Source of truth for behaviour: the code. Where they differ, the feature specs call it out under "Known gaps / divergences".

## 1. What Dwello is

A residential rental platform for India. Phase 1 covers **rental management** only:

1. An **owner** submits a minimal intake request (no listing form) and picks *With a Broker* or *Without a Broker*.
2. A **content creator** serving that locality accepts, visits on-site, and completes 5 tasks (listing, verification, property media, area media, collect ₹1,500).
3. The listing **publishes immediately** — no Dwello review gate.
4. A **tenant** browses (no calling anywhere) and **reserves a visit** slot.
5. For With-Broker listings, Dwello creates a **lead** and offers it **sequentially to one agent at a time**, ranked by performance metrics; each agent has a 15–20 min window.
6. Accepting a lead **debits tokens** from the agent's prepaid wallet.
7. The agent **schedules the visit**; the owner sees who is coming and when.
8. **4 hours before the visit**, tenant and agent contact details unlock for each other; everything after is offline.

Out of scope: payment gateway, tenant payments, rental agreements, society management, buy/sell, reviews/ratings, brand bundling.

## 2. Personas & roles

Roles live in `user_roles` (never on the profile, never trusted from the client). A user can hold several.

| Role (DB) | UI name | How granted | Home route |
|---|---|---|---|
| `tenant` | Tenant | Default on sign-up | `/` |
| `owner` | Owner | Self-select in role picker (S16/S19) | `/owner` |
| `broker` | Agent | Self-select in role picker (S16/S19) | `/broker` |
| `creator` | Creator | Admin grants only | `/creator` |
| `admin` | Admin | Database only | `/admin` |

`profiles.active_mode` toggles between `tenant` and the user's listing role ("Switch to listing mode" in the profile menu, S14).

## 3. Business rules

| ID | Rule | Spec |
|---|---|---|
| BR-001 | No self-serve owner listing form; owners only submit intake and mark Rented/Unavailable | [owner-creator-publish](features/owner-creator-publish.md) |
| BR-002 | Fixed ₹1,500 on-site fee, recorded (Cash/UPI) not collected online | [owner-creator-publish](features/owner-creator-publish.md) |
| BR-003 | One creator at a time per request; reject/timeout → next; none → admin queue | [owner-creator-publish](features/owner-creator-publish.md) |
| BR-004 | Five mandatory creator deliverables before submit | [owner-creator-publish](features/owner-creator-publish.md) |
| BR-005 | No verification gate; submit = PUBLISHED | [owner-creator-publish](features/owner-creator-publish.md) |
| BR-006 | No calling feature; no `tel:`; phone only as plain text after unlock | [calendar-messaging-moderation](features/calendar-messaging-moderation.md) |
| BR-007 | Two lead types: `TENANT_LEAD`, `HOUSE_OWNER_LEAD` | [reservations-leads-wallet](features/reservations-leads-wallet.md) |
| BR-008 | Agent decision window 15–20 min (1–20 in demo mode), server deadline | [reservations-leads-wallet](features/reservations-leads-wallet.md) |
| BR-009 | Performance metrics only; no reviews/ratings anywhere | [reservations-leads-wallet](features/reservations-leads-wallet.md) |
| BR-010 | Prepaid wallet; tokens debited only on accept, exactly once | [reservations-leads-wallet](features/reservations-leads-wallet.md) |
| BR-011 | Agent schedules visit; owner sees listing, time, agent name, tenant first name | [calendar-messaging-moderation](features/calendar-messaging-moderation.md) |
| BR-012 | Contacts unlock at `scheduled − 4h` (immediately if accepted inside 4h) | [calendar-messaging-moderation](features/calendar-messaging-moderation.md) |
| BR-013 | After the visit, event becomes `HANDED_OFF_OFFLINE` | [calendar-messaging-moderation](features/calendar-messaging-moderation.md) |

The README's "Business rules → where they're enforced" table maps each rule to table/RLS, RPC/job and UI.

## 4. Non-functional requirements & global rules

- **Enforce in the database.** RLS on every table; every state transition is a `SECURITY DEFINER` RPC; clients have no `UPDATE` on status columns. UI checks are convenience only.
- **Server time** for every deadline, countdown and unlock (`useServerNow`).
- **Idempotent jobs** (pg_cron, `FOR UPDATE SKIP LOCKED`, status guards); one RPC per state change.
- **Loading / empty / error / success** states on every list and form.
- **Media performance (NFR-03):** resized variants on cards, full size only in photo tour, lazy images with fixed aspect ratios, `preload="metadata"` + posters for video.
- **Code structure (NFR-05):** `src/features/<domain>` each owning components, hooks, API calls; one migration per domain; generated Supabase types.
- **Locale:** prices via `Intl.NumberFormat('en-IN')` (₹1,00,000); times in Asia/Kolkata.
- **Responsive:** desktop-first (1280 px designs), works at 360 px; icon rail → bottom tab bar, drawers → full-width sheets above the tab bar.
- **Demo persona switcher** visible only when `app_config.demo_mode = true`.

## 5. Design ↔ BRD conflict resolutions

BRD wins on behaviour, designs win on look. Summary (full text in the prompt file, `<design_conflicts_resolved>`):

1. Price-card CTA is **Reserve a visit**; "Message agent" appears only once a thread exists.
2. Chat threads exist only after an agent accepts a tenant lead, or for Without-Broker reservations (tenant↔owner). Contacts masked in chat until unlock.
3. "Meet your Agent" only when an agent is assigned.
4. "Dwello verified" → **Verified on-site**, shown only when `verification_flag`.
5. "In a glance" = creator highlights; no guest/review copy.
6. Search is Where / Budget / Move-in date (no guests).
7. Token amount, broker fee etc. are display-only listing facts (`booking_token_amount` ≠ `wallet_tokens`).
8. Placeholder names replaced with real user data.
9. "Relationship Manager support" is static copy → support@dwello.in.
10. Undesigned screens (owner intake, creator app, agent app, admin) reuse the same visual language.

## 6. Screen inventory

Designs in `public/design-screens/S01–S27`.

| Screens | Area | Spec |
|---|---|---|
| S01, S02, S03, S05, S11–S14 | Browse, search, favourites, listing detail, photo tour, components | [search-listings-favourites](features/search-listings-favourites.md) |
| S06, S14 (menu), S15, S16, S19 | Sign-up, auth modal, role picker, profile menu | [auth-roles-shell](features/auth-roles-shell.md) |
| S04, S07–S10, S17, S18 | Messages, chat, report, block | [calendar-messaging-moderation](features/calendar-messaging-moderation.md) |
| S20–S27 | Account settings | [settings-notifications-account](features/settings-notifications-account.md) |
| (no design) | Owner intake, creator app, agent app, wallet, calendar, admin | owner-creator-publish, reservations-leads-wallet, calendar-messaging-moderation |

## 7. End-to-end lifecycle

```mermaid
sequenceDiagram
  participant O as Owner
  participant C as Creator
  participant DB as Postgres (RPC/cron)
  participant T as Tenant
  participant A as Agent
  O->>DB: submit_owner_request
  DB->>C: dispatch_creator (one at a time)
  C->>DB: creator_respond(accept)
  C->>DB: 5 tasks → creator_submit
  DB-->>DB: listing PUBLISHED (+ HOUSE_OWNER_LEAD if With-Broker)
  T->>DB: reserve_visit
  DB->>A: create_lead → dispatch_next_attempt (ranked, sequential)
  A->>DB: accept_lead (debit tokens, thread, DRAFT event)
  A->>DB: schedule_visit (owner notified)
  DB-->>T: unlock at T−4h (get_counterpart_contact)
  DB-->>DB: process_calendar → HANDED_OFF_OFFLINE
```

## 8. Decisions recorded

See README "Decisions and assumptions to review" and the prompt file's "Decisions I made that you should confirm". Key ones: `DRAFT` listing status added; handoff happens after visit time (not at unlock); no token refund on tenant cancel; admin corrections are `ADJUSTMENT` transactions so `DEBIT` stays exclusive to `accept_lead`; deleted accounts are banned not removed.
