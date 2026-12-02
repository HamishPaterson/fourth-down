import assert from "node:assert/strict";
import { test } from "node:test";
import { compareMyPicks, loadMyPicks, lockMyPicks, pickKey, saveMyPick, weekGames } from "../src/services/userPicks.js";

const row = (week, away, home, winner, model, bookies) => ({ season: 2026, week, awayCode: away, homeCode: home,
  kickoff: "2026-11-23T18:00:00Z", actualWinner: winner, fourthDownPick: model, oddsPick: bookies });

test("your picks are compared with Fourth Down and the bookies on the same finished games only", () => {
  const rows = [row(12, "SEA", "SF", "SF", "SF", "SF"), row(12, "KC", "LV", "LV", "KC", "KC"), row(12, "NE", "NYJ", "NE", "NYJ", "NE"),
    row(12, "DAL", "PHI", null, "PHI", "PHI")];
  const picks = new Map([[pickKey(2026, 12, "SEA", "SF"), "SEA"], [pickKey(2026, 12, "KC", "LV"), "LV"], [pickKey(2026, 12, "DAL", "PHI"), "DAL"]]);
  const result = compareMyPicks(rows, picks);
  // NE at NYJ wasn't picked, so it counts as the bookies' favourite (NE, right).
  assert.deepEqual([result.you.correct, result.you.total], [2, 3]);
  assert.deepEqual([result.model.correct, result.model.total], [1, 3]);
  assert.deepEqual([result.bookies.correct, result.bookies.total], [2, 3]);
  assert.equal(result.games.length, 3, "the unfinished game is left out");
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

test("lock picks now locks only this week's unlocked picks for games that haven't started", async () => {
  const filters = [];
  const query = { update: (value) => { filters.push(["update", value]); return query; },
    eq: (column, value) => { filters.push(["eq", column, value]); return query; },
    is: (column, value) => { filters.push(["is", column, value]); return query; },
    gt: (column, value) => { filters.push(["gt", column, value]); return query; },
    select: async () => ({ data: [{ season: 2026, week: 13, away_code: "SEA", home_code: "SF" }], error: null }) };
  const now = new Date("2026-12-02T00:00:00Z");
  const locked = await lockMyPicks({ season: 2026, week: 13 }, { from: () => query }, now);
  assert.deepEqual([...locked], [pickKey(2026, 13, "SEA", "SF")]);
  assert.deepEqual(filters, [["update", { locked_at: now.toISOString() }], ["eq", "season", 2026], ["eq", "week", 13],
    ["is", "locked_at", null], ["gt", "kickoff", now.toISOString()]]);
});

test("loading picks reports which are locked, and still works before the lock column exists", async () => {
  const rows = [{ season: 2026, week: 13, away_code: "SEA", home_code: "SF", pick: "sea", locked_at: "2026-12-02T00:00:00Z" },
    { season: 2026, week: 13, away_code: "KC", home_code: "LV", pick: "LV", locked_at: null }];
  const client = (responses) => ({ from: () => ({ select: () => ({ eq: async () => responses.shift() }) }) });
  const loaded = await loadMyPicks(2026, client([{ data: rows, error: null }]));
  assert.equal(loaded.picks.get(pickKey(2026, 13, "SEA", "SF")), "SEA");
  assert.deepEqual([...loaded.locked], [pickKey(2026, 13, "SEA", "SF")]);
  const older = await loadMyPicks(2026, client([{ data: null, error: { message: "column fan_picks.locked_at does not exist" } }, { data: rows, error: null }]));
  assert.equal(older.available, true);
  assert.equal(older.picks.size, 2);
  assert.equal(older.locked.size, 0);
});

test("My Picks lists each saved game once, earliest kickoff first, for the chosen week only", () => {
  const snapshots = [
    { season: 2026, week: 13, awayCode: "kc", homeCode: "LV", kickoff: "2026-12-07T21:25:00Z" },
    { season: 2026, week: 13, awayCode: "SEA", homeCode: "SF", kickoff: "2026-12-05T01:15:00Z" },
    { season: 2026, week: 13, awayCode: "SEA", homeCode: "SF", kickoff: "2026-12-05T01:20:00Z" },
    { season: 2026, week: 12, awayCode: "DEN", homeCode: "WAS", kickoff: "2026-11-30T01:20:00Z" },
    { season: 2026, week: 13, awayCode: "NE", homeCode: "NYJ", kickoff: "not a date" },
  ];
  assert.deepEqual(weekGames(snapshots, 13), [
    { season: 2026, week: 13, awayCode: "SEA", homeCode: "SF", kickoff: "2026-12-05T01:15:00Z", favourite: null },
    { season: 2026, week: 13, awayCode: "KC", homeCode: "LV", kickoff: "2026-12-07T21:25:00Z", favourite: null },
  ]);
});

test("a game you skipped in a week you played counts as the bookies' favourite", () => {
  const rows = [row(12, "SEA", "SF", "SF", "SF", "SF"), row(12, "KC", "LV", "LV", "KC", "KC"), row(11, "NE", "NYJ", "NE", "NYJ", "NE")];
  const picks = new Map([[pickKey(2026, 12, "SEA", "SF"), "SF"]]);
  const result = compareMyPicks(rows, picks);
  assert.deepEqual([result.you.correct, result.you.total], [1, 2], "KC favourite counted as a miss; week 11 not played");
  assert.deepEqual(result.games.map((game) => [game.pick, game.favourite]), [["SF", false], ["KC", true]]);
});
