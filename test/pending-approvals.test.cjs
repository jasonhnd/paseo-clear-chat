const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createVirtualClock } = require("./helpers/virtual-clock.cjs");

const modules = createTsModules();
const load = path => modules.load(resolve(__dirname, "..", path));
const { registerUnansweredQuestions, scanUnansweredQuestions } = load("server/unanswered-questions.ts");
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
  return { agent: { id, title: id, provider: "claude", workspaceId: "workspace", status: "running", ...snapshot } };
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

test("without a request timestamp only permission attention supplies the wait time", () => {
  const base = { id: "waiting", status: "running", pendingPermissions: [REQUEST] };
  const timestamp = new Date(SINCE).toISOString();
  const permission = pendingApprovalFrom({ ...base, requiresAttention: true, attentionReason: "permission", attentionTimestamp: timestamp });
  assert.equal(permission.since, SINCE, "the request's own attention is its wait time");
  const finished = pendingApprovalFrom({ ...base, requiresAttention: true, attentionReason: "finished", attentionTimestamp: timestamp });
  assert.equal(finished.since, null, "a finished turn's attention is not the request's age");
  const stale = pendingApprovalFrom({ ...base, requiresAttention: false, attentionTimestamp: timestamp });
  assert.equal(stale.since, null, "an attention without a permission reason is not a wait time");
});

