import assert from "node:assert/strict";
import { test } from "node:test";
import { sendAlert } from "./pushAlerts.js";

const ENV = { VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv", VAPID_SUBJECT: "mailto:alerts@example.test" };
function fakeClient(subscriptions) {
  const sent = new Set(), deleted = [];
  return { deleted, from(table) {
    if (table === "push_alerts_sent") return {
      insert: async ({ alert_key }) => (sent.has(alert_key) ? { error: { code: "23505", message: "duplicate key" } } : (sent.add(alert_key), { error: null })),
      update: () => ({ eq: async () => ({ error: null }) }),
    };
    return { select: async () => ({ data: subscriptions, error: null }),
      delete: () => ({ eq: async (_, endpoint) => { deleted.push(endpoint); return { error: null }; } }) };
  } };
}

test("alerts stay off without VAPID keys", async () => {
  assert.deepEqual(await sendAlert(fakeClient([]), "picks-ready", { season: 2026, week: 13 }, { env: {} }), { status: "disabled", sent: 0 });
});

test("each alert goes out once, and expired subscriptions are removed", async () => {
  const client = fakeClient([{ endpoint: "https://push.example/a", p256dh: "k", auth: "a" }, { endpoint: "https://push.example/gone", p256dh: "k", auth: "a" }]);
  const payloads = [];
  const send = async (subscription, payload) => {
    if (subscription.endpoint.endsWith("gone")) throw Object.assign(new Error("gone"), { statusCode: 410 });
    payloads.push(JSON.parse(payload));
  };
  const first = await sendAlert(client, "picks-ready", { season: 2026, week: 13 }, { env: ENV, send });
  assert.deepEqual([first.status, first.sent, first.removed], ["sent", 1, 1]);
  assert.equal(payloads[0].title, "Week 13: here's how we're leaning");
  assert.deepEqual(client.deleted, ["https://push.example/gone"]);
  assert.equal((await sendAlert(client, "picks-ready", { season: 2026, week: 13 }, { env: ENV, send })).status, "already sent");
  await assert.rejects(sendAlert(client, "made-up", { season: 2026, week: 13 }, { env: ENV, send }));
});

test("the lock-your-picks reminder skips people who already locked, and opens My Picks", async () => {
  const client = fakeClient([{ endpoint: "https://push.example/locked", p256dh: "k", auth: "a", user_id: "u-locked" },
    { endpoint: "https://push.example/open", p256dh: "k", auth: "a", user_id: "u-open" }]);
  const payloads = [];
  const result = await sendAlert(client, "lock-picks", { season: 2026, week: 13, skipUsers: new Set(["u-locked"]) },
    { env: ENV, send: async (subscription, payload) => payloads.push([subscription.endpoint, JSON.parse(payload)]) });
  assert.deepEqual([result.sent, result.skipped], [1, 1]);
  assert.equal(payloads[0][0], "https://push.example/open");
  assert.equal(payloads[0][1].title, "Lock in your Week 13 picks");
  assert.equal(payloads[0][1].url, "/?page=my-picks");
});
