// Betting results in plain money: what you'd be up or down if you'd put the same $10 on every bet.
// Profits from the track record are per 1-unit stake, so $10 a bet is profit × 10.
export const STAKE = 10;

const dollars = (value) => {
  const amount = Math.abs(value) * STAKE;
  return `$${amount.toLocaleString("en-AU", { minimumFractionDigits: amount % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
};

// "Up $216.10", "Down $40", "Even".
export function upDown(profit) {
  if (!Number.isFinite(profit) || Math.abs(profit * STAKE) < 0.005) return "Even";
  return `${profit > 0 ? "Up" : "Down"} ${dollars(profit)}`;
}

// "+$18.50", "−$10", "$0" for single bets.
export function signedDollars(profit) {
  if (!Number.isFinite(profit) || Math.abs(profit * STAKE) < 0.005) return "$0";
  return `${profit > 0 ? "+" : "−"}${dollars(profit)}`;
}

// Total put on the bets, e.g. "$1,060".
export const totalStaked = (bets) => `$${(bets * STAKE).toLocaleString("en-AU")}`;

// Back for every $1 bet, e.g. 0.204 → "20c profit on every $1 bet".
export function perDollar(returnPerBet) {
  if (!Number.isFinite(returnPerBet)) return null;
  const cents = Math.round(Math.abs(returnPerBet) * 100);
  if (cents === 0) return "Breaking even";
  return `${cents}c ${returnPerBet > 0 ? "profit" : "lost"} on every $1 bet`;
}
