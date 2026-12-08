import test from "node:test";
import assert from "node:assert/strict";
import { createServerCache } from "./serverCache.js";
import { loadSleeperPlayers, rosteredOnly } from "./sleeperPlayers.js";
import { packValue, unpackValue } from "./sharedCacheStore.js";

const sleeperFile = {
  "1": { full_name: "Rostered QB", team: "KC", position: "QB", injury_status: null, gsis_id: "00-1" },
  "2": { full_name: "Retired Guy", team: null, position: "WR" },
  "3": { full_name: "Free Agent", position: "RB" },
  "4": { full_name: "Rostered WR", team: "BUF", position: "WR", injury_status: "Questionable", metadata: { x: 1 } },
};

test("only players on a team are kept, with every field", () => {
  assert.deepEqual(rosteredOnly(sleeperFile), { "1": sleeperFile["1"], "4": sleeperFile["4"] });
});

test("both routes share one Sleeper download, across server instances too", async () => {
  const rows = new Map();
  const shared = { async get(k) { return rows.get(k) || null; }, async set(k, v, at) { rows.set(k, { value: unpackValue(packValue(v)), at }); } };
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response(JSON.stringify(sleeperFile), { status: 200 }); };
  const instanceA = createServerCache({ shared }), instanceB = createServerCache({ shared });
  const now = () => new Date("2026-12-02T00:00:00Z");
  const injuries = async () => null;
  const a = await loadSleeperPlayers({ fetchImpl, cache: instanceA, now, injuries });
  const b = await loadSleeperPlayers({ fetchImpl, cache: instanceB, now, injuries });
  assert.equal(calls, 1);
  assert.deepEqual(Object.keys(a.players), ["1", "4"]);
  assert.deepEqual(b, a);
  assert.equal(a.fetchedAt, "2026-12-02T00:00:00.000Z");
});

test("a failed Sleeper download is reported and not kept", async () => {
  const cache = createServerCache();
  let n = 0;
  const fetchImpl = async () => (++n === 1 ? new Response("down", { status: 503 }) : new Response(JSON.stringify(sleeperFile), { status: 200 }));
  const injuries = async () => null;
  await assert.rejects(loadSleeperPlayers({ fetchImpl, cache, injuries }), /HTTP 503/);
  assert.equal(Object.keys((await loadSleeperPlayers({ fetchImpl, cache, injuries })).players).length, 2);
});

test("big shared answers are stored compressed and come back the same", () => {
  const big = { players: Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [String(i), { full_name: `Player ${i}`, team: "KC", notes: "x".repeat(80) }])) };
  const packed = packValue(big);
  assert.equal(typeof packed.__gzip, "string");
  assert.ok(packed.__gzip.length < JSON.stringify(big).length / 4, "much smaller");
  assert.deepEqual(unpackValue(packed), big);
  assert.deepEqual(packValue({ small: true }), { small: true }, "small answers are stored as they are");
  assert.deepEqual(unpackValue({ small: true }), { small: true });
});
