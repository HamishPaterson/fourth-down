-- Shared cache for data-feed answers (api-lib/serverCache.js): schedules, standings, team stats and
-- the like, so every server instance shares one provider call instead of each page view making its
-- own. Server only: row-level security is on with no policies, and signed-in users and visitors
-- have no access; the server's own key bypasses it. Nothing here is personal or permanent: any
-- row can be deleted at any time and is simply fetched again.
-- Run once in the Supabase SQL editor. Safe to re-run.

create table if not exists public.server_cache (
  key text primary key,
  value jsonb not null,
  cached_at timestamptz not null default now()
);

alter table public.server_cache enable row level security;
revoke all on public.server_cache from public, anon, authenticated;

-- Each answer overwrites its own row, so the table stays small (a few hundred rows a season).
