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

test("the detail cache keeps at most 120 details and re-reads the evicted day with its extras", async () => {
  const dates = [];
  const atByDay = new Map();
  for (let index = 0; index < 121; index += 1) {
    const date = new Date(2026, 0, 1 + index);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    dates.push(key);
    atByDay.set(key, new Date(2026, 0, 1 + index, 9).getTime());
  }
  const days = Object.fromEntries(dates.map(day => [day, 1]));
  const histories = new Map([["s", dates.map((day, index) => (
    feedTimeline(`extra ${day}`, atByDay.get(day) + 3_600_000, index + 1)
  ))]]);
  let dayCalls = 0;
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 4, 15, 12).getTime());
  const snapshots = [];
  const session = feed.mount({
    hostId: "host",
    agents: feedAgents(() => [feedAgent("s", "Slow conversation", atByDay.get(dates[120]) + 3_600_000)], histories),
    history: {
      available: true, timeZone: "UTC",
      days: async () => ({ status: "ready", snapshot: feedDaysWith(days, { slowConversationIds: ["s"] }) }),
      day: async input => {
        dayCalls += 1;
        const key = typeof input === "string" ? input : input.day;
        return { status: "ready", snapshot: feedDayResult([{ agentId: "r", at: atByDay.get(key), text: `rpc ${key}` }]) };
      },
    },
    initialDay: dates[0],
    publish: state => snapshots.push(state),
  });
  await session.ready;
  for (const day of dates.slice(1)) {
    session.select(day);
    await settle();
  }
  let snap = snapshots.at(-1);
  assert.equal(snap.extraDays[dates[0]], 1, "the evicted day keeps its extra rows");
  assert.equal(feedModule.displayedDayCount(snap.days, snap.extraDays, dates[0]), 2);
  const afterAll = dayCalls;
  session.select(dates[0]);
  await feedFlush();
  assert.equal(dayCalls, afterAll + 1, "the evicted day was read again");
  snap = snapshots.at(-1);
  assert.equal(snap.extraDays[dates[0]], 1, "the reread keeps the day's extra rows");
  assert.equal(feedModule.displayedDayCount(snap.days, snap.extraDays, dates[0]), 2);
  assert.equal(snap.uncertainDays[dates[0]], undefined);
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

function calendarGate() {
  let release;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    release = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, release, reject };
}

function calendarPage(entries) {
  return { entries, hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null };
}

test("a switched-away read settles its own day without touching the open day or its notices", async () => {
  const dayA = "2026-03-14";
  const dayB = "2026-03-15";
  const dayC = "2026-03-13";
  const atA = new Date(2026, 2, 14, 10).getTime();
  const atB = new Date(2026, 2, 15, 10).getTime();
  const atC = new Date(2026, 2, 13, 10).getTime();
  let aCalls = 0;
  const gateA = calendarGate();
  const history = {
    available: true, timeZone: "UTC",
    days: async () => ({
      status: "ready",
      snapshot: feedDaysWith({ [dayA]: 1, [dayB]: 1, [dayC]: 1 }, { skippedDatabases: ["old-db"] }),
    }),
    day: async input => {
      const key = typeof input === "string" ? input : input.day;
      if (key === dayA) {
        aCalls += 1;
        await gateA.promise;
        return {
          status: "ready",
          snapshot: feedDayResult([{ agentId: "a", at: atA, text: "a row" }], { cacheFull: ["2026-02"] }),
        };
      }
      if (key === dayB) {
        return {
          status: "ready",
          snapshot: feedDayResult([{ agentId: "b", at: atB, text: "b row" }], { cacheFull: ["2026-03"] }),
        };
      }
      return { status: "ready", snapshot: feedDayResult([{ agentId: "c", at: atC, text: "c row" }]) };
    },
  };
  const directory = [feedAgent("a", "A chat", atA), feedAgent("b", "B chat", atB), feedAgent("c", "C chat", atC)];
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 2, 15, 12).getTime());
  const snapshots = [];
  const session = feed.mount({
    hostId: "host", agents: feedAgents(() => directory, new Map()), history, initialDay: dayC,
    publish: state => snapshots.push(state),
  });
  await session.ready;
  await feedFlush();
  session.select(dayA);
  await settle();
  assert.equal(aCalls, 1);
  session.select(dayB);
  await feedFlush();
  let snap = snapshots.at(-1);
  assert.equal(snap.selectedDay, dayB);
  assert.deepEqual(snap.detail.rows.map(row => row.text), ["b row"]);

  gateA.release();
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(snap.selectedDay, dayB, "the open day stays selected");
  assert.equal(snap.detail.day, dayB);
  assert.deepEqual(snap.detail.rows.map(row => row.text), ["b row"], "the open day's rows stay");
  assert.equal(snap.uncertainDays[dayA], undefined, "the switched-away day settles complete");
  assert.deepEqual(snap.notices.skippedDatabases, ["old-db"]);
  assert.deepEqual([...snap.notices.cacheFull].sort(), ["2026-02", "2026-03"],
    "the switched-away settlement merges its notices into the newer snapshot");
  session.select(dayA);
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(aCalls, 1, "the settled day is stored for replay");
  assert.deepEqual(snap.detail.rows.map(row => row.text), ["a row"]);
  feed.stop();
});

