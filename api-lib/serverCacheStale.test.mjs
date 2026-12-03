import test from "node:test";
import assert from "node:assert/strict";
import { createServerCache } from "./serverCache.js";

function memoryShared() {
  const rows = new Map();
  return { rows, get: async (key) => rows.get(key) || null, set: async (key, value, at) => { rows.set(key, { value, at }); } };
}

test("a recent copy is served at once while a fresh one is built in the background", async () => {
  let clock = 0;
  const kept = [];
  const cache = createServerCache({ now: () => clock, background: (p) => kept.push(p) });
  let loads = 0;
  const load = async () => { loads += 1; return loads; };
  assert.equal(await cache("k", 100, load, { staleMs: 1000 }), 1);
  clock = 500;
  assert.equal(await cache("k", 100, load, { staleMs: 1000 }), 1, "the old copy, no waiting");
  assert.equal(kept.length, 1, "the rebuild is handed to the platform to finish");
  await Promise.all(kept);
  assert.equal(await cache("k", 100, load, { staleMs: 1000 }), 2, "the next visitor gets the fresh one");
  assert.equal(loads, 2);
});

test("a copy older than the stale limit is rebuilt before answering", async () => {
  let clock = 0;
  const cache = createServerCache({ now: () => clock, background: () => {} });
  let loads = 0;
  const load = async () => { loads += 1; return loads; };
  await cache("k", 100, load, { staleMs: 1000 });
  clock = 2000;
  assert.equal(await cache("k", 100, load, { staleMs: 1000 }), 2);
});

test("without staleMs nothing changes: an expired copy is rebuilt first", async () => {
  let clock = 0;
  const cache = createServerCache({ now: () => clock, background: () => assert.fail("no background work") });
  let loads = 0;
  const load = async () => { loads += 1; return loads; };
  await cache("k", 100, load);
  clock = 500;
  assert.equal(await cache("k", 100, load), 2);
});

test("a failed background rebuild keeps the old copy and is retried next time", async () => {
  let clock = 0;
  const kept = [];
  const cache = createServerCache({ now: () => clock, background: (p) => kept.push(p) });
  let fail = false;
  const load = async () => { if (fail) throw new Error("down"); return "good"; };
  await cache("k", 100, load, { staleMs: 1000 });
  clock = 500;
  fail = true;
  assert.equal(await cache("k", 100, load, { staleMs: 1000 }), "good");
  await Promise.all(kept);
  assert.equal(await cache("k", 100, load, { staleMs: 1000 }), "good");
  assert.equal(kept.length, 2, "tried again");
});

test("a new server instance serves the shared recent copy at once too", async () => {
  let clock = 0;
  const shared = memoryShared();
  const first = createServerCache({ now: () => clock, shared, background: () => {} });
  await first("k", 100, async () => "built", { staleMs: 1000 });
  clock = 500;
  const kept = [];
  const second = createServerCache({ now: () => clock, shared, background: (p) => kept.push(p) });
  let loads = 0;
  assert.equal(await second("k", 100, async () => { loads += 1; return "rebuilt"; }, { staleMs: 1000 }), "built");
  await Promise.all(kept);
  assert.equal(loads, 1);
  assert.equal(shared.rows.get("k").value, "rebuilt");
});

test("visitors arriving during a rebuild share it", async () => {
  const cache = createServerCache({ background: () => {} });
  let loads = 0;
  const load = async () => { loads += 1; await new Promise((r) => setTimeout(r, 10)); return loads; };
  const answers = await Promise.all([cache("k", 100, load), cache("k", 100, load), cache("k", 100, load)]);
  assert.deepEqual(answers, [1, 1, 1]);
});
