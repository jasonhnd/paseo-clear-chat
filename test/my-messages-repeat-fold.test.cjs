const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const fold = createTsModules().load(join(resolve(__dirname, ".."), "client/my-messages-repeat-fold.ts"));

const at = new Date(2026, 2, 15, 18, 32).getTime();
const day = "2026-03-15";
const previous = "2026-03-14";
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

function row(overrides = {}) {
  return { agentId: "alpha", at, seq: 1, title: "Alpha conversation", text: "继续", ...overrides };
}

function foldedPart(f, toggle, id) {
  const found = f.h.nodes(toggle, node => node.props.testID === id)[0];
  assert.ok(found, id);
  return f.h.text(found);
}

function settingsHost(initial = {}) {
  let values = { preferences: initial, legacyMigrated: true };
  let revision = 0;
  return {
    get values() { return values; },
    async rpc(contract, input) {
      if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values };
      assert.ok(contract.name.endsWith(".write"));
      assert.equal(input.revision, String(revision));
      values = input.values;
      return { status: "saved", revision: String(++revision), values };
    },
  };
}

function todayFixture(t, options = {}) {
  const { rows, conversations = [{ id: "alpha", title: "Alpha conversation", lastUserMessageAt: at }],
    presentationHost, compact = true, withNavigation = true } = options;
  todayFixture.now = at;
  let currentRows = rows;
  const lastAt = new Map(conversations.map(entry => [entry.id, entry.lastUserMessageAt]));
  const paseo = {
    agents: {
      async list() {
        return { entries: conversations.map(entry => ({ agent: {
          id: entry.id, title: entry.title, lastUserMessageAt: new Date(lastAt.get(entry.id)).toISOString(),
        } })), pageInfo: { hasMore: false } };
      },
      ref(id) {
        return { timeline: { async refetch() {
          return { hasOlder: false, entries: currentRows.filter(entry => entry.agentId === id).map(entry => ({
            timestamp: new Date(entry.at).toISOString(), seqStart: entry.seq,
            item: { type: "user_message", text: entry.text },
          })) };
        } } };
      },
    },
  };
  let timer;
  const h = createToolHarness("web", { paseo, width: compact ? 390 : 1440, presentationHost });
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesClock(() => todayFixture.now);
  clock.setMyMessagesTimers({ set(callback) { timer = callback; return 1; }, clear() { timer = undefined; } });
  t.after(() => { clock.setMyMessagesClock(null); });
  let screen;
  const opened = [];
  const stop = h.load("client/my-messages-screen-registration.tsx").registerMyMessagesScreen({
    addScreen(value) { screen = value; return () => {}; },
    addSidebarHeaderItem() { return () => {}; },
  });
  t.after(() => { h.unmount(); stop(); h.dispose(); });
  const navigation = withNavigation ? { openAgent(value) { opened.push(value); } } : undefined;
  const draw = () => h.draw({ type: screen.Component, props: {
    host: { id: "host", label: "Host" }, params: {}, theme: { colors: {} }, layout: { compact, platform: "web" },
    ...(navigation ? { navigation } : {}),
  } });
  const all = (tree, id) => h.nodes(tree, node => node.props.testID === id);
  const one = (tree, id) => all(tree, id)[0];
  return {
    h, draw, all, one, opened,
    setRows(next) {
      currentRows = next;
      for (const entry of next) lastAt.set(entry.agentId, Math.max(lastAt.get(entry.agentId) ?? 0, entry.at));
    },
    setNow(value) { todayFixture.now = value; },
  };
}
todayFixture.now = at;

function calendarFixture(t, options = {}) {
  const { rowsByDay, decisionsByDay = {}, directory = [{ id: "alpha", title: "Alpha conversation" },
    { id: "beta", title: "Beta conversation" }], presentationHost, compact = false, search, withNavigation = true,
    daysPatch = {} } = options;
  const paseo = {
    agents: {
      async list() {
        return { entries: directory.map(entry => ({ agent: {
          id: entry.id, title: entry.title, updatedAt: new Date(at).toISOString(),
          lastUserMessageAt: new Date(at).toISOString(), labels: {},
        } })), pageInfo: { hasMore: false } };
      },
      ref() { return { timeline: { async refetch() { return { entries: [], hasOlder: false }; } } }; },
    },
  };
  const monthEntries = [];
  for (const [key, rows] of Object.entries(rowsByDay)) {
    for (const entry of directory) {
      const own = rows.filter(item => item.agentId === entry.id);
      if (!own.length) continue;
      monthEntries.push({ month: key.slice(0, 7), agentId: entry.id, title: entry.title, count: own.length,
        lastAt: Math.max(...own.map(item => item.at)) });
    }
  }
  const history = {
    days: async () => ({
      days: Object.entries(rowsByDay).map(([key, rows]) => ({ day: key, count: rows.length }))
        .sort((left, right) => (left.day < right.day ? -1 : 1)),
      firstDay: Object.keys(rowsByDay).sort()[0] ?? day,
      lastDay: Object.keys(rowsByDay).sort().at(-1) ?? day,
      fastConversations: 1, slowConversationIds: [],
      decisionDays: Object.entries(decisionsByDay).map(([key, decisions]) => ({ day: key, count: decisions.length })),
      decisionBackfill: { fromDay: "2026-03-01", pendingThroughDay: null },
      conversationMonths: monthEntries,
      skippedDatabases: [], directoryPartial: false, fromCache: 0, readMs: 0, ...daysPatch,
    }),
    day: async input => ({ rows: rowsByDay[input.day] ?? [], counted: [],
      decisions: decisionsByDay[input.day] ?? [], directoryPartial: false, fromCache: 0 }),
    search,
  };
  let nextTimerId = 0;
  const timers = { pending: new Map() };
  const clockNow = new Date(2026, 2, 15, 12).getTime();
  const h = createToolHarness("web", { paseo, ui: { SidebarRow: "Host.SidebarRow" }, historyRpc: history, presentationHost });
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesClock(() => clockNow);
  clock.setMyMessagesTimers({
    set(callback, ms) {
      const id = ++nextTimerId;
      timers.pending.set(id, { callback, ms });
      return id;
    },
    clear(id) { timers.pending.delete(id); },
  });
  t.after(() => { clock.setMyMessagesClock(null); clock.setMyMessagesTimers(null); });
  const screens = new Map();
  const opened = [];
  const stop = h.load("client/my-messages-screen-registration.tsx").registerMyMessagesScreen({
    addScreen(screen) { screens.set(screen.id, screen); return () => {}; },
    addSidebarHeaderItem: () => () => {},
  });
  t.after(() => { h.unmount(); stop(); h.dispose(); });
  const screen = [...screens.values()][0];
  const navigation = withNavigation ? { openAgent(value) { opened.push(value); } } : undefined;
  const draw = () => h.draw({ type: screen.Component, props: {
    host: { id: "host", label: "Host" }, params: {}, theme: { colors: {} },
    layout: { compact, platform: "web" }, ...(navigation ? { navigation } : {}),
  } });
  const all = (tree, id) => h.nodes(tree, node => node.props.testID === id);
  const one = (tree, id) => all(tree, id)[0];
  const cell = (tree, prefix) => all(tree, "my-messages-calendar-cell")
    .find(node => String(node.props.accessibilityLabel).startsWith(prefix));
  return { h, draw, all, one, cell, opened, timers };
}

