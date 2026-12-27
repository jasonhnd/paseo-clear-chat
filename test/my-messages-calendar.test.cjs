const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const calendar = createTsModules().load(join(resolve(__dirname, ".."), "client/my-messages-calendar.ts"));

test("the month grid starts on Monday and pads both ends of a six-week month", () => {
  const november = calendar.buildMonthGrid(2026, 11);
  assert.equal(november.length, 42);
  // 1 November 2026 is a Sunday: six blanks, then the 1st in the Sunday column.
  assert.deepEqual(november.slice(0, 7), [null, null, null, null, null, null, "2026-11-01"]);
  assert.equal(november[35], "2026-11-30");
  assert.deepEqual(november.slice(36), Array(6).fill(null));

  const december = calendar.buildMonthGrid(2026, 12);
  // 1 December 2026 is a Tuesday: one blank before it, and no January day in the grid.
  assert.deepEqual(december.slice(0, 2), [null, "2026-12-01"]);
  assert.equal(december[31], "2026-12-31");
  assert.deepEqual(december.slice(32), Array(10).fill(null));

  const january = calendar.buildMonthGrid(2027, 1);
  // 1 January 2027 is a Friday, so the month crosses the year inside one grid.
  assert.deepEqual(january.slice(0, 5), [null, null, null, null, "2027-01-01"]);
  assert.equal(january[34], "2027-01-31");
});

test("February 2024 shows the leap day and nothing from March", () => {
  const february = calendar.buildMonthGrid(2024, 2);
  assert.equal(february[3], "2024-02-01");
  assert.equal(february[31], "2024-02-29");
  assert.equal(february.filter(day => day === null).length, 42 - 29);
  assert.equal(calendar.daysInMonth(2024, 2), 29);
  assert.equal(calendar.daysInMonth(2026, 2), 28);
});

test("day and month arithmetic carries across a year boundary", () => {
  assert.equal(calendar.addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(calendar.addDays("2027-01-01", -1), "2026-12-31");
  assert.equal(calendar.addMonths("2026-12", 1), "2027-01");
  assert.equal(calendar.addMonths("2027-01", -1), "2026-12");
  assert.equal(calendar.moveDay("2026-12-31", "right"), "2027-01-01");
  assert.equal(calendar.moveDay("2027-01-01", "left"), "2026-12-31");
  assert.equal(calendar.moveDay("2026-11-30", "down"), "2026-12-07");
  assert.deepEqual(calendar.buildWeek("2026-03-15"), [
    "2026-03-09", "2026-03-10", "2026-03-11", "2026-03-12", "2026-03-13", "2026-03-14", "2026-03-15",
  ]);
});

test("the four levels come from nearest-rank quartiles over positive days", () => {
  const thresholds = calendar.quartileThresholds([1, 2, 3, 4, 5]);
  assert.deepEqual(thresholds, [2, 3, 4]);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(count => calendar.countLevel(count, thresholds)), [0, 1, 1, 2, 3, 4]);
  assert.deepEqual(calendar.quartileThresholds([]), [Infinity, Infinity, Infinity]);
  assert.equal(calendar.countLevel(7, calendar.quartileThresholds([])), 1, "no history keeps a positive count at level 1");
  assert.deepEqual(calendar.quartileThresholds([0, 0, 4]), [4, 4, 4]);
});

