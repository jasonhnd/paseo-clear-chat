const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const h = createToolHarness();
const { parseOptionQuestions: parse } = h.load("client/option-questions.ts");
test.after(() => h.dispose());

function single(line) {
  return parse(`1) Pick one?\nA One\nB Two\n\n${line}\nReply: A`);
}
const recommendedLetters = set => set.questions[0].options.filter(option => option.recommended).map(option => option.letter);
const marks = set => set.questions.map(question => question.options.map(option => option.recommended));

test("the explicit recommendation markers name the option", () => {
  const forms = [
    ["zh 推荐", "推荐：B"],
    ["zh 推荐 space", "推荐 B"],
    ["zh 推荐 no separator", "推荐B"],
    ["zh 推荐选", "推荐选 B"],
    ["zh 推荐选 no separator", "推荐选B"],
    ["zh 推荐 selection no separator", "推荐选B。"],
    ["zh parenthesised prefix", "（团队）推荐：B"],
    ["zh bare prefix", "团队推荐：B"],
    ["zh short Latin prefix", "AI 推荐：B"],
    ["zh 建议", "建议：B"],
    ["zh 建议 space", "建议 B"],
    ["zh 我推荐", "我推荐 B"],
    ["zh 我推荐 colon", "我推荐：B"],
    ["zh 我建议", "我建议 B"],
    ["en Recommended", "Recommended: B"],
    ["en Recommended space", "Recommended B"],
    ["en Recommendation", "Recommendation: B"],
    ["en Recommend no colon", "Recommend B"],
    ["en Recommend no colon period", "Recommend B."],
    ["en I recommend", "I recommend B"],
    ["ja おすすめ", "おすすめ：B"],
    ["ja おすすめ space", "おすすめ B"],
    ["ja オススメ", "オススメ：B"],
    ["ja 推奨", "推奨：B"],
    ["ja 推奨 space", "推奨 B"],
  ];
  for (const [label, line] of forms) {
    const set = single(line);
    assert.ok(set, `${label}: the card is parsed`);
    assert.deepEqual(recommendedLetters(set), ["B"], `${label}: only B is recommended`);
    assert.equal(set.recommendedFound, true, label);
  }
});

test("a marker may end in punctuation or one parenthetical note", () => {
  for (const [label, line] of [
    ["zh period", "推荐：B。"],
    ["zh bare period", "推荐B。"],
    ["zh note", "推荐：B（更稳）"],
    ["en period", "Recommended: B."],
    ["en bare period", "Recommend B."],
    ["en note", "Recommended: B (because it ships today)"],
    ["ja note", "推奨：B（速い）"],
  ]) {
    const set = single(line);
    assert.ok(set, label);
    assert.deepEqual(recommendedLetters(set), ["B"], label);
  }
  const first = single("推荐A。");
  assert.ok(first);
  assert.deepEqual(recommendedLetters(first), ["A"], "a separator-free marker can name the first option");
});

test("an option's own marker works in all three languages", () => {
  for (const [label, option] of [
    ["zh", "B Two（推荐）"],
    ["en", "B Two (Recommended)"],
    ["ja", "B Two（推奨）"],
  ]) {
    const set = parse(`1) Pick one?\nA One\n${option}\n\nReply: A`);
    assert.ok(set, label);
    assert.deepEqual(set.questions[0].options.map(item => [item.letter, item.recommended]), [["A", false], ["B", true]], label);
  }
});

test("a numbered marker matches its own question and never reorders options", () => {
  const set = parse(`1) Storage?\nA Server\nB File\n\n2) Ship now?\nA Yes\nB No\n\n推荐：1B\n建议：2A\nReply: A`);
  assert.ok(set);
  assert.deepEqual(set.questions.map(question => question.options.map(option => option.letter)), [["A", "B"], ["A", "B"]], "option order never changes");
  assert.deepEqual(marks(set), [[false, true], [true, false]]);
  assert.equal(set.questions.length, 2, "a marker line is not read as a third question");
});

test("English and Japanese numbered markers use the same mapping", () => {
  const set = parse(`1) Storage?\nA Server\nB File\n\n2) Ship now?\nA Yes\nB No\n\nRecommended: 2B\n推奨：1A\nReply: A`);
  assert.ok(set);
  assert.deepEqual(marks(set), [[true, false], [false, true]]);
});

test("a number or letter that does not match marks nothing", () => {
  for (const [label, line] of [
    ["no such question", "推荐：3A"],
    ["letter not in that question", "推荐：1D"],
    ["zero question", "推荐：0A"],
    ["letter slash letter", "推荐：A/B"],
    ["letter prose", "推荐：A方案"],
    ["letter or letter", "推荐：A or B"],
  ]) {
    const set = parse(`1) Storage?\nA Server\nB File\n\n2) Ship now?\nA Yes\nB No\n\n${line}\nReply: A`);
    assert.ok(set, label);
    assert.deepEqual(marks(set), [[false, false], [false, false]], label);
    assert.equal(set.recommendedFound, false, label);
  }
});

test("a marker in the question line or in a sentence is not a recommendation", () => {
  const questionLine = parse("1) Storage? （团队）推荐：A\nA Server\nB File\n\nReply: A");
  assert.ok(questionLine);
  assert.deepEqual(recommendedLetters(questionLine), [], "only a line-start marker counts");

  for (const body of [
    "我不太建议A，更建议B。",
    "我不太建议A方案。",
    "不太建议A，建议B。",
    "你建议A还是B？",
    "建议A/B 测试。",
    "推荐系统很好用。",
    "推荐A方案。",
    "建议B先做，A后做。",
    "A和B都行，我更建议B。",
    "First try A, then B. I recommend B.",
    "I don't recommend A.",
    "I recommend A/B testing.",
    "I recommend 2A.",
    "我推荐：2A",
    "Recommendation: A/B test first.",
    "1）不推荐：A",
    "1）不建议：A",
  ]) {
    const set = parse(`1) Pick one?\nA One\nB Two\n\n${body}\nReply: A`);
    assert.ok(set, body);
    assert.equal(set.recommendedFound, false, `${body}: no recommendation`);
    assert.deepEqual(set.questions[0].options.map(option => option.recommended), [false, false], body);
  }
});

test("recommendation vocabulary inside the question text is not a marker", () => {
  for (const question of [
    "1) 你建议A还是B？",
    "1) 你推荐A还是B？",
    "1) Which do you recommend A or B?",
    "1) Which is recommended: A or B?",
    "1) おすすめはAですかBですか？",
  ]) {
    const set = parse(`${question}\nA One\nB Two`);
    assert.equal(set, null, `${question}: without a hint or marker this is not a card`);
  }
});

test("an option's prose containing 建议 is not a recommendation", () => {
  const set = parse("1) Pick one?\nA One\nB Two 我们建议这样做\n\nReply: A");
  assert.ok(set);
  assert.equal(set.recommendedFound, false);
  assert.deepEqual(set.questions[0].options.map(option => option.recommended), [false, false]);
});

test("a long reply with prose stays linear", () => {
  const started = Date.now();
  const prose = "Recommendation systems are common in ordinary prose.\n".repeat(20000);
  const set = parse(`1) Pick one?\nA One\nB Two\n${prose}\n推荐：B`);
  assert.ok(set);
  assert.deepEqual(set.questions[0].options.map(option => option.recommended), [false, true]);
  assert.ok(Date.now() - started < 2000, `parse took ${Date.now() - started} ms`);
});
