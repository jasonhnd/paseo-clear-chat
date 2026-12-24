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
 *    does. Answers are carried only when the stem also matches: a negation on one side only,
 *    different digits, a version word on one side only, old versus new on a version word, a
 *    real time word on one side only or a different time word, or a limiter (只 / 别的 / 不只 /
 *    无偿) on one side only never match. 只 / 仅 / 只是 / 仅仅 are one limiter, and 不只 / 不仅
 *    are another: only a class present on one side and absent on the other differs. English
 *    "now" and Chinese 现在 / 現在 are fillers, not real time words, so "Which storage?" still
 *    matches "Which storage now?" and "现在发布吗？" still matches "发布吗？". Otherwise the stems
 *    fold small words that add no meaning (Chinese 哪一个 / 这一个 / 那一个, 其他 / 其它 / 其余 →
 *    别的, 只 / 仅 / 只是, 版本 / バージョン / version → 版, English please and which one,
 *    Japanese polite endings and する, including 来ます → くる), keeping copula and verb stems
 *    apart; the same fold is applied before the similarity score; equal folded forms match, a
 *    single inserted, deleted or replaced Latin letter matches at `REPHRASE_STEM_SIMILARITY_MIN`,
 *    and the base character-bigram similarity at `REPHRASE_STEM_SIMILARITY_MIN` still carries
 *    an ordinary small reword. A question whose option texts are equal but whose stem is not is not
 *    carried: the card says the earlier answers were not carried over and still offers the
 *    earlier wording. A number with neither the stem nor the option texts matching is a
 *    different question: nothing is carried and nothing is shown for it. Carrying by option
 *    text alone is what let an unrelated card with the same letters pick up the previous
 *    answers.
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
 * - きます ↔ きる and 降ります ↔ 降る / 降りる stay paired: the polite form is ambiguous and
 *   dropping the plain-form candidate would miss 見ます ↔ 見る. Which ones? folds to Which.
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

/** How similar two stems must be before a small reword may carry: Dice over character bigrams. */
export const REPHRASE_STEM_SIMILARITY_MIN = 0.8;

/**
 * Character-bigram Dice coefficient of the normalized texts, 0..1. It needs no tokenizer, so
 * it behaves the same for languages written without spaces. Both sides pass through the same
 * synonym fold as the equal-form rule; the higher of the plain and the folded score counts,
 * so folding a synonym class can never make two ordinary rewords score lower.
 */
export function rephraseStemSimilarity(left: string, right: string): number {
  const dice = (a: string, b: string): number => {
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
  };
  const plain = dice(normalizeRephraseText(left), normalizeRephraseText(right));
  const folded = dice(rephraseFoldSynonyms(left), rephraseFoldSynonyms(right));
  return Math.max(plain, folded);
}

/** Politeness and placeholder words that do not change which question is asked. */
const ENGLISH_PLEASE = /\bplease\b/g;
const ENGLISH_WHICH_ONE = /\bwhich ones?\b/g;
const CHINESE_SMALL_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/哪一个/g, "哪个"], [/哪一個/g, "哪个"], [/哪個/g, "哪个"],
  [/这一个/g, "这个"], [/這一個/g, "这个"], [/這個/g, "这个"],
  [/那一个/g, "那个"], [/那一個/g, "那个"], [/那個/g, "那个"],
];
const JAPANESE_POLITE_ENDINGS = ["しますか", "します", "ますか", "ます", "でしょうか", "ですか", "です"];
const JAPANESE_PLAIN_VERB = "する";
const GODAN_PLAIN_ENDINGS: Readonly<Record<string, string>> = {
  い: "う", き: "く", ぎ: "ぐ", し: "す", じ: "ず", ち: "つ", ぢ: "づ",
  に: "ぬ", ひ: "ふ", び: "ぶ", ぴ: "ぷ", み: "む", り: "る",
};
// "no." is the abbreviation for number (port no. 80), not a negation. Other "no" words stay.
const NEGATION_ENGLISH = /\b(?:not|no(?!\.)|never|none|nothing|nobody|nowhere|neither|nor|without|cannot|hardly|seldom|dont|doesnt|didnt|isnt|arent|wasnt|werent|wont|wouldnt|cant|couldnt|shouldnt|mustnt|havent|hasnt|hadnt|aint|shant|neednt|mightnt|oughtnt|darent)\b/;
// 不过滤 / 禁止 / 严禁 / 无意 are negations. 不过 (however), 不时 (occasionally) and 不禁 are not.
// 无 still skips 无论 / 无线 / 无限 / 无数 / 无偿; 无偿 is a limiter, handled separately.
// 别 is the imperative "don't" only (别保存 / 别删 / 别用). Inside 区别 / 差别 / 识别 / 类别 /
// 特别 / 级别 / 告别 / 辨别 / 鉴别 / 甄别 and after 别的 / 别人 it is not a negation.
const NEGATION_CHINESE = /禁止|嚴禁|严禁|没有|沒用|没用|不用|不要|不能|不会|不是|不可|不可以|不配|不需|不必|不许|不让|不给|不选|不做|不发|不保存|不删|不改|並非|并非|無法|无法|无(?!论|线|限|数|偿)|無(?!論|線|限|數|償)|沒|没|未(?!来|來)|(?<![特区类分性个区差识辨鉴级系告派甄])别(?![的人处样墅名针扭致称号字])|(?<![特區類分性個區差識辨鑑級系告派甄])別(?![的人處樣墅名針扭致稱號字])|勿|毋|莫|甭|不(?!错|錯|少|久|断|斷|仅|僅|过(?!滤)|過(?!濾)|管|论|論|同|只|光|止|如|但|料|幸|妨|时|時|禁)/;
// Sentence-final な is the prohibition only after a verb dictionary ending (するな), never かな or a
// na-adjective (必要な). 必ず / ずっと / まず / はず / ずつ / いずれ / わずか are not the negative ず.
const NEGATION_JAPANESE = /(?<!少)なく|ない(?!し)|ません|ないで|なかった|無い|(?<![まは必い])ず(?![つっか])|(?<!死)ぬ|まい(?:$|か|と|ぞ|よ)|(?<=[るうくぐすつぬぶむ])な$/;

