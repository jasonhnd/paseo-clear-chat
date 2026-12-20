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

test("counts add each conversation to its workspace and keep unmapped rows in the total", () => {
  const rows = [ROW("a", 2), ROW("b", 1), ROW("c", 3)];
  const workspaces = new Map([["a", "w1"], ["b", "w1"]]);
  const counts = badges.countUnansweredQuestions(rows, workspaces);
  assert.equal(counts.total, 3, "one conversation is one, however many questions it asks");
  assert.deepEqual([...counts.byWorkspace.entries()], [["w1", 2]]);
});

test("a child's questions add one to the parent workspace and never to its own", () => {
  const parent = ROW("parent");
  const child = { ...ROW("child", 3), parent: { agentId: "parent", title: "Planning" }, workspaceId: "lead" };
  const counts = badges.countUnansweredQuestions([parent, child, child], new Map([
    ["parent", "lead"], ["child", "separate"],
  ]));
  assert.equal(counts.total, 2);
  assert.deepEqual([...counts.byWorkspace], [["lead", 2]]);
  assert.equal(badges.countableUnansweredRows([parent, child, child]).length, 2);
});

test("a child's approvals and questions share one count in the lead workspace", () => {
  const parent = { agentId: "lead", title: "Lead" };
  const question = { ...ROW("child"), parent, workspaceId: "lead-workspace" };
  const permission = { agentId: "child", parent, workspaceId: "lead-workspace", title: "Child", toolName: "Shell", since: null };
  const background = { ...permission, agentId: "background", parentRunning: true };
  const counts = badges.countUnansweredQuestions([question], new Map([["child", "child-workspace"], ["background", "hidden"]]),
    [permission, permission, background]);
  assert.equal(counts.total, 2);
  assert.deepEqual([...counts.byWorkspace], [["lead-workspace", 2]]);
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

test("a permission hook or snapshot change refreshes even when the agent stays running", async t => {
  let permissions = [];
  let update;
  let changed;
  const requests = [];
  const { store, timers } = createStore({
    request: async options => { requests.push(options); return { ...RESULT([]), permissions }; },
    subscribeApprovalChanges(listener) { changed = listener; return () => { changed = null; }; },
    agents: { subscribe(listener) { update = listener; return () => {}; } },
  });
  t.after(store.stop);
  await store.start();
  permissions = [{ agentId: "a", workspaceId: "w1", since: null, toolName: "Shell", title: "Run" }];
  changed();
  update({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "running", pendingPermissions: [{ name: "Shell" }] } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.deepEqual(store.getSnapshot().permissions, permissions);
  permissions = [];
  update({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "running", pendingPermissions: [] } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.deepEqual(store.getSnapshot().permissions, []);
  assert.deepEqual(requests, [undefined, { fresh: true }, { fresh: true, knownApprovalIds: ["a"] }],
    "hook and agent updates share one refresh, and a held approval is rechecked if absent");
  store.stop();
  assert.equal(changed, null);
});

test("a removed agent refreshes when it had an approval, matching the host's agentId field", async t => {
  let permissions = [{ agentId: "a", workspaceId: "w1", since: null, toolName: "Shell", title: "Run" }];
  let update;
  const requests = [];
  const { store, timers } = createStore({
    request: async () => { requests.push(1); return { ...RESULT([]), permissions }; },
    agents: { subscribe(listener) { update = listener; return () => {}; } },
  });
  t.after(store.stop);
  await store.start();
  assert.equal(requests.length, 1);
  permissions = [];
  update({ kind: "remove", agentId: "a" });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(requests.length, 2, "the host names the removed agent agentId, not id");
  assert.deepEqual(store.getSnapshot().permissions, []);
});

test("a permission signal during an in-flight scan queues a fresh approval recheck", async t => {
  const approval = { agentId: "a", workspaceId: "w1", since: null, toolName: null, title: "Run" };
  const requests = [];
  let release;
  let changed;
  const { store, timers } = createStore({
    async request(input) {
      requests.push(input);
      if (requests.length === 1) return new Promise(resolve => { release = resolve; });
      return { ...RESULT([]), permissions: [], directoryPartial: true, approvalCheckedConversations: ["a"] };
    },
    subscribeApprovalChanges(listener) { changed = listener; return () => {}; },
  });
  t.after(store.stop);
  const started = store.start();
  await new Promise(setImmediate);
  changed();
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  release({ ...RESULT([]), permissions: [approval] });
  await started;
  await store.idle();
  assert.deepEqual(requests, [undefined, { fresh: true, knownApprovalIds: ["a"] }]);
  const snapshot = store.getSnapshot();
  assert.deepEqual(snapshot.permissions, []);
  assert.equal(badges.countUnansweredQuestions(snapshot.rows, snapshot.workspaces, snapshot.permissions).total, 0);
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

// ---------------------------------------------------------------------------
// Partial answers keep the rows they could not check.
// ---------------------------------------------------------------------------

const PARTIAL_ROW = (agentId, questionCount = 2) => ({
  agentId,
  title: agentId,
  askedAt: 1_000,
  questionCount,
  firstQuestionTitle: "Question",
});

const ANSWER = (rows, extras = {}) => ({
  rows,
  unchecked: [],
  checkedConversations: rows.map(row => row.agentId),
  directoryPartial: false,
  unsupported: false,
  readMs: 0,
  ...extras,
});

test("a partial answer keeps the rows of conversations it did not check and drops only checked-empty ones", async () => {
  const answers = [
    ANSWER([PARTIAL_ROW("a"), PARTIAL_ROW("b")]),
    // a was read and has no waiting reply, b was not checked at all.
    ANSWER([], { unchecked: [{ agentId: "b", title: "b" }], checkedConversations: ["a"] }),
    // the directory itself was short: nothing was checked, both rows keep their last answer.
    ANSWER([], { checkedConversations: [], directoryPartial: true }),
    // b is read now and has no waiting reply.
    ANSWER([], { checkedConversations: ["b"] }),
  ];
  let index = 0;
  const { store } = createStore({
    request: async () => answers[Math.min(index++, answers.length - 1)],
  });
  await store.start();
  assert.deepEqual(store.getSnapshot().rows.map(row => row.agentId), ["a", "b"]);
  assert.equal(store.getSnapshot().stale, false);

  await store.refresh();
  assert.deepEqual(store.getSnapshot().rows.map(row => row.agentId), ["b"],
    "only the conversation read successfully lost its row");
  assert.deepEqual(store.getSnapshot().unchecked.map(row => row.agentId), ["b"]);
  assert.equal(store.getSnapshot().stale, true, "a partial answer is marked stale");

  await store.refresh();
  assert.deepEqual(store.getSnapshot().rows.map(row => row.agentId), ["b"],
    "a partial directory never deletes a row");
  assert.equal(store.getSnapshot().directoryPartial, true);
  assert.equal(store.getSnapshot().stale, true);

  await store.refresh();
  assert.deepEqual(store.getSnapshot().rows, [], "a checked-empty conversation is removed");
  assert.equal(store.getSnapshot().stale, false);
  store.stop();
});

test("a partial answer never zeroes the previous count", async () => {
  const answers = [
    ANSWER([PARTIAL_ROW("a"), PARTIAL_ROW("b", 3)]),
    ANSWER([], { unchecked: [{ agentId: "a", title: "a" }, { agentId: "b", title: "b" }], checkedConversations: [] }),
  ];
  let index = 0;
  const { store } = createStore({
    request: async () => answers[Math.min(index++, answers.length - 1)],
    agents: { list: async () => ({ entries: [{ agent: { id: "a", workspaceId: "w1" } }, { agent: { id: "b", workspaceId: "w1" } }] }) },
  });
  await store.start();
  const before = badges.countUnansweredQuestions(store.getSnapshot().rows, store.getSnapshot().workspaces);
  assert.equal(before.total, 2);
  await store.refresh();
  const after = badges.countUnansweredQuestions(store.getSnapshot().rows, store.getSnapshot().workspaces);
  assert.equal(after.total, 2, "the badge keeps the conversations it could not check");
  assert.equal(after.byWorkspace.get("w1"), 2);
  store.stop();
});

test("a scoped recheck updates shared counts without clearing approvals or the full directory warning", async t => {
  const permissions = [{ agentId: "approval", workspaceId: "w1" }];
  const calls = [];
  const answers = [
    ANSWER([ROW("keep"), ROW("cleared")], {
      unchecked: [{ agentId: "cleared", title: "Cleared" }, { agentId: "new", title: "New" }, { agentId: "missing", title: "Missing" }],
      permissions, directoryPartial: true,
    }),
    ANSWER([ROW("new", 5), ROW("unrelated")], {
      checkedConversations: ["new", "cleared", "unrelated"],
      listedConversations: ["new", "cleared", "unrelated"],
      directoryPartial: true,
    }),
    new Error("recheck failed"),
    ANSWER([], { listedConversations: [] }),
  ];
  let listings = 0;
  const { store } = createStore({
    request: async input => {
      calls.push(input);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer;
    },
    agents: { list: async () => {
      listings += 1;
      return { entries: ["keep", "new", "cleared"].map(id => ({ agent: { id, workspaceId: "w1" } })) };
    } },
  });
  t.after(store.stop);
  await store.start();
  await store.recheckUnchecked(["cleared", "new", "missing", "keep"]);
  const updated = store.getSnapshot();
  assert.deepEqual(updated.rows.map(row => row.agentId), ["keep", "new"]);
  assert.deepEqual(updated.unchecked.map(row => row.agentId), ["missing"], "omission from a partial retry cannot clear a target");
  assert.deepEqual(updated.permissions, permissions);
  assert.equal(updated.directoryPartial, true);
  assert.equal(badges.countUnansweredQuestions(updated.rows, updated.workspaces, updated.permissions).byWorkspace.get("w1"), 3);

  await store.recheckUnchecked(["missing", "keep"]);
  assert.deepEqual(store.getSnapshot().rows, updated.rows);
  assert.deepEqual(store.getSnapshot().unchecked, updated.unchecked);
  assert.equal(store.getSnapshot().stale, true);
  await store.recheckUnchecked(["missing"]);
  assert.deepEqual(store.getSnapshot().unchecked, [], "a complete retry can rule out an omitted target");
  assert.equal(store.getSnapshot().directoryPartial, true, "a good subset does not settle the full directory");
  await store.recheckUnchecked(["keep", "missing"]);

  assert.deepEqual(calls, [
    undefined,
    { recheckAgentIds: ["cleared", "new", "missing"] },
    { recheckAgentIds: ["missing"] },
    { recheckAgentIds: ["missing"] },
  ]);
  assert.equal(listings, 1, "the client does not remap the agent directory for a targeted recheck");
});

test("a recheck requested during a poll retries only the clicked IDs still unchecked after that poll", async t => {
  const calls = [];
  let finishPoll;
  const poll = new Promise(resolve => { finishPoll = resolve; });
  const { store } = createStore({
    request: async input => {
      calls.push(input);
      if (calls.length === 1) return ANSWER([], {
        unchecked: [{ agentId: "a", title: "A" }, { agentId: "b", title: "B" }],
      });
      if (calls.length === 2) return poll;
      return ANSWER([ROW("b")], { listedConversations: ["b"] });
    },
  });
  t.after(store.stop);
  await store.start();
  const pendingPoll = store.refresh();
  const pendingRetry = store.recheckUnchecked(["a", "b"]);
  finishPoll(ANSWER([], {
    checkedConversations: ["a"],
    unchecked: [{ agentId: "b", title: "B" }, { agentId: "c", title: "C" }],
  }));
  await Promise.all([pendingPoll, pendingRetry]);
  assert.deepEqual(calls, [undefined, undefined, { recheckAgentIds: ["b"] }]);
  assert.deepEqual(store.getSnapshot().unchecked.map(row => row.agentId), ["c"]);
  assert.deepEqual(store.getSnapshot().rows.map(row => row.agentId), ["b"]);
});

test("composer discovery does not mistake an in-flight recheck for a full scan", async t => {
  const calls = [];
  let finishRecheck;
  const recheck = new Promise(resolve => { finishRecheck = resolve; });
  const { store } = createStore({
    request: async input => {
      calls.push(input);
      if (calls.length === 1) return ANSWER([], { unchecked: [{ agentId: "slow", title: "Slow" }] });
      if (input?.recheckAgentIds) return recheck;
      return ANSWER([ROW("child")]);
    },
  });
  t.after(store.stop);
  await store.start();
  const pendingRetry = store.recheckUnchecked(["slow"]);
  const discovery = store.discoverChildren();
  finishRecheck(ANSWER([], { checkedConversations: ["slow"] }));
  await Promise.all([pendingRetry, discovery]);
  assert.deepEqual(calls, [undefined, { recheckAgentIds: ["slow"] }, { fresh: true }]);
  assert.deepEqual(store.getSnapshot().rows.map(row => row.agentId), ["child"]);
});

// ---------------------------------------------------------------------------
// A hidden page does not scan on a turn end, and catches up when visible.
// ---------------------------------------------------------------------------

test("a turn ending while the page is hidden waits instead of scanning, then scans once when visible", async () => {
  let requests = 0;
  let visible = false;
  const visibility = new Set();
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      requests += 1;
      seen.push(options);
      return RESULT([]);
    },
    agents: {
      list: async () => ({ entries: [{ agent: { id: "a", workspaceId: "w1", status: "running" } }] }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
    isDocumentVisible: () => visible,
    subscribeVisibility(listener) {
      visibility.add(listener);
      return () => visibility.delete(listener);
    },
  });
  await store.start();
  assert.equal(requests, 1);
  handler({ kind: "upsert", agent: { id: "a", status: "idle" } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(requests, 1, "a hidden page must not scan when a turn ends");

  visible = true;
  for (const listener of visibility) listener();
  await store.idle();
  assert.equal(requests, 2, "the deferred turn-end scan runs once when the page is visible");
  assert.deepEqual(seen[1], { fresh: true }, "the catch-up scan re-lists the directory");
  store.stop();
});

test("a visible turn end scans with a fresh directory", async () => {
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT([]);
    },
    agents: {
      list: async () => ({ entries: [{ agent: { id: "a", workspaceId: "w1", status: "running" } }] }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();
  handler({ kind: "upsert", agent: { id: "a", status: "idle" } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 2);
  assert.equal(seen[1].fresh, true);
  store.stop();
});

test("a foreground child turn end spends a scan even when the reply carries only its label", async () => {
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
          { agent: { id: "parent", workspaceId: "w1", status: "running" } },
          // The real directory carries no `background: false`; the parent label is all it has.
          { agent: { id: "child", workspaceId: "w1", status: "running", labels: { "paseo.parent-agent-id": "parent" } } },
          { agent: { id: "bg", workspaceId: "w1", status: "running", background: true } },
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
  handler({ kind: "upsert", agent: { id: "bg", status: "idle", background: true } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(requests, 1, "a background helper's turn adds no scan");
  handler({ kind: "upsert", agent: { id: "child", status: "idle", labels: { "paseo.parent-agent-id": "parent" } } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(requests, 2, "a foreground child can put a new question in the parent workspace");
  store.stop();
});

test("a short directory answer merges the workspace map instead of replacing it", async () => {
  let requests = 0;
  const lists = [
    [{ agent: { id: "a", workspaceId: "w1" } }],
    [{ agent: { id: "b", workspaceId: "w2" } }],
  ];
  let listIndex = 0;
  const { store } = createStore({
    request: async () => {
      requests += 1;
      return ANSWER([PARTIAL_ROW("a")]);
    },
    agents: {
      list: async () => ({ entries: lists[Math.min(listIndex++, lists.length - 1)] }),
    },
  });
  await store.start();
  assert.equal(requests, 1);
  assert.equal(store.getSnapshot().workspaces.get("a"), "w1");
  await store.refresh();
  assert.equal(store.getSnapshot().workspaces.get("a"), "w1", "a later short page keeps the old mapping");
  assert.equal(store.getSnapshot().workspaces.get("b"), "w2");
  store.stop();
});

// ---------------------------------------------------------------------------
// A complete answer names the candidate window; a row whose conversation left it
// (archived, deleted, or older than seven days) does not survive.
// ---------------------------------------------------------------------------

test("a complete answer drops a row whose conversation has left the directory", () => {
  const previous = [PARTIAL_ROW("archived-a")];
  const merged = badges.mergeUnansweredAnswer(previous, ANSWER([], {
    checkedConversations: [],
    listedConversations: [],
  }));
  assert.deepEqual(merged.rows, []);
  assert.equal(merged.stale, false, "a complete answer is not stale");
});

test("a short directory keeps a row it cannot prove has left", () => {
  const previous = [PARTIAL_ROW("archived-a")];
  const merged = badges.mergeUnansweredAnswer(previous, ANSWER([], {
    checkedConversations: [],
    listedConversations: [],
    directoryPartial: true,
  }));
  assert.deepEqual(merged.rows.map(row => row.agentId), ["archived-a"]);
  assert.equal(merged.stale, true);
});

test("a daemon without a listed set keeps the previous row", () => {
  const previous = [PARTIAL_ROW("archived-a")];
  const merged = badges.mergeUnansweredAnswer(previous, ANSWER([], { checkedConversations: [] }));
  assert.deepEqual(merged.rows.map(row => row.agentId), ["archived-a"]);
});

test("a listed but unread conversation keeps its row and stays unchecked", () => {
  const previous = [PARTIAL_ROW("b")];
  const merged = badges.mergeUnansweredAnswer(previous, ANSWER([], {
    unchecked: [{ agentId: "b", title: "b" }],
    checkedConversations: [],
    listedConversations: ["b"],
  }));
  assert.deepEqual(merged.rows.map(row => row.agentId), ["b"]);
  assert.equal(merged.stale, true);
});

// ---------------------------------------------------------------------------
// The scan loop follows the surfaces that show it, not only the sidebar switch.
// ---------------------------------------------------------------------------

test("the list keeps the store scanning while the sidebar switch is off", async () => {
  let requests = 0;
  let enabled = false;
  const { store, timers } = createStore({
    request: async () => {
      requests += 1;
      return RESULT([ROW("a", 1)]);
    },
    isEnabled: () => enabled,
  });
  await store.start();
  assert.equal(requests, 0, "with nothing shown the switch still pauses the scan");
  const release = store.retain();
  await store.idle();
  assert.equal(requests, 1, "a visible unanswered list scans with the switch off");
  timers.advance(60_000);
  await store.idle();
  assert.equal(requests, 2, "the interval keeps running while the list is open");
  release();
  timers.advance(60_000);
  await store.idle();
  assert.equal(requests, 2, "with no list and the switch off the scan stops");
  store.stop();
});

test("turning the switch on after a pause clears frozen rows before the catch-up answer", async () => {
  let enabled = true;
  let requests = 0;
  let gated = false;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const switches = new Set();
  const { store } = createStore({
    request: async () => {
      requests += 1;
      if (gated) await gate;
      return RESULT([ROW("a", 1)]);
    },
    isEnabled: () => enabled,
    subscribeEnabled(listener) {
      switches.add(listener);
      return () => switches.delete(listener);
    },
  });
  await store.start();
  assert.equal(store.getSnapshot().rows.length, 1);
  enabled = false;
  for (const listener of switches) listener();
  assert.equal(store.getSnapshot().rows.length, 1, "a paused store keeps its last rows for the hidden counts");
  gated = true;
  enabled = true;
  for (const listener of switches) listener();
  assert.equal(store.getSnapshot().rows.length, 0, "a frozen count is not shown after the switch comes back");
  release();
  await store.idle();
  assert.equal(store.getSnapshot().rows.length, 1, "the catch-up answer fills the count");
  assert.equal(requests, 2);
  store.stop();
});

test("a visible minute re-reads the settings so a switch written elsewhere hides the counts", async () => {
  let synced = 0;
  let enabled = true;
  const switches = new Set();
  const { store, timers } = createStore({
    request: async () => RESULT([ROW("a", 1)]),
    isEnabled: () => enabled,
    subscribeEnabled(listener) {
      switches.add(listener);
      return () => switches.delete(listener);
    },
    async syncPreferences() {
      synced += 1;
      enabled = false;
      for (const listener of switches) listener();
    },
  });
  await store.start();
  assert.equal(synced, 0, "no settings read on the ordinary scan");
  timers.advance(60_000);
  await new Promise(resolve => setImmediate(resolve));
  await store.idle();
  assert.equal(synced, 1, "the visible minute picks up a switch written by another window");
  timers.advance(60_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(synced, 1, "a paused store stops re-reading the settings");
  store.stop();
});

test("an answer older than the last one is ignored", async () => {
  const answers = [
    { ...RESULT([ROW("a")]), generatedAt: 2_000 },
    { ...RESULT([ROW("b")]), generatedAt: 1_000 },
    { ...RESULT([ROW("c")]), generatedAt: 3_000 },
  ];
  let index = 0;
  const { store } = createStore({
    request: async () => answers[Math.min(index++, answers.length - 1)],
  });
  await store.start();
  assert.deepEqual(store.getSnapshot().rows.map(row => row.agentId), ["a"]);
  await store.refresh();
  assert.deepEqual(store.getSnapshot().rows.map(row => row.agentId), ["a"],
    "a cached answer from before the last one must not bring a row back");
  await store.refresh();
  assert.deepEqual(store.getSnapshot().rows.map(row => row.agentId), ["c"]);
  store.stop();
});

// ---------------------------------------------------------------------------
// An archive-state flip on the agent stream rescans at once, so a conversation
// restored on this page comes back without a reload.
// ---------------------------------------------------------------------------

test("unarchiving an agent rescans once and restores its row on the same page", async () => {
  let rows = [];
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT(rows);
    },
    agents: {
      list: async () => ({
        entries: [
          { agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: "2026-01-01T00:00:00.000Z" } },
          { agent: { id: "bg", workspaceId: "w1", status: "idle", background: true, archivedAt: "2026-01-01T00:00:00.000Z" } },
        ],
      }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();
  assert.equal(seen.length, 1);
  assert.deepEqual(store.getSnapshot().rows, []);

  // An ordinary update that keeps the agent archived spends no scan.
  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: "2026-01-02T00:00:00.000Z" } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 1, "still archived is not a change");

  // Same status, same page: clearing the archive mark alone brings the row back.
  rows = [ROW("a")];
  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } });
  assert.equal(seen.length, 1, "the rescan shares the turn-end delay");
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 2, "unarchiving spends exactly one rescan");
  assert.equal(seen[1].fresh, true, "the rescan re-lists the directory");
  assert.deepEqual(store.getSnapshot().rows.map(row => row.agentId), ["a"]);
  assert.equal(
    badges.countUnansweredQuestions(store.getSnapshot().rows, store.getSnapshot().workspaces, store.getSnapshot().permissions).total,
    1,
    "the count a badge would show is restored",
  );

  // Repeated updates that keep the agent unarchived do not rescan again.
  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } });
  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle" } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 2, "staying unarchived is not a change");

  // A background helper leaving the archive spends no scan either.
  handler({ kind: "upsert", agent: { id: "bg", workspaceId: "w1", status: "idle", background: true, archivedAt: null } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 2, "a background helper's archive state never scans");
  store.stop();
});

test("archiving an agent rescans once and drops its row on the same page", async () => {
  let rows = [ROW("a")];
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT(rows);
    },
    agents: {
      list: async () => ({
        entries: [{ agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } }],
      }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();
  assert.deepEqual(store.getSnapshot().rows.map(row => row.agentId), ["a"]);

  rows = [];
  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: "2026-01-01T00:00:00.000Z" } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 2, "archiving spends exactly one rescan");
  assert.equal(seen[1].fresh, true, "the rescan re-lists the directory");
  assert.deepEqual(store.getSnapshot().rows, [], "the archived conversation leaves the count at once");
  store.stop();
});

test("the host reports an archive as a removal, and the return rescans once", async () => {
  // The default directory subscription excludes archived agents: archiving
  // arrives as { kind: "remove" }, unarchiving as an upsert with a null stamp.
  let rows = [ROW("a")];
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT(rows);
    },
    agents: {
      list: async () => ({
        entries: [{ agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } }],
      }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();
  assert.deepEqual(store.getSnapshot().rows.map(row => row.agentId), ["a"]);
  assert.equal(seen.length, 1);

  // Archiving: a removal, which by itself spends no scan (the query refresh follows).
  rows = [];
  handler({ kind: "remove", agentId: "a" });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 1, "the removal alone spends no scan");

  // Unarchiving: the same id comes back with a null stamp.
  rows = [ROW("a")];
  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } });
  assert.equal(seen.length, 1, "the rescan shares the turn-end delay");
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 2, "the return spends exactly one rescan");
  assert.equal(seen[1].fresh, true, "the rescan re-lists the directory");
  assert.deepEqual(store.getSnapshot().rows.map(row => row.agentId), ["a"]);

  // A further ordinary update for the returned agent spends nothing.
  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 2, "staying returned spends no second scan");
  store.stop();
});

