import type { PaseoApi } from "@getpaseo/client";
import { classifyUserMessage, isEmptyMessageText } from "../shared/user-message-kind";
import { countTimelinePageRows, newTimelineRowBudget, timelineBudgetLeft, type TimelineRowBudget } from "../shared/timeline-page-rows";
import type { HistoryConversation } from "./history-reader";

/**
 * Timeline search cache rules:
 *
 * 1. A cache entry records the user messages read so far, a fingerprint of the latest page
 *    (the last turn's host id/sequence, its timestamp, the page's entry count and the host
 *    timeline epoch when one is supplied), and the cursor for reading further back.
 * 2. Every search reads each cached conversation's latest page once and compares the
 *    fingerprint. Equal means reuse; a pure append means read only the new turns; a changed
 *    epoch or anything else (rewind, retraction, rewrite) drops that conversation's cache
 *    and reads it again. `lastActiveAt` alone is not the invalidation key.
 * 3. A conversation cut short by the page budget or deadline keeps its older cursor. Later
 *    searches continue reading backwards within that search's budget until the conversation
 *    is complete, and its name leaves the partial notice. A cursor the host rejects as
 *    stale is discarded with the entry and the conversation is read again from its latest
 *    page; a stale answer is never cached as a permanent partial state.
 * 4. Memory is bounded twice: the total cached message count (20,000) and the conversation
 *    count (64), both evicted least-recently-used first. The partial notice names at most
 *    five conversations on screen and counts the rest.
 *
 * The day page reads the same conversations through their timelines; search must see the
 * messages it shows. The fingerprint check is what keeps a cached row from outliving a
 * rewind it was removed by.
 */

export interface TimelineSearchMessage {
  agentId: string;
  at: number;
  text: string;
  /** The host's message id when the timeline carries one. */
  id: string | null;
  /** The host's sequence number, the fallback identity within one instant. */
  seq: number;
}

export interface TimelinePartialConversation {
  agentId: string;
  title: string | null;
}

/**
 * A `user_message` instant the timeline showed, whatever its kind. It is coverage evidence
 * only and never becomes a hit: the day reader treats any user row as proof the host could
 * read that moment before it decides the kind, so the coverage check needs the same rows.
 */
export interface TimelineUserMessageInstant {
  agentId: string;
  at: number;
}

export interface TimelineSearchOptions {
  /** Timeline pages one conversation may take in this search. */
  maxPages?: number;
  /** Milliseconds this search may spend on timeline reads. */
  budgetMs?: number;
  now?: () => number;
  /** Tests turn the cache off when they need to observe every read. */
  cache?: boolean;
  /** Conversation-count limit; injected by tests. */
  cacheLimit?: number;
  /** Total-message limit across the cache; injected by tests. */
  messageLimit?: number;
}

export interface TimelineSearchResult {
  messages: TimelineSearchMessage[];
  /** Every user-side instant the timeline showed, machine envelopes included. */
  userMessages: TimelineUserMessageInstant[];
  /** At least one conversation was not read to its beginning or could not be verified. */
  partial: boolean;
  /** The conversations whose older messages may be missing. */
  partialConversations: TimelinePartialConversation[];
  /**
   * At least one unfinished conversation can be read further back by asking again: it
   * still holds a cursor the host has not rejected and its walk stopped only at this
   * search's page, row or time budget. A failed page read, a rejected cursor, an older page
   * the host gave no cursor for, and a cursor that stopped moving all mean another search
   * reaches nothing new, so none of them sets this flag.
   */
  continuable: boolean;
  /** The host has no timeline API; the day page cannot show those rows either. */
  unsupported: boolean;
}

export const SEARCH_TIMELINE_PAGES = 12;
export const SEARCH_TIMELINE_BUDGET_MS = 1500;
export const SEARCH_TIMELINE_CACHE_LIMIT = 64;
export const SEARCH_TIMELINE_MESSAGE_LIMIT = 20_000;
/** Pages the append path may walk back before it falls back to a full re-read. */
const APPEND_PAGES = 3;