test("a switched-away read stops at a short directory, marks the day and drops its earlier extras", async () => {
  const dayA = "2026-03-14";
  const dayB = "2026-03-15";
  const atA = hour => new Date(2026, 2, 14, hour).getTime();
  const atB = new Date(2026, 2, 15, 9).getTime();
  let directoryStarts = 0;
  let shortPage = 0;
  const shortGate = calendarGate();
  const agents = {
    async list(input) {
      const cursor = input?.page?.cursor;
      if (!cursor) {
        directoryStarts += 1;
        if (directoryStarts === 1) {
          return {
            entries: [
              { agent: feedAgent("s1", "S1 chat", atA(10)) },
              { agent: feedAgent("s2", "S2 chat", atA(11)) },
            ],
            pageInfo: { hasMore: false, nextCursor: null },
          };
        }
        await shortGate.promise;
        return { entries: [], pageInfo: { hasMore: true, nextCursor: "short-0" } };
      }
      shortPage += 1;
      return { entries: [], pageInfo: { hasMore: true, nextCursor: `short-${shortPage}` } };
    },
    ref(id) {
      return { timeline: { async refetch() {
        const entries = id === "s1" ? [feedTimeline("s1 extra", atA(10), 1)] : [];
        return calendarPage(entries);
      } } };
    },
  };
  const history = {
    available: true, timeZone: "UTC",
    days: async () => ({ status: "ready", snapshot: feedDaysWith({ [dayA]: 1, [dayB]: 1 }, { slowConversationIds: ["s1", "s2"] }) }),
    day: async input => {
      const key = typeof input === "string" ? input : input.day;
      return {
        status: "ready",
        snapshot: feedDayResult([{ agentId: "r", at: key === dayA ? atA(9) : atB, text: `rpc ${key}` }]),
      };
    },
  };
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 2, 15, 12).getTime());
  const snapshots = [];
  const session = feed.mount({ hostId: "host", agents, history, initialDay: dayA, publish: state => snapshots.push(state) });
  await session.ready;
  await feedFlush();
  let snap = snapshots.at(-1);
  assert.equal(snap.extraDays[dayA], 1, "the first read proved an extra row");
  assert.equal(snap.uncertainDays[dayA], true);

  session.retry();
  await settle();
  while (directoryStarts < 2) await settle();
  session.select(dayB);
  await settle();
  assert.equal(snapshots.at(-1).detail.day, dayB);
  assert.equal(snapshots.at(-1).extraDays[dayA], 1, "the earlier extra row is still there while the reread waits");

  shortGate.release();
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(directoryStarts, 2);
  assert.equal(snap.extraDays[dayA], undefined, "the short directory takes back the earlier extra row");
  assert.equal(feedModule.displayedDayCount(snap.days, snap.extraDays, dayA), 1);
  assert.equal(snap.uncertainDays[dayA], true, "the switched-away day is marked possibly incomplete");
  assert.equal(snap.selectedDay, dayB);
  assert.equal(snap.detail.day, dayB, "the open day's detail is not replaced");
  assert.deepEqual(snap.detail.rows.map(row => row.text), [`rpc ${dayB}`]);
  feed.stop();
});

test("a switched-away read whose directory fails still marks the day", async () => {
  const dayA = "2026-03-14";
  const dayB = "2026-03-15";
  const atA = new Date(2026, 2, 14, 9).getTime();
  const directoryGate = calendarGate();
  let directoryStarts = 0;
  const agents = {
    async list() {
      directoryStarts += 1;
      await directoryGate.promise;
      return { entries: [], pageInfo: { hasMore: false, nextCursor: null } };
    },
    ref() {
      return { timeline: { async refetch() { return calendarPage([]); } } };
    },
  };
  const history = {
    available: true, timeZone: "UTC",
    days: async () => ({ status: "ready", snapshot: feedDays({ [dayA]: 1 }) }),
    day: async input => {
      const key = typeof input === "string" ? input : input.day;
      return { status: "ready", snapshot: feedDayResult(key === dayA ? [{ agentId: "r", at: atA, text: "a row" }] : []) };
    },
  };
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 2, 15, 12).getTime());
  const snapshots = [];
  const session = feed.mount({ hostId: "host", agents, history, initialDay: dayB, publish: state => snapshots.push(state) });
  await session.ready;
  await feedFlush();
  session.select(dayA);
  await settle();
  while (directoryStarts < 1) await settle();
  session.select(dayB);
  await feedFlush();
  assert.equal(snapshots.at(-1).detail.day, dayB);

  directoryGate.reject(new Error("the directory read failed"));
  await feedFlush();
  const snap = snapshots.at(-1);
  assert.equal(snap.uncertainDays[dayA], true, "the failed directory read marks the switched-away day");
  assert.equal(snap.extraDays[dayA], undefined);
  assert.equal(snap.selectedDay, dayB);
  assert.equal(snap.detail.day, dayB);
  feed.stop();
});

test("a switched-away read with a complete directory and nothing left to read settles complete", async () => {
  const dayA = "2026-03-14";
  const dayB = "2026-03-15";
  const atA = new Date(2026, 2, 14, 9).getTime();
  const atB = new Date(2026, 2, 15, 9).getTime();
  let aCalls = 0;
  let directoryStarts = 0;
  const directoryGate = calendarGate();
  const agents = {
    async list() {
      directoryStarts += 1;
      await directoryGate.promise;
      return {
        entries: [{ agent: feedAgent("s", "Slow chat", new Date(2026, 2, 13, 23).getTime()) }],
        pageInfo: { hasMore: false, nextCursor: null },
      };
    },
    ref() {
      return { timeline: { async refetch() { return calendarPage([]); } } };
    },
  };
  const history = {
    available: true, timeZone: "UTC",
    days: async () => ({ status: "ready", snapshot: feedDaysWith({ [dayA]: 1, [dayB]: 1 }, { slowConversationIds: ["s"] }) }),
    day: async input => {
      const key = typeof input === "string" ? input : input.day;
      if (key === dayA) aCalls += 1;
      return {
        status: "ready",
        snapshot: feedDayResult([{ agentId: "r", at: key === dayA ? atA : atB, text: `row ${key}` }]),
      };
    },
  };
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 2, 15, 12).getTime());
  const snapshots = [];
  const session = feed.mount({ hostId: "host", agents, history, initialDay: dayA, publish: state => snapshots.push(state) });
  while (directoryStarts === 0) await settle();
  session.select(dayB);
  await settle();
  directoryGate.release();
  await feedFlush();
  await session.ready;
  let snap = snapshots.at(-1);
  assert.equal(snap.selectedDay, dayB);
  assert.equal(snap.detail.day, dayB);
  assert.deepEqual(snap.detail.rows.map(row => row.text), [`row ${dayB}`]);
  assert.equal(snap.uncertainDays[dayA], undefined, "the complete day is not marked after the switch");
  assert.equal(snap.extraDays[dayA], undefined);
  const before = aCalls;
  session.select(dayA);
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(aCalls, before, "the complete record is kept for replay");
  assert.deepEqual(snap.detail.rows.map(row => row.text), [`row ${dayA}`]);
  feed.stop();
});

