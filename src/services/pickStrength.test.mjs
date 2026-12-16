import test from "node:test";
import assert from "node:assert/strict";
import past from "../../data/pick-strength-2026.js";
import { pickConfidence, pickStrength, strengthLabel } from "./pickStrength.js";

test("a label needs both the win chance and the second opinion, whichever side is picked", () => {
  for (const [chance, opinion, label] of [[0.7, 3, "Strong"], [0.69, 3, "Lean"], [0.55, 1, "Lean"], [0.54, 5, "Toss-up"], [0.8, -1, "Toss-up"], [0.8, null, "Strong"]]) {
    assert.equal(strengthLabel(pickConfidence(chance, opinion)), label, `home ${chance}`);
    assert.equal(strengthLabel(pickConfidence(Number((1 - chance).toFixed(3)), opinion === null ? null : -opinion)), label, `away ${chance}`);
  }
  // The label agrees with the rounded chance on screen, and an unusable chance is never Strong.
  assert.equal(strengthLabel(pickConfidence(0.696, 2)), "Strong");
  assert.equal(strengthLabel(pickConfidence(undefined, 2)), "Toss-up");
});

test("saved picks use their own label from Week 15, and the worked-out one before it", () => {
  const row = { season: 2026, week: 15, awayCode: "SF", homeCode: "LAC", fourthDownPick: "SF", confidenceLabel: "High" };
  assert.equal(pickStrength(row), "Strong");
  assert.equal(pickStrength({ ...row, fourthDownPick: null }), null);
  assert.equal(pickStrength({ ...row, confidenceLabel: null }), null);
  // Older saved labels meant something else, so they are never read.
  assert.equal(pickStrength({ ...row, week: 3, awayCode: "SEA", homeCode: "WSH" }), strengthLabel(past[3]["SEA-WSH"]));
  assert.equal(pickStrength({ ...row, week: 2 }), null);
  assert.equal(pickStrength({ ...row, season: 2025 }), null);
});

test("every game in Weeks 3 to 14 has a label", () => {
  assert.deepEqual(Object.keys(past).map(Number), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  const labels = Object.values(past).flatMap((week) => Object.values(week));
  assert.equal(labels.length, 176);
  assert.ok(labels.every((label) => strengthLabel(label)));
});