type Agents = PaseoApi["agents"];
type Timeline = ReturnType<Agents["ref"]>["timeline"];
type Cursor = NonNullable<Awaited<ReturnType<Timeline["refetch"]>>["startCursor"]>;
type Page = Awaited<ReturnType<Timeline["refetch"]>>;
type PageEntry = Page["entries"][number];

interface Fingerprint {
  /** Host id when present, otherwise null and `seq` is the identity. */
  id: string | null;
  seq: number;
  at: number;
  /** Entry count of the page the fingerprint came from. */
  count: number;
  /** Host timeline epoch when the host provides one; a change invalidates the entry. */
  epoch: string | null;
}

interface CacheEntry {
  fingerprint: Fingerprint;
  messages: TimelineSearchMessage[];
  /** User-side instants, machine envelopes included; kept so a cached read answers coverage. */
  userInstants: number[];
  olderCursor: Cursor | null;
  complete: boolean;
  used: number;
}

interface Loaded {
  messages: TimelineSearchMessage[];
  userInstants: number[];
  partial: boolean;
  /** The live timeline answered at least its tail page. */
  authoritative: boolean;
  /** This conversation alone has more to read on a later search; see TimelineSearchResult. */
  continuable: boolean;
}

interface ConversationLoad {
  loaded: Loaded;
  /** Continues reading older pages with the rest of the search budget, when one is allowed. */
  extend: (() => Promise<Loaded>) | null;
}

