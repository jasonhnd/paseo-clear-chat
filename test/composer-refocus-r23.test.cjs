const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const tick = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));

const threeQuestions = "1) One?\nA Alpha\nB Beta\n\n2) Two?\nA Alpha\nB Beta\n\n3) Three?\nA Alpha\nB Beta\n\nReply with a letter for each.";

// Same harness shape as composer-refocus-r22.test.cjs: a fake composer whose
// focus() lands the (fake) document focus on the composer element, plus the
// ability to move focus outside the card. Platform comes from the harness
// argument (Platform.OS), so "ios"/"android" exercise the non-web branches.
async function fixture(t, { platform = "ios", sendHold = false, queueCards = false, reply = "Pick?\nA Alpha\nB Beta\n\nReply: A" } = {}) {
  let prompt = "", cursor = 0, sent = 0, focusCalls = 0;
  const calls = [];
  const composerElement = { tagName: "TEXTAREA", getAttribute: (name) => name === "data-testid" ? "composer" : null };
  const composer = {
    get prompt() { return prompt; },
    get selection() { return { start: cursor, end: cursor }; },
    setPrompt(text) { prompt = text; },
    insertText(text) { calls.push(["insertText", text]); prompt = prompt.slice(0, cursor) + text + prompt.slice(cursor); cursor += text.length; },
    focus: async () => { focusCalls++; calls.push(["focus", prompt]); globals.document.activeElement = composerElement; },
  };
  const globals = { document: { body: { tagName: "BODY" }, activeElement: null } };
  globals.document.activeElement = globals.document.body;
  const h = createToolHarness(platform, {
    width: 390,
    agents: { a: { status: "idle" } },
    globals,
    useComposers: () => [composer],
    preferences: { sendHold },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const session = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  session.setOptionSender(async (agentId, text) => { sent++; calls.push(["send", text]); session.publishUserMessage(agentId, 2, text); });
  session.publishAssistantReply("a", { at: 1, text: reply });
  const queue = queueCards ? {
    title: "Queue conversation",
    send: async (agentId, text) => { sent++; calls.push(["send", text]); session.publishUserMessage(agentId, 2, text); },
    blocked: null, queueing: false, isCurrent: () => true, focusOptionsOnOpen: true,
  } : undefined;
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 1, tokens: h.tokens, ...(queue ? { surface: "queue", queue } : {}) } });
  const get = id => byId(h, draw(), id);
  const press = id => { const node = get(id); assert.ok(node, `missing ${id}`); node.props.onPress(); };
  return {
    h, session, draw, get, press, calls, globals, composerElement,
    setDraft(text) { prompt = text; cursor = text.length; },
    focusElsewhere() { globals.document.activeElement = { tagName: "BUTTON", getAttribute: (name) => name === "data-testid" ? "option-elsewhere" : null }; },
    activeElement: () => globals.document.activeElement,
    get prompt() { return prompt; },
    get sent() { return sent; },
    get focusCalls() { return focusCalls; },
  };
}

for (const platform of ["ios", "android"]) {
  test(`${platform}: a direct send focuses the composer once`, async t => {
    const f = await fixture(t, { platform, sendHold: false });
    f.setDraft("keep typing");
    f.press("option-row-A");
    f.draw();
    await tick();
    f.press("option-send");
    await tick(30);
    f.draw();
    await tick(30);
    assert.equal(f.sent, 1);
    assert.equal(f.focusCalls, 1, "composer focus was called exactly once after the direct send");
    assert.equal(f.activeElement(), f.composerElement, "focus landed in the composer, not on body");
    assert.equal(f.prompt, "keep typing", "an existing draft is not cleared by sending");
  });
}

test("ios: the send-hold expiring on its own focuses the composer", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10_000 });
  const f = await fixture(t, { platform: "ios", sendHold: true });
  t.after(() => f.session.abortSendHolds());
  f.setDraft("keep typing");
  f.press("option-row-A");
  f.draw();
  t.mock.timers.tick(10);
  f.press("option-send");
  assert.notEqual(f.session.getOptionSessionAt("a", 1).holdUntil, null, "the undo window is on");
  f.draw();
  t.mock.timers.tick(5000);
  await new Promise(setImmediate);
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  f.draw();
  t.mock.timers.tick(10);
  assert.equal(f.session.getOptionSessionAt("a", 1).readOnly, true);
  assert.equal(f.sent, 1);
  assert.equal(f.focusCalls, 1, "composer focus was called exactly once after the hold expired");
  assert.equal(f.activeElement(), f.composerElement, "focus landed in the composer, not on body");
  assert.equal(f.prompt, "keep typing", "an existing draft is not cleared by sending");
});

