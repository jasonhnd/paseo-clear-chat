const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const root = resolve(__dirname, "..");
const FROZEN = new Date(2026, 2, 15, 12).getTime();
const at = (day, hour = 0, minute = 0) => new Date(2026, 2, 15 + day, hour, minute).getTime();
const iso = time => new Date(time).toISOString();
const settle = async () => {
  for (let index = 0; index < 8; index += 1) await new Promise(resolve => setImmediate(resolve));
};

function loadFeeds(t) {
  const modules = createTsModules();
  const clock = modules.load(join(root, "client/my-messages-clock.ts"));
  clock.setMyMessagesClock(() => FROZEN);
  // Retries run immediately in tests, the way the screen fixture wires its timers.
  clock.setMyMessagesTimers({ set(callback) { callback(); return 0; }, clear() {} });
  t.after(() => { clock.setMyMessagesClock(null); clock.setMyMessagesTimers(null); });
  return {
    localDay: modules.load(join(root, "shared/local-day.ts")),
    screenFeed: modules.load(join(root, "client/my-messages-screen-feed.ts")),
    calendarFeed: modules.load(join(root, "client/my-messages-calendar-feed.ts")),
  };
}

function agent(id, time) {
  return { id, title: id, updatedAt: iso(time), lastUserMessageAt: iso(time), labels: {} };
}

function entry(text, time, seq) {
  return { timestamp: iso(time), seqStart: seq, item: { type: "user_message", text } };
}

function page(entries, options = {}) {
  return {
    entries, hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null,
    ...options,
  };
}

function fakeAgents(directory, timelines) {
  const reads = [];
  return {
    reads,
    async list() {
      return {
        entries: directory.map(agent => ({ agent })),
        pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      };
    },
    ref(id) {
      return { timeline: {
        async refetch(options) {
          reads.push({ id, ...options });
          const timeline = timelines.get(id);
          return typeof timeline === "function" ? timeline(options) : timeline;
        },
      } };
    },
  };
}

function daysSnapshot(counts, slowConversationIds = []) {
  const days = Object.entries(counts)
    .map(([day, count]) => ({ day, count }))
    .sort((left, right) => (left.day < right.day ? -1 : 1));
  return {
    days, firstDay: days[0]?.day ?? null, lastDay: days.at(-1)?.day ?? null,
    fastConversations: 1, slowConversationIds, skippedDatabases: [], directoryPartial: false,
    fromCache: 0, readMs: 1,
  };
}

function daySnapshot(rows, extras = {}) {
  return { rows, counted: [], directoryPartial: false, fromCache: 0, ...extras };
}

function failingLaterPage(firstPage, error = "timeout") {
  return options => options.direction === "tail"
    ? firstPage()
    : page([], { error });
}

test("a failed later page keeps the rows earlier pages proved, marks the day and does not cache it", async t => {
  const { localDay, calendarFeed } = loadFeeds(t);
  const day = localDay.localDateKey(FROZEN);
  const otherDay = localDay.previousDayKey(day);
  const directory = [agent("fast", at(0, 9)), agent("slow", at(0, 11))];
  const timelines = new Map([["slow", failingLaterPage(() => page([
    entry("slow later", at(0, 11), 2),
    entry("slow earlier", at(0, 10), 1),
  ], { hasOlder: true, startCursor: { epoch: "e", seq: 2 } }))]]);
  const agents = fakeAgents(directory, timelines);
  let dayCalls = 0;
  const history = {
    available: true,
    timeZone: "UTC",
    days: async () => ({ status: "ready", snapshot: daysSnapshot({ [day]: 1 }, ["slow"]) }),
    day: async input => {
      dayCalls += 1;
      const key = typeof input === "string" ? input : input.day;
      return {
        status: "ready",
        snapshot: daySnapshot(key === day
          ? [{ agentId: "fast", at: at(0, 9), text: "fast row" }]
          : []),
      };
    },
  };
  const snapshots = [];
  const feed = calendarFeed.createMyMessagesCalendarFeed(() => FROZEN);
  t.after(() => feed.stop());
  const session = feed.mount({
    hostId: "host", agents, history, initialDay: day, publish: state => snapshots.push(state),
  });
  await session.ready;
  await settle();
  const latest = snapshots.at(-1);
  assert.deepEqual(latest.detail.rows.map(row => row.text).sort(),
    ["fast row", "slow earlier", "slow later"], "the rows proved by the first page stay listed");
  assert.equal(latest.extraDays[day], 2, "both proved rows add to the day");
  assert.equal(calendarFeed.displayedDayCount(latest.days, latest.extraDays, day), 3);
  assert.deepEqual(latest.detail.failed, ["slow"]);
  assert.equal(latest.detail.unavailable.includes("slow"), false,
    "a failed page is not treated as zero or unavailable");
  assert.equal(latest.uncertainDays[day], true, "the day is marked possibly incomplete");
  assert.equal(agents.reads.filter(read => read.id === "slow" && read.direction === "before").length, 3,
    "the second page was retried twice and still failed");

  const callsBeforeReopen = dayCalls;
  session.select(otherDay);
  await settle();
  session.select(day);
  await settle();
  assert.equal(dayCalls, callsBeforeReopen + 2,
    "opening another day and coming back reads the failed day again instead of using a cache");
});

