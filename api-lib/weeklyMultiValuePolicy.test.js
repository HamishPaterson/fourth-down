import test from "node:test";
import assert from "node:assert/strict";
import { MULTI_VALUE_POLICY, selectValueLegs, temperedValue, selectBalancedLegs, legChance } from "./weeklyMultiValuePolicy.js";
import { tdLegFromModelPick } from "./weeklyMulti.js";
import { createWeeklyMultiPreparationHandler } from "./weeklyMultiPreparation.js";
import { lockFixture, lockDatabase, lockResponse } from "./weeklyLockTestHelpers.js";

const row = (id, decimalOdds, modelProbability, marketFamily = "moneyline", policy = MULTI_VALUE_POLICY) => {
  const bet = { matchupKey: id, selection: id, decimalOdds, modelProbability, marketFamily, impliedProbability: 1 / decimalOdds };
  return { ...bet, tempered: temperedValue(bet, policy) };
};
const pick = (rows, policy = MULTI_VALUE_POLICY) => selectValueLegs(rows, policy, 5);

test("tempering keeps only the demonstrated share of the disagreement", () => {
  assert.deepEqual(row("SF", 2, .8).tempered, { weight: .4, probability: .62, expectedValue: .24 });
  assert.equal(row("SF", 2, .8, "spread").tempered.probability, .56);
  assert.equal(row("X", 2, .8, "other").tempered, null);
});

test("moneylines and spreads compete on value alone, one leg per matchup", () => {
  const rows = [row("A", 1.58, .84), row("B", 1.94, .82, "spread"), row("B", 1.32, .9), row("C", 2, .77, "spread"),
    row("D", 1.45, .757), row("E", 1.31, .829), row("F", 1.215, .9)];
  const { legs } = pick(rows);
  assert.equal(legs.length, 5);
  assert.deepEqual(legs.map((leg) => leg.selection + ":" + leg.marketFamily),
    ["A:moneyline", "B:spread", "C:spread", "D:moneyline", "F:moneyline"]);
  for (let i = 1; i < legs.length; i++) assert.ok(legs[i - 1].tempered.expectedValue >= legs[i].tempered.expectedValue);
});

test("totals and props are in the pool and earn a leg as soon as their record gives them weight", () => {
  const families = ["total", "rushing-props", "receiving-props", "passing-props", "anytime-td"];
  const moneylines = ["A", "B", "C", "D", "E"].map((id) => row(id, 1.4, .8));
  for (const family of families) {
    assert.ok(row("X", 1.9, .95, family).tempered, family);
    assert.equal(pick([row("X", 1.9, .95, family)]).legs.length, 0, family + " has no demonstrated edge yet");
    const earned = { ...MULTI_VALUE_POLICY, weights: { ...MULTI_VALUE_POLICY.weights, [family]: .4 } };
    const { legs } = pick([...moneylines, row("X", 1.9, .8, family, earned)], earned);
    assert.equal(legs[0].marketFamily, family);
  }
});

test("long shots and bets without value stay out, and a short set is reported rather than padded", () => {
  const { legs } = pick([row("LONG", 3.65, .6), row("COIN", 2.22, .638), row("NOEDGE", 1.5, .6), row("A", 1.58, .84)]);
  assert.deepEqual(legs.map((leg) => leg.selection), ["A"]);
});

test("the stored threshold fits the weekly_best_multis constraint", () => {
  for (const rows of [[], [row("A", 1.58, .84)]]) {
    const { threshold } = pick(rows);
    assert.ok(threshold >= .55 && threshold <= .65);
  }
});

