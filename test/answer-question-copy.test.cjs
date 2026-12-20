const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const settle = () => new Promise(resolve => setImmediate(resolve));

// A three-question card: Q2 carries a two-line stem, a long explanation, a fenced code
// block and the reply's own recommendation marker. Q1 and Q3 are there to prove the copy
// never leaves the active question.
const reply = [
  "1) 第一题：部署窗口怎么选？",
  "A 今晚",
  "B 明早",
  "",
  "2) 旧 webhook 的签名校验怎么切？",
  "还有两家客户只会用旧签名。",
  "A 直接切新签名",
  "B 双签名并行 48 小时",
  "   Old and new verifiers both accept requests; keep the old one for two days.",
  "   ```ts",
  "   verifyOld(req);",
  "   verifyNew(req);",
  "   ```",
  "C 先只切沙盒",
  "",
  "推荐：2B",
  "",
  "3) 第三题：回滚脚本谁核过？",
  "A 我核",
  "B 还没核",
  "",
  "Reply with a letter.",
].join("\n");

const expectedQ2 = [
  "For checking · Question 2 · Question text, not an answer",
  "旧 webhook 的签名校验怎么切？",
  "还有两家客户只会用旧签名。",
  "A｜直接切新签名",
  "B｜双签名并行 48 小时 (recommended in the original)",
  "Old and new verifiers both accept requests; keep the old one for two days.",
  "```",
  "verifyOld(req);",
  "verifyNew(req);",
  "```",
  "C｜先只切沙盒",
].join("\n");

