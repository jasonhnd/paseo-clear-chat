import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { isSystemEnvelope } from "../shared/envelope";
import {
  UNANSWERED_BUDGET_MS,
  UNANSWERED_CACHE_LIMIT,
  historyUnansweredRpc,
  sortUnansweredRows,
  unansweredDirectoryCandidate,
  unansweredQuestionIn,
  type UnansweredConversation,
  type UnansweredQuestionRow,
  type UnansweredQuestionsResult,
  type UnansweredTimelineEntry,
} from "../shared/unanswered-questions";
import { classifyUserMessage } from "../shared/user-message-kind";
import { listHistoryConversations } from "./history-conversations";
import type { HistoryConversation } from "./history-reader";
import { rememberPaseo } from "./paseo-handle";

/**
 * The `history.unanswered` method.
 *
 * The rules are the header comment of `shared/unanswered-questions.ts`; this module is the
 * host side of them. It reads the same conversation directory the history reader walks,
 * keeps the conversations whose latest activity is inside the seven-day window, and reads
 * exactly one latest timeline page per candidate. No older page is ever fetched: a question
 * is only waiting when its reply is the last thing on that page and nothing the person
 * wrote follows it, and both facts live on the latest page.
 *
 * The cache keeps the last answer per conversation keyed by the page fingerprint - the last
 * row's host identity and timestamp, the page's row count and the host timeline epoch - the
 * same key the timeline search cache uses. An unchanged fingerprint reuses the answer and
 * does not parse the reply again; any other change recomputes it. The cache is bounded and
 * process-wide, like the search cache, and does not outlive the plugin.
 */

type Agents = PaseoApi["agents"];
type Timeline = ReturnType<Agents["ref"]>["timeline"];
type Page = Awaited<ReturnType<Timeline["refetch"]>>;
type PageEntry = Page["entries"][number];

export interface UnansweredQuestionsOptions {
  /** Injected by tests so the seven-day window and the read budget can be driven. */
  now?: () => number;
  /** Milliseconds the whole answer may spend reading timelines. */
  budgetMs?: number;
  /** Tests turn the fingerprint cache off when they need every page parsed. */
  cache?: boolean;
  log?: (message: string, error?: unknown) => void;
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
  /** Hash of the last agent reply's text; an in-place rewrite invalidates the entry. */
  replyHash: string | null;
}

interface CacheEntry {
  fingerprint: Fingerprint;
  reply: ReturnType<typeof unansweredQuestionIn>;
}

