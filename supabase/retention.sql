-- Eventrrr Search Privacy Policy (public/privacy.html): search activity is kept 12 months, then deleted automatically.
-- Run once in the Scout IQ project (tlwyhxvytmhpcgrismsz). Daily at 03:23 UTC.
create extension if not exists pg_cron;
select cron.schedule('search-logs-retention', '23 3 * * *', $$
  delete from public.search_actions where created_at < now() - interval '12 months';
  delete from public.search_queries where created_at < now() - interval '12 months';
$$);
