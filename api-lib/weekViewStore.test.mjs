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
