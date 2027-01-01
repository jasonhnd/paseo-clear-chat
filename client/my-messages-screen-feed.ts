import type { PaseoApi } from "@getpaseo/client";
import { localDateKey, startOfLocalDay, startOfNextLocalDay } from "../shared/local-day";
import { countTimelinePageRows, newTimelineRowBudget, timelineBudgetLeft } from "../shared/timeline-page-rows";
import { currentTimers, nowMs } from "./my-messages-clock";
import { classifyUserMessage } from "../shared/user-message-kind";

const DIRECTORY_PAGE_SIZE = 200;
const DIRECTORY_PAGE_LIMIT = 25;
const BASE_PAGES = 40;
const MAX_PAGES = 320;
const READ_RETRIES = 2;
const READ_RETRY_DELAY_MS = 250;
const CACHE_LIMIT = 1_000;
const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";

export interface Conversation {
  id: string;
  title: string | null;
  lastUserMessageAt: string;
  lastAt: number;
}

interface Message {
  at: number;
  seq: number;
  text: string;
}

export interface MyMessagesScreenRow extends Message {
  agentId: string;
  title: string | null;
}

export interface MyMessagesScreenSnapshot {
  day: string;
  status: "reading" | "ready" | "error";
  rows: readonly MyMessagesScreenRow[];
  conversations: number;
  progress: { done: number; total: number } | null;
  partial: readonly string[];
  failed: readonly string[];
  unavailable: readonly string[];
  directoryPartial: boolean;
}

export const emptyMessagesScreen: MyMessagesScreenSnapshot = {
  day: "", status: "reading", rows: [], conversations: 0, progress: null,
  partial: [], failed: [], unavailable: [], directoryPartial: false,
};

type Agents = PaseoApi["agents"];
type Timeline = ReturnType<Agents["ref"]>["timeline"];
type Cursor = NonNullable<Awaited<ReturnType<Timeline["refetch"]>>["startCursor"]>;
type Request = "refresh" | "retry" | "quiet";

/** A visible page reads again once the last read finished this long ago. */
export const SHOWN_VISIBLE_REFRESH_MS = 10_000;
/** A window that regains focus reads again once the last read finished this long ago. */
export const SHOWN_FOCUS_REFRESH_MS = 10_000;

export type ShownRefreshReason = "visible" | "focus";

interface ConversationRead {
  rows: readonly Message[];
  partial: boolean;
  failed: boolean;
  unavailable: boolean;
}

interface CacheEntry extends ConversationRead {
  day: string;
  lastUserMessageAt: string;
}

interface ScreenMount {
  hostId: string;
  agents: Agents;
  publish(state: MyMessagesScreenSnapshot): void;
}

