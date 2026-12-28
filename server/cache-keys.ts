/**
 * Cache keys for readings made through a caller-scoped host handle.
 *
 * Paseo 0.23.0 hands every RPC call its own `context.paseo`: the host opens a client scoped
 * to the call and disposes it in the same step that returns the handler's answer (see
 * `plugin-process.js` `openScopedPaseo` / `invoke`). A cache keyed by that object can never
 * be hit twice, and a lifecycle hook — which receives the long-lived `server.paseo` — can
 * never invalidate what an RPC call stored under it. Caches that survive a call therefore
 * key on who is asking: one key object per account and session.
 *
 * Both `context.account.id` and `context.origin.sessionId` have to be present. One without
 * the other does not name a caller two calls may share (their permission scopes can differ),
 * so a call missing either keeps its own handle as the key and shares nothing. Hosts before
 * 0.23.0 carry neither field and hand every call the same handle, which is the key they
 * always had.
 *
 * The table is bounded: the account+session pair that has gone unused longest loses its key
 * object, and that key object then lives only as long as the cache entries that still
 * reference it.
 */

/** Account+session pairs that keep one key object; the oldest unused pair is evicted first. */
export const CALLER_KEY_LIMIT = 64;

let keys = new Map<string, object>();
/** The key for a handle a call was handed, so readers that only get the handle find it. */
let byHandle = new WeakMap<object, object>();

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** What an RPC handler context carries on 0.23.0: its own handle, the caller and the origin. */
export interface CallerContext {
  paseo?: unknown;
  account?: unknown;
  origin?: unknown;
}

/**
 * The cache key for one RPC call. Registers the call's handle under that key, so a reader
 * further down (the project-less verification, the unanswered scan) that only receives
 * `context.paseo` resolves the same key. A context without a handle has no key.
 */
export function callerCacheKey(context: CallerContext | null | undefined): object | null {
  const paseo = context?.paseo;
  if (!paseo || typeof paseo !== "object") return null;
  const account = context?.account;
  const origin = context?.origin;
  const accountId = text((account as { id?: unknown } | null | undefined)?.id);
  const sessionId = text((origin as { sessionId?: unknown } | null | undefined)?.sessionId);
  if (accountId === null || sessionId === null) {
    // Nothing names two calls as the same caller: the handle is the key, exactly as on a host
    // where every call shares one handle.
    return paseo;
  }
  const pair = `${accountId}\u0000${sessionId}`;
  let key = keys.get(pair);
  if (key === undefined) {
    key = {};
    keys.set(pair, key);
    while (keys.size > CALLER_KEY_LIMIT) {
      const oldest = keys.keys().next().value;
      if (oldest === undefined) break;
      keys.delete(oldest);
    }
  } else {
    // Re-insert: the pair that has gone unused longest is the one evicted first.
    keys.delete(pair);
    keys.set(pair, key);
  }
  byHandle.set(paseo, key);
  return key;
}

/**
 * The cache key for a handle the caller already holds: a hook's or the background run's (the
 * plugin's own `server.paseo`), an RPC call's (registered by `callerCacheKey`), or a test's
 * stand-in. A handle that was never registered is its own key, as every handle was before
 * 0.23.0.
 */
export function cacheKeyOf(paseo: unknown): object | null {
  if (!paseo || typeof paseo !== "object") return null;
  return byHandle.get(paseo) ?? paseo;
}

/** Test hook: drop every account+session key object and every handle registration. */
export function clearCallerCacheKeys(): void {
  keys = new Map();
  byHandle = new WeakMap();
}

/** Test hook: how many account+session pairs currently hold a key object. */
export function callerKeyCount(): number {
  return keys.size;
}
