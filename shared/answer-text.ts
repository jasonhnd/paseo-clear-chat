/**
 * Answer text grammar. One tokenizer for the ledger (`shared/decision-ledger.ts`),
 * the card (`client/option-session.ts`) and the partial-send formatter
 * (`shared/option-questions.ts`). Do not grow a second scanner beside this one.
 *
 * Summary (the full statement is "Answer text grammar" in `docs/DEVELOPMENT.md`):
 *
 * - An answer token is a question number (1–2 digits, ASCII or full-width), an optional
 *   list-punctuation gap, and one A–Z letter. Full-width digits (U+FF10–U+FF19) and
 *   full-width Latin letters fold to ASCII before the card or the ledger reads them,
 *   the same fold main's ledger already uses: `２` is 2 and `Ｂ` is B. A full-width
 *   comma does not become an ASCII comma. The letter ends at the next character.
 *   A following Latin letter means the letter started a word (`1A,Cs`, `1About`): not an answer.
 * - Between tokens the ledger still accepts main's separators, including the ideographic
 *   space U+3000, newlines, and `1A, 2B`.
 * - A hand-typed multiple answer is only the conservative run
 *   `number + letter (, letter)+`: ASCII comma, then either no space or exactly one
 *   U+0020, then a letter that is one of that question's own options. After every extra
 *   letter the next thing is another comma, the end, whitespace then the end, whitespace
 *   then a parenthetical note, or whitespace then the next numbered token.
 *   `1A, B is better`, `1A, B 是更好的选择`, `1A, Cost matters` and `1A,Cs` are a single
 *   letter plus a note. A duplicate letter aborts the run. Without a card (no option
 *   list) a comma run is never multiple.
 * - The card restores a hand-typed message only when it is nothing but those tokens,
 *   full-width digits and letters included, so `１Ａ ２Ｂ` and `1A,C ２Ｂ` select the
 *   same answers the ledger records. Main's card matched ASCII only and left a
 *   full-width number unselected. Trailing prose or other punctuation leaves the card
 *   unselected, exactly as main did. `1A, 2B` / `1A,2B`, a conservative run and a
 *   parenthetical note after a letter (`2B (先备份)`) are the extensions. A multiple run
 *   always names its question: `Ａ,Ｃ` on a one-question card is not a multiple answer,
 *   and a bare single letter keeps main's one-question form. Between tokens the folded
 *   path takes only the ledger's whitespace (space, tab, the ideographic space U+3000,
 *   newlines); a nonbreaking space is not a separator, so `１Ａ\u00A0２Ｂ` stays
 *   unselected while the ledger keeps Q1 and the rest as its note. A conservative run is
 *   an answer shape only when this tokenizer restores the whole message. A run starts
 *   only at a token boundary (the start, a card gap, or the comma before the next
 *   question number), and every extra letter must be one the question offers; with no
 *   such run, main's two shape checks answer (`1A, D 2B` stays a shape through its later
 *   `2B`). Leftover text (`1A,C hello`, `1A,C 2B hello`) is not an answer shape, and a
 *   prefix run cannot lock an empty card.
 * - A note in parentheses uses main's depth scan (a backslash is an ordinary character).
 *   The formatter escapes a note only when its full-width parentheses are unbalanced, and
 *   the reader decodes that form only when it closes later than main's scan and re-encodes
 *   to the same bytes. A card message never carries a half-width bracket inside a note
 *   (`normalizeNote` turns them into full-width ones), so main's scan finds its closing
 *   bracket and one note is never split into a second answer.
 * - A written-answer block marker (`2C：`, `A3I：`, full-width included) is escaped with
 *   an odd run of at least three backslashes so a legacy single backslash is left alone.
 *   Partial sends keep the body bytes (no trim, no newline rewrite). The synthetic letter
 *   after H is I.
 * - Single mode never emits more than the first letter. A settled send freezes only the
 *   choices that validation kept; an echo cannot paint a letter the payload omitted.
 */

export type LetterOffered = (questionNumber: number, letter: string) => boolean;

const LATIN = /^[A-Za-z]$/;
const LETTER = /^[A-Za-zＡ-Ｚａ-ｚ]$/;
const DIGIT = /^[0-9０-９]$/;

/** A block-looking line at the start of a body or after a blank line. */
export const CUSTOM_BLOCK_LINE = /(^|\n\n)([A-ZＡ-Ｚ]?[0-9０-９]*[A-ZＡ-Ｚ])(\\*)：/g;