// --- pure function -------------------------------------------------------

test("no rows and single rows pass through unchanged", () => {
  assert.deepEqual(fold.foldRepeatedMessages([]), []);
  const only = row();
  const items = fold.foldRepeatedMessages([only]);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "single");
  assert.equal(items[0].row, only);
  assert.equal(items[0].key, `${only.agentId}:${only.at}:${only.seq}`);
});

test("two and thirty identical messages fold into one item at the latest occurrence", () => {
  const two = [row({ at: at - 1000, seq: 1 }), row({ at: at, seq: 2 })];
  const folded = fold.foldRepeatedMessages(two);
  assert.equal(folded.length, 1);
  assert.equal(folded[0].kind, "repeat");
  assert.equal(folded[0].count, 2);
  assert.equal(folded[0].text, "继续");
  assert.equal(folded[0].latest, two[1]);
  assert.equal(folded[0].conversations, 1);
  assert.equal(folded[0].key, "repeat:继续");

  const thirty = Array.from({ length: 30 }, (_, index) => row({ at: at - index * 60000, seq: index + 1 }));
  const big = fold.foldRepeatedMessages(thirty);
  assert.equal(big.length, 1);
  assert.equal(big[0].kind, "repeat");
  assert.equal(big[0].count, 30);
  assert.equal(big[0].rows.length, 30);
  assert.equal(big[0].latest.at, at);
});

test("trimmed text matches, case and full-width characters stay separate", () => {
  const trimmed = fold.foldRepeatedMessages([row({ at: at - 1000, text: "  继续  ", seq: 1 }), row({ at, text: "继续\n", seq: 2 })]);
  assert.equal(trimmed.length, 1);
  assert.equal(trimmed[0].kind, "repeat");
  assert.equal(trimmed[0].count, 2);
  assert.equal(trimmed[0].text, "继续");

  for (const [left, right] of [["Continue", "continue"], ["A", "Ａ"], ["1B", "１Ｂ"]]) {
    const items = fold.foldRepeatedMessages([row({ at: at - 1000, text: left, seq: 1 }), row({ at, text: right, seq: 2 })]);
    assert.equal(items.length, 2, `${left} / ${right} stay separate`);
    assert.ok(items.every(item => item.kind === "single"));
  }
});

test("empty, image-only and excluded rows never fold", () => {
  for (const text of ["", "   ", "\n\n"]) {
    const items = fold.foldRepeatedMessages([row({ at: at - 1000, text, seq: 1 }), row({ at, text, seq: 2 })]);
    assert.equal(items.length, 2);
    assert.ok(items.every(item => item.kind === "single"));
  }
  const rows = [row({ at: at - 1000, seq: 1 }), row({ at, seq: 2 }), row({ at: at - 2000, seq: 3, agentId: "beta" })];
  const excluded = new Set([`alpha:${at - 1000}:1`, `alpha:${at}:2`, `beta:${at - 2000}:3`]);
  const items = fold.foldRepeatedMessages(rows, { isExcluded: entry => excluded.has(`${entry.agentId}:${entry.at}:${entry.seq}`) });
  assert.equal(items.length, 3);
  assert.ok(items.every(item => item.kind === "single"));
  // Only the marked rows are excluded; the rest of the day still folds.
  const partial = fold.foldRepeatedMessages(rows, { isExcluded: entry => entry.seq === 2 });
  assert.equal(partial.length, 2, "the excluded row keeps its own line");
  assert.equal(partial[0].kind, "repeat");
  assert.equal(partial[0].count, 2);
  assert.equal(partial[0].conversations, 2);
  assert.equal(partial[1].kind, "single");
  assert.equal(partial[1].row.seq, 2);
});

test("folded items count conversations and sit at the latest occurrence in either list order", () => {
  const newestFirst = [
    row({ at: at, seq: 3, agentId: "beta", title: "Beta conversation" }),
    row({ at: at - 3600000, seq: 2, text: "another", agentId: "alpha" }),
    row({ at: at - 7200000, seq: 1, agentId: "alpha" }),
    row({ at: at - 10800000, seq: 4, text: "tail", agentId: "beta" }),
  ];
  const foldedNewest = fold.foldRepeatedMessages(newestFirst);
  assert.deepEqual(foldedNewest.map(item => item.kind === "repeat" ? `repeat:${item.count}` : item.row.text),
    ["repeat:2", "another", "tail"]);
  assert.equal(foldedNewest[0].conversations, 2);
  assert.equal(foldedNewest[0].latest, newestFirst[0]);

  const oldestFirst = [...newestFirst].reverse();
  const foldedOldest = fold.foldRepeatedMessages(oldestFirst);
  assert.deepEqual(foldedOldest.map(item => item.kind === "repeat" ? `repeat:${item.count}` : item.row.text),
    ["tail", "another", "repeat:2"]);
  assert.equal(foldedOldest[2].latest, oldestFirst[3]);
});

test("a new occurrence keeps the folded key and raises the count", () => {
  const before = fold.foldRepeatedMessages([row({ at: at - 1000, seq: 1 }), row({ at, seq: 2 })]);
  const after = fold.foldRepeatedMessages([row({ at: at + 60000, seq: 3 }), row({ at: at - 1000, seq: 1 }), row({ at, seq: 2 })]);
  assert.equal(before[0].key, after[0].key);
  assert.equal(before[0].count, 2);
  assert.equal(after[0].count, 3);
  assert.equal(after[0].latest.at, at + 60000);
});

test("one thousand rows fold in a few milliseconds", t => {
  const rows = Array.from({ length: 1000 }, (_, index) => row({
    at: at - index * 1000, seq: index + 1, agentId: index % 3 === 0 ? "beta" : "alpha",
    text: `phrase-${index % 25}`,
  }));
  const started = process.hrtime.bigint();
  const items = fold.foldRepeatedMessages(rows);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(items.length, 25);
  assert.ok(items.every(item => item.kind === "repeat" && item.count === 40));
  assert.ok(ms < 50, `1000 rows took ${ms.toFixed(2)} ms`);
  t.diagnostic(`1000 rows folded in ${ms.toFixed(2)} ms`);
});

