-- =============================================================================
-- Dwello · 0900 privileges hardening, realtime
-- Internal functions must not be callable through PostgREST. Supabase grants
-- EXECUTE to anon/authenticated by default, so revoke explicitly.
-- =============================================================================
do $$
declare f text;
begin
  foreach f in array array[
    'public.notify(uuid,text,jsonb)', 'public.notify_admins(text,jsonb)',
    'public.dispatch_creator(uuid)', 'public.refresh_creator_checklist(uuid)', 'public.assignment_for_listing(uuid)',
    'public.broker_metrics(uuid)', 'public.refresh_broker_metrics(uuid)', 'public.lead_counterparty(uuid)',
    'public.dispatch_next_attempt(uuid)', 'public.create_lead(uuid,public.lead_type,uuid)', 'public.accept_result(uuid)',
    'public.expire_and_advance()', 'public.expire_creator_assignments()', 'public.process_calendar()',
    'public.unlock_event(uuid)', 'public.close_listing_pipeline(uuid)', 'public.visitor_summary(uuid,uuid)',
    'public.handle_new_user()', 'public.handle_user_contact_update()', 'public.messages_before_insert()',
    'public.on_media_change()', 'public.set_unlock_at()', 'public.touch_updated_at()'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
end $$;

-- Anonymous visitors can browse; every mutating RPC requires a signed-in user.
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f'
              and p.proname not in ('server_now','cfg','get_listing_agent','can_see_listing','is_admin','has_role',
                                    'is_draft_creator','lead_token_cost','event_host','mask_contact','validate_visit_slot')
  loop
    execute format('revoke execute on function %s from anon', r.sig);
  end loop;
end $$;

-- Realtime: lead inbox, chat, calendar, notifications
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.messages, public.notifications,
      public.lead_attempts, public.calendar_events, public.creator_assignments, public.visit_reservations;
  end if;
end $$;
alter table public.notifications add column emailed_at timestamptz;

-- Used by the send-notifications edge function (service role only). Claims rows atomically.
create or replace function public.claim_notifications_for_email(p_limit int default 100)
returns table (id uuid, type text, payload jsonb, email text, updates_email boolean)
language sql security definer set search_path = public as $$
  with c as (
    update public.notifications n set emailed_at = now()
     where n.id in (select id from public.notifications where emailed_at is null
                     and created_at > now() - interval '1 day' order by created_at limit p_limit
                     for update skip locked)
    returning n.id, n.type, n.payload, n.user_id)
  select c.id, c.type, c.payload, p.email, coalesce(np.updates_email, false)
    from c join public.profiles p on p.id = c.user_id
    left join public.notification_prefs np on np.user_id = c.user_id
   where not p.is_deleted $$;
revoke execute on function public.claim_notifications_for_email(int) from public, anon, authenticated;
