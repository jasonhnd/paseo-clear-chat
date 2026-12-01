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
  /** The reader's zone, used for the decision-backfill hint's day boundaries. */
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
  /**
   * For a decision hit: which of its two searched fields the snippet came from. Null for a
   * message hit. The screen uses it to avoid printing the matched title a second time.
   */
  matchedField: z.enum(["questionTitle", "optionText"]).nullable().default(null),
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
  /**
   * Some conversations the calendar reaches through their timeline were not searched to
   * their beginning: a failed read, a page budget, or the search deadline. The hits that
   * were read are still in the answer, and the screen says the search was not complete.
   */
  timelinePartial: z.boolean().default(false),
  /** The conversations whose older messages may be missing, newest activity first. */
  timelinePartialConversations: z.array(z.object({
    agentId: z.string(),
    title: z.string().nullable(),
  })).default([]),
  /** Archive months whose messages were stored as counts without text. */
  countOnlyMonths: z.array(monthSchema).default([]),
  /** The decision sweep still has older days to record; decision hits may be short. */
  decisionBackfillPending: z.boolean().default(false),
  /** Time the in-memory match and sort took on the daemon, excluding file and timeline reads. */
  matchMs: z.number().nonnegative().default(0),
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
 * from. NFKC composes across code points (a base and its combining mark, a half-width kana
 * and its voiced mark) and can lengthen one character (`ﬁ` becomes `fi`), so the folded
 * offsets cannot be used on the original string directly.
 */
export interface FoldedSearchText {
  value: string;
  /** For each folded unit, the original index its cluster starts at. */
  starts: number[];
  /** For each folded unit, the original index its cluster ends at. */
  ends: number[];
}

const MARK = /\p{M}/u;
const LETTER = /\p{L}/u;
const KANA = /[\u3040-\u30ff\u31f0-\u31ff\uff66-\uff9d]/u;
const HANGUL_JAMO = /[\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff]/u;
const HANGUL_SYLLABLE = /[\uac00-\ud7a3]/u;
const HALF_WIDTH_VOICED = new Set(["\uff9e", "\uff9f"]);
/** Text whose fold needs composition-aware clusters; everything else folds per code point. */
const NEEDS_CLUSTER = /[\p{M}\uff9e\uff9f\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff\u03a3]/u;

function isMark(char: string): boolean {
  return char.length > 0 && MARK.test(char);
}

function isLetter(char: string | undefined): boolean {
  return char !== undefined && char.length > 0 && LETTER.test(char);
}

