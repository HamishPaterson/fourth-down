// Picks are tentative until the NFL's final injury report for their game is out (owner, 2026-12-09).
// The week's picks are first made on Tuesday or Wednesday (Brisbane), before any injury report.
// They're re-run with fresh team news and replaced while tentative. The first re-run made after the
// game's final injury report is the final pick: it isn't re-run again, and it's the one graded.
//
// The final report, with game statuses (Out, Doubtful, Questionable), comes out in the afternoon
// US Eastern time: the day before a Thursday game, and two days before a Saturday, Sunday or
// Monday game. 5pm Eastern leaves time for it to reach the injury feeds.
const EASTERN = "America/New_York";
const REPORT_HOUR_ET = 17;

function easternParts(ms) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: EASTERN, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), weekday: parts.weekday,
    hour: Number(parts.hour) % 24, minute: Number(parts.minute) };
}

// Eastern wall-clock time on a given Eastern date, as a UTC timestamp.
function easternTime(year, month, day, hour) {
  const guess = Date.UTC(year, month - 1, day, hour);
  const seen = easternParts(guess);
  const offset = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute) - guess;
  return guess - offset;
}

export function finalReportAt(kickoff) {
  const ms = Date.parse(kickoff);
  if (!Number.isFinite(ms)) return null;
  const { year, month, day, weekday } = easternParts(ms);
  const daysBefore = weekday === "Thu" ? 1 : 2;
  const reportDay = new Date(Date.UTC(year, month - 1, day - daysBefore));
  const at = easternTime(reportDay.getUTCFullYear(), reportDay.getUTCMonth() + 1, reportDay.getUTCDate(), REPORT_HOUR_ET);
  return new Date(Math.min(at, ms)).toISOString();
}

// A pick is final once it was made at or after its game's final injury report.
export function pickIsFinal(prediction) {
  const report = finalReportAt(prediction?.kickoff);
  const made = Date.parse(prediction?.generatedAt);
  return Boolean(report) && Number.isFinite(made) && made >= Date.parse(report);
}
