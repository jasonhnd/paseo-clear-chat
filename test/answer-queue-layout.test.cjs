const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The queue column is a flex box, not a scroller: anything its children ask for beyond the
// window is cut off rather than scrolled. The budget therefore spends the window in
// priority order — the card footer first, then one stem line of the question scroll, then
// the list (three rows, one row, folded), with the just-answered block folding before
// either. Every fixed height is measured on the page: the chrome above the list, the rows
// between the list and the card, the card's footer and Skip, and one list row. These
// numbers are the measurements the acceptance run reads at each size.
const { answerQueueBudget, QUEUE_LAYOUT } = createToolHarness("web", { width: 1440, agents: {} })
  .load("client/components/answer-queue-screen.tsx");

const FOOTER = 50;   // the Send row measured at every size
const SKIP = 44;     // the Skip row under the card
const HINT = 74;     // one "Same question ..." hint row measured at 390 wide
const ROW = 44;      // one list row, and one stem line in the card scroll
const STEM = 52;     // stem line plus the 8 px reveal margin the scroll keeps

const SIZES = [
  { label: "1440x900", height: 900, compact: false, chrome: 220 },
  { label: "1280x720", height: 720, compact: false, chrome: 160 },
  { label: "1024x768", height: 768, compact: false, chrome: 170 },
  { label: "768x1024", height: 1024, compact: false, chrome: 200 },
  { label: "390x844", height: 844, compact: true, chrome: 243 },
  { label: "390x700", height: 700, compact: true, chrome: 243 },
  { label: "390x600", height: 600, compact: true, chrome: 243 },
];

const metrics = (chrome, hints = 0) => ({ chromePx: chrome, tailPx: hints * HINT, footerPx: FOOTER, skipPx: SKIP, rowPx: ROW });

test("0, 1 and 2 hint lines above the card keep the footer inside all seven windows", () => {
  for (const size of SIZES) {
    for (const hints of [0, 1, 2]) {
      for (const rows of [3, 20]) {
        const m = metrics(size.chrome, hints);
        const b = answerQueueBudget(size.height, size.compact, rows, 0, m);
        const fixed = m.chromePx + m.tailPx + m.footerPx + m.skipPx;
        assert.ok(fixed + b.listMin + b.scrollMin <= size.height,
          `${size.label}, ${hints} hints, ${rows} rows: fixed ${fixed} + list ${b.listMin} + scroll ${b.scrollMin} must fit ${size.height}`);
        assert.ok(b.fits, `${size.label}, ${hints} hints, ${rows} rows: the footer fits the window`);
        assert.equal(b.cardMin, FOOTER + SKIP + QUEUE_LAYOUT.gapPx + b.scrollMin,
          `${size.label}: the card keeps its measured footer, the gap and Skip`);
        assert.ok(b.scrollMin >= STEM || b.listFolded, `${size.label}: the stem line goes only after the list folded`);
        if (!b.listFolded) assert.ok(b.listMin >= ROW, `${size.label}: a shown list keeps one full row`);
      }
    }
  }
});

test("two hint lines fold the list before they push the footer out of 390x600", () => {
  // 243 chrome + 148 hints + 50 footer + 44 Skip + 32 column gaps + the card's own 8 px
  // gap = 525 fixed; a 96 px three-row list would cost 673 and one 44 px row 621, so the
  // list folds and the stem line and its margin still fit (577).
  const b = answerQueueBudget(600, true, 20, 0, metrics(243, 2));
  assert.equal(b.listMin, 0, "the list folds before it pushes the footer out");
  assert.equal(b.scrollMin, STEM, "the stem line and its reveal margin survive");
  assert.equal(b.cardMin, FOOTER + SKIP + QUEUE_LAYOUT.gapPx + STEM, "the card keeps its footer, gap, Skip and stem line");
  assert.ok(b.fits, "the footer stays inside the window");
  assert.equal(answerQueueBudget(600, true, 20, 0, metrics(243, 0)).listMin, 96,
    "without the hint rows the same window keeps its three-row list");
});

test("every measured height is spent: dropping one changes the budget", () => {
  const full = metrics(243, 2);
  const base = answerQueueBudget(600, true, 20, 0, full);
  for (const key of ["chromePx", "tailPx", "footerPx", "skipPx"]) {
    const short = { ...full, [key]: 0 };
    const b = answerQueueBudget(600, true, 20, 0, short);
    assert.ok(b.cardMin < base.cardMin || b.listMin > base.listMin,
      `${key}: ignoring the measured value must change the column`);
  }
});

