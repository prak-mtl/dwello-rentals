# Calendar, contact unlock, messaging, report & block

Spec for Dwello Phase 5 (BR-011, BR-012, BR-013, design conflict #2, S04, S07–S10, S17, S18). It describes what the code does as of migrations `…0100`–`…1600`. When a function is redefined in a later migration, the **last definition wins**, and this doc cites that one.

---

## 1. Purpose & scope

| Area | In scope |
|---|---|
| Calendar | `calendar_events`. Creation by `accept_lead` / `reserve_visit`, scheduling (`schedule_visit`), the persona feeds (`my_calendar`, `my_reservations`), and the Month / Week / Agenda UI |
| Contact unlock | `unlock_at`, the `get_counterpart_contact` gate, the cron unlock notification, `ContactUnlockCard` |
| Offline handoff | `process_calendar` moves events to `HANDED_OFF_OFFLINE` |
| Messaging | `threads`, `messages`, the masking trigger, attachments (`chat-attachments` bucket), read receipts, Realtime, `my_threads`, the listing-unavailable (S10) notice, deleted-counterpart read-only state |
| Moderation | `blocks` (block / unblock, plus dispatch exclusion), `reports` (S17), the admin Reports queue, listing deactivation, user suspension |

Out of scope, documented elsewhere: lead dispatch internals (`dispatch_next_attempt`, `accept_lead` locking and debit), the reservation flow UI, Settings → Blocked users page (S26), the notification bell and Edge Function delivery.

## 2. Business rules covered

| Rule | Enforcement |
|---|---|
| **BR-006** no calling | Contact is returned only by `get_counterpart_contact` after unlock. It renders as plain text with Copy, never `tel:` (`src/features/calendar/ContactUnlockCard.tsx:50-57`). Chat renders plain text with no linkify (`src/features/messaging/ChatView.tsx:18-21`). Phones and emails typed into chat before unlock are masked server-side. |
| **BR-011** owner sees who/when | `schedule_visit` sets `SCHEDULED` and `owner_notified_flag`, writes `visitor_summary` ("Ravi K. (Agent) with Zoya"), and notifies the owner (`supabase/migrations/20261130000500_calendar.sql:85-112`). `my_calendar` gives the owner the listing, time, summary and first names. |
| **BR-012** 4-hour unlock | `unlock_at = scheduled_datetime − cfg.unlock_hours`, set by trigger (`…0400_leads_wallet.sql:51-59`). The gate compares `now()` with `unlock_at` on every call (`…1400_calendar_chat_moderation.sql:10-32`), so it doesn't depend on cron. A visit accepted or scheduled inside 4 h unlocks immediately (`…0400:341-342`, `…0500:109`). |
| **BR-013** offline handoff | `process_calendar` moves `UNLOCKED` to `HANDED_OFF_OFFLINE` once `scheduled_datetime <= now()` (`…0500:71-80`). |
| Conflict #2 | Threads are only inserted by `accept_lead` (tenant↔agent or owner↔agent) and by Without-Broker `reserve_visit` (tenant↔owner). Clients have no insert privilege on `threads` (`…0600:104`). |
| Conflict #3 / privacy | Before unlock, an agent sees the tenant only as "Tenant" in `my_threads`, `my_calendar` and `get_counterpart_contact` (`…1300:155-159`, `…1500:159-161`). |

## 3. Personas & user flows

### 3.1 With-Broker tenant visit (TENANT_LEAD)
1. Tenant reserves. `visit_reservations` is created as `FINDING_AGENT` and a lead is dispatched.
2. Agent accepts (`accept_lead`, `…0400:330-342`). This inserts:
   - a thread (tenant, agent, `lead_id`, `reservation_id`)
   - a `TENANT_VISIT` event in `DRAFT` at the tenant's requested time, with `visitor_summary`

   The reservation becomes `AGENT_ASSIGNED` and the tenant is notified `AGENT_ASSIGNED`. If `unlock_at <= now()`, `unlock_event` runs at once.
3. Agent opens the Calendar and clicks **Confirm or propose time**. This calls `schedule_visit(event, at)`:
   - the event becomes `SCHEDULED`
   - the reservation becomes `SCHEDULED` with the new time, which recomputes its `unlock_at`
   - the tenant and the owner get `VISIT_SCHEDULED`
4. At T−4h, `get_counterpart_contact` starts returning a row for the tenant and the agent. Cron `process_calendar` sets `unlocked_4hr_flag` and `UNLOCKED` on both the event and the reservation, and sends `CONTACT_UNLOCKED` to both sides.
5. When the visit time passes, cron sets `HANDED_OFF_OFFLINE` on the event and the reservation and refreshes the agent's metrics.

### 3.2 Without-Broker visit (owner hosts)
`reserve_visit` (`…1300_reservations_leads_wallet.sql:49-60`) handles this case:
- **Creates:** no lead and no tokens. It inserts a tenant↔owner thread and a `TENANT_VISIT` event in `DRAFT` at the requested time, with `broker_id = null` and `owner_notified_flag = true`.
- **Statuses:** the reservation stays `REQUESTED`, and the owner is notified `VISIT_REQUESTED` (with `thread_id`).
- **Hosting:** `event_host(e) = coalesce(broker_id, owner_id)` makes the owner the host (`…0500:36-37`). The owner sees "Confirm the time" and calls `schedule_visit`.
- **Unlock:** the same 4 h rule applies between the tenant and the owner.

### 3.3 House-owner lead (OWNER_MEETING)
`accept_lead` on a `HOUSE_OWNER_LEAD` (`…0400:321-329`):
- **Creates:** an owner↔agent thread and an `OWNER_MEETING` event in `DRAFT` with no time.
- **Also:** sets `listings.assigned_broker_id` and notifies the owner `AGENT_ASSIGNED_TO_LISTING`.
- **Scheduling:** the agent schedules the meeting. The only check is that it's at least 1 h ahead (`…0500:94`). No slot grid or 60-day cap is enforced on the server.
- **Contact:** the owner and the agent see each other's contact after unlock.

### 3.4 Chat
1. Open the Messages drawer (rail, Calendar "Message" button, price-card "Message agent/owner", or a notification).
2. Pick a thread (or deep link `openMessages(threadId)`, `src/components/layout/ShellContext.tsx:24`).
3. Send text and/or one attachment. The trigger validates, masks and stamps the message. Realtime delivers it.
4. The receiver's open chat calls `mark_thread_read`. The sender sees "Seen" on their last message.

### 3.5 Report (S17)
- **From:** chat ⋯ → Report (thread subject), or "Report this listing" under the price card (`src/features/listings/detail/PriceCard.tsx:58-70`).
- **Steps:** pick a reason, Next, "Tell us more" (optional, ≤ 2000), then Submit.
- **Effects:** `submit_report` inserts the report and notifies every admin `REPORT_SUBMITTED`.

### 3.6 Block (S18)
- **Block:** chat ⋯ → Block, confirm, and the red banner appears. `block_user` inserts the block and pulls any live offer from a blocked agent who currently holds the tenant's lead.
- **Unblock:** from chat ⋯ or Settings → Blocked users (`UnblockDialog`).

### 3.7 Admin moderation
- Admin → **Reports** tab (`src/features/admin/AdminConsole.tsx:275-340`) has a status filter (default `OPEN`) and these actions:
  - Mark reviewed
  - Mark actioned
  - **Mark listing INACTIVE** (with confirm)
  - **Suspend / Reinstate user** (with confirm)

## 4. Routes & screens

| Surface | Component | Design | States |
|---|---|---|---|
| Rail **Calendar** `/calendar`: every persona. Title is "My visits" (tenant), "Visits to your homes" (owner), or "Calendar" | `src/features/calendar/CalendarPage.tsx:66` | none (conflict #10) | Skeleton; ErrorState with retry; empty state (mailbox illustration, per-persona copy, `:199-203`); Month / Week / Agenda |
| Agenda groups | `AgendaView` `:189` | n/a | "Needs your action" for hosts (DRAFT) / "Waiting on an agent" for tenants (FINDING_AGENT); day groups (Today highlighted); "Show past & cancelled (n)" |
| Event card | `ItemCard` `:224` | n/a | status pill, type label, time or "Time not set yet", who-line, `ContactUnlockCard`, Schedule / Reschedule, Message, Cancel visit (tenant, until unlock) |
| Schedule dialog | `src/features/calendar/ScheduleVisitDialog.tsx` | S02 calendar style (`MiniMonth`) | 21 slots 09:00–19:00 IST; slots under 2 h (visit) or 1 h (meeting) ahead are disabled; max date +60 d; button label is Confirm / Propose / Keep / Save new time |
| Contact card | `src/features/calendar/ContactUnlockCard.tsx` | n/a | no `unlock_at` → "unlock 4 hours before the visit, once it's scheduled"; locked → "Contact details unlock at …" with a live countdown on the server clock (`useServerNow(1000)`); loading skeleton; null → "aren't available"; unlocked → name, phone and email with Copy, the offline line, and the "handed off" note |
| Messages drawer | `src/features/messaging/MessagesDrawer.tsx` | S04 | Logged out → snow-globe + Log in; skeletons; error; "No messages yet"; search no-match; rows with avatar over listing thumb, name, role, unread badge, last message, listing, relative time |
| Chat | `src/features/messaging/ChatView.tsx` | S07 (empty), S08 (⋯ menu), S10 (teal notice), S18 (banner) | Snow-globe header always shown, centred when empty; day separators (Today / Yesterday / date, IST); bubbles (sent `#D6E4FF`, received `#F2F2F2`); "Sending…"; "Seen" on the last own message |
| Composer footer, by priority (`:137-180`) | ChatView | S10 / S18 | listing RENTED/INACTIVE → teal "Looks like this home has found a tenant." · `blocked_by_me` → red "You've blocked this person." · `counterpart_deleted` → "This person has left Dwello…" · `blocked` (by them) → "You can't reply to this conversation." · else the composer (pre-unlock hint "Phone numbers and emails are hidden…") |
| Listing panel | `src/features/messaging/ThreadDetailsPanel.tsx` | S09 | Listing card, Details table, Payment Details (token, security, maintenance, broker fee only for WITH_BROKER), "For reference only" disclaimer |
| Report dialog | `src/features/moderation/ReportDialog.tsx` | S17 | title "Report conversation" / "Report listing"; reasons verbatim; inline error; success toast |
| Block / Unblock | `src/features/moderation/BlockDialog.tsx` | S18 / S14 | gender-neutral copy ("they"), "receive" typo fixed |
| Admin Reports | `AdminConsole.tsx` `Reports()` | none | Skeleton / ErrorState / "No reports" empty; card per report with reporter, reported user + roles + suspended flag, listing, last 6 messages (reported side in red) |

Calendar view choice persists in `localStorage['dwello:cal-view']` (default `agenda`, `CalendarPage.tsx:77`). Tenants see `my_reservations` rows. Other modes see `my_calendar` rows, filtered to `my_role <> 'tenant'` (`:73-75`).

## 5. Data

### 5.1 Enums (`…0100_core.sql:30-33`)
- `event_type`: `TENANT_VISIT | OWNER_MEETING`
- `event_status`: `DRAFT | SCHEDULED | UNLOCKED | HANDED_OFF_OFFLINE | CANCELLED`
- `report_reason`: `SPAM | FAKE_LISTING | INAPPROPRIATE | OTHER`
- `report_status`: `OPEN | REVIEWED | ACTIONED`

### 5.2 `calendar_events` (`…0500:6-33`)
| Column | Notes |
|---|---|
| `lead_id`, `reservation_id` | Both nullable, cascade. OWNER_MEETING has only `lead_id`; a Without-Broker visit has only `reservation_id` |
| `listing_id`, `owner_id` | Not null |
| `broker_id` | Null for a Without-Broker visit |
| `tenant_id` | Null for OWNER_MEETING. CHECK `visit_has_tenant` |
| `scheduled_datetime` | CHECK `scheduled_needs_time`: required unless the status is DRAFT or CANCELLED |
| `visitor_summary` | Agent first name + last initial "(Agent) with" tenant first name (`visitor_summary()`, `…0400:526-529`), or "Name (tenant)" for Without-Broker, or "Name (Agent)" for meetings |
| `owner_notified_flag` | Set by `schedule_visit`, and at insert for Without-Broker |
| `unlock_at` | Trigger `calendar_events_unlock` (BEFORE INSERT OR UPDATE OF `scheduled_datetime`), `set_unlock_at()` |
| `unlocked_4hr_flag` | Set by `unlock_event`. **Does not gate access** |
| `status` | Default DRAFT |

Indexes: partial `unlock_at where not unlocked_4hr_flag`; `(owner_id|broker_id|tenant_id, scheduled_datetime)`.
RLS: `calendar_read` lets participants and admin read. INSERT, UPDATE and DELETE are revoked from anon and authenticated (`…0500:196-199`).

### 5.3 `threads` (`…0600:8-23`)
- `listing_id`, `participant_a`, `participant_b` (CHECK a ≠ b), `lead_id` / `reservation_id` (set null on delete), `last_message_at`.
- RLS `threads_read`: participants and admin. Insert, update and delete are revoked. Threads are created only inside SECURITY DEFINER RPCs.

### 5.4 `messages` (`…0600:25-35`, `…1400:88-93`, `…1400:134`)
| Column | Constraint |
|---|---|
| `body` | `length ≤ 4000` and (`≥ 1` or `attachment_path` not null) |
| `attachment_path` | Must start with `{thread_id}/` (trigger) |
| `attachment_name` | ≤ 200 chars; masked before unlock |
| `attachment_type` | `image/jpeg, image/png, image/webp, application/pdf` |
| `sender_id`, `created_at`, `read_at` | Overwritten by the trigger (sender = `auth.uid()`, read_at null, created_at now()) |

- RLS: `messages_read` for participants and admin; `messages_insert` with check `sender_id = auth.uid() and is_thread_participant`. UPDATE and DELETE are revoked, so read receipts only change through `mark_thread_read`.
- `replica identity full`, so Realtime UPDATE events carry the full row for read receipts.

### 5.5 `blocks` (`…0400:123-130`)
- PK `(blocker_id, blocked_id)`, CHECK they differ, cascade on user delete.
- RLS `blocks_self_read`: blocker only (`…0700:94`). Client writes are revoked (`…0400:657-658`).
- `is_blocked_between(a, b)` checks both directions (`…0400:131-134`).

### 5.6 `reports` (`…0700:5-20`)
- `reporter_id`, optional `thread_id` / `listing_id` / `reported_user_id` (CHECK at least one), `reason`, `details ≤ 2000`, `status` default OPEN, `reviewed_by`.
- RLS `reports_read`: reporter and admin. Client writes are revoked.

### 5.7 Suspension
- `profiles.suspended_at timestamptz` (`…1400:68`). `admin_suspend_user` also mirrors it into `broker_profiles.suspended`.

### 5.8 Storage: `chat-attachments` (`…0800_storage.sql:11, 24-29`)
- Private bucket, 10 MB limit, MIME types jpeg/png/webp/pdf.
- SELECT and INSERT require `is_thread_participant((foldername(name))[1]::uuid)`.
- No UPDATE or DELETE policy.
- The client reads through 1-hour signed URLs (`src/features/messaging/api.ts:46-57`).

### 5.9 Realtime publication (`…0900_hardening.sql:37-43`)
- `messages`, `notifications`, `lead_attempts`, `calendar_events`, `creator_assignments`, `visit_reservations`. RLS scopes every stream.

## 6. Server API

All functions are `SECURITY DEFINER` with `search_path = public`. Errors are raised as `EXCEPTION '<CODE>'`. The client maps the codes to copy in `src/lib/supabase.ts`.

### Calendar
| RPC | Caller | Preconditions | Effects | Errors |
|---|---|---|---|---|
| `schedule_visit(p_event uuid, p_datetime timestamptz) → calendar_events` (`…0500:85`) | Event host (`event_host`: the agent, or the owner on a Without-Broker visit) | Status DRAFT or SCHEDULED. TENANT_VISIT: `validate_visit_slot` (≥ 2 h, ≤ 60 d, :00/:30, 09:00–19:00 IST, `…1300:12-20`). OWNER_MEETING: ≥ 1 h ahead | Event → SCHEDULED with the new time and `owner_notified_flag`; recomputes `visitor_summary` for agent visits; the reservation gets the new time and SCHEDULED (`unlock_at` recomputed by trigger); notifies the tenant (if there's a reservation) and the owner `VISIT_SCHEDULED`; runs `unlock_event` if already inside 4 h | `NOT_FOUND` (missing event or not the host), `INVALID_STATE:<s>`, `SLOT_TOO_SOON`, `SLOT_TOO_FAR`, `SLOT_INVALID` |
| `get_counterpart_contact(p_event uuid) → setof (unlocked, unlock_at, counterpart_role, first_name, last_name, phone, email)` (`…1400:10-32`) | Tenant or host on TENANT_VISIT; owner or agent on OWNER_MEETING | n/a | **Zero rows** if the event is CANCELLED, `unlock_at` is null, `now() < unlock_at`, or the counterpart's profile `is_deleted`. Otherwise one row with full name, phone and email. `counterpart_role` ∈ `broker / owner / tenant` | `NOT_FOUND` for any other caller, **including the owner of an agent-hosted tenant visit** |
| `my_calendar(p_from default now()-30d, p_to default now()+90d)` (`…1300:140-171`) | Any participant | n/a | Rows for events where the caller is owner, broker or tenant (DRAFT events with no time are always included): `my_role`, listing title/locality/cover, `visitor_summary`, the first names of broker/tenant/owner, `thread_id`. **Agent viewing a locked TENANT_VISIT:** `visitor_summary` = "You with a tenant" and `tenant_first_name` = null | n/a |
| `my_reservations()` (`…0500:173-194`) | Tenant | n/a | Their reservations with the latest non-cancelled event, `thread_id`, the agent's first name, room name, cover | n/a |
| `cancel_reservation(p_reservation)` (`…1300:66-85`) | Tenant | Not UNLOCKED/HANDED_OFF/CANCELLED; `now() < unlock_at` | Reservation CANCELLED; pending attempts EXPIRED; open lead CANCELLED; DRAFT/SCHEDULED events CANCELLED; notifies agent and owner `VISIT_CANCELLED` | `NOT_FOUND`, `INVALID_STATE:%`, `CANCEL_WINDOW_CLOSED` |

Internal functions (EXECUTE revoked from clients in `…0900:9-21`):
- `unlock_event(uuid)` (`…0500:40-58`)
- `process_calendar()`
- `visitor_summary(uuid,uuid)`
- `set_unlock_at()`

Helpers:
- `event_unlocked(e)`: flag OR (not cancelled and `now() >= unlock_at`) (`…1300:90-92`)
- `tenant_unlocked_for_broker(lead, broker)` (`…1300:94-97`)
- `tenant_hidden_from_viewer(tenant)`, which feeds the `profile_cards` view (`…1300:233-249`)

### Messaging
| RPC / op | Caller | Effects |
|---|---|---|
| `insert into messages (thread_id, body, attachment_*)` (PostgREST) | Participant | Goes through the trigger (§7). The response returns the stored (possibly masked) row (`api.ts:74`) |
| `select from messages where thread_id = …` | Participant | Ordered by `created_at` (`api.ts:29-35`) |
| `mark_thread_read(p_thread) → void` (`…0600:71-75`) | Participant | Sets `read_at = now()` on unread messages from the other side. A silent no-op for non-participants |
| `my_threads()` (final: `…1500_settings_notifications.sql:149-180`) | Any signed-in user | One row per thread: listing id/title/status/cover; counterpart id, first name, last initial, avatar, role (`Owner` if they own the listing, `Agent` if they're the lead's broker, else `Tenant`); last message (or `📎 <name>`); `last_message_at`; `unread_count`; `blocked` (either direction); `blocked_by_me`; `unlocked` (`thread_unlocked`); `counterpart_deleted`. **Masking:** when the caller is the agent on a TENANT_LEAD that isn't unlocked, the counterpart shows as `'Tenant'` with a null initial and avatar |
| `thread_unlocked(p_thread)` (`…1400:60-65`) | Internal | True if any non-cancelled event linked by `lead_id` or `reservation_id` has `now() >= unlock_at` |
| `is_thread_participant(p_thread)` | Used by RLS and storage | n/a |

### Moderation
| RPC | Caller | Effects | Errors |
|---|---|---|---|
| `block_user(p_user)` (`…1400:171-188`) | Signed in | Upserts the block. Then, for each PENDING attempt that is the current attempt of a lead on a reservation where caller = tenant and attempt broker = `p_user`: sets it REJECTED with reason `'blocked by tenant'` and calls `dispatch_next_attempt` | `AUTH_REQUIRED`, `CANNOT_BLOCK_SELF`, `NOT_FOUND` |
| `unblock_user(p_user)` (`…0700:32-34`) | Signed in | Deletes the caller's block row (idempotent) | n/a |
| `my_blocked_users()` | Signed in | Redefined in `…1500:33` (role + last initial). See the settings spec | n/a |
| `submit_report(p_reason, p_details?, p_thread?, p_listing?, p_reported_user?) → uuid` (`…0700:43-59`) | Signed in | If a thread is given: the caller must be a participant, and the reported user and listing are **derived from the thread**, overriding the arguments. `details` is trimmed (empty becomes null). Notifies all admins `REPORT_SUBMITTED` | `AUTH_REQUIRED`, `NOT_FOUND` |
| `admin_reports(p_status?)` (`…1400:191-214`) | Admin | ≤ 300 rows, OPEN first then newest: reporter name, reported user name / roles[] / suspended, listing title/status, `thread_id`, `recent_messages` (last 6, oldest→newest, `from_reported` flag) | `ROLE_REQUIRED:admin` |
| `admin_set_report_status(p_report, p_status)` (`…0700:61-66`) | Admin | Sets the status and `reviewed_by` | `ROLE_REQUIRED` |
| `admin_set_listing_inactive(p_listing, p_report?)` (`…1400:216-226`) | Admin | PUBLISHED/RENTED → INACTIVE; `close_listing_pipeline` (pending attempts expire, open leads cancel, DRAFT/SCHEDULED events cancel, open reservations cancel and tenants get `LISTING_NO_LONGER_AVAILABLE`, `…0400:606-621`); owner gets `LISTING_DEACTIVATED`; report → ACTIONED | `NOT_FOUND` (already INACTIVE or DRAFT) |
| `admin_suspend_user(p_user, p_suspend, p_report?)` (`…1400:228-245`) | Admin | Sets or clears `profiles.suspended_at` and `broker_profiles.suspended`. On suspend: creator becomes UNAVAILABLE, and every PENDING attempt of the user becomes REJECTED (`'agent suspended'`) and is re-dispatched. Report → ACTIONED | `CANNOT_SUSPEND_SELF`, `NOT_FOUND` |
| `require_role(role)` (`…1400:70-85`) | Internal guard | Raises `ACCOUNT_DELETED` for deleted users, and `ACCOUNT_SUSPENDED` for suspended users unless the role is `admin` | n/a |

## 7. Triggers & jobs

| Name | When | Behaviour |
|---|---|---|
| `calendar_events_unlock` / `visit_reservations_unlock` → `set_unlock_at()` (`…0400:51-61`, `…0500:32-33`) | BEFORE INSERT or UPDATE OF the datetime column | `unlock_at := datetime − cfg.unlock_hours` (events only when `scheduled_datetime` is not null) |
| `messages_mask` → `messages_before_insert()` (final `…1500:182-207`) | BEFORE INSERT | Runs in order: (1) forces `sender_id = auth.uid()`, `read_at = null`, `created_at = now()`; (2) `NOT_A_PARTICIPANT`; (3) `BLOCKED` if blocked in either direction; (4) `ACCOUNT_SUSPENDED` if the sender is suspended or deleted; (5) `RECIPIENT_DELETED`; (6) `LISTING_UNAVAILABLE` if the listing is RENTED or INACTIVE; (7) `INVALID_ATTACHMENT` if the path isn't under `{thread_id}/`; (8) `body := coalesce(body,'')`; (9) if `not thread_unlocked`, masks body and `attachment_name`; (10) bumps `threads.last_message_at` |
| `messages_notify` → `messages_after_insert()` (`…1400:121-131`) | AFTER INSERT | `notify(other, 'NEW_MESSAGE', {thread_id, listing_id})`. The bell hides it (`my_notification_summary` excludes NEW_MESSAGE). It feeds the WhatsApp stub |
| `*_touch` | BEFORE UPDATE | `updated_at` |
| cron `dwello-process-calendar` (`…1000_cron.sql:11`) | every minute | `process_calendar()` |
| cron `dwello-send-notifications` (`…1600`) | every minute | POSTs the Edge Function only when both Vault secrets exist |

**`process_calendar()`** (`…0500:61-82`) is idempotent:
1. `FOR UPDATE SKIP LOCKED` over events where `not unlocked_4hr_flag and status in (DRAFT, SCHEDULED) and unlock_at <= now()`. For each it calls `unlock_event`, which uses a guarded UPDATE so it fires once: it sets the flag, sets the status to UNLOCKED, moves the reservation from AGENT_ASSIGNED/SCHEDULED to UNLOCKED, and sends `CONTACT_UNLOCKED` to the host and to the tenant (or the owner).
2. `UPDATE … set HANDED_OFF_OFFLINE where status = UNLOCKED and scheduled_datetime <= now()`. This also moves the reservation from UNLOCKED to HANDED_OFF_OFFLINE and calls `refresh_broker_metrics(broker)`.
3. Returns `{unlocked, handed_off}`.

### Masking (`mask_contact`, `…1400:38-58`)
Masked text is replaced by `•••• (shared 4 hours before your visit)`.
- **Email:** `local @ domain(.part)+ .tld`. Spaces are allowed around `@`, and around a dot only when both sides are spaced, so a trailing sentence after `x@gmail.com.` is kept.
- **Obfuscated email:** `name [at] gmail [dot] com` / `(at)` / `(dot)`, case-insensitive.
- **Phone:** candidate runs `\+?\(?\d[\d\s().\-–]{6,}\d\)?`. A run is masked if it has ≥ 10 digits, or 8–9 digits and doesn't look like a date (`d{1,4}[-./]d{1,2}[-./]d{1,4}`).
- **Covered formats** (tested): `+91`, `91`, a leading `0`, spaces, dashes, dots, parentheses, one digit at a time.
- **Left alone:** dates, `₹35,000`, `₹1,00,000`, "floor 3 of 12", "flat 302", 6-digit pincodes.

## 8. State machines

### `calendar_events.status`
```mermaid
stateDiagram-v2
  [*] --> DRAFT: accept_lead (TENANT_VISIT at requested time / OWNER_MEETING untimed)\nreserve_visit Without-Broker
  DRAFT --> SCHEDULED: schedule_visit (host)
  SCHEDULED --> SCHEDULED: schedule_visit (reschedule; unlock_at recomputed)
  DRAFT --> UNLOCKED: unlock_event (unlock_at ≤ now; cron or inline)
  SCHEDULED --> UNLOCKED: unlock_event
  UNLOCKED --> HANDED_OFF_OFFLINE: process_calendar (scheduled_datetime ≤ now)
  DRAFT --> CANCELLED: cancel_reservation / close_listing_pipeline / delete_my_account
  SCHEDULED --> CANCELLED: same
  UNLOCKED --> CANCELLED: delete_my_account only (inside unlock window)
  HANDED_OFF_OFFLINE --> [*]
  CANCELLED --> [*]
```
Reservations move in step: `AGENT_ASSIGNED/SCHEDULED → UNLOCKED → HANDED_OFF_OFFLINE`, or `→ CANCELLED`.

### `reports.status`
`OPEN → REVIEWED | ACTIONED`. Any transition is allowed through `admin_set_report_status`. `admin_set_listing_inactive` and `admin_suspend_user` force `ACTIONED` when given a report id.

## 9. Notifications emitted

| Type | Recipient | Source |
|---|---|---|
| `VISIT_REQUESTED` | owner | Without-Broker `reserve_visit` |
| `AGENT_ASSIGNED` | tenant | `accept_lead` (TENANT_LEAD) |
| `AGENT_ASSIGNED_TO_LISTING` | owner | `accept_lead` (HOUSE_OWNER_LEAD) |
| `VISIT_SCHEDULED` | tenant (if a reservation exists) and owner | `schedule_visit` |
| `VISIT_CANCELLED` | agent (if any) and owner | `cancel_reservation` |
| `CONTACT_UNLOCKED` | host and tenant/owner | `unlock_event` (once per event) |
| `LISTING_NO_LONGER_AVAILABLE` | tenants with open reservations | `close_listing_pipeline` |
| `LISTING_DEACTIVATED` | owner | `admin_set_listing_inactive` |
| `REPORT_SUBMITTED` | all admins | `submit_report` |
| `NEW_MESSAGE` | the other participant | `messages_after_insert` (Messages drawer only; WhatsApp stub per `messages_whatsapp`, never e-mailed) |

UI copy: `src/features/notifications/copy.ts`. E-mail/WhatsApp copy: `supabase/functions/send-notifications/index.ts:21-39`.

## 10. Edge cases & decisions

- **Late cron never delays unlock.** `get_counterpart_contact` and `thread_unlocked` compare against `now()`. The flag only drives notifications and status (test: `scripts/test-db.mjs:85-88`).
- **Locked response is empty, not partial.** The final `get_counterpart_contact` returns no row before unlock, so the client relies on `unlock_at` from its feed. Earlier versions returned `unlocked=false` with a first name; those were superseded.
- **Owner of an agent-hosted visit** gets `NOT_FOUND` from the contact gate. The UI doesn't render the card for them (`CalendarPage.tsx:40-41`). The owner sees only `visitor_summary`, with the agent name and the tenant's first name.
- **DRAFT events unlock too.** If an agent accepts but never confirms, the event still has the tenant's requested time. Cron unlocks it at T−4h and hands it off after the visit time.
- **Rescheduling** is allowed only in DRAFT or SCHEDULED. Once UNLOCKED, the time is frozen (`INVALID_STATE`).
- **Without-Broker threads are not masked by name.** Masking by role only applies to an agent viewing a tenant. Owners see the tenant's first name and last initial. Message bodies are still masked until unlock.
- **Masking happens once, at insert.** Messages sent before unlock stay masked forever. Messages sent after unlock are stored as typed.
- **Block effects:**
  - **Messaging:** sending is refused in both directions.
  - **Dispatch:** `dispatch_next_attempt` excludes any agent blocked with the lead counterparty: the tenant for TENANT_LEAD, the owner for HOUSE_OWNER_LEAD (`…0400:216`).
  - **Live offers:** `block_user` pulls only a live offer the blocked agent currently holds.
  - **Reservations:** Without-Broker `reserve_visit` refuses `BLOCKED` when the tenant and owner are blocked.
  - **Acceptance:** `accept_lead` refuses `BLOCKED` (`…0400:306`).
- **Listing closed** (RENTED/INACTIVE): `LISTING_UNAVAILABLE` on send, and the S10 notice in the UI. Re-publishing (owner sets PUBLISHED) reopens the composer.
- **Optimistic send:**
  1. The client adds a temp bubble.
  2. The server row (possibly masked) replaces it.
  3. On error the draft and file are restored, with a toast (`api.ts:76-97`, `ChatView.tsx:42-48`).
  4. Realtime INSERT dedupes by id and drops the sender's pending temp.
- **Read receipts:** the chat calls `mark_thread_read` whenever an unread incoming message is present (`ChatView.tsx:36-38`). It shows "Seen" only on the newest own message.
- **Attachment flow:** the client validates type and size (`attachmentProblem`). It uploads to `{thread}/{uuid}.{ext}` first, then inserts the message.
- **Thread list refresh:** `useThreads` refetches every 60 s, because unlock state depends on time (`api.ts:25`).
- **Server clock:** every countdown uses `useServerNow`. The slot grid also hides slots under 2 h or 1 h on the server clock.

## 11. Test coverage (`scripts/test-db.mjs`)

| Block | Assertions (abridged) |
|---|---|
| Seed shape `:48-51` | Seeded chat has masked pre-unlock and unmasked post-unlock messages |
| BR-012 `:74-95` | Empty result before unlock for tenant and agent; owner of a broker visit gets `NOT_FOUND`; UNLOCKED returns a `+91` phone; unlock works without cron; cron sets the flag and UNLOCKED; `CONTACT_UNLOCKED` sent exactly twice across two cron runs |
| Lead engine `:137-146` | Accept creates the thread and a draft event; agent can `schedule_visit` |
| Phase 4 `:326, :375-397` | No tenant identity in the agent's inbox, calendar or threads before unlock; Without-Broker: REQUESTED, no lead or tokens, tenant↔owner thread, DRAFT event, owner schedules |
| Phase 5 `:429-547` | 9+ phone formats and email variants masked, 5 benign strings not masked; reschedule recomputes `unlock_at` = visit − 4h and notifies the tenant once; owner `my_calendar` shows agent + tenant first name; `owner_notified_flag`; both sides empty before T−4h and both get phone at T−4h; chat masked before and not after; `INVALID_ATTACHMENT`; `mark_thread_read`; OWNER_MEETING scheduling; block refuses both directions; `blocked` / `blocked_by_me` flags; blocked agent excluded from dispatch; unblock restores; chat + listing reports in admin queue with context; non-admin `ROLE_REQUIRED`; suspend blocks sending and agent RPCs, sets `broker_profiles.suspended` and ACTIONED; listing INACTIVE → `LISTING_UNAVAILABLE` |
| Phase 6 `:619-628, :682-687` | Blocked list role + initial; `RECIPIENT_DELETED`; deleted counterpart shown read-only |

PGlite runs no cron, so `process_calendar()` is called directly in the tests. Realtime and storage policies aren't exercised by `test-db`.

## 12. Known gaps / divergences

1. **Slot error copy:** `SLOT_INVALID` says "between 9:00 AM and 7:30 PM" (`src/lib/supabase.ts:61`). The server's last slot is 19:00 (`…1300:18`), and so is the UI grid.
2. **Suspension isn't universal.** README says a suspended user is "locked out of every RPC except admin". In fact only RPCs that call `require_role` check suspension, plus the message trigger. A suspended agent can still call:
   - `schedule_visit`
   - `get_counterpart_contact`
   - `mark_thread_read`
   - `block_user`
   - `submit_report`

   Already-accepted visits are not cancelled on suspend.
3. **Blocking doesn't gate contact.** `get_counterpart_contact` ignores `blocks`. If a tenant blocks an agent after acceptance, the visit stays live and phone numbers still unlock at T−4h.
4. **Reports can name any user id.** `submit_report` accepts an arbitrary `p_reported_user` (and `p_listing`) when no thread is given. There's no relationship check, no dedupe and no rate limit.
5. **Orphaned attachment files.** The upload happens before the message insert. If the insert fails (BLOCKED, LISTING_UNAVAILABLE…), the file stays in `chat-attachments`, and there's no DELETE policy or cleanup.
6. **OWNER_MEETING scheduling is loose.** It only requires ≥ 1 h ahead. There's no 60-day cap or slot grid on the server; the client limits it to the 09:00–19:00 grid and +60 d.
7. **Two suspension mechanisms share one flag.** `admin_set_broker_suspended` (agents tab) sets only `broker_profiles.suspended`, while `admin_suspend_user` sets both columns. Reinstating through either one clears the shared broker flag.
8. **Calendar grids start on different days.** Month and Week use a Sunday start (`startOfWeek` default); the `MiniMonth` picker uses a Monday start. This is cosmetic.
9. **`unlocked_4hr_flag` column naming:** the spec says the job "sets `unlocked_4hr_flag`", and that's how it's implemented. Access never reads it except through `event_unlocked`.
10. **Additions beyond the PROMPT spec:**
    - attachment name/type columns
    - `blocked_by_me`, `unlocked` and `counterpart_deleted` flags
    - `RECIPIENT_DELETED`
    - `suspended_at`
    - Without-Broker events start as DRAFT, so the owner confirms. The PROMPT left this as an open item; `…0400` first inserted SCHEDULED, and `…1300` changed it to DRAFT.

## 13. Source index

| Concern | Files |
|---|---|
| Schema & RPCs | `supabase/migrations/20261130000500_calendar.sql`, `…0600_messaging.sql`, `…0700_moderation_settings.sql`, `…1400_calendar_chat_moderation.sql`; overrides in `…1300_reservations_leads_wallet.sql` (slot rule, `reserve_visit`, `cancel_reservation`, `my_calendar`, privacy helpers) and `…1500_settings_notifications.sql` (`my_threads`, `messages_before_insert`) |
| Helpers used | `…0400_leads_wallet.sql` (`set_unlock_at`, `blocks`, `is_blocked_between`, `visitor_summary`, `accept_lead` thread/event creation, `close_listing_pipeline`, dispatch eligibility) |
| Storage / grants / Realtime / cron | `…0800_storage.sql`, `…0900_hardening.sql`, `…1000_cron.sql`, `…1600_notifications_cron_vault.sql` |
| Calendar UI | `src/features/calendar/{CalendarPage,ContactUnlockCard,ScheduleVisitDialog,MiniMonth}.tsx`, `api.ts` |
| Messaging UI | `src/features/messaging/{MessagesDrawer,ChatView,ThreadDetailsPanel}.tsx`, `api.ts`; shell wiring `src/components/layout/{AppShell,ShellContext}.tsx` |
| Moderation UI | `src/features/moderation/{ReportDialog,BlockDialog}.tsx`, `api.ts`; listing report link `src/features/listings/detail/PriceCard.tsx:58-70`; admin `src/features/admin/AdminConsole.tsx:275-340` |
| Error copy | `src/lib/supabase.ts` |
| Tests | `scripts/test-db.mjs` (sections listed in §11) |
