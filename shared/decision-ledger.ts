import {
  readConservativeMulti,
  readParenthetical,
  type LetterOffered,
} from "./answer-text";
import type { AnswerTurnOutcome } from "./answer-outcome";
import {
  formatOptionAnswer,
  optionLine,
  parseOptionQuestions,
  questionNumber,
  unescapeCustomContent,
  type OptionChoice,
  type OptionQuestionSet,
} from "./option-questions";

/**
 * What one of the person's messages decided, read from the agent reply that asked.
 *
 * A decision is a message that answers a lettered question card: the answer the card sent, or
 * the same shape typed by hand (`1A 2B`, `a`, `1a 2b`, `1A and one more thing`, `选 B`,
 * `go with B`). The caller supplies the nearest agent reply before that message; this module
 * parses that reply with the same option-card reader the card uses, so a question title, a
 * letter and an option's own text mean the same thing here as on screen.
 *
 * What counts as answering a card (rule v2):
 * 1. The message starts (leading whitespace allowed) with one or more answers. An answer is a
 *    question number (half or full width), an optional gap, and one Latin letter. The gap is
 *    whitespace and any of `. 。 ) ） 、 - : ： , ， ; ；`.
 * 2. The character right after the letter must not be a Latin letter; anything else - space,
 *    any punctuation including `! ！ ? ？ … （ (`, a CJK character, the end - is fine. One
 *    exception: when the number and the letter were separated by spaces only, and the letter
 *    is followed by a space and a Latin word, the whole message is an English sentence and not
 *    an answer (`1 I think`, `1 a lot`).
 * 3. Between answers: whitespace, newlines and those same separators. Everything after the
 *    last answer, once its leading punctuation and whitespace are dropped, is the person's own
 *    words and belongs to the last question they answered.
 * 4. The letter must be an option the question really offers, or the card's own "write my own"
 *    slot in the card's own block layout (`1I` then a blank line then `1I：` and the text). An
 *    answer written tight whose letter no question offers (`1H`) is kept unmatched.
 * 5. A bare letter counts only when the whole message is that letter, with nothing but
 *    whitespace and punctuation around it (`a`, `a.`, `a！`); `a bit.`, `a, because …`, `a b.`
 *    are prose. With one question it answers that question; with several it is kept as one
 *    unmatched record that says how many questions it could have meant.
 * 6. A short lead-in choice is read as an unnumbered answer, and only when the whole message
 *    is one lead-in word or phrase, one option letter, and at most a sentence-final particle
 *    or punctuation. The fixed lists: Chinese `选`, `就` (optionally with `选`/`用`/`要`),
 *    `用`, `要`, after an optional `我`/`那`, with an optional `吧`/`呀`/`啊`/`了`/`哦`/`呗`;
 *    English `choose`, `pick`, `use`, `take`, `go with` after an optional
 *    `I`/`I'll`/`let's`/`let us` (optionally followed by `option`); Japanese `Aで`,
 *    `Aにします`, `Aでお願いします`, `Aを選びます` and the same family. A question mark, a
 *    second letter, any other word before or after, or a card whose several questions all
 *    offer that letter is not read (a bare letter keeps its unmatched record, rule 5).
 *    Widening these lists is its own change.
 * 7. Pairing: the answer belongs to the card in the nearest agent reply before it. When that
 *    reply carries no questions (the agent said something else in between), up to three more
 *    replies back are tried and the nearest one that carries a card is used. The look-back
 *    stops at another of the person's own answers: a later answer never reaches past an
 *    earlier one. When no reply in reach carries a card, the message is still recorded as an
 *    unmatched answer (`answered 1A (question not matched)`) so it is never silently lost -
 *    except a bare letter or a short lead-in choice (rule 6), which without a card is far more
 *    likely to be ordinary chat.
 * A letter is never guessed: a numbered answer that names no question is kept as `unmatched`
 * with the person's own words and the letter alone.
 *
 * Title preference: the bold `**1）…**` line an agent writes above its options is the title,
 * the last such line before those option lines; a numbered body list earlier in the reply does
 * not become the title. Without that line the parsed question's own first sentence is used.
 *
 * This file is shared, so the plugin server may read a reply too; it imports no host module and
 * no Node built-in.
 */

export type DecisionSource = "card" | "typed";

