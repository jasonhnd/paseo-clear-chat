const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const FROZEN = new Date(2026, 2, 15, 12).getTime();
const settle = () => new Promise(resolve => setImmediate(resolve));
const flush = async () => { await settle(); await settle(); await settle(); };

function dayKey(offset) {
  const date = new Date(2026, 2, 15 + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function at(offset, hour = 9, minute = 0) {
  return new Date(2026, 2, 15 + offset, hour, minute).getTime();
}

function agent(id, title, lastUserMessageAt = at(0, 10)) {
  return {
    id, title, updatedAt: new Date(lastUserMessageAt).toISOString(),
    lastUserMessageAt: new Date(lastUserMessageAt).toISOString(), labels: {},
  };
}

function timelineMessage(text, time, seq) {
  return { timestamp: new Date(time).toISOString(), seqStart: seq, item: { type: "user_message", text } };
}

function daysResult(entries, extras = {}) {
  const days = Object.entries(entries)
    .map(([day, count]) => ({ day, count }))
    .sort((left, right) => (left.day < right.day ? -1 : 1));
  return {
    days,
    firstDay: days[0]?.day ?? null,
    lastDay: days[days.length - 1]?.day ?? null,
    fastConversations: 1,
    slowConversationIds: [],
    skippedDatabases: [],
    directoryPartial: false,
    fromCache: 0,
    readMs: 3,
    ...extras,
  };
}

function dayResult(rows, extras = {}) {
  // The current host names the count-only records even when there are none; a test that wants
  // an earlier host deletes the field.
  return { rows, counted: [], directoryPartial: false, fromCache: 0, ...extras };
}

function fakePaseo(directory, histories) {
  const reads = [];
  const paseo = {
    reads,
    directoryFails: false,
    agents: {
      async list() {
        if (paseo.directoryFails) throw new Error("the conversation directory is unavailable");
        return { entries: directory.map(entry => ({ agent: entry })), pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref(id) {
        return { timeline: {
          async refetch(options) {
            reads.push({ id, ...options });
            const history = histories.get(id) ?? [];
            if (typeof history === "function") return history(options);
            return { entries: history, hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null };
          },
        } };
      },
    },
  };
  return paseo;
}

const screenProps = {
  host: { id: "host", label: "Host" },
  layout: { compact: false, platform: "web" },
  theme: { colors: {} },
  params: {},
};

const DARK_THEME = {
  surface0: "#101418", foreground: "#e6edf3", foregroundMuted: "#8b949e",
  accent: "#3b82f6", accentForeground: "#ffffff", statusDanger: "#f85149",
};

const BASE_PREFERENCES = {
  answerStyle: "none", savedReplies: [], autoFillAnswer: true, showJumpChips: false,
  keepItemLineBreaks: false, dismissedOptionReplies: [], delegatedTools: "", delegatedCodeBlocks: "",
  hiddenTools: "", foldMessagePrefixes: "", enhancedUserBubble: true, assistantMarkdown: true,
  markdownVariant: "document", textScale: 1, foldFinishedSteps: true, foldLongOutputAfter: 15,
  collapsedStepAction: "inline", accent: "blue", customAccentEnabled: false, frostedGlass: false,
};

function fixture(t, options = {}) {
  const {
    historyRpc, locale = "en", compact = false, directory = [], histories = new Map(),
    realTheme = false, themeColors = {}, preferences, immediateTimers = false, directoryError = false,
    clock: clockNow = () => FROZEN,
  } = options;
  const paseo = fakePaseo(directory, histories);
  paseo.directoryFails = directoryError;
  const harnessOptions = { paseo, ui: { SidebarRow: "Host.SidebarRow" }, historyRpc, locale };
  if (realTheme) harnessOptions.themeTokens = true;
  if (preferences) harnessOptions.preferences = preferences;
  const h = createToolHarness("web", harnessOptions);
  const clockModule = h.load("client/my-messages-clock.ts");
  clockModule.setMyMessagesClock(clockNow);
  // The screen arms one timer at the next local midnight; reads arm none. A fixture that
  // wants an immediate retry only fires timers under a second, so that midnight timer is
  // recorded in the table instead of running inside the draw.
  const pending = new Map();
  let nextTimerId = 0;
  const timers = {
    pending,
    set(callback, ms) {
      if (immediateTimers && ms < 1_000) { callback(); return 0; }
      const id = ++nextTimerId;
      pending.set(id, { callback, ms });
      return id;
    },
    clear(id) { pending.delete(id); },
  };
  clockModule.setMyMessagesTimers(timers);
  t.after(() => { h.unmount(); h.dispose(); clockModule.setMyMessagesClock(null); clockModule.setMyMessagesTimers(null); });
  const screens = new Map();
  const stop = h.load("client/my-messages-screen-registration.tsx").registerMyMessagesScreen({
    addScreen(screen) { screens.set(screen.id, screen); return () => {}; },
    addSidebarHeaderItem: () => () => {},
  });
  t.after(stop);
  const screen = [...screens.values()][0];
  const draw = () => h.draw({
    type: screen.Component,
    props: { ...screenProps, theme: { colors: themeColors }, layout: { ...screenProps.layout, compact } },
  });
  const all = (tree, id) => h.nodes(tree, node => node.props.testID === id);
  const one = (tree, id) => all(tree, id)[0];
  const cell = (tree, prefix) => all(tree, "my-messages-calendar-cell")
    .find(node => String(node.props.accessibilityLabel).startsWith(prefix));
  const monthCell = (tree, prefix) => all(tree, "my-messages-calendar-year-month")
    .find(node => String(node.props.accessibilityLabel).startsWith(prefix));
  return { h, draw, all, one, cell, monthCell, paseo, timers };
}

/** Fire the one armed timer, the way a real timer would once its delay is up. */
function fireNextTimer(timers) {
  const entries = [...timers.pending.entries()];
  assert.ok(entries.length > 0, "a timer is armed");
  const [id, entry] = entries[0];
  timers.pending.delete(id);
  entry.callback();
  return entry.ms;
}

function dotsAt(h, cell, tree, prefix) {
  const target = cell(tree, prefix);
  return target ? h.nodes(target, node => node.props?.testID === "my-messages-calendar-today-dot").length : 0;
}

/** A grid card is placed in the row's own pixels, and spans the row before it is measured. */
function assertRowTooltipInside(style, column, columns, gridWidth) {
  assert.equal(typeof style.width, "number", `row tooltip width ${style.width}`);
  assert.equal(typeof style.left, "number", `row tooltip left ${style.left}`);
  const cell = gridWidth / columns;
  const ideal = column * cell + cell / 2 - style.width / 2;
  const expected = Math.max(0, Math.min(ideal, Math.max(0, gridWidth - style.width)));
  assert.ok(Math.abs(style.left - expected) < 0.51, `column ${column} at ${style.left}, expected ${expected}`);
  assert.ok(style.left >= -0.51 && style.left + style.width <= gridWidth + 0.51,
    `row tooltip (${style.left} + ${style.width}) stays inside ${gridWidth}`);
}

function assertUnmeasuredRowTooltip(style) {
  const blob = [style.width, style.left, style.right].map(value => String(value ?? "")).join(" ");
  assert.equal(/min\(|max\(|calc\(/.test(blob), false, blob);
  assert.equal(style.left, 0);
  assert.equal(style.width, "100%");
}

function layoutBox(draw, h, testID, width) {
  const tree = draw();
  const node = h.nodes(tree, item => item.props?.testID === testID && typeof item.props.onLayout === "function")[0];
  assert.ok(node, `no onLayout for ${testID}`);
  node.props.onLayout({ nativeEvent: { layout: { width, height: 48 } } });
  return draw();
}

/** Element children in layout order, flattening React arrays. */
function elementChildren(node) {
  const out = [];
  const visit = value => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (value && typeof value === "object" && value.props) out.push(value);
  };
  visit(node.props.children);
  return out;
}

/** Every test id in document order inside one node, the node itself included. */
function testIDsWithin(h, node) {
  return h.nodes(node, item => typeof item.props?.testID === "string").map(item => item.props.testID);
}

/**
 * A fake wide left pane: its visible box spans 100..500 and the card moves with the scroll
 * offset the way a real element in the pane does. Every write to the offset is recorded so
 * a test can count the scrolls, and the card has no other way to move the page.
 */
function leftPaneCard({ scrollTop = 0, top = 480, height = 30, scrollHeight = 900 } = {}) {
  const initialTop = scrollTop;
  const baseTop = top;
  const writes = [];
  const focused = [];
  const selectors = [];
  const scroller = {
    clientHeight: 400,
    scrollHeight,
    _top: scrollTop,
    get scrollTop() { return this._top; },
    set scrollTop(value) { writes.push(value); this._top = value; },
    getBoundingClientRect: () => ({ top: 100, bottom: 500, left: 0, right: 320 }),
  };
  const card = {
    closest: selector => {
      selectors.push(selector);
      return selector === '[data-testid="my-messages-calendar-left-scroll"]' ? scroller : null;
    },
    getBoundingClientRect: () => {
      const shifted = baseTop - (scroller._top - initialTop);
      return { top: shifted, bottom: shifted + height, left: 7, right: 313, height };
    },
    focus: () => { focused.push(true); },
    scrollIntoView: () => { throw new Error("the page must not scroll into view"); },
  };
  return { scroller, card, writes, focused, selectors };
}

function pathTo(tree, target) {
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const path = pathTo(child, target);
      if (path) return path;
    }
  } else if (tree && typeof tree === "object") {
    if (tree === target) return [tree];
    const children = pathTo(tree.props?.children, target);
    if (children) return [tree, ...children];
  }
  return null;
}

function historyFor(days, rowsByDay) {
  const calls = [];
  return {
    calls,
    days: async input => { calls.push(["days", input]); return days; },
    day: async input => {
      calls.push(["day", input]);
      return rowsByDay[input.day] ?? dayResult([]);
    },
  };
}

/**
 * A keyboard event shaped like React's SyntheticEvent: preventDefault and stopPropagation
 * are prototype methods that write through `this`, so a handler that detaches one throws
 * the same TypeError a browser does.
 */
const KEY_EVENT = Symbol("key-event");
class KeyEvent {
  constructor(key) {
    this.key = key;
    this[KEY_EVENT] = true;
    this.defaultPrevented = false;
    this.propagationStopped = false;
  }

  preventDefault() {
    if (this[KEY_EVENT] !== true) throw new TypeError("Cannot read properties of undefined (reading 'defaultPrevented')");
    this.defaultPrevented = true;
  }

  stopPropagation() {
    if (this[KEY_EVENT] !== true) throw new TypeError("Cannot read properties of undefined (reading 'propagationStopped')");
    this.propagationStopped = true;
  }
}

function keyEvent(key) {
  return new KeyEvent(key);
}

/**
 * The web Pressable keeps its DOM node in a ref. Hand each cell a fake node so a test can
 * see which one a key press focused, the way a browser would move focus.
 */
function domFocus(all, testID = "my-messages-calendar-cell") {
  const nodes = new Map();
  let focused = null;
  let focusOptions;
  return {
    attach(tree) {
      const seen = new Set();
      for (const node of all(tree, testID)) {
        const label = String(node.props.accessibilityLabel);
        seen.add(label);
        let fake = nodes.get(label);
        if (!fake) {
          fake = { focus(options) { focused = label; focusOptions = options; }, ref: null };
          nodes.set(label, fake);
        }
        fake.ref = node.props.ref;
        node.props.ref?.(fake);
      }
      for (const [label, fake] of [...nodes]) {
        if (seen.has(label)) continue;
        nodes.delete(label);
        fake.ref?.(null);
      }
      return focused;
    },
    get focused() { return focused; },
    get focusOptions() { return focusOptions; },
    blur() { focused = null; },
  };
}


test("the calendar opens on today with counts, summary, rows and the client time zone", async t => {
  const today = dayKey(0);
  const marchTenth = dayKey(-5);
  const directory = [agent("alpha", "Alpha conversation"), agent("beta", "Beta conversation")];
  const history = historyFor(daysResult({
    [dayKey(-30)]: 4, [marchTenth]: 2, [dayKey(-4)]: 5, [today]: 2,
  }), {
    [today]: dayResult([
      { agentId: "alpha", at: at(0, 9), text: "today first" },
      { agentId: "beta", at: at(0, 8), text: "today second" },
    ]),
    [marchTenth]: dayResult([{ agentId: "alpha", at: at(-5, 10), text: "the tenth" }]),
  });
  const { draw, one, cell, h } = fixture(t, { historyRpc: history, directory });
  draw();
  await flush();
  const view = draw();

  assert.equal(h.text(one(view, "my-messages-screen-summary")), "Today · Mar 15 Sun");
  assert.equal(history.calls[0][0], "days");
  assert.equal(history.calls[1][0], "day");
  assert.equal(history.calls[1][1].day, today);
  assert.equal(history.calls[1][1].timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(cell(view, "Mar 15 Sun").props.accessibilityLabel, "Mar 15 Sun, 2 messages");
  assert.equal(cell(view, "Mar 14 Sat").props.accessibilityLabel, "Mar 14 Sat, no messages");
  assert.equal(h.nodes(view, node => node.props.testID === "my-messages-screen-row").length, 2);

  cell(view, "Mar 10 Tue").props.onPress();
  await flush();
  const selected = draw();
  assert.equal(history.calls.at(-1)[1].day, marchTenth);
  assert.equal(h.text(one(selected, "my-messages-screen-summary")), "Mar 10 Tue · 2 messages · 1 conversation");
  assert.match(h.text(one(selected, "my-messages-screen-row")), /the tenth/);

  one(selected, "my-messages-calendar-today").props.onPress();
  await flush();
  assert.equal(h.text(one(draw(), "my-messages-screen-summary")), "Today · Mar 15 Sun");
});

test("a hovered day shows a floating bubble pinned inside the grid edges", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 2, [dayKey(-6)]: 2, [dayKey(-5)]: 2, [dayKey(-3)]: 2 }),
    { [dayKey(0)]: dayResult([]) });
  const { draw, cell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  assert.equal(h.nodes(draw(), node => node.props.testID === "my-messages-calendar-tooltip").length, 0);

  cell(draw(), "Mar 9 Mon").props.onHoverIn();
  layoutBox(draw, h, "my-messages-calendar-row", 320);
  let hovered = draw();
  let tooltip = h.nodes(hovered, node => node.props.testID === "my-messages-calendar-tooltip")[0];
  assert.equal(h.text(tooltip), "Mar 9 Mon · 2 messages");
  assert.equal(tooltip.props.style.position, "absolute");
  assert.equal(tooltip.props.style.top, 1);
  assert.equal(tooltip.props.style.bottom, undefined);
  assert.equal(tooltip.props.style.marginTop, undefined);
  assert.equal(tooltip.props.style.marginBottom, undefined);
  assertRowTooltipInside(tooltip.props.style, 0, 7, 320);
  const layer = pathTo(hovered, tooltip).find(node => node.props?.testID === "my-messages-calendar-tooltip-layer");
  assert.ok(layer, "the card opens in the layer below the grid");
  assert.equal(layer.props.style.top, "100%");
  assert.equal(layer.props.style.bottom, undefined);
  assert.equal(layer.props.style.height, 0);
  assert.equal(pathTo(hovered, tooltip).some(node => node.props?.testID === "my-messages-calendar-cell-wrap"), false,
    "no cell wrapper holds the card");

  cell(draw(), "Mar 12 Thu").props.onHoverIn();
  tooltip = h.nodes(draw(), node => node.props.testID === "my-messages-calendar-tooltip")[0];
  assertRowTooltipInside(tooltip.props.style, 3, 7, 320);

  cell(draw(), "Mar 15 Sun").props.onHoverIn();
  tooltip = h.nodes(draw(), node => node.props.testID === "my-messages-calendar-tooltip")[0];
  assertRowTooltipInside(tooltip.props.style, 6, 7, 320);
});

test("arrow keys move only the keyboard focus, show its bubble, and Enter selects once", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 1, [dayKey(-1)]: 1 }), {
    [dayKey(0)]: dayResult([]),
    [dayKey(-1)]: dayResult([{ agentId: "alpha", at: at(-1, 9), text: "focused row" }]),
  });
  const directory = [agent("alpha", "Alpha conversation")];
  const { draw, one, cell, all, h } = fixture(t, { historyRpc: history, directory });
  draw();
  await flush();
  let tree = draw();
  // A roving tab stop: Tab enters the grid on one cell, not on the container or 42 cells.
  assert.equal(cell(tree, "Mar 15 Sun").props.tabIndex, 0);
  assert.equal(cell(tree, "Mar 14 Sat").props.tabIndex, -1);
  const dom = domFocus(all);
  dom.attach(tree);
  cell(tree, "Mar 15 Sun").props.onFocus();
  const before = history.calls.filter(([kind]) => kind === "day").length;
  one(draw(), "my-messages-calendar-grid").props.onKeyDown(keyEvent("ArrowLeft"));
  await flush();
  tree = draw();
  dom.attach(tree);
  assert.equal(dom.focused.startsWith("Mar 14 Sat"), true, "the arrow key moves DOM focus to the new cell");
  assert.equal(cell(tree, "Mar 14 Sat").props.tabIndex, 0);
  assert.equal(cell(tree, "Mar 15 Sun").props.tabIndex, -1);
  assert.equal(history.calls.filter(([kind]) => kind === "day").length, before, "arrows must not read a day");
  assert.equal(h.text(one(tree, "my-messages-screen-summary")), "Today · Mar 15 Sun");
  const tooltip = h.nodes(tree, node => node.props.testID === "my-messages-calendar-tooltip")[0];
  assert.equal(h.text(tooltip), "Mar 14 Sat · 1 message");

  // A browser hands Enter to the Pressable that holds DOM focus; the grid never sees it.
  cell(tree, "Mar 14 Sat").props.onPress();
  await flush();
  assert.equal(h.text(one(draw(), "my-messages-screen-summary")), "Mar 14 Sat · 1 message · 1 conversation");
  const selectedCalls = history.calls.filter(([kind, input]) => kind === "day" && input.day === dayKey(-1)).length;
  assert.equal(selectedCalls, 1, "the focused cell's Enter press is one read");
});

test("arrow focus may cross a month without reading until Enter", async t => {
  const history = historyFor(daysResult({ "2026-01-01": 1, [dayKey(0)]: 1 }, { firstDay: "2026-01-01" }),
    { "2026-03-01": dayResult([]), "2026-02-28": dayResult([]) });
  const { draw, one, cell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  cell(draw(), "Mar 1 Sun").props.onPress();
  await flush();
  const before = history.calls.filter(([kind]) => kind === "day").length;
  one(draw(), "my-messages-calendar-grid").props.onFocus();
  one(draw(), "my-messages-calendar-grid").props.onKeyDown(keyEvent("ArrowLeft"));
  await flush();
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "February 2026");
  assert.equal(history.calls.filter(([kind]) => kind === "day").length, before, "focus across a month is not a read");
  cell(draw(), "Feb 28 Sat").props.onPress();
  await flush();
  assert.equal(history.calls.at(-1)[1].day, "2026-02-28");
});

test("calendar key handling cancels the browser default with a real event shape", async t => {
  const history = historyFor(daysResult({ [dayKey(-1)]: 1, [dayKey(0)]: 1 }), { [dayKey(0)]: dayResult([]) });
  const { draw, one } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  const tree = draw();
  const grid = one(tree, "my-messages-calendar-grid");
  grid.props.onFocus();

  const left = keyEvent("ArrowLeft");
  grid.props.onKeyDown(left);
  assert.equal(left.defaultPrevented, true, "the arrow key's default scroll is cancelled");

  const today = keyEvent("t");
  grid.props.onKeyDown(today);
  assert.equal(today.defaultPrevented, true);

  const enter = keyEvent("Enter");
  grid.props.onKeyDown(enter);
  assert.equal(enter.defaultPrevented, true);
});

test("the grid's Enter branch selects the day the arrow key just focused", async t => {
  const history = historyFor(daysResult({ [dayKey(-1)]: 1, [dayKey(0)]: 1 }), {
    [dayKey(-1)]: dayResult([{ agentId: "alpha", at: at(-1, 9), text: "focused row" }]),
  });
  const directory = [agent("alpha", "Alpha conversation")];
  const { draw, one, h } = fixture(t, { historyRpc: history, directory });
  draw();
  await flush();
  const tree = draw();
  const grid = one(tree, "my-messages-calendar-grid");
  grid.props.onFocus();
  grid.props.onKeyDown(keyEvent("ArrowLeft"));
  // No redraw between the two keys: a handler that reads the state value sees the old day,
  // while the ref the browser path uses already holds the day under the focus.
  grid.props.onKeyDown(keyEvent("Enter"));
  await flush();
  assert.equal(h.text(one(draw(), "my-messages-screen-summary")), "Mar 14 Sat · 1 message · 1 conversation");
});

test("the year view aggregates months, greys the record edges, switches years and shows a month bubble", async t => {
  const history = historyFor(daysResult({
    "2025-06-01": 2, "2026-01-02": 2, [dayKey(-40)]: 3, [dayKey(0)]: 1,
  }, { firstDay: "2025-06-01" }), { [dayKey(0)]: dayResult([]), "2026-01-01": dayResult([]) });
  const { draw, one, all, monthCell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  one(draw(), "my-messages-calendar-title").props.onPress();
  const year = draw();
  assert.equal(all(year, "my-messages-calendar-year-month").length, 12);
  assert.equal(monthCell(year, "January 2026").props.accessibilityState.disabled, false);
  assert.equal(monthCell(year, "December 2026").props.accessibilityState.disabled, true);
  assert.equal(h.text(monthCell(year, "January 2026")), "Jan\n2 messages");
  assert.equal(one(year, "my-messages-calendar-next").props.accessibilityState.disabled, true);

  monthCell(year, "January 2026").props.onHoverIn();
  layoutBox(draw, h, "my-messages-calendar-year", 320);
  const tipped = draw();
  const tip = h.nodes(tipped, node => node.props.testID === "my-messages-calendar-tooltip")[0];
  assert.equal(h.text(tip), "January 2026 · 2 messages");
  assert.equal(tip.props.style.position, "absolute");
  assertRowTooltipInside(tip.props.style, 0, 4, 320);

  monthCell(draw(), "April 2026").props.onHoverIn();
  assertRowTooltipInside(h.nodes(draw(), node => node.props.testID === "my-messages-calendar-tooltip")[0].props.style, 3, 4, 320);

  one(draw(), "my-messages-calendar-prev").props.onPress();
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "2025");
  assert.equal(one(draw(), "my-messages-calendar-prev").props.accessibilityState.disabled, true);
  one(draw(), "my-messages-calendar-next").props.onPress();
  monthCell(draw(), "January 2026").props.onPress();
  await flush();
  const month = draw();
  assert.equal(h.text(one(month, "my-messages-calendar-title")), "January 2026");
  assert.equal(history.calls.at(-1)[1].day, "2026-01-01");
});

test("year view arrows move focus with a bubble and Enter opens that month", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, [dayKey(0)]: 1 }, { firstDay: "2026-01-02" }),
    { "2026-02-01": dayResult([]) });
  const { draw, one, monthCell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  one(draw(), "my-messages-calendar-title").props.onPress();
  const grid = one(draw(), "my-messages-calendar-year");
  grid.props.onFocus();
  grid.props.onKeyDown(keyEvent("ArrowLeft"));
  grid.props.onKeyDown(keyEvent("ArrowLeft"));
  const tip = h.nodes(draw(), node => node.props.testID === "my-messages-calendar-tooltip")[0];
  assert.equal(h.text(tip), "January 2026 · 1 message");
  one(draw(), "my-messages-calendar-year").props.onKeyDown(keyEvent("ArrowRight"));
  // Enter reaches the Pressable that holds DOM focus, not the grid.
  monthCell(draw(), "February 2026").props.onPress();
  await flush();
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "February 2026");
  assert.equal(history.calls.at(-1)[1].day, "2026-02-01");
});

test("year view arrows move focus without scrolling the page", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, [dayKey(0)]: 1 }, { firstDay: "2026-01-02" }),
    { "2026-02-01": dayResult([]), "2026-01-02": dayResult([]) });
  const { draw, one, all, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  one(draw(), "my-messages-calendar-title").props.onPress();
  let tree = draw();
  const dom = domFocus(all, "my-messages-calendar-year-month");
  dom.attach(tree);
  one(tree, "my-messages-calendar-year").props.onFocus();
  one(tree, "my-messages-calendar-year").props.onKeyDown(keyEvent("ArrowLeft"));
  await flush();
  tree = draw();
  dom.attach(tree);
  assert.equal(dom.focused.startsWith("February 2026"), true, "the arrow key moves DOM focus to the previous month");
  assert.equal(dom.focusOptions?.preventScroll, true, "the month focus hand-off keeps the scroll position");

  // A cell that mounts after the key still asks the browser to leave the scroll alone.
  for (const node of all(tree, "my-messages-calendar-year-month")) node.props.ref?.(null);
  const mounting = domFocus(all, "my-messages-calendar-year-month");
  one(tree, "my-messages-calendar-year").props.onKeyDown(keyEvent("ArrowLeft"));
  await flush();
  tree = draw();
  mounting.attach(tree);
  await flush();
  assert.equal(mounting.focused.startsWith("January 2026"), true, "the pending hand-off focuses the previous month");
  assert.equal(mounting.focusOptions?.preventScroll, true, "the mounting hand-off keeps the scroll position");
});

test("Enter from the year view on the current month focuses today and shows the ring", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, [dayKey(0)]: 2 }),
    { [dayKey(0)]: dayResult([]) });
  const { draw, one, cell, all, monthCell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  // Attach the cells first, as the browser does, so the hand-off focuses a mounted node.
  const dom = domFocus(all);
  dom.attach(draw());
  // Start on another day of the current month so the entry has to pick today again.
  cell(draw(), "Mar 10 Tue").props.onPress();
  await flush();
  one(draw(), "my-messages-calendar-title").props.onPress();
  let tree = draw();
  assert.equal(h.text(one(tree, "my-messages-calendar-title")), "2026");
  const march = monthCell(tree, "March 2026");
  // A keyboard Enter presses the focused cell: press-in, keydown, then the press itself.
  march.props.onPressIn();
  march.props.onKeyDown?.(keyEvent("Enter"));
  march.props.onPress();
  await flush();
  draw();
  tree = draw();
  dom.attach(tree);
  assert.equal(h.text(one(tree, "my-messages-calendar-title")), "March 2026");
  const today = cell(tree, "Mar 15 Sun");
  assert.equal(today.props.tabIndex, 0);
  assert.equal(today.props.style.outlineWidth, 2, "the selected day draws the keyboard ring");
  assert.equal(today.props.style.outlineStyle, "dashed");
  assert.equal(dom.focused?.startsWith("Mar 15 Sun"), true, "DOM focus lands on the selected day");
  assert.equal(dom.focusOptions?.preventScroll, true, "the hand-off focus keeps the scroll position");

  // The arrow keys continue from the focused cell.
  one(tree, "my-messages-calendar-grid").props.onKeyDown(keyEvent("ArrowLeft"));
  await flush();
  tree = draw();
  dom.attach(tree);
  assert.equal(dom.focused?.startsWith("Mar 14 Sat"), true);
  assert.equal(cell(tree, "Mar 14 Sat").props.style.outlineWidth, 2);
  assert.equal(cell(tree, "Mar 15 Sun").props.style.outlineWidth, 0);
});

test("Enter from the year view on another month focuses its first day and shows the ring", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, "2026-02-02": 1, [dayKey(0)]: 1 },
    { firstDay: "2026-01-02" }), {});
  const { draw, one, cell, all, monthCell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  one(draw(), "my-messages-calendar-title").props.onPress();
  let tree = draw();
  const february = monthCell(tree, "February 2026");
  february.props.onPress(keyEvent("Enter"));
  await flush();
  draw();
  tree = draw();
  const dom = domFocus(all);
  dom.attach(tree);
  assert.equal(h.text(one(tree, "my-messages-calendar-title")), "February 2026");
  assert.equal(history.calls.at(-1)[1].day, "2026-02-01");
  const first = cell(tree, "Feb 1 Sun");
  assert.equal(first.props.tabIndex, 0);
  assert.equal(first.props.style.outlineWidth, 2, "the first day of another month draws the keyboard ring");
  assert.equal(dom.focused?.startsWith("Feb 1 Sun"), true, "DOM focus lands on the first day");
  assert.equal(dom.focusOptions?.preventScroll, true, "the hand-off focus keeps the scroll position");

  one(tree, "my-messages-calendar-grid").props.onKeyDown(keyEvent("ArrowRight"));
  await flush();
  tree = draw();
  dom.attach(tree);
  assert.equal(dom.focused?.startsWith("Feb 2 Mon"), true);
  assert.equal(cell(tree, "Feb 2 Mon").props.style.outlineWidth, 2);
  assert.equal(cell(tree, "Feb 1 Sun").props.style.outlineWidth, 0);
});

