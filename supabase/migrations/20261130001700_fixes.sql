-- =============================================================================
-- Dwello · 1700 fixes found while writing docs/specs (see docs/specs/known-issues.md)
-- =============================================================================

-- ---------- helper: suspended / deleted users are refused ----------
create or replace function public.require_active_user() returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v uuid := auth.uid();
begin
  if v is null then raise exception 'AUTH_REQUIRED' using errcode = '28000'; end if;
  if exists (select 1 from public.profiles where id = v and is_deleted) then
    raise exception 'ACCOUNT_DELETED' using errcode = '42501'; end if;
  if exists (select 1 from public.profiles where id = v and suspended_at is not null) then
    raise exception 'ACCOUNT_SUSPENDED' using errcode = '42501'; end if;
  return v;
end $$;

-- ---------- BR-001/003: a cancelled request can't be worked on or published ----------
-- Before: cancel_owner_request only expired PENDING offers, so a creator who had already accepted
-- could keep editing and publish; the request then flipped from CANCELLED to PUBLISHED.
create or replace function public.cancel_owner_request(p_request uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('owner'); r public.owner_requests; a record;
begin
  select * into r from public.owner_requests where id = p_request for update;
  if r.id is null or r.owner_id <> v then raise exception 'NOT_FOUND'; end if;
  if r.status not in ('SUBMITTED','DISPATCHING','CREATOR_ASSIGNED','UNASSIGNED') then
    raise exception 'INVALID_STATE:%', r.status; end if;
  update public.creator_assignments set decision = 'EXPIRED', responded_at = now()
   where request_id = r.id and decision = 'PENDING';
  update public.owner_requests set status = 'CANCELLED', current_assignment_id = null where id = r.id;
  -- the creator's half-built draft goes offline, and the creator is told
  update public.listings set status = 'INACTIVE' where request_id = r.id and status = 'DRAFT';
  for a in select creator_id from public.creator_assignments
            where request_id = r.id and decision = 'ACCEPTED' and submitted_at is null loop
    perform public.notify(a.creator_id, 'REQUEST_CANCELLED',
      jsonb_build_object('request_id', r.id, 'locality', r.locality));
  end loop;
end $$;

create or replace function public.guard_cancelled_request() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.owner_requests where id = new.request_id and status = 'CANCELLED') then
    raise exception 'REQUEST_CANCELLED' using errcode = '42501'; end if;
  return new;
end $$;
-- every creator task (save listing, verify, payment, checklist refresh, submit) writes the accepted
-- assignment; the first listing save inserts the draft.
create trigger creator_assignments_request_open before update on public.creator_assignments
  for each row when (old.decision = 'ACCEPTED' and new.decision = 'ACCEPTED')
  execute function public.guard_cancelled_request();
create trigger listings_request_open before insert on public.listings
  for each row when (new.request_id is not null)
  execute function public.guard_cancelled_request();

-- ---------- BR-003: a replacement creator takes over the existing draft ----------
-- Before: the draft kept the old creator_id, so the new creator couldn't upload media or edit rooms.
create or replace function public.on_assignment_accepted() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.listings set creator_id = new.creator_id
   where request_id = new.request_id and status = 'DRAFT' and creator_id is distinct from new.creator_id;
  if found then perform public.refresh_creator_checklist(new.id); end if;
  return new;
end $$;
create trigger creator_assignments_accepted after update of decision on public.creator_assignments
  for each row when (old.decision = 'PENDING' and new.decision = 'ACCEPTED')
  execute function public.on_assignment_accepted();

-- ---------- privacy: creators see the exact address only after accepting ----------
create or replace function public.is_request_creator(p_request uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.creator_assignments
                  where request_id = p_request and creator_id = auth.uid() and decision = 'ACCEPTED') $$;

-- Creator inbox: offer facts for every request offered to the caller; address only once accepted.
create or replace function public.my_creator_requests()
returns table (id uuid, status public.owner_request_status, current_assignment_id uuid, locality text, city text,
               property_type public.property_type, bhk int, available_from date, preferred_onsite_datetime timestamptz,
               broker_preference public.broker_preference, address_line text, pincode text)