export function normalizedLetter(raw: string): string {
  const code = raw.charCodeAt(0);
  if (code >= 0xff21 && code <= 0xff3a) return String.fromCharCode(code - 0xff21 + 65);
  if (code >= 0xff41 && code <= 0xff5a) return String.fromCharCode(code - 0xff41 + 65);
  return raw.toUpperCase();
}

function isWhitespace(char: string | undefined): boolean {
  return char !== undefined && /^\s$/.test(char);
}

/** A question number and a letter at `index`, not a word (`2Build`). */
function looksLikeNumberedAnswer(value: string, index: number): boolean {
  let cursor = index;
  let digits = "";
  while (cursor < value.length && DIGIT.test(value[cursor]!)) {
    digits += value[cursor]!;
    cursor += 1;
  }
  if (digits.length === 0 || digits.length > 2) return false;
  const letter = value[cursor];
  if (letter === undefined || !LETTER.test(letter)) return false;
  const next = value[cursor + 1];
  return next === undefined || !LATIN.test(next);
}

/**
 * After an extra multi letter: end, another comma, or whitespace followed by the end,
 * a note, or the next numbered answer. A word in any script (`is better`, `是更好`) is not.
 */
function multiFollowerOk(value: string, afterLetter: number): boolean {
  if (afterLetter >= value.length) return true;
  const char = value[afterLetter]!;
  if (char === ",") return true;
  if (!isWhitespace(char)) return false;
  let cursor = afterLetter;
  while (cursor < value.length && isWhitespace(value[cursor])) cursor += 1;
  if (cursor >= value.length) return true;
  if (value[cursor] === "(" || value[cursor] === "（") return true;
  return looksLikeNumberedAnswer(value, cursor);
}

/**
 * The conservative comma run starting at the first letter. Null means "not multiple":
 * the caller keeps main's one-letter read. Every extra letter must be offered.
 */
export function readConservativeMulti(
  value: string,
  letterIndex: number,
  first: string,
  offered: (letter: string) => boolean,
): { letters: string[]; after: number } | null {
  if (!offered(first)) return null;
  const letters = [first];
  let cursor = letterIndex + 1;
  let consumed = false;
  while (value[cursor] === ",") {
    const afterComma = cursor + 1;
    let probe = afterComma;
    if (value[probe] === " ") probe += 1;
    // Two ASCII spaces, a tab, or an ideographic space is not the conservative gap.
    if (value[probe] === " " || (probe !== afterComma && value[afterComma] !== " ")) return null;
    if (probe === afterComma && value[probe] !== undefined && value[probe] !== value[probe]!.trim() && value[probe] !== ",") {
      // A non-space gap (tab, ideographic space) sits where the one optional space would be.
      if (isWhitespace(value[probe]) && value[probe] !== " ") return null;
    }
    const raw = value[probe];
    if (raw === undefined || !LETTER.test(raw)) return null;
    const letter = normalizedLetter(raw);
    const next = value[probe + 1];
    if (next !== undefined && LATIN.test(next)) return null;
    if (letters.includes(letter)) return null;
    if (!multiFollowerOk(value, probe + 1)) return null;
    if (!offered(letter)) return null;
    letters.push(letter);
    cursor = probe + 1;
    consumed = true;
    if (value[cursor] !== ",") break;
  }
  return consumed ? { letters, after: cursor } : null;
}

function noteBalanced(note: string): boolean {
  let depth = 0;
  for (const char of note) {
    if (char === "(" || char === "（") depth += 1;
    else if (char === ")" || char === "）") {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/** Escape parentheses only when they are unbalanced. A backslash stays a backslash. */
export function escapeNote(note: string): string {
  if (noteBalanced(note)) return note;
  return note.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)")
    .replace(/（/g, "\\（").replace(/）/g, "\\）");
}

export function unescapeNote(note: string): string {
  return note.replace(/\\([()（）\\])/g, "$1");
}

/**
 * The note the card sends and saves: one line, at most 200 characters, and no bracket the
 * answer's own parenthetical could pair with. Every `(` and `)` becomes `（` and `）`; a
 * bracket that is still unpaired after that is written with the small parenthesis `﹙`/`﹚`,
 * which is not a structural bracket at all. The input keeps what the reader typed; this rule
 * runs when the note leaves the card (message and draft).
 */
export function normalizeNote(raw: string): string {
  const folded = raw.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
  const chars = Array.from(folded).slice(0, 200).join("").replace(/\(/g, "（").replace(/\)/g, "）").split("");
  // Only brackets that still cannot pair up become the small form; a matched pair stays
  // full-width, and the note keeps the reader's own words.
  const open: number[] = [];
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index]!;
    if (char === "（") open.push(index);
    else if (char === "）") {
      if (open.length) open.pop();
      else chars[index] = "﹚";
    }
  }
  for (const index of open) chars[index] = "﹙";
  return chars.join("");
}