test("a switched-away read that still has timelines to read stops and keeps earlier extras", async () => {
  const dayA = "2026-03-14";
  const dayB = "2026-03-15";
  const atA = hour => new Date(2026, 2, 14, hour).getTime();
  const atB = new Date(2026, 2, 15, 10).getTime();
  const reads = new Map();
  const gates = new Map();
  const histories = new Map([
    ["s1", [feedTimeline("s1 extra", atA(10), 1)]],
    ["s2", []],
  ]);
  const agents = {
    async list() {
      return {
        entries: [feedAgent("s1", "S1 chat", atA(10)), feedAgent("s2", "S2 chat", atA(11))]
          .map(entry => ({ agent: entry })),
        pageInfo: { hasMore: false, nextCursor: null },
      };
    },
    ref(id) {
      return { timeline: { async refetch() {
        const count = (reads.get(id) ?? 0) + 1;
        reads.set(id, count);
        const gate = gates.get(`${id}:${count}`);
        if (gate) await gate.promise;
        return calendarPage(histories.get(id) ?? []);
      } } };
    },
  };
  let aCalls = 0;
  const history = {
    available: true, timeZone: "UTC",
    days: async () => ({
      status: "ready",
      snapshot: feedDaysWith({ [dayA]: 1, [dayB]: 1 }, { slowConversationIds: ["s1", "s2"] }),
    }),
    day: async input => {
      const key = typeof input === "string" ? input : input.day;
      if (key === dayA) aCalls += 1;
      return {
        status: "ready",
        snapshot: feedDayResult([{ agentId: "r", at: key === dayA ? atA(9) : atB, text: `rpc ${key}` }]),
      };
    },
  };
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 2, 15, 12).getTime());
  const snapshots = [];
  const session = feed.mount({ hostId: "host", agents, history, initialDay: dayA, publish: state => snapshots.push(state) });
  await session.ready;
  await feedFlush();
  let snap = snapshots.at(-1);
  assert.equal(snap.extraDays[dayA], 1);
  assert.equal(snap.uncertainDays[dayA], true);
  assert.equal(reads.get("s1"), 1);
  assert.equal(reads.get("s2"), 1);

  session.select(dayB);
  await feedFlush();
  assert.equal(snapshots.at(-1).detail.day, dayB);

  const gateS2 = calendarGate();
  gates.set("s2:2", gateS2);
  session.select(dayA);
  await settle();
  for (let step = 0; step < 10 && (reads.get("s2") ?? 0) < 2; step += 1) await settle();
  assert.equal(reads.get("s2"), 2);
  session.select(dayB);
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(snap.detail.day, dayB);
  assert.equal(snap.extraDays[dayA], 1, "the earlier extra row stays while the reread is unfinished");
  gateS2.release();
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(reads.get("s1"), 1, "the remaining conversation is not read in the background");
  assert.equal(snap.uncertainDays[dayA], true, "the interrupted reread marks the day");
  assert.equal(snap.extraDays[dayA], 1, "the earlier extra rows are kept");
  assert.equal(feedModule.displayedDayCount(snap.days, snap.extraDays, dayA), 2);
  assert.equal(snap.selectedDay, dayB);
  assert.equal(snap.detail.day, dayB);
  assert.deepEqual(snap.detail.rows.map(row => row.text), [`rpc ${dayB}`]);

  histories.set("s2", [feedTimeline("s2 row", atA(11), 1)]);
  session.select(dayA);
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(aCalls, 3, "opening the day again reads it again");
  assert.equal(snap.uncertainDays[dayA], undefined, "the complete reread clears the mark");
  assert.equal(snap.extraDays[dayA], 2);
  assert.equal(snap.detail.day, dayA);
  feed.stop();
});

test("a clean zero-row day with no slow conversations settles normally after a switch", async () => {
  const dayB = "2026-03-15";
  const dayA = "2026-03-14";
  const atB = new Date(2026, 2, 15, 9).getTime();
  let aCalls = 0;
  const gateA = calendarGate();
  const history = {
    available: true, timeZone: "UTC",
    days: async () => ({ status: "ready", snapshot: feedDays({ [dayB]: 1 }) }),
    day: async input => {
      const key = typeof input === "string" ? input : input.day;
      if (key === dayA) {
        aCalls += 1;
        await gateA.promise;
        return { status: "ready", snapshot: feedDayResult([]) };
      }
      return { status: "ready", snapshot: feedDayResult([{ agentId: "b", at: atB, text: "b row" }]) };
    },
  };
  const agents = {
    async list() {
      return { entries: [{ agent: feedAgent("b", "B chat", atB) }], pageInfo: { hasMore: false, nextCursor: null } };
    },
    ref() {
      return { timeline: { async refetch() { return calendarPage([]); } } };
    },
  };
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 2, 15, 12).getTime());
  const snapshots = [];
  const session = feed.mount({ hostId: "host", agents, history, initialDay: dayB, publish: state => snapshots.push(state) });
  await session.ready;
  await feedFlush();
  session.select(dayA);
  await settle();
  assert.equal(aCalls, 1);
  session.select(dayB);
  await feedFlush();
  gateA.release();
  await feedFlush();
  let snap = snapshots.at(-1);
  assert.equal(aCalls, 1);
  assert.equal(snap.uncertainDays[dayA], undefined, "the empty day is not marked");
  assert.equal(snap.extraDays[dayA], undefined);
  assert.equal(snap.selectedDay, dayB);
  assert.equal(snap.detail.day, dayB);
  assert.deepEqual(snap.detail.rows.map(row => row.text), ["b row"]);
  session.select(dayA);
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(aCalls, 1, "the empty day is kept for replay");
  assert.equal(snap.detail.day, dayA);
  assert.equal(snap.detail.rows.length, 0);
  feed.stop();
});

async function staleDirectoryScenario(mode, short) {
  const dayA = "2026-03-14";
  const dayB = "2026-03-15";
  const atA = new Date(2026, 2, 14, 8).getTime();
  const atB = new Date(2026, 2, 15, 9).getTime();
  let directoryStarts = 0;
  let oldPage = 0;
  const oldGate = calendarGate();
  const firstListingStarted = calendarGate();
  const agents = {
    async list(input) {
      const cursor = input?.page?.cursor;
      if (!cursor) {
        directoryStarts += 1;
        if (directoryStarts === 1) {
          firstListingStarted.release();
          return oldGate.promise;
        }
        return {
          entries: [{ agent: feedAgent("x", "X chat", atA) }],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      }
      oldPage += 1;
      return { entries: [], pageInfo: { hasMore: true, nextCursor: `old-${oldPage}` } };
    },
    ref() {
      return { timeline: { async refetch() { return calendarPage([]); } } };
    },
  };
  const history = {
    available: true, timeZone: "UTC",
    days: async () => ({ status: "ready", snapshot: feedDays({ [dayA]: 1, [dayB]: 1 }) }),
    day: async input => {
      const key = typeof input === "string" ? input : input.day;
      return {
        status: "ready",
        snapshot: feedDayResult([{ agentId: "r", at: key === dayA ? atA : atB, text: `row ${key}` }]),
      };
    },
  };
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 2, 15, 12).getTime());
  const snapshots = [];
  const session = feed.mount({
    hostId: "host", agents, history, initialDay: dayA,
    publish: state => snapshots.push(state),
  });
  await firstListingStarted.promise;
  await feedFlush();
  assert.equal(directoryStarts, 1);
  if (mode === "refresh") session.refresh();
  else session.retry();
  await feedFlush();
  assert.equal(directoryStarts, 2, "the new read starts a fresh directory listing");
  if (short) oldGate.release({ entries: [], pageInfo: { hasMore: true, nextCursor: "old-0" } });
  else oldGate.reject(new Error("the old directory read failed"));
  await feedFlush();
  assert.equal(directoryStarts, 2, "the stale directory answer cannot clear the new directory");
  const before = directoryStarts;
  session.select(dayB);
  await feedFlush();
  const snap = snapshots.at(-1);
  assert.equal(directoryStarts, before, "opening another day reuses the new directory without listing again");
  assert.equal(snap.selectedDay, dayB);
  assert.equal(snap.detail.day, dayB);
  assert.deepEqual(snap.detail.rows.map(row => row.text), [`row ${dayB}`]);
  assert.equal(snap.uncertainDays[dayB], undefined);
  feed.stop();
}

