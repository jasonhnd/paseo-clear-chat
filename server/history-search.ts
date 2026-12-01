import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  SEARCH_MIN_CHARS,
  SEARCH_RESULT_LIMIT,
  historySearchRpc,
  searchHistoryRecords,
  searchQueryLength,
  type HistorySearchResult,
  type SearchDecisionSource,
  type SearchMessageSource,
} from "../shared/history-search";
import { HistoryArchive, type ArchiveFileHooks } from "./history-archive";
import { listHistoryConversations } from "./history-conversations";
import { readHistoryData } from "./history-reader";
import { rememberPaseo } from "./paseo-handle";

/**
 * The `history.search` method.
 *
 * It reads the same two places the calendar does: the messages Hermes still has for every
 * top-level conversation, and every month of the plugin's own archive. A session the fast
 * read completed is authoritative, so its archived copy is skipped; that is the dedupe
 * between the archive and the source. An archived session Hermes no longer has is searched
 * as it was stored. Identical messages seen under two sessions (a fork) collapse to one hit.
 *
 * Decisions come from the archive's own ledger. A decision hit carries the whole decision so
 * the screen can draw it as a decision, and the plain message row of the same utterance is
 * left out.
 *
 * Search is additive to the calendar: the method is registered after the two calendar
 * contracts succeeded, and a host that refuses it keeps the calendar. A month shard that
 * cannot be read leaves its month out of the answer and is named in `unreadableMonths`; the
 * readable shards and the source read still answer.
 */

export interface HistorySearchHandlerOptions {
  /** Hermes root, injected by tests. */
  root?: string;
  /** Paseo home for the archive; injected by tests. */
  home?: string;
  maxMonthBytes?: number;
  now?: () => number;
  files?: ArchiveFileHooks;
  /** The archive the calendar handlers already share, so reads queue on the same instance. */
  archive?: HistoryArchive;
  log?: (message: string, error?: unknown) => void;
}

export function registerHistorySearch(
  server: Pick<PluginServerContext, "handle"> | null | undefined,
  options: HistorySearchHandlerOptions = {},
): boolean {
  if (!server || typeof server.handle !== "function") return false;
  const archive = options.archive ?? new HistoryArchive({
    home: options.home,
    maxMonthBytes: options.maxMonthBytes,
    now: options.now,
    files: options.files,
  });
  const log = options.log ?? defaultLog;
  try {
    server.handle(historySearchRpc, async (input, context): Promise<HistorySearchResult> => {
      rememberPaseo(context.paseo);
      if (searchQueryLength(input.query) < SEARCH_MIN_CHARS) {
        return emptyAnswer(0);
      }
      const { conversations, directoryPartial } = await listHistoryConversations(context.paseo);
      const fast = readHistoryData({ conversations, root: options.root, timeZone: input.timeZone });
      const titles = new Map<string, string | null>(
        conversations.map(conversation => [conversation.id, conversation.title ?? null]),
      );

      let archiveMessages: Awaited<ReturnType<HistoryArchive["read"]>> | null = null;
      let archiveDecisions: Awaited<ReturnType<HistoryArchive["readDecisions"]>> | null = null;
      let archiveError = false;
      try {
        archiveMessages = await archive.read();
      } catch (error) {
        archiveError = true;
        log("could not read the message archive for search", error);
      }
      try {
        archiveDecisions = await archive.readDecisions();
      } catch (error) {
        archiveError = true;
        log("could not read the decision archive for search", error);
      }

      // The same rule the day RPC uses: a partial directory cannot prove a session is gone,
      // so only a complete directory may drop an archived session.
      const present = new Set(directoryPartial ? fast.readSessions : fast.presentSessions);
      const messages: SearchMessageSource[] = [];
      const seen = new Set<string>();
      const pushMessage = (agentId: string, at: number, text: string): void => {
        if (!text) return;
        const key = `${agentId}\u0000${at}\u0000${text}`;
        if (seen.has(key)) return;
        seen.add(key);
        messages.push({ agentId, at, text });
      };
      // The source goes first: when the archive and the source hold the same message, the
      // source's copy is the one kept.
      for (const row of fast.messages) pushMessage(row.agentId, row.at, row.text);
      for (const record of archiveMessages?.messages ?? []) {
        if (present.has(record.sessionId)) continue;
        if (typeof record.text !== "string") continue;
        pushMessage(record.agentId, record.at, record.text);
      }
      const decisions: SearchDecisionSource[] = (archiveDecisions?.decisions ?? []).map(record => ({
        ...record,
        title: titles.get(record.agentId) ?? record.title ?? null,
      }));

      const started = performance.now();
      const found = searchHistoryRecords(messages, decisions, titles, input.query, SEARCH_RESULT_LIMIT);
      const searchMs = Math.round(performance.now() - started);
      const unreadableMonths = [...new Set([
        ...(archiveMessages?.failedMonths ?? []),
        ...(archiveDecisions?.failedMonths ?? []),
      ])].sort();
      return {
        ...found,
        unreadableMonths,
        // A shard that could not be read, or a directory that could not be listed, means the
        // answer may be short even when it can name no month.
        archiveError: archiveError
          || archiveMessages?.cacheError === true
          || archiveDecisions?.cacheError === true,
        searchMs,
      };
    });
    return true;
  } catch {
    return false;
  }
}

/** A shape-valid answer for a query too short to search. */
export function emptyAnswer(searchMs = 0): HistorySearchResult {
  return {
    total: 0,
    results: [],
    truncated: false,
    unreadableMonths: [],
    archiveError: false,
    searchMs,
  };
}

function defaultLog(message: string, error?: unknown): void {
  try {
    console.warn(`[clear-chat] ${message}`, error ?? "");
  } catch {
    // Logging must never take the plugin down.
  }
}
