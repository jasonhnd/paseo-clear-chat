const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const modules = createTsModules();
const questions = modules.load(join(repositoryRoot, "shared/option-questions.ts"));
const legacySnapshot = require("./legacy-question-parse-snapshot.json");

// The old question texts are frozen from the base commit (6dd8a26) before the cap existed.
// None of them contains a cap phrase, so the new parser must return the same object,
// byte for byte: same titles, option texts, recommendations and Multiple defaults.
const legacyReplies = {
  selectAll: `1) Which checks should run before the release? Select all that apply.
A Build
B Lint
C Tests

2) Ship now?
A Yes
B No

Reply with a letter for each.`,
  chooseAll: `1) Choose all of the files to keep.
A One
B Two
C Three

Reply: A`,
  multiWording: `1) Which targets? Select multiple options.
A iOS
B Android
C Web

Reply: A`,
  zhMulti: `1) 今晚做哪些检查？可多选。
A 构建
B 静态检查
C 测试

请回复字母。`,
  jaMulti: `1) どの検査を実行しますか？複数選択してください。
A ビルド
B 静的解析
C テスト

Reply with a letter.`,
  allThatApplyTail: `1) Files?
A One
B Two
C Three

Select all that apply.
Reply with a letter.`,
  plainSingle: `1) Which storage?
A Server
B File
C Memory

Reply with a letter.`,
  plainThree: `1) Which storage?
A Server
B File

2) Which region?
A Tokyo
B Osaka

Reply with a letter for each.`,
  noLimitWithNumbers: `1) Which two files should we refactor?
A alpha.ts
B beta.ts
C gamma.ts
D delta.ts

Reply: A`,
  recommendation: `1) Which plan?
A Free
B Pro
C Team

Recommended: B
Reply: A`,
};

test("the frozen base-commit parse is unchanged for questions without a cap phrase", () => {
  assert.equal(Object.keys(legacySnapshot).length, Object.keys(legacyReplies).length);
  for (const [name, text] of Object.entries(legacyReplies)) {
    assert.deepEqual(questions.parseOptionQuestions(text), legacySnapshot[name], name);
  }
});

// Positive table: every form the rule accepts. `cap` is the expected `maxChoices`.
const positive = [
  ["Pick up to 2 files to refactor.", 2],
  ["Pick up to two files to refactor (choose at most 2).", 2],
  ["Choose at most 3 items.", 3],
  ["Choose up to 3 items.", 3],
  ["Select no more than 4 files.", 4],
  ["Do not select more than 5 options.", 5],
  ["At most six answers are allowed.", 6],
  ["Maximum of 7 files.", 7],
  ["max 8 files", 8],
  ["PICK UP TO 2 FILES", 2],
  ["Pick up to ２ files.", 2],
  ["Pick up to 1 file.", 1],
  ["最多选 2 个文件。", 2],
  ["最多 2 项", 2],
  ["最多可选 3 个", 3],
  ["最多可以选四个", 4],
  ["至多选 5 项", 5],
  ["不超过 6 个", 6],
  ["最多选两个", 2],
  ["最多选 １ 个", 1],
  ["最大2つ", 2],
  ["最大で 4 個", 4],
  ["3つまで", 3],
  ["5件まで", 5],
  ["最大 8 項目", 8],
  ["最大1つ", 1],
  ["Please pick up to eight files.", 8],
  ["select at most two of the following", 2],
  ["You may choose up to 6 items.", 6],
  ["最多可选两项。", 2],
  ["最大 6 つまで", 6],
  ["at most 2.5 files", 2],
];

for (const [wording, cap] of positive) {
  test(`cap ${cap}: ${wording}`, () => {
    assert.equal(questions.choiceLimit(wording), cap);
    const set = questions.parseOptionQuestions(`1) ${wording}\nA One\nB Two\nC Three\nD Four\nE Five\nF Six\nG Seven\nH Eight\n\nReply with a letter.`);
    assert.equal(set.questions[0].maxChoices, cap);
    assert.equal(set.questions[0].multi, cap > 1, "a cap above one implies Multiple; a cap of one keeps it single");
  });
}

