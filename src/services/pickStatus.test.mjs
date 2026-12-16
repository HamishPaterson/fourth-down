import test from "node:test";
import assert from "node:assert/strict";
import { picksLockAt, pickIsFinal } from "./pickStatus.js";
import { getLockCycle } from "../../api-lib/weeklyMulti.js";

// Every lock is 10 am Brisbane (00:00 UTC) the day before the game's Brisbane date.
const CASES = [
  ["Thursday night", "2026-12-18T01:15:00Z", "2026-12-17T00:00:00.000Z"],
  ["Saturday afternoon", "2026-12-19T21:30:00Z", "2026-12-19T00:00:00.000Z"],
  ["Saturday night", "2026-12-20T01:15:00Z", "2026-12-19T00:00:00.000Z"],
  ["Sunday early", "2026-12-20T18:00:00Z", "2026-12-20T00:00:00.000Z"],
  ["Sunday late", "2026-12-20T21:25:00Z", "2026-12-20T00:00:00.000Z"],
  ["Sunday night", "2026-12-21T01:20:00Z", "2026-12-20T00:00:00.000Z"],
  ["Monday night", "2026-12-22T01:15:00Z", "2026-12-21T00:00:00.000Z"],
  ["Christmas Day, a Friday", "2026-12-25T18:00:00Z", "2026-12-25T00:00:00.000Z"],
  ["Thanksgiving afternoon", "2026-11-26T17:30:00Z", "2026-11-26T00:00:00.000Z"],
];

test("every pick locks at 10 am Brisbane the day before its game", () => {
  for (const [name, kickoff, lock] of CASES) {
    assert.equal(picksLockAt(kickoff), lock, name);
    const hours = (Date.parse(kickoff) - Date.parse(lock)) / 3600000;
    assert.ok(hours >= 14 && hours < 38, `${name}: ${hours} hours before kickoff`);
  }
  assert.equal(picksLockAt("not a date"), null);
});

test("Thursday night's game locks with the Weekly Multi", () => {
  const kickoff = CASES[0][1];
  assert.equal(picksLockAt(kickoff), new Date(getLockCycle(new Date(kickoff)).lockAt).toISOString());
});

test("weekend games lock after their final injury reports (Friday and Saturday, 5 pm US Eastern)", () => {
  assert.ok(Date.parse(picksLockAt("2026-12-20T18:00:00Z")) > Date.parse("2026-12-18T22:00:00Z"));
  assert.ok(Date.parse(picksLockAt("2026-12-22T01:15:00Z")) > Date.parse("2026-12-19T22:00:00Z"));
});

test("locked by the clock, whenever the pick was last made", () => {
  const pick = { kickoff: "2026-12-20T18:00:00Z", generatedAt: "2026-12-15T22:00:00Z" }, lock = Date.parse("2026-12-20T00:00:00Z");
  assert.equal(pickIsFinal(pick, lock - 1), false);
  assert.equal(pickIsFinal(pick, lock), true);
  assert.equal(pickIsFinal({}, lock), false);
});
