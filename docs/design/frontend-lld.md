# Dwello Frontend — Low-Level Design

Status: code as of 2026-12-01 (incl. 1700 fixes). Read with [frontend-hld.md](frontend-hld.md). Business rules and RPC internals live in [../specs/features/](../specs/features/); fix status in [../specs/known-issues.md](../specs/known-issues.md). `path:line` is relative to `src/`.

## 0. Route table

| Path | Component (file) | Guard | Shell | Design |
|---|---|---|---|---|
| `/signup` | `SignUpPage` (`features/auth/SignUpPage.tsx`) | redirects to `?next` if signed in with profile (`:32`) | none | S06 |
| `/settings` → `personal` · `/personal` · `/notifications` · `/blocked` · `/help` · `/delete-account` | `Navigate` · `PersonalInfoPage` · `NotificationsPage` · `BlockedUsersPage` · `HelpPage` · `DeleteAccountPage` (all lazy, `features/settings/`) | `RequireAuth` around the shell content (`SettingsShell.tsx:36`) | Settings (delete: no nav) | — · S20–S23 · S25 · S26 · S27 · S24 |
| `/` | `HomePage` (`features/search/HomePage.tsx`, eager) | public | App | S01, S02, S14 |
| `/map` | `MapPage` (lazy) | public | App | — (S01 language) |
| `/listing/:id` | `ListingDetailPage` (lazy) | public | App | S11, S12, S05 |
| `/listing/:id/photos` | `PhotoTourPage` (lazy) | public | App | S13 |
| `/join` | `RolePickerPage` (`features/auth/RolePicker.tsx:94`, eager) | public; auth on pick | App | S19 |
| `/calendar` | `CalendarPage` (lazy) | `RequireAuth` "Log in to see your visits." | App | — |
| `/owner`, `/owner/new` | `OwnerDashboard`, `OwnerRequestForm` (lazy) | `RequireRole owner` → `/join` | App | — |
| `/creator`, `/creator/assignment/:id` | `CreatorDashboard`, `CreatorTaskPage` (lazy) | `RequireRole creator` → `/` | App | — |
| `/broker`, `/broker/wallet` | `BrokerDashboard`, `WalletPage` (lazy) | `RequireRole broker` → `/join` | App | — |
| `/admin` (`?tab=`) | `AdminConsole` (lazy) | `RequireRole admin` → `/` | App | — |
| `*` | `NotFound` (`app/NotFound.tsx`) | — | App | — |
| drawers/modals | `FavouritesDrawer` S03, `MessagesDrawer`+`ChatView` S04/S07–S10, `AuthDialog` S15, `RolePickerDialog` S16, `ReportDialog` S17, `BlockDialog` S18, `ProfileMenu` S14 | — | App | — |

Router: `app/router.tsx:32-65`; lazy wrapper `S(el)` = `<Suspense fallback={<Spinner/>}>` (`:30`).

## 1. Query-key registry

| Key | Source | Hook (file) | Invalidated by |
|---|---|---|---|
| `['me','profile',uid]`, `['me','roles',uid]` | `profiles`, `user_roles` | `AuthProvider.tsx:47-56` | `refresh()` → `['me']`; any auth change → all |
| `['me','auth-methods']` | rpc `my_auth_methods` | `PersonalInfoPage.tsx:40` | `['me']` |
| `['app-config']` | `app_config` (staleTime 60 s) | `AuthProvider.tsx:57`, `AdminConsole.tsx:216` | `admin_update_config` |
| `['auth-settings']` | `GET /auth/v1/settings` (10 min, retry 0) | `authSettings.ts:15` | — |
| `['server-offset']` | rpc `server_now` (5 min) | `lib/serverTime.ts:10` | — |
| `['listings','search',f]` (infinite) / `['listings','count',f]` / `['listings','list',f]` / `['listings','places']` / `['listings','nearby',id]` | `listing_cards` view | `search/api.ts:105-176`, `listings/api.ts:38` | `owner_set_listing_status` → `['listings']` |
| `['listing',id]`, `['listing',id,'agent']` | `listings`+`rooms`+`listing_media`; rpc `get_listing_agent` | `listings/api.ts:11-35` | — (staleTime) |
| `['favourites',uid]` | rpc `my_favourites` | `favourites/api.ts:18` | toggle/archive/remove → `['favourites']` |
| `['reservations','mine',uid]` | rpc `my_reservations` | `reservations/api.ts:24`, dup `calendar/api.ts:14` | reserve/cancel/schedule; Realtime `calendar:` |
| `['calendar',uid]` | rpc `my_calendar` | `calendar/api.ts:10` | reserve/cancel/schedule/accept; Realtime |
| `['contact',eventId]` | rpc `get_counterpart_contact` | `calendar/api.ts:19` | schedule; Realtime `calendar:` |
| `['threads',uid]` (60 s poll) / `['threads','mine',uid]` | rpc `my_threads` | `messaging/api.ts:19`, `reservations/api.ts:33` | send, block, reserve; Realtime |
| `['messages',tid]` | `messages` table | `messaging/api.ts:29` | patched by send + Realtime; block → `['messages']` |
| `['thread-listing',lid]`, `['attachment',path]` (50 min) | `listings`; storage signed URL | `messaging/api.ts:37-57` | — |
| `['notifications','list',uid]`, `['notifications','unread',uid]` (120 s poll) | `notifications` (type ∈ `BELL_TYPES`, 30 newest); rpc `my_notification_summary` | `notifications/api.ts:7-23` | mark-all → `unread`; Realtime → all |
| `['notification-prefs',uid]` | `notification_prefs` | `NotificationsPage.tsx:19` | optimistic set |
| `['blocked-users',uid]` | rpc `my_blocked_users` | `BlockedUsersPage.tsx:17` | block/unblock |
| `['owner','properties'\|'calendar',uid]` | rpc `my_owner_requests`, `my_calendar` | `OwnerDashboard.tsx:29-41` | owner mutations; Realtime `owner-notifs:` |
| `['creator','assignments'\|'profile',uid]`, `['creator','task',id]` | `creator_assignments` + rpc `my_creator_requests` + `listings`; `creator_profiles`; task bundle | `CreatorDashboard.tsx:30,138`, `CreatorTaskPage.tsx:30` | every creator mutation → `['creator']`; Realtime |
| `['broker','inbox'\|'wallet'\|'metrics'\|'profile'\|'ledger'\|'topups',uid]` | rpc `broker_lead_inbox` (60 s poll), `wallets`, `my_broker_metrics`, `broker_profiles`, `my_wallet_ledger`, `wallet_topup_requests` | `BrokerDashboard.tsx:37-285`, `WalletPage.tsx:23-26` | broker mutations, schedule; Realtime |
| `['admin', …]` (`unassigned-requests`, `creators`, `creators-full`, `unassigned-leads`, `brokers`, `requests`, `leads`, `topups`, `reports`, `user-search`, `activity`) | `admin_*` RPCs + tables | `features/admin/*` | admin mutations → `['admin']` |

