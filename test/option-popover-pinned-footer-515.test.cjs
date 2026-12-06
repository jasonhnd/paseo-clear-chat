const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// On a desktop window the host opens a composer pill in a popover capped at 440 px.
// A two-question card is about 630 px tall, so the whole-card scroll hid Send.
// The popover card pins the progress line and Send below a scrollable question body.

const reply = `1) Which storage?
A Server
B File (recommended)

2) Ship now?
A Yes
B No

Reply with a letter for each.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const inside = (h, root, id) => h.nodes(root, node => node.props.testID === id)[0];

function fixture(t, { width = 1280, height = 900, compact = false, text = reply } = {}) {
  const h = createToolHarness("web", { width, height, agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text });
  const draw = (surface = "popover") => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface, compact } });
  return { h, s, draw };
}

test("a popover card pins Send and the progress line outside the scrolling question area", t => {
  const { h, draw } = fixture(t);
  const tree = draw("popover");
  const card = byId(h, tree, "option-card");
  assert.ok(card, "precondition: the card renders");
  const scroll = byId(h, tree, "option-question-scroll");
  assert.ok(scroll, "the popover card must keep the question body in its own scroll area");
  assert.equal(scroll.type, "ScrollView", "the question body scrolls in a ScrollView");
  assert.ok(inside(h, scroll, "option-question-content"), "the question body must be inside the scroll area");
  assert.equal(inside(h, scroll, "option-send"), undefined, "Send must stay outside the scrolling question area");
  assert.equal(inside(h, scroll, "option-progress"), undefined, "the progress line must stay outside the scrolling question area");
  const footer = byId(h, tree, "option-footer");
  assert.ok(footer, "the popover card needs a pinned footer");
  assert.ok(inside(h, footer, "option-send"), "Send must sit in the pinned footer");
  assert.ok(inside(h, footer, "option-progress"), "the progress line must sit in the pinned footer");
  assert.ok(card.props.style.maxHeight <= 440, "the card must fit inside the host popover, which is capped at 440 px");
});

test("a timeline card keeps its single-column layout", t => {
  const { h, draw } = fixture(t);
  const tree = draw("timeline");
  assert.equal(byId(h, tree, "option-question-scroll"), undefined, "the timeline card keeps no inner scroll area");
  assert.equal(byId(h, tree, "option-footer"), undefined, "the timeline card keeps no pinned footer");
  assert.ok(byId(h, tree, "option-progress"), "the timeline card still shows the progress line");
  assert.ok(byId(h, tree, "option-send"), "the timeline card still shows Send");
});

test("the scroll cue appears only while the question body overflows", t => {
  const { h, draw } = fixture(t);
  let tree = draw("popover");
  const scroll = byId(h, tree, "option-question-scroll");
  assert.ok(scroll, "precondition: the scroll area exists");
  assert.equal(byId(h, tree, "option-scroll-fade-bottom"), undefined, "no cue before the body is measured");
  scroll.props.onLayout({ nativeEvent: { layout: { width: 360, height: 240 } } });
  scroll.props.onContentSizeChange(360, 600);
  tree = draw("popover");
  const cue = byId(h, tree, "option-scroll-fade-bottom");
  assert.ok(cue, "a cue must show that the question body continues below");
  assert.equal(cue.props.pointerEvents, "none", "the cue must not take clicks from the options");
});

test("a 390 px sheet with eight options pins Send, partial send, and Undo outside the body", t => {
  const text = `1) Which rollout should we use for a service that needs to stay available during an update?
${Array.from("ABCDEFGH", letter => `${letter} Strategy ${letter}`).join("\n")}

2) Ship now?
A Yes
B No

Reply with a letter for each.`;
  const { h, s, draw } = fixture(t, { width: 390, height: 844, compact: true, text });
  let tree = draw();
  const card = byId(h, tree, "option-card");
  const scroll = byId(h, card, "option-question-scroll");
  const footer = byId(h, card, "option-footer");
  assert.ok(card.props.style.maxHeight > 408);
  assert.equal(card.props.style.overflow, "hidden");
  assert.ok(inside(h, scroll, "option-question-content"));
  for (const letter of "ABCDEFGH") assert.ok(inside(h, scroll, `option-row-${letter}`));
  assert.ok(inside(h, footer, "option-send"));
  assert.equal(inside(h, scroll, "option-send"), undefined);
  assert.equal(footer.props.style.flexShrink, 0);

  const scrollTo = y => scroll.props.onScroll({ nativeEvent: { contentOffset: { y }, contentSize: { height: 700 }, layoutMeasurement: { height: 300 } } });
  scrollTo(140);
  tree = draw();
  assert.equal(byId(h, tree, "option-scroll-fade-top").props.pointerEvents, "none");
  assert.ok(inside(h, byId(h, tree, "option-footer"), "option-send"));
  scrollTo(0);
  assert.equal(byId(h, draw(), "option-scroll-fade-top"), undefined);

  s.choose("a", 0, "A");
  tree = draw();
  assert.ok(inside(h, byId(h, tree, "option-footer"), "option-send-answered"));
  assert.equal(inside(h, byId(h, tree, "option-question-scroll"), "option-send-answered"), undefined);
  assert.equal(s.startPartialSendHold("a", 10), true);
  t.after(() => s.cancelSendHold("a", 10));
  tree = draw();
  for (const id of ["option-hold-undo", "option-hold-send"]) {
    assert.ok(inside(h, byId(h, tree, "option-footer"), id));
    assert.equal(inside(h, byId(h, tree, "option-question-scroll"), id), undefined);
  }
});

test("a compact sheet with a fitting question does not fill the remaining height or show scroll cues", t => {
  const { h, draw } = fixture(t, { width: 390, height: 844, compact: true, text: "Pick?\nA One\nB Two\n\nReply: A" });
  let tree = draw();
  const card = byId(h, tree, "option-card");
  const scroll = byId(h, card, "option-question-scroll");
  assert.equal(card.props.style.height, undefined, "short cards are capped, not stretched");
  assert.equal(scroll.props.style.flexGrow, 0, "the scroller does not add space after a short question");
  scroll.props.onLayout({ nativeEvent: { layout: { height: 240 } } });
  scroll.props.onContentSizeChange(320, 240);
  tree = draw();
  assert.equal(byId(h, tree, "option-scroll-fade-top"), undefined);
  assert.equal(byId(h, tree, "option-scroll-fade-bottom"), undefined);
});

test("a compact sheet keeps the Other hint and full preview out of the pinned footer", t => {
  const { h, s, draw } = fixture(t, { width: 390, height: 844, compact: true, text: "Pick?\nA One\nB Two\n\nReply: A" });
  s.openCustom("a", 0);
  let tree = draw();
  assert.ok(inside(h, byId(h, tree, "option-question-scroll"), "option-hint"));
  s.setCustomDraft("a", 0, "First line\nSecond line\nThird line");
  assert.equal(s.confirmCustom("a", 0), "confirmed");
  tree = draw();
  const preview = inside(h, byId(h, tree, "option-question-scroll"), "option-send-preview");
  assert.equal(preview.props.numberOfLines, undefined);
  assert.match(h.text(preview), /First line\nSecond line\nThird line/);
  assert.ok(inside(h, byId(h, tree, "option-footer"), "option-send"));
});
