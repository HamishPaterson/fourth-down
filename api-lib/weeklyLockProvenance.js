import { completePrediction } from "./predictionEligibility.js";
import { isCurrentModelIdentity } from "../src/services/modelIdentity.js";

export const LOCK_PROVENANCE_VERSION = 1;
export const PRESERVED_LOCK_THROUGH = "2026-10-22T00:00:00.000Z";
// Owner-approved late locks, one week at a time. A Multi's predictions must normally be made
// before the week's lock key (10 am Thursday Brisbane); an entry here moves that cutoff for its
// week only. The week's storage key and every other check are unchanged.
// 2026 Week 13: GitHub never ran the Thursday refresh, so no prediction could be refreshed before
// 10 am; the owner required a Multi (3 Dec 2026). Cutoff moved to 10 am Friday Brisbane, 75
// minutes before the week's first kickoff (KC at LAR, 01:15 UTC 4 Dec).
export const LATE_LOCK_CUTOFFS = Object.freeze({
  "2026-12-03T00:00:00.000Z": "2026-12-04T00:00:00.000Z",
  // 2026 Week 17: one player's record stopped every weekly run until 9:59 am, after the last lock
  // attempt; the owner approved a late lock (31 Dec 2026). 10 am Friday, before BAL at CIN (01:15 UTC).
  "2026-12-31T00:00:00.000Z": "2027-01-01T00:00:00.000Z",
});

// The time a week's Multi predictions must be made by: the lock key, unless the owner approved a late lock.
export function generationCutoffFor(lockAt) {
  const time = Date.parse(lockAt);
  if (!Number.isFinite(time)) return lockAt;
  return LATE_LOCK_CUTOFFS[new Date(time).toISOString()] || new Date(time).toISOString();
}
// The atomic Week 8 replacement persisted server authority as batchProvenance
// (source "server-week-replacement") with generation market dependencies at the
// snapshot top level, rather than as a per-prediction lockProvenance object.
const ATOMIC_BATCH_SOURCE = "server-week-replacement";

// Recognizes the established saved-snapshot authority contract. The table has no
// physical authoritative column; authority lives inside the persisted snapshot
// JSON as either pre-lock lockProvenance or the atomic batchProvenance marker.
export function snapshotAuthority(snapshot, context) {
  const provenance = snapshot?.lockProvenance;
  if (snapshot?.authoritative && provenance?.source === "server-prepared" &&
      provenance?.version === LOCK_PROVENANCE_VERSION && provenance?.predictionId === snapshot?.id &&
      snapshot?.id &&
      Number.isFinite(Date.parse(provenance?.generationCutoff)) &&
      Date.parse(provenance.generationCutoff) ===
        Date.parse(context.provenanceLockAt || context.lockAt) &&
      Array.isArray(provenance?.inputs) && provenance.inputs.length &&
      Array.isArray(provenance?.marketDependencies)) {
    return { authoritative: true, marketDependencies: provenance.marketDependencies };
  }
  if (snapshot?.authoritative && snapshot?.id &&
      snapshot?.batchProvenance?.source === ATOMIC_BATCH_SOURCE &&
      Array.isArray(snapshot?.generationMarketDependencies)) {
    return { authoritative: true, marketDependencies: snapshot.generationMarketDependencies };
  }
  return { authoritative: false, marketDependencies: null };
}

export function lockPredictionRejections(snapshot, context, now) {
  const reasons = [];
  const lock = Date.parse(generationCutoffFor(context.lockAt));
  const generated = Date.parse(snapshot?.generatedAt);
  const authority = snapshotAuthority(snapshot, context);
  if (snapshot?.season !== context.season || snapshot?.week !== context.week) reasons.push("WRONG_WEEK");
  if (!isCurrentModelIdentity(snapshot?.modelVersion, snapshot?.modelKey)) reasons.push("WRONG_MODEL");
  if (!authority.authoritative) reasons.push("MISSING_AUTHORITY");
  // Availability-based locking supplies the invocation as lockAt, so these
  // legacy atomic-batch catch-up exceptions are never used by current locks.
  const atomicBatch = snapshot?.batchProvenance?.source === ATOMIC_BATCH_SOURCE;
  const catchUp = atomicBatch && now.getTime() > lock;
  if (Array.isArray(authority.marketDependencies) && authority.marketDependencies.some((input) => {
    const time = Date.parse(input.timestamp);
    return !Number.isFinite(time) || time > generated || time > lock ||
      (!catchUp && now.getTime() - time > 30 * 3600000);
  })) reasons.push("MODEL_MARKET_DEPENDENCY_STALE");
  if (["away", "home"].some((side) => (snapshot?.personnelViews?.[side]?.players || []).some((player) => {
    const time = typeof player.observationTimestamp === "number" ? player.observationTimestamp : Date.parse(player.observationTimestamp);
    return Number.isFinite(time) && time > Math.min(generated, lock);
  }))) reasons.push("FUTURE_PERSONNEL_EVIDENCE");
  if (!Number.isFinite(generated) || generated >= lock) reasons.push("POST_LOCK_PREDICTION");
  if (!Number.isFinite(generated) || (!catchUp &&
      (now.getTime() - generated > 24 * 3600000 || generated > now.getTime()))) reasons.push("STALE_PREDICTION");
  if (!completePrediction(snapshot)) reasons.push("INCOMPLETE_PREDICTION");
  if (!Number.isFinite(Date.parse(snapshot?.kickoff)) ||
      (!catchUp && Date.parse(snapshot.kickoff) <= now.getTime()) ||
      Date.parse(snapshot.kickoff) <= lock) {
    reasons.push("KICKOFF_PASSED");
  }
  return reasons;
}
