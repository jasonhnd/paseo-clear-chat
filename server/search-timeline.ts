import type { PaseoApi } from "@getpaseo/client";
import { classifyUserMessage, isEmptyMessageText } from "../shared/user-message-kind";
import { readTurns } from "./decision-scan";
import type { HistoryConversation } from "./history-reader";

/**
 * Reads the conversations the fast Hermes read could not cover, through their timelines.
 *
 * The day page already does this for one day: a conversation from another provider, or one
 * whose database the fast read skipped, is read from `agents.ref(id).timeline` and its rows
 * are shown beside the fast rows. Search must see the same messages, or a message the page
 * shows would answer "no matches".
 *
 * A full-history timeline read is unbounded, so this pass has a per-conversation page
 * budget and an overall deadline. Whatever it cannot reach is reported as `partial` with the
 * conversation's name; the screen then says which conversations were not searched fully
 * instead of presenting a short answer as final.
 *
 * Results are cached per conversation. A conversation whose `lastActiveAt` has not changed
 * is served from memory without touching its timeline; when it has changed, only the turns
 * newer than the newest cached message are read and appended. The cache is bounded; the
 * least recently used conversation is dropped first. A conversation that was not read to its
 * beginning stays marked partial, so a later search never presents its cached rows as whole.
 */

export interface TimelineSearchMessage {
  agentId: string;
  at: number;
  text: string;
}

export interface TimelinePartialConversation {
  agentId: string;
  title: string | null;
}

export interface TimelineSearchOptions {
  /** Timeline pages one conversation may take. */
  maxPages?: number;
  /** Milliseconds the whole pass may spend reading uncached conversations. */
  budgetMs?: number;
  now?: () => number;
  /** Tests turn the cache off when they need to observe every read. */
  cache?: boolean;
}

export interface TimelineSearchResult {
  messages: TimelineSearchMessage[];
  /** At least one conversation was not read to its beginning. */
  partial: boolean;
  /** The conversations whose older messages may be missing. */
  partialConversations: TimelinePartialConversation[];
  /** The host has no timeline API; the day page cannot show those rows either. */
  unsupported: boolean;
}

/** Pages one conversation may take in one search. */
export const SEARCH_TIMELINE_PAGES = 12;
/** The whole timeline pass gives up after this, so one slow conversation cannot hold search. */
export const SEARCH_TIMELINE_BUDGET_MS = 1500;
/** Conversations kept in memory; each holds the user messages read so far. */
export const SEARCH_TIMELINE_CACHE_LIMIT = 64;

interface CacheEntry {
  /** The conversation's `lastActiveAt` when this entry was read. */
  stamp: number;
  messages: TimelineSearchMessage[];
  partial: boolean;
  used: number;
}

const cache = new Map<string, CacheEntry>();
let useTick = 0;

/** Test hook: drop every cached conversation. */
export function clearTimelineSearchCache(): void {
  cache.clear();
  useTick = 0;
}

function cacheGet(agentId: string): CacheEntry | undefined {
  const entry = cache.get(agentId);
  if (entry) entry.used = ++useTick;
  return entry;
}

function cachePut(agentId: string, entry: CacheEntry): void {
  entry.used = ++useTick;
  cache.set(agentId, entry);
  if (cache.size <= SEARCH_TIMELINE_CACHE_LIMIT) return;
  let oldestId: string | null = null;
  let oldestUse = Number.POSITIVE_INFINITY;
  for (const [id, value] of cache) {
    if (value.used < oldestUse) {
      oldestUse = value.used;
      oldestId = id;
    }
  }
  if (oldestId !== null) cache.delete(oldestId);
}

function newestAt(messages: readonly TimelineSearchMessage[]): number {
  let newest = 0;
  for (const message of messages) if (message.at > newest) newest = message.at;
  return newest;
}