test("a stale directory failure after refresh or retry cannot clear the new directory", async () => {
  await staleDirectoryScenario("refresh", false);
  await staleDirectoryScenario("retry", false);
});

test("a stale short directory after refresh or retry cannot clear the new directory", async () => {
  await staleDirectoryScenario("refresh", true);
  await staleDirectoryScenario("retry", true);
});

test("a full detail cache keeps the cells, summary and ranking of evicted days", async () => {
  const dates = [];
  const atByDay = new Map();
  for (let index = 0; index < 130; index += 1) {
    const date = new Date(2026, 0, 1 + index);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    dates.push(key);
    atByDay.set(key, new Date(2026, 0, 1 + index, 9).getTime());
  }
  const days = Object.fromEntries(dates.map(day => [day, 1]));
  const entries = dates.map((day, index) => feedTimeline(`extra ${day}`, atByDay.get(day) + 3_600_000, index + 1));
  const dayCalls = new Map();
  let timelineReads = 0;
  let nextGate = null;
  const agents = {
    async list() {
      return {
        entries: [{ agent: feedAgent("s", "Slow chat", atByDay.get(dates[129]) + 3_600_000) }],
        pageInfo: { hasMore: false, nextCursor: null },
      };
    },
    ref() {
      return { timeline: { async refetch() {
        timelineReads += 1;
        if (nextGate) {
          const gate = nextGate;
          nextGate = null;
          await gate.promise;
        }
        return calendarPage(entries);
      } } };
    },
  };
  const history = {
    available: true, timeZone: "UTC",
    days: async () => ({ status: "ready", snapshot: feedDaysWith(days, { slowConversationIds: ["s"] }) }),
    day: async input => {
      const key = typeof input === "string" ? input : input.day;
      dayCalls.set(key, (dayCalls.get(key) ?? 0) + 1);
      return { status: "ready", snapshot: feedDayResult([{ agentId: "r", at: atByDay.get(key), text: `rpc ${key}` }]) };
    },
  };
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 4, 15, 12).getTime());
  const snapshots = [];
  const session = feed.mount({
    hostId: "host", agents, history, initialDay: dates[0],
    publish: state => snapshots.push(state),
  });
  await session.ready;
  for (const day of dates.slice(1)) {
    session.select(day);
    await settle();
  }
  let snap = snapshots.at(-1);
  const earliest = dates[0];
  const latest = dates[129];
  assert.equal(snap.extraDays[earliest], 1);
  assert.equal(feedModule.displayedDayCount(snap.days, snap.extraDays, earliest), 2);
  assert.deepEqual(feedRanking(snap, earliest, "2026-01").map(entry => [entry.agentId, entry.count]), [["s", 1]]);
  const counts = {};
  for (const day of dates) counts[day] = feedModule.displayedDayCount(snap.days, snap.extraDays, day);
  const summary = calendar.monthSummary(counts, "2026-01", latest);
  assert.equal(summary.total, 62);
  assert.equal(summary.daysWithMessages, 31);
  assert.equal(summary.busiestDay, "2026-01-01");
  assert.equal(summary.busiestCount, 2);

  assert.equal(dayCalls.get(earliest), 1);
  const gate = calendarGate();
  nextGate = gate;
  session.select(earliest);
  await settle();
  for (let step = 0; step < 10 && timelineReads < 131; step += 1) await settle();
  assert.equal(timelineReads, 131);
  session.select(latest);
  await feedFlush();
  gate.release();
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(snap.extraDays[earliest], 1, "the evicted day keeps its extras when the reread is interrupted");
  assert.equal(snap.uncertainDays[earliest], true);
  assert.equal(snap.selectedDay, latest);
  assert.equal(snap.detail.day, latest);

  session.select(earliest);
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(dayCalls.get(earliest), 3, "the evicted day is read again after the interrupted reread");
  assert.equal(snap.extraDays[earliest], 1);
  assert.equal(snap.uncertainDays[earliest], undefined);
  assert.equal(snap.detail.day, earliest);

  const latestCalls = dayCalls.get(latest);
  session.select(latest);
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(dayCalls.get(latest), latestCalls, "the day that was open when the cache filled keeps its detail");
  assert.equal(snap.detail.day, latest);

  session.refresh();
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(snap.extraDays[earliest], undefined, "a new generation drops the old records");
  assert.equal(feedModule.displayedDayCount(snap.days, snap.extraDays, earliest), 1);
  feed.stop();
});

test("a page shown again reads the calendar quietly after ten seconds and focus after ten", async () => {
  let now = new Date(2026, 2, 15, 12).getTime();
  let daysCalls = 0;
  let dayCalls = 0;
  let dayGate = null;
  let version = "old";
  const snapshots = [];
  const feed = feedModule.createMyMessagesCalendarFeed(() => now);
  const session = feed.mount({
    hostId: "host", agents: feedAgents(() => [], new Map()),
    history: {
      available: true, timeZone: "UTC",
      days: async () => { daysCalls += 1; return { status: "ready", snapshot: feedDays({ "2026-03-15": 1 }) }; },
      day: async () => {
        dayCalls += 1;
        if (dayGate) await dayGate;
        return { status: "ready", snapshot: feedDayResult([{ agentId: "a", at: now - 1000, text: version }]) };
      },
    },
    initialDay: "2026-03-15",
    publish: state => snapshots.push(state),
  });
  await session.ready;
  await feedFlush();
  assert.equal(daysCalls, 1);
  assert.equal(dayCalls, 1);
  assert.equal(snapshots.at(-1).detail.rows[0].text, "old");

  now += 5_000;
  assert.equal(session.refreshIfStale("visible"), false, "under ten seconds nothing is read");
  await feedFlush();
  assert.equal(daysCalls, 1, "under ten seconds nothing is read");
  now += 5_000;
  assert.equal(session.refreshIfStale("focus"), true, "focus at ten seconds starts a read");
  await feedFlush();
  assert.equal(daysCalls, 2, "focus waits ten seconds");
  version = "old";
  assert.equal(session.refreshIfStale("focus"), false, "focus right after a read reads nothing");

  version = "new";
  now += 10_000;
  let release;
  dayGate = new Promise(resolve => { release = resolve; });
  const before = snapshots.length;
  assert.equal(session.refreshIfStale("visible"), true);
  assert.equal(session.refreshIfStale("visible"), false, "a read in flight is not stacked");
  assert.equal(session.refreshIfStale("focus"), false, "focus while reading reads nothing");
  await settle();
  assert.equal(daysCalls, 3, "a read in flight is not stacked");
  assert.equal(snapshots.at(-1).detail.rows[0].text, "old", "the old day stays while the new one is read");
  assert.equal(snapshots.slice(before).some(s => s.daysStatus === "reading" || s.detail.status === "reading"), false,
    "a quiet read never blanks the page");
  release();
  dayGate = null;
  await feedFlush();
  assert.equal(snapshots.at(-1).detail.rows[0].text, "new");
  assert.equal(dayCalls, 3);

  now += 9_999;
  assert.equal(session.refreshIfStale("focus"), false, "focus under ten seconds reads nothing");
  await feedFlush();
  assert.equal(daysCalls, 3, "focus waits ten seconds after the last read");
  now += 1;
  assert.equal(session.refreshIfStale("focus"), true);
  await feedFlush();
  assert.equal(daysCalls, 4);
  feed.stop();
});

