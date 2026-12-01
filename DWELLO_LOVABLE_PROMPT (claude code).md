# Dwello Phase 1: Lovable Build Prompt

Source: BRD-DWELLO-P1-001 v6.0 (26 Nov 2026) + Figma export "Dwello v2" (55 frames, curated into 27 screen images `S01`–`S27`).

---

## How to use this file

1. **Create a new Lovable project** and connect **Supabase** (Lovable Cloud or your own Supabase project). The lead timers, token ledger and 4-hour unlock need a real backend. A frontend-only build cannot meet the BRD.
2. **Paste PART A** (everything between `=== PART A START ===` and `=== PART A END ===`) into the project's **Knowledge** (project settings). If you can't find a Knowledge field, send PART A as your first chat message and say "Acknowledge and wait for Phase 1."
3. **Send the PART B phase prompts one at a time**, in order. Attach only the screen images listed for that phase. Lovable allows at most **10 images per message**, and every phase below is within that limit (the most is 6). Don't attach images to the PART A message: Knowledge can't hold images, and 27 screens won't fit in one message anyway. Don't start the next phase until the current one works.
   - If a fix-up message needs a screen again, re-attach just that screen (still within 10).
   - Images per phase: P1 = 6 · P2 = 5 · P3 = 2 · P4 = 2 · P5a = 5 · P5b = 3 · P6a = 5 · P6b = 3 (27 unique screens; S11, S14 and S02 are reused).
4. After each phase, run the acceptance checks listed for it. If something is wrong, ask Lovable to fix that one thing before moving on.

Why phases: an app this size built from one giant message comes out shallow (mock buttons, missing state logic). Phasing keeps each build focused, and PART A in Knowledge keeps every phase consistent with the same rules.

---

=== PART A START ===

You are a senior full-stack engineer and product designer building **Dwello**, a residential rental platform for India, from scratch. You write production-quality React + TypeScript and design-faithful UI. You do not stub business logic with fake buttons. Every rule below is enforced in the database or server functions, not just hidden in the UI.

<stack>
- React 18 + TypeScript + Vite, Tailwind CSS, shadcn/ui, React Router, TanStack Query, react-hook-form + zod, date-fns (Asia/Kolkata timezone), lucide-react icons.
- Supabase: Postgres, Auth, Storage (photos/videos), Row Level Security on every table, Postgres functions (RPC) for all state transitions, Edge Functions for notifications, pg_cron for timed jobs, Realtime for lead inbox, chat and calendar.
- Currency formatting: Indian grouping via `Intl.NumberFormat('en-IN')`, e.g. ₹1,00,000, ₹35,000/month.
- Desktop-first (designs are 1280px wide), fully responsive down to 360px: the icon rail becomes a bottom tab bar on mobile and drawers become full-screen sheets.
</stack>

<product_summary>
Dwello Phase 1 (Rental Management):
1. A **property owner** submits a minimal request (no full listing form) and picks **With a Broker** or **Without a Broker**.
2. A **content creator** in that locality accepts the request, visits on-site, and completes 5 tasks: listing creation, verification, property photos & videos, area photos & videos, and collecting ₹1,500 from the owner.
3. The listing **publishes immediately**. There is no Dwello review/verification gate in Phase 1.
4. A **tenant** browses listings on the website (no calling feature anywhere) and **reserves a visit date & time** directly.
5. Dwello creates a lead and offers it **sequentially, one broker at a time**, ranked by performance metrics. Each broker has a **15–20 minute** window to accept or reject; timeout or rejection moves the lead to the next broker.
6. Accepting a lead **deducts tokens from the broker's prepaid wallet**.
7. The broker **schedules the visit in the calendar**; the owner sees who is coming and when.
8. **4 hours before the visit**, tenant and broker contact details unlock for each other. Everything after that happens offline.
</product_summary>

<personas_and_roles>
Roles live in a separate `user_roles` table (never on the profile row, never trusted from the client). A user can hold several roles.

| Role | How they get it | Home route |
|---|---|---|
| `tenant` | Default for every signed-up user | `/` |
| `owner` | Self-select "I'm the Owner" (screen S16/S19) | `/owner` |
| `broker` | Self-select "I'm an Agent" (S16/S19). In the UI, broker = "Agent" | `/broker` |
| `creator` | Assigned by admin only. Not offered in the public role picker | `/creator` |
| `admin` | Dwello ops/platform persona (BRD persona 5), assigned via database only | `/admin` |

"Switch to listing mode" in the profile menu (S14) toggles `profiles.active_mode` between `tenant` and the user's listing role (`owner` or `broker`). If the user has no listing role yet, it opens the role picker (S16).
</personas_and_roles>

<business_rules>
Implement every rule exactly. The IDs come from the BRD; reference them in code comments.

