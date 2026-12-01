import type { PaseoApi } from "@getpaseo/client";

/**
 * The host API the plugin server was last handed.
 *
 * Two places receive it: an RPC call's context and a lifecycle hook's context. Neither is
 * available at plugin start — `PluginServerContext` has no `paseo` of its own — so the
 * background archive run needs one remembered from whichever came first. Until one has, the
 * run does nothing and says nothing: a daemon that has served no call and no turn has no new
 * conversation to archive either.
 *
 * One per plugin process; tests reset it so a case never inherits another's handle.
 */
let remembered: PaseoApi | null = null;

export function rememberPaseo(paseo: PaseoApi | null | undefined): void {
  if (paseo && typeof paseo === "object") remembered = paseo;
}

export function currentPaseo(): PaseoApi | null {
  return remembered;
}

export function forgetPaseo(): void {
  remembered = null;
}
