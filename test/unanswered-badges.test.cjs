const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const root = resolve(__dirname, "..");
const modules = createTsModules();
const badges = modules.load(join(root, "client/unanswered-badges.ts"));

const ROW = (agentId, questionCount = 1, askedAt = 1_000) => ({
  agentId,
  title: null,
  askedAt,
  questionCount,
  firstQuestionTitle: "Question",
});

const RESULT = rows => ({ rows, unchecked: [], directoryPartial: false, unsupported: false, readMs: 0 });

/** A timer table the test advances by hand; nothing here reads the wall clock. */
function fakeTimers() {
  let nextId = 0;
  const pending = new Map();
  return {
    set(callback, ms) {
      const id = ++nextId;
      pending.set(id, { callback, ms });
      return id;
    },
    clear(id) {
      pending.delete(id);
    },
    get pending() {
      return pending.size;
    },
    advance(ms) {
      const due = [...pending.entries()];
      pending.clear();
      for (const [, item] of due) {
        if (item.ms <= ms) item.callback();
        else pending.set(++nextId, item);
      }
    },
  };
}

function createStore(overrides = {}) {
  const timers = overrides.timers ?? fakeTimers();
  const store = badges.createUnansweredBadgeStore({
    request: async () => RESULT([]),
    agents: { list: async () => ({ entries: [] }) },
    isEnabled: () => true,
    subscribeEnabled: () => () => {},
    timers,
    isDocumentVisible: () => true,
    subscribeVisibility: () => () => {},
    ...overrides,
  });
  return { store, timers };
}

test("counts add each question to its workspace and keep unmapped rows in the total", () => {
  const rows = [ROW("a", 2), ROW("b", 1), ROW("c", 3)];
  const workspaces = new Map([["a", "w1"], ["b", "w1"]]);
  const counts = badges.countUnansweredQuestions(rows, workspaces);
  assert.equal(counts.total, 6);
  assert.deepEqual([...counts.byWorkspace.entries()], [["w1", 3]]);
});

test("starting one shared store asks the daemon once however many badges subscribe", async () => {
  let requests = 0;
  const { store } = createStore({
    request: async () => {
      requests += 1;
      return RESULT([ROW("a", 2)]);
    },
    agents: {
      list: async () => ({ entries: [{ agent: { id: "a", workspaceId: "w1", status: "idle" } }] }),
    },
  });
  const seen = [];
  const stops = [0, 1, 2].map(() => store.subscribe(() => seen.push(store.getSnapshot())));
  await store.start();
  assert.equal(requests, 1);
  assert.equal(store.getSnapshot().rows.length, 1);
  assert.ok(seen.length >= 1);
  for (const stop of stops) stop();
  store.stop();
});

test("a failed refresh keeps the last rows and marks them stale instead of zeroing", async () => {
  let fail = false;
  let requests = 0;
  const { store } = createStore({
    request: async () => {
      requests += 1;
      if (fail) throw new Error("daemon unavailable");
      return RESULT([ROW("a", 2)]);
    },
    agents: { list: async () => ({ entries: [{ agent: { id: "a", workspaceId: "w1" } }] }) },
  });
  await store.start();
  assert.equal(store.getSnapshot().rows.length, 1);
  assert.equal(store.getSnapshot().stale, false);
  fail = true;
  await store.refresh();
  assert.equal(requests, 2);
  assert.equal(store.getSnapshot().rows.length, 1);
  assert.equal(store.getSnapshot().stale, true);
  fail = false;
  await store.refresh();
  assert.equal(store.getSnapshot().rows.length, 1);
  assert.equal(store.getSnapshot().stale, false);
  store.stop();
});

test("the refresh interval is driven by the injected timer, not the wall clock", async () => {
  let requests = 0;
  const { store, timers } = createStore({
    request: async () => {
      requests += 1;
      return RESULT([ROW("a", requests)]);
    },
  });
  await store.start();
  assert.equal(requests, 1);
  assert.equal(badges.UNANSWERED_BADGE_REFRESH_MS, 60_000);
  timers.advance(60_000);
  await store.idle();
  assert.equal(requests, 2);
  assert.equal(store.getSnapshot().rows[0].questionCount, 2);
  timers.advance(60_000);
  await store.idle();
  assert.equal(requests, 3);
  store.stop();
});

test("a turn that stops running asks for one more scan, and several ends share it", async () => {
  let requests = 0;
  let handler = null;
  const { store, timers } = createStore({
    request: async () => {
      requests += 1;
      return RESULT([]);
    },
    agents: {
      list: async () => ({
        entries: [
          { agent: { id: "a", workspaceId: "w1", status: "running" } },
          { agent: { id: "b", workspaceId: "w1", status: "running" } },
        ],
      }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();
  assert.equal(requests, 1);
  handler({ kind: "upsert", agent: { id: "a", status: "idle" } });
  handler({ kind: "upsert", agent: { id: "b", status: "idle" } });
  assert.equal(requests, 1);
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(requests, 2);
  store.stop();
});

test("a hidden page does not refresh on the interval and refreshes when it returns", async () => {
  let requests = 0;
  let visible = false;
  const visibility = new Set();
  const { store, timers } = createStore({
    request: async () => {
      requests += 1;
      return RESULT([]);
    },
    isDocumentVisible: () => visible,
    subscribeVisibility(listener) {
      visibility.add(listener);
      return () => visibility.delete(listener);
    },
  });
  await store.start();
  assert.equal(requests, 1);
  timers.advance(60_000);
  await store.idle();
  assert.equal(requests, 1);
  visible = true;
  for (const listener of visibility) listener();
  await store.idle();
  assert.equal(requests, 2);
  store.stop();
});

test("the setting switch pauses the scan and turning it back on refreshes at once", async () => {
  let requests = 0;
  let enabled = false;
  const switches = new Set();
  const { store, timers } = createStore({
    request: async () => {
      requests += 1;
      return RESULT([ROW("a", 1)]);
    },
    isEnabled: () => enabled,
    subscribeEnabled(listener) {
      switches.add(listener);
      return () => switches.delete(listener);
    },
  });
  await store.start();
  assert.equal(requests, 0);
  timers.advance(60_000);
  await store.idle();
  assert.equal(requests, 0);
  enabled = true;
  for (const listener of switches) listener();
  await store.idle();
  assert.equal(requests, 1);
  store.stop();
});