test("T in the year view returns to the current month with today focused and ringed", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, [dayKey(0)]: 2 }), {
    [dayKey(0)]: dayResult([]), "2026-01-02": dayResult([]),
  });
  const { draw, one, cell, all, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  one(draw(), "my-messages-calendar-prev").props.onPress();
  one(draw(), "my-messages-calendar-prev").props.onPress();
  cell(draw(), "Jan 2 Fri").props.onPress();
  await flush();
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "January 2026");
  one(draw(), "my-messages-calendar-title").props.onPress();
  let tree = draw();
  one(tree, "my-messages-calendar-year").props.onKeyDown(keyEvent("t"));
  await flush();
  draw();
  tree = draw();
  const dom = domFocus(all);
  dom.attach(tree);
  assert.equal(h.text(one(tree, "my-messages-calendar-title")), "March 2026");
  assert.equal(h.text(one(tree, "my-messages-screen-summary")), "Today · Mar 15 Sun");
  const today = cell(tree, "Mar 15 Sun");
  assert.equal(today.props.tabIndex, 0);
  assert.equal(today.props.style.outlineWidth, 2, "today draws the keyboard ring after T");
  assert.equal(dom.focused?.startsWith("Mar 15 Sun"), true, "DOM focus lands on today");
  assert.equal(dom.focusOptions?.preventScroll, true, "the hand-off focus keeps the scroll position");

  one(tree, "my-messages-calendar-grid").props.onKeyDown(keyEvent("ArrowLeft"));
  await flush();
  tree = draw();
  dom.attach(tree);
  assert.equal(dom.focused?.startsWith("Mar 14 Sat"), true);
  assert.equal(cell(tree, "Mar 14 Sat").props.style.outlineWidth, 2);
});

test("a pointer entry from the year view leaves no forced focus ring", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, "2026-02-02": 1, [dayKey(0)]: 1 },
    { firstDay: "2026-01-02" }), {});
  const { draw, one, cell, all, monthCell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  one(draw(), "my-messages-calendar-title").props.onPress();
  let tree = draw();
  const february = monthCell(tree, "February 2026");
  february.props.onPressIn();
  february.props.onPress();
  await flush();
  draw();
  tree = draw();
  const dom = domFocus(all);
  dom.attach(tree);
  assert.equal(h.text(one(tree, "my-messages-calendar-title")), "February 2026");
  assert.equal(cell(tree, "Feb 1 Sun").props.tabIndex, 0);
  assert.equal(cell(tree, "Feb 1 Sun").props.style.outlineWidth, 0, "a pointer entry keeps the ring off");
  assert.equal(all(tree, "my-messages-calendar-cell").every(node => node.props.style.outlineWidth === 0), true);
  assert.equal(dom.focused, null, "a pointer entry does not move DOM focus into the grid");
  assert.equal(dom.focusOptions, undefined, "a pointer entry never calls focus");

  // The Today button is also a pointer path.
  one(tree, "my-messages-calendar-title").props.onPress();
  draw();
  one(draw(), "my-messages-calendar-today").props.onPress();
  await flush();
  tree = draw();
  assert.equal(h.text(one(tree, "my-messages-calendar-title")), "March 2026");
  assert.equal(cell(tree, "Mar 15 Sun").props.style.outlineWidth, 0);
  assert.equal(all(tree, "my-messages-calendar-cell").every(node => node.props.style.outlineWidth === 0), true);
});

test("month header arrows stop at the first record month and at the current month", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, [dayKey(0)]: 1 }, { firstDay: "2026-01-02" }),
    { [dayKey(0)]: dayResult([]), "2026-01-02": dayResult([]) });
  const { draw, one, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  assert.equal(one(draw(), "my-messages-calendar-next").props.accessibilityState.disabled, true);
  assert.equal(one(draw(), "my-messages-calendar-next").props.style.opacity, 0.35);
  one(draw(), "my-messages-calendar-prev").props.onPress();
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "February 2026");
  one(draw(), "my-messages-calendar-prev").props.onPress();
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "January 2026");
  assert.equal(one(draw(), "my-messages-calendar-prev").props.accessibilityState.disabled, true);
  one(draw(), "my-messages-calendar-prev").props.onPress();
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "January 2026");
});

test("clicking a day then using the arrow keys selects the day under the keyboard focus", async t => {
  const history = historyFor(daysResult({
    [dayKey(-5)]: 1, [dayKey(-6)]: 1, [dayKey(-7)]: 1, [dayKey(0)]: 1,
  }), { [dayKey(-7)]: dayResult([{ agentId: "alpha", at: at(-7, 9), text: "focused row" }]) });
  const directory = [agent("alpha", "Alpha conversation")];
  const { draw, one, cell, all, h } = fixture(t, { historyRpc: history, directory });
  draw();
  await flush();
  let tree = draw();
  const dom = domFocus(all);
  dom.attach(tree);

  // A mouse click selects and focuses Mar 10.
  cell(tree, "Mar 10 Tue").props.onPress();
  cell(tree, "Mar 10 Tue").props.onFocus();
  await flush();
  tree = draw();
  dom.attach(tree);
  assert.equal(dom.focused, null, "a mouse click does not move keyboard focus in this harness");

  one(tree, "my-messages-calendar-grid").props.onKeyDown(keyEvent("ArrowLeft"));
  await flush();
  tree = draw();
  dom.attach(tree);
  one(tree, "my-messages-calendar-grid").props.onKeyDown(keyEvent("ArrowLeft"));
  await flush();
  tree = draw();
  dom.attach(tree);
  assert.equal(dom.focused.startsWith("Mar 8 Sun"), true, "two left presses focus Mar 8");
  assert.equal(cell(tree, "Mar 8 Sun").props.tabIndex, 0);
  assert.equal(cell(tree, "Mar 10 Tue").props.tabIndex, -1);

  // The focused cell owns Enter in a browser; the grid's key handler never sees it.
  cell(tree, "Mar 8 Sun").props.onPress();
  await flush();
  tree = draw();
  assert.equal(history.calls.at(-1)[1].day, dayKey(-7));
  assert.equal(h.text(one(tree, "my-messages-screen-summary")), "Mar 8 Sun · 1 message · 1 conversation");
  const marTenthReads = history.calls.filter(([kind, input]) => kind === "day" && input.day === dayKey(-5)).length;
  assert.equal(marTenthReads, 1, "Enter must not re-read the day the mouse picked");
});

test("arrow keys keep moving focus after crossing a month boundary", async t => {
  const history = historyFor(daysResult({
    "2026-01-01": 1, [dayKey(0)]: 1,
  }, { firstDay: "2026-01-01" }), {
    "2026-03-01": dayResult([]), "2026-02-28": dayResult([]), "2026-02-27": dayResult([]), "2026-02-20": dayResult([]),
  });
  const { draw, one, cell, all, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  let tree = draw();
  const dom = domFocus(all);
  dom.attach(tree);
  cell(tree, "Mar 1 Sun").props.onPress();
  cell(tree, "Mar 1 Sun").props.onFocus();
  await flush();
  tree = draw();
  dom.attach(tree);

  one(tree, "my-messages-calendar-grid").props.onKeyDown(keyEvent("ArrowLeft"));
  await flush();
  tree = draw();
  dom.attach(tree);
  assert.equal(h.text(one(tree, "my-messages-calendar-title")), "February 2026");
  assert.equal(dom.focused.startsWith("Feb 28 Sat"), true, "the new month's cell takes DOM focus once it mounts");

  one(tree, "my-messages-calendar-grid").props.onKeyDown(keyEvent("ArrowLeft"));
  await flush();
  tree = draw();
  dom.attach(tree);
  assert.equal(dom.focused.startsWith("Feb 27 Fri"), true, "arrows still work after the month changed");

  one(tree, "my-messages-calendar-grid").props.onKeyDown(keyEvent("ArrowUp"));
  await flush();
  tree = draw();
  dom.attach(tree);
  assert.equal(dom.focused.startsWith("Feb 20 Fri"), true);
  const tabStops = all(tree, "my-messages-calendar-cell").filter(node => node.props.tabIndex === 0);
  assert.equal(tabStops.length, 1, "the month grid has one tab stop");
  assert.equal(tabStops[0].props.accessibilityLabel.startsWith("Feb 20 Fri"), true);

  cell(tree, "Feb 20 Fri").props.onPress();
  await flush();
  assert.equal(history.calls.at(-1)[1].day, "2026-02-20");
});

test("the year view keeps one tab stop and skips months with no records", async t => {
  const history = historyFor(daysResult({ "2025-06-01": 1, "2026-01-02": 1, [dayKey(0)]: 1 }, { firstDay: "2025-06-01" }),
    { "2025-07-01": dayResult([]), [dayKey(0)]: dayResult([]) });
  const { draw, one, all, monthCell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  one(draw(), "my-messages-calendar-title").props.onPress();
  one(draw(), "my-messages-calendar-prev").props.onPress();
  draw();
  let tree = draw();
  assert.equal(h.text(one(tree, "my-messages-calendar-title")), "2025");
  const dom = domFocus(all, "my-messages-calendar-year-month");
  dom.attach(tree);
  // March is the visible month but before the first record; focus snaps to June.
  assert.equal(monthCell(tree, "January 2025").props.tabIndex, -1);
  assert.equal(monthCell(tree, "June 2025").props.tabIndex, 0);
  const tabStops = all(tree, "my-messages-calendar-year-month").filter(node => node.props.tabIndex === 0);
  assert.equal(tabStops.length, 1, "the year grid has one tab stop");
  assert.equal(tabStops[0].props.accessibilityLabel.startsWith("June 2025"), true);

  one(tree, "my-messages-calendar-year").props.onKeyDown(keyEvent("ArrowRight"));
  await flush();
  tree = draw();
  dom.attach(tree);
  assert.equal(dom.focused.startsWith("July 2025"), true);
  assert.equal(monthCell(tree, "July 2025").props.tabIndex, 0);

  one(tree, "my-messages-calendar-year").props.onKeyDown(keyEvent("ArrowLeft"));
  await flush();
  tree = draw();
  dom.attach(tree);
  one(tree, "my-messages-calendar-year").props.onKeyDown(keyEvent("ArrowLeft"));
  await flush();
  tree = draw();
  dom.attach(tree);
  assert.equal(dom.focused.startsWith("June 2025"), true, "grey months are skipped, not focused");

  monthCell(tree, "July 2025").props.onPress();
  await flush();
  assert.equal(history.calls.at(-1)[1].day, "2025-07-01");
});

test("slow conversation counts stay stable when today is visited five times", async t => {
  const today = dayKey(0);
  const directory = [agent("fast", "Fast conversation", at(0, 9)), agent("slow", "Slow conversation", at(0, 10))];
  const histories = new Map([["slow", [timelineMessage("slow row", at(0, 10), 1)]]]);
  const history = historyFor(daysResult({ [today]: 1, [dayKey(-5)]: 1 }, { slowConversationIds: ["slow"] }), {
    [today]: dayResult([{ agentId: "fast", at: at(0, 9), text: "fast row" }]),
    [dayKey(-5)]: dayResult([]),
  });
  const { draw, one, cell, h } = fixture(t, { historyRpc: history, directory, histories });
  draw();
  await flush();
  assert.equal(cell(draw(), "Mar 15 Sun").props.accessibilityLabel, "Mar 15 Sun, 2 messages");
  cell(draw(), "Mar 10 Tue").props.onPress();
  await flush();
  const labels = [];
  for (let step = 0; step < 5; step += 1) {
    one(draw(), "my-messages-calendar-today").props.onPress();
    await flush();
    labels.push(cell(draw(), "Mar 15 Sun").props.accessibilityLabel);
  }
  assert.deepEqual(labels, Array(5).fill("Mar 15 Sun, 2 messages"));

  one(draw(), "my-messages-calendar-title").props.onPress();
  for (let step = 0; step < 5; step += 1) {
    one(draw(), "my-messages-calendar-title").props.onPress();
    one(draw(), "my-messages-calendar-title").props.onPress();
  }
  const march = h.nodes(draw(), node => node.props.testID === "my-messages-calendar-year-month")
    .find(node => String(node.props.accessibilityLabel).startsWith("March 2026"));
  assert.equal(h.text(march), "Mar\n3 messages");
});

test("an incomplete slow read offers Retry and is not cached as finished", async t => {
  const today = dayKey(0);
  const directory = [agent("fast", "Fast conversation", at(0, 9)), agent("slow", "Slow conversation", at(0, 10))];
  const histories = new Map([["slow", () => { throw new Error("timeline unavailable"); }]]);
  const history = historyFor(daysResult({ [today]: 1 }, { slowConversationIds: ["slow"] }), {
    [today]: dayResult([{ agentId: "fast", at: at(0, 9), text: "fast row" }]),
  });
  const { draw, one, h } = fixture(t, { historyRpc: history, directory, histories, immediateTimers: true });
  draw();
  await flush();
  assert.equal(h.text(one(draw(), "my-messages-screen-incomplete")), "This list may be incomplete.");
  assert.ok(one(draw(), "my-messages-screen-retry"), "the warning has a Retry button");

  histories.set("slow", [timelineMessage("slow row", at(0, 10), 1)]);
  one(draw(), "my-messages-screen-retry").props.onPress();
  await flush();
  const recovered = draw();
  assert.equal(one(recovered, "my-messages-screen-incomplete"), undefined);
  assert.match(h.text(one(recovered, "my-messages-screen-row")), /slow row/);
});

test("a count-only day explains missing text and never claims zero conversations", async t => {
  const day = dayKey(-1);
  // The archive kept three messages as counts only and this answer names them; without the
  // names the day would make no claim about their text.
  const counted = [
    { agentId: "gone", at: at(-1, 8) },
    { agentId: "gone", at: at(-1, 9) },
    { agentId: "gone", at: at(-1, 10) },
  ];
  const history = historyFor(daysResult({ [day]: 3 }, { cacheFull: ["2026-03"] }), {
    [day]: dayResult([], { cacheFull: ["2026-03"], counted }),
  });
  const { draw, one, cell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  cell(draw(), "Mar 14 Sat").props.onPress();
  await flush();
  const view = draw();
  assert.equal(h.text(one(view, "my-messages-screen-summary")), "Mar 14 Sat · 3 messages");
  assert.equal(h.text(one(view, "my-messages-calendar-count-only")),
    "3 messages from this day were counted but their text was not kept");
  assert.doesNotMatch(h.text(view), /Nothing from you on this day/);
  assert.ok(one(view, "my-messages-calendar-notice-full"));
});

test("a host with no history RPC falls back to the previous today-only page", async t => {
  const directory = [agent("alpha", "Alpha conversation")];
  const histories = new Map([["alpha", [timelineMessage("today through the timeline", at(0, 9), 1)]]]);
  const { draw, one, h } = fixture(t, { directory, histories });
  draw();
  await flush();
  draw();
  await flush();
  const view = draw();
  assert.equal(one(view, "my-messages-calendar-grid"), undefined);
  assert.match(h.text(one(view, "my-messages-screen-summary")), /From you today: 1/);
  assert.match(h.text(one(view, "my-messages-screen-row")), /today through the timeline/);
});

test("a host that reports unknown-method keeps the previous today-only page", async t => {
  const directory = [agent("alpha", "Alpha conversation")];
  const histories = new Map([["alpha", [timelineMessage("via timeline", at(0, 9), 1)]]]);
  const unavailable = async () => { throw Object.assign(new Error("no such method"), { code: "METHOD_NOT_FOUND" }); };
  const { draw, one, h } = fixture(t, {
    historyRpc: { days: unavailable, day: unavailable }, directory, histories,
  });
  draw();
  await flush();
  draw();
  await flush();
  const view = draw();
  assert.equal(one(view, "my-messages-calendar-grid"), undefined);
  assert.match(h.text(one(view, "my-messages-screen-summary")), /From you today: 1/);
});

test("a transient day-count failure keeps the calendar skeleton when the day RPC answers", async t => {
  const today = dayKey(0);
  const directory = [agent("alpha", "Alpha conversation", at(0, 9))];
  const days = daysResult({ [today]: 1 });
  let failDays = true;
  const history = {
    calls: [],
    days: async () => { history.calls.push(["days"]); if (failDays) throw Object.assign(new Error("handler failed"), { code: "handler_error" }); return days; },
    day: async input => { history.calls.push(["day", input]); return dayResult([{ agentId: "alpha", at: at(0, 9), text: "rpc row" }]); },
  };
  const { draw, one, cell, h } = fixture(t, { historyRpc: history, directory });
  draw();
  await flush();
  const failed = draw();
  assert.ok(one(failed, "my-messages-calendar-grid"), "the calendar shape stays visible");
  assert.ok(one(failed, "my-messages-calendar-days-failed"));
  assert.match(h.text(one(failed, "my-messages-screen-row")), /rpc row/);
  assert.equal(history.calls.filter(([kind]) => kind === "days").length, 1, "a working day RPC needs no retry");

  failDays = false;
  one(failed, "my-messages-calendar-days-retry").props.onPress();
  await flush();
  const recovered = draw();
  assert.equal(one(recovered, "my-messages-calendar-days-failed"), undefined);
  assert.equal(cell(recovered, "Mar 15 Sun").props.accessibilityLabel, "Mar 15 Sun, 1 message");
});

test("a host whose history methods both fail stays on the calendar error page without the timeline", async t => {
  const directory = [agent("alpha", "Alpha conversation", at(0, 9))];
  const histories = new Map([["alpha", [timelineMessage("owner message through the timeline", at(0, 9), 1)]]]);
  let daysCalls = 0;
  let dayCalls = 0;
  const history = {
    days: async () => { daysCalls += 1; throw Object.assign(new Error("handler failed"), { code: "handler_error" }); },
    day: async () => { dayCalls += 1; throw Object.assign(new Error("handler failed"), { code: "handler_error" }); },
  };
  const { draw, one, all, h, paseo } = fixture(t, { historyRpc: history, directory, histories });
  draw();
  await flush();
  draw();
  await flush();
  const view = draw();
  assert.equal(one(view, "my-messages-access-denied"), undefined);
  assert.ok(one(view, "my-messages-calendar-grid"), "the calendar stays");
  assert.ok(one(view, "my-messages-calendar-days-failed"));
  assert.equal(h.text(view).includes("owner message through the timeline"), false,
    "the owner's timeline message is never listed");
  assert.equal(h.text(view).includes("From you today"), false);
  assert.equal(paseo.reads.length, 0, "the timeline is read zero times");
  assert.equal(daysCalls, 2, "the days read is retried exactly once");
  assert.equal(dayCalls, 2, "the day read is retried exactly once");
  assert.equal(all(view, "my-messages-calendar-days-retry").length, 1, "exactly one retry button");
  assert.equal(all(view, "my-messages-screen-retry").length, 0, "no second retry on the day block");
});

test("the error page retry restores the calendar and another day never reads the timeline", async t => {
  const directory = [agent("alpha", "Alpha conversation", at(0, 9))];
  const histories = new Map([["alpha", [timelineMessage("owner secret", at(0, 9), 1)]]]);
  let failing = true;
  const history = {
    days: async () => {
      if (failing) throw Object.assign(new Error("handler failed"), { code: "handler_error" });
      return daysResult({ [dayKey(0)]: 1 });
    },
    day: async () => {
      if (failing) throw Object.assign(new Error("handler failed"), { code: "handler_error" });
      return dayResult([{ agentId: "alpha", at: at(0, 9), text: "rpc row" }]);
    },
  };
  const { draw, one, all, cell, h, paseo } = fixture(t, { historyRpc: history, directory, histories });
  draw();
  await flush();
  draw();
  await flush();
  let view = draw();
  assert.ok(one(view, "my-messages-calendar-days-failed"));
  cell(view, "Mar 14 Sat").props.onPress();
  await flush();
  view = draw();
  assert.equal(paseo.reads.length, 0, "another day on the error page reads no timeline");
  assert.ok(one(view, "my-messages-calendar-day-failed"));
  assert.equal(all(view, "my-messages-calendar-days-retry").length, 1);
  assert.equal(h.text(view).includes("owner secret"), false);
  failing = false;
  one(view, "my-messages-calendar-days-retry").props.onPress();
  await flush();
  await flush();
  view = draw();
  assert.equal(one(view, "my-messages-calendar-days-failed"), undefined);
  assert.ok(h.text(view).includes("rpc row"), "the calendar day list comes back after the retry");
});

test("a retry from the error page that is refused shows the permission page", async t => {
  const directory = [agent("alpha", "Alpha conversation", at(0, 9))];
  const histories = new Map([["alpha", [timelineMessage("owner secret", at(0, 9), 1)]]]);
  let refused = false;
  const denied = () => Object.assign(new Error("Session is not authorized for plugin RPC clear-chat.history.days"), {
    name: "DaemonRpcError", code: "access_denied",
  });
  const history = {
    days: async () => { throw refused ? denied() : Object.assign(new Error("handler failed"), { code: "handler_error" }); },
    day: async () => { throw Object.assign(new Error("handler failed"), { code: "handler_error" }); },
  };
  const { draw, one, h } = fixture(t, { historyRpc: history, directory, histories });
  draw();
  await flush();
  draw();
  await flush();
  let view = draw();
  assert.ok(one(view, "my-messages-calendar-days-failed"));
  refused = true;
  one(view, "my-messages-calendar-days-retry").props.onPress();
  await flush();
  await flush();
  view = draw();
  assert.ok(one(view, "my-messages-access-denied"), "the refusal shows the permission page");
  assert.equal(h.text(view).includes("owner secret"), false);
});

test("a missing day method after a failed days read falls back to the today page", async t => {
  const directory = [agent("alpha", "Alpha conversation", at(0, 9))];
  const histories = new Map([["alpha", [timelineMessage("today through the timeline", at(0, 9), 1)]]]);
  const history = {
    days: async () => { throw Object.assign(new Error("handler failed"), { code: "handler_error" }); },
    day: async () => { throw Object.assign(new Error("no such method"), { code: "METHOD_NOT_FOUND" }); },
  };
  const { draw, one, h } = fixture(t, { historyRpc: history, directory, histories });
  draw();
  await flush();
  draw();
  await flush();
  const view = draw();
  assert.equal(one(view, "my-messages-calendar-days-failed"), undefined);
  assert.match(h.text(one(view, "my-messages-screen-summary")), /From you today: 1/);
  assert.match(h.text(view), /today through the timeline/);
});

test("a failed day read after a successful days read still fills the list from the timeline", async t => {
  const today = dayKey(0);
  const directory = [agent("alpha", "Alpha conversation", at(0, 9))];
  const histories = new Map([["alpha", [timelineMessage("timeline supplement", at(0, 9), 1)]]]);
  const history = {
    days: async () => daysResult({ [today]: 1 }),
    day: async () => { throw Object.assign(new Error("handler failed"), { code: "handler_error" }); },
  };
  const { draw, one, h, paseo } = fixture(t, { historyRpc: history, directory, histories });
  draw();
  await flush();
  const view = draw();
  assert.match(h.text(view), /timeline supplement/);
  assert.ok(paseo.reads.length >= 1, "the timeline is read once permission is proven");
  assert.equal(one(view, "my-messages-calendar-days-failed"), undefined);
});

test("a missing day method after a successful days read still fills the list from the timeline", async t => {
  const directory = [agent("alpha", "Alpha conversation", at(0, 9))];
  const histories = new Map([["alpha", [timelineMessage("timeline supplement", at(0, 9), 1)]]]);
  const history = {
    days: async () => daysResult({ [dayKey(0)]: 1 }),
    day: async () => { throw Object.assign(new Error("no such method"), { code: "METHOD_NOT_FOUND" }); },
  };
  const { draw, one, h } = fixture(t, { historyRpc: history, directory, histories });
  draw();
  await flush();
  const view = draw();
  assert.ok(one(view, "my-messages-calendar-grid"));
  assert.match(h.text(view), /timeline supplement/);
});

test("a day that fails on its own keeps its summary line and its own retry", async t => {
  const history = {
    days: async () => daysResult({ [dayKey(0)]: 1 }),
    day: async () => { throw Object.assign(new Error("handler failed"), { code: "handler_error" }); },
  };
  const { draw, one, all, paseo } = fixture(t, { historyRpc: history, directory: [] });
  paseo.agents.list = async () => { throw new Error("directory unavailable"); };
  draw();
  await flush();
  const view = draw();
  assert.ok(one(view, "my-messages-screen-summary"));
  assert.equal(one(view, "my-messages-calendar-days-failed"), undefined);
  assert.ok(all(view, "my-messages-screen-retry").length >= 1);
});

test("a failed days read with a working day RPC keeps the calendar skeleton", async t => {
  const today = dayKey(0);
  const directory = [agent("alpha", "Alpha conversation", at(0, 9))];
  const history = {
    days: async () => { throw Object.assign(new Error("handler failed"), { code: "handler_error" }); },
    day: async () => dayResult([{ agentId: "alpha", at: at(0, 9), text: "rpc row" }]),
  };
  const { draw, one, h } = fixture(t, { historyRpc: history, directory });
  draw();
  await flush();
  const view = draw();
  assert.ok(one(view, "my-messages-calendar-grid"));
  assert.ok(one(view, "my-messages-calendar-days-failed"));
  assert.match(h.text(view), /rpc row/);
  assert.equal(h.text(view).includes("From you today"), false);
});

test("a day RPC that answered before keeps the skeleton when both reads fail later", async t => {
  const today = dayKey(0);
  const directory = [agent("alpha", "Alpha conversation", at(0, 9))];
  const days = daysResult({ [today]: 1 });
  const day = dayResult([{ agentId: "alpha", at: at(0, 9), text: "rpc row" }]);
  let failing = false;
  const history = {
    days: async () => { if (failing) throw Object.assign(new Error("handler failed"), { code: "handler_error" }); return days; },
    day: async () => { if (failing) throw Object.assign(new Error("handler failed"), { code: "handler_error" }); return day; },
  };
  const { draw, one } = fixture(t, { historyRpc: history, directory });
  draw();
  await flush();
  failing = true;
  one(draw(), "my-messages-screen-refresh").props.onPress();
  await flush();
  const failed = draw();
  assert.ok(one(failed, "my-messages-calendar-grid"), "a host that worked before keeps the calendar");
  assert.ok(one(failed, "my-messages-calendar-days-failed"));
});

test("the notice line covers partial, cache and skipped database fields", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }, {
    directoryPartial: true, cacheError: true, skippedDatabases: ["profiles/work/state.db"],
  }), { [dayKey(0)]: dayResult([]) });
  const { draw, one, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  const notice = one(draw(), "my-messages-calendar-notice");
  assert.equal(notice.props.accessibilityRole, "alert");
  assert.equal(h.text(notice), "Some conversations could not be read, so some counts may be incomplete.");
});

test("compact opens the six-row current month and keeps it open through navigation", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, [dayKey(0)]: 1 }), {
    [dayKey(0)]: dayResult([]), "2026-03-07": dayResult([]), "2026-01-02": dayResult([]),
  });
  const { draw, one, all, cell, monthCell, h } = fixture(t, { historyRpc: history, compact: true });
  draw();
  await flush();
  const assertMonthOpen = () => {
    assert.equal(one(draw(), "my-messages-calendar-week"), undefined);
    assert.ok(one(draw(), "my-messages-calendar-grid"));
  };
  assertMonthOpen();
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "March 2026");
  assert.equal(all(draw(), "my-messages-calendar-row").length, 6);
  assert.equal(all(draw(), "my-messages-calendar-cell").length, 31);
  assert.ok(cell(draw(), "Mar 1 Sun"));
  assert.ok(cell(draw(), "Mar 31 Tue"));
  cell(draw(), "Mar 7 Sat").props.onPress();
  await flush();
  assertMonthOpen();
  assert.equal(history.calls.at(-1)[1].day, "2026-03-07");
  cell(draw(), "Mar 7 Sat").props.onPress();
  assertMonthOpen();
  one(draw(), "my-messages-calendar-today").props.onPress();
  await flush();
  assertMonthOpen();
  one(draw(), "my-messages-calendar-prev").props.onPress();
  assertMonthOpen();
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "February 2026");
  one(draw(), "my-messages-calendar-next").props.onPress();
  assertMonthOpen();
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "March 2026");
  one(draw(), "my-messages-calendar-expand").props.onPress();
  assert.ok(one(draw(), "my-messages-calendar-week"));
  one(draw(), "my-messages-calendar-title").props.onPress();
  monthCell(draw(), "January 2026").props.onPress();
  await flush();
  assertMonthOpen();
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "January 2026");
  assert.equal(all(draw(), "my-messages-calendar-cell").length, 31);
  for (let day = 1; day <= 31; day++) {
    assert.ok(cell(draw(), `Jan ${day} `), `January ${day} is rendered`);
  }
});

test("the compact month folds to a week and reopens, with arrows bounded by month", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, [dayKey(0)]: 1 }), {
    [dayKey(0)]: dayResult([]), "2026-03-08": dayResult([]),
    "2026-03-01": dayResult([]), "2026-02-22": dayResult([]),
  });
  const { draw, one, h } = fixture(t, { historyRpc: history, compact: true });
  draw();
  await flush();
  assert.equal(one(draw(), "my-messages-calendar-week"), undefined);
  assert.equal(one(draw(), "my-messages-calendar-next").props.accessibilityState.disabled, true);
  one(draw(), "my-messages-calendar-prev").props.onPress();
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "February 2026");
  one(draw(), "my-messages-calendar-next").props.onPress();

  one(draw(), "my-messages-calendar-expand").props.onPress();
  assert.ok(one(draw(), "my-messages-calendar-week"));
  one(draw(), "my-messages-calendar-prev").props.onPress();
  await flush();
  assert.equal(history.calls.at(-1)[1].day, "2026-03-08");
  one(draw(), "my-messages-calendar-prev").props.onPress();
  await flush();
  one(draw(), "my-messages-calendar-prev").props.onPress();
  await flush();
  assert.equal(history.calls.at(-1)[1].day, "2026-02-22");
  assert.ok(one(draw(), "my-messages-calendar-week"));
  one(draw(), "my-messages-calendar-expand").props.onPress();
  assert.equal(one(draw(), "my-messages-calendar-week"), undefined);
  assert.ok(one(draw(), "my-messages-calendar-grid"));
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "February 2026");
});

