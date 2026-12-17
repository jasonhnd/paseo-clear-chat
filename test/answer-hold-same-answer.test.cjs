const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const reply = `1) First?
A One
B Two

2) Second?
A One
B Two

Reply: A`;
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 1200) {
  const started = Date.now();
  while (!predicate() && Date.now() - started < timeoutMs) await sleep(10);
}

function twoCardFixture(t, sender) {
  const h = createToolHarness("web", { locale: "en", width: 1280, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const sent = [];
  const cardTimes = [10, 20];
  s.setOptionSender(sender ?? (async (agentId, text) => {
    sent.push([agentId, text]);
    const cardAt = cardTimes[sent.length - 1] ?? 20;
    const time = 100 + sent.length;
    s.publishUserMessage(agentId, time, text, {
      seq: time, epoch: "e1", messageId: `clear-chat-answer:${cardAt}:${sent.length}`,
    });
  }));
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.publishAssistantReply("a", { at: 20, text: reply });
  return { h, s, sent };
}

test("two cards counting down with the same answer both send once", async t => {
  const { s, sent } = twoCardFixture(t);
  for (const at of [10, 20]) {
    s.choose("a", 0, "A", at);
    s.choose("a", 1, "B", at);
  }
  assert.equal(s.startSendHold("a", 10, 20), true);
  assert.equal(s.startSendHold("a", 20, 60), true);
  await waitFor(() => sent.length >= 2);
  await sleep(120);
  assert.deepEqual(sent, [["a", "1A 2B"], ["a", "1A 2B"]], "each card sends its own copy once");
  for (const at of [10, 20]) {
    const session = s.getOptionSessionAt("a", at);
    assert.equal(session.readOnly, true, `card ${at} settled`);
    assert.equal(session.sendState, "sent", `card ${at} records a sent state`);
    assert.equal(session.answeredText, "1A 2B", `card ${at} records its answer`);
    assert.equal(session.error, null, `card ${at} reports no error`);
  }
});

test("a credentialless same answer after the first send settles does not make the second card send", async t => {
  const h = createToolHarness("web", { locale: "en", width: 1280, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.publishAssistantReply("a", { at: 20, text: reply });
  for (const at of [10, 20]) {
    s.choose("a", 0, "A", at);
    s.choose("a", 1, "B", at);
  }
  assert.equal(s.startSendHold("a", 10, 20), true);
  assert.equal(s.startSendHold("a", 20, 400), true);
  await waitFor(() => sent.length >= 1 && s.getOptionSessionAt("a", 10).sendState === "sent", 1000);
  assert.equal(sent.length, 1, "the first card was dispatched and settled");
  assert.equal(s.getOptionSessionAt("a", 10).sendState, "sent");
  const firstSettledBeforeUser = s.getOptionSessionAt("a", 10).sendState === "sent";
  s.publishUserMessage("a", 150, "1A 2B");
  await waitFor(() => s.getOptionSessionAt("a", 20).sendState === "sent", 1600);
  await sleep(140);
  assert.equal(firstSettledBeforeUser, true);
  assert.deepEqual(sent, [["a", "1A 2B"]], "the typed answer stays the only extra message; the second card sends nothing");
  for (const at of [10, 20]) {
    const session = s.getOptionSessionAt("a", at);
    assert.equal(session.readOnly, true, `card ${at} settled`);
    assert.equal(session.answeredText, "1A 2B", `card ${at} records the typed answer`);
  }
});

test("a credentialed echo after the first send settles still lets the second card send", async t => {
  const h = createToolHarness("web", { locale: "en", width: 1280, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.publishAssistantReply("a", { at: 20, text: reply });
  for (const at of [10, 20]) {
    s.choose("a", 0, "A", at);
    s.choose("a", 1, "B", at);
  }
  assert.equal(s.startSendHold("a", 10, 20), true);
  assert.equal(s.startSendHold("a", 20, 400), true);
  await waitFor(() => sent.length >= 1 && s.getOptionSessionAt("a", 10).sendState === "sent", 1000);
  assert.equal(s.getOptionSessionAt("a", 10).sendState, "sent");
  s.publishUserMessage("a", 150, "1A 2B", { seq: 150, epoch: "e1", messageId: "clear-chat-answer:10:probe-a" });
  await waitFor(() => sent.length >= 2, 1600);
  await sleep(140);
  assert.deepEqual(sent, [["a", "1A 2B"], ["a", "1A 2B"]], "the second card sends its own copy once");
  for (const at of [10, 20]) {
    const session = s.getOptionSessionAt("a", at);
    assert.equal(session.readOnly, true, `card ${at} settled`);
    assert.equal(session.sendState, "sent", `card ${at} records a sent state`);
  }
});

test("card end and conversation switch clear the send tracking tables", async t => {
  const h = createToolHarness("web", { locale: "en", width: 1280, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const sent = [];
  s.setOptionSender(async (agentId, text) => {
    sent.push([agentId, text]);
    const cardAt = sent.length === 1 ? 10 : 200;
    const time = 100 + sent.length;
    s.publishUserMessage(agentId, time, text, {
      seq: time, epoch: "e1", messageId: `clear-chat-answer:${cardAt}:${sent.length}`,
    });
  });
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.choose("a", 0, "A", 10);
  s.choose("a", 1, "B", 10);
  assert.equal(s.startSendHold("a", 10, 20), true);
  await waitFor(() => sent.length >= 1 && s.getOptionSessionAt("a", 10).sendState === "sent");
  assert.deepEqual(s.__cardSendTrackingForTests("a"), { owners: 1, dispatched: 0 }, "settling drops the dispatched marker but keeps the owner row while the card is open");
  s.retireOptionSession("a", 10);
  assert.deepEqual(s.__cardSendTrackingForTests("a"), { owners: 0, dispatched: 0 }, "ending the card forgets its tracking rows");

  s.publishAssistantReply("a", { at: 200, text: reply });
  s.choose("a", 0, "A", 200);
  s.choose("a", 1, "B", 200);
  assert.equal(s.startSendHold("a", 200, 20), true);
  await waitFor(() => sent.length >= 2 && s.getOptionSessionAt("a", 200).sendState === "sent");
  assert.deepEqual(s.__cardSendTrackingForTests("a"), { owners: 1, dispatched: 0 });
  s.abortSendHolds();
  assert.deepEqual(s.__cardSendTrackingForTests("a"), { owners: 0, dispatched: 0 }, "leaving the conversation clears the tracking rows");
});

test("a same answer typed by the reader during the countdown is not sent twice", async t => {
  const { s, sent } = twoCardFixture(t);
  for (const at of [10, 20]) {
    s.choose("a", 0, "A", at);
    s.choose("a", 1, "B", at);
  }
  assert.equal(s.startSendHold("a", 10, 150), true);
  assert.equal(s.startSendHold("a", 20, 180), true);
  s.publishUserMessage("a", 111, "1A 2B");
  await waitFor(() => [10, 20].every(at => s.getOptionSessionAt("a", at).sendState === "sent"), 1600);
  await sleep(120);
  assert.deepEqual(sent, [], "neither card adds a copy after the reader typed the answer");
  for (const at of [10, 20]) {
    const session = s.getOptionSessionAt("a", at);
    assert.equal(session.readOnly, true, `card ${at} accepts the typed answer`);
    assert.equal(session.answeredText, "1A 2B", `card ${at} shows the answer`);
  }
});

test("a single card sends at most once across repeated presses, renders and retries", async t => {
  const h = createToolHarness("web", { locale: "en", width: 1280, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const sent = [];
  s.setOptionSender(async (agentId, text) => {
    sent.push([agentId, text]);
    s.publishUserMessage(agentId, 100 + sent.length, text);
  });
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.choose("a", 0, "A", 10);
  s.choose("a", 1, "B", 10);
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  assert.equal(s.startSendHold("a", 10, 30), true);
  let tree = draw();
  assert.ok(byId(h, tree, "option-send-hold"), "the card shows its countdown");
  assert.equal(s.startSendHold("a", 10), false, "a second press while holding starts nothing");
  tree = draw();
  assert.ok(byId(h, tree, "option-send-hold"), "a re-render keeps the same countdown");
  await waitFor(() => sent.length >= 1);
  await sleep(160);
  assert.deepEqual(sent, [["a", "1A 2B"]], "the card sends once");
  assert.equal(s.startSendHold("a", 10), false, "a retry on the sent card starts nothing");
  await s.sendHeldAnswer("a", 10);
  assert.equal(sent.length, 1, "Send now after the send adds nothing");
  tree = draw();
  assert.ok(byId(h, tree, "option-answered"));
});

test("a reload during the countdown sends nothing after the old deadline", async t => {
  const drafts = {};
  const sent = [];
  const make = () => {
    const h = createToolHarness("web", { locale: "en", agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: true } });
    const s = h.load("client/option-session.ts");
    s.setAnswerDraftStore({
      read: key => drafts[key],
      write: (key, value) => { drafts[key] = value; },
      clear: key => { delete drafts[key]; },
    });
    s.setOptionSender(async (agentId, text) => {
      sent.push([agentId, text]);
      s.publishUserMessage(agentId, 100 + sent.length, text);
    });
    s.publishAssistantReply("a", { at: 10, text: reply });
    return { h, s };
  };
  const first = make();
  first.s.choose("a", 0, "A", 10);
  first.s.choose("a", 1, "B", 10);
  assert.equal(first.s.startSendHold("a", 10, 40), true);
  await sleep(15);
  first.s.abortSendHolds();
  first.h.dispose();
  first.h.unmount();

  const second = make();
  t.after(() => { second.h.unmount(); second.h.dispose(); });
  await sleep(220);
  assert.deepEqual(sent, [], "the reloaded client never sends the old countdown");
  const restored = second.s.getOptionSessionAt("a", 10);
  assert.equal(restored.sendState, "idle");
  assert.equal(restored.holdUntil, null);
  assert.equal(restored.interruptedSend, true, "the card says the countdown was interrupted");
});

test("closing the card and switching conversations sends once to the original conversation", async t => {
  const h = createToolHarness("web", { locale: "en", agents: { a: { status: "idle" }, b: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const sent = [];
  s.setOptionSender(async (agentId, text) => {
    sent.push([agentId, text]);
    s.publishUserMessage(agentId, 100 + sent.length, text);
  });
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.choose("a", 0, "A", 10);
  s.choose("a", 1, "B", 10);
  assert.equal(s.startSendHold("a", 10, 40), true);
  s.publishAssistantReply("b", { at: 20, text: reply });
  s.choose("b", 0, "A", 20);
  s.choose("b", 1, "B", 20);
  await waitFor(() => sent.length >= 1);
  await sleep(160);
  assert.deepEqual(sent, [["a", "1A 2B"]], "only the card in the original conversation sends, once");
  assert.equal(s.getOptionSessionAt("b", 20).sendState, "idle", "the other conversation's card is untouched");
});

test("undo during the countdown sends nothing", async t => {
  const h = createToolHarness("web", { locale: "en", agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.choose("a", 0, "A", 10);
  s.choose("a", 1, "B", 10);
  assert.equal(s.startSendHold("a", 10, 40), true);
  assert.equal(s.cancelSendHold("a", 10), true);
  await sleep(220);
  assert.deepEqual(sent, [], "an undone countdown leaves no message");
  const after = s.getOptionSessionAt("a", 10);
  assert.equal(after.sendState, "undone");
  assert.equal(after.holdUntil, null);
});
