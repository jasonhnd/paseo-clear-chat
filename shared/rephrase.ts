import { choiceLetters, questionNumber, type OptionQuestionSet } from "./option-questions";
import { containsAnswerShape } from "./answer-text";

/**
 * "Restate this question": ask the agent for a clearer wording and carry the unfinished
 * answers onto the card that answers the request.
 *
 * Rules (v1, no model, no fuzzy score):
 *
 * 1. What counts as a request. Only the card's own "Restate this question…" action counts.
 *    Ordinary chat text, a typed answer and an agent reply never start a request. Pressing
 *    the action again replaces the stored request; there is never more than one per
 *    conversation. A request made on a read-only, held, sending or queued card does not
 *    exist.
 * 2. Window. The request starts when the plugin hands its message to the host (the send
 *    promise resolves) and lasts 10 minutes from that instant. A card published after that
 *    deadline never receives answers. The clock is the local client clock of the client that
 *    sent the request. A reload or plugin restart drops every request and snapshot.
 * 3. Same conversation. A request only applies to the same `agentId`. It never crosses
 *    conversations.
 * 4. Which card. Only a card whose reply instant is later than the card the request was made
 *    from. A non-card reply does not consume the request. The first later card that passes
 *    rule 5 consumes it; later cards never receive the same snapshot.
 * 5. Question matching. Questions are paired by the number shown on the card
 *    (`questionNumber`: the parsed number when every question has a unique one, otherwise the
 *    1-based position). Pairing also requires at least two of three to match: the number
 *    (already required), the stem text and the option texts. Text is compared after NFKC,
 *    lower-casing, and removing Unicode punctuation and whitespace; option order does not
 *    matter, but the letter-to-text map does. A number with neither the stem nor the option
 *    texts equal is a different question: nothing is carried and nothing is shown for it.
 * 6. What is carried. When the option texts are equal the question is carried: the chosen
 *    letters and their note move to the same question on the new card. A comma run also turns
 *    Multiple on, exactly as if it had been typed. An unconfirmed "Other" text moves into the
 *    open Other field, still unconfirmed. A confirmed written answer is carried as that same
 *    open, unconfirmed text; its synthetic letter is not carried, because it names no option.
 *    The Multiple switch, the active question, the cursor, the titles-only state and every
 *    send, receipt and dismissal flag are not carried.
 * 7. Changed options. When the stem is equal but the option texts are not, the question is not
 *    guessed at: no letter, note or Other text is carried, and the card names the letters
 *    whose text changed, appeared or disappeared. This is a fact about the two texts, not a
 *    semantic comparison.
 * 8. What is never carried. A question with no answer at all contributes nothing; a question
 *    already answered or drafted on the new card keeps the reader's own edit. A request made
 *    from one card, a card at or before the old reply instant, a card outside the window, and
 *    another conversation are all refused.
 * 9. Sending. The request is a normal chat message, never an answer message: it starts with a
 *    localized sentence and the question number, and before it is sent the composed text must
 *    fail `containsCardAnswerShape` for the card's own questions (the raw text and its NFKC
 *    fold are both checked). If the reader's detail would make the message look like an answer
 *    (for example `2B`), nothing is sent and the card asks them to reword it. A normal message
 *    follows the existing rule: the old card becomes read-only with its draft kept; the ledger
 *    sees no answer to record.
 *
 * Known limits, on purpose:
 * - Matching is text, not meaning: a reworded stem together with reworded options does not
 *   carry, and a wrong carry is treated as worse than a miss.
 * - The request and the old question snapshot live in memory only; a plugin reload or page
 *   refresh loses the banner and the old wording. The carried answers themselves are saved as
 *   an ordinary draft, so they survive a reload.
 */

export const REPHRASE_WINDOW_MS = 10 * 60 * 1000;

export type RephraseLanguage = "en" | "zh-CN" | "ja";

export interface RephraseOptionSnapshot {
  letter: string;
  text: string;
}

