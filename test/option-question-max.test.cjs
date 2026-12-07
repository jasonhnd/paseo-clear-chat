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

// Positive table: every wording the rule accepts, and how many options it allows.
// Each form carries a selection verb next to the cap phrase; after that verb the number
// may be followed by any noun (`files`, `regions`, `items`), and only a time or size
// unit is excluded.
const positive = [
  ["Pick up to 2 files to refactor.", 2],
  ["Pick up to two files.", 2],
  ["pick up to two files", 2],
  ["Choose at most 3 regions.", 3],
  ["Choose at most 3 items.", 3],
  ["Select no more than 4 options.", 4],
  ["Tick at most 6 choices.", 6],
  ["Check up to 7 answers.", 7],
  ["Do not select more than 5 options.", 5],
  ["select at most two options", 2],
  ["select at most two files", 2],
  ["Choose up to two.", 2],
  ["Please pick up to eight options.", 8],
  ["Please pick up to eight files.", 8],
  ["You may choose up to 6 items.", 6],
  ["PICK UP TO 2 FILES", 2],
  ["Pick up to ２ files.", 2],
  ["Pick up to 1 file.", 1],
  ["最多选 2 个文件", 2],
  ["最多选 2 个文件。", 2],
  ["最多可选 3 个", 3],
  ["最多可以选四个", 4],
  ["至多选 5 项", 5],
  ["选最多 2 个", 2],
  ["选不超过 3 个", 3],
  ["最多可选两项。", 2],
  ["最多选两个", 2],
  ["最多选 １ 个", 1],
  ["最大2つ選んでください", 2],
  ["最大で 4 個選べます", 4],
  ["2つまで選べます", 2],
  ["3つまで選", 3],
  ["ファイルを2つまで選んで", 2],
  ["5件まで選択できます", 5],
  ["最大 8 項目選べる", 8],
];

for (const [wording, cap] of positive) {
  test(`cap ${cap}: ${wording}`, () => {
    assert.equal(questions.choiceLimit(wording), cap);
    const set = questions.parseOptionQuestions(`1) ${wording}\nA One\nB Two\nC Three\nD Four\nE Five\nF Six\nG Seven\nH Eight\n\nReply with a letter.`);
    assert.equal(set.questions[0].maxChoices, cap);
  });
}

// Negative table: wording that must not set a cap. A cap phrase without a selection verb
// is prose about something else; a minimum or an exact count is not a cap; and a number
// without a cap phrase says nothing about how many may be picked. The last block is the
// counter-example set for the misreads: a duration, a bare "at most 2 files", and an
// English word number followed by a unit or by "hundred".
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
  // Must 1: a duration or a bare phrase in the closing prose is not a cap.
  "up to 2 minutes",
  "The full run takes up to 2 minutes.",
  "pick up to 2 minutes",
  "at most 2 files",
  "at most 2",
  "At most six answers are allowed.",
  "Maximum of 7 files.",
  "max 8 files",
  // Must 2: a time or size unit after the number stays prose even with the verb; the
  // same wording with a noun is a cap (see the positive table).
  "up to one minute",
  "Each check takes up to one minute.",
  "maximum of one hour",
  "You can keep up to one hundred files.",
  "You can pick up to one hundred files.",
  "check up to 1 hour",
  "select up to 2 minutes",
  "choose at most 50 MB",
  "pick up to two minutes",
  // A bare cap phrase with no selection verb is deliberately not read: without the verb
  // it looks the same as prose about time or size, so the card stays unlimited and the
  // Send warning is the way out. Both shapes are listed in the guide's known limitations.
  "At most two.",
  "Up to 2.",
  // The same narrowing in Chinese and Japanese: no selection verb, no cap.
  "最多 2 项",
  "不超过 6 个",
  "最大2つ",
  "3つまで",
  "5件まで",
  "最大 8 項目",
  "最大1つ",
  // The verb has to sit right before the phrase, so a cap tacked onto another clause is
  // not read: `Select all that apply, up to 2` needs `Pick up to 2` to be recognised.
  "Select all that apply, up to 2.",
  // A decimal is not a whole number of options.
  "select at most 2.5 files",
];

for (const wording of negative) {
  test(`no cap: ${wording}`, () => {
    assert.equal(questions.choiceLimit(wording), null);
    const set = questions.parseOptionQuestions(`1) ${wording}\nA One\nB Two\nC Three\n\nReply with a letter.`);
    assert.equal(set.questions[0].maxChoices, undefined);
  });
}

test("a cap in one question does not leak into the next one", () => {
  const set = questions.parseOptionQuestions(`1) Which files? Select all that apply. Pick up to 2 files.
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
});

test("a cap never changes whether a question is multiple", () => {
  const single = questions.parseOptionQuestions(`1) Pick up to 2 files to refactor.
A One
B Two
C Three

Reply: A`);
  assert.equal(single.questions[0].maxChoices, 2);
  assert.equal(single.questions[0].multi, false, "a cap alone does not turn a single question into a multiple one");

  const multi = questions.parseOptionQuestions(`1) Which files? Select all that apply. Pick up to 2 files.
A One
B Two
C Three

Reply: A`);
  assert.equal(multi.questions[0].maxChoices, 2);
  assert.equal(multi.questions[0].multi, true);

  const one = questions.parseOptionQuestions(`1) Which file? Select all that apply. Pick up to 1 file.
