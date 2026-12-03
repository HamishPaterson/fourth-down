import {
  fetchSharedPredictionLedger,
  gradeSharedPredictions,
  saveSharedPredictionSnapshots,
} from "./sharedPredictionLedger.js";
import { CURRENT_MODEL_VERSION, CURRENT_MODEL_KEY, isCurrentModelIdentity } from "./modelIdentity.js";

const LEDGER_KEY = "fourth-down:prediction-ledger:v1";
export { CURRENT_MODEL_VERSION, CURRENT_MODEL_KEY };
const WEEK_ONE_BACKFILL = [
  result("2026-W1-SEA-NE", "SEA", "NE", 13, 10, "SEA"),
  result("2026-W1-LAR-SF", "LAR", "SF", 7, 27, "LAR"),
  result("2026-W1-DET-NO", "DET", "NO", 31, 30, "DET"),
  result("2026-W1-CIN-TB", "CIN", "TB", 33, 27, "CIN"),
  result("2026-W1-IND-BAL", "IND", "BAL", 23, 41, "BAL"),
  result("2026-W1-JAX-CLE", "JAX", "CLE", 34, 10, "JAX"),
  result("2026-W1-TEN-NYJ", "TEN", "NYJ", 10, 23, "TEN"),
  result("2026-W1-HOU-BUF", "HOU", "BUF", 31, 36, "BUF"),
  result("2026-W1-PIT-ATL", "PIT", "ATL", 20, 13, "PIT"),
  result("2026-W1-CAR-CHI", "CAR", "CHI", 37, 59, "CHI"),
  result("2026-W1-MIN-GB", "MIN", "GB", 39, 22, "MIN"),
  result("2026-W1-LV-MIA", "LV", "MIA", 27, 13, "LV"),
  result("2026-W1-LAC-ARI", "LAC", "ARI", 14, 26, "LAC"),
  result("2026-W1-PHI-WSH", "PHI", "WSH", 24, 22, "PHI"),
  result("2026-W1-NYG-DAL", "NYG", "DAL", 28, 20, "DAL"),
  result("2026-W1-DEN-KC", "DEN", "KC", 17, 23, "KC"),
];

const VERIFIED_WEEK_TWO_FINALS = [
  { id: "2026-W2-NO-BAL", season: 2026, week: 2, kickoff: "2026-09-20T17:00:00.000Z", awayCode: "NO", homeCode: "BAL", actualAwayScore: 24, actualHomeScore: 17, actualWinner: "NO", savedBeforeKickoff: true, gradedAt: "2026-09-20T20:00:00.000Z", resultSource: "verified-final-backfill" },
  { id: "2026-W2-NYG-LAR", season: 2026, week: 2, kickoff: "2026-09-22T00:15:00.000Z", awayCode: "NYG", homeCode: "LAR", actualAwayScore: 6, actualHomeScore: 28, actualWinner: "LAR", savedBeforeKickoff: true, gradedAt: "2026-09-22T03:31:00.000Z", resultSource: "verified-final-backfill" },
];

export async function refreshPredictionLedger(options = {}) {
  if (typeof window === "undefined") return [];
  const sharedRows = dedupeRows(
    (await fetchSharedPredictionLedger(options)).map((row) => ({ ...row, shared: true }))
  );
  if (!sharedRows.length) return readPredictionLedger();
  const merged = mergeLedgerCollections(readStoredRows(), sharedRows);
  writeStoredRows(merged, { dispatch: false });
  window.dispatchEvent(new Event("fourth-down-ledger-updated"));
  return merged;
}

export async function migrateLocalPredictionLedger() {
  if (typeof window === "undefined") return [];

  const localRows = readStoredRows().filter((row) => row.shared !== true && isCurrentCompletePrediction(row));

  const saved = localRows.length ? await saveSharedPredictionSnapshots(localRows) : [];
  const merged = mergeLedgerCollections(readStoredRows(), saved);
  writeStoredRows(merged, { dispatch: false });
  window.localStorage.setItem(
    "fourth-down:shared-ledger-migrated:v1",
    new Date().toISOString()
  );
  window.dispatchEvent(new Event("fourth-down-ledger-updated"));
  return saved;
}

export function hasMigratedSharedLedger() {
  if (typeof window === "undefined") return false;
  return Boolean(
    window.localStorage.getItem("fourth-down:shared-ledger-migrated:v1")
  );
}

