const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const NOW = Date.UTC(2026, 0, 4, 12);
const A1 = NOW - 900_000;
const B1 = NOW - 600_000;
const A2 = NOW - 300_000;
const C1 = NOW - 200_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const reply = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";
const WS_A = "wks-a";
const WS_B = "wks-b";
const workspaces = new Map([
  [JSON.stringify(["host", WS_A]), { title: "Alpha" }],
  [JSON.stringify(["host", WS_B]), { title: "Beta" }],
]);

const entry = (type, text, at) => ({ timestamp: new Date(at).toISOString(), item: { type, text } });
const assistant = (at, text = reply) => entry("assistant_message", text, at);
const page = (id, at) => ({ agentId: id, agent: { id, status: "idle", lastUserMessageAt: null }, entries: [assistant(at)] });
const turn = () => new Promise(setImmediate);
const row = (agentId, askedAt, workspaceId, title = `${agentId} conversation`, extra = {}) => ({
  agentId, title, askedAt, questionCount: 1, firstQuestionTitle: "Which plan?",
  ...(workspaceId === undefined ? {} : { workspaceId }), ...extra,
});

function fixture(t, options = {}) {
  const state = {
    rows: options.rows ?? [row("a1", A1, WS_A, "Alpha talk"), row("b1", B1, WS_B, "Beta talk")],
    unchecked: options.unchecked ?? [],
    directoryPartial: options.directoryPartial ?? false,
    recheckRows: options.recheckRows ?? [],
    checkedExtra: options.checkedExtra ?? [],
    recheckFailure: false,
    failure: false,
    pages: new Map(),
  };
  for (const item of [...state.rows, ...state.recheckRows]) state.pages.set(item.agentId, page(item.agentId, item.askedAt));
  for (const [id, value] of Object.entries(options.pages ?? {})) state.pages.set(id, value);
  const scans = [];
  const sends = [];
  const reads = [];
  const agents = {
    ref(ref) {
      const id = ref.id;
      return {
        id,
        timeline: { async refetch() { reads.push(id); return state.pages.get(id); } },
        current: () => undefined,
        subscribe: () => () => {},
        async send(text) { sends.push([id, text]); },
      };
    },
  };
  const listedIds = () => [...state.rows.map(item => item.agentId), ...state.unchecked.map(item => item.agentId)];
  const h = createToolHarness(options.platform ?? "ios", {
    locale: "en",
    width: options.width ?? 1280,
    height: 900,
    workspaces,
    paseo: { agents },
    historyRpc: {
      async unanswered(input) {
        scans.push(input);
        if (state.failure) throw new Error("offline");
        const recheck = input?.queueRecheckAgentIds;
        if (recheck) {
          if (state.recheckFailure) throw new Error("offline");
          const ids = new Set(recheck);
          state.unchecked = state.unchecked.filter(item => !ids.has(item.agentId));
          state.rows = [...state.rows.filter(item => !ids.has(item.agentId)), ...state.recheckRows.filter(item => ids.has(item.agentId))];
          for (const item of state.recheckRows) state.pages.set(item.agentId, page(item.agentId, item.askedAt));
          return {
            rows: state.rows, unchecked: state.unchecked,
            checkedConversations: [...ids], listedConversations: [...ids],
            directoryPartial: state.directoryPartial,
          };
        }
        return {
          rows: state.rows, unchecked: state.unchecked,
          checkedConversations: [...state.rows.map(item => item.agentId), ...state.checkedExtra],
          listedConversations: listedIds(), directoryPartial: state.directoryPartial,
        };
      },
    },
    preferences: { sendHold: false, textScale: 1 },
  });
  const session = h.load("client/option-session.ts");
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
  const rowTitles = () => listRows().map(node => h.text(node).split("\n")[0]);
  const text = id => h.text(one(id));
  return { h, state, scans, sends, reads, session, one, all, press, settle, draw, listRows, rowTitles, text };
}

// The server's queue recheck contract.
const tsModules = createTsModules();
const rules = tsModules.load("shared/unanswered-questions.ts");
const serverModule = tsModules.load("server/unanswered-questions.ts");

const iso = at => new Date(at).toISOString();
let sequence = 0;
function timelineEntry(item, at) {
  sequence += 1;
  return { timestamp: iso(at), seqStart: sequence, item };
}
function assistantRow(text, at) { return timelineEntry({ type: "assistant_message", text }, at); }
function tail(entries) {
  return { entries, hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null, epoch: "epoch-1" };
}
function conversation(id, overrides = {}) {
  return {
    agent: {
      id, provider: "hermes", title: id,
      updatedAt: iso(NOW - MINUTE), lastUserMessageAt: iso(NOW - MINUTE),
      labels: {}, runtimeInfo: { sessionId: null }, status: "idle", ...overrides,
    },
    project: {},
  };
}
function unansweredHandler(options) {
  const handlers = new Map();
  const server = { handle(contract, handler) { handlers.set(contract.name, handler); } };
  assert.equal(serverModule.registerUnansweredQuestions(server, options), true);
  return handlers.get("history.unanswered");
}

