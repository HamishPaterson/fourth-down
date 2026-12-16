import PAST_WEEKS from "../../data/pick-strength-2026.js";

// How far to trust a pick: Strong, Lean or Toss-up. It combines the win chance with a second
// opinion, the ten-season team strength rating (teamStrength.js), which never changes the pick.
// Cut-offs were checked on 2019-2025, 1,220 games each rated from earlier seasons only:
//   Strong  76% right in 2019-22 and 80% in 2023-25
//   Lean    65% and 64%
//   Toss-up 54% and 51%
// The label is saved with the pick in the existing confidence field, as High, Medium or Low.
const STRONG_PERCENT = 70;
const TOSS_UP_PERCENT = 55;
// Weeks 3-14 were saved before the labels existed; theirs were worked out afterwards, using only
// games before each week (data/pick-strength-2026.js). Weeks 1-2 were saved after being played.
const FIRST_LABELLED_WEEK = 15;
const LABELS = { High: "Strong", Medium: "Lean", Low: "Toss-up" };
export const PICK_STRENGTHS = ["Strong", "Lean", "Toss-up"];

export function pickConfidence(homeWinProbability, secondOpinionMargin = null) {
  const home = Number(homeWinProbability);
  // Whole percentages, so the label always matches the chance on screen.
  const percent = Math.round(Math.max(home, 1 - home) * 100);
  const disagrees = Number.isFinite(secondOpinionMargin) && (home - 0.5) * secondOpinionMargin < 0;
  if (disagrees || !(percent >= TOSS_UP_PERCENT)) return "Low";
  return percent >= STRONG_PERCENT ? "High" : "Medium";
}

export const strengthLabel = (confidence) => LABELS[confidence] || null;

// The label for a saved pick, or null when it never had one.
export function pickStrength(row) {
  if (!row?.fourthDownPick || Number(row.season) !== 2026) return null;
  const week = Number(row.week);
  return strengthLabel(week >= FIRST_LABELLED_WEEK ? row.confidenceLabel : PAST_WEEKS[week]?.[`${row.awayCode}-${row.homeCode}`]);
}
