const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// A short capped popover scrolls the question, and the restatement editor is appended
// inside that scroller. Opening it focuses the field and can leave the send control
// past the viewport's bottom edge (and under the 24px fade). The clearance below is
// the fade plus the 4px gap the question scroller already keeps past that fade.

const SEND_CLEARANCE = 24 + 4;

const reply = `1) Which storage?
A Server
B File

2) Ship now?
A Yes
B No

Reply with a letter for each.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const inside = (h, root, id) => h.nodes(root, node => node.props.testID === id)[0];

function fixture(t, { width = 1440, height = 900, compact = false, surface = "popover" } = {}) {
  const h = createToolHarness("web", { width, height, agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface, compact } });
  return { h, draw };
}

function scrollerBox({ scrollTop, clientHeight, scrollHeight, top, bottom }) {
  return {
    style: {},
    scrollTop,
    clientHeight,
    scrollHeight,
    getBoundingClientRect: () => ({ top, bottom, left: 0, right: 392 }),
  };
}

function sendBox(scroller, { top, bottom }) {
  return {
    closest: selector => selector === '[data-testid="option-question-scroll"]' ? scroller : null,
    getBoundingClientRect: () => ({ top, bottom, left: 0, right: 104, height: bottom - top }),
  };
}

// Button top in content coordinates for the measured clip: viewport top 517, button top 602,
// scrollTop 689. A later read must move with scrollTop, or a second reveal pass double-counts.
function clippedReveal() {
  const viewTop = 517;
  const viewBottom = 631;
  const contentTop = 774;
  const height = 44;
  const scroller = scrollerBox({ scrollTop: 689, clientHeight: 114, scrollHeight: 938, top: viewTop, bottom: viewBottom });
  const send = {
    closest: selector => selector === '[data-testid="option-question-scroll"]' ? scroller : null,
    getBoundingClientRect: () => {
      const top = viewTop + contentTop - scroller.scrollTop;
      return { top, bottom: top + height, left: 0, right: 104, height };
    },
  };
  return { scroller, card: cardBox(send) };
}

function cardBox(send) {
  return {
    style: {},
    querySelector: selector => selector === '[data-testid="option-rephrase-send"]' ? send : null,
    closest: () => null,
    getBoundingClientRect: () => ({ top: 0, bottom: 408, height: 408 }),
  };
}

function attach(h, tree, card) {
  const node = byId(h, tree, "option-card");
  assert.equal(typeof node?.props.ref, "function");
  node.props.ref(card);
}

function openEditor(h, draw, card) {
  let tree = draw();
  attach(h, tree, card);
  const opener = byId(h, tree, "option-rephrase");
  assert.ok(opener, "precondition: the card offers the restatement action");
  opener.props.onPress();
  tree = draw();
  attach(h, tree, card);
  return tree;
}

test("a closed capped popover does not pad the question scroller for the restatement editor", t => {
  const { h, draw } = fixture(t);
  const tree = draw();
  const scroll = byId(h, tree, "option-question-scroll");
  assert.ok(scroll, "precondition: the capped popover scrolls the question");
  assert.equal(scroll.props.contentContainerStyle, undefined);
});

test("an open capped popover pads the question scroller so the send control can clear the fade", t => {
  const { h, draw } = fixture(t);
  let tree = draw();
  byId(h, tree, "option-rephrase").props.onPress();
  tree = draw();
  const scroll = byId(h, tree, "option-question-scroll");
  assert.equal(scroll.props.contentContainerStyle?.paddingBottom, SEND_CLEARANCE);
  assert.ok(inside(h, scroll, "option-rephrase-editor"), "the editor stays in the question scroller");
  assert.ok(inside(h, scroll, "option-rephrase-send"), "the send control stays in the question scroller");
  assert.equal(byId(h, tree, "option-rephrase-send").props.style[0].minHeight, 44);
  assert.equal(typeof byId(h, tree, "option-rephrase-send").props.onPress, "function");
  assert.equal(typeof byId(h, tree, "option-rephrase-cancel").props.onPress, "function");
});

test("opening the editor on a capped popover scrolls a clipped send control clear of the fade", t => {
  const { h, draw } = fixture(t);
  // Viewport bottom 631, control bottom 646: 15px past the edge. scrollRowIntoView
  // then adds the 24px fade and the 4px gap: 689 + (646 - (631 - 24)) + 4 = 732.
  const { scroller, card } = clippedReveal();
  openEditor(h, draw, card);
  assert.equal(scroller.scrollTop, 732);
});

test("a later redraw does not pull the question scroll back down", t => {
  const { h, draw } = fixture(t);
  const { scroller, card } = clippedReveal();
  openEditor(h, draw, card);
  assert.equal(scroller.scrollTop, 732, "precondition: opening revealed the control");
  scroller.scrollTop = 400;
  const tree = draw();
  attach(h, tree, card);
  assert.equal(scroller.scrollTop, 400);
});

test("a send control already clear of the fade is not scrolled", t => {
  const { h, draw } = fixture(t);
  const scroller = scrollerBox({ scrollTop: 40, clientHeight: 400, scrollHeight: 900, top: 0, bottom: 400 });
  const card = cardBox(sendBox(scroller, { top: 100, bottom: 144 }));
  openEditor(h, draw, card);
  assert.equal(scroller.scrollTop, 40);
});

test("closing and opening the editor reveals the send control again", t => {
  const { h, draw } = fixture(t);
  const { scroller, card } = clippedReveal();
  let tree = openEditor(h, draw, card);
  assert.equal(scroller.scrollTop, 732, "precondition: the first open revealed the control");
  byId(h, tree, "option-rephrase-cancel").props.onPress();
  tree = draw();
  attach(h, tree, card);
  scroller.scrollTop = 689;
  byId(h, tree, "option-rephrase").props.onPress();
  tree = draw();
  attach(h, tree, card);
  assert.equal(scroller.scrollTop, 732);
});

test("a narrow sheet and a docked card do not gain bottom padding or move a visible send control", t => {
  for (const surface of [
    { surface: "popover", width: 390, height: 844, compact: true },
    { surface: "dock", width: 1440, height: 900, compact: false },
  ]) {
    const { h, draw } = fixture(t, surface);
    const scroller = scrollerBox({ scrollTop: 120, clientHeight: 500, scrollHeight: 1200, top: 0, bottom: 500 });
    const card = cardBox(sendBox(scroller, { top: 300, bottom: 344 }));
    const tree = openEditor(h, draw, card);
    const scroll = byId(h, tree, "option-question-scroll");
    assert.ok(scroll, `precondition: ${surface.surface} ${surface.width} scrolls the question`);
    assert.equal(scroll.props.contentContainerStyle?.paddingBottom, undefined);
    assert.equal(scroller.scrollTop, 120);
    assert.ok(inside(h, scroll, "option-rephrase-send"));
  }
});

test("a timeline card keeps the editor in the card body and does not scroll", t => {
  const { h, draw } = fixture(t, { surface: "timeline" });
  const scroller = scrollerBox({ scrollTop: 689, clientHeight: 114, scrollHeight: 938, top: 517, bottom: 631 });
  const card = cardBox(sendBox(scroller, { top: 602, bottom: 646 }));
  const tree = openEditor(h, draw, card);
  assert.equal(byId(h, tree, "option-question-scroll"), undefined);
  assert.ok(byId(h, tree, "option-rephrase-editor"));
  assert.ok(byId(h, tree, "option-rephrase-send"));
  assert.equal(scroller.scrollTop, 689);
});
