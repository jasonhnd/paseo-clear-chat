const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const NOW = Date.UTC(2026, 0, 4, 12);
const FIRST = NOW - 600_000;
const SECOND = NOW - 500_000;
const NEWEST = NOW - 60_000;
const MINUTE = 60_000;
const reply = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";

const entry = (type, text, at) => ({ timestamp: new Date(at).toISOString(), item: { type, text } });
const assistant = (at, text = reply) => entry("assistant_message", text, at);
const page = (id, at, text = reply) => ({ agentId: id, agent: { id, status: "idle", lastUserMessageAt: null }, entries: [assistant(at, text)] });
const row = (agentId, askedAt, extra = {}) => ({
  agentId, title: `${agentId} conversation`, askedAt, questionCount: 1, firstQuestionTitle: "Which plan?", ...extra,
});
const turn = () => new Promise(setImmediate);
const accessDenied = () => Object.assign(new Error("Session is not authorized for plugin RPC clearChat.history.unanswered"), { code: "access_denied" });

/** A stand-in for the page's document that can flip its visibility and notify listeners. */
function fakeDocument(visibility = "visible") {
  const listeners = new Set();
  const document = {
    visibilityState: visibility,
    addEventListener(type, listener) { if (type === "visibilitychange") listeners.add(listener); },
    removeEventListener(type, listener) { if (type === "visibilitychange") listeners.delete(listener); },
  };
  return {
    document,
    listeners,
    show(next) {
      document.visibilityState = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

function enableClock(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: NOW });
}

function fixture(t, options = {}) {
  const state = {
    rows: options.rows ?? [row("amber", FIRST), row("blue", SECOND)],
    pages: new Map([["amber", page("amber", FIRST)], ["blue", page("blue", SECOND)]]),
    failure: false,
    denied: false,
    directoryPartial: false,
    unchecked: options.queueUnchecked ?? [],
    holds: 0,
    pending: [],
  };
  const scans = [];
  const sends = [];
  const refs = [];
  const storeRequests = [];
  const screen = options.document ?? fakeDocument(options.visibility ?? "visible");
  const agents = {
    ref(ref) {
      const id = ref.id;
      refs.push(ref);
      return {
        id,
        timeline: { async refetch() { const value = state.pages.get(id); return typeof value === "function" ? value() : value; } },
        current: () => undefined,
        subscribe: () => () => {},
        async send(text) {
          sends.push([id, text]);
          await options.onSend?.(id, text);
        },
      };
    },
  };
  const h = createToolHarness(options.platform ?? "ios", {
    locale: "en",
    width: 1280,
    height: 900,
    globals: { document: screen.document },
    paseo: { agents },
    historyRpc: {
      async unanswered(input) {
        scans.push(input);
        if (state.holds > 0) {
          state.holds -= 1;
          await new Promise((resolve, reject) => { state.pending.push({ resolve, reject }); });
        }
        if (state.denied) throw accessDenied();
        if (state.failure) throw new Error("offline");
        return queuePayload();
      },
    },
    preferences: { sendHold: options.hold ?? false, textScale: 1 },
  });
  const session = h.load("client/option-session.ts");
  const badges = h.load("client/unanswered-badges.ts");
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  session.setOptionSender(() => assert.fail("the queue must not use the focused composer's sender"));
  t.after(() => { h.unmount(); session.abortSendHolds(); h.dispose(); });
  const props = {
    theme: { colors: {} },
    layout: { compact: options.compact ?? false, platform: options.platform ?? "ios" },
    host: { id: "host" }, params: {}, navigation: undefined,
  };
  const draw = () => h.draw({ type: Screen, props });
  const all = (id, root = draw()) => h.nodes(root, node => node.props.testID === id);
  const one = (id, root) => all(id, root)[0];
  const press = id => {
    const node = one(id);
    assert.ok(node, id);
    assert.equal(Boolean(node.props.disabled), false, id);
    node.props.onPress();
  };
  async function settle() {
    for (let i = 0; i < 6; i++) { draw(); await turn(); }
    return draw();
  }
  const listRows = () => all("answer-queue-row");
  const rowTitles = () => listRows().map(item => h.text(item).split("\n")[0]);
  const pick = index => listRows()[index].props.onPress();
  const text = id => h.text(one(id));
  function queuePayload() {
    const ids = state.rows.map(item => item.agentId);
    return {
      rows: state.rows,
      unchecked: state.unchecked,
      checkedConversations: ids,
      listedConversations: ids,
      directoryPartial: state.directoryPartial,
    };
  }
  const storeState = {
    rows: options.storeRows ?? options.rows ?? [row("amber", FIRST), row("blue", SECOND)],
    permissions: [],
    unchecked: [],
    enabled: options.enabled ?? true,
    directory: (options.directory ?? ["amber", "blue"]).map(id => ({ id, workspaceId: "w1", status: "idle", archivedAt: null })),
  };
  let agentListener = null;
  let storeStop = null;
  function startStore() {
    storeStop?.();
    storeStop = badges.startUnansweredBadges({
      request: async input => {
        storeRequests.push(input);
        const listed = storeState.directory.filter(item => !item.archivedAt).map(item => item.id);
        return {
          rows: storeState.rows,
          permissions: storeState.permissions,
          unchecked: storeState.unchecked,
          checkedConversations: listed,
          listedConversations: storeState.directory.map(item => item.id),
          directoryPartial: false, unsupported: false, readMs: 0,
        };
      },
      agents: {
        list: async () => ({ entries: storeState.directory.map(item => ({ agent: { ...item } })) }),
        subscribe(listener) { agentListener = listener; return () => { if (agentListener === listener) agentListener = null; }; },
      },
      isEnabled: () => storeState.enabled,
      subscribeEnabled: () => () => {},
    });
    return storeStop;
  }
  t.after(() => { storeStop?.(); storeStop = null; });
  const emitAgent = update => { assert.ok(agentListener, "the store subscribed to the agent stream"); agentListener(update); };
  const storeIdle = () => badges.activeUnansweredBadgeStore()?.idle() ?? Promise.resolve();
  function resolveHeld() {
    const held = state.pending.shift();
    assert.ok(held, "a scan is waiting");
    held.resolve(queuePayload());
  }
  return {
    h, state, storeState, scans, storeRequests, sends, refs, session, badges, screen, all, one, press, settle, draw,
    listRows, rowTitles, pick, text, startStore, emitAgent, storeIdle, resolveHeld,
  };
}

test("the shared store key follows questions, unchecked conversations and approvals only", () => {
  const h = createToolHarness("web", { mountClient: false });
  const { unansweredBadgeContentKey } = h.load("client/components/answer-queue-screen.tsx");
  const base = { rows: [row("amber", FIRST), row("blue", SECOND)], unchecked: [], permissions: [] };
  const same = { rows: base.rows.map(item => ({ ...item })), unchecked: [], permissions: [] };
  assert.equal(unansweredBadgeContentKey(same), unansweredBadgeContentKey(base), "a new object with the same content is not a change");
  assert.notEqual(unansweredBadgeContentKey({ ...base, rows: [row("amber", FIRST)] }), unansweredBadgeContentKey(base));
  assert.notEqual(unansweredBadgeContentKey({ ...base, rows: [row("amber", FIRST), row("blue", SECOND, { replyText: reply })] }),
    unansweredBadgeContentKey(base), "a new reply text is a new question");
  assert.notEqual(unansweredBadgeContentKey({ ...base, unchecked: [{ agentId: "amber", title: "amber conversation", workspaceId: "w1" }] }),
    unansweredBadgeContentKey(base));
  assert.notEqual(unansweredBadgeContentKey({ ...base, permissions: [{ agentId: "blue", workspaceId: "w1", title: null, toolName: "bash", since: 1 }] }),
    unansweredBadgeContentKey(base));
});

test("an unarchived conversation joins the open queue 800 ms after the host brings it back", async t => {
  enableClock(t);
  const q = fixture(t, { rows: [], storeRows: [], directory: ["amber"] });
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  assert.equal(q.scans.length, 1);
  assert.deepEqual(q.rowTitles(), []);

  // The host archives the conversation: a remove on the stream, an archived directory row.
  q.storeState.directory = [{ id: "amber", workspaceId: "w1", status: "idle", archivedAt: "2026-01-01T00:00:00.000Z" }];
  q.emitAgent({ kind: "remove", agentId: "amber" });
  t.mock.timers.tick(1_000);
  await q.settle();
  assert.equal(q.scans.length, 1, "an archived conversation asks the queue for nothing");

  // Unarchive: the same id comes back as an upsert with archivedAt null.
  const asked = row("amber", FIRST);
  q.storeState.directory = [{ id: "amber", workspaceId: "w1", status: "idle", archivedAt: null }];
  q.storeState.rows = [asked];
  q.state.rows = [asked];
  q.emitAgent({ kind: "upsert", agent: { id: "amber", workspaceId: "w1", status: "idle", archivedAt: null } });
  await q.settle();
  assert.equal(q.scans.length, 1, "the store coalesces for 400 ms before its own scan");
  t.mock.timers.tick(399);
  await q.settle();
  assert.equal(q.scans.length, 1, "the store still coalesces");
  t.mock.timers.tick(1);
  await q.settle();
  await q.storeIdle();
  await q.settle();
  assert.equal(q.scans.length, 1, "the store answer alone does not scan: the queue waits its own 400 ms");
  t.mock.timers.tick(399);
  await q.settle();
  assert.equal(q.scans.length, 1);
  t.mock.timers.tick(1);
  const after = await q.settle();
  assert.equal(q.scans.length, 2, "the change-triggered scan starts 800 ms after the unarchive");
  assert.deepEqual(q.rowTitles(), ["amber conversation"]);
  assert.ok(q.one("answer-queue-active", after));
});

test("a new question reaches the open queue 800 ms after its turn ends", async t => {
  enableClock(t);
  const q = fixture(t, { rows: [row("amber", FIRST)], storeRows: [row("amber", FIRST)] });
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  assert.equal(q.scans.length, 1);
  assert.deepEqual(q.rowTitles(), ["amber conversation"]);

  const asked = row("blue", NEWEST);
  q.storeState.rows = [row("amber", FIRST), asked];
  q.state.rows = [row("amber", FIRST), asked];
  q.state.pages.set("blue", page("blue", NEWEST));
  q.emitAgent({ kind: "upsert", agent: { id: "blue", workspaceId: "w1", status: "running", archivedAt: null } });
  await q.settle();
  assert.equal(q.scans.length, 1);
  q.emitAgent({ kind: "upsert", agent: { id: "blue", workspaceId: "w1", status: "idle", archivedAt: null } });
  await q.settle();
  t.mock.timers.tick(400);
  await q.settle();
  await q.storeIdle();
  await q.settle();
  assert.equal(q.scans.length, 1);
  t.mock.timers.tick(400);
  const after = await q.settle();
  assert.equal(q.scans.length, 2, "the queue scans 800 ms after the turn end");
  assert.deepEqual(q.rowTitles(), ["amber conversation", "blue conversation"]);
  assert.equal(q.all("answer-queue-new-dot", after).length, 1, "the new row is marked new");
});

test("a question answered elsewhere leaves the open queue 800 ms after its turn ends", async t => {
  enableClock(t);
  const q = fixture(t);
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  q.pick(1);
  await q.settle();
  assert.match(q.text("option-send"), /blue conversation/i);

  q.storeState.rows = [row("blue", SECOND)];
  q.state.rows = [row("blue", SECOND)];
  q.emitAgent({ kind: "upsert", agent: { id: "amber", workspaceId: "w1", status: "running", archivedAt: null } });
  await q.settle();
  q.emitAgent({ kind: "upsert", agent: { id: "amber", workspaceId: "w1", status: "idle", archivedAt: null } });
  await q.settle();
  t.mock.timers.tick(400);
  await q.settle();
  await q.storeIdle();
  await q.settle();
  assert.equal(q.scans.length, 1);
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 2, "the queue scans 800 ms after the turn end");
  assert.deepEqual(q.rowTitles(), ["blue conversation"]);
  assert.match(q.text("option-send"), /blue conversation/i, "the card being answered stays");
});

