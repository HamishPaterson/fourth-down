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
import { isDeepStrictEqual } from "node:util";
import { createSharedCacheStore } from "./sharedCacheStore.js";

const MAX_ENTRIES = 500;

export function createServerCache({ now = Date.now, maxEntries = MAX_ENTRIES, shared = null } = {}) {
  const entries = new Map(), inFlight = new Map();
  let calls = 0;
  const remember = (key, value, at) => {
    entries.delete(key);
    entries.set(key, { value, at });
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
  };
  async function cached(key, ttlMs, load) {
    const hit = entries.get(key);
    const ttl = (value) => (typeof ttlMs === "function" ? ttlMs(value) : ttlMs);
    if (hit && now() - hit.at < ttl(hit.value)) return hit.value;
    if (inFlight.has(key)) return inFlight.get(key);
    const request = (async () => {
      const stored = shared ? await shared.get(key).catch(() => null) : null;
      if (stored && Number.isFinite(stored.at) && now() - stored.at < ttl(stored.value)) {
        remember(key, stored.value, stored.at);
        return stored.value;
      }
      calls += 1;
      const value = await load();
      const at = now();
      remember(key, value, at);
      // Only plain data is shared (it travels as JSON); anything else stays in this instance.
      if (shared && isPlainData(value)) await shared.set(key, value, at).catch(() => {});
      return value;
    })();
    inFlight.set(key, request);
    try { return await request; } finally { inFlight.delete(key); }
  }
  cached.calls = () => calls;
  cached.clear = () => { entries.clear(); inFlight.clear(); calls = 0; };
  return cached;
}

function isPlainData(value) {
  try { return value !== undefined && isDeepStrictEqual(JSON.parse(JSON.stringify(value)), value); } catch { return false; }
}

export const providerCache = createServerCache({ shared: createSharedCacheStore() });

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
