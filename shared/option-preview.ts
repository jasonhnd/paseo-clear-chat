import { parseOptionQuestions } from "./option-questions";
import { previewQuestionOptions } from "./question-notifications";

/**
 * The answer-queue row's option line: the first question's first three options in the
 * notification body's `A Full · B 10% · C 1%` shape. Null when the reply text carries no
 * lettered first question with at least two options.
 *
 * This module only adapts the existing parser and the notification's preview cut; it adds
 * no second set of option rules. The result is plain text: Markdown characters stay
 * characters, and the row draws it as one string.
 *
 * Cost, measured through this adapter on a 40-row queue: about 3 ms for 2 KB replies,
 * 4 ms for 10 KB, and 12-17 ms for 50 KB replies, under the 50 ms the design allows
 * for one refresh.
 */
export function optionPreviewText(replyText: string | null | undefined): string | null {
  if (!replyText) return null;
  const first = parseOptionQuestions(replyText)?.questions[0];
  if (!first || first.options.length < 2) return null;
  const previews = previewQuestionOptions(first.options);
  if (previews.length < 2) return null;
  return previews.map(({ letter, text }) => `${letter} ${text}`).join(" · ");
}

/**
 * Parse results are cached by the queue's row key (conversation, reply time and reply
 * text), so a redraw reads the stored string instead of parsing every row again. A changed
 * reply text is a new key, and `retainOptionPreviewKeys` drops the rows that left the list.
 */
const previews = new Map<string, string | null>();

export function cachedOptionPreviewText(rowKey: string, replyText: string | null | undefined): string | null {
  const cached = previews.get(rowKey);
  if (cached !== undefined) return cached;
  const preview = optionPreviewText(replyText);
  previews.set(rowKey, preview);
  return preview;
}

export function retainOptionPreviewKeys(keys: readonly string[]): void {
  const live = new Set(keys);
  for (const key of [...previews.keys()]) if (!live.has(key)) previews.delete(key);
}

export function clearOptionPreviewCache(): void {
  previews.clear();
}
