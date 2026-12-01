-- =============================================================================
-- Dwello · 1300 Phase 4: visit reservation, lead dispatch, agent app, wallet
-- BR-007 lead types · BR-008 window · BR-009 metrics only · BR-010 wallet
-- BR-012: no tenant name/contact reaches an agent before unlock_at
-- =============================================================================

-- Admin corrections that remove tokens get their own type: DEBIT stays exclusive to
-- accept_lead (one per lead, BR-010). Every ADJUSTMENT carries a mandatory note + created_by.
alter type public.wallet_txn_type add value if not exists 'ADJUSTMENT';

-- ---------- visit slots: every 30 min, 09:00–19:00 IST, ≥ 2h ahead, ≤ 60 days -------
create or replace function public.validate_visit_slot(p_dt timestamptz) returns void
language plpgsql stable as $$
declare ist timestamp := p_dt at time zone 'Asia/Kolkata'; h int := extract(hour from ist); m int := extract(minute from ist);
begin
  if p_dt < now() + interval '2 hours' then raise exception 'SLOT_TOO_SOON'; end if;
  if p_dt > now() + interval '60 days' then raise exception 'SLOT_TOO_FAR'; end if;
  if m not in (0, 30) or extract(second from ist) <> 0 or h < 9 or h > 19 or (h = 19 and m > 0) then
    raise exception 'SLOT_INVALID'; end if;
end $$;

-- ---------- reserve: With-Broker → TENANT_LEAD; Without-Broker → owner confirms ----------
create or replace function public.reserve_visit(p_listing uuid, p_visit_datetime timestamptz, p_room uuid default null)
returns public.visit_reservations language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('tenant'); li public.listings; r public.visit_reservations; v_thread uuid;
begin
  select * into li from public.listings where id = p_listing;
  if li.id is null or li.status <> 'PUBLISHED' then raise exception 'LISTING_UNAVAILABLE'; end if;
  if li.owner_id = v or li.assigned_broker_id = v then raise exception 'CANNOT_RESERVE_OWN_LISTING'; end if;
  if li.property_type = 'SHARED' then
    if p_room is null or not exists (select 1 from public.rooms where id = p_room and listing_id = li.id and status = 'AVAILABLE')
      then raise exception 'ROOM_REQUIRED'; end if;
  elsif p_room is not null then raise exception 'ROOM_NOT_APPLICABLE';
  end if;
  perform public.validate_visit_slot(p_visit_datetime);
  if public.is_blocked_between(v, li.owner_id) and li.broker_preference = 'WITHOUT_BROKER' then
    raise exception 'BLOCKED'; end if;
  if exists (select 1 from public.visit_reservations where listing_id = li.id and tenant_id = v
              and status not in ('CANCELLED','HANDED_OFF_OFFLINE','UNASSIGNED')) then
    raise exception 'ALREADY_RESERVED'; end if;

  insert into public.visit_reservations(listing_id, room_id, tenant_id, reserved_visit_datetime, unlock_at, status)
  values (li.id, p_room, v, p_visit_datetime, p_visit_datetime, 'REQUESTED') returning * into r;

  if li.broker_preference = 'WITH_BROKER' then
    -- BR-007: TENANT_LEAD, offered to one agent at a time ("Finding your agent…")
    update public.visit_reservations set status = 'FINDING_AGENT' where id = r.id;
    perform public.create_lead(li.id, 'TENANT_LEAD', r.id);
  else
    -- No lead, no tokens. Straight to the owner: tenant↔owner thread + a DRAFT event at the
    -- requested time that the owner confirms/reschedules (schedule_visit, Phase 5).
    insert into public.threads(listing_id, participant_a, participant_b, reservation_id)
    values (li.id, v, li.owner_id, r.id) returning id into v_thread;
    insert into public.calendar_events(reservation_id, listing_id, owner_id, tenant_id, event_type,
                                       scheduled_datetime, status, visitor_summary, owner_notified_flag)
    values (r.id, li.id, li.owner_id, v, 'TENANT_VISIT', p_visit_datetime, 'DRAFT',
            coalesce((select first_name from public.profiles where id = v), 'A tenant') || ' (tenant)', true);
    perform public.notify(li.owner_id, 'VISIT_REQUESTED', jsonb_build_object('reservation_id', r.id,
      'listing_id', li.id, 'visit_at', p_visit_datetime, 'thread_id', v_thread));
  end if;
  select * into r from public.visit_reservations where id = r.id;
  return r;