test("a new snapshot with the same content does not scan, while an unchecked or approval change does", async t => {
  enableClock(t);
  const q = fixture(t);
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  assert.equal(q.scans.length, 1);

  // A workspace remap replaces the snapshot object with the same questions and approvals.
  q.emitAgent({ kind: "upsert", agent: { id: "amber", workspaceId: "w2", status: "idle", archivedAt: null } });
  await q.settle();
  t.mock.timers.tick(2_000);
  await q.settle();
  assert.equal(q.scans.length, 1, "same content in a new snapshot is not a change");

  q.storeState.unchecked = [{ agentId: "blue", title: "blue conversation", workspaceId: "w1" }];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 2, "a new unchecked conversation asks for a scan");

  t.mock.timers.tick(1_000);
  q.storeState.unchecked = [];
  q.storeState.permissions = [{ agentId: "blue", workspaceId: "w1", title: "blue conversation", toolName: "bash", since: NOW - 1_000 }];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 3, "a new pending approval asks for a scan");
});

test("a burst of changes scans once and change-caused scans stay a second apart without looping", async t => {
  enableClock(t);
  const q = fixture(t);
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  assert.equal(q.scans.length, 1);

  q.pick(1);
  await q.settle();
  q.storeState.rows = [row("blue", SECOND)];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(100);
  q.storeState.rows = [row("blue", SECOND), row("green", NEWEST)];
  q.state.rows = [row("blue", SECOND), row("green", NEWEST)];
  q.state.pages.set("green", page("green", NEWEST));
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(399);
  await q.settle();
  assert.equal(q.scans.length, 1, "the second change restarts the wait");
  t.mock.timers.tick(1);
  await q.settle();
  assert.equal(q.scans.length, 2, "two quick changes share one scan");
  assert.deepEqual(q.rowTitles(), ["blue conversation", "green conversation"]);

  // A second change right after the first change-triggered scan waits for the one-second gap.
  q.storeState.rows = [row("amber", FIRST), row("blue", SECOND)];
  q.state.rows = [row("amber", FIRST), row("blue", SECOND)];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 2, "400 + 400 is under the one-second gap, so the scan waits");
  t.mock.timers.tick(599);
  await q.settle();
  assert.equal(q.scans.length, 2);
  t.mock.timers.tick(1);
  await q.settle();
  assert.equal(q.scans.length, 3, "the second change-caused scan starts a second after the first");
  assert.deepEqual(q.rowTitles(), ["amber conversation", "blue conversation"]);

  const storeCalls = q.storeRequests.length;
  t.mock.timers.tick(5_000);
  await q.settle();
  assert.equal(q.scans.length, 3, "a queue scan never causes another scan");
  assert.equal(q.storeRequests.length, storeCalls, "a queue scan never scans the shared store");
});

