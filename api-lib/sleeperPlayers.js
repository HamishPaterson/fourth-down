// Sleeper's full NFL player list, shared by /api/nfl/sleeper-players and /api/nfl/qb-roster-health
// through the provider cache, so every server instance shares one download (Sleeper asks for at
// most about one a day; this refreshes every 6 hours). The file is ~15 MB, mostly retired and
// free-agent players; both routes only ever use players on a team, so only those are kept
// (about 2,800). Every field of a kept player is kept.
import { HOUR, providerCache } from "./serverCache.js";

export const SLEEPER_PLAYERS_URL = "https://api.sleeper.app/v1/players/nfl";
export const SLEEPER_PLAYERS_TTL_MS = 6 * HOUR;

// Returns { players: { [sleeperId]: player }, fetchedAt }.
export function loadSleeperPlayers({ fetchImpl = globalThis.fetch, cache = providerCache, now = () => new Date() } = {}) {
  return cache("sleeper-players:rostered", SLEEPER_PLAYERS_TTL_MS, async () => {
    const response = await fetchImpl(SLEEPER_PLAYERS_URL, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`Sleeper returned HTTP ${response.status}`);
    const body = await response.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Sleeper returned an invalid player response");
    return { players: rosteredOnly(body), fetchedAt: now().toISOString() };
  });
}

export function rosteredOnly(all) {
  return Object.fromEntries(Object.entries(all).filter(([, player]) => player && typeof player === "object" && player.team));
}