/** One answer read from a message: the number the person wrote (or null), letter and extras. */
export interface AnswerPart {
  /** The question number as written, or null for a bare letter or a short lead-in choice. */
  number: number | null;
  letter: string;
  /** Every letter of a multiple answer (`1A,C`), first letter included. */
  letters?: string[];
  /** True when a space sat between the number and the letter: `1 I …`, not the card's `1I`. */
  spaced: boolean;
  /** Text in parentheses right after the letter, as the card writes a note. */
  note: string | null;
  /** The body of a custom ("Other") answer, when the message used the card's block layout. */
  custom: string | null;
  /** Read from a short lead-in phrase naming one option (rule 6), not from a bare letter. */
  leadIn?: true;
}

export interface ParsedAnswer {
  parts: AnswerPart[];
  /** Everything after the answers, in the person's own words. */
  prose: string | null;
  /** The whole message was one letter (rule 5) or a short lead-in choice (rule 6), so the
   * question is not named. */
  bare: boolean;
}

/**
 * The card question as it was shown. Kept beside the answer so a later card can recognise the
 * same question and reopen what it asked; the ledger's own display uses the short
 * `questionTitle`, and this copy is never rewritten from the current reply.
 */
export interface DecisionQuestion {
  /** The question text, as the card showed it above its options. */
  text: string;
  options: Array<{ letter: string; text: string }>;
}

/** A decision as the archive stores it, before its key is computed. */
export interface DecisionRow {
  /** Milliseconds since the epoch of the person's message. */
  at: number;
  /** The conversation the message belongs to. */
  agentId: string;
  /**
   * The agent's working directory from the host snapshot (`PluginAgentSnapshot.cwd`). This is
   * the project identity the "last time" hint matched on before `projectRoot` existed. Null
   * when the caller had no snapshot; such a record never matches. Optional absence also marks
   * records written before the field existed.
   */
  project?: string | null;
  /**
   * The repository root of the conversation's workspace, when the host could resolve one
   * (`server/workspace-roots.ts`). Every worktree of one git repository writes the same value,
   * so their decisions are one project's. Absent on a non-git workspace and on every record
   * written before this field existed; such a record matches only through its `project`.
   */
  projectRoot?: string | null;
  /** The conversation's workspace has no project (Paseo 0.22 project-less workspace). */
  projectless?: true;
  title: string | null;
  /** The host's message identity when the timeline carried one. */
  messageId: string | null;
  /** 1-based question number; the number the person wrote when it matched no question; 0 when
   * a bare letter could belong to any of several. */
  question: number;
  /** Set when a bare letter answered a card with several questions and none can be chosen. */
  ambiguousQuestions?: number | null;
  questionTitle: string | null;
  /** The first letter; a single answer's only letter. */
  letter: string;
  /** A multiple answer's letters in the order written (`1A,C` -> `["A","C"]`). Absent on
   * single answers and on records written before multiple selection existed. */
  letters?: string[];
  /** The option's own text, or a custom answer's body. A multiple answer joins each chosen
   * option's text with `"; "`. Null when unmatched. */
  optionText: string | null;
  /** The question as the card showed it, for the "last time" hint. Null when unmatched. */
  cardQuestion?: DecisionQuestion | null;
  /** The person's note in parentheses, or the prose they added after the answer. */
  note: string | null;
  source: DecisionSource;
  unmatched: boolean;
  /** The person's message, exactly as it was sent. */
  text: string;
}

/** The answer a change replaced: what the card held before the person changed it. */
export interface DecisionAnswerBefore {
  letter: string;
  /** Every letter of a multiple answer, first letter included. */
  letters?: string[];
  /** Milliseconds since the epoch of the replaced answer's message. */
  at: number;
}

/** The change that replaced this answer: what the card holds now, and when it was changed. */
export interface DecisionAnswerAfter extends DecisionAnswerBefore {
  /** The key of the decision that replaced this one. */
  key: string;
}