interface PageRead {
  page: Page | null;
  /** The host rejected the cursor because its timeline epoch changed. */
  staleCursor: boolean;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<ConversationLoad>>();
let useTick = 0;
let cachedMessages = 0;

function recount(): void {
  cachedMessages = 0;
  for (const entry of cache.values()) cachedMessages += entry.messages.length;
}

/** Test hook: drop every cached conversation and in-flight read. */
export function clearTimelineSearchCache(): void {
  cache.clear();
  inflight.clear();
  useTick = 0;
  cachedMessages = 0;
}

/** Test hook: what the bounded cache currently holds. */
export function timelineSearchCacheStats(): { conversations: number; messages: number } {
  return { conversations: cache.size, messages: cachedMessages };
}

function cacheGet(agentId: string): CacheEntry | undefined {
  const entry = cache.get(agentId);
  if (entry) entry.used = ++useTick;
  return entry;
}

/**
 * Whether the host handed back the same place to page from. A cursor is the host's
 * `{ epoch, seq }` pair; a page that returns the cursor it was asked with while still
 * claiming older rows would be read again forever, so such a walk ends rather than spend
 * the rest of the page budget on the same page.
 */
function sameCursor(left: Cursor | null | undefined, right: Cursor | null | undefined): boolean {
  if (!left || !right) return false;
  return left.epoch === right.epoch && left.seq === right.seq;
}

function evict(limitConversations: number, limitMessages: number): void {
  while (cache.size > limitConversations) {
    let oldestId: string | null = null;
    let oldestUse = Number.POSITIVE_INFINITY;
    for (const [id, entry] of cache) {
      if (entry.used < oldestUse) {
        oldestUse = entry.used;
        oldestId = id;
      }
    }
    if (oldestId === null) break;
    cache.delete(oldestId);
  }
  recount();
  while (cachedMessages > limitMessages && cache.size > 1) {
    let oldestId: string | null = null;
    let oldestUse = Number.POSITIVE_INFINITY;
    for (const [id, entry] of cache) {
      if (entry.used < oldestUse) {
        oldestUse = entry.used;
        oldestId = id;
      }
    }
    if (oldestId === null) break;
    cache.delete(oldestId);
    recount();
  }
  // One conversation alone can exceed the message budget; keep its newest messages.
  if (cachedMessages > limitMessages && cache.size === 1) {
    const entry = [...cache.values()][0]!;
    entry.messages = entry.messages.slice(-limitMessages);
    recount();
  }
}

function cachePut(
  agentId: string,
  entry: Omit<CacheEntry, "used">,
  limitConversations: number,
  limitMessages: number,
): void {
  cache.set(agentId, { ...entry, used: ++useTick });
  evict(limitConversations, limitMessages);
}

async function readPage(timeline: Timeline, cursor?: Cursor): Promise<PageRead> {
  try {
    const page = await timeline.refetch(cursor
      ? { direction: "before", cursor, projection: "projected" }
      : { direction: "tail", projection: "projected" });
    if (page.staleCursor) return { page: null, staleCursor: true };
    if (page.error || page.gap) return { page: null, staleCursor: false };
    return { page, staleCursor: false };
  } catch {
    return { page: null, staleCursor: false };
  }
}

function itemMessageId(item: PageEntry["item"]): string | null {
  if (item.type !== "user_message" && item.type !== "assistant_message") return null;
  const value = (item as { messageId?: unknown }).messageId;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function entryAt(entry: PageEntry): number {
  const at = Date.parse(entry.timestamp);
  return Number.isFinite(at) ? at : 0;
}

function pageFingerprint(page: Page): Fingerprint {
  const epoch = typeof page.epoch === "string" && page.epoch.length > 0 ? page.epoch : null;
  const last = page.entries[page.entries.length - 1];
  if (!last) return { id: null, seq: 0, at: 0, count: 0, epoch };
  return {
    id: itemMessageId(last.item),
    seq: Number.isFinite(last.seqStart) ? last.seqStart : 0,
    at: entryAt(last),
    count: page.entries.length,
    epoch,
  };
}

function sameFingerprint(left: Fingerprint, right: Fingerprint): boolean {
  return left.id === right.id
    && left.seq === right.seq
    && left.at === right.at
    && left.count === right.count
    && left.epoch === right.epoch;
}

/** A host that provides epochs must be read whole when the epoch changes. */
function epochChanged(left: Fingerprint, right: Fingerprint): boolean {
  return left.epoch !== null && right.epoch !== null && left.epoch !== right.epoch;
}

function pageMessages(agentId: string, page: Pick<Page, "entries">): TimelineSearchMessage[] {
  const messages: TimelineSearchMessage[] = [];
  for (const entry of page.entries) {
    if (entry.item.type !== "user_message") continue;
    if (typeof entry.item.text !== "string") continue;
    const classified = classifyUserMessage(entry.item.text);
    if (classified.kind !== "human" || isEmptyMessageText(classified.text)) continue;
    const id = itemMessageId(entry.item);
    messages.push({
      agentId,
      at: entryAt(entry),
      text: classified.text,
      id,
      seq: Number.isFinite(entry.seqStart) ? entry.seqStart : 0,
    });
  }
  return messages;
}

/**
 * Every `user_message` instant on a page, machine envelopes included. The day reader counts
 * any user row as proof the host could read that moment, before it decides the kind, so the
 * coverage check is given the same rows. These instants never become search hits.
 */
function pageUserInstants(page: Pick<Page, "entries">): number[] {
  const instants: number[] = [];
  for (const entry of page.entries) {
    if (entry.item.type === "user_message") instants.push(entryAt(entry));
  }
  return instants;
}

function mergeInstants(left: readonly number[], right: readonly number[]): number[] {
  return [...new Set([...left, ...right])].sort((a, b) => a - b);
}

function messageKey(message: TimelineSearchMessage): string {
  return message.id !== null
    ? `id\u0000${message.id}`
    : `seq\u0000${message.at}\u0000${message.seq}\u0000${message.text}`;
}

function mergeMessages(
  older: readonly TimelineSearchMessage[],
  newer: readonly TimelineSearchMessage[],
): TimelineSearchMessage[] {
  const byKey = new Map<string, TimelineSearchMessage>();
  for (const message of [...older, ...newer]) byKey.set(messageKey(message), message);
  return [...byKey.values()].sort((left, right) => left.at - right.at
    || left.seq - right.seq
    || (left.text < right.text ? -1 : left.text > right.text ? 1 : 0));
}

/** Index of the page entry a cached fingerprint describes, or -1. */
function fingerprintIndex(entries: readonly PageEntry[], fingerprint: Fingerprint): number {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entryAt(entry) !== fingerprint.at) continue;
    const id = itemMessageId(entry.item);
    const seq = Number.isFinite(entry.seqStart) ? entry.seqStart : 0;
    if (fingerprint.id !== null ? id === fingerprint.id : (id === null && seq === fingerprint.seq)) {
      return index;
    }
  }
  return -1;
}

