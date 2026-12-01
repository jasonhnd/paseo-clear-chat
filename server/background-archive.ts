import type { PaseoApi } from "@getpaseo/client";
import { previousDayKey } from "../shared/local-day";
import { collectDecisions } from "./decision-scan";
import type { HistoryArchive } from "./history-archive";
import { listHistoryConversations } from "./history-conversations";
import { readHistoryData, zoneDayBounds, zoneDayKey } from "./history-reader";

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
  /** The host API remembered from an RPC call or a lifecycle hook; null before either. */
  paseo: PaseoApi | null;
  /** Hermes root, defaulted from `~/.hermes` by the reader when absent. */
  root?: string;
  now?: () => number;
  /** The daemon's zone; null uses the daemon's own clock. */
  timeZone?: string | null;
  log?: (message: string, error?: unknown) => void;
}

export interface BackgroundArchiveResult {
  /** Messages the pass read. */
  messages: number;
  /** Decisions the pass found (already stored ones included). */
  decisions: number;
  /** Why the pass did nothing, when it did nothing. */
  skipped: "no-handle" | "nothing-active" | null;
}

export async function archiveRecent(options: BackgroundArchiveOptions): Promise<BackgroundArchiveResult> {
  const log = options.log ?? defaultLog;
  const { archive, paseo } = options;
  if (!paseo) return { messages: 0, decisions: 0, skipped: "no-handle" };
  const now = (options.now ?? Date.now)();
  const timeZone = options.timeZone ?? null;
  const today = zoneDayKey(now, timeZone);
  const yesterday = previousDayKey(today);
  const from = zoneDayBounds(yesterday, timeZone).from;
  const until = zoneDayBounds(today, timeZone).until;

  const { conversations } = await listHistoryConversations(paseo);
  const active = conversations.filter(conversation => conversation.lastActiveAt >= from);
  if (active.length === 0) return { messages: 0, decisions: 0, skipped: "nothing-active" };

  // One day-scoped pass covers both days: the reader's window reaches a day back, and the
  // rows are filtered to the two local days before they reach the archive.
  const fast = readHistoryData({ conversations, root: options.root, timeZone }, today);
  const rows = fast.messages.filter(message => {
    const day = zoneDayKey(message.at, timeZone);
    return day === today || day === yesterday;
  });
  if (rows.length > 0) await archive.mergeRecent(rows);

  const scan = await collectDecisions(paseo, { from, until, conversations, log });
  if (scan.decisions.length > 0) await archive.mergeDecisions(scan.decisions);
  return { messages: rows.length, decisions: scan.decisions.length, skipped: null };
}

function defaultLog(message: string, error?: unknown): void {
  try {
    console.warn(`[clear-chat] ${message}`, error ?? "");
  } catch {
    // Logging must never take the plugin down.
  }
}
