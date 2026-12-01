-- Price history and closing prices for head to head, line and total (api-lib/oddsHistory.js).
-- Run once in the Supabase SQL editor before setting ODDS_HISTORY_ENABLED=true.
-- Server-only, like the other odds tables: the browser never reads these directly.

create table if not exists public.odds_price_history (
  id bigint generated always as identity primary key,
  season integer not null,
  week integer not null check (week between 1 and 22),
  game_key text not null,
  away_code text not null,
  home_code text not null,
  kickoff timestamptz not null,
  market text not null check (market in ('moneyline', 'spread', 'total')),
  side text not null check (side in ('home', 'away', 'over', 'under')),
  line numeric,
  best_decimal numeric not null check (best_decimal > 1),
  best_book text,
  median_decimal numeric not null check (median_decimal > 1),
  books integer not null default 0,
  captured_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists odds_price_history_game
  on public.odds_price_history (season, game_key, market, side, captured_at);

create table if not exists public.odds_closing_prices (
  season integer not null,
  week integer not null check (week between 1 and 22),
  game_key text not null,
  away_code text not null,
  home_code text not null,
  kickoff timestamptz not null,
  market text not null check (market in ('moneyline', 'spread', 'total')),
  side text not null check (side in ('home', 'away', 'over', 'under')),
  line numeric,
  best_decimal numeric not null check (best_decimal > 1),
  best_book text,
  median_decimal numeric not null check (median_decimal > 1),
  books integer not null default 0,
  captured_at timestamptz not null,
  minutes_before integer,
  updated_at timestamptz not null default now(),
  constraint odds_closing_prices_pkey primary key (season, game_key, market, side)
);

alter table public.odds_price_history enable row level security;
alter table public.odds_closing_prices enable row level security;

revoke all on table public.odds_price_history from anon, authenticated, service_role;
revoke all on table public.odds_closing_prices from anon, authenticated, service_role;
grant select, insert on table public.odds_price_history to service_role;
grant select, insert, update on table public.odds_closing_prices to service_role;

drop policy if exists "odds_price_history_service_role_select" on public.odds_price_history;
drop policy if exists "odds_price_history_service_role_insert" on public.odds_price_history;
create policy "odds_price_history_service_role_select"
  on public.odds_price_history for select to service_role using (true);
create policy "odds_price_history_service_role_insert"
  on public.odds_price_history for insert to service_role with check (true);

drop policy if exists "odds_closing_prices_service_role_select" on public.odds_closing_prices;
drop policy if exists "odds_closing_prices_service_role_insert" on public.odds_closing_prices;
drop policy if exists "odds_closing_prices_service_role_update" on public.odds_closing_prices;
create policy "odds_closing_prices_service_role_select"
  on public.odds_closing_prices for select to service_role using (true);
create policy "odds_closing_prices_service_role_insert"
  on public.odds_closing_prices for insert to service_role with check (true);
create policy "odds_closing_prices_service_role_update"
  on public.odds_closing_prices for update to service_role using (true) with check (true);
