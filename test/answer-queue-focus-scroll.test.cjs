const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const afterFocus = () => new Promise(resolve => setTimeout(resolve, 10));
const styleParts = node => [node.props.style].flat().filter(Boolean);
const hidden = node => styleParts(node).some(part => part.visibility === "hidden");
const minHeight = node => styleParts(node).find(part => "minHeight" in part)?.minHeight;

function fixture(t, text, { width = 1280 } = {}) {
  const h = createToolHarness("web", { width, agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text });
  return { h, s, Card };
}

function queueProps(h, overrides = {}) {
  return {
    agentId: "a", at: 10, tokens: h.tokens, surface: "queue",
    queue: {
      title: "Amber conversation", send: async () => {}, blocked: null, queueing: false,
      isCurrent: () => true, focusOptionsOnOpen: true, ...overrides,
    },
  };
}

// The card's own reading area: 200 px tall, 600 px of content. Rows are placed by
// their rectangle in that viewport, so "below the fold" is the same measurement the
// product uses (`rowFitsScrollViewport`).
function viewportCard({ scrollTop = 0, rows = {}, stem = true, reflow = null,
  scrollerTestId = "answer-queue-card-scroll", scrollHeight = 600, clientHeight = 200 } = {}) {
  const scroller = {
    scrollTop, clientHeight, scrollHeight,
    getBoundingClientRect: () => ({ top: 0, bottom: scroller.clientHeight, left: 0, right: 320 }),
  };
  const onScroller = selector => selector === `[data-testid="${scrollerTestId}"]`;
  const focused = [];
  const elements = new Map();
  const rowRects = new Map();
  let linkPresent = true;
  const shift = () => reflow && !linkPresent ? reflow.linkHeight + 12 : 0;
  const rowAt = letter => {
    const [top, bottom] = rowRects.get(letter);
    return reflow ? [top - scroller.scrollTop - shift(), bottom - scroller.scrollTop - shift()] : [top, bottom];
  };
  for (const [letter, [top, bottom]] of Object.entries(rows)) {
    rowRects.set(letter, [top, bottom]);
    elements.set(`[data-testid="option-row-${letter}"]`, {
      focus: options => focused.push([`option-row-${letter}`, options]),
      closest: selector => onScroller(selector) ? scroller : null,
      getBoundingClientRect: () => {
        const [rowTop, rowBottom] = rowAt(letter);
        return { top: rowTop, bottom: rowBottom, left: 0, right: 100 };
      },
    });
  }
  if (stem) {
    // A pair models the stem's rectangle in the card's viewport; `true` keeps the old
    // visible-stem stand-in for tests that only care which element took focus.
    const [top, bottom] = Array.isArray(stem) ? stem : [40, 84];
    elements.set('[data-testid="option-question-stem"]', {
      focus: options => focused.push(["option-question-stem", options]),
      closest: selector => onScroller(selector) ? scroller : null,
      getBoundingClientRect: () => ({ top, bottom, left: 0, right: 300 }),
      scrollIntoView: () => { throw new Error("the host page must not scroll"); },
    });
  }
  const card = {
    ownerDocument: { visibilityState: "visible", activeElement: null },
    querySelector: selector => onScroller(selector) ? scroller : elements.get(selector) ?? null,
  };
  return {
    card, scroller, focused,
    setRow: (letter, top, bottom) => rowRects.set(letter, [top, bottom]),
    setLinkPresent: present => { linkPresent = present; },
    rowRect: letter => { const [top, bottom] = rowAt(letter); return { top, bottom }; },
  };
}

const sixOptions = "1) Pick one?\nA One\nB Two\nC Three\nD Four\nE Five\nF Six (recommended)\n\nReply: A";
const twoOptions = "1) Pick one?\nA One\nB Two\n\nReply with a letter.";

