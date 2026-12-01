import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  SEARCH_MIN_CHARS,
  SEARCH_RESULT_LIMIT,
  historySearchRpc,
  createSearchCollector,
  searchQueryLength,
  type HistorySearchResult,
  type SearchDecisionSource,
} from "../shared/history-search";
import { HistoryArchive, type ArchiveFileHooks } from "./history-archive";
import { backfillStatus } from "./decision-backfill";
import { listHistoryConversations } from "./history-conversations";
import { readHistoryData } from "./history-reader";
import { rememberPaseo } from "./paseo-handle";
import { collectTimelineSearchMessages } from "./search-timeline";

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
  const now = options.now ?? Date.now;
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

      // The same rule the day RPC uses: a partial directory cannot prove a session is gone,
      // so only a complete directory may drop an archived session.
      const present = new Set(directoryPartial ? fast.readSessions : fast.presentSessions);
      // Records are matched as they are read; only the newest 200 hits are kept.
      const collector = createSearchCollector(input.query, titles, SEARCH_RESULT_LIMIT);
      // The source goes first: when the archive and the source hold the same message, the
      // source's copy is the one kept.
      for (const row of fast.messages) {
        collector.addMessage({ agentId: row.agentId, at: row.at, text: row.text, id: row.messageId ?? null });
      }

      let archiveDecisions: Awaited<ReturnType<HistoryArchive["readDecisions"]>> | null = null;
      let archiveError = false;
      try {
        archiveDecisions = await archive.readDecisions();
      } catch (error) {
        archiveError = true;
        log("could not read the decision archive for search", error);
      }
      // Conversations the fast path did not cover are read through their timelines, the same
      // way the day page reads them. Without this, a message the page shows from another
      // provider (or a skipped database) would answer "no matches".
      const slowIds = new Set(fast.slowConversationIds);
      const timeline = await collectTimelineSearchMessages(
        context.paseo,
        conversations.filter(conversation => slowIds.has(conversation.id)),
        { now },
      );
      for (const row of timeline.messages) {
        collector.addMessage({
          agentId: row.agentId, at: row.at, text: row.text, id: row.id, seq: row.seq,
        });
      }
      // A message the live timeline answered is authoritative at its instant: an archive row
      // for the same conversation and instant may hold text that has since been rewritten or
      // rewound. Older instants the timeline did not reach still come from the archive.
      const liveInstants = new Set(timeline.messages.map(row => `${row.agentId}\u0000${row.at}`));

      let archiveScan: Awaited<ReturnType<HistoryArchive["scanMessages"]>> | null = null;
      try {
        // Month by month: the search keeps only its own dedupe keys, not every record.
        archiveScan = await archive.scanMessages(record => {
          if (present.has(record.sessionId)) return;
          if (liveInstants.has(`${record.agentId}\u0000${record.at}`)) return;
          if (record.text !== undefined) {
            collector.addMessage({ agentId: record.agentId, at: record.at, text: record.text });
          }
        });
      } catch (error) {
        archiveError = true;
        log("could not read the message archive for search", error);
      }
      for (const record of archiveDecisions?.decisions ?? []) {
        const decision: SearchDecisionSource = {
          ...record,
          title: titles.get(record.agentId) ?? record.title ?? null,
        };
        collector.addDecision(decision);
      }

      const found = collector.finish();
      const matchMs = found.matchMs;
      const unreadableMonths = [...new Set([
        ...(archiveScan?.failedMonths ?? []),
        ...(archiveDecisions?.failedMonths ?? []),
      ])].sort();
      const backfill = await backfillStatus(archive, conversations, now(), input.timeZone);
      return {
        ...found,
        unreadableMonths,
        // A shard that could not be read, or a directory that could not be listed, means the
        // answer may be short even when it can name no month.
        archiveError: archiveError
          || archiveScan?.cacheError === true
          || archiveDecisions?.cacheError === true,
        timelinePartial: timeline.partial,
        timelinePartialConversations: timeline.partialConversations,
        countOnlyMonths: archiveScan?.countOnlyMonths ?? [],
        decisionBackfillPending: backfill.pendingThroughDay !== null,
        matchMs,
      };
    });
    return true;
  } catch {
    return false;
  }
}

/** A shape-valid answer for a query too short to search. */
export function emptyAnswer(matchMs = 0): HistorySearchResult {
  return {
    total: 0,
    results: [],
    truncated: false,
    unreadableMonths: [],
    archiveError: false,
    timelinePartial: false,
    timelinePartialConversations: [],
    countOnlyMonths: [],
    decisionBackfillPending: false,
    matchMs,
  };
}

function defaultLog(message: string, error?: unknown): void {
  try {
    console.warn(`[clear-chat] ${message}`, error ?? "");
  } catch {
    // Logging must never take the plugin down.
  }
}
