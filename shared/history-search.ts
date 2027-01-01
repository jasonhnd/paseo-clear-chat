/**
 * Search contracts and the matcher for the "What I said" screen.
 *
 * Dedupe rules (the collector):
 * - A message identity is the host message id when one exists. Without an id it is the
 *   conversation, the instant, and that message's ordinal among the messages at the same
 *   instant; two different messages in the same millisecond stay two rows.
 * - A decision matches only on its question title and chosen option text. The person's
 *   utterance is never taken from the decision ledger; it always comes from the source or
 *   the live timeline.
 * - When a matched decision and its own message are both present, the decision wins. The
 *   collector enforces that in either feed order: a decision arriving later withdraws the
 *   message hit and its count.
 *
 * Fold rules:
 * - The query and the text go through the same fold: NFKC, lower case, and Greek sigma
 *   unified. Sigma folds to σ on both sides, so Σ, σ and ς compare equal wherever they sit;
 *   no context rule can make the query and the text disagree.
 * - Ordinary text folds per code point. Composition-aware clusters are used only where NFKC
 *   can compose across code points (combining marks, half-width kana plus its voiced mark,
 *   Hangul jamo); the cluster form also carries the map back to the original characters for
 *   the snippet highlight.
 */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import type { DecisionRecord } from "./decision-ledger";
import { historyUtteranceKey, indexPlainCardAnswers } from "./history-card-answer";
import { historyDecisionSchema, type HistoryDecision } from "./history-rpc";
import { projectlessAgentsInputSchema } from "./projectless-report";

/**
 * The search contract for the "What I said" screen.
 *
 * The daemon does the searching: the client sends a query and the reader's zone, and gets at
 * most `SEARCH_RESULT_LIMIT` hits, newest first, plus the full match count so the screen can
 * say how many there are. The archive's month files and the conversations Hermes still has
 * are both searched on the daemon; no message text crosses the plugin boundary for the
 * search itself.
 *
 * Matching is by word: the query is split on whitespace in its original form, each word is
 * folded with NFKC and lower case, and a text matches when every word occurs in it as a
 * literal substring, in any order. A word is never compiled into a regular expression, so
 * punctuation, `*`, `(` and `.` are ordinary characters. A one-word query behaves exactly
 * like a plain folded substring search. The snippet and the highlight follow the first
 * word's first occurrence. The fold keeps a map back to the original text so a snippet can
 * highlight the original characters (a full-width letter or a ligature has a different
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
  /** Project-less agents the client's app connection sees; omitted by older clients. */
  projectlessAgents: projectlessAgentsInputSchema,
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
  /** The complete utterance was a plain answer with card-send evidence in the ledger. */
  cardAnswer: z.literal(true).optional(),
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
  /**
   * At least one unfinished conversation can be read further back by searching the same
   * query again: it holds a cursor the host has not rejected, and its read stopped only at
   * the search's page, row or time budget. A failed read, a rejected cursor, an older page
   * with no cursor and a cursor that stopped moving are not continued by another search,
   * and a coverage gap alone (a conversation already read to its beginning) never sets
   * this. Absent on a host that does not report it.
   */
  timelineContinuable: z.boolean().optional(),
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

/**
 * The folded words of a query. The query is split on whitespace in its original form and
 * each word is folded after that: NFKC can turn one character into a space plus a combining
 * mark (U+00B4 ACUTE ACCENT does), so folding first would cut a word in two. Empty words and
 * repeated words are dropped; the order is kept, so the first word stays first.
 */
export function foldSearchQuery(query: string): string[] {
  const words: string[] = [];
  for (const part of query.trim().split(/\s+/)) {
    const word = foldSearchValue(part);
    if (!word || words.includes(word)) continue;
    words.push(word);
  }
  return words;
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
const KANA = /[\u3040-\u30ff\u31f0-\u31ff\uff66-\uff9d]/u;
const HANGUL_JAMO = /[\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff]/u;
const HANGUL_SYLLABLE = /[\uac00-\ud7a3]/u;
const HALF_WIDTH_VOICED = new Set(["\uff9e", "\uff9f"]);
/** Text whose fold needs composition-aware clusters; everything else folds per code point. */
const NEEDS_CLUSTER = /[\p{M}\uff9e\uff9f\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff]/u;

function isMark(char: string): boolean {
  return char.length > 0 && MARK.test(char);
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
    const folded = text.slice(index, index + width).normalize("NFKC").toLowerCase().replace(/ς/g, "σ");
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
  const clusters: Array<{ start: number; end: number; folded: string }> = [];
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
      clusters.push({ start: index, end: index + width, folded: "" });
    }
    previous = char;
    index += width;
  }
  for (const cluster of clusters) {
    cluster.folded = text.slice(cluster.start, cluster.end)
      .normalize("NFKC")
      .toLowerCase()
      .replace(/ς/g, "σ");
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
  if (!NEEDS_CLUSTER.test(text)) {
    return text.normalize("NFKC").toLowerCase().replace(/ς/g, "σ");
  }
  return foldSearch(text, false).value;
}

