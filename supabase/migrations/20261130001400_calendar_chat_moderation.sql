-- =============================================================================
-- Dwello · 1400 Phase 5: calendar unlock, messaging, report & block
-- BR-006 no calling · BR-011 owner sees who is coming · BR-012 4-hour unlock
-- BR-013 offline handoff · conflict #2 threads + chat masking
-- =============================================================================

-- ---------- BR-012: contact gate returns NOTHING before unlock_at ----------
-- The caller already knows unlock_at from their calendar/reservation feed; this RPC only ever
-- returns a row when contact may be shared (now() >= unlock_at, visit not cancelled).
create or replace function public.get_counterpart_contact(p_event uuid)
returns table (unlocked boolean, unlock_at timestamptz, counterpart_role text,
               first_name text, last_name text, phone text, email text)
language plpgsql stable security definer set search_path = public as $$
declare v uuid := auth.uid(); e public.calendar_events; other uuid; role_label text; p public.profiles;
begin
  select * into e from public.calendar_events where id = p_event;
  if e.id is null or v is null then raise exception 'NOT_FOUND'; end if;
  if e.event_type = 'TENANT_VISIT' then
    -- only the tenant and the host (agent, or owner on a Without-Broker listing), never the owner of an agent visit
    if v = e.tenant_id then other := public.event_host(e); role_label := case when e.broker_id is null then 'owner' else 'broker' end;
    elsif v = public.event_host(e) then other := e.tenant_id; role_label := 'tenant';
    else raise exception 'NOT_FOUND'; end if;
  else
    if v = e.owner_id then other := e.broker_id; role_label := 'broker';
    elsif v = e.broker_id then other := e.owner_id; role_label := 'owner';
    else raise exception 'NOT_FOUND'; end if;
  end if;
  if e.status = 'CANCELLED' or e.unlock_at is null or now() < e.unlock_at then return; end if;
  select * into p from public.profiles where id = other and not is_deleted;
  if p.id is null then return; end if;
  return query select true, e.unlock_at, role_label, p.first_name, p.last_name, p.phone, p.email;
end $$;

-- ---------- chat masking: Indian phone formats + emails, before unlock ----------
-- Phones: +91 / 91 / 0 prefixes, spaces, dashes, dots, parentheses, one digit at a time.
-- Masks digit runs of ≥ 10 digits, and 8–9 digit runs unless they look like a date (2026-12-05).
-- Emails: normal addresses and "name [at] gmail [dot] com" style.
create or replace function public.mask_contact(p text) returns text
language plpgsql immutable as $$
declare
  out_text text := p;
  m text;
  digits int;
  mask constant text := '•••• (shared 4 hours before your visit)';
begin
  if p is null then return p; end if;
  -- a dot either plain or spaced on BOTH sides ("gmail . com"), so "x@gmail.com. Is" keeps " Is"
  out_text := regexp_replace(out_text, '[A-Za-z0-9._%+-]+\s*@\s*[A-Za-z0-9-]+((\.|\s+\.\s+)[A-Za-z0-9-]+)*(\.|\s+\.\s+)[A-Za-z]{2,}\M', mask, 'g');
  out_text := regexp_replace(out_text, '[A-Za-z0-9._%+-]+\s*[\[(]\s*at\s*[\])]\s*[A-Za-z0-9-]+\s*[\[(]\s*dot\s*[\])]\s*[A-Za-z]{2,}', mask, 'gi');
  for m in select (regexp_matches(out_text, '(\+?\(?\d[\d\s().\-–]{6,}\d\)?)', 'g'))[1] loop
    digits := length(regexp_replace(m, '\D', '', 'g'));
    if digits >= 10
       or (digits between 8 and 9 and m !~ '^\s*\d{1,4}[-./]\d{1,2}[-./]\d{1,4}\s*$') then
      out_text := replace(out_text, m, mask);
    end if;
  end loop;
  return out_text;
end $$;

create or replace function public.thread_unlocked(p_thread uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.threads t join public.calendar_events e
      on (e.lead_id = t.lead_id or e.reservation_id = t.reservation_id)
     where t.id = p_thread and e.status <> 'CANCELLED' and e.unlock_at is not null and now() >= e.unlock_at) $$;

