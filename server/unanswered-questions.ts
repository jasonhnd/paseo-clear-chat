import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { isHostAssistantNotice } from "../shared/envelope";
import { approvalParentPlacement, pendingApprovalFrom, type PendingApprovalRow } from "../shared/pending-approvals";
import { previewQuestionOptions, type QuestionOptionPreview } from "../shared/question-notifications";
import {
  UNANSWERED_ACTIVE_WINDOW_MS,
  UNANSWERED_BUDGET_MS,
  UNANSWERED_CACHE_LIMIT,
  UNANSWERED_READ_CAP_MS,
  UNANSWERED_READ_LANES,
  UNANSWERED_READ_RETRY_MS,
  historyUnansweredRpc,
  sortUnansweredRows,
  unansweredDirectoryCandidate,
  unansweredQuestionIn,
  unansweredTimelineEntry,
  type UnansweredConversation,
  type UnansweredQuestionRow,
  type UnansweredQuestionsResult,
} from "../shared/unanswered-questions";
import { classifyUserMessage } from "../shared/user-message-kind";
import {
  approvalDirectoryAgent,
  historyConversationFromAgent,
  listHistoryConversations,
  type HistoryConversationList,
  type ListedApprovals,
  type UnansweredAgentPlacement,
} from "./history-conversations";
import type { HistoryConversation } from "./history-reader";
import { hasStartupPaseo, rememberPaseo } from "./paseo-handle";
import { cacheKeyOf, callerCacheKey, clearCallerCacheKeys } from "./cache-keys";
import {
  normalizeProjectlessAgents,
  projectlessReportKey,
  type ProjectlessReportAgent,
} from "../shared/projectless-report";
import { rememberProjectlessAgents, dropRejectedProjectlessAgents } from "./projectless-report-cache";
import { readBackwardPages } from "../shared/timeline-pages";

/**
 * The `history.unanswered` method.
 *
 * The rules are the header comment of `shared/unanswered-questions.ts`; this module is the
 * host side of them. It reads the same conversation directory the history reader walks,
 * keeps the conversations whose latest activity is inside the seven-day window, and reads
 * one latest timeline page per candidate. An undecided page (no card and no human reply,
 * older rows exist) may read a few older pages, because since Paseo 0.23.0 a page holds at
 * most 200 rows and 512 KiB; an ordinary poll still costs one page. The waiting row's
 * identity hashes the asking reply's own text (`at === reply.at`), never the page's last
 * text, so a later prose reply leaves the notification identity, reminder clock and snooze
 * identity unchanged.
 *
 * The cache keeps the last answer per conversation keyed by the page fingerprint - the last
 * row's host identity and timestamp, the page's row count, the host timeline epoch and the
 * hash of the page's last assistant text - the same key the timeline search cache uses. An
 * unchanged fingerprint reuses the answer and does not parse the reply again; any other
 * change recomputes it. The cache is bounded and process-wide, like the search cache, and
 * does not outlive the plugin.
 *
 * The directory and whole-answer caches are keyed by the caller, not by the handle the call
 * was handed: on Paseo 0.23.0 every RPC call gets its own `context.paseo` that dies with the
 * handler (see `cache-keys.ts`). Reading still goes through that call's own handle, never
 * the plugin's background one, so a call can only ever see what its caller may see.
 */

type Agents = PaseoApi["agents"];
type Timeline = ReturnType<Agents["ref"]>["timeline"];
type Page = Awaited<ReturnType<Timeline["refetch"]>>;
type PageEntry = Page["entries"][number];

export interface UnansweredQuestionsOptions {
  agentPlacements?: ReadonlyMap<string, UnansweredAgentPlacement>;
  /** Paseo home for the project-less report cache; injected by tests. */
  home?: string;
  /** Injected by tests so the seven-day window and the read budget can be driven. */
  now?: () => number;
  /** Milliseconds the whole answer may spend on directory and agent reads. */
  budgetMs?: number;
  /** Tests turn the fingerprint cache off when they need every page parsed. */
  cache?: boolean;
  log?: (message: string, error?: unknown) => void;
  /** Tests inject the deadline timer; the defaults are the process globals. */
  timers?: DeadlineTimers;
}

interface Fingerprint {
  /** Host id when present, otherwise null and `seq` is the identity. */
  id: string | null;
  seq: number;
  at: number;
  /** Row count of the page the fingerprint came from. */
  count: number;
  /** Host timeline epoch when the host provides one; a change invalidates the entry. */
  epoch: string | null;
  /** Hash of the page's last assistant text; an in-place rewrite invalidates the entry. */
  replyHash: string | null;
  /** Identity of a question row found on an older page; 0/0/null when the tail page held it. */
  questionSeq: number;
  questionAt: number;
  questionHash: string | null;
}

interface CacheEntry {
  fingerprint: Fingerprint;
  reply: ReturnType<typeof unansweredQuestionIn>;
  /** The asking reply's own text, kept so a cache hit can answer without reading older pages. */
  askedText: string | null;
}

/** Older pages an undecided read may walk back; ordinary polls still read one page. */
const UNANSWERED_EXTRA_PAGES = 3;

interface PendingRead {
  conversationId: string;
  /** The answer gave up on this read; a late settle must not write the cache. */
  abandoned: boolean;
  promise: Promise<Loaded>;
}

const cache = new Map<string, CacheEntry>();
/**
 * Reads still in flight, keyed per handle and conversation (see `inflightKey`). A read
 * belongs to the handle that started it: an RPC call's handle is disposed when its handler
 * returns, so a later call must not wait on a read that handle can no longer finish.
 */
const inflight = new Map<string, PendingRead>();
/** Conversations whose last read hit its cap; the next scans read them last (rule 6). */
const readCooldown = new Map<string, number>();
let computed = 0;

let handleIds = new WeakMap<object, number>();
let handleSeq = 0;

/**
 * One key per handle and conversation. On a host whose calls share one handle (before Paseo
 * 0.23.0) this is the conversation id alone, as it always was: the second poll waits on the
 * read the first one gave up on. On a host that scopes a handle to each call, the later call
 * starts a read of its own instead.
 */
function inflightKey(handle: object, conversationId: string): string {
  let id = handleIds.get(handle);
  if (id === undefined) {
    handleSeq += 1;
    id = handleSeq;
    handleIds.set(handle, id);
  }
  return `${id}\u0000${conversationId}`;
}

/**
 * The process-wide read lanes (rule 6). The screen's RPC and the notification scan share
 * them, so two scans that overlap never put more than four timeline reads on the daemon. A
 * scan waits at most until its own deadline, and the wait counts against that deadline.
 */
let lanesInUse = 0;
interface LaneWaiter {
  settled: boolean;
  cancelTimer: () => void;
  resolve: (release: (() => void) | null) => void;
}
let laneWaiters: LaneWaiter[] = [];

function laneRelease(): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    grantLane();
  };
}