/**
 * The original range of the first query word's first literal occurrence, or null. The
 * snippet and the highlight are placed around the first word of the query.
 */
export function findSearchMatch(
  text: string,
  foldedWords: readonly string[],
): { start: number; end: number } | null {
  const first = foldedWords[0];
  if (!first) return null;
  const folded = foldSearchText(text);
  const index = folded.value.indexOf(first);
  if (index < 0) return null;
  const start = folded.starts[index];
  const end = folded.ends[index + first.length - 1];
  if (start === undefined || end === undefined) return null;
  return { start, end };
}

/** True when every folded word occurs anywhere in the folded text; order does not matter. */
export function textMatches(text: string, foldedWords: readonly string[]): boolean {
  if (foldedWords.length === 0) return false;
  const folded = foldSearchValue(text);
  for (const word of foldedWords) {
    if (!word || !folded.includes(word)) return false;
  }
  return true;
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
  foldedWords: readonly string[],
): { snippet: string; matchStart: number; matchLength: number } | null {
  const match = findSearchMatch(text, foldedWords);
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
  /** The host's message id when it has one; the primary dedupe identity. */
  id?: string | null;
  /** The host's sequence number, used to order two messages at the same instant. */
  seq?: number;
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
  /** A message's dedupe key; null for a decision. */
  messageKey: string | null;
  /** Host ordering fields, used only to sort two messages at the same instant. */
  id: string | null;
  seq: number;
}

/**
 * Incremental matcher for a search. Records are folded and matched as they arrive, so a
 * month-by-month archive scan never has to keep every record in memory. Only the best
 * `limit` hits are retained; `total` still counts every match.
 */
export interface SearchCollector {
  addMessage(message: SearchMessageSource): void;
  addDecision(decision: SearchDecisionSource): void;
  finish(cardDecisions?: readonly DecisionRecord[]): { total: number; results: HistorySearchHit[]; truncated: boolean; matchMs: number };
}

