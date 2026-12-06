const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The card can open the reply it came from. The question parser deliberately keeps only
// the lines between a question and its first option, so the paragraphs before the first
// question and after the last option never reach the card. The viewer shows the reply
// exactly as the host delivered it: no re-parse, no trimming.

const intro = "Two plans are on the table.";
const q1 = "1) Which plan?";
const q1Options = "A Fast but changes the API\nB Slower but keeps the API";
const q2 = "2) When should it land?";
const q2Options = "A This week\nB Next month";
const outro = "Reply with one letter per question.";
const replyText = [intro, "", q1, q1Options, "", q2, q2Options, "", outro].join("\n");
// Leading and trailing blank lines must reach the viewer untouched: the button decides
// on trimmed text, but the viewer must not hand a trimmed reply to the host renderer.
const paddedReply = `\n\n${replyText}\n\n`;

const fourQuestions = [
  "1) Which plan?",
  "A Fast",
  "B Slow",
  "",
  "2) Which week?",
  "A This week",
  "B Next month",
  "",
  "3) Which owner?",
  "A Me",
  "B You",
  "",
  "4) Which note?",
  "A Short",
  "B Long",
  "",
  "Reply: A",
].join("\n");

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const settle = () => new Promise(resolve => setImmediate(resolve));
// Let the card's zero-delay focus callback run even when setImmediate wins the race.
const settleFocus = async () => { await settle(); await new Promise(resolve => setTimeout(resolve, 5)); };
const otherReply = ["1) Which replacement?", "A Keep the old", "B Take the new"].join("\n");
const arrow = () => ({
  key: "ArrowRight",
  nativeEvent: {},
  currentTarget: { querySelector: () => null },
  preventDefault() {},
  stopPropagation() {},
});

// The nearest ancestor whose direct children include the node with this testID.
function parentOf(tree, id) {
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const found = parentOf(child, id);
      if (found) return found;
    }
    return undefined;
  }
  if (!tree || typeof tree !== "object") return undefined;
  const children = tree.props?.children;
  const list = Array.isArray(children) ? children : [children];
  if (list.some(child => child && typeof child === "object" && child.props?.testID === id)) return tree;
  for (const child of list) {
    const found = parentOf(child, id);
    if (found) return found;
  }
  return undefined;
}

