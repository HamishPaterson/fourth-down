import test from "node:test";
import assert from "node:assert/strict";
import { thinSampleFlags, formatThinSampleFlags, FLAG_POINTS } from "./thinSampleFlags.js";
import { buildQuarterbackLayer, quarterbackChange } from "../src/services/gamePredictionService.js";

// Reasons come from the real layer code, so a change in their wording breaks this test, not the check.
const qbRatings = { season: 2026, predictionWeek: 14, teams: { NE: { qb: [
  { gsisId: "00-star", name: "Star Starter", rating: 88, share: 0.65, quality: 1.5, dropbacks: 380 },
  { gsisId: "00-thin", name: "Thin Sample", rating: 60, share: 0.35, quality: -2.5, dropbacks: 40 }] } } };
const thinChange = quarterbackChange({ team: "NE", season: 2026, week: 14, ratings: qbRatings, starter: { name: "Thin Sample", canonicalId: "00-thin" } });

const snapshot = ({ layer, margin, external = null }) => ({
  awayCode: "MIA", homeCode: "NE",
  personnelViews: { away: { quarterback: { player: { name: "Away Starter" } } }, home: { quarterback: { player: { name: "One Week" } } } },
  predictionPayload: { continuousMargin: margin, modelLayers: { quarterback: layer }, externalFactors2026: external },
});

test("a new starter trusted on a thin sample is flagged when he changes the pick", () => {
  assert.ok(thinChange.starter.sampleWeight < 0.5);
  const layer = buildQuarterbackLayer(null, null, null, null, 14, { home: thinChange });
  const net = layer.homePoints - layer.awayPoints;
  assert.ok(net < 0);
  // Without the change the home team would win by 1; with it they lose.
  const flags = thinSampleFlags(snapshot({ layer, margin: 1 + net }), { ratings: qbRatings });
  assert.equal(flags.length, 1);
  assert.equal(flags[0].input, "New starting quarterback");
  assert.equal(flags[0].flipsPick, true);
  assert.equal(flags[0].pick, "MIA");
  assert.ok(Math.abs(flags[0].points - net) < 0.02, `${flags[0].points} vs ${net}`);
  assert.match(formatThinSampleFlags(flags), /MIA at NE \(pick MIA\): New starting quarterback.*changes the pick.*Thin Sample/);
});

test("a thin-sample input that neither flips the pick nor moves 3 points is not flagged", () => {
  const small = { ...thinChange, points: -1, reason: thinChange.reason.replace(/[+-]?\d+\.\d+ model points/, "-1.00 model points") };
  const layer = buildQuarterbackLayer(null, null, null, null, 14, { home: small });
  assert.deepEqual(thinSampleFlags(snapshot({ layer, margin: 6 }), { ratings: qbRatings }), []);
});

test("a big thin-sample swing is flagged even when the pick holds", () => {
  const layer = buildQuarterbackLayer(null, null, null, null, 14, { home: thinChange });
  const net = layer.homePoints - layer.awayPoints;
  assert.ok(Math.abs(net) >= FLAG_POINTS);
  const flags = thinSampleFlags(snapshot({ layer, margin: -20 }), { ratings: qbRatings });
  assert.equal(flags.length, 1);
  assert.equal(flags[0].flipsPick, false);
});

test("QBR from a single week is flagged when it changes the pick", () => {
  const qbr = { available: true, playerName: "One Week", seasonQbr: null, weeklyQbr: 95, plays: 200, week: 13 };
  const layer = buildQuarterbackLayer(null, null, null, qbr, 14);
  assert.match(layer.reasons[0], /season N\/A, Week 13 95\.0/);
  const net = layer.homePoints - layer.awayPoints;
  const flags = thinSampleFlags(snapshot({ layer, margin: net - 0.5 }));
  assert.equal(flags.length, 1);
  assert.equal(flags[0].input, "One week of QBR");
  assert.equal(flags[0].pick, "NE");
});

test("a stadium effect from a few games is flagged only when the external factors changed the pick", () => {
  const venue = { homePoints: -7.42, homeN: 5, awayN: 5 };
  const external = (base, adjustment) => ({ active: true, baseModelMargin: base, totalExternalAdjustment: adjustment, venue,
    winnerFlippedByExternal: Math.sign(base) !== Math.sign(base + adjustment) });
  const layer = { reasons: [], homePoints: 0, awayPoints: 0 };
  assert.deepEqual(thinSampleFlags(snapshot({ layer, margin: -5.3, external: external(-3.3, -2) })), [], "Bucs at Ravens: pick holds without it");
  const flags = thinSampleFlags(snapshot({ layer, margin: -1, external: external(1, -2) }));
  assert.equal(flags.length, 1);
  assert.equal(flags[0].input, "Stadium effect");
  assert.match(flags[0].detail, /5 home and 5 visitor games/);
  const established = thinSampleFlags(snapshot({ layer, margin: -1, external: { ...external(1, -2), venue: { ...venue, homeN: 9, awayN: 9 } } }));
  assert.deepEqual(established, []);
});

test("an ordinary game has no flags", () => {
  const qbr = (name) => ({ available: true, playerName: name, seasonQbr: 60, weeklyQbr: 55, plays: 300, week: 13 });
  const layer = buildQuarterbackLayer(null, null, qbr("Away Starter"), qbr("Home Starter"), 14);
  assert.deepEqual(thinSampleFlags(snapshot({ layer, margin: 0.4 })), []);
  assert.equal(formatThinSampleFlags([]), "No pick leans on a thin-sample input.");
  assert.deepEqual(thinSampleFlags({}), []);
});

test("a single quarterback note is matched to his team by name, suffixes ignored", () => {
  const layer = buildQuarterbackLayer(null, null, null, null, 14, { home: { ...thinChange, reason: thinChange.reason.replace(/Thin Sample/g, "Thin Sample Jr.") } });
  const net = layer.homePoints - layer.awayPoints;
  const flags = thinSampleFlags({ awayCode: "MIA", homeCode: "NE", predictionPayload: { continuousMargin: 1 + net, modelLayers: { quarterback: layer } } },
    { ratings: qbRatings });
  assert.equal(flags.length, 1);
  assert.match(flags[0].detail, /\(NE\)$/);
});