// --- settings and locales ------------------------------------------------

test("all three locales define the repeated-message text with matching placeholders", () => {
  const keys = {
    setting: [], conversations: ["count"], conversationsOne: [], expand: [], collapse: [],
    accessibilityLabel: ["text", "count", "conversations", "time"],
  };
  for (const locale of ["en", "zh-CN", "ja"]) {
    const { myMessages } = require(`../client/locales/${locale}.json`);
    for (const [key, placeholders] of Object.entries(keys)) {
      const value = myMessages.repeat[key];
      assert.ok(value && value.trim(), `${locale} repeat.${key}`);
      assert.deepEqual([...value.matchAll(/{{(\w+)}}/g)].map(match => match[1]).sort(), [...placeholders].sort());
    }
  }
  assert.equal(require("../client/locales/zh-CN.json").myMessages.repeat.setting, "折叠重复的话");
});

// --- today screen --------------------------------------------------------

test("today folds repeats, expands without opening, copies once and hides quote", async t => {
  const rows = [
    row({ at, seq: 1 }),
    row({ at: at - 60000, seq: 2 }),
    row({ at: at - 120000, seq: 3, text: "别的话" }),
  ];
  const f = todayFixture(t, { rows, presentationHost: settingsHost() });
  f.draw();
  await flush();
  let tree = f.draw();
  const toggle = f.one(tree, "my-message-repeat-toggle");
  assert.ok(toggle, "the repeated words fold to one line");
  assert.equal(foldedPart(f, toggle, "my-message-repeat-text"), "继续");
  assert.equal(foldedPart(f, toggle, "my-message-repeat-count"), "×2");
  assert.match(f.h.text(toggle), /Alpha conversation/);
  assert.match(f.h.text(toggle), /18:32/);
  assert.equal(toggle.props.accessibilityState.expanded, false);
  const label = toggle.props.accessibilityLabel;
  assert.match(label, /继续/);
  assert.match(label, /2 times/);
  assert.match(label, /1 conversation/);
  assert.match(label, /18:32/);
  const repeatSurface = f.one(tree, "my-message-repeat-surface");
  assert.equal(f.h.nodes(repeatSurface, node => node.props.testID === "my-message-quote").length, 0,
    "quote is hidden on the folded line");
  assert.equal(f.all(tree, "my-messages-screen-row").length, 1, "only the single row is a plain row");
  assert.match(f.h.text(f.one(tree, "my-messages-screen-summary")), /From you today: 3 · Conversations: 1/);

  f.one(tree, "my-message-copy").props.onPress();
  await flush();
  assert.deepEqual(f.h.copies, ["继续"], "copy copies the words once");
  assert.deepEqual(f.opened, [], "copy does not open anything");

  toggle.props.onPress();
  tree = f.draw();
  assert.deepEqual(f.opened, [], "expanding does not open a conversation");
  assert.equal(f.one(tree, "my-message-repeat-toggle").props.accessibilityState.expanded, true);
  assert.equal(f.one(tree, "my-message-repeat-arrow").props.children, "▾");
  const expandedRows = f.all(tree, "my-messages-screen-row");
  assert.equal(expandedRows.length, 3, "each occurrence uses the normal row");
  assert.equal(f.all(tree, "my-messages-screen-row").filter(node => /继续/.test(f.h.text(node))).length, 2);
  f.one(tree, "my-message-repeat-toggle").props.onPress();
  tree = f.draw();
  assert.equal(f.one(tree, "my-message-repeat-toggle").props.accessibilityState.expanded, false);
  assert.equal(f.all(tree, "my-messages-screen-row").length, 1);
});

test("today expanded row opens its own conversation and hides quote on the folded line only", async t => {
  const rows = [
    row({ at, seq: 1, agentId: "alpha" }),
    row({ at: at - 60000, seq: 2, agentId: "alpha" }),
  ];
  const f = todayFixture(t, { rows, presentationHost: settingsHost() });
  f.draw();
  await flush();
  f.one(f.draw(), "my-message-repeat-toggle").props.onPress();
  const tree = f.draw();
  const surface = f.one(tree, "my-message-repeat-surface");
  assert.equal(f.h.nodes(surface, node => node.props.testID === "my-message-quote").length, 0,
    "quote stays hidden on the folded line");
  const expanded = f.all(tree, "my-messages-screen-row");
  assert.equal(expanded.length, 2);
  assert.equal(f.all(tree, "my-message-quote").length, 2, "each expanded occurrence can quote its own conversation");
  expanded[0].props.onPress();
  assert.deepEqual(f.opened.map(value => value.agentId), ["alpha"]);
});

test("today keeps a group open when a new occurrence arrives and folds again on a new day", async t => {
  const rows = [row({ at, seq: 1 }), row({ at: at - 60000, seq: 2 })];
  const f = todayFixture(t, { rows, presentationHost: settingsHost() });
  f.draw();
  await flush();
  f.one(f.draw(), "my-message-repeat-toggle").props.onPress();
  assert.equal(f.one(f.draw(), "my-message-repeat-toggle").props.accessibilityState.expanded, true);

  f.setRows([row({ at: at + 30000, seq: 3 }), ...rows]);
  f.one(f.draw(), "my-messages-screen-refresh").props.onPress();
  await flush();
  let tree = f.draw();
  assert.equal(f.one(tree, "my-message-repeat-toggle").props.accessibilityState.expanded, true);
  assert.equal(foldedPart(f, f.one(tree, "my-message-repeat-toggle"), "my-message-repeat-count"), "×3");
  assert.equal(f.all(tree, "my-messages-screen-row").length, 3);

  const nextDay = new Date(2026, 2, 16, 9, 5).getTime();
  f.setNow(nextDay);
  f.setRows([row({ at: nextDay, seq: 1 }), row({ at: nextDay - 60000, seq: 2 })]);
  f.one(f.draw(), "my-messages-screen-refresh").props.onPress();
  await flush();
  tree = f.draw();
  assert.equal(f.all(tree, "my-message-repeat-toggle")[0].props.accessibilityState.expanded, false,
    "a new day starts folded");
  assert.equal(foldedPart(f, f.all(tree, "my-message-repeat-toggle")[0], "my-message-repeat-count"), "×2");
});