test("the compact week arrows clamp to the first record and to today", async t => {
  const history = historyFor(daysResult({ "2026-03-09": 1, [dayKey(0)]: 1 }, { firstDay: "2026-03-09" }),
    { [dayKey(0)]: dayResult([]), "2026-03-09": dayResult([]) });
  const { draw, one, h } = fixture(t, { historyRpc: history, compact: true });
  draw();
  await flush();
  one(draw(), "my-messages-calendar-expand").props.onPress();
  assert.equal(one(draw(), "my-messages-calendar-prev").props.accessibilityState.disabled, false);
  assert.equal(one(draw(), "my-messages-calendar-next").props.accessibilityState.disabled, true);
  one(draw(), "my-messages-calendar-prev").props.onPress();
  await flush();
  assert.equal(history.calls.at(-1)[1].day, "2026-03-09");
  assert.equal(one(draw(), "my-messages-calendar-prev").props.accessibilityState.disabled, true);
  assert.equal(one(draw(), "my-messages-calendar-next").props.accessibilityState.disabled, false);
  one(draw(), "my-messages-calendar-next").props.onPress();
  await flush();
  assert.equal(h.text(one(draw(), "my-messages-screen-summary")), "Today · Mar 15 Sun");
  assert.equal(one(draw(), "my-messages-calendar-next").props.accessibilityState.disabled, true);
});

test("the compact week arrows move one week at a time instead of stopping six days early", async t => {
  const first = dayKey(-11);
  const history = historyFor(daysResult({ [first]: 1, [dayKey(-8)]: 1, [dayKey(0)]: 1 }, { firstDay: first }), {
    [dayKey(0)]: dayResult([]), [dayKey(-8)]: dayResult([]), [dayKey(-1)]: dayResult([]), [first]: dayResult([]),
  });
  const { draw, one, cell, h } = fixture(t, { historyRpc: history, compact: true });
  draw();
  await flush();
  cell(draw(), "Mar 7 Sat").props.onPress();
  await flush();
  one(draw(), "my-messages-calendar-expand").props.onPress();
  assert.equal(one(draw(), "my-messages-calendar-next").props.accessibilityState.disabled, false,
    "a selected day in the previous week can still reach today");
  one(draw(), "my-messages-calendar-next").props.onPress();
  await flush();
  assert.equal(history.calls.at(-1)[1].day, "2026-03-14");
  one(draw(), "my-messages-calendar-next").props.onPress();
  await flush();
  assert.equal(h.text(one(draw(), "my-messages-screen-summary")), "Today · Mar 15 Sun");
  assert.equal(one(draw(), "my-messages-calendar-next").props.accessibilityState.disabled, true);

  one(draw(), "my-messages-calendar-prev").props.onPress();
  await flush();
  assert.equal(history.calls.at(-1)[1].day, "2026-03-08");
  one(draw(), "my-messages-calendar-prev").props.onPress();
  await flush();
  assert.equal(history.calls.at(-1)[1].day, first);
  assert.equal(one(draw(), "my-messages-calendar-prev").props.accessibilityState.disabled, true);
});

test("a gated older day cannot overwrite the day selected after it", async t => {
  const today = dayKey(0);
  const older = dayKey(-2);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const history = {
    calls: [],
    days: async () => daysResult({ [older]: 1, [dayKey(-3)]: 1, [today]: 1 }),
    day: async input => {
      history.calls.push(input.day);
      if (input.day === older) { await gate; return dayResult([{ agentId: "old", at: at(-2, 9), text: "old row" }]); }
      return dayResult([{ agentId: "new", at: at(-2, 10), text: "new row" }]);
    },
  };
  const directory = [agent("old", "Old conversation"), agent("new", "New conversation")];
  const { draw, one, cell, h } = fixture(t, { historyRpc: history, directory });
  draw();
  await flush();
  cell(draw(), "Mar 13 Fri").props.onPress();
  await settle();
  cell(draw(), "Mar 12 Thu").props.onPress();
  await flush();
  release();
  await flush();
  const view = draw();
  assert.equal(h.text(one(view, "my-messages-screen-summary")), "Mar 12 Thu · 1 message · 1 conversation");
  assert.match(h.text(one(view, "my-messages-screen-row")), /new row/);
  assert.doesNotMatch(h.text(view), /old row/);
});

test("arrow keys never focus a day before the first record", async t => {
  const history = historyFor(daysResult({ [dayKey(-5)]: 1, [dayKey(0)]: 1 }, { firstDay: dayKey(-5) }),
    { [dayKey(-5)]: dayResult([]) });
  const { draw, one, cell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  cell(draw(), "Mar 10 Tue").props.onPress();
  await flush();
  const before = history.calls.filter(([kind]) => kind === "day").length;
  one(draw(), "my-messages-calendar-grid").props.onFocus();
  one(draw(), "my-messages-calendar-grid").props.onKeyDown(keyEvent("ArrowLeft"));
  const tooltip = h.nodes(draw(), node => node.props.testID === "my-messages-calendar-tooltip")[0];
  assert.equal(h.text(tooltip), "Mar 10 Tue · 1 message");
  cell(draw(), "Mar 10 Tue").props.onPress();
  await flush();
  assert.equal(history.calls.filter(([kind]) => kind === "day").length, before);
});

test("one message uses singular labels in the cell, bubble, summary and year view", async t => {
  const history = historyFor(daysResult({ [dayKey(-1)]: 1, "2026-01-02": 1 }, { firstDay: "2026-01-02" }), {
    [dayKey(-1)]: dayResult([{ agentId: "alpha", at: at(-1, 9), text: "one row" }]),
  });
  const directory = [agent("alpha", "Alpha conversation")];
  const { draw, one, cell, h } = fixture(t, { historyRpc: history, directory });
  draw();
  await flush();
  const view = draw();
  assert.equal(cell(view, "Mar 14 Sat").props.accessibilityLabel, "Mar 14 Sat, 1 message");
  cell(view, "Mar 14 Sat").props.onHoverIn();
  assert.equal(h.text(h.nodes(draw(), node => node.props.testID === "my-messages-calendar-tooltip")[0]),
    "Mar 14 Sat · 1 message");
  cell(draw(), "Mar 14 Sat").props.onPress();
  await flush();
  assert.equal(h.text(one(draw(), "my-messages-screen-summary")), "Mar 14 Sat · 1 message · 1 conversation");
  one(draw(), "my-messages-calendar-title").props.onPress();
  assert.equal(h.text(h.nodes(draw(), node => node.props.testID === "my-messages-calendar-year-month")
    .find(node => String(node.props.accessibilityLabel).startsWith("January 2026"))), "Jan\n1 message");
});

test("Chinese and Japanese month titles use the locale's own year-month order", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, [dayKey(0)]: 1 }, { firstDay: "2026-01-02" }),
    { [dayKey(0)]: dayResult([]), "2026-01-02": dayResult([]) });
  const { draw, one, monthCell, h } = fixture(t, { historyRpc: history, locale: "zh-CN" });
  draw();
  await flush();
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "2026年3月");
  one(draw(), "my-messages-calendar-title").props.onPress();
  assert.equal(h.text(monthCell(draw(), "2026年1月")), "1月\n1 条");
  monthCell(draw(), "2026年1月").props.onHoverIn();
  assert.equal(h.text(h.nodes(draw(), node => node.props.testID === "my-messages-calendar-tooltip")[0]),
    "2026年1月 · 1 条");
  h.setLocale("ja");
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "2026");
  assert.ok(monthCell(draw(), "2026年1月"));
});

test("the legend uses the same rounded square as the cells", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }), { [dayKey(0)]: dayResult([]) });
  const { draw, one, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  const squares = h.nodes(one(draw(), "my-messages-calendar-legend"),
    node => node.type === "View" && node.props.style?.width === 12);
  assert.equal(squares.length, 5);
  assert.equal(squares.every(node => node.props.style.borderRadius === 4), true);
});

test("the calendar follows the Clear Chat text scale and custom accent", async t => {
  const preferences = { ...BASE_PREFERENCES, textScale: 1.5, customAccentEnabled: true, customAccent: "#ff0000" };
  const history = historyFor(daysResult({
    [dayKey(-4)]: 1, [dayKey(-3)]: 3, [dayKey(-2)]: 6, [dayKey(-1)]: 12, [dayKey(0)]: 1,
  }), { [dayKey(0)]: dayResult([]) });
  const { draw, one, cell, h } = fixture(t, {
    historyRpc: history, realTheme: true, themeColors: DARK_THEME, preferences,
  });
  draw();
  await flush();
  const tokens = h.load("client/components/theme-tokens.ts").buildThemeTokens(DARK_THEME, preferences);
  const views = h.load("client/components/my-messages-calendar-views.tsx");
  assert.equal(one(draw(), "my-messages-screen-summary").props.style.fontSize, tokens.fs(14));
  assert.equal(tokens.fs(14), 21);
  const palette = views.buildLevelPalette(tokens);
  const busy = cell(draw(), "Mar 14 Sat");
  assert.equal(busy.props.style.backgroundColor, palette.backgrounds[4]);
  const hue = hueDegrees(paintedOn(busy.props.style.backgroundColor, tokens.surface0));
  assert.ok(hue <= 20 || hue >= 340, `custom accent hue ${hue}`);
  assert.equal(cell(draw(), "Mar 15 Sun").props.style.minHeight, 54);
});

test("an unparseable theme accent keeps four levels through an opacity wash", async t => {
  const themeColors = { ...DARK_THEME, accent: "oklch(0.7 0.2 250)" };
  const history = historyFor(daysResult({
    [dayKey(-5)]: 1, [dayKey(-4)]: 3, [dayKey(-3)]: 5, [dayKey(-2)]: 7, [dayKey(0)]: 1,
  }), { [dayKey(0)]: dayResult([]) });
  const { draw, cell, h } = fixture(t, { historyRpc: history, realTheme: true, themeColors });
  draw();
  await flush();
  const tokens = h.load("client/components/theme-tokens.ts").buildThemeTokens(themeColors, BASE_PREFERENCES);
  cell(draw(), "Mar 14 Sat").props.onPress();
  await flush();
  const low = cell(draw(), "Mar 10 Tue");
  assert.equal(low.props.style.backgroundColor, tokens.surface0);
  const wash = h.nodes(low, node => node.props.testID === "my-messages-calendar-level-wash")[0];
  assert.ok(wash.props.style.opacity >= 0.4);
  const busier = h.nodes(cell(draw(), "Mar 13 Fri"), node => node.props.testID === "my-messages-calendar-level-wash")[0];
  assert.ok(busier.props.style.opacity > wash.props.style.opacity);
  const today = cell(draw(), "Mar 15 Sun");
  assert.equal(today.props.style.borderWidth, 0);
  assert.ok(h.nodes(today, node => node.props?.testID === "my-messages-calendar-today-dot")[0]);
});

test("a directory failure marks the day incomplete and offers Retry", async t => {
  const day = dayKey(-1);
  const directory = [agent("fast", "Fast conversation", at(-1, 9)), agent("slow", "Slow conversation", at(-1, 10))];
  const histories = new Map([["slow", [timelineMessage("slow row", at(-1, 10), 1)]]]);
  const history = historyFor(daysResult({ [day]: 2 }, { slowConversationIds: ["slow"] }), {
    [day]: dayResult([{ agentId: "fast", at: at(-1, 9), text: "fast row" }]),
  });
  const { draw, one, cell, h, paseo } = fixture(t, {
    historyRpc: history, directory, histories, directoryError: true,
  });
  draw();
  await flush();
  cell(draw(), "Mar 14 Sat").props.onPress();
  await flush();
  const view = draw();
  assert.ok(one(view, "my-messages-screen-incomplete"), "a missing directory is not silent");
  assert.ok(one(view, "my-messages-screen-retry"));
  assert.match(h.text(one(view, "my-messages-screen-row")), /Untitled conversation/);

  paseo.directoryFails = false;
  one(view, "my-messages-screen-retry").props.onPress();
  await flush();
  const recovered = draw();
  assert.equal(one(recovered, "my-messages-screen-incomplete"), undefined);
  assert.match(h.text(recovered), /Slow conversation/);
  assert.match(h.text(recovered), /slow row/);
});

test("today and the keyboard focus ring stay visible on the darkest level", async t => {
  const light = {
    surface0: "#ffffff", foreground: "#1f2328", foregroundMuted: "#59636e",
    accent: "#0969da", accentForeground: "#ffffff", statusDanger: "#cf222e",
  };
  for (const themeColors of [DARK_THEME, light]) {
    const history = historyFor(daysResult({
      [dayKey(-5)]: 1, [dayKey(-4)]: 3, [dayKey(-3)]: 5, [dayKey(-2)]: 7, [dayKey(0)]: 1,
    }), { [dayKey(0)]: dayResult([]) });
    const { draw, one, cell, all, h } = fixture(t, { historyRpc: history, realTheme: true, themeColors });
    draw();
    await flush();
    const tokens = h.load("client/components/theme-tokens.ts").buildThemeTokens(themeColors, BASE_PREFERENCES);
    let tree = draw();
    // Leaving today selects another day, so today keeps only its own ring.
    cell(tree, "Mar 14 Sat").props.onPress();
    await flush();
    tree = draw();
    const today = cell(tree, "Mar 15 Sun");
    const dot = h.nodes(today, node => node.props?.testID === "my-messages-calendar-today-dot")[0];
    assert.ok(dot);
    assert.equal(today.props.style.borderWidth, 0);
    const chosen = cell(tree, "Mar 14 Sat");
    assert.equal(chosen.props.style.borderWidth, 2);
    assert.equal(chosen.props.style.borderStyle, "solid");

    const dom = domFocus(all);
    dom.attach(tree);
    cell(tree, "Mar 14 Sat").props.onFocus();
    one(tree, "my-messages-calendar-grid").props.onKeyDown(keyEvent("ArrowLeft"));
    await flush();
    tree = draw();
    dom.attach(tree);
    const focused = cell(tree, "Mar 13 Fri");
    const views = h.load("client/components/my-messages-calendar-views.tsx");
    const page = paintedOn(tokens.surface0, tokens.surface0);
    const fill = paintedOn(focused.props.style.backgroundColor, page);
    const ring = views.markerRing(fill, page, tokens);
    assert.equal(focused.props.style.outlineWidth, 2);
    assert.equal(focused.props.style.outlineStyle, "dashed");
    assert.equal(focused.props.style.outlineColor, ring.outer);
    if (ring.inner) {
      assert.equal(focused.props.style.borderWidth, 2);
      assert.equal(focused.props.style.borderStyle, "dashed");
      assert.equal(focused.props.style.borderColor, ring.inner);
    } else {
      assert.equal(focused.props.style.borderWidth, 0);
    }
    assert.equal(h.nodes(focused, node => node.props?.testID === "my-messages-calendar-today-dot").length, 0);
  }
});

test("a failed day read never lowers the count shown on the cell", async t => {
  const day = dayKey(-1);
  const directory = [agent("alpha", "Alpha conversation", at(-1, 10))];
  const histories = new Map([["alpha", [
    timelineMessage("one", at(-1, 9), 1), timelineMessage("two", at(-1, 10), 2),
  ]]]);
  const history = {
    days: async () => daysResult({ [day]: 3, [dayKey(0)]: 1 }),
    day: async input => {
      if (input.day === day) throw Object.assign(new Error("handler failed"), { code: "handler_error" });
      return dayResult([]);
    },
  };
  const { draw, one, cell, h } = fixture(t, { historyRpc: history, directory, histories });
  draw();
  await flush();
  cell(draw(), "Mar 14 Sat").props.onPress();
  await flush();
  const view = draw();
  assert.equal(cell(view, "Mar 14 Sat").props.accessibilityLabel, "Mar 14 Sat, 3 messages",
    "a short timeline read must not subtract from the fast count");
  assert.match(h.text(one(view, "my-messages-screen-summary")), /3 messages/);
});

function parsedColor(color) {
  const value = String(color).trim();
  if (value.startsWith("#")) {
    let hex = value.slice(1);
    if (hex.length === 3) hex = [...hex].map(channel => channel + channel).join("");
    if (!/^[0-9a-f]{6}/i.test(hex)) return null;
    return {
      r: Number.parseInt(hex.slice(0, 2), 16),
      g: Number.parseInt(hex.slice(2, 4), 16),
      b: Number.parseInt(hex.slice(4, 6), 16),
      a: 1,
    };
  }
  const body = /^rgba?\(([^)]+)\)$/i.exec(value)?.[1];
  if (!body) return null;
  const parts = body.split(/[\s,/]+/).filter(Boolean).map(Number);
  if (parts.length < 3 || parts.slice(0, 3).some(Number.isNaN)) return null;
  return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
}

/** The colour a cell actually paints: a translucent fill over the page. */
function paintedOn(color, under) {
  const top = parsedColor(color);
  const base = parsedColor(under);
  if (!top || !base) return color;
  const channel = (value, below) => Math.round(value * top.a + below * (1 - top.a));
  return `rgb(${channel(top.r, base.r)}, ${channel(top.g, base.g)}, ${channel(top.b, base.b)})`;
}

function colorChannels(color) {
  const parsed = parsedColor(color);
  return parsed ? [parsed.r, parsed.g, parsed.b] : null;
}

/** WCAG contrast of two opaque colours, computed here rather than by the palette. */
function luminance(color) {
  const linear = value => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  const channels = colorChannels(color);
  if (!channels) throw new Error(`unreadable colour ${color}`);
  return 0.2126 * linear(channels[0]) + 0.7152 * linear(channels[1]) + 0.0722 * linear(channels[2]);
}

function contrastRatio(first, second) {
  const left = luminance(first);
  const right = luminance(second);
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05);
}

function hueDegrees(color) {
  const channels = colorChannels(color);
  if (!channels) throw new Error(`unreadable colour ${color}`);
  const [r, g, b] = channels.map(value => value / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta === 0) return 0;
  const raw = max === r ? ((g - b) / delta) % 6
    : max === g ? (b - r) / delta + 2
      : (r - g) / delta + 4;
  const hue = raw * 60;
  return hue < 0 ? hue + 360 : hue;
}

function hslSaturation(color) {
  const channels = colorChannels(color);
  if (!channels) throw new Error(`unreadable colour ${color}`);
  const [r, g, b] = channels.map(value => value / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const light = (max + min) / 2;
  if (max === min) return 0;
  const delta = max - min;
  return light > 0.5 ? delta / (2 - max - min) : delta / (max + min);
}

function chromaOf(color) {
  const channels = colorChannels(color);
  if (!channels) throw new Error(`unreadable colour ${color}`);
  return Math.max(...channels) - Math.min(...channels);
}

/** How far `from` moved from `to`, per channel. A neutral step moves them together. */
function channelStep(from, to) {
  const left = colorChannels(from);
  const right = colorChannels(to);
  if (!left || !right) throw new Error(`unreadable step ${from} -> ${to}`);
  return left.map((value, index) => value - right[index]);
}

test("day numbers stay at least 4.5 to 1 on every heat level without losing the dark theme", async t => {
  const light = {
    surface0: "#ffffff", foreground: "#1f2328", foregroundMuted: "#59636e",
    accent: "#1f8a5b", accentForeground: "#ffffff", statusDanger: "#cf222e",
  };
  const history = historyFor(daysResult({
    [dayKey(-5)]: 1, [dayKey(-4)]: 3, [dayKey(-3)]: 5, [dayKey(-2)]: 7, [dayKey(0)]: 1,
  }), { [dayKey(0)]: dayResult([]) });
  for (const themeColors of [light, DARK_THEME]) {
    const { draw, cell, h } = fixture(t, { historyRpc: history, realTheme: true, themeColors });
    draw();
    await flush();
    const tokens = h.load("client/components/theme-tokens.ts").buildThemeTokens(themeColors, BASE_PREFERENCES);
    // Leave today so its cell keeps the heat colour instead of the selected fill.
    cell(draw(), "Mar 10 Tue").props.onPress();
    await flush();
    const tree = draw();
    const samples = [
      ["Mar 14 Sat", 0], ["Mar 15 Sun", 1], ["Mar 11 Wed", 2], ["Mar 12 Thu", 3], ["Mar 13 Fri", 4],
    ];
    for (const [label, level] of samples) {
      const node = cell(tree, label);
      const ink = h.nodes(node, child => child.type === "Text")[0].props.style.color;
      const background = paintedOn(node.props.style.backgroundColor, tokens.surface0);
      const ratio = contrastRatio(ink, background);
      const previousInk = level >= 3 ? tokens.accentForeground : tokens.foreground;
      const previous = contrastRatio(previousInk, background);
      assert.ok(ratio >= 4.5, `${label} contrast ${ratio.toFixed(2)} is below 4.5`);
      assert.ok(ratio + 1e-9 >= previous, `${label} contrast ${ratio.toFixed(2)} is worse than ${previous.toFixed(2)}`);
    }
  }
});

test("a quiet month inside the record range is a dim cell, not a greyed-out month", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, [dayKey(0)]: 1 }, { firstDay: "2026-01-02" }),
    { [dayKey(0)]: dayResult([]) });
  const { draw, one, monthCell, h } = fixture(t, { historyRpc: history, realTheme: true, themeColors: DARK_THEME });
  draw();
  await flush();
  one(draw(), "my-messages-calendar-title").props.onPress();
  const tree = draw();
  const tokens = h.load("client/components/theme-tokens.ts").buildThemeTokens(DARK_THEME, BASE_PREFERENCES);
  const february = monthCell(tree, "February 2026");
  const december = monthCell(tree, "December 2026");
  assert.equal(february.props.accessibilityState.disabled, false);
  assert.equal(december.props.accessibilityState.disabled, true);
  assert.equal(february.props.style.opacity, 1);
  assert.equal(december.props.style.opacity, 0.35);
  assert.equal(february.props.style.borderWidth, 1);
  assert.equal(february.props.style.borderColor, tokens.border);
  assert.notEqual(february.props.style.backgroundColor, december.props.style.backgroundColor);
});

test("wide header arrows stay at the text size", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, [dayKey(0)]: 1 }, { firstDay: "2026-01-02" }),
    { [dayKey(0)]: dayResult([]) });
  const { draw, one } = fixture(t, { historyRpc: history, compact: false });
  draw();
  await flush();
  for (const id of ["my-messages-calendar-prev", "my-messages-calendar-next"]) {
    const style = one(draw(), id).props.style;
    assert.equal(style.minWidth, undefined, id);
    assert.equal(style.minHeight, undefined, id);
  }
});

test("empty cells sit between the page and the four heat levels", async t => {
  // Built-in host themes: the measured dark page, the light page, and the other dark pages.
  const themes = [
    {
      surface0: "#181B1A", foreground: "#fafafa", foregroundMuted: "#A1A5A4",
      accent: "#20744A", accentForeground: "#ffffff", statusDanger: "#c64f43",
    },
    {
      surface0: "#ffffff", foreground: "#1a1a1e", foregroundMuted: "#71717a",
      accent: "#20744A", accentForeground: "#ffffff", statusDanger: "#b04138",
    },
    {
      surface0: "#161820", foreground: "#fafafa", foregroundMuted: "#9a9db0",
      accent: "#3b6fcf", accentForeground: "#ffffff", statusDanger: "#c44a52",
    },
    {
      surface0: "#282c34", foreground: "#fafafa", foregroundMuted: "#c8ccd8",
      accent: "#3570e0", accentForeground: "#ffffff", statusDanger: "#c44a55",
    },
    {
      surface0: "#000000", foreground: "#fafafa", foregroundMuted: "#a1a1aa",
      accent: "#20744A", accentForeground: "#ffffff", statusDanger: "#c44a4a",
    },
  ];
  const history = historyFor(daysResult({
    "2025-07-02": 1, "2025-09-02": 6, "2025-10-02": 3, "2025-11-02": 9, "2025-12-02": 50,
    [dayKey(-5)]: 1, [dayKey(-4)]: 4, [dayKey(-3)]: 7, [dayKey(-2)]: 30,
  }, { firstDay: "2025-07-02" }), { [dayKey(0)]: dayResult([]) });
  for (const themeColors of themes) {
    const preferences = { ...BASE_PREFERENCES, accent: "host" };
    const { draw, one, cell, monthCell, h } = fixture(t, {
      historyRpc: history, realTheme: true, themeColors, preferences,
    });
    draw();
    await flush();
    const tokens = h.load("client/components/theme-tokens.ts").buildThemeTokens(themeColors, preferences);
    const page = paintedOn(tokens.surface0, tokens.surface0);
    const paint = node => paintedOn(node.props.style.backgroundColor, page);
    const direction = luminance(page) < 0.5 ? 1 : -1;
    const check = (empty, busy, pane) => {
      const emptyPaint = paint(empty);
      const levels = [page, emptyPaint, ...busy.map(paint)].map(luminance);
      for (let index = 1; index < levels.length; index += 1) {
        assert.ok(direction * (levels[index] - levels[index - 1]) > 0,
          `${pane} order on ${themeColors.surface0}: ${levels.join(", ")}`);
      }
      const gap = contrastRatio(emptyPaint, page);
      assert.ok(gap >= 1.1 && gap <= 1.25, `${pane} page gap ${gap.toFixed(3)} on ${themeColors.surface0}`);
      const step = channelStep(emptyPaint, page);
      const spread = Math.max(...step) - Math.min(...step);
      assert.ok(spread <= 8, `${pane} empty step ${step.join(",")} is not neutral`);
      if (pane === "month") {
        const paints = [emptyPaint, ...busy.map(paint)];
        const firstGap = contrastRatio(paints[1], paints[0]);
        assert.ok(firstGap >= 1.35, `${pane} empty-to-first ${firstGap.toFixed(3)} on ${themeColors.surface0}`);
        for (let index = 2; index < paints.length; index += 1) {
          const stepGap = contrastRatio(paints[index], paints[index - 1]);
          assert.ok(stepGap >= 1.3, `${pane} step ${index - 1} gap ${stepGap.toFixed(3)} on ${themeColors.surface0}`);
        }
        const accentSpread = chromaOf(themeColors.accent);
        if (accentSpread >= 30) {
          assert.ok(chromaOf(paints[1]) + 0.5 >= Math.min(48, accentSpread * 0.45),
            `${pane} first level chroma ${chromaOf(paints[1])} on ${themeColors.surface0}`);
        }
      }
      if (chromaOf(themeColors.accent) >= 40) {
        assert.ok(chromaOf(paint(busy[0])) > chromaOf(emptyPaint) + 8,
          `${pane} first level is not more chromatic than the empty cell`);
      }
      for (const node of busy) {
        for (const text of h.nodes(node, child => child.type === "Text")) {
          assert.ok(contrastRatio(text.props.style.color, paint(node)) >= 4.5,
            `${pane} text contrast on ${themeColors.surface0}`);
        }
      }
      assert.equal(empty.props.accessibilityState.disabled, false);
      if (pane === "month") assert.equal(empty.props.style.borderWidth, 0);
    };
    const month = draw();
    const emptyDay = cell(month, "Mar 14 Sat");
    check(emptyDay, ["Mar 10", "Mar 11", "Mar 12", "Mar 13"].map(label => cell(month, label)), "month");
    const future = cell(month, "Mar 16 Mon");
    assert.equal(future.props.accessibilityState.disabled, true);
    assert.equal(future.props.style.opacity, 0.35);
    assert.notEqual(paint(future), paint(emptyDay));
    const swatches = h.nodes(one(month, "my-messages-calendar-legend"), node =>
      node.props?.style?.width === 12 && node.props?.style?.height === 12);
    assert.equal(swatches.length, 5);
    assert.equal(paintedOn(swatches[0].props.style.backgroundColor, page), paint(emptyDay));

    one(draw(), "my-messages-calendar-title").props.onPress();
    const thisYear = draw();
    const february = monthCell(thisYear, "February 2026");
    const december = monthCell(thisYear, "December 2026");
    assert.equal(february.props.accessibilityState.disabled, false);
    assert.equal(december.props.accessibilityState.disabled, true);
    assert.equal(december.props.style.opacity, 0.35);
    assert.notEqual(paint(february), paint(december));
    one(draw(), "my-messages-calendar-prev").props.onPress();
    const year = draw();
    check(
      monthCell(year, "August 2025"),
      ["July 2025", "September 2025", "November 2025", "December 2025"].map(label => monthCell(year, label)),
      "year",
    );
  }
});

test("heat levels move toward busy when they would cover the empty cell", t => {
  const h = createToolHarness("web", { themeTokens: true });
  t.after(() => h.dispose());
  const { buildLevelPalette, emptyCellFill } = h.load("client/components/my-messages-calendar-views.tsx");
  const { buildThemeTokens } = h.load("client/components/theme-tokens.ts");
  const preferences = { ...BASE_PREFERENCES, accent: "host" };
  for (const theme of [
    {
      surface0: "#181B1A", foreground: "#fafafa", foregroundMuted: "#A1A5A4",
      accent: "#1c221f", accentForeground: "#ffffff", statusDanger: "#c64f43",
    },
    {
      surface0: "#ffffff", foreground: "#1a1a1e", foregroundMuted: "#71717a",
      accent: "#f3f6f4", accentForeground: "#ffffff", statusDanger: "#b04138",
    },
  ]) {
    const tokens = buildThemeTokens(theme, preferences);
    const palette = buildLevelPalette(tokens);
    const page = paintedOn(tokens.surface0, tokens.surface0);
    const empty = paintedOn(emptyCellFill(tokens, palette), page);
    const levels = [1, 2, 3, 4].map(level => paintedOn(palette.backgrounds[level], page));
    const direction = luminance(page) < 0.5 ? 1 : -1;
    const values = [page, empty, ...levels].map(color => luminance(color));
    for (let index = 1; index < values.length; index += 1) {
      assert.ok(direction * (values[index] - values[index - 1]) > 0,
        `order on ${theme.surface0}: ${values.join(", ")}`);
    }
    const gap = contrastRatio(empty, page);
    assert.ok(gap >= 1.1 && gap <= 1.25, `page gap ${gap.toFixed(3)} on ${theme.surface0}`);
    const firstGap = contrastRatio(levels[0], empty);
    assert.ok(firstGap >= 1.35, `empty-to-first ${firstGap.toFixed(3)} on ${theme.surface0}`);
    for (let index = 1; index < levels.length; index += 1) {
      const stepGap = contrastRatio(levels[index], levels[index - 1]);
      assert.ok(stepGap >= 1.3, `step ${index} gap ${stepGap.toFixed(3)} on ${theme.surface0}`);
      assert.ok(contrastRatio(palette.text[index + 1], levels[index]) >= 4.5,
        `level ${index + 1} text on ${theme.surface0}`);
    }
    assert.ok(contrastRatio(palette.text[1], levels[0]) >= 4.5, `level 1 text on ${theme.surface0}`);
  }
});