test("ios: pressing send-now during the undo window focuses the composer", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10_000 });
  const f = await fixture(t, { platform: "ios", sendHold: true });
  t.after(() => f.session.abortSendHolds());
  f.setDraft("keep typing");
  f.press("option-row-A");
  f.draw();
  t.mock.timers.tick(10);
  f.press("option-send");
  assert.notEqual(f.session.getOptionSessionAt("a", 1).holdUntil, null, "the undo window is on");
  f.draw();
  f.press("option-hold-send");
  await new Promise(setImmediate);
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  f.draw();
  t.mock.timers.tick(10);
  assert.equal(f.session.getOptionSessionAt("a", 1).readOnly, true, "the answer left on send-now");
  assert.equal(f.sent, 1);
  assert.equal(f.focusCalls, 1, "composer focus was called exactly once after send-now");
  assert.equal(f.activeElement(), f.composerElement, "focus landed in the composer, not on body");
  assert.equal(f.prompt, "keep typing", "an existing draft is not cleared by sending");
});

test("android: a partial send focuses the composer once", async t => {
  const f = await fixture(t, { platform: "android", sendHold: false, reply: threeQuestions });
  f.setDraft("keep typing");
  f.press("option-row-A");
  f.draw();
  await tick();
  f.press("option-send-answered");
  await tick(30);
  f.draw();
  await tick(30);
  assert.deepEqual(f.calls.filter(call => call[0] === "send"), [["send", "1A"]], "only the answered question left");
  assert.equal(f.session.getOptionSessionAt("a", 1).readOnly, true, "the partial send leaves the card read-only");
  assert.equal(f.focusCalls, 1, "composer focus was called exactly once after the partial send");
  assert.equal(f.activeElement(), f.composerElement, "focus landed in the composer, not on body");
  assert.equal(f.prompt, "keep typing", "an existing draft is not cleared by sending");
});

test("ios: the send-hold expiring never steals focus the user already moved outside the card", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10_000 });
  const f = await fixture(t, { platform: "ios", sendHold: true });
  t.after(() => f.session.abortSendHolds());
  f.press("option-row-A");
  f.draw();
  t.mock.timers.tick(10);
  f.press("option-send");
  assert.notEqual(f.session.getOptionSessionAt("a", 1).holdUntil, null, "the undo window is on");
  f.draw();
  f.focusElsewhere();
  t.mock.timers.tick(5000);
  await new Promise(setImmediate);
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  f.draw();
  t.mock.timers.tick(10);
  assert.equal(f.session.getOptionSessionAt("a", 1).readOnly, true);
  assert.equal(f.sent, 1);
  assert.equal(f.focusCalls, 0, "the composer was not focused over the user's new place");
  assert.equal(f.activeElement()?.getAttribute?.("data-testid"), "option-elsewhere", "focus stayed where the user put it");
});

test("ios: a queue card send never focuses the composer", async t => {
  const f = await fixture(t, { platform: "ios", sendHold: false, queueCards: true });
  f.setDraft("keep typing");
  f.press("option-row-A");
  f.draw();
  await tick();
  assert.equal(f.focusCalls, 0, "opening the queue card does not focus the composer either");
  f.press("option-send");
  await tick(30);
  f.draw();
  await tick(30);
  assert.equal(f.sent, 1, "the queue card's answer still left");
  assert.equal(f.focusCalls, 0, "a queue card send never focuses the composer");
  assert.notEqual(f.activeElement(), f.composerElement, "focus never landed in the composer");
  assert.equal(f.prompt, "keep typing", "an existing draft is not cleared by sending");
});

test("ios: opening a card does not focus the composer", async t => {
  const f = await fixture(t, { platform: "ios" });
  f.draw();
  await tick(30);
  assert.equal(f.focusCalls, 0, "opening the card must not focus the composer");
});

test("ios: a card that comes back with a follow-up pending never focuses the composer", async t => {
  // The held answer leaves while the card is unmounted (the host closes the
  // popover), so the pending refocus entry is still armed when the card comes
  // back. If the user has already opened a follow-up (add-note) on it, the
  // read-only commit must drop the entry without focusing.
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10_000 });
  const f = await fixture(t, { platform: "ios", sendHold: true });
  t.after(() => f.session.abortSendHolds());
  f.press("option-row-A");
  f.draw();
  t.mock.timers.tick(10);
  f.press("option-send");
  assert.notEqual(f.session.getOptionSessionAt("a", 1).holdUntil, null, "the undo window is on");
  f.draw();
  f.h.unmount();
  t.mock.timers.tick(5000);
  await new Promise(setImmediate);
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  assert.equal(f.sent, 1, "the held answer left while the card was gone");
  assert.equal(f.session.getOptionSessionAt("a", 1).readOnly, true);
  assert.equal(f.session.openAnswerFollowup("a", 1, "note"), true, "the follow-up editor opens on the returned card");
  f.draw();
  t.mock.timers.tick(10);
  assert.ok(f.session.getOptionSessionAt("a", 1).postSend, "the card carries its follow-up");
  assert.equal(f.focusCalls, 0, "a card with a follow-up never focuses the composer");
  assert.notEqual(f.activeElement(), f.composerElement, "focus never landed in the composer");
  // openAnswerFollowup's persist may schedule a write; let real timers drain it.
  t.mock.timers.reset();
  f.session.closeAnswerFollowup("a", 1);
  f.draw();
  await tick(30);
  assert.equal(f.focusCalls, 0, "closing the follow-up afterwards still never focuses the composer");
});