## 2. auth

| Component | Responsibility | Key props / API |
|---|---|---|
| `AuthProvider` (`AuthProvider.tsx:32`) | Session (`getSession` + `onAuthStateChange`), profile, roles, config; deleted-account sign-out | ctx `{session,userId,profile,roles,hasRole,activeMode,config,loading,needsProfile,refresh,signOut}` |
| `AuthModalProvider` (`AuthModal.tsx:30`) | Holds open/reason/pending callback; forces the profile step when `session && needsProfile` | `useAuthModal().open(reason?, {onSuccess?})` |
| `AuthDialog` (`AuthModal.tsx:83`) | S15 steps identify → otp → profile; OAuth buttons | `open, reason, initialStep, forced, onDone` |
| `SignUpPage` | S06; Google OAuth to `origin+next`; email via modal → `navigate(next)` | `?next=` through `safeNext` (`:15`) |
| `RolePickerPage` / `RolePickerDialog` (`RolePicker.tsx:94,132`) | S19 / S16; shared `useChooseRole`; agent localities step | dialog: `open, onOpenChange` |
| `RequireAuth` / `RequireRole` (`guards.tsx`) | UI gates | `reason`, `role` |

### State machine — auth modal (`AuthModal.tsx:20,88-166`)
```mermaid
stateDiagram-v2
  [*] --> identify
  identify --> otp: signInWithOtp ok (cooldown=30s)
  identify --> identify: zod error / PHONE_NOT_CONFIGURED / authErrorMessage
  otp --> otp: wrong/expired code · resend (after cooldown)
  otp --> identify: "Use a different email/number"
  otp --> profile: verifyOtp ok && profiles.first_name null
  otp --> done: verifyOtp ok && first_name → toast "Welcome back"
  profile --> done: rpc complete_signup → refresh()
  profile --> [*]: forced && "Not you? Log out"
  done --> [*]: setOpen(false), setTimeout(pending.onSuccess, 0)
```
- Identifier: `EMAIL_RE` or `PHONE_RE=/^(?:\+?91)?[6-9]\d{9}$/` after `normalisePhone` (strip spaces/brackets/dashes, leading 0) (`:60-68`); phone → `+91XXXXXXXXXX`. OTP input digits-only, 6 max; errors: `/banned/` → deleted-account copy, `/expired/` → expired copy, else "didn't work" (`:139-141`). Profile zod: names 1–60, DOB ≥ 1900-01-01 and ≤ today−18y (`:71-78`).
- `forced` blocks outside-click/Esc (`:188`). Closing manually clears `pending` (`:54`). OAuth: `providerEnabled(settings,'google'|'apple') === false` → inline copy; else `signInWithOAuth({redirectTo: location.href})` (`:168-175`).

### Role picker
`pick(role)`: signed-out → `openAuth('Log in to start listing on Dwello.', {onSuccess: go})`; broker without role → localities step (options = `SERVICE_LOCALITIES` ∪ `usePlaces()` localities, ≥ 1 required) → rpc `choose_listing_role(p_role, p_localities)` → `refresh()` → toast → `navigate(MODE_HOME[role])` (`RolePicker.tsx:31-53`).

### Sequence — sign-in + resume pending action (favourite example)
```mermaid
sequenceDiagram
  actor U as User
  participant FB as FavouriteButton
  participant AM as AuthModalProvider
  participant GT as GoTrue
  participant AP as AuthProvider
  participant DB as PostgREST
  U->>FB: click heart (signed out)
  FB->>AM: open("Log in to save homes…", {onSuccess: toggle.mutate({on:true})})
  U->>AM: email → signInWithOtp({email, shouldCreateUser}) (pending.current = cb)
  U->>AM: 6-digit code
  AM->>GT: verifyOtp({email, token, type:'email'})
  GT-->>AP: onAuthStateChange(session) → setSession, invalidateQueries()
  AM->>DB: profiles.select(first_name), then refresh() → invalidate ['me']
  alt first_name present
    AM->>AM: toast "Welcome back", onDone()
  else new user
    AM->>DB: rpc complete_signup(first,last,dob)
    AM->>AP: refresh(), toast "Welcome to Dwello", onDone()
  end
  AM->>FB: close, setTimeout(cb, 0) → toggle (uid via auth.getUser() if hook not re-rendered)
  FB->>DB: favourites.upsert({user_id, listing_id, archived:false}) → invalidate ['favourites']
```

## 3. Shell (components/layout)

