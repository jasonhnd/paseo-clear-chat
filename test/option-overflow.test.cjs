const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { resolve } = require("node:path");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const samples = require("./fixtures/answer-card-samples.json");

const modules = createTsModules();
const { optionLine, parseOptionQuestions } = modules.load(resolve(__dirname, "../shared/option-questions.ts"));
const letters = [..."ABCDEFGH"];
const base = "1) Which check?\n" + letters.map(letter => `${letter}) Check ${letter}`).join("\n");
const hint = "\n\nReply with one letter.";
const extras = "\nI) Check packaging\nJ) Check secrets";
const noteId = "option-extra-letters";
const englishNote = "Also I, J — not shown as buttons. Use Other or reply in the conversation.";

function renderCard(t, source, locale = "en") {
  const h = createToolHarness("web", {
    width: 390,
    locale,
    agents: { a: { status: "idle" } },
    preferences: { textScale: 1.3 },
  });
  t.after(async () => { h.unmount(); await h.dispose(); });
  const session = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  session.publishAssistantReply("a", { at: 10, text: source });
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "popover", compact: true } });
  const all = (id, tree = draw()) => h.nodes(tree, node => node.props.testID === id);
  const one = (id, tree) => all(id, tree)[0];
  return { h, session, draw, all, one };
}

for (const [name, tail, footer = hint] of [
  ["adjacent lines", extras, "\nReply with one letter."],
  ["after a blank line", "\n" + extras],
  ["full-width letters", "\nＩ）Check packaging\nＪ：Check secrets"],
  ["bold labels", "\n**I)** Check packaging\n- **J**. Check secrets"],
]) {
  test(`options after H are listed but not offered (${name})`, t => {
    const reply = base + tail + footer;
    const [question] = parseOptionQuestions(reply).questions;
    assert.deepEqual(question.options.map(option => option.letter), letters);
    assert.equal(question.options[7].text, "Check H");
    assert.deepEqual(question.extraLetters, ["I", "J"]);

    const { h, draw, all, one } = renderCard(t, reply);
    const tree = draw();
    assert.equal(all(noteId, tree).length, 1);
    assert.equal(h.text(one(noteId, tree)), englishNote);
    assert.equal(one(noteId, tree).props.style.fontSize, h.tokens.fs(12));
    assert.equal(one("option-row-H", tree).props.accessibilityLabel, "H: Check H");
    assert.match(h.text(one("option-row-I", tree)), /Other/);
    assert.equal(one("option-row-J", tree), undefined);
  });
}

test("a mention inside H stays in its text, and A through H alone have no overflow field or note", t => {
  const reply = base.replace("Check H", "See the note in I) below") + "\nThere is more about J) later." + hint;
  const set = parseOptionQuestions(reply);
  assert.deepEqual(set, {
    questions: [{
      number: 1,
      title: "Which check?",
      text: "Which check?",
      options: letters.map(letter => ({
        letter,
        text: letter === "H" ? "See the note in I) below\nThere is more about J) later." : `Check ${letter}`,
        recommended: false,
      })),
      multi: false,
    }],
    hint: true,
    recommendedFound: false,
  });
  const { one } = renderCard(t, reply);
  assert.equal(one(noteId), undefined);
});

test("overflow letters are unique, use the existing delimiters, and stay in their own question", t => {
  const reply = base + "\nI Check packaging\n\nＫ、Check secrets\nK: Repeat\nZ\tCheck staging"
    + "\n\n2) Continue?\nA) Yes\nB) No" + hint;
  const [first, second] = parseOptionQuestions(reply).questions;
  assert.deepEqual(first.extraLetters, ["I", "K", "Z"]);
  assert.equal(second.extraLetters, undefined);
  const { h, one } = renderCard(t, reply);
  assert.match(h.text(one(noteId)), /^Also I, K, Z — /);
  one("option-question-1").props.onPress();
  assert.equal(one(noteId), undefined);
});

test("overflow option lines keep their original text on their own question", () => {
  const reply = base + extras + "\n\n2) Continue?\nA) Yes\nB) No" + hint;
  const [first, second] = parseOptionQuestions(reply).questions;
  assert.deepEqual(first.extraOptionLines, ["I) Check packaging", "J) Check secrets"]);
  assert.deepEqual(first.extraLetters, ["I", "J"]);
  assert.equal(second.extraOptionLines, undefined);
  const [only] = parseOptionQuestions(base + hint).questions;
  assert.equal(only.extraOptionLines, undefined);
});

