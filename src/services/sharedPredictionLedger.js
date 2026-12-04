import { apiFetch as fetch } from "./supabaseAuth.js";

const ENDPOINT = "/api/nfl/game-stats?action=predictions";

export async function fetchSharedPredictionLedger(options = {}) {
  const params = new URLSearchParams();
  if (options.season) params.set("season", String(options.season));
  if (options.week) params.set("week", String(options.week));
  if (options.awayCode && options.homeCode) {
    params.set("away", String(options.awayCode));
    params.set("home", String(options.homeCode));
  }
  if (options.displayBets) params.set("bets", "display");
  if (options.resultsView) params.set("view", "results");
  if (options.historicalGames?.length) params.set("historicalGames", options.historicalGames.join(","));

  const response = await fetch(
    params.size ? `${ENDPOINT}&${params.toString()}` : ENDPOINT,
    {
      signal: options.signal,
      cache: "no-store",
      headers: { Accept: "application/json" },
    }
  );
  const body = await readJson(response);

  if (!response.ok) {
    throw new Error(body?.error || `Shared ledger request failed (${response.status})`);
  }

  return Array.isArray(body?.snapshots) ? body.snapshots : [];
}

// Predictions and results are written by the server alone; the app only reads them.

async function readJson(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Shared ledger returned invalid JSON");
  }
}

