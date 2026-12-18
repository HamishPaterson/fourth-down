import { isTeamCode } from "./favoriteTeamPreference.js";

// The logo inside the app: the favourite team's helmet, or an orange and black one for no team.
// Drawn by scripts/makeHelmets.mjs. The sign-in page and phone icon keep the 4D logo.
export function helmetFor(team) {
  return `/helmets/${isTeamCode(team) ? team : "none"}.svg`;
}

// The browser tab shows the same helmet.
export function showHelmetInTab(team, page = document) {
  const icon = page.querySelector('link[rel="icon"]');
  if (!icon) return;
  icon.removeAttribute("sizes");
  icon.setAttribute("type", "image/svg+xml");
  icon.setAttribute("href", helmetFor(team));
}

// Team marks across the app: the owner's round letter badges (public/badges, supplied by the owner on 18 Dec 2026).
// The home jersey (drawn by scripts/makeJerseys.mjs) is the faded team background, and the full uniform, cut from
// the owner's uniform pictures, is on the team page. Jersey and uniform wear the best-rated player's number.
export function badgeFor(team) {
  return isTeamCode(team) ? `/badges/${team}.svg` : null;
}
export function jerseyFor(team) {
  return isTeamCode(team) ? `/jerseys/${team}.svg` : null;
}
export function uniformFor(team) {
  return isTeamCode(team) ? `/uniforms/${team}.png` : null;
}
