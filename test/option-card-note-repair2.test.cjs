const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { join } = require("node:path");

// Per-question notes: input stays as typed, send-time normalization, scan priority, replay.
// 1. The note input keeps what the reader types; the message and the draft carry the
//    half-width brackets converted to full-width ones.
// 2. A note that looks like the old `\(` escape stays one answer: the old priority is back.
// 3. A note edit that reached the host is consumed, so switching questions cannot replay it.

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
  return { h, s, draw };
}

function typeNote(f, text) {
  for (let i = 1; i <= text.length; i += 1) {
    const input = byId(f.h, f.draw(), "option-note-input");
    assert.ok(input, "the note input is open");
    input.props.onChangeText(text.slice(0, i));
  }
}

test("the note input keeps the brackets the reader types and the message converts them", t => {
  const f = fixture(t, two);
  const { h, s, draw } = f;
  s.choose("a", 0, "B", 10, false);
  byId(h, draw(), "option-note-add").props.onPress();
  typeNote(f, "ref(a)");
  byId(h, draw(), "option-note-input").props.onBlur();
  assert.equal(s.getOptionSessionAt("a", 10).notes[0], "ref(a)", "the input keeps the typed text");
  assert.equal(h.text(byId(h, draw(), "option-note-text")), "ref(a)", "the card shows the typed text");

  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push({ agentId, text }); });
  s.choose("a", 1, "A", 10);
  assert.equal(s.answerText("a", 10), "1B (ref（a）) 2A", "the message carries full-width pairs");
  byId(h, draw(), "option-send").props.onPress();
  return sleep(50).then(() => {
    assert.deepEqual(sent, [{ agentId: "a", text: "1B (ref（a）) 2A" }]);
  });
});

test("typing a trailing space keeps it in the input", t => {
  const f = fixture(t, two);
  const { h, s, draw } = f;
  s.choose("a", 0, "B", 10, false);
  byId(h, draw(), "option-note-add").props.onPress();
  typeNote(f, "check logs ");
  assert.equal(s.getOptionSessionAt("a", 10).notes[0], "check logs ", "a space being typed is not trimmed away");
});

test("a note that looks like an old escape does not add a second decision", async t => {
  const modules = createTsModules();
  const ledger = modules.load(join(__dirname, "..", "shared/decision-ledger.ts"));
  const rowsOf = message => ledger.decisionsFromExchange({ replyText: two, messageText: message, at: 2, agentId: "a", title: null, messageId: null })
    .map(row => [row.question, row.letter, row.note]);

  const { s } = fixture(t, two);
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push(text); });
  s.choose("a", 0, "A", 10, false);
  s.setNote("a", 0, "see \\() 2B (ok \\)", 10);
  await s.sendPartialAnswer("a", 10);
  const message = sent[0];
  assert.equal(message, "1A (see \\（） 2B （ok \\）)", "half-width brackets in the note are converted");
  assert.deepEqual(rowsOf(message), [[1, "A", "see \\（） 2B （ok \\）"]], "the ledger keeps one question");

  // Bytes the previous build wrote for the same words must still be one decision.
  assert.deepEqual(rowsOf("1A (see \\() 2B (ok \\))"), [[1, "A", "see \\() 2B (ok \\)"]], "old bytes stay one decision");
});

test("a literal backslash before a converted bracket reads back in a mixed message", t => {
  const { s } = fixture(t, three);
  s.publishUserMessage("a", 11, "1A (see \\（） keep) 2C\n\n2C：\ntext");
  const session = s.getOptionSessionAt("a", 10);
  assert.deepEqual(session.choices, { 0: "A", 1: "C" }, "both answers come back");
  assert.deepEqual(session.notes, { 0: "see \\（） keep" }, "the note comes back");
});

test("a saved note is not replayed by a later question switch", async t => {
  const drafts = {};
  const first = fixture(t, two, drafts);
  first.s.choose("a", 0, "B", 10, false);
  first.s.setNote("a", 0, "先备份", 10);
  await sleep(800);
  const key = first.s.answerDraftKey("a", 10);
  assert.equal(drafts[key].notes["0"], "先备份");

  // The other client reads that draft, clears the note and saves it.
  const second = fixture(t, two, drafts);
  assert.equal(second.s.getOptionSessionAt("a", 10).notes[0], "先备份", "the second client reads it");
  second.s.setNote("a", 0, "", 10);
  await sleep(800);
  assert.equal(drafts[key].notes, undefined, "the clear reached the host");

  // The first client edited that note earlier; a switch must not write the old value back.
  first.s.setActiveQuestion("a", 1, 10);
  await sleep(800);
  assert.equal(drafts[key].notes, undefined, "a switch only writes what the host holds");
});

test("a saved clear is not replayed by a later question switch", async t => {
  const drafts = {};
  const key = ["a", 10].join("\u0000");
  drafts[key] = { schema: 1, replyText: two, choices: { 0: "B" }, customDrafts: {}, customOpen: {}, notes: { 0: "先备份" }, activeQuestion: 0 };
  const first = fixture(t, two, drafts);
  const second = fixture(t, two, drafts);
  first.s.setNote("a", 0, "", 10);
  await sleep(800);
  assert.equal(drafts[key].notes, undefined);

  second.s.setNote("a", 0, "新的", 10);
  await sleep(800);
  assert.equal(drafts[key].notes["0"], "新的", "the second client saved its own note");

  first.s.setActiveQuestion("a", 1, 10);
  await sleep(800);
  assert.equal(drafts[key].notes["0"], "新的", "the first client does not delete it again");
});