function skipNoteGap(value: string, index: number): number {
  let cursor = index;
  while (cursor < value.length) {
    const char = value[cursor]!;
    if (char === " " || char === "\t" || char === "\u3000" || char === "." || char === "。"
      || char === "!" || char === "！" || char === "?" || char === "？" || char === "…") {
      cursor += 1;
      continue;
    }
    break;
  }
  return cursor;
}

/** Main's depth scan: a backslash does not protect a parenthesis. */
function legacyNote(value: string, openAt: number): { raw: string; next: number } | null {
  let depth = 0;
  for (let end = openAt; end < value.length; end += 1) {
    const char = value[end]!;
    if (char === "(" || char === "（") depth += 1;
    else if (char === ")" || char === "）") {
      depth -= 1;
      if (depth === 0) return { raw: value.slice(openAt + 1, end), next: end + 1 };
    }
  }
  return null;
}

/** The formatter's escapes only. Any other backslash means this is not that form. */
function encoderNote(value: string, openAt: number): { raw: string; next: number } | null {
  let depth = 0;
  for (let end = openAt; end < value.length; end += 1) {
    const char = value[end]!;
    if (char === "\\") {
      const next = value[end + 1];
      if (next === undefined || !"\\()（）".includes(next)) return null;
      end += 1;
      continue;
    }
    if (char === "(" || char === "（") depth += 1;
    else if (char === ")" || char === "）") {
      depth -= 1;
      if (depth === 0) return { raw: value.slice(openAt + 1, end), next: end + 1 };
    }
  }
  return null;
}

/**
 * The parenthetical note after a letter. Legacy text closes where main closed. The escaped
 * form is used only when it closes later and re-encodes to itself: main's scan wins wherever
 * both are possible, so one note is never split into a fake second answer. A card message
 * carries no half-width bracket inside a note (`normalizeNote`), so main's scan finds the
 * real closing bracket there.
 */
export function readParenthetical(value: string, index: number): { note: string; next: number } | null {
  const cursor = skipNoteGap(value, index);
  const open = value[cursor];
  if (open !== "(" && open !== "（") return null;
  const legacy = legacyNote(value, cursor);
  const encoded = encoderNote(value, cursor);
  if (encoded && (!legacy || encoded.next > legacy.next)) {
    const decoded = unescapeNote(encoded.raw);
    if (escapeNote(decoded) === encoded.raw) return { note: decoded.trim(), next: encoded.next };
  }
  if (!legacy) return null;
  return { note: legacy.raw.trim(), next: legacy.next };
}

function encodeMarkerSlashes(count: number): string {
  return "\\".repeat(count * 2 + 3);
}

/** Escape a block-looking line. Legacy one- and two-backslash colons are not this encoding. */
export function escapeCustomContent(content: string): string {
  return content.replace(CUSTOM_BLOCK_LINE, (_match, lead: string, token: string, slashes: string) => {
    return `${lead}${token}${encodeMarkerSlashes(slashes.length)}：`;
  });
}

export function unescapeCustomContent(content: string): string {
  return content.replace(/(^|\n\n)([A-ZＡ-Ｚ]?[0-9０-９]*[A-ZＡ-Ｚ])(\\+)：/g, (match, lead: string, token: string, slashes: string) => {
    if (slashes.length < 3 || slashes.length % 2 === 0) return match;
    const kept = "\\".repeat((slashes.length - 3) / 2);
    return `${lead}${token}${kept}：`;
  });
}

export interface CardQuestionRef {
  /** Upper-case identifier the card expects (`1`, or a legacy `A1`). */
  identifier: string;
  /** Option letters this question offers, upper case. The synthetic letter is not included. */
  letters: readonly string[];
}

/**
 * Main's card match: every whitespace-separated part is exactly an optional identifier
 * plus one letter. Ideographic spaces split, because they are `\s`.
 */
function mainCardChoices(text: string, questions: readonly CardQuestionRef[]): Record<number, string> {
  const identifiers = questions.map(question => question.identifier);
  const parts = text.trim().toUpperCase().split(/\s+/);
  const choices: Record<number, string> = {};
  for (const part of parts) {
    if (!part) continue;
    const match = /^([A-Z]?[0-9]+)?([A-H])$/.exec(part);
    if (!match) return {};
    const index = match[1] === undefined && questions.length === 1 ? 0 : identifiers.indexOf(match[1] ?? "");
    if (index < 0 || choices[index] !== undefined || !questions[index]!.letters.includes(match[2]!)) return {};
    choices[index] = match[2]!;
  }
  return choices;
}

