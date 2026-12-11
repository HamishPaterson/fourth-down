// Every pick in a week locks at once, before Thursday night's game (owner, 2026-12-11): different
// lock times for different games were too confusing. The lock is 10 am Thursday Brisbane (00:00 UTC),
// the same cutoff as the Weekly Multi. Until then picks are re-run with fresh odds and team news;
// from then on no pick changes, and the saved pick is the one graded. It goes by the clock, not by a
// job having run, so a missed refresh can never leave a pick unlocked.
const DAY_MS = 24 * 60 * 60 * 1000;
const THURSDAY = 4;

// The lock for the week a game belongs to: the last Thursday 00:00 UTC at or before kickoff.
export function picksLockAt(kickoff) {
  const ms = Date.parse(kickoff);
  if (!Number.isFinite(ms)) return null;
  const midnight = Math.floor(ms / DAY_MS) * DAY_MS;
  const daysSinceThursday = (new Date(midnight).getUTCDay() - THURSDAY + 7) % 7;
  return new Date(midnight - daysSinceThursday * DAY_MS).toISOString();
}

export function pickIsFinal(prediction, now = Date.now()) {
  const lock = picksLockAt(prediction?.kickoff);
  return Boolean(lock) && Number(now) >= Date.parse(lock);
}
