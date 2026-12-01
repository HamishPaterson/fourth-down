import test from "node:test";
import assert from "node:assert/strict";
import { multiRecapText, weekRecap } from "../src/services/weekRecap.js";

const game = (awayCode, homeCode, away, home, pick, oddsPick) => ({
  awayCode, homeCode, actualAwayScore: away, actualHomeScore: home,
  actualWinner: away === home ? "TIE" : away > home ? awayCode : homeCode, fourthDownPick: pick, oddsPick,
});

test("no recap until every game in the week is final", () => {
  assert.equal(weekRecap([]), null);
  assert.equal(weekRecap([game("NE", "LAC", 35, 10, "NE", "LAC"), { awayCode: "CAR", homeCode: "TB", fourthDownPick: "TB" }]), null);
});

test("finished week: winners, bookies, disagreements, best call and worst miss", () => {
  const recap = weekRecap([
    game("NE", "LAC", 35, 10, "NE", "LAC"),   // against the bookies, right, by 25
    game("CHI", "DET", 39, 35, "DET", "CHI"), // against the bookies, wrong
    game("DEN", "PIT", 5, 27, "DEN", "DEN"),  // agreed, wrong by 22
    game("KC", "BUF", 10, 13, "BUF", "BUF"),  // agreed, right
    game("CAR", "TB", 38, 20, "TB", "TB"),    // agreed, wrong by 18
  ]);
  assert.equal(recap.games, 5);
  assert.deepEqual(recap.model, { correct: 2, total: 5 });
  assert.deepEqual(recap.bookies, { correct: 2, total: 5 });
  assert.deepEqual(recap.differed, { correct: 1, total: 2 });
  assert.equal(recap.bestCall.pick, "NE");
  assert.equal(recap.bestCall.oddsPick, "LAC");
  assert.equal(recap.bestCall.score, "NE 35–10 LAC");
  assert.equal(recap.worstMiss.pick, "DEN");
  assert.equal(recap.worstMiss.score, "DEN 5–27 PIT");
});

test("no best call is invented when every right pick agreed with the bookies", () => {
  const recap = weekRecap([game("KC", "BUF", 10, 13, "BUF", "BUF"), game("DEN", "PIT", 5, 27, "DEN", "DEN")]);
  assert.equal(recap.bestCall, null);
  assert.equal(recap.worstMiss.pick, "DEN");
});

test("ties are left out of the winner counts", () => {
  const recap = weekRecap([game("KC", "BUF", 20, 20, "BUF", "BUF"), game("NE", "LAC", 35, 10, "NE", "NE")]);
  assert.deepEqual(recap.model, { correct: 1, total: 1 });
  assert.equal(recap.worstMiss, null);
});

test("Multi line names the legs that missed", () => {
  assert.equal(multiRecapText({ result: "won", price: 12.5 }), "Paid $12.50");
  assert.equal(multiRecapText({ result: "lost", legs: [{ selection: "NE", result: "won" }, { selection: "DEN", result: "lost" }] }), "DEN missed");
  assert.equal(multiRecapText(null), null);
});
