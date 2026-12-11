import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { withoutOldLiveScores } from "../api/nfl/schedule.js";

const game = (away, home, extra) => ({ week: 14, visitor_team: { abbreviation: away }, home_team: { abbreviation: home }, ...extra });

test("the server runs beside the database (Sydney)", () => {
  assert.deepEqual(JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")).regions, ["syd1"]);
});

test("a kept schedule never holds back the score of a game being played", () => {
  const kept = [
    game("MIN", "NE", { status: "1st Quarter", visitor_team_score: 3, home_team_score: 0 }),
    game("ATL", "CLE", { status: "Final", visitor_team_score: 20, home_team_score: 17 }),
    game("LA", "SF", { status: "Scheduled" }),
  ];
  const current = [
    game("MIN", "NE", { status_state: "in", visitor_team_score: 14, home_team_score: 10 }),
    game("ATL", "CLE", { status_state: "in", visitor_team_score: 20, home_team_score: 17 }),
    game("LAR", "SF", { status_state: "pre" }),
  ];
  const [live, final, later] = withoutOldLiveScores(kept, current);
  assert.equal(live.visitor_team_score, null);
  assert.equal(live.home_team_score, null);
  assert.equal(final, kept[1], "a final result is kept as it is");
  assert.equal(later, kept[2]);
});
