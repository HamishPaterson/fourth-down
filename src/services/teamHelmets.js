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

// Team marks across the app: the home jersey (drawn by scripts/makeJerseys.mjs), or the full uniform where
// there's room to see it, cut from the owner's uniform pictures. Both wear the team's best-rated player's number.
export const UNIFORM_MIN_SIZE = 72;
export function jerseyFor(team) {
  return isTeamCode(team) ? `/jerseys/${team}.svg` : null;
}
export function uniformFor(team) {
  return isTeamCode(team) ? `/uniforms/${team}.png` : null;
}
