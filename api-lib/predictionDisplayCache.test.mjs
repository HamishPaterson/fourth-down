import test from "node:test";
import assert from "node:assert/strict";
import { createPredictionLedgerHandler, displayViewCacheKey, displayHash, ledgerGameFilter, listViewSnapshot,
  refreshWeekDisplayView, slimDisplaySnapshots } from "../api/nfl/game-stats.js";
import { providerCache } from "./serverCache.js";

// reads counts the full row reads, listReads the small list of the week's games; versionReads the small read of when the week last changed.
function fakeClient(result, version = () => ({ data: [{ updated_at: "2025-10-01T00:00:00Z", graded_at: null }], error: null })) {
  const calls = { reads: 0, listReads: 0, versionReads: 0, newsReads: 0 };
  const from = (table) => {
    let columns = "*";
    if (table === "prediction_news_updates") {
      const news = { select() { return news; }, eq() { return news; },
        then(resolve) { calls.newsReads += 1; return Promise.resolve({ data: [], error: null }).then(resolve); } };
      return news;
    }
    const query = {
      select(cols) { columns = cols; return query; }, order() { return query; }, eq() { return query; },
      async maybeSingle() { if (columns !== "*") calls.reads += 1; const { data, error } = result(); if (columns === "*") return { data: data?.[0], error }; return { data: withStoredSnapshot(data?.[0]), error }; },
      then(resolve) {
        if (columns === "updated_at,graded_at") { calls.versionReads += 1; return Promise.resolve(version()).then(resolve); }
        if (columns === "id,updated_at,graded_at") { calls.listReads += 1; return Promise.resolve(result()).then(resolve); }
        calls.reads += 1; return Promise.resolve(result()).then(resolve);
      },
    };
    return query;
  };
  return { calls, client: { from } };
}

// The page asks for the stored snapshot alone, not the whole data_quality column.
const withStoredSnapshot = (row) => row && ({ ...row, data_quality: undefined, stored_snapshot: row.data_quality.snapshot ?? null });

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
  assert.ok(calls.listReads >= 2, "the failed read was not kept");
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

