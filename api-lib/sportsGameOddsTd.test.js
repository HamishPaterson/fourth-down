import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { readFileSync } from "node:fs";
import { handleOddsRequest, getCurrentWeekWindow } from "../api/nfl/odds.js";
import { SNAPSHOT_TABLE } from "./oddsSnapshots.js";
import { attachSgoRowsToEvents, fetchSgoAnytimeTdRows, sgoEventToRows, SGO_TD_ODD_ID } from "./sportsGameOddsTd.js";
import { resolveTeamCode } from "../src/services/oddsApi.js";
import { selectTdModelPick } from "../src/services/bestBetsService.js";

const SECRET = "test-cron-secret";
const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
const WINDOW = getCurrentWeekWindow(NOW);
const KICKOFF = new Date(NOW + 2 * 86400000).toISOString();
const fixture = () => {
  const body = JSON.parse(readFileSync(new URL("./fixtures/sgo-anytime-td-event.json", import.meta.url), "utf8"));
  body.data[0].status.startsAt = KICKOFF;
  return body;
};

function createFakeClient(initial = []) {
  const store = new Map();
  const keyOf = (item) => [item.sport, item.season, item.week, item.market].join("|");
  for (const item of initial) store.set(keyOf(item), { ...item });
  return {
    store,
    from(table) {
      assert.equal(table, SNAPSHOT_TABLE);
      return {
        select() {
          const filters = [];
          const query = {
            eq(column, value) { filters.push((item) => item[column] === value); return query; },
            lt(column, value) { filters.push((item) => item[column] < value); return query; },
            then(resolve, reject) {
              return Promise.resolve({ data: [...store.values()].filter((item) => filters.every((f) => f(item))), error: null })
                .then(resolve, reject);
            },
          };
          return query;
        },
        async upsert(payload) {
          store.set(keyOf(payload), { ...(store.get(keyOf(payload)) || {}), ...payload });
          return { error: null };
        },
      };
    },
  };
}
const res = () => ({ statusCode: 200, body: null, setHeader() {}, status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; } });
const stored = (client, market) => client.store.get(["nfl", 2026, WINDOW.week, market].join("|"));

let calls, responder;
const originalFetch = global.fetch;
beforeEach(() => {
  process.env.CRON_SECRET = SECRET;
  process.env.SPORTSGAMEODDS_API_KEY = "sgo-test-key";
  process.env.SPORTSGAMEODDS_TD_ENABLED = "true";
  calls = [];
  responder = () => ({ status: 200, body: fixture() });
  global.fetch = async (url, init) => {
    calls.push({ url: new URL(url), headers: init?.headers || {} });
    const { status = 200, body = {} } = responder(calls.length);
    return { ok: status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) };
  };
});
afterEach(() => {
  global.fetch = originalFetch;
  for (const key of ["CRON_SECRET", "SPORTSGAMEODDS_API_KEY", "SPORTSGAMEODDS_TD_ENABLED"]) delete process.env[key];
});
const refresh = async (client, now = NOW) => {
  const out = res();
  await handleOddsRequest({ method: "GET", url: "/api/nfl/odds?refreshMarket=player_anytime_td",
    headers: { authorization: `Bearer ${SECRET}` } }, out, { client, now });
  return out;
};

test("a SportsGameOdds event becomes SharpAPI-shaped anytime TD rows, one per player per bookie", () => {
  const rows = sgoEventToRows(fixture().data[0], { fetchedAt: new Date(NOW).toISOString() });
  assert.equal(rows.length, 6);
  const jeanty = rows.find((row) => row.player_name === "Ashton Jeanty" && row.sportsbook === "fanduel");
  assert.equal(jeanty.odds_american, 290);
  assert.equal(jeanty.market_type, "player_anytime_td");
  assert.equal(jeanty.home_team, "Cleveland Browns");
  assert.equal(jeanty.away_team, "Las Vegas Raiders");
  assert.equal(jeanty.provider, "SportsGameOdds");
  assert.equal(jeanty.is_live, false);
  assert.ok(!rows.some((row) => row.player_name === "Brock Bowers"), "markets a bookie has pulled are skipped");
  const started = fixture().data[0];
  started.status.started = true;
  assert.deepEqual(sgoEventToRows(started), [], "games already under way are never priced");
});

test("the request asks only for whole-game anytime TD, this week's unstarted games, key in a header", async () => {
  const { rows, objects } = await fetchSgoAnytimeTdRows({ apiKey: "sgo-test-key", now: new Date(NOW), weekEnd: WINDOW.end });
  assert.equal(rows.length, 6);
  assert.equal(objects, 1);
  const { url, headers } = calls[0];
  assert.equal(url.searchParams.get("oddID"), SGO_TD_ODD_ID);
  assert.equal(url.searchParams.get("leagueID"), "NFL");
  assert.equal(url.searchParams.get("startsAfter"), new Date(NOW).toISOString());
  assert.equal(url.searchParams.get("startsBefore"), new Date(WINDOW.end).toISOString());
  assert.equal(url.searchParams.get("apiKey"), null, "the key never goes in the URL");
  assert.equal(headers["x-api-key"], "sgo-test-key");
});

test("the daily refresh is off unless enabled, and never calls the API when off", async () => {
  delete process.env.SPORTSGAMEODDS_TD_ENABLED;
  const client = createFakeClient();
  const out = await refresh(client);
  assert.equal(out.body.status, "disabled");
  assert.equal(calls.length, 0);
  assert.equal(stored(client, "player_anytime_td"), undefined);
});

