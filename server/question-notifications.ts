import { createHash } from "node:crypto";
import { ANSWER_QUEUE_SCREEN_ID } from "../shared/answer-queue";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginNotificationSendInput, PluginNotificationSendResult } from "@getpaseo/plugin/server";
import {
  QUESTION_NOTIFICATION_BUDGET_MS,
  QUESTION_NOTIFICATION_FIRST_DELAY_MS,
  QUESTION_NOTIFICATION_INTERVAL_MS,
  QUESTION_NOTIFICATION_MAX_ATTEMPTS,
  QUESTION_NOTIFICATION_MAX_CONVERSATIONS,
  QUESTION_NOTIFICATION_SEEN_LIMIT,
  QUESTION_NOTIFICATION_SEND_TIMEOUT_MS,
  QUESTION_NOTIFICATION_TRIGGER_DELAY_MS,
  formatQuestionNotification,
  formatQuestionReminder,
  questionAppearanceIsWatched,
  questionNotificationDismissed,
  questionNotificationKey,
  questionNotificationLanguage,
  questionNotificationsEnabled,
  questionReplyStillWaiting,
  questionWasWaitingBefore,
  selectNewQuestionRows,
  selectQuestionReminders,
  type QuestionNudgeReplySnoozeEntry,
  type QuestionNudgeSettings,
  type QuestionNudgeSnooze,
  type QuestionNotificationLanguage,
  type QuestionNotificationRow,
  type QuestionReminderCandidate,
} from "../shared/question-notifications";
import { questionNudgeReplyDelaysSchema, type QuestionNudgeReplyDelay } from "../shared/settings";
import { localDateKey } from "../shared/local-day";
import type { UnansweredAgentPlacement } from "./history-conversations";
import { QuestionNotificationState } from "./question-notification-state";
import { cachedProjectlessAgents } from "./projectless-report-cache";
import type { ProjectlessReportAgent } from "../shared/projectless-report";
import {
  relistLastUserMessages,
  scanUnansweredQuestions,
  type DeadlineTimers,
  type UnansweredScanRow,
} from "./unanswered-questions";

/**
 * The background sender behind "question notifications".
 *
 * The rules are the header comment of `shared/question-notifications.ts`. This module is the
 * host side: it reuses the unanswered-questions scan (one latest page per conversation, the
 * same option-card reader, the same seven-day scope) and adds only the send, the identity of
 * one reply, and the schedule.
 */

export interface QuestionNotificationSettings {
  /** False only when the person stored an explicit off. */
  enabled: boolean;
  language: QuestionNotificationLanguage;
  dismissed: readonly { agentId: string; at: number }[];
  /** Rule 14: announce a wait the plugin watched appear in a conversation with no user message;
   *  on unless stored off. */
  notifyWithoutUserMessage: boolean;
  /** Rule 13: the first reminder level is on unless stored off. */
  remindAfter30Minutes: boolean;
  /** Rule 13: the second level is on only when stored on. */
  remindAfter2Hours: boolean;
  quietStart: string | null;
  quietEnd: string | null;
  snoozes: readonly QuestionNudgeSnooze[];
  replySnoozes: readonly QuestionNudgeReplySnoozeEntry[];
  replyDelays?: readonly QuestionNudgeReplyDelay[];
}

/** The stored snooze list, keeping only entries the daemon can use. */
function questionNudgeSnoozes(value: unknown): QuestionNudgeSnooze[] {
  if (!Array.isArray(value)) return [];
  const snoozes: QuestionNudgeSnooze[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as { workspaceId?: unknown; day?: unknown };
    if (typeof record.workspaceId !== "string" || record.workspaceId.length === 0) continue;
    if (typeof record.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(record.day)) continue;
    snoozes.push({ workspaceId: record.workspaceId, day: record.day });
  }
  return snoozes;
}

/** The stored reply snooze list, keeping only entries the daemon can use. The stable shape
 * carries the reply-text hash and the directory's user message; the legacy shape (page
 * instant) is kept so a document written by the first build still loads. */
function questionNudgeReplySnoozes(value: unknown): QuestionNudgeReplySnoozeEntry[] {
  if (!Array.isArray(value)) return [];
  const snoozes: QuestionNudgeReplySnoozeEntry[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as {
      agentId?: unknown;
      replyFingerprint?: unknown;
      lastUserMessageAt?: unknown;
      askedAt?: unknown;
      day?: unknown;
    };
    if (typeof record.agentId !== "string" || record.agentId.length === 0) continue;
    if (typeof record.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(record.day)) continue;
    if (typeof record.replyFingerprint === "string" && record.replyFingerprint.length > 0) {
      const stamp = record.lastUserMessageAt;
      if (stamp !== null && stamp !== undefined
        && (typeof stamp !== "number" || !Number.isFinite(stamp))) continue;
      snoozes.push({
        agentId: record.agentId,
        replyFingerprint: record.replyFingerprint,
        lastUserMessageAt: stamp ?? null,
        day: record.day,
      });
      continue;
    }
    if (typeof record.askedAt === "number" && Number.isFinite(record.askedAt)) {
      snoozes.push({ agentId: record.agentId, askedAt: record.askedAt, day: record.day });
    }
  }
  // The settings schema truncates this list on read; the slice keeps the same bound for a
  // caller that hands the sanitizer raw preferences (the test helper, or a host that did not
  // go through the schema).
  return snoozes.slice(-100);
}