test("today with the repeat switch off shows every row as before", async t => {
  const rows = [
    row({ at, seq: 1 }),
    row({ at: at - 60000, seq: 2 }),
    row({ at: at - 120000, seq: 3, text: "别的话" }),
  ];
  const f = todayFixture(t, { rows, presentationHost: settingsHost() });
  f.draw();
  await flush();
  assert.equal(f.one(f.draw(), "my-message-repeat-toggle").props.accessibilityState.expanded, false);
  const off = todayFixture(t, { rows, presentationHost: settingsHost({ foldRepeatedMessages: false }) });
  off.draw();
  await flush();
  const tree = off.draw();
  assert.equal(off.all(tree, "my-message-repeat-toggle").length, 0, "no folded line when the switch is off");
  assert.equal(off.all(tree, "my-messages-screen-row").length, 3, "each message keeps its own row");
  assert.match(off.h.text(off.one(tree, "my-messages-screen-summary")), /From you today: 3 · Conversations: 1/);
});

// --- calendar screen -----------------------------------------------------

test("calendar folds repeats, expands without opening, copies once and hides quote; counts stay raw", async t => {
  const rows = [
    row({ at, seq: 0 }),
    row({ at: at - 60000, seq: 0 }),
    row({ at: at - 120000, seq: 0, text: "别的话" }),
  ];
  const f = calendarFixture(t, {
    rowsByDay: { [day]: rows, [previous]: [
      row({ at: at - 86400000, seq: 0 }),
      row({ at: at - 86460000, seq: 0 }),
      row({ at: at - 86520000, seq: 0 }),
    ] },
    presentationHost: settingsHost(),
  });
  f.draw();
  await flush();
  let tree = f.draw();
  const toggle = f.one(tree, "my-message-repeat-toggle");
  assert.ok(toggle);
  assert.equal(foldedPart(f, toggle, "my-message-repeat-text"), "继续");
  assert.equal(foldedPart(f, toggle, "my-message-repeat-count"), "×2");
  assert.match(f.h.text(toggle), /18:32/);
  assert.match(toggle.props.accessibilityLabel, /继续/);
  assert.match(toggle.props.accessibilityLabel, /2 times/);
  assert.match(toggle.props.accessibilityLabel, /1 conversation/);
  assert.match(toggle.props.accessibilityLabel, /18:32/);
  assert.equal(f.h.nodes(f.one(tree, "my-message-repeat-surface"), node => node.props.testID === "my-message-quote").length, 0);
  assert.equal(f.all(tree, "my-messages-screen-row").length, 1);
  assert.match(f.cell(tree, "Mar 15 Sun").props.accessibilityLabel, /3 messages$/);
  assert.match(f.cell(tree, "Mar 14 Sat").props.accessibilityLabel, /3 messages$/);
  f.cell(tree, "Mar 14 Sat").props.onPress();
  await flush();
  const yesterday = f.draw();
  assert.match(f.h.text(f.one(yesterday, "my-messages-screen-summary")), /^Mar 14 Sat · 3 messages · 1 conversation$/,
    "the day summary keeps the raw count while one folded line stands for three messages");
  assert.equal(f.all(yesterday, "my-message-repeat-toggle").length, 1);
  assert.equal(foldedPart(f, f.one(yesterday, "my-message-repeat-toggle"), "my-message-repeat-count"), "×3");
  f.cell(yesterday, "Mar 15 Sun").props.onPress();
  await flush();
  tree = f.draw();

  f.one(tree, "my-message-copy").props.onPress();
  await flush();
  assert.deepEqual(f.h.copies, ["继续"]);
  assert.deepEqual(f.opened, []);

  toggle.props.onPress();
  tree = f.draw();
  assert.deepEqual(f.opened, [], "expanding does not open a conversation");
  assert.equal(f.one(tree, "my-message-repeat-toggle").props.accessibilityState.expanded, true);
  assert.equal(f.all(tree, "my-messages-screen-row").length, 3);
  const openedRow = f.all(tree, "my-messages-screen-row")[0];
  openedRow.props.onPress();
  assert.deepEqual(f.opened.map(value => value.agentId), ["alpha"]);
  f.one(tree, "my-message-repeat-toggle").props.onPress();
  assert.equal(f.all(f.draw(), "my-messages-screen-row").length, 1);
});

test("calendar filters before folding and folds across conversations when unfiltered", async t => {
  const rows = [
    row({ at, seq: 0, agentId: "alpha" }),
    row({ at: at - 60000, seq: 0, agentId: "alpha" }),
    row({ at: at - 120000, seq: 0, agentId: "beta" }),
    row({ at: at - 180000, seq: 0, agentId: "beta", text: "别的话" }),
  ];
  const f = calendarFixture(t, { rowsByDay: { [day]: rows }, presentationHost: settingsHost() });
  f.draw();
  await flush();
  let tree = f.draw();
  const toggle = f.one(tree, "my-message-repeat-toggle");
  assert.equal(foldedPart(f, toggle, "my-message-repeat-text"), "继续");
  assert.equal(foldedPart(f, toggle, "my-message-repeat-count"), "×3");
  assert.match(f.h.text(toggle), /2 conversations/);
  assert.equal(f.all(tree, "my-message-repeat-toggle").length, 1);

  assert.doesNotMatch(f.h.text(toggle), /Alpha conversation/, "cross-conversation lines name no single chat");
  toggle.props.onPress();
  assert.equal(f.one(f.draw(), "my-message-repeat-toggle").props.accessibilityState.expanded, true);
  const beta = f.all(f.draw(), "my-messages-calendar-top-conversation").find(node => /Beta conversation/.test(f.h.text(node)));
  assert.ok(beta);
  beta.props.onPress();
  tree = f.draw();
  assert.ok(f.one(tree, "my-messages-calendar-filter"));
  assert.equal(f.all(tree, "my-message-repeat-toggle").length, 0, "one occurrence per conversation is not folded");
  assert.equal(f.all(tree, "my-messages-screen-row").length, 2);
  const texts = f.all(tree, "my-messages-screen-row").map(node => f.h.text(node));
  assert.ok(texts.some(text => text.includes("继续")));
  assert.ok(texts.some(text => text.includes("别的话")));
  f.one(tree, "my-messages-calendar-filter").props.onPress();
  const cleared = f.draw();
  assert.equal(f.one(cleared, "my-message-repeat-toggle").props.accessibilityState.expanded, false,
    "changing the filter folds expanded groups again");
});