end $$;

-- ---------- tenant cancels: allowed up to unlock time (computed, not job-dependent) ----------
create or replace function public.cancel_reservation(p_reservation uuid)
returns public.visit_reservations language plpgsql security definer set search_path = public as $$
declare v uuid := auth.uid(); r public.visit_reservations; e record;
begin
  select * into r from public.visit_reservations where id = p_reservation for update;
  if r.id is null or r.tenant_id <> v then raise exception 'NOT_FOUND'; end if;
  if r.status in ('UNLOCKED','HANDED_OFF_OFFLINE','CANCELLED') then raise exception 'INVALID_STATE:%', r.status; end if;
  if now() >= r.unlock_at then raise exception 'CANCEL_WINDOW_CLOSED'; end if;
  update public.visit_reservations set status = 'CANCELLED' where id = r.id returning * into r;
  update public.lead_attempts set decision = 'EXPIRED' where decision = 'PENDING'
     and lead_id in (select id from public.leads where reservation_id = r.id);
  update public.leads set status = 'CANCELLED', current_attempt_id = null
   where reservation_id = r.id and status in ('DISPATCHING','UNASSIGNED');
  for e in update public.calendar_events set status = 'CANCELLED'
            where reservation_id = r.id and status in ('DRAFT','SCHEDULED') returning broker_id, owner_id loop
    if e.broker_id is not null then perform public.notify(e.broker_id, 'VISIT_CANCELLED', jsonb_build_object('reservation_id', r.id)); end if;
    perform public.notify(e.owner_id, 'VISIT_CANCELLED', jsonb_build_object('reservation_id', r.id));
  end loop;
  return r;
end $$;

-- ---------- agent privacy helper: is the tenant behind this lead unlocked for me? ----------
-- "Unlocked" = the unlock actually happened (flag set by unlock_event), or the visit is live and its
-- unlock time has passed (the gate never waits for the cron). A visit cancelled before unlock never unlocks.
create or replace function public.event_unlocked(e public.calendar_events) returns boolean
language sql stable as $$
  select e.unlocked_4hr_flag or (e.status <> 'CANCELLED' and e.unlock_at is not null and now() >= e.unlock_at) $$;

create or replace function public.tenant_unlocked_for_broker(p_lead uuid, p_broker uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.calendar_events e
                  where e.lead_id = p_lead and e.broker_id = p_broker and public.event_unlocked(e)) $$;

-- ---------- agent lead inbox: no tenant name or contact before unlock ----------
drop function if exists public.broker_lead_inbox();
create function public.broker_lead_inbox()
returns table (attempt_id uuid, lead_id uuid, lead_type public.lead_type, decision public.decision,
               dispatched_at timestamptz, deadline timestamptz, responded_at timestamptz, is_current boolean,
               lead_status public.lead_status, accepted_by_me boolean, token_cost int,
               listing_id uuid, listing_title text, display_type text, locality text, city text, rent_monthly int,
               cover_path text, room_name text, visit_datetime timestamptz, tenant_first_name text, owner_first_name text,
               event_id uuid, event_status public.event_status, unlock_at timestamptz, thread_id uuid)
