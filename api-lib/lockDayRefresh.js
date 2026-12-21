// Thursday-morning prediction refresh, run by Vercel's own crons (vercel.json, action=lock-day-refresh).
//
// The Multi can only lock on predictions made after the latest odds. On Vercel's Hobby plan a
// cron fires anywhere within its hour, so the order is kept by the hour (Brisbane): the last daily
// odds update in the 6 am hour, this refresh through the 7 am hour (and again at 8), and the lock
// attempts in the 8 am and 9 am hours. This used to be a GitHub Actions run, but GitHub dropped it
// on 3 Dec 2026 and the Multi missed its 8:30 am lock; Vercel has run its crons every day.
//
// Each call refreshes as many games as fit in one function call and stops; several crons a few
// minutes apart carry on where the last stopped. Once every game is current a call does nothing.
// The refresh itself never reprices a locked Multi or a started game (predictionRefresh.js).
import process from "node:process";
import { getLockCycle } from "./weeklyMulti.js";

export const LOCK_DAY_REFRESH_BODY = Object.freeze({ dryRun: false, prepareWeeklyLock: true });
// A new batch only starts this long into the call, so it finishes inside Vercel's 60 seconds.
export const BATCH_START_BUDGET_MS = 25000;

// The three hours before the week's lock key, 7:00 to 10:00 am Brisbane on lock morning: Thursday
// in the regular season (Wednesday 21:00 to Thursday 00:00 UTC), the morning of the first game in
// the playoffs (weeklyMulti.js playoffLockKey).
export const LOCK_DAY_WINDOW_MS = 3 * 60 * 60 * 1000;
export function inLockDayWindow(now) {
  const key = getLockCycle(now).targetLockAt;
  return now.getTime() >= key - LOCK_DAY_WINDOW_MS && now.getTime() < key;
}

async function callRefresh(refresh, secret, body = LOCK_DAY_REFRESH_BODY) {
  const captured = { status: 200, body: null };
  const res = {
    setHeader() {},
    status(code) { captured.status = code; return this; },
    json(body) { captured.body = body; return this; },
  };
  await refresh({ method: "POST", headers: { authorization: `Bearer ${secret}` }, query: {}, body: { ...body } }, res);
  return captured;
}

// refresh: the prediction refresh handler (createPredictionRefreshHandler()).
export async function runLockDayRefresh({ refresh, secret = process.env.CRON_SECRET, now = new Date(),
  clock = Date.now, budgetMs = BATCH_START_BUDGET_MS, maxBatches = 10 } = {}) {
  if (!inLockDayWindow(now)) return { status: "skipped", reason: "outside lock morning, 7–10 am Brisbane" };
  return runRefreshBatches({ refresh, secret, body: LOCK_DAY_REFRESH_BODY, clock, budgetMs, maxBatches });
}

// Calls the refresh again and again until it reports complete, a call fails, or the time budget
// for starting new batches is spent. Shared with the late team-news run (lateNewsRefresh.js).
export async function runRefreshBatches({ refresh, secret = process.env.CRON_SECRET, body,
  clock = Date.now, budgetMs = BATCH_START_BUDGET_MS, maxBatches = 10 } = {}) {
  if (!secret) throw new Error("CRON_SECRET is not configured");
  const started = clock();
  let batches = 0, processed = 0, last = null;
  while (batches < maxBatches) {
    last = await callRefresh(refresh, secret, body);
    batches += 1;
    if (last.status !== 200 || !last.body) {
      return { status: "failed", batches, processed, reason: last.body?.reason || last.body?.error || `HTTP ${last.status}` };
    }
    processed += Number(last.body.processed) || 0;
    if (last.body.complete) return { status: last.body.status === "waiting" ? "waiting" : "complete", week: last.body.week, batches, processed };
    // A game that just failed is left for the next cron rather than asked for again straight away.
    if (last.body.failures?.length) break;
    if (clock() - started >= budgetMs) break;
  }
  return { status: "partial", week: last?.body?.week, batches, processed, remaining: last?.body?.remaining,
    ...(last?.body?.failures?.length ? { failures: last.body.failures } : {}) };
}
