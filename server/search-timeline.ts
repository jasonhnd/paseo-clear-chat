import type { PaseoApi } from "@getpaseo/client";
import { classifyUserMessage, isEmptyMessageText } from "../shared/user-message-kind";
import { readTurns } from "./decision-scan";
import type { HistoryConversation } from "./history-reader";

/**
 * Reads the conversations the fast Hermes read could not cover, through their timelines.
 *
 * The day page already does this for one day: a conversation from another provider, or one
 * whose database the fast read skipped, is read from `agents.ref(id).timeline` and its rows
 * are shown beside the fast rows. Search must see the same messages, or a message the page
 * shows would answer "no matches".
 *
 * A full-history timeline read is unbounded, so this pass has a per-conversation page
 * budget and an overall deadline. Whatever it cannot reach is reported as `partial`; the
 * screen then says the search was not complete instead of presenting a short answer as
 * final. Recent conversations are read first: the common case is a message typed recently.
 */

export interface TimelineSearchMessage {
  agentId: string;
  at: number;
  text: string;
}

export interface TimelineSearchOptions {
  /** Timeline pages one conversation may take. */
  maxPages?: number;
  /** Milliseconds the whole pass may spend. */
  budgetMs?: number;
  now?: () => number;
  log?: (message: string, error?: unknown) => void;
}

export interface TimelineSearchResult {
  messages: TimelineSearchMessage[];
  /** At least one conversation was not read to its beginning, or was skipped. */
  partial: boolean;
  /** Conversations the pass opened. */
  scanned: number;
  /** Conversations whose timeline could not be read at all. */
  failed: number;
  /** The host has no timeline API; the day page cannot show those rows either. */
  unsupported: boolean;
}

/** Pages one conversation may take in one search. */
export const SEARCH_TIMELINE_PAGES = 12;
/** The whole timeline pass gives up after this, so one slow conversation cannot hold search. */
export const SEARCH_TIMELINE_BUDGET_MS = 1500;

export async function collectTimelineSearchMessages(
  paseo: PaseoApi | null | undefined,
  conversations: readonly HistoryConversation[],
  options: TimelineSearchOptions = {},
): Promise<TimelineSearchResult> {
  const agents = paseo?.agents;
  if (!agents || typeof agents.ref !== "function") {
    // No timeline API: the day view cannot reach these conversations either, so search is
    // not missing anything the calendar can show.
    return { messages: [], partial: false, scanned: 0, failed: 0, unsupported: true };
  }
  const now = options.now ?? Date.now;
  const deadline = now() + (options.budgetMs ?? SEARCH_TIMELINE_BUDGET_MS);
  const maxPages = options.maxPages ?? SEARCH_TIMELINE_PAGES;
  const log = options.log ?? defaultLog;
  // Recent activity first: if the deadline stops the pass, the conversations a person is
  // most likely to search are the ones already read.
  const ordered = [...conversations].sort((left, right) => right.lastActiveAt - left.lastActiveAt);
  const messages: TimelineSearchMessage[] = [];
  let partial = false;
  let scanned = 0;
  let failed = 0;
  for (const conversation of ordered) {
    if (now() >= deadline) {
      partial = true;
      break;
    }
    scanned += 1;
    let read;
    try {
      read = await readTurns(agents, conversation.id, 0, maxPages, deadline);
    } catch (error) {
      log(`could not read the timeline of ${conversation.id} for search`, error);
      read = null;
    }
    if (!read) {
      failed += 1;
      partial = true;
      continue;
    }
    // `from` is zero, so only reaching the beginning of the timeline makes the read complete.
    if (!read.complete) partial = true;
    for (const turn of read.turns) {
      if (turn.kind !== "user") continue;
      const classified = classifyUserMessage(turn.text);
      if (classified.kind !== "human" || isEmptyMessageText(classified.text)) continue;
      messages.push({ agentId: conversation.id, at: turn.at, text: classified.text });
    }
  }
  return { messages, partial, scanned, failed, unsupported: false };
}

function defaultLog(message: string, error?: unknown): void {
  try {
    console.warn(`[clear-chat] ${message}`, error ?? "");
  } catch {
    // Logging must never take the plugin down.
  }
}
