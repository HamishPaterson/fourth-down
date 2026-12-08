// ESPN's league-wide NFL injury report: one request for all 32 teams, carrying game status
// (Out, Doubtful, Questionable, Injured Reserve, or Active once a player comes off the report)
// and when it last changed. Sleeper's injury status lags it for some players and lists nothing
// for many, so the Sleeper player list is overlaid with it (applyEspnInjuries): ESPN's status is
// used when Sleeper has none or ESPN's entry is newer than Sleeper's latest news on the player.
// Matched by ESPN id first, then by team and name (most rookies have no ESPN id in Sleeper).
// Shared by every server instance for 30 minutes; a failed download is not kept.
import { MINUTE, providerCache } from "./serverCache.js";

export const ESPN_INJURIES_URL = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/injuries";
export const ESPN_INJURIES_TTL_MS = 30 * MINUTE;

const STATUS = new Map([
  ["out", "Out"],
  ["doubtful", "Doubtful"],
  ["questionable", "Questionable"],
  ["injured reserve", "IR"],
  ["suspension", "Sus"],
  ["suspended", "Sus"],
  ["physically unable to perform", "PUP"],
  ["active", null],
]);

const TEAM_ALIASES = { WSH: "WAS", JAC: "JAX", LA: "LAR" };

// Returns { entries: [{ espnId, team, name, status, date, returnDate }], fetchedAt }.
export function loadEspnInjuries({ fetchImpl = globalThis.fetch, cache = providerCache, now = () => new Date() } = {}) {
  return cache("espn-injuries:v1", ESPN_INJURIES_TTL_MS, async () => {
    const response = await fetchImpl(ESPN_INJURIES_URL, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`ESPN injuries returned HTTP ${response.status}`);
    return { entries: parseEspnInjuries(await response.json()), fetchedAt: now().toISOString() };
  });
}

export function parseEspnInjuries(body) {
  if (!Array.isArray(body?.injuries) || body.injuries.length < 28) {
    throw new Error("ESPN injuries returned an incomplete report");
  }
  const entries = [];
  for (const block of body.injuries) {
    for (const item of block?.injuries || []) {
      const athlete = item?.athlete || {};
      const statusText = String(item?.status || "").trim().toLowerCase();
      if (!STATUS.has(statusText)) continue;
      const team = teamCode(athlete.team?.abbreviation);
      const name = nameKey(athlete.firstName, athlete.lastName) || nameKey(athlete.displayName);
      const date = Date.parse(item?.date || "");
      if (!team || !name || !Number.isFinite(date)) continue;
      entries.push({
        espnId: espnIdOf(athlete),
        team,
        name,
        status: STATUS.get(statusText),
        date: new Date(date).toISOString(),
        returnDate: item?.details?.returnDate || null,
      });
    }
  }
  return entries;
}

// players: { [sleeperId]: sleeperPlayer }. Returns a new object; unchanged players are the same
// objects. Changed players carry injury_source "espn" and injury_report_date.
export function applyEspnInjuries(players, entries) {
  if (!Array.isArray(entries) || !entries.length) return players;
  const byId = new Map(), byName = new Map();
  for (const entry of entries) {
    if (entry.espnId) byId.set(entry.espnId, entry);
    const key = `${entry.team}:${entry.name}`;
    // Two listed players with one name on one team can't be told apart by name.
    byName.set(key, byName.has(key) ? false : entry);
  }
  const result = {};
  for (const [id, player] of Object.entries(players)) {
    const team = teamCode(player?.team);
    const entry = (player?.espn_id && byId.get(String(player.espn_id)))
      || byName.get(`${team}:${nameKey(player?.first_name, player?.last_name) || nameKey(player?.full_name)}`)
      || null;
    result[id] = entry && entry.team === team ? overlay(player, entry) : player;
  }
  return result;
}

function overlay(player, entry) {
  const sleeperNews = Number(player.news_updated) || 0;
  const espnTime = Date.parse(entry.date);
  const sleeperStatus = player.injury_status || null;
  const espnNewer = espnTime > sleeperNews;
  if (!espnNewer && sleeperStatus) return player;
  if (!espnNewer && !entry.status) return player;
  if ((entry.status || null) === sleeperStatus) return player;
  return { ...player, injury_status: entry.status, injury_source: "espn", injury_report_date: entry.date };
}

function espnIdOf(athlete) {
  for (const link of athlete?.links || []) {
    const id = String(link?.href || "").match(/\/id\/(\d+)/)?.[1];
    if (id) return id;
  }
  return null;
}

function teamCode(value) {
  const code = String(value || "").trim().toUpperCase();
  return TEAM_ALIASES[code] || code || null;
}

export function nameKey(...parts) {
  const text = parts.filter(Boolean).join(" ").toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "")
    .replace(/[^a-z]/g, "");
  return text || null;
}
