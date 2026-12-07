const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// A capped popover card can be shorter than its contents. Everything the card lays out
// beside the scrolled question body then paints over the pinned footer, which put the
// bottom half of the restatement editor's Send under the footer (measured on a real page:
// the card box was 408 px, the editor's buttons ended 24 px below the body).

const reply = `1) Which storage?
A Server
B File

2) Ship now?
A Yes
B No

Reply with a letter for each.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const inside = (h, root, id) => h.nodes(root, node => node.props.testID === id)[0];
const count = (h, tree, id) => h.nodes(tree, node => node.props.testID === id).length;
const press = (h, tree, id) => {
  const node = byId(h, tree, id);
  assert.ok(node, `missing ${id}`);
  node.props.onPress();
};

function fixture(t, { width = 1280, height = 900, compact = false } = {}) {
  const h = createToolHarness("web", { width, height, agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  const draw = (surface = "popover") => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface, compact } });
  return { h, s, draw };
}

test("a capped popover card keeps the restatement editor inside the question's scroll area", t => {
  const { h, draw } = fixture(t);
  let tree = draw("popover");
  const card = byId(h, tree, "option-card");
  assert.ok(card.props.style.maxHeight <= 440, "precondition: the popover card is capped by the host");
  assert.equal(card.props.style.overflow, "hidden");

  press(h, tree, "option-rephrase");
  tree = draw("popover");
  assert.ok(byId(h, tree, "option-rephrase-editor"), "precondition: the editor opens");
  assert.equal(count(h, tree, "option-rephrase-editor"), 1, "the editor renders exactly once");
  assert.equal(count(h, tree, "option-rephrase-send"), 1, "the editor's Send renders exactly once");

  const scroll = byId(h, tree, "option-question-scroll");
  assert.ok(scroll, "precondition: the popover card scrolls the question body");
  assert.ok(inside(h, scroll, "option-rephrase-editor"), "the editor must scroll with the question, not sit beside the shrunken body");
  assert.ok(inside(h, scroll, "option-rephrase-send"), "the editor's Send must be reachable inside the scroll area");
  assert.equal(inside(h, byId(h, tree, "option-footer"), "option-rephrase-send"), undefined);
  assert.ok(inside(h, byId(h, tree, "option-footer"), "option-send"), "the card Send stays pinned outside the scroll area");
});

test("a 390 px sheet keeps the same editor placement", t => {
  const { h, draw } = fixture(t, { width: 390, height: 844, compact: true });
  let tree = draw("popover");
  press(h, tree, "option-rephrase");
  tree = draw("popover");
  const scroll = byId(h, tree, "option-question-scroll");
  assert.ok(scroll, "precondition: the narrow sheet scrolls the question body");
  assert.equal(count(h, tree, "option-rephrase-editor"), 1, "the editor renders exactly once");
  assert.equal(count(h, tree, "option-rephrase-send"), 1, "the editor's Send renders exactly once");
  assert.ok(inside(h, scroll, "option-rephrase-editor"));
  assert.ok(inside(h, scroll, "option-rephrase-send"));
});

test("a timeline card keeps the editor in the card body, where it already sat", t => {
  const { h, draw } = fixture(t);
  let tree = draw("timeline");
  press(h, tree, "option-rephrase");
  tree = draw("timeline");
  assert.ok(byId(h, tree, "option-rephrase-editor"), "the editor still opens on the timeline card");
  assert.ok(byId(h, tree, "option-rephrase-send"));
  assert.equal(count(h, tree, "option-rephrase-editor"), 1, "the editor renders exactly once");
  assert.equal(count(h, tree, "option-rephrase-send"), 1, "the editor's Send renders exactly once");
  assert.equal(byId(h, tree, "option-question-scroll"), undefined, "the timeline card keeps no inner scroll area");
});

test("a docked card keeps the editor inside the question's scroll area", t => {
  const { h, draw } = fixture(t);
  let tree = draw("dock");
  press(h, tree, "option-rephrase");
  tree = draw("dock");
  assert.equal(count(h, tree, "option-rephrase-editor"), 1, "the editor renders exactly once");
  assert.equal(count(h, tree, "option-rephrase-send"), 1, "the editor's Send renders exactly once");
  const scroll = byId(h, tree, "option-question-scroll");
  assert.ok(scroll, "precondition: the docked card scrolls the question body");
  assert.ok(inside(h, scroll, "option-rephrase-editor"), "the docked card is pinned, so the editor scrolls with the question");
  assert.ok(inside(h, scroll, "option-rephrase-send"), "the editor's Send must be reachable inside the scroll area");
});
