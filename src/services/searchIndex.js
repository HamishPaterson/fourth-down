// The Teams page search: the list comes from the server once per visit (teams, head coaches,
// stadiums and rostered players), and typing only filters it on the device.
import { apiFetch as fetch } from "./supabaseAuth.js";

let request = null;

export function loadSearchIndex() {
  request ||= fetch("/api/nfl/sleeper-players?search=index", { headers: { Accept: "application/json" } })
    .then((response) => {
      if (!response.ok) throw new Error(`Search list unavailable (${response.status})`);
      return response.json();
    })
    .catch((error) => { request = null; throw error; });
  return request;
}

export function normaliseSearch(value) {
  return String(value || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

// Every word typed must appear in the entry; entries that start with the search come first.
function matches(text, query) {
  const value = normaliseSearch(text);
  return query.split(" ").every((word) => value.includes(word));
}
const rank = (text, query) => (normaliseSearch(text).startsWith(query) ? 0 : 1);

export const MAX_PLAYER_RESULTS = 25;

export function searchEverything(index, rawQuery) {
  const query = normaliseSearch(rawQuery);
  const empty = { teams: [], coaches: [], stadiums: [], players: [], morePlayers: 0 };
  if (query.length < 2 || !index) return empty;
  const teams = index.teams || [];
  const byRank = (key) => (a, b) => rank(a[key], query) - rank(b[key], query) || a[key].localeCompare(b[key]);

  const stadiums = new Map();
  for (const team of teams) {
    if (!team.stadium || !matches(team.stadium, query)) continue;
    const entry = stadiums.get(team.stadium) || { name: team.stadium, teams: [] };
    entry.teams.push(team.code);
    stadiums.set(team.stadium, entry);
  }
  const players = (index.players || []).filter((player) => matches(player.name, query)).sort(byRank("name"));
  return {
    teams: teams.filter((team) => matches(`${team.name} ${team.code}`, query)).sort(byRank("name")),
    coaches: teams.filter((team) => team.coach && matches(team.coach, query)).sort(byRank("coach")),
    stadiums: [...stadiums.values()].sort(byRank("name")),
    players: players.slice(0, MAX_PLAYER_RESULTS),
    morePlayers: Math.max(0, players.length - MAX_PLAYER_RESULTS),
  };
}
