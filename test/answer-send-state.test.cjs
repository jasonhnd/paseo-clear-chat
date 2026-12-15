const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const reply = "1) First?\nA One\nB Two\n\n2) Second?\nA One\nB Two\n\nReply: A";
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// The 20 ms countdown expiry and the test's sleep can land in the same timers
// phase under load; the 0 ms immediate draft write then runs after both. Wait
// for the persisted phase instead of assuming a fixed sleep covered it.
async function waitForSendPersisted(drafts, s1, agentId = "a", at = 10) {
  for (let i = 0; i < 200; i++) {
    if (drafts[s1.answerDraftKey(agentId, at)]?.pendingSendPhase === "sending") return;
    await sleep(5);
  }
}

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

test("S14: Not options is disabled during the countdown and the send; Undo stays available", async t => {
  let finishSend;
  const pendingSend = new Promise(resolve => { finishSend = resolve; });
  const f = fixture(t, () => pendingSend);
  const Card = f.h.load("client/components/option-card.tsx").OptionCard;
  const draw = () => f.h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: f.h.tokens } });
  assert.equal(f.s.startSendHold("a", 10, 200), true);
  assert.equal(byId(f.h, draw(), "option-dismiss"), undefined, "the countdown has no Not options");
  f.s.dismiss("a", 10);
  assert.equal(f.s.getOptionSessionAt("a", 10).holdUntil !== null, true, "dismiss is a no-op during the countdown");
  assert.equal(byId(f.h, draw(), "option-hold-undo") !== undefined, true, "Undo is the one way out");
  assert.equal(f.s.cancelSendHold("a", 10), true);
  assert.equal(byId(f.h, draw(), "option-dismiss") !== undefined, true, "Not options returns after Undo");

  assert.equal(f.s.startSendHold("a", 10, 200), true);
  const sending = f.s.sendHeldAnswer("a", 10);
  assert.equal(f.s.getOptionSessionAt("a", 10).sendState, "sending");
  assert.equal(byId(f.h, draw(), "option-dismiss"), undefined, "the send has no Not options");
  f.s.dismiss("a", 10);
  assert.equal(f.s.getOptionSessionAt("a", 10).sendState, "sending", "dismiss is a no-op while sending");
  finishSend();
  await sending;
  assert.equal(f.s.getOptionSessionAt("a", 10).sendState, "sent");
  assert.equal(byId(f.h, draw(), "option-dismiss"), undefined, "a sent card has no Not options");
});

test("S17: after the confirmation timeout a different answer typed in the chat is adopted", async t => {
  const drafts = {};
  const first = createToolHarness("web", { agents: { a: { status: "idle" } } });
  const s1 = first.load("client/option-session.ts");
  s1.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  s1.setOptionSender(async () => { await sleep(300); });
  s1.publishAssistantReply("a", { at: 10, text: reply });
  s1.choose("a", 0, "A"); s1.choose("a", 1, "B");
  assert.equal(s1.startSendHold("a", 10, 20), true);
  await waitForSendPersisted(drafts, s1);
  assert.equal(drafts[s1.answerDraftKey("a", 10)]?.pendingSendPhase, "sending", "the fired send is persisted before unmount");
  first.unmount(); first.dispose();

  const second = reloadFixture(t, drafts, "en", 200);
  assert.equal(second.s.getOptionSessionAt("a", 10).sendState, "sending", "the restored send is checking");
  // The 200 ms window runs on the real clock; poll for the timeout state
  // instead of sleeping a fixed 260 ms that load can overrun.
  for (let i = 0; i < 400; i++) {
    if (second.s.getOptionSessionAt("a", 10).sendUnconfirmed === true) break;
    await sleep(5);
  }
  assert.equal(second.s.getOptionSessionAt("a", 10).sendUnconfirmed, true);
  second.s.publishUserMessage("a", 12, "2A 1B");
  const after = second.s.getOptionSessionAt("a", 10);
  assert.equal(after.answeredText, "2A 1B", "the typed answer wins after the timeout");
  assert.deepEqual(after.choices, { 0: "B", 1: "A" });
  assert.equal(after.readOnly, true);
  assert.equal(after.sendUnconfirmed, false);
  assert.equal(after.interruptedSend, false);
});