Layout is in HLD §6. Contracts: `ShellProvider` (`ShellContext.tsx:17`) holds `drawer: 'favourites'|'messages'|null`, `threadId`, `rolePickerOpen`; `openFavourites()` toggles, `openMessages(id?)` sets the thread then opens. `AppShell` (`AppShell.tsx:59`) uses `railItems(session ? activeMode : 'tenant')` and closes the drawer on every `pathname` change (`:65`). `ProfileMenu` mode switch = rpc `set_active_mode(p_mode)` → `refresh()` → `navigate(MODE_HOME[m])`; "listing mode" picks owner, else broker, else opens S16 (`ProfileMenu.tsx:28-73`). `DemoPersonaSwitcher` renders only if `config.demo_mode` (`:25`).

## 4. search

| Component / hook | Responsibility | Key props |
|---|---|---|
| `HomePage` | URL ⇄ filters, infinite grid, sentinel, swap transition, mobile Map pill | — |
| `MapPage` | Same params; `useListingList` (≤ 100) → pins; selected card overlay; list with "Show on map" | — |
| `SearchBar` | Where combobox / Budget / Move-in popovers; local `draft` synced from `value` | `value, onSearch` |
| `FilterChips` + `FiltersDialog` | Type & tag chips apply immediately; modal edits a draft with live `useListingCount` | `value, onChange` |
| `MonthCalendar` | IST day grid, roving focus | `value, onChange, minDate, maxDate` |
| `useSwapTransition` / `Hold` (`gridTransition.tsx`) | Animate result-set swaps | `setId, containerRef` / `hold` |
| `localities.ts` | Recent places (`dwello:recent-places`, max 4) | — |

### Algorithm — URL codec (`search/api.ts:29-62`)
- Params: `where`, `min`, `max`, `movein` (yyyy-MM-dd), `type`, `bhk`, `furnishing`, `tag` (comma lists). `parseFilters`: numbers must be finite; budget clamped to `[5000, 200000]` and rounded; `min>max` swapped; enums whitelisted (`HOME|FLAT|SHARED`, `FULLY|SEMI|UNFURNISHED`, `FAMILY|PARKING|NEAR_METRO`); `bhk` ∈ 1–4, deduped and sorted; bad dates dropped.
- `filtersToParams`: emits only set fields, so empty filters = empty query string (`hasFilters = key.length > 0`). Pages memo on `sp.toString()` so object identity changes only when the URL does (`HomePage.tsx:19-20`).

### Algorithm — query builder (`searchQuery`, `search/api.ts:73-98`)
`listing_cards` with `count:'exact'`, `status=PUBLISHED`. Where text is cleaned (`[,()*%\\.:"]` → space) then `or(locality|city|title|display_type ilike *w*)`; move-in adds `or(available_from.is.null, available_from.lte.d)`; both groups nested in one `or(and(…))`. Budget ends are open (`min>5000`, `max<200000` only). `bhk 4` expands to `4…10`. Tags use `contains`. Paging: order `published_at desc nulls last, id asc`, `range(p*12, p*12+11)`; `getNextPageParam` from `count`.

### Algorithm — grid view-transition (`gridTransition.tsx`)
1. `useSwapTransition(q.data.pages[0])`: a new first page ≠ `shown` ⇒ `swapping=true`; `Hold` keeps rendering the previous children.
2. `swapCards`: skip if no `document.startViewTransition`, tab hidden or reduced motion. Name on-screen `[data-vt-card]` wrappers `dw-card-<id>`, add `:root.dw-grid-vt`. Inside `startViewTransition(update)`: `flushSync(commit)`; name new on-screen cards (unique names only); cards not present before get staggered `animation-delay` (+30 ms each, cap 6) via an injected `<style>`.
3. `finished` → `cleanUp()` only if this is still the latest transition (`running === t`). CSS in `index.css:35-68`: old-only = fade/scale out 180 ms, new-only = fade in 320 ms after 120 ms, groups glide 420 ms.
4. Meanwhile `isPlaceholderData` dims cards (`.dw-stale`, after 150 ms) and shows `.dw-progress`; infinite load is paused while stale/swapping (`HomePage.tsx:31`).

### Where combobox (`SearchBar.tsx:131-254`)
Options: "Nearby location" + (no query: recents then top places up to 6; query: substring matches on name/city, prefix matches first, 7 max). ↑/↓ cycles `highlight`, Enter picks or submits, Esc closes. Nearby: geolocation (10 s timeout, 5 min cache) → `nearestPlace` (equirectangular distance over locality centroids, `api.ts:179`). Picking Where advances focus to Budget; a preset advances to Move-in.

## 5. listings

