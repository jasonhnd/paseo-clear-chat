const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const pageRows = tsModules.load(join(repositoryRoot, "shared/timeline-page-rows.ts"));
const localDay = tsModules.load(join(repositoryRoot, "shared/local-day.ts"));
const screenFeed = tsModules.load(join(repositoryRoot, "client/my-messages-screen-feed.ts"));
const calendarFeed = tsModules.load(join(repositoryRoot, "client/my-messages-calendar-feed.ts"));
const searchTimeline = tsModules.load(join(repositoryRoot, "server/search-timeline.ts"));
const decisionScan = tsModules.load(join(repositoryRoot, "server/decision-scan.ts"));

test.beforeEach(() => searchTimeline.clearTimelineSearchCache());

const DAY_START = new Date(2026, 2, 15).getTime();
const DAY_END = new Date(2026, 2, 16).getTime();
const NOON = new Date(2026, 2, 15, 12).getTime();
const settle = () => new Promise(resolvePromise => setImmediate(resolvePromise));
const flush = async () => { for (let step = 0; step < 10; step += 1) await settle(); };

/** Rows in time order; the sequence number grows with the time. */
function timelineRows(specs) {
  return specs.map((spec, index) => ({
    seq: index + 1,
    at: spec.at,
    text: spec.text,
    type: spec.type ?? "user_message",
    ...(spec.messageId === undefined ? {} : { messageId: spec.messageId }),
  }));
}

function entryOf(row) {
  return {
    timestamp: new Date(row.at).toISOString(),
    seqStart: row.seq,
    seqEnd: row.seq,
    item: {
      type: row.type,
      text: row.text,
      ...(row.messageId === undefined ? {} : { messageId: row.messageId }),
    },
  };
}

const entryBytes = new Map();
function sizeOf(row) {
  let size = entryBytes.get(row);
  if (size === undefined) {
    size = Buffer.byteLength(JSON.stringify(entryOf(row)), "utf8");
    entryBytes.set(row, size);
  }
  return size;
}

/**
 * A fake host that serves timeline rows newest page first. A page holds at most `maxRows`
 * rows and `maxBytes` serialized JSON bytes (one row always fits), the way the host's own
 * page meter works. A bounded host reports `totalCount` on every page; a legacy host never
 * does and returns whole pages.
 */
function pagedHost(rows, options = {}) {
  const {
    maxRows = 200,
    maxBytes = Number.POSITIVE_INFINITY,
    bounded = false,
    epoch = "e1",
    onRequest = null,
  } = options;
  const requests = [];
  let currentEpoch = epoch;
  const pageFor = eligible => {
    const chosen = [];
    let bytes = 2; // "[]"
    for (let index = eligible.length - 1; index >= 0; index -= 1) {
      const row = eligible[index];
      const size = sizeOf(row);
      if (chosen.length > 0 && (chosen.length >= maxRows || bytes + 1 + size > maxBytes)) break;
      bytes += (chosen.length === 0 ? 0 : 1) + size;
      chosen.push(entryOf(row));
    }
    chosen.reverse();
    const hasOlder = chosen.length < eligible.length;
    return {
      entries: chosen,
      hasOlder,
      error: null,
      gap: false,
      staleCursor: false,
      epoch: currentEpoch,
      startCursor: hasOlder && chosen.length > 0 ? { epoch: currentEpoch, seq: chosen[0].seqStart } : null,
      ...(bounded ? { totalCount: rows.length } : {}),
    };
  };
  const refetch = async (request = {}) => {
    requests.push({ ...request });
    if (onRequest) {
      const override = await onRequest(request, requests.length);
      if (override) return override;
    }
    if ((request.direction ?? "tail") === "before") {
      const cursor = request.cursor;
      if (cursor.epoch !== currentEpoch) {
        return {
          entries: [], hasOlder: false, error: null, gap: false, staleCursor: true, epoch: currentEpoch,
          ...(bounded ? { totalCount: rows.length } : {}),
        };
      }
      return pageFor(rows.filter(row => row.seq < cursor.seq));
    }
    return pageFor(rows);
  };
  return {
    rows,
    requests,
    setEpoch: next => { currentEpoch = next; },
    agents: { ref: () => ({ timeline: { refetch } }) },
  };
}

function conversationOf(host, id, lastAt) {
  return { id, title: id, lastUserMessageAt: new Date(lastAt).toISOString(), lastAt };
}

function todaySpecs(todayCount, beforeCount, fillerFor) {
  const specs = [];
  for (let index = 0; index < beforeCount; index += 1) {
    specs.push({ at: DAY_START - 3_600_000 + index, text: fillerFor("before", index + 1) });
  }
  for (let index = 0; index < todayCount; index += 1) {
    specs.push({ at: DAY_START + 1_000 + index, text: fillerFor("today", index + 1) });
  }
  return specs;
}