test("a quiet read that fails keeps the shown day and never falls back", async () => {
  let now = new Date(2026, 2, 15, 12).getTime();
  let mode = "ready";
  let daysCalls = 0;
  const snapshots = [];
  const feed = feedModule.createMyMessagesCalendarFeed(() => now);
  const session = feed.mount({
    hostId: "host", agents: feedAgents(() => [], new Map()),
    history: {
      available: true, timeZone: "UTC",
      days: async () => {
        daysCalls += 1;
        if (mode === "error") return { status: "error" };
        return { status: "ready", snapshot: feedDays({ "2026-03-15": 1 }) };
      },
      day: async () => (mode === "day-error" || mode === "error"
        ? { status: "error" }
        : { status: "ready", snapshot: feedDayResult([{ agentId: "a", at: now - 1000, text: "shown row" }]) }),
    },
    initialDay: "2026-03-15",
    publish: state => snapshots.push(state),
  });
  await session.ready;
  await feedFlush();
  assert.equal(snapshots.at(-1).detail.rows[0].text, "shown row");

  mode = "error";
  now += 20_000;
  session.refreshIfStale("visible");
  await feedFlush();
  assert.equal(daysCalls, 2);
  let snap = snapshots.at(-1);
  assert.equal(snap.mode, "calendar", "a failed quiet read stays on the calendar");
  assert.equal(snap.daysStatus, "ready", "no error page is shown");
  assert.equal(snap.detail.status, "ready");
  assert.equal(snap.detail.rows[0].text, "shown row", "the shown list stays");

  mode = "day-error";
  now += 20_000;
  session.refreshIfStale("visible");
  await feedFlush();
  snap = snapshots.at(-1);
  assert.equal(snap.mode, "calendar");
  assert.equal(snap.detail.rows[0].text, "shown row", "a failed day read keeps the shown list");
  assert.equal(snap.detail.status, "ready");
  feed.stop();
});

test("changing the day or pressing Refresh during a quiet read wins over its late answer", async () => {
  let now = new Date(2026, 2, 15, 12).getTime();
  let daysCalls = 0;
  let daysGate = null;
  let label = "day-15";
  const snapshots = [];
  const feed = feedModule.createMyMessagesCalendarFeed(() => now);
  const session = feed.mount({
    hostId: "host", agents: feedAgents(() => [], new Map()),
    history: {
      available: true, timeZone: "UTC",
      days: async () => {
        daysCalls += 1;
        if (daysGate) { const gate = daysGate; daysGate = null; await gate; }
        return { status: "ready", snapshot: feedDays({ "2026-03-14": 1, "2026-03-15": 1 }) };
      },
      day: async input => ({ status: "ready", snapshot: feedDayResult([
        { agentId: "a", at: now - 1000, text: `${label} ${typeof input === "string" ? input : input.day}` },
      ]) }),
    },
    initialDay: "2026-03-15",
    publish: state => snapshots.push(state),
  });
  await session.ready;
  await feedFlush();
  assert.equal(snapshots.at(-1).detail.rows[0].text, "day-15 2026-03-15");

  // The reader switches days while the quiet read is still waiting for its days answer.
  let release;
  daysGate = new Promise(resolve => { release = resolve; });
  now += 20_000;
  session.refreshIfStale("visible");
  await settle();
  assert.equal(daysCalls, 2);
  session.select("2026-03-14");
  await feedFlush();
  label = "quiet-late";
  release();
  daysGate = null;
  await feedFlush();
  assert.equal(snapshots.at(-1).selectedDay, "2026-03-14", "the reader's day wins");
  assert.equal(snapshots.at(-1).detail.rows[0].text, "day-15 2026-03-14",
    "the quiet read's late answer never replaces the day the reader chose");

  // A Refresh pressed while a quiet read is in flight is the one that lands, without the
  // quiet read adding a second day read of its own.
  const before = daysCalls;
  const beforeDayCalls = snapshots.length;
  daysGate = new Promise(resolve => { release = resolve; });
  now += 20_000;
  session.refreshIfStale("visible");
  await settle();
  assert.equal(daysCalls, before + 1);
  label = "after-refresh";
  session.refresh();
  await feedFlush();
  label = "quiet-late-2";
  release();
  daysGate = null;
  await feedFlush();
  const afterSnap = snapshots.at(-1);
  assert.equal(afterSnap.mode, "calendar");
  assert.equal(afterSnap.detail.rows[0].text, "after-refresh 2026-03-14");
  assert.equal(daysCalls, before + 2, "only the Refresh asked again");
  assert.ok(snapshots.length > beforeDayCalls);
  feed.stop();
});

