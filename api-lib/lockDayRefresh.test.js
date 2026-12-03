import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import process from "node:process";
import { inLockDayWindow, runLockDayRefresh, LOCK_DAY_REFRESH_BODY } from "./lockDayRefresh.js";
import { handleLockDayRefresh } from "../api/nfl/game-stats.js";
import { AUTO_LOCK_LEAD_MS } from "./weeklyMultiPreparation.js";

const THURSDAY_8_03AM_BRISBANE = new Date("2026-12-02T22:03:00Z");

function fakeRefresh(responses) {
  const calls = [];
  const refresh = async (req, res) => {
    calls.push(req);
    const [status, body] = responses[Math.min(calls.length - 1, responses.length - 1)];
    res.setHeader("Cache-Control", "no-store");
    return res.status(status).json(body);
  };
  return { refresh, calls };
}

test("only runs on lock morning, Thursday 7–10 am Brisbane", () => {
  assert.equal(inLockDayWindow(new Date("2026-12-02T20:59:00Z")), false);
  assert.equal(inLockDayWindow(new Date("2026-12-02T21:00:00Z")), true);
  assert.equal(inLockDayWindow(THURSDAY_8_03AM_BRISBANE), true);
  assert.equal(inLockDayWindow(new Date("2026-12-02T23:59:00Z")), true);
  assert.equal(inLockDayWindow(new Date("2026-12-03T00:00:00Z")), false, "the lock key itself");
  assert.equal(inLockDayWindow(new Date("2026-12-09T22:03:00Z")), true, "every week");
  assert.equal(inLockDayWindow(new Date("2026-12-01T22:03:00Z")), false, "Tuesday UTC");
});

test("outside lock morning it does nothing", async () => {
  const { refresh, calls } = fakeRefresh([[200, { complete: true }]]);
  const result = await runLockDayRefresh({ refresh, secret: "s", now: new Date("2026-12-01T22:03:00Z") });
  assert.equal(result.status, "skipped");
  assert.equal(calls.length, 0);
});

test("refreshes batch after batch, as the weekly job did, until every game is current", async () => {
  const { refresh, calls } = fakeRefresh([
    [200, { week: 13, processed: 2, remaining: 12, complete: false }],
    [200, { week: 13, processed: 2, remaining: 10, complete: false }],
    [200, { week: 13, processed: 2, remaining: 0, complete: true }],
  ]);
  const result = await runLockDayRefresh({ refresh, secret: "s", now: THURSDAY_8_03AM_BRISBANE, clock: () => 0 });
  assert.deepEqual(result, { status: "complete", week: 13, batches: 3, processed: 6 });
  for (const req of calls) {
    assert.equal(req.method, "POST");
    assert.equal(req.headers.authorization, "Bearer s");
    assert.deepEqual(req.body, LOCK_DAY_REFRESH_BODY);
  }
  assert.deepEqual(LOCK_DAY_REFRESH_BODY, { dryRun: false, prepareWeeklyLock: true });
});

test("stops starting batches once the time budget is used, leaving the rest to the next cron", async () => {
  let t = 0;
  const { refresh, calls } = fakeRefresh([[200, { week: 13, processed: 2, remaining: 8, complete: false }]]);
  const result = await runLockDayRefresh({ refresh, secret: "s", now: THURSDAY_8_03AM_BRISBANE,
    clock: () => (t += 10000), budgetMs: 25000 });
  assert.equal(result.status, "partial");
  assert.equal(result.remaining, 8);
  assert.ok(calls.length >= 1 && calls.length <= 3);
});

test("a refresh error is reported as a failure, not as done", async () => {
  const { refresh } = fakeRefresh([[502, { error: "Prediction-only refresh failed", reason: "Reading prediction refresh inputs failed" }]]);
  const result = await runLockDayRefresh({ refresh, secret: "s", now: THURSDAY_8_03AM_BRISBANE });
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "Reading prediction refresh inputs failed");
});

test("the route only answers the trusted job, and reports a failure as an error", async (t) => {
  const prior = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "job-secret";
  t.after(() => { if (prior === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = prior; });
  const response = () => ({ code: 0, body: null, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
  const denied = response();
  await handleLockDayRefresh({ headers: { authorization: "Bearer nope" } }, denied, { run: async () => ({ status: "complete" }) });
  assert.equal(denied.code, 401);
  const failed = response();
  await handleLockDayRefresh({ headers: { authorization: "Bearer job-secret" } }, failed, { run: async () => ({ status: "failed", reason: "x" }) });
  assert.equal(failed.code, 502);
  const done = response();
  await handleLockDayRefresh({ headers: { authorization: "Bearer job-secret" } }, done, { run: async () => ({ status: "complete" }) });
  assert.equal(done.code, 200);
});

// The order that matters on lock morning: the last odds update, then the prediction refresh, then
// the lock. Predictions older than any odds can't lock. Vercel's Hobby crons fire anywhere within
// their hour, so the order must hold by the hour, not the minute.
test("vercel.json keeps odds, refresh and lock in separate hours, in that order", () => {
  const { crons } = JSON.parse(fs.readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  const hour = (cron) => Number(cron.schedule.split(" ")[1]);
  const lockHours = crons.filter((c) => c.path === "/api/weekly-multi/lock").map(hour);
  const refreshHours = crons.filter((c) => c.path.includes("action=lock-day-refresh")).map(hour);
  const firstLockHour = Math.min(...lockHours);
  // Lock morning starts 21:00 UTC (7 am Brisbane); no odds may update from then until the locks are done.
  const oddsHours = crons.filter((c) => c.path.startsWith("/api/nfl/odds")).map(hour);
  assert.deepEqual(oddsHours.filter((h) => h >= 21 && h <= Math.max(...lockHours)), [], "no odds update on lock morning");
  const beforeLock = refreshHours.filter((h) => h >= 21 && h < firstLockHour);
  assert.ok(beforeLock.length >= 3, "several refreshes in the hour before the first lock attempt");
  // The first lock attempt may fire at the very start of its hour and must be allowed to lock then.
  const lockKey = Date.UTC(2026, 11, 3);
  assert.ok(lockKey - AUTO_LOCK_LEAD_MS <= Date.UTC(2026, 11, 2, firstLockHour), "lock allowed from the top of the hour");
  // The "Multi locked" alert sends once; one run must come in an hour after the last lock attempt
  // (hours past midnight UTC count as 24+), or a lock on the retry can miss the alert until Friday.
  const alertHours = crons.filter((c) => c.path.includes("kind=multi-locked")).map(hour).map((h) => (h < 12 ? h + 24 : h));
  assert.ok(alertHours.some((h) => h > Math.max(...lockHours)), "an alert run after the last lock attempt");
});
