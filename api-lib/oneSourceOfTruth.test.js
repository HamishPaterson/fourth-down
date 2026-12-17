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

test("the page sends the fingerprint of its copy and keeps that copy when the server says it is current", async (t) => {
  const { fetchWeekDisplayView } = await import("../src/services/sharedPredictionLedger.js");
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const urls = [];
  let reply = { unchanged: true, hash: "abc", count: 1 };
  globalThis.fetch = async (url) => { urls.push(String(url)); return { ok: true, text: async () => JSON.stringify(reply) }; };
  assert.deepEqual(await fetchWeekDisplayView({ season: 2026, week: 14, have: "abc" }), { unchanged: true, hash: "abc", rows: null });
  assert.match(urls[0], /season=2026&week=14&bets=display&have=abc/);
  reply = { hash: "def", snapshots: [{ id: 1, listView: true }] };
  const fresh = await fetchWeekDisplayView({ season: 2026, week: 14 });
  assert.doesNotMatch(urls[1], /have=/);
  assert.deepEqual(fresh, { unchanged: false, hash: "def", rows: [{ id: 1, listView: true, shared: true }] });
  assert.match(predictions, /const rows = result\.unchanged \? view\?\.all \|\| \[\] : result\.rows;/);
});

test("a busy server is tried again by itself; being signed out or leaving the page is not", async (t) => {
  const { fetchWeekDisplayView } = await import("../src/services/sharedPredictionLedger.js");
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let requests = 0, statuses = [500, 504, 200];
  globalThis.fetch = async () => {
    const status = statuses[Math.min(requests++, statuses.length - 1)];
    return { ok: status === 200, status, text: async () => (status === 504 ? "Gateway timeout" : JSON.stringify(status === 200 ? { hash: "h", snapshots: [{ id: 1 }] } : { error: "busy" })) };
  };
  const ask = (more) => fetchWeekDisplayView({ season: 2026, week: 15, retryAfterMs: [1, 1], ...more });
  assert.equal((await ask()).rows.length, 1);
  assert.equal(requests, 3);
  for (const [list, expected] of [[[500], 3], [[401], 1], [[403], 1]]) {
    requests = 0; statuses = list;
    await assert.rejects(ask());
    assert.equal(requests, expected, `status ${list[0]}`);
  }
  requests = 0; statuses = [500];
  const leaving = new AbortController();
  const left = ask({ signal: leaving.signal, retryAfterMs: [20, 20] });
  setTimeout(() => leaving.abort(), 5);
  await assert.rejects(left, { name: "AbortError" });
  assert.equal(requests, 1);
});

test("Matchup never starts from the page's small list row; it waits for its own full copy of the game", () => {
  assert.match(matchup, /const suppliedSnapshot = savedPrediction\?\.listView \? null :/);
});