interface CardToken {
  index: number;
  letters: string[];
  note: string | null;
  next: number;
}

function readCardToken(value: string, index: number, questions: readonly CardQuestionRef[], source?: string): CardToken | null {
  const id = /^(?:[A-Z][0-9]+|[0-9]+)/.exec(value.slice(index));
  let cursor = index;
  const identifier = id ? id[0] : "";
  if (id) cursor += id[0].length;
  const raw = value[cursor];
  if (raw === undefined || !/^[A-H]$/.test(raw)) return null;
  if (value[cursor + 1] !== undefined && /^[A-Z]$/.test(value[cursor + 1]!)) return null;
  const questionIndex = identifier === "" && questions.length === 1
    ? 0
    : questions.findIndex(question => question.identifier === identifier);
  if (questionIndex < 0) return null;
  const offered = (letter: string) => questions[questionIndex]!.letters.includes(letter);
  const multi = readConservativeMulti(value, cursor, raw, offered);
  // A multiple run always names its question: `Ａ,Ｃ` on a one-question card is not
  // `A,C` and must not lock the card (main left it unselected too). A bare single
  // letter keeps main's one-question form.
  if (multi && identifier === "") return null;
  const letters = multi ? multi.letters : [raw];
  let next = multi ? multi.after : cursor + 1;
  if (!letters.every(offered)) return null;
  // The card's own `2B (…)`: read the whole note here so its letters are never
  // mistaken for the next answer, and so the card shows the note after a reload. The
  // tokenizer runs on upper-cased text; the note keeps the reader's own case.
  const note = readParenthetical(value, next);
  if (note) {
    const literal = source !== undefined ? readParenthetical(source, next) : null;
    return { index: questionIndex, letters, note: literal?.note ?? note.note, next: note.next };
  }
  return { index: questionIndex, letters, note: null, next };
}

/**
 * Extensions main's split does not restore: a comma before the next question number,
 * and a conservative multiple run. Anything else returns null so the caller keeps main.
 */
/** Full-width digits and Latin letters fold to ASCII. A full-width comma is left alone. */
function foldFullWidth(text: string): string {
  return text.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10))
    .replace(/[Ａ-Ｚａ-ｚ]/g, letter => normalizedLetter(letter));
}

/** The ledger's whitespace between tokens. A nonbreaking space is deliberately not one. */
function isCardGap(char: string | undefined): boolean {
  return char === " " || char === "\t" || char === "\u3000" || char === "\r" || char === "\n";
}

/** Choices and notes one card restore carries; both keyed by question index. */
export interface CardRestore {
  /** `B` or a comma run (`A,C`). */
  choices: Record<number, string>;
  notes: Record<number, string>;
}

function extendedCardRestore(text: string, questions: readonly CardQuestionRef[]): CardRestore | null {
  const source = text.trim();
  const value = foldFullWidth(source).toUpperCase();
  if (!value) return null;
  const restore: CardRestore = { choices: {}, notes: {} };
  let cursor = 0;
  while (cursor < value.length) {
    const token = readCardToken(value, cursor, questions, source);
    if (!token || restore.choices[token.index] !== undefined) return null;
    restore.choices[token.index] = token.letters.join(",");
    if (token.note) restore.notes[token.index] = token.note;
    cursor = token.next;
    if (cursor >= value.length) break;
    if (isCardGap(value[cursor])) {
      while (cursor < value.length && isCardGap(value[cursor])) cursor += 1;
      if (cursor >= value.length) break;
      continue;
    }
    if (value[cursor] === ",") {
      let next = cursor + 1;
      if (value[next] === " ") next += 1;
      if (value[next] === " ") return null;
      if (!/^(?:[A-Z][0-9]+|[0-9]+)/.test(value.slice(next))) return null;
      cursor = next;
      continue;
    }
    return null;
  }
  return Object.keys(restore.choices).length ? restore : null;
}

/** Card restore. Main's split wins when it matches; the grammar only adds the extensions. */
export function matchCardRestore(text: string, questions: readonly CardQuestionRef[]): CardRestore {
  const main = mainCardChoices(text, questions);
  if (Object.keys(main).length) return { choices: main, notes: {} };
  return extendedCardRestore(text, questions) ?? { choices: {}, notes: {} };
}

/** The letters a hand-typed message restores on this card; main's result when it matches. */
export function matchCardChoices(text: string, questions: readonly CardQuestionRef[]): Record<number, string> {
  return matchCardRestore(text, questions).choices;
}

