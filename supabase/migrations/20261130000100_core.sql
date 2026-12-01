-- =============================================================================
-- Dwello · 0100 core: enums, profiles, roles, app_config, shared helpers
-- Every state transition in Dwello goes through a SECURITY DEFINER RPC that
-- validates the caller and the current state (NFR-04). Clients never UPDATE
-- status columns directly: there are no UPDATE policies on status tables.
-- =============================================================================

create extension if not exists pgcrypto;

-- ---------- enums -----------------------------------------------------------
create type public.app_role as enum ('tenant','owner','broker','creator','admin');
create type public.active_mode as enum ('tenant','owner','broker','creator','admin');
create type public.property_type as enum ('HOME','FLAT','SHARED');
create type public.broker_preference as enum ('WITH_BROKER','WITHOUT_BROKER');
create type public.owner_request_status as enum
  ('SUBMITTED','DISPATCHING','CREATOR_ASSIGNED','ONSITE_DONE','PUBLISHED','UNASSIGNED','CANCELLED');
create type public.availability_status as enum ('AVAILABLE','UNAVAILABLE');
create type public.decision as enum ('PENDING','ACCEPTED','REJECTED','EXPIRED');
create type public.payment_mode as enum ('CASH','UPI');
-- DRAFT is the creator's working state while on-site (BR-004). It is never public.
create type public.listing_status as enum ('DRAFT','PUBLISHED','RENTED','INACTIVE');
create type public.furnishing as enum ('FULLY','SEMI','UNFURNISHED');
create type public.media_scope as enum ('PROPERTY','AREA');
create type public.media_type as enum ('PHOTO','VIDEO');
create type public.reservation_status as enum
  ('REQUESTED','FINDING_AGENT','AGENT_ASSIGNED','SCHEDULED','UNLOCKED','HANDED_OFF_OFFLINE','CANCELLED','UNASSIGNED');
create type public.lead_type as enum ('TENANT_LEAD','HOUSE_OWNER_LEAD');
create type public.lead_status as enum ('DISPATCHING','ACCEPTED','UNASSIGNED','CANCELLED');
create type public.wallet_txn_type as enum ('CREDIT','DEBIT');
create type public.event_type as enum ('TENANT_VISIT','OWNER_MEETING');
create type public.event_status as enum ('DRAFT','SCHEDULED','UNLOCKED','HANDED_OFF_OFFLINE','CANCELLED');
create type public.report_reason as enum ('SPAM','FAKE_LISTING','INAPPROPRIATE','OTHER');
create type public.report_status as enum ('OPEN','REVIEWED','ACTIONED');

-- ---------- updated_at ------------------------------------------------------
create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

-- ---------- profiles --------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  first_name text,
  last_name text,
  date_of_birth date,
  email text,
  email_verified boolean not null default false,
  phone text,
  phone_verified boolean not null default false,
  avatar_url text,
  active_mode public.active_mode not null default 'tenant',
  is_deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint adult_dob check (date_of_birth is null or date_of_birth <= (current_date - interval '18 years'))
);
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

-- Roles never live on the profile row and are never trusted from the client.
create table public.user_roles (
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.app_role not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, role)
);

-- ---------- app_config (single row) ----------------------------------------
create table public.app_config (
  id boolean primary key default true check (id),
  broker_response_window_minutes int not null default 15,
  creator_response_window_minutes int not null default 60,
  token_cost_tenant_lead int not null default 1 check (token_cost_tenant_lead >= 0),
  token_cost_house_owner_lead int not null default 1 check (token_cost_house_owner_lead >= 0),
  w_accept numeric not null default 0.4,
  w_speed numeric not null default 0.3,
  w_complete numeric not null default 0.3,
  prefer_listing_broker boolean not null default true,
  unlock_hours int not null default 4 check (unlock_hours = 4),          -- BR-012: fixed
  onsite_fee_amount int not null default 1500 check (onsite_fee_amount = 1500), -- BR-002: fixed
  demo_mode boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- BR-008: 15–20 min in production, 1–20 only while demo_mode is on.
  constraint broker_window_range check (
    broker_response_window_minutes between 15 and 20
    or (demo_mode and broker_response_window_minutes between 1 and 20)),
  constraint creator_window_range check (creator_response_window_minutes between 1 and 1440),
  constraint weights_valid check (w_accept >= 0 and w_speed >= 0 and w_complete >= 0
    and (w_accept + w_speed + w_complete) > 0)
);
insert into public.app_config default values;
create trigger app_config_touch before update on public.app_config
  for each row execute function public.touch_updated_at();