// Negative table: wording that must not set a cap. A minimum or an exact count is not a cap,
// and a number without a cap phrase says nothing about how many may be picked.
const negative = [
  "Which files?",
  "Which two files should we refactor?",
  "Select all that apply.",
  "Choose all of the files to keep.",
  "複数選択してください",
  "可多选",
  "At least 2 files.",
  "Choose at least two.",
  "No fewer than 3 files.",
  "Exactly 2 files.",
  "Select exactly two.",
  "Pick 2 files.",
  "Pick 2 of 4.",
  "2 files, please.",
  "Up to date?",
  "This may take up to an hour.",
  "up to ten files",
  "at most 9 files",
  "at most 0 files",
  "maximum of 10",
  "max 10 files",
  "至少选 2 个",
  "最少 2 项",
  "正好选 2 个",
  "选 2 个",
  "2 个以上",
  "最多 2 小时",
  "最多选2次",
  "最多选十一",
  "ちょうど2つ",
  "2つ以上",
  "最低2つ",
  "2つ",
  "最大10個",
  "最大０個",
  "You can pick a couple.",
  "Pick several files.",
  "No cap here.",
];

for (const wording of negative) {
  test(`no cap: ${wording}`, () => {
    assert.equal(questions.choiceLimit(wording), null);
    const set = questions.parseOptionQuestions(`1) ${wording}\nA One\nB Two\nC Three\n\nReply with a letter.`);
    assert.equal(set.questions[0].maxChoices, undefined);
  });
}

test("a cap in one question does not leak into the next one", () => {
  const set = questions.parseOptionQuestions(`1) Pick up to 2 files.
A One
B Two
C Three

2) Which region?
A Tokyo
B Osaka

Reply with a letter for each.`);
  assert.equal(set.questions[0].maxChoices, 2);
  assert.equal(set.questions[0].multi, true);
  assert.equal(set.questions[1].maxChoices, undefined);
  assert.equal(set.questions[1].multi, false);
});

test("a cap written on an instruction line after the options is read", () => {
  const set = questions.parseOptionQuestions(`1) Files to keep?
A One
B Two
C Three

Pick up to 2 files.
Reply with a letter.`);
  assert.equal(set.questions[0].maxChoices, 2);
  assert.equal(set.questions[0].multi, true);
});

// ---------------------------------------------------------------------------
// Card behaviour
// ---------------------------------------------------------------------------

