# Owner intake → creator field app → publish

Status: implemented (Phase 3). This spec describes what the code does today. Paths are relative to the repo root. `M0200` is short for `supabase/migrations/20261130000200_owner_creator.sql`, and the other `M####` labels work the same way.

---

## 1. Purpose & scope

This spec covers the supply side of Dwello, from an owner's minimal request to a live listing:

- **Owner intake** (`/owner/new`): the only thing an owner ever submits. There is no listing form.
- **My properties** (`/owner`): a timeline per request, cancelling a request, and Rented / Unavailable / Re-list on a live listing.
- **Creator dispatch**: the request is offered to one creator at a time, with reassignment on reject or expiry and an admin fallback queue.
- **Creator field app** (`/creator`, `/creator/assignment/:id`): availability, localities, weekly slots, the offer inbox, and the 5-task workspace. It also covers resumable uploads and on-device drafts.
- **Publish**: immediate, with no review gate. A With-Broker listing creates a `HOUSE_OWNER_LEAD`.
- **Admin** (`/admin`): the config editor, the All-requests table, Creators management and the Unassigned-requests queue.

Out of scope (see the other feature specs): what happens to the `HOUSE_OWNER_LEAD` after `create_lead` (the lead engine), the tenant listing detail page, `close_listing_pipeline` effects on reservations and leads beyond a summary, and the other `delete_my_account` branches.

## 2. Business rules covered

| Rule | Summary | Primary enforcement |
|---|---|---|
| BR-001 | Owners never write listing content | No client grants on `listings` (`M0300:303`). Owners have only `submit_owner_request`, `cancel_owner_request` and `owner_set_listing_status`. Content RPCs `require_role('creator')`. |
| BR-002 | Fixed ₹1,500 on-site fee, recorded only | `owner_requests.fee_amount CHECK = 1500` (`M0200:21`), `app_config.onsite_fee_amount CHECK = 1500` (`M0100`), `creator_assignments.payment_amount CHECK = 1500` (`M0200:60`). `platform_share_amount` is nullable and unused (`M0200:61`). |
| BR-003 | One creator at a time; reject/expiry → next; none → admin queue | `dispatch_creator` (`M1200:24`), `creator_respond` (`M1200:65`), cron `expire_creator_assignments` (`M0200:245`, scheduled `M1000:8`), `admin_assign_creator` (`M0200:226`) |
| BR-004 | Five mandatory deliverables | `refresh_creator_checklist` computes 3 of the 5 from real rows (`M1200:147`). The other 2 are set by `creator_mark_verified` / `record_onsite_payment`. `creator_submit` re-checks all 5 (`M0300:247-250`). |
| BR-005 | Publish immediately | `creator_submit` sets `PUBLISHED` in the same transaction (`M0300:255`). There is no approval table or state. |
| BR-007 (hook) | With-Broker publish → `HOUSE_OWNER_LEAD` | `creator_submit` → `create_lead(l.id,'HOUSE_OWNER_LEAD',null)` (`M0300:261-263`) |
| BR-009 (side) | No review copy in highlights | `creator_save_listing` regex rejects guest/review/rating/star/testimonial (`M0300:201`). The UI mirrors it (`src/features/creator/ListingTask.tsx:23,133`). |

## 3. Personas & user flows

### 3.1 Owner: submit a request
1. A user with the `owner` role (self-selected through `choose_listing_role`) opens `/owner/new`. `RequireRole` sends users without the role to `/join` (`src/features/auth/guards.tsx:24`).
2. They fill in the address, locality (a select from `SERVICE_LOCALITIES` or "Other…"), city (auto-filled for known localities, `OwnerRequestForm.tsx:20-23,122`), pincode, an optional map pin, property type, BHK (not for SHARED), available-from date, on-site date and slot, and broker preference.
3. Client checks (zod, `OwnerRequestForm.tsx:31-53`):
   - the pincode matches `^[1-9][0-9]{5}$`
   - BHK is required unless the type is SHARED
   - available-from is not in the past (IST)
   - the on-site time is at least 2 h ahead
   - slots are 09:00–19:00 IST every 30 min, on dates from today to +30 days
4. Submit calls `submit_owner_request(...)`, which inserts the row and immediately calls `dispatch_creator`. The toast depends on the returned status: UNASSIGNED gives "Dwello will assign a content creator shortly"; otherwise "finding a content creator near you". The owner is then sent to `/owner`.

### 3.2 Creator: offer → accept/reject
1. `dispatch_creator` inserts a PENDING `creator_assignments` row with `deadline = now() + creator_response_window_minutes`. It notifies the creator with `REQUEST_OFFERED`.
2. The creator inbox (`CreatorDashboard.tsx:59`) shows only offers where `decision = PENDING` and the request's `current_assignment_id = a.id`. Each card shows the type, locality, preferred on-site time, broker preference, available-from, "₹1,500 (Cash or UPI)", and a server-clock countdown (`useCountdown`). At 0 the card greys out and the buttons are disabled.
3. **Accept** calls `creator_respond(id, true)`: the assignment becomes ACCEPTED, the request CREATOR_ASSIGNED, and the owner gets `CREATOR_ASSIGNED` with `onsite_at`.
4. **Reject** opens a reason dialog (preset reasons, or "Other" with free text up to 500 characters) and calls `creator_respond(id, false, reason)`. The assignment becomes REJECTED with `reject_reason`, and `dispatch_creator` runs again.
5. **No response:** cron calls `expire_creator_assignments()` every minute. It marks the assignment EXPIRED and re-dispatches only if that assignment is still the current one and the request is still DISPATCHING.
6. **No candidate left:** the request goes to UNASSIGNED, admins are notified with `REQUEST_UNASSIGNED`, and the request appears in the admin queue.

