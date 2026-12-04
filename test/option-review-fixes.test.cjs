const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { join, resolve } = require("node:path");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const ledger = tsModules.load(join(repositoryRoot, "shared/decision-ledger.ts"));
const questions = tsModules.load(join(repositoryRoot, "shared/option-questions.ts"));

const plainReply = `1) Which checks should run before the release?
A Build
B Lint
C Tests

2) Ship now?
A Yes
B No

Reply with a letter for each.`;

const threeReply = `1) Which storage?
A Server
B File

2) Which region?
A Tokyo
B Osaka

3) Ship now?
A Yes
B No

Reply with a letter for each.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms));

function fixture(t) {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  return { h, s, Card };
}

function cardChoices(s, text, reply = plainReply) {
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.publishUserMessage("a", 11, text);
  return s.getOptionSessionAt("a", 10);
}

test("a hand-typed answer split across lines restores every question", t => {
  const { s } = fixture(t);
  const card = cardChoices(s, "1A\n2B");
  assert.equal(card.readOnly, true);
  assert.deepEqual(card.choices, { 0: "A", 1: "B" });
  const crlf = fixture(t);
  assert.deepEqual(cardChoices(crlf.s, "1A\r\n2B").choices, { 0: "A", 1: "B" });
});

test("a comma before the next question number restores both questions", t => {
  const { s } = fixture(t);
  assert.deepEqual(cardChoices(s, "1A, 2B").choices, { 0: "A", 1: "B" });
  const tight = fixture(t);
  assert.deepEqual(cardChoices(tight.s, "1A,2B").choices, { 0: "A", 1: "B" });
  const prose = fixture(t);
  const cost = cardChoices(prose.s, "1A, Cost matters");
  assert.equal(cost.choices[0], undefined);
  assert.equal(cost.choices[1], undefined);
  const tightProse = fixture(t);
  assert.equal(cardChoices(tightProse.s, "1A,Cs").choices[0], undefined);
});

test("a comma before a word is a note, not a second letter", t => {
  const rows = ledger.decisionsFromExchange({ replyText: plainReply, messageText: "1A, B is better", at: 1, agentId: "a", title: null, messageId: null });
  assert.deepEqual(rows.map(row => [row.question, row.letter, row.letters ?? null, row.note]), [[1, "A", null, "B is better"]]);
  const { s } = fixture(t);
  const card = cardChoices(s, "1A, B is better");
  assert.equal(card.choices[0], undefined);
  assert.equal(card.choices[1], undefined);
  assert.notEqual(card.multi[0], true);
  const other = ledger.decisionsFromExchange({ replyText: plainReply, messageText: "1A, D and E", at: 1, agentId: "a", title: null, messageId: null });
  assert.deepEqual(other.map(row => [row.letter, row.note]), [["A", "D and E"]]);
});

test("a blank restored written answer is not counted, listed or frozen", async t => {
  const drafts = {};
  const { h, s, Card } = fixture(t);
  const key = s.answerDraftKey("a", 10);
  drafts[key] = {
    schema: 1,
    choices: { 0: "A", 1: "C" },
    customDrafts: { 1: "   " },
    customOpen: { 1: true },
    activeQuestion: 1,
  };
  s.setAnswerDraftStore({ read: k => drafts[k], write: (k, value) => { drafts[k] = value; }, clear: k => { delete drafts[k]; } });
  s.publishAssistantReply("a", { at: 10, text: threeReply });
  const card = s.getOptionSessionAt("a", 10);
  assert.equal(card.choices[1], undefined, "a blank written answer is not a choice");
  assert.equal(card.customConfirmed[1], undefined);
  assert.equal(s.answeredQuestionCount("a", 10), 1);
  assert.equal(s.partialAnswerText("a"), "1A");
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  assert.equal(h.text(byId(h, tree, "option-send-answered")), "Send answered (1/3)");
  const note = h.text(byId(h, tree, "option-partial-note"));
  assert.match(note, /Q2/);
  assert.match(note, /Q3/);
  assert.equal(s.startPartialSendHold("a", 10, 20), true);
  assert.deepEqual(s.getOptionSessionAt("a", 10).sentChoices, { 0: "A" });
  await sleep(30);
});

test("a written answer that already contains a backslash colon round-trips unchanged", () => {
  const set = questions.parseOptionQuestions(threeReply);
  const original = "x\n\n2C\\：\nkeep";
  const partial = questions.formatPartialAnswers(set, { 0: { letter: "C", content: original } });
  assert.equal(ledger.parseAnswerText(partial).parts[0].custom, original);
  const history = tsModules.load(join(repositoryRoot, "client/option-custom-history.ts"));
  const { parseOptionQuestions } = tsModules.load(join(repositoryRoot, "client/option-questions.ts"));
  const parsedSet = parseOptionQuestions(`${threeReply}`);
  assert.equal(history.parseCustomAnswerHistory(parsedSet, partial)[0].content, original);
  const rows = ledger.decisionsFromExchange({ replyText: threeReply, messageText: partial, at: 1, agentId: "a", title: null, messageId: null });
  assert.equal(rows[0].optionText, original);

  const fullOriginal = "keep 2C\\： please";
  const full = questions.formatPartialAnswers(set, {
    0: { letter: "C", content: fullOriginal },
    1: { letter: "A" },
  });
  assert.equal(ledger.parseAnswerText(full).parts[0].custom, fullOriginal);
  assert.equal(history.parseCustomAnswerHistory(parsedSet, full)[0].content, fullOriginal);
});

test("replaying a partial written answer keeps the option note", t => {
  const { s } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: threeReply });
  s.publishUserMessage("a", 11, "1B (cheap) 2C\n\n2C：\nOsaka or Kyoto");
  const card = s.getOptionSessionAt("a", 10);
  assert.equal(card.choices[0], "B");
  assert.equal(card.notes[0], "cheap");
  assert.equal(card.customConfirmed[1], "Osaka or Kyoto");
});

test("a repeated arrow key still moves the highlight", t => {
  const { h, s, Card } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: plainReply });
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  const prevented = [];
  byId(h, tree, "option-card").props.onKeyDown({
    key: "ArrowDown",
    repeat: true,
    target: {
      closest: selector => String(selector).includes("option-row") ? {} : null,
      getAttribute: name => name === "data-testid" ? "option-row-A" : null,
      isContentEditable: false,
    },
    nativeEvent: {},
    preventDefault() { prevented.push(true); },
    stopPropagation() {},
  });
  assert.equal(prevented.length, 1, "a repeated arrow still claims the key");
  assert.equal(s.getOptionSessionAt("a", 10).cursor[0], 1);
});

test("comma prose is one letter plus its note", () => {
  const rows = ledger.decisionsFromExchange({ replyText: plainReply, messageText: "1A, Cost matters", at: 1, agentId: "a", title: null, messageId: null });
  assert.deepEqual(rows.map(row => [row.question, row.letter, row.note]), [[1, "A", "Cost matters"]]);
});

test("a sent multiple answer still shows every letter on the reloaded card", async t => {
  const drafts = {};
  const first = fixture(t);
  first.s.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  first.s.setOptionSender(async () => {});
  first.s.publishAssistantReply("a", { at: 10, text: plainReply });
  first.s.toggleMulti("a", 0, 10);
  first.s.choose("a", 0, "A", 10);
  first.s.choose("a", 0, "C", 10);
  first.s.toggleMulti("a", 1, 10);
  first.s.choose("a", 1, "A", 10);
  first.s.choose("a", 1, "B", 10);
  assert.equal(first.s.answerText("a"), "1A,C 2A,B");
  await first.s.sendAnswer("a", 10);
  await sleep(50);
  first.h.unmount();
  first.h.dispose();

  const { h, s, Card } = fixture(t);
  s.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  s.publishAssistantReply("a", { at: 10, text: plainReply });
  const session = s.getOptionSessionAt("a", 10);
  assert.deepEqual(session.choices, { 0: "A,C", 1: "A,B" });
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  assert.equal(byId(h, tree, "option-row-A").props.accessibilityState.checked, true);
  assert.equal(byId(h, tree, "option-row-C").props.accessibilityState.checked, true);
  assert.equal(h.text(byId(h, tree, "option-check-A")), "☑");
  assert.equal(h.text(byId(h, tree, "option-check-C")), "☑");
  byId(h, tree, "option-question-1").props.onPress();
  const next = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  assert.equal(byId(h, next, "option-row-A").props.accessibilityState.checked, true);
  assert.equal(byId(h, next, "option-row-B").props.accessibilityState.checked, true);
});