test("explanation lines under an after-H option stay attached to that option and its question", () => {
  const reply = base
    + "\nI) Check packaging\n- check the lockfile\n- check the bundle size"
    + "\nJ) Check secrets\nrotate after the release"
    + "\n\n2) Continue?\nA) Yes\nB) No" + hint;
  const [first, second] = parseOptionQuestions(reply).questions;
  assert.deepEqual(first.extraOptionLines, [
    "I) Check packaging\n- check the lockfile\n- check the bundle size",
    "J) Check secrets\nrotate after the release",
  ]);
  assert.deepEqual(first.extraLetters, ["I", "J"]);
  assert.deepEqual(first.options.map(option => option.text), letters.map(letter => `Check ${letter}`));
  assert.equal(second.extraOptionLines, undefined);
  assert.deepEqual(second.options.map(option => option.text), ["Yes", "No"]);
});

test("a blank line still ends an after-H explanation, as it does for A through H", () => {
  const [question] = parseOptionQuestions(base + "\nI) Check packaging\n- kept\n\n- trailing instruction" + hint).questions;
  assert.deepEqual(question.extraOptionLines, ["I) Check packaging\n- kept"]);
});

test("overflow cannot qualify a reply or turn a recommendation for I into one for H", () => {
  assert.equal(parseOptionQuestions(base + extras), null);
  assert.equal(parseOptionQuestions(base + "\nI) Check packaging (recommended)"), null);
  const set = parseOptionQuestions(base + extras + "\nI recommend A");
  assert.equal(set.hint, false);
  assert.equal(set.recommendedFound, true);
  assert.equal(set.questions[0].options[0].recommended, true);
  assert.deepEqual(set.questions[0].extraLetters, ["I", "J"]);
  assert.equal(optionLine("I) Check packaging"), null);
});

test("overflow leaves the blank-line boundary for trailing instructions intact", () => {
  const instruction = "\nSelect all that apply.";
  const [adjacent] = parseOptionQuestions(base + extras + instruction + hint).questions;
  const [separated] = parseOptionQuestions(base + "\n" + extras + instruction + hint).questions;
  assert.equal(adjacent.options[7].text, "Check H");
  assert.equal(adjacent.multi, false);
  assert.equal(separated.multi, true);
});

test("keyboard and send behavior stay unchanged and the ledger records only H's text", async t => {
  const reply = base + extras + hint;
  const { one, session } = renderCard(t, reply);
  const key = key => {
    let handled = false;
    one("option-card").props.onKeyDown({
      key, target: { getAttribute: () => null, closest: () => null }, nativeEvent: {},
      preventDefault() { handled = true; }, stopPropagation() {},
    });
    return handled;
  };
  assert.equal(key("j"), false);
  assert.equal(key("i"), true);
  assert.ok(one("option-custom-input"), "I still opens Other");
  assert.equal(key("h"), true);

  const sent = [];
  session.setOptionSender(async (_agent, answer) => sent.push(answer));
  one("option-send").props.onPress();
  await new Promise(setImmediate);
  assert.deepEqual(sent, ["1H"]);
  const { decisionsFromExchange } = modules.load(resolve(__dirname, "../shared/decision-ledger.ts"));
  const rows = decisionsFromExchange({ replyText: reply, messageText: sent[0], at: 20, agentId: "a", title: null, messageId: null });
  assert.deepEqual(rows.map(row => [row.letter, row.optionText]), [["H", "Check H"]]);
});

for (const [locale, note] of [
  ["zh-CN", "选项 I、J 没有按钮。可选「自己写」，或直接在对话中回复。"],
  ["ja", "I、J の選択肢にはボタンがありません。「自分で書く」を使うか、会話で返信してください。"],
]) {
  test(`the overflow note uses the ${locale} card copy`, t => {
    const { h, one } = renderCard(t, base + extras + hint, locale);
    assert.equal(h.text(one(noteId)), note);
  });
}