### 3.3 Creator: on-site workspace (`/creator/assignment/:id`)
1. Five collapsible tasks (a–e). The open task is remembered in `localStorage` (`dwello:creator-open-task:{id}`). An offline banner shows when `navigator.onLine` is false.
2. **(a) Listing creation** (`ListingTask.tsx`):
   - The form covers every S11 field. Saving calls `creator_save_listing(assignment, payload)`. The first call creates the DRAFT listing from the request.
   - If an address and pin are set, it then calls `creator_set_address(...)`.
   - SHARED flats get a rooms editor. Rooms are saved with `creator_upsert_room` and deleted with a direct `DELETE` on `rooms`, allowed by RLS.
   - A "Still needed:" bar mirrors the server checklist (`ListingTask.tsx:52-67`).
3. **(b) Verification:** three checkboxes (owner identity sighted, address matches, owner confirms rent/terms) plus notes. The client requires at least 5 characters of notes; the server only requires them to be non-empty. Saving calls `creator_mark_verified(...)`. Once done, the task is read-only.
4. **(c) Property media / (d) Area media:** `MediaUploader` (see §6.4). This needs the listing to exist (task a saved once).
5. **(e) ₹1,500 collected:** the amount is read-only. Mode is UPI or Cash, with an optional UPI reference (≤ 40 chars) and an "I've received ₹1,500" checkbox. Saving calls `record_onsite_payment(...)`, which is idempotent.
6. **Submit & publish** stays disabled until the checklist shows 5/5. A confirm dialog mentions agents when the listing is With-Broker. It then calls `creator_submit(id)`, and the page switches to a "Listing is live" state.

### 3.4 Owner: track and manage
1. `/owner` lists `my_owner_requests()`. Each card has:
   - a cover photo, title or address, and the type · broker preference
   - a 4-step timeline
   - a status note, the creator name (first name + last initial, shown only after ACCEPTED), the on-site time, and the fee status ("₹1,500 paid · UPI/Cash" once recorded)
   - the agent name for With-Broker live listings
2. Actions:
   - **Cancel request** (statuses SUBMITTED / DISPATCHING / CREATOR_ASSIGNED / UNASSIGNED) calls `cancel_owner_request`.
   - **Mark as rented / Mark unavailable** (PUBLISHED) and **Re-list** (RENTED / INACTIVE) call `owner_set_listing_status`.
3. A "View live listing" link appears for non-DRAFT listings. Below the cards is an "Upcoming visits" list from `my_calendar` (owner role, not cancelled, up to 6).
4. The page refreshes live: a Realtime subscription on the owner's `notifications` INSERTs invalidates `['owner']` (`OwnerDashboard.tsx:44-51`).

### 3.5 Admin
1. **Queues tab:**
   - It lists `owner_requests` where status is UNASSIGNED, read under admin RLS.
   - Each row has a creator `<select>`. Creators who serve the locality come first, then available ones (`AdminConsole.tsx:104-108`).
   - **Assign creator** calls `admin_assign_creator` (only from UNASSIGNED), which sends a fresh offer with a new deadline.
2. **All requests tab** (`AdminRequests`): `admin_requests(status, city, search)` with server-side filters and a 300 ms debounce, capped at 500 rows. Columns: submitted, property, owner, broker preference, on-site, status (+ "N creators tried"), creator (+ a live countdown while PENDING), and listing link / Draft.
3. **Creators tab** (`AdminCreators`): `admin_creators()` shows localities, availability, active load, published count and last offered.
   - **Edit localities** calls `admin_set_creator_localities`.
   - **Add a creator** searches users with `admin_search_users` (≥ 2 chars; matches name, email or phone; returns 20). If the user isn't a creator yet it calls `admin_grant_role(user,'creator')`, then `admin_set_creator_localities`.
4. **Config tab** (`ConfigForm`): edits `app_config` through `admin_update_config(p jsonb)`. Client checks: agent window 15–20 (1–20 in demo mode), creator window 1–1440, weights ≥ 0 and not all zero, costs ≥ 0. `unlock_hours` (4) and `onsite_fee_amount` (₹1,500) are shown as fixed values.

## 4. Routes & screens

| Route | Guard | Component | States |
|---|---|---|---|
| `/owner` | `RequireRole owner` | `src/features/owner/OwnerDashboard.tsx` | Skeleton ×2 · ErrorState with retry · EmptyState ("No properties yet", Mailbox) · cards. Visits section has its own loading, error and empty states. |
| `/owner/new` | `RequireRole owner` | `src/features/owner/OwnerRequestForm.tsx` | Inline field errors (`role=alert`) · submit loading · RPC errors through the global mutation toast |
| `/creator` | `RequireRole creator` | `src/features/creator/CreatorDashboard.tsx` | Availability card skeleton and error · inbox skeleton and empty ("No new requests") · "Nothing in progress" · "Listings you publish appear here" |
| `/creator/assignment/:id` | `RequireRole creator` | `src/features/creator/CreatorTaskPage.tsx` (+ `ListingTask.tsx`, `MediaUploader.tsx`, `upload.ts`) | Spinner · ErrorState · "This request isn't assigned to you" (decision ≠ ACCEPTED) · "Listing is live" (submitted) · offline banner · restored-draft banner |
| `/admin` (tabs Queues, All requests, Creators, Config) | `RequireRole admin` | `src/features/admin/AdminConsole.tsx`, `src/features/admin/AdminRequests.tsx` | Skeleton · ErrorState · EmptyState ("Queue is clear", "No requests match", "No creators yet") |

Routes are registered in `src/app/router.tsx:55-61`. The pages are lazy-loaded. Guards are a UI convenience only; every RPC re-checks the role.

Shared component: `src/components/map/PinPicker.tsx`, a Leaflet + OSM map. Click or tap drops the pin; the pin can be dragged. "Use my location" uses `navigator.geolocation` with high accuracy and a 15 s timeout. Keyboard arrows nudge the pin by about 10 m (Shift: about 100 m). Coordinates are rounded to 6 decimals. With no value, the map centres on the chosen locality, or on India at zoom 5. It is used by the owner form (optional pin) and by task (a) (required pin).

