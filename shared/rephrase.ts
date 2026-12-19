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
 *    1-based position). Text is compared after NFKC, lower-casing, and removing Unicode
 *    punctuation and whitespace; option order does not matter, but the letter-to-text map
 *    does. Answers are carried only when the stem also matches: the two stems fold small
 *    words that add no meaning (Chinese 哪一个 / 这一个 / 那一个, English please and which one,
 *    Japanese polite endings and する) and match when the folded forms are equal, or differ by
 *    one inserted or deleted Latin letter while the base character-bigram similarity still
 *    reaches `REPHRASE_STEM_SIMILARITY_MIN`. A negation on one side only never matches, and a
 *    changed qualifier is not guessed at. A question whose option texts are equal but whose
 *    stem is not is not carried: the card says the earlier answers were not carried over and
 *    still offers the earlier wording. A number with neither the stem nor the option texts
 *    matching is a different question: nothing is carried and nothing is shown for it.
 *    Carrying by option text alone is what let an unrelated card with the same letters pick
 *    up the previous answers.
 * 6. What is carried. When the stem and the option texts both match the question is carried:
 *    the chosen letters and their note move to the same question on the new card. A comma run
 *    also turns Multiple on, exactly as if it had been typed. An unconfirmed "Other" text
 *    moves into the open Other field, still unconfirmed. A confirmed written answer is carried
 *    as that same open, unconfirmed text; its synthetic letter is not carried, because it
 *    names no option.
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
  /** At least one question paired as carried, changed or not carried over. */
  matched: boolean;
  choices: Record<number, string>;
  notes: Record<number, string>;
  customDrafts: Record<number, string>;
  customOpen: Record<number, boolean>;
  multi: Record<number, boolean>;
  carried: RephraseCarriedQuestion[];
  changed: RephraseChangedQuestion[];
  /** Numbers whose option texts are equal but whose stem is not: no answer moves. */
  uncarried: number[];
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
  /** Questions the old card had answered but whose stem no longer matched. */
  uncarried: number[];
}

/** The comparable form of a stem or option text. */
export function normalizeRephraseText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\p{P}\s]+/gu, "");
}

/** How similar two stems must be before one inserted or deleted Latin letter may carry. */
export const REPHRASE_STEM_SIMILARITY_MIN = 0.8;

/**
 * Character-bigram Dice coefficient of the normalized texts, 0..1. It needs no tokenizer, so
 * it behaves the same for languages written without spaces.
 */
export function rephraseStemSimilarity(left: string, right: string): number {
  const a = normalizeRephraseText(left);
  const b = normalizeRephraseText(right);
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigrams = (text: string) => {
    const counts = new Map<string, number>();
    for (let index = 0; index + 1 < text.length; index += 1) {
      const gram = text.slice(index, index + 2);
      counts.set(gram, (counts.get(gram) ?? 0) + 1);
    }
    return counts;
  };
  const leftGrams = bigrams(a);
  const rightGrams = bigrams(b);
  let overlap = 0;
  let total = 0;
  for (const [gram, count] of leftGrams) {
    overlap += Math.min(count, rightGrams.get(gram) ?? 0);
    total += count;
  }
  for (const count of rightGrams.values()) total += count;
  return total === 0 ? 0 : (2 * overlap) / total;
}

/** Politeness and placeholder words that do not change which question is asked. */
const ENGLISH_PLEASE = /\bplease\b/g;
const ENGLISH_WHICH_ONE = /\bwhich ones?\b/g;
const CHINESE_SMALL_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/哪一个/g, "哪个"],
  [/这一个/g, "这个"],
  [/那一个/g, "那个"],
];
const JAPANESE_POLITE_ENDINGS = ["しますか", "します", "ますか", "ます", "でしょうか", "ですか", "です"];
const JAPANESE_PLAIN_VERB = "する";
const GODAN_PLAIN_ENDINGS: Readonly<Record<string, string>> = {
  い: "う", き: "く", ぎ: "ぐ", し: "す", じ: "ず", ち: "つ", ぢ: "づ",
  に: "ぬ", ひ: "ふ", び: "ぶ", ぴ: "ぷ", み: "む", り: "る",
};
const NEGATION_ENGLISH = /\b(?:not|no|never|none|nothing|nobody|neither|nor|without|cannot|dont|doesnt|didnt|isnt|arent|wasnt|werent|wont|wouldnt|cant|couldnt|shouldnt|mustnt|havent|hasnt|hadnt|aint)\b/;
const NEGATION_CJK = /[不没别勿非无未莫甭]|ない|ません|なく|ないで|なかった/;