// ---------------------------------------------------------------------------------------------
// The shared helpers
// ---------------------------------------------------------------------------------------------

test("a page reports its host kind by totalCount, and the row budget keeps both caps", () => {
  assert.equal(pageRows.reportsBoundedTimelinePages({ entries: [], totalCount: 0 }), true);
  assert.equal(pageRows.reportsBoundedTimelinePages({ entries: [], totalCount: 12 }), true);
  assert.equal(pageRows.reportsBoundedTimelinePages({ entries: [] }), false);
  assert.equal(pageRows.reportsBoundedTimelinePages({ entries: [], totalCount: null }), false);
  assert.equal(pageRows.TIMELINE_PAGE_ROW_LIMIT, 200);
  assert.equal(pageRows.TIMELINE_PAGE_CAP_FACTOR, 4);
  assert.equal(pageRows.TIMELINE_PAGE_HARD_CAP, 320);
  assert.equal(pageRows.timelinePageLimit(40, false), 40);
  assert.equal(pageRows.timelinePageLimit(40, true), 160);
  assert.equal(pageRows.timelinePageLimit(12, true), 48);
  assert.equal(pageRows.timelinePageLimit(80, true), 320);
  assert.equal(pageRows.timelinePageLimit(81, true), 320);
  assert.equal(pageRows.timelinePageLimit(320, true), 320);
  assert.equal(pageRows.timelineRowLimit(40), 8000);
  assert.equal(pageRows.timelineRowLimit(12), 2400);

  const legacy = pageRows.newTimelineRowBudget();
  pageRows.countTimelinePageRows(legacy, { entries: [], hasOlder: true });
  assert.equal(legacy.bounded, false);
  // A legacy host keeps its page budget even when its pages are short.
  assert.equal(pageRows.timelineBudgetLeft(legacy, 2, 1), true);
  assert.equal(pageRows.timelineBudgetLeft(legacy, 2, 2), false);

  const bounded = pageRows.newTimelineRowBudget();
  pageRows.countTimelinePageRows(bounded, { entries: Array(40).fill(0), hasOlder: true, totalCount: 1000 });
  assert.equal(bounded.bounded, true);
  assert.equal(bounded.rows, 40);
  assert.equal(pageRows.timelineBudgetLeft(bounded, 2, 8), false, "the hard page cap ends the walk");
  assert.equal(pageRows.timelineBudgetLeft(bounded, 2, 7), true);
  bounded.rows = 400;
  assert.equal(pageRows.timelineBudgetLeft(bounded, 2, 1), false, "the row cap ends the walk");
});

// ---------------------------------------------------------------------------------------------
// The today page
// ---------------------------------------------------------------------------------------------

test("the today page reads to midnight: 40 pages of 40 rows on a bounded 512 KiB host", async t => {
  const filler = "x".repeat(12_950);
  const specs = todaySpecs(44 * 40, 3 * 40, (side, index) => `${side} ${index} ${filler}`);
  const rows = timelineRows(specs);
  const agent = conversationOf(null, "a", NOON);

  // Main's behaviour on the same byte-capped pages: a host that does not report totalCount.
  const legacyView = pagedHost(rows, { maxBytes: 512 * 1024 });
  const before = await screenFeed.readConversation(legacyView.agents, agent, DAY_START, DAY_END, 40, () => true);
  assert.equal(legacyView.requests.length, 40, "the page budget ends the old walk");
  assert.equal(before.partial, true);
  assert.equal(before.failed, false);
  assert.equal(before.rows.length, 1600);

  const boundedView = pagedHost(rows, { maxBytes: 512 * 1024, bounded: true });
  const after = await screenFeed.readConversation(boundedView.agents, agent, DAY_START, DAY_END, 40, () => true);
  assert.equal(boundedView.requests[0].direction, "tail");
  assert.equal(rows.length, 1880, "the fixture holds 44 today pages and 3 earlier pages");
  assert.equal(boundedView.requests.length, 45, "40 today pages and the page that crosses midnight");
  assert.equal(after.partial, false, "the walk reached midnight");
  assert.equal(after.failed, false);
  assert.equal(after.rows.length, 44 * 40, "every message today, including the oldest page");
  assert.equal(boundedView.requests.length > 40, true);
});

test("a bounded host with full 200-row pages stops at the page budget like a legacy host", async () => {
  const rows = timelineRows(todaySpecs(50 * 200, 0, (side, index) => `${side} ${index}`));
  const host = pagedHost(rows, { maxRows: 200, bounded: true });
  const agent = conversationOf(null, "a", NOON);
  const read = await screenFeed.readConversation(host.agents, agent, DAY_START, DAY_END, 40, () => true);
  assert.equal(host.requests.length, 40, "40 pages of 200 rows reach the row cap at the same page as the page cap");
  assert.equal(read.partial, true);
  assert.equal(read.rows.length, 40 * 200);
});

