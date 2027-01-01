import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { DecisionRecord } from "../shared/decision-ledger";
import { hasCardSendEvidence } from "../shared/history-card-answer";
import type { HistoryDecision } from "../shared/history-rpc";
import { historyDayRpc, historyDaysRpc } from "../shared/history-rpc";
import { previousDayKey } from "../shared/local-day";
import {
  HistoryArchive,
  archiveHumanRecords,
  rowsOnDay,
  utcMonthOf,
  type ArchiveFileHooks,
  type ArchiveMerge,
} from "./history-archive";
import { backfillStatus } from "./decision-backfill";
import { collectDecisions } from "./decision-scan";
import { decisionOutcomeFor, type DecisionTurns } from "./decision-turns";
import { registerHistorySearch } from "./history-search";
import { registerUnansweredQuestions } from "./unanswered-questions";
import type { UnansweredAgentPlacement } from "./history-conversations";
import { registerDecisionRecall } from "./decision-recall";
import type { DecisionLedger } from "./decision-recall";
import { registerDecisionsForAgent } from "./decisions-for-agent";
import { rememberPaseo } from "./paseo-handle";
import { callerCacheKey } from "./cache-keys";
import { listHistoryConversations } from "./history-conversations";
import { normalizeProjectlessAgents } from "../shared/projectless-report";
import { rememberProjectlessAgents } from "./projectless-report-cache";
import { countDaysAndConversationMonths } from "./history-conversation-months";
import { readHistoryData, zoneDayBounds, zoneDayKey, type HistoryDataSnapshot } from "./history-reader";

/**
 * The history RPCs, registered only when the host accepts them.
 *
 * Registration is additive: a host without `handle`, or with a `handle` that refuses this
 * contract shape, keeps settings and every other feature, and the client wrapper reports the
 * reader as unsupported instead of the plugin failing to load. The same goes for the
 * handler's own work: when `context.paseo.agents.list` fails, the call rejects, which the
 * client wrapper turns into an error state.
 *
 * The two calendar contracts have the same shape, so a host that accepts the first accepts
 * the second. Paseo's plugin context has no way to withdraw a registered contract, so a host
 * that refused the second would leave the first registered. The handlers share a completion
 * flag set only after both calendar registrations succeed; an incomplete registration refuses
 * every call, so the daemon never serves half a surface. The client also asks for both calls
 * or neither (`createHistorySource` reports unsupported unless both exist).
 *
 * `history.search` is registered after those two, and its refusal costs only the search box:
 * the calendar keeps working. It reuses the same archive instance and the same source read,
 * so it queues behind the background archive rather than opening a second writer.
 * `history.unanswered` is registered last: it reads one latest timeline page per candidate
 * and its refusal costs only the top block, not the calendar.
 *
 * The days RPC reads Hermes, aligns the archive with every session that read completed,
 * collects the decisions of the last two days from the conversation timelines, and answers
 * from the archive. The day RPC is read-only: it answers the fast rows for the sessions this
 * read completed plus the archived rows of sessions Hermes no longer has, writes nothing, and
 * names the decisions the archive already holds for that day. If the archive is unavailable,
 * the answer comes from the fast rows alone and carries `cacheError: true`; the RPC itself
 * still succeeds.
 *
 * Decisions are additive on purpose: a decision is keyed by conversation, message and question
 * number, so reading the same exchange again writes nothing and a message never becomes two
 * decisions. A failed decision scan never fails either RPC, and its fields are simply absent
 * from the answer.
 */

export interface HistoryHandlerOptions {
  unansweredAgents?: ReadonlyMap<string, UnansweredAgentPlacement>;
  decisionTurns?: DecisionTurns;
  /** Injected by tests so no test ever opens the real Hermes data directory. */
  root?: string;
  /** Paseo home for the archive; injected by tests, defaulted from PASEO_HOME at merge time. */
  home?: string;
  /** Month size cap for the archive; injected small by tests. */
  maxMonthBytes?: number;
  now?: () => number;
  /** Injected file hooks, for tests that need a shard to vanish between listing and reading. */
  files?: ArchiveFileHooks;
  /**
   * The archive to share. The plugin server owns one so the background run and these handlers
   * serialize on the same queue and the same lock file; tests may inject their own.
   */
  archive?: HistoryArchive;
  /** The shared decision-ledger copy for the "last time" hint; one instance per plugin. */
  ledger?: DecisionLedger;
  log?: (message: string, error?: unknown) => void;
}

