import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const sql = (await readFile(new URL("../supabase/close_public_reads.sql", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const USER = "00000000-0000-0000-0000-000000000001", OTHER = "00000000-0000-0000-0000-000000000002";

test("predictions and Multis can't be read around the server; people keep their own picks", async () => {
  const db = new PGlite();
  try {
    // The live state on 10 Dec 2026: everything granted by default, some tables open by policy.
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
      grant usage on schema public, auth to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      create table prediction_snapshots (id int); insert into prediction_snapshots values (1);
      alter table prediction_snapshots enable row level security;
      create policy "Anyone can read official predictions" on prediction_snapshots for select using (true);
      create table weekly_best_multis (id int); insert into weekly_best_multis values (1);
      alter table weekly_best_multis enable row level security;
      create policy "weekly_best_multis_client_select" on weekly_best_multis for select to anon, authenticated using (true);
      create table prediction_news_updates (id int); create table push_alerts_sent (id int); create table user_picks (id int);
      create table fan_picks (user_id uuid, pick text);
      insert into fan_picks values ('${USER}', 'PHI'), ('${OTHER}', 'IND');
      alter table fan_picks enable row level security;
      create policy own on fan_picks to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
      create table player_names (id int); alter table player_names enable row level security;
      create table push_subscriptions (id int); alter table push_subscriptions enable row level security;`);
    const as = async (role, query) => {
      await db.exec(`set role ${role}; set test.uid = '${role === "authenticated" ? USER : ""}'`);
      try { return (await db.query(query)).rows; } finally { await db.exec("reset role"); }
    };
    assert.equal((await as("anon", "select * from prediction_snapshots")).length, 1, "open before the change");

    await db.exec(sql);
    const results = await db.exec(sql); // safe to re-run
    assert.deepEqual(results.at(-1).rows, [], "the script's own check finds nothing open");

    for (const role of ["anon", "authenticated"]) {
      for (const table of ["prediction_snapshots", "weekly_best_multis", "push_alerts_sent", "user_picks"]) {
        await assert.rejects(as(role, `select * from ${table}`), /permission denied/, `${role} ${table}`);
      }
      await assert.rejects(as(role, "truncate fan_picks"), /permission denied/);
    }
    await assert.rejects(as("anon", "select * from fan_picks"), /permission denied/);
    assert.deepEqual(await as("authenticated", "select pick from fan_picks"), [{ pick: "PHI" }]);
    await as("authenticated", "update fan_picks set pick = 'DAL'");
    assert.equal((await as("service_role", "select * from prediction_snapshots")).length, 1);
    assert.equal((await as("service_role", "select * from weekly_best_multis")).length, 1);
    assert.deepEqual((await as("service_role", "select pick from fan_picks order by pick")).map((r) => r.pick), ["DAL", "IND"]);
    await db.exec("create table later (id int)");
    await assert.rejects(as("anon", "select * from later"), /permission denied/, "new tables start closed");
  } finally { await db.close(); }
});
