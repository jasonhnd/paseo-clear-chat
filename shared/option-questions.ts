import { escapeCustomContent, escapeNote } from "./answer-text";
export { escapeCustomContent, unescapeCustomContent, unescapeNote } from "./answer-text";

export interface OptionQuestion {
  number: number | string | null;
  title: string;
  text: string;
  options: { letter: string; text: string; recommended: boolean }[];
  /** Letters after H that the card lists but does not offer as choices. */
  extraLetters?: string[];
  /** The question says it takes more than one option; the card starts with Multiple on. */
  multi?: boolean;
}

export interface OptionQuestionSet {
  questions: OptionQuestion[];
  hint: boolean;
  recommendedFound: boolean;
}

export interface OptionChoice {
  letter: string;
  note?: string;
}

type Line = { text: string; index: number; displayText?: string };
type Section = { number: number | string | null; lines: Line[] };

function stripPrefix(line: string, question: boolean, keepBold = false): string {
  let value = line.trim();
  if (question) {
    while (value.startsWith('#')) value = value.slice(1);
    value = value.trimStart();
  }
  if ((value.startsWith('-') || value.startsWith('*')) && !value.startsWith('**')) {
    value = value.slice(1).trimStart();
  }
  if (!keepBold && value.startsWith('**')) value = value.slice(2);
  return value;
}

function lineText(raw: string, outerBold: boolean, display?: (text: string) => void): string {
  const legacy = raw.replace(/\*\*\s*$/, '').trim();
  display?.(outerBold ? legacy : raw.trim());
  return legacy;
}

export function questionLine(line: string, display?: (text: string) => void): { number: number | string; text: string } | null {
  const prefix = stripPrefix(line, true, true);
  const bold = prefix.startsWith('**');
  const value = bold ? prefix.slice(2) : prefix;
  const letterNumber = /^([A-Z][0-9]+)(\*\*)?(?:[)）.、:：]\s*|[ \t　]+)(.*)$/.exec(value);
  if (letterNumber && letterNumber[3]!.trim()) {
    return { number: letterNumber[1]!, text: lineText(letterNumber[3]!, bold && !letterNumber[2], display) };
  }
  const match = /^([0-9０-９]+)[)）.、]\s*(.*)$/.exec(value);
  if (!match || !match[2]!.trim()) return null;
  const digits = match[1]!.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10));
  const number = Number(digits);
  if (!Number.isSafeInteger(number)) return null;
  return { number, text: lineText(match[2]!, bold, display) };
}

function readOptionLine(line: string, maxLetter: "H" | "Z", display?: (text: string) => void): { letter: string; text: string } | null {
  const prefix = stripPrefix(line, false, true);
  const bold = prefix.startsWith('**');
  const value = bold ? prefix.slice(2) : prefix;
  const match = /^([A-ZＡ-Ｚ])(\*\*)?([)）.、:：]|[ \t　])(.*)$/.exec(value);
  if (!match) return null;
  const code = match[1]!.charCodeAt(0);
  const letter = String.fromCharCode(code >= 0xff21 ? code - 0xff21 + 65 : code);
  if (letter > maxLetter) return null;
  const text = lineText(match[4]!, bold && !match[2], display);
  if (!text) return null;
  return { letter, text };
}

export function optionLine(line: string, display?: (text: string) => void): { letter: string; text: string } | null {
  return readOptionLine(line, "H", display);
}

interface RecommendationTarget {
  number?: number;
  letter: string;
}

const BOLD_TAIL = /\*\*\s*$/;

/**
 * The part after a marker must name one option: a single letter, or a question
 * number and a letter. A following parenthetical note or punctuation is allowed;
 * continuing prose (`A because …`, `A/B test`) is not.
 */