test("a legacy host walks the baseline request sequence page for page", async () => {
  const specs = [];
  for (let index = 0; index < 1200; index += 1) specs.push({ at: DAY_START + 1_000 + index, text: `today ${index + 1}` });
  const rows = timelineRows(specs);
  const host = pagedHost(rows, { maxRows: 200 });
  const agent = conversationOf(null, "a", NOON);
  const read = await screenFeed.readConversation(host.agents, agent, DAY_START, DAY_END, 40, () => true);
  assert.equal(read.partial, false);
  assert.equal(read.failed, false);
  assert.equal(read.rows.length, 1200);
  assert.deepEqual(host.requests, [
    { direction: "tail", projection: "projected" },
    { direction: "before", cursor: { epoch: "e1", seq: 1001 }, projection: "projected" },
    { direction: "before", cursor: { epoch: "e1", seq: 801 }, projection: "projected" },
    { direction: "before", cursor: { epoch: "e1", seq: 601 }, projection: "projected" },
    { direction: "before", cursor: { epoch: "e1", seq: 401 }, projection: "projected" },
    { direction: "before", cursor: { epoch: "e1", seq: 201 }, projection: "projected" },
  ]);
});

test("a legacy host without totalCount stops at its page budget even when pages are short", async () => {
  const rows = timelineRows(todaySpecs(60 * 40, 0, (side, index) => `${side} ${index}`));
  const host = pagedHost(rows, { maxRows: 40 });
  const agent = conversationOf(null, "a", NOON);
  const read = await screenFeed.readConversation(host.agents, agent, DAY_START, DAY_END, 40, () => true);
  assert.equal(host.requests.length, 40, "no totalCount means the old page budget, short pages or not");
  assert.equal(read.partial, true);
  assert.equal(read.rows.length, 1600);
});

test("a conversation that fits in one page is read with one request on both hosts", async () => {
  const rows = timelineRows(todaySpecs(25, 3, (side, index) => `${side} ${index}`));
  const agent = conversationOf(null, "a", NOON);
  for (const bounded of [false, true]) {
    const host = pagedHost(rows, { maxRows: 40, bounded });
    const read = await screenFeed.readConversation(host.agents, agent, DAY_START, DAY_END, 40, () => true);
    assert.equal(host.requests.length, 1);
    assert.deepEqual(host.requests[0], { direction: "tail", projection: "projected" });
    assert.equal(read.partial, false);
    assert.equal(read.failed, false);
    assert.equal(read.rows.length, 25);
  }
});

test("the bounded hard page cap of four times the budget ends the walk as incomplete", async () => {
  const rows = timelineRows(todaySpecs(400, 0, (side, index) => `${side} ${index}`));
  const host = pagedHost(rows, { maxRows: 5, bounded: true });
  const agent = conversationOf(null, "a", NOON);
  const read = await screenFeed.readConversation(host.agents, agent, DAY_START, DAY_END, 15, () => true);
  assert.equal(host.requests.length, 15 * 4, "the hard page cap, not the row cap, ends this walk");
  assert.equal(read.partial, true);
  assert.equal(read.failed, false);
  assert.equal(read.rows.length, 15 * 4 * 5);
});

test("the page cap of one read never exceeds 320 pages", async () => {
  const rows = timelineRows(todaySpecs(2000, 0, (side, index) => `${side} ${index}`));
  const agent = conversationOf(null, "a", NOON);
  for (const budget of [80, 160, 320]) {
    const host = pagedHost(rows, { maxRows: 5, bounded: true });
    const read = await screenFeed.readConversation(host.agents, agent, DAY_START, DAY_END, budget, () => true);
    assert.equal(host.requests.length, 320, `a budget of ${budget} pages stops at 320 pages`);
    assert.equal(read.partial, true);
    assert.equal(read.failed, false);
    assert.equal(read.rows.length, 320 * 5);
  }
});

test("a failed page, a stuck cursor and a stale cursor still stop the bounded walk as failed", async () => {
  const rows = timelineRows(todaySpecs(400, 0, (side, index) => `${side} ${index}`));
  const agent = conversationOf(null, "a", NOON);

  const failedHost = pagedHost(rows, {
    maxRows: 40, bounded: true,
    onRequest: (request, count) => (count === 2 ? { entries: [], hasOlder: true, error: "Unavailable", gap: false, staleCursor: false, epoch: "e1", totalCount: rows.length } : undefined),
  });
  const failed = await screenFeed.readConversation(failedHost.agents, agent, DAY_START, DAY_END, 40, () => true);
  assert.equal(failedHost.requests.length, 2);
  assert.equal(failed.failed, true);
  assert.equal(failed.partial, false);
  assert.equal(failed.rows.length, 40, "rows from the page before the failure are kept");

  const stuckHost = pagedHost(rows, {
    maxRows: 40, bounded: true,
    onRequest: (request, count) => (count === 2 ? { entries: [], hasOlder: true, error: null, gap: false, staleCursor: false, epoch: "e1", startCursor: request.cursor, totalCount: rows.length } : undefined),
  });
  const stuck = await screenFeed.readConversation(stuckHost.agents, agent, DAY_START, DAY_END, 40, () => true);
  assert.equal(stuckHost.requests.length, 2);
  assert.equal(stuck.failed, true);

  const staleHost = pagedHost(rows, {
    maxRows: 40, bounded: true,
    onRequest: (request, count) => (count === 2 ? { entries: [], hasOlder: false, error: null, gap: false, staleCursor: true, epoch: "e2", totalCount: rows.length } : undefined),
  });
  const stale = await screenFeed.readConversation(staleHost.agents, agent, DAY_START, DAY_END, 40, () => true);
  assert.equal(staleHost.requests.length, 2);
  assert.equal(stale.failed, true);
});