function fixture(t, options = {}) {
  const { width = 1440, locale = "en", copyText, agents } = options;
  const h = createToolHarness("web", {
    width, locale, agents: agents ?? { a: { status: "idle" } }, copyText,
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  return {
    h, s,
    draw: (agentId = "a", at = 10) => h.draw({ type: Card, props: {
      agentId, at, tokens: h.tokens, compact: width <= 390,
    } }),
  };
}

function copyControl(h, tree) {
  return byId(h, tree, "option-copy-question");
}

test("copies only the active question, with code, explanations and the original recommendation", async t => {
  const f = fixture(t);
  let tree = f.draw();
  assert.ok(copyControl(f.h, tree), "option-copy-question is missing on the answer card");
  byId(f.h, tree, "option-question-1").props.onPress();
  tree = f.draw();
  const control = copyControl(f.h, tree);
  assert.ok(control, "option-copy-question is missing on the second question");
  assert.equal(control.props.accessibilityLabel, "Copy this question");
  control.props.onPress();
  await settle();
  assert.deepEqual(f.h.copies, [expectedQ2]);
  assert.ok(!f.h.copies[0].includes("第一题"), "the copy must not carry Q1");
  assert.ok(!f.h.copies[0].includes("第三题"), "the copy must not carry Q3");
  tree = f.draw();
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Question copied");
  const session = f.s.getOptionSession("a");
  assert.equal(session.answerAt, null, "copying must not send");
  assert.deepEqual(session.choices, {}, "copying must not create a draft choice");
});

test("the titles-only switch never shortens the copy", async t => {
  const f = fixture(t);
  let tree = f.draw();
  byId(f.h, tree, "option-question-1").props.onPress();
  tree = f.draw();
  const toggle = byId(f.h, tree, "option-titles-toggle");
  assert.ok(toggle, "the second question has an explanation, so the titles switch is expected");
  toggle.props.onPress();
  tree = f.draw();
  assert.match(f.h.text(byId(f.h, tree, "option-titles-toggle")), /✓/);
  copyControl(f.h, tree).props.onPress();
  await settle();
  assert.deepEqual(f.h.copies, [expectedQ2]);
});

test("a draft choice and its note stay off the clipboard and on the card", async t => {
  const f = fixture(t);
  let tree = f.draw();
  byId(f.h, tree, "option-question-1").props.onPress();
  tree = f.draw();
  byId(f.h, tree, "option-row-B").props.onPress();
  tree = f.draw();
  const addNote = byId(f.h, tree, "option-note-add");
  assert.ok(addNote, "a chosen answer offers a note");
  addNote.props.onPress();
  tree = f.draw();
  byId(f.h, tree, "option-note-input").props.onChangeText("check with security");
  tree = f.draw();
  copyControl(f.h, tree).props.onPress();
  await settle();
  assert.deepEqual(f.h.copies, [expectedQ2]);
  const session = f.s.getOptionSession("a");
  assert.equal(session.choices[1], "B");
  assert.equal(session.notes[1], "check with security");
  assert.equal(session.answerAt, null);
});

test("copying a question twice does not send, and a failed copy retries in place", async t => {
  let fail = true;
  const copies = [];
  const f = fixture(t, {
    copyText(text) { copies.push(text); if (fail) throw new Error("Clipboard unavailable"); },
  });
  let tree = f.draw();
  byId(f.h, tree, "option-question-1").props.onPress();
  tree = f.draw();
  copyControl(f.h, tree).props.onPress();
  await settle();
  tree = f.draw();
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Not copied — retry");
  assert.equal(copies.length, 1);
  fail = false;
  copyControl(f.h, tree).props.onPress();
  await settle();
  tree = f.draw();
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Question copied");
  assert.deepEqual(copies, [expectedQ2, expectedQ2]);
  assert.equal(f.s.getOptionSession("a").answerAt, null);
});

test("switching questions starts from an idle copy action and copies only the new question", async t => {
  const f = fixture(t);
  let tree = f.draw();
  byId(f.h, tree, "option-question-1").props.onPress();
  tree = f.draw();
  copyControl(f.h, tree).props.onPress();
  await settle();
  assert.deepEqual(f.h.copies, [expectedQ2]);
  byId(f.h, tree, "option-question-0").props.onPress();
  tree = f.draw();
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Copy this question");
  copyControl(f.h, tree).props.onPress();
  await settle();
  assert.equal(f.h.copies.length, 2);
  assert.ok(f.h.copies[1].includes("第一题：部署窗口怎么选？"));
  assert.ok(!f.h.copies[1].includes("旧 webhook"));
});

test("another card never reuses the previous card's copy state or text", async t => {
  const f = fixture(t);
  const s = f.s;
  s.publishAssistantReply("b", { at: 20, text: "1) 另一张卡的问题？\nA 甲\nB 乙\n\nReply with a letter." });
  let tree = f.draw("a", 10);
  byId(f.h, tree, "option-question-1").props.onPress();
  tree = f.draw("a", 10);
  copyControl(f.h, tree).props.onPress();
  await settle();
  tree = f.draw("b", 20);
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Copy this question");
  copyControl(f.h, tree).props.onPress();
  await settle();
  assert.equal(f.h.copies.length, 2);
  assert.ok(f.h.copies[1].includes("另一张卡的问题？"));
  assert.ok(!f.h.copies[1].includes("旧 webhook"));
});

test("an answered card has no copy action", async t => {
  const f = fixture(t);
  let tree = f.draw();
  byId(f.h, tree, "option-question-1").props.onPress();
  tree = f.draw();
  assert.ok(copyControl(f.h, tree));
  f.s.publishUserMessage("a", 11, "2B");
  tree = f.draw();
  assert.equal(copyControl(f.h, tree), undefined);
});

test("a running send countdown takes the copy action away until it is cancelled", async t => {
  const f = fixture(t);
  f.s.choose("a", 0, "A");
  f.s.choose("a", 1, "A");
  f.s.choose("a", 2, "A");
  assert.equal(f.s.startSendHold("a", 10), true);
  assert.equal(copyControl(f.h, f.draw()), undefined);
  f.s.cancelSendHold("a", 10);
  assert.ok(copyControl(f.h, f.draw()), "cancelling the countdown brings the action back");
});

test("a question over the clipboard budget is reported, not silently cut", async t => {
  const long = "x".repeat(20050);
  const f = fixture(t);
  const s = f.s;
  s.publishAssistantReply("b", { at: 20, text: `1) 超长题？\nA ${long}\nB 短选项\n\nReply with a letter.` });
  let tree = f.draw("b", 20);
  const control = copyControl(f.h, tree);
  assert.ok(control);
  control.props.onPress();
  await settle();
  tree = f.draw("b", 20);
  assert.deepEqual(f.h.copies, []);
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Question too long to copy");
  assert.ok(byId(f.h, tree, "option-copy-question-note"), "the card must say why nothing was copied");
});

test("the too-long notice keeps the full status window and then clears itself", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const long = "x".repeat(20050);
  const f = fixture(t);
  f.s.publishAssistantReply("b", { at: 20, text: `1) 超长题？\nA ${long}\nB 短选项\n\nReply with a letter.` });
  let tree = f.draw("b", 20);
  copyControl(f.h, tree).props.onPress();
  await settle();
  tree = f.draw("b", 20);
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Question too long to copy");
  assert.ok(byId(f.h, tree, "option-copy-question-note"), "the card must say why nothing was copied");
  t.mock.timers.tick(7999);
  tree = f.draw("b", 20);
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Question too long to copy", "the notice must last the full status window");
  assert.ok(byId(f.h, tree, "option-copy-question-note"), "the notice must last the full status window");
  t.mock.timers.tick(1);
  tree = f.draw("b", 20);
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Copy this question", "the too-long notice must yield to the action after the status window");
  assert.equal(byId(f.h, tree, "option-copy-question-note"), undefined, "the too-long note must clear after the status window");
});

test("copying a question with numbered steps keeps the original list lines", async t => {
  const source = [
    "迁移前要先做两步：",
    "1. 停写",
    "2. 切库",
    "用哪套？",
    "A 内存",
    "B 磁盘",
    "",
    "回复 1A 或 1B",
  ].join("\n");
  const h = createToolHarness("web", { width: 1440, locale: "en", agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: source });
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, compact: false } });
  const control = byId(h, tree, "option-copy-question");
  assert.ok(control, "option-copy-question is missing on the answer card");
  control.props.onPress();
  await settle();
  assert.equal(h.copies.length, 1);
  assert.ok(h.copies[0].includes("1. 停写\n2. 切库"), JSON.stringify(h.copies[0]));
  assert.ok(h.copies[0].includes("Question 1"), JSON.stringify(h.copies[0]));
});

