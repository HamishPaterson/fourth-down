// Price history and closing prices for the three game markets (head to head, line, total).
//
// - Every successful daily core-odds refresh adds one summary per game, market and side to
//   odds_price_history: the most common line, the best price at it and the middle price.
//   Nothing is overwritten, so the first entry is the opening price we saw.
// - Shortly before each kickoff, captureClosingPrices takes a fresh read of those markets and
//   keeps the latest one per game, market and side in odds_closing_prices.
// - Both are off unless ODDS_HISTORY_ENABLED is "true". The main odds snapshots, saved
//   predictions, Best Bets and the Multi are never read for writing or changed here.

export const HISTORY_TABLE = "odds_price_history";
export const CLOSING_TABLE = "odds_closing_prices";
// Closing prices are taken from this long before kickoff up to kickoff.
export const CLOSING_WINDOW_MS = 45 * 60 * 1000;
const MARKETS = { h2h: "moneyline", spreads: "spread", totals: "total" };

export const oddsHistoryEnabled = (env = process.env) => env.ODDS_HISTORY_ENABLED === "true";

export function americanToDecimal(price) {
  const value = Number(price);
  if (!Number.isFinite(value) || value === 0 || Math.abs(value) < 100) return null;
  return Math.round((value > 0 ? 1 + value / 100 : 1 + 100 / Math.abs(value)) * 1000) / 1000;
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2 * 1000) / 1000;
};

function sideOf(outcomeName, marketKey, event) {
  const name = String(outcomeName || "").toLowerCase();
  if (marketKey === "totals") return name.startsWith("over") ? "over" : name.startsWith("under") ? "under" : null;
  if (name === String(event.home_team || "").toLowerCase()) return "home";
  if (name === String(event.away_team || "").toLowerCase()) return "away";
  return null;
}

// The line most books are on; ties go to the one closest to the middle of all lines.
function mainLine(quotes) {
  const counts = new Map();
  for (const quote of quotes) counts.set(quote.point, (counts.get(quote.point) || 0) + 1);
  const middle = median(quotes.map((quote) => quote.point));
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || Math.abs(a[0] - middle) - Math.abs(b[0] - middle))[0]?.[0] ?? null;
}

// events: the odds feed's events (buildEvents). One record per game, market and side.
export function summariseEvents(events, { season, week, capturedAt }) {
  const records = [];
  for (const event of events || []) {
    const away = event.away_team_code, home = event.home_team_code;
    if (!away || !home || !event.commence_time) continue;
    const quotes = {};
    for (const book of event.bookmakers || []) {
      for (const market of book.markets || []) {
        if (!MARKETS[market.key]) continue;
        for (const outcome of market.outcomes || []) {
          const side = sideOf(outcome.name, market.key, event);
          const decimal = americanToDecimal(outcome.price);
          if (!side || decimal === null) continue;
          if (market.key !== "h2h" && !Number.isFinite(Number(outcome.point))) continue;
          (quotes[`${market.key}:${side}`] ||= []).push({ book: book.key, decimal, point: market.key === "h2h" ? null : Number(outcome.point) });
        }
      }
    }
    for (const [key, list] of Object.entries(quotes)) {
      const [marketKey, side] = key.split(":");
      const line = marketKey === "h2h" ? null : mainLine(list);
      const atLine = list.filter((quote) => quote.point === line);
      const best = atLine.reduce((top, quote) => (quote.decimal > top.decimal ? quote : top), atLine[0]);
      records.push({ season, week, game_key: `${away}@${home}`, away_code: away, home_code: home, kickoff: event.commence_time,
        market: MARKETS[marketKey], side, line, best_decimal: best.decimal, best_book: best.book,
        median_decimal: median(atLine.map((quote) => quote.decimal)), books: atLine.length, captured_at: capturedAt });
    }
  }
  return records;
}

export async function recordPriceHistory(client, records) {
  if (!records.length) return 0;
  const { error } = await client.from(HISTORY_TABLE).insert(records);
  if (error) throw new Error(`Writing price history failed: ${error.message}`);
  return records.length;
}