test("selection, saturation and marker rings hold on the host themes", t => {
  const h = createToolHarness("web", { themeTokens: true });
  t.after(() => h.dispose());
  const views = h.load("client/components/my-messages-calendar-views.tsx");
  const { buildThemeTokens } = h.load("client/components/theme-tokens.ts");
  const themes = [
    { surface0: "#ffffff", foreground: "#1a1a1e", foregroundMuted: "#71717a", accent: "#20744A", accentForeground: "#ffffff", statusDanger: "#b04138" },
    { surface0: "#181B1A", foreground: "#fafafa", foregroundMuted: "#A1A5A4", accent: "#20744A", accentForeground: "#ffffff", statusDanger: "#c64f43" },
    { surface0: "#18181b", foreground: "#fafafa", foregroundMuted: "#a1a1aa", accent: "#e4e4e7", accentForeground: "#18181b", statusDanger: "#c44a4a" },
    { surface0: "#161820", foreground: "#fafafa", foregroundMuted: "#9a9db0", accent: "#3b6fcf", accentForeground: "#ffffff", statusDanger: "#c44a52" },
    { surface0: "#1f1f1e", foreground: "#fafafa", foregroundMuted: "#ada9a5", accent: "#d97757", accentForeground: "#ffffff", statusDanger: "#cf513e" },
    { surface0: "#282c34", foreground: "#fafafa", foregroundMuted: "#c8ccd8", accent: "#3570e0", accentForeground: "#ffffff", statusDanger: "#c44a55" },
    { surface0: "#000000", foreground: "#fafafa", foregroundMuted: "#a1a1aa", accent: "#20744A", accentForeground: "#ffffff", statusDanger: "#c44a4a" },
  ];
  const presets = [null, "#10b981", "#8b5cf6", "#f59e0b", "#f43f5e"];
  const preferences = { ...BASE_PREFERENCES, accent: "host" };
  for (const theme of themes) {
    for (const preset of presets) {
      const colors = { ...theme, accent: preset ?? theme.accent };
      const tokens = buildThemeTokens(colors, preferences);
      const palette = views.buildLevelPalette(tokens);
      const page = paintedOn(tokens.surface0, tokens.surface0);
      const empty = paintedOn(views.emptyCellFill(tokens, palette), page);
      const levels = [1, 2, 3, 4].map(level => paintedOn(palette.backgrounds[level], page));
      let previousSat = hslSaturation(levels[0]);
      for (let index = 1; index < levels.length; index += 1) {
        const saturation = hslSaturation(levels[index]);
        assert.ok(saturation + 0.03 >= previousSat,
          `saturation ${previousSat.toFixed(2)} to ${saturation.toFixed(2)} on ${colors.surface0} ${colors.accent}`);
        previousSat = saturation;
      }
      for (const fill of [empty, ...levels]) {
        const dot = views.todayMark(fill, tokens);
        assert.ok(contrastRatio(dot, fill) >= 3, `today dot ${contrastRatio(dot, fill).toFixed(2)} on ${colors.surface0}`);
        const ring = views.markerRing(fill, page, tokens);
        if (ring.inner) {
          assert.ok(contrastRatio(ring.inner, fill) >= 3, `inner ring on ${colors.surface0}`);
          assert.ok(contrastRatio(ring.outer, page) >= 3, `outer ring on ${colors.surface0}`);
        } else {
          assert.ok(contrastRatio(ring.outer, fill) >= 3, `ring versus fill on ${colors.surface0} ${colors.accent}`);
          assert.ok(contrastRatio(ring.outer, page) >= 3, `ring versus page on ${colors.surface0}`);
        }
      }
    }
  }
});

test("a selected day keeps its heat fill and the same cell box", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 2, [dayKey(-1)]: 2 }), { [dayKey(0)]: dayResult([]) });
  const { draw, cell, h } = fixture(t, { historyRpc: history, realTheme: true, themeColors: DARK_THEME });
  draw();
  await flush();
  const selected = cell(draw(), "Mar 15 Sun");
  const twin = cell(draw(), "Mar 14 Sat");
  const fill = h.nodes(selected, node => node.props?.testID === "my-messages-calendar-cell-fill")[0];
  assert.ok(fill, "selected fill is missing");
  assert.equal(fill.props.style.backgroundColor, twin.props.style.backgroundColor);
  assert.equal(selected.props.style.minHeight, twin.props.style.minHeight);
  assert.equal(selected.props.style.borderWidth, 2);
  assert.equal(selected.props.style.padding, 1);
  assert.equal(twin.props.style.borderWidth, 0);
});

test("the compact header arrows are at least a 44 pixel target", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, [dayKey(0)]: 1 }, { firstDay: "2026-01-02" }),
    { [dayKey(0)]: dayResult([]) });
  const { draw, one } = fixture(t, { historyRpc: history, compact: true });
  draw();
  await flush();
  for (const id of ["my-messages-calendar-prev", "my-messages-calendar-next"]) {
    const style = one(draw(), id).props.style;
    assert.ok(style.minWidth >= 44, `${id} minWidth ${style.minWidth}`);
    assert.ok(style.minHeight >= 44, `${id} minHeight ${style.minHeight}`);
  }
});

test("the compact header Today, Refresh and month title meet the 44 pixel target", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, [dayKey(0)]: 1 }, { firstDay: "2026-01-02" }),
    { [dayKey(0)]: dayResult([]) });
  const { draw, one } = fixture(t, { historyRpc: history, compact: true });
  draw();
  await flush();
  for (const id of ["my-messages-calendar-today", "my-messages-screen-refresh", "my-messages-calendar-title"]) {
    const style = one(draw(), id).props.style ?? {};
    assert.ok(style.minHeight >= 44, `${id} minHeight ${style.minHeight}`);
    assert.ok(style.minWidth >= 44, `${id} minWidth ${style.minWidth}`);
  }
  // The title keeps the same target after it switches to the year view.
  one(draw(), "my-messages-calendar-title").props.onPress();
  const yearStyle = one(draw(), "my-messages-calendar-title").props.style ?? {};
  assert.ok(yearStyle.minHeight >= 44, `year title minHeight ${yearStyle.minHeight}`);
});

test("wide header Today, Refresh and month title keep their text sized target", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, [dayKey(0)]: 1 }, { firstDay: "2026-01-02" }),
    { [dayKey(0)]: dayResult([]) });
  const { draw, one } = fixture(t, { historyRpc: history, compact: false });
  draw();
  await flush();
  for (const id of ["my-messages-calendar-today", "my-messages-screen-refresh", "my-messages-calendar-title"]) {
    const style = one(draw(), id).props.style ?? {};
    assert.equal(style.minHeight, undefined, id);
    assert.equal(style.minWidth, undefined, id);
  }
});

test("the compact decision and week toggles meet the 44 pixel header target in day and week views", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }, { firstDay: dayKey(0) }),
    { [dayKey(0)]: dayResult([]) });
  const { draw, one } = fixture(t, { historyRpc: history, compact: true });
  draw();
  await flush();
  const header = one(draw(), "my-messages-calendar-today").props.style;
  for (const id of ["my-messages-decisions-toggle", "my-messages-week-toggle"]) {
    const style = one(draw(), id).props.style ?? {};
    assert.ok(style.minHeight >= 44, `${id} minHeight ${style.minHeight}`);
    assert.ok(style.minWidth >= 44, `${id} minWidth ${style.minWidth}`);
    // The switches keep the shared button shape: same padding and radius as the header controls.
    assert.equal(style.paddingVertical, header.paddingVertical, `${id} paddingVertical`);
    assert.equal(style.paddingHorizontal, header.paddingHorizontal, `${id} paddingHorizontal`);
    assert.equal(style.borderRadius, header.borderRadius, `${id} borderRadius`);
    assert.equal(style.borderWidth, header.borderWidth, `${id} borderWidth`);
  }
  // Opening the week renders the same control row above the week panel; both stay 44 px.
  one(draw(), "my-messages-week-toggle").props.onPress();
  await flush();
  for (const id of ["my-messages-decisions-toggle", "my-messages-week-toggle"]) {
    const style = one(draw(), id).props.style ?? {};
    assert.ok(style.minHeight >= 44, `week view ${id} minHeight ${style.minHeight}`);
    assert.ok(style.minWidth >= 44, `week view ${id} minWidth ${style.minWidth}`);
  }
});

test("wide decision and week toggles keep their original 32 pixel target", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }, { firstDay: dayKey(0) }),
    { [dayKey(0)]: dayResult([]) });
  const { draw, one } = fixture(t, { historyRpc: history, compact: false });
  draw();
  await flush();
  for (const id of ["my-messages-decisions-toggle", "my-messages-week-toggle"]) {
    const style = one(draw(), id).props.style ?? {};
    assert.equal(style.minHeight, 32, `${id} minHeight ${style.minHeight}`);
    assert.equal(style.minWidth, undefined, `${id} minWidth ${style.minWidth}`);
    assert.equal(style.paddingVertical, 6, id);
    assert.equal(style.paddingHorizontal, 10, id);
    assert.equal(style.borderRadius, 8, id);
  }
});

test("all three locales define the calendar text with matching interpolation", () => {
  const keys = {
    today: [], previousMonth: [], nextMonth: [], previousYear: [], nextYear: [],
    showMonth: [], hideMonth: [], showYear: [], showMonthView: [], less: [], more: [],
    dayCellLabel: ["date", "count"], dayCellLabelOne: ["date"], dayCellEmpty: ["date"],
    dayTooltip: ["date", "count"], dayTooltipOne: ["date"],
    monthTotal: ["count"], monthTotalOne: [], yearMonthLabel: ["month", "count"], yearMonthLabelOne: ["month"],
    todaySummary: ["date"], daySummary: ["date", "messages", "conversations"],
    daySummaryOne: ["date", "messages"], daySummarySingle: ["date"], daySummaryMessages: ["date", "messages"],
    dayEmpty: [], dayLoading: [], dayFailed: [], readFailed: [], noticeCacheFull: [],
    countOnly: ["count"], countOnlyOne: [],
    unavailable: ["count"], notice: [],
  };
  for (const locale of ["en", "zh-CN", "ja"]) {
    const { myMessages } = require("../client/locales/" + locale + ".json");
    for (const [key, placeholders] of Object.entries(keys)) {
      const value = myMessages.calendar[key];
      assert.ok(value?.trim(), locale + " calendar." + key);
      assert.deepEqual([...value.matchAll(/{{(\w+)}}/g)].map(match => match[1]).sort(), [...placeholders].sort());
    }
  }
  const { myMessages: chinese } = require("../client/locales/zh-CN.json");
  assert.equal(chinese.calendar.todaySummary, "今天 · {{date}}");
  assert.equal(chinese.calendar.less, "少");
  assert.equal(chinese.calendar.readFailed, "日历暂时读不到，可能有日子缺失。");
});

test("a selected heat fill stays within six pixels of the neighbouring cell", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 2, [dayKey(-1)]: 2 }), { [dayKey(0)]: dayResult([]) });
  const { draw, cell, monthCell, one, h } = fixture(t, { historyRpc: history, realTheme: true, themeColors: DARK_THEME });
  draw();
  await flush();
  const tree = draw();
  const selected = cell(tree, "Mar 15 Sun");
  const twin = cell(tree, "Mar 14 Sat");
  const fill = h.nodes(selected, node => node.props?.testID === "my-messages-calendar-cell-fill")[0];
  assert.ok(fill, "selected fill is missing");
  const gapX = selected.props.style.paddingHorizontal ?? selected.props.style.padding ?? 0;
  const gapY = selected.props.style.paddingVertical ?? selected.props.style.padding ?? 0;
  const shrink = side => ((selected.props.style.borderWidth || 0) + side) * 2 - (twin.props.style.borderWidth || 0) * 2;
  assert.ok(shrink(gapX) <= 6, `selected fill is ${shrink(gapX)}px narrower than the neighbour`);
  assert.ok(shrink(gapY) <= 6, `selected fill is ${shrink(gapY)}px shorter than the neighbour`);
  assert.equal(fill.props.style.position, "absolute");
  assert.equal(fill.props.style.left, gapX);
  assert.equal(fill.props.style.right, gapX);
  assert.equal(fill.props.style.top, gapY);
  assert.equal(fill.props.style.bottom, gapY);
  assert.notEqual(fill.props.style.backgroundColor, selected.props.style.backgroundColor);
  assert.equal(fill.props.style.backgroundColor, twin.props.style.backgroundColor);
  assert.equal(selected.props.style.minHeight, twin.props.style.minHeight);
  assert.equal(selected.props.style.borderStyle, "solid");
  assert.equal(selected.props.style.outlineWidth, 0, "a resting selected cell has no focus outline");
  assert.equal(selected.props.tabIndex, 0);

  one(tree, "my-messages-calendar-grid").props.onFocus();
  const keyed = draw();
  const keyedCell = cell(keyed, "Mar 15 Sun");
  assert.equal(keyedCell.props.style.outlineWidth, 2);
  assert.equal(keyedCell.props.style.outlineStyle, "dashed");
  assert.equal(keyedCell.props.style.outlineOffset, 1);
  assert.equal(keyedCell.props.style.borderWidth, 2);
  assert.equal(keyedCell.props.style.borderStyle, "solid");
  const keyedWrap = pathTo(keyed, keyedCell).find(node => node.props?.testID === "my-messages-calendar-cell-wrap");
  const keyedClearance = keyedWrap.props.style.padding * 2
    - (keyedCell.props.style.outlineOffset + keyedCell.props.style.outlineWidth);
  assert.ok(keyedClearance >= 1, `month focus outline clears the neighbour by ${keyedClearance}px`);

  one(keyed, "my-messages-calendar-grid").props.onKeyDown(keyEvent("ArrowLeft"));
  const moved = draw();
  assert.equal(cell(moved, "Mar 14 Sat").props.style.outlineWidth, 2);
  assert.equal(cell(moved, "Mar 15 Sun").props.style.outlineWidth, 0);
  cell(moved, "Mar 14 Sat").props.onPressIn();
  const pressed = draw();
  assert.equal(cell(pressed, "Mar 14 Sat").props.style.outlineWidth, 0);
  one(pressed, "my-messages-calendar-grid").props.onKeyDown(keyEvent("Enter"));
  assert.equal(cell(draw(), "Mar 14 Sat").props.style.outlineWidth, 2);
  one(draw(), "my-messages-calendar-grid").props.onBlur();
  assert.equal(cell(draw(), "Mar 14 Sat").props.style.outlineWidth, 0);
  one(draw(), "my-messages-calendar-grid").props.onKeyDown(keyEvent("t"));
  draw();
  assert.equal(cell(draw(), "Mar 15 Sun").props.style.outlineWidth, 2);

  const week = fixture(t, { historyRpc: history, compact: true });
  week.draw();
  await flush();
  week.one(week.draw(), "my-messages-calendar-expand").props.onPress();
  assert.ok(week.one(week.draw(), "my-messages-calendar-week"));
  assert.equal(week.cell(week.draw(), "Mar 15 Sun").props.style.outlineWidth, 0);
  week.one(week.draw(), "my-messages-calendar-grid").props.onKeyDown(keyEvent("ArrowLeft"));
  const weekTree = week.draw();
  const weekFocus = week.cell(weekTree, "Mar 14 Sat");
  assert.equal(weekFocus.props.style.outlineWidth, 2);
  assert.equal(weekFocus.props.style.outlineOffset, 1);
  const weekWrap = pathTo(weekTree, weekFocus).find(node => node.props?.testID === "my-messages-calendar-cell-wrap");
  const weekClearance = weekWrap.props.style.padding * 2
    - (weekFocus.props.style.outlineOffset + weekFocus.props.style.outlineWidth);
  assert.ok(weekClearance >= 1, `week focus outline clears the neighbour by ${weekClearance}px`);
  weekFocus.props.onPressIn();
  assert.equal(week.cell(week.draw(), "Mar 14 Sat").props.style.outlineWidth, 0);

  one(tree, "my-messages-calendar-title").props.onPress();
  const year = draw();
  const march = monthCell(year, "March 2026");
  const april = monthCell(year, "April 2026");
  const monthFill = h.nodes(march, node => node.props?.testID === "my-messages-calendar-month-fill")[0];
  assert.ok(monthFill, "month fill is missing");
  const monthGap = march.props.style.padding ?? 0;
  const monthShrink = ((march.props.style.borderWidth || 0) + monthGap) * 2 - (april.props.style.borderWidth || 0) * 2;
  assert.ok(monthShrink <= 6, `the open month is ${monthShrink}px smaller than its neighbour`);
  assert.equal(monthFill.props.style.position, "absolute");
  assert.equal(monthFill.props.style.left, monthGap);
  assert.equal(monthFill.props.style.top, monthGap);
  assert.equal(monthFill.props.style.right, monthGap);
  assert.equal(monthFill.props.style.bottom, monthGap);
  assert.notEqual(monthFill.props.style.backgroundColor, march.props.style.backgroundColor);
  assert.equal(march.props.style.minHeight, april.props.style.minHeight);
  assert.equal(march.props.style.borderStyle, "solid");
  assert.equal(march.props.style.outlineWidth, 0, "the open month has no focus outline until a key");
  const marchBody = h.nodes(march, node => node.props?.testID === "my-messages-calendar-month-body")[0];
  const aprilBody = h.nodes(april, node => node.props?.testID === "my-messages-calendar-month-body")[0];
  const inset = (node, body) => (node.props.style.borderWidth || 0) + (node.props.style.padding || 0) + (body.props.style.padding || 0);
  assert.equal(inset(march, marchBody), inset(april, aprilBody));

  one(year, "my-messages-calendar-year").props.onKeyDown(keyEvent("ArrowLeft"));
  const markedYear = draw();
  const marked = monthCell(markedYear, "March 2026");
  assert.equal(marked.props.style.outlineWidth, 2);
  assert.equal(marked.props.style.outlineStyle, "dashed");
  assert.equal(marked.props.style.outlineOffset, 2);
  assert.equal(marked.props.style.borderWidth, 2);
  assert.equal(marked.props.style.borderStyle, "solid");
  const yearWrap = pathTo(markedYear, marked).find(node => node.props?.testID === "my-messages-calendar-year-wrap");
  const yearClearance = yearWrap.props.style.padding * 2
    - (marked.props.style.outlineOffset + marked.props.style.outlineWidth);
  assert.ok(yearClearance >= 1, `year focus outline clears the neighbour by ${yearClearance}px`);
  marked.props.onPressIn();
  assert.equal(monthCell(draw(), "March 2026").props.style.outlineWidth, 0);
});

test("hover tooltips stay inside the grid on every column", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 2, "2026-01-02": 1 }, { firstDay: "2026-01-02" }),
    { [dayKey(0)]: dayResult([]) });
  const days = ["Mar 9 Mon", "Mar 10 Tue", "Mar 11 Wed", "Mar 12 Thu", "Mar 13 Fri", "Mar 14 Sat", "Mar 15 Sun"];
  const widths = [160, 220, 280, 360, 520];
  const { draw, cell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  for (const [column, label] of days.entries()) {
    cell(draw(), label).props.onHoverIn();
    const tip = h.nodes(draw(), node => node.props.testID === "my-messages-calendar-tooltip")[0];
    assert.equal(tip.props.style.position, "absolute");
    assertUnmeasuredRowTooltip(tip.props.style);
  }
  for (const [column, label] of days.entries()) {
    cell(draw(), label).props.onHoverIn();
    for (const width of widths) {
      const placed = layoutBox(draw, h, "my-messages-calendar-row", width);
      const measured = h.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip")[0];
      assert.equal(typeof measured.props.style.left, "number");
      assert.equal(typeof measured.props.style.width, "number");
      assertRowTooltipInside(measured.props.style, column, 7, width);
    }
  }

  const compact = fixture(t, { historyRpc: history, compact: true });
  compact.draw();
  await flush();
  compact.one(compact.draw(), "my-messages-calendar-expand").props.onPress();
  assert.ok(compact.one(compact.draw(), "my-messages-calendar-week"));
  compact.cell(compact.draw(), "Mar 10 Tue").props.onHoverIn();
  const weekTip = compact.h.nodes(compact.draw(), node => node.props.testID === "my-messages-calendar-tooltip")[0];
  assertUnmeasuredRowTooltip(weekTip.props.style);
  for (const width of widths) {
    const placed = layoutBox(compact.draw, compact.h, "my-messages-calendar-row", width);
    const measured = compact.h.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip")[0];
    assertRowTooltipInside(measured.props.style, 1, 7, width);
  }

  const { draw: drawYear, monthCell, one, h: yearH } = fixture(t, { historyRpc: history });
  drawYear();
  await flush();
  one(drawYear(), "my-messages-calendar-title").props.onPress();
  const months = ["January 2026", "February 2026", "March 2026", "April 2026"];
  for (const [column, label] of months.entries()) {
    monthCell(drawYear(), label).props.onHoverIn();
    const tip = yearH.nodes(drawYear(), node => node.props.testID === "my-messages-calendar-tooltip")[0];
    assertUnmeasuredRowTooltip(tip.props.style);
  }
  for (const [column, label] of months.entries()) {
    monthCell(drawYear(), label).props.onHoverIn();
    for (const width of widths) {
      const placed = layoutBox(drawYear, yearH, "my-messages-calendar-year", width);
      const measured = yearH.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip")[0];
      assertRowTooltipInside(measured.props.style, column, 4, width);
    }
  }

  const narrow = fixture(t, { historyRpc: history, compact: true });
  narrow.draw();
  await flush();
  narrow.one(narrow.draw(), "my-messages-calendar-title").props.onPress();
  for (const [column, label] of ["January 2026", "February 2026"].entries()) {
    narrow.monthCell(narrow.draw(), label).props.onHoverIn();
    const tip = narrow.h.nodes(narrow.draw(), node => node.props.testID === "my-messages-calendar-tooltip")[0];
    assertUnmeasuredRowTooltip(tip.props.style);
  }
  for (const [column, label] of ["January 2026", "February 2026"].entries()) {
    narrow.monthCell(narrow.draw(), label).props.onHoverIn();
    for (const width of widths) {
      const placed = layoutBox(narrow.draw, narrow.h, "my-messages-calendar-year", width);
      const measured = narrow.h.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip")[0];
      assertRowTooltipInside(measured.props.style, column, 2, width);
    }
  }
});

test("a measured narrow row shortens the bubble label instead of clipping it", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 30 }, { firstDay: "2026-03-09" }),
    { [dayKey(0)]: dayResult([]) });
  const { draw, cell, h } = fixture(t, { historyRpc: history, compact: true });
  draw();
  await flush();
  const views = h.load("client/components/my-messages-calendar-views.tsx");
  cell(draw(), "Mar 15 Sun").props.onHoverIn();
  const bubbleAt = width => {
    const placed = layoutBox(draw, h, "my-messages-calendar-row", width);
    const tip = h.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip")[0];
    assert.ok(tip, `no bubble on a ${width}px row`);
    const text = h.nodes(tip, node => node.type === "Text")[0];
    const label = h.text(tip);
    const needed = views.bubbleTextWidth(label, text.props.style.fontSize) + 22;
    assert.ok(needed <= tip.props.style.width + 0.5,
      `"${label}" needs ${needed}px but the card on a ${width}px row is ${tip.props.style.width}px`);
    return label;
  };

  // A card the width of the row cannot hold the weekday and the word; the label drops them
  // rather than being cut off by numberOfLines={1}.
  assert.equal(bubbleAt(160), "Mar 15 · 30");
  assert.equal(bubbleAt(170), "Mar 15 · 30 messages");
  assert.equal(bubbleAt(520), "Mar 15 Sun · 30 messages");
  // The cell still reads the whole date and count aloud.
  assert.match(String(cell(draw(), "Mar 15 Sun").props.accessibilityLabel), /Mar 15 Sun, 30 messages/);
});

test("a measured narrow year row shortens the month bubble instead of clipping it", async t => {
  const history = historyFor(daysResult({ "2026-03-02": 3 }, { firstDay: "2026-03-02" }),
    { [dayKey(0)]: dayResult([]) });
  const { draw, one, monthCell, h } = fixture(t, { historyRpc: history, compact: true });
  draw();
  await flush();
  const views = h.load("client/components/my-messages-calendar-views.tsx");
  one(draw(), "my-messages-calendar-title").props.onPress();
  monthCell(draw(), "March 2026").props.onHoverIn();
  const bubbleAt = width => {
    const placed = layoutBox(draw, h, "my-messages-calendar-year", width);
    const tip = h.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip")[0];
    assert.ok(tip, `no month bubble on a ${width}px row`);
    const text = h.nodes(tip, node => node.type === "Text")[0];
    const label = h.text(tip);
    const needed = views.bubbleTextWidth(label, text.props.style.fontSize) + 22;
    assert.ok(needed <= tip.props.style.width + 0.5,
      `"${label}" needs ${needed}px but the card on a ${width}px row is ${tip.props.style.width}px`);
    return label;
  };

  // The whole month name fits a wide row and is dropped for the short one on a narrow row.
  assert.equal(bubbleAt(900), "March 2026 · 3 messages");
  assert.equal(bubbleAt(160), "Mar · 3 messages");
  // The cell still reads the whole month and count aloud.
  assert.match(String(monthCell(draw(), "March 2026").props.accessibilityLabel), /March 2026 · 3 messages/);
});

