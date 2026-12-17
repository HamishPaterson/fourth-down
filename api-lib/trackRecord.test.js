import assert from "node:assert/strict";
import { test } from "node:test";
import { buildBestBetRecord, buildMultiRecord, settleBet, loadTrackRecord } from "./trackRecord.js";

const row = (week, away, home, awayScore, homeScore, recommendations, extra = {}) => ({ week, awayCode: away, homeCode: home,
  kickoff: "2026-11-20T01:00:00Z", generatedAt: "2026-11-19T00:00:00Z", actualAwayScore: awayScore, actualHomeScore: homeScore,
  recommendations, ...extra });
const ml = (team, odds) => ({ market: "Moneyline", teamCode: team, selection: team, decimalOdds: odds, modelProbability: .6, marketProbability: .5 });
const spread = (team, line, odds = 1.91) => ({ market: "Spread", teamCode: team, selection: `${team} ${line}`, line, decimalOdds: odds });
const total = (side, line, odds = 1.91) => ({ market: "Total", selection: `${side} ${line}`, line, decimalOdds: odds });
const prop = { market: "Receiving yards", category: "Player", selection: "Player over 60.5", decimalOdds: 1.9 };

test("each bet is settled at its saved price with a 1-unit stake", () => {
  const game = { awayCode: "SEA", homeCode: "DEN", actualAwayScore: 20, actualHomeScore: 24 };
  assert.deepEqual(settleBet(ml("DEN", 1.8), game), { result: "won", profit: .8 });
  assert.deepEqual(settleBet(ml("SEA", 2.1), game), { result: "lost", profit: -1 });
  assert.deepEqual(settleBet(spread("SEA", 4), game), { result: "push", profit: 0 });
  assert.equal(settleBet(spread("SEA", 4.5), game).result, "won");
  assert.equal(settleBet(total("Over", 43.5), game).result, "won");
  assert.equal(settleBet(total("Under", 43.5), game).result, "lost");
  assert.equal(settleBet(prop, game).result, "not graded");
  assert.equal(settleBet(ml("DEN", 1.8), { ...game, actualAwayScore: null, actualHomeScore: null }).result, "pending");
});

test("the record counts every bet shown before kickoff and nothing saved after it", () => {
  const record = buildBestBetRecord([
    row(10, "SEA", "DEN", 20, 24, [ml("DEN", 1.8), spread("SEA", 4), prop]),
    row(11, "KC", "LV", 30, 10, [ml("LV", 3.5), total("Over", 38.5)]),
    row(11, "BUF", "MIA", null, null, [ml("BUF", 1.5)]),
    row(11, "NE", "NYJ", 10, 0, [ml("NE", 2)], { generatedAt: "2026-11-21T00:00:00Z" }),
  ]);
  assert.equal(record.bets.length, 6, "the post-kickoff save is ignored; the prop and the pending bet are kept");
  const o = record.overall;
  assert.deepEqual([o.won, o.lost, o.push, o.pending, o.notGraded], [2, 1, 1, 1, 1]);
  assert.equal(o.staked, 3, "pushes, pending and ungraded bets risk nothing in the profit figures");
  assert.equal(o.profit, round(.8 - 1 + .91));
  assert.equal(o.returnPerBet, round(.71 / 3, 3));
  assert.deepEqual(record.byWeek.map((entry) => entry.week), [10, 11]);
  assert.ok(record.byMarket.find((entry) => entry.family === "moneyline" && entry.label === "Head to head"));
});
const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

test("a Multi wins only when every leg wins; a push drops out of the price", () => {
  const rows = [row(10, "SEA", "DEN", 20, 24, []), row(10, "KC", "LV", 30, 10, []), row(11, "BUF", "MIA", null, null, [])];
  const leg = (away, home, bet) => ({ ...bet, awayCode: away, homeCode: home });
  const { multis, won, lost, profit } = buildMultiRecord([
    { season: 2026, week: 10, lock_at: "x", legs: [leg("SEA", "DEN", ml("DEN", 1.5)), leg("KC", "LV", ml("KC", 1.4)), leg("SEA", "DEN", spread("SEA", 4))] },
    { season: 2026, week: 9, lock_at: "x", legs: [] },
  ], rows);
  assert.equal(multis.length, 1, "a lock with no legs is not a Multi");
  assert.equal(multis[0].result, "won");
  assert.equal(multis[0].price, 2.1);
  assert.deepEqual([won, lost, profit], [1, 0, 1.1]);
  const lostMulti = buildMultiRecord([{ week: 10, legs: [leg("SEA", "DEN", ml("SEA", 2)), leg("BUF", "MIA", ml("BUF", 1.3))] }], rows);
  assert.equal(lostMulti.multis[0].result, "lost", "one losing leg settles it even with a leg still to play");
  assert.equal(lostMulti.profit, -1);
  const pending = buildMultiRecord([{ week: 11, legs: [leg("BUF", "MIA", ml("BUF", 1.3))] }], rows);
  assert.equal(pending.multis[0].result, "pending");
  assert.equal(pending.multis[0].profit, null);
});

