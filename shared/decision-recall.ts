import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { decisionLetters, type DecisionQuestion } from "./decision-ledger";

/**
 * "Last time you answered this" for the answer card.
 *
 * A card asks the same question again in the same project; the decision ledger already holds
 * the earlier answer. This file decides when two questions are the same one, and carries the
 * contract the card uses to ask the daemon once per card open.
 *
 * Matching rules (v1, no model, no fuzzy score):
 * 1. Project. The project is the agent's `cwd` in the host snapshot (`PluginAgentSnapshot.cwd`),
 *    compared as an exact string. A git worktree has its own directory and is its own project.
 *    A record whose project differs, or that has none, never matches.
 * 2. Question text. Both texts are normalized the same way: Unicode NFKC (full-width digits,
 *    letters and punctuation become half-width), one leading answer-number prefix is removed
 *    (`1)`, `2.`, `A1：`, `#3 `, a bullet in front allowed), Latin letters are lower-cased,
 *    then every Unicode punctuation character and every whitespace character is removed. The
 *    remaining strings must be equal. `1) Which plan?` and `２、which  PLAN！` are one question.
 * 3. Options. Every option's own text is normalized with the same function and de-duplicated;
 *    the two sets must share at least half of the larger set (`overlap * 2 >= max(sizeA,
 *    sizeB)`), and each side must offer at least two options. This is what keeps a question
 *    with the same title but different choices from matching: two unrelated A/B pairs that
 *    only share the title fail the overlap test.
 * 4. Window. A record counts only inside `[now - 90 days, now]`, measured in milliseconds on
 *    the injected clock. Older answers stay in the ledger but are not offered.
 * 5. One decision. Among every record that passes, the most recent `at` wins; ties keep the
 *    first one read. A record with `unmatched: true` (the letter matched no option) or with no
 *    stored question/option text cannot match: there is nothing truthful to show.
 * 6. Same reply. The card passes its own reply instant and agent. Decisions of that same
 *    conversation at or after the reply instant are skipped: an answer that belongs to this
 *    card (or a newer one) must never be presented as "last time".
 *
 * Known limits, kept on purpose because a miss is better than a wrong match:
 * - Records written before this feature shipped carry no project or question text and never
 *   match. The ledger fills in going forward (recent days on each page open, older days in the
 *   slow backfill), so a fresh install starts offering hints only as answers are recorded.
 * - Matching is by text only. Two genuinely different questions that normalize to the same
 *   words and share half their options (for example two projects that happen to use the same
 *   directory) are treated as one; the project check is the main guard and worktrees are
 *   separate projects by design.
 * - A title that differs only by wording (`Deploy where?` vs `Where to deploy?`) does not match.
 *   That is intentional: this hint states a fact about an earlier answer, and a wrong pairing
 *   is worse than no line.
 * - At least half of the options must be identical text; reworded options reduce the overlap
 *   and can push a real repeat below the bar.
 */

/** A question as the card shows it: text and every option with its letter. */
export interface RecallQuestionView {
  text: string;
  options: ReadonlyArray<{ letter: string; text: string }>;
}

/** One stored decision, with only the fields matching needs. */
export interface RecallDecisionRow {
  at: number;
  agentId: string;
  title: string | null;
  letter: string;
  /** A multiple answer's letters; absent means the single `letter`. */
  letters?: string[];
  optionText: string | null;
  note: string | null;
  project?: string | null;
  unmatched?: boolean;
  cardQuestion?: DecisionQuestion | null;
}

export interface RecallQuery {
  project: string;
  /** The conversation the card belongs to. */
  agentId: string;
  /** The instant of the agent reply that asked (milliseconds since the epoch). */
  at: number;
  question: RecallQuestionView;
}