test("the month grid keeps no reserved band and every row's bubble opens below the grid", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 2, [dayKey(0)]: 2 }, { firstDay: "2026-01-01" }),
    { [dayKey(0)]: dayResult([]) });
  const cardHeight = (h, tip) => {
    const text = h.nodes(tip, node => node.type === "Text")[0];
    const style = tip.props.style;
    return text.props.style.lineHeight + style.paddingVertical * 2 + style.borderWidth * 2;
  };
  const layerOf = (tree, tip, gridID) => {
    const path = pathTo(tree, tip);
    const layer = path.find(node => node.props?.testID === "my-messages-calendar-tooltip-layer");
    assert.ok(layer, "the card opens in a layer below the grid");
    assert.equal(path[path.length - 2], layer, "the card is a direct child of that layer");
    const layerPath = pathTo(tree, layer);
    assert.equal(layerPath[layerPath.length - 2]?.props?.testID, gridID, "the layer is a direct child of the grid");
    return layer;
  };
  const checkMonth = async (compact, label) => {
    const { draw, cell, one, h } = fixture(t, { historyRpc: history, compact });
    draw();
    await flush();
    one(draw(), "my-messages-calendar-prev").props.onPress();
    one(draw(), "my-messages-calendar-prev").props.onPress();
    assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "January 2026");
    assert.equal(h.nodes(draw(), node => node.props?.testID === "my-messages-calendar-bubble-clearance").length, 0,
      `${label}: the month grid keeps no permanent band`);
    // January's first row is 1-4 January after the three blank days before Thursday.
    cell(draw(), "Jan 2 Fri").props.onHoverIn();
    const placed = layoutBox(draw, h, "my-messages-calendar-row", 282);
    const grid = one(placed, "my-messages-calendar-grid");
    const children = elementChildren(grid);
    const ids = children.map(node => node.props.testID);
    const weekdays = ids.indexOf("my-messages-calendar-weekdays");
    assert.ok(weekdays >= 0, `${label}: the weekday header is rendered`);
    assert.equal(h.nodes(children[weekdays], node => node.type === "Text").length, 7);
    assert.equal(ids[weekdays + 1], "my-messages-calendar-row",
      `${label}: the first day row follows the weekday header with no band between them`);
    assert.equal(grid.props.style.padding, 6, `${label}: the grid keeps its own padding only`);
    const tip = h.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip")[0];
    const arrow = h.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip-arrow")[0];
    assert.equal(h.text(tip), "Jan 2 Fri · 2 messages");
    assert.equal(tip.props.style.position, "absolute");
    const layer = layerOf(placed, tip, "my-messages-calendar-grid");
    assert.equal(layer.props.style.position, "absolute");
    assert.equal(layer.props.style.top, "100%", `${label}: the layer rests on the grid's bottom edge`);
    assert.equal(layer.props.style.bottom, undefined);
    assert.equal(layer.props.style.height, 0);
    assert.equal(layer.props.style.left, 6);
    assert.equal(layer.props.style.right, 6);
    assert.equal(tip.props.style.bottom, undefined, `${label}: the card no longer sits inside the first row`);
    assert.equal(tip.props.style.top, 1, `${label}: the card starts one pixel below the grid bottom`);
    assert.equal(tip.props.style.marginTop, undefined);
    assert.equal(arrow.props.style.bottom, undefined);
    assert.equal(arrow.props.style.top, -1.5, `${label}: the point's centre sits on the card's top edge`);
    assertRowTooltipInside(tip.props.style, 4, 7, 282);
    const cellWidth = 282 / 7;
    assert.ok(Math.abs(arrow.props.style.left + 2.5 - 4.5 * cellWidth) < 0.51,
      `${label}: the point stays centred on the hovered cell`);
    // All four dates on the first row are still drawn, and no cell wrapper holds the card.
    for (const day of ["Jan 1 Thu", "Jan 2 Fri", "Jan 3 Sat", "Jan 4 Sun"]) {
      assert.ok(cell(placed, day), `${label}: ${day} is still drawn on the first row`);
    }
    const wraps = h.nodes(grid, node => node.props?.testID === "my-messages-calendar-cell-wrap");
    assert.equal(wraps.length, 31);
    assert.equal(wraps.some(wrap => h.nodes(wrap, node => node.props?.testID === "my-messages-calendar-tooltip").length > 0), false,
      `${label}: no cell wrapper holds the first-row card`);

    // A middle row opens in the same layer below the grid, aligned to its own column.
    cell(draw(), "Jan 13 Tue").props.onHoverIn();
    const middle = layoutBox(draw, h, "my-messages-calendar-row", 282);
    const middleTip = h.nodes(middle, node => node.props.testID === "my-messages-calendar-tooltip")[0];
    const middleArrow = h.nodes(middle, node => node.props.testID === "my-messages-calendar-tooltip-arrow")[0];
    assert.equal(middleTip.props.style.top, 1, `${label}: a middle-row card starts one pixel below the grid bottom`);
    assert.equal(middleTip.props.style.bottom, undefined);
    assert.equal(middleTip.props.style.marginTop, undefined);
    assert.match(h.text(middleTip), /^Jan 13/);
    assert.equal(middleArrow.props.style.top, -1.5, `${label}: its point's centre sits on the card's top edge`);
    assert.equal(middleArrow.props.style.bottom, undefined);
    const middleLayer = layerOf(middle, middleTip, "my-messages-calendar-grid");
    assert.equal(middleLayer.props.style.top, "100%");
    assert.equal(middleLayer.props.style.height, 0);
    assertRowTooltipInside(middleTip.props.style, 1, 7, 282);
    const middleCellWidth = 282 / 7;
    assert.ok(Math.abs(middleArrow.props.style.left + 2.5 - 1.5 * middleCellWidth) < 0.51,
      `${label}: the middle-row point stays centred on the hovered cell`);
    const middleWraps = h.nodes(middle, node => node.props?.testID === "my-messages-calendar-cell-wrap");
    assert.equal(middleWraps.some(wrap => h.nodes(wrap, node => node.props?.testID === "my-messages-calendar-tooltip").length > 0), false,
      `${label}: no cell wrapper holds the middle-row card`);
  };
  await checkMonth(true, "narrow");
  await checkMonth(false, "wide");

  // The first-row card still opens below the grid at a larger text scale, and there is still no band.
  const scaled = { ...BASE_PREFERENCES, textScale: 1.35 };
  const zoom = fixture(t, {
    historyRpc: history, compact: true, realTheme: true, themeColors: DARK_THEME, preferences: scaled,
  });
  zoom.draw();
  await flush();
  zoom.one(zoom.draw(), "my-messages-calendar-prev").props.onPress();
  zoom.one(zoom.draw(), "my-messages-calendar-prev").props.onPress();
  zoom.cell(zoom.draw(), "Jan 2 Fri").props.onHoverIn();
  const zoomPlaced = layoutBox(zoom.draw, zoom.h, "my-messages-calendar-row", 282);
  assert.equal(zoom.h.nodes(zoomPlaced, node => node.props?.testID === "my-messages-calendar-bubble-clearance").length, 0);
  const zoomTip = zoom.h.nodes(zoomPlaced, node => node.props.testID === "my-messages-calendar-tooltip")[0];
  const zoomArrow = zoom.h.nodes(zoomPlaced, node => node.props.testID === "my-messages-calendar-tooltip-arrow")[0];
  const zoomHeight = cardHeight(zoom.h, zoomTip);
  assert.ok(zoomHeight > 30, "the fixture really grew the card");
  const zoomLayer = layerOf(zoomPlaced, zoomTip, "my-messages-calendar-grid");
  assert.equal(zoomLayer.props.style.top, "100%");
  assert.equal(zoomLayer.props.style.height, 0);
  assert.equal(zoomTip.props.style.bottom, undefined);
  assert.equal(zoomTip.props.style.top, 1);
  assert.equal(zoomArrow.props.style.top, -1.5);

  // The year view keeps no top band either: its first-row month cards open below the grid.
  for (const compact of [true, false]) {
    const { draw, one, monthCell, h } = fixture(t, { historyRpc: history, compact });
    draw();
    await flush();
    one(draw(), "my-messages-calendar-title").props.onPress();
    assert.equal(one(draw(), "my-messages-calendar-year").props.style.paddingTop, undefined,
      `${compact ? "narrow" : "wide"} year grid keeps no top band`);
    monthCell(draw(), "January 2026").props.onHoverIn();
    const placed = layoutBox(draw, h, "my-messages-calendar-year", compact ? 320 : 900);
    const tip = h.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip")[0];
    const arrow = h.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip-arrow")[0];
    assert.match(h.text(tip), /January 2026/);
    const layer = layerOf(placed, tip, "my-messages-calendar-year");
    assert.equal(layer.props.style.top, "100%", `${compact ? "narrow" : "wide"} year first-row card opens below the grid`);
    assert.equal(layer.props.style.height, 0);
    assert.equal(layer.props.style.left, 0);
    assert.equal(layer.props.style.right, 0);
    assert.equal(tip.props.style.bottom, undefined, `${compact ? "narrow" : "wide"} year first-row card leaves its cell`);
    assert.equal(tip.props.style.top, 1);
    assert.equal(tip.props.style.marginTop, undefined);
    assert.equal(arrow.props.style.bottom, undefined);
    assert.equal(arrow.props.style.top, -1.5);
    assertRowTooltipInside(tip.props.style, 0, compact ? 2 : 4, compact ? 320 : 900);

    // A later month row opens in the same layer below the year grid, aligned to its column.
    monthCell(placed, "May 2026").props.onHoverIn();
    const nextTree = draw();
    const nextTip = h.nodes(nextTree, node => node.props.testID === "my-messages-calendar-tooltip")[0];
    const nextArrow = h.nodes(nextTree, node => node.props.testID === "my-messages-calendar-tooltip-arrow")[0];
    assert.equal(nextTip.props.style.top, 1, `${compact ? "narrow" : "wide"} later month card starts one pixel below the grid bottom`);
    assert.equal(nextTip.props.style.bottom, undefined);
    assert.equal(nextTip.props.style.marginTop, undefined);
    assert.equal(nextArrow.props.style.top, -1.5);
    const nextLayer = layerOf(nextTree, nextTip, "my-messages-calendar-year");
    assert.equal(nextLayer.props.style.top, "100%");
    assert.equal(nextLayer.props.style.height, 0);
    assertRowTooltipInside(nextTip.props.style, 0, compact ? 2 : 4, compact ? 320 : 900);
  }
});

test("every month and year row card opens below the grid, clear of the dates and the controls below", async t => {
  const history = historyFor(daysResult({
    "2026-01-02": 2, "2026-01-04": 1, "2026-01-05": 1, "2026-01-13": 3, "2026-01-31": 4, [dayKey(0)]: 2,
  }, { firstDay: "2026-01-01", decisionDays: [{ day: "2026-01-02", count: 1 }] }),
  { [dayKey(0)]: dayResult([]) });

  // Real page widths: a compact 390-wide page leaves 352 px for a month row
  // (390 - 2*12 screen padding - 2*1 grid border - 2*6 grid padding) and 366 px
  // for the year grid; the wide 1280 layout's 320 px calendar column leaves 306 px
  // for a month row and gives the year grid 320 px.
  const monthCheck = async (compact, rowWidth) => {
    const { draw, cell, one, h } = fixture(t, { historyRpc: history, compact });
    draw();
    await flush();
    one(draw(), "my-messages-calendar-prev").props.onPress();
    one(draw(), "my-messages-calendar-prev").props.onPress();
    assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "January 2026");
    const rows = [
      { label: "Jan 4 Sun", column: 6, where: "first row, rightmost column", decision: false },
      { label: "Jan 5 Mon", column: 0, where: "leftmost column", decision: false },
      { label: "Jan 2 Fri", column: 4, where: "first row", decision: true },
      { label: "Jan 13 Tue", column: 1, where: "middle row", decision: false },
      { label: "Jan 31 Sat", column: 5, where: "last row", decision: false },
    ];
    for (const { label, column, where, decision } of rows) {
      cell(draw(), label).props.onHoverIn();
      const placed = layoutBox(draw, h, "my-messages-calendar-row", rowWidth);
      const grid = one(placed, "my-messages-calendar-grid");
      const tip = h.nodes(placed, node => node.props?.testID === "my-messages-calendar-tooltip")[0];
      const arrow = h.nodes(placed, node => node.props?.testID === "my-messages-calendar-tooltip-arrow")[0];
      assert.ok(tip && arrow, `${where}: a card and point are drawn`);
      const path = pathTo(placed, tip);
      const layer = path.find(node => node.props?.testID === "my-messages-calendar-tooltip-layer");
      assert.ok(layer, `${where}: the card opens in the layer below the grid`);
      assert.equal(path[path.length - 2], layer, `${where}: the card is a direct child of that layer`);
      assert.equal(pathTo(placed, layer).at(-2)?.props?.testID, "my-messages-calendar-grid",
        `${where}: the layer is a direct child of the grid`);
      assert.equal(layer.props.style.position, "absolute");
      assert.equal(layer.props.style.top, "100%", `${where}: the layer rests on the grid's bottom edge`);
      assert.equal(layer.props.style.bottom, undefined);
      assert.equal(layer.props.style.height, 0, `${where}: the layer costs no grid height`);
      assert.equal(layer.props.style.left, 6);
      assert.equal(layer.props.style.right, 6);
      assert.equal(layer.props.pointerEvents, "none", `${where}: presses pass through the layer`);
      assert.equal(tip.props.style.bottom, undefined, `${where}: the card does not sit inside the row`);
      assert.equal(tip.props.style.top, 1, `${where}: the card starts one pixel below the grid bottom`);
      assert.equal(tip.props.style.marginTop, undefined);
      assert.equal(tip.props.pointerEvents, "none", `${where}: presses pass through the card`);
      assertRowTooltipInside(tip.props.style, column, 7, rowWidth);
      assert.equal(arrow.props.style.bottom, undefined);
      assert.equal(arrow.props.style.top, -1.5, `${where}: the point's centre sits on the card's top edge`);
      assert.equal(arrow.props.pointerEvents, "none", `${where}: presses pass through the point`);
      assert.equal(arrow.props.style.zIndex > tip.props.style.zIndex, true,
        `${where}: the card's top border is the point's base`);
      assert.equal(/decision/.test(h.text(tip)), decision, `${where}: only a decision day names its decisions`);
      assert.equal(grid.props.style.zIndex, 1, `${where}: the open grid paints above the blocks after it`);
      assert.equal(one(placed, "my-messages-calendar-legend").props.style.zIndex, undefined,
        `${where}: the legend keeps its default layer`);
      const cellWidth = rowWidth / 7;
      assert.ok(Math.abs(arrow.props.style.left + 2.5 - (column + 0.5) * cellWidth) < 0.51,
        `${where}: the point is centred on column ${column}`);
      assert.equal(path.some(node => node.props?.testID === "my-messages-calendar-cell-wrap"), false,
        `${where}: no cell wrapper holds the card`);
      assert.equal(pathTo(placed, arrow).some(node => node.props?.testID === "my-messages-calendar-cell-wrap"), false,
        `${where}: no cell wrapper holds the point`);
      for (const row of h.nodes(placed, node => node.props?.testID === "my-messages-calendar-row")) {
        assert.equal(h.nodes(row, node => node.props?.testID === "my-messages-calendar-tooltip").length, 0,
          `${where}: no row holds the card`);
      }
      // The grid keeps its own padding, the same row height and no extra band.
      assert.equal(grid.props.style.padding, 6);
      assert.equal(grid.props.style.paddingTop, undefined);
      assert.equal(h.nodes(placed, node => node.props?.testID === "my-messages-calendar-bubble-clearance").length, 0);
      const cellNode = h.nodes(placed, node => node.props?.testID === "my-messages-calendar-cell")[0];
      assert.equal(cellNode.props.style.minHeight, compact ? 44 : 54);
      const childIDs = elementChildren(grid).map(node => node.props.testID);
      assert.equal(childIDs[0], "my-messages-calendar-weekdays");
      assert.equal(childIDs.length, 8, `${where}: weekday header, six rows and one card layer only`);
      assert.equal(childIDs[7], "my-messages-calendar-tooltip-layer");
    }
  };
  await monthCheck(true, 352);
  await monthCheck(false, 306);

  const yearCheck = async (compact, gridWidth) => {
    const columns = compact ? 2 : 4;
    const { draw, one, monthCell, h } = fixture(t, { historyRpc: history, compact });
    draw();
    await flush();
    one(draw(), "my-messages-calendar-title").props.onPress();
    const entries = [
      { label: "January 2026", index: 0, where: "first row, leftmost column" },
      { label: "April 2026", index: 3, where: "rightmost column" },
      { label: "August 2026", index: 7, where: "middle row" },
      { label: "September 2026", index: 8, where: "leftmost column" },
      { label: "December 2026", index: 11, where: "last row" },
    ];
    for (const { label, index, where } of entries) {
      const column = index % columns;
      monthCell(draw(), label).props.onHoverIn();
      const placed = layoutBox(draw, h, "my-messages-calendar-year", gridWidth);
      const grid = one(placed, "my-messages-calendar-year");
      const tip = h.nodes(placed, node => node.props?.testID === "my-messages-calendar-tooltip")[0];
      const arrow = h.nodes(placed, node => node.props?.testID === "my-messages-calendar-tooltip-arrow")[0];
      assert.ok(tip && arrow, `${where}: a year card and point are drawn`);
      const path = pathTo(placed, tip);
      const layer = path.find(node => node.props?.testID === "my-messages-calendar-tooltip-layer");
      assert.ok(layer, `${where}: the year card opens in the layer below the grid`);
      assert.equal(path[path.length - 2], layer, `${where}: the year card is a direct child of that layer`);
      assert.equal(pathTo(placed, layer).at(-2)?.props?.testID, "my-messages-calendar-year",
        `${where}: the year layer is a direct child of the grid`);
      assert.equal(layer.props.style.position, "absolute");
      assert.equal(layer.props.style.top, "100%");
      assert.equal(layer.props.style.bottom, undefined);
      assert.equal(layer.props.style.height, 0);
      assert.equal(layer.props.style.left, 0);
      assert.equal(layer.props.style.right, 0);
      assert.equal(layer.props.pointerEvents, "none");
      assert.equal(tip.props.style.bottom, undefined, `${where}: the year card leaves its month cell`);
      assert.equal(tip.props.style.top, 1);
      assert.equal(tip.props.style.marginTop, undefined);
      assert.equal(tip.props.pointerEvents, "none");
      assertRowTooltipInside(tip.props.style, column, columns, gridWidth);
      assert.equal(arrow.props.style.bottom, undefined);
      assert.equal(arrow.props.style.top, -1.5);
      assert.equal(arrow.props.pointerEvents, "none");
      assert.equal(arrow.props.style.zIndex > tip.props.style.zIndex, true);
      assert.equal(grid.props.style.zIndex, 1, `${where}: the open year grid paints above the blocks after it`);
      assert.equal(one(placed, "my-messages-calendar-legend").props.style.zIndex, undefined);
      const cellWidth = gridWidth / columns;
      assert.ok(Math.abs(arrow.props.style.left + 2.5 - (column + 0.5) * cellWidth) < 0.51,
        `${where}: the year point is centred on column ${column}`);
      assert.equal(path.some(node => node.props?.testID === "my-messages-calendar-year-wrap"), false,
        `${where}: no month wrapper holds the year card`);
      for (const wrap of h.nodes(placed, node => node.props?.testID === "my-messages-calendar-year-wrap")) {
        assert.equal(h.nodes(wrap, node => node.props?.testID === "my-messages-calendar-tooltip").length, 0,
          `${where}: no month cell holds the year card`);
      }
      assert.equal(grid.props.style.paddingTop, undefined, `${where}: the year grid keeps no top band`);
      const childIDs = elementChildren(grid).map(node => node.props.testID);
      assert.equal(childIDs.length, 13, `${where}: twelve months and one card layer only`);
      assert.equal(childIDs[12], "my-messages-calendar-tooltip-layer");
    }
  };
  await yearCheck(true, 366);
  await yearCheck(false, 320);
});

test("a first-row card opens below the grid, clear of every date on its row", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 1, [dayKey(0)]: 2 }, {
    firstDay: "2026-01-01",
    decisionDays: [{ day: "2026-01-02", count: 1 }],
  }), { "2026-01-02": dayResult([]), [dayKey(0)]: dayResult([]) });
  const firstRowDays = ["Jan 1 Thu", "Jan 2 Fri", "Jan 3 Sat", "Jan 4 Sun"];
  const { draw, cell, one, h } = fixture(t, { historyRpc: history, compact: true });
  draw();
  await flush();
  one(draw(), "my-messages-calendar-prev").props.onPress();
  one(draw(), "my-messages-calendar-prev").props.onPress();
  cell(draw(), "Jan 2 Fri").props.onHoverIn();
  const placed = layoutBox(draw, h, "my-messages-calendar-row", 282);
  const grid = one(placed, "my-messages-calendar-grid");
  const tip = h.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip")[0];
  const arrow = h.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip-arrow")[0];
  assert.equal(h.text(tip), "Jan 2 Fri · 1 message · 1 decision");
  // Every cell on the first row is still in the DOM, and the card is not inside any of them.
  for (const day of firstRowDays) assert.ok(cell(placed, day), `${day} stays on the first row`);
  const tipWrap = pathTo(placed, tip).find(node => node.props?.testID === "my-messages-calendar-cell-wrap");
  assert.equal(tipWrap, undefined, "the first-row card is not drawn inside a day cell");
  assert.equal(h.nodes(grid, node => node.props?.testID === "my-messages-calendar-tooltip").length, 1);
  // The layer rests on the grid's bottom padding edge and the card and point only go down
  // from it, while the dates end inside the grid's padding; nothing on the row is covered.
  const layer = pathTo(placed, tip).find(node => node.props?.testID === "my-messages-calendar-tooltip-layer");
  assert.ok(layer, "the first-row card has its own layer below the grid");
  assert.equal(layer.props.style.top, "100%");
  assert.equal(layer.props.style.height, 0);
  assert.ok(tip.props.style.top > 0 && arrow.props.style.top < 0 && arrow.props.style.bottom === undefined);
  assert.ok(grid.props.style.padding > 0);
  assert.equal(h.nodes(placed, node => node.props?.testID === "my-messages-calendar-bubble-clearance").length, 0);
});

test("a first-row decision bubble stays on one line at a large text scale and clears its row", async t => {
  const scaled = { ...BASE_PREFERENCES, textScale: 1.35 };
  const history = historyFor(daysResult({ "2026-03-01": 1 }, {
    firstDay: "2026-03-01",
    decisionDays: [{ day: "2026-03-01", count: 1 }],
  }), { "2026-03-01": dayResult([]) });
  const { draw, cell, h } = fixture(t, {
    historyRpc: history, compact: true, realTheme: true, themeColors: DARK_THEME, preferences: scaled,
  });
  draw();
  await flush();
  cell(draw(), "Mar 1 Sun").props.onHoverIn();
  const placed = layoutBox(draw, h, "my-messages-calendar-row", 282);
  const tip = h.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip")[0];
  const arrow = h.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip-arrow")[0];
  const text = h.nodes(tip, node => node.type === "Text")[0];
  const style = tip.props.style;
  assert.match(h.text(tip), /1 decision/);
  assert.equal(text.props.numberOfLines, 1, "a decision card is held to one line like every other card");
  const label = h.text(tip);
  const width = h.load("client/components/my-messages-calendar-views.tsx")
    .bubbleTextWidth(label, text.props.style.fontSize) + 2 * (style.paddingHorizontal + style.borderWidth);
  assert.ok(width > 282, `the fixture label (${width}px) really does not fit a 282px row on one line`);
  assert.equal(h.nodes(placed, node => node.props?.testID === "my-messages-calendar-bubble-clearance").length, 0,
    "no permanent band is kept above the first row");
  assert.equal(style.bottom, undefined);
  assert.equal(style.top, 1);
  assert.equal(arrow.props.style.bottom, undefined);
  assert.equal(arrow.props.style.top, -1.5);
  assert.ok(style.width <= 282 + 0.5, `the one-line card (${style.width}px) is held inside the 282px row`);
  const layer = pathTo(placed, tip).find(node => node.props?.testID === "my-messages-calendar-tooltip-layer");
  assert.ok(layer && layer.props.style.top === "100%" && layer.props.style.height === 0,
    "the large first-row card also opens in the layer below the grid");
});

test("rendered marks use the measured dot, outline, page seam and today weight", async t => {
  const zinc = {
    surface0: "#18181b", foreground: "#fafafa", foregroundMuted: "#a1a1aa",
    accent: "#e4e4e7", accentForeground: "#18181b", statusDanger: "#c44a4a",
  };
  const history = historyFor(daysResult({
    "2026-01-02": 1, "2026-02-02": 2, "2026-04-02": 3, "2026-05-02": 4,
    [dayKey(-3)]: 1, [dayKey(-2)]: 2, [dayKey(0)]: 30,
  }, { firstDay: "2026-01-02" }), { [dayKey(0)]: dayResult([]) });
  const { draw, one, cell, monthCell, h } = fixture(t, { historyRpc: history, realTheme: true, themeColors: zinc });
  draw();
  await flush();
  const tokens = h.load("client/components/theme-tokens.ts").buildThemeTokens(zinc, BASE_PREFERENCES);
  const views = h.load("client/components/my-messages-calendar-views.tsx");
  const page = paintedOn(tokens.surface0, "#ffffff");
  const today = cell(draw(), "Mar 15 Sun");
  const fill = h.nodes(today, node => node.props?.testID === "my-messages-calendar-cell-fill")[0];
  const painted = paintedOn(fill.props.style.backgroundColor, page);
  const expectedDot = views.todayMark(painted, tokens);
  const dot = h.nodes(today, node => node.props?.testID === "my-messages-calendar-today-dot")[0];
  assert.equal(dot.props.style.backgroundColor, expectedDot);
  assert.notEqual(expectedDot, tokens.foreground, "this fill must not take the foreground dot");
  assert.ok(contrastRatio(expectedDot, painted) >= 3);
  assert.equal(today.props.style.backgroundColor, page);
  assert.equal(h.nodes(today, node => node.type === "Text")[0].props.style.fontWeight, "600");
  assert.equal(h.nodes(cell(draw(), "Mar 14 Sat"), node => node.type === "Text")[0].props.style.fontWeight, "400");

  one(draw(), "my-messages-calendar-grid").props.onFocus();
  const focused = cell(draw(), "Mar 15 Sun");
  const ring = views.markerRing(painted, page, tokens);
  assert.equal(focused.props.style.outlineColor, ring.outer);
  assert.ok(contrastRatio(focused.props.style.outlineColor, page) >= 3);
  if (ring.inner) assert.ok(contrastRatio(ring.inner, painted) >= 3);
  else assert.ok(contrastRatio(focused.props.style.outlineColor, painted) >= 3);

  one(draw(), "my-messages-calendar-title").props.onPress();
  const year = draw();
  const march = monthCell(year, "March 2026");
  const monthFill = h.nodes(march, node => node.props?.testID === "my-messages-calendar-month-fill")[0];
  const monthPainted = paintedOn(monthFill.props.style.backgroundColor, page);
  const yearDot = h.nodes(march, node => node.props?.testID === "my-messages-calendar-today-dot")[0];
  const expectedYearDot = views.todayMark(monthPainted, tokens);
  assert.equal(yearDot.props.style.backgroundColor, expectedYearDot);
  assert.notEqual(expectedYearDot, tokens.foreground, "the open month must not take the foreground dot");
  one(year, "my-messages-calendar-year").props.onFocus();
  const marked = monthCell(draw(), "March 2026");
  const yearRing = views.markerRing(monthPainted, page, tokens);
  assert.equal(marked.props.style.outlineColor, yearRing.outer);
  assert.equal(h.nodes(marked, node => node.type === "Text")[0].props.style.fontWeight, "600");
});

test("another year does not wear the open month ring", async t => {
  const history = historyFor(daysResult({
    "2025-06-01": 1, [dayKey(0)]: 1,
  }, { firstDay: "2025-06-01" }), { [dayKey(0)]: dayResult([]) });
  const { draw, one, monthCell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  one(draw(), "my-messages-calendar-title").props.onPress();
  const year = draw();
  assert.equal(h.text(one(year, "my-messages-calendar-title")), "2026");
  assert.equal(h.nodes(monthCell(year, "March 2026"), node => node.props?.testID === "my-messages-calendar-month-fill").length, 1);
  one(year, "my-messages-calendar-prev").props.onPress();
  const previous = draw();
  assert.equal(h.text(one(previous, "my-messages-calendar-title")), "2025");
  assert.equal(h.nodes(previous, node => node.props?.testID === "my-messages-calendar-month-fill").length, 0);

  const openHistory = historyFor(daysResult({
    "2025-03-02": 1, [dayKey(0)]: 1,
  }, { firstDay: "2025-03-01" }), { [dayKey(0)]: dayResult([]) });
  const open = fixture(t, { historyRpc: openHistory });
  open.draw();
  await flush();
  open.one(open.draw(), "my-messages-calendar-title").props.onPress();
  open.one(open.draw(), "my-messages-calendar-prev").props.onPress();
  const selectable = open.monthCell(open.draw(), "March 2025");
  assert.equal(selectable.props.accessibilityState.disabled, false, "March 2025 is inside the record");
  assert.equal(open.h.nodes(selectable, node => node.props?.testID === "my-messages-calendar-month-fill").length, 0);
});

test("a pointer press does not flash the focus outline", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 2, [dayKey(-1)]: 2 }), { [dayKey(0)]: dayResult([]) });
  const { draw, cell, one, monthCell } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  const grid = () => one(draw(), "my-messages-calendar-grid");
  const outline = label => cell(draw(), label).props.style.outlineWidth;

  grid().props.onFocus();
  assert.equal(outline("Mar 15 Sun"), 2, "tabbing into the grid draws the outline");
  // The pointer down bubbles ahead of focus, so the draw after focus is already clear.
  grid().props.onPointerDown();
  grid().props.onFocus();
  assert.equal(outline("Mar 15 Sun"), 0, "a selectable cell does not flash");
  cell(draw(), "Mar 10 Tue").props.onPressIn();
  assert.equal(outline("Mar 15 Sun"), 0);
  grid().props.onKeyDown(keyEvent("ArrowLeft"));
  assert.equal(outline("Mar 14 Sat"), 2, "an arrow key after a press draws the outline");

  const disabled = cell(draw(), "Mar 20 Fri");
  assert.equal(disabled.props.accessibilityState.disabled, true);
  grid().props.onPointerDown();
  disabled.props.onFocus();
  grid().props.onFocus();
  assert.equal(outline("Mar 14 Sat"), 0, "a disabled cell leaves no outline");
  assert.equal(outline("Mar 20 Fri"), 0);

  grid().props.onPointerDown();
  grid().props.onFocus();
  assert.equal(outline("Mar 20 Fri"), 0, "a press on the grid chrome leaves no outline");

  const week = fixture(t, { historyRpc: history, compact: true });
  week.draw();
  await flush();
  week.one(week.draw(), "my-messages-calendar-expand").props.onPress();
  assert.ok(week.one(week.draw(), "my-messages-calendar-week"));
  const weekGrid = () => week.one(week.draw(), "my-messages-calendar-grid");
  weekGrid().props.onPointerDown();
  weekGrid().props.onFocus();
  assert.equal(week.cell(week.draw(), "Mar 15 Sun").props.style.outlineWidth, 0);
  weekGrid().props.onKeyDown(keyEvent("ArrowLeft"));
  assert.equal(week.cell(week.draw(), "Mar 14 Sat").props.style.outlineWidth, 2);

  one(draw(), "my-messages-calendar-title").props.onPress();
  const yearGrid = () => one(draw(), "my-messages-calendar-year");
  const yearOutline = label => monthCell(draw(), label).props.style.outlineWidth;
  yearGrid().props.onFocus();
  assert.equal(yearOutline("March 2026"), 2);
  yearGrid().props.onPointerDown();
  yearGrid().props.onFocus();
  assert.equal(yearOutline("March 2026"), 0, "a year cell does not flash");
  yearGrid().props.onKeyDown(keyEvent("ArrowLeft"));
  assert.equal(yearOutline("March 2026"), 2, "an arrow key draws the year outline");
  const future = monthCell(draw(), "December 2026");
  assert.equal(future.props.accessibilityState.disabled, true);
  yearGrid().props.onPointerDown();
  future.props.onFocus();
  yearGrid().props.onFocus();
  assert.equal(yearOutline("March 2026"), 0, "a disabled month leaves no outline");
  assert.equal(yearOutline("December 2026"), 0);
});