test("a change during a running scan leaves one follow-up scan, not a chain", async t => {
  enableClock(t);
  const q = fixture(t);
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  assert.equal(q.scans.length, 1);

  q.pick(1);
  await q.settle();
  q.state.holds = 1;
  q.storeState.rows = [row("blue", SECOND)];
  q.state.rows = [row("blue", SECOND)];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 2, "the change-triggered scan is in flight");

  q.storeState.rows = [row("amber", FIRST)];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(200);
  q.storeState.rows = [row("blue", SECOND)];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 2, "a request during the scan does not start another");
  t.mock.timers.tick(5_000);
  await q.settle();
  assert.equal(q.scans.length, 2, "the pending request is held, not stacked");

  q.resolveHeld();
  await q.settle();
  assert.equal(q.scans.length, 3, "the scan's end runs the one remembered follow-up");
  assert.deepEqual(q.rowTitles(), ["blue conversation"]);
  t.mock.timers.tick(5_000);
  await q.settle();
  assert.equal(q.scans.length, 3, "the follow-up does not start another scan");
});

test("a remembered follow-up sends nothing when the scan settles on a hidden page", async t => {
  enableClock(t);
  const q = fixture(t);
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  assert.equal(q.scans.length, 1);
  q.pick(1);
  await q.settle();

  q.state.holds = 1;
  q.storeState.rows = [row("blue", SECOND)];
  q.state.rows = [row("blue", SECOND)];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 2, "the first change-triggered scan is in flight");

  // A second change reaches its deadline while that scan is still running.
  q.storeState.rows = [row("blue", SECOND), row("green", NEWEST)];
  q.state.rows = [row("blue", SECOND), row("green", NEWEST)];
  q.state.pages.set("green", page("green", NEWEST));
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  t.mock.timers.tick(600);
  await q.settle();
  assert.equal(q.scans.length, 2, "the follow-up is remembered, not sent while the scan runs");

  q.screen.show("hidden");
  q.resolveHeld();
  await q.settle();
  assert.equal(q.scans.length, 2, "a hidden page sends no remembered follow-up");
  t.mock.timers.tick(5_000);
  await q.settle();
  assert.equal(q.scans.length, 2);
});

