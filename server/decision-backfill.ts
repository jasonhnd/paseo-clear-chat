import type { PaseoApi } from "@getpaseo/client";
import type { DecisionRecord } from "../shared/decision-ledger";
import { previousDayKey } from "../shared/local-day";
import { decisionsOfConversation, readTurns } from "./decision-scan";
import type { BackfillProgress, HistoryArchive } from "./history-archive";
import { zoneDayBounds, zoneDayKey, type HistoryConversation } from "./history-reader";
import { readWorkspaceRoots, workspaceProjectRoot, canonicalProjectPath, type WorkspaceRoots } from "./workspace-roots";

/**
 * The slow catch-up sweep behind the decision ledger.
 *
 * The recent pass keeps yesterday and today current, and a page open keeps the same two days
 * current. Neither reaches a day that was typed before the plugin ran, so the archive would
 * start empty and stay empty for the past. This pass walks the conversations that were active
 * in the last 31 days, newest activity first, a fixed number per run (20), and records each
 * conversation's window start in `decisions-backfill.json` when its history is swept.
 *
 * The sweep covers `[window start, start of yesterday)`: yesterday and today belong to the
 * recent pass, so the two never read the same page twice. A conversation is done once its
 * recorded window start is at or before the current one, which is permanent because the
 * window start only moves forward and every later day was in the recent pass's range when it
 * was current. A process that was not running for longer than that range (two days) may have
 * missed days: the whole progress map is dropped and the sweep starts over, which the dedup
 * key makes idempotent.
 *
 * When a window counts as done, in one place:
 * - only a read that reached the start of the window, whose decisions were confirmed stored
 *   (the merge answered without a cache error), marks the conversation as covered;
 * - an unfinished read keeps its place and resumes from the page the last run failed to finish,
 *   so the next batch re-reads that page and a question at the boundary keeps its answer;
 * - a cursor the host no longer recognises is dropped and that conversation is read from the
 *   tail again in the same run; the decision key makes the repeated rows harmless;
 * - the gap is judged from the last day the recent pass completed, never from when it last
 *   tried; a missing value counts as "no known coverage"; and the reset happens once per day,
 *   so a run that keeps failing does not reset the batches back to the same twenty.
 */

export const BACKFILL_WINDOW_DAYS = 31;
export const BACKFILL_BATCH_SIZE = 20;
/** Timeline pages one conversation may take in one sweep. */
const BACKFILL_PAGES = 60;
/** Runs on two consecutive days leave no hole; a run older than that leaves the days between. */
const GAP_DAYS = 2;

export interface BackfillWindow {
  /** The first local day the sweep covers. */
  fromDay: string;
  /** Its first instant. */
  from: number;
  /** The last local day the sweep covers. */
  lastDay: string;
  /** First instant of yesterday: the exclusive end, owned by the recent pass. */
  until: number;
}

function dayBefore(day: string, days: number): string {
  let value = day;
  for (let index = 0; index < days; index += 1) value = previousDayKey(value);
  return value;
}

export function backfillWindow(
  nowMs: number, timeZone: string | null | undefined, windowDays: number = BACKFILL_WINDOW_DAYS,
): BackfillWindow {
  const today = zoneDayKey(nowMs, timeZone);
  const fromDay = dayBefore(today, Math.max(1, windowDays) - 1);
  const yesterday = previousDayKey(today);
  const lastDay = previousDayKey(yesterday);
  return {
    fromDay,
    from: zoneDayBounds(fromDay, timeZone).from,
    lastDay,
    until: zoneDayBounds(yesterday, timeZone).from,
  };
}

export interface BackfillOptions {
  archive: HistoryArchive;
  paseo: PaseoApi | null;
  /**
   * True when the caller's recent pass read yesterday and today completely. The gap is
   * measured from the last time this was true: a recent pass that keeps failing leaves days
   * no pass read, and the sweep has to re-read them even though it keeps running.
   */
  recentComplete?: boolean;
  /** The directory as this run read it; the sweep never lists it again. */
  conversations: readonly HistoryConversation[];
  /** `workspaceId -> repository root`; read once here when the caller has no map. */
  workspaceRoots?: ReadonlyMap<string, string>;
  now: number;
  windowDays?: number;
  batchSize?: number;
  timeZone?: string | null;
  log?: (message: string, error?: unknown) => void;
}

export interface BackfillRun {
  /** Conversations this run swept. */
  scanned: number;
  /** Conversations still waiting for a sweep. */
  remaining: number;
  complete: boolean;
  fromDay: string;
  /** The latest day whose decisions may still be missing; null once the sweep is done. */
  pendingThroughDay: string | null;
}

export interface BackfillStatus {
  fromDay: string;
  pendingThroughDay: string | null;
}

