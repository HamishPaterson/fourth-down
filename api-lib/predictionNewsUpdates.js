// Late team news, kept beside a saved pick and never in place of it (owner decision, 8 Dec 2026).
//
// After the Multi locks, the NFL's later injury reports (Friday's final designations, quarterback
// calls, a closer weather forecast) can change what the model would say. The saved prediction is
// never changed: the late run (predictionRefresh.js, injuryRefresh) re-runs the game with current
// team news and stores what the model now thinks here, one row per game, with the key players
// whose status changed. The Predictions and Matchup pages show it as a separate update; grading
// and the record stay on the saved pick.
export const NEWS_UPDATES_TABLE = "prediction_news_updates";

const key = (away, home) => `${away}:${home}`;
const num = (value) => (value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value));

export function weatherSummary(snapshot) {
  const weather = snapshot?.dataQuality?.weather || snapshot?.weather || null;
  if (!weather || typeof weather !== "object") return null;
  const pick = (...names) => { for (const name of names) if (num(weather[name]) !== null) return num(weather[name]); return null; };
  return {
    dome: weather.dome === true,
    available: weather.weatherAvailable !== false,
    temperature: pick("temperature", "temperatureC"),
    windSpeed: pick("windSpeed", "windSpeedKmh"),
    precipitation: pick("precipitationProbability"),
  };
}

// existing: the saved prediction. snapshot: the late re-run (never saved as a prediction).
export async function buildNewsUpdate(existing, snapshot, now) {
  const { personnelViewChanges } = await import("../src/services/teamNewsChanges.js");
  const changes = [
    ...personnelViewChanges(existing.personnelViews?.away, snapshot.personnelViews?.away),
    ...personnelViewChanges(existing.personnelViews?.home, snapshot.personnelViews?.home),
  ];
  const before = weatherSummary(existing), after = weatherSummary(snapshot);
  return {
    season: existing.season,
    week: existing.week,
    away_code: existing.awayCode,
    home_code: existing.homeCode,
    kickoff: existing.kickoff,
    base_generated_at: existing.generatedAt,
    generated_at: now.toISOString(),
    payload: {
      awayWinProbability: num(snapshot.fourthDownAwayWinProbability),
      homeWinProbability: num(snapshot.fourthDownHomeWinProbability),
      awayScore: num(snapshot.fourthDownAwayScore),
      homeScore: num(snapshot.fourthDownHomeScore),
      pick: snapshot.fourthDownPick || null,
      savedPick: existing.fourthDownPick || null,
      savedAwayWinProbability: num(existing.fourthDownAwayWinProbability),
      savedHomeWinProbability: num(existing.fourthDownHomeWinProbability),
      changes,
      weather: { before, after },
    },
  };
}

// Map of "AWAY:HOME" to the stored row for one week. Missing table = the SQL hasn't been run yet.
export async function readNewsUpdates(client, season, week) {
  const { data, error } = await client.from(NEWS_UPDATES_TABLE).select("*").eq("season", season).eq("week", week);
  if (error) throw Object.assign(new Error(`Reading late team news failed: ${error.message}`), { newsUpdatesUnavailable: true });
  return new Map((data || []).map((row) => [key(row.away_code, row.home_code), row]));
}

export async function saveNewsUpdates(client, rows) {
  if (!rows.length) return;
  const { error } = await client.from(NEWS_UPDATES_TABLE).upsert(rows, { onConflict: "season,week,away_code,home_code" });
  if (error) throw new Error(`Saving late team news failed: ${error.message}`);
  const { afterPredictionWrite } = await import("../api/nfl/game-stats.js");
  afterPredictionWrite(client, rows[0].season, rows[0].week);
}

// What the pages are given: only an update that says something (a key player's status changed,
// or the model now leans the other way), and only for its own saved pick.
export function displayNewsUpdate(row, snapshot) {
  if (!row?.payload) return null;
  if (Date.parse(row.base_generated_at) !== Date.parse(snapshot?.generatedAt)) return null;
  const update = row.payload;
  const pickChanged = Boolean(update.pick && update.savedPick && update.pick !== update.savedPick);
  const weatherChanged = weatherMoved(update.weather?.before, update.weather?.after);
  if (!update.changes?.length && !pickChanged && !weatherChanged) return null;
  return { ...update, pickChanged, weatherChanged, checkedAt: row.generated_at };
}

// A forecast worth mentioning: wind or rain moved enough to matter for scoring, or one appeared.
export function weatherMoved(before, after) {
  if (!after || after.dome || !after.available) return false;
  if (!before || !before.available) return after.windSpeed !== null || after.precipitation !== null;
  const wind = before.windSpeed !== null && after.windSpeed !== null && Math.abs(after.windSpeed - before.windSpeed) >= 10;
  const rain = before.precipitation !== null && after.precipitation !== null && Math.abs(after.precipitation - before.precipitation) >= 30;
  return wind || rain;
}
