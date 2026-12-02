import assert from "node:assert/strict";
import { test } from "node:test";
import { withSpreadFavourite } from "../src/services/gameResults.js";

const game = { awayCode: "LV", homeCode: "NYJ", actualWinner: "LV", marketSpread: -1.5, oddsPick: null, oddsCorrect: null };

test("no moneyline pick: the spread favourite is the bookies' pick", () => {
  const row = withSpreadFavourite(game);
  assert.deepEqual([row.oddsPick, row.oddsCorrect, row.oddsPickFromSpread], ["NYJ", false, true]);
  assert.equal(withSpreadFavourite({ ...game, marketSpread: 3 }).oddsPick, "LV", "positive home line: the away team is favoured");
  assert.equal(withSpreadFavourite({ ...game, marketSpread: 3 }).oddsCorrect, true);
  assert.equal(game.oddsPick, null, "the saved row isn't changed");
});

test("a saved moneyline pick, a pick'em or no line is left alone", () => {
  assert.equal(withSpreadFavourite({ ...game, oddsPick: "LV" }).oddsPick, "LV");
  assert.equal(withSpreadFavourite({ ...game, marketSpread: 0 }).oddsPick, null);
  assert.equal(withSpreadFavourite({ ...game, marketSpread: null }).oddsPick, null);
  assert.equal(withSpreadFavourite({ ...game, actualWinner: null }).oddsCorrect, null, "not graded yet");
});