function newerThan(message: TimelineSearchMessage, fingerprint: Fingerprint): boolean {
  if (message.at !== fingerprint.at) return message.at > fingerprint.at;
  return message.seq > fingerprint.seq;
}

async function readFull(
  timeline: Timeline,
  tail: Page,
  agentId: string,
  maxPages: number,
  deadline: number,
  now: () => number,
  rowBudget: TimelineRowBudget,
  pageOnly: boolean,
): Promise<{
  messages: TimelineSearchMessage[];
  userInstants: number[];
  olderCursor: Cursor | null;
  complete: boolean;
  pages: number;
  staleCursor: boolean;
  error: boolean;
}> {
  let messages = pageMessages(agentId, tail);
  let userInstants = pageUserInstants(tail);
  let cursor = tail.startCursor;
  let complete = !tail.hasOlder;
  let pages = 1;
  let staleCursor = false;
  let error = false;
  let stuck = false;
  const allowed = (): boolean => (pageOnly
    ? pages < maxPages
    : timelineBudgetLeft(rowBudget, maxPages, pages));
  while (!complete && cursor && allowed() && now() < deadline) {
    const requested = cursor;
    const read = await readPage(timeline, cursor);
    if (!read.page) {
      if (read.staleCursor) staleCursor = true;
      else error = true;
      break;
    }
    const page = read.page;
    countTimelinePageRows(rowBudget, page);
    pages += 1;
    messages = mergeMessages(messages, pageMessages(agentId, page));
    userInstants = mergeInstants(userInstants, pageUserInstants(page));
    cursor = page.startCursor;
    complete = !page.hasOlder;
    // A page that keeps promising older rows at the very cursor it was asked with cannot
    // be paged any further; stop here instead of fetching the same page for every
    // remaining slot of the budget.
    if (page.hasOlder && (!cursor || sameCursor(cursor, requested))) {
      stuck = true;
      break;
    }
  }
  return {
    messages,
    userInstants,
    olderCursor: complete || staleCursor || stuck ? null : cursor,
    complete,
    pages,
    staleCursor,
    error,
  };
}

/**
 * Read only turns newer than the cached fingerprint. Returning null means the cached newest
 * turn was not found within the append window (a rewind or a rewrite), so the caller drops
 * the entry and reads the conversation whole.
 */
async function readAppend(
  timeline: Timeline,
  tail: Page,
  cached: CacheEntry,
  agentId: string,
  now: () => number,
  deadline: number,
  rowBudget: TimelineRowBudget,
): Promise<{ messages: TimelineSearchMessage[]; userInstants: number[]; fingerprint: Fingerprint } | null> {
  const collected: TimelineSearchMessage[] = [];
  const collectedInstants: number[] = [];
  let page: Page | null = tail;
  let pages = 0;
  while (page && pages < APPEND_PAGES && now() < deadline) {
    collectedInstants.push(...pageUserInstants(page));
    const index = fingerprintIndex(page.entries, cached.fingerprint);
    if (index >= 0) {
      collected.push(...pageMessages(agentId, { entries: page.entries.slice(index + 1) }));
      return {
        messages: mergeMessages(cached.messages, collected),
        userInstants: mergeInstants(cached.userInstants, collectedInstants),
        fingerprint: pageFingerprint(tail),
      };
    }
    for (const message of pageMessages(agentId, page)) {
      if (newerThan(message, cached.fingerprint)) collected.push(message);
    }
    if (!page.hasOlder || !page.startCursor) break;
    const requested = page.startCursor;
    const read = await readPage(timeline, requested);
    if (!read.page) return null;
    countTimelinePageRows(rowBudget, read.page);
    // The host returned the cursor it was given while still promising older rows: walking
    // on would only fetch this page again, so fall back to a whole read.
    if (read.page.hasOlder && sameCursor(read.page.startCursor, requested)) return null;
    page = read.page;
    pages += 1;
  }
  return null;
}

