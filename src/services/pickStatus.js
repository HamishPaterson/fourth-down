// Every pick locks at 10 am Brisbane time (00:00 UTC) the day before its game is played there (owner,
// 2026-12-16). That replaced one Thursday lock for the whole week, which missed the NFL's final injury
// reports for the Saturday, Sunday and Monday games. Thursday night's game still locks 10 am
// Thursday, the Weekly Multi's own cutoff; the Multi itself never waits for the later locks.
// Until its lock a pick is re-run with fresh odds and team news; from then on it never changes, and it's
// the one graded. It goes by the clock, not by a job having run, so a missed refresh can never leave
// a pick unlocked.
const DAY_MS = 24 * 60 * 60 * 1000;
const BRISBANE_OFFSET_MS = 10 * 60 * 60 * 1000; // no daylight saving

// 10 am Brisbane on a Brisbane date is 00:00 UTC on that date.
export function picksLockAt(kickoff) {
  const ms = Date.parse(kickoff);
  if (!Number.isFinite(ms)) return null;
  const gameDay = Math.floor((ms + BRISBANE_OFFSET_MS) / DAY_MS) * DAY_MS;
  return new Date(gameDay - DAY_MS).toISOString();
}

export function pickIsFinal(prediction, now = Date.now()) {
  const lock = picksLockAt(prediction?.kickoff);
  return Boolean(lock) && Number(now) >= Date.parse(lock);
}