function pendingConversations(
  conversations: readonly HistoryConversation[],
  covered: Readonly<Record<string, number>>,
  from: number,
): HistoryConversation[] {
  return conversations
    .filter(conversation => conversation.lastActiveAt >= from
      && (covered[conversation.id] ?? Number.POSITIVE_INFINITY) > from)
    .sort((left, right) => right.lastActiveAt - left.lastActiveAt
      || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

/** The list from just after `afterId` (wrapping), so repeated runs walk every conversation. */
function rotateAfter(
  conversations: readonly HistoryConversation[], afterId: string | null,
): HistoryConversation[] {
  if (afterId === null) return [...conversations];
  const index = conversations.findIndex(conversation => conversation.id === afterId);
  if (index < 0) return [...conversations];
  return [...conversations.slice(index + 1), ...conversations.slice(0, index + 1)];
}

/** The latest day any waiting conversation was active on, never past the sweep's own end. */
function pendingThroughDay(
  pending: readonly HistoryConversation[], lastDay: string, timeZone: string | null | undefined,
): string | null {
  if (pending.length === 0) return null;
  let latest = "";
  for (const conversation of pending) {
    const day = zoneDayKey(conversation.lastActiveAt, timeZone);
    if (day > latest) latest = day;
  }
  return latest > lastDay ? lastDay : latest;
}

function warn(message: string, error?: unknown): void {
  try {
    console.warn(`[clear-chat] ${message}`, error ?? "");
  } catch {
    // Logging must never take the plugin down.
  }
}

/**
 * One background sweep: up to `batchSize` conversations, one merge, one progress write.
 * Never throws; a missing host handle or an unreadable progress file answers "unknown".
 */
export async function runDecisionBackfill(options: BackfillOptions): Promise<BackfillRun> {
  const log = options.log ?? warn;
  const windowDays = options.windowDays ?? BACKFILL_WINDOW_DAYS;
  const batchSize = options.batchSize ?? BACKFILL_BATCH_SIZE;
  const window = backfillWindow(options.now, options.timeZone, windowDays);
  const idle: BackfillRun = { scanned: 0, remaining: 0, complete: true, fromDay: window.fromDay, pendingThroughDay: null };
  const { paseo } = options;
  if (!paseo?.agents || typeof paseo.agents.ref !== "function") return idle;

  let stored: { progress: BackfillProgress | null; cacheError: boolean };
  try {
    stored = await options.archive.readBackfillProgress();
  } catch (error) {
    log("could not read the decision backfill progress", error);
    return { ...idle, complete: false, pendingThroughDay: window.lastDay };
  }
  if (stored.cacheError) {
    // An unreadable progress file is not proof that nothing is left; keep the hint on.
    return { ...idle, complete: false, pendingThroughDay: window.lastDay };
  }
  const previous = stored.progress;
  let covered: Record<string, number> = previous && previous.windowDays === windowDays
    ? { ...previous.covered }
    : {};
  let resume: Record<string, { epoch: string; seq: number }> = previous?.resume ? { ...previous.resume } : {};
  const today = zoneDayKey(options.now, options.timeZone);
  // The recent pass reads yesterday and today. Its last *successful* day, not its last attempt,
  // is what says whether any day went unread: a pass that keeps failing still advances the
  // clock, but nothing has covered the days it missed. A missing value is "no known coverage",
  // never a fallback to the last attempt: a first install or an older progress file has no
  // successful day yet.
  const recentDay = previous?.recentDay ?? null;
  const gap = recentDay === null || recentDay <= dayBefore(today, GAP_DAYS);
  const resetDoneToday = previous?.gapResetDay === today;
  if (gap && !resetDoneToday) {
    // A day at or before the day before yesterday was never read by a complete recent pass, so
    // every conversation inside the sweep has to be read again, including the ones already
    // marked covered. Only the "covered" claim is withdrawn: the place an unfinished read had
    // reached stays, so a conversation longer than one batch is not sent back to its tail
    // every day and never finishes. The reset happens once per day, and the batch keeps
    // rotating from where it stopped, so a single run a day still reaches every conversation.
    covered = {};
  }

  // The batch turns: it starts after the conversation the last run ended on, so the same first
  // twenty are not read again and again when a day has only one run.
  const pendingList = pendingConversations(options.conversations, covered, window.from);
  const rotated = rotateAfter(pendingList, previous?.rotation ?? null);
  const batch = rotated.slice(0, Math.max(1, batchSize));
  // One workspace list for the whole batch: every conversation of one repository writes the
  // same root, and a host without the list leaves each conversation on its cwd. An empty batch
  // has nobody to resolve, so it costs no host call on an idle rotation.
  const roots: WorkspaceRoots = batch.length === 0
    ? new Map()
    : options.workspaceRoots ?? await readWorkspaceRoots(paseo, log);
  const decisions: DecisionRecord[] = [];
  let scanned = 0;
  for (const conversation of batch) {
    let read;
    try {
      read = await readTurns(
        paseo.agents, conversation.id, window.from, BACKFILL_PAGES, undefined, resume[conversation.id] ?? null,
      );
    } catch (error) {
      log(`could not read the timeline of ${conversation.id} for the backfill`, error);
      read = null;
    }
    if (read?.stale) {
      // The host rebuilt the timeline: the stored position can never work again. Drop it and
      // read from the tail once, now; the decision key makes the repeated rows harmless.
      delete resume[conversation.id];
      try {
        read = await readTurns(paseo.agents, conversation.id, window.from, BACKFILL_PAGES);
      } catch (error) {
        log(`could not re-read the timeline of ${conversation.id} from its tail`, error);
        read = null;
      }
    }
    // A failed read leaves the conversation open; marking it covered is what would make a
    // missing decision permanent.
    if (!read || read.stale) continue;
    let found: DecisionRecord[];
    try {
      const projectRoot = workspaceProjectRoot(roots, conversation);
      // A root is the project when the host names one. Without it the cwd is the project, so it
      // is resolved once; the card's request is resolved the same way and a new record meets it.
      const projectCwd = projectRoot
        ? conversation.cwd
        : await canonicalProjectPath(conversation.cwd) ?? conversation.cwd;
      found = decisionsOfConversation(
        { ...conversation, cwd: projectCwd, projectRoot },
        read.turns, window.from, window.until,
      );
    } catch (error) {
      log(`could not pair answers in ${conversation.id} for the backfill`, error);
      continue;
    }
    // What this read did find is stored even when the read stopped early: the sweep resumes
    // from its cursor next run, so a long conversation is covered a page batch at a time
    // instead of being read sixty pages every half hour and stored never.
    if (found.length > 0) {
      const merged = await options.archive.mergeDecisions(found);
      if (merged.cacheError) {
        log(`could not store the decisions of ${conversation.id}; it stays open`);
        continue;
      }
    }
    decisions.push(...found);
    if (!read.complete) {
      // A page that timed out without a new position keeps the old one: the next run tries the
      // same place again instead of starting the conversation over.
      if (read.resumeCursor) resume[conversation.id] = { epoch: read.resumeCursor.epoch, seq: read.resumeCursor.seq };
      else if (!read.timedOut) delete resume[conversation.id];
      continue;
    }
    covered[conversation.id] = window.from;
    delete resume[conversation.id];
    scanned += 1;
  }
  const written = await options.archive.writeBackfillProgress({
    version: 1,
    windowDays,
    lastRunAt: options.now,
    recentDay: options.recentComplete === false ? previous?.recentDay ?? null : today,
    gapResetDay: gap && !resetDoneToday ? today : previous?.gapResetDay ?? null,
    covered,
    resume,
    rotation: batch.length > 0 ? batch[batch.length - 1]!.id : previous?.rotation ?? null,
  });
  if (!written) log("could not write the decision backfill progress");
  const waiting = pendingConversations(options.conversations, covered, window.from);
  return {
    scanned,
    remaining: waiting.length,
    complete: waiting.length === 0,
    fromDay: window.fromDay,
    pendingThroughDay: pendingThroughDay(waiting, window.lastDay, options.timeZone),
  };
}

/**
 * The hint the day view needs, read without sweeping: which days the sweep still covers and
 * the latest day that may be missing. A progress file that is missing or unreadable counts as
 * "not swept yet", so the screen never claims a day is empty when it is merely unread.
 */
export async function backfillStatus(
  archive: HistoryArchive,
  conversations: readonly HistoryConversation[],
  nowMs: number,
  timeZone: string | null | undefined,
  windowDays: number = BACKFILL_WINDOW_DAYS,
): Promise<BackfillStatus> {
  const window = backfillWindow(nowMs, timeZone, windowDays);
  let stored;
  try {
    stored = await archive.readBackfillProgress();
  } catch {
    return { fromDay: window.fromDay, pendingThroughDay: window.lastDay };
  }
  if (stored.cacheError) return { fromDay: window.fromDay, pendingThroughDay: window.lastDay };
  const previous = stored.progress;
  const today = zoneDayKey(nowMs, timeZone);
  const recentDay = previous?.recentDay ?? null;
  // A recent pass that has not completed for two days leaves days no pass read, and no
  // successful day at all is the same state: the days the sweep covers are not settled yet.
  const gap = recentDay === null || recentDay <= dayBefore(today, GAP_DAYS);
  const covered = !gap && previous && previous.windowDays === windowDays ? previous.covered : {};
  const waiting = pendingConversations(conversations, covered, window.from);
  return { fromDay: window.fromDay, pendingThroughDay: pendingThroughDay(waiting, window.lastDay, timeZone) };
}