/** True when the stem carries a negation word; a stem without one is a different question. */
function hasRephraseNegation(text: string): boolean {
  const lowered = text.normalize("NFKC").toLowerCase();
  if (NEGATION_ENGLISH.test(lowered.replace(/['’]/g, ""))) return true;
  const normalized = normalizeRephraseText(lowered);
  return NEGATION_CHINESE.test(normalized) || NEGATION_JAPANESE.test(normalized);
}

type StemFormKind = "raw" | "copula" | "verb";

interface StemForm {
  kind: StemFormKind;
  text: string;
}

/**
 * The synonym fold shared by the equal-form rule and the similarity rule: Chinese 哪一个 /
 * 这一个 / 那一个 (also traditional) and 其他 / 其它 / 其余 / 另外 → 别的, 只 / 仅 / 僅 / 只是 / 仅仅 /
 * 僅僅 (so 不只 / 不仅 / 不僅 fold together), バージョン / ヴァージョン / 版本 → 版, English
 * please, which one and version(s) → 版. It is idempotent, so folded forms may be folded again.
 */
function rephraseFoldSynonyms(text: string): string {
  const folded = text.normalize("NFKC").toLowerCase()
    .replace(ENGLISH_PLEASE, " ")
    .replace(ENGLISH_WHICH_ONE, "which")
    .replace(/\bversions?\b/g, "版");
  let normalized = normalizeRephraseText(folded);
  for (const [pattern, replacement] of CHINESE_SMALL_WORDS) normalized = normalized.replace(pattern, replacement);
  normalized = normalized
    .replace(/其他|其它|其余|其餘|另外/g, "别的")
    .replace(/僅僅/g, "只").replace(/仅仅/g, "只")
    .replace(/只是/g, "只")
    .replace(/僅/g, "只").replace(/仅/g, "只");
  // ヴァージョン / バージョン / 版本 are the same word as 版. Old versus new is rejected earlier.
  return normalized.replace(/ヴァージョン/g, "版").replace(/バージョン/g, "版").replace(/版本/g, "版");
}

/**
 * The stem with small words that add no meaning folded away: Chinese 哪一个 / 这一个 / 那一个,
 * English please and which one, Japanese polite endings and the plain する. A Japanese ます
 * stem also lists the plain forms it may come from (行き -> 行く, 食べ -> 食べる); single-character
 * stems take only る so 着ます never turns into 着く. A copula (です / ですか / でしょうか) stays
 * a copula and a verb stem stays a verb stem, so 本番ですか and 本番しますか never fold to the
 * same form; a bare form matches either. Other irregular or ambiguous conjugations may still
 * miss, which is preferred over a wrong carry.
 */
function rephraseStemForms(text: string): StemForm[] {
  const normalized = rephraseFoldSynonyms(text);
  const forms: StemForm[] = [{ kind: "raw", text: normalized }];
  const add = (kind: StemFormKind, form: string) => {
    if (!form) return;
    if (!forms.some(entry => entry.kind === kind && entry.text === form)) forms.push({ kind, text: form });
  };
  for (const ending of JAPANESE_POLITE_ENDINGS) {
    if (!normalized.endsWith(ending)) continue;
    const base = normalized.slice(0, -ending.length);
    if (!base) break;
    if (ending === "しますか" || ending === "します") {
      add("verb", base);
      add("verb", `${base}${JAPANESE_PLAIN_VERB}`);
    } else if (ending === "ますか" || ending === "ます") {
      add("verb", base);
      if (base.length >= 2) {
        const plain = GODAN_PLAIN_ENDINGS[base.slice(-1)];
        if (plain) add("verb", `${base.slice(0, -1)}${plain}`);
      }
      add("verb", `${base}る`);
      // 来ます is くる, not the one-character る fallback (that one pairs きます with きる).
      if (base === "来" || base === "來") {
        add("verb", "く");
        add("verb", "くる");
      }
    } else {
      add("copula", base);
    }
    break;
  }
  for (const form of [...forms]) {
    if (form.kind !== "copula" && form.text.endsWith(JAPANESE_PLAIN_VERB) && form.text.length > JAPANESE_PLAIN_VERB.length) {
      add("verb", form.text.slice(0, -JAPANESE_PLAIN_VERB.length));
    }
  }
  return forms;
}

function formsCompatible(left: StemForm, right: StemForm): boolean {
  return left.kind === "raw" || right.kind === "raw" || left.kind === right.kind;
}

/** True when the folded forms differ by one inserted, deleted or replaced Latin letter. */
function oneLatinLetterApart(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false;
  if (left === right) return false;
  if (left.length === right.length) {
    let differing = 0;
    let latin = true;
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] === right[index]) continue;
      differing += 1;
      if (!/[a-z]/.test(left[index]!) || !/[a-z]/.test(right[index]!)) latin = false;
    }
    return differing === 1 && latin;
  }
  const [shorter, longer] = left.length < right.length ? [left, right] : [right, left];
  let index = 0;
  while (index < shorter.length && shorter[index] === longer[index]) index += 1;
  if (!/[a-z]/.test(longer[index]!)) return false;
  return shorter.slice(index) === longer.slice(index + 1);
}

/** The digits a stem mentions, in order and joined: a changed number is a different question. */
function rephraseDigits(text: string): string {
  return (text.normalize("NFKC").toLowerCase().match(/\d+/g) ?? []).join(",");
}

const VERSION_WORD = /ヴァージョン|バージョン|(?<!出)版/;

function rephraseVersionInfo(text: string): { present: boolean; flavor: string } {
  const lowered = text.normalize("NFKC").toLowerCase();
  const normalized = normalizeRephraseText(lowered);
  const present = VERSION_WORD.test(normalized)
    || lowered.split(/[^a-z0-9]+/).some(token => token === "version" || token === "versions");
  if (!present) return { present: false, flavor: "" };
  const flavors = new Set<string>();
  const version = "(?:バージョン|ヴァージョン|版)";
  if (new RegExp(`[旧舊老](?=${version})`).test(normalized)
    || /(?:^|[^a-z])old\s+versions?\b/.test(lowered)
    || /[旧舊老]\s*versions?\b/.test(lowered)) flavors.add("old");
  if (new RegExp(`新(?=${version})`).test(normalized)
    || /(?:^|[^a-z])new\s+versions?\b/.test(lowered)
    || /新\s*versions?\b/.test(lowered)) flavors.add("new");
  return { present: true, flavor: [...flavors].sort().join(",") };
}

function versionDiffers(left: string, right: string): boolean {
  const a = rephraseVersionInfo(left);
  const b = rephraseVersionInfo(right);
  return a.present !== b.present || (a.present && a.flavor !== b.flavor);
}

// Longest phrase first. English "now" and Chinese 现在 / 現在 are fillers, not real time
// words ("Which storage now?", "现在发布吗？"). A real time word on one side still differs.
const TIME_WORDS_CJK: ReadonlyArray<readonly [string, string]> = [
  ["今天晚上", "tonight"], ["明天晚上", "tomorrow"], ["昨天晚上", "yesterday"],
  ["下周五", "next-friday"], ["上周五", "last-friday"], ["下週五", "next-friday"], ["上週五", "last-friday"],
  ["今天", "today"], ["今日", "today"], ["本日", "today"],
  ["明天", "tomorrow"], ["明日", "tomorrow"], ["翌日", "tomorrow"],
  ["昨天", "yesterday"], ["昨日", "yesterday"],
  ["今晚", "tonight"], ["今夜", "tonight"], ["今晩", "tonight"],
  ["明晚", "tomorrow"], ["明朝", "tomorrow"],
  ["上午", "am"], ["下午", "pm"], ["午前", "am"], ["午後", "pm"],
  ["早上", "morning"], ["早晨", "morning"], ["晚上", "evening"],
  ["今週", "this-week"], ["来週", "next-week"], ["来周", "next-week"], ["先週", "last-week"],
  ["上周", "last-week"], ["上週", "last-week"], ["下周", "next-week"], ["下週", "next-week"],
  ["刚才", "just-now"], ["剛才", "just-now"], ["稍后", "later"], ["稍後", "later"],
  ["きょう", "today"], ["あした", "tomorrow"], ["あす", "tomorrow"], ["こんや", "tonight"],
  ["こんしゅう", "this-week"], ["らいしゅう", "next-week"], ["せんしゅう", "last-week"],
];
const TIME_WORDS_CJK_SORTED = [...TIME_WORDS_CJK].sort((a, b) => b[0].length - a[0].length);
const ENGLISH_TIME_PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bnext\s+friday\b/g, "next-friday"],
  [/\blast\s+friday\b/g, "last-friday"],
  [/\bthis\s+friday\b/g, "this-friday"],
  [/\bnext\s+week\b/g, "next-week"],
  [/\blast\s+week\b/g, "last-week"],
  [/\bthis\s+week\b/g, "this-week"],
];
const ENGLISH_TIME_TOKENS: Readonly<Record<string, string>> = {
  today: "today", tonight: "tonight", tomorrow: "tomorrow", yesterday: "yesterday",
  morning: "morning", evening: "evening", night: "night", later: "later",
  daily: "daily", nightly: "nightly", weekly: "weekly", monthly: "monthly", weekend: "weekend",
};

