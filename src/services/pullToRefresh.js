// Pull down from the top of the page to refresh. Installed apps (home-screen, standalone) don't get
// the browser's own pull-to-refresh, so the app draws its own there; in a browser tab the
// browser's is left alone.
export const PULL_TRIGGER = 72; // px of (damped) pull needed to refresh
export const PULL_MAX = 110;

// Finger travel -> how far the indicator moves: damped so it feels like a stretch.
export function pullDistance(dy) {
  if (!(dy > 0)) return 0;
  return Math.min(PULL_MAX, dy * 0.5);
}

// A pull only counts when it's mostly downward (not a sideways swipe on a tab strip).
export function isDownwardPull(dx, dy) {
  return dy > 8 && dy > Math.abs(dx) * 1.5;
}

export function isInstalledApp(win = globalThis.window) {
  try {
    return Boolean(win?.navigator?.standalone) || Boolean(win?.matchMedia?.("(display-mode: standalone)").matches);
  } catch { return false; }
}

// Reload onto the same menu page (the app reads ?page= on start).
export function refreshUrl(href, page, linkable, now = Date.now()) {
  const url = new URL(href);
  url.searchParams.delete("__fourth_down_update_check");
  url.searchParams.set("__fourth_down_refresh", String(now));
  if (page && linkable.has(page) && page !== "predictions") url.searchParams.set("page", page);
  else url.searchParams.delete("page");
  return url.toString();
}
