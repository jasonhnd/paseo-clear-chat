import React, { useSyncExternalStore } from "react";
import type {
  UnansweredConversation,
  UnansweredQuestionRow,
  UnansweredQuestionsInput,
  UnansweredQuestionsResult,
} from "../shared/unanswered-questions";
import { visibleUnansweredRows, sortUnansweredRows, type UnansweredCardKey } from "../shared/unanswered-questions";
import { mergePendingApprovals, pendingApprovalFrom, type PendingApprovalRow } from "../shared/pending-approvals";
import { listOptionSessions, optionSessionVersion, subscribeAnswerConfirmed, subscribeOptionSession } from "./option-session";
import {
  areEnhancerPreferencesReady,
  getEnhancerPreferences,
  getEnhancerPreferencesError,
  subscribeEnhancerPreferences,
  useEnhancerPreferences,
  useEnhancerPreferencesError,
} from "./preferences";
import { currentTimers, type FeedTimers } from "./my-messages-clock";
import { isAccessDeniedError } from "../shared/access-denied";
import { subscribeAccessDeniedRetry } from "./access-denied-state";

/**
 * Sidebar "unanswered questions" counts (v1).
 *
 * The count is the number of conversations still waiting, not the number of lettered
 * questions: one conversation is one, however many questions its reply asks. The "What I
 * said" block and every badge read the same number.
 *
 * 1. Source: the `history.unanswered` answer. That method
 *    decides what a waiting question is (the newest reply that asks lettered questions,
 *    with no human message after it while prose replies after it are skipped, the turn
 *    has ended, conversation active in the last seven days).
 *    A top-level conversation counts on its own; a foreground child counts under its
 *    parent and is labelled as a sub-agent. This module adds no question detection of its
 *    own. The two client-only exclusions the "What I said" block applies - a card dismissed
 *    with "Not options" and a card whose send is counting down or in flight - apply here
 *    too, so both surfaces agree while the page is open. Permission approvals come from
 *    agent snapshots and are independent of answer-card state. A conversation with both
 *    still counts once.
 * 2. One shared source per client. The store below is created once at client registration;
 *    every workspace row badge, the sidebar row and any other reader subscribe to its
 *    snapshot. Rendering N badges never costs N RPC calls. A partial answer never replaces
 *    a good count with zero: rows of conversations the answer did not check stay, and only
 *    a conversation read successfully with no waiting reply loses its row.
 * 3. Workspace mapping: a top-level row may carry a workspace id, but the store uses the
 *    agent directory (`agents.list`) as the authority for that agent's workspace. A child
 *    row carries its parent's workspace and counts there without a directory lookup.
 *    A row whose agent is not in that directory
 *    is counted in the sidebar total and in no workspace badge. Directory answers are
 *    merged, so a short page or a failed read never erases a mapping already known. Agents
 *    that move between workspaces are re-mapped when the directory or an `agent_update`
 *    says so.
 * 4. Refresh: once at start, at most once every `UNANSWERED_BADGE_REFRESH_MS` while the
 *    plugin is loaded, and once after a turn ends. A turn end is seen on the
 *    `agent_update` stream (`running` to any other status); several ends inside
 *    `UNANSWERED_BADGE_TURN_END_DELAY_MS` share one scan, and the scan asks the daemon to
 *    list the directory again so a reply that just finished is not hidden behind a reused
 *    `running` snapshot. An agent entering or leaving the archive on the same stream shares
 *    the scan: the directory answer drops an archived conversation, so leaving the archive
 *    needs a fresh listing to bring its row back on this page. A host without that stream falls back to status changes between
 *    directory reads. A hidden page skips both the interval scan and the turn-end scan;
 *    a turn that ended while hidden is remembered and scanned once when the page becomes
 *    visible again. A slow scan does not stack: a refresh requested while one runs is
 *    coalesced into one follow-up.
 * 5. The setting `showUnansweredCounts` (default on) gates the two count surfaces only. The
 *    scan itself follows the surfaces that show it: the switch on, or the "What I said"
 *    unanswered list mounted (`retain`). With the switch off and no list open the scan stops;
 *    turning the switch on scans at once and never shows a count frozen from before the
 *    pause. While the settings read is still running nothing is shown and no scan is spent;
 *    a failed read keeps the default.
 *
 * Known limits, all inherited from the shared list unless noted:
 *
 * - Only the seven-day activity window is counted for replies, not for pending approvals.
 * - The RPC reads candidates within its 1.5-second budget and four read lanes. A
 *   conversation it could not check (budget, a hung read, a capped page) is named in
 *   `unchecked`; its last known row is kept and marked stale. Unlike the separate
 *   question-notification scan there is no 40-conversation cap here; the directory page
 *   walk and the read budget are the practical limits.
 * - A dismissed card and a card being sent are removed immediately on this client, but
 *   another client's dismissal reaches this one only through the shared settings read.
 * - The workspace badge is a `WorkspaceRowBadge`, which has no press handler in plugin
 *   0.18.2, so pressing it does nothing. The "What I said" sidebar row itself opens the
 *   page.
 * - Agent mapping reads one directory page per refresh. An agent missing from that page
 *   keeps its last known mapping; an agent never seen is counted in the total only.
 */

