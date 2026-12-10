-- Security tidy-up (10 Dec 2026). Run once in the Supabase SQL editor. Safe to re-run.
-- Changes who can reach the tables directly; it changes and deletes no data.
--
-- The app reads predictions and Multis through its own server, which checks sign-in and approval and
-- uses the service role. These tables could also be read straight from Supabase by anyone holding the
-- public key that ships with the website. That direct route is closed here.

begin;

-- Predictions and Multis: the server only.
drop policy if exists "Anyone can read official predictions" on public.prediction_snapshots;
drop policy if exists "weekly_best_multis_client_select" on public.weekly_best_multis;

-- Server-only tables, and two older ones the app no longer uses (user_picks, user_settings).
do $$
declare item text;
begin
  foreach item in array array['prediction_snapshots', 'prediction_snapshots_backup_week1_2026',
    'weekly_best_multis', 'prediction_news_updates', 'push_alerts_sent', 'user_picks', 'user_settings'] loop
    if to_regclass('public.' || item) is not null then
      execute format('alter table public.%I enable row level security', item);
      execute format('revoke all on table public.%I from public, anon, authenticated', item);
    end if;
  end loop;
end $$;

-- Tables the signed-in app uses directly: signed-in people only, own rows only (existing rules).
revoke all on table public.fan_picks, public.player_names, public.push_subscriptions from public, anon;
revoke truncate, references, trigger on table public.fan_picks, public.player_names, public.push_subscriptions from authenticated;

-- New tables start closed; each script has to open what it needs.
alter default privileges in schema public revoke all on tables from anon, authenticated;

commit;

-- Check: every row below should be a function or table you expect. Wanted result: no rows.
select 'table open without sign-in' as finding, c.relname::text as name
from pg_class c
where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm')
  and has_table_privilege('anon', c.oid, 'select, insert, update, delete')
union all
select 'table without protection', c.relname::text
from pg_class c
where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relrowsecurity
union all
select 'powerful function callable without sign-in', p.oid::regprocedure::text
from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.prorettype <> 'trigger'::regtype
  and has_function_privilege('anon', p.oid, 'execute')
order by 1, 2;
