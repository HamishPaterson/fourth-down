import { countsForSeason } from "../src/services/seasonWeeks.js";
// Player-prop model (usage based), introduced for Week 13 of 2026.
//
// For a player in week W it uses only his games before W:
// - volume: recent targets, carries and pass attempts, newer games weighted more (games he
//   played under a quarter of the offensive snaps are skipped: injury exits, cameo roles);
// - efficiency: yards per target, catch rate, yards per carry and per attempt, pulled toward
//   the league rate when his sample is small;
// - opponent: yards that defence has allowed per target, carry and pass attempt (shrunk);
// - spread: how real results varied around projections of a similar size in earlier weeks,
//   then toned down halfway toward 50/50 (the backtest showed raw chances were too confident).
//
// Backtest on 1,066 saved lines, Weeks 6-11 (graded with full play-by-play): Brier .2515
// (coin .2500); bets at the live thresholds 52% won, about break-even. It does not beat the
// bookmakers reliably, so every prop it produces is tracked and graded in the betting record.
// The bookmaker line is never an input: chances come only from player and team data.

export const PROP_MODEL_VERSION = "usage-1";
export const PROP_MODEL_OPTIONS = Object.freeze({ decay: 0.7, minSnap: 0.25, opponent: 1, band: 0.2, shrink: 0.5 });
export const PROP_MODEL_MARKETS = Object.freeze(["player_receptions", "player_reception_yds", "player_rush_attempts",
  "player_rush_yds", "player_pass_yds", "player_rush_reception_yds"]);
const MIN_MEAN = { player_receptions: 1, player_reception_yds: 10, player_rush_attempts: 3, player_rush_yds: 10,
  player_pass_yds: 120, player_rush_reception_yds: 15 };
// Columns of a game-log row (kept as arrays so the weekly data file stays small).
export const LOG_COLUMNS = Object.freeze(["week", "team", "opp", "targets", "receptions", "receivingYards",
  "carries", "rushingYards", "passAttempts", "passingYards", "snapShare"]);
const ALIASES = { LA: "LAR", WAS: "WSH", JAC: "JAX", OAK: "LV", SD: "LAC", STL: "LAR" };
const team = (code) => ALIASES[String(code || "").toUpperCase()] || String(code || "").toUpperCase();

// Per-player game logs from nflverse play-by-play (regular season; two-point tries and
// no-plays removed, nothing else) plus offensive snap share from nflverse snap counts.
export function buildPlayerGameLogs({ season, pbpRows, snapRows = [], playerRows = [], generatedAt = new Date().toISOString() }) {
  const rows = new Map();
  const blank = (week, own, opp) => ({ week, team: own, opp, targets: 0, receptions: 0, receivingYards: 0,
    carries: 0, rushingYards: 0, passAttempts: 0, passingYards: 0, snapShare: null });
  const at = (id, week, own, opp) => {
    const key = `${id}:${week}`;
    if (!rows.has(key)) rows.set(key, blank(week, own, opp));
    return rows.get(key);
  };
  const num = (value) => Number(value) || 0;
  for (const play of pbpRows) {
    if (Number(play.season) !== season || !countsForSeason(play.season_type) || play.two_point_attempt === "1" || play.play_type === "no_play") continue;
    const week = Number(play.week), own = team(play.posteam), opp = team(play.defteam);
    if (!week || !own || !opp) continue;
    if (play.receiver_player_id) {
      const row = at(play.receiver_player_id, week, own, opp);
      row.targets += 1; row.receivingYards += num(play.receiving_yards);
      if (play.complete_pass === "1") row.receptions += 1;
    }
    if (play.passer_player_id) {
      const row = at(play.passer_player_id, week, own, opp);
      row.passingYards += num(play.passing_yards);
      if (play.pass_attempt === "1" && play.sack !== "1") row.passAttempts += 1;
    }
    if (play.rusher_player_id) {
      const row = at(play.rusher_player_id, week, own, opp);
      row.rushingYards += num(play.rushing_yards);
      if (play.rush_attempt === "1") row.carries += 1;
    }
  }
  const gsisByPfr = new Map(playerRows.filter((row) => row.pfr_id && row.gsis_id).map((row) => [row.pfr_id, row.gsis_id]));
  for (const snap of snapRows) {
    if (Number(snap.season) !== season || !countsForSeason(snap.game_type)) continue;
    const id = gsisByPfr.get(snap.pfr_player_id), share = Number(snap.offense_pct);
    if (!id || !Number.isFinite(share)) continue;
    const key = `${id}:${Number(snap.week)}`;
    if (rows.has(key)) rows.get(key).snapShare = share;
    else if (share > 0) rows.set(key, { ...blank(Number(snap.week), team(snap.team), team(snap.opponent)), snapShare: share });
  }
  const players = {};
  for (const [key, row] of rows) {
    const id = key.split(":")[0];
    (players[id] ??= []).push(LOG_COLUMNS.map((column) => (column === "snapShare" && row.snapShare !== null
      ? Math.round(row.snapShare * 100) / 100 : row[column])));
  }
  for (const list of Object.values(players)) list.sort((a, b) => a[0] - b[0]);
  const weeks = [...new Set([...rows.values()].map((row) => row.week))].sort((a, b) => a - b);
  return { season, version: 1, generatedAt, columns: [...LOG_COLUMNS], latestWeek: weeks.at(-1) ?? null, weeks, players };
}

