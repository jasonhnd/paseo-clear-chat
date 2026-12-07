import { readAnswerHeader } from '../shared/answer-text';
import { customAnswerLetter, formatCustomAnswers, type ConfirmedOptionAnswer } from './option-custom-answer';
import { choiceLetters, formatPartialAnswers, questionNumber, unescapeCustomContent, type OptionQuestionSet } from './option-questions';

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

/** The identifiers each question's token must carry, or null when they cannot be told apart. */
function messageIdentifiers(set: OptionQuestionSet, legacyIdentifiers: boolean): string[] | null {
  const identifiers = set.questions.map((question, index) =>
    String(legacyIdentifiers ? question.number ?? '' : questionNumber(set, index)));
  for (const identifier of identifiers) if (!/^(?:[0-9]+|[A-Z][0-9]+)?$/.test(identifier)) return null;
  return new Set(identifiers).size === identifiers.length ? identifiers : null;
}

function parseHistory(set: OptionQuestionSet, message: string, legacyIdentifiers: boolean): Record<number, ConfirmedOptionAnswer> | null {
  const separator = message.indexOf('\n\n');
  if (separator < 0) return null;
  const tokens = readAnswerHeader(message.slice(0, separator));
  if (!tokens || tokens.length !== set.questions.length) return null;
  const identifiers = messageIdentifiers(set, legacyIdentifiers);
  if (!identifiers) return null;

  const answers: Record<number, ConfirmedOptionAnswer> = {};
  const custom: { index: number; token: string; letter: string }[] = [];
  for (let index = 0; index < set.questions.length; index++) {
    const question = set.questions[index]!;
    const identifier = identifiers[index]!;
    const letters = question.options.map(option => option.letter);
    if (!letters.length || letters.some((letter, i) => !/^[A-H]$/.test(letter) || (i > 0 && letter <= letters[i - 1]!))) return null;
    const synthetic = customAnswerLetter(question);
    const token = tokens[index]!;
    if (token.identifier !== identifier) return null;
    const chosen = token.letters;
    if (new Set(chosen).size !== chosen.length) return null;
    const label = `${identifier}${chosen.join(',')}`;
    if (chosen.every(candidate => letters.includes(candidate))) {
      answers[index] = { kind: 'option', letter: chosen.join(','), ...(token.note ? { note: token.note } : {}) };
    } else if (chosen.length === 1 && chosen[0] === synthetic && token.note === null) {
      custom.push({ index, token: label, letter: synthetic });
    } else return null;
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

/**
 * A partial send may carry a written answer: only some questions appear in the header,
 * and their blocks follow. The full-layout decoder above requires one token per question,
 * so this fallback decodes the subset by question number and accepts it only when
 * `formatPartialAnswers` reproduces the message exactly.
 */
function parsePartialHistory(set: OptionQuestionSet, message: string, legacyIdentifiers: boolean): Record<number, ConfirmedOptionAnswer> | null {
  const separator = message.indexOf('\n\n');
  if (separator < 0) return null;
  const tokens = readAnswerHeader(message.slice(0, separator));
  if (!tokens || tokens.length > set.questions.length) return null;
  const identifiers = messageIdentifiers(set, legacyIdentifiers);
  if (!identifiers) return null;
  const blocks = partialBlocks(message.slice(separator + 2));
  if (!blocks) return null;
  const answers: Record<number, ConfirmedOptionAnswer> = {};
  const customKeys = new Set<string>();
  for (const token of tokens) {
    const index = identifiers.indexOf(token.identifier);
    const question = index >= 0 ? set.questions[index]! : undefined;
    if (!question || answers[index]) return null;
    const letters = token.letters;
    if (new Set(letters).size !== letters.length) return null;
    const number = questionNumber(set, index);
    if (letters.length === 1 && letters[0] === customAnswerLetter(question)) {
      if (token.note !== null) return null;
      const key = `${number}${letters[0]}`;
      const content = blocks.get(key);
      if (content === undefined) return null;
      answers[index] = { kind: 'custom', letter: letters[0]!, content };
      customKeys.add(key);
      continue;
    }
    if (!letters.every(letter => question.options.some(option => option.letter === letter))) return null;
    answers[index] = {
      kind: 'option',
      letter: letters.join(','),
      ...(token.note !== null && token.note !== '' ? { note: token.note } : {}),
    };
  }
  for (const key of blocks.keys()) if (!customKeys.has(key)) return null;
  // A header that already names every question belongs to the strict parser above.
  if (Object.keys(answers).length === set.questions.length) return null;
  return formatPartialAnswers(set, answers) === message ? answers : null;
}

/** One block body keyed by its marker, using the same labels the full parser rejects. */
function partialBlocks(body: string): Map<string, string> | null {
  const marker = /(?:^|\n\n)([A-Z]?[0-9]*[A-Z])：\n/g;
  const matches = [...body.matchAll(marker)];
  if (!matches.length || matches[0]!.index !== 0) return null;
  const blocks = new Map<string, string>();
  for (let i = 0; i < matches.length; i += 1) {
    const token = matches[i]![1]!;
    const start = matches[i]!.index! + matches[i]![0].length;
    const end = i + 1 < matches.length ? matches[i + 1]!.index! : body.length;
    const raw = body.slice(start, end);
    if (!raw.trim() || /^[A-Z]?[0-9]*[A-Z]：\n/.test(raw)) return null;
    const content = unescapeCustomContent(raw);
    if (!content || blocks.has(token)) return null;
    blocks.set(token, content);
  }
  return blocks;
}