test("an unarchived agent first seen after the baseline spends one targeted recheck", async () => {
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT([ROW("a")]);
    },
    agents: {
      list: async () => ({ entries: [] }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();
  assert.equal(seen.length, 1);

  // A removal for an agent this store never listed, then an unarchived first
  // sight: a reloaded page has no baseline for it, so it asks about that one
  // conversation only.
  handler({ kind: "remove", agentId: "ghost" });
  handler({ kind: "upsert", agent: { id: "ghost", workspaceId: "w1", status: "idle", archivedAt: null } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 2, "the first unarchived sight spends one targeted recheck");
  assert.deepEqual(seen[1], { recheckAgentIds: ["ghost"], fresh: true });
  store.stop();
});

test("a background agent returning from a removal spends no rescan", async () => {
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT([]);
    },
    agents: {
      list: async () => ({
        entries: [{ agent: { id: "bg", workspaceId: "w1", status: "idle", background: true, archivedAt: null } }],
      }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();
  assert.equal(seen.length, 1);

  handler({ kind: "remove", agentId: "bg" });
  handler({ kind: "upsert", agent: { id: "bg", workspaceId: "w1", status: "idle", background: true, archivedAt: null } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 1, "a background helper's return never scans");
  store.stop();
});

test("the first unarchived sight spends one targeted recheck, and later flips still rescan", async () => {
  let rows = [];
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT(rows);
    },
    agents: {
      list: async () => ({ entries: [] }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();
  assert.equal(seen.length, 1);

  // First sight of an unarchived agent on a reloaded page: the listing had no
  // baseline for it, so ask about this conversation alone.
  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 2, "the first unarchived sight spends one targeted recheck");
  assert.deepEqual(seen[1], { recheckAgentIds: ["a"], fresh: true });

  rows = [ROW("a")];
  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: "2026-01-01T00:00:00.000Z" } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 3, "the flip after first sight does rescan");
  assert.equal(seen[2].fresh, true);
  assert.equal(seen[2].recheckAgentIds, undefined);
  store.stop();
});

test("an agent first seen archived on the stream rescans when unarchived", async () => {
  let rows = [];
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT(rows);
    },
    agents: {
      list: async () => ({ entries: [] }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();

  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: "2026-01-01T00:00:00.000Z" } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 1, "first sight archived is not a flip");

  rows = [ROW("a")];
  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 2, "leaving the archive rescans");
  assert.deepEqual(store.getSnapshot().rows.map(row => row.agentId), ["a"]);
  store.stop();
});

