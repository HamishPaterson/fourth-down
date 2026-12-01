// Turns the price-history response (api-lib/oddsHistory.js lineMovement) into table rows for
// the matchup page: opening price, now (closing once it is saved) and which way it moved.

const MARKET_ORDER = { moneyline: 0, spread: 1, total: 2 };
const SIDE_ORDER = { away: 0, home: 1, over: 0, under: 1 };
const MARKET_LABELS = { moneyline: "Head to head", spread: "Line", total: "Total points" };

function signedLine(line) {
  return `${line > 0 ? "+" : ""}${line}`;
}

function priceText(entry, market) {
  if (!entry) return null;
  const price = `$${Number(entry.median_decimal).toFixed(2)}`;
  if (market === "moneyline" || entry.line === null || entry.line === undefined) return price;
  return `${market === "spread" ? signedLine(Number(entry.line)) : Number(entry.line)} at ${price}`;
}

// Shorter price (or a worse line for the bettor) means the market moved towards that side.
function movement(market, side, from, to) {
  if (!from || !to) return null;
  if (market !== "moneyline" && from.line !== to.line && from.line !== null && to.line !== null) {
    const towards = side === "over" ? to.line > from.line : to.line < from.line;
    return { towards, points: Math.abs(to.line - from.line) };
  }
  const change = to.median_decimal - from.median_decimal;
  if (Math.abs(change) < 0.02) return { towards: null };
  return { towards: change < 0 };
}

export function lineMovementRows(markets, sideLabel) {
  return (markets || [])
    .filter((entry) => MARKET_LABELS[entry.market] && (entry.opening || entry.closing))
    .sort((a, b) => MARKET_ORDER[a.market] - MARKET_ORDER[b.market] || SIDE_ORDER[a.side] - SIDE_ORDER[b.side])
    .map((entry) => {
      const now = entry.closing || entry.latest;
      const moved = movement(entry.market, entry.side, entry.opening, now);
      return {
        key: `${entry.market}:${entry.side}`,
        market: MARKET_LABELS[entry.market],
        side: entry.side === "over" ? "Over" : entry.side === "under" ? "Under" : sideLabel(entry.side),
        opening: priceText(entry.opening, entry.market),
        now: priceText(now, entry.market),
        isClosing: Boolean(entry.closing),
        moved: !moved ? "—" : moved.towards === null ? "Steady" : moved.towards ? "Backed" : "Drifted",
      };
    });
}