test("S21: a different answer typed during the checking window is adopted at the timeout", async t => {
  const drafts = {};
  const first = createToolHarness("web", { agents: { a: { status: "idle" } } });
  const s1 = first.load("client/option-session.ts");
  s1.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  s1.setOptionSender(async () => { await sleep(300); });
  s1.publishAssistantReply("a", { at: 10, text: reply });
  s1.choose("a", 0, "A"); s1.choose("a", 1, "B");
  assert.equal(s1.startSendHold("a", 10, 20), true);
  await waitForSendPersisted(drafts, s1);
  assert.equal(drafts[s1.answerDraftKey("a", 10)]?.pendingSendPhase, "sending", "the fired send is persisted before unmount");
  first.unmount(); first.dispose();

  const second = reloadFixture(t, drafts, "en", 200);
  assert.equal(second.s.getOptionSessionAt("a", 10).sendState, "sending");
  second.s.publishUserMessage("a", 12, "2A 1B");
  for (let i = 0; i < 400; i++) {
    if (second.s.getOptionSessionAt("a", 10).answeredText === "2A 1B") break;
    await sleep(5);
  }
  const after = second.s.getOptionSessionAt("a", 10);
  assert.equal(after.answeredText, "2A 1B", "the timeout adopts the typed answer");
  assert.deepEqual(after.choices, { 0: "B", 1: "A" });
  assert.equal(after.readOnly, true);
  assert.equal(after.sendUnconfirmed, false);
});

function reloadFixture(t, drafts, locale = "en", restoreTimeoutMs, preferences) {
  const h = createToolHarness("web", { locale, agents: { a: { status: "idle" } }, ...(preferences ? { preferences } : {}) });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  s.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  if (restoreTimeoutMs !== undefined) s.__setRestoredSendTimeoutForTests(restoreTimeoutMs);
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
  s1.noteTimelineWindow("a", "e1", 8);
  assert.equal(s1.startSendHold("a", 10, 20), true);
  await waitForSendPersisted(drafts, s1);
  const stored = drafts[s1.answerDraftKey("a", 10)];
  assert.equal(stored?.pendingSendPhase, "sending", "the fired send is persisted before unmount");
  assert.equal(stored.pendingSendText, "1A 2B");
  assert.equal(stored.pendingSendSeq, 8, "the send records its number");
  first.unmount(); first.dispose();

  const second = reloadFixture(t, drafts);
  const restored = second.s.getOptionSessionAt("a", 10);
  assert.equal(restored.sendState, "sending", "a restored send waits for the timeline");
  assert.equal(restored.interruptedSend, true);
  second.s.publishUserMessage("a", 12, "1A 2B", { seq: 9, epoch: "e1" });
  for (let i = 0; i < 400; i++) {
    if (second.s.getOptionSessionAt("a", 10)?.sendState === "sent") break;
    await sleep(5);
  }
  const after = second.s.getOptionSessionAt("a", 10);
  assert.equal(after.sendState, "sent");
  assert.equal(after.readOnly, true);
  assert.equal(after.answeredText, "1A 2B");
  assert.equal(after.interruptedSend, false, "the answer landed, so no interruption notice");
  const tree = second.h.draw({ type: second.Card, props: { agentId: "a", at: 10, tokens: second.h.tokens } });
  assert.equal(byId(second.h, tree, "option-send-interrupted"), undefined);
});