export interface DecisionRecord extends DecisionRow {
  /** Stable identity: conversation, message and question number. Never the text. */
  key: string;
  /**
   * The key of the decision this message changed (`Change answer`). Absent on ordinary
   * answers and on records written before this field existed. A record that carries it is
   * the later half of a change: readers that show only the last answer hide the record named
   * here, inside the same week or the same project, and never rewrite either one.
   */
  supersedes?: string;
  /** The answer `supersedes` named, kept for display (`changed from B · Tue`). */
  changedFrom?: DecisionAnswerBefore;
  /** Set on the answer a later change replaced; the day view names the change with it. */
  supersededBy?: DecisionAnswerAfter;
  /** The timeline carried a card-send client ID separately from its own message ID. */
  cardSent?: true;
  /** A host turn whose opener is this message, when the lifecycle hooks observed it. */
  turnId?: string;
  /** Terminal facts only. In-progress status is read from the live turn, never from disk. */
  outcome?: AnswerTurnOutcome;
}

export interface ExchangeInput {
  /** The nearest agent reply before the message; null when there is none. */
  replyText?: string | null;
  /** Agent replies before the message, nearest first, for the look-back in rule 7. */
  replyTexts?: readonly string[];
  /** The person's message. */
  messageText: string;
  at: number;
  agentId: string;
  /** The agent's cwd from the host snapshot; the project identity for the recall hint. */
  project?: string | null;
  /** The repository root of the agent's workspace; worktrees of one repository share it. */
  projectRoot?: string | null;
  /** The conversation's workspace has no project (Paseo 0.22 project-less workspace). */
  projectless?: boolean;
  title: string | null;
  messageId: string | null;
}

/**
 * Between two answers: whitespace, newlines, and every punctuation people put between them.
 * `1A！2B` and `1A, 2B` are one message with two answers, so a closing mark cannot end the run.
 */
const SEPARATORS = /[ \t\u3000\r\n,，、;；.。:：|/\-()（）!！?？…]+/;
/** What may sit between a question number and its letter: spaces and list punctuation. */
const NUMBER_GAP = /[ \t\u3000.。、:：\-()）,，;；]+/;
const TERMINAL = /[.。!！?？…]+/;
const DIGIT = /[0-9０-９]/;
/** A Latin letter, which after an answer letter means that letter started a word. */
const LATIN = /^[A-Za-z]$/;
/** The whole message is one letter, with only spaces and punctuation around it. */
const BARE_LETTER = /^[\s\p{P}]*([A-Za-zＡ-Ｚａ-ｚ])[\s\p{P}]*$/u;
// A-Z, because a card's "write my own" slot is the letter after its last option: a question
// with A-H options answers I. Options themselves stay A-H; anything else is unmatched.
const LETTER = /^[A-Za-zＡ-Ｚａ-ｚ]$/;
const MAX_ANSWER_NUMBER = 99;
/** How many replies further back an answer may look for the card that asked it. */
export const MAX_REPLY_LOOKBACK = 3;

/** `A`-`Z`, full-width included, always upper case. */
function normalizedLetter(raw: string): string {
  const code = raw.charCodeAt(0);
  if (code >= 0xff21 && code <= 0xff3a) return String.fromCharCode(code - 0xff21 + 65);
  if (code >= 0xff41 && code <= 0xff5a) return String.fromCharCode(code - 0xff41 + 65);
  return raw.toUpperCase();
}

function skipSeparators(value: string, index: number): number {
  let cursor = index;
  while (cursor < value.length) {
    const match = SEPARATORS.exec(value.slice(cursor));
    if (!match || match.index !== 0) break;
    cursor += match[0].length;
  }
  return cursor;
}

function skipNumberGap(value: string, index: number): number {
  let cursor = index;
  while (cursor < value.length) {
    const match = NUMBER_GAP.exec(value.slice(cursor));
    if (!match || match.index !== 0) break;
    cursor += match[0].length;
  }
  return cursor;
}

/** A number at `index`, ASCII or full-width, up to two digits. */
function numberAt(value: string, index: number): { number: number; next: number } | null {
  let cursor = index;
  let digits = "";
  while (cursor < value.length && DIGIT.test(value[cursor]!)) {
    digits += value[cursor]!;
    cursor += 1;
  }
  if (digits.length === 0 || digits.length > 2) return null;
  const plain = digits.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10));
  const number = Number(plain);
  if (!Number.isSafeInteger(number) || number <= 0 || number > MAX_ANSWER_NUMBER) return null;
  return { number, next: cursor };
}

function letterAt(value: string, index: number): string | null {
  const raw = value[index];
  return raw !== undefined && LETTER.test(raw) ? normalizedLetter(raw) : null;
}

