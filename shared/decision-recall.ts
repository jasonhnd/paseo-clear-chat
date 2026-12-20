import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { decisionLetters, type DecisionQuestion } from "./decision-ledger";
import { belongsToProject } from "./project-root";
import { rephraseQuestionsEqual } from "./rephrase";

/**
 * "Last time you answered this" for the answer card.
 *
 * A card asks the same question again in the same project; the decision ledger already holds
 * the earlier answer. This file decides when two questions are the same one, and carries the
 * contract the card uses to ask the daemon once per card open.
 *
 * Matching rules (v1, no model, no fuzzy score):
 * 1. Project. The project is the agent's repository root: the workspace's `projectRootPath` for
 *    a git workspace, and the agent's `cwd` when the host gives no root (a plain folder, or an
 *    unreadable workspace). One repository is one project, so the main checkout and every
 *    worktree of it share decisions — including decisions made on another branch. A record
 *    whose project differs, or that has none, never matches; an older record without a stored
 *    root matches only when its own `project` is exactly the root. See `shared/project-root.ts`.
 * 2. Question text. Both texts are normalized the same way: Unicode NFKC (full-width digits,
 *    letters and punctuation become half-width), one leading answer-number prefix is removed
 *    (`1)`, `2.`, `A1：`, `#3 `, a bullet in front allowed), Latin letters are lower-cased,
 *    then every Unicode punctuation character and every whitespace character is removed. The
 *    remaining strings must be equal, or the two texts must be the same question after the
 *    rephrase small-word fold (Chinese 哪一个 / 这一个 / 那一个, English please / which one,
 *    Japanese polite endings and する, version and limiter synonyms) with the rephrase guards:
 *    a negation on one side only, different digits, a version word on one side only or old
 *    versus new, a real time word on one side only or a different time, or a limiter on one
 *    side only never matches. No one-letter or similarity carry. `1) Which plan?` and
 *    `２、which  PLAN！` are one question; `Deploy where?` and `Deploy when?` stay two.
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
 *   words and share half their options are treated as one; the project check is the main guard.
 *   Every worktree of one repository is one project, so a decision made on another branch is
 *   offered here too. That is the accepted trade: a worktree and its checkout are one project.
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
  /** The repository root; worktrees of one git repository share it. */
  projectRoot?: string | null;
  unmatched?: boolean;
  cardQuestion?: DecisionQuestion | null;
}