## 5. Data

### 5.1 Enums (`M0100:13-24`)
- `property_type`: HOME | FLAT | SHARED
- `broker_preference`: WITH_BROKER | WITHOUT_BROKER
- `owner_request_status`: SUBMITTED | DISPATCHING | CREATOR_ASSIGNED | ONSITE_DONE | PUBLISHED | UNASSIGNED | CANCELLED
- `availability_status`: AVAILABLE | UNAVAILABLE
- `decision`: PENDING | ACCEPTED | REJECTED | EXPIRED (shared with `lead_attempts`)
- `payment_mode`: CASH | UPI
- `listing_status`: DRAFT | PUBLISHED | RENTED | INACTIVE. DRAFT was added for the creator's on-site work and is never public.
- `furnishing`: FULLY | SEMI | UNFURNISHED
- `media_scope`: PROPERTY | AREA
- `media_type`: PHOTO | VIDEO

### 5.2 `owner_requests` (`M0200:7-31`)

| Column | Notes |
|---|---|
| `owner_id` | FK `auth.users`, on delete cascade |
| `address_line`, `locality`, `city` | not null; trimmed by the RPC |
| `pincode` | CHECK `^[1-9][0-9]{5}$` |
| `lat`, `lng` | nullable (the owner pin is optional) |
| `property_type`, `bhk` | `bhk` CHECK 1–10; the RPC requires it unless SHARED |
| `available_from` (date), `preferred_onsite_datetime` (timestamptz) | |
| `broker_preference` | |
| `fee_amount` | default and CHECK = 1500 |
| `collection_mode` | default and CHECK `'ON_SITE_CREATOR'` |
| `status` | default SUBMITTED |
| `current_assignment_id` | FK → `creator_assignments`, on delete set null (`M0200:73`) |
| `created_at` / `updated_at` | `touch_updated_at` trigger |

Indexes are on `owner_id` and `status`.

### 5.3 `creator_profiles` (`M0200:33`)
- `user_id` PK
- `localities text[]`
- `availability_status` (default AVAILABLE)
- `weekly_slots jsonb`, shaped like `{"mon":["10:00-18:00"], ...}` (validated in the RPC)
- `last_assigned_at`, used as a dispatch tie-breaker and set on every dispatch (offer), not on accept

The row is created by `admin_grant_role(...,'creator')` or `admin_set_creator_localities` (upsert).

### 5.4 `creator_assignments` (`M0200:45`, `M1200:8-11`)
- `request_id` (cascade), `creator_id`
- `dispatched_at`, `deadline`, `decision` (default PENDING), `responded_at`
- `checklist jsonb` with the five keys `listing_created`, `verification_done`, `property_media_done`, `area_media_done`, `payment_collected`, all false by default
- `payment_mode`, `payment_reference` (CHECK: only when mode is UPI), `payment_collected_at`, `payment_amount` (null or 1500), `platform_share_amount` (unused)
- `verification_notes`, `verification_checks jsonb` (`{owner_identity, address_matches, terms_confirmed, checked_at}`)
- `reject_reason` (≤ 500)
- `submitted_at`
- **UNIQUE (request_id, creator_id)**, so a creator is offered a given request at most once (admin re-assignment deletes the old non-accepted row first)

Partial index `creator_assignments_pending_idx(deadline) WHERE decision='PENDING'` serves the cron job.

### 5.5 Listing content tables (`M0300`)
- **`listings`**:
  - Keys: `request_id UNIQUE` (one listing per request), `creator_id`, `owner_id`, `assigned_broker_id`
  - Content: `title`, `display_type`, `property_type`, `bhk`, `area_sqft > 0`, `furnishing`, `facing`, `parking`, `floor`, `total_floors`, `outdoor_spaces`, `building_amenities[]`, `in_unit_amenities[]`, `highlights jsonb [{title, description}]`, `description`, `tags[]` (FAMILY / PARKING / NEAR_METRO)
  - Prices: `rent_monthly > 0`, `security_deposit`, `maintenance_one_time`, `broker_fee_one_time`, `booking_token_amount` (display-only, kept separate from wallet tokens), each ≥ 0
  - Location and state: `available_from`, `address`, `locality`, `city`, `lat`, `lng`, `broker_preference`, `verification_flag`, `status` (default DRAFT), `published_at`
- **`rooms`**: `name`, `rent_monthly > 0`, `security_deposit ≥ 0` (default 0), `one_time_charge ≥ 0`, `amenities[]`, `status` (AVAILABLE | OCCUPIED), `sort_order`.
- **`listing_media`**: `room_id?`, `scope`, `media_type`, `section` ("Area" is forced for AREA), `storage_path` (bucket path or absolute seed URL), `poster_path`, `width`, `height`, `sort_order`.

### 5.6 `app_config` (single row, `M0100`)
- `creator_response_window_minutes`: default 60, CHECK 1–1440
- `broker_response_window_minutes`: CHECK 15–20, or 1–20 while `demo_mode`
- token costs ≥ 0; weights ≥ 0 with sum > 0; `prefer_listing_broker`
- `unlock_hours = 4` and `onsite_fee_amount = 1500` are fixed by CHECK, and `admin_update_config` doesn't touch them

### 5.7 RLS & grants

| Object | SELECT | Writes |
|---|---|---|
| `owner_requests` | owner, admin, or any creator with an assignment row for it (`is_request_creator`, `M0200:276-281`) | none: `revoke insert, update, delete` (`M0200:282`) |
| `creator_profiles` | self or admin | none (`M0200:285`) |
| `creator_assignments` | its creator, admin, or the request's owner (`is_request_owner`) | none (`M0200:289`) |
| `listings` | PUBLISHED or RENTED (public); otherwise owner, creator, assigned broker or admin | none (`M0300:303`) |
| `rooms` | `can_see_listing` | DELETE only, by the draft's creator (`M0300:307-308`). Insert and update go through the RPC. |
| `listing_media` | `can_see_listing` | INSERT, UPDATE and DELETE by the draft's creator (`is_draft_creator`: status DRAFT and `creator_id = auth.uid()`, `M0300:312-315`) |
| `app_config` | everyone | none; admin uses the RPC |
| Storage `listing-media` | public read | insert and delete when the first path segment is a listing id the caller is the draft creator of (`M0800:17-22`). The bucket allows 200 MB, jpeg/png/webp/mp4/quicktime/webm. There is no UPDATE policy. |

