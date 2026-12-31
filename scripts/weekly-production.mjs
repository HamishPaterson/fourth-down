// Weekly production sequence, run after the week's data is deployed:
//   1. refresh every odds market within the provider's 12 calls a minute
//   2. refresh authoritative predictions until complete
//   3. report the proposed Weekly Multi
// On lock morning or later, with no Multi yet, it also locks it: the lock crons may already have passed.
import path from "node:path";
import { appendFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { getCalendarWeek } from "../src/services/weekLifecycle.js";
import { inLockDayWindow } from "../api-lib/lockDayRefresh.js";

export const MARKETS = ["moneyline", "total_points", "point_spread", "player_reception_yds", "player_receptions",
  "player_rush_yds", "player_pass_yds", "player_rush_attempts", "player_rush_reception_yds", "player_pass_tds",
  "player_pass_attempts", "player_completions"];
const MINUTE = 62000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createClient({ base, secret, fetchImpl = fetch }) {
  if (!secret) throw new Error("CRON_SECRET is required");
  return async (route, { method = "GET", body, timeout = 90000 } = {}) => {
    let response;
    try {
      response = await fetchImpl(base + route, { method, redirect: "error", signal: AbortSignal.timeout(timeout),
        headers: { authorization: `Bearer ${secret}`, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch (error) { return { status: 0, body: { error: error?.name === "TimeoutError" ? "timeout" : "transport failure" } }; }
    const text = await response.text();
    try { return { status: response.status, body: JSON.parse(text) }; }
    catch { return { status: response.status, body: { error: "non-JSON response" } }; }
  };
}

export async function refreshMarket(call, market, { sleep = pause, log = () => {}, attempts = 4 } = {}) {
  let resume = "", result;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const { status, body } = await call(`/api/nfl/odds?refreshMarket=${market}${resume}`);
    result = { market, status: body?.status || body?.error || `HTTP ${status}`, rows: body?.rowCount ?? 0, games: body?.gameCount };
    log(JSON.stringify(result));
    if (status === 401 || status === 403) throw new Error("Production rejected the job credentials");
    if (["ok", "empty"].includes(result.status)) return result;
    if (attempt === attempts) return result;
    resume = result.status === "partial" && body.nextOffset ? `&resumeOffset=${body.nextOffset}` : "";
    await sleep(Math.max(MINUTE, ((Number(body?.retryAfterSeconds) || 0) + 2) * 1000));
  }
  return result;
}

export async function refreshOdds(call, { sleep = pause, log = () => {}, markets = MARKETS } = {}) {
  const results = [];
  for (const [index, market] of markets.entries()) {
    if (index) await sleep(MINUTE);
    results.push(await refreshMarket(call, market, { sleep, log }));
  }
  // Without moneylines no bet can be priced, so continuing would only publish bad data.
  if (results.find((row) => row.market === "moneyline")?.status !== "ok") throw new Error("Moneyline odds are unavailable");
  return results;
}

// injuryRefresh: the weekend run after the NFL's final injury reports (late-injury-refresh.yml).
export async function refreshPredictions(call, week, { sleep = pause, log = () => {}, maxCalls = 40, maxFailures = 6, injuryRefresh = false } = {}) {
  let failures = 0;
  const flags = [];
  for (let index = 0; index < maxCalls; index += 1) {
    const { status, body } = await call("/api/nfl/game-stats?action=refresh-predictions",
      { method: "POST", body: injuryRefresh ? { dryRun: false, injuryRefresh: true } : { dryRun: false, prepareWeeklyLock: true } });
    if (status === 401 || status === 403) throw new Error("Production rejected the job credentials");
    if (status !== 200) {
      failures += 1;
      log(`refresh failed (${failures}/${maxFailures}): ${status} ${body?.reason || body?.error}`);
      if (failures >= maxFailures) throw new Error(`Prediction refresh did not complete: ${body?.reason || body?.error}`);
      // The schedule provider allows 5 calls a minute across every server; wait out a full window.
      await sleep(/BALLDONTLIE/.test(String(body?.reason || body?.error)) ? MINUTE : 20000);
      continue;
    }
    failures = 0;
    if (body.week !== week) throw new Error(`Production is on Week ${body.week}, expected Week ${week}`);
    log(`processed ${body.processed}, remaining ${body.remaining}`);
    flags.push(...(body.thinSampleFlags || []));
    if (body.complete) return { ...body, thinSampleFlags: flags };
  }
  throw new Error("Prediction refresh did not complete");
}

export async function proposeMulti(call) {
  const { status, body } = await call("/api/weekly-multi/prepare?dryRun=1");
  if (status !== 200) return { status: "unavailable", detail: body?.error || `HTTP ${status}` };
  if (body.status === "already locked") return { status: "already locked" };
  const readiness = body.readiness || {};
  return { status: body.status, blocking: readiness.blockingReasons || [],
    legs: (readiness.selection?.legs || []).map((leg) => ({ game: `${leg.awayCode} at ${leg.homeCode}`, pick: `${leg.selection} (${leg.market})`,
      odds: leg.decimalOdds, chance: leg.tempered?.probability ?? null })) };
}

// A run that finishes on lock day locks the Multi itself: on 31 Dec 2026 the picks were ready at 9:59 am,
// after the last lock cron, and the week had none. The server still applies every lock check, never
// locks before 8 am on lock morning and never replaces a locked Multi.
export async function lockMulti(call) {
  const { status, body } = await call("/api/weekly-multi/lock");
  if (status !== 200) return { status: "failed", detail: body?.error || `HTTP ${status}` };
  if (body.status === "not ready") return { status: body.reason === "BEFORE_LOCK_TIME" ? "before lock time" : "not ready",
    detail: [...(body.readiness?.blockingReasons || []), body.reason].filter(Boolean).join(", ") };
  return { status: body.status, detail: `${body.record?.legs?.length ?? 0} legs` };
}

// Picks that lean on a thin-sample input (api-lib/thinSampleFlags.js), for the owner to look at.
export function thinSampleSection(flags = []) {
  if (!flags.length) return "**Thin-sample check:** no pick leans on a thin-sample input.";
  return ["**Thin-sample check:** look at these picks before they go out.", "", "| Game | Pick | Input | Points (home margin) | Changes the pick | Detail |", "|---|---|---|---|---|---|",
    ...flags.map((flag) => `| ${flag.game} | ${flag.pick} | ${flag.input} | ${flag.points >= 0 ? "+" : ""}${flag.points} | ${flag.flipsPick ? "Yes" : "No"} | ${String(flag.detail).replace(/\|/g, "/")} |`)].join("\n");
}

function warnThinSamples(flags = []) {
  for (const flag of flags) {
    console.log(`::warning title=Thin-sample pick: ${flag.game}::${flag.input}, ${flag.points >= 0 ? "+" : ""}${flag.points} points${flag.flipsPick ? ", changes the pick" : ""}. ${flag.detail}`);
  }
}

// From Week 2 through the Super Bowl (Week 22 ends Tuesday 16 February 2027, 5pm Brisbane).
export function inSeason(now) {
  const at = now.getTime();
  return at >= Date.UTC(2026, 8, 15, 7) && at < Date.UTC(2027, 1, 16, 7);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!inSeason(new Date())) { console.log("Outside the 2026 season; nothing to do."); process.exit(0); }
  // Lock morning belongs to the Vercel crons (api-lib/lockDayRefresh.js). A late scheduled GitHub
  // run refreshing odds here would make the predictions older than the odds just before the lock.
  if (process.env.GITHUB_EVENT_NAME === "schedule" && inLockDayWindow(new Date())) {
    console.log("Thursday 7–10 am Brisbane: the lock-morning refresh runs on Vercel; nothing to do.");
    process.exit(0);
  }
  const week = getCalendarWeek(), log = (line) => console.log(new Date().toISOString(), line);
  const call = createClient({ base: process.env.PRODUCTION_URL || "https://fourthdown.fairlinelabs.com.au", secret: process.env.CRON_SECRET });
  if (process.argv.includes("--injury-refresh")) {
    // Odds come from the daily snapshot crons; the locked Multi is never touched.
    const refreshed = await refreshPredictions(call, week, { log, injuryRefresh: true });
    const summary = `## Week ${week} late injury refresh

Complete: every game more than an hour from kickoff now uses the latest injury reports. Started games and the locked Multi were left alone.

${thinSampleSection(refreshed.thinSampleFlags)}`;
    warnThinSamples(refreshed.thinSampleFlags);
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
    process.exit(0);
  }
  const odds = await refreshOdds(call, { log });
  const refreshed = await refreshPredictions(call, week, { log });
  warnThinSamples(refreshed.thinSampleFlags);
  const multi = await proposeMulti(call);
  const locked = await lockMulti(call);
  // An annotation shows on the run page without signing in, so a missing Multi always says why.
  console.log(`::${["failed", "not ready"].includes(locked.status) ? "warning" : "notice"} title=Weekly Multi::${locked.status}: ${locked.detail || ""}`);
  // Push alert that the week's picks are out (sent once; off until VAPID keys are set).
  const alert = await call(`/api/nfl/game-stats?action=send-alert&kind=picks-ready&week=${week}`);
  log(`push alert: ${alert.body?.status || alert.body?.error || alert.status}`);
  const summary = [`## Week ${week} is ready`, "", "| Market | Result | Rows |", "|---|---|---|",
    ...odds.map((row) => `| ${row.market} | ${row.status} | ${row.rows} |`), "", `**Weekly Multi:** ${multi.status} ${(multi.blocking || []).join(", ")}`,
    ...(multi.legs?.length ? ["", "| Game | Pick | Odds | Realistic chance |", "|---|---|---|---|",
      ...multi.legs.map((leg) => `| ${leg.game} | ${leg.pick} | ${leg.odds} | ${leg.chance === null ? "" : Math.round(leg.chance * 100) + "%"} |`),
      "", `Lock: ${locked.status} ${locked.detail || ""}`] : ["", `Lock: ${locked.status} ${locked.detail || ""}`]), "", thinSampleSection(refreshed.thinSampleFlags)].join("\n");
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
}