/**
 * Shares one whole-database read between simultaneous `history.days` calls.
 *
 * A call records its arrival before its first await. A read that started after that arrival is
 * at least as fresh as a read the call would start itself, so the call reuses its snapshot; a
 * read that started earlier is never reused. A snapshot lives only while a call that arrived
 * before the read is still waiting for one; once nobody is waiting it is dropped, so this is
 * never a cache.
 *
 * Two callers with different permissions cannot see each other's data through it: the key is
 * the exact input of the read (the conversation list with its attribution, the root and the
 * zone). The directory behind the conversation list is already filtered by the host for the
 * caller, and the reader only adds rows for the sessions in that list, so two calls share
 * only when their answers would be identical; a caller who sees fewer conversations has a
 * different key and reads for itself.
 */
export function createHistoryReadShare(): {
  arrive(): number;
  read(token: number, key: string, load: () => HistoryDataSnapshot): HistoryDataSnapshot;
  release(token: number): void;
} {
  let sequence = 0;
  let nextToken = 1;
  const waiting = new Map<number, number>();
  const shared = new Map<string, { startedAt: number; snapshot: HistoryDataSnapshot }>();

  function prune(): void {
    for (const [key, entry] of shared) {
      let awaited = false;
      for (const arrival of waiting.values()) {
        if (arrival < entry.startedAt) {
          awaited = true;
          break;
        }
      }
      if (!awaited) shared.delete(key);
    }
  }

  return {
    arrive() {
      const token = nextToken;
      nextToken += 1;
      waiting.set(token, sequence);
      sequence += 1;
      return token;
    },
    read(token, key, load) {
      const arrival = waiting.get(token);
      const existing = shared.get(key);
      waiting.delete(token);
      if (existing && arrival !== undefined && existing.startedAt > arrival) {
        prune();
        return existing.snapshot;
      }
      const startedAt = sequence;
      sequence += 1;
      const snapshot = load();
      shared.set(key, { startedAt, snapshot });
      prune();
      return snapshot;
    },
    release(token) {
      if (waiting.delete(token)) prune();
    },
  };
}

/** The exact input of a whole-database read: who is in the list, who represents a shared
 * session, the root and the zone. */
function historyReadKey(
  conversations: ReadonlyArray<{ id: string; sessionId: string | null; lastActiveAt: number }>,
  root: string,
  timeZone: string,
): string {
  return JSON.stringify([
    root,
    timeZone,
    conversations.map(conversation => [conversation.id, conversation.sessionId, conversation.lastActiveAt]),
  ]);
}

