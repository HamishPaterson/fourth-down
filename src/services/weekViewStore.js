// Keeps the last Predictions view of each week on the device, so opening the page again shows it
// at once while the latest copy loads. The week is several megabytes, too big for localStorage
// (about 5MB in all), so it lives in IndexedDB, which allows far more. Only the most recent weeks
// are kept. Anything going wrong (private browsing, storage full, an old browser) just means no
// instant view: the page loads from the server as before.
const DB_NAME = "fourth-down";
const STORE = "week-views";
const VERSION = 1;
const KEEP_WEEKS = 3;
// The server may still re-run a game's prediction until an hour before its kickoff (the late
// injury refresh), so a copy saved before then could be out of date. Half an hour gives margin.
export const SETTLED_BEFORE_KICKOFF_MS = 30 * 60 * 1000;

// One source of truth: a saved copy of a game is shown before the server answers only if that
// game's pick could not have changed since the copy was saved: the copy was taken after the
// game's last possible re-run, or after its final result. Anything else waits for the server, so
// the page never shows a pick that is then replaced.
export function settledRows(rows, savedAt) {
  const saved = Number(savedAt);
  if (!Array.isArray(rows) || !Number.isFinite(saved)) return [];
  return rows.filter((row) => {
    if (row?.actualWinner) return true;
    const kickoff = Date.parse(row?.kickoff);
    return Number.isFinite(kickoff) && saved >= kickoff - SETTLED_BEFORE_KICKOFF_MS;
  });
}

let opening = null;

function openDb(indexedDb = globalThis.indexedDB) {
  if (!indexedDb) return Promise.resolve(null);
  opening ||= new Promise((resolve) => {
    try {
      const request = indexedDb.open(DB_NAME, VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export function weekViewKey(season, week) {
  return `${Number(season)}:${Number(week)}`;
}

export async function readWeekView(season, week) {
  try {
    const db = await openDb();
    if (!db) return null;
    const saved = await done(db.transaction(STORE, "readonly").objectStore(STORE).get(weekViewKey(season, week)));
    const all = Array.isArray(saved?.rows) ? saved.rows : [];
    if (!all.length) return null;
    const rows = settledRows(all, saved?.savedAt);
    // rows: only the settled games, safe to show before the server answers. complete: every game
    // is settled, so the whole week can show at once. all and hash: the whole saved copy and its
    // fingerprint, shown only once the server confirms it is still current.
    return { rows, complete: rows.length === all.length, all, hash: typeof saved?.hash === "string" ? saved.hash : null };
  } catch {
    return null;
  }
}

export async function saveWeekView(season, week, rows, hash = null) {
  try {
    if (!Array.isArray(rows) || !rows.length) return false;
    const db = await openDb();
    if (!db) return false;
    // One transaction per step: some browsers close a transaction once a promise is awaited.
    await done(db.transaction(STORE, "readwrite").objectStore(STORE).put({ rows, savedAt: Date.now(), hash }, weekViewKey(season, week)));
    const keys = await done(db.transaction(STORE, "readonly").objectStore(STORE).getAllKeys());
    const old = keys.map(String).sort(byWeek).slice(0, Math.max(0, keys.length - KEEP_WEEKS));
    if (old.length) {
      const store = db.transaction(STORE, "readwrite").objectStore(STORE);
      await Promise.all(old.map((key) => done(store.delete(key))));
    }
    return true;
  } catch {
    return false;
  }
}

function byWeek(first, second) {
  const [s1, w1] = first.split(":").map(Number), [s2, w2] = second.split(":").map(Number);
  return s1 - s2 || w1 - w2;
}

export function resetWeekViewStoreForTests() {
  opening = null;
}
