-- Leaderboard: approved users who choose a nickname are ranked by how many winners they picked
-- right (supabase/fan_picks.sql), for the season or one week. Nobody can read anyone else's picks;
-- the ranking comes from one function that returns only nicknames and totals.
-- A game you didn't pick, in a week you played, counts as the bookies' favourite (owner's rule,
-- 2 Dec 2026). Nothing is written into anyone's picks; the favourite is applied when scoring.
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

-- Removing your nickname takes you off the leaderboard (your picks are kept).
drop policy if exists "own name delete" on public.player_names;
create policy "own name delete" on public.player_names
  for delete to authenticated using (user_id = auth.uid());

grant select, insert, update, delete on public.player_names to authenticated;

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
  finished as (
    select distinct on (season, week, away_code, home_code)
      season, week, away_code, home_code, actual_winner, upper(market_pick) as favourite, fourth_down_correct, market_correct
    from public.prediction_snapshots
    where season = p_season and (p_week is null or week = p_week) and actual_winner is not null
      and actual_winner <> 'TIE' -- a tie counts for nobody
    order by season, week, away_code, home_code, graded_at desc nulls last
  ),
  -- Anyone who picked at least one game in a week plays every game that week: a game they
  -- didn't pick counts as the bookies' favourite (or a miss when there was no favourite).
  playing as (
    select distinct p.user_id, p.season, p.week
    from public.fan_picks p
    join public.player_names n on n.user_id = p.user_id
    where p.season = p_season and (p_week is null or p.week = p_week)
  ),
  scored as (
    select w.user_id, coalesce(p.pick, f.favourite) as pick, f.actual_winner
    from playing w
    join finished f on f.season = w.season and f.week = w.week
    left join public.fan_picks p on p.user_id = w.user_id and p.season = f.season and p.week = f.week
      and p.away_code = f.away_code and p.home_code = f.home_code
  ),
  players as (
    select n.nickname, n.user_id = auth.uid() as is_me,
      count(*) filter (where s.pick = s.actual_winner)::integer as correct, count(*)::integer as picked
    from scored s
    join public.player_names n on n.user_id = s.user_id
    group by n.user_id, n.nickname
  ),
  ranked as (
    select 'player'::text as kind, nickname, is_me, correct, picked,
      (rank() over (order by correct desc, picked - correct asc))::integer as rank
    from players
    union all
    select 'fourth-down', 'Fourth Down', false, count(*) filter (where fourth_down_correct)::integer,
      count(*) filter (where fourth_down_correct is not null)::integer, null from finished
    union all
    select 'bookies', 'Bookies'' favourite', false, count(*) filter (where market_correct)::integer,
      count(*) filter (where market_correct is not null)::integer, null from finished
  )
  select ranked.* from ranked, allowed where allowed.ok
  order by ranked.rank nulls last, ranked.nickname;
$$;

revoke all on function public.fourth_down_leaderboard(integer, integer) from public, anon;
grant execute on function public.fourth_down_leaderboard(integer, integer) to authenticated;

-- Another player's picks for one week (tap a nickname on the leaderboard). A pick is shown only
-- once it's locked in or its game has kicked off; before that it comes back hidden (pick null), so
-- nobody can copy picks that can still change. After kickoff, a game they didn't pick in a week they
-- played shows as the bookies' favourite, as it's scored. Only players with a nickname can be viewed.
drop function if exists public.fourth_down_player_picks(text, integer, integer);
create function public.fourth_down_player_picks(p_nickname text, p_season integer, p_week integer)
returns table (away_code text, home_code text, kickoff timestamptz, pick text, hidden boolean, favourite boolean, actual_winner text)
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
    select distinct on (away_code, home_code) away_code, home_code, kickoff, upper(market_pick) as favourite, actual_winner
    from public.prediction_snapshots
    where season = p_season and week = p_week
    order by away_code, home_code, graded_at desc nulls last, kickoff
  ),
  picks as (
    select f.* from public.fan_picks f, player
    where f.user_id = player.user_id and f.season = p_season and f.week = p_week
  ),
  played as (select exists (select 1 from picks) as yes)
  select g.away_code, g.home_code, g.kickoff,
    case when p.pick is not null and (p.locked_at is not null or now() >= g.kickoff) then p.pick
         when p.pick is null and now() >= g.kickoff and played.yes then g.favourite end as pick,
    p.pick is not null and p.locked_at is null and now() < g.kickoff as hidden,
    p.pick is null and now() >= g.kickoff and played.yes and g.favourite is not null as favourite,
    g.actual_winner
  from games g
  cross join played
  cross join allowed
  left join picks p on p.away_code = g.away_code and p.home_code = g.home_code
  where allowed.ok and exists (select 1 from player)
  order by g.kickoff, g.away_code;
$$;

revoke all on function public.fourth_down_player_picks(text, integer, integer) from public, anon;
grant execute on function public.fourth_down_player_picks(text, integer, integer) to authenticated;
