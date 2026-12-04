// Game-window weather for the app, fetched here rather than by each phone: one forecast per game,
// shared by every visitor, so the device only shows what the server sends.
// GET /api/nfl/game-stats?action=weather&games=[{"home":"KC","kickoff":"2026-12-04T01:15:00Z","venue":"..."}]
import { getStadiumWeather } from "../src/services/weatherApi.js";
import { MINUTE, providerCache } from "./serverCache.js";

// Forecasts change slowly; half an hour keeps them current without asking the provider per visit.
export const WEATHER_CACHE_MS = 30 * MINUTE;
const MAX_GAMES = 16;

export function parseWeatherGames(raw) {
  let list;
  try { list = JSON.parse(String(raw || "")); } catch { return null; }
  if (!Array.isArray(list) || !list.length || list.length > MAX_GAMES) return null;
  const games = [];
  for (const item of list) {
    const home = String(item?.home || "").trim().toUpperCase();
    const time = Date.parse(String(item?.kickoff || ""));
    const venue = item?.venue == null ? "" : String(item.venue).trim();
    if (!/^[A-Z]{2,3}$/.test(home) || !Number.isFinite(time) || venue.length > 120) return null;
    games.push({ home, kickoff: new Date(time).toISOString(), venue });
  }
  return games;
}

export function weatherCacheKey(game) {
  return `weather:${game.home}:${game.kickoff}:${game.venue}`;
}

export async function loadGameWeather(game, { weather = getStadiumWeather, cache = providerCache } = {}) {
  try {
    return await cache(weatherCacheKey(game), WEATHER_CACHE_MS, async () => {
      const result = await weather(game.home, game.kickoff, undefined, game.venue || undefined);
      // An unavailable forecast is reported but not kept, so the next visitor tries again.
      if (!result || result.weatherAvailable === false) throw Object.assign(new Error("Weather unavailable"), { weather: result || null });
      return result;
    });
  } catch (error) {
    return error?.weather ?? null;
  }
}

export async function handleGameWeather(req, res, deps = {}) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const games = parseWeatherGames(req.query?.games);
  if (!games) return res.status(400).json({ error: "Invalid games" });
  const weather = await Promise.all(games.map((game) => loadGameWeather(game, deps)));
  return res.status(200).json({ weather });
}