language plpgsql stable security definer set search_path = public as $$
declare v uuid := public.require_role('broker');
begin
  return query
  select a.id, l.id, l.lead_type, a.decision, a.dispatched_at, a.deadline, a.responded_at,
         l.current_attempt_id = a.id, l.status, l.broker_id = v, public.lead_token_cost(l.lead_type),
         li.id, li.title, li.display_type, li.locality, li.city, coalesce(ro.rent_monthly, li.rent_monthly),
         (select m.storage_path from public.listing_media m where m.listing_id = li.id and m.media_type = 'PHOTO'
           order by m.scope, m.sort_order limit 1),
         ro.name,
         coalesce(e.scheduled_datetime, r.reserved_visit_datetime),
         -- BR-012: the tenant stays "Tenant" until the visit unlocks for this agent
         case when l.broker_id = v and public.tenant_unlocked_for_broker(l.id, v) then tp.first_name end,
         case when l.lead_type = 'HOUSE_OWNER_LEAD' then op.first_name end,
         case when l.broker_id = v then e.id end,
         case when l.broker_id = v then e.status end,
         case when l.broker_id = v then e.unlock_at end,
         case when l.broker_id = v then (select t.id from public.threads t where t.lead_id = l.id limit 1) end
    from public.lead_attempts a
    join public.leads l on l.id = a.lead_id
    join public.listings li on li.id = l.listing_id
    left join public.visit_reservations r on r.id = l.reservation_id
    left join public.rooms ro on ro.id = r.room_id
    left join public.profiles tp on tp.id = r.tenant_id
    left join public.profiles op on op.id = li.owner_id
    left join lateral (select ce.* from public.calendar_events ce where ce.lead_id = l.id and ce.broker_id = v
                        order by ce.created_at limit 1) e on true
   where a.broker_id = v
   order by (a.decision = 'PENDING') desc, a.dispatched_at desc;
end $$;

-- ---------- calendar feed: agents see "Tenant" until unlock ----------
create or replace function public.my_calendar(p_from timestamptz default now() - interval '30 days',
                                              p_to timestamptz default now() + interval '90 days')
returns table (event_id uuid, event_type public.event_type, status public.event_status,
               scheduled_datetime timestamptz, unlock_at timestamptz, my_role text,
               listing_id uuid, listing_title text, locality text, cover_path text,
               visitor_summary text, broker_first_name text, tenant_first_name text, owner_first_name text,
               thread_id uuid)
language plpgsql stable security definer set search_path = public as $$
begin
  return query
  select e.id, e.event_type, e.status, e.scheduled_datetime, e.unlock_at,
         case when auth.uid() = e.broker_id then 'broker' when auth.uid() = e.tenant_id then 'tenant' else 'owner' end,
         li.id, li.title, li.locality,
         (select m.storage_path from public.listing_media m where m.listing_id = li.id and m.media_type = 'PHOTO'
           order by m.scope, m.sort_order limit 1),
         case when auth.uid() = e.broker_id and e.event_type = 'TENANT_VISIT' and not public.event_unlocked(e)
              then 'You with a tenant' else e.visitor_summary end,
         bp.first_name,
         case when auth.uid() = e.broker_id and e.event_type = 'TENANT_VISIT' and not public.event_unlocked(e)
              then null else tp.first_name end,
         op.first_name,
         (select t.id from public.threads t where (t.lead_id = e.lead_id or t.reservation_id = e.reservation_id)
             and auth.uid() in (t.participant_a, t.participant_b) limit 1)
    from public.calendar_events e
    join public.listings li on li.id = e.listing_id
    left join public.profiles bp on bp.id = e.broker_id
    left join public.profiles tp on tp.id = e.tenant_id
    left join public.profiles op on op.id = e.owner_id
   where auth.uid() in (e.owner_id, e.broker_id, e.tenant_id)
     and (e.scheduled_datetime is null or e.scheduled_datetime between p_from and p_to)
   order by e.scheduled_datetime nulls first;
end $$;

-- ---------- threads: an agent sees the tenant as "Tenant" until unlock ----------
create or replace function public.my_threads()
returns table (thread_id uuid, listing_id uuid, listing_title text, listing_status public.listing_status,
               cover_path text, counterpart_id uuid, counterpart_first_name text, counterpart_last_initial text,
               counterpart_avatar text, counterpart_role text, last_message text, last_message_at timestamptz,
               unread_count int, blocked boolean)
