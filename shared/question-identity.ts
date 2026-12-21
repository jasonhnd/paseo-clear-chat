import {
  answerCardStemParts,
  parseOptionQuestions,
  splitOptionExplanation,
  type OptionQuestion,
  type OptionQuestionDisplayPart,
  type OptionQuestionDisplayText,
} from "./option-questions";
import { cardMarkdownWithImageSites, cardMarkdownWithOrigins, type DrawnImage, type Part, type TokenPart } from "./card-markdown";
import { rephraseOptionVocabularyFold, rephraseQuestionKey, rephraseQuestionsEqual } from "./rephrase";

/**
 * When two answer-queue rows are asking the same question.
 *
 * The rule is deliberately narrow: a missed pair costs nothing, while a wrong pair tells
 * the reader they already saw a question they did not see. Two rows share an identity only
 * when their first parsed question reads the same, and every option letter and option text
 * is equal — one changed character in one option is a different question. A first question
 * with fewer than two options has no identity at all, so a row whose reply carries no card
 * never takes part, and neither does a first question whose body holds no words of its own
 * (an empty body, or one made only of an image, a link or a bare URL): the card cannot show
 * two such bodies as the same text, so calling them the same question would be a guess.
 *
 * The comparison is taken from what the card draws, not from the reply text: the display
 * parts the parser reports are the same parts `OptionCard` renders, and each one is read
 * with the card's own Markdown tokenizer (`cardMarkdown`). The boundaries the card
 * applies are applied here too: the stem's text blocks are trimmed exactly like
 * `answerCardStemParts` trims them, and an option is split into its first-line title and its
 * explanation exactly like `splitOptionExplanation` splits the row. A reply therefore cannot
 * look different on the card while reading the same here, or the other way round: an inline
 * run cut by the title boundary stays two runs, and an indented stem fence keeps the
 * indentation the card shows in its code body.
 *
 * The stem follows the same small-word rule as the last-time recall
 * (`rephraseQuestionsEqual`): small words, synonyms and filler words that add no meaning
 * still match, while a changed negation, digit, version word or real time word keeps two
 * stems apart. Options are compared item by item after the same vocabulary fold on their
 * drawn prose — every option letter and order stays, code runs stay verbatim, and a visible
 * punctuation or spacing difference is kept — never by a shared-option count, because a
 * wrong pair is worse than a missed one. The canonical identity string folds the stem
 * deterministically; the queue also asks `sameQuestionSignature`, so the full pairwise stem
 * rule decides when a key collides (Japanese copula versus verb).
 *
 * Qualification reads a separate source report (`cardMarkdownWithOrigins`): it names each
 * source — prose, an escaped literal, a code run, a link, an image literal (empty label
 * included), an emphasis wrapper — together with the interval it came from. A code run is
 * visible text and always counts, even inside a bare URL; prose and escaped literals count
 * only for the part of their interval the URL does not cover; a link or an image never
 * names a question by itself.
 *
 * Comparison reads the drawing itself (`cardMarkdown`'s exact parts, as `InlineCardMarkdown`
 * renders them): prose is folded, code is verbatim, a link contributes its visible label, a
 * non-empty image folds to its label as the approved base did, and an empty-label image
 * contributes its literal text and whatever emphasis or code run the approved scanner paired
 * across its `)`. Only an image the tokenizer's own image branch matched folds: the drawing
 * reports those parts' positions (`cardMarkdownWithImageSites`), so a string that merely
 * looks like an image — including the raw text `inline` returns at its depth limit — stays
 * the literal the card draws. The source report never feeds the comparison, so qualification
 * cannot change what two cards are said to draw.
 *
 * A bare URL is the one thing the tokenizer does not name on its own, so its source interval
 * is found in the block text. A URL whose last letter is emphasized is still one URL, and
 * the tail of a prose run that only overlaps the URL is URL text too: `B)` after
 * `…/**A**B` keeps just the `)` as its own. Real prose around the URL still counts.
 *
 * Code the card shows — fenced blocks, indented blocks the parser leaves in the prose but
 * the renderer still draws as code, and inline runs — is compared verbatim, because its
 * case, spacing and line breaks are visible in a monospace run; the prose around it is
 * read from the same tokenized parts and only folded for whitespace and case. A table is
 * not code: the card draws it in one block, but the approved fold compared its text with
 * case folded, so it keeps that fold (its raw fold still removes line prefixes too).
 *
 * The order of the runs is part of the comparison, so the same block under a different
 * sentence stays a different question, and the placement of a block inside the stem is
 * kept. A block the card does not attach to this question takes no part, and neither does a
 * link or image destination, which the card never shows.
 *
 * Markers that a reply writes differently in only one place therefore fail to match: that
 * is the intended direction, because a wrong match is worse than a missed one.
 */