/** The note in parentheses directly after a letter. See `readParenthetical`. */
function parenthesized(value: string, index: number): { note: string; next: number } | null {
  return readParenthetical(value, index);
}

/**
 * The card's custom-answer layout: an index line, a blank line, then one `1C：` block per
 * custom answer. Returns the blocks keyed by `${number}${letter}`, or null when the message
 * is not that layout.
 */
function customBlocksOf(value: string): Map<string, string> | null {
  const split = value.indexOf("\n\n");
  if (split < 0) return null;
  const body = value.slice(split + 2);
  const pattern = /(?:^|\n\n)([0-9０-９]{1,2})([A-ZＡ-Ｚ])：\n([\s\S]*?)(?=\n\n[0-9０-９]{1,2}[A-ZＡ-Ｚ]：\n|$)/g;
  const blocks = new Map<string, string>();
  for (const match of body.matchAll(pattern)) {
    const number = match[1]!.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10));
    const content = unescapeCustomContent(match[3]!.trim());
    if (content) blocks.set(`${Number(number)}${normalizedLetter(match[2]!)}`, content);
  }
  return blocks.size > 0 ? blocks : null;
}

/**
 * Read a message as one or more answers. A bare letter counts only when it stands alone
 * (`a`, `a.`, `a (note)`); a letter inside a sentence stays ordinary prose. A numbered answer
 * (`1A`, `2b`) counts with text after it, which becomes the note.
 */
/**
 * The token scanner behind rule 1 and 2: numbers followed by a letter, back to back.
 * Returns where the run of answers ends so the rest of the message can be read as the
 * person's own words.
 */
function scanAnswers(value: string, blocks: Map<string, string> | null, offered?: LetterOffered): { parts: AnswerPart[]; end: number } | null {
  const parts: AnswerPart[] = [];
  let index = 0;
  let end = 0;
  while (index < value.length) {
    const cursor = skipSeparators(value, index);
    end = cursor;
    const number = numberAt(value, cursor);
    if (!number) break;
    const gapStart = number.next;
    const letterStart = skipNumberGap(value, gapStart);
    const letter = letterAt(value, letterStart);
    if (!letter) break;
    // Multiple only in the conservative form, and only when every letter is an option
    // the question offers. Otherwise the comma stays a separator, as it does on main.
    const multi = offered
      ? readConservativeMulti(value, letterStart, letter, candidate => offered(number.number, candidate))
      : null;
    const letters = multi ? multi.letters : [letter];
    const after = multi ? multi.after : letterStart + 1;
    // Rule 2: the letter may not run into another Latin letter - that is the start of a word.
    const nextChar = value[after];
    if (nextChar !== undefined && LATIN.test(nextChar)) break;
    const gap = value.slice(gapStart, letterStart);
    const spaced = gap.length > 0 && /^[ \t\u3000]*$/.test(gap);
    // Rule 2's exception: a number and a letter separated only by a space, followed by a
    // space and a Latin word, is an English sentence (`1 I think`, `1 a lot`), not an answer.
    if (spaced && latinWordAfterSpace(value, after)) {
      if (parts.length === 0) return null;
      break;
    }
    let note: string | null = null;
    let next = after;
    const parenthetical = parenthesized(value, after);
    if (parenthetical) {
      // The card writes `1A (a note)`; that note belongs to this answer, not to the message.
      note = parenthetical.note;
      next = parenthetical.next;
    }
    const key = `${number.number}${letter}`;
    parts.push({ number: number.number, letter, ...(letters.length > 1 ? { letters } : {}), spaced, note, custom: blocks?.get(key) ?? null });
    index = next;
    end = next;
  }
  return parts.length > 0 ? { parts, end } : null;
}

/** A space, then a word of Latin letters: what makes `1 a lot` an English sentence. */
function latinWordAfterSpace(value: string, index: number): boolean {
  let cursor = index;
  const first = value[cursor];
  if (first !== " " && first !== "\t" && first !== "\u3000") return false;
  while (cursor < value.length && (value[cursor] === " " || value[cursor] === "\t" || value[cursor] === "\u3000")) cursor += 1;
  return LATIN.test(value[cursor] ?? "");
}

/** A short lead-in phrase that names one option: `选 B`, `I pick B`, `B にします`. */
type LeadChoice = { letter: string };