test("unarchiving while the page is hidden waits, then scans once when visible", async () => {
  let visible = false;
  let rows = [];
  let handler = null;
  const visibility = new Set();
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT(rows);
    },
    agents: {
      list: async () => ({
        entries: [{ agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: "2026-01-01T00:00:00.000Z" } }],
      }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
    isDocumentVisible: () => visible,
    subscribeVisibility(listener) {
      visibility.add(listener);
      return () => visibility.delete(listener);
    },
  });
  await store.start();
  assert.equal(seen.length, 1);

  rows = [ROW("a")];
  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 1, "a hidden page must not scan on an archive flip");

  visible = true;
  for (const listener of visibility) listener();
  await store.idle();
  assert.equal(seen.length, 2, "the deferred flip scan runs once when the page is visible");
  assert.equal(seen[1].fresh, true, "the catch-up scan re-lists the directory");
  assert.deepEqual(store.getSnapshot().rows.map(row => row.agentId), ["a"]);
  store.stop();
});

test("a directory read that lagged a flip does not resurrect it on the next update", async () => {
  let rows = [];
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT(rows);
    },
    agents: {
      // The listing keeps reporting the pre-flip archive state; the stream has moved on.
      list: async () => ({
        entries: [{ agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: "2026-01-01T00:00:00.000Z" } }],
      }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();
  assert.equal(seen.length, 1);

  rows = [ROW("a")];
  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 2, "leaving the archive rescans once");

  // The rescan's own directory read still says archived; the next ordinary update
  // must not read that lag as a second flip.
  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 2, "a lagging directory read spends no second scan");
  store.stop();
});

