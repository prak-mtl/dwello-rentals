-- Phase 6a/6b: account settings (S20–S27), account deletion that blocks sign-in, notification list.

-- ---------- S21 legal name: one "Full name on ID" field --------------------
-- First word → first_name, the rest → last_name (Indian names often have one or several surnames).
create or replace function public.update_legal_name(p_full_name text)
returns public.profiles language plpgsql security definer set search_path = public as $$
declare v_name text := regexp_replace(trim(coalesce(p_full_name, '')), '\s+', ' ', 'g'); p public.profiles;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  if exists (select 1 from public.profiles where id = auth.uid() and is_deleted) then raise exception 'ACCOUNT_DELETED'; end if;
  if char_length(v_name) < 2 or char_length(v_name) > 120 or v_name !~ '^[[:alpha:]][[:alpha:] .''-]*$' then
    raise exception 'INVALID_NAME';
  end if;
  update public.profiles
     set first_name = split_part(v_name, ' ', 1),
         last_name  = nullif(substr(v_name, char_length(split_part(v_name, ' ', 1)) + 2), '')
   where id = auth.uid() returning * into p;
  return p;
end $$;

-- ---------- S20 "Update password" row is only for email/password accounts ----------
create or replace function public.my_auth_methods()
returns table (has_password boolean, providers text[])
language sql stable security definer set search_path = public, auth as $$
  select coalesce(u.encrypted_password, '') <> '',
         coalesce(array(select distinct i.provider from auth.identities i where i.user_id = u.id order by 1), '{}')
    from auth.users u where u.id = auth.uid() $$;

-- ---------- S26 blocked users: name, role, avatar ---------------------------
-- Role is the part that person played in the conversation you blocked them from
-- (agent on the lead, owner of the listing, otherwise tenant); falls back to their roles.
drop function if exists public.my_blocked_users();
create function public.my_blocked_users()
returns table (user_id uuid, first_name text, last_initial text, avatar_url text, role text, blocked_at timestamptz)
language sql stable security definer set search_path = public as $$
  select p.id, p.first_name,
         case when coalesce(p.last_name, '') = '' then null else left(p.last_name, 1) || '.' end,
         p.avatar_url,
         coalesce(
           (select case when ld.broker_id = b.blocked_id then 'broker'
                        when li.owner_id = b.blocked_id then 'owner'
                        else 'tenant' end
              from public.threads t
              join public.listings li on li.id = t.listing_id
              left join public.leads ld on ld.id = t.lead_id
             where (t.participant_a, t.participant_b) in ((b.blocker_id, b.blocked_id), (b.blocked_id, b.blocker_id))
             order by t.last_message_at desc nulls last limit 1),
           (select ur.role::text from public.user_roles ur where ur.user_id = b.blocked_id
             order by array_position(array['broker','owner','creator','tenant','admin'], ur.role::text) limit 1),
           'tenant'),
         b.created_at
    from public.blocks b join public.profiles p on p.id = b.blocked_id
   where b.blocker_id = auth.uid() order by b.created_at desc $$;

-- ---------- S24 delete my account -------------------------------------------
-- Soft delete: anonymise the profile, take only *this user's* listings offline, cancel this user's
-- open reservations, leads, creator jobs and scheduled visits, then ban the auth user so they can
-- no longer sign in (GoTrue refuses sign-in and token refresh while banned_until is in the future).
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public, auth as $$
declare v uuid := auth.uid(); r record;
begin
  if v is null then raise exception 'AUTH_REQUIRED'; end if;
  if exists (select 1 from public.profiles where id = v and is_deleted) then return; end if;  -- idempotent

  -- tenant: open visit reservations (and their leads/events)
  for r in select id from public.visit_reservations where tenant_id = v
            and status not in ('UNLOCKED','HANDED_OFF_OFFLINE','CANCELLED') loop
    begin
      perform public.cancel_reservation(r.id);
    exception when others then
      -- inside the unlock window cancel_reservation refuses; close it out directly
      update public.visit_reservations set status = 'CANCELLED' where id = r.id;
      update public.calendar_events set status = 'CANCELLED' where reservation_id = r.id and status in ('DRAFT','SCHEDULED','UNLOCKED');
      update public.lead_attempts set decision = 'EXPIRED' where decision = 'PENDING'
         and lead_id in (select id from public.leads where reservation_id = r.id);
      update public.leads set status = 'CANCELLED', current_attempt_id = null where reservation_id = r.id and status in ('DISPATCHING','UNASSIGNED');
    end;
  end loop;

  -- owner: own published listings go offline (their pipeline closes); open intake requests are cancelled
  for r in select id from public.listings where owner_id = v and status = 'PUBLISHED' loop
    update public.listings set status = 'INACTIVE' where id = r.id;
    perform public.close_listing_pipeline(r.id);
  end loop;
  update public.creator_assignments set decision = 'EXPIRED', responded_at = now()
   where decision = 'PENDING' and request_id in (select id from public.owner_requests where owner_id = v
                                                  and status not in ('PUBLISHED','CANCELLED'));
  update public.owner_requests set status = 'CANCELLED', current_assignment_id = null
   where owner_id = v and status not in ('PUBLISHED','CANCELLED');

  -- agent: pending offers move to the next agent; visits they scheduled but that haven't unlocked are cancelled
  for r in update public.lead_attempts set decision = 'REJECTED', responded_at = now(), reject_reason = 'account deleted'
            where broker_id = v and decision = 'PENDING' returning lead_id loop
    perform public.dispatch_next_attempt(r.lead_id);
  end loop;
  for r in update public.calendar_events e set status = 'CANCELLED'
            where e.broker_id = v and e.status in ('DRAFT','SCHEDULED') and not public.event_unlocked(e)
          returning e.id, e.reservation_id, e.lead_id, e.owner_id, e.tenant_id loop
    if r.reservation_id is not null then
      update public.visit_reservations set status = 'CANCELLED' where id = r.reservation_id
         and status not in ('UNLOCKED','HANDED_OFF_OFFLINE','CANCELLED');
      perform public.notify(r.tenant_id, 'VISIT_CANCELLED', jsonb_build_object('reservation_id', r.reservation_id, 'reason', 'agent_left'));
    end if;
    perform public.notify(r.owner_id, 'VISIT_CANCELLED', jsonb_build_object('event_id', r.id, 'reason', 'agent_left'));
    update public.leads set status = 'CANCELLED' where id = r.lead_id and status = 'ACCEPTED';
  end loop;

  -- creator: pending offers and accepted-but-unsubmitted jobs go to the next creator
  update public.creator_profiles set availability_status = 'UNAVAILABLE' where user_id = v;
  for r in update public.creator_assignments a set decision = 'REJECTED', responded_at = now()
            where a.creator_id = v and (a.decision = 'PENDING' or (a.decision = 'ACCEPTED' and a.submitted_at is null))
              and exists (select 1 from public.owner_requests o where o.id = a.request_id and o.status not in ('PUBLISHED','CANCELLED'))
          returning a.request_id loop
    update public.owner_requests set status = 'DISPATCHING', current_assignment_id = null where id = r.request_id;
    perform public.dispatch_creator(r.request_id);
  end loop;

  -- personal data
  delete from public.favourites where user_id = v;
  delete from public.blocks where blocker_id = v;
  delete from public.notifications where user_id = v;
  update public.notification_prefs set messages_whatsapp = false, updates_whatsapp = false, updates_email = false where user_id = v;
  update public.profiles set is_deleted = true, first_name = 'Deleted user', last_name = null,
         phone = null, email = null, email_verified = false, phone_verified = false,
         avatar_url = null, date_of_birth = null where id = v;

  -- sign-in: ban the auth user and end every session. The trigger below keeps the anonymised
  -- profile from being re-filled with the auth email/phone.
  update auth.users set banned_until = now() + interval '100 years', raw_user_meta_data = '{}'::jsonb, updated_at = now() where id = v;
  delete from auth.refresh_tokens where user_id = v::text;
  delete from auth.sessions where user_id = v;