test("a refused host keeps the permission page through errors and missing methods until days succeeds", async () => {
  const fresh = createTsModules().load(join(resolve(__dirname, ".."), "client/my-messages-calendar-feed.ts"));
  let state = "denied";
  let daysCalls = 0;
  let dayCalls = 0;
  const snapshots = [];
  const feed = fresh.createMyMessagesCalendarFeed(() => new Date(2026, 2, 15, 12).getTime());
  const mount = () => feed.mount({
    hostId: "shared-host", agents: feedAgents(() => [], new Map()),
    history: {
      available: true, timeZone: "UTC",
      days: async () => {
        daysCalls += 1;
        if (state === "denied") return { status: "denied" };
        if (state === "error") return { status: "error" };
        if (state === "missing") return { status: "unsupported" };
        return { status: "ready", snapshot: feedDays({ "2026-03-15": 1 }) };
      },
      day: async () => {
        dayCalls += 1;
        if (state === "denied") return { status: "denied" };
        if (state === "error") return { status: "error" };
        return { status: "ready", snapshot: feedDayResult([]) };
      },
    },
    initialDay: "2026-03-15",
    publish: snapshot => snapshots.push(snapshot),
  });
  const session = mount();
  await session.ready;
  await feedFlush();
  assert.equal(snapshots.at(-1).mode, "denied");
  assert.equal(daysCalls, 1);

  state = "error";
  for (let i = 0; i < 3; i += 1) {
    session.refresh();
    await feedFlush();
    assert.equal(snapshots.at(-1).mode, "denied", "a disconnect keeps the permission page");
    assert.equal(snapshots.at(-1).daysStatus, "denied");
    assert.equal(snapshots.at(-1).detail.status, "denied");
  }
  assert.equal(daysCalls, 4, "only the refreshes asked, with no automatic second try");
  assert.equal(dayCalls, 0, "no detail read after a refusal");

  state = "missing";
  session.refresh();
  await feedFlush();
  assert.equal(snapshots.at(-1).mode, "denied", "a missing method keeps the permission page");

  session.stop();
  snapshots.length = 0;
  state = "error";
  const again = mount();
  await again.ready;
  await feedFlush();
  assert.equal(snapshots.length > 0, true);
  assert.equal(snapshots.every(snapshot => snapshot.mode === "denied"), true,
    "a remount starts on the permission page and stays there");

  state = "ready";
  again.refresh();
  await feedFlush();
  assert.equal(snapshots.at(-1).mode, "calendar", "only a successful days answer leaves it");
  assert.equal(snapshots.at(-1).daysStatus, "ready");
  feed.stop();
});

test("a quiet read swaps days and the day list in one publication and keeps other days' extras", async () => {
  const D14 = "2026-03-14", D15 = "2026-03-15";
  const at14 = new Date(2026, 2, 14, 10).getTime();
  const at15 = new Date(2026, 2, 15, 10).getTime();
  let now = new Date(2026, 2, 15, 12).getTime();
  let counts = { [D14]: 1, [D15]: 1 };
  let dayGate = null;
  let dayCalls = 0;
  const directory = [{ id: "s", title: "Slow", updatedAt: new Date(at15).toISOString(),
    lastUserMessageAt: new Date(at15).toISOString(), labels: {} }];
  const histories = new Map([["s", [
    feedTimeline("today slow extra", at15 + 1000, 10),
    feedTimeline("yesterday slow extra", at14 + 1000, 5),
  ]]]);
  const snapshots = [];
  const feed = feedModule.createMyMessagesCalendarFeed(() => now);
  const session = feed.mount({
    hostId: "host-extras", agents: feedAgents(() => directory, histories),
    history: {
      available: true, timeZone: "UTC",
      days: async () => ({ status: "ready", snapshot: feedDaysWith(counts, { slowConversationIds: ["s"] }) }),
      day: async input => {
        dayCalls += 1;
        if (dayGate) await dayGate;
        const day = typeof input === "string" ? input : input.day;
        return { status: "ready", snapshot: feedDayResult([{ agentId: "r", at: day === D15 ? at15 : at14, text: `rpc ${day}` }]) };
      },
    },
    initialDay: D15, publish: state => snapshots.push(state),
  });
  await session.ready;
  await feedFlush();
  session.select(D14);
  await feedFlush();
  session.select(D15);
  await feedFlush();
  const before = snapshots.at(-1);
  assert.equal(before.extraDays[D14], 1);
  assert.equal(before.extraDays[D15], 1);
  assert.equal(feedModule.displayedDayCount(before.days, before.extraDays, D14), 2);
  assert.equal(feedModule.displayedDayCount(before.days, before.extraDays, D15), 2);

  // Hold the day read open: nothing publishes while the days answer is held back.
  let release;
  dayGate = new Promise(resolve => { release = resolve; });
  const publishedBefore = snapshots.length;
  const dayCallsBefore = dayCalls;
  now += 20_000;
  session.refreshIfStale("visible");
  await feedFlush();
  assert.equal(snapshots.length, publishedBefore, "nothing changes while the quiet read runs");
  assert.equal(dayCalls, dayCallsBefore + 1, "the selected day is read again, not cached");
  release();
  dayGate = null;
  await feedFlush();
  assert.equal(snapshots.length, publishedBefore + 1, "days and the day list swap in one publication");
  const after = snapshots.at(-1);
  assert.equal(after.daysStatus, "ready");
  assert.equal(after.extraDays[D14], 1, "yesterday's extra rows stay");
  assert.equal(after.extraDays[D15], 1);
  assert.equal(feedModule.displayedDayCount(after.days, after.extraDays, D14), 2);
  assert.equal(feedModule.displayedDayCount(after.days, after.extraDays, D15), 2);
  assert.equal(after.detail.rows.some(row => row.text === `rpc ${D15}`), true);
  assert.equal(after.detail.rows.length, 2, "the RPC row and the extra row are both listed");

  // Yesterday's server count changed: its old record no longer matches and is dropped.
  counts = { [D14]: 2, [D15]: 1 };
  now += 20_000;
  session.refreshIfStale("visible");
  await feedFlush();
  const changed = snapshots.at(-1);
  assert.equal(changed.extraDays[D14], undefined, "a day whose count changed drops its old extra rows");
  assert.equal(changed.extraDays[D15], 1);
  feed.stop();
});

