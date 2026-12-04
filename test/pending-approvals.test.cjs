const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const modules = createTsModules();
const load = path => modules.load(resolve(__dirname, "..", path));
const { registerUnansweredQuestions } = load("server/unanswered-questions.ts");
const { registerPendingApprovalHooks } = load("server/pending-approvals.ts");
const { pendingApprovalFrom, mergePendingApprovals } = load("shared/pending-approvals.ts");
const { unansweredQuestionsResultSchema } = load("shared/unanswered-questions.ts");

const NOW = Date.UTC(2026, 2, 15, 12);
const SINCE = NOW - 18 * 60_000;
const ATTENTION = { requiresAttention: true, attentionReason: "permission", attentionTimestamp: new Date(SINCE).toISOString() };
const REQUEST = {
  id: "request-id", name: "Shell", title: "private title", description: "private description",
  input: { command: "private command" }, detail: { output: "private output" }, actions: [{ label: "private action" }],
};

function agent(id, snapshot = {}) {
  return { agent: { id, title: id, workspaceId: "workspace", status: "running", ...snapshot } };
}

function register(options = {}) {
  const handlers = new Map();
  registerUnansweredQuestions({ handle: (contract, handle) => handlers.set(contract.name, handle) },
    { now: () => NOW, ...options });
  return (paseo, input = {}) => handlers.get("history.unanswered")(input, { paseo });
}

test("the RPC reads live approval snapshots across pages without reading their timelines", async () => {
  const older = new Date(NOW - 9 * 86_400_000).toISOString();
  const rpc = register();
  const seen = [];
  const paseo = { agents: {
    async list(options) {
      assert.deepEqual(options.filter, { includeArchived: false });
      seen.push(options.page.cursor);
      if (options.page.cursor) return {
        entries: [agent("old", { updatedAt: older, pendingPermissions: [REQUEST], ...ATTENTION })],
        pageInfo: { hasMore: false },
      };
      return {
        entries: [
          agent("explicit", { pendingPermissions: [REQUEST, { id: "another", name: "Edit" }],
            ...ATTENTION, requiresAttention: false }),
          agent("empty", { pendingPermissions: [], ...ATTENTION }),
          agent("absent", ATTENTION),
          agent("finished", { requiresAttention: true, attentionReason: "finished", pendingPermissions: [] }),
          agent("not-required", { attentionReason: "permission", requiresAttention: false }),
          agent("archived", { archivedAt: "invalid", ...ATTENTION }),
          agent("closed", { status: "closed", ...ATTENTION }),
          agent("child", { labels: { "paseo.parent-agent-id": "parent" }, ...ATTENTION }),
          agent("helper", { background: true, ...ATTENTION }),
          agent("internal", { internal: true, ...ATTENTION }),
          agent("old-without-approval", { updatedAt: older }),
        ],
        pageInfo: { hasMore: true, nextCursor: "older" },
      };
    },
    ref() { assert.fail("a running agent is not a question-timeline candidate"); },
  } };
  const result = unansweredQuestionsResultSchema.parse(await rpc(paseo));
  assert.deepEqual(seen, [undefined, "older"]);
  assert.deepEqual(result.rows, []);
  assert.deepEqual(result.permissions, [
    { agentId: "explicit", title: "explicit", workspaceId: "workspace", toolName: "Shell", since: SINCE },
    { agentId: "empty", title: "empty", workspaceId: "workspace", toolName: null, since: SINCE },
    { agentId: "absent", title: "absent", workspaceId: "workspace", toolName: null, since: SINCE },
    { agentId: "old", title: "old", workspaceId: "workspace", toolName: "Shell", since: SINCE },
  ]);
  assert.doesNotMatch(JSON.stringify(await rpc(paseo)), /private|request-id/);
});

test("a missing timeline still allows approvals and an invalid tool label is discarded", async () => {
  const bad = pendingPermissions => agent("fallback", { pendingPermissions }).agent;
  for (const name of ["Shell --flag", "Shell\n", "a/b", "a".repeat(81)]) {
    assert.equal(pendingApprovalFrom(bad([{ name }])).toolName, null);
  }
  const snapshot = bad([{ name: "mcp__tools__edit" }]);
  const paseo = { agents: { list: async () => ({ entries: [{ agent: snapshot }] }) } };
  const result = await register()(paseo);
  assert.equal(result.unsupported, true, "only the questions need timeline support");
  assert.equal(result.permissions[0].toolName, "mcp__tools__edit");
  assert.equal(result.permissions[0].since, null, "do not invent a request time");
});

test("only a permission attention supplies the wait time", () => {
  const base = { id: "waiting", status: "running", pendingPermissions: [REQUEST] };
  const timestamp = new Date(SINCE).toISOString();
  const permission = pendingApprovalFrom({ ...base, requiresAttention: true, attentionReason: "permission", attentionTimestamp: timestamp });
  assert.equal(permission.since, SINCE, "the request's own attention is its wait time");
  const finished = pendingApprovalFrom({ ...base, requiresAttention: true, attentionReason: "finished", attentionTimestamp: timestamp });
  assert.equal(finished.since, null, "a finished turn's attention is not the request's age");
  const stale = pendingApprovalFrom({ ...base, requiresAttention: false, attentionTimestamp: timestamp });
  assert.equal(stale.since, null, "an attention without a permission reason is not a wait time");
});