-- ---------- suspension (admin, from the reports queue) ----------
alter table public.profiles add column if not exists suspended_at timestamptz;

create or replace function public.require_role(p_role public.app_role) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v uuid := auth.uid();
begin
  if v is null then raise exception 'AUTH_REQUIRED' using errcode = '28000'; end if;
  if not public.has_role(p_role, v) then
    raise exception 'ROLE_REQUIRED:%', p_role using errcode = '42501';
  end if;
  if exists (select 1 from public.profiles where id = v and is_deleted) then
    raise exception 'ACCOUNT_DELETED' using errcode = '42501';
  end if;
  if p_role <> 'admin' and exists (select 1 from public.profiles where id = v and suspended_at is not null) then
    raise exception 'ACCOUNT_SUSPENDED' using errcode = '42501';
  end if;
  return v;
end $$;

-- ---------- messages: attachments, blocks, suspension, masking ----------
alter table public.messages drop constraint if exists messages_body_check;
alter table public.messages add constraint messages_body_check
  check (length(body) <= 4000 and (length(body) >= 1 or attachment_path is not null));
alter table public.messages add column if not exists attachment_name text check (attachment_name is null or length(attachment_name) <= 200);
alter table public.messages add column if not exists attachment_type text check (attachment_type is null or attachment_type in
  ('image/jpeg','image/png','image/webp','application/pdf'));

create or replace function public.messages_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare t public.threads;
begin
  new.sender_id := auth.uid();
  new.read_at := null;
  new.created_at := now();
  select * into t from public.threads where id = new.thread_id;
  if t.id is null or new.sender_id is null or new.sender_id not in (t.participant_a, t.participant_b) then raise exception 'NOT_A_PARTICIPANT'; end if;
  -- block is enforced here (server-side), in both directions
  if public.is_blocked_between(t.participant_a, t.participant_b) then raise exception 'BLOCKED'; end if;
  if exists (select 1 from public.profiles where id = new.sender_id and (suspended_at is not null or is_deleted)) then
    raise exception 'ACCOUNT_SUSPENDED'; end if;
  if (select status from public.listings where id = t.listing_id) in ('RENTED','INACTIVE') then raise exception 'LISTING_UNAVAILABLE'; end if;
  -- attachments must live in this thread's folder of the private chat bucket
  if new.attachment_path is not null and new.attachment_path not like t.id::text || '/%' then raise exception 'INVALID_ATTACHMENT'; end if;
  new.body := coalesce(new.body, '');
  if not public.thread_unlocked(t.id) then
    new.body := public.mask_contact(new.body);
    new.attachment_name := public.mask_contact(new.attachment_name);
  end if;
  update public.threads set last_message_at = now() where id = t.id;
  return new;
end $$;

-- in-app notification for the other side (feeds Messages → WhatsApp stub in send-notifications)
create or replace function public.messages_after_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare t public.threads; other uuid;
begin
  select * into t from public.threads where id = new.thread_id;
  other := case when t.participant_a = new.sender_id then t.participant_b else t.participant_a end;
  perform public.notify(other, 'NEW_MESSAGE', jsonb_build_object('thread_id', t.id, 'listing_id', t.listing_id));
  return null;
end $$;
drop trigger if exists messages_notify on public.messages;
create trigger messages_notify after insert on public.messages for each row execute function public.messages_after_insert();

-- read receipts arrive via Realtime UPDATE on messages
alter table public.messages replica identity full;

-- ---------- threads feed: + who blocked whom ----------
drop function if exists public.my_threads();
create function public.my_threads()
returns table (thread_id uuid, listing_id uuid, listing_title text, listing_status public.listing_status,
               cover_path text, counterpart_id uuid, counterpart_first_name text, counterpart_last_initial text,
               counterpart_avatar text, counterpart_role text, last_message text, last_message_at timestamptz,
               unread_count int, blocked boolean, blocked_by_me boolean, unlocked boolean)