test("a proved row at a count-only instant stays excluded when its later page fails", async t => {
  const { localDay, calendarFeed } = loadFeeds(t);
  const day = localDay.localDateKey(FROZEN);
  const directory = [agent("slow", at(0, 10))];
  const timelines = new Map([["slow", failingLaterPage(() => page([
    entry("ambiguous row", at(0, 10), 1),
  ], { hasOlder: true, startCursor: { epoch: "e", seq: 1 } }))]]);
  const agents = fakeAgents(directory, timelines);
  const history = {
    available: true,
    timeZone: "UTC",
    days: async () => ({ status: "ready", snapshot: daysSnapshot({ [day]: 1 }, ["slow"]) }),
    day: async () => ({
      status: "ready",
      snapshot: daySnapshot([], { counted: [{ agentId: "slow", at: at(0, 10) }] }),
    }),
  };
  const snapshots = [];
  const feed = calendarFeed.createMyMessagesCalendarFeed(() => FROZEN);
  t.after(() => feed.stop());
  const session = feed.mount({
    hostId: "host", agents, history, initialDay: day, publish: state => snapshots.push(state),
  });
  await session.ready;
  await settle();
  const latest = snapshots.at(-1);
  assert.equal(latest.extraDays[day], undefined, "the ambiguous row is not added to the day");
  assert.equal(calendarFeed.displayedDayCount(latest.days, latest.extraDays, day), 1);
  assert.equal(latest.detail.unreconciled, true);
  assert.deepEqual(latest.detail.unreconciledIds, ["slow"]);
  assert.equal(latest.uncertainDays[day], true);
  assert.ok(latest.detail.rows.some(row => row.text === "ambiguous row"));
});

test("the today screen keeps rows from before a failed page and rereads on Refresh", async t => {
  const { screenFeed } = loadFeeds(t);
  const directory = [agent("slow", at(0, 11))];
  const timelines = new Map([["slow", failingLaterPage(() => page([
    entry("slow later", at(0, 11), 2),
    entry("slow earlier", at(0, 10), 1),
  ], { hasOlder: true, startCursor: { epoch: "e", seq: 2 } }))]]);
  const agents = fakeAgents(directory, timelines);
  const snapshots = [];
  const feed = screenFeed.createMyMessagesScreenFeed(() => FROZEN);
  t.after(() => feed.stop());
  const session = feed.mount({ hostId: "host", agents, publish: state => snapshots.push(state) });
  await session.ready;
  await settle();
  const first = snapshots.at(-1);
  assert.deepEqual(first.rows.map(row => row.text), ["slow later", "slow earlier"]);
  assert.deepEqual(first.failed, ["slow"]);
  assert.deepEqual(first.unavailable, []);
  assert.equal(first.conversations, 1);
  assert.equal(first.status, "ready");

  const readsBefore = agents.reads.length;
  await session.refresh();
  await settle();
  assert.ok(agents.reads.length > readsBefore, "the failed read was not cached");
  assert.ok(snapshots.at(-1).rows.some(row => row.text === "slow later"));
});