test("year totals aggregate local days and grey out months outside the record", () => {
  const totals = calendar.monthTotals([
    { day: "2025-12-31", count: 4 },
    { day: "2026-01-02", count: 2 },
    { day: "2026-03-05", count: 7 },
    { day: "2026-03-06", count: 1 },
    { day: "2026-03-07", count: 0 },
  ]);
  assert.deepEqual(totals, { "2025-12": 4, "2026-01": 2, "2026-03": 8 });
  const months = calendar.buildYear(2026, totals, "2026-01-02", "2026-03-15");
  assert.equal(months.length, 12);
  assert.deepEqual(months.map(month => month.total), [2, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(months.map(month => month.selectable), [
    true, true, true, false, false, false, false, false, false, false, false, false,
  ]);
  assert.equal(calendar.buildYear(2025, totals, "2026-01-02", "2026-03-15").every(month => !month.selectable), true);
  assert.equal(calendar.buildYear(2026, totals, null, "2026-03-15")[0].selectable, true,
    "without a first day only the future is disabled");
});

test("day selection refuses the future and the days before the first record", () => {
  assert.equal(calendar.selectableDay("2026-03-15", "2026-01-02", "2026-03-15"), true);
  assert.equal(calendar.selectableDay("2026-03-16", "2026-01-02", "2026-03-15"), false);
  assert.equal(calendar.selectableDay("2026-01-01", "2026-01-02", "2026-03-15"), false);
  assert.equal(calendar.selectableDay("2026-01-01", null, "2026-03-15"), true);
});

test("year keyboard movement follows the grid columns and clamps at both ends", () => {
  assert.equal(calendar.moveMonthFocus(0, "left", 4), 0);
  assert.equal(calendar.moveMonthFocus(11, "right", 4), 11);
  assert.equal(calendar.moveMonthFocus(5, "up", 4), 1);
  assert.equal(calendar.moveMonthFocus(1, "down", 4), 5);
  assert.equal(calendar.moveMonthFocus(3, "up", 2), 1);
  assert.equal(calendar.moveMonthFocus(10, "down", 2), 11);
});

test("the RPC and timeline rows merge by message identity, not by page sequence", () => {
  const feed = createTsModules().load(join(resolve(__dirname, ".."), "client/my-messages-calendar-feed.ts"));
  const rpc = [
    { agentId: "a", at: 1000, seq: 0, text: "same message", title: null },
    { agentId: "a", at: 900, seq: 0, text: "only in the RPC", title: null },
  ];
  const timeline = [
    { agentId: "a", at: 1000, seq: 7, text: "same message", title: "A" },
    { agentId: "a", at: 800, seq: 8, text: "only in the timeline", title: "A" },
  ];
  const merged = feed.mergeCalendarRows(rpc, timeline);
  assert.deepEqual(merged.map(row => row.text), ["same message", "only in the RPC", "only in the timeline"]);
  assert.equal(merged[0].title, null, "the first occurrence keeps its row data");
});

const feedModule = createTsModules().load(join(resolve(__dirname, ".."), "client/my-messages-calendar-feed.ts"));
const settle = () => new Promise(resolve => setImmediate(resolve));

function feedDays(days) {
  const entries = Object.entries(days).map(([day, count]) => ({ day, count })).sort((a, b) => (a.day < b.day ? -1 : 1));
  return {
    days: entries, firstDay: entries[0]?.day ?? null, lastDay: entries.at(-1)?.day ?? null,
    fastConversations: 1, slowConversationIds: [], skippedDatabases: [], directoryPartial: false,
    fromCache: 0, readMs: 1,
  };
}

test("displayed counts add the overwritten fallback delta once", () => {
  assert.equal(feedModule.displayedDayCount({ day: 3 }, { day: 1 }, "day"), 4);
  assert.equal(feedModule.displayedDayCount({ day: 3 }, { day: -1 }, "day"), 2);
  assert.equal(feedModule.displayedDayCount({ day: 3 }, {}, "day"), 3);
});

test("a stopped calendar session never publishes a late days answer", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const snapshots = [];
  const feed = feedModule.createMyMessagesCalendarFeed(() => 1000);
  const session = feed.mount({
    hostId: "host",
    agents: {},
    history: { available: true, timeZone: "UTC", days: () => gate, day: async () => ({ status: "ready", snapshot: { rows: [], directoryPartial: false, fromCache: 0 } }) },
    publish: state => snapshots.push(state),
  });
  await settle();
  const before = snapshots.length;
  session.stop();
  release({ status: "ready", snapshot: feedDays({ "2026-03-15": 1 }) });
  await settle();
  assert.equal(snapshots.length, before, "no publication after stop");
  feed.stop();
});

test("the detail cache keeps at most 120 days and re-reads the evicted day", async () => {
  const days = {};
  for (let index = 0; index < 121; index += 1) {
    const date = new Date(2026, 0, 1 + index);
    days[`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`] = 1;
  }
  let dayCalls = 0;
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 2, 15, 12).getTime());
  const session = feed.mount({
    hostId: "host",
    agents: {},
    history: {
      available: true, timeZone: "UTC",
      days: async () => ({ status: "ready", snapshot: feedDays(days) }),
      day: async () => { dayCalls += 1; return { status: "ready", snapshot: { rows: [], directoryPartial: false, fromCache: 0 } }; },
    },
    publish: () => {},
  });
  await session.ready;
  const keys = Object.keys(days).filter(day => day !== "2026-03-15").sort();
  for (const day of keys) {
    session.select(day);
    await settle();
  }
  const afterAll = dayCalls;
  session.select("2026-03-15");
  await settle();
  assert.equal(dayCalls, afterAll + 1, "the oldest day was evicted and read again");
  feed.stop();
});

