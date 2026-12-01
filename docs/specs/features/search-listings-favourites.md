# Spec: Search, listings, map & favourites

Status: implemented (Phases 1–2, plus Phase 4/5 hooks on the detail page). This spec describes what the code does as of 2026-12-01. Section 12 lists where it differs from `DWELLO_LOVABLE_PROMPT (claude code).md`.

---

## 1. Purpose & scope

This is the public, tenant-facing browse surface:

- **Search & browse** (S01/S02): search bar (Where / Budget / Move-in date), filter chips, a Filters modal, an infinite-scroll grid, and animated result swaps.
- **Map view**: clustered price pins plus a result list, using the same URL filters as Home.
- **Listing detail** (S11/S12): gallery, price card, room picker for shared flats, the S05 room modal, detail sections, the agent card and a "More stays nearby" carousel.
- **Photo tour** (S13): sections by room or section label, an "Area" section last, and a lightbox. On desktop (`lg`) each section is a 1fr / 2fr grid: the title is sticky in the left third and the photos (1 large + 2 small) sit right beside it. Content is capped at 1440 px with a 64 px right gutter, which reproduces S13 exactly at 1280 px (photos at x≈498, 718 px wide).
- **Listing cards** (S14): grid, horizontal and compact variants.
- **Favourites** (S03): the heart toggle, the drawer, derived status pills, archive and undo.
- **Media sizing** (NFR-03): `src/lib/media.ts`.
- **Server side**: the `listings`, `rooms`, `listing_media` and `favourites` tables, the `listing_cards` view, `my_favourites()`, `get_listing_agent()` and the `listing-media` storage bucket.

Out of scope here, though they touch the same tables:
- creator authoring (`creator_save_listing`, `creator_upsert_room`, `creator_submit`, `creator_reorder_media`, the uploader)
- owner status changes (`owner_set_listing_status`, `close_listing_pipeline`)
- reservations (`ReserveVisitDialog`, `reserve_visit`)
- reporting (`ReportDialog`)

These are summarised only where the browse surface depends on them.

## 2. Business rules covered

| Rule | How it applies here | Where |
|---|---|---|
| BR-001 no owner listing form | Clients have no insert/update/delete grant on `listings` or `rooms`. Content is written only by creator RPCs. | `supabase/migrations/20261130000300_listings.sql:303,306` |
| BR-005 no review gate | Search shows `PUBLISHED` rows straight away. There is no approval state. | `src/features/search/api.ts:76` |
| BR-006 no calling | No `tel:` link and no contact data on any browse surface. `get_listing_agent` returns first name + last initial, avatar and stats only. | `supabase/migrations/20261130000400_leads_wallet.sql:498-523` |
| BR-009 no reviews | "In a glance" shows creator highlights. `creator_save_listing` rejects highlight text containing guest/review/rating/star/testimonial words. | `20261130000300_listings.sql:200-202`, `src/features/listings/detail/Sections.tsx:26` |
| NFR-03 media performance | Resized variants per size, lazy images, fixed aspect ratios, `preload="metadata"` with posters, full size only in the tour/lightbox. | `src/lib/media.ts`, `ListingCard.tsx:24-40`, `PhotoTourPage.tsx:114-138` |
| Conflict #1 Reserve CTA | The primary button is "Reserve a visit". "Message owner/agent" (outline) appears only when a thread exists. | `detail/PriceCard.tsx:74-125` |
| Conflict #3 agent card | Shown only when a broker is known (the caller's accepted lead, else `listings.assigned_broker_id`). Otherwise the copy reads "An agent is assigned once you reserve a visit." | `detail/Sections.tsx:147-183` |
| Conflict #4 Verified on-site | The "Verified on-site" item and the location-verified line appear only when `verification_flag`. | `detail/Sections.tsx:119-135,213-220` |
| Conflict #5 review copy | Highlights are creator-written. Seed copy avoids guest and review wording. | as BR-009 |
| Conflict #6 search fields | Where / Budget / Move-in only. There is no guest count. | `src/features/search/SearchBar.tsx:14-19` |
| Conflict #7 token wording | `booking_token_amount`, broker fee, security and maintenance are display-only. The price card says "Dwello doesn't collect rent, deposits or fees." | `detail/PriceCard.tsx:17-32,52`, `Sections.tsx:196-208` |
| Conflict #9 RM support | Static copy with `mailto:support@dwello.in`. | `detail/Sections.tsx:209-212` |

