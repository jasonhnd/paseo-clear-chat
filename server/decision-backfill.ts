import type { PaseoApi } from "@getpaseo/client";
import type { DecisionRecord } from "../shared/decision-ledger";
import { previousDayKey } from "../shared/local-day";
import { decisionsOfConversation, readTurns } from "./decision-scan";
import type { BackfillProgress, HistoryArchive } from "./history-archive";
import { zoneDayBounds, zoneDayKey, type HistoryConversation } from "./history-reader";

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
 * A conversation whose timeline cannot be read is left unmarked and tried again next run.
 * A page budget bounds one conversation's read; a conversation with more pages than that in
 * the window keeps what the pages held, which the archive cannot tell apart from a shorter
 * history.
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
  /** The directory as this run read it; the sweep never lists it again. */
  conversations: readonly HistoryConversation[];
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
  if (previous && previous.lastRunAt > 0) {
    // The recent pass reads yesterday and today. Comparing days, not hours, is what catches a
    // stop that crosses midnight: a run yesterday at 09:00 and one today at 11:00 still cover
    // every day, while a last run two days back leaves a day that no pass ever read.
    const lastRunDay = zoneDayKey(previous.lastRunAt, options.timeZone);
    if (lastRunDay < dayBefore(zoneDayKey(options.now, options.timeZone), GAP_DAYS)) covered = {};
  }

  const batch = pendingConversations(options.conversations, covered, window.from).slice(0, Math.max(1, batchSize));
  const decisions: DecisionRecord[] = [];
  let scanned = 0;
  for (const conversation of batch) {
    let read;
    try {
      read = await readTurns(paseo.agents, conversation.id, window.from, BACKFILL_PAGES);
    } catch (error) {
      log(`could not read the timeline of ${conversation.id} for the backfill`, error);
      read = null;
    }
    // A failed read, and a read that stopped at its page budget, both leave the conversation
    // open: marking it covered is what would make a missing decision permanent.
    if (!read || !read.complete) continue;
    let found: DecisionRecord[];
    try {
      found = decisionsOfConversation(conversation, read.turns, window.from, window.until);
    } catch (error) {
      log(`could not pair answers in ${conversation.id} for the backfill`, error);
      continue;
    }
    // Per conversation, so a shard that cannot be read leaves exactly the conversations its
    // decisions belong to unmarked instead of the whole batch.
    if (found.length > 0) {
      const merged = await options.archive.mergeDecisions(found);
      if (merged.cacheError) {
        log(`could not store the decisions of ${conversation.id}; it stays open`);
        continue;
      }
    }
    decisions.push(...found);
    covered[conversation.id] = window.from;
    scanned += 1;
  }
  const written = await options.archive.writeBackfillProgress({
    version: 1,
    windowDays,
    lastRunAt: options.now,
    covered,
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
  const covered = previous && previous.windowDays === windowDays ? previous.covered : {};
  const waiting = pendingConversations(conversations, covered, window.from);
  return { fromDay: window.fromDay, pendingThroughDay: pendingThroughDay(waiting, window.lastDay, timeZone) };
}