end $$;

-- Contact sync from auth must not resurrect a deleted user's email/phone.
create or replace function public.handle_user_contact_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.profiles set
    email = new.email, email_verified = new.email_confirmed_at is not null,
    phone = new.phone, phone_verified = new.phone_confirmed_at is not null
  where id = new.id and not is_deleted;
  return new;
end $$;


-- ---------- chat with a deleted account: read-only ----------
drop function if exists public.my_threads();
create function public.my_threads()
returns table (thread_id uuid, listing_id uuid, listing_title text, listing_status public.listing_status,
               cover_path text, counterpart_id uuid, counterpart_first_name text, counterpart_last_initial text,
               counterpart_avatar text, counterpart_role text, last_message text, last_message_at timestamptz,
               unread_count int, blocked boolean, blocked_by_me boolean, unlocked boolean, counterpart_deleted boolean)
language sql stable security definer set search_path = public as $$
  select t.id, li.id, li.title, li.status,
         (select m.storage_path from public.listing_media m where m.listing_id = li.id and m.media_type = 'PHOTO'
           order by m.scope, m.sort_order limit 1),
         o.id,
         case when mk.masked then 'Tenant' else o.first_name end,
         case when mk.masked or coalesce(o.last_name, '') = '' then null else left(o.last_name, 1) || '.' end,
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
         public.thread_unlocked(t.id),
         o.is_deleted
    from public.threads t
    join public.listings li on li.id = t.listing_id
    join public.profiles o on o.id = case when t.participant_a = auth.uid() then t.participant_b else t.participant_a end
    cross join lateral (select t.lead_id is not null
                          and exists (select 1 from public.leads l where l.id = t.lead_id and l.broker_id = auth.uid() and l.lead_type = 'TENANT_LEAD')
                          and not public.tenant_unlocked_for_broker(t.lead_id, auth.uid()) as masked) mk
   where auth.uid() in (t.participant_a, t.participant_b)
   order by coalesce(t.last_message_at, t.created_at) desc $$;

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
  if exists (select 1 from public.profiles where id in (t.participant_a, t.participant_b) and id <> new.sender_id and is_deleted) then
    raise exception 'RECIPIENT_DELETED'; end if;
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

-- ---------- in-app notification list (bell) ---------------------------------
-- Rows are already readable under RLS (notifications_self); this RPC adds the unread count
-- and hides chat notifications (the Messages drawer shows those).
create or replace function public.my_notification_summary()
returns table (unread int)
language sql stable security definer set search_path = public as $$
  select count(*)::int from public.notifications
   where user_id = auth.uid() and read_at is null and type <> 'NEW_MESSAGE' $$;

-- ---------- privileges ----------
do $$
declare f text;
begin
  foreach f in array array[
    'public.update_legal_name(text)', 'public.my_auth_methods()', 'public.my_blocked_users()',
    'public.delete_my_account()', 'public.my_notification_summary()', 'public.mark_notifications_read(uuid[])',
    'public.my_threads()'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke execute on function public.handle_user_contact_update() from public, anon, authenticated;
revoke execute on function public.messages_before_insert() from public, anon, authenticated;
