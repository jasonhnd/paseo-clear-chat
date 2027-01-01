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
import { readHistoryData, zoneDayKey } from "./history-reader";
import { rememberPaseo } from "./paseo-handle";
import { callerCacheKey } from "./cache-keys";
import { normalizeProjectlessAgents } from "../shared/projectless-report";
import { rememberProjectlessAgents } from "./projectless-report-cache";
import { collectTimelineSearchMessages, type TimelinePartialConversation } from "./search-timeline";
import { localDateKey } from "../shared/local-day";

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
      // Names this call's handle for the caller-keyed caches the directory read keeps.
      callerCacheKey(context);
      if (searchQueryLength(input.query) < SEARCH_MIN_CHARS) {
        return emptyAnswer(0);
      }
      const rawReport = input?.projectlessAgents;
      const { conversations, directoryPartial, verifiedProjectless, rejectedProjectlessIds } = await listHistoryConversations(context.paseo, {
        projectlessAgents: normalizeProjectlessAgents(rawReport),
      });
      await rememberProjectlessAgents(rawReport, {
        home: options.home, now, verified: verifiedProjectless ?? [], rejectedIds: rejectedProjectlessIds,
      });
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
      // The oldest message the archive knows for each conversation. It proves that a
      // conversation had user messages before whatever its latest timeline page shows.
      const archiveEarliest = new Map<string, number>();
      try {
        // Month by month: the search keeps only its own dedupe keys, not every record.
        archiveScan = await archive.scanMessages(record => {
          const known = archiveEarliest.get(record.agentId);
          if (known === undefined || record.at < known) archiveEarliest.set(record.agentId, record.at);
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
      // A decision's instant is also evidence that the person spoke then. The ledger is not
      // a message source, but it can show that a timeline missing older turns is incomplete.
      // An excluded record is still evidence the person spoke: exclusion changes what counts
      // as a decision, never what happened in the conversation.
      for (const record of [...archiveDecisions?.decisions ?? [], ...archiveDecisions?.excluded ?? []]) {
        const known = archiveEarliest.get(record.agentId);
        if (known === undefined || record.at < known) archiveEarliest.set(record.agentId, record.at);
      }
      for (const record of archiveDecisions?.decisions ?? []) {
        const decision: SearchDecisionSource = {
          ...record,
          title: titles.get(record.agentId) ?? record.title ?? null,
        };
        collector.addDecision(decision);
      }

      const found = collector.finish(archiveDecisions?.cacheError === false && !directoryPartial
        ? archiveDecisions.decisions : undefined);
      // The answer's own hits: an archived instant the answer carries cannot support "older
      // messages may not have been found", because that message is on screen.
      const hitInstants = new Set(found.results.map(hit => `${hit.agentId}\u0000${hit.at}`));
      const matchMs = found.matchMs;
      // The calendar's day read calls a conversation unavailable when the directory says
      // the person spoke in a day, but the timeline returned no user message for it. Search
      // has no selected day, so it applies the same evidence to every slow conversation:
      // no timeline messages at all, a directory's latest user message outside the
      // timeline's range, a day the directory names without a timeline message, or an
      // archived/decided message older than the timeline's earliest turn all mean the
      // timeline is not the whole history. Those conversations are named, not silently
      // treated as complete.
      const byAgent = new Map<string, { at: number }[]>();
      for (const row of timeline.messages) {
        const list = byAgent.get(row.agentId);
        if (list) list.push(row);
        else byAgent.set(row.agentId, [row]);
      }
      // Every user-side instant the timeline showed, whatever its kind. The day reader counts
      // any user row as proof it could read that moment, before it decides the kind; using the
      // same rows here keeps search and the day page from disagreeing about a machine envelope.
      const userInstantsByAgent = new Map<string, number[]>();
      for (const row of timeline.userMessages) {
        const list = userInstantsByAgent.get(row.agentId);
        if (list) list.push(row.at);
        else userInstantsByAgent.set(row.agentId, [row.at]);
      }
      const coverageGaps: TimelinePartialConversation[] = [];
      if (!timeline.unsupported) {
        for (const conversation of conversations) {
          if (!slowIds.has(conversation.id)) continue;
          const archived = archiveEarliest.get(conversation.id);
          // Only an archived instant the answer does not show still speaks for an older turn
          // the search could not return; an archived message already in the results does not.
          const evidence = archived !== undefined && hitInstants.has(`${conversation.id}\u0000${archived}`)
            ? undefined
            : archived;
          if (timelineCoverageGap(
            conversation.lastUserMessageAt ?? null,
            byAgent.get(conversation.id) ?? [],
            userInstantsByAgent.get(conversation.id) ?? [],
            evidence,
            input.timeZone,
          )) {
            coverageGaps.push({ agentId: conversation.id, title: conversation.title ?? null });
          }
        }
      }
      const partialConversations = [...timeline.partialConversations];
      for (const gap of coverageGaps) {
        if (!partialConversations.some(item => item.agentId === gap.agentId)) partialConversations.push(gap);
      }
      const timelinePartial = timeline.partial || coverageGaps.length > 0;
      // A coverage gap is a conversation the timeline already read to its beginning; asking
      // again returns the same rows. Only a conversation the timeline walk cut short with a
      // cursor left keeps the search continuable.
      const timelineContinuable = timeline.continuable;
      const unreadableMonths = [...new Set([
        ...(archiveScan?.failedMonths ?? []),
        ...(archiveDecisions?.failedMonths ?? []),
      ])].sort();
      const backfill = await backfillStatus(archive, conversations, now(), input.timeZone);
      const results = found.results.map(hit => {
        if (!hit.cardAnswer || backfill.pendingThroughDay === null) return hit;
        const day = zoneDayKey(hit.at, input.timeZone);
        if (day < backfill.fromDay || day > backfill.pendingThroughDay) return hit;
        const { cardAnswer: _, ...untagged } = hit;
        return untagged;
      });
      return {
        ...found,
        results,
        unreadableMonths,
        // A shard that could not be read, or a directory that could not be listed, means the
        // answer may be short even when it can name no month.
        archiveError: archiveError
          || archiveScan?.cacheError === true
          || archiveDecisions?.cacheError === true,
        timelinePartial,
        timelinePartialConversations: partialConversations,
        timelineContinuable,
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
    timelineContinuable: false,
    countOnlyMonths: [],
    decisionBackfillPending: false,
    matchMs,
  };
}

/**
 * Whether a slow conversation's timeline is known not to be its whole history.
 *
 * The calendar day reader marks a conversation unavailable when the directory says the
 * person spoke in that day but the timeline returned no user message for it. Search has no
 * selected day, so the same evidence is applied to the conversation's whole timeline:
 * nothing returned, a directory latest-user instant outside the timeline's range, the
 * directory's latest-user day missing from the timeline, or an archived/decision instant
 * earlier than the earliest message the search could show.
 *
 * `userMessages` carries every user-side instant the timeline showed, machine envelopes
 * included: the day reader counts those rows as proof it could read the day, so a machine
 * envelope must not be reported as a missing search. `messages` carries what the search
 * could show, which is what the archive evidence is judged against.
 */
function timelineCoverageGap(
  lastUserMessageAt: number | null,
  messages: readonly { at: number }[],
  userInstants: readonly number[],
  evidenceAt: number | undefined,
  timeZone: string,
): boolean {
  const earliestShown = messages.length ? Math.min(...messages.map(message => message.at)) : null;
  if (evidenceAt !== undefined && (earliestShown === null || evidenceAt < earliestShown)) return true;
  // Only the directory's latest user message speaks for a person's utterance. A missing
  // lastUserMessageAt (an agent-only or scheduled conversation) is not a gap by itself;
  // lastActiveAt's updatedAt fallback is deliberately not used here.
  if (lastUserMessageAt === null || lastUserMessageAt <= 0) return false;
  if (userInstants.length === 0) return true;
  const earliest = Math.min(...userInstants);
  const latest = Math.max(...userInstants);
  // The directory's latest user message lies before every user row the timeline returned, or
  // after them: either way the timeline does not contain the message the directory knows.
  if (lastUserMessageAt < earliest) return true;
  if (lastUserMessageAt > latest + 1000) return true;
  // A day the directory names as the last user-message day but the timeline has no user
  // message for is the calendar's "unavailable" case, applied without a selected day.
  const lastDay = dayKey(lastUserMessageAt, timeZone);
  return !userInstants.some(at => dayKey(at, timeZone) === lastDay);
}

/**
 * One formatter per zone. The coverage check asks for a day key per message, and building an
 * `Intl.DateTimeFormat` each time costs far more than formatting with a cached one.
 */
const dayKeyFormatters = new Map<string, Intl.DateTimeFormat>();

function dayKey(at: number, timeZone: string): string {
  try {
    let formatter = dayKeyFormatters.get(timeZone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat("en-CA", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      });
      dayKeyFormatters.set(timeZone, formatter);
    }
    return formatter.format(new Date(at));
  } catch {
    return localDateKey(at);
  }
}

function defaultLog(message: string, error?: unknown): void {
  try {
    console.warn(`[clear-chat] ${message}`, error ?? "");
  } catch {
    // Logging must never take the plugin down.
  }
}
