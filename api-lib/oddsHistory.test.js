import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import {
  CLOSING_TABLE, HISTORY_TABLE, americanToDecimal, captureClosingPrices, closingComparison, gamesDueForClose,
  lineMovement, oddsHistoryEnabled, readGameHistory, summariseEvents,
} from "./oddsHistory.js";
import { buildBestBetRecord, closeForBet, loadTrackRecord } from "./trackRecord.js";
import { lineMovementRows } from "../src/services/lineMovementRows.js";
import { handleOddsRequest } from "../api/nfl/odds.js";

const ON = { ODDS_HISTORY_ENABLED: "true" };
const NOW = Date.UTC(2026, 11, 7, 17, 30);
const KICKOFF = new Date(NOW + 30 * 60 * 1000).toISOString();

function event(overrides = {}) {
  const book = (key, home, away, spread, total) => ({ key, markets: [
    { key: "h2h", outcomes: [{ name: "Kansas City Chiefs", price: home }, { name: "Buffalo Bills", price: away }] },
    { key: "spreads", outcomes: [{ name: "Kansas City Chiefs", price: -110, point: -spread }, { name: "Buffalo Bills", price: -110, point: spread }] },
    { key: "totals", outcomes: [{ name: "Over", price: -105, point: total }, { name: "Under", price: -115, point: total }] },
  ] });
  return { home_team: "Kansas City Chiefs", away_team: "Buffalo Bills", home_team_code: "KC", away_team_code: "BUF",
    commence_time: KICKOFF,
    bookmakers: [book("draftkings", -150, 130, 3, 47.5), book("fanduel", -140, 120, 3, 47.5), book("bovada", -145, 125, 3.5, 48)],
    ...overrides };
}

function fakeClient(tables = {}) {
  const writes = [];
  const query = (table) => {
    const filters = [];
    const builder = {
      select() { return builder; },
      eq(column, value) { filters.push([column, value]); return builder; },
      insert(rows) { writes.push({ table, op: "insert", rows }); return Promise.resolve({ error: null }); },
      upsert(rows, options) { writes.push({ table, op: "upsert", rows, options }); return Promise.resolve({ error: null }); },
      then(resolve) {
        const data = (tables[table] || []).filter((row) => filters.every(([column, value]) => row[column] === undefined || row[column] === value));
        return resolve({ data, error: null });
      },
    };
    return builder;
  };
  return { writes, from: query };
}

test("price history is off unless ODDS_HISTORY_ENABLED is exactly true", () => {
  assert.equal(oddsHistoryEnabled({}), false);
  assert.equal(oddsHistoryEnabled({ ODDS_HISTORY_ENABLED: "1" }), false);
  assert.equal(oddsHistoryEnabled(ON), true);
});

test("American prices convert to decimal", () => {
  assert.equal(americanToDecimal(-150), 1.667);
  assert.equal(americanToDecimal(130), 2.3);
  assert.equal(americanToDecimal(50), null);
});

test("each game, market and side is summarised at the most common line", () => {
  const records = summariseEvents([event()], { season: 2026, week: 14, capturedAt: "2026-12-07T00:00:00Z" });
  assert.equal(records.length, 6);
  const home = records.find((r) => r.market === "moneyline" && r.side === "home");
  assert.equal(home.game_key, "BUF@KC");
  assert.equal(home.best_decimal, 1.714);
  assert.equal(home.best_book, "fanduel");
  assert.equal(home.books, 3);
  const awaySpread = records.find((r) => r.market === "spread" && r.side === "away");
  assert.equal(awaySpread.line, 3);
  assert.equal(awaySpread.books, 2, "the +3.5 book is left out of the +3 summary");
  const over = records.find((r) => r.market === "total" && r.side === "over");
  assert.equal(over.line, 47.5);
});

test("only games kicking off within 45 minutes are due for a closing price", () => {
  const later = event({ commence_time: new Date(NOW + 2 * 3600 * 1000).toISOString() });
  const started = event({ commence_time: new Date(NOW - 60 * 1000).toISOString() });
  assert.equal(gamesDueForClose([event(), later, started], NOW).length, 1);
});

test("closing capture does nothing while switched off", async () => {
  let reads = 0;
  const result = await captureClosingPrices({ client: fakeClient(), readStoredEvents: async () => { reads += 1; return []; },
    fetchEvents: async () => assert.fail("must not call the provider"), season: 2026, week: 14, now: NOW, env: {} });
  assert.deepEqual(result, { status: "disabled", providerRequests: 0 });
  assert.equal(reads, 0);
});