test("a quiet read swaps a partial answer, and leaves the whole page untouched when a conversation fails", async () => {
  const D15 = "2026-03-15";
  const at15 = new Date(2026, 2, 15, 10).getTime();
  let now = new Date(2026, 2, 15, 12).getTime();
  let mode = "partial";
  const directory = [{ id: "a", title: "A", updatedAt: new Date(at15).toISOString(),
    lastUserMessageAt: new Date(at15).toISOString(), labels: {} }];
  const snapshots = [];
  const feed = feedModule.createMyMessagesCalendarFeed(() => now);
  const session = feed.mount({
    hostId: "host-partial", agents: {
      async list() { return { entries: directory.map(agent => ({ agent })), pageInfo: { hasMore: false, nextCursor: null } }; },
      ref() {
        let seq = 100;
        return { timeline: { async refetch() {
          if (mode === "failed") throw new Error("Paseo host is disconnected");
          seq -= 1;
          return { entries: [], hasOlder: true, error: null, gap: false, staleCursor: false,
            startCursor: { epoch: "e", seq } };
        } } };
      },
    },
    history: {
      available: true, timeZone: "UTC",
      days: async () => ({ status: "ready", snapshot: feedDaysWith({ [D15]: 1 }, { slowConversationIds: ["a"] }) }),
      day: async () => ({ status: "ready", snapshot: feedDayResult([{ agentId: "r", at: at15, text: `rpc ${mode}` }]) }),
    },
    initialDay: D15, publish: state => snapshots.push(state),
  });
  await session.ready;
  await feedFlush();
  const before = snapshots.length;
  now += 20_000;
  session.refreshIfStale("visible");
  await feedFlush();
  assert.equal(snapshots.length, before + 1, "a partial day read still swaps in");
  let snap = snapshots.at(-1);
  assert.equal(snap.detail.partial.length, 1);
  assert.equal(snap.mode, "calendar");

  mode = "failed";
  const shown = snapshots.length;
  const rowsShown = snapshots.at(-1).detail.rows[0].text;
  now += 20_000;
  session.refreshIfStale("visible");
  await feedFlush();
  assert.equal(snapshots.length, shown, "a failed conversation leaves the whole page as it was");
  snap = snapshots.at(-1);
  assert.equal(snap.mode, "calendar");
  assert.equal(snap.detail.rows[0].text, rowsShown);
  feed.stop();
});

test("a quiet read whose day detail is refused keeps the refusal through a remount", async () => {
  const fresh = createTsModules().load(join(resolve(__dirname, ".."), "client/my-messages-calendar-feed.ts"));
  let now = new Date(2026, 2, 15, 12).getTime();
  let daysMode = "ready";
  let dayMode = "ready";
  const snapshots = [];
  const feed = fresh.createMyMessagesCalendarFeed(() => now);
  const history = {
    available: true, timeZone: "UTC",
    days: async () => {
      if (daysMode === "error") return { status: "error" };
      if (daysMode === "denied") return { status: "denied" };
      return { status: "ready", snapshot: feedDays({ "2026-03-15": 1 }) };
    },
    day: async () => {
      if (dayMode === "error") return { status: "error" };
      if (dayMode === "denied") return { status: "denied" };
      return { status: "ready", snapshot: feedDayResult([{ agentId: "a", at: now - 1000, text: "shown" }]) };
    },
  };
  const mount = () => feed.mount({
    hostId: "quiet-denied-host", agents: feedAgents(() => [], new Map()), history,
    initialDay: "2026-03-15", publish: snapshot => snapshots.push(snapshot),
  });
  const session = mount();
  await session.ready;
  await feedFlush();
  assert.equal(snapshots.at(-1).mode, "calendar");

  // The quiet read gets its days, but the day detail is refused.
  dayMode = "denied";
  now += 20_000;
  session.refreshIfStale("visible");
  await feedFlush();
  assert.equal(snapshots.at(-1).mode, "denied");
  assert.equal(fresh.historyRefusedForHost("quiet-denied-host"), true, "the refusal stays remembered");

  // Disconnect and remount: still the permission page, never the older today-only page.
  daysMode = "error";
  dayMode = "error";
  session.stop();
  snapshots.length = 0;
  const again = mount();
  await again.ready;
  await feedFlush();
  assert.equal(snapshots.length > 0, true);
  assert.equal(snapshots.every(snapshot => snapshot.mode === "denied"), true,
    "a remount after a quiet day refusal stays on the permission page");
  feed.stop();
});

test("a refused quiet day detail leaves the permission page once days succeeds again", async () => {
  const fresh = createTsModules().load(join(resolve(__dirname, ".."), "client/my-messages-calendar-feed.ts"));
  let now = new Date(2026, 2, 15, 12).getTime();
  let dayMode = "ready";
  const snapshots = [];
  const feed = fresh.createMyMessagesCalendarFeed(() => now);
  const session = feed.mount({
    hostId: "quiet-denied-recover", agents: feedAgents(() => [], new Map()),
    history: {
      available: true, timeZone: "UTC",
      days: async () => ({ status: "ready", snapshot: feedDays({ "2026-03-15": 1 }) }),
      day: async () => (dayMode === "denied"
        ? { status: "denied" }
        : { status: "ready", snapshot: feedDayResult([{ agentId: "a", at: now - 1000, text: "recovered" }]) }),
    },
    initialDay: "2026-03-15", publish: snapshot => snapshots.push(snapshot),
  });
  await session.ready;
  await feedFlush();
  dayMode = "denied";
  now += 20_000;
  session.refreshIfStale("visible");
  await feedFlush();
  assert.equal(snapshots.at(-1).mode, "denied");

  dayMode = "ready";
  session.refresh();
  await feedFlush();
  assert.equal(snapshots.at(-1).mode, "calendar", "a successful days answer leaves the permission page");
  assert.equal(fresh.historyRefusedForHost("quiet-denied-recover"), false);
  assert.equal(snapshots.at(-1).detail.rows[0].text, "recovered");
  feed.stop();
});

test("a late day refusal that a Refresh already replaced does not mark the host refused", async () => {
  const fresh = createTsModules().load(join(resolve(__dirname, ".."), "client/my-messages-calendar-feed.ts"));
  let now = new Date(2026, 2, 15, 12).getTime();
  let gate = null;
  let denyD14 = false;
  const snapshots = [];
  const feed = fresh.createMyMessagesCalendarFeed(() => now);
  const session = feed.mount({
    hostId: "late-denied-host", agents: feedAgents(() => [], new Map()),
    history: {
      available: true, timeZone: "UTC",
      days: async () => ({ status: "ready", snapshot: feedDays({ "2026-03-14": 1, "2026-03-15": 1 }) }),
      day: async input => {
        const day = typeof input === "string" ? input : input.day;
        if (day === "2026-03-14" && denyD14) {
          await gate;
          return { status: "denied" };
        }
        return { status: "ready", snapshot: feedDayResult([{ agentId: "a", at: now - 1000, text: `row-${day}` }]) };
      },
    },
    initialDay: "2026-03-15", publish: snapshot => snapshots.push(snapshot),
  });
  await session.ready;
  await feedFlush();

  // The reader opens day 14; that read will come back refused after the next Refresh.
  denyD14 = true;
  let release;
  gate = new Promise(resolve => { release = resolve; });
  session.select("2026-03-14");
  await feedFlush();
  denyD14 = false;
  session.refresh();
  await feedFlush();
  assert.equal(snapshots.at(-1).mode, "calendar");
  assert.equal(snapshots.at(-1).detail.rows[0].text, "row-2026-03-14");

  // The superseded read now answers with a refusal: the recovered calendar stays.
  release();
  gate = null;
  await feedFlush();
  assert.equal(snapshots.at(-1).mode, "calendar", "a stale refusal never replaces the calendar");
  assert.equal(snapshots.at(-1).detail.rows[0].text, "row-2026-03-14");
  assert.equal(fresh.historyRefusedForHost("late-denied-host"), false, "a stale refusal is not remembered");
  feed.stop();
});