// ---------------------------------------------------------------------------------------------
// The calendar day detail
// ---------------------------------------------------------------------------------------------

function historyDays(days, extras = {}) {
  const entries = Object.entries(days).map(([day, count]) => ({ day, count })).sort((a, b) => (a.day < b.day ? -1 : 1));
  return {
    days: entries, firstDay: entries[0]?.day ?? null, lastDay: entries.at(-1)?.day ?? null,
    fastConversations: 1, slowConversationIds: [], skippedDatabases: [], directoryPartial: false,
    fromCache: 0, readMs: 1, ...extras,
  };
}

function calendarAgents(rows, options) {
  const host = pagedHost(rows, options);
  return {
    host,
    agents: {
      list: async () => ({
        entries: [{ agent: {
          id: "s", title: "Slow chat", labels: {},
          updatedAt: new Date(NOON).toISOString(), lastUserMessageAt: new Date(NOON).toISOString(),
        } }],
        pageInfo: { hasMore: false, nextCursor: null },
      }),
      ref: host.agents.ref,
    },
  };
}

async function calendarDetail(t, rows, options, hostId) {
  const day = localDay.localDateKey(NOON);
  const { host, agents } = calendarAgents(rows, options);
  const history = {
    available: true, timeZone: "UTC",
    days: async () => ({ status: "ready", snapshot: historyDays({ [day]: 1 }, { slowConversationIds: ["s"] }) }),
    day: async () => ({
      status: "ready",
      snapshot: {
        rows: [{ agentId: "r", at: NOON - 60_000, text: "rpc row" }],
        counted: [], directoryPartial: false, fromCache: 0,
      },
    }),
  };
  const feed = calendarFeed.createMyMessagesCalendarFeed(() => NOON);
  const snapshots = [];
  const session = feed.mount({ hostId, agents, history, initialDay: day, publish: state => snapshots.push(state) });
  t.after(() => feed.stop());
  await session.ready;
  await flush();
  return { host, day, snap: snapshots.at(-1) };
}

test("the calendar day detail reaches midnight on a bounded host and stays incomplete without totalCount", async t => {
  const rows = timelineRows(todaySpecs(44 * 40, 3 * 40, (side, index) => `${side} ${index}`));

  const legacy = await calendarDetail(t, rows, { maxRows: 40 }, "row-budget-legacy");
  assert.equal(legacy.host.requests.length, 40);
  assert.equal(legacy.snap.uncertainDays[legacy.day], true);
  assert.deepEqual(legacy.snap.detail.partial, ["s"]);
  assert.equal(legacy.snap.detail.rows.length, 1 + 1600);
  assert.equal(legacy.snap.detail.rows.some(row => row.text === "today 1"), false);

  const bounded = await calendarDetail(t, rows, { maxRows: 40, bounded: true }, "row-budget-bounded");
  assert.equal(bounded.host.requests.length, 45);
  assert.equal(bounded.snap.uncertainDays[bounded.day], undefined);
  assert.deepEqual(bounded.snap.detail.partial, []);
  assert.equal(bounded.snap.detail.rows.length, 1 + 44 * 40);
  assert.equal(bounded.snap.detail.rows.some(row => row.text === "today 1"), true, "the oldest message today is on the list");
});

// ---------------------------------------------------------------------------------------------
// Timeline search
// ---------------------------------------------------------------------------------------------

function searchConversation(id, at) {
  return { id, sessionId: null, title: `Talk ${id}`, lastActiveAt: at };
}

function searchRows(id, count, at) {
  return timelineRows(Array.from({ length: count }, (_, index) => ({
    at: at + index * 1_000,
    text: `${id} needle ${index + 1}`,
  })));
}

