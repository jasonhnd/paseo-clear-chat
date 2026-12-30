import type { PaseoApi } from "@getpaseo/client";
import type {
  HistoryDayResult, HistoryDaysResult, HistoryDecision, HistoryDecisionBackfill,
} from "../shared/history-rpc";
import type { HistorySource } from "./history-source";
import { isAccessDeniedError } from "../shared/access-denied";
import { startOfNextLocalDay, localDateKey } from "../shared/local-day";
import { DayKey, parseDayKey, type ConversationMonthCount, type MonthKey } from "./my-messages-calendar";
import { currentTimers, nowMs } from "./my-messages-clock";
import {
  listAllConversations,
  readConversation,
  readWithRetries,
  type Conversation,
  type MyMessagesScreenRow,
} from "./my-messages-screen-feed";

/**
 * Data for the calendar page.
 *
 * The two history RPCs are the fast path: `days` paints the whole grid and `day` fills the
 * selected list. A host that cannot answer them, or conversations the fast read deliberately
 * skipped, fall back to the same timeline reader the today-only page uses. The fallback is
 * merged by the message's own identity, and only the rows that were not already counted are
 * added to that day's cell.
 *
 * What a day adds is a whole value, not a running total: the host's count for that day plus
 * the last read of that day that reached a complete and certain answer. A read that failed,
 * stopped early or could not be matched replaces that value with nothing and marks the day
 * as possibly incomplete; a read taken against an older count for the day is never reused.
 *
 * A host that cannot answer `days` at all reports `mode: "fallback"`: the page then keeps its
 * previous today-only shape instead of drawing a calendar with no data.
 */

export type CalendarDaysStatus = "reading" | "ready" | "error" | "unsupported" | "denied";
export type CalendarDetailStatus = "reading" | "ready" | "error" | "denied";

export interface CalendarDetailSnapshot {
  day: DayKey;
  status: CalendarDetailStatus;
  rows: readonly MyMessagesScreenRow[];
  /**
   * The questions the person answered that day, newest first. Empty when the host did not
   * send the field; `decisionsKnown` tells the two apart.
   */
  decisions: readonly HistoryDecision[];
  /** The day's answer carried a `decisions` list at all. */
  decisionsKnown: boolean;
  /**
   * The day's records the person marked "not a decision". They are out of `decisions` and out
   * of every count; the list names them so one can be restored. Empty when the host did not
   * send the field; `excludedKnown` tells the two apart.
   */
  excludedDecisions: readonly HistoryDecision[];
  /** The day's answer carried an `excludedDecisions` list at all. */
  excludedKnown: boolean;
  /**
   * Messages the day's count already includes that this answer cannot list, because the
   * archive kept only their count. They are a multiset: a timeline row that matches one of
   * them by conversation and instant may be that message rather than a new one, and only as
   * many rows as there are records may be matched.
   */
  countedRows: readonly { agentId: string; at: number }[];
  /**
   * The host sent the count-only identity list at all, and the archive it read was complete.
   * A host that omits the field may still count messages without text, so a missing list is
   * not proof that the day holds none; the day then stays on the server's count.
   */
  countedKnown: boolean;
  conversations: number;
  progress: { done: number; total: number } | null;
  partial: readonly string[];
  failed: readonly string[];
  unavailable: readonly string[];
  /** True when at least one row came from the timeline fallback. */
  fromTimeline: boolean;
  /** The selected day's history RPC answered; its rows are already in `days`. */
  fromRpc: boolean;
  /**
   * The day counted messages this answer could not pair with the rows it read. The cell and
   * the summary keep the server's count without adding or subtracting; the list shows what
   * the timeline returned; nothing claims the two add up, and the day is not cached.
   */
  unreconciled: boolean;
  /**
   * Conversations whose own instant holds both a count-only record and a row read from the
   * timeline, so the row may be that record or a different message. The day keeps the
   * host's count. Empty when the day cannot attribute its uncertainty at all; a filtered
   * list then shows only that its read may be incomplete.
   */
  unreconciledIds: readonly string[];
  /**
   * Count-only records whose text is certainly not on screen. A row the day RPC returned
   * already has text and was counted with it, so it never takes one of these away. A
   * timeline row at the same conversation and instant may be the record, so only the
   * records beyond that row's count are named.
   */
  countedOnly: readonly { agentId: string; at: number }[];
  /** How many of `rows` the RPC supplied, before the fallback merged in. */
  rpcRows: number;
  /** The conversation directory could not be read, so titles and slow rows are missing. */
  directoryFailed: boolean;
  /** The directory was short of its last page, so the day may miss conversations. */
  directoryPartial: boolean;
  /** The day's archive shards could not all be read, or one of them was defective. */
  archiveError: boolean;
}

export interface CalendarNotices {
  directoryPartial: boolean;
  cacheError: boolean;
  skippedDatabases: readonly string[];
  /** UTC months whose archive file stopped keeping text. */
  cacheFull: readonly string[];
}

/** Rows one open day's fallback read added, per conversation. */
export type CalendarConversationExtra = Readonly<Record<string, {
  count: number;
  lastAt: number;
  title: string | null;
}>>;