export const UNANSWERED_BADGE_REFRESH_MS = 60_000;
/** Several turns ending together share one scan. */
export const UNANSWERED_BADGE_TURN_END_DELAY_MS = 400;

/** One agent as the directory or an update reports it; only these fields are read. */
export interface UnansweredBadgeAgentEntry {
  readonly id?: string;
  readonly provider?: string;
  readonly workspaceId?: string;
  readonly status?: string;
  readonly background?: boolean;
  readonly internal?: boolean;
  readonly parentAgentId?: string | null;
  readonly labels?: Readonly<Record<string, string>>;
  readonly archivedAt?: string | null;
  readonly requiresAttention?: boolean;
  readonly attentionReason?: string | null;
  readonly attentionTimestamp?: string | null;
  readonly pendingPermissions?: readonly { name?: string; metadata?: unknown }[];
}

export interface UnansweredBadgeAgentUpdate {
  readonly kind?: string;
  readonly agent?: UnansweredBadgeAgentEntry;
  /** The real host names the removed agent `agentId`; `id` only exists on an entry. */
  readonly agentId?: string;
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
  /** A directory answer was received since the store started or resumed. */
  readonly hasAnswer: boolean;
  /** The last good rows. Empty before the first answer and when the host has no method. */
  readonly rows: readonly UnansweredQuestionRow[];
  readonly permissions: readonly PendingApprovalRow[];
  /** Conversations the last answer could not check; their last known rows are in `rows`. */
  readonly unchecked: readonly UnansweredConversation[];
  /** The directory listing behind the last answer was short. */
  readonly directoryPartial: boolean;
  /** agentId to workspaceId, merged from every directory answer and update. */
  readonly workspaces: ReadonlyMap<string, string>;
  /** The last refresh was partial or failed; the fields above are the last good answer. */
  readonly stale: boolean;
  /** The host has no `history.unanswered` method. */
  readonly unsupported: boolean;
  /** The host refused `history.unanswered` for lack of permission. */
  readonly denied: boolean;
}

const EMPTY_SNAPSHOT: UnansweredBadgeSnapshot = Object.freeze({
  hasAnswer: false,
  rows: Object.freeze([]) as readonly UnansweredQuestionRow[],
  permissions: Object.freeze([]),
  unchecked: Object.freeze([]) as readonly UnansweredConversation[],
  directoryPartial: false,
  workspaces: new Map<string, string>(),
  stale: false,
  unsupported: false,
  denied: false,
});

export interface UnansweredBadgeCounts {
  /** Every waiting question, including rows whose workspace is unknown. */
  readonly total: number;
  /** Sums per workspace; unmapped rows are absent from this map. */
  readonly byWorkspace: ReadonlyMap<string, number>;
}

/**
 * Add one to each row's workspace and to the total. A conversation counts once, however
 * many questions it asks. A row whose agent has no workspace is still part of the total;
 * it cannot be attributed to a row badge.
 */
export function countUnansweredQuestions(
  rows: readonly UnansweredQuestionRow[],
  workspaces: ReadonlyMap<string, string>,
  permissions: readonly PendingApprovalRow[] = [],
): UnansweredBadgeCounts {
  const byWorkspace = new Map<string, number>();
  const waiting = new Map<string, string | null | undefined>();
  for (const row of rows) {
    // A child counts under its parent's visible workspace, never its own.
    waiting.set(row.agentId, row.parent ? row.workspaceId : workspaces.get(row.agentId));
  }
  for (const approval of permissions) {
    waiting.set(approval.agentId, approval.workspaceId ?? workspaces.get(approval.agentId));
  }
  for (const workspaceId of waiting.values()) {
    if (!workspaceId) continue;
    byWorkspace.set(workspaceId, (byWorkspace.get(workspaceId) ?? 0) + 1);
  }
  return { total: waiting.size, byWorkspace };
}

/**
 * Cards whose answer was confirmed sent and whose targeted recheck has not settled yet.
 * Their row stays hidden until the recheck replaces or keeps it, so the count never dips
 * during the countdown and flashes back at confirmation.
 */
const confirmedSendCards = new Map<string, number>();
const confirmedSendKey = (agentId: string, at: number) => `${agentId}\u0000${at}`;