test("search reads past the page budget on a bounded host: 12 pages of 40 rows complete the walk", async () => {
  const specs = Array.from({ length: 30 * 40 }, (_, index) => ({ at: NOON + index * 1_000, text: `needle ${index + 1}` }));
  const rows = timelineRows(specs);
  const conversation = searchConversation("claude-agent", NOON + specs.length * 1_000);

  const legacyView = pagedHost(rows, { maxRows: 40 });
  const before = await searchTimeline.collectTimelineSearchMessages({ agents: legacyView.agents }, [conversation], { cache: false });
  assert.equal(legacyView.requests.length, 12);
  assert.equal(before.partial, true);
  assert.equal(before.messages.length, 480);
  assert.deepEqual(before.partialConversations.map(item => item.agentId), ["claude-agent"]);

  const boundedView = pagedHost(rows, { maxRows: 40, bounded: true });
  const after = await searchTimeline.collectTimelineSearchMessages({ agents: boundedView.agents }, [conversation], { cache: false });
  assert.equal(boundedView.requests.length, 30, "every page back to the start of the history");
  assert.equal(after.partial, false);
  assert.equal(after.messages.length, 30 * 40);
  assert.deepEqual(after.partialConversations, []);
});

test("search stops at the hard page cap of four times its budget and names the conversation", async () => {
  let calls = 0;
  const agents = {
    ref: () => ({
      timeline: {
        async refetch(options) {
          calls += 1;
          const seq = options.cursor?.seq ?? 100_000;
          return {
            entries: Array.from({ length: 10 }, (_, index) => ({
              timestamp: new Date(NOON + (seq - index) * 1_000).toISOString(),
              seqStart: seq - index,
              item: { type: "user_message", text: `needle ${calls}-${index}` },
            })),
            hasOlder: true,
            startCursor: { epoch: "e1", seq: seq - 10 },
            error: null, gap: false, staleCursor: false, epoch: "e1",
            totalCount: 100_000,
          };
        },
      },
    }),
  };
  const result = await searchTimeline.collectTimelineSearchMessages({ agents }, [searchConversation("a", NOON)], { cache: false });
  assert.equal(calls, 12 * 4);
  assert.equal(result.partial, true);
  assert.deepEqual(result.partialConversations.map(item => item.agentId), ["a"]);
});

test("search keeps the 1.5 s budget on a bounded host and still names what it did not finish", async () => {
  const clock = { now: 0 };
  const rows = searchRows("a", 30 * 40, NOON);
  const host = pagedHost(rows, {
    maxRows: 40, bounded: true,
    onRequest: () => { clock.now += 200; },
  });
  const result = await searchTimeline.collectTimelineSearchMessages(
    { agents: host.agents }, [searchConversation("a", NOON + 30 * 40 * 1_000)], { cache: false, now: () => clock.now },
  );
  assert.equal(host.requests.length, 8, "200 ms per page: the tail and seven before pages fit in 1.5 s");
  assert.equal(result.partial, true);
  assert.deepEqual(result.partialConversations.map(item => item.agentId), ["a"]);
});

test("search keeps its page error and stale cursor rules on a bounded host", async () => {
  const rows = searchRows("a", 30 * 40, NOON);
  const conversation = searchConversation("a", NOON + 30 * 40 * 1_000);

  const errorHost = pagedHost(rows, {
    maxRows: 40, bounded: true,
    onRequest: (request, count) => (count >= 2
      ? { entries: [], hasOlder: true, error: "Unavailable", gap: false, staleCursor: false, epoch: "e1", totalCount: rows.length }
      : undefined),
  });
  const failed = await searchTimeline.collectTimelineSearchMessages({ agents: errorHost.agents }, [conversation], { cache: false });
  assert.equal(errorHost.requests.length, 3, "the failed page is tried once by the full read and once by the extension");
  assert.equal(failed.partial, true);
  assert.equal(failed.messages.length, 40, "the page read before the failure stays");
  assert.deepEqual(failed.partialConversations.map(item => item.agentId), ["a"]);

  const staleHost = pagedHost(rows, {
    maxRows: 40, bounded: true,
    onRequest: (request, count) => ((count === 2 || count === 4)
      ? { entries: [], hasOlder: false, error: null, gap: false, staleCursor: true, epoch: "e2", totalCount: rows.length }
      : undefined),
  });
  const stale = await searchTimeline.collectTimelineSearchMessages({ agents: staleHost.agents }, [conversation], { cache: false });
  assert.equal(staleHost.requests.length, 4, "a stale cursor is followed by one reread from the tail, as before");
  assert.equal(stale.partial, true);
  assert.equal(stale.messages.length, 40);
  assert.deepEqual(stale.partialConversations.map(item => item.agentId), ["a"]);
});

test("a search conversation that fits in one page takes one request on both hosts", async () => {
  const rows = searchRows("small", 25, NOON);
  const conversation = searchConversation("small", NOON + 25_000);
  for (const bounded of [false, true]) {
    const host = pagedHost(rows, { maxRows: 40, bounded });
    const result = await searchTimeline.collectTimelineSearchMessages({ agents: host.agents }, [conversation], { cache: false });
    assert.equal(host.requests.length, 1);
    assert.equal(result.partial, false);
    assert.equal(result.messages.length, 25);
  }
});