create or replace function public.cfg() returns public.app_config
language sql stable security definer set search_path = public as $$
  select * from public.app_config where id $$;

-- ---------- helpers ---------------------------------------------------------
create or replace function public.has_role(p_role public.app_role, p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_roles where user_id = p_user and role = p_role) $$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_role('admin') $$;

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
  return v;
end $$;

-- Server clock for UI countdowns (never trust the client clock).
create or replace function public.server_now() returns timestamptz
language sql stable as $$ select now() $$;

-- ---------- notifications ---------------------------------------------------
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null,
  payload jsonb not null default '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications(user_id, created_at desc);

create or replace function public.notify(p_user uuid, p_type text, p_payload jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications(user_id, type, payload) values (p_user, p_type, p_payload) $$;

create or replace function public.notify_admins(p_type text, p_payload jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications(user_id, type, payload)
  select user_id, p_type, p_payload from public.user_roles where role = 'admin' $$;

create or replace function public.mark_notifications_read(p_ids uuid[] default null)
returns void language sql security definer set search_path = public as $$
  update public.notifications set read_at = now()
   where user_id = auth.uid() and read_at is null and (p_ids is null or id = any(p_ids)) $$;

-- ---------- notification prefs ---------------------------------------------
create table public.notification_prefs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  messages_whatsapp boolean not null default true,
  account_email boolean not null default true check (account_email), -- S25: always on, locked
  updates_whatsapp boolean not null default false,
  updates_email boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger notification_prefs_touch before update on public.notification_prefs
  for each row execute function public.touch_updated_at();

-- ---------- auth sync -------------------------------------------------------
-- Every signed-up user gets a profile, the tenant role and default prefs.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id, email, email_verified, phone, phone_verified, first_name, last_name, avatar_url)
  values (new.id, new.email, new.email_confirmed_at is not null, new.phone, new.phone_confirmed_at is not null,
          new.raw_user_meta_data->>'first_name', new.raw_user_meta_data->>'last_name',
          new.raw_user_meta_data->>'avatar_url')
  on conflict (id) do nothing;
  insert into public.user_roles(user_id, role) values (new.id, 'tenant') on conflict do nothing;
  insert into public.notification_prefs(user_id) values (new.id) on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Email/phone changes are verified by Supabase Auth (OTP); we mirror the result.
create or replace function public.handle_user_contact_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.profiles set
    email = new.email, email_verified = new.email_confirmed_at is not null,
    phone = new.phone, phone_verified = new.phone_confirmed_at is not null
  where id = new.id;
  return new;
end $$;
create trigger on_auth_user_contact_updated after update of email, phone, email_confirmed_at, phone_confirmed_at
  on auth.users for each row execute function public.handle_user_contact_update();

-- Public, PII-free card for showing a counterpart's name/avatar (no phone, no email).
create view public.profile_cards with (security_barrier) as
  select p.id, p.first_name,
         case when p.last_name is null or p.last_name = '' then null else left(p.last_name, 1) || '.' end as last_initial,
         p.avatar_url, p.created_at, p.is_deleted
    from public.profiles p;

-- ---------- RPC: account --------------------------------------------------
-- S15 "Let's create your account"
create or replace function public.complete_signup(p_first_name text, p_last_name text, p_dob date)
returns public.profiles language plpgsql security definer set search_path = public as $$
declare v uuid := auth.uid(); r public.profiles;
begin
  if v is null then raise exception 'AUTH_REQUIRED'; end if;
  if coalesce(trim(p_first_name),'') = '' or coalesce(trim(p_last_name),'') = '' then
    raise exception 'NAME_REQUIRED'; end if;
  if p_dob > current_date - interval '18 years' then raise exception 'MUST_BE_18'; end if;
  update public.profiles set first_name = trim(p_first_name), last_name = trim(p_last_name), date_of_birth = p_dob
   where id = v returning * into r;
  return r;
end $$;

-- S16/S19 public role picker: only owner/broker are self-selectable.
-- creator and admin are assigned by admin / database only.
create or replace function public.choose_listing_role(p_role public.app_role, p_localities text[] default null)
returns public.profiles language plpgsql security definer set search_path = public as $$
declare v uuid := auth.uid(); r public.profiles;
begin
  if v is null then raise exception 'AUTH_REQUIRED'; end if;
  if p_role not in ('owner','broker') then raise exception 'ROLE_NOT_SELF_SERVE'; end if;
  insert into public.user_roles(user_id, role) values (v, p_role) on conflict do nothing;
  if p_role = 'broker' then
    insert into public.broker_profiles(user_id, localities)
      values (v, coalesce(p_localities, '{}')) on conflict (user_id) do
      update set localities = case when p_localities is null then broker_profiles.localities else p_localities end;
    insert into public.wallets(broker_id, balance) values (v, 0) on conflict do nothing;
  end if;
  update public.profiles set active_mode = p_role::text::public.active_mode where id = v returning * into r;
  return r;
end $$;

-- S14 "Switch to listing mode"
create or replace function public.set_active_mode(p_mode public.active_mode)
returns public.profiles language plpgsql security definer set search_path = public as $$
declare v uuid := auth.uid(); r public.profiles;
begin
  if v is null then raise exception 'AUTH_REQUIRED'; end if;
  if not public.has_role(p_mode::text::public.app_role, v) then raise exception 'ROLE_REQUIRED:%', p_mode; end if;
  update public.profiles set active_mode = p_mode where id = v returning * into r;
  return r;
end $$;

create or replace function public.admin_grant_role(p_user uuid, p_role public.app_role)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.require_role('admin');
  insert into public.user_roles(user_id, role) values (p_user, p_role) on conflict do nothing;
  if p_role = 'creator' then
    insert into public.creator_profiles(user_id) values (p_user) on conflict do nothing;
  elsif p_role = 'broker' then
    insert into public.broker_profiles(user_id) values (p_user) on conflict do nothing;
    insert into public.wallets(broker_id) values (p_user) on conflict do nothing;
  end if;
end $$;

create or replace function public.admin_update_config(p jsonb)
returns public.app_config language plpgsql security definer set search_path = public as $$
declare r public.app_config;
begin
  perform public.require_role('admin');
  update public.app_config set
    demo_mode = coalesce((p->>'demo_mode')::boolean, demo_mode),
    broker_response_window_minutes = coalesce((p->>'broker_response_window_minutes')::int, broker_response_window_minutes),
    creator_response_window_minutes = coalesce((p->>'creator_response_window_minutes')::int, creator_response_window_minutes),
    token_cost_tenant_lead = coalesce((p->>'token_cost_tenant_lead')::int, token_cost_tenant_lead),
    token_cost_house_owner_lead = coalesce((p->>'token_cost_house_owner_lead')::int, token_cost_house_owner_lead),
    w_accept = coalesce((p->>'w_accept')::numeric, w_accept),
    w_speed = coalesce((p->>'w_speed')::numeric, w_speed),
    w_complete = coalesce((p->>'w_complete')::numeric, w_complete),
    prefer_listing_broker = coalesce((p->>'prefer_listing_broker')::boolean, prefer_listing_broker)
    -- unlock_hours and onsite_fee_amount are intentionally not editable (BR-012, BR-002)
  where id returning * into r;
  return r;
end $$;

-- ---------- RLS -------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.user_roles enable row level security;
alter table public.app_config enable row level security;
alter table public.notifications enable row level security;
alter table public.notification_prefs enable row level security;

create policy profiles_self_read on public.profiles for select using (id = auth.uid() or public.is_admin());
create policy profiles_self_update on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());
-- Only name/dob/avatar are client-editable; contact + mode + verification flow through auth/RPCs.
revoke update on public.profiles from anon, authenticated;
grant update (first_name, last_name, date_of_birth, avatar_url) on public.profiles to authenticated;
revoke insert, delete on public.profiles from anon, authenticated;

create policy roles_self_read on public.user_roles for select using (user_id = auth.uid() or public.is_admin());
revoke insert, update, delete on public.user_roles from anon, authenticated;

create policy config_read on public.app_config for select using (true);
revoke insert, update, delete on public.app_config from anon, authenticated;

create policy notifications_self on public.notifications for select using (user_id = auth.uid());
revoke insert, update, delete on public.notifications from anon, authenticated;

create policy prefs_self_read on public.notification_prefs for select using (user_id = auth.uid());
create policy prefs_self_update on public.notification_prefs for update using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke insert, delete on public.notification_prefs from anon, authenticated;
revoke update on public.notification_prefs from anon, authenticated;
grant update (messages_whatsapp, updates_whatsapp, updates_email) on public.notification_prefs to authenticated;

revoke all on public.profile_cards from anon;
grant select on public.profile_cards to authenticated;

-- internal helpers are not callable from clients
revoke execute on function public.notify(uuid, text, jsonb) from public, anon, authenticated;
revoke execute on function public.notify_admins(text, jsonb) from public, anon, authenticated;
