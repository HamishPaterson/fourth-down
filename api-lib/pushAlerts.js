// Push alerts (server). Off until VAPID keys are set in Vercel:
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (server only, never logged), VAPID_SUBJECT (mailto: or https: contact)
//   and VITE_VAPID_PUBLIC_KEY (the same public key, for the browser).
// Alerts: the week's picks are out (after the weekly job), and the Weekly Multi has locked.
// Each alert is sent once (push_alerts_sent); dead subscriptions are removed.
import webpush from "web-push";

export function pushAlertsConfig(env = process.env) {
  const publicKey = env.VAPID_PUBLIC_KEY, privateKey = env.VAPID_PRIVATE_KEY, subject = env.VAPID_SUBJECT;
  return publicKey && privateKey && /^(mailto:|https:)/.test(String(subject || "")) ? { publicKey, privateKey, subject } : null;
}

export const ALERTS = {
  "picks-ready": ({ season, week }) => ({ key: `picks:${season}:${week}`,
    payload: { title: `Week ${week} picks are out`, body: "Fourth Down's picks and Best Bets for the week are ready.", url: "/", tag: `picks-${week}` } }),
  "multi-locked": ({ season, week }) => ({ key: `multi:${season}:${week}`,
    payload: { title: `Week ${week} Multi is locked`, body: "This week's Weekly Multi is set. Tips aren't guarantees; only bet what you can afford to lose.", url: "/", tag: `multi-${week}` } }),
};

// client: Supabase service-role client. send: web-push sender (injectable for tests).
export async function sendAlert(client, kind, { season, week }, { env = process.env, send = webpush.sendNotification } = {}) {
  const config = pushAlertsConfig(env);
  if (!config) return { status: "disabled", sent: 0 };
  const build = ALERTS[kind];
  if (!build || !Number.isInteger(season) || !Number.isInteger(week)) throw new Error("Unknown alert");
  const { key, payload } = build({ season, week });
  // Claim the alert first, so two runs can't both send it.
  const { error: claimError } = await client.from("push_alerts_sent").insert({ alert_key: key });
  if (claimError) {
    if (/duplicate|23505/i.test(`${claimError.code} ${claimError.message}`)) return { status: "already sent", sent: 0 };
    throw new Error("Push alert log unavailable");
  }
  const { data: subscriptions, error } = await client.from("push_subscriptions").select("endpoint,p256dh,auth");
  if (error) throw new Error("Push subscriptions unavailable");
  let sent = 0, removed = 0;
  const options = { vapidDetails: { subject: config.subject, publicKey: config.publicKey, privateKey: config.privateKey }, TTL: 6 * 3600 };
  for (const row of subscriptions || []) {
    try {
      await send({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, JSON.stringify(payload), options);
      sent += 1;
    } catch (sendError) {
      if ([404, 410].includes(sendError?.statusCode)) {
        await client.from("push_subscriptions").delete().eq("endpoint", row.endpoint);
        removed += 1;
      }
    }
  }
  await client.from("push_alerts_sent").update({ recipients: sent }).eq("alert_key", key);
  return { status: "sent", key, sent, removed };
}
