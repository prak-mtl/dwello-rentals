-- =============================================================================
-- Dwello · 0500 calendar, 4-hour unlock, offline handoff
-- BR-011 owner sees who is coming · BR-012 unlock at T−4h · BR-013 handoff
-- =============================================================================

create table public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid references public.leads(id) on delete cascade,
  reservation_id uuid references public.visit_reservations(id) on delete cascade,
  listing_id uuid not null references public.listings(id) on delete cascade,
  owner_id uuid not null references auth.users(id),
  broker_id uuid references auth.users(id),          -- null for Without-Broker visits
  tenant_id uuid references auth.users(id),          -- null for OWNER_MEETING
  event_type public.event_type not null,
  scheduled_datetime timestamptz,
  visitor_summary text,                              -- broker name + tenant first name only
  owner_notified_flag boolean not null default false,
  unlock_at timestamptz,
  unlocked_4hr_flag boolean not null default false,  -- set by the job; NOT what gates access
  status public.event_status not null default 'DRAFT',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint scheduled_needs_time check (status in ('DRAFT','CANCELLED') or scheduled_datetime is not null),
  constraint visit_has_tenant check (event_type <> 'TENANT_VISIT' or tenant_id is not null)
);
create index calendar_events_unlock_idx on public.calendar_events(unlock_at) where not unlocked_4hr_flag;
create index calendar_events_owner_idx on public.calendar_events(owner_id, scheduled_datetime);
create index calendar_events_broker_idx on public.calendar_events(broker_id, scheduled_datetime);
create index calendar_events_tenant_idx on public.calendar_events(tenant_id, scheduled_datetime);
create trigger calendar_events_touch before update on public.calendar_events
  for each row execute function public.touch_updated_at();
create trigger calendar_events_unlock before insert or update of scheduled_datetime
  on public.calendar_events for each row execute function public.set_unlock_at();

-- the host on an event: broker if any, else the owner (Without-Broker visit)
create or replace function public.event_host(e public.calendar_events) returns uuid
language sql immutable as $$ select coalesce(e.broker_id, e.owner_id) $$;