test("the production lock uses this policy and stays not ready without five legs", async () => {
  const run = async (mutate = () => {}) => {
    const fixture = lockFixture(); mutate(fixture);
    const db = lockDatabase(fixture), res = lockResponse(), previous = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "fixture-only-secret";
    try {
      await createWeeklyMultiPreparationHandler({ createClient: () => db, getNow: () => fixture.now, readOdds: async () => fixture.odds })(
        { method: "GET", headers: { authorization: "Bearer fixture-only-secret" }, query: {} }, res);
    } finally { if (previous === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = previous; }
    return { res, db };
  };
  const locked = await run();
  assert.equal(locked.res.body.status, "locked");
  assert.equal(locked.res.body.record.legs.length, 5);
  assert.equal(locked.res.body.record.model_probability_threshold, .55);
  assert.ok(locked.res.body.record.legs.every((leg) => leg.chance >= .55));
  const short = await run((fixture) => { fixture.predictions[0].bestBets.candidates = []; });
  assert.equal(short.res.body.status, "not ready");
  assert.equal(short.db.tables.weekly_best_multis.length, 0);
});

// The Weekly Multi's balanced rule (owner, 21 Dec 2026): likely and fairly priced, mixed bet types.
const leg = (id, marketFamily, decimalOdds, modelProbability) =>
  ({ matchupKey: id, selection: id, marketFamily, decimalOdds, modelProbability, impliedProbability: 1 / decimalOdds,
    expectedValue: modelProbability * decimalOdds - 1 });

test("a leg's chance is the average of our chance and the bookmaker's", () => {
  assert.equal(legChance(leg("a", "spread", 1.909, .8)), Math.round((.8 + 1 / 1.909) / 2 * 10000) / 10000);
});

test("a spread the model loves but the bookmaker prices at evens ranks below a likely fair favourite", () => {
  const { legs } = selectBalancedLegs([leg("g1", "spread", 1.909, .8), leg("g2", "moneyline", 1.55, .72)], 1);
  assert.equal(legs[0].matchupKey, "g2");
});

test("never a leg where our chance is below the bookmaker's or the price is under $1.25", () => {
  const { legs } = selectBalancedLegs([leg("g1", "moneyline", 1.6, .55), leg("g2", "player_pass_yds", 1.2, .9)], 5);
  assert.deepEqual(legs, []);
});

test("a favourite under $1.50 is left out while there are enough other legs", () => {
  const rows = [leg("short", "moneyline", 1.3, .9), ...["g1", "g2", "g3", "g4", "g5"].map((id) => leg(id, "spread", 1.9, .65))];
  assert.ok(selectBalancedLegs(rows, 5).legs.every((row) => row.matchupKey !== "short"));
});

test("a thin week still fills five legs: short favourites, then legs only our model rates 55%", () => {
  const rows = [leg("g1", "moneyline", 1.6, .7), leg("g2", "moneyline", 1.3, .85), leg("g3", "moneyline", 1.4, .8),
    leg("g4", "spread", 1.909, .56), leg("g5", "player_rush_yds", 1.95, .56), leg("g6", "anytime-td", 1.6, .7)];
  const { legs } = selectBalancedLegs(rows, 5);
  assert.deepEqual(legs.map((row) => row.matchupKey).sort(), ["g1", "g2", "g3", "g4", "g5"]);
});

test("anytime TD legs need our chance at 80% or more", () => {
  const { legs } = selectBalancedLegs([leg("g1", "anytime-td", 1.4, .79), leg("g2", "anytime-td", 1.29, .85)], 5);
  assert.deepEqual(legs.map((row) => row.matchupKey), ["g2"]);
});

test("no more than two legs of one type while other types qualify, and one leg per game", () => {
  const rows = [leg("g1", "moneyline", 1.5, .75), leg("g2", "moneyline", 1.5, .74), leg("g3", "moneyline", 1.5, .73),
    leg("g4", "anytime-td", 1.4, .82), leg("g5", "player_rush_yds", 1.87, .6), leg("g1", "spread", 1.9, .6)];
  const { legs } = selectBalancedLegs(rows, 4);
  assert.deepEqual(legs.map((row) => row.legType).sort(), ["anytime-td", "head-to-head", "head-to-head", "player-prop"]);
  assert.equal(new Set(legs.map((row) => row.matchupKey)).size, 4);
});

test("a week short on variety still fills the Multi with the next likeliest legs", () => {
  const rows = ["g1", "g2", "g3", "g4", "g5"].map((id, index) => leg(id, "moneyline", 1.6, .7 - index / 100));
  assert.equal(selectBalancedLegs(rows, 5).legs.length, 5);
});

test("our top TD scorer becomes a Multi leg only when strong and priced live", () => {
  const pick = { source: "model-only", modelPickEligible: true, playerName: "Jahmyr Gibbs", modelProbability: .85,
    decimalOdds: 1.29, quoteId: "q1", sportsbook: "BK" };
  assert.equal(tdLegFromModelPick(pick).selection, "Jahmyr Gibbs anytime TD");
  assert.equal(tdLegFromModelPick(pick).market, "Anytime touchdown");
  assert.equal(tdLegFromModelPick({ ...pick, modelProbability: .7 }), null);
  assert.equal(tdLegFromModelPick({ ...pick, quoteId: null }), null);
  assert.equal(tdLegFromModelPick({ ...pick, source: "unavailable" }), null);
});
