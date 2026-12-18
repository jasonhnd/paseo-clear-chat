import { escapeCustomContent, escapeNote } from "./answer-text";
export { escapeCustomContent, unescapeCustomContent, unescapeNote } from "./answer-text";

/**
 * Choice-cap rules (round 16, item 4): a question may say how many options one answer
 * holds. Read this before changing `choiceLimit`.
 *
 * A cap counts only where a selection verb comes right before the phrase, in the same
 * clause:
 *   English — `pick up to 2`, `choose at most 3`, `select no more than 4`,
 *             `tick at most 6`, `check up to 7`, `do not select more than 5`.
 *   Chinese — `最多选 2 个`, `最多可选 3 个`, `最多可以选四个`, `至多选 5 项`,
 *             `选最多 2 个`, `选不超过 3 个`. A classifier (`个/项/条/种/款`) is
 *             required, so `最多选2次` and `最多 2 小时` stay prose.
 *   Japanese — `最大2つ選んで`, `最大で 4 個選べます`, `2つまで選`, `5件まで選択できます`,
 *             `ファイルを2つまで選んで`. Arabic digits only.
 * After that verb the number may be followed by any noun — `pick up to two files`,
 * `choose at most 3 regions`, `pick up to 8 services` — and English word numbers
 * (`one`–`ten`) work exactly like digits. Only a time or size unit is excluded, so
 * `pick up to 2 minutes`, `check up to 1 hour`, `choose at most 50 MB` and
 * `pick up to one hundred files` stay prose.
 * A cap phrase with no selection verb is prose about something else, not an instruction
 * about this question: `up to 2 minutes`, `at most 2 files`, `up to one hundred`,
 * `最多 2 项`, `最大2つ`, `3つまで` all leave the card unlimited. A bare `At most two.`
 * or `Up to 2.` with no verb is deliberately not read either: without the verb it cannot
 * be told apart from prose about time or size. The guide's known limitations say so.
 * Numbers: Arabic digits and English words `one`–`ten`; Chinese numerals `一`–`十` and
 * `两` inside the Chinese phrase. `1`–`8` apply; `9`, `10` and `0` are outside the
 * supported range and are ignored exactly like an unreadable phrase.
 *
 * The cap never decides whether a question takes several answers: only the question's own
 * Multiple wording does (`multiSelectQuestion`). The cap applies only while Multiple is
 * on; a single answer is one letter and is unaffected. A Multiple question that states a
 * cap shows it under the options and greys the remaining rows once that many are ticked,
 * but a tick is never swallowed: the extra letter enters the answer, and Send then offers
 * "keep the first N" or a second press that sends the extra letters. That override is the
 * way out of a cap the parser misread.
 *
 * Deliberately not recognised: `at least 2`, `exactly two`, `2 or more`, `至少`, `最少`,
 * `ちょうど`, `2つ以上`, a bare number or a bare number word, and any wording this list
 * does not name. Those ask for a minimum or an exact count, or say nothing about a cap;
 * guessing from them is worse than leaving the card unlimited, which is also why the send
 * step offers an explicit override for a misread.
 *
 * Regex shape: every pattern is a fixed prefix, one verb, one cap phrase and one bounded
 * number group; no repeated group contains another repetition, so a hostile long line
 * cannot backtrack exponentially.
 */