test("calendar drops the expanded group after switching day and keeps a new occurrence open", async t => {
  const rows = [row({ at, seq: 0 }), row({ at: at - 60000, seq: 0 })];
  const f = calendarFixture(t, {
    rowsByDay: { [day]: rows, [previous]: [row({ at: at - 86400000, seq: 0 }), row({ at: at - 87000000, seq: 0 })] },
    presentationHost: settingsHost(),
  });
  f.draw();
  await flush();
  f.one(f.draw(), "my-message-repeat-toggle").props.onPress();
  assert.equal(f.one(f.draw(), "my-message-repeat-toggle").props.accessibilityState.expanded, true);

  // A new occurrence on the same day keeps the group open and raises the count.
  rows.push(row({ at: at + 60000, seq: 0 }));
  f.one(f.draw(), "my-messages-screen-refresh").props.onPress();
  await flush();
  const refreshed = f.draw();
  assert.equal(f.one(refreshed, "my-message-repeat-toggle").props.accessibilityState.expanded, true);
  assert.equal(foldedPart(f, f.one(refreshed, "my-message-repeat-toggle"), "my-message-repeat-count"), "×3");

  f.cell(f.draw(), "Mar 14 Sat").props.onPress();
  await flush();
  const yesterday = f.draw();
  assert.equal(f.one(yesterday, "my-message-repeat-toggle").props.accessibilityState.expanded, false);
  f.cell(f.draw(), "Mar 15 Sun").props.onPress();
  await flush();
  assert.equal(f.one(f.draw(), "my-message-repeat-toggle").props.accessibilityState.expanded, false);
});

test("answer-card rows never join the repeated fold, even with the answer-card fold off", async t => {
  const decisions = [
    { agentId: "alpha", at, text: "1A", title: "Alpha conversation", question: 1, letter: "A",
      questionTitle: null, optionText: "An option", unmatched: false, note: null, source: "card", cardSent: true },
    { agentId: "alpha", at: at - 60000, text: "1A", title: "Alpha conversation", question: 1, letter: "A",
      questionTitle: null, optionText: "An option", unmatched: false, note: null, source: "card", cardSent: true },
  ];
  const rows = [
    row({ at, seq: 0, text: "1A" }),
    row({ at: at - 60000, seq: 0, text: "1A" }),
  ];
  for (const foldAnswerCardAnswers of [false, true]) {
    const f = calendarFixture(t, {
      rowsByDay: { [day]: rows }, decisionsByDay: { [day]: decisions },
      presentationHost: settingsHost({ foldAnswerCardAnswers }),
    });
    f.draw();
    await flush();
    const tree = f.draw();
    assert.equal(f.all(tree, "my-message-repeat-toggle").length, 0, `answer-card rows stay out of the repeat fold (${foldAnswerCardAnswers})`);
    if (foldAnswerCardAnswers) assert.equal(f.all(tree, "my-message-fold-toggle").length, 2);
    else assert.equal(f.all(tree, "my-messages-screen-row").length, 2);
  }
});

test("the repeat switch defaults on, persists false and turns folding off on a fresh mount", async t => {
  const rowsByDay = { [day]: [row({ at, seq: 0 }), row({ at: at - 60000, seq: 0 })] };
  const presentationHost = settingsHost({ foldAnswerCardAnswers: false });
  const first = calendarFixture(t, { rowsByDay, presentationHost });
  first.draw();
  await flush();
  let tree = first.draw();
  const toggle = first.one(tree, "my-messages-fold-repeats");
  assert.equal(toggle.props.accessibilityLabel, "Fold repeated messages");
  assert.equal(toggle.props.accessibilityState.checked, true);
  assert.ok(first.one(tree, "my-message-repeat-toggle"));
  toggle.props.onPress();
  await flush();
  assert.equal(presentationHost.values.preferences.foldRepeatedMessages, false);
  tree = first.draw();
  assert.equal(first.one(tree, "my-messages-fold-repeats").props.accessibilityState.checked, false);
  assert.equal(first.all(tree, "my-message-repeat-toggle").length, 0);
  assert.equal(first.all(tree, "my-messages-screen-row").length, 2);

  const reopened = calendarFixture(t, { rowsByDay, presentationHost });
  reopened.draw();
  await flush();
  tree = reopened.draw();
  assert.equal(reopened.one(tree, "my-messages-fold-repeats").props.accessibilityState.checked, false);
  assert.equal(reopened.all(tree, "my-message-repeat-toggle").length, 0);
  reopened.one(tree, "my-messages-fold-repeats").props.onPress();
  await flush();
  assert.equal(presentationHost.values.preferences.foldRepeatedMessages, true);
  assert.ok(reopened.one(reopened.draw(), "my-message-repeat-toggle"));
});

test("the settings schema accepts an old file without the repeat switch", () => {
  const settings = createTsModules().load(join(resolve(__dirname, ".."), "shared/settings.ts"));
  const parsed = settings.preferenceOverridesSchema.parse({ foldAnswerCardAnswers: false });
  assert.equal(parsed.foldAnswerCardAnswers, false);
  assert.equal(parsed.foldRepeatedMessages, undefined);
  assert.equal(settings.preferenceOverridesSchema.parse({ foldRepeatedMessages: false }).foldRepeatedMessages, false);
});

test("search results keep every match unfolded", async t => {
  const hits = [0, 1, 2].map(index => ({
    agentId: "alpha", at: at - index * 86400000, text: "继续", title: "Alpha conversation",
    kind: "message",    snippet: "继续", matchStart: 0, matchLength: 2,
  }));
  const f = calendarFixture(t, {
    rowsByDay: { [day]: [row({ at, seq: 0 }), row({ at: at - 60000, seq: 0 })] },
    presentationHost: settingsHost(),
    search: async () => ({ total: 3, results: hits, truncated: false, unreadableMonths: [],
      archiveError: false, timelinePartial: false, timelinePartialConversations: [],
      countOnlyMonths: [], decisionBackfillPending: false, matchMs: 1 }),
  });
  f.draw();
  await flush();
  f.one(f.draw(), "my-messages-search-input").props.onChangeText("继续");
  const pause = [...f.timers.pending.entries()].find(([, entry]) => entry.ms < 1000);
  assert.ok(pause, "the search pause is armed");
  f.timers.pending.delete(pause[0]);
  pause[1].callback();
  await flush();
  const tree = f.draw();
  assert.equal(f.all(tree, "my-messages-search-hit").length, 3, "every hit is listed on its own");
  assert.equal(f.all(tree, "my-message-repeat-toggle").length, 0);
});

test("a long folded message previews to three lines and keeps the count visible", async t => {
  const long = ["第一行很长的话", "第二行很长的话", "第三行很长的话", "第四行很长的话", "第五行"].join("\n");
  const rows = [row({ at, seq: 1, text: long }), row({ at: at - 60000, seq: 2, text: long })];
  const f = todayFixture(t, { rows, presentationHost: settingsHost() });
  f.draw();
  await flush();
  const tree = f.draw();
  const toggle = f.one(tree, "my-message-repeat-toggle");
  const body = f.h.nodes(toggle, node => node.props.testID === "my-message-repeat-text")[0];
  const count = f.h.nodes(toggle, node => node.props.testID === "my-message-repeat-count")[0];
  assert.equal(f.h.text(body), "第一行很长的话\n第二行很长的话\n第三行很长的话…");
  assert.equal(body.props.numberOfLines, 3);
  assert.equal(f.h.text(count), "×2");
  assert.equal(count.props.numberOfLines, 1, "the count never wraps");
  assert.equal(count.props.style.flexShrink, 0, "the count is never squeezed off the line");
  assert.ok(f.h.text(toggle).includes("第一行很长的话"));
});

