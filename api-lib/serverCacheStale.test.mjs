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

const later = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

test("a new server instance waits past the quick limit for a slow shared copy instead of rebuilding first", async () => {
  const kept = [], asked = [];
  const shared = { get: async (key, options) => { asked.push(options?.timeoutMs); return later(60, { value: "shared", at: 0 }); },
    set: async () => {} };
  const cache = createServerCache({ now: () => 10, shared, background: (p) => kept.push(p), quickReadMs: 20, patientReadMs: 500 });
  const slowBuild = async () => later(400, "rebuilt");
  assert.equal(await cache("view", 100, slowBuild, { staleMs: 1000 }), "shared", "the shared copy arrived first");
  assert.deepEqual(asked, [500], "the read is allowed the longer wait");
  await Promise.all(kept);
  assert.equal(await cache("view", 100, slowBuild, { staleMs: 1000 }), "rebuilt", "the rebuild that ran alongside is kept");
});

test("if the shared copy is slower than the rebuild, the rebuild answers", async () => {
  const shared = { get: async () => later(300, { value: "shared", at: 0 }), set: async () => {} };
  const cache = createServerCache({ now: () => 10, shared, background: () => {}, quickReadMs: 20, patientReadMs: 500 });
  assert.equal(await cache("view", 100, async () => later(40, "rebuilt"), { staleMs: 1000 }), "rebuilt");
});

test("if both the shared read and the rebuild fail, the rebuild's error is reported", async () => {
  const shared = { get: async () => later(60, null), set: async () => {} };
  const cache = createServerCache({ now: () => 10, shared, background: () => {}, quickReadMs: 20, patientReadMs: 500 });
  await assert.rejects(cache("view", 100, async () => { await later(80); throw new Error("feed down"); }, { staleMs: 1000 }), /feed down/);
});

test("a quick shared read behaves as before and starts no extra rebuild", async () => {
  let loads = 0;
  const shared = memoryShared();
  shared.rows.set("view", { value: "shared", at: 5 });
  const cache = createServerCache({ now: () => 10, shared, background: () => assert.fail("no rebuild"), quickReadMs: 200 });
  assert.equal(await cache("view", 100, async () => { loads += 1; return "rebuilt"; }, { staleMs: 1000 }), "shared");
  assert.equal(loads, 0);
});

test("rebuild replaces a kept answer at once, for a caller that knows it is out of date", async () => {
  let loads = 0;
  const cache = createServerCache({ now: () => 10, background: () => {} });
  const load = async () => { loads += 1; return loads; };
  assert.equal(await cache("k", 1000, load), 1);
  assert.equal(await cache.rebuild("k", load), 2);
  assert.equal(await cache("k", 1000, load), 2, "the rebuilt answer is the one kept");
});
