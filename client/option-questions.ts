export interface OptionQuestion {
  number: number | string | null;
  title: string;
  text: string;
  options: { letter: string; text: string; recommended: boolean }[];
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

type Line = { text: string; index: number };
type Section = { number: number | string | null; lines: Line[] };

function stripPrefix(line: string, question: boolean): string {
  let value = line.trim();
  if (question) {
    while (value.startsWith('#')) value = value.slice(1);
    value = value.trimStart();
  }
  if ((value.startsWith('-') || value.startsWith('*')) && !value.startsWith('**')) {
    value = value.slice(1).trimStart();
  }
  if (value.startsWith('**')) value = value.slice(2);
  return value;
}

function questionLine(line: string): { number: number | string; text: string } | null {
  const value = stripPrefix(line, true);
  const letterNumber = /^([A-Z][0-9]+)(?:\*\*)?(?:[)）.、:：]\s*|[ \t　]+)(.*)$/.exec(value);
  if (letterNumber && letterNumber[2]!.trim()) {
    return { number: letterNumber[1]!, text: letterNumber[2]!.replace(/\*\*\s*$/, '').trim() };
  }
  const match = /^([0-9０-９]+)[)）.、]\s*(.*)$/.exec(value);
  if (!match || !match[2]!.trim()) return null;
  const digits = match[1]!.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10));
  const number = Number(digits);
  if (!Number.isSafeInteger(number)) return null;
  return { number, text: match[2]!.replace(/\*\*\s*$/, '').trim() };
}

function optionLine(line: string): { letter: string; text: string } | null {
  const value = stripPrefix(line, false);
  const match = /^([A-HＡ-Ｈ])(\*\*)?([)）.、:：]|[ \t　])(.*)$/.exec(value);
  if (!match) return null;
  const text = match[4]!.replace(/\*\*\s*$/, '').trim();
  if (!text) return null;
  const code = match[1]!.charCodeAt(0);
  return { letter: String.fromCharCode(code >= 0xff21 ? code - 0xff21 + 65 : code), text };
}

// The marker vocabulary: Chinese 推荐/推荐选/建议, Japanese おすすめ/オススメ/推奨, and the
// English recommended/recommendation/recommend/I recommend. The letter must be an uppercase
// option letter. Japanese needs a colon or a space (ASCII or ideographic) before the letter, so
// ordinary prose such as `おすすめAプラン` cannot match. A negated marker (`不推荐`, `不建议`,
// `not recommended`) names no recommendation.
const RECOMMENDATION = /(?:(?<!不)(?:推荐(?:选)?|建议)[ \t]*(?:[:：][ \t]*)?|(?:おすすめ|オススメ|推奨)(?:[ \t　]*[:：][ \t　]*|[ \t　]+)|(?<![Nn][Oo][Tt][ \t]+)(?:[Rr][Ee][Cc][Oo][Mm][Mm][Ee][Nn][Dd][Ee][Dd][ \t]*[:：][ \t]*|(?:\b[Rr][Ee][Cc][Oo][Mm][Mm][Ee][Nn][Dd][Aa][Tt][Ii][Oo][Nn](?:[ \t]*[:：][ \t]*|[ \t]+)|\b[Ii][ \t]+[Rr][Ee][Cc][Oo][Mm][Mm][Ee][Nn][Dd](?:[ \t]*[:：][ \t]*|[ \t]+))|\b[Rr][Ee][Cc][Oo][Mm][Mm][Ee][Nn][Dd][ \t]+))([A-HＡ-Ｈ])(?![A-Za-zＡ-Ｚａ-ｚ])/;

function recommendationLetter(match: RegExpExecArray): string {
  const code = match[1]!.toUpperCase().charCodeAt(0);
  return String.fromCharCode(code >= 0xff21 ? code - 0xff21 + 65 : code);
}

function recommendation(line: string): string | null {
  const match = RECOMMENDATION.exec(line);
  return match ? recommendationLetter(match) : null;
}

/**
 * A line that carries nothing but the marker, such as `Recommended: A`, `推荐：A` or
 * `おすすめ：A`, optionally bolded, bulleted or closed with punctuation. Agents write it on
 * its own line after the option list, so it names an option without being part of any
 * option's text. A mention inside a sentence, or prose that keeps going after the letter
 * (`Recommended: A because …`), stays ordinary text.
 */