/** One question of the card the request was made from. */
export interface RephraseQuestionSnapshot {
  /** The number the card shows for this question. */
  number: number;
  /** The question body as parsed, without its number prefix. */
  stem: string;
  options: RephraseOptionSnapshot[];
}

/** The unfinished draft of the old card, as far as carrying needs it. */
export interface RephraseDraftSnapshot {
  choices: Readonly<Record<number, string | undefined>>;
  notes: Readonly<Record<number, string | undefined>>;
  customDrafts: Readonly<Record<number, string>>;
  customConfirmed: Readonly<Record<number, string>>;
  customOpen: Readonly<Record<number, boolean>>;
  multi: Readonly<Record<number, boolean>>;
}

export interface RephraseCarriedQuestion {
  oldIndex: number;
  newIndex: number;
  number: number;
  letters: string[];
  /** True when a letter, note or Other draft actually moved. */
  applied: boolean;
}

export interface RephraseChangedQuestion {
  oldIndex: number;
  newIndex: number;
  number: number;
  letters: string[];
}

export interface RephraseCarryResult {
  /** At least one question paired as carried or changed. */
  matched: boolean;
  choices: Record<number, string>;
  notes: Record<number, string>;
  customDrafts: Record<number, string>;
  customOpen: Record<number, boolean>;
  multi: Record<number, boolean>;
  carried: RephraseCarriedQuestion[];
  changed: RephraseChangedQuestion[];
  /** Numbers present on both cards that matched neither rule. */
  skipped: number[];
  applied: RephraseCarriedQuestion[];
}

/** What the new card stores about the request it answers. */
export interface RephraseCardTrace {
  requestedAt: number;
  oldQuestions: RephraseQuestionSnapshot[];
  carried: Array<{ number: number; letters: string[] }>;
  changed: Array<{ number: number; letters: string[] }>;
}

/** The comparable form of a stem or option text. */
export function normalizeRephraseText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\p{P}\s]+/gu, "");
}

/** Snapshot every question of a card. */
export function rephraseQuestionsFromSet(set: OptionQuestionSet): RephraseQuestionSnapshot[] {
  return set.questions.map((question, index) => ({
    number: questionNumber(set, index),
    stem: question.text,
    options: question.options.map(option => ({ letter: option.letter, text: option.text })),
  }));
}

function optionTextMap(options: ReadonlyArray<{ letter: string; text: string }>): Map<string, string> {
  const map = new Map<string, string>();
  for (const option of options) {
    if (!map.has(option.letter)) map.set(option.letter, normalizeRephraseText(option.text));
  }
  return map;
}

/** Letters whose option text differs, appears or disappears between the two versions. */
export function changedOptionLetters(
  oldOptions: ReadonlyArray<{ letter: string; text: string }>,
  newOptions: ReadonlyArray<{ letter: string; text: string }>,
): string[] {
  const oldMap = optionTextMap(oldOptions);
  const newMap = optionTextMap(newOptions);
  const letters = [...new Set([...oldMap.keys(), ...newMap.keys()])].sort();
  return letters.filter(letter => (oldMap.get(letter) ?? "") !== (newMap.get(letter) ?? ""));
}

function sameOptionTexts(
  oldOptions: ReadonlyArray<{ letter: string; text: string }>,
  newOptions: ReadonlyArray<{ letter: string; text: string }>,
): boolean {
  return oldOptions.length === newOptions.length
    && oldOptions.every(option => newOptions.some(next => next.letter === option.letter))
    && changedOptionLetters(oldOptions, newOptions).length === 0;
}

/**
 * Pair the old card's questions with the new card's and return the values that may move.
 * `occupied` reports a question the new card already holds an answer or draft for; that
 * question is still matched (the card is the restatement) but nothing is written over it.
 */
