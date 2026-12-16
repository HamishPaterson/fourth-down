import test from "node:test";
import assert from "node:assert/strict";
import { buildNewsUpdate, displayNewsUpdate, weatherMoved, weatherSummary } from "./predictionNewsUpdates.js";
import { inLateNewsWindow, runLateNewsRefresh, LATE_NEWS_REFRESH_BODY } from "./lateNewsRefresh.js";
import vercel from "../vercel.json" with { type: "json" };

const view = (team, players) => ({ team, players });
const qb = (status) => ({ canonicalId: "00-1", name: "Brock Purdy", position: "QB", rank: 1, status });
const saved = {
  season: 2026, week: 14, awayCode: "DAL", homeCode: "SF", kickoff: "2026-12-14T01:20:00Z",
  generatedAt: "2026-12-10T21:30:00Z", fourthDownPick: "SF",
  fourthDownAwayWinProbability: 0.4, fourthDownHomeWinProbability: 0.6,
  personnelViews: { away: view("DAL", []), home: view("SF", [qb("Active")]) },
  dataQuality: { weather: { dome: false, weatherAvailable: true, windSpeed: 8, precipitationProbability: 10, temperature: 12 } },
};
const rerun = {
  ...saved, generatedAt: "2026-12-12T02:10:00Z", fourthDownPick: "DAL",
  fourthDownAwayWinProbability: 0.53, fourthDownHomeWinProbability: 0.47, fourthDownAwayScore: 23, fourthDownHomeScore: 20,
  personnelViews: { away: view("DAL", []), home: view("SF", [qb("Out")]) },
  dataQuality: { weather: { dome: false, weatherAvailable: true, windSpeed: 31, precipitationProbability: 70, temperature: 9 } },
};
const NOW = new Date("2026-12-12T02:10:00Z");

test("a late update records the key changes and what the model now says, keyed to its saved pick", async () => {
  const row = await buildNewsUpdate(saved, rerun, NOW);
  assert.equal(row.base_generated_at, saved.generatedAt);
  assert.equal(row.generated_at, NOW.toISOString());
  assert.deepEqual([row.away_code, row.home_code, row.season, row.week], ["DAL", "SF", 2026, 14]);
  assert.equal(row.payload.savedPick, "SF");
  assert.equal(row.payload.pick, "DAL");
  assert.equal(row.payload.changes.length, 1);
  assert.equal(row.payload.changes[0].kind, "out");
  assert.equal(row.payload.changes[0].position, "QB");
});

test("the pages are given the update only when it says something, and only for the pick it was made against", async () => {
  const row = await buildNewsUpdate(saved, rerun, NOW);
  const shown = displayNewsUpdate(row, saved);
  assert.equal(shown.pickChanged, true);
  assert.equal(shown.weatherChanged, true);
  assert.equal(shown.checkedAt, NOW.toISOString());
  assert.equal(displayNewsUpdate(row, { ...saved, generatedAt: "2026-12-11T00:00:00Z" }), null, "a different saved pick");
  const quiet = await buildNewsUpdate(saved, { ...saved, generatedAt: NOW.toISOString() }, NOW);
  assert.equal(displayNewsUpdate(quiet, saved), null, "nothing changed");
});

test("only a real forecast change is worth mentioning", () => {
  const base = weatherSummary(saved);
  assert.equal(weatherMoved(base, { ...base, windSpeed: 12 }), false);
  assert.equal(weatherMoved(base, { ...base, windSpeed: 25 }), true);
  assert.equal(weatherMoved(base, { ...base, precipitation: 55 }), true);
  assert.equal(weatherMoved(base, { ...base, dome: true, windSpeed: 50 }), false);
});

test("tentative picks update every day except lock morning (owner, 2026-12-09)", () => {
  const at = (iso) => inLateNewsWindow(new Date(iso));
  assert.equal(at("2026-12-08T15:20:00Z"), true, "Tuesday night US, before any injury report");
  assert.equal(at("2026-12-10T02:20:00Z"), true, "Thursday noon Brisbane, after the Wednesday report");
  assert.equal(at("2026-12-12T02:20:00Z"), true, "Saturday, after the Friday report");
  assert.equal(at("2026-12-12T23:20:00Z"), true, "Sunday 9:20 am Brisbane, before the Sunday games lock");
  assert.equal(at("2026-12-13T23:20:00Z"), true, "Monday 9:20 am Brisbane, before Monday night's game locks");
  assert.equal(at("2026-12-09T23:20:00Z"), false, "Thursday 9:20 am Brisbane is lock morning");
  assert.equal(at("2026-12-09T19:59:00Z"), true);
  assert.equal(at("2026-12-09T22:00:00Z"), false, "lock morning is left alone");
  assert.equal(at("2026-12-10T00:59:00Z"), false);
  assert.equal(at("2026-12-10T01:00:00Z"), true);
});

test("the run asks the refresh for late team news only, and does nothing outside the window", async () => {
  const bodies = [];
  const refresh = async (req, res) => { bodies.push(req.body); res.status(200).json({ processed: 2, complete: true, week: 14 }); };
  const result = await runLateNewsRefresh({ refresh, secret: "s", now: new Date("2026-12-12T02:20:00Z") });
  assert.equal(result.status, "complete");
  assert.deepEqual(bodies, [{ ...LATE_NEWS_REFRESH_BODY }]);
  assert.equal(bodies[0].prepareWeeklyLock, undefined);
  const skipped = await runLateNewsRefresh({ refresh: () => assert.fail("not called"), secret: "s", now: new Date("2026-12-09T22:00:00Z") });
  assert.equal(skipped.status, "skipped");
});

test("Vercel runs the late team news in three hours a day, the last just before 10 am Brisbane, away from lock morning", () => {
  const runs = vercel.crons.filter((cron) => cron.path === "/api/nfl/game-stats?action=late-news-refresh");
  assert.equal(runs.length, 9);
  assert.deepEqual([...new Set(runs.map((cron) => Number(cron.schedule.split(" ")[1])))], [2, 15, 23]);
});
