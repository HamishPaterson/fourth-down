// Which games each "At a glance" pill on the Predictions page counts, and opens when tapped.
// Only games with a saved pick of ours count towards agreeing, differing or being close.

function hasFinalResult(row) {
  const away = Number(row?.actualAwayScore);
  const home = Number(row?.actualHomeScore);
  return Boolean(row?.actualWinner && Number.isFinite(away) && Number.isFinite(home) && !(away === 0 && home === 0));
}

function projectedMargin(row) {
  const away = Number(row?.fourthDownAwayScore);
  const home = Number(row?.fourthDownHomeScore);
  const known = row?.fourthDownAwayScore != null && row?.fourthDownHomeScore != null;
  return known && Number.isFinite(away) && Number.isFinite(home) ? Math.abs(away - home) : 99;
}

export function glanceGames(predictions, key) {
  const rows = predictions || [];
  const hasPick = (row) => Boolean(row.fourthDownPick);
  if (key === "to-play") return rows.filter((row) => !hasFinalResult(row));
  if (key === "agree") return rows.filter((row) => hasPick(row) && row.oddsPick && row.oddsPick === row.fourthDownPick);
  if (key === "differ") return rows.filter((row) => hasPick(row) && row.oddsPick && row.oddsPick !== row.fourthDownPick);
  if (key === "close") return rows.filter((row) => hasPick(row) && projectedMargin(row) <= 3);
  return [];
}