export function registerHistoryHandlers(
  server: Pick<PluginServerContext, "handle"> | null | undefined,
  options: HistoryHandlerOptions = {},
): boolean {
  if (!server || typeof server.handle !== "function") return false;
  // Set only after both registrations succeed; a handler that runs before then refuses.
  const registration = { complete: false };
  const archive = options.archive ?? new HistoryArchive({
    home: options.home,
    maxMonthBytes: options.maxMonthBytes,
    now: options.now,
    files: options.files,
  });
  const now = options.now ?? Date.now;
  const log = options.log ?? defaultLog;
  const readShare = createHistoryReadShare();
  const hermesRoot = options.root ?? join(homedir(), ".hermes");
  try {
    server.handle(historyDaysRpc, async (input, context) => {
      requireCompleteRegistration(registration);
      const arrival = readShare.arrive();
      try {
      rememberPaseo(context.paseo);
      // Names this call's handle for the caches the directory read keeps per caller (the
      // project-less verification); the read itself still uses context.paseo.
      callerCacheKey(context);
      // A client on Paseo 0.22 reports the project-less agents its app connection sees. The
      // report is only a list of ids: the directory read verifies each with the host's
      // exact-id timeline read, and only the accepted rows are cached for the background pass.
      const rawReport = input?.projectlessAgents;
      const { conversations, directoryPartial, verifiedProjectless, rejectedProjectlessIds } = await listHistoryConversations(context.paseo, {
        projectlessAgents: normalizeProjectlessAgents(rawReport),
      });
      await rememberProjectlessAgents(rawReport, {
        home: options.home, now, verified: verifiedProjectless ?? [], rejectedIds: rejectedProjectlessIds,
      });
      const fast = readShare.read(
        arrival,
        historyReadKey(conversations, hermesRoot, input.timeZone),
        () => readHistoryData({ conversations, root: hermesRoot, timeZone: input.timeZone }),
      );
      // A partial directory has not seen every conversation; the sessions it did not see
      // are not proof that Hermes dropped them, so only the read set is authoritative.
      const authoritative = directoryPartial ? fast.readSessions : fast.presentSessions;
      const merged = await archive.merge(fast.messages, fast.readSessions, authoritative);
      const presentSessions = new Set(authoritative);
      // One pass over the merged records answers both the day cells and the month ranking:
      // each message's local day is converted once and its month comes from that day key.
      // Records the archive kept before compaction summaries were recognized are left out
      // here too, so the counts, the ranking and the day rows share one definition.
      const kept = archiveHumanRecords(merged.messages);
      const counts = countDaysAndConversationMonths(
        kept,
        input.timeZone,
        new Map(conversations.map(conversation => [conversation.id, conversation.title ?? null])),
      );
      // Decisions are read from the conversations that were active since yesterday. A page
      // open is the second place that keeps them current, so an answer sent a moment ago is
      // there without waiting for the background run; the scan never fails this call.
      const nowMs = now();
      const decisions = await keepDecisionsCurrent(
        archive, context.paseo, conversations, input.timeZone, nowMs, log, options.decisionTurns,
      );
      // What the slow sweep still covers, read without sweeping: the day view turns it into a
      // hint so an unswept day does not read as a day without decisions.
      const backfill = await backfillStatus(archive, conversations, nowMs, input.timeZone);
      return {
        days: counts.days,
        firstDay: counts.firstDay,
        lastDay: counts.lastDay,
        conversationMonths: counts.conversationMonths,
        ...(decisions.failed ? {} : { decisionDays: decisions.days }),
        ...(decisions.partial ? { decisionPartial: true as const } : {}),
        decisionBackfill: backfill,
        fastConversations: fast.fastConversations,
        slowConversationIds: fast.slowConversationIds,
        skippedDatabases: fast.skippedDatabases,
        directoryPartial,
        readMs: fast.readMs,
        fromCache: kept.reduce(
          (count, record) => count + (presentSessions.has(record.sessionId) ? 0 : 1), 0,
        ),
        ...archiveFlags(merged),
      };
      } finally {
        readShare.release(arrival);
      }
    });
    server.handle(historyDayRpc, async (input, context) => {
      requireCompleteRegistration(registration);
      rememberPaseo(context.paseo);
      callerCacheKey(context);
      const rawReport = input?.projectlessAgents;
      const { conversations, directoryPartial, verifiedProjectless, rejectedProjectlessIds } = await listHistoryConversations(context.paseo, {
        projectlessAgents: normalizeProjectlessAgents(rawReport),
      });
      await rememberProjectlessAgents(rawReport, {
        home: options.home, now, verified: verifiedProjectless ?? [], rejectedIds: rejectedProjectlessIds,
      });
      const fast = readHistoryData(
        { conversations, root: options.root, timeZone: input.timeZone },
        input.day,
      );
      // The reader's day window reaches into the neighbouring days on purpose; only rows on
      // the requested local day belong in that day's answer.
      const fastDay = fast.messages.filter(row => zoneDayKey(row.at, input.timeZone) === input.day);
      // Only the UTC shards that truly overlap the local day are opened: its own first and last
      // instants give the two months, so a day wholly inside March never opens the April shard.
      // A day that does not exist in the zone (a skipped date, or a shape-valid day that is not
      // a date at all) has no instants, so it opens no shard at all.
      const bounds = zoneDayBounds(input.day, input.timeZone);
      const months = bounds.until > bounds.from
        ? [...new Set([utcMonthOf(bounds.from), utcMonthOf(bounds.until - 1)])]
        : [];
      const store = await archive.read(months);
      // Use the same authoritative set as history.days: a partial directory cannot prove
      // that an unlisted session was dropped, so its archive rows stay visible.
      const presentSessions = new Set(directoryPartial ? fast.readSessions : fast.presentSessions);
      // A shard that failed to read leaves the others' text usable; the answer then carries
      // `cacheError` and the day is treated as possibly incomplete, not emptied.
      const archivedRows: Array<{ agentId: string; at: number; text: string }> = [];
      const counted: Array<{ agentId: string; at: number }> = [];
      for (const record of store.messages) {
        if (presentSessions.has(record.sessionId)) continue;
        if (zoneDayKey(record.at, input.timeZone) !== input.day) continue;
        // A count-only record has no row to show but its message is already in `history.days`.
        // Naming it lets the client see that the count holds it.
        if (typeof record.text === "string" && record.text.length > 0) {
          archivedRows.push({ agentId: record.agentId, at: record.at, text: record.text });
        } else {
          counted.push({ agentId: record.agentId, at: record.at });
        }
      }
      const rows = [
        ...rowsOnDay(fastDay, input.day, input.timeZone),
        ...archivedRows,
      ].sort((left, right) => right.at - left.at
        || (left.agentId < right.agentId ? -1 : left.agentId > right.agentId ? 1 : 0)
        || (left.text < right.text ? -1 : left.text > right.text ? 1 : 0));
      // The day RPC writes nothing; it names the decisions the archive already holds. A
      // decision whose shard could not be read leaves the field out rather than claim a day
      // has no decisions.
      const decisionStore = await archive.readDecisions(months);
      return {
        rows,
        counted,
        ...(decisionStore.cacheError ? {} : {
          decisions: decisionsOnDay(decisionStore.decisions, input.day, input.timeZone, options.decisionTurns),
          // The day's excluded records are named beside the active ones, so the person can see
          // what they took out of the count and put one back. They never count in `history.days`.
          excludedDecisions: decisionsOnDay(decisionStore.excluded, input.day, input.timeZone, options.decisionTurns),
        }),
        directoryPartial,
        fromCache: archivedRows.length,
        ...(store.cacheError ? { cacheError: true as const } : {}),
      };
    });
    registration.complete = true;
  } catch {
    // A host can expose `handle` for its own contract set and reject these methods. The
    // reader then stays unavailable; nothing else in the plugin depends on it.
    registration.complete = false;
    return false;
  }
  // Search is a third, additive method. It registers only after both calendar contracts
  // succeeded, and a host that refuses it keeps the calendar: the screen then hides the
  // search box instead of losing a working page.
  registerHistorySearch(server, {
    root: options.root,
    home: options.home,
    maxMonthBytes: options.maxMonthBytes,
    now: options.now,
    files: options.files,
    archive,
    log,
  });
  // The unanswered-questions block is another additive read: it needs only the conversation
  // directory and one latest timeline page per candidate, and a host that refuses it keeps
  // the calendar and search working.
  registerUnansweredQuestions(server, {
    now: options.now,
    agentPlacements: options.unansweredAgents,
    home: options.home,
    log,
  });
  // The "last time" hint is another additive read over the same decision archive. A host that
  // refuses it keeps every other surface; the card then draws without the line.
  registerDecisionRecall(server, {
    archive,
    ledger: options.ledger,
    now: options.now,
    log,
  });
  registerDecisionsForAgent(server, archive, { now: options.now });
  return true;
}

