import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import type { DecisionRecord } from "./decision-ledger";
import { historyDecisionSchema, type HistoryDecision } from "./history-rpc";

/**
 * The search contract for the "What I said" screen.
 *
 * The daemon does the searching: the client sends a query and the reader's zone, and gets at
 * most `SEARCH_RESULT_LIMIT` hits, newest first, plus the full match count so the screen can
 * say how many there are. The archive's month files and the conversations Hermes still has
 * are both searched on the daemon; no message text crosses the plugin boundary for the
 * search itself.
 *
 * Matching is literal: the query is folded with NFKC and lower case and then looked up as a
 * substring. It is never compiled into a regular expression, so punctuation, `*`, `(` and
 * `.` are ordinary characters. The fold keeps a map back to the original text so a snippet
 * can highlight the original characters (a full-width letter or a ligature has a different
 * length after NFKC).
 */

/** The shortest query the screen sends. One character matches almost everything. */
export const SEARCH_MIN_CHARS = 2;
/** How many hits an answer may carry; the full count still says what was left out. */
export const SEARCH_RESULT_LIMIT = 200;
/** How long the screen waits after the last keystroke before it asks. */
export const SEARCH_DEBOUNCE_MS = 250;

const monthSchema = z.string().regex(/^\d{4}-\d{2}$/);

export const historySearchInputSchema = z.object({
  query: z.string().min(1).max(200),
  timeZone: z.string().min(1).max(64),
});

/** One hit: a message, or a decision whose question title or chosen option matched. */
export const historySearchHitSchema = z.object({
  kind: z.enum(["message", "decision"]),
  agentId: z.string(),
  /** Milliseconds since the epoch of the person's message. */
  at: z.number().finite(),
  /** The conversation's title at read time; null when the directory no longer has it. */
  title: z.string().nullable(),
  /** The person's message, as it was sent; copy and quote need the whole text. */
  text: z.string(),
  /** The matched field with a little text around it. */
  snippet: z.string(),
  /** Where the match starts inside `snippet`, in UTF-16 units of the original text. */
  matchStart: z.number().int().nonnegative(),
  /** How many UTF-16 units of the original text the match covers. */
  matchLength: z.number().int().positive(),
  /** Present for a decision hit, so the screen can draw the decision's own fields. */
  decision: historyDecisionSchema.optional(),
});

export const historySearchResultSchema = z.object({
  /** Every match, including the ones beyond `results`. */
  total: z.number().int().nonnegative(),
  /** Newest first, at most `SEARCH_RESULT_LIMIT`. */
  results: z.array(historySearchHitSchema).max(SEARCH_RESULT_LIMIT),
  truncated: z.boolean(),
  /** Archive months that could not be read; the rest of the answer is still usable. */
  unreadableMonths: z.array(monthSchema),
  /** The archive directory or one of its files failed for a reason no month names. */
  archiveError: z.boolean(),
  /** Time the in-memory match and sort took on the daemon. */
  searchMs: z.number().nonnegative(),
});

export const historySearchRpc = defineRpc({
  name: "history.search",
  input: historySearchInputSchema,
  output: historySearchResultSchema,
});

export type HistorySearchInput = z.output<typeof historySearchInputSchema>;
export type HistorySearchHit = z.output<typeof historySearchHitSchema>;
export type HistorySearchResult = z.output<typeof historySearchResultSchema>;

/** How many characters the query holds after trimming; a surrogate pair counts once. */
export function searchQueryLength(query: string): number {
  return [...query.trim()].length;
}

/** The query as it is compared: NFKC, lower case, outer whitespace dropped. */
export function foldSearchQuery(query: string): string {
  return query.trim().normalize("NFKC").toLowerCase();
}

/**
 * Folded text plus a map from every folded UTF-16 unit back to the original range it came
 * from. NFKC can lengthen one character (`ﬁ` becomes `fi`) or shorten a sequence, so the
 * folded offsets cannot be used on the original string directly.
 */
export interface FoldedSearchText {
  value: string;
  /** For each folded unit, the original index its character starts at. */
  starts: number[];
  /** For each folded unit, the original index its character ends at. */
  ends: number[];
}

/** Fold text one code point at a time, keeping the original ranges. */
export function foldSearchText(text: string): FoldedSearchText {
  let value = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let index = 0;
  while (index < text.length) {
    const code = text.codePointAt(index) ?? 0;
    const width = code > 0xffff ? 2 : 1;
    const folded = text.slice(index, index + width).normalize("NFKC").toLowerCase();
    for (let unit = 0; unit < folded.length; unit += 1) {
      value += folded[unit];
      starts.push(index);
      ends.push(index + width);
    }
    index += width;
  }
  return { value, starts, ends };
}

/** The original range of the first literal occurrence, or null. */
export function findSearchMatch(
  text: string,
  foldedQuery: string,
): { start: number; end: number } | null {
  if (!foldedQuery) return null;
  const folded = foldSearchText(text);
  const index = folded.value.indexOf(foldedQuery);
  if (index < 0) return null;
  const start = folded.starts[index];
  const end = folded.ends[index + foldedQuery.length - 1];
  if (start === undefined || end === undefined) return null;
  return { start, end };
}

/** True when the folded query occurs anywhere in the text. */
export function textMatches(text: string, foldedQuery: string): boolean {
  if (!foldedQuery) return false;
  return foldSearchText(text).value.includes(foldedQuery);
}