test("the action speaks each UI language", async t => {
  const cases = [
    ["en", "Copy this question", "Question copied"],
    ["zh-CN", "复制本题", "已复制本题"],
    ["ja", "この質問をコピー", "質問をコピーしました"],
  ];
  for (const [locale, action, copied] of cases) {
    const f = fixture(t, { locale });
    let tree = f.draw();
    const control = copyControl(f.h, tree);
    assert.ok(control, `${locale}: copy control is missing`);
    assert.equal(control.props.accessibilityLabel, action, locale);
    control.props.onPress();
    await settle();
    tree = f.draw();
    assert.equal(copyControl(f.h, tree).props.accessibilityLabel, copied, locale);
  }
});

test("the control is on the question tool row at both widths", async t => {
  for (const width of [1440, 390]) {
    const f = fixture(t, { width });
    const tree = f.draw();
    const control = copyControl(f.h, tree);
    assert.ok(control, `width ${width}: copy control is missing`);
    const tabs = byId(f.h, tree, "option-tabs");
    const inside = f.h.nodes(tabs, node => node.props.testID === "option-copy-question");
    assert.equal(inside.length, 1, `width ${width}: copy control must sit in the question tool row`);
  }
});

const expectedLocalizedQ2 = {
  "zh-CN": [
    "供核对 · 第 2 题 · 待答题面（这是题面，不是答复）",
    "旧 webhook 的签名校验怎么切？",
    "还有两家客户只会用旧签名。",
    "A｜直接切新签名",
    "B｜双签名并行 48 小时（原题推荐）",
    "Old and new verifiers both accept requests; keep the old one for two days.",
    "```",
    "verifyOld(req);",
    "verifyNew(req);",
    "```",
    "C｜先只切沙盒",
  ].join("\n"),
  ja: [
    "確認用 · 第 2 問 · 問題文（回答ではありません）",
    "旧 webhook 的签名校验怎么切？",
    "还有两家客户只会用旧签名。",
    "A｜直接切新签名",
    "B｜双签名并行 48 小时（元の質問でのおすすめ）",
    "Old and new verifiers both accept requests; keep the old one for two days.",
    "```",
    "verifyOld(req);",
    "verifyNew(req);",
    "```",
    "C｜先只切沙盒",
  ].join("\n"),
};

