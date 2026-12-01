-- =============================================================================
-- Dwello · 1200 Phase 3: owner intake → creator field app → publish, admin ops
-- BR-001 owners never write listing content · BR-003 sequential creator dispatch
-- BR-004 five deliverables computed from real data · BR-005 publish immediately
-- BR-007 With-Broker publish → HOUSE_OWNER_LEAD (creator_submit, unchanged)
-- =============================================================================

alter table public.creator_assignments
  add column if not exists reject_reason text check (reject_reason is null or length(reject_reason) <= 500),
  -- Verification task (BR-004 b): what the creator confirmed in person.
  add column if not exists verification_checks jsonb not null default '{}'::jsonb;

-- ---------- BR-003 dispatch: fewest active assignments first ---------------
-- "Active" = an open offer, or an accepted request not yet published (and not cancelled).
-- Ties → least recently assigned. Never the owner themself, never someone already tried.
create or replace function public.creator_active_load(p_creator uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from public.creator_assignments a
    join public.owner_requests r on r.id = a.request_id
   where a.creator_id = p_creator and r.status not in ('CANCELLED','PUBLISHED')
     and (a.decision = 'PENDING' and r.current_assignment_id = a.id
          or a.decision = 'ACCEPTED' and a.submitted_at is null) $$;

create or replace function public.dispatch_creator(p_request uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  r public.owner_requests;
  v_creator uuid;
  v_id uuid;
  v_window int := (public.cfg()).creator_response_window_minutes;
begin
  select * into r from public.owner_requests where id = p_request for update;
  if r.status not in ('SUBMITTED','DISPATCHING','UNASSIGNED') then return null; end if;

  select cp.user_id into v_creator
    from public.creator_profiles cp
    join public.user_roles ur on ur.user_id = cp.user_id and ur.role = 'creator'
    join public.profiles p on p.id = cp.user_id and not p.is_deleted
   where cp.availability_status = 'AVAILABLE'
     and lower(r.locality) = any (select lower(x) from unnest(cp.localities) x)
     and cp.user_id <> r.owner_id
     and not exists (select 1 from public.creator_assignments a
                      where a.request_id = r.id and a.creator_id = cp.user_id)
   order by public.creator_active_load(cp.user_id) asc, cp.last_assigned_at asc nulls first, cp.user_id
   limit 1;

  if v_creator is null then
    update public.owner_requests set status = 'UNASSIGNED', current_assignment_id = null where id = r.id;
    perform public.notify_admins('REQUEST_UNASSIGNED', jsonb_build_object('request_id', r.id, 'locality', r.locality));
    return null;
  end if;

  insert into public.creator_assignments(request_id, creator_id, deadline)
  values (r.id, v_creator, now() + make_interval(mins => v_window))
  returning id into v_id;
  update public.owner_requests set status = 'DISPATCHING', current_assignment_id = v_id where id = r.id;
  update public.creator_profiles set last_assigned_at = now() where user_id = v_creator;
  perform public.notify(v_creator, 'REQUEST_OFFERED',
    jsonb_build_object('request_id', r.id, 'assignment_id', v_id, 'locality', r.locality));
  return v_id;
end $$;

-- ---------- creator: accept / reject (optional reason) ----------------------
drop function if exists public.creator_respond(uuid, boolean);
create function public.creator_respond(p_assignment uuid, p_accept boolean, p_reason text default null)
returns public.creator_assignments language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('creator'); a public.creator_assignments; r public.owner_requests;
begin
  select * into a from public.creator_assignments where id = p_assignment for update;
  if a.id is null or a.creator_id <> v then raise exception 'NOT_FOUND'; end if;
  select * into r from public.owner_requests where id = a.request_id for update;
  if a.decision <> 'PENDING' or r.current_assignment_id is distinct from a.id then
    raise exception 'NOT_PENDING'; end if;
  if now() >= a.deadline then raise exception 'OFFER_EXPIRED'; end if;

  if p_accept then
    update public.creator_assignments set decision = 'ACCEPTED', responded_at = now() where id = a.id returning * into a;
    update public.owner_requests set status = 'CREATOR_ASSIGNED' where id = r.id;
    perform public.notify(r.owner_id, 'CREATOR_ASSIGNED', jsonb_build_object('request_id', r.id,
      'onsite_at', r.preferred_onsite_datetime));
  else
    update public.creator_assignments
       set decision = 'REJECTED', responded_at = now(), reject_reason = nullif(left(trim(p_reason), 500), '')
     where id = a.id returning * into a;
    perform public.dispatch_creator(r.id);   -- BR-003: next creator, or UNASSIGNED
  end if;
  return a;
end $$;

-- ---------- creator: availability, localities served, weekly slots ----------
drop function if exists public.creator_set_availability(public.availability_status, jsonb);
create function public.creator_set_availability(p_status public.availability_status,
                                                p_weekly_slots jsonb default null,
                                                p_localities text[] default null)
returns public.creator_profiles language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('creator'); r public.creator_profiles; k text; s text;
begin
  if p_weekly_slots is not null then
    if jsonb_typeof(p_weekly_slots) <> 'object' then raise exception 'INVALID_SLOTS'; end if;
    for k in select jsonb_object_keys(p_weekly_slots) loop
      if k not in ('mon','tue','wed','thu','fri','sat','sun') or jsonb_typeof(p_weekly_slots->k) <> 'array' then
        raise exception 'INVALID_SLOTS:%', k; end if;
      for s in select jsonb_array_elements_text(p_weekly_slots->k) loop
        if s !~ '^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$' or split_part(s,'-',1) >= split_part(s,'-',2) then
          raise exception 'INVALID_SLOTS:%', s; end if;
      end loop;
    end loop;
  end if;
  if p_localities is not null and coalesce(array_length(p_localities, 1), 0) = 0 then
    raise exception 'LOCALITIES_REQUIRED'; end if;
  update public.creator_profiles set availability_status = p_status,
         weekly_slots = coalesce(p_weekly_slots, weekly_slots),
         localities = coalesce((select array_agg(distinct trim(x)) from unnest(p_localities) x where trim(x) <> ''), localities)
   where user_id = v returning * into r;
  return r;
end $$;

-- ---------- BR-004 (b) verification: three in-person checks + notes ----------
drop function if exists public.creator_mark_verified(uuid, text);
create function public.creator_mark_verified(p_assignment uuid, p_notes text, p_checks jsonb default null)
returns public.creator_assignments language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('creator'); a public.creator_assignments;
begin
  select * into a from public.creator_assignments where id = p_assignment for update;
  if a.id is null or a.creator_id <> v or a.decision <> 'ACCEPTED' or a.submitted_at is not null then
    raise exception 'NOT_ALLOWED'; end if;
  if coalesce((p_checks->>'owner_identity')::boolean, false) is not true
     or coalesce((p_checks->>'address_matches')::boolean, false) is not true
     or coalesce((p_checks->>'terms_confirmed')::boolean, false) is not true then
    raise exception 'VERIFICATION_CHECKS_REQUIRED'; end if;
  if coalesce(trim(p_notes),'') = '' then raise exception 'NOTES_REQUIRED'; end if;
  update public.creator_assignments
     set verification_notes = trim(p_notes),
         verification_checks = jsonb_build_object('owner_identity', true, 'address_matches', true, 'terms_confirmed', true,
                                                  'checked_at', now()),
         checklist = checklist || jsonb_build_object('verification_done', true)
   where id = a.id returning * into a;
  -- "Verified on-site" on the listing (conflict #4) comes from this step.
  update public.listings set verification_flag = true where request_id = a.request_id and status = 'DRAFT';
  return a;
end $$;

-- ---------- BR-004 checklist from real data (Phase 3 thresholds) ------------
-- (a) listing: every S11 field the tenant sees + exactly-filled 3 highlights + exact address & pin;
--     shared flats need ≥1 room, each with a rent.
-- (c) property: ≥5 PROPERTY photos (videos optional).  (d) area: ≥2 AREA photos/videos.
create or replace function public.refresh_creator_checklist(p_assignment uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.creator_assignments; l public.listings; v_listing boolean; v_prop boolean; v_area boolean; v_rooms boolean := true;
begin
  select * into a from public.creator_assignments where id = p_assignment;
  select * into l from public.listings where request_id = a.request_id;
  v_listing := l.id is not null
    and coalesce(trim(l.title),'') <> '' and coalesce(trim(l.display_type),'') <> ''
    and l.area_sqft is not null and l.furnishing is not null
    and coalesce(trim(l.facing),'') <> '' and coalesce(trim(l.parking),'') <> ''
    and l.floor is not null and l.total_floors is not null
    and l.security_deposit is not null and l.maintenance_one_time is not null
    and (l.broker_preference = 'WITHOUT_BROKER' or l.broker_fee_one_time is not null)
    and coalesce(trim(l.address),'') <> '' and l.lat is not null and l.lng is not null
    and (select count(*) from jsonb_array_elements(l.highlights) h
          where coalesce(trim(h->>'title'),'') <> '') >= 3
    and (l.property_type = 'SHARED' or (l.rent_monthly is not null and l.bhk is not null));
  if l.property_type = 'SHARED' then
    v_rooms := exists (select 1 from public.rooms where listing_id = l.id)
           and not exists (select 1 from public.rooms where listing_id = l.id and (rent_monthly is null or rent_monthly <= 0));
  end if;
  v_listing := coalesce(v_listing and v_rooms, false);
  v_prop := (select count(*) from public.listing_media
              where listing_id = l.id and scope = 'PROPERTY' and media_type = 'PHOTO') >= 5;
  v_area := (select count(*) from public.listing_media where listing_id = l.id and scope = 'AREA') >= 2;
  update public.creator_assignments
     set checklist = checklist || jsonb_build_object('listing_created', v_listing,
           'property_media_done', coalesce(v_prop,false), 'area_media_done', coalesce(v_area,false))
   where id = a.id;
  return (select checklist from public.creator_assignments where id = a.id);
end $$;

-- Exact address belongs to the creator's on-site listing step (owner's intake address is the default).
create or replace function public.creator_set_address(p_assignment uuid, p_address text, p_lat double precision, p_lng double precision)
returns public.listings language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('creator'); a public.creator_assignments; l public.listings;
begin
  select * into a from public.creator_assignments where id = p_assignment;
  if a.id is null or a.creator_id <> v or a.decision <> 'ACCEPTED' or a.submitted_at is not null then
    raise exception 'NOT_ALLOWED'; end if;
  if coalesce(trim(p_address),'') = '' then raise exception 'ADDRESS_REQUIRED'; end if;
  if p_lat is null or p_lng is null or p_lat not between 6 and 38 or p_lng not between 68 and 98 then
    raise exception 'PIN_OUTSIDE_INDIA'; end if;
  update public.listings set address = trim(p_address), lat = p_lat, lng = p_lng
   where request_id = a.request_id and status = 'DRAFT' returning * into l;
  if l.id is null then raise exception 'NOT_DRAFT'; end if;
  perform public.refresh_creator_checklist(a.id);
  return l;
end $$;

-- Media order (drag to reorder) + tags, atomically. Only the draft's creator.
create or replace function public.creator_reorder_media(p_listing uuid, p_ids uuid[])
returns void language plpgsql security definer set search_path = public as $$
declare i int;
begin
  perform public.require_role('creator');
  if not public.is_draft_creator(p_listing) then raise exception 'NOT_ALLOWED'; end if;
  if exists (select 1 from unnest(p_ids) x where x not in (select id from public.listing_media where listing_id = p_listing)) then
    raise exception 'NOT_FOUND'; end if;
  for i in 1 .. coalesce(array_length(p_ids, 1), 0) loop
    update public.listing_media set sort_order = i where id = p_ids[i] and listing_id = p_listing;
  end loop;
end $$;

create or replace function public.creator_tag_media(p_media uuid, p_section text, p_room uuid default null)
returns public.listing_media language plpgsql security definer set search_path = public as $$
declare m public.listing_media;
begin
  perform public.require_role('creator');
  select * into m from public.listing_media where id = p_media;
  if m.id is null or not public.is_draft_creator(m.listing_id) then raise exception 'NOT_ALLOWED'; end if;
  if p_room is not null and not exists (select 1 from public.rooms where id = p_room and listing_id = m.listing_id) then
    raise exception 'NOT_FOUND'; end if;
  update public.listing_media
     set section = case when m.scope = 'AREA' then 'Area' else coalesce(nullif(trim(p_section),''), section) end,
         room_id = case when m.scope = 'AREA' then null else p_room end
   where id = m.id returning * into m;
  return m;
end $$;

-- ---------- owner: "My properties" (requests + creator + live listing) ------
create or replace function public.my_owner_requests()
returns table (request_id uuid, status public.owner_request_status, address_line text, locality text, city text, pincode text,
               property_type public.property_type, bhk int, available_from date, preferred_onsite_datetime timestamptz,
               broker_preference public.broker_preference, fee_amount int, created_at timestamptz,
               creator_first_name text, creator_last_initial text, assignment_decision public.decision,
               payment_collected_at timestamptz, payment_mode public.payment_mode,
               listing_id uuid, listing_title text, listing_status public.listing_status, published_at timestamptz,
               cover_path text, agent_first_name text, agent_last_initial text)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_role('owner');
  return query
  select r.id, r.status, r.address_line, r.locality, r.city, r.pincode, r.property_type, r.bhk, r.available_from,
         r.preferred_onsite_datetime, r.broker_preference, r.fee_amount, r.created_at,
         -- the creator's name only once they've accepted (an open offer is not "assigned")
         case when a.decision = 'ACCEPTED' then cp.first_name end,
         case when a.decision = 'ACCEPTED' and coalesce(cp.last_name,'') <> '' then left(cp.last_name, 1) || '.' end,
         a.decision, a.payment_collected_at, a.payment_mode,
         l.id, l.title, l.status, l.published_at,
         (select m.storage_path from public.listing_media m where m.listing_id = l.id and m.media_type = 'PHOTO'
           and m.scope = 'PROPERTY' order by m.sort_order limit 1),
         bp.first_name, case when coalesce(bp.last_name,'') <> '' then left(bp.last_name, 1) || '.' end
    from public.owner_requests r
    left join lateral (select * from public.creator_assignments x where x.request_id = r.id
                        order by (x.decision = 'ACCEPTED') desc, x.dispatched_at desc limit 1) a on true
    left join public.profiles cp on cp.id = a.creator_id
    left join public.listings l on l.request_id = r.id
    left join public.profiles bp on bp.id = l.assigned_broker_id
   where r.owner_id = auth.uid()
   order by r.created_at desc;
end $$;

-- ---------- admin: creators -------------------------------------------------
create or replace function public.admin_search_users(p_query text)
returns table (user_id uuid, first_name text, last_name text, email text, phone text, roles text[])
language plpgsql stable security definer set search_path = public as $$
declare q text := '%' || lower(trim(coalesce(p_query,''))) || '%';
begin
  perform public.require_role('admin');
  if length(trim(coalesce(p_query,''))) < 2 then return; end if;
  return query
  select p.id, p.first_name, p.last_name, p.email, p.phone,
         coalesce((select array_agg(ur.role::text order by ur.role) from public.user_roles ur where ur.user_id = p.id), '{}')
    from public.profiles p
   where not p.is_deleted
     and (lower(coalesce(p.email,'')) like q or lower(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')) like q
          or coalesce(p.phone,'') like q)
   order by p.first_name limit 20;
end $$;

create or replace function public.admin_set_creator_localities(p_creator uuid, p_localities text[])
returns public.creator_profiles language plpgsql security definer set search_path = public as $$
declare r public.creator_profiles;
begin
  perform public.require_role('admin');
  if not public.has_role('creator', p_creator) then raise exception 'NOT_A_CREATOR'; end if;
  insert into public.creator_profiles(user_id) values (p_creator) on conflict do nothing;
  update public.creator_profiles
     set localities = coalesce((select array_agg(distinct trim(x)) from unnest(p_localities) x where trim(x) <> ''), '{}')
   where user_id = p_creator returning * into r;
  return r;
end $$;

create or replace function public.admin_creators()
returns table (user_id uuid, first_name text, last_name text, email text, localities text[],
               availability_status public.availability_status, weekly_slots jsonb, active_load int,
               published_count int, last_assigned_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_role('admin');
  return query
  select cp.user_id, p.first_name, p.last_name, p.email, cp.localities, cp.availability_status, cp.weekly_slots,
         public.creator_active_load(cp.user_id),
         (select count(*)::int from public.creator_assignments a where a.creator_id = cp.user_id and a.submitted_at is not null),
         cp.last_assigned_at
    from public.creator_profiles cp
    join public.user_roles ur on ur.user_id = cp.user_id and ur.role = 'creator'
    join public.profiles p on p.id = cp.user_id and not p.is_deleted
   order by p.first_name;
end $$;

-- ---------- admin: all requests (filters server-side) -----------------------
create or replace function public.admin_requests(p_status public.owner_request_status default null,
                                                 p_city text default null, p_search text default null)
returns table (request_id uuid, status public.owner_request_status, created_at timestamptz, address_line text,
               locality text, city text, property_type public.property_type, bhk int,
               broker_preference public.broker_preference, preferred_onsite_datetime timestamptz,
               owner_name text, creator_name text, creator_decision public.decision, offer_deadline timestamptz,
               attempts int, listing_id uuid, listing_title text, listing_status public.listing_status)
language plpgsql stable security definer set search_path = public as $$
declare q text := '%' || lower(trim(coalesce(p_search,''))) || '%';
begin
  perform public.require_role('admin');
  return query
  select r.id, r.status, r.created_at, r.address_line, r.locality, r.city, r.property_type, r.bhk,
         r.broker_preference, r.preferred_onsite_datetime,
         trim(coalesce(op.first_name,'') || ' ' || coalesce(op.last_name,'')),
         nullif(trim(coalesce(cp.first_name,'') || ' ' || coalesce(cp.last_name,'')), ''),
         a.decision, case when a.decision = 'PENDING' then a.deadline end,
         (select count(*)::int from public.creator_assignments x where x.request_id = r.id),
         l.id, l.title, l.status
    from public.owner_requests r
    join public.profiles op on op.id = r.owner_id
    left join lateral (select * from public.creator_assignments x where x.request_id = r.id
                        order by (x.id = r.current_assignment_id) desc, (x.decision = 'ACCEPTED') desc, x.dispatched_at desc limit 1) a on true
    left join public.profiles cp on cp.id = a.creator_id
    left join public.listings l on l.request_id = r.id
   where (p_status is null or r.status = p_status)
     and (p_city is null or lower(r.city) = lower(p_city))
     and (p_search is null or trim(p_search) = '' or lower(r.address_line || ' ' || r.locality || ' ' || coalesce(l.title,'')
          || ' ' || coalesce(op.first_name,'') || ' ' || coalesce(op.last_name,'')) like q)
   order by r.created_at desc
   limit 500;
end $$;

-- ---------- privileges ------------------------------------------------------
-- Internal helper: not callable through PostgREST.
revoke execute on function public.creator_active_load(uuid) from public, anon, authenticated;
revoke execute on function public.dispatch_creator(uuid) from public, anon, authenticated;
revoke execute on function public.refresh_creator_checklist(uuid) from public, anon, authenticated;
-- Signed-in RPCs (each checks its own role inside).
do $$
declare f text;
begin
  foreach f in array array[
    'public.creator_respond(uuid,boolean,text)', 'public.creator_set_availability(public.availability_status,jsonb,text[])',
    'public.creator_mark_verified(uuid,text,jsonb)', 'public.creator_set_address(uuid,text,double precision,double precision)',
    'public.creator_reorder_media(uuid,uuid[])', 'public.creator_tag_media(uuid,text,uuid)', 'public.my_owner_requests()',
    'public.admin_search_users(text)', 'public.admin_set_creator_localities(uuid,text[])', 'public.admin_creators()',
    'public.admin_requests(public.owner_request_status,text,text)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
