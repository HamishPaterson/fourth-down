// Sleeper's full NFL player list, shared by /api/nfl/sleeper-players and /api/nfl/qb-roster-health
// through the provider cache, so every server instance shares one download (Sleeper asks for at
// most about one a day; this refreshes every 6 hours). The file is ~15 MB, mostly retired and
// free-agent players; both routes only ever use players on a team, so only those are kept
// (about 2,800). Every field of a kept player is kept. Injury status is then brought up to date
// from ESPN's league injury report (api-lib/espnInjuries.js, every 30 minutes); if ESPN can't be
// reached, Sleeper's own status is used as before.
import { HOUR, providerCache } from "./serverCache.js";
import { applyEspnInjuries, loadEspnInjuries } from "./espnInjuries.js";

export const SLEEPER_PLAYERS_URL = "https://api.sleeper.app/v1/players/nfl";
export const SLEEPER_PLAYERS_TTL_MS = 6 * HOUR;

// Returns { players: { [sleeperId]: player }, fetchedAt, injuriesFetchedAt }.
export async function loadSleeperPlayers({ fetchImpl = globalThis.fetch, cache = providerCache, now = () => new Date(),
  injuries = () => loadEspnInjuries({ cache, now }) } = {}) {
  const base = await loadSleeperBase({ fetchImpl, cache, now });
  const report = await Promise.resolve().then(injuries).catch((error) => {
    console.warn("ESPN injury report unavailable; using Sleeper injury status", error?.message || error);
    return null;
  });
  if (!report?.entries?.length) return { ...base, injuriesFetchedAt: null };
  return { players: applyEspnInjuries(base.players, report.entries), fetchedAt: base.fetchedAt,
    injuriesFetchedAt: report.fetchedAt || null };
}

function loadSleeperBase({ fetchImpl, cache, now }) {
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