language sql stable security definer set search_path = public as $$
  select t.id, li.id, li.title, li.status,
         (select m.storage_path from public.listing_media m where m.listing_id = li.id and m.media_type = 'PHOTO'
           order by m.scope, m.sort_order limit 1),
         o.id,
         case when masked then 'Tenant' else o.first_name end,
         case when masked then null else left(coalesce(o.last_name,''),1) || '.' end,
         case when masked then null else o.avatar_url end,
         case when o.id = li.owner_id then 'Owner'
              when exists (select 1 from public.leads l where l.id = t.lead_id and l.broker_id = o.id) then 'Agent'
              else 'Tenant' end,
         (select body from public.messages m where m.thread_id = t.id order by created_at desc limit 1),
         coalesce(t.last_message_at, t.created_at),
         (select count(*)::int from public.messages m where m.thread_id = t.id and m.read_at is null and m.sender_id <> auth.uid()),
         public.is_blocked_between(auth.uid(), o.id)
    from public.threads t
    join public.listings li on li.id = t.listing_id
    join public.profiles o on o.id = case when t.participant_a = auth.uid() then t.participant_b else t.participant_a end
    cross join lateral (select t.lead_id is not null
                          and exists (select 1 from public.leads l where l.id = t.lead_id and l.broker_id = auth.uid() and l.lead_type = 'TENANT_LEAD')
                          and not public.tenant_unlocked_for_broker(t.lead_id, auth.uid()) as masked) mk
   where auth.uid() in (t.participant_a, t.participant_b)
   order by coalesce(t.last_message_at, t.created_at) desc $$;

-- ---------- contact gate: locked view never names the tenant to an agent ----------
create or replace function public.get_counterpart_contact(p_event uuid)
returns table (unlocked boolean, unlock_at timestamptz, counterpart_role text,
               first_name text, last_name text, phone text, email text)
language plpgsql stable security definer set search_path = public as $$
declare v uuid := auth.uid(); e public.calendar_events; other uuid; role_label text; p public.profiles;
begin
  select * into e from public.calendar_events where id = p_event;
  if e.id is null or v is null then raise exception 'NOT_FOUND'; end if;
  if e.event_type = 'TENANT_VISIT' then
    if v = e.tenant_id then other := public.event_host(e); role_label := case when e.broker_id is null then 'owner' else 'broker' end;
    elsif v = public.event_host(e) then other := e.tenant_id; role_label := 'tenant';
    else raise exception 'NOT_FOUND'; end if;
  else
    if v = e.owner_id then other := e.broker_id; role_label := 'broker';
    elsif v = e.broker_id then other := e.owner_id; role_label := 'owner';
    else raise exception 'NOT_FOUND'; end if;
  end if;
  select * into p from public.profiles where id = other;
  if e.status = 'CANCELLED' or e.unlock_at is null or now() < e.unlock_at then
    return query select false, e.unlock_at, role_label,
      case when role_label = 'tenant' and v = e.broker_id then null else p.first_name end, null::text, null::text, null::text;
  else
    return query select true, e.unlock_at, role_label, p.first_name, p.last_name, p.phone, p.email;
  end if;
end $$;