function recommendationTarget(rest: string, numbered: boolean): RecommendationTarget | null {
  const match = numbered
    ? /^(?:([0-9０-９]+)[ \t]*[)）.、:：]?[ \t]*)?([A-HＡ-Ｈ])(?=$|[ \t.,;:!?，。；：！？、)\]】（(])/.exec(rest)
    : /^([A-HＡ-Ｈ])(?=$|[ \t.,;:!?，。；：！？、)\]】（(])/.exec(rest);
  if (!match) return null;
  const letterText = numbered ? match[2]! : match[1]!;
  const numberText = numbered ? match[1] : undefined;
  const tail = rest.slice(match[0].length).trim();
  if (tail && !/^[.,;:!?，。；：！？、)\]】]*$/.test(tail)
    && !/^[（(][^（）()]*[）)][.,;:!?，。；：！？、)\]】]*$/.test(tail)) return null;
  let number: number | undefined;
  if (numberText !== undefined) {
    const digits = numberText.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10));
    number = Number(digits);
    if (!Number.isSafeInteger(number) || number <= 0) return null;
  }
  const code = letterText.toUpperCase().charCodeAt(0);
  return {
    ...(number !== undefined ? { number } : {}),
    letter: String.fromCharCode(code >= 0xff21 ? code - 0xff21 + 65 : code),
  };
}

/**
 * A line that carries nothing but a recommendation marker, such as
 * `Recommended: A`, `推荐：2A` or `おすすめ：A`, optionally bolded or bulleted.
 * The marker must start the line, and the line may end with punctuation or one
 * parenthetical note. A marker inside a sentence, or prose that keeps going
 * after the letter, stays ordinary text. `我推荐 A` and `I recommend A` name a
 * bare letter only, never a question number.
 */
function standaloneRecommendation(line: string): RecommendationTarget | null {
  const value = stripPrefix(line, false).trim().replace(BOLD_TAIL, "").trim();
  if (!value) return null;
  let match = /^(?:我|我们|本人)(?:推荐(?:选)?|建议(?:选)?)(?:[ \t]*[:：][ \t　]*|[ \t　]+)(.*)$/.exec(value);
  if (match) return recommendationTarget(match[1]!, false);
  // Chinese markers do not need a separator: 推荐B, 推荐选B and 推荐A。 are common in
  // real replies. The target rule still rejects prose such as 推荐A方案 or 推荐A/B.
  match = /^(?:（[^）]{1,8}）|\([^)]{1,8}\))?(?:(?:(?!不|没|别|未)[\u4e00-\u9fff]){1,2}[ \t]*|[A-Z]{2,4}[ \t]*)?推荐(?:选)?[ \t]*[:：]?[ \t]*(.*)$/.exec(value);
  if (match) return recommendationTarget(match[1]!, true);
  // 建议 is newer vocabulary and keeps a separator, so 你建议A还是B stays prose.
  match = /^(?:（[^）]{1,8}）|\([^)]{1,8}\))?建议(?:选)?(?:[ \t]*[:：][ \t　]*|[ \t　]+)(.*)$/.exec(value);
  if (match) return recommendationTarget(match[1]!, true);
  match = /^(?:我推荐|我们推荐|本人推荐|我建议|我们建议|本人建议)(?:[ \t]*[:：][ \t　]*|[ \t　]+)(.*)$/.exec(value);
  if (match) return recommendationTarget(match[1]!, false);
  match = /^(?:Recommended|Recommendation)(?:[ \t]*[:：][ \t]*|[ \t]+)(.*)$/i.exec(value);
  if (match) return recommendationTarget(match[1]!, true);
  match = /^Recommend[ \t]+(.*)$/i.exec(value);
  if (match) return recommendationTarget(match[1]!, false);
  match = /^I[ \t]+recommend(?:[ \t]*[:：][ \t]*|[ \t]+)(.*)$/i.exec(value);
  if (match) return recommendationTarget(match[1]!, false);
  match = /^(?:おすすめ|オススメ|推奨)(?:[ \t　]*[:：][ \t　]*|[ \t　]+)(.*)$/.exec(value);
  if (match) return recommendationTarget(match[1]!, true);
  return null;
}

function firstSentence(text: string): string {
  const end = /[!?。！？]|\.(?=\s|$)/.exec(text);
  return (end ? text.slice(0, end.index + 1) : text).slice(0, 100);
}

