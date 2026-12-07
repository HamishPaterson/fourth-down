import test from "node:test";
import assert from "node:assert/strict";
import { alignShownScore, predictMatchup } from "./predictionEngine.js";

const sims = (scores) => scores.map((score) => ({
  score, passingTD: 1, rushingTD: 1, defensiveTD: 0, fieldGoals: 1,
  fieldGoalAttempts: 1, extraPoints: 2, fieldGoalAttemptsByBucket: {}, twoPoint: 0, safeties: 0,
}));
const team = (score, expectedPoints, pool) => {
  const result = { ...sims([score])[0], expectedPoints, specialTeamsSimulation: {} };
  Object.defineProperty(result, "reselectRepresentative", { enumerable: false, value: (bounds) => {
    const fit = sims(pool).filter((s) => (bounds.above == null || s.score > bounds.above) &&
      (bounds.below == null || s.score < bounds.below));
    return fit.sort((a, b) => Math.abs(a.score - expectedPoints) - Math.abs(b.score - expectedPoints))[0] || null;
  } });
  return result;
};

test("a near-even game shows the win-chance favourite ahead (DAL 26-24 SEA, SEA 52%)", () => {
  const away = team(26, 24.6, [20, 23, 24, 26, 27, 30]);
  const home = team(24, 25.1, [21, 24, 27, 28, 31]);
  const aligned = alignShownScore(away, home, "home");
  assert(aligned.home.score > aligned.away.score);
  // Seattle up to 27 is 1.9 from its expected points; Dallas down to 23 is 1.6, so Dallas moves.
  assert.equal(aligned.away.score, 23);
  assert.equal(aligned.home.score, 24);
});

test("the shown score helper keeps saved fields and drops nothing it should keep", () => {
  const away = team(20, 21, [17, 20, 23]);
  const home = team(17, 21.4, [17, 21, 24]);
  const aligned = alignShownScore(away, home, "home");
  assert.equal(aligned.home.score, 21);
  assert.equal(aligned.home.expectedPoints, 21.4);
  assert.deepEqual(aligned.away, away);
  assert(!Object.keys(aligned.home).includes("reselectRepresentative"));
});

test("when no simulation can lead the right way, the scores stay as they were", () => {
  const away = team(20, 20, [20]);
  const home = team(17, 20.2, [17]);
  const aligned = alignShownScore(away, home, "home");
  assert.equal(aligned.away, away);
  assert.equal(aligned.home, home);
});

test("every full prediction shows the win-chance favourite ahead or level", () => {
  const codes = ["DAL", "SEA", "KC", "BUF", "DET", "PHI"];
  let checked = 0;
  for (const away of codes) for (const home of codes) {
    if (away === home) continue;
    const p = predictMatchup(away, home, { week: 14 });
    checked += 1;
    if (p.home.score === p.away.score) continue;
    const shownHome = p.home.score > p.away.score;
    if (p.homeWinProbability !== p.awayWinProbability) {
      assert.equal(shownHome, p.homeWinProbability > p.awayWinProbability, `${away}@${home}`);
    }
    assert.equal(p.winner, shownHome ? home : away);
    assert(!JSON.stringify(p).includes("reselectRepresentative"));
  }
  assert.equal(checked, codes.length * (codes.length - 1));
});
