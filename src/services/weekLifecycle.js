import { isFinalGame } from "./gameResults.js";
import { calendarWeekAt } from "./seasonWeeks.js";

// NFL weeks roll forward only after the previous week's final game is FINAL.
// Weeks start Tuesday 5pm Brisbane (07:00 UTC), after the previous week's Monday night
// game. Week 1 starts Tuesday 8 September 2026; the playoff rounds are Weeks 19–22 (seasonWeeks.js).

// The calendar week derived purely from the clock. This is the upper bound for
// the week selector and the week used when no schedule state is available.
export function getCalendarWeek(now = Date.now()) {
  return calendarWeekAt(now);
}

// The default displayed week from authoritative game lifecycle state. The active
// week is the most recent week that still has a non-FINAL game (in progress or
// not started). Once every game of a week is FINAL, the default rolls forward.
// Next-week predictions may exist without forcing the UI forward; manual
// selection still allows any week.
export function getDefaultWeek(games, now = Date.now()) {
  const calendarWeek = getCalendarWeek(now);
  const byWeek = new Map();
  for (const game of games || []) {
    const week = Number(game?.week);
    if (!Number.isInteger(week)) continue;
    if (!byWeek.has(week)) byWeek.set(week, []);
    byWeek.get(week).push(game);
  }
  // The active week is the latest week at or before the calendar week that still
  // has an unfinished game; otherwise the calendar week once it has begun.
  for (let week = calendarWeek; week >= 1; week -= 1) {
    const weekGames = byWeek.get(week);
    if (!weekGames?.length) continue;
    if (weekGames.some((game) => !isFinalGame(game?.resultGame || game))) return week;
    if (week === calendarWeek) return calendarWeek;
  }
  return calendarWeek;
}
