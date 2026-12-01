export function usableDecimalOdds(decimalOdds, americanPrice) {
  if (decimalOdds !== null && decimalOdds !== undefined && decimalOdds !== "") {
    const decimal = Number(decimalOdds);
    return Number.isFinite(decimal) && decimal > 1 ? decimal : null;
  }
  if (americanPrice === null || americanPrice === undefined || americanPrice === "") return null;
  const price = Number(americanPrice);
  if (!Number.isFinite(price) || price === 0) return null;
  const decimal = price > 0 ? 1 + price / 100 : 1 + 100 / Math.abs(price);
  return Number.isFinite(decimal) && decimal > 1 ? decimal : null;
}

export function formatAustralianOdds(decimalOdds, americanPrice) {
  const decimal = usableDecimalOdds(decimalOdds, americanPrice);
  return decimal === null ? "Odds unavailable" : `$${decimal.toFixed(2)}`;
}

export function combinedDecimalOdds(legs) {
  if (!legs?.length) return null;
  let combined = 1;
  for (const leg of legs) {
    const decimal = usableDecimalOdds(leg.decimalOdds, leg.price);
    if (decimal === null) return null;
    combined *= decimal;
    if (!Number.isFinite(combined)) return null;
  }
  return combined;
}

// The lowest price at which a bet still clears the Best Bets value bar (edge and expected value),
// from our own chance alone. Prices shown are US bookmakers' best, so a user compares this with
// their own bookmaker: at this price or better the bet still qualifies.
export const WORTH_IT_EDGE = 0.045;
export const WORTH_IT_EV = 0.03;
const roundUpToCent = (value) => Math.ceil(value * 100 - 1e-9) / 100;

export function worthItPrice(modelProbability, { edge = WORTH_IT_EDGE, expectedValue = WORTH_IT_EV } = {}) {
  const p = Number(modelProbability);
  if (!(p > edge && p < 1)) return null;
  return roundUpToCent(Math.max(1 / (p - edge), (1 + expectedValue) / p));
}

// A Multi pays only if every leg lands, so its chance is the legs' chances multiplied (different
// games, treated as independent). Worth it when that chance at the combined price gives 3% value.
export function multiWorthItPrice(legs, { expectedValue = WORTH_IT_EV } = {}) {
  if (!legs?.length) return null;
  const chance = legs.reduce((total, leg) => total * Number(leg.modelProbability), 1);
  if (!(chance > 0 && chance < 1)) return null;
  return roundUpToCent((1 + expectedValue) / chance);
}

export const CHECK_PRICE_NOTE = "Prices are the best on offer at US bookmakers, shown in Australian odds. Your bookmaker's price may differ, so check it first: a bet is only worth taking at the 'worth it' price or better.";
