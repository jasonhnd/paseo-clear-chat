const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// One row per line in the state table at the top of client/option-session.ts.
// Rule 19 (a live send that never returns) is exercised by row 12, and the queue
// transitions of rule 21 live in answer-queue.test.cjs.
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

rows.push(["20. cancel always enters undone, never idle", async t => {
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

const emptyPage = () => ({ agentId: "a", epoch: "e1", window: { minSeq: 0, maxSeq: 8, nextSeq: 9 }, entries: [], hasOlder: false, hasNewer: false });

rows.push(["13. a send records and persists the newest host number", async t => {
  const drafts = {};
  const f = fixture(t, drafts);
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.choose("a", 0, "A"); f.s.choose("a", 1, "B");
  f.s.noteTimelineWindow("a", "e1", 42);
  f.s.setOptionSender(() => new Promise(() => {}), false, () => ({ id: "a", timeline: { refetch: async () => emptyPage() } }));
  void f.s.sendAnswer("a", 10);
  await sleep(30);
  const card = f.s.getOptionSessionAt("a", 10);
  assert.equal(card.sendBaselineSeq, 42);
  assert.equal(card.sendBaselineEpoch, "e1");
  assert.equal(drafts[f.s.answerDraftKey("a", 10)].pendingSendSeq, 42, "the number is in the draft");
  assert.equal(drafts[f.s.answerDraftKey("a", 10)].pendingSendEpoch, "e1");
}]);

rows.push(["14. Check now ignores an older same-text row even when its time was restamped", async t => {
  const f = fixture(t);
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.choose("a", 0, "A"); f.s.choose("a", 1, "B");
  const stamped = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const handle = { id: "a", timeline: { refetch: async () => ({ ...emptyPage(), entries: [
    { timestamp: stamped, seqStart: 3, seqEnd: 3, item: { type: "user_message", text: "1A 2B" } },
  ] }) } };
  f.s.noteTimelineWindow("a", "e1", 8);
  f.s.setOptionSender(() => new Promise(() => {}), false, () => handle);
  f.s.__setRestoredSendTimeoutForTests(50);
  void f.s.sendAnswer("a", 10);
  await sleep(60);
  await f.s.checkStuckLiveSend("a", 10);
  await sleep(20);
  const card = f.s.getOptionSessionAt("a", 10);
  assert.equal(card.sendState, "sending", "the old row is not this send's echo");
  assert.equal(card.liveSendCheck, "missed");
  assert.equal(card.answeredText, null);
}]);

rows.push(["15. a late success persists its confirmed notice", async t => {
  const drafts = {};
  const f = fixture(t, drafts);
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.choose("a", 0, "A"); f.s.choose("a", 1, "B");
  let release;
  f.s.noteTimelineWindow("a", "e1", 8);
  f.s.setOptionSender(() => new Promise(resolve => { release = resolve; }), false, () => ({ id: "a", timeline: { refetch: async () => emptyPage() } }));
  f.s.__setRestoredSendTimeoutForTests(50);
  void f.s.sendAnswer("a", 10);
  await sleep(60);
  await f.s.checkStuckLiveSend("a", 10);
  await sleep(20);
  assert.equal(f.s.releaseStuckLiveSend("a", 10), true);
  f.s.choose("a", 0, "B");
  release();
  await sleep(30);
  const card = f.s.getOptionSessionAt("a", 10);
  assert.equal(card.lateSendNotice, true);
  assert.equal(card.sendUnconfirmed, false);
  assert.equal(drafts[f.s.answerDraftKey("a", 10)].lateSendNotice, true, "the notice survives a reload");
  assert.equal(drafts[f.s.answerDraftKey("a", 10)].sendUnconfirmed, undefined);
  assert.equal(drafts[f.s.answerDraftKey("a", 10)].lastConfirmedText, "1A 2B");
}]);

rows.push(["16. a reload keeps the send's number with the restored send", async t => {
  const drafts = {};
  const first = fixture(t, drafts);
  first.s.publishAssistantReply("a", { at: 10, text: reply });
  first.s.choose("a", 0, "A"); first.s.choose("a", 1, "B");
  first.s.noteTimelineWindow("a", "e1", 42);
  first.s.setOptionSender(() => new Promise(() => {}), false, () => ({ id: "a", timeline: { refetch: async () => emptyPage() } }));
  void first.s.sendAnswer("a", 10);
  await sleep(30);
  first.h.dispose(); first.h.unmount();

  const second = reloadFixture(t, drafts).f;
  const card = second.s.getOptionSessionAt("a", 10);
  assert.equal(card.sendState, "sending");
  assert.equal(card.restoredSendCheck, true);
  assert.equal(card.sendBaselineSeq, 42);
  assert.equal(card.sendBaselineEpoch, "e1");
}]);

rows.push(["17. a host rejection after the window clears the check row", async t => {
  const f = fixture(t);
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.choose("a", 0, "A"); f.s.choose("a", 1, "B");
  let reject;
  f.s.noteTimelineWindow("a", "e1", 8);
  f.s.setOptionSender(() => new Promise((_, rejectFn) => { reject = rejectFn; }), false, () => ({ id: "a", timeline: { refetch: async () => emptyPage() } }));
  f.s.__setRestoredSendTimeoutForTests(50);
  void f.s.sendAnswer("a", 10);
  await sleep(60);
  await f.s.checkStuckLiveSend("a", 10);
  await sleep(20);
  assert.equal(f.s.getOptionSessionAt("a", 10).liveSendCheck, "missed");
  reject(new Error("host refused"));
  await sleep(30);
  const card = f.s.getOptionSessionAt("a", 10);
  assert.equal(card.sendState, "idle");
  assert.equal(card.error, "host refused");
  assert.equal(card.liveSendCheck, undefined);
  assert.deepEqual(card.choices, { 0: "A", 1: "B" });
}]);

rows.push(["18. a late result for a twice-released attempt is ignored", async t => {
  const f = fixture(t);
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.choose("a", 0, "A"); f.s.choose("a", 1, "B");
  let releases = [];
  f.s.noteTimelineWindow("a", "e1", 8);
  f.s.setOptionSender(() => new Promise(resolve => { releases.push(resolve); }), false, () => ({ id: "a", timeline: { refetch: async () => emptyPage() } }));
  f.s.__setRestoredSendTimeoutForTests(50);
  void f.s.sendAnswer("a", 10);
  await sleep(60);
  await f.s.checkStuckLiveSend("a", 10);
  await sleep(20);
  assert.equal(f.s.releaseStuckLiveSend("a", 10), true);
  f.s.noteTimelineWindow("a", "e1", 9);
  void f.s.sendAnswer("a", 10);
  await sleep(60);
  await f.s.checkStuckLiveSend("a", 10);
  await sleep(20);
  assert.equal(f.s.releaseStuckLiveSend("a", 10), true);
  releases[0]();
  await sleep(30);
  const card = f.s.getOptionSessionAt("a", 10);
  assert.equal(card.sendState, "idle");
  assert.equal(card.sendUnconfirmed, true, "the first attempt cannot clear the second release");
  assert.notEqual(card.lateSendNotice, true);
}]);

rows.push(["22. follow-up Send again starts the follow-up hold", async t => {
  const f = fixture(t);
  f.s.noteTimelineWindow("a", "e1", 8);
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.choose("a", 0, "A"); f.s.choose("a", 1, "B");
  f.s.setOptionSender(async () => {}, false, () => ({ id: "a", timeline: { refetch: async () => emptyPage() } }));
  await f.s.sendAnswer("a", 10);
  await sleep(20);
  assert.equal(shape(f.s).sendState, "sent");
  assert.equal(f.s.openAnswerFollowup("a", 10, "note"), true);
  f.s.updateAnswerFollowupNote("a", 10, "one more thing");
  assert.equal(f.s.startAnswerFollowupHold("a", 10, "en"), true);
  let release;
  f.s.setOptionSender(() => new Promise(resolve => { release = resolve; }), false, () => ({ id: "a", timeline: { refetch: async () => emptyPage() } }));
  f.s.__setRestoredSendTimeoutForTests(50);
  void f.s.sendHeldAnswer("a", 10);
  await sleep(60);
  assert.equal(f.s.getOptionSessionAt("a", 10).sendBaselineSeq, 8, "the follow-up holds the number");
  assert.equal(f.s.getOptionSessionAt("a", 10).liveSendCheck, "timedOut");
  await f.s.checkStuckLiveSend("a", 10);
  await sleep(20);
  assert.equal(f.s.getOptionSessionAt("a", 10).liveSendCheck, "missed");
  assert.equal(f.s.resendStuckLiveSend("a", 10, undefined, "en"), true);
  assert.equal(shape(f.s).sendState, "holding");
  assert.ok(f.s.getOptionSessionAt("a", 10).postSend);
  release?.();
}]);

rows.push(["23. a restored send ignores an older same-text row after a replay", async t => {
  const drafts = {};
  const first = fixture(t, drafts);
  first.s.publishAssistantReply("a", { at: 10, text: reply });
  first.s.choose("a", 0, "A"); first.s.choose("a", 1, "B");
  first.s.noteTimelineWindow("a", "e1", 42);
  first.s.setOptionSender(() => new Promise(() => {}), false, () => ({ id: "a", timeline: { refetch: async () => emptyPage() } }));
  void first.s.sendAnswer("a", 10);
  await sleep(30);
  first.h.dispose(); first.h.unmount();

  const second = reloadFixture(t, drafts, 50).f;
  const restored = second.s.getOptionSessionAt("a", 10);
  assert.equal(restored.sendBaselineSeq, 42);
  const restamped = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  second.s.publishUserMessage("a", Date.parse(restamped), "1A 2B", { seq: 3, epoch: "e1" });
  await sleep(20);
  assert.equal(shape(second.s).sendState, "sending", "the older numbered row is not the echo");
  await sleep(60);
  assert.equal(shape(second.s).sendState, "idle");
  assert.equal(shape(second.s).unconfirmed, true, "no row after the number, so the send stays unconfirmed");
  assert.equal(shape(second.s).answeredText, null);
}]);

rows.push(["23b. a draft without a number never settles as sent on reload", async t => {
  const drafts = {};
  const key = "a\u000010";
  drafts[key] = {
    schema: 1, replyText: reply, choices: { 0: "A", 1: "B" }, customDrafts: {}, customOpen: {}, activeQuestion: 0,
    interruptedSend: true, pendingSendText: "1A 2B", pendingSendPhase: "sending", pendingSendAt: Date.now() - 1_000,
    pendingSendChoices: { 0: "A", 1: "B" },
  };
  const second = reloadFixture(t, drafts, 50).f;
  const restored = second.s.getOptionSessionAt("a", 10);
  assert.equal(restored.sendState, "sending");
  assert.equal(restored.sendBaselineSeq, undefined, "an old draft carries no number");
  second.s.publishUserMessage("a", Date.now() + 1_000, "1A 2B");
  await sleep(20);
  assert.equal(shape(second.s).sendState, "sending", "the time-and-text match is not this send's echo");
  assert.equal(shape(second.s).answeredText, null);
  await sleep(70);
  const after = shape(second.s);
  assert.notEqual(after.sendState, "sent", "a legacy draft is never confirmed as sent");
  assert.equal(after.answeredText, "1A 2B", "the message in the chat is taken as the reader's answer");
  assert.equal(after.unconfirmed, false, "the typed message settles the notice");
}]);

for (const [name, run] of rows) test(`state table: ${name}`, run);