export interface OptionQuestion {
  number: number | string | null;
  title: string;
  text: string;
  options: { letter: string; text: string; recommended: boolean }[];
  /** Letters after H that the card lists but does not offer as choices. */
  extraLetters?: string[];
  /**
   * The original option-like lines after H, in reply order, for "Copy this question".
   * The explanation lines under one such option stay with it, joined by newlines, as
   * A–H keep theirs in the option text. A fenced code block under that option is
   * inserted in the same place, as a plain ``` block with the same indent stripped
   * as an A–H fence. The card still draws only A–H as buttons and this field never
   * enters `options`, so sending and drafts keep seeing A–H alone.
   * Absent when the question has no such lines.
   */
  extraOptionLines?: string[];
  /** The question says it takes more than one option; the card starts with Multiple on. */
  multi?: boolean;
  /**
   * The question's own wording caps how many options one answer may hold while Multiple
   * is on. `1`–`8`; absent means no cap.
   */
  maxChoices?: number;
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

/**
 * The stem blocks exactly as `OptionCard` draws them: every text block is trimmed before
 * the card's Markdown reader sees it. A stem that opens with an indented fence only becomes
 * a fence because of that trim, while the code body keeps whatever indentation it has. The
 * identity reads the stem through this same function so its runs cannot disagree with the
 * drawing.
 */
export function answerCardStemParts(
  display: OptionQuestionDisplayText | undefined,
  question: OptionQuestion,
): OptionQuestionDisplayPart[] {
  const parts = display?.question ?? [{ kind: "text" as const, text: question.text }];
  return parts.map(part => part.kind === "text" ? { kind: "text" as const, text: part.text.trim() } : part);
}

/**
 * An option's first line is its title; the rest of that first block and every following
 * markdown block are its explanation. The row, the titles-only switch and the same-question
 * identity all read this one split, so "this option has an explanation" means the same
 * thing everywhere, and an inline run cut by the title boundary is never rejoined into one
 * visible code run.
 */
export function splitOptionExplanation(
  option: OptionQuestion["options"][number],
  display: OptionQuestionDisplayText | undefined,
): { title: string; explanation: OptionQuestionDisplayPart[] } {
  const [firstPart, ...following] = display?.options[option.letter] ?? [{ kind: "text" as const, text: option.text }];
  const [title, ...rest] = (firstPart?.text ?? option.text).split("\n");
  return {
    title: title ?? "",
    explanation: [...(rest.length ? [{ kind: "text" as const, text: rest.join("\n") }] : []), ...following],
  };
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

/**
 * A line that would turn Multiple on, or that states a choice cap, when it sits in the
 * text after the options. Explanation lines that merely start with a verb such as
 * "check" are not prompts: only the multiple-wording itself, or a line `choiceLimit`
 * reads as a cap, counts.
 */
function isTrailingPrompt(line: string): boolean {
  const opensInstruction = /^(?:[-*]\s*)?(?:please\s+)?(?:select|choose|check|tick|pick)\b/i.test(line)
    || /^(?:可多选|多选|複数選択|すべて選んで|いくつでも選)/.test(line);
  if (opensInstruction && multiSelectQuestion(line)) return true;
  return choiceLimit(line) !== null;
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
        displayFences.push({ start: fence.start, end: index });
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

  // Lightweight count of option lines (A..H, letters moving forward) in a run of lines,
  // used only to tell a real question heading from a numbered step inside a stem.
  function countForwardOptions(region: readonly Line[]): number {
    let count = 0;
    let previous = "";
    for (const item of region) {
      const option = readOptionLine(item.text, "H");
      if (!option || option.letter <= previous) continue;
      previous = option.letter;
      count += 1;
    }
    return count;
  }
  // Whether the lines after a numbered line, up to the next numbered line or the end,
  // carry at least two forward option lines.
  function lookaheadHasTwoOptions(start: number): boolean {
    const region: Line[] = [];
    for (let index = start; index < lines.length; index++) {
      const item = lines[index]!;
      if (questionLine(item.text)) break;
      region.push(item);
    }
    return countForwardOptions(region) >= 2;
  }
  // Whether the numbered lines after `start` restart at 1 and count up before two option
  // lines close the run: the shape of a question heading followed by its own numbered
  // steps. A plain list keeps counting from its own first line (2, 3 …) and so is not a
  // heading; its lines stay ordinary stem text.
  function numberedStepsAfter(start: number): boolean {
    let expected = 1;
    let options = 0;
    let previous = "";
    for (let index = start + 1; index < lines.length; index++) {
      const item = lines[index]!;
      const numbered = questionLine(item.text);
      if (numbered) {
        if (numbered.number !== expected) return false;
        expected += 1;
        continue;
      }
      const option = readOptionLine(item.text, "H");
      if (!option || option.letter <= previous) continue;
      previous = option.letter;
      options += 1;
      if (options >= 2) return expected > 1;
    }
    return false;
  }

  const sections: Section[] = [];
  let current: Section = { number: null, lines: [] };
  let keptNumberedInCurrent = false;
  // A numbered line right after a finished question that does not head the next question
  // is a trailing note of the finished one. The baseline reply drops such a note (its
  // section has no options of its own, so it never becomes a question); the note must
  // neither join the next question's stem nor swallow the next question's number line.
  let afterQuestionNote = false;
  for (const [lineIndex, line] of lines.entries()) {
    if (!questionLine(line.text)) {
      current.lines.push(line);
      continue;
    }

    const options = countForwardOptions(current.lines);
    const empty = current.lines.every(item => !item.text.trim());

    if (options >= 1) {
      // A real question heading after a finished question. A section with a single option
      // is invalid, so it is dropped instead of carried into the next question.
      if (options >= 2) sections.push(current);
      const startsQuestion = lookaheadHasTwoOptions(lineIndex + 1) || numberedStepsAfter(lineIndex);
      let displayText: string | undefined;
      const heading = questionLine(line.text, display && (value => { displayText = value; }))!;
      current = { number: heading.number, lines: [{ text: heading.text, index: line.index, displayText }] };
      keptNumberedInCurrent = false;
      afterQuestionNote = !startsQuestion;
      continue;
    }

    if (keptNumberedInCurrent) {
      current.lines.push(line);
      continue;
    }

    // No options yet: a numbered line with two options ahead before the next numbered
    // line is a question heading; whatever lead-in text came before stays in its stem.
    // A heading whose own numbered steps restart at 1 counts as one too, and those steps
    // then stay in its stem. Any other numbered line is a step or list line: kept raw,
    // prefix included, in the stem.
    if (lookaheadHasTwoOptions(lineIndex + 1) || numberedStepsAfter(lineIndex)) {
      let displayText: string | undefined;
      const heading = questionLine(line.text, display && (value => { displayText = value; }))!;
      const leadIn = empty || afterQuestionNote ? [] : current.lines;
      current = { number: heading.number, lines: [...leadIn, { text: heading.text, index: line.index, displayText }] };
      keptNumberedInCurrent = false;
      afterQuestionNote = false;
      continue;
    }

    // A trailing note keeps collecting as a note instead of starting a step run, so the
    // next numbered question still starts its own section with a clean stem.
    if (!afterQuestionNote) keptNumberedInCurrent = true;
    current.lines.push(line);
  }
  sections.push(current);

  const questions: OptionQuestion[] = [];
  let firstQuestionIndex: number | undefined;
  let recommendedFound = false;
  let fenceIndex = 0;
  for (const [sectionIndex, section] of sections.entries()) {
    const options: OptionQuestion['options'] = [];
    const extraLetters = new Set<string>();
    const extraOptionLines: string[] = [];
    const before: string[] = [];
    const after: string[] = [];
    const optionLines: string[][] = [];
    const displayBefore: DisplayLine[] = [];
    const displayOptions: DisplayLine[][] = [];
    let stemStarted = false;
    let optionStarted = false;
    let continuation: "option" | "extra" | undefined;
    let canAttachIndentedFence = false;
    // A fence under an after-H option follows the same two rules as A–H: any fence while
    // that option's run is still open, and an indented fence after a blank line.
    let canAttachExtraIndentedFence = false;
    // Set when an after-H option itself comes after a blank. Its following lines are
    // still its explanation, but a multiple-choice prompt or a choice cap stays in
    // `after`, and every attached line is also recorded there so Multiple and the cap
    // keep the same inputs as when those lines were not attached.
    let extraAfterGap = false;
    let invalid = false;
    const fenceCode = (start: number, closing: number) => {
      const indent = /^ */.exec(source[start]!)![0].length;
      return source.slice(start + 1, closing).map(line => line.slice(Math.min(indent, /^ */.exec(line)![0].length))).join("\n");
    };
    // Recognition never sees a fence. Display it in the stem, or keep the existing
    // option attachment rule (adjacent, or indented after a blank). An after-H option
    // takes its own fences the same way, into the copy line rather than the card.
    const addFencesBefore = (end: number) => {
      while (displayFences[fenceIndex] && displayFences[fenceIndex]!.start < end) {
        const { start, end: closing } = displayFences[fenceIndex++]!;
        const indented = source[start]!.startsWith(" ");
        const code = fenceCode(start, closing);
        if (extraOptionLines.length && (continuation === "extra" || (canAttachExtraIndentedFence && indented))) {
          const last = extraOptionLines.length - 1;
          extraOptionLines[last] = `${extraOptionLines[last]!}\n\`\`\`\n${code}\n\`\`\``;
          continue;
        }
        if (!display) continue;
        const output = !optionStarted && stemStarted ? displayBefore
          : continuation === "option" || (canAttachIndentedFence && indented)
            ? displayOptions[displayOptions.length - 1] : undefined;
        if (!output) continue;
        output.push({ code });
      }
    };
    for (const line of section.lines) {
      addFencesBefore(line.index);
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
        canAttachExtraIndentedFence = false;
      } else if (option) {
        // Later letters belong to the original reply, not to H or the card's choices.
        // The copy keeps each such line verbatim on its own question; letters stay
        // de-duplicated for the card note, lines stay in reply order including repeats.
        // A blank line before this letter starts a new run. The lines under it still
        // attach, including after a blank between two such letters.
        extraLetters.add(option.letter);
        extraOptionLines.push(line.text.trim());
        if (!continuation) extraAfterGap = true;
        continuation = "extra";
        canAttachIndentedFence = false;
        canAttachExtraIndentedFence = true;
      } else if (continuation === "option") {
        optionLines[optionLines.length - 1]!.push(line.text.trim());
        if (display) displayOptions[displayOptions.length - 1]!.push({ index: line.index, text: line.text.trim() });
      } else if (continuation === "extra" && extraOptionLines.length) {
        // The lines under an after-H option are its explanation, as the lines under an
        // A–H option are that option's: trimmed the same way, kept on the same option
        // and the same question. They are never choices and never reach another question.
        // A run that began after a blank still feeds `after`, so a multiple prompt or a
        // cap sentence keeps its old effect, and that sentence itself is not an explanation.
        const text = line.text.trim();
        const last = extraOptionLines.length - 1;
        if (extraAfterGap && isTrailingPrompt(text)) {
          after.push(text);
          continuation = undefined;
          canAttachIndentedFence = false;
          canAttachExtraIndentedFence = false;
        } else {
          extraOptionLines[last] = `${extraOptionLines[last]!}\n${text}`;
          if (extraAfterGap) after.push(text);
        }
      } else if (!continuation) {
        // A standalone line after the options may be this question's instruction
        // (`Select all that apply.`), not an option continuation.
        after.push(line.text.trim());
        canAttachIndentedFence = false;
        canAttachExtraIndentedFence = false;
      }
    }
    addFencesBefore(sections[sectionIndex + 1]?.lines[0]?.index ?? source.length);
    if (invalid || options.length < 2) continue;
    for (let index = 0; index < options.length; index++) options[index]!.text = optionLines[index]!.join('\n');
    const questionText = before.join('\n').trim();
    const instruction = after.find(line => /^(?:[-*]\s*)?(?:please\s+)?(?:select|choose|check|tick|pick)\b/i.test(line)
      || /^(?:可多选|多选|複数選択|すべて選んで|いくつでも選)/.test(line));
    // The cap is read from the stem and from the lines after the options (the same place
    // `Select all that apply` is read), and only where a selection verb carries it. It
    // stays a field: it never decides whether the question is a Multiple one, and the card
    // applies it only while Multiple is on.
    const limitText = after.length ? `${questionText}\n${after.join('\n')}` : questionText;
    const choiceCap = choiceLimit(limitText);
    const question: OptionQuestion = {
      number: section.number,
      title: firstSentence(questionText),
      text: questionText,
      options,
      multi: multiSelectQuestion(instruction ? `${questionText}\n${instruction}` : questionText),
      ...(choiceCap !== null ? { maxChoices: choiceCap } : {}),
      ...(extraLetters.size ? { extraLetters: [...extraLetters], extraOptionLines } : {}),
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

/**
 * Implementation of the choice-cap rules at the top of this file. The numbers and
 * patterns here are that comment; a wording change belongs in both places in one edit.
 */
const ENGLISH_CAP_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const CHINESE_CAP_NUMBERS: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};
// A number the phrase may carry: digits, or the word `one`–`ten`. Any noun may follow it
// (`pick up to two files`, `choose at most 3 regions`): the selection verb above already
// makes the phrase a cap on this question. Only a time or size unit is excluded, because
// then the number counts time or size rather than options (`pick up to 2 minutes`,
// `check up to 1 hour`, `choose at most 50 MB`). `hundred`/`thousand` stay excluded so
// `pick up to one hundred files` is not read as a cap of one.
const CAP_UNIT = "(?![ \\t]*(?:(?:minutes?|mins?|seconds?|secs?|hours?|hrs?|days?|weeks?|months?|years?|times?|ms|bytes?|mbs?|gbs?|kbs?|tbs?|percent|hundred|thousand)\\b|%))";
const CAP_NUMBER = `(?:([0-9]{1,2})(?![0-9])(?!\\.[0-9])${CAP_UNIT}|(one|two|three|four|five|six|seven|eight|nine|ten)(?![a-z])${CAP_UNIT})`;
// A selection verb right before the cap phrase. Without it the phrase is prose about
// something else (`up to 2 minutes`, `at most 2 files`), not a cap on this question.
const CAP_EN = new RegExp(`(?<![a-z])(?:pick|choose|select|tick|check)[ \\t]+(?:up to|at most|no more than|maximum of|max\\.?)[ \\t]+${CAP_NUMBER}`);
// `Do not select more than 5` is a cap only because of the negation: `select more than 5`
// on its own asks for at least six.
const CAP_EN_NEGATED = new RegExp(`(?<![a-z])(?:do not|don't|never)[ \\t]+(?:pick|choose|select|tick|check)[ \\t]+more[ \\t]+than[ \\t]+${CAP_NUMBER}`);
const CAP_ZH = /(?:最多|至多|不超过)(?:[ \t]*(?:可以|可)?(?:选|挑|勾选|选择))[ \t]*([0-9]{1,2}|[一二两三四五六七八九十])[ \t]*(?:个|项|条|种|款)|(?:选|挑|勾选|选择)[ \t]*(?:最多|至多|不超过)[ \t]*([0-9]{1,2}|[一二两三四五六七八九十])[ \t]*(?:个|项|条|种|款)/;
const CAP_JA = /最大(?:で)?[ \t]*([0-9]{1,2})[ \t]*(?:つ|個|件|項目)(?:まで)?[ \t]*選|([0-9]{1,2})[ \t]*(?:つ|個|件|項目)[ \t]*まで[ \t]*選/;

/** How many options one question allows, from its own wording; null means no cap. */
export function choiceLimit(text: string): number | null {
  const value = text.normalize("NFKC").toLowerCase();
  const read = (match: RegExpExecArray | null): number | null => {
    if (!match) return null;
    const raw = match.slice(1).find(part => part !== undefined);
    if (raw === undefined) return null;
    const number = /^[0-9]+$/.test(raw)
      ? Number(raw)
      : ENGLISH_CAP_NUMBERS[raw] ?? CHINESE_CAP_NUMBERS[raw];
    if (number === undefined || !Number.isSafeInteger(number)) return null;
    if (number === 1) return 1;
    return number >= 2 && number <= 8 ? number : null;
  };
  for (const pattern of [CAP_EN, CAP_EN_NEGATED, CAP_ZH, CAP_JA]) {
    const limit = read(pattern.exec(value));
    if (limit !== null) return limit;
  }
  return null;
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