/** Hand a free lane to the oldest waiter, or give the slot back to the pool. */
function grantLane(): void {
  while (laneWaiters.length > 0) {
    const waiter = laneWaiters.shift()!;
    if (waiter.settled) continue;
    waiter.settled = true;
    waiter.cancelTimer();
    waiter.resolve(laneRelease());
    return;
  }
  lanesInUse -= 1;
}

function acquireLane(
  deadline: number,
  now: () => number,
  timers: DeadlineTimers,
): Promise<(() => void) | null> {
  const remaining = deadline - now();
  if (remaining <= 0) return Promise.resolve(null);
  if (lanesInUse < UNANSWERED_READ_LANES) {
    lanesInUse += 1;
    return Promise.resolve(laneRelease());
  }
  return new Promise(resolve => {
    let timer: unknown = null;
    const waiter: LaneWaiter = {
      settled: false,
      cancelTimer: () => timers.clearTimeout(timer),
      resolve,
    };
    timer = timers.setTimeout(() => {
      if (waiter.settled) return;
      waiter.settled = true;
      const index = laneWaiters.indexOf(waiter);
      if (index >= 0) laneWaiters.splice(index, 1);
      resolve(null);
    }, remaining);
    laneWaiters.push(waiter);
  });
}

/**
 * The directory answer is reused for a moment across scans: the screen's RPC and the
 * background run often ask within seconds of each other. A turn-end scan, however, must
 * list again: its answer may carry the person's message instant from before the turn that
 * just ended, and that instant becomes part of the reply identity (rule 4 of the notifier),
 * so a reused row would be stamped with a stale instant and the next fresh listing would
 * announce the same reply a second time.
 *
 * Every result names the instant its listing was started (`listedAt`), so the notifier can
 * tell whether a reply it read ended after that snapshot and needs one more listing.
 */
const DIRECTORY_REUSE_MS = 5_000;
let directoryEpoch = 0;
let directoryCache = new WeakMap<object, {
  epoch: number; at: number; list: UnansweredDirectory; projectlessKey: string | null;
}>();
/**
 * Bumped by every invalidation (see `invalidateUnansweredAnswerCache` and its siblings). A
 * scan that started before one must not store the answer it read before it: the counters are
 * process-wide because a hook no longer shares a cache key with the calls it invalidates.
 */
let approvalRevision = 0;

/**
 * The whole screen answer is reused for a moment too. Several windows or surfaces can ask
 * within the same minute; without this each one repeats every timeline read. A caller that
 * just saw a turn end passes `fresh` and always scans. Only a complete listing is kept, so
 * a partial answer is retried on the next request instead of being served for the window.
 *
 * A fresh answer replaces the reused one: before that, a turn-end scan removed an answered
 * question and the next plain poll served the pre-answer copy from this cache, bringing the
 * question back for up to thirty seconds. Each entry also carries the instant its scan
 * started, so an older scan that finishes later never overwrites a newer answer.
 */
export const UNANSWERED_ANSWER_REUSE_MS = 30_000;
let answerCache = new WeakMap<object, {
  at: number; generatedAt: number; result: UnansweredQuestionsResult; projectlessKey: string | null;
}>();

interface Loaded {
  /** The question set at the end of the page, or null when the reply is not waiting. */
  reply: ReturnType<typeof unansweredQuestionIn>;
  /** Hash of the asking reply's own text; identifies the reply with its instant. */
  replyFingerprint: string | null;
  /** The asking reply's own text, for the queue row. */
  replyText?: string;
  /** The page was read and the answer is trustworthy for this poll. */
  checked: boolean;
}

