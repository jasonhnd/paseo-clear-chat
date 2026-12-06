const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

function fixture(t, numbers, { platform = "web", locale = "en", surface = "popover", compact = true, textScale = 1 } = {}) {
  const h = createToolHarness(platform, { locale, width: 390, agents: { a: { status: "idle" } }, storeRedraw: true, preferences: { textScale } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const parts = numbers.map(n => `${n}) Which of these long descriptions applies to question ${n}?\nA One\nB Two`);
  s.publishAssistantReply("a", { at: 10, text: parts.join("\n\n") + "\n\nReply with one letter per question." });
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface, compact } });
  const one = (id, tree = draw()) => h.nodes(tree, node => node.props.testID === id)[0];
  const press = id => {
    const control = one(id);
    assert.ok(control, id);
    assert.equal(Boolean(control.props.disabled), false, id);
    control.props.onPress();
  };
  return { h, s, draw, one, press, session: () => s.getOptionSessionAt("a", 10) };
}

test("the 390-wide card shows all three short labels, the current step and the total", t => {
  const f = fixture(t, [1, 2, 3], { platform: "ios" });
  const tree = f.draw();
  const stepper = f.one("option-tabs", tree);
  assert.equal(f.h.dimensions.width, 390);
  assert.equal(stepper.type, "View");
  assert.equal(f.h.nodes(stepper, node => node.type === "ScrollView").length, 0);
  assert.equal(f.one("option-question-labels", stepper).props.style.flexWrap, "wrap");
  for (let i = 0; i < 3; i++) {
    const tab = f.one(`option-question-${i}`, stepper);
    assert.equal(f.h.text(tab), `Q${i + 1}`);
    assert.equal(tab.props.accessibilityRole, "tab");
    assert.equal(tab.props.accessibilityState.selected, i === 0);
    assert.equal(tab.props.style[0].minHeight, 44);
  }
  assert.equal(f.one("option-question-prev", stepper), undefined);
  assert.equal(f.h.text(f.one("option-question-position", stepper)), "1/3");
  f.press("option-question-1");
  assert.equal(f.h.text(f.one("option-question-position")), "2/3");
  assert.equal(f.one("option-question-1").props.accessibilityLabel, "Question 2 of 3");
  assert.equal(f.one("option-question-1").props.style[0].backgroundColor, f.h.tokens.accentBg);
  assert.deepEqual(f.session().choices, {});
});

test("at 390 px extra-large card text wraps without reducing the question and send targets", t => {
  const base = fixture(t, [1, 2, 3]);
  const large = fixture(t, [1, 2, 3], { textScale: 1.3 });
  base.press("option-row-A");
  large.press("option-row-A");
  const tree = large.draw();
  assert.equal(large.h.dimensions.width, 390);
  assert.equal(large.h.nodes(tree, node => node.props.horizontal === true).length, 0);
  assert.equal(large.one("option-question-labels", tree).props.style.flexWrap, "wrap");
  const partialRow = large.h.nodes(tree, node => node.props.style?.flexDirection === "row-reverse"
    && large.one("option-partial-block", node)).at(-1);
  assert.equal(partialRow.props.style.flexWrap, "wrap");
  assert.equal(large.one("option-partial-block", tree).props.style.maxWidth, "100%");
  assert.equal(large.one("option-send", tree).props.style[0].maxWidth, "100%");
  for (const [id, minHeight, copy] of [["option-question-1", 44, "Q2"], ["option-row-A", 48, "One"], ["option-send", 44, "Choose an answer for Q2"]]) {
    const button = large.one(id, tree);
    const label = large.h.nodes(button, node => node.type === "Text" && large.h.text(node) === copy)[0];
    assert.equal(label.props.style.fontSize, 17, id);
    assert.equal(button.props.style[0].minHeight, minHeight, id);
    assert.equal(button.props.style[0].minHeight, base.one(id).props.style[0].minHeight, id);
  }
  const note = large.one("option-partial-note", tree);
  assert.equal(note.props.style.lineHeight, 21);
});

test("a tap on Q2 navigates and one answer tap stays on Q2 until Next question", t => {
  const f = fixture(t, [1, 2, 3]);
  f.press("option-row-A");
  assert.equal(f.session().activeQuestion, 0);
  f.press("option-question-1");
  assert.deepEqual(f.session().choices, { 0: "A" }, "the navigation tap records no answer");
  const observed = [];
  t.after(f.s.subscribeOptionSession(() => observed.push({ ...f.session().choices })));
  const tapBOnQ2 = f.one("option-row-B").props.onPress;
  tapBOnQ2();
  const after = f.h.currentTree();
  assert.equal(f.session().activeQuestion, 1);
  assert.equal(f.one("option-question-1", after).props.accessibilityState.selected, true);
  assert.equal(f.one("option-row-B", after).props.accessibilityState.selected, true);
  assert.deepEqual(observed, [{ 0: "A", 1: "B" }], "no intermediate snapshot answers Q3");
  f.press("option-next-question");
  tapBOnQ2();
  assert.deepEqual(f.session().choices, { 0: "A", 1: "B" }, "reusing a stale handler cannot answer the new question");
  assert.equal(f.h.text(f.one("option-question-1")), "Q2 ✓");
  assert.equal(f.one("option-question-1").props.accessibilityLabel, "Question 2 of 3, answered");
  f.press("option-row-B");
  assert.deepEqual(f.session().choices, { 0: "A", 1: "B", 2: "B" }, "Q3 requires its own tap");
});

