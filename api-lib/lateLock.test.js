import test from "node:test";
import assert from "node:assert/strict";
import { LATE_LOCK_CUTOFFS, generationCutoffFor, lockPredictionRejections } from "./weeklyLockProvenance.js";

const WEEK13_KEY = "2026-12-03T00:00:00.000Z";
const WEEK17_KEY = "2026-12-31T00:00:00.000Z";
const WEEK14_KEY = "2026-12-10T00:00:00.000Z";

test("only owner-approved weeks get a late cutoff, and it is before that week's first kickoff", () => {
  assert.deepEqual(Object.keys(LATE_LOCK_CUTOFFS), [WEEK13_KEY, WEEK17_KEY]);
  assert.equal(generationCutoffFor(WEEK17_KEY), "2027-01-01T00:00:00.000Z");
  assert.ok(Date.parse(generationCutoffFor(WEEK17_KEY)) < Date.parse("2027-01-01T01:15:00.000Z"), "before BAL at CIN");
  assert.equal(generationCutoffFor(WEEK13_KEY), "2026-12-04T00:00:00.000Z");
  assert.ok(Date.parse(generationCutoffFor(WEEK13_KEY)) < Date.parse("2026-12-04T01:15:00.000Z"), "before KC at LAR");
  assert.equal(generationCutoffFor(WEEK14_KEY), WEEK14_KEY);
  assert.equal(generationCutoffFor("2026-11-26T00:00:00.000Z"), "2026-11-26T00:00:00.000Z");
  assert.equal(generationCutoffFor("2026-12-03T00:00:00+00:00"), "2026-12-04T00:00:00.000Z", "database time format");
});

function prediction(week, generatedAt, kickoff) {
  return { season: 2026, week, generatedAt, kickoff, personnelViews: {} };
}

test("Week 13 predictions made Thursday afternoon are not post-lock; other weeks still are", () => {
  const thursdayAfternoon = "2026-12-03T05:00:00.000Z";
  const week13 = lockPredictionRejections(prediction(13, thursdayAfternoon, "2026-12-07T18:00:00.000Z"),
    { season: 2026, week: 13, lockAt: WEEK13_KEY }, new Date("2026-12-03T05:10:00.000Z"));
  assert.ok(!week13.includes("POST_LOCK_PREDICTION"), week13.join());
  assert.ok(!week13.includes("KICKOFF_PASSED"), week13.join());

  const lateWeek14 = lockPredictionRejections(prediction(14, "2026-12-10T05:00:00.000Z", "2026-12-14T18:00:00.000Z"),
    { season: 2026, week: 14, lockAt: WEEK14_KEY }, new Date("2026-12-10T05:10:00.000Z"));
  assert.ok(lateWeek14.includes("POST_LOCK_PREDICTION"), "the 10 am cutoff still holds for Week 14");
});

test("even for Week 13, nothing made after the late cutoff, or for a game kicking off before it, is accepted", () => {
  const tooLate = lockPredictionRejections(prediction(13, "2026-12-04T00:05:00.000Z", "2026-12-07T18:00:00.000Z"),
    { season: 2026, week: 13, lockAt: WEEK13_KEY }, new Date("2026-12-04T00:06:00.000Z"));
  assert.ok(tooLate.includes("POST_LOCK_PREDICTION"));
});
