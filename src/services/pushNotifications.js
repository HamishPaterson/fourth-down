// Push alerts in the browser: register the service worker, ask permission, and save this
// browser's subscription on the signed-in account (supabase/push_alerts.sql). Off until the
// public VAPID key is set in Vercel (VITE_VAPID_PUBLIC_KEY).
import { getAuthClient } from "./supabaseAuth.js";

const PUBLIC_KEY = import.meta.env?.VITE_VAPID_PUBLIC_KEY || "";

export function pushSupport(win = globalThis.window) {
  if (!PUBLIC_KEY) return "off";
  if (!win || !("serviceWorker" in win.navigator) || !("PushManager" in win) || !("Notification" in win)) return "unsupported";
  return win.Notification.permission === "denied" ? "blocked" : "available";
}

export function urlBase64ToUint8Array(base64) {
  const padded = `${base64}${"=".repeat((4 - (base64.length % 4)) % 4)}`.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

async function registration() {
  return navigator.serviceWorker.register("/sw.js", { scope: "/" });
}

export async function currentPushSubscription() {
  if (pushSupport() !== "available") return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return reg ? reg.pushManager.getSubscription() : null;
}

export async function enablePushAlerts(client = getAuthClient()) {
  if (pushSupport() !== "available") throw new Error("Alerts aren't available in this browser");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notifications weren't allowed");
  const reg = await registration();
  const subscription = await reg.pushManager.getSubscription() ||
    await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(PUBLIC_KEY) });
  const json = subscription.toJSON();
  const { error } = await client.from("push_subscriptions").upsert({ endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth },
    { onConflict: "endpoint" });
  if (error) { await subscription.unsubscribe().catch(() => {}); throw new Error("Alerts couldn't be switched on"); }
  return true;
}

export async function disablePushAlerts(client = getAuthClient()) {
  const subscription = await currentPushSubscription();
  if (!subscription) return false;
  await client.from("push_subscriptions").delete().eq("endpoint", subscription.endpoint);
  await subscription.unsubscribe();
  return false;
}