## 3. Personas & user flows

Browsing is public: anon users can read `listing_cards`. Favouriting, reserving and reporting open the auth modal and resume the action after login.

**F1: Search (S01/S02)**
1. The user lands on `/`. `HomePage` parses `URLSearchParams` into `SearchFilters` (`search/api.ts:35`).
2. **Where** is a combobox.
   - With no text, it suggests "Nearby location", up to 4 recent places (localStorage `dwello:recent-places`) and the top places by listing count, 6 rows in total.
   - With text, it lists up to 7 substring matches over locality and city names, with prefix matches first (`SearchBar.tsx:149-165`).
   - Picking a place moves focus on to Budget.
3. **Nearby location** calls `navigator.geolocation` and picks the nearest locality centroid (equirectangular distance, `api.ts:179`). If none is found, it shows "No Dwello homes near you yet."
4. **Budget** offers "I am flexible", three presets (₹5,000–15,000 / 15,000–25,000 / 25,000–55,000) and a dual slider (₹5,000–₹2,00,000, step 1,000). Picking a preset moves on to Move-in.
5. **Move-in** uses `MonthCalendar` in IST: from today to today + 365 days, past days disabled, today in primary text, the selected day in a grey circle, arrow-key roving focus.
6. Submit (button or Enter) writes the filters to the URL (`filtersToParams`) and pushes the place into recents.
7. **Filter chips** (Home / Flat / Shared / Family / Parking / Nearby metro) apply immediately.
   - The **Filters** modal edits a draft of type, BHK, furnishing, rent range, a Parking switch and "Good for".
   - It shows a live count, "Show N homes" (`useListingCount`, a HEAD request with `count=exact`).
   - "Clear all" keeps `where` and `moveIn`.
   - The Filters chip badge counts the modal-set filters, with the budget counting as 1.
8. Results come in pages of 12. An IntersectionObserver sentinel (600 px root margin) loads the next page.
   - Without IO there is a "Show more homes" button.
   - A failed next page shows "Load more homes".
   - Once more than 12 rows have loaded and no pages remain, an end line reads "You've seen all N homes [in X]".
9. When filters change, the old results stay as placeholder data, dimmed by `.dw-stale` with a progress bar, then swap inside a View Transition (see §10).

**F2: Map**
1. The rail "Map" link carries the current `location.search` between `/` and `/map` (`components/layout/AppShell.tsx:72-74`).
2. `MapPage` runs the same query without pagination, capped at 100 (`useListingList`, `api.ts:138-143`).
3. Rows with lat/lng become price pins ("₹35K", "₹1.2L" via compact en-IN, `components/map/leaflet.ts:19-21`). The pins are clustered (`maxClusterRadius` 48, spiderfy) and the map refits bounds when the result IDs change (maxZoom 14).
4. Clicking a pin selects it: the pin is restyled, its cluster expands, and a card overlay appears bottom-left. Clicking the map clears the selection. In the list, "Show on map" selects that row.
5. The count line notes "· N without a map location" for rows that have no coordinates.