test("a reload then unarchive rechecks only that conversation at once", async () => {
  let rows = [];
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT(rows);
    },
    agents: {
      list: async () => ({ entries: [] }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();
  assert.equal(seen.length, 1);

  // A reloaded page never listed the archived conversation: it comes back as
  // the first sight of an unarchived agent and asks about it alone.
  rows = [ROW("a")];
  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } });
  assert.equal(seen.length, 1, "the recheck shares the turn-end delay");
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[1], { recheckAgentIds: ["a"], fresh: true });
  assert.ok(store.getSnapshot().rows.some(row => row.agentId === "a"));
  store.stop();
});

test("a burst of first-seen unarchived agents makes one targeted recheck", async () => {
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT([ROW("a"), ROW("b"), ROW("c")]);
    },
    agents: {
      list: async () => ({ entries: [] }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();
  assert.equal(seen.length, 1);

  for (const id of ["a", "b", "c"]) {
    handler({ kind: "upsert", agent: { id, workspaceId: "w1", status: "idle", archivedAt: null } });
  }
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 2, "one burst makes one request");
  assert.deepEqual(seen[1], { recheckAgentIds: ["a", "b", "c"], fresh: true });
  assert.ok(seen.slice(1).every(options => Array.isArray(options?.recheckAgentIds)),
    "the burst must not fall back to a full scan");
  store.stop();
});