test("loading reads only the columns it needs and keeps the latest lock per week", async () => {
  const selects = [];
  const client = { from(table) { return { select(columns) { selects.push([table, columns]);
    const answer = table === "prediction_snapshots"
      ? { data: [{ week: 10, away_code: "SEA", home_code: "DEN", kickoff: "2026-11-20T01:00:00Z", actual_away_score: 20, actual_home_score: 24,
        generatedAt: "2026-11-19T00:00:00Z", recommendations: [ml("DEN", 1.8)] }], error: null }
      : { data: [{ week: 10, lock_at: "2026-11-18T00:00:00Z", legs: [{ ...ml("SEA", 2), awayCode: "SEA", homeCode: "DEN" }] },
        { week: 10, lock_at: "2026-11-19T00:00:00Z", legs: [{ ...ml("DEN", 1.8), awayCode: "SEA", homeCode: "DEN" }] }], error: null };
    return { eq() { return this; }, then: (resolve, reject) => Promise.resolve(answer).then(resolve, reject) };
  } }; } };
  const record = await loadTrackRecord(client, 2026);
  assert.ok(selects.filter(([table]) => table === "prediction_snapshots").every(([, columns]) => !/(^|,)(\*|data_quality)(,|$)/.test(columns)), "never the half-megabyte full rows");
  assert.equal(record.bestBets.overall.won, 1);
  assert.equal(record.multi.multis.length, 1);
  assert.equal(record.multi.multis[0].result, "won", "the later lock replaced the earlier one");
});

test("player props settle on the full-game stat from the game logs; no game means no action", () => {
  const logs = { latestWeek: 12, game: (id, week) => (id === "00-1" && week === 12
    ? { receptions: 5, receivingYards: 71, carries: 2, rushingYards: 9, passingYards: 0 } : null) };
  const bet = (selection, line, extra = {}) => ({ market: "Receiving yards", category: "Player", selection, line,
    decimalOdds: 1.9, personnelId: "00-1", ...extra });
  const game = { week: 12, awayCode: "SEA", homeCode: "DEN", actualAwayScore: 20, actualHomeScore: 24 };
  assert.deepEqual(settleBet(bet("Jo Smith Over 60.5 receiving yards", 60.5), game, logs), { result: "won", profit: .9, actual: 71 });
  assert.equal(settleBet(bet("Jo Smith Under 60.5 receiving yards", 60.5), game, logs).result, "lost");
  assert.equal(settleBet(bet("Jo Smith Over 79.5 rush + receiving yards", 79.5, { market: "Rush + receiving yards" }), game, logs).result, "won");
  assert.equal(settleBet(bet("Jo Smith Over 71 receiving yards", 71), game, logs).result, "push");
  assert.deepEqual(settleBet(bet("Al Jones Over 40.5 receiving yards", 40.5, { personnelId: "00-2" }), game, logs),
    { result: "push", profit: 0, noAction: true });
  assert.equal(settleBet(bet("Jo Smith Over 60.5 receiving yards", 60.5), { ...game, week: 13 }, logs).result, "pending");
  assert.equal(settleBet(bet("Jo Smith Over 60.5 receiving yards", 60.5), game, null).result, "pending");
  assert.equal(settleBet(bet("Jo Smith Over 60.5 receiving yards", 60.5, { personnelId: null }), game, logs).result, "not graded");
  assert.equal(settleBet(bet("Jo Smith Over 1.5 passing touchdowns", 1.5, { market: "Passing touchdowns" }), game, logs).result, "not graded");
  const record = buildBestBetRecord([row(12, "SEA", "DEN", 20, 24, [bet("Jo Smith Over 60.5 receiving yards", 60.5)])], [], logs);
  assert.equal(record.overall.won, 1);
  assert.equal(record.byMarket[0].label, "Receiving props");
});

test("a Multi prop leg is graded from the game logs for the Multi's week", () => {
  const logs = { latestWeek: 13, game: (id, week) => (id === "00-1" && week === 13 ? { receptions: 7, receivingYards: 88, carries: 0, rushingYards: 0, passingYards: 0 } : null) };
  const games = [row(13, "SEA", "DEN", 20, 24, [])];
  const multi = { season: 2026, week: 13, lock_at: "2026-12-03T22:30:00Z", legs: [
    { market: "Spread", teamCode: "DEN", selection: "DEN -3.5", line: -3.5, decimalOdds: 1.9, awayCode: "SEA", homeCode: "DEN" },
    { market: "Receptions", category: "Player", selection: "Jo Smith Over 5.5 receptions", line: 5.5, decimalOdds: 2,
      personnelId: "00-1", propModel: "usage-1", awayCode: "SEA", homeCode: "DEN" }] };
  const record = buildMultiRecord([multi], games, logs);
  assert.deepEqual(record.multis[0].legs.map((leg) => leg.result), ["won", "won"]);
  assert.equal(record.multis[0].result, "won");
  assert.equal(record.multis[0].price, 3.8);
});
