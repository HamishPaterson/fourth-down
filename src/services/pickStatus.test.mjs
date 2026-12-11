import test from "node:test";
import assert from "node:assert/strict";
import { picksLockAt, pickIsFinal } from "./pickStatus.js";
import { getLockCycle } from "../../api-lib/weeklyMulti.js";

const LOCK = "2026-12-10T00:00:00.000Z"; // Thursday 10 am Brisbane
const WEEK_14 = {
  thursdayNight: "2026-12-11T01:15:00Z", sunday: "2026-12-13T18:00:00Z",
  sundayNight: "2026-12-14T01:20:00Z", mondayNight: "2026-12-15T01:15:00Z",
};

test("every game in a week locks at the same moment, before Thursday night's game", () => {
  for (const kickoff of Object.values(WEEK_14)) assert.equal(picksLockAt(kickoff), LOCK);
  assert.ok(Date.parse(LOCK) < Date.parse(WEEK_14.thursdayNight));
  assert.equal(picksLockAt("2026-11-26T17:30:00Z"), "2026-11-26T00:00:00.000Z", "Thanksgiving afternoon");
  assert.equal(picksLockAt("2026-12-19T21:30:00Z"), "2026-12-17T00:00:00.000Z", "a Saturday game");
  assert.equal(picksLockAt("not a date"), null);
});

test("the lock is the Weekly Multi's own cutoff", () => {
  for (const kickoff of Object.values(WEEK_14)) {
    assert.equal(picksLockAt(kickoff), new Date(getLockCycle(new Date(WEEK_14.thursdayNight)).lockAt).toISOString());
  }
});

test("locked by the clock, whenever the pick was last made", () => {
  const pick = { kickoff: WEEK_14.sunday, generatedAt: "2026-12-08T22:00:00Z" };
  assert.equal(pickIsFinal(pick, Date.parse(LOCK) - 1), false);
  assert.equal(pickIsFinal(pick, Date.parse(LOCK)), true);
  assert.equal(pickIsFinal({}, Date.parse(LOCK)), false);
});
