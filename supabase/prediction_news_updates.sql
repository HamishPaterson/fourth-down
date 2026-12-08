-- Late team news kept beside each saved pick (api-lib/predictionNewsUpdates.js).
-- Run once in the Supabase SQL editor. The saved predictions are never changed by this: after the
-- NFL's later injury reports the server re-runs each game and stores what the model now thinks
-- here, one row per game, replaced on each run. Server-only: the browser never reads it directly.

create table if not exists public.prediction_news_updates (
  season integer not null,
  week integer not null check (week between 1 and 22),
  away_code text not null,
  home_code text not null,
  kickoff timestamptz not null,
  base_generated_at timestamptz not null,
  generated_at timestamptz not null,
  payload jsonb not null,
  primary key (season, week, away_code, home_code)
);

alter table public.prediction_news_updates enable row level security;

drop policy if exists "prediction_news_updates_service_role_select" on public.prediction_news_updates;
drop policy if exists "prediction_news_updates_service_role_insert" on public.prediction_news_updates;
drop policy if exists "prediction_news_updates_service_role_update" on public.prediction_news_updates;
create policy "prediction_news_updates_service_role_select"
  on public.prediction_news_updates for select to service_role using (true);
create policy "prediction_news_updates_service_role_insert"
  on public.prediction_news_updates for insert to service_role with check (true);
create policy "prediction_news_updates_service_role_update"
  on public.prediction_news_updates for update to service_role using (true) with check (true);
