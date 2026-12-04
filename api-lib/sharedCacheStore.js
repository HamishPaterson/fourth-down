// The shared layer of the provider cache (api-lib/serverCache.js): one row per answer in
// public.server_cache (supabase/server_cache.sql), read and written with the server's own key.
// Never reached from the browser. Any problem (table not created yet, no server key, a slow
// database) switches it off or skips it, and the app carries on with the in-memory layer.
import { Buffer } from "node:buffer";
import process from "node:process";
import { gunzipSync, gzipSync } from "node:zlib";
import { createClient } from "@supabase/supabase-js";

export const SERVER_CACHE_TABLE = "server_cache";
// Reads sit in front of a page load, so they give up quickly; writes can take longer. A caller
// whose answer is slow to rebuild may wait longer (a new server instance's first read is slower).
export const READ_TIMEOUT_MS = 1500;
const WRITE_TIMEOUT_MS = 5000;
const MISSING = /42P01|PGRST205|does not exist|schema cache/i;
// Big answers (the Sleeper player list is a few MB) are stored gzipped, about a tenth the size.
const COMPRESS_OVER_CHARS = 200_000;

export function packValue(value) {
  const json = JSON.stringify(value);
  return json.length > COMPRESS_OVER_CHARS ? { __gzip: gzipSync(json).toString("base64") } : value;
}

export function unpackValue(stored) {
  return stored && typeof stored === "object" && typeof stored.__gzip === "string"
    ? JSON.parse(gunzipSync(Buffer.from(stored.__gzip, "base64")).toString("utf8"))
    : stored;
}

const withTimeout = (promise, ms) => Promise.race([promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error("Shared cache timed out")), ms).unref?.())]);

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
    async get(cacheKey, { timeoutMs = READ_TIMEOUT_MS } = {}) {
      if (off) return null;
      const { data, error } = await withTimeout(db().from(SERVER_CACHE_TABLE).select("value,cached_at").eq("key", cacheKey).maybeSingle(), timeoutMs);
      if (error) failed(error);
      return data ? { value: unpackValue(data.value), at: Date.parse(data.cached_at) } : null;
    },
    async set(cacheKey, value, at) {
      if (off) return;
      const { error } = await withTimeout(db().from(SERVER_CACHE_TABLE)
        .upsert({ key: cacheKey, value: packValue(value), cached_at: new Date(at).toISOString() }, { onConflict: "key" }), WRITE_TIMEOUT_MS);
      if (error) failed(error);
    },
    get off() { return off; },
  };
}