language plpgsql stable security definer set search_path = public as $$
declare v uuid := public.require_role('creator');
begin
  return query
  select r.id, r.status, r.current_assignment_id, r.locality, r.city, r.property_type, r.bhk, r.available_from,
         r.preferred_onsite_datetime, r.broker_preference,
         case when acc then r.address_line end, case when acc then r.pincode end
    from public.owner_requests r
    cross join lateral (select exists (select 1 from public.creator_assignments a where a.request_id = r.id
                                        and a.creator_id = v and a.decision = 'ACCEPTED') as acc) x
   where exists (select 1 from public.creator_assignments a where a.request_id = r.id and a.creator_id = v);
end $$;

-- ---------- Without-Broker reservations no longer get stuck in REQUESTED ----------
-- The owner-hosted DRAFT event unlocks at T−4h like any other; its reservation now follows it
-- (REQUESTED → UNLOCKED → HANDED_OFF_OFFLINE) instead of blocking re-reservation forever.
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
     where id = e.reservation_id and status in ('REQUESTED','AGENT_ASSIGNED','SCHEDULED');
  end if;
  perform public.notify(public.event_host(e), 'CONTACT_UNLOCKED', jsonb_build_object('event_id', e.id, 'visit_at', e.scheduled_datetime));
  perform public.notify(coalesce(e.tenant_id, e.owner_id), 'CONTACT_UNLOCKED', jsonb_build_object('event_id', e.id, 'visit_at', e.scheduled_datetime));
  return true;
end $$;
-- stuck rows from before this fix: the event already moved on, so move the reservation with it
update public.visit_reservations r set status = e.status::text::public.reservation_status
  from public.calendar_events e
 where e.reservation_id = r.id and r.status = 'REQUESTED' and e.status in ('UNLOCKED','HANDED_OFF_OFFLINE');

-- ---------- BR-012: no contact after a block; suspended users get nothing ----------
create or replace function public.get_counterpart_contact(p_event uuid)
returns table (unlocked boolean, unlock_at timestamptz, counterpart_role text,
               first_name text, last_name text, phone text, email text)
language plpgsql stable security definer set search_path = public as $$
declare v uuid := public.require_active_user(); e public.calendar_events; other uuid; role_label text; p public.profiles;
begin
  select * into e from public.calendar_events where id = p_event;
  if e.id is null then raise exception 'NOT_FOUND'; end if;
  if e.event_type = 'TENANT_VISIT' then
    if v = e.tenant_id then other := public.event_host(e); role_label := case when e.broker_id is null then 'owner' else 'broker' end;
    elsif v = public.event_host(e) then other := e.tenant_id; role_label := 'tenant';
    else raise exception 'NOT_FOUND'; end if;
  else
    if v = e.owner_id then other := e.broker_id; role_label := 'broker';
    elsif v = e.broker_id then other := e.owner_id; role_label := 'owner';
    else raise exception 'NOT_FOUND'; end if;
  end if;
  if e.status = 'CANCELLED' or e.unlock_at is null or now() < e.unlock_at then return; end if;
  if public.is_blocked_between(v, other) then return; end if;
  select * into p from public.profiles where id = other and not is_deleted;
  if p.id is null then return; end if;
  return query select true, e.unlock_at, role_label, p.first_name, p.last_name, p.phone, p.email;
end $$;

create or replace function public.schedule_visit(p_event uuid, p_datetime timestamptz)
returns public.calendar_events language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_active_user(); e public.calendar_events;
begin
  select * into e from public.calendar_events where id = p_event for update;
  if e.id is null or v <> public.event_host(e) then raise exception 'NOT_FOUND'; end if;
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

