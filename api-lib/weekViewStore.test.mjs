import test from "node:test";
import assert from "node:assert/strict";
import { readWeekView, saveWeekView, weekViewKey, resetWeekViewStoreForTests } from "../src/services/weekViewStore.js";

test("without on-device storage the page simply loads from the server", async () => {
  resetWeekViewStoreForTests();
  assert.equal(globalThis.indexedDB, undefined);
  assert.equal(await readWeekView(2026, 13), null);
  assert.equal(await saveWeekView(2026, 13, [{ id: 1 }]), false);
});

test("each season and week is saved apart", () => {
  assert.notEqual(weekViewKey(2026, 13), weekViewKey(2026, 14));
  assert.notEqual(weekViewKey(2025, 13), weekViewKey(2026, 13));
});

import { settledRows, SETTLED_BEFORE_KICKOFF_MS } from "../src/services/weekViewStore.js";

const HOUR = 60 * 60 * 1000;
const kickoff = Date.parse("2026-12-08T01:15:00Z");
const game = (extra = {}) => ({ id: "DAL@SEA", kickoff: new Date(kickoff).toISOString(), fourthDownPick: "DAL", ...extra });

test("a copy saved before a game's last possible re-run is not shown, so its pick can't flip", () => {
  assert.deepEqual(settledRows([game()], kickoff - 2 * HOUR), [], "the late injury refresh could still change it");
  assert.deepEqual(settledRows([game()], kickoff - 3 * 24 * HOUR), [], "an earlier visit's pick is never shown");
});

test("a copy saved once the pick can no longer change is shown at once", () => {
  assert.equal(settledRows([game()], kickoff - SETTLED_BEFORE_KICKOFF_MS).length, 1);
  assert.equal(settledRows([game()], kickoff + HOUR).length, 1);
  assert.equal(settledRows([game({ actualWinner: "DAL" })], kickoff - 9 * 24 * HOUR).length, 1, "a final result never changes");
});

test("without a saved time or kickoff nothing is trusted", () => {
  assert.deepEqual(settledRows([game()], undefined), []);
  assert.deepEqual(settledRows([game({ kickoff: null })], kickoff + HOUR), []);
  assert.deepEqual(settledRows(null, kickoff), []);
});