/** The timer the deadline race uses; injected so a test can drive it. */
export interface DeadlineTimers {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface UnansweredScanOptions {
  paseo: PaseoApi | null | undefined;
  now: () => number;
  budgetMs: number;
  cache: boolean;
  agentPlacements?: ReadonlyMap<string, UnansweredAgentPlacement>;
  /** Project-less agents the client reported (or the cached report); hidden on 0.22 otherwise. */
  projectlessAgents?: readonly ProjectlessReportAgent[];
  /**
   * Read at most this many of the most recently active candidates. A background caller
   * bounds its cost this way; the screen leaves it unset.
   */
  limit?: number;
  timers?: DeadlineTimers;
  /**
   * The caller just saw a turn from this agent end. The directory is listed again rather
   * than reused, so its row carries the person's message instant from after that turn; the
   * reused answer could still say the agent is `running`, or not carry it at all.
   */
  requireAgentId?: string;
  /**
   * The caller just saw a turn end but cannot name one agent (several turns coalesced into
   * one scan). Same effect on the listing as `requireAgentId`.
   */
  freshDirectory?: boolean;
  includeApprovals?: boolean;
  knownApprovalIds?: readonly string[];
  /** The queue uses the whole live directory, independently of the recent-list cache. */
  queue?: boolean;
  queueUnchecked?: readonly string[];
  recheckAgentIds?: readonly string[];
}

/** One waiting conversation, with the identity of the reply that asked. */
export interface UnansweredScanRow extends UnansweredQuestionRow {
  /** Short previews for notifications only. */
  firstQuestionOptionPreviews?: readonly QuestionOptionPreview[];
  replyFingerprint: string;
  /** The directory's activity stamp for the conversation; rule 3 of the notifier reads it. */
  activityAt: number;
  /** The directory's latest user message only, never the `updatedAt` fallback (rule 3). */
  lastUserMessageAt: number | null;
  /** A child created after install can ask before its first user message. */
  createdAt?: number;
}

interface UnansweredDirectory extends HistoryConversationList {
  children: ReadonlyMap<string, Pick<UnansweredQuestionRow, "parent" | "conversationWorkspaceId">>;
  verifiedProjectless: ProjectlessReportAgent[];
}

export interface UnansweredScanResult {
  rows: UnansweredScanRow[];
  approvals?: Pick<ListedApprovals, "rows" | "checked">;
  unchecked: UnansweredConversation[];
  /**
   * Conversations whose latest page was read successfully. A conversation here whose row is
   * absent has no waiting reply any more; a notifier may release its old identities.
   */
  checkedConversations: string[];
  /**
   * Every eligible conversation in the scan's scope. On a complete listing an omitted
   * conversation within that scope is no longer a candidate.
   */
  listedConversations: string[];
  directoryPartial: boolean;
  unsupported: boolean;
  readMs: number;
  /**
   * The instant the directory listing behind this answer was started, or null when it could
   * not be listed. A reply whose page instant is later than this instant started after the
   * snapshot; a notifier re-stamps such a reply from a later listing (rule 4).
   */
  listedAt: number | null;
  /** Host-verified project-less agents this scan accepted; the only rows a caller may cache. */
  verifiedProjectless: ProjectlessReportAgent[];
  /** Ids the host refused or that were hidden. Empty when this scan did not verify a report. */
  rejectedProjectlessIds: string[];
}

/**
 * Drop the reused whole answers. A turn ending or a person sending a message makes the cached
 * answer stale at once: the next poll must scan instead of serving the pre-turn copy.
 *
 * The invalidation comes from a lifecycle hook, which holds the plugin's own handle
 * (`server.paseo` on Paseo 0.23.0) while the answers are stored under their callers'
 * account+session keys. It therefore drops every caller's copy.
 *
 * On such a host the counter a scan compares before it stores an answer is bumped too: a scan
 * that started before the hook must not store what it read before it. An older host keeps the
 * counter's old meaning (only a permission hook moves it), so a turn hook that merely crossed
 * a scan never stops that scan's answer from being kept.
 */
export function invalidateUnansweredAnswerCache(paseo: PaseoApi | null | undefined): void {
  answerCache = new WeakMap();
  if (hasStartupPaseo()) approvalRevision += 1;
}

/** A permission hook also invalidates the directory and any pre-hook cache writes. */
export function invalidatePendingApprovals(paseo: PaseoApi): void {
  approvalRevision += 1;
  directoryCache = new WeakMap();
  answerCache = new WeakMap();
}

/** An archived or detached parent changes what the directory lists. */
export function invalidateUnansweredDirectory(paseo: PaseoApi): void {
  directoryCache = new WeakMap();
  answerCache = new WeakMap();
  if (hasStartupPaseo()) approvalRevision += 1;
}

/** Test hook: drop every cached conversation, cached answer and in-flight read. */
export function clearUnansweredCache(): void {
  cache.clear();
  inflight.clear();
  readCooldown.clear();
  computed = 0;
  directoryEpoch += 1;
  directoryCache = new WeakMap();
  approvalRevision = 0;
  answerCache = new WeakMap();
  laneWaiters = [];
  lanesInUse = 0;
  handleIds = new WeakMap();
  clearCallerCacheKeys();
}

/** Test hook: how many conversations the cache holds and how many pages were parsed. */
export function unansweredCacheStats(): { conversations: number; computed: number } {
  return { conversations: cache.size, computed };
}

/** Test hook: how many reads are still shared with a later poll. */
export function unansweredInflightCount(): number {
  return inflight.size;
}

/** Test hook: how many of the process-wide read lanes are held and how many scans wait. */
export function unansweredLaneStats(): { inUse: number; waiting: number } {
  return { inUse: lanesInUse, waiting: laneWaiters.length };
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

/**
 * Cache fingerprint of one page: the last row's host identity, timestamp, row count, epoch
 * and the page's last assistant text hash, so an in-place rewrite of the last text is parsed
 * again. The waiting row's own identity is hashed separately from the asking reply's text.
 */
function pageFingerprint(
  page: Page,
  replyText: string | null,
  question?: { seq: number; at: number; hash: string } | null,
): Fingerprint {
  const epoch = typeof page.epoch === "string" && page.epoch.length > 0 ? page.epoch : null;
  const last = page.entries[page.entries.length - 1];
  const replyHash = replyText === null ? null : textHash(replyText);
  const questionSeq = question?.seq ?? 0;
  const questionAt = question?.at ?? 0;
  const questionHash = question?.hash ?? null;
  if (!last) return { id: null, seq: 0, at: 0, count: 0, epoch, replyHash, questionSeq, questionAt, questionHash };
  return {
    id: itemMessageId(last.item),
    seq: Number.isFinite(last.seqStart) ? last.seqStart : 0,
    at: entryAt(last),
    count: page.entries.length,
    epoch,
    replyHash,
    questionSeq,
    questionAt,
    questionHash,
  };
}

/**
 * The last assistant text on the page, ignoring host envelopes and host error notices. This
 * keys the page cache; the waiting row's identity uses the asking reply's own text below.
 */
function lastAssistantText(page: Page): string | null {
  for (let index = page.entries.length - 1; index >= 0; index -= 1) {
    const item = page.entries[index]!.item;
    if (item.type !== "assistant_message" || typeof item.text !== "string") continue;
    if (isHostAssistantNotice(item.text)) continue;
    return item.text;
  }
  return null;
}

/** The asking reply's own text: the assistant row whose instant matches `at`. */
function askingReplyText(entries: readonly ReturnType<typeof unansweredTimelineEntry>[], at: number): string | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind === "assistant" && entry.at === at && typeof entry.text === "string") return entry.text;
  }
  return null;
}

/**
 * A cheap stable hash for the cache key. It is not a security hash: it only needs to change
 * when the reply text does, so an in-place rewrite is parsed again.
 */
function textHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function sameFingerprint(left: Fingerprint, right: Fingerprint): boolean {
  return left.id === right.id
    && left.seq === right.seq
    && left.at === right.at
    && left.count === right.count
    && left.epoch === right.epoch
    && left.replyHash === right.replyHash
    && left.questionSeq === right.questionSeq
    && left.questionAt === right.questionAt
    && left.questionHash === right.questionHash;
}

