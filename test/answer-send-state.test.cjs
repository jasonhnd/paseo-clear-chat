const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const reply = "1) First?\nA One\nB Two\n\n2) Second?\nA One\nB Two\n\nReply: A";
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture(t, sender) {
  const h = createToolHarness("web", { locale: "en", width: 1280, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const drafts = {};
  const sent = [];
  s.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  s.setOptionSender(sender ?? (async (agentId, text) => { sent.push([agentId, text]); }));
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  return { h, s, drafts, sent };
}

test("send state moves idle → holding → sending → sent, and Undo moves holding → undone", async t => {
  const f = fixture(t, async () => {});
  assert.equal(f.s.getOptionSessionAt("a", 10).sendState, "idle");
  assert.equal(f.s.startSendHold("a", 10, 40), true);
  assert.equal(f.s.getOptionSessionAt("a", 10).sendState, "holding");
  assert.equal(f.s.cancelSendHold("a", 10), true);
  assert.equal(f.s.getOptionSessionAt("a", 10).sendState, "undone");
  assert.equal(f.s.startSendHold("a", 10, 40), true);
  assert.equal(f.s.getOptionSessionAt("a", 10).sendState, "holding");
  await f.s.sendHeldAnswer("a", 10);
  assert.equal(f.s.getOptionSessionAt("a", 10).sendState, "sent");
  assert.equal(f.s.getOptionSessionAt("a", 10).readOnly, true);
});

test("M2: an ordinary message after a successful hold send never replaces the snapshot", async t => {
  let f;
  f = fixture(t, async (agentId, text) => { f.s.publishUserMessage(agentId, Date.now() - 5, text); await sleep(30); });
  assert.equal(f.s.startSendHold("a", 10, 20), true);
  await sleep(240);
  let session = f.s.getOptionSessionAt("a", 10);
  assert.equal(session.sendState, "sent");
  assert.equal(session.answeredText, "1A 2B");
  assert.deepEqual(session.choices, { 0: "A", 1: "B" });
  f.s.publishUserMessage("a", Date.now() + 1000, "thanks, that was quick");
  session = f.s.getOptionSessionAt("a", 10);
  assert.equal(session.answeredText, "1A 2B", "the card's own answer stays recorded");
  assert.deepEqual(session.choices, { 0: "A", 1: "B" });
  assert.equal(session.followupStatus, undefined);
});

test("M2: the same freeze applies to the immediate Send path", async t => {
  let f;
  f = fixture(t, async (agentId, text) => { f.s.publishUserMessage(agentId, Date.now() - 5, text); await sleep(10); });
  await f.s.sendAnswer("a", 10);
  f.s.publishUserMessage("a", Date.now() + 1000, "thanks, that was quick");
  const session = f.s.getOptionSessionAt("a", 10);
  assert.equal(session.answeredText, "1A 2B");
  assert.deepEqual(session.choices, { 0: "A", 1: "B" });
});

test("M2: the panel still shows the snapshot after an ordinary follow-up", async t => {
  let f;
  f = fixture(t, async (agentId, text) => { f.s.publishUserMessage(agentId, Date.now() - 5, text); await sleep(20); });
  assert.equal(f.s.startSendHold("a", 10, 20), true);
  await sleep(240);
  f.s.publishUserMessage("a", Date.now() + 1000, "thanks, that was quick");
  const Card = f.h.load("client/components/option-card.tsx").OptionCard;
  const tree = f.h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: f.h.tokens } });
  assert.equal(f.h.text(byId(f.h, tree, "option-answered")), "Answered in the chat: 1A 2B");
  assert.equal(byId(f.h, tree, "option-followup-heading"), undefined);
});

test("S10: a same answer typed just after the deadline is not sent twice", async t => {
  const f = fixture(t);
  assert.equal(f.s.startSendHold("a", 10, 20), true);
  await sleep(35);
  f.s.publishUserMessage("a", 11, "1A 2B");
  await sleep(200);
  const session = f.s.getOptionSessionAt("a", 10);
  assert.deepEqual(f.sent, [], "the card leaves the manual answer as the only message");
  assert.equal(session.answeredText, "1A 2B");
  assert.equal(session.readOnly, true);
  assert.equal(session.sendState, "sent");
});

test("S11: a message typed while the send is in flight cannot revive waiting", async t => {
  const f = fixture(t, async () => { await sleep(100); });
  assert.equal(f.s.startSendHold("a", 10, 20), true);
  await sleep(35);
  f.s.publishUserMessage("a", 11, "typed while sending");
  await sleep(280);
  const session = f.s.getOptionSessionAt("a", 10);
  assert.equal(session.sendState, "sent");
  assert.equal(session.answeredText, "1A 2B");
  assert.equal(session.followupStatus, undefined, "the successful card is not waiting");
  const Card = f.h.load("client/components/option-card.tsx").OptionCard;
  const tree = f.h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: f.h.tokens } });
  assert.equal(byId(f.h, tree, "option-resume"), undefined, "no Continue button on a sent card");
  assert.equal(byId(f.h, tree, "option-followup-heading"), undefined);
});

