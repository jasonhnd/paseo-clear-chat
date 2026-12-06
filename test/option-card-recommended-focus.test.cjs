const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const afterFocus = () => new Promise(resolve => setTimeout(resolve, 10));
const reply = "1) Pick one?\nA One\nB Two\n\nReply: A";

function fixture(t, text) {
  const h = createToolHarness("web", { width: 1280, agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text });
  return { h, s, Card };
}

test("opening the panel focuses the recommended option", async t => {
  const { h, Card } = fixture(t, "1) Pick one?\nA One\nB Two\nC Three (recommended)\n\nReply: A");
  const focused = [];
  const row = { focus: options => focused.push(["option-row-C", options]) };
  const card = { querySelector: selector => selector === '[data-testid="option-row-C"]' ? row : null };
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "popover" } });
  byId(h, tree, "option-card").props.ref(card);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(focused, [["option-row-C", { preventScroll: true }]], "the recommended row takes focus, not the first row");
});

test("opening the panel focuses the first option when none is recommended", async t => {
  const { h, Card } = fixture(t, reply);
  const focused = [];
  const card = { querySelector: selector => ({ focus: options => focused.push([selector, options]) }) };
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "popover" } });
  byId(h, tree, "option-card").props.ref(card);
  assert.deepEqual(focused, [], "opening waits for the existing focus timer");
  await afterFocus();
  assert.deepEqual(focused, [['[data-testid="option-row-A"]', { preventScroll: true }]]);
});

test("the popover keeps its opening focus when the composer has focus", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { h, Card } = fixture(t, reply);
  const focused = [];
  const input = { isContentEditable: true };
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "popover" } });
  byId(h, tree, "option-card").props.ref({
    ownerDocument: { activeElement: input },
    querySelector: selector => ({ focus: options => focused.push([selector, options]) }),
  });
  t.mock.timers.tick(0);
  assert.deepEqual(focused, [['[data-testid="option-row-A"]', { preventScroll: true }]]);
});

for (const state of ["read-only", "empty options", "sending", "checking a restored send", "on hold"]) {
  test(`opening the panel does not focus an option when ${state}`, async t => {
    const { h, s, Card } = fixture(t, reply);
    if (state === "read-only") {
      s.publishUserMessage("a", 11, "1B");
      assert.equal(s.getOptionSessionAt("a", 10).readOnly, true);
    } else if (state === "on hold") {
      s.choose("a", 0, "B");
      assert.equal(s.startSendHold("a", 10), true);
      t.after(() => s.cancelSendHold("a", 10));
    }
    const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "popover" } });
    let queries = 0;
    byId(h, tree, "option-card").props.ref({ querySelector: () => { queries++; return { focus() {} }; } });
    const session = s.getOptionSessionAt("a", 10);
    // Exercise the timer's live guard after a render, including a question losing its rows.
    if (state === "empty options") session.set.questions[0].options = [];
    if (state === "sending") session.sending = true;
    if (state === "checking a restored send") session.sendState = "sending";
    await afterFocus();
    assert.equal(queries, 0);
  });
}

test("the default focus scrolls the recommended row into the popover viewport", async t => {
  const { h, Card } = fixture(t, "1) Pick one?\nA One\nB Two\nC Three\nD Four\nE Five\nF Six (recommended)\n\nReply: A");
  const scroller = {
    style: {}, scrollTop: 0, clientHeight: 200, scrollHeight: 600,
    getBoundingClientRect: () => ({ top: 0, bottom: 200, left: 0, right: 320 }),
  };
  const row = {
    focus() {},
    closest: selector => selector === '[data-testid="option-question-scroll"]' ? scroller : null,
    getBoundingClientRect: () => ({ top: 250, bottom: 300, left: 0, right: 100 }),
  };
  const card = { querySelector: selector => selector === '[data-testid="option-row-F"]' ? row : null };
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "popover" } });
  byId(h, tree, "option-card").props.ref(card);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(scroller.scrollTop > 0, `the focused row must be revealed, scrollTop=${scroller.scrollTop}`);
});

test("the inline card does not take focus on mount", async t => {
  const { h, Card } = fixture(t, "1) Pick one?\nA One\nB Two (recommended)\n\nReply: A");
  const focused = [];
  const card = { querySelector: () => ({ focus: () => focused.push("focused") }) };
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  byId(h, tree, "option-card").props.ref(card);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(focused, [], "only an opened panel sets the default focus");
});
