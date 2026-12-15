const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const tick = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));

async function fixture(t, { platform = "ios", composerFocus = "ok", sendHold = false } = {}) {
  let prompt = "", cursor = 0, sent = 0, focusCalls = 0;
  const calls = [];
  const composerElement = { tagName: "TEXTAREA", getAttribute: (name) => name === "data-testid" ? "composer" : null };
  const composer = {
    get prompt() { return prompt; },
    get selection() { return { start: cursor, end: cursor }; },
    setPrompt(text) { prompt = text; },
    insertText(text) { calls.push(["insertText", text]); prompt = prompt.slice(0, cursor) + text + prompt.slice(cursor); cursor += text.length; },
  };
  if (composerFocus === "ok") composer.focus = async () => { focusCalls++; calls.push(["focus", prompt]); globals.document.activeElement = composerElement; };
  if (composerFocus === "reject") composer.focus = async () => { focusCalls++; throw new Error("host refused focus"); };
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
  session.publishAssistantReply("a", { at: 1, text: "Pick?\nA Alpha\nB Beta\n\nReply: A" });
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 1, tokens: h.tokens } });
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

test("inserting a saved reply focuses the composer and keeps existing text", async t => {
  const f = await fixture(t);
  f.setDraft("my own words");
  f.press("saved-reply-2");
  assert.equal(f.prompt, "my own words Continue");
  assert.equal(f.focusCalls, 1);
  assert.deepEqual(f.calls, [["insertText", " Continue"], ["focus", "my own words Continue"]]);
  assert.equal(f.sent, 0);
});

test("sending the last answer focuses the composer, not the question tab", async t => {
  const f = await fixture(t, { platform: "web" });
  f.setDraft("keep typing");
  f.press("option-row-A");
  f.draw();
  await tick();
  f.press("option-send");
  await tick(30);
  f.draw();
  await tick(30);
  assert.equal(f.sent, 1);
  assert.ok(f.focusCalls >= 1, "composer focus was called after send");
  assert.equal(f.activeElement(), f.composerElement, "focus landed in the composer, not on body");
  assert.equal(f.prompt, "keep typing", "an existing draft is not cleared by sending");
});

test("opening a card does not steal focus from its options", async t => {
  const f = await fixture(t, { platform: "web" });
  f.draw();
  await tick(30);
  assert.equal(f.focusCalls, 0, "opening the card must not focus the composer");
});

test("a composer without focus never breaks inserting a saved reply", async t => {
  const f = await fixture(t, { composerFocus: "missing" });
  f.setDraft("hello");
  f.press("saved-reply-2");
  assert.equal(f.prompt, "hello Continue");
  assert.equal(f.focusCalls, 0);
});

test("a rejecting composer focus never breaks inserting a saved reply", async t => {
  const f = await fixture(t, { composerFocus: "reject" });
  f.setDraft("hello");
  f.press("saved-reply-2");
  assert.equal(f.prompt, "hello Continue");
  assert.equal(f.focusCalls, 1);
  assert.equal(f.sent, 0);
});

test("a composer without focus never breaks sending the answer", async t => {
  const f = await fixture(t, { platform: "web", composerFocus: "missing" });
  f.press("option-row-A");
  f.draw();
  await tick();
  f.press("option-send");
  await tick(30);
  f.draw();
  await tick(30);
  assert.equal(f.sent, 1);
  assert.equal(f.session.getOptionSessionAt("a", 1).readOnly, true);
});

test("the send-hold expiring on its own focuses the composer", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10_000 });
  const f = await fixture(t, { platform: "web", sendHold: true });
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

test("the send-hold expiring on its own never steals focus the user already moved", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10_000 });
  const f = await fixture(t, { platform: "web", sendHold: true });
  t.after(() => f.session.abortSendHolds());
  f.press("option-row-A");
  f.draw();
  t.mock.timers.tick(10);
  f.press("option-send");
  assert.notEqual(f.session.getOptionSessionAt("a", 1).holdUntil, null, "the undo window is on");
  f.draw();
  const elsewhere = f.activeElement();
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
  assert.notEqual(f.activeElement(), elsewhere);
});

test("undoing the send hold never focuses the composer", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10_000 });
  const f = await fixture(t, { platform: "web", sendHold: true });
  t.after(() => f.session.abortSendHolds());
  f.setDraft("keep typing");
  f.press("option-row-A");
  f.draw();
  t.mock.timers.tick(10);
  f.press("option-send");
  assert.notEqual(f.session.getOptionSessionAt("a", 1).holdUntil, null, "the undo window is on");
  f.draw();
  f.press("option-hold-undo");
  f.draw();
  assert.equal(f.session.getOptionSessionAt("a", 1).holdUntil, null, "undo closed the window");
  assert.equal(f.session.getOptionSessionAt("a", 1).sendState, "undone");
  t.mock.timers.tick(5000);
  await new Promise(setImmediate);
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  f.draw();
  t.mock.timers.tick(10);
  assert.equal(f.session.getOptionSessionAt("a", 1).readOnly, false);
  assert.equal(f.sent, 0, "nothing was sent after undo");
  assert.equal(f.focusCalls, 0, "the composer was never focused after undo");
  assert.notEqual(f.activeElement(), f.composerElement, "focus never landed in the composer");
  assert.equal(f.prompt, "keep typing", "an existing draft is not cleared by undoing");
});

