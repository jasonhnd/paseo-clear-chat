const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const reply = "1) First?\nA One\nB Two\n\n2) Second?\nA One\nB Two\n\nReply: A";
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function reloadFixture(t, drafts, locale = "en", preferences) {
  const h = createToolHarness("web", { locale, agents: { a: { status: "idle" } }, ...(preferences ? { preferences } : {}) });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  s.setAnswerDraftStore({
    read: key => drafts[key],
    write: (key, value) => { drafts[key] = value; },
    clear: key => { delete drafts[key]; },
  });
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  return { h, s, Card };
}

test("a reload during the countdown restores the choices and says the send was interrupted", async t => {
  const drafts = {};
  const first = reloadFixture(t, drafts);
  first.s.setOptionSender(async () => {});
  first.s.choose("a", 0, "A");
  first.s.choose("a", 1, "B");
  // A long window: the test reads the draft before the old process would ever send.
  assert.equal(first.s.startSendHold("a", 10, 60_000), true);
  await sleep(30);
  const stored = drafts[first.s.answerDraftKey("a", 10)];
  assert.ok(stored, "the draft is written during the countdown");
  assert.equal(stored.interruptedSend, true, "the draft records the interrupted send");
  assert.deepEqual(stored.choices, { 0: "A", 1: "B" });
  first.h.dispose();
  first.h.unmount();

  const expected = {
    en: "The last send was interrupted; your answer was not sent.",
    "zh-CN": "上次的发送被中断，答案没有发出。",
    ja: "前回の送信は中断され、回答は送信されていません。",
  };
  for (const [locale, copy] of Object.entries(expected)) {
    const second = reloadFixture(t, drafts, locale);
    const session = second.s.getOptionSessionAt("a", 10);
    assert.deepEqual(session.choices, { 0: "A", 1: "B" }, `${locale}: choices survive the reload`);
    assert.equal(session.interruptedSend, true, `${locale}: the interruption is known`);
    assert.equal(session.readOnly, false, `${locale}: the card is editable again`);
    assert.equal(session.holdUntil, null, `${locale}: no countdown survives the reload`);
    const tree = second.h.draw({ type: second.Card, props: { agentId: "a", at: 10, tokens: second.h.tokens } });
    const notice = byId(second.h, tree, "option-send-interrupted");
    assert.ok(notice, `${locale}: the interruption is not silent`);
    assert.equal(second.h.text(notice), copy, locale);
    second.h.unmount();
    second.h.dispose();
  }
});

test("a reload during the countdown keeps a written answer as well as the choices", async t => {
  const drafts = {};
  const first = reloadFixture(t, drafts);
  first.s.setOptionSender(async () => {});
  first.s.choose("a", 0, "A");
  first.s.openCustom("a", 1);
  first.s.setCustomDraft("a", 1, "my own answer");
  assert.equal(first.s.confirmCustom("a", 1), "confirmed");
  assert.equal(first.s.startSendHold("a", 10, 60_000), true);
  await sleep(30);
  first.h.dispose();
  first.h.unmount();

  const second = reloadFixture(t, drafts);
  const session = second.s.getOptionSessionAt("a", 10);
  assert.equal(session.choices[0], "A");
  assert.equal(session.choices[1], second.s.customLetterFor("a", 1, 10));
  assert.equal(session.customDrafts[1], "my own answer");
  assert.equal(session.interruptedSend, true);
  assert.equal(session.readOnly, false);
});

test("an undone countdown keeps its hold-window messages out of the answer after a reload", async t => {
  const drafts = {};
  const first = reloadFixture(t, drafts);
  first.s.choose("a", 0, "A");
  first.s.choose("a", 1, "B");
  assert.equal(first.s.startSendHold("a", 10, 60_000), true);
  first.s.publishUserMessage("a", 11, "hold on, one more thing");
  assert.equal(first.s.cancelSendHold("a", 10), true);
  await sleep(30);
  assert.deepEqual(drafts[first.s.answerDraftKey("a", 10)].ignoredAnswerTimes, [11]);
  first.h.dispose();
  first.h.unmount();

  const second = reloadFixture(t, drafts);
  second.s.publishUserMessage("a", 11, "hold on, one more thing");
  const session = second.s.getOptionSessionAt("a", 10);
  assert.notEqual(session.answeredText, "hold on, one more thing");
  assert.deepEqual(session.choices, { 0: "A", 1: "B" });
});