**F3: Listing detail (S11/S12)**
1. `/listing/:id` → `useListing` reads `listings`, `rooms` and `listing_media` in parallel, all under RLS (`listings/api.ts:11-26`).
2. Gallery → Share / Mark as favourite → (shared) Choose your room → In a glance → price card (sticky aside on desktop, inline on mobile) → Property details and amenities → Where you'll be → Meet your Agent / Who hosts visits → Things to know → More stays nearby → mobile sticky reserve bar.
3. **Shared flats.** The selected room lives in `?room=` (`replace` navigation).
   - It defaults to the first AVAILABLE room. OCCUPIED rooms are disabled.
   - The price card uses the room's rent, deposit and one-time charge (`PriceCard.tsx:21-32`).
   - "View details" opens the S05 modal: vertical room tabs, up to 3 photos (the room's own photos, then untagged property photos), price chips and amenity chips. Select is disabled for an occupied room.
4. **Price card actions** (`PriceCard.tsx:75-125`):
   - Listing RENTED/INACTIVE → teal notice "Looks like this home has found a tenant."
   - Viewer is the owner, assigned broker or creator → "This is your listing…".
   - The tenant has an active reservation (`ACTIVE_RESERVATION`) → a "Your visit" box with a status pill, the IST time, the unlock time and a link to `/calendar`.
   - Otherwise → "Reserve a visit" (opens the auth modal first if logged out).
   - "Message owner/agent" appears when `useMyThreads` has a thread for this listing.
   - "Report this listing" opens the S17 `ReportDialog` and needs auth.
5. **Share**: on coarse-pointer devices with `navigator.share`, opens the share sheet. Otherwise it copies the link to the clipboard and toasts.

**F4: Photo tour (S13)**
1. A gallery tile links to `/listing/:id/photos` with `state.focus = mediaId`, so the tour scrolls that tile into view.
2. `buildTourSections` (`PhotoTourPage.tsx:18-32`) works like this:
   - It sorts media by `sort_order`.
   - PROPERTY media are grouped by room name (when `room_id` matches a room), else by `section`, else "Photos".
   - All AREA media go into one final "Area" section.
3. Each section has a sticky title on the left and a 2-column grid on the right. Every third item (`i % 3 === 0`) is large and spans 2 columns. Videos play inline with controls and posters.
4. A section anchor nav appears when there is more than one section.
5. The lightbox is a Radix dialog: ←/→ keys, horizontal swipe (> 50 px and > 1.5× vertical), wrap-around, an "n / N" counter, and a preload of the next photo at full size.
6. Close goes back in history, or to `/listing/:id` on a direct entry.

**F5: Favourites (S03)**
1. The heart appears on every card and on the detail page (`FavouriteButton`). Logged out, it opens the auth modal with `onSuccess` → favourite on.
2. Toggle on is an upsert of `{user_id, listing_id, archived:false}`; toggle off is a delete. The UI is optimistic through `toggle.variables` while the request is pending.
3. The drawer (rail Favourites) is non-modal and opens on the left at 540 px.
   - It lists `my_favourites()` rows split into active and an "Archived (n)" collapsible group.
   - Its states are: logged out ("Save homes you love" + Log in), loading skeletons, error with retry, empty ("No favourites yet") and "Everything is archived."
4. Each card's pill is computed client-side by `favouritePill` (`favourites/api.ts:82-92`) from `useMyReservations` + `useMyCalendar`, in this precedence:
   - **No longer available**: listing RENTED/INACTIVE, or the listing is missing
   - **Visit Scheduled**: a tenant-role calendar event for the listing in SCHEDULED/UNLOCKED
   - **Contacted**: a reservation in REQUESTED/FINDING_AGENT/AGENT_ASSIGNED
5. The ⋯ menu offers Archive / Move out of archive and Remove from favourites. Touch users can also swipe left ≥ 88 px (capped at 140 px) to toggle archive; a vertical scroll cancels the swipe, and a swipe never also opens the listing. Each action toasts with **Undo**.

## 4. Routes & screens

| Route | Component | Design | Loading | Empty | Error |
|---|---|---|---|---|---|
| `/` | `src/features/search/HomePage.tsx` | S01, S02 | 8 `ListingCardSkeleton`s | Mailbox, "No homes match your search", "Clear search" if any params | `ErrorState` + retry (only when there are no rows; a failed next page keeps the rows) |
| `/map` (lazy) | `src/features/search/MapPage.tsx` | none (S01 language) | overlay "Loading homes…" + 4 row skeletons | "No homes match your search" | `ErrorState` + retry |
| `/listing/:id` (lazy) | `src/features/listings/ListingDetailPage.tsx` | S11, S12, S05 | `DetailSkeleton` | "This home isn't on Dwello anymore" + Browse homes | `ErrorState` + retry |
| `/listing/:id/photos` (lazy) | `src/features/listings/PhotoTourPage.tsx` | S13 | title + grid skeleton | "This home isn't available" / "No photos yet" | `ErrorState` + retry |
| rail drawer | `src/features/favourites/FavouritesDrawer.tsx` | S03 | 3 skeletons | see F5 | `ErrorState` + retry |

Routes are defined in `src/app/router.tsx:49-52`, inside `AppShell`. None of them require auth. The detail page sets `document.title = "<title> · Dwello"` and restores it on unmount.

Shared pieces:
- `ListingCard` (`grid` 29:20 cover; `horizontal` 145×130 thumb with a pill slot and an actions slot; `compact` 110×96)
- `Chip` (`aria-pressed` plus a check icon, so colour isn't the only signal)
- `MonthCalendar` (also reused by `ReserveVisitDialog`)
- `ListingPinMap`
- `ListingsMap`
- `PinPicker`: used by owner and creator forms, not by browse. It supports click, drag, arrow-key nudges (0.0001°, or 0.001° with Shift) and "Use my location", and rounds coordinates to 6 decimal places.

## 5. Data

Enums (`20261130000100_core.sql:13-24`):
- `property_type`: HOME | FLAT | SHARED
- `furnishing`: FULLY | SEMI | UNFURNISHED
- `listing_status`: DRAFT | PUBLISHED | RENTED | INACTIVE
- `media_scope`: PROPERTY | AREA
- `media_type`: PHOTO | VIDEO
- `broker_preference`: WITH_BROKER | WITHOUT_BROKER

**`listings`** (`20261130000300_listings.sql:7-48`)
- Keys: `id`, `request_id` (unique → `owner_requests`), `creator_id`, `owner_id` (not null), `assigned_broker_id`.
- Content: `title`, `display_type` (both default `''`), `property_type`, `bhk`, `area_sqft` (> 0), `furnishing`, `facing`, `parking`, `floor`, `total_floors`, `outdoor_spaces`, `building_amenities[]`, `in_unit_amenities[]`, `highlights jsonb` (`[{title, description}]`), `description`, `tags[]` (FAMILY | PARKING | NEAR_METRO, used by the chips).
- Money, all checked ≥ 0 (rent > 0): `rent_monthly`, `security_deposit`, `maintenance_one_time`, `broker_fee_one_time`, `booking_token_amount`.
- Location and state: `available_from`, `address`, `locality`, `city` (not null), `lat`, `lng`, `broker_preference`, `verification_flag` (default false; set true by `creator_submit`), `status` (default DRAFT), `published_at`, `created_at`, `updated_at`.
- Indexes: `(status, city, locality)`, `rent_monthly WHERE status='PUBLISHED'`. A `touch_updated_at` trigger maintains `updated_at`.

**`rooms`** (`:54-69`)
- `listing_id` (cascade), `name`, `rent_monthly` (> 0), `security_deposit`, `one_time_charge` (≥ 0, default 0), `amenities[]`, `status` (CHECK AVAILABLE | OCCUPIED), `sort_order`.
- For shared flats the card price is the cheapest room: `creator_upsert_room` sets `listings.rent_monthly = min(rooms.rent_monthly)` (`:231-233`).

**`listing_media`** (`:71-85`)
- `listing_id` (cascade), `room_id` (set null), `scope`, `media_type`, `section`, `storage_path` (a bucket path, or an absolute URL in seed data), `poster_path`, `width`, `height`, `sort_order`.
- Index `(listing_id, scope, sort_order)`.

**`favourites`** (`:87-96`): PK `(user_id, listing_id)`, `archived` (default false), timestamps, `touch` trigger. Both FKs cascade on delete.

**RLS and grants** (`:295-322`)

| Object | Read | Write |
|---|---|---|
| `listings` | `status IN (PUBLISHED, RENTED)` OR owner / creator / assigned broker OR admin | none: `revoke insert, update, delete` from anon and authenticated |
| `rooms` | `can_see_listing(listing_id)` | delete only, by the draft's creator (`is_draft_creator`) |
| `listing_media` | `can_see_listing` | insert / update / delete by the draft's creator |
| `favourites` | self | insert self AND `can_see_listing`; update and delete self |
| `listing_cards` (view, `security_invoker`) | granted to anon and authenticated; rows limited to PUBLISHED/RENTED, then listings RLS applies | n/a |

`can_see_listing` (SECURITY DEFINER, `:99-105`) has the same predicate as `listings_read`. INACTIVE and DRAFT listings are invisible to everyone except their participants and admin.

**`listing_cards` view** (`:284-292`): card columns plus `cover_path`, the first PROPERTY PHOTO by `sort_order`. It has no address, owner or contact columns.

**Storage `listing-media` bucket** (`20261130000800_storage.sql:8-22`)
- Public read, 200 MB limit.
- Allowed types: jpeg, png, webp, mp4, quicktime, webm.
- Insert and delete are allowed only when the first folder segment is a listing id for which `is_draft_creator()` holds (path `{listing_id}/…`).

**Client-only state**
- URL search params (§6.1)
- `?room=` on the detail page
- localStorage `dwello:recent-places` (max 4, case-insensitive dedupe, try/catch-guarded; `search/localities.ts`)
- TanStack Query cache keys: `['listings','search',f]`, `['listings','count',f]`, `['listings','list',f]`, `['listings','places']` (10 min stale), `['listing',id]`, `['listing',id,'agent']`, `['listings','nearby',id]`, `['favourites',userId]`

## 6. Server API

### 6.1 Search query (PostgREST over `listing_cards`)

`searchQuery(f)` (`src/features/search/api.ts:73-98`) always adds `status=eq.PUBLISHED`. RENTED rows stay in the view for other consumers but are never searchable. Filter mapping:

| Filter | Param | SQL effect |
|---|---|---|
| Where | `where` | `or(locality ilike *w*, city ilike *w*, title ilike *w*, display_type ilike *w*)`. The value is sanitised by replacing `,()*%\.:"` with spaces. |
| Move-in | `movein=yyyy-MM-dd` | `available_from IS NULL OR available_from <= movein` |
| Budget | `min`, `max` | clamped to 5,000–200,000 and swapped if inverted. `min = 5000` adds no lower bound; `max = 200000` adds no upper bound (open "₹2,00,000+"). |
| Type | `type=FLAT,HOME` | `property_type IN (…)` |
| BHK | `bhk=2,4` | `bhk IN (…)`, with `4` expanded to 4–10 |
| Furnishing | `furnishing=FULLY` | `furnishing IN (…)` |
| Tags | `tag=PARKING,NEAR_METRO` | `tags @> {…}` (AND of all selected tags) |

The Where and Move-in OR-groups are nested in one `or=(and(...))`, so they are ANDed without relying on repeated `or` params. Unknown values are dropped (whitelists for type, furnishing, tag and bhk 1–4; ISO-date regex; finite-number check).

Order and paging:
- Order is `published_at DESC NULLS LAST, id ASC`, which is stable.
- Each page is `range(page*12, page*12+11)` with `count=exact`.
- `getNextPageParam` stops when `(page+1)*12 >= total`.

Variants:
- `useListingCount`: HEAD request plus count.
- `useListingList` (map): `published_at desc`, `limit 100`.
- `usePlaces`: up to 1,000 `(locality, city, lat, lng)` rows of PUBLISHED listings, aggregated client-side into city and locality places with counts and lat/lng centroids.

### 6.2 Listing detail reads

| Call | Caller | Notes |
|---|---|---|
| `from('listings').select('*').eq('id').maybeSingle()` | anyone | Returns null (→ the "not on Dwello" empty state) for DRAFT/INACTIVE unless the caller is a participant or admin. |
| `from('rooms')…order('sort_order')`, `from('listing_media')…order('sort_order')` | anyone | gated by `can_see_listing` |
| `useNearbyListings` | anyone | `listing_cards` PUBLISHED, excluding self. Same locality first (≤ 12). If fewer than 4, tops up from the same city's other localities to 12 total (`listings/api.ts:38-51`). |

### 6.3 `get_listing_agent(p_listing uuid)`

Defined in `20261130000400_leads_wallet.sql:499-523`. SECURITY DEFINER, stable, and excluded from the hardening revoke (`20261130000900_hardening.sql:29`), so anon can call it.

- **Returns:** `broker_id`, `first_name`, `last_initial` ("S."), `avatar_url`, `area` (first 2 localities), `active_properties` (count of PUBLISHED listings with this broker assigned), `typical_reply_minutes` (average attempt response time), `years_on_dwello`, `properties_handled` (accepted leads).
- **Broker resolution:**
  1. the broker on the caller's most recent ACCEPTED lead on this listing (through their reservation)
  2. else `listings.assigned_broker_id` if the listing is PUBLISHED/RENTED
  3. else no rows
- Deleted profiles return no rows. It never returns a phone or email.
- The UI hides the card for WITHOUT_BROKER listings and shows "Who hosts visits" instead.

### 6.4 `my_favourites()`

Defined in `20261130001100_favourite_cards.sql`. SECURITY DEFINER; execute is granted to authenticated only (anon gets "permission denied").

- **Returns:** `listing_id`, `archived`, `created_at`, `title`, `display_type`, `rent_monthly`, `bhk`, `area_sqft`, `furnishing`, `property_type`, `status`, `locality`, `city`, `cover_path`.
- Covers the caller's favourites (`auth.uid()`), joined to listings with `status <> 'DRAFT'`, ordered by `created_at DESC`.
- It bypasses listings RLS on purpose, so INACTIVE favourites still render a photo and title. It exposes no address, ids or contact fields.

### 6.5 Favourite writes (direct table DML under RLS)

- `upsert favourites {user_id, listing_id, archived:false}`: favourite on. This also un-archives an existing row.
- `delete … eq(user_id).eq(listing_id)`: favourite off.
- `update favourites set archived = ? …`: archive or unarchive.

The mutation falls back to `supabase.auth.getUser()` when it runs immediately after login, before `useAuth` re-renders (`favourites/api.ts:48-50`). All three invalidate `['favourites']`.

### 6.6 Related RPCs, summarised

These live in other specs but affect browse:
- `creator_save_listing` and `creator_upsert_room` write content to DRAFT rows only.
- `creator_submit` sets PUBLISHED, `published_at` and `verification_flag = true`.
- `owner_set_listing_status` sets PUBLISHED/RENTED/INACTIVE; RENTED and INACTIVE call `close_listing_pipeline`.
- `admin_set_listing_inactive` (`20261130001400_calendar_chat_moderation.sql:216`).

## 7. Triggers & jobs

- `listings_touch`, `rooms_touch` and `favourites_touch`: `updated_at` maintenance.
- `listing_media_checklist` and `rooms_checklist` (AFTER INSERT/DELETE): call `refresh_creator_checklist` for the listing's accepted assignment (`20261130000300_listings.sql:145-155`). This is creator-side; the thresholds were later redefined in `20261130001200_creator_field_app.sql:149-171` as ≥ 5 property photos and ≥ 2 area items.
- No cron jobs in this scope.

## 8. State machines

The listing status, as seen by browse:

```
DRAFT ──creator_submit──▶ PUBLISHED ◀──owner_set_listing_status──▶ RENTED / INACTIVE
                               └──admin_set_listing_inactive──▶ INACTIVE
```

| Status | Searchable | Card visible (`listing_cards`) | Detail page for the public | In favourites drawer |
|---|---|---|---|---|
| DRAFT | no | no | not found | excluded |
| PUBLISHED | yes | yes | full | normal |
| RENTED | no | yes | teal notice instead of the CTA; no mobile reserve bar | "No longer available" |
| INACTIVE | no | no | not found | "No longer available", via the definer RPC |

The favourite row moves between active and archived in either direction (⋯, swipe, Undo); removal deletes the row.

## 9. Notifications emitted

None from this surface.

## 10. Edge cases & decisions

- **The URL is the only source of search state.** Back and forward, refresh and sharing all work. `SearchBar` re-syncs its draft when `value` changes, and garbled params are dropped silently.
- **Budget ends are open-ended.** The slider's extremes mean "no bound", and `min > max` is swapped.
- **Result-swap animation** (`search/gridTransition.tsx`):
  - A new first-page identity means a new result set. `Hold` keeps the old view rendered until `document.startViewTransition` commits the new one under `flushSync`.
  - Only cards that are on screen get a `view-transition-name`, and only while the transition runs. Entering cards stagger 30 ms each, up to 6.
  - There is no animation when the API is unsupported, the tab is hidden, or `prefers-reduced-motion` is set. A newer swap supersedes a running one.
  - Infinite scroll is paused while placeholder data is stale or a swap is running. Timings live in `src/index.css:35-60`.
- **Media URLs** (`src/lib/media.ts`):
  - Widths: thumb 160, card 480, detail 1200, full 2000.
  - Unsplash URLs get `w` and `q` (q = 85 for full, else 70). Other absolute URLs pass through unchanged.
  - Bucket videos and `full` size use the plain public URL. Other bucket images use Supabase image transforms (`width`, quality 70, `resize: cover`).
  - `avatarUrl` gives a 160×160 cover.
- **Images.** Card covers fade in on load and fall back to an `ImageOff` icon on error. The gallery's first tile loads eagerly at `detail` size and the rest lazily at `card` size. Video tiles use `preload="metadata"` with a poster.
- **Gallery layout** uses PROPERTY photos only, in slots [0] large, [1] top-middle, [2] bottom-middle and [3] tall. The "Show all photos" count includes every media item.
- **Price card for shared flats.** "Maintenance" shows the room's `one_time_charge` when a room is selected, and the broker fee row appears only for WITH_BROKER listings.
- **Own listing.** The owner, creator or assigned broker sees no Reserve CTA (`PriceCard.tsx:93-95`).
- **Map limits.** At most 100 results with no pagination. Rows without coordinates are counted and listed but not pinned.
- **Escaping.** Price-pin HTML is escaped before going into a Leaflet `divIcon`.
- **OSM tiles** come from `tile.openstreetmap.org`, with no API key. Production needs a tile provider (`components/map/leaflet.ts:11-12`). Scroll-wheel zoom on the detail map turns on only after a click.
- **en-IN formatting everywhere:** `formatINR`, `formatRent`, `formatNumber` and `listingMeta` (`src/lib/utils.ts:22-55`). For shared listings with no BHK, the meta line reads "Shared rooms".

## 11. Test coverage (`npm run test:db`, `scripts/test-db.mjs`)

- Seed shape: 24 non-draft listings, 4 shared flats with rooms (`:34-37`).
- Anon can browse `listing_cards` (≥ 20 rows) (`:54-55`).
- Media RLS: a non-creator cannot insert `listing_media` (row-level security) or call `creator_reorder_media`. Media thresholds and reordering are covered (`:198-212`).
- Favourites drawer (`:549-560` onward):
  - `my_favourites` returns tenant1's 7 favourites.
  - An INACTIVE favourite still has its title and cover, while listings RLS hides the listing itself.
  - tenant2 sees none of tenant1's favourites, and anon is denied.
  - The seed contains every pill state.
- Account deletion removes favourites (`:641-655`).

Not covered by automated tests: the client-side filter-to-query mapping, `favouritePill` precedence (it is checked against seed data only), and the map, gallery and tour UI.

## 12. Known gaps / divergences from the prompt spec

1. **Undo after removing a "No longer available" favourite fails.** `fav_self_insert` requires `can_see_listing`, which is false for INACTIVE listings, so the re-insert is rejected by RLS and the toast's Undo errors (`20261130000300_listings.sql:318`, `FavouritesDrawer.tsx:105-106`).
2. **Re-favouriting resets state.** The upsert forces `archived:false`, and an Undo after removal creates a fresh `created_at`, which changes the drawer order.
3. **INACTIVE detail page shows the wrong message to tenants.** RLS hides the listing, so they get the "isn't on Dwello anymore" empty state rather than the S10-style teal notice. The teal branch in `PriceActions` is reachable only for RENTED listings, or for participants and admin viewing INACTIVE ones.
4. **Draft media is publicly readable.** The `listing-media` bucket is public-read for every object, so DRAFT media can be fetched by anyone who knows the path. Only the table rows are RLS-gated.
5. **Map silently truncates.** It shows at most 100 listings with no "more results" hint.
6. **BHK "4+" only covers 4–10.** Listings with more than 10 BHK are missed (negligible).
7. **Superseded checklist thresholds.** The 0300 `refresh_creator_checklist` (≥ 3 photos + 1 video; area photo + video) was replaced in migration 1200 (≥ 5 photos, ≥ 2 area items). Only the later definition is live.
8. **The Filters modal goes beyond the prompt** with a "Good for" group and a Parking switch that both write to `tags`. This matches the prompt's intent ("property type, BHK, furnishing, rent range, parking").
9. **Nearby location is coarse.** It resolves to the nearest locality centroid and searches by that name rather than by radius.
10. **The mobile Reserve bar only scrolls** to the inline price card; it does not open the dialog directly.

## 13. Source index

**Client**
- `src/features/search/`: `HomePage.tsx`, `MapPage.tsx`, `SearchBar.tsx`, `FilterChips.tsx`, `MonthCalendar.tsx`, `gridTransition.tsx`, `api.ts`, `localities.ts`
- `src/features/listings/`: `ListingDetailPage.tsx`, `ListingCard.tsx`, `PhotoTourPage.tsx`, `ChooseRoomModal.tsx`, `api.ts`, `detail/{Gallery,PriceCard,RoomPicker,Sections}.tsx`
- `src/features/favourites/`: `FavouriteButton.tsx`, `FavouritesDrawer.tsx`, `api.ts`
- `src/components/map/`: `leaflet.ts`, `ListingsMap.tsx`, `ListingPinMap.tsx`, `PinPicker.tsx`
- `src/lib/media.ts`, `src/lib/utils.ts`, `src/index.css` (grid transition and stale styles), `src/components/layout/AppShell.tsx` (rail, drawer and search carry-over), `src/app/router.tsx`

**Server**
- `supabase/migrations/20261130000300_listings.sql`: tables, view, RLS, creator/owner listing RPCs
- `supabase/migrations/20261130001100_favourite_cards.sql`: `my_favourites()`
- `supabase/migrations/20261130000800_storage.sql`: `listing-media` bucket and policies
- `supabase/migrations/20261130000400_leads_wallet.sql:498-523`: `get_listing_agent`
- `supabase/migrations/20261130001200_creator_field_app.sql`: current checklist thresholds, `creator_reorder_media`

**Tests**
- `scripts/test-db.mjs`
