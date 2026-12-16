import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import dataset from "../api/nfl/nflverse-team-metrics.js";
import players from "../data/nflverse-player-metrics.js";
import { playerMetricsResponse } from "./playerMetrics.js";
import { compareTeams } from "../api/nfl/play-by-play.js";
import { predictMatchup } from "../src/services/predictionEngine.js";

let server, Panel;
before(async () => {
  server = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  const module = await server.ssrLoadModule("/src/components/MatchupIntelligencePanel.jsx");
  Panel = module.default;
});
after(async () => { await server?.close(); });
function prediction(week = 6, awayCode = "BUF", homeCode = "KC") {
  const away = dataset.metricsByWeek[week][awayCode], home = dataset.metricsByWeek[week][homeCode];
  return predictMatchup(awayCode, homeCode, { season: 2026, week, weather: { dome: true },
    teamMetrics: { season: 2026, week, away, home },
    playerMetrics: playerMetricsResponse(players, { season: 2026, week, away: awayCode, home: homeCode }),
    modelLayers: compareTeams(away, home, week) });
}
function supportedPrediction(week = 7, awayCode = "BUF", homeCode = "KC") {
  const cutoff = dataset.metricsByWeek[week][awayCode].cutoff;
  const sourceAsOf = new Date(Date.parse(cutoff) - 3600000).toISOString();
  const game = { gameId: `fixture-${awayCode}-${homeCode}`, week: 1, away: awayCode, home: homeCode,
    kickoff: new Date(Date.parse(cutoff) - 3 * 86400000).toISOString(),
    completedAsOf: new Date(Date.parse(cutoff) - 2 * 86400000).toISOString() };
  const side = (team) => ({
    team, predictionWeek: week, cutoff, games: 1, expectedCompletedGames: 1,
    gameProvenance: [game],
    teamTotals: { passAttempts: 30, sacksAllowed: 2, rushingAttempts: 25, targets: 30,
      completions: 20, passingYards: 240 },
    players: {},
  });
  const playerMetrics = {
    available: true, schemaVersion: 2, season: 2026, requestedWeek: week, metricsWeek: week,
    cutoff, sourceAsOf, generatedAt: cutoff, away: side(awayCode), home: side(homeCode),
  };
  const away = dataset.metricsByWeek[week][awayCode], home = dataset.metricsByWeek[week][homeCode];
  return predictMatchup(awayCode, homeCode, { season: 2026, week,
    weather: { dome: true }, teamMetrics: { season: 2026, week, away, home }, playerMetrics,
    modelLayers: compareTeams(away, home, week) });
}
const render = (value) => renderToStaticMarkup(createElement(Panel, { prediction: value }));
const explain = (signal) => {
  const input = supportedPrediction();
  input.matchupIntelligence.signals = [signal];
  return render(input);
};

test("Matchup renders a stats breakdown: both offences, the real numbers, edges and a bottom line", () => {
  const input = supportedPrediction(), before = structuredClone(input), markup = render(input);
  assert.deepEqual(input, before);
  assert.match(markup, /MATCHUP BREAKDOWN/);
  assert.match(markup, /When the Bills have the ball/);
  assert.match(markup, /When the Chiefs have the ball/);
  assert.match(markup, /<table/);
  assert.match(markup, /EPA per dropback/);
  assert.match(markup, /\d+\.\d%/);
  assert.match(markup, /Expected game script/);
  assert.match(markup, /Bottom line/);
  assert.match(markup, /Fourth Down has the (Bills|Chiefs) winning \d+–\d+/);
  assert.doesNotMatch(markup, /NaN|Infinity|undefined|ablation|Removing only|metric-specific|pre-simulation|the opponent|the opposing team/i);
});

test("Matchup breakdown names players to watch when real player metrics are loaded", async () => {
  const input = supportedPrediction(7, "SEA", "DEN");
  const playerMetrics = playerMetricsResponse(players, { season: 2026, week: 12, away: "SEA", home: "DEN" });
  const markup = renderToStaticMarkup(createElement(Panel, { prediction: input, playerMetrics, personnelViews: null }));
  assert.match(markup, /Players to watch/);
  assert.match(markup, /Jaxon Smith-Njigba/);
  assert.match(markup, /yards a game/);
  assert.doesNotMatch(markup, /matchup-breakdown-player-matchup/);
  const { buildDefenceRanks } = await import("./defenceRanks.js");
  const defenceRanks = { available: true, teams: buildDefenceRanks(dataset.metricsByWeek[12], ["SEA", "DEN"]) };
  const withRanks = renderToStaticMarkup(createElement(Panel, { prediction: input, playerMetrics, defenceRanks }));
  assert.match(withRanks, /class="matchup-breakdown-player-matchup"/);
  assert.match(withRanks, /pass defence (ranks|ranked|sits)/);
  assert.doesNotMatch(render(input), /Players to watch/);
  // Older snapshots without roster-matched identities are not used.
  const older = playerMetricsResponse(players, { season: 2026, week: 7, away: "SEA", home: "DEN" });
  assert.doesNotMatch(renderToStaticMarkup(createElement(Panel, { prediction: input, playerMetrics: older })), /Players to watch/);
});