async function extendOlder(
  timeline: Timeline,
  agentId: string,
  entry: Pick<CacheEntry, "messages" | "userInstants" | "olderCursor" | "complete">,
  maxPages: number,
  pagesUsed: number,
  deadline: number,
  now: () => number,
  rowBudget: TimelineRowBudget,
  pageOnly: boolean,
): Promise<{
  messages: TimelineSearchMessage[];
  userInstants: number[];
  olderCursor: Cursor | null;
  complete: boolean;
  staleCursor: boolean;
  error: boolean;
  pages: number;
}> {
  let messages = entry.messages;
  let userInstants = entry.userInstants;
  let cursor = entry.olderCursor;
  let complete = entry.complete;
  let pages = 0;
  let staleCursor = false;
  let error = false;
  let stuck = false;
  const allowed = (): boolean => (pageOnly
    ? pagesUsed + pages < maxPages
    : timelineBudgetLeft(rowBudget, maxPages, pagesUsed + pages));
  while (!complete && cursor && allowed() && now() < deadline) {
    const requested = cursor;
    const read = await readPage(timeline, cursor);
    if (!read.page) {
      if (read.staleCursor) staleCursor = true;
      else error = true;
      break;
    }
    const page = read.page;
    countTimelinePageRows(rowBudget, page);
    pages += 1;
    messages = mergeMessages(messages, pageMessages(agentId, page));
    userInstants = mergeInstants(userInstants, pageUserInstants(page));
    cursor = page.startCursor;
    complete = !page.hasOlder;
    if (page.hasOlder && (!cursor || sameCursor(cursor, requested))) {
      stuck = true;
      break;
    }
  }
  return {
    messages,
    userInstants,
    olderCursor: complete || staleCursor || stuck ? null : cursor,
    complete,
    staleCursor,
    error,
    pages,
  };
}

