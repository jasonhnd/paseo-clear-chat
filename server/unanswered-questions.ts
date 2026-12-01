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
}

interface CacheEntry {
  fingerprint: Fingerprint;
  reply: ReturnType<typeof unansweredQuestionIn>;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<Loaded>>();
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
  if (!page || page.error || page.gap || page.staleCursor) {
    return { reply: null, checked: false };
  }
  const fingerprint = pageFingerprint(page);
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
  const reply = unansweredQuestionIn(pageEntries(page));
  if (useCache) cachePut(conversation.id, { fingerprint, reply });
  return { reply, checked: true };
}

function sharedLoad(agents: Agents, conversation: HistoryConversation, useCache: boolean): Promise<Loaded> {
  // Two polls started together share one timeline read for the same conversation, exactly as
  // the search timeline does.
  const pending = inflight.get(conversation.id);
  if (pending) return pending;
  const started = loadConversation(agents, conversation, useCache)
    .finally(() => inflight.delete(conversation.id));
  inflight.set(conversation.id, started);
  return started;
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
      const { conversations, directoryPartial } = await listHistoryConversations(context.paseo);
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
        // The budget is checked before a read starts; a read already under way is not cut off.
        if (now() >= deadline) {
          for (const rest of candidates.slice(index)) {
            unchecked.push({ agentId: rest.id, title: rest.title ?? null });
          }
          break;
        }
        const loaded = await sharedLoad(agents, conversation, useCache);
        if (!loaded.checked) {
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