test("answer-shaped messages never fold, whether or not the ledger has settled", async t => {
  for (const text of ["1A", "1A 2B", "2C", "１Ａ ２Ｂ"]) {
    const rows = [row({ at: at - 1000, seq: 1, text }), row({ at, seq: 2, text })];
    const items = fold.foldRepeatedMessages(rows);
    assert.equal(items.length, 2, text);
    assert.ok(items.every(item => item.kind === "single"), text);
    assert.equal(fold.isAnswerShapedText(text), true, text);
  }
  for (const text of ["继续", "Continue", "1About", "hello world"]) {
    assert.equal(fold.isAnswerShapedText(text), false, text);
  }

  const unsettled = calendarFixture(t, {
    rowsByDay: { [day]: [row({ at, seq: 0, text: "1A" }), row({ at: at - 60000, seq: 0, text: "1A" })] },
    daysPatch: { decisionBackfill: { fromDay: "2026-03-01", pendingThroughDay: day } },
    presentationHost: settingsHost(),
  });
  unsettled.draw();
  await flush();
  let tree = unsettled.draw();
  assert.equal(unsettled.all(tree, "my-message-repeat-toggle").length, 0, "no repeat fold while the ledger is unfinished");
  assert.equal(unsettled.all(tree, "my-messages-screen-row").length, 2);

  const today = todayFixture(t, {
    rows: [
      row({ at, seq: 1, text: "1A" }),
      row({ at: at - 60000, seq: 2, text: "1A" }),
      row({ at: at - 120000, seq: 3, text: "2B" }),
      row({ at: at - 180000, seq: 4, text: "2B" }),
    ],
    presentationHost: settingsHost(),
  });
  today.draw();
  await flush();
  tree = today.draw();
  assert.equal(today.all(tree, "my-message-repeat-toggle").length, 0, "the fallback Today page has no ledger and still keeps answers apart");
  assert.equal(today.all(tree, "my-messages-screen-row").length, 4);
});

test("without a host navigation control, clicking an expanded row copies instead of doing nothing", async t => {
  const rows = [row({ at, seq: 1 }), row({ at: at - 60000, seq: 2 })];
  for (const withNavigation of [false]) {
    const today = todayFixture(t, { rows, presentationHost: settingsHost(), withNavigation });
    today.draw();
    await flush();
    today.one(today.draw(), "my-message-repeat-toggle").props.onPress();
    const tree = today.draw();
    const expanded = today.all(tree, "my-messages-screen-row");
    assert.equal(expanded.length, 2);
    expanded[0].props.onPress();
    await flush();
    assert.deepEqual(today.h.copies, ["继续"], "today's expanded row copies when it cannot open");
    assert.deepEqual(today.opened, []);

    const calendar = calendarFixture(t, { rowsByDay: { [day]: rows }, presentationHost: settingsHost(), withNavigation });
    calendar.draw();
    await flush();
    calendar.one(calendar.draw(), "my-message-repeat-toggle").props.onPress();
    const calTree = calendar.draw();
    const calExpanded = calendar.all(calTree, "my-messages-screen-row");
    assert.equal(calExpanded.length, 2);
    calExpanded[0].props.onPress();
    await flush();
    assert.deepEqual(calendar.h.copies, ["继续"], "the calendar's expanded row copies when it cannot open");
    assert.deepEqual(calendar.opened, []);
  }
});

test("today expanding thirty rows keeps the list item and its data in place", async t => {
  const rows = [
    ...Array.from({ length: 30 }, (_, index) => row({ at: at - index * 1000, seq: index + 1 })),
    row({ at: at - 60000, seq: 99, text: "别的话" }),
  ];
  const f = todayFixture(t, { rows, presentationHost: settingsHost() });
  f.draw();
  await flush();
  let tree = f.draw();
  const listBefore = f.one(tree, "my-messages-screen-list");
  const dataBefore = listBefore.props.data;
  const keysBefore = dataBefore.map((item, index) => listBefore.props.keyExtractor(item, index));
  assert.equal(dataBefore.length, 2);
  assert.equal(f.all(tree, "my-message-repeat-toggle").length, 1);

  f.one(tree, "my-message-repeat-toggle").props.onPress();
  tree = f.draw();
  const listExpanded = f.one(tree, "my-messages-screen-list");
  assert.equal(listExpanded.props.data, dataBefore, "expanding reuses the same list data, so the scroll position stays");
  assert.deepEqual(listExpanded.props.data.map((item, index) => listExpanded.props.keyExtractor(item, index)), keysBefore);
  assert.equal(f.all(tree, "my-messages-screen-row").length, 31, "thirty occurrences plus the single row");
  assert.equal(f.all(tree, "my-message-repeat-toggle").length, 1, "the first line stays as the collapse control");

  f.one(tree, "my-message-repeat-toggle").props.onPress();
  tree = f.draw();
  assert.equal(f.one(tree, "my-messages-screen-list").props.data, dataBefore);
  assert.equal(f.all(tree, "my-message-repeat-toggle").length, 1, "the toggle stays mounted, so keyboard focus stays on it");
  assert.equal(f.one(tree, "my-message-repeat-toggle").props.accessibilityState.expanded, false);
});

