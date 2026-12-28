import type { PaseoApi } from "@getpaseo/client";

/**
 * The host API the plugin server keeps for its background work.
 *
 * On hosts that hand the plugin `server.paseo` (Paseo 0.23.0 and later) that object is the
 * plugin's own connection: it lives as long as the plugin, and the lifecycle hooks receive
 * the same one. An RPC call's `context.paseo` is something else — the host opens a client
 * scoped to that call and disposes it as its handler returns, and using it afterwards throws
 * "Caller-scoped context.paseo cannot be used after its handler returned; use the current
 * handler's context.paseo or server.paseo." So the handle remembered here is taken from
 * `server.paseo` at start, hooks and background runs use it, and an RPC call's handle is
 * never remembered on such a host.
 *
 * Older hosts have no `server.paseo`. There, the RPC contexts and the lifecycle hooks all
 * share one long-lived handle and the first one seen is remembered, as before: a daemon that
 * has served no call and no turn has no new conversation to archive either.
 *
 * One per plugin process; tests reset it so a case never inherits another's handle.
 */
let remembered: PaseoApi | null = null;
/** The plugin's own handle from `server.paseo`, when the host provides one. */
let startup: PaseoApi | null = null;

function handleOf(value: unknown): PaseoApi | null {
  return value && typeof value === "object" ? value as PaseoApi : null;
}

/**
 * Remember `server.paseo` once at plugin start. Returns true when the host provides one:
 * from then on every RPC call handle is scoped to its call and must not displace this one.
 */
export function rememberStartupPaseo(server: unknown): boolean {
  const paseo = handleOf((server as { paseo?: unknown } | null | undefined)?.paseo);
  if (!paseo) return false;
  startup = paseo;
  remembered = paseo;
  return true;
}

export function rememberPaseo(paseo: PaseoApi | null | undefined): void {
  // A host with `server.paseo` scopes every RPC call's handle to that call; it is disposed
  // the moment its handler returns, so remembering it would replace a handle that outlives
  // the call with one the background run can no longer use.
  if (startup) return;
  const handle = handleOf(paseo);
  if (handle) remembered = handle;
}

/** True when the host handed the plugin its own `server.paseo` at start (Paseo 0.23.0+). */
export function hasStartupPaseo(): boolean {
  return startup !== null;
}

export function currentPaseo(): PaseoApi | null {
  return remembered;
}

export function forgetPaseo(): void {
  remembered = null;
  startup = null;
}