function humanMessages(
  agentId: string,
  turns: readonly { kind: string; at: number; text: string }[],
  after: number,
): TimelineSearchMessage[] {
  const messages: TimelineSearchMessage[] = [];
  for (const turn of turns) {
    if (turn.kind !== "user" || turn.at <= after) continue;
    const classified = classifyUserMessage(turn.text);
    if (classified.kind !== "human" || isEmptyMessageText(classified.text)) continue;
    messages.push({ agentId, at: turn.at, text: classified.text });
  }
  return messages;
}

function mergeMessages(
  older: readonly TimelineSearchMessage[],
  newer: readonly TimelineSearchMessage[],
): TimelineSearchMessage[] {
  const seen = new Set<string>();
  const merged: TimelineSearchMessage[] = [];
  for (const message of [...older, ...newer]) {
    const key = `${message.at}\u0000${message.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(message);
  }
  merged.sort((left, right) => left.at - right.at);
  return merged;
}

export async function collectTimelineSearchMessages(
  paseo: PaseoApi | null | undefined,
  conversations: readonly HistoryConversation[],
  options: TimelineSearchOptions = {},
): Promise<TimelineSearchResult> {
  const agents = paseo?.agents;
  if (!agents || typeof agents.ref !== "function") {
    // No timeline API: the day view cannot reach these conversations either, so search is
    // not missing anything the calendar can show.
    return { messages: [], partial: false, partialConversations: [], unsupported: true };
  }
  const now = options.now ?? Date.now;
  const deadline = now() + (options.budgetMs ?? SEARCH_TIMELINE_BUDGET_MS);
  const maxPages = options.maxPages ?? SEARCH_TIMELINE_PAGES;
  const useCache = options.cache !== false;
  // Recent activity first: if the deadline stops the pass, the conversations a person is
  // most likely to search are the ones already read.
  const ordered = [...conversations].sort((left, right) => right.lastActiveAt - left.lastActiveAt);
  const messages: TimelineSearchMessage[] = [];
  const partialConversations: TimelinePartialConversation[] = [];
  const partialIds = new Set<string>();
  let partial = false;
  const markPartial = (conversation: HistoryConversation): void => {
    partial = true;
    if (partialIds.has(conversation.id)) return;
    partialIds.add(conversation.id);
    partialConversations.push({ agentId: conversation.id, title: conversation.title ?? null });
  };

  for (const conversation of ordered) {
    const cached = useCache ? cacheGet(conversation.id) : undefined;
    // The conversation has not changed since its last read: its cached rows are the answer.
    if (cached && cached.stamp === conversation.lastActiveAt) {
      messages.push(...cached.messages);
      if (cached.partial) markPartial(conversation);
      continue;
    }
    if (now() >= deadline) {
      if (cached) messages.push(...cached.messages);
      markPartial(conversation);
      continue;
    }
    const from = cached ? newestAt(cached.messages) : 0;
    let read;
    try {
      read = await readTurns(agents, conversation.id, from, maxPages, deadline);
    } catch {
      // A failed read keeps the cached rows; the conversation is marked partial and named
      // in the notice. Logging every keystroke's failure would only fill the console.
      read = null;
    }
    if (!read) {
      // A failed read keeps the cached rows; the conversation is still marked partial.
      if (cached) messages.push(...cached.messages);
      markPartial(conversation);
      continue;
    }
    let entryMessages: TimelineSearchMessage[];
    let entryPartial: boolean;
    if (cached) {
      // Only turns newer than the newest cached message are added; older pages are kept.
      const added = humanMessages(conversation.id, read.turns, from);
      entryMessages = mergeMessages(cached.messages, added);
      entryPartial = cached.partial || !read.complete;
    } else {
      entryMessages = humanMessages(conversation.id, read.turns, 0);
      entryPartial = !read.complete;
    }
    if (useCache) {
      cachePut(conversation.id, {
        stamp: conversation.lastActiveAt,
        messages: entryMessages,
        partial: entryPartial,
        used: 0,
      });
    }
    messages.push(...entryMessages);
    if (entryPartial) markPartial(conversation);
  }
  return { messages, partial, partialConversations, unsupported: false };
}