/** The subset of the host settings this feature reads. */
export function questionNotificationSettings(preferences: {
  showQuestionNotifications?: unknown;
  notificationLanguage?: unknown;
  dismissedOptionReplies?: readonly { agentId: string; at: number }[];
  questionNotifyWithoutUserMessage?: unknown;
  questionNudgeAfter30Minutes?: unknown;
  questionNudgeAfter2Hours?: unknown;
  questionNudgeQuietStart?: unknown;
  questionNudgeQuietEnd?: unknown;
  questionNudgeSnoozes?: unknown;
  questionNudgeReplySnoozes?: unknown;
  questionNudgeReplyDelays?: unknown;
} | null | undefined): QuestionNotificationSettings {
  return {
    enabled: questionNotificationsEnabled(preferences?.showQuestionNotifications),
    language: questionNotificationLanguage(preferences?.notificationLanguage),
    dismissed: preferences?.dismissedOptionReplies ?? [],
    // Rule 14: on unless stored off.
    notifyWithoutUserMessage: preferences?.questionNotifyWithoutUserMessage !== false,
    // Rule 13: the first level is on unless stored off; the second is on only when stored on.
    remindAfter30Minutes: preferences?.questionNudgeAfter30Minutes !== false,
    remindAfter2Hours: preferences?.questionNudgeAfter2Hours === true,
    quietStart: typeof preferences?.questionNudgeQuietStart === "string"
      ? preferences.questionNudgeQuietStart : null,
    quietEnd: typeof preferences?.questionNudgeQuietEnd === "string"
      ? preferences.questionNudgeQuietEnd : null,
    snoozes: questionNudgeSnoozes(preferences?.questionNudgeSnoozes),
    replySnoozes: questionNudgeReplySnoozes(preferences?.questionNudgeReplySnoozes),
    ...(preferences?.questionNudgeReplyDelays === undefined ? {} : {
      replyDelays: questionNudgeReplyDelaysSchema.parse(preferences.questionNudgeReplyDelays),
    }),
  };
}

/** Rule 13 defaults, also used when a test's settings object omits the new fields. */
function nudgeSettings(settings: QuestionNotificationSettings): QuestionNudgeSettings {
  return {
    after30Minutes: settings.remindAfter30Minutes !== false,
    after2Hours: settings.remindAfter2Hours === true,
    quietStart: settings.quietStart ?? null,
    quietEnd: settings.quietEnd ?? null,
    snoozes: settings.snoozes ?? [],
    replySnoozes: settings.replySnoozes ?? [],
    replyDelays: settings.replyDelays,
  };
}

export type QuestionNotificationTimers = DeadlineTimers;

export interface QuestionNotificationsOptions {
  /** The host handle the plugin last saw; null before the first turn or history call. */
  paseo: () => PaseoApi | null | undefined;
  agentPlacements?: ReadonlyMap<string, UnansweredAgentPlacement>;
  /** Resolves null when the settings cannot be read (rule 8: no send). */
  readSettings: () => Promise<QuestionNotificationSettings | null>;
  send: (input: PluginNotificationSendInput) => Promise<PluginNotificationSendResult>;
  now?: () => number;
  /** The instant the plugin started; defaults to `now()`. Tests pin it. */
  startedAt?: number;
  timers?: QuestionNotificationTimers;
  budgetMs?: number;
  /** Test override: cap one scan's read window even on the first scan (rule 10). */
  maxConversations?: number;
  intervalMs?: number;
  firstDelayMs?: number;
  triggerDelayMs?: number;
  maxAttempts?: number;
  sendTimeoutMs?: number;
  /**
   * Rule 4's identity file. Production passes `questionNotificationStateFile()`; null (the
   * default) keeps the set in memory, which every unit test that does not exercise a restart
   * wants, and which must never touch the person's real Paseo home.
   */
  stateFile?: string | null;
  /** Coalesce several changes in one scan into one file write. */
  stateWriteDebounceMs?: number;
  /** Test hook: the state file's byte writer, so a test can fail a write. */
  stateWriteFile?: (path: string, contents: string) => Promise<void>;
  /**
   * The project-less agent report cache file the history RPCs write; null (the default)
   * means this process has no report to read, which keeps every unit test off the real Paseo
   * home and matches a host whose screen was never opened.
   */
  projectlessFile?: string | null;
  log?: (message: string, error?: unknown) => void;
}

export type QuestionNotificationRunStatus =
  | "sent"
  | "idle"
  | "no-host"
  | "settings"
  | "disabled"
  | "unsupported"
  | "error";

