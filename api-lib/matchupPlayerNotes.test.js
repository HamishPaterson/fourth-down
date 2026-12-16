import test from "node:test";
import assert from "node:assert/strict";
import players from "../data/nflverse-player-metrics.js";
import { playerMetricsResponse } from "./playerMetrics.js";
import { buildMatchupPlayerNotes } from "../src/services/matchupPlayerNotes.js";

const metrics = (away, home, week = 12) => playerMetricsResponse(players, { season: 2026, week, away, home });
const prediction = (away, home) => ({ away: { code: away }, home: { code: home } });
const idFor = (payload, side, name) => Object.values(payload[side].players).find((p) => p.playerName === name).gsisId;

test("players to watch quote real per-game numbers for each team's QB, receivers and lead back", () => {
  const playerMetrics = metrics("SEA", "DEN"), before = structuredClone(playerMetrics);
  const teams = buildMatchupPlayerNotes({ prediction: prediction("SEA", "DEN"), playerMetrics });
  assert.deepEqual(playerMetrics, before);
  assert.deepEqual(teams.map((team) => team.code), ["SEA", "DEN"]);
  const seattle = teams[0];
  assert.deepEqual(seattle.notes.map((note) => note.role).slice(0, 2), ["QB", "WR"]);
  const jsn = seattle.notes.find((note) => note.name === "Jaxon Smith-Njigba");
  assert.match(jsn.text, /7\.6 catches for 118 yards a game on 10\.3 targets/);
  assert.match(jsn.text, /38% of the Seahawks’ targets/);
  assert.ok(seattle.notes.some((note) => note.role === "RB"));
  for (const team of teams) for (const note of team.notes) {
    assert.doesNotMatch(note.text, /NaN|undefined|Infinity|null/);
  }
});

test("players ruled out in the saved team news are left out and named, questionable players are tagged", () => {
  const playerMetrics = metrics("JAX", "TEN");
  const washington = idFor(playerMetrics, "away", "Parker Washington");
  const lawrence = idFor(playerMetrics, "away", "Trevor Lawrence");
  const personnelViews = { away: { players: [
    { gsisId: washington, status: "Out", projectedAvailable: false },
    { gsisId: lawrence, status: "Questionable", projectedAvailable: true },
  ] }, home: { players: [] } };
  const [jaguars] = buildMatchupPlayerNotes({ prediction: prediction("JAX", "TEN"), playerMetrics, personnelViews });
  assert.ok(!jaguars.notes.some((note) => note.name === "Parker Washington"));
  assert.deepEqual(jaguars.unavailable, [{ name: "Parker Washington", status: "Out" }]);
  assert.equal(jaguars.notes.find((note) => note.role === "QB").status, "Questionable");
  assert.equal(jaguars.notes.filter((note) => note.role === "WR" || note.role === "TE").length, 2);
});

test("no player notes without real metrics for these exact teams", () => {
  assert.equal(buildMatchupPlayerNotes({ prediction: prediction("SEA", "DEN"), playerMetrics: null }), null);
  assert.equal(buildMatchupPlayerNotes({ prediction: prediction("SEA", "DEN"), playerMetrics: { available: false } }), null);
  assert.equal(buildMatchupPlayerNotes({ prediction: prediction("KC", "BUF"), playerMetrics: metrics("SEA", "DEN") }), null);
});

test("defence ranks come from all 32 teams' point-in-time metrics, 1 = best", async () => {
  const { default: dataset } = await import("../api/nfl/nflverse-team-metrics.js");
  const { buildDefenceRanks } = await import("./defenceRanks.js");
  const week = dataset.metricsByWeek[12], before = structuredClone(week.TEN);
  const ranks = buildDefenceRanks(week, ["TEN", "SEA", "XXX"]);
  assert.deepEqual(week.TEN, before);
  assert.equal(ranks.XXX, null);
  assert.equal(ranks.TEN.ranks.passEpaAllowed.of, 32);
  assert.equal(ranks.TEN.ranks.passEpaAllowed.value, week.TEN.passingEpaAllowedPerPlay);
  const worse = Object.values(week).filter((t) => t.passingEpaAllowedPerPlay > week.TEN.passingEpaAllowedPerPlay).length;
  assert.equal(ranks.TEN.ranks.passEpaAllowed.rank, 32 - worse);
  const morePressure = Object.values(week).filter((t) => t.pressureGeneratedRate > week.SEA.pressureGeneratedRate).length;
  assert.equal(ranks.SEA.ranks.pressureRate.rank, morePressure + 1);
});