export type OptionQuestionDisplayPart = { kind: "text" | "code" | "table"; text: string };

export interface OptionQuestionDisplayText {
  question: readonly OptionQuestionDisplayPart[];
  options: Readonly<Record<string, readonly OptionQuestionDisplayPart[]>>;
}

type DisplayLine = Line | { code: string };

function isPipeRow(line: string): boolean {
  // Allow tables without outer pipes, but don't count escaped pipes or inline code.
  if (!line.includes("|")) return false;
  const value = line.replace(/(?<!`)(`+)(?!`).+?(?<!`)\1(?!`)|\\\|/g, "x").trim();
  return /^\|.*\|$/.test(value) || value.slice(1, -1).includes("|");
}

function displayParts(lines: readonly DisplayLine[], tables = false): OptionQuestionDisplayPart[] {
  const parts: OptionQuestionDisplayPart[] = [];
  let prose: string[] = [];
  const flush = () => {
    if (prose.length) parts.push({ kind: "text", text: prose.join("\n") });
    prose = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if ("code" in line) {
      flush();
      parts.push({ kind: "code", text: line.code });
      continue;
    }
    const text = line.displayText ?? line.text;
    if (!tables || !isPipeRow(text)) {
      prose.push(text);
      continue;
    }
    const rows = [text];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j]!;
      if ("code" in next || next.index !== line.index + rows.length) break;
      const nextText = next.displayText ?? next.text;
      if (!isPipeRow(nextText)) break;
      rows.push(nextText);
    }
    if (rows.length === 1) {
      prose.push(text);
      continue;
    }
    flush();
    parts.push({ kind: "table", text: rows.join("\n") });
    i += rows.length - 1;
  }
  flush();
  return parts;
}

export function parseOptionQuestions(text: string, display?: (question: OptionQuestion, text: OptionQuestionDisplayText) => void): OptionQuestionSet | null {
  const lines: Line[] = [];
  let fence: { marker: string; length: number; start: number } | undefined;
  const displayFences: { start: number; end: number }[] = [];
  const source = text.split(/\r\n|\r|\n/);
  for (let index = 0; index < source.length; index++) {
    const line = source[index]!;
    if (fence) {
      const closing = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
      if (closing && closing[1]!.charAt(0) === fence.marker && closing[1]!.length >= fence.length) {
        if (display) displayFences.push({ start: fence.start, end: index });
        fence = undefined;
      }
      continue;
    }
    if (/^\s*>/.test(line)) continue;
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (opening) {
      fence = { marker: opening[1]!.charAt(0), length: opening[1]!.length, start: index };
      continue;
    }
    lines.push({ text: line, index });
  }

  const sections: Section[] = [];
  let current: Section = { number: null, lines: [] };
  let hasNumbered = false;
  for (const line of lines) {
    let displayText: string | undefined;
    const question = questionLine(line.text, display && (value => { displayText = value; }));
    if (question) {
      if (hasNumbered) sections.push(current);
      hasNumbered = true;
      current = { number: question.number, lines: [{ text: question.text, index: line.index, displayText }] };
    } else {
      current.lines.push(line);
    }
  }
  sections.push(current);

  const questions: OptionQuestion[] = [];
  let firstQuestionIndex: number | undefined;
  let recommendedFound = false;
  let fenceIndex = 0;
  for (const [sectionIndex, section] of sections.entries()) {
    const options: OptionQuestion['options'] = [];
    const extraLetters = new Set<string>();
    const before: string[] = [];
    const after: string[] = [];
    const optionLines: string[][] = [];
    const displayBefore: DisplayLine[] = [];
    const displayOptions: DisplayLine[][] = [];
    let stemStarted = false;
    let optionStarted = false;
    let continuation: "option" | "extra" | undefined;
    let canAttachIndentedFence = false;
    let invalid = false;
    // Recognition never sees a fence. Display it in the stem, or keep the existing
    // option attachment rule (adjacent, or indented after a blank).
    const addFencesBefore = (end: number) => {
      while (displayFences[fenceIndex] && displayFences[fenceIndex]!.start < end) {
        const { start, end: closing } = displayFences[fenceIndex++]!;
        const output = !optionStarted && stemStarted ? displayBefore
          : continuation === "option" || (canAttachIndentedFence && source[start]!.startsWith(' '))
            ? displayOptions[displayOptions.length - 1] : undefined;
        if (!output) continue;
        const indent = /^ */.exec(source[start]!)![0].length;
        const code = source.slice(start + 1, closing).map(line => line.slice(Math.min(indent, /^ */.exec(line)![0].length)));
        output.push({ code: code.join('\n') });
      }
    };
    for (const line of section.lines) {
      if (display) addFencesBefore(line.index);
      let displayText: string | undefined;
      const maxLetter = options[options.length - 1]?.letter === "H" ? "Z" : "H";
      const option = readOptionLine(line.text, maxLetter, display && (value => { displayText = value; }));
      if (option && option.letter <= "H") {
        // Letters must move forward inside one section: A, C, E counts, while B then A or a repeat does not.
        // Blank lines and prose between options are ordinary in real replies and must not void the section.
        if (optionStarted && option.letter <= options[options.length - 1]!.letter) invalid = true;
        optionStarted = true;
        continuation = "option";
        canAttachIndentedFence = true;
        options.push({ ...option, recommended: false });
        optionLines.push([option.text]);
        if (display) displayOptions.push([{ index: line.index, text: displayText ?? option.text }]);
      } else if (!optionStarted) {
        before.push(line.text);
        if (display) {
          displayBefore.push(line);
          stemStarted ||= !!line.text.trim();
        }
      } else if (!line.text.trim()) {
        continuation = undefined;
      } else if (standaloneRecommendation(line.text)) {
        // The marker names an option; it ends the run instead of joining the option above it.
        continuation = undefined;
        canAttachIndentedFence = false;
      } else if (option) {
        // Later letters belong to the original reply, not to H or the card's choices.
        extraLetters.add(option.letter);
        // Keep the existing blank-line boundary for trailing instructions.
        if (continuation) continuation = "extra";
        canAttachIndentedFence = false;
      } else if (continuation === "option") {
        optionLines[optionLines.length - 1]!.push(line.text.trim());
        if (display) displayOptions[displayOptions.length - 1]!.push({ index: line.index, text: line.text.trim() });
      } else if (!continuation) {
        // A standalone line after the options may be this question's instruction
        // (`Select all that apply.`), not an option continuation.
        after.push(line.text.trim());
        canAttachIndentedFence = false;
      }
    }
    if (display) addFencesBefore(sections[sectionIndex + 1]?.lines[0]?.index ?? source.length);
    if (invalid || options.length < 2) continue;
    for (let index = 0; index < options.length; index++) options[index]!.text = optionLines[index]!.join('\n');
    const questionText = before.join('\n').trim();
    const instruction = after.find(line => /^(?:[-*]\s*)?(?:please\s+)?(?:select|choose|check|tick|pick)\b/i.test(line)
      || /^(?:可多选|多选|複数選択|すべて選んで|いくつでも選)/.test(line));
    const question: OptionQuestion = {
      number: section.number,
      title: firstSentence(questionText),
      text: questionText,
      options,
      multi: multiSelectQuestion(instruction ? `${questionText}\n${instruction}` : questionText),
      ...(extraLetters.size ? { extraLetters: [...extraLetters] } : {}),
    };
    let recommended = options.find((_, index) => optionLines[index]!.some(line => /(?:(?<!不)推荐|推奨|(?<!\bnot[ \t]+)(?<![\w-])recommended\b)(?=[ \t]*(?:[)）,，.。!！]|$))/i.test(line)));
    if (!recommended) {
      // A marker line without a number belongs to the question it sits in. A numbered
      // marker is applied after all questions are known, so it can name another question.
      const sectionNumber = typeof section.number === "number" ? section.number : questions.length + 1;
      for (const line of section.lines) {
        const target = standaloneRecommendation(line.text);
        if (!target) continue;
        if (target.number !== undefined && target.number !== sectionNumber) continue;
        recommended = options.find(option => option.letter === target.letter);
        if (recommended) break;
      }
    }
    if (recommended) {
      recommended.recommended = true;
      recommendedFound = true;
    }
    questions.push(question);
    display?.(question, { question: displayParts(displayBefore, true), options: Object.fromEntries(
      options.map(({ letter }, index) => [letter, displayParts(displayOptions[index]!)]),
    ) });
    if (firstQuestionIndex === undefined) firstQuestionIndex = section.lines[0]?.index;
  }
  // A numbered marker names its question explicitly; a marker with no number was applied
  // to the section it sits in above. If the number matches no question, or the letter is
  // not that question's, nothing is marked.
  for (const line of lines) {
    const target = standaloneRecommendation(line.text);
    if (!target || target.number === undefined) continue;
    const matches = questions.filter((question, index) =>
      (typeof question.number === "number" ? question.number : index + 1) === target.number);
    if (matches.length !== 1) continue;
    const question = matches[0]!;
    if (question.options.some(option => option.recommended)) continue;
    const option = question.options.find(candidate => candidate.letter === target.letter);
    if (!option) continue;
    option.recommended = true;
    recommendedFound = true;
  }
  // A single-question card may carry its marker before the question or after the options.
  if (questions.length === 1 && !questions[0]!.options.some(option => option.recommended)) {
    for (const line of lines) {
      const target = standaloneRecommendation(line.text);
      if (!target || target.number !== undefined) continue;
      const option = questions[0]!.options.find(candidate => candidate.letter === target.letter);
      if (!option) continue;
      option.recommended = true;
      recommendedFound = true;
      break;
    }
  }
  if (!questions.length) return null;
  const hint = lines.some(line => line.index > (firstQuestionIndex ?? -1) && /回法|回复|回一个字母|reply with|reply:|answer with|respond with/i.test(line.text));
  return hint || recommendedFound ? { questions, hint, recommendedFound } : null;
}

/**
 * Question wording that asks for more than one option. This is only a default: the card also
 * offers a per-question Multiple switch, because real agents do not use one fixed phrase.
 * The patterns are deliberately whole-phrase: `all of these` or a bare `all` is not enough.
 * A negated phrase (`Do not select multiple options`, `不要多选`) is an instruction not to,
 * so it does not turn Multiple on.
 */
const MULTI_WORDING = /select all that apply|choose all that apply|check all that apply|tick all that apply|all that apply|choose all\b|select all\b|select multiple|multiple (?:answers|choices|options)|multi-?select|可多选|多选|多项选择|複数選択|複数回答|すべて選んで|いくつでも選/;

export function multiSelectQuestion(text: string): boolean {
  const value = text.normalize("NFKC").toLowerCase();
  const pattern = new RegExp(MULTI_WORDING.source, "g");
  for (const match of value.matchAll(pattern)) {
    const before = value.slice(Math.max(0, match.index - 32), match.index);
    // Only a negation in the same sentence suppresses the phrase; an earlier sentence
    // (`… not want? Select all that apply.`) still asks for several answers.
    if (/(?:\b(?:do not|don't|doesn't|never|avoid|not)\b|不要|请勿|不能|不得|禁止|别)[^.!?\n]{0,24}$/i.test(before)) continue;
    return true;
  }
  return false;
}

export function questionNumber(set: OptionQuestionSet, index: number): number {
  const numbers = set.questions.map(question => question.number);
  const valid = numbers.every(number => typeof number === 'number' && Number.isSafeInteger(number) && number > 0)
    && new Set(numbers).size === numbers.length;
  return valid ? numbers[index] as number : index + 1;
}

/**
 * The letters of one choice value: `A` or a multi-select run such as `A,C` or `A, C`.
 * Duplicates collapse; an empty value has no letters.
 */
export function choiceLetters(value: string): string[] {
  const letters = value.split(',').map(part => part.trim().toUpperCase()).filter(Boolean);
  return [...new Set(letters)];
}

/** The choice's letters when every one is an option the question offers, else null. */
function offeredLetters(question: OptionQuestion, value: string): string[] | null {
  const letters = choiceLetters(value);
  if (!letters.length) return null;
  return letters.every(letter => question.options.some(option => option.letter === letter)) ? letters : null;
}

/** ` (note)` with line breaks collapsed; empty when there is no note. */
export function noteSuffix(note?: string): string {
  const value = note?.replace(/\r\n|\r|\n/g, ' ').trim();
  return value ? ` (${escapeNote(value)})` : '';
}

export function formatOptionAnswer(set: OptionQuestionSet, choices: Record<number, OptionChoice | undefined>, legacyIdentifiers = false): string | null {
  const answers: string[] = [];
  for (let index = 0; index < set.questions.length; index++) {
    const question = set.questions[index]!;
    const choice = choices[index];
    const letters = choice ? offeredLetters(question, choice.letter) : null;
    if (!choice || !letters) return null;
    const prefix = legacyIdentifiers ? String(question.number ?? '') : String(questionNumber(set, index));
    answers.push(`${prefix}${letters.join(',')}${noteSuffix(choice.note)}`);
  }
  return answers.join(' ');
}

export function formatPartialOptionAnswer(set: OptionQuestionSet, choices: Record<number, OptionChoice | undefined>): string {
  const answers: string[] = [];
  set.questions.forEach((question, index) => {
    const choice = choices[index];
    const letters = choice ? offeredLetters(question, choice.letter) : null;
    if (!choice || !letters) return;
    answers.push(`${questionNumber(set, index)}${letters.join(',')}${noteSuffix(choice.note)}`);
  });
  return answers.length ? answers.join(' ') + ' ' : '';
}

/** One answered question for a partial send: an option (with its note) or a custom answer. */
export interface PartialAnswerChoice {
  letter: string;
  note?: string;
  /** A written answer's body. Unlike an option letter alone it needs the card's block layout. */
  content?: string;
}

/**
 * The card's message when only some questions are answered.
 *
 * `formatPartialOptionAnswer` already writes the plain `1A 3C` run; this wrapper adds the two
 * shapes it cannot express on its own: a written answer, which needs the card's
 * `token\n\n1I：\ntext` block layout, and a mix of written and ordinary answers. Nothing is
 * invented for an unanswered question: it is simply absent, and `parseAnswerText` reads the
 * message back with exactly the answers that were sent.
 */
export function formatPartialAnswers(set: OptionQuestionSet, choices: Record<number, PartialAnswerChoice | undefined>): string {
  const answered = set.questions
    .map((question, index) => ({ question, index, choice: choices[index] }))
    .filter((entry): entry is { question: OptionQuestion; index: number; choice: PartialAnswerChoice } => {
      const choice = entry.choice;
      if (!choice) return false;
      if (choice.content !== undefined) {
        const last = entry.question.options[entry.question.options.length - 1];
        return !!last && choice.letter === String.fromCharCode(last.letter.charCodeAt(0) + 1) && !!choice.content.trim();
      }
      return offeredLetters(entry.question, choice.letter) !== null;
    });
  if (!answered.some(({ choice }) => choice.content !== undefined)) {
    const optionChoices: Record<number, OptionChoice | undefined> = {};
    for (const { index, choice } of answered) optionChoices[index] = { letter: choice.letter, ...(choice.note ? { note: choice.note } : {}) };
    return formatPartialOptionAnswer(set, optionChoices).trim();
  }
  const tokens: string[] = [];
  const blocks: string[] = [];
  for (const { question, index, choice } of answered) {
    const token = `${questionNumber(set, index)}${choice.letter}`;
    if (choice.content === undefined) {
      tokens.push(`${token}${noteSuffix(choice.note)}`);
      continue;
    }
    tokens.push(token);
    blocks.push(`${token}：\n${escapeCustomContent(choice.content)}`);
  }
  return tokens.length ? `${tokens.join(' ')}\n\n${blocks.join('\n\n')}` : '';
}