test("an agent the baseline listing already has spends no recheck", async () => {
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT([]);
    },
    agents: {
      list: async () => ({
        entries: [{ agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } }],
      }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();
  assert.equal(seen.length, 1);

  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 1, "the baseline listing already established this conversation");
  store.stop();
});

test("an upsert without an archivedAt stamp spends no recheck", async () => {
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT([]);
    },
    agents: {
      list: async () => ({ entries: [] }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();
  assert.equal(seen.length, 1);

  handler({ kind: "upsert", agent: { id: "ghost", workspaceId: "w1", status: "idle" } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 1, "a payload with no archive stamp says nothing about an unarchive");
  store.stop();
});

test("a background helper first seen unarchived spends no recheck", async () => {
  let handler = null;
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT([]);
    },
    agents: {
      list: async () => ({ entries: [] }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
  });
  await store.start();
  assert.equal(seen.length, 1);

  handler({ kind: "upsert", agent: { id: "bg", workspaceId: "w1", status: "idle", background: true, archivedAt: null } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 1, "a helper's first sight never spends a recheck");
  store.stop();
});

test("an unarchive on a hidden page waits for the next visible scan", async () => {
  let visible = false;
  let handler = null;
  const visibility = new Set();
  const seen = [];
  const { store, timers } = createStore({
    request: async options => {
      seen.push(options);
      return RESULT([]);
    },
    agents: {
      list: async () => ({ entries: [] }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
    isDocumentVisible: () => visible,
    subscribeVisibility(listener) {
      visibility.add(listener);
      return () => visibility.delete(listener);
    },
  });
  await store.start();
  assert.equal(seen.length, 1);

  handler({ kind: "upsert", agent: { id: "a", workspaceId: "w1", status: "idle", archivedAt: null } });
  timers.advance(badges.UNANSWERED_BADGE_TURN_END_DELAY_MS);
  await store.idle();
  assert.equal(seen.length, 1, "a hidden page must not recheck");

  visible = true;
  for (const listener of visibility) listener();
  await store.idle();
  assert.equal(seen.length, 2, "the deferred scan runs once when the page is visible");
  assert.equal(seen[1].fresh, true);
  assert.equal(seen[1].recheckAgentIds, undefined, "the visible catch-up is the ordinary full scan");
  store.stop();
});