async function loadConversation(
  agents: Agents,
  conversation: HistoryConversation,
  options: TimelineSearchOptions,
  deadline: number,
): Promise<ConversationLoad> {
  const now = options.now ?? Date.now;
  const maxPages = options.maxPages ?? SEARCH_TIMELINE_PAGES;
  const useCache = options.cache !== false;
  const conversationLimit = options.cacheLimit ?? SEARCH_TIMELINE_CACHE_LIMIT;
  const messageLimit = options.messageLimit ?? SEARCH_TIMELINE_MESSAGE_LIMIT;
  let timeline: Timeline;
  try {
    timeline = agents.ref(conversation.id).timeline;
  } catch {
    return { loaded: { messages: [], userInstants: [], partial: true, authoritative: false, continuable: false }, extend: null };
  }
  const tailRead = await readPage(timeline);
  if (!tailRead.page) {
    // The latest page could not be read: do not return a cache that may have outlived a
    // rewind. The conversation is named as partial instead.
    return { loaded: { messages: [], userInstants: [], partial: true, authoritative: false, continuable: false }, extend: null };
  }
  const tail = tailRead.page;
  const rowBudget = newTimelineRowBudget();
  countTimelinePageRows(rowBudget, tail);
  const cached = useCache ? cacheGet(conversation.id) : undefined;
  let messages: TimelineSearchMessage[];
  let userInstants: number[];
  let olderCursor: Cursor | null;
  let complete: boolean;
  let fingerprint = pageFingerprint(tail);
  let pagesUsed = 1;
  let cacheable = true;
  // A page failure or a rejected cursor ends this conversation's read for the search; only a
  // walk cut short by its own page budget may be continued once every conversation had a turn.
  let stoppedByError = false;

  // A cursor rejected as stale belongs to an earlier timeline epoch. Drop the entry and
  // read the conversation again from its latest page instead of reporting it partial
  // forever. A second stale answer from a fresh tail is a host failure, not a cache state;
  // it is returned as partial without being cached.
  const rereadFromTail = async (pageOnly: boolean): Promise<boolean> => {
    const read = await readPage(timeline);
    if (!read.page) {
      stoppedByError = true;
      return false;
    }
    rowBudget.rows = 0;
    countTimelinePageRows(rowBudget, read.page);
    const full = await readFull(timeline, read.page, conversation.id, maxPages, deadline, now, rowBudget, pageOnly);
    fingerprint = pageFingerprint(read.page);
    messages = full.messages;
    userInstants = full.userInstants;
    olderCursor = full.olderCursor;
    complete = full.complete;
    pagesUsed = full.pages;
    stoppedByError = full.staleCursor || full.error;
    if (full.staleCursor) {
      cacheable = false;
      return false;
    }
    return true;
  };

  if (cached && sameFingerprint(fingerprint, cached.fingerprint)) {
    messages = cached.messages;
    userInstants = cached.userInstants;
    olderCursor = cached.olderCursor;
    complete = cached.complete;
  } else if (cached && !epochChanged(fingerprint, cached.fingerprint)) {
    const appended = await readAppend(timeline, tail, cached, conversation.id, now, deadline, rowBudget);
    if (appended) {
      messages = appended.messages;
      userInstants = appended.userInstants;
      fingerprint = appended.fingerprint;
      olderCursor = cached.olderCursor;
      complete = cached.complete;
      pagesUsed += APPEND_PAGES;
    } else {
      // The cached newest turn is gone (rewind/retraction/rewrite): start over.
      rowBudget.rows = tail.entries.length;
      const full = await readFull(timeline, tail, conversation.id, maxPages, deadline, now, rowBudget, true);
      messages = full.messages;
      userInstants = full.userInstants;
      olderCursor = full.olderCursor;
      complete = full.complete;
      pagesUsed = full.pages;
      stoppedByError = full.staleCursor || full.error;
      if (full.staleCursor) {
        cache.delete(conversation.id);
        if (!(await rereadFromTail(true))) cacheable = false;
      }
    }
  } else {
    // No entry, or the host rebuilt the timeline under a new epoch: read it whole.
    const full = await readFull(timeline, tail, conversation.id, maxPages, deadline, now, rowBudget, true);
    messages = full.messages;
    userInstants = full.userInstants;
    olderCursor = full.olderCursor;
    complete = full.complete;
    pagesUsed = full.pages;
    stoppedByError = full.staleCursor || full.error;
    if (full.staleCursor) {
      cache.delete(conversation.id);
      if (!(await rereadFromTail(true))) cacheable = false;
    }
  }
  if (!complete && olderCursor && pagesUsed < maxPages && now() < deadline) {
    const extended = await extendOlder(
      timeline, conversation.id, { messages, userInstants, olderCursor, complete },
      maxPages, pagesUsed, deadline, now, rowBudget, true,
    );
    messages = extended.messages;
    userInstants = extended.userInstants;
    olderCursor = extended.olderCursor;
    complete = extended.complete;
    pagesUsed += extended.pages;
    stoppedByError = extended.staleCursor || extended.error;
    if (extended.staleCursor) {
      cache.delete(conversation.id);
      if (!(await rereadFromTail(true))) cacheable = false;
    }
  }
  if (useCache && cacheable) {
    cachePut(
      conversation.id,
      { fingerprint, messages, userInstants, olderCursor, complete },
      conversationLimit,
      messageLimit,
    );
  }
  // The conversation can be asked about again only when older rows remain, the host gave a
  // cursor for them, and no page read or rejected cursor ended this walk. Anything else
  // means another search of the same query reaches nothing new for this conversation.
  const continuableNow = (): boolean => !complete && Boolean(olderCursor) && !stoppedByError;
  const loaded: Loaded = { messages, userInstants, partial: !complete, authoritative: true, continuable: continuableNow() };
  if (complete || !olderCursor || stoppedByError || !timelineBudgetLeft(rowBudget, maxPages, pagesUsed)) {
    return { loaded, extend: null };
  }
  let extendPromise: Promise<Loaded> | null = null;
  const extend = (): Promise<Loaded> => {
    if (extendPromise) return extendPromise;
    extendPromise = (async (): Promise<Loaded> => {
      if (complete || !olderCursor) return { messages, userInstants, partial: !complete, authoritative: true, continuable: false };
      const extended = await extendOlder(
        timeline, conversation.id, { messages, userInstants, olderCursor, complete },
        maxPages, pagesUsed, deadline, now, rowBudget, false,
      );
      messages = extended.messages;
      userInstants = extended.userInstants;
      olderCursor = extended.olderCursor;
      complete = extended.complete;
      pagesUsed += extended.pages;
      stoppedByError = extended.staleCursor || extended.error;
      if (extended.staleCursor) {
        cache.delete(conversation.id);
        if (!(await rereadFromTail(false))) cacheable = false;
      }
      if (useCache && cacheable) {
        cachePut(
          conversation.id,
          { fingerprint, messages, userInstants, olderCursor, complete },
          conversationLimit,
          messageLimit,
        );
      }
      return { messages, userInstants, partial: !complete, authoritative: true, continuable: continuableNow() };
    })();
    return extendPromise;
  };
  return { loaded, extend };
}

