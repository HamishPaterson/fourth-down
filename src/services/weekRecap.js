// How a finished week went, from the graded predictions on the page. Only built once every game
// in the week has a final score; until then the page shows the usual "At a glance" tiles.
import { isValidCompletedResult, normalizeResultTeam } from "./gameResults.js";

const team = (value) => normalizeResultTeam(value) || null;

export function weekRecap(rows) {
  const games = rows || [];
  if (!games.length || !games.every(isValidCompletedResult)) return null;
  const graded = games.filter((row) => row.actualWinner !== "TIE" && team(row.fourthDownPick));
  const right = (row, pick) => team(pick) === team(row.actualWinner);
  const tally = (list, pickOf) => {
    const withPick = list.filter((row) => team(pickOf(row)));
    return { correct: withPick.filter((row) => right(row, pickOf(row))).length, total: withPick.length };
  };
  const differed = graded.filter((row) => team(row.oddsPick) && team(row.oddsPick) !== team(row.fourthDownPick));
  const margin = (row) => Math.abs(Number(row.actualAwayScore) - Number(row.actualHomeScore));
  const biggest = (list) => [...list].sort((a, b) => margin(b) - margin(a))[0] || null;
  const describe = (row) => row && ({ awayCode: row.awayCode, homeCode: row.homeCode, pick: team(row.fourthDownPick),
    oddsPick: team(row.oddsPick), winner: team(row.actualWinner),
    score: `${row.awayCode} ${row.actualAwayScore}–${row.actualHomeScore} ${row.homeCode}` });
  return {
    games: games.length,
    model: tally(graded, (row) => row.fourthDownPick),
    bookies: tally(graded, (row) => row.oddsPick),
    differed: tally(differed, (row) => row.fourthDownPick),
    // Best call: a winner we picked against the bookies' favourite, by the widest final margin.
    // There may be none; the page then says nothing rather than dress up an easy pick.
    bestCall: describe(biggest(differed.filter((row) => right(row, row.fourthDownPick)))),
    // Worst miss: the wrong pick that lost by the most.
    worstMiss: describe(biggest(graded.filter((row) => !right(row, row.fourthDownPick)))),
  };
}

// The week's Multi in a sentence: the leg that broke it, or that it came in.
export function multiRecapText(multi) {
  if (!multi) return null;
  if (multi.result === "won") return multi.price ? `Paid $${Number(multi.price).toFixed(2)}` : "Every leg came in";
  if (multi.result === "lost") {
    const broke = (multi.legs || []).filter((leg) => leg.result === "lost").map((leg) => leg.selection);
    return broke.length ? `${broke.join(", ")} missed` : "A leg missed";
  }
  return multi.result === "pending" ? "Still to settle" : "Not graded";
}
