# Dwello Frontend — High-Level Design

Status: describes the code as of 2026-12-01 (Phases 1–6 plus the 1700 fix set). Companion docs: [frontend-lld.md](frontend-lld.md) (per-module detail), [../specs/architecture.md](../specs/architecture.md) (full stack incl. backend), [../specs/known-issues.md](../specs/known-issues.md) (current fix status, authoritative). `path:line` references point into `src/` unless stated.

---

## 1. Goals & constraints

| # | Goal / constraint | How the frontend meets it |
|---|---|---|
| G1 | **DB is the authority.** Every business rule (BR-001…013) is enforced by RLS + `SECURITY DEFINER` RPCs. The UI only mirrors rules for convenience | Guards are UI-only (`features/auth/guards.tsx:8`); every mutation is one RPC or an RLS-gated table write; server error codes are mapped to copy (`lib/supabase.ts:33`) |
| G2 | **Server time** for every deadline, countdown and unlock | `useServerOffset` / `useServerNow` / `useCountdown` (`lib/serverTime.ts:10-47`); servers re-check every deadline |
| G3 | **Desktop-first 1280 px designs, works at 360 px** | Tailwind breakpoints; rail → bottom tab bar below `md` (`components/layout/AppShell.tsx:106-121`); dialogs → full-screen below `sm` (`components/ui/dialog.tsx:37`) |
| G4 | **Match S01–S27** (`public/design-screens/`) for look; BRD wins on behaviour (design-conflict #1–#10) | Conflicts are commented at the enforcing site, e.g. `PriceCard.tsx:74` (#1), `SearchBar.tsx:15` (#6) |
| G5 | **Privacy (BR-006 / BR-012)**: no `tel:` links, no PII before unlock | Contact only via `get_counterpart_contact` after `unlock_at`; chat renders plain text, masking is server-side (`messaging/ChatView.tsx:18-21`) |
| G6 | **Loading / empty / error / success** on every list and form | `Skeleton`, `Spinner`, `EmptyState`, `ErrorState` primitives (`components/ui/misc.tsx:70-102`); global mutation error toast (`lib/queryClient.ts:7`) |
| G7 | **Media performance (NFR-03)** | Resized variants via `mediaUrl(path, size)` (`lib/media.ts:12`); lazy images, fixed aspect ratios, video posters |
| G8 | **Feature-folder structure (NFR-05)**, generated types | `src/features/<domain>/`; `lib/database.types.ts` from `npm run gen:types` |
| G9 | **India locale**: ₹ en-IN grouping, Asia/Kolkata times | `formatINR`, `formatIST`, `istInstant`, `todayIST` (`lib/utils.ts:21-43`); `<html lang="en-IN">` (`index.html:2`) |

Non-goals in the client: payments, calling, reviews/ratings, offline-first data (only creator drafts/uploads are resilient to drops).

---

## 2. Tech stack & rationale

| Concern | Choice (package.json) | Why |
|---|---|---|
| UI runtime | React 18.3 + TypeScript 5.6, StrictMode (`main.tsx:12`) | Team default; strict typing against generated DB types |
| Build | Vite 5.4 + `@vitejs/plugin-react`; `@` → `src` alias (`vite.config.ts:7`) | Fast dev server, ES-module code splitting for `React.lazy` |
| Routing | react-router-dom 6.28 `createBrowserRouter` (`app/router.tsx:32`) | Data-router APIs: `ScrollRestoration`, nested layouts, `useSearchParams` for URL state |
| Server state | TanStack Query 5.62 | Cache + prefix invalidation fits "RPC per state change"; `keepPreviousData` and infinite queries for search |
| Backend SDK | supabase-js 2.46 | One client for PostgREST, GoTrue, Realtime, Storage |
| Forms | react-hook-form 7 + zod 3 + resolvers | Owner intake, auth profile step, creator listing form |
| Primitives | Radix (dialog, dropdown, popover, radio-group, slider, slot, switch, tabs) wrapped shadcn-style in `components/ui` | Accessible behaviour (focus trap, roving focus, ARIA) without a component library's look |
| Styling | Tailwind 3.4 + tailwindcss-animate, cva, clsx, tailwind-merge (extended for custom tokens, `lib/utils.ts:8`) | Design tokens in one config; variant APIs for Button |
| Dates | date-fns 4 + `@date-fns/tz` `TZDate` | IST wall-clock maths independent of device TZ |
| Maps | Leaflet 1.9 + markercluster 1.5, OSM tiles (`components/map/leaflet.ts:12`) | No API key; clustered price pins |
| Uploads | tus-js-client 4.3 → Supabase `/storage/v1/upload/resumable` | Resumable 6 MB chunks for large creator videos on mobile data |
| Feedback | sonner toasts (`main.tsx:16`), lucide-react icons | Small, accessible |

---

## 3. System context

```mermaid
flowchart LR
  subgraph Browser["Browser — React SPA"]
    UI["features/* pages, drawers, dialogs"]
    RQ["TanStack Query cache"]
    CTX["Contexts: Auth, AuthModal, Shell"]
    SB["supabase-js client<br/>lib/supabase.ts"]
    TUS["tus-js-client<br/>creator/upload.ts"]
    LF["Leaflet maps"]
    LS[("localStorage / sessionStorage")]
    UI --> RQ --> SB
    UI --> CTX
    UI --> TUS
    UI --> LF
    UI --> LS
  end
  subgraph Supabase
    GT["GoTrue Auth<br/>email/phone OTP, OAuth, password"]
    PR["PostgREST<br/>tables, views, RPC"]
    RT["Realtime<br/>postgres_changes"]
    ST["Storage<br/>listing-media, chat-attachments, avatars"]
    PG[("Postgres<br/>RLS + SECURITY DEFINER")]
  end
  OSM["tile.openstreetmap.org"]
  GOO["Google / Apple OAuth"]
  SB -->|"auth.*"| GT
  SB -->|"from() / rpc()"| PR --> PG
  SB <-->|"websocket"| RT --- PG
  SB -->|"upload, signed URLs, transforms"| ST
  TUS -->|"PATCH 6 MB chunks"| ST
  LF -->|"PNG tiles"| OSM
  GT -.redirect.-> GOO
  UI -->|"GET /auth/v1/settings"| GT
```

| Channel | Used for | Code |
|---|---|---|
| GoTrue | OTP sign-in, OAuth redirect, password (demo), email/phone change, `getSession` per TUS request | `features/auth/AuthModal.tsx:110-175`, `settings/PersonalInfoPage.tsx:217-233`, `creator/upload.ts:82` |
| `GET /auth/v1/settings` | Detect disabled phone/OAuth providers before the user tries | `features/auth/authSettings.ts:15-27` |
| PostgREST | Reads via RLS-scoped tables/views (`listing_cards`, `listings`, `messages`, …) and all writes via RPC | per-feature `api.ts` |
| Realtime | 7 `postgres_changes` channels, each invalidating a key prefix | §8 |
| Storage | Public transforms (`listing-media`, `avatars`), 1 h signed URLs (`chat-attachments`), TUS resumable | `lib/media.ts`, `messaging/api.ts:46`, `creator/upload.ts:70` |
| OSM tiles | Map view, "Where you'll be", creator/owner pin picker | `components/map/*` |

---

## 4. Module map

### 4.1 Layers

| Layer | Folder | Contents |
|---|---|---|
| Bootstrap | `main.tsx`, `app/` | Providers, router, `RootLayout`, `NotFound` |
| Platform | `lib/` | `supabase.ts` (client, `unwrap`, `AppError`, `ERRORS`), `queryClient.ts`, `serverTime.ts`, `utils.ts`, `media.ts`, `database.types.ts` (generated, 2,131 lines) |
| Shared UI | `components/ui`, `components/layout`, `components/map`, `components/illustrations.tsx` | Primitives, shells, Leaflet wrappers, SVG art |
| Features | `features/<domain>/` | Pages + components + hooks + data access per domain |

| Feature | Owns | Data access |
|---|---|---|
| `auth` | Session/profile/roles/config context, S15 modal, S06 page, S16/S19 role picker, guards | inline + `authSettings.ts` |
| `search` | S01/S02 home grid, map page, search bar, filters, URL-state codec, grid view-transition | `api.ts` |
| `listings` | S11/S12 detail, S13 photo tour, S05 room modal, listing cards | `api.ts` |
| `favourites` | Heart toggle, S03 drawer, status pills, undo-deferred delete | `api.ts` |
| `reservations` | Reserve-visit dialog, reservation labels | `api.ts` |
| `calendar` | Calendar page (month/week/agenda), schedule dialog, contact unlock card | `api.ts` |
| `messaging` | S04 drawer, S07–S10 chat, details panel, attachments | `api.ts` |
| `moderation` | S17 report, S18 block/unblock dialogs | `api.ts` |
| `notifications` | Bell popover, copy/deep-link map | `api.ts`, `copy.ts` |
| `owner` | Owner dashboard, intake form; `rows.ts#must` helper | inline |
| `creator` | Creator inbox, 5-task page, listing form, media uploader, TUS | inline + `upload.ts` |
| `leads` | Agent lead inbox, metrics, localities | inline |
| `wallet` | Wallet ledger, top-up requests | inline |
| `admin` | Ops console (8 tabs) | inline |
| `settings` | S20–S27 pages, avatar crop | inline |

### 4.2 Dependency graph (imports between feature folders)

```mermaid
flowchart TD
  app["app/router"] --> search & auth & settings & listings & calendar & owner & creator & leads & wallet & admin
  shell["components/layout"] --> auth & favourites & messaging & notifications
  auth --> search
  search --> listings
  listings --> favourites & reservations & moderation & auth
  favourites --> listings & reservations & calendar & auth
  reservations --> search & auth
  calendar --> reservations & auth
  messaging --> listings & moderation & auth
  notifications --> auth
  settings --> moderation & auth
  owner --> search & auth
  creator --> owner & search & auth
  leads --> calendar & owner & search & auth
  wallet --> leads & owner & auth
  admin --> owner & auth
```

Notes: `auth` has 38 import sites (it is the de-facto platform context). `owner` is imported by creator/leads/wallet/admin only for `must()` (`owner/rows.ts:4`). There is one import cycle, `listings ↔ favourites` (`ListingCard` renders `FavouriteButton`; `FavouritesDrawer` renders `ListingCard`); it is safe because neither module uses the other at evaluation time. `auth → search` exists because the agent localities step reuses `usePlaces()` (`RolePicker.tsx:11`).

---

## 5. Routing & persona areas

```mermaid
flowchart TD
  R["RootLayout<br/>AuthModalProvider › ShellProvider › Outlet<br/>+ DemoPersonaSwitcher + ScrollRestoration"]
  R --> SU["/signup — SignUpPage (no shell)"]
  R --> SS["/settings — SettingsShell (RequireAuth around content)"]
  SS --> S1["index → personal"]
  SS --> S2["personal · notifications · blocked · help · delete-account (lazy)"]
  R --> AS["AppShell (rail / tab bar, drawers, bell)"]
  AS --> P1["/ HomePage (eager)"]
  AS --> P2["/map · /listing/:id · /listing/:id/photos (lazy, public)"]
  AS --> P3["/join RolePickerPage (eager, auth on pick)"]
  AS --> P4["/calendar — RequireAuth"]
  AS --> P5["/owner · /owner/new — RequireRole owner"]
  AS --> P6["/creator · /creator/assignment/:id — RequireRole creator"]
  AS --> P7["/broker · /broker/wallet — RequireRole broker"]
  AS --> P8["/admin — RequireRole admin"]
  AS --> P9["* NotFound"]
```

| Persona (`active_mode`) | Home (`MODE_HOME`, `AuthProvider.tsx:10`) | Rail items (`AppShell.tsx:20-31`) |
|---|---|---|
| tenant / signed-out | `/` | Home, Favourites (drawer), Messages (drawer), Calendar, Map |
| owner | `/owner` | Home, Messages, Calendar |
| broker ("Agent") | `/broker` | Leads, Wallet, Messages, Calendar |
| creator | `/creator` | Requests |
| admin | `/admin` | Admin |

**Guards** (`features/auth/guards.tsx`): `RequireAuth` shows a Spinner while loading, else an EmptyState whose button opens the auth modal (never navigates). `RequireRole` falls back to `RequireAuth` when signed out and `<Navigate replace>` to `/join` (owner/broker) or `/` (creator/admin) when the role is missing. Guards check role membership, not `active_mode`. Mode changes go through `set_active_mode` / `choose_listing_role` and then navigate to `MODE_HOME`.

---

## 6. App shell & layout architecture

```mermaid
flowchart TB
  M["main.tsx: StrictMode › QueryClientProvider › AuthProvider › RouterProvider + Toaster"]
  M --> RL["RootLayout: AuthModalProvider › ShellProvider"]
  RL --> AS["AppShell"]
  RL --> SS["SettingsShell"]
  RL --> DPS["DemoPersonaSwitcher (if app_config.demo_mode)"]
  AS --> RAIL["Desktop nav: w-rail fixed left, logo, items, NotificationBell, ProfileMenu, PottedPlant"]
  AS --> TAB["Mobile nav: h-16 bottom bar, first 4 items + Alerts + Profile"]
  AS --> MAIN["main#main: Outlet (pb-20 mobile, pl-rail desktop)"]
  AS --> DR["FavouritesDrawer · MessagesDrawer · RolePickerDialog"]
  AS --> NS["useNotificationStream (Realtime → toast + invalidate)"]
```

| Element | Behaviour | Code |
|---|---|---|
| Desktop rail | `md:flex`, width token `rail` = 75 px (`tailwind.config.ts:32`); items centred; bell only when signed in | `AppShell.tsx:106-116` |
| Mobile tab bar | `md:hidden`, `items.slice(0, 4)` + Alerts + Profile, safe-area inset. Tenant Map is reached via a floating "Map" pill on Home instead | `AppShell.tsx:117-121`, `search/HomePage.tsx:89-92` |
| Drawers | Radix Dialog `modal={false}`, left sheet beside the rail (`DrawerContent` default 400 px, both drawers pass `md:w-[540px]`); on phones `inset-0 bottom-16` so the tab bar stays visible. Outside clicks don't close them; any `pathname` change does | `components/ui/dialog.tsx:66-83`, `AppShell.tsx:65` |
| Search carry-over | Home ⇄ Map keep `location.search` | `AppShell.tsx:73-74` |
| Active state | NavLink is active only when no drawer is open | `AppShell.tsx:97` |
| Settings shell | No rail; serif wordmark + breadcrumb; left nav (scrolling row on mobile); delete page drops nav; `RequireAuth` wraps only the content | `components/layout/SettingsShell.tsx:18-59` |
| Profile menu (S14) | "Currently in" + mode label; switch to renting/listing mode; owner⇄agent; creator/admin workspaces; Settings; Log out | `components/layout/ProfileMenu.tsx:21-88` |
| Demo switcher | Floating "Demo" button (all routes); signs out then `signInWithPassword(…, 'dwello-demo')` as one of 7 seeded personas | `components/layout/DemoPersonaSwitcher.tsx:10-36` |
| Skip link | "Skip to content" → `#main` | `AppShell.tsx:104` |

---

## 7. State management strategy

| Kind of state | Where it lives | Examples |
|---|---|---|
| **Shareable view state** | URL (`useSearchParams`) | Search filters `where,min,max,movein,type,bhk,furnishing,tag` (`search/api.ts:35-62`); `?room=` on listing detail (`ListingDetailPage.tsx:28-30`); `?tab=` in admin (`AdminConsole.tsx:25-26`); `?next=` on signup (`SignUpPage.tsx:15`) |
| **Server state** | TanStack Query cache | Everything read from Supabase; defaults `staleTime 30s`, `refetchOnWindowFocus`, `retry 1`, mutation `onError` → toast (`lib/queryClient.ts:4-9`) |
| **Session / identity** | `AuthProvider` context over 3 queries (`['me','profile',uid]`, `['me','roles',uid]`, `['app-config']`) | `features/auth/AuthProvider.tsx:32-83` |
| **Cross-page UI** | `ShellContext` (drawer, threadId, role picker) and `AuthModalProvider` (open, reason, pending callback) | `components/layout/ShellContext.tsx`, `features/auth/AuthModal.tsx:30-58` |
| **Local component state** | `useState` / RHF | Dialog steps, upload queue, chat draft |
| **Device persistence** | `localStorage` / `sessionStorage`, always in try/catch | recent places, calendar view, creator listing draft + open task, accept idempotency keys, tus fingerprints (§9) |

**Query-key convention.** Arrays: `[domain, sub-resource, …scope]`, with `userId` as scope for per-user data, so a prefix invalidation (`['broker']`, `['creator']`, `['owner']`, `['admin']`) refreshes a whole persona area after a mutation or Realtime event. Prefixes in use: `listings`, `listing`, `favourites`, `reservations`, `calendar`, `contact`, `threads`, `messages`, `thread-listing`, `attachment`, `owner`, `creator`, `broker`, `admin`, `notifications`, `notification-prefs`, `me`, `blocked-users`, `app-config`, `auth-settings`, `server-offset`. Full key table in the LLD §1.

**Invalidation rules.** (1) Mutations invalidate the prefixes they affect (e.g. `reserve_visit` → `reservations`, `threads`, `calendar`). (2) Realtime handlers invalidate by prefix rather than patching caches, except chat messages, which are patched in place. (3) `AuthProvider` invalidates **all** queries on every `onAuthStateChange` (`AuthProvider.tsx:39-42`) and `signOut` clears the cache (`:80`). (4) A non-message notification arriving via Realtime invalidates all queries (`AppShell.tsx:48`).

---

## 8. Data access pattern

```mermaid
sequenceDiagram
  participant C as Component
  participant H as hook (useQuery/useMutation)
  participant S as supabase-js
  participant DB as PostgREST/Postgres
  C->>H: mutate(args)
  H->>S: supabase.rpc('fn', {p_*}) or .from(t).select()
  S->>DB: HTTP + JWT
  DB-->>S: {data} or {error: 'CODE:detail'}
  S-->>H: res
  H->>H: unwrap(res) → data | throw AppError(code, friendlyError)
  H-->>C: onSuccess → invalidate prefixes / toast
  H-->>C: onError → default toast(e.message) or local handling by e.code
```

| Piece | Contract | Code |
|---|---|---|
| Typed client | `createClient<Database>` with `persistSession`, `autoRefreshToken`, `detectSessionInUrl`; logs (doesn't throw) if env missing | `lib/supabase.ts:4-14` |
| Types | `Tables<>`, `Views<>`, `Enums<>`, `RpcReturns<>`, `RpcArgs<>` from generated types | `lib/database.types.ts` |
| `unwrap(res)` | returns `data` or throws `AppError` | `lib/supabase.ts:17-20` |
| `must(res)` | `unwrap` typed `NonNullable` for lists / `.single()` | `features/owner/rows.ts:4` |
| `AppError` | `.code` = text before first `:`; `.message` = friendly copy | `lib/supabase.ts:22-30` |
| `friendlyError(raw)` | `ERRORS[code]` (57 codes) → else raw if < 120 chars → else generic | `lib/supabase.ts:92-95` |
| Auth errors | GoTrue messages mapped separately (`authErrorMessage`) | `features/auth/authSettings.ts:38-48` |
| Idempotency | `newIdempotencyKey()` = `crypto.randomUUID()`; `accept_lead` key persisted per attempt in `sessionStorage` | `lib/utils.ts:61`, `leads/BrokerDashboard.tsx:24-33` |

Reads use RLS-filtered tables/views directly when the shape is simple (`listing_cards`, `listings`, `messages`, `notifications`); persona aggregates come from `SECURITY DEFINER` read RPCs (`my_threads`, `my_calendar`, `my_reservations`, `broker_lead_inbox`, `my_owner_requests`, `my_creator_requests`, `my_favourites`, `admin_*`). Direct table writes are limited to the RLS-permitted ones: `favourites`, `listing_media` insert/delete, `rooms` delete, `messages` insert, `profiles.avatar_url`, `notification_prefs` (3 columns).

---

## 9. Realtime strategy

Subscriptions are opened in `useEffect` keyed on `userId` (or `threadId`) and removed with `supabase.removeChannel` on cleanup. RLS applies to change delivery, so unfiltered subscriptions still only see the caller's rows.

| Channel | Table(s) / filter | Mounted in | Effect |
|---|---|---|---|
| `notifications:{uid}` | `notifications` INSERT, `user_id=eq.uid` | `AppShell` (always when signed in) | `NEW_MESSAGE` → invalidate `['threads']`; else toast `NOTIFY[type].title` + invalidate everything |
| `owner-notifs:{uid}` | `notifications` INSERT, `user_id=eq.uid` | `OwnerDashboard` | invalidate `['owner']` |
| `creator-asg:{uid}` | `creator_assignments` *, `creator_id=eq.uid` | `CreatorDashboard` | invalidate `['creator']` |
| `lead-attempts:{uid}` | `lead_attempts` *, `calendar_events` * (`broker_id=eq.uid`) | `BrokerDashboard` | invalidate `['broker']` (+ `['calendar']`) |
| `wallet:{uid}` | `wallet_topup_requests` *, `wallet_transactions` INSERT (`broker_id=eq.uid`) | `WalletPage` | invalidate `['broker']` |
| `calendar:{uid}` | `calendar_events` *, `visit_reservations` * (no filter) | `CalendarPage` via `useCalendarRealtime` | invalidate `calendar`, `reservations`, `contact` |
| `messages:{threadId}` | `messages` INSERT + UPDATE, `thread_id=eq` | `ChatView` | patch `['messages',tid]` (dedupe, replace pending), invalidate `['threads']` |

Polling complements Realtime where state is time-based: `useThreads` 60 s (`messaging/api.ts:25`), broker inbox 60 s (`BrokerDashboard.tsx:52`), unread count 120 s (`notifications/api.ts:21`).

---

## 10. Media & upload strategy

| Flow | Path / bucket | Mechanism |
|---|---|---|
| Listing images | `listing-media` (public) | `mediaUrl(path, size)`: Unsplash URLs get `w`/`q`; storage paths use image transforms (thumb 160 / card 480 / detail 1200, `resize: cover`, q70); `full` (2000) and videos use the plain public URL (`lib/media.ts:10-27`) |
| Creator uploads | `listing-media/{listingId}/{scope}/{uuid}.{ext}` | Photo downscale ≤ 2560 px JPEG; TUS resumable, 6 MB chunks, retry back-off, fresh JWT per request, resume from localStorage fingerprint; video poster via `<video>` frame → simple upload; then `listing_media` insert. Queue concurrency 2 (`creator/upload.ts`, `MediaUploader.tsx:26`) |
| Chat attachments | `chat-attachments/{threadId}/{uuid}.{ext}` (private) | jpeg/png/webp/pdf ≤ 10 MB; simple upload then `messages` insert; reads through 1 h signed URL cached 50 min (`messaging/api.ts:11-57`) |
| Avatars | `avatars/{uid}/avatar-{ts}.jpg` (public) | Client crop → 512 px JPEG, upload, `profiles.avatar_url` update; rendered via 160×160 transform (`settings/AvatarCropDialog.tsx`, `lib/media.ts:29`) |

Rendering rules: cards use `loading="lazy"` + `decoding="async"`, fixed `aspect-[29/20]` cover, fade-in on load, `ImageOff` fallback (`listings/ListingCard.tsx:25-40`); the gallery loads only its first tile eagerly (`detail/Gallery.tsx:18`).

---

## 11. Design system

| Token group | Values (`tailwind.config.ts`) |
|---|---|
| Fonts | `sans` Inter (400–700), `serif` Fraunces 700 (settings wordmark); loaded from Google Fonts with preconnect (`index.html:9-11`) |
| Type scale | `display` 28/36, `h2` 22/30, `h3` 18/26 (600), `body` 16/24, `sm` 14/20, `xs` 12/16 |
| Colour | `primary #2354B0` (+hover, soft, fg), `surface` / `muted` / `band`, `ink` / `ink-muted`, `line`, status `danger/success/info/neutral/warn` (+soft), `teal` (S10 notice) |
| Radius / shadow / spacing | `card 12`, `input 10`, `modal 16`, `img 12`; `shadow-card`, `shadow-pop`; `spacing.rail 75px` |

`cn()` extends tailwind-merge so `text-display|h2|h3|body` and custom radii aren't treated as colours (`lib/utils.ts:6-19`). Global `:focus-visible` ring (`index.css:10`). Primitives in `components/ui` (barrel `index.ts`): `Button` (cva variants, `loading`, `asChild`), `Input/Textarea/Select/Label/Field/FloatingInput`, `Dialog/DialogContent (layout default|centered|plain, size xs–xl)/DialogFooter/DrawerContent`, `Menu*`, `Tabs*`, `StatusPill`, `Switch`, `RangeSlider`, `RadioCards`, `Skeleton`, `Spinner`, `EmptyState`, `ErrorState`, `Avatar`, `DetailRows`, `PageHeader`. Illustrations are inline SVGs (`components/illustrations.tsx`). Leaflet pin and grid-transition CSS live in `index.css:14-68`.

---

## 12. Cross-cutting concerns

### 12.1 Accessibility
- Radix gives focus trap, Esc, ARIA roles for dialogs, menus, popovers, tabs, radio groups.
- Every icon button has an `aria-label`; touch targets ≥ 44 px (`min-h-[44px]` throughout).
- Custom widgets implement keyboard models: `MonthCalendar` roving tab stop + arrow keys (`search/MonthCalendar.tsx:29-46`); Where combobox with `aria-activedescendant` (`SearchBar.tsx:206-212`); PinPicker arrow-key nudging (`components/map/PinPicker.tsx:32-39`); AvatarCrop arrows/±.
- Live regions: result counts (`HomePage.tsx:81`), countdowns use `role="timer" aria-live="off"`, upload queue `aria-live="polite"`.
- Colour is never the only signal (chips add a check icon, `FilterChips.tsx:18`). `prefers-reduced-motion` disables the grid transition and progress animation.

### 12.2 Performance
- Code splitting: 16 `React.lazy` route components (`app/router.tsx:14-29`); Home, shells, signup and role picker stay in the main bundle.
- Search: infinite query, 12/page, IntersectionObserver sentinel 600 px ahead; `keepPreviousData` keeps old cards on screen; View Transitions animate the swap only for on-screen cards.
- Map list bounded to 100 rows; places list 1000 rows, 10 min stale.
- Image variants per context (§10).

### 12.3 Loading / empty / error
- Lists: skeletons sized like the content → `EmptyState` with an illustration and next action → `ErrorState` (`role="alert"`, message from `AppError`, "Try again" → `refetch`).
- Mutations: Button `loading` + `aria-busy`; success toasts; errors via the global `onError` toast unless the caller handles them (inline `role="alert"` in dialogs).
- Infinite list keeps already-loaded rows on next-page failure and shows "Load more homes" (`HomePage.tsx:38-60`).

### 12.4 i18n / locale
English (India) only, no i18n framework. Currency `Intl.NumberFormat('en-IN', INR, 0 dp)`, compact `₹35K/₹1.2L` for pins (`components/map/leaflet.ts:19-21`). All displayed times through `formatIST`; slot grids are built as IST wall-clock instants with `istInstant`; day keys use `todayIST()`.

### 12.5 Client security posture
- Only the anon/publishable key ships; every privileged action needs a JWT and passes RLS/RPC checks. Guards and disabled buttons are cosmetic.
- No PII in caches before unlock: counterparts come from `profile_cards` / first-name RPC fields; contact is fetched only after `unlock_at` (server returns nothing earlier).
- Chat renders text without linkification and never emits `tel:` links; contact masking is a DB trigger.
- Open-redirect guard for `?next=` (`SignUpPage.tsx:15-18`); OAuth `redirectTo` is the current URL, constrained by GoTrue `additional_redirect_urls`.
- PostgREST filter injection: user text is stripped of `,()*%\.:"` before building `or()` filters (`search/api.ts:67`); Leaflet price labels are HTML-escaped (`ListingsMap.tsx:9`).
- Deleted accounts: open sessions are signed out when `profile.is_deleted` is seen (`AuthProvider.tsx:65-68`).
- Known exposure: demo password `dwello-demo` is in the bundle (switcher renders only in `demo_mode`); `listing-media` is public-read (known-issues #13, open).

---

## 13. Build, config & deployment

| Item | Detail |
|---|---|
| Env | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` in `.env.local` (template `.env.example`); read in `lib/supabase.ts:4-5`, `auth/authSettings.ts:12-13`, `creator/upload.ts:12-13` |
| Scripts | `dev` (vite), `build` (`tsc -b && vite build` → `dist/`), `typecheck`, `preview`, `gen:types` (offline PGlite introspection → `lib/database.types.ts`), `test:db`, `test:concurrency` |
| Output | Static SPA. Host must rewrite unknown paths to `index.html` (history routing). No SSR. On GitHub Pages the workflow copies `index.html` to `404.html` for this |
| Base path | `BASE_PATH` env → Vite `base` (`vite.config.ts`); router `basename` and hand-built URLs (OAuth `redirectTo` in `SignUpPage.tsx`, the admin listing link) use `import.meta.env.BASE_URL`. Raw `href="/…"` links must include it too |
| Deploy | `.github/workflows/deploy-pages.yml` → GitHub Pages; Supabase URL/anon key from repo variables |
| Runtime config | Business knobs (`demo_mode`, response windows, token costs, weights) come from the `app_config` row, read for everyone (`AuthProvider.tsx:57-61`), edited in Admin → Config |
| Auth config | Redirect URLs for OAuth and email templates are Supabase-side (`supabase/config.toml`) |
| Production swaps | OSM tile URL (`components/map/leaflet.ts:12`) per OSM usage policy; enable SMS/OAuth providers (UI adapts via `/auth/v1/settings`) |
| Tests | DB-level only (`scripts/test-db.mjs`, concurrency script). No UI/unit/e2e tests |