export interface MyMessagesCalendarSnapshot {
  mode: "calendar" | "fallback" | "denied";
  daysStatus: CalendarDaysStatus;
  /** Local day key -> messages the fast path counted. */
  days: Readonly<Record<DayKey, number>>;
  /** Local day key -> questions the person answered that day. */
  decisionDays: Readonly<Record<DayKey, number>>;
  /** The days answer carried a per-day decision count at all. */
  decisionsKnown: boolean;
  /** How far the slow sweep still has to go; null when the host did not say. */
  decisionBackfill: HistoryDecisionBackfill | null;
  /** Some conversations or one decision shard could not be read; the picture may be short. */
  decisionPartial: boolean;
  /**
   * Extra rows the timeline fallback found, per day. Derived, never accumulated: a day's
   * entry is the whole of its last complete and certain read against the count above.
   */
  extraDays: Readonly<Record<DayKey, number>>;
  /**
   * The same extra rows split by conversation, per day; derived from the same record as
   * `extraDays`, so the ranking adds exactly what the cell and the summary do.
   */
  extraConversations: Readonly<Record<DayKey, CalendarConversationExtra>>;
  /**
   * Per local month, the conversations that wrote anything that month and how much. Built
   * from the same merged records as `days`, so the ranking agrees with the grid; empty when
   * the host answered without the field.
   */
  conversationMonths: Readonly<Record<MonthKey, readonly ConversationMonthCount[]>>;
  /** The host's answer carried `conversationMonths` at all, even if the month is empty. */
  conversationMonthsKnown: boolean;
  /**
   * Days whose count or list may be incomplete: a failed read, a short directory, a
   * defective shard, a read that stopped early, an unmatched count or an ambiguous instant.
   * The month panel marks a month when any of its days is here, and only that month; the
   * mark is read off this set, so it survives a day change and a month change.
   */
  uncertainDays: Readonly<Record<DayKey, true>>;
  firstDay: DayKey | null;
  lastDay: DayKey | null;
  selectedDay: DayKey;
  detail: CalendarDetailSnapshot;
  notices: CalendarNotices;
  slowConversationIds: readonly string[];
  timeZone: string;
}

const TIMELINE_BUDGET = 40;
const DETAIL_CACHE_LIMIT = 120;
const READ_RETRY_DELAY_MS = 250;

type Agents = PaseoApi["agents"];

/**
 * One day's read. `baseline` is the host's own count for the day when the read settled, and
 * the record is only ever used against that same count: a new count for the day is a new
 * version of the day, and the old read cannot say what the extra rows are under it.
 *
 * `reusable` is true only for a read that was complete and certain. A short read still sets
 * the day's value, because the rows it did read are what the reader has seen and none of
 * them can be counted twice, but it is never replayed: opening the day asks again.
 *
 * `detail` may be dropped when the detail cache is full. The record keeps its day, baseline
 * and per-conversation extra rows, so the grid, the month summary and the ranking keep its
 * value; without a detail it can no longer be replayed and opening the day reads it again.
 */
interface DayRecord {
  hostId: string;
  generation: number;
  day: DayKey;
  baseline: number;
  detail: CalendarDetailSnapshot | null;
  conversations: CalendarConversationExtra;
  reusable: boolean;
}

/**
 * The cache key the rules ask for: one host, one day, one version of that day's count, one
 * generation of the screen. A new open or a refresh is a new generation: the host only
 * reports counts, so a day whose count stayed the same may still hold messages from another
 * conversation or only changed text. Only a record read in the current generation may be
 * reused or counted.
 */
function recordKey(hostId: string, generation: number, day: DayKey, baseline: number): string {
  return `${hostId}\u0000${generation}\u0000${day}\u0000${baseline}`;
}

/** The host's own count for a day. A day it did not count is a baseline of zero. */
function baselineOf(days: Readonly<Record<DayKey, number>>, day: DayKey): number {
  return days[day] ?? 0;
}

interface CalendarMount {
  hostId: string;
  agents: Agents;
  history: HistorySource;
  initialDay?: DayKey;
  publish(state: MyMessagesCalendarSnapshot): void;
}

interface CalendarSession extends CalendarMount {
  snapshot: MyMessagesCalendarSnapshot;
  /**
   * Which open or refresh this session is serving. Every mount and every refresh takes a new
   * generation; records from an older one are never reused or counted.
   */
  generation: number;
  daysToken: number;
  detailToken: number;
  /** The latest read of each day; only that read may settle the day. */
  dayReads: Map<DayKey, number>;
  directory: Promise<{ conversations: Conversation[]; directoryPartial: boolean }> | null;
  stopped: boolean;
  /** The day RPC answered at least once; a later total failure keeps the calendar. */
  dayRpcSucceeded: boolean;
  /** The first both-methods failure already spent its one automatic retry. */
  errorAutoRetried: boolean;
}

/** What one read of a day settles: its whole value, its mark, and the open list. */
interface DaySettlement {
  /** The read's value, or `null` when the day may not contribute anything. */
  record: { detail: CalendarDetailSnapshot; conversations: CalendarConversationExtra; reusable: boolean } | null;
  /** The day may be incomplete: a failed, short, unmatched or unfinished read. */
  uncertain: boolean;
  /** What the open list shows, when this read is still the selected day's latest. */
  detail?: CalendarDetailSnapshot;
  /** Keep an already stored record for this day when `record` is null. */
  keepRecord?: boolean;
}

function emptyDetail(day: DayKey): CalendarDetailSnapshot {
  return {
    day, status: "reading", rows: [], decisions: [], decisionsKnown: false,
    excludedDecisions: [], excludedKnown: false,
    countedRows: [], countedKnown: false,
    conversations: 0, progress: null,
    partial: [], failed: [], unavailable: [], fromTimeline: false, fromRpc: false,
    unreconciled: false, unreconciledIds: [], countedOnly: [], rpcRows: 0,
    directoryFailed: false, directoryPartial: false, archiveError: false,
  };
}

