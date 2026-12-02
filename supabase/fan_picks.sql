-- Your picks: each approved user picks a winner for each game. The whole week locks when its first
-- game kicks off (Thursday Night Football), owner's rule from 2 Dec 2026; a game not picked by then
-- counts as the home team (supabase/leaderboard.sql). The Results page grades picks against
-- Fourth Down's pick and the bookmakers' favourite on the same games.
-- Run once in the Supabase SQL editor. Safe to re-run (re-run it after each change here).

create table if not exists public.fan_picks (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  season integer not null,
  week integer not null check (week between 1 and 22),
  away_code text not null,
  home_code text not null,
  pick text not null,
  kickoff timestamptz not null,
  picked_at timestamptz not null default now(),
  primary key (user_id, season, week, away_code, home_code),
  check (pick = away_code or pick = home_code)
);

-- "Lock picks now": once set, the pick can't be changed or cleared, even before kickoff.
alter table public.fan_picks add column if not exists locked_at timestamptz;

alter table public.fan_picks enable row level security;

-- The week locks at its first kickoff. Kickoffs come from Fourth Down's saved predictions, never
-- from the browser, and a game without a saved prediction can't be picked. The row's kickoff
-- column holds the week's lock time (its first kickoff), which the delete rule below also uses.
create or replace function public.fan_picks_before_kickoff()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  week_lock timestamptz;
begin
  if not exists (
    select 1 from public.prediction_snapshots
    where season = new.season and week = new.week and away_code = new.away_code and home_code = new.home_code
  ) then
    raise exception 'No Fourth Down prediction for this game';
  end if;
  select min(kickoff) into week_lock
  from public.prediction_snapshots
  where season = new.season and week = new.week;
  if now() >= week_lock then
    raise exception 'This week''s picks are locked';
  end if;
  if tg_op = 'UPDATE' and now() >= old.kickoff then
    raise exception 'This week''s picks are locked';
  end if;
  if tg_op = 'UPDATE' and old.locked_at is not null then
    raise exception 'You locked this pick';
  end if;
  if tg_op = 'UPDATE' and new.locked_at is not null then
    -- Locking keeps the pick and the time it was made; only the lock time is set.
    if new.pick is distinct from old.pick then
      raise exception 'Lock a pick without changing it';
    end if;
    new.locked_at := now();
    new.picked_at := old.picked_at;
  else
    new.locked_at := null;
    new.picked_at := now();
  end if;
  new.kickoff := week_lock;
  new.user_id := auth.uid();
  return new;
end;
$$;

drop trigger if exists fan_picks_before_kickoff on public.fan_picks;

-- When a week locks: its first saved kickoff. Signed-in users can't read the predictions table
-- directly, so the delete rule below asks this function.
create or replace function public.fan_picks_week_lock(p_season integer, p_week integer)
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  select min(kickoff) from public.prediction_snapshots where season = p_season and week = p_week;
$$;
revoke all on function public.fan_picks_week_lock(integer, integer) from public, anon;
grant execute on function public.fan_picks_week_lock(integer, integer) to authenticated;

-- Picks saved before the whole-week lock held their own game's kickoff: move them to the week's
-- first kickoff (with the trigger off, so locked picks aren't refused).
update public.fan_picks f
set kickoff = w.week_lock
from (select season, week, min(kickoff) as week_lock from public.prediction_snapshots group by season, week) w
where w.season = f.season and w.week = f.week and f.kickoff is distinct from w.week_lock;

create trigger fan_picks_before_kickoff
  before insert or update on public.fan_picks
  for each row execute function public.fan_picks_before_kickoff();

-- Approved users read and change only their own picks.
drop policy if exists "own picks read" on public.fan_picks;
create policy "own picks read" on public.fan_picks
  for select to authenticated using (user_id = auth.uid());

-- leaderboard.sql replaces the insert and update rules to also require a nickname; run it after this file.
drop policy if exists "own picks insert" on public.fan_picks;
create policy "own picks insert" on public.fan_picks
  for insert to authenticated with check (
    user_id = auth.uid()
    and exists (select 1 from public.app_users where app_users.user_id = auth.uid() and app_users.approved = true)
  );

drop policy if exists "own picks update" on public.fan_picks;
create policy "own picks update" on public.fan_picks
  for update to authenticated using (user_id = auth.uid()) with check (
    user_id = auth.uid()
    and exists (select 1 from public.app_users where app_users.user_id = auth.uid() and app_users.approved = true)
  );

-- Deleting a pick is allowed only before the week locks (clearing a choice), and never once locked.
drop policy if exists "own picks delete" on public.fan_picks;
create policy "own picks delete" on public.fan_picks
  for delete to authenticated using (user_id = auth.uid() and now() < kickoff and locked_at is null
    and now() < public.fan_picks_week_lock(season, week));

grant select, insert, update, delete on public.fan_picks to authenticated;
