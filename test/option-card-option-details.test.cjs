const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Every option below has a title line and an explanation, except D. The card must keep
// the explanation on screen until the person presses the switch.
const reply = `1) Which rollout?
A Blue-green — swap the fleet in two batches
  Safe to roll back in one step, but it needs a maintenance window.
B Canary — send 5% of traffic first
  No maintenance window, but it takes two hours longer to finish.
C Both — canary, then blue-green
  The slowest of the three and it needs both teams on call.
D Single — restart everything at once

Recommended: B

2) Which window?
A Tonight — 21:00 to 23:00
  The quietest hours, but the on-call engineer is alone.
B Tomorrow — 10:00 to 12:00
  Everyone is online, but traffic is at its peak.

Reply with a letter for each.`;

// A second reply for the same timestamp: the store replaces the session and the card
// must start expanded again, not keep the previous fold.
const replacement = `1) Which rollout?
A Blue-green — swap the fleet in two batches
  The first explanation changed.
B Canary — send 5% of traffic first
  The second explanation changed.

Reply with a letter.`;

const multiReply = `1) What do we ship? Select all that apply.
A Client — new settings panel
  Behind a flag, off by default.
B Server — new endpoint
  Needs a migration first.

Reply with the letters.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const inside = (h, tree, id) => h.nodes(tree?.props?.children, node => node.props.testID === id)[0];

function fixture(t, { platform = "web", locale = "en", width = 390, surface = "popover", compact = true, at = 10, source = reply } = {}) {
  const h = createToolHarness(platform, { width, locale, agents: { a: { status: "idle" } } });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at, text: source });
  const queue = surface === "queue"
    ? { title: "Blue conversation", send: async () => {}, blocked: null, queueing: false, isCurrent: () => true }
    : undefined;
  const draw = (nextAt = at) => h.draw({ type: Card, props: { agentId: "a", at: nextAt, tokens: h.tokens, surface, compact, ...(queue ? { queue } : {}) } });
  const press = (id, nextAt = at) => {
    const node = byId(h, draw(nextAt), id);
    assert.ok(node, `control ${id} is missing`);
    assert.equal(Boolean(node.props.disabled), false, `${id} is disabled`);
    node.props.onPress();
  };
  t.after(() => { h.unmount(); h.dispose(); });
  return { h, s, draw, press };
}

test("the titles-only switch is off by default and every explanation is on screen", t => {
  const { h, draw } = fixture(t);
  const tree = draw();
  const toggle = byId(h, tree, "option-titles-toggle");
  assert.ok(toggle, "the card top carries the switch");
  assert.equal(h.text(toggle), "Titles only");
  assert.deepEqual(toggle.props.accessibilityState, { checked: false });
  assert.equal(toggle.props.accessibilityRole, "checkbox");
  assert.match(h.text(byId(h, tree, "option-row-A")), /swap the fleet in two batches\nSafe to roll back in one step, but it needs a maintenance window\./);
  assert.equal(h.nodes(tree, node => typeof node.props.testID === "string" && node.props.testID.startsWith("option-details-")).length, 0,
    "nothing is folded, so no row offers a reveal");
});

test("turning the switch on folds every explanation and one reveal opens one option only", t => {
  const { h, draw, press } = fixture(t);
  press("option-titles-toggle");
  let tree = draw();
  const rowA = byId(h, tree, "option-row-A");
  assert.equal(h.text(rowA).includes("maintenance window"), false);
  assert.match(h.text(rowA), /Blue-green — swap the fleet in two batches/, "the title line stays");
  assert.match(h.text(byId(h, tree, "option-row-B")), /Canary — send 5% of traffic first/);
  assert.match(h.text(byId(h, tree, "option-row-B")), /Recommended/, "the Recommended badge stays");
  assert.equal(byId(h, tree, "option-details-D"), undefined, "an option with no explanation has nothing to reveal");
  for (const letter of ["A", "B", "C"]) {
    const reveal = byId(h, tree, `option-details-${letter}`);
    assert.ok(reveal, `reveal for ${letter}`);
    assert.equal(h.text(reveal), "Show details");
    assert.deepEqual(reveal.props.accessibilityState, { expanded: false });
    assert.equal(reveal.props.accessibilityLabel, `Show details for option ${letter}`);
    assert.equal(reveal.props.style[0].minHeight, 44, `${letter} keeps a 44 px target`);
  }
  press("option-details-B");
  tree = draw();
  assert.match(h.text(byId(h, tree, "option-row-B")), /takes two hours longer to finish/);
  assert.equal(h.text(byId(h, tree, "option-row-A")).includes("maintenance window"), false, "A stays folded");
  assert.equal(h.text(byId(h, tree, "option-row-C")).includes("both teams on call"), false, "C stays folded");
  assert.equal(h.text(byId(h, tree, "option-details-B")), "Hide details");
  assert.deepEqual(byId(h, tree, "option-details-B").props.accessibilityState, { expanded: true });
  assert.equal(byId(h, tree, "option-details-B").props.accessibilityLabel, "Hide details for option B");
  press("option-details-B");
  tree = draw();
  assert.equal(h.text(byId(h, tree, "option-row-B")).includes("takes two hours longer to finish"), false);
});

test("a reveal sits outside the option row: it neither picks the option nor sends", t => {
  const { h, s, draw, press } = fixture(t);
  press("option-titles-toggle");
  let tree = draw();
  const row = byId(h, tree, "option-row-B");
  assert.equal(inside(h, row, "option-details-B"), undefined, "the reveal is not nested in the row Pressable");
  assert.equal(inside(h, byId(h, tree, "option-card"), "option-details-B") !== undefined, true, "but it is on the card");
  press("option-details-B");
  tree = draw();
  assert.deepEqual(s.getOptionSessionAt("a", 10).choices, {});
  assert.deepEqual(s.getOptionSessionAt("a", 10).customConfirmed, {});
  assert.match(h.text(byId(h, tree, "option-send")), /Choose an answer for Q1/);
  press("option-row-A");
  assert.deepEqual(s.getOptionSessionAt("a", 10).choices, { 0: "A" }, "the row itself still answers while folded");
});

test("the readable name keeps the whole option and does not change with the fold", t => {
  const { h, draw, press } = fixture(t);
  const before = byId(h, draw(), "option-row-B").props.accessibilityLabel;
  press("option-titles-toggle");
  const after = byId(h, draw(), "option-row-B").props.accessibilityLabel;
  assert.equal(after, before, "the accessible name is the same folded and open");
  assert.equal(after, "B: Canary — send 5% of traffic first\nNo maintenance window, but it takes two hours longer to finish.");
});

test("letter shortcuts still answer while folded, and the switch changes no answer by itself", t => {
  const { h, s, draw, press } = fixture(t);
  press("option-titles-toggle");
  assert.deepEqual(s.getOptionSessionAt("a", 10).choices, {}, "turning the switch on answers nothing");
  const tree = draw();
  const target = { getAttribute: () => "", closest: () => null, isContentEditable: false };
  byId(h, tree, "option-card").props.onKeyDown({ key: "c", target, nativeEvent: {}, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(s.getOptionSessionAt("a", 10).choices, { 0: "C" }, "the A–H shortcut still reaches the folded option");
});

test("the switch belongs to one card and a reveal to one visit of one question", t => {
  const { h, s, draw, press } = fixture(t);
  press("option-titles-toggle");
  press("option-details-C");
  assert.match(h.text(byId(h, draw(), "option-row-C")), /both teams on call/);
  press("option-question-1");
  let tree = draw();
  assert.equal(s.getOptionSessionAt("a", 10).activeQuestion, 1);
  assert.deepEqual(byId(h, tree, "option-titles-toggle").props.accessibilityState, { checked: true },
    "the card-level switch keeps its state across questions");
  assert.equal(h.text(byId(h, tree, "option-row-A")).includes("quietest hours"), false, "the next question is folded too");
  assert.equal(byId(h, tree, "option-details-A").props.accessibilityState.expanded, false);
  press("option-question-0");
  tree = draw();
  assert.equal(h.text(byId(h, tree, "option-row-C")).includes("both teams on call"), false,
    "coming back does not restore an expansion nobody asked for again");
  // Another timestamp is another card: expanded, switch off.
  s.publishAssistantReply("a", { at: 11, text: reply });
  tree = draw(11);
  assert.deepEqual(byId(h, tree, "option-titles-toggle").props.accessibilityState, { checked: false });
  assert.match(h.text(byId(h, tree, "option-row-A")), /maintenance window/);
  // A replacement reply under the same timestamp is a new card too.
  press("option-titles-toggle", 11);
  press("option-details-A", 11);
  tree = draw(11);
  assert.deepEqual(byId(h, tree, "option-titles-toggle").props.accessibilityState, { checked: true }, "precondition: folded on the second card");
  assert.match(h.text(byId(h, tree, "option-row-A")), /maintenance window/);
  s.publishAssistantReply("a", { at: 11, text: replacement }, true);
  tree = draw(11);
  assert.deepEqual(byId(h, tree, "option-titles-toggle").props.accessibilityState, { checked: false },
    "the parsed question set changed, so the fold resets");
  assert.match(h.text(byId(h, tree, "option-row-A")), /The first explanation changed/);
});

test("multiple choice keeps every checkbox and the letter while folded", t => {
  const { h, draw, press } = fixture(t, { source: multiReply, compact: false, surface: "timeline" });
  press("option-titles-toggle");
  const tree = draw();
  assert.equal(byId(h, tree, "option-multi-toggle").props.accessibilityState.checked, true);
  for (const letter of ["A", "B"]) {
    assert.ok(byId(h, tree, `option-check-${letter}`), `checkbox ${letter} stays`);
    assert.match(h.text(byId(h, tree, `option-row-${letter}`)), new RegExp(`\\b${letter}\\b`));
    assert.ok(byId(h, tree, `option-details-${letter}`));
    assert.equal(h.text(byId(h, tree, `option-row-${letter}`)).includes("flag"), false);
  }
});

test("all three containers show the switch and keep Send out of the folding body", t => {
  for (const [name, options, scrollId] of [
    ["390 px compact sheet", { width: 390, compact: true, surface: "popover" }, "option-question-scroll"],
    ["dock", { width: 1280, compact: false, surface: "dock" }, null],
    ["answer queue", { width: 390, compact: true, surface: "queue" }, "answer-queue-card-scroll"],
  ]) {
    const { h, draw, press } = fixture(t, options);
    let tree = draw();
    const toggle = byId(h, tree, "option-titles-toggle");
    assert.ok(toggle, `${name}: the switch is on the card`);
    const tab = byId(h, tree, "option-question-0");
    assert.equal(toggle.props.style[0].minHeight, tab.props.style[0].minHeight, `${name}: the switch matches the question tab target`);
    assert.equal(toggle.props.style[0].minHeight >= 36, true, `${name}: the target is not tiny`);
    const scroll = byId(h, tree, scrollId ?? "option-question-scroll");
    assert.ok(scroll, `${name}: the card scrolls its own body`);
    if (scrollId) assert.ok(inside(h, scroll, "option-titles-toggle"), `${name}: the switch stays inside the scrolling body`);
    else assert.equal(inside(h, scroll, "option-titles-toggle"), undefined, "the dock keeps the switch above the body it scrolls");
    assert.equal(inside(h, scroll, "option-send"), undefined, `${name}: Send stays pinned outside the body`);
    press("option-titles-toggle");
    tree = draw();
    assert.equal(h.text(byId(h, tree, "option-row-B")).includes("takes two hours longer"), false, `${name}: folded`);
    assert.ok(byId(h, tree, "option-details-B"), `${name}: reveal exists`);
    h.unmount();
    h.dispose();
  }
});

test("the localised switch and reveal labels are used, not the English fallback", t => {
  for (const [locale, copy] of [["zh-CN", ["只看标题", "显示说明", "显示选项 A 的说明"]], ["ja", ["タイトルのみ", "説明を表示", "選択肢 A の説明を表示"]]]) {
    const { h, draw, press } = fixture(t, { locale });
    let tree = draw();
    const toggle = byId(h, tree, "option-titles-toggle");
    assert.equal(h.text(toggle).includes(copy[0]), true, `${locale}: switch label`);
    assert.equal(toggle.props.accessibilityLabel, copy[0]);
    press("option-titles-toggle");
    tree = draw();
    const reveal = byId(h, tree, "option-details-A");
    assert.equal(h.text(reveal), copy[1], `${locale}: reveal label`);
    assert.equal(reveal.props.accessibilityLabel, copy[2], `${locale}: reveal accessible name`);
    h.unmount();
    h.dispose();
  }
});

// The card scrolls its own body in the popover, compact sheet and dock. Folding text above
// the pressed control must not throw the reader back to the top of that body.
function geometry(t) {
  const h = createToolHarness("web", { width: 900, height: 800, agents: { a: { status: "idle" } } });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  let titlesOnly = false;
  let revealed = false;
  const content = offset => ({ top: 100 + offset - scroller.scrollTop });
  const scroller = {
    scrollTop: 300, scrollHeight: 1600, clientHeight: 400,
    getAttribute: () => "option-question-scroll",
    getBoundingClientRect: () => ({ top: 100 }),
  };
  const nodes = {
    // The pressed control sits 640 px into the body open, 520 px folded: 120 px above it
    // disappear when the switch folds the explanations.
    "option-titles-toggle": { getBoundingClientRect: () => content(titlesOnly ? 520 : 640), closest: () => scroller },
    // The reveal sits 400 px in folded, 520 px once its own explanation is open.
    "option-details-B": { getBoundingClientRect: () => content(revealed ? 520 : 400), closest: () => scroller },
  };
  const card = { querySelector: selector => { const id = /data-testid="([^"]+)"/.exec(selector)?.[1]; return id ? nodes[id] ?? (id === "option-question-scroll" ? scroller : null) : null; } };
  const draw = () => {
    const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "dock" } });
    byId(h, tree, "option-card").props.ref(card);
    return tree;
  };
  const toggle = () => { byId(h, draw(), "option-titles-toggle").props.onPress(); titlesOnly = true; return draw(); };
  const reveal = () => { byId(h, draw(), "option-details-B").props.onPress(); revealed = true; return draw(); };
  t.after(() => { h.unmount(); h.dispose(); });
  return { h, s, draw, toggle, reveal, scroller, keptScrollTop: h.load("client/components/option-card.tsx").keptScrollTop };
}

test("folding at the top of the body keeps the pressed control where it was", t => {
  const g = geometry(t);
  g.draw();
  assert.equal(g.scroller.scrollTop, 300, "precondition");
  const tree = g.toggle();
  assert.equal(g.scroller.scrollTop, 180, `the pressed switch keeps its offset, scrollTop=${g.scroller.scrollTop}`);
  const reveal = byId(g.h, tree, "option-details-B");
  assert.deepEqual(reveal.props.accessibilityState, { expanded: false });
  g.reveal();
  assert.equal(g.scroller.scrollTop, 300, `opening a reveal moves the body instead of the control, scrollTop=${g.scroller.scrollTop}`);
});

test("the scroll anchor never leaves the scrollable range", t => {
  const { keptScrollTop } = geometry(t);
  assert.equal(keptScrollTop(300, 640, 520, 1200), 180);
  assert.equal(keptScrollTop(50, 640, 520, 1200), 0, "clamped at the top");
  assert.equal(keptScrollTop(1100, 520, 640, 1200), 1200, "clamped at the bottom");
  assert.equal(keptScrollTop(300, 640, 520, Number.NaN), 180, "an unknown bound is not the top");
  assert.equal(keptScrollTop(Number.NaN, 640, 520, 1200), Number.NaN, "a missing offset leaves the scroll alone");
});