test("partial directory reads do not clear an unseen approval, but checked or complete reads do", () => {
  const a = pendingApprovalFrom(agent("a", ATTENTION).agent);
  const b = pendingApprovalFrom(agent("b", ATTENTION).agent);
  assert.deepEqual(mergePendingApprovals([a, b], [], ["a"], true), [b]);
  assert.deepEqual(mergePendingApprovals([a, b], [], undefined, true), [a, b]);
  assert.deepEqual(mergePendingApprovals([a, b], [], undefined, false), []);
  assert.deepEqual(mergePendingApprovals([], undefined, undefined, false), [], "older RPCs are accepted");
});

test("both permission hooks signal a refresh, bypass the directory cache and never respond to a request", async t => {
  const hooks = new Map();
  const abort = new AbortController();
  const pushed = [];
  const sent = [];
  let snapshot = agent("changed");
  let lists = 0;
  const paseo = { agents: { async list() { lists += 1; return { entries: [snapshot] }; } } };
  const rpc = register();
  const cleanup = registerPendingApprovalHooks({
    handle(contract, handler) {
      assert.equal(contract.name, "history.approvals-changed");
      handler({}, { signal: abort.signal, push: async event => pushed.push(event) });
    },
    addHook(name, handler) { hooks.set(name, handler); return () => hooks.delete(name); },
    notifications: { async send(input) { sent.push(input); } },
  }, async () => ({ showQuestionNotifications: true }));
  t.after(cleanup);

  assert.deepEqual((await rpc(paseo)).permissions, []);
  snapshot = agent("changed", { pendingPermissions: [REQUEST], ...ATTENTION });
  const before = hooks.get("agent.permission.before");
  await before({ agent: snapshot.agent, request: REQUEST }, { paseo });
  assert.equal((await rpc(paseo)).permissions.length, 1);
  snapshot = agent("changed", { pendingPermissions: [], requiresAttention: false });
  await hooks.get("agent.permission.after")({ agent: snapshot.agent, requestId: REQUEST.id }, { paseo });
  assert.deepEqual((await rpc(paseo)).permissions, []);
  assert.equal(lists, 3, "no stale listing served either side of a hook");
  assert.deepEqual(pushed, [{}, {}], "hook signals cannot carry permission data");
  assert.deepEqual(sent, [], "approval notifications are off by default");
  abort.abort();
  await before({ agent: snapshot.agent, request: REQUEST }, { paseo });
  assert.equal(pushed.length, 2);
  cleanup();
  assert.equal(hooks.size, 0);
});

test("approval notifications require their own opt-in and carry only generic text and navigation", async t => {
  const hooks = new Map();
  const sent = [];
  let preferences = { showApprovalNotifications: false, showQuestionNotifications: true };
  const cleanup = registerPendingApprovalHooks({
    handle() { throw new Error("subscriptions are unavailable"); },
    addHook(name, handler) { hooks.set(name, handler); return () => {}; },
    notifications: { async send(input) { sent.push(input); } },
  }, async () => preferences);
  t.after(cleanup);
  const before = hooks.get("agent.permission.before");
  const after = hooks.get("agent.permission.after");
  const context = { paseo: {} };
  const event = { agent: agent("a").agent, request: REQUEST };
  await before(event, context);
  assert.equal(sent.length, 0);
  preferences = { showApprovalNotifications: true, showQuestionNotifications: false, notificationLanguage: "ja" };
  await before({ ...event, agent: { ...event.agent, background: true } }, context);
  await before({ ...event, agent: { ...event.agent, parentAgentId: "parent" } }, context);
  await after(event, context);
  assert.equal(sent.length, 0, "only a new request from a visible conversation can notify");
  await before(event, context);
  await before(event, context);
  assert.equal(sent[0].key, sent[1].key, "the host can deduplicate the same request");
  assert.match(sent[0].title, /承認待ち/);
  assert.deepEqual(sent[0].open, { type: "agent", agentId: "a" });
  assert.doesNotMatch(JSON.stringify(sent), /private|request-id|Shell|input|response/);
});

test("a host without background in the hook payload checks the agent before notifying", async t => {
  const hooks = new Map();
  const sent = [];
  const refreshes = [];
  const cleanup = registerPendingApprovalHooks({
    handle() {},
    addHook(name, handler) { hooks.set(name, handler); return () => {}; },
    notifications: { async send(input) { sent.push(input); } },
  }, async () => ({ showApprovalNotifications: true }));
  t.after(cleanup);
  const before = hooks.get("agent.permission.before");
  const payload = { id: "helper", parentAgentId: null, workspaceId: "w", provider: "p", cwd: "/", title: null, metadata: {} };
  const paseo = { agents: { ref(id) { return { async refresh() { refreshes.push(id); return { agent: { id, background: true } }; } }; } } };
  await before({ agent: payload, request: REQUEST }, { paseo });
  assert.deepEqual(refreshes, ["helper"], "the hook payload had no background field");
  assert.equal(sent.length, 0, "a background assistant's request stays quiet");

  paseo.agents.ref = id => ({ async refresh() { return { agent: { id, background: false } }; } });
  await before({ agent: { ...payload, id: "visible" }, request: REQUEST }, { paseo });
  assert.equal(sent.length, 1, "a conversation the person sees still notifies");

  await before({ agent: { ...payload, id: "unreadable" }, request: REQUEST },
    { paseo: { agents: { ref() { throw new Error("snapshot unavailable"); } } } });
  assert.equal(sent.length, 2, "an unreadable lookup keeps the previous behaviour");
});

test("a host missing one or both permission hooks can still serve approval snapshots", async t => {
  const cleanup = registerPendingApprovalHooks({
    handle() {},
    addHook() { throw new Error("hook not available"); },
  }, async () => null);
  t.after(cleanup);
  const paseo = { agents: { list: async () => ({ entries: [agent("waiting", ATTENTION)] }) } };
  assert.equal((await register()(paseo)).permissions[0].agentId, "waiting");
});
