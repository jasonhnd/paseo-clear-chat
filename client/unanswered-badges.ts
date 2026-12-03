import React, { useSyncExternalStore } from "react";
import type { UnansweredQuestionRow, UnansweredQuestionsResult } from "../shared/unanswered-questions";
import { visibleUnansweredRows, type UnansweredCardKey } from "../shared/unanswered-questions";
import { listOptionSessions, optionSessionVersion, subscribeOptionSession } from "./option-session";
import {
  areEnhancerPreferencesReady,
  getEnhancerPreferences,
  getEnhancerPreferencesError,
  subscribeEnhancerPreferences,
  useEnhancerPreferences,
  useEnhancerPreferencesError,
} from "./preferences";
import { currentTimers, type FeedTimers } from "./my-messages-clock";

/**
 * Sidebar "unanswered questions" counts (v1).
 *
 * The count is the number of lettered questions still waiting, not the number of
 * conversations: a reply that asks two questions adds two.
 *
 * 1. Source: the existing `history.unanswered` answer, unchanged. That method already
 *    decides what a waiting question is (latest reply asks lettered questions, the turn
 *    has ended, no human message after it, top-level conversation active in the last seven
 *    days). This module adds no question detection of its own. The two client-only
 *    exclusions the "What I said" block applies - a card dismissed with "Not options" and
 *    a card whose send is counting down or in flight - apply here too, so both surfaces
 *    agree while the page is open.
 * 2. One shared source per client. The store below is created once at client registration;
 *    every workspace row badge, the sidebar row and any other reader subscribe to its
 *    snapshot. Rendering N badges never costs N RPC calls, and one RPC failure keeps the
 *    previous rows instead of showing zero.
 * 3. Workspace mapping: the daemon's rows carry no workspace id. The store reads the
 *    agent directory (`agents.list`) and maps each row's `agentId` through the agent's
 *    `workspaceId`. A row whose agent is not in that directory is counted in the sidebar
 *    total and in no workspace badge. Agents that move between workspaces are re-mapped
 *    when the directory or an `agent_update` says so.
 * 4. Refresh: once at start, at most once every `UNANSWERED_BADGE_REFRESH_MS` while the
 *    plugin is loaded, and once after a turn ends. A turn end is seen on the
 *    `agent_update` stream (`running` to any other status); several ends inside
 *    `UNANSWERED_BADGE_TURN_END_DELAY_MS` share one scan. A host without that stream
 *    falls back to status changes between directory reads. A hidden page skips the
 *    interval scan and refreshes when it becomes visible again. A slow scan does not
 *    stack: a refresh requested while one runs is coalesced into one follow-up.
 * 5. The setting `showUnansweredCounts` (default on) gates both surfaces. While the
 *    settings read is still running nothing is shown and no scan is spent; a failed read
 *    keeps the default. Turning the switch off hides both and stops the interval scan;
 *    turning it on scans once immediately.
 *
 * Known limits, all inherited from the shared list unless noted:
 *
 * - Only the seven-day activity window is counted; an older waiting reply is not.
 * - The RPC reads candidates within its 1.5-second budget and four read lanes. A
 *   conversation it could not check (budget, a hung read, a capped page) is simply absent
 *   from `rows`, so the badge undercounts until a later refresh. Unlike the separate
 *   question-notification scan there is no 40-conversation cap here; the directory page
 *   walk and the read budget are the practical limits.
 * - A dismissed card and a card being sent are removed immediately on this client, but
 *   another client's dismissal reaches this one only through the shared settings read.
 * - The workspace badge is a `WorkspaceRowBadge`, which has no press handler in plugin
 *   0.18.2, so pressing it does nothing. The "What I said" sidebar row itself opens the
 *   page.
 * - Agent mapping reads one directory page per refresh. An agent missing from that page
 *   (another page, or archived between reads) leaves its rows in the total only.
 */

export const UNANSWERED_BADGE_REFRESH_MS = 60_000;
/** Several turns ending together share one scan. */
export const UNANSWERED_BADGE_TURN_END_DELAY_MS = 400;

