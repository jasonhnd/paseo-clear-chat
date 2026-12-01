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

test("Chinese, English and Japanese recommendation markers name the option", () => {
  const forms = [
    ["zh 推荐", "推荐：B"],
    ["zh 队长推荐", "队长推荐：B"],
    ["zh 建议", "建议：B"],
    ["zh 我推荐", "我推荐 B"],
    ["en Recommended", "Recommended: B"],
    ["en Recommendation", "Recommendation: B"],
    ["en I recommend", "I recommend B"],
    ["ja おすすめ", "おすすめ：B"],
    ["ja 推奨", "推奨：B"],
  ];
  for (const [label, line] of forms) {
    const set = single(line);
    assert.ok(set, `${label}: the card is parsed`);
    assert.deepEqual(recommendedLetters(set), ["B"], `${label}: only B is recommended`);
    assert.equal(set.recommendedFound, true, label);
  }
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

test("numbered recommendations outside the questions match their own question", () => {
  const set = parse(`1) Storage?\nA Server\nB File\n\n2) Ship now?\nA Yes\nB No\n\n1）队长推荐：A\n2）建议：B\nReply: A`);
  assert.ok(set);
  assert.deepEqual(set.questions.map(question => question.options.map(option => option.letter)), [["A", "B"], ["A", "B"]], "option order never changes");
  assert.deepEqual(set.questions.map(question => question.options.map(option => option.recommended)), [[true, false], [false, true]]);
  assert.equal(set.questions.length, 2, "a numbered marker line is not read as a third question");
});

test("a numbered recommendation may name the number on either side of the marker", () => {
  const set = parse(`1) Storage?\nA Server\nB File\n\n2) Ship now?\nA Yes\nB No\n\nRecommendation: 2A\nReply: A`);
  assert.ok(set);
  assert.deepEqual(set.questions.map(question => question.options.map(option => option.recommended)), [[false, false], [true, false]]);
});

test("a numbered recommendation on a question line applies only to that question", () => {
  const set = parse(`1) Storage? 队长推荐：A\nA Server\nB File\n\n2) Ship now?\nA Yes\nB No\n\nReply: A`);
  assert.ok(set);
  assert.deepEqual(set.questions[0].options.map(option => option.recommended), [true, false]);
  assert.deepEqual(set.questions[1].options.map(option => option.recommended), [false, false], "question 2 keeps its own options unmarked");
});

test("a number or letter that does not match marks nothing", () => {
  for (const [label, line] of [
    ["no such question", "3）推荐：A"],
    ["letter not in that question", "1）推荐：D"],
    ["zero question", "0）推荐：A"],
  ]) {
    const set = parse(`1) Storage?\nA Server\nB File\n\n2) Ship now?\nA Yes\nB No\n\n${line}\nReply: A`);
    assert.ok(set, label);
    assert.deepEqual(set.questions.map(question => question.options.map(option => option.recommended)), [[false, false], [false, false]], label);
    assert.equal(set.recommendedFound, false, label);
  }
});

test("negated markers still name no recommendation", () => {
  for (const line of ["不建议：A", "不建议选 A", "not recommended: A", "推奨しない：A"]) {
    const set = parse(`1) Pick one?\nA One\nB Two\n\n${line}\nReply: A`);
    if (set) {
      assert.equal(set.recommendedFound, false, line);
      assert.deepEqual(set.questions[0].options.map(option => option.recommended), [false, false], line);
    }
  }
});