export interface QuestionNotificationRun {
  status: QuestionNotificationRunStatus;
  /** Waiting question sets the scan read. */
  waiting: number;
  /** Rows that passed the baseline, seen and dismissal rules. */
  fresh: number;
}

/** One scan request: a turn ended, so the directory must be listed again (rules 4 and 10). */
export interface QuestionNotificationRequest {
  /** The agent whose turn just ended, when the trigger names exactly one. */
  requireAgentId?: string;
  /** A turn ended but no single agent can be named: the listing is still not reused. */
  freshDirectory?: boolean;
}

export interface QuestionNotifications {
  /** One scan; two calls never overlap (the second shares the first answer). */
  runOnce(options?: QuestionNotificationRequest): Promise<QuestionNotificationRun>;
  /** Ask for one extra scan shortly after a turn ends; coalesced. */
  scheduleSoon(agentId?: string): void;
  /** Write any pending identity change now; a test uses it between two instances. */
  flushState(): Promise<void>;
  start(): void;
  stop(): void;
  readonly started: boolean;
}

function defaultLog(message: string, error?: unknown): void {
  try {
    console.warn(`[clear-chat] ${message}`, error ?? "");
  } catch {
    // Logging must never take the plugin down.
  }
}

/**
 * Race one promise against a deadline. `null` means it did not answer in time; the work keeps
 * running inside the host, but the caller stops waiting. A rejection is passed on so the caller
 * can decide whether it is worth a log line.
 */
function withinDeadline<T>(
  promise: Promise<T>,
  timers: QuestionNotificationTimers,
  timeoutMs: number,
): Promise<T | null> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = timers.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, timeoutMs);
    promise.then(
      value => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(timer);
        resolve(value);
      },
      error => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Race one host send against its deadline. `null` means the host did not answer in time;
 * the send keeps running in the host, but this loop does not wait for it and the next
 * scan is still scheduled. A late answer is ignored.
 */
function withinSendDeadline(
  promise: Promise<PluginNotificationSendResult>,
  timers: QuestionNotificationTimers,
  timeoutMs: number,
): Promise<PluginNotificationSendResult | null> {
  return withinDeadline(promise, timers, timeoutMs);
}

/**
 * Rule 4: the host's dedup key must name the reply, not the page instant a replay rewrites,
 * and the host rejects a key over 128 characters. A digest of the reply identity is 64 hex
 * characters whatever the agent id looks like; after 60 seconds the identity set, not the
 * host window, is what stops a repeat.
 */
function hostDedupKey(row: QuestionNotificationRow): string {
  return `q:${createHash("sha256").update(questionNotificationKey(row)).digest("hex")}`;
}

/**
 * Rule 13: a reminder has its own host key per level, so neither the first notification's
 * 60-second window nor the other level can absorb it.
 */
function hostReminderKey(candidate: QuestionReminderCandidate): string {
  const prefix = candidate.level === 2 ? "n2" : "n1";
  return `${prefix}:${createHash("sha256").update(questionNotificationKey(candidate.row)).digest("hex")}`;
}

/** Rule 14: a project name is decoration; a workspace list that stalls is not waited for long. */
const PROJECT_NAME_TIMEOUT_MS = 2_000;

/**
 * Rule 14: the project's display name for every workspace a notification names. The list is
 * best-effort: a host without the workspace directory, a failed call, a value that is not the
 * project's own name, or a stalled answer all leave the map short, and the title falls back to
 * the conversation name. The workspace id is never returned as a name.
 */
async function readProjectNames(
  paseo: PaseoApi,
  rows: readonly QuestionNotificationRow[],
  timers: QuestionNotificationTimers,
  timeoutMs: number,
  onFailure: (kind: "error" | "timeout", message: string, error?: unknown) => void,
): Promise<Map<string, string>> {
  if (timeoutMs <= 0) return new Map();
  const ids = new Set<string>();
  for (const row of rows) {
    const id = typeof row.workspaceId === "string" ? row.workspaceId.trim() : "";
    if (id) ids.add(id);
  }
  if (ids.size === 0) return new Map();
  const workspaces = paseo.workspaces;
  if (!workspaces || typeof workspaces.list !== "function") return new Map();
  let result: Awaited<ReturnType<typeof workspaces.list>> | null;
  try {
    result = await withinDeadline(workspaces.list(), timers, timeoutMs);
  } catch (error) {
    onFailure("error", "could not read the conversation's project name for a question notification", error);
    return new Map();
  }
  if (result === null) {
    onFailure("timeout", "the workspace directory did not answer in time for a question notification's project name");
    return new Map();
  }
  const names = new Map<string, string>();
  const entries = Array.isArray(result.entries) ? result.entries : [];
  for (const entry of entries) {
    if (!entry || typeof entry.id !== "string" || !ids.has(entry.id)) continue;
    const name = typeof entry.projectDisplayName === "string"
      ? entry.projectDisplayName.replace(/\s+/g, " ").trim()
      : "";
    if (name) names.set(entry.id, name);
  }
  return names;
}

