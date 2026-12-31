import process from "node:process";
import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createCachedSchedule, sharedScheduleLoader, SCHEDULE_SHARED_TTL_MS, SCHEDULE_SHARED_STALE_MS, createPredictionRefreshHandler, INJURY_REFRESH_START_BUDGET_MS, predictionRefreshContext, validatePredictionRefreshBatch } from "./predictionRefresh.js";
import { pickIsFinal } from "../src/services/pickStatus.js";
import { validateWeeklyOpponentNetwork, loadWeeklyOpponentNetwork, NFL_TEAMS, createOpponentNetworkHandler } from "../api/nfl/opponent-network.js";
import { completePrediction, personnelSignature, retainPrediction } from "./predictionEligibility.js";
import { predictionFeatureStatus, PREDICTION_FEATURE_VERSION, MATCHUP_INTELLIGENCE_SCHEMA_VERSION } from "../src/services/predictionFeatures.js";
import { applyPredictionSnapshot } from "../src/services/predictionSnapshot.js";
import gameStats, { snapshotToDatabase, databaseToSnapshot } from "../api/nfl/game-stats.js";
import { FULL_MODEL_VERSION, FULL_MODEL_KEY } from "../src/services/gamePredictionService.js";
import { BEST_BETS_CANDIDATE_VERSION } from "../src/services/bestBetsService.js";
import { createServerPredictionGenerator, createServerPredictionInputLoader, refreshSavedBestBets } from "./serverPredictions.js";
import dataset from "../api/nfl/nflverse-team-metrics.js";
import externalFactors from "../src/services/externalFactors2026Data.js";
import playerArtifact from "../data/nflverse-player-metrics.js";
import { playerMetricsResponse } from "./playerMetrics.js";
import { compareTeams } from "../api/nfl/play-by-play.js";
import { PLAYER_PROJECTION_METHOD } from "../src/services/playerPropPolicy.js";
import { PERSONNEL_VIEW_VERSION, AVAILABILITY_POLICY_VERSION } from "./personnelView.js";
import { findOddsForGame, resolveOddsForGame } from "../src/services/oddsApi.js";
import { buildPredictionSnapshot } from "../src/services/predictionSnapshot.js";

const NOW = new Date("2026-10-15T05:00:00Z"), KICKOFF = "2026-10-18T17:00:00Z";
const games = Array.from({ length: 14 }, (_, i) => ({
  season: 2026, week: 6, away: NFL_TEAMS[2 * i], home: NFL_TEAMS[2 * i + 1], sourceDate: KICKOFF,
}));
const context = { season: 2026, week: 6, cutoff: KICKOFF, games };
const network = { season: 2026, week: 6, games: [{ season: 2026, week: 5 }],
  ratings: Object.fromEntries(NFL_TEAMS.map((team, i) => [team, {
    offense: i / 10, defense: -i / 10, overall: i / 5, scheduleStrength: i / 20, games: 4,
  }])) };
const response = () => ({ statusCode: 200, calls: 0, setHeader() {},
  status(n) { this.statusCode = n; return this; }, json(b) { this.calls++; this.body = b; return this; } });