| Component | Responsibility | Key props |
|---|---|---|
| `ListingDetailPage` | Loads `useListing`; `?room=` (first AVAILABLE fallback, `replace`); title effect; Share (Web Share on coarse pointer, else clipboard) | — |
| `Gallery` | 1+2+1 grid, first image eager `detail`, others `card`; tiles link to tour with `state.focus` | `listingId, photos, title, total` |
| `PriceCard` / `PriceActions` / `MobileReserveBar` | `priceRows` (room numbers win, broker fee only WITH_BROKER); CTA logic; Report link | `listing, room, rooms` |
| `RoomPicker` / `ChooseRoomModal` | S12 radio cards; S05 vertical tabs, `roomPhotos` (room's own then untagged property photos, max 3); Select disabled if occupied | `rooms, media, value, onChange/onSelect` |
| `Sections` | `InAGlance`, `DetailsAndAmenities`, `WhereYoullBe` (`ListingPinMap`), `MeetYourAgent` (`useListingAgent`, conflict #3), `ThingsToKnow`, `NearbyCarousel` (`useNearbyListings`: same locality, top up from city, ≤ 12) | `listing` |
| `PhotoTourPage` | `buildTourSections` (property grouped by room name or section in `sort_order`, then one "Area"); scroll to `state.focus`; lightbox | — |
| `ListingCard` | variants `grid\|horizontal\|compact`; RENTED/INACTIVE → "No longer available" pill | `listing, variant, pill, actions` |

`PriceActions` decision (`PriceCard.tsx:75-125`): RENTED/INACTIVE → teal notice · caller is owner/assigned broker/creator → "This is your listing" · active reservation (`ACTIVE_RESERVATION`) → status card with unlock time + "View in calendar" · else "Reserve a visit" (auth-gated with resume) · plus "Message owner/agent" when a `my_threads` row exists for the listing (conflict #1).

## 6. favourites

| Hook (`favourites/api.ts`) | Call | Invalidation |
|---|---|---|
| `useFavourites` | rpc `my_favourites` → `FavouriteRow` (survives INACTIVE listings) | — |
| `useFavouriteIds` | derived `Set` | — |
| `useToggleFavourite` | `favourites.upsert` / `.delete`; resolves uid via `auth.getUser()` if the hook still has no user (resume-after-login) | `['favourites']` on settle |
| `useSetFavouriteArchived` | `favourites.update({archived})` | `['favourites']` |
| `useRemoveFavouriteWithUndo` | deferred delete (below) | `['favourites']` |
| `favouritePill` | NO_LONGER_AVAILABLE (RENTED/INACTIVE/gone) > VISIT_SCHEDULED (tenant event SCHEDULED/UNLOCKED) > CONTACTED (reservation REQUESTED/FINDING_AGENT/AGENT_ASSIGNED) | — |

### State machine — undo-deferred delete (`favourites/api.ts:64-85`, known-issue #6 fix)
```mermaid
stateDiagram-v2
  [*] --> Hidden: setQueryData(filter row out), toast "Removed … Undo"
  Hidden --> Restored: Undo → settled=true, invalidate ['favourites'] (row reappears, archived/position intact)
  Hidden --> Deleting: toast onAutoClose / onDismiss && !settled
  Deleting --> Gone: favourites.delete ok → invalidate
  Deleting --> Restored: error → toast "Couldn't remove…" → invalidate
```
`FavItem` also supports touch swipe-left ≥ 88 px to archive/unarchive (pointer events, vertical scroll wins, click suppressed after a swipe) and archive Undo via a second mutation (`FavouritesDrawer.tsx:89-116`).

## 7. reservations & calendar

| Hook | Call | Invalidation |
|---|---|---|
| `useReserveVisit` (`reservations/api.ts:42`) | rpc `reserve_visit(p_listing, p_visit_datetime ISO, p_room?)` | `reservations`, `threads`, `calendar` |
| `useCancelReservation` (both `reservations/api.ts:55` and `calendar/api.ts:37`) | rpc `cancel_reservation(p_reservation)` | `reservations`, `calendar` |
| `useMyCalendar` / `useMyReservations` | rpc `my_calendar` / `my_reservations` | Realtime `calendar:{uid}` |
| `useCounterpartContact(eventId, enabled)` | rpc `get_counterpart_contact` → first row or null; enabled only once server-now ≥ `unlock_at` | — |
| `useScheduleVisit` | rpc `schedule_visit(p_event, p_datetime)` | `calendar`, `contact`, `reservations`, `broker` |
| `useCalendarRealtime` | channel `calendar:{uid}` (HLD §9) | — |

### State machine — Reserve-visit dialog (`ReserveVisitDialog.tsx:13-58`)
```mermaid
stateDiagram-v2
  [*] --> pick: open → reset date/slot/room(initialRoomId or first AVAILABLE), reserve.reset()
  pick --> confirm: Continue [date && slot && !slotDisabled && (!SHARED || roomId)]
  confirm --> pick: "Change"
  confirm --> confirm: reserve error → inline role=alert (AppError copy)
  confirm --> done: reserve_visit ok → threads.refetch()
  done --> [*]: "Message owner" (WITHOUT_BROKER, thread exists) / "My visits"
```
- Slots: 21 × 30 min, 09:00–19:00 IST (`VISIT_SLOTS`, `:16`); date range today…+59 days; a slot is disabled when `istInstant(d,h,m) < serverNow + 2h` (`useServerNow(30_000)`); a day with all slots disabled shows "No times left". Done copy: WITH_BROKER → "Finding your agent…"; WITHOUT_BROKER → owner confirms, chat available.

### Calendar page (`CalendarPage.tsx`)
- Items: tenant mode → `my_reservations` mapped by `fromReservation`; other modes → `my_calendar` rows with `my_role ≠ tenant` via `fromEvent` (labels, `who`, `contact` rule: never for an owner on an agent-hosted visit, `schedule` when host and DRAFT/SCHEDULED, `needsAction` when host and DRAFT) (`:33-62`).
- Views month/week/agenda; view persisted in `localStorage['dwello:cal-view']` (default agenda). Weeks start Sunday (`startOfWeek` default); `MiniMonth` starts Monday (known).
- Agenda: upcoming = live and `at ≥ serverNow−1h`; "Needs your action"/"Waiting on an agent" group first; past & cancelled collapsible.
- `ItemCard`: `ContactUnlockCard`, Schedule/Reschedule (`ScheduleVisitDialog`), Message (`openMessages(threadId)`), Cancel (allowed while status ∉ UNLOCKED/HANDED_OFF/CANCELLED and serverNow < `unlock_at`). `ScheduleVisitDialog`: same 21 slots, min lead 2 h (visit) / 1 h (owner meeting), date ≤ +60 days; button copy distinguishes Confirm / Propose / Keep / Save new time (`:59-65`).

### Algorithm — server clock (`lib/serverTime.ts`)
- `useServerOffset`: `t0=Date.now()`; rpc `server_now`; `t1`; `offset = server − (t0 + (t1−t0)/2)` (RTT midpoint); cached 5 min; 0 until loaded.
- `useServerNow(ms=1000)`: state `Date.now()+offset`, re-armed `setInterval` whenever offset/interval changes. `useCountdown(deadline)`: `ms = max(0, deadline − now)`; label `Hh MMm` when ≥ 1 h else `MM:SS`; `expired = !!deadline && ms === 0`.
- `ContactUnlockCard.remaining()` adds a days form (`2d 4h`) (`ContactUnlockCard.tsx:9-15`). Consumers: lead/creator offer timers (1 s), contact unlock (1 s), reserve/schedule slot grids (30 s), agenda (60 s), cancel window (30 s).

### Sequence — reserve a visit (With-Broker)
```mermaid
sequenceDiagram
  actor T as Tenant
  participant PA as PriceActions
  participant RV as ReserveVisitDialog
  participant DB as Postgres (RPC)
  participant RT as Realtime
  T->>PA: Reserve a visit (auth-gated, resumes)
  PA->>RV: open, slots < serverNow+2h disabled
  T->>RV: date + slot (+ room) → Continue → Confirm
  RV->>DB: rpc reserve_visit(listing, ISO, room?)
  DB-->>DB: validate_visit_slot, create TENANT_LEAD, dispatch_next_attempt
  DB-->>RV: visit_reservations row (FINDING_AGENT)
  RV->>RV: invalidate reservations/threads/calendar, step=done
  DB-->>RT: notifications INSERT (later: AGENT_ASSIGNED)
  RT-->>T: AppShell toast + invalidate all, PriceActions shows status card
```
Errors (e.g. `SLOT_TOO_SOON`, `ALREADY_RESERVED`, `CANNOT_RESERVE_OWN_LISTING`, `ROOM_REQUIRED`, `LISTING_UNAVAILABLE`) render inline on the confirm step and are also toasted by the global mutation `onError`.

## 8. leads (agent) & wallet

| Piece | Call | Notes |
|---|---|---|
| Inbox `['broker','inbox',uid]` | rpc `broker_lead_inbox`, 60 s poll | split: offered = PENDING && `is_current`; mine = `accepted_by_me && ACCEPTED`; past = rest (`BrokerDashboard.tsx:68-70`) |
| `OfferCard` accept | rpc `accept_lead(p_attempt, p_idempotency_key)` | key from `sessionStorage['dwello:accept-key:<attempt>']` (fallback `<attempt>-accept`) so retries/double-clicks/reloads replay (`:24-33`) |
| `OfferCard` reject | rpc `reject_lead(p_attempt, p_reason?)` (≤ 500 chars) | — |
| Balance gate | `balance < token_cost` → "Top up to accept" link instead of Accept | server re-checks `INSUFFICIENT_BALANCE` |
| `MyLeadRow` | next action from `event_status`: DRAFT → Schedule; SCHEDULED; UNLOCKED; HANDED_OFF | opens `ScheduleVisitDialog`, chat |
| `MetricsPanel` | rpc `my_broker_metrics` | performance only (BR-009) |
| `LocalitiesCard` | rpc `set_broker_localities` | — |
| `WalletPage` | `wallets` balance, rpc `my_wallet_ledger`, `wallet_topup_requests` (20 newest) | rpc `broker_request_topup(p_tokens 10\|25\|50, p_note)`, `broker_cancel_topup` |

### Sequence — agent accepts a lead
```mermaid
sequenceDiagram
  actor A as Agent
  participant OC as OfferCard
  participant DB as Postgres
  participant RT as Realtime
  DB-->>RT: lead_attempts INSERT + notifications LEAD_OFFERED
  RT-->>OC: lead-attempts:{uid} → invalidate ['broker'] (+ AppShell toast)
  OC->>OC: useCountdown(deadline) on server clock, under 3 min → danger tone
  A->>OC: Accept · N tokens
  OC->>DB: rpc accept_lead(attempt, sessionStorage key for attempt)
  alt ok, or replay of the same key
    DB-->>OC: {tokens_charged, replayed} → toast, invalidate broker + calendar
    DB-->>RT: calendar_events INSERT (DRAFT) → invalidate broker + calendar
  else LEAD_EXPIRED / NOT_CURRENT_ATTEMPT / INSUFFICIENT_BALANCE
    OC->>OC: toast copy, invalidate ['broker']
  end
  A->>OC: Schedule visit → rpc schedule_visit → owner notified
```

## 9. owner & creator

### Owner
| Piece | Call | Notes |
|---|---|---|
| `OwnerDashboard` | rpc `my_owner_requests`, `my_calendar` | channel `owner-notifs:{uid}` → `['owner']` |
| `PropertyCard` | rpc `cancel_owner_request`, `owner_set_listing_status(RENTED\|INACTIVE\|PUBLISHED)` | confirm dialog; invalidates `owner` (+`listings`) |
| `OwnerRequestForm` | rpc `submit_owner_request(…, p_preferred_onsite_datetime ISO, p_lat/lng)` | zod + `superRefine`: locality "other", BHK unless SHARED, available-from ≥ today, on-site ≥ now+2 h (client clock); 21 slots 09:00–19:00; `PinPicker` centred on locality centroid (`OwnerRequestForm.tsx:31-46`) |

### Creator
| Piece | Call | Notes |
|---|---|---|
| `useCreatorAssignments` | `creator_assignments` + rpc `my_creator_requests` + `listings` by request | inbox = PENDING && current; in progress = ACCEPTED, not submitted, not CANCELLED; published (`CreatorDashboard.tsx:60-62`) |
| `OfferCard` | rpc `creator_respond(p_assignment, p_accept, p_reason)` | 4 reject reasons; countdown via `useCountdown` |
| `AvailabilityCard` | rpc `creator_set_availability(status, weekly_slots, localities?)` | 07:00–21:00 half-hour pickers |
| `CreatorTaskPage` | task bundle; rpc `creator_submit` | open task persisted `localStorage['dwello:creator-open-task:<id>']`; offline banner |
| `ListingTask` | rpc `creator_save_listing(p jsonb)`, `creator_set_address`, `creator_upsert_room`; `rooms.delete` | `missingFields()` mirrors checklist; local draft (below) |
| `VerificationTask` / `PaymentTask` | rpc `creator_mark_verified(notes, checks)`, `record_onsite_payment(mode, reference?)` | — |
| `MediaUploader` / `MediaGrid` | TUS + `listing_media.insert/delete`; rpc `creator_reorder_media`, `creator_tag_media` | drag-and-drop + ←/→ reorder, re-tag section/room, 2-step delete |

**Listing draft autosave** (`ListingTask.tsx:76-97`): key `dwello:creator-draft:<assignment>`; `watch()` debounced 600 ms → `{at, values}`; on mount restore if `at > listing.updated_at` (banner + Discard), else delete; cleared on successful save.

### State machine — upload queue item (`MediaUploader.tsx:21-117`)
```mermaid
stateDiagram-v2
  [*] --> queued: add(files) after validateFile
  queued --> preparing: scheduler (≤2 active)
  preparing --> uploading: prepareImage → object path → uploadResumable
  uploading --> saving: tus success (+ video poster upload)
  saving --> done: listing_media.insert ok → onChanged()
  done --> [*]: removed after 1.5 s
  preparing --> error: prepare failed (failedAt=uploading)
  uploading --> error: tus onError (failedAt=uploading)
  saving --> error: insert failed (failedAt=saving)
  error --> queued: Retry / window 'online' (failedAt=uploading → tus resumes)
  error --> saving: Retry when failedAt=saving && path (insert only)
  queued --> [*]: Cancel (abort handle)
  uploading --> [*]: Cancel / unmount (abort, fingerprint kept)
```

### Algorithm — image prep & TUS (`creator/upload.ts`)
- `validateFile`: `image/*` or mp4/quicktime/webm; ≤ 200 MB. `prepareImage`: skip non-images; skip jpeg/png/webp < 1.5 MB; else `createImageBitmap(imageOrientation:'from-image')`, scale to ≤ 2560 px, canvas → JPEG q0.85; keep original if not smaller; non-web formats (HEIC) that fail to decode → error.
- `capturePoster`: muted `<video>` metadata load (15 s timeout), seek `min(0.5, duration/2)`, ≤ 1280 px JPEG q0.8; uploaded as `<path>-poster.jpg` via simple upsert.
- `uploadResumable`: endpoint `/storage/v1/upload/resumable`; `chunkSize 6 MiB`; `uploadDataDuringCreation`; `retryDelays [0,1s,3s,5s,10s,20s,30s,60s]`; `onShouldRetry` for status 0/409/423/429/5xx only; headers `apikey`, `x-upsert:false`; `onBeforeRequest` sets a fresh `Bearer` from `getSession()`; metadata `{bucketName, objectName, contentType, cacheControl}`; `removeFingerprintOnSuccess`.
- Resume: `findPreviousUploads()` → match same bucket and same `<listingId>/<scope>` prefix → `resumeFromPreviousUpload` and **resolve with the original object path**. Errors: body `/exists/` → "already uploaded"; RLS/403 → "can't upload to this listing anymore"; else online/offline retry copy.

### Sequence — creator upload with resume
```mermaid
sequenceDiagram
  actor C as Creator
  participant MU as MediaUploader
  participant TU as tus-js-client
  participant LS as localStorage (tus fingerprints)
  participant ST as Storage TUS
  participant DB as PostgREST
  C->>MU: pick video.mp4 → queued → preparing → object L/property/uuid.mp4
  MU->>TU: new Upload(file, 6 MiB chunks), findPreviousUploads()
  TU->>LS: fingerprint lookup
  alt unfinished upload of the same file under L/property
    LS-->>TU: {uploadUrl, objectName: L/property/old.mp4} → path = old
    TU->>ST: HEAD offset, PATCH from offset
  else fresh
    TU->>ST: POST create + first chunk
  end
  loop each chunk (fresh Bearer per request)
    TU->>ST: PATCH
    ST--xTU: drop / 409 / 423 / 429 / 5xx → back-off retry
  end
  ST-->>TU: complete → fingerprint removed
  MU->>ST: capturePoster → uploadSmall(path-poster.jpg)
  MU->>DB: listing_media.insert(path, poster, section, room, sort_order) → onChanged → invalidate ['creator']
```

## 10. messaging

| Hook (`messaging/api.ts`) | Call | Notes |
|---|---|---|
| `useThreads(enabled)` | rpc `my_threads`, 60 s poll | drawer only fetches while open |
| `useMessages(tid)` | `messages` where `thread_id` order `created_at` | — |
| `useSendMessage(tid)` | optional storage upload `chat-attachments/{tid}/{uuid}.{ext}` → `messages.insert(...).select().single()` | optimistic temp row (below) |
| `useMessagesRealtime(tid)` | channel `messages:{tid}` INSERT/UPDATE | dedupe by id; INSERT drops sender's pending rows; UPDATE merges (read receipts) |
| `useAttachmentUrl(path)` | `createSignedUrl(path, 3600)`, staleTime 50 min | private bucket |
| `markThreadRead(tid)` | rpc `mark_thread_read` | fired when any incoming message is unread (`ChatView.tsx:38`) |
| `attachmentProblem(f)` | jpeg/png/webp/pdf, ≤ 10 MB | checked on pick and in mutation |

**ChatView** (`ChatView.tsx`): `panel: chat|details`; `dialog: report|block|unblock`; composer disabled states in priority order: listing RENTED/INACTIVE (teal S10 banner) → `blocked_by_me` → `counterpart_deleted` → `blocked` → composer. Enter sends, Shift+Enter newline, max 4000 chars. "Seen" only on the last own non-pending message with `read_at`. Day separators via IST `isToday/isYesterday`. Hint "Phone numbers and emails are hidden…" while `!thread.unlocked`.

**Masking display**: the client never masks or linkifies. The `messages_before_insert` trigger rewrites phone/e-mail patterns before the row is stored; `onSuccess` replaces the optimistic row with the server row (`api.ts:90-95`), so the sender sees the masked text too. Bodies render as `whitespace-pre-wrap` plain text.

### Sequence — chat send with attachment
```mermaid
sequenceDiagram
  actor U as User
  participant CV as ChatView
  participant SM as useSendMessage
  participant QC as Query cache ['messages',tid]
  participant ST as Storage chat-attachments
  participant DB as PostgREST (messages trigger)
  participant RT as Realtime messages:{tid}
  U->>CV: attach photo.jpg + text → Send (attachmentProblem ok, clear composer)
  SM->>QC: onMutate: cancel, snapshot, append temp {pending, localPreview: blob URL}
  SM->>ST: upload {tid}/{uuid}.jpg (upsert:false)
  SM->>DB: insert {thread_id, sender_id, body, attachment_*}
  DB-->>DB: before-insert: participant, block, closed listing, path prefix, mask contacts
  DB-->>SM: stored (masked) row → onSuccess: drop temp + dup, append row, sort, invalidate ['threads']
  DB-->>RT: INSERT → other participant appends, read → UPDATE read_at → "Seen"
  alt error (e.g. BLOCKED, RECIPIENT_DELETED, INVALID_ATTACHMENT)
    SM->>QC: restore snapshot, CV restores draft + file, toast copy
  end
```
Failed sends leave the uploaded object orphaned (known-issues, open).

## 11. moderation

`ReportDialog` (S17, `threadId?` or `listingId?`): steps `reason` (SPAM · FAKE_LISTING · INAPPROPRIATE · OTHER) → `details` (optional, ≤ 2000) → rpc `submit_report(p_reason, p_details, p_thread, p_listing)`; errors inline. `BlockDialog` (S18) / `UnblockDialog` (`userId, name`): rpc `block_user` / `unblock_user` → invalidate `threads`, `blocked-users`, `messages` (`moderation/api.ts:16-26`).

## 12. notifications

| Piece | Behaviour |
|---|---|
| `NOTIFY` (`copy.ts:15-85`) | 20 types → `{icon, title(p), body?(p), href(p)}`; `href` returns a path or `{thread}`; admin items deep-link to `/admin?tab=agents\|reports` (unassigned queues → `/admin`) |
| `BELL_TYPES` | `Object.keys(NOTIFY)`; list query filters to these, so `NEW_MESSAGE` never appears in the bell |
| `useUnreadCount` | rpc `my_notification_summary` → `unread`, 120 s poll; badge `9+` cap |
| `useNotifications(open)` | 30 newest, fetched only while open |
| `useMarkAllRead` | rpc `mark_notifications_read({})` → invalidate `unread` |

### Sequence — notification bell
```mermaid
sequenceDiagram
  participant DB as Postgres (notify())
  participant RT as Realtime notifications:{uid}
  participant AS as AppShell.useNotificationStream
  participant NB as NotificationBell
  participant QC as Query cache
  DB-->>RT: INSERT {type, payload}
  RT-->>AS: payload
  alt type == NEW_MESSAGE
    AS->>QC: invalidate ['threads'] (unread badges)
  else
    AS->>AS: toast(NOTIFY[type].title(payload))
    AS->>QC: invalidateQueries() (all, incl. unread count)
  end
  NB->>QC: unread count → badge (9+ cap)
  Note over NB: user opens popover → fetch 30 newest of BELL_TYPES
  NB->>DB: unreadAtOpen = unread ids, rpc mark_notifications_read → invalidate unread
  NB->>NB: unreadAtOpen rows stay bold + dot until close, click → href(payload)
  NB->>NB: navigate(path) or shell.openMessages(thread)
```

## 13. settings

| Page | State / algorithm | Calls |
|---|---|---|
| `PersonalInfoPage` | one row editable at a time (`editing`) | rpc `my_auth_methods`, `update_legal_name(p_full_name)` |
| `AvatarRow` + `AvatarCropDialog` | pick jpeg/png/webp ≤ 10 MB → crop → upload `avatars/{uid}/avatar-{ts}.jpg` (upsert) → `profiles.update({avatar_url})` → `refresh()` | storage + table |
| `ContactForm` (email/phone) | OTP change flow (below), 60 s resend cooldown on a local tick | `auth.updateUser`, `auth.resend`, `auth.verifyOtp(email_change\|phone_change)` |
| `PasswordForm` | pw + confirm | `auth.updateUser({password})` |
| `NotificationsPage` | optimistic toggle with snapshot rollback; account e-mail locked on | `notification_prefs.update` (3 columns) |
| `BlockedUsersPage` | list + `UnblockDialog` | rpc `my_blocked_users` |
| `DeleteAccountPage` | copy per `activeMode`; confirm | rpc `delete_my_account` → `signOut()` → `/` |

### Algorithm — avatar crop export (`AvatarCropDialog.tsx`)
`VIEW=280` px square, `OUT=512`. Base scale = cover (`max(VIEW/w, VIEW/h)`), zoom 1–3 on top. Offset clamped so the image always covers the square (`x ∈ [VIEW−w, 0]`). Zoom anchors at the centre: `off' = c − (c − off)·(nz/z)`. Export: 512² canvas, white fill, `drawImage(img, off·r, off·r, w·r, h·r)` with `r = OUT/VIEW`, JPEG q0.9. Pointer drag with capture; arrows pan, `+`/`-` zoom.

### State machine — OTP contact change (`PersonalInfoPage.tsx:185-274`)
```mermaid
stateDiagram-v2
  [*] --> entering
  entering --> entering: validate fails (format / same as current)
  entering --> sent: updateUser({email|phone}) ok → sentTo, cooldown 60s, focus OTP
  sent --> sent: Resend (after cooldown) → auth.resend(type *_change)
  sent --> entering: "Use a different …" (only while cooldown) → reset
  sent --> sent: verifyOtp error → "didn't work or has expired"
  sent --> saved: verifyOtp(*_change) ok → refresh() → toast → onDone
```
Address input is disabled while a code is pending; Save needs `sentTo` and a 6-digit code. Supabase keeps the old address until verify succeeds.

## 14. admin

`AdminConsole` tabs `queues|requests|creators|leads|agents|config|reports|activity`, value from `?tab=` (invalid → queues; `queues` clears the param) (`AdminConsole.tsx:21-30`).

| Tab | Reads | Writes |
|---|---|---|
| queues | `owner_requests` UNASSIGNED, `creator_profiles`+`profile_cards`, `leads` UNASSIGNED (+listings, reservations), `admin_broker_overview` | `admin_assign_creator`, `admin_assign_lead` |
| requests / creators | `admin_requests(status, city, search)`, `admin_creators`, `admin_search_users` (≥ 2 chars) | `admin_set_creator_localities`, `admin_grant_role('creator')` |
| leads / agents | `admin_leads(status,type)`, `admin_topup_requests`, `admin_broker_overview` | `admin_decide_topup`, `admin_set_broker_suspended`, `admin_credit_wallet` / `admin_correct_wallet` (idempotency key per dialog, regenerated on kind switch, `AdminLeads.tsx:158,174`) |
| config | `app_config` | `admin_update_config(p jsonb)` → invalidate `['app-config']` |
| reports | `admin_reports(status)` | `admin_set_report_status`, `admin_set_listing_inactive`, `admin_suspend_user` |
| activity | status counts from `listings`, `leads`, `visit_reservations`, `owner_requests` | — |

## 15. Error codes → UI copy

`AppError.code` is the prefix before `:`; copy from `ERRORS` (`lib/supabase.ts:33-91`, 57 codes). Every code raised in `supabase/migrations` has an entry and every entry is raised somewhere. Unknown text shows raw if < 120 chars.

| Domain | Codes |
|---|---|
| Auth / account | `AUTH_REQUIRED` "Please log in to continue." · `ROLE_REQUIRED` · `ROLE_NOT_SELF_SERVE` · `ACCOUNT_DELETED` · `ACCOUNT_SUSPENDED` · `NAME_REQUIRED` · `MUST_BE_18` · `INVALID_NAME` |
| Generic | `NOT_FOUND` · `NOT_ALLOWED` · `INVALID_STATE` "This has already been updated. Refresh…" · `INVALID_STATUS` · `IDEMPOTENCY_KEY_REQUIRED/CONFLICT` (generic retry) |
| Reservations | `LISTING_UNAVAILABLE` · `CANNOT_RESERVE_OWN_LISTING` · `ROOM_REQUIRED` · `ROOM_NOT_APPLICABLE` · `ALREADY_RESERVED` · `SLOT_TOO_SOON` "at least 2 hours" · `SLOT_TOO_FAR` "within the next 60 days" · `SLOT_INVALID` "9:00 AM and 7:00 PM" · `CANCEL_WINDOW_CLOSED` |
| Leads / wallet | `LEAD_EXPIRED` · `NOT_CURRENT_ATTEMPT` · `INSUFFICIENT_BALANCE` · `BROKER_SUSPENDED` · `INVALID_PACK` (10/25/50) · `TOPUP_ALREADY_PENDING` · `NOTE_REQUIRED` · `INVALID_AMOUNT` · `NOT_A_BROKER` |
| Owner / creator | `OFFER_EXPIRED` · `NOT_PENDING` · `REQUEST_CANCELLED` · `CHECKLIST_INCOMPLETE` · `HIGHLIGHTS_MUST_NOT_REFERENCE_REVIEWS` · `NOT_DRAFT` · `NOTES_REQUIRED` · `VERIFICATION_CHECKS_REQUIRED` · `PIN_OUTSIDE_INDIA` · `ADDRESS_REQUIRED` · `INVALID_SLOTS` · `LOCALITIES_REQUIRED` · `NOT_A_CREATOR` · `ROOMS_ONLY_FOR_SHARED` · `NOT_PUBLISHED_YET` · `ONSITE_TOO_SOON` · `AVAILABLE_FROM_IN_PAST` · `BHK_REQUIRED` · `LISTING_TAKEN_DOWN` |
| Chat / moderation | `BLOCKED` · `RECIPIENT_DELETED` · `NOT_A_PARTICIPANT` · `INVALID_ATTACHMENT` · `CANNOT_BLOCK_SELF` · `CANNOT_SUSPEND_SELF` |

Non-RPC error copy: GoTrue → `authErrorMessage` (phone provider, banned, rate limit, SMTP, signups disabled; `authSettings.ts:38-48`); TUS → upload copy (§9); attachments → `attachmentProblem`; geolocation → per-component copy. Code-specific handling: `OfferCard` refetches the inbox on `LEAD_EXPIRED|NOT_CURRENT_ATTEMPT|INSUFFICIENT_BALANCE` (`BrokerDashboard.tsx:139`); creator `OfferCard` refetches on any error.

## 16. Device storage keys

localStorage: `sb-<ref>-auth-token` (supabase-js session) · `dwello:recent-places` (`search/localities.ts:5`) · `dwello:cal-view` (`CalendarPage.tsx:77`) · `dwello:creator-draft:<assignment>` (`ListingTask.tsx:77`) · `dwello:creator-open-task:<assignment>` (`CreatorTaskPage.tsx:47`) · `tus::*` upload fingerprints (tus-js-client). sessionStorage: `dwello:accept-key:<attempt>` (`BrokerDashboard.tsx:25`). Every access is wrapped in try/catch.
