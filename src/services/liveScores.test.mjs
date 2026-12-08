import { test } from "node:test";
import assert from "node:assert/strict";
import { isLiveGame, liveGameDetail, liveScoreMap, liveScoreText, needsLiveScores, liveKey } from "./liveScores.js";

const game = (overrides) => ({
  date: "2026-12-08T01:15:00.000Z", week: 13,
  visitor_team: { abbreviation: "DAL" }, home_team: { abbreviation: "SEA" },
  visitor_team_score: 10, home_team_score: 21, completed: false,
  status: "In Progress", status_state: "in", ...overrides,
});

test("live games are told apart from scheduled and final ones", () => {
  assert.equal(isLiveGame(game()), true);
  assert.equal(isLiveGame(game({ status: "Halftime", status_state: "in_progress" })), true);
  assert.equal(isLiveGame(game({ status: "Scheduled", status_state: "pre" })), false);
  assert.equal(isLiveGame(game({ status: "Final", status_state: "post", completed: true })), false);
});

test("game clock text", () => {
  assert.equal(liveGameDetail(game({ status_detail: "8:34 - 2nd" })), "Q2 8:34");
  assert.equal(liveGameDetail(game({ status_detail: "0:41 - 4th" })), "Q4 0:41");
  assert.equal(liveGameDetail(game({ status_detail: "2:10 - OT" })), "OT 2:10");
  assert.equal(liveGameDetail(game({ status_detail: "Halftime" })), "Halftime");
  assert.equal(liveGameDetail(game({ status: "Halftime" })), "Halftime");
  assert.equal(liveGameDetail(game({ status_detail: "End of 3rd Quarter" })), "End of Q3");
  // No clock from the feed: fall back to the latest quarter in the line score.
  assert.equal(liveGameDetail(game({ home_team_q1: 7, home_team_q2: 14, home_team_q3: null })), "Q2");
  assert.equal(liveGameDetail(game({})), "Live");
});

test("score map keyed by teams, with live and just-finished games", () => {
  const map = liveScoreMap([
    game({ status_detail: "8:34 - 2nd" }),
    game({ visitor_team: { abbreviation: "WSH" }, home_team: { abbreviation: "PHI" }, status: "Final", completed: true, visitor_team_score: 17, home_team_score: 24 }),
    game({ visitor_team: { abbreviation: "KC" }, home_team: { abbreviation: "DEN" }, status: "Scheduled", status_state: "pre", visitor_team_score: 0, home_team_score: 0 }),
    game({ visitor_team: { abbreviation: "MIN" }, home_team: { abbreviation: "NE" }, visitor_team_score: null }),
  ]);
  assert.deepEqual([...map.keys()], ["DAL:SEA", liveKey("WSH", "PHI")]);
  assert.deepEqual(map.get("DAL:SEA"), { awayScore: 10, homeScore: 21, live: true, detail: "Q2 8:34" });
  assert.equal(map.get(liveKey("WAS", "PHI")).detail, "Final");
  assert.equal(liveScoreMap(null).size, 0);
});

test("row text", () => {
  assert.equal(liveScoreText({ awayScore: 10, homeScore: 21, detail: "Q2 8:34" }, "DAL", "SEA"), "DAL 10–21 SEA · Q2 8:34");
});

test("polling only while a game on the page is under way", () => {
  const now = Date.parse("2026-12-08T02:00:00Z");
  const row = (kickoff, extra = {}) => ({ kickoff, ...extra });
  assert.equal(needsLiveScores([row("2026-12-08T01:15:00Z")], now), true);
  assert.equal(needsLiveScores([row("2026-12-08T03:00:00Z")], now), false); // not started
  assert.equal(needsLiveScores([row("2026-12-08T01:15:00Z", { actualWinner: "SEA" })], now), false); // final
  assert.equal(needsLiveScores([row("2026-12-07T18:00:00Z")], now), false); // too old to be live
  assert.equal(needsLiveScores(undefined, now), false);
});