test("a card that unmounts while its held answer leaves still focuses the composer", async t => {
  // The host closes the card's popover when the held answer is dispatched, so the card
  // unmounts and the same card (same agentId and turn) comes back read-only a moment
  // later. The pending refocus must survive that unmount and be taken by the new card.
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10_000 });
  const f = await fixture(t, { platform: "web", sendHold: true });
  t.after(() => f.session.abortSendHolds());
  f.setDraft("keep typing");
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
  f.draw();
  t.mock.timers.tick(10);
  assert.equal(f.session.getOptionSessionAt("a", 1).readOnly, true, "the answer left on expiry");
  assert.equal(f.sent, 1);
  assert.equal(f.focusCalls, 1, "the composer was focused after the card came back");
  assert.equal(f.activeElement(), f.composerElement, "focus landed in the composer, not on body");
  assert.equal(f.prompt, "keep typing", "an existing draft is not cleared by sending");
});

test("resolving a direct send after the card closed never focuses the composer", async t => {
  // Undo window off. The user closes the popover, or leaves the conversation, before the
  // host confirms. Resolving must not call composer.focus(): the host opens that agent's
  // tab when the composer is not on screen. The entry stays for the card that comes back,
  // and that card still leaves the cursor where the user put it.
  const f = await fixture(t, { platform: "web", sendHold: false });
  let release;
  f.session.setOptionSender(() => new Promise(resolve => { release = resolve; }));
  f.setDraft("keep typing");
  f.press("option-row-A");
  f.draw();
  await tick();
  f.press("option-send");
  await tick();
  assert.equal(f.session.getOptionSessionAt("a", 1).readOnly, false, "the host has not confirmed yet");
  f.h.unmount();
  f.globals.document.activeElement = f.globals.document.body;
  release();
  await tick(30);
  assert.equal(f.focusCalls, 0, "a closed card must not focus the composer when the send resolves");
  f.globals.document.activeElement = f.composerElement;
  f.draw();
  await tick(30);
  assert.equal(f.focusCalls, 0, "coming back while the user is already in the composer still does not focus");
  assert.equal(f.prompt, "keep typing", "an existing draft is not cleared by sending");
});

test("reopening the same card after a direct send focuses the composer once when focus fell back to the body", async t => {
  // Kept on purpose: the registration outlives the close, and the card that comes
  // back consumes it when focus is on the body. The case above only covers coming
  // back while the user is already in the composer, which must not steal focus.
  const f = await fixture(t, { platform: "web", sendHold: false });
  let release;
  f.session.setOptionSender(() => new Promise(resolve => { release = resolve; }));
  f.setDraft("keep typing");
  f.press("option-row-A");
  f.draw();
  await tick();
  f.press("option-send");
  await tick();
  f.h.unmount();
  f.globals.document.activeElement = f.globals.document.body;
  release();
  await tick(30);
  assert.equal(f.focusCalls, 0, "a closed card does not focus when the send resolves");
  f.draw();
  await tick(30);
  assert.equal(f.focusCalls, 1, "reopening with focus on the body focuses the composer once");
  assert.equal(f.activeElement(), f.composerElement, "focus landed in the composer, not on the body");
  f.h.unmount();
  f.globals.document.activeElement = f.globals.document.body;
  f.draw();
  await tick(30);
  assert.equal(f.focusCalls, 1, "opening that card again does not focus a second time");
  assert.equal(f.prompt, "keep typing", "an existing draft is not cleared by sending");
});

test("a send that fails after the undo window drops the pending focus entry", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10_000 });
  const f = await fixture(t, { platform: "web", sendHold: true });
  t.after(() => f.session.abortSendHolds());
  f.session.setOptionSender(async () => { throw new Error("host refused"); });
  f.press("option-row-A");
  f.draw();
  t.mock.timers.tick(10);
  f.press("option-send");
  f.draw();
  t.mock.timers.tick(5000);
  await new Promise(setImmediate);
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  f.draw();
  assert.equal(f.session.getOptionSessionAt("a", 1).readOnly, false, "a refused send stays editable");
  assert.equal(f.focusCalls, 0, "a refused send never focuses the composer");
  f.globals.document.activeElement = f.globals.document.body;
  f.session.publishUserMessage("a", 2, "1A");
  f.draw();
  t.mock.timers.tick(10);
  assert.equal(f.focusCalls, 0, "a failed send must not refocus when the card later turns read-only");
});

