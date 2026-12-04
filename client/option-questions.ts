/**
 * The option-card parser lives in `shared/` because the plugin server also reads past agent
 * replies: the decision ledger pairs a person's answer with the card it answered. A server
 * module may not import anything under `client/` (the host refuses a plugin whose server
 * bundle pulls in the client runtime), so the one implementation moved and this path keeps
 * every existing client import working.
 */
export * from "../shared/option-questions";
import { parseOptionQuestions, type OptionQuestion, type OptionQuestionDisplayText } from "../shared/option-questions";

// Keep display copy out of the parsed option set used for answers and the ledger.
const displayText = new WeakMap<OptionQuestion, OptionQuestionDisplayText>();

export function parseAnswerCardQuestions(reply: string) {
  return parseOptionQuestions(reply, (question, text) => displayText.set(question, text));
}

export function answerCardText(question: OptionQuestion) {
  return displayText.get(question);
}