test("a remembered follow-up waits for the return, which scans once for both", async t => {
  enableClock(t);
  const q = fixture(t);
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  assert.equal(q.scans.length, 1);
  q.pick(1);
  await q.settle();

  q.state.holds = 1;
  q.storeState.rows = [row("blue", SECOND)];
  q.state.rows = [row("blue", SECOND)];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  q.storeState.rows = [row("blue", SECOND), row("green", NEWEST)];
  q.state.rows = [row("blue", SECOND), row("green", NEWEST)];
  q.state.pages.set("green", page("green", NEWEST));
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  t.mock.timers.tick(600);
  await q.settle();
  assert.equal(q.scans.length, 2, "the follow-up is remembered while the scan runs");

  q.screen.show("hidden");
  q.resolveHeld();
  await q.settle();
  assert.equal(q.scans.length, 2, "nothing is sent while hidden");

  q.screen.show("visible");
  await q.settle();
  assert.equal(q.scans.length, 3, "coming back scans once, covering the remembered follow-up");
  assert.deepEqual(q.rowTitles(), ["blue conversation", "green conversation"]);
  t.mock.timers.tick(5_000);
  await q.settle();
  assert.equal(q.scans.length, 3, "and does not scan a second time");
});

test("a refused scan sends no remembered follow-up and a later success clears the refusal", async t => {
  enableClock(t);
  const q = fixture(t);
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  assert.equal(q.scans.length, 1);
  q.pick(1);
  await q.settle();

  q.state.holds = 1;
  q.state.denied = true;
  q.storeState.rows = [row("blue", SECOND)];
  q.state.rows = [row("blue", SECOND)];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 2, "a scan is in flight");

  q.storeState.rows = [row("blue", SECOND), row("green", NEWEST)];
  q.state.rows = [row("blue", SECOND), row("green", NEWEST)];
  q.state.pages.set("green", page("green", NEWEST));
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  t.mock.timers.tick(600);
  await q.settle();
  assert.equal(q.scans.length, 2, "the follow-up is remembered while the scan runs");

  q.resolveHeld();
  await q.settle();
  assert.equal(q.scans.length, 2, "the refused scan sends no remembered follow-up");
  assert.ok(q.one("answer-queue-access-denied"));
  t.mock.timers.tick(5_000);
  await q.settle();
  assert.equal(q.scans.length, 2);

  q.state.denied = false;
  q.press("answer-queue-refresh");
  await q.settle();
  assert.equal(q.scans.length, 3, "the retry scans and succeeds");
  assert.equal(q.one("answer-queue-access-denied"), undefined);

  q.storeState.rows = [row("blue", SECOND)];
  q.state.rows = [row("blue", SECOND)];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 4, "a store change scans again after the refusal is cleared");
  assert.deepEqual(q.rowTitles(), ["blue conversation"]);
});