test("a current day refusal enters the permission page and is remembered", async () => {
  const fresh = createTsModules().load(join(resolve(__dirname, ".."), "client/my-messages-calendar-feed.ts"));
  let now = new Date(2026, 2, 15, 12).getTime();
  const snapshots = [];
  const feed = fresh.createMyMessagesCalendarFeed(() => now);
  const session = feed.mount({
    hostId: "current-denied-host", agents: feedAgents(() => [], new Map()),
    history: {
      available: true, timeZone: "UTC",
      days: async () => ({ status: "ready", snapshot: feedDays({ "2026-03-14": 1, "2026-03-15": 1 }) }),
      day: async input => {
        const day = typeof input === "string" ? input : input.day;
        if (day === "2026-03-14") return { status: "denied" };
        return { status: "ready", snapshot: feedDayResult([{ agentId: "a", at: now - 1000, text: `row-${day}` }]) };
      },
    },
    initialDay: "2026-03-15", publish: snapshot => snapshots.push(snapshot),
  });
  await session.ready;
  await feedFlush();
  session.select("2026-03-14");
  await feedFlush();
  assert.equal(snapshots.at(-1).mode, "denied");
  assert.equal(fresh.historyRefusedForHost("current-denied-host"), true);
  feed.stop();
});

test("the open day and the just-settled day keep their detail when the cache is full", async () => {
  const dates = [];
  for (let index = 0; index < 121; index += 1) {
    const date = new Date(2026, 0, 1 + index);
    dates.push(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`);
  }
  const days = Object.fromEntries(dates.map(day => [day, 1]));
  const dayCalls = new Map();
  const gateLast = calendarGate();
  const history = {
    available: true, timeZone: "UTC",
    days: async () => ({ status: "ready", snapshot: feedDays(days) }),
    day: async input => {
      const key = typeof input === "string" ? input : input.day;
      dayCalls.set(key, (dayCalls.get(key) ?? 0) + 1);
      if (key === dates[120]) await gateLast.promise;
      return { status: "ready", snapshot: feedDayResult([]) };
    },
  };
  const agents = {
    async list() {
      return { entries: [], pageInfo: { hasMore: false, nextCursor: null } };
    },
    ref() {
      return { timeline: { async refetch() { return calendarPage([]); } } };
    },
  };
  const feed = feedModule.createMyMessagesCalendarFeed(() => new Date(2026, 4, 15, 12).getTime());
  const session = feed.mount({
    hostId: "host", agents, history, initialDay: dates[0], publish: () => {},
  });
  await session.ready;
  for (const day of dates.slice(1, 120)) {
    session.select(day);
    await settle();
  }
  session.select(dates[120]);
  await settle();
  assert.equal(dayCalls.get(dates[120]), 1);
  session.select(dates[0]);
  await feedFlush();
  gateLast.release();
  await feedFlush();

  assert.equal(dayCalls.get(dates[0]), 1);
  session.select(dates[120]);
  await feedFlush();
  assert.equal(dayCalls.get(dates[120]), 1, "the day that just settled keeps its detail");
  session.select(dates[0]);
  await feedFlush();
  assert.equal(dayCalls.get(dates[0]), 1, "the open day keeps its detail");
  session.select(dates[1]);
  await feedFlush();
  assert.equal(dayCalls.get(dates[1]), 2, "the oldest other day lost its detail and is read again");
  feed.stop();
});


test("the activity quiet read reuses the quiet path and reports its duration", async () => {
  let now = new Date(2026, 2, 15, 12).getTime();
  let daysCalls = 0;
  let dayCalls = 0;
  let dayGate = null;
  const snapshots = [];
  const feed = feedModule.createMyMessagesCalendarFeed(() => now);
  const session = feed.mount({
    hostId: "activity-host", agents: feedAgents(() => [], new Map()),
    history: {
      available: true, timeZone: "UTC",
      days: async () => { daysCalls += 1; return { status: "ready", snapshot: feedDays({ "2026-03-15": 1 }) }; },
      day: async () => {
        dayCalls += 1;
        if (dayGate) await dayGate;
        return { status: "ready", snapshot: feedDayResult([{ agentId: "a", at: now - 1000, text: "v1" }]) };
      },
    },
    initialDay: "2026-03-15",
    publish: state => snapshots.push(state),
  });
  await session.ready;
  await feedFlush();
  assert.equal(session.isReading(), false);
  assert.equal(session.lastRead().finishedAt, now);

  let openDay;
  dayGate = new Promise(resolve => { openDay = resolve; });
  const pending = session.quietRefreshNow();
  await settle();
  assert.equal(session.isReading(), true, "a quiet read in flight is reported");
  const blocked = session.quietRefreshNow();
  await settle();
  assert.equal(daysCalls, 2, "a second quiet request does not stack");
  openDay();
  await pending;
  await blocked;
  await feedFlush();
  assert.equal(daysCalls, 2);
  assert.equal(dayCalls, 2);
  assert.equal(session.isReading(), false);
  assert.equal(session.lastRead().durationMs, 0);
  assert.equal(snapshots.slice(-1)[0].daysStatus, "ready", "nothing was blanked on the way");
  feed.stop();
});

test("a day change during the activity quiet read wins over its late answer", async () => {
  let now = new Date(2026, 2, 15, 12).getTime();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const feed = feedModule.createMyMessagesCalendarFeed(() => now);
  const snapshots = [];
  const session = feed.mount({
    hostId: "activity-day-host", agents: feedAgents(() => [], new Map()),
    history: {
      available: true, timeZone: "UTC",
      days: async () => ({ status: "ready", snapshot: feedDays({ "2026-03-15": 1, "2026-03-14": 1 }) }),
      day: async input => {
        const day = typeof input === "string" ? input : input.day;
        if (day === "2026-03-15") await gate;
        return { status: "ready", snapshot: feedDayResult([{ agentId: "a", at: now - 2000, text: day }]) };
      },
    },
    initialDay: "2026-03-14",
    publish: state => snapshots.push(state),
  });
  await session.ready;
  await feedFlush();
  const quiet = session.quietRefreshNow();
  await settle();
  session.select("2026-03-14");
  release();
  await quiet;
  await feedFlush();
  assert.equal(snapshots.at(-1).selectedDay, "2026-03-14");
  assert.equal(snapshots.at(-1).detail.rows[0].text, "2026-03-14", "the reader's day is not replaced");
  feed.stop();
});