function cachePut(agentId: string, entry: CacheEntry): void {
  cache.delete(agentId);
  cache.set(agentId, entry);
  while (cache.size > UNANSWERED_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/**
 * Read one conversation's latest page and apply the rules. A page that cannot be read is
 * `checked: false`: the conversation is named as unchecked, never guessed as answered.
 */
async function loadConversation(
  agents: Agents,
  conversation: HistoryConversation,
  useCache: boolean,
  readState: { abandoned: boolean },
  now: () => number,
  deadline: number,
): Promise<Loaded> {
  const unchecked: Loaded = { reply: null, replyFingerprint: null, checked: false };
  let timeline: Timeline;
  try {
    timeline = agents.ref(conversation.id).timeline;
  } catch {
    return unchecked;
  }
  let page: Page;
  try {
    page = await timeline.refetch({ direction: "tail", projection: "projected" });
  } catch {
    return unchecked;
  }
  if (!page || !Array.isArray(page.entries) || page.error || page.gap || page.staleCursor) {
    return unchecked;
  }
  let entries: ReturnType<typeof unansweredTimelineEntry>[];
  let fingerprint: Fingerprint;
  let replyText: string | null;
  try {
    entries = page.entries.map(unansweredTimelineEntry);
    replyText = lastAssistantText(page);
    fingerprint = pageFingerprint(page, replyText);
  } catch {
    // A malformed page costs this conversation, not the whole answer.
    return unchecked;
  }
  if (useCache) {
    const cached = cache.get(conversation.id);
    if (cached && sameFingerprint(cached.fingerprint, fingerprint)) {
      // Re-insert so the bounded eviction drops the least recently used conversation.
      cache.delete(conversation.id);
      cache.set(conversation.id, cached);
      const askedText = cached.askedText;
      return {
        reply: cached.reply,
        replyFingerprint: askedText === null ? cached.fingerprint.replyHash : textHash(askedText),
        replyText: askedText ?? undefined,
        checked: true,
      };
    }
  }
  computed += 1;
  let reply: ReturnType<typeof unansweredQuestionIn>;
  try {
    reply = unansweredQuestionIn(entries, previewQuestionOptions);
  } catch {
    // A malformed page or a parser failure costs this conversation, not the whole answer.
    return unchecked;
  }
  const provesHumanReply = (mapped: readonly ReturnType<typeof unansweredTimelineEntry>[]) =>
    mapped.some(entry => entry.kind === "user" && entry.human !== false);
  if (!reply && !provesHumanReply(entries)) {
    if (page.hasOlder !== true && page.hasOlder !== false) return unchecked;
    if (page.hasOlder === true) {
      // An undecided page: no card, no human reply, older rows exist. Since Paseo 0.23.0 a
      // default page holds at most 200 rows and 512 KiB, so the waiting card may sit just
      // behind it. Walk a few older pages inside this read's own deadline; a bad page or a
      // parser failure is "not verified" (unchecked), never a thrown read or a 60 s cooldown.
      try {
        const read = await readBackwardPages({
          first: page,
          before: cursor => timeline.refetch({ direction: "before", cursor, projection: "projected" }),
          maxPages: 1 + UNANSWERED_EXTRA_PAGES,
          deadline,
          now,
          // A host that scopes the handle to the call disposes it when the handler returns,
          // so a read it gave up on must stop paging at once. An older host's handle lives on:
          // that read finishes and the next poll shares its answer.
          cancelled: () => readState.abandoned && hasStartupPaseo(),
          enough: raw => {
            const mapped = raw.map(unansweredTimelineEntry);
            return unansweredQuestionIn(mapped, previewQuestionOptions) !== null || provesHumanReply(mapped);
          },
        });
        // Pages left without a decision are "not verified", never "no question". Whether the
        // answer may be cached is decided where the cache is written (an abandoned read never
        // writes): an old host's abandoned read still answers the poll that shares it.
        if (!read.complete) return unchecked;
        entries = read.entries.map(unansweredTimelineEntry);
        reply = unansweredQuestionIn(entries, previewQuestionOptions);
        const olderReply = reply;
        if (olderReply && !page.entries.some(entry =>
          entry.item.type === "assistant_message" && Date.parse(entry.timestamp) === olderReply.at)) {
          // The question row lives on an older page: its identity joins the fingerprint so a
          // changed question row can never be answered from a stale cache entry.
          const questionRaw = read.entries.find(entry =>
            entry.item.type === "assistant_message" && Date.parse(entry.timestamp) === olderReply.at);
          if (questionRaw) {
            const questionText = askingReplyText(entries, olderReply.at);
            fingerprint = pageFingerprint(page, replyText, {
              seq: Number.isFinite(questionRaw.seqStart) ? questionRaw.seqStart : 0,
              at: olderReply.at,
              hash: questionText === null ? "" : textHash(questionText),
            });
          }
        }
      } catch {
        return unchecked;
      }
    }
  }
  const askedText = reply ? askingReplyText(entries, reply.at) : replyText;
  if (useCache && !readState.abandoned) cachePut(conversation.id, { fingerprint, reply, askedText });
  return {
    reply,
    replyFingerprint: askedText === null ? fingerprint.replyHash : textHash(askedText),
    replyText: askedText ?? undefined,
    checked: true,
  };
}

/**
 * Share one timeline read between polls of the same conversation and handle. The lane belongs
 * to the host read, so a read a scan gave up on is still shared with a poll through the same
 * handle: a second read would put two requests on the same conversation and could push the
 * daemon past four. A poll through another handle gets its own read: the handle that started
 * this one may already be disposed, and its read would then fail for that reason alone. The
 * host's own request timeout ends a read that truly never answers.
 */
function sharedLoad(
  agents: Agents,
  conversation: HistoryConversation,
  useCache: boolean,
  key: string,
  now: () => number,
): PendingRead {
  const existing = inflight.get(key);
  if (existing) return existing;
  const pending: PendingRead = {
    conversationId: conversation.id,
    abandoned: false,
    promise: Promise.resolve({ reply: null, replyFingerprint: null, checked: false }),
  };
  // The read's own cap, never the first caller's deadline: a caller that gives up stops
  // waiting through its own deadline race, and the read goes on for the poll that shares it.
  pending.promise = loadConversation(
    agents, conversation, useCache, pending, now, now() + UNANSWERED_READ_CAP_MS,
  )
    .finally(() => {
      if (inflight.get(key) === pending) inflight.delete(key);
    });
  inflight.set(key, pending);
  return pending;
}

/**
 * The answer stopped waiting for this read: bar its cache write, but keep it in the share map
 * so the next scan waits on the same host read instead of starting a duplicate.
 */
function abandonRead(pending: PendingRead): void {
  pending.abandoned = true;
}

/**
 * Race one read against the answer's deadline. `null` means the deadline won; the read keeps
 * running in the background and may still settle (or fill the cache), but this answer does
 * not wait for it.
 */
function withinDeadline<T>(
  promise: Promise<T>,
  deadline: number,
  now: () => number,
  timers: DeadlineTimers,
): Promise<T | null> {
  const remaining = Math.max(0, deadline - now());
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = timers.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, remaining);
    promise.then(
      value => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(timer);
        resolve(value);
      },
      error => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function listUnansweredDirectory(
  paseo: PaseoApi,
  started: number,
  deadline: number,
  now: () => number,
  timers: DeadlineTimers,
  agentPlacements?: ReadonlyMap<string, UnansweredAgentPlacement>,
  approvals?: { knownApprovalIds?: readonly string[] },
  queue?: boolean,
  recheckIds?: ReadonlySet<string>,
  projectlessAgents?: readonly ProjectlessReportAgent[],
): Promise<UnansweredDirectory | null> {
  const options = {
    includeArchived: false,
    // The queue reads the whole live directory; the recent window is for ordinary polls.
    notBefore: queue ? undefined : started - UNANSWERED_ACTIVE_WINDOW_MS,
    unansweredAgents: agentPlacements,
    projectlessAgents,
  };
  // The approvals listing keeps the full directory shape its own callers were reviewed
  // with: archived rows are out of scope, the activity window is not applied, and every
  // page must answer before its share of the budget so the rows to reconcile keep time.
  let laterPageDeadline: number | undefined;
  const firstPageDeadline = approvals?.knownApprovalIds?.length
    ? started + Math.floor((deadline - started) * 0.75)
    : deadline;
  const visibleRead = approvals
    ? listHistoryConversations(paseo, {
      includeArchived: false,
      includeApprovals: true,
      unansweredAgents: agentPlacements,
      projectlessAgents,
      async readPage(load, page) {
        // After the first page, reserve half the remaining time for recent timelines and
        // direct approval checks. Older pages must not use up that part of the budget.
        const pageDeadline = page === 0 ? firstPageDeadline : (laterPageDeadline ??= Math.floor((now() + deadline) / 2));
        if (now() >= pageDeadline) return null;
        return withinDeadline(load(), pageDeadline, now, timers);
      },
    })
    : withinDeadline(listHistoryConversations(paseo, options), deadline, now, timers);
  const [visible, children] = await Promise.all([
    visibleRead,
    // Only a known foreground child can become a top-level row from the hidden-workspace
    // pass. Unrelated top-level agents still come from the regular directory alone.
    agentPlacements
      ? withinDeadline(
        listHistoryConversations(paseo, {
          ...options, childrenInAnyWorkspace: true, includeApprovals: Boolean(approvals),
          ...(approvals ? {
            readPage: (load: () => ReturnType<Agents["list"]>) => {
              const cap = Math.min(firstPageDeadline, started + UNANSWERED_READ_CAP_MS);
              return now() < cap ? withinDeadline(load(), cap, now, timers) : Promise.resolve(null);
            },
          } : {}),
        })
          .catch((error: unknown) => {
            // An older host may reject the opt-in. Other failures leave the directory
            // partial so a failed hidden-workspace refresh cannot clear its known rows.
            return error instanceof Error && error.message === "Update the host to use background workspaces."
              ? undefined : null;
          }),
        Math.min(deadline, started + UNANSWERED_READ_CAP_MS),
        now,
        timers,
      )
      : undefined,
  ]);
  if (!visible) return null;

  const listedApprovals = visible.approvals;
  if (listedApprovals && children?.approvals) {
    const checked = new Set(listedApprovals.checked);
    for (const id of children.approvals.checked) {
      if (!checked.has(id)) listedApprovals.checked.push(id);
    }
    for (const row of children.approvals.rows) {
      if (!checked.has(row.agentId)) listedApprovals.rows.push(row);
    }
    for (const [id, agent] of children.approvals.agents) {
      if (!listedApprovals.agents.has(id)) listedApprovals.agents.set(id, agent);
    }
  }

  const byId = new Map((children?.conversations ?? []).map(agent => [agent.id, agent]));
  for (const agent of visible.conversations) byId.set(agent.id, agent);
  const visibleIds = new Set(visible.conversations.map(agent => agent.id));
  const listedAgents = [...byId.values()];
  let directoryPartial = visible.directoryPartial || children === null || children?.directoryPartial === true;
  const missingParents = new Set<string>();
  async function resolveParent(id: string): Promise<HistoryConversation | undefined> {
    const listed = byId.get(id);
    if (listed || missingParents.has(id)) return listed;
    missingParents.add(id);
    // An idle parent may be older than the activity window. Read its snapshot for
    // placement only, once per scan, without adding it as a timeline candidate.
    const parentDeadline = Math.min(deadline, started + UNANSWERED_READ_CAP_MS);
    if (now() >= parentDeadline) {
      directoryPartial = true;
      return undefined;
    }
    const agent = await withinDeadline(Promise.resolve()
      .then(async () => (await paseo.agents.ref(id).refresh?.())?.agent)
      .catch(() => null), parentDeadline, now, timers);
    if (agent === null) directoryPartial = true;
    if (!agent || agent.id !== id) return undefined;
    const parent = historyConversationFromAgent(agent, options);
    if (parent) byId.set(id, parent);
    return parent ?? undefined;
  }
  const conversations: HistoryConversation[] = [];
  const grouped = new Map<string, Pick<UnansweredQuestionRow, "parent" | "conversationWorkspaceId">>();
  for (const agent of listedAgents) {
    if (recheckIds && !recheckIds.has(agent.id)) continue;
    if (!agent.parentAgentId) {
      conversations.push(agent);
      continue;
    }
    if (!isScanCandidate(agent, started, queue)) continue;
    const parent = await resolveParent(agent.parentAgentId);
    if (!parent) continue;
    // Follow nested children to the visible workspace. Missing, archived or cyclic
    // ancestry cannot establish a destination, so do not put the child in its own workspace.
    const seen = new Set([agent.id]);
    let workspaceId: string | null = null;
    let ancestor: HistoryConversation | undefined = parent;
    while (ancestor?.parentAgentId && !seen.has(ancestor.id) && ancestor.archivedAt == null) {
      if (!workspaceId && visibleIds.has(ancestor.id)) workspaceId = ancestor.workspaceId ?? null;
      seen.add(ancestor.id);
      ancestor = await resolveParent(ancestor.parentAgentId);
    }
    if (!ancestor || seen.has(ancestor.id) || ancestor.archivedAt != null) continue;
    workspaceId ??= ancestor.workspaceId ?? null;
    if (!workspaceId) continue;
    grouped.set(agent.id, {
      parent: { agentId: parent.id, title: parent.title ?? null },
      conversationWorkspaceId: agent.workspaceId ?? null,
    });
    conversations.push({ ...agent, workspaceId });
  }
  const verifiedProjectless: ProjectlessReportAgent[] = [];
  const verifiedIds = new Set<string>();
  for (const row of [...(visible.verifiedProjectless ?? []), ...(children?.verifiedProjectless ?? [])]) {
    if (verifiedIds.has(row.id)) continue;
    verifiedIds.add(row.id);
    verifiedProjectless.push(row);
  }
  const rejectedProjectlessIds: string[] = [];
  const rejectedIds = new Set<string>();
  for (const id of [...(visible.rejectedProjectlessIds ?? []), ...(children?.rejectedProjectlessIds ?? [])]) {
    if (rejectedIds.has(id) || verifiedIds.has(id)) continue;
    rejectedIds.add(id);
    rejectedProjectlessIds.push(id);
  }
  return {
    conversations,
    children: grouped,
    directoryPartial,
    verifiedProjectless,
    rejectedProjectlessIds,
    ...(visible.approvals ? { approvals: visible.approvals } : {}),
  };
}

const processTimers: DeadlineTimers = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** A directory omission does not settle an approval. Look up the reader's unseen rows directly. */
async function reconcileKnownApprovals(
  approvals: ListedApprovals,
  knownIds: readonly string[],
  agents: Agents,
  deadline: number,
  now: () => number,
  timers: DeadlineTimers,
  placements?: ReadonlyMap<string, UnansweredAgentPlacement>,
): Promise<void> {
  const checked = new Set(approvals.checked);
  const missing = [...new Set(knownIds)].filter(id => id && !checked.has(id));
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(missing.length, UNANSWERED_READ_LANES) }, async () => {
    while (next < missing.length && now() < deadline) {
      const id = missing[next++]!;
      try {
        const result = await withinDeadline(
          agents.ref(id).refresh().then(snapshot => ({ snapshot })), deadline, now, timers,
        );
        if (result === null) return; // Timeout is not evidence that the agent was removed.
        const { snapshot } = result;
        if (snapshot !== null && snapshot?.agent?.id !== id) continue;
        approvals.checked.push(id);
        if (snapshot !== null) {
          const placement = approvalDirectoryAgent(snapshot.agent, placements);
          approvals.agents.set(id, placement);
          const row = pendingApprovalFrom({ ...snapshot.agent, ...placement });
          if (row) approvals.rows.push(row);
        }
      } catch {
        // An unavailable read leaves the previous approval alone.
      }
    }
  }));
}