test("each week and view is kept apart; the browser cannot split the copy", () => {
  const keys = new Set([
    displayViewCacheKey({}, 2026, 13),
    displayViewCacheKey({}, 2026, 14),
    displayViewCacheKey({ view: "results" }, 2026, 13),
  ]);
  assert.equal(keys.size, 3);
  assert.equal(displayViewCacheKey({ historicalGames: "a,b" }, 2026, 13), displayViewCacheKey({}, 2026, 13),
    "which games are finished is decided by the server, so every device shares one copy");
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
  const news = { select() { return news; }, eq() { return news; }, then(resolve) { return Promise.resolve({ data: [], error: null }).then(resolve); } };
  const handler = createPredictionLedgerHandler({ createClient: () => ({ from: (table) => (table === "prediction_news_updates" ? news : query) }) });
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

test("a device that already holds the current copy downloads nothing", async (t) => {
  providerCache.clear();
  t.after(() => providerCache.clear());
  const { client } = fakeClient(() => ({ data: [storedRow], error: null }));
  const handler = createPredictionLedgerHandler({ createClient: () => client });
  const first = response();
  await handler(displayRequest, first);
  assert.match(first.body.hash, /^[0-9a-f]{20}$/);
  assert.equal(first.body.version, undefined, "the week's version stays on the server");
  const again = response();
  await handler({ ...displayRequest, query: { ...displayRequest.query, have: first.body.hash } }, again);
  assert.deepEqual({ ...again.body, source: undefined }, { unchanged: true, hash: first.body.hash, count: first.body.count, source: undefined });
  assert.equal(again.body.snapshots, undefined);
  const stale = response();
  await handler({ ...displayRequest, query: { ...displayRequest.query, have: "older" } }, stale);
  assert.equal(stale.body.snapshots.length, 1, "an older copy gets the full list");
});

test("the fingerprint ignores when the server last checked, not what is shown", () => {
  const rows = [{ fourthDownPick: "KC", displayBestBetsAsOf: "2025-10-01T00:00:00Z" }];
  assert.equal(displayHash(rows), displayHash([{ ...rows[0], displayBestBetsAsOf: "2025-10-02T00:00:00Z" }]));
  assert.notEqual(displayHash(rows), displayHash([{ ...rows[0], fourthDownPick: "BUF" }]));
});

test("a list row is small and display-ready: the TD pick is worked out on the server", () => {
  const now = new Date("2025-10-05T10:00:00Z");
  const odds = { id: "e", bookmakers: [{ key: "b", markets: [{ key: "h2h" }, { key: "spreads" }, { key: "totals" }, { key: "player_anytime_td" }] }] };
  const snapshot = {
    id: 1, kickoff: "2025-10-05T20:25:00Z", fourthDownPick: "KC", game: { oddsEvent: odds },
    personnelViews: { big: 1 }, playerProjections: [{ name: "x" }], predictionPayload: { a: 1 }, lockProvenance: {},
    bestBets: { assessed: 3, quarantinedOffers: [1], anytimeTdScorer: { selection: "x" },
      marketDiagnostics: { playerMarkets: 4, playerFailureCounts: {}, perOffer: [1, 2, 3] } },
    dataQuality: { weather: { tempF: 50 }, bestBets: { assessed: 3 } },
  };
  const seen = [];
  const row = listViewSnapshot(snapshot, now, {
    selectTdModelPick: (input) => { seen.push(input.playerProjections); return { selection: "model" }; },
    tdBettingDisplay: (scorer) => ({ ...scorer, shown: true }),
  });
  assert.equal(row.listView, true);
  assert.deepEqual(seen, [snapshot.playerProjections], "worked out from the full saved row");
  assert.deepEqual(row.bestBets.anytimeTdModelPick, { selection: "model" });
  assert.deepEqual(row.bestBets.anytimeTdScorer, { selection: "x", shown: true });
  assert.equal(row.bestBets.quarantinedOffers, undefined);
  assert.deepEqual(row.bestBets.marketDiagnostics, { playerFailureCounts: {}, playerMarkets: 4 });
  assert.deepEqual(row.dataQuality, { weather: { tempF: 50 } });
  for (const key of ["personnelViews", "playerProjections", "predictionPayload", "lockProvenance"]) assert.equal(row[key], undefined);
  assert.deepEqual(row.game.oddsEvent.bookmakers[0].markets.map((m) => m.key), ["h2h", "spreads", "totals"]);
  assert.equal(snapshot.game.oddsEvent.bookmakers[0].markets.length, 4, "the stored row itself is untouched");
  const later = listViewSnapshot(snapshot, new Date("2025-10-06T03:00:00Z"), {
    selectTdModelPick: () => assert.fail("a finished game keeps its bets as saved"), tdBettingDisplay: () => assert.fail("no re-check") });
  assert.equal(later.bestBets.anytimeTdModelPick, undefined);
});

test("saves in a burst rebuild the week's copy once, after they stop", async () => {
  const rebuilt = [], kept = [];
  const cache = { rebuild: (key, build) => { rebuilt.push(key); return Promise.resolve({ key }); } };
  const options = { cache, background: (promise) => kept.push(promise), quietMs: 20 };
  const first = refreshWeekDisplayView({}, 2025, 5, options);
  const second = refreshWeekDisplayView({}, "2025", "5", options);
  refreshWeekDisplayView({}, 2025, 6, options);
  assert.equal(first, second, "the second save joins the waiting rebuild");
  await Promise.all(kept);
  assert.deepEqual(rebuilt.sort(), [displayViewCacheKey({}, 2025, 5), displayViewCacheKey({}, 2025, 6)]);
  assert.equal(kept.length, 2, "the server keeps running until each rebuild is done");
  assert.equal(await refreshWeekDisplayView({}, null, 5, options), null);
});
