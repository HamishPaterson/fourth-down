import test from "node:test";
import assert from "node:assert/strict";
import {
  EXTERNAL_FACTORS_2026_ENABLED, MAX_COMBINED_EXTERNAL_MARGIN_ADJUSTMENT,
  capExternalMarginAdjustment, computeExternalAdjustments2026,
} from "./externalFactors2026.js";
import dataset from "./externalFactors2026Data.js";
// External factors apply only to the week after the newest completed week in the live data.
const WEEK = dataset.maxCompletedWeek + 1;
import { MARGIN_SCALE, predictMatchup } from "./predictionEngine.js";

test("production enablement and final combined cap are exactly true and two points", () => {
  assert.equal(EXTERNAL_FACTORS_2026_ENABLED, true);
  assert.equal(MAX_COMBINED_EXTERNAL_MARGIN_ADJUSTMENT, 2);
  for (const [value, expected] of [[-100, -2], [-2.5, -2], [-2, -2], [-1.5, -1.5],
    [0, 0], [1.5, 1.5], [2, 2], [2.5, 2], [100, 2]]) {
    assert.equal(capExternalMarginAdjustment(value), expected);
  }
  for (const value of [NaN, Infinity, -Infinity, null, undefined]) {
    assert.throws(() => capExternalMarginAdjustment(value), /Non-finite combined/);
  }
});

test("enabled projections cap actual final margin flow-through and preserve factor provenance", () => {
  let capped = 0;
  for (const [away, home] of [["MIN", "GB"], ["NE", "DET"], ["SEA", "LV"], ["LAC", "BAL"]]) {
    for (const weather of [null, { dome: true }, { temperature: -10, windSpeed: 45, rain: 8 }]) {
      const prediction = predictMatchup(away, home, {
        season: 2026, week: WEEK, kickoff: "2026-12-31T18:00:00Z", weather,
        scheduleContext: { away: { daysRest: 4, consecutiveRoadGamesIncludingCurrent: 3 },
          home: { daysRest: 14 } },
      });
      const trace = prediction.externalFactors2026;
      assert.equal(trace.active, true);
      assert.ok(Math.abs(trace.totalExternalAdjustment) <= 2);
      assert.ok(Math.abs(prediction.continuousMargin - trace.baseModelMargin) <= 2 + 1e-9);
      assert.ok(Math.abs(prediction.home.expectedPoints - prediction.away.expectedPoints -
        prediction.continuousMargin) < 1e-9);
      // The cap is in points before the margin scale.
      assert.ok(Math.abs(trace.totalExternalAdjustment -
        MARGIN_SCALE * capExternalMarginAdjustment(trace.uncappedExternalAdjustment / MARGIN_SCALE)) < 2e-3);
      if (Math.abs(trace.uncappedExternalAdjustment) > 2 * MARGIN_SCALE) capped++;
      const raw = computeExternalAdjustments2026(dataset, { away, home, week: WEEK,
        kickoff: "2026-12-31T18:00:00Z", weather });
      assert.deepEqual(trace.venue, raw.trace.venue);
      assert.deepEqual(trace.travel, raw.trace.travel);
      assert.deepEqual(trace.rest, raw.trace.rest);
      assert.equal(trace.weather.source, raw.trace.weather.source);
      assert.equal(trace.weather.totalEffect, raw.trace.weather.totalEffect);
    }
  }
  assert.ok(capped > 0, "exercise actual combined adjustments exceeding the cap");
});

test("unavailable datasets and unsupported weather/travel keep explicit existing fallback evidence", () => {
  assert.equal(computeExternalAdjustments2026(null, { week: 10 }).active, false);
  const input = structuredClone(dataset);
  input.factors.timezone.awayEast2.n = 0;
  const result = computeExternalAdjustments2026(input, {
    away: "LAC", home: "BAL", week: WEEK, kickoff: "2026-12-31T18:00:00Z",
    weather: { weatherAvailable: false },
  });
  assert.equal(result.active, true);
  assert.equal(result.trace.travel.source, "static-fallback");
  assert.equal(result.trace.travel.n, 0);
  assert.equal(result.weatherTotalEffect, null);
  assert.equal(result.trace.weather.source, "static-only");
});

test("home field is the fixed venue edge, whatever a team's own home and visitor results say", () => {
  const input = structuredClone(dataset);
  const game = { away: "TB", home: "BAL", week: WEEK, kickoff: "2026-12-31T18:00:00Z", weather: null };
  const before = computeExternalAdjustments2026(input, game);
  assert.equal(before.trace.venue.homePoints, 1.9);
  assert.equal(before.trace.venue.source, "fixed-venue-edge");
  input.teams.BAL.shrunkHomeEffect = -9;
  input.teams.TB.shrunkAwayEffect = 9;
  input.factors.homeFieldAdvantage.derived = -2;
  assert.equal(computeExternalAdjustments2026(input, game).homeEdge, before.homeEdge);
});
