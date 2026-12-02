-- Leaderboard: approved users who choose a nickname are ranked by how many winners they picked
-- right (supabase/fan_picks.sql), for the season or one week. Nobody can read anyone else's picks;
-- the ranking comes from one function that returns only nicknames and totals.
-- From Week 13 (the first week of picks), every player plays every game: a game you didn't pick
-- before the week locked counts as the home team (owner's rule, 2 Dec 2026). Nothing is written
-- into anyone's picks; the home team is applied when scoring.
-- Run once in the Supabase SQL editor, after fan_picks.sql. Safe to re-run.

create table if not exists public.player_names (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  nickname text not null check (char_length(btrim(nickname)) between 2 and 20 and nickname ~ '^[A-Za-z0-9][A-Za-z0-9 _.''-]*$'),
  updated_at timestamptz not null default now()
);
-- One person per nickname, ignoring capitals.
create unique index if not exists player_names_nickname_unique on public.player_names (lower(btrim(nickname)));

alter table public.player_names enable row level security;

create or replace function public.player_names_tidy()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.nickname := regexp_replace(btrim(new.nickname), '\s+', ' ', 'g');
  new.user_id := auth.uid();
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists player_names_tidy on public.player_names;
create trigger player_names_tidy
  before insert or update on public.player_names
  for each row execute function public.player_names_tidy();

drop policy if exists "own name read" on public.player_names;
create policy "own name read" on public.player_names
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "own name insert" on public.player_names;
create policy "own name insert" on public.player_names
  for insert to authenticated with check (
    user_id = auth.uid()
    and exists (select 1 from public.app_users where app_users.user_id = auth.uid() and app_users.approved = true)
  );

drop policy if exists "own name update" on public.player_names;
create policy "own name update" on public.player_names
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- A nickname is compulsory for anyone who picks (owner's rule, 2 Dec 2026), so it can be changed
-- but not removed.
drop policy if exists "own name delete" on public.player_names;
revoke delete on public.player_names from authenticated;
grant select, insert, update on public.player_names to authenticated;

-- Picks need a nickname first, so everyone who picks is on the leaderboard. These replace the
-- insert and update rules in fan_picks.sql: always run this file after it.
drop policy if exists "own picks insert" on public.fan_picks;
create policy "own picks insert" on public.fan_picks
  for insert to authenticated with check (
    user_id = auth.uid()
    and exists (select 1 from public.app_users where app_users.user_id = auth.uid() and app_users.approved = true)
    and exists (select 1 from public.player_names where player_names.user_id = auth.uid())
  );

drop policy if exists "own picks update" on public.fan_picks;
create policy "own picks update" on public.fan_picks
  for update to authenticated using (user_id = auth.uid()) with check (
    user_id = auth.uid()
    and exists (select 1 from public.app_users where app_users.user_id = auth.uid() and app_users.approved = true)
    and exists (select 1 from public.player_names where player_names.user_id = auth.uid())
  );

-- The leaderboard. p_week null = the whole season. Rows: kind 'player' (nickname, is_me) and the
-- benchmarks 'fourth-down' and 'bookies' over the same finished games. Ties share a rank.
drop function if exists public.fourth_down_leaderboard(integer, integer);
create function public.fourth_down_leaderboard(p_season integer, p_week integer default null)
returns table (kind text, nickname text, is_me boolean, correct integer, picked integer, rank integer)
language sql
stable
security definer
set search_path = public
as $$
  with allowed as (
    select exists (select 1 from public.app_users where app_users.user_id = auth.uid() and app_users.approved = true) as ok
  ),
  -- One row per game. A few Week 1 games are also saved as an old backfill with home and away
  -- swapped, so the pair of teams identifies the game; the real one (earliest kickoff) is kept.
  finished as (
    select distinct on (season, week, least(away_code, home_code), greatest(away_code, home_code))
      season, week, away_code, home_code, actual_winner, fourth_down_correct,
      -- The bookies' pick; with no moneyline saved, the spread favourite (home line negative = home).
      coalesce(upper(market_pick), case when market_spread < 0 then home_code when market_spread > 0 then away_code end) as favourite
    from public.prediction_snapshots
    where season = p_season and (p_week is null or week = p_week) and actual_winner is not null
      and actual_winner <> 'TIE' -- a tie counts for nobody
    order by season, week, least(away_code, home_code), greatest(away_code, home_code), kickoff, graded_at desc nulls last
  ),
  -- From Week 13 every player with a nickname plays every finished game: a game they didn't pick
  -- counts as the home team. Before Week 13 only games actually picked count.
  scored as (
    select n.user_id, coalesce(p.pick, f.home_code) as pick, f.actual_winner
    from public.player_names n
    join finished f on f.week >= 13 or exists (
      select 1 from public.fan_picks q where q.user_id = n.user_id and q.season = f.season and q.week = f.week
        and q.away_code = f.away_code and q.home_code = f.home_code)
    left join public.fan_picks p on p.user_id = n.user_id and p.season = f.season and p.week = f.week
      and p.away_code = f.away_code and p.home_code = f.home_code
  ),
  -- Everyone with a nickname is listed, even before any games finish (picked 0, no rank yet), so
  -- the board isn't empty early in a week.
  players as (
    select n.nickname, n.user_id = auth.uid() as is_me,
      count(s.user_id) filter (where s.pick = s.actual_winner)::integer as correct, count(s.user_id)::integer as picked
    from public.player_names n
    left join scored s on s.user_id = n.user_id
    group by n.user_id, n.nickname
  ),
  ranked as (
    select 'player'::text as kind, nickname, is_me, correct, picked,
      case when picked > 0 then (rank() over (partition by picked > 0 order by correct desc, picked - correct asc))::integer end as rank
    from players
    union all
    select 'fourth-down', 'Fourth Down', false, count(*) filter (where fourth_down_correct)::integer,
      count(*) filter (where fourth_down_correct is not null)::integer, null from finished
    union all
    select 'bookies', 'Bookies'' favourite', false, count(*) filter (where favourite = actual_winner)::integer,
      count(*) filter (where favourite is not null)::integer, null from finished
  )
  select ranked.* from ranked, allowed where allowed.ok
  order by ranked.rank nulls last, ranked.nickname;
$$;

revoke all on function public.fourth_down_leaderboard(integer, integer) from public, anon;
grant execute on function public.fourth_down_leaderboard(integer, integer) to authenticated;

-- Another player's picks for one week (tap a nickname on the leaderboard). Locked for locked
-- (owner's rule, 2 Dec 2026): you see anyone's picks only once you've locked all your own picks for
-- that week, and then only the picks they have locked too. A pick they haven't locked stays hidden,
-- even after the week locks at its first kickoff. Your own picks always show, and once the week
-- locks, from Week 13, a game you didn't pick shows as the home team (defaulted = true), as it's
-- scored. Only players with a nickname can be viewed.
drop function if exists public.fourth_down_player_picks(text, integer, integer);
create function public.fourth_down_player_picks(p_nickname text, p_season integer, p_week integer)
returns table (away_code text, home_code text, kickoff timestamptz, pick text, hidden boolean, locked boolean,
  defaulted boolean, actual_winner text, can_view boolean)
language sql
stable
security definer
set search_path = public
as $$
  with allowed as (
    select exists (select 1 from public.app_users where app_users.user_id = auth.uid() and app_users.approved = true) as ok
  ),
  player as (
    select user_id from public.player_names where lower(nickname) = lower(btrim(p_nickname))
  ),
  games as (
    select distinct on (away_code, home_code) away_code, home_code, kickoff, actual_winner
    from public.prediction_snapshots
    where season = p_season and week = p_week
    order by away_code, home_code, graded_at desc nulls last, kickoff
  ),
  week_lock as (
    select coalesce(now() >= (select min(kickoff) from public.prediction_snapshots where season = p_season and week = p_week), false) as passed
  ),
  viewer as (
    select (select user_id from player) = auth.uid() as is_self,
      (select user_id from player) = auth.uid()
      or not exists (
        select 1 from games g
        where not exists (
          select 1 from public.fan_picks v
          where v.user_id = auth.uid() and v.season = p_season and v.week = p_week
            and v.away_code = g.away_code and v.home_code = g.home_code and v.locked_at is not null))
      as can_view
    from week_lock
  ),
  picks as (
    select f.* from public.fan_picks f, player
    where f.user_id = player.user_id and f.season = p_season and f.week = p_week
  )
  select g.away_code, g.home_code, g.kickoff,
    case when viewer.is_self then coalesce(p.pick, case when week_lock.passed and p_week >= 13 then g.home_code end)
         when viewer.can_view and p.locked_at is not null then p.pick end as pick,
    p.pick is not null and not viewer.is_self and not (viewer.can_view and p.locked_at is not null) as hidden,
    p.locked_at is not null or week_lock.passed as locked,
    viewer.is_self and p.pick is null and week_lock.passed and p_week >= 13 as defaulted,
    g.actual_winner,
    viewer.can_view
  from games g
  cross join week_lock
  cross join viewer
  cross join allowed
  left join picks p on p.away_code = g.away_code and p.home_code = g.home_code
  where allowed.ok and exists (select 1 from player)
  order by g.kickoff, g.away_code;
$$;

revoke all on function public.fourth_down_player_picks(text, integer, integer) from public, anon;
grant execute on function public.fourth_down_player_picks(text, integer, integer) to authenticated;