export function createSearchCollector(
  query: string,
  titles: ReadonlyMap<string, string | null>,
  limit: number = SEARCH_RESULT_LIMIT,
): SearchCollector {
  const foldedWords = foldSearchQuery(query);
  // The length rule counts the whole query, not one word: "a b" is searchable.
  const usable = foldedWords.length > 0
    && [...foldSearchValue(query.trim())].length >= SEARCH_MIN_CHARS;
  let total = 0;
  let matchTime = 0;
  const top: RankedHit[] = [];
  // Message identity: host id first, else conversation + instant + ordinal. A matched
  // decision withdraws or suppresses the one message it answered, in either feed order.
  const messageKeys = new Set<string>();
  const textToMessageKey = new Map<string, string>();
  /** Exact-content identity, used only to merge a copy that has no host id with one that does. */
  const contentKeys = new Map<string, { key: string; hasId: boolean }>();
  const ambiguousAnswerKeys = new Set<string>();
  const instantOrdinals = new Map<string, number>();
  const decisionIds = new Set<string>();
  const decisionTexts = new Set<string>();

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
  function withdrawMessage(decision: SearchDecisionSource): void {
    const textKey = utteranceTextKey(decision.agentId, decision.at, decision.text);
    const idKey = decision.messageId ? utteranceIdKey(decision.agentId, decision.messageId) : null;
    let key: string | null = idKey !== null && messageKeys.has(idKey) ? idKey : null;
    if (key === null) key = textToMessageKey.get(textKey) ?? null;
    if (key === null) return;
    messageKeys.delete(key);
    textToMessageKey.delete(textKey);
    const index = top.findIndex(entry => entry.kind === "message" && entry.messageKey === key);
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
          if (!textMatches(value, foldedWords)) continue;
          matchedField = field;
          matchedText = value;
          break;
        }
        if (matchedField === null) return;
        withdrawMessage(decision);
        if (decision.messageId) decisionIds.add(utteranceIdKey(decision.agentId, decision.messageId));
        decisionTexts.add(utteranceTextKey(decision.agentId, decision.at, decision.text));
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
          messageKey: null,
          id: null,
          seq: 0,
        });
      } finally {
        matchTime += performance.now() - started;
      }
    },
    addMessage(message) {
      if (!usable || !message.text) return;
      const started = performance.now();
      try {
        const textKey = utteranceTextKey(message.agentId, message.at, message.text);
        const idKey = message.id ? utteranceIdKey(message.agentId, message.id) : null;
        if (idKey !== null && decisionIds.has(idKey)) return;
        if (decisionTexts.has(textKey)) return;
        const contentKey = `${message.agentId}\u0000${message.at}\u0000${message.text}`;
        const hasId = idKey !== null;
        const prior = contentKeys.get(contentKey);
        // Exactly one stored copy without a host id and one live copy with an id are the
        // same message. Two messages that both carry ids keep their own identities even
        // when their text and instant are equal; two id-less copies keep their ordinals.
        if (prior && hasId !== prior.hasId) return;
        // Ordinal counts every message at this instant, whether or not it matches, so the
        // identity does not depend on the query.
        const instant = `${message.agentId}\u0000${message.at}`;
        const ordinal = instantOrdinals.get(instant) ?? 0;
        instantOrdinals.set(instant, ordinal + 1);
        const key = idKey ?? `${instant}\u0000${ordinal}`;
        if (messageKeys.has(key)) return;
        if (!textMatches(message.text, foldedWords)) return;
        if (prior) ambiguousAnswerKeys.add(textKey);
        messageKeys.add(key);
        if (!textToMessageKey.has(textKey)) textToMessageKey.set(textKey, key);
        contentKeys.set(contentKey, { key, hasId: idKey !== null });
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
          messageKey: key,
          id: message.id ?? null,
          seq: message.seq ?? 0,
        });
      } finally {
        matchTime += performance.now() - started;
      }
    },
    finish(cardDecisions) {
      const started = performance.now();
      const results: HistorySearchHit[] = [];
      const candidates = new Map<string, RankedHit>();
      if (cardDecisions?.length) for (const hit of top) {
        if (!ambiguousAnswerKeys.has(utteranceTextKey(hit.agentId, hit.at, hit.text))
          && (hit.kind === "message" || textMatches(hit.text, foldedWords))) {
          candidates.set(historyUtteranceKey(hit), hit);
        }
      }
      const cardAnswers = indexPlainCardAnswers([...candidates.values()], cardDecisions ?? []);
      for (const entry of top) {
        let matched = searchSnippet(entry.matchedText, foldedWords);
        if (!matched) {
          // A counted hit must always have a row. If the snippet fold cannot place the
          // first word, show the beginning of the text with the shown range highlighted;
          // tests assert the first query word, so this path cannot hide a fold mismatch.
          const snippet = [...entry.matchedText].slice(0, 120).join("");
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
          ...(cardAnswers.has(historyUtteranceKey(entry)) ? { cardAnswer: true as const } : {}),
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

/** A message identity from the host id. */
function utteranceIdKey(agentId: string, messageId: string): string {
  return `id\u0000${agentId}\u0000${messageId}`;
}

/** An utterance's text identity, used to pair a decision that has no message id. */
function utteranceTextKey(agentId: string, at: number, text: string): string {
  return `text\u0000${agentId}\u0000${at}\u0000${text}`;
}

function compareHits(left: RankedHit, right: RankedHit): number {
  if (left.at !== right.at) return right.at - left.at;
  if (left.agentId !== right.agentId) return left.agentId < right.agentId ? -1 : 1;
  if (left.decisionQuestion !== right.decisionQuestion) return left.decisionQuestion - right.decisionQuestion;
  if (left.kind !== right.kind) return left.kind === "decision" ? -1 : 1;
  if (left.seq !== right.seq) return left.seq - right.seq;
  if (left.id !== right.id) {
    if (left.id === null) return -1;
    if (right.id === null) return 1;
    return left.id < right.id ? -1 : 1;
  }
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
    ...(record.letters ? { letters: record.letters } : {}),
    optionText: record.optionText,
    note: record.note,
    source: record.source,
    ...(record.projectless ? { projectless: true as const } : {}),
    unmatched: record.unmatched,
    text: record.text,
  };
}
