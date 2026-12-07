import test from "node:test";
import assert from "node:assert/strict";
import { createPredictionLedgerHandler, displayViewCacheKey, ledgerGameFilter, slimDisplaySnapshots } from "../api/nfl/game-stats.js";
import { providerCache } from "./serverCache.js";

// reads counts the full row reads; versionReads the small read of when the week last changed.
function fakeClient(result, version = () => ({ data: [{ updated_at: "2025-10-01T00:00:00Z", graded_at: null }], error: null })) {
  const calls = { reads: 0, versionReads: 0 };
  const from = () => {
    let columns = "*";
    const query = {
      select(cols) { columns = cols; return query; }, order() { return query; }, eq() { return query; },
      then(resolve) {
        if (columns === "updated_at,graded_at") { calls.versionReads += 1; return Promise.resolve(version()).then(resolve); }
        calls.reads += 1; return Promise.resolve(result()).then(resolve);
      },
    };
    return query;
  };
  return { calls, client: { from } };
}

function response() {
  return {
    headers: {}, statusCode: 200, body: null,
    setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; }, end() { return this; },
  };
}

// A past week, so the current-week bet re-check never runs here.
const storedRow = {
  id: 1, game_key: "2025:5:BUF:KC", season: 2025, week: 5, kickoff: "2025-10-05T20:25:00Z",
  away_code: "BUF", home_code: "KC", fourth_down_pick: "KC",
  data_quality: {
    modelVersion: "v", predictionPayload: { home: { score: 27 }, inputEvidence: { big: "x".repeat(1000) } },
    bestBetsPayload: { assessed: 3 }, bestBets: { assessed: 3 }, weather: { tempF: 50 },
  },
};
const displayRequest = { method: "GET", query: { action: "predictions", season: "2025", week: "5", bets: "display" }, headers: {} };

test("the Predictions view is built once and shared, not rebuilt for every visitor", async (t) => {
  providerCache.clear();
  t.after(() => providerCache.clear());
  const { calls, client } = fakeClient(() => ({ data: [storedRow], error: null }));
  const handler = createPredictionLedgerHandler({ createClient: () => client });
  const first = response(), second = response();
  await handler(displayRequest, first);
  await handler(displayRequest, second);
  assert.equal(first.statusCode, 200);
  assert.equal(calls.reads, 1, "one full database read for both visitors");
  assert.equal(calls.versionReads, 3, "each visit checks when the week last changed (and the build records it)");
  assert.deepEqual(second.body, first.body);
  assert.equal(first.body.snapshots.length, 1);
});

test("a failed read is reported and never kept, so the next visitor tries again", async (t) => {
  providerCache.clear();
  t.after(() => providerCache.clear());
  let fail = true;
  const { calls, client } = fakeClient(() => (fail ? { data: null, error: { message: "timeout" } } : { data: [storedRow], error: null }));
  const handler = createPredictionLedgerHandler({ createClient: () => client });
  const failed = response();
  await handler(displayRequest, failed);
  assert.equal(failed.statusCode, 500);
  fail = false;
  const ok = response();
  await handler(displayRequest, ok);
  assert.equal(ok.statusCode, 200);
  assert.equal(calls.reads, 2);
});

test("a changed pick is served at once: the shared copy is never older than the saved predictions", async (t) => {
  providerCache.clear();
  t.after(() => providerCache.clear());
  let row = storedRow, changed = "2025-10-01T00:00:00Z", graded = null;
  const { calls, client } = fakeClient(() => ({ data: [row], error: null }),
    () => ({ data: [{ updated_at: changed, graded_at: graded }], error: null }));
  const handler = createPredictionLedgerHandler({ createClient: () => client });
  const before = response();
  await handler(displayRequest, before);
  assert.equal(before.body.snapshots[0].fourthDownPick, "KC");
  row = { ...storedRow, fourth_down_pick: "BUF" };
  changed = "2025-10-02T00:00:00Z";
  const after = response();
  await handler(displayRequest, after);
  assert.equal(after.body.snapshots[0].fourthDownPick, "BUF", "the new pick, never the older copy");
  graded = "2025-10-06T03:00:00Z";
  row = { ...row, actual_winner: "BUF", actual_away_score: 24, actual_home_score: 20 };
  const final = response();
  await handler(displayRequest, final);
  assert.equal(final.body.snapshots[0].actualWinner, "BUF", "a new result also refreshes the copy");
  assert.equal(calls.reads, 3);
});