test("four or more questions use bounded arrows and a wrapping jump dialog", t => {
  const f = fixture(t, [1, 2, 3, 4, 5], { compact: false });
  assert.equal(f.h.text(f.one("option-question-position")), "1/5");
  assert.equal(f.one("option-question-prev").props.disabled, true);
  assert.equal(f.one("option-question-4"), undefined);
  f.one("option-question-prev").props.onPress();
  f.press("option-question-next");
  assert.equal(f.h.text(f.one("option-question-position")), "2/5");
  assert.equal(f.one("option-question-picker").props.accessibilityLabel, "Question 2 of 5");
  f.press("option-question-picker");
  const list = f.one("option-question-jump-list");
  assert.equal(list.props.style.flexWrap, "wrap");
  assert.equal(f.h.nodes(list, node => node.props.horizontal).length, 0);
  assert.deepEqual(f.h.nodes(list, node => node.props.accessibilityRole === "tab").map(tab => f.h.text(tab)), ["Q1", "Q2", "Q3", "Q4", "Q5"]);
  assert.equal(f.one("option-question-1", list).props.accessibilityState.selected, true);
  // Letter shortcuts must not act on the editable question behind an open dialog.
  f.one("option-card").props.onKeyDown({
    key: "B", nativeEvent: {}, target: { closest: () => null },
    preventDefault: () => assert.fail("card intercepted the dialog key"),
  });
  f.press("option-question-4");
  assert.equal(f.one("option-question-jump-list"), undefined);
  assert.equal(f.h.text(f.one("option-question-position")), "5/5");
  assert.equal(f.one("option-question-next").props.disabled, true);
  f.one("option-question-next").props.onPress();
  assert.equal(f.session().activeQuestion, 4);
  assert.deepEqual(f.session().choices, {});
});

function keyOn(control, key, focused, extra = {}) {
  const effects = [];
  control.props.onKeyDown({
    key,
    nativeEvent: {},
    preventDefault: () => effects.push("prevented"),
    stopPropagation: () => effects.push("stopped"),
    currentTarget: { querySelector: selector => ({ focus: () => focused.push(selector) }) },
    ...extra,
  });
  return effects;
}

test("left and right keys move stepper focus without answering and respect bounds and modifiers", t => {
  const f = fixture(t, [2, 4, 6]);
  const focused = [];
  const key = (name, extra) => keyOn(f.one("option-question-labels"), name, focused, extra);
  assert.deepEqual(key("ArrowLeft"), ["prevented", "stopped"]);
  assert.deepEqual(focused, []);
  assert.deepEqual(key("ArrowRight", { altKey: true }), []);
  assert.deepEqual(key("ArrowRight", { nativeEvent: { isComposing: true } }), []);
  assert.deepEqual(key("ArrowRight"), ["prevented", "stopped"]);
  const second = f.one("option-question-1");
  assert.equal(second.props.tabIndex, 0);
  assert.equal(f.h.text(second), "Q4", "visible label retains the reply's question number");
  assert.equal(second.props.accessibilityLabel, "Question 2 of 3", "spoken progress counts steps in order");
  assert.deepEqual(focused, ['[data-testid="option-question-1"]']);
  key("ArrowLeft");
  assert.equal(f.session().activeQuestion, 0);
  assert.deepEqual(f.session().choices, {});
});

test("the long stepper stays keyboard-navigable on a read-only answer", t => {
  const f = fixture(t, [1, 2, 3, 4]);
  f.s.publishUserMessage("a", 11, "1A 2B 3A 4B");
  const before = f.session();
  assert.equal(before.readOnly, true);
  const focused = [];
  keyOn(f.one("option-question-stepper"), "ArrowRight", focused);
  assert.equal(f.h.text(f.one("option-question-position")), "2/4 ✓");
  assert.deepEqual(focused, ['[data-testid="option-question-picker"]']);
  f.press("option-question-picker");
  const list = f.one("option-question-jump-list");
  keyOn(list, "ArrowRight", focused);
  assert.equal(f.one("option-question-2").props.accessibilityState.selected, true);
  assert.equal(focused.at(-1), '[data-testid="option-question-2"]');
  f.press("option-question-0");
  assert.equal(f.session(), before);
});

test("the stepper speaks the position in Chinese and Japanese", t => {
  for (const [locale, label] of [["zh-CN", "第 2 题，共 3 题"], ["ja", "全 3 問中 2 問目"]]) {
    const f = fixture(t, [1, 2, 3], { platform: "ios", locale });
    f.press("option-question-1");
    assert.equal(f.one("option-question-1").props.accessibilityLabel, label);
    assert.equal(f.one("option-question-position").props.accessibilityLabel, label);
  }
});