Internal functions are not executable by clients: `dispatch_creator`, `refresh_creator_checklist`, `creator_active_load`, `assignment_for_listing`, `expire_creator_assignments`, `close_listing_pipeline`, `notify*`, `on_media_change` (`M0900:6-21`, `M1200:345-347`). Every other public function is revoked from `anon` except a small allow-list of read helpers (`M0900:24-34`). The Phase 3 RPCs are granted to `authenticated` explicitly (`M1200:349-362`).

`require_role(role)` (latest version `M1400:70`) raises `AUTH_REQUIRED`, `ROLE_REQUIRED:<role>`, `ACCOUNT_DELETED`, or `ACCOUNT_SUSPENDED` (the last one for non-admin roles only).

## 6. Server API

All functions below are `SECURITY DEFINER` with `search_path = public`. Errors are raised as exception messages; the client maps them through `friendlyError`.

### 6.1 Owner

**`submit_owner_request(p_address_line, p_locality, p_city, p_pincode, p_property_type, p_bhk, p_available_from date, p_preferred_onsite_datetime timestamptz, p_broker_preference, p_lat?, p_lng?) → owner_requests`** (`M0200:120`)
- Caller: owner.
- Errors: `ONSITE_TOO_SOON` (< now + 2 h) · `AVAILABLE_FROM_IN_PAST` (< `current_date`, which is the DB's date, not IST) · `BHK_REQUIRED` (non-SHARED with null bhk) · CHECK violation on pincode.
- Effect: inserts the row with trimmed text and `fee_amount = cfg().onsite_fee_amount`, calls `dispatch_creator`, and returns the row re-read (status DISPATCHING or UNASSIGNED).

**`cancel_owner_request(p_request) → void`** (`M0200:144`)
- Caller: the owning owner.
- Errors: `NOT_FOUND` · `INVALID_STATE:<s>` unless the status is SUBMITTED / DISPATCHING / CREATOR_ASSIGNED / UNASSIGNED.
- Effect: PENDING assignments become EXPIRED and the request becomes CANCELLED. An ACCEPTED assignment and any DRAFT listing are left untouched, and the creator is not notified (see §12).

**`owner_set_listing_status(p_listing, p_status) → listings`** (`M0300:268`)
- Caller: the owner of the listing.
- Errors: `NOT_FOUND` · `NOT_PUBLISHED_YET` (DRAFT) · `INVALID_STATUS` (anything other than PUBLISHED / RENTED / INACTIVE).
- Effect: sets the status. RENTED or INACTIVE calls `close_listing_pipeline`, which:
  - expires PENDING lead attempts
  - cancels leads in DISPATCHING / UNASSIGNED
  - cancels DRAFT / SCHEDULED events
  - cancels reservations that haven't unlocked and notifies those tenants (`LISTING_NO_LONGER_AVAILABLE`)

  (`M0400:606-621`)
- Re-list (→ PUBLISHED) is allowed from either RENTED or INACTIVE.

**`my_owner_requests() → table`** (`M1200:228`)
- Caller: owner.
- Returns one row per request, newest first. It joins the most relevant assignment (ACCEPTED first, then the latest dispatched).
- `creator_first_name` and `creator_last_initial` are filled only when `decision = ACCEPTED`. `payment_collected_at` and `payment_mode` come from that assignment.
- Listing fields: id, title, status, published_at, and a cover path (the first PROPERTY photo by `sort_order`).
- Agent fields: first name and last initial of `assigned_broker_id`.

### 6.2 Dispatch (internal)

**`dispatch_creator(p_request) → uuid | null`** (`M1200:24`; replaces the `M0200:79` version)
1. Locks the request with `FOR UPDATE`. It is a no-op unless the status is SUBMITTED, DISPATCHING or UNASSIGNED.
2. Candidate: a `creator_profiles` row that
   - has the `creator` role and a profile that isn't deleted
   - is AVAILABLE
   - serves the locality (case-insensitive match against `localities`)
   - is not the request's owner
   - has never had an assignment row for this request
3. Order: `creator_active_load` ascending, then `last_assigned_at` ascending with nulls first, then `user_id`. Active load counts PENDING rows that are current plus ACCEPTED rows not yet submitted, on requests that are not CANCELLED or PUBLISHED (`M1200:16-22`).
4. No candidate: status UNASSIGNED, `current_assignment_id = null`, `notify_admins('REQUEST_UNASSIGNED', {request_id, locality})`.
5. Candidate found:
   - inserts the assignment with `deadline = now() + window`
   - request → DISPATCHING with `current_assignment_id` set
   - updates the creator's `last_assigned_at`
   - `notify(creator, 'REQUEST_OFFERED', {request_id, assignment_id, locality})`

**`expire_creator_assignments() → int`** (`M0200:245`)
- Run by pg_cron `dwello-expire-creator-offers` every minute (`M1000:8`).
- Selects PENDING rows past their deadline `FOR UPDATE SKIP LOCKED`. It updates each with a `decision='PENDING'` guard, so concurrent or back-to-back runs never double-advance.
- It re-dispatches only when the row is still the current assignment and the request is DISPATCHING.
- Returns the count of expired rows.

### 6.3 Creator RPCs

| RPC | Pre-conditions | Effect | Errors |
|---|---|---|---|
| `creator_set_availability(p_status, p_weekly_slots jsonb?, p_localities text[]?)` (`M1200:92`) | creator | Sets the status. Slots are validated if given: keys must be `mon`…`sun`, each an array of `HH:MM-HH:MM` with start < end. Localities, if given, must be non-empty; they are trimmed and de-duplicated. | `INVALID_SLOTS[:k]`, `LOCALITIES_REQUIRED` |
| `creator_respond(p_assignment, p_accept, p_reason?)` (`M1200:65`) | The caller's own assignment. Locks the assignment and then the request. It must be PENDING, the current assignment, and `now() < deadline`. | Accept: ACCEPTED, request CREATOR_ASSIGNED, notify the owner. Reject: REJECTED + reason, then `dispatch_creator`. | `NOT_FOUND`, `NOT_PENDING`, `OFFER_EXPIRED` |
| `creator_save_listing(p_assignment, p jsonb)` (`M0300:158`) | Own, ACCEPTED, not submitted | Inserts the DRAFT listing on first call, copying type, bhk, locality, city, address, lat/lng, broker preference and available_from from the request (`on conflict (request_id) do nothing`). Then it coalesce-patches the given keys (status stays DRAFT), rejects review words in `highlights`, and refreshes the checklist. Keys absent or null keep their old value, so a field can't be cleared. | `NOT_ALLOWED`, `NOT_DRAFT`, `HIGHLIGHTS_MUST_NOT_REFERENCE_REVIEWS`, cast and CHECK errors |
| `creator_set_address(p_assignment, p_address, p_lat, p_lng)` (`M1200:180`) | Own, ACCEPTED, not submitted | Sets the address and pin on the DRAFT listing, then refreshes the checklist | `ADDRESS_REQUIRED`, `PIN_OUTSIDE_INDIA` (lat 6–38, lng 68–98), `NOT_DRAFT`, `NOT_ALLOWED` |
| `creator_upsert_room(p_listing, p jsonb)` (`M0300:208`) | `is_draft_creator`; listing must be SHARED | Updates by `id`, or inserts with `sort_order = count`. Then it sets `listings.rent_monthly` to the cheapest room's rent. | `NOT_ALLOWED`, `ROOMS_ONLY_FOR_SHARED` |
| `creator_tag_media(p_media, p_section, p_room?)` (`M1200:211`) | `is_draft_creator`; the room must belong to the listing | AREA media is forced to section `Area` with no room. Otherwise it sets the section (falling back to the old one if blank) and the room. | `NOT_ALLOWED`, `NOT_FOUND` |
| `creator_reorder_media(p_listing, p_ids uuid[])` (`M1200:198`) | `is_draft_creator`; every id belongs to the listing | `sort_order = position` (1-based), in one transaction | `NOT_ALLOWED`, `NOT_FOUND` |
| `creator_mark_verified(p_assignment, p_notes, p_checks jsonb)` (`M1200:120`) | Own, ACCEPTED, not submitted; all three checks true; notes non-empty | Stores the notes and checks with `checked_at`, sets `checklist.verification_done = true`, and sets `verification_flag = true` on the listing if a DRAFT exists | `NOT_ALLOWED`, `VERIFICATION_CHECKS_REQUIRED`, `NOTES_REQUIRED` |
| `record_onsite_payment(p_assignment, p_mode, p_reference?)` (`M0200:208`) | Own, ACCEPTED, not submitted | Idempotent: returns the row unchanged if already collected. Otherwise it sets the mode, the reference (UPI only, trimmed, empty → null), `payment_amount = cfg().onsite_fee_amount`, `payment_collected_at = now()`, and `checklist.payment_collected = true`. | `NOT_ALLOWED` |
| `creator_submit(p_assignment)` (`M0300:238`) | Own, ACCEPTED | Idempotent: if already submitted, returns the listing. Otherwise it refreshes the checklist and raises on the first false key. Then, in one transaction: `submitted_at = now()`; request ONSITE_DONE then PUBLISHED; listing PUBLISHED with `published_at = now()` and `verification_flag = true`; notify the owner with `LISTING_PUBLISHED`; and if WITH_BROKER, `create_lead(listing,'HOUSE_OWNER_LEAD')`. | `NOT_ALLOWED`, `CHECKLIST_INCOMPLETE:<key>` |

Direct table writes the creator makes under RLS:
- `listing_media` INSERT after an upload (`MediaUploader.tsx:49`)
- `listing_media` DELETE, plus a best-effort storage object and poster delete for non-URL paths (`MediaUploader.tsx` ~l.231)
- `rooms` DELETE (`ListingTask.tsx:295`)

The `listing_media_checklist` and `rooms_checklist` triggers (`M0300:152-155`) re-run `refresh_creator_checklist` on every INSERT or DELETE. They do not run on UPDATE.

**Checklist computation** (`refresh_creator_checklist`, `M1200:147`; called with the assignment id):
- **(a) `listing_created`**: a listing exists, and all of these are true:
  - title, display_type, facing and parking are non-blank
  - area_sqft, furnishing, floor, total_floors, security_deposit and maintenance_one_time are set
  - broker_fee_one_time is set (WITH_BROKER only)
  - address is non-blank and lat/lng are set
  - at least 3 highlights have a non-blank title
  - non-SHARED listings also need rent_monthly and bhk
  - SHARED listings need at least 1 room, and no room may have rent ≤ 0 or null
- **(c) `property_media_done`**: at least 5 `PROPERTY` + `PHOTO` rows. Videos are optional.
- **(d) `area_media_done`**: at least 2 `AREA` rows, photo or video.
- (b) and (e) are not recomputed here; their RPCs set them.

### 6.4 Upload pipeline (client, `src/features/creator/upload.ts`, `MediaUploader.tsx`)
- Files are validated on the client: `image/*`, or `video/mp4|quicktime|webm`, up to 200 MB.
- **Photos:**
  - Images ≥ 1.5 MB, or of a non-allowed type such as HEIC, are redrawn to at most 2560 px JPEG at quality 0.85, with EXIF orientation applied.
  - If the result isn't smaller, the original is kept.
  - If a HEIC can't be decoded, the upload fails with a message.
- **Videos:** a poster is taken at 0.5 s (≤ 1280 px wide, JPEG 0.8). It is uploaded through a simple `storage.upload` with `upsert:true` to `{path}-poster.jpg`.
- **Main upload:** TUS to `/storage/v1/upload/resumable`.
  - 6 MB chunks, `uploadDataDuringCreation`, `x-upsert:false`.
  - Retry delays 0 s → 60 s. It retries on status 0, 409, 423, 429 and 5xx, but not on auth or validation errors.
  - A fresh bearer token is set on every request.
- **Object path:** `{listing_id}/{property|area}/{uuid}.{ext}`.
- **Resume:** `findPreviousUploads()` looks for a fingerprint match under the same `{listing}/{scope}` prefix and continues into the original object. `removeFingerprintOnSuccess` clears it afterwards.
- **Queue:** concurrency 2. Item states are `queued → preparing → uploading → saving → done | error`.
  - A failed DB insert retries only the insert.
  - Other failures re-queue the item, and tus resumes it.
  - The browser `online` event auto-retries every errored item.
  - Unmount aborts the sockets.
- **Saved media:**
  - Reorder by HTML5 drag (desktop) or ←/→ buttons (touch and keyboard) → `creator_reorder_media`.
  - Re-tag the section or room → `creator_tag_media`.
  - Delete, with a confirm.
  - The first PROPERTY photo is the cover.
- **Section presets:** Living room, Bedroom, Kitchen, Bathroom, Balcony, Dining, Study, Exterior, Walkthrough. A video added with the default "Living room" section becomes "Walkthrough".
- **Listing draft on the device:**
  - `ListingTask` autosaves form values to `localStorage` key `dwello:creator-draft:{assignment}`, debounced 600 ms.
  - On mount it restores the draft if it is newer than `listing.updated_at`, and shows a "Restored unsaved changes… Discard" banner.
  - The draft is cleared after a successful save.

### 6.5 Admin RPCs

| RPC | Effect / errors |
|---|---|
| `admin_assign_creator(p_request, p_creator) → uuid` (`M0200:226`) | Requires admin, and the target must have the creator role (`NOT_A_CREATOR`). The request must be UNASSIGNED (`INVALID_STATE`). It deletes the creator's earlier non-accepted row for this request, inserts a new PENDING offer with a fresh deadline, moves the request to DISPATCHING, and sends `REQUEST_OFFERED`. It does **not** check availability, locality, or the owner-as-creator case. |
| `admin_requests(p_status?, p_city?, p_search?)` (`M1200:310`) | Filters on status, city (case-insensitive equality) and text (`ILIKE` across address, locality, listing title and owner name). Joins the current, or else the most relevant, assignment: `creator_name`, `creator_decision`, `offer_deadline` (PENDING only), `attempts` (row count), and the listing. Newest first, limit 500. |
| `admin_creators()` (`M1200:291`) | Creators whose profile isn't deleted, with `active_load`, `published_count` (`submitted_at` not null) and `last_assigned_at` |
| `admin_search_users(p_query)` (`M1200:261`) | Returns nothing below 2 chars. Matches email, full name or phone (`LIKE`); excludes deleted profiles; limit 20; includes roles. |
| `admin_set_creator_localities(p_creator, p_localities)` (`M1200:278`) | `NOT_A_CREATOR`. Upserts the profile and sets trimmed, distinct localities. An empty array is allowed server-side; the UI blocks it. |
| `admin_grant_role(p_user, p_role)` (`M0100:249`) | Inserts the role; for `creator` it also creates the `creator_profiles` row (default AVAILABLE, no localities, so the creator gets no requests until localities are set) |
| `admin_update_config(p jsonb)` (`M0100:262`) | Coalesce-patches `demo_mode`, both windows, token costs, weights and `prefer_listing_broker`. Table CHECKs enforce the ranges (for example `broker_window_range`). |

## 7. Triggers & jobs

| Name | Kind | What it does |
|---|---|---|
| `owner_requests_touch`, `creator_profiles_touch`, `creator_assignments_touch`, `listings_touch`, `rooms_touch` | BEFORE UPDATE | `touch_updated_at()`. `listings.updated_at` also decides whether the device draft is restored. |
| `listing_media_checklist` | AFTER INSERT/DELETE on `listing_media` | `on_media_change()` → `assignment_for_listing` → `refresh_creator_checklist` |
| `rooms_checklist` | AFTER INSERT/DELETE on `rooms` | same |
| `dwello-expire-creator-offers` | pg_cron `* * * * *` | `expire_creator_assignments()` |
| Realtime | publication | `creator_assignments` and `notifications` are published (`M0900:41`). The creator dashboard subscribes to `creator_assignments` filtered by `creator_id`; the owner dashboard subscribes to its `notifications` INSERTs. |

pg_cron isn't available in the PGlite tests, so the tests call the job function directly.

## 8. State machines

### 8.1 `owner_requests.status`
```mermaid
stateDiagram-v2
  [*] --> SUBMITTED: submit_owner_request (insert)
  SUBMITTED --> DISPATCHING: dispatch_creator (candidate)
  SUBMITTED --> UNASSIGNED: dispatch_creator (none)
  DISPATCHING --> DISPATCHING: reject / expiry → next creator
  DISPATCHING --> UNASSIGNED: reject / expiry, none left
  UNASSIGNED --> DISPATCHING: admin_assign_creator
  DISPATCHING --> CREATOR_ASSIGNED: creator_respond(accept)
  CREATOR_ASSIGNED --> DISPATCHING: creator deletes account (re-dispatch)
  CREATOR_ASSIGNED --> ONSITE_DONE: creator_submit
  ONSITE_DONE --> PUBLISHED: creator_submit (same txn)
  SUBMITTED --> CANCELLED: cancel_owner_request / owner deletes account
  DISPATCHING --> CANCELLED: cancel_owner_request / owner deletes account
  UNASSIGNED --> CANCELLED: cancel_owner_request / owner deletes account
  CREATOR_ASSIGNED --> CANCELLED: cancel_owner_request / owner deletes account
```
SUBMITTED and ONSITE_DONE are transient: the same transaction always moves past them. Readers can still see SUBMITTED for a moment in seed data or on a failed dispatch.

### 8.2 `creator_assignments.decision`
```mermaid
stateDiagram-v2
  [*] --> PENDING: dispatch_creator / admin_assign_creator
  PENDING --> ACCEPTED: creator_respond(true), before deadline
  PENDING --> REJECTED: creator_respond(false) / creator deletes account
  PENDING --> EXPIRED: cron past deadline / cancel_owner_request / owner deletes account
  ACCEPTED --> REJECTED: creator deletes account before submit
  ACCEPTED --> ACCEPTED: creator_submit sets submitted_at
```
The checklist keys only move toward true, with one exception: (a), (c) and (d) are recomputed and can drop back to false when media or rooms are deleted.

### 8.3 `listings.status` (this feature's transitions)
```mermaid
stateDiagram-v2
  [*] --> DRAFT: creator_save_listing (first call)
  DRAFT --> PUBLISHED: creator_submit (BR-005)
  PUBLISHED --> RENTED: owner_set_listing_status
  PUBLISHED --> INACTIVE: owner_set_listing_status / admin_set_listing_inactive / owner deletes account
  RENTED --> INACTIVE: admin_set_listing_inactive
  RENTED --> PUBLISHED: owner re-list
  INACTIVE --> PUBLISHED: owner re-list
```

## 9. Notifications emitted

| Type | Recipient | Emitted by | Bell copy / email |
|---|---|---|---|
| `REQUEST_OFFERED` | the creator | `dispatch_creator`, `admin_assign_creator` | "New on-site request" → `/creator` (`src/features/notifications/copy.ts:22`). Email category `account`, so it is always sent once fan-out is on (`supabase/functions/send-notifications/index.ts:33`). |
| `REQUEST_UNASSIGNED` | every admin | `dispatch_creator` (no candidate) | No bell copy and no email template (not in `copy.ts`), so the bell doesn't show it |
| `CREATOR_ASSIGNED` | the owner | `creator_respond(accept)` | "A content creator accepted your request" + on-site time → `/owner` |
| `LISTING_PUBLISHED` | the owner | `creator_submit` | "Your listing is live on Dwello" → `/owner` |
| `LISTING_NO_LONGER_AVAILABLE` | affected tenants | `close_listing_pipeline` (owner Rented / Unavailable) | see the reservations spec |
| Lead-engine notifications | agents | `create_lead` (HOUSE_OWNER_LEAD) | see the lead-engine spec |

## 10. Edge cases & decisions

- **Address exposure:** the inbox card says "The exact address is shown once you accept" (`CreatorDashboard.tsx:269`), but that is UI only. `owner_requests_read` lets any creator with *any* assignment row, including PENDING, REJECTED or EXPIRED, select the whole row, `address_line` and owner pin included. The dashboard query does `select *` (`CreatorDashboard.tsx:36`).
- **The creator never sees owner contact details.** No RPC returns owner phone or email to a creator; the creator meets the owner at the address and time in the request.
- **On-site time validation is split:**
  - The server enforces only "at least 2 h ahead" for the on-site time and "not before `current_date`" for available-from.
  - The 09:00–19:00 slot grid and the 30-day horizon are client-only.
  - The client caps BHK at 5+; the server allows up to 10. The creator form offers 1–6.
- **Listing defaults** come from the request on the first save: type, bhk, locality, city, address line, pin, broker preference and available-from. Property type, locality and city can't be changed afterwards (`creator_save_listing` doesn't patch them).
- **Shared flats:**
  - The card price is the cheapest room's rent, recomputed on room upsert.
  - Deleting a room fires the checklist trigger but does not recompute `listings.rent_monthly`.