test("a queue card opens at the top and focuses the stem when the recommended option is below the fold", async t => {
  const { h, Card } = fixture(t, sixOptions);
  const tree = h.draw({ type: Card, props: queueProps(h) });
  const view = viewportCard({ scrollTop: 69, rows: { F: [250, 300] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  assert.equal(view.scroller.scrollTop, 0, "the card starts at its own top, not at the option");
  assert.deepEqual(view.focused, [["option-question-stem", { preventScroll: true }]]);
});

test("a stem below the fold rises just far enough to enter the card's own viewport", async t => {
  const { h, Card } = fixture(t, sixOptions);
  const tree = h.draw({ type: Card, props: queueProps(h) });
  // The 200 px reading area with the stem at 208..252: just under the 24 px bottom fade.
  const view = viewportCard({ scrollTop: 0, rows: { F: [250, 300] }, stem: [208, 252] });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  assert.deepEqual(view.focused, [["option-question-stem", { preventScroll: true }]]);
  assert.equal(view.scroller.scrollTop, 60,
    "the stem rises only until its bottom edge and the 8 px margin are inside the area");
  const top = 208 - view.scroller.scrollTop;
  const bottom = 252 - view.scroller.scrollTop;
  assert.ok(top >= 0 && bottom <= 200,
    `the focused stem is inside the viewport, top=${top} bottom=${bottom}`);
});

test("a stem already inside the viewport is not scrolled when it takes focus", async t => {
  const { h, Card } = fixture(t, sixOptions);
  const tree = h.draw({ type: Card, props: queueProps(h) });
  const view = viewportCard({ scrollTop: 0, rows: { F: [250, 300] }, stem: [40, 84] });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  assert.deepEqual(view.focused, [["option-question-stem", { preventScroll: true }]]);
  assert.equal(view.scroller.scrollTop, 0, "a visible stem stays where the reader left the card");
});

test("a visible stem with the option far below stays at the card top", async t => {
  const { h, Card } = fixture(t, sixOptions);
  const tree = h.draw({ type: Card, props: queueProps(h) });
  // The stem is fully readable at the top and the recommended row is below the fold: the
  // card keeps its own top so the context and decided rows above the question stay in view.
  const view = viewportCard({ scrollTop: 40, rows: { F: [250, 300] }, stem: [40, 84] });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  assert.equal(view.scroller.scrollTop, 0, "the card opens at its own top");
  assert.deepEqual(view.focused, [["option-question-stem", { preventScroll: true }]],
    "the keyboard stays on the question while the option is below the fold");
});

test("a queue card focuses a recommended option that is already in view without scrolling", async t => {
  const { h, Card } = fixture(t, sixOptions);
  const tree = h.draw({ type: Card, props: queueProps(h) });
  const view = viewportCard({ scrollTop: 0, rows: { F: [80, 130] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  assert.equal(view.scroller.scrollTop, 0);
  assert.deepEqual(view.focused, [["option-row-F", { preventScroll: true }]]);
});

test("a queue card without a recommendation focuses the first visible option", async t => {
  const { h, Card } = fixture(t, twoOptions);
  const tree = h.draw({ type: Card, props: queueProps(h) });
  const view = viewportCard({ scrollTop: 0, rows: { A: [60, 110], B: [130, 180] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  assert.deepEqual(view.focused, [["option-row-A", { preventScroll: true }]]);
});

test("a card selected while focus stays in the list still starts at the top", async t => {
  const { h, Card } = fixture(t, sixOptions);
  const tree = h.draw({ type: Card, props: queueProps(h, { focusOptionsOnOpen: false }) });
  const view = viewportCard({ scrollTop: 69, rows: { F: [250, 300] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  assert.equal(view.scroller.scrollTop, 0);
  assert.deepEqual(view.focused, [], "the list keeps the keyboard");
});

test("a card whose preamble hides the question opens with the least scroll that shows it", async t => {
  const { h, Card } = fixture(t, sixOptions);
  const tree = h.draw({ type: Card, props: queueProps(h, { focusOptionsOnOpen: false }) });
  // The 200 px reading area with the stem at 208..252: opening at the top shows only the
  // context lines above it, and the first option would sit far below the fold.
  const view = viewportCard({ scrollTop: 69, rows: { A: [250, 300] }, stem: [208, 252] });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  assert.equal(view.scroller.scrollTop, 60,
    "the least movement that shows the stem keeps the context above it in the frame");
  assert.deepEqual(view.focused, [], "the list keeps the keyboard");
  const top = 208 - view.scroller.scrollTop;
  const bottom = 252 - view.scroller.scrollTop;
  assert.ok(top >= 0 && bottom <= 200,
    `the question is inside the viewport, top=${top} bottom=${bottom}`);
});

test("the second reveal pass leaves a scroll the reader took in the meantime", async t => {
  const { h, Card } = fixture(t, sixOptions);
  const tree = h.draw({ type: Card, props: queueProps(h, { focusOptionsOnOpen: false }) });
  const view = viewportCard({ scrollTop: 69, rows: { A: [250, 300] }, stem: [208, 252] });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  assert.equal(view.scroller.scrollTop, 60, "the first pass shows the stem with the least movement");
  // The reader scrolls inside the 200 ms the card waits for its footer to settle.
  view.scroller.scrollTop = 320;
  await new Promise(resolve => setTimeout(resolve, 260));
  assert.equal(view.scroller.scrollTop, 320, "the later pass must not pull the reader back");
});

test("a redraw of the same queue card keeps the reader's scroll position", async t => {
  const { h, Card } = fixture(t, twoOptions);
  const props = queueProps(h);
  let tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollTop: 0, rows: { A: [60, 110], B: [130, 180] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  assert.deepEqual(view.focused, [["option-row-A", { preventScroll: true }]]);
  view.scroller.scrollTop = 120;
  tree = h.draw({ type: Card, props });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  assert.equal(view.scroller.scrollTop, 120, "a redraw must not reset the scroll");
  assert.equal(view.focused.length, 1, "a redraw must not move the focus again");
});

test("moving to another question on the same queue card keeps the scroll position", async t => {
  const reply = "1) Pick one?\nA One\nB Two\n\n2) Pick again?\nA Ship\nB Wait\n\nReply with 1A 2B.";
  const { h, Card } = fixture(t, reply);
  const props = queueProps(h);
  const tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollTop: 0, rows: { A: [60, 110], B: [130, 180] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  view.scroller.scrollTop = 120;
  byId(h, tree, "option-question-1").props.onPress();
  const next = h.draw({ type: Card, props });
  byId(h, next, "option-card").props.ref(view.card);
  await afterFocus();
  assert.equal(view.scroller.scrollTop, 120, "switching questions keeps the reader's place");
});

test("folding options with Titles only keeps the scroll position", async t => {
  const reply = "1) Pick one?\nA Ship\n  Run the deploy check.\nB Wait\n\nReply: A";
  const { h, Card } = fixture(t, reply);
  const props = queueProps(h);
  const tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollTop: 0, rows: { A: [60, 110], B: [130, 180] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  view.scroller.scrollTop = 120;
  byId(h, tree, "option-titles-toggle").props.onPress();
  const next = h.draw({ type: Card, props });
  byId(h, next, "option-card").props.ref(view.card);
  await afterFocus();
  assert.equal(view.scroller.scrollTop, 120, "a fold must not reset the scroll");
});

test("Options below scrolls to the first option without choosing or sending", async t => {
  const { h, s, Card } = fixture(t, sixOptions);
  const tree = h.draw({ type: Card, props: queueProps(h) });
  const view = viewportCard({ scrollTop: 0, rows: { A: [250, 300] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  const link = byId(h, tree, "option-options-below");
  assert.ok(link, "the queue card offers the jump because the first option is below the viewport");
  assert.equal(h.text(link), "Options below");
  link.props.onPress();
  assert.equal(view.scroller.scrollTop, 242, "the first option moves to the top of the reading area");
  assert.deepEqual(s.getOptionSessionAt("a", 10).choices, {});
  assert.deepEqual(s.getOptionSessionAt("a", 10).dismissed, false);
});

test("a short queue card whose first option is already visible leaves no Options below slot", async t => {
  const { h, Card } = fixture(t, twoOptions);
  const props = queueProps(h);
  let tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollTop: 0, rows: { A: [40, 90], B: [100, 150] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  tree = h.draw({ type: Card, props });
  const link = byId(h, tree, "option-options-below");
  assert.equal(link, undefined, "a short question renders no link and reserves no height");
  const scroll = byId(h, tree, "answer-queue-card-scroll");
  assert.equal(h.nodes(scroll, node => node.props.testID === "option-options-below").length, 0,
    "no hidden placeholder stays inside the queue scroll area");
  assert.ok(byId(h, tree, "option-row-A"), "the option itself stays on the card");
  assert.equal(view.scroller.scrollTop, 0, "the card does not scroll");
});

test("Options below follows scrolling and hides in place once the first option is in view", async t => {
  const { h, Card } = fixture(t, twoOptions);
  const props = queueProps(h);
  let tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollTop: 0, rows: { A: [250, 300] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  tree = h.draw({ type: Card, props });
  assert.equal(hidden(byId(h, tree, "option-options-below")), false, "the first option starts below the fold");
  view.setRow("A", 40, 90);
  byId(h, tree, "answer-queue-card-scroll").props.onScroll();
  tree = h.draw({ type: Card, props });
  const link = byId(h, tree, "option-options-below");
  assert.ok(link, "the hidden link stays in the DOM as a placeholder");
  assert.equal(hidden(link), true, "the link hides once the option is in view");
  assert.equal(minHeight(link), 24, "hiding keeps the link's height");
  const before = view.scroller.scrollTop;
  link.props.onPress();
  assert.equal(view.scroller.scrollTop, before, "a hidden link must not scroll the card");
  assert.ok(byId(h, tree, "option-row-A"), "the option stays on the card");
  view.setRow("A", 250, 300);
  byId(h, tree, "answer-queue-card-scroll").props.onScroll();
  tree = h.draw({ type: Card, props });
  assert.equal(hidden(byId(h, tree, "option-options-below")), false, "scrolling back to the top brings the link back");
});

test("a half-visible or bottom-faded first option keeps Options below", async t => {
  const { h, Card } = fixture(t, twoOptions);
  const props = queueProps(h);
  let tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollTop: 0, rows: { A: [140, 190] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  const linkAfter = (top, bottom) => {
    view.setRow("A", top, bottom);
    byId(h, tree, "answer-queue-card-scroll").props.onScroll();
    tree = h.draw({ type: Card, props });
    return byId(h, tree, "option-options-below");
  };
  assert.equal(hidden(linkAfter(140, 190)), false, "a first option cut by the bottom fade still needs the link");
  assert.equal(hidden(linkAfter(250, 300)), false, "a first option below the viewport needs the link");
  assert.equal(hidden(linkAfter(40, 90)), true, "a fully visible first option needs no link");
  assert.equal(hidden(linkAfter(-30, 20)), true, "a first option scrolled above the viewport needs no link");
});

test("hiding Options below while it holds focus hands the keyboard to the stem", async t => {
  const { h, Card } = fixture(t, twoOptions);
  const props = queueProps(h);
  let tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollTop: 0, rows: { A: [250, 300] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  tree = h.draw({ type: Card, props });
  assert.equal(hidden(byId(h, tree, "option-options-below")), false);
  view.focused.length = 0;
  view.card.ownerDocument.activeElement = {
    getAttribute: name => name === "data-testid" ? "option-options-below" : null,
  };
  view.setRow("A", 40, 90);
  byId(h, tree, "answer-queue-card-scroll").props.onScroll();
  tree = h.draw({ type: Card, props });
  assert.equal(hidden(byId(h, tree, "option-options-below")), true, "the link is hidden");
  assert.deepEqual(view.focused, [["option-question-stem", { preventScroll: true }]],
    "focus goes to the stem without scrolling the host page");
});

test("clicking Options below hands the keyboard to the first option once it hides the link", async t => {
  const { h, Card } = fixture(t, sixOptions);
  const props = queueProps(h);
  let tree = h.draw({ type: Card, props });
  const scroller = {
    scrollTop: 0, clientHeight: 200, scrollHeight: 600,
    getBoundingClientRect: () => ({ top: 0, bottom: 200, left: 0, right: 320 }),
  };
  const focused = [];
  const row = {
    focus: options => focused.push(["option-row-A", options]),
    closest: selector => selector === '[data-testid="answer-queue-card-scroll"]' ? scroller : null,
    getBoundingClientRect: () => ({ top: 250 - scroller.scrollTop, bottom: 300 - scroller.scrollTop, left: 0, right: 100 }),
  };
  const stem = {
    focus: options => focused.push(["option-question-stem", options]),
    closest: selector => selector === '[data-testid="answer-queue-card-scroll"]' ? scroller : null,
    getBoundingClientRect: () => ({ top: 40, bottom: 84, left: 0, right: 300 }),
  };
  const link = { getAttribute: name => name === "data-testid" ? "option-options-below" : null };
  const card = {
    ownerDocument: { visibilityState: "visible", activeElement: link },
    querySelector: selector => selector === '[data-testid="answer-queue-card-scroll"]' ? scroller
      : selector === '[data-testid="option-question-stem"]' ? stem
      : selector === '[data-testid="option-row-A"]' ? row : null,
  };
  byId(h, tree, "option-card").props.ref(card);
  await afterFocus();
  focused.length = 0;
  byId(h, tree, "option-options-below").props.onPress();
  assert.equal(scroller.scrollTop, 242);
  assert.deepEqual(focused, [["option-row-A", { preventScroll: true }]],
    "focus lands on the first option without scrolling the host page");
  tree = h.draw({ type: Card, props });
  const hiddenLink = byId(h, tree, "option-options-below");
  assert.ok(hiddenLink, "the link stays in the DOM as a placeholder");
  assert.equal(hidden(hiddenLink), true, "the link hides once the option is in view");
});

test("clicking Options below keeps the first option in the viewport after the link hides", async t => {
  for (const { width, linkHeight } of [{ width: 1280, linkHeight: 24 }, { width: 390, linkHeight: 44 }]) {
    const { h, Card } = fixture(t, sixOptions, { width });
    const props = queueProps(h);
    let tree = h.draw({ type: Card, props });
    // Rows are content rectangles in a reflowing layout: removing the link node collapses
    // its height plus the card body gap and pulls the first option up by that much.
    const view = viewportCard({ scrollTop: 0, rows: { A: [250, 300] }, reflow: { linkHeight } });
    byId(h, tree, "option-card").props.ref(view.card);
    await afterFocus();
    tree = h.draw({ type: Card, props });
    const link = byId(h, tree, "option-options-below");
    assert.ok(link && !hidden(link), `width ${width}: the link starts shown`);
    assert.equal(minHeight(link), linkHeight, `width ${width}: the link has its touch height`);
    view.setLinkPresent(true);
    assert.ok(view.rowRect("A").top > view.scroller.clientHeight, `width ${width}: the first option starts below the fold`);
    link.props.onPress();
    tree = h.draw({ type: Card, props });
    const after = byId(h, tree, "option-options-below");
    view.setLinkPresent(!!after);
    tree = h.draw({ type: Card, props });
    const rect = view.rowRect("A");
    assert.ok(rect.top >= 0 && rect.bottom <= view.scroller.clientHeight - 24,
      `width ${width}: the first option stays inside the viewport, top=${rect.top} bottom=${rect.bottom}`);
    assert.ok(after, `width ${width}: the hidden link stays in the DOM as a placeholder`);
    assert.equal(hidden(after), true, `width ${width}: the link hides once the option is in view`);
  }
});

test("switching questions or resizing the card rechecks Options below", async t => {
  const reply = "1) Short?\nA One\nB Two\n\n2) Long?\nA One\nB Two\n\nReply with a letter.";
  const { h, Card } = fixture(t, reply);
  const props = queueProps(h);
  let tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollTop: 0, rows: { A: [40, 90], B: [100, 150] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  tree = h.draw({ type: Card, props });
  byId(h, tree, "option-card").props.ref(view.card);
  assert.equal(byId(h, tree, "option-options-below"), undefined, "question one's visible options need no slot");

  view.setRow("A", 250, 300);
  byId(h, tree, "option-question-1").props.onPress();
  tree = h.draw({ type: Card, props });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  tree = h.draw({ type: Card, props });
  byId(h, tree, "option-card").props.ref(view.card);
  assert.equal(hidden(byId(h, tree, "option-options-below")), false, "question two's first option is below the fold");

  view.setRow("A", 40, 90);
  view.scroller.clientHeight = 100;
  byId(h, tree, "answer-queue-card-scroll").props.onLayout();
  tree = h.draw({ type: Card, props });
  byId(h, tree, "option-card").props.ref(view.card);
  assert.equal(hidden(byId(h, tree, "option-options-below")), false, "a shorter reading area cuts the option at the bottom fade");

  view.scroller.clientHeight = 200;
  byId(h, tree, "answer-queue-card-scroll").props.onLayout();
  tree = h.draw({ type: Card, props });
  byId(h, tree, "option-card").props.ref(view.card);
  assert.equal(hidden(byId(h, tree, "option-options-below")), true, "a tall enough reading area shows the option fully");
});

test("the question stem shows a focus ring while it holds the keyboard", async t => {
  const { h, Card } = fixture(t, sixOptions);
  const props = queueProps(h);
  let tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollTop: 0, rows: { F: [250, 300] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  const outline = node => [node.props.style].flat().find(part => part && "outlineStyle" in part) ?? {};
  const self = node => ({ target: node, currentTarget: node });
  let stem = byId(h, tree, "option-question-stem");
  assert.equal(typeof stem.props.onFocus, "function", "the stem reports its own focus on the web");
  assert.equal(outline(stem).outlineStyle, "none", "no ring before the stem is focused");
  stem.props.onFocus(self(stem));
  tree = h.draw({ type: Card, props });
  stem = byId(h, tree, "option-question-stem");
  assert.equal(outline(stem).outlineStyle, "solid", "a programmatic focus must be visible, not only :focus-visible");
  assert.equal(outline(stem).outlineColor, h.tokens.accent);
  stem.props.onBlur(self(stem));
  tree = h.draw({ type: Card, props });
  assert.equal(outline(byId(h, tree, "option-question-stem")).outlineStyle, "none");

  // Focus events bubble: a control inside the stem keeps its own ring and must not
  // repaint the whole stem, or the reader loses track of the smaller control.
  const multi = byId(h, tree, "option-multi-toggle");
  multi.props.onFocus(self(multi));
  byId(h, tree, "option-question-stem").props.onFocus({ target: multi, currentTarget: byId(h, tree, "option-question-stem") });
  tree = h.draw({ type: Card, props });
  assert.equal(outline(byId(h, tree, "option-question-stem")).outlineStyle, "none",
    "a control inside the stem does not draw the stem ring");
  assert.equal(outline(byId(h, tree, "option-multi-toggle")).outlineStyle, "solid",
    "the bubbling stem handler must not overwrite the control's ring");
});

test("Options below takes a keyboard focus ring and a 44 px target on a narrow screen", async t => {
  const { h, Card } = fixture(t, sixOptions);
  const props = queueProps(h);
  let tree = h.draw({ type: Card, props });
  const outline = node => [node.props.style].flat().find(part => part && "outlineStyle" in part) ?? {};
  const height = node => [node.props.style].flat().find(part => part && "minHeight" in part)?.minHeight;
  let link = byId(h, tree, "option-options-below");
  assert.equal(typeof link.props.onFocus, "function", "the link joins the card's focus ring");
  assert.equal(outline(link).outlineStyle, "none");
  link.props.onFocus();
  tree = h.draw({ type: Card, props });
  link = byId(h, tree, "option-options-below");
  assert.equal(outline(link).outlineStyle, "solid");
  assert.equal(height(link), 24, "a mouse-width card keeps the small link");

  const narrow = fixture(t, sixOptions, { width: 390 });
  const narrowTree = narrow.h.draw({ type: narrow.Card, props: queueProps(narrow.h) });
  assert.equal(height(byId(narrow.h, narrowTree, "option-options-below")), 44,
    "a narrow web queue must reach the 44 px touch target");
});

test("every scrolling web surface offers Options below and the timeline does not", async t => {
  const { h, Card } = fixture(t, sixOptions);
  for (const surface of ["popover", "dock"]) {
    const props = { agentId: "a", at: 10, tokens: h.tokens, surface };
    const tree = h.draw({ type: Card, props });
    const link = byId(h, tree, "option-options-below");
    assert.ok(link, `${surface} draws Options below`);
    assert.equal(hidden(link), false, `${surface} keeps the link shown until the geometry says otherwise`);
  }
  const timeline = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "timeline" } });
  assert.equal(byId(h, timeline, "option-options-below"), undefined,
    "a timeline card has no question scroll area of its own");
});

test("a docked card offers Options below and scrolls its own question area", async t => {
  const { h, s, Card } = fixture(t, sixOptions);
  const props = { agentId: "a", at: 10, tokens: h.tokens, surface: "dock" };
  let tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollerTestId: "option-question-scroll", rows: { A: [250, 300] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  tree = h.draw({ type: Card, props });
  const link = byId(h, tree, "option-options-below");
  assert.ok(link, "the docked card offers the jump because the first option is below its question area");
  assert.equal(hidden(link), false, "the first option starts below the question area");
  link.props.onPress();
  assert.equal(view.scroller.scrollTop, 242, "the first option moves to the top of the question area");
  assert.deepEqual(s.getOptionSessionAt("a", 10).choices, {});
  assert.deepEqual(s.getOptionSessionAt("a", 10).dismissed, false);
});

test("a popover card offers Options below when the first option is below its fold", async t => {
  const { h, Card } = fixture(t, sixOptions);
  const props = { agentId: "a", at: 10, tokens: h.tokens, surface: "popover" };
  let tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollerTestId: "option-question-scroll", rows: { A: [250, 300] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  tree = h.draw({ type: Card, props });
  const link = byId(h, tree, "option-options-below");
  assert.ok(link, "the popover card offers the jump because the first option is below its question scroll");
  assert.equal(hidden(link), false, "the first option starts below the popover's fold");
  link.props.onPress();
  assert.equal(view.scroller.scrollTop, 242, "the first option moves to the top of the question scroll");

  const narrow = fixture(t, sixOptions, { width: 390 });
  const compactTree = narrow.h.draw({ type: narrow.Card, props: {
    agentId: "a", at: 10, tokens: narrow.h.tokens, surface: "popover", compact: true,
  } });
  const compactLink = byId(narrow.h, compactTree, "option-options-below");
  assert.ok(compactLink, "the compact popover sheet also draws the link");
  assert.equal(minHeight(compactLink), 44, "the compact sheet keeps the 44 px touch target");
});

test("a short docked card leaves no Options below slot", async t => {
  const { h, Card } = fixture(t, twoOptions);
  const props = { agentId: "a", at: 10, tokens: h.tokens, surface: "dock" };
  let tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollerTestId: "option-question-scroll", rows: { A: [40, 90], B: [100, 150] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  // The browser lays the question scroll out after mount; the docked card has no open timer.
  byId(h, tree, "option-question-scroll").props.onLayout({ nativeEvent: { layout: { height: 200 } } });
  tree = h.draw({ type: Card, props });
  const link = byId(h, tree, "option-options-below");
  assert.equal(link, undefined, "a short docked question renders no link and reserves no height");
});

test("a docked short card drops the Options below slot after its opening layout settles", async t => {
  const { h, Card } = fixture(t, twoOptions);
  const props = { agentId: "a", at: 10, tokens: h.tokens, surface: "dock" };
  let tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollerTestId: "option-question-scroll", rows: { A: [250, 300] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  // The dock opens inside a resizing host panel: the first layout read finds the option
  // below a still-growing question area, so the link and its slot appear.
  byId(h, tree, "option-question-scroll").props.onLayout({ nativeEvent: { layout: { height: 80 } } });
  tree = h.draw({ type: Card, props });
  assert.equal(hidden(byId(h, tree, "option-options-below")), false, "the opening geometry needs the link");
  // Once the panel settles on a height that shows the whole first option, the short card
  // must not keep the hidden 24 px slot.
  view.setRow("A", 40, 90);
  byId(h, tree, "option-question-scroll").props.onLayout({ nativeEvent: { layout: { height: 200 } } });
  tree = h.draw({ type: Card, props });
  assert.equal(byId(h, tree, "option-options-below"), undefined,
    "the settled short dock leaves no link and no hidden slot");
  const scroller = byId(h, tree, "option-question-scroll");
  assert.equal(h.nodes(scroller, node => node.props.testID === "option-options-below").length, 0,
    "the question scroll starts with the stem, not a placeholder");
});

test("a docked long card keeps its hidden Options below slot across later layout measurements", async t => {
  for (const mode of ["scroll", "click"]) {
    const { h, Card } = fixture(t, sixOptions);
    const props = { agentId: "a", at: 10, tokens: h.tokens, surface: "dock" };
    let tree = h.draw({ type: Card, props });
    const view = viewportCard({ scrollerTestId: "option-question-scroll", rows: { A: [250, 300] }, reflow: { linkHeight: 24 } });
    byId(h, tree, "option-card").props.ref(view.card);
    await afterFocus();
    byId(h, tree, "option-question-scroll").props.onLayout({ nativeEvent: { layout: { height: 200 } } });
    tree = h.draw({ type: Card, props });
    if (mode === "scroll") {
      view.setRow("A", 40, 90);
      byId(h, tree, "option-question-scroll").props.onScroll({ nativeEvent: {
        contentOffset: { y: 210 }, contentSize: { height: 600 }, layoutMeasurement: { height: 200 },
      } });
    } else {
      byId(h, tree, "option-options-below").props.onPress();
    }
    tree = h.draw({ type: Card, props });
    const hiddenLink = byId(h, tree, "option-options-below");
    assert.ok(hiddenLink, `${mode}: the hidden link stays in place`);
    assert.equal(hidden(hiddenLink), true, `${mode}: a reader hide keeps the link hidden`);
    assert.equal(minHeight(hiddenLink), 24, `${mode}: the hidden link keeps its desktop height`);
    byId(h, tree, "option-question-scroll").props.onLayout({ nativeEvent: { layout: { height: 200 } } });
    byId(h, tree, "option-question-scroll").props.onContentSizeChange(320, 600);
    tree = h.draw({ type: Card, props });
    const after = byId(h, tree, "option-options-below");
    assert.ok(after, `${mode}: a later layout measurement must not drop the reader-pinned slot`);
    assert.equal(hidden(after), true, `${mode}: the slot stays hidden after layout measurements`);
    assert.equal(minHeight(after), 24, `${mode}: the slot height stays 24 px after layout measurements`);
  }
});

test("docked and popover cards put Options below inside the question scroll", async t => {
  const { h, Card } = fixture(t, sixOptions);
  for (const surface of ["dock", "popover"]) {
    const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface } });
    const scroller = byId(h, tree, "option-question-scroll");
    assert.ok(scroller, `${surface}: the card scrolls its own question area`);
    const links = h.nodes(scroller, node => node.props.testID === "option-options-below");
    assert.equal(links.length, 1, `${surface}: Options below renders once, inside the question scroll`);
    assert.equal(h.nodes(tree, node => node.props.testID === "option-options-below").length, 1,
      `${surface}: the link is not drawn a second time above the scroll area`);
    const order = h.nodes(scroller, node => node.props.testID === "option-options-below"
      || node.props.testID === "option-question-stem");
    assert.deepEqual(order.map(node => node.props.testID), ["option-options-below", "option-question-stem"],
      `${surface}: the link sits above the stem, like the queue and the compact sheet`);
  }

  const queueTree = h.draw({ type: Card, props: queueProps(h) });
  const queueScroll = byId(h, queueTree, "answer-queue-card-scroll");
  assert.equal(h.nodes(queueScroll, node => node.props.testID === "option-options-below").length, 1,
    "the queue card keeps Options below inside its own scroll area");

  const narrow = fixture(t, sixOptions, { width: 390 });
  const compactTree = narrow.h.draw({ type: narrow.Card, props: {
    agentId: "a", at: 10, tokens: narrow.h.tokens, surface: "popover", compact: true,
  } });
  const compactScroll = byId(narrow.h, compactTree, "option-question-scroll");
  assert.equal(narrow.h.nodes(compactScroll, node => node.props.testID === "option-options-below").length, 1,
    "the compact sheet keeps Options below inside its scroll area");
});

test("short cards on the queue, dock, popover and compact 390 sheet all leave no Options below slot", async t => {
  const cases = [
    { label: "queue", surface: "queue", width: 1280, compact: false, scrollerTestId: "answer-queue-card-scroll" },
    { label: "dock", surface: "dock", width: 1280, compact: false, scrollerTestId: "option-question-scroll" },
    { label: "popover", surface: "popover", width: 1280, compact: false, scrollerTestId: "option-question-scroll" },
    { label: "compact 390 sheet", surface: "popover", width: 390, compact: true, scrollerTestId: "option-question-scroll" },
  ];
  for (const { label, surface, width, compact, scrollerTestId } of cases) {
    const { h, Card } = fixture(t, twoOptions, { width });
    const props = surface === "queue"
      ? queueProps(h)
      : { agentId: "a", at: 10, tokens: h.tokens, surface, compact };
    let tree = h.draw({ type: Card, props });
    const view = viewportCard({ scrollerTestId, rows: { A: [40, 90], B: [100, 150] } });
    byId(h, tree, "option-card").props.ref(view.card);
    await afterFocus();
    byId(h, tree, scrollerTestId).props.onLayout({ nativeEvent: { layout: { height: 200 } } });
    tree = h.draw({ type: Card, props });
    assert.equal(byId(h, tree, "option-options-below"), undefined,
      `${label}: a short question renders no link and reserves no height`);
    const scroller = byId(h, tree, scrollerTestId);
    assert.ok(scroller, `${label}: the scroll area stays on the card`);
    assert.equal(h.nodes(scroller, node => node.props.testID === "option-options-below").length, 0,
      `${label}: no hidden slot stays in the scroll area`);
    assert.ok(byId(h, tree, "option-row-A"), `${label}: the first option stays visible`);
    assert.equal(view.scroller.scrollTop, 0, `${label}: the card does not scroll`);
  }
});

test("a non-scrolling question area never counts the bottom fade", async t => {
  const { h, Card } = fixture(t, twoOptions);
  const props = { agentId: "a", at: 10, tokens: h.tokens, surface: "dock" };
  let tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollerTestId: "option-question-scroll", rows: { A: [150, 190] },
    scrollHeight: 200, clientHeight: 200 });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  byId(h, tree, "option-question-scroll").props.onLayout({ nativeEvent: { layout: { height: 200 } } });
  tree = h.draw({ type: Card, props });
  assert.equal(byId(h, tree, "option-options-below"), undefined,
    "with no scroll range the row's bottom at the area edge is visible and needs no slot");
  view.scroller.scrollHeight = 600;
  byId(h, tree, "option-question-scroll").props.onScroll({ nativeEvent: {
    contentOffset: { y: 0 }, contentSize: { height: 600 }, layoutMeasurement: { height: 200 },
  } });
  tree = h.draw({ type: Card, props });
  assert.equal(hidden(byId(h, tree, "option-options-below")), false,
    "once the area can scroll the bottom fade applies");
});

test("the docked card rechecks Options below as its question area scrolls or resizes", async t => {
  const { h, Card } = fixture(t, twoOptions);
  const props = { agentId: "a", at: 10, tokens: h.tokens, surface: "dock" };
  let tree = h.draw({ type: Card, props });
  const view = viewportCard({ scrollerTestId: "option-question-scroll", rows: { A: [250, 300] } });
  byId(h, tree, "option-card").props.ref(view.card);
  await afterFocus();
  byId(h, tree, "option-question-scroll").props.onLayout({ nativeEvent: { layout: { height: 200 } } });
  tree = h.draw({ type: Card, props });
  assert.equal(hidden(byId(h, tree, "option-options-below")), false, "the first option starts below the area");
  view.setRow("A", 40, 90);
  byId(h, tree, "option-question-scroll").props.onScroll({ nativeEvent: {
    contentOffset: { y: 0 }, contentSize: { height: 600 }, layoutMeasurement: { height: 200 },
  } });
  tree = h.draw({ type: Card, props });
  assert.equal(hidden(byId(h, tree, "option-options-below")), true, "the link hides once the option is in view");
  view.setRow("A", 250, 300);
  byId(h, tree, "option-question-scroll").props.onLayout({ nativeEvent: { layout: { height: 200 } } });
  tree = h.draw({ type: Card, props });
  assert.equal(hidden(byId(h, tree, "option-options-below")), false, "a layout event brings the link back");
  byId(h, tree, "option-question-scroll").props.onContentSizeChange(320, 600);
  tree = h.draw({ type: Card, props });
  assert.equal(hidden(byId(h, tree, "option-options-below")), false,
    "a content size change rechecks without throwing");
});

test("clicking Options below in a docked card hands focus to the first option", async t => {
  const { h, Card } = fixture(t, sixOptions);
  const props = { agentId: "a", at: 10, tokens: h.tokens, surface: "dock" };
  let tree = h.draw({ type: Card, props });
  const scroller = {
    scrollTop: 0, clientHeight: 200, scrollHeight: 600,
    getBoundingClientRect: () => ({ top: 0, bottom: 200, left: 0, right: 320 }),
  };
  const focused = [];
  const row = {
    focus: options => focused.push(["option-row-A", options]),
    closest: selector => selector === '[data-testid="option-question-scroll"]' ? scroller : null,
    getBoundingClientRect: () => ({ top: 250 - scroller.scrollTop, bottom: 300 - scroller.scrollTop, left: 0, right: 100 }),
  };
  const stem = {
    focus: options => focused.push(["option-question-stem", options]),
    closest: selector => selector === '[data-testid="option-question-scroll"]' ? scroller : null,
    getBoundingClientRect: () => ({ top: 40, bottom: 84, left: 0, right: 300 }),
  };
  const link = { getAttribute: name => name === "data-testid" ? "option-options-below" : null };
  const card = {
    ownerDocument: { visibilityState: "visible", activeElement: link },
    querySelector: selector => selector === '[data-testid="option-question-scroll"]' ? scroller
      : selector === '[data-testid="option-question-stem"]' ? stem
      : selector === '[data-testid="option-row-A"]' ? row : null,
  };
  byId(h, tree, "option-card").props.ref(card);
  await afterFocus();
  tree = h.draw({ type: Card, props });
  focused.length = 0;
  byId(h, tree, "option-options-below").props.onPress();
  assert.equal(scroller.scrollTop, 242);
  assert.deepEqual(focused, [["option-row-A", { preventScroll: true }]],
    "focus lands on the first option without scrolling the host page");
  tree = h.draw({ type: Card, props });
  const hiddenLink = byId(h, tree, "option-options-below");
  assert.ok(hiddenLink, "the link stays in the DOM as a placeholder");
  assert.equal(hidden(hiddenLink), true, "the link hides once the option is in view");
});

test("the popover still scrolls the recommended row into view", async t => {
  const { h, Card } = fixture(t, sixOptions);
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "popover" } });
  const scroller = {
    scrollTop: 0, clientHeight: 200, scrollHeight: 600,
    getBoundingClientRect: () => ({ top: 0, bottom: 200, left: 0, right: 320 }),
  };
  const focused = [];
  const row = {
    focus: options => focused.push(["option-row-F", options]),
    closest: selector => selector === '[data-testid="option-question-scroll"]' ? scroller : null,
    getBoundingClientRect: () => ({ top: 250, bottom: 300, left: 0, right: 100 }),
  };
  const card = { querySelector: selector => selector === '[data-testid="option-row-F"]' ? row : null };
  byId(h, tree, "option-card").props.ref(card);
  await afterFocus();
  assert.deepEqual(focused, [["option-row-F", { preventScroll: true }]]);
  assert.ok(scroller.scrollTop > 0, `the popover still reveals the row, scrollTop=${scroller.scrollTop}`);
});

// The queue screen itself: two cards, both with the row below the fold. J/K must open the
// next card at its top, and a letter typed while the stem holds focus must still answer.
const NOW = Date.UTC(2026, 0, 4, 12);
const FIRST = NOW - 600_000;
const SECOND = NOW - 120_000;
const queueReply = "1) Which plan?\nA Ship\nB Wait\n\nRecommended: A";
const queueRow = (agentId, title, askedAt) => ({ agentId, title, askedAt, questionCount: 1, firstQuestionTitle: "Which plan?" });

function queuePage(id, at) {
  return { agentId: id, agent: { id, status: "idle", lastUserMessageAt: null },
    entries: [{ timestamp: new Date(at).toISOString(), item: { type: "assistant_message", text: queueReply } }] };
}

function queueFixture(t, params = {}) {
  const rows = [queueRow("blue", "Blue conversation", SECOND), queueRow("amber", "Amber conversation", FIRST)];
  const agents = {
    ref(ref) {
      const id = ref.id;
      return { id, timeline: { refetch: async () => queuePage(id, id === "amber" ? FIRST : SECOND) },
        subscribe: () => () => {}, async send() {} };
    },
  };
  const h = createToolHarness("web", {
    locale: "en", width: 1280,
    paseo: { agents },
    historyRpc: { async unanswered() {
      return { rows, unchecked: [], checkedConversations: rows.map(row => row.agentId),
        listedConversations: rows.map(row => row.agentId), directoryPartial: false };
    } },
    preferences: { sendHold: false, textScale: 1 },
  });
  const session = h.load("client/option-session.ts");
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  t.after(() => { h.unmount(); session.abortSendHolds(); h.dispose(); });
  const props = { theme: { colors: {} }, layout: { compact: false, platform: "web" }, host: { id: "host" }, params, navigation: undefined };
  const draw = () => h.draw({ type: Screen, props });
  const one = (id, root = draw()) => h.nodes(root, node => node.props.testID === id)[0];
  async function settle() {
    for (let i = 0; i < 6; i++) { draw(); await new Promise(setImmediate); }
    return draw();
  }
  function key(value, target) {
    let prevented = false;
    one("answer-queue").props.onKeyDown({
      key: value, nativeEvent: {}, target, currentTarget: {},
      preventDefault() { prevented = true; }, stopPropagation() {}, ...{},
    });
    return prevented;
  }
  return { h, session, one, settle, key };
}

function queueCardProbe(q) {
  const focused = [];
  let scroller = null;
  const attach = (tree, title, { scrollTop = 0 } = {}) => {
    scroller = { scrollTop, clientHeight: 200, scrollHeight: 600,
      getBoundingClientRect: () => ({ top: 0, bottom: 200, left: 0, right: 320 }) };
    const rows = new Map(q.h.nodes(tree, node => /^option-row-[A-Z]$/.test(node.props.testID ?? "")).map(({ props }) => {
      const id = props.testID;
      const element = {
        focus: options => focused.push([title, id, options]),
        closest: selector => selector === '[data-testid="answer-queue-card-scroll"]' ? scroller : null,
        getBoundingClientRect: () => ({ top: 250, bottom: 300, left: 0, right: 100 }),
      };
      return [`[data-testid="${id}"]`, element];
    }));
    const stem = {
      focus: options => focused.push([title, "option-question-stem", options]),
      closest: selector => selector === '[data-testid="answer-queue-card-scroll"]' ? scroller : null,
      getBoundingClientRect: () => ({ top: 40, bottom: 84, left: 0, right: 300 }),
    };
    q.one("option-card", tree).props.ref({
      ownerDocument: { visibilityState: "visible", activeElement: null },
      querySelector: selector => selector === '[data-testid="answer-queue-card-scroll"]' ? scroller
        : selector === '[data-testid="option-question-stem"]' ? stem : rows.get(selector) ?? null,
    });
  };
  return { attach, focused, scroller: () => scroller };
}

test("J opens the next queue card at its top and a letter from the stem still answers", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const q = queueFixture(t);
  const probe = queueCardProbe(q);
  probe.attach(await q.settle(), "Amber conversation");
  t.mock.timers.tick(0);
  assert.deepEqual(probe.focused, [["Amber conversation", "option-question-stem", { preventScroll: true }]]);
  assert.equal(probe.scroller().scrollTop, 0);

  const card = q.one("option-card");
  const stem = { isContentEditable: false, getAttribute: () => "option-question-stem", closest: () => null };
  card.props.onKeyDown({ key: "b", nativeEvent: {}, target: stem, preventDefault() {}, stopPropagation() {} });
  assert.equal(q.session.getOptionSessionAt("amber", FIRST).choices[0], "B");

  // J from the stem itself: the queue root handles the bubble, no list row involved.
  assert.equal(q.key("j", stem), true);
  const blueTree = await q.settle();
  probe.attach(blueTree, "Blue conversation");
  t.mock.timers.tick(0);
  assert.deepEqual(probe.focused.at(-1), ["Blue conversation", "option-question-stem", { preventScroll: true }]);
  assert.equal(probe.scroller().scrollTop, 0, "the next card starts at its own top");
});

test("a notification landing opens the named card at its top and focuses the stem", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const q = queueFixture(t, { agentId: "blue" });
  const probe = queueCardProbe(q);
  const tree = await q.settle();
  const active = q.one("answer-queue-active");
  assert.ok(active, "the notification's card is open");
  assert.match(q.h.text(active), /Blue conversation/,
    "the named card opens, not the oldest waiting one");
  probe.attach(tree, "Blue conversation", { scrollTop: 69 });
  t.mock.timers.tick(0);
  assert.deepEqual(probe.focused, [["Blue conversation", "option-question-stem", { preventScroll: true }]]);
  assert.equal(probe.scroller().scrollTop, 0, "the landed card starts at its own top");
});