const capped = `1) Pick up to 2 files to refactor.
A alpha.ts
B beta.ts
C gamma.ts
D delta.ts

Reply: A`;
const cappedMulti = `1) Which files? Select all that apply, up to 2.
A alpha.ts
B beta.ts
C gamma.ts
D delta.ts

Reply: A`;
const uncapped = `1) Which files? Select all that apply.
A alpha.ts
B beta.ts
C gamma.ts
D delta.ts

Reply: A`;
const singleCap = `1) Pick up to 1 file.
A alpha.ts
B beta.ts
C gamma.ts

Reply: A`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function fixture(t, text = capped, preferences = {}) {
  const h = createToolHarness("ios", {
    width: 390,
    locale: "en",
    agents: { a: { status: "idle" } },
    preferences: { showAnswerCard: true, ...preferences },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const sent = [];
  s.setOptionSender(async (agentId, message) => { sent.push(message); });
  t.after(() => s.setOptionSender(null));
  s.publishAssistantReply("a", { at: 10, text });
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  const press = id => {
    const node = byId(h, draw(), id);
    assert.ok(node, `missing ${id}`);
    node.props.onPress();
  };
  return { h, s, draw, press, sent };
}

test("the card shows the cap under the options and blocks the extra tick", t => {
  const { h, s, draw, press } = fixture(t);
  let tree = draw();
  assert.equal(h.text(byId(h, tree, "option-multi-limit")), "At most 2 options");
  assert.equal(byId(h, tree, "option-multi-limit-hint"), undefined);

  press("option-row-A");
  press("option-row-B");
  tree = draw();
  assert.equal(s.getOptionSession("a").choices[0], "A,B");
  assert.equal(byId(h, tree, "option-row-C").props.accessibilityState.checked, false);
  assert.equal(byId(h, tree, "option-row-C").props.accessibilityState.disabled, true, "an unselected row is disabled at the cap");
  assert.equal(byId(h, tree, "option-row-D").props.accessibilityState.disabled, true);
  assert.equal(byId(h, tree, "option-row-A").props.accessibilityState.disabled, false, "a selected row can still be unticked");
  assert.match(byId(h, tree, "option-row-C").props.accessibilityHint, /At most 2 options/);

  press("option-row-C");
  assert.equal(s.getOptionSession("a").choices[0], "A,B", "the third letter never enters the choice");
  press("option-row-A");
  assert.equal(s.getOptionSession("a").choices[0], "B", "unticking stays possible at the cap");
  tree = draw();
  assert.equal(byId(h, tree, "option-row-C").props.accessibilityState.disabled, false, "a free slot re-enables the row");
});

test("no cap wording keeps the old unlimited multiple card", t => {
  const { h, s, draw, press } = fixture(t, uncapped);
  assert.equal(byId(h, draw(), "option-multi-limit"), undefined);
  press("option-row-A");
  press("option-row-B");
  press("option-row-C");
  press("option-row-D");
  assert.equal(s.getOptionSession("a").choices[0], "A,B,C,D");
});

test("a cap of one starts single and never shows the cap line", t => {
  const { h, s, draw, press } = fixture(t, singleCap);
  assert.equal(s.getOptionSession("a").multi[0], undefined, "up to 1 is single by default");
  assert.equal(byId(h, draw(), "option-multi-limit"), undefined);
  press("option-row-A");
  press("option-row-C");
  assert.equal(s.getOptionSession("a").choices[0], "C", "single selection replaces the letter");
});

test("turning Multiple off lifts the cap, turning it on restores it", t => {
  const { h, s, draw, press } = fixture(t, capped);
  press("option-row-A");
  press("option-row-B");
  press("option-multi-toggle");
  assert.equal(s.getOptionSession("a").multi[0], false);
  assert.equal(s.getOptionSession("a").choices[0], "A", "turning Multiple off keeps the first letter");
  assert.equal(byId(h, draw(), "option-multi-limit"), undefined, "the cap line belongs to Multiple");
  press("option-row-C");
  assert.equal(s.getOptionSession("a").choices[0], "C");
  press("option-multi-toggle");
  assert.equal(s.getOptionSession("a").multi[0], true);
  assert.equal(s.getOptionSession("a").choices[0], "C");
  assert.equal(byId(h, draw(), "option-row-A").props.accessibilityState.disabled, false, "one letter leaves room for another");
});

test("a restored draft over the cap is cut to the cap with a notice", t => {
  const h = createToolHarness("ios", {
    width: 390, locale: "en", agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const store = {};
  s.setAnswerDraftStore({
    read: key => store[key],
    write: (key, draft) => { store[key] = draft; },
    clear: key => { delete store[key]; },
  });
  t.after(() => s.setAnswerDraftStore(null));
  store[s.answerDraftKey("a", 10)] = {
    schema: 1, choices: { 0: "A,B,C,D" }, customDrafts: {}, customOpen: {}, activeQuestion: 0,
    multi: { 0: true }, replyText: capped,
  };
  s.publishAssistantReply("a", { at: 10, text: capped });
  const session = s.getOptionSession("a");
  assert.equal(session.choices[0], "A,B", "the first letters within the cap survive");
  assert.equal(session.limitNotices[0], "trimmed", "the cut is recorded, not silent");
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  assert.equal(h.text(byId(h, tree, "option-multi-limit-trimmed")), "Kept the first 2 options (the question's limit)");
});

test("a last-decision reuse above the cap warns at Send and can be trimmed", async t => {
  const { h, s, draw, press, sent } = fixture(t);
  s.reuseOptionAnswer("a", 0, ["A", "B", "C"], 10);
  assert.equal(s.getOptionSession("a").choices[0], "A,B,C");
  assert.deepEqual(s.overLimitQuestions("a"), [{ index: 0, limit: 2, letters: ["A", "B", "C"] }]);

  press("option-send");
  await tick();
  assert.deepEqual(sent, [], "Send does not send while the card is over the cap");
  const tree = draw();
  assert.equal(h.text(byId(h, tree, "option-multi-limit-over")), "The question asks for at most 2; 3 are selected.");
  assert.ok(byId(h, tree, "option-limit-trim"));
  assert.ok(byId(h, tree, "option-limit-send-anyway"));

  press("option-limit-trim");
  assert.equal(s.getOptionSession("a").choices[0], "A,B");
  assert.equal(byId(h, draw(), "option-multi-limit-over"), undefined);
  press("option-send");
  await tick();
  assert.deepEqual(sent, ["1A,B"]);
});

test("sending above the cap needs a second confirmation", async t => {
  const { h, s, draw, press, sent } = fixture(t);
  s.reuseOptionAnswer("a", 0, ["A", "B", "C"], 10);
  press("option-send");
  await tick();
  assert.deepEqual(sent, []);
  press("option-limit-send-anyway");
  const tree = draw();
  assert.equal(byId(h, tree, "option-limit-confirm-text").props.children, "Send more than the limit?");
  assert.deepEqual(sent, [], "arming the override does not send by itself");
  press("option-limit-confirm");
  await tick();
  assert.deepEqual(sent, ["1A,B,C"], "the override sends exactly the letters the card holds");
});

test("cancelling the override returns to the warning without sending", async t => {
  const { s, draw, press, sent, h } = fixture(t);
  s.reuseOptionAnswer("a", 0, ["A", "B", "C"], 10);
  press("option-send");
  press("option-limit-send-anyway");
  press("option-limit-cancel");
  await tick();
  assert.deepEqual(sent, []);
  assert.equal(s.getOptionSession("a").choices[0], "A,B,C", "cancel keeps the letters");
  assert.ok(byId(h, draw(), "option-multi-limit-over"), "the card still says it is over the cap");
  assert.equal(byId(h, draw(), "option-limit-confirm"), undefined, "the second confirmation is closed");
  press("option-send");
  await tick();
  assert.deepEqual(sent, [], "Send warns again instead of sending the over-cap run");
});

test("trimToLimit leaves a question that is within its cap alone", t => {
  const { s } = fixture(t);
  s.choose("a", 0, "A");
  assert.equal(s.trimToLimit("a"), undefined);
  assert.equal(s.getOptionSession("a").choices[0], "A");
  assert.equal(s.getOptionSession("a").limitNotices, undefined);
});

test("the cap never applies to a read-only card restored from the chat", t => {
  const { h, s, draw } = fixture(t);
  s.publishUserMessage("a", 11, "1A,B,C");
  const session = s.getOptionSession("a", 10);
  assert.equal(session.readOnly, true);
  assert.equal(session.choices[0], "A,B,C", "what the person actually sent is shown unchanged");
  assert.deepEqual(s.overLimitQuestions("a", 10).length, 0, "a sent answer is not re-checked against a cap");
  assert.equal(byId(h, draw(), "option-multi-limit-over"), undefined);
});

test("a message over the cap keeps its offered letters in the ledger", () => {
  const ledger = modules.load(join(repositoryRoot, "shared/decision-ledger.ts"));
  const rows = ledger.decisionsFromExchange({
    replyText: capped, messageText: "1A,B,C", at: 1, agentId: "a", title: null, messageId: null,
  });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].letters, ["A", "B", "C"], "the ledger reads the letters as sent, not the cap");
  assert.equal(rows[0].optionText, "alpha.ts; beta.ts; gamma.ts");
});

test("a send within the cap formats exactly like before the cap existed", () => {
  const set = questions.parseOptionQuestions(capped);
  assert.equal(questions.formatOptionAnswer(set, { 0: { letter: "A,B" } }), "1A,B");
  assert.equal(questions.formatPartialOptionAnswer(set, { 0: { letter: "B" } }), "1B ");
});