export function readPredictionLedger() {
  const merged = new Map();

  for (const row of readStoredRows()) {
    mergeRow(merged, row);
  }

  for (const row of WEEK_ONE_BACKFILL) mergeRow(merged, row);
  for (const row of VERIFIED_WEEK_TWO_FINALS) mergeVerifiedFinal(merged, row);


  return [...merged.values()].sort((first, second) => {
    const weekDifference = (Number(first.week) || 0) - (Number(second.week) || 0);
    if (weekDifference !== 0) return weekDifference;
    return new Date(first.kickoff || 0) - new Date(second.kickoff || 0);
  });
}

export function isCurrentCompletePrediction(row) {
  const modelVersion = row?.modelVersion ?? row?.dataQuality?.modelVersion;
  const modelKey = row?.modelKey ?? row?.dataQuality?.modelKey;
  const predictionPayload = row?.predictionPayload ?? row?.dataQuality?.predictionPayload;
  const bestBets = row?.bestBets ?? row?.dataQuality?.bestBetsPayload;
  const hasAssessedMarkets =
    !row?.oddsPick || Number(bestBets?.assessed) > 0;
  return Boolean(
    row &&
    isCurrentModelIdentity(modelVersion, modelKey) &&
    row.fourthDownPick &&
    hasNumber(row.fourthDownAwayScore) &&
    hasNumber(row.fourthDownHomeScore) &&
    hasNumber(row.fourthDownAwayWinProbability) &&
    hasNumber(row.fourthDownHomeWinProbability) &&
    predictionPayload &&
    bestBets &&
    hasAssessedMarkets &&
    row.dataQuality
  );
}

export function getPredictionPayload(row) {
  return row?.predictionPayload ?? row?.dataQuality?.predictionPayload ?? null;
}

export function findPredictionSnapshot(rows, week, awayCode, homeCode, season = 2026) {
  const key = ledgerMatchupKey({ season, week, awayCode, homeCode });
  return (rows || []).find((row) => ledgerMatchupKey(row) === key) || null;
}

function hasNumber(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
}

function dedupeRows(rows) {
  const merged = new Map();
  for (const row of rows || []) mergeRow(merged, row);
  return [...merged.values()];
}

export function savePredictionSnapshot(snapshot) {
  if (!snapshot || typeof window === "undefined") return;

  const normalised = normaliseSnapshot({ ...snapshot, shared: false, authoritative: false });
  if (!normalised.id || !normalised.awayCode || !normalised.homeCode) return;

  const rows = readStoredRows();

  const snapshotKey = ledgerMatchupKey(normalised);
  const index = rows.findIndex(
    (row) =>
      String(row.id || "") === String(normalised.id) ||
      ledgerMatchupKey(row) === snapshotKey
  );

  const existing = index >= 0 ? rows[index] : null;
  if (existing && choosePredictionSnapshot(existing, normalised) === existing) return;
  const existingIsFinal = hasFinalResult(existing);

  const next = existingIsFinal
    ? { ...normalised, ...existing }
    : {
        ...existing,
        ...normalised,
        actualAwayScore: existing?.actualAwayScore ?? null,
        actualHomeScore: existing?.actualHomeScore ?? null,
        actualWinner: existing?.actualWinner ?? null,
        fourthDownCorrect: existing?.fourthDownCorrect ?? null,
        oddsCorrect: existing?.oddsCorrect ?? null,
        gradedAt: existing?.gradedAt ?? null,
        snapshotAt: normalised.snapshotAt || new Date().toISOString(),
      };

  if (index >= 0) rows[index] = next;
  else rows.push(next);

  writeStoredRows(rows);
  persistSnapshots([next]);
}

export function saveGradedPrediction(row) {
  if (!row || typeof window === "undefined") return;

  const rows = readStoredRows();
  const key = ledgerMatchupKey(row);
  const index = rows.findIndex(
    (existing) =>
      String(existing.id || "") === String(row.id || "") ||
      ledgerMatchupKey(existing) === key
  );

  const next = {
    ...(index >= 0 ? rows[index] : {}),
    ...row,
    awayCode: normaliseTeam(row.awayCode),
    homeCode: normaliseTeam(row.homeCode),
    gradedAt: row.gradedAt || new Date().toISOString(),
  };

  if (index >= 0) rows[index] = next;
  else rows.push(next);

  writeStoredRows(rows);
}

export function saveGradedPredictions(rows) {
  if (!Array.isArray(rows) || typeof window === "undefined") return;

  const stored = readStoredRows();
  const merged = new Map();
  for (const row of stored) mergeRow(merged, row);
  for (const row of rows) mergeRow(merged, row);

  writeStoredRows([...merged.values()]);
  return persistGradedRows(rows);
}