const feedFlush = async () => { for (let step = 0; step < 10; step += 1) await settle(); };

function feedDaysWith(entries, extras = {}) {
  return { ...feedDays(entries), ...extras };
}

function feedDayResult(rows, extras = {}) {
  return { rows, counted: [], directoryPartial: false, fromCache: 0, ...extras };
}

function feedAgent(id, title, lastAt) {
  return {
    id, title, updatedAt: new Date(lastAt).toISOString(),
    lastUserMessageAt: new Date(lastAt).toISOString(), labels: {},
  };
}

function feedTimeline(text, time, seq) {
  return { timestamp: new Date(time).toISOString(), seqStart: seq, item: { type: "user_message", text } };
}

function feedAgents(directory, histories) {
  return {
    async list() {
      return { entries: directory().map(entry => ({ agent: entry })), pageInfo: { hasMore: false, nextCursor: null } };
    },
    ref(id) {
      return { timeline: { async refetch() {
        const history = histories.get(id);
        const entries = typeof history === "function" ? await history() : history;
        return { entries: entries ?? [], hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null };
      } } };
    },
  };
}

function feedRanking(snapshot, day, month) {
  const extras = [];
  for (const [date, perConversation] of Object.entries(snapshot.extraConversations)) {
    if (date !== day) continue;
    for (const [agentId, extra] of Object.entries(perConversation)) {
      extras.push({ agentId, title: extra.title, count: extra.count, lastAt: extra.lastAt });
    }
  }
  return calendar.mergeConversationMonths(snapshot.conversationMonths[month] ?? [], extras);
}

