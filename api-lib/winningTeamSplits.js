import { getGameScore, getGameTeamCode, isFinalGame } from "../src/services/gameResults.js";
import { appWeekOf } from "../src/services/seasonWeeks.js";

// How each team has done against opponents with a .500-or-better record, and against the rest.
// Display only: nothing here feeds the prediction. Uses the season's games (playoffs included) that finished
// before `week`; an opponent's record is its record across those same games (ties count half),
// so the split for a given week never changes once that week starts.

function completedGames(games, week) {
  return (games || []).filter((game) => (appWeekOf(game) ?? Infinity) < week && isFinalGame(game))
    .map((game) => ({ week: Number(game.week), away: getGameTeamCode(game, "away"), home: getGameTeamCode(game, "home"),
      awayScore: getGameScore(game, "away"), homeScore: getGameScore(game, "home") }))
    .filter((game) => game.away && game.home && game.awayScore !== null && game.homeScore !== null);
}

const emptySplit = () => ({ games: 0, wins: 0, losses: 0, ties: 0, pointsFor: 0, pointsAgainst: 0 });

function finishSplit(split) {
  return split.games ? { ...split, pointsForPerGame: round1(split.pointsFor / split.games),
    pointsAgainstPerGame: round1(split.pointsAgainst / split.games),
    averageMargin: round1((split.pointsFor - split.pointsAgainst) / split.games) } : split;
}
const round1 = (value) => Math.round(value * 10) / 10;

export function buildWinningTeamSplits(games, { week, teams }) {
  const played = completedGames(games, week);
  const records = new Map();
  for (const game of played) {
    for (const [team, own, other] of [[game.away, game.awayScore, game.homeScore], [game.home, game.homeScore, game.awayScore]]) {
      const record = records.get(team) || { games: 0, points: 0 };
      record.games += 1;
      record.points += own > other ? 1 : own === other ? 0.5 : 0;
      records.set(team, record);
    }
  }
  const winPct = (team) => {
    const record = records.get(team);
    return record?.games ? record.points / record.games : null;
  };
  const result = {};
  for (const team of teams) {
    const vsWinning = emptySplit(), vsLosing = emptySplit();
    for (const game of played) {
      const side = game.away === team ? "away" : game.home === team ? "home" : null;
      if (!side) continue;
      const opponent = side === "away" ? game.home : game.away;
      const own = side === "away" ? game.awayScore : game.homeScore;
      const other = side === "away" ? game.homeScore : game.awayScore;
      const split = winPct(opponent) >= 0.5 ? vsWinning : vsLosing;
      split.games += 1;
      split.pointsFor += own;
      split.pointsAgainst += other;
      split[own > other ? "wins" : own === other ? "ties" : "losses"] += 1;
    }
    const record = records.get(team);
    result[team] = { team, gamesPlayed: record?.games || 0, vsWinning: finishSplit(vsWinning), vsLosing: finishSplit(vsLosing) };
  }
  return { week, gamesUsed: played.length, teams: result };
}