async function groupApprovalRows(
  approvals: ListedApprovals,
  options: UnansweredScanOptions,
  started: number,
  deadline: number,
  timers: DeadlineTimers,
) {
  const { paseo, now, agentPlacements } = options;
  const lookups = new Map<string, Promise<ReturnType<typeof approvalDirectoryAgent> | null | undefined>>();
  const lookup = (id: string) => {
    const listed = approvals.agents.get(id);
    if (listed) return Promise.resolve(listed);
    const existing = lookups.get(id);
    if (existing) return existing;
    const cap = Math.min(deadline, Math.max(started, now()) + UNANSWERED_READ_CAP_MS);
    const pending = Promise.resolve().then(async () => {
      if (now() >= cap || typeof paseo?.agents.ref !== "function") return undefined;
      const handle = paseo.agents.ref(id);
      if (typeof handle.refresh !== "function") return undefined;
      const result = await withinDeadline(handle.refresh().then(snapshot => ({ snapshot })), cap, now, timers);
      if (!result) return undefined;
      if (result.snapshot === null) return null;
      const agent = result.snapshot.agent;
      return agent?.id === id ? approvalDirectoryAgent(agent, agentPlacements) : undefined;
    }).catch(() => undefined);
    lookups.set(id, pending);
    return pending;
  };
  const unchecked = new Set<string>();
  const rows: PendingApprovalRow[] = [];
  for (const row of approvals.rows) {
    const parentId = approvals.agents.get(row.agentId)?.parentAgentId;
    if (!parentId) {
      rows.push(row);
      continue;
    }
    const placement = await approvalParentPlacement(row.agentId, parentId, lookup);
    if (placement === undefined) unchecked.add(row.agentId);
    if (placement) {
      const { workspaceId, parent, parentRunning } = placement;
      rows.push({ ...row, workspaceId, parent, parentRunning });
    }
  }
  return { rows, checked: approvals.checked.filter(id => !unchecked.has(id)), partial: unchecked.size > 0 };
}