/** One agent as the directory or an update reports it; only these fields are read. */
export interface UnansweredBadgeAgentEntry {
  readonly id?: string;
  readonly workspaceId?: string;
  readonly status?: string;
}

export interface UnansweredBadgeAgentUpdate {
  readonly kind?: string;
  readonly agent?: UnansweredBadgeAgentEntry;
}

/**
 * The part of `PaseoApi["agents"]` this store uses. The real object is structurally wider;
 * it is cast at registration so the store stays testable without a daemon.
 */
export interface UnansweredBadgeAgentDirectory {
  list?(options?: { subscribe?: Record<string, never> }): Promise<{
    entries?: readonly { agent?: UnansweredBadgeAgentEntry }[];
    subscription?: { release?: () => Promise<void> } | null;
  } | null | undefined>;
  subscribe?(listener: (update: UnansweredBadgeAgentUpdate) => void): () => void;
}

export interface UnansweredBadgeSnapshot {
  /** The last good rows. Empty before the first answer and when the host has no method. */
  readonly rows: readonly UnansweredQuestionRow[];
  /** agentId to workspaceId, from the latest directory answer and updates. */
  readonly workspaces: ReadonlyMap<string, string>;
  /** The last refresh failed; the fields above are the last good answer. */
  readonly stale: boolean;
  /** The host has no `history.unanswered` method. */
  readonly unsupported: boolean;
}

const EMPTY_SNAPSHOT: UnansweredBadgeSnapshot = Object.freeze({
  rows: Object.freeze([]) as readonly UnansweredQuestionRow[],
  workspaces: new Map<string, string>(),
  stale: false,
  unsupported: false,
});

export interface UnansweredBadgeCounts {
  /** Every waiting question, including rows whose workspace is unknown. */
  readonly total: number;
  /** Sums per workspace; unmapped rows are absent from this map. */
  readonly byWorkspace: ReadonlyMap<string, number>;
}

/**
 * Add each row's `questionCount` to its workspace and to the total. A row whose agent has
 * no workspace is still part of the total; it cannot be attributed to a row badge.
 */
export function countUnansweredQuestions(
  rows: readonly UnansweredQuestionRow[],
  workspaces: ReadonlyMap<string, string>,
): UnansweredBadgeCounts {
  const byWorkspace = new Map<string, number>();
  let total = 0;
  for (const row of rows) {
    total += row.questionCount;
    const workspaceId = workspaces.get(row.agentId);
    if (!workspaceId) continue;
    byWorkspace.set(workspaceId, (byWorkspace.get(workspaceId) ?? 0) + row.questionCount);
  }
  return { total, byWorkspace };
}

/**
 * The rows both count surfaces show: the daemon's rows minus a card dismissed with
 * "Not options" and minus a card whose send is counting down or in flight. This is the
 * same pair of client-only states the "What I said" block removes.
 */
export function countableUnansweredRows(
  rows: readonly UnansweredQuestionRow[],
): UnansweredQuestionRow[] {
  const dismissed = getEnhancerPreferences().dismissedOptionReplies;
  const pending: UnansweredCardKey[] = [];
  for (const row of rows) {
    if (listOptionSessions(row.agentId).some(session => session.at === row.askedAt
      && (session.holdUntil !== null || session.sendState === "sending"))) {
      pending.push({ agentId: row.agentId, at: row.askedAt });
    }
  }
  return visibleUnansweredRows(rows, dismissed, pending);
}

export interface UnansweredBadgeStoreOptions {
  /** The `history.unanswered` call, already bound to the client's RPC. */
  request: () => Promise<UnansweredQuestionsResult>;
  agents?: UnansweredBadgeAgentDirectory | null;
  /** The switch, read at every decision; defaults to the stored preference. */
  isEnabled?: () => boolean;
  subscribeEnabled?: (listener: () => void) => () => void;
  timers?: FeedTimers;
  isDocumentVisible?: () => boolean;
  subscribeVisibility?: (listener: () => void) => () => void;
}