test("a tighter window never gives a list or a scroll more than a taller one", () => {
  const m = metrics(220, 1);
  for (const compact of [false, true]) {
    let previous = null;
    for (let height = 420; height <= 1400; height += 20) {
      const b = answerQueueBudget(height, compact, 15, 2, m);
      if (previous) {
        assert.ok(b.listMin >= previous.listMin, `list height grows with the window at ${height}/${compact}`);
        assert.ok(b.scrollMin >= previous.scrollMin, `scroll line comes back as the window grows at ${height}/${compact}`);
        assert.ok(b.cardMin + b.listMin >= previous.cardMin + previous.listMin, `the column never shrinks with the window at ${height}/${compact}`);
      }
      previous = b;
    }
  }
});

test("the just-answered block folds before the list or the question line", () => {
  // 470 tall: 220 chrome + 50 footer + 44 Skip + 32 gaps + 52 stem leaves 72 px for the
  // list and the block; one recent row (44) does not fit after the list, so it folds.
  const tight = answerQueueBudget(470, false, 15, 3, metrics(220));
  assert.equal(tight.recentMax, 0, "the block gives way first");
  assert.ok(tight.listMin >= ROW, "the list keeps its rows");
  assert.equal(tight.scrollMin, STEM, "the question keeps its line");
  assert.ok(tight.fits, "the column still fits the window");
  // A 560 px window leaves 64 px after the list: the block takes that leftover.
  assert.equal(answerQueueBudget(560, false, 15, 3, metrics(220)).recentMax, 64,
    "the block takes the leftover before it folds");
  // A tall window shows the whole capped block.
  assert.equal(answerQueueBudget(1200, false, 15, 3, metrics(220)).recentMax, 120);
});

test("a short queue adds no blank list space", () => {
  const m = metrics(220);
  const b = answerQueueBudget(900, false, 2, 0, m);
  assert.equal(b.listMin, 0);
  assert.equal(b.listFolded, false, "a short queue is not folded, it simply has no rows");
  assert.equal(b.cardMin, FOOTER + SKIP + QUEUE_LAYOUT.gapPx + STEM);
});

test("390x600 with the list expanded keeps Skip inside the column", () => {
  // Read on the page at 390x600 with the list expanded: 208 chrome, 149 tail, 66 footer,
  // 44 Skip, a 600 px column; the card body and Skip sit one column gap apart.
  const m = { chromePx: 208, tailPx: 149, footerPx: 66, skipPx: 44, rowPx: 44, columnPx: 600 };
  const b = answerQueueBudget(600 - 16, true, 23, 0, m);
  assert.equal(b.listFolded, true, "the list folds before the footer or Skip leaves the window");
  assert.equal(b.scrollMin, STEM, "the stem line and its margin survive");
  assert.equal(b.cardMin, 66 + 44 + QUEUE_LAYOUT.gapPx + STEM, "the card keeps its footer, the gap and Skip");
  // A folded list draws no rows: the toggle in the chrome carries the count, which leaves
  // chrome, tail, the three drawn column gaps and the card inside the 584 px content box.
  assert.ok(208 + 149 + QUEUE_LAYOUT.gapPx * 3 + b.cardMin <= 600 - 16,
    "Skip stays inside the column once the folded list stops drawing a row");
});