- **Verification flag:** `creator_mark_verified` sets `verification_flag` only if the DRAFT exists at that moment, but `creator_submit` always sets it to true, which is safe because task (b) is required anyway.
- **Coalesce patching:** `creator_save_listing` can't clear a field to null (absent or null keeps the old value). The client deletes `undefined` and empty keys. For Without-Broker listings it sends `broker_fee_one_time: 0`.
- **Idempotency:** `record_onsite_payment` and `creator_submit` are safe to repeat. `cancel_owner_request` on a cancelled request raises `INVALID_STATE`. `expire_creator_assignments` is guarded by status and SKIP LOCKED.
- **Reject reason** is stored trimmed and capped at 500 chars. The UI notes that only Dwello sees it. It isn't shown in the admin UI today.
- **Suspended creators** (`admin_suspend_user`) are set UNAVAILABLE, and every creator RPC fails with `ACCOUNT_SUSPENDED`. Their PENDING creator offers are not moved on: only lead attempts are rejected (`M1400:228-240`), so a pending creator offer runs out through cron expiry.
- **Deleted creator** (`delete_my_account`, `M1500:109-117`): becomes UNAVAILABLE. PENDING assignments and ACCEPTED-but-unsubmitted ones become REJECTED, and their requests go to DISPATCHING and are re-dispatched.
- **Deleted owner:** PUBLISHED listings go INACTIVE with their pipelines closed. Open requests are CANCELLED and their PENDING assignments EXPIRED.
- **Admin config:** the UI hint says demo mode allows "1–5 minute windows"; the DB CHECK actually allows 1–20 in demo mode.