test.beforeEach(() => serverModule.clearUnansweredCache());

test("the queue input accepts a workspace-scoped recheck alongside queue mode", () => {
  const input = rules.unansweredQuestionsInputSchema.parse({ queue: true, queueRecheckAgentIds: ["a2"] });
  assert.deepEqual(input.queueRecheckAgentIds, ["a2"]);
  assert.equal(input.queue, true);
});

test("a workspace recheck keeps queue scope and reads only the named conversations", async () => {
  const reads = [];
  const entries = [
    conversation("old", { workspaceId: WS_A, updatedAt: iso(NOW - 10 * DAY), lastUserMessageAt: iso(NOW - 10 * DAY) }),
    conversation("new", { workspaceId: WS_B }),
  ];
  const paseo = {
    agents: {
      async list() { return { entries, pageInfo: { hasMore: false } }; },
      ref(id) {
        return {
          timeline: {
            async refetch() {
              reads.push(id);
              return tail([assistantRow(reply, NOW - 9 * DAY)]);
            },
          },
        };
      },
    },
  };
  const handler = unansweredHandler({ now: () => NOW, cache: false });
  const answer = await handler({ queue: true, queueRecheckAgentIds: ["old"] }, { paseo });
  assert.deepEqual(reads, ["old"], "only the named conversation was read");
  assert.deepEqual(answer.rows.map(item => item.agentId), ["old"], "an old conversation still counts in queue mode");
  assert.deepEqual(answer.listedConversations, ["old"], "the listing is scoped to the request");
});

test("an unchecked conversation keeps the workspace it was listed in", async () => {
  const paseo = {
    agents: {
      async list() { return { entries: [conversation("a", { workspaceId: WS_A })], pageInfo: { hasMore: false } }; },
      ref() {
        return { timeline: { async refetch() { throw new Error("read failed"); } } };
      },
    },
  };
  const handler = unansweredHandler({ now: () => NOW, cache: false });
  const answer = await handler({ queue: true, queueRecheckAgentIds: ["a"] }, { paseo });
  assert.deepEqual(answer.unchecked, [{ agentId: "a", title: "a", workspaceId: WS_A }]);
});

test("a workspace coverage line names the unread count and rechecks only that workspace", async t => {
  const q = fixture(t, {
    unchecked: [{ agentId: "a2", title: "Settle talk", workspaceId: WS_A }],
    recheckRows: [row("a2", A2, WS_A, "Settle talk")],
  });
  await q.settle();
  q.press("answer-queue-filter-workspace-wks-a");
  await q.settle();
  assert.match(q.text("answer-queue-coverage-summary"), /Alpha/);
  assert.match(q.text("answer-queue-coverage-summary"), /1 listed conversation/);
  q.press("answer-queue-coverage-toggle");
  await q.settle();
  assert.deepEqual(q.all("answer-queue-coverage-name").map(node => q.h.text(node)), ["Settle talk"]);
  q.press("answer-queue-coverage-recheck");
  await q.settle();
  await q.settle();
  assert.deepEqual(q.scans.at(-1), { fresh: true, queue: true, queueRecheckAgentIds: ["a2"] });
  assert.deepEqual(q.rowTitles(), ["Alpha talk", "Settle talk"], "the new row joins its workspace");
  assert.equal(q.one("answer-queue-coverage"), undefined, "the coverage line clears once the group is read");
  assert.match(q.h.text(q.one("option-send")), /Alpha talk/, "the current card did not move");
});

test("a failed recheck keeps the unread list and can be retried", async t => {
  const q = fixture(t, {
    unchecked: [{ agentId: "a2", title: "Settle talk", workspaceId: WS_A }],
    recheckRows: [row("a2", A2, WS_A, "Settle talk")],
  });
  q.state.recheckFailure = true;
  await q.settle();
  q.press("answer-queue-filter-workspace-wks-a");
  await q.settle();
  q.press("answer-queue-coverage-recheck");
  await q.settle();
  assert.ok(q.one("answer-queue-coverage-failed"));
  assert.deepEqual(q.rowTitles(), ["Alpha talk"], "a failed recheck changes nothing");
  assert.match(q.text("answer-queue-coverage-summary"), /1 listed conversation/);
  q.state.recheckFailure = false;
  q.press("answer-queue-coverage-recheck");
  await q.settle();
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["Alpha talk", "Settle talk"]);
  assert.equal(q.one("answer-queue-coverage-failed"), undefined);
});