/** Keep a confirmed card's row out of both surfaces until the returned release runs. */
export function holdConfirmedSend(agentId: string, at: number): () => void {
  const key = confirmedSendKey(agentId, at);
  confirmedSendCards.set(key, (confirmedSendCards.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = confirmedSendCards.get(key) ?? 0;
    if (count <= 1) confirmedSendCards.delete(key);
    else confirmedSendCards.set(key, count - 1);
  };
}

/**
 * The rows both count surfaces show: the daemon's rows minus a card dismissed with
 * "Not options" and minus a card whose send is counting down, in flight, or confirmed
 * and still waiting for its targeted recheck. This is the same pair of client-only
 * states the "What I said" block removes.
 */
export function countableUnansweredRows(
  rows: readonly UnansweredQuestionRow[],
): UnansweredQuestionRow[] {
  const dismissed = getEnhancerPreferences().dismissedOptionReplies;
  const pending: UnansweredCardKey[] = [];
  for (const row of rows) {
    if (confirmedSendCards.has(confirmedSendKey(row.agentId, row.askedAt))
      || listOptionSessions(row.agentId).some(session => session.at === row.askedAt
        && (session.holdUntil !== null || session.sendState === "sending"))) {
      pending.push({ agentId: row.agentId, at: row.askedAt });
    }
  }
  return visibleUnansweredRows([...new Map(rows.map(row => [row.agentId, row])).values()], dismissed, pending);
}

export interface MergedUnansweredAnswer {
  rows: UnansweredQuestionRow[];
  unchecked: readonly UnansweredConversation[];
  directoryPartial: boolean;
  stale: boolean;
}

/**
 * Merge one answer into the last good rows. A conversation whose page was read successfully
 * and now has no waiting reply is the only one that loses its row; a conversation the answer
 * did not check (budget, failed read, partial directory) keeps the row it had. When a
 * complete answer names its candidate window, a row whose conversation is not named has left
 * the directory - archived, deleted, or outside the seven-day window - and is dropped. An
 * answer from a daemon that does not name checked conversations is treated as complete, as
 * before; one that does not name a listed set never deletes anything.
 */
export function mergeUnansweredAnswer(
  previous: readonly UnansweredQuestionRow[],
  result: UnansweredQuestionsResult,
): MergedUnansweredAnswer {
  const incomingIds = new Set(result.rows.map(row => row.agentId));
  const checked = Array.isArray(result.checkedConversations)
    ? new Set(result.checkedConversations)
    : null;
  const listed = !result.directoryPartial && Array.isArray(result.listedConversations)
    ? new Set(result.listedConversations)
    : null;
  const merged: UnansweredQuestionRow[] = [...new Map(result.rows.map(row => [row.agentId, row])).values()];
  if (checked !== null) {
    for (const row of previous) {
      if (incomingIds.has(row.agentId) || checked.has(row.agentId)) continue;
      // A complete answer names every conversation in its candidate window. A row it does
      // not name belongs to a conversation that is no longer in the directory.
      if (listed !== null && !listed.has(row.agentId)) continue;
      merged.push(row);
    }
  }
  return {
    rows: sortUnansweredRows(merged),
    unchecked: result.unchecked,
    directoryPartial: result.directoryPartial,
    stale: result.directoryPartial || result.unchecked.length > 0,
  };
}

/** A recheck has authority over its requested IDs only, even with a complete listing. */
export function mergeUnansweredRecheck(
  previous: Pick<UnansweredBadgeSnapshot, "rows" | "unchecked">,
  result: UnansweredQuestionsResult,
  agentIds: readonly string[],
): Pick<UnansweredBadgeSnapshot, "rows" | "unchecked"> {
  const rows = new Map(previous.rows.map(row => [row.agentId, row]));
  const unchecked = new Map(previous.unchecked.map(row => [row.agentId, row]));
  const incoming = new Map(result.rows.map(row => [row.agentId, row]));
  const unread = new Map(result.unchecked.map(row => [row.agentId, row]));
  const checked = new Set(result.checkedConversations);
  const listed = !result.directoryPartial && result.listedConversations
    ? new Set(result.listedConversations) : null;
  for (const id of agentIds) {
    const stillUnchecked = unread.get(id);
    const row = incoming.get(id);
    if (stillUnchecked) {
      unchecked.set(id, stillUnchecked);
    } else if (row || checked.has(id) || (listed && !listed.has(id))) {
      unchecked.delete(id);
      if (row) rows.set(id, row);
      else rows.delete(id);
    }
  }
  return { rows: sortUnansweredRows([...rows.values()]), unchecked: [...unchecked.values()] };
}

/** A poll may have resolved part of the clicked set while the recheck was waiting. */
export function uncheckedRecheckIds(
  unchecked: readonly UnansweredConversation[], requested: readonly string[],
): string[] {
  const ids = new Set(requested);
  return unchecked.flatMap(row => ids.delete(row.agentId) ? [row.agentId] : []);
}

export interface UnansweredBadgeStoreOptions {
  /**
   * The `history.unanswered` call, already bound to the client's RPC. `fresh` asks the
   * daemon to list the directory again instead of reusing a snapshot that may still say an
   * agent is running.
   */
  request: (options?: UnansweredQuestionsInput) => Promise<UnansweredQuestionsResult>;
  agents?: UnansweredBadgeAgentDirectory | null;
  subscribeApprovalChanges?: (listener: () => void) => () => void;
  /** The switch, read at every decision; defaults to the stored preference. */
  isEnabled?: () => boolean;
  subscribeEnabled?: (listener: () => void) => () => void;
  /**
   * Re-reads the host settings when the page becomes visible. The host has no settings
   * subscription, so a switch written by another window is otherwise invisible here until
   * a reload; the next visible moment is the cheap place to pick it up.
   */
  syncPreferences?: () => Promise<void>;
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
  refresh(options?: { fresh?: boolean }): Promise<void>;
  recheckUnchecked(agentIds: readonly string[]): Promise<void>;
  /** Discover children for a composer, joining any current full scan. */
  discoverChildren(): Promise<void>;
  /**
   * Registers a surface that shows the unanswered list itself. While at least one is held,
   * the store keeps scanning even with the sidebar switch off: the switch only hides its
   * counts, it does not stop the list from following the answers. Returns the release.
   */
  retain(): () => void;
  stop(): void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): UnansweredBadgeSnapshot;
}