test("the grid keeps every pointer handler on the web view's forwarded list", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 2, [dayKey(-1)]: 2 }), { [dayKey(0)]: dayResult([]) });
  const { draw, one } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  // The web view copies a fixed list of pointer props onto the DOM node. A capture
  // suffix is not on that list, so such a handler never runs in the browser. This
  // test keeps the ring logic on names the DOM really receives.
  const forwarded = new Set([
    "onPointerDown", "onPointerUp", "onPointerCancel", "onPointerEnter", "onPointerLeave",
    "onPointerMove", "onPointerOver", "onPointerOut", "onLostPointerCapture",
  ]);
  const grids = [["month", one(draw(), "my-messages-calendar-grid")]];
  one(draw(), "my-messages-calendar-title").props.onPress();
  grids.push(["year", one(draw(), "my-messages-calendar-year")]);
  for (const [name, node] of grids) {
    const pointer = Object.keys(node.props).filter(key => /^onPointer|^onLostPointer/.test(key));
    assert.deepEqual(pointer.filter(key => !forwarded.has(key)), [],
      `the ${name} grid uses a pointer prop the web view drops`);
    assert.equal(pointer.includes("onPointerDown"), true, `the ${name} grid arms on the forwarded pointer down`);
    // A touch focuses its cell after pointer up, so a flag cleared there would flash.
    assert.equal(node.props.onPointerUp, undefined,
      `the ${name} grid must not clear the press flag on pointer up`);
    assert.equal(node.props.onPointerCancel, undefined);
  }
});

test("a touch tap that focuses after pointer up leaves no ring", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 2, [dayKey(-2)]: 1 }), { [dayKey(0)]: dayResult([]) });
  const { draw, cell, one } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  const grid = () => one(draw(), "my-messages-calendar-grid");
  const outline = label => cell(draw(), label).props.style.outlineWidth;

  // A touch sends pointer down, pointer up, then focus. Nothing on the way up may
  // clear the flag the down set, or this focus draws the ring.
  grid().props.onPointerDown();
  const tapped = cell(draw(), "Mar 13 Fri");
  tapped.props.onPressIn();
  // The browser sends pointer up before the cell takes focus; keep the real order.
  const pointerUp = grid().props.onPointerUp;
  if (typeof pointerUp === "function") pointerUp();
  tapped.props.onFocus();
  grid().props.onFocus();
  assert.equal(outline("Mar 13 Fri"), 0, "a tap does not leave the ring");

  // A press whose focus never lands still clears its flag, so the next focus is keyboard.
  grid().props.onPointerDown();
  grid().props.onBlur();
  grid().props.onFocus();
  assert.equal(outline("Mar 13 Fri"), 2, "tabbing back after a press draws the ring");
  grid().props.onKeyDown(keyEvent("ArrowRight"));
  assert.equal(outline("Mar 14 Sat"), 2);
});

test("year cells show a short month, keep the full label, and reserve the today mark", async t => {
  const history = historyFor(daysResult({
    "2026-01-02": 2, [dayKey(0)]: 1,
  }, { firstDay: "2026-01-02" }), { [dayKey(0)]: dayResult([]) });
  const shorts = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const full = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function slotStyle(h, node) {
    const mark = h.nodes(node, child => child.props?.testID === "my-messages-calendar-mark-slot")[0];
    assert.ok(mark, "the today mark keeps a slot when the dot is absent");
    return mark.props.style;
  }

  const { draw, cell, one, monthCell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  const today = cell(draw(), "Mar 15 Sun");
  const neighbour = cell(draw(), "Mar 14 Sat");
  assert.equal(slotStyle(h, today).height, slotStyle(h, neighbour).height);
  assert.equal(slotStyle(h, today).width, slotStyle(h, neighbour).width);
  assert.equal(h.nodes(today, node => node.props?.testID === "my-messages-calendar-today-dot").length, 1);
  assert.equal(h.nodes(neighbour, node => node.props?.testID === "my-messages-calendar-today-dot").length, 0);

  one(draw(), "my-messages-calendar-title").props.onPress();
  const year = draw();
  for (const [index, name] of full.entries()) {
    const node = monthCell(year, `${name} 2026`);
    assert.equal(h.text(node).split("\n")[0], shorts[index]);
    assert.equal(h.text(node).includes("2026"), false);
    assert.equal(String(node.props.accessibilityLabel).includes(`${name} 2026`), true);
  }
  const january = monthCell(year, "January 2026");
  const march = monthCell(year, "March 2026");
  january.props.onHoverIn();
  assert.equal(h.text(h.nodes(draw(), node => node.props.testID === "my-messages-calendar-tooltip")[0]),
    "January 2026 · 2 messages");
  assert.equal(slotStyle(h, march).height, slotStyle(h, january).height);
  assert.equal(slotStyle(h, march).width, slotStyle(h, january).width);
  assert.equal(h.nodes(march, node => node.props?.testID === "my-messages-calendar-today-dot").length, 1);
  assert.equal(h.nodes(january, node => node.props?.testID === "my-messages-calendar-today-dot").length, 0);

  for (const locale of ["zh-CN", "ja"]) {
    const local = fixture(t, { historyRpc: history, locale });
    local.draw();
    await flush();
    local.one(local.draw(), "my-messages-calendar-title").props.onPress();
    const node = local.monthCell(local.draw(), "2026年1月");
    assert.equal(local.h.text(node).split("\n")[0], "1月");
    assert.equal(local.h.text(node).includes("2026"), false);
    assert.equal(String(node.props.accessibilityLabel).startsWith("2026年1月"), true);
    node.props.onHoverIn();
    const tip = local.h.text(local.h.nodes(local.draw(), node => node.props.testID === "my-messages-calendar-tooltip")[0]);
    assert.equal(tip.startsWith("2026年1月"), true);
  }
});

test("day numbers stay on one fixed line whether or not the cell shows a count", async t => {
  const history = historyFor(daysResult({
    "2026-03-09": 2,
    [dayKey(0)]: 4,
  }, { firstDay: "2026-03-09" }), { [dayKey(0)]: dayResult([]) });

  function lineBox(h, node) {
    const body = h.nodes(node, child => child.props?.testID === "my-messages-calendar-day-body")[0];
    const number = h.nodes(node, child => child.props?.testID === "my-messages-calendar-day-number")[0];
    const count = h.nodes(node, child => child.props?.testID === "my-messages-calendar-day-count")[0];
    const mark = h.nodes(node, child => child.props?.testID === "my-messages-calendar-mark-slot")[0];
    assert.ok(body, "every day keeps a body");
    assert.ok(number, "every day keeps a date line");
    assert.ok(count, "every day keeps a count line, including a day with no messages");
    assert.ok(mark, "every day keeps the today mark slot");
    const kids = [].concat(body.props.children).filter(child => child && typeof child === "object");
    assert.deepEqual(kids.map(child => child.props.testID), [
      "my-messages-calendar-day-number",
      "my-messages-calendar-day-count",
      "my-messages-calendar-mark-slot",
    ]);
    const numberText = h.nodes(number, child => child.type === "Text")[0];
    assert.ok(number.props.style.height >= numberText.props.style.fontSize, "the date line is at least the font");
    assert.equal(number.props.style.height, count.props.style.height);
    assert.equal(numberText.props.style.lineHeight, number.props.style.height);
    const countText = h.nodes(count, child => child.type === "Text")[0];
    if (countText) assert.equal(countText.props.style.lineHeight, count.props.style.height);
    const style = node.props.style;
    const border = style.borderWidth || 0;
    const pad = style.paddingVertical ?? style.padding ?? 0;
    const room = style.minHeight - (border + pad) * 2;
    const gap = body.props.style.gap ?? 0;
    const stack = number.props.style.height + count.props.style.height + mark.props.style.height + gap * (kids.length - 1);
    const spare = room - stack;
    const origin = border + pad;
    let offset = origin;
    if (style.justifyContent === "center") offset = origin + spare / 2;
    else if (style.justifyContent === "flex-end") offset = origin + spare;
    assert.ok(stack <= room, `the date, count and mark (${stack}) must fit inside the cell (${room}) so the ring does not cover them`);
    assert.ok(offset >= origin, "the date starts inside the selection ring and seam");
    assert.ok(offset + stack <= origin + room + 1e-6, "the mark ends before the bottom seam");
    return {
      offset,
      markOffset: offset + number.props.style.height + gap + count.props.style.height + gap,
      minHeight: style.minHeight,
      numberText: h.text(number),
      countText: h.text(count),
      weight: numberText.props.style.fontWeight,
    };
  }

  function assertSameLine(h, cell, tree, labels, minHeight) {
    const nodes = labels.map(label => cell(tree, label));
    const boxes = nodes.map(node => lineBox(h, node));
    for (const box of boxes) {
      assert.equal(box.offset, boxes[0].offset, "date numbers share one offset inside the cell");
      assert.equal(box.markOffset, boxes[0].markOffset, "the today mark slot shares one offset");
      assert.equal(box.minHeight, minHeight);
    }
    return boxes;
  }

  const month = fixture(t, { historyRpc: history });
  month.draw();
  await flush();
  let tree = month.draw();
  const sameRow = ["Mar 9 Mon", "Mar 12 Thu", "Mar 15 Sun"];
  const rowOf = label => pathTo(tree, month.cell(tree, label))
    .find(node => node.props?.testID === "my-messages-calendar-row");
  assert.equal(rowOf("Mar 9 Mon"), rowOf("Mar 12 Thu"));
  assert.equal(rowOf("Mar 12 Thu"), rowOf("Mar 15 Sun"));
  let boxes = assertSameLine(month.h, month.cell, tree, [
    ...sameRow, "Mar 8 Sun", "Mar 16 Mon",
  ], 54);
  assert.deepEqual(boxes.map(box => box.numberText), ["9", "12", "15", "8", "16"]);
  assert.deepEqual(boxes.map(box => box.countText), ["2", "", "4", "", ""]);
  assert.deepEqual(boxes.map(box => box.weight), ["400", "400", "600", "400", "400"]);
  assert.equal(month.cell(tree, "Mar 15 Sun").props.style.borderWidth, 2);
  assert.equal(month.cell(tree, "Mar 12 Thu").props.style.borderWidth, 0);
  assert.equal(month.cell(tree, "Mar 16 Mon").props.accessibilityState.disabled, true);
  assert.equal(month.cell(tree, "Mar 8 Sun").props.accessibilityState.disabled, true);
  assert.equal(month.h.nodes(month.cell(tree, "Mar 15 Sun"), node => node.props?.testID === "my-messages-calendar-today-dot").length, 1);
  assert.equal(month.h.nodes(month.cell(tree, "Mar 12 Thu"), node => node.props?.testID === "my-messages-calendar-today-dot").length, 0);

  month.cell(tree, "Mar 12 Thu").props.onPress();
  await flush();
  tree = month.draw();
  boxes = assertSameLine(month.h, month.cell, tree, [
    "Mar 9 Mon", "Mar 12 Thu", "Mar 15 Sun", "Mar 16 Mon",
  ], 54);
  assert.equal(month.cell(tree, "Mar 12 Thu").props.style.borderWidth, 2, "the quiet selected cell still reserves the count line");
  assert.equal(boxes[1].countText, "");
  assert.equal(boxes[2].weight, "600");
  assert.equal(boxes[0].offset, boxes[1].offset);

  const week = fixture(t, { historyRpc: history, compact: true });
  week.draw();
  await flush();
  week.one(week.draw(), "my-messages-calendar-expand").props.onPress();
  assert.ok(week.one(week.draw(), "my-messages-calendar-week"));
  const weekTree = week.draw();
  const weekBoxes = assertSameLine(week.h, week.cell, weekTree, sameRow, 44);
  assert.deepEqual(weekBoxes.map(box => box.countText), ["2", "", "4"]);
  assert.equal(week.cell(weekTree, "Mar 15 Sun").props.style.minHeight, 44);

  month.one(tree, "my-messages-calendar-title").props.onPress();
  const year = month.draw();
  assert.equal(month.h.nodes(year, node => node.props?.testID === "my-messages-calendar-day-number").length, 0);
  assert.equal(month.h.nodes(month.monthCell(year, "March 2026"), node => node.props?.testID === "my-messages-calendar-day-count").length, 0);
});

test("the date line grows with the text scale", async t => {
  const preferences = { ...BASE_PREFERENCES, textScale: 1.35 };
  const history = historyFor(daysResult({ [dayKey(0)]: 4, [dayKey(-1)]: 2 }), { [dayKey(0)]: dayResult([]) });
  const { draw, cell, h } = fixture(t, {
    historyRpc: history, realTheme: true, themeColors: DARK_THEME, preferences,
  });
  draw();
  await flush();
  const tokens = h.load("client/components/theme-tokens.ts").buildThemeTokens(DARK_THEME, preferences);
  assert.equal(tokens.textScale, 1.35);
  assert.equal(tokens.fs(14), 19);
  const line = (node, id) => h.nodes(node, child => child.props?.testID === id)[0];
  for (const label of ["Mar 15 Sun", "Mar 14 Sat"]) {
    const node = cell(draw(), label);
    const number = line(node, "my-messages-calendar-day-number");
    const count = line(node, "my-messages-calendar-day-count");
    assert.equal(number.props.style.height, tokens.fs(14), `${label} date line follows the text scale`);
    assert.equal(number.props.style.height > 14, true, `${label} date line is not the fixed authored size`);
    assert.equal(count.props.style.height, tokens.fs(14));
    const text = h.nodes(number, child => child.type === "Text")[0];
    assert.equal(text.props.style.fontSize, tokens.fs(11));
    assert.equal(text.props.style.lineHeight, tokens.fs(14));
  }
});

const LIGHT_THEME = {
  surface0: "#ffffff", foreground: "#101418", foregroundMuted: "#57606a",
  accent: "#2563eb", accentForeground: "#ffffff", statusDanger: "#b42318",
};

/** Read a colour the themes write: hex, rgb() or rgba(). */
function readCssColor(color) {
  const text = String(color ?? "").trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
  if (hex) {
    const body = hex[1].length === 3 ? [...hex[1]].map(char => char + char).join("") : hex[1];
    return {
      r: parseInt(body.slice(0, 2), 16), g: parseInt(body.slice(2, 4), 16), b: parseInt(body.slice(4, 6), 16), a: 1,
    };
  }
  const parts = /^rgba?\(([^)]+)\)$/i.exec(text);
  if (!parts) return null;
  const channels = parts[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  if (channels.length < 3 || channels.slice(0, 3).some(Number.isNaN)) return null;
  return { r: channels[0], g: channels[1], b: channels[2], a: channels[3] ?? 1 };
}

function relativeLuminance(color) {
  const rgba = readCssColor(color);
  assert.ok(rgba, `unreadable colour ${color}`);
  const linear = value => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(rgba.r) + 0.7152 * linear(rgba.g) + 0.0722 * linear(rgba.b);
}

function contrastRatio(first, second) {
  const a = relativeLuminance(first), b = relativeLuminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** A translucent fill would show the grid through the card, so alpha must be one. */
function alphaOf(color) {
  const rgba = readCssColor(color);
  assert.ok(rgba, `unreadable colour ${color}`);
  return rgba.a;
}

test("the bubble is an opaque card a full step darker than the page, in both themes", t => {
  const web = createToolHarness("web", { themeTokens: true });
  t.after(() => web.dispose());
  const { buildThemeTokens } = web.load("client/components/theme-tokens.ts");
  const dark = buildThemeTokens(DARK_THEME, BASE_PREFERENCES);
  const light = buildThemeTokens(LIGHT_THEME, BASE_PREFERENCES);
  const midtone = buildThemeTokens({ ...DARK_THEME, surface0: "#6f6f6f" }, BASE_PREFERENCES);

  for (const [name, tokens] of [["dark", dark], ["light", light], ["midtone", midtone]]) {
    assert.equal(alphaOf(tokens.bubbleSurface), 1, `${name} bubble fill is opaque`);
    assert.ok(contrastRatio(tokens.bubbleText, tokens.bubbleSurface) >= 4.5,
      `${name} ink on the bubble reads at ${contrastRatio(tokens.bubbleText, tokens.bubbleSurface).toFixed(2)} to 1`);
    const border = readCssColor(tokens.bubbleBorder);
    assert.ok(border && border.a > 0 && border.a < 1, `${name} bubble border is a hairline, not a block`);
    assert.ok(contrastRatio(tokens.bubbleBorder, tokens.bubbleSurface) > 1.1,
      `${name} bubble border is visible on the card`);
  }
  // Dark: the card sits below the page it covers. Light: plain white with dark ink.
  assert.ok(relativeLuminance(dark.bubbleSurface) < relativeLuminance(dark.surface0),
    "dark bubble is darker than the page");
  assert.ok(relativeLuminance(dark.surface0) - relativeLuminance(dark.bubbleSurface) > 0.002,
    "dark bubble is a visible step, not a rounding difference");
  assert.equal(light.bubbleSurface, "#ffffff");
  assert.ok(relativeLuminance(light.bubbleText) < 0.1, "light bubble uses dark ink");
  // Web gets the single box-shadow property; native keeps the four-part form.
  assert.match(String(dark.bubbleShadow.boxShadow), /^0 6px 16px rgba\(0, 0, 0, 0\.\d+\)$/);
  const native = createToolHarness("ios", { themeTokens: true });
  t.after(() => native.dispose());
  const nativeDark = native.load("client/components/theme-tokens.ts").buildThemeTokens(DARK_THEME, BASE_PREFERENCES);
  assert.equal(nativeDark.bubbleShadow.boxShadow, undefined);
  assert.ok(nativeDark.bubbleShadow.shadowOpacity > 0 && nativeDark.bubbleShadow.shadowRadius > 0);
  assert.ok(nativeDark.bubbleShadow.elevation > 0);
});

test("the bubble is sized to its label so the date stays on one line", async t => {
  const history = historyFor(daysResult({ [dayKey(-1)]: 128, [dayKey(0)]: 1 }), { [dayKey(0)]: dayResult([]) });
  const { draw, cell, h } = fixture(t, { historyRpc: history, realTheme: true, themeColors: DARK_THEME });
  draw();
  await flush();
  const { bubbleTextWidth } = h.load("client/components/my-messages-calendar-views.tsx");
  const tokens = h.load("client/components/theme-tokens.ts").buildThemeTokens(DARK_THEME, BASE_PREFERENCES);
  const chrome = 2 * (10 + 1);
  const tipOf = tree => h.nodes(tree, node => node.props?.testID === "my-messages-calendar-tooltip")[0];

  cell(draw(), "Mar 14 Sat").props.onHoverIn();
  const wide = layoutBox(draw, h, "my-messages-calendar-row", 900);
  const tip = tipOf(wide);
  const label = h.text(tip);
  assert.equal(label, "Mar 14 Sat · 128 messages");
  const text = h.nodes(tip, node => node.type === "Text")[0];
  const wanted = Math.max(96, bubbleTextWidth(label, tokens.fs(12)) + chrome);
  assert.equal(tip.props.style.width, wanted, "the card is exactly its label plus its padding");
  assert.ok(tip.props.style.width > 170, "the old fixed 170 would have wrapped this date");
  assert.ok(tip.props.style.width <= 420, "the card stays under the guard width");
  assert.equal(text.props.style.fontSize, tokens.fs(12), "the bubble is one size larger than before");
  assert.equal(text.props.numberOfLines, 1, "the bubble never wraps");
  assert.ok(bubbleTextWidth(label, tokens.fs(12)) >= 155,
    "the measured label is at least as wide as the browser paints this date");

  // On a narrow row the label shortens to what fits instead of being clamped and clipped.
  const narrow = layoutBox(draw, h, "my-messages-calendar-row", 160);
  const small = tipOf(narrow);
  const smallLabel = h.text(small);
  assert.equal(smallLabel, "Mar 14 · 128");
  assert.ok(bubbleTextWidth(smallLabel, tokens.fs(12)) + chrome <= small.props.style.width,
    "the whole label fits the card");
  assert.ok(small.props.style.width < 160, "the card is its label, not the whole row");
  assertRowTooltipInside(small.props.style, 5, 7, 160);

  // A larger text scale grows the card with the text instead of wrapping it.
  const scaled = { ...BASE_PREFERENCES, textScale: 1.35 };
  const zoom = fixture(t, {
    historyRpc: history, realTheme: true, themeColors: DARK_THEME, preferences: scaled,
  });
  zoom.draw();
  await flush();
  const zoomTokens = zoom.h.load("client/components/theme-tokens.ts").buildThemeTokens(DARK_THEME, scaled);
  zoom.cell(zoom.draw(), "Mar 14 Sat").props.onHoverIn();
  const zoomTip = zoom.h.nodes(layoutBox(zoom.draw, zoom.h, "my-messages-calendar-row", 900),
    node => node.props?.testID === "my-messages-calendar-tooltip")[0];
  assert.equal(zoom.h.text(zoomTip), label);
  assert.equal(zoomTip.props.style.width, Math.max(96, bubbleTextWidth(label, zoomTokens.fs(12)) + chrome));
  assert.ok(zoomTip.props.style.width > tip.props.style.width, "the card follows the text scale");
});

test("the bubble's point stays on its own cell after the card is clamped at an edge", async t => {
  const history = historyFor(daysResult({ [dayKey(-6)]: 128, [dayKey(0)]: 1 }), { [dayKey(0)]: dayResult([]) });
  const { draw, cell, h } = fixture(t, { historyRpc: history, realTheme: true, themeColors: DARK_THEME });
  draw();
  await flush();
  const tipOf = tree => h.nodes(tree, node => node.props?.testID === "my-messages-calendar-tooltip")[0];
  const arrowOf = tree => h.nodes(tree, node => node.props?.testID === "my-messages-calendar-tooltip-arrow")[0];
  const cellWidth = 320 / 7;

  for (const [label, column] of [["Mar 9 Mon", 0], ["Mar 15 Sun", 6]]) {
    cell(draw(), label).props.onHoverIn();
    const placed = layoutBox(draw, h, "my-messages-calendar-row", 320);
    const tip = tipOf(placed);
    const arrow = arrowOf(placed);
    assert.ok(arrow, `${label} draws a point under the card`);
    const style = arrow.props.style;
    assert.equal(style.position, "absolute");
    assert.equal(style.top, -1.5, "the point's centre sits on the card's top edge");
    assert.equal(style.bottom, undefined);
    assert.equal(style.left, column * cellWidth + cellWidth / 2 - 2.5,
      "the point is centred on the cell, not on the card");
    assert.equal(style.marginLeft, undefined);
    assert.equal(style.width, 5);
    assert.equal(style.height, 5);
    assert.deepEqual(style.transform, [{ rotate: "45deg" }]);
    assert.equal(style.borderLeftWidth, 1, "the point closes on the side that faces the reader");
    assert.equal(style.borderTopWidth, 1);
    assert.equal(style.borderRightWidth, undefined);
    assert.equal(style.borderBottomWidth, undefined);
    assert.ok(style.zIndex > tip.props.style.zIndex, "the point paints above the card it joins");
    assert.equal(style.backgroundColor, tip.props.style.backgroundColor);
    assert.equal(style.borderColor, tip.props.style.borderColor);
    // Sibling of the card in the grid layer: the point follows the cell, not the card.
    const layer = pathTo(placed, arrow).find(node => node.props?.testID === "my-messages-calendar-tooltip-layer");
    assert.ok(layer);
    assert.ok(pathTo(placed, tip).includes(layer), `${label} card and point share the grid layer`);
    assert.equal(pathTo(placed, arrow).some(node => node.props?.testID === "my-messages-calendar-cell-wrap"), false,
      `${label} point is not drawn inside a day cell`);

    // The card is clamped inward at the edge; its own span still covers the cell centre,
    // which is where the point sits, so the point stays attached to the card.
    assertRowTooltipInside(tip.props.style, column, 7, 320);
    const centre = (column + 0.5) * cellWidth;
    assert.ok(tip.props.style.left <= centre + 0.51 && centre <= tip.props.style.left + tip.props.style.width + 0.51,
      `${label} point at ${centre} touches the card from ${tip.props.style.left} to ${tip.props.style.left + tip.props.style.width}`);
  }

  // The year view draws the same card and point over a month cell in a later row.
  const year = fixture(t, { historyRpc: history, realTheme: true, themeColors: DARK_THEME });
  year.draw();
  await flush();
  year.one(year.draw(), "my-messages-calendar-title").props.onPress();
  year.monthCell(year.draw(), "June 2026").props.onHoverIn();
  const yearPlaced = layoutBox(year.draw, year.h, "my-messages-calendar-year", 320);
  const yearTip = year.h.nodes(yearPlaced, node => node.props?.testID === "my-messages-calendar-tooltip")[0];
  const yearArrow = year.h.nodes(yearPlaced, node => node.props?.testID === "my-messages-calendar-tooltip-arrow")[0];
  assert.ok(yearArrow, "the year bubble has a point too");
  assert.equal(yearArrow.props.style.top, -1.5);
  const yearCellWidth = 320 / 4;
  assert.ok(Math.abs(yearArrow.props.style.left - (1 * yearCellWidth + yearCellWidth / 2 - 2.5)) < 0.51,
    "the point stays centred on the month cell in its own row");
  assertRowTooltipInside(yearTip.props.style, 1, 4, 320);
  const yearCentre = 1.5 * yearCellWidth;
  assert.ok(yearTip.props.style.left <= yearCentre + 0.51 && yearCentre <= yearTip.props.style.left + yearTip.props.style.width + 0.51);
});

test("crossing local midnight moves today, the today dot and the Today button", async t => {
  let now = new Date(2026, 11, 19, 23, 50).getTime();
  const history = historyFor(daysResult({ "2026-12-19": 1, "2026-12-20": 2 }), {});
  const { draw, one, cell, h, timers } = fixture(t, { historyRpc: history, clock: () => now });
  draw();
  await flush();
  let tree = draw();
  assert.equal(dotsAt(h, cell, tree, "Dec 19 Sat"), 1, "the today dot starts on the 19th");
  assert.equal(dotsAt(h, cell, tree, "Dec 20 Sun"), 0);

  now = new Date(2026, 11, 20, 0, 10).getTime();
  fireNextTimer(timers);
  await flush();
  tree = draw();
  assert.equal(dotsAt(h, cell, tree, "Dec 19 Sat"), 0, "the old day loses its today dot");
  assert.equal(dotsAt(h, cell, tree, "Dec 20 Sun"), 1, "the new day wears the today dot");

  one(tree, "my-messages-calendar-today").props.onPress();
  await flush();
  tree = draw();
  assert.equal(h.text(one(tree, "my-messages-screen-summary")), "Today · Dec 20 Sun");
  const dayCalls = history.calls.filter(([kind]) => kind === "day");
  assert.equal(dayCalls.at(-1)[1].day, "2026-12-20", "the Today button lands on the new day");
});

test("the calendar arms one midnight timer and its reads arm none", async t => {
  const now = new Date(2026, 11, 19, 23, 50).getTime();
  const history = historyFor(daysResult({ "2026-12-01": 1, "2026-12-19": 2, "2026-12-20": 1 }), {});
  const { draw, one, cell, h, timers } = fixture(t, { historyRpc: history, clock: () => now });
  const { startOfNextLocalDay } = h.load("shared/local-day.ts");
  draw();
  await flush();
  const tree = draw();
  assert.equal(timers.pending.size, 1, "mounting arms exactly one timer");
  const [armed] = [...timers.pending.values()];
  assert.equal(armed.ms, startOfNextLocalDay(now) - now + 50);

  one(tree, "my-messages-calendar-prev").props.onPress();
  draw();
  await flush();
  one(draw(), "my-messages-calendar-next").props.onPress();
  draw();
  await flush();
  cell(draw(), "Dec 10 Thu").props.onPress();
  await flush();
  one(draw(), "my-messages-calendar-title").props.onPress();
  draw();
  await flush();
  one(draw(), "my-messages-calendar-title").props.onPress();
  draw();
  await flush();

  assert.equal(timers.pending.size, 1, "navigation and reads arm no extra timer");
  assert.equal([...timers.pending.values()][0].ms, armed.ms, "the midnight timer is the same one");
});

test("an open week follows the new day across midnight only while it is the current week", async t => {
  let now = new Date(2026, 11, 19, 23, 50).getTime();
  const history = historyFor(daysResult({
    "2026-12-14": 1, "2026-12-19": 2, "2026-12-20": 1, "2026-12-21": 1, "2026-12-22": 1,
  }), {});
  const { draw, one, cell, h, timers } = fixture(t, { historyRpc: history, clock: () => now });
  draw();
  await flush();
  one(draw(), "my-messages-week-toggle").props.onPress();
  await flush();
  let tree = draw();
  assert.equal(h.text(one(tree, "my-messages-week-range")), "Dec 14–20");

  // Saturday into Sunday is still the same week: the dot moves, the week label does not.
  now = new Date(2026, 11, 20, 0, 10).getTime();
  fireNextTimer(timers);
  await flush();
  draw();
  tree = draw();
  assert.equal(h.text(one(tree, "my-messages-week-range")), "Dec 14–20");
  assert.equal(dotsAt(h, cell, tree, "Dec 20 Sun"), 1);
  assert.equal(dotsAt(h, cell, tree, "Dec 19 Sat"), 0);

  // Sunday into Monday is a new week while the reader is on the current week.
  now = new Date(2026, 11, 21, 0, 10).getTime();
  fireNextTimer(timers);
  await flush();
  draw();
  tree = draw();
  assert.equal(h.text(one(tree, "my-messages-week-range")), "Dec 21–27");

  // A week the reader stepped back to is theirs: the next midnight leaves it alone.
  one(tree, "my-messages-week-prev").props.onPress();
  tree = draw();
  assert.equal(h.text(one(tree, "my-messages-week-range")), "Dec 14–20");
  now = new Date(2026, 11, 22, 0, 10).getTime();
  fireNextTimer(timers);
  await flush();
  tree = draw();
  assert.equal(h.text(one(tree, "my-messages-week-range")), "Dec 14–20");
});

test("waking after a long sleep lands on the new day and re-arms for the next midnight", async t => {
  let now = new Date(2026, 11, 19, 23, 50).getTime();
  const history = historyFor(daysResult({ "2026-12-19": 1 }), {});
  const { draw, cell, h, timers } = fixture(t, { historyRpc: history, clock: () => now });
  draw();
  await flush();
  const { startOfNextLocalDay } = h.load("shared/local-day.ts");

  now = new Date(2026, 11, 21, 9, 0).getTime();
  fireNextTimer(timers);
  await flush();
  assert.equal(dotsAt(h, cell, draw(), "Dec 21 Mon"), 1, "a late timer still lands on the new day");
  assert.equal(dotsAt(h, cell, draw(), "Dec 19 Sat"), 0);
  assert.equal(timers.pending.size, 1, "it re-arms for the following midnight");
  const armed = [...timers.pending.values()][0].ms;
  assert.ok(armed > 0 && armed <= 24 * 60 * 60 * 1000, `the next wake is within a day: ${armed}`);
  assert.equal(armed, startOfNextLocalDay(now) - now + 50);
});

test("becoming visible after midnight recomputes today", async t => {
  let now = new Date(2026, 11, 19, 23, 50).getTime();
  const listeners = new Map();
  const doc = {
    visibilityState: "hidden",
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type, handler) { if (listeners.get(type) === handler) listeners.delete(type); },
  };
  const prior = globalThis.document;
  globalThis.document = doc;
  t.after(() => {
    if (prior === undefined) delete globalThis.document;
    else globalThis.document = prior;
  });
  const history = historyFor(daysResult({ "2026-12-19": 1, "2026-12-20": 2 }), {});
  const { draw, cell, h, timers } = fixture(t, { historyRpc: history, clock: () => now });
  const { startOfNextLocalDay } = h.load("shared/local-day.ts");
  draw();
  await flush();
  assert.equal(dotsAt(h, cell, draw(), "Dec 19 Sat"), 1);
  assert.ok(listeners.has("visibilitychange"), "the screen listens for visibility changes");
  const first = [...timers.pending.entries()][0];
  const firstDelay = first[1].ms;

  now = new Date(2026, 11, 20, 0, 10).getTime();
  doc.visibilityState = "hidden";
  listeners.get("visibilitychange")();
  assert.equal(timers.pending.size, 1);
  assert.ok(timers.pending.has(first[0]), "a hidden page leaves the armed timer in place");
  assert.equal([...timers.pending.values()][0].ms, firstDelay, "a hidden page does not re-arm");

  doc.visibilityState = "visible";
  listeners.get("visibilitychange")();
  await flush();
  assert.equal(timers.pending.size, 1, "the old timer is replaced, not doubled");
  assert.equal(timers.pending.has(first[0]), false, "becoming visible clears the old timer");
  assert.equal([...timers.pending.values()][0].ms, startOfNextLocalDay(now) - now + 50);
  assert.equal(dotsAt(h, cell, draw(), "Dec 20 Sun"), 1, "becoming visible recomputes today");
  assert.equal(dotsAt(h, cell, draw(), "Dec 19 Sat"), 0);
});

test("the card closes when the pointer leaves, focus leaves the grid or the month changes", async t => {
  const history = historyFor(daysResult({
    "2026-01-02": 1, "2026-01-13": 2, "2026-03-13": 1, [dayKey(0)]: 1,
  }, { firstDay: "2026-01-01" }), { [dayKey(0)]: dayResult([]) });
  const { draw, cell, one, monthCell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  const tip = tree => h.nodes(tree, node => node.props.testID === "my-messages-calendar-tooltip")[0];
  assert.equal(tip(draw()), undefined, "no card before a hover");

  cell(draw(), "Mar 13 Fri").props.onHoverIn();
  assert.equal(h.text(tip(draw())), "Mar 13 Fri · 1 message");
  cell(draw(), "Mar 13 Fri").props.onHoverOut();
  assert.equal(tip(draw()), undefined, "leaving the date closes the card");

  // A month change drops a hover that belonged to the month just left.
  cell(draw(), "Mar 13 Fri").props.onHoverIn();
  assert.ok(tip(draw()));
  one(draw(), "my-messages-calendar-prev").props.onPress();
  assert.equal(h.text(one(draw(), "my-messages-calendar-title")), "February 2026");
  assert.equal(tip(draw()), undefined, "changing the month closes the card");

  // Keyboard focus shows the card; blur clears it.
  const grid = () => one(draw(), "my-messages-calendar-grid");
  grid().props.onFocus();
  assert.ok(tip(draw()), "focusing the grid shows the focused day's card");
  grid().props.onBlur();
  assert.equal(tip(draw()), undefined, "blurring the grid closes the card");

  // Year view: hover shows the card, hover out and blur close it.
  one(draw(), "my-messages-calendar-title").props.onPress();
  monthCell(draw(), "May 2026").props.onHoverIn();
  assert.equal(h.text(tip(draw())), "May 2026 · 0 messages");
  monthCell(draw(), "May 2026").props.onHoverOut();
  assert.equal(tip(draw()), undefined, "leaving the month cell closes the year card");
  const yearGrid = () => one(draw(), "my-messages-calendar-year");
  yearGrid().props.onFocus();
  assert.ok(tip(draw()), "focusing the year grid shows the focused month's card");
  yearGrid().props.onBlur();
  assert.equal(tip(draw()), undefined, "blurring the year grid closes the card");
});

test("every text size keeps the card above the first control and the open grid above the blocks after it", async t => {
  const history = historyFor(daysResult({ "2026-01-02": 2, "2026-01-13": 3, [dayKey(0)]: 2 }, { firstDay: "2026-01-01" }),
    { [dayKey(0)]: dayResult([]) });
  for (const textScale of [0.9, 1, 1.15, 1.3]) {
    const preferences = { ...BASE_PREFERENCES, textScale };
    const { draw, cell, one, monthCell, h } = fixture(t, {
      historyRpc: history, compact: true, realTheme: true, themeColors: DARK_THEME, preferences,
    });
    draw();
    await flush();
    const tokens = h.load("client/components/theme-tokens.ts").buildThemeTokens(DARK_THEME, preferences);
    // The default-size legend line measured 16 px on the real page; it scales with fs(11).
    const legendLine = 16 * tokens.fs(11) / 11;
    const budget = 8 + legendLine + 8;
    one(draw(), "my-messages-calendar-prev").props.onPress();
    one(draw(), "my-messages-calendar-prev").props.onPress();
    cell(draw(), "Jan 2 Fri").props.onHoverIn();
    const placed = layoutBox(draw, h, "my-messages-calendar-row", 352);
    const tip = h.nodes(placed, node => node.props.testID === "my-messages-calendar-tooltip")[0];
    const text = h.nodes(tip, node => node.type === "Text")[0];
    const cardHeight = text.props.style.lineHeight + tip.props.style.paddingVertical * 2
      + tip.props.style.borderWidth * 2;
    assert.equal(text.props.style.fontSize, tokens.fs(12), `scale ${textScale}: the card text follows the setting`);
    assert.ok(tip.props.style.top + cardHeight <= budget + 0.01,
      `scale ${textScale}: card foot ${tip.props.style.top + cardHeight} fits ${budget} before the button`);
    assert.equal(one(placed, "my-messages-calendar-grid").props.style.zIndex, 1,
      `scale ${textScale}: the open month grid lifts above the blocks after it`);
    const tipAbove = 5 / Math.SQRT2 - tip.props.style.top;
    assert.ok(tipAbove < 3, `scale ${textScale}: the point tip ${tipAbove} clears the 3 px cell wrapper padding`);

    cell(draw(), "Jan 2 Fri").props.onHoverOut();
    assert.equal(one(draw(), "my-messages-calendar-grid").props.style.zIndex, undefined,
      `scale ${textScale}: closing restores the month grid`);
    one(draw(), "my-messages-calendar-title").props.onPress();
    monthCell(draw(), "April 2026").props.onHoverIn();
    const yearPlaced = layoutBox(draw, h, "my-messages-calendar-year", 366);
    const yearTip = h.nodes(yearPlaced, node => node.props.testID === "my-messages-calendar-tooltip")[0];
    const yearText = h.nodes(yearTip, node => node.type === "Text")[0];
    const yearHeight = yearText.props.style.lineHeight + yearTip.props.style.paddingVertical * 2
      + yearTip.props.style.borderWidth * 2;
    assert.ok(yearTip.props.style.top + yearHeight <= budget + 0.01,
      `scale ${textScale}: year card foot ${yearTip.props.style.top + yearHeight} fits ${budget}`);
    assert.equal(one(yearPlaced, "my-messages-calendar-year").props.style.zIndex, 1,
      `scale ${textScale}: the open year grid lifts above the blocks after it`);
    monthCell(yearPlaced, "April 2026").props.onHoverOut();
    assert.equal(one(draw(), "my-messages-calendar-year").props.style.zIndex, undefined,
      `scale ${textScale}: closing restores the year grid`);
  }

  // The collapsed week strip's wrapper lifts with its open card, so the grid inside escapes.
  const week = fixture(t, { historyRpc: history, compact: true, realTheme: true, themeColors: DARK_THEME });
  week.draw();
  await flush();
  week.one(week.draw(), "my-messages-calendar-expand").props.onPress();
  assert.ok(week.one(week.draw(), "my-messages-calendar-week"));
  week.cell(week.draw(), "Mar 15 Sun").props.onHoverIn();
  await flush();
  week.draw();
  await flush();
  let weekTree = week.draw();
  assert.equal(week.one(weekTree, "my-messages-calendar-week").props.style.zIndex, 1,
    "the week wrapper lifts with its open card");
  assert.equal(week.one(weekTree, "my-messages-calendar-grid").props.style.zIndex, 1);
  assert.equal(week.one(weekTree, "my-messages-calendar-legend").props.style.zIndex, undefined);
  week.cell(week.draw(), "Mar 15 Sun").props.onHoverOut();
  await flush();
  week.draw();
  await flush();
  weekTree = week.draw();
  assert.equal(week.one(weekTree, "my-messages-calendar-week").props.style.zIndex, undefined,
    "closing restores the week wrapper");
  assert.equal(week.one(weekTree, "my-messages-calendar-grid").props.style.zIndex, undefined);
});

test("wide: the calendar, legend and month summary travel in one left scroll pane", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 3 }), { [dayKey(0)]: dayResult([]) });
  const { draw, one, cell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  const tree = draw();
  const scroll = one(tree, "my-messages-calendar-left-scroll");
  assert.ok(scroll, "the wide left column has one vertical pane");
  assert.equal(scroll.type, "ScrollView");
  assert.notEqual(scroll.props.horizontal, true, "the pane scrolls vertically only");
  const inside = testIDsWithin(h, scroll);
  const grid = inside.indexOf("my-messages-calendar-grid");
  const legend = inside.indexOf("my-messages-calendar-legend");
  const panel = inside.indexOf("my-messages-calendar-month-panel");
  assert.ok(grid >= 0, "the month grid is inside the pane");
  assert.ok(legend >= 0, "the legend is inside the pane");
  assert.ok(panel >= 0, "the month summary is inside the pane");
  assert.ok(grid < legend && legend < panel, "grid, legend and summary keep their order");
  assert.equal(inside.includes("my-messages-screen-list"), false, "the day list stays beside the pane");

  const scrollPath = pathTo(tree, scroll);
  const leftColumn = scrollPath[scrollPath.length - 2];
  const leftStyles = [leftColumn.props.style].flat().filter(Boolean);
  assert.ok(leftStyles.some(style => style.width === 320), "the left column is 320 px wide");
  assert.ok(leftStyles.every(style => style.gap === undefined), "spacing lives only in the pane content");
  const content = [scroll.props.contentContainerStyle].flat().filter(Boolean);
  assert.ok(content.some(style => style.gap === 6), "the blocks keep their 6 px spacing");
  assert.ok(content.some(style => style.paddingBottom === 16), "the summary keeps its 16 px bottom padding");
  assert.equal(one(tree, "my-messages-calendar-list-column").props.style.minHeight, 200);

  // The open card still layers over the legend, and the pane does not clip it sideways.
  cell(draw(), "Mar 15 Sun").props.onHoverIn();
  layoutBox(draw, h, "my-messages-calendar-row", 306);
  const open = draw();
  const openScroll = one(open, "my-messages-calendar-left-scroll");
  assert.ok(testIDsWithin(h, openScroll).includes("my-messages-calendar-tooltip"), "the card scrolls with its grid");
  assert.equal(one(open, "my-messages-calendar-grid").props.style.zIndex, 1, "the open grid paints above the legend");
  assert.equal(one(open, "my-messages-calendar-legend").props.style.zIndex, undefined);
  const tip = one(open, "my-messages-calendar-tooltip");
  assert.ok(tip.props.style.left >= 0 && tip.props.style.left + tip.props.style.width <= 306 + 0.51,
    "the pane does not clip the card sideways");
});