- **BR-001 No full self-serve owner listing.** Owners only fill the minimal intake form. Owners never edit listing content in Phase 1 (they can mark a listing Rented/Unavailable).
- **BR-002 ₹1,500 on-site payment.** Fixed ₹1,500 per property, paid by the owner to the creator on-site. Dwello only records it (amount, mode Cash/UPI, optional UPI reference, timestamp). There is no payment gateway. Store `platform_share_amount` as a nullable column for future splits, but don't enforce it.
- **BR-003 Creator availability & reassignment.** Creators set availability. A request is offered to one available creator in the locality at a time; rejection or no response within `creator_response_window_minutes` (config, default 60) moves it to the next available creator. If none are left, it goes to the admin "Unassigned requests" queue.
- **BR-004 Five mandatory creator deliverables.** The creator cannot submit until all 5 checklist items are complete (details in Phase 3).
- **BR-005 No Dwello verification gate.** On creator submission, the listing goes straight to `PUBLISHED`. No admin approval step exists.
- **BR-006 No calling feature.** No `tel:` links, no call buttons, no click-to-call anywhere in the product. Phone numbers are never sent to a client that isn't entitled to them (see BR-012). After unlock, numbers show as plain text with a Copy button.
- **BR-007 Two lead types.** `TENANT_LEAD` (created when a tenant reserves a visit on a With-Broker listing) and `HOUSE_OWNER_LEAD` (created when a With-Broker listing is published).
- **BR-008 Broker decision window.** Each dispatch attempt has `deadline = dispatched_at + broker_response_window_minutes` (config, default 15, admin-editable within 15–20; allow 1–5 only when `demo_mode = true` for testing). Reject or expiry advances to the next eligible broker.
- **BR-009 Performance metrics only, no reviews.** No ratings, stars or review text anywhere, for any persona. Ranking uses performance metrics (formula in `<lead_engine>`).
- **BR-010 Prepaid wallet / token deduction on acceptance.** Tokens are deducted only on Accept, for either lead type, at the cost set in config (`token_cost_tenant_lead`, `token_cost_house_owner_lead`, defaults 1 and 1). Brokers with insufficient balance are skipped during dispatch, and Accept is refused server-side if the balance is short.
- **BR-011 Calendar scheduling for the owner loop.** After accepting, the broker schedules the visit into the calendar. The owner sees the listing, the date/time, the broker's name, and the tenant's first name.
- **BR-012 4-hour pre-visit unlock.** `unlock_at = scheduled_datetime − 4 hours`. Before `unlock_at`, neither side can fetch the other's phone/email. At or after `unlock_at`, tenant sees broker name + phone; broker sees tenant name + phone. If the lead is accepted when the visit is already less than 4 hours away, unlock immediately.
- **BR-013 Offline handoff.** After unlock, the platform's job for that visit is done. Event status becomes `HANDED_OFF_OFFLINE`. No in-app deal, payment or agreement steps follow.
</business_rules>

<lead_engine>
All of this runs in Postgres functions (`security definer`, with explicit role checks). The client never decides who gets a lead.

**Eligibility** for a dispatch attempt: broker role active; serves the listing's locality (`broker_profiles.localities`); `wallet.balance >= token cost`; not already attempted for this lead; hasn't blocked and isn't blocked by the tenant; not suspended.

**Ranking:** `score = w_accept * acceptance_rate + w_speed * speed_score + w_complete * visit_completion_rate`, where:
- `acceptance_rate` = accepted ÷ dispatched, last 90 days
- `speed_score` = 1 − (avg response seconds ÷ window seconds)
- `visit_completion_rate` = visits reaching HANDED_OFF_OFFLINE ÷ accepted leads

Weights are admin-configurable (defaults 0.4 / 0.3 / 0.3). New brokers with fewer than 5 dispatches get a neutral 0.5 for each metric. Ties go to the broker with the oldest `last_assigned_at`. Metrics are visible to the broker on their dashboard and to admin. Never show them publicly.

**Tenant Lead preference:** if the listing already has an `assigned_broker_id` (from an accepted House/Owner Lead) and config `prefer_listing_broker = true` (default), offer that broker first, then fall back to the ranked sequence.

