-- =============================================================================
-- Dwello · 1800 follow-ups to 1700 (found while writing docs/design)
-- =============================================================================

-- ---------- is_blocked_between(a, b) disclosed block relations for any two users ----------
-- 1700 kept it executable by anon/authenticated, but every caller is a SECURITY DEFINER function
-- (dispatch, reserve_visit, my_threads, messages trigger, contact gate) and no RLS policy uses it.
revoke execute on function public.is_blocked_between(uuid, uuid) from public, anon, authenticated;

-- ---------- every path that cancels an owner request closes the creator's work ----------
-- 1700 did this inside cancel_owner_request only; delete_my_account (owner) cancels requests with a
-- direct UPDATE, leaving the draft DRAFT and the accepted creator un-notified. A trigger covers both.
create or replace function public.on_request_cancelled() returns trigger
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  update public.listings set status = 'INACTIVE' where request_id = new.id and status = 'DRAFT';
  for a in select creator_id from public.creator_assignments
            where request_id = new.id and decision = 'ACCEPTED' and submitted_at is null loop
    perform public.notify(a.creator_id, 'REQUEST_CANCELLED', jsonb_build_object('request_id', new.id, 'locality', new.locality));
  end loop;
  return new;
end $$;
create trigger owner_requests_cancelled after update of status on public.owner_requests
  for each row when (old.status is distinct from 'CANCELLED' and new.status = 'CANCELLED')
  execute function public.on_request_cancelled();
revoke execute on function public.on_request_cancelled() from public, anon, authenticated;

-- cancel_owner_request now leaves the draft/notification work to the trigger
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
  update public.owner_requests set status = 'CANCELLED', current_assignment_id = null where id = r.id;
end $$;

-- ---------- reinstating an agent from the Agents table also lifts a reports-queue suspension ----------
-- Before: admin_suspend_user sets profiles.suspended_at + broker_profiles.suspended; reinstating via
-- admin_set_broker_suspended(false) cleared only the broker flag, so dispatch offered leads that
-- accept_lead then refused (ACCOUNT_SUSPENDED), and each expiry hurt the agent's metrics.
create or replace function public.admin_set_broker_suspended(p_broker uuid, p_suspended boolean)
returns void language plpgsql security definer set search_path = public as $$
declare a record;
begin
  perform public.require_role('admin');
  update public.broker_profiles set suspended = p_suspended where user_id = p_broker;
  if not found then raise exception 'NOT_FOUND'; end if;
  if p_suspended then
    for a in select la.id, la.lead_id from public.lead_attempts la where la.broker_id = p_broker and la.decision = 'PENDING' for update loop
      update public.lead_attempts set decision = 'REJECTED', responded_at = now(), reject_reason = 'agent suspended' where id = a.id;
      perform public.dispatch_next_attempt(a.lead_id);
    end loop;
  else
    update public.profiles set suspended_at = null where id = p_broker;
  end if;
end $$;