test("S9: a reload while sending waits for the timeline instead of warning early", async t => {
  const drafts = {};
  const first = createToolHarness("web", { agents: { a: { status: "idle" } } });
  const s1 = first.load("client/option-session.ts");
  s1.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  s1.setOptionSender(async () => { await sleep(300); });
  s1.publishAssistantReply("a", { at: 10, text: reply });
  s1.choose("a", 0, "A"); s1.choose("a", 1, "B");
  s1.noteTimelineWindow("a", "e1", 8);
  assert.equal(s1.startSendHold("a", 10, 20), true);
  await waitForSendPersisted(drafts, s1);
  assert.equal(drafts[s1.answerDraftKey("a", 10)]?.pendingSendPhase, "sending", "the fired send is persisted before unmount");
  first.unmount(); first.dispose();

  const second = reloadFixture(t, drafts, "en", 1200);
  const checking = second.s.getOptionSessionAt("a", 10);
  assert.equal(checking.sendState, "sending");
  assert.equal(checking.interruptedSend, true, "the pending snapshot is still persisted while checking");
  const tree = second.h.draw({ type: second.Card, props: { agentId: "a", at: 10, tokens: second.h.tokens } });
  assert.equal(second.h.text(byId(second.h, tree, "option-send-checking")), "Checking whether the answer was sent…");
  assert.equal(byId(second.h, tree, "option-send-interrupted"), undefined, "a slow send is not declared interrupted");
  assert.equal(byId(second.h, tree, "option-dismiss"), undefined, "checking has no Not options");
  second.s.dismiss("a", 10);
  assert.equal(second.s.getOptionSessionAt("a", 10).sendState, "sending", "dismiss is a no-op while checking");
  second.s.choose("a", 0, "B");
  assert.equal(second.s.getOptionSessionAt("a", 10).choices[0], "A", "programmatic choose is blocked while checking");
  await second.s.sendAnswer("a", 10);
  assert.equal(second.s.getOptionSessionAt("a", 10).sendState, "sending", "programmatic send is blocked while checking");
  assert.equal(second.s.startSendHold("a", 10, 20), false, "sending is disabled while checking");

  await sleep(600);
  assert.equal(second.s.getOptionSessionAt("a", 10).sendState, "sending", "the check is still waiting, not warning");
  second.s.publishUserMessage("a", 12, "1A 2B", { seq: 9, epoch: "e1" });
  for (let i = 0; i < 400; i++) {
    if (second.s.getOptionSessionAt("a", 10)?.sendState === "sent") break;
    await sleep(5);
  }
  const after = second.s.getOptionSessionAt("a", 10);
  assert.equal(after.sendState, "sent");
  assert.equal(after.readOnly, true);
  assert.equal(after.answeredText, "1A 2B");
  assert.equal(after.interruptedSend, false, "the answer landed, so no interruption notice");
  const done = second.h.draw({ type: second.Card, props: { agentId: "a", at: 10, tokens: second.h.tokens } });
  assert.equal(byId(second.h, done, "option-send-interrupted"), undefined);
  assert.equal(byId(second.h, done, "option-send-checking"), undefined);
});

test("S9: a reload with no timeline answer warns only after the confirmation window", async t => {
  const drafts = {};
  const first = createToolHarness("web", { agents: { a: { status: "idle" } } });
  const s1 = first.load("client/option-session.ts");
  s1.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  s1.setOptionSender(async () => { await sleep(300); });
  s1.publishAssistantReply("a", { at: 10, text: reply });
  s1.choose("a", 0, "A"); s1.choose("a", 1, "B");
  assert.equal(s1.startSendHold("a", 10, 20), true);
  await waitForSendPersisted(drafts, s1);
  assert.equal(drafts[s1.answerDraftKey("a", 10)]?.pendingSendPhase, "sending", "the fired send is persisted before unmount");
  first.unmount(); first.dispose();

  const second = reloadFixture(t, drafts, "en", 200);
  assert.equal(second.s.getOptionSessionAt("a", 10).sendState, "sending", "the card checks before it warns");
  await sleep(120);
  assert.equal(second.s.getOptionSessionAt("a", 10).sendState, "sending", "still inside the window");
  for (let i = 0; i < 400; i++) {
    if (second.s.getOptionSessionAt("a", 10).sendUnconfirmed === true) break;
    await sleep(5);
  }
  const after = second.s.getOptionSessionAt("a", 10);
  assert.equal(after.sendState, "idle");
  assert.equal(after.interruptedSend, true);
  assert.equal(after.sendUnconfirmed, true);
  assert.deepEqual(after.choices, { 0: "A", 1: "B" });
  const tree = second.h.draw({ type: second.Card, props: { agentId: "a", at: 10, tokens: second.h.tokens } });
  assert.equal(second.h.text(byId(second.h, tree, "option-send-unconfirmed")), "The last send may not have gone through. You can send again.");
  assert.equal(byId(second.h, tree, "option-send-interrupted"), undefined);
  assert.equal(second.s.startSendHold("a", 10, 20), true, "an unconfirmed send can be retried");
  assert.equal(second.s.cancelSendHold("a", 10), true);
});
