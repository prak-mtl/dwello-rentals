-- =============================================================================
-- Dwello · 1000 timed jobs (pg_cron). Every job is idempotent and safe to run twice.
-- =============================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('dwello-expire-and-advance', '* * * * *', $$select public.expire_and_advance()$$);
select cron.schedule('dwello-expire-creator-offers', '* * * * *', $$select public.expire_creator_assignments()$$);
-- BR-012: unlock notifications + BR-013 handoff. Access itself is gated by
-- get_counterpart_contact() on now() >= unlock_at, so a late job never delays unlock.
select cron.schedule('dwello-process-calendar', '* * * * *', $$select public.process_calendar()$$);
-- e-mail fan-out for in-app notifications (edge function marks emailed_at; idempotent)
select cron.schedule('dwello-send-notifications', '* * * * *', $$
  select net.http_post(
    url := current_setting('app.settings.functions_url', true) || '/send-notifications',
    headers := jsonb_build_object('Authorization', 'Bearer ' || current_setting('app.settings.service_role_key', true),
                                  'Content-Type', 'application/json'),
    body := '{}'::jsonb)
  where current_setting('app.settings.functions_url', true) is not null
$$);
