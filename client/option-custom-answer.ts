import { choiceLetters, escapeCustomContent, formatOptionAnswer, noteSuffix, questionNumber, type OptionChoice, type OptionQuestion, type OptionQuestionSet } from './option-questions';

export type ConfirmedOptionAnswer =
  | ({ kind: 'option' } & OptionChoice)
  | { kind: 'custom'; letter: string; content: string };

export interface FormattedCustomAnswers {
  index: string;
  message: string;
}

// Parsed questions always contain original options in ascending A-H order.
export function customAnswerLetter(question: OptionQuestion): string {
  const last = question.options[question.options.length - 1]!;
  return String.fromCharCode(last.letter.charCodeAt(0) + 1);
}

export function formatCustomAnswers(
  set: OptionQuestionSet,
  answers: Record<number, ConfirmedOptionAnswer | undefined>,
  legacyIdentifiers = false,
): FormattedCustomAnswers | null {
  const tokens: string[] = [];
  const written: string[] = [];
  const blocks: string[] = [];
  const ordinary: Record<number, OptionChoice> = {};

  for (let index = 0; index < set.questions.length; index++) {
    const question = set.questions[index]!;
    const answer = answers[index];
    if (!answer) return null;
    // A multi-select answer is one comma run (`A,C`); the token keeps it whole.
    const letters = answer.kind === 'option' ? choiceLetters(answer.letter) : [answer.letter];
    const token = `${legacyIdentifiers ? question.number ?? '' : questionNumber(set, index)}${letters.join(',')}`;
    if (answer.kind === 'option') {
      if (!letters.length || letters.some(letter => !question.options.some(option => option.letter === letter))) return null;
      ordinary[index] = { letter: letters.join(','), ...(answer.note ? { note: answer.note } : {}) };
      // A written body for another question does not take the note away from this one:
      // the header carries it, exactly as a partial send already writes `1B (note) 2C`.
      tokens.push(token);
      written.push(`${token}${noteSuffix(answer.note)}`);
    } else if (answer.kind === 'custom') {
      if (answer.letter !== customAnswerLetter(question) || typeof answer.content !== 'string' || !answer.content.trim()) return null;
      blocks.push(`${token}：\n${escapeCustomContent(answer.content)}`);
      tokens.push(token);
      written.push(token);
    } else {
      return null;
    }
  }

  const answerIndex = tokens.join(' ');
  if (blocks.length) return { index: answerIndex, message: `${written.join(' ')}\n\n${blocks.join('\n\n')}` };
  const message = formatOptionAnswer(set, ordinary, legacyIdentifiers);
  return message === null ? null : { index: answerIndex, message };
}
