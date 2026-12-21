// Team strength ratings (see src/services/teamStrength.js).
//   node scripts/team-strength.mjs <season> <predictionWeek>   weekly file, data/team-strength-<season>.js
//   node scripts/team-strength.mjs fit <season> <folder>       once a season: fits the weights and starting
//       points on play_by_play_<year>.csv.gz files from 2016 to the season before
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readFile, rename, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createGunzip, gunzipSync } from "node:zlib";
import { createInterface } from "node:readline";
import { MEASURES } from "../src/services/teamStrength.js";
import { countsForSeason } from "../src/services/seasonWeeks.js";
import { splitCsvLine } from "./team-strength-csv.mjs";

// Chosen on 2019-2022 and then checked on 2023-2025.
export const SETTINGS = { decay: 0.92, carry: 0.35, priorGames: 8, qbPriorDropbacks: 300, qbPrior: -0.06, qbDecay: 0.985 };
const CODE = { WAS: "WSH", LA: "LAR", JAC: "JAX", OAK: "LV", SD: "LAC", STL: "LAR" };
const team = (code) => CODE[code] || code;
const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

// Adds one play to its game: { week, home, away, margin, neutral, sides: { CODE: totals } }.
// The weekly rating counts playoff games too (nflverse numbers them Weeks 19-22), so the Divisional
// round onward is rated on every game played; the once-a-season fit stays on regular seasons.
export function addPlay(games, play, { playoffs = false } = {}) {
  if (play.season_type !== "REG" && !(playoffs && countsForSeason(play.season_type))) return;
  const epa = Number.parseFloat(play.epa), offence = team(play.posteam);
  if (!offence || !Number.isFinite(epa)) return;
  const game = (games[play.game_id] ??= { week: Number(play.week), home: team(play.home_team), away: team(play.away_team),
    margin: Number(play.home_score) - Number(play.away_score), neutral: play.location === "Neutral", sides: {} });
  const side = (game.sides[offence] ??= { passes: 0, passEpa: 0, runs: 0, runEpa: 0, successes: 0, quarterbacks: {} });
  const dropback = Number(play.qb_dropback) === 1;
  const run = !dropback && (Number(play.rush) === 1 || Number(play.rush_attempt) === 1);
  if (!dropback && !run) return;
  const capped = clamp(epa, 3); // one freak play shouldn't define a team
  if (epa > 0) side.successes += 1;
  if (run) { side.runs += 1; side.runEpa += capped; return; }
  side.passes += 1; side.passEpa += capped;
  const id = [play.passer_id, play.passer_player_id, play.rusher_player_id].find((value) => value && value !== "NA");
  if (id) { const q = (side.quarterbacks[id] ??= [0, 0]); q[0] += 1; q[1] += capped; }
}

// Each game's result as the home side's advantage on every measure.
export function measuredGames(games) {
  return Object.values(games).flatMap((game) => {
    const h = game.sides[game.home], a = game.sides[game.away];
    if (!h?.passes || !a?.passes || !h.runs || !a.runs || !Number.isFinite(game.margin)) return [];
    const perPlay = (s) => s.successes / (s.passes + s.runs);
    return [{ ...game, values: { points: clamp(game.margin, 28),
      epa: (h.passEpa / h.passes - a.passEpa / a.passes) * 35 + (h.runEpa / h.runs - a.runEpa / a.runs) * 26,
      success: (perPlay(h) - perPlay(a)) * 100 } }];
  });
}

// Ratings from games before `week`: every result adjusted for the opponent, recent games counting
// more, starting from a share of last season's rating.
export function rateTeams(games, measure, week, prior = {}, s = SETTINGS) {
  const home = games.length > 40 ? mean(games.map((game) => game.values[measure])) : 0;
  const rating = {}, byTeam = {};
  for (const game of games) {
    const edge = game.values[measure] - (game.neutral ? 0 : home), weight = s.decay ** (week - 1 - game.week);
    (byTeam[game.home] ??= []).push([game.away, edge, weight]);
    (byTeam[game.away] ??= []).push([game.home, -edge, weight]);
  }
  for (const code in byTeam) rating[code] = prior[code] || 0;
  for (let pass = 0; pass < 40; pass += 1) {
    for (const code in byTeam) {
      let sum = s.priorGames * (prior[code] || 0), weights = s.priorGames;
      for (const [opponent, edge, weight] of byTeam[code]) { sum += weight * (edge + (rating[opponent] || 0)); weights += weight; }
      rating[code] = sum / weights;
    }
  }
  return rating;
}

