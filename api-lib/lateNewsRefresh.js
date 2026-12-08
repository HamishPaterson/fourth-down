// Late team news, run by Vercel's own crons (vercel.json, action=late-news-refresh).
//
// After the NFL's final injury reports (Friday afternoon US time for Sunday games, Saturday for
// Monday), each game still more than an hour from kickoff is re-run with current team news and
// the result is stored beside its saved pick (predictionNewsUpdates.js). The saved pick never
// changes. Crons fire in two hours of each day (Brisbane noon and 1 am, Hobby fires anywhere in
// the hour); outside Friday evening to Monday night US time a call does nothing. Each call runs as
// many games as fit and stops; a game is checked at most every two hours.
import process from "node:process";
import { runRefreshBatches } from "./lockDayRefresh.js";

export const LATE_NEWS_REFRESH_BODY = Object.freeze({ dryRun: false, injuryRefresh: true });

// Friday 18:00 UTC (after the Friday report is due) to Tuesday 02:00 UTC (after Monday's kickoff).
export function inLateNewsWindow(now) {
  const day = now.getUTCDay(), hour = now.getUTCHours();
  if (day === 5) return hour >= 18;
  if (day === 6 || day === 0 || day === 1) return true;
  if (day === 2) return hour < 2;
  return false;
}

export async function runLateNewsRefresh({ refresh, secret = process.env.CRON_SECRET, now = new Date(), clock = Date.now,
  budgetMs, maxBatches } = {}) {
  if (!inLateNewsWindow(now)) return { status: "skipped", reason: "outside the weekend team-news window" };
  return runRefreshBatches({ refresh, secret, body: LATE_NEWS_REFRESH_BODY, clock, budgetMs, maxBatches });
}
