import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const predictions = readFileSync(new URL("../src/pages/Predictions.jsx", import.meta.url), "utf8");
const matchup = readFileSync(new URL("../src/components/MatchupPrediction.jsx", import.meta.url), "utf8");

test("the Predictions page never builds a pick on the device", () => {
  assert.doesNotMatch(predictions, /getFullGamePrediction|buildFullPredictionRow|savePredictionSnapshot\(/);
});

test("a game without a saved prediction shows no pick, never the bookmakers' favourite as ours", () => {
  const fallback = predictions.slice(predictions.indexOf("function buildMarketFallback("),
    predictions.indexOf("export function PredictionCard"));
  assert.match(fallback, /fourthDownPick: null,/);
  assert.match(fallback, /fourthDownAwayScore: null,/);
  assert.match(fallback, /fourthDownHomeScore: null,/);
  assert.match(fallback, /oddsPick: market\.pick,/, "the bookmakers' pick stays in its own field");
});

test("only the server's rows are used, never ones this device made", () => {
  assert.match(predictions, /const previewLedger = serverRows\(\(await savedView\)\?\.rows\);/);
  assert.match(predictions, /ledger = serverRows\(sharedLedger\.rows\);/);
  assert.match(predictions, /const saved = view\?\.complete \? view\.rows : null;/,
    "the instant view shows only when every game in it is settled");
  const loading = predictions.slice(predictions.indexOf("async function loadPredictions"), predictions.indexOf("loadPredictions();"));
  assert.doesNotMatch(loading, /readPredictionLedger\(/, "the older on-device ledger never paints a pick");
  assert.doesNotMatch(matchup, /readPredictionLedger\(|choosePredictionSnapshot\(/, "Matchup starts only from the page's copy");
});

test("the Matchup page shows no pick or reasons until the saved prediction is here", () => {
  assert.match(matchup, /const pickPending = savedModel \? null/);
  assert.match(matchup, /const winner = pickPending \? null : prediction\.winner;/);
  assert.match(matchup, /<MatchupHero [^>]*pickPending=\{pickPending\}/);
  assert.match(matchup, /\{!pickPending && <>\s*<div className="team-statistics-heading matchup-model-heading"/);
  assert.doesNotMatch(matchup, /not an official saved prediction/);
});

test("the app only reads predictions and results; it never sends any to the server", () => {
  const shared = readFileSync(new URL("../src/services/sharedPredictionLedger.js", import.meta.url), "utf8");
  const ledger = readFileSync(new URL("../src/services/predictionLedger.js", import.meta.url), "utf8");
  const results = readFileSync(new URL("../src/pages/Results.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(shared, /method:\s*["']POST|mode=grade|body:/);
  assert.doesNotMatch(ledger, /saveSharedPredictionSnapshots|gradeSharedPredictions|migrateLocalPredictionLedger/);
  for (const page of [predictions, matchup, results]) {
    assert.doesNotMatch(page, /migrateLocalPredictionLedger|savePredictionSnapshot\(|saveGradedPredictions\(/);
  }
});
