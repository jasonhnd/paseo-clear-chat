import { useCallback, useSyncExternalStore } from "react";
import { classifyUserMessage, isEmptyMessageText } from "../shared/user-message-kind";

/**
 * What led to an answer card, read from the same timeline page as the reply.
 *
 * The card shows two lines above the question:
 *
 * 1. "Your last message: …" — the last message the person sent before this reply. A
 *    user-side row that `shared/user-message-kind.ts` classifies as machine text never
 *    becomes the question, and neither does a blank one. The text is kept truncated to
 *    `ASKED_MAX_CHARS` code points; the collapsed line is the shorter preview.
 * 2. "This turn: …" — facts a reader can check without a model: how many `tool_call` rows
 *    the turn contains, how many distinct files their details name (`edit` or `write` with
 *    a non-empty `filePath`; nothing else counts), and the first non-empty line of a
 *    `plan` detail. A turn with no tool calls has no second line.
 *
 * A turn starts at a human user message. Entries before the first human user message in the
 * page belong to a turn whose start the page does not carry (the pill reads only the tail
 * page), so no context is recorded for a reply there: the card shows nothing rather than a
 * count that cannot be checked. Machine messages neither start a turn nor reset its stats.
 *
 * Counts describe the page, not the whole conversation: a turn longer than the page starts
 * where the page starts and is therefore not recorded. A sub-agent's inner actions are not
 * separate `tool_call` rows and are not counted. Nothing here calls a model or judges what
 * the tools did.
 *
 * The store is bounded twice: per conversation and across all conversations. A feed that
 * stops removes its conversation's entries, so a conversation that is no longer visible
 * does not keep text in memory.
 */

export interface CardTurnContext {
  /** The last message the person sent before this reply, as typed (unwrapped). */
  asked: string;
  /** `tool_call` rows between that message and this reply. */
  toolCalls: number;
  /** Distinct files an edit/write detail named; null when none could be recognized. */
  files: number | null;
  /** First non-empty line of a plan detail in this turn, or null. */
  plan: string | null;
}

/** One row the scan needs; the feed maps timeline entries onto this shape. */
export interface ContextEntry {
  at: number;
  type: string;
  text?: string;
  detail?: { type?: string; filePath?: string; text?: string } | null;
}

export const ASKED_PREVIEW_CHARS = 120;
/** Longest asked text kept for the expandable line, in code points. */
export const ASKED_MAX_CHARS = 4_000;
const CONTEXTS_PER_AGENT = 50;
/** Entries kept across every conversation; the oldest are dropped first. */
export const CONTEXT_TOTAL_LIMIT = 500;