test("stable display keys survive a newer row and keep duplicate identities unique", () => {
  const older = row({ at: at - 2000, seq: 1, text: "a" });
  const newer = row({ at: at - 1000, seq: 2, text: "b" });
  const beforeKeys = fold.myMessagesDisplayKeys(fold.foldRepeatedMessages([older]));
  const afterKeys = fold.myMessagesDisplayKeys(fold.foldRepeatedMessages([newer, older]));
  assert.deepEqual(afterKeys.slice(1), beforeKeys, "a newer row above leaves the older key unchanged");
  assert.equal(new Set(afterKeys).size, 2);

  const repeatBefore = fold.foldRepeatedMessages([row({ at: at - 3000, seq: 1 }), row({ at: at - 2000, seq: 2 })]);
  const repeatAfter = fold.foldRepeatedMessages([
    row({ at: at - 1000, seq: 3 }), row({ at: at - 3000, seq: 1 }), row({ at: at - 2000, seq: 2 }),
  ]);
  assert.equal(fold.myMessagesDisplayKeys(repeatAfter)[0], fold.myMessagesDisplayKeys(repeatBefore)[0],
    "a folded group keeps its key when another occurrence appears");

  const dup = { agentId: "a", at, seq: 1, title: null, text: "x" };
  const dupItems = [
    { kind: "single", key: `a:${at}:1`, row: dup },
    { kind: "single", key: `a:${at}:1`, row: dup },
    { kind: "single", key: `a:${at}:1`, row: dup },
  ];
  const dupKeys = fold.myMessagesDisplayKeys(dupItems);
  assert.deepEqual(dupKeys, [`a:${at}:1#2`, `a:${at}:1#1`, `a:${at}:1`],
    "the suffix counts from the oldest end");
  assert.equal(new Set(dupKeys).size, 3);

  assert.deepEqual(fold.myMessagesRowKeys([dup, dup]), [`a:${at}:1#1`, `a:${at}:1`]);
  const groupWithNewer = fold.myMessagesRowKeys([row({ at: at + 1000, seq: 9 }), dup, dup]);
  assert.deepEqual(groupWithNewer.slice(1), fold.myMessagesRowKeys([dup, dup]),
    "a group's older rows keep their keys when a newer occurrence joins");
});

test("inserting a newer row at the top keeps every older row's key in the wide list", async t => {
  const oldRows = [
    row({ at: at - 3000, seq: 1, text: "one" }),
    row({ at: at - 2000, seq: 2, text: "two" }),
    row({ at: at - 1000, seq: 3, text: "three" }),
  ];
  const rowsByDay = { [day]: oldRows.slice() };
  const f = calendarFixture(t, { rowsByDay, presentationHost: settingsHost() });
  f.draw();
  await flush();
  const keysOf = tree => {
    const list = f.one(tree, "my-messages-screen-list");
    return list.props.data.map((item, index) => list.props.keyExtractor(item, index));
  };
  const before = keysOf(f.draw());
  assert.equal(before.length, 3);
  rowsByDay[day].unshift(row({ at, seq: 4, text: "newest" }));
  f.one(f.draw(), "my-messages-screen-refresh").props.onPress();
  await flush();
  const after = keysOf(f.draw());
  assert.equal(after.length, 4);
  assert.deepEqual(after.slice(1), before, "older rows keep their keys when a row is inserted above");
});

test("inserting a newer row at the top keeps every older row's key in the compact list", async t => {
  const oldRows = [
    row({ at: at - 3000, seq: 1, text: "one" }),
    row({ at: at - 2000, seq: 2, text: "two" }),
    row({ at: at - 1000, seq: 3, text: "three" }),
  ];
  const rowsByDay = { [day]: oldRows.slice() };
  const f = calendarFixture(t, { rowsByDay, presentationHost: settingsHost(), compact: true });
  f.draw();
  await flush();
  const keysOf = tree => {
    const list = f.one(tree, "my-messages-screen-list");
    const out = [];
    const visit = value => {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object" && typeof value.props?.key === "string") {
        out.push(value.props.key);
      }
    };
    visit(list.props.children);
    return out;
  };
  const before = keysOf(f.draw());
  assert.equal(before.length, 3);
  rowsByDay[day].unshift(row({ at, seq: 4, text: "newest" }));
  f.one(f.draw(), "my-messages-screen-refresh").props.onPress();
  await flush();
  const after = keysOf(f.draw());
  assert.equal(after.length, 4);
  assert.deepEqual(after.slice(1), before, "compact rows keep their keys when a row is inserted above");
});

test("inserting a newer row at the top keeps every older row's key on the today page", async t => {
  const oldRows = [
    row({ at: at - 3000, seq: 1, text: "one" }),
    row({ at: at - 2000, seq: 2, text: "two" }),
    row({ at: at - 1000, seq: 3, text: "three" }),
  ];
  const f = todayFixture(t, { rows: oldRows, presentationHost: settingsHost() });
  f.draw();
  await flush();
  const keysOf = tree => {
    const list = f.one(tree, "my-messages-screen-list");
    return list.props.data.map((item, index) => list.props.keyExtractor(item, index));
  };
  const before = keysOf(f.draw());
  assert.equal(before.length, 3);
  f.setRows([row({ at: at + 5000, seq: 4, text: "newest" }), ...oldRows]);
  f.one(f.draw(), "my-messages-screen-refresh").props.onPress();
  await flush();
  const after = keysOf(f.draw());
  assert.equal(after.length, 4);
  assert.deepEqual(after.slice(1), before, "today rows keep their keys when a row is inserted above");
});

