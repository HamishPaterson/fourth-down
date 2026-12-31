// How Weekly Multi legs are valued. Every market competes in one pool. These are the standing
// weights: marketWeightLearning.js refits them from graded results whenever the Multi is
// prepared, and a market keeps its standing weight until it has 30 graded bets. Each weight is the
// share of the model's disagreement with the bookmaker that graded results bore out
// (maximum likelihood), so a market with no demonstrated edge has no value to offer until
// its record improves. Graded through Week 11 of 2026:
//   moneyline 65 bets, 74% won, +12%   (leaving out single weeks moved the weight 0 to 0.8)
//   spread    64 bets, 58% won, +11%   (0 to 0.5)
//   total     18 bets, 50% won, -3%
//   props     1,066 saved lines, no rule clearly ahead of the bookmaker
export const MULTI_VALUE_POLICY = Object.freeze({
  weights: Object.freeze({
    moneyline: 0.4, spread: 0.2, total: 0,
    "passing-props": 0, "rushing-props": 0, "receiving-props": 0, "anytime-td": 0,
  }),
  // Minimum tempered win chance. weekly_best_multis only accepts 0.55 to 0.65.
  minimumProbability: 0.55,
});

const round4 = (value) => Math.round(value * 10000) / 10000;

export function temperedValue(bet, policy) {
  const weight = policy.weights[bet.marketFamily];
  if (!Number.isFinite(weight)) return null;
  const probability = bet.impliedProbability + weight * (bet.modelProbability - bet.impliedProbability);
  return { weight, probability: round4(probability), expectedValue: round4(probability * bet.decimalOdds - 1) };
}

// Highest tempered value first, one leg per matchup.
export function selectValueLegs(candidates, policy, legCount) {
  const byMatchup = new Map();
  const pool = candidates.filter((row) => row.tempered && row.tempered.expectedValue > 0 &&
    row.tempered.probability >= policy.minimumProbability)
    .sort((a, b) => b.tempered.expectedValue - a.tempered.expectedValue ||
      b.tempered.probability - a.tempered.probability ||
      (a.matchupKey < b.matchupKey ? -1 : a.matchupKey > b.matchupKey ? 1 : 0));
  for (const row of pool) {
    if (byMatchup.size >= legCount) break;
    if (!byMatchup.has(row.matchupKey)) byMatchup.set(row.matchupKey, row);
  }
  return { legs: [...byMatchup.values()], threshold: policy.minimumProbability };
}

// How the Weekly Multi picks its legs, from Week 16 of 2026 (owner, 21 Dec 2026): a balance of
// likely and fairly priced, across bet types, instead of the value ranking above (0 of 7 Multis came
// in; it chose spreads the model rated ~80% that covered about half the time).
// - Chance to land is the average of our chance and the bookmaker's, so neither alone decides.
// - Fair price: our chance is at least the bookmaker's.
// - Head to head only at $1.50 or more (shorter favourites lost money as Best Bets this season).
// - Anytime TD only for our top scorer at 80% or more (12 of 15 scored, Weeks 8-15).
// - At most 2 legs of any one type while other types qualify; one leg per game.
export const MULTI_LEG_RULE = Object.freeze({
  minimumOdds: 1.25, headToHeadMinimumOdds: 1.5, anytimeTdMinimumChance: 0.8,
  minimumChance: 0.55, maxPerType: 2,
});

export function multiLegType(row) {
  const family = String(row?.marketFamily || "");
  if (family === "moneyline") return "head-to-head";
  if (family === "spread") return "line";
  if (family === "total") return "total";
  if (family === "anytime-td") return "anytime-td";
  return "player-prop";
}

export function legChance(row) {
  return round4((Number(row.modelProbability) + Number(row.impliedProbability)) / 2);
}

export function selectBalancedLegs(candidates, legCount, rule = MULTI_LEG_RULE) {
  const priced = (candidates || []).map((row) => ({ ...row, chance: legChance(row), legType: multiLegType(row) }));
  const byChance = (a, b) => b.chance - a.chance || b.expectedValue - a.expectedValue ||
    (a.matchupKey < b.matchupKey ? -1 : a.matchupKey > b.matchupKey ? 1 : 0);
  const fair = (row) => {
    const odds = Number(row.decimalOdds), model = Number(row.modelProbability), implied = Number(row.impliedProbability);
    return odds >= rule.minimumOdds && model >= implied && model >= rule.minimumChance &&
      (row.legType !== "anytime-td" || model >= rule.anytimeTdMinimumChance);
  };
  const reserve = priced.filter(fair).sort(byChance);
  const pool = reserve.filter((row) => row.chance >= rule.minimumChance &&
    (row.legType !== "head-to-head" || Number(row.decimalOdds) >= rule.headToHeadMinimumOdds));
  const legs = [], games = new Set(), perType = {};
  // First pass keeps the type cap; a second fills any empty spots with the next likeliest legs,
  // so a week short on variety still gets a full Multi instead of a partial one. If the week is still
  // short, a third takes the likeliest fair-priced legs left: short favourites from $1.25, then legs our
  // model rates 55% but the bookmaker doesn't. There has to be a Multi every week (owner, Dec 2026).
  for (const [rows, capped] of [[pool, true], [pool, false], [reserve, false]]) for (const row of rows) {
    if (legs.length >= legCount) break;
    if (games.has(row.matchupKey) || (capped && (perType[row.legType] || 0) >= rule.maxPerType)) continue;
    legs.push(row); games.add(row.matchupKey); perType[row.legType] = (perType[row.legType] || 0) + 1;
  }
  legs.sort((x, y) => y.chance - x.chance);
  return { legs, threshold: rule.minimumChance };
}