function mergeLedgerCollections(firstRows, secondRows) {
  const merged = new Map();
  for (const row of firstRows || []) mergeRow(merged, row);
  for (const row of secondRows || []) {
    const shared = normaliseSnapshot(row);
    const key = ledgerMatchupKey(shared);
    merged.set(key, reconcileSharedSnapshot(merged.get(key), shared));
  }
  return [...merged.values()];
}

function reconcileSharedSnapshot(local, shared) {
  const reconciled = Object.assign({}, shared);
  if (hasFinalResult(shared) || !hasFinalResult(local)) return reconciled;

  // Only an unpersisted final may overlay shared evidence, never a local forecast.
  const sameOrientation = normaliseTeam(local.awayCode) === normaliseTeam(shared.awayCode);
  reconciled.actualAwayScore = sameOrientation ? local.actualAwayScore : local.actualHomeScore;
  reconciled.actualHomeScore = sameOrientation ? local.actualHomeScore : local.actualAwayScore;
  reconciled.actualWinner = normaliseTeam(local.actualWinner);
  reconciled.fourthDownCorrect = shared.fourthDownPick
    ? normaliseTeam(shared.fourthDownPick) === reconciled.actualWinner : null;
  reconciled.oddsCorrect = shared.oddsPick
    ? normaliseTeam(shared.oddsPick) === reconciled.actualWinner : null;
  for (const field of ["gradedAt", "resultUpdatedAt", "resultSource"]) {
    if (Object.hasOwn(local, field)) reconciled[field] = local[field];
  }
  return reconciled;
}

function persistSnapshots(rows) {
  if (typeof window === "undefined" || !rows?.length) return;
  saveSharedPredictionSnapshots(rows)
    .then((saved) => {
      if (!saved.length) return;
      const merged = mergeLedgerCollections(readStoredRows(), saved);
      writeStoredRows(merged, { dispatch: false });
      window.dispatchEvent(new Event("fourth-down-ledger-updated"));
    })
    .catch((error) => {
      console.warn("Shared prediction save failed; local ledger retained", error);
    });
}

function persistGradedRows(rows) {
  if (typeof window === "undefined" || !rows?.length) return;
  const graded = rows.filter((row) => hasFinalResult(row));
  if (!graded.length) return;

  return gradeSharedPredictions(graded).catch((error) => {
    console.warn("Shared grading failed; local results retained", error);
  });
}

function mergeVerifiedFinal(map, finalResult) {
  const teams = new Set([normaliseTeam(finalResult.awayCode), normaliseTeam(finalResult.homeCode)]);
  const found = [...map.entries()].find(([, row]) => Number(row.week) === 2 && teams.has(normaliseTeam(row.awayCode)) && teams.has(normaliseTeam(row.homeCode)));
  const existing = found?.[1] || null;
  const oldKey = found?.[0];
  if (existing?.shared === true) {
    map.set(oldKey, reconcileSharedSnapshot(finalResult, existing));
    return;
  }
  const awayCode = normaliseTeam(existing?.awayCode || finalResult.awayCode);
  const homeCode = normaliseTeam(existing?.homeCode || finalResult.homeCode);
  const winner = normaliseTeam(finalResult.actualWinner);
  const row = normaliseSnapshot({ ...finalResult, ...existing, id: existing?.id || finalResult.id, awayCode, homeCode, savedBeforeKickoff: true, actualAwayScore: awayCode === normaliseTeam(finalResult.awayCode) ? finalResult.actualAwayScore : finalResult.actualHomeScore, actualHomeScore: homeCode === normaliseTeam(finalResult.homeCode) ? finalResult.actualHomeScore : finalResult.actualAwayScore, actualWinner: winner, fourthDownCorrect: existing?.fourthDownPick ? normaliseTeam(existing.fourthDownPick) === winner : null, oddsCorrect: existing?.oddsPick ? normaliseTeam(existing.oddsPick) === winner : null, gradedAt: finalResult.gradedAt, resultSource: finalResult.resultSource });
  if (oldKey) map.delete(oldKey);
  map.set(ledgerMatchupKey(row), row);
}

function mergeRow(map, incoming) {
  if (!incoming) return;

  const row = normaliseSnapshot(incoming);
  const key = ledgerMatchupKey(row);
  const existing = map.get(key);

  if (!existing) {
    map.set(key, row);
    return;
  }

  const preferred = choosePredictionSnapshot(existing, row);
  const other = preferred === row ? existing : row;
  map.set(key, preferred.shared === true
    ? reconcileSharedSnapshot(other, preferred) : preferred);
}