const EMPHASIS_STARS = /\*{1,3}([^*\n]+)\*{1,3}/g;
const EMPHASIS_UNDERSCORES = /(?<![\p{L}\p{N}_])_{1,3}([^\s_][^_\n]*?)(?<![\s_])_{1,3}(?![\p{L}\p{N}_])/gu;
// The card's link destination accepts one level of nested parentheses and angle brackets;
// a shorter pattern stops inside `[docs](https://example.com/a(b)c)` and mistakes the tail
// for prose.
const LINK_OR_IMAGE = /!?\[([^\]\n]*)\]\((?:<[^<>\s]+>|(?:[^()<>\s]|\([^()<>\s]*\))+)\)/g;
const BARE_URL = /(?:https?:\/\/|www\.)[^\s<>()[\]{}]+/gi;
const CODE_SPAN = /`+([^`]*)`+/g;
const LINE_PREFIX = /^[ \t]*(?:#{1,6}|>|[-*+])[ \t]+/gm;
const ESCAPED_MARKER = /\\([\\`*_[\]()#+\-.!>~])/g;
const WHITESPACE_RUN = /\s+/g;
/** A letter or a digit: what is left of a body that is nothing but an image or a link. */
const WORD_CHARACTER = /[\p{L}\p{N}]/u;

/** The raw-text fold, used only where the input has not been tokenized yet (a table). */
function foldQuestionText(text: string): string {
  return text
    .replace(LINK_OR_IMAGE, "$1")
    .replace(CODE_SPAN, "$1")
    .replace(EMPHASIS_STARS, "$1")
    .replace(EMPHASIS_UNDERSCORES, "$1")
    .replace(LINE_PREFIX, "")
    .replace(ESCAPED_MARKER, "$1")
    .replace(WHITESPACE_RUN, " ")
    .trim()
    .toLowerCase();
}

/**
 * The fold for text the card's tokenizer has already read: the tokenizer resolved escapes,
 * code spans, links, images and emphasis into parts, so a string part is literal text the
 * card draws. Only whitespace and case are folded here. The one wider fold — a non-empty
 * image to its label — happens only where the drawing reports an image branch at that
 * exact position (`imageLabels`), never because a string resembles an image, so an escaped
 * or depth-limited literal stays the text the card draws.
 */
function foldShownText(text: string): string {
  return text.replace(WHITESPACE_RUN, " ").trim().toLowerCase();
}

/** The image parts the drawing recognized, keyed by their position in the Part[] tree. */
function imageLabels(images: readonly DrawnImage[]): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  for (const image of images) labels.set(image.path.join("/"), image.label);
  return labels;
}

/** The source intervals a bare URL covers in one block of text. */
function bareUrlSpans(text: string): Array<[start: number, end: number]> {
  return [...text.matchAll(BARE_URL)].map(match => [match.index, match.index + match[0].length]);
}

/** True when the whole part sits inside one of the URL intervals. */
function insideUrl(part: { start: number; end: number }, urls: Array<[number, number]>): boolean {
  return urls.some(([start, end]) => part.start >= start && part.end <= end);
}

/**
 * The part's drawn text with every overlap with a bare URL interval removed. A prose run
 * can cross the URL's end — `B)` after `…/**A**B` — and then only the `)` is its own.
 */
function outsideBareUrls(text: string, start: number, end: number, urls: Array<[number, number]>): string {
  let kept = "";
  let at = start;
  for (const [from, to] of urls) {
    if (to <= at || from >= end) continue;
    if (from > at) kept += text.slice(at - start, from - start);
    at = Math.max(at, to);
    if (at >= end) break;
  }
  if (at < end) kept += text.slice(at - start, end - start);
  return kept;
}

/**
 * True when the body holds words of its own, read from the source report. An option block
 * with no question line above it parses to an empty body with the real sentence in
 * `after`, and a body made only of an image, a link or a bare URL names no question either:
 * two different image URLs draw differently, and a link's destination never shows at all.
 * Such a body gets no identity, so two different questions can never be called the same one.
 *
 * A code run is visible monospace text and counts even when it sits inside a bare URL: the
 * card shows it, so it is real content. A link is one part whose hidden destination never
 * reaches this test; a picture — empty label or not — is a picture first. Prose and escaped
 * literals count only for the part of their interval no bare URL covers, so an emphasized
 * URL tail stays URL text while a sentence around it keeps its own words. An emphasis
 * wrapper always walks its children: code inside it must still be seen, and its prose
 * children are cut by the same URL intervals.
 *
 * This is the only reader of `cardMarkdownWithOrigins`; `cardMarkdown` never reads it, so
 * qualification can call an empty-label image a picture while the drawing keeps its literal.
 */