/**
 * One scan of the conversation directory: the shared "unanswered questions" rules, with the
 * identity of each reply that asked. The history RPC and the background question-notification
 * scan both call this, so a notification can never disagree with the block about what a
 * waiting question is.
 */
export async function scanUnansweredQuestions(
  options: UnansweredScanOptions,
): Promise<UnansweredScanResult> {
  const { paseo } = options;
  const now = options.now;
  const agents = paseo?.agents;
  const hasTimeline = typeof agents?.ref === "function";
  const recheckIds = options.recheckAgentIds === undefined ? undefined : new Set(options.recheckAgentIds);
  const unsupported = !agents || typeof agents.list !== "function" || (!hasTimeline && !options.includeApprovals);
  if (unsupported || recheckIds?.size === 0) {
    return {
      rows: [], unchecked: [], checkedConversations: [], listedConversations: [],
      directoryPartial: false, unsupported, readMs: 0, listedAt: null,
      verifiedProjectless: [],
      rejectedProjectlessIds: [],
    };
  }
  const timers = options.timers ?? processTimers;
  const budgetMs = options.budgetMs;
  const started = now();
  const deadline = started + budgetMs;
  const revisionAtStart = approvalRevision;
  // The caller's key: one object per account+session on Paseo 0.23.0, the handle itself on an
  // older host or for the background run. The reads below still go through `paseo`.
  const cacheKey = cacheKeyOf(paseo);
  // The directory listing is part of the answer's ceiling too. If it loses the race, the
  // candidate list is unknown, which the screen already reports as a partial directory.
  // Archived conversations are out of scope and an activity window cannot reach them, so
  // the host is not asked to page through them.
  const cachedDirectory = cacheKey === null ? undefined : directoryCache.get(cacheKey);
  // A turn-end scan lists again: the reused answer may predate the person's message whose
  // instant is part of the reply identity (see `DIRECTORY_REUSE_MS`). The screen's RPC asks
  // for neither and keeps the reuse.
  const turnJustEnded = options.freshDirectory === true || options.requireAgentId !== undefined;
  const projectlessKey = projectlessReportKey(options.projectlessAgents);
  const reusable = !options.queue && !turnJustEnded
    && cachedDirectory !== undefined
    && cachedDirectory.epoch === directoryEpoch
    && cachedDirectory.projectlessKey === projectlessKey
    && (!options.includeApprovals || cachedDirectory.list.approvals !== undefined)
    && now() - cachedDirectory.at <= DIRECTORY_REUSE_MS;
  let listed: UnansweredDirectory | null;
  let listedAt: number | null = null;
  if (reusable) {
    listed = cachedDirectory!.list;
    // The start instant of that earlier listing, not this scan's: a reply that ended after
    // it may carry a message the snapshot does not.
    listedAt = cachedDirectory!.at;
  } else {
    // With rows to reconcile, the listing leaves time to check their IDs even if page one hangs.
    // A queue scan reads the whole live directory rather than the recent activity window.
    listed = await listUnansweredDirectory(
      paseo, started, deadline, now, timers, options.agentPlacements,
      options.includeApprovals ? { knownApprovalIds: options.knownApprovalIds } : undefined,
      options.queue, recheckIds, options.projectlessAgents,
    );
    if (listed !== null && (!listed.approvals || listed.approvals.checked.length > 0 || !listed.directoryPartial)) {
      listedAt = started;
      if (cacheKey !== null && !recheckIds && !options.queue && !(listed.approvals && listed.directoryPartial) && revisionAtStart === approvalRevision) {
        const current = directoryCache.get(cacheKey);
        // Do not replace a concurrent full directory with a question-only listing.
        if (!current?.list.approvals || listed.approvals || cachedDirectory === current) {
          directoryCache.set(cacheKey, { epoch: directoryEpoch, at: listedAt, list: listed, projectlessKey });
        }
      }
    }
  }
  if (listed === null) {
    return {
      rows: [],
      unchecked: [],
      checkedConversations: [],
      listedConversations: [],
      approvals: options.includeApprovals ? { rows: [], checked: [] } : undefined,
      directoryPartial: true,
      unsupported: !hasTimeline,
      readMs: Math.max(0, now() - started),
      listedAt: null,
      verifiedProjectless: [],
      rejectedProjectlessIds: [],
    };
  }
  if (listed.rejectedProjectlessIds?.length) {
    // One drop after both directory walks, so a notification scan (no RPC remember) still
    // forgets an id the host refused. The walks themselves run together and must not write
    // the cache from two sides at once.
    await dropRejectedProjectlessAgents(listed.rejectedProjectlessIds);
  }
  const { conversations, directoryPartial, children } = listed;
  const approvalChecks = (async () => {
    if (!options.includeApprovals || !listed.approvals) return undefined;
    if (directoryPartial && hasTimeline && options.knownApprovalIds?.length) {
      await reconcileKnownApprovals(listed.approvals, options.knownApprovalIds, agents, deadline, now, timers, options.agentPlacements);
    }
    return groupApprovalRows(listed.approvals, options, started, deadline, timers);
  })();
  const queueUnchecked = new Set(options.queue ? options.queueUnchecked : undefined);
  const candidates = (hasTimeline ? conversations : [])
    .filter(conversation => (!recheckIds || recheckIds.has(conversation.id)) && isScanCandidate(conversation, started, options.queue))
    .sort((left, right) => Number(queueUnchecked.has(right.id)) - Number(queueUnchecked.has(left.id))
      || (conversationActivity(right) - conversationActivity(left)) * (options.queue ? -1 : 1)
      || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  // Rule 6: the read window is the most recently active candidates. The cooldown is applied
  // inside that window, never before it: a cooled conversation must stay a candidate, or a
  // scan would silently drop it instead of naming it unchecked.
  const limited = typeof options.limit === "number" && options.limit >= 0
    ? candidates.slice(0, options.limit)
    : candidates;
  const cooling = new Set<string>();
  for (const [id, retryAt] of readCooldown) {
    if (retryAt <= started) readCooldown.delete(id);
    else cooling.add(id);
  }
  if (cooling.size > 0) {
    limited.sort((left, right) => Number(cooling.has(left.id)) - Number(cooling.has(right.id)));
  }
  const rows: UnansweredScanRow[] = [];
  const unchecked: UnansweredConversation[] = [];
  /** One candidate's outcome; a candidate with no entry was never attempted. */
  const outcomes = new Map<string, { checked: boolean; row: UnansweredScanRow | null }>();
  const readKey = (conversationId: string): string => inflightKey(paseo as object, conversationId);
  const attempt = async (conversation: HistoryConversation): Promise<void> => {
    const left = deadline - now();
    if (left <= 0) return;
    // Rule 6: one read has a fixed cap, never more than the answer's own deadline. Time
    // spent queued for a shared lane counts against this same deadline.
    const readDeadline = Math.min(deadline, now() + Math.min(UNANSWERED_READ_CAP_MS, left));
    let release: (() => void) | null = null;
    const key = readKey(conversation.id);
    const existing = inflight.get(key);
    if (existing === undefined) {
      release = await acquireLane(readDeadline, now, timers);
      if (release === null) {
        // The lane queue, not a read, used up this candidate's time; a later scan retries it.
        outcomes.set(conversation.id, { checked: false, row: null });
        return;
      }
      // Another scan through this same handle may have started the read while this one
      // waited for a lane; that read already owns a lane, so this one gives its own back.
      const started = inflight.get(key);
      if (started !== undefined) {
        release();
        release = null;
      }
    }
    try {
      if (readDeadline - now() <= 0) {
        outcomes.set(conversation.id, { checked: false, row: null });
        return;
      }
      const pending = sharedLoad(agents, conversation, options.cache, key, now);
      // The lane belongs to the host read, not to this answer. A read this answer gave up on
      // still occupies its lane until the host settles it, so two overlapping scans can never
      // put more than four reads on the daemon; the host's own request timeout bounds the wait.
      if (release !== null) {
        pending.promise.then(release, release);
        release = null;
      }
      let loaded: Loaded | null;
      try {
        loaded = await withinDeadline(pending.promise, readDeadline, now, timers);
      } catch {
        loaded = null;
      }
      if (loaded === null) {
        // The cap won: this read must not be reused by the next poll, a late settle must not
        // write a cache entry this answer could not vouch for, and the next scans read this
        // conversation behind the others.
        abandonRead(pending);
        readCooldown.set(conversation.id, now() + UNANSWERED_READ_RETRY_MS);
        outcomes.set(conversation.id, { checked: false, row: null });
        return;
      }
      if (!loaded.checked) {
        outcomes.set(conversation.id, { checked: false, row: null });
        return;
      }
      if (!loaded.reply) {
        outcomes.set(conversation.id, { checked: true, row: null });
        return;
      }
      outcomes.set(conversation.id, {
        checked: true,
        row: {
          agentId: conversation.id,
          title: conversation.title ?? null,
          askedAt: loaded.reply.at,
          questionCount: loaded.reply.questionCount,
          firstQuestionTitle: loaded.reply.firstQuestionTitle,
          firstQuestionOptionPreviews: loaded.reply.firstQuestionOptionPreviews,
          ...(options.queue && loaded.replyText !== undefined ? { replyText: loaded.replyText } : {}),
          // A waiting reply always has text; the empty string is a guard that never runs.
          replyFingerprint: loaded.replyFingerprint ?? "",
          activityAt: conversationActivity(conversation),
          lastUserMessageAt: conversation.lastUserMessageAt ?? null,
          workspaceId: conversation.workspaceId ?? null,
          ...children.get(conversation.id),
          // `error` and `closed` let the queue warn before the reader answers; the scan
          // still treats them as finished turns, so the row is unchanged otherwise.
          status: conversation.status ?? null,
          ...(conversation.createdAt !== undefined ? { createdAt: conversation.createdAt } : {}),
        },
      });
    } finally {
      release?.();
    }
  };
  // Rule 6: at most four reads at once across the whole process. A read that never settles
  // owns one lane for its cap, and the other lanes keep walking the candidates behind it.
  const workers: Promise<void>[] = [];
  let cursor = 0;
  const lanes = Math.min(UNANSWERED_READ_LANES, limited.length);
  for (let lane = 0; lane < lanes; lane += 1) {
    workers.push((async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= limited.length) return;
        if (deadline - now() <= 0) return;
        await attempt(limited[index]!);
      }
    })());
  }
  const [, approvals] = await Promise.all([Promise.all(workers), approvalChecks]);
  const checkedConversations: string[] = [];
  for (const conversation of limited) {
    const outcome = outcomes.get(conversation.id);
    if (!outcome || !outcome.checked) {
      // A read that failed, hit its cap, or was never attempted before the deadline.
      unchecked.push({ agentId: conversation.id, title: conversation.title ?? null,
        workspaceId: conversation.workspaceId ?? null });
      continue;
    }
    checkedConversations.push(conversation.id);
    if (outcome.row) rows.push(outcome.row);
  }
  return {
    rows: sortUnansweredRows(rows),
    approvals,
    unchecked,
    checkedConversations,
    listedConversations: candidates.map(conversation => conversation.id),
    directoryPartial: directoryPartial || approvals?.partial === true,
    unsupported: !hasTimeline,
    readMs: Math.max(0, now() - started),
    listedAt,
    verifiedProjectless: listed.verifiedProjectless ?? [],
    rejectedProjectlessIds: listed.rejectedProjectlessIds ?? [],
  };
}

