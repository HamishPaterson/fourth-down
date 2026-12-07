// Provider answers shared by every user, so the data feeds are called once per answer rather than
// once per page view. Signed-in responses are private (no CDN caching), so this is where sharing
// happens. Two layers:
// - In memory, per server instance: concurrent requests for the same key share one call.
// - Shared across all server instances (supabase/server_cache.sql), so a busy Sunday on many
//   instances still costs about one provider call per answer. Only the server can read or write
//   it; if it's missing or slow, the app carries on with the memory layer alone.
// Answers are kept for ttlMs (or ttlMs(answer), so a finished game can be kept longer than a live
// one). Failures are never kept, so the next request tries again. Each access check still runs per
// request: only the provider's data is shared.
// With { staleMs }, an answer older than ttlMs but younger than staleMs is still returned at once,
// and a fresh one is built in the background for the next request, so nobody waits for a rebuild
// while a recent copy exists. Such answers are slow to rebuild, so a server instance that has
// none in memory (a new one after a deploy) waits longer for the shared copy; if it hasn't come
// within QUICK_READ_MS the rebuild starts alongside, and whichever answer arrives first is used.
import { isDeepStrictEqual } from "node:util";
import { createSharedCacheStore } from "./sharedCacheStore.js";

const MAX_ENTRIES = 500;
export const QUICK_READ_MS = 1500;
export const PATIENT_READ_MS = 10_000;
const WAITING = Symbol("waiting");
const pause = (ms) => new Promise((resolve) => { setTimeout(() => resolve(WAITING), ms).unref?.(); });

export function createServerCache({ now = Date.now, maxEntries = MAX_ENTRIES, shared = null, background = keepAlive,
  quickReadMs = QUICK_READ_MS, patientReadMs = PATIENT_READ_MS } = {}) {
  const entries = new Map(), inFlight = new Map();
  let calls = 0;
  const remember = (key, value, at) => {
    entries.delete(key);
    entries.set(key, { value, at });
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
  };
  const rebuild = (key, load) => {
    if (inFlight.has(key)) return inFlight.get(key);
    const request = (async () => {
      calls += 1;
      const value = await load();
      const at = now();
      remember(key, value, at);
      // Only plain data is shared (it travels as JSON); anything else stays in this instance.
      if (shared && isPlainData(value)) await shared.set(key, value, at).catch(() => {});
      return value;
    })();
    inFlight.set(key, request);
    const done = () => { if (inFlight.get(key) === request) inFlight.delete(key); };
    request.then(done, done);
    return request;
  };
  const refreshInBackground = (key, load) => {
    if (inFlight.has(key)) return;
    // A failed background rebuild keeps the old copy; the next request tries again.
    background(rebuild(key, load).catch(() => {}));
  };
  async function cached(key, ttlMs, load, { staleMs = 0 } = {}) {
    const ttl = (value) => (typeof ttlMs === "function" ? ttlMs(value) : ttlMs);
    const fresh = (copy) => copy && Number.isFinite(copy.at) && now() - copy.at < ttl(copy.value);
    const usable = (copy) => copy && Number.isFinite(copy.at) && now() - copy.at < Math.max(ttl(copy.value), staleMs);
    const hit = entries.get(key);
    if (fresh(hit)) return hit.value;
    if (usable(hit)) { refreshInBackground(key, load); return hit.value; }
    if (inFlight.has(key)) return inFlight.get(key);
    const pending = (async () => {
      if (shared && staleMs) {
        const read = shared.get(key, { timeoutMs: patientReadMs }).catch(() => null);
        const early = await Promise.race([read, pause(quickReadMs)]);
        if (early === WAITING) {
          // Still waiting on the shared copy: start the rebuild too and take whichever comes first.
          inFlight.delete(key);
          const building = rebuild(key, load);
          background(building.catch(() => {}));
          const copy = read.then((stored) => (usable(stored) ? stored : Promise.reject(new Error("No shared copy"))));
          try {
            const first = await Promise.any([copy, building.then((value) => ({ value, built: true }))]);
            if (!first.built && !entries.has(key)) remember(key, first.value, first.at);
            return first.value;
          } catch {
            return building;
          }
        }
        return useStored(early);
      }
      return useStored(shared ? await shared.get(key).catch(() => null) : null);
    })();
    function useStored(stored) {
      if (fresh(stored)) { remember(key, stored.value, stored.at); return stored.value; }
      if (usable(stored)) {
        remember(key, stored.value, stored.at);
        inFlight.delete(key);
        refreshInBackground(key, load);
        return stored.value;
      }
      inFlight.delete(key);
      return rebuild(key, load);
    }
    // Requests arriving while the shared copy is being read wait for the same answer.
    inFlight.set(key, pending);
    try { return await pending; } finally { if (inFlight.get(key) === pending) inFlight.delete(key); }
  }
  // Builds a fresh answer now and keeps it (memory and shared), for a caller that knows the kept one
  // is out of date. Shares a build already under way for the same key.
  cached.rebuild = (key, load) => rebuild(key, load);
  cached.calls = () => calls;
  cached.clear = () => { entries.clear(); inFlight.clear(); calls = 0; };
  return cached;
}

// Keeps a server function running until a background rebuild finishes, using the hook Vercel
// gives each request (the same one @vercel/functions' waitUntil uses). Elsewhere (tests, local
// runs) the work simply carries on in the open process.
export function keepAlive(promise) {
  try { globalThis[Symbol.for("@vercel/request-context")]?.get?.()?.waitUntil?.(promise); } catch { /* not on Vercel */ }
}

function isPlainData(value) {
  try { return value !== undefined && isDeepStrictEqual(JSON.parse(JSON.stringify(value)), value); } catch { return false; }
}

export const providerCache = createServerCache({ shared: createSharedCacheStore() });

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
