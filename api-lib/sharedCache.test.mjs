import test from "node:test";
import assert from "node:assert/strict";
import { createServerCache, MINUTE } from "./serverCache.js";
import { createSharedCacheStore } from "./sharedCacheStore.js";

// A stand-in for the shared table: what two server instances would both see.
function memoryStore() {
  const rows = new Map();
  return { rows, async get(key) { return rows.get(key) || null; }, async set(key, value, at) { rows.set(key, { value: JSON.parse(JSON.stringify(value)), at }); } };
}

test("two server instances share one provider call through the shared layer", async () => {
  let clock = 1000;
  const shared = memoryStore();
  const a = createServerCache({ now: () => clock, shared }), b = createServerCache({ now: () => clock, shared });
  let loads = 0;
  const load = async () => { loads++; return { games: [loads] }; };
  assert.deepEqual(await a("week", MINUTE, load), { games: [1] });
  assert.deepEqual(await b("week", MINUTE, load), { games: [1] }, "the second instance uses the shared answer");
  assert.equal(loads, 1);
  clock += MINUTE;
  assert.deepEqual(await b("week", MINUTE, load), { games: [2] }, "an expired shared answer is fetched again");
  assert.deepEqual(await a("week", MINUTE, load), { games: [2] });
  assert.equal(loads, 2);
});

test("a broken or slow shared layer never stops the app", async () => {
  const broken = { get: async () => { throw new Error("down"); }, set: async () => { throw new Error("down"); } };
  const cache = createServerCache({ shared: broken });
  assert.equal(await cache("k", MINUTE, async () => "fresh"), "fresh");
  assert.equal(await cache("k", MINUTE, async () => "again"), "fresh", "the memory layer still works");
});

test("only plain data is shared; failures are never shared", async () => {
  const shared = memoryStore();
  const cache = createServerCache({ shared });
  await cache("date", MINUTE, async () => ({ at: new Date(0) }));
  assert.equal(shared.rows.has("date"), false, "a Date wouldn't survive JSON, so it stays in this instance");
  await assert.rejects(cache("bad", MINUTE, async () => { throw new Error("429"); }));
  assert.equal(shared.rows.has("bad"), false);
});

test("the shared table: off without the server key, switches itself off if the table isn't there", async () => {
  assert.equal(createSharedCacheStore({ env: {} }), null);
  let queries = 0;
  const fakeClient = () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => { queries++; return { data: null, error: { code: "42P01", message: "relation does not exist" } }; } }) }) }) });
  const store = createSharedCacheStore({ env: { SUPABASE_URL: "https://x.test", SUPABASE_SERVICE_ROLE_KEY: "k" }, createClientImpl: fakeClient });
  await assert.rejects(store.get("k"));
  assert.equal(store.off, true);
  assert.equal(await store.get("k"), null, "no more queries once switched off");
  assert.equal(queries, 1);
});

test("the shared table: reads and writes one row per key", async () => {
  const rows = new Map();
  const fakeClient = () => ({ from: (table) => {
    assert.equal(table, "server_cache");
    return {
      select: () => ({ eq: (_col, key) => ({ maybeSingle: async () => ({ data: rows.get(key) || null, error: null }) }) }),
      upsert: async (row, options) => { assert.equal(options.onConflict, "key"); rows.set(row.key, { value: row.value, cached_at: row.cached_at }); return { error: null }; },
    };
  } });
  const store = createSharedCacheStore({ env: { SUPABASE_URL: "https://x.test", SUPABASE_SECRET_KEY: "k" }, createClientImpl: fakeClient });
  await store.set("teams", { data: [1] }, Date.UTC(2026, 11, 2));
  assert.deepEqual(await store.get("teams"), { value: { data: [1] }, at: Date.UTC(2026, 11, 2) });
  assert.equal(await store.get("nope"), null);
});