test("reopening the screen starts a new generation and re-reads a moved same-count day", async () => {
  const day = "2026-03-14";
  const today = "2026-03-15";
  const oldBase = new Date(2026, 2, 14, 10).getTime();
  const newBase = new Date(2026, 2, 14, 11).getTime();
  let moved = false;
  let dayCalls = 0;
  const histories = new Map([
    ["a", [
      feedTimeline("old alpha one", oldBase, 1),
      feedTimeline("old alpha two", oldBase + 1000, 2),
      feedTimeline("old alpha three", oldBase + 2000, 3),
    ]],
  ]);
  const directory = () => (moved
    ? [feedAgent("b", "Beta conversation", newBase + 2000)]
    : [feedAgent("a", "Alpha conversation", oldBase + 2000)]);
  const monthEntries = () => (moved
    ? [{ month: "2026-03", agentId: "b", title: "Beta conversation", count: 3, lastAt: newBase + 2000 }]
    : [{ month: "2026-03", agentId: "a", title: "Alpha conversation", count: 3, lastAt: oldBase + 2000 }]);
  const history = {
    available: true,
    timeZone: "UTC",
    days: async () => ({
      status: "ready",
      snapshot: feedDaysWith({ [today]: 1, [day]: 3 }, {
        slowConversationIds: moved ? [] : ["a"],
        conversationMonths: monthEntries(),
      }),
    }),
    day: async input => {
      if (input !== day) return { status: "ready", snapshot: feedDayResult([]) };
      dayCalls += 1;
      if (!moved) return { status: "ready", snapshot: feedDayResult([]) };
      return {
        status: "ready",
        snapshot: feedDayResult([
          { agentId: "b", at: newBase, text: "new beta one" },
          { agentId: "b", at: newBase + 1000, text: "new beta two" },
          { agentId: "b", at: newBase + 2000, text: "new beta three" },
        ]),
      };
    },
  };
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 2, 15, 12).getTime());
  const snapshots = [];
  const mountIt = () => feed.mount({
    hostId: "host", agents: feedAgents(directory, histories), history,
    publish: state => snapshots.push(state),
  });

  const first = mountIt();
  await first.ready;
  first.select(day);
  await feedFlush();
  let snap = snapshots.at(-1);
  assert.deepEqual(snap.detail.rows.map(row => row.text), ["old alpha three", "old alpha two", "old alpha one"]);
  assert.equal(snap.extraDays[day], 3);
  assert.equal(feedModule.displayedDayCount(snap.days, snap.extraDays, day), 6);
  first.stop();

  moved = true;
  dayCalls = 0;
  const second = mountIt();
  await second.ready;
  snap = snapshots.at(-1);
  assert.equal(snap.extraDays[day], undefined, "old generation extras are gone before the day is read again");
  assert.equal(feedModule.displayedDayCount(snap.days, snap.extraDays, day), 3, "the cell uses the host count");
  second.select(day);
  await feedFlush();
  snap = snapshots.at(-1);
  assert.deepEqual(snap.detail.rows.map(row => row.text), ["new beta three", "new beta two", "new beta one"]);
  assert.deepEqual(snap.detail.rows.map(row => row.agentId), ["b", "b", "b"]);
  assert.equal(snap.extraDays[day], undefined);
  assert.equal(feedModule.displayedDayCount(snap.days, snap.extraDays, day), 3);
  assert.deepEqual(feedRanking(snap, day, "2026-03").map(entry => [entry.agentId, entry.count]), [["b", 3]]);
  feed.stop();
});