/**
 * Rule 6: the whole message is one conservative lead-in phrase plus one option letter and
 * at most a sentence-final particle or punctuation. Only the fixed lists below are read; a
 * question mark, a second letter or any other word before or after is ordinary chat.
 */
function parseLeadInChoice(value: string): LeadChoice | null {
  if (/[?？]/.test(value)) return null;
  // Compared in normal form only; the record keeps the message exactly as it was written.
  const raw = value.normalize("NFKC").trim();
  if (raw.length > 40) return null;
  const zh = /^(?:我|那|那就)?[ \t]*(?:就(?:选|用|要)?|选|用|要)[ \t]*([A-Za-z])[ \t]*(?:吧|呀|啊|了|哦|呗)?[ \t]*[。.!！~～]*$/;
  const en = /^(?:i[ \t]+|i'll[ \t]+|let's[ \t]+|let us[ \t]+)?(?:choose|pick|use|take|go[ \t]+with)[ \t]+(?:option[ \t]+)?([A-Za-z])[.!]?$/i;
  const ja = /^([A-Za-z])[ \t]*(?:で(?:お願いします|いい)?|にします|にしよう|に決定|を選びます|を選択)[。！!]?$/;
  const match = zh.exec(raw) ?? en.exec(raw) ?? ja.exec(raw);
  return match ? { letter: normalizedLetter(match[1]!) } : null;
}

/**
 * Read a message as one or more answers.
 *
 * Rule 3: whatever follows the last answer, once its leading punctuation and whitespace are
 * dropped, is the person's own words and belongs to the last question they answered. `1A`,
 * `1A！`, `1A（预算有限）`, `1A 的话我就不去了`, `1A 2B吧` all record their answers, and the
 * words after them stay readable on the card. A message that is only a letter, with at most
 * punctuation beside it (`a`, `a.`, `a！`), is rule 5's bare letter; anything else - `a (note)`,
 * `a bit.` - is prose. A message that is only a short lead-in choice (`选 B`, `I pick B`,
 * `B にします`) is rule 6's unnumbered answer.
 */
export function parseAnswerText(text: string, offered?: LetterOffered): ParsedAnswer | null {
  const value = text.trim();
  if (!value) return null;
  const blocks = customBlocksOf(value);
  const head = blocks ? value.slice(0, value.indexOf("\n\n")) : value;
  const scanned = scanAnswers(head, blocks, offered);
  if (scanned) {
    const prose = head.slice(scanned.end).replace(/^[\s\p{P}]+/u, "").trim();
    return { parts: scanned.parts, prose: prose.length > 0 ? prose : null, bare: false };
  }
  // Rule 5: a bare letter counts only when the whole message is that letter and nothing else.
  const bare = BARE_LETTER.exec(value)?.[1];
  if (bare) {
    return {
      parts: [{ number: null, letter: normalizedLetter(bare), spaced: false, note: null, custom: null }],
      prose: null,
      bare: true,
    };
  }
  // Rule 6: a short lead-in choice names one option without a number; without a card in reach
  // it is ordinary chat, the same as a bare letter.
  const lead = parseLeadInChoice(value);
  if (!lead) return null;
  return {
    parts: [{ number: null, letter: lead.letter, spaced: false, note: null, custom: null, leadIn: true }],
    prose: null,
    bare: true,
  };
}

/** Answers kept without a card: the letter and the words, nothing guessed. */
function unmatchedWithoutCard(parsed: ParsedAnswer, input: ExchangeInput): DecisionRow[] {
  const rows: DecisionRow[] = [];
  const last = parsed.parts.length - 1;
  for (const [index, part] of parsed.parts.entries()) {
    if (part.number === null) continue;
    rows.push({
      at: input.at,
      agentId: input.agentId,
      project: input.project ?? null,
      ...(input.projectRoot ? { projectRoot: input.projectRoot } : {}),
      ...(input.projectless ? { projectless: true as const } : {}),
      title: input.title,
      messageId: input.messageId,
      question: part.number,
      questionTitle: null,
      letter: part.letter,
      ...(part.letters ? { letters: part.letters } : {}),
      optionText: null,
      note: part.note ?? (index === last ? parsed.prose ?? null : null),
      source: "typed",
      unmatched: true,
      text: input.messageText,
    });
  }
  return rows;
}

/** The letter a card adds after the last option for a custom answer. */
export { parseOptionQuestions };