test("a partial directory keeps the incomplete notice after a scoped recheck", async t => {
  const q = fixture(t, {
    directoryPartial: true,
    unchecked: [{ agentId: "a2", title: "Settle talk", workspaceId: WS_A }],
    recheckRows: [row("a2", A2, WS_A, "Settle talk")],
  });
  await q.settle();
  q.press("answer-queue-filter-workspace-wks-a");
  await q.settle();
  assert.ok(q.one("answer-queue-coverage-incomplete"));
  q.press("answer-queue-coverage-recheck");
  await q.settle();
  await q.settle();
  assert.ok(q.one("answer-queue-coverage-incomplete"), "a subset cannot establish a complete directory");
  assert.equal(q.one("answer-queue-coverage-recheck"), undefined, "there is nothing left to recheck");
});

test("an unread conversation without a workspace is named as unknown and never rechecked", async t => {
  const q = fixture(t, { unchecked: [{ agentId: "u1", title: "Mystery" }] });
  await q.settle();
  assert.ok(q.one("answer-queue-coverage-unknown"));
  assert.match(q.text("answer-queue-coverage-unknown"), /1 unread conversation/);
  assert.equal(q.one("answer-queue-coverage-recheck"), undefined);
});

test("a workspace with only an unread conversation does not claim to be empty", async t => {
  const q = fixture(t, {
    rows: [row("b1", B1, WS_B, "Beta talk")],
    unchecked: [{ agentId: "a2", title: "Settle talk", workspaceId: WS_A }],
  });
  await q.settle();
  q.press("answer-queue-filter-workspace-wks-a");
  await q.settle();
  assert.ok(q.one("answer-queue-workspace-unread"));
  assert.equal(q.one("answer-queue-workspace-empty"), undefined);
  q.press("answer-queue-coverage-recheck");
  await q.settle();
  await q.settle();
  assert.ok(q.one("answer-queue-workspace-empty"), "only a complete, checked group says it is empty");
  assert.equal(q.one("answer-queue-workspace-unread"), undefined);
});

test("a conversation the real scan could not place is unknown and cannot be rechecked", async t => {
  // The listing names no workspace and the read fails: the server's own answer is the input.
  const paseo = {
    agents: {
      async list() { return { entries: [conversation("u1")], pageInfo: { hasMore: false } }; },
      ref() { return { timeline: { async refetch() { throw new Error("read failed"); } } }; },
    },
  };
  const handler = unansweredHandler({ now: () => NOW, cache: false });
  const answer = await handler({ queue: true }, { paseo });
  assert.deepEqual(answer.unchecked, [{ agentId: "u1", title: "u1", workspaceId: null }],
    "a conversation the scan could not place reaches the screen as null");
  const q = fixture(t, { rows: [], unchecked: answer.unchecked, directoryPartial: answer.directoryPartial });
  await q.settle();
  assert.ok(q.one("answer-queue-coverage-unknown"), "the entry is named as unknown");
  assert.equal(q.one("answer-queue-coverage-summary"), undefined, "it is not filed under a workspace");
  assert.equal(q.one("answer-queue-coverage-recheck"), undefined, "an entry with no workspace is never rechecked");
});

test("another group's unknown unread does not block this workspace's empty state", async t => {
  const q = fixture(t, {
    rows: [row("b1", B1, WS_B, "Beta talk")],
    unchecked: [
      { agentId: "a2", title: "Settle talk", workspaceId: WS_A },
      { agentId: "u1", title: "Mystery" },
    ],
  });
  await q.settle();
  q.press("answer-queue-filter-workspace-wks-a");
  await q.settle();
  assert.ok(q.one("answer-queue-workspace-unread"), "the group's own unread entry keeps it unread");
  q.press("answer-queue-coverage-recheck");
  await q.settle();
  await q.settle();
  assert.equal(q.one("answer-queue-workspace-unread"), undefined);
  assert.ok(q.one("answer-queue-workspace-empty"), "another group's unknown entry is not this group's");
});

test("the scoped merge changes only the requested conversations", () => {
  const coverage = tsModules.load("client/answer-queue-coverage.ts");
  const rows = [row("a1", A1, WS_A), row("b1", B1, WS_B)];
  const unchecked = [
    { agentId: "a2", title: "Settle talk", workspaceId: WS_A },
    { agentId: "b2", title: "Beta unread", workspaceId: WS_B },
  ];
  const result = {
    rows: [row("a2", A2, WS_A, "Settle talk")],
    unchecked: [], checkedConversations: ["a2"], listedConversations: ["a2"], directoryPartial: false,
  };
  const merged = coverage.mergeQueueRecheck(rows, unchecked, result, ["a2"]);
  assert.deepEqual(merged.rows.map(item => item.agentId), ["a1", "b1", "a2"]);
  assert.deepEqual(merged.unchecked, [{ agentId: "b2", title: "Beta unread", workspaceId: WS_B }]);
  assert.deepEqual(coverage.coverageRecheckIds(unchecked, WS_A), ["a2"]);
  assert.deepEqual(coverage.coverageRecheckIds(unchecked, null), ["a2", "b2"]);
});