export interface UnansweredBadgeStore {
  /** Starts the first scan and the interval; resolves when the first scan settles. */
  start(): Promise<void>;
  /** Waits for the current scan and any coalesced follow-up. */
  idle(): Promise<void>;
  /** One scan now, shared with a scan already running. */
  refresh(): Promise<void>;
  stop(): void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): UnansweredBadgeSnapshot;
}

/** The settings read is authoritative once it answers; otherwise the default is on. */
function defaultEnabled(): boolean {
  if (!areEnhancerPreferencesReady() && getEnhancerPreferencesError() === null) return false;
  return getEnhancerPreferences().showUnansweredCounts !== false;
}

function documentIsVisible(): boolean {
  const document = (globalThis as { document?: { visibilityState?: string } }).document;
  return document === undefined || document.visibilityState !== "hidden";
}

function subscribeDocumentVisibility(listener: () => void): () => void {
  const document = (globalThis as {
    document?: {
      addEventListener?: (type: string, handler: () => void) => void;
      removeEventListener?: (type: string, handler: () => void) => void;
    };
  }).document;
  if (typeof document?.addEventListener !== "function") return () => {};
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener?.("visibilitychange", listener);
}

let activeStore: UnansweredBadgeStore | null = null;
let activeReady: Promise<void> = Promise.resolve();

/**
 * Create the client's one shared source. Every badge surface subscribes to this store;
 * nothing else calls `history.unanswered` for a count.
 */
