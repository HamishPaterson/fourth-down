// Plain-English lines for how a team has done against .500-or-better teams and against the rest.
// Built from the numbers /api/nfl/game-stats?action=winning-splits returns; display only.

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const games = (count) => `${count} game${count === 1 ? "" : "s"}`;

export function recordText(split) {
  if (!split?.games) return "0–0";
  return `${split.wins}–${split.losses}${split.ties ? `–${split.ties}` : ""}`;
}

export function marginText(split) {
  if (!split?.games || !finite(split.averageMargin)) return null;
  const margin = Math.abs(split.averageMargin).toFixed(1);
  if (split.averageMargin >= 0.5) return `winning by ${margin} a game`;
  if (split.averageMargin <= -0.5) return `losing by ${margin} a game`;
  return "about even on points";
}

function splitLine(split) {
  const margin = marginText(split);
  return `${recordText(split)}${margin ? `, ${margin}` : ""} (${split.pointsForPerGame} scored, ${split.pointsAgainstPerGame} allowed)`;
}

export function winningTeamLine(split, nick) {
  const strong = split?.vsWinning, weak = split?.vsLosing;
  if (!split?.gamesPlayed) return null;
  if (!strong?.games) return `${nick} haven't played a team with a .500 or better record yet. Against the rest: ${splitLine(weak)}.`;
  return `Against .500 or better teams: ${splitLine(strong)}.` +
    (weak?.games ? ` Against the rest: ${splitLine(weak)}.` : ` Every game so far has been against a .500 or better team.`);
}

// One comparison across the two teams, only when it says something: the record against winning
// teams differs and at least one side has a few such games.
export function winningTeamSummary(away, home, nicks) {
  const a = away?.vsWinning, h = home?.vsWinning;
  if (!a?.games || !h?.games || Math.max(a.games, h.games) < 3) return null;
  const pct = (split) => (split.wins + split.ties / 2) / split.games;
  const gap = pct(a) - pct(h);
  if (Math.abs(gap) < 0.2) return null;
  const [better, worse, b, w] = gap > 0 ? [nicks.away, nicks.home, a, h] : [nicks.home, nicks.away, h, a];
  return `The ${better} have held up better against good teams (${recordText(b)} in ${games(b.games)}) than the ${worse} (${recordText(w)} in ${games(w.games)}).`;
}