test("existing reply fixtures keep their full parse and display text apart from stem fences", () => {
  // Keep the original hashes for the parse and prose. The new stem code blocks are
  // tested in the card renderer rather than treated as a change to the old prose.
  const before = {
    t1: "c671532a7438395a119024576995efca127a8837ebf916aa8eda9e3990ded1dc",
    t6: "7cc987e62245e4b4e5161135c698e91ddc55fe0e073e77e10d8737e33c1919cc",
    t9: "4a498fb1fc0d8691c39f5470da8d9bbbc47b108ddcca2694e2be4f61a07f5158",
    t10: "b416f305a89358c15ed5dd710ad470f39fa22209355892cd1234944d46eca01d",
  };
  for (const sample of samples) {
    const display = [];
    const set = parseOptionQuestions(sample.text, (_question, entry) => display.push(entry));
    const prose = display.map(({ question, options }) => ({
      question: question.filter(part => part.kind !== "code").map(part => part.text).join("\n").trim(),
      options: Object.fromEntries(Object.entries(options).map(([letter, parts]) => [letter, parts.map(part => part.text).join("\n")])),
    }));
    const hash = createHash("sha256").update(JSON.stringify({ set, display: prose })).digest("hex");
    assert.equal(hash, before[sample.name], sample.name);
  }
});

test("a blank line before an after-H option still keeps that option's explanation lines", () => {
  const reply = base
    + "\n\nI) Check packaging\n- check the lockfile\n- check the bundle size"
    + "\n\nJ) Check secrets\nrotate after the release"
    + "\n\n2) Continue?\nA) Yes\nB) No" + hint;
  const [first, second] = parseOptionQuestions(reply).questions;
  assert.deepEqual(first.extraOptionLines, [
    "I) Check packaging\n- check the lockfile\n- check the bundle size",
    "J) Check secrets\nrotate after the release",
  ]);
  assert.deepEqual(first.options.map(option => option.text), letters.map(letter => `Check ${letter}`));
  assert.equal(second.extraOptionLines, undefined);
  assert.deepEqual(second.options.map(option => option.text), ["Yes", "No"]);
});

test("a fenced block under an after-H option is kept in reply order", () => {
  const reply = [
    base,
    "I) Check packaging",
    "```ts",
    "const a = 1",
    "```",
    "- after fence",
    "J) Check secrets",
    "~~~",
    "token = 1",
    "~~~",
  ].join("\n") + hint;
  const [question] = parseOptionQuestions(reply).questions;
  assert.deepEqual(question.extraOptionLines, [
    "I) Check packaging\n```\nconst a = 1\n```\n- after fence",
    "J) Check secrets\n```\ntoken = 1\n```",
  ]);
  assert.deepEqual(question.options.map(option => option.text), letters.map(letter => `Check ${letter}`));
});

test("an indented fence in the blank before an after-H option stays on H", () => {
  const reply = base + "\n\n   ```\n   const a = 1\n   ```\nI) Check packaging" + hint;
  const display = [];
  const set = parseOptionQuestions(reply, (_question, entry) => display.push(entry));
  assert.deepEqual(set.questions[0].extraOptionLines, ["I) Check packaging"]);
  assert.ok(display[0].options.H.some(part => part.kind === "code" && part.text === "const a = 1"));
});

test("a multiple prompt after a blank before the extra options is not an explanation", () => {
  const reply = base + "\n\nI) Check packaging\n- 检查锁文件\nJ) Check secrets\nSelect all that apply." + hint;
  const [question] = parseOptionQuestions(reply).questions;
  assert.equal(question.multi, true);
  assert.equal(question.options[7].text, "Check H");
  assert.deepEqual(question.extraOptionLines, [
    "I) Check packaging\n- 检查锁文件",
    "J) Check secrets",
  ]);
  assert.equal(question.extraOptionLines.join("\n").includes("Select all that apply."), false);
});

test("a choice cap after a blank before the extra options still caps the question", () => {
  const reply = base + "\n\nI) Check packaging\n- kept\nPick up to 2 files." + hint;
  const [question] = parseOptionQuestions(reply).questions;
  assert.equal(question.maxChoices, 2);
  assert.equal(question.multi, false);
  assert.deepEqual(question.extraOptionLines, ["I) Check packaging\n- kept"]);
});