/**
 * List the conversation directory once more and return each named conversation's current
 * user-message instant. A notifier calls it when a waiting reply ended after the listing its
 * scan started with: the reply's identity must not carry a message from before that turn
 * (rule 4 of the notifier), and only a later listing can say whether the host has recorded
 * the person's message yet.
 *
 * One call serves every row that needs it. Null means the listing failed or lost its own
 * deadline; the caller then leaves those replies for the next scan instead of stamping them
 * with an instant the listing predates.
 */
export async function relistLastUserMessages(
  paseo: PaseoApi,
  agentIds: readonly string[],
  options: {
    now: () => number;
    timers?: DeadlineTimers;
    budgetMs: number;
    agentPlacements?: ReadonlyMap<string, UnansweredAgentPlacement>;
    projectlessAgents?: readonly ProjectlessReportAgent[];
  },
): Promise<Map<string, number | null> | null> {
  const timers = options.timers ?? processTimers;
  const started = options.now();
  let listed: HistoryConversationList | null;
  try {
    listed = await listUnansweredDirectory(
      paseo, started, started + options.budgetMs, options.now, timers, options.agentPlacements,
      undefined, undefined, undefined, options.projectlessAgents,
    );
  } catch {
    return null;
  }
  if (listed === null) return null;
  const wanted = new Set(agentIds);
  const stamps = new Map<string, number | null>();
  for (const conversation of listed.conversations) {
    if (wanted.has(conversation.id)) {
      stamps.set(conversation.id, conversation.lastUserMessageAt ?? null);
    }
  }
  return stamps;
}

