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
  const { search, locale = "en", compact = false } = options;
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
  const h = createToolHarness("web", {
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