function fixture(t, {
  platform = "web",
  locale = "en",
  width = 390,
  context = true,
  queue = false,
  reply = paddedReply,
  preferences = {},
} = {}) {
  const h = createToolHarness(platform, {
    locale,
    width,
    agents: { a: { status: "idle" } },
    preferences: { showAnswerCard: true, ...preferences },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const session = h.load("client/option-session.ts");
  const contexts = h.load("client/answer-context.ts");
  const at = 20;
  session.publishAssistantReply("a", { at, text: reply }, queue);
  if (context) {
    contexts.publishCardContexts("a", contexts.buildCardContexts([
      { at: 1, type: "user_message", text: "Compare the two plans" },
      { at: 2, type: "tool_call", detail: { type: "shell" } },
      { at, type: "assistant_message", text: reply },
    ]));
  }
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const queueControl = queue ? {
    title: "Review",
    send: async () => {},
    blocked: null,
    queueing: false,
    isCurrent: () => true,
    focusOptionsOnOpen: false,
  } : undefined;
  const drawAt = (value = at) => h.draw({ type: Card, props: {
    agentId: "a",
    at: value,
    tokens: h.tokens,
    ...(queue ? { surface: "queue", queue: queueControl } : {}),
  } });
  const one = (id, tree) => byId(h, tree ?? drawAt(), id);
  const press = (id, tree) => {
    const control = one(id, tree);
    assert.ok(control, id);
    assert.equal(Boolean(control.props.disabled), false, id);
    control.props.onPress();
    return drawAt();
  };
  const current = (value = at) => session.getOptionSessionAt("a", value);
  return { h, session, at, drawAt, one, press, current, queueControl };
}

test("the card offers the turn's reply inside the context block", t => {
  const f = fixture(t);
  const tree = f.drawAt();
  const button = f.one("option-reply-open", tree);
  assert.ok(button, "the reply button is missing");
  assert.equal(f.h.text(button), "Read this turn's reply");
  assert.equal(button.props.accessibilityRole, "button");
  assert.equal(button.props.accessibilityState.expanded, false);
  // The button must sit in the context block itself, after both grey lines, and only once.
  const contextBlock = parentOf(tree, "option-reply-open");
  assert.equal(contextBlock.props.testID, "option-context");
  assert.ok(f.one("option-context-asked", tree), "the asked line is missing");
  assert.ok(f.one("option-context-turn", tree), "the turn line is missing");
  const ids = f.h.nodes(contextBlock, node => typeof node.props.testID === "string").map(node => node.props.testID);
  assert.equal(ids.filter(id => id === "option-reply-open").length, 1, "the entry is drawn more than once");
  assert.ok(ids.indexOf("option-context-asked") < ids.indexOf("option-context-turn"), "the asked line follows the turn line");
  assert.ok(ids.indexOf("option-context-turn") < ids.indexOf("option-reply-open"), "the entry precedes the grey lines");
});

test("the viewer shows the whole reply, including paragraphs the card drops", t => {
  const f = fixture(t);
  const cardText = f.h.text(f.one("option-card"));
  assert.ok(!cardText.includes(intro), "the card itself should not carry the opening paragraphs");
  assert.ok(!cardText.includes(outro), "the card itself should not carry the closing paragraph");
  f.press("option-reply-open");
  const modal = f.h.nodes(f.drawAt(), node => node.type === "SDK.Modal")[0];
  assert.ok(modal, "the reply viewer did not open");
  assert.equal(modal.props.title, "This turn's reply");
  const body = f.one("option-reply-body");
  assert.ok(body, "the viewer body is missing");
  // The host Markdown node gets the original string, not a trimmed or re-joined copy.
  const markdowns = f.h.nodes(body, node => node.props.testID === "sdk-markdown");
  assert.equal(markdowns.length, 1, "the body does not hand the reply to one Markdown node");
  assert.equal(markdowns[0].props.children, paddedReply, "the viewer hands a rewritten string to Markdown");
  // Every line stays byte-for-byte, including the leading and trailing blank lines,
  // the repeated question and the option text.
  assert.equal(f.h.text(body), paddedReply, "the viewer trims or rewrites the host text");
});

test("closing the viewer keeps the choices, the current question and the draft", async t => {
  const f = fixture(t);
  f.press("option-row-A");
  f.press("option-question-1");
  f.press("option-row-C");
  let input = f.one("option-custom-input");
  assert.ok(input, "the written answer did not open");
  input.props.onChangeText("My own plan");
  const before = f.current();
  assert.deepEqual(before.choices, { 0: "A" });
  assert.equal(before.activeQuestion, 1);
  assert.equal(before.customDrafts[1], "My own plan");
  f.press("option-reply-open");
  let focusCalls = 0;
  f.one("option-reply-open").props.ref({ isConnected: true, focus: () => { focusCalls += 1; } });
  const opened = f.current();
  assert.deepEqual(opened.choices, before.choices, "opening the viewer changes the answers");
  assert.equal(opened.activeQuestion, before.activeQuestion, "opening the viewer moves the card");
  assert.equal(opened.customDrafts[1], "My own plan");
  const modal = f.h.nodes(f.drawAt(), node => node.type === "SDK.Modal")[0];
  modal.props.onOpenChange(false);
  const tree = f.drawAt();
  assert.equal(f.one("option-reply-body", tree), undefined, "the viewer stays mounted after closing");
  await settleFocus();
  assert.equal(focusCalls, 1, "focus did not return to the entry");
  const after = f.current();
  assert.deepEqual(after.choices, before.choices);
  assert.equal(after.activeQuestion, before.activeQuestion);
  assert.equal(after.customDrafts[1], "My own plan", "closing the viewer dropped the draft");
  assert.equal(after.customOpen[1], true, "closing the viewer closed the written answer");
  assert.equal(f.one("option-question-1", tree).props.accessibilityState.selected, true);
});

test("the viewer carries no answer controls", t => {
  const f = fixture(t);
  f.press("option-reply-open");
  const modal = f.h.nodes(f.drawAt(), node => node.type === "SDK.Modal")[0];
  assert.ok(modal, "the reply viewer did not open");
  const ids = f.h.nodes(modal, node => typeof node.props.testID === "string").map(node => node.props.testID);
  assert.ok(ids.includes("option-reply-body"), "the modal does not contain the viewer body");
  assert.ok(!ids.includes("option-send"), "the viewer carries Send");
  assert.ok(!ids.includes("option-send-answered"), "the viewer carries Send answered");
  assert.ok(!ids.includes("option-custom-input"), "the viewer carries the written answer");
  assert.ok(!ids.includes("option-dismiss"), "the viewer carries Not options");
  assert.equal(ids.filter(id => id.startsWith("option-row-")).length, 0, "the viewer carries an option row");
});

test("an answered read-only card still shows the turn's reply", async t => {
  const f = fixture(t);
  f.session.publishUserMessage("a", 21, "1A 2B");
  await settle();
  const session = f.current();
  assert.equal(session.readOnly, true);
  const tree = f.drawAt();
  const button = f.one("option-reply-open", tree);
  assert.ok(button, "a read-only card loses the reply button");
  // Only the inert answer controls are disabled; the viewer entry stays operable.
  assert.equal(f.one("option-card", tree).props.accessibilityState?.disabled, undefined);
  assert.equal(f.one("option-row-B", tree).props.accessibilityState.disabled, true);
  f.press("option-reply-open");
  assert.ok(f.one("option-reply-body"), "a read-only card cannot open the reply");
});

test("the viewer is bounded on a wide window and full width on a phone", t => {
  const wide = fixture(t, { platform: "web", width: 1440 });
  wide.press("option-reply-open");
  assert.equal(wide.one("option-reply-body").props.style.maxWidth, 720);
  const phone = fixture(t, { platform: "ios", width: 390 });
  phone.press("option-reply-open");
  assert.equal(phone.one("option-reply-body").props.style.maxWidth, undefined);
});

test("the button and the title speak each language", t => {
  for (const [locale, open, title] of [
    ["zh-CN", "看这一轮原话", "这一轮它说的"],
    ["ja", "このターンの返信を読む", "このターンの返信"],
  ]) {
    const f = fixture(t, { locale });
    assert.equal(f.h.text(f.one("option-reply-open")), open);
    f.press("option-reply-open");
    const modal = f.h.nodes(f.drawAt(), node => node.type === "SDK.Modal")[0];
    assert.equal(modal.props.title, title);
  }
});

test("a queue card without a cached context block still offers the reply", t => {
  const f = fixture(t, { context: false, queue: true });
  const tree = f.drawAt();
  assert.equal(f.one("option-context", tree), undefined, "the fixture still has a context block");
  const button = f.one("option-reply-open", tree);
  assert.ok(button, "the queue card loses the reply entry");
  assert.equal(parentOf(tree, "option-reply-open").props.testID, "option-reply-entry");
  f.press("option-reply-open");
  assert.equal(f.h.text(f.one("option-reply-body")), paddedReply);
});

test("hiding the context lines does not hide the reply entry", t => {
  const f = fixture(t, { preferences: { showAnswerContext: false } });
  const tree = f.drawAt();
  assert.equal(f.one("option-context", tree), undefined, "the context block is still drawn");
  const button = f.one("option-reply-open", tree);
  assert.ok(button, "turning the context switch off hid the reply entry");
  assert.equal(parentOf(tree, "option-reply-open").props.testID, "option-reply-entry");
  f.press("option-reply-open");
  assert.ok(f.one("option-reply-body"));
});

test("an empty or blank reply has no entry and closes an open viewer", t => {
  const f = fixture(t);
  for (const text of ["", "   \n\t "]) {
    // Each blank form gets its own open viewer, so one branch cannot hide the other.
    f.press("option-reply-open");
    assert.ok(f.one("option-reply-body"), `the viewer did not open before ${JSON.stringify(text)}`);
    f.current().replyText = text;
    let tree = f.drawAt();
    assert.equal(f.one("option-reply-open", tree), undefined, `an entry survived ${JSON.stringify(text)}`);
    assert.equal(f.one("option-reply-body", tree), undefined, `the viewer stayed open for ${JSON.stringify(text)}`);
    // Bringing the text back must not re-open the viewer that this blank reply closed.
    f.current().replyText = paddedReply;
    tree = f.drawAt();
    assert.ok(f.one("option-reply-open", tree), `the entry did not return after ${JSON.stringify(text)}`);
    assert.equal(f.one("option-reply-body", tree), undefined, "the viewer reopened when the reply came back");
    assert.equal(f.one("option-reply-open", tree).props.accessibilityState.expanded, false);
  }
});

test("leaving the card closes the viewer", t => {
  const f = fixture(t);
  f.press("option-reply-open");
  assert.ok(f.one("option-reply-body"));
  // The next card is not there yet: the card unmounts, and its viewer must not return
  // when the earlier card is drawn again.
  const missing = f.drawAt(21);
  assert.equal(byId(f.h, missing, "option-card"), undefined, "a card appeared without a reply");
  const back = f.drawAt(20);
  assert.ok(f.one("option-card", back));
  assert.equal(f.one("option-reply-body", back), undefined, "the viewer reopened after the card changed");
  assert.equal(f.one("option-reply-open", back).props.accessibilityState.expanded, false);
});

test("replacing the reply at the same time closes the viewer instead of swapping its text", t => {
  const f = fixture(t, { reply: replyText });
  f.press("option-reply-open");
  assert.ok(f.one("option-reply-body"));
  // The queue publishes a second reply for the same agent/turn; it is a new card even
  // though the button and the card key stay the same.
  const parsed = f.h.load("client/option-questions.ts").parseAnswerCardQuestions(otherReply);
  assert.ok(parsed, "otherReply does not parse into a card");
  f.session.publishAssistantReply("a", { at: f.at, text: otherReply }, true);
  const prefs = f.h.load("client/preferences.ts").getEnhancerPreferences();
  assert.equal(prefs.dismissedOptionReplies.length, 0, "the fixture dismissed the replacement");
  const listed = f.session.listOptionSessions("a").map(item => item.at);
  assert.deepEqual(listed, [f.at], `sessions after replacement: ${JSON.stringify(listed)}`);
  const replaced = f.current();
  assert.ok(replaced, "the replacement session is gone");
  assert.equal(replaced.replyText, otherReply, "the replacement reply was not stored");
  assert.equal(replaced.superseded, false, "the replacement session is superseded");
  const tree = f.drawAt();
  assert.ok(f.one("option-card", tree), "the replacement card is not visible");
  assert.equal(f.one("option-reply-body", tree), undefined, "the viewer followed the replaced reply");
  assert.equal(f.one("option-reply-open", tree).props.accessibilityState.expanded, false);
  assert.ok(f.h.text(f.one("option-card", tree)).includes("Which replacement?"), "the replacement card is not drawn");
});

test("another visible card does not inherit the open viewer", async t => {
  const f = fixture(t, { reply: replyText });
  // Two cards on screen: the first has been answered (read only) and the second is the
  // latest reply. Both stay mounted, so switching between them must not carry the viewer.
  f.session.publishAssistantReply("a", { at: 21, text: otherReply });
  f.session.publishUserMessage("a", 20.5, "1A");
  f.session.publishUserMessage("a", 22, "1A");
  await settle();
  const first = f.drawAt(20);
  assert.ok(f.one("option-card", first), "the first card is not visible");
  f.press("option-reply-open", first);
  assert.ok(f.one("option-reply-body"));
  const tree = f.drawAt(21);
  assert.ok(f.one("option-card", tree), "the second card is not visible");
  assert.ok(f.one("option-reply-open", tree), "the second card has no entry");
  assert.equal(f.one("option-reply-body", tree), undefined, "the viewer stayed mounted on another card");
  assert.equal(f.one("option-reply-open", tree).props.accessibilityState.expanded, false);
  assert.equal(f.one("option-reply-body", f.drawAt(20)), undefined, "the viewer reopened on the first card");
});

test("closing does not focus an entry that is gone or hidden", async t => {
  const f = fixture(t);
  let focusCalls = 0;
  const close = () => {
    const modal = f.h.nodes(f.drawAt(), node => node.type === "SDK.Modal")[0];
    assert.ok(modal, "the reply viewer did not open");
    modal.props.onOpenChange(false);
    f.drawAt();
  };
  f.press("option-reply-open");
  f.one("option-reply-open").props.ref({ isConnected: false, focus: () => { focusCalls += 1; } });
  close();
  await settleFocus();
  assert.equal(focusCalls, 0, "focus moved to a detached entry");
  f.press("option-reply-open");
  f.one("option-reply-open").props.ref({ isConnected: true, hidden: true, focus: () => { focusCalls += 1; } });
  close();
  await settleFocus();
  assert.equal(focusCalls, 0, "focus moved to a hidden entry");
});

test("a reply replaced before the focus callback runs keeps the caret where it is", async t => {
  const f = fixture(t);
  f.press("option-reply-open");
  let focusCalls = 0;
  f.one("option-reply-open").props.ref({ isConnected: true, focus: () => { focusCalls += 1; } });
  const modal = f.h.nodes(f.drawAt(), node => node.type === "SDK.Modal")[0];
  modal.props.onOpenChange(false);
  f.session.publishAssistantReply("a", { at: f.at, text: otherReply }, true);
  f.drawAt();
  await settleFocus();
  assert.equal(focusCalls, 0, "the old close focused the entry of a different reply");
});

test("reopening cancels the old close callback and a stale close cannot close the new viewer", async t => {
  const f = fixture(t);
  f.press("option-reply-open");
  let focusCalls = 0;
  f.one("option-reply-open").props.ref({ isConnected: true, focus: () => { focusCalls += 1; } });
  const first = f.h.nodes(f.drawAt(), node => node.type === "SDK.Modal")[0];
  first.props.onOpenChange(false);
  f.press("option-reply-open");
  assert.ok(f.one("option-reply-body"), "the viewer did not reopen");
  await settleFocus();
  assert.equal(focusCalls, 0, "the old close callback focused while the viewer was open again");
  // A late close from the first modal must not close the viewer opened after it.
  first.props.onOpenChange(false);
  assert.ok(f.one("option-reply-body", f.drawAt()), "the stale close closed the new viewer");
  // The new modal's close does return focus, once.
  const second = f.h.nodes(f.drawAt(), node => node.type === "SDK.Modal")[0];
  second.props.onOpenChange(false);
  f.drawAt();
  await settleFocus();
  assert.equal(focusCalls, 1);
});

test("the question arrows stay still while the viewer is open", t => {
  const f = fixture(t, { reply: fourQuestions });
  f.one("option-question-stepper").props.onKeyDown(arrow());
  assert.equal(f.current().activeQuestion, 1, "the fixture did not move to the second question");
  f.drawAt();
  f.press("option-reply-open");
  let prevented = false;
  f.one("option-question-stepper").props.onKeyDown({ ...arrow(), preventDefault() { prevented = true; } });
  assert.equal(f.current().activeQuestion, 1, "the arrow moved the card behind the viewer");
  assert.equal(prevented, false, "the tab handler consumed the arrow");
  const modal = f.h.nodes(f.drawAt(), node => node.type === "SDK.Modal")[0];
  modal.props.onOpenChange(false);
  const tree = f.drawAt();
  f.one("option-question-stepper", tree).props.onKeyDown(arrow());
  assert.equal(f.current().activeQuestion, 2, "the arrow did not move after the viewer closed");
});

test("Enter in the written answer stays inert while the viewer is open", t => {
  const f = fixture(t);
  f.press("option-row-C");
  const input = f.one("option-custom-input");
  assert.ok(input, "the written answer did not open");
  let keydown = null;
  input.props.ref({ addEventListener: (name, fn) => { if (name === "keydown") keydown = fn; }, removeEventListener() {}, focus() {} });
  f.press("option-reply-open");
  const key = { key: "Enter", nativeEvent: {}, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, preventDefault() {}, stopPropagation() {} };
  keydown(key);
  assert.equal(f.current().customConfirmed[0], undefined, "Enter confirmed the written answer behind the viewer");
  const modal = f.h.nodes(f.drawAt(), node => node.type === "SDK.Modal")[0];
  modal.props.onOpenChange(false);
  f.drawAt();
  let prevented = false;
  keydown({ ...key, preventDefault() { prevented = true; } });
  assert.equal(prevented, true, "Enter no longer reaches the written answer after closing");
  assert.ok(f.one("option-custom-empty", f.drawAt()), "the empty written answer was not reported");
});

// The smallest real queue screen: one waiting row whose reply the QueueCard publishes,
// so the card in the queue is the same OptionCard the viewer lives in.
function queueFixture(t) {
  const now = Date.UTC(2026, 0, 4, 12);
  const askedAt = now - 60_000;
  const userAt = askedAt - 60_000;
  const row = { agentId: "qa", title: "Queued conversation", askedAt, questionCount: 2, firstQuestionTitle: "Which plan?" };
  const page = {
    agentId: "qa",
    agent: { id: "qa", status: "idle", lastUserMessageAt: new Date(userAt).toISOString() },
    entries: [
      { timestamp: new Date(userAt).toISOString(), item: { type: "user_message", text: "Which plan?" } },
      { timestamp: new Date(askedAt).toISOString(), item: { type: "assistant_message", text: replyText } },
    ],
  };
  const agents = { ref: () => ({
    id: "qa",
    timeline: { refetch: async () => page },
    subscribe: () => () => {},
    send: async () => {},
  }) };
  const h = createToolHarness("web", {
    locale: "en", width: 1280, height: 900,
    agents: { qa: { status: "idle" } },
    paseo: { agents },
    historyRpc: { async unanswered() {
      return { rows: [row], unchecked: [], checkedConversations: ["qa"], listedConversations: ["qa"], directoryPartial: false };
    } },
    preferences: { showAnswerCard: true },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  const draw = () => h.draw({ type: Screen, props: {
    theme: { colors: {} }, layout: { compact: false, platform: "web" }, host: { id: "host" }, params: {},
  } });
  const one = (id, tree) => h.nodes(tree ?? draw(), node => node.props.testID === id)[0];
  const settleQueue = async () => { for (let i = 0; i < 5; i += 1) { draw(); await settle(); } return draw(); };
  const key = (value) => {
    let prevented = false;
    one("answer-queue").props.onKeyDown({
      key: value, nativeEvent: {}, target: { closest: () => null }, currentTarget: {},
      preventDefault() { prevented = true; }, stopPropagation() {},
    });
    return prevented;
  };
  return { h, draw, one, settleQueue, key };
}

test("the queue's J/K/L shortcuts stay still while the viewer is open", async t => {
  const q = queueFixture(t);
  await q.settleQueue();
  const entry = q.one("option-reply-open");
  assert.ok(entry, "the queue card has no reply entry");
  entry.props.onPress();
  assert.ok(q.one("option-reply-body"), "the queue card cannot open the viewer");
  assert.equal(q.key("j"), false, "the queue consumed J behind the viewer");
  assert.ok(q.one("option-reply-body"), "J closed the viewer");
  const modal = q.h.nodes(q.draw(), node => node.type === "SDK.Modal")[0];
  modal.props.onOpenChange(false);
  assert.equal(q.key("j"), true, "the queue no longer handles J after the viewer closed");
});

test("letter keys do not change the answer while the viewer is open", t => {
  const f = fixture(t);
  f.press("option-reply-open");
  let prevented = false;
  const target = { closest: () => null, getAttribute: () => "option-row-A", isContentEditable: false };
  f.one("option-card").props.onKeyDown({
    key: "A",
    target,
    nativeEvent: {},
    preventDefault() { prevented = true; },
    stopPropagation() {},
  });
  const after = f.current();
  assert.equal(after.choices[0], undefined, "the letter key answered the question behind the viewer");
  assert.equal(after.activeQuestion, 0);
  assert.equal(prevented, false, "the card consumed a key from the viewer");
});

test("the question picker and the viewer never stay open together", t => {
  const f = fixture(t, { reply: fourQuestions });
  f.press("option-question-picker");
  let modals = f.h.nodes(f.drawAt(), node => node.type === "SDK.Modal");
  assert.equal(modals.length, 1);
  assert.equal(modals[0].props.title, "Jump to question");
  // Opening the viewer from the picker's card must close the picker, not stack both.
  f.one("option-reply-open").props.onPress();
  let tree = f.drawAt();
  modals = f.h.nodes(tree, node => node.type === "SDK.Modal");
  assert.equal(modals.length, 1, "both modals are mounted");
  assert.equal(modals[0].props.title, "This turn's reply");
  tree = f.press("option-question-picker");
  modals = f.h.nodes(tree, node => node.type === "SDK.Modal");
  assert.equal(modals.length, 1, "both modals are mounted");
  assert.equal(modals[0].props.title, "Jump to question");
});