export function customAnswerLetter(question: OptionQuestionSet["questions"][number]): string {
  const last = question.options[question.options.length - 1]!;
  return String.fromCharCode(last.letter.charCodeAt(0) + 1);
}

/** Lines outside fenced code blocks, with the index of each in the reply. */
function textLines(text: string): Array<{ text: string; index: number }> {
  const lines: Array<{ text: string; index: number }> = [];
  let fence: { marker: string; length: number } | undefined;
  const source = text.split(/\r\n|\r|\n/);
  for (let index = 0; index < source.length; index += 1) {
    const line = source[index]!;
    if (fence) {
      const closing = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
      if (closing && closing[1]!.charAt(0) === fence.marker && closing[1]!.length >= fence.length) fence = undefined;
      continue;
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (opening) {
      fence = { marker: opening[1]!.charAt(0), length: opening[1]!.length };
      continue;
    }
    lines.push({ text: line, index });
  }
  return lines;
}

/** A bold question-number line an agent writes above its options: `**2）Pick a date**`. */
const BOLD_TITLE = /^\s*(?:[-*]\s*)?\*\*\s*([0-9０-９]{1,3})\s*[)）.、:：]\s*(.+?)\s*\*\*\s*$/;

/**
 * Each parsed question's title: the last bold `**N）…**` line before its first option line,
 * else the parsed question's own title. Options are anchored in reply order so a second
 * question with the same letters starts from its own option lines.
 */
export function questionTitles(replyText: string, set: OptionQuestionSet): Array<string | null> {
  const lines = textLines(replyText);
  const options: Array<{ index: number; letter: string }> = [];
  const titles: Array<{ index: number; number: number; title: string }> = [];
  for (const line of lines) {
    const option = optionLine(line.text);
    if (option) options.push({ index: line.index, letter: option.letter });
    const bold = BOLD_TITLE.exec(line.text);
    if (bold) {
      const plain = bold[1]!.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10));
      titles.push({ index: line.index, number: Number(plain), title: bold[2]!.trim() });
    }
  }
  const found: Array<string | null> = [];
  let anchorCursor = -1;
  for (let question = 0; question < set.questions.length; question += 1) {
    const firstLetter = set.questions[question]!.options[0]?.letter;
    const anchor = options.find(option => option.index > anchorCursor && option.letter === firstLetter);
    if (!anchor) {
      found.push(null);
      continue;
    }
    const wanted = questionNumber(set, question);
    let title: string | null = null;
    for (const candidate of titles) {
      if (candidate.index >= anchor.index) break;
      if (candidate.index <= anchorCursor) continue;
      if (candidate.number === wanted) title = candidate.title;
    }
    anchorCursor = anchor.index;
    found.push(title);
  }
  return found;
}

interface ResolvedPart {
  question: number;
  questionTitle: string | null;
  letter: string;
  letters?: string[];
  optionText: string | null;
  note: string | null;
  unmatched: boolean;
  /** The question's index in the parsed set, or -1 when no question matched. */
  index: number;
  custom: boolean;
  /** How many questions a bare letter could have meant, when none can be chosen. */
  ambiguous?: number;
}

