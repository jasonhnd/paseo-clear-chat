import { useEffect, useRef, useSyncExternalStore } from "react";
import * as PluginClient from "@getpaseo/plugin/client";
import { currentTimers } from "./my-messages-clock";

/**
 * Which plugin RPC callers have been refused for lack of permission in this client.
 *
 * Each caller reports its own source so a working surface does not clear another surface's
 * refusal. The answer card reads this to explain a missing speed line once instead of
 * leaving it blank; the flag clears as soon as that caller succeeds again (for example after
 * the host grants the permission and the page reconnects).
 */

export type AccessDeniedSource = "history" | "unanswered" | "ledger" | "outcomes" | "settings";

/** How often a refused surface asks again while the page stays visible. */
export const ACCESS_DENIED_RETRY_MS = 5 * 60_000;
/** A refused page shown again asks again once the last ask finished this long ago. */
export const ACCESS_DENIED_SHOWN_RETRY_MS = 10_000;

const denied = new Set<AccessDeniedSource>();
const listeners = new Set<() => void>();
const retryListeners = new Set<() => void>();
let retryTimer: { handle: unknown; timers: ReturnType<typeof currentTimers> } | null = null;

function publish(): void {
  for (const listener of listeners) listener();
}

function documentVisible(): boolean {
  const document = (globalThis as { document?: { visibilityState?: string } }).document;
  return document === undefined || document.visibilityState !== "hidden";
}

function clearRetryTimer(): void {
  if (retryTimer === null) return;
  retryTimer.timers.clear(retryTimer.handle);
  retryTimer = null;
}

function armRetryTimer(): void {
  if (retryTimer !== null || retryListeners.size === 0) return;
  const timers = currentTimers();
  const handle = timers.set(() => {
    retryTimer = null;
    if (retryListeners.size === 0) return;
    if (documentVisible()) {
      for (const listener of [...retryListeners]) listener();
    }
    armRetryTimer();
  }, ACCESS_DENIED_RETRY_MS);
  retryTimer = { handle, timers };
}

/**
 * Registers a callback for the one shared low-frequency retry. The single timer runs while
 * at least one surface is refused and stops when the last one leaves or recovers.
 */
export function subscribeAccessDeniedRetry(listener: () => void): () => void {
  retryListeners.add(listener);
  armRetryTimer();
  return () => {
    if (!retryListeners.delete(listener)) return;
    if (retryListeners.size === 0) clearRetryTimer();
  };
}

/** Asks every refused surface to try again now (used when the host connection returns). */
export function retryAccessDeniedNow(): void {
  for (const listener of [...retryListeners]) listener();
}

export function noteAccessDenied(source: AccessDeniedSource): void {
  if (denied.has(source)) return;
  denied.add(source);
  publish();
}

export function noteAccessRestored(source: AccessDeniedSource): void {
  if (!denied.delete(source)) return;
  publish();
}

export function isAnyAccessDenied(): boolean {
  return denied.size > 0;
}

const subscribeDenied = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function useAnyAccessDenied(): boolean {
  return useSyncExternalStore(subscribeDenied, isAnyAccessDenied, isAnyAccessDenied);
}

interface HostSummaryLike {
  readonly serverId: string;
  readonly status: string;
}

const useHostsHook = (PluginClient as unknown as {
  useHosts?: () => readonly HostSummaryLike[];
}).useHosts;

/**
 * Retries once when this plugin's host comes back online. The host exposes the connection
 * state only as a hook, and an older host has none: the shared timer still covers it.
 */
export function useAccessDeniedReconnect(serverId: string | undefined): void {
  if (typeof useHostsHook !== "function") return;
  const hosts = useHostsHook();
  const online = serverId === undefined
    ? undefined
    : hosts.some(host => host.serverId === serverId && host.status === "online");
  const previous = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    if (online === undefined) return;
    const before = previous.current;
    previous.current = online;
    if (before === false && online) retryAccessDeniedNow();
  }, [online]);
}

/** Test-only reset for the module-level store. */
export function resetAccessDeniedState(): void {
  denied.clear();
  clearRetryTimer();
  publish();
}