/** The first non-empty line of a block of text, trimmed. */
export function firstLine(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

/**
 * One display line for the asked message: runs of whitespace (including no-break spaces)
 * collapse to one space, and a message longer than `maxChars` is cut and ends with an
 * ellipsis. Counting code points keeps a surrogate pair or an emoji whole.
 */
export function previewAsked(text: string, maxChars: number = ASKED_PREVIEW_CHARS): { line: string; truncated: boolean } {
  const line = text.replace(/[\s\u00a0]+/g, " ").trim();
  const points = Array.from(line);
  if (points.length <= maxChars) return { line, truncated: false };
  return { line: `${points.slice(0, maxChars).join("").trimEnd()}…`, truncated: true };
}

/** The longest asked text the store keeps; the expanded line shows at most this much. */
export function storeAsked(text: string, maxChars: number = ASKED_MAX_CHARS): string {
  const points = Array.from(text);
  return points.length <= maxChars ? text : points.slice(0, maxChars).join("");
}

function contextFor(turn: { asked: string; toolCalls: number; files: Set<string>; plan: string | null }): CardTurnContext {
  return {
    asked: turn.asked,
    toolCalls: turn.toolCalls,
    files: turn.files.size > 0 ? turn.files.size : null,
    plan: turn.plan,
  };
}

/**
 * Scans timeline rows in order and returns one context per assistant row. Rows before the
 * first human user message are ignored. A later assistant row in the same turn gets the same
 * counts; cards only exist for rows the answer feed publishes.
 */
export function buildCardContexts(entries: readonly ContextEntry[]): Map<number, CardTurnContext> {
  const contexts = new Map<number, CardTurnContext>();
  const ordered = [...entries].sort((a, b) => a.at - b.at);
  let turn: { asked: string; toolCalls: number; files: Set<string>; plan: string | null } | null = null;
  for (const entry of ordered) {
    if (entry.type === "user_message") {
      const text = entry.text ?? "";
      if (isEmptyMessageText(text)) continue;
      const message = classifyUserMessage(text);
      if (message.kind !== "human" || isEmptyMessageText(message.text)) continue;
      turn = { asked: storeAsked(message.text), toolCalls: 0, files: new Set(), plan: null };
      continue;
    }
    if (!turn) continue;
    if (entry.type === "tool_call") {
      turn.toolCalls += 1;
      const detail = entry.detail;
      if ((detail?.type === "edit" || detail?.type === "write") && detail.filePath?.trim()) {
        turn.files.add(detail.filePath.trim());
      } else if (detail?.type === "plan" && detail.text) {
        const line = firstLine(detail.text);
        if (line && !turn.plan) turn.plan = line;
      }
    } else if (entry.type === "assistant_message") {
      contexts.set(entry.at, contextFor(turn));
    }
  }
  return contexts;
}

const contexts = new Map<string, Map<number, CardTurnContext>>();
const listeners = new Set<() => void>();

function sameContext(a: CardTurnContext, b: CardTurnContext): boolean {
  return a.asked === b.asked && a.toolCalls === b.toolCalls && a.files === b.files && a.plan === b.plan;
}

/**
 * Merges one page's contexts. An unchanged context keeps its object identity:
 * `useSyncExternalStore` compares snapshots by identity. A page that starts mid-turn never
 * erases a context an earlier page already proved.
 */
export function publishCardContexts(agentId: string, incoming: ReadonlyMap<number, CardTurnContext>): void {
  if (incoming.size === 0) return;
  let stored = contexts.get(agentId);
  if (!stored) contexts.set(agentId, stored = new Map());
  let changed = false;
  for (const [at, context] of incoming) {
    const previous = stored.get(at);
    if (previous && sameContext(previous, context)) continue;
    stored.set(at, context);
    changed = true;
  }
  if (!changed) return;
  if (stored.size > CONTEXTS_PER_AGENT) {
    const times = [...stored.keys()].sort((a, b) => a - b);
    for (const at of times.slice(0, stored.size - CONTEXTS_PER_AGENT)) stored.delete(at);
  }
  pruneContexts();
  for (const listener of listeners) {
    try { listener(); } catch { /* One subscriber must not block the rest. */ }
  }
}

/** Drops the oldest entries across all conversations once the total cap is exceeded. */
function pruneContexts(): void {
  let total = 0;
  for (const stored of contexts.values()) total += stored.size;
  if (total <= CONTEXT_TOTAL_LIMIT) return;
  const entries: { agentId: string; at: number }[] = [];
  for (const [agentId, stored] of contexts) {
    for (const at of stored.keys()) entries.push({ agentId, at });
  }
  entries.sort((left, right) => left.at - right.at);
  for (const entry of entries.slice(0, total - CONTEXT_TOTAL_LIMIT)) {
    const stored = contexts.get(entry.agentId);
    stored?.delete(entry.at);
    if (stored && stored.size === 0) contexts.delete(entry.agentId);
  }
}

/** A conversation is no longer on screen: its context text is not kept in memory. */
export function clearCardContexts(agentId: string): void {
  if (contexts.delete(agentId)) {
    for (const listener of listeners) {
      try { listener(); } catch { /* One subscriber must not block the rest. */ }
    }
  }
}

export function getCardContext(agentId: string, at: number): CardTurnContext | null {
  return contexts.get(agentId)?.get(at) ?? null;
}

export function subscribeCardContexts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useCardContext(agentId: string, at: number | null | undefined): CardTurnContext | null {
  const read = useCallback(() => at == null ? null : getCardContext(agentId, at), [agentId, at]);
  return useSyncExternalStore(subscribeCardContexts, read, read);
}