## 11. Test coverage (`scripts/test-db.mjs`)

Section **"▶ BR-003/004/005 creator flow"** (≈ l.170–240):
- intake → DISPATCHING with fee 1500; the offer goes to the available creator who serves the locality
- an owner can't call `creator_save_listing` (BR-001)
- task (a) is incomplete with partial fields and complete with every field, 3 highlights and the pin; `PIN_OUTSIDE_INDIA`
- review-word highlights are rejected
- `CHECKLIST_INCOMPLETE` gates (BR-004)
- 4 photos / 1 area item are not enough, 5 / 2 are
- `creator_reorder_media`; a non-creator can't reorder or insert media (RLS)
- verification needs all 3 checks and sets `verification_flag`
- payment is still required, then recorded as ₹1,500 UPI
- submit → PUBLISHED with `published_at` (BR-005); a With-Broker publish creates a HOUSE_OWNER_LEAD (BR-007)
- the reject reason is stored; reject → a different creator; expiry run twice → UNASSIGNED

Section **"▶ config guard rails"**: a window above 20 is refused; 3 min is refused outside demo mode and allowed in demo mode; a non-admin can't update config.

Section **"▶ Phase 3 dispatch + admin"** (≈ l.249–285):
- the offer goes to the creator with the lower `creator_active_load`
- an owner can't `creator_respond`
- `my_owner_requests` hides the creator name while PENDING and shows it once accepted
- weekly-slot validation; the creator updates localities
- a non-admin can't call `admin_creators`
- admin grants the creator role and sets localities
- `admin_search_users` by email returns roles
- `admin_requests` status and city filters
- anon can't call `my_owner_requests`

