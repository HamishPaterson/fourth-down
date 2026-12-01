import assert from "node:assert/strict";
import { test } from "node:test";
import { compareMyPicks, pickKey, saveMyPick } from "../src/services/userPicks.js";

const row = (week, away, home, winner, model, bookies) => ({ season: 2026, week, awayCode: away, homeCode: home,
  kickoff: "2026-11-23T18:00:00Z", actualWinner: winner, fourthDownPick: model, oddsPick: bookies });

test("your picks are compared with Fourth Down and the bookies on the same finished games only", () => {
  const rows = [row(12, "SEA", "SF", "SF", "SF", "SF"), row(12, "KC", "LV", "LV", "KC", "KC"), row(12, "NE", "NYJ", "NE", "NYJ", "NE"),
    row(12, "DAL", "PHI", null, "PHI", "PHI")];
  const picks = new Map([[pickKey(2026, 12, "SEA", "SF"), "SEA"], [pickKey(2026, 12, "KC", "LV"), "LV"], [pickKey(2026, 12, "DAL", "PHI"), "DAL"]]);
  const result = compareMyPicks(rows, picks);
  assert.deepEqual([result.you.correct, result.you.total], [1, 2]);
  assert.deepEqual([result.model.correct, result.model.total], [1, 2]);
  assert.deepEqual([result.bookies.correct, result.bookies.total], [1, 2]);
  assert.equal(result.games.length, 2, "an unpicked game and an unfinished game are left out");
});

test("a pick can't be saved after kickoff, or for a team not in the game", async () => {
  const calls = [];
  const client = { from: () => ({ upsert: async (value) => { calls.push(value); return { error: null }; } }) };
  const game = { season: 2026, week: 13, awayCode: "sea", homeCode: "SF", kickoff: "2026-12-05T01:15:00Z" };
  await assert.rejects(saveMyPick({ ...game, pick: "SEA" }, client, new Date("2026-12-05T01:15:00Z")), /lock at kickoff/);
  await assert.rejects(saveMyPick({ ...game, pick: "DAL" }, client, new Date("2026-12-01T00:00:00Z")), /one of the two teams/);
  await saveMyPick({ ...game, pick: "sea" }, client, new Date("2026-12-01T00:00:00Z"));
  assert.deepEqual(calls[0], { season: 2026, week: 13, away_code: "SEA", home_code: "SF", pick: "SEA", kickoff: game.kickoff });
});