/**
 * How long a page open may spend reading two days of timelines. A conversation that is slow
 * to load is reported as unread rather than holding the calendar; the next open tries again.
 */
const DECISION_SCAN_BUDGET_MS = 1500;

/** The two days a page open keeps current: today and the day before, in the reader's zone. */
export function recentDecisionWindow(timeZone: string | null | undefined, nowMs: number): { from: number; until: number } {
  const today = zoneDayKey(nowMs, timeZone);
  const yesterday = previousDayKey(today);
  return { from: zoneDayBounds(yesterday, timeZone).from, until: zoneDayBounds(today, timeZone).until };
}

/** Scans the recent window, stores what it found, and counts the archive's decision days. */
async function keepDecisionsCurrent(
  archive: HistoryArchive,
  paseo: Parameters<typeof collectDecisions>[0],
  conversations: Parameters<typeof collectDecisions>[1]["conversations"],
  timeZone: string,
  nowMs: number,
  log: (message: string, error?: unknown) => void,
  decisionTurns?: DecisionTurns,
): Promise<{ days: Array<{ day: string; count: number }>; failed: boolean; partial: boolean }> {
  try {
    const window = recentDecisionWindow(timeZone, nowMs);
    // A page open must not wait on every conversation's timeline: the scan gets a short
    // budget and reports what it did not read instead of pretending the day is settled.
    const scan = await collectDecisions(paseo, {
      from: window.from,
      until: window.until,
      conversations,
      decisionTurns,
      // A wall-clock budget: the injected clock decides which day it is, never how long a
      // page open may wait.
      deadline: Date.now() + DECISION_SCAN_BUDGET_MS,
      log,
    });
    const mergedIn = scan.decisions.length > 0
      ? await archive.mergeDecisions(scan.decisions)
      : { cacheError: false };
    const store = await archive.readDecisions();
    const unread = scan.directoryError || scan.skipped + scan.partial + scan.deferred > 0
      || mergedIn.cacheError;
    // Nothing readable at all: the answer cannot say a day holds no decisions.
    if (store.cacheError && store.decisions.length === 0) return { days: [], failed: true, partial: true };
    const counts = new Map<string, number>();
    for (const record of store.decisions) {
      const day = zoneDayKey(record.at, timeZone);
      counts.set(day, (counts.get(day) ?? 0) + 1);
    }
    return {
      days: [...counts.entries()]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([day, count]) => ({ day, count })),
      failed: false,
      // One unreadable shard costs its own months, not every mark; the picture is still partial.
      partial: unread || store.cacheError,
    };
  } catch (error) {
    log("could not keep the decision ledger current", error);
    return { days: [], failed: true, partial: true };
  }
}