function hasOwnText(text: string): boolean {
  const urls = bareUrlSpans(text);
  let own = false;
  const walk = (parts: readonly TokenPart[]): void => {
    for (const part of parts) {
      if (own) return;
      if (part.origin === "code") {
        if (WORD_CHARACTER.test(part.code)) own = true;
      } else if (part.origin === "link" || part.origin === "image") {
        // A link's label alone and a picture never name a question, as at the base.
      } else if (part.origin === "emphasis") {
        walk(part.children);
      } else {
        const prose = part.origin === "escaped"
          ? (insideUrl(part, urls) ? "" : part.text)
          : outsideBareUrls(part.text, part.start, part.end, urls);
        if (WORD_CHARACTER.test(prose)) own = true;
      }
    }
  };
  walk(cardMarkdownWithOrigins(text));
  return own;
}

/** One thing the card draws, in the order it draws it: folded prose, or a verbatim run. */
type ShownToken = [kind: "text" | "code", text: string];

function appendText(tokens: ShownToken[], text: string): void {
  const folded = foldQuestionText(text);
  if (!folded) return;
  const last = tokens[tokens.length - 1];
  if (last?.[0] === "text") last[1] = `${last[1]} ${folded}`;
  else tokens.push(["text", folded]);
}

function appendShownText(tokens: ShownToken[], text: string): void {
  const folded = foldShownText(text);
  if (!folded) return;
  const last = tokens[tokens.length - 1];
  if (last?.[0] === "text") last[1] = `${last[1]} ${folded}`;
  else tokens.push(["text", folded]);
}

/**
 * Reads one tokenized text block the way `InlineCardMarkdown` draws it. Neighbouring inline
 * runs are one continuous string on screen — `case**fold**` draws `casefold` — so they are
 * collected into one run and folded together; only a code run breaks the run. A string
 * part is already tokenized: the fold here never re-reads it as Markdown, so a literally
 * drawn `\`` stays a literal backtick. A string folds to an image label only when the
 * drawing reported that exact position as an image part; every other string, including the
 * raw tail the tokenizer returns at its depth limit, is drawn text and is kept as is.
 */
function appendParts(tokens: ShownToken[], parts: readonly Part[], images?: ReadonlyMap<string, string>): void {
  let run = "";
  const walk = (list: readonly Part[], base: readonly number[]) => {
    for (let index = 0; index < list.length; index++) {
      const part = list[index]!;
      if (typeof part === "string") {
        run += images?.get([...base, index].join("/")) ?? part;
      } else if ("code" in part) {
        if (run) {
          appendShownText(tokens, run);
          run = "";
        }
        tokens.push(["code", part.code]);
      } else {
        walk(part.children, [...base, index]);
      }
    }
  };
  walk(parts, []);
  if (run) appendShownText(tokens, run);
}

/**
 * The runs the card draws for one block of the card, in order. Display parts that the
 * parser attaches come from the same report `OptionCard` draws (`answerCardText`), so a
 * fence it leaves unattached is absent here as well. Text parts go through the card's
 * tokenizer, which also turns an indented fence the parser left in the prose into code.
 * A table is folded, not compared verbatim: the approved base folded non-code case, and a
 * table that differs only in case was the same question.
 */
function shownTokens(parts: readonly OptionQuestionDisplayPart[] | undefined, fallback: string): ShownToken[] {
  const tokens: ShownToken[] = [];
  if (!parts) {
    const drawing = cardMarkdownWithImageSites(fallback);
    appendParts(tokens, drawing.parts, imageLabels(drawing.images));
    return tokens;
  }
  for (const part of parts) {
    if (part.kind === "text") {
      const drawing = cardMarkdownWithImageSites(part.text);
      appendParts(tokens, drawing.parts, imageLabels(drawing.images));
    } else if (part.kind === "code") tokens.push(["code", part.text]);
    else appendText(tokens, part.text);
  }
  return tokens;
}

/** The option as the card draws it: title and explanation are separate blocks. */
function optionShownTokens(
  option: OptionQuestion["options"][number],
  display: OptionQuestionDisplayText | undefined,
): ShownToken[] {
  const { title, explanation } = splitOptionExplanation(option, display);
  return shownTokens([{ kind: "text", text: title }, ...explanation], option.text);
}

function firstParsedQuestion(replyText: string) {
  let shown: OptionQuestionDisplayText | undefined;
  try {
    const set = parseOptionQuestions(replyText, (_question: OptionQuestion, text) => {
      shown ??= text;
    });
    return { question: set?.questions[0], shown };
  } catch {
    return undefined;
  }
}