test("closing capture skips the provider when no game is due", async () => {
  const far = event({ commence_time: new Date(NOW + 5 * 3600 * 1000).toISOString() });
  const result = await captureClosingPrices({ client: fakeClient(), readStoredEvents: async () => [far],
    fetchEvents: async () => assert.fail("must not call the provider"), season: 2026, week: 14, now: NOW, env: ON });
  assert.equal(result.status, "nothing due");
  assert.equal(result.providerRequests, 0);
});

test("closing capture saves the due game only, keyed for upsert", async () => {
  const client = fakeClient();
  const other = event({ home_team_code: "DEN", away_team_code: "LV", commence_time: new Date(NOW + 4 * 3600 * 1000).toISOString() });
  const result = await captureClosingPrices({ client, readStoredEvents: async () => [event(), other],
    fetchEvents: async () => ({ events: [event(), other], providerRequests: 3 }), season: 2026, week: 14, now: NOW, env: ON });
  assert.equal(result.status, "ok");
  assert.equal(result.games, 1);
  assert.equal(result.providerRequests, 3);
  assert.equal(client.writes.length, 1);
  assert.equal(client.writes[0].table, CLOSING_TABLE);
  assert.equal(client.writes[0].options.onConflict, "season,game_key,market,side");
  assert.ok(client.writes[0].rows.every((row) => row.game_key === "BUF@KC" && row.minutes_before === 30));
});

test("line movement keeps the first saved price as the opening and adds the close", () => {
  const history = [
    { market: "spread", side: "home", line: -3.5, median_decimal: 1.91, captured_at: "2026-12-03T00:00:00Z" },
    { market: "spread", side: "home", line: -3, median_decimal: 1.91, captured_at: "2026-12-02T00:00:00Z" },
  ];
  const closing = [{ market: "spread", side: "home", line: -4, median_decimal: 1.91, captured_at: "2026-12-07T17:30:00Z" }];
  const [entry] = lineMovement(history, closing);
  assert.equal(entry.opening.line, -3);
  assert.equal(entry.latest.line, -3.5);
  assert.equal(entry.closing.line, -4);
  const [row] = lineMovementRows([entry], () => "Chiefs");
  assert.equal(row.opening, "-3 at $1.91");
  assert.equal(row.now, "-4 at $1.91");
  assert.equal(row.moved, "Backed");
});

test("line movement rows read prices and Overs the right way round", () => {
  const rows = lineMovementRows([
    { market: "moneyline", side: "away", opening: { median_decimal: 2.2, line: null }, latest: { median_decimal: 2.5, line: null } },
    { market: "total", side: "over", opening: { median_decimal: 1.91, line: 47 }, latest: { median_decimal: 1.91, line: 48.5 } },
    { market: "moneyline", side: "home", opening: { median_decimal: 1.7, line: null }, latest: { median_decimal: 1.71, line: null } },
  ], (side) => (side === "home" ? "Chiefs" : "Bills"));
  assert.deepEqual(rows.map((row) => [row.side, row.moved]), [["Bills", "Drifted"], ["Chiefs", "Steady"], ["Over", "Backed"]]);
});

test("beating the close: price on head to head, line first on spreads and totals", () => {
  const close = (market, side, line, median) => ({ market, side, line, median_decimal: median });
  assert.equal(closingComparison({ decimalOdds: 2.3 }, close("moneyline", "away", null, 2.1)).beat, true);
  assert.equal(closingComparison({ decimalOdds: 1.95 }, close("moneyline", "home", null, 2.0)).beat, false);
  assert.equal(closingComparison({ decimalOdds: 1.91, line: 3.5 }, close("spread", "away", 3, 1.91)).beat, true);
  assert.equal(closingComparison({ decimalOdds: 1.91, line: -4 }, close("spread", "home", -3, 1.91)).beat, false);
  assert.equal(closingComparison({ decimalOdds: 1.91, line: 46.5 }, close("total", "over", 47.5, 1.91)).beat, true);
  assert.equal(closingComparison({ decimalOdds: 1.91, line: 46.5 }, close("total", "under", 47.5, 1.91)).beat, false);
  assert.equal(closingComparison({ decimalOdds: 1.95, line: 47.5 }, close("total", "under", 47.5, 1.91)).kind, "price");
  assert.equal(closingComparison({ decimalOdds: 1.95 }, null), null);
});