A One
B Two
C Three

Reply: A`);
  assert.equal(one.questions[0].maxChoices, 1);
  assert.equal(one.questions[0].multi, true, "a cap of one no longer forces a single answer");
});

test("closing prose about a duration leaves the question uncapped", () => {
  const set = questions.parseOptionQuestions(`1) Which checks should run?
A Build
B Lint
C Tests

The full run takes up to 2 minutes.
Each step takes up to one minute.
Reply with a letter.`);
  assert.equal(set.questions[0].maxChoices, undefined);
  assert.equal(set.questions[0].multi, false);
});

test("the design example reads the cap from its 'choose at most 2'", () => {
  const set = questions.parseOptionQuestions(`1) Pick up to two files to refactor (choose at most 2).
A One
B Two
C Three

Reply: A`);
  assert.equal(set.questions[0].maxChoices, 2);
  assert.equal(set.questions[0].multi, false, "a cap alone does not open Multiple");
});

// ---------------------------------------------------------------------------
// Card behaviour
// ---------------------------------------------------------------------------

const cappedMulti = `1) Which files? Select all that apply. Pick up to 2 files.
A alpha.ts
B beta.ts
C gamma.ts
D delta.ts

Reply: A`;
const cappedMultiWords = `1) Which files should we refactor? Select all that apply. Pick up to two files.
A alpha.ts
B beta.ts
C gamma.ts
D delta.ts

Reply: A`;
const cappedSingle = `1) Pick up to 2 files to refactor.
A alpha.ts
B beta.ts
C gamma.ts
D delta.ts

Reply: A`;
const capOneMulti = `1) Which file? Select all that apply. Pick up to 1 file.
A alpha.ts
B beta.ts
C gamma.ts

Reply: A`;
const uncapped = `1) Which files? Select all that apply.
A alpha.ts
B beta.ts
C gamma.ts
D delta.ts

