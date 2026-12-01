# Dwello — Backend Low-Level Design

Companion to [backend-hld](backend-hld.md). This doc describes the **latest** definition of every object after migrations 0100–1800. Schema-level reference: [data-model](../specs/data-model.md). Current bug status: [known-issues](../specs/known-issues.md).

**Citations.** `Mxxxx:n` = `supabase/migrations/2026113000xxxx_*.sql` line *n* (legend in [backend-hld](backend-hld.md)). `EF:n` = `supabase/functions/send-notifications/index.ts:n`.
**Conventions.**
- Every RPC is `SECURITY DEFINER set search_path = public` unless noted.
- Errors are raised as `'CODE'` or `'CODE:detail'`, and the UI maps the prefix (`src/lib/supabase.ts:33`). Every code raised in SQL has UI copy.
- Gate column: **R(x)** = `require_role('x')` (M1400:70). **A** = `require_active_user()` (M1700:6). **U** = `auth.uid()` must be non-null and nothing else is checked. **—** = internal, not client-callable.
- Every table has `created_at`/`updated_at`. 19 tables also have a `*_touch` BEFORE UPDATE trigger; `user_roles`, `notifications`, `listing_media`, `wallet_transactions` and `messages` don't.

## 1. Identity & roles

| Table | Key columns / constraints | Src |
|---|---|---|
| `profiles` | `id` PK → `auth.users` CASCADE; `first_name, last_name, date_of_birth` (CHECK `adult_dob` ≤ today−18y); `email, phone, *_verified` (mirrored); `avatar_url`; `active_mode`; `is_deleted`; `suspended_at` | M0100:41-56, M1400:68 |
| `user_roles` | PK `(user_id, role)` | M0100:61 |
| `app_config` | single row (`id bool PK CHECK(id)`). CHECKs: `broker_window_range` (15–20, or 1–20 when `demo_mode`), `creator_window_range` 1–1440, `weights_valid` (each ≥0, sum >0), `unlock_hours = 4`, `onsite_fee_amount = 1500` | M0100:70-92 |

| RPC | Gate | Behaviour | Errors |
|---|---|---|---|
| `complete_signup(first, last, dob) → profiles` | U | Trims and sets the names and DOB | `NAME_REQUIRED`, `MUST_BE_18` (M0100:206) |
| `update_legal_name(full) → profiles` | U + not deleted | Collapses whitespace, 2–120 chars, `^[[:alpha:]][[:alpha:] .'-]*$`. First word → `first_name`, the rest → `last_name` | `INVALID_NAME`, `ACCOUNT_DELETED` (M1500:5) |
| `choose_listing_role(role, localities?) → profiles` | U | `owner` or `broker` only. Broker also upserts `broker_profiles` + `wallets(0)`. Sets `active_mode` | `ROLE_NOT_SELF_SERVE` (M0100:221) |
| `set_active_mode(mode)` | U | Caller must hold the role | `ROLE_REQUIRED:<mode>` (M0100:239) |
| `my_auth_methods()` | U (`search_path public, auth`) | `has_password`, distinct `auth.identities.provider` | (M1500:22) |
| `admin_grant_role(user, role)` | R(admin) | Inserts the role. Creator also gets `creator_profiles`; broker gets `broker_profiles` + `wallets` | (M0100:249) |
| `admin_update_config(jsonb) → app_config` | R(admin) | `coalesce` patch of 9 fields. CHECKs reject out-of-range values (SQLSTATE 23514) | (M0100:262-280) |
| `admin_search_users(q)` | R(admin) | Needs ≥2 chars; ILIKE over e-mail, name and phone; excludes deleted users; limit 20 | (M1200:261) |

Helpers: `cfg()` (M0100:97), `server_now()` (M0100:125, not definer) and `is_admin()` (M0100:106) are anon-callable. `has_role(role, uid)` (M0100:102) has been internal since M1700:325. `require_active_user()` (M1700:6) refuses deleted users, then suspended users.

## 2. Listings & search

| Table | Key columns / constraints | Src |
|---|---|---|
| `listings` | `request_id` UNIQUE → owner_requests SET NULL; `creator_id`, `owner_id`, `assigned_broker_id`; content columns; money ints with CHECK ≥0 / >0; `status` default DRAFT; `published_at`; `verification_flag`; `taken_down_at` | M0300:7-48, M1700:236 |
| idx | `listings_search_idx(status, city, locality)`, `listings_rent_idx(rent_monthly) WHERE status='PUBLISHED'` | M0300:49-50 |
| `rooms` | `rent_monthly > 0`, `status ∈ {AVAILABLE, OCCUPIED}` (never set to OCCUPIED) | M0300:54 |
| `listing_media` | `scope`, `media_type`, `section`, `storage_path`, `poster_path`, `sort_order`; idx `(listing_id, scope, sort_order)` | M0300:71-85 |
| `favourites` | PK `(user_id, listing_id)`, `archived` | M0300:87 |
| view `listing_cards` | `security_invoker`; PUBLISHED/RENTED; `cover_path` = first PROPERTY photo | M0300:284-292 |

| RPC | Gate | Behaviour | Errors |
|---|---|---|---|
| `get_listing_agent(listing)` | anon | Returns the caller's ACCEPTED TENANT_LEAD agent for this listing, else `assigned_broker_id` (PUBLISHED/RENTED only). Fields: first name, initial, avatar, 2 localities, active props, avg reply minutes, years, handled. No contact data | (M0400:499) |
| `my_favourites()` | U | Own favourites joined to non-DRAFT listings (so INACTIVE cards survive) | (M1100:9) |
| `owner_set_listing_status(listing, status)` | R(owner) | `FOR UPDATE`. Owner only; not DRAFT; target ∈ PUBLISHED/RENTED/INACTIVE; `taken_down_at` must be null. RENTED/INACTIVE → `close_listing_pipeline` | `NOT_FOUND`, `NOT_PUBLISHED_YET`, `INVALID_STATUS`, `LISTING_TAKEN_DOWN` (M1700:250) |
| `admin_set_listing_inactive(listing, report?)` | R(admin) | PUBLISHED/RENTED → INACTIVE and sets `taken_down_at`; closes the pipeline; `LISTING_DEACTIVATED` → owner; report → ACTIONED | `NOT_FOUND` (M1700:238) |
| `close_listing_pipeline(listing)` | — | PENDING attempts → EXPIRED. DISPATCHING/UNASSIGNED leads → CANCELLED. DRAFT/SCHEDULED events → CANCELLED. Non-terminal pre-unlock reservations → CANCELLED, each with `LISTING_NO_LONGER_AVAILABLE` → tenant | (M0400:606-621) |

RLS: `listings_read` allows PUBLISHED/RENTED rows, or the owner, creator, assigned broker or admin (M0300:300). `can_see_listing` (M0300:99) gates rooms, media and favourite inserts. `is_draft_creator` (M0300:107) = DRAFT and `creator_id = auth.uid()`.

## 3. Owner intake & creator dispatch

| Table | Key columns / constraints | Src |
|---|---|---|
| `owner_requests` | address fields; `pincode ~ '^[1-9][0-9]{5}$'`; `bhk 1–10`; `fee_amount = 1500`; `collection_mode = 'ON_SITE_CREATOR'`; `status`; `current_assignment_id` → creator_assignments SET NULL | M0200:7-31,73 |
| `creator_profiles` | `localities text[]`, `availability_status`, `weekly_slots jsonb`, `last_assigned_at` | M0200:33 |
| `creator_assignments` | `deadline`; `decision`; `checklist jsonb{5 bools}`; payment fields (CHECK `payment_amount ∈ {null, 1500}`, `upi_ref_only_for_upi`); `verification_checks`; `reject_reason ≤500`; `submitted_at`. **UNIQUE `(request_id, creator_id)`**; partial idx `(deadline) WHERE PENDING` | M0200:45-70, M1200:8-11 |

