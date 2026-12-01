const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];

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

test("the default focus leaves when no option is recommended", async t => {
  const { h, Card } = fixture(t, "1) Pick one?\nA One\nB Two\n\nReply: A");
  const focused = [];
  const card = { querySelector: () => ({ focus: () => focused.push("focused") }) };
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "popover" } });
  byId(h, tree, "option-card").props.ref(card);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(focused, [], "without a recommendation the card does not steal focus");
});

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