test("S12: a message during a countdown that was undone is never recorded as the answer", async t => {
  const f = fixture(t);
  assert.equal(f.s.startSendHold("a", 10, 60), true);
  f.s.publishUserMessage("a", 11, "hold on, one more thing");
  assert.equal(f.s.cancelSendHold("a", 10), true);
  let session = f.s.getOptionSessionAt("a", 10);
  assert.equal(session.sendState, "undone");
  assert.equal(session.answeredText, null, "the undone card has no answer");
  assert.deepEqual(session.choices, { 0: "A", 1: "B" });
  assert.deepEqual(session.ignoredAnswerTimes, [11]);
  f.s.publishUserMessage("a", 12, "another thought");
  session = f.s.getOptionSessionAt("a", 10);
  assert.notEqual(session.answeredText, "hold on, one more thing", "the hold-window message is not the answer");
  assert.deepEqual(session.choices, { 0: "A", 1: "B" });
});

test("a failed send returns the card to idle with the choices kept", async t => {
  const f = fixture(t, async () => { await sleep(20); throw new Error("network down"); });
  assert.equal(f.s.startSendHold("a", 10, 20), true);
  await sleep(220);
  const session = f.s.getOptionSessionAt("a", 10);
  assert.equal(session.sendState, "idle");
  assert.equal(session.readOnly, false);
  assert.equal(session.error, "network down");
  assert.deepEqual(session.choices, { 0: "A", 1: "B" });
  assert.equal(session.interruptedSend, false);
});

function reloadFixture(t, drafts, locale = "en") {
  const h = createToolHarness("web", { locale, agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  s.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  return { h, s, Card };
}

test("S9: a reload while sending counts the answer as sent when the timeline has it", async t => {
  const drafts = {};
  const first = createToolHarness("web", { agents: { a: { status: "idle" } } });
  const s1 = first.load("client/option-session.ts");
  s1.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  s1.setOptionSender(async () => { await sleep(300); });
  s1.publishAssistantReply("a", { at: 10, text: reply });
  s1.choose("a", 0, "A"); s1.choose("a", 1, "B");
  assert.equal(s1.startSendHold("a", 10, 20), true);
  await sleep(60);
  const stored = drafts[s1.answerDraftKey("a", 10)];
  assert.equal(stored.pendingSendPhase, "sending");
  assert.equal(stored.pendingSendText, "1A 2B");
  first.unmount(); first.dispose();

  const second = reloadFixture(t, drafts);
  const restored = second.s.getOptionSessionAt("a", 10);
  assert.equal(restored.sendState, "sending", "a restored send waits for the timeline");
  assert.equal(restored.interruptedSend, true);
  second.s.publishUserMessage("a", 12, "1A 2B");
  await sleep(500);
  const after = second.s.getOptionSessionAt("a", 10);
  assert.equal(after.sendState, "sent");
  assert.equal(after.readOnly, true);
  assert.equal(after.answeredText, "1A 2B");
  assert.equal(after.interruptedSend, false, "the answer landed, so no interruption notice");
  const tree = second.h.draw({ type: second.Card, props: { agentId: "a", at: 10, tokens: second.h.tokens } });
  assert.equal(byId(second.h, tree, "option-send-interrupted"), undefined);
});

test("S9: a reload while sending warns only when the timeline has no answer", async t => {
  const drafts = {};
  const first = createToolHarness("web", { agents: { a: { status: "idle" } } });
  const s1 = first.load("client/option-session.ts");
  s1.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  s1.setOptionSender(async () => { await sleep(300); });
  s1.publishAssistantReply("a", { at: 10, text: reply });
  s1.choose("a", 0, "A"); s1.choose("a", 1, "B");
  assert.equal(s1.startSendHold("a", 10, 20), true);
  await sleep(60);
  first.unmount(); first.dispose();

  const second = reloadFixture(t, drafts);
  await sleep(500);
  const after = second.s.getOptionSessionAt("a", 10);
  assert.equal(after.sendState, "idle");
  assert.equal(after.interruptedSend, true, "no answer in the timeline means the send did not land");
  assert.deepEqual(after.choices, { 0: "A", 1: "B" });
  const tree = second.h.draw({ type: second.Card, props: { agentId: "a", at: 10, tokens: second.h.tokens } });
  assert.equal(second.h.text(byId(second.h, tree, "option-send-interrupted")), "The last send was interrupted; your answer was not sent.");
});
