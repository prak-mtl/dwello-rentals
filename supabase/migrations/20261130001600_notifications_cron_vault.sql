-- =============================================================================
-- Dwello · 1600 e-mail / WhatsApp fan-out reads its target from Vault.
--
-- 1000_cron read the function URL and key from app.settings.* GUCs, but on Supabase the postgres
-- role can't set custom GUCs (ALTER DATABASE … SET → "permission denied to set parameter"), so the
-- job could never be switched on. Supabase's documented pattern is Vault. The job stays a no-op
-- until both secrets exist; create them once per environment (SQL editor, or psql as postgres):
--
--   select vault.create_secret('http://kong:8000/functions/v1', 'dwello_functions_url');
--       hosted: 'https://<project-ref>.supabase.co/functions/v1'
--   select vault.create_secret('<service_role key>', 'dwello_service_role_key');
--
-- pg_cron upserts by job name, so this replaces the 1000 definition in place.
-- =============================================================================
select cron.schedule('dwello-send-notifications', '* * * * *', $$
  select net.http_post(
    url := rtrim(s.url, '/') || '/send-notifications',
    headers := jsonb_build_object('Authorization', 'Bearer ' || s.key, 'Content-Type', 'application/json'),
    body := '{}'::jsonb)
  from (select (select decrypted_secret from vault.decrypted_secrets where name = 'dwello_functions_url') as url,
               (select decrypted_secret from vault.decrypted_secrets where name = 'dwello_service_role_key') as key) s
  where s.url is not null and s.key is not null
$$);