test("refresh starts a new generation: unread days drop old extras and the day is read once per generation", async () => {
  const day = "2026-03-14";
  const today = "2026-03-15";
  const oldBase = new Date(2026, 2, 14, 10).getTime();
  const newBase = new Date(2026, 2, 14, 11).getTime();
  let moved = false;
  let dayCalls = 0;
  const histories = new Map([
    ["a", [
      feedTimeline("old alpha one", oldBase, 1),
      feedTimeline("old alpha two", oldBase + 1000, 2),
      feedTimeline("old alpha three", oldBase + 2000, 3),
    ]],
  ]);
  const directory = () => (moved
    ? [feedAgent("b", "Beta conversation", newBase + 2000)]
    : [feedAgent("a", "Alpha conversation", oldBase + 2000)]);
  const monthEntries = () => (moved
    ? [{ month: "2026-03", agentId: "b", title: "Beta conversation", count: 3, lastAt: newBase + 2000 }]
    : [{ month: "2026-03", agentId: "a", title: "Alpha conversation", count: 3, lastAt: oldBase + 2000 }]);
  const history = {
    available: true,
    timeZone: "UTC",
    days: async () => ({
      status: "ready",
      snapshot: feedDaysWith({ [today]: 1, [day]: 3 }, {
        slowConversationIds: moved ? [] : ["a"],
        conversationMonths: monthEntries(),
      }),
    }),
    day: async input => {
      if (input !== day) return { status: "ready", snapshot: feedDayResult([]) };
      dayCalls += 1;
      if (!moved) return { status: "ready", snapshot: feedDayResult([]) };
      return {
        status: "ready",
        snapshot: feedDayResult([
          { agentId: "b", at: newBase, text: "new beta one" },
          { agentId: "b", at: newBase + 1000, text: "new beta two" },
          { agentId: "b", at: newBase + 2000, text: "new beta three" },
        ]),
      };
    },
  };
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 2, 15, 12).getTime());
  const snapshots = [];
  const session = feed.mount({
    hostId: "host", agents: feedAgents(directory, histories), history,
    publish: state => snapshots.push(state),
  });
  await session.ready;
  session.select(day);
  await feedFlush();
  let snap = snapshots.at(-1);
  assert.equal(snap.extraDays[day], 3);
  assert.equal(feedModule.displayedDayCount(snap.days, snap.extraDays, day), 6);
  session.select(today);
  await feedFlush();

  moved = true;
  const callsBeforeRefresh = dayCalls;
  session.refresh();
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(dayCalls, callsBeforeRefresh, "refresh reads only the selected day");
  assert.equal(snap.extraDays[day], undefined, "the unread day drops the old generation's extras");
  assert.equal(feedModule.displayedDayCount(snap.days, snap.extraDays, day), 3);

  session.select(day);
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(dayCalls, callsBeforeRefresh + 1);
  assert.deepEqual(snap.detail.rows.map(row => row.text), ["new beta three", "new beta two", "new beta one"]);
  assert.equal(snap.extraDays[day], undefined);
  assert.equal(feedModule.displayedDayCount(snap.days, snap.extraDays, day), 3);
  assert.deepEqual(feedRanking(snap, day, "2026-03").map(entry => [entry.agentId, entry.count]), [["b", 3]]);

  session.select(today);
  await feedFlush();
  session.select(day);
  await feedFlush();
  assert.equal(dayCalls, callsBeforeRefresh + 1, "going back to the day inside one generation uses the record");
  feed.stop();
});

test("a same-count day with only its text changed shows the new text after reopening", async () => {
  const day = "2026-03-14";
  const today = "2026-03-15";
  const at = new Date(2026, 2, 14, 10).getTime();
  let body = "first body";
  let dayCalls = 0;
  const history = {
    available: true,
    timeZone: "UTC",
    days: async () => ({ status: "ready", snapshot: feedDaysWith({ [today]: 1, [day]: 1 }) }),
    day: async input => {
      if (input !== day) return { status: "ready", snapshot: feedDayResult([]) };
      dayCalls += 1;
      return { status: "ready", snapshot: feedDayResult([{ agentId: "f", at, text: body }]) };
    },
  };
  const directory = () => [feedAgent("f", "Fast conversation", at)];
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 2, 15, 12).getTime());
  const snapshots = [];
  const mountIt = () => feed.mount({
    hostId: "host", agents: feedAgents(directory, new Map()), history,
    publish: state => snapshots.push(state),
  });

  const first = mountIt();
  await first.ready;
  first.select(day);
  await feedFlush();
  assert.deepEqual(snapshots.at(-1).detail.rows.map(row => row.text), ["first body"]);
  first.select(today);
  await feedFlush();
  first.select(day);
  await feedFlush();
  assert.equal(dayCalls, 1, "one generation reads a day once");
  assert.deepEqual(snapshots.at(-1).detail.rows.map(row => row.text), ["first body"]);
  first.stop();

  body = "second body";
  const second = mountIt();
  await second.ready;
  second.select(day);
  await feedFlush();
  const snap = snapshots.at(-1);
  assert.equal(dayCalls, 2, "the new generation reads the day again");
  assert.deepEqual(snap.detail.rows.map(row => row.text), ["second body"]);
  feed.stop();
});