// Games kicking off within the closing window, from the stored head-to-head rows.
export function gamesDueForClose(events, now = Date.now()) {
  return (events || []).filter((event) => {
    const kickoff = Date.parse(event.commence_time);
    return Number.isFinite(kickoff) && kickoff > now && kickoff - now <= CLOSING_WINDOW_MS;
  });
}

// fetchEvents(): a fresh read of the three game markets as events. Called only when a game is due.
export async function captureClosingPrices({ client, readStoredEvents, fetchEvents, season, week, now = Date.now(), env = process.env }) {
  if (!oddsHistoryEnabled(env)) return { status: "disabled", providerRequests: 0 };
  const due = gamesDueForClose(await readStoredEvents(), now);
  if (!due.length) return { status: "nothing due", providerRequests: 0 };
  const dueKeys = new Set(due.map((event) => `${event.away_team_code}@${event.home_team_code}`));
  const { events, providerRequests } = await fetchEvents();
  const capturedAt = new Date(now).toISOString();
  const records = summariseEvents(events, { season, week, capturedAt })
    .filter((record) => dueKeys.has(record.game_key) && Date.parse(record.kickoff) > now)
    .map((record) => ({ ...record, minutes_before: Math.round((Date.parse(record.kickoff) - now) / 60000) }));
  if (!records.length) return { status: "empty", games: dueKeys.size, providerRequests };
  const { error } = await client.from(CLOSING_TABLE).upsert(records, { onConflict: "season,game_key,market,side" });
  if (error) throw new Error(`Writing closing prices failed: ${error.message}`);
  return { status: "ok", games: new Set(records.map((record) => record.game_key)).size, records: records.length, providerRequests };
}

// Opening (first saved), latest and closing price for one game, per market and side.
export function lineMovement(history, closing) {
  const sorted = [...(history || [])].sort((a, b) => Date.parse(a.captured_at) - Date.parse(b.captured_at));
  const result = {};
  for (const record of sorted) {
    const key = `${record.market}:${record.side}`;
    result[key] ||= { market: record.market, side: record.side, opening: record };
    result[key].latest = record;
  }
  for (const record of closing || []) {
    const key = `${record.market}:${record.side}`;
    result[key] ||= { market: record.market, side: record.side, opening: null, latest: null };
    result[key].closing = record;
  }
  return Object.values(result);
}

export async function readGameHistory(client, { season, away, home }) {
  const gameKey = `${away}@${home}`;
  const [history, closing] = await Promise.all([
    client.from(HISTORY_TABLE).select("market,side,line,best_decimal,best_book,median_decimal,books,captured_at,kickoff")
      .eq("season", season).eq("game_key", gameKey),
    client.from(CLOSING_TABLE).select("market,side,line,best_decimal,best_book,median_decimal,books,captured_at,minutes_before,kickoff")
      .eq("season", season).eq("game_key", gameKey),
  ]);
  if (history.error || closing.error) throw new Error("PRICE_HISTORY_READ_FAILED");
  return lineMovement(history.data, closing.data);
}

// Did a bet beat the closing price? Head to head compares the middle closing price; a line or
// total compares the line first (half a point or more), then the price on the same line.
export function closingComparison(bet, close) {
  if (!close || !(Number(bet?.decimalOdds) > 1) || !(close.median_decimal > 1)) return null;
  const decimal = Number(bet.decimalOdds);
  if (close.market !== "moneyline" && Number.isFinite(Number(bet.line)) && close.line !== null && Number(bet.line) !== close.line) {
    // A higher number is better for the bettor on a line (+3.5 beats +2.5) and on an Under;
    // lower is better on an Over.
    const better = close.side === "over" ? Number(bet.line) < close.line : Number(bet.line) > close.line;
    return { beat: better, kind: "line", betLine: Number(bet.line), closeLine: close.line };
  }
  return { beat: decimal > close.median_decimal, kind: "price", betPrice: decimal, closePrice: close.median_decimal,
    difference: Math.round((decimal / close.median_decimal - 1) * 1000) / 1000 };
}
