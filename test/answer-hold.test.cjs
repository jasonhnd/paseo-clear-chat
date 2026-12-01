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

function storeFixture(t) {
  const h = createToolHarness("web", { agents: { a: { status: "idle" }, b: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  return { h, s, sent };
}

test("a held send waits five seconds by default and sends once at the deadline", async t => {
  const { s, sent } = storeFixture(t);
  assert.equal(s.SEND_HOLD_MS, 5000);
  assert.equal(s.startSendHold("a", 10), true);
  const deadline = s.getOptionSessionAt("a", 10).holdUntil;
  assert.ok(deadline !== null, "the card records the deadline");
  assert.ok(deadline - Date.now() <= 5000 && deadline - Date.now() > 4800, "the window is five seconds");
  assert.equal(s.sendHoldRemaining("a", 10), 5);
  assert.equal(s.startSendHold("a", 10), false, "a second press does not start another send");
  assert.deepEqual(sent, [], "nothing leaves before the countdown ends");
  s.cancelSendHold("a", 10);
});

test("the countdown sends only when its own deadline arrives", async t => {
  const { s, sent } = storeFixture(t);
  assert.equal(s.startSendHold("a", 10, 80), true);
  await sleep(25);
  assert.deepEqual(sent, [], "still holding before the deadline");
  await sleep(220);
  assert.deepEqual(sent, [["a", "1A 2B"]]);
  assert.equal(s.getOptionSessionAt("a", 10).readOnly, true);
});

test("undo keeps the choices and the written answer and sends nothing", async t => {
  const { s, sent } = storeFixture(t);
  s.openCustom("a", 1);
  s.setCustomDraft("a", 1, "my own answer");
  assert.equal(s.confirmCustom("a", 1), "confirmed");
  const before = s.getOptionSessionAt("a", 10);
  assert.equal(s.startSendHold("a", 10, 40), true);
  assert.equal(s.cancelSendHold("a", 10), true);
  await sleep(80);
  assert.deepEqual(sent, [], "an undone send never leaves");
  const after = s.getOptionSessionAt("a", 10);
  assert.deepEqual(after.choices, before.choices);
  assert.deepEqual(after.customConfirmed, before.customConfirmed);
  assert.deepEqual(after.customDrafts, before.customDrafts);
  assert.equal(after.holdUntil, null);
});

test("send now sends immediately and leaves no second send behind", async t => {
  const { s, sent } = storeFixture(t);
  assert.equal(s.startSendHold("a", 10, 200), true);
  await s.sendHeldAnswer("a", 10);
  assert.deepEqual(sent, [["a", "1A 2B"]], "the held answer leaves once");
  assert.equal(s.sendHoldRemaining("a", 10), null);
  await sleep(250);
  assert.equal(sent.length, 1, "the cancelled countdown does not send again");
});

test("closing the card and switching conversations sends to the original conversation", async t => {
  const { h, s, sent } = storeFixture(t);
  assert.equal(s.startSendHold("a", 10, 40), true);
  // The panel closes and another conversation publishes a card before the deadline.
  h.unmount();
  s.publishAssistantReply("b", { at: 20, text: reply });
  await sleep(220);
  assert.deepEqual(sent, [["a", "1A 2B"]], "the answer stays with the conversation it belongs to");
});

function cardFixture(t, preferences = {}) {
  const h = createToolHarness("web", { locale: "en", width: 1280, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: true, ...preferences } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  s.publishAssistantReply("a", { at: 10, text: reply });
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  return { h, s, sent, draw };
}

test("the card shows the countdown with Undo and Send now instead of Send", async t => {
  const { h, s, sent, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  let tree = draw();
  byId(h, tree, "option-send").props.onPress();
  tree = draw();
  assert.equal(byId(h, tree, "option-send"), undefined, "Send is replaced during the countdown");
  assert.ok(byId(h, tree, "option-send-hold"));
  assert.equal(h.text(byId(h, tree, "option-hold-countdown")), "Sending in 5s");
  assert.equal(h.text(byId(h, tree, "option-hold-undo")), "Undo");
  assert.equal(h.text(byId(h, tree, "option-hold-send")), "Send now");
  assert.deepEqual(sent, [], "pressing Send no longer sends at once");

  byId(h, tree, "option-hold-undo").props.onPress();
  tree = draw();
  assert.ok(byId(h, tree, "option-send"), "Undo brings the Send control back");
  assert.equal(h.text(byId(h, tree, "option-send")), "Send 1A 2B");
  assert.equal(s.getOptionSessionAt("a", 10).choices[0], "A");
  assert.equal(s.getOptionSessionAt("a", 10).choices[1], "B");
  assert.deepEqual(sent, []);
});

test("the card's written answer survives Undo", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.openCustom("a", 1);
  s.setCustomDraft("a", 1, "my own answer");
  s.confirmCustom("a", 1);
  let tree = draw();
  byId(h, tree, "option-send").props.onPress();
  tree = draw();
  byId(h, tree, "option-hold-undo").props.onPress();
  tree = draw();
  assert.equal(byId(h, tree, "option-custom-input").props.value, "my own answer", "the written answer is still in the panel");
  assert.equal(s.getOptionSessionAt("a", 10).customConfirmed[1], "my own answer");
});

test("Send now in the card sends once and leaves the read-only card", async t => {
  const { h, s, sent, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  let tree = draw();
  byId(h, tree, "option-send").props.onPress();
  tree = draw();
  byId(h, tree, "option-hold-send").props.onPress();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [["a", "1A 2B"]]);
  tree = draw();
  assert.equal(byId(h, tree, "option-send"), undefined);
  assert.ok(byId(h, tree, "option-answered"));
});

test("switching the setting off sends immediately", async t => {
  const { h, s, sent, draw } = cardFixture(t, { sendHold: false });
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  const tree = draw();
  byId(h, tree, "option-send").props.onPress();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [["a", "1A 2B"]]);
  assert.equal(s.getOptionSessionAt("a", 10).holdUntil, null);
});

test("a message typed during the hold neither cancels nor becomes the answer", async t => {
  const { s, sent } = storeFixture(t);
  assert.equal(s.startSendHold("a", 10, 50), true);
  s.publishUserMessage("a", 11, "hold on, one more thing");
  const during = s.getOptionSessionAt("a", 10);
  assert.equal(during.readOnly, false, "the held card stays in its countdown");
  assert.notEqual(during.holdUntil, null);
  assert.deepEqual(during.choices, { 0: "A", 1: "B" }, "the choices stay");
  await sleep(200);
  assert.deepEqual(sent, [["a", "1A 2B"]], "the snapshot leaves for the original conversation");
  const after = s.getOptionSessionAt("a", 10);
  assert.equal(after.readOnly, true);
  assert.equal(after.answeredText, "1A 2B", "the card records its own answer, not the typed message");
  assert.deepEqual(after.choices, { 0: "A", 1: "B" });
});

test("the card after a held send shows the snapshot, not the message typed meanwhile", async t => {
  const { h, s, sent, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  assert.equal(s.startSendHold("a", 10, 40), true);
  s.publishUserMessage("a", 11, "hold on, one more thing");
  await sleep(200);
  assert.deepEqual(sent, [["a", "1A 2B"]]);
  const tree = draw();
  assert.equal(h.text(byId(h, tree, "option-answered")), "Answered in the chat: 1A 2B");
});

test("two cards counting down in one conversation both send, one after the other", async t => {
  const h = createToolHarness("web", { agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); await sleep(40); });
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.publishAssistantReply("a", { at: 20, text: reply });
  s.choose("a", 0, "A", 10); s.choose("a", 1, "B", 10);
  s.choose("a", 0, "B", 20); s.choose("a", 1, "A", 20);
  assert.equal(s.startSendHold("a", 10, 20), true);
  assert.equal(s.startSendHold("a", 20, 30), true);
  await sleep(420);
  assert.deepEqual(sent, [["a", "1A 2B"], ["a", "1B 2A"]], "the second card waits for the first instead of vanishing");
  for (const at of [10, 20]) {
    const session = s.getOptionSessionAt("a", at);
    assert.equal(session.readOnly, true, `card ${at} settled`);
    assert.equal(session.error, null, `card ${at} reports no error`);
    assert.notEqual(session.answeredText, null, `card ${at} records its answer`);
  }
});