Elsewhere: the seed has owner requests in every status (l.45). The account-deletion section covers an owner's open requests being cancelled and only their own listings unpublished (≈ l.664–671).

**Not covered:**
- `cancel_owner_request`
- `owner_set_listing_status` and re-list
- `admin_assign_creator` from the UNASSIGNED queue (only lead manual assign is tested)
- `creator_tag_media`
- `creator_upsert_room`
- TUS upload and storage policies (PGlite stubs storage)
- the deleted-creator re-dispatch path end to end

## 12. Known gaps & divergences from `DWELLO_LOVABLE_PROMPT (claude code).md`

1. **A cancelled request can still be published.**
   - `cancel_owner_request` expires only PENDING assignments. An ACCEPTED assignment stays ACCEPTED and its DRAFT listing remains.
   - `creator_save_listing`, `creator_mark_verified`, `record_onsite_payment` and `creator_submit` never check `owner_requests.status`. A creator who opens the workspace directly can keep working and publish, which moves a CANCELLED request to PUBLISHED.
   - The dashboard only hides such jobs from "In progress" (`CreatorDashboard.tsx:60`). The creator also gets no notification on cancel.
2. **Re-dispatched work after a creator is deleted is blocked.**
   - When an accepted creator deletes their account, the request is re-dispatched, but the existing DRAFT listing keeps the old `creator_id`.
   - The new creator's `creator_save_listing` updates by `request_id`, so it succeeds, but `is_draft_creator` (`creator_id = auth.uid()`) fails for media and rooms. `assignment_for_listing` also joins on `l.creator_id`, so the checklist triggers no longer find the new assignment.
   - No code reassigns `listings.creator_id`.
