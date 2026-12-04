// The Teams page's search list, built on the server: every team, head coach, stadium and rostered
// player in one small answer, so the app searches what the server knows and pulls nothing else.
// GET /api/nfl/sleeper-players?search=index
import { TEAM_INFO, TEAM_NAMES_BY_CODE } from "../data/teamInfo.js";
import { onTeam } from "./officialRosters.js";

const ALIASES = { WAS: "WSH", LA: "LAR", OAK: "LV", SD: "LAC", STL: "LAR", JAC: "JAX" };
const teamCode = (value) => {
  const code = String(value || "").trim().toUpperCase();
  return ALIASES[code] || code;
};

export function buildSearchIndex(sleeperPlayers = {}) {
  const teams = Object.entries(TEAM_NAMES_BY_CODE).map(([code, name]) => ({
    code, name, coach: TEAM_INFO[code]?.headCoach || null, stadium: TEAM_INFO[code]?.homeField || null,
  }));
  const players = [];
  for (const [id, player] of Object.entries(sleeperPlayers || {})) {
    const team = teamCode(player?.team);
    if (!TEAM_NAMES_BY_CODE[team] || !onTeam(team, { playerId: id, ...player })) continue;
    const name = player.full_name || [player.first_name, player.last_name].filter(Boolean).join(" ");
    if (!name) continue;
    players.push({
      id, name, team,
      position: player.position || null,
      number: player.number ?? null,
    });
  }
  players.sort((a, b) => a.name.localeCompare(b.name));
  return { teams, players };
}

export async function handleSearchIndex(res, loadPlayers) {
  try {
    const { players } = await loadPlayers();
    return res.status(200).json(buildSearchIndex(players));
  } catch {
    // Teams, coaches and stadiums are still searchable without the player list.
    return res.status(200).json({ ...buildSearchIndex({}), playersUnavailable: true });
  }
}
