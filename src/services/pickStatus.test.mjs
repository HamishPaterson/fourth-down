import test from "node:test";
import assert from "node:assert/strict";
import { finalReportAt, pickIsFinal } from "./pickStatus.js";

test("a pick becomes final after its game's final injury report, 5pm US Eastern", () => {
  // Week 14, 2026. Thursday night: the final report is Wednesday.
  assert.equal(finalReportAt("2026-12-11T01:15:00Z"), "2026-12-09T22:00:00.000Z");
  // Sunday 1pm and Sunday night: Friday.
  assert.equal(finalReportAt("2026-12-13T18:00:00Z"), "2026-12-11T22:00:00.000Z");
  assert.equal(finalReportAt("2026-12-14T01:20:00Z"), "2026-12-11T22:00:00.000Z");
  // Monday night: Saturday.
  assert.equal(finalReportAt("2026-12-15T01:15:00Z"), "2026-12-12T22:00:00.000Z");
  // Saturday game: Thursday. In daylight saving, 5pm Eastern is 21:00 UTC.
  assert.equal(finalReportAt("2026-12-19T21:30:00Z"), "2026-12-17T22:00:00.000Z");
  assert.equal(finalReportAt("2026-10-18T17:00:00Z"), "2026-10-16T21:00:00.000Z");
  assert.equal(finalReportAt("not a date"), null);
});

test("tentative before the final report, final from it", () => {
  const kickoff = "2026-12-13T18:00:00Z";
  assert.equal(pickIsFinal({ kickoff, generatedAt: "2026-12-08T22:00:00Z" }), false);
  assert.equal(pickIsFinal({ kickoff, generatedAt: "2026-12-11T21:59:00Z" }), false);
  assert.equal(pickIsFinal({ kickoff, generatedAt: "2026-12-11T22:00:00Z" }), true);
  assert.equal(pickIsFinal({ kickoff }), false);
});
