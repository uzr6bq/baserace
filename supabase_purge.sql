-- BaseRace: permanently purge races 7 days after they are deleted in the app.
-- Run once in Supabase > SQL Editor > New query. Safe to run again.

-- 1. Turn on the scheduler (Supabase Cron).
create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;

-- 2. The purge itself. A race counts as deleted when its most recent
--    'archive' event says archived = true (Restore adds archived = false).
create or replace function public.baserace_purge_deleted(keep_days int default 7)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  purged int;
begin
  with latest as (
    select distinct on (race_code) race_code, (ev->>'archived')::boolean as archived, created_at
    from baserace_events
    where ev->>'type' = 'archive'
    order by race_code, created_at desc
  ), doomed as (
    select race_code from latest
    where archived and created_at < now() - make_interval(days => keep_days)
  ), del_results as (
    delete from baserace_results r using doomed d where r.race_code = d.race_code
  ), del_events as (
    delete from baserace_events e using doomed d where e.race_code = d.race_code
    returning e.race_code
  )
  select count(distinct race_code) into purged from del_events;
  return purged;
end;
$$;
-- Only the database owner / cron may run it; the app can't.
revoke all on function public.baserace_purge_deleted(int) from public, anon, authenticated;

-- 3. Run it every night at 3:00 AM UTC (10 or 11 PM Eastern).
select cron.unschedule('baserace-purge-deleted')
where exists (select 1 from cron.job where jobname = 'baserace-purge-deleted');
select cron.schedule('baserace-purge-deleted', '0 3 * * *', $$ select public.baserace_purge_deleted(7) $$);

-- Check it: select * from cron.job;   Recent runs: select * from cron.job_run_details order by start_time desc limit 5;
-- Run it right now by hand: select public.baserace_purge_deleted(7);
