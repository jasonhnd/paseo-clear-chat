const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const modules = createTsModules();
const load = path => modules.load(resolve(__dirname, "..", path));
const { approvalActionPair, pendingApprovalFrom } = load("shared/pending-approvals.ts");
const { inlineApprovalActionPair, respondToPendingApproval } = load("client/approval-actions.ts");

const allow = { id: "allow_once", label: "Allow once", behavior: "allow" };
const deny = { id: "deny", label: "Deny", behavior: "deny", variant: "danger" };
const always = { id: "allow_always", label: "Always allow", behavior: "allow" };
const nativeRequest = { id: "one", name: "Shell", kind: "tool", description: "Read a sample" };
const request = { ...nativeRequest, actions: [allow, deny, always] };
const snapshot = { id: "agent", provider: "claude", workspaceId: "workspace", status: "running", pendingPermissions: [request] };

test("unknown, broad, ambiguous, or incomplete actions never become an approval pair", () => {
  for (const actions of [[], [allow], [deny], [always, deny],
    [{ id: "yes", label: "Allow", behavior: "allow" }, deny],
    [{ ...allow, id: "allow_session" }, deny],
    [{ ...allow, label: "Globally always allow" }, deny],
    [{ ...allow, id: "global" }, deny],
    [allow, { ...deny, label: "Always deny" }],
    [allow, { ...allow, id: "once" }, deny],
    [allow, deny, { ...always, id: allow.id }],
  ]) assert.equal(approvalActionPair({ ...request, actions }), null);
  assert.deepEqual(approvalActionPair(request), { allow, deny });
  assert.equal(approvalActionPair({ ...request, description: " " }), null, "do not offer a blind response");
});

test("one-shot wording or scope does not override a broad permission label or ID", () => {
  for (const action of [
    { ...allow, label: "Allow once, don't ask again" },
    { ...allow, label: "Allow once, never prompt", scope: "allow_once" },
    { ...allow, id: "neverAskAgain" },
  ]) assert.equal(approvalActionPair({ ...request, actions: [action, deny] }), null, action.label);
});

test("a tool request with malformed actions or no visible text is not eligible for defaults", () => {
  for (const pending of [{ ...nativeRequest, actions: [{ label: "Always allow" }] },
    { ...nativeRequest, actions: null }, { ...nativeRequest, description: " " }]) {
    const row = pendingApprovalFrom({ ...snapshot, pendingPermissions: [pending] });
    assert.equal(approvalActionPair(row.request), null);
  }
});

test("only tools get inline actions, even when a non-tool request supplies a one-shot pair", async () => {
  assert.equal(inlineApprovalActionPair(nativeRequest).hostDefaults, true);
  assert.deepEqual(inlineApprovalActionPair(request), { allow, deny });
  for (const kind of ["plan", "question", "mode", "other", undefined]) {
    const noActions = { ...nativeRequest, kind };
    assert.equal(approvalActionPair(noActions), null);
    for (const actions of [undefined, null, [allow, deny]]) {
      const pending = { ...noActions, actions };
      assert.equal(inlineApprovalActionPair(pending), null);
      const row = pendingApprovalFrom({ ...snapshot, pendingPermissions: [pending] });
      assert.equal(await respondToPendingApproval({ ref: () => assert.fail("no response handle needed") }, row, "allow", true), false);
    }
  }
});

test("ACP uses each action's declared scope even when IDs and labels are opaque or misleading", () => {
  const acpActions = [
    { id: "a", label: "はい", behavior: "allow" },
    { id: "b", label: "Allow once", behavior: "allow" },
    { id: "c", label: "いいえ", behavior: "deny" },
    { id: "d", label: "Deny", behavior: "deny" },
  ];
  const row = pendingApprovalFrom({ ...snapshot, pendingPermissions: [{
    ...request, actions: acpActions,
    metadata: { rawRequest: { options: ["allow_once", "allow_always", "reject_once", "reject_always"]
      .map((kind, index) => ({ kind, optionId: acpActions[index].id })) } },
  }] });
  const pair = approvalActionPair(row.request);
  assert.equal(pair.allow.id, "a");
  assert.equal(pair.deny.id, "c");
  assert.equal(approvalActionPair({ ...row.request, actions: row.request.actions.slice(1) }), null);
});

function host({ before = snapshot, after = { ...snapshot, pendingPermissions: [] }, sendError, noRespond, parent } = {}) {
  const sent = [];
  let reads = 0;
  const handle = {
    async refresh() { reads++; return { agent: sent.length ? after : before }; },
    ...(noRespond ? {} : { async respondToPermission(response) {
      sent.push(response);
      if (sendError) throw new Error("private provider error");
    } }),
  };
  const agents = { ref: id => id === "agent" ? handle : { refresh: async () => parent ? { agent: parent } : null } };
  return { sent, agents, reads: () => reads };
}