test("the whole clipboard text is localized in Chinese and Japanese", async t => {
  for (const locale of ["zh-CN", "ja"]) {
    const f = fixture(t, { locale });
    let tree = f.draw();
    byId(f.h, tree, "option-question-1").props.onPress();
    tree = f.draw();
    copyControl(f.h, tree).props.onPress();
    await settle();
    assert.deepEqual(f.h.copies, [expectedLocalizedQ2[locale]], `${locale}: clipboard text`);
  }
});

test("the recommendation marker reads flush in Chinese and Japanese and spaced in English", async t => {
  const expected = {
    en: "B｜双签名并行 48 小时 (recommended in the original)",
    "zh-CN": "B｜双签名并行 48 小时（原题推荐）",
    ja: "B｜双签名并行 48 小时（元の質問でのおすすめ）",
  };
  for (const locale of ["en", "zh-CN", "ja"]) {
    const f = fixture(t, { locale });
    let tree = f.draw();
    byId(f.h, tree, "option-question-1").props.onPress();
    tree = f.draw();
    copyControl(f.h, tree).props.onPress();
    await settle();
    const line = f.h.copies[0].split("\n").find(value => value.startsWith("B｜"));
    assert.equal(line, expected[locale], locale);
  }
});

test("a copied message survives blur and pointer leave until the status timeout", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  let tree = f.draw();
  byId(f.h, tree, "option-question-1").props.onPress();
  tree = f.draw();
  copyControl(f.h, tree).props.onPress();
  await settle();
  tree = f.draw();
  let control = copyControl(f.h, tree);
  assert.equal(control.props.accessibilityLabel, "Question copied");
  control.props.onBlur?.();
  control.props.onHoverOut?.();
  tree = f.draw();
  control = copyControl(f.h, tree);
  assert.equal(control.props.accessibilityLabel, "Question copied", "blur or pointer leave erased the receipt");
  t.mock.timers.tick(7999);
  tree = f.draw();
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Question copied", "the receipt must last the full status window");
  t.mock.timers.tick(1);
  tree = f.draw();
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Copy this question", "the receipt must yield to the action after the status window");
});

test("a failed copy keeps its retry message through blur and a retry restarts the status window", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let fail = true;
  const f = fixture(t, { copyText() { if (fail) throw new Error("Clipboard unavailable"); } });
  let tree = f.draw();
  byId(f.h, tree, "option-question-1").props.onPress();
  tree = f.draw();
  copyControl(f.h, tree).props.onPress();
  await settle();
  tree = f.draw();
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Not copied — retry");
  copyControl(f.h, tree).props.onBlur?.();
  tree = f.draw();
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Not copied — retry", "blur erased the retry message");
  t.mock.timers.tick(7000);
  fail = false;
  copyControl(f.h, tree).props.onPress();
  await settle();
  tree = f.draw();
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Question copied");
  t.mock.timers.tick(7000);
  tree = f.draw();
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Question copied", "the failed copy's old timer cleared the retried receipt");
  t.mock.timers.tick(1000);
  tree = f.draw();
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Copy this question");
});