export function emptyCalendarSnapshot(day: DayKey, timeZone = "UTC"): MyMessagesCalendarSnapshot {
  return {
    mode: "calendar", daysStatus: "reading", days: {}, decisionDays: {}, decisionsKnown: false,
    decisionBackfill: null, decisionPartial: false, extraDays: {}, extraConversations: {},
    conversationMonths: {}, conversationMonthsKnown: false, uncertainDays: {},
    firstDay: null, lastDay: null,
    selectedDay: day, detail: emptyDetail(day), notices: { directoryPartial: false, cacheError: false, skippedDatabases: [], cacheFull: [] },
    slowConversationIds: [], timeZone,
  };
}

function noticesFromDays(result: HistoryDaysResult): CalendarNotices {
  return {
    directoryPartial: result.directoryPartial,
    cacheError: result.cacheError === true,
    skippedDatabases: result.skippedDatabases,
    cacheFull: result.cacheFull ?? [],
  };
}

function mergeNotices(left: CalendarNotices, right: Partial<CalendarNotices>): CalendarNotices {
  return {
    directoryPartial: left.directoryPartial || right.directoryPartial === true,
    cacheError: left.cacheError || right.cacheError === true,
    skippedDatabases: [...new Set([...left.skippedDatabases, ...(right.skippedDatabases ?? [])])],
    cacheFull: [...new Set([...left.cacheFull, ...(right.cacheFull ?? [])])],
  };
}

/** One message's identity as the reader can rebuild it: conversation, instant and text. */
function rowKey(row: MyMessagesScreenRow): string {
  return `${row.agentId}\u0000${row.at}\u0000${row.text}`;
}