-- ---------- profile_cards: an agent can't look a tenant up by id before unlock ----------
-- Hidden when the viewer has been offered (or accepted) a tenant lead from that tenant and none
-- of their visits together has unlocked yet.
create or replace function public.tenant_hidden_from_viewer(p_tenant uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and auth.uid() <> p_tenant
     and exists (select 1 from public.lead_attempts a join public.leads l on l.id = a.lead_id
                   join public.visit_reservations r on r.id = l.reservation_id
                  where a.broker_id = auth.uid() and r.tenant_id = p_tenant and l.lead_type = 'TENANT_LEAD')
     and not exists (select 1 from public.leads l join public.visit_reservations r on r.id = l.reservation_id
                      where l.broker_id = auth.uid() and r.tenant_id = p_tenant
                        and public.tenant_unlocked_for_broker(l.id, auth.uid())) $$;
create or replace view public.profile_cards with (security_barrier) as
  select p.id, p.first_name,
         case when p.last_name is null or p.last_name = '' then null else left(p.last_name, 1) || '.' end as last_initial,
         p.avatar_url, p.created_at, p.is_deleted
    from public.profiles p
   where not public.tenant_hidden_from_viewer(p.id);
revoke all on public.profile_cards from anon;
grant select on public.profile_cards to authenticated;

-- ---------- agent metrics (private; BR-009: no ratings) ----------
drop function if exists public.my_broker_metrics();
create function public.my_broker_metrics()
returns table (dispatches_90d int, acceptance_rate numeric, speed_score numeric, visit_completion_rate numeric,
               score numeric, avg_response_seconds int, accepted_leads int, completed_visits int, is_new boolean)
language plpgsql stable security definer set search_path = public as $$
declare v uuid := public.require_role('broker');
begin
  return query
  select m.dispatches_90d, m.acceptance_rate, m.speed_score, m.visit_completion_rate, m.score,
         (select round(avg(extract(epoch from (la.responded_at - la.dispatched_at))))::int from public.lead_attempts la
           where la.broker_id = v and la.responded_at is not null and la.dispatched_at > now() - interval '90 days'),
         (select count(*)::int from public.leads l where l.broker_id = v and l.status = 'ACCEPTED'),
         (select count(distinct e.lead_id)::int from public.calendar_events e join public.leads l on l.id = e.lead_id
           where l.broker_id = v and e.status = 'HANDED_OFF_OFFLINE'),
         m.dispatches_90d < 5
    from public.broker_metrics(v) m;
end $$;

create or replace function public.set_broker_localities(p_localities text[])
returns public.broker_profiles language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('broker'); r public.broker_profiles;
begin
  if coalesce(array_length(p_localities, 1), 0) = 0 then raise exception 'LOCALITIES_REQUIRED'; end if;
  update public.broker_profiles
     set localities = (select array_agg(distinct trim(x)) from unnest(p_localities) x where trim(x) <> '')
   where user_id = v returning * into r;
  return r;
end $$;

-- ---------- wallet: top-up requests (no payment gateway) ----------
create table public.wallet_topup_requests (
  id uuid primary key default gen_random_uuid(),
  broker_id uuid not null references auth.users(id) on delete cascade,
  tokens int not null check (tokens in (10, 25, 50)),
  status text not null default 'PENDING' check (status in ('PENDING','APPROVED','REJECTED','CANCELLED')),
  broker_note text check (broker_note is null or length(broker_note) <= 300),
  admin_note text check (admin_note is null or length(admin_note) <= 300),
  decided_by uuid references auth.users(id),
  decided_at timestamptz,
  transaction_id uuid references public.wallet_transactions(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index wallet_topup_one_pending on public.wallet_topup_requests(broker_id) where status = 'PENDING';
create trigger wallet_topup_touch before update on public.wallet_topup_requests for each row execute function public.touch_updated_at();
alter table public.wallet_topup_requests enable row level security;
create policy topup_read on public.wallet_topup_requests for select using (broker_id = auth.uid() or public.is_admin());
revoke insert, update, delete on public.wallet_topup_requests from anon, authenticated;

create or replace function public.broker_request_topup(p_tokens int, p_note text default null)
returns public.wallet_topup_requests language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('broker'); r public.wallet_topup_requests;
begin
  if p_tokens not in (10, 25, 50) then raise exception 'INVALID_PACK'; end if;
  if exists (select 1 from public.wallet_topup_requests where broker_id = v and status = 'PENDING') then
    raise exception 'TOPUP_ALREADY_PENDING'; end if;
  insert into public.wallet_topup_requests(broker_id, tokens, broker_note) values (v, p_tokens, nullif(left(trim(p_note), 300), ''))
  returning * into r;
  perform public.notify_admins('TOPUP_REQUESTED', jsonb_build_object('request_id', r.id, 'broker_id', v, 'tokens', p_tokens));
  return r;
end $$;

create or replace function public.broker_cancel_topup(p_request uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('broker');
begin
  update public.wallet_topup_requests set status = 'CANCELLED', decided_at = now()
   where id = p_request and broker_id = v and status = 'PENDING';
  if not found then raise exception 'NOT_PENDING'; end if;
end $$;

-- Approve → CREDIT (idempotency key derived from the request, so a double click credits once).
create or replace function public.admin_decide_topup(p_request uuid, p_approve boolean, p_note text default null)
returns public.wallet_topup_requests language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('admin'); r public.wallet_topup_requests; t uuid;
begin
  select * into r from public.wallet_topup_requests where id = p_request for update;
  if r.id is null then raise exception 'NOT_FOUND'; end if;
  if r.status <> 'PENDING' then
    if (r.status = 'APPROVED') = p_approve then return r; end if;  -- idempotent replay
    raise exception 'NOT_PENDING';
  end if;
  if p_approve then
    insert into public.wallets(broker_id) values (r.broker_id) on conflict do nothing;
    perform 1 from public.wallets where broker_id = r.broker_id for update;
    insert into public.wallet_transactions(broker_id, type, tokens, idempotency_key, note, created_by)
    values (r.broker_id, 'CREDIT', r.tokens, 'topup:' || r.id, 'Top-up · ' || r.tokens || ' token pack', v)
    returning id into t;
    update public.wallets set balance = balance + r.tokens where broker_id = r.broker_id;
    update public.wallet_topup_requests set status = 'APPROVED', decided_by = v, decided_at = now(),
           admin_note = nullif(left(trim(p_note), 300), ''), transaction_id = t where id = r.id returning * into r;
    perform public.notify(r.broker_id, 'WALLET_CREDITED', jsonb_build_object('tokens', r.tokens, 'request_id', r.id));
  else
    if coalesce(trim(p_note), '') = '' then raise exception 'NOTE_REQUIRED'; end if;
    update public.wallet_topup_requests set status = 'REJECTED', decided_by = v, decided_at = now(),
           admin_note = left(trim(p_note), 300) where id = r.id returning * into r;
    perform public.notify(r.broker_id, 'TOPUP_REJECTED', jsonb_build_object('request_id', r.id, 'note', r.admin_note));
  end if;
  return r;
end $$;

-- Manual credit requires a note now, too.
create or replace function public.admin_credit_wallet(p_broker uuid, p_tokens int, p_note text, p_idempotency_key text)
returns int language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('admin'); b int;
begin
  if p_tokens <= 0 or p_tokens > 10000 then raise exception 'INVALID_AMOUNT'; end if;
  if length(trim(coalesce(p_note, ''))) < 3 then raise exception 'NOTE_REQUIRED'; end if;
  if exists (select 1 from public.wallet_transactions where idempotency_key = p_idempotency_key) then
    return (select balance from public.wallets where broker_id = p_broker);
  end if;
  insert into public.wallets(broker_id) values (p_broker) on conflict do nothing;
  perform 1 from public.wallets where broker_id = p_broker for update;
  insert into public.wallet_transactions(broker_id, type, tokens, idempotency_key, note, created_by)
  values (p_broker, 'CREDIT', p_tokens, p_idempotency_key, trim(p_note), v);
  update public.wallets set balance = balance + p_tokens where broker_id = p_broker returning balance into b;
  perform public.notify(p_broker, 'WALLET_CREDITED', jsonb_build_object('tokens', p_tokens));
  return b;
end $$;

-- Admin correction that removes tokens (e.g. a credit entered twice). Never a lead charge.
create or replace function public.admin_correct_wallet(p_broker uuid, p_tokens int, p_note text, p_idempotency_key text)
returns int language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('admin'); b int;
begin
  if p_tokens <= 0 or p_tokens > 10000 then raise exception 'INVALID_AMOUNT'; end if;
  if length(trim(coalesce(p_note, ''))) < 5 then raise exception 'NOTE_REQUIRED'; end if;
  if exists (select 1 from public.wallet_transactions where idempotency_key = p_idempotency_key) then
    return (select balance from public.wallets where broker_id = p_broker);
  end if;
  select balance into b from public.wallets where broker_id = p_broker for update;
  if b is null then raise exception 'NOT_FOUND'; end if;
  if b < p_tokens then raise exception 'INSUFFICIENT_BALANCE'; end if;
  insert into public.wallet_transactions(broker_id, type, tokens, idempotency_key, note, created_by)
  values (p_broker, 'ADJUSTMENT', p_tokens, p_idempotency_key, trim(p_note), v);
  update public.wallets set balance = balance - p_tokens where broker_id = p_broker returning balance into b;
  return b;
end $$;

-- Ledger with lead links (agent's own; RLS-equivalent filter inside).
create or replace function public.my_wallet_ledger()
returns table (id uuid, type public.wallet_txn_type, tokens int, note text, created_at timestamptz,
               lead_id uuid, lead_type public.lead_type, listing_id uuid, listing_title text, topup_request_id uuid)
language plpgsql stable security definer set search_path = public as $$
declare v uuid := public.require_role('broker');
begin
  return query
  select t.id, t.type, t.tokens, t.note, t.created_at, t.lead_id, l.lead_type, li.id, li.title,
         (select r.id from public.wallet_topup_requests r where r.transaction_id = t.id)
    from public.wallet_transactions t
    left join public.leads l on l.id = t.lead_id
    left join public.listings li on li.id = l.listing_id
   where t.broker_id = v
   order by t.created_at desc limit 500;
end $$;

-- ---------- admin: leads monitor + top-up queue ----------
create or replace function public.admin_leads(p_status public.lead_status default null, p_type public.lead_type default null)
returns table (lead_id uuid, lead_type public.lead_type, status public.lead_status, created_at timestamptz,
               accepted_at timestamptz, listing_id uuid, listing_title text, locality text, city text,
               visit_datetime timestamptz, accepted_by text, token_cost int, attempts jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_role('admin');
  return query
  select l.id, l.lead_type, l.status, l.created_at, l.accepted_at, li.id, li.title, li.locality, li.city,
         r.reserved_visit_datetime,
         nullif(trim(coalesce(bp.first_name,'') || ' ' || coalesce(bp.last_name,'')), ''),
         public.lead_token_cost(l.lead_type),
         coalesce((select jsonb_agg(jsonb_build_object(
             'attempt_id', a.id, 'broker', trim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')),
             'rank_score', a.rank_score, 'decision', a.decision, 'dispatched_at', a.dispatched_at, 'deadline', a.deadline,
             'responded_at', a.responded_at, 'response_seconds', round(extract(epoch from (a.responded_at - a.dispatched_at))),
             'manual', a.manual, 'reject_reason', a.reject_reason) order by a.dispatched_at)
           from public.lead_attempts a join public.profiles p on p.id = a.broker_id where a.lead_id = l.id), '[]'::jsonb)
    from public.leads l
    join public.listings li on li.id = l.listing_id
    left join public.visit_reservations r on r.id = l.reservation_id
    left join public.profiles bp on bp.id = l.broker_id
   where (p_status is null or l.status = p_status) and (p_type is null or l.lead_type = p_type)
   order by l.created_at desc limit 300;
end $$;

create or replace function public.admin_topup_requests(p_status text default 'PENDING')
returns table (id uuid, broker_id uuid, broker_name text, tokens int, status text, broker_note text, admin_note text,
               balance int, created_at timestamptz, decided_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_role('admin');
  return query
  select r.id, r.broker_id, trim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')), r.tokens, r.status,
         r.broker_note, r.admin_note, coalesce(w.balance, 0), r.created_at, r.decided_at
    from public.wallet_topup_requests r join public.profiles p on p.id = r.broker_id
    left join public.wallets w on w.broker_id = r.broker_id
   where p_status is null or r.status = p_status
   order by r.created_at desc limit 300;
end $$;

-- ---------- privileges ----------
revoke execute on function public.tenant_unlocked_for_broker(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.tenant_hidden_from_viewer(uuid) from public, anon;
grant execute on function public.tenant_hidden_from_viewer(uuid) to authenticated;  -- used by the profile_cards view
do $$
declare f text;
begin
  foreach f in array array[
    'public.reserve_visit(uuid,timestamptz,uuid)', 'public.cancel_reservation(uuid)', 'public.broker_lead_inbox()',
    'public.my_calendar(timestamptz,timestamptz)', 'public.my_threads()', 'public.get_counterpart_contact(uuid)',
    'public.my_broker_metrics()', 'public.set_broker_localities(text[])', 'public.broker_request_topup(int,text)',
    'public.broker_cancel_topup(uuid)', 'public.admin_decide_topup(uuid,boolean,text)',
    'public.admin_credit_wallet(uuid,int,text,text)', 'public.admin_correct_wallet(uuid,int,text,text)',
    'public.my_wallet_ledger()', 'public.admin_leads(public.lead_status,public.lead_type)', 'public.admin_topup_requests(text)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.wallet_topup_requests, public.wallet_transactions, public.leads;
  end if;
end $$;