test("the betting record counts bets that beat the close, and only when closes exist", () => {
  const row = { week: 14, kickoff: KICKOFF, generatedAt: "2026-12-03T00:00:00Z", awayCode: "BUF", homeCode: "KC",
    actualAwayScore: 24, actualHomeScore: 20, recommendations: [
      { market: "Moneyline", selection: "Bills to win", teamCode: "BUF", decimalOdds: 2.3, modelProbability: 0.5, marketProbability: 0.43 },
      { market: "Total points", selection: "Under 47.5", decimalOdds: 1.87, line: 47.5, modelProbability: 0.6, marketProbability: 0.52 },
    ] };
  const closes = [
    { game_key: "BUF@KC", market: "moneyline", side: "away", line: null, median_decimal: 2.1 },
    { game_key: "BUF@KC", market: "total", side: "under", line: 47.5, median_decimal: 1.91 },
  ];
  assert.equal(closeForBet(row.recommendations[1], row, closes).side, "under");
  const withCloses = buildBestBetRecord([row], closes);
  assert.equal(withCloses.overall.closeCompared, 2);
  assert.equal(withCloses.overall.closeBeaten, 1);
  const without = buildBestBetRecord([row]);
  assert.equal(without.overall.closeCompared, 0);
  assert.ok(without.bets.every((bet) => bet.closing === null));
});

test("the track record does not read closing prices while switched off", async () => {
  const tables = [];
  const client = { from(table) { tables.push(table); return fakeClient().from(table); } };
  await loadTrackRecord(client, 2026, { env: {} });
  assert.ok(!tables.includes(CLOSING_TABLE));
  await loadTrackRecord(client, 2026, { env: ON });
  assert.ok(tables.includes(CLOSING_TABLE));
});

test("readGameHistory reads both tables for one game", async () => {
  const client = fakeClient({
    [HISTORY_TABLE]: [{ season: 2026, game_key: "BUF@KC", market: "moneyline", side: "home", median_decimal: 1.7, captured_at: "2026-12-02T00:00:00Z" }],
    [CLOSING_TABLE]: [{ season: 2026, game_key: "BUF@KC", market: "moneyline", side: "home", median_decimal: 1.65, captured_at: "2026-12-07T17:30:00Z" }],
  });
  const [entry] = await readGameHistory(client, { season: 2026, away: "BUF", home: "KC" });
  assert.equal(entry.opening.median_decimal, 1.7);
  assert.equal(entry.closing.median_decimal, 1.65);
});

// The routes.
function createRes() {
  return { statusCode: 200, headers: {}, body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; } };
}

beforeEach(() => { process.env.CRON_SECRET = "test-cron-secret"; process.env.SHARP_API_KEY = "test-key"; });
afterEach(() => { delete process.env.CRON_SECRET; delete process.env.SHARP_API_KEY; });

test("the closing-capture route needs the cron secret and is off by default", async () => {
  const unauthorised = createRes();
  await handleOddsRequest({ method: "GET", url: "/api/nfl/odds?captureClosing=1", headers: {} }, unauthorised, { client: fakeClient(), env: ON });
  assert.equal(unauthorised.statusCode, 401);
  const off = createRes();
  await handleOddsRequest({ method: "GET", url: "/api/nfl/odds?captureClosing=1", headers: { authorization: "Bearer test-cron-secret" } },
    off, { client: fakeClient(), env: {} });
  assert.equal(off.statusCode, 200);
  assert.deepEqual(off.body, { status: "disabled", providerRequests: 0 });
});

test("the price-history route says unavailable while switched off", async () => {
  const res = createRes();
  await handleOddsRequest({ method: "GET", url: "/api/nfl/odds?priceHistory=1&away=BUF&home=KC&season=2026", headers: {} },
    res, { client: fakeClient(), env: {} });
  assert.deepEqual(res.body, { available: false, markets: [] });
});

test("the price-history route returns the game's movement when switched on", async () => {
  const client = fakeClient({ [HISTORY_TABLE]: [{ season: 2026, game_key: "BUF@KC", market: "moneyline", side: "home", median_decimal: 1.7, captured_at: "2026-12-02T00:00:00Z" }] });
  const res = createRes();
  await handleOddsRequest({ method: "GET", url: "/api/nfl/odds?priceHistory=1&away=BUF&home=KC&season=2026", headers: {} }, res, { client, env: ON });
  assert.equal(res.body.available, true);
  assert.equal(res.body.markets.length, 1);
});
