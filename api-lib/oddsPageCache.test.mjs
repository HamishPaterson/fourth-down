import test from "node:test";
import assert from "node:assert/strict";
import process from "node:process";
import { handleOddsRequest, sharesStoredOddsRead } from "../api/nfl/odds.js";
import { providerCache } from "./serverCache.js";

const NOW = Date.UTC(2026, 8, 10, 12, 0, 0);

function countingClient() {
  const calls = { reads: 0 };
  const query = { eq() { return query; }, lt() { return query; },
    then(resolve) { calls.reads += 1; return Promise.resolve({ data: [], error: null }).then(resolve); } };
  return { calls, client: { from: () => ({ select: () => query }) } };
}

function res() {
  return { headers: {}, statusCode: 200, body: null, setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
}

test("page views share one stored-odds read per week instead of one each", async (t) => {
  providerCache.clear();
  t.after(() => providerCache.clear());
  const { calls, client } = countingClient();
  for (const url of ["/api/nfl/odds?props=1&source=snapshot", "/api/nfl/odds?props=1&source=snapshot", "/api/nfl/odds"]) {
    const response = res();
    await handleOddsRequest({ method: "GET", url, headers: {} }, response, { client, now: NOW, sharedRead: true });
    assert.equal(response.statusCode, 200);
  }
  assert.equal(calls.reads, 1, "core and props odds come from the same read");
});

test("server jobs always read the database, never a shared copy", async (t) => {
  providerCache.clear();
  t.after(() => providerCache.clear());
  const { calls, client } = countingClient();
  for (let i = 0; i < 2; i += 1) {
    await handleOddsRequest({ method: "GET", url: "/api/nfl/odds?props=1&source=snapshot", headers: {} }, res(), { client, now: NOW });
  }
  assert.equal(calls.reads, 2);
});

test("only a signed-in page view shares; the trusted job and in-process jobs do not", (t) => {
  const prior = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "job-secret";
  t.after(() => { if (prior === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = prior; });
  assert.equal(sharesStoredOddsRead({ headers: { authorization: "Bearer user-jwt" } }), true);
  assert.equal(sharesStoredOddsRead({ headers: { authorization: "Bearer job-secret" } }), false);
  assert.equal(sharesStoredOddsRead({ headers: {} }, { client: {} }), false);
});
