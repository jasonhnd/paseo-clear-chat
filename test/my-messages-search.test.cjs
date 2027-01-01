const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const searchModule = tsModules.load(join(repositoryRoot, "client/my-messages-search.ts"));

const FROZEN = new Date(2026, 2, 15, 12).getTime();
const settle = () => new Promise(resolve => setImmediate(resolve));
const flush = async () => { await settle(); await settle(); await settle(); };

function fakeTimers() {
  const queue = [];
  const handles = new Map();
  let nextHandle = 1;
  return {
    set(callback, ms) {
      const handle = nextHandle++;
      handles.set(handle, { callback, ms, cancelled: false });
      queue.push(handle);
      return handle;
    },
    clear(handle) {
      const entry = handles.get(handle);
      if (entry) entry.cancelled = true;
    },
    runAll() {
      const ready = queue.splice(0);
      for (const handle of ready) {
        const entry = handles.get(handle);
        // The calendar screen arms one midnight timer in the same table; only the
        // search pause (a few hundred milliseconds) is what a test run should fire.
        if (entry && !entry.cancelled && entry.ms < 1_000) entry.callback();
      }
    },
    pending() {
      return queue.filter(handle => {
        const entry = handles.get(handle);
        return !entry?.cancelled && entry.ms < 1_000;
      }).length;
    },
  };
}

function readySnapshot(overrides = {}) {
  return {
    total: 1,
    results: [{
      kind: "message",
      agentId: "agent-a",
      at: Date.UTC(2026, 2, 10, 3, 0, 0),
      title: "Project log",
      text: "the plan needs a decision",
      snippet: "the plan needs a decision",
      matchStart: 4,
      matchLength: 4,
      matchedField: null,
      ...(overrides.hit ?? {}),
    }],
    truncated: false,
    unreadableMonths: [],
    archiveError: false,
    timelinePartial: false,
    timelinePartialConversations: [],
    countOnlyMonths: [],
    decisionBackfillPending: false,
    matchMs: 3,
    ...overrides,
  };
}

function status(value) {
  return Promise.resolve({ status: "ready", snapshot: value });
}