test("a usable request timestamp takes precedence over attention without dating unrelated activity", () => {
  const request = { id: "request", kind: "question", name: "Question" };
  const base = { id: "waiting", status: "running", updatedAt: new Date(NOW).toISOString() };
  const since = pending => pendingApprovalFrom({ ...base, ...pending }).since;
  assert.equal(since({ ...ATTENTION, pendingPermissions: [{ ...request, requestedAt: new Date(SINCE - 1000).toISOString() }] }), SINCE - 1000);
  assert.equal(since({ attentionReason: "finished", attentionTimestamp: ATTENTION.attentionTimestamp,
    pendingPermissions: [{ ...request, requestedAt: "invalid", createdAt: SINCE }] }), SINCE);
  assert.equal(since({ pendingPermissions: [{ ...request, requestedAt: 0, createdAt: Infinity, timestamp: ATTENTION.attentionTimestamp }] }), SINCE);
  assert.equal(since({ pendingPermissions: [{ ...request, metadata: { requestedAt: SINCE } }] }), SINCE);
  assert.equal(since({ ...ATTENTION, pendingPermissions: [{ ...request, timestamp: "-1" }] }), SINCE);
  assert.equal(since({ pendingPermissions: [{ ...request, requestedAt: null, createdAt: -10, timestamp: "invalid" }] }), null);
  assert.equal(since({ pendingPermissions: [{ ...request, metadata: { timestamp: SINCE } }] }), null);
  assert.equal(since({ attentionReason: "finished", attentionTimestamp: ATTENTION.attentionTimestamp, pendingPermissions: [request] }), null);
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

test("native questions refresh waiting rows without sending a duplicate approval notification", async t => {
  const hooks = new Map();
  const pushed = [];
  const sent = [];
  const abort = new AbortController();
  const stop = registerPendingApprovalHooks({
    handle(_contract, handler) { handler({}, { signal: abort.signal, push: value => pushed.push(value) }); },
    addHook(name, handler) { hooks.set(name, handler); return () => {}; },
    notifications: { async send(input) { sent.push(input); } },
  }, async () => ({ showApprovalNotifications: true }));
  t.after(() => { abort.abort(); stop(); });
  const before = hooks.get("agent.permission.before");
  const context = { paseo: {} };
  await before({ agent: agent("native").agent, request: { ...REQUEST, kind: "question", actions: null } }, context);
  assert.deepEqual(pushed, [{}]);
  assert.deepEqual(sent, []);

  for (const kind of ["tool", "plan", "mode", "other", undefined]) {
    const id = kind ?? "untyped";
    await before({ agent: agent(id).agent, request: { ...REQUEST, kind } }, context);
    assert.equal(sent.at(-1)?.title, "Approval needed");
    assert.deepEqual(sent.at(-1)?.open, { type: "agent", agentId: id });
  }
  assert.equal(sent.length, 5);
  assert.equal(pushed.length, 6);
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

test("the approval RPC does not expose a one-word ACP request title as a tool", async () => {
  const snapshot = agent("waiting", {
    provider: "copilot",
    pendingPermissions: [{ provider: "copilot", name: "deploy", title: "deploy" }],
  });
  const result = await register()({ agents: { list: async () => ({ entries: [snapshot] }) } });
  assert.equal(result.permissions[0].toolName, null);
  assert.doesNotMatch(JSON.stringify(result.permissions), /deploy/);
});

test("a slow later directory page preserves approvals, checked IDs and time for recent questions", async () => {
  const clock = createVirtualClock(NOW);
  const rpc = register({ now: clock.now, timers: clock, budgetMs: 60 });
  const cursors = [];
  let releaseOlder;
  let timelineAt;
  const paseo = { agents: {
    async list({ page }) {
      cursors.push(page.cursor);
      if (page.cursor) return new Promise(resolve => { releaseOlder = resolve; });
      return {
        entries: [agent("fresh", ATTENTION), agent("resolved"),
          agent("question", { status: "idle", updatedAt: new Date(NOW).toISOString() })],
        pageInfo: { hasMore: true, nextCursor: "older" },
      };
    },
    ref(id) {
      assert.equal(id, "question");
      return { timeline: { async refetch() {
        timelineAt = clock.now();
        return { entries: [{ timestamp: new Date(NOW).toISOString(), seqStart: 1,
          item: { type: "assistant_message", text: "**1）Which plan?**\nA. Ship\nB. Wait\n\nRecommended: B" } }] };
      } } };
    },
  } };
  const result = await clock.drive(rpc(paseo));
  assert.equal(result.directoryPartial, true);
  assert.deepEqual(result.permissions.map(row => row.agentId), ["fresh"]);
  assert.deepEqual(result.approvalCheckedConversations, ["fresh", "resolved", "question"]);
  assert.deepEqual(result.rows.map(row => row.agentId), ["question"]);
  assert.ok(timelineAt < NOW + 60);
  const prior = pendingApprovalFrom(agent("resolved", ATTENTION).agent);
  assert.deepEqual(mergePendingApprovals([prior], result.permissions, result.approvalCheckedConversations,
    result.directoryPartial).map(row => row.agentId), ["fresh"]);

  releaseOlder({ entries: [agent("late", ATTENTION)], pageInfo: { hasMore: true, nextCursor: "later" } });
  await new Promise(setImmediate);
  assert.deepEqual(cursors, [undefined, "older"], "a late page cannot start another read");
  assert.deepEqual(result.permissions.map(row => row.agentId), ["fresh"], "the returned result stays unchanged");
});

test("an incomplete directory rechecks known approvals by ID without clearing unreadable ones", async () => {
  const clock = createVirtualClock(NOW);
  const rpc = register({ now: clock.now, timers: clock, budgetMs: 60 });
  const prior = ["removed", "archived", "resolved", "moved", "unreadable", "listed"].map(id =>
    pendingApprovalFrom(agent(id, ATTENTION).agent));
  const refreshed = [];
  const latest = {
    removed: null,
    archived: agent("archived", { ...ATTENTION, archivedAt: new Date(NOW).toISOString() }),
    resolved: agent("resolved"),
    moved: agent("moved", { ...ATTENTION, workspaceId: "new-workspace" }),
  };
  const paseo = { agents: {
    async list({ page }) {
      if (page.cursor) return clock.hang();
      return { entries: [agent("listed", ATTENTION)], pageInfo: { hasMore: true, nextCursor: "older" } };
    },
    ref(id) {
      return { async refresh() {
        refreshed.push(id);
        if (!Object.hasOwn(latest, id)) throw new Error("snapshot unavailable");
        return latest[id];
      } };
    },
  } };
  const result = await clock.drive(rpc(paseo, { fresh: true, knownApprovalIds: prior.map(row => row.agentId) }));
  assert.deepEqual(refreshed.sort(), ["archived", "moved", "removed", "resolved", "unreadable"]);
  assert.deepEqual([...result.approvalCheckedConversations].sort(), ["archived", "listed", "moved", "removed", "resolved"]);
  const merged = mergePendingApprovals(prior, result.permissions, result.approvalCheckedConversations, result.directoryPartial);
  assert.deepEqual(merged.map(row => row.agentId).sort(), ["listed", "moved", "unreadable"]);
  assert.equal(merged.find(row => row.agentId === "moved").workspaceId, "new-workspace");
});

function notificationHarness(t, readPreferences, send = async () => undefined) {
  const hooks = new Map();
  const sent = [];
  const stop = registerPendingApprovalHooks({
    handle() {},
    addHook(name, handler) { hooks.set(name, handler); return () => {}; },
    notifications: { async send(input) { sent.push(input); return send(input); } },
  }, readPreferences);
  t.after(stop);
  return { sent, stop, before: hooks.get("agent.permission.before"), after: hooks.get("agent.permission.after") };
}

test("resolving a request while preferences load cancels only that agent and request", async t => {
  const finish = [];
  const { sent, before, after } = notificationHarness(t, () => new Promise(resolve => finish.push(resolve)));
  const a = agent("a", { background: false }).agent;
  const b = agent("b", { background: false }).agent;
  const context = { paseo: {} };
  const pending = [
    before({ agent: a, request: { id: "one" } }, context),
    before({ agent: a, request: { id: "one" } }, context),
    before({ agent: a, request: { id: "two" } }, context),
    before({ agent: b, request: { id: "one" } }, context),
  ];
  await after({ agent: a, requestId: "one" }, context);
  for (const done of finish) done({ showApprovalNotifications: true });
  await Promise.all(pending);
  assert.deepEqual(sent.map(message => message.open.agentId).sort(), ["a", "b"]);
});

for (const action of ["resolution", "shutdown"]) {
  test(`${action} during the background lookup prevents an approval notification`, async t => {
    const { sent, stop, before, after } = notificationHarness(t, async () => ({ showApprovalNotifications: true }));
    let release;
    let entered;
    const lookingUp = new Promise(resolve => { entered = resolve; });
    const context = { paseo: { agents: { ref: () => ({ refresh: () => new Promise(resolve => {
      release = resolve;
      entered();
    }) }) } } };
    const event = { agent: agent("a").agent, request: REQUEST };
    const running = before(event, context);
    await lookingUp;
    if (action === "resolution") await after({ agent: event.agent, requestId: REQUEST.id }, context);
    else stop();
    release({ agent: { background: false } });
    await running;
    assert.equal(sent.length, 0);
  });
}

test("only a confirmed standard ACP kind is displayed for a non-native adapter", () => {
  const project = (name, kind) => pendingApprovalFrom(agent("waiting", {
    provider: "custom-acp",
    pendingPermissions: [{ name, title: name, metadata: { rawRequest: { toolCall: { kind } } } }],
  }).agent).toolName;
  assert.equal(project("read", undefined), null, "a title can equal a standard kind");
  assert.equal(project("read", "execute"), null, "the name and kind must agree");
  assert.equal(project("deploy", "deploy"), null, "a custom kind is not a verified label");
  assert.equal(project("execute", "execute"), "execute");
});

test("a slow first directory page still leaves time to confirm a removed approval by ID", async () => {
  const clock = createVirtualClock(NOW);
  const paseo = { agents: {
    list: () => clock.hang(),
    ref: () => ({ refresh: async () => null }),
  } };
  const rpc = register({ now: clock.now, timers: clock, budgetMs: 60 });
  const result = await clock.drive(rpc(paseo, { knownApprovalIds: ["removed"] }));
  assert.equal(result.directoryPartial, true);
  assert.deepEqual(result.approvalCheckedConversations, ["removed"]);
  assert.deepEqual(result.permissions, []);
});

test("a missing agent does not notify but a rejected background lookup remains inconclusive", async t => {
  const { sent, before } = notificationHarness(t, async () => ({ showApprovalNotifications: true }));
  const event = { agent: agent("a").agent, request: REQUEST };
  await before(event, { paseo: { agents: { ref: () => ({ refresh: async () => null }) } } });
  assert.equal(sent.length, 0);
  await before(event, { paseo: { agents: { ref: () => ({ refresh: async () => { throw new Error("offline"); } }) } } });
  assert.equal(sent.length, 1);
});

test("foreground and background children keep one approval each in the live lead workspace", async () => {
  const request = { ...REQUEST, kind: "tool", detail: { type: "shell", command: "sample command", output: "private output" },
    actions: [{ id: "once", label: "Allow once", behavior: "allow" }, { id: "deny", label: "Deny", behavior: "deny", variant: "danger" }] };
  const lead = agent("lead", { workspaceId: "lead-workspace" });
  const archived = agent("archived-lead", { archivedAt: "archived", workspaceId: "old" });
  const visible = [lead, archived, agent("foreground", { ...ATTENTION, parentAgentId: "lead", workspaceId: "other" })];
  const hidden = [
    agent("background", { ...ATTENTION, background: true, workspaceId: "hidden", pendingPermissions: [request, request],
      labels: { "paseo.parent-agent-id": " lead " }, updatedAt: new Date(NOW - 10 * 86_400_000).toISOString() }),
    agent("known-child", { ...ATTENTION, workspaceId: "hidden" }),
    agent("grandchild", { ...ATTENTION, background: true, parentAgentId: "background" }),
    agent("internal", { ...ATTENTION, parentAgentId: "lead", internal: true }),
    agent("archived", { ...ATTENTION, parentAgentId: "lead", archivedAt: "archived" }),
    agent("archived-ancestor", { ...ATTENTION, parentAgentId: "archived-lead" }),
    agent("unrelated", { ...ATTENTION, workspaceId: "hidden" }),
    agent("cycle", { ...ATTENTION, parentAgentId: "cycle" }),
  ];
  const paseo = { agents: {
    async list({ filter, page }) {
      if (!filter.includeBackground) return { entries: visible };
      return page.cursor ? { entries: hidden } : { entries: visible, pageInfo: { hasMore: true, nextCursor: "hidden" } };
    },
    ref() { assert.fail("no permission or agent timeline read is needed when the directory supplied placement"); },
  } };
  const rpc = register({ agentPlacements: new Map([["known-child", { parentAgentId: "lead", background: true }]]) });
  const result = unansweredQuestionsResultSchema.parse(await rpc(paseo));
  assert.deepEqual(result.rows, []);
  assert.deepEqual(result.permissions.map(row => row.agentId), ["foreground", "background", "known-child", "grandchild"]);
  assert.ok(result.permissions.every(row => row.workspaceId === "lead-workspace" && row.parentRunning));
  assert.deepEqual(result.permissions[1].parent, { agentId: "lead", title: "lead" });
  assert.equal(result.permissions[3].parent.agentId, "background");
  assert.deepEqual(result.permissions[1].request, {
    id: request.id, kind: request.kind, title: request.title, description: request.description,
    command: "sample command", actions: request.actions,
  });
  assert.doesNotMatch(JSON.stringify(result), /private command|private output|metadata|updatedPermissions/);
  lead.agent.status = "idle";
  const fresh = await rpc(paseo, { fresh: true });
  assert.equal(fresh.permissions.find(row => row.agentId === "background").parentRunning, false);
  assert.equal(fresh.permissions.find(row => row.agentId === "grandchild").parentRunning, true);
});

test("a partial approval directory rechecks a known child and keeps its ancestor placement", async () => {
  const clock = createVirtualClock(NOW);
  const lead = agent("lead", { workspaceId: "visible", status: "idle" });
  const child = agent("child", { ...ATTENTION, parentAgentId: "lead", background: true, workspaceId: "hidden" });
  let parentReadFails = false;
  const paseo = { agents: {
    async list({ filter }) { return filter.includeBackground ? clock.hang() : { entries: [] }; },
    ref(id) { return { async refresh() {
      if (id === "lead" && parentReadFails) throw new Error("offline");
      return id === "lead" ? lead : child;
    } }; },
  } };
  const rpc = register({ now: clock.now, timers: clock, budgetMs: 60, agentPlacements: new Map() });
  const first = await clock.drive(rpc(paseo, { fresh: true, knownApprovalIds: ["child"] }));
  assert.equal(first.directoryPartial, true);
  assert.equal(first.permissions[0].workspaceId, "visible");
  assert.deepEqual(first.approvalCheckedConversations, ["child"]);
  parentReadFails = true;
  const second = await clock.drive(rpc(paseo, { fresh: true, knownApprovalIds: ["child"] }));
  assert.deepEqual(second.permissions, []);
  assert.deepEqual(second.approvalCheckedConversations, [], "an unreadable parent does not resolve the child's approval");
  assert.deepEqual(mergePendingApprovals(first.permissions, second.permissions, second.approvalCheckedConversations, true), first.permissions);
});

test("a question-only scan reusing the directory skips approval placement and returns no approvals", async () => {
  const lead = agent("lead", { status: "idle", workspaceId: "lead-workspace" });
  const child = agent("child", { ...ATTENTION, parentAgentId: "lead" });
  let leadReads = 0;
  let listReads = 0;
  const paseo = { agents: {
    async list({ filter }) {
      listReads++;
      return { entries: filter.includeBackground ? [] : [child] };
    },
    ref(id) { return { async refresh() {
      assert.equal(id, "lead");
      leadReads++;
      if (leadReads > 1) throw new Error("offline");
      return lead;
    } }; },
  } };
  const agentPlacements = new Map();
  const result = await register({ cache: true, agentPlacements })(paseo, { fresh: true });
  assert.equal(result.permissions[0].workspaceId, "lead-workspace");
  assert.equal(leadReads, 1);
  const listed = listReads;
  const scan = await scanUnansweredQuestions({ paseo, now: () => NOW + 1_000, budgetMs: 1_500, cache: true, agentPlacements });
  assert.equal(listReads, listed, "the question scan reuses the approval-enabled directory");
  assert.equal(leadReads, 1, "the question scan does not refresh an approval parent");
  assert.equal(scan.approvals, undefined);
  assert.equal(scan.directoryPartial, false);
});

test("child notifications batch by lead workspace and reset only after its last request resolves", async t => {
  const { sent, before, after } = notificationHarness(t, async () => ({ showApprovalNotifications: true }));
  const snapshots = new Map([
    ["lead-a", agent("lead-a", { workspaceId: "lead-workspace" })],
    ["lead-b", agent("lead-b", { workspaceId: "lead-workspace" })],
    ["lead-c", agent("lead-c", { workspaceId: "separate-lead-workspace" })],
    ["a", agent("a", { labels: { "paseo.parent-agent-id": "lead-a" }, background: true })],
    ["b", agent("b", { parentAgentId: "lead-b" })],
    ["c", agent("c", { parentAgentId: "lead-c" })],
    ["internal", agent("internal", { internal: true, parentAgentId: "lead-a" })],
    ["archived", agent("archived", { archivedAt: "archived", parentAgentId: "lead-a" })],
  ]);
  const context = { paseo: { agents: { ref: id => ({ refresh: async () => snapshots.get(id) ?? null }) } } };
  const event = (id, requestId = REQUEST.id) => ({ agent: { id }, request: { ...REQUEST, id: requestId } });
  await before(event("internal"), context);
  await before(event("archived"), context);
  assert.deepEqual(sent, []);
  await Promise.all([before(event("a"), context), before(event("b"), context), before(event("c"), context)]);
  assert.equal(sent.length, 2);
  assert.ok(sent.some(message => message.open.agentId === "c"));
  assert.ok(sent.every(message => message.title === "A sub-agent is waiting for approval"));
  assert.doesNotMatch(JSON.stringify(sent), /private|request-id|Shell|action|description/);
  await after({ agent: { id: "a" }, requestId: REQUEST.id }, context);
  await before(event("a", "next"), context);
  assert.equal(sent.length, 2, "another sibling is still waiting");
  await after({ agent: { id: "b" }, requestId: REQUEST.id }, context);
  await after({ agent: { id: "a" }, requestId: "next" }, context);
  await before(event("a", "new-batch"), context);
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[2].open, { type: "agent", agentId: "a" });
});

for (const { firstResult, expected } of [
  { firstResult: { status: "suppressed", reason: "focused" }, expected: ["a", "b"] },
  { firstResult: { status: "sent" }, expected: ["a"] },
]) {
  test(`child approvals preserve workspace batching after a ${firstResult.status} result`, async t => {
    const { sent, before, after } = notificationHarness(
      t,
      async () => ({ showApprovalNotifications: true }),
      async ({ open }) => open.agentId === "a" ? firstResult : { status: "sent" },
    );
    const lead = agent("lead", { workspaceId: "lead-workspace" });
    const context = { paseo: { agents: { ref: id => ({
      refresh: async () => id === "lead" ? lead : agent(id, { parentAgentId: "lead" }),
    }) } } };
    const request = id => ({ agent: { id }, request: REQUEST });
    const targets = () => sent.map(message => message.open.agentId);

    await before(request("a"), context);
    await before(request("a"), context);
    assert.deepEqual(targets(), ["a"], "the same pending request never submits twice");
    await before(request("b"), context);
    assert.deepEqual(targets(), expected, "a later sibling can submit only after focused suppression");

    await before(request("c"), context);
    assert.deepEqual(targets(), expected, "a sent result fills the batch's notification slot");
    for (const id of ["a", "b", "c"]) await after({ agent: { id }, requestId: REQUEST.id }, context);
    await before(request("c"), context);
    assert.deepEqual(targets(), [...expected, "c"], "a new batch can notify after all requests resolve");
  });
}