function rephraseTimeGroups(text: string): Set<string> {
  const lowered = text.normalize("NFKC").toLowerCase();
  const groups = new Set<string>();
  let english = lowered;
  for (const [pattern, group] of ENGLISH_TIME_PHRASES) {
    pattern.lastIndex = 0;
    english = english.replace(pattern, () => {
      groups.add(group);
      return " ";
    });
  }
  const normalized = normalizeRephraseText(lowered);
  for (let index = 0; index < normalized.length;) {
    let matched = false;
    for (const [word, group] of TIME_WORDS_CJK_SORTED) {
      if (!normalized.startsWith(word, index)) continue;
      groups.add(group);
      index += word.length;
      matched = true;
      break;
    }
    if (!matched) index += 1;
  }
  for (const token of english.split(/[^a-z0-9]+/)) {
    const group = ENGLISH_TIME_TOKENS[token];
    if (group) groups.add(group);
  }
  return groups;
}

function timeGroupsDiffer(left: string, right: string): boolean {
  const a = rephraseTimeGroups(left);
  const b = rephraseTimeGroups(right);
  if (a.size !== b.size) return true;
  for (const group of a) if (!b.has(group)) return true;
  return false;
}

/** 只/仅/只是/仅仅 are one class; 不只/不仅/不只是 are another. A class on one side only differs. */
const BIEDE_LIMITER = /(?<![特区类分性个区差识辨鉴级系告派甄])别的|(?<![特區類分性個區差識辨鑑級系告派甄])別的/;