export function carryRephraseAnswers(
  oldQuestions: readonly RephraseQuestionSnapshot[],
  draft: RephraseDraftSnapshot,
  newSet: OptionQuestionSet,
  occupied?: (newIndex: number) => boolean,
): RephraseCarryResult {
  const result: RephraseCarryResult = {
    matched: false,
    choices: {}, notes: {}, customDrafts: {}, customOpen: {}, multi: {},
    carried: [], changed: [], skipped: [], applied: [],
  };
  const byNumber = new Map<number, number>();
  oldQuestions.forEach((question, index) => {
    if (!byNumber.has(question.number)) byNumber.set(question.number, index);
  });
  newSet.questions.forEach((question, newIndex) => {
    const number = questionNumber(newSet, newIndex);
    const oldIndex = byNumber.get(number);
    if (oldIndex === undefined) return;
    const old = oldQuestions[oldIndex]!;
    const stemMatches = normalizeRephraseText(old.stem) === normalizeRephraseText(question.text);
    const letterChanges = changedOptionLetters(old.options, question.options);
    if (sameOptionTexts(old.options, question.options)) {
      const pair: RephraseCarriedQuestion = { oldIndex, newIndex, number, letters: [], applied: false };
      result.carried.push(pair);
      if (occupied?.(newIndex)) return;
      const choice = draft.choices[oldIndex];
      const confirmed = draft.customConfirmed[oldIndex];
      const pending = draft.customDrafts[oldIndex];
      if (typeof confirmed === "string" && confirmed.trim()) {
        // A written answer is draft text on the new card: visible, still unconfirmed.
        result.customDrafts[newIndex] = confirmed;
        result.customOpen[newIndex] = true;
        pair.applied = true;
      } else if (typeof choice === "string" && choice.trim()) {
        const letters = choiceLetters(choice);
        const offered = new Set(question.options.map(option => option.letter));
        if (letters.length && letters.every(letter => offered.has(letter))) {
          result.choices[newIndex] = choice;
          pair.letters = letters;
          const note = draft.notes[oldIndex];
          if (typeof note === "string" && note.trim()) result.notes[newIndex] = note;
          if (letters.length > 1) result.multi[newIndex] = true;
          pair.applied = true;
        }
      } else if (typeof pending === "string" && pending.trim()) {
        result.customDrafts[newIndex] = pending;
        result.customOpen[newIndex] = true;
        pair.applied = true;
      }
      if (pair.applied) result.applied.push(pair);
      return;
    }
    if (stemMatches) {
      result.changed.push({
        oldIndex, newIndex, number,
        letters: letterChanges.length ? letterChanges : old.options.map(option => option.letter),
      });
      return;
    }
    result.skipped.push(number);
  });
  result.matched = result.carried.length > 0 || result.changed.length > 0;
  return result;
}

function cleanDetail(detail: string): string {
  return detail.replace(/\s+/g, " ").trim();
}

/** The exact ordinary chat message a request sends. */
export function formatRephraseMessage(language: RephraseLanguage, question: number, detail: string): string {
  const number = Number.isFinite(question) ? Math.min(99, Math.max(1, Math.trunc(question))) : 1;
  const text = cleanDetail(detail);
  if (language === "zh-CN") return text ? `请重说第 ${number} 题：${text}` : `请重说第 ${number} 题。`;
  if (language === "ja") return text ? `第 ${number} 問をもう一度説明してください：${text}` : `第 ${number} 問をもう一度説明してください。`;
  return text ? `Please restate Q${number}: ${text}` : `Please restate Q${number}.`;
}

/**
 * The send gate: the composed message must not look like a card answer in either its typed
 * form or its NFKC fold (full-width digits and letters would otherwise reach the ledger).
 * The typed detail is checked as well, so `2B 是什么意思` after a CJK prefix is still refused
 * even though no whitespace token starts with the shape.
 */
export function rephraseLooksLikeAnswer(
  questions: ReadonlyArray<{ identifier: string; letters: readonly string[] }>,
  message: string,
  detail = "",
): boolean {
  if (containsAnswerShape(message, questions)) return true;
  if (containsAnswerShape(message.normalize("NFKC"), questions)) return true;
  const foldedDetail = detail.normalize("NFKC").trim();
  return foldedDetail.length > 0 && containsAnswerShape(foldedDetail, questions);
}
