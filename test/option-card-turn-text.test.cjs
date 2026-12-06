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
  // The button must sit in the context block itself, after both grey lines.
  assert.equal(parentOf(tree, "option-reply-open").props.testID, "option-context");
  assert.ok(f.one("option-context-asked", tree), "the asked line is missing");
  assert.ok(f.one("option-context-turn", tree), "the turn line is missing");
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
  await settle();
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
  f.press("option-reply-open");
  assert.ok(f.one("option-reply-body"));
  for (const text of ["", "   \n\t "]) {
    f.current().replyText = text;
    const tree = f.drawAt();
    assert.equal(f.one("option-reply-open", tree), undefined, `an entry survived ${JSON.stringify(text)}`);
    assert.equal(f.one("option-reply-body", tree), undefined, `the viewer stayed open for ${JSON.stringify(text)}`);
    f.current().replyText = paddedReply;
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
