-- Playoff weeks: the app numbers the playoff rounds Weeks 19–22 (Wild Card, Divisional, Conference,
-- Super Bowl; src/services/seasonWeeks.js). Several tables and the whole-week save only allowed
-- Weeks 1–18. Run once in the Supabase SQL editor, before the Wild Card round's predictions.
--
-- Only the upper week limit changes, from 18 to 22. No rows are read, changed or removed, and
-- user_picks is not touched. Safe to run more than once: anything already widened is left alone.

-- 1. Week checks on the prediction, odds and Multi tables: "week <= 18" becomes "week <= 22",
--    keeping each check's own name.
do $$
declare item record;
begin
  for item in
    select c.conrelid::regclass as tbl, c.conname, pg_get_expr(c.conbin, c.conrelid) as expression
    from pg_constraint c
    where c.contype = 'c'
      and c.conrelid in (
        select to_regclass(name) from unnest(array[
          'public.prediction_snapshots',
          'public.prediction_week_replacements',
          'public.odds_market_snapshots',
          'public.odds_provider_cache',
          'public.weekly_best_multis',
          'public.weekly_multi_lock_plans'
        ]) as name where to_regclass(name) is not null)
      and pg_get_expr(c.conbin, c.conrelid) like '%week <= 18%'
  loop
    execute format('alter table %s drop constraint %I', item.tbl, item.conname);
    execute format('alter table %s add constraint %I check (%s)', item.tbl, item.conname,
      replace(item.expression, 'week <= 18', 'week <= 22'));
    raise notice 'Widened % on %', item.conname, item.tbl;
  end loop;
end;
$$;

-- 2. The whole-week save and its state check refuse weeks above 18 in their own code. The
--    functions are rewritten from their current definitions with only that limit changed.
do $$
declare definition text;
begin
  for definition in
    select pg_get_functiondef(p.oid)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('prediction_week_state', 'replace_prediction_week')
  loop
    if position('week > 18' in definition) > 0 then
      execute replace(replace(definition, 'p_week > 18', 'p_week > 22'), 'v_week > 18', 'v_week > 22');
      raise notice 'Widened %', split_part(split_part(definition, '(', 1), 'FUNCTION ', 2);
    end if;
  end loop;
end;
$$;

-- 3. Check: this should return no rows. Any row is a table or function still limited to Week 18.
select c.conrelid::regclass::text as still_limited, c.conname as item
from pg_constraint c
where c.contype = 'c' and pg_get_expr(c.conbin, c.conrelid) like '%week <= 18%'
  and c.conrelid::regclass::text not in ('user_picks', 'public.user_picks')
union all
select 'function', p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('prediction_week_state', 'replace_prediction_week')
  and position('week > 18' in pg_get_functiondef(p.oid)) > 0;