/** Keep the legacy top-level batch, but coalesce children and their workspace's other rows. */
function notificationBatches<T>(items: readonly T[], rowOf: (item: T) => QuestionNotificationRow) {
  const childWorkspaces = new Set<string>();
  for (const item of items) {
    const row = rowOf(item);
    if (row.parent && row.workspaceId) childWorkspaces.add(row.workspaceId);
  }
  const batches = new Map<string | null, T[]>();
  for (const item of items) {
    const workspace = rowOf(item).workspaceId;
    const key = workspace && childWorkspaces.has(workspace) ? workspace : null;
    const batch = batches.get(key) ?? [];
    if (batch.length === 0) batches.set(key, batch);
    batch.push(item);
  }
  return batches;
}

function batchResult(results: QuestionNotificationRun[], waiting: number): QuestionNotificationRun {
  if (results.length === 1) return results[0]!;
  return {
    status: results.some(result => result.status === "sent") ? "sent"
      : results.some(result => result.status === "error") ? "error" : "idle",
    waiting,
    fresh: results.reduce((count, result) => count + result.fresh, 0),
  };
}

export function createQuestionNotifications(
  options: QuestionNotificationsOptions,
): QuestionNotifications {
  const now = options.now ?? Date.now;
  const timers: QuestionNotificationTimers = options.timers ?? {
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const log = options.log ?? defaultLog;
  const budgetMs = options.budgetMs ?? QUESTION_NOTIFICATION_BUDGET_MS;
  const maxConversations = options.maxConversations;
  const intervalMs = options.intervalMs ?? QUESTION_NOTIFICATION_INTERVAL_MS;
  const firstDelayMs = options.firstDelayMs ?? QUESTION_NOTIFICATION_FIRST_DELAY_MS;
  const triggerDelayMs = options.triggerDelayMs ?? QUESTION_NOTIFICATION_TRIGGER_DELAY_MS;
  const maxAttempts = options.maxAttempts ?? QUESTION_NOTIFICATION_MAX_ATTEMPTS;
  const sendTimeoutMs = options.sendTimeoutMs ?? QUESTION_NOTIFICATION_SEND_TIMEOUT_MS;
  // Rule 3: every reply at or before this instant was already there when this process began.
  const startedAt = options.startedAt ?? now();
  // Rules 3 and 4: identities seen or notified, kept in the plugin data directory.
  const state = new QuestionNotificationState({
    file: options.stateFile ?? null,
    limit: QUESTION_NOTIFICATION_SEEN_LIMIT,
    writeDebounceMs: options.stateWriteDebounceMs,
    writeFile: options.stateWriteFile,
    log,
    timers,
  });
  /** Set once the state file has been read; null until the first scan. */
  let stateLoaded: Promise<void> | null = null;
  /** Failed send attempts per reply key (rule 9). */
  const attempts = new Map<string, number>();
  let inFlight: Promise<QuestionNotificationRun> | null = null;
  let started = false;
  let stopped = false;
  let loopTimer: unknown = null;
  let triggerTimer: unknown = null;
  /** The agent whose turn asked for the next scan, when exactly one turn was coalesced. */
  let triggerAgentId: string | undefined;
  /** Rule 14: a broken workspace directory is logged once per failure kind, not every scan. */
  let projectNameErrorLogged = false;
  let projectNameTimeoutLogged = false;

  const ensureStateLoaded = async (): Promise<void> => {
    if (stateLoaded === null) stateLoaded = state.load();
    await stateLoaded;
    // Rule 3: the install instant is recorded once and read back on every later process, so
    // an old question the first run never read is still recognised after a restart.
    if (state.installedAt === null) state.setInstalledAt(startedAt);
  };

  const remember = (
    row: QuestionNotificationRow,
    pinnedKeys?: ReadonlySet<string>,
  ): void => {
    state.remember(row, pinnedKeys);
  };

  const forget = (row: QuestionNotificationRow): void => {
    state.forget(row);
  };

  /** Rule 14: one log line per failure kind; a broken list must not spam the log. */
  const logProjectNameFailure = (kind: "error" | "timeout", message: string, error?: unknown): void => {
    if (kind === "timeout") {
      if (projectNameTimeoutLogged) return;
      projectNameTimeoutLogged = true;
    } else {
      if (projectNameErrorLogged) return;
      projectNameErrorLogged = true;
    }
    log(message, error);
  };

  /**
   * Rule 4: the directory listing is a snapshot taken when the scan started. A reply that
   * ended after that instant may answer a user message the snapshot does not carry, and that
   * instant is part of the reply's identity; stamping it from the snapshot would announce the
   * same reply again at the next listing. Rows like that are re-stamped from one more listing,
   * shared by all of them (at most one per scan).
   *
   * A row the second listing does not name, or every row when that listing fails, is deferred:
   * it is neither stamped nor sent this scan, and its conversation keeps its identities, the
   * way an unchecked read does. The page instant only decides whether to look again; it never
   * enters the identity.
   */
  const restampAfterListing = async (
    paseo: PaseoApi,
    rows: readonly UnansweredScanRow[],
    listedAt: number | null,
    projectlessAgents?: readonly ProjectlessReportAgent[],
  ): Promise<{ rows: UnansweredScanRow[]; deferred: ReadonlySet<string> }> => {
    const deferred = new Set<string>();
    if (listedAt === null) return { rows: [...rows], deferred };
    const stale = rows.filter(row => row.askedAt > listedAt);
    if (stale.length === 0) return { rows: [...rows], deferred };
    let stamps: Map<string, number | null> | null = null;
    try {
      stamps = await relistLastUserMessages(paseo, stale.map(row => row.agentId), {
        now,
        timers,
        budgetMs,
        agentPlacements: options.agentPlacements,
        projectlessAgents,
      });
    } catch (error) {
      log("could not list the conversation directory again for question notifications", error);
    }
    const refreshed: UnansweredScanRow[] = [];
    for (const row of rows) {
      if (row.askedAt <= listedAt) {
        refreshed.push(row);
        continue;
      }
      if (stamps === null || !stamps.has(row.agentId)) {
        deferred.add(row.agentId);
        continue;
      }
      refreshed.push({ ...row, lastUserMessageAt: stamps.get(row.agentId) ?? null });
    }
    return { rows: refreshed, deferred };
  };

  const giveUp = async (rows: readonly QuestionNotificationRow[]): Promise<void> => {
    for (const row of rows) {
      const key = questionNotificationKey(row);
      const count = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, count);
      if (count >= maxAttempts) {
        // Keep it seen: a broken sender must not retry this reply forever.
        remember(row);
        state.clearNotified(row);
        attempts.delete(key);
      } else {
        forget(row);
      }
    }
    await state.flush();
  };

  const deliver = async (
    rows: QuestionNotificationRow[],
    settings: QuestionNotificationSettings,
    waitingKeys: ReadonlySet<string>,
  ): Promise<QuestionNotificationRun> => {
    // Rule 10: the plugin may have stopped while this scan was reading; a stopped plugin
    // must not ask the host for a notification, and its memory is gone anyway.
    if (stopped) return { status: "idle", waiting: rows.length, fresh: 0 };
    const notification = formatQuestionNotification(rows, settings.language);
    if (!notification) return { status: "idle", waiting: rows.length, fresh: 0 };
    // Rule 4: put the identities in before the host is asked, so a second scan cannot send
    // them; the file is flushed first so a restart between the write and the send still
    // recognises them. Rule 13: the same flush records when the first notification left, so
    // a restart cannot restart the reminder clock.
    const sentAt = now();
    for (const row of rows) remember(row, waitingKeys);
    for (const row of rows) state.markNotified(row, sentAt, row.lastUserMessageAt ?? null);
    await state.flush();
    // Rule 10: stop() can land while the identity file is being written; the plugin must not
    // ask the host for a notification after it stopped. Withdraw the identities this send
    // recorded and write that back, so the next start announces the reply instead of
    // treating it as seen forever.
    if (stopped) {
      for (const row of rows) forget(row);
      await state.flush();
      return { status: "idle", waiting: rows.length, fresh: 0 };
    }
    const first = rows[0]!;
    const key = hostDedupKey(first);
    let result: PluginNotificationSendResult | null;
    try {
      result = await withinSendDeadline(
        options.send({
          title: notification.title,
          body: notification.body,
          key,
          // Carry the named card's queue identity so tapping the notification lands on that
          // card, not merely that conversation's first row. The page stamp moves under an ACP
          // replay, so the reply hash and the directory's user message travel with it: together
          // with the conversation they are the notification identity rule 4 already keeps.
          open: { type: "screen", screenId: ANSWER_QUEUE_SCREEN_ID, params: {
            agentId: notification.agentId,
            askedAt: String(first.askedAt),
            replyFingerprint: first.replyFingerprint,
            lastUserMessageAt: first.lastUserMessageAt === null ? "null" : String(first.lastUserMessageAt),
          } },
        }),
        timers,
        sendTimeoutMs,
      );
    } catch {
      // Host errors can echo the payload, including private option text.
      log("a question notification could not be sent");
      await giveUp(rows);
      return { status: "error", waiting: rows.length, fresh: rows.length };
    }
    if (result === null) {
      // Rule 9: a host that never answers is a failed attempt, not a stuck loop.
      log("a question notification send did not answer in time");
      await giveUp(rows);
      return { status: "error", waiting: rows.length, fresh: rows.length };
    }
    if (result.status === "sent" || result.status === "deduplicated") {
      for (const row of rows) attempts.delete(questionNotificationKey(row));
      // Rule 14: the send is the last word on this wait; record it so a later scan does not
      // treat the same reply as a fresh appearance. A failed send leaves the previous marker
      // alone on purpose, so the next scan may try the reply once more.
      for (const row of rows) state.observe(row.agentId, {
        replyFingerprint: row.replyFingerprint,
        askedAt: row.askedAt,
        lastUserMessageAt: row.lastUserMessageAt ?? null,
      });
      await state.flush();
      return { status: "sent", waiting: rows.length, fresh: rows.length };
    }
    // Rule 9: one log line, no retry now; a later scan may try once more.
    log(result.status === "rate_limited"
      ? "a question notification was not sent (rate_limited)"
      : "a question notification was not sent");
    await giveUp(rows);
    return { status: "error", waiting: rows.length, fresh: rows.length };
  };

  /** Rule 13: a failed reminder lets a later scan try the same level once more. */
  const giveUpReminder = async (
    candidates: readonly QuestionReminderCandidate[],
  ): Promise<void> => {
    for (const candidate of candidates) {
      const attemptKey = `${hostReminderKey(candidate)}:attempt`;
      const count = (attempts.get(attemptKey) ?? 0) + 1;
      if (count >= maxAttempts) {
        // Keep the level marked: a broken sender must not retry this reminder forever.
        attempts.delete(attemptKey);
        state.markReminded(candidate.row, candidate.level, now());
      } else {
        attempts.set(attemptKey, count);
        state.clearReminded(candidate.row, candidate.level);
      }
    }
    await state.flush();
  };

  /**
   * Rule 13: send this scan's due reminders, one merged message per workspace batch. Every
   * due identity is marked before the host is asked and the mark is flushed first, so a
   * restart between the write and the send does not repeat it. A failed send withdraws the
   * mark and is retried by a later scan.
   */
  const deliverReminder = async (
    candidates: QuestionReminderCandidate[],
    settings: QuestionNotificationSettings,
    waiting: number,
  ): Promise<QuestionNotificationRun> => {
    if (stopped) return { status: "idle", waiting, fresh: 0 };
    const first = candidates[0]!;
    const notification = formatQuestionReminder(
      candidates.map(candidate => candidate.row),
      settings.language,
      first.level,
      Math.max(0, now() - first.waitingSince),
    );
    if (!notification) return { status: "idle", waiting, fresh: 0 };
    const remindedAt = now();
    for (const candidate of candidates) {
      state.markReminded(candidate.row, candidate.level, remindedAt);
    }
    await state.flush();
    if (stopped) {
      for (const candidate of candidates) state.clearReminded(candidate.row, candidate.level);
      await state.flush();
      return { status: "idle", waiting, fresh: 0 };
    }
    let result: PluginNotificationSendResult | null;
    try {
      result = await withinSendDeadline(
        options.send({
          title: notification.title,
          body: notification.body,
          key: hostReminderKey(first),
          // Carry the named card's queue identity so tapping the notification lands on that
          // card, not merely that conversation's first row. The page stamp moves under an ACP
          // replay, so the reply hash and the directory's user message travel with it: together
          // with the conversation they are the notification identity rule 4 already keeps.
          open: { type: "screen", screenId: ANSWER_QUEUE_SCREEN_ID, params: {
            agentId: notification.agentId,
            askedAt: String(first.row.askedAt),
            replyFingerprint: first.row.replyFingerprint,
            lastUserMessageAt: first.row.lastUserMessageAt === null ? "null" : String(first.row.lastUserMessageAt),
          } },
        }),
        timers,
        sendTimeoutMs,
      );
    } catch {
      log("a question reminder could not be sent");
      await giveUpReminder(candidates);
      return { status: "error", waiting, fresh: 0 };
    }
    if (result === null) {
      log("a question reminder send did not answer in time");
      await giveUpReminder(candidates);
      return { status: "error", waiting, fresh: 0 };
    }
    if (result.status === "sent" || result.status === "deduplicated") {
      for (const candidate of candidates) attempts.delete(`${hostReminderKey(candidate)}:attempt`);
      return { status: "sent", waiting, fresh: 0 };
    }
    log(result.status === "rate_limited"
      ? "a question reminder was not sent (rate_limited)"
      : "a question reminder was not sent");
    await giveUpReminder(candidates);
    return { status: "error", waiting, fresh: 0 };
  };

  const scan = async (request?: QuestionNotificationRequest): Promise<QuestionNotificationRun> => {
    const paseo = options.paseo();
    if (!paseo) return { status: "no-host", waiting: 0, fresh: 0 };
    let settings: QuestionNotificationSettings | null;
    try {
      settings = await options.readSettings();
    } catch (error) {
      log("could not read the settings for question notifications", error);
      return { status: "settings", waiting: 0, fresh: 0 };
    }
    if (!settings) return { status: "settings", waiting: 0, fresh: 0 };
    if (!settings.enabled) return { status: "disabled", waiting: 0, fresh: 0 };
    await ensureStateLoaded();
    // Rule 14: the project-name read shares the scan's read budget instead of adding its own
    // wait on top of it.
    const scanStartedAt = now();
    // The latest report a client left in the plugin data directory; absent or expired means
    // the scan sees only the server directory (the state before Paseo 0.22 support).
    let projectlessAgents: readonly ProjectlessReportAgent[] | undefined;
    if (options.projectlessFile) {
      try {
        projectlessAgents = await cachedProjectlessAgents({ file: options.projectlessFile, now });
      } catch (error) {
        log("could not read the cached project-less agent report", error);
      }
    }
    const result = await scanUnansweredQuestions({
      paseo,
      now,
      budgetMs,
      cache: true,
      agentPlacements: options.agentPlacements,
      projectlessAgents,
      // Rule 10: every scan reads at most the 40 most recently active conversations. Rule 3
      // no longer needs a first scan that reads every candidate: a waiting reply is judged
      // by identity (state file) or by `lastUserMessageAt` when its conversation is read.
      limit: maxConversations ?? QUESTION_NOTIFICATION_MAX_CONVERSATIONS,
      timers,
      requireAgentId: request?.requireAgentId,
      freshDirectory: request?.freshDirectory,
    });
    if (result.unsupported) return { status: "unsupported", waiting: 0, fresh: 0 };
    // Rule 10: stop() landed while the scan was reading; nothing may be sent from here.
    if (stopped) return { status: "idle", waiting: 0, fresh: 0 };
    // A directory that only partly listed, or a conversation whose read did not finish, is
    // named once in the log: silence would look like "no questions" instead of "not checked".
    if (result.directoryPartial) {
      log("the conversation directory was only partly listed; some conversations were not checked");
    }
    if (result.unchecked.length > 0) {
      log(`${result.unchecked.length} conversation(s) could not be read this scan`);
    }
    // Rule 4: a reply that ended after the directory snapshot is stamped from one more
    // listing before it is remembered or sent, so its identity never carries a message from
    // before its own turn. A reply that cannot be re-stamped waits for the next scan.
    const waiting = result.rows.length;
    const { rows, deferred } = await restampAfterListing(paseo, result.rows, result.listedAt, projectlessAgents);
    // Rule 4: a conversation whose latest page was read successfully and whose latest reply is
    // no longer the waiting reply we stored releases its old identities, so the same words
    // asked again later are a new question. A failed or unchecked read releases nothing; a
    // deferred row is the same, because its current identity is not known yet.
    const waitingByAgent = new Map(
      rows.map(row => [row.agentId, questionNotificationKey(row)] as const),
    );
    for (const agentId of result.checkedConversations) {
      if (deferred.has(agentId)) continue;
      state.pruneConversation(agentId, waitingByAgent.get(agentId) ?? null);
    }
    const waitingKeys = new Set(waitingByAgent.values());
    // Rule 3: use the last user message, or a known child's creation time if it has none.
    // A missing instant or one at or before install means the reply was already waiting;
    // remember it and do not send it. This runs on every start, so a question
    // the first run never read (the 41st, or any conversation outside that scan's window)
    // stays a baseline after a restart.
    const installedAt = state.installedAt ?? startedAt;
    const scanNow = now();
    const scanDay = localDateKey(scanNow);
    const candidates: QuestionNotificationRow[] = [];
    for (const row of rows) {
      const previous = state.observation(row.agentId);
      // Rule 14: this exact reply is the one the previous scan saw waiting. Its identity may
      // have changed because a message another plugin submitted moved `lastUserMessageAt`;
      // record the new identity so it is never announced, but do not announce the same wait.
      if (questionReplyStillWaiting(previous, row)) {
        remember(row, waitingKeys);
        continue;
      }
      // Rule 14: the last successful scan of this conversation found nothing waiting, so this
      // reply is a question the plugin watched appear. It needs no user message of its own.
      const watched = settings.notifyWithoutUserMessage !== false
        && questionAppearanceIsWatched(previous, row);
      if (!watched) {
        // Rule 3: unchanged install baseline for a conversation that was already waiting when
        // it was first read.
        const baselineAt = row.lastUserMessageAt ?? row.createdAt;
        if (questionWasWaitingBefore(baselineAt, installedAt)) {
          remember(row, waitingKeys);
          continue;
        }
      }
      // Rule 2: a dismissed card is seen, not merely skipped for this scan. The dismissal is
      // keyed by the page's reply instant, which a replay rewrites, so the identity is
      // recorded as well; otherwise the same card would be announced after a restart.
      if (questionNotificationDismissed(row, settings.dismissed)) {
        remember(row, waitingKeys);
        continue;
      }
      // Rule 13: a workspace snooze holds reminders only. The first notification for a new
      // waiting question is still sent; the snooze is applied when reminders are selected,
      // where a reply snooze is checked first and the workspace snooze second.
      candidates.push(row);
    }
    const announcedWorkspaces = new Map<string, NonNullable<ReturnType<typeof state.clock>>>();
    // A child that joins an already announced, still-waiting child shares its alert and
    // reminder schedule. The announced child may itself be suppressed as the same waiting
    // reply by rule 14, so this looks at every row, not only this scan's candidates.
    for (const row of rows) {
      if (!row.parent || !row.workspaceId) continue;
      const clock = state.clock(row);
      if (clock?.notifiedAt != null && !announcedWorkspaces.has(row.workspaceId)) {
        announcedWorkspaces.set(row.workspaceId, clock);
      }
    }
    const fresh = selectNewQuestionRows(candidates, {
      seen: state,
      dismissed: settings.dismissed,
    }).filter(row => {
      const clock = row.parent && row.workspaceId ? announcedWorkspaces.get(row.workspaceId) : undefined;
      if (clock?.notifiedAt == null) return true;
      // This workspace already has an announced child still waiting. A sibling that
      // finishes later joins the same alert and reminder schedule, even across scans.
      remember(row, waitingKeys);
      state.markNotified(row, clock.notifiedAt, row.lastUserMessageAt ?? null);
      if (clock.remindedAt != null) state.markReminded(row, 1, clock.remindedAt);
      if (clock.reminded2At != null) state.markReminded(row, 2, clock.reminded2At);
      return false;
    });
    // Rule 14: the project name is decoration for the title; read it once for this scan's
    // fresh rows, inside whatever is left of the scan's read budget. A failure leaves the
    // title's conversation-name fallback intact.
    if (fresh.length > 0) {
      const remainingBudgetMs = Math.max(0, budgetMs - Math.max(0, now() - scanStartedAt));
      const names = await readProjectNames(
        paseo,
        fresh,
        timers,
        Math.min(PROJECT_NAME_TIMEOUT_MS, remainingBudgetMs),
        logProjectNameFailure,
      );
      for (const row of fresh) {
        const id = typeof row.workspaceId === "string" ? row.workspaceId.trim() : "";
        row.projectName = id ? names.get(id) ?? null : null;
      }
    }
    // Rule 14: record what this scan saw for every conversation it read. Rows about to be sent
    // are excluded: their marker moves only after a successful send, so a failed send leaves
    // the previous marker in place for a retry. Deferred rows are unknown and stay untouched.
    const sending = new Set(fresh.map(row => row.agentId));
    const waitingRowByAgent = new Map(rows.map(row => [row.agentId, row] as const));
    for (const agentId of result.checkedConversations) {
      if (deferred.has(agentId) || sending.has(agentId)) continue;
      const row = waitingRowByAgent.get(agentId);
      state.observe(agentId, row
        ? {
          replyFingerprint: row.replyFingerprint,
          askedAt: row.askedAt,
          lastUserMessageAt: row.lastUserMessageAt ?? null,
        }
        : { replyFingerprint: null });
    }
    if (fresh.length > 0) {
      const batches = notificationBatches(fresh, row => row);
      return batchResult(await Promise.all([...batches.values()].map(batch =>
        deliver(batch, settings, waitingKeys),
      )), waiting);
    }
    // Rule 13: no first notification is due, so the due reminders, batched by workspace,
    // may leave this scan.
    const reminders = selectQuestionReminders(rows, {
      clockFor: row => state.clock(row),
      settings: nudgeSettings(settings),
      now: scanNow,
      day: scanDay,
      dismissed: settings.dismissed,
    });
    if (reminders.length > 0) {
      const batches = notificationBatches(reminders, candidate => candidate.row);
      return batchResult(await Promise.all([...batches.values()].map(batch =>
        deliverReminder(batch, settings, waiting),
      )), waiting);
    }
    await state.flush();
    return { status: "idle", waiting, fresh: 0 };
  };

  const runOnce = (request?: QuestionNotificationRequest): Promise<QuestionNotificationRun> => {
    if (inFlight) return inFlight;
    const run = (async () => {
      try {
        return await scan(request);
      } catch (error) {
        log("the question notification scan failed", error);
        return { status: "error" as const, waiting: 0, fresh: 0 };
      }
    })();
    inFlight = run;
    void run.finally(() => {
      if (inFlight === run) inFlight = null;
    });
    return run;
  };

  const runLoop = async (): Promise<void> => {
    if (stopped) return;
    await runOnce();
    if (stopped) return;
    loopTimer = timers.setTimeout(() => {
      loopTimer = null;
      void runLoop();
    }, intervalMs);
  };

  return {
    runOnce,
    flushState: () => state.flush(),
    scheduleSoon(agentId?: string) {
      if (!started || stopped) return;
      if (triggerTimer !== null) {
        // A second turn inside the window: no single agent can be named, but the directory
        // is still listed again, so no reply is stamped with a message from before its turn.
        triggerAgentId = undefined;
        return;
      }
      triggerAgentId = agentId;
      triggerTimer = timers.setTimeout(() => {
        const requestedAgent = triggerAgentId;
        triggerAgentId = undefined;
        triggerTimer = null;
        void runOnce({ requireAgentId: requestedAgent, freshDirectory: true });
      }, triggerDelayMs);
    },
    start() {
      if (started || stopped) return;
      started = true;
      loopTimer = timers.setTimeout(() => {
        loopTimer = null;
        void runLoop();
      }, firstDelayMs);
    },
    stop() {
      stopped = true;
      started = false;
      triggerAgentId = undefined;
      state.stop();
      if (loopTimer !== null) {
        timers.clearTimeout(loopTimer);
        loopTimer = null;
      }
      if (triggerTimer !== null) {
        timers.clearTimeout(triggerTimer);
        triggerTimer = null;
      }
    },
    get started() {
      return started;
    },
  };
}
