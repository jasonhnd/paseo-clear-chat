const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// One row per line in the state table at the top of client/option-session.ts.
const reply = "1) First?\nA One\nB Two\n\n2) Second?\nA One\nB Two\n\nReply: A";
const otherReply = "1) Which env?\nA Staging\nB Production\n\nReply: A";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture(t, drafts = {}, preferences = { showAnswerCard: true, sendHold: true }) {
  const h = createToolHarness("web", { locale: "en", agents: { a: { status: "idle" } }, preferences });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  s.setAnswerDraftStore({
    read: key => drafts[key],
    write: (key, value) => { drafts[key] = value; },
    clear: key => { delete drafts[key]; },
  });
  return { h, s, drafts, Card: h.load("client/components/option-card.tsx").OptionCard };
}

function reloadFixture(t, drafts, timeoutMs) {
  const f = fixture(t, drafts);
  if (timeoutMs !== undefined) f.s.__setRestoredSendTimeoutForTests(timeoutMs);
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  return { f, draftStore: drafts };
}

const shape = (s, at = 10) => {
  const value = s.getOptionSessionAt("a", at);
  return value && {
    sendState: value.sendState,
    readOnly: value.readOnly,
    sending: value.sending,
    holdUntil: value.holdUntil,
    interrupted: value.interruptedSend,
    unconfirmed: value.sendUnconfirmed === true,
    answeredText: value.answeredText,
    answerAt: value.answerAt,
    choices: value.choices,
    followupStatus: value.followupStatus,
    ignoredAnswerTimes: value.ignoredAnswerTimes,
  };
};

const rows = [];

rows.push(["1. idle + ordinary chat message", async t => {
  const f = fixture(t);
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.publishUserMessage("a", 11, "let me think about it");
  const after = shape(f.s);
  assert.equal(after.readOnly, true);
  assert.equal(after.answeredText, "let me think about it");
  assert.equal(after.followupStatus, "ended");
}]);

rows.push(["2. undone + reload", async t => {
  const drafts = {};
  const first = fixture(t, drafts);
  first.s.publishAssistantReply("a", { at: 10, text: reply });
  first.s.choose("a", 0, "A");
  first.s.choose("a", 1, "B");
  assert.equal(first.s.startSendHold("a", 10, 60_000), true);
  first.s.publishUserMessage("a", 11, "hold on");
  assert.equal(first.s.cancelSendHold("a", 10), true);
  await sleep(20);
  first.h.dispose();
  first.h.unmount();

  const second = reloadFixture(t, drafts).f;
  const after = shape(second.s);
  assert.equal(after.sendState, "idle");
  assert.equal(after.interrupted, false);
  assert.deepEqual(after.ignoredAnswerTimes, [11]);
  assert.deepEqual(after.choices, { 0: "A", 1: "B" });
}]);

rows.push(["3. undone + a message after Undo", async t => {
  const f = fixture(t);
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.choose("a", 0, "A");
  f.s.choose("a", 1, "B");
  assert.equal(f.s.startSendHold("a", 10, 60_000), true);
  f.s.publishUserMessage("a", 11, "hold on");
  assert.equal(f.s.cancelSendHold("a", 10), true);
  f.s.publishUserMessage("a", 12, "another thought after undo");
  const after = shape(f.s);
  assert.equal(after.readOnly, true);
  assert.equal(after.answeredText, "another thought after undo");
  assert.notEqual(after.answeredText, "hold on");
}]);

rows.push(["4. idle (unconfirmed) + a different typed answer", async t => {
  const drafts = {};
  const first = fixture(t, drafts);
  first.s.setOptionSender(async () => { await sleep(300); });
  first.s.publishAssistantReply("a", { at: 10, text: reply });
  first.s.choose("a", 0, "A");
  first.s.choose("a", 1, "B");
  assert.equal(first.s.startSendHold("a", 10, 20), true);
  await sleep(60);
  first.h.dispose();
  first.h.unmount();

  const second = reloadFixture(t, drafts, 200).f;
  await sleep(260);
  assert.equal(shape(second.s).unconfirmed, true);
  second.s.publishUserMessage("a", 12, "2A 1B");
  const after = shape(second.s);
  assert.equal(after.answeredText, "2A 1B");
  assert.deepEqual(after.choices, { 0: "B", 1: "A" });
  assert.equal(after.readOnly, true);
  assert.equal(after.unconfirmed, false);
}]);

rows.push(["5. holding + the same text in chat", async t => {
  const f = fixture(t);
  const sent = [];
  f.s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.choose("a", 0, "A");
  f.s.choose("a", 1, "B");
  assert.equal(f.s.startSendHold("a", 10, 120), true);
  f.s.publishUserMessage("a", 11, "1A 2B");
  await sleep(320);
  const after = shape(f.s);
  assert.deepEqual(sent, []);
  assert.equal(after.sendState, "sent");
  assert.equal(after.answeredText, "1A 2B");
  assert.equal(after.answerAt, 11);
}]);

