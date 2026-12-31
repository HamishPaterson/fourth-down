// The weeks of an NFL season as the app numbers them: the regular season is Weeks 1–18 and the
// playoff rounds are Weeks 19–22 (Wild Card, Divisional, Conference, Super Bowl), the same numbers
// nflverse uses. The schedule feeds (BALLDONTLIE postseason, ESPN seasontype 3) number the rounds
// 1, 2, 3 and 5 instead; 4 is the Pro Bowl, which is not a game we predict.

// The season a date belongs to. A season runs into February, so January 2027's games, line-ups and
// playoffs are the 2026 season. Never use a date's own year as the season: it breaks every New Year.
export function seasonYearOf(date) {
  const at = new Date(date);
  return at.getUTCMonth() < 2 ? at.getUTCFullYear() - 1 : at.getUTCFullYear();
}

export const REGULAR_SEASON_WEEKS = 18;
export const LAST_WEEK = 22;

const ROUNDS = {
  19: { name: "Wild Card round", sourceWeek: 1, games: 6 },
  20: { name: "Divisional round", sourceWeek: 2, games: 4 },
  21: { name: "Conference Championships", sourceWeek: 3, games: 2 },
  22: { name: "Super Bowl", sourceWeek: 5, games: 1 },
};
const APP_WEEK_FROM_ROUND = new Map(Object.entries(ROUNDS).map(([week, round]) => [round.sourceWeek, Number(week)]));

export function isSeasonWeek(week) {
  return Number.isInteger(week) && week >= 1 && week <= LAST_WEEK;
}

export function isPlayoffWeek(week) {
  return Number.isInteger(Number(week)) && Number(week) > REGULAR_SEASON_WEEKS && Number(week) <= LAST_WEEK;
}

// "Week 7", or the round's name in the playoffs ("Wild Card round").
export function weekLabel(week) {
  return ROUNDS[Number(week)]?.name || `Week ${week}`;
}

// For use inside a sentence: "Week 7", "the Wild Card round".
export function weekPhrase(week) {
  return ROUNDS[Number(week)] ? `the ${ROUNDS[Number(week)].name}` : `Week ${week}`;
}

const POSTSEASON_TYPES = new Set(["POST", "POSTSEASON", "3", "WC", "DIV", "CON", "SB"]);
const REGULAR_TYPES = new Set(["REG", "REGULAR", "REGULAR SEASON", "2"]);

// The app week of a game from any source, or null for a game that is not part of the season we
// predict (preseason, the Pro Bowl). Feeds that number playoff rounds 1–5 mark them postseason;
// nflverse already numbers them 19–22.
export function appWeekOf(game) {
  const week = Number(game?.week);
  if (!Number.isInteger(week)) return null;
  const type = String(game?.season_type ?? game?.game_type ?? game?.seasonType ?? "").toUpperCase();
  const postseason = [true, 1, "true", "1"].includes(game?.postseason) || POSTSEASON_TYPES.has(type);
  if (type && !postseason && !REGULAR_TYPES.has(type)) return null;
  if (!postseason) return week >= 1 && week <= REGULAR_SEASON_WEEKS ? week : null;
  if (week > REGULAR_SEASON_WEEKS) return ROUNDS[week] ? week : null;
  return APP_WEEK_FROM_ROUND.get(week) ?? null;
}

// How many games a playoff round has (null in the regular season, where byes vary).
export function roundGames(week) {
  return ROUNDS[Number(week)]?.games ?? null;
}

// The Weekly Multi takes up to one leg per game, five at most; there is none for the Super Bowl
// (owner's decision, 7 Dec 2026).
const PLAYOFF_LEGS = { 19: 5, 20: 4, 21: 2, 22: 0 };
export function multiLegCount(week) {
  return PLAYOFF_LEGS[Number(week)] ?? 5;
}

// How the schedule feeds ask for an app week.
export function sourceWeekOf(week) {
  const round = ROUNDS[Number(week)];
  return round ? { postseason: true, week: round.sourceWeek } : { postseason: false, week: Number(week) };
}

// Week 1 starts Tuesday 8 September 2026 5pm Brisbane (07:00 UTC), after the previous Monday night
// game; each week then lasts seven days. The Super Bowl comes two weeks after the Conference round
// (the week between is the Pro Bowl), so Week 22 lasts fourteen days.
export const WEEK_ONE_START_MS = Date.UTC(2026, 8, 8, 7, 0, 0);
export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function calendarWeekAt(now = Date.now()) {
  const slot = Math.floor((now - WEEK_ONE_START_MS) / WEEK_MS) + 1;
  return Math.min(LAST_WEEK, Math.max(1, slot));
}

// The start of a week and its length.
export function weekSpan(week) {
  return { start: WEEK_ONE_START_MS + (week - 1) * WEEK_MS, length: week === LAST_WEEK ? 2 * WEEK_MS : WEEK_MS };
}

// nflverse marks regular-season plays and snaps REG, and playoff ones POST (plays) or by round
// (snaps: WC, DIV, CON, SB). All of them count towards the season's stats.
const SEASON_DATA_TYPES = new Set(["REG", "POST", "WC", "DIV", "CON", "SB"]);
export function countsForSeason(type) {
  return SEASON_DATA_TYPES.has(String(type ?? "").toUpperCase());
}