create or replace function public.submit_report(p_reason public.report_reason, p_details text default null,
  p_thread uuid default null, p_listing uuid default null, p_reported_user uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_active_user(); v_id uuid; v_user uuid := p_reported_user;
begin
  if p_thread is not null then
    if not public.is_thread_participant(p_thread) then raise exception 'NOT_FOUND'; end if;
    select case when participant_a = v then participant_b else participant_a end, listing_id
      into v_user, p_listing from public.threads where id = p_thread;
  end if;
  insert into public.reports(reporter_id, thread_id, listing_id, reported_user_id, reason, details)
  values (v, p_thread, p_listing, v_user, p_reason, nullif(trim(p_details), ''))
  returning id into v_id;
  perform public.notify_admins('REPORT_SUBMITTED', jsonb_build_object('report_id', v_id, 'reason', p_reason));
  return v_id;
end $$;

-- ---------- suspension: both admin paths move live offers on ----------
create or replace function public.admin_set_broker_suspended(p_broker uuid, p_suspended boolean)
returns void language plpgsql security definer set search_path = public as $$
declare a record;
begin
  perform public.require_role('admin');
  update public.broker_profiles set suspended = p_suspended where user_id = p_broker;
  if not found then raise exception 'NOT_FOUND'; end if;
  if p_suspended then
    for a in select la.id, la.lead_id from public.lead_attempts la where la.broker_id = p_broker and la.decision = 'PENDING' for update loop
      update public.lead_attempts set decision = 'REJECTED', responded_at = now(), reject_reason = 'agent suspended' where id = a.id;
      perform public.dispatch_next_attempt(a.lead_id);
    end loop;
  end if;
end $$;

create or replace function public.admin_suspend_user(p_user uuid, p_suspend boolean, p_report uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('admin'); a record;
begin
  if p_user = v then raise exception 'CANNOT_SUSPEND_SELF'; end if;
  update public.profiles set suspended_at = case when p_suspend then now() end where id = p_user;
  if not found then raise exception 'NOT_FOUND'; end if;
  update public.broker_profiles set suspended = p_suspend where user_id = p_user;
  if p_suspend then
    update public.creator_profiles set availability_status = 'UNAVAILABLE' where user_id = p_user;
    -- a suspended agent's live offers move on immediately
    for a in select la.id, la.lead_id from public.lead_attempts la where la.broker_id = p_user and la.decision = 'PENDING' for update loop
      update public.lead_attempts set decision = 'REJECTED', responded_at = now(), reject_reason = 'agent suspended' where id = a.id;
      perform public.dispatch_next_attempt(a.lead_id);
    end loop;
    -- and so do a suspended creator's open on-site offers
    for a in update public.creator_assignments ca set decision = 'REJECTED', responded_at = now(), reject_reason = 'creator suspended'
              where ca.creator_id = p_user and ca.decision = 'PENDING'
                and exists (select 1 from public.owner_requests o where o.id = ca.request_id and o.current_assignment_id = ca.id)
            returning ca.request_id loop
      perform public.dispatch_creator(a.request_id);
    end loop;
  end if;
  if p_report is not null then update public.reports set status = 'ACTIONED', reviewed_by = v where id = p_report; end if;
end $$;

-- ---------- an admin takedown can't be undone by the owner's Re-list ----------
alter table public.listings add column if not exists taken_down_at timestamptz;

create or replace function public.admin_set_listing_inactive(p_listing uuid, p_report uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('admin');
begin
  update public.listings set status = 'INACTIVE', taken_down_at = now() where id = p_listing and status in ('PUBLISHED','RENTED');
  if not found then raise exception 'NOT_FOUND'; end if;
  perform public.close_listing_pipeline(p_listing);
  perform public.notify((select owner_id from public.listings where id = p_listing), 'LISTING_DEACTIVATED',
    jsonb_build_object('listing_id', p_listing));
  if p_report is not null then update public.reports set status = 'ACTIONED', reviewed_by = v where id = p_report; end if;
end $$;

create or replace function public.owner_set_listing_status(p_listing uuid, p_status public.listing_status)
returns public.listings language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('owner'); l public.listings;
begin
  select * into l from public.listings where id = p_listing for update;
  if l.id is null or l.owner_id <> v then raise exception 'NOT_FOUND'; end if;
  if l.status = 'DRAFT' then raise exception 'NOT_PUBLISHED_YET'; end if;
  if p_status not in ('PUBLISHED','RENTED','INACTIVE') then raise exception 'INVALID_STATUS'; end if;
  if l.taken_down_at is not null then raise exception 'LISTING_TAKEN_DOWN'; end if;
  update public.listings set status = p_status where id = l.id returning * into l;
  if p_status in ('RENTED','INACTIVE') then
    perform public.close_listing_pipeline(l.id);
  end if;
  return l;
end $$;

-- ---------- notifications: failed e-mails are retried (up to 5 tries within a day) ----------
alter table public.notifications add column if not exists send_attempts int not null default 0;

drop function if exists public.claim_notifications_for_email(int);
create function public.claim_notifications_for_email(p_limit int default 100)
returns table (id uuid, type text, payload jsonb, email text, phone text,
               updates_email boolean, messages_whatsapp boolean, updates_whatsapp boolean)
language sql security definer set search_path = public as $$
  with c as (
    update public.notifications n set emailed_at = now(), send_attempts = n.send_attempts + 1
     where n.id in (select id from public.notifications where emailed_at is null and send_attempts < 5
                     and created_at > now() - interval '1 day' order by created_at limit p_limit
                     for update skip locked)
    returning n.id, n.type, n.payload, n.user_id)
  select c.id, c.type, c.payload, p.email, p.phone, coalesce(np.updates_email, false),
         coalesce(np.messages_whatsapp, true), coalesce(np.updates_whatsapp, false)
    from c join public.profiles p on p.id = c.user_id
    left join public.notification_prefs np on np.user_id = c.user_id
   where not p.is_deleted $$;

-- the Edge Function hands a row back when its e-mail failed, so the next run retries it
create or replace function public.release_notification_claim(p_id uuid) returns void
language sql security definer set search_path = public as $$
  update public.notifications set emailed_at = null where id = p_id $$;

-- ---------- profiles: names and date of birth only through validated RPCs ----------
-- Before: the column grant let clients write first_name/last_name/date_of_birth directly,
-- bypassing update_legal_name / complete_signup. Only the avatar path stays client-writable.
revoke update on public.profiles from anon, authenticated;
grant update (avatar_url) on public.profiles to authenticated;

-- ---------- privileges ----------
-- Postgres grants EXECUTE to PUBLIC on every new function, and 0900 only revoked from `anon`,
-- so anon could still call ~30 RPCs through PUBLIC (each refused it internally, but it shouldn't
-- reach them). Re-state every function's grants explicitly: keep what authenticated/service_role
-- had, drop PUBLIC and anon except for the browse/RLS helpers anon genuinely needs.
-- has_role(role, any_user) is no longer callable by clients at all (it disclosed role membership);
-- every caller is a SECURITY DEFINER function.
do $$
declare r record; had_auth boolean; had_service boolean;
begin
  for r in select p.oid, p.oid::regprocedure as sig, p.proname from pg_proc p
             join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f'
              and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    had_auth := has_function_privilege('authenticated', r.oid, 'execute');
    had_service := has_function_privilege('service_role', r.oid, 'execute');
    execute format('revoke execute on function %s from public, anon', r.sig);
    if had_auth then execute format('grant execute on function %s to authenticated', r.sig); end if;
    if had_service then execute format('grant execute on function %s to service_role', r.sig); end if;
    if r.proname in ('server_now','cfg','get_listing_agent','can_see_listing','is_admin','is_draft_creator',
                     'lead_token_cost','event_host','validate_visit_slot','event_unlocked','thread_unlocked',
                     'is_blocked_between','is_listing_owner','is_request_creator','is_request_owner',
                     'is_reservation_broker','is_reservation_tenant','is_thread_participant','has_attempt_on_lead') then
      execute format('grant execute on function %s to anon', r.sig);
    end if;
  end loop;
end $$;
revoke execute on function public.has_role(public.app_role, uuid) from public, anon, authenticated;
revoke execute on function public.claim_notifications_for_email(int) from public, anon, authenticated;
revoke execute on function public.release_notification_claim(uuid) from public, anon, authenticated;
grant execute on function public.claim_notifications_for_email(int), public.release_notification_claim(uuid) to service_role;
revoke execute on function public.guard_cancelled_request(), public.on_assignment_accepted() from public, anon, authenticated;
revoke execute on function public.require_active_user() from public, anon;
grant execute on function public.my_creator_requests() to authenticated;
