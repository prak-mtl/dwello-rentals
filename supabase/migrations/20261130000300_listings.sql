-- =============================================================================
-- Dwello · 0300 listings, rooms, media, favourites + creator listing RPCs
-- BR-001 owners never edit content · BR-004 five deliverables · BR-005 publish
-- immediately on creator submission (no Dwello review gate)
-- =============================================================================

create table public.listings (
  id uuid primary key default gen_random_uuid(),
  request_id uuid unique references public.owner_requests(id) on delete set null,
  creator_id uuid references auth.users(id),
  owner_id uuid not null references auth.users(id),
  assigned_broker_id uuid references auth.users(id),
  title text not null default '',
  display_type text not null default '',
  property_type public.property_type not null,
  bhk int,
  area_sqft int check (area_sqft is null or area_sqft > 0),
  furnishing public.furnishing,
  facing text,
  parking text,
  floor int,
  total_floors int,
  outdoor_spaces text,
  building_amenities text[] not null default '{}',
  in_unit_amenities text[] not null default '{}',
  -- "In a glance": creator-written highlights only. BR-009: never reviews/ratings.
  highlights jsonb not null default '[]'::jsonb,
  description text,
  tags text[] not null default '{}',              -- FAMILY, PARKING, NEAR_METRO (filter chips)
  rent_monthly int check (rent_monthly is null or rent_monthly > 0),
  security_deposit int check (security_deposit is null or security_deposit >= 0),
  maintenance_one_time int check (maintenance_one_time is null or maintenance_one_time >= 0),
  broker_fee_one_time int check (broker_fee_one_time is null or broker_fee_one_time >= 0),
  -- Conflict #7: display-only listing fact; never a payment, never mixed with wallet_tokens.
  booking_token_amount int check (booking_token_amount is null or booking_token_amount >= 0),
  available_from date,
  address text,
  locality text not null,
  city text not null,
  lat double precision,
  lng double precision,
  broker_preference public.broker_preference not null,
  verification_flag boolean not null default false,
  status public.listing_status not null default 'DRAFT',
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index listings_search_idx on public.listings(status, city, locality);
create index listings_rent_idx on public.listings(rent_monthly) where status = 'PUBLISHED';
create trigger listings_touch before update on public.listings
  for each row execute function public.touch_updated_at();

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings(id) on delete cascade,
  name text not null,
  rent_monthly int not null check (rent_monthly > 0),
  security_deposit int not null default 0 check (security_deposit >= 0),
  one_time_charge int not null default 0 check (one_time_charge >= 0),
  amenities text[] not null default '{}',
  status text not null default 'AVAILABLE' check (status in ('AVAILABLE','OCCUPIED')),
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index rooms_listing_idx on public.rooms(listing_id);
create trigger rooms_touch before update on public.rooms
  for each row execute function public.touch_updated_at();

create table public.listing_media (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings(id) on delete cascade,
  room_id uuid references public.rooms(id) on delete set null,
  scope public.media_scope not null,
  media_type public.media_type not null,
  section text not null,                 -- "Bedroom", "Kitchen", "Area" …
  storage_path text not null,            -- bucket path, or absolute URL for seed data
  poster_path text,                      -- poster frame for videos (NFR-03)
  width int, height int,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index listing_media_listing_idx on public.listing_media(listing_id, scope, sort_order);

create table public.favourites (
  user_id uuid not null references auth.users(id) on delete cascade,
  listing_id uuid not null references public.listings(id) on delete cascade,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, listing_id)
);
create trigger favourites_touch before update on public.favourites
  for each row execute function public.touch_updated_at();

-- ---------- visibility helpers ---------------------------------------------
create or replace function public.can_see_listing(p_listing uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.listings l where l.id = p_listing and (
      l.status in ('PUBLISHED','RENTED')
      or l.owner_id = auth.uid() or l.creator_id = auth.uid() or l.assigned_broker_id = auth.uid()
      or public.is_admin())) $$;

create or replace function public.is_draft_creator(p_listing uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.listings l
                  where l.id = p_listing and l.status = 'DRAFT' and l.creator_id = auth.uid()) $$;

-- ---------- BR-004 checklist computed from real data -------------------------
create or replace function public.refresh_creator_checklist(p_assignment uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.creator_assignments; l public.listings; v_listing boolean; v_prop boolean; v_area boolean; v_rooms boolean := true;
begin
  select * into a from public.creator_assignments where id = p_assignment;
  select * into l from public.listings where request_id = a.request_id;
  v_listing := l.id is not null and coalesce(l.title,'') <> '' and l.rent_monthly is not null
    and l.security_deposit is not null and l.area_sqft is not null and l.furnishing is not null
    and jsonb_array_length(l.highlights) >= 1;
  if l.property_type = 'SHARED' then
    v_rooms := exists (select 1 from public.rooms where listing_id = l.id);
  end if;
  v_listing := coalesce(v_listing and v_rooms, false);
  v_prop := (select count(*) from public.listing_media
              where listing_id = l.id and scope = 'PROPERTY' and media_type = 'PHOTO') >= 3
         and exists (select 1 from public.listing_media
                      where listing_id = l.id and scope = 'PROPERTY' and media_type = 'VIDEO');
  v_area := exists (select 1 from public.listing_media where listing_id = l.id and scope = 'AREA' and media_type = 'PHOTO')
        and exists (select 1 from public.listing_media where listing_id = l.id and scope = 'AREA' and media_type = 'VIDEO');
  update public.creator_assignments
     set checklist = checklist || jsonb_build_object('listing_created', v_listing,
           'property_media_done', coalesce(v_prop,false), 'area_media_done', coalesce(v_area,false))
   where id = a.id;
  return (select checklist from public.creator_assignments where id = a.id);
end $$;

create or replace function public.assignment_for_listing(p_listing uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select a.id from public.listings l
    join public.creator_assignments a on a.request_id = l.request_id and a.creator_id = l.creator_id
   where l.id = p_listing and a.decision = 'ACCEPTED' limit 1 $$;

create or replace function public.on_media_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare v uuid := public.assignment_for_listing(coalesce(new.listing_id, old.listing_id));
begin
  if v is not null then perform public.refresh_creator_checklist(v); end if;
  return null;
end $$;
create trigger listing_media_checklist after insert or delete on public.listing_media
  for each row execute function public.on_media_change();
create trigger rooms_checklist after insert or delete on public.rooms
  for each row execute function public.on_media_change();

-- ---------- creator: listing creation (task 1 of 5) -----------------------
create or replace function public.creator_save_listing(p_assignment uuid, p jsonb)
returns public.listings language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('creator'); a public.creator_assignments; r public.owner_requests; l public.listings;
begin
  select * into a from public.creator_assignments where id = p_assignment for update;
  if a.id is null or a.creator_id <> v or a.decision <> 'ACCEPTED' or a.submitted_at is not null then
    raise exception 'NOT_ALLOWED'; end if;
  select * into r from public.owner_requests where id = a.request_id;

  insert into public.listings(request_id, creator_id, owner_id, property_type, bhk, locality, city, address,
                              lat, lng, broker_preference, available_from)
  values (r.id, v, r.owner_id, r.property_type, r.bhk, r.locality, r.city, r.address_line,
          r.lat, r.lng, r.broker_preference, r.available_from)
  on conflict (request_id) do nothing;

  update public.listings set
    title = coalesce(p->>'title', title),
    display_type = coalesce(p->>'display_type', display_type),
    bhk = coalesce((p->>'bhk')::int, bhk),
    area_sqft = coalesce((p->>'area_sqft')::int, area_sqft),
    furnishing = coalesce((p->>'furnishing')::public.furnishing, furnishing),
    facing = coalesce(p->>'facing', facing),
    parking = coalesce(p->>'parking', parking),
    floor = coalesce((p->>'floor')::int, floor),
    total_floors = coalesce((p->>'total_floors')::int, total_floors),
    outdoor_spaces = coalesce(p->>'outdoor_spaces', outdoor_spaces),
    building_amenities = coalesce((select array_agg(x) from jsonb_array_elements_text(p->'building_amenities') x), building_amenities),
    in_unit_amenities = coalesce((select array_agg(x) from jsonb_array_elements_text(p->'in_unit_amenities') x), in_unit_amenities),
    highlights = coalesce(p->'highlights', highlights),
    description = coalesce(p->>'description', description),
    tags = coalesce((select array_agg(x) from jsonb_array_elements_text(p->'tags') x), tags),
    rent_monthly = coalesce((p->>'rent_monthly')::int, rent_monthly),
    security_deposit = coalesce((p->>'security_deposit')::int, security_deposit),
    maintenance_one_time = coalesce((p->>'maintenance_one_time')::int, maintenance_one_time),
    broker_fee_one_time = coalesce((p->>'broker_fee_one_time')::int, broker_fee_one_time),
    booking_token_amount = coalesce((p->>'booking_token_amount')::int, booking_token_amount),
    lat = coalesce((p->>'lat')::double precision, lat),
    lng = coalesce((p->>'lng')::double precision, lng)
  where request_id = r.id and status = 'DRAFT'
  returning * into l;
  if l.id is null then raise exception 'NOT_DRAFT'; end if;

  -- BR-009: highlights are factual creator notes; reject review-style copy.
  if l.highlights::text ~* '(\mguests?\M|\mreviews?\M|\mratings?\M|\mrated\M|\mstars?\M|testimonial)' then
    raise exception 'HIGHLIGHTS_MUST_NOT_REFERENCE_REVIEWS'; end if;

  perform public.refresh_creator_checklist(a.id);
  return l;
end $$;

create or replace function public.creator_upsert_room(p_listing uuid, p jsonb)
returns public.rooms language plpgsql security definer set search_path = public as $$
declare r public.rooms;
begin
  perform public.require_role('creator');
  if not public.is_draft_creator(p_listing) then raise exception 'NOT_ALLOWED'; end if;
  if (select property_type from public.listings where id = p_listing) <> 'SHARED' then
    raise exception 'ROOMS_ONLY_FOR_SHARED'; end if;
  if p ? 'id' then
    update public.rooms set name = coalesce(p->>'name', name),
      rent_monthly = coalesce((p->>'rent_monthly')::int, rent_monthly),
      security_deposit = coalesce((p->>'security_deposit')::int, security_deposit),
      one_time_charge = coalesce((p->>'one_time_charge')::int, one_time_charge),
      amenities = coalesce((select array_agg(x) from jsonb_array_elements_text(p->'amenities') x), amenities)
     where id = (p->>'id')::uuid and listing_id = p_listing returning * into r;
  else
    insert into public.rooms(listing_id, name, rent_monthly, security_deposit, one_time_charge, amenities, sort_order)
    values (p_listing, p->>'name', (p->>'rent_monthly')::int, coalesce((p->>'security_deposit')::int,0),
            coalesce((p->>'one_time_charge')::int,0),
            coalesce((select array_agg(x) from jsonb_array_elements_text(p->'amenities') x), '{}'),
            (select count(*) from public.rooms where listing_id = p_listing))
    returning * into r;
  end if;
  -- card price for shared flats = cheapest room
  update public.listings set rent_monthly = (select min(rent_monthly) from public.rooms where listing_id = p_listing)
   where id = p_listing;
  return r;
end $$;

-- ---------- creator submit: BR-004 gate, BR-005 publish immediately ---------
create or replace function public.creator_submit(p_assignment uuid)
returns public.listings language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('creator'); a public.creator_assignments; c jsonb; l public.listings; k text;
begin
  select * into a from public.creator_assignments where id = p_assignment for update;
  if a.id is null or a.creator_id <> v or a.decision <> 'ACCEPTED' then raise exception 'NOT_ALLOWED'; end if;
  if a.submitted_at is not null then  -- idempotent re-submit
    select * into l from public.listings where request_id = a.request_id; return l; end if;

  c := public.refresh_creator_checklist(a.id);
  foreach k in array array['listing_created','verification_done','property_media_done','area_media_done','payment_collected'] loop
    if coalesce((c->>k)::boolean, false) is not true then raise exception 'CHECKLIST_INCOMPLETE:%', k; end if;
  end loop;

  update public.creator_assignments set submitted_at = now() where id = a.id;
  update public.owner_requests set status = 'ONSITE_DONE' where id = a.request_id;
  -- BR-005: straight to PUBLISHED. No admin approval step exists.
  update public.listings set status = 'PUBLISHED', published_at = now(), verification_flag = true
   where request_id = a.request_id and status = 'DRAFT' returning * into l;
  update public.owner_requests set status = 'PUBLISHED' where id = a.request_id;
  perform public.notify(l.owner_id, 'LISTING_PUBLISHED', jsonb_build_object('listing_id', l.id, 'title', l.title));

  -- BR-007: a With-Broker listing creates a HOUSE_OWNER_LEAD on publish.
  if l.broker_preference = 'WITH_BROKER' then
    perform public.create_lead(l.id, 'HOUSE_OWNER_LEAD', null);
  end if;
  return l;
end $$;

-- ---------- owner: status only (BR-001) -------------------------------------
create or replace function public.owner_set_listing_status(p_listing uuid, p_status public.listing_status)
returns public.listings language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('owner'); l public.listings;
begin
  select * into l from public.listings where id = p_listing for update;
  if l.id is null or l.owner_id <> v then raise exception 'NOT_FOUND'; end if;
  if l.status = 'DRAFT' then raise exception 'NOT_PUBLISHED_YET'; end if;
  if p_status not in ('PUBLISHED','RENTED','INACTIVE') then raise exception 'INVALID_STATUS'; end if;
  update public.listings set status = p_status where id = l.id returning * into l;
  if p_status in ('RENTED','INACTIVE') then
    perform public.close_listing_pipeline(l.id);
  end if;
  return l;
end $$;

-- ---------- browse view -----------------------------------------------------
create view public.listing_cards with (security_invoker = true) as
  select l.id, l.title, l.display_type, l.property_type, l.bhk, l.area_sqft, l.furnishing,
         l.rent_monthly, l.locality, l.city, l.lat, l.lng, l.tags, l.available_from, l.status,
         l.broker_preference, l.published_at, l.verification_flag,
         (select m.storage_path from public.listing_media m
           where m.listing_id = l.id and m.media_type = 'PHOTO' and m.scope = 'PROPERTY'
           order by m.sort_order limit 1) as cover_path
    from public.listings l
   where l.status in ('PUBLISHED','RENTED');

-- ---------- RLS -------------------------------------------------------------
alter table public.listings enable row level security;
alter table public.rooms enable row level security;
alter table public.listing_media enable row level security;
alter table public.favourites enable row level security;

create policy listings_read on public.listings for select using (
  status in ('PUBLISHED','RENTED') or owner_id = auth.uid() or creator_id = auth.uid()
  or assigned_broker_id = auth.uid() or public.is_admin());
revoke insert, update, delete on public.listings from anon, authenticated;

create policy rooms_read on public.rooms for select using (public.can_see_listing(listing_id));
revoke insert, update, delete on public.rooms from anon, authenticated;
grant delete on public.rooms to authenticated;
create policy rooms_creator_delete on public.rooms for delete using (public.is_draft_creator(listing_id));

create policy media_read on public.listing_media for select using (public.can_see_listing(listing_id));
-- Media rows are content, not status: the draft's creator may add/remove them directly.
create policy media_creator_insert on public.listing_media for insert with check (public.is_draft_creator(listing_id));
create policy media_creator_delete on public.listing_media for delete using (public.is_draft_creator(listing_id));
create policy media_creator_update on public.listing_media for update using (public.is_draft_creator(listing_id))
  with check (public.is_draft_creator(listing_id));

create policy fav_self_read on public.favourites for select using (user_id = auth.uid());
create policy fav_self_insert on public.favourites for insert with check (user_id = auth.uid() and public.can_see_listing(listing_id));
create policy fav_self_update on public.favourites for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy fav_self_delete on public.favourites for delete using (user_id = auth.uid());

grant select on public.listing_cards to anon, authenticated;