test("an old draft without the marker restores without the interruption notice", async t => {
  const drafts = {};
  const h = createToolHarness("web", { locale: "en", agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  s.setAnswerDraftStore({
    read: key => drafts[key],
    write: (key, value) => { drafts[key] = value; },
    clear: key => { delete drafts[key]; },
  });
  drafts[s.answerDraftKey("a", 10)] = { schema: 1, choices: { 0: "B" }, customDrafts: {}, customOpen: {}, activeQuestion: 0 };
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  const session = s.getOptionSessionAt("a", 10);
  assert.equal(session.choices[0], "B");
  assert.equal(session.interruptedSend, false);
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  assert.equal(byId(h, tree, "option-send-interrupted"), undefined);
});

for (const [label, skew] of [
  ["own message timestamp earlier than local time", -60_000],
  ["own message timestamp later than local time", 5_000],
]) {
  test(`M3: a confirmed send restores its snapshot and choices after a reload (${label})`, async t => {
    const drafts = {};
    const first = reloadFixture(t, drafts);
    first.s.setOptionSender(async (agentId, text) => {
      first.s.publishUserMessage(agentId, Date.now() + skew, text);
      await sleep(20);
    });
    first.s.choose("a", 0, "A");
    first.s.choose("a", 1, "B");
    assert.equal(first.s.startSendHold("a", 10, 20), true);
    first.s.publishUserMessage("a", 11, "hold on, one more thing");
    await sleep(220);
    const sentState = first.s.getOptionSessionAt("a", 10);
    assert.equal(sentState.sendState, "sent");
    const stored = drafts[first.s.answerDraftKey("a", 10)];
    assert.equal(stored.sentAnswer.text, "1A 2B", "the sent record carries the snapshot");
    assert.deepEqual(stored.sentAnswer.choices, { 0: "A", 1: "B" }, "the sent record carries every choice");
    first.h.dispose();
    first.h.unmount();

    const second = reloadFixture(t, drafts);
    // The timeline replays out of order around the card: an assistant reply, the
    // hold-window message, then the card's own answer.
    second.s.publishAssistantReply("a", { at: 11, text: "Still working on it." });
    second.s.publishUserMessage("a", 11, "hold on, one more thing");
    second.s.publishUserMessage("a", Date.now() + skew, "1A 2B");
    const restored = second.s.getOptionSessionAt("a", 10);
    assert.equal(restored.sendState, "sent", "the persisted record wins over the timeline");
    assert.equal(restored.readOnly, true);
    assert.equal(restored.answeredText, "1A 2B");
    assert.deepEqual(restored.choices, { 0: "A", 1: "B" });
    assert.equal(restored.followupStatus, undefined);
    const tree = second.h.draw({ type: second.Card, props: { agentId: "a", at: 10, tokens: second.h.tokens } });
    assert.equal(second.h.text(byId(second.h, tree, "option-answered")), "Answered in the chat: 1A 2B");
  });
}

test("S13: a restored countdown accepts a different answer typed in the chat", async t => {
  const drafts = {};
  const first = reloadFixture(t, drafts);
  first.s.setOptionSender(async () => {});
  first.s.choose("a", 0, "A");
  first.s.choose("a", 1, "B");
  assert.equal(first.s.startSendHold("a", 10, 60_000), true);
  await sleep(30);
  first.h.dispose();
  first.h.unmount();

  const second = reloadFixture(t, drafts);
  second.s.publishUserMessage("a", 11, "hold on, one more thing");
  second.s.publishUserMessage("a", 12, "2A 1B");
  const session = second.s.getOptionSessionAt("a", 10);
  assert.equal(session.answeredText, "2A 1B", "the typed answer is the answer");
  assert.deepEqual(session.choices, { 0: "B", 1: "A" });
  assert.equal(session.readOnly, true);
  assert.equal(session.interruptedSend, false, "the old countdown's snapshot is no longer pending");
  const tree = second.h.draw({ type: second.Card, props: { agentId: "a", at: 10, tokens: second.h.tokens } });
  assert.equal(second.h.text(byId(second.h, tree, "option-answered")), "Answered in the chat: 2A 1B");
});

test("abortSendHolds during a countdown leaves a restorable interrupted draft", async t => {
  const drafts = {};
  const first = reloadFixture(t, drafts);
  first.s.setOptionSender(async () => {});
  first.s.choose("a", 0, "A");
  first.s.choose("a", 1, "B");
  assert.equal(first.s.startSendHold("a", 10, 60_000), true);
  await sleep(30);
  first.s.abortSendHolds();
  first.h.dispose();
  first.h.unmount();

  const second = reloadFixture(t, drafts);
  const session = second.s.getOptionSessionAt("a", 10);
  assert.equal(session.sendState, "idle");
  assert.equal(session.interruptedSend, true);
  assert.equal(session.readOnly, false);
  assert.deepEqual(session.choices, { 0: "A", 1: "B" });
  assert.equal(session.holdUntil, null);
});

test("abortSendHolds during a send restores the checking state", async t => {
  const drafts = {};
  const first = reloadFixture(t, drafts);
  first.s.setOptionSender(async () => { await sleep(60_000); });
  first.s.choose("a", 0, "A");
  first.s.choose("a", 1, "B");
  assert.equal(first.s.startSendHold("a", 10, 20), true);
  await sleep(60);
  assert.equal(first.s.getOptionSessionAt("a", 10).sendState, "sending");
  first.s.abortSendHolds();
  first.h.dispose();
  first.h.unmount();

  const second = reloadFixture(t, drafts);
  const session = second.s.getOptionSessionAt("a", 10);
  assert.equal(session.sendState, "sending");
  assert.equal(session.restoredSendCheck, true);
  assert.equal(second.s.startSendHold("a", 10, 20), false);
});

test("a real in-flight send that resolves after dispose leaves a sent record", async t => {
  const drafts = {};
  const first = reloadFixture(t, drafts);
  let release;
  first.s.setOptionSender(() => new Promise(resolve => { release = resolve; }));
  first.s.choose("a", 0, "A");
  first.s.choose("a", 1, "B");
  assert.equal(first.s.startSendHold("a", 10, 20), true);
  await sleep(150);
  assert.equal(first.s.getOptionSessionAt("a", 10).sendState, "sending");
  first.h.dispose();
  first.h.unmount();
  release();
  await sleep(40);
  const stored = drafts[first.s.answerDraftKey("a", 10)];
  assert.equal(stored.sentAnswer.text, "1A 2B", "the late success is persisted");

  const second = reloadFixture(t, drafts);
  const restored = second.s.getOptionSessionAt("a", 10);
  assert.equal(restored.sendState, "sent");
  assert.equal(restored.answeredText, "1A 2B");
  assert.deepEqual(restored.choices, { 0: "A", 1: "B" });
});

test("S22: immediate Send after a restored countdown captures the new choices", async t => {
  const drafts = {};
  const first = reloadFixture(t, drafts);
  first.s.publishAssistantReply("a", { at: 10, text: reply });
  first.s.choose("a", 0, "A");
  first.s.choose("a", 1, "B");
  assert.equal(first.s.startSendHold("a", 10, 60_000), true);
  await sleep(30);
  first.h.dispose();
  first.h.unmount();

  const second = reloadFixture(t, drafts, "en", { showAnswerCard: true, sendHold: false });
  second.s.choose("a", 0, "B");
  second.s.choose("a", 1, "A");
  const sent = [];
  second.s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  await second.s.sendAnswer("a", 10);
  await sleep(20);
  const after = second.s.getOptionSessionAt("a", 10);
  assert.deepEqual(sent, [["a", "1B 2A"]]);
  assert.equal(after.answeredText, "1B 2A");
  assert.deepEqual(after.choices, { 0: "B", 1: "A" });
  const stored = drafts[second.s.answerDraftKey("a", 10)];
  assert.deepEqual(stored.sentAnswer.choices, { 0: "B", 1: "A" }, "the sent record matches the answer that left");
});

test("S22: a second reload never settles a legacy no-number snapshot as sent", async t => {
  const drafts = {};
  const first = reloadFixture(t, drafts);
  first.s.publishAssistantReply("a", { at: 10, text: reply });
  first.s.choose("a", 0, "A");
  first.s.choose("a", 1, "B");
  assert.equal(first.s.startSendHold("a", 10, 60_000), true);
  await sleep(30);
  first.h.dispose();
  first.h.unmount();

  const second = reloadFixture(t, drafts);
  assert.deepEqual(second.s.getOptionSessionAt("a", 10).sentChoices, { 0: "A", 1: "B" });
  second.s.choose("a", 0, "B");
  second.s.choose("a", 1, "A");
  await sleep(500);
  second.h.dispose();
  second.h.unmount();

  const third = reloadFixture(t, drafts);
  third.s.publishUserMessage("a", 11, "1A 2B");
  const after = third.s.getOptionSessionAt("a", 10);
  assert.equal(after.sendState, "idle", "a draft without a number is not confirmed as sent");
  assert.equal(after.answeredText, "1A 2B");
  assert.deepEqual(after.choices, { 0: "A", 1: "B" }, "the message in the chat is the reader's answer");
  assert.equal(drafts[third.s.answerDraftKey("a", 10)]?.sentAnswer, undefined, "no sent record is written");
});
