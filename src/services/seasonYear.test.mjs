import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { seasonYearOf } from "./seasonWeeks.js";
import { resultGameKey } from "./gameResults.js";
import { buildDepthMetrics } from "../../api-lib/depthCharts.js";

test("January and February belong to the season that started the September before", () => {
  assert.equal(seasonYearOf("2026-12-31T23:59:59Z"), 2026);
  assert.equal(seasonYearOf("2027-01-03T18:00:00Z"), 2026); // Week 17
  assert.equal(seasonYearOf("2027-02-14T23:30:00Z"), 2026); // Super Bowl
  assert.equal(seasonYearOf("2027-09-09T00:20:00Z"), 2027);
});

test("a line-up published in January still counts for this season's games", () => {
  const row = { team: "KC", dt: "2027-01-05T12:00:00Z", espn_id: "1", gsis_id: "00-0000001", player_name: "Test Passer",
    pos_grp: "3WR 1TE", pos_abb: "QB", pos_slot: 1, pos_rank: 1 };
  const metrics = buildDepthMetrics([row], { season: 2026, predictionWeek: 18, cutoff: "2027-01-09T18:00:00Z" });
  assert.equal(metrics.KC?.snapshotAt, "2027-01-05T12:00:00.000Z");
});

test("a result from January keeps its season when the feed leaves it out", () => {
  const key = resultGameKey({ week: 17, awayCode: "HOU", homeCode: "GB", kickoff: "2027-01-05T01:15:00Z" });
  assert.match(key, /^2026:17:/);
});

test("nothing uses a date's own year as the season", () => {
  let found = "";
  try {
    found = execFileSync("git", ["grep", "-nE", "(season|SEASON)[^;]*getU?T?C?FullYear", "--", "api", "api-lib", "src", "scripts", ":!*.test.*"], { encoding: "utf8" });
  } catch { /* no matches */ }
  // These two already subtract a year for January and February.
  const allowed = /api\/nfl\/game-stats\.js:.*getUTCMonth\(\) < 2|src\/services\/seasonWeeks\.js/;
  assert.deepEqual(found.split("\n").filter((line) => line && !allowed.test(line)), []);
});
