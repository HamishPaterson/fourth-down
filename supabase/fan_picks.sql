-- Your picks: each approved user picks a winner for any game before kickoff. The Results page
-- grades them against Fourth Down's pick and the bookmakers' favourite on the same games.
-- Run once in the Supabase SQL editor. Safe to re-run (re-run it to add "Lock picks now").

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

-- Picks lock at kickoff. The kickoff comes from Fourth Down's saved prediction for that game,
-- never from the browser, and a game without a saved prediction can't be picked.
create or replace function public.fan_picks_before_kickoff()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  game_kickoff timestamptz;
begin
  select min(kickoff) into game_kickoff
  from public.prediction_snapshots
  where season = new.season and week = new.week
    and away_code = new.away_code and home_code = new.home_code;
  if game_kickoff is null then
    raise exception 'No Fourth Down prediction for this game';
  end if;
  if now() >= game_kickoff then
    raise exception 'Picks lock at kickoff';
  end if;
  if tg_op = 'UPDATE' and now() >= old.kickoff then
    raise exception 'Picks lock at kickoff';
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
  new.kickoff := game_kickoff;
  new.user_id := auth.uid();
  return new;
end;
$$;

drop trigger if exists fan_picks_before_kickoff on public.fan_picks;
create trigger fan_picks_before_kickoff
  before insert or update on public.fan_picks
  for each row execute function public.fan_picks_before_kickoff();

-- Approved users read and change only their own picks.
drop policy if exists "own picks read" on public.fan_picks;
create policy "own picks read" on public.fan_picks
  for select to authenticated using (user_id = auth.uid());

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

-- Deleting a pick is allowed only before kickoff (clearing a choice), and never once locked.
drop policy if exists "own picks delete" on public.fan_picks;
create policy "own picks delete" on public.fan_picks
  for delete to authenticated using (user_id = auth.uid() and now() < kickoff and locked_at is null);

grant select, insert, update, delete on public.fan_picks to authenticated;