/**
 * Registers the method. It is additive like search: a host that refuses the contract keeps
 * every other history surface, and the screen hides this block.
 */
export function registerUnansweredQuestions(
  server: Pick<PluginServerContext, "handle"> | null | undefined,
  options: UnansweredQuestionsOptions = {},
): boolean {
  if (!server || typeof server.handle !== "function") return false;
  const now = options.now ?? Date.now;
  const useCache = options.cache !== false;
  const log = options.log ?? defaultLog;
  try {
    server.handle(historyUnansweredRpc, async (input, context): Promise<UnansweredQuestionsResult> => {
      rememberPaseo(context.paseo);
      // The key this caller's answers are stored under: one per account and session on Paseo
      // 0.23.0, the call's own handle before that. The scan below reads with context.paseo.
      const cacheKey = callerCacheKey(context);
      // The report is validated before the reuse check: a changed report must scan again.
      // It is only a list of ids; the scan verifies each with the host's exact-id read and
      // caches nothing the host did not confirm (see the remember call after the scan).
      const rawProjectless = input?.projectlessAgents;
      const projectlessAgents = normalizeProjectlessAgents(rawProjectless);
      const projectlessKey = projectlessReportKey(projectlessAgents);
      // The instant this answer's scan starts is its freshness stamp. A caller receives the
      // stamp and a cache hit keeps the stamp of the scan it reuses.
      const startedAt = now();
      const revisionAtStart = approvalRevision;
      const fresh = input?.fresh === true;
      const recheckAgentIds = input?.recheckAgentIds;
      const rechecking = recheckAgentIds !== undefined;
      // The queue's scoped recheck keeps queue mode: a plain `recheckAgentIds` call turns
      // queue mode off, so the queue asks with its own field instead.
      const queueRecheckIds = rechecking ? undefined : input?.queueRecheckAgentIds;
      const queueRechecking = queueRecheckIds !== undefined;
      const queue = !rechecking && (input?.queue === true || queueRechecking);
      if (useCache && !fresh && !queue && !rechecking && cacheKey !== null) {
        const cached = answerCache.get(cacheKey);
        if (cached && cached.projectlessKey === projectlessKey
          && now() - cached.at <= UNANSWERED_ANSWER_REUSE_MS) return cached.result;
      }
      const scan = await scanUnansweredQuestions({
        paseo: context.paseo,
        now,
        budgetMs: options.budgetMs ?? (queue ? 6_000 : UNANSWERED_BUDGET_MS),
        cache: useCache,
        agentPlacements: options.agentPlacements,
        timers: options.timers,
        freshDirectory: fresh,
        includeApprovals: !rechecking,
        knownApprovalIds: input?.knownApprovalIds,
        queue,
        queueUnchecked: input?.queueUnchecked,
        recheckAgentIds: queueRechecking ? queueRecheckIds : recheckAgentIds,
        projectlessAgents,
      });
      // Only the host-verified rows this scan accepted enter the 7-day cache.
      await rememberProjectlessAgents(rawProjectless, {
        home: options.home, now, verified: scan.verifiedProjectless ?? [],
        rejectedIds: scan.rejectedProjectlessIds,
      });
      // The older notification hash remains internal; the queue checks exact reply text.
      const result: UnansweredQuestionsResult = {
        rows: scan.rows.map(row => ({
          agentId: row.agentId,
          title: row.title,
          askedAt: row.askedAt,
          questionCount: row.questionCount,
          firstQuestionTitle: row.firstQuestionTitle,
          ...(row.replyText !== undefined ? { replyText: row.replyText } : {}),
          // Rule 13: a client keys a per-reply reminder snooze on this replay-stable
          // identity instead of the page instant.
          replyFingerprint: row.replyFingerprint,
          lastUserMessageAt: row.lastUserMessageAt,
          // Rule 13: the unanswered list's "No more reminders today" needs the workspace id.
          workspaceId: row.workspaceId ?? null,
          ...(row.parent ? { parent: row.parent, conversationWorkspaceId: row.conversationWorkspaceId } : {}),
          // A scan-time `error` or `closed` reaches the queue as a warning; never dropped.
          status: row.status ?? null,
        })),
        unchecked: scan.unchecked,
        permissions: scan.approvals?.rows,
        approvalCheckedConversations: scan.directoryPartial ? scan.approvals?.checked : undefined,
        checkedConversations: scan.checkedConversations,
        listedConversations: scan.listedConversations,
        directoryPartial: scan.directoryPartial,
        unsupported: scan.unsupported,
        readMs: scan.readMs,
        generatedAt: startedAt,
      };
      // A partial answer is not cached: the next request should retry the listing, not keep
      // serving an answer that already knows it is short. A fresh answer is cached too: it is
      // the newest truth, and a plain poll right after it must not serve the pre-answer copy.
      // Two overlapping scans may finish out of order; only a scan that started after the
      // stored one may replace it.
      if (useCache && rechecking && recheckAgentIds.length > 0) {
        // A subset cannot be served as a full answer. Retire any full copy the recheck
        // just bypassed so another poll does not restore its older unchecked state.
        const previous = cacheKey === null ? undefined : answerCache.get(cacheKey);
        if (previous && previous.generatedAt <= startedAt) invalidateUnansweredAnswerCache(context.paseo);
      } else if (useCache && cacheKey !== null && !rechecking && !queue && !result.directoryPartial && revisionAtStart === approvalRevision) {
        const previous = answerCache.get(cacheKey);
        if (!previous || previous.generatedAt <= startedAt) {
          answerCache.set(cacheKey, { at: now(), generatedAt: startedAt, result, projectlessKey });
        }
      }
      return result;
    });
    return true;
  } catch (error) {
    log("could not register the unanswered-questions method", error);
    return false;
  }
}

function conversationActivity(conversation: HistoryConversation): number {
  return conversation.activityAt ?? conversation.lastActiveAt;
}

function isScanCandidate(conversation: HistoryConversation, started: number, queue?: boolean): boolean {
  const { archivedAt, status } = conversation;
  return queue
    ? archivedAt == null && status !== "running"
    : unansweredDirectoryCandidate({ activityAt: conversationActivity(conversation), archivedAt, status }, started);
}

function defaultLog(message: string, error?: unknown): void {
  try {
    console.warn(`[clear-chat] ${message}`, error ?? "");
  } catch {
    // Logging must never take the plugin down.
  }
}