test("other reads are not shared: the Matchup page and saves always see the database", async (t) => {
  providerCache.clear();
  t.after(() => providerCache.clear());
  const { calls, client } = fakeClient(() => ({ data: [storedRow], error: null }));
  const handler = createPredictionLedgerHandler({ createClient: () => client });
  const request = { method: "GET", query: { action: "predictions", season: "2025", week: "5" }, headers: {} };
  await handler(request, response());
  await handler(request, response());
  assert.equal(calls.reads, 2);
});

test("the display view drops only the copies and audit evidence the browser never reads", () => {
  const snapshot = {
    id: 1, fourthDownPick: "KC",
    predictionPayload: { home: { score: 27 }, inputEvidence: { big: 1 } },
    bestBets: { assessed: 3 },
    dataQuality: { modelVersion: "v", predictionPayload: { home: { score: 27 } }, bestBetsPayload: { assessed: 3 }, weather: { tempF: 50 } },
  };
  const { snapshots: [slim] } = slimDisplaySnapshots({ snapshots: [snapshot], count: 1 });
  assert.deepEqual(slim.predictionPayload, { home: { score: 27 } });
  assert.deepEqual(slim.bestBets, { assessed: 3 });
  assert.deepEqual(slim.dataQuality, { modelVersion: "v", weather: { tempF: 50 } });
  assert.ok(snapshot.predictionPayload.inputEvidence, "the stored row itself is untouched");
  // With no top-level copy, the dataQuality one is the only one and stays.
  const { snapshots: [legacy] } = slimDisplaySnapshots({ snapshots: [{ dataQuality: { predictionPayload: { a: 1 }, bestBetsPayload: { b: 1 } } }] });
  assert.deepEqual(legacy.dataQuality, { predictionPayload: { a: 1 }, bestBetsPayload: { b: 1 } });
});

test("each week, view and set of finished games is kept apart", () => {
  const keys = new Set([
    displayViewCacheKey({}, 2026, 13),
    displayViewCacheKey({}, 2026, 14),
    displayViewCacheKey({ view: "results" }, 2026, 13),
    displayViewCacheKey({ historicalGames: "a,b" }, 2026, 13),
  ]);
  assert.equal(keys.size, 4);
});

test("the Matchup page reads only its own game, never the whole week", async (t) => {
  providerCache.clear();
  t.after(() => providerCache.clear());
  const filters = [];
  const query = {
    select() { return query; }, order() { return query; },
    eq(column, value) { filters.push([column, value]); return query; },
    then(resolve) { return Promise.resolve({ data: [storedRow], error: null }).then(resolve); },
  };
  const handler = createPredictionLedgerHandler({ createClient: () => ({ from: () => query }) });
  const request = { method: "GET", query: { action: "predictions", season: "2025", week: "5", away: "buf", home: "KC" }, headers: {} };
  const result = response();
  await handler(request, result);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(filters, [["season", 2025], ["week", 5], ["away_code", "BUF"], ["home_code", "KC"]]);
});

test("only plain team codes filter the read", () => {
  assert.deepEqual(ledgerGameFilter({ away: "buf", home: "KC" }), { away: "BUF", home: "KC" });
  assert.equal(ledgerGameFilter({ away: "BUF" }), null);
  assert.equal(ledgerGameFilter({ away: "KC", home: "KC" }), null);
  assert.equal(ledgerGameFilter({ away: "KC,BUF", home: "LAR" }), null);
});
