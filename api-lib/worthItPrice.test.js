import assert from "node:assert/strict";
import { test } from "node:test";
import { multiWorthItPrice, worthItPrice, WORTH_IT_EDGE, WORTH_IT_EV } from "../src/services/oddsDisplay.js";
import { isQualifiedBestBet, MIN_GAME_EDGE, MIN_GAME_EV, MIN_PROP_EDGE, MIN_PROP_EV } from "../src/services/bestBetsService.js";

test("the worth-it bar is the Best Bets bar", () => {
  assert.equal(WORTH_IT_EDGE, MIN_GAME_EDGE);
  assert.equal(WORTH_IT_EDGE, MIN_PROP_EDGE);
  assert.equal(WORTH_IT_EV, MIN_GAME_EV);
  assert.equal(WORTH_IT_EV, MIN_PROP_EV);
});

test("at the worth-it price a bet still qualifies, and a cent less it doesn't", () => {
  for (const p of [.35, .5, .62, .78, .84]) {
    const price = worthItPrice(p);
    const bet = (odds) => ({ category: "Game", modelProbability: p, edge: p - 1 / odds, expectedValue: p * odds - 1 });
    assert.ok(isQualifiedBestBet(bet(price)), `qualifies at $${price} for ${p}`);
    assert.ok(!isQualifiedBestBet(bet(price - .01)), `not at $${(price - .01).toFixed(2)} for ${p}`);
  }
  assert.equal(worthItPrice(.84), 1.26, "an 84% favourite is worth it at $1.26 or better");
  assert.equal(worthItPrice(.5), 2.2, "a coin flip needs $2.20: the 4.5-point edge bites before the 3% value does");
  assert.equal(worthItPrice(.04), null, "no price makes a 4% chance clear a 4.5-point edge");
  assert.equal(worthItPrice(null), null);
});

test("a Multi is worth it when its combined chance gives 3% value", () => {
  assert.equal(multiWorthItPrice([{ modelProbability: .8 }, { modelProbability: .75 }]), 1.72);
  assert.equal(multiWorthItPrice([]), null);
  assert.equal(multiWorthItPrice([{ modelProbability: .8 }, { modelProbability: null }]), null);
});