test("copying carries the option lines after H verbatim, and the card hint stays off the clipboard", async t => {
  const f = fixture(t);
  const ten = "A) Check A\nB) Check B\nC) Check C\nD) Check D\nE) Check E\nF) Check F\nG) Check G\nH) Check H\nI) Check packaging\nJ) Check secrets";
  f.s.publishAssistantReply("b", { at: 20, text: `1) Which check?\n${ten}\n\nReply with one letter.` });
  let tree = f.draw("b", 20);
  assert.ok(byId(f.h, tree, "option-row-H"), "H keeps its button");
  assert.equal(byId(f.h, tree, "option-row-J"), undefined, "J still has no button");
  assert.ok(byId(f.h, tree, "option-extra-letters"), "the card still shows its after-H note");
  copyControl(f.h, tree).props.onPress();
  await settle();
  const expected = [
    "For checking · Question 1 · Question text, not an answer",
    "Which check?",
    "A｜Check A",
    "B｜Check B",
    "C｜Check C",
    "D｜Check D",
    "E｜Check E",
    "F｜Check F",
    "G｜Check G",
    "H｜Check H",
    "I) Check packaging",
    "J) Check secrets",
  ].join("\n");
  assert.deepEqual(f.h.copies, [expected]);
  assert.ok(!f.h.copies[0].includes("not shown as buttons"), "the card note must not duplicate into the copy");
});

test("after-H lines stay on their own question and never cross into the next one", async t => {
  const f = fixture(t);
  const letters = "ABCDEFGH";
  const first = "1) Which check?\n" + [...letters].map(letter => `${letter}) Check ${letter}`).join("\n")
    + "\nI) Check packaging\nJ) Check secrets";
  const reply2 = `${first}\n\n2) Continue?\nA) Yes\nB) No\n\nReply with a letter.`;
  f.s.publishAssistantReply("b", { at: 20, text: reply2 });
  let tree = f.draw("b", 20);
  copyControl(f.h, tree).props.onPress();
  await settle();
  assert.equal(f.h.copies.length, 1);
  assert.ok(f.h.copies[0].includes("I) Check packaging"));
  assert.ok(f.h.copies[0].includes("J) Check secrets"));
  assert.ok(!f.h.copies[0].includes("Continue?"), "the first copy must not carry the second question");
  byId(f.h, tree, "option-question-1").props.onPress();
  tree = f.draw("b", 20);
  copyControl(f.h, tree).props.onPress();
  await settle();
  assert.equal(f.h.copies.length, 2);
  assert.ok(f.h.copies[1].includes("Continue?"));
  assert.ok(f.h.copies[1].includes("A｜Yes"));
  assert.ok(f.h.copies[1].includes("B｜No"));
  assert.ok(!f.h.copies[1].includes("Check packaging"), "I and J belong to the first question only");
  assert.ok(!f.h.copies[1].includes("J) Check secrets"));
});

test("a question pushed over the copy budget by its after-H lines is not copied at all", async t => {
  const f = fixture(t);
  const long = "x".repeat(19900);
  const text = `1) Q?\nA ${long}\nB short\nI) Check packaging\nJ) Check secrets\n\nReply with a letter.`;
  f.s.publishAssistantReply("b", { at: 20, text });
  let tree = f.draw("b", 20);
  const control = copyControl(f.h, tree);
  assert.ok(control);
  control.props.onPress();
  await settle();
  tree = f.draw("b", 20);
  assert.deepEqual(f.h.copies, []);
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Question too long to copy");
  assert.ok(byId(f.h, tree, "option-copy-question-note"), "the card must say why nothing was copied");
});