/** One `1A`, `2B,C` or `2B (note)` token of an answer message's header. */
export interface AnswerHeaderToken {
  /** `2` or `A3`; empty for an unnumbered question. */
  identifier: string;
  letters: string[];
  note: string | null;
}

/**
 * Read the header of a formatter message (`1B (note) 2I`) as tokens. Tokens are separated
 * by whitespace; a note is read with `readParenthetical`, so a literal `C:\` before the
 * closing bracket is not an escape and the note's own letters never start a token.
 */
export function readAnswerHeader(value: string): AnswerHeaderToken[] | null {
  const tokens: AnswerHeaderToken[] = [];
  let cursor = 0;
  while (cursor < value.length) {
    if (cursor > 0) {
      if (!isCardGap(value[cursor])) return null;
      while (cursor < value.length && isCardGap(value[cursor])) cursor += 1;
      if (cursor >= value.length) break;
    }
    const id = /^(?:[A-Z][0-9]+|[0-9]+)/.exec(value.slice(cursor));
    const identifier = id ? id[0] : "";
    let at = cursor + identifier.length;
    const raw = value[at];
    if (raw === undefined || !/^[A-Z]$/.test(raw) || (value[at + 1] !== undefined && /^[A-Z]$/.test(value[at + 1]!))) return null;
    const letters = [raw];
    let after = at + 1;
    while (value[after] === ",") {
      const next = value[after + 1];
      if (next === undefined || !/^[A-Z]$/.test(next) || (value[after + 2] !== undefined && /^[A-Z]$/.test(value[after + 2]!))) return null;
      letters.push(next);
      after += 2;
    }
    const note = readParenthetical(value, after);
    tokens.push({ identifier, letters, note: note?.note ?? null });
    cursor = note ? note.next : after;
  }
  return tokens.length ? tokens : null;
}

/**
 * Does the message hold a conservative multiple run (`1A,C`)? Syntactic: the letters are
 * not checked against a card here, because a run only changes the shape decision when
 * the whole message restores on one. Used by `containsAnswerShape`.
 */
export function containsMultipleRun(text: string): boolean {
  const value = foldFullWidth(text.trim()).toUpperCase();
  for (let start = 0; start < value.length; start += 1) {
    if (!DIGIT.test(value[start]!)) continue;
    let cursor = start;
    while (cursor < value.length && DIGIT.test(value[cursor]!)) cursor += 1;
    if (cursor - start > 2) continue;
    const raw = value[cursor];
    if (raw === undefined || !/^[A-H]$/.test(raw)) continue;
    const next = value[cursor + 1];
    if (next !== undefined && /^[A-Z]$/.test(next)) continue;
    if (readConservativeMulti(value, cursor, raw, () => true)) return true;
  }
  return false;
}

/**
 * A conservative run this card can actually restore. The run must start at a token
 * boundary (the start, a card gap, or the comma before another question number), and
 * every extra letter must be one the question offers. Main's shape check still answers
 * for a comma that only introduces prose (`1A, D 2B` when D is not an option).
 */
function containsCardMultipleRun(text: string, questions: readonly CardQuestionRef[]): boolean {
  const value = foldFullWidth(text.trim()).toUpperCase();
  for (let start = 0; start < value.length; start += 1) {
    const before = start === 0 ? undefined : value[start - 1];
    if (before !== undefined && !isCardGap(before) && before !== ",") continue;
    const token = readCardToken(value, start, questions);
    if (token && token.letters.length > 1) return true;
  }
  return false;
}

/**
 * Main's answer-shape test, byte for byte, for every message without a recognized
 * multiple run. A run is an answer shape only when `questions` are supplied and this
 * tokenizer restores the whole message, so on a card `1A,C 2B hello` stays ordinary chat
 * while `1A,C 2B` locks; `1A, Cost matters` keeps main's prose-with-a-note read. Without
 * a card's option list the run rule does not apply and main's two checks answer.
 */
export function containsAnswerShape(text: string, questions?: readonly CardQuestionRef[]): boolean {
  const refs = questions !== undefined && questions.length > 0 ? questions : undefined;
  if (refs && containsCardMultipleRun(text, refs)) {
    return Object.keys(matchCardChoices(text, refs)).length > 0;
  }
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  if (/^(?:[A-Z]?\d+[A-H](?:\s+|$))+/i.test(firstLine.trim())) return true;
  if (text.split(/\s+/).some(raw => /^[A-Z]?[0-9]+[A-H]$/i.test(raw.replace(/^[.,;:!?()[\]"']+|[.,;:!?()[\]"']+$/g, "")))) return true;
  return refs !== undefined && Object.keys(matchCardChoices(text, refs)).length > 0;
}
