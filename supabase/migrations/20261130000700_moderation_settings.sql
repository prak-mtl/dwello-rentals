-- =============================================================================
-- Dwello · 0700 moderation (block/report, S17/S18/S26) + account settings (S20–S25)
-- =============================================================================

create table public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references auth.users(id) on delete cascade,
  thread_id uuid references public.threads(id) on delete set null,
  listing_id uuid references public.listings(id) on delete set null,
  reported_user_id uuid references auth.users(id) on delete set null,
  reason public.report_reason not null,
  details text check (details is null or length(details) <= 2000),
  status public.report_status not null default 'OPEN',
  reviewed_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (thread_id is not null or listing_id is not null or reported_user_id is not null)
);
create trigger reports_touch before update on public.reports
  for each row execute function public.touch_updated_at();
create trigger blocks_touch before update on public.blocks
  for each row execute function public.touch_updated_at();

create or replace function public.block_user(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  if p_user = auth.uid() then raise exception 'CANNOT_BLOCK_SELF'; end if;
  insert into public.blocks(blocker_id, blocked_id) values (auth.uid(), p_user) on conflict do nothing;
end $$;

create or replace function public.unblock_user(p_user uuid) returns void
language sql security definer set search_path = public as $$
  delete from public.blocks where blocker_id = auth.uid() and blocked_id = p_user $$;

create or replace function public.my_blocked_users()
returns table (user_id uuid, first_name text, last_initial text, avatar_url text, blocked_at timestamptz)
language sql stable security definer set search_path = public as $$
  select p.id, p.first_name, left(coalesce(p.last_name,''),1) || '.', p.avatar_url, b.created_at
    from public.blocks b join public.profiles p on p.id = b.blocked_id
   where b.blocker_id = auth.uid() order by b.created_at desc $$;

create or replace function public.submit_report(p_reason public.report_reason, p_details text default null,
  p_thread uuid default null, p_listing uuid default null, p_reported_user uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_user uuid := p_reported_user;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  if p_thread is not null then
    if not public.is_thread_participant(p_thread) then raise exception 'NOT_FOUND'; end if;
    select case when participant_a = auth.uid() then participant_b else participant_a end, listing_id
      into v_user, p_listing from public.threads where id = p_thread;
  end if;
  insert into public.reports(reporter_id, thread_id, listing_id, reported_user_id, reason, details)
  values (auth.uid(), p_thread, p_listing, v_user, p_reason, nullif(trim(p_details), ''))
  returning id into v_id;
  perform public.notify_admins('REPORT_SUBMITTED', jsonb_build_object('report_id', v_id, 'reason', p_reason));
  return v_id;
end $$;

create or replace function public.admin_set_report_status(p_report uuid, p_status public.report_status)
returns void language plpgsql security definer set search_path = public as $$
declare v uuid := public.require_role('admin');
begin
  update public.reports set status = p_status, reviewed_by = v where id = p_report;
end $$;

-- S24 Delete my account: soft delete, cancel in-flight work, scrub PII.
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public as $$
declare v uuid := auth.uid(); r record;
begin
  if v is null then raise exception 'AUTH_REQUIRED'; end if;
  for r in select id from public.visit_reservations where tenant_id = v
            and status not in ('UNLOCKED','HANDED_OFF_OFFLINE','CANCELLED') loop
    perform public.cancel_reservation(r.id);
  end loop;
  for r in select id from public.listings where owner_id = v and status = 'PUBLISHED' loop
    update public.listings set status = 'INACTIVE' where id = r.id;
    perform public.close_listing_pipeline(r.id);
  end loop;
  update public.lead_attempts set decision = 'REJECTED', responded_at = now(), reject_reason = 'account deleted'
   where broker_id = v and decision = 'PENDING';
  for r in select lead_id from public.lead_attempts where broker_id = v and reject_reason = 'account deleted'
            and responded_at > now() - interval '1 minute' loop
    perform public.dispatch_next_attempt(r.lead_id);
  end loop;
  update public.creator_profiles set availability_status = 'UNAVAILABLE' where user_id = v;
  update public.profiles set is_deleted = true, first_name = 'Deleted', last_name = 'user',
         phone = null, email = null, avatar_url = null, date_of_birth = null where id = v;
end $$;

alter table public.reports enable row level security;
create policy blocks_self_read on public.blocks for select using (blocker_id = auth.uid());
create policy reports_read on public.reports for select using (reporter_id = auth.uid() or public.is_admin());
revoke insert, update, delete on public.reports from anon, authenticated;