function rephraseLimiterKey(text: string): string {
  let normalized = normalizeRephraseText(text);
  normalized = normalized
    .replace(/僅僅/g, "只").replace(/仅仅/g, "只")
    .replace(/只是/g, "只")
    .replace(/僅/g, "只").replace(/仅/g, "只");
  // 其他 / 其它 / 其余 / 另外 are the same limiter as 别的. 特别的 / 类别的 keep the noun 别.
  const otherFolded = normalized.replace(/其他|其它|其余|其餘|另外/g, "别的");
  const keys: string[] = [];
  if (normalized.includes("不只")) keys.push("不只");
  if (normalized.replace(/不只/g, "").includes("只")) keys.push("只");
  if (BIEDE_LIMITER.test(otherFolded)) keys.push("别的");
  if (normalized.includes("无偿") || normalized.includes("無償")) keys.push("无偿");
  return keys.sort().join(",");
}

/**
 * A version word on one side only, old versus new on a version word, a real time word on
 * one side only or a different time on the two sides, or a limiter on one side only, is a
 * different question. English "now" and Chinese 现在 / 現在 are not real time words.
 * バージョン / 版本 fold to 版 only after this check, so old versus new still differs.
 */
function rephraseQualifiersDiffer(left: string, right: string): boolean {
  if (versionDiffers(left, right)) return true;
  if (timeGroupsDiffer(left, right)) return true;
  return rephraseLimiterKey(left) !== rephraseLimiterKey(right);
}