/** The settings read is authoritative once it answers; otherwise the default is on. */
function defaultEnabled(): boolean {
  if (!areEnhancerPreferencesReady() && getEnhancerPreferencesError() === null) return false;
  return getEnhancerPreferences().showUnansweredCounts !== false;
}

export function documentIsVisible(): boolean {
  const document = (globalThis as { document?: { visibilityState?: string } }).document;
  return document === undefined || document.visibilityState !== "hidden";
}

export function subscribeDocumentVisibility(listener: () => void): () => void {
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
/** Subscribers bound to whichever store is active; rebound when a registration replaces it. */
const activeStoreFollowers = new Set<{ listener: () => void; detach: (() => void) | null }>();

function bindActiveStoreFollower(follower: { listener: () => void; detach: (() => void) | null }): void {
  follower.detach?.();
  follower.detach = activeStore?.subscribe(follower.listener) ?? null;
}

/** Point every subscriber at the current store; a registration or removal is a change. */
function noteActiveStoreChanged(): void {
  for (const follower of [...activeStoreFollowers]) {
    bindActiveStoreFollower(follower);
    follower.listener();
  }
}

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
  const syncPreferences = options.syncPreferences ?? null;
  const hasAgentStream = typeof agents?.subscribe === "function";

  let snapshot: UnansweredBadgeSnapshot = EMPTY_SNAPSHOT;
  const listeners = new Set<() => void>();
  const statuses = new Map<string, string>();
  /** Last archive state seen per agent; an absent entry means not seen yet. */
  const archivedStates = new Map<string, boolean>();
  /** Agents the stream removed on archive, waiting to come back on unarchive. */
  const removedAgents = new Set<string>();
  let started = false;
  let stopped = false;
  let timer: unknown = null;
  let turnEndTimer: unknown = null;
  /** Whether the directory listing has succeeded once; before that there is no baseline. */
  let listedOnce = false;
  /** First-seen unarchived agents waiting for the shared delay to be rechecked together. */
  const returnedIds = new Set<string>();
  let returnedTimer: unknown = null;
  let inFlight: Promise<void> | null = null;
  let recheckInFlight = false;
  let queued = false;
  let queuedFresh = false;
  /** A turn ended while the page was hidden; the next visible moment scans once. */
  let pendingVisibleRefresh = false;
  let stopAgentEvents: (() => void) | null = null;
  let stopApprovalEvents: (() => void) | undefined;
  let stopAnswerConfirmed: (() => void) | undefined;
  /** Releases of holds this store added for confirmed sends. */
  const confirmedHolds = new Set<() => void>();
  let directorySubscription: { release?: () => Promise<void> } | null = null;
  let stopEnabledListener: () => void = () => {};
  let stopVisibilityListener: () => void = () => {};
  /** The last switch value acted on; an unrelated settings write must not trigger a scan. */
  let enabledState = false;
  /** Surfaces that show the list itself; their presence keeps the scan alive with the switch off. */
  let demand = 0;
  /** The scan loop is allowed to run right now (`enabled()` or a held list). */
  let scanActive = false;
  /** The freshness stamp of the last answer this store accepted. */
  let lastAnswerAt = 0;
  let fullRefreshFailed = false;
  let stopRetry: (() => void) | null = null;

  /** While refused, the store listens to the shared low-frequency retry. */
  function syncRetryListener(): void {
    if (snapshot.denied && stopRetry === null && !stopped) {
      stopRetry = subscribeAccessDeniedRetry(() => { if (!stopped) void refresh({ fresh: true }); });
    } else if (!snapshot.denied && stopRetry !== null) {
      stopRetry();
      stopRetry = null;
    }
  }

  function emit(
    rows: readonly UnansweredQuestionRow[],
    unchecked: readonly UnansweredConversation[],
    directoryPartial: boolean,
    workspaces: ReadonlyMap<string, string>,
    stale: boolean,
    unsupported: boolean,
    permissions: readonly PendingApprovalRow[] = snapshot.permissions,
    hasAnswer = snapshot.hasAnswer,
    denied = snapshot.denied,
  ): void {
    if (rows === snapshot.rows && unchecked === snapshot.unchecked
      && permissions === snapshot.permissions
      && directoryPartial === snapshot.directoryPartial
      && workspaces === snapshot.workspaces
      && stale === snapshot.stale && unsupported === snapshot.unsupported && hasAnswer === snapshot.hasAnswer
      && denied === snapshot.denied) return;
    snapshot = Object.freeze({ rows, permissions, unchecked, directoryPartial, workspaces, stale, unsupported, hasAnswer, denied });
    syncRetryListener();
    for (const listener of [...listeners]) listener();
  }

  /** The scan runs while its counts are on, or while a surface that shows the list is held. */
  function scanning(): boolean {
    return enabled() || demand > 0;
  }

  /**
   * Stop showing what a paused store last saw. A count from before the pause is not current:
   * the switch coming back must not paint it while the catch-up scan runs.
   */
  function resetForCatchUp(): void {
    scanActive = true;
    fullRefreshFailed = false;
    emit([], [], false, snapshot.workspaces, false, snapshot.unsupported, [], false, snapshot.denied);
  }

  function scheduleFreshScan(): void {
    if (turnEndTimer !== null || stopped) return;
    turnEndTimer = timers.set(() => {
      turnEndTimer = null;
      if (stopped) return;
      // A hidden page does no background scan. The end is not lost: becoming visible scans.
      if (!visible()) {
        pendingVisibleRefresh = true;
        return;
      }
      void refresh({ fresh: true });
    }, UNANSWERED_BADGE_TURN_END_DELAY_MS);
  }

  /**
   * A reloaded page has no baseline for an archived conversation: the listing left it out,
   * so its return arrives as the first sight of an unarchived agent. Recheck just that
   * conversation (with a fresh directory, because the daemon's cached one predates the
   * unarchive) instead of waiting for the minute scan. A burst shares one request.
   */
  function queueReturned(agentId: string): void {
    if (stopped) return;
    returnedIds.add(agentId);
    if (returnedTimer !== null) return;
    returnedTimer = timers.set(() => {
      returnedTimer = null;
      if (stopped || returnedIds.size === 0) return;
      const ids = [...returnedIds];
      returnedIds.clear();
      if (!visible()) { pendingVisibleRefresh = true; return; }
      if (!started || !scanning() || snapshot.unsupported) return;
      void (async () => {
        while (inFlight !== null) await inFlight;
        if (!started || stopped || !scanning()) return;
        await trackScan(runRecheck(ids, undefined, true), true);
      })();
    }, UNANSWERED_BADGE_TURN_END_DELAY_MS);
  }

  function noteStatus(agentId: string, status: string, fromStream: boolean): void {
    const previous = statuses.get(agentId);
    statuses.set(agentId, status);
    // A host with the stream is driven by the stream; listing every minute would otherwise
    // schedule a redundant scan right after the scan that observed the same change.
    if (previous === "running" && status !== "running" && (fromStream || !hasAgentStream)) {
      scheduleFreshScan();
    }
  }

  /**
   * Remember one agent's archive state and say whether it flipped. Only an explicit
   * stamp counts: a payload without the field says nothing about the archive, so it
   * neither records a state nor spends a scan, and the state already held stays held
   * for the next explicit stamp. First sight is the baseline.
   */
  function noteArchived(agent: UnansweredBadgeAgentEntry): boolean {
    if (!("archivedAt" in agent) || agent.archivedAt === undefined) return false;
    const archived = agent.archivedAt !== null;
    const previous = archivedStates.get(agent.id as string);
    archivedStates.set(agent.id as string, archived);
    return previous !== undefined && previous !== archived;
  }

  function noteAgent(agent: UnansweredBadgeAgentEntry): void {
    if (!agent.id) return;
    const firstSight = !statuses.has(agent.id) && !archivedStates.has(agent.id) && !removedAgents.has(agent.id);
    if (agent.workspaceId && snapshot.workspaces.get(agent.id) !== agent.workspaceId) {
      const next = new Map(snapshot.workspaces);
      next.set(agent.id, agent.workspaceId);
      emit(snapshot.rows, snapshot.unchecked, snapshot.directoryPartial, next, snapshot.stale, snapshot.unsupported);
    }
    const known = snapshot.permissions.find(row => row.agentId === agent.id);
    const approval = pendingApprovalFrom(agent);
    if (Boolean(known) !== Boolean(approval)
      || (known && approval && (known.toolName !== approval.toolName || known.since !== approval.since
        || (!known.parent && known.workspaceId !== approval.workspaceId)
        || JSON.stringify(known.request) !== JSON.stringify(approval.request)))) scheduleFreshScan();
    if (agent.status && statuses.get(agent.id) !== agent.status
      && snapshot.permissions.some(row => row.parent?.agentId === agent.id)) scheduleFreshScan();
    // Helper turns do not affect the question scan. Their permission changes are checked above.
    if (!canTrackTurn(agent)) return;
    // Entering or leaving the archive changes what the directory answer returns, with no
    // status change to notice: a restored conversation's row only comes back on a rescan.
    // The default directory subscription reports an archive as a removal, so the same id
    // coming back as an upsert is the unarchive and needs that rescan.
    if (removedAgents.delete(agent.id)) scheduleFreshScan();
    if (noteArchived(agent)) scheduleFreshScan();
    if (typeof agent.status === "string") noteStatus(agent.id, agent.status, true);
    // A page that reloaded has no baseline for an archived conversation: the directory
    // listing left it out, so its return arrives as the first sight of an unarchived agent.
    // Recheck just that conversation instead of waiting for the minute scan.
    if (firstSight && listedOnce && "archivedAt" in agent && agent.archivedAt === null) queueReturned(agent.id);
  }

  function canTrackTurn(agent: UnansweredBadgeAgentEntry): boolean {
    // A foreground child can ask its own question now, so its turn end is a conversation's
    // turn end too. Helpers stay out. The parent label is not used to skip: the real payload
    // often carries only that label, never `background: false`.
    return agent.background !== true && agent.internal !== true;
  }

  function attachAgentEvents(): void {
    if (stopAgentEvents !== null || stopped || !agents?.subscribe) return;
    try {
      const stop = agents.subscribe(update => {
        if (update?.kind === "remove") {
          if (update.agentId) {
            // Only an agent this store was already tracking can come back: a removal
            // for one never listed says nothing about a row this store shows.
            if (statuses.has(update.agentId) || archivedStates.has(update.agentId)) {
              removedAgents.add(update.agentId);
            }
            statuses.delete(update.agentId);
            archivedStates.delete(update.agentId);
          }
          if (snapshot.permissions.some(row => row.agentId === update.agentId || row.parent?.agentId === update.agentId)) {
            scheduleFreshScan();
          }
        }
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
        if (canTrackTurn(agent) && typeof agent.status === "string") noteStatus(agent.id, agent.status, false);
        // Seed the archive baseline from the listing only when the stream has not
        // reported this agent yet; a listing that lagged a flip must not resurrect it.
        if (canTrackTurn(agent) && !archivedStates.has(agent.id)
          && "archivedAt" in agent && agent.archivedAt !== undefined) {
          archivedStates.set(agent.id, agent.archivedAt !== null);
        }
      }
      listedOnce = true;
      return found;
    } catch {
      return null;
    }
  }

  async function runRefresh(fresh: boolean): Promise<void> {
    const knownApprovalIds = snapshot.permissions.map(row => row.agentId);
    const input: UnansweredQuestionsInput | undefined = fresh ? { fresh: true } : knownApprovalIds.length ? {} : undefined;
    if (input && knownApprovalIds.length) input.knownApprovalIds = knownApprovalIds;
    const [directory, answer] = await Promise.allSettled([
      readAgents(),
      Promise.resolve().then(() => request(input)),
    ]);
    if (stopped) return;
    // Directory answers are merged, never replace the map: one short page (the listing reads
    // a single page) must not erase workspaces already known.
    const workspaces = new Map(snapshot.workspaces);
    if (directory.status === "fulfilled" && directory.value !== null) {
      for (const [agentId, workspaceId] of directory.value) workspaces.set(agentId, workspaceId);
    }
    let rows = snapshot.rows;
    let permissions = snapshot.permissions;
    let unchecked = snapshot.unchecked;
    let directoryPartial = snapshot.directoryPartial;
    let stale = false;
    let unsupported = snapshot.unsupported;
    let hasAnswer = snapshot.hasAnswer;
    let denied = snapshot.denied;
    let refreshFailed = true;
    if (answer.status === "rejected" && isAccessDeniedError(answer.reason)) {
      // Refused for lack of permission: show nothing stale and stop the minute scan.
      // A refresh, a visible page after reconnect or reopening the page asks again.
      denied = true;
      unsupported = false;
      rows = [];
      permissions = [];
      unchecked = [];
      directoryPartial = false;
      stale = false;
      hasAnswer = false;
      clearTimer();
    }
    if (answer.status === "fulfilled") {
      denied = false;
      const result = answer.value as UnansweredQuestionsResult | null | undefined;
      if (result && Array.isArray(result.rows)) {
        const generatedAt = typeof result.generatedAt === "number" && Number.isFinite(result.generatedAt)
          ? result.generatedAt
          : null;
        if (generatedAt !== null && generatedAt < lastAnswerAt) {
          // An answer older than the one already held is a reused copy, or a scan that
          // started earlier and finished later. It must not bring an answered question back.
          return;
        }
        if (generatedAt !== null) lastAnswerAt = generatedAt;
        refreshFailed = false;
        hasAnswer = true;
        permissions = mergePendingApprovals(permissions, result.permissions,
          result.approvalCheckedConversations, result.directoryPartial);
        unsupported = result.unsupported === true;
        if (unsupported) {
          rows = [];
          unchecked = [];
          directoryPartial = result.permissions !== undefined && result.directoryPartial;
          stale = directoryPartial;
        } else {
          const merged = mergeUnansweredAnswer(snapshot.rows, result);
          rows = merged.rows;
          unchecked = merged.unchecked;
          directoryPartial = merged.directoryPartial;
          stale = merged.stale;
        }
      } else {
        // A malformed answer must not replace good rows with an empty list.
        stale = true;
      }
    } else {
      // A failed refresh keeps the last counts visible; the next scan retries.
      stale = true;
    }
    fullRefreshFailed = refreshFailed;
    emit(rows, unchecked, directoryPartial, workspaces, stale, unsupported, permissions, hasAnswer, denied);
  }

  async function runRecheck(agentIds: readonly string[], beforeEmit?: () => void, freshDirectory = false): Promise<void> {
    try {
      const result = await request({ recheckAgentIds: [...agentIds], ...(freshDirectory ? { fresh: true } : {}) });
      if (stopped) return;
      if (result.unsupported) throw new Error("Question recheck is unavailable");
      if (result.generatedAt !== undefined && result.generatedAt < lastAnswerAt) {
        // A late or reused answer is ignored; a confirmed send still needs its hold
        // released and the kept row redrawn.
        if (beforeEmit) {
          beforeEmit();
          emit([...snapshot.rows], [...snapshot.unchecked], snapshot.directoryPartial,
            snapshot.workspaces, true, snapshot.unsupported);
        }
        return;
      }
      const { rows, unchecked } = mergeUnansweredRecheck(snapshot, result, agentIds);
      if (result.generatedAt !== undefined) lastAnswerAt = result.generatedAt;
      beforeEmit?.();
      emit(rows, unchecked, snapshot.directoryPartial, snapshot.workspaces,
        fullRefreshFailed || snapshot.directoryPartial || unchecked.length > 0, snapshot.unsupported);
    } catch (error) {
      if (stopped) return;
      if (isAccessDeniedError(error)) {
        clearTimer();
        beforeEmit?.();
        emit([], [], false, snapshot.workspaces, false, false, [], false, true);
        return;
      }
      beforeEmit?.();
      emit(snapshot.rows, snapshot.unchecked, snapshot.directoryPartial, snapshot.workspaces, true, snapshot.unsupported);
    }
  }

  function trackScan(scan: Promise<void>, recheck = false): Promise<void> {
    const run = scan.finally(() => {
      if (inFlight === run) {
        inFlight = null;
        recheckInFlight = false;
      }
      if (queued) {
        queued = false;
        const nextFresh = queuedFresh;
        queuedFresh = false;
        if (!stopped && scanning()) void refresh(nextFresh ? { fresh: true } : undefined);
      }
      if (!stopped && scanning() && !snapshot.denied) arm();
    });
    inFlight = run;
    recheckInFlight = recheck;
    return run;
  }

  function refresh(options?: { fresh?: boolean }): Promise<void> {
    const fresh = options?.fresh === true;
    if (!started || stopped || !scanning()) return Promise.resolve();
    if (inFlight !== null) {
      queued = true;
      if (fresh) queuedFresh = true;
      return inFlight;
    }
    return trackScan(runRefresh(fresh));
  }

  async function recheckUnchecked(agentIds: readonly string[]): Promise<void> {
    while (inFlight !== null) await inFlight;
    if (!started || stopped || !scanning() || snapshot.unsupported) return;
    const targets = uncheckedRecheckIds(snapshot.unchecked, agentIds);
    if (targets.length > 0) await trackScan(runRecheck(targets), true);
  }

  /**
   * A card's send was confirmed. Keep its row hidden while a targeted recheck asks the
   * daemon about this conversation alone; only that conversation's row can change and
   * approvals, other rows and the scan cadence are untouched. A failed or unchecked
   * recheck leaves the row in place, so it is never deleted without proof.
   */
  function noteAnswerConfirmed(agentId: string, at: number): void {
    if (stopped) return;
    const releaseHold = holdConfirmedSend(agentId, at);
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      confirmedHolds.delete(release);
      releaseHold();
    };
    confirmedHolds.add(release);
    void (async () => {
      try {
        while (inFlight !== null) await inFlight;
        if (!started || stopped || !scanning() || snapshot.unsupported) return;
        const known = snapshot.rows.some(row => row.agentId === agentId)
          || snapshot.unchecked.some(row => row.agentId === agentId);
        if (!known) return;
        await trackScan(runRecheck([agentId], release), true);
      } finally {
        release();
      }
    })();
  }

  function clearTimer(): void {
    if (timer === null) return;
    timers.clear(timer);
    timer = null;
  }

  function arm(): void {
    if (timer !== null || !started || stopped || !scanning() || snapshot.denied) return;
    timer = timers.set(() => {
      timer = null;
      if (stopped) return;
      const tick = (): void => {
        if (stopped) return;
        if (scanning() && visible()) void refresh();
        // Keep the cadence even while the page is hidden: the next visible tick scans, and a
        // visibility change scans immediately.
        arm();
      };
      // A switch another window wrote has no subscription to reach this client. Re-reading
      // the settings on the visible minute makes the counts disappear without a reload.
      if (syncPreferences !== null && visible()) void syncPreferences().catch(() => {}).then(tick);
      else tick();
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
    // A list may already be held when a re-registered client starts; its scan begins now.
    scanActive = scanning();
    stopEnabledListener = subscribeEnabled(() => {
      if (stopped) return;
      const next = enabled();
      if (next === enabledState) return;
      enabledState = next;
      if (!next) {
        // The counts are hidden, but a mounted list still needs current rows.
        if (demand === 0) {
          scanActive = false;
          clearTimer();
        }
        return;
      }
      // Turning the switch on must not paint a count frozen from before the pause. If a
      // mounted list kept scanning, the rows are current and stay.
      if (!scanActive) resetForCatchUp();
      scanActive = true;
      void refresh({ fresh: true });
      arm();
    });
    const resumeVisible = (): void => {
      if (stopped || !visible()) return;
      // A turn that ended while hidden is scanned once, with a fresh directory, the moment
      // the page is visible again.
      if (pendingVisibleRefresh) {
        pendingVisibleRefresh = false;
        void refresh({ fresh: true });
        return;
      }
      void refresh();
    };
    stopVisibilityListener = subscribeVisibility(() => {
      if (stopped || !visible()) return;
      // A switch written by another window is not visible to this client until it re-reads
      // the host settings; the moment the page returns is when that write matters. Without
      // the reader the catch-up scan starts synchronously, so callers can await it.
      if (syncPreferences === null) {
        resumeVisible();
        return;
      }
      void syncPreferences().catch(() => {}).then(resumeVisible);
    });
    // Listen before the first listing so a turn that ends during it is not lost. A host that
    // only delivers updates while its own list stream is held still needs the listing below.
    attachAgentEvents();
    stopApprovalEvents = options.subscribeApprovalChanges?.(scheduleFreshScan);
    stopAnswerConfirmed = subscribeAnswerConfirmed((agentId, at) => noteAnswerConfirmed(agentId, at));
    const first = scanActive ? refresh() : Promise.resolve();
    arm();
    return first;
  }

  function retain(): () => void {
    demand += 1;
    if (started && !stopped && !scanActive) {
      // The list was mounted after a pause: its first frame must not show pre-pause rows.
      resetForCatchUp();
      void refresh({ fresh: true });
      arm();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      demand = Math.max(0, demand - 1);
      if (demand === 0 && !enabled()) {
        scanActive = false;
        clearTimer();
      }
    };
  }

  async function discoverChildren(): Promise<void> {
    if (inFlight && !recheckInFlight) return inFlight;
    const release = retain();
    try {
      // A recheck cannot find a child outside the clicked set.
      while (inFlight && recheckInFlight) await inFlight;
      await (inFlight ?? refresh({ fresh: true }));
    } finally {
      release();
    }
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    started = false;
    demand = 0;
    scanActive = false;
    stopRetry?.();
    stopRetry = null;
    clearTimer();
    if (turnEndTimer !== null) {
      timers.clear(turnEndTimer);
      turnEndTimer = null;
    }
    if (returnedTimer !== null) {
      timers.clear(returnedTimer);
      returnedTimer = null;
    }
    returnedIds.clear();
    stopEnabledListener();
    stopVisibilityListener();
    stopEnabledListener = () => {};
    stopVisibilityListener = () => {};
    stopAgentEvents?.();
    stopAgentEvents = null;
    stopApprovalEvents?.();
    stopAnswerConfirmed?.();
    stopAnswerConfirmed = undefined;
    for (const release of [...confirmedHolds]) release();
    confirmedHolds.clear();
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
    recheckUnchecked,
    discoverChildren,
    retain,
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
  noteActiveStoreChanged();
  return () => {
    store.stop();
    if (activeStore === store) {
      activeStore = null;
      activeReady = Promise.resolve();
      noteActiveStoreChanged();
    }
  };
}

/** Resolves when the first scan of the current store settled; used by tests and callers. */
export function unansweredBadgesReady(): Promise<void> {
  return activeReady;
}

/** One scan now on the current store; a no-op when no client is registered. */
export function refreshUnansweredBadges(options?: { fresh?: boolean }): Promise<void> {
  return activeStore?.refresh(options) ?? Promise.resolve();
}

/** The store this client registered, or null; a page without its own polling reads it. */
export function activeUnansweredBadgeStore(): UnansweredBadgeStore | null {
  return activeStore;
}

/**
 * Subscribe to the active store; a no-op unsubscribe when no client is registered. The
 * subscription follows the active store: a store registered after this call, or one
 * replacing an earlier registration, delivers to the same listener from then on.
 */
export function subscribeUnansweredBadgeStore(listener: () => void): () => void {
  const follower = { listener, detach: null as (() => void) | null };
  activeStoreFollowers.add(follower);
  bindActiveStoreFollower(follower);
  return () => {
    if (!activeStoreFollowers.delete(follower)) return;
    follower.detach?.();
    follower.detach = null;
  };
}

/** The active store's snapshot; the empty snapshot when no client is registered. */
export function activeUnansweredBadgeSnapshot(): UnansweredBadgeSnapshot {
  return activeStore?.getSnapshot() ?? EMPTY_SNAPSHOT;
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
    if (!countsAllowed(preferences, error)) return 0;
    const rows = countableUnansweredRows(snapshot.rows);
    return countUnansweredQuestions(rows, snapshot.workspaces, snapshot.permissions).byWorkspace.get(workspaceId) ?? 0;
  }, [snapshot, preferences, error, sessionVersion, workspaceId]);
}

/** Every waiting question on this host; 0 hides the sidebar total. */
export function useUnansweredTotalCount(): number {
  const snapshot = useUnansweredBadgeSnapshot();
  const preferences = useEnhancerPreferences();
  const error = useEnhancerPreferencesError();
  const sessionVersion = useSyncExternalStore(subscribeOptionSession, optionSessionVersion, optionSessionVersion);
  return React.useMemo(() => {
    if (!countsAllowed(preferences, error)) return 0;
    return countUnansweredQuestions(countableUnansweredRows(snapshot.rows), snapshot.workspaces, snapshot.permissions).total;
  }, [snapshot, preferences, error, sessionVersion]);
}
