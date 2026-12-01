// Settings: switch push alerts on or off for this browser.
import { useEffect, useState } from "react";
import { currentPushSubscription, disablePushAlerts, enablePushAlerts, pushSupport } from "../services/pushNotifications.js";

export default function PushAlertsSetting() {
  const support = pushSupport();
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    let active = true;
    currentPushSubscription().then((subscription) => { if (active) setOn(Boolean(subscription)); }).catch(() => {});
    return () => { active = false; };
  }, []);

  if (support === "off") return null;
  async function toggle() {
    setBusy(true);
    setMessage(null);
    try { setOn(on ? await disablePushAlerts() : await enablePushAlerts()); }
    catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  return (
    <div className="push-alerts-setting">
      <div>
        <strong>Alerts on this device</strong>
        <span>When the week's picks are out, and when the Weekly Multi locks.</span>
        {support === "unsupported" && <span>This browser can't show alerts. On iPhone, add Fourth Down to your Home Screen first.</span>}
        {support === "blocked" && <span>Notifications are blocked for this site in your browser settings.</span>}
        {message && <span role="alert">{message}</span>}
      </div>
      <button type="button" className={`push-alerts-toggle${on ? " on" : ""}`} role="switch" aria-checked={on}
        disabled={busy || support !== "available"} onClick={toggle}>{on ? "On" : "Off"}</button>
    </div>
  );
}
