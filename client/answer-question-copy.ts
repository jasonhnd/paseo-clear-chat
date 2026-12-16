import {
  answerCardStemParts,
  splitOptionExplanation,
  type OptionQuestion,
  type OptionQuestionDisplayPart,
  type OptionQuestionDisplayText,
} from "../shared/option-questions";
import type { Translate } from "./translation";

/**
 * The most text "Copy this question" will put on the clipboard. A question above it is not
 * copied at all: a silently shortened question is worse to check than none, and the card
 * says so and keeps the reply entry beside it.
 */
export const ANSWER_QUESTION_COPY_MAX_LENGTH = 20_000;

/**
 * How long the copy action keeps "Copied"/"Not copied" before returning to its idle label.
 * The click itself blurs the button and the pointer usually leaves it, so the receipt must
 * survive both; eight seconds is long enough to read and short enough not to look stuck.
 */
export const ANSWER_QUESTION_COPY_STATUS_MS = 8_000;

export interface AnswerQuestionCopy {
  text: string;
  tooLong: boolean;
}

function asText(part: OptionQuestionDisplayPart): string {
  if (part.kind === "code") return ["```", part.text, "```"].join("\n");
  return part.text;
}

/**
 * English copy's marker starts with an ASCII "(" and needs a separating space. The Chinese
 * and Japanese markers start with a full-width "（" that already separates itself, where a
 * half-width space reads as a stray gap ("48 小时 （原题推荐）").
 */
function recommendationSuffix(t: Translate): string {
  const marker = t("answerCard.copyQuestion.recommended");
  return /^[\x21-\x7E]/.test(marker) ? ` ${marker}` : marker;
}

/**
 * The active question as plain text: its stem, every option with the explanation and code
 * the card draws, and the reply's own recommendation marker. Drafts, notes, choices and
 * the other questions of the set are deliberately absent, so the text can be handed to
 * another agent as the question itself, not as an answer.
 */
export function answerQuestionCopyText(
  question: OptionQuestion,
  display: OptionQuestionDisplayText | undefined,
  number: number,
  t: Translate,
): AnswerQuestionCopy {
  const lines = [t("answerCard.copyQuestion.heading", { number })];
  for (const part of answerCardStemParts(display, question)) {
    const text = asText(part).trim();
    if (text) lines.push(text);
  }
  for (const option of question.options) {
    const { title, explanation } = splitOptionExplanation(option, display);
    const recommended = option.recommended ? recommendationSuffix(t) : "";
    lines.push(`${option.letter}｜${title.trim()}${recommended}`);
    for (const part of explanation) {
      const text = asText(part).trim();
      if (text) lines.push(text);
    }
  }
  // Lines after H are not choices, so they never enter `options`. The copy carries each
  // original line, with the explanation lines and fenced code kept under it in reply
  // order, as ordinary lines on this question only. With no such lines this loop adds
  // nothing, and the text is unchanged. A question pushed over the limit by them still
  // falls under the budget below.
  for (const line of question.extraOptionLines ?? []) {
    const text = line.trim();
    if (text) lines.push(text);
  }
  const text = lines.join("\n");
  return { text, tooLong: text.length > ANSWER_QUESTION_COPY_MAX_LENGTH };
}