/** Filler words that do not change which question is asked: English "now", Chinese 现在 / 現在. */
const ENGLISH_FILLER_NOW = /\bnow\b/g;
// 现在 / 現在 is a filler only as its own word. Inside 发现 / 表现 / 出现 / 实现 / 体现 / 展现 /
// 显现 / 呈现 / 浮现 / 涌现 / 再现 / 兑现 / 变现 (and the traditional forms) the 现 belongs to
// the compound, so a preceding character from this set keeps the pair.
const CHINESE_FILLER_NOW = /(?<![发發表出实實体體展显顯呈浮涌湧再兑兌变變])现在|(?<![发發表出实實体體展显顯呈浮涌湧再兑兌变變])現在/g;

/**
 * The equal-form key: the synonym fold with the standalone filler words English "now" and
 * Chinese 现在 / 現在 removed. Those two are fillers for the qualifier guard as well, so a
 * filler never turns the same question into a different one.
 */
function rephraseEqualFormKey(text: string): string {
  const lowered = text.normalize("NFKC").toLowerCase().replace(ENGLISH_FILLER_NOW, " ");
  return rephraseFoldSynonyms(lowered).replace(CHINESE_FILLER_NOW, "");
}

/**
 * Same question up to small words and synonyms: the rephrase guard rules (negation, digits,
 * version/time/limiter) plus equal forms after the small-word fold. No one-letter and no
 * similarity carry, so `Deploy where?` and `Deploy when?` stay two questions.
 */
export function rephraseQuestionsEqual(left: string, right: string): boolean {
  if (hasRephraseNegation(left) !== hasRephraseNegation(right)) return false;
  if (rephraseDigits(left) !== rephraseDigits(right)) return false;
  if (rephraseQualifiersDiffer(left, right)) return false;
  if (rephraseEqualFormKey(left) === rephraseEqualFormKey(right)) return true;
  const leftForms = rephraseStemForms(left);
  const rightForms = rephraseStemForms(right);
  return leftForms.some(a => rightForms.some(b => formsCompatible(a, b) && a.text === b.text));
}

/**
 * The Japanese polite ending folded onto a plain stem while punctuation and spacing stay:
 * 行きますか → 行く, 食べます → 食べる, 保存しますか / 保存する → 保存, 本番ですか → 本番.
 * Copula and verb endings collapse to the same key here; `rephraseQuestionsEqual` keeps a
 * copula and a verb apart (本番ですか / 本番しますか), so callers that compare pairs still
 * ask it rather than relying on this key alone.
 */
function foldJapanesePoliteStem(text: string): string {
  const trailing = /[^\p{L}\p{N}]*$/u.exec(text)?.[0] ?? "";
  const core = text.slice(0, text.length - trailing.length);
  if (!core) return text;
  for (const ending of ["しますか", "します", "ますか", "ます"]) {
    if (!core.endsWith(ending)) continue;
    const base = core.slice(0, -ending.length);
    if (!base) return text;
    if (ending === "しますか" || ending === "します") return `${base}${trailing}`;
    const last = base.slice(-1);
    const plain = GODAN_PLAIN_ENDINGS[last];
    return `${plain ? `${base.slice(0, -1)}${plain}` : `${base}る`}${trailing}`;
  }
  for (const ending of ["でしょうか", "ですか", "です"]) {
    if (!core.endsWith(ending)) continue;
    const base = core.slice(0, -ending.length);
    if (!base) return text;
    return `${base}${trailing}`;
  }
  if (core.endsWith(JAPANESE_PLAIN_VERB) && core.length > JAPANESE_PLAIN_VERB.length) {
    return `${core.slice(0, -JAPANESE_PLAIN_VERB.length)}${trailing}`;
  }
  return text;
}

/**
 * The small words, synonyms and fillers that never change which question is asked, folded
 * while punctuation and spacing stay as written. This is the vocabulary fold of
 * `rephraseQuestionsEqual` without its punctuation/whitespace removal, so an option that
 * differs by one visible character (`Alpha!` / `Alpha`, extra spaces inside code) still
 * reads as different content. Used for the canonical question key.
 */