// Quarterbacks' careers as [dropbacks, value], faded to the given week; `career` is at week 0.
export function quarterbackTotals(games, week, career = {}, s = SETTINGS) {
  const totals = Object.fromEntries(Object.entries(career).map(([id, [n, e]]) => [id, [n * s.qbDecay ** week, e * s.qbDecay ** week]]));
  for (const game of games) for (const side of Object.values(game.sides)) for (const [id, [n, e]] of Object.entries(side.quarterbacks)) {
    const weight = s.qbDecay ** (week - game.week), total = (totals[id] ??= [0, 0]);
    total[0] += n * weight; total[1] += e * weight;
  }
  return totals;
}
const quarterbackValue = (total, s = SETTINGS) => ((total?.[1] || 0) + s.qbPriorDropbacks * s.qbPrior) / ((total?.[0] || 0) + s.qbPriorDropbacks);

export function buildWeek({ games, season, week, seed, now = new Date(), s = SETTINGS }) {
  const past = games.filter((game) => game.week < week);
  const ratings = Object.fromEntries(MEASURES.map((key) => [key, rateTeams(past, key, week, seed.priors[key], s)]));
  const totals = quarterbackTotals(past, week, seed.quarterbacks, s);
  const value = (id) => quarterbackValue(totals[id], s);
  const codes = [...new Set([...Object.keys(seed.priors.points), ...past.flatMap((game) => [game.home, game.away])])].sort();
  const round = (x) => Math.round(x * 1e5) / 1e5;
  const teams = Object.fromEntries(codes.map((code) => {
    let n = 0, e = 0;
    for (const game of past) for (const [id, [plays]] of Object.entries(game.sides[code]?.quarterbacks || {})) {
      const weight = plays * s.decay ** (week - 1 - game.week); n += weight; e += weight * value(id);
    }
    return [code, { ...Object.fromEntries(MEASURES.map((key) => [key, round(ratings[key][code] ?? seed.priors[key][code] ?? 0)])),
      quarterbackMix: round(n ? e / n : s.qbPrior) }];
  }));
  return { schemaVersion: 1, season, predictionWeek: week, latestCompletedWeek: Math.max(0, ...past.map((game) => game.week)),
    generatedAt: now.toISOString(), source: "NFLverse play-by-play; weights fitted on 2017-2025", weights: seed.weights,
    newQuarterback: s.qbPrior, teams, quarterbacks: Object.fromEntries(Object.keys(totals).sort().map((id) => [id, round(value(id))])) };
}

export function validateTeamStrength(artifact, { season, week }) {
  const problems = [];
  if (artifact?.season !== season) problems.push("season");
  if (artifact?.predictionWeek !== week) problems.push("prediction week");
  if (artifact?.latestCompletedWeek !== week - 1) problems.push(`play-by-play ends at Week ${artifact?.latestCompletedWeek}`);
  const teams = Object.entries(artifact?.teams || {});
  if (teams.length !== 32) problems.push(`${teams.length} teams`);
  for (const [code, row] of teams) {
    if (![...MEASURES, "quarterbackMix"].every((key) => Number.isFinite(row[key]))) problems.push(`${code} incomplete`);
    if (Math.abs(row.points) > 25 || Math.abs(row.epa) > 25) problems.push(`${code} rating out of range`);
  }
  return problems;
}

const save = async (file, value, note) => {
  await writeFile(`${file}.tmp`, `// Generated by scripts/team-strength.mjs${note}. Do not edit by hand.\nexport default ${JSON.stringify(value)};\n`);
  await rename(`${file}.tmp`, file);
};

async function readPlays(stream, games) {
  let columns = null;
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
    const cells = splitCsvLine(line);
    if (!columns) { columns = cells; continue; }
    const play = {};
    for (let i = 0; i < columns.length; i += 1) play[columns[i]] = cells[i];
    addPlay(games, play);
  }
}

// Least squares with a small pull to zero.
function solveWeights(rows) {
  const size = rows[0].x.length;
  const m = Array.from({ length: size }, (_, i) => [...Array.from({ length: size }, (_, j) =>
    rows.reduce((sum, row) => sum + row.x[i] * row.x[j], 0) + (i === j ? 20 : 0)), rows.reduce((sum, row) => sum + row.x[i] * row.y, 0)]);
  for (let i = 0; i < size; i += 1) for (let r = 0; r < size; r += 1) {
    if (r === i) continue;
    const factor = m[r][i] / m[i][i];
    for (let j = i; j <= size; j += 1) m[r][j] -= factor * m[i][j];
  }
  return m.map((row, i) => row[size] / row[i]);
}

