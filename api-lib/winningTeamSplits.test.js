import assert from "node:assert/strict";
import { test } from "node:test";
import { buildWinningTeamSplits } from "./winningTeamSplits.js";
import { handleWinningSplits } from "../api/nfl/game-stats.js";
import { recordText, winningTeamLine, winningTeamSummary } from "../src/services/winningTeamNotes.js";

const game = (week, away, home, awayScore, homeScore, extra = {}) => ({ week, status: "Final", postseason: false,
  visitor_team: { abbreviation: away }, home_team: { abbreviation: home },
  visitor_team_score: awayScore, home_team_score: homeScore, ...extra });

// Before week 4: KC 2-0, BUF 2-1, JAX 1-2, MIA 0-1-1, TEN 0-1-1, LAR 1-0, WSH 0-1.
const season = [
  game(1, "JAX", "KC", 10, 27),
  game(1, "BUF", "TEN", 30, 20),
  game(2, "KC", "BUF", 24, 21),
  game(2, "JAX", "MIA", 20, 13),
  game(3, "BUF", "JAX", 31, 17),
  game(3, "MIA", "TEN", 17, 17),
  game(4, "KC", "JAX", 3, 40),
  game(2, "WAS", "LA", 14, 21, { status: "Final" }),
  game(3, "NE", "NYJ", null, null, { status: "Scheduled" }),
  game(1, "KC", "BUF", 50, 0, { postseason: true }),
];

test("splits results by whether the opponent is .500 or better before this week", () => {
  const out = buildWinningTeamSplits(season, { week: 4, teams: ["JAX", "KC", "LAR"] });
  const jax = out.teams.JAX;
  assert.equal(jax.gamesPlayed, 3);
  assert.deepEqual([jax.vsWinning.wins, jax.vsWinning.losses, jax.vsWinning.games], [0, 2, 2], "lost to KC (2-0) and BUF (2-1)");
  assert.deepEqual([jax.vsLosing.wins, jax.vsLosing.games], [1, 1], "beat MIA (0-1-1 → .250)");
  assert.equal(jax.vsWinning.averageMargin, -15.5);
  assert.equal(jax.vsWinning.pointsForPerGame, 13.5);
  assert.deepEqual([out.teams.KC.vsWinning.wins, out.teams.KC.vsLosing.wins], [1, 1], "BUF (2-1) counts as winning, JAX (1-2) does not");
  assert.equal(out.teams.LAR.vsLosing.wins, 1, "old team codes are normalised");
  assert.equal(out.gamesUsed, 7, "week 4, unfinished and postseason games are left out");
});

test("a tie counts as half a win for the opponent's record", () => {
  const out = buildWinningTeamSplits([game(1, "A", "B", 10, 10), game(2, "C", "A", 3, 7)], { week: 3, teams: ["C"] });
  assert.equal(out.teams.C.vsWinning.losses, 1, "A is 1-0-1, so .750");
  assert.equal(recordText({ games: 3, wins: 1, losses: 1, ties: 1 }), "1–1–1");
});

test("the lines and summary read plainly and stay quiet when there is little to say", () => {
  const split = buildWinningTeamSplits(season, { week: 4, teams: ["JAX"] }).teams.JAX;
  assert.equal(winningTeamLine(split, "Jaguars"),
    "Against .500 or better teams: 0–2, losing by 15.5 a game (13.5 scored, 29 allowed). Against the rest: 1–0, winning by 7.0 a game (20 scored, 13 allowed).");
  const none = { gamesPlayed: 2, vsWinning: { games: 0 }, vsLosing: { games: 2, wins: 2, losses: 0, ties: 0, averageMargin: 3, pointsForPerGame: 20, pointsAgainstPerGame: 17 } };
  assert.match(winningTeamLine(none, "Titans"), /^Titans haven't played a team with a \.500 or better record yet/);
  const strong = (wins, losses) => ({ vsWinning: { games: wins + losses, wins, losses, ties: 0 } });
  assert.equal(winningTeamSummary(strong(4, 1), strong(1, 3), { away: "Bills", home: "Jets" }),
    "The Bills have held up better against good teams (4–1 in 5 games) than the Jets (1–3 in 4 games).");
  assert.equal(winningTeamSummary(strong(1, 1), strong(0, 2), { away: "A", home: "B" }), null, "too few games");
  assert.equal(winningTeamSummary(strong(3, 2), strong(3, 3), { away: "A", home: "B" }), null, "no real difference");
});

test("the endpoint checks its inputs, uses the season results and reports a provider failure", async () => {
  const res = () => ({ statusCode: 200, body: null, setHeader() {}, status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; } });
  process.env.BALLDONTLIE_API_KEY = "test-key";
  try {
    const bad = res();
    await handleWinningSplits({ method: "GET", query: { away: "JAX", week: "4" } }, bad);
    assert.equal(bad.statusCode, 400);
    const ok = res();
    await handleWinningSplits({ method: "GET", query: { away: "jax", home: "KC", week: "4", season: "2026" } }, ok,
      { loadGames: async () => season });
    assert.equal(ok.body.teams.JAX.vsWinning.losses, 2);
    assert.ok(ok.body.teams.KC);
    const failed = res();
    await handleWinningSplits({ method: "GET", query: { away: "JAX", home: "KC", week: "4" } }, failed,
      { loadGames: async () => { throw new Error("rate limited"); } });
    assert.equal(failed.statusCode, 502);
  } finally {
    delete process.env.BALLDONTLIE_API_KEY;
  }
});