language sql stable security definer set search_path = public as $$
  select t.id, li.id, li.title, li.status,
         (select m.storage_path from public.listing_media m where m.listing_id = li.id and m.media_type = 'PHOTO'
           order by m.scope, m.sort_order limit 1),
         o.id,
         case when mk.masked then 'Tenant' else o.first_name end,
         case when mk.masked then null else left(coalesce(o.last_name,''),1) || '.' end,
         case when mk.masked then null else o.avatar_url end,
         case when o.id = li.owner_id then 'Owner'
              when exists (select 1 from public.leads l where l.id = t.lead_id and l.broker_id = o.id) then 'Agent'
              else 'Tenant' end,
         (select coalesce(nullif(m.body, ''), '📎 ' || coalesce(m.attachment_name, 'Attachment'))
            from public.messages m where m.thread_id = t.id order by created_at desc limit 1),
         coalesce(t.last_message_at, t.created_at),
         (select count(*)::int from public.messages m where m.thread_id = t.id and m.read_at is null and m.sender_id <> auth.uid()),
         public.is_blocked_between(auth.uid(), o.id),
         exists (select 1 from public.blocks b where b.blocker_id = auth.uid() and b.blocked_id = o.id),
         public.thread_unlocked(t.id)
    from public.threads t
    join public.listings li on li.id = t.listing_id
    join public.profiles o on o.id = case when t.participant_a = auth.uid() then t.participant_b else t.participant_a end
    cross join lateral (select t.lead_id is not null
                          and exists (select 1 from public.leads l where l.id = t.lead_id and l.broker_id = auth.uid() and l.lead_type = 'TENANT_LEAD')
                          and not public.tenant_unlocked_for_broker(t.lead_id, auth.uid()) as masked) mk
   where auth.uid() in (t.participant_a, t.participant_b)
   order by coalesce(t.last_message_at, t.created_at) desc $$;