/** True when the stem carries a negation word; a stem without one is a different question. */
function hasRephraseNegation(text: string): boolean {
  const lowered = text.normalize("NFKC").toLowerCase();
  if (NEGATION_ENGLISH.test(lowered.replace(/['’]/g, ""))) return true;
  return NEGATION_CJK.test(normalizeRephraseText(lowered));
}

/**
 * The stem with small words that add no meaning folded away: Chinese 哪一个 / 这一个 / 那一个,
 * English please and which one, Japanese polite endings and the plain する. A Japanese ます
 * stem also lists the plain forms it may come from (行き -> 行く, 食べ -> 食べる); single-character
 * stems take only る so 着ます never turns into 着く. Other irregular or ambiguous conjugations
 * may still miss, which is preferred over a wrong carry.
 */
function rephraseStemForms(text: string): string[] {
  const folded = text.normalize("NFKC").toLowerCase()
    .replace(ENGLISH_PLEASE, " ")
    .replace(ENGLISH_WHICH_ONE, "which");
  let normalized = normalizeRephraseText(folded);
  for (const [pattern, replacement] of CHINESE_SMALL_WORDS) normalized = normalized.replace(pattern, replacement);
  const forms = new Set<string>([normalized]);
  for (const ending of JAPANESE_POLITE_ENDINGS) {
    if (!normalized.endsWith(ending)) continue;
    const base = normalized.slice(0, -ending.length);
    if (!base) break;
    forms.add(base);
    if (ending === "しますか" || ending === "します") forms.add(`${base}${JAPANESE_PLAIN_VERB}`);
    if (ending === "ますか" || ending === "ます") {
      if (base.length >= 2) {
        const plain = GODAN_PLAIN_ENDINGS[base.slice(-1)];
        if (plain) forms.add(`${base.slice(0, -1)}${plain}`);
      }
      forms.add(`${base}る`);
    }
    break;
  }
  for (const form of [...forms]) {
    if (form.endsWith(JAPANESE_PLAIN_VERB) && form.length > JAPANESE_PLAIN_VERB.length) {
      forms.add(form.slice(0, -JAPANESE_PLAIN_VERB.length));
    }
  }
  return [...forms];
}

/** True when the folded forms differ by one inserted or deleted Latin letter. */
function oneLatinLetterApart(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) !== 1) return false;
  const [shorter, longer] = left.length < right.length ? [left, right] : [right, left];
  let index = 0;
  while (index < shorter.length && shorter[index] === longer[index]) index += 1;
  if (!/[a-z]/.test(longer[index]!)) return false;
  return shorter.slice(index) === longer.slice(index + 1);
}

/**
 * The stem rule. A negation on one side only is a different question. Otherwise the stems
 * match when their folded forms are equal, or differ by one inserted or deleted Latin letter
 * with the base bigram similarity still at the threshold (Which storage? / Which storages?).
 * Changed qualifiers and added negations are not guessed at.
 */
export function rephraseStemsMatch(left: string, right: string): boolean {
  if (hasRephraseNegation(left) !== hasRephraseNegation(right)) return false;
  const leftForms = rephraseStemForms(left);
  const rightForms = rephraseStemForms(right);
  for (const a of leftForms) {
    for (const b of rightForms) {
      if (a === b) return true;
      if (oneLatinLetterApart(a, b) && rephraseStemSimilarity(a, b) >= REPHRASE_STEM_SIMILARITY_MIN) return true;
    }
  }
  return false;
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
    carried: [], changed: [], uncarried: [], skipped: [], applied: [],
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
    const stemMatches = rephraseStemsMatch(old.stem, question.text);
    const letterChanges = changedOptionLetters(old.options, question.options);
    const optionsMatch = sameOptionTexts(old.options, question.options);
    if (stemMatches && optionsMatch) {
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
    if (optionsMatch) {
      // The letters would mean the same thing, but the question itself changed. Carrying
      // them here is exactly the wrong-carry the rule forbids; tell the reader only when
      // there was something of theirs to lose.
      const hadAnswer = [draft.choices[oldIndex], draft.notes[oldIndex], draft.customDrafts[oldIndex], draft.customConfirmed[oldIndex]]
        .some(value => typeof value === "string" && value.trim().length > 0);
      if (hadAnswer) {
        result.uncarried.push(number);
        return;
      }
    }
    result.skipped.push(number);
  });
  result.matched = result.carried.length > 0 || result.changed.length > 0 || result.uncarried.length > 0;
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
