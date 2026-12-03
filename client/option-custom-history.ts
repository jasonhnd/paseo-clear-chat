import { customAnswerLetter, formatCustomAnswers, type ConfirmedOptionAnswer } from './option-custom-answer';
import { choiceLetters, formatPartialAnswers, questionNumber, unescapeCustomContent, unescapeNote, type OptionQuestionSet } from './option-questions';

/**
 * Decode a formatter message into question-indexed ConfirmedOptionAnswer values.
 * Returns null for ordinary-only messages, invalid or duplicate identifiers, and
 * ambiguous block-shaped content (including extra or repeated block markers).
 * Callers should retain the original message when decoding fails.
 */
export function parseCustomAnswerHistory(
  set: OptionQuestionSet,
  message: string,
): Record<number, ConfirmedOptionAnswer> | null {
  return parseHistory(set, message, false) ?? parseHistory(set, message, true)
    ?? parsePartialHistory(set, message, false) ?? parsePartialHistory(set, message, true);
}

function parseHistory(set: OptionQuestionSet, message: string, legacyIdentifiers: boolean): Record<number, ConfirmedOptionAnswer> | null {
  const separator = message.indexOf('\n\n');
  if (separator < 0) return null;
  const tokens = message.slice(0, separator).split(' ');
  if (tokens.length !== set.questions.length) return null;

  const answers: Record<number, ConfirmedOptionAnswer> = {};
  const identifiers = new Set<string>();
  const possibleTokens = new Set<string>();
  const custom: { index: number; token: string; letter: string }[] = [];
  for (let index = 0; index < set.questions.length; index++) {
    const question = set.questions[index]!;
    const identifier = String(legacyIdentifiers ? question.number ?? '' : questionNumber(set, index));
    if (!/^(?:[0-9]+|[A-Z][0-9]+)?$/.test(identifier) || identifiers.has(identifier)) return null;
    identifiers.add(identifier);
    const letters = question.options.map(option => option.letter);
    if (!letters.length || letters.some((letter, i) => !/^[A-H]$/.test(letter) || (i > 0 && letter <= letters[i - 1]!))) return null;
    const synthetic = customAnswerLetter(question);
    for (const letter of [...letters, synthetic]) {
      const candidate = identifier + letter;
      if (possibleTokens.has(candidate)) return null;
      possibleTokens.add(candidate);
    }
    const token = tokens[index]!;
    const letter = token.slice(identifier.length);
    if (token !== identifier + letter) return null;
    const chosen = choiceLetters(letter);
    if (chosen.length && chosen.join(',') === letter && chosen.every(candidate => letters.includes(candidate))) {
      answers[index] = { kind: 'option', letter: chosen.join(',') };
    } else if (letter === synthetic) custom.push({ index, token, letter });
    else return null;
  }
  if (!custom.length) return null;

  const body = message.slice(separator + 2);
  // A marker is only a complete label at the start or after a blank line.
  // Unknown marker-shaped labels are also ambiguous with extra blocks.
  const marker = /(?:^|\n\n)([A-Z]?[0-9]*[A-Z])：\n/g;
  const matches = [...body.matchAll(marker)];
  if (matches.length !== custom.length) return null;
  for (let i = 0; i < custom.length; i++) {
    const expected = custom[i]!;
    const match = matches[i]!;
    if (match[1] !== expected.token || (i === 0 && match.index !== 0)) return null;
    const start = match.index! + match[0].length;
    const end = i + 1 < matches.length ? matches[i + 1]!.index! : body.length;
    const raw = body.slice(start, end);
    // A label immediately at the start of the stored body is ambiguous too. Check the
    // stored (escaped) text, because only an unescaped `：` can start a real block.
    if (!raw.trim() || /^[A-Z]?[0-9]*[A-Z]：\n/.test(raw)) return null;
    const content = unescapeCustomContent(raw);
    answers[expected.index] = { kind: 'custom', letter: expected.letter, content };
  }
  return formatCustomAnswers(set, answers, legacyIdentifiers)?.message === message ? answers : null;
}

interface PartialTokenAnswer {
  index: number;
  letters: string[];
  note: string | null;
}

