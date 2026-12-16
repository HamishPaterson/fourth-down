// Team strength measured the same way over 2016-2025 and this season: results, play quality (EPA)
// and success rate, each adjusted for opponents with recent games counting more, plus a rating
// for the starting quarterback. The weights were fitted on past seasons (scripts/team-strength.mjs
// fit), never on this season, and no bookmaker line is used anywhere in it.
//
// It is a second opinion: pickStrength.js uses it to say how far to trust a pick, and it never
// changes the pick or the score. It doesn't know about missing players other than the quarterback.
import TEAM_STRENGTH from "../../data/team-strength-2026.js";

export const MEASURES = ["points", "epa", "success"];
const DROPBACKS = 35; // a usual game's dropbacks, turning a per-play quarterback value into points

// Home margin in points, or null when the file isn't for this exact week: the pick is then
// labelled on its win chance alone.
export function teamStrengthMargin({ away, home, season, week, starters = {}, neutralSite = false, data = TEAM_STRENGTH }) {
  if (!data || data.season !== Number(season) || data.predictionWeek !== Number(week)) return null;
  const a = data.teams?.[away], h = data.teams?.[home], w = data.weights;
  if (!a || !h || !w) return null;
  const quarterback = (team, starter) => {
    const id = String(starter?.canonicalId || starter?.gsisId || "");
    // No settled starter: the team's own season mix stands in, so no change is priced.
    if (!id) return { value: team.quarterbackMix, change: 0 };
    const value = data.quarterbacks?.[id] ?? data.newQuarterback;
    return { value, change: value - team.quarterbackMix };
  };
  const aq = quarterback(a, starters.away), hq = quarterback(h, starters.home);
  const quarterbackPoints = DROPBACKS * (w.quarterbackChange * (hq.change - aq.change) + w.quarterback * (hq.value - aq.value));
  const homePoints = neutralSite ? 0 : w.home;
  const teamPoints = MEASURES.reduce((sum, key) => sum + w[key] * (h[key] - a[key]), 0);
  const margin = teamPoints + quarterbackPoints + homePoints;
  return Number.isFinite(margin) ? { margin, teamPoints, quarterbackPoints, homePoints } : null;
}