test("copying carries each after-H option's own explanation lines verbatim", async t => {
  const f = fixture(t);
  const ten = [
    ...["A", "B", "C", "D", "E", "F", "G", "H"].map(letter => `${letter}) Check ${letter}`),
    "I) Check packaging",
    "- check the lockfile",
    "- check the bundle size",
    "J) Check secrets",
    "rotate after the release",
  ].join("\n");
  f.s.publishAssistantReply("b", { at: 20, text: `1) Which check?\n${ten}\n\nReply with one letter.` });
  let tree = f.draw("b", 20);
  assert.ok(byId(f.h, tree, "option-row-H"), "H keeps its button");
  assert.equal(byId(f.h, tree, "option-row-J"), undefined, "J still has no button");
  assert.ok(byId(f.h, tree, "option-extra-letters"), "the card still shows its after-H note");
  copyControl(f.h, tree).props.onPress();
  await settle();
  const expected = [
    "For checking · Question 1 · Question text, not an answer",
    "Which check?",
    "A｜Check A",
    "B｜Check B",
    "C｜Check C",
    "D｜Check D",
    "E｜Check E",
    "F｜Check F",
    "G｜Check G",
    "H｜Check H",
    "I) Check packaging",
    "- check the lockfile",
    "- check the bundle size",
    "J) Check secrets",
    "rotate after the release",
  ].join("\n");
  assert.deepEqual(f.h.copies, [expected]);
  assert.ok(!f.h.copies[0].includes("not shown as buttons"), "the card note must not duplicate into the copy");
});

test("after-H explanation lines stay on their own question and never cross into the next one", async t => {
  const f = fixture(t);
  const first = "1) Which check?\n" + [..."ABCDEFGH"].map(letter => `${letter}) Check ${letter}`).join("\n")
    + "\nI) Check packaging\n- check the lockfile\nJ) Check secrets\nrotate after the release";
  f.s.publishAssistantReply("b", { at: 20, text: `${first}\n\n2) Continue?\nA) Yes\nB) No\n\nReply with a letter.` });
  let tree = f.draw("b", 20);
  copyControl(f.h, tree).props.onPress();
  await settle();
  assert.equal(f.h.copies.length, 1);
  assert.ok(f.h.copies[0].includes("- check the lockfile"));
  assert.ok(f.h.copies[0].includes("rotate after the release"));
  assert.ok(!f.h.copies[0].includes("Continue?"), "the first copy must not carry the second question");
  byId(f.h, tree, "option-question-1").props.onPress();
  tree = f.draw("b", 20);
  copyControl(f.h, tree).props.onPress();
  await settle();
  assert.equal(f.h.copies.length, 2);
  assert.ok(f.h.copies[1].includes("A｜Yes"));
  assert.ok(!f.h.copies[1].includes("check the lockfile"), "I's explanation belongs to the first question only");
  assert.ok(!f.h.copies[1].includes("rotate after the release"), "J's explanation belongs to the first question only");
});

test("an after-H explanation line counts toward the copy budget and the question is withheld whole", async t => {
  const f = fixture(t);
  const long = "- " + "x".repeat(19990);
  const eight = [..."ABCDEFGH"].map(letter => `${letter}) Check ${letter}`).join("\n");
  f.s.publishAssistantReply("b", { at: 20, text: `1) Q?\n${eight}\nI) Check packaging\n${long}\n\nReply with a letter.` });
  let tree = f.draw("b", 20);
  const control = copyControl(f.h, tree);
  assert.ok(control);
  control.props.onPress();
  await settle();
  tree = f.draw("b", 20);
  assert.deepEqual(f.h.copies, []);
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Question too long to copy");
  assert.ok(byId(f.h, tree, "option-copy-question-note"), "the card must say why nothing was copied");
});

test("switching away from the question and back starts the copy action clean", async t => {
  const f = fixture(t);
  let tree = f.draw();
  byId(f.h, tree, "option-question-1").props.onPress();
  tree = f.draw();
  copyControl(f.h, tree).props.onPress();
  await settle();
  tree = f.draw();
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Question copied");
  byId(f.h, tree, "option-question-0").props.onPress();
  tree = f.draw();
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Copy this question");
  byId(f.h, tree, "option-question-1").props.onPress();
  tree = f.draw();
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Copy this question", "returning resurrected the old receipt");
  assert.deepEqual(f.h.copies, [expectedQ2], "switching questions must not copy again");
});