| RPC | Gate | Pre / locks | Effects (+ notifications) | Errors |
|---|---|---|---|---|
| `submit_owner_request(addr, locality, city, pincode, type, bhk, avail_from, onsite_at, broker_pref, lat?, lng?)` | R(owner) | onsite ≥ now+2h; avail ≥ today; bhk required unless SHARED | Inserts SUBMITTED, then `dispatch_creator` | `ONSITE_TOO_SOON`, `AVAILABLE_FROM_IN_PAST`, `BHK_REQUIRED` (M0200:120) |
| `cancel_owner_request(req)` | R(owner) | `FOR UPDATE`; owner; status ∈ SUBMITTED/DISPATCHING/CREATOR_ASSIGNED/UNASSIGNED | PENDING offers → EXPIRED; request → CANCELLED (`current_assignment_id` null). The `owner_requests_cancelled` trigger (M1800) then takes the DRAFT listing INACTIVE and sends `REQUEST_CANCELLED` to the accepted creator. Owner deletion goes through the same trigger | `NOT_FOUND`, `INVALID_STATE:s` (M1700:21-39) |
| `my_owner_requests()` | R(owner) | — | Requests + latest assignment (creator name only once ACCEPTED) + listing + agent | (M1200:228) |
| `my_creator_requests()` | R(creator) | — | Every request offered to the caller. `address_line`/`pincode` are null until the caller has ACCEPTED | (M1700:78) |
| `creator_respond(asg, accept, reason?)` | R(creator) | Lock assignment, then request; own; PENDING and current; `now() < deadline` | Accept → ACCEPTED, request CREATOR_ASSIGNED, `CREATOR_ASSIGNED` → owner (trigger moves the draft's `creator_id`). Reject → REJECTED + reason, `dispatch_creator` | `NOT_FOUND`, `NOT_PENDING`, `OFFER_EXPIRED` (M1200:65) |
| `creator_set_availability(status, slots?, localities?)` | R(creator) | slots: keys mon…sun, `HH:MM-HH:MM` with start<end; localities non-empty | Updates the profile (localities trimmed and de-duplicated) | `INVALID_SLOTS[:k]`, `LOCALITIES_REQUIRED` (M1200:92) |
| `creator_save_listing(asg, jsonb)` | R(creator) | Lock assignment; own, ACCEPTED, unsubmitted | `INSERT … ON CONFLICT (request_id) DO NOTHING` seeds the draft from the request, then a `coalesce` patch `WHERE status='DRAFT'`. Highlights must not match `guests?/reviews?/ratings?/rated/stars?/testimonial`. Refreshes the checklist | `NOT_ALLOWED`, `NOT_DRAFT`, `HIGHLIGHTS_MUST_NOT_REFERENCE_REVIEWS` (M0300:158-206) |
| `creator_set_address(asg, addr, lat, lng)` | R(creator) | own, ACCEPTED, unsubmitted; lat 6–38, lng 68–98 | Sets the address and pin on the DRAFT; refreshes the checklist | `ADDRESS_REQUIRED`, `PIN_OUTSIDE_INDIA`, `NOT_DRAFT` (M1200:180) |
| `creator_upsert_room(listing, jsonb)` | R(creator) | `is_draft_creator`; SHARED | Updates by `id` or inserts; listing `rent_monthly` = min room rent | `NOT_ALLOWED`, `ROOMS_ONLY_FOR_SHARED` (M0300:208) |
| `creator_reorder_media(listing, ids[])` · `creator_tag_media(media, section, room?)` | R(creator) | `is_draft_creator`; ids belong to the listing | `sort_order = i`. AREA media are forced to section `Area` with no room | `NOT_ALLOWED`, `NOT_FOUND` (M1200:198,211) |
| `creator_mark_verified(asg, notes, checks)` | R(creator) | Lock; own, ACCEPTED, unsubmitted; `owner_identity`, `address_matches`, `terms_confirmed` all true; notes non-empty | Stores the checks + `checked_at`; `verification_done`; draft `verification_flag = true` | `VERIFICATION_CHECKS_REQUIRED`, `NOTES_REQUIRED`, `NOT_ALLOWED` (M1200:120) |
| `record_onsite_payment(asg, mode, ref?)` | R(creator) | Lock; own, ACCEPTED, unsubmitted. **Idempotent**: returns early if already collected | Mode; UPI-only reference; amount = `cfg.onsite_fee_amount`; `payment_collected` | `NOT_ALLOWED` (M0200:208-224) |
| `creator_submit(asg) → listings` | R(creator) | Lock; own, ACCEPTED. **Idempotent**: if `submitted_at` is set, returns the listing | Recomputes the checklist and requires all 5 → `submitted_at`, request ONSITE_DONE → listing PUBLISHED (`published_at`, `verification_flag`) → request PUBLISHED; `LISTING_PUBLISHED` → owner; With-Broker → `create_lead(listing, HOUSE_OWNER_LEAD)` | `NOT_ALLOWED`, `CHECKLIST_INCOMPLETE:<task>` (M0300:238-265) |
| `admin_assign_creator(req, creator)` | R(admin) | Lock request; status UNASSIGNED; target holds the creator role. Availability and locality are **not** checked | Deletes the target's non-ACCEPTED old row (UNIQUE pair), inserts a fresh offer, request → DISPATCHING; `REQUEST_OFFERED` | `NOT_A_CREATOR`, `INVALID_STATE:s` (M0200:226) |
| `admin_set_creator_localities` · `admin_creators` · `admin_requests(status?, city?, search?)` | R(admin) | — | Admin console reads and writes; requests limited to 500 | `NOT_A_CREATOR` (M1200:278,291,310) |

### 3.1 Algorithm: `dispatch_creator(request)` (M1200:24-61)

1. `SELECT … FOR UPDATE` the request. Return null unless status ∈ {SUBMITTED, DISPATCHING, UNASSIGNED}.
2. **Eligible** creators hold the `creator` role, have a profile, aren't `is_deleted`, are `AVAILABLE`, have `lower(locality) ∈ lower(localities)`, aren't the owner, and have **no prior assignment on this request**.
3. **Order**: `creator_active_load(c) ASC`, then `last_assigned_at ASC NULLS FIRST`, then `user_id`. Load = current PENDING offers plus ACCEPTED-unsubmitted jobs, counting only requests that aren't CANCELLED/PUBLISHED (M1200:16-22).
4. If nobody is eligible: request → UNASSIGNED (`current_assignment_id` null), `REQUEST_UNASSIGNED` → all admins.
5. Otherwise: insert an assignment with `deadline = now() + creator_response_window_minutes`, request → DISPATCHING with the current id, `last_assigned_at = now()` (this happens on **offer**), `REQUEST_OFFERED` → creator.

### 3.2 Algorithm: `refresh_creator_checklist(asg)` (M1200:147-177)

| Task | True when |
|---|---|
| `listing_created` | The listing exists, and all of these are non-blank or non-null: title, display_type, area, furnishing, facing, parking, floor, total_floors, deposit, maintenance, broker fee (With-Broker only), address, lat/lng. It has **≥3 titled highlights**. Non-SHARED needs rent and bhk; SHARED needs ≥1 room and every room rent > 0 |
| `verification_done` | Set by `creator_mark_verified` |
| `property_media_done` | ≥5 PROPERTY photos |
| `area_media_done` | ≥2 AREA media items (photo or video) |
| `payment_collected` | Set by `record_onsite_payment` |

It runs from the triggers `listing_media_checklist` and `rooms_checklist` (AFTER INSERT/DELETE → `on_media_change` → `assignment_for_listing`, M0300:139-155), from `creator_save_listing`, from `creator_set_address`, and from `on_assignment_accepted`.

## 4. Reservations & lead engine

| Table | Key columns / constraints | Src |
|---|---|---|
| `visit_reservations` | `room_id` (required for SHARED), `reserved_visit_datetime`, `unlock_at` (trigger), `status`. **Partial UNIQUE `visit_reservations_one_active (listing_id, tenant_id) WHERE status NOT IN (CANCELLED, HANDED_OFF_OFFLINE, UNASSIGNED)`** | M0400:34-49 |
| `leads` | `lead_type`, `reservation_id`, `broker_id`, `status`, `current_attempt_id`, `accepted_at`. CHECK `(type = TENANT_LEAD) = (reservation_id IS NOT NULL)`. **Partial UNIQUE** `leads_one_per_reservation`, and `leads_one_house_owner_per_listing WHERE HOUSE_OWNER_LEAD AND status <> CANCELLED` | M0400:63-79 |
| `lead_attempts` | `rank_score`, `deadline`, `decision`, `responded_at`, `reject_reason`, `manual`. **Partial UNIQUE `lead_attempts_one_pending_per_lead (lead_id) WHERE PENDING`**; partial idx `(deadline) WHERE PENDING` | M0400:83-103 |
| `broker_profiles` | `localities`, `suspended`, `last_assigned_at`, `cached_*` metrics (written, never read for ranking) | M0400:7-21 |

| RPC | Gate | Pre / locks | Effects (+ notifications) | Errors |
|---|---|---|---|---|
| `validate_visit_slot(ts)` | anon (not definer) | IST minutes 0/30, seconds 0, 09:00–19:00; ≥ now+2h; ≤ now+60d | — | `SLOT_TOO_SOON`, `SLOT_TOO_FAR`, `SLOT_INVALID` (M1300:12) |
| `reserve_visit(listing, ts, room?)` | R(tenant) | PUBLISHED; not owner or assigned broker; SHARED needs an AVAILABLE room, non-SHARED rejects one; slot valid; Without-Broker blocked vs owner; no active reservation | Inserts REQUESTED. **With-Broker** → FINDING_AGENT, `create_lead(TENANT_LEAD)`. **Without-Broker** → tenant↔owner thread + TENANT_VISIT **DRAFT** event (`broker_id` null, owner hosts), `VISIT_REQUESTED` → owner | `LISTING_UNAVAILABLE`, `CANNOT_RESERVE_OWN_LISTING`, `ROOM_REQUIRED`, `ROOM_NOT_APPLICABLE`, `BLOCKED`, `ALREADY_RESERVED`, slot codes (M1300:23-63) |
| `cancel_reservation(res)` | U (suspended users allowed) | `FOR UPDATE`; own; not UNLOCKED/HANDED_OFF/CANCELLED; **`now() < unlock_at`** (computed) | → CANCELLED; PENDING attempts → EXPIRED; DISPATCHING/UNASSIGNED leads → CANCELLED (an ACCEPTED lead stays ACCEPTED, so there is no refund); DRAFT/SCHEDULED events → CANCELLED with `VISIT_CANCELLED` → broker and owner | `NOT_FOUND`, `INVALID_STATE:s`, `CANCEL_WINDOW_CLOSED` (M1300:66-85) |
| `my_reservations()` | U | — | Tenant visits + latest non-cancelled event, thread, agent first name | (M0500:173) |
| `create_lead(listing, type, res?)` | — | — | `INSERT … ON CONFLICT DO NOTHING` (any partial unique). If the row exists, returns the existing non-cancelled id and does **not** re-dispatch. Otherwise calls `dispatch_next_attempt` | (M0400:247-264) |
| `accept_lead(attempt, key) → jsonb` | R(broker) | see §4.3 | see §4.3 | see §4.3 |
| `reject_lead(attempt, reason?) → uuid` | R(broker) | Lock attempt → lead; own; PENDING and current | → REJECTED (reason ≤500); `dispatch_next_attempt`; `refresh_broker_metrics` | `NOT_FOUND`, `NOT_CURRENT_ATTEMPT` (M0400:349) |
| `broker_lead_inbox()` | R(broker) | — | Own attempts + lead/listing/room. The tenant's first name appears **only if accepted by me and `tenant_unlocked_for_broker`**. Event id/status/unlock and thread only for my accepted leads | (M1300:101-137) |
| `my_broker_metrics()` | R(broker) | — | `broker_metrics(v)` + avg response seconds (90 d), accepted leads, completed visits, `is_new` (<5) | (M1300:253) |
| `set_broker_localities(text[])` | R(broker) | non-empty | Trimmed and de-duplicated | `LOCALITIES_REQUIRED` (M1300:270) |
| `admin_assign_lead(lead, broker)` | R(admin) | Lock lead; status UNASSIGNED; target holds the broker role. Locality, balance, block and prior-attempt checks are **not** done | Inserts a `manual` attempt with the live score; lead → DISPATCHING; reservation UNASSIGNED → FINDING_AGENT; `LEAD_OFFERED` | `NOT_A_BROKER`, `INVALID_STATE:s` (M0400:388) |
| `admin_set_broker_suspended(broker, bool)` | R(admin) | — | Sets the flag. On suspend, each PENDING attempt (`FOR UPDATE`) → REJECTED `agent suspended` + re-dispatch. On reinstate, also clears `profiles.suspended_at` (M1800) | `NOT_FOUND` (M1800) |
| `admin_broker_overview()` · `admin_leads(status?, type?)` | R(admin) | — | Live metrics per agent; leads + attempts JSON (limit 300) | (M0400:432, M1300:409) |

### 4.1 Algorithm: lead eligibility and ranking, `dispatch_next_attempt(lead)` (M0400:188-245)

1. `SELECT … FOR UPDATE` the lead. Return null unless status ∈ {DISPATCHING, UNASSIGNED}, **or if any PENDING attempt exists** (never double-dispatch).
2. `v_cost = lead_token_cost(type)` (`token_cost_tenant_lead` / `token_cost_house_owner_lead`). `v_cp = lead_counterparty(lead)` is the tenant for TENANT_LEAD and the owner for HOUSE_OWNER_LEAD.
3. **Eligible** agents hold the `broker` role, have both a `broker_profiles` and a `wallets` row, aren't `bp.suspended` or `p.is_deleted`, have `lower(listing.locality) ∈ lower(localities)` and `balance ≥ v_cost`, are neither the listing owner nor `v_cp`, have **no prior attempt on this lead**, and aren't `is_blocked_between(agent, v_cp)`.
4. **Score** per candidate is `broker_metrics(agent)` (M0400:137-161), over attempts with `dispatched_at > now()−90d AND decision <> PENDING`:
   - `acceptance = avg(decision = ACCEPTED)`
   - `speed = avg(greatest(0, 1 − (coalesce(responded_at, deadline) − dispatched_at) / (deadline − dispatched_at)))`. An expiry has `responded_at` null, so it scores 0.
   - `completion = |distinct leads with a HANDED_OFF_OFFLINE event| / |leads ACCEPTED by agent|`. This is **all-time**, and 0 if there are none.
   - If `n < 5`, all three metrics are 0.5 (neutral for new agents).
   - **`score = w_accept·acceptance + w_speed·speed + w_complete·completion`**, rounded to 4 places. Defaults are 0.4 / 0.3 / 0.3. Weights are not normalised.
5. **Order**, `LIMIT 1`:
   - (a) `prefer_listing_broker`: for TENANT_LEAD with `cfg.prefer_listing_broker`, the listing's `assigned_broker_id` sorts first;
   - (b) `score DESC`;
   - (c) `last_assigned_at ASC NULLS FIRST` (updated on **accept**);
   - (d) `user_id`.
6. If nobody is eligible: lead → UNASSIGNED. A TENANT_LEAD reservation in REQUESTED/FINDING_AGENT → UNASSIGNED, with `RESERVATION_UNASSIGNED` → tenant. `LEAD_UNASSIGNED` → admins.
7. Otherwise: insert an attempt `(rank_score, deadline = now() + broker_response_window_minutes)`, lead → DISPATCHING with the current id, `LEAD_OFFERED` → agent.

### 4.2 Algorithm: `expire_and_advance()` (M0400:366-385), cron every minute

```
FOR a IN SELECT … FROM lead_attempts WHERE decision='PENDING' AND deadline <= now()
         ORDER BY deadline FOR UPDATE SKIP LOCKED LOOP
  UPDATE lead_attempts SET decision='EXPIRED', responded_at=NULL WHERE id=a.id AND decision='PENDING';
  IF FOUND THEN n++; dispatch_next_attempt(a.lead_id); refresh_broker_metrics(a.broker_id); END IF;
END LOOP; RETURN n;
```
Overlapping runs skip each other's locked rows. The `decision='PENDING'` re-check and the dispatcher's lead lock with the "live offer exists" check make the job safe to run twice (tested at `scripts/test-db.mjs:123`).

### 4.3 Algorithm: `accept_lead(p_attempt, p_idempotency_key)` (M0400:279-347)

| Step | Action | Error / result |
|---|---|---|
| 1 | `length(key) ≥ 8` | `IDEMPOTENCY_KEY_REQUIRED` |
| 2 | Look up `wallet_transactions` by key. Same broker and DEBIT → return `accept_result(lead) ∥ {replayed:true}`; otherwise conflict | `IDEMPOTENCY_KEY_CONFLICT` |
| 3 | `lead_attempts … FOR UPDATE`; must be own | `NOT_FOUND` |
| 4 | `leads … FOR UPDATE`. Already ACCEPTED by me → replay | `{replayed:true}` |
| 5 | Lead DISPATCHING, `current_attempt_id = attempt`, attempt PENDING | `NOT_CURRENT_ATTEMPT` |
| 6 | `now() < deadline` (independent of cron) | `LEAD_EXPIRED` |
| 7 | Not `broker_profiles.suspended`; not blocked with the counterparty | `BROKER_SUSPENDED`, `BLOCKED` |
| 8 | `wallets … FOR UPDATE`; `balance ≥ cost` | `INSUFFICIENT_BALANCE` |
| 9 | INSERT DEBIT (UNIQUE key + `one_debit_per_lead`), then `balance −= cost` (CHECK ≥0) | — |
| 10 | Attempt → ACCEPTED; lead → ACCEPTED, `broker_id`, `accepted_at`; `bp.last_assigned_at = now()` | — |
| 11a | HOUSE_OWNER_LEAD: `listings.assigned_broker_id = v`; owner↔agent thread; OWNER_MEETING **DRAFT** event (no time); `AGENT_ASSIGNED_TO_LISTING` → owner | — |
| 11b | TENANT_LEAD: lock the reservation; tenant↔agent thread; TENANT_VISIT **DRAFT** event at `reserved_visit_datetime` with `visitor_summary`; reservation → AGENT_ASSIGNED; `AGENT_ASSIGNED` → tenant; **if `unlock_at ≤ now()` → `unlock_event`** (accepted inside 4 h) | — |
| 12 | `refresh_broker_metrics`; return `{lead_id, status, lead_type, event_id, thread_id, tokens_charged, balance, replayed:false}` (M0400:267-277) | — |

Lock order is attempt → lead → wallet (`reject_lead`: attempt → lead), so the two can't deadlock. Concurrent callers serialise on the attempt lock, and the loser takes step 4 (replay) or step 5. Proven by `scripts/concurrency-test.mjs:57-79`.

## 5. Wallet

| Table | Key columns / constraints | Src |
|---|---|---|
| `wallets` | PK `broker_id`, `balance int CHECK ≥ 0` | M0400:25 |
| `wallet_transactions` | `type ∈ {CREDIT, DEBIT, ADJUSTMENT}`, `tokens ≥ 0`, **`idempotency_key` UNIQUE**, CHECK `debit_has_lead`, **partial UNIQUE `(lead_id) WHERE type='DEBIT'`**, `created_by` | M0400:105-120, M1300:9 |
| `wallet_topup_requests` | `tokens ∈ {10, 25, 50}`, `status ∈ {PENDING, APPROVED, REJECTED, CANCELLED}`, notes ≤300, `transaction_id`; **partial UNIQUE `(broker_id) WHERE PENDING`** | M1300:282-299 |

| RPC | Gate | Pre / locks | Effects | Errors |
|---|---|---|---|---|
| `broker_request_topup(tokens, note?)` | R(broker) | pack ∈ {10, 25, 50}; none PENDING | Inserts PENDING; `TOPUP_REQUESTED` → admins | `INVALID_PACK`, `TOPUP_ALREADY_PENDING` (M1300:301) |
| `broker_cancel_topup(req)` | R(broker) | own PENDING | → CANCELLED | `NOT_PENDING` (M1300:314) |
| `admin_decide_topup(req, approve, note?)` | R(admin) | Lock the request. If already decided the same way → return it (idempotent) | Approve: lock wallet, CREDIT with key `topup:<id>`, balance +, APPROVED, `WALLET_CREDITED`. Reject: needs a note, REJECTED, `TOPUP_REJECTED` | `NOT_FOUND`, `NOT_PENDING`, `NOTE_REQUIRED` (M1300:324) |
| `admin_credit_wallet(broker, tokens, note, key)` | R(admin) | 1–10000; note ≥3; key seen → return the balance | Upsert wallet, lock, CREDIT, balance +, `WALLET_CREDITED` | `INVALID_AMOUNT`, `NOTE_REQUIRED` (M1300:354) |
| `admin_correct_wallet(broker, tokens, note, key)` | R(admin) | 1–10000; note ≥5; key seen → balance; lock; balance ≥ tokens | **ADJUSTMENT** (DEBIT stays exclusive to `accept_lead`), balance − | `INVALID_AMOUNT`, `NOTE_REQUIRED`, `NOT_FOUND`, `INSUFFICIENT_BALANCE` (M1300:373) |
| `my_wallet_ledger()` · `admin_topup_requests(status='PENDING')` | R(broker) / R(admin) | — | Ledger with lead, listing and top-up links (500); queue (300) | (M1300:392,435) |

## 6. Calendar & unlock

`calendar_events` (M0500:6-33) has columns `lead_id?`, `reservation_id?`, `listing_id`, `owner_id`, `broker_id?` (null = owner hosts), `tenant_id?`, `event_type`, `scheduled_datetime`, `visitor_summary`, `owner_notified_flag`, `unlock_at` (trigger), `unlocked_4hr_flag` and `status`. CHECKs: `scheduled_needs_time` (unless DRAFT/CANCELLED) and `visit_has_tenant`. Indexes: partial `(unlock_at) WHERE NOT unlocked_4hr_flag`, plus per-participant `(…, scheduled_datetime)`.

| RPC | Gate | Pre / locks | Effects | Errors |
|---|---|---|---|---|
| `schedule_visit(event, ts)` | A | `FOR UPDATE`; caller = `event_host` (broker, else owner); status DRAFT/SCHEDULED. TENANT_VISIT uses `validate_visit_slot`; OWNER_MEETING only needs ts ≥ now+1h | → SCHEDULED, `owner_notified_flag`, refreshed `visitor_summary`; the trigger recomputes `unlock_at`; reservation gets the time + SCHEDULED; `VISIT_SCHEDULED` → tenant (if any) and owner; **`unlock_at ≤ now()` → `unlock_event`** | `NOT_FOUND`, `INVALID_STATE:s`, slot codes, `ACCOUNT_*` (M1700:147-174) |
| `get_counterpart_contact(event)` | A | TENANT_VISIT: only the tenant ↔ host (never the owner of an agent visit). OWNER_MEETING: owner ↔ broker | Returns **no row** if CANCELLED, `unlock_at` null, `now() < unlock_at`, a block exists either way, or the counterpart is deleted. Otherwise `{unlocked, unlock_at, role, first, last, phone, email}` | `NOT_FOUND`, `ACCOUNT_*` (M1700:123-145) |
| `my_calendar(from = now−30d, to = now+90d)` | U | — | Events where the caller is owner, broker or tenant. For an agent on a TENANT_VISIT before unlock: summary "You with a tenant", tenant name null | (M1300:140) |

### 6.1 Unlock computation

| Piece | Definition | Src |
|---|---|---|
| `unlock_at` | `set_unlock_at()` BEFORE INSERT/UPDATE OF the time column: `time − cfg.unlock_hours` (= 4 h). Reservations always; events when `scheduled_datetime` is not null | M0400:51-61, M0500:32 |
| Access gate (contact) | `status <> CANCELLED AND unlock_at IS NOT NULL AND now() >= unlock_at`. Never reads the flag | M1700:140 |
| `event_unlocked(e)` | `unlocked_4hr_flag OR (status <> CANCELLED AND now() >= unlock_at)` (not definer) | M1300:90 |
| `tenant_unlocked_for_broker(lead, broker)` | an event on the lead for that broker with `event_unlocked` | M1300:94 |
| `thread_unlocked(thread)` | an event matching the thread's lead or reservation, not CANCELLED, `now() >= unlock_at` | M1400:60 |
| `tenant_hidden_from_viewer(tenant)` | viewer was offered a TENANT_LEAD from this tenant, and no lead they hold has unlocked. Filters `profile_cards` | M1300:233-247 |

`unlock_event(event)` (M1700:98-116) is idempotent. It runs `UPDATE … SET unlocked_4hr_flag = true, status = UNLOCKED (if DRAFT/SCHEDULED) WHERE NOT flag AND status <> CANCELLED AND unlock_at <= now() RETURNING` and returns false if no row comes back. The reservation moves REQUESTED/AGENT_ASSIGNED/SCHEDULED → UNLOCKED (REQUESTED is included since 1700, for Without-Broker visits the owner never confirmed). `CONTACT_UNLOCKED` goes to the host and to `coalesce(tenant_id, owner_id)`.

`process_calendar()` (M0500:61-82), cron every minute:
1. `FOR r IN SELECT id … WHERE NOT unlocked_4hr_flag AND status IN (DRAFT, SCHEDULED) AND unlock_at <= now() FOR UPDATE SKIP LOCKED` → `unlock_event`. DRAFT TENANT_VISITs carry a time, so they unlock even if never confirmed. OWNER_MEETING drafts have no time and wait for scheduling.
2. `UPDATE … SET status = HANDED_OFF_OFFLINE WHERE status = UNLOCKED AND scheduled_datetime <= now() RETURNING` → the reservation UNLOCKED → HANDED_OFF_OFFLINE, then `refresh_broker_metrics(broker)`.
3. Returns `{unlocked, handed_off}`.

## 7. Messaging & moderation

| Table | Key columns / constraints | Src |
|---|---|---|
| `threads` | `listing_id`, `participant_a ≠ participant_b`, `lead_id?`, `reservation_id?`, `last_message_at`. Created only by `accept_lead` and Without-Broker `reserve_visit` | M0600:8-23 |
| `messages` | `sender_id`, `body` CHECK `≤4000 AND (≥1 OR attachment_path)`, `attachment_path/name(≤200)/type ∈ {jpeg, png, webp, pdf}`, `read_at`; `replica identity full` | M0600:25-35, M1400:88-93,134 |
| `blocks` | PK `(blocker_id, blocked_id)`, CHECK different; RLS: blocker reads own | M0400:123, M0700:94 |
| `reports` | `reporter_id`, `thread_id?/listing_id?/reported_user_id?` (CHECK ≥1), `reason`, `details ≤2000`, `status`, `reviewed_by` | M0700:5-18 |

**`messages_before_insert`** (BEFORE INSERT, M1500:182-207) applies these steps in order:
1. Force `sender_id = auth.uid()`, `read_at = null`, `created_at = now()`.
2. Refuse when the sender isn't a participant (`NOT_A_PARTICIPANT`), a block exists either way (`BLOCKED`), the sender is suspended or deleted (`ACCOUNT_SUSPENDED`), the recipient is deleted (`RECIPIENT_DELETED`), the listing is RENTED/INACTIVE (`LISTING_UNAVAILABLE`), or `attachment_path` isn't `LIKE '<thread_id>/%'` (`INVALID_ATTACHMENT`).
3. If `NOT thread_unlocked`, `body` and `attachment_name` go through `mask_contact`. This is **persisted, so it is irreversible**.
4. Bump `threads.last_message_at`.

**`messages_after_insert`** (AFTER INSERT, M1400:121-131) sends `NEW_MESSAGE` → the other participant.

### 7.1 Algorithm: `mask_contact(text)` (M1400:38-58, plpgsql immutable)

Replacement token: `•••• (shared 4 hours before your visit)`.

| Pass | Pattern | Rule |
|---|---|---|
| 1 e-mail | `[A-Za-z0-9._%+-]+\s*@\s*[A-Za-z0-9-]+((\.\|\s+\.\s+)[A-Za-z0-9-]+)*(\.\|\s+\.\s+)[A-Za-z]{2,}\M` (g) | Plain or spaced dots on both sides. A trailing sentence dot is kept |
| 2 obfuscated e-mail | `[A-Za-z0-9._%+-]+\s*[\[(]\s*at\s*[\])]\s*[A-Za-z0-9-]+\s*[\[(]\s*dot\s*[\])]\s*[A-Za-z]{2,}` (gi) | `name [at] gmail [dot] com` and `(at)/(dot)` |
| 3 phone candidates | `(\+?\(?\d[\d\s().\-–]{6,}\d\)?)` (g) | Count the digits in each match. Mask if **≥10 digits**, or **8–9 digits and not date-like** (`^\s*\d{1,4}[-./]\d{1,2}[-./]\d{1,4}\s*$`). This covers +91/91/0 prefixes, spaces, dashes, dots and brackets |

| RPC | Gate | Behaviour | Errors |
|---|---|---|---|
| `my_threads()` | U (sql) | Rows with counterpart (agent sees "Tenant", no initial or avatar, until `tenant_unlocked_for_broker`), role label, last message (📎 for attachments), unread count, `blocked`, `blocked_by_me`, `unlocked`, `counterpart_deleted` | (M1500:149-180) |
| `mark_thread_read(thread)` | U (sql) | Sets `read_at` on the other side's unread rows if the caller is a participant | (M0600:71) |
| `block_user(user)` | U | Not self; the user exists; upsert the block. If the caller is the **tenant** of a lead whose current PENDING attempt belongs to the blocked agent: lock it `FOR UPDATE OF la` → REJECTED `blocked by tenant` → `dispatch_next_attempt` | `AUTH_REQUIRED`, `CANNOT_BLOCK_SELF`, `NOT_FOUND` (M1400:171-188) |
| `unblock_user(user)` · `my_blocked_users()` | U (sql) | Delete own block · list with the role from the shared thread, else role priority | (M0700:32, M1500:33) |
| `submit_report(reason, details?, thread?, listing?, user?)` | A | With a thread: must be a participant, and the counterpart and listing are derived from it. Without one, the ids are taken as given | `NOT_FOUND`, `ACCOUNT_*`; `REPORT_SUBMITTED` → admins (M1700:176) |
| `admin_reports(status?)` · `admin_set_report_status(report, status)` | R(admin) | Queue with the last 6 messages; arbitrary status set with `reviewed_by` | (M1400:191, M0700:61) |
| `admin_suspend_user(user, bool, report?)` | R(admin) | Not self. Sets/clears `suspended_at` and `broker_profiles.suspended`. On suspend: creator UNAVAILABLE; PENDING attempts → REJECTED `agent suspended` + re-dispatch; current PENDING creator offers → REJECTED `creator suspended` + `dispatch_creator`; report → ACTIONED | `CANNOT_SUSPEND_SELF`, `NOT_FOUND` (M1700:209-233) |

## 8. Notifications

`notifications` (M0100:129, M0900:44, M1700:267) columns `user_id`, `type`, `payload`, `read_at`, `emailed_at` (claim marker), `send_attempts`; idx `(user_id, created_at desc)`. `notification_prefs` (M0100:155) columns `messages_whatsapp` (true), `account_email` (CHECK true), `updates_whatsapp`, `updates_email`.

| Function | Gate | Behaviour |
|---|---|---|
| `notify(user, type, payload)` / `notify_admins(type, payload)` | — | Insert one row / one row per admin (M0100:140-147) |
| `mark_notifications_read(ids?)` | U | Own unread → read (all if ids is null) (M0100:149) |
| `my_notification_summary()` | U | Unread count excluding `NEW_MESSAGE` (M1500:212) |
| `claim_notifications_for_email(limit=100)` | service_role | See below (M1700:270-284) |
| `release_notification_claim(id)` | service_role | `emailed_at = null` (M1700:287) |

**Claim / release / retry**:
- **Claim** is one statement: `UPDATE notifications SET emailed_at = now(), send_attempts += 1 WHERE id IN (SELECT id … WHERE emailed_at IS NULL AND send_attempts < 5 AND created_at > now()−1 day ORDER BY created_at LIMIT p FOR UPDATE SKIP LOCKED) RETURNING …`. It joins the profile and prefs and filters out `is_deleted` recipients (their rows stay claimed).
- **Edge Function** (EF:57-99) requires `Authorization == Bearer SERVICE_ROLE_KEY` (403 otherwise), claims rows, and looks up `TEMPLATES` (21 types; unknown types are skipped). It sends e-mail when `tpl.email !== false && (category = account || (updates && updates_email))`, and WhatsApp when `updates ? updates_whatsapp : messages_whatsapp`.
- **Retry**: if the e-mail fails (non-2xx or exception), the function calls `release_notification_claim` and `continue`s, skipping WhatsApp so a retry never double-sends it. That gives ≤5 tries within 1 day. WhatsApp failures aren't retried.
- Without `RESEND_API_KEY`, e-mail is a dry-run log that counts as sent. Without the WhatsApp env, WhatsApp is a masked-number log. The function returns `{claimed, emailed, whatsapped}`.

| Type | Recipient | Emitted by |
|---|---|---|
| `REQUEST_OFFERED` / `REQUEST_UNASSIGNED` / `REQUEST_CANCELLED` | creator / admins / creator | `dispatch_creator`, `admin_assign_creator` / `dispatch_creator` / `owner_requests_cancelled` trigger (M1800) |
| `CREATOR_ASSIGNED`, `LISTING_PUBLISHED`, `LISTING_DEACTIVATED` | owner | `creator_respond`, `creator_submit`, `admin_set_listing_inactive` |
| `LEAD_OFFERED` / `LEAD_UNASSIGNED` / `RESERVATION_UNASSIGNED` | agent / admins / tenant | `dispatch_next_attempt`, `admin_assign_lead` |
| `AGENT_ASSIGNED` / `AGENT_ASSIGNED_TO_LISTING` | tenant / owner | `accept_lead` |
| `VISIT_REQUESTED` / `VISIT_SCHEDULED` / `VISIT_CANCELLED` | owner / tenant+owner / agent+owner+tenant | `reserve_visit` / `schedule_visit` / `cancel_reservation`, `delete_my_account` |
| `CONTACT_UNLOCKED` | host + tenant-or-owner | `unlock_event` |
| `LISTING_NO_LONGER_AVAILABLE` | tenant | `close_listing_pipeline` |
| `WALLET_CREDITED` / `TOPUP_REJECTED` / `TOPUP_REQUESTED` | agent / agent / admins | wallet RPCs |
| `REPORT_SUBMITTED` / `NEW_MESSAGE` | admins / participant | `submit_report` / `messages_after_insert` (`messages` category, no e-mail) |

## 9. Account lifecycle: `delete_my_account()` (M1500:59-133)

Gate U, `search_path public, auth`. **Idempotent**: returns immediately if the caller is already `is_deleted`.

| Role facet | Effect |
|---|---|
| Tenant | For each open reservation: `cancel_reservation`. Inside the unlock window that raises, and the fallback does it directly: reservation, DRAFT/SCHEDULED/UNLOCKED events → CANCELLED, PENDING attempts → EXPIRED, open leads → CANCELLED (M1500:67-79) |
| Owner | PUBLISHED listings → INACTIVE + `close_listing_pipeline`. PENDING offers on open requests → EXPIRED; open requests → CANCELLED (M1500:82-90) |
| Agent | PENDING attempts → REJECTED `account deleted` + re-dispatch. Own DRAFT/SCHEDULED events with `NOT event_unlocked` → CANCELLED, the reservation → CANCELLED, `VISIT_CANCELLED` (reason `agent_left`) → tenant and owner, ACCEPTED lead → CANCELLED. The wallet is untouched (M1500:93-107) |
| Creator | UNAVAILABLE. PENDING offers and ACCEPTED-unsubmitted jobs on open requests → REJECTED; the request → DISPATCHING + `dispatch_creator`. A replacement creator inherits the draft via the `creator_assignments_accepted` trigger (M1500:110-117) |
| Personal data | Delete own favourites, own blocks (as blocker) and own notifications. All prefs off. Profile → `Deleted user`, contacts, verification, avatar and DOB nulled, `is_deleted` (M1500:120-126) |
| Auth | `auth.users.banned_until = now()+100 years`, `raw_user_meta_data = {}`; delete `auth.refresh_tokens` and `auth.sessions` (M1500:130-132). `handle_user_contact_update` skips deleted rows (M1500:136-144) |

## 10. Triggers

| Trigger | Table · timing | Function · purpose | Src |
|---|---|---|---|
| `on_auth_user_created` | auth.users · AFTER INSERT | `handle_new_user`: profile (from metadata), `tenant` role, prefs | M0100:169-182 |
| `on_auth_user_contact_updated` | auth.users · AFTER UPDATE OF email, phone, *_confirmed_at | `handle_user_contact_update`: mirror contacts unless deleted | M0100:194, M1500:136 |
| `visit_reservations_unlock` | visit_reservations · BEFORE INSERT/UPDATE OF reserved_visit_datetime | `set_unlock_at` | M0400:60 |
| `calendar_events_unlock` | calendar_events · BEFORE INSERT/UPDATE OF scheduled_datetime | `set_unlock_at` | M0500:32 |
| `listing_media_checklist`, `rooms_checklist` | listing_media, rooms · AFTER INSERT/DELETE | `on_media_change` → `refresh_creator_checklist` | M0300:152-155 |
| `messages_mask` | messages · BEFORE INSERT | `messages_before_insert` (§7) | M0600:68, M1500:182 |
| `messages_notify` | messages · AFTER INSERT | `messages_after_insert` → `NEW_MESSAGE` | M1400:130-131 |
| `creator_assignments_request_open` | creator_assignments · BEFORE UPDATE WHEN old and new are ACCEPTED | `guard_cancelled_request` → `REQUEST_CANCELLED` (blocks every creator task on a cancelled request) | M1700:41-52 |
| `listings_request_open` | listings · BEFORE INSERT WHEN request_id is not null | `guard_cancelled_request` (no new draft for a cancelled request) | M1700:53-55 |
| `creator_assignments_accepted` | creator_assignments · AFTER UPDATE OF decision WHEN PENDING→ACCEPTED | `on_assignment_accepted`: the DRAFT's `creator_id` → new creator + checklist refresh | M1700:59-69 |
| `*_touch` (19 tables) | BEFORE UPDATE | `touch_updated_at` | M0100:36 et al. |

## 11. Cron jobs

| Job | Schedule | Function | Idempotency guard |
|---|---|---|---|
| `dwello-expire-and-advance` | `* * * * *` | `expire_and_advance()` | SKIP LOCKED + `decision='PENDING'` re-check; dispatcher lead lock; `one_pending_per_lead` (M1000:7) |
| `dwello-expire-creator-offers` | `* * * * *` | `expire_creator_assignments()` | SKIP LOCKED + PENDING re-check; re-dispatches only if the row is still current and the request is DISPATCHING (M1000:8, M0200:245-265) |
| `dwello-process-calendar` | `* * * * *` | `process_calendar()` | SKIP LOCKED + `unlocked_4hr_flag`; handoff `WHERE status='UNLOCKED'` (M1000:11) |
| `dwello-send-notifications` | `* * * * *` | `net.http_post` to the Vault URL | Runs only if both Vault secrets exist; atomic claim (M1600:15-23) |

## 12. State machines

```mermaid
stateDiagram-v2
  direction LR
  state "owner_requests" as OR {
    [*] --> SUBMITTED: submit_owner_request
    SUBMITTED --> DISPATCHING: dispatch_creator found
    SUBMITTED --> UNASSIGNED: none eligible
    DISPATCHING --> DISPATCHING: reject / expiry → next creator
    DISPATCHING --> UNASSIGNED: none left
    UNASSIGNED --> DISPATCHING: admin_assign_creator
    DISPATCHING --> CREATOR_ASSIGNED: creator_respond(accept)
    CREATOR_ASSIGNED --> DISPATCHING: creator deleted account
    CREATOR_ASSIGNED --> ONSITE_DONE: creator_submit
    ONSITE_DONE --> PUBLISHED: same txn
    SUBMITTED --> CANCELLED
    DISPATCHING --> CANCELLED
    CREATOR_ASSIGNED --> CANCELLED: cancel_owner_request / owner deleted
    UNASSIGNED --> CANCELLED
  }
```

```mermaid
stateDiagram-v2
  direction LR
  state "creator_assignments.decision" as CA {
    [*] --> PENDING: dispatch / admin_assign_creator
    PENDING --> ACCEPTED: creator_respond (before deadline)
    PENDING --> REJECTED: creator_respond / suspended / creator deleted
    PENDING --> EXPIRED: cron / cancel / owner deleted
    ACCEPTED --> REJECTED: creator deleted before submit
  }
  state "lead_attempts.decision" as LA {
    [*] --> P: dispatch_next_attempt / admin_assign_lead
    P --> A: accept_lead
    P --> R: reject_lead / blocked by tenant / suspended / deleted
    P --> E: expire_and_advance / cancel_reservation / close_listing_pipeline
  }
  state "calendar_events.status" as CE {
    [*] --> DRAFT: accept_lead / reserve_visit (W/O-Broker)
    DRAFT --> SCHEDULED: schedule_visit
    SCHEDULED --> SCHEDULED: reschedule
    DRAFT --> UNLOCKED: unlock_event (TENANT_VISIT has a time)
    SCHEDULED --> UNLOCKED: unlock_event
    UNLOCKED --> HANDED_OFF_OFFLINE: process_calendar
    DRAFT --> CANCELLED: cancel / pipeline / agent deleted
    SCHEDULED --> CANCELLED
    UNLOCKED --> CANCELLED: tenant deleted (fallback only)
  }
```
(P/A/R/E = PENDING/ACCEPTED/REJECTED/EXPIRED. State ids are global per diagram, so composites in one diagram never share a state name.)

```mermaid
stateDiagram-v2
  direction LR
  state "listings.status" as L {
    [*] --> DRAFT: creator_save_listing
    DRAFT --> PUBLISHED: creator_submit
    DRAFT --> INACTIVE: request cancelled (trigger)
    PUBLISHED --> RENTED: owner
    PUBLISHED --> INACTIVE: owner / owner deleted / admin takedown
    RENTED --> PUBLISHED: owner (not if taken_down_at)
    INACTIVE --> PUBLISHED: owner (not if taken_down_at)
    RENTED --> INACTIVE: owner / admin takedown
  }
  state "reports.status" as RP {
    [*] --> OPEN: submit_report
    OPEN --> REVIEWED: admin_set_report_status
    OPEN --> ACTIONED: set_listing_inactive / suspend_user (p_report)
    REVIEWED --> ACTIONED
  }
```

```mermaid
stateDiagram-v2
  direction LR
  state "visit_reservations.status" as VR {
    [*] --> REQUESTED: reserve_visit
    REQUESTED --> FINDING_AGENT: With-Broker (same txn)
    FINDING_AGENT --> UNASSIGNED: no eligible agent
    UNASSIGNED --> FINDING_AGENT: admin_assign_lead
    FINDING_AGENT --> AGENT_ASSIGNED: accept_lead
    AGENT_ASSIGNED --> SCHEDULED: schedule_visit
    REQUESTED --> SCHEDULED: owner schedule_visit (Without-Broker)
    REQUESTED --> UNLOCKED: unlock_event (unconfirmed W/O-Broker)
    AGENT_ASSIGNED --> UNLOCKED: unlock_event
    SCHEDULED --> UNLOCKED: unlock_event
    UNLOCKED --> HANDED_OFF_OFFLINE: process_calendar (visit time)
    REQUESTED --> CANCELLED: cancel before unlock_at / pipeline close / delete
    FINDING_AGENT --> CANCELLED
    AGENT_ASSIGNED --> CANCELLED
    SCHEDULED --> CANCELLED
    UNASSIGNED --> CANCELLED
  }
```

```mermaid
stateDiagram-v2
  direction LR
  state "leads.status" as LD {
    [*] --> DISPATCHING: create_lead
    DISPATCHING --> ACCEPTED: accept_lead
    DISPATCHING --> UNASSIGNED: no eligible agent
    UNASSIGNED --> DISPATCHING: admin_assign_lead
    DISPATCHING --> CANCELLED: cancel_reservation / close_listing_pipeline
    UNASSIGNED --> CANCELLED
    ACCEPTED --> CANCELLED: agent deleted account
  }
```

## 13. Sequences

### 13.1 Publish → HOUSE_OWNER_LEAD

```mermaid
sequenceDiagram
  participant C as Creator
  participant DB as Postgres
  participant A as Agent
  participant O as Owner
  C->>DB: creator_submit(asg)
  DB->>DB: lock assignment · refresh_creator_checklist (5/5 or CHECKLIST_INCOMPLETE)
  DB->>DB: submitted_at · request ONSITE_DONE→PUBLISHED · listing DRAFT→PUBLISHED
  DB-->>O: notify LISTING_PUBLISHED
  alt broker_preference = WITH_BROKER
    DB->>DB: create_lead(HOUSE_OWNER_LEAD) → dispatch_next_attempt (rank, lock lead)
    DB-->>A: notify LEAD_OFFERED (deadline = now + window)
    A->>DB: accept_lead(attempt, key)
    DB->>DB: DEBIT · assigned_broker_id · owner↔agent thread · OWNER_MEETING DRAFT
    DB-->>O: AGENT_ASSIGNED_TO_LISTING
    A->>DB: schedule_visit(meeting, ts ≥ now+1h)
  end
```

### 13.2 Reserve → dispatch → accept → schedule → unlock → handoff

```mermaid
sequenceDiagram
  participant T as Tenant
  participant DB as Postgres (RPC)
  participant J as pg_cron
  participant A as Agent
  participant O as Owner
  T->>DB: reserve_visit(listing, slot)
  DB->>DB: REQUESTED→FINDING_AGENT · create_lead(TENANT_LEAD) · dispatch_next_attempt
  DB-->>A: LEAD_OFFERED
  opt no response before deadline
    J->>DB: expire_and_advance → EXPIRED · next agent (or UNASSIGNED + admins)
  end
  A->>DB: accept_lead(attempt, key)
  DB->>DB: lock attempt→lead→wallet · DEBIT · thread · TENANT_VISIT DRAFT · AGENT_ASSIGNED
  DB-->>T: AGENT_ASSIGNED
  A->>DB: schedule_visit(event, ts)
  DB-->>T: VISIT_SCHEDULED
  DB-->>O: VISIT_SCHEDULED (visitor_summary, no contacts)
  Note over DB: unlock_at = ts − 4h (trigger)
  T->>DB: get_counterpart_contact → no row (before unlock_at)
  J->>DB: process_calendar → unlock_event (flag, UNLOCKED)
  DB-->>A: CONTACT_UNLOCKED
  DB-->>T: CONTACT_UNLOCKED
  T->>DB: get_counterpart_contact → name, phone, email
  J->>DB: process_calendar (ts passed) → HANDED_OFF_OFFLINE · refresh_broker_metrics
```

### 13.3 Notification fan-out

```mermaid
sequenceDiagram
  participant R as RPC / trigger
  participant N as notifications
  participant RT as Realtime
  participant J as pg_cron + pg_net
  participant E as send-notifications
  participant M as Resend / WhatsApp
  R->>N: notify() INSERT
  N-->>RT: INSERT (RLS user_id = auth.uid()) → bell / toast
  J->>J: read Vault url + key (no-op if missing)
  J->>E: POST /send-notifications (Bearer service key)
  E->>N: claim_notifications_for_email(100) (emailed_at, send_attempts+1, SKIP LOCKED)
  loop each claimed row with a template
    E->>M: e-mail (account / updates+pref)
    alt e-mail failed
      E->>N: release_notification_claim(id) (retried next minute, ≤5 tries within 1 day)
    else ok
      E->>M: WhatsApp if pref (stub without env)
    end
  end
  E-->>J: {claimed, emailed, whatsapped}
```

## 14. Error-code catalogue

| Code | Raised by |
|---|---|
| `AUTH_REQUIRED` (28000) | `require_role`, `require_active_user`, U-gated RPCs |
| `ROLE_REQUIRED:<role>` · `ROLE_NOT_SELF_SERVE` | `require_role`, `set_active_mode` · `choose_listing_role` |
| `ACCOUNT_DELETED` · `ACCOUNT_SUSPENDED` (42501) | role/active gates, `update_legal_name`; the message trigger (suspended or deleted sender) |
| `NAME_REQUIRED`, `MUST_BE_18`, `INVALID_NAME` | `complete_signup`, `update_legal_name` |
| `NOT_FOUND` | ownership/visibility failures across RPCs (deliberately the same code as "doesn't exist") |
| `INVALID_STATE:<status>` · `NOT_PENDING` · `NOT_ALLOWED` · `NOT_DRAFT` | state guards (requests, leads, events, reservations) · creator offers, top-ups · creator tasks · draft patches |
| `ONSITE_TOO_SOON`, `AVAILABLE_FROM_IN_PAST`, `BHK_REQUIRED` | `submit_owner_request` |
| `OFFER_EXPIRED`, `INVALID_SLOTS[:k]`, `LOCALITIES_REQUIRED`, `VERIFICATION_CHECKS_REQUIRED`, `NOTES_REQUIRED`, `ADDRESS_REQUIRED`, `PIN_OUTSIDE_INDIA`, `ROOMS_ONLY_FOR_SHARED`, `HIGHLIGHTS_MUST_NOT_REFERENCE_REVIEWS`, `CHECKLIST_INCOMPLETE:<task>`, `NOT_A_CREATOR` | creator RPCs, `admin_assign_creator` |
| `REQUEST_CANCELLED` (42501) | `guard_cancelled_request` triggers |
| `NOT_PUBLISHED_YET`, `INVALID_STATUS`, `LISTING_TAKEN_DOWN` | `owner_set_listing_status` |
| `SLOT_TOO_SOON`, `SLOT_TOO_FAR`, `SLOT_INVALID` | `validate_visit_slot`; `SLOT_TOO_SOON` also from `schedule_visit` (owner meeting) |
| `LISTING_UNAVAILABLE`, `CANNOT_RESERVE_OWN_LISTING`, `ROOM_REQUIRED`, `ROOM_NOT_APPLICABLE`, `ALREADY_RESERVED`, `CANCEL_WINDOW_CLOSED` | `reserve_visit`, `cancel_reservation`; `LISTING_UNAVAILABLE` also from the message trigger |
| `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_CONFLICT`, `NOT_CURRENT_ATTEMPT`, `LEAD_EXPIRED`, `BROKER_SUSPENDED`, `INSUFFICIENT_BALANCE`, `NOT_A_BROKER` | `accept_lead`, `reject_lead`, `admin_assign_lead`, `admin_correct_wallet` |
| `BLOCKED` | `reserve_visit` (Without-Broker), `accept_lead`, message trigger |
| `INVALID_PACK`, `TOPUP_ALREADY_PENDING`, `INVALID_AMOUNT`, `NOTE_REQUIRED` | wallet RPCs |
| `NOT_A_PARTICIPANT`, `RECIPIENT_DELETED`, `INVALID_ATTACHMENT` | `messages_before_insert` |
| `CANNOT_BLOCK_SELF`, `CANNOT_SUSPEND_SELF` | `block_user`, `admin_suspend_user` |
| Constraint SQLSTATEs (23505 unique, 23514 check) | Backstops: `visit_reservations_one_active`, `one_pending_per_lead`, `one_debit_per_lead`, `wallet_topup_one_pending`, `app_config` ranges, `balance ≥ 0` |
