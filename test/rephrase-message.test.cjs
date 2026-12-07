const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const root = resolve(__dirname, "..");
const modules = createTsModules();
const rephrase = modules.load(join(root, "shared/rephrase.ts"));
const answerText = modules.load(join(root, "shared/answer-text.ts"));

// The card's own questions, as `containsAnswerShape` sees them.
const refs = [
  { identifier: "1", letters: ["A", "B", "C"] },
  { identifier: "2", letters: ["A", "B", "C"] },
  { identifier: "10", letters: ["A", "B", "C", "D"] },
];

// One row per accepted message: language, question number, typed detail, exact message.
// Every accepted message must also fail the card's answer-shape test.
const positive = [
  ["en", 2, "what is the difference between B and C?", "Please restate Q2: what is the difference between B and C?"],
  ["en", 2, "", "Please restate Q2."],
  ["en", 1, "  explain\nmore  ", "Please restate Q1: explain more"],
  ["en", 10, "why are B and C different", "Please restate Q10: why are B and C different"],
  ["en", 99, "summarize it", "Please restate Q99: summarize it"],
  ["en", 3, "C and D feel the same", "Please restate Q3: C and D feel the same"],
  ["en", 4, "B?", "Please restate Q4: B?"],
  ["en", 8, "why not A", "Please restate Q8: why not A"],
  ["zh-CN", 2, "B 和 C 有什么区别", "请重说第 2 题：B 和 C 有什么区别"],
  ["zh-CN", 2, "", "请重说第 2 题。"],
  ["zh-CN", 7, "  再具体一点  ", "请重说第 7 题：再具体一点"],
  ["zh-CN", 12, "这两项\n差在哪", "请重说第 12 题：这两项 差在哪"],
  ["zh-CN", 1, "B 和 C 的区别", "请重说第 1 题：B 和 C 的区别"],
  ["zh-CN", 99, "换个说法", "请重说第 99 题：换个说法"],
  ["ja", 2, "B と C の違いは？", "第 2 問をもう一度説明してください：B と C の違いは？"],
  ["ja", 2, "", "第 2 問をもう一度説明してください。"],
  ["ja", 5, "  例をください ", "第 5 問をもう一度説明してください：例をください"],
  ["ja", 11, "A と B\nどちらが速い", "第 11 問をもう一度説明してください：A と B どちらが速い"],
  ["ja", 10, "C と D の違い", "第 10 問をもう一度説明してください：C と D の違い"],
  ["ja", 99, "短く", "第 99 問をもう一度説明してください：短く"],
];

for (const [language, question, detail, expected] of positive) {
  test(`${language}: Q${question} detail ${JSON.stringify(detail)} becomes the accepted message`, () => {
    const message = rephrase.formatRephraseMessage(language, question, detail);
    assert.equal(message, expected);
    assert.equal(answerText.containsAnswerShape(message, refs), false, message);
  });
}

// Details that would make the composed message look like a card answer. The send path must
// refuse these before the host sees anything.
const negative = [
  ["en", 2, "2B"],
  ["en", 2, "1A 2B"],
  ["en", 1, "3C"],
  ["en", 5, "10D"],
  ["en", 2, "please compare 1A and 2B"],
  ["en", 2, "B 2C D"],
  ["en", 2, "2b"],
  ["en", 2, "２Ｂ"],
  ["en", 2, "１Ａ ２Ｂ"],
  ["zh-CN", 2, "2B 是什么意思"],
  ["zh-CN", 2, "1A 和 2B 的区别"],
  ["zh-CN", 1, "3C 呢"],
  ["zh-CN", 2, "２Ｂ"],
  ["ja", 2, "2B の意味"],
  ["ja", 2, "1A と 2B"],
  ["ja", 10, "10A"],
  ["ja", 2, "１Ａ"],
];

for (const [language, question, detail] of negative) {
  test(`${language}: Q${question} detail ${JSON.stringify(detail)} looks like an answer and is refused`, () => {
    const message = rephrase.formatRephraseMessage(language, question, detail);
    assert.equal(rephrase.rephraseLooksLikeAnswer(refs, message, detail), true, message);
  });
}

test("an empty or punctuation-only question number still names a positive number", () => {
  assert.equal(rephrase.formatRephraseMessage("en", 0, ""), "Please restate Q1.");
  assert.equal(rephrase.formatRephraseMessage("en", -3, "why"), "Please restate Q1: why");
});