-- ---------- unlock (idempotent) ------------------------------------------------
create or replace function public.unlock_event(p_event uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare e public.calendar_events;
begin
  update public.calendar_events
     set unlocked_4hr_flag = true,
         status = case when status in ('DRAFT','SCHEDULED') then 'UNLOCKED'::public.event_status else status end
   where id = p_event and not unlocked_4hr_flag and status <> 'CANCELLED'
     and unlock_at is not null and unlock_at <= now()
  returning * into e;
  if e.id is null then return false; end if;
  if e.reservation_id is not null then
    update public.visit_reservations set status = 'UNLOCKED'
     where id = e.reservation_id and status in ('AGENT_ASSIGNED','SCHEDULED');
  end if;
  perform public.notify(public.event_host(e), 'CONTACT_UNLOCKED', jsonb_build_object('event_id', e.id, 'visit_at', e.scheduled_datetime));
  perform public.notify(coalesce(e.tenant_id, e.owner_id), 'CONTACT_UNLOCKED', jsonb_build_object('event_id', e.id, 'visit_at', e.scheduled_datetime));
  return true;
end $$;

-- pg_cron every minute: notify unlocks, then hand off visits whose time has come.
create or replace function public.process_calendar()
returns jsonb language plpgsql security definer set search_path = public as $$
declare r record; n_unlock int := 0; n_hand int := 0;
begin
  for r in select id from public.calendar_events
            where not unlocked_4hr_flag and status in ('DRAFT','SCHEDULED') and unlock_at <= now()
            for update skip locked loop
    if public.unlock_event(r.id) then n_unlock := n_unlock + 1; end if;
  end loop;

  -- BR-013: once unlocked and the visit time arrives, Dwello's job is done.
  for r in update public.calendar_events set status = 'HANDED_OFF_OFFLINE'
            where status = 'UNLOCKED' and scheduled_datetime <= now()
            returning id, reservation_id, broker_id loop
    n_hand := n_hand + 1;
    if r.reservation_id is not null then
      update public.visit_reservations set status = 'HANDED_OFF_OFFLINE' where id = r.reservation_id and status = 'UNLOCKED';
    end if;
    if r.broker_id is not null then perform public.refresh_broker_metrics(r.broker_id); end if;
  end loop;
  return jsonb_build_object('unlocked', n_unlock, 'handed_off', n_hand);
end $$;

-- ---------- broker schedules the visit (BR-011) -----------------------------
create or replace function public.schedule_visit(p_event uuid, p_datetime timestamptz)
returns public.calendar_events language plpgsql security definer set search_path = public as $$
declare v uuid := auth.uid(); e public.calendar_events;
begin
  select * into e from public.calendar_events where id = p_event for update;
  if e.id is null or v is null or v <> public.event_host(e) then raise exception 'NOT_FOUND'; end if;
  if e.status not in ('DRAFT','SCHEDULED') then raise exception 'INVALID_STATE:%', e.status; end if;
  if e.event_type = 'TENANT_VISIT' then
    perform public.validate_visit_slot(p_datetime);
  elsif p_datetime < now() + interval '1 hour' then raise exception 'SLOT_TOO_SOON';
  end if;

  update public.calendar_events
     set scheduled_datetime = p_datetime, status = 'SCHEDULED', owner_notified_flag = true,
         visitor_summary = case when e.event_type = 'TENANT_VISIT' and e.broker_id is not null
                                then public.visitor_summary(e.broker_id, e.tenant_id) else visitor_summary end
   where id = e.id returning * into e;
  if e.reservation_id is not null then
    update public.visit_reservations set reserved_visit_datetime = p_datetime, status = 'SCHEDULED'
     where id = e.reservation_id;
    perform public.notify(e.tenant_id, 'VISIT_SCHEDULED', jsonb_build_object('event_id', e.id, 'visit_at', p_datetime));
  end if;
  perform public.notify(e.owner_id, 'VISIT_SCHEDULED', jsonb_build_object('event_id', e.id, 'visit_at', p_datetime,
    'visitor_summary', e.visitor_summary));
  if e.unlock_at <= now() then perform public.unlock_event(e.id); end if;  -- < 4h away → unlock now
  select * into e from public.calendar_events where id = e.id;
  return e;
end $$;

-- ---------- BR-012 contact gate (computed; does not depend on the cron) -----
create or replace function public.get_counterpart_contact(p_event uuid)
returns table (unlocked boolean, unlock_at timestamptz, counterpart_role text,
               first_name text, last_name text, phone text, email text)
language plpgsql stable security definer set search_path = public as $$
declare v uuid := auth.uid(); e public.calendar_events; other uuid; role_label text; p public.profiles;
begin
  select * into e from public.calendar_events where id = p_event;
  if e.id is null or v is null then raise exception 'NOT_FOUND'; end if;

  if e.event_type = 'TENANT_VISIT' then
    -- only the tenant and the host (broker, or owner on a Without-Broker listing) — never the owner of a broker visit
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
    return query select false, e.unlock_at, role_label, p.first_name, null::text, null::text, null::text;
  else
    return query select true, e.unlock_at, role_label, p.first_name, p.last_name, p.phone, p.email;
  end if;
end $$;

-- Calendar feed for any persona (owner sees listing, time, broker name, tenant first name only).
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
         e.visitor_summary, bp.first_name, tp.first_name, op.first_name,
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

-- Tenant's reservations with display status
create or replace function public.my_reservations()
returns table (reservation_id uuid, status public.reservation_status, reserved_visit_datetime timestamptz,
               unlock_at timestamptz, listing_id uuid, listing_title text, display_type text, locality text,
               cover_path text, room_name text, event_id uuid, thread_id uuid, agent_first_name text)
language plpgsql stable security definer set search_path = public as $$
begin
  return query
  select r.id, r.status, r.reserved_visit_datetime, r.unlock_at, li.id, li.title, li.display_type, li.locality,
         (select m.storage_path from public.listing_media m where m.listing_id = li.id and m.media_type = 'PHOTO'
           order by m.scope, m.sort_order limit 1),
         ro.name, e.id,
         (select t.id from public.threads t where t.reservation_id = r.id limit 1),
         bp.first_name
    from public.visit_reservations r
    join public.listings li on li.id = r.listing_id
    left join public.rooms ro on ro.id = r.room_id
    left join lateral (select * from public.calendar_events ce where ce.reservation_id = r.id
                        and ce.status <> 'CANCELLED' order by ce.created_at desc limit 1) e on true
    left join public.profiles bp on bp.id = e.broker_id
   where r.tenant_id = auth.uid()
   order by r.reserved_visit_datetime desc;
end $$;

alter table public.calendar_events enable row level security;
create policy calendar_read on public.calendar_events for select using (
  auth.uid() in (owner_id, broker_id, tenant_id) or public.is_admin());
revoke insert, update, delete on public.calendar_events from anon, authenticated;
