-- BaseRace: run once in Supabase > SQL Editor > New query.

-- Every tap on either phone is one row. Both phones rebuild the scoreboard from these.
create table if not exists public.baserace_events (
  id          uuid primary key,
  race_code   text not null check (race_code ~ '^[A-Z0-9]{4}$'),
  ev          jsonb not null,
  created_at  timestamptz not null default now()
);
create index if not exists baserace_events_code_idx on public.baserace_events (race_code, created_at);

-- One row per runner per finished heat, for history and stats.
create table if not exists public.baserace_results (
  race_code      text not null,
  heat_id        text not null,
  team_index     int  not null,
  team_name      text not null,
  start_base     text not null,
  runner_order   int  not null,
  player         text not null,
  split_ms       int  not null,
  team_total_ms  int,
  won            boolean,
  saved_at       timestamptz not null default now(),
  primary key (race_code, heat_id, team_index, runner_order)
);

-- Database clock, so both phones agree on time even if their own clocks differ.
create or replace function public.baserace_now() returns double precision
language sql stable as $$ select extract(epoch from clock_timestamp()) * 1000 $$;
grant execute on function public.baserace_now() to anon;

-- Anyone with the app can read and add rows, but not change or delete them.
alter table public.baserace_events  enable row level security;
alter table public.baserace_results enable row level security;
drop policy if exists "read events"   on public.baserace_events;
drop policy if exists "add events"    on public.baserace_events;
drop policy if exists "read results"  on public.baserace_results;
drop policy if exists "add results"   on public.baserace_results;
create policy "read events"  on public.baserace_events  for select to anon using (true);
create policy "add events"   on public.baserace_events  for insert to anon with check (true);
create policy "read results" on public.baserace_results for select to anon using (true);
create policy "add results"  on public.baserace_results for insert to anon with check (true);
grant select, insert on public.baserace_events, public.baserace_results to anon;

-- Turn on live updates for the events table.
do $$ begin
  alter publication supabase_realtime add table public.baserace_events;
exception when duplicate_object then null; end $$;

-- Handy query: each player's best and average split across all races.
-- select player, count(*) laps, min(split_ms)/1000.0 best_s, round(avg(split_ms)/1000.0, 2) avg_s
-- from baserace_results group by player order by best_s;
