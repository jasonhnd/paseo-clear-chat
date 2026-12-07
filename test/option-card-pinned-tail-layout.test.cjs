const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// A pinned card scrolls the question body between a fixed header and a fixed footer.
// The next-question line and the send-error notice used to be laid out after that
// scroller, as siblings just before the footer. When the card was shorter than its
// contents they painted over the footer, the same way the restatement editor did before
// it moved inside the scroll area. They belong to the question, so they scroll with it.

const reply = `1) Which storage?
A Server
B File

2) Ship now?
A Yes
B No

Reply with a letter for each.`;

const surfaces = [
  { name: "a popover card", surface: "popover", width: 1280, height: 900, compact: false },
  { name: "a 390 px sheet", surface: "popover", width: 390, height: 844, compact: true },
  { name: "a docked card", surface: "dock", width: 1280, height: 900, compact: false },
];

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const inside = (h, root, id) => h.nodes(root, node => node.props.testID === id)[0];
const count = (h, tree, id) => h.nodes(tree, node => node.props.testID === id).length;

function fixture(t, { width = 1280, height = 900, compact = false } = {}) {
  const h = createToolHarness("web", { width, height, agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  const draw = surface => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface, compact } });
  return { h, s, draw };
}

const answerFirstQuestion = s => s.choose("a", 0, "A", 10, false);

for (const surface of surfaces) {
  test(`${surface.name} keeps the next-question line inside the question scroll, once`, t => {
    const { h, s, draw } = fixture(t, surface);
    answerFirstQuestion(s);
    const tree = draw(surface.surface);
    assert.equal(count(h, tree, "option-next-question"), 1, "the next-question line renders exactly once");
    const scroll = byId(h, tree, "option-question-scroll");
    assert.ok(scroll, "precondition: the pinned card scrolls its question body");
    assert.ok(inside(h, scroll, "option-next-question"), "the next-question line must scroll with the question, not sit beside the shrunk body");
  });

  test(`${surface.name} keeps the send-error notice inside the question scroll, once`, async t => {
    const { h, s, draw } = fixture(t, surface);
    answerFirstQuestion(s);
    s.choose("a", 1, "B", 10, false);
    s.setOptionSender(async () => { throw new Error("Failed to fetch"); });
    await s.sendAnswer("a", 10);
    const tree = draw(surface.surface);
    assert.equal(count(h, tree, "option-send-error"), 1, "the send-error notice renders exactly once");
    const scroll = byId(h, tree, "option-question-scroll");
    assert.ok(scroll, "precondition: the pinned card scrolls its question body");
    assert.ok(inside(h, scroll, "option-send-error"), "the send-error notice must scroll with the question, not sit beside the shrunk body");
  });
}

test("a timeline card keeps the next-question line and the send error where they sat", async t => {
  const { h, s, draw } = fixture(t);
  answerFirstQuestion(s);
  let tree = draw("timeline");
  assert.ok(byId(h, tree, "option-next-question"), "the timeline card still shows the next-question line");
  assert.equal(byId(h, tree, "option-question-scroll"), undefined, "the timeline card keeps no inner scroll area");
  s.choose("a", 1, "B", 10, false);
  s.setOptionSender(async () => { throw new Error("Failed to fetch"); });
  await s.sendAnswer("a", 10);
  tree = draw("timeline");
  assert.ok(byId(h, tree, "option-send-error"), "the timeline card still shows the send error");
  assert.equal(byId(h, tree, "option-question-scroll"), undefined, "the timeline card keeps no inner scroll area");
});
