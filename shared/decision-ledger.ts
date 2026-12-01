import {
  formatOptionAnswer,
  optionLine,
  parseOptionQuestions,
  questionNumber,
  type OptionChoice,
  type OptionQuestionSet,
} from "./option-questions";

/**
 * What one of the person's messages decided, read from the agent reply that asked.
 *
 * A decision is a message that answers a lettered question card: the answer the card sent, or
 * the same shape typed by hand (`1A 2B`, `a`, `1a 2b`, `1A and one more thing`). The caller
 * supplies the nearest agent reply before that message; this module parses that reply with the
 * same option-card reader the card uses, so a question title, a letter and an option's own text
 * mean the same thing here as on screen.
 *
 * What counts as an answer, in one place:
 * - a question number, then any run of spaces and the list punctuation people use
 *   (`. 。 ) ） 、 - : ：`), then a letter: `1A`, `1 A`, `1. A`, `1）A`, `1) A`, `1、A`, `1-A`, `1：A`;
 * - the letter must be one the question really offers, or the card's own "write my own" slot in
 *   the card's own block layout (`1I` then a blank line then `1I：` and the text);
 * - after the letter: end of message, whitespace, punctuation, or another number+letter. A
 *   letter that runs straight into more letters is the start of a word, not an answer;
 * - a letter no question offers, with a space after the number (`1 I think …`) or with no
 *   number at all (a bare `i`), is ordinary prose. Written tight (`1H`) it is kept unmatched,
 *   because it is unmistakably an answer to something;
 * - a bare letter counts only when the whole message is that letter (punctuation allowed) and
 *   the reply asked exactly one question.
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
  /** The question number as written, or null for a bare letter. */
  number: number | null;
  letter: string;
  /** True when a space sat between the number and the letter: `1 I …`, not the card's `1I`. */
  spaced: boolean;
  /** Text in parentheses right after the letter, as the card writes a note. */
  note: string | null;
  /** The body of a custom ("Other") answer, when the message used the card's block layout. */
  custom: string | null;
}

export interface ParsedAnswer {
  parts: AnswerPart[];
  /** Everything after the answers, in the person's own words. */
  prose: string | null;
}

/** A decision as the archive stores it, before its key is computed. */
export interface DecisionRow {
  /** Milliseconds since the epoch of the person's message. */
  at: number;
  /** The conversation the message belongs to. */
  agentId: string;
  title: string | null;
  /** The host's message identity when the timeline carried one. */
  messageId: string | null;
  /** 1-based question number; the number the person wrote when it matched no question. */
  question: number;
  questionTitle: string | null;
  letter: string;
  /** The option's own text, or a custom answer's body. Null when unmatched. */
  optionText: string | null;
  /** The person's note in parentheses, or the prose they added after the answer. */
  note: string | null;
  source: DecisionSource;
  unmatched: boolean;
  /** The person's message, exactly as it was sent. */
  text: string;
}

export interface DecisionRecord extends DecisionRow {
  /** Stable identity: conversation, message and question number. Never the text. */
  key: string;
}

export interface ExchangeInput {
  /** The nearest agent reply before the message; null when there is none. */
  replyText: string | null;
  /** The person's message. */
  messageText: string;
  at: number;
  agentId: string;
  title: string | null;
  messageId: string | null;
}

// Newlines and colons separate answers too: people write `1A\n2B` and `1A: 2B`.
const SEPARATORS = /[ \t\u3000\r\n,，、;；.。:：|/\-()（）]+/;
/** What may sit between a question number and its letter: spaces and list punctuation. */
const NUMBER_GAP = /[ \t\u3000.。、:：\-()）]+/;
const TERMINAL = /[.。!！?？]+/;
const DIGIT = /[0-9０-９]/;
// A-Z, because a card's "write my own" slot is the letter after its last option: a question
// with A-H options answers I. Options themselves stay A-H; anything else is unmatched.
const LETTER = /^[A-Za-zＡ-Ｚａ-ｚ]$/;
const MAX_ANSWER_NUMBER = 99;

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

/** What may follow a letter for it to be a token rather than the start of a word. */
function isTokenEnd(char: string | undefined): boolean {
  if (char === undefined) return true;
  return " \t\u3000\r\n,，、;；:：.。|/-()）".includes(char) || DIGIT.test(char);
}

/** The note in parentheses directly after a letter, and where it ends. */
function parenthesized(value: string, index: number): { note: string; next: number } | null {
  let cursor = index;
  while (cursor < value.length && (value[cursor] === " " || value[cursor] === "\t" || value[cursor] === "\u3000")) cursor += 1;
  const open = value[cursor];
  if (open !== "(" && open !== "（") return null;
  const close = open === "(" ? ")" : "）";
  // The note may hold brackets of its own (`(keep (old) plan)`); the one that closes the
  // note is the one that takes the depth back to zero, not the first one after the letter.
  let depth = 0;
  for (let end = cursor; end < value.length; end += 1) {
    const char = value[end];
    if (char === "(" || char === "（") depth += 1;
    else if (char === ")" || char === "）") {
      depth -= 1;
      if (depth === 0) return { note: value.slice(cursor + 1, end).trim(), next: end + 1 };
    }
  }
  return null;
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
    const content = match[3]!.trim();
    if (content) blocks.set(`${Number(number)}${normalizedLetter(match[2]!)}`, content);
  }
  return blocks.size > 0 ? blocks : null;
}

/**
 * Read a message as one or more answers. A bare letter counts only when it stands alone
 * (`a`, `a.`, `a (note)`); a letter inside a sentence stays ordinary prose. A numbered answer
 * (`1A`, `2b`) counts with text after it, which becomes the note.
 */
