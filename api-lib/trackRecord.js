import { readSeasonByWeek } from "./weekPredictionRows.js";
import { gradeTeamBet } from "./marketWeightLearning.js";
import { canonicalMarketKey, weeklyMultiMarketFamily } from "./weeklyMulti.js";
import { createPropUsageModel, propResult } from "./propUsageModel.js";
import { CLOSING_TABLE, closingComparison, oddsHistoryEnabled } from "./oddsHistory.js";

// The betting track record: every Best Bet the app showed before kickoff and every locked
// Weekly Multi, graded against final scores at the saved price with a flat 1-unit stake.
// Nothing is filtered out to flatter the record: a bet that can't be graded is listed as
// "not graded", never dropped. Player props are graded on the full-game stat from the weekly
// player game logs (nflverse play-by-play); a player with no game that week is "no action"
// (the stake comes back, as bookmakers void props for players who don't play).
// Read only. It changes no saved prediction, grade or Multi.

const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const FAMILY_LABELS = { moneyline: "Head to head", spread: "Line (spread)", total: "Total points",
  "anytime-td": "Anytime TD", "passing-props": "Passing props", "rushing-props": "Rushing props",
  "receiving-props": "Receiving props", other: "Other" };

// Saved market label -> the stat the usage model and the game logs settle on.
const PROP_STAT = { receptions: "player_receptions", receivingYards: "player_reception_yds", rushingYards: "player_rush_yds",
  rushingAttempts: "player_rush_attempts", passingYards: "player_pass_yds", rushReceivingYards: "player_rush_reception_yds" };

// gameLogs: { latestWeek, game(playerId, week) } from the usage model, or null.
export function settlePropBet(bet, week, gameLogs) {
  const marketKey = PROP_STAT[canonicalMarketKey(bet.market)];
  const decimalOdds = Number(bet.decimalOdds), line = Number(bet.line);
  const side = /\bOver\b/.test(String(bet.selection || "")) ? "over" : /\bUnder\b/.test(String(bet.selection || "")) ? "under" : null;
  if (!marketKey || !side || !Number.isFinite(line) || !bet.personnelId || !(decimalOdds > 1)) return { result: "not graded", profit: null };
  if (!gameLogs || !(Number(gameLogs.latestWeek) >= Number(week))) return { result: "pending", profit: null };
  const actual = propResult(marketKey, gameLogs.game(bet.personnelId, week));
  if (!Number.isFinite(actual)) return { result: "push", profit: 0, noAction: true };
  if (actual === line) return { result: "push", profit: 0, actual };
  const won = side === "over" ? actual > line : actual < line;
  return { result: won ? "won" : "lost", profit: won ? round(decimalOdds - 1, 3) : -1, actual };
}

export function settleBet(bet, game, gameLogs = null) {
  const family = weeklyMultiMarketFamily(bet);
  const decimalOdds = Number(bet.decimalOdds);
  if (["passing-props", "rushing-props", "receiving-props"].includes(family)) return settlePropBet(bet, game.week, gameLogs);
  if (!["moneyline", "spread", "total"].includes(family)) return { result: "not graded", profit: null };
  if (game.actualAwayScore == null || game.actualHomeScore == null) return { result: "pending", profit: null };
  const outcome = gradeTeamBet(bet, game);
  if (!outcome) return { result: "push", profit: 0 };
  if (!(decimalOdds > 1)) return { result: "not graded", profit: null };
  return { result: outcome, profit: outcome === "won" ? round(decimalOdds - 1, 3) : -1 };
}

function emptyTotals() {
  return { bets: 0, won: 0, lost: 0, push: 0, pending: 0, notGraded: 0, staked: 0, profit: 0, closeCompared: 0, closeBeaten: 0 };
}

// The closing price saved for the side this bet backed, if any.
export function closeForBet(bet, game, closes) {
  const family = weeklyMultiMarketFamily(bet);
  const market = { moneyline: "moneyline", spread: "spread", total: "total" }[family];
  if (!market || !closes?.length) return null;
  const team = String(bet.teamCode || "").toUpperCase();
  const side = market === "total"
    ? (/^over\b/i.test(String(bet.selection || "")) ? "over" : /^under\b/i.test(String(bet.selection || "")) ? "under" : null)
    : team === game.homeCode ? "home" : team === game.awayCode ? "away" : null;
  if (!side) return null;
  return closes.find((close) => close.game_key === `${game.awayCode}@${game.homeCode}` && close.market === market && close.side === side) || null;
}
function addToTotals(totals, settled) {
  if (settled.result === "won") totals.won += 1;
  else if (settled.result === "lost") totals.lost += 1;
  else if (settled.result === "push") totals.push += 1;
  else if (settled.result === "pending") totals.pending += 1;
  else totals.notGraded += 1;
  totals.bets += 1;
  if (settled.closing) { totals.closeCompared += 1; if (settled.closing.beat) totals.closeBeaten += 1; }
  if (settled.profit !== null && settled.result !== "push") { totals.staked += 1; totals.profit += settled.profit; }
}
function finishTotals(totals) {
  return { ...totals, profit: round(totals.profit), returnPerBet: totals.staked ? round(totals.profit / totals.staked, 3) : null };
}