export function rephraseVocabularyFold(text: string): string {
  return foldJapanesePoliteStem(foldVocabulary(text));
}

/**
 * The vocabulary fold for options: it never folds a Japanese copula (`ですか`) onto the
 * same stem as a polite verb (`しますか`), which can change what an option asks
 * (`本番ですか` is not `本番しますか`). Polite verb endings still fold, so a plain verb
 * and its polite form stay one option.
 */
export function rephraseOptionVocabularyFold(text: string): string {
  return foldJapanesePoliteVerbStem(foldVocabulary(text));
}

function foldJapanesePoliteVerbStem(text: string): string {
  const trailing = /[^\p{L}\p{N}]*$/u.exec(text)?.[0] ?? "";
  const core = text.slice(0, text.length - trailing.length);
  if (!core) return text;
  for (const ending of ["しますか", "します", "ますか", "ます"]) {
    if (!core.endsWith(ending)) continue;
    const base = core.slice(0, -ending.length);
    if (!base) return text;
    if (ending === "しますか" || ending === "します") return `${base}${trailing}`;
    const last = base.slice(-1);
    const plain = GODAN_PLAIN_ENDINGS[last];
    return `${plain ? `${base.slice(0, -1)}${plain}` : `${base}る`}${trailing}`;
  }
  return text;
}

function foldVocabulary(text: string): string {
  let folded = text.normalize("NFKC").toLowerCase()
    .replace(/(?:[ \t]*,)?[ \t]*\bplease\b/g, "")
    .replace(ENGLISH_WHICH_ONE, "which")
    .replace(/\bversions?\b/g, "版");
  for (const [pattern, replacement] of CHINESE_SMALL_WORDS) folded = folded.replace(pattern, replacement);
  folded = folded
    .replace(/其他|其它|其余|其餘|另外/g, "别的")
    .replace(/僅僅/g, "只").replace(/仅仅/g, "只")
    .replace(/只是/g, "只")
    .replace(/僅/g, "只").replace(/仅/g, "只")
    .replace(/ヴァージョン/g, "版").replace(/バージョン/g, "版").replace(/版本/g, "版");
  folded = folded
    .replace(/\s*\bnow\b\s*/g, " ")
    .replace(CHINESE_FILLER_NOW, "")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return folded;
}

/**
 * A canonical key for the equal-form part of the stem rule: the guard fingerprint (negation,
 * digits, version word and flavour, real time words, limiter) plus the folded small-word
 * form, with a deterministic Japanese polite fold. Equal keys are almost always the same
 * question; the copula/verb ambiguity above is why the queue still compares candidate pairs
 * with `rephraseQuestionsEqual` before joining two rows.
 */
export function rephraseQuestionKey(text: string): string {
  return JSON.stringify([
    [
      hasRephraseNegation(text),
      rephraseDigits(text),
      rephraseVersionInfo(text),
      [...rephraseTimeGroups(text)].sort(),
      rephraseLimiterKey(text),
    ],
    foldJapanesePoliteStem(rephraseEqualFormKey(text)),
  ]);
}

/**
 * The stem rule. A negation on one side only, different digits, or a changed version/time
 * qualifier is a different question. Otherwise the stems match when a folded form is equal
 * (copula and verb stems stay apart; a bare form matches either), when they differ by one
 * inserted, deleted or replaced Latin letter at the threshold, or when the base bigram
 * similarity reaches the threshold, which keeps ordinary small rewords paired.
 */
export function rephraseStemsMatch(left: string, right: string): boolean {
  if (hasRephraseNegation(left) !== hasRephraseNegation(right)) return false;
  if (rephraseDigits(left) !== rephraseDigits(right)) return false;
  if (rephraseQualifiersDiffer(left, right)) return false;
  if (rephraseQuestionsEqual(left, right)) return true;
  const leftForms = rephraseStemForms(left);
  const rightForms = rephraseStemForms(right);
  for (const a of leftForms) {
    for (const b of rightForms) {
      if (!formsCompatible(a, b)) continue;
      if (oneLatinLetterApart(a.text, b.text)
        && rephraseStemSimilarity(a.text, b.text) >= REPHRASE_STEM_SIMILARITY_MIN) return true;
    }
  }
  return rephraseStemSimilarity(left, right) >= REPHRASE_STEM_SIMILARITY_MIN;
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