export function parseAnswerText(text: string): ParsedAnswer | null {
  const value = text.trim();
  if (!value) return null;
  const blocks = customBlocksOf(value);
  const head = blocks ? value.slice(0, value.indexOf("\n\n")) : value;
  const parts: AnswerPart[] = [];
  let index = 0;
  while (index < head.length) {
    let cursor = skipSeparators(head, index);
    const number = numberAt(head, cursor);
    if (number) cursor = skipNumberGap(head, number.next);
    const letter = letterAt(head, cursor);
    if (!letter) break;
    // `1 I think …` and `1I` are the same token to the eye but not to a reader: the card and a
    // typed answer never put a space there, so a spaced number+letter that names no option is
    // an ordinary sentence.
    const spaced = number !== null && cursor > number.next;
    const after = cursor + 1;
    if (!isTokenEnd(head[after])) break;
    if (number === null) {
      // A bare letter is only an answer when the whole message is that letter, with at most
      // closing punctuation after it.
      const tail = head.slice(after).trim();
      const bare = tail === "" || TERMINAL.test(tail);
      if (!bare) break;
    }
    let note: string | null = null;
    let next = after;
    const parenthetical = parenthesized(head, after);
    if (parenthetical) {
      note = parenthetical.note;
      next = parenthetical.next;
    }
    const key = number ? `${number.number}${letter}` : null;
    parts.push({
      number: number?.number ?? null,
      letter,
      spaced,
      note,
      custom: key === null ? null : blocks?.get(key) ?? null,
    });
    index = next;
  }
  if (parts.length === 0) return null;
  if (blocks) return { parts, prose: null };
  const prose = head.slice(index).replace(/^[\s,，、;；.。:：|/]+/, "").trim();
  return { parts, prose: prose.length > 0 ? prose : null };
}

/** The letter a card adds after the last option for a custom answer. */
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
  optionText: string | null;
  note: string | null;
  unmatched: boolean;
  /** The question's index in the parsed set, or -1 when no question matched. */
  index: number;
  custom: boolean;
}

function resolveParts(set: OptionQuestionSet, parsed: ParsedAnswer): ResolvedPart[] {
  const used = new Set<number>();
  const resolved: ResolvedPart[] = [];
  for (const part of parsed.parts) {
    let index = -1;
    if (part.number === null) {
      if (set.questions.length === 1) index = 0;
      else continue;
    } else {
      index = set.questions.findIndex((_, candidate) => questionNumber(set, candidate) === part.number);
    }
    if (index < 0) {
      resolved.push({
        question: part.number ?? 1,
        questionTitle: null,
        letter: part.letter,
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
    const option = question.options.find(candidate => candidate.letter === part.letter);
    // The "write my own" slot is only an answer in the card's own block layout; the same letter
    // in a plain sentence is prose.
    const custom = part.letter === customAnswerLetter(question) && part.custom !== null;
    if (!option && !custom) {
      // A letter no question offers names nothing: `1 I think …` and a bare `i` are prose, and
      // only a tightly written `1H` is kept as an unmistakable answer to something.
      if (part.spaced || part.number === null) continue;
    }
    if (option) {
      used.add(index);
      resolved.push({
        question: questionNumber(set, index),
        questionTitle: null,
        letter: part.letter,
        optionText: option.text,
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
    choices[part.index] = { letter: part.letter, note: part.note ?? undefined };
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
  const reply = input.replyText;
  if (!reply) return [];
  const set = parseOptionQuestions(reply);
  if (!set) return [];
  const parsed = parseAnswerText(input.messageText);
  if (!parsed) return [];
  const resolved = resolveParts(set, parsed);
  if (resolved.length === 0) return [];
  const titles = questionTitles(reply, set);
  const source: DecisionSource = cardLayout(set, resolved, input.messageText) ? "card" : "typed";
  const prose = parsed.prose;
  const last = resolved.length - 1;
  return resolved.map((part, index) => ({
    at: input.at,
    agentId: input.agentId,
    title: input.title,
    messageId: input.messageId,
    question: part.question,
    questionTitle: part.index >= 0 ? titles[part.index] ?? set.questions[part.index]!.title : null,
    letter: part.letter,
    optionText: part.optionText,
    // A note in parentheses belongs to its own answer; words typed after the whole run of
    // answers belong to the last one, not to every answer of the message.
    note: part.note ?? (index === last ? prose : null),
    source,
    unmatched: part.unmatched,
    text: input.messageText,
  }));
}

/** The copy text for one decision: date, clock, conversation, question and what was picked. */
export interface DecisionCopyWords {
  /** "选了 A：Basic" and its translations. */
  chose(letter: string, text: string): string;
  /** "回了 1A（题目没对上）" and its translations. */
  unmatched(answer: string): string;
  /** "补充：…" and its translations. */
  note(note: string): string;
}

export function formatDecisionCopy(
  decision: Pick<DecisionRow, "letter" | "optionText" | "note" | "questionTitle" | "unmatched" | "question">,
  day: string,
  clock: string,
  conversationTitle: string,
  words: DecisionCopyWords,
): string {
  const head = `${day} ${clock} 〈${conversationTitle}〉`;
  if (decision.unmatched) {
    const unmatched = `${head} ${words.unmatched(`${decision.question}${decision.letter}`)}`;
    return decision.note?.trim() ? `${unmatched} ${words.note(decision.note.trim())}` : unmatched;
  }
  const title = decision.questionTitle?.trim();
  const choice = words.chose(decision.letter, decision.optionText ?? "");
  const parts = [head, title ? `${title} ${choice}` : choice];
  if (decision.note?.trim()) parts.push(words.note(decision.note.trim()));
  return parts.join(" ");
}