test("a legacy search walks the baseline request sequence page for page", async () => {
  const first = pagedHost(searchRows("first", 120, NOON), { maxRows: 40 });
  const second = pagedHost(searchRows("second", 25, NOON + 1_000_000), { maxRows: 40 });
  const hosts = new Map([["first", first], ["second", second]]);
  const result = await searchTimeline.collectTimelineSearchMessages(
    { agents: { ref: id => hosts.get(id).agents.ref() } },
    [
      searchConversation("first", NOON + 2_000_000),
      searchConversation("second", NOON + 1_000_000),
    ],
    { cache: false },
  );
  assert.equal(result.partial, false);
  assert.deepEqual(result.partialConversations, []);
  assert.equal(result.messages.length, 145);
  assert.deepEqual(first.requests, [
    { direction: "tail", projection: "projected" },
    { direction: "before", cursor: { epoch: "e1", seq: 81 }, projection: "projected" },
    { direction: "before", cursor: { epoch: "e1", seq: 41 }, projection: "projected" },
  ]);
  assert.deepEqual(second.requests, [{ direction: "tail", projection: "projected" }]);
});

// ---------------------------------------------------------------------------------------------
// Decision scan
// ---------------------------------------------------------------------------------------------

const REPLY = [
  "**1）Which plan?**",
  "A. Basic",
  "B. Pro",
  "**2）Which date?**",
  "A. Monday",
  "B. Tuesday",
  "",
  "Reply with 1A 2B.",
].join("\n");
const FROM = Date.UTC(2026, 11, 1, 0, 0);
const UNTIL = Date.UTC(2026, 11, 2, 0, 0);
const CARD_AT = Date.UTC(2026, 11, 1, 3, 0);
const ANSWER_AT = Date.UTC(2026, 11, 1, 3, 30);

function decisionHost(options) {
  const specs = [
    { at: CARD_AT, text: REPLY, type: "assistant_message", messageId: "card-1" },
    { at: ANSWER_AT, text: "1A 2B", type: "user_message", messageId: "answer-1" },
  ];
  for (let index = 0; index < 798; index += 1) {
    specs.push({ at: ANSWER_AT + 60_000 * (index + 1), text: `filler ${index + 1}`, type: "assistant_message" });
  }
  const host = pagedHost(timelineRows(specs), options);
  const agent = {
    id: "a", title: "Talk a", labels: {},
    updatedAt: new Date(ANSWER_AT).toISOString(), lastUserMessageAt: new Date(ANSWER_AT).toISOString(),
    runtimeInfo: { sessionId: "session-a" },
  };
  return {
    host,
    paseo: {
      agents: {
        list: async () => ({ entries: [{ agent }], pageInfo: { hasMore: false, nextCursor: null } }),
        ref: host.agents.ref,
      },
    },
  };
}

test("the decision backfill finds a card older than 12 pages on a bounded host", async () => {
  const legacy = decisionHost({ maxRows: 40 });
  const before = await decisionScan.collectDecisions(legacy.paseo, { from: FROM, until: UNTIL });
  assert.equal(legacy.host.requests.length, 12);
  assert.equal(before.partial, 1);
  assert.deepEqual(before.decisions, []);

  const bounded = decisionHost({ maxRows: 40, bounded: true });
  const after = await decisionScan.collectDecisions(bounded.paseo, { from: FROM, until: UNTIL });
  assert.equal(bounded.host.requests.length, 20, "every page back to the card");
  assert.equal(after.partial, 0);
  assert.deepEqual(after.decisions.map(decision => decision.questionTitle), ["Which plan?", "Which date?"]);
});