test("the defence-ranks view answers from the same week's data without building model layers", async () => {
  const { handler } = await import("../api/nfl/play-by-play.js");
  let status, body;
  const res = { setHeader() {}, status(code) { status = code; return this; }, json(value) { body = value; return this; } };
  await handler({ method: "GET", query: { view: "defence-ranks", season: "2026", week: "12", away: "JAX", home: "TEN" } }, res);
  assert.equal(status, 200);
  assert.equal(body.available, true);
  assert.deepEqual(Object.keys(body.teams), ["JAX", "TEN"]);
  assert.equal(body.modelLayers, undefined);
});

test("each player note ties the numbers to the defence they face this week", async () => {
  const { default: dataset } = await import("../api/nfl/nflverse-team-metrics.js");
  const { buildDefenceRanks } = await import("./defenceRanks.js");
  const defenceRanks = { available: true, teams: buildDefenceRanks(dataset.metricsByWeek[12], ["JAX", "TEN"]) };
  const [jaguars, titans] = buildMatchupPlayerNotes({ prediction: prediction("JAX", "TEN"), playerMetrics: metrics("JAX", "TEN"), defenceRanks });
  const tenPass = defenceRanks.teams.TEN.ranks.passEpaAllowed;
  assert.match(jaguars.notes.find((n) => n.role === "QB").matchup, new RegExp(`Titans pass defence ranks ${tenPass.rank}th of 32`));
  assert.match(titans.notes.find((n) => n.role === "RB").matchup, /Jaguars run defence ranks \d+(st|nd|rd|th) of 32/);
  const lines = [...jaguars.notes, ...titans.notes].map((n) => n.matchup).filter(Boolean);
  assert.equal(new Set(lines).size, lines.length, "no matchup line repeated within a team");
  for (const line of lines) assert.doesNotMatch(line, /NaN|undefined|null|−0\.00/);
  // Without ranks the notes still render, just without matchup lines.
  const plain = buildMatchupPlayerNotes({ prediction: prediction("JAX", "TEN"), playerMetrics: metrics("JAX", "TEN") });
  assert.ok(plain[0].notes.every((n) => n.matchup === null));
});

test("the quarterback shown is the one the prediction has starting, however few games he has played", () => {
  const playerMetrics = metrics("NYJ", "ARI", 15);
  const cardinals = (quarterback, players = []) => buildMatchupPlayerNotes({ prediction: prediction("NYJ", "ARI"), playerMetrics,
    personnelViews: { home: { players, quarterback } } }).find((team) => team.code === "ARI");
  const shown = (team) => team.notes.filter((note) => note.role === "QB");
  const slovis = { gsisId: idFor(playerMetrics, "home", "Kedon Slovis"), name: "Kedon Slovis" };
  const johnson = idFor(playerMetrics, "home", "Josh Johnson");

  const team = cardinals({ resolved: true, player: slovis });
  assert.deepEqual(shown(team).map((note) => note.name), ["Kedon Slovis"]);
  assert.match(shown(team)[0].text, /^Kedon Slovis is expected to start, with only \d games? played this season: \d+ yards, completing \d+%/);
  // Passed over, not ruled out: he isn't listed as unavailable. Ruled out, he is.
  assert.deepEqual(team.unavailable, []);
  const out = cardinals({ resolved: true, player: slovis }, [{ gsisId: johnson, status: "Out", projectedAvailable: false }]);
  assert.deepEqual(out.unavailable, [{ name: "Josh Johnson", status: "Out" }]);

  // A starter with no passes yet is still named; nobody else takes his place.
  const [rookie] = shown(cardinals({ resolved: true, player: { gsisId: "00-0000000", name: "New Man" } }));
  assert.equal(rookie.name, "New Man");
  assert.match(rookie.text, /no passing numbers yet this season/);
  // No settled starter: the busiest available passer, as before.
  assert.deepEqual(shown(cardinals({ resolved: false, player: slovis })).map((note) => note.name), ["Josh Johnson"]);
});
