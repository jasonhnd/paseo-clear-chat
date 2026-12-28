import type { PaseoApi } from "@getpaseo/client";
import { previousDayKey } from "../shared/local-day";
import { runDecisionBackfill, type BackfillRun } from "./decision-backfill";
import { collectDecisions } from "./decision-scan";
import type { DecisionTurns } from "./decision-turns";
import type { HistoryArchive } from "./history-archive";
import { listHistoryConversations } from "./history-conversations";
import { dropRejectedProjectlessAgents } from "./projectless-report-cache";
import { readHistoryData, zoneDayBounds, zoneDayKey } from "./history-reader";
import { readWorkspaceRoots } from "./workspace-roots";
import type { ProjectlessReportAgent } from "../shared/projectless-report";

/**
 * One background pass: yesterday's and today's messages, and the decisions those conversations
 * made, merged into the plugin's own archive without the screen being open.
 *
 * The message read is scoped to the two days, and its merge only adds or updates the rows it
 * read (`mergeRecent`), never replacing a session whole: a two-day read cannot speak for the
 * other days of a conversation. That is what keeps a half-hourly run cheap on a long history.
 *
 * A pass with no conversation active since yesterday does nothing at all — no database read,
 * no timeline read — so an idle daemon costs nothing. A pass with no host handle does nothing
 * either: Paseo hands the plugin its API through a call or a turn, and until one has happened
 * there is no new conversation to archive.
 */

export interface BackgroundArchiveOptions {
  archive: HistoryArchive;
  decisionTurns?: DecisionTurns;
  /**
   * The host API: `server.paseo` on hosts that provide it, otherwise the handle remembered
   * from an RPC call or a lifecycle hook; null before either.
   */
  paseo: PaseoApi | null;
  /** Hermes root, defaulted from `~/.hermes` by the reader when absent. */
  root?: string;
  now?: () => number;
  /** The daemon's zone; null uses the daemon's own clock. */
  timeZone?: string | null;
  /** Conversations one sweep may read; injected small by tests. */
  backfillBatchSize?: number;
  /**
   * The latest project-less agent report (the cache the history RPCs leave behind). Absent or
   * expired means the pass sees only the server directory, as before Paseo 0.22.
   */
  projectless?: () => Promise<readonly ProjectlessReportAgent[] | undefined>;
  log?: (message: string, error?: unknown) => void;
}

export interface BackgroundArchiveResult {
  /** Messages the pass read. */
  messages: number;
  /** Decisions the pass found (already stored ones included). */
  decisions: number;
  /** Why the pass did nothing, when it did nothing. */
  skipped: "no-handle" | "nothing-active" | null;
  /** What the slow sweep did this run; null when the host handle was missing. */
  backfill: BackfillRun | null;
}

export async function archiveRecent(options: BackgroundArchiveOptions): Promise<BackgroundArchiveResult> {
  const log = options.log ?? defaultLog;
  const { archive, paseo } = options;
  if (!paseo) return { messages: 0, decisions: 0, skipped: "no-handle", backfill: null };
  const now = (options.now ?? Date.now)();
  const timeZone = options.timeZone ?? null;
  const today = zoneDayKey(now, timeZone);
  const yesterday = previousDayKey(today);
  const from = zoneDayBounds(yesterday, timeZone).from;
  const until = zoneDayBounds(today, timeZone).until;

  let projectlessAgents: readonly ProjectlessReportAgent[] | undefined;
  try {
    projectlessAgents = await options.projectless?.();
  } catch (error) {
    log("could not read the cached project-less agent report", error);
  }
  const listed = await listHistoryConversations(paseo, { projectlessAgents });
  if (listed.rejectedProjectlessIds?.length) {
    await dropRejectedProjectlessAgents(listed.rejectedProjectlessIds);
  }
  const { conversations, directoryPartial } = listed;
  // One workspace list serves both the recent pass and the sweep: every decision this pass
  // writes records the repository root of its conversation's workspace, so a worktree and its
  // checkout are one project. A host without the list writes each conversation's cwd instead.
  const workspaceRoots = await readWorkspaceRoots(paseo, log);
  const active = conversations.filter(conversation => conversation.lastActiveAt >= from);
  // The slow sweep runs even when nothing was active in the last two days: the past it is
  // filling in does not depend on today.
  const batchSize = options.backfillBatchSize;
  if (active.length === 0) {
    const backfill = await runDecisionBackfill({
      archive, paseo, conversations, workspaceRoots, now, batchSize, timeZone, log, recentComplete: !directoryPartial,
    });
    return { messages: 0, decisions: 0, skipped: "nothing-active", backfill };
  }

  // A day-scoped read returns only that day's rows, so the two days are read separately: one
  // read for "today" alone would lose every message written before midnight, and the first
  // run after an install would never pick up yesterday.
  const rows = [
    ...readHistoryData({ conversations, root: options.root, timeZone }, yesterday).messages,
    ...readHistoryData({ conversations, root: options.root, timeZone }, today).messages,
  ];
  if (rows.length > 0) await archive.mergeRecent(rows);

  const scan = await collectDecisions(paseo, { from, until, conversations, workspaceRoots, log, decisionTurns: options.decisionTurns });
  // The day only counts as read when what it found is on disk: a shard that could not be
  // written leaves the day unread, and the sweep must re-read it later.
  const stored = scan.decisions.length > 0
    ? await archive.mergeDecisions(scan.decisions)
    : { cacheError: false };
  const recentComplete = !stored.cacheError && !scan.directoryError
    && scan.skipped === 0 && scan.partial === 0 && scan.deferred === 0 && !directoryPartial;
  const backfill = await runDecisionBackfill({
    archive, paseo, conversations, workspaceRoots, now, batchSize: options.backfillBatchSize, timeZone, log, recentComplete,
  });
  return { messages: rows.length, decisions: scan.decisions.length, skipped: null, backfill };
}

function defaultLog(message: string, error?: unknown): void {
  try {
    console.warn(`[clear-chat] ${message}`, error ?? "");
  } catch {
    // Logging must never take the plugin down.
  }
}