/**
 * One day's decisions, newest first. The ledger's key travels with each row: a `Change answer`
 * points at the record it replaced through it, and the week view hides that record exactly.
 */
function decisionsOnDay(
  records: readonly DecisionRecord[],
  day: string,
  timeZone: string,
  decisionTurns?: DecisionTurns,
): HistoryDecision[] {
  return records
    .filter(record => zoneDayKey(record.at, timeZone) === day)
    .sort((left, right) => right.at - left.at
      || left.question - right.question
      || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0))
    .map(record => {
      const outcome = decisionOutcomeFor(record, decisionTurns);
      return {
        at: record.at,
        agentId: record.agentId,
        ...(record.projectRoot ? { projectRoot: record.projectRoot } : {}),
        ...(record.project ? { project: record.project } : {}),
        title: record.title,
        question: record.question,
        ...(record.ambiguousQuestions === undefined || record.ambiguousQuestions === null
          ? {}
          : { ambiguousQuestions: record.ambiguousQuestions }),
        questionTitle: record.questionTitle,
        letter: record.letter,
        ...(record.letters ? { letters: record.letters } : {}),
        optionText: record.optionText,
        note: record.note,
        source: record.source,
        ...(record.projectless ? { projectless: true as const } : {}),
        // A host message id is the stable identity the first version requires before it offers
        // "not a decision"; a record keyed only by its instant stays view-only.
        ...(typeof record.messageId === "string" && record.messageId.trim().length > 0
          ? { identified: true as const }
          : {}),
        ...(hasCardSendEvidence(record) ? { cardSent: true as const } : {}),
        ...(outcome ? { outcome } : {}),
        unmatched: record.unmatched,
        text: record.text,
        key: record.key,
        ...(record.supersedes ? { supersedes: record.supersedes } : {}),
        ...(record.changedFrom ? { changedFrom: record.changedFrom } : {}),
        ...(record.supersededBy ? { supersededBy: record.supersededBy } : {}),
      };
    });
}

function defaultLog(message: string, error?: unknown): void {
  try {
    console.warn(`[clear-chat] ${message}`, error ?? "");
  } catch {
    // Logging must never take the plugin down.
  }
}

function archiveFlags(merged: ArchiveMerge): { cacheError?: boolean; cacheFull?: string[] } {
  return {
    ...(merged.cacheError ? { cacheError: true as const } : {}),
    ...(merged.cacheFull.length > 0 ? { cacheFull: merged.cacheFull } : {}),
  };
}

function requireCompleteRegistration(registration: { complete: boolean }): void {
  if (!registration.complete) throw new Error("Clear Chat history reader is unavailable");
}