test("wide: the year view calendar also lives in the left scroll pane", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 2 }), { [dayKey(0)]: dayResult([]) });
  const { draw, one, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  one(draw(), "my-messages-calendar-title").props.onPress();
  const tree = draw();
  const scroll = one(tree, "my-messages-calendar-left-scroll");
  assert.ok(scroll, "the year view keeps its vertical pane");
  const inside = testIDsWithin(h, scroll);
  assert.ok(inside.includes("my-messages-calendar-year"), "the year grid is inside the pane");
  assert.ok(inside.includes("my-messages-calendar-legend"), "the year legend is inside the pane");
  assert.equal(inside.includes("my-messages-calendar-month-panel"), false, "no month summary in the year view");
  const content = [scroll.props.contentContainerStyle].flat().filter(Boolean);
  assert.ok(content.some(style => style.gap === 6), "the year view keeps the 6 px block spacing");
  assert.ok(content.every(style => style.paddingBottom === undefined || style.paddingBottom === 0),
    "no summary bottom padding in the year view");
  const scrollPath = pathTo(tree, scroll);
  const leftColumn = scrollPath[scrollPath.length - 2];
  assert.ok([leftColumn.props.style].flat().some(style => style?.width === 320), "the left column is 320 px wide");
});

test("wide: searching keeps the calendar block inside the left scroll pane", async t => {
  const history = {
    ...historyFor(daysResult({ [dayKey(0)]: 2 }), { [dayKey(0)]: dayResult([]) }),
    search: async () => ({
      total: 0, results: [], truncated: false, unreadableMonths: [], archiveError: false,
      timelinePartial: false, timelinePartialConversations: [], countOnlyMonths: [],
      decisionBackfillPending: false, matchMs: 1,
    }),
  };
  const { draw, one, h, timers } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  const pause = [...timers.pending.entries()].find(([, entry]) => entry.ms < 1_000);
  assert.ok(pause, "the search pause is armed");
  timers.pending.delete(pause[0]);
  pause[1].callback();
  await flush();
  const tree = draw();
  assert.ok(one(tree, "my-messages-search-results"), "the search results are on the page");
  const scroll = one(tree, "my-messages-calendar-left-scroll");
  assert.ok(scroll, "searching keeps the left pane");
  const inside = testIDsWithin(h, scroll);
  assert.ok(inside.includes("my-messages-calendar-grid"), "the calendar block stays in the pane while searching");
  assert.ok(inside.includes("my-messages-calendar-legend"));
});

test("compact: the calendar keeps its single page scroll and does not wire the wide pane", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 2 }), { [dayKey(0)]: dayResult([]) });
  const { draw, one, cell, h } = fixture(t, { historyRpc: history, compact: true });
  draw();
  await flush();
  const tree = draw();
  assert.equal(one(tree, "my-messages-calendar-left-scroll"), undefined);
  const page = one(tree, "my-messages-calendar-page-scroll");
  assert.ok(page);
  const inside = testIDsWithin(h, page);
  assert.ok(inside.includes("my-messages-calendar-grid"));
  assert.ok(inside.includes("my-messages-calendar-legend"));
  assert.ok(inside.includes("my-messages-calendar-month-panel"));
  cell(draw(), "Mar 15 Sun").props.onHoverIn();
  const tip = one(draw(), "my-messages-calendar-tooltip");
  assert.ok(tip);
  assert.equal(tip.props.ref, undefined, "the narrow card does not scroll through the wide pane");
});

test("wide: a hover card below the left pane's visible box scrolls it just enough, once", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 2 }), { [dayKey(0)]: dayResult([]) });
  const { draw, one, cell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  cell(draw(), "Mar 15 Sun").props.onHoverIn();
  let tree = draw();
  let tip = one(tree, "my-messages-calendar-tooltip");
  assert.ok(tip, "the hover opens the card");
  const pane = leftPaneCard({ scrollTop: 0, top: 480, height: 30 });
  assert.equal(typeof tip.props.ref, "function", "the wide card measures its pane when it opens");
  tip.props.ref(pane.card);
  assert.deepEqual(pane.writes, [10], "only the 10 px below the pane's bottom edge moves");
  assert.equal(pane.scroller.scrollTop, 10);
  assert.deepEqual(pane.focused, [], "revealing the card takes no focus");
  assert.ok(pane.selectors.every(selector => selector === '[data-testid="my-messages-calendar-left-scroll"]'),
    "only the left pane is consulted");

  // The card is visible now: a redraw leaves the offset alone.
  tree = draw();
  tip = one(tree, "my-messages-calendar-tooltip");
  tip.props.ref?.(pane.card);
  assert.deepEqual(pane.writes, [10], "an already visible card does not scroll again");

  // Closing the card never scrolls it back or again.
  cell(draw(), "Mar 15 Sun").props.onHoverOut();
  const closed = draw();
  assert.equal(one(closed, "my-messages-calendar-tooltip"), undefined);
  assert.deepEqual(pane.writes, [10], "closing the card leaves the pane where it is");

  // Hovering another day opens a card that is now visible and does not bounce the pane.
  cell(closed, "Mar 14 Sat").props.onHoverIn();
  const reopened = draw();
  const nextTip = one(reopened, "my-messages-calendar-tooltip");
  assert.ok(nextTip);
  nextTip.props.ref?.(pane.card);
  assert.deepEqual(pane.writes, [10], "a visible card does not bounce the pane");
});

test("wide: a card already inside the left pane's visible box does not scroll it", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 2 }), { [dayKey(0)]: dayResult([]) });
  const { draw, one, cell, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  cell(draw(), "Mar 15 Sun").props.onHoverIn();
  const tip = one(draw(), "my-messages-calendar-tooltip");
  assert.ok(tip);
  const pane = leftPaneCard({ scrollTop: 40, top: 300, height: 30 });
  tip.props.ref(pane.card);
  assert.deepEqual(pane.writes, [], "a card inside the visible box leaves the pane alone");
  assert.equal(pane.scroller.scrollTop, 40);
  assert.deepEqual(pane.focused, []);
});

test("wide: a keyboard card above the left pane's visible box scrolls up by only the hidden part", async t => {
  const history = historyFor(daysResult({ [dayKey(0)]: 2 }), { [dayKey(0)]: dayResult([]) });
  const { draw, one, h } = fixture(t, { historyRpc: history });
  draw();
  await flush();
  one(draw(), "my-messages-calendar-grid").props.onFocus();
  const tree = draw();
  const tip = one(tree, "my-messages-calendar-tooltip");
  assert.ok(tip, "focusing the grid opens the focused day's card");
  const pane = leftPaneCard({ scrollTop: 50, top: 80, height: 30 });
  tip.props.ref(pane.card);
  assert.deepEqual(pane.writes, [30], "the pane moves up by the 20 px the card is cut off at the top");
  assert.deepEqual(pane.focused, [], "the keyboard focus stays where it was");
});


test("the DOM observer reports a hidden page shown again once and disconnects on unmount", t => {
  const { createToolHarness } = require("./helpers/tool-harness.cjs");
  const h = createToolHarness("web", { locale: "en" });
  t.after(() => h.dispose());
  const listeners = new Map();
  const doc = {
    visibilityState: "visible",
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type, handler) { if (listeners.get(type) === handler) listeners.delete(type); },
  };
  const priorDoc = globalThis.document;
  const priorWin = globalThis.window;
  const priorObserver = globalThis.MutationObserver;
  globalThis.document = doc;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  let instance = null;
  globalThis.MutationObserver = class {
    constructor(callback) { this.callback = callback; this.targets = []; this.disconnected = false; instance = this; }
    observe(target, options) { this.targets.push({ target, options }); }
    disconnect() { this.disconnected = true; }
  };
  t.after(() => {
    if (priorDoc === undefined) delete globalThis.document; else globalThis.document = priorDoc;
    if (priorWin === undefined) delete globalThis.window; else globalThis.window = priorWin;
    if (priorObserver === undefined) delete globalThis.MutationObserver; else globalThis.MutationObserver = priorObserver;
  });
  const page = { hidden: true };
  const hiddenNode = {};
  const root = {
    isConnected: true,
    ownerDocument: doc,
    parentElement: { parentElement: null },
    closest: () => (page.hidden ? hiddenNode : null),
    checkVisibility: () => !page.hidden,
  };
  const shown = [];
  const stop = h.load("client/page-shown-refresh.ts").installShownRefresh({
    onShown: reason => shown.push(reason),
    getRoot: () => root,
  });
  assert.ok(instance, "a real observer watches the page's ancestors");
  assert.equal(instance.targets.length, 2, "the root and its ancestor are watched");
  assert.deepEqual(instance.targets[0].options.attributeFilter.includes("hidden"), true);

  instance.callback();
  assert.deepEqual(shown, [], "a hidden page reports nothing");
  page.hidden = false;
  instance.callback();
  assert.deepEqual(shown, ["visible"], "the page showing again reports once");
  instance.callback();
  assert.deepEqual(shown, ["visible"], "an unrelated attribute change does not report again");
  stop();
  assert.equal(instance.disconnected, true, "unmounting disconnects the observer");
  page.hidden = true;
  page.hidden = false;
  instance.callback();
  assert.deepEqual(shown, ["visible"], "no report after unmount");
});

function shavingDocument(t, initial = "visible") {
  const listeners = new Map();
  const doc = {
    visibilityState: initial,
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type, handler) { if (listeners.get(type) === handler) listeners.delete(type); },
  };
  const winListeners = new Map();
  const win = {
    addEventListener(type, handler) { winListeners.set(type, handler); },
    removeEventListener(type, handler) { if (winListeners.get(type) === handler) winListeners.delete(type); },
  };
  const priorDoc = globalThis.document;
  const priorWin = globalThis.window;
  globalThis.document = doc;
  globalThis.window = win;
  t.after(() => {
    if (priorDoc === undefined) delete globalThis.document;
    else globalThis.document = priorDoc;
    if (priorWin === undefined) delete globalThis.window;
    else globalThis.window = priorWin;
  });
  return {
    doc, win, listeners, winListeners,
    hide() { doc.visibilityState = "hidden"; listeners.get("visibilitychange")(); },
    show() { doc.visibilityState = "visible"; listeners.get("visibilitychange")(); },
    focus() { winListeners.get("focus")(); },
  };
}

test("showing the calendar page again reads it quietly; focus waits ten seconds; unmounting clears the listeners", async t => {
  let now = new Date(2026, 2, 15, 12).getTime();
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }), {});
  let version = "quiet old row";
  const realDay = history.day;
  let dayReads = 0;
  let dayGate = null;
  history.day = async input => {
    dayReads += 1;
    if (dayGate) await dayGate;
    return dayResult([{ agentId: "alpha", at: at(0, 9), text: version }]);
  };
  const dom = shavingDocument(t);
  const { draw, one, h, timers } = fixture(t, { historyRpc: history, clock: () => now });
  draw();
  await flush();
  const daysCalls = () => history.calls.filter(([kind]) => kind === "days").length;
  assert.equal(daysCalls(), 1);
  assert.equal(dayReads, 1);
  assert.ok(dom.listeners.has("visibilitychange"), "the page listens for visibility changes");
  assert.ok(dom.winListeners.has("focus"), "the page listens for window focus");
  assert.equal(h.text(draw()).includes("quiet old row"), true);

  // Five seconds is too soon for a visible page and for a focus.
  now += 5_000;
  dom.hide();
  dom.show();
  await flush();
  assert.equal(daysCalls(), 1, "under ten seconds the page does not read");
  dom.focus();
  await flush();
  assert.equal(daysCalls(), 1, "focus waits ten seconds");

  // Two signals at once start one read, and the old day stays on screen until the new one is in.
  version = "quiet new row";
  now += 5_000;
  let release;
  dayGate = new Promise(resolve => { release = resolve; });
  dom.hide();
  dom.show();
  dom.focus();
  await flush();
  assert.equal(daysCalls(), 2, "two signals at once read once");
  const during = draw();
  assert.equal(h.text(during).includes("quiet old row"), true, "the old day stays while the quiet read runs");
  assert.equal(one(during, "my-messages-screen-progress"), undefined, "no reading line appears");
  release();
  dayGate = null;
  await flush();
  assert.equal(h.text(draw()).includes("quiet new row"), true);
  assert.equal(timers.pending.size, 1, "no extra timer is armed by the quiet read");

  // The window regains focus after ten seconds: one read.
  now += 9_000;
  dom.focus();
  await flush();
  assert.equal(daysCalls(), 2, "focus under ten seconds reads nothing");
  now += 1_001;
  dom.focus();
  await flush();
  assert.equal(daysCalls(), 3);

  // Unmounting removes both listeners.
  h.unmount();
  assert.equal(dom.listeners.has("visibilitychange"), false);
  assert.equal(dom.winListeners.has("focus"), false);
});

test("a quiet reread while searching leaves the query and results alone", async t => {
  let now = new Date(2026, 2, 15, 12).getTime();
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }), {});
  history.search = async () => ({
    total: 0, results: [], truncated: false, unreadableMonths: [], archiveError: false,
    timelinePartial: false, timelinePartialConversations: [], countOnlyMonths: [],
    decisionBackfillPending: false, matchMs: 1,
  });
  const dom = shavingDocument(t);
  const { draw, one, h, timers } = fixture(t, { historyRpc: history, clock: () => now });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  const pause = [...timers.pending.entries()].find(([, entry]) => entry.ms < 1_000);
  assert.ok(pause, "the search pause is armed");
  timers.pending.delete(pause[0]);
  pause[1].callback();
  await flush();
  assert.equal(one(draw(), "my-messages-search-input").props.value, "plan");
  const before = history.calls.filter(([kind]) => kind === "days").length;

  now += 20_000;
  dom.hide();
  dom.show();
  await flush();
  const tree = draw();
  assert.equal(history.calls.filter(([kind]) => kind === "days").length, before + 1, "the page reread its days");
  assert.equal(one(tree, "my-messages-search-input").props.value, "plan", "the search text stays");
  assert.ok(one(tree, "my-messages-search-results"), "the search results stay on screen");
});

function weekDecision(overrides = {}) {
  return {
    at: at(-1, 9, 5),
    agentId: "alpha",
    title: "Plan talk",
    question: 1,
    questionTitle: "Which plan?",
    letter: "A",
    optionText: "Basic",
    note: null,
    source: "card",
    unmatched: false,
    text: "1A",
    ...overrides,
  };
}

const WEEK_DAYS = Array.from({ length: 7 }, (_, index) => dayKey(-6 + index));

function countingHistory(dayDecisions) {
  const dayCalls = new Map();
  let daysCalls = 0;
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }), {});
  const readDays = history.days;
  history.days = async input => { daysCalls += 1; return readDays(input); };
  history.day = async input => {
    const day = input.day;
    dayCalls.set(day, (dayCalls.get(day) ?? 0) + 1);
    return dayResult([], { decisions: dayDecisions(day) });
  };
  return { history, dayCalls, daysCalls: () => daysCalls };
}

test("a quiet reread of the open week keeps the shown week until every day answers, then swaps once", async t => {
  let now = new Date(2026, 2, 15, 12).getTime();
  let version = "old";
  let holdDay = null;
  let holdGate = null;
  const dayCalls = new Map();
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }), {});
  history.day = async input => {
    const day = input.day;
    dayCalls.set(day, (dayCalls.get(day) ?? 0) + 1);
    const decisions = day === dayKey(-1)
      ? [version === "old"
        ? weekDecision({ at: at(-1, 9), optionText: "Old pick" })
        : weekDecision({ at: at(-1, 10), letter: "B", optionText: "New pick", text: "1B" })]
      : [];
    const gate = holdGate !== null && day === holdDay ? holdGate : null;
    if (gate) { holdGate = null; await gate; }
    return dayResult([], { decisions });
  };
  const dom = shavingDocument(t);
  const { draw, one, h } = fixture(t, { historyRpc: history, clock: () => now });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(one(tree, "my-messages-decision-week"));
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("You chose A: Old pick"));
  assert.ok(h.text(one(tree, "my-messages-week-count")).includes("Decisions this week: 1"));

  version = "new";
  let release;
  holdDay = dayKey(-2);
  holdGate = new Promise(resolve => { release = resolve; });
  now += 20_000;
  dom.hide();
  dom.show();
  await flush();
  tree = draw();
  assert.equal(one(tree, "my-messages-week-loading"), undefined, "no loading line flashes during the quiet reread");
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("You chose A: Old pick"),
    "the shown week stays while one day is still reading");
  assert.ok(h.text(one(tree, "my-messages-week-count")).includes("Decisions this week: 1"),
    "the count does not drop during the quiet reread");
  one(tree, "my-messages-week-copy-markdown").props.onPress();
  await flush();
  assert.ok(String(h.copies.at(-1)).includes("Old pick"), "copy keeps working with the shown week");

  release();
  holdGate = null;
  await flush();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("You chose B: New pick"),
    "the new week replaces the shown one once every day has answered");
  assert.ok(h.text(one(tree, "my-messages-week-count")).includes("Decisions this week: 1"));
  assert.equal(one(tree, "my-messages-week-loading"), undefined);
});

