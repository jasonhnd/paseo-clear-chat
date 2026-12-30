/**
 * Recognizes the host's refusal when the caller lacks the permission a plugin RPC or
 * subscription requires.
 *
 * Paseo 0.23.0 answers such a call with an `rpc_error` carrying the stable code
 * `access_denied` (and the message `Session is not authorized for plugin RPC <plugin>.<method>`).
 * The browser client turns that payload into a `DaemonRpcError`, so a delivered error keeps
 * `code`. Older or serialized errors may drop `code`; only then is the exact fixed sentence
 * from the host runtime accepted, together with the server-side error name. Connection loss,
 * timeouts, an unavailable plugin and an unknown method match none of these.
 */

export const ACCESS_DENIED_CODE = "access_denied";

const DENIED_MESSAGE = /^Session is not authorized for plugin RPC [A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/;

export function isAccessDeniedError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { code?: unknown; name?: unknown; message?: unknown };
  if (value.code === ACCESS_DENIED_CODE) return true;
  if (value.name === "PluginAccessDeniedError") return true;
  return typeof value.message === "string" && DENIED_MESSAGE.test(value.message);
}
