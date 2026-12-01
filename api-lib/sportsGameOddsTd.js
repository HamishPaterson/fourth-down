// SportsGameOdds: whole-game Anytime TD ("Yes") prices only, pulled at most once a day and
// saved as the `player_anytime_td` odds snapshot. Pages and prediction refreshes read that
// saved copy; nothing in the browser or the model calls SportsGameOdds directly.
//
// Rows are written in the same shape as SharpAPI snapshot rows so the existing event
// builder and quote validation treat them exactly like any other bookmaker price. When
// odds are read back, each row is moved onto the matching SharpAPI game (same teams,
// kickoff within 12 hours) so the model's Anytime TD pick finds its price on that game.
//
// Off unless SPORTSGAMEODDS_TD_ENABLED=true. SPORTSGAMEODDS_API_KEY is server-only.

export const SGO_PROVIDER = "SportsGameOdds";
export const SGO_TD_MARKET = "player_anytime_td";
export const SGO_EVENTS_URL = "https://api.sportsgameodds.com/v2/events";
export const SGO_TD_ODD_ID = "touchdowns-PLAYER_ID-game-yn-yes";
// One pull a day: a second request inside this window is skipped without calling the API.
export const SGO_MIN_REFRESH_GAP_MS = 20 * 60 * 60 * 1000;
const MAX_PAGES = 4;
const PAGE_LIMIT = 50;
const MATCH_WINDOW_MS = 12 * 60 * 60 * 1000;

export function sgoTdEnabled(env = process.env) {
  return String(env.SPORTSGAMEODDS_TD_ENABLED || "").trim().toLowerCase() === "true";
}

export function sgoTdApiKey(env = process.env) {
  return String(env.SPORTSGAMEODDS_API_KEY || "").trim() || null;
}

const BOOK_NAMES = {
  fanduel: "FanDuel", draftkings: "DraftKings", betmgm: "BetMGM", caesars: "Caesars",
  espnbet: "ESPN BET", bovada: "Bovada", unibet: "Unibet", pointsbet: "PointsBet", williamhill: "William Hill",
};

function americanNumber(value) {
  const number = Number(String(value ?? "").replace(/^\+/, ""));
  return Number.isFinite(number) && Math.abs(number) >= 100 ? Math.round(number) : null;
}

// One SportsGameOdds event -> SharpAPI-shaped rows (one per player per bookmaker).
export function sgoEventToRows(event, { fetchedAt } = {}) {
  if (!event?.eventID || event.status?.started || event.status?.cancelled || event.status?.ended) return [];
  const away = event.teams?.away?.names?.long, home = event.teams?.home?.names?.long;
  const startsAt = event.status?.startsAt;
  if (!away || !home || !Number.isFinite(Date.parse(startsAt))) return [];
  const rows = [];
  for (const odd of Object.values(event.odds || {})) {
    if (!/^touchdowns-.+-game-yn-yes$/.test(odd?.oddID || "") || odd.started || odd.ended || odd.cancelled) continue;
    const player = event.players?.[odd.playerID];
    if (!player?.name) continue;
    for (const [book, quote] of Object.entries(odd.byBookmaker || {})) {
      const american = americanNumber(quote?.odds);
      if (quote?.available === false || american === null) continue;
      rows.push({
        id: `sgo:${event.eventID}:${odd.playerID}:${book}`,
        provider: SGO_PROVIDER,
        event_id: `sgo:${event.eventID}`,
        sgo_event_id: event.eventID,
        away_team: away,
        home_team: home,
        event_start_time: new Date(startsAt).toISOString(),
        market_type: SGO_TD_MARKET,
        market_name: "Anytime Touchdown Scorer",
        sportsbook: book,
        sportsbook_name: BOOK_NAMES[book] || book,
        player_name: player.name,
        player_id: odd.playerID,
        player_team: player.teamID || null,
        selection_type: "yes",
        odds_american: american,
        fair_odds_american: americanNumber(odd.fairOdds),
        is_live: false,
        is_active: true,
        is_main_line: true,
        is_alternate_line: false,
        timestamp: quote.lastUpdatedAt || fetchedAt || null,
      });
    }
  }
  return rows;
}

// Pulls this week's not-yet-started NFL games, Anytime TD only. Returns rows plus a count
// of SportsGameOdds objects (one per game) so usage stays visible.
export async function fetchSgoAnytimeTdRows({ apiKey, fetchImpl = fetch, now = new Date(), weekEnd }) {
  const rows = [];
  let cursor = null, pages = 0, objects = 0;
  do {
    const url = new URL(SGO_EVENTS_URL);
    url.search = new URLSearchParams({
      leagueID: "NFL", oddsAvailable: "true", oddID: SGO_TD_ODD_ID, limit: String(PAGE_LIMIT),
      startsAfter: now.toISOString(), ...(weekEnd ? { startsBefore: new Date(weekEnd).toISOString() } : {}),
      ...(cursor ? { cursor } : {}),
    });
    const response = await fetchImpl(url, { headers: { "x-api-key": apiKey, Accept: "application/json" } });
    pages += 1;
    if (response.status === 429) {
      const error = new Error("SportsGameOdds rate limit reached");
      error.status = 429;
      error.retryAfterSeconds = Number(response.headers?.get?.("retry-after")) || null;
      throw error;
    }
    if (!response.ok) {
      const error = new Error(`SportsGameOdds request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    const body = await response.json();
    const events = Array.isArray(body?.data) ? body.data : [];
    objects += events.length;
    const fetchedAt = now.toISOString();
    for (const event of events) {
      if (weekEnd && Date.parse(event?.status?.startsAt) >= weekEnd) continue;
      rows.push(...sgoEventToRows(event, { fetchedAt }));
    }
    cursor = body?.nextCursor || null;
  } while (cursor && pages < MAX_PAGES);
  return { rows, pages, objects };
}

// Moves SportsGameOdds rows onto the SharpAPI event for the same game, so one game has
// one event. Games SharpAPI doesn't have keep their own id.
export function attachSgoRowsToEvents(sgoRows, otherRows, resolveTeamCode) {
  const events = new Map();
  for (const row of otherRows || []) {
    if (!row?.event_id || events.has(row.event_id)) continue;
    const away = resolveTeamCode(row.away_team), home = resolveTeamCode(row.home_team);
    const kickoff = Date.parse(row.event_start_time);
    if (away && home && Number.isFinite(kickoff)) events.set(row.event_id, { away, home, kickoff });
  }
  const cache = new Map();
  return (sgoRows || []).map((row) => {
    if (!cache.has(row.event_id)) {
      const away = resolveTeamCode(row.away_team), home = resolveTeamCode(row.home_team);
      const kickoff = Date.parse(row.event_start_time);
      const match = [...events.entries()].find(([, game]) => game.away === away && game.home === home &&
        Math.abs(game.kickoff - kickoff) <= MATCH_WINDOW_MS);
      cache.set(row.event_id, match ? match[0] : row.event_id);
    }
    const eventId = cache.get(row.event_id);
    return eventId === row.event_id ? row : { ...row, event_id: eventId };
  });
}