function resolveParts(set: OptionQuestionSet, parsed: ParsedAnswer): ResolvedPart[] {
  const used = new Set<number>();
  const resolved: ResolvedPart[] = [];
  for (const part of parsed.parts) {
    let index = -1;
    if (part.number === null) {
      // Rule 5 and 6: a bare letter or a lead-in choice belongs to the questions that actually
      // offer that letter. One of them answers it; several cannot be told apart, and a lead-in
      // choice is then not recorded at all. A bare letter is kept as one unmatched record that
      // says how many were possible.
      const offering = set.questions
        .map((question, candidate) => ({ question, candidate }))
        .filter(({ question }) => question.options.some(option => option.letter === part.letter));
      if (offering.length === 0) continue;
      if (offering.length === 1) index = offering[0]!.candidate;
      else if (part.leadIn) continue;
      else {
        resolved.push({
          question: 0,
          questionTitle: null,
          letter: part.letter,
          optionText: null,
          note: null,
          unmatched: true,
          index: -1,
          custom: false,
          ambiguous: offering.length,
        });
        continue;
      }
    } else {
      index = set.questions.findIndex((_, candidate) => questionNumber(set, candidate) === part.number);
    }
    if (index < 0) {
      resolved.push({
        question: part.number ?? 1,
        questionTitle: null,
        letter: part.letter,
        ...(part.letters ? { letters: part.letters } : {}),
        optionText: null,
        // The person's own words stay with an unmatched answer too: a bracket note is theirs.
        note: part.note,
        unmatched: true,
        index: -1,
        custom: false,
      });
      continue;
    }
    if (used.has(index)) continue;
    const question = set.questions[index]!;
    const letters = part.letters ?? [part.letter];
    const options = letters
      .map(letter => question.options.find(candidate => candidate.letter === letter))
      .filter((option): option is OptionQuestionSet["questions"][number]["options"][number] => option !== undefined);
    const allOffered = options.length === letters.length;
    // The "write my own" slot is only an answer in the card's own block layout; the same letter
    // in a plain sentence is prose.
    const custom = letters.length === 1 && part.letter === customAnswerLetter(question) && part.custom !== null;
    if (!allOffered && !custom) {
      // A letter no question offers names nothing: `1 I think …` and a bare `i` are prose, and
      // only a tightly written `1H` is kept as an unmistakable answer to something.
      if (part.spaced || part.number === null) continue;
    }
    if (allOffered) {
      used.add(index);
      resolved.push({
        question: questionNumber(set, index),
        questionTitle: null,
        letter: letters[0]!,
        ...(letters.length > 1 ? { letters } : {}),
        // `chose A, C: Option A text; Option C text`: each chosen option's own text, in order.
        optionText: options.map(option => option.text).join("; "),
        note: part.note,
        unmatched: false,
        index,
        custom: false,
      });
      continue;
    }
    if (custom && part.custom) {
      used.add(index);
      resolved.push({
        question: questionNumber(set, index),
        questionTitle: null,
        letter: part.letter,
        optionText: part.custom,
        note: null,
        unmatched: false,
        index,
        custom: true,
      });
      continue;
    }
    // The question exists but does not offer this letter: keep it unmatched, never guess.
    resolved.push({
      question: questionNumber(set, index),
      questionTitle: null,
      letter: part.letter,
      ...(part.letters ? { letters: part.letters } : {}),
      optionText: null,
      note: part.note,
      unmatched: true,
      index,
      custom: false,
    });
  }
  return resolved;
}

/** True when the message is exactly the card's own layout for these answers. */
function cardLayout(set: OptionQuestionSet, resolved: readonly ResolvedPart[], messageText: string): boolean {
  const text = messageText.trim();
  const answered = resolved.filter(part => !part.unmatched);
  if (answered.length !== set.questions.length) return false;
  const choices: Record<number, OptionChoice> = {};
  for (const part of answered) {
    if (part.index < 0) return false;
    choices[part.index] = { letter: part.letters ? part.letters.join(",") : part.letter, note: part.note ?? undefined };
  }
  const canonical = formatOptionAnswer(set, choices);
  if (canonical !== null && canonical === text) return true;
  // The custom-answer layout: the same index line, then one block per custom answer.
  const indexLine = set.questions.map((_, index) => `${questionNumber(set, index)}${choices[index]?.letter ?? ""}`).join(" ");
  return answered.some(part => part.custom) && text.startsWith(`${indexLine}\n\n`);
}

/**
 * The decisions one person message made against one agent reply.
 *
 * Returns an empty list when the reply is not an option card or the message is not an answer:
 * an answer-shaped message with no card before it is ordinary chat, not a decision.
 */