-- ---------- block: also pull a live offer away from the blocked agent ----------
create or replace function public.block_user(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v uuid := auth.uid(); a record;
begin
  if v is null then raise exception 'AUTH_REQUIRED'; end if;
  if p_user = v then raise exception 'CANNOT_BLOCK_SELF'; end if;
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'NOT_FOUND'; end if;
  insert into public.blocks(blocker_id, blocked_id) values (v, p_user) on conflict do nothing;
  -- a tenant blocking an agent who currently holds their lead: move the lead on now
  for a in select la.id, la.lead_id from public.lead_attempts la
             join public.leads l on l.id = la.lead_id and l.current_attempt_id = la.id
             join public.visit_reservations r on r.id = l.reservation_id
            where la.decision = 'PENDING' and r.tenant_id = v and la.broker_id = p_user
            for update of la loop
    update public.lead_attempts set decision = 'REJECTED', responded_at = now(), reject_reason = 'blocked by tenant' where id = a.id;
    perform public.dispatch_next_attempt(a.lead_id);
  end loop;
end $$;

-- ---------- reports: richer admin queue + actions ----------
create or replace function public.admin_reports(p_status public.report_status default null)
returns table (report_id uuid, reason public.report_reason, details text, status public.report_status, created_at timestamptz,
               reporter_name text, reported_user_id uuid, reported_name text, reported_roles text[], reported_suspended boolean,
               listing_id uuid, listing_title text, listing_status public.listing_status, thread_id uuid, recent_messages jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_role('admin');
  return query
  select r.id, r.reason, r.details, r.status, r.created_at,
         trim(coalesce(rp.first_name,'') || ' ' || coalesce(rp.last_name,'')),
         r.reported_user_id, nullif(trim(coalesce(up.first_name,'') || ' ' || coalesce(up.last_name,'')), ''),
         coalesce((select array_agg(ur.role::text) from public.user_roles ur where ur.user_id = r.reported_user_id), '{}'),
         up.suspended_at is not null,
         li.id, li.title, li.status, r.thread_id,
         coalesce((select jsonb_agg(x order by x.created_at) from (
            select m.body, m.created_at, (m.sender_id = r.reported_user_id) as from_reported
              from public.messages m where m.thread_id = r.thread_id order by m.created_at desc limit 6) x), '[]'::jsonb)
    from public.reports r
    join public.profiles rp on rp.id = r.reporter_id
    left join public.profiles up on up.id = r.reported_user_id
    left join public.listings li on li.id = r.listing_id
   where p_status is null or r.status = p_status
   order by (r.status = 'OPEN') desc, r.created_at desc limit 300;
end $$;

create or replace function public.admin_set_listing_inactive(p_listing uuid, p_report uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('admin');
begin
  update public.listings set status = 'INACTIVE' where id = p_listing and status in ('PUBLISHED','RENTED');
  if not found then raise exception 'NOT_FOUND'; end if;
  perform public.close_listing_pipeline(p_listing);
  perform public.notify((select owner_id from public.listings where id = p_listing), 'LISTING_DEACTIVATED',
    jsonb_build_object('listing_id', p_listing));
  if p_report is not null then update public.reports set status = 'ACTIONED', reviewed_by = v where id = p_report; end if;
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
  end if;
  if p_report is not null then update public.reports set status = 'ACTIONED', reviewed_by = v where id = p_report; end if;
end $$;

-- ---------- delete account: never blocked by the cancel-until-unlock rule ----------
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public as $$
declare v uuid := auth.uid(); r record;
begin
  if v is null then raise exception 'AUTH_REQUIRED'; end if;
  for r in select id from public.visit_reservations where tenant_id = v
            and status not in ('UNLOCKED','HANDED_OFF_OFFLINE','CANCELLED') loop
    begin
      perform public.cancel_reservation(r.id);
    exception when others then
      -- inside the unlock window: close it out directly
      update public.visit_reservations set status = 'CANCELLED' where id = r.id;
      update public.calendar_events set status = 'CANCELLED' where reservation_id = r.id and status in ('DRAFT','SCHEDULED','UNLOCKED');
      update public.lead_attempts set decision = 'EXPIRED' where decision = 'PENDING'
         and lead_id in (select id from public.leads where reservation_id = r.id);
      update public.leads set status = 'CANCELLED', current_attempt_id = null where reservation_id = r.id and status in ('DISPATCHING','UNASSIGNED');
    end;
  end loop;
  for r in select id from public.listings where owner_id = v and status = 'PUBLISHED' loop
    update public.listings set status = 'INACTIVE' where id = r.id;
    perform public.close_listing_pipeline(r.id);
  end loop;
  for r in update public.lead_attempts set decision = 'REJECTED', responded_at = now(), reject_reason = 'account deleted'
            where broker_id = v and decision = 'PENDING' returning lead_id loop
    perform public.dispatch_next_attempt(r.lead_id);
  end loop;
  update public.creator_profiles set availability_status = 'UNAVAILABLE' where user_id = v;
  update public.profiles set is_deleted = true, first_name = 'Deleted', last_name = 'user',
         phone = null, email = null, avatar_url = null, date_of_birth = null where id = v;
end $$;

-- ---------- notifications fan-out: email + WhatsApp (stub) per notification_prefs ----------
drop function if exists public.claim_notifications_for_email(int);
create function public.claim_notifications_for_email(p_limit int default 100)
returns table (id uuid, type text, payload jsonb, email text, phone text,
               updates_email boolean, messages_whatsapp boolean, updates_whatsapp boolean)
language sql security definer set search_path = public as $$
  with c as (
    update public.notifications n set emailed_at = now()
     where n.id in (select id from public.notifications where emailed_at is null
                     and created_at > now() - interval '1 day' order by created_at limit p_limit
                     for update skip locked)
    returning n.id, n.type, n.payload, n.user_id)
  select c.id, c.type, c.payload, p.email, p.phone, coalesce(np.updates_email, false),
         coalesce(np.messages_whatsapp, true), coalesce(np.updates_whatsapp, false)
    from c join public.profiles p on p.id = c.user_id
    left join public.notification_prefs np on np.user_id = c.user_id
   where not p.is_deleted $$;
revoke execute on function public.claim_notifications_for_email(int) from public, anon, authenticated;

-- ---------- privileges ----------
revoke execute on function public.messages_after_insert() from public, anon, authenticated;
revoke execute on function public.mask_contact(text) from public;
grant execute on function public.mask_contact(text) to anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array[
    'public.get_counterpart_contact(uuid)', 'public.my_threads()', 'public.block_user(uuid)',
    'public.admin_reports(public.report_status)', 'public.admin_set_listing_inactive(uuid,uuid)',
    'public.admin_suspend_user(uuid,boolean,uuid)', 'public.delete_my_account()'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
