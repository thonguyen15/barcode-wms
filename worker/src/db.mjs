import { createClient } from "@libsql/client/web";

let cachedClient = null;
let cachedKey = "";
const ensuredByDb = new WeakMap();

/** Return the Turso client of this environment, reused across requests in the isolate. */
export function getDb(env) {
  if (env?.__DB_CLIENT) return env.__DB_CLIENT;
  const url = String(env?.TURSO_DATABASE_URL || "");
  const authToken = String(env?.TURSO_AUTH_TOKEN || "");
  const key = `${url}|${authToken}`;
  if (!cachedClient || cachedKey !== key) {
    cachedClient = createClient({ url, authToken });
    cachedKey = key;
  }
  return cachedClient;
}

/** Run a one-time schema check per DB client instance, caching success in memory. */
export async function ensureOnce(db, key, fn) {
  if (!db) return fn();
  let set = ensuredByDb.get(db);
  if (set && set.has(key)) return;
  await fn();
  if (!set) {
    set = new Set();
    ensuredByDb.set(db, set);
  }
  set.add(key);
}

/** Run statements in one round trip and return one result set per statement. */
export async function batch(env, statements) {
  return getDb(env).batch(statements);
}