test("the card opens at its top and only an unseen stem moves the scroll", async t => {
  const h = createToolHarness("web", { width: 1280, agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: "1) Pick one?\nA One\nB Two\nC Three (recommended)\n\nReply: A" });
  const byId = (tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
  const draw = (at = 10) => h.draw({ type: Card, props: {
    agentId: "a", at, tokens: h.tokens, surface: "queue",
    queue: { title: "Amber", send: async () => {}, blocked: null, queueing: false, isCurrent: () => true, focusOptionsOnOpen: true },
  } });

  const scroller = (height = 200, content = 600) => ({
    scrollTop: 0, clientHeight: height, scrollHeight: content,
    getBoundingClientRect: () => ({ top: 0, bottom: height, left: 0, right: 320 }),
  });
  const view = (stemTop, { height = 200, rowTop = 260, content = 600, stemHeight = 44 } = {}) => {
    const scroll = scroller(height, content);
    const row = { focus: () => {}, closest: sel => (sel === '[data-testid="answer-queue-card-scroll"]' ? scroll : null),
      getBoundingClientRect: () => ({ top: rowTop, bottom: rowTop + 50, left: 0, right: 100 }) };
    const stem = { focus: () => {}, closest: sel => (sel === '[data-testid="answer-queue-card-scroll"]' ? scroll : null),
      getBoundingClientRect: () => ({ top: stemTop, bottom: stemTop + stemHeight, left: 0, right: 300 }) };
    return { scroll, card: { ownerDocument: { visibilityState: "visible", activeElement: null },
      querySelector: sel => (sel === '[data-testid="answer-queue-card-scroll"]' ? scroll
        : sel === '[data-testid="option-question-stem"]' ? stem
          : /option-row-C/.test(sel) ? row : null) } };
  };

  const atTop = view(40);
  let tree = draw();
  byId(tree, "option-card").props.ref(atTop.card);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(atTop.scroll.scrollTop, 0, "a stem the scroll already shows keeps the card at its top");

  s.publishAssistantReply("a", { at: 20, text: "1) Pick one?\nA One\nB Two\nC Three (recommended)\n\nReply: A" });
  const hidden = view(208);
  tree = draw(20);
  byId(tree, "option-card").props.ref(hidden.card);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(hidden.scroll.scrollTop, 60,
    "a stem below the area rises only until its bottom edge and the margin are in");

  s.publishAssistantReply("a", { at: 30, text: "1) Pick one?\nA One\nB Two\nC Three (recommended)\n\nReply: A" });
  const split = view(207, { height: 255, rowTop: 259 });
  tree = draw(30);
  byId(tree, "option-card").props.ref(split.card);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(split.scroll.scrollTop, 0, "a stem the top shows whole keeps the card there, even with the first option below the fold");

  s.publishAssistantReply("a", { at: 40, text: "1) Pick one?\nA One\nB Two\nC Three (recommended)\n\nReply: A" });
  const cut = view(238, { height: 255, rowTop: 290 });
  tree = draw(40);
  byId(tree, "option-card").props.ref(cut.card);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(cut.scroll.scrollTop, 35, "a stem cut by the bottom edge moves just far enough to be shown whole");

  // A stem as tall as the reading area is shown whole. The 8 px margin would cut its
  // bottom line, so the reveal aligns the stem with the area instead of adding the margin.
  s.publishAssistantReply("a", { at: 45, text: "1) Pick one?\nA One\nB Two\nC Three (recommended)\n\nReply: A" });
  const exact = view(238, { height: 44, rowTop: 290 });
  tree = draw(45);
  byId(tree, "option-card").props.ref(exact.card);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(exact.scroll.scrollTop, 238, "a stem as tall as the area aligns to its top, not 8 px past");

  s.publishAssistantReply("a", { at: 50, text: "1) Pick one?\nA One\nB Two\nC Three (recommended)\n\nReply: A" });
  const below = view(400, { height: 255, rowTop: 452, content: 900 });
  tree = draw(50);
  byId(tree, "option-card").props.ref(below.card);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(below.scroll.scrollTop, 197, "the least movement that shows the stem whole");

  // The 1440x900 Checkout cache numbers: a 360 px reading area, the stem at content offset
  // 362, the two decided lines at 174 and 190. Opening the card must keep both lines and
  // the whole stem in one frame, so the scroll is the smallest offset that shows the stem's
  // bottom edge plus the 8 px margin, not the one that puts the stem at the top.
  s.publishAssistantReply("a", { at: 60, text: "1) Pick one?\nA One\nB Two\nC Three (recommended)\n\nReply: A" });
  const checkout = view(362, { height: 360, rowTop: 414, content: 586 });
  tree = draw(60);
  byId(tree, "option-card").props.ref(checkout.card);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(checkout.scroll.scrollTop, 54, "the card scrolls to its minimal reveal, not to the stem's top");
  assert.equal(362 + 44 - checkout.scroll.scrollTop, 360 - 8, "the stem's bottom edge keeps the 8 px margin");
  assert.ok(174 - checkout.scroll.scrollTop >= 0 && 190 - checkout.scroll.scrollTop >= 0,
    "both decided lines stay in the same frame as the stem");

  // A stem taller than the reading area cannot be shown whole, so it aligns with the top.
  s.publishAssistantReply("a", { at: 70, text: "1) Pick one?\nA One\nB Two\nC Three (recommended)\n\nReply: A" });
  const tall = view(120, { height: 44, rowTop: 200, content: 400, stemHeight: 90 });
  tree = draw(70);
  byId(tree, "option-card").props.ref(tall.card);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(tall.scroll.scrollTop, 120, "a stem taller than the area aligns with its top");
});
