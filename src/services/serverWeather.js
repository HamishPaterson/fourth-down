// Weather for games, from the app's server (which fetches and shares each forecast) rather than
// from the weather provider directly: the device only shows what the server sends.
import { apiFetch as fetch } from "./supabaseAuth.js";

const ENDPOINT = "/api/nfl/game-stats?action=weather";

function weatherRequest(game) {
  return { home: String(game.home || "").toUpperCase(), kickoff: game.kickoff, venue: game.venue || "" };
}

// One request for many games; the answer is in the same order, null where none is available.
export async function getGamesWeather(games, signal) {
  if (!games?.length) return [];
  const params = new URLSearchParams({ games: JSON.stringify(games.map(weatherRequest)) });
  const response = await fetch(`${ENDPOINT}&${params.toString()}`, {
    signal, cache: "no-store", headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error(`Weather request failed (${response.status})`);
  const body = await response.json();
  return Array.isArray(body?.weather) ? body.weather : games.map(() => null);
}

export async function getStadiumWeather(home, kickoff, signal, venue) {
  const [weather] = await getGamesWeather([{ home, kickoff, venue }], signal);
  return weather ?? null;
}