/** One code run is drawn verbatim, so the stem text uses a placeholder where a run sits. */
const CODE_PLACEHOLDER = "\uE000";

/** Option tokens after the vocabulary fold: prose folds, code stays verbatim. */
function optionTokens(
  option: OptionQuestion["options"][number],
  display: OptionQuestionDisplayText | undefined,
): ShownToken[] {
  const tokens: ShownToken[] = [];
  for (const [kind, text] of optionShownTokens(option, display)) {
    if (kind === "code") {
      tokens.push([kind, text]);
      continue;
    }
    const folded = rephraseOptionVocabularyFold(text);
    if (folded) tokens.push([kind, folded]);
  }
  return tokens;
}

/** The stem as the comparison reads it: drawn prose and one placeholder per code run. */
function stemComparableText(tokens: readonly ShownToken[]): string {
  return tokens.map(([kind, text]) => kind === "code" ? CODE_PLACEHOLDER : text).join(" ");
}

/** The stem's code runs, verbatim and in order. */
function stemCodeKey(tokens: readonly ShownToken[]): string {
  return JSON.stringify(tokens.filter(([kind]) => kind === "code").map(([, text]) => text));
}

/**
 * One row's parsed comparison data, cached by row key beside `identity`. `identity` is the
 * opaque canonical signature `questionIdentity` exposes; the other fields let the queue
 * apply the full pairwise stem rule without parsing or tokenizing the reply again.
 */
export interface QuestionSignature {
  identity: string;
  comparableStem: string;
  stemCode: string;
  optionsKey: string;
}

function questionSignature(replyText: string | null | undefined): QuestionSignature | null {
  if (!replyText) return null;
  const first = firstParsedQuestion(replyText);
  const question = first?.question;
  if (!question || question.options.length < 2) return null;
  // The body must draw visible words of its own. A body that is only a link or an image
  // has none; a code span is visible even when its text looks like a link, and hasOwnText
  // reads the card's tokenizer sources, so a hidden link destination is never code.
  if (!hasOwnText(question.text)) return null;
  const shown = first?.shown;
  const stemTokens = shownTokens(answerCardStemParts(shown, question), question.text);
  const comparableStem = stemComparableText(stemTokens);
  const code = stemCodeKey(stemTokens);
  const options: Array<[string, ShownToken[]]> = question.options.map(option => [
    option.letter,
    optionTokens(option, shown),
  ]);
  const optionsKey = JSON.stringify(options);
  return {
    identity: JSON.stringify([rephraseQuestionKey(comparableStem), code, options]),
    comparableStem,
    stemCode: code,
    optionsKey,
  };
}

/**
 * A comparable identity for the reply's first question, or null when the reply has no
 * first question with at least two options. The string is opaque: callers only compare it.
 */
export function questionIdentity(replyText: string | null | undefined): string | null {
  return questionSignature(replyText)?.identity ?? null;
}

/**
 * True when two parsed rows ask the same first question: every option letter and folded
 * option text is equal in order, the stem's code runs are equal verbatim, and the stems are
 * equal under the same rule the last-time recall uses (`rephraseQuestionsEqual`). The
 * canonical identity is not the final answer here: its Japanese polite key folds a copula
 * and a verb onto one key, while this pairwise rule keeps them apart.
 */
export function sameQuestionSignature(left: QuestionSignature, right: QuestionSignature): boolean {
  if (left === right) return true;
  if (left.optionsKey !== right.optionsKey) return false;
  if (left.stemCode !== right.stemCode) return false;
  if (left.comparableStem === right.comparableStem) return true;
  return rephraseQuestionsEqual(left.comparableStem, right.comparableStem);
}

/**
 * Signatures are cached by the queue's row key, which already carries the reply text: a
 * redraw reads the stored signature, and a changed reply is a new key that parses once.
 * `retainQuestionIdentityKeys` drops the rows that left the list.
 */
const signatures = new Map<string, QuestionSignature | null>();

export function cachedQuestionSignature(rowKey: string, replyText: string | null | undefined): QuestionSignature | null {
  const cached = signatures.get(rowKey);
  if (cached !== undefined) return cached;
  const signature = questionSignature(replyText);
  signatures.set(rowKey, signature);
  return signature;
}

export function cachedQuestionIdentity(rowKey: string, replyText: string | null | undefined): string | null {
  return cachedQuestionSignature(rowKey, replyText)?.identity ?? null;
}

export function retainQuestionIdentityKeys(keys: readonly string[]): void {
  const live = new Set(keys);
  for (const key of [...signatures.keys()]) if (!live.has(key)) signatures.delete(key);
}

export function clearQuestionIdentityCache(): void {
  signatures.clear();
}