export function choosePredictionSnapshot(existing, incoming) {
  if (!existing) return incoming;
  if (!incoming) return existing;
  const sharedRank = (row) => row.shared === true ? row.authoritative === true ? 2 : 1 : 0;
  if (sharedRank(existing) !== sharedRank(incoming)) return sharedRank(incoming) > sharedRank(existing) ? incoming : existing;
  if (!sharedRank(existing)) {
    if (hasFinalResult(existing)) return existing;
    if (hasFinalResult(incoming)) return incoming;
  }
  const existingComplete = isCurrentCompletePrediction(existing);
  const incomingComplete = isCurrentCompletePrediction(incoming);
  if (existingComplete !== incomingComplete) return incomingComplete ? incoming : existing;
  const time = (row) => Date.parse(row.updatedAt || row.generatedAt || row.snapshotAt || "") || 0;
  return time(incoming) >= time(existing) ? incoming : existing;
}

function normaliseSnapshot(snapshot) {
  const kickoff = snapshot.kickoff || snapshot.date || snapshot.datetime || null;
  const season = getSeason(snapshot, kickoff);

  return {
    ...snapshot,
    id:
      snapshot.id ||
      `${season}-W${Number(snapshot.week) || 0}-${normaliseTeam(snapshot.awayCode)}-${normaliseTeam(snapshot.homeCode)}`,
    season,
    week: Number(snapshot.week) || 0,
    kickoff,
    awayCode: normaliseTeam(snapshot.awayCode),
    homeCode: normaliseTeam(snapshot.homeCode),
  };
}

function getSeason(row, kickoff) {
  const explicit = Number(row?.season);
  if (Number.isInteger(explicit) && explicit > 2000) return explicit;

  const date = new Date(kickoff || 0);
  return Number.isNaN(date.getTime()) ? 2026 : date.getUTCFullYear();
}

function ledgerMatchupKey(row) {
  const teams = [
    normaliseTeam(row?.awayCode),
    normaliseTeam(row?.homeCode),
  ].sort();

  return [
    getSeason(
      row,
      row?.kickoff
    ),
    Number(row?.week) || 0,
    teams[0],
    teams[1],
  ].join(":");
}

function hasFinalResult(row) {
  return Boolean(
    row?.actualWinner &&
      hasNumber(row.actualAwayScore) &&
      hasNumber(row.actualHomeScore) &&
      Number.isFinite(Number(row.actualAwayScore)) &&
      Number.isFinite(Number(row.actualHomeScore))
  );
}

function normaliseTeam(value) {
  const code = String(value || "").trim().toUpperCase();
  return (
    {
      WAS: "WSH",
      LA: "LAR",
      JAC: "JAX",
      OAK: "LV",
      SD: "LAC",
      STL: "LAR",
    }[code] || code
  );
}

// Rows that didn't fit in localStorage (a full week no longer does). Kept for this visit so the
// rest of the app doesn't read an older stored copy; dropped again once a save succeeds.
let unsaved = null;

function readStoredRows() {
  if (typeof window === "undefined") return [];
  if (unsaved && unsaved.storage === window.localStorage) return unsaved.rows;

  try {
    const raw = window.localStorage.getItem(LEDGER_KEY);
    const rows = raw ? JSON.parse(raw) : [];
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

function writeStoredRows(rows, options = {}) {
  try {
    window.localStorage.setItem(LEDGER_KEY, JSON.stringify(rows));
    unsaved = null;
    if (options.dispatch !== false) {
      window.dispatchEvent(new Event("fourth-down-ledger-updated"));
    }
  } catch (error) {
    try { unsaved = { storage: window.localStorage, rows }; } catch { unsaved = null; }
    console.warn("Prediction browser cache unavailable; loaded predictions remain available in memory.", error?.name || "StorageError");
  }
}

function result(id, awayCode, homeCode, actualAwayScore, actualHomeScore, pick) {
  const actualWinner = actualAwayScore > actualHomeScore ? awayCode : homeCode;

  return {
    id,
    season: 2026,
    week: 1,
    kickoff: "2026-09-15T00:00:00.000Z",
    awayCode,
    homeCode,
    fourthDownPick: pick,
    oddsPick: pick,
    actualAwayScore,
    actualHomeScore,
    actualWinner,
    fourthDownCorrect: pick === actualWinner,
    oddsCorrect: pick === actualWinner,
    savedBeforeKickoff: true,
    snapshotAt: "2026-09-14T00:00:00.000Z",
    gradedAt: "2026-09-15T00:00:00.000Z",
    backfilled: true,
  };
}