function manyHits(count) {
  return Array.from({ length: count }, (_, index) => ({
    kind: "message",
    agentId: "agent-a",
    at: Date.UTC(2026, 2, 10, 3, 0, 0) - index * 1000,
    title: "Project log",
    text: `the plan item ${index}`,
    snippet: `the plan item ${index}`,
    matchStart: 4,
    matchLength: 4,
    matchedField: null,
  }));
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

/** True when a ScrollView or FlatList sits between the result node and the root. */
function scrollableAncestor(tree, target) {
  const path = pathTo(tree, target);
  if (!path) return false;
  return path.some(node => node.type === "ScrollView" || node.type === "Native.FlatList");
}

function keyEvent(key, extra = {}) {
  const proto = { preventDefault() { this.defaultPrevented = true; } };
  const event = Object.create(proto);
  event.nativeEvent = { key, ...extra };
  return event;
}

test("the controller waits for the pause, needs two characters and clears on demand", async () => {
  const calls = [];
  const timers = fakeTimers();
  const controller = searchModule.createMyMessagesSearch(query => {
    calls.push(query);
    return status(readySnapshot());
  }, { timers });
  const states = [];
  controller.subscribe(() => states.push(controller.getState()));

  controller.input("h");
  assert.equal(controller.getState().status, "idle", "one character is not a search");
  assert.equal(timers.pending(), 0);
  assert.deepEqual(calls, []);

  controller.input("he");
  assert.equal(controller.getState().status, "waiting");
  assert.equal(timers.pending(), 1, "the call waits for the pause");
  assert.deepEqual(calls, []);
  timers.runAll();
  await flush();
  assert.deepEqual(calls, ["he"]);
  assert.equal(controller.getState().status, "ready");
  assert.equal(controller.getState().total, 1);
  assert.ok(states.length >= 2, "listeners hear the waiting and ready states");

  controller.input("next query");
  assert.equal(controller.getState().results.length, 0, "an older query's hits are dropped");
  controller.clear();
  assert.equal(controller.getState().status, "idle");
  assert.equal(controller.getState().total, 0);
  assert.equal(timers.pending(), 0);
});

test("a slow answer to an older query never lands on the newer one", async () => {
  const pending = [];
  const timers = fakeTimers();
  const controller = searchModule.createMyMessagesSearch(query => new Promise(resolve => {
    pending.push({ query, resolve });
  }), { timers });

  controller.input("first");
  timers.runAll();
  assert.equal(pending.length, 1);
  controller.input("second");
  timers.runAll();
  assert.equal(pending.length, 2);
  assert.equal(pending[1].query, "second");

  pending[1].resolve({ status: "ready", snapshot: readySnapshot({ hit: { text: "second", snippet: "second", matchStart: 0, matchLength: 6 } }) });
  await flush();
  assert.equal(controller.getState().query, "second");
  assert.equal(controller.getState().results[0].snippet, "second");

  pending[0].resolve({ status: "ready", snapshot: readySnapshot({ hit: { text: "first", snippet: "first", matchStart: 0, matchLength: 5 } }) });
  await flush();
  assert.equal(controller.getState().query, "second", "the old answer is discarded");
  assert.equal(controller.getState().results[0].snippet, "second");

  // Clearing while the newer call is still in flight discards that answer too.
  controller.input("third");
  timers.runAll();
  const third = pending[2];
  controller.clear();
  third.resolve({ status: "ready", snapshot: readySnapshot() });
  await flush();
  assert.equal(controller.getState().status, "idle");
});

test("a failed or unsupported call is reported, not thrown", async () => {
  const timers = fakeTimers();
  const failing = searchModule.createMyMessagesSearch(async () => ({ status: "error" }), { timers });
  failing.input("query");
  timers.runAll();
  await flush();
  assert.equal(failing.getState().status, "error");

  const throwing = searchModule.createMyMessagesSearch(async () => { throw new Error("offline"); }, { timers });
  throwing.input("query");
  timers.runAll();
  await flush();
  assert.equal(throwing.getState().status, "error");

  const missing = searchModule.createMyMessagesSearch(null, { timers });
  missing.input("query");
  assert.equal(missing.getState().status, "unsupported");
  assert.equal(timers.pending(), 0, "nothing is scheduled when the host cannot search");
});

test("every new query resets the notices from the previous answer", async () => {
  const timers = fakeTimers();
  const controller = searchModule.createMyMessagesSearch(async () => status(readySnapshot({
    timelinePartial: true,
    timelinePartialConversations: [{ agentId: "claude-agent", title: "Claude build" }],
    countOnlyMonths: ["2026-05"],
    decisionBackfillPending: true,
  })), { timers });
  controller.input("first");
  timers.runAll();
  await flush();
  assert.equal(controller.getState().timelinePartial, true);

  controller.input("second");
  const waiting = controller.getState();
  assert.equal(waiting.status, "waiting");
  assert.equal(waiting.timelinePartial, false);
  assert.deepEqual(waiting.timelinePartialConversations, []);
  assert.deepEqual(waiting.countOnlyMonths, []);
  assert.equal(waiting.decisionBackfillPending, false);
  assert.equal(controller.getState().results.length, 0);
});

function dayKey(offset) {
  const date = new Date(2026, 2, 15 + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function daysResult(entries) {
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
  };
}

function dayResult(rows = []) {
  return { rows, counted: [], directoryPartial: false, fromCache: 0 };
}

const screenProps = {
  host: { id: "host", label: "Host" },
  layout: { compact: false, platform: "web" },
  theme: { colors: {} },
  params: {},
};

function fixture(t, options = {}) {
  const { search, locale = "en", compact = false, platform = "web" } = options;
  const opened = [];
  const timers = fakeTimers();
  const dayCalls = [];
  const paseo = {
    agents: {
      async list() {
        return {
          entries: [{ agent: { id: "agent-a", title: "Project log", lastUserMessageAt: "2026-03-15T03:00:00.000Z" } }],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return { timeline: { async refetch() { return { entries: [], hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null }; } } };
      },
    },
  };
  const h = createToolHarness(platform, {
    paseo,
    ui: { SidebarRow: "Host.SidebarRow" },
    locale,
    historyRpc: {
      days: async () => daysResult({ [dayKey(-10)]: 1, [dayKey(0)]: 1 }),
      day: async input => { dayCalls.push(input); return dayResult(); },
      ...(search ? { search } : {}),
    },
  });
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesClock(() => FROZEN);
  clock.setMyMessagesTimers(timers);
  t.after(() => { h.unmount(); h.dispose(); clock.setMyMessagesClock(null); clock.setMyMessagesTimers(null); });

  const screens = new Map();
  const stop = h.load("client/my-messages-screen-registration.tsx").registerMyMessagesScreen({
    addScreen(screen) { screens.set(screen.id, screen); return () => {}; },
    addSidebarHeaderItem: () => () => {},
  });
  t.after(stop);
  const screen = [...screens.values()][0];
  const draw = () => h.draw({
    type: screen.Component,
    props: {
      ...screenProps,
      layout: { ...screenProps.layout, compact },
      navigation: { openAgent: value => opened.push(value) },
    },
  });
  const all = (tree, id) => h.nodes(tree, node => node.props.testID === id);
  const one = (tree, id) => all(tree, id)[0];
  return { h, draw, all, one, timers, opened, dayCalls };
}

test("the search box is at the top, searches after the pause and shows the highlighted hit", async t => {
  const calls = [];
  const { draw, one, h, timers, opened } = fixture(t, {
    search: async input => { calls.push(input); return readySnapshot({ total: 2, results: [
      {
        kind: "message", agentId: "agent-a", at: new Date(2026, 2, 10, 9, 30).getTime(),
        title: "Project log", text: "the plan needs a decision",
        snippet: "the plan needs a decision", matchStart: 4, matchLength: 4, matchedField: null,
      },
      {
        kind: "decision", agentId: "agent-a", at: new Date(2026, 2, 9, 8, 0).getTime(),
        title: "Deploy log", text: "1B",
        snippet: "Choose the deployment plan", matchStart: 15, matchLength: 10,
        matchedField: "questionTitle",
        decision: {
          at: new Date(2026, 2, 9, 8, 0).getTime(), agentId: "agent-a", title: "Deploy log",
          question: 1, questionTitle: "Choose the deployment plan", letter: "B",
          optionText: "Roll out on Friday", note: null, source: "card", unmatched: false, text: "1B",
        },
      },
    ] }); },
  });

  draw();
  await flush();
  const box = one(draw(), "my-messages-search");
  assert.ok(box, "the box is on the page");
  const input = one(draw(), "my-messages-search-input");
  assert.equal(input.props.placeholder, "Search what I said");
  input.props.onChangeText("plan");
  assert.equal(timers.pending(), 1, "one call waits for the pause");
  assert.deepEqual(calls, []);
  timers.runAll();
  await flush();
  assert.deepEqual(calls.map(call => call.query), ["plan"]);

  const tree = draw();
  assert.equal(h.text(one(tree, "my-messages-search-summary")), "Found 2");
  assert.equal(h.text(one(tree, "my-messages-search-hit")), "plan");
  assert.equal(h.text(one(tree, "my-messages-search-decision-tag")), "Decision");
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-search-result").length, 2);
  assert.ok(!one(tree, "my-messages-screen-summary"), "the calendar list is replaced while searching");

  one(tree, "my-messages-search-open").props.onPress();
  assert.deepEqual(opened, [{ agentId: "agent-a", serverId: "host" }], "a hit opens its conversation");
});

test("What I said search decision rows show question titles as plain text", async t => {
  const titles = [
    "Which *cache* should the storefront keep?",
    "Run `code` and read the [guide](https://example.com)?",
    "Which plan?",
  ];
  const results = manyHits(titles.length).map((hit, index) => ({
    ...hit,
    kind: "decision",
    text: "1A",
    matchedField: "optionText",
    decision: {
      at: hit.at, agentId: hit.agentId, title: hit.title,
      question: 1, questionTitle: titles[index], letter: "A", optionText: hit.snippet,
      note: null, source: "card", unmatched: false, text: "1A",
    },
  }));
  const { h, draw, all, one, timers } = fixture(t, {
    search: async () => readySnapshot({ total: results.length, results }),
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  const questions = all(draw(), "my-messages-search-open").map(row =>
    h.nodes(row, node => node.type === "Text" && node.props.numberOfLines === 2)[0]);
  assert.deepEqual(questions.map(question => question.props.children), [
    "Which cache should the storefront keep?", "Run code and read the guide?", "Which plan?",
  ]);
});

test("a decision hit shows the note its answer carried", async t => {
  const hit = manyHits(1)[0];
  const results = [{
    ...hit,
    kind: "decision",
    text: "1A",
    matchedField: null,
    decision: {
      at: hit.at, agentId: hit.agentId, title: hit.title,
      question: 1, questionTitle: "Which plan?", letter: "A", optionText: "Roll out on Friday",
      note: "先备份，再发", source: "card", unmatched: false, text: "1A (先备份，再发)",
    },
  }];
  const { h, draw, one, timers } = fixture(t, {
    search: async () => readySnapshot({ total: results.length, results }),
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  const tree = draw();
  assert.equal(h.text(one(tree, "my-messages-search-note")), "Added: 先备份，再发");
  assert.match(one(tree, "my-messages-search-open").props.accessibilityLabel, /Added: 先备份，再发/);
});

test("clearing the box and pressing Escape return the page to the calendar", async t => {
  const { draw, one, timers } = fixture(t, { search: async () => readySnapshot() });
  draw();
  await flush();
  let input = one(draw(), "my-messages-search-input");
  input.props.onChangeText("plan");
  timers.runAll();
  await flush();
  assert.ok(one(draw(), "my-messages-search-results"));

  one(draw(), "my-messages-search-clear").props.onPress();
  assert.ok(one(draw(), "my-messages-screen-summary"), "the calendar list is back");

  input = one(draw(), "my-messages-search-input");
  input.props.onChangeText("plan");
  timers.runAll();
  await flush();
  // A real key event: preventDefault is a prototype method that depends on `this`.
  const proto = { preventDefault() { this.defaultPrevented = true; } };
  const escape = Object.create(proto);
  escape.nativeEvent = { key: "Escape" };
  one(draw(), "my-messages-search-input").props.onKeyPress(escape);
  assert.equal(escape.defaultPrevented, undefined);
  assert.ok(one(draw(), "my-messages-screen-summary"), "Escape restores the calendar list");
});

test("the date on a hit clears the search and selects that day", async t => {
  const hitAt = new Date(2026, 2, 10, 9, 30).getTime();
  const { draw, one, timers, dayCalls } = fixture(t, {
    search: async () => readySnapshot({ hit: { at: hitAt } }),
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  const date = one(draw(), "my-messages-search-date");
  assert.ok(date);
  date.props.onPress();
  await flush();
  assert.ok(one(draw(), "my-messages-screen-summary"), "the search panel is gone");
  assert.ok(dayCalls.some(call => call.day === "2026-03-10"), "the calendar read that day");
});

test("truncated and unreadable results say so", async t => {
  const { draw, one, timers, h } = fixture(t, {
    search: async () => readySnapshot({
      total: 205,
      truncated: true,
      unreadableMonths: ["2026-02"],
      archiveError: true,
    }),
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  const tree = draw();
  assert.equal(h.text(one(tree, "my-messages-search-truncated")), "Showing the latest 200 only");
  assert.equal(h.text(one(tree, "my-messages-search-unreadable")), "Some months could not be read: 2026-02.");
});

test("the placeholder is translated into all three languages", async t => {
  const { draw, one, h } = fixture(t, { search: async () => readySnapshot() });
  const expected = {
    en: "Search what I said",
    "zh-CN": "搜索我说过的话",
    ja: "自分の発言を検索",
  };
  for (const [locale, placeholder] of Object.entries(expected)) {
    h.setLocale(locale);
    draw();
    await flush();
    assert.equal(one(draw(), "my-messages-search-input").props.placeholder, placeholder, locale);
  }
});

test("a host without the search method keeps the calendar and shows no box", async t => {
  const { draw, one, h } = fixture(t, { search: null });
  draw();
  await flush();
  assert.equal(one(draw(), "my-messages-search"), undefined);
  assert.ok(one(draw(), "my-messages-screen-summary"), "the calendar still renders");
  assert.equal(h.text(one(draw(), "my-messages-screen-summary")).length > 0, true);
});

test("the narrow page keeps the search box outside its one-page scroll", async t => {
  const { draw, one, h } = fixture(t, { searchPlaceholder: true, search: async () => readySnapshot(), compact: true });
  draw();
  await flush();
  const tree = draw();
  const box = one(tree, "my-messages-search");
  const scroll = one(tree, "my-messages-calendar-page-scroll");
  assert.ok(box && scroll);
  const inside = h.nodes(scroll, node => node === box);
  assert.equal(inside.length, 0, "the box sits above the scroll, not inside it");
});

test("the wide result list has its own scroll container", async t => {
  const { draw, one, timers } = fixture(t, {
    search: async () => readySnapshot({ total: 30, results: manyHits(30) }),
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  const tree = draw();
  const results = one(tree, "my-messages-search-results");
  assert.ok(results);
  assert.equal(scrollableAncestor(tree, results), true, "the rows sit inside a scrollable container");
  assert.ok(one(tree, "my-messages-search-scroll"));
});

test("on a narrow page the search results replace the calendar so the count is visible", async t => {
  const { draw, one, timers } = fixture(t, {
    compact: true,
    search: async () => readySnapshot({ total: 30, results: manyHits(30) }),
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  const tree = draw();
  assert.ok(one(tree, "my-messages-search-summary"));
  assert.equal(one(tree, "my-messages-calendar-legend"), undefined, "the calendar is out of the way while searching");
  one(draw(), "my-messages-search-clear").props.onPress();
  assert.ok(one(draw(), "my-messages-calendar-legend"), "clearing brings the calendar back");
});

test("Escape on the page, not only in the box, returns to the calendar", async t => {
  const { draw, one, timers } = fixture(t, { search: async () => readySnapshot() });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  assert.ok(one(draw(), "my-messages-search-results"));

  const escape = keyEvent("Escape");
  one(draw(), "my-messages-screen-root").props.onKeyDown(escape);
  assert.equal(escape.defaultPrevented, true);
  assert.ok(one(draw(), "my-messages-screen-summary"), "the calendar list is back");

  // An IME's Escape cancels a candidate, not the query.
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  const composing = keyEvent("Escape", { isComposing: true });
  one(draw(), "my-messages-screen-root").props.onKeyDown(composing);
  assert.ok(one(draw(), "my-messages-search-results"), "the query survives an IME Escape");
});

test("the date control has a touch-sized target on a narrow page", async t => {
  const { draw, one, timers } = fixture(t, {
    compact: true,
    search: async () => readySnapshot({ hit: { at: new Date(2026, 2, 10, 9, 30).getTime() } }),
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  const date = one(draw(), "my-messages-search-date");
  assert.equal(date.props.style.minHeight, 44);
});

test("a host that reports no search method hides the box instead of failing every search", async t => {
  const unavailable = Object.assign(new Error("no such method"), { code: "METHOD_NOT_FOUND" });
  const { draw, one, timers } = fixture(t, { search: async () => { throw unavailable; } });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  const tree = draw();
  assert.equal(one(tree, "my-messages-search"), undefined);
  assert.ok(one(tree, "my-messages-screen-summary"), "the calendar still works");
});

test("the top notices cover timeline, count-only and pending decisions", async t => {
  const { draw, one, timers, h } = fixture(t, {
    search: async () => readySnapshot({
      total: 1,
      results: manyHits(1),
      timelinePartial: true,
      timelinePartialConversations: [{ agentId: "claude-agent", title: "Claude build" }],
      countOnlyMonths: ["2026-05"],
      decisionBackfillPending: true,
    }),
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  const tree = draw();
  assert.equal(h.text(one(tree, "my-messages-search-timeline-partial")),
    "Some conversations were not fully searched: Claude build. Their older messages may be missing.");
  assert.equal(h.text(one(tree, "my-messages-search-count-only")),
    "Some messages in 2026-05 are stored as counts only; other messages in those months can still be searched.");
  assert.equal(h.text(one(tree, "my-messages-search-decisions-pending")),
    "Some older decisions are still being recorded.");
});

test("the partial notice names at most five conversations and counts the rest", async t => {
  const conversations = Array.from({ length: 7 }, (_, index) => ({
    agentId: `slow-${index}`, title: `Slow ${index}`,
  }));
  const { draw, one, timers, h } = fixture(t, {
    search: async () => readySnapshot({
      total: 1,
      results: manyHits(1),
      timelinePartial: true,
      timelinePartialConversations: conversations,
    }),
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  assert.equal(h.text(one(draw(), "my-messages-search-timeline-partial")),
    "Some conversations were not fully searched: Slow 0, Slow 1, Slow 2, Slow 3, Slow 4 and 2 more. Their older messages may be missing.");
});

test("stopping the controller drops an answer still in flight", async () => {
  const pending = [];
  const timers = fakeTimers();
  const controller = searchModule.createMyMessagesSearch(query => new Promise(resolve => {
    pending.push({ query, resolve });
  }), { timers });
  let emits = 0;
  controller.subscribe(() => { emits += 1; });
  controller.input("query");
  timers.runAll();
  const before = controller.getState();
  const countBefore = emits;
  controller.stop();
  pending[0].resolve({ status: "ready", snapshot: readySnapshot() });
  await flush();
  assert.equal(controller.getState(), before, "a stopped controller does not publish");
  assert.equal(emits, countBefore, "listeners were released");
});

function hitAt(at, text, extra = {}) {
  return {
    kind: "message",
    agentId: "agent-a",
    at,
    title: "Project log",
    text,
    snippet: text,
    matchStart: 0,
    matchLength: Math.min(2, text.length),
    matchedField: null,
    ...extra,
  };
}

test("continueSearch sends the same query at once and keeps the hits the new answer lost", async () => {
  const calls = [];
  const timers = fakeTimers();
  const duplicate = hitAt(2000, "needle duplicate");
  const older = hitAt(3000, "needle older");
  const answers = [
    readySnapshot({
      total: 2, results: [older, duplicate], timelinePartial: true,
      timelinePartialConversations: [{ agentId: "claude-agent", title: "Claude build" }],
      unreadableMonths: ["2026-02"], archiveError: true, countOnlyMonths: ["2026-05"], decisionBackfillPending: true,
    }),
    readySnapshot({
      total: 2, results: [hitAt(4000, "needle new"), duplicate], timelinePartial: true,
      timelinePartialConversations: [{ agentId: "claude-agent", title: "Claude build" }],
    }),
  ];
  const controller = searchModule.createMyMessagesSearch(query => {
    calls.push(query);
    return status(answers[Math.min(calls.length - 1, answers.length - 1)]);
  }, { timers });
  controller.input("needle");
  timers.runAll();
  await flush();
  assert.equal(controller.getState().timelinePartial, true);

  controller.continueSearch();
  assert.equal(calls.length, 2, "the continuation goes out at once, without a pause");
  assert.equal(timers.pending(), 0, "no pause is scheduled");
  const busy = controller.getState();
  assert.equal(busy.continuing, true);
  assert.equal(busy.status, "ready", "the old answer stays on the page while continuing");
  assert.deepEqual(busy.results.map(hit => hit.text), ["needle older", "needle duplicate"]);
  await flush();

  const state = controller.getState();
  assert.equal(calls[1], "needle", "the same query is asked again");
  assert.equal(state.continuing, false);
  assert.deepEqual(state.results.map(hit => hit.text), ["needle new", "needle older", "needle duplicate"],
    "the hit the new answer lost is kept once and the duplicate is not repeated");
  assert.equal(state.total, 3, "the count covers every distinct hit known");
  assert.equal(state.truncated, false);
  assert.deepEqual(state.countOnlyMonths, [], "the warnings follow the new answer");
  assert.equal(state.decisionBackfillPending, false);
  assert.deepEqual(state.unreadableMonths, []);
  assert.equal(state.archiveError, false);
  assert.equal(state.timelinePartial, true, "still partial, so the button stays");
});

test("continueSearch needs a ready partial answer and sends one call at a time", async () => {
  const calls = [];
  const pending = [];
  const timers = fakeTimers();
  const controller = searchModule.createMyMessagesSearch(query => {
    calls.push(query);
    return new Promise(resolve => pending.push(resolve));
  }, { timers });
  controller.input("needle");
  assert.equal(controller.continueSearch(), undefined);
  assert.equal(calls.length, 0, "nothing is continued before an answer is ready");
  timers.runAll();
  pending[0]({ status: "ready", snapshot: readySnapshot() });
  await flush();
  controller.continueSearch();
  assert.equal(calls.length, 1, "a complete answer has nothing to continue");
  controller.input("other");
  timers.runAll();
  pending[1]({ status: "ready", snapshot: readySnapshot({ timelinePartial: true }) });
  await flush();
  assert.equal(calls.length, 2);
  controller.continueSearch();
  controller.continueSearch();
  controller.continueSearch();
  assert.equal(calls.length, 3, "a second press while one runs is ignored");
  pending[2]({ status: "ready", snapshot: readySnapshot({ timelinePartial: false }) });
  await flush();
  assert.equal(controller.getState().continuing, false);
  controller.continueSearch();
  assert.equal(calls.length, 3, "no button means no continuation");
});

test("typing, clearing or a date jump cancels a continuation in flight", async () => {
  const pending = [];
  const timers = fakeTimers();
  const controller = searchModule.createMyMessagesSearch(query => new Promise(resolve => pending.push({ query, resolve })), { timers });
  const partial = { status: "ready", snapshot: readySnapshot({ timelinePartial: true }) };
  controller.input("needle");
  timers.runAll();
  pending[0].resolve(partial);
  await flush();
  controller.continueSearch();
  controller.input("other");
  pending[1].resolve({ status: "ready", snapshot: readySnapshot({ results: [hitAt(9000, "other hit")], total: 1 }) });
  await flush();
  assert.equal(controller.getState().query, "other");
  assert.equal(controller.getState().status, "waiting", "a late continuation answer is dropped");
  assert.equal(controller.getState().continuing, false);
  assert.equal(controller.getState().results.length, 0);

  timers.runAll();
  pending[2].resolve(partial);
  await flush();
  controller.continueSearch();
  controller.clear();
  pending[3].resolve({ status: "ready", snapshot: readySnapshot({ results: [hitAt(10000, "late hit")], total: 1 }) });
  await flush();
  assert.equal(controller.getState().status, "idle");
  assert.deepEqual(controller.getState().results, []);
});

test("a failed continuation keeps the old hits and allows another press", async () => {
  const timers = fakeTimers();
  const answers = [
    { status: "ready", snapshot: readySnapshot({ total: 1, results: [hitAt(3000, "needle old")], timelinePartial: true }) },
    { status: "error" },
    { status: "ready", snapshot: readySnapshot({ total: 2, results: [hitAt(4000, "needle new"), hitAt(3000, "needle old")], timelinePartial: false }) },
  ];
  let call = 0;
  const controller = searchModule.createMyMessagesSearch(async () => answers[Math.min(call++, answers.length - 1)], { timers });
  controller.input("needle");
  timers.runAll();
  await flush();
  controller.continueSearch();
  await flush();
  let state = controller.getState();
  assert.equal(state.status, "ready", "the old answer stays");
  assert.deepEqual(state.results.map(hit => hit.text), ["needle old"]);
  assert.equal(state.timelinePartial, true, "the partial notice stays");
  assert.equal(state.continuing, false);
  assert.equal(state.continueError, true, "the screen can say this try did not finish");

  controller.continueSearch();
  await flush();
  state = controller.getState();
  assert.equal(state.continueError, false);
  assert.deepEqual(state.results.map(hit => hit.text), ["needle new", "needle old"]);
  assert.equal(state.timelinePartial, false);
});

test("a thrown continuation is a failed try, a denied one is the denied state", async () => {
  const timers = fakeTimers();
  let call = 0;
  const controller = searchModule.createMyMessagesSearch(async () => {
    call += 1;
    if (call === 1) return { status: "ready", snapshot: readySnapshot({ timelinePartial: true }) };
    if (call === 2) throw new Error("offline");
    return { status: "denied" };
  }, { timers });
  controller.input("needle");
  timers.runAll();
  await flush();
  controller.continueSearch();
  await flush();
  assert.equal(controller.getState().status, "ready");
  assert.equal(controller.getState().continueError, true);
  assert.equal(controller.getState().results.length, 1);

  controller.continueSearch();
  await flush();
  assert.equal(controller.getState().status, "denied");
  assert.deepEqual(controller.getState().results, []);
  assert.equal(controller.getState().continuing, false);
});

test("a continued answer never shows more than the result limit and says when it is cut", async () => {
  const timers = fakeTimers();
  const previous = manyHits(200);
  const answers = [
    readySnapshot({ total: 200, results: previous, timelinePartial: true }),
    readySnapshot({ total: 1, results: [hitAt(previous[0].at + 5000, "needle newest")], timelinePartial: true }),
  ];
  let call = 0;
  const controller = searchModule.createMyMessagesSearch(async () => ({
    status: "ready", snapshot: answers[Math.min(call++, 1)],
  }), { timers });
  controller.input("plan");
  timers.runAll();
  await flush();
  controller.continueSearch();
  await flush();
  const state = controller.getState();
  assert.equal(state.results.length, 200);
  assert.equal(state.results[0].text, "needle newest");
  assert.equal(state.total, 201);
  assert.equal(state.truncated, true);
});

test("a partial search offers Keep searching, which disables itself while it runs", async t => {
  const calls = [];
  const pending = [];
  const { h, draw, one, timers } = fixture(t, {
    search: input => {
      calls.push(input);
      return new Promise(resolve => pending.push(resolve));
    },
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  pending[0](readySnapshot({
    total: 2, results: manyHits(2), timelinePartial: true,
    timelinePartialConversations: [{ agentId: "claude-agent", title: "Claude build" }],
  }));
  await flush();
  let tree = draw();
  const button = one(tree, "my-messages-search-continue");
  assert.ok(button, "the button sits under the partial notice");
  assert.equal(h.text(button), "Keep searching");
  assert.equal(button.props.accessibilityLabel, "Keep searching");
  assert.equal(button.props.accessibilityState.disabled, false);
  assert.equal(button.props.accessibilityRole, "button");
  button.props.onPress();
  await flush();
  tree = draw();
  const busy = one(tree, "my-messages-search-continue");
  assert.equal(calls.length, 2, "pressing asks the same query again");
  assert.equal(busy.props.disabled, true);
  assert.equal(busy.props.accessibilityState.disabled, true);
  assert.equal(busy.props.accessibilityLabel, "Continuing…");
  assert.equal(h.text(busy), "Continuing…");
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-search-result").length, 2,
    "the old rows stay while the continuation runs");
  pending[1](readySnapshot({ total: 1, results: manyHits(1), timelinePartial: false }));
  await flush();
  tree = draw();
  assert.equal(one(tree, "my-messages-search-continue"), undefined,
    "the button leaves once nothing is missing");
});

test("a failed continuation shows a short retry line and keeps the button and notice", async t => {
  let call = 0;
  const { h, draw, one, timers } = fixture(t, {
    search: async () => {
      call += 1;
      if (call === 1) return readySnapshot({ total: 1, results: manyHits(1), timelinePartial: true });
      if (call === 2) return { status: "error" };
      return readySnapshot({ total: 1, results: manyHits(1), timelinePartial: false });
    },
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  one(draw(), "my-messages-search-continue").props.onPress();
  await flush();
  const tree = draw();
  assert.ok(one(tree, "my-messages-search-timeline-partial"), "the partial notice stays");
  assert.equal(h.text(one(tree, "my-messages-search-continue-error")), "This try did not finish; press again.");
  const button = one(tree, "my-messages-search-continue");
  assert.equal(button.props.disabled, false, "the button can be pressed again");
  button.props.onPress();
  await flush();
  assert.equal(one(draw(), "my-messages-search-continue"), undefined);
});

test("the continue button has a 44 pixel target on a narrow page", async t => {
  const { draw, one, timers } = fixture(t, {
    compact: true,
    search: async () => readySnapshot({ total: 1, results: manyHits(1), timelinePartial: true }),
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  const button = one(draw(), "my-messages-search-continue");
  assert.equal(button.props.style.minHeight, 44);
  assert.equal(button.props.style.minWidth, 44);
});

test("the continue control is translated into all three languages", async t => {
  const languages = [
    ["en", "Keep searching", "Continuing…", "This try did not finish; press again."],
    ["zh-CN", "继续搜", "正在继续搜…", "这次没搜成，再点一次"],
    ["ja", "検索を続ける", "検索を続けています…", "今回は完了しませんでした。もう一度押してください。"],
  ];
  for (const [locale, idle, busy, failed] of languages) {
    const pending = [];
    const { draw, one, h, timers } = fixture(t, {
      locale,
      search: () => new Promise(resolve => pending.push(resolve)),
    });
    draw();
    await flush();
    one(draw(), "my-messages-search-input").props.onChangeText("plan");
    timers.runAll();
    pending[0](readySnapshot({ total: 1, results: manyHits(1), timelinePartial: true }));
    await flush();
    assert.equal(h.text(one(draw(), "my-messages-search-continue")), idle, locale);
    one(draw(), "my-messages-search-continue").props.onPress();
    await flush();
    assert.equal(h.text(one(draw(), "my-messages-search-continue")), busy, locale);
    pending[1]({ status: "error" });
    await flush();
    assert.equal(h.text(one(draw(), "my-messages-search-continue-error")), failed, locale);
  }
});

test("a fresh partial answer carries the continuation flag and a press makes the answer a continued one", async () => {
  const timers = fakeTimers();
  const partial = () => readySnapshot({
    total: 2, results: [hitAt(3000, "needle old"), hitAt(2000, "needle older")],
    timelinePartial: true,
    timelinePartialConversations: [{ agentId: "claude-agent", title: "Claude build" }],
    timelineContinuable: false,
  });
  const calls = [];
  const controller = searchModule.createMyMessagesSearch(async () => {
    calls.push("call");
    return { status: "ready", snapshot: partial() };
  }, { timers });
  controller.input("needle");
  timers.runAll();
  await flush();
  let state = controller.getState();
  assert.equal(state.timelineContinuable, false, "the answer carries the server's flag");
  assert.equal(state.continued, false, "a fresh search is not a continued answer");

  controller.continueSearch();
  await flush();
  state = controller.getState();
  assert.equal(state.continued, true, "this answer came from a press");
  assert.equal(state.timelineContinuable, false);
  assert.equal(state.timelinePartial, true, "the notice stays");
  assert.deepEqual(state.results.map(hit => hit.text), ["needle old", "needle older"], "the hits stay");
  const sent = calls.length;
  controller.continueSearch();
  assert.equal(calls.length, sent, "no further press goes out once the server said nothing more is reachable");
});

test("a continuation that fails does not count as a continued answer, so the button can be pressed again", async () => {
  const timers = fakeTimers();
  const sequence = [
    { status: "ready", snapshot: readySnapshot({ timelinePartial: true, timelineContinuable: false }) },
    { status: "error" },
    { status: "ready", snapshot: readySnapshot({ timelinePartial: true, timelineContinuable: false }) },
  ];
  let call = 0;
  const controller = searchModule.createMyMessagesSearch(async () => sequence[Math.min(call++, sequence.length - 1)], { timers });
  controller.input("needle");
  timers.runAll();
  await flush();
  controller.continueSearch();
  await flush();
  let state = controller.getState();
  assert.equal(state.continueError, true);
  assert.equal(state.continued, false, "a try that did not finish leaves the first-press state");
  assert.equal(state.timelineContinuable, false);
  assert.equal(state.timelinePartial, true);

  controller.continueSearch();
  await flush();
  state = controller.getState();
  assert.equal(call, 3, "the button can be pressed again after a failed try");
  assert.equal(state.continueError, false);
  assert.equal(state.continued, true);
});

test("an answer that can still go further keeps allowing another press", async () => {
  const timers = fakeTimers();
  const snapshot = readySnapshot({
    timelinePartial: true,
    timelinePartialConversations: [{ agentId: "claude-agent", title: "Claude build" }],
    timelineContinuable: true,
  });
  const calls = [];
  const controller = searchModule.createMyMessagesSearch(async () => {
    calls.push("call");
    return { status: "ready", snapshot };
  }, { timers });
  controller.input("needle");
  timers.runAll();
  await flush();
  controller.continueSearch();
  await flush();
  let state = controller.getState();
  assert.equal(state.continued, true);
  assert.equal(state.timelineContinuable, true, "the server says another search reaches older rows");
  controller.continueSearch();
  await flush();
  assert.equal(calls.length, 3, "a continuable answer keeps the button pressable");
  state = controller.getState();
  assert.equal(state.timelinePartial, true);
  assert.equal(state.continued, true);
});

test("a new query is a fresh search again after a continuation ran out", async () => {
  const timers = fakeTimers();
  let calls = 0;
  const controller = searchModule.createMyMessagesSearch(async () => {
    calls += 1;
    return { status: "ready", snapshot: readySnapshot({ timelinePartial: true, timelineContinuable: false }) };
  }, { timers });
  controller.input("needle");
  timers.runAll();
  await flush();
  controller.continueSearch();
  await flush();
  assert.equal(controller.getState().continued, true);

  controller.input("other");
  let state = controller.getState();
  assert.equal(state.status, "waiting");
  assert.equal(state.continued, false, "the next query is not a continued answer");
  assert.equal(state.timelineContinuable, null, "no answer yet names a continuation");
  timers.runAll();
  await flush();
  state = controller.getState();
  assert.equal(state.continued, false, "a fresh partial answer still offers the button");
  assert.equal(state.timelineContinuable, false);
  controller.continueSearch();
  await flush();
  assert.equal(calls, 4, "the button is offered again on the new query");
  assert.equal(controller.getState().continued, true);
});

test("an answer without the continuation field keeps the earlier behavior (control)", async () => {
  const timers = fakeTimers();
  let calls = 0;
  const controller = searchModule.createMyMessagesSearch(async () => {
    calls += 1;
    return { status: "ready", snapshot: readySnapshot({ timelinePartial: true }) };
  }, { timers });
  controller.input("needle");
  timers.runAll();
  await flush();
  assert.equal(controller.getState().timelineContinuable, null, "the answer did not say");
  controller.continueSearch();
  await flush();
  assert.equal(controller.getState().continued, true);
  assert.equal(controller.getState().timelineContinuable, null);
  controller.continueSearch();
  await flush();
  assert.equal(calls, 3, "without the field the button stays pressable as before");
});

test("a press that leaves the search partial with nothing more to read hides the button and keeps the notice and hits", async t => {
  let call = 0;
  const partial = () => readySnapshot({
    total: 1, results: manyHits(1), timelinePartial: true,
    timelinePartialConversations: [{ agentId: "claude-agent", title: "Claude build" }],
    timelineContinuable: false,
  });
  const { h, draw, one, timers } = fixture(t, {
    search: async () => { call += 1; return partial(); },
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  let tree = draw();
  assert.ok(one(tree, "my-messages-search-continue"), "the first partial answer still offers the button");
  assert.equal(h.text(one(tree, "my-messages-search-timeline-partial")),
    "Some conversations were not fully searched: Claude build. Their older messages may be missing.");
  one(tree, "my-messages-search-continue").props.onPress();
  await flush();
  tree = draw();
  assert.equal(call, 2);
  assert.equal(one(tree, "my-messages-search-continue"), undefined,
    "nothing more can be read, so the button leaves");
  assert.equal(h.text(one(tree, "my-messages-search-timeline-partial")),
    "Some conversations were not fully searched: Claude build. Their older messages may be missing.",
    "the partial notice stays");
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-search-result").length, 1, "the hits stay");
});

test("a server that can still read further keeps the button until a press completes the search (control)", async t => {
  let call = 0;
  const conversation = [{ agentId: "claude-agent", title: "Claude build" }];
  const { h, draw, one, timers } = fixture(t, {
    search: async () => {
      call += 1;
      const answers = [
        readySnapshot({ total: 1, results: manyHits(1), timelinePartial: true, timelinePartialConversations: conversation, timelineContinuable: true }),
        readySnapshot({ total: 1, results: manyHits(1), timelinePartial: true, timelinePartialConversations: conversation, timelineContinuable: true }),
        readySnapshot({ total: 2, results: manyHits(2), timelinePartial: false, timelineContinuable: false }),
      ];
      return answers[Math.min(call - 1, answers.length - 1)];
    },
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  assert.ok(one(draw(), "my-messages-search-continue"), "the first partial answer offers the button");
  one(draw(), "my-messages-search-continue").props.onPress();
  await flush();
  assert.ok(one(draw(), "my-messages-search-continue"), "a continuable answer keeps the button");
  one(draw(), "my-messages-search-continue").props.onPress();
  await flush();
  const tree = draw();
  assert.equal(one(tree, "my-messages-search-continue"), undefined, "the button leaves once the search is complete");
  assert.equal(one(tree, "my-messages-search-timeline-partial"), undefined, "the notice leaves with it");
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-search-result").length, 2);
});

test("a first search whose read failed completes after one continuation press and leaves no button or notice", async t => {
  let call = 0;
  const hits = manyHits(2);
  const { h, draw, one, timers } = fixture(t, {
    search: async () => {
      call += 1;
      if (call === 1) {
        return readySnapshot({
          total: 1, results: [hits[0]], timelinePartial: true,
          timelinePartialConversations: [{ agentId: "claude-agent", title: "Claude build" }],
          timelineContinuable: false,
        });
      }
      return readySnapshot({ total: 2, results: hits, timelinePartial: false, timelineContinuable: false });
    },
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  let tree = draw();
  assert.ok(one(tree, "my-messages-search-continue"),
    "the first partial answer offers the button even when nothing more is reachable");
  assert.ok(one(tree, "my-messages-search-timeline-partial"), "the partial notice is shown first");
  one(tree, "my-messages-search-continue").props.onPress();
  await flush();
  tree = draw();
  assert.equal(call, 2);
  assert.equal(one(tree, "my-messages-search-continue"), undefined,
    "the completed search leaves no button");
  assert.equal(one(tree, "my-messages-search-timeline-partial"), undefined,
    "the completed search leaves no partial notice");
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-search-result").length, 2,
    "the old hit and the newly read hit are both shown");

  // A complete answer offered without any press must not show the control either: that
  // side of the rule is what keeps the button off a search that has nothing missing.
  one(draw(), "my-messages-search-input").props.onChangeText("done");
  timers.runAll();
  await flush();
  tree = draw();
  assert.equal(one(tree, "my-messages-search-continue"), undefined,
    "a complete search with no press offers no button");
});

test("a failed continuation keeps the button when the server said nothing more is reachable (control)", async t => {
  let call = 0;
  const { h, draw, one, timers } = fixture(t, {
    search: async () => {
      call += 1;
      if (call === 2) return { status: "error" };
      return readySnapshot({
        total: 1, results: manyHits(1), timelinePartial: true,
        timelinePartialConversations: [{ agentId: "claude-agent", title: "Claude build" }],
        timelineContinuable: false,
      });
    },
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  one(draw(), "my-messages-search-continue").props.onPress();
  await flush();
  let tree = draw();
  assert.equal(h.text(one(tree, "my-messages-search-continue-error")), "This try did not finish; press again.");
  assert.ok(one(tree, "my-messages-search-continue"), "the button can be pressed again");
  one(tree, "my-messages-search-continue").props.onPress();
  await flush();
  tree = draw();
  assert.equal(one(tree, "my-messages-search-continue"), undefined, "the next answer that cannot continue hides it");
  assert.ok(one(tree, "my-messages-search-timeline-partial"), "the partial notice stays");
});

function decisionAt(at, text, question, letter, optionText) {
  return {
    kind: "decision",
    agentId: "agent-a",
    at,
    title: "Project log",
    text,
    snippet: optionText,
    matchStart: 0,
    matchLength: Math.min(2, optionText.length),
    matchedField: "optionText",
    decision: {
      at,
      agentId: "agent-a",
      title: "Project log",
      question,
      questionTitle: `Question ${question}`,
      letter,
      optionText,
      note: null,
      source: "card",
      unmatched: false,
      text,
    },
  };
}

async function readyController(answers) {
  const timers = fakeTimers();
  let call = 0;
  const controller = searchModule.createMyMessagesSearch(async () => ({
    status: "ready",
    snapshot: answers[Math.min(call++, answers.length - 1)],
  }), { timers });
  controller.input("plan");
  timers.runAll();
  await flush();
  return controller;
}

test("a continued answer that turns an old message hit into a decision keeps only the decision", async () => {
  const at = Date.UTC(2026, 2, 10, 3, 0, 0);
  const controller = await readyController([
    readySnapshot({ total: 1, results: [hitAt(at, "1B")], timelinePartial: true }),
    readySnapshot({ total: 1, results: [decisionAt(at, "1B", 1, "B", "Roll out on Friday")], timelinePartial: false }),
  ]);
  controller.continueSearch();
  await flush();
  const state = controller.getState();
  assert.equal(state.results.length, 1, "the old message row is replaced by the decision");
  assert.equal(state.results[0].kind, "decision");
  assert.equal(state.total, 1, "one utterance is one hit");
});

test("a continued answer that shows a message where an old decision was keeps only the message", async () => {
  const at = Date.UTC(2026, 2, 10, 3, 0, 0);
  const controller = await readyController([
    readySnapshot({ total: 1, results: [decisionAt(at, "1B", 1, "B", "Roll out on Friday")], timelinePartial: true }),
    readySnapshot({ total: 1, results: [hitAt(at, "1B")], timelinePartial: false }),
  ]);
  controller.continueSearch();
  await flush();
  const state = controller.getState();
  assert.equal(state.results.length, 1, "the excluded decision does not sit beside its message");
  assert.equal(state.results[0].kind, "message");
  assert.equal(state.total, 1);
});

test("one message answering several questions keeps every decision and drops the plain row", async () => {
  const at = Date.UTC(2026, 2, 10, 3, 0, 0);
  const controller = await readyController([
    readySnapshot({
      total: 2,
      results: [hitAt(at, "1A 2B"), decisionAt(at, "1A 2B", 3, "C", "Third option")],
      timelinePartial: true,
    }),
    readySnapshot({
      total: 2,
      results: [
        decisionAt(at, "1A 2B", 1, "A", "First option"),
        decisionAt(at, "1A 2B", 2, "B", "Second option"),
      ],
      timelinePartial: true,
    }),
  ]);
  controller.continueSearch();
  await flush();
  const state = controller.getState();
  assert.deepEqual(state.results.map(hit => hit.kind), ["decision", "decision", "decision"]);
  assert.deepEqual(state.results.map(hit => hit.decision.question), [1, 2, 3],
    "the decision the new answer lacks stays beside its siblings");
  assert.equal(state.total, 3);
});

test("a truncated answer keeps its count when the continued answer is smaller", async () => {
  const base = Date.UTC(2026, 2, 10, 3, 0, 0);
  const older = manyHits(200);
  const shifted = Array.from({ length: 40 }, (_, index) => ({
    ...older[160 + index],
    at: older[160 + index].at - 500,
    text: `the plan shifted ${160 + index}`,
    snippet: `the plan shifted ${160 + index}`,
  }));
  const controller = await readyController([
    readySnapshot({ total: 250, results: older, truncated: true, timelinePartial: true }),
    readySnapshot({
      total: 220,
      truncated: true,
      results: [...older.slice(0, 160), ...shifted],
      timelinePartial: true,
    }),
  ]);
  controller.continueSearch();
  await flush();
  const state = controller.getState();
  assert.equal(state.results.length, 200);
  assert.equal(state.total, 250, "the count never goes backwards");
  assert.equal(state.truncated, true);
});

function focusDocument({ buttonPresent = true, active = null } = {}) {
  const focused = [];
  const body = { tagName: "BODY" };
  const button = { focus: options => focused.push(["button", options]) };
  const container = { focus: options => focused.push(["results", options]) };
  const elsewhere = { tagName: "DIV", focus: options => focused.push(["elsewhere", options]) };
  // The results root this page rendered: it finds its own button and takes focus itself.
  const root = {
    focus: options => focused.push(["results", options]),
    querySelector: selector => (selector.includes("my-messages-search-continue") && buttonPresent ? button : null),
  };
  // An earlier copy of the page the host left in the DOM: same test IDs, hidden. A
  // document-wide lookup lands on these instead of on the page's own nodes.
  const hiddenButton = { focus: options => focused.push(["hidden-button", options]) };
  const hiddenRoot = { focus: options => focused.push(["hidden-results", options]) };
  const doc = {
    body,
    activeElement: active === "button" ? button : active === "elsewhere" ? elsewhere : body,
    querySelector: selector => (selector.includes("my-messages-search-continue") ? hiddenButton : hiddenRoot),
  };
  return { doc, focused, body, button, root, elsewhere };
}

async function continueWithFocus(t, { buttonPresent, active, nextPartial, platform = "web" }) {
  const fake = focusDocument({ buttonPresent, active });
  const previous = globalThis.document;
  globalThis.document = fake.doc;
  t.after(() => { globalThis.document = previous; });
  const pending = [];
  const { draw, one, timers } = fixture(t, {
    platform,
    search: () => new Promise(resolve => pending.push(resolve)),
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  pending[0](readySnapshot({ total: 1, results: manyHits(1), timelinePartial: true }));
  await flush();
  draw();
  // React Native Web hands the rendered node to the ref; the fake host does it here.
  const ref = one(draw(), "my-messages-search-results").props.ref;
  if (ref) ref.current = fake.root;
  one(draw(), "my-messages-search-continue").props.onPress();
  await flush();
  draw();
  pending[1](readySnapshot({ total: 1, results: manyHits(1), timelinePartial: nextPartial }));
  await flush();
  draw();
  return fake;
}

test("when the continue button leaves with focus on the body, the results container takes focus", async t => {
  const fake = await continueWithFocus(t, { buttonPresent: false, active: "body", nextPartial: false });
  assert.deepEqual(fake.focused, [["results", { preventScroll: true }]]);
});

test("a settled continue leaves focus alone when the user moved it elsewhere", async t => {
  const fake = await continueWithFocus(t, { buttonPresent: false, active: "elsewhere", nextPartial: false });
  assert.deepEqual(fake.focused, []);
});

test("when the continue button stays, focus lost to the body goes back to the button", async t => {
  const fake = await continueWithFocus(t, { buttonPresent: true, active: "body", nextPartial: true });
  assert.deepEqual(fake.focused, [["button", { preventScroll: true }]]);
  const kept = await continueWithFocus(t, { buttonPresent: true, active: "button", nextPartial: true });
  assert.deepEqual(kept.focused, [], "a button that still holds focus is left alone");
});

test("the first search settles without touching focus, and native hosts never touch it", async t => {
  const first = focusDocument({ buttonPresent: true, active: "body" });
  const previous = globalThis.document;
  globalThis.document = first.doc;
  t.after(() => { globalThis.document = previous; });
  let call = 0;
  const { draw, one, timers } = fixture(t, {
    search: async () => (call++ === 0
      ? readySnapshot({ total: 1, results: manyHits(1), timelinePartial: false })
      : readySnapshot({ total: 1, results: manyHits(1), timelinePartial: true })),
  });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  await flush();
  draw();
  assert.deepEqual(first.focused, [], "a plain search does not move focus");

  const native = await continueWithFocus(t, {
    buttonPresent: false, active: "body", nextPartial: false, platform: "ios",
  });
  assert.deepEqual(native.focused, [], "a native host takes a different focus path");
});

test("a continue that cannot go further hands focus to the results container", async t => {
  const focused = [];
  const body = { tagName: "BODY" };
  // The page root here answers a lookup with a button node whatever was drawn: the
  // component must not look for a button it did not draw, or focus lands on a node that is
  // no longer on the page.
  const goneButton = { focus: options => focused.push(["button", options]) };
  const root = { focus: options => focused.push(["results", options]), querySelector: () => goneButton };
  const doc = { body, activeElement: body, querySelector: () => goneButton };
  const previous = globalThis.document;
  globalThis.document = doc;
  t.after(() => { globalThis.document = previous; });
  const pending = [];
  const { draw, one, timers } = fixture(t, { search: () => new Promise(resolve => pending.push(resolve)) });
  draw();
  await flush();
  one(draw(), "my-messages-search-input").props.onChangeText("plan");
  timers.runAll();
  const partial = () => readySnapshot({
    total: 1, results: manyHits(1), timelinePartial: true,
    timelinePartialConversations: [{ agentId: "claude-agent", title: "Claude build" }],
    timelineContinuable: false,
  });
  pending[0](partial());
  await flush();
  draw();
  const ref = one(draw(), "my-messages-search-results").props.ref;
  if (ref) ref.current = root;
  one(draw(), "my-messages-search-continue").props.onPress();
  await flush();
  draw();
  pending[1](partial());
  await flush();
  const tree = draw();
  assert.equal(one(tree, "my-messages-search-continue"), undefined, "the button is gone");
  assert.deepEqual(focused, [["results", { preventScroll: true }]],
    "focus lands on the results container, where Escape still reaches the page");
});