test("one deliberate response dispatches only its selected request action and waits for the snapshot", async () => {
  for (const behavior of ["allow", "deny"]) {
    const { agents, sent, reads } = host();
    const row = pendingApprovalFrom(snapshot);
    if (behavior === "deny") {
      assert.equal(await respondToPendingApproval(agents, row, behavior, false), false);
      assert.deepEqual(sent, []);
    }
    assert.equal(await respondToPendingApproval(agents, row, behavior, true), true);
    assert.deepEqual(sent, [{ requestId: "one", response: { behavior, selectedActionId: behavior === "allow" ? allow.id : deny.id } }]);
    assert.equal(reads(), 2);
  }
});

test("a stale request, changed text, escalation, or missing API cannot dispatch", async () => {
  for (const options of [
    { noRespond: true },
    { before: { ...snapshot, pendingPermissions: [] } },
    { before: { ...snapshot, pendingPermissions: [{ ...request, id: "other" }] } },
    { before: { ...snapshot, pendingPermissions: [{ ...request, description: "Changed" }] } },
    { before: { ...snapshot, pendingPermissions: [{ ...request, actions: [always, deny] }] } },
    { before: { ...snapshot, pendingPermissions: [{ ...request, actions: [{ ...allow, variant: "danger" }, deny] }] } },
    { before: { ...snapshot, archivedAt: "archived" } },
    { before: { ...snapshot, internal: true } },
  ]) {
    const { agents, sent } = host(options);
    assert.equal(await respondToPendingApproval(agents, pendingApprovalFrom(snapshot), "allow", true), false);
    assert.deepEqual(sent, []);
  }
});

test("a selected provider action must keep its projected scope even when it still looks one-shot", async () => {
  const scoped = { ...request, metadata: { rawRequest: { options: [
    { kind: "allow_once", optionId: allow.id }, { kind: "reject_once", optionId: deny.id },
  ] } } };
  const row = pendingApprovalFrom({ ...snapshot, pendingPermissions: [scoped] });
  const { agents, sent } = host();
  assert.equal(await respondToPendingApproval(agents, row, "allow", false), false);
  assert.deepEqual(sent, []);
});

test("a native tool response cannot target a changed agent, request, text, or matching provider action", async () => {
  const before = { ...snapshot, pendingPermissions: [nativeRequest] };
  const row = pendingApprovalFrom(before);
  for (const live of [
    { ...before, id: "another-agent" },
    ...[
      { ...nativeRequest, id: "another-request" },
      { ...nativeRequest, kind: "plan" },
      { ...nativeRequest, description: "Changed" },
      { ...nativeRequest, actions: [
        { ...allow, id: "accept", variant: "primary" }, { ...deny, id: "reject" },
      ] },
    ].map(pending => ({ ...before, pendingPermissions: [pending] })),
  ]) {
    const { agents, sent } = host({ before: live });
    assert.equal(await respondToPendingApproval(agents, row, "allow", false), false);
    assert.deepEqual(sent, []);
  }
});

test("a running, missing or moved lead blocks an in-list child response even after the card opened", async () => {
  const before = { ...snapshot, workspaceId: "child-workspace", parentAgentId: "lead", background: true };
  const row = { ...pendingApprovalFrom(before), workspaceId: "lead-workspace", parent: { agentId: "lead", title: "Lead" }, parentRunning: false };
  const lead = { id: "lead", status: "idle", workspaceId: "lead-workspace" };
  for (const parent of [undefined, { ...lead, status: "running" }, { ...lead, workspaceId: "moved" }]) {
    const { agents, sent } = host({ before, parent });
    assert.equal(await respondToPendingApproval(agents, row, "allow", false), false);
    assert.deepEqual(sent, []);
  }
  const { agents, sent } = host({ before, parent: lead });
  assert.equal(await respondToPendingApproval(agents, row, "allow", false), true);
  assert.equal(sent.length, 1);
});

test("a native tool denial refuses a running lead at click time and succeeds once when idle", async () => {
  const before = { ...snapshot, parentAgentId: "lead", pendingPermissions: [nativeRequest] };
  const row = { ...pendingApprovalFrom(before), parent: { agentId: "lead", title: "Lead" }, parentRunning: false };
  const lead = { id: "lead", status: "running", workspaceId: row.workspaceId };
  const running = host({ before, parent: lead });
  assert.equal(await respondToPendingApproval(running.agents, row, "deny", false), false);
  assert.deepEqual(running.sent, []);

  const idle = host({ before, parent: { ...lead, status: "idle" } });
  assert.equal(await respondToPendingApproval(idle.agents, row, "deny", false), true);
  assert.deepEqual(idle.sent, [{ requestId: "one", response: { behavior: "deny", selectedActionId: "reject", message: "Denied by user" } }]);
});

test("a rejected or unconfirmed response fails once without sending another response", async () => {
  for (const options of [{ sendError: true }, { after: snapshot }]) {
    const { agents, sent } = host(options);
    assert.equal(await respondToPendingApproval(agents, pendingApprovalFrom(snapshot), "allow", false, async () => {}), false);
    assert.equal(sent.length, 1);
  }
});