test("context-only weeks omit unsupported matchup explanations", () => {
  const input = prediction(6);
  assert.equal(input.matchupIntelligence.available, false);
  assert.equal(render(input), "");
});

test("old saved predictions are not retrofitted with fresh matchup explanations", () => {
  assert.equal(render({ away: { code: "BUF" }, home: { code: "KC" }, winner: "KC" }), "");
});

test("missing historical mix does not invent a game script", () => {
  const markup = render(prediction(2));
  assert.doesNotMatch(markup, /Expected game script|drives/);
});

test("explanation-unsafe factors are never presented as an edge", () => {
  const input = supportedPrediction();
  input.matchupIntelligence.signals = input.matchupIntelligence.signals.map((signal) => ({
    ...signal, explanationSafe: false, explanation: "UNSUPPORTED ADVANTAGE MUST NOT APPEAR",
  }));
  const markup = render(input);
  assert.doesNotMatch(markup, /UNSUPPORTED ADVANTAGE MUST NOT APPEAR/);
  assert.doesNotMatch(markup, / edge<\/strong>/);
  assert.match(markup, /Neither side has a clear statistical edge/);
  assert.match(markup, /mostly from overall team strength/);
});

test("display threshold hides sub-0.05 effects without mutating model output", () => {
  const input = supportedPrediction();
  input.winner = "KC";
  const template = input.matchupIntelligence.signals.find((s) => s.explanationSafe && s.phase !== "2A");
  input.matchupIntelligence.signals = [
    { ...template, layer: "passMatchup", category: "Immaterial passing", modelMarginContribution: .0499,
      advantagedTeam: "KC", disadvantagedTeam: "BUF", explanationSafe: true },
    { ...template, layer: "rushMatchup", category: "Rushing", modelMarginContribution: .05,
      advantagedTeam: "KC", disadvantagedTeam: "BUF", explanationSafe: true },
    { ...template, layer: "explosiveMatchup", category: "Explosive plays", modelMarginContribution: -.09,
      advantagedTeam: "BUF", disadvantagedTeam: "KC", explanationSafe: true },
  ];
  const before = structuredClone(input);
  const markup = render(input);
  assert.deepEqual(input, before);
  assert.doesNotMatch(markup, /Passing game: \w+ edge/);
  assert.match(markup, /Running game: Chiefs edge/);
  assert.match(markup, /Big plays: Bills edge/);
  assert.ok(markup.indexOf("Big plays: Bills edge") < markup.indexOf("Running game: Chiefs edge"), "larger edge listed first");
});

test("Seattle-Denver shows the pressure matchup and only safe situational edges", () => {
  const input = supportedPrediction(7, "SEA", "DEN"), before = structuredClone(input);
  const markup = render(input);
  assert.deepEqual(input, before);
  assert.match(markup, /Seahawks/);
  assert.match(markup, /Broncos/);
  assert.match(markup, /Pressure \(sacks \+ hits\)/);
  const thirdDown = input.matchupIntelligence.signals.find((signal) => signal.layer === "thirdDownMatchup");
  // Third down is shown only when its effect on the final margin is safe to explain. (Before the
  // simulation used fixed draws per drive, noise made this edge look reversed, so it was hidden.)
  // A safe edge can still be left out when bigger ones fill the list, so: shown means safe.
  assert.ok(!/Third down: \w+ edge/.test(markup) || thirdDown.explanationSafe);
  const redZone = input.matchupIntelligence.signals.find((signal) => signal.layer === "redZoneMatchup");
  assert.ok(!/Red zone: \w+ edge/.test(markup) || redZone.explanationSafe);
  // Edges too small to show as 0.1 points are hidden. At the 2026-12 margin size both of these are.
  const showable = [thirdDown, redZone].some((signal) => signal.explanationSafe && Math.abs(signal.modelMarginContribution) >= 0.05);
  assert.ok(showable || !/(Third down|Red zone): \w+ edge/.test(markup), "no edge is shown below the display size");
  assert.doesNotMatch(markup, /ablation|metric-specific|NaN|undefined|the opponent|the opposing team/i);
});