export interface RecallQuery {
  /** The project root (see `shared/project-root.ts`), or the agent's cwd when it has none. */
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

/** The text compared for small words: NFKC, one leading answer number removed, no case or punctuation fold yet. */
function recallComparable(text: string): string {
  return text.normalize("NFKC").replace(LEADING_NUMBER, "");
}

/** Rules 2 and 3: the same question text (allowing small words) and enough of the same options. */
export function isSameQuestion(previous: RecallQuestionView, current: RecallQuestionView): boolean {
  const left = normalizeRecallText(previous.text);
  const right = normalizeRecallText(current.text);
  if (!left || !right) return false;
  if (left !== right && !rephraseQuestionsEqual(recallComparable(previous.text), recallComparable(current.text))) return false;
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
    if (!belongsToProject(row, query.project)) continue;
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

/**
 * "This project already decided" for the answer card.
 *
 * A project runs several conversations at once. One of them may have answered a nearby
 * question that this card's conversation never saw; the card shows that earlier decision as
 * one grey line under "Decided here". This is the third scope beside "Decided here" (this
 * conversation) and "Last time" (this exact question): same project, another conversation,
 * a different but related question. The three never overlap.
 *
 * Matching rules (v1, text only, no model, no fuzzy score). A miss is better than a wrong
 * match, so every rule below is a guard:
 * 1. Project. The agent's project root — the workspace's `projectRootPath` for a git workspace,
 *    and the agent's `cwd` when the host gives no root — the same rule as "Last time". Every
 *    worktree of one repository is one project, so a related decision made on another branch is
 *    offered here too. The comparison is repeated here, on the daemon, so a caller cannot leak
 *    another project's decisions by passing an over-broad set of rows. A row whose project
 *    differs, or that has none, never matches; an older row without a stored root matches only
 *    when its own `project` is exactly the root.
 * 2. Another conversation. `row.agentId` must differ from the card's `agentId`: a decision in
 *    this conversation belongs to "Decided here", not here.
 * 3. Different question. A row whose normalized question text equals one of the card's
 *    questions, or is the same question after the rephrase small-word fold, is skipped: the
 *    same question belongs to "Last time", even when its options changed enough for that hint
 *    to stay silent. Showing the same question in two blocks would be a duplicate, and
 *    showing a same-titled question with other options as "related" would read as a
 *    contradiction.
 * 4. Related by strong overlap. Both sides are reduced to strong terms, and a row needs at
 *    least two different terms in common. Terms are words or phrases, not overlapping
 *    windows of one phrase: `用户设置` counts once even though it yields two windows.
 *    - Latin: a run of Latin letters and digits, lower-cased, with at least four Latin
 *      letters (`Postgres`, `pgbouncer`). A run in the stop list is dropped: generic words
 *      (`test`, `data`, `code`, `build`, `file`, `user`, `update`, `change`, `value`, `main`)
 *      and question words (`what`, `which`, `should`…) tie unrelated questions together.
 *    - Han: every three-character window of a run of Han characters (`数据库`, `迁移脚本`),
 *      except a window that contains a grammar character (`的`, `了`, `是`, `在`, `这`, `那`,
 *      `个`, `些`, `哪`, `谁`, `什`, `么`, `怎`…) or is in the stop list (`要不要`, `是不是`…).
 *      A window with a particle is never a subject (`用户的`, `这个接`), and adjacent shared
 *      windows of one run form one phrase.
 *    A term is compared only for exact equality, never for prefix or edit distance, so
 *    `Postgres` and `PostgreSQL` do not tie.
 * 5. Window. A row counts only inside `[now - 90 days, now]`, the same span "Last time" uses.
 *    The clock is injected, so tests pin it.
 * 6. Showable rows only. A row must not be `unmatched`, must carry a card question with a
 *    non-empty title, and must carry an option text; there is nothing truthful to show
 *    otherwise.
 * 7. Newest first. The same earlier question answered twice in one conversation counts once,
 *    at its latest answer: a change of mind must not fill two slots. `total` counts every
 *    distinct related decision; the card previews two and opens the rest.
 *
 * Known limits, kept on purpose:
 * - Matching is by text, not meaning: `Deploy where?` and `Where to deploy?` share no term.
 * - One shared term is not enough, so a single shared subject (`数据库`) hides the line
 *   unless another strong term also overlaps.
 * - Latin terms of three letters or fewer never tie (`sql`, `api`), and a proper noun written
 *   two ways (`Postgres` / `PostgreSQL`) does not tie.
 * - A Han window needs three characters, so a two-character subject (`缓存`) never ties.
 * - A Japanese subject written only in katakana (`データベース`) never ties; only kanji runs
 *   and Latin words count.
 * - Records written before the ledger carried a project or question text never appear; they
 *   are indistinguishable from unrelated ones.
 * - The ledger is written by a background scan, so an answer sent a moment ago may be missing.
 */

/** A decision related to the card's questions: another conversation, same project. */
export interface RelatedQuery {
  /** The project root (see `shared/project-root.ts`), or the agent's cwd when it has none. */
  project: string;
  /** The card's conversation; its own decisions are "Decided here". */
  agentId: string;
  /** Every question on the card, as shown. */
  questions: ReadonlyArray<RecallQuestionView>;
}

/** How many related decisions the card line previews before it says how many more exist. */
export const RELATED_DECISION_LIMIT = 2;

/**
 * How many different strong terms a row and the card must share before the line appears.
 * One shared word is too easy to hit by accident: 用户的, test, build and 订单的 tied
 * unrelated questions in review. Two different words or phrases are the bar.
 */
export const RELATED_MIN_SHARED_TERMS = 2;

/** Latin words common enough in questions that they tie unrelated ones; never a reason to show. */
const LATIN_STOP = new Set([
  "about", "after", "again", "all", "also", "and", "answer", "any", "are", "before", "been", "both",
  "build", "builds", "can", "change", "changes", "choose", "code", "codes", "could", "data", "does",
  "each", "either", "else", "file", "files", "from", "have", "here", "into", "just", "like", "main",
  "make", "many", "more", "most", "much", "must", "need", "only", "option", "options", "other", "pick",
  "please", "question", "reply", "same", "select", "should", "some", "such", "test", "tests", "than",
  "that", "the", "their", "them", "then", "there", "these", "they", "this", "those", "update",
  "updates", "user", "users", "value", "values", "want", "were", "what", "when", "where", "which",
  "while", "will", "with", "would", "your", "yours",
]);

/** Three-character Han windows that are question grammar rather than a subject. */
const HAN_STOP = new Set([
  "要不要", "是不是", "有没有", "有什么", "怎么样", "怎么办", "好不好", "行不行", "能不能", "会不会", "对不对",
]);

/**
 * Han characters that make a three-character window grammar rather than a subject. A window
 * containing one of these is dropped, so `用户的`, `订单的`, `这个接` and `接口的` never tie.
 * Kept to particles and pronouns on purpose: characters such as 要 and 会 form real words
 * (重要, 会议) and stay in content windows.
 */
const HAN_PARTICLES = new Set(Array.from("的了是在和与这那个些吗呢吧啊呀着得地我你他她它们哪谁什么怎"));

/** The strong-term form of one Latin run, or null when it is too short or generic. */
function latinTerm(token: string): string | null {
  const letters = token.match(/[a-z]/g)?.length ?? 0;
  if (letters < 4 || LATIN_STOP.has(token)) return null;
  return `l:${token}`;
}

/** The strong-term form of one Han window, or null when it is grammar rather than a subject. */
function hanTerm(window: string): string | null {
  if (HAN_STOP.has(window)) return null;
  for (const character of window) if (HAN_PARTICLES.has(character)) return null;
  return `h:${window}`;
}

/** Every strong term of one text, namespaced so a Latin word never equals a Han window. */
export function strongTerms(text: string | null | undefined): Set<string> {
  const terms = new Set<string>();
  if (typeof text !== "string" || !text) return terms;
  const folded = text.normalize("NFKC").toLowerCase();
  for (const match of folded.matchAll(/[\p{Script=Latin}\p{N}]+/gu)) {
    const term = latinTerm(match[0]);
    if (term) terms.add(term);
  }
  for (const match of folded.matchAll(/\p{Script=Han}+/gu)) {
    const run = match[0];
    for (let index = 0; index + 3 <= run.length; index += 1) {
      const term = hanTerm(run.slice(index, index + 3));
      if (term) terms.add(term);
    }
  }
  return terms;
}

/** Every strong term of a question: its title and every option's own text. */
export function relatedTerms(question: RecallQuestionView): Set<string> {
  const terms = strongTerms(question.text);
  for (const option of question.options) {
    for (const term of strongTerms(option.text)) terms.add(term);
  }
  return terms;
}

/**
 * The strong terms one text shares with the card, grouped into words and phrases. Adjacent
 * shared Han windows belong to one phrase: `用户设置` is one term, not two. Latin runs are
 * always separate words. The card only needs the term set; the grouping prevents one shared
 * phrase from satisfying the two-term bar by itself.
 */
function sharedTermGroups(text: string | null | undefined, cardTerms: ReadonlySet<string>): string[] {
  const groups: string[] = [];
  if (typeof text !== "string" || !text) return groups;
  const folded = text.normalize("NFKC").toLowerCase();
  for (const match of folded.matchAll(/[\p{Script=Latin}\p{N}]+/gu)) {
    const term = latinTerm(match[0]);
    if (term && cardTerms.has(term)) groups.push(term);
  }
  for (const match of folded.matchAll(/\p{Script=Han}+/gu)) {
    const run = match[0];
    let start = -1;
    let end = -1;
    const flush = () => {
      if (start >= 0) groups.push(`h:${run.slice(start, end)}`);
      start = -1;
      end = -1;
    };
    for (let index = 0; index + 3 <= run.length; index += 1) {
      const term = hanTerm(run.slice(index, index + 3));
      if (!term || !cardTerms.has(term)) {
        flush();
        continue;
      }
      if (start < 0) start = index;
      end = index + 3;
    }
    flush();
  }
  return groups;
}

export interface RelatedDecisions {
  /** Every distinct related decision, newest first. The card line previews the first two. */
  items: RecallDecisionRow[];
  /** Every distinct related decision, the same count as `items`. */
  total: number;
}

const NO_RELATED: RelatedDecisions = { items: [], total: 0 };

/** The earlier project decisions worth one line on this card, and how many exist. */
export function findRelatedProjectDecisions(
  rows: Iterable<RecallDecisionRow>,
  query: RelatedQuery,
  window: RecallWindow,
): RelatedDecisions {
  const span = window.windowMs ?? RECALL_WINDOW_MS;
  const oldest = window.now - span;
  const cardTerms = new Set<string>();
  for (const question of query.questions) {
    for (const term of relatedTerms(question)) cardTerms.add(term);
  }
  // No term means no relationship this version can prove; ask nothing.
  if (cardTerms.size === 0) return NO_RELATED;
  const comparableCardTexts = query.questions.map(question => recallComparable(question.text));
  const candidates: RecallDecisionRow[] = [];
  for (const row of rows) {
    if (!belongsToProject(row, query.project)) continue;
    if (!row.agentId || row.agentId === query.agentId) continue;
    if (row.unmatched === true) continue;
    if (!row.cardQuestion || !row.optionText) continue;
    if (!Number.isFinite(row.at) || row.at > window.now || row.at < oldest) continue;
    const text = normalizeRecallText(row.cardQuestion.text);
    if (!text) continue;
    const rowComparable = recallComparable(row.cardQuestion.text);
    const sameAsCard = comparableCardTexts.some(cardText => rephraseQuestionsEqual(cardText, rowComparable));
    if (sameAsCard) continue;
    // Count shared words and phrases, not windows: one shared phrase is one term.
    const shared = new Set<string>();
    for (const questionText of [row.cardQuestion.text, ...row.cardQuestion.options.map(option => option.text)]) {
      for (const group of sharedTermGroups(questionText, cardTerms)) shared.add(group);
    }
    if (shared.size < RELATED_MIN_SHARED_TERMS) continue;
    candidates.push(row);
  }
  candidates.sort((left, right) => right.at - left.at);
  // One earlier question counts once; a later answer to the same one replaces the older line.
  const seen = new Set<string>();
  const distinct: RecallDecisionRow[] = [];
  for (const row of candidates) {
    const key = `${row.agentId}\u0000${normalizeRecallText(row.cardQuestion!.text)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    distinct.push(row);
  }
  return { items: distinct, total: distinct.length };
}

/** One related decision as the card receives it. */
export interface RelatedDecision {
  at: number;
  agentId: string;
  title: string | null;
  letter: string;
  letters?: string[];
  optionText: string;
  questionText: string;
  options: Array<{ letter: string; text: string }>;
}

/** The card's copy of one related row, or null when the row has nothing truthful to show. */
export function relatedDecisionOf(row: RecallDecisionRow): RelatedDecision | null {
  if (!row.cardQuestion || !row.optionText) return null;
  const questionText = row.cardQuestion.text.trim();
  if (!questionText) return null;
  return {
    at: row.at,
    agentId: row.agentId,
    title: row.title,
    letter: row.letter,
    ...(row.letters ? { letters: row.letters } : {}),
    optionText: row.optionText,
    questionText,
    options: row.cardQuestion.options.map(option => ({ letter: option.letter, text: option.text })),
  };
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
 * One "this project decided" row as the card receives it. The options travel with it so the
 * expanded line can show what the earlier card offered, never only its answer.
 */
export const relatedDecisionSchema = z.object({
  at: z.number().finite(),
  agentId: z.string().min(1),
  title: z.string().nullable(),
  letter: z.string().min(1).max(1),
  letters: z.array(z.string().regex(/^[A-Z]$/)).min(2).max(26).optional(),
  optionText: z.string().min(1),
  questionText: z.string().min(1),
  options: z.array(recallOptionSchema).min(2).max(26),
});

/**
 * One card open. All of its questions travel together so the card asks once, not once per
 * question; the daemon answers in the same order and names each question by index. The cap
 * is generous: real cards top out well below it, and an oversized one simply gets no hint.
 */
export const decisionRecallInputSchema = z.object({
  /** The project root from the host snapshot (`shared/project-root.ts`). */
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
