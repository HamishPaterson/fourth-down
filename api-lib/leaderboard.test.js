import assert from "node:assert/strict";
import { test } from "node:test";
import { checkNickname, loadLeaderboard, percentRight } from "../src/services/leaderboard.js";

test("nicknames follow the database rule", () => {
  assert.deepEqual(checkNickname("  Hamo   P "), { ok: true, name: "Hamo P" });
  assert.equal(checkNickname("B").ok, false);
  assert.equal(checkNickname("x".repeat(21)).ok, false);
  assert.equal(checkNickname("<script>").ok, false);
  assert.equal(checkNickname("-dash first").ok, false);
  assert.equal(checkNickname("O'Brien_2.0-x").ok, true);
});

test("the leaderboard splits players from the Fourth Down and bookies benchmarks", async () => {
  let args;
  const client = { rpc: async (name, params) => { args = [name, params]; return { error: null, data: [
    { kind: "player", nickname: "Hamo", is_me: true, correct: 9, picked: 13, rank: 1 },
    { kind: "fourth-down", nickname: "Fourth Down", is_me: false, correct: 8, picked: 13, rank: null },
    { kind: "bookies", nickname: "Bookies' favourite", is_me: false, correct: 10, picked: 13, rank: null }] }; } };
  const result = await loadLeaderboard({ season: 2026, week: "all" }, client);
  assert.deepEqual(args, ["fourth_down_leaderboard", { p_season: 2026, p_week: null }]);
  assert.equal(result.players.length, 1);
  assert.deepEqual(result.benchmarks.map((row) => row.kind), ["fourth-down", "bookies"]);
  assert.equal(percentRight(result.players[0]), 69);
  await loadLeaderboard({ season: 2026, week: "12" }, client);
  assert.deepEqual(args[1], { p_season: 2026, p_week: 12 });
  const missing = await loadLeaderboard({ season: 2026 }, { rpc: async () => ({ error: { code: "PGRST202", message: "Could not find the function" } }) });
  assert.equal(missing.available, false);
});