// rows: saved predictions with { week, kickoff, generatedAt, awayCode, homeCode, actualAwayScore,
// actualHomeScore, recommendations }.
export function buildBestBetRecord(rows, closes = [], gameLogs = null) {
  const bets = [];
  for (const row of rows || []) {
    if (!(Date.parse(row.generatedAt) < Date.parse(row.kickoff))) continue;
    for (const bet of row.recommendations || []) {
      const settled = settleBet(bet, row, gameLogs);
      const closing = closingComparison(bet, closeForBet(bet, row, closes));
      bets.push({ week: Number(row.week), kickoff: row.kickoff, awayCode: row.awayCode, homeCode: row.homeCode,
        market: bet.market, family: weeklyMultiMarketFamily(bet), selection: bet.selection, line: bet.line ?? null,
        decimalOdds: Number(bet.decimalOdds) || null, sportsbook: bet.sportsbook || null,
        modelProbability: Number(bet.modelProbability), marketProbability: Number(bet.marketProbability),
        propModel: bet.propModel || null,
        finalScore: row.actualAwayScore != null ? `${row.actualAwayScore}–${row.actualHomeScore}` : null, ...settled, closing });
    }
  }
  bets.sort((a, b) => a.week - b.week || Date.parse(a.kickoff) - Date.parse(b.kickoff));
  const overall = emptyTotals(), byFamily = {}, byWeek = {};
  for (const bet of bets) {
    addToTotals(overall, bet);
    addToTotals(byFamily[bet.family] ||= emptyTotals(), bet);
    addToTotals(byWeek[bet.week] ||= emptyTotals(), bet);
  }
  return {
    overall: finishTotals(overall),
    byMarket: Object.entries(byFamily).map(([family, totals]) => ({ family, label: FAMILY_LABELS[family] || family, ...finishTotals(totals) })),
    byWeek: Object.entries(byWeek).map(([week, totals]) => ({ week: Number(week), ...finishTotals(totals) })),
    bets,
  };
}

// multis: weekly_best_multis rows; rows: the same saved predictions, for final scores.
export function buildMultiRecord(multis, rows, gameLogs = null) {
  const games = new Map((rows || []).map((row) => [`${row.week}:${row.awayCode}:${row.homeCode}`, row]));
  const record = [];
  for (const multi of multis || []) {
    if (!multi?.legs?.length) continue;
    const legs = multi.legs.map((leg) => {
      const game = games.get(`${multi.week}:${leg.awayCode}:${leg.homeCode}`) || {};
      return { selection: leg.selection, market: leg.market, line: leg.line ?? null, matchup: leg.matchup || `${leg.awayCode} at ${leg.homeCode}`,
        decimalOdds: Number(leg.decimalOdds) || null, ...settleBet(leg, { ...game, week: multi.week, awayCode: leg.awayCode, homeCode: leg.homeCode }, gameLogs) };
    });
    const results = legs.map((leg) => leg.result);
    const price = legs.reduce((product, leg) => product * (leg.result === "push" ? 1 : leg.decimalOdds || NaN), 1);
    const result = results.includes("lost") ? "lost"
      : results.includes("pending") ? "pending"
      : results.includes("not graded") ? "not graded"
      : "won";
    record.push({ season: multi.season, week: Number(multi.week), lockedAt: multi.locked_at || multi.lock_at, legs,
      price: Number.isFinite(price) ? round(price) : null, result,
      profit: result === "lost" ? -1 : result === "won" && Number.isFinite(price) ? round(price - 1) : null });
  }
  record.sort((a, b) => a.week - b.week);
  const settled = record.filter((multi) => multi.profit !== null);
  return { multis: record, won: settled.filter((multi) => multi.result === "won").length, lost: settled.filter((multi) => multi.result === "lost").length,
    profit: round(settled.reduce((sum, multi) => sum + multi.profit, 0)) };
}

export async function loadTrackRecord(client, season, { env = process.env, gameLogs } = {}) {
  const [predictions, { data: multis, error: multiError }] = await Promise.all([
    readSeasonByWeek(client, season,
      "week,away_code,home_code,kickoff,actual_away_score,actual_home_score,data_quality->snapshot->bestBets->recommendations,data_quality->snapshot->generatedAt")
      .catch(() => { throw new Error("TRACK_RECORD_READ_FAILED"); }),
    client.from("weekly_best_multis").select("season,week,lock_at,locked_at,legs,status").eq("season", season),
  ]);
  if (multiError) throw new Error("TRACK_RECORD_READ_FAILED");
  const rows = predictions.map((row) => ({ week: row.week, awayCode: row.away_code, homeCode: row.home_code, kickoff: row.kickoff,
    actualAwayScore: row.actual_away_score, actualHomeScore: row.actual_home_score, generatedAt: row.generatedAt,
    recommendations: Array.isArray(row.recommendations) ? row.recommendations : [] }));
  // One Multi per week: the latest lock that has legs.
  const latest = new Map();
  for (const multi of multis || []) {
    if (!multi.legs?.length) continue;
    const current = latest.get(multi.week);
    if (!current || Date.parse(multi.lock_at) > Date.parse(current.lock_at)) latest.set(multi.week, multi);
  }
  // Closing prices only exist once price history is switched on; without them there is no comparison.
  let closes = [];
  if (oddsHistoryEnabled(env)) {
    const { data, error } = await client.from(CLOSING_TABLE).select("game_key,market,side,line,median_decimal,best_decimal,captured_at").eq("season", season);
    if (!error) closes = data || [];
  }
  const logs = gameLogs !== undefined ? gameLogs : await import("../data/player-game-logs-2026.js")
    .then(({ default: data }) => (Number(data?.season) === Number(season) ? createPropUsageModel(data) : null)).catch(() => null);
  return { season, bestBets: buildBestBetRecord(rows, closes, logs), multi: buildMultiRecord([...latest.values()], rows, logs) };
}
