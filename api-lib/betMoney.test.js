import assert from "node:assert/strict";
import { test } from "node:test";
import { perDollar, signedDollars, totalStaked, upDown } from "../src/services/betMoney.js";

test("betting results read as money at $10 a bet, not units", () => {
  assert.equal(upDown(21.61), "Up $216.10");
  assert.equal(upDown(-4), "Down $40");
  assert.equal(upDown(0), "Even");
  assert.equal(signedDollars(0.91), "+$9.10");
  assert.equal(signedDollars(-1), "−$10");
  assert.equal(totalStaked(106), "$1,060");
  assert.equal(perDollar(0.204), "20c profit on every $1 bet");
  assert.equal(perDollar(-0.05), "5c lost on every $1 bet");
  assert.equal(perDollar(null), null);
});