test("a refused coverage recheck is recorded before the next render", async t => {
  enableClock(t);
  const q = fixture(t, { rows: [], queueUnchecked: [{ agentId: "blue", title: "blue conversation", workspaceId: "w1" }] });
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  assert.equal(q.scans.length, 1);
  assert.ok(q.one("answer-queue-coverage-recheck"));

  q.state.denied = true;
  q.press("answer-queue-coverage-recheck");
  for (let i = 0; i < 6; i++) await turn();
  const afterRecheck = q.scans.length;
  assert.equal(afterRecheck, 2, "the recheck itself asked the host once");

  // No draw has happened since the refusal, so only a refusal recorded synchronously
  // can keep this store change from starting a scan.
  q.state.denied = false;
  q.storeState.rows = [row("amber", FIRST)];
  q.state.rows = [row("amber", FIRST)];
  q.state.pages.set("amber", page("amber", FIRST));
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  const after = await q.settle();
  assert.equal(q.scans.length, afterRecheck, "no scan is sent between the refusal and the next render");
  assert.ok(q.one("answer-queue-access-denied", after));
});

test("a change-triggered scan stays in the background and keeps the card and its choices", async t => {
  enableClock(t);
  const q = fixture(t);
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  q.press("option-row-B");
  await q.settle();
  assert.equal(q.one("option-row-B").props.accessibilityState.selected, true);

  q.state.holds = 1;
  q.storeState.rows = [row("amber", FIRST), row("blue", SECOND), row("green", NEWEST)];
  q.state.rows = [row("amber", FIRST), row("blue", SECOND), row("green", NEWEST)];
  q.state.pages.set("green", page("green", NEWEST));
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  const during = await q.settle();
  assert.equal(q.scans.length, 2, "the background scan is in flight");
  assert.equal(q.h.text(during).includes("Looking for questions…"), false, "a background scan shows no loading line");
  assert.equal(Boolean(q.one("answer-queue-refresh", during).props.disabled), false, "Refresh stays usable");
  assert.equal(q.one("option-row-B", during).props.accessibilityState.selected, true, "the chosen answer stays");
  assert.match(q.h.text(q.one("option-send", during)), /amber conversation/i, "the card being answered stays");
});

