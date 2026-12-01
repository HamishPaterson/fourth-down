import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";

let server, bestBetOfTheDay, tdPriceNote;
before(async () => {
  server = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  ({ bestBetOfTheDay, tdPriceNote } = await server.ssrLoadModule("/src/pages/Predictions.jsx"));
});
after(async () => { await server?.close(); });

// Qualified: game edge >= .045 and EV >= .03 (see isQualifiedBestBet).
const bet = (selection, edge, score, extra = {}) => ({ category: "Game", market: "Moneyline", selection,
  modelProbability: .6, marketProbability: .6 - edge, edge, expectedValue: .05, decimalOdds: 1.9, score, ...extra });
const game = (away, home, kickoff, bets = [], extra = {}) => ({ awayCode: away, homeCode: home, kickoff, week: 13,
  fourthDownPick: home, fourthDownWinnerProbability: .6, bestBets: { recommendations: bets }, ...extra });

const now = Date.parse("2026-12-06T02:00:00Z");
const todayA = new Date(now + 2 * 3600000).toISOString();
const todayB = new Date(now + 5 * 3600000).toISOString();
const tomorrow = new Date(now + 26 * 3600000).toISOString();

test("picks the strongest qualified bet of any market from the next game day only", () => {
  const rows = [
    game("JAX", "TEN", todayA, [bet("Jaguars", .06, .05)]),
    game("SEA", "DEN", todayB, [bet("Broncos +3.5", .08, .07, { market: "Spread" }), bet("Weak", .01, .2)]),
    game("SF", "CAR", tomorrow, [bet("49ers", .2, .5)]),
  ];
  const featured = bestBetOfTheDay(rows, { now, currentWeek: 13 });
  assert.equal(featured.kind, "bet");
  assert.equal(featured.bet.selection, "Broncos +3.5", "unqualified and other-day bets never win");
  assert.equal(featured.games, 2);
  assert.equal(featured.isToday, new Date(todayA).toDateString() === new Date(now).toDateString());
});

test("player props compete when Best Bets has qualified them", () => {
  const prop = bet("Jaxon Smith-Njigba over 85.5", .1, .09, { category: "Player", market: "Receiving yards", expectedValue: .08 });
  const featured = bestBetOfTheDay([game("SEA", "DEN", todayA, [bet("Broncos", .05, .04), prop])], { now, currentWeek: 13 });
  assert.equal(featured.bet.market, "Receiving yards");
});

test("with no qualified bet it falls back to the most confident winner and says so", () => {
  const rows = [game("JAX", "TEN", todayA, [], { fourthDownWinnerProbability: .7 }),
    game("SEA", "DEN", todayB, [], { fourthDownWinnerProbability: .8 })];
  const featured = bestBetOfTheDay(rows, { now, currentWeek: 13 });
  assert.equal(featured.kind, "pick");
  assert.equal(featured.row.homeCode, "DEN");
});

test("a lean (projected tie) is never featured; with nothing else there's no card", () => {
  const lean = game("CAR", "TB", todayA, [], { fourthDownWinnerProbability: .53, fourthDownAwayScore: 23, fourthDownHomeScore: 23 });
  assert.equal(bestBetOfTheDay([lean], { now, currentWeek: 13 }), null);
  const byThree = game("SEA", "DEN", todayB, [], { fourthDownWinnerProbability: .51, fourthDownAwayScore: 20, fourthDownHomeScore: 23 });
  const featured = bestBetOfTheDay([lean, byThree], { now, currentWeek: 13 });
  assert.equal(featured.row.homeCode, "DEN", "the more confident lean loses to a real pick");
});

test("started, finished and other-week games are never featured", () => {
  const started = game("JAX", "TEN", new Date(now - 60000).toISOString(), [bet("Jaguars", .2, .9)]);
  assert.equal(bestBetOfTheDay([started], { now, currentWeek: 13 }), null);
  const oldWeek = bestBetOfTheDay([game("SEA", "DEN", todayA, [bet("Broncos", .2, .9)], { week: 12 })], { now, currentWeek: 13 });
  assert.equal(oldWeek.kind, "pick", "stale Best Bets from another week are not used");
});

test("the TD card shows the bookies' chance beside the model's, with no value verdict", () => {
  const pick = { source: "model-only", modelProbability: .31, decimalOdds: 5, price: 400, sportsbook: "BetMGM" };
  assert.equal(tdPriceNote(pick), "Bookies’ chance: 20% (best price $5.00 at BetMGM). Our model: 31%. US bookmaker prices, updated once a day.");
  for (const probability of [.12, .2, .31, .6]) {
    assert.doesNotMatch(tdPriceNote({ ...pick, modelProbability: probability }), /higher|lower|value|edge|same as/i, "no verdict on TD value");
  }
  assert.equal(tdPriceNote({ ...pick, decimalOdds: null, price: null }), null);
  assert.equal(tdPriceNote({ ...pick, source: "unavailable" }), null);
});
