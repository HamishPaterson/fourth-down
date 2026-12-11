// Tentative-pick updates, run by Vercel's own crons (vercel.json, action=late-news-refresh).
//
// All of a week's picks lock together, 10 am Thursday Brisbane (src/services/pickStatus.js). Until
// then each pick is re-run with current team news and the new prediction replaces it; after the lock
// these runs change nothing until the next week's picks are out. Crons fire in
// two hours of each day (Brisbane noon and 1 am, Hobby fires anywhere in the hour). Lock morning
// (Thursday 6–11am Brisbane) is left to the lock-day refresh. Each call re-runs every due game, three at
// a time, until its time budget is spent (predictionRefresh.js); a game is re-run at most every two hours.
import process from "node:process";
import { runRefreshBatches } from "./lockDayRefresh.js";

export const LATE_NEWS_REFRESH_BODY = Object.freeze({ dryRun: false, injuryRefresh: true });

// Every day except lock morning: Wednesday 20:00 to Thursday 01:00 UTC.
export function inLateNewsWindow(now) {
  const day = now.getUTCDay(), hour = now.getUTCHours();
  if (day === 3 && hour >= 20) return false;
  if (day === 4 && hour < 1) return false;
  return true;
}

export async function runLateNewsRefresh({ refresh, secret = process.env.CRON_SECRET, now = new Date(), clock = Date.now,
  budgetMs, maxBatches } = {}) {
  if (!inLateNewsWindow(now)) return { status: "skipped", reason: "lock morning is left to the lock-day refresh" };
  return runRefreshBatches({ refresh, secret, body: LATE_NEWS_REFRESH_BODY, clock, budgetMs, maxBatches });
}
