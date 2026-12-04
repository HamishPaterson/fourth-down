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
  assert.match(predictions, /let ledger = serverRows\(readPredictionLedger\(\)\);/);
  assert.match(predictions, /ledger = serverRows\(sharedLedger\.rows\);/);
  assert.match(predictions, /return serverRows\(saved\);/);
});

test("the Matchup page shows no pick or reasons until the saved prediction is here", () => {
  assert.match(matchup, /const pickPending = officialSnapshot \? null/);
  assert.match(matchup, /const winner = pickPending \? null : prediction\.winner;/);
  assert.match(matchup, /<MatchupHero [^>]*pickPending=\{pickPending\}/);
  assert.match(matchup, /\{!pickPending && <>\s*<div className="team-statistics-heading matchup-model-heading"/);
  assert.doesNotMatch(matchup, /not an official saved prediction/);
});
