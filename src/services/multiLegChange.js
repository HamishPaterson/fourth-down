// The Weekly Multi locks on Thursday; later games' picks can still change with team news. This says
// when a locked leg no longer matches what Fourth Down now predicts for that game. The leg itself
// never changes. Only winner, spread and total legs: those can be read off the saved prediction.
const lineOf = (leg) => {
  const supplied = leg?.line ?? leg?.point ?? leg?.handicap;
  if (supplied !== null && supplied !== undefined && supplied !== "" && Number.isFinite(Number(supplied))) return Number(supplied);
  const match = String(leg?.selection || "").match(/([+-]?\d+(?:\.\d+)?)\s*$/);
  return match ? Number(match[1]) : null;
};

// team: the leg's team code, when it has one. prediction: the saved prediction for the leg's game.
export function multiLegChanged({ leg, team, prediction, lockedAt }) {
  if (!leg || !prediction) return false;
  const made = Date.parse(prediction.generatedAt), locked = Date.parse(lockedAt);
  if (!Number.isFinite(made) || !Number.isFinite(locked) || made <= locked) return false;
  const market = String(leg.market || "").toLowerCase();
  if (/player|touchdown|yards|reception/.test(market)) return false;
  const away = prediction.fourthDownAwayScore, home = prediction.fourthDownHomeScore;
  const isHome = team === prediction.homeCode, isAway = team === prediction.awayCode;
  if (/money|winner|h2h/.test(market)) {
    return (isHome || isAway) && Boolean(prediction.fourthDownPick) && prediction.fourthDownPick !== team;
  }
  const line = lineOf(leg);
  if (line === null || !Number.isFinite(away) || !Number.isFinite(home)) return false;
  if (/spread|handicap/.test(market)) return (isHome || isAway) && (isHome ? home - away : away - home) + line < 0;
  if (/total/.test(market)) {
    if (/^over\b/i.test(leg.selection)) return away + home < line;
    if (/^under\b/i.test(leg.selection)) return away + home > line;
  }
  return false;
}