test("a decision read keeps its page error and stuck cursor rules on a bounded host", async () => {
  const list = async () => ({
    entries: [{ agent: {
      id: "a", title: "Talk a", labels: {},
      updatedAt: new Date(ANSWER_AT).toISOString(), lastUserMessageAt: new Date(ANSWER_AT).toISOString(),
      runtimeInfo: { sessionId: "session-a" },
    } }],
    pageInfo: { hasMore: false, nextCursor: null },
  });
  let errorCalls = 0;
  const errorPaseo = {
    agents: {
      list,
      ref: () => ({
        timeline: {
          async refetch(options) {
            errorCalls += 1;
            const seq = options.cursor?.seq ?? 1000;
            if (errorCalls === 2) {
              return { entries: [], hasOlder: true, error: "Unavailable", gap: false, staleCursor: false, epoch: "e1", totalCount: 1000 };
            }
            return {
              entries: [{
                timestamp: new Date(ANSWER_AT).toISOString(), seqStart: seq,
                item: { type: "assistant_message", text: "filler" },
              }],
              hasOlder: true,
              startCursor: { epoch: "e1", seq: seq - 1 },
              error: null, gap: false, staleCursor: false, epoch: "e1", totalCount: 1000,
            };
          },
        },
      }),
    },
  };
  const failed = await decisionScan.collectDecisions(errorPaseo, { from: FROM, until: UNTIL });
  assert.equal(errorCalls, 2);
  assert.equal(failed.skipped, 1, "a page error still skips the conversation whole");
  assert.equal(failed.partial, 0);
  assert.deepEqual(failed.decisions, []);

  let stuckCalls = 0;
  const stuckPaseo = {
    agents: {
      list,
      ref: () => ({
        timeline: {
          async refetch(options) {
            stuckCalls += 1;
            const seq = options.cursor?.seq ?? 1000;
            return {
              entries: [{
                timestamp: new Date(ANSWER_AT).toISOString(), seqStart: seq,
                item: { type: "assistant_message", text: "filler" },
              }],
              hasOlder: true,
              startCursor: { epoch: "e1", seq },
              error: null, gap: false, staleCursor: false, epoch: "e1", totalCount: 1000,
            };
          },
        },
      }),
    },
  };
  const stuck = await decisionScan.collectDecisions(stuckPaseo, { from: FROM, until: UNTIL });
  assert.equal(stuckCalls, 2, "a cursor that does not move ends the read");
  assert.equal(stuck.partial, 1);
  assert.equal(stuck.skipped, 0);
});

test("a decision read stops at the hard page cap of four times its budget and reports partial", async () => {
  let calls = 0;
  const paseo = {
    agents: {
      list: async () => ({
        entries: [{ agent: {
          id: "a", title: "Talk a", labels: {},
          updatedAt: new Date(ANSWER_AT).toISOString(), lastUserMessageAt: new Date(ANSWER_AT).toISOString(),
          runtimeInfo: { sessionId: "session-a" },
        } }],
        pageInfo: { hasMore: false, nextCursor: null },
      }),
      ref: () => ({
        timeline: {
          async refetch(options) {
            calls += 1;
            const seq = options.cursor?.seq ?? 1000;
            return {
              entries: Array.from({ length: 5 }, (_, index) => ({
                timestamp: new Date(ANSWER_AT + index * 1_000).toISOString(),
                seqStart: seq - index,
                item: { type: "assistant_message", text: `filler ${index}` },
              })),
              hasOlder: true,
              startCursor: { epoch: "e1", seq: seq - 5 },
              error: null, gap: false, staleCursor: false, epoch: "e1",
              totalCount: 10_000,
            };
          },
        },
      }),
    },
  };
  const result = await decisionScan.collectDecisions(paseo, { from: FROM, until: UNTIL, maxPages: 3 });
  assert.equal(calls, 3 * 4);
  assert.equal(result.partial, 1);
  assert.equal(result.skipped, 0);
});

// ---------------------------------------------------------------------------------------------
// Latency scenarios: extra pages must not shorten what ordinary conversations read
// ---------------------------------------------------------------------------------------------

const SCENARIOS = [
  { latencyMs: 20, conversations: 40 },
  { latencyMs: 80, conversations: 20 },
  { latencyMs: 200, conversations: 10 },
];
/** Ordinary conversations span several 40-row pages, so a page budget alone can cut them. */
const ORDINARY_ROWS = 200;

function latencyFixture(scenario, pageRowsPerPage, bounded) {
  const clock = { now: 0 };
  const requestOrder = [];
  const entries = new Map();
  const hostFor = (rows, id) => pagedHost(rows, {
    maxRows: pageRowsPerPage,
    bounded,
    onRequest: () => { clock.now += scenario.latencyMs; requestOrder.push(id); },
  });
  const bigRows = searchRows("big", 4000, NOON);
  const bigHost = hostFor(bigRows, "big");
  entries.set("big", bigHost);
  const conversations = [searchConversation("big", NOON + 4_000_000)];
  for (let index = 1; index < scenario.conversations; index += 1) {
    const id = `ordinary-${index}`;
    const host = hostFor(searchRows(id, ORDINARY_ROWS, NOON), id);
    entries.set(id, host);
    conversations.push(searchConversation(id, NOON + 3_000_000 - index * 1_000));
  }
  const agents = { ref: id => entries.get(id).agents.ref() };
  return { clock, requestOrder, entries, conversations, agents };
}

async function measureScenario(scenario, pageRowsPerPage, bounded) {
  searchTimeline.clearTimelineSearchCache();
  const fixture = latencyFixture(scenario, pageRowsPerPage, bounded);
  const result = await searchTimeline.collectTimelineSearchMessages(
    { agents: fixture.agents },
    fixture.conversations,
    { cache: false, now: () => fixture.clock.now },
  );
  const rowsByAgent = new Map();
  for (const message of result.messages) {
    rowsByAgent.set(message.agentId, (rowsByAgent.get(message.agentId) ?? 0) + 1);
  }
  return { result, fixture, rowsByAgent, pages: id => fixture.entries.get(id).requests.length };
}