/** Fold one code point at a time. Equal to whole-string NFKC when no cluster rule applies. */
function foldCodePoints(text: string): FoldedSearchText {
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

/**
 * Split text into the clusters NFKC may compose: a base character plus every following
 * combining mark, a half-width kana plus its voiced sound mark, and a run of Hangul jamo
 * (including a trailing consonant after a composed syllable). A cluster is the smallest
 * range that can be folded as a whole, so folding cluster by cluster equals folding the
 * whole string while still keeping a map to the original text.
 */
function foldSearch(text: string, keepMap: boolean): FoldedSearchText {
  if (!NEEDS_CLUSTER.test(text)) return foldCodePoints(text);
  const clusters: Array<{ start: number; end: number; normalized: string; folded: string }> = [];
  let index = 0;
  let previous = "";
  while (index < text.length) {
    const code = text.codePointAt(index) ?? 0;
    const width = code > 0xffff ? 2 : 1;
    const char = text.slice(index, index + width);
    const attaches = clusters.length > 0 && (
      isMark(char)
      || (HALF_WIDTH_VOICED.has(char) && previous !== "" && KANA.test(previous))
      || (HANGUL_JAMO.test(char) && previous !== ""
        && (HANGUL_JAMO.test(previous) || HANGUL_SYLLABLE.test(previous)))
    );
    if (attaches) {
      clusters[clusters.length - 1]!.end = index + width;
    } else {
      clusters.push({ start: index, end: index + width, normalized: "", folded: "" });
    }
    previous = char;
    index += width;
  }
  for (const cluster of clusters) {
    cluster.normalized = text.slice(cluster.start, cluster.end).normalize("NFKC");
    cluster.folded = cluster.normalized.toLowerCase();
  }
  // A capital Σ at the end of a word lowercases to ς; a lowercase σ stays σ. Only the
  // original capital gets that contextual rule.
  for (let position = 0; position < clusters.length; position += 1) {
    const cluster = clusters[position]!;
    if (cluster.normalized !== "Σ") continue;
    const next = clusters[position + 1]?.folded[0];
    if (!isLetter(next)) cluster.folded = "ς";
  }
  let value = "";
  const starts: number[] = [];
  const ends: number[] = [];
  for (const cluster of clusters) {
    if (keepMap) {
      for (let unit = 0; unit < cluster.folded.length; unit += 1) {
        starts.push(cluster.start);
        ends.push(cluster.end);
      }
    }
    value += cluster.folded;
  }
  return { value, starts, ends };
}

/** Fold text with the original range of every folded unit. Used only for snippets. */
export function foldSearchText(text: string): FoldedSearchText {
  return foldSearch(text, true);
}

/**
 * Fold text for the cheap pre-check. Whole-string NFKC is the authoritative spelling: it
 * composes across code points, and lowercasing the whole string applies the contextual
 * rules (such as a word-final sigma). No index arrays are allocated.
 */
export function foldSearchValue(text: string): string {
  if (!NEEDS_CLUSTER.test(text)) return text.normalize("NFKC").toLowerCase();
  return foldSearch(text, false).value;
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
  return foldSearchValue(text).includes(foldedQuery);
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
  kind: "message" | "decision";
  agentId: string;
  at: number;
  title: string | null;
  /** The person's message text, kept for copy and quote. */
  text: string;
  decision: HistoryDecision | null;
  matchedField: "questionTitle" | "optionText" | null;
  /** The field that matched: the message itself, or a decision's title or option. */
  matchedText: string;
  decisionQuestion: number;
}

/**
 * Incremental matcher for a search. Records are folded and matched as they arrive, so a
 * month-by-month archive scan never has to keep every record in memory. Only the best
 * `limit` hits are retained; `total` still counts every match.
 */
export interface SearchCollector {
  addMessage(message: SearchMessageSource): void;
  addDecision(decision: SearchDecisionSource): void;
  finish(): { total: number; results: HistorySearchHit[]; truncated: boolean; matchMs: number };
}

export function createSearchCollector(
  query: string,
  titles: ReadonlyMap<string, string | null>,
  limit: number = SEARCH_RESULT_LIMIT,
): SearchCollector {
  const foldedQuery = foldSearchQuery(query);
  const usable = [...foldedQuery].length >= SEARCH_MIN_CHARS;
  let total = 0;
  let matchTime = 0;
  const top: RankedHit[] = [];
  // One utterance can arrive as a message and as its decision, in either order. Both are
  // keyed by conversation, instant and text; a matched decision wins and the message row is
  // removed or suppressed, whichever the collector saw first.
  const decisionUtterances = new Set<string>();
  const messageUtterances = new Set<string>();

  /** Keeps the newest `limit` hits, sorted; a hit beyond that is counted, not stored. */
  function offer(entry: RankedHit): void {
    total += 1;
    if (limit <= 0) return;
    let low = 0;
    let high = top.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (compareHits(top[middle]!, entry) <= 0) low = middle + 1;
      else high = middle;
    }
    if (low >= limit) return;
    top.splice(low, 0, entry);
    if (top.length > limit) top.pop();
  }

  /** The decision arrived after its message: take back the message hit and its count. */
  function withdrawMessage(key: string): void {
    if (!messageUtterances.delete(key)) return;
    const index = top.findIndex(entry => entry.kind === "message"
      && utteranceKey(entry.agentId, entry.at) === key);
    if (index >= 0) top.splice(index, 1);
    total -= 1;
  }

  return {
    addDecision(decision) {
      if (!usable) return;
      const started = performance.now();
      try {
        // Only the two fields the task names: the question title and the option's own text.
        let matchedField: "questionTitle" | "optionText" | null = null;
        let matchedText = "";
        for (const field of ["questionTitle", "optionText"] as const) {
          const value = decision[field];
          if (!value) continue;
          if (!textMatches(value, foldedQuery)) continue;
          matchedField = field;
          matchedText = value;
          break;
        }
        if (matchedField === null) return;
        const key = utteranceKey(decision.agentId, decision.at);
        withdrawMessage(key);
        decisionUtterances.add(key);
        offer({
          kind: "decision",
          agentId: decision.agentId,
          at: decision.at,
          title: titles.get(decision.agentId) ?? decision.title ?? null,
          text: decision.text,
          decision: toHistoryDecision(decision),
          matchedField,
          matchedText,
          decisionQuestion: decision.question,
        });
      } finally {
        matchTime += performance.now() - started;
      }
    },
    addMessage(message) {
      if (!usable || !message.text) return;
      const started = performance.now();
      try {
        const key = utteranceKey(message.agentId, message.at);
        if (decisionUtterances.has(key) || messageUtterances.has(key)) return;
        if (!textMatches(message.text, foldedQuery)) return;
        messageUtterances.add(key);
        offer({
          kind: "message",
          agentId: message.agentId,
          at: message.at,
          title: titles.get(message.agentId) ?? null,
          text: message.text,
          decision: null,
          matchedField: null,
          matchedText: message.text,
          decisionQuestion: 0,
        });
      } finally {
        matchTime += performance.now() - started;
      }
    },
    finish() {
      const started = performance.now();
      const results: HistorySearchHit[] = [];
      for (const entry of top) {
        let matched = searchSnippet(entry.matchedText, foldedQuery);
        if (!matched) {
          // A counted hit must always have a row. If the snippet fold cannot place the
          // match, show the beginning of the text with the whole shown range highlighted.
          const snippet = entry.matchedText.slice(0, 120);
          matched = snippet.length > 0
            ? { snippet, matchStart: 0, matchLength: snippet.length }
            : null;
        }
        if (!matched) continue;
        results.push({
          kind: entry.kind,
          agentId: entry.agentId,
          at: entry.at,
          title: entry.title,
          text: entry.text,
          snippet: matched.snippet,
          matchStart: matched.matchStart,
          matchLength: matched.matchLength,
          matchedField: entry.matchedField,
          ...(entry.decision === null ? {} : { decision: entry.decision }),
        });
      }
      matchTime += performance.now() - started;
      return {
        total,
        results,
        truncated: total > results.length,
        matchMs: Math.round(matchTime),
      };
    },
  };
}

/**
 * The person's one message in one conversation. The archive's message identity is the
 * conversation and instant; its text can be edited between stores, so text is not part of
 * this key. Two distinct messages in the same conversation and millisecond would collapse,
 * which is rarer than the edited-text duplicate this prevents.
 */
function utteranceKey(agentId: string, at: number): string {
  return `${agentId}\u0000${at}`;
}

function compareHits(left: RankedHit, right: RankedHit): number {
  if (left.at !== right.at) return right.at - left.at;
  if (left.agentId !== right.agentId) return left.agentId < right.agentId ? -1 : 1;
  if (left.decisionQuestion !== right.decisionQuestion) return left.decisionQuestion - right.decisionQuestion;
  if (left.kind !== right.kind) return left.kind === "decision" ? -1 : 1;
  return left.text < right.text ? -1 : left.text > right.text ? 1 : 0;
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