/** A count-only archive record's identity: it kept no text, only the conversation and instant. */
function countedKey(row: { agentId: string; at: number }): string {
  return `${row.agentId}\u0000${row.at}`;
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

/** Spends one occurrence of `key`, if any is left. */
function take(map: Map<string, number>, key: string): boolean {
  const left = map.get(key) ?? 0;
  if (left === 0) return false;
  if (left === 1) map.delete(key);
  else map.set(key, left - 1);
  return true;
}

/** Marks or clears one day in the month panel's uncertain set. */
function uncertainState(
  days: Readonly<Record<DayKey, true>>, day: DayKey, uncertain: boolean,
): Readonly<Record<DayKey, true>> {
  if (uncertain) return days[day] ? days : { ...days, [day]: true };
  if (!days[day]) return days;
  const next = { ...days };
  delete next[day];
  return next;
}

function addExtra(
  extras: Record<string, { count: number; lastAt: number; title: string | null }>,
  row: MyMessagesScreenRow,
): void {
  const entry = extras[row.agentId];
  if (entry) {
    entry.count += 1;
    if (row.at > entry.lastAt) entry.lastAt = row.at;
  } else {
    extras[row.agentId] = { count: 1, lastAt: row.at, title: row.title };
  }
}

function compareRows(left: MyMessagesScreenRow, right: MyMessagesScreenRow): number {
  if (left.at !== right.at) return right.at - left.at;
  if (left.agentId !== right.agentId) return left.agentId < right.agentId ? -1 : 1;
  return left.text < right.text ? -1 : left.text > right.text ? 1 : 0;
}

/**
 * Merge RPC and timeline rows by message identity, counting occurrences.
 *
 * The same message seen by both paths appears once; two identical messages in the same
 * millisecond are two rows, so this matches occurrences instead of keeping a set of keys.
 */
export function mergeCalendarRows(
  rpcRows: readonly MyMessagesScreenRow[],
  timelineRows: readonly MyMessagesScreenRow[],
): MyMessagesScreenRow[] {
  const remaining = new Map<string, number>();
  for (const row of rpcRows) bump(remaining, rowKey(row));
  const merged = [...rpcRows];
  for (const row of timelineRows) {
    if (take(remaining, rowKey(row))) continue;
    merged.push(row);
  }
  return merged.sort(compareRows);
}

function countConversations(rows: readonly MyMessagesScreenRow[]): number {
  return new Set(rows.map(row => row.agentId)).size;
}

/** The number a cell and a summary show: raw fast count plus this day's fallback delta. */
export function displayedDayCount(
  days: Readonly<Record<DayKey, number>>,
  extraDays: Readonly<Record<DayKey, number>>,
  day: DayKey,
): number {
  return (days[day] ?? 0) + (extraDays[day] ?? 0);
}

export function createMyMessagesCalendarFeed(now: () => number = nowMs) {
  /** One record per day per host per generation, keyed by the count the read was taken against. */
  const dayRecords = new Map<string, DayRecord>();
  let cacheHost: string | null = null;
  let active: CalendarSession | null = null;
  let cancelDelay: (() => void) | null = null;
  let nextGeneration = 0;

  /** Drops every record that belongs to an older generation of the screen. */
  function keepGeneration(generation: number): void {
    for (const [key, record] of dayRecords) {
      if (record.generation !== generation) dayRecords.delete(key);
    }
  }

  function isDaysCurrent(session: CalendarSession, token: number): boolean {
    return active === session && session.daysToken === token && !session.stopped;
  }

  function isDetailCurrent(session: CalendarSession, token: number): boolean {
    return active === session && session.detailToken === token && !session.stopped;
  }

  /**
   * The one place a snapshot is published.
   *
   * The extra rows are read off the records here, every time, from the host's counts and
   * the records taken against them. The cells, the month summary and the ranking all read
   * the same pair, so they cannot disagree, and a day whose record no longer belongs to the
   * count in force adds nothing without anyone having to remember to clear it.
   */
  function commit(session: CalendarSession, patch: Partial<MyMessagesCalendarSnapshot>): void {
    const next = { ...session.snapshot, ...patch };
    const extraDays: Record<DayKey, number> = {};
    const extraConversations: Record<DayKey, CalendarConversationExtra> = {};
    for (const record of dayRecords.values()) {
      if (record.hostId !== session.hostId) continue;
      if (record.generation !== session.generation) continue;
      if (record.baseline !== baselineOf(next.days, record.day)) continue;
      let delta = 0;
      for (const entry of Object.values(record.conversations)) delta += entry.count;
      if (delta <= 0) continue;
      extraDays[record.day] = delta;
      extraConversations[record.day] = record.conversations;
    }
    session.snapshot = { ...next, extraDays, extraConversations };
    session.publish(session.snapshot);
  }

  function waitToRetry(): Promise<void> {
    const timers = currentTimers();
    return new Promise(resolve => {
      const finish = () => {
        cancelDelay = null;
        resolve();
      };
      const timer = timers.set(finish, READ_RETRY_DELAY_MS);
      cancelDelay = () => {
        timers.clear(timer);
        finish();
      };
    });
  }

  /**
   * The whole conversation directory, read once per session.
   *
   * The read belongs to the session, not to the day that happened to start it: opening
   * another day while it is paging must not cut it in half and leave the next day's answer
   * looking complete. A listing that stopped at its page limit is not kept either, so
   * opening a day again lists again instead of settling on the same short list.
   */
  function directory(session: CalendarSession) {
    const isLive = () => active === session && !session.stopped;
    if (!session.directory) {
      let pending: Promise<{ conversations: Conversation[]; directoryPartial: boolean }>;
      pending = listAllConversations(session.agents, isLive).then(listing => {
        // A failure or a short listing only clears this session's slot when it still holds
        // this read. A refresh or a retry may have started a newer listing that this one
        // must not take away.
        if (listing.directoryPartial && session.directory === pending) session.directory = null;
        return listing;
      }, error => {
        if (session.directory === pending) session.directory = null;
        throw error;
      });
      session.directory = pending;
    }
    return session.directory;
  }

  /** Forgets every record this host may hold for a day, whatever count it was read against. */
  function forgetDay(session: CalendarSession, day: DayKey): void {
    for (const [key, record] of dayRecords) {
      if (record.hostId === session.hostId && record.day === day) dayRecords.delete(key);
    }
  }

  /** Drops records for another host, for an older generation, or for a count the host no longer reports. */
  function pruneRecords(session: CalendarSession, days: Readonly<Record<DayKey, number>>): void {
    for (const [key, record] of dayRecords) {
      if (record.hostId !== session.hostId || record.generation !== session.generation
        || record.baseline !== baselineOf(days, record.day)) {
        dayRecords.delete(key);
      }
    }
  }

  /**
   * Keeps at most DETAIL_CACHE_LIMIT day records with their full detail. Records past the
   * limit drop their detail and keep their light values, so the grid, the month summary and
   * the ranking still use them; the day is read again when it is opened. The open day and
   * the day that just settled keep their detail.
   */
  function trimDetailCache(session: CalendarSession, settledDay: DayKey): void {
    let kept = 0;
    for (const record of dayRecords.values()) if (record.detail !== null) kept += 1;
    if (kept <= DETAIL_CACHE_LIMIT) return;
    for (const record of dayRecords.values()) {
      if (kept <= DETAIL_CACHE_LIMIT) break;
      if (record.detail === null) continue;
      if (record.day === settledDay || record.day === session.snapshot.selectedDay) continue;
      record.detail = null;
      record.reusable = false;
      kept -= 1;
    }
  }

  /**
   * Replaces one day's value as a whole, and says whether the day may be incomplete.
   *
   * A read that failed, stopped early or could not be matched passes no record, so the day
   * falls back to the host's count; nothing here adds to what an earlier read left behind.
   * The month panel reads its warning off `uncertainDays`, so a day that learns it is
   * incomplete keeps that mark even after the reader opens another day.
   *
   * Only the latest read of a day may settle it: a read that comes back after a retry took
   * the day over must not put its rows back.
   */
  function settleDay(
    session: CalendarSession, day: DayKey, token: number,
    settlement: DaySettlement, patch: Partial<MyMessagesCalendarSnapshot> = {},
    generation: number = session.generation,
  ): void {
    if (active !== session || session.stopped) return;
    if (generation !== session.generation) return;
    if ((session.dayReads.get(day) ?? 0) !== token) return;
    if (!settlement.keepRecord) forgetDay(session, day);
    if (settlement.record !== null) {
      const baseline = baselineOf(session.snapshot.days, day);
      dayRecords.set(recordKey(session.hostId, session.generation, day, baseline), {
        hostId: session.hostId, generation: session.generation, day, baseline,
        detail: settlement.record.detail, conversations: settlement.record.conversations,
        reusable: settlement.record.reusable,
      });
      trimDetailCache(session, day);
    } else if (settlement.keepRecord) {
      // The rows an earlier read of this day proved under the same count stay; opening the
      // day again must read it again so a complete answer can clear the mark.
      const baseline = baselineOf(session.snapshot.days, day);
      for (const [key, record] of dayRecords) {
        if (record.hostId !== session.hostId || record.generation !== session.generation
          || record.day !== day) continue;
        if (record.baseline === baseline) record.reusable = false;
        else dayRecords.delete(key);
      }
    }
    commit(session, {
      ...patch,
      ...(patch.notices ? { notices: mergeNotices(session.snapshot.notices, patch.notices) } : {}),
      uncertainDays: uncertainState(session.snapshot.uncertainDays, day, settlement.uncertain),
      ...(settlement.detail && isDetailCurrent(session, token) ? { detail: settlement.detail } : {}),
    });
  }

  /**
   * Rows in a settled day that the fast path did not count, split by conversation.
   *
   * A merge needs all four: the day RPC answered, its answer named the count-only records,
   * the conversation directory it read was not short, and no instant holds both a record
   * and an unmatched row. Anything less leaves the day on the server's count and says the
   * two could not be matched.
   *
   * `countedOnly` is separate from the merge: the answer named a record with no text, and no
   * row read from the timeline sits at that same instant, so its text is certainly not on
   * screen. A row the answer returned is a different record and never takes one of these
   * away. Where a timeline row does sit at the same instant, only the records beyond that
   * row's count are certain, and the day is marked as ambiguous for that conversation.
   */
  function conversationExtras(
    detail: CalendarDetailSnapshot,
    rpcRows: readonly MyMessagesScreenRow[],
    timelineRows: readonly MyMessagesScreenRow[],
  ): {
    extras: CalendarConversationExtra;
    unreconciled: boolean;
    unreconciledIds: string[];
    countedOnly: { agentId: string; at: number }[];
  } {
    const extras: Record<string, { count: number; lastAt: number; title: string | null }> = {};
    // Without the count-only identity list an earlier host's answer may still count messages
    // it cannot list, so a row the day RPC did not return cannot be proven new.
    if (!detail.fromRpc || !detail.countedKnown) {
      return { extras, unreconciled: true, unreconciledIds: [], countedOnly: [] };
    }
    // A short directory cannot prove which conversations the host's count already includes:
    // the days read may have counted a message from a conversation this answer never listed,
    // so a timeline row it did not return is not necessarily new. The rows, the warning and
    // the reread stay; every number stays on the host's count.
    if (detail.directoryPartial) {
      return { extras, unreconciled: true, unreconciledIds: [], countedOnly: [] };
    }
    // Both lists are multisets. A timeline row is already counted when it matches an RPC row
    // on conversation, instant and text. A count-only record has no text, so it can only be
    // matched by conversation and instant: an instant that holds one record and an unmatched
    // row cannot be split, because the row may be that record or a different message written
    // in the same millisecond. Such a day stays on the server's count rather than guessing.
    const counted = new Map<string, number>();
    for (const row of rpcRows) bump(counted, rowKey(row));
    const countOnly = new Map<string, number>();
    for (const row of detail.countedRows) bump(countOnly, countedKey(row));
    const groups = new Map<string, MyMessagesScreenRow[]>();
    for (const row of timelineRows) {
      if (take(counted, rowKey(row))) continue;
      const key = countedKey(row);
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
    const unreconciledIds: string[] = [];
    for (const [key, rows] of groups) {
      if ((countOnly.get(key) ?? 0) > 0) unreconciledIds.push(rows[0]!.agentId);
    }
    // One timeline row may be one of the records at its instant; anything beyond that count
    // has no row on screen at all, so its text is certainly gone.
    const nameable = new Map<string, number>();
    for (const [key, left] of countOnly) {
      nameable.set(key, Math.max(0, left - (groups.get(key)?.length ?? 0)));
    }
    const countedOnly: { agentId: string; at: number }[] = [];
    for (const record of detail.countedRows) {
      const key = countedKey(record);
      const left = nameable.get(key) ?? 0;
      if (left === 0) continue;
      nameable.set(key, left - 1);
      countedOnly.push(record);
    }
    if (unreconciledIds.length > 0) {
      return { extras, unreconciled: true, unreconciledIds, countedOnly };
    }
    for (const rows of groups.values()) for (const row of rows) addExtra(extras, row);
    return { extras, unreconciled: false, unreconciledIds, countedOnly };
  }

  /**
   * A read may add rows only when its reconciliation is certain: the day answered, named
   * the count-only records, saw the whole directory, read every shard it needed, and left
   * no instant holding both a record and an unmatched row. Anything less leaves the day on
   * the host's count: the rows it did read keep the count they were counted under.
   */
  function mayAdd(detail: CalendarDetailSnapshot, unreconciled: boolean): boolean {
    return detail.fromRpc && detail.countedKnown
      && !detail.directoryFailed && !detail.directoryPartial && !detail.archiveError
      && !unreconciled;
  }

  /**
   * A read is complete when it may add and nothing in it stopped short: every conversation
   * listed, every candidate read to its end, no unreadable history left in the day. Only a
   * complete read is kept for the next open; a short one still sets the day's value, because
   * those rows are what the reader has seen, and the day is marked as possibly incomplete.
   */
  function isComplete(detail: CalendarDetailSnapshot, unreconciled: boolean): boolean {
    return mayAdd(detail, unreconciled)
      && detail.partial.length === 0 && detail.failed.length === 0 && detail.unavailable.length === 0;
  }

  async function loadDetail(session: CalendarSession, day: DayKey, token: number): Promise<CalendarDetailSnapshot | null> {
    const isOpen = () => isDetailCurrent(session, token);
    if (session.snapshot.mode !== "calendar") return null;
    // The generation this read belongs to: a refresh before it settles makes the read stale,
    // and nothing it brings back may touch the new generation.
    const generation = session.generation;
    // This read owns the day from here on; a read that started earlier can no longer settle it.
    session.dayReads.set(day, token);
    // True while this read is still the latest read of its day in this session and generation.
    // Another day may be opened before this read settles: it still settles its own day, but it
    // must never touch the detail or the selection of the day that is open now.
    const ownsDay = () => active === session && !session.stopped
      && session.generation === generation && session.dayReads.get(day) === token;

    // The record is looked up under the host, the day, the generation and the count in force:
    // a day already read cleanly in this generation against today's number is not read again,
    // and a record from an older generation or count of that day is never used.
    const cached = session.snapshot.daysStatus === "ready"
      ? dayRecords.get(recordKey(session.hostId, generation, day, baselineOf(session.snapshot.days, day)))
      : undefined;
    if (cached?.reusable && cached.detail !== null) {
      commit(session, { selectedDay: day, detail: cached.detail });
      return cached.detail;
    }
    commit(session, { selectedDay: day, detail: emptyDetail(day) });

    const parts = parseDayKey(day);
    const fromMs = new Date(parts.year, parts.month - 1, parts.day).getTime();
    const until = startOfNextLocalDay(fromMs);

    let rpcRows: MyMessagesScreenRow[] = [];
    let countedRows: { agentId: string; at: number }[] = [];
    let countedKnown = false;
    let decisions: HistoryDecision[] = [];
    let decisionsKnown = false;
    let excludedDecisions: HistoryDecision[] = [];
    let excludedKnown = false;
    let fromRpc = false;
    let fromTimeline = false;
    let notices = session.snapshot.notices;
    let mode: "slow" | "all" = "all";
    let directoryPartial = false;
    let archiveError = false;
    let dayState;
    try {
      dayState = await session.history.day(day);
    } catch (error) {
      dayState = isAccessDeniedError(error) ? { status: "denied" as const } : { status: "error" as const };
    }
    if (dayState.status === "denied") {
      const deniedDetail: CalendarDetailSnapshot = { ...emptyDetail(day), status: "denied" };
      if (isOpen()) commit(session, { detail: deniedDetail });
      return deniedDetail;
    }
    if (dayState.status === "ready") {
      session.dayRpcSucceeded = true;
      const result: HistoryDayResult = dayState.snapshot;
      // A shard this day needed could not be read: the day keeps its baseline and is marked
      // on its own, never through the all-history notice, so another month is not marked too.
      archiveError = result.cacheError === true;
      directoryPartial = result.directoryPartial;
      notices = mergeNotices(notices, {
        directoryPartial: result.directoryPartial,
        cacheFull: result.cacheFull ?? [],
      });
      fromRpc = true;
      countedRows = [...(result.counted ?? [])];
      decisions = [...(result.decisions ?? [])];
      // An earlier host answers without the field; the day then has no decisions it can name,
      // and the toggle says so instead of calling the day empty.
      decisionsKnown = result.decisions !== undefined;
      excludedDecisions = [...(result.excludedDecisions ?? [])];
      excludedKnown = result.excludedDecisions !== undefined;
      // A failed archive shard leaves the identity list short, so it is not a complete answer
      // about which messages the day counted without text.
      countedKnown = result.counted !== undefined && !archiveError;
      rpcRows = result.rows
        .map(row => ({ agentId: row.agentId, at: row.at, seq: 0, text: row.text, title: null }))
        .sort(compareRows);
    }
    // A read that already knows it is short of its answer says so before it waits on anything
    // else: the reader may open another day before this one finishes, and the month's warning
    // must not go with it.
    const knownShort = !fromRpc || directoryPartial || archiveError || !countedKnown;
    if (knownShort) {
      settleDay(session, day, token, { record: null, uncertain: true }, {}, generation);
    }
    if (!isOpen() && knownShort) {
      // The day's own answer already settled it as possibly incomplete; there is nothing the
      // directory could change, so a read whose day is no longer open stops here.
      return null;
    }
    if (!ownsDay()) return null;
    if (fromRpc) {
      if (isOpen()) {
        commit(session, {
          notices: mergeNotices(session.snapshot.notices, notices),
          detail: {
            ...emptyDetail(day), rows: rpcRows, countedRows, countedKnown, decisions, decisionsKnown,
            excludedDecisions, excludedKnown,
            conversations: countConversations(rpcRows), fromRpc, rpcRows: rpcRows.length,
            directoryPartial, archiveError,
          },
        });
      }
      // A short directory has not seen every conversation, so zero rows here cannot be
      // proven to be a settled empty day: it takes the slow path and stays uncached.
      if (!rpcRows.length && !session.snapshot.slowConversationIds.length
        && countedKnown && !directoryPartial) {
        const ready: CalendarDetailSnapshot = {
          ...emptyDetail(day), status: "ready", fromRpc, countedKnown, rpcRows: 0, decisions, decisionsKnown,
          excludedDecisions, excludedKnown,
          // A day with no rows can still hold count-only records; the filter and the
          // empty answer both need to know which conversation they belong to. No row was
          // read at all, so each of them is certainly without text on screen.
          countedRows, countedOnly: countedRows,
        };
        settleDay(session, day, token, {
          record: { detail: ready, conversations: {}, reusable: true }, uncertain: false, detail: ready,
        }, {}, generation);
        return ready;
      }
      // A short directory may have missed conversations the answer never named, so the
      // fallback reads every conversation active that day, not only the slow ones.
      mode = directoryPartial ? "all" : "slow";
    }

    let listing;
    try {
      listing = await directory(session);
    } catch {
      const failed: CalendarDetailSnapshot = {
        ...emptyDetail(day), status: rpcRows.length ? "ready" : "error", rows: rpcRows,
        countedRows, countedKnown, decisions, decisionsKnown, excludedDecisions, excludedKnown,
        conversations: countConversations(rpcRows), fromTimeline, fromRpc,
        rpcRows: rpcRows.length, directoryFailed: true, directoryPartial, archiveError,
        unreconciled: fromRpc && !countedKnown,
      };
      settleDay(session, day, token, { record: null, uncertain: true, detail: failed }, { notices }, generation);
      return failed;
    }
    if (!ownsDay()) return null;
    directoryPartial = directoryPartial || listing.directoryPartial;
    notices = mergeNotices(notices, { directoryPartial: listing.directoryPartial });
    const titles = new Map(listing.conversations.map(conversation => [conversation.id, conversation.title]));
    rpcRows = rpcRows.map(row => ({ ...row, title: titles.get(row.agentId) ?? row.title }));

    const slowIds = new Set(session.snapshot.slowConversationIds);
    const candidates = listing.conversations.filter(conversation => conversation.lastAt >= fromMs
      && (mode === "all" || slowIds.has(conversation.id)));
    const detail: CalendarDetailSnapshot = {
      ...emptyDetail(day), rows: rpcRows, countedRows, countedKnown, decisions, decisionsKnown,
      excludedDecisions, excludedKnown,
      conversations: countConversations(rpcRows),
      progress: candidates.length ? { done: 0, total: candidates.length } : null,
      fromTimeline, fromRpc, rpcRows: rpcRows.length, directoryPartial, archiveError,
    };
    if (isOpen()) commit(session, { notices: mergeNotices(session.snapshot.notices, notices), detail });

    if (!isOpen()) {
      // The reader moved to another day: this read stops at the directory answer. A short
      // directory leaves the day without a record and marks it; a complete directory with
      // conversations still to read stops without reading them and keeps what the day had.
      if (directoryPartial) {
        settleDay(session, day, token, { record: null, uncertain: true }, { notices }, generation);
        return null;
      }
      if (candidates.length > 0) {
        settleDay(session, day, token,
          { record: null, uncertain: true, keepRecord: true }, { notices }, generation);
        return null;
      }
    }

    const timelineRows: MyMessagesScreenRow[] = [];
    const partial: string[] = [];
    const failed: string[] = [];
    const unavailable: string[] = [];
    for (const [index, conversation] of candidates.entries()) {
      if (!isOpen()) {
        if (ownsDay()) {
          settleDay(session, day, token,
            { record: null, uncertain: true, keepRecord: true }, { notices }, generation);
        }
        return null;
      }
      const read = await readWithRetries(
        () => readConversation(session.agents, conversation, fromMs, until, TIMELINE_BUDGET, isOpen),
        isOpen,
        waitToRetry,
      );
      if (!isOpen()) {
        if (ownsDay()) {
          settleDay(session, day, token,
            { record: null, uncertain: true, keepRecord: true }, { notices }, generation);
        }
        return null;
      }
      if (!read) failed.push(conversation.id);
      else {
        if (read.partial) partial.push(conversation.id);
        if (read.failed) failed.push(conversation.id);
        if (read.unavailable) unavailable.push(conversation.id);
        // Rows already proved by the pages that did read still count for the day; a failed
        // page only marks the day incomplete and keeps it from being cached.
        timelineRows.push(...read.rows.map(row => ({
          ...row, agentId: conversation.id, title: conversation.title,
        })));
      }
      fromTimeline = true;
      const merged = mergeCalendarRows(rpcRows, timelineRows);
      const next: CalendarDetailSnapshot = {
        ...detail,
        rows: merged,
        conversations: countConversations(merged),
        progress: { done: index + 1, total: candidates.length },
        partial, failed, unavailable, fromTimeline,
      };
      commit(session, { notices: mergeNotices(session.snapshot.notices, notices), detail: next });
    }

    const merged = mergeCalendarRows(rpcRows, timelineRows);
    // A certain reconciliation adds the rows it proved to the cell, the summary and the
    // ranking; rows read before a failed later page or a short conversation still count, while
    // the day stays marked and is not kept for reuse. A failed day read, a short directory, an
    // unknown count-only list or an unmatched instant leaves the day on the server's count.
    const settled = detail.fromRpc
      ? conversationExtras(detail, rpcRows, timelineRows)
      : {
          extras: {} as CalendarConversationExtra, unreconciled: true,
          unreconciledIds: [] as string[], countedOnly: [] as { agentId: string; at: number }[],
        };
    const ready: CalendarDetailSnapshot = {
      ...detail,
      status: "ready",
      rows: merged,
      conversations: countConversations(merged),
      progress: null,
      partial, failed, unavailable, fromTimeline,
      unreconciled: settled.unreconciled,
      unreconciledIds: settled.unreconciledIds,
      countedOnly: settled.countedOnly,
    };
    // Only a read whose reconciliation is certain may add rows to the cell, the summary and
    // the ranking; a failed read, a short directory, an unknown count-only list or an
    // unmatched instant leaves the day on the server's count. A read that stopped short of
    // its list still shows what it read, keeps the day marked, and is opened again next time.
    const adds = mayAdd(ready, settled.unreconciled);
    const complete = isComplete(ready, settled.unreconciled);
    settleDay(session, day, token, {
      record: adds ? { detail: ready, conversations: settled.extras, reusable: complete } : null,
      uncertain: !complete,
      detail: ready,
    }, { notices }, generation);
    return ready;
  }

  async function loadDays(session: CalendarSession): Promise<void> {
    const token = ++session.daysToken;
    const isOpen = () => isDaysCurrent(session, token);
    commit(session, { daysStatus: "reading" });
    let state;
    try {
      state = await session.history.days();
    } catch (error) {
      state = isAccessDeniedError(error) ? { status: "denied" as const } : { status: "error" as const };
    }
    if (!isOpen()) return;
    if (state.status === "denied") {
      // The host refused the history RPC: the page explains why instead of drawing an
      // empty calendar or silently falling back to the today-only page.
      dayRecords.clear();
      commit(session, {
        mode: "denied", daysStatus: "denied", days: {}, decisionDays: {}, decisionsKnown: false,
        decisionBackfill: null, decisionPartial: false, conversationMonths: {}, conversationMonthsKnown: false,
        uncertainDays: {}, firstDay: null, lastDay: null, slowConversationIds: [],
        detail: { ...emptyDetail(session.snapshot.selectedDay), status: "denied" },
        notices: { directoryPartial: false, cacheError: false, skippedDatabases: [], cacheFull: [] },
      });
      return;
    }
    if (state.status === "unsupported") {
      // The host has no history RPC at all: keep the previous today-only page.
      dayRecords.clear();
      commit(session, {
        mode: "fallback", daysStatus: "unsupported", conversationMonths: {}, conversationMonthsKnown: false,
        uncertainDays: {}, decisionDays: {}, decisionsKnown: false, decisionBackfill: null, decisionPartial: false,
        detail: emptyDetail(session.snapshot.selectedDay),
      });
      return;
    }
    if (state.status === "error") {
      // A failed read is not an old host. Keep the calendar shape while the day still reads,
      // and give both methods one automatic second try before deciding the host is unusable.
      commit(session, {
        mode: "calendar", daysStatus: "error", days: {},
        conversationMonths: {}, conversationMonthsKnown: false,
        decisionDays: {}, decisionsKnown: false, decisionBackfill: null, decisionPartial: false,
        firstDay: null, lastDay: null,
        slowConversationIds: [],
        notices: { directoryPartial: false, cacheError: false, skippedDatabases: [], cacheFull: [] },
      });
      const detailToken = ++session.detailToken;
      const detail = await loadDetail(session, session.snapshot.selectedDay, detailToken);
      if (!isOpen() || session.stopped || session.detailToken !== detailToken) return;
      if (detail?.fromRpc || session.dayRpcSucceeded) return;
      if (!session.errorAutoRetried) {
        session.errorAutoRetried = true;
        session.directory = null;
        forgetDay(session, session.snapshot.selectedDay);
        await loadDays(session);
        return;
      }
      // Neither method ever answered: the previous today-only page still reads the timeline.
      dayRecords.clear();
      commit(session, {
        mode: "fallback", daysStatus: "error", days: {},
        conversationMonths: {}, conversationMonthsKnown: false, uncertainDays: {},
        decisionDays: {}, decisionsKnown: false, decisionBackfill: null, decisionPartial: false,
        firstDay: null, lastDay: null,
        slowConversationIds: [], detail: emptyDetail(session.snapshot.selectedDay),
        notices: { directoryPartial: false, cacheError: false, skippedDatabases: [], cacheFull: [] },
      });
      return;
    }
    const result = state.snapshot;
    const days: Record<DayKey, number> = {};
    for (const entry of result.days) if (entry.count > 0) days[entry.day] = entry.count;
    const decisionDays: Record<DayKey, number> = {};
    for (const entry of result.decisionDays ?? []) if (entry.count > 0) decisionDays[entry.day] = entry.count;
    const conversationMonths: Record<MonthKey, ConversationMonthCount[]> = {};
    for (const entry of result.conversationMonths ?? []) {
      if (entry.count <= 0) continue;
      (conversationMonths[entry.month] ??= []).push({
        agentId: entry.agentId,
        title: entry.title,
        count: entry.count,
        lastAt: entry.lastAt,
      });
    }
    // A new count for a day is a new version of that day: the record read against the old
    // one can say nothing about it. The selected day is read again rather than replayed.
    pruneRecords(session, days);
    forgetDay(session, session.snapshot.selectedDay);
    commit(session, {
      mode: "calendar", daysStatus: "ready", days, decisionDays, decisionsKnown: result.decisionDays !== undefined,
      decisionBackfill: result.decisionBackfill ?? null,
      decisionPartial: result.decisionPartial === true,
      conversationMonths, conversationMonthsKnown: result.conversationMonths !== undefined,
      firstDay: result.firstDay, lastDay: result.lastDay,
      slowConversationIds: result.slowConversationIds, notices: noticesFromDays(result),
      timeZone: session.history.timeZone,
    });
    await loadDetail(session, session.snapshot.selectedDay, ++session.detailToken);
  }

  return {
    mount(input: CalendarMount) {
      if (cacheHost !== input.hostId) {
        dayRecords.clear();
        cacheHost = input.hostId;
      }
      const selected = input.initialDay ?? localDateKey(now());
      const generation = ++nextGeneration;
      keepGeneration(generation);
      const session: CalendarSession = {
        ...input, generation, daysToken: 0, detailToken: 0, dayReads: new Map(), directory: null, stopped: false,
        dayRpcSucceeded: false, errorAutoRetried: false,
        snapshot: emptyCalendarSnapshot(selected, input.history.timeZone),
      };
      active = session;
      const ready = loadDays(session);
      return {
        ready,
        select(day: DayKey) {
          if (active !== session) return;
          if (session.snapshot.mode !== "calendar") return;
          // Enter and the cell's onPress can both arrive for the same day; one read is enough.
          if (session.snapshot.selectedDay === day) return;
          const token = ++session.detailToken;
          void loadDetail(session, day, token);
        },
        refresh() {
          if (active !== session) return;
          session.directory = null;
          session.detailToken += 1;
          // A refresh is a new generation: old reads in flight can no longer settle a day,
          // and no record from the previous generation may be reused or counted.
          session.generation = ++nextGeneration;
          session.dayReads.clear();
          keepGeneration(session.generation);
          void loadDays(session);
        },
        retry() {
          if (active !== session) return;
          session.directory = null;
          void loadDetail(session, session.snapshot.selectedDay, ++session.detailToken);
        },
        stop() {
          session.stopped = true;
          cancelDelay?.();
          if (active === session) active = null;
        },
      };
    },
    stop() {
      active = null;
      cancelDelay?.();
      dayRecords.clear();
    },
  };
}