test("the latency scenarios keep every ordinary conversation at least as complete as the page-count baseline", async () => {
  for (const scenario of SCENARIOS) {
    // Baseline: the page-count walk on the same 40-row pages (no totalCount read).
    const pageCountHost = await measureScenario(scenario, 40, false);
    // The row-budgeted two-pass walk on the bounded host.
    const bounded = await measureScenario(scenario, 40, true);

    assert.equal(pageCountHost.result.partial, true);
    assert.equal(bounded.result.partial, true, `${scenario.latencyMs} ms: the big talk still ends at the deadline`);

    for (let index = 1; index < scenario.conversations; index += 1) {
      const id = `ordinary-${index}`;
      const rows = bounded.rowsByAgent.get(id) ?? 0;
      const baselineRows = pageCountHost.rowsByAgent.get(id) ?? 0;
      assert.ok(rows >= baselineRows,
        `${scenario.latencyMs} ms ${id}: ${rows} rows, page-count baseline read ${baselineRows}`);
      const baselineWhole = !pageCountHost.result.partialConversations.some(item => item.agentId === id);
      if (baselineWhole) {
        assert.equal(baselineRows, ORDINARY_ROWS);
        assert.equal(rows, ORDINARY_ROWS, `${scenario.latencyMs} ms ${id}: a whole baseline read stays whole`);
        assert.equal(bounded.result.partialConversations.some(item => item.agentId === id), false,
          `${scenario.latencyMs} ms ${id}: a whole baseline read is not named partial`);
      }
    }

    // The deadline bounds the big conversation's pages: the tail page plus the pages that
    // finish before 1.5 s, never more.
    const allowed = 1 + Math.floor(1500 / scenario.latencyMs);
    assert.ok(bounded.pages("big") <= allowed,
      `${scenario.latencyMs} ms: the big talk fetched ${bounded.pages("big")} pages, at most ${allowed} fit in 1.5 s`);
    assert.ok(bounded.rowsByAgent.get("big") >= (pageCountHost.rowsByAgent.get("big") ?? 0),
      `${scenario.latencyMs} ms: the big talk reads at least what the page-count baseline read`);
    assert.equal(bounded.result.partialConversations.some(item => item.agentId === "big"), true,
      `${scenario.latencyMs} ms: an unfinished big talk is named partial`);
  }
});

test("leftover search time after the first pass extends the big conversation past its page budget", async () => {
  const scenario = { latencyMs: 20, conversations: 5 };
  const baseline = await measureScenario(scenario, 40, false);
  const bounded = await measureScenario(scenario, 40, true);

  assert.equal(baseline.pages("big"), 12, "the page-count baseline stops the big talk at 12 pages");
  assert.equal(baseline.rowsByAgent.get("big"), 12 * 40);
  assert.equal(bounded.pages("big"), 48, "the second pass uses the row and page caps left over");
  assert.ok(bounded.rowsByAgent.get("big") > baseline.rowsByAgent.get("big"),
    `the big talk read ${bounded.rowsByAgent.get("big")} rows, baseline read ${baseline.rowsByAgent.get("big")}`);
  assert.equal(bounded.rowsByAgent.get("big"), 48 * 40);
  assert.ok(bounded.fixture.clock.now <= 1500, `the second pass stopped within the 1.5 s budget (${bounded.fixture.clock.now} ms)`);

  // The first pass is page for page the baseline walk; only the big talk's continuation is new.
  for (const id of ["big", ...Array.from({ length: scenario.conversations - 1 }, (_, i) => `ordinary-${i + 1}`)]) {
    const baselineRequests = baseline.fixture.entries.get(id).requests;
    const boundedRequests = bounded.fixture.entries.get(id).requests;
    assert.deepEqual(boundedRequests.slice(0, baselineRequests.length), baselineRequests,
      `${id}: the first pass matches the baseline requests`);
    if (id !== "big") assert.equal(boundedRequests.length, baselineRequests.length, `${id}: no extra requests`);
  }
  const ordinaryIds = Array.from({ length: scenario.conversations - 1 }, (_, i) => `ordinary-${i + 1}`);
  assert.deepEqual(
    bounded.fixture.requestOrder,
    [
      ...Array(12).fill("big"),
      ...ordinaryIds.flatMap(id => Array(5).fill(id)),
      ...Array(36).fill("big"),
    ],
    "the second pass runs only after every conversation took its turn",
  );
  for (let index = 1; index < scenario.conversations; index += 1) {
    const id = `ordinary-${index}`;
    assert.equal(bounded.rowsByAgent.get(id), ORDINARY_ROWS);
    assert.equal(bounded.result.partialConversations.some(item => item.agentId === id), false);
  }
});