function standaloneRecommendation(line: string): string | null {
  const value = stripPrefix(line, false);
  const match = RECOMMENDATION.exec(value);
  if (!match || match.index !== 0) return null;
  return /^[^\p{L}\p{N}]*$/u.test(value.slice(match[0].length)) ? recommendationLetter(match) : null;
}

/**
 * A numbered recommendation written outside the question, such as
 * `1）队长推荐：A` or `推荐：2B`. In a reply with several questions the number
 * says which question the letter belongs to; without a number the line is only
 * read by the section it sits in. A line that carries anything besides the
 * number, the marker and the letter is ordinary text.
 */
function numberedRecommendation(line: string): { number: number; letter: string } | null {
  let value = stripPrefix(line, false).trim().replace(/\*\*\s*$/, "").trim();
  const marker = "(?:(?:队长|我|PM)[ \\t]*)?(?:推荐(?:选)?|建议|おすすめ|オススメ|推奨|[Rr]ecommend(?:ed|ation)?|[Ii][ \\t]+[Rr]ecommend)[ \\t]*(?:[:：][ \\t]*)?";
  const numberFirst = new RegExp(`^(?:[Qq][ \\t]*)?([0-9０-９]+)[ \\t]*[)）.、:：]?[ \\t]*${marker}([A-HＡ-Ｈ])(?![A-Za-zＡ-Ｚａ-ｚ])[.。]?$`).exec(value);
  const numberLast = numberFirst ? null : new RegExp(`^${marker}(?:[Qq][ \\t]*)?([0-9０-９]+)[ \\t]*([A-HＡ-Ｈ])(?![A-Za-zＡ-Ｚａ-ｚ])[.。]?$`).exec(value);
  const match = numberFirst ?? numberLast;
  if (!match) return null;
  const digits = match[1]!.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10));
  const number = Number(digits);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  const code = match[2]!.toUpperCase().charCodeAt(0);
  return { number, letter: String.fromCharCode(code >= 0xff21 ? code - 0xff21 + 65 : code) };
}

function firstSentence(text: string): string {
  const end = /[!?。！？]|\.(?=\s|$)/.exec(text);
  return (end ? text.slice(0, end.index + 1) : text).slice(0, 100);
}

