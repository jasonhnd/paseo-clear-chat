const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// A pinned card keeps the footer fixed and scrolls the question between the header and
// that footer. The next-question line and the send-error notice sit at the end of the
// question content, so on a long question they come into being below the visible area.
// These tests pin the component to the existing scroll helper: the row is revealed once
// when it appears, a later redraw does not pull the view back, and the timeline card,
// which has no inner scroll area, never asks for it. Real visibility is measured on the
// page; the rectangles below are synthetic inputs for the helper.

const reply = `1) Which storage?
A Server
B File

2) Ship now?
A Yes
B No

Reply with a letter for each.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];

function fixture(t, { width = 1280, height = 900, compact = false } = {}) {
  const h = createToolHarness("web", { width, height, agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  const draw = surface => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface, compact } });
  return { h, s, draw };
}

// One scroll container, one row inside it. Geometry: the row sits 300 px below the
// visible bottom, so revealing it must move the container and clamp at its own end.
function rowFixture({ clientHeight = 112, scrollHeight = 490, viewTop = 479, viewBottom = 591, rowTop = 903, rowBottom = 933 } = {}) {
  const writes = [];
  let offset = 0;
  const scroller = {
    clientHeight,
    scrollHeight,
    getBoundingClientRect: () => ({ top: viewTop, bottom: viewBottom, left: 0, right: 368 }),
    get scrollTop() { return offset; },
    set scrollTop(value) { writes.push(value); offset = value; },
  };
  const row = {
    closest: selector => selector === '[data-testid="option-question-scroll"]' ? scroller : null,
    getBoundingClientRect: () => ({ top: rowTop, bottom: rowBottom, left: 0, right: 368 }),
  };
  return { scroller, row, writes };
}

// The card root the component queries. Only the revealed row exists; every other lookup
// answers null so focus timers and layout probes stay out of the count.
function cardRoot(rows) {
  const queries = [];
  return {
    queries,
    node: { querySelector: selector => { queries.push(selector); const id = /"([^"]+)"/.exec(selector)?.[1]; return rows[id] ?? null; } },
  };
}

const surfaces = [
  { name: "a popover card", surface: "popover", width: 1280, height: 900, compact: false,
    next: { clientHeight: 112, scrollHeight: 424, viewTop: 455, viewBottom: 567, rowTop: 843, rowBottom: 879, expected: 312 },
    error: { clientHeight: 112, scrollHeight: 490, viewTop: 479, viewBottom: 591, rowTop: 903, rowBottom: 933, expected: 370 } },
  { name: "a 390 px sheet", surface: "popover", width: 390, height: 844, compact: true,
    next: { clientHeight: 444, scrollHeight: 653, viewTop: 267, viewBottom: 711, rowTop: 864, rowBottom: 908, expected: 209 },
    error: { clientHeight: 468, scrollHeight: 711, viewTop: 262, viewBottom: 730, rowTop: 887, rowBottom: 917, expected: 215 } },
  { name: "a docked card", surface: "dock", width: 1280, height: 900, compact: false,
    next: { clientHeight: 112, scrollHeight: 500, viewTop: 488, viewBottom: 600, rowTop: 850, rowBottom: 886, expected: 314 },
    error: { clientHeight: 112, scrollHeight: 520, viewTop: 500, viewBottom: 612, rowTop: 900, rowBottom: 930, expected: 346 } },
];

for (const item of surfaces) {
  test(`${item.name} reveals the next-question line once, when the current question is answered`, t => {
    const { h, s, draw } = fixture(t, item);
    let tree = draw(item.surface);
    const geometry = rowFixture(item.next);
    const card = cardRoot({ "option-next-question": geometry.row });
    byId(h, tree, "option-card").props.ref(card.node);

    s.choose("a", 0, "A", 10, false);
    tree = draw(item.surface);
    assert.equal(geometry.writes.length, 1, "the next-question line is scrolled into view exactly once");
    assert.equal(geometry.scroller.scrollTop, item.next.expected,
      "the reveal moves the question view to the new line and stops at the content end");

    // A redraw with the line still shown, after someone scrolled back to the top, must not
    // drag the view down again.
    s.moveCursor("a", 0, 1, 10);
    geometry.scroller.scrollTop = 0;
    geometry.writes.length = 0;
    tree = draw(item.surface);
    assert.ok(byId(h, tree, "option-next-question"), "precondition: the line is still on screen");
    assert.deepEqual(geometry.writes, [], "a redraw does not scroll the line into view a second time");
  });

  test(`${item.name} reveals the send-error notice once per new failure`, async t => {
    const { h, s, draw } = fixture(t, item);
    let tree = draw(item.surface);
    const geometry = rowFixture(item.error);
    const card = cardRoot({ "option-send-error": geometry.row });
    byId(h, tree, "option-card").props.ref(card.node);

    s.choose("a", 0, "A", 10, false);
    s.choose("a", 1, "B", 10, false);
    s.setOptionSender(async () => { throw new Error("Failed to fetch"); });
    await s.sendAnswer("a", 10);
    tree = draw(item.surface);
    assert.equal(geometry.writes.length, 1, "the notice is scrolled into view exactly once");
    assert.equal(geometry.scroller.scrollTop, item.error.expected,
      "the reveal moves the question view to the notice and stops at the content end");

    // A redraw with the same failure showing does not scroll again.
    s.moveCursor("a", 1, 1, 10);
    geometry.writes.length = 0;
    tree = draw(item.surface);
    assert.ok(byId(h, tree, "option-send-error"), "precondition: the notice is still on screen");
    assert.deepEqual(geometry.writes, [], "a redraw does not reveal the same failure twice");

    // A second failed attempt carries a new failure token and is revealed again.
    await s.sendAnswer("a", 10);
    draw(item.surface);
    assert.equal(geometry.writes.length, 1, "a new failure is revealed once");
  });
}

test("a timeline card never scrolls a question area for either line", async t => {
  const { h, s, draw } = fixture(t);
  const geometry = rowFixture();
  const card = cardRoot({ "option-next-question": geometry.row, "option-send-error": geometry.row });
  let tree = draw("timeline");
  byId(h, tree, "option-card").props.ref(card.node);
  s.choose("a", 0, "A", 10, false);
  tree = draw("timeline");
  assert.ok(byId(h, tree, "option-next-question"), "precondition: the timeline card still shows the line");
  s.choose("a", 1, "B", 10, false);
  s.setOptionSender(async () => { throw new Error("Failed to fetch"); });
  await s.sendAnswer("a", 10);
  tree = draw("timeline");
  assert.ok(byId(h, tree, "option-send-error"), "precondition: the timeline card still shows the notice");
  assert.deepEqual(geometry.writes, [], "the timeline card has no inner question scroll to move");
  assert.deepEqual(card.queries.filter(selector => /option-next-question|option-send-error/.test(selector)), [],
    "the timeline card never looks for a row to reveal");
});