test("a blank before an after-H option still copies its lines and fenced code", async t => {
  const f = fixture(t);
  const eight = ["A", "B", "C", "D", "E", "F", "G", "H"].map(letter => `${letter}) Check ${letter}`).join("\n");
  const text = [
    "1) Which check?",
    eight,
    "",
    "I) Check packaging",
    "- check the lockfile",
    "```ts",
    "const a = 1",
    "```",
    "- after fence",
    "",
    "J) Check secrets",
    "rotate after the release",
    "",
    "Reply with a letter.",
  ].join("\n");
  f.s.publishAssistantReply("b", { at: 20, text });
  const tree = f.draw("b", 20);
  assert.ok(byId(f.h, tree, "option-row-H"), "H keeps its button");
  assert.equal(byId(f.h, tree, "option-row-J"), undefined, "J still has no button");
  copyControl(f.h, tree).props.onPress();
  await settle();
  const expected = [
    "For checking · Question 1 · Question text, not an answer",
    "Which check?",
    ...["A", "B", "C", "D", "E", "F", "G", "H"].map(letter => `${letter}｜Check ${letter}`),
    "I) Check packaging",
    "- check the lockfile",
    "```",
    "const a = 1",
    "```",
    "- after fence",
    "J) Check secrets",
    "rotate after the release",
  ].join("\n");
  assert.deepEqual(f.h.copies, [expected]);
  assert.ok(!f.h.copies[0].includes("Reply with a letter."));
  assert.ok(!f.h.copies[0].includes("not shown as buttons"));
});

test("a fenced block under an after-H option counts toward the copy budget", async t => {
  const f = fixture(t);
  const eight = ["A", "B", "C", "D", "E", "F", "G", "H"].map(letter => `${letter}) Check ${letter}`).join("\n");
  const body = "x".repeat(19950);
  f.s.publishAssistantReply("b", { at: 20, text: `1) Q?\n${eight}\nI) Check packaging\n\`\`\`\n${body}\n\`\`\`\n\nReply with a letter.` });
  let tree = f.draw("b", 20);
  copyControl(f.h, tree).props.onPress();
  await settle();
  tree = f.draw("b", 20);
  assert.deepEqual(f.h.copies, []);
  assert.equal(copyControl(f.h, tree).props.accessibilityLabel, "Question too long to copy");
});