async function fit(season, folder) {
  let priors = Object.fromEntries(MEASURES.map((key) => [key, {}])), quarterbacks = {};
  const rows = [];
  for (let year = 2016; year < season; year += 1) {
    const raw = {};
    await readPlays(createReadStream(path.join(folder, `play_by_play_${year}.csv.gz`)).pipe(createGunzip()), raw);
    const games = measuredGames(raw), last = Math.max(...games.map((game) => game.week));
    if (year >= 2017) for (let week = 3; week <= last; week += 1) {
      const built = buildWeek({ games, season: year, week, seed: { priors, quarterbacks, weights: {} } });
      // The starter is whoever took the most dropbacks; before kickoff that is the named starter.
      const starter = (game, code) => Object.entries(game.sides[code].quarterbacks).sort((a, b) => b[1][0] - a[1][0])[0][0];
      for (const game of games.filter((item) => item.week === week)) {
        const h = built.teams[game.home], a = built.teams[game.away];
        const hv = built.quarterbacks[starter(game, game.home)] ?? SETTINGS.qbPrior, av = built.quarterbacks[starter(game, game.away)] ?? SETTINGS.qbPrior;
        rows.push({ y: game.margin, x: [...MEASURES.map((key) => h[key] - a[key]),
          ((hv - h.quarterbackMix) - (av - a.quarterbackMix)) * 35, (hv - av) * 35, game.neutral ? 0 : 1] });
      }
    }
    // Next season starts 18 weeks on from this season's week 0, for every quarterback.
    const end = Object.fromEntries(MEASURES.map((key) => [key, rateTeams(games, key, last + 1, priors[key])]));
    quarterbacks = quarterbackTotals(games, 18, quarterbacks);
    priors = Object.fromEntries(MEASURES.map((key) => [key, Object.fromEntries(Object.entries(end[key]).map(([code, value]) => [code, value * SETTINGS.carry]))]));
    console.log(`${year}: ${games.length} games`);
  }
  const [points, epa, success, quarterbackChange, quarterback, home] = solveWeights(rows);
  const kept = Object.fromEntries(Object.entries(quarterbacks).filter(([, [n]]) => n >= 1).map(([id, [n, e]]) => [id, [Math.round(n * 1e3) / 1e3, Math.round(e * 1e3) / 1e3]]));
  return { season, fittedOn: `2017-${season - 1}`, games: rows.length, weights: { points, epa, success, quarterbackChange, quarterback, home }, priors, quarterbacks: kept };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv[2] === "fit") {
    const season = Number(process.argv[3]);
    const seed = await fit(season, process.argv[4]);
    await save(`data/team-strength-seed-${season}.js`, seed, " fit");
    console.log(`Fitted on ${seed.games} games`, seed.weights);
  } else {
    const season = Number(process.argv[2]), week = Number(process.argv[3]), local = process.argv[4];
    if (!Number.isInteger(season) || !Number.isInteger(week) || week < 2) throw new Error("Usage: team-strength.mjs <season> <week>");
    const { default: seed } = await import(`../data/team-strength-seed-${season}.js`);
    let bytes;
    if (local) bytes = await readFile(local);
    else {
      const url = `https://github.com/nflverse/nflverse-data/releases/download/pbp/play_by_play_${season}.csv.gz`;
      const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (!response.ok) throw new Error(`Required dataset unavailable: ${url} (${response.status})`);
      bytes = Buffer.from(await response.arrayBuffer());
    }
    const raw = {}, lines = gunzipSync(bytes).toString("utf8").split(/\r?\n/).filter(Boolean), columns = splitCsvLine(lines[0]);
    for (const line of lines.slice(1)) { const cells = splitCsvLine(line); addPlay(raw, Object.fromEntries(columns.map((key, i) => [key, cells[i]])), { playoffs: true }); }
    const artifact = buildWeek({ games: measuredGames(raw), season, week, seed });
    const problems = validateTeamStrength(artifact, { season, week });
    if (problems.length) throw new Error(`Week ${week} team strength not ready: ${problems.join(", ")}`);
    await save(`data/team-strength-${season}.js`, artifact, "");
    console.log(`Wrote data/team-strength-${season}.js: Week ${week} from games through Week ${artifact.latestCompletedWeek}`);
  }
}