rows.push(["6. holding + a different typed answer", async t => {
  const f = fixture(t);
  const sent = [];
  f.s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.choose("a", 0, "A");
  f.s.choose("a", 1, "B");
  assert.equal(f.s.startSendHold("a", 10, 120), true);
  f.s.publishUserMessage("a", 11, "2A 1B");
  await sleep(320);
  const after = shape(f.s);
  assert.deepEqual(sent, [["a", "1A 2B"]]);
  assert.equal(after.answeredText, "1A 2B");
  assert.equal(after.sendState, "sent");
}]);

rows.push(["7. live sending + abort", async t => {
  const f = fixture(t);
  let release;
  f.s.setOptionSender(() => new Promise(resolve => { release = resolve; }));
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.choose("a", 0, "A");
  f.s.choose("a", 1, "B");
  void f.s.sendAnswer("a", 10);
  await sleep(50);
  assert.equal(shape(f.s).sendState, "sending");
  f.s.abortSendHolds();
  const after = shape(f.s);
  assert.equal(after.sendState, "sending");
  assert.equal(after.sending, false);
  release();
}]);

rows.push(["8. restored checking + abort", async t => {
  const drafts = {};
  const first = fixture(t, drafts);
  first.s.setOptionSender(async () => { await sleep(900); });
  first.s.publishAssistantReply("a", { at: 10, text: reply });
  first.s.choose("a", 0, "A");
  first.s.choose("a", 1, "B");
  assert.equal(first.s.startSendHold("a", 10, 20), true);
  await sleep(60);
  first.h.dispose();
  first.h.unmount();

  const second = reloadFixture(t, drafts, 200).f;
  assert.equal(shape(second.s).sendState, "sending");
  second.s.abortSendHolds();
  await sleep(300);
  const after = shape(second.s);
  assert.equal(after.sendState, "sending", "the teardown leaves the restore to the next load");
  assert.equal(after.unconfirmed, false);
}]);

rows.push(["9. holding + turning the hold setting off", async t => {
  const f = fixture(t, {}, { showAnswerCard: true, sendHold: true });
  const sent = [];
  f.s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.choose("a", 0, "A");
  f.s.choose("a", 1, "B");
  assert.equal(f.s.startSendHold("a", 10, 120), true);
  const preferences = f.h.load("client/preferences.ts");
  await preferences.updateEnhancerPreferences({ sendHold: false });
  await sleep(350);
  assert.deepEqual(sent, [["a", "1A 2B"]]);
}]);

rows.push(["10. sent + missing record falls back to the timeline", async t => {
  const drafts = {};
  const first = fixture(t, drafts);
  first.s.setOptionSender(async (agentId, text) => {
    first.s.publishUserMessage(agentId, Date.now(), text);
    await sleep(10);
  });
  first.s.publishAssistantReply("a", { at: 10, text: reply });
  first.s.choose("a", 0, "A");
  first.s.choose("a", 1, "B");
  await first.s.sendAnswer("a", 10);
  await sleep(30);
  const key = first.s.answerDraftKey("a", 10);
  assert.ok(drafts[key].sentAnswer);
  delete drafts[key];
  first.h.dispose();
  first.h.unmount();

  const second = reloadFixture(t, drafts).f;
  second.s.publishUserMessage("a", 11, "hold on");
  second.s.publishUserMessage("a", Date.now(), "1A 2B");
  const after = shape(second.s);
  assert.equal(after.answeredText, "hold on", "without a record the first user message is used");
  assert.equal(after.sendState, "idle");
}]);

rows.push(["11. a new assistant reply during holding leaves both cards independent", async t => {
  const f = fixture(t);
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.choose("a", 0, "A");
  f.s.choose("a", 1, "B");
  assert.equal(f.s.startSendHold("a", 10, 60_000), true);
  f.s.publishAssistantReply("a", { at: 20, text: otherReply });
  assert.equal(shape(f.s, 10).sendState, "holding");
  assert.equal(shape(f.s, 20).sendState, "idle");
  assert.equal(shape(f.s, 20).readOnly, false);
}]);

rows.push(["12. a live send that never resolves shows the check row but stays locked", async t => {
  const f = fixture(t);
  f.s.__setRestoredSendTimeoutForTests(50);
  let release;
  f.s.setOptionSender(() => new Promise(resolve => { release = resolve; }));
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.choose("a", 0, "A");
  f.s.choose("a", 1, "B");
  void f.s.sendAnswer("a", 10);
  await sleep(20);
  assert.equal(shape(f.s).sendState, "sending");
  await sleep(60);
  const waiting = f.s.getOptionSessionAt("a", 10);
  assert.equal(waiting.sendState, "sending", "the card stays locked while it can still settle");
  assert.equal(waiting.sending, true);
  assert.equal(waiting.liveSendCheck, "timedOut");
  release();
  await sleep(20);
  assert.equal(shape(f.s).sendState, "sent", "a late host success still settles it");
}]);

rows.push(["13. cancel always enters undone, never idle", async t => {
  const f = fixture(t);
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.choose("a", 0, "A");
  f.s.choose("a", 1, "B");
  assert.equal(f.s.startSendHold("a", 10, 60_000), true);
  assert.equal(f.s.cancelSendHold("a", 10), true);
  assert.equal(shape(f.s).sendState, "undone");
  assert.equal(f.s.cancelSendHold("a", 10), false);
  assert.equal(shape(f.s).sendState, "undone");
}]);

for (const [name, run] of rows) test(`state table: ${name}`, run);