/** A stored question text without its leading answer number, if the caller passed one. */
const LEADING_NUMBER = /^[\s#>*-]*(?:\d{1,3}|[A-Za-z]\d{1,3})\s*[).、:：]\s*/;

/**
 * The comparison form of a question or option text: NFKC width folding, one answer-number
 * prefix removed, lower case, then punctuation and whitespace stripped. Never localized:
 * two texts compare equal only when their remaining characters are identical.
 */
export function normalizeRecallText(text: string | null | undefined): string {
  if (typeof text !== "string") return "";
  const folded = text.normalize("NFKC");
  return folded
    .replace(LEADING_NUMBER, "")
    .toLowerCase()
    .replace(/[\p{P}\s]+/gu, "");
}

/** The distinct normalized option texts of a card question. */
export function optionKeys(question: RecallQuestionView): Set<string> {
  const keys = new Set<string>();
  for (const option of question.options) {
    const key = normalizeRecallText(option.text);
    if (key) keys.add(key);
  }
  return keys;
}

/** Rule 3: at least half of the larger option set is common, and both sides offer two. */
export function optionsOverlapEnough(previous: RecallQuestionView, current: RecallQuestionView): boolean {
  const left = optionKeys(previous);
  const right = optionKeys(current);
  if (left.size < 2 || right.size < 2) return false;
  let common = 0;
  for (const key of left) if (right.has(key)) common += 1;
  return common * 2 >= Math.max(left.size, right.size);
}

/** Rules 2 and 3: the same question text and enough of the same options. */
export function isSameQuestion(previous: RecallQuestionView, current: RecallQuestionView): boolean {
  const left = normalizeRecallText(previous.text);
  const right = normalizeRecallText(current.text);
  if (!left || left !== right) return false;
  return optionsOverlapEnough(previous, current);
}

export interface RecallWindow {
  /** Milliseconds since the epoch, from the daemon's injected clock. */
  now: number;
  /** How far back an answer still counts. Defaults to 90 days. */
  windowMs?: number;
}

export const RECALL_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * The most recent earlier decision on the same question, or null. `rows` may hold any
 * project's records; the project is checked here as well, so a caller cannot leak one
 * project's answer into another by forgetting to filter.
 */
export function findPreviousDecision(
  rows: Iterable<RecallDecisionRow>,
  query: RecallQuery,
  window: RecallWindow,
): RecallDecisionRow | null {
  const span = window.windowMs ?? RECALL_WINDOW_MS;
  const oldest = window.now - span;
  let best: RecallDecisionRow | null = null;
  for (const row of rows) {
    if (row.project !== query.project) continue;
    if (row.unmatched === true) continue;
    if (!row.cardQuestion || !row.optionText) continue;
    if (!Number.isFinite(row.at) || row.at > window.now || row.at < oldest) continue;
    // Rule 6: this card's own answer, and anything newer in this conversation, is not "last time".
    if (row.agentId === query.agentId && row.at >= query.at) continue;
    if (!isSameQuestion(row.cardQuestion, query.question)) continue;
    if (best === null || row.at > best.at) best = row;
  }
  return best;
}

/** One option as the card sends it. Letters stay the card's own A-H; they are never compared. */
export const recallOptionSchema = z.object({
  letter: z.string().regex(/^[A-Z]$/),
  text: z.string().min(1),
});

export const recallQuestionSchema = z.object({
  text: z.string().min(1),
  options: z.array(recallOptionSchema).min(2).max(26),
});

/**
 * One card open. All of its questions travel together so the card asks once, not once per
 * question; the daemon answers in the same order and names each question by index. The cap
 * is generous: real cards top out well below it, and an oversized one simply gets no hint.
 */
export const decisionRecallInputSchema = z.object({
  /** The agent's cwd from the host snapshot. */
  project: z.string().min(1).max(4096),
  agentId: z.string().min(1).max(256),
  /** The reply instant the card belongs to. */
  at: z.number().finite(),
  questions: z.array(recallQuestionSchema).min(1).max(50),
});

export const decisionRecallMatchSchema = z.object({
  /** Index into the input's `questions`. */
  questionIndex: z.number().int().nonnegative(),
  at: z.number().finite(),
  agentId: z.string(),
  /** The conversation's title when the host has one. */
  title: z.string().nullable(),
  letter: z.string().min(1).max(1),
  /** A multiple answer's letters in the order written; absent on single answers. */
  letters: z.array(z.string().regex(/^[A-Z]$/)).min(2).max(26).optional(),
  optionText: z.string(),
  /** The question text as the earlier card showed it. */
  questionText: z.string(),
  options: z.array(recallOptionSchema),
  note: z.string().nullable(),
});

export const decisionRecallResultSchema = z.object({
  matches: z.array(decisionRecallMatchSchema),
});

export const decisionRecallRpc = defineRpc({
  name: "decisions.recall",
  input: decisionRecallInputSchema,
  output: decisionRecallResultSchema,
});

export type DecisionRecallInput = z.output<typeof decisionRecallInputSchema>;
export type DecisionRecallMatch = z.output<typeof decisionRecallMatchSchema>;
export type DecisionRecallResult = z.output<typeof decisionRecallResultSchema>;

/** Map every earlier selected option to one distinct current option, or offer no reuse. */
export function mapRecalledLetters(match: DecisionRecallMatch, options: RecallQuestionView["options"]): string[] | null {
  const previousTexts: string[] = [];
  const mapped: string[] = [];
  for (const letter of decisionLetters(match)) {
    if (!letter) return null;
    const text = match.options.find(option => option.letter === letter)?.text;
    const key = normalizeRecallText(text);
    if (!text || !key) return null;
    const current = options.filter(option => normalizeRecallText(option.text) === key);
    if (current.length !== 1 || mapped.includes(current[0]!.letter)) return null;
    previousTexts.push(text);
    mapped.push(current[0]!.letter);
  }
  // Check the ledger's displayed answer without splitting option text on its join separator.
  return normalizeRecallText(previousTexts.join("; ")) === normalizeRecallText(match.optionText) ? mapped : null;
}

/** True when this choice's own text differs from the earlier answer's, by normalized text. */
export function choiceDiffersFromLast(previousOptionText: string, chosenText: string): boolean {
  const previous = normalizeRecallText(previousOptionText);
  const chosen = normalizeRecallText(chosenText);
  if (!chosen) return false;
  return previous !== chosen;
}