export function createUnansweredBadgeStore(options: UnansweredBadgeStoreOptions): UnansweredBadgeStore {
  const request = options.request;
  const agents = options.agents ?? null;
  const enabled = options.isEnabled ?? defaultEnabled;
  const subscribeEnabled = options.subscribeEnabled ?? subscribeEnhancerPreferences;
  const timers = options.timers ?? currentTimers();
  const visible = options.isDocumentVisible ?? documentIsVisible;
  const subscribeVisibility = options.subscribeVisibility ?? subscribeDocumentVisibility;
  const hasAgentStream = typeof agents?.subscribe === "function";

  let snapshot: UnansweredBadgeSnapshot = EMPTY_SNAPSHOT;
  const listeners = new Set<() => void>();
  const statuses = new Map<string, string>();
  let started = false;
  let stopped = false;
  let timer: unknown = null;
  let turnEndTimer: unknown = null;
  let inFlight: Promise<void> | null = null;
  let queued = false;
  let stopAgentEvents: (() => void) | null = null;
  let directorySubscription: { release?: () => Promise<void> } | null = null;
  let stopEnabledListener: () => void = () => {};
  let stopVisibilityListener: () => void = () => {};
  /** The last switch value acted on; an unrelated settings write must not trigger a scan. */
  let enabledState = false;

  function emit(
    rows: readonly UnansweredQuestionRow[],
    workspaces: ReadonlyMap<string, string>,
    stale: boolean,
    unsupported: boolean,
  ): void {
    if (rows === snapshot.rows && workspaces === snapshot.workspaces
      && stale === snapshot.stale && unsupported === snapshot.unsupported) return;
    snapshot = Object.freeze({ rows, workspaces, stale, unsupported });
    for (const listener of [...listeners]) listener();
  }

  function scheduleTurnEnd(): void {
    if (turnEndTimer !== null || stopped) return;
    turnEndTimer = timers.set(() => {
      turnEndTimer = null;
      if (!stopped) void refresh();
    }, UNANSWERED_BADGE_TURN_END_DELAY_MS);
  }

  function noteStatus(agentId: string, status: string, fromStream: boolean): void {
    const previous = statuses.get(agentId);
    statuses.set(agentId, status);
    // A host with the stream is driven by the stream; listing every minute would otherwise
    // schedule a redundant scan right after the scan that observed the same change.
    if (previous === "running" && status !== "running" && (fromStream || !hasAgentStream)) {
      scheduleTurnEnd();
    }
  }

  function noteAgent(agent: UnansweredBadgeAgentEntry): void {
    if (!agent.id) return;
    if (agent.workspaceId && snapshot.workspaces.get(agent.id) !== agent.workspaceId) {
      const next = new Map(snapshot.workspaces);
      next.set(agent.id, agent.workspaceId);
      emit(snapshot.rows, next, snapshot.stale, snapshot.unsupported);
    }
    if (typeof agent.status === "string") noteStatus(agent.id, agent.status, true);
  }

  function attachAgentEvents(): void {
    if (stopAgentEvents !== null || stopped || !agents?.subscribe) return;
    try {
      const stop = agents.subscribe(update => {
        if (update?.kind !== "upsert" || !update.agent) return;
        noteAgent(update.agent);
      });
      if (typeof stop === "function") stopAgentEvents = stop;
    } catch {
      // The directory read still maps agents; only turn-end pushes are lost.
    }
  }

  async function readAgents(): Promise<ReadonlyMap<string, string> | null> {
    if (!agents?.list) return null;
    try {
      const result = await agents.list(directorySubscription === null ? { subscribe: {} } : undefined);
      if (result?.subscription && directorySubscription === null && !stopped) {
        directorySubscription = result.subscription;
        attachAgentEvents();
      }
      const found = new Map<string, string>();
      for (const entry of result?.entries ?? []) {
        const agent = entry?.agent;
        if (!agent?.id) continue;
        if (agent.workspaceId) found.set(agent.id, agent.workspaceId);
        if (typeof agent.status === "string") noteStatus(agent.id, agent.status, false);
      }
      return found;
    } catch {
      return null;
    }
  }

  async function runRefresh(): Promise<void> {
    const [directory, answer] = await Promise.allSettled([
      readAgents(),
      Promise.resolve().then(request),
    ]);
    if (stopped) return;
    const workspaces = directory.status === "fulfilled" && directory.value !== null
      ? directory.value
      : snapshot.workspaces;
    let rows = snapshot.rows;
    let stale = false;
    let unsupported = snapshot.unsupported;
    if (answer.status === "fulfilled") {
      const result = answer.value as UnansweredQuestionsResult | null | undefined;
      if (result && Array.isArray(result.rows)) {
        unsupported = result.unsupported === true;
        rows = unsupported ? [] : result.rows;
      } else {
        // A malformed answer must not replace good rows with an empty list.
        stale = true;
      }
    } else {
      // A failed refresh keeps the last counts visible; the next scan retries.
      stale = true;
    }
    emit(rows, workspaces, stale, unsupported);
  }

  function refresh(): Promise<void> {
    if (!started || stopped || !enabled()) return Promise.resolve();
    if (inFlight !== null) {
      queued = true;
      return inFlight;
    }
    const run = runRefresh().finally(() => {
      if (inFlight === run) inFlight = null;
      if (queued) {
        queued = false;
        if (!stopped && enabled()) void refresh();
      }
    });
    inFlight = run;
    return run;
  }

  function clearTimer(): void {
    if (timer === null) return;
    timers.clear(timer);
    timer = null;
  }

  function arm(): void {
    if (timer !== null || !started || stopped || !enabled()) return;
    timer = timers.set(() => {
      timer = null;
      if (stopped) return;
      if (enabled() && visible()) void refresh();
      // Keep the cadence even while the page is hidden: the next visible tick scans, and a
      // visibility change scans immediately.
      arm();
    }, UNANSWERED_BADGE_REFRESH_MS);
  }

  async function idle(): Promise<void> {
    for (;;) {
      const current = inFlight;
      if (current === null) {
        if (!queued) return;
        await Promise.resolve();
        continue;
      }
      await current.catch(() => {});
    }
  }

  function start(): Promise<void> {
    if (started) return idle();
    started = true;
    enabledState = enabled();
    stopEnabledListener = subscribeEnabled(() => {
      if (stopped) return;
      const next = enabled();
      if (next === enabledState) return;
      enabledState = next;
      if (!next) {
        clearTimer();
        return;
      }
      void refresh();
      arm();
    });
    stopVisibilityListener = subscribeVisibility(() => {
      if (!stopped && visible()) void refresh();
    });
    // Listen before the first listing so a turn that ends during it is not lost. A host that
    // only delivers updates while its own list stream is held still needs the listing below.
    attachAgentEvents();
    const first = refresh();
    arm();
    return first;
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    started = false;
    clearTimer();
    if (turnEndTimer !== null) {
      timers.clear(turnEndTimer);
      turnEndTimer = null;
    }
    stopEnabledListener();
    stopVisibilityListener();
    stopEnabledListener = () => {};
    stopVisibilityListener = () => {};
    stopAgentEvents?.();
    stopAgentEvents = null;
    const subscription = directorySubscription;
    directorySubscription = null;
    if (subscription?.release) void subscription.release().catch(() => {});
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  return {
    start,
    idle,
    refresh,
    stop,
    subscribe,
    getSnapshot: () => snapshot,
  };
}

/**
 * Start the client's shared store, replacing one left by an earlier registration (a host
 * that re-contributes the plugin). The returned cleanup stops it and removes the badge.
 */
export function startUnansweredBadges(options: UnansweredBadgeStoreOptions): () => void {
  activeStore?.stop();
  const store = createUnansweredBadgeStore(options);
  activeStore = store;
  activeReady = store.start();
  return () => {
    store.stop();
    if (activeStore === store) {
      activeStore = null;
      activeReady = Promise.resolve();
    }
  };
}

/** Resolves when the first scan of the current store settled; used by tests and callers. */
export function unansweredBadgesReady(): Promise<void> {
  return activeReady;
}

/** One scan now on the current store; a no-op when no client is registered. */
export function refreshUnansweredBadges(): Promise<void> {
  return activeStore?.refresh() ?? Promise.resolve();
}

const NO_STORE_SUBSCRIBE = () => () => {};
const NO_STORE_SNAPSHOT = () => EMPTY_SNAPSHOT;

export function useUnansweredBadgeSnapshot(): UnansweredBadgeSnapshot {
  return useSyncExternalStore(
    activeStore?.subscribe ?? NO_STORE_SUBSCRIBE,
    activeStore?.getSnapshot ?? NO_STORE_SNAPSHOT,
    activeStore?.getSnapshot ?? NO_STORE_SNAPSHOT,
  );
}

function countsAllowed(
  preferences: ReturnType<typeof useEnhancerPreferences>,
  error: string | null,
): boolean {
  if (!areEnhancerPreferencesReady() && error === null) return false;
  return preferences.showUnansweredCounts !== false;
}

/** The questions waiting in one workspace; 0 hides the row badge. */
export function useUnansweredWorkspaceCount(workspaceId: string): number {
  const snapshot = useUnansweredBadgeSnapshot();
  const preferences = useEnhancerPreferences();
  const error = useEnhancerPreferencesError();
  const sessionVersion = useSyncExternalStore(subscribeOptionSession, optionSessionVersion, optionSessionVersion);
  return React.useMemo(() => {
    if (!countsAllowed(preferences, error) || snapshot.unsupported) return 0;
    const rows = countableUnansweredRows(snapshot.rows);
    return countUnansweredQuestions(rows, snapshot.workspaces).byWorkspace.get(workspaceId) ?? 0;
  }, [snapshot, preferences, error, sessionVersion, workspaceId]);
}

/** Every waiting question on this host; 0 hides the sidebar total. */
export function useUnansweredTotalCount(): number {
  const snapshot = useUnansweredBadgeSnapshot();
  const preferences = useEnhancerPreferences();
  const error = useEnhancerPreferencesError();
  const sessionVersion = useSyncExternalStore(subscribeOptionSession, optionSessionVersion, optionSessionVersion);
  return React.useMemo(() => {
    if (!countsAllowed(preferences, error) || snapshot.unsupported) return 0;
    return countUnansweredQuestions(countableUnansweredRows(snapshot.rows), snapshot.workspaces).total;
  }, [snapshot, preferences, error, sessionVersion]);
}
