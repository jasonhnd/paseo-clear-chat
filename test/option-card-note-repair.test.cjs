const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

// Per-question note regressions: reading notes back, typing, ledger scans and shared drafts.
// 1. A whole card may carry a note on one letter answer and Other on another.
// 2. The plugin reads back its own `2B (note)` from chat history.
// 3. Two unbalanced notes must not make the ledger swallow the next question.
// 4. Two clients writing the same draft must not drop or resurrect a saved note.

const two = `1) Where should the data live?
A Server
B File

2) When should we ship?
A Today
B Tomorrow

Reply with a letter for each.`;

const three = `1) Where should the data live?
A Server
B File

2) When should we ship?
A Today
B Tomorrow

3) Who signs it off?
A Me
B You

Reply with a letter for each.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture(t, reply, drafts) {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  const s = h.load("client/option-session.ts");
  if (drafts) s.setAnswerDraftStore({
    read: key => drafts[key],
    write: (key, value) => { drafts[key] = typeof value === "function" ? value(drafts[key]) : value; },
    clear: key => { delete drafts[key]; },
  });
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  t.after(() => { s.abortSendHolds(); s.setOptionSender(null); s.setAnswerDraftStore(null); h.unmount(); h.dispose(); });
  const draw = (props = {}) => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, ...props } });
  const press = id => {
    const control = byId(h, draw(), id);
    assert.ok(control, id);
    assert.notEqual(control.props.disabled, true, id);
    control.props.onPress();
  };
  return { h, s, draw, press };
}

test("a note on one letter answer and Other on another leave together", async t => {
  const { h, s, draw, press } = fixture(t, two);
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push({ agentId, text }); });
  s.choose("a", 0, "B", 10, false);
  s.setNote("a", 0, "先备份", 10);
  s.openCustom("a", 1, 10);
  s.setCustomDraft("a", 1, "file, then check", 10);
  assert.equal(s.confirmCustom("a", 1, 10), "confirmed");

  const message = "1B (先备份) 2C\n\n2C：\nfile, then check";
  assert.equal(s.answerText("a", 10), message, "the whole card has one message");

  const tree = draw();
  const send = byId(h, tree, "option-send");
  assert.ok(send, "the whole-card Send stays available");
  assert.notEqual(send.props.disabled, true, "Send is enabled");
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Sending: Q1 B File (先备份) · Q2 C file, then check");
  assert.equal(byId(h, tree, "option-send-answered"), undefined, "the whole card needs no partial exit");

  press("option-send");
  await sleep(50);
  assert.deepEqual(sent, [{ agentId: "a", text: message }], "one send with the whole answer");
});

test("history restores a letter answer that carries a note", t => {
  const { s } = fixture(t, three);
  s.publishUserMessage("a", 11, "1A 2B (先备份) 3A");
  const session = s.getOptionSessionAt("a", 10);
  assert.deepEqual(session.choices, { 0: "A", 1: "B", 2: "A" }, "every letter comes back");
  assert.deepEqual(session.notes, { 1: "先备份" }, "the note stays on Q2");
  assert.equal(session.readOnly, true, "the card is the recorded answer");
});

test("a mixed header whose note ends in a backslash still restores", t => {
  const { s } = fixture(t, three);
  const message = "1B (C:\\) 2C\n\n2C：\ntext";
  s.publishUserMessage("a", 11, message);
  const session = s.getOptionSessionAt("a", 10);
  assert.deepEqual(session.choices, { 0: "B", 1: "C" }, "both answers come back");
  assert.deepEqual(session.notes, { 0: "C:\\" }, "the backslash is not an escape");
  assert.deepEqual(session.customConfirmed, { 1: "text" }, "the written body comes back");
});

test("two unbalanced notes do not swallow the question after them", t => {
  const modules = createTsModules();
  const ledger = modules.load(require("node:path").join(__dirname, "..", "shared/decision-ledger.ts"));
  const rowsOf = message => ledger.decisionsFromExchange({ replyText: two, messageText: message, at: 2, agentId: "a", title: null, messageId: null })
    .map(row => [row.question, row.letter, row.note]);

  const { s } = fixture(t, two);
  s.choose("a", 0, "B", 10, false);
  s.setNote("a", 0, "先看 (", 10);
  s.choose("a", 1, "A", 10);
  s.setNote("a", 1, "再查 )", 10);
  assert.deepEqual(s.getOptionSessionAt("a", 10).notes, { 0: "先看 (", 1: "再查 )" }, "the field keeps the typed brackets");
  const message = s.answerText("a", 10);
  assert.equal(message, "1B (先看 ﹙) 2A (再查 ﹚)", "an unpaired bracket is written with the small parenthesis");
  assert.deepEqual(rowsOf(message), [[1, "B", "先看 ﹙"], [2, "A", "再查 ﹚"]], "the ledger keeps both questions");

  // Bytes the previous build escaped keep the read main's scan gives them: the priority
  // change is gone, and new messages never need it because their notes have no stray bracket.
  assert.equal(rowsOf("1B (先看 \\() 2A (再查 \\))").length, 1, "old bytes keep the previous read");
});

test("a note one client saved survives another client's question switch", async t => {
  const drafts = {};
  const first = fixture(t, two, drafts);
  const second = fixture(t, two, drafts);
  first.s.choose("a", 0, "B", 10, false);
  first.s.setNote("a", 0, "先备份", 10);
  await sleep(800);
  const key = first.s.answerDraftKey("a", 10);
  assert.equal(drafts[key].notes["0"], "先备份", "the first client saved its note");

  second.s.setActiveQuestion("a", 1, 10);
  await sleep(800);
  assert.equal(drafts[key].notes["0"], "先备份", "a switch on the other client keeps it");
});

test("a cleared note stays cleared when another client saves afterwards", async t => {
  const drafts = {};
  const key = ["a", 10].join("\u0000");
  drafts[key] = { schema: 1, replyText: two, choices: { 0: "B" }, customDrafts: {}, customOpen: {}, notes: { 0: "先备份" }, activeQuestion: 0 };
  const first = fixture(t, two, drafts);
  const second = fixture(t, two, drafts);
  assert.equal(first.s.getOptionSessionAt("a", 10).notes[0], "先备份", "both clients load the note");

  first.s.setNote("a", 0, "", 10);
  await sleep(800);
  assert.equal(drafts[key].notes, undefined, "the clear reached the host draft");

  second.s.setActiveQuestion("a", 1, 10);
  await sleep(800);
  assert.equal(drafts[key].notes, undefined, "the other client does not write it back");
});
