import assert from "node:assert/strict";
import { test } from "node:test";
import { missingCompletedTeams } from "../scripts/update-player-game-logs.mjs";

test("game logs are refused while a finished game of the completed week is missing (late Monday night)", () => {
  const logs = { players: { a: [[11, "SEA", "SF"], [12, "SEA", "SF"]], b: [[12, "SF", "SEA"]], c: [[12, "LAR", "WSH"]], e: [[12, "WSH", "LAR"]], d: [[11, "TB", "DET"]] } };
  const games = [{ week: 12, away: "SEA", home: "SF" }, { week: 12, away: "LA", home: "WAS" }, { week: 12, away: "CAR", home: "TB" },
    { week: 11, away: "TB", home: "DET" }];
  assert.deepEqual(missingCompletedTeams(logs, games, 12), ["CAR", "TB"]);
  assert.deepEqual(missingCompletedTeams(logs, games.slice(0, 2), 12), []);
});