**Functions:**
- `create_lead(listing_id, lead_type, reservation_id?)` → creates the lead and its first dispatch attempt.
- `accept_lead(attempt_id, idempotency_key)` → in ONE transaction: `SELECT … FOR UPDATE` the attempt and the wallet; check the attempt is the lead's current attempt, `status = PENDING` and `now() < deadline`; check the balance; insert `wallet_transactions` (type DEBIT, a unique constraint on `(lead_id, type='DEBIT')` and a unique `idempotency_key`); decrement the balance; set the lead to `ACCEPTED` with `broker_id`; set `listing.assigned_broker_id` for House/Owner leads; create the chat thread and a draft calendar event. Calling it again with the same key returns the original result and never double-charges.
- `reject_lead(attempt_id, reason?)` → marks the attempt REJECTED and dispatches the next one.
- `expire_and_advance()` → pg_cron, every minute: expires attempts past their deadline and dispatches the next. It must be idempotent: guard on status so two runs never double-advance.
- When no eligible broker remains: lead status `UNASSIGNED`, it appears in the admin queue, admin can manually assign (tokens still deducted on the broker's accept).

**Timers in the UI** show a live countdown based on the server `deadline` (never a client-only timer). When it reaches 0, the card greys out and Accept is disabled; the server stays the source of truth.

**Unlock** is computed, not job-dependent: the RPC `get_counterpart_contact(event_id)` returns contact details only if `now() >= unlock_at` and the caller is the tenant or the broker on that event. A pg_cron job sends the unlock notification (in-app + email) and sets `unlocked_4hr_flag`. If the job is late, the RPC still unlocks on time.
</lead_engine>

<data_model>
Use these tables (snake_case, uuid PKs, `created_at`/`updated_at`). Add RLS policies so each persona sees only their own rows; admin sees all.

- `profiles`: id (= auth.users.id), first_name, last_name, date_of_birth, email, email_verified, phone, phone_verified, avatar_url, active_mode, is_deleted
- `user_roles`: user_id, role (enum tenant|owner|broker|creator|admin)
- `app_config`: single row: broker_response_window_minutes, creator_response_window_minutes, token_cost_tenant_lead, token_cost_house_owner_lead, ranking weights, prefer_listing_broker, unlock_hours (fixed 4, read-only in UI), onsite_fee_amount (1500), demo_mode
- `owner_requests`: id, owner_id, address_line, locality, city, pincode, lat, lng, property_type (HOME|FLAT|SHARED), bhk, available_from, preferred_onsite_datetime, broker_preference (WITH_BROKER|WITHOUT_BROKER), fee_amount (1500), collection_mode (ON_SITE_CREATOR), status (SUBMITTED|DISPATCHING|CREATOR_ASSIGNED|ONSITE_DONE|PUBLISHED|UNASSIGNED|CANCELLED)
- `creator_profiles`: user_id, localities[], availability_status (AVAILABLE|UNAVAILABLE), weekly_slots jsonb
- `creator_assignments`: id, request_id, creator_id, dispatched_at, deadline, decision (PENDING|ACCEPTED|REJECTED|EXPIRED), checklist jsonb {listing_created, verification_done, property_media_done, area_media_done, payment_collected}, payment_mode, payment_reference, payment_collected_at, verification_notes
- `listings`: id, request_id, creator_id, owner_id, assigned_broker_id, title (e.g. "The Paradise Palace"), display_type ("Home in Bangalore"), property_type, bhk, area_sqft, furnishing (Fully/Semi/Unfurnished), facing, parking, floor, total_floors, outdoor_spaces, building_amenities[], in_unit_amenities[], highlights jsonb [{title, description}] (the "In a glance" items, written by the creator), rent_monthly, security_deposit, maintenance_one_time, broker_fee_one_time, token_amount (display only), address, locality, city, lat, lng, broker_preference, verification_flag, status (PUBLISHED|RENTED|INACTIVE), published_at
- `rooms` (shared flats only): id, listing_id, name ("Master Bedroom 1"), rent_monthly, security_deposit, one_time_charge, amenities[], status
- `listing_media`: id, listing_id, room_id?, scope (PROPERTY|AREA), media_type (PHOTO|VIDEO), section ("Bedroom", "Kitchen", "Area"…), storage_path, sort_order
- `favourites`: user_id, listing_id, archived boolean
- `visit_reservations`: id, listing_id, room_id?, tenant_id, reserved_visit_datetime, unlock_at (generated: reserved − 4h, recomputed if rescheduled), status (REQUESTED|FINDING_AGENT|AGENT_ASSIGNED|SCHEDULED|UNLOCKED|HANDED_OFF_OFFLINE|CANCELLED|UNASSIGNED)
- `broker_profiles`: user_id, localities[], suspended, last_assigned_at, cached metrics
- `leads`: id, lead_type, listing_id, reservation_id?, broker_id?, status (DISPATCHING|ACCEPTED|UNASSIGNED|CANCELLED), current_attempt_id
- `lead_attempts`: id, lead_id, broker_id, rank_score, dispatched_at, deadline, decision (PENDING|ACCEPTED|REJECTED|EXPIRED), responded_at
- `wallets`: broker_id, balance (integer tokens, CHECK >= 0)
- `wallet_transactions`: id, broker_id, lead_id?, type (CREDIT|DEBIT), tokens, idempotency_key UNIQUE, note, created_by
- `calendar_events`: id, lead_id, listing_id, owner_id, broker_id, tenant_id?, event_type (TENANT_VISIT|OWNER_MEETING), scheduled_datetime, visitor_summary, owner_notified_flag, unlock_at, unlocked_4hr_flag, status (DRAFT|SCHEDULED|UNLOCKED|HANDED_OFF_OFFLINE|CANCELLED)
- `threads`: id, listing_id, participant_a, participant_b, lead_id?, reservation_id?
- `messages`: id, thread_id, sender_id, body, attachment_path?, created_at, read_at
- `blocks`: blocker_id, blocked_id
- `reports`: id, reporter_id, thread_id?, listing_id?, reported_user_id?, reason (SPAM|FAKE_LISTING|INAPPROPRIATE|OTHER), details, status (OPEN|REVIEWED|ACTIONED)
- `notification_prefs`: user_id, messages_whatsapp, account_email (always true, locked), updates_whatsapp, updates_email
- `notifications`: id, user_id, type, payload, read_at
</data_model>

<design_system>
Match the attached screens closely. Reference values taken from the designs:

- **Font:** Inter (closest match to the designs' grotesk). Headings 600 weight; body 400; sizes ~28 / 22 / 18 / 16 / 14 / 12. The "Dwello" wordmark on Settings pages is a bold serif (use "Fraunces" or "DM Serif Display").
- **Colors (CSS variables / Tailwind theme):** primary `#2354B0` (buttons, active rail item, search button, toggles, selected states); primary-soft `#E9F1FF` (selected radio cards, sent chat bubble, agent card header); surface-muted `#F4F8FC` (price breakdown rows); page-header band `#F2F2F2` (area behind the search bar on browse); text `#1A1A1A`; text-muted `#6B7280`; border `#E5E7EB`; danger `#D92D20` ("Delete my account"); success pill green (Contacted); info pill blue (Visit Scheduled); neutral pill grey (No longer available); teal notice box `#E8F7F4` bg / `#7CCFC0` border / `#1F7A6A` text ("Looks like this home has found a tenant").
- **Shape:** primary buttons are fully rounded pills; cards 12px radius; listing images 10–12px radius; inputs 10px radius with a 1px border; modals 16px radius, white, centered on a 40% black overlay.
- **App shell (tenant/owner/broker):** a fixed left **icon rail** ~64px wide: logo (shield mark) at top, then Home, Favourites (heart), Messages (chat bubble), Calendar, Map; avatar at the bottom; the active item is a filled `#2354B0` rounded square with a white icon. A decorative potted-plant illustration sits at the bottom-left. Favourites and Messages open as ~400px **left drawers** over the content (S03, S04); chat opens in the same drawer (S07–S10).
- **Settings shell:** no rail; top bar with "Dwello" wordmark and breadcrumb "Home > Account settings"; left nav (Personal information, Notifications, Blocked users, Help & support) with the active item underlined (S20–S27).
- **Listing card (S01, S14):** image (aspect ~4:3), title ("Home in Bangalore"), heart icon right-aligned, price "₹35,000/month", meta line "2 BHK · 1,200 sq.ft · Fully furnished". 4-column grid on desktop.
- **Illustrations:** snow-globe house (empty chat), mailbox (empty states), owner/agent characters (role picker). Use tasteful placeholder illustrations in the same flat-3D style; keep the slot sizes from the designs.
- Use the real Unsplash-style interior photos in seed data so the grid looks like S01.
- **Accessibility:** visible focus rings, 44px touch targets on mobile, aria-labels on icon-only buttons, color is never the only status signal (pills carry text).
</design_system>

<design_conflicts_resolved>
The designs and the BRD disagree in places. Follow these resolutions; the BRD wins on business behavior and the designs win on look and feel.

1. **Primary CTA.** The listing price card shows "Message Agent" (S11, S12), but the BRD's core tenant action is *reserve a visit*. → The price-card primary button is **"Reserve a visit"** (same pill style and position). It opens a date + time-slot picker that reuses the calendar from S02. "Message agent" appears as a secondary outline button **only after** a thread exists for this tenant and listing.
2. **When chat opens.** The designs show tenant↔owner/agent chat, but the BRD routes leads through brokers who pay tokens and keeps contact locked until T−4h. → A thread is created only when (a) a broker accepts the tenant's lead (tenant↔broker), or (b) a tenant reserves on a Without-Broker listing (tenant↔owner). Before unlock, phone numbers and email addresses typed into chat are masked server-side as "•••• (shared 4 hours before your visit)".
3. **"Meet your Agent" card (S11).** No broker is known until one accepts. → Show the card with the assigned broker's name, area and performance-style stats (active properties, typical reply time, years on Dwello, properties handled) only when the listing has an `assigned_broker_id` or the tenant's lead is accepted. Otherwise show "An agent is assigned once you reserve a visit."
4. **"Dwello verified" (S11, "Things to know").** The BRD has no Dwello verification gate in Phase 1. → Rename to **"Verified on-site"**: "A Dwello content creator visited this property and verified its details in person." Only show it when `verification_flag = true`. Change "This listing's location is verified" the same way.
5. **Review-sounding copy.** "Guests highlight how clean and well-maintained…" implies reviews (BR-009 forbids them). → "In a glance" items are creator-written highlights. Seed copy must not reference guests, ratings or reviews.
6. **Search bar.** Early frames show Where / Budget / When / **Who (Add guests)**; later frames (S02) show **Where / Budget / Move-in date**. → Use the 3-field version; there is no guest count.
7. **Tenant "Token amount" (S09), "Token & cancellation" (S11) and "Broker fee".** These aren't in the BRD, and "token" collides with broker wallet tokens. → Show token amount, broker fee, security and maintenance as **display-only listing facts** entered by the creator. There is no tenant payment in Phase 1. In code, name broker wallet units `wallet_tokens` and the tenant figure `booking_token_amount` so they never mix.
8. **Placeholder copy.** "Rent out your property with Ellie / or find a home with Carl" (S06) → "Rent out your property with Dwello / or find a home". "Rahul · Host" (S24) → the signed-up user's own name and active role.
9. **"Relationship Manager support" (S11).** There is no RM persona in the BRD. → Keep the block as static copy pointing to support@dwello.in, with no RM functionality.
10. **Screens with no design** (owner intake, creator app, broker lead inbox/wallet/calendar, owner calendar, reservation flow, admin console): design them in the same visual language: same rail, cards, pills, table rows (S09 "Details" table style), modals and colors.
</design_conflicts_resolved>

<screen_inventory>
Design screens are attached a few at a time, in the phase where they're needed (max 10 images per message), so most screens below won't be visible in a given message. When a screen is referenced but not attached, build from this description and reuse the components and tokens already built in earlier phases; don't invent a new visual style. When a screen is attached, match it closely.

What each screen defines:

- S01 home browse grid: rail, search bar, filter chips (Filters, Home, Flat, Shared, Family, Parking, Nearby metro), 4-col listing grid
- S02 search dropdowns: Where (Nearby location + recent places), Budget ("I am flexible with budget", presets ₹5,000–₹15,000 / ₹15,000–₹25,000 / ₹25,000–₹55,000, dual-handle custom range ₹5,000–₹2,00,000), Move-in date (month calendar, past dates greyed, today in blue text, selected in a grey circle), active-field states with ✕ clear
- S03 favourites drawer: horizontal cards with status pills (Contacted, Visit Scheduled, No longer available) and a collapsible "Archived" group
- S04 messages drawer: search, thread rows (avatar over listing thumbnail, name, last message, unread count badge, listing name, relative time)
- S05 "Choose your room" modal (shared flats): room tabs on the left, photos, price breakdown chips, amenities chips, Cancel / Select; room radio cards along the bottom
- S06 sign-up page: split layout, Google / Email buttons, hero image right
- S07 chat empty state; S08 chat thread with ⋯ menu (View Details, Report); S09 chat listing-details panel (Details table + Payment Details); S10 chat with the teal "found a tenant" notice
- S11 property detail: gallery (1 large + 2 stacked + 1 tall, "Show all photos"), title, Share, Mark as favourite, In a glance, sticky price card (All in monthly cost, Rent / Security / Maintenance / Broker fee), Property details table, What this place offers + Show all amenities, map "Where you'll be", Meet your Agent, Things to know (3 columns), More stays nearby carousel
- S12 property detail, shared variant: "Choose your room" radio cards above In a glance; the price card updates with the selected room
- S13 photo tour: full-screen page, sections by room ("Bedroom", …) with a 1 large + 2 small grid per section; add an "Area" section for area media and play videos inline
- S14 components: card variants, Status Pill, profile menu ("Currently in · name · role", Switch to listing mode, Settings, Log out), mailbox illustration
- S15 auth: "Log in or sign up" modal (phone number or email → Continue, OR, Continue with Google, Continue with Apple), "Confirm it's you" OTP with "Didn't get it? Send a new code" + "New code sent" toast, "Let's create your account" (first name, last name, date of birth, terms text, Agree and continue)
- S16 role picker modal; S19 role picker full page (I'm the Owner / I'm an Agent cards; Join as Owner / Join as Agent)
- S17 report flow (reason radios → "Tell us more" textarea → Submit report); S18 block flow (menu with Block, confirm modal, "You've blocked this person" banner)
- S20–S23 personal information: avatar Change, Legal name (inline edit, "Make sure this matches the name on your government ID"), Email and Phone (inline edit, Send verification code, 6-digit OTP, Resend, Save/Cancel), Update password row, Delete my account (red)
- S24 delete account confirm (Go back / Continue); S25 notifications (Messages → WhatsApp; Account & security → Email, always on and locked; Dwello updates & offers → WhatsApp, Email); S26 blocked users (empty state + list with Unblock); S27 help & support (support@dwello.in copy)
</screen_inventory>

<rules>
Always:
- Enforce every BR rule in the database/RPC layer with RLS. UI checks are a convenience only.
- Use server time for every deadline, countdown and unlock.
- Show loading, empty, error and success states for every list and form; empty states use the illustrations and copy tone from the designs.
- Seed realistic demo data: about 24 listings across Bangalore (Koramangala, HSR Layout, Indiranagar, Whitefield), Gurugram (Sector 42) and Delhi (Dwarka), including 4 shared flats with rooms; 3 creators; 6 brokers with varied metrics and wallet balances; 3 owners; 1 admin; sample threads, reservations and leads in every status.
- Media performance (NFR-03): lazy-load images, serve resized variants (Supabase image transformations or generated thumbnails) for cards, use full size only in the photo tour, use `preload="metadata"` with poster frames for videos, and give every image a fixed aspect ratio (no layout shift).
- Code structure (NFR-05): organise by domain (`src/features/{auth,listings,search,favourites,owner,creator,reservations,leads,wallet,calendar,messaging,moderation,settings,admin}`), with each feature owning its components, hooks and API calls; keep SQL migrations and RPCs in `supabase/` with one migration per domain; generate Supabase TypeScript types and use them everywhere.
- Reliability (NFR-01/02/04): every timed job is idempotent and safe to run twice; every state change goes through one RPC that validates the current state (no direct table UPDATEs from the client for status fields).
- Provide a **demo persona switcher** (visible only when `app_config.demo_mode = true`) so a tester can jump between seeded tenant, owner, creator, broker and admin accounts.

Never:
- No calling feature, `tel:` links or call buttons anywhere (BR-006).
- No reviews, ratings, stars or testimonial copy (BR-009).
- No admin approval/verification step before a listing publishes (BR-005).
- No full listing form for owners (BR-001).
- Never expose counterpart phone/email in any API response before `unlock_at` (BR-012).
- No payment gateway, tenant payments or rental agreements (out of scope).
- No society management, buy/sell, "misfits", or brand integrations/bundling (out of scope).
- Never deduct tokens anywhere except inside `accept_lead`.
</rules>

=== PART A END ===

---

# PART B: Phase prompts (send one at a time)

## Phase 1: Foundation, design system, auth, tenant browse

**Attach (6 of max 10 images):** S01, S02, S06, S14, S15, S19

```
Build Phase 1 of Dwello using the Knowledge spec (PART A). Follow <stack>, <design_system> and <data_model> exactly.

1. Set up the Supabase schema for ALL tables in <data_model> now (enums, constraints, RLS, indexes), even though later phases fill in the logic. Seed the demo data described in <rules>, with app_config.demo_mode = true.
2. Build the design system as Tailwind theme tokens + shadcn component variants: pill buttons, chips, status pills, listing card variants (S14), table rows, modal, drawer.
3. Build the app shell with the left icon rail (Home, Favourites, Messages, Calendar, Map, avatar) and the profile menu from S14 (Currently in / Switch to listing mode / Settings / Log out). Mobile: bottom tab bar.
4. Auth exactly as S15 + S06: "Log in or sign up" modal (phone or email → 6-digit OTP "Confirm it's you" with resend + "New code sent" toast), Continue with Google, Continue with Apple, then "Let's create your account" (first name, last name, date of birth, terms). Email OTP must work end-to-end; phone OTP should be wired to Supabase phone auth (I'll add the SMS provider later). Show a clear message if it isn't configured. Browsing is public; favouriting, reserving and messaging prompt this modal.
5. Role picker (S19 page and S16 modal): I'm the Owner / I'm an Agent. Writes to user_roles. Creator and admin are not offered here.
6. Tenant home (S01): search bar Where / Budget / Move-in date with the S02 dropdowns (locality autocomplete from listing localities + "Nearby location" using browser geolocation; budget presets + dual range slider ₹5,000–₹2,00,000; move-in calendar with past dates disabled). Filter chips: Home, Flat, Shared, Family, Parking, Nearby metro, plus a "Filters" modal (property type, BHK, furnishing, rent range, parking). Results grid of PUBLISHED listings only. Sync filters to URL query params. Paginate with infinite scroll.
7. Demo persona switcher (only when demo_mode).

Acceptance: the grid matches S01 visually; search + filters change results and survive a page refresh; a new user can sign up via email OTP and lands back where they were; there are no call buttons anywhere.
```

## Phase 2: Listing detail, photo tour, rooms, favourites, map

**Attach (5 of max 10 images):** S11, S12, S13, S05, S03

```
Build Phase 2 using PART A.

1. Property detail page /listing/:id matching S11 section by section: gallery (1 large + 2 stacked + 1 tall, "Show all photos"), title + display type + meta line, Share (copies link; uses the Web Share API on mobile), Mark as favourite, "In a glance" (creator highlights), sticky price card "All in monthly cost" (Rent, Security amount, Maintenance, Broker fee, all display-only), Property details table, What this place offers (2-column) + "Show all amenities" modal, "Where you'll be" map (Leaflet + OpenStreetMap tiles, pin at listing lat/lng, no API key needed), "Things to know" 3 columns, "More stays nearby" carousel (same locality).
   Apply <design_conflicts_resolved> items 1, 3, 4, 5, 7 and 9 on this page. The price-card primary button reads "Reserve a visit"; for now it opens the date/time picker and saves nothing (Phase 4 wires it).
2. Shared-flat variant (S12): "Choose your room" radio cards; selecting one updates the price card. The "View details" link opens the S05 modal (room tabs, room photos, price breakdown chips, amenities chips, Cancel/Select).
3. Photo tour /listing/:id/photos (S13): sections per room/section from listing_media, then an "Area" section for scope = AREA media. Videos play inline with controls. Keyboard and swipe lightbox.
4. Favourites drawer (S03): heart toggles everywhere; drawer lists favourites with status pills derived from data:
   - "Contacted" = tenant has a reservation in REQUESTED / FINDING_AGENT / AGENT_ASSIGNED
   - "Visit Scheduled" = a calendar event is SCHEDULED or UNLOCKED
   - "No longer available" = listing RENTED / INACTIVE
   - "Archived" collapsible group = user-archived (swipe or ⋯ → Archive)
5. Map view (rail Map icon): listing pins with price labels, clustered; clicking a pin shows the listing card; the search/filters from Phase 1 apply.

Acceptance: a shared listing changes price when the room changes; the photo tour shows property and area media separately; favourite status pills reflect seeded data; no review/guest copy appears anywhere.
```

## Phase 3: Owner intake, creator field app, publication, admin config

**Attach (2 of max 10 images):** S19, S11 (as the field reference for the listing-creation form)

```
Build Phase 3 using PART A (BR-001 to BR-005, BR-007). These screens have no designs; build them in the same visual language.

1. Owner area /owner (active_mode = owner):
   - "List your property" minimal intake form (BR-001): address + locality + city + pincode (+ map pin drop), property type (Home / Flat / Shared), BHK, available-from date, preferred on-site visit date + time slot, broker preference as two large radio cards: "With a Broker: a Dwello agent finds and brings tenants" / "Without a Broker: tenants reserve visits with you directly". A fixed notice: "You'll pay ₹1,500 to the Dwello content creator during the on-site visit." No other listing fields.
   - "My properties": each request with a status timeline (Submitted → Creator assigned → On-site done → Published), the creator's name once assigned, and a link to the live listing. Owners can mark a published listing "Rented" or "Unavailable" (sets status, closes open leads, shows the teal notice in chats).
2. Creator dispatch (BR-003): on submit, call RPC dispatch_creator(request_id): pick an AVAILABLE creator in the locality (fewest active assignments first), create creator_assignments with deadline = now + creator_response_window_minutes. Reject or expiry (pg_cron, every minute, idempotent) → next creator → none left = UNASSIGNED (admin queue).
3. Creator app /creator:
   - Availability: AVAILABLE/UNAVAILABLE toggle, localities served, weekly time slots.
   - Requests inbox: incoming requests with locality, preferred date/time, broker preference, live countdown, Accept / Reject (with optional reason).
   - Assignment workspace with the 5-task checklist (BR-004); each task shows complete/incomplete:
     (a) Listing creation: the full listing form covering every field shown in S11 (title, display type, type, BHK, area, furnishing, facing, parking, floor/total floors, outdoor spaces, building amenities, in-unit amenities, 3 "In a glance" highlights, rent, security, maintenance, broker fee, booking token amount, exact address + map pin) and, for SHARED, a rooms editor (name, rent, deposit, one-time charge, amenities).
     (b) Verification: checklist (owner identity sighted, address matches, owner confirms rent/terms) + notes → sets verification_flag.
     (c) Property photos & videos: upload to Supabase Storage, tag each with section/room, reorder by drag, minimum 5 photos.
     (d) Area photos & videos: same uploader, scope AREA, minimum 2.
     (e) ₹1,500 collected: amount fixed and read-only, mode Cash/UPI, optional UPI reference, confirm.
     "Submit & publish" stays disabled until all 5 are done. On submit → listing PUBLISHED immediately (BR-005, no approval step) → if broker_preference = WITH_BROKER, call create_lead(listing_id, 'HOUSE_OWNER_LEAD').
   - Uploads must survive flaky mobile connections: per-file progress, retry, and resume of the checklist draft.
4. Admin /admin (first part): app_config editor (validate the 15–20 broker window unless demo_mode), creators list (assign the creator role to a user, set localities), unassigned requests queue with manual assignment, all requests table with filters.

Acceptance: an owner cannot enter listing details; a creator cannot publish with any task incomplete; publishing needs no admin action; a With-Broker publish creates a HOUSE_OWNER_LEAD; a rejected request moves to the next creator.
```

## Phase 4: Visit reservation, lead dispatch, broker app, wallet

**Attach (2 of max 10 images):** S11, S02

```
Build Phase 4 using PART A, especially <lead_engine> and BR-007 to BR-010. Broker = "Agent" in all UI copy.

1. Reservation: "Reserve a visit" on the listing price card (and per room for shared) opens a date picker (S02 calendar style) + time slots (9:00–19:00, 30-min slots, no past slots, at least 2 hours from now). Requires login. Confirm screen → creates visit_reservations.
   - WITH_BROKER listing → create_lead(listing_id, 'TENANT_LEAD', reservation_id); tenant sees status "Finding your agent…".
   - WITHOUT_BROKER listing → no lead or tokens; reservation goes straight to the owner, a tenant↔owner thread is created, and the owner schedules it (Phase 5).
   - Tenant "My visits" (rail Calendar icon): upcoming/past reservations with status chips; cancel up to unlock time.
2. Implement create_lead, dispatch ranking, accept_lead, reject_lead and expire_and_advance exactly as <lead_engine>, including idempotency keys, row locks, the unique DEBIT constraint, skipping brokers with insufficient balance, prefer_listing_broker, and the UNASSIGNED fallback. Write SQL tests (or an admin "self-test" page) that prove: double-click Accept charges once; two concurrent accepts on one lead → exactly one succeeds; an expired attempt cannot be accepted; a lead never has two PENDING attempts.
3. Broker app /broker:
   - Lead inbox (Realtime): cards for TENANT_LEAD and HOUSE_OWNER_LEAD with type badge, listing thumbnail, locality, rent, requested visit time (tenant leads), token cost, and a live countdown from the server deadline. Accept / Reject. Show no tenant name or phone before unlock: just "Tenant · requested visit Sat 6 Dec, 5:30 PM".
   - Insufficient balance: Accept disabled with "Top up to accept".
   - My leads: accepted leads with next action ("Schedule visit").
   - Performance panel: acceptance rate, avg response time, visit completion rate (private to the broker; no ratings).
   - Wallet /broker/wallet: balance, ledger (credits/debits with lead links), "Request top-up" with pack options (10 / 25 / 50 tokens); this creates a request that admin approves to CREDIT the wallet. No payment gateway.
   - Profile: localities served.
4. Admin additions: leads monitor (each lead's attempt history with broker, rank score, decision, response time), UNASSIGNED leads queue with manual assign, top-up approvals, manual credit/debit with a mandatory note, broker suspend.

Acceptance (set the window to 1 minute in demo_mode): an unanswered lead moves to the next broker after the window; reject moves immediately; accept deducts the configured tokens exactly once; a broker with 0 tokens is skipped; no tenant contact data appears in any broker API response.
```

## Phase 5a: Calendar, 4-hour unlock, messaging

**Attach (5 of max 10 images):** S04, S07, S08, S09, S10

```
Build Phase 5a using PART A (BR-011 to BR-013, <design_conflicts_resolved> items 2 and 3).

1. Calendar scheduling (BR-011): after accept, the broker sees "Schedule visit". For a TENANT_LEAD the tenant's reserved slot is prefilled; the broker confirms or proposes another slot (the tenant gets notified and the reservation's unlock_at is recomputed). For a HOUSE_OWNER_LEAD the broker schedules an OWNER_MEETING with the owner. Saving sets the calendar_event to SCHEDULED, notifies the owner (owner_notified_flag) and sets the reservation to SCHEDULED.
2. Calendars (rail Calendar icon) for each persona: month/week/agenda views.
   - Owner: every visit at their properties showing listing, date/time, agent name, tenant first name ("who is coming and when").
   - Broker: their events.
   - Tenant: their visits.
   Each event shows a "Contact details unlock at <time>" countdown until unlock.
3. 4-hour unlock (BR-012): implement get_counterpart_contact(event_id) as specified (returns nothing before unlock_at); a pg_cron job sends unlock notifications (in-app + email via Edge Function; WhatsApp stubbed behind notification_prefs). After unlock, show the counterpart's name and phone as plain text with a Copy button (no tel: link) and the line "Coordinate your visit directly. Everything from here happens offline." The event then moves to HANDED_OFF_OFFLINE once the visit time passes (BR-013). If the lead was accepted inside the 4-hour window, unlock immediately.
4. Messaging (S04, S07–S10) in the left drawer:
   - Threads exist only per <design_conflicts_resolved> item 2. Messages list: search, unread badges, listing name, relative time.
   - Chat: header (back, avatar, name, role label Owner/Agent/Tenant, ⋯ menu, close); empty state S07 copy; bubbles (received grey-white left, sent primary-soft right, timestamps); composer with attachment (image/PDF up to 10 MB) and send; Realtime delivery and read receipts.
   - ⋯ → View Details opens the S09 listing panel (Details table + Payment Details, display-only).
   - Before unlock, a database trigger masks phone numbers (Indian formats, +91, spaced/dashed) and emails in message bodies.
   - When the listing becomes RENTED/INACTIVE, show the S10 teal notice and disable the composer.
   - On the listing page, show "Message agent" (secondary) once a thread exists.

Acceptance: an owner sees an incoming visit with agent name and time right after the broker schedules it; before T−4h neither side can get the other's phone (verify via the API, not just the UI); at T−4h both can; a phone number typed into chat before unlock is masked.
```

## Phase 5b: Report and block

**Attach (3 of max 10 images):** S17, S18, S14

```
Build Phase 5b using PART A.

1. Report (S17): chat ⋯ → Report → modal with radios "Spam or irrelevant messages", "Fake or suspicious listing", "Inappropriate behaviour", "Other" → Next → "Tell us more" textarea → Submit report. Also add "Report listing" on the property page. Creates reports rows; admin gets a Reports queue with status actions (Reviewed / Actioned, plus "Mark listing INACTIVE" and "Suspend user").
2. Block (S18): chat ⋯ → Block → confirm modal "Block <name>" with the exact design copy → blocks row. Blocked users can't message each other (enforced in RLS/trigger); the chat shows the "You've blocked this person…" banner; blocked brokers are excluded from that tenant's lead dispatch.
3. "Unblock this user?" confirm dialog, used from Settings in Phase 6.

Acceptance: a blocked user's send fails server-side; the report appears in the admin queue.
```

## Phase 6a: Account settings

**Attach (5 of max 10 images):** S20, S21, S22, S23, S24

```
Build Phase 6a using PART A: the Settings shell (Dwello serif wordmark, breadcrumb, left nav) and Personal information, matching S20–S23 exactly.

- Avatar "Change" (upload, crop to circle; falls back to an initial on a teal circle as in the design).
- Legal name: inline edit, helper "Make sure this matches the name on your government ID", field "Full name on ID", Save/Cancel.
- Email: inline edit, "Use an address you'll always have access to.", new email → "Send verification code" → 6-digit OTP + "Resend" (60s cooldown) → Save. Show "(verified)" after the address.
- Phone: same OTP pattern (fix the design's bug where the phone field shows an email placeholder; use a +91 phone input).
- Update password row (for email/password users).
- Delete my account (red) → S24 page "Delete your account" with the user's own name and role card (replace the "Rahul · Host" placeholder) → Go back / Continue → soft-delete: anonymise the profile, unpublish nothing that belongs to someone else, cancel the user's open reservations/leads, sign out.

Acceptance: email/phone changes only apply after a valid OTP; deletion cancels open reservations and the user can no longer sign in.
```

## Phase 6b: Notifications, blocked users, help, final QA

**Attach (3 of max 10 images):** S25, S26, S27

```
Build Phase 6b using PART A.

1. Notifications settings (S25): Messages → On WhatsApp toggle; Account & security → On Email (locked on, label "Security alerts are always on"); Dwello updates & offers → On WhatsApp, On Email. Persist to notification_prefs and respect them in the notification Edge Function. Add an in-app notification bell/list for lead offers, acceptances, scheduling, unlocks, and creator requests.
2. Blocked users (S26): empty state ("No blocked users / You haven't blocked anyone yet…") and a list with avatar, name, role, Unblock → "Unblock this user?" confirm.
3. Help & support (S27): exact copy with mailto:support@dwello.in.
4. Final QA pass: go through PART A <business_rules> BR-001…BR-013 and <rules>, and list for each one where it is enforced (table/RLS/RPC/UI). Fix any gaps. Then confirm: no tel: links (search the codebase), no review/rating UI, no admin publish gate, all prices in en-IN format, every list has loading/empty/error states, and the mobile layout works at 360px.
```

---

## Decisions I made that you should confirm

The BRD and the designs conflict, or the BRD leaves an open item, in these places. Each one has a default in the prompt (PART A `<design_conflicts_resolved>` and `<lead_engine>`). Change the text there if you disagree.

| # | Decision | Default in prompt | Why it matters |
|---|---|---|---|
| 1 | Listing CTA | "Reserve a visit" replaces "Message Agent" | The designs have no reservation flow, which is the BRD's core tenant action (REQ-TNT-03) |
| 2 | When chat is allowed | Only after a broker accepts (or for Without-Broker reservations); contact info masked until T−4h | Open pre-reservation chat lets tenants and owners bypass brokers, which breaks the token model |
| 3 | "Dwello verified" badge | Renamed "Verified on-site" | BR-005 says there is no Dwello gate; a "verified by Dwello" claim may promise more than you check |
| 4 | Without-Broker tenant visits (BRD open item) | No lead or tokens; owner gets the reservation and schedules it | The BRD leaves this to Product |
| 5 | Tenant Lead routing for listings with a broker already on them | Offer the listing's broker first, then the ranked list | Not in the BRD; without it, a broker who paid for the House Lead can lose that listing's tenant leads |
| 6 | Ranking formula, token costs, broker window | Placeholder weights 0.4/0.3/0.3, 1 token per lead, 15 min, all admin-editable | BRD open items |
| 7 | Wallet top-up | Admin approves top-up requests manually | The BRD has no payment gateway |
| 8 | Creator response window | 60 min (configurable) | The BRD gives no number |
