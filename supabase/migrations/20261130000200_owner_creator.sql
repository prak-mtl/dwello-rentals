-- =============================================================================
-- Dwello · 0200 owner intake + creator dispatch
-- BR-001 minimal owner intake · BR-002 ₹1,500 on-site fee · BR-003 creator
-- availability & sequential reassignment
-- =============================================================================

create table public.owner_requests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  address_line text not null,
  locality text not null,
  city text not null,
  pincode text not null check (pincode ~ '^[1-9][0-9]{5}$'),
  lat double precision,
  lng double precision,
  property_type public.property_type not null,
  bhk int check (bhk between 1 and 10),
  available_from date not null,
  preferred_onsite_datetime timestamptz not null,
  broker_preference public.broker_preference not null,
  fee_amount int not null default 1500 check (fee_amount = 1500),      -- BR-002
  collection_mode text not null default 'ON_SITE_CREATOR' check (collection_mode = 'ON_SITE_CREATOR'),
  status public.owner_request_status not null default 'SUBMITTED',
  current_assignment_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index owner_requests_owner_idx on public.owner_requests(owner_id);
create index owner_requests_status_idx on public.owner_requests(status);
create trigger owner_requests_touch before update on public.owner_requests
  for each row execute function public.touch_updated_at();

create table public.creator_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  localities text[] not null default '{}',
  availability_status public.availability_status not null default 'AVAILABLE',
  weekly_slots jsonb not null default '{}'::jsonb,
  last_assigned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger creator_profiles_touch before update on public.creator_profiles
  for each row execute function public.touch_updated_at();

create table public.creator_assignments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.owner_requests(id) on delete cascade,
  creator_id uuid not null references auth.users(id),
  dispatched_at timestamptz not null default now(),
  deadline timestamptz not null,
  decision public.decision not null default 'PENDING',
  responded_at timestamptz,
  -- BR-004: all five must be true before submission (validated against real data in creator_submit)
  checklist jsonb not null default jsonb_build_object(
    'listing_created', false, 'verification_done', false, 'property_media_done', false,
    'area_media_done', false, 'payment_collected', false),
  payment_mode public.payment_mode,
  payment_reference text,
  payment_collected_at timestamptz,
  payment_amount int check (payment_amount is null or payment_amount = 1500),
  platform_share_amount int,               -- BR-002: reserved for future splits, not enforced
  verification_notes text,
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (request_id, creator_id),
  constraint upi_ref_only_for_upi check (payment_reference is null or payment_mode = 'UPI')
);
create index creator_assignments_pending_idx on public.creator_assignments(deadline) where decision = 'PENDING';
create index creator_assignments_creator_idx on public.creator_assignments(creator_id);
create trigger creator_assignments_touch before update on public.creator_assignments
  for each row execute function public.touch_updated_at();
alter table public.owner_requests add constraint owner_requests_current_assignment_fk
  foreign key (current_assignment_id) references public.creator_assignments(id) on delete set null;

-- ---------- dispatch (internal) --------------------------------------------
-- BR-003: offer to one available creator in the locality at a time.
-- Rotation: least-recently-assigned first. No one left → UNASSIGNED + admin queue.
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
   order by cp.last_assigned_at asc nulls first, cp.user_id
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

-- ---------- owner RPCs ------------------------------------------------------
-- BR-001: the only thing an owner ever submits is this minimal intake.
create or replace function public.submit_owner_request(
  p_address_line text, p_locality text, p_city text, p_pincode text,
  p_property_type public.property_type, p_bhk int, p_available_from date,
  p_preferred_onsite_datetime timestamptz, p_broker_preference public.broker_preference,
  p_lat double precision default null, p_lng double precision default null)
returns public.owner_requests language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('owner'); r public.owner_requests;
begin
  if p_preferred_onsite_datetime < now() + interval '2 hours' then
    raise exception 'ONSITE_TOO_SOON'; end if;
  if p_available_from < current_date then raise exception 'AVAILABLE_FROM_IN_PAST'; end if;
  if p_property_type <> 'SHARED' and p_bhk is null then raise exception 'BHK_REQUIRED'; end if;
  insert into public.owner_requests(owner_id, address_line, locality, city, pincode, lat, lng,
      property_type, bhk, available_from, preferred_onsite_datetime, broker_preference,
      fee_amount)
  values (v, trim(p_address_line), trim(p_locality), trim(p_city), trim(p_pincode), p_lat, p_lng,
      p_property_type, p_bhk, p_available_from, p_preferred_onsite_datetime, p_broker_preference,
      (public.cfg()).onsite_fee_amount)
  returning * into r;
  perform public.dispatch_creator(r.id);
  select * into r from public.owner_requests where id = r.id;
  return r;
end $$;

