import test from "node:test";
import assert from "node:assert/strict";
import { createServerCache, DAY, MINUTE } from "./serverCache.js";
import * as rosterHealth from "../api/nfl/qb-roster-health.js";

const { getAdvancedPassing } = rosterHealth;

test("a refused passing-stats call is remembered, so a refresh of every game spends one call", async () => {
  let clock = 0, calls = 0;
  const cache = createServerCache({ now: () => clock });
  const fetchRows = async () => { calls++; return null; };
  for (let game = 0; game < 15; game++) assert.deepEqual(await getAdvancedPassing("key", 2026, { cache, fetchRows }), []);
  assert.equal(calls, 1);
  clock = DAY - MINUTE;
  await getAdvancedPassing("key", 2026, { cache, fetchRows });
  assert.equal(calls, 1);
  clock = DAY;
  await getAdvancedPassing("key", 2026, { cache, fetchRows });
  assert.equal(calls, 2, "asked again after a day, in case the plan changed");
});

test("'too many requests' means no passing stats this time, never a failed prediction", async () => {
  const limited = async () => { throw Object.assign(new Error("Too many requests"), { status: 429 }); };
  assert.deepEqual(await getAdvancedPassing("key", 2026, { cache: createServerCache(), fetchRows: limited }), []);
  const broken = async () => { throw Object.assign(new Error("Server error"), { status: 500 }); };
  await assert.rejects(getAdvancedPassing("key", 2026, { cache: createServerCache(), fetchRows: broken }), /Server error/);
});

test("passing stats we do have are kept; an empty answer with access isn't", async () => {
  const rows = [{ player: { id: 1 }, passer_rating: 101 }];
  const cache = createServerCache();
  assert.deepEqual(await getAdvancedPassing("key", 2026, { cache, fetchRows: async () => rows }), rows);
  assert.deepEqual(await getAdvancedPassing("key", 2026, { cache, fetchRows: async () => assert.fail("kept") }), rows);
  let calls = 0;
  const none = async () => { calls++; return []; };
  await getAdvancedPassing("key", 2025, { cache, fetchRows: none });
  await getAdvancedPassing("key", 2025, { cache, fetchRows: none });
  assert.equal(calls, 2);
});
