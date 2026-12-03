// Keeps the last Predictions view of each week on the device, so opening the page again shows it
// at once while the latest copy loads. The week is several megabytes, too big for localStorage
// (about 5MB in all), so it lives in IndexedDB, which allows far more. Only the most recent weeks
// are kept. Anything going wrong (private browsing, storage full, an old browser) just means no
// instant view: the page loads from the server as before.
const DB_NAME = "fourth-down";
const STORE = "week-views";
const VERSION = 1;
const KEEP_WEEKS = 3;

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
    return Array.isArray(saved?.rows) && saved.rows.length ? saved.rows : null;
  } catch {
    return null;
  }
}

export async function saveWeekView(season, week, rows) {
  try {
    if (!Array.isArray(rows) || !rows.length) return false;
    const db = await openDb();
    if (!db) return false;
    // One transaction per step: some browsers close a transaction once a promise is awaited.
    await done(db.transaction(STORE, "readwrite").objectStore(STORE).put({ rows, savedAt: Date.now() }, weekViewKey(season, week)));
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