test("the refresh saves one snapshot and skips the provider for the rest of the day", async () => {
  const client = createFakeClient();
  const first = await refresh(client);
  assert.equal(first.body.status, "ok");
  assert.equal(stored(client, "player_anytime_td").provider, "SportsGameOdds");
  assert.equal(stored(client, "player_anytime_td").rows.length, 6);
  const again = await refresh(client, NOW + 6 * 3600000);
  assert.equal(again.body.status, "fresh");
  assert.equal(calls.length, 1, "a second run the same day makes no provider call");
  await refresh(client, NOW + 21 * 3600000);
  assert.equal(calls.length, 2, "the next day pulls again");
});

test("a failed or empty pull keeps the last good prices", async () => {
  const client = createFakeClient();
  await refresh(client);
  responder = () => ({ status: 200, body: { data: [] } });
  await refresh(client, NOW + 21 * 3600000);
  assert.equal(stored(client, "player_anytime_td").rows.length, 6);
  responder = () => ({ status: 500, body: {} });
  const failed = await refresh(client, NOW + 45 * 3600000);
  assert.equal(failed.statusCode, 502);
  assert.equal(stored(client, "player_anytime_td").rows.length, 6);
});

test("stored TD prices join the matching SharpAPI game and price the model's TD pick", async () => {
  const sgoRows = sgoEventToRows(fixture().data[0], { fetchedAt: new Date(NOW).toISOString() });
  const sharpCore = { id: "m1", event_id: "sharp-1", home_team: "Cleveland Browns", away_team: "Las Vegas Raiders",
    event_start_time: new Date(Date.parse(KICKOFF) + 60000).toISOString(), sportsbook: "draftkings", market_type: "moneyline",
    selection: "Cleveland Browns", selection_type: "home", odds_american: -120, timestamp: new Date(NOW).toISOString() };
  const attached = attachSgoRowsToEvents(sgoRows, [sharpCore], resolveTeamCode);
  assert.ok(attached.every((row) => row.event_id === "sharp-1"));
  assert.equal(attachSgoRowsToEvents(sgoRows, [{ ...sharpCore, home_team: "Denver Broncos" }], resolveTeamCode)[0].event_id,
    sgoRows[0].event_id, "a different game is never joined");

  const snap = (market, rows, provider = "SharpAPI") => ({ sport: "nfl", season: 2026, week: WINDOW.week, market, provider, rows,
    fetched_at: new Date(NOW - 3600000).toISOString(), status: "ok", row_count: rows.length });
  const client = createFakeClient([snap("moneyline", [sharpCore]), snap("player_anytime_td", sgoRows, "SportsGameOdds")]);
  const out = res();
  await handleOddsRequest({ method: "GET", url: "/api/nfl/odds?props=1&source=snapshot", headers: {} }, out, { client, now: NOW });
  const event = out.body.events.find((item) => item.id === "sharp-1");
  assert.ok(event, "TD prices sit on the SharpAPI event id");
  const fanduel = event.bookmakers.find((book) => book.key === "fanduel");
  const outcome = fanduel.markets.find((m) => m.key === "player_anytime_td").outcomes.find((o) => o.playerName === "Ashton Jeanty");
  assert.equal(outcome.price, 290);
  assert.equal(outcome.quoteSource.provider, "SportsGameOdds");

  // Off: the same stored prices are ignored.
  delete process.env.SPORTSGAMEODDS_TD_ENABLED;
  const off = res();
  await handleOddsRequest({ method: "GET", url: "/api/nfl/odds?props=1&source=snapshot", headers: {} }, off, { client, now: NOW });
  assert.ok(!JSON.stringify(off.body.events).includes("player_anytime_td"));
});

test("end to end: the model chooses its TD scorer, then takes the best SportsGameOdds price for that player", async () => {
  const sgoRows = sgoEventToRows(fixture().data[0], { fetchedAt: new Date(NOW).toISOString() });
  const snap = (market, rows, provider) => ({ sport: "nfl", season: 2026, week: WINDOW.week, market, provider, rows,
    fetched_at: new Date(NOW - 3600000).toISOString(), status: "ok", row_count: rows.length });
  const client = createFakeClient([snap("player_anytime_td", sgoRows, "SportsGameOdds")]);
  const out = res();
  await handleOddsRequest({ method: "GET", url: "/api/nfl/odds?props=1&source=snapshot", headers: {} }, out, { client, now: NOW });
  const oddsEvent = out.body.events[0];
  // Projections: the model rates Watson above Jeanty, so Watson is the pick whatever the prices say.
  const players = [
    { playerName: "Deshaun Watson", personnelId: "watson", team: "CLE", position: "QB",
      anytimeTouchdownProbability: .31, roleConfidence: .8, dataQuality: .9, personnel: { eligible: true } },
    { playerName: "Ashton Jeanty", personnelId: "jeanty", team: "LV", position: "RB",
      anytimeTouchdownProbability: .29, roleConfidence: .9, dataQuality: .9, personnel: { eligible: true } },
  ];
  const personnelViews = Object.fromEntries([["away", "LV"], ["home", "CLE"]].map(([side, team]) => [side, { team,
    players: players.filter((p) => p.team === team).map((p) => ({ canonicalId: p.personnelId, team, status: "Active",
      statusKnown: true, position: p.position, propEligible: true, projectedAvailable: true, eligibleBeforeCutoff: true })) }]));
  // Quotes are judged at the time the bookies last updated them in the fixture.
  const pick = selectTdModelPick({ game: { away: "LV", home: "CLE" }, playerProjections: players, personnelViews,
    oddsEvent, quoteAsOf: new Date("2026-11-30T02:00:00Z") });
  assert.equal(pick.playerName, "Deshaun Watson");
  assert.equal(pick.price, 400, "best of FanDuel +370, Caesars +390, BetMGM +400");
  assert.equal(pick.sportsbook, "BetMGM");
  assert.equal(pick.decimalOdds, 5);
});