test("a background scan keeps the skipped order and the collapsed list", async t => {
  enableClock(t);
  const q = fixture(t);
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  q.press("answer-queue-skip");
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["blue conversation", "amber conversation"], "the skipped row waits at the tail");
  q.press("answer-queue-list-toggle");
  await q.settle();
  assert.equal(q.one("answer-queue-list"), undefined, "the list is collapsed");

  q.state.holds = 1;
  q.storeState.unchecked = [{ agentId: "amber", title: "amber conversation", workspaceId: "w1" }];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 2);
  assert.equal(q.one("answer-queue-list"), undefined, "the list stays collapsed during the scan");
  assert.equal(q.one("answer-queue-list-toggle").props.accessibilityState.expanded, false);

  q.resolveHeld();
  await q.settle();
  assert.equal(q.one("answer-queue-list"), undefined, "the list stays collapsed after the scan");
  assert.deepEqual(q.rowTitles(), [], "the list is still collapsed");
  q.press("answer-queue-list-toggle");
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["blue conversation", "amber conversation"], "the skipped order survived the scan");
  assert.ok(q.one("answer-queue-row-skipped"));
});

test("a change-triggered scan during the undo countdown leaves the held answer alone", async t => {
  enableClock(t);
  const q = fixture(t, { hold: true });
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [], "the answer is still in its undo window");

  q.storeState.rows = [row("amber", FIRST), row("blue", SECOND), row("green", NEWEST)];
  q.state.rows = [row("amber", FIRST), row("blue", SECOND), row("green", NEWEST)];
  q.state.pages.set("green", page("green", NEWEST));
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  const during = await q.settle();
  assert.equal(q.scans.length, 2, "the change-triggered scan ran");
  assert.ok(q.one("option-hold-undo", during), "the countdown survives the scan");
  assert.deepEqual(q.sends, [], "the scan sends nothing");
  t.mock.timers.tick(5_000);
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]], "the held answer still goes out once");
});

test("a question answered in the queue does not flash back from a change-triggered scan", async t => {
  enableClock(t);
  const q = fixture(t);
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]]);
  t.mock.timers.tick(1_500);
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["blue conversation"], "the sent row retired");

  // The host's shared data still lags behind the send; a scan returns the answered row.
  q.storeState.rows = [row("blue", SECOND)];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans[q.scans.length - 1].queue, true);
  assert.deepEqual(q.rowTitles(), ["blue conversation"], "the answered row does not come back");
  assert.match(q.text("option-send"), /blue conversation/i);
});

test("a hidden page follows no changes and scans once on return", async t => {
  enableClock(t);
  const q = fixture(t);
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  q.pick(1);
  await q.settle();
  assert.equal(q.scans.length, 1);

  q.screen.show("hidden");
  q.storeState.rows = [row("blue", SECOND)];
  q.state.rows = [row("blue", SECOND)];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(5_000);
  await q.settle();
  assert.equal(q.scans.length, 1, "a hidden page never scans for a store change");

  q.screen.show("visible");
  await q.settle();
  assert.equal(q.scans.length, 2, "coming back scans once");

  // A genuinely new change right after the return still scans: the return window only
  // absorbs the store answer that repeats what the return scan read.
  q.storeState.rows = [row("blue", SECOND), row("green", NEWEST)];
  q.state.rows = [row("blue", SECOND), row("green", NEWEST)];
  q.state.pages.set("green", page("green", NEWEST));
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 3, "a new change after the return scans");
  assert.deepEqual(q.rowTitles(), ["blue conversation", "green conversation"]);
  t.mock.timers.tick(5_000);
  await q.settle();
  assert.equal(q.scans.length, 3, "the change from before the return adds no second scan");

  // A change while hidden that the store only reads on return is covered by the return scan.
  q.screen.show("hidden");
  q.storeState.rows = [row("amber", FIRST), row("blue", SECOND)];
  q.state.rows = [row("amber", FIRST), row("blue", SECOND)];
  q.emitAgent({ kind: "upsert", agent: { id: "amber", workspaceId: "w1", status: "running", archivedAt: null } });
  q.emitAgent({ kind: "upsert", agent: { id: "amber", workspaceId: "w1", status: "idle", archivedAt: null } });
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 3, "the store waits for the page to come back");
  q.screen.show("visible");
  await q.settle();
  await q.storeIdle();
  t.mock.timers.tick(2_000);
  await q.settle();
  assert.equal(q.scans.length, 4, "one return scan covers the store answer that follows it");
  assert.deepEqual(q.rowTitles(), ["amber conversation", "blue conversation"]);
});

