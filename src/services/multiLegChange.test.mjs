import test from "node:test";
import assert from "node:assert/strict";
import { multiLegChanged } from "./multiLegChange.js";

const lockedAt = "2026-12-16T23:00:00Z";
const prediction = { awayCode: "BAL", homeCode: "PIT", fourthDownPick: "BAL", fourthDownAwayScore: 24, fourthDownHomeScore: 20,
  generatedAt: "2026-12-19T23:20:00Z" };
const changed = (leg, team, over = {}) => multiLegChanged({ leg, team, lockedAt, prediction: { ...prediction, ...over } });

test("a winner leg is flagged only when our pick is now the other team", () => {
  assert.equal(changed({ market: "Moneyline", selection: "PIT" }, "PIT"), true);
  assert.equal(changed({ market: "Moneyline", selection: "BAL" }, "BAL"), false);
});

test("spread and total legs are flagged when our score no longer covers them", () => {
  assert.equal(changed({ market: "Spread", selection: "PIT +3.5" }, "PIT"), true);
  assert.equal(changed({ market: "Spread", selection: "PIT +4.5" }, "PIT"), false);
  assert.equal(changed({ market: "Spread", selection: "BAL -3.5" }, "BAL"), false);
  assert.equal(changed({ market: "Spread", selection: "BAL -6.5" }, "BAL"), true);
  assert.equal(changed({ market: "Total", selection: "Over 46.5" }, null), true);
  assert.equal(changed({ market: "Total", selection: "Under 46.5" }, null), false);
});

test("nothing is flagged without a newer prediction, or for a player leg", () => {
  assert.equal(changed({ market: "Moneyline", selection: "PIT" }, "PIT", { generatedAt: "2026-12-16T22:00:00Z" }), false);
  assert.equal(multiLegChanged({ leg: { market: "Moneyline" }, team: "PIT", lockedAt, prediction: undefined }), false);
  assert.equal(changed({ market: "Receiving yards", selection: "Player Over 55.5" }, "PIT"), false);
});