export function decisionsFromExchange(input: ExchangeInput): DecisionRow[] {
  const parsed = parseAnswerText(input.messageText);
  if (!parsed) return [];
  // The nearest reply, plus at most three further back (rule 7).
  const replies = (input.replyTexts ?? (input.replyText ? [input.replyText] : [])).slice(0, MAX_REPLY_LOOKBACK + 1);
  // Rule 7: the nearest reply that carries a card wins; the scan already stopped the list at
  // another of the person's answers and at the look-back limit.
  let reply: string | null = null;
  let set: ReturnType<typeof parseOptionQuestions> = null;
  for (const candidate of replies) {
    const candidateSet = parseOptionQuestions(candidate);
    if (!candidateSet) continue;
    reply = candidate;
    set = candidateSet;
    break;
  }
  if (!set || reply === null) {
    // No card in reach. An answer that names a question is still the person's decision, so it
    // is kept unmatched; a bare letter without a card is ordinary chat. Without an option
    // list a comma run is not multiple.
    return parsed.bare ? [] : unmatchedWithoutCard(parsed, input);
  }
  const withOptions = parseAnswerText(input.messageText, (question, letter) => {
    const index = set!.questions.findIndex((_, candidate) => questionNumber(set!, candidate) === question);
    return index >= 0 && set!.questions[index]!.options.some(option => option.letter === letter);
  }) ?? parsed;
  const resolved = resolveParts(set, withOptions);
  if (resolved.length === 0) return [];
  const titles = questionTitles(reply, set);
  const source: DecisionSource = cardLayout(set, resolved, input.messageText) ? "card" : "typed";
  const prose = withOptions.prose;
  const last = resolved.length - 1;
  return resolved.map((part, index) => ({
    at: input.at,
    agentId: input.agentId,
    project: input.project ?? null,
    ...(input.projectRoot ? { projectRoot: input.projectRoot } : {}),
    ...(input.projectless ? { projectless: true as const } : {}),
    title: input.title,
    messageId: input.messageId,
    question: part.question,
    ...(part.ambiguous === undefined ? {} : { ambiguousQuestions: part.ambiguous }),
    questionTitle: part.index >= 0 ? titles[part.index] ?? set.questions[part.index]!.title : null,
    letter: part.letter,
    ...(part.letters ? { letters: part.letters } : {}),
    optionText: part.optionText,
    cardQuestion: part.index >= 0 && !part.unmatched
      ? {
        text: set.questions[part.index]!.text,
        options: set.questions[part.index]!.options.map(option => ({ letter: option.letter, text: option.text })),
      }
      : null,
    // A note in parentheses belongs to its own answer; words typed after the whole run of
    // answers belong to the last one, not to every answer of the message.
    note: part.note ?? (index === last ? prose : null),
    source,
    unmatched: part.unmatched,
    text: input.messageText,
  }));
}

/** Every letter of a decision: a multiple answer's run, or the single letter it always had. */
export function decisionLetters(decision: { letter: string; letters?: string[] }): string[] {
  return decision.letters?.length ? decision.letters : [decision.letter];
}

/** `A` or `A, C`, the way a person reads a multiple answer aloud. */
export function decisionLetterLabel(decision: { letter: string; letters?: string[] }): string {
  return decisionLetters(decision).join(", ");
}

/** `1A` or `1A,C`; a bare letter stays bare. */
export function decisionAnswerLabel(decision: { question: number; letter: string; letters?: string[] }): string {
  const letters = decisionLetters(decision).join(",");
  return decision.question === 0 ? letters : `${decision.question}${letters}`;
}

/** The copy text for one decision: date, clock, conversation, question and what was picked. */
export interface DecisionCopyWords {
  /** "选了 A：Basic" and its translations. */
  chose(letter: string, text: string): string;
  /** "回了 1A（题目没对上）" and its translations. */
  unmatched(answer: string): string;
  /** "回了 a（有 3 题，没法确定对哪题）" and its translations. */
  ambiguous?(answer: string, questions: number): string;
  /** "补充：…" and its translations. */
  note(note: string): string;
}

export function formatDecisionCopy(
  decision: Pick<DecisionRow, "letter" | "letters" | "optionText" | "note" | "questionTitle" | "unmatched" | "question" | "ambiguousQuestions">,
  day: string,
  clock: string,
  conversationTitle: string,
  words: DecisionCopyWords,
): string {
  const head = `${day} ${clock} 〈${conversationTitle}〉`;
  if (decision.unmatched) {
    const answer = decisionAnswerLabel(decision);
    const said = decision.ambiguousQuestions && words.ambiguous
      ? words.ambiguous(answer, decision.ambiguousQuestions)
      : words.unmatched(answer);
    const unmatched = `${head} ${said}`;
    return decision.note?.trim() ? `${unmatched} ${words.note(decision.note.trim())}` : unmatched;
  }
  const title = decision.questionTitle?.trim();
  const choice = words.chose(decisionLetterLabel(decision), decision.optionText ?? "");
  const parts = [head, title ? `${title} ${choice}` : choice];
  if (decision.note?.trim()) parts.push(words.note(decision.note.trim()));
  return parts.join(" ");
}