test("a refused queue sends nothing extra when the shared store changes", async t => {
  enableClock(t);
  const q = fixture(t);
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  assert.equal(q.scans.length, 1);

  q.state.denied = true;
  q.press("answer-queue-refresh");
  await q.settle();
  assert.equal(q.scans.length, 2);
  assert.ok(q.one("answer-queue-access-denied"));

  q.storeState.rows = [row("blue", SECOND)];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(5_000);
  await q.settle();
  assert.equal(q.scans.length, 2, "a refused queue sends no store-driven scan");
});

test("the open queue keeps the shared store scanning with the sidebar counts switched off", async t => {
  enableClock(t);
  const q = fixture(t, { enabled: false });
  q.startStore();
  await q.badges.unansweredBadgesReady();
  assert.equal(q.storeRequests.length, 0, "precondition: the store is paused while its counts are off");

  await q.settle();
  assert.equal(q.scans.length, 1);
  await q.storeIdle();
  await q.settle();
  assert.equal(q.storeRequests.length, 1, "the open queue holds the store, so it scans again");
  q.pick(1);
  await q.settle();
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 2, "the store answer reaches the queue");

  q.storeState.rows = [row("blue", SECOND)];
  q.state.rows = [row("blue", SECOND)];
  t.mock.timers.tick(MINUTE);
  await q.settle();
  assert.equal(q.storeRequests.length, 2, "the held store keeps its minute scan with the switch off");
  const before = q.scans.length;
  t.mock.timers.tick(400);
  await q.settle();
  assert.ok(q.scans.length > before, "the store's switch-off scan still reaches the queue");
  assert.deepEqual(q.rowTitles(), ["blue conversation"]);

  q.h.unmount();
  t.mock.timers.tick(2 * MINUTE);
  for (let i = 0; i < 6; i++) await turn();
  assert.equal(q.storeRequests.length, 2, "leaving the queue releases the store hold");
});

test("a store registered after the queue, or replacing it, is followed", async t => {
  enableClock(t);
  const q = fixture(t);
  await q.settle();
  assert.equal(q.scans.length, 1, "no store is registered yet");
  q.pick(1);
  await q.settle();

  q.storeState.rows = [row("amber", FIRST), row("blue", SECOND), row("green", NEWEST)];
  q.state.rows = [row("amber", FIRST), row("blue", SECOND), row("green", NEWEST)];
  q.state.pages.set("green", page("green", NEWEST));
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  assert.equal(q.scans.length, 1, "following a store that appears starts from what it holds");
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 2, "the late store's change reaches the queue");
  assert.deepEqual(q.rowTitles(), ["amber conversation", "blue conversation", "green conversation"]);

  q.storeState.rows = [row("blue", SECOND)];
  q.state.rows = [row("blue", SECOND)];
  q.startStore();
  await q.badges.unansweredBadgesReady();
  await q.settle();
  t.mock.timers.tick(400);
  await q.settle();
  assert.equal(q.scans.length, 2, "the replacement answer waits for the one-second gap");
  t.mock.timers.tick(600);
  await q.settle();
  assert.equal(q.scans.length, 3, "a replacement store is followed too");
  assert.deepEqual(q.rowTitles(), ["blue conversation"]);

  q.h.unmount();
  q.storeState.rows = [row("amber", FIRST)];
  await q.badges.activeUnansweredBadgeStore().refresh({ fresh: true });
  t.mock.timers.tick(5_000);
  for (let i = 0; i < 6; i++) await turn();
  assert.equal(q.scans.length, 3, "unmounting removes the subscription and its timers");
});