interface PendingRead {
  conversationId: string;
  startedAt: number;
  /** The answer gave up on this read; a late settle must not write the cache. */
  abandoned: boolean;
  promise: Promise<Loaded>;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, PendingRead>();
let computed = 0;

interface Loaded {
  /** The question set at the end of the page, or null when the reply is not waiting. */
  reply: ReturnType<typeof unansweredQuestionIn>;
  /** The page was read and the answer is trustworthy for this poll. */
  checked: boolean;
}

/** Test hook: drop every cached conversation and in-flight read. */
export function clearUnansweredCache(): void {
  cache.clear();
  inflight.clear();
  computed = 0;
}

/** Test hook: how many conversations the cache holds and how many pages were parsed. */
export function unansweredCacheStats(): { conversations: number; computed: number } {
  return { conversations: cache.size, computed };
}

/** Test hook: how many reads are still shared with a later poll. */
export function unansweredInflightCount(): number {
  return inflight.size;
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
  const replyText = lastAssistantText(page);
  const replyHash = replyText === null ? null : textHash(replyText);
  if (!last) return { id: null, seq: 0, at: 0, count: 0, epoch, replyHash };
  return {
    id: itemMessageId(last.item),
    seq: Number.isFinite(last.seqStart) ? last.seqStart : 0,
    at: entryAt(last),
    count: page.entries.length,
    epoch,
    replyHash,
  };
}

/** The last assistant text on the page, ignoring host system envelopes. */
function lastAssistantText(page: Page): string | null {
  for (let index = page.entries.length - 1; index >= 0; index -= 1) {
    const item = page.entries[index]!.item;
    if (item.type !== "assistant_message" || typeof item.text !== "string") continue;
    if (isSystemEnvelope(item.text)) continue;
    return item.text;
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
    && left.replyHash === right.replyHash;
}

/**
 * One page reduced to the rules' inputs. A system envelope on the assistant side is not the
 * model's words, so it is neither a reply nor a reply boundary; a machine envelope on the
 * user side is not the person speaking.
 */
function pageEntries(page: Page): UnansweredTimelineEntry[] {
  const entries: UnansweredTimelineEntry[] = [];
  for (const entry of page.entries) {
    const at = entryAt(entry);
    const item = entry.item;
    if (item.type === "assistant_message" && typeof item.text === "string") {
      if (isSystemEnvelope(item.text)) {
        entries.push({ kind: "other", at });
        continue;
      }
      entries.push({ kind: "assistant", at, text: item.text });
      continue;
    }
    if (item.type === "user_message" && typeof item.text === "string") {
      const classified = classifyUserMessage(item.text);
      entries.push({ kind: "user", at, text: classified.text, human: classified.kind === "human" });
      continue;
    }
    entries.push({ kind: "other", at });
  }
  return entries;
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
): Promise<Loaded> {
  let timeline: Timeline;
  try {
    timeline = agents.ref(conversation.id).timeline;
  } catch {
    return { reply: null, checked: false };
  }
  let page: Page;
  try {
    page = await timeline.refetch({ direction: "tail", projection: "projected" });
  } catch {
    return { reply: null, checked: false };
  }
  if (!page || !Array.isArray(page.entries) || page.error || page.gap || page.staleCursor) {
    return { reply: null, checked: false };
  }
  let fingerprint: Fingerprint;
  try {
    fingerprint = pageFingerprint(page);
  } catch {
    // A malformed page costs this conversation, not the whole answer.
    return { reply: null, checked: false };
  }
  if (useCache) {
    const cached = cache.get(conversation.id);
    if (cached && sameFingerprint(cached.fingerprint, fingerprint)) {
      // Re-insert so the bounded eviction drops the least recently used conversation.
      cache.delete(conversation.id);
      cache.set(conversation.id, cached);
      return { reply: cached.reply, checked: true };
    }
  }
  computed += 1;
  let reply: ReturnType<typeof unansweredQuestionIn>;
  try {
    reply = unansweredQuestionIn(pageEntries(page));
  } catch {
    // A malformed page or a parser failure costs this conversation, not the whole answer.
    return { reply: null, checked: false };
  }
  if (useCache && !readState.abandoned) cachePut(conversation.id, { fingerprint, reply });
  return { reply, checked: true };
}

/**
 * Share one timeline read between concurrent polls of the same conversation. A read older
 * than the answer's own budget is not reused: the previous poll already gave up on it, and
 * reusing a stuck read would keep the conversation unchecked forever.
 */
function sharedLoad(
  agents: Agents,
  conversation: HistoryConversation,
  useCache: boolean,
  now: () => number,
  reuseMs: number,
): PendingRead {
  const existing = inflight.get(conversation.id);
  if (existing && !existing.abandoned && now() - existing.startedAt <= reuseMs) return existing;
  if (existing) inflight.delete(conversation.id);
  const pending: PendingRead = {
    conversationId: conversation.id,
    startedAt: now(),
    abandoned: false,
    promise: Promise.resolve({ reply: null, checked: false }),
  };
  pending.promise = loadConversation(agents, conversation, useCache, pending)
    .finally(() => {
      if (inflight.get(conversation.id) === pending) inflight.delete(conversation.id);
    });
  inflight.set(conversation.id, pending);
  return pending;
}

/** The answer stopped waiting for this read: drop it from the share map and bar its cache write. */
function abandonRead(pending: PendingRead): void {
  pending.abandoned = true;
  if (inflight.get(pending.conversationId) === pending) inflight.delete(pending.conversationId);
}

/**
 * Race one read against the answer's deadline. `null` means the deadline won; the read keeps
 * running in the background and may still settle (or fill the cache), but this answer does
 * not wait for it.
 */
function withinDeadline<T>(promise: Promise<T>, deadline: number, now: () => number): Promise<T | null> {
  const remaining = Math.max(0, deadline - now());
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, remaining);
    promise.then(
      value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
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
    server.handle(historyUnansweredRpc, async (_input, context): Promise<UnansweredQuestionsResult> => {
      rememberPaseo(context.paseo);
      const agents = context.paseo?.agents;
      if (!agents || typeof agents.ref !== "function") {
        return { rows: [], unchecked: [], directoryPartial: false, unsupported: true, readMs: 0 };
      }
      const started = now();
      const budgetMs = options.budgetMs ?? UNANSWERED_BUDGET_MS;
      const deadline = started + budgetMs;
      // The directory listing is part of the answer's ceiling too. If it loses the race, the
      // candidate list is unknown, which the screen already reports as a partial directory.
      const listed = await withinDeadline(listHistoryConversations(context.paseo), deadline, now);
      if (listed === null) {
        return {
          rows: [],
          unchecked: [],
          directoryPartial: true,
          unsupported: false,
          readMs: Math.max(0, now() - started),
        };
      }
      const { conversations, directoryPartial } = listed;
      const candidates = conversations
        .filter(conversation => unansweredDirectoryCandidate({
          activityAt: conversation.activityAt ?? conversation.lastActiveAt,
          archivedAt: conversation.archivedAt,
          status: conversation.status,
        }, started))
        .sort((left, right) => (conversationActivity(right) - conversationActivity(left))
          || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
      const rows: UnansweredQuestionRow[] = [];
      const unchecked: UnansweredConversation[] = [];
      for (let index = 0; index < candidates.length; index += 1) {
        const conversation = candidates[index]!;
        if (now() >= deadline) {
          for (const rest of candidates.slice(index)) {
            unchecked.push({ agentId: rest.id, title: rest.title ?? null });
          }
          break;
        }
        const pending = sharedLoad(agents, conversation, useCache, now, budgetMs);
        let loaded: Loaded | null;
        try {
          loaded = await withinDeadline(pending.promise, deadline, now);
        } catch {
          loaded = null;
        }
        if (loaded === null) {
          // The deadline won: this read must not be reused by the next poll, and a late
          // settle must not write a cache entry this answer could not vouch for.
          abandonRead(pending);
        }
        if (loaded === null || !loaded.checked) {
          unchecked.push({ agentId: conversation.id, title: conversation.title ?? null });
          continue;
        }
        if (!loaded.reply) continue;
        rows.push({
          agentId: conversation.id,
          title: conversation.title ?? null,
          askedAt: loaded.reply.at,
          questionCount: loaded.reply.questionCount,
          firstQuestionTitle: loaded.reply.firstQuestionTitle,
        });
      }
      return {
        rows: sortUnansweredRows(rows),
        unchecked,
        directoryPartial,
        unsupported: false,
        readMs: Math.max(0, now() - started),
      };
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

function defaultLog(message: string, error?: unknown): void {
  try {
    console.warn(`[clear-chat] ${message}`, error ?? "");
  } catch {
    // Logging must never take the plugin down.
  }
}