export async function collectTimelineSearchMessages(
  paseo: PaseoApi | null | undefined,
  conversations: readonly HistoryConversation[],
  options: TimelineSearchOptions = {},
): Promise<TimelineSearchResult> {
  const agents = paseo?.agents;
  if (!agents || typeof agents.ref !== "function") {
    return {
      messages: [], userMessages: [], partial: false, partialConversations: [], continuable: false, unsupported: true,
    };
  }
  const now = options.now ?? Date.now;
  const deadline = now() + (options.budgetMs ?? SEARCH_TIMELINE_BUDGET_MS);
  const ordered = [...conversations].sort((left, right) => right.lastActiveAt - left.lastActiveAt);
  const messages: TimelineSearchMessage[] = [];
  const userMessages: TimelineUserMessageInstant[] = [];
  const partialConversations: TimelinePartialConversation[] = [];
  const partialIds = new Set<string>();
  let partial = false;
  const markPartial = (conversation: HistoryConversation): void => {
    partial = true;
    if (partialIds.has(conversation.id)) return;
    partialIds.add(conversation.id);
    partialConversations.push({ agentId: conversation.id, title: conversation.title ?? null });
  };

  const loads: Array<{ conversation: HistoryConversation; loaded: Loaded; extend: (() => Promise<Loaded>) | null }> = [];
  for (const conversation of ordered) {
    // Two searches started together share one timeline read for the same conversation.
    let pending = inflight.get(conversation.id);
    if (!pending) {
      pending = loadConversation(agents, conversation, options, deadline)
        .finally(() => inflight.delete(conversation.id));
      inflight.set(conversation.id, pending);
    }
    const load = await pending;
    loads.push({ conversation, loaded: load.loaded, extend: load.extend });
  }
  // Second pass: every conversation has now had its turn under the original page budget, so
  // the time still left may extend conversations that budget cut short, within the row and
  // page caps until the shared deadline. A walk stopped by a failure is never extended.
  for (const item of loads) {
    if (!item.extend) continue;
    if (now() >= deadline) break;
    item.loaded = await item.extend();
  }
  for (const item of loads) {
    messages.push(...item.loaded.messages);
    for (const at of item.loaded.userInstants) userMessages.push({ agentId: item.conversation.id, at });
    if (item.loaded.partial) markPartial(item.conversation);
  }
  // One conversation that can be paged further keeps the whole search continuable: asking
  // again reaches its older rows. A conversation cut off by a failure never counts.
  const continuable = loads.some(item => item.loaded.continuable);
  return { messages, userMessages, partial, partialConversations, continuable, unsupported: false };
}