test("the whole message decides answer shape, so ordinary remarks still fold", () => {
  for (const text of ["1A", "1A 2B", "1A,C", "1A,C 2B", "1A (note)", "１Ａ ２Ｂ", "１Ａ，Ｃ", "1A（备注）", "1I", "1I：\n\n写好的答案", "A", "A,B"]) {
    assert.equal(fold.isAnswerShapedText(text), true, text);
    const items = fold.foldRepeatedMessages([row({ at: at - 1000, seq: 1, text }), row({ at, seq: 2, text })]);
    assert.equal(items.length, 2, `${text} stays apart`);
    assert.ok(items.every(item => item.kind === "single"), text);
  }
  for (const text of ["买 3C 产品", "5G 网络", "先做 1A 那条", "继续", "Continue", "1About", "hello world",
    "OK", "ok", "好", "no", "yes", "hi", "1", "2", "y"]) {
    assert.equal(fold.isAnswerShapedText(text), false, text);
  }
  const items = fold.foldRepeatedMessages([
    row({ at: at - 1000, seq: 1, text: "买 3C 产品" }),
    row({ at, seq: 2, text: "买 3C 产品" }),
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "repeat");
  assert.equal(items[0].count, 2);
  assert.equal(items[0].text, "买 3C 产品");
});

test("two different messages in the same millisecond keep their own rows and keys with folding on", async t => {
  const rows = [
    row({ at, seq: 1, text: "first words" }),
    row({ at, seq: 2, text: "second words" }),
  ];
  const today = todayFixture(t, { rows, presentationHost: settingsHost() });
  today.draw();
  await flush();
  let tree = today.draw();
  assert.equal(today.all(tree, "my-message-repeat-toggle").length, 0);
  assert.equal(today.all(tree, "my-messages-screen-row").length, 2);
  const todayList = today.one(tree, "my-messages-screen-list");
  const todayKeys = todayList.props.data.map((item, index) => todayList.props.keyExtractor(item, index));
  assert.equal(todayKeys.length, 2);
  assert.equal(new Set(todayKeys).size, 2, "two different messages keep distinct keys");

  const calendar = calendarFixture(t, { rowsByDay: { [day]: rows }, presentationHost: settingsHost() });
  calendar.draw();
  await flush();
  tree = calendar.draw();
  assert.equal(calendar.all(tree, "my-message-repeat-toggle").length, 0);
  assert.equal(calendar.all(tree, "my-messages-screen-row").length, 2);
  const calendarList = calendar.one(tree, "my-messages-screen-list");
  const calendarKeys = calendarList.props.data.map((item, index) => calendarList.props.keyExtractor(item, index));
  assert.equal(calendarKeys.length, 2);
  assert.equal(new Set(calendarKeys).size, 2, "the same pair keeps distinct keys on the calendar");
});

test("1A,C stays unfolded before and after the ledger settles, without reordering", async t => {
  const decisions = [
    { agentId: "alpha", at: at - 180000, text: "1A,C", title: "Alpha conversation", question: 1, letter: "A", letters: ["A", "C"],
      questionTitle: null, optionText: "An option", unmatched: false, note: null, source: "card", cardSent: true },
    { agentId: "alpha", at, text: "1A,C", title: "Alpha conversation", question: 1, letter: "A", letters: ["A", "C"],
      questionTitle: null, optionText: "An option", unmatched: false, note: null, source: "card", cardSent: true },
  ];
  const rows = [
    row({ at: at - 180000, seq: 0, text: "1A,C" }),
    row({ at: at - 120000, seq: 0, text: "继续" }),
    row({ at: at - 60000, seq: 0, text: "继续" }),
    row({ at, seq: 0, text: "1A,C" }),
  ];
  const daysPatch = { decisionBackfill: { fromDay: "2026-03-01", pendingThroughDay: day } };
  const f = calendarFixture(t, {
    rowsByDay: { [day]: rows }, decisionsByDay: { [day]: decisions },
    daysPatch, presentationHost: settingsHost({ foldAnswerCardAnswers: false }),
  });
  f.draw();
  await flush();
  let tree = f.draw();
  const keysOf = view => {
    const list = f.one(view, "my-messages-screen-list");
    return list.props.data.map((item, index) => list.props.keyExtractor(item, index));
  };
  const beforeKeys = keysOf(tree);
  assert.equal(f.all(tree, "my-message-repeat-toggle").length, 1, "only 继续 folds while the ledger is unfinished");
  assert.equal(foldedPart(f, f.one(tree, "my-message-repeat-toggle"), "my-message-repeat-text"), "继续");
  assert.equal(f.all(tree, "my-messages-screen-row").length, 2, "both 1A,C rows keep their own line");

  daysPatch.decisionBackfill = { fromDay: "2026-03-01", pendingThroughDay: null };
  f.one(tree, "my-messages-screen-refresh").props.onPress();
  await flush();
  tree = f.draw();
  assert.equal(f.all(tree, "my-message-repeat-toggle").length, 1, "only 继续 folds once the ledger settles");
  assert.equal(foldedPart(f, f.one(tree, "my-message-repeat-toggle"), "my-message-repeat-text"), "继续");
  assert.equal(f.all(tree, "my-messages-screen-row").length, 2, "answer-card rows still keep their own line");
  assert.deepEqual(keysOf(tree), beforeKeys, "settling the ledger does not reorder the day");
});

test("ordinary remarks with a colon after a short token still fold", () => {
  for (const text of ["A：同意\nB：反对", "会议记录\n\nA：同意", "Q：为什么\nA：因为", "3D：打印参数", "1A：说明文字", "A：收到"]) {
    assert.equal(fold.isAnswerShapedText(text), false, text);
    const items = fold.foldRepeatedMessages([row({ at: at - 1000, seq: 1, text }), row({ at, seq: 2, text })]);
    assert.equal(items.length, 1, text);
    assert.equal(items[0].kind, "repeat", text);
    assert.equal(items[0].count, 2, text);
  }
});

test("written-answer blocks from the real formatters never fold", () => {
  const modules = createTsModules();
  const root = resolve(__dirname, "..");
  const optionQuestions = modules.load(join(root, "client/option-questions.ts"));
  const sharedQuestions = modules.load(join(root, "shared/option-questions.ts"));
  const customAnswer = modules.load(join(root, "client/option-custom-answer.ts"));
  const parse = optionQuestions.parseOptionQuestions;
  const set1 = parse("Pick?\nA One\nB Two\n\nReply: A");
  const set2 = parse("1) First?\nA One\nB Two\n\n2) Second?\nA One\nB Two\nC Three\nD Four\n\nReply: A");
  const set3 = parse("Z9 First?\nA One\nC Three\nE Five\n\n1) Second?\nA One\nB Two\n\nA3 Third?\nA One\nB Two\nH Eight\n\nReply: A");
  assert.ok(set1 && set2 && set3);
  const custom = (letter, content) => ({ kind: "custom", letter, content });
  const option = (letter, note) => ({ kind: "option", letter, note });
  const messages = [
    customAnswer.formatCustomAnswers(set1, { 0: custom("C", "hello") }).message,
    customAnswer.formatCustomAnswers(set3, { 0: custom("F", "line1\nline2"), 1: custom("C", "single"), 2: custom("I", " end ") }).message,
    customAnswer.formatCustomAnswers(set2, { 0: option("B"), 1: custom("E", "Use the plan.\nSecond line.") }).message,
    sharedQuestions.formatPartialAnswers(set1, { 0: { letter: "C", content: "written body" } }),
    sharedQuestions.formatPartialAnswers(set2, { 0: { letter: "A" }, 1: { letter: "E", content: "body here" } }),
    sharedQuestions.formatPartialOptionAnswer(set1, { 0: { letter: "A" } }),
    sharedQuestions.formatOptionAnswer(set1, { 0: { letter: "A,B", note: "note" } }),
  ];
  for (const text of messages) {
    assert.ok(text && text.length > 0);
    assert.equal(fold.isAnswerShapedText(text), true, text);
    const items = fold.foldRepeatedMessages([row({ at: at - 1000, seq: 1, text }), row({ at, seq: 2, text })]);
    assert.equal(items.length, 2, text);
    assert.ok(items.every(item => item.kind === "single"), text);
  }
  // A block on its own, with no header line before it, is still a block.
  const onlyBlock = messages[0].split("\n\n")[1];
  assert.equal(onlyBlock, "1C：\nhello");
  assert.equal(fold.isAnswerShapedText(onlyBlock), true, onlyBlock);
  const alone = fold.foldRepeatedMessages([row({ at: at - 1000, seq: 1, text: onlyBlock }), row({ at, seq: 2, text: onlyBlock })]);
  assert.equal(alone.length, 2);
  assert.ok(alone.every(item => item.kind === "single"));
});