3. The request address is visible to every creator who was ever offered the request, not only after accept (see §10).
4. **Owner re-list can override a moderation action.** `owner_set_listing_status(...,'PUBLISHED')` re-lists a listing that admin set INACTIVE from a report (`admin_set_listing_inactive`), because nothing records why it is INACTIVE.
5. `REQUEST_UNASSIGNED` has no bell copy or email template, so admins only learn about it from the Queues tab.
6. **Dispatch ordering differs from the prompt.** The prompt says "fewest active assignments first"; the code adds `last_assigned_at` as the tie-breaker, which is refreshed on each *offer*. For brokers, the README says `last_assigned_at` is updated on accept; for creators it changes on dispatch.
7. Prompt Phase 3 says "minimum 5 photos" for (c) and "minimum 2" for (d); the code matches. The older `M0300` version (3 photos + 1 video; area photo + video) is superseded by `M1200`.
8. `admin_assign_creator` ignores availability and locality, which matches the prompt's "manual assignment", and works only from UNASSIGNED, not to reassign a live offer.
9. Highlights: the prompt says "3 In a glance" and the README says "exactly 3". The server accepts ≥ 3 titled highlights; the UI renders exactly 3 inputs.
10. Room UPDATE doesn't re-run the checklist (the triggers fire on insert and delete only). Because a room's rent is CHECK > 0 this has no practical effect today.

## 13. Source index

| Area | Files |
|---|---|
| Schema & RPCs | `supabase/migrations/20261130000100_core.sql` (enums, `app_config`, `require_role`, `admin_grant_role`, `admin_update_config`, `notify*`) · `…0200_owner_creator.sql` · `…0300_listings.sql` (listings/rooms/media, `creator_save_listing`, `creator_upsert_room`, `creator_submit`, `owner_set_listing_status`) · `…0400_leads_wallet.sql:606` (`close_listing_pipeline`) · `…0800_storage.sql` · `…0900_hardening.sql` · `…1000_cron.sql` · `…1200_creator_field_app.sql` · `…1400_calendar_chat_moderation.sql:70,216,228` · `…1500_settings_notifications.sql:80-117` |
| Owner UI | `src/features/owner/OwnerRequestForm.tsx`, `OwnerDashboard.tsx`, `rows.ts` (`must`) |
| Creator UI | `src/features/creator/CreatorDashboard.tsx`, `CreatorTaskPage.tsx`, `ListingTask.tsx`, `MediaUploader.tsx`, `upload.ts` |
| Admin UI | `src/features/admin/AdminConsole.tsx` (Queues, ConfigForm), `src/features/admin/AdminRequests.tsx` (AdminRequests, AdminCreators) |
| Shared | `src/components/map/PinPicker.tsx`, `src/lib/serverTime.ts` (`useCountdown`), `src/features/auth/guards.tsx`, `src/app/router.tsx:55-61`, `src/features/notifications/copy.ts`, `supabase/functions/send-notifications/index.ts` |
| Tests | `scripts/test-db.mjs` (sections listed in §11) |