interface Session extends ScreenMount {
  pending: Request | null;
  day: string;
  incompleteBudgets: Map<string, number>;
  /** A run is in flight; a quiet read must not start a second one. */
  reading: boolean;
  /** When the last run finished, on the feed's clock. */
  lastReadFinishedAt: number;
  /** How long that last run took, on the feed's clock. */
  lastReadDurationMs: number;
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Read the conversation directory, page by page. With `from` set, keep only conversations
 * whose last user message is on or after that instant and stop once a page has no such
 * candidate; without it, read every page so callers can look up titles and slow ids.
 */
async function listDirectory(agents: Agents, from: number | undefined, isOpen: () => boolean) {
  const byId = new Map<string, Conversation>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let directoryPartial = false;
  for (let page = 0; page < DIRECTORY_PAGE_LIMIT; page += 1) {
    // A listing its reader abandoned is short by construction: the pages it never asked for
    // are conversations it never saw, so the answer is never a complete directory.
    if (!isOpen()) {
      directoryPartial = true;
      break;
    }
    const result = await agents.list({
      filter: { includeArchived: true },
      sort: [{ key: "updated_at", direction: "desc" }],
      page: cursor === undefined ? { limit: DIRECTORY_PAGE_SIZE } : { limit: DIRECTORY_PAGE_SIZE, cursor },
    });
    let hasCandidate = false;
    for (const { agent: { id, title, updatedAt, lastUserMessageAt, labels } } of result.entries) {
      const lastAt = Date.parse(lastUserMessageAt ?? "");
      // The host updates these timestamps separately, so either can reach midnight first.
      if (from === undefined || !(Date.parse(updatedAt) < from && (!lastUserMessageAt || lastAt < from))) hasCandidate = true;
      if (!lastUserMessageAt || !(lastAt >= (from ?? Number.NEGATIVE_INFINITY)) || labels?.[PARENT_AGENT_ID_LABEL]?.trim()) continue;
      const previous = byId.get(id);
      if (!previous || lastAt >= previous.lastAt) byId.set(id, { id, title, lastUserMessageAt, lastAt });
    }
    if (!result.pageInfo.hasMore || (from !== undefined && !hasCandidate)) break;
    if (page + 1 === DIRECTORY_PAGE_LIMIT) {
      directoryPartial = true;
      break;
    }
    const next = result.pageInfo.nextCursor;
    if (!next || seenCursors.has(next)) throw new Error("Conversation directory returned an invalid cursor");
    seenCursors.add(next);
    cursor = next;
  }
  const conversations = [...byId.values()].sort((a, b) => b.lastAt - a.lastAt || compareIds(a.id, b.id));
  return { conversations, directoryPartial };
}

export function listConversations(agents: Agents, from: number, isOpen: () => boolean) {
  return listDirectory(agents, from, isOpen);
}

/** The whole directory: titles for any row and the metadata slow conversations need. */
export function listAllConversations(agents: Agents, isOpen: () => boolean) {
  return listDirectory(agents, undefined, isOpen);
}

/**
 * Read one conversation's timeline for a local day, newest page first.
 *
 * A page that cannot be read stops the walk and keeps the rows earlier pages already proved:
 * the result is marked `failed` so callers still count those rows, mark the day as possibly
 * incomplete and read the conversation again next time. The unread pages are never treated
 * as empty, and a partial result is never called unavailable.
 */
export async function readConversation(
  agents: Agents, agent: Conversation, from: number, until: number, budget: number, isOpen: () => boolean,
): Promise<ConversationRead | null> {
  const { timeline } = agents.ref(agent.id);
  const rows = new Map<number, Message>();
  let sawUserMessage = false;
  let cursor: Cursor | undefined;
  const rowBudget = newTimelineRowBudget();
  const stopped = (): ConversationRead => ({
    rows: [...rows.values()], partial: false, failed: true, unavailable: false,
  });
  for (let pages = 1; isOpen(); pages += 1) {
    let page;
    try {
      page = await timeline.refetch(cursor
        ? { direction: "before", cursor, projection: "projected" }
        : { direction: "tail", projection: "projected" });
    } catch {
      return stopped();
    }
    if (page.error || page.gap || page.staleCursor) return stopped();
    countTimelinePageRows(rowBudget, page);
    let crossedMidnight = false;
    for (const { item, timestamp, seqStart } of page.entries) {
      const at = Date.parse(timestamp);
      if (at < from) crossedMidnight = true;
      if (!(at >= from && at < until) || item.type !== "user_message") continue;
      sawUserMessage = true;
      const classified = classifyUserMessage(item.text);
      if (classified.kind === "human") rows.set(seqStart, { at, seq: seqStart, text: classified.text });
    }
    const partial = page.hasOlder && !crossedMidnight;
    if (!partial || !timelineBudgetLeft(rowBudget, budget, pages)) {
      // Machine prompts also confirm that the host could read today's history.
      const unavailable = !partial && !sawUserMessage && agent.lastAt >= from && agent.lastAt < until;
      return { rows: [...rows.values()], partial, failed: false, unavailable };
    }
    const next = page.startCursor;
    if (!next || (cursor && next.epoch === cursor.epoch && next.seq >= cursor.seq)) {
      return stopped();
    }
    cursor = next;
  }
  return null;
}

export async function readWithRetries(
  read: () => ReturnType<typeof readConversation>, isOpen: () => boolean, waitToRetry: () => Promise<void>,
) {
  let best: ConversationRead | null = null;
  for (let attempt = 0; attempt <= READ_RETRIES && isOpen(); attempt += 1) {
    try {
      const result = await read();
      if (result && result.failed) {
        // Keep the attempt that read the most rows, and retry from the tail while attempts remain.
        if (!best || result.rows.length >= best.rows.length) best = result;
        if (attempt < READ_RETRIES && isOpen()) await waitToRetry();
        continue;
      }
      return result;
    } catch {
      // Restart at the tail so a stale cursor never carries over to the next attempt.
      if (attempt < READ_RETRIES && isOpen()) await waitToRetry();
    }
  }
  return best;
}

/** The plugin owns the cache and queue, even when the screen unmounts and remounts. */
export function createMyMessagesScreenFeed(now: () => number = nowMs) {
  const cache = new Map<string, CacheEntry>();
  let cacheHost: string | null = null;
  let active: Session | null = null;
  let running: Promise<void> | null = null;
  let cancelReadDelay: (() => void) | null = null;
  let stopped = false;

  function waitToRetry(): Promise<void> {
    const timers = currentTimers();
    return new Promise(resolve => {
      const finish = () => {
        cancelReadDelay = null;
        resolve();
      };
      const timer = timers.set(finish, READ_RETRY_DELAY_MS);
      cancelReadDelay = () => {
        timers.clear(timer);
        finish();
      };
    });
  }

  function closeActiveSession() {
    active = null;
    cancelReadDelay?.();
  }

  async function run(session: Session, mode: Request): Promise<void> {
    const isOpen = () => active === session;
    const quiet = mode === "quiet";
    const startedAt = now();
    session.reading = true;
    try {
      await runOnce(session, mode, isOpen, quiet);
    } finally {
      session.reading = false;
      session.lastReadFinishedAt = now();
      session.lastReadDurationMs = Math.max(0, session.lastReadFinishedAt - startedAt);
    }
  }

  async function runOnce(session: Session, mode: Request, isOpen: () => boolean, quiet: boolean): Promise<void> {
    const startedAt = now();
    const day = localDateKey(startedAt);
    const from = startOfLocalDay(startedAt);
    const until = startOfNextLocalDay(startedAt);
    if (cacheHost !== session.hostId) {
      cache.clear();
      cacheHost = session.hostId;
    }
    for (const [id, entry] of cache) {
      if (entry.day !== day) cache.delete(id);
    }
    if (session.day !== day) {
      session.day = day;
      session.incompleteBudgets.clear();
    }
    let state = { ...emptyMessagesScreen, day };
    if (!quiet) session.publish(state);

    let directory;
    try {
      directory = await listConversations(session.agents, from, isOpen);
    } catch {
      // A quiet read that fails keeps the list already on screen.
      if (quiet) return;
      if (isOpen()) session.publish({ ...state, status: "error" });
      return;
    }
    if (!isOpen()) return;
    const { conversations, directoryPartial } = directory;
    const total = conversations.length;
    state = { ...state, progress: { done: 0, total }, directoryPartial };
    if (!quiet) session.publish(state);

    const previousBudgets = session.incompleteBudgets;
    session.incompleteBudgets = new Map();
    for (const [index, agent] of conversations.entries()) {
      if (!isOpen()) return;
      const previousBudget = previousBudgets.get(agent.id);
      const budget = previousBudget === undefined ? BASE_PAGES
        : mode === "retry" ? Math.min(previousBudget * 2, MAX_PAGES) : previousBudget;
      const cached = cache.get(agent.id);
      let entry: CacheEntry | null;
      if (cached && !cached.partial && !cached.failed && cached.lastUserMessageAt === agent.lastUserMessageAt) {
        entry = cached;
      } else {
        const result = await readWithRetries(
          () => readConversation(session.agents, agent, from, until, budget, isOpen),
          isOpen,
          waitToRetry,
        );
        if (!isOpen()) return;
        entry = result && { ...result, day, lastUserMessageAt: agent.lastUserMessageAt };
        // Insertion order tracks actual reads, so a cache hit does not postpone eviction.
        cache.delete(agent.id);
        if (entry && !entry.unavailable && !entry.failed) cache.set(agent.id, entry);
        if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
      }
      if (!entry || entry.partial || entry.failed) session.incompleteBudgets.set(agent.id, budget);
      const rows = entry?.rows.length
        ? [...state.rows, ...entry.rows.map(row => ({ ...row, agentId: agent.id, title: agent.title }))]
          .sort((a, b) => b.at - a.at || b.seq - a.seq || compareIds(a.agentId, b.agentId))
        : state.rows;
      state = {
        ...state,
        rows,
        conversations: state.conversations + (entry?.rows.length ? 1 : 0),
        progress: { done: index + 1, total },
        partial: entry?.partial ? [...state.partial, agent.id] : state.partial,
        failed: !entry || entry.failed ? [...state.failed, agent.id] : state.failed,
        unavailable: entry?.unavailable ? [...state.unavailable, agent.id] : state.unavailable,
      };
      if (!quiet) session.publish(state);
    }
    if (!isOpen()) return;
    // A quiet read that met failures keeps the list already on screen instead of replacing
    // it with a partial one; the next trigger reads again.
    if (quiet && state.failed.length > 0) return;
    session.publish({ ...state, status: "ready" });
  }

  function request(session: Session, mode: Request): Promise<void> {
    if (active !== session) return Promise.resolve();
    if (mode === "quiet") {
      if (session.pending === null) session.pending = "quiet";
    } else if (mode === "retry") {
      session.pending = mode;
    } else if (session.pending === null || session.pending === "quiet") {
      session.pending = mode;
    }
    // A single drain owns the lock until the last in-flight request settles.
    running ??= Promise.resolve().then(async () => {
      try {
        while (active?.pending) {
          const session = active;
          const mode = active.pending;
          session.pending = null;
          await run(session, mode);
        }
      } finally {
        running = null;
      }
    });
    return running;
  }

  return {
    mount(input: ScreenMount) {
      const session: Session = {
        ...input, pending: null, day: "", incompleteBudgets: new Map(), reading: false, lastReadFinishedAt: -Infinity,
        lastReadDurationMs: 0,
      };
      if (!stopped) {
        closeActiveSession();
        active = session;
      }
      return {
        ready: request(session, "refresh"),
        refresh: () => request(session, "refresh"),
        retry: () => request(session, "retry"),
        refreshIfStale(reason: ShownRefreshReason) {
          if (active !== session || session.reading || session.pending !== null) return;
          const gap = now() - session.lastReadFinishedAt;
          if (gap < (reason === "focus" ? SHOWN_FOCUS_REFRESH_MS : SHOWN_VISIBLE_REFRESH_MS)) return;
          void request(session, "quiet");
        },
        /** One quiet read asked for by the activity stream; never stacks behind a read. */
        quietRefreshNow(): Promise<void> {
          if (active !== session) return Promise.resolve();
          if (session.reading || session.pending !== null) return Promise.resolve();
          return request(session, "quiet");
        },
        /** A read of any kind is queued or in flight. */
        isReading(): boolean {
          return active === session && (session.reading || session.pending !== null);
        },
        lastRead(): { finishedAt: number; durationMs: number } {
          return { finishedAt: session.lastReadFinishedAt, durationMs: session.lastReadDurationMs };
        },
        stop() { if (active === session) closeActiveSession(); },
      };
    },
    stop() {
      stopped = true;
      closeActiveSession();
      cache.clear();
    },
  };
}