const CONTEXT_BEFORE = 30;
const CONTEXT_AFTER = 60;
const ELLIPSIS = "…";

/**
 * The text around the first match, with the match's range inside the snippet. Both ends
 * stay on code-point boundaries so a snippet never splits a surrogate pair.
 */
export function searchSnippet(
  text: string,
  foldedQuery: string,
): { snippet: string; matchStart: number; matchLength: number } | null {
  const match = findSearchMatch(text, foldedQuery);
  if (!match) return null;
  let from = Math.max(0, match.start - CONTEXT_BEFORE);
  let until = Math.min(text.length, match.end + CONTEXT_AFTER);
  if (from > 0 && isLowSurrogate(text.charCodeAt(from))) from -= 1;
  if (until < text.length && isLowSurrogate(text.charCodeAt(until))) until += 1;
  const prefix = from > 0 ? ELLIPSIS : "";
  const suffix = until < text.length ? ELLIPSIS : "";
  return {
    snippet: prefix + text.slice(from, until) + suffix,
    matchStart: match.start - from + prefix.length,
    matchLength: match.end - match.start,
  };
}

function isLowSurrogate(unit: number): boolean {
  return unit >= 0xdc00 && unit <= 0xdfff;
}

/** One message the search may return, already resolved to its conversation title. */
export interface SearchMessageSource {
  agentId: string;
  at: number;
  text: string;
}

/** A decision as the archive stores it, with the title the directory knows today. */
export interface SearchDecisionSource extends DecisionRecord {
  title: string | null;
}

interface RankedHit {
  hit: HistorySearchHit;
  decisionQuestion: number;
}

/**
 * Match every message and decision against the query, newest first, and cut the answer at
 * `limit`. The count stays the full one, so the screen can say how many were found.
 */
export function searchHistoryRecords(
  messages: readonly SearchMessageSource[],
  decisions: readonly SearchDecisionSource[],
  titles: ReadonlyMap<string, string | null>,
  query: string,
  limit: number = SEARCH_RESULT_LIMIT,
): { total: number; results: HistorySearchHit[]; truncated: boolean } {
  const foldedQuery = foldSearchQuery(query);
  if ([...foldedQuery].length < SEARCH_MIN_CHARS) {
    return { total: 0, results: [], truncated: false };
  }
  const hits: RankedHit[] = [];
  // A decision and its message are the same utterance. When the decision matched, the
  // decision card is the richer hit, so the plain message row is left out.
  const decisionUtterances = new Set<string>();
  for (const decision of decisions) {
    // Only the two fields the task names: the question title and the option's own text.
    let matched: { snippet: string; matchStart: number; matchLength: number } | null = null;
    for (const field of [decision.questionTitle, decision.optionText]) {
      if (!field) continue;
      matched = searchSnippet(field, foldedQuery);
      if (matched) break;
    }
    if (!matched) continue;
    const decisionHit = toHistoryDecision(decision);
    decisionUtterances.add(utteranceKey(decision.agentId, decision.at, decision.text));
    hits.push({
      decisionQuestion: decision.question,
      hit: {
        kind: "decision",
        agentId: decision.agentId,
        at: decision.at,
        title: titles.get(decision.agentId) ?? decision.title ?? null,
        text: decision.text,
        snippet: matched.snippet,
        matchStart: matched.matchStart,
        matchLength: matched.matchLength,
        decision: decisionHit,
      },
    });
  }
  const seenMessages = new Set<string>();
  for (const message of messages) {
    if (!message.text) continue;
    const key = utteranceKey(message.agentId, message.at, message.text);
    if (decisionUtterances.has(key) || seenMessages.has(key)) continue;
    const matched = searchSnippet(message.text, foldedQuery);
    if (!matched) continue;
    seenMessages.add(key);
    hits.push({
      decisionQuestion: 0,
      hit: {
        kind: "message",
        agentId: message.agentId,
        at: message.at,
        title: titles.get(message.agentId) ?? null,
        text: message.text,
        snippet: matched.snippet,
        matchStart: matched.matchStart,
        matchLength: matched.matchLength,
      },
    });
  }
  hits.sort(compareHits);
  const total = hits.length;
  const results = hits.slice(0, limit).map(entry => entry.hit);
  return { total, results, truncated: total > results.length };
}

function utteranceKey(agentId: string, at: number, text: string): string {
  return `${agentId}\u0000${at}\u0000${text}`;
}

function compareHits(left: RankedHit, right: RankedHit): number {
  if (left.hit.at !== right.hit.at) return right.hit.at - left.hit.at;
  if (left.hit.agentId !== right.hit.agentId) return left.hit.agentId < right.hit.agentId ? -1 : 1;
  if (left.decisionQuestion !== right.decisionQuestion) return left.decisionQuestion - right.decisionQuestion;
  if (left.hit.kind !== right.hit.kind) return left.hit.kind === "decision" ? -1 : 1;
  return left.hit.text < right.hit.text ? -1 : left.hit.text > right.hit.text ? 1 : 0;
}

function toHistoryDecision(record: DecisionRecord): HistoryDecision {
  return {
    at: record.at,
    agentId: record.agentId,
    title: record.title,
    question: record.question,
    questionTitle: record.questionTitle,
    letter: record.letter,
    optionText: record.optionText,
    note: record.note,
    source: record.source,
    unmatched: record.unmatched,
    text: record.text,
  };
}
