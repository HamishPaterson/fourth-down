import test from "node:test";
import assert from "node:assert/strict";
import data from "../../data/team-strength-2026.js";
import seed from "../../data/team-strength-seed-2026.js";
import { teamStrengthMargin } from "./teamStrength.js";
import { predictMatchup } from "./predictionEngine.js";
import { addPlay, buildWeek, measuredGames, rateTeams, validateTeamStrength } from "../../scripts/team-strength.mjs";
import { splitCsvLine } from "../../scripts/team-strength-csv.mjs";

const fixture = { season: 2026, predictionWeek: 13, newQuarterback: -0.06,
  weights: { points: 0.7, epa: 0.3, success: 0.3, quarterbackChange: 0.8, quarterback: 0.5, home: 1.8 },
  teams: { NYJ: { points: -3, epa: -3, success: -1, quarterbackMix: 0 }, MIA: { points: 4, epa: 3, success: 1, quarterbackMix: 0.05 } },
  quarterbacks: { star: 0.2, usual: 0.05, jet: 0 } };
const margin = (options = {}) => teamStrengthMargin({ away: "NYJ", home: "MIA", season: 2026, week: 13, data: fixture, ...options });

test("the stored file is complete and its weights were never fitted on this season", () => {
  assert.deepEqual(validateTeamStrength(data, { season: 2026, week: data.predictionWeek }), []);
  assert.deepEqual(data.weights, seed.weights);
  assert.equal(seed.fittedOn, "2017-2025");
});

test("a better starter helps his team, an unknown one is priced as new, no starter changes nothing", () => {
  const usual = margin({ starters: { away: { gsisId: "jet" }, home: { canonicalId: "usual" } } });
  const star = margin({ starters: { away: { gsisId: "jet" }, home: { canonicalId: "star" } } });
  const rookie = margin({ starters: { away: { gsisId: "jet" }, home: { canonicalId: "someone" } } });
  assert.ok(star.margin > usual.margin && usual.margin > rookie.margin);
  assert.equal(margin().margin, usual.margin);
  assert.ok(Math.abs(margin().margin - margin({ neutralSite: true }).margin - 1.8) < 1e-9);
});

test("the wrong week or an unknown team falls back to the previous model", () => {
  assert.equal(margin({ week: 12 }), null);
  assert.equal(margin({ season: 2025 }), null);
  assert.equal(margin({ home: "XXX" }), null);
  assert.equal(margin({ data: null }), null);
});

test("the second opinion never moves the pick, the score or the win chance", () => {
  const modelLayers = { scoringBaseline: { active: true, available: true, awayExpected: 20, homeExpected: 25, gamesUsed: { away: 12, home: 12 }, confidence: 0.8 } };
  const predict = (away, teamStrength) => predictMatchup(away, "MIA", { season: 2026, week: 13, weather: { dome: true }, modelLayers, teamStrength });
  // Predictions use the week's live team data, so take a visitor Miami clearly beats on it. A fixed
  // opponent became a toss-up in Week 17 and would have stopped the weekly job.
  const away = ["NYJ", "TEN", "ARI", "LV", "CLE", "NYG", "CAR", "NO", "ATL", "WSH", "IND", "PIT", "BUF"].find((team) => {
    const alone = predict(team);
    return alone.confidence !== "Low" && alone.homeWinProbability > alone.awayWinProbability;
  });
  assert.ok(away, "no visitor is a clear underdog in Miami");
  const run = (teamStrength) => predict(away, teamStrength);
  const alone = run(undefined), against = run({ margin: -12 }), withIt = run({ margin: 12 });
  const rest = ({ confidence, teamStrength, ...prediction }) => prediction;
  assert.deepEqual(rest(against), rest(alone));
  assert.deepEqual(rest(withIt), rest(alone));
  assert.equal(against.confidence, "Low");
  assert.equal(withIt.confidence, alone.confidence);
  assert.notEqual(withIt.confidence, "Low");
  assert.equal(against.teamStrength.margin, -12);
});

test("only earlier weeks count, and beating a strong team counts for more", () => {
  const game = (week, home, away, points) => ({ week, home, away, neutral: true, sides: {}, values: { points, epa: 0, success: 0 } });
  const games = [game(1, "A", "B", 14), game(1, "C", "D", 0), game(2, "E", "A", 7), game(2, "F", "C", 7)];
  const rated = rateTeams(games, "points", 3);
  assert.ok(rated.E > rated.F);
  const empty = { priors: { points: {}, epa: {}, success: {} }, quarterbacks: {}, weights: {} };
  const early = buildWeek({ games, season: 2026, week: 2, seed: empty });
  assert.equal(early.latestCompletedWeek, 1);
  assert.equal(early.teams.E, undefined);
});

test("plays are read from the NFLverse file, and kicks and preseason are left out", () => {
  assert.deepEqual(splitCsvLine('a,"b, ""c""",,d'), ["a", 'b, "c"', "", "d"]);
  const games = {}, play = { game_id: "g", season_type: "REG", week: "1", home_team: "LA", away_team: "WAS", home_score: "20", away_score: "10", location: "Home" };
  addPlay(games, { ...play, posteam: "LA", epa: "9", qb_dropback: "1", passer_id: "q" });
  addPlay(games, { ...play, posteam: "LA", epa: "-1", qb_dropback: "0", rush: "1" });
  addPlay(games, { ...play, posteam: "WAS", epa: "0.5", qb_dropback: "1", passer_id: "r" });
  addPlay(games, { ...play, posteam: "WAS", epa: "0", qb_dropback: "0", rush_attempt: "1" });
  addPlay(games, { ...play, posteam: "WAS", epa: "2", qb_dropback: "0", rush: "0" });
  addPlay(games, { ...play, game_id: "p", season_type: "PRE", posteam: "LA", epa: "1", qb_dropback: "1" });
  assert.deepEqual(Object.keys(games), ["g"]);
  assert.deepEqual(games.g.sides.LAR, { passes: 1, passEpa: 3, runs: 1, runEpa: -1, successes: 1, quarterbacks: { q: [1, 3] } });
  assert.equal(measuredGames(games)[0].values.points, 10);
});

test("the weekly rating counts playoff games, so the Divisional round is rated through the Wild Card", () => {
  const play = { game_id: "wc", season_type: "POST", week: "19", home_team: "KC", away_team: "BUF", home_score: "27", away_score: "24", location: "Home" };
  const plays = [{ ...play, posteam: "KC", epa: "0.4", qb_dropback: "1", passer_id: "m" }, { ...play, posteam: "BUF", epa: "0.1", qb_dropback: "1", passer_id: "j" },
    { ...play, posteam: "KC", epa: "0.2", qb_dropback: "0", rush: "1" }, { ...play, posteam: "BUF", epa: "-0.3", qb_dropback: "0", rush: "1" }];
  const fitting = {}, weekly = {};
  for (const row of plays) { addPlay(fitting, row); addPlay(weekly, row, { playoffs: true }); }
  assert.deepEqual(Object.keys(fitting), []);
  assert.deepEqual(Object.keys(weekly), ["wc"]);
  const empty = { priors: { points: {}, epa: {}, success: {} }, quarterbacks: {}, weights: {} };
  assert.equal(buildWeek({ games: measuredGames(weekly), season: 2026, week: 20, seed: empty }).latestCompletedWeek, 19);
});