test("existing question copies stay byte for byte", () => {
  const { resolve } = require("node:path");
  const { createTsModules } = require("./helpers/ts-modules.cjs");
  const modules = createTsModules();
  const { parseOptionQuestions } = modules.load(resolve(__dirname, "../shared/option-questions.ts"));
  const { answerQuestionCopyText } = modules.load(resolve(__dirname, "../client/answer-question-copy.ts"));
  const translate = (key, vars) => {
    if (key === "answerCard.copyQuestion.heading") return `For checking · Question ${vars.number} · Question text, not an answer`;
    if (key === "answerCard.copyQuestion.recommended") return "(recommended in the original)";
    throw new Error(key);
  };
  const clip = (text, index = 0) => {
    const found = [];
    const set = parseOptionQuestions(text, (_question, display) => found.push(display));
    assert.ok(set, "the fixture must still parse");
    return answerQuestionCopyText(set.questions[index], found[index], index + 1, translate).text;
  };
  const hint = "\n\nReply with a letter.";
  const eight = ["A", "B", "C", "D", "E", "F", "G", "H"].map(letter => `${letter}) Check ${letter}`).join("\n");
  const frozen = [
    ["plain two", `1) Which check?\nA) Build\nB) Lint${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich check?\nA｜Build\nB｜Lint"],
    ["eight plain", `1) Which check?\n${eight}${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich check?\nA｜Check A\nB｜Check B\nC｜Check C\nD｜Check D\nE｜Check E\nF｜Check F\nG｜Check G\nH｜Check H"],
    ["explanation under B", `1) Which check?\nA) Build\nB) Lint\n- watch the warnings\n- keep the log\nC) Test${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich check?\nA｜Build\nB｜Lint\n- watch the warnings\n- keep the log\nC｜Test"],
    ["blank ends explanation", `1) Which check?\nA) Build\n- kept\n\n- not part of A\nB) Lint${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich check?\nA｜Build\n- kept\nB｜Lint"],
    ["fence under B", ["1) Which check?", "A) Build", "B) Lint", "   Old and new both run.", "   ```ts", "   verifyOld(req);", "   verifyNew(req);", "   ```", "C) Test", "", "Reply with a letter."].join("\n"), "For checking · Question 1 · Question text, not an answer\nWhich check?\nA｜Build\nB｜Lint\nOld and new both run.\n```\nverifyOld(req);\nverifyNew(req);\n```\nC｜Test"],
    ["tilde fence", ["1) Which check?", "A) Build", "~~~", "echo ok", "~~~", "B) Lint", "", "Reply with a letter."].join("\n"), "For checking · Question 1 · Question text, not an answer\nWhich check?\nA｜Build\n```\necho ok\n```\nB｜Lint"],
    ["recommendation", `1) Which check?\nA) Build\nB) Lint\n\nRecommended: B${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich check?\nA｜Build\nB｜Lint (recommended in the original)"],
    ["two line stem", `1) Which check?\nThe window is short.\nA) Build\nB) Lint${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich check?\nThe window is short.\nA｜Build\nB｜Lint"],
    ["bold labels", `1) Which check?\n**A)** Build\n- **B**. Lint${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich check?\nA｜** Build\nB｜Lint"],
    ["adjacent extras", `1) Which check?\n${eight}\nI) Check packaging\n- check the lockfile\nJ) Check secrets\nrotate after the release${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich check?\nA｜Check A\nB｜Check B\nC｜Check C\nD｜Check D\nE｜Check E\nF｜Check F\nG｜Check G\nH｜Check H\nI) Check packaging\n- check the lockfile\nJ) Check secrets\nrotate after the release"],
    ["blank before extra headers", `1) Which check?\n${eight}\n\nI) Check packaging\nJ) Check secrets${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich check?\nA｜Check A\nB｜Check B\nC｜Check C\nD｜Check D\nE｜Check E\nF｜Check F\nG｜Check G\nH｜Check H\nI) Check packaging\nJ) Check secrets"],
    ["stem already multi", `1) Which check? Select all that apply.\nA) Build\nB) Lint${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich check? Select all that apply.\nA｜Build\nB｜Lint"],
    ["stem cap", `1) Which files? Select all that apply. Pick up to 2 files.\nA) One\nB) Two\nC) Three${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich files? Select all that apply. Pick up to 2 files.\nA｜One\nB｜Two\nC｜Three"],
    ["unnumbered", `Which check?\nA) Build\nB) Lint${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich check?\nA｜Build\nB｜Lint"],
    ["fullwidth", `1) Which check?\nＡ　Build the package\nＢ　Leave it${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich check?\nA｜Build the package\nB｜Leave it"],
    ["chinese explanations", `1) 选哪个？\nA) 今晚\n- 先备份\nB) 明早${hint}`, "For checking · Question 1 · Question text, not an answer\n选哪个？\nA｜今晚\n- 先备份\nB｜明早"],
    ["stem fence", ["1) Which check?", "Read this first.", "```", "npm test", "```", "A) Build", "B) Lint", "", "Reply with a letter."].join("\n"), "For checking · Question 1 · Question text, not an answer\nWhich check?\nRead this first.\n```\nnpm test\n```\nA｜Build\nB｜Lint"],
    ["parenthesis option", `1) Which check?\nA) Build (fast)\nB) Lint, then stop${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich check?\nA｜Build (fast)\nB｜Lint, then stop"],
    ["bullet options", `1) Which check?\n- A) Build\n- B) Lint${hint}`, "For checking · Question 1 · Question text, not an answer\nWhich check?\nA｜Build\nB｜Lint"],
    ["second question", `1) Which check?\nA) Build\nB) Lint\n\n2) Continue?\nA) Yes\nB) No${hint}`, "For checking · Question 2 · Question text, not an answer\nContinue?\nA｜Yes\nB｜No", 1],
  ];
  assert.ok(frozen.length >= 20);
  for (const [name, text, expected, index] of frozen) {
    assert.equal(clip(text, index || 0), expected, name);
  }
});
