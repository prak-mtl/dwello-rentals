-- =============================================================================
-- Dwello · 0400 brokers, wallet, reservations, leads, sequential dispatch
-- BR-007 two lead types · BR-008 decision window · BR-009 metrics-only ranking
-- BR-010 prepaid wallet, tokens deducted ONLY inside accept_lead
-- =============================================================================

create table public.broker_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  localities text[] not null default '{}',
  suspended boolean not null default false,
  last_assigned_at timestamptz,
  -- cached metrics (refreshed on every decision); the source of truth is broker_metrics()
  cached_acceptance_rate numeric,
  cached_speed_score numeric,
  cached_visit_completion_rate numeric,
  cached_score numeric,
  cached_dispatches_90d int,
  metrics_refreshed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger broker_profiles_touch before update on public.broker_profiles
  for each row execute function public.touch_updated_at();

create table public.wallets (
  broker_id uuid primary key references auth.users(id) on delete cascade,
  balance int not null default 0 check (balance >= 0),   -- integer wallet_tokens
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger wallets_touch before update on public.wallets
  for each row execute function public.touch_updated_at();

create table public.visit_reservations (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings(id) on delete cascade,
  room_id uuid references public.rooms(id) on delete set null,
  tenant_id uuid not null references auth.users(id) on delete cascade,
  reserved_visit_datetime timestamptz not null,
  unlock_at timestamptz not null,        -- maintained by trigger: reserved − 4h (BR-012)
  status public.reservation_status not null default 'REQUESTED',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index visit_reservations_one_active on public.visit_reservations(listing_id, tenant_id)
  where status not in ('CANCELLED','HANDED_OFF_OFFLINE','UNASSIGNED');
create index visit_reservations_tenant_idx on public.visit_reservations(tenant_id);
create trigger visit_reservations_touch before update on public.visit_reservations
  for each row execute function public.touch_updated_at();

create or replace function public.set_unlock_at() returns trigger language plpgsql as $$
begin
  if tg_table_name = 'visit_reservations' then
    new.unlock_at := new.reserved_visit_datetime - make_interval(hours => (public.cfg()).unlock_hours);
  elsif new.scheduled_datetime is not null then
    new.unlock_at := new.scheduled_datetime - make_interval(hours => (public.cfg()).unlock_hours);
  end if;
  return new;
end $$;
create trigger visit_reservations_unlock before insert or update of reserved_visit_datetime
  on public.visit_reservations for each row execute function public.set_unlock_at();

create table public.leads (
  id uuid primary key default gen_random_uuid(),
  lead_type public.lead_type not null,
  listing_id uuid not null references public.listings(id) on delete cascade,
  reservation_id uuid references public.visit_reservations(id) on delete cascade,
  broker_id uuid references auth.users(id),
  status public.lead_status not null default 'DISPATCHING',
  current_attempt_id uuid,
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tenant_lead_has_reservation check ((lead_type = 'TENANT_LEAD') = (reservation_id is not null))
);
create unique index leads_one_per_reservation on public.leads(reservation_id) where reservation_id is not null;
create unique index leads_one_house_owner_per_listing on public.leads(listing_id)
  where lead_type = 'HOUSE_OWNER_LEAD' and status <> 'CANCELLED';
create index leads_status_idx on public.leads(status);
create trigger leads_touch before update on public.leads
  for each row execute function public.touch_updated_at();

create table public.lead_attempts (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  broker_id uuid not null references auth.users(id),
  rank_score numeric,
  dispatched_at timestamptz not null default now(),
  deadline timestamptz not null,
  decision public.decision not null default 'PENDING',
  responded_at timestamptz,
  reject_reason text,
  manual boolean not null default false,  -- admin manual assignment
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index lead_attempts_pending_idx on public.lead_attempts(deadline) where decision = 'PENDING';
create index lead_attempts_broker_idx on public.lead_attempts(broker_id, dispatched_at desc);
create unique index lead_attempts_one_pending_per_lead on public.lead_attempts(lead_id) where decision = 'PENDING';
create trigger lead_attempts_touch before update on public.lead_attempts
  for each row execute function public.touch_updated_at();
alter table public.leads add constraint leads_current_attempt_fk
  foreign key (current_attempt_id) references public.lead_attempts(id) on delete set null;

create table public.wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  broker_id uuid not null references auth.users(id),
  lead_id uuid references public.leads(id),
  type public.wallet_txn_type not null,
  tokens int not null check (tokens >= 0),
  idempotency_key text not null unique,
  note text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint debit_has_lead check (type <> 'DEBIT' or lead_id is not null)
);
-- BR-010: a lead can be charged at most once, ever.
create unique index wallet_transactions_one_debit_per_lead on public.wallet_transactions(lead_id) where type = 'DEBIT';
create index wallet_transactions_broker_idx on public.wallet_transactions(broker_id, created_at desc);

-- ---------- blocks (needed for eligibility; managed in 0700) ---------------
create table public.blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create or replace function public.is_blocked_between(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select a is not null and b is not null and exists (select 1 from public.blocks
    where (blocker_id = a and blocked_id = b) or (blocker_id = b and blocked_id = a)) $$;

-- ---------- performance metrics (BR-009: metrics only, no reviews) ---------
create or replace function public.broker_metrics(p_broker uuid)
returns table (dispatches_90d int, acceptance_rate numeric, speed_score numeric,
               visit_completion_rate numeric, score numeric)
language plpgsql stable security definer set search_path = public as $$
declare c public.app_config := public.cfg(); n int; acc numeric; spd numeric; comp numeric; n_acc int;
begin
  select count(*),
         coalesce(avg((decision = 'ACCEPTED')::int), 0),
         coalesce(avg(greatest(0, 1 - extract(epoch from (coalesce(responded_at, deadline) - dispatched_at))
                      / nullif(extract(epoch from (deadline - dispatched_at)), 0))), 0)
    into n, acc, spd
    from public.lead_attempts
   where broker_id = p_broker and dispatched_at > now() - interval '90 days' and decision <> 'PENDING';

  select count(*) into n_acc from public.leads where broker_id = p_broker and status = 'ACCEPTED';
  select case when n_acc = 0 then 0 else
           (select count(distinct e.lead_id) from public.calendar_events e
              join public.leads l on l.id = e.lead_id
             where l.broker_id = p_broker and e.status = 'HANDED_OFF_OFFLINE')::numeric / n_acc end
    into comp;

  if n < 5 then acc := 0.5; spd := 0.5; comp := 0.5; end if;  -- neutral for new brokers
  return query select n, round(acc, 4), round(spd, 4), round(comp, 4),
    round(c.w_accept * acc + c.w_speed * spd + c.w_complete * comp, 4);
end $$;

create or replace function public.refresh_broker_metrics(p_broker uuid)
returns void language plpgsql security definer set search_path = public as $$
declare m record;
begin
  select * into m from public.broker_metrics(p_broker);
  update public.broker_profiles set cached_acceptance_rate = m.acceptance_rate, cached_speed_score = m.speed_score,
    cached_visit_completion_rate = m.visit_completion_rate, cached_score = m.score,
    cached_dispatches_90d = m.dispatches_90d, metrics_refreshed_at = now()
   where user_id = p_broker;
end $$;

-- ---------- dispatch (internal) ---------------------------------------------
create or replace function public.lead_token_cost(p_type public.lead_type) returns int
language sql stable security definer set search_path = public as $$
  select case p_type when 'TENANT_LEAD' then c.token_cost_tenant_lead else c.token_cost_house_owner_lead end
    from public.app_config c where c.id $$;

create or replace function public.lead_counterparty(p_lead uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select case l.lead_type when 'TENANT_LEAD' then r.tenant_id else li.owner_id end
    from public.leads l join public.listings li on li.id = l.listing_id
    left join public.visit_reservations r on r.id = l.reservation_id
   where l.id = p_lead $$;

-- Offers the lead to the single best eligible broker (sequential, one at a time).
create or replace function public.dispatch_next_attempt(p_lead uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  c public.app_config := public.cfg();
  ld public.leads; li public.listings; v_cost int; v_cp uuid;
  v_broker uuid; v_score numeric; v_id uuid;
begin
  select * into ld from public.leads where id = p_lead for update;
  if ld.status not in ('DISPATCHING','UNASSIGNED') then return null; end if;
  if exists (select 1 from public.lead_attempts where lead_id = ld.id and decision = 'PENDING') then
    return null;  -- already has a live offer; never double-dispatch
  end if;
  select * into li from public.listings where id = ld.listing_id;
  v_cost := public.lead_token_cost(ld.lead_type);
  v_cp := public.lead_counterparty(ld.id);

  select e.user_id, (e.m).score into v_broker, v_score
    from (
      select bp.user_id, bp.last_assigned_at, public.broker_metrics(bp.user_id) as m
        from public.broker_profiles bp
        join public.user_roles ur on ur.user_id = bp.user_id and ur.role = 'broker'
        join public.wallets w on w.broker_id = bp.user_id
        join public.profiles p on p.id = bp.user_id
       where not bp.suspended and not p.is_deleted
         and lower(li.locality) = any (select lower(x) from unnest(bp.localities) x)
         and w.balance >= v_cost                                         -- BR-010 skip short wallets
         and bp.user_id <> li.owner_id and bp.user_id is distinct from v_cp
         and not exists (select 1 from public.lead_attempts a where a.lead_id = ld.id and a.broker_id = bp.user_id)
         and not public.is_blocked_between(bp.user_id, v_cp)
    ) e
   order by
     -- Tenant Lead preference: the listing's broker first (prefer_listing_broker)
     case when ld.lead_type = 'TENANT_LEAD' and c.prefer_listing_broker and e.user_id = li.assigned_broker_id then 0 else 1 end,
     (e.m).score desc,
     e.last_assigned_at asc nulls first,
     e.user_id
   limit 1;

  if v_broker is null then
    update public.leads set status = 'UNASSIGNED', current_attempt_id = null where id = ld.id;
    if ld.reservation_id is not null then
      update public.visit_reservations set status = 'UNASSIGNED'
       where id = ld.reservation_id and status in ('REQUESTED','FINDING_AGENT');
      perform public.notify((select tenant_id from public.visit_reservations where id = ld.reservation_id),
        'RESERVATION_UNASSIGNED', jsonb_build_object('reservation_id', ld.reservation_id, 'listing_id', li.id));
    end if;
    perform public.notify_admins('LEAD_UNASSIGNED', jsonb_build_object('lead_id', ld.id, 'listing_id', li.id));
    return null;
  end if;

  insert into public.lead_attempts(lead_id, broker_id, rank_score, deadline)
  values (ld.id, v_broker, v_score, now() + make_interval(mins => c.broker_response_window_minutes))
  returning id into v_id;
  update public.leads set status = 'DISPATCHING', current_attempt_id = v_id where id = ld.id;
  perform public.notify(v_broker, 'LEAD_OFFERED', jsonb_build_object('lead_id', ld.id, 'attempt_id', v_id,
    'lead_type', ld.lead_type, 'listing_title', li.title));
  return v_id;
end $$;

create or replace function public.create_lead(p_listing uuid, p_lead_type public.lead_type, p_reservation uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  -- internal only: EXECUTE is revoked from clients in 0900_hardening
  insert into public.leads(lead_type, listing_id, reservation_id)
  values (p_lead_type, p_listing, p_reservation)
  on conflict do nothing
  returning id into v_id;
  if v_id is null then  -- already exists (idempotent)
    select id into v_id from public.leads
     where listing_id = p_listing and lead_type = p_lead_type
       and reservation_id is not distinct from p_reservation and status <> 'CANCELLED' limit 1;
    return v_id;
  end if;
  perform public.dispatch_next_attempt(v_id);
  return v_id;
end $$;

-- ---------- accept: the ONLY place tokens are deducted (BR-010) -------------
create or replace function public.accept_result(p_lead uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  return (select jsonb_build_object(
    'lead_id', l.id, 'status', l.status, 'lead_type', l.lead_type,
    'event_id', (select id from public.calendar_events e where e.lead_id = l.id order by created_at limit 1),
    'thread_id', (select id from public.threads t where t.lead_id = l.id order by created_at limit 1),
    'tokens_charged', (select tokens from public.wallet_transactions t where t.lead_id = l.id and t.type = 'DEBIT'),
    'balance', (select balance from public.wallets w where w.broker_id = l.broker_id))
  from public.leads l where l.id = p_lead);
end $$;

create or replace function public.accept_lead(p_attempt uuid, p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v uuid := public.require_role('broker');
  t public.wallet_transactions; at public.lead_attempts; ld public.leads; li public.listings;
  w public.wallets; res public.visit_reservations; v_cost int; v_thread uuid; v_event uuid; v_cp uuid;
begin
  if coalesce(length(p_idempotency_key), 0) < 8 then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;

  -- replay: same key returns the original result, never charges twice
  select * into t from public.wallet_transactions where idempotency_key = p_idempotency_key;
  if found then
    if t.broker_id <> v or t.type <> 'DEBIT' then raise exception 'IDEMPOTENCY_KEY_CONFLICT'; end if;
    return public.accept_result(t.lead_id) || jsonb_build_object('replayed', true);
  end if;

  select * into at from public.lead_attempts where id = p_attempt for update;
  if at.id is null or at.broker_id <> v then raise exception 'NOT_FOUND'; end if;
  select * into ld from public.leads where id = at.lead_id for update;
  if ld.status = 'ACCEPTED' and ld.broker_id = v then
    return public.accept_result(ld.id) || jsonb_build_object('replayed', true);
  end if;
  if ld.status <> 'DISPATCHING' or ld.current_attempt_id is distinct from at.id or at.decision <> 'PENDING' then
    raise exception 'NOT_CURRENT_ATTEMPT'; end if;
  if now() >= at.deadline then raise exception 'LEAD_EXPIRED'; end if;
  if (select suspended from public.broker_profiles where user_id = v) then raise exception 'BROKER_SUSPENDED'; end if;
  v_cp := public.lead_counterparty(ld.id);
  if public.is_blocked_between(v, v_cp) then raise exception 'BLOCKED'; end if;

  v_cost := public.lead_token_cost(ld.lead_type);
  select * into w from public.wallets where broker_id = v for update;
  if w.broker_id is null or w.balance < v_cost then raise exception 'INSUFFICIENT_BALANCE'; end if;

  insert into public.wallet_transactions(broker_id, lead_id, type, tokens, idempotency_key, note, created_by)
  values (v, ld.id, 'DEBIT', v_cost, p_idempotency_key, 'Accepted ' || ld.lead_type, v);
  update public.wallets set balance = balance - v_cost where broker_id = v;

  update public.lead_attempts set decision = 'ACCEPTED', responded_at = now() where id = at.id;
  update public.leads set status = 'ACCEPTED', broker_id = v, accepted_at = now() where id = ld.id;
  update public.broker_profiles set last_assigned_at = now() where user_id = v;
  select * into li from public.listings where id = ld.listing_id;

  if ld.lead_type = 'HOUSE_OWNER_LEAD' then
    update public.listings set assigned_broker_id = v where id = li.id;
    insert into public.threads(listing_id, participant_a, participant_b, lead_id)
    values (li.id, li.owner_id, v, ld.id) returning id into v_thread;
    insert into public.calendar_events(lead_id, listing_id, owner_id, broker_id, event_type, status, visitor_summary)
    values (ld.id, li.id, li.owner_id, v, 'OWNER_MEETING', 'DRAFT',
            (select coalesce(first_name,'Agent') from public.profiles where id = v) || ' (Agent)')
    returning id into v_event;
    perform public.notify(li.owner_id, 'AGENT_ASSIGNED_TO_LISTING', jsonb_build_object('listing_id', li.id, 'broker_id', v));
  else
    select * into res from public.visit_reservations where id = ld.reservation_id for update;
    insert into public.threads(listing_id, participant_a, participant_b, lead_id, reservation_id)
    values (li.id, res.tenant_id, v, ld.id, res.id) returning id into v_thread;
    insert into public.calendar_events(lead_id, reservation_id, listing_id, owner_id, broker_id, tenant_id,
                                       event_type, scheduled_datetime, status, visitor_summary)
    values (ld.id, res.id, li.id, li.owner_id, v, res.tenant_id, 'TENANT_VISIT', res.reserved_visit_datetime, 'DRAFT',
            public.visitor_summary(v, res.tenant_id))
    returning id into v_event;
    update public.visit_reservations set status = 'AGENT_ASSIGNED' where id = res.id;
    perform public.notify(res.tenant_id, 'AGENT_ASSIGNED', jsonb_build_object('reservation_id', res.id, 'thread_id', v_thread));
    -- BR-012: visit already < 4h away → unlock immediately
    if res.unlock_at <= now() then perform public.unlock_event(v_event); end if;
  end if;

  perform public.refresh_broker_metrics(v);
  return public.accept_result(ld.id) || jsonb_build_object('replayed', false);
end $$;

create or replace function public.reject_lead(p_attempt uuid, p_reason text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('broker'); at public.lead_attempts; ld public.leads; v_next uuid;
begin
  select * into at from public.lead_attempts where id = p_attempt for update;
  if at.id is null or at.broker_id <> v then raise exception 'NOT_FOUND'; end if;
  select * into ld from public.leads where id = at.lead_id for update;
  if at.decision <> 'PENDING' or ld.current_attempt_id is distinct from at.id then
    raise exception 'NOT_CURRENT_ATTEMPT'; end if;
  update public.lead_attempts set decision = 'REJECTED', responded_at = now(), reject_reason = left(p_reason, 500)
   where id = at.id;
  v_next := public.dispatch_next_attempt(ld.id);
  perform public.refresh_broker_metrics(v);
  return v_next;
end $$;

-- pg_cron every minute. Status-guarded + SKIP LOCKED: two overlapping runs never double-advance.
create or replace function public.expire_and_advance()
returns int language plpgsql security definer set search_path = public as $$
declare a record; n int := 0;
begin
  for a in
    select la.id, la.lead_id, la.broker_id from public.lead_attempts la
     where la.decision = 'PENDING' and la.deadline <= now()
     order by la.deadline
     for update skip locked
  loop
    update public.lead_attempts set decision = 'EXPIRED', responded_at = null
     where id = a.id and decision = 'PENDING';
    if found then
      n := n + 1;
      perform public.dispatch_next_attempt(a.lead_id);  -- no-ops unless lead is still DISPATCHING without a live offer
      perform public.refresh_broker_metrics(a.broker_id);
    end if;
  end loop;
  return n;
end $$;

-- ---------- admin ------------------------------------------------------------
create or replace function public.admin_assign_lead(p_lead uuid, p_broker uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare ld public.leads; v_id uuid;
begin
  perform public.require_role('admin');
  if not public.has_role('broker', p_broker) then raise exception 'NOT_A_BROKER'; end if;
  select * into ld from public.leads where id = p_lead for update;
  if ld.status <> 'UNASSIGNED' then raise exception 'INVALID_STATE:%', ld.status; end if;
  insert into public.lead_attempts(lead_id, broker_id, rank_score, deadline, manual)
  values (ld.id, p_broker, (select score from public.broker_metrics(p_broker)),
          now() + make_interval(mins => (public.cfg()).broker_response_window_minutes), true)
  returning id into v_id;
  update public.leads set status = 'DISPATCHING', current_attempt_id = v_id where id = ld.id;
  if ld.reservation_id is not null then
    update public.visit_reservations set status = 'FINDING_AGENT' where id = ld.reservation_id and status = 'UNASSIGNED';
  end if;
  perform public.notify(p_broker, 'LEAD_OFFERED', jsonb_build_object('lead_id', ld.id, 'attempt_id', v_id, 'manual', true));
  return v_id;  -- tokens are still deducted only when the broker accepts
end $$;

create or replace function public.admin_credit_wallet(p_broker uuid, p_tokens int, p_note text, p_idempotency_key text)
returns int language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('admin'); b int;
begin
  if p_tokens <= 0 or p_tokens > 10000 then raise exception 'INVALID_AMOUNT'; end if;
  if exists (select 1 from public.wallet_transactions where idempotency_key = p_idempotency_key) then
    return (select balance from public.wallets where broker_id = p_broker);
  end if;
  insert into public.wallets(broker_id) values (p_broker) on conflict do nothing;
  perform 1 from public.wallets where broker_id = p_broker for update;
  insert into public.wallet_transactions(broker_id, type, tokens, idempotency_key, note, created_by)
  values (p_broker, 'CREDIT', p_tokens, p_idempotency_key, p_note, v);
  update public.wallets set balance = balance + p_tokens where broker_id = p_broker returning balance into b;
  perform public.notify(p_broker, 'WALLET_CREDITED', jsonb_build_object('tokens', p_tokens));
  return b;
end $$;

create or replace function public.admin_set_broker_suspended(p_broker uuid, p_suspended boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.require_role('admin');
  update public.broker_profiles set suspended = p_suspended where user_id = p_broker;
end $$;

create or replace function public.admin_broker_overview()
returns table (broker_id uuid, first_name text, last_name text, localities text[], suspended boolean,
               balance int, dispatches_90d int, acceptance_rate numeric, speed_score numeric,
               visit_completion_rate numeric, score numeric, last_assigned_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_role('admin');
  return query
  select bp.user_id, p.first_name, p.last_name, bp.localities, bp.suspended, coalesce(w.balance,0),
         m.dispatches_90d, m.acceptance_rate, m.speed_score, m.visit_completion_rate, m.score, bp.last_assigned_at
    from public.broker_profiles bp join public.profiles p on p.id = bp.user_id
    left join public.wallets w on w.broker_id = bp.user_id
    cross join lateral public.broker_metrics(bp.user_id) m
   order by m.score desc;
end $$;

-- ---------- broker self-service ---------------------------------------------
create or replace function public.set_broker_localities(p_localities text[])
returns public.broker_profiles language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('broker'); r public.broker_profiles;
begin
  update public.broker_profiles set localities = p_localities where user_id = v returning * into r;
  return r;
end $$;

-- Visible to the broker themself only (and admin via admin_broker_overview). Never public.
create or replace function public.my_broker_metrics()
returns table (dispatches_90d int, acceptance_rate numeric, speed_score numeric,
               visit_completion_rate numeric, score numeric)
language plpgsql stable security definer set search_path = public as $$
declare v uuid := public.require_role('broker');
begin return query select * from public.broker_metrics(v); end $$;

create or replace function public.broker_lead_inbox()
returns table (attempt_id uuid, lead_id uuid, lead_type public.lead_type, decision public.decision,
               dispatched_at timestamptz, deadline timestamptz, responded_at timestamptz, is_current boolean,
               lead_status public.lead_status, accepted_by_me boolean, token_cost int,
               listing_id uuid, listing_title text, display_type text, locality text, city text, rent_monthly int,
               cover_path text, visit_datetime timestamptz, tenant_first_name text, owner_first_name text,
               event_id uuid, thread_id uuid)
language plpgsql stable security definer set search_path = public as $$
declare v uuid := public.require_role('broker');
begin
  return query
  select a.id, l.id, l.lead_type, a.decision, a.dispatched_at, a.deadline, a.responded_at,
         l.current_attempt_id = a.id, l.status, l.broker_id = v, public.lead_token_cost(l.lead_type),
         li.id, li.title, li.display_type, li.locality, li.city, li.rent_monthly,
         (select m.storage_path from public.listing_media m where m.listing_id = li.id and m.media_type = 'PHOTO'
           order by m.scope, m.sort_order limit 1),
         coalesce(e.scheduled_datetime, r.reserved_visit_datetime),
         tp.first_name,                       -- first name only before unlock (BR-012)
         case when l.lead_type = 'HOUSE_OWNER_LEAD' then op.first_name end,
         case when l.broker_id = v then e.id end,
         case when l.broker_id = v then (select t.id from public.threads t where t.lead_id = l.id limit 1) end
    from public.lead_attempts a
    join public.leads l on l.id = a.lead_id
    join public.listings li on li.id = l.listing_id
    left join public.visit_reservations r on r.id = l.reservation_id
    left join public.profiles tp on tp.id = r.tenant_id
    left join public.profiles op on op.id = li.owner_id
    left join lateral (select ce.* from public.calendar_events ce where ce.lead_id = l.id and ce.broker_id = v
                        order by ce.created_at limit 1) e on true
   where a.broker_id = v
   order by (a.decision = 'PENDING') desc, a.dispatched_at desc;
end $$;

-- S11 "Meet your Agent" (conflict #3): only when a broker is actually known. No contact details.
create or replace function public.get_listing_agent(p_listing uuid)
returns table (broker_id uuid, first_name text, last_initial text, avatar_url text, area text,
               active_properties int, typical_reply_minutes int, years_on_dwello numeric, properties_handled int)
language plpgsql stable security definer set search_path = public as $$
declare v_broker uuid;
begin
  select l.broker_id into v_broker from public.leads l join public.visit_reservations r on r.id = l.reservation_id
   where l.listing_id = p_listing and r.tenant_id = auth.uid() and l.status = 'ACCEPTED'
   order by l.accepted_at desc limit 1;
  if v_broker is null then
    select assigned_broker_id into v_broker from public.listings
     where id = p_listing and status in ('PUBLISHED','RENTED');
  end if;
  if v_broker is null then return; end if;
  return query
  select p.id, p.first_name, left(coalesce(p.last_name,''),1) || '.', p.avatar_url,
         array_to_string(bp.localities[1:2], ', '),
         (select count(*)::int from public.listings x where x.assigned_broker_id = p.id and x.status = 'PUBLISHED'),
         (select round(avg(extract(epoch from la.responded_at - la.dispatched_at)) / 60)::int
            from public.lead_attempts la where la.broker_id = p.id and la.responded_at is not null),
         round(extract(epoch from now() - p.created_at) / 31557600, 1),
         (select count(*)::int from public.leads ld where ld.broker_id = p.id and ld.status = 'ACCEPTED')
    from public.profiles p join public.broker_profiles bp on bp.user_id = p.id
   where p.id = v_broker and not p.is_deleted;
end $$;

-- ---------- reservations ------------------------------------------------------
create or replace function public.visitor_summary(p_broker uuid, p_tenant uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select first_name || ' ' || left(coalesce(last_name,''),1) || '. (Agent)' from public.profiles where id = p_broker), 'Agent')
      || ' with ' || coalesce((select first_name from public.profiles where id = p_tenant), 'a tenant') $$;

-- Visit slots: every 30 min, 09:00–19:30 IST, from 2h ahead up to 60 days out.
create or replace function public.validate_visit_slot(p_dt timestamptz) returns void
language plpgsql stable as $$
declare ist timestamp := p_dt at time zone 'Asia/Kolkata';
begin
  if p_dt < now() + interval '2 hours' then raise exception 'SLOT_TOO_SOON'; end if;
  if p_dt > now() + interval '60 days' then raise exception 'SLOT_TOO_FAR'; end if;
  if extract(minute from ist) not in (0, 30) or extract(second from ist) <> 0
     or extract(hour from ist) < 9 or extract(hour from ist) > 19 then
    raise exception 'SLOT_INVALID'; end if;
end $$;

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
    -- BR-007: TENANT_LEAD, dispatched sequentially to brokers
    update public.visit_reservations set status = 'FINDING_AGENT' where id = r.id;
    perform public.create_lead(li.id, 'TENANT_LEAD', r.id);
  else
    -- Conflict #2(b): Without-Broker → tenant↔owner thread, visit goes straight on the owner's calendar
    insert into public.threads(listing_id, participant_a, participant_b, reservation_id)
    values (li.id, v, li.owner_id, r.id) returning id into v_thread;
    insert into public.calendar_events(reservation_id, listing_id, owner_id, tenant_id, event_type,
                                       scheduled_datetime, status, visitor_summary, owner_notified_flag)
    values (r.id, li.id, li.owner_id, v, 'TENANT_VISIT', p_visit_datetime, 'SCHEDULED',
            coalesce((select first_name from public.profiles where id = v), 'A tenant') || ' (tenant)', true);
    update public.visit_reservations set status = 'SCHEDULED' where id = r.id;
    perform public.notify(li.owner_id, 'VISIT_SCHEDULED', jsonb_build_object('reservation_id', r.id,
      'listing_id', li.id, 'visit_at', p_visit_datetime));
  end if;
  select * into r from public.visit_reservations where id = r.id;
  return r;
end $$;

create or replace function public.cancel_reservation(p_reservation uuid)
returns public.visit_reservations language plpgsql security definer set search_path = public as $$
declare v uuid := auth.uid(); r public.visit_reservations; e record;
begin
  select * into r from public.visit_reservations where id = p_reservation for update;
  if r.id is null or r.tenant_id <> v then raise exception 'NOT_FOUND'; end if;
  if r.status in ('UNLOCKED','HANDED_OFF_OFFLINE','CANCELLED') then raise exception 'INVALID_STATE:%', r.status; end if;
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

-- Owner marked Rented/Unavailable → close everything in flight for that listing.
create or replace function public.close_listing_pipeline(p_listing uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r record;
begin
  update public.lead_attempts set decision = 'EXPIRED' where decision = 'PENDING'
     and lead_id in (select id from public.leads where listing_id = p_listing);
  update public.leads set status = 'CANCELLED', current_attempt_id = null
   where listing_id = p_listing and status in ('DISPATCHING','UNASSIGNED');
  update public.calendar_events set status = 'CANCELLED'
   where listing_id = p_listing and status in ('DRAFT','SCHEDULED');
  for r in update public.visit_reservations set status = 'CANCELLED'
            where listing_id = p_listing and status not in ('UNLOCKED','HANDED_OFF_OFFLINE','CANCELLED')
            returning id, tenant_id loop
    perform public.notify(r.tenant_id, 'LISTING_NO_LONGER_AVAILABLE', jsonb_build_object('reservation_id', r.id, 'listing_id', p_listing));
  end loop;
end $$;

-- ---------- RLS -------------------------------------------------------------
alter table public.broker_profiles enable row level security;
alter table public.wallets enable row level security;
alter table public.wallet_transactions enable row level security;
alter table public.visit_reservations enable row level security;
alter table public.leads enable row level security;
alter table public.lead_attempts enable row level security;
alter table public.blocks enable row level security;

create policy broker_profiles_read on public.broker_profiles for select using (user_id = auth.uid() or public.is_admin());
create policy wallets_read on public.wallets for select using (broker_id = auth.uid() or public.is_admin());
create policy wallet_txn_read on public.wallet_transactions for select using (broker_id = auth.uid() or public.is_admin());

create or replace function public.is_listing_owner(p_listing uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.listings where id = p_listing and owner_id = auth.uid()) $$;
create or replace function public.is_reservation_broker(p_reservation uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.leads where reservation_id = p_reservation and broker_id = auth.uid()) $$;
create or replace function public.has_attempt_on_lead(p_lead uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.lead_attempts where lead_id = p_lead and broker_id = auth.uid()) $$;
create or replace function public.is_reservation_tenant(p_reservation uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.visit_reservations where id = p_reservation and tenant_id = auth.uid()) $$;

create policy reservations_read on public.visit_reservations for select using (
  tenant_id = auth.uid() or public.is_listing_owner(listing_id) or public.is_reservation_broker(id) or public.is_admin());
create policy leads_read on public.leads for select using (
  public.has_attempt_on_lead(id) or public.is_admin()
  or (reservation_id is not null and public.is_reservation_tenant(reservation_id))
  or (lead_type = 'HOUSE_OWNER_LEAD' and public.is_listing_owner(listing_id)));
create policy lead_attempts_read on public.lead_attempts for select using (broker_id = auth.uid() or public.is_admin());

revoke insert, update, delete on public.broker_profiles, public.wallets, public.wallet_transactions,
  public.visit_reservations, public.leads, public.lead_attempts, public.blocks from anon, authenticated;