export function parseOptionQuestions(text: string): OptionQuestionSet | null {
  const lines: Line[] = [];
  let fence: { marker: string; length: number } | undefined;
  const source = text.split(/\r\n|\r|\n/);
  for (let index = 0; index < source.length; index++) {
    const line = source[index]!;
    if (fence) {
      const closing = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
      if (closing && closing[1]!.charAt(0) === fence.marker && closing[1]!.length >= fence.length) fence = undefined;
      continue;
    }
    if (/^\s*>/.test(line)) continue;
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (opening) {
      fence = { marker: opening[1]!.charAt(0), length: opening[1]!.length };
      continue;
    }
    lines.push({ text: line, index });
  }

  const sections: Section[] = [];
  const numbered: { number: number; letter: string }[] = [];
  let current: Section = { number: null, lines: [] };
  let hasNumbered = false;
  for (const line of lines) {
    const stated = numberedRecommendation(line.text);
    if (stated) {
      numbered.push(stated);
      continue;
    }
    const question = questionLine(line.text);
    if (question) {
      if (hasNumbered) sections.push(current);
      hasNumbered = true;
      current = { number: question.number, lines: [{ text: question.text, index: line.index }] };
    } else {
      current.lines.push(line);
    }
  }
  sections.push(current);

  const questions: OptionQuestion[] = [];
  let firstQuestionIndex: number | undefined;
  let recommendedFound = false;
  for (const section of sections) {
    const options: OptionQuestion['options'] = [];
    const before: string[] = [];
    const optionLines: string[][] = [];
    let optionStarted = false;
    let continuation = false;
    let invalid = false;
    for (const line of section.lines) {
      const option = optionLine(line.text);
      if (option) {
        // Letters must move forward inside one section: A, C, E counts, while B then A or a repeat does not.
        // Blank lines and prose between options are ordinary in real replies and must not void the section.
        if (optionStarted && option.letter <= options[options.length - 1]!.letter) invalid = true;
        optionStarted = true;
        continuation = true;
        options.push({ ...option, recommended: false });
        optionLines.push([option.text]);
      } else if (!optionStarted) {
        before.push(line.text);
      } else if (!line.text.trim()) {
        continuation = false;
      } else if (standaloneRecommendation(line.text)) {
        // The marker names an option; it ends the run instead of joining the option above it.
        continuation = false;
      } else if (continuation) {
        optionLines[optionLines.length - 1]!.push(line.text.trim());
      }
    }
    if (invalid || options.length < 2) continue;
    for (let index = 0; index < options.length; index++) options[index]!.text = optionLines[index]!.join('\n');
    const questionText = before.join('\n').trim();
    const question: OptionQuestion = {
      number: section.number,
      title: firstSentence(questionText),
      text: questionText,
      options,
    };
    let recommended = options.find((_, index) => optionLines[index]!.some(line => /(?:(?<!不)推荐|推奨|(?<!\bnot[ \t]+)(?<![\w-])recommended\b)(?=[ \t]*(?:[)）,，.。!！]|$))/i.test(line)));
    if (!recommended) {
      for (const line of section.lines) {
        const letter = recommendation(line.text);
        if (letter) {
          recommended = options.find(option => option.letter === letter);
          if (recommended) break;
        }
      }
    }
    if (recommended) {
      recommended.recommended = true;
      recommendedFound = true;
    }
    questions.push(question);
    if (firstQuestionIndex === undefined) firstQuestionIndex = section.lines[0]?.index;
  }
  // A recommendation stated outside the questions names its question by number. If that
  // number matches no question, or the letter is not that question's, nothing is marked.
  for (const entry of numbered) {
    const matches = questions.filter((question, index) =>
      typeof question.number === "number" ? question.number === entry.number : index + 1 === entry.number);
    if (matches.length !== 1) continue;
    const target = matches[0]!;
    if (target.options.some(option => option.recommended)) continue;
    const option = target.options.find(candidate => candidate.letter === entry.letter);
    if (!option) continue;
    option.recommended = true;
    recommendedFound = true;
  }
  if (!questions.length) return null;
  const hint = lines.some(line => line.index > (firstQuestionIndex ?? -1) && /回法|回复|回一个字母|reply with|reply:|answer with|respond with/i.test(line.text));
  return hint || recommendedFound ? { questions, hint, recommendedFound } : null;
}

export function questionNumber(set: OptionQuestionSet, index: number): number {
  const numbers = set.questions.map(question => question.number);
  const valid = numbers.every(number => typeof number === 'number' && Number.isSafeInteger(number) && number > 0)
    && new Set(numbers).size === numbers.length;
  return valid ? numbers[index] as number : index + 1;
}

export function formatOptionAnswer(set: OptionQuestionSet, choices: Record<number, OptionChoice | undefined>, legacyIdentifiers = false): string | null {
  const answers: string[] = [];
  for (let index = 0; index < set.questions.length; index++) {
    const question = set.questions[index]!;
    const choice = choices[index];
    if (!choice || !question.options.some(option => option.letter === choice.letter)) return null;
    const prefix = legacyIdentifiers ? String(question.number ?? '') : String(questionNumber(set, index));
    const note = choice.note?.replace(/\r\n|\r|\n/g, ' ').trim();
    answers.push(`${prefix}${choice.letter}${note ? ` (${note})` : ''}`);
  }
  return answers.join(' ');
}

export function formatPartialOptionAnswer(set: OptionQuestionSet, choices: Record<number, OptionChoice | undefined>): string {
  const answers: string[] = [];
  set.questions.forEach((question, index) => {
    const choice = choices[index];
    if (!choice || !question.options.some(option => option.letter === choice.letter)) return;
    const note = choice.note?.replace(/\r\n|\r|\n/g, ' ').trim();
    answers.push(`${questionNumber(set, index)}${choice.letter}${note ? ` (${note})` : ''}`);
  });
  return answers.length ? answers.join(' ') + ' ' : '';
}
