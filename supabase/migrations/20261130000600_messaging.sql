-- =============================================================================
-- Dwello · 0600 threads + messages
-- Conflict #2: threads exist only after a broker accepts (tenant↔broker / owner↔broker)
-- or a tenant reserves a Without-Broker listing (tenant↔owner).
-- BR-006/BR-012: phone numbers & emails in chat are masked server-side until unlock.
-- =============================================================================

create table public.threads (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings(id) on delete cascade,
  participant_a uuid not null references auth.users(id),
  participant_b uuid not null references auth.users(id),
  lead_id uuid references public.leads(id) on delete set null,
  reservation_id uuid references public.visit_reservations(id) on delete set null,
  last_message_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (participant_a <> participant_b)
);
create index threads_a_idx on public.threads(participant_a);
create index threads_b_idx on public.threads(participant_b);
create trigger threads_touch before update on public.threads
  for each row execute function public.touch_updated_at();

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.threads(id) on delete cascade,
  sender_id uuid not null references auth.users(id),
  body text not null check (length(body) between 1 and 4000),
  attachment_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  read_at timestamptz
);
create index messages_thread_idx on public.messages(thread_id, created_at);

create or replace function public.is_thread_participant(p_thread uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.threads where id = p_thread and auth.uid() in (participant_a, participant_b)) $$;

create or replace function public.thread_unlocked(p_thread uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.threads t join public.calendar_events e
      on (e.lead_id = t.lead_id or e.reservation_id = t.reservation_id)
     where t.id = p_thread and e.status <> 'CANCELLED' and e.unlock_at is not null and now() >= e.unlock_at) $$;

create or replace function public.mask_contact(p text) returns text
language sql immutable as $$
  select regexp_replace(
           regexp_replace(p, '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '•••• (shared 4 hours before your visit)', 'g'),
           '(\+?\d[\d\s().-]{8,}\d)', '•••• (shared 4 hours before your visit)', 'g') $$;

create or replace function public.messages_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare t public.threads;
begin
  new.sender_id := auth.uid();
  new.read_at := null;
  new.created_at := now();
  select * into t from public.threads where id = new.thread_id;
  if t.id is null or new.sender_id not in (t.participant_a, t.participant_b) then raise exception 'NOT_A_PARTICIPANT'; end if;
  if public.is_blocked_between(t.participant_a, t.participant_b) then raise exception 'BLOCKED'; end if;
  if not public.thread_unlocked(t.id) then new.body := public.mask_contact(new.body); end if;
  update public.threads set last_message_at = now() where id = t.id;
  return new;
end $$;
create trigger messages_mask before insert on public.messages
  for each row execute function public.messages_before_insert();

create or replace function public.mark_thread_read(p_thread uuid)
returns void language sql security definer set search_path = public as $$
  update public.messages set read_at = now()
   where thread_id = p_thread and read_at is null and sender_id <> auth.uid()
     and public.is_thread_participant(p_thread) $$;

-- S04 messages drawer rows
create or replace function public.my_threads()
returns table (thread_id uuid, listing_id uuid, listing_title text, listing_status public.listing_status,
               cover_path text, counterpart_id uuid, counterpart_first_name text, counterpart_last_initial text,
               counterpart_avatar text, counterpart_role text, last_message text, last_message_at timestamptz,
               unread_count int, blocked boolean)
language sql stable security definer set search_path = public as $$
  select t.id, li.id, li.title, li.status,
         (select m.storage_path from public.listing_media m where m.listing_id = li.id and m.media_type = 'PHOTO'
           order by m.scope, m.sort_order limit 1),
         o.id, o.first_name, left(coalesce(o.last_name,''),1) || '.', o.avatar_url,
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
   where auth.uid() in (t.participant_a, t.participant_b)
   order by coalesce(t.last_message_at, t.created_at) desc $$;

alter table public.threads enable row level security;
alter table public.messages enable row level security;
create policy threads_read on public.threads for select using (auth.uid() in (participant_a, participant_b) or public.is_admin());
revoke insert, update, delete on public.threads from anon, authenticated;

create policy messages_read on public.messages for select using (public.is_thread_participant(thread_id) or public.is_admin());
create policy messages_insert on public.messages for insert with check (sender_id = auth.uid() and public.is_thread_participant(thread_id));
revoke update, delete on public.messages from anon, authenticated;