create or replace function public.cancel_owner_request(p_request uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('owner'); r public.owner_requests;
begin
  select * into r from public.owner_requests where id = p_request for update;
  if r.id is null or r.owner_id <> v then raise exception 'NOT_FOUND'; end if;
  if r.status not in ('SUBMITTED','DISPATCHING','CREATOR_ASSIGNED','UNASSIGNED') then
    raise exception 'INVALID_STATE:%', r.status; end if;
  update public.creator_assignments set decision = 'EXPIRED', responded_at = now()
   where request_id = r.id and decision = 'PENDING';
  update public.owner_requests set status = 'CANCELLED' where id = r.id;
end $$;

-- ---------- creator RPCs ----------------------------------------------------
create or replace function public.creator_set_availability(p_status public.availability_status, p_weekly_slots jsonb default null)
returns public.creator_profiles language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('creator'); r public.creator_profiles;
begin
  update public.creator_profiles set availability_status = p_status,
         weekly_slots = coalesce(p_weekly_slots, weekly_slots)
   where user_id = v returning * into r;
  return r;
end $$;

create or replace function public.creator_respond(p_assignment uuid, p_accept boolean)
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
    update public.creator_assignments set decision = 'REJECTED', responded_at = now() where id = a.id returning * into a;
    perform public.dispatch_creator(r.id);
  end if;
  return a;
end $$;

-- Verification (task 2 of 5)
create or replace function public.creator_mark_verified(p_assignment uuid, p_notes text)
returns public.creator_assignments language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('creator'); a public.creator_assignments;
begin
  select * into a from public.creator_assignments where id = p_assignment for update;
  if a.id is null or a.creator_id <> v or a.decision <> 'ACCEPTED' or a.submitted_at is not null then
    raise exception 'NOT_ALLOWED'; end if;
  if coalesce(trim(p_notes),'') = '' then raise exception 'NOTES_REQUIRED'; end if;
  update public.creator_assignments
     set verification_notes = trim(p_notes),
         checklist = checklist || jsonb_build_object('verification_done', true)
   where id = a.id returning * into a;
  return a;
end $$;

-- ₹1,500 collection (task 5 of 5). BR-002: recorded only, no gateway.
create or replace function public.record_onsite_payment(p_assignment uuid, p_mode public.payment_mode, p_reference text default null)
returns public.creator_assignments language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('creator'); a public.creator_assignments;
begin
  select * into a from public.creator_assignments where id = p_assignment for update;
  if a.id is null or a.creator_id <> v or a.decision <> 'ACCEPTED' or a.submitted_at is not null then
    raise exception 'NOT_ALLOWED'; end if;
  if a.payment_collected_at is not null then return a; end if;  -- idempotent
  update public.creator_assignments
     set payment_mode = p_mode,
         payment_reference = case when p_mode = 'UPI' then nullif(trim(p_reference),'') end,
         payment_amount = (public.cfg()).onsite_fee_amount,
         payment_collected_at = now(),
         checklist = checklist || jsonb_build_object('payment_collected', true)
   where id = a.id returning * into a;
  return a;
end $$;

create or replace function public.admin_assign_creator(p_request uuid, p_creator uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare r public.owner_requests; v_id uuid;
begin
  perform public.require_role('admin');
  if not public.has_role('creator', p_creator) then raise exception 'NOT_A_CREATOR'; end if;
  select * into r from public.owner_requests where id = p_request for update;
  if r.status <> 'UNASSIGNED' then raise exception 'INVALID_STATE:%', r.status; end if;
  -- an earlier attempt by this creator is replaced by a fresh offer
  delete from public.creator_assignments where request_id = r.id and creator_id = p_creator and decision <> 'ACCEPTED';
  insert into public.creator_assignments(request_id, creator_id, deadline)
  values (r.id, p_creator, now() + make_interval(mins => (public.cfg()).creator_response_window_minutes))
  returning id into v_id;
  update public.owner_requests set status = 'DISPATCHING', current_assignment_id = v_id where id = r.id;
  perform public.notify(p_creator, 'REQUEST_OFFERED', jsonb_build_object('request_id', r.id, 'assignment_id', v_id));
  return v_id;
end $$;

-- pg_cron: idempotent, status-guarded, SKIP LOCKED so overlapping runs never double-advance.
create or replace function public.expire_creator_assignments()
returns int language plpgsql security definer set search_path = public as $$
declare a record; n int := 0;
begin
  for a in
    select ca.id, ca.request_id from public.creator_assignments ca
     where ca.decision = 'PENDING' and ca.deadline <= now()
     for update skip locked
  loop
    update public.creator_assignments set decision = 'EXPIRED', responded_at = now()
     where id = a.id and decision = 'PENDING';
    if found then
      n := n + 1;
      if exists (select 1 from public.owner_requests where id = a.request_id
                  and current_assignment_id = a.id and status = 'DISPATCHING') then
        perform public.dispatch_creator(a.request_id);
      end if;
    end if;
  end loop;
  return n;
end $$;

-- ---------- RLS -------------------------------------------------------------
alter table public.owner_requests enable row level security;
alter table public.creator_profiles enable row level security;
alter table public.creator_assignments enable row level security;

-- helpers avoid recursive RLS between owner_requests <-> creator_assignments
create or replace function public.is_request_owner(p_request uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.owner_requests where id = p_request and owner_id = auth.uid()) $$;
create or replace function public.is_request_creator(p_request uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.creator_assignments where request_id = p_request and creator_id = auth.uid()) $$;

create policy owner_requests_read on public.owner_requests for select using (
  owner_id = auth.uid() or public.is_admin() or public.is_request_creator(owner_requests.id));
revoke insert, update, delete on public.owner_requests from anon, authenticated;

create policy creator_profiles_read on public.creator_profiles for select using (user_id = auth.uid() or public.is_admin());
revoke insert, update, delete on public.creator_profiles from anon, authenticated;

create policy creator_assignments_read on public.creator_assignments for select using (
  creator_id = auth.uid() or public.is_admin() or public.is_request_owner(creator_assignments.request_id));
revoke insert, update, delete on public.creator_assignments from anon, authenticated;