// The host stores a new decision while it answers history.days; history.day only reads what is
// already stored. A week read sent beside the days read therefore misses the newest decision.
function storedByDaysHistory() {
  const state = { stored: false, answered: false, gate: null, daysCalls: 0, weekReads: 0 };
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }), {});
  history.days = async () => {
    state.daysCalls += 1;
    if (state.gate) await state.gate;
    if (state.answered) state.stored = true;
    return daysResult({ [dayKey(0)]: 1 });
  };
  history.day = async input => {
    if (input.day === dayKey(-1)) state.weekReads += 1;
    const decisions = input.day !== dayKey(-1) ? [] : state.stored
      ? [weekDecision({ at: at(-1, 9), optionText: "Old pick" }),
        weekDecision({ at: at(-1, 10), letter: "B", optionText: "New pick", text: "1B" })]
      : [weekDecision({ at: at(-1, 9), optionText: "Old pick" })];
    return dayResult([], { decisions });
  };
  return { history, state };
}

test("the week waits for the days answer, which is what stores a new decision", async t => {
  let now = new Date(2026, 2, 15, 12).getTime();
  const { history, state } = storedByDaysHistory();
  const dom = shavingDocument(t);
  const { draw, one, h } = fixture(t, { historyRpc: history, clock: () => now });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-week-count")).includes("Decisions this week: 1"));
  const before = state.weekReads;

  let release;
  state.gate = new Promise(resolve => { release = resolve; });
  state.answered = true;
  dom.hide();
  now += 20_000;
  dom.show();
  await flush();
  assert.equal(state.daysCalls, 2);
  assert.equal(state.weekReads, before, "the week is not read while the days answer is pending");
  dom.focus();
  await flush();
  assert.equal(state.weekReads, before, "a second signal does not read the week early either");
  release();
  state.gate = null;
  await flush();
  await flush();
  tree = draw();
  assert.equal(state.weekReads, before + 1, "the week is read once");
  assert.ok(h.text(one(tree, "my-messages-week-count")).includes("Decisions this week: 2"));
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("New pick"));
});

test("a week change while the days answer is pending sends no late week read", async t => {
  let now = new Date(2026, 2, 15, 12).getTime();
  const { history, state } = storedByDaysHistory();
  const dom = shavingDocument(t);
  const { draw, one } = fixture(t, { historyRpc: history, clock: () => now });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  const before = state.weekReads;
  let release;
  state.gate = new Promise(resolve => { release = resolve; });
  now += 20_000;
  dom.hide();
  dom.show();
  await flush();
  one(tree, "my-messages-week-toggle").props.onPress();
  draw();
  release();
  await flush();
  await flush();
  assert.equal(state.weekReads, before, "a closed week is not read when the days answer arrives");
});

test("coming back under ten seconds leaves the open week alone; focus at ten seconds rereads it once", async t => {
  let now = new Date(2026, 2, 15, 12).getTime();
  const { history, dayCalls, daysCalls } = countingHistory(() => []);
  const dom = shavingDocument(t);
  const { draw, one } = fixture(t, { historyRpc: history, clock: () => now });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(one(tree, "my-messages-decision-week"));
  assert.equal(daysCalls(), 1);
  const before = new Map(dayCalls);
  assert.equal(before.get(dayKey(0)), 2, "the shown day is read for the calendar and for the week");

  now += 5_000;
  dom.hide();
  dom.show();
  dom.focus();
  await flush();
  assert.equal(daysCalls(), 1, "under ten seconds the page does not read");
  for (const day of WEEK_DAYS) {
    assert.equal(dayCalls.get(day), before.get(day), `day ${day} is not read under ten seconds`);
  }

  now += 5_000;
  dom.focus();
  await flush();
  assert.equal(daysCalls(), 2, "focus at ten seconds reads the calendar once");
  for (const day of WEEK_DAYS) {
    assert.equal(dayCalls.get(day), before.get(day) + (day === dayKey(0) ? 2 : 1),
      `day ${day} was read once for the week and the shown day once more`);
  }
  await flush();
  assert.equal(daysCalls(), 2, "no second read follows");
});

test("visible and focus arriving together reread the week once, counting the days and every day", async t => {
  let now = new Date(2026, 2, 15, 12).getTime();
  const { history, dayCalls, daysCalls } = countingHistory(() => []);
  const dom = shavingDocument(t);
  const { draw, one } = fixture(t, { historyRpc: history, clock: () => now });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(one(tree, "my-messages-decision-week"));
  const beforeDays = daysCalls();
  const before = new Map(dayCalls);

  now += 20_000;
  dom.hide();
  dom.show();
  dom.focus();
  await flush();
  assert.equal(daysCalls(), beforeDays + 1, "the two signals start one read");
  for (const day of WEEK_DAYS) {
    assert.equal(dayCalls.get(day), before.get(day) + (day === dayKey(0) ? 2 : 1),
      `day ${day} was read once for the week and the shown day once more`);
  }
  await flush();
  assert.equal(daysCalls(), beforeDays + 1, "no second read follows");
});

test("an activity read taken over after coming back rereads the open week once; one while shown does not", async t => {
  let now = new Date(2026, 2, 15, 12).getTime();
  let version = "old";
  const { history, dayCalls, daysCalls } = countingHistory(day => (day === dayKey(-1)
    ? [version === "old"
      ? weekDecision({ at: at(-1, 9), optionText: "Old pick" })
      : weekDecision({ at: at(-1, 10), letter: "B", optionText: "New pick", text: "1B" })]
    : []));
  const dom = shavingDocument(t);
  const { draw, one, h, timers, paseo } = fixture(t, { historyRpc: history, clock: () => now });
  const subscribers = [];
  paseo.agents.subscribe = handler => { subscribers.push(handler); return () => {}; };
  const emit = update => { for (const handler of [...subscribers]) handler(update); };
  const upsert = atIso => ({ kind: "upsert", agent: { id: "alpha", status: "idle", lastUserMessageAt: atIso, labels: {} } });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(one(tree, "my-messages-decision-week"));
  const before = new Map(dayCalls);

  // A message arrives while the page is hidden; coming back lets the activity module own the read.
  dom.hide();
  now += 20_000;
  emit(upsert("2026-03-15T01:00:00Z"));
  emit(upsert("2026-03-15T02:00:00Z"));
  await flush();
  assert.equal(daysCalls(), 1, "a hidden page reads nothing");
  version = "new";
  dom.show();
  await flush();
  assert.equal(daysCalls(), 1, "the activity read waits for its debounce");
  const activityTimer = [...timers.pending.entries()].find(([, entry]) => entry.ms === 1_000);
  assert.ok(activityTimer, "the activity read armed its one-second debounce");
  now += 1_000;
  timers.pending.delete(activityTimer[0]);
  activityTimer[1].callback();
  await flush();
  await flush();
  await flush();
  assert.equal(daysCalls(), 2, "the activity read runs once");
  for (const day of WEEK_DAYS) {
    assert.equal(dayCalls.get(day), before.get(day) + (day === dayKey(0) ? 2 : 1),
      `day ${day} followed the activity read once`);
  }
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("You chose B: New pick"));
  await flush();
  assert.equal(daysCalls(), 2, "the week followed that read only once");

  // A message while the page stays open reads the calendar but leaves the week alone.
  const beforeShown = new Map(dayCalls);
  emit(upsert("2026-03-15T03:00:00Z"));
  await flush();
  const quietTimer = [...timers.pending.entries()].find(([, entry]) => entry.ms === 10_000);
  assert.ok(quietTimer, "the shown-page activity read waits for the gap");
  now += 10_000;
  timers.pending.delete(quietTimer[0]);
  quietTimer[1].callback();
  await flush();
  await flush();
  await flush();
  assert.equal(daysCalls(), 3, "the calendar read again");
  for (const day of WEEK_DAYS) {
    assert.equal(dayCalls.get(day), beforeShown.get(day) + (day === dayKey(0) ? 1 : 0),
      `day ${day} was not reread by an activity refresh while shown`);
  }

  // A desktop app switch leaves the page visible, so that read may be seconds old when the
  // window regains focus. The calendar stays quiet, but the week has its own age.
  const beforeFocus = new Map(dayCalls);
  now += 5_000;
  dom.focus();
  await flush();
  assert.equal(daysCalls(), 3, "the calendar was read five seconds ago");
  for (const day of WEEK_DAYS) {
    assert.equal(dayCalls.get(day), beforeFocus.get(day) + 1, `day ${day} was reread for the week alone`);
  }
  dom.focus();
  await flush();
  for (const day of WEEK_DAYS) {
    assert.equal(dayCalls.get(day), beforeFocus.get(day) + 1, `day ${day} is not read twice in a row`);
  }
});

test("a failed quiet week reread keeps the shown week; a failed first week is replaced once it reads cleanly", async t => {
  let now = new Date(2026, 2, 15, 12).getTime();
  let version = "old";
  let failedDay = dayKey(-2);
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }), {});
  history.day = async input => {
    const day = input.day;
    if (day === failedDay) throw new Error("day read failed");
    const decisions = day === dayKey(-1)
      ? [version === "old"
        ? weekDecision({ at: at(-1, 9), optionText: "Old pick" })
        : weekDecision({ at: at(-1, 10), letter: "B", optionText: "New pick", text: "1B" })]
      : [];
    return dayResult([], { decisions });
  };
  const dom = shavingDocument(t);
  const { draw, one, h } = fixture(t, { historyRpc: history, clock: () => now });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(one(tree, "my-messages-week-partial"), "the first week load shows its failed day");
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("You chose A: Old pick"));

  version = "new";
  now += 20_000;
  dom.hide();
  dom.show();
  await flush();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("You chose A: Old pick"),
    "a quiet reread with a failed day keeps the shown week");
  assert.equal(h.text(one(tree, "my-messages-decision-week")).includes("New pick"), false);
  assert.ok(one(tree, "my-messages-week-partial"));

  failedDay = null;
  now += 20_000;
  dom.hide();
  dom.show();
  await flush();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("You chose B: New pick"),
    "a clean quiet reread replaces the failed first week");
  assert.equal(one(tree, "my-messages-week-partial"), undefined, "the clean week clears the partial line");
});

test("a denied quiet week reread replaces the shown week with the permission line and no old rows", async t => {
  let now = new Date(2026, 2, 15, 12).getTime();
  let deniedDay = null;
  let hideDecisions = false;
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }), {});
  history.day = async input => {
    const day = input.day;
    if (day === deniedDay) {
      throw Object.assign(new Error("Session is not authorized for plugin RPC clear-chat.history.day"), {
        name: "DaemonRpcError", code: "access_denied", requestType: "plugin.rpc.invoke.request",
      });
    }
    const decisions = hideDecisions
      ? []
      : day === dayKey(-1) ? [weekDecision({ at: at(-1, 9), optionText: "Old pick" })] : [];
    return dayResult([], { decisions });
  };
  const dom = shavingDocument(t);
  const { draw, one, h } = fixture(t, { historyRpc: history, clock: () => now });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("You chose A: Old pick"));

  deniedDay = dayKey(-2);
  hideDecisions = true;
  now += 20_000;
  dom.hide();
  dom.show();
  await flush();
  tree = draw();
  assert.ok(one(tree, "my-messages-week-denied"), "the week panel explains the missing permission");
  assert.equal(h.text(one(tree, "my-messages-decision-week")).includes("Old pick"), false,
    "the denied answer does not keep the old week");
});

test("changing the week during a quiet reread drops the late answer", async t => {
  let now = new Date(2026, 2, 15, 12).getTime();
  let version = "old";
  let gateDay = null;
  let gate = null;
  const dayCalls = new Map();
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }), {});
  history.day = async input => {
    const day = input.day;
    dayCalls.set(day, (dayCalls.get(day) ?? 0) + 1);
    let decisions = [];
    if (day === dayKey(-1)) {
      decisions = [version === "old"
        ? weekDecision({ at: at(-1, 9), optionText: "Old pick" })
        : weekDecision({ at: at(-1, 10), letter: "B", optionText: "Late pick", text: "1B" })];
    }
    if (day === "2026-03-04") {
      decisions = [weekDecision({ at: new Date(2026, 2, 4, 9).getTime(), optionText: "Prev pick" })];
    }
    if (gate !== null && day === gateDay) { const hold = gate; gate = null; gateDay = null; await hold; }
    return dayResult([], { decisions });
  };
  const dom = shavingDocument(t);
  const { draw, one, h } = fixture(t, { historyRpc: history, clock: () => now });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("Old pick"));

  version = "late";
  let release;
  gateDay = dayKey(-2);
  gate = new Promise(resolve => { release = resolve; });
  const beforeQuiet = new Map(dayCalls);
  now += 20_000;
  dom.hide();
  dom.show();
  await flush();
  assert.equal(dayCalls.get(dayKey(-1)), beforeQuiet.get(dayKey(-1)) + 1,
    "the quiet reread of the open week has started");
  assert.equal(gateDay, null, "the quiet week reread waits for its gated day");
  tree = draw();
  one(tree, "my-messages-week-prev").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("You chose A: Prev pick"),
    "the week the reader moved to is shown");

  release();
  await flush();
  tree = draw();
  const text = h.text(one(tree, "my-messages-decision-week"));
  assert.ok(text.includes("You chose A: Prev pick"), "the late answer never replaces the weeks the reader moved to");
  assert.equal(text.includes("Late pick"), false, "the late answer is dropped");
});

test("pressing Refresh during a quiet week reread drops the late answer", async t => {
  let now = new Date(2026, 2, 15, 12).getTime();
  let version = "old";
  let gateDay = null;
  let gate = null;
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }), {});
  history.day = async input => {
    const day = input.day;
    const decisions = day === dayKey(-1)
      ? [version === "old"
        ? weekDecision({ at: at(-1, 9), optionText: "Old pick" })
        : version === "late"
          ? weekDecision({ at: at(-1, 10), letter: "B", optionText: "Late pick", text: "1B" })
          : weekDecision({ at: at(-1, 11), letter: "C", optionText: "Refreshed pick", text: "1C" })]
      : [];
    if (gate !== null && day === gateDay) { const hold = gate; gate = null; gateDay = null; await hold; }
    return dayResult([], { decisions });
  };
  const dom = shavingDocument(t);
  const { draw, one, h } = fixture(t, { historyRpc: history, clock: () => now });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("Old pick"));

  version = "late";
  let release;
  gateDay = dayKey(-2);
  gate = new Promise(resolve => { release = resolve; });
  now += 20_000;
  dom.hide();
  dom.show();
  await flush();
  assert.equal(gateDay, null, "the quiet week reread waits for its gated day");
  version = "refreshed";
  tree = draw();
  one(tree, "my-messages-screen-refresh").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("You chose C: Refreshed pick"),
    "Refresh reads the week again after clearing it");

  release();
  await flush();
  tree = draw();
  const text = h.text(one(tree, "my-messages-decision-week"));
  assert.ok(text.includes("You chose C: Refreshed pick"), "the refreshed week stays");
  assert.equal(text.includes("Late pick"), false, "the late quiet answer is dropped");
});

test("an open search keeps the week from rereading when the page comes back", async t => {
  let now = new Date(2026, 2, 15, 12).getTime();
  const { history, dayCalls, daysCalls } = countingHistory(day => (day === dayKey(-1)
    ? [weekDecision({ at: at(-1, 9), optionText: "Old pick" })]
    : []));
  history.search = async () => ({
    total: 0, results: [], truncated: false, unreadableMonths: [], archiveError: false,
    timelinePartial: false, timelinePartialConversations: [], countOnlyMonths: [],
    decisionBackfillPending: false, matchMs: 1,
  });
  const dom = shavingDocument(t);
  const { draw, one, timers } = fixture(t, { historyRpc: history, clock: () => now });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(one(tree, "my-messages-decision-week"));
  const firstBefore = new Map(dayCalls);
  const firstDays = daysCalls();
  now += 20_000;
  dom.hide();
  dom.show();
  await flush();
  assert.equal(daysCalls(), firstDays + 1, "the shown page rereads its days");
  assert.equal(dayCalls.get(dayKey(-1)), firstBefore.get(dayKey(-1)) + 1,
    "the quiet reread of the week follows the shown page");
  await flush();
  tree = draw();
  one(tree, "my-messages-search-input").props.onChangeText("plan");
  const pause = [...timers.pending.entries()].find(([, entry]) => entry.ms < 1_000);
  assert.ok(pause, "the search pause is armed");
  timers.pending.delete(pause[0]);
  pause[1].callback();
  await flush();
  tree = draw();
  const before = new Map(dayCalls);
  const beforeDays = daysCalls();

  now += 20_000;
  dom.hide();
  dom.show();
  await flush();
  assert.equal(daysCalls(), beforeDays + 1, "the calendar quiet read still runs");
  for (const day of WEEK_DAYS) {
    assert.equal(dayCalls.get(day), before.get(day) + (day === dayKey(0) ? 1 : 0),
      `no week read for ${day} while the search is open`);
  }

  const after = draw();
  one(after, "my-messages-search-clear").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(one(tree, "my-messages-decision-week"), "closing the search brings the week back");
});

function queuedDaysHistory() {
  const state = { stored: false, answered: false, gates: [], daysCalls: 0, weekReads: 0 };
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }), {});
  history.days = async () => {
    state.daysCalls += 1;
    const gate = state.gates.shift();
    if (gate) await gate;
    if (state.answered) state.stored = true;
    return daysResult({ [dayKey(0)]: 1 });
  };
  history.day = async input => {
    if (input.day === dayKey(-1)) state.weekReads += 1;
    const decisions = input.day !== dayKey(-1) ? [] : state.stored
      ? [weekDecision({ at: at(-1, 9), optionText: "Old pick" }),
        weekDecision({ at: at(-1, 10), letter: "B", optionText: "New pick", text: "1B" })]
      : [weekDecision({ at: at(-1, 9), optionText: "Old pick" })];
    return dayResult([], { decisions });
  };
  return { history, state };
}

test("a Refresh while the week is open waits for the days answer before reading the week", async t => {
  const { history, state } = storedByDaysHistory();
  const { draw, one, h } = fixture(t, { historyRpc: history, clock: () => FROZEN });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-week-count")).includes("Decisions this week: 1"));
  const before = state.weekReads;

  let release;
  state.gate = new Promise(resolve => { release = resolve; });
  state.answered = true;
  one(tree, "my-messages-screen-refresh").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.equal(state.weekReads, before, "the week is not read while the refresh's days answer is pending");
  assert.ok(one(tree, "my-messages-week-loading"), "the week panel says it is reading");
  release();
  state.gate = null;
  await flush();
  await flush();
  tree = draw();
  assert.equal(state.weekReads, before + 1, "the week is read once the days answer arrives");
  assert.ok(h.text(one(tree, "my-messages-week-count")).includes("Decisions this week: 2"));
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("New pick"));
  assert.equal(one(tree, "my-messages-week-loading"), undefined);
});

function exclusionHistory() {
  const state = { excluded: false, answered: false, stored: false, gate: null, weekReads: 0, writes: [] };
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }), {});
  history.exclusions = async input => {
    state.writes.push({ key: input.key, excluded: input.excluded });
    state.excluded = input.excluded;
    return { key: input.key, excluded: input.excluded, changed: true };
  };
  history.days = async () => {
    if (state.gate) await state.gate;
    if (state.answered) state.stored = true;
    return daysResult({ [dayKey(0)]: 1 });
  };
  history.day = async input => {
    if (input.day === dayKey(-1)) state.weekReads += 1;
    if (input.day === dayKey(0)) {
      const row = weekDecision({ at: at(0, 9), key: "key-1", identified: true, text: "1A" });
      return state.excluded
        ? dayResult([], { decisions: [], excludedDecisions: [row] })
        : dayResult([], { decisions: [row], excludedDecisions: [] });
    }
    const decisions = input.day === dayKey(-1) && state.stored
      ? [weekDecision({ at: at(-1, 9), optionText: "Old pick" }),
        weekDecision({ at: at(-1, 10), letter: "B", optionText: "New pick", text: "1B" })]
      : [weekDecision({ at: at(-1, 9), optionText: "Old pick" })];
    return dayResult([], { decisions });
  };
  return { history, state };
}

test("excluding or restoring a decision waits for the refresh's days answer before reading the week", async t => {
  const { history, state } = exclusionHistory();
  const { draw, one, h } = fixture(t, { historyRpc: history, clock: () => FROZEN });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(one(tree, "my-messages-decision-exclude"), "the day offers the exclusion action");

  let release;
  state.gate = new Promise(resolve => { release = resolve; });
  state.answered = true;
  one(tree, "my-messages-decision-exclude").props.onPress();
  tree = draw();
  await one(tree, "my-messages-decision-exclude-apply").props.onPress();
  await flush();
  tree = draw();
  assert.deepEqual(state.writes, [{ key: "key-1", excluded: true }]);
  assert.equal(state.weekReads, 0);
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.equal(state.weekReads, 0, "the week is not read while the exclusion refresh's days answer is pending");
  assert.ok(one(tree, "my-messages-week-loading"));
  release();
  state.gate = null;
  await flush();
  await flush();
  tree = draw();
  assert.equal(state.weekReads, 1, "the week is read once after the days answer");
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("New pick"));

  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(one(tree, "my-messages-decision-restore"), "the excluded row offers restore");
  state.gate = new Promise(resolve => { release = resolve; });
  await one(tree, "my-messages-decision-restore").props.onPress();
  await flush();
  tree = draw();
  assert.deepEqual(state.writes[1], { key: "key-1", excluded: false });
  assert.equal(state.weekReads, 1);
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.equal(state.weekReads, 1, "the week is not read while the restore refresh's days answer is pending");
  assert.ok(one(tree, "my-messages-week-loading"));
  release();
  state.gate = null;
  await flush();
  await flush();
  tree = draw();
  assert.equal(state.weekReads, 2, "the week is read once after the restore answer");
  assert.equal(one(tree, "my-messages-week-loading"), undefined);
});

function failingDaysHistory(failure) {
  const state = { failing: false, gate: null, weekReads: 0 };
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }), {});
  history.days = async () => {
    if (state.gate) await state.gate;
    if (state.failing) {
      if (failure === "throw") throw new Error("days unavailable");
      return {};
    }
    return daysResult({ [dayKey(0)]: 1 });
  };
  history.day = async input => {
    if (input.day === dayKey(-1)) state.weekReads += 1;
    const decisions = input.day === dayKey(-1)
      ? [weekDecision({ at: at(-1, 9), optionText: "Old pick" })]
      : [];
    return dayResult([], { decisions });
  };
  return { history, state };
}

for (const failure of ["throw", "invalid"]) {
  test(`the week still reads after a failed days answer (${failure})`, async t => {
    const { history, state } = failingDaysHistory(failure);
    const { draw, one, h } = fixture(t, { historyRpc: history, clock: () => FROZEN });
    let tree = draw();
    await flush();
    tree = draw();
    one(tree, "my-messages-week-toggle").props.onPress();
    tree = draw();
    await flush();
    tree = draw();
    const before = state.weekReads;
    assert.equal(before, 1, "the week was read when opened");

    let release;
    state.gate = new Promise(resolve => { release = resolve; });
    state.failing = true;
    one(tree, "my-messages-screen-refresh").props.onPress();
    tree = draw();
    await flush();
    tree = draw();
    assert.equal(state.weekReads, before, "the week is not read while the failing days call is pending");
    assert.ok(one(tree, "my-messages-week-loading"));
    release();
    state.gate = null;
    await flush();
    await flush();
    tree = draw();
    assert.equal(state.weekReads, before + 1, "the week reads once the failed days answer is in");
    assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("Old pick"));
    assert.equal(one(tree, "my-messages-week-loading"), undefined);
  });
}

test("two Refreshes in a row: the first days answer does not release the week early and the week reads once", async t => {
  const { history, state } = queuedDaysHistory();
  const { draw, one, h } = fixture(t, { historyRpc: history, clock: () => FROZEN });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  const before = state.weekReads;

  let release1;
  let release2;
  state.gates.push(new Promise(resolve => { release1 = resolve; }));
  state.gates.push(new Promise(resolve => { release2 = resolve; }));
  state.answered = true;
  one(tree, "my-messages-screen-refresh").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-screen-refresh").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.equal(state.daysCalls, 3, "two refreshes ask days twice more");
  assert.equal(state.weekReads, before, "no week read while both days calls are pending");
  assert.ok(one(tree, "my-messages-week-loading"));

  release1();
  await flush();
  tree = draw();
  assert.equal(state.weekReads, before, "the first answer does not release the week while the second refresh is pending");
  assert.ok(one(tree, "my-messages-week-loading"));

  release2();
  await flush();
  await flush();
  tree = draw();
  assert.equal(state.weekReads, before + 1, "the week is read once after the second answer");
  assert.ok(h.text(one(tree, "my-messages-week-count")).includes("Decisions this week: 2"));
  assert.equal(one(tree, "my-messages-week-loading"), undefined);
});

test("two Refreshes in a row: a late first days answer does not read the week again or leave it stuck", async t => {
  const { history, state } = queuedDaysHistory();
  const { draw, one, h } = fixture(t, { historyRpc: history, clock: () => FROZEN });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  const before = state.weekReads;

  let release1;
  let release2;
  state.gates.push(new Promise(resolve => { release1 = resolve; }));
  state.gates.push(new Promise(resolve => { release2 = resolve; }));
  state.answered = true;
  one(tree, "my-messages-screen-refresh").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-screen-refresh").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.equal(state.weekReads, before);

  release2();
  await flush();
  await flush();
  tree = draw();
  assert.equal(state.weekReads, before + 1, "the later answer releases the week once");
  assert.ok(h.text(one(tree, "my-messages-week-count")).includes("Decisions this week: 2"));

  release1();
  await flush();
  await flush();
  tree = draw();
  assert.equal(state.weekReads, before + 1, "the late first answer does not read the week again");
  assert.equal(one(tree, "my-messages-week-loading"), undefined);
});

test("changing the week while a refresh's days answer is pending reads only the new week", async t => {
  const state = { stored: false, answered: false, gate: null };
  const dayCalls = new Map();
  const history = historyFor(daysResult({ [dayKey(0)]: 1 }), {});
  history.days = async () => {
    if (state.gate) await state.gate;
    if (state.answered) state.stored = true;
    return daysResult({ [dayKey(0)]: 1 });
  };
  history.day = async input => {
    dayCalls.set(input.day, (dayCalls.get(input.day) ?? 0) + 1);
    let decisions = [];
    if (input.day === dayKey(-1)) {
      decisions = [state.stored
        ? weekDecision({ at: at(-1, 10), letter: "B", optionText: "New pick", text: "1B" })
        : weekDecision({ at: at(-1, 9), optionText: "Old pick" })];
    }
    if (input.day === "2026-03-04") {
      decisions = [weekDecision({ at: new Date(2026, 2, 4, 9).getTime(), optionText: "Prev pick" })];
    }
    return dayResult([], { decisions });
  };
  const { draw, one, h } = fixture(t, { historyRpc: history, clock: () => FROZEN });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  const oldWeek = dayCalls.get(dayKey(-1)) ?? 0;
  const prevWeek = dayCalls.get("2026-03-04") ?? 0;

  let release;
  state.gate = new Promise(resolve => { release = resolve; });
  state.answered = true;
  one(tree, "my-messages-screen-refresh").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-prev").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.equal(dayCalls.get("2026-03-04") ?? 0, prevWeek, "the new week is not read while the days answer is pending");
  assert.equal(dayCalls.get(dayKey(-1)) ?? 0, oldWeek);
  assert.ok(one(tree, "my-messages-week-loading"));
  release();
  state.gate = null;
  await flush();
  await flush();
  tree = draw();
  assert.equal(dayCalls.get("2026-03-04"), prevWeek + 1, "only the new week is read after the answer");
  assert.equal(dayCalls.get(dayKey(-1)), oldWeek, "the week that was left is not read late");
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("Prev pick"));
  assert.equal(one(tree, "my-messages-week-loading"), undefined);
});

test("closing the week while a refresh's days answer is pending sends no late week read", async t => {
  const { history, state } = queuedDaysHistory();
  const { draw, one } = fixture(t, { historyRpc: history, clock: () => FROZEN });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  const before = state.weekReads;

  let release;
  state.gates.push(new Promise(resolve => { release = resolve; }));
  state.answered = true;
  one(tree, "my-messages-screen-refresh").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.equal(state.weekReads, before);
  assert.ok(one(tree, "my-messages-week-loading"));
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.equal(one(tree, "my-messages-decision-week"), undefined, "the week is closed");
  release();
  await flush();
  await flush();
  tree = draw();
  assert.equal(state.weekReads, before, "a closed week is not read when the days answer arrives");
  assert.equal(one(tree, "my-messages-decision-week"), undefined);
});

test("opening the week with no refresh in flight reads it without a wait", async t => {
  const { history, dayCalls } = countingHistory(day => (day === dayKey(-1)
    ? [weekDecision({ at: at(-1, 9), optionText: "Old pick" })]
    : []));
  const { draw, one, h } = fixture(t, { historyRpc: history, clock: () => FROZEN });
  let tree = draw();
  await flush();
  tree = draw();
  const before = dayCalls.get(dayKey(-1)) ?? 0;
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  assert.equal(dayCalls.get(dayKey(-1)), before + 1, "the week read starts right away");
  await flush();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-decision-week")).includes("Old pick"));
});