/** Split a partial header on spaces outside a note's parentheses. */
function splitPartialHeader(value: string): string[] | null {
  const tokens: string[] = [];
  let current = '';
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i]!;
    if (char === '\\' && i + 1 < value.length) {
      current += char + value[i + 1]!;
      i += 1;
      continue;
    }
    if (char === '(' || char === '（') depth += 1;
    else if (char === ')' || char === '）') {
      depth -= 1;
      if (depth < 0) return null;
    } else if ((char === ' ' || char === '\t') && depth === 0 && value[i + 1] !== '(' && value[i + 1] !== '（') {
      if (current) tokens.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  if (depth !== 0) return null;
  if (current) tokens.push(current);
  return tokens.length ? tokens : null;
}

/** One `1A`, `2B,C` or `1B (note)` header token, with its question index. */
function partialTokenAnswer(set: OptionQuestionSet, token: string, legacyIdentifiers: boolean): PartialTokenAnswer | null {
  const identifiers = set.questions.map((question, index) => String(legacyIdentifiers ? question.number ?? '' : questionNumber(set, index)));
  if (new Set(identifiers).size !== identifiers.length) return null;
  const found: PartialTokenAnswer[] = [];
  for (let index = 0; index < identifiers.length; index += 1) {
    const identifier = identifiers[index]!;
    if (!/^(?:[0-9]+|[A-Z][0-9]+)$/.test(identifier) || !token.startsWith(identifier)) continue;
    const match = /^([A-H](?:,[A-H])*)(?: \(([\s\S]*)\))?$/.exec(token.slice(identifier.length));
    if (!match) continue;
    found.push({ index, letters: match[1]!.split(','), note: match[2] === undefined ? null : unescapeNote(match[2]) });
  }
  return found.length === 1 ? found[0]! : null;
}

/** One block body keyed by `questionNumber + letter`, with escaped markers restored. */
function partialBlocks(body: string): Map<string, string> | null {
  const pattern = /(?:^|\n\n)([0-9０-９]{1,2})([A-ZＡ-Ｚ])：\n/g;
  const matches = [...body.matchAll(pattern)];
  if (!matches.length) return null;
  const blocks = new Map<string, string>();
  for (let i = 0; i < matches.length; i += 1) {
    const number = Number(matches[i]![1]!.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10)));
    const rawLetter = matches[i]![2]!;
    const code = rawLetter.charCodeAt(0);
    const letter = code >= 0xff21 ? String.fromCharCode(code - 0xff21 + 65) : rawLetter;
    const start = matches[i]!.index! + matches[i]![0].length;
    const end = i + 1 < matches.length ? matches[i + 1]!.index! : body.length;
    const content = unescapeCustomContent(body.slice(start, end).trim());
    if (!content) return null;
    const key = `${number}${letter}`;
    if (blocks.has(key)) return null;
    blocks.set(key, content);
  }
  return blocks;
}

/**
 * A partial send may carry a written answer: only some questions appear in the header,
 * and their blocks follow. The full-layout decoder above requires one token per question,
 * so this fallback decodes the subset by question number and accepts it only when
 * `formatPartialAnswers` reproduces the message exactly.
 */
function parsePartialHistory(set: OptionQuestionSet, message: string, legacyIdentifiers: boolean): Record<number, ConfirmedOptionAnswer> | null {
  const separator = message.indexOf('\n\n');
  if (separator < 0) return null;
  const tokens = splitPartialHeader(message.slice(0, separator));
  if (!tokens || tokens.length > set.questions.length) return null;
  const blocks = partialBlocks(message.slice(separator + 2));
  if (!blocks) return null;
  const answers: Record<number, ConfirmedOptionAnswer> = {};
  const customKeys = new Set<string>();
  for (const token of tokens) {
    const parsed = partialTokenAnswer(set, token, legacyIdentifiers);
    if (!parsed || answers[parsed.index]) return null;
    const question = set.questions[parsed.index]!;
    const letters = parsed.letters;
    if (new Set(letters).size !== letters.length) return null;
    if (letters.length === 1 && letters[0] === customAnswerLetter(question)) {
      if (parsed.note !== null) return null;
      const key = `${questionNumber(set, parsed.index)}${letters[0]}`;
      const content = blocks.get(key);
      if (content === undefined) return null;
      answers[parsed.index] = { kind: 'custom', letter: letters[0]!, content };
      customKeys.add(key);
      continue;
    }
    if (!letters.every(letter => question.options.some(option => option.letter === letter))) return null;
    answers[parsed.index] = {
      kind: 'option',
      letter: letters.join(','),
      ...(parsed.note !== null && parsed.note !== '' ? { note: parsed.note } : {}),
    };
  }
  for (const key of blocks.keys()) if (!customKeys.has(key)) return null;
  return formatPartialAnswers(set, answers) === message ? answers : null;
}
