import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServerCache } from "./serverCache.js";
import { handleGameWeather, parseWeatherGames, weatherCacheKey } from "./gameWeather.js";

const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const games = (list) => ({ method: "GET", query: { action: "weather", games: JSON.stringify(list) } });
const KC = { home: "KC", kickoff: "2026-12-07T18:00:00Z", venue: "GEHA Field at Arrowhead Stadium" };

test("weather for the week's games comes back in one answer, in the same order", async () => {
  const calls = [];
  const weather = async (home, kickoff, signal, venue) => { calls.push([home, kickoff, venue]); return { weatherAvailable: true, home }; };
  const response = res();
  await handleGameWeather(games([KC, { home: "lar", kickoff: "2026-12-04T01:15:00Z" }]), response,
    { weather, cache: createServerCache() });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.weather.map((w) => w.home), ["KC", "LAR"]);
  assert.deepEqual(calls[1], ["LAR", "2026-12-04T01:15:00.000Z", undefined]);
});

test("each forecast is fetched once and shared by every visitor", async () => {
  const cache = createServerCache();
  let calls = 0;
  const weather = async () => { calls += 1; return { weatherAvailable: true }; };
  await handleGameWeather(games([KC]), res(), { weather, cache });
  await handleGameWeather(games([KC]), res(), { weather, cache });
  assert.equal(calls, 1);
});

test("an unavailable forecast is reported but not kept, so the next visitor tries again", async () => {
  const cache = createServerCache();
  let calls = 0;
  const weather = async () => { calls += 1; return { weatherAvailable: false, fallbackReason: "down" }; };
  const first = res();
  await handleGameWeather(games([KC]), first, { weather, cache });
  assert.equal(first.body.weather[0].fallbackReason, "down");
  await handleGameWeather(games([KC]), res(), { weather, cache });
  assert.equal(calls, 2);
});

test("only a short, well-formed list of games is accepted", () => {
  assert.equal(parseWeatherGames("not json"), null);
  assert.equal(parseWeatherGames("[]"), null);
  assert.equal(parseWeatherGames(JSON.stringify([{ home: "KC;DROP", kickoff: KC.kickoff }])), null);
  assert.equal(parseWeatherGames(JSON.stringify([{ home: "KC", kickoff: "soon" }])), null);
  assert.equal(parseWeatherGames(JSON.stringify(Array.from({ length: 17 }, () => KC))), null);
  assert.notEqual(weatherCacheKey(parseWeatherGames(JSON.stringify([KC]))[0]),
    weatherCacheKey(parseWeatherGames(JSON.stringify([{ ...KC, kickoff: "2026-12-14T18:00:00Z" }]))[0]));
});

test("the app's pages ask the server for weather, never the weather provider", () => {
  for (const file of ["../src/pages/Predictions.jsx", "../src/pages/Matchup.jsx"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(source, /getStadiumWeather[^\n]*from "\.\.\/services\/weatherApi\.js"/);
    assert.doesNotMatch(source, /open-meteo/);
  }
  const client = readFileSync(new URL("../src/services/serverWeather.js", import.meta.url), "utf8");
  assert.match(client, /\/api\/nfl\/game-stats\?action=weather/);
});
