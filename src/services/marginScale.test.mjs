import test from "node:test";
import assert from "node:assert/strict";
import { MARGIN_SCALE, predictMatchup } from "./predictionEngine.js";
import { buildMatchupDrivers } from "./matchupDrivers.js";
import { thinSampleFlags } from "../../api-lib/thinSampleFlags.js";

const base = { season: 2026, week: 13, weather: { dome: true } };
const layer = (points) => ({ active: true, available: true, awayPoints: -points, homePoints: points, confidence: 0.8 });
const baseline = (away, home) => ({ active: true, available: true, awayExpected: away, homeExpected: home,
  gamesUsed: { away: 12, home: 12 }, confidence: 0.8 });
// The engine's own inputs to the margin, before the scale.
const unscaled = (p) => (p.formBlend.home + p.modelLayers.homePoints) - (p.formBlend.away + p.modelLayers.awayPoints);

test("the final margin is the sum of the parts times the scale, whichever side leads", () => {
  for (const [away, home] of [[20, 26], [26, 20], [17, 29], [29, 17]]) {
    const p = predictMatchup("NYJ", "MIA", { ...base, modelLayers: {
      scoringBaseline: baseline(away, home), opponentNetwork: layer(home > away ? 1 : -1) } });
    const ratio = p.continuousMargin / unscaled(p);
    // The external factors, capped at 2, are not in the sum above.
    assert.ok(Math.abs(p.continuousMargin - MARGIN_SCALE * unscaled(p)) < 2.5, `ratio ${ratio}`);
    assert.equal(Math.sign(p.continuousMargin), Math.sign(home - away));
    assert.equal(p.winner, home > away ? "MIA" : "NYJ");
    assert.equal(p.homeWinProbability > 0.5, home > away);
    assert.equal(p.marginScale, MARGIN_SCALE);
  }
});

test("scaling the margin keeps the projected total", () => {
  const p = predictMatchup("NYJ", "MIA", { ...base, modelLayers: { scoringBaseline: baseline(18, 28) } });
  const even = predictMatchup("NYJ", "MIA", { ...base, modelLayers: { scoringBaseline: baseline(23, 23) } });
  const total = (x) => x.away.expectedPoints + x.home.expectedPoints;
  assert.ok(Math.abs(total(p) - total(even)) < 0.75, `${total(p)} against ${total(even)}`);
});

test("each factor is listed at the size it has in the final margin; older saved predictions are unchanged", () => {
  const saved = { away: { code: "NE" }, home: { code: "LAC" }, continuousMargin: 4,
    modelLayers: { quarterback: { active: true, awayPoints: -2, homePoints: 2 } }, externalFactors2026: { active: true } };
  const quarterback = (p) => buildMatchupDrivers(p).find((row) => row.label === "Quarterbacks").points;
  assert.equal(quarterback(saved), 4);
  assert.equal(quarterback({ ...saved, marginScale: 0.7 }), 2.8);
  const sum = buildMatchupDrivers({ ...saved, marginScale: 0.7 }).reduce((total, row) => total + row.points, 0);
  assert.ok(Math.abs(sum - 4) < 0.15);
});

test("the thin-sample check compares an input with the margin at the same size", () => {
  const snapshot = (marginScale) => ({ awayCode: "NE", homeCode: "LAC", predictionPayload: { continuousMargin: 3.5, marginScale,
    modelLayers: { quarterback: { homePoints: 2, awayPoints: -2,
      reasons: ["ESPN QBR: Away Man season N/A, Week 12 40; -4.00 model points", "ESPN QBR: Home Man season 50, Week 12 50; 0.00 model points"] } } } });
  const points = (scale) => thinSampleFlags(snapshot(scale), { ratings: { teams: {} } })[0];
  assert.equal(points(undefined)?.points, 4);
  assert.equal(points(undefined)?.flipsPick, true);
  assert.equal(points(0.7), undefined); // 2.8 points: under the 3-point flag, and the pick stands
});
