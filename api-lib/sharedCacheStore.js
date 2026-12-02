// The shared layer of the provider cache (api-lib/serverCache.js): one row per answer in
// public.server_cache (supabase/server_cache.sql), read and written with the server's own key.
// Never reached from the browser. Any problem (table not created yet, no server key, a slow
// database) switches it off or skips it, and the app carries on with the in-memory layer.
import { createClient } from "@supabase/supabase-js";

export const SERVER_CACHE_TABLE = "server_cache";
const TIMEOUT_MS = 1500;
const MISSING = /42P01|PGRST205|does not exist|schema cache/i;

const withTimeout = (promise) => Promise.race([promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error("Shared cache timed out")), TIMEOUT_MS).unref?.())]);

export function createSharedCacheStore({ env = process.env, createClientImpl = createClient } = {}) {
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY;
  if (!url || !key) return null;
  let client = null, off = false;
  const db = () => (client ||= createClientImpl(url, key, { auth: { persistSession: false, autoRefreshToken: false } }));
  const failed = (error) => {
    if (MISSING.test(`${error?.code || ""} ${error?.message || ""}`)) off = true;
    throw new Error("Shared cache unavailable");
  };
  return {
    async get(cacheKey) {
      if (off) return null;
      const { data, error } = await withTimeout(db().from(SERVER_CACHE_TABLE).select("value,cached_at").eq("key", cacheKey).maybeSingle());
      if (error) failed(error);
      return data ? { value: data.value, at: Date.parse(data.cached_at) } : null;
    },
    async set(cacheKey, value, at) {
      if (off) return;
      const { error } = await withTimeout(db().from(SERVER_CACHE_TABLE)
        .upsert({ key: cacheKey, value, cached_at: new Date(at).toISOString() }, { onConflict: "key" }));
      if (error) failed(error);
    },
    get off() { return off; },
  };
}