function unpack(logs) {
  const columns = logs?.columns || LOG_COLUMNS;
  const byPlayer = {};
  for (const [id, list] of Object.entries(logs?.players || {})) {
    byPlayer[id] = list.map((values) => Object.fromEntries(columns.map((column, index) => [column, values[index]])));
  }
  return byPlayer;
}

const ACTUAL = {
  player_receptions: (game) => game.receptions,
  player_reception_yds: (game) => game.receivingYards,
  player_rush_attempts: (game) => game.carries,
  player_rush_yds: (game) => game.rushingYards,
  player_pass_yds: (game) => game.passingYards,
  player_rush_reception_yds: (game) => game.receivingYards + game.rushingYards,
};

// The stat a prop market settles on, from one game-log row (for grading).
export function propResult(marketKey, game) {
  return ACTUAL[marketKey] && game ? ACTUAL[marketKey](game) : null;
}

export function createPropUsageModel(logs, options = {}) {
  const config = { ...PROP_MODEL_OPTIONS, ...options };
  const byPlayer = unpack(logs);
  const rateCache = new Map(), spreadCache = new Map();

  function rates(week) {
    if (rateCache.has(week)) return rateCache.get(week);
    const league = { t: 0, ry: 0, rec: 0, c: 0, cy: 0, a: 0, py: 0 }, defence = {};
    for (const list of Object.values(byPlayer)) for (const game of list) {
      if (game.week >= week) continue;
      const d = (defence[game.opp] ??= { t: 0, ry: 0, c: 0, cy: 0, a: 0, py: 0 });
      for (const [target, k] of [[league, "t"], [d, "t"]]) target[k] += game.targets;
      league.ry += game.receivingYards; d.ry += game.receivingYards; league.rec += game.receptions;
      league.c += game.carries; d.c += game.carries; league.cy += game.rushingYards; d.cy += game.rushingYards;
      league.a += game.passAttempts; d.a += game.passAttempts; league.py += game.passingYards; d.py += game.passingYards;
    }
    const L = { ypt: league.ry / league.t || 7.5, catch: league.rec / league.t || .65, ypc: league.cy / league.c || 4.3, ypa: league.py / league.a || 6.5 };
    const adjust = (num, den, rate, k) => 1 + config.opponent * ((num + k * rate) / (den + k) / rate - 1);
    const D = Object.fromEntries(Object.entries(defence).map(([code, d]) => [code, {
      rec: adjust(d.ry, d.t, L.ypt, 150), rush: adjust(d.cy, d.c, L.ypc, 120), pass: adjust(d.py, d.a, L.ypa, 200) }]));
    const value = { L, D };
    rateCache.set(week, value);
    return value;
  }

  // Mean projections for every supported market, or null without three usable earlier games.
  function project(playerId, week, opponent) {
    const history = (byPlayer[playerId] || []).filter((game) => game.week < week &&
      !(game.snapShare !== null && game.snapShare !== undefined && game.snapShare < config.minSnap));
    if (history.length < 3) return null;
    const { L, D } = rates(week), d = D[team(opponent)] || { rec: 1, rush: 1, pass: 1 };
    let weight = 0;
    const volume = { targets: 0, carries: 0, passAttempts: 0 };
    history.forEach((game, index) => {
      const w = config.decay ** (history.length - 1 - index);
      weight += w;
      for (const key of Object.keys(volume)) volume[key] += w * game[key];
    });
    for (const key of Object.keys(volume)) volume[key] /= weight;
    const total = (key) => history.reduce((sum, game) => sum + game[key], 0);
    const ypt = (total("receivingYards") + 30 * L.ypt) / (total("targets") + 30);
    const catchRate = (total("receptions") + 15 * L.catch) / (total("targets") + 15);
    const ypc = (total("rushingYards") + 40 * L.ypc) / (total("carries") + 40);
    const ypa = (total("passingYards") + 100 * L.ypa) / (total("passAttempts") + 100);
    const means = {
      player_receptions: volume.targets * catchRate,
      player_reception_yds: volume.targets * ypt * d.rec,
      player_rush_attempts: volume.carries,
      player_rush_yds: volume.carries * ypc * d.rush,
      player_pass_yds: volume.passAttempts * ypa * d.pass,
    };
    means.player_rush_reception_yds = means.player_reception_yds + means.player_rush_yds;
    return means;
  }

  // (mean, actual / mean) pairs from every player-game from Week 4 up to the week before W.
  function spread(week, marketKey) {
    const key = `${week}|${marketKey}`;
    if (spreadCache.has(key)) return spreadCache.get(key);
    const pairs = [];
    for (const [id, list] of Object.entries(byPlayer)) for (const game of list) {
      if (game.week >= week || game.week < 4) continue;
      const mean = project(id, game.week, game.opp)?.[marketKey];
      if (mean >= MIN_MEAN[marketKey]) pairs.push([mean, ACTUAL[marketKey](game) / mean]);
    }
    spreadCache.set(key, pairs);
    return pairs;
  }

  // Chance the player goes over `line`, with the projection it came from. Null when the model
  // has no view (unsupported market, too little history, or a projection too small to price).
  function probability({ playerId, week, opponent, marketKey, line }) {
    if (!PROP_MODEL_MARKETS.includes(marketKey) || line === null || line === undefined || line === "" ||
      !Number.isFinite(Number(line))) return null;
    const mean = project(playerId, Number(week), opponent)?.[marketKey];
    if (!(mean >= MIN_MEAN[marketKey])) return null;
    const pairs = spread(Number(week), marketKey);
    if (pairs.length < 50) return null;
    const near = pairs.filter(([size]) => Math.abs(Math.log(size / mean)) < config.band);
    const pool = near.length >= 40 ? near : pairs;
    const raw = (pool.filter(([, ratio]) => ratio * mean > Number(line)).length + 0.5) / (pool.length + 1);
    const probabilityOver = 0.5 + config.shrink * (raw - 0.5);
    return { probabilityOver: Math.round(probabilityOver * 10000) / 10000, mean: Math.round(mean * 10) / 10,
      games: (byPlayer[playerId] || []).filter((game) => game.week < week).length, version: PROP_MODEL_VERSION };
  }

  // How often the player's real stat cleared this line in the most recent games before the week
  // (every game played, low-snap ones included: a hit rate should hide nothing).
  function hitRate({ playerId, week, marketKey, line, last = 10 }) {
    const value = Number(line);
    if (!ACTUAL[marketKey] || line === null || line === undefined || line === "" || !Number.isFinite(value)) return null;
    const games = (byPlayer[playerId] || []).filter((row) => row.week < Number(week)).slice(-last);
    if (!games.length) return null;
    const results = games.map((row) => ACTUAL[marketKey](row));
    return { games: games.length, over: results.filter((result) => result > value).length,
      under: results.filter((result) => result < value).length, line: value };
  }

  function game(playerId, week) {
    return (byPlayer[playerId] || []).find((row) => row.week === Number(week)) || null;
  }

  return { probability, project, game, hitRate, markets: PROP_MODEL_MARKETS, latestWeek: logs?.latestWeek ?? null, version: PROP_MODEL_VERSION };
}
