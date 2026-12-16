import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { backupDecision, publishedState, runWeeklyBackup, standInAllowed, weekRunStart } from "./weeklyRunBackup.js";
import { handleWeeklyBackup } from "../api/nfl/game-stats.js";

const TUE_7PM = new Date("2026-12-01T09:15:00Z"); // Tuesday 7:15 pm Brisbane
const run = (created_at, status, conclusion = null) => ({ created_at, status, conclusion });

test("the weekly window starts Tuesday 07:00 UTC", () => {
  assert.equal(weekRunStart(TUE_7PM).toISOString(), "2026-12-01T07:00:00.000Z");
  assert.equal(weekRunStart(new Date("2026-12-01T06:59:00Z")).toISOString(), "2026-11-24T07:00:00.000Z");
  assert.equal(weekRunStart(new Date("2026-12-03T09:00:00Z")).toISOString(), "2026-12-01T07:00:00.000Z");
});

test("starts a run only when none has succeeded or is going this week", () => {
  assert.equal(backupDecision([], TUE_7PM).action, "dispatch");
  assert.equal(backupDecision([run("2026-11-25T07:07:00Z", "completed", "success")], TUE_7PM).action, "dispatch");
  assert.equal(backupDecision([run("2026-12-01T07:49:00Z", "completed", "failure")], TUE_7PM).action, "dispatch");
  assert.equal(backupDecision([run("2026-12-01T07:49:00Z", "in_progress")], TUE_7PM).action, "none");
  assert.equal(backupDecision([run("2026-12-01T07:49:00Z", "completed", "failure"), run("2026-12-01T08:30:00Z", "completed", "success")], TUE_7PM).action, "none");
});

test("does nothing outside Tuesday evening to Wednesday night UTC", () => {
  assert.equal(backupDecision([], new Date("2026-12-02T09:30:00Z")).action, "dispatch"); // Wednesday 7:30 pm Brisbane
  assert.equal(backupDecision([], new Date("2026-12-03T09:30:00Z")).action, "none");     // Thursday
  assert.equal(backupDecision([], new Date("2026-11-29T09:30:00Z")).action, "none");     // Sunday
});

test("dispatches with Publish and the already-published guard, and is off without a token", async () => {
  assert.deepEqual(await runWeeklyBackup({ env: {}, now: TUE_7PM, fetchImpl: () => { throw new Error("no calls"); } }), { status: "disabled" });
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    return url.endsWith("/dispatches") ? { status: 204, ok: true } : { ok: true, json: async () => ({ workflow_runs: [] }) };
  };
  const result = await runWeeklyBackup({ env: { GITHUB_DISPATCH_TOKEN: "t" }, now: TUE_7PM, fetchImpl });
  assert.equal(result.status, "started");
  assert.match(calls[0].url, /weekly-update\.yml\/runs\?per_page=50&created=%3E%3D2026-12-01T07%3A00%3A00\.000Z$/);
  assert.equal(calls[1].options.method, "POST");
  assert.deepEqual(JSON.parse(calls[1].options.body), { ref: "main", inputs: { publish: "true", only_if_unpublished: "true" } });
  assert.equal(calls[1].options.headers.Authorization, "Bearer t");
});

test("a failed start is reported, not hidden", async () => {
  const fetchImpl = async (url) => url.endsWith("/dispatches") ? { status: 403, ok: false } : { ok: true, json: async () => ({ workflow_runs: [] }) };
  await assert.rejects(runWeeklyBackup({ env: { GITHUB_DISPATCH_TOKEN: "t" }, now: TUE_7PM, fetchImpl }), /did not start the run \(403\)/);
});

test("the endpoint is for scheduled jobs only", async () => {
  const response = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } }; return r; };
  const saved = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "secret";
  try {
    const denied = await handleWeeklyBackup({ headers: {} }, response(), { run: async () => ({ status: "started" }) });
    assert.equal(denied.code, 401);
    const allowed = await handleWeeklyBackup({ headers: { authorization: "Bearer secret" } }, response(), { run: async () => ({ status: "skipped" }) });
    assert.equal(allowed.code, 200);
    assert.equal(allowed.body.status, "skipped");
  } finally {
    if (saved === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = saved;
  }
});

test("last week's ESPN ratings and rosters may stand in only from Wednesday 10 am Brisbane", () => {
  assert.equal(standInAllowed(new Date("2026-12-15T09:01:00Z")), false);
  assert.equal(standInAllowed(new Date("2026-12-15T23:59:00Z")), false);
  assert.equal(standInAllowed(new Date("2026-12-16T00:00:00Z")), true);
  assert.equal(standInAllowed(new Date("2026-12-22T08:00:00Z")), false); // a new week waits again
});

test("published data without a finished run still needs its picks", () => {
  const now = new Date("2026-12-16T02:25:00Z");
  assert.deepEqual(publishedState([run("2026-12-15T23:41:00Z", "completed", "failure")], now), { data: true, done: false });
  assert.deepEqual(publishedState([run("2026-12-09T17:50:00Z", "completed", "success")], now), { data: true, done: false });
  assert.deepEqual(publishedState([run("2026-12-15T23:41:00Z", "completed", "success")], now), { data: true, done: true });
});

test("the backup checks at least every two hours through the weekly window", () => {
  const { crons } = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  const hours = new Set(crons.filter((cron) => cron.path.endsWith("action=weekly-backup")).map((cron) => Number(cron.schedule.split(" ")[1])));
  for (let hour = 0; hour < 24; hour += 2) assert.ok(hours.has(hour), `no check at ${hour}:00 UTC`);
  assert.ok(crons.length <= 100);
});
