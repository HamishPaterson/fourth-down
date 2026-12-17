import test from "node:test";
import assert from "node:assert/strict";
import dataset from "../api/nfl/nflverse-team-metrics.js";
import playerMetrics from "../data/nflverse-player-metrics.js";
import { handler as playByPlay } from "../api/nfl/play-by-play.js";
import { playerMetricsResponse } from "./playerMetrics.js";
import { buildPersonnelView } from "./personnelView.js";
import { getFullGamePrediction, clearFullGamePredictionCache } from "../src/services/gamePredictionService.js";

// On 17 Dec 2026 every team-news refresh refused all 15 games: they read injuries up to their own
// kickoff, while the weekly stats are stamped with the week's first kickoff. This uses the real
// stats for the newest week, so the two stamps are compared as they are in production.
const week = Math.max(...Object.keys(dataset.metricsByWeek).map(Number));
const [away, home] = ["SEA", "PHI"];
const weekly = dataset.metricsByWeek[week][away].expectedLineup.cutoff;
const ownKickoff = new Date(Date.parse(weekly) + 3 * 86400000).toISOString();

async function call(handler, query) {
  let body;
  const res = { setHeader() {}, status() { return this; }, json(value) { body = value; return this; } };
  await handler({ method: "GET", query }, res);
  return body;
}

async function predict(cutoff) {
  const stats = await call(playByPlay, { away, home, season: 2026, week });
  const observedAt = dataset.metricsByWeek[week][away].expectedLineup.snapshotAt;
  const side = (team, key) => ({ personnelView: buildPersonnelView({ team, lineup: stats[key].expectedLineup,
    cutoff, season: 2026, week, observedAt }) });
  clearFullGamePredictionCache();
  return getFullGamePrediction({ away, home, week, sourceDate: ownKickoff, weather: { dome: true } }, null, {
    season: 2026, forceRefresh: true,
    loadInputs: () => ({
      personnel: Promise.resolve({ cutoff, generatedAt: observedAt, away: side(away, "away"), home: side(home, "home") }),
      playByPlay: Promise.resolve(stats),
      playerMetrics: Promise.resolve(playerMetricsResponse(playerMetrics, { away, home, season: 2026, week })),
    }),
  });
}

test("a team-news refresh of a later game uses the same weekly stats as the normal run", async () => {
  const normal = await predict(weekly), late = await predict(ownKickoff);
  assert.equal(late.dataQuality.personnelTiming.cutoff, ownKickoff, "injuries are read up to the game's own kickoff");
  assert.equal(late.dataQuality.personnelTiming.statsCutoff, weekly);
  assert.equal(normal.playerProjections.available, true);
  assert.equal(late.playerProjections.available, true, late.playerProjections.reasons.join("; "));
  for (const key of ["continuousMargin", "homeWinProbability", "total"]) assert.equal(late.prediction[key], normal.prediction[key], key);
  assert.deepEqual(late.playerProjections.home.players.map((p) => p.name), normal.playerProjections.home.players.map((p) => p.name));
});

test("stats stamped after the team-news cutoff are still refused", async () => {
  const early = await predict(new Date(Date.parse(weekly) - 3600000).toISOString());
  assert.equal(early.playerProjections.available, false);
});