Reply: A`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function fixture(t, text = cappedMulti, preferences = {}) {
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

test("the card shows the cap and a full card asks before sending the extra letter", async t => {
  const { h, s, draw, press, sent } = fixture(t);
  let tree = draw();
  assert.equal(h.text(byId(h, tree, "option-multi-limit")), "At most 2 per answer");

  press("option-row-A");
  press("option-row-B");
  tree = draw();
  assert.equal(s.getOptionSession("a").choices[0], "A,B");
  const rowC = byId(h, tree, "option-row-C");
  assert.equal(rowC.props.accessibilityState.disabled, false, "an unselected row stays pressable at the cap");
  assert.match(String(rowC.props.accessibilityHint), /At most 2 per answer/);
  assert.equal(byId(h, tree, "option-row-A").props.accessibilityHint, undefined, "a selected row needs no cap hint");

  press("option-row-C");
  assert.equal(s.getOptionSession("a").choices[0], "A,B,C", "the extra tick enters the choice instead of being swallowed");
  press("option-send");
  await tick();
  assert.deepEqual(sent, [], "Send does not mail an over-cap run without one answer");
  tree = draw();
  assert.equal(h.text(byId(h, tree, "option-multi-limit-over")), "The question asks for at most 2; 3 are selected.");

  press("option-limit-trim");
  assert.equal(s.getOptionSession("a").choices[0], "A,B");
  press("option-send");
  await tick();
  assert.deepEqual(sent, ["1A,B"]);
});

test("a word number after the selection verb caps a multiple card", async t => {
  const { h, s, draw, press, sent } = fixture(t, cappedMultiWords);
  assert.equal(s.getOptionSession("a").multi[0], true);
  assert.equal(h.text(byId(h, draw(), "option-multi-limit")), "At most 2 per answer");

  press("option-row-A");
  press("option-row-B");
  press("option-row-C");
  assert.equal(s.getOptionSession("a").choices[0], "A,B,C", "the third tick enters the answer");
  press("option-send");
  await tick();
  assert.deepEqual(sent, [], "the over-cap run is not mailed without one answer");
  assert.equal(h.text(byId(h, draw(), "option-multi-limit-over")),
    "The question asks for at most 2; 3 are selected.");

  press("option-limit-trim");
  assert.equal(s.getOptionSession("a").choices[0], "A,B");
});

test("a cap never turns a single question into a multiple one", t => {
  const { h, s, draw, press } = fixture(t, cappedSingle);
  assert.equal(s.getOptionSession("a").multi[0], undefined, "the wording, not the cap, decides Multiple");
  assert.equal(byId(h, draw(), "option-multi-limit"), undefined, "a single question shows no cap line");
  press("option-row-A");
  press("option-row-C");
  assert.equal(s.getOptionSession("a").choices[0], "C", "single selection still replaces the letter");
});

test("a cap of one on a Multiple question warns instead of locking the second letter", async t => {
  const { h, s, draw, press, sent } = fixture(t, capOneMulti);
  assert.equal(s.getOptionSession("a").multi[0], true, "the Multiple wording survives a cap of one");
  assert.equal(h.text(byId(h, draw(), "option-multi-limit")), "At most 1 per answer");
  press("option-row-A");
  press("option-row-B");
  assert.equal(s.getOptionSession("a").choices[0], "A,B");
  press("option-send");
  await tick();
  assert.deepEqual(sent, []);
  assert.equal(h.text(byId(h, draw(), "option-multi-limit-over")), "The question asks for at most 1; 2 are selected.");
  press("option-limit-trim");
  assert.equal(s.getOptionSession("a").choices[0], "A");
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

test("turning Multiple off lifts the cap and drops an over-cap run to its first letter", t => {
  const { h, s, draw, press } = fixture(t);
  press("option-row-A");
  press("option-row-B");
  press("option-row-C");
  assert.equal(s.getOptionSession("a").choices[0], "A,B,C");
  press("option-multi-toggle");
  const session = s.getOptionSession("a");
  assert.equal(session.multi[0], false);
  assert.equal(session.choices[0], "A", "a single answer is one letter");
  assert.equal(session.limitNotices, undefined, "no trim notice survives the collapse");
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
    multi: { 0: true }, replyText: cappedMulti,
  };
  s.publishAssistantReply("a", { at: 10, text: cappedMulti });
  const session = s.getOptionSession("a");
  assert.equal(session.choices[0], "A,B", "the first letters within the cap survive");
  assert.equal(session.limitNotices[0], "trimmed", "the cut is recorded, not silent");
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  assert.equal(h.text(byId(h, tree, "option-multi-limit-trimmed")), "Kept the first 2 (the question's limit)");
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

test("cancelling the override closes the warning without sending", async t => {
  const { s, draw, press, sent, h } = fixture(t);
  s.reuseOptionAnswer("a", 0, ["A", "B", "C"], 10);
  press("option-send");
  press("option-limit-send-anyway");
  press("option-limit-cancel");
  await tick();
  assert.deepEqual(sent, []);
  assert.equal(s.getOptionSession("a").choices[0], "A,B,C", "cancel keeps the letters");
  assert.equal(byId(h, draw(), "option-multi-limit-over"), undefined, "cancel closes the warning row");
  press("option-send");
  await tick();
  assert.deepEqual(sent, [], "Send warns again instead of sending the over-cap run");
  assert.ok(byId(h, draw(), "option-multi-limit-over"));
});

test("trimToLimit leaves a question that is within its cap alone", t => {
  const { s } = fixture(t);
  s.choose("a", 0, "A");
  assert.equal(s.trimToLimit("a"), undefined);
  assert.equal(s.getOptionSession("a").choices[0], "A");
  assert.equal(s.getOptionSession("a").limitNotices, undefined);
});

test("the trim notice goes away as soon as the answer changes", async t => {
  const { h, s, draw, press } = fixture(t);
  s.reuseOptionAnswer("a", 0, ["A", "B", "C"], 10);
  press("option-send");
  press("option-limit-trim");
  assert.equal(s.getOptionSession("a").limitNotices?.[0], "trimmed");
  assert.ok(byId(h, draw(), "option-multi-limit-trimmed"));
  press("option-row-D");
  assert.equal(s.getOptionSession("a").limitNotices?.[0], undefined, "changing the answer drops the notice");
  assert.equal(byId(h, draw(), "option-multi-limit-trimmed"), undefined);
});

test("the cap never applies to a read-only card restored from the chat", t => {
  const { h, s, draw } = fixture(t);
  s.publishUserMessage("a", 11, "1A,B,C");
  const session = s.getOptionSession("a", 10);
  assert.equal(session.readOnly, true);
  assert.equal(session.choices[0], "A,B,C", "what the person actually sent is shown unchanged");
  assert.deepEqual(s.overLimitQuestions("a", 10).length, 0, "a sent answer is not re-checked against a cap");
  const tree = draw();
  assert.equal(byId(h, tree, "option-multi-limit"), undefined, "a read-only card does not repeat a cap it broke");
  assert.equal(byId(h, tree, "option-multi-limit-trimmed"), undefined);
  assert.equal(byId(h, tree, "option-multi-limit-over"), undefined);
});

test("a message over the cap keeps its offered letters in the ledger", () => {
  const ledger = modules.load(join(repositoryRoot, "shared/decision-ledger.ts"));
  const rows = ledger.decisionsFromExchange({
    replyText: cappedMulti, messageText: "1A,B,C", at: 1, agentId: "a", title: null, messageId: null,
  });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].letters, ["A", "B", "C"], "the ledger reads the letters as sent, not the cap");
  assert.equal(rows[0].optionText, "alpha.ts; beta.ts; gamma.ts");
});

test("a send within the cap formats exactly like before the cap existed", () => {
  const set = questions.parseOptionQuestions(cappedMulti);
  assert.equal(questions.formatOptionAnswer(set, { 0: { letter: "A,B" } }), "1A,B");
  assert.equal(questions.formatPartialOptionAnswer(set, { 0: { letter: "B" } }), "1B ");
});
