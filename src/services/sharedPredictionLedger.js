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

// The Predictions page's copy of a week: small list rows, worked out by the server. have: the
// fingerprint of the copy this device already holds; if it is still current the server answers
// { unchanged: true } and nothing is downloaded.
//
// A read that fails because the server was busy is tried again by itself, so nobody has to reopen
// the page. Being signed out or refused is reported at once, as is leaving the page.
const RETRY_AFTER_MS = [2000, 6000];
export async function fetchWeekDisplayView(options = {}) {
  const { signal, retryAfterMs = RETRY_AFTER_MS } = options;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await requestWeekDisplayView(options);
    } catch (error) {
      if (!error?.serverBusy || attempt >= retryAfterMs.length || signal?.aborted) throw error;
      await new Promise((resolve) => { setTimeout(resolve, retryAfterMs[attempt]); });
      if (signal?.aborted) throw new DOMException("The page was left", "AbortError");
    }
  }
}

async function requestWeekDisplayView({ season, week, have = null, signal } = {}) {
  const params = new URLSearchParams({ season: String(season), week: String(week), bets: "display" });
  if (have) params.set("have", have);
  const response = await fetch(`${ENDPOINT}&${params.toString()}`, {
    signal, cache: "no-store", headers: { Accept: "application/json" },
  });
  // A server that ran out of time may answer with a plain page rather than JSON.
  const body = response.ok ? await readJson(response) : await readJson(response).catch(() => null);
  if (!response.ok) throw Object.assign(new Error(body?.error || `Predictions request failed (${response.status})`), { serverBusy: response.status >= 500 });
  if (body?.unchanged === true) return { unchanged: true, hash: body.hash || have, rows: null };
  const rows = Array.isArray(body?.snapshots) ? body.snapshots.map((row) => ({ ...row, shared: true })) : [];
  return { unchanged: false, hash: typeof body?.hash === "string" ? body.hash : null, rows };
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