function fixture(game, now = NOW) {
  const personnelView = (team) => ({
    version: PERSONNEL_VIEW_VERSION, availabilityPolicy: AVAILABILITY_POLICY_VERSION, team, season: game.season, week: game.week,
    cutoff: KICKOFF, chart: { available: true, observedAt: "2026-10-14T00:00:00Z" },
    live: { available: false, observedAt: null }, players: [],
    quarterback: { resolved: true, conflict: false }, units: {
      front: { available: false }, LB: { available: false }, DB: { available: false },
    },
  });
  const signals = ["rushMatchup", "passMatchup", "successMatchup", "explosiveMatchup", "pressureMatchup",
    "thirdDownMatchup", "redZoneMatchup"].map((layer) => ({
    layer, available: true, matchups: { away: { confidence: .6 }, home: { confidence: .6 } },
  }));
  const situational = { available: true, signals: [
    { key: "thirdDown", available: true }, { key: "redZone", available: true },
  ] };
  const candidates = [{ market: "Moneyline", selection: game.away, modelProbability: .65, decimalOdds: 2 }];
  return {
    season: game.season, week: game.week, kickoff: game.sourceDate, awayCode: game.away, homeCode: game.home,
    fourthDownPick: game.away, fourthDownAwayScore: 24, fourthDownHomeScore: 20,
    fourthDownAwayWinProbability: .65, fourthDownHomeWinProbability: .35, confidenceScore: .7,
    modelVersion: FULL_MODEL_VERSION, modelKey: FULL_MODEL_KEY,
    predictionFeatureVersion: PREDICTION_FEATURE_VERSION, opponentNetworkStatus: "available",
    personnelVersion: PERSONNEL_VIEW_VERSION,
    personnelViews: { away: personnelView(game.away), home: personnelView(game.home) },
    predictionPayload: { winner: game.away, away: { score: 24 }, home: { score: 20 }, total: 44, continuousMargin: -4,
      externalFactors2026: { active: true, totalExternalAdjustment: -2 },
      awayWinProbability: .65, homeWinProbability: .35,
      modelLayers: { opponentNetwork: { available: true, homePoints: -.5, awayPoints: .5, confidence: .6 } },
      matchupIntelligence: { schemaVersion: MATCHUP_INTELLIGENCE_SCHEMA_VERSION, signals, situational } },
    playerProjections: { available: true, method: PLAYER_PROJECTION_METHOD, away: { players: [{ position: "QB" }] }, home: { players: [{ position: "QB" }] } },
    dataQuality: {
      personnelTiming: { cutoff: KICKOFF },
      sources: { odds: { available: true }, opponentNetwork: { available: true } },
    },
    bestBets: { candidateVersion: BEST_BETS_CANDIDATE_VERSION, candidates, recommendations: candidates, assessed: 1 },
    generatedAt: now.toISOString(), snapshotAt: now.toISOString(),
  };
}
function database(snapshots = []) {
  const rows = snapshots.map((s, i) => ({ ...snapshotToDatabase(s), id: `p${i}`, updated_at: `v${i}` }));
  const writes = [], reads = [], locked = JSON.stringify({
    id: "bb998fce-9992-423a-8581-e14ce4e2a8b7", status: "locked", odds: 3.4,
    legs: [
      { playerId: "locked-player", market: "Moneyline", selection: "HOU", decimalOdds: 1.8 },
      { playerId: "locked-player-2", market: "Receiving yards", selection: "Over 45.5", decimalOdds: 1.9 },
    ],
  });
  let version = 100;
  return { rows, writes, reads, locked, from(table) {
    reads.push(table);
    assert.equal(table, "prediction_snapshots", "Prediction refresh must never query or write Weekly Multi or provider odds");
    const filters = []; let operation, payload;
    const execute = async (single = false) => {
      let selected = rows.filter((row) => filters.every((f) => f(row)));
      if (operation === "insert") {
        selected = [{ ...payload, id: `new${version++}`, updated_at: `v${version}` }];
        rows.push(...selected); writes.push(table);
      } else if (operation === "update") {
        selected.forEach((row) => Object.assign(row, payload, { updated_at: `v${version++}` }));
        writes.push(...selected.map(() => table));
      }
      return { data: single ? selected[0] || null : selected, error: null };
    };
    return { select() { return this; }, eq(k, v) { filters.push((r) => r[k] === v); return this; },
      is(k, v) { filters.push((r) => (r[k] ?? null) === v); return this; },
      insert(row) { operation = "insert"; payload = row; return this; },
      update(row) { operation = "update"; payload = row; return this; },
      maybeSingle() { return execute(true); }, single() { return execute(true); },
      then(resolve, reject) { return execute().then(resolve, reject); } };
  } };
}
let secret, key;
beforeEach(() => {
  secret = process.env.CRON_SECRET; key = process.env.BALLDONTLIE_API_KEY;
  process.env.CRON_SECRET = "mock-refresh-secret"; process.env.BALLDONTLIE_API_KEY = "mock-provider-secret";
});
afterEach(() => {
  if (secret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = secret;
  if (key === undefined) delete process.env.BALLDONTLIE_API_KEY; else process.env.BALLDONTLIE_API_KEY = key;
});
async function run({ db = database(), dryRun = true, method = "POST", authorization = "Bearer mock-refresh-secret",
  build = fixture, body = {}, ...overrides } = {}) {
  let loads = 0, generators = 0, generated = 0;
  const dependencies = {
    batchLimit: 14,
    getNow: () => NOW, createClient: () => db, readSchedule: async () => [],
    resolveContext: () => context, readOdds: async () => ({ stored: true }),
    loadNetwork: async () => { loads++; return structuredClone(network); },
    createGenerator: ({ weeklyNetwork }) => {
      generators++; assert.equal(weeklyNetwork.week, 6);
      return async (game, odds) => { generated++; return build(game, NOW, odds); };
    }, ...overrides,
  };
  const handler = createPredictionRefreshHandler(dependencies);
  const res = response();
  await handler({ method, headers: { authorization }, body: { dryRun, ...body } }, res);
  return { db, res, loads, generators, generated };
}

test("protected refresh authenticates before any input, rejects wrong method and defaults GET to no writes", async () => {
  const bad = await run({ authorization: "Bearer incorrect", readSchedule: () => assert.fail("unauthorized read") });
  assert.equal(bad.res.statusCode, 401);
  assert.equal((await run({ method: "DELETE" })).res.statusCode, 405);
  const get = await run({ method: "GET", dryRun: false });
  assert.equal(get.res.body.dryRun, true); assert.deepEqual(get.db.writes, []);
});
test("one validated network is reused across 14 games; dry run writes nothing and keeps locked Multi unchanged", async () => {
  const { res, db, loads, generators, generated } = await run();
  const lockedBefore = db.locked;
  assert.equal(res.statusCode, 200, res.body.reason);
  assert.equal(res.calls, 1); assert.equal(loads, 1); assert.equal(generators, 1); assert.equal(generated, 14);
  assert.equal(res.body.predictions.length, 14);
  assert.ok(res.body.predictions.every((p) => p.network && p.phase1 && p.phase2a && p.thirdDown && p.redZone && p.complete));
  assert.ok(Array.isArray(res.body.thinSampleFlags), "thin-sample check runs on every weekly refresh");
  assert.deepEqual(db.writes, []);
  assert.ok(db.locked.includes("bb998fce"));
  assert.equal(db.locked, lockedBefore);
});
test("all 14 predictions validated before first write; successful refresh only writes prediction_snapshots", async () => {
  let built = 0;
  const result = await run({ dryRun: false, build: (game) => { built++; return fixture(game); },
    savePrediction: async (client, snapshot) => {
      assert.equal(built, 14);
      const { saveAuthoritativePrediction } = await import("./serverPredictions.js");
      return saveAuthoritativePrediction(client, snapshot, NOW);
    } });
  assert.equal(result.res.statusCode, 200, result.res.body.reason);
  assert.equal(result.db.writes.length, 14);
  assert.deepEqual(new Set(result.db.writes), new Set(["prediction_snapshots"]));
  assert.ok(result.db.rows.map(databaseToSnapshot).every((s) => predictionFeatureStatus(s).complete));
});
for (const missing of ["thirdDown", "redZone", "network", "phase1", "candidate", "nonfinite", "margin", "total", "probability", "players"]) {
  test(`failed ${missing} batch performs zero prediction/Multi writes and returns one error`, async () => {
    const result = await run({ dryRun: false, build(game) {
      const s = fixture(game);
      if (game !== games[13]) return s;
      if (missing === "thirdDown" || missing === "redZone") {
        s.predictionPayload.matchupIntelligence.signals = s.predictionPayload.matchupIntelligence.signals
          .filter((signal) => signal.layer !== `${missing}Matchup`);
      }
      if (missing === "network") s.opponentNetworkStatus = "unavailable";
      if (missing === "phase1") s.predictionPayload.matchupIntelligence.signals.shift();
      if (missing === "candidate") delete s.bestBets.candidates;
      if (missing === "nonfinite") s.predictionPayload.continuousMargin = Infinity;
      if (missing === "margin") delete s.predictionPayload.continuousMargin;
      if (missing === "total") s.predictionPayload.total++;
      if (missing === "probability") s.fourthDownAwayWinProbability = .99;
      if (missing === "players") s.playerProjections.home.players = [];
      return s;
    } });
    assert.equal(result.res.statusCode, 502); assert.equal(result.res.calls, 1);
    assert.deepEqual(result.db.writes, []);
  });
}
test("Phase2A-missing v11 records upgrade, complete current schema is reused irrespective of age", async () => {
  assert.equal(predictionFeatureStatus(fixture(games[0])).complete, true,
    JSON.stringify(predictionFeatureStatus(fixture(games[0]))));
  assert.doesNotThrow(() => validatePredictionRefreshBatch(games.map((game) => fixture(game)), context, NOW));
  const old = games.map((g) => ({ ...fixture(g), authoritative: true, predictionFeatureVersion: undefined }));
  const updated = await run({ db: database(old), dryRun: false });
  assert.equal(updated.res.statusCode, 200, updated.res.body.reason); assert.equal(updated.db.writes.length, 14);
  const current = games.map((g) => ({ ...fixture(g, new Date("2026-10-12T00:00Z")), authoritative: true }));
  const reused = await run({ db: database(current), dryRun: false, build: () => assert.fail("must reuse") });
  assert.equal(reused.res.statusCode, 200, reused.res.body.reason);
  assert.equal(reused.res.body.reused, 14); assert.deepEqual(reused.db.writes, []);
});
const coreOddsEvent = (game) => ({
  id: `odds-${game.away}-${game.home}`, away_team: game.away, home_team: game.home,
  commence_time: game.sourceDate,
  bookmakers: ["book-one", "book-two"].map((key) => ({ key, markets: [
    { key: "h2h", outcomes: [{ name: game.away, price: 1.9 }, { name: game.home, price: 2 }] },
    { key: "spreads", outcomes: [{ name: game.away, point: -1.5, price: 1.9 }] },
    { key: "totals", outcomes: [{ name: "Over", point: 44.5, price: 1.9 }] },
  ] })),
});

for (const missingPlayerWeek of [false, true]) {
test(`NE-DET server generation with Week 10 player inputs ${missingPlayerWeek ? "missing" : "available"}`, async (t) => {
  const now = new Date("2026-11-11T00:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
  // External factors only apply to the week after the newest completed one; simulate Week 10.
  const completed = externalFactors.maxCompletedWeek;
  externalFactors.maxCompletedWeek = 9;
  t.after(() => { externalFactors.maxCompletedWeek = completed; });
  const away = dataset.metricsByWeek[10].NE, home = dataset.metricsByWeek[10].DET;
  const game = { season: 2026, week: 10, away: "NE", home: "DET",
    sourceDate: away.expectedLineup.cutoff, weather: { dome: true } };
  const event = coreOddsEvent(game);
  event.bookmakers.forEach((book) => {
    book.last_update = now.toISOString();
    book.markets.forEach((market) => market.outcomes.forEach((outcome) => { outcome.price = 100; }));
  });
  const roster = (team, metrics) => ({
    team, sourceAsOf: now.toISOString(),
    groups: { players: metrics.expectedLineup.roster.map((player) => ({
      id: `live-${player.gsisId}`, gsisId: player.gsisId, fullName: player.name, team,
      position: player.position, depthChartPosition: player.position, depthChartOrder: player.rank,
      status: "Active", injuryStatus: "Active",
    })) },
  });
  const source = missingPlayerWeek ? {
    ...playerArtifact,
    playerMetricsByWeek: { ...playerArtifact.playerMetricsByWeek, 10: undefined },
  } : playerArtifact;
  const playerMetrics = playerMetricsResponse(source, { season: 2026, week: 10, away: "NE", home: "DET" });
  assert.equal(playerMetrics.available, !missingPlayerWeek);
  if (missingPlayerWeek) assert.equal(playerMetrics.reason, "Exact prediction-week player data unavailable");
  let generated;
  const result = await run({
    getNow: () => now,
    resolveContext: () => ({ season: 2026, week: 10, cutoff: game.sourceDate, games: [game] }),
    loadNetwork: async () => ({ ...network, week: 10 }),
    readOdds: async () => ({ events: [event] }),
    createGenerator: () => {
      const generate = createServerPredictionGenerator({ loadInputs: () => ({
      playByPlay: Promise.resolve({ season: 2026, week: 10, away, home, modelLayers: compareTeams(away, home, 10) }),
      teamForm: Promise.resolve({}),
      opponentNetwork: Promise.resolve({ available: true,
        modelLayer: { available: true, awayPoints: .3, homePoints: -.3, confidence: .6 } }),
      playerMetrics: Promise.resolve(playerMetrics),
      awayRoster: Promise.resolve(roster("NE", away)), homeRoster: Promise.resolve(roster("DET", home)),
      }) });
      return async (...args) => { generated = await generate(...args); return generated; };
    },
  });
  if (missingPlayerWeek) {
    assert.equal(result.res.statusCode, 502);
    assert.equal(result.res.body.reason, "NE at DET: Incomplete current-model prediction: playerProjections");
  } else {
    assert.equal(result.res.statusCode, 200, result.res.body.reason);
    assert.equal(generated.playerProjections.available, true);
    assert.equal(completePrediction(generated), true);
    assert.equal(generated.bestBets.marketDiagnostics.bookmakerCount, 2);
    assert.ok(generated.bestBets.marketDiagnostics.marketCount > 0);
    assert.ok(generated.bestBets.assessed > 0);
  }
  assert.deepEqual(result.db.writes, []);
});
}

const noOddsSnapshot = (game) => ({
  ...fixture(game), authoritative: true,
  bestBets: { candidateVersion: BEST_BETS_CANDIDATE_VERSION, available: false,
    candidates: [], recommendations: [], assessed: 1, qualified: 0,
    marketDiagnostics: { bookmakerCount: 0, marketCount: 0 } },
});

test("missing external-factor evidence resumes in two-game batches and persists once without changing Best Bets or TD evidence", async () => {
  const slate = games.slice(0, 5);
  const snapshots = slate.map((game) => {
    const snapshot = { ...fixture(game), authoritative: true };
    delete snapshot.predictionPayload.externalFactors2026;
    snapshot.bestBets.anytimeTdModelPick = { modelPickEligible: true, playerName: "Fixture Scorer",
      personnelId: "fixture-scorer", modelProbability: .6 };
    return snapshot;
  });
  const db = database(snapshots.reverse()), generated = [];
  for (const [round, expected] of [2, 2, 1, 0].entries()) {
    const result = await run({
      db, dryRun: false, batchLimit: undefined,
      resolveContext: () => ({ ...context, games: [...slate].reverse() }),
      build(game) {
        generated.push(`${game.away}:${game.home}`);
        const snapshot = fixture(game);
        snapshot.bestBets = structuredClone(snapshots.find((s) => s.awayCode === game.away).bestBets);
        return snapshot;
      },
    });
    assert.equal(result.res.statusCode, 200, result.res.body.reason);
    assert.equal(result.res.body.regenerated, expected);
    assert.equal(result.res.body.remaining, Math.max(0, 5 - (round + 1) * 2));
    assert.equal(result.res.body.complete, round >= 2);
    assert.ok(result.res.body.processed <= 2);
  }
  assert.deepEqual(generated, [...slate].sort((a, b) =>
    `${a.away}:${a.home}`.localeCompare(`${b.away}:${b.home}`)).map((g) => `${g.away}:${g.home}`));
  assert.equal(db.writes.length, 5);
  for (const row of db.rows) {
    const saved = databaseToSnapshot(row);
    const external = saved.predictionPayload.externalFactors2026;
    assert.equal(external.active, true);
    assert.ok(Number.isFinite(external.totalExternalAdjustment) && Math.abs(external.totalExternalAdjustment) <= 2);
    assert.deepEqual(saved.bestBets, snapshots.find((s) => s.awayCode === saved.awayCode).bestBets);
  }
});

for (const state of ["frozen", "graded", "gradedAt", "started"]) {
  test(`missing external-factor evidence does not regenerate ${state} authority`, async () => {
    const snapshot = { ...fixture(games[0]), authoritative: true };
    delete snapshot.predictionPayload.externalFactors2026;
    if (state === "frozen") snapshot.frozenAt = NOW.toISOString();
    if (state === "graded") snapshot.actualWinner = games[0].away;
    if (state === "gradedAt") snapshot.gradedAt = NOW.toISOString();
    const result = await run({
      db: database([snapshot]), dryRun: false,
      getNow: () => state === "started" ? new Date(KICKOFF) : NOW,
      resolveContext: () => ({ ...context, games: [games[0]] }),
      build: () => assert.fail("protected external-factor snapshot must never regenerate"),
    });
    assert.equal(result.generated, 0);
    assert.deepEqual(result.db.writes, []);
  });
}

test("regeneration cannot save an inactive external-factor result", async () => {
  const snapshot = { ...fixture(games[0]), authoritative: true };
  delete snapshot.predictionPayload.externalFactors2026;
  const result = await run({
    db: database([snapshot]), dryRun: false,
    resolveContext: () => ({ ...context, games: [games[0]] }),
    build: () => structuredClone(snapshot),
  });
  assert.equal(result.res.statusCode, 502);
  assert.match(result.res.body.reason, /Missing current active external-factor evidence/);
  assert.deepEqual(result.db.writes, []);
});

test("14-game refresh resumes deterministic two-game batches without rebuilding repaired authority", async (t) => {
  const started = performance.now();
  const slate = games.map((game, index) => ({ ...game, sourceDate: `2026-10-18T${17 + index % 3}:00:00Z` }));
  const ordered = [...slate].sort((a, b) => a.sourceDate.localeCompare(b.sourceDate) ||
    `${a.away}:${a.home}`.localeCompare(`${b.away}:${b.home}`));
  const repaired = ordered.slice(0, 7).map((game) => ({
    ...fixture(game), authoritative: true,
    bestBets: { ...fixture(game).bestBets, qualified: 0, recommendations: [],
      marketDiagnostics: { bookmakerCount: 2, marketCount: 6 } },
  }));
  const stale = ordered.slice(7).map((game) => {
    const snapshot = noOddsSnapshot(game);
    snapshot.bestBets.assessed = 0;
    return snapshot;
  });
  const db = database([...stale, ...repaired].reverse());
  const generated = [];
  let rounds = 0, result;
  do {
    result = await run({
      db, dryRun: false, batchLimit: undefined,
      resolveContext: () => ({ ...context, games: [...slate].reverse() }),
      readOdds: async () => ({ events: slate.map(coreOddsEvent).reverse() }),
      build(game) {
        generated.push(`${game.away}:${game.home}`);
        const snapshot = fixture(game);
        snapshot.bestBets.marketDiagnostics = { bookmakerCount: 2, marketCount: 6 };
        return snapshot;
      },
    });
    assert.equal(result.res.statusCode, 200, result.res.body.reason);
    assert.ok(result.res.body.processed <= 2);
    assert.equal(result.res.body.regenerated, Math.min(2, 7 - rounds * 2));
    assert.equal(result.res.body.reused, 7 + rounds * 2);
    assert.equal(result.res.body.remaining, Math.max(0, 7 - (rounds + 1) * 2));
    rounds++;
  } while (!result.res.body.complete && rounds < 5);
  assert.equal(rounds, 4);
  assert.deepEqual(generated, ordered.slice(7).map((game) => `${game.away}:${game.home}`));
  assert.equal(db.writes.length, 7);
  for (const snapshot of repaired) {
    assert.deepEqual(databaseToSnapshot(db.rows.find((row) =>
      row.away_code === snapshot.awayCode && row.home_code === snapshot.homeCode)).bestBets, snapshot.bestBets);
  }
  assert.ok(performance.now() - started < 5000, "bounded fixture must remain well below 60 seconds");
  t.diagnostic(`14-game resume fixture completed four bounded calls in ${(performance.now() - started).toFixed(1)}ms`);
});

for (const diagnostics of [
  { bookmakerCount: 0, marketCount: 0 },
  { bookmakerCount: 0, marketCount: 3 },
  { bookmakerCount: 2, marketCount: 0 },
]) {
  test(`pre-kickoff no-odds snapshot regenerates with current exact-match odds: ${JSON.stringify(diagnostics)}`, async () => {
    const saved = noOddsSnapshot(games[0]);
    saved.bestBets.marketDiagnostics = diagnostics;
    assert.equal(completePrediction(saved), true, "exercise the reuse gate, not the existing assessed=0 rejection");
    const event = coreOddsEvent(games[0]);
    const result = await run({
      db: database([saved]), dryRun: false,
      resolveContext: () => ({ ...context, games: [games[0]] }),
      readOdds: async () => ({ events: [event] }),
      build(game, now, odds) {
        const received = findOddsForGame(odds.events, game);
        assert.deepEqual(received.bookmakers, event.bookmakers);
        const snapshot = fixture(game, now);
        snapshot.bestBets.marketDiagnostics = {
          bookmakerCount: received.bookmakers.length,
          marketCount: received.bookmakers.reduce((total, book) => total + book.markets.length, 0),
        };
        snapshot.game = { ...game, oddsEvent: received };
        return snapshot;
      },
    });
    assert.equal(result.res.statusCode, 200, result.res.body.reason);
    assert.equal(result.generated, 1);
    assert.equal(result.res.body.reused, 0);
    assert.equal(result.db.writes.length, 1);
    const refreshed = databaseToSnapshot(result.db.rows[0]);
    assert.deepEqual(refreshed.game.oddsEvent.bookmakers, event.bookmakers);
    assert.deepEqual(refreshed.bestBets.marketDiagnostics, { bookmakerCount: 2, marketCount: 6 });
  });
}

test("production-shaped snapshot with zero assessed markets regenerates with current odds", async () => {
  const saved = noOddsSnapshot(games[0]);
  saved.bestBets.assessed = 0;
  const event = coreOddsEvent(games[0]);
  const result = await run({
    db: database([saved]), dryRun: false,
    resolveContext: () => ({ ...context, games: [games[0]] }),
    readOdds: async () => ({ events: [event] }),
    build(game, now, odds) {
      assert.deepEqual(findOddsForGame(odds.events, game).bookmakers, event.bookmakers);
      return fixture(game, now);
    },
  });
  assert.equal(result.res.statusCode, 200, result.res.body.reason);
  assert.equal(result.generated, 1);
  assert.equal(result.db.writes.length, 1);
});

test("assessed markets with zero qualified recommendations remain reusable", async () => {
  const saved = noOddsSnapshot(games[0]);
  Object.assign(saved.bestBets, { available: true, assessed: 6, qualified: 0,
    marketDiagnostics: { bookmakerCount: 2, marketCount: 6 } });
  const result = await run({
    db: database([saved]), dryRun: false,
    resolveContext: () => ({ ...context, games: [games[0]] }),
    readOdds: async () => ({ events: [coreOddsEvent(games[0])] }),
    build: () => assert.fail("assessed markets with no qualifying bets must be reused"),
  });
  assert.equal(result.res.statusCode, 200, result.res.body.reason);
  assert.equal(result.res.body.reused, 1);
  assert.deepEqual(result.db.writes, []);
});

for (const kind of ["unavailable", "different-matchup", "different-kickoff", "empty-markets", "empty-outcomes"]) {
  test(`no-odds snapshot remains reusable when current odds are ${kind}`, async () => {
    const event = coreOddsEvent(games[0]);
    if (kind === "different-matchup") event.home_team = games[1].home;
    if (kind === "different-kickoff") event.commence_time = "2026-10-19T17:00:00Z";
    if (kind === "empty-markets") event.bookmakers.forEach((book) => { book.markets = []; });
    if (kind === "empty-outcomes") event.bookmakers.forEach((book) =>
      book.markets.forEach((market) => { market.outcomes = []; }));
    const saved = noOddsSnapshot(games[0]);
    saved.bestBets.assessed = 0;
    saved.dataQuality.sources.odds.available = false;
    const result = await run({
      db: database([saved]), dryRun: false,
      resolveContext: () => ({ ...context, games: [games[0]] }),
      readOdds: async () => ({ events: kind === "unavailable" ? [] : [event] }),
      build: () => assert.fail("no usable exact-match odds must not trigger regeneration"),
    });
    assert.equal(result.res.statusCode, 200, result.res.body.reason);
    assert.equal(result.res.body.reused, 1);
    assert.deepEqual(result.db.writes, []);
  });
}

for (const state of ["frozen", "graded", "started"]) {
  for (const complete of [true, false]) {
    test(`${state} snapshot is never regenerated when odds arrive (complete: ${complete})`, async () => {
      const saved = noOddsSnapshot(games[0]);
      if (state === "frozen") saved.frozenAt = NOW.toISOString();
      if (state === "graded") saved.actualWinner = games[0].away;
      if (!complete) saved.predictionFeatureVersion = 0;
      const result = await run({
        db: database([saved]), dryRun: false,
        getNow: () => state === "started" ? new Date(KICKOFF) : NOW,
        resolveContext: () => ({ ...context, games: [games[0]] }),
        readOdds: async () => ({ events: [coreOddsEvent(games[0])] }),
        build: () => assert.fail("protected snapshot must never be regenerated"),
      });
      assert.equal(result.generated, 0);
      assert.deepEqual(result.db.writes, []);
      assert.equal(result.res.statusCode, complete && state !== "started" ? 200 : 502);
    });
  }
}

test("partial browser predictions neither block complete server refresh nor overwrite authoritative current records", async () => {
  const incoming = fixture(games[0]);
  assert.ok(completePrediction(incoming));
  const existing = { ...incoming, authoritative: true };
  assert.equal(retainPrediction(existing, { ...incoming, predictionPayload: null }, NOW, false), true);
  assert.equal(retainPrediction({ ...existing, predictionFeatureVersion: 0 }, incoming, NOW, true), false);
  const local = games.map((g) => ({ ...fixture(g), authoritative: false, predictionPayload: null }));
  const result = await run({ db: database(local), dryRun: false });
  assert.equal(result.res.statusCode, 200, result.res.body.reason); assert.equal(result.db.writes.length, 14);
});

test("legacy model scores require full authoritative generation, not candidate-only relabeling", async () => {
  const old = games.map((game) => ({
    ...fixture(game), modelVersion: 11, modelKey: "full-v11-week5-data-gap-audit", authoritative: true,
  }));
  assert.equal(completePrediction(old[0]), false);
  const missingCandidates = structuredClone(old[0]);
  delete missingCandidates.bestBets.candidateVersion;
  delete missingCandidates.bestBets.candidates;
  assert.throws(() => refreshSavedBestBets(missingCandidates, { events: [] }, NOW), /complete pre-kickoff/);
  const intact = structuredClone(old[0]);
  assert.deepEqual(refreshSavedBestBets(old[0], { events: [] }, NOW), intact);
  const result = await run({ db: database(old), dryRun: false });
  assert.equal(result.res.statusCode, 200, result.res.body.reason);
  assert.equal(result.generated, games.length);
  assert.equal(result.db.writes.length, games.length);
  for (const row of result.db.rows) {
    const saved = databaseToSnapshot(row);
    assert.equal(Number(saved.modelVersion), FULL_MODEL_VERSION);
    assert.equal(saved.modelKey, FULL_MODEL_KEY);
  }
  const current = { ...fixture(games[0]), authoritative: true };
  assert.equal(retainPrediction(current, { ...old[0], fourthDownAwayScore: 99 }, NOW), true);
});
test("personnel view version/freshness is required and a newer status change makes the prediction refresh-eligible", () => {
  const game = games[0];
  const existing = fixture(game);
  existing.authoritative = true;
  assert.equal(predictionFeatureStatus(existing).personnel, true);
  assert.equal(completePrediction(existing), true);
  assert.equal(predictionFeatureStatus({
    ...existing, personnelVersion: 0,
  }).personnel, false);

  const incoming = structuredClone(existing);
  incoming.personnelViews.away.players.push({
    canonicalId: "00-0000001", team: game.away, position: "WR", rank: 1,
    status: "Out", statusKnown: true, projectedAvailable: false, propEligible: false,
    replacementId: null, identityConflict: false, sourceConflict: false,
  });
  assert.equal(retainPrediction(existing, incoming, NOW, true), false);
});

test("material personnel signatures refresh only for identity/status changes, not observation timestamps", () => {
  const game = games[0];
  const existing = fixture(game);
  existing.authoritative = true;
  existing.personnelViews.away.players.push({
    canonicalId: "player-1", team: game.away, position: "WR", rank: 1,
    status: "Active", statusKnown: true, projectedAvailable: true, propEligible: true,
    replacementId: null, replacementFor: null, identityConflict: false, sourceConflict: false,
  });
  existing.personnelViews.away.quarterback = {
    resolved: true, conflict: false, player: { canonicalId: "player-1" },
  };
  existing.personnelViews.away.live = { available: true, observedAt: "2026-10-14T00:00:00Z" };
  const same = structuredClone(existing);
  assert.equal(personnelSignature(existing), personnelSignature(same));
  assert.equal(retainPrediction(existing, same, NOW, true), true);

  const timestampOnly = structuredClone(existing);
  timestampOnly.personnelViews.away.chart.observedAt = "2026-10-14T01:00:00Z";
  timestampOnly.personnelViews.away.live.observedAt = "2026-10-15T04:59:00Z";
  assert.equal(personnelSignature(existing), personnelSignature(timestampOnly));
  assert.equal(retainPrediction(existing, timestampOnly, NOW, true), true);

  const statusChanged = structuredClone(existing);
  Object.assign(statusChanged.personnelViews.away.players[0], {
    status: "Out", projectedAvailable: false, propEligible: false,
  });
  assert.notEqual(personnelSignature(existing), personnelSignature(statusChanged));
  assert.equal(retainPrediction(existing, statusChanged, NOW, true), false);

  const starterChanged = structuredClone(existing);
  starterChanged.personnelViews.away.quarterback.player.canonicalId = "player-2";
  assert.notEqual(personnelSignature(existing), personnelSignature(starterChanged));
  assert.equal(retainPrediction(existing, starterChanged, NOW, true), false);
});
test("current feature upgrade never overwrites frozen or graded records", () => {
  const incoming = fixture(games[0]);
  for (const fields of [{ frozenAt: NOW.toISOString() }, { actualWinner: incoming.awayCode }, { kickoff: "2026-10-14T00:00Z" }]) {
    assert.equal(retainPrediction({ ...incoming, predictionFeatureVersion: 0, ...fields }, incoming, NOW, true), true);
  }
});
test("wrong week, missing team, nonfinite or constant weekly network fail before predictions or writes", async () => {
  for (const mutate of [
    (n) => { n.week = 5; }, (n) => { delete n.ratings.NYJ; },
    (n) => { n.ratings.NYJ.offense = NaN; },
    (n) => { Object.values(n.ratings).forEach((r) => { r.overall = 0; }); },
  ]) {
    const n = structuredClone(network); mutate(n);
    assert.throws(() => validateWeeklyOpponentNetwork(n, 2026, 6));
    const r = await run({ loadNetwork: async () => n });
    assert.equal(r.res.statusCode, 502); assert.equal(r.generated, 0); assert.deepEqual(r.db.writes, []);
  }
});
test("refresh is deterministic and Predictions/Matchup consume identical scores, total and probabilities", async () => {
  const first = await run(), second = await run();
  assert.deepEqual(first.res.body, second.res.body);
  const s = fixture(games[0]);
  validatePredictionRefreshBatch([s], { ...context, games: [games[0]] }, NOW);
  const fromDB = databaseToSnapshot(snapshotToDatabase(s));
  const predictions = applyPredictionSnapshot(fromDB), matchup = applyPredictionSnapshot(fromDB);
  assert.deepEqual(predictions, matchup);
  assert.equal(predictions.total, s.fourthDownAwayScore + s.fourthDownHomeScore);
  assert.equal(predictions.homeWinProbability, s.fourthDownHomeWinProbability);
});
test("weekly loader excludes future completions and computes matchups from the same unchanged algorithm", async () => {
  const sourceGames = Array.from({ length: 4 }, (_, week) => NFL_TEAMS.flatMap((team, i) => {
    const home = NFL_TEAMS[(i + week + 1) % 32];
    return [{ id: `${week}-${i}`, season: 2026, week: week + 1, season_type: "REG", status: "Final",
      visitor_team: { abbreviation: team }, home_team: { abbreviation: home },
      visitor_team_score: 16 + i % 9, home_team_score: 20 + i % 5,
      date: "2026-09-10T17:00:00Z", updated_at: "2026-09-11T00:00:00Z" }];
  })).flat();
  sourceGames.push({ ...sourceGames[0], id: "future", updated_at: "2026-10-20T00:00:00Z" });
  const n = validateWeeklyOpponentNetwork(await loadWeeklyOpponentNetwork(2026, 6, { sourceGames, cutoff: KICKOFF, now: NOW }), 2026, 6);
  assert.equal(n.games.length, 128);
  let loads = 0;
  const handler = createOpponentNetworkHandler({ loadNetwork: async () => { loads++; return n; } });
  const res = response();
  await handler({ method: "GET", query: { season: "2026", week: "6", away: "ARI", home: "ATL" } }, res);
  assert.equal(res.statusCode, 200); assert.equal(res.body.modelLayer.available, true); assert.equal(loads, 1);
  assert.equal(res.body.modelLayer.awayPoints, -res.body.modelLayer.homePoints);
});
test("schedule validation refuses conflicting duplicate identities, repeated teams and post-kickoff writes", () => {
  const raw = games.map((g, index) => ({ id: index + 1, season: 2026, week: 6, date: g.sourceDate,
    visitor_team: { abbreviation: g.away }, home_team: { abbreviation: g.home } }));
  assert.throws(() => predictionRefreshContext([...raw, { ...raw[0], date: "2026-10-19T00:00Z" }], NOW), /Conflicting/);
  assert.throws(() => predictionRefreshContext([...raw, { ...raw[0], id: 100, home_team: { abbreviation: "TB" } }], NOW), /more than once/);
  assert.throws(() => predictionRefreshContext(raw, new Date("2026-10-18T18:00Z")), /after the weekly first kickoff/);
});

const WEEK8_EXTERNAL = { season: 2026, maxCompletedWeek: 7 };

test("a new week is refused until external factors include the week just finished", () => {
  const source = [{ id: 1392323, season: 2026, week: 8, date: "2026-10-30T00:15:00.000Z",
    visitor_team: { abbreviation: "CAR" }, home_team: { abbreviation: "GB" } }];
  const now = new Date("2026-10-28T00:00:00Z");
  for (const maxCompletedWeek of [6, 8]) {
    assert.throws(() => predictionRefreshContext(source, now, { season: 2026, maxCompletedWeek }), /External factors cover/);
  }
  assert.throws(() => predictionRefreshContext(source, now, { season: 2025, maxCompletedWeek: 7 }), /External factors cover/);
  assert.equal(predictionRefreshContext(source, now, WEEK8_EXTERNAL).week, 8);
});

test("refresh preserves canonical schedule IDs through normalization, cloning, snapshot and database serialization", () => {
  const source = [{ id: 1392336, season: 2026, week: 8, date: "2026-11-03T01:15:00.000Z",
    visitor_team: { abbreviation: "CHI" }, home_team: { abbreviation: "SEA" }, venue: "Lumen Field" },
  { id: 1392323, season: 2026, week: 8, date: "2026-10-30T00:15:00.000Z",
    visitor_team: { abbreviation: "CAR" }, home_team: { abbreviation: "GB" } }];
  const refreshed = predictionRefreshContext(source, new Date("2026-10-28T00:00:00Z"), WEEK8_EXTERNAL);
  const game = JSON.parse(JSON.stringify(refreshed.games.find((g) => g.away === "CHI")));
  assert.equal(game.id, "1392336");
  assert.equal(refreshed.games[0].id, "1392323");
  const event = { id: "nfl_bears_seahawks_2026-11-02_b3", away_team: "CHI", home_team: "SEA",
    commence_time: "2026-11-03T01:16:00.000Z", bookmakers: [{ key: "fanduel", markets: [{
      key: "h2h", outcomes: [{ name: "SEA", price: -176, quoteSource: { provider: "SharpAPI",
        eventId: "nfl_bears_seahawks_2026-11-02_b3", snapshotId: "nfl:2026:8:moneyline:2026-10-27T12:34:16Z" } }],
    }] }] };
  const before = structuredClone(event);
  assert.equal(findOddsForGame([event], { ...game, id: undefined }), null);
  for (const minutes of [1, 5]) {
    const shifted = { ...event, commence_time: new Date(Date.parse(game.sourceDate) + minutes * 60000).toISOString() };
    const mapped = findOddsForGame([shifted], game);
    assert.equal(mapped.id, event.id);
    assert.equal(mapped.scheduleMapping.scheduleGameId, game.id);
  }
  assert.equal(findOddsForGame([{ ...event, commence_time: "2026-11-03T01:21:00Z" }], game), null);
  for (const change of [{ id: "1" }, { season: 2025 }, { week: 7 }, { away: "SEA", home: "CHI" }]) {
    assert.equal(findOddsForGame([event], { ...game, ...change }), null);
  }
  assert.equal(resolveOddsForGame([event, { ...event, id: "second" }], game).status, "AMBIGUOUS");
  const snap = fixture(game, new Date("2026-10-28T00:00:00Z"));
  const built = buildPredictionSnapshot(game, { prediction: snap.predictionPayload,
    playerProjections: snap.playerProjections, bestBets: snap.bestBets, dataQuality: snap.dataQuality,
    generatedAt: snap.generatedAt }, findOddsForGame([event], game));
  const saved = databaseToSnapshot(snapshotToDatabase(built));
  assert.equal(saved.game.id, game.id);
  assert.equal(saved.game.oddsEvent.id, event.id);
  assert.equal(saved.game.oddsEvent.scheduleMapping.scheduleGameId, game.id);
  assert.deepEqual(event, before);
});

test("refresh fails closed for missing/malformed IDs and conflicting ID provenance", () => {
  const source = { id: 1, season: 2026, week: 8, date: "2026-10-30T00:15:00Z",
    visitor_team: { abbreviation: "CAR" }, home_team: { abbreviation: "GB" } };
  const now = new Date("2026-10-28T00:00:00Z");
  for (const id of [undefined, null, "", "0", "-1", "1.5", "event-1", "9007199254740992"]) {
    assert.throws(() => predictionRefreshContext([{ ...source, id }], now), /schedule ID/);
  }
  for (const change of [{ season: 2025 }, { week: 7 }, { date: "2026-10-31T00:15:00Z" },
    { visitor_team: { abbreviation: "GB" }, home_team: { abbreviation: "CAR" } }]) {
    assert.throws(() => predictionRefreshContext([source, { ...source, ...change }], now), /schedule ID provenance/);
  }
  assert.throws(() => predictionRefreshContext([source, { ...source, id: 2 }], now), /Conflicting prediction schedule duplicate/);
});

test("all 14 normalized refresh games pass canonical identity to server generation and stored-event matching", async () => {
  const pairs = ["CAR-GB", "BAL-BUF", "TEN-CIN", "ARI-DAL", "MIN-DET", "LV-NYJ", "CLE-PIT",
    "ATL-TB", "IND-JAX", "LAC-LAR", "KC-DEN", "NE-MIA", "PHI-WSH", "CHI-SEA"];
  const source = pairs.map((pair, index) => {
    const [away, home] = pair.split("-");
    return { id: index === 13 ? 1392336 : 1392323 + index, season: 2026, week: 8,
      date: index === 13 ? "2026-11-03T01:15:00Z" : "2026-10-30T00:15:00Z",
      visitor_team: { abbreviation: away }, home_team: { abbreviation: home } };
  });
  const now = new Date("2026-10-28T00:00:00Z");
  const expected = predictionRefreshContext(source, now, WEEK8_EXTERNAL);
  const events = expected.games.map((game) => ({ id: `provider-${game.id}`,
    away_team: game.away, home_team: game.home, commence_time: game.sourceDate }));
  const before = structuredClone(events);
  let received = 0;
  const result = await run({
    getNow: () => now, readSchedule: async () => source,
    resolveContext: (games, at) => predictionRefreshContext(games, at, WEEK8_EXTERNAL),
    loadNetwork: async () => ({ ...network, week: 8 }),
    readOdds: async () => ({ events }),
    createGenerator: () => async (game, odds) => {
      assert.equal(game.id, String(source.find((s) => s.visitor_team.abbreviation === game.away).id));
      assert.equal(findOddsForGame(odds.events, game).id, `provider-${game.id}`);
      received++;
      return fixture(game, now);
    },
  });
  assert.equal(result.res.statusCode, 200, result.res.body.reason);
  assert.equal(received, 14);
  assert.deepEqual(events, before);
  assert.deepEqual(result.db.writes, []);
});

test("actual server input loader reuses weekly network, season schedule and personnel cutoff across all 14 games", async () => {
  const original = globalThis.fetch, requests = [];
  globalThis.fetch = async (url) => {
    const path = String(url);
    assert.ok(!path.includes("/nfl/v1/games"), "no duplicate network/team-form/personnel schedule requests");
    assert.ok(!/sharp/i.test(path), "stored inputs must never invoke SharpAPI");
    requests.push(path);
    return { ok: true, status: 200, json: async () => ({ data: [] }) };
  };
  try {
    const loader = createServerPredictionInputLoader({ weeklyNetwork: network, sourceGames: [], weeklyCutoff: KICKOFF });
    for (const game of games) {
      const tasks = loader(game);
      const values = await Promise.allSettled(Object.values(tasks));
      const result = values[Object.keys(tasks).indexOf("opponentNetwork")];
      assert.equal(result.status, "fulfilled");
      assert.equal(result.value.modelLayer.available, true);
      assert.equal(result.value.ratings, network.ratings);
    }
    // Standings and team-form stats are not in our BALLDONTLIE plan, so neither is requested.
    assert.equal(requests.filter((url) => url.includes("/standings")).length, 0);
    assert.deepEqual(requests.filter((url) => url.includes("api.balldontlie.io")), []);
  } finally { globalThis.fetch = original; }
});

test("the deployed action dispatch reaches CRON protection without touching storage or providers", async () => {
  const res = response();
  await gameStats({ method: "POST", query: { action: "refresh-predictions" }, headers: {}, body: { dryRun: false } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.calls, 1);
});

test("anonymous GET/POST cannot save via public refresh or removed administrative action", async () => {
  for (const action of ["refresh-predictions", "admin-prediction-refresh"]) {
    for (const method of ["GET", "POST"]) {
      const res = response();
      await gameStats({ method, query: { action, save: "true" }, headers: {}, body: { dryRun: false } }, res);
      assert.ok(res.statusCode >= 400); assert.equal(res.calls, 1);
    }
  }
});

// Week 8 lock-preparation scenario: predictions saved, then the daily odds refresh lands.
async function runReprice({ fetchedAt = "2026-10-28T12:34:00Z", locked = null, now = "2026-10-28T21:00:00Z",
  frozen = false, prepareWeeklyLock = true, rolloverFallback = false, oldPolicy = false, batchLimit = 2, db: reuseDb, sideEffect, shiftDays = 0 } = {}) {
  const shifted = (date) => new Date(Date.parse(date) + shiftDays * 86400000).toISOString();
  const kickoff = shifted("2026-10-30T00:15:00.000Z"), lockAt = shifted("2026-10-29T00:00:00.000Z");
  const at = new Date(now);
  const weekGames = games.slice(0, 3).map((game) => ({ ...game, week: 8, sourceDate: kickoff }));
  const build = (game, generated, odds) => {
    const snapshot = JSON.parse(JSON.stringify(fixture(game, new Date(generated))).replaceAll(KICKOFF, kickoff)
      .replaceAll("2026-10-14T00:00:00Z", shifted("2026-10-27T00:00:00Z")));
    const id = `8:${game.away}:${game.home}`;
    return { ...snapshot, id, builtFrom: odds, generationMarketDependencies: [],
      dataQuality: { ...snapshot.dataQuality, sources: { ...snapshot.dataQuality.sources } } };
  };
  const saved = weekGames.map((game) => {
    const snapshot = build(game, shifted("2026-10-28T03:00:00.000Z"));
    if (oldPolicy === "method") delete snapshot.playerProjections.method;
    else if (oldPolicy) delete snapshot.personnelViews.home.availabilityPolicy;
    return { ...snapshot, authoritative: true, ...(frozen ? { frozenAt: "2026-10-28T04:00:00Z" } : {}),
      lockProvenance: { version: 1, source: "server-prepared", predictionId: snapshot.id,
        generationCutoff: lockAt, inputs: [{ source: "odds" }], marketDependencies: [] } };
  });
  const db = reuseDb || database(saved);
  if (!reuseDb) {
    const base = db.from.bind(db);
    db.from = (table) => table === "weekly_best_multis" ? {
      select() { return this; }, eq(column, value) { assert.equal(column, "lock_at"); assert.equal(value, lockAt); return this; },
      maybeSingle: async () => ({ data: db.multi, error: null }),
    } : base(table);
  }
  db.multi = locked;
  const events = weekGames.map((game) => ({ ...coreOddsEvent(game), bookmakers: [{ key: "book", title: "Book", markets: [
    { key: "h2h", outcomes: [{ name: game.away, price: 100, quoteSource: { id: "q", fetchedAt, rolloverFallback } }] },
  ] }] }));
  let generated = 0, plans = 0;
  const previous = process.env.CRON_SECRET;
  const handler = createPredictionRefreshHandler({
    batchLimit, getNow: () => at, createClient: () => db, readSchedule: async () => [],
    resolveContext: () => ({ season: 2026, week: 8, cutoff: kickoff, games: weekGames }),
    readOdds: async () => ({ events }), loadNetwork: async () => structuredClone({ ...network, week: 8 }),
    createGenerator: () => async (game) => { generated++; sideEffect?.(db); return build(game, now); },
    saveLockPlan: async () => { plans++; },
  });
  const res = response();
  await handler({ method: "POST", headers: { authorization: `Bearer ${previous}` }, body: { dryRun: false, prepareWeeklyLock } }, res);
  return { res, db, generated, plans, times: db.rows.map((row) => databaseToSnapshot(row).generatedAt) };
}

test("odds fetched after an authoritative prediction reprice it in batches, then settle as reused", async () => {
  const first = await runReprice();
  assert.equal(first.res.statusCode, 200, first.res.body.reason);
  assert.equal(first.generated, 2); assert.equal(first.res.body.remaining, 1); assert.equal(first.plans, 0);
  const second = await runReprice({ db: first.db });
  assert.equal(second.res.statusCode, 200, second.res.body.reason);
  assert.equal(second.generated, 1); assert.equal(second.res.body.complete, true); assert.equal(second.plans, 1);
  assert.deepEqual(new Set(second.times.map((time) => Date.parse(time))), new Set([Date.parse("2026-10-28T21:00:00Z")]));
  assert.ok(second.db.rows.map(databaseToSnapshot).every((row) => row.authoritative && row.lockProvenance?.source === "server-prepared"));
  const third = await runReprice({ db: first.db, now: "2026-10-28T21:10:00Z" });
  assert.equal(third.generated, 0); assert.equal(third.res.body.reused, 3); assert.equal(third.res.body.writes, 0);
});

for (const [label, options] of [
  ["odds older than the prediction", { fetchedAt: "2026-10-28T02:00:00Z" }],
  ["rollover fallback odds", { rolloverFallback: true }],
  ["an already locked Multi", { locked: { id: "locked" } }],
  ["a run after the lock time", { now: "2026-10-29T00:05:00Z" }],
  ["a refresh that is not preparing the lock", { prepareWeeklyLock: false }],
]) {
  test(`authoritative predictions are not repriced for ${label}`, async () => {
    const result = await runReprice(options);
    assert.equal(result.res.statusCode, 200, result.res.body.reason);
    assert.equal(result.generated, 0); assert.equal(result.res.body.reused, 3);
    assert.deepEqual(result.db.writes, []);
  });
}

test("frozen predictions are never repriced and a newer concurrent save wins", async () => {
  const frozen = await runReprice({ frozen: true });
  assert.equal(frozen.generated, 0); assert.deepEqual(frozen.db.writes, []);
  let bumped = false;
  const concurrent = await runReprice({ batchLimit: 1, sideEffect(db) {
    if (bumped) return; bumped = true;
    db.rows[0].data_quality.snapshot.generatedAt = "2026-10-28T20:59:00.000Z";
    if (db.rows[0].generated_at) db.rows[0].generated_at = "2026-10-28T20:59:00.000Z";
  } });
  assert.ok(concurrent.times.some((time) => Date.parse(time) === Date.parse("2026-10-28T20:59:00Z")));
  assert.deepEqual(concurrent.db.writes, []);
});

test("predictions saved under older availability rules regenerate before the lock, never after it", async () => {
  const stale = { oldPolicy: true, fetchedAt: "2026-10-28T02:00:00Z" };
  const first = await runReprice({ ...stale, batchLimit: 3 });
  assert.equal(first.res.statusCode, 200, first.res.body.reason);
  assert.equal(first.generated, 3); assert.equal(first.res.body.complete, true);
  assert.ok(first.db.rows.map(databaseToSnapshot).every((row) =>
    row.personnelViews.home.availabilityPolicy === AVAILABILITY_POLICY_VERSION));
  const method = await runReprice({ ...stale, oldPolicy: "method", batchLimit: 3 });
  assert.equal(method.generated, 3);
  const again = await runReprice({ ...stale, db: first.db });
  assert.equal(again.generated, 0); assert.equal(again.res.body.reused, 3);
  for (const guard of [{ locked: { id: "locked" } }, { now: "2026-10-29T00:05:00Z" }, { frozen: true }, { prepareWeeklyLock: false }]) {
    const result = await runReprice({ ...stale, ...guard });
    assert.equal(result.generated, 0, JSON.stringify(guard)); assert.deepEqual(result.db.writes, []);
  }
});

test("batched calls share one recent schedule, refetch when stale, and never cache a failure", async () => {
  let loads = 0, at = 0, fail = true;
  const read = createCachedSchedule({ now: () => at, maxAgeMs: 1000, load: async (season) => {
    loads++;
    if (fail) throw new Error("schedule unavailable");
    return [{ id: loads, season }];
  } });
  await assert.rejects(read(2026), /schedule unavailable/);
  fail = false;
  const first = await read(2026);
  first[0].id = "mutated";
  assert.equal((await read(2026))[0].id, 2, "callers cannot corrupt the cache");
  assert.equal(loads, 2);
  at = 1001;
  await read(2026);
  assert.equal(loads, 3);
  await read(2027);
  assert.equal(loads, 4);
});

test("separate production requests share one schedule instead of refetching it", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let providerCalls = 0;
  globalThis.fetch = async (url) => {
    assert.match(String(url), /api.balldontlie.io/);
    providerCalls++;
    return new Response(JSON.stringify({ data: [], meta: { next_cursor: null } }), { headers: { "Content-Type": "application/json" } });
  };
  const seen = [];
  for (let request = 0; request < 3; request++) {
    // Exactly what the route does: a fresh handler each time, with the real schedule reader.
    await createPredictionRefreshHandler({ resolveContext: (games) => { seen.push(games); throw new Error("stop"); } })(
      { method: "POST", headers: { authorization: "Bearer mock-refresh-secret" }, body: { dryRun: true } }, response());
  }
  assert.equal(seen.length, 3);
  assert.equal(providerCalls, 1);
});

test("late injury refresh re-runs only games more than an hour away, with each game's own personnel cutoff", async () => {
  const at = (hours) => new Date(NOW.getTime() + hours * 3600000).toISOString();
  const weekend = [
    { ...games[0], sourceDate: at(-40) },   // Thursday night: already played
    { ...games[1], sourceDate: at(0.5) },   // kicks off in 30 minutes
    { ...games[2], sourceDate: at(200) },   // next week, not locked yet
    { ...games[3], sourceDate: at(224) },
  ];
  const old = new Date(NOW.getTime() - 30 * 3600000); 
  const saved = weekend.map((game) => ({ ...fixture(game, old), authoritative: true }));
  saved[0].actualWinner = saved[0].homeCode;
  let cutoffs = null;
  const { res, db } = await run({
    db: database(saved), dryRun: true, body: { injuryRefresh: true },
    resolveContext: (_, __, ___, options) => { assert.equal(options?.afterFirstKickoff, true); return { ...context, cutoff: weekend[0].sourceDate, games: weekend }; },
    createGenerator: ({ personnelCutoffs }) => { cutoffs = personnelCutoffs; return async (game) => fixture(game, NOW); },
  });
  assert.equal(res.statusCode, 200, res.body?.reason || res.body?.error);
  assert.equal(res.body.injuryRefresh, true);
  assert.equal(res.body.processed, 2, "only the games whose week is still open");
  assert.equal(res.body.reused, 2);
  assert.equal(cutoffs.get(`${weekend[2].away}:${weekend[2].home}`), weekend[2].sourceDate);
  assert.deepEqual(db.writes, []);
});

test("late injury refresh leaves a game alone when it was refreshed in the last two hours, and can't prepare the Multi", async () => {
  const at = (hours) => new Date(NOW.getTime() + hours * 3600000).toISOString();
  const weekend = [{ ...games[2], sourceDate: at(200) }];
  const recent = new Date(NOW.getTime() - 3600000);
  const { res } = await run({ db: database([{ ...fixture(weekend[0], recent), authoritative: true }]), body: { injuryRefresh: true },
    resolveContext: () => ({ ...context, games: weekend }) });
  assert.equal(res.statusCode, 200, res.body?.error);
  assert.equal(res.body.processed, 0);
  const refused = await run({ body: { injuryRefresh: true, prepareWeeklyLock: true } });
  assert.equal(refused.res.statusCode, 400);
});

test("each pick is replaced with fresh team news until 10 am Brisbane the day before its game, and never after (owner, 2026-12-16)", async () => {
  const week = [{ ...games[2], sourceDate: "2026-10-16T00:15:00Z" }, { ...games[3], sourceDate: "2026-10-18T17:00:00Z" }];
  const refreshAt = async (iso, savedAt = iso) => {
    const times = [iso, savedAt]; // the run starts at the first time and saves at the last
    const now = new Date(iso);
    const saved = week.map((game) => ({ ...fixture(game, new Date("2026-10-13T18:00:00Z")), authoritative: true }));
    const { res, db } = await run({ db: database(saved), dryRun: false, body: { injuryRefresh: true },
      getNow: () => new Date(times.length > 1 ? times.shift() : times[0]),
      resolveContext: () => ({ ...context, cutoff: week[0].sourceDate, games: week }),
      createGenerator: () => async (game) => fixture(game, now) });
    assert.equal(res.statusCode, 200, res.body?.reason || res.body?.error);
    return { games: res.body.updates.map((update) => update.game), writes: db.writes.length, body: res.body };
  };
  const name = (game) => `${game.away} at ${game.home}`;
  const before = await refreshAt("2026-10-14T23:00:00Z");
  assert.deepEqual(before.games, week.map(name), "before Thursday's lock both are re-run");
  assert.ok(Array.isArray(before.body.thinSampleFlags), "thin-sample check runs on every tentative update");
  const afterThursday = await refreshAt("2026-10-15T02:00:00Z");
  assert.deepEqual(afterThursday.games, [name(week[1])], "Thursday's pick is locked, Sunday's is not");
  assert.equal(afterThursday.writes, 1);
  assert.deepEqual((await refreshAt("2026-10-17T23:20:00Z")).games, [name(week[1])], "the hour before Sunday's games lock");
  for (const iso of ["2026-10-18T00:00:00Z", "2026-10-18T15:00:00Z"]) {
    const after = await refreshAt(iso);
    assert.equal(after.writes, 0, iso);
    assert.equal(after.body.complete, true);
  }
  const late = await refreshAt("2026-10-17T23:59:30Z", "2026-10-18T00:00:10Z");
  assert.equal(late.writes, 0, "a run that crosses the lock saves nothing");
});

test("tentative picks are updated before the Multi lock too", async () => {
  const at = (hours) => new Date(NOW.getTime() + hours * 3600000).toISOString();
  const weekend = [{ ...games[2], sourceDate: at(200) }];
  const saved = [{ ...fixture(weekend[0], new Date(NOW.getTime() - 3 * 3600000)), authoritative: true }];
  assert.equal(pickIsFinal(saved[0], NOW.getTime()), false);
  const { res, generated } = await run({ db: database(saved), body: { injuryRefresh: true },
    resolveContext: () => ({ ...context, cutoff: at(50), games: weekend }) });
  assert.equal(res.statusCode, 200, res.body?.reason);
  assert.equal(res.body.processed, 1);
  assert.equal(generated, 1);
});

test("late injury refresh re-runs every due game in one call, not two at a time (owner, 2026-12-09)", async () => {
  const at = (hours) => new Date(NOW.getTime() + hours * 3600000).toISOString();
  const weekend = games.slice(0, 4).map((game, index) => ({ ...game, sourceDate: at(200 + index) }));
  const old = new Date(NOW.getTime() - 30 * 3600000);
  const { res, loads } = await run({
    db: database(weekend.map((game) => ({ ...fixture(game, old), authoritative: true }))), body: { injuryRefresh: true },
    batchLimit: 1, resolveContext: () => ({ ...context, cutoff: at(-40), games: weekend }),
    createGenerator: () => async (game) => fixture(game, NOW),
  });
  assert.equal(res.statusCode, 200, res.body?.reason || res.body?.error);
  assert.equal(res.body.processed, 4);
  assert.equal(res.body.remaining, 0);
  assert.equal(res.body.complete, true);
  assert.ok(loads <= 1, "the week's data is loaded once");
});

test("late injury refresh stops starting games once its time budget is spent, leaving the rest for the next call", async () => {
  const at = (hours) => new Date(NOW.getTime() + hours * 3600000).toISOString();
  const weekend = games.slice(0, 4).map((game, index) => ({ ...game, sourceDate: at(200 + index) }));
  const old = new Date(NOW.getTime() - 30 * 3600000);
  let elapsed = 0;
  const { res } = await run({
    db: database(weekend.map((game) => ({ ...fixture(game, old), authoritative: true }))), body: { injuryRefresh: true },
    clock: () => elapsed, resolveContext: () => ({ ...context, cutoff: at(-40), games: weekend }),
    createGenerator: () => async (game) => { elapsed += INJURY_REFRESH_START_BUDGET_MS; return fixture(game, NOW); },
  });
  assert.equal(res.statusCode, 200, res.body?.reason || res.body?.error);
  assert.equal(res.body.processed, 3, "the first three run together; the fourth would start after the budget");
  assert.equal(res.body.remaining, 1);
  assert.equal(res.body.complete, false);
});

test("lock morning re-runs every game that needs it in one call and saves the Multi plan (owner, 2026-12-09)", async () => {
  const all = await runReprice({ batchLimit: null });
  assert.equal(all.res.statusCode, 200, all.res.body.reason);
  assert.equal(all.generated, 3); assert.equal(all.res.body.complete, true); assert.equal(all.plans, 1);
});

test("the refresh schedule comes from the shared cache, kept up to three days and rebuilt after an hour (9 Dec 2026 BALLDONTLIE 429s)", async () => {
  const { createServerCache } = await import("./serverCache.js");
  let clock = 0, downloads = 0;
  const stored = new Map();
  const shared = { get: async (key) => stored.get(key) ?? null, set: async (key, value, at) => { stored.set(key, { value, at }); } };
  const pending = [];
  const cache = createServerCache({ now: () => clock, shared, background: (work) => pending.push(work), quickReadMs: 5 });
  const load = async () => { downloads++; return [{ id: downloads }]; };
  const first = sharedScheduleLoader({ cache, load });
  assert.deepEqual(await first(2026, {}), [{ id: 1 }]);
  // Another server instance, with nothing in memory, uses the kept copy without downloading.
  const other = createServerCache({ now: () => clock, shared, background: (work) => pending.push(work), quickReadMs: 5 });
  clock = SCHEDULE_SHARED_TTL_MS + 1;
  assert.deepEqual(await sharedScheduleLoader({ cache: other, load })(2026, {}), [{ id: 1 }], "an hour-old copy is used at once");
  await Promise.all(pending);
  assert.equal(downloads, 2, "and a fresh copy is fetched in the background");
  clock = SCHEDULE_SHARED_STALE_MS + SCHEDULE_SHARED_TTL_MS + 2;
  const third = createServerCache({ now: () => clock, shared, background: (work) => pending.push(work), quickReadMs: 5 });
  assert.deepEqual(await sharedScheduleLoader({ cache: third, load })(2026, {}), [{ id: 3 }], "past three days it waits for a fresh download");
});

// 10 Dec 2026: no team-news run saved anything after lock morning, so the Thursday pick was never
// re-run after its final injury report and never locked. One failing game lost the whole run.
function waitingWeek() {
  const slate = games.slice(0, 7).map((game) => ({ ...game, sourceDate: new Date(NOW.getTime() + 200 * 3600000).toISOString() }));
  const old = new Date(NOW.getTime() - 30 * 3600000); 
  return { slate, db: database(slate.map((game) => ({ ...fixture(game, old), authoritative: true }))) };
}

test("a game that fails in the team-news refresh doesn't stop the others from being saved", async () => {
  const { slate, db } = waitingWeek();
  const bad = slate.at(-1);
  const { res } = await run({ db, dryRun: false, body: { injuryRefresh: true }, resolveContext: () => ({ ...context, games: slate }),
    build: (game) => { if (game === bad) throw new Error("Prediction input request failed (429)"); return fixture(game, NOW); } });
  assert.equal(res.statusCode, 200, res.body?.reason);
  assert.equal(res.body.processed, 6);
  assert.equal(db.writes.length, 6);
  assert.equal(res.body.complete, false, "the failed game is still waiting");
  assert.equal(res.body.remaining, 1);
  assert.match(res.body.failures[0], new RegExp(`${bad.away} at ${bad.home}: .*429`));
  const byHome = new Map(db.rows.map((row) => [row.home_code, databaseToSnapshot(row)]));
  assert.equal(byHome.get(slate[0].home).generatedAt, NOW.toISOString());
  assert.notEqual(byHome.get(bad.home).generatedAt, NOW.toISOString(), "its earlier prediction is untouched");
});

test("the team-news refresh saves each group before starting the next, so a cut-off run keeps its work", async () => {
  const { slate, db } = waitingWeek();
  const savedBefore = [];
  await run({ db, dryRun: false, body: { injuryRefresh: true }, resolveContext: () => ({ ...context, games: slate }),
    build: (game) => { savedBefore.push(db.writes.length); return fixture(game, NOW); } });
  assert.deepEqual(savedBefore, [0, 0, 0, 3, 3, 3, 6]);
});

test("the team-news refresh reports a failure when no game could be re-run", async () => {
  const { slate, db } = waitingWeek();
  const { res } = await run({ db, dryRun: false, body: { injuryRefresh: true }, resolveContext: () => ({ ...context, games: slate }),
    build: () => { throw new Error("Stored odds missing"); } });
  assert.equal(res.statusCode, 502);
  assert.match(res.body.reason, /Stored odds missing/);
  assert.deepEqual(db.writes, []);
});

test("an owner-approved late Multi never replaces a pick that has already locked (Week 17, 31 Dec 2026)", async () => {
  // 63 days later the same games lock at 10 am on 31 Dec, whose Multi may be prepared until 10 am Friday.
  const late = await runReprice({ shiftDays: 63, now: "2026-12-31T02:00:00Z", fetchedAt: "2026-12-31T01:30:00Z", batchLimit: 3 });
  assert.equal(late.res.statusCode, 200, late.res.body.reason);
  assert.equal(late.generated, 0);
  assert.deepEqual(late.db.writes, []);
  assert.equal(late.plans, 1, "the Multi can still be prepared");
  // Over a day old it can't back a Multi, but it still isn't replaced.
  const old = await runReprice({ shiftDays: 63, now: "2026-12-31T04:00:00Z", fetchedAt: "2026-12-31T03:30:00Z", batchLimit: 3 });
  assert.equal(old.generated, 0);
  assert.deepEqual(old.db.writes, []);
  assert.equal(old.plans, 0);
});