test("a stale day read settling after refresh never marks the new generation", async () => {
  const today = "2026-03-15";
  const staleDay = "2026-03-14";
  let releaseStale;
  const staleGate = new Promise(resolve => { releaseStale = resolve; });
  let staleAsked = false;
  let daysRound = 0;
  const history = {
    available: true,
    timeZone: "UTC",
    days: async () => {
      daysRound += 1;
      return {
        status: "ready",
        snapshot: feedDaysWith({ [today]: 1, [staleDay]: 2 }, {
          skippedDatabases: daysRound === 1 ? ["old-db"] : ["new-db"],
        }),
      };
    },
    day: async input => {
      if (input === staleDay && !staleAsked) {
        staleAsked = true;
        return staleGate;
      }
      return { status: "ready", snapshot: feedDayResult([]) };
    },
  };
  const directory = () => [feedAgent("f", "Fast conversation", new Date(2026, 2, 14, 10).getTime())];
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 2, 15, 12).getTime());
  const snapshots = [];
  const session = feed.mount({
    hostId: "host", agents: feedAgents(directory, new Map()), history,
    publish: state => snapshots.push(state),
  });
  await session.ready;
  session.select(staleDay);
  await feedFlush();
  session.select(today);
  await feedFlush();
  session.refresh();
  await feedFlush();
  let snap = snapshots.at(-1);
  assert.deepEqual(snap.notices.skippedDatabases, ["new-db"]);

  releaseStale({ status: "error" });
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(snap.uncertainDays[staleDay], undefined, "the stale failure does not mark the day");
  assert.deepEqual(snap.notices.skippedDatabases, ["new-db"]);
  assert.equal(snap.detail.day, today);
  assert.equal(snap.extraDays[staleDay], undefined);
  feed.stop();
});

test("a stale directory failure arriving after refresh cannot restore old notices", async () => {
  const today = "2026-03-15";
  const staleDay = "2026-03-14";
  let rejectDirectory;
  let directoryAsked = false;
  let daysRound = 0;
  const directoryGate = new Promise((_, reject) => { rejectDirectory = reject; });
  const agents = {
    async list() {
      if (!directoryAsked) {
        directoryAsked = true;
        return directoryGate;
      }
      return { entries: [], pageInfo: { hasMore: false, nextCursor: null } };
    },
    ref() {
      return { timeline: { async refetch() {
        return { entries: [], hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null };
      } } };
    },
  };
  const history = {
    available: true,
    timeZone: "UTC",
    days: async () => {
      daysRound += 1;
      return {
        status: "ready",
        snapshot: feedDaysWith({ [today]: 1, [staleDay]: 2 }, {
          skippedDatabases: daysRound === 1 ? ["old-db"] : ["new-db"],
        }),
      };
    },
    day: async input => (input === staleDay
      ? { status: "ready", snapshot: feedDayResult([{ agentId: "f", at: new Date(2026, 2, 14, 10).getTime(), text: "row" }]) }
      : { status: "ready", snapshot: feedDayResult([]) }),
  };
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 2, 15, 12).getTime());
  const snapshots = [];
  const session = feed.mount({
    hostId: "host", agents, history,
    publish: state => snapshots.push(state),
  });
  await session.ready;
  session.select(staleDay);
  await feedFlush();
  assert.equal(directoryAsked, true);
  session.select(today);
  await feedFlush();
  session.refresh();
  await feedFlush();
  assert.deepEqual(snapshots.at(-1).notices.skippedDatabases, ["new-db"]);

  rejectDirectory(new Error("the old directory read failed"));
  await feedFlush();
  const snap = snapshots.at(-1);
  assert.deepEqual(snap.notices.skippedDatabases, ["new-db"], "the stale failure cannot restore old notices");
  assert.equal(snap.uncertainDays[staleDay], undefined);
  assert.equal(snap.extraDays[staleDay], undefined);
  feed.stop();
});
