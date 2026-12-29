const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createVirtualClock } = require("./helpers/virtual-clock.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const rules = tsModules.load(join(repositoryRoot, "shared/unanswered-questions.ts"));
const { pendingApprovalFrom } = tsModules.load(join(repositoryRoot, "shared/pending-approvals.ts"));
const serverModule = tsModules.load(join(repositoryRoot, "server/unanswered-questions.ts"));
const feedModule = tsModules.load(join(repositoryRoot, "client/my-messages-unanswered-feed.ts"));
const badgesModule = tsModules.load(join(repositoryRoot, "client/unanswered-badges.ts"));
const clockModule = tsModules.load(join(repositoryRoot, "client/my-messages-clock.ts"));
const sourceModule = tsModules.load(join(repositoryRoot, "client/history-source.ts"));

const NOW = Date.UTC(2026, 2, 15, 12, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const TWO = [
  "**1）Which plan?**",
  "A. Ship today",
  "B. Wait",
  "",
  "**2）Which day?**",
  "A. Monday",
  "B. Tuesday",
  "",
  "Reply with 1A 2B.",
].join("\n");

const SINGLE = [
  "**1）Deploy now?**",
  "A. Yes",
  "B. No",
  "",
  "Recommended: B",
].join("\n");

const UNNUMBERED = [
  "**Pick a plan**",
  "A. Ship",
  "B. Wait",
  "",
  "Recommended: A",
].join("\n");

const THREE = [
  "1) First?",
  "A. a",
  "B. b",
  "",
  "2) Second?",
  "A. a",
  "B. b",
  "",
  "3) Third?",
  "A. a",
  "B. b",
  "",
  "Reply with 1A 2B 3C.",
].join("\n");

/** A card-shaped reply with no hint and no recommendation: the card reader rejects it. */
const BARE = ["1) First?", "A. a", "B. b"].join("\n");

function assistant(text, at = NOW - HOUR) {
  return { kind: "assistant", at, text };
}

function human(text = "thanks", at = NOW - HOUR + MINUTE) {
  return { kind: "user", at, text, human: true };
}

function machine(text = "[System: continue]", at = NOW - HOUR + MINUTE) {
  return { kind: "user", at, text, human: false };
}

function other(at = NOW - HOUR + MINUTE) {
  return { kind: "other", at };
}

// ---------------------------------------------------------------------------
// Rule table: the latest-page decision.
// ---------------------------------------------------------------------------

const REPLY_CASES = [
  ["a multi-question reply with nothing after it is waiting", [assistant(TWO)], { count: 2, title: "Which plan?" }],
  ["a single numbered question is waiting", [assistant(SINGLE)], { count: 1, title: "Deploy now?" }],
  ["an unnumbered single question is waiting", [assistant(UNNUMBERED)], { count: 1, title: "Pick a plan" }],
  ["three questions keep their count", [assistant(THREE)], { count: 3, title: "First?" }],
  ["ordinary chat after the reply answers it", [assistant(TWO), human("thanks, later")], null],
  ["a typed answer after the reply answers it", [assistant(TWO), human("1A 2B")], null],
  ["an image-only message after the reply counts as a response", [assistant(TWO), human("")], null],
  ["a machine envelope after the reply is not the person", [assistant(TWO), machine()], { count: 2 }],
  ["a tool row after the reply changes nothing", [assistant(TWO), other()], { count: 2 }],
  ["a latest reply without questions is not waiting", [assistant("Done. Anything else?")], null],
  ["an earlier card does not survive a later plain reply", [assistant(TWO, NOW - 2 * HOUR), human("ok", NOW - HOUR), assistant("Done", NOW - 30 * MINUTE)], null],
  ["an empty latest reply still walks back to the earlier card", [assistant(TWO, NOW - 2 * HOUR), assistant("", NOW - HOUR)], { count: 2, at: NOW - 2 * HOUR }],
  ["a bare option list without a hint or recommendation is not recognized", [assistant(BARE)], null],
  ["a user message before the reply does not answer it", [human("please ask me", NOW - 2 * HOUR), assistant(TWO, NOW - HOUR)], { count: 2 }],
  ["a conversation with no agent reply is not waiting", [human("hello", NOW - HOUR)], null],
  ["a reply whose timestamp cannot be read is not guessed", [assistant(TWO, 0)], null],
  ["the last of two replies decides, and its own time is used", [assistant(SINGLE, NOW - 3 * HOUR), human("ok", NOW - 2 * HOUR), assistant(TWO, NOW - HOUR)], { count: 2, at: NOW - HOUR }],
  ["an unclassified user row still counts as the person speaking", [assistant(TWO, NOW - HOUR), { kind: "user", at: NOW - 30 * MINUTE, text: "anything" }], null],
];

for (const [name, entries, expected] of REPLY_CASES) {
  test(`rule: ${name}`, () => {
    const found = rules.unansweredQuestionIn(entries);
    if (expected === null) {
      assert.equal(found, null);
      return;
    }
    assert.ok(found, "expected a waiting question set");
    assert.equal(found.questionCount, expected.count);
    if (expected.title !== undefined) assert.equal(found.firstQuestionTitle, expected.title);
    if (expected.at !== undefined) assert.equal(found.at, expected.at);
  });
}

// ---------------------------------------------------------------------------
// Rule table: host error rows. The host appends a failed turn as an assistant message
// whose whole text starts "[System Error]", and a failed out-of-band command as one
// starting "[Error]"; neither carries an error field, so the prefix is the only marker
// the reader gets. On an assistant row it is the host speaking, not the model. On a
// user row the same text is the person - pasting an error back - and must stay human.
// The host always writes a space after the prefix; a reply without that space is the
// model's own text and must stay an ordinary reply.
// ---------------------------------------------------------------------------

const HOST_ERROR = "[System Error] ACP agent exited unexpectedly (1)";
const HOST_COMMAND_ERROR = "[Error] plugin command failed";

function hostRow(type, text, at = NOW - HOUR) {
  return { timestamp: new Date(at).toISOString(), item: { type, text } };
}

const mapped = rows => rows.map(rules.unansweredTimelineEntry);

const HOST_ERROR_CASES = [
  ["a host system-error row last does not hide the question", [
    hostRow("assistant_message", TWO, NOW - HOUR),
    hostRow("assistant_message", HOST_ERROR, NOW - MINUTE),
  ], { count: 2, at: NOW - HOUR }],
  ["a host system-error row in the middle leaves the question waiting", [
    hostRow("assistant_message", TWO, NOW - HOUR),
    hostRow("assistant_message", HOST_ERROR, NOW - 30 * MINUTE),
    { timestamp: new Date(NOW - 10 * MINUTE).toISOString(), item: { type: "tool_call", callId: "call-1", name: "shell", status: "completed", error: null, detail: { type: "unknown", input: {}, output: {} } } },
  ], { count: 2 }],
  ["a host command-error row last does not hide the question", [
    hostRow("assistant_message", TWO, NOW - HOUR),
    hostRow("assistant_message", HOST_COMMAND_ERROR, NOW - MINUTE),
  ], { count: 2, at: NOW - HOUR }],
  ["an assistant reply that writes [Error] without the host space is an ordinary reply and keeps the wait", [
    hostRow("assistant_message", TWO, NOW - HOUR),
    hostRow("assistant_message", "[Error]: the tool printed a failure", NOW - MINUTE),
  ], { count: 2, at: NOW - HOUR }],
  ["an assistant reply that writes [Errors] is an ordinary reply and keeps the wait", [
    hostRow("assistant_message", TWO, NOW - HOUR),
    hostRow("assistant_message", "[Errors] were listed", NOW - MINUTE),
  ], { count: 2, at: NOW - HOUR }],
  ["an assistant reply that writes [System Error] without the host space is an ordinary reply and keeps the wait", [
    hostRow("assistant_message", TWO, NOW - HOUR),
    hostRow("assistant_message", "[System Error]: the run stopped", NOW - MINUTE),
  ], { count: 2, at: NOW - HOUR }],
  ["a user row that opens with the long host prefix is the person speaking", [
    hostRow("assistant_message", TWO, NOW - HOUR),
    hostRow("user_message", HOST_ERROR, NOW - MINUTE),
  ], null],
  ["a user row that opens with the short host prefix is the person speaking", [
    hostRow("assistant_message", TWO, NOW - HOUR),
    hostRow("user_message", HOST_COMMAND_ERROR, NOW - MINUTE),
  ], null],
  ["an ordinary new reply after a host system-error row keeps the earlier question waiting", [
    hostRow("assistant_message", TWO, NOW - HOUR),
    hostRow("assistant_message", HOST_ERROR, NOW - 30 * MINUTE),
    hostRow("assistant_message", "Done. Anything else?", NOW - MINUTE),
  ], { count: 2, at: NOW - HOUR }],
  ["a host system-error row does not undo the person's later message", [
    hostRow("assistant_message", TWO, NOW - HOUR),
    hostRow("user_message", "thanks", NOW - 30 * MINUTE),
    hostRow("assistant_message", HOST_ERROR, NOW - MINUTE),
  ], null],
];

for (const [name, rows, expected] of HOST_ERROR_CASES) {
  test(`host error: ${name}`, () => {
    const found = rules.unansweredQuestionIn(mapped(rows));
    if (expected === null) {
      assert.equal(found, null);
      return;
    }
    assert.ok(found, "expected a waiting question set");
    assert.equal(found.questionCount, expected.count);
    if (expected.at !== undefined) assert.equal(found.at, expected.at);
  });
}

// ---------------------------------------------------------------------------
// Rule table: directory scope.
// ---------------------------------------------------------------------------

const DIRECTORY_CASES = [
  ["idle and active inside seven days", { activityAt: NOW - DAY, status: "idle" }, true],
  ["a running agent has not finished the turn", { activityAt: NOW - DAY, status: "running" }, false],
  ["an archived conversation is out of scope", { activityAt: NOW - DAY, status: "idle", archivedAt: NOW - DAY }, false],
  ["eight days of silence is out of scope", { activityAt: NOW - 8 * DAY, status: "idle" }, false],
  ["exactly seven days is still inside the window", { activityAt: NOW - 7 * DAY, status: "idle" }, true],
  ["one millisecond past seven days is out", { activityAt: NOW - 7 * DAY - 1, status: "idle" }, false],
  ["an unreadable activity stamp is not recent", { activityAt: 0, status: "idle" }, false],
  ["an idle agent that ended in error is a finished turn", { activityAt: NOW - DAY, status: "error" }, true],
  ["an initializing agent is not running", { activityAt: NOW - DAY, status: "initializing" }, true],
  ["an explicit null archive stamp is not archived", { activityAt: NOW - DAY, status: "idle", archivedAt: null }, true],
  ["a missing status is not treated as running", { activityAt: NOW - DAY }, true],
  ["a non-finite clock never selects a conversation", { activityAt: NOW - DAY, status: "idle" }, false],
];

for (const [name, facts, expected] of DIRECTORY_CASES) {
  test(`scope: ${name}`, () => {
    const now = name.includes("non-finite clock") ? Number.NaN : NOW;
    assert.equal(rules.unansweredDirectoryCandidate(facts, now), expected);
  });
}

// ---------------------------------------------------------------------------
// Rule table: the stopped-agent warning on the queue.
// ---------------------------------------------------------------------------

const STOP_CASES = [
  ["an agent that ended in error is stopped", "error", "stopped"],
  ["a closed conversation is closed", "closed", "closed"],
  ["an idle agent is an ordinary wait", "idle", null],
  ["an initializing agent is not stopped", "initializing", null],
  ["a running agent is not stopped", "running", null],
  ["a missing status keeps today's behavior", undefined, null],
  ["an explicit null status keeps today's behavior", null, null],
  ["an unknown status is not guessed", "paused", null],
];

for (const [name, status, expected] of STOP_CASES) {
  test(`stop: ${name}`, () => {
    assert.equal(rules.unansweredAgentStop(status), expected);
  });
}

// ---------------------------------------------------------------------------
// Rule table: the client's two own states.
// ---------------------------------------------------------------------------

const ROW = { agentId: "agent-a", title: "Plan talk", askedAt: NOW - HOUR, questionCount: 2, firstQuestionTitle: "Which plan?" };

const VISIBILITY_CASES = [
  ["no exclusion shows both rows", [], [], 2],
  ["Not options dismisses exactly that card", [{ agentId: "agent-a", at: ROW.askedAt }], [], 1],
  ["a dismissal of another conversation does not hide it", [{ agentId: "agent-b", at: ROW.askedAt }], [], 2],
  ["a dismissal of another reply time does not hide it", [{ agentId: "agent-a", at: ROW.askedAt + 1 }], [], 2],
  ["a card counting down is hidden", [], [{ agentId: "agent-a", at: ROW.askedAt }], 1],
  ["a card being sent is hidden", [], [{ agentId: "agent-b", at: NOW - 2 * HOUR }, { agentId: "agent-a", at: ROW.askedAt }], 0],
  ["the second of two rows can be hidden alone", [{ agentId: "agent-b", at: NOW - 2 * HOUR }], [], 1],
];

for (const [name, dismissed, pending, expected] of VISIBILITY_CASES) {
  test(`visible: ${name}`, () => {
    const second = { agentId: "agent-b", title: "Other", askedAt: NOW - 2 * HOUR, questionCount: 1, firstQuestionTitle: "Ship?" };
    const rows = rules.visibleUnansweredRows([ROW, second], dismissed, pending);
    assert.equal(rows.length, expected);
    if (expected === 1 && name.includes("second of two")) assert.equal(rows[0].agentId, "agent-a");
  });
}

test("the first-question title is shortened on a code-point boundary", () => {
  assert.equal(rules.unansweredTitlePreview("short title"), "short title");
  assert.equal(rules.unansweredTitlePreview("  a \n b  "), "a b");
  const long = "选".repeat(80);
  const preview = rules.unansweredTitlePreview(long);
  assert.equal([...preview].length, 61);
  assert.ok(preview.endsWith("…"));
});

// ---------------------------------------------------------------------------
// The server method.
// ---------------------------------------------------------------------------

function iso(at) {
  return new Date(at).toISOString();
}

let sequence = 0;

function timelineEntry(item, at) {
  sequence += 1;
  return { timestamp: iso(at), seqStart: sequence, item };
}

function assistantRow(text, at) {
  return timelineEntry({ type: "assistant_message", text }, at);
}

function userRow(text, at) {
  return timelineEntry({ type: "user_message", text }, at);
}

function tail(entries, overrides = {}) {
  return {
    entries, hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null,
    epoch: "epoch-1", ...overrides,
  };
}

function conversation(id, overrides = {}) {
  return {
    agent: {
      id,
      provider: "hermes",
      title: id,
      updatedAt: iso(NOW - MINUTE),
      lastUserMessageAt: iso(NOW - MINUTE),
      labels: {},
      runtimeInfo: { sessionId: null },
      status: "idle",
      ...overrides,
    },
    project: {},
  };
}

/** The same shape, but active on the real wall clock a hard-budget test runs against. */
function recentConversation(id, overrides = {}) {
  return conversation(id, {
    updatedAt: new Date(Date.now() - MINUTE).toISOString(),
    lastUserMessageAt: new Date(Date.now() - MINUTE).toISOString(),
    ...overrides,
  });
}

function fakePaseo(entries, pages) {
  const reads = [];
  const paseo = {
    reads,
    agents: {
      async list() {
        return { entries, pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref(id) {
        return {
          timeline: {
            async refetch(options) {
              reads.push({ id, options });
              const value = pages.get(id);
              return typeof value === "function" ? value(options) : value ?? tail([]);
            },
          },
        };
      },
    },
  };
  return paseo;
}

function unansweredHandler(options) {
  const handlers = new Map();
  const server = { handle(contract, handler) { handlers.set(contract.name, handler); } };
  assert.equal(serverModule.registerUnansweredQuestions(server, options), true);
  return handlers.get("history.unanswered");
}

test.beforeEach(() => serverModule.clearUnansweredCache());

test("a candidate answers with one tail read and rows sorted longest wait first", async () => {
  const pages = new Map([
    ["agent-a", tail([assistantRow(TWO, NOW - 2 * HOUR)])],
    ["agent-b", tail([assistantRow(SINGLE, NOW - 5 * MINUTE)])],
  ]);
  const paseo = fakePaseo([conversation("agent-a"), conversation("agent-b")], pages);
  const handler = unansweredHandler({ now: () => NOW, cache: false });
  const answer = await handler({}, { paseo });
  assert.deepEqual(answer.rows.map(row => [row.agentId, row.questionCount, row.firstQuestionTitle]), [
    ["agent-a", 2, "Which plan?"],
    ["agent-b", 1, "Deploy now?"],
  ]);
  assert.equal(answer.rows[0].askedAt, NOW - 2 * HOUR);
  assert.deepEqual(answer.unchecked, []);
  assert.equal(answer.unsupported, false);
  assert.equal(paseo.reads.length, 2);
  assert.ok(paseo.reads.every(read => read.options.direction === "tail"), "only the latest page is read");
});

test("the answer carries the scan-time agent status for the queue's stopped warning", async () => {
  const pages = new Map([
    ["agent-error", tail([assistantRow(TWO, NOW - HOUR)])],
    ["agent-closed", tail([assistantRow(SINGLE, NOW - HOUR)])],
    ["agent-idle", tail([assistantRow(SINGLE, NOW - 2 * HOUR)])],
  ]);
  const paseo = fakePaseo([
    conversation("agent-error", { status: "error" }),
    conversation("agent-closed", { status: "closed" }),
    conversation("agent-idle"),
  ], pages);
  const handler = unansweredHandler({ now: () => NOW, cache: false });
  const answer = await handler({}, { paseo });
  assert.deepEqual(answer.rows.map(row => [row.agentId, row.status]), [
    ["agent-idle", "idle"],
    ["agent-closed", "closed"],
    ["agent-error", "error"],
  ]);
});

test("a failed turn's host system-error row keeps the question and its stopped warning", async () => {
  // The host appends the failed turn as an assistant row whose text starts
  // "[System Error]" (no error field). It must not hide the question before it: the queue
  // needs that question to list the row, and its exact text is the question, not the error.
  const pages = new Map([
    ["agent-error", tail([
      assistantRow(TWO, NOW - HOUR),
      assistantRow("[System Error] ACP agent exited unexpectedly (1)", NOW - MINUTE),
    ])],
  ]);
  const paseo = fakePaseo([conversation("agent-error", { status: "error" })], pages);
  const handler = unansweredHandler({ now: () => NOW, cache: false });
  const answer = await handler({ queue: true }, { paseo });
  assert.deepEqual(answer.rows.map(row => row.agentId), ["agent-error"]);
  assert.equal(answer.rows[0].questionCount, 2);
  assert.equal(answer.rows[0].askedAt, NOW - HOUR, "the wait starts at the question, not the host row");
  assert.equal(answer.rows[0].replyText, TWO, "the exact reply is the question, not the host row");
  assert.equal(answer.rows[0].status, "error", "the scan-time error still reaches the queue's warning");
});

test("a failed out-of-band command's host error row keeps the question waiting", async () => {
  // 0.19.x also appends `[Error] <message>` as an assistant row when an out-of-band command
  // fails; like the failed-turn row it is host text, not the model's reply.
  const pages = new Map([
    ["agent-command", tail([
      assistantRow(TWO, NOW - HOUR),
      assistantRow("[Error] plugin command failed", NOW - MINUTE),
    ])],
  ]);
  const paseo = fakePaseo([conversation("agent-command", { status: "idle" })], pages);
  const handler = unansweredHandler({ now: () => NOW, cache: false });
  const answer = await handler({ queue: true }, { paseo });
  assert.deepEqual(answer.rows.map(row => row.agentId), ["agent-command"]);
  assert.equal(answer.rows[0].askedAt, NOW - HOUR, "the wait starts at the question, not the host row");
  assert.equal(answer.rows[0].replyText, TWO, "the exact reply is the question, not the host row");
});

test("running, archived, stale and untracked child conversations are never read or listed", async () => {
  const pages = new Map([
    ["agent-a", tail([assistantRow(TWO, NOW - HOUR)])],
    ["agent-run", tail([assistantRow(TWO, NOW - HOUR)])],
    ["agent-archived", tail([assistantRow(TWO, NOW - HOUR)])],
    ["agent-old", tail([assistantRow(TWO, NOW - 8 * DAY)])],
    ["agent-child", tail([assistantRow(TWO, NOW - HOUR)])],
  ]);
  const paseo = fakePaseo([
    conversation("agent-a"),
    conversation("agent-run", { status: "running" }),
    conversation("agent-archived", { archivedAt: iso(NOW - DAY) }),
    conversation("agent-old", { updatedAt: iso(NOW - 8 * DAY), lastUserMessageAt: iso(NOW - 8 * DAY) }),
    conversation("agent-child", { labels: { "paseo.parent-agent-id": "agent-a" } }),
  ], pages);
  const handler = unansweredHandler({ now: () => NOW, cache: false });
  const answer = await handler({}, { paseo });
  assert.deepEqual(answer.rows.map(row => row.agentId), ["agent-a"]);
  assert.deepEqual(paseo.reads.map(read => read.id), ["agent-a"]);
  assert.deepEqual(answer.unchecked, [], "a deliberate exclusion is not an unchecked read");
});

test("the scan includes foreground children once, even when their workspace is hidden", async () => {
  const childLabel = parent => ({ "paseo.parent-agent-id": parent });
  const visible = [
    conversation("parent", { workspaceId: "parent-workspace", title: "Planning", status: "running" }),
    conversation("same-workspace", { workspaceId: "parent-workspace", labels: childLabel("parent") }),
    conversation("archived-parent", { workspaceId: "archived-workspace", archivedAt: iso(NOW - DAY) }),
  ];
  const hidden = [
    conversation("child", { workspaceId: "child-workspace", title: "API review" }),
    conversation("grandchild", { workspaceId: "other-workspace", labels: childLabel("child") }),
    conversation("helper", { background: true, labels: childLabel("parent") }),
    conversation("hook-helper", { labels: childLabel("parent") }),
    conversation("internal-helper", { internal: true, labels: childLabel("parent") }),
    conversation("running", { status: "running", labels: childLabel("parent") }),
    conversation("answered", { labels: childLabel("parent") }),
    conversation("orphan", { labels: childLabel("missing") }),
    conversation("archived-child", { labels: childLabel("parent"), archivedAt: iso(NOW - DAY) }),
    conversation("child-of-archived", { labels: childLabel("archived-parent") }),
    conversation("cycle-a", { workspaceId: "cycle", labels: childLabel("cycle-b") }),
    conversation("cycle-b", { workspaceId: "cycle", labels: childLabel("cycle-a") }),
    conversation("unrelated-hidden", { workspaceId: "child-workspace" }),
  ];
  const waiting = tail([assistantRow(TWO, NOW - HOUR)]);
  const pages = new Map([...visible, ...hidden].map(({ agent }) => [agent.id, waiting]));
  pages.set("answered", tail([assistantRow(TWO, NOW - HOUR), userRow("1A 2B", NOW - MINUTE)]));
  const paseo = fakePaseo(visible, pages);
  paseo.agents.list = async ({ filter }) => ({
    entries: filter.includeBackground ? [...visible, ...hidden] : visible,
    pageInfo: { hasMore: false },
  });
  const handler = unansweredHandler({
    now: () => NOW,
    cache: false,
    agentPlacements: new Map([
      ["child", { parentAgentId: "parent", background: false }],
      ["hook-helper", { parentAgentId: "parent", background: true }],
    ]),
  });
  const answer = await handler({}, { paseo });
  assert.deepEqual(answer.rows.map(row => row.agentId), ["child", "grandchild", "same-workspace"]);
  assert.deepEqual(answer.rows.map(row => row.workspaceId), Array(3).fill("parent-workspace"));
  assert.deepEqual(answer.rows[0].parent, { agentId: "parent", title: "Planning" });
  assert.equal(answer.rows[0].title, "API review");
  assert.equal(answer.rows[0].conversationWorkspaceId, "child-workspace");
  assert.deepEqual(answer.rows[1].parent, { agentId: "child", title: "API review" });
  assert.deepEqual(paseo.reads.map(read => read.id).sort(), ["answered", "child", "grandchild", "same-workspace"]);
  assert.deepEqual([...answer.listedConversations].sort(), ["answered", "child", "grandchild", "same-workspace"]);
});

test("a parent beyond the recent directory is fetched for placement, not for its timeline", async () => {
  const child = conversation("child", {
    labels: { "paseo.parent-agent-id": "old-parent" }, workspaceId: "child-workspace",
  });
  const parent = conversation("old-parent", {
    title: "Planning", workspaceId: "parent-workspace", updatedAt: iso(NOW - 10 * DAY),
  });
  const paseo = fakePaseo([child], new Map([["child", tail([assistantRow(TWO, NOW - HOUR)])]]));
  const snapshots = [];
  const ref = paseo.agents.ref;
  paseo.agents.ref = id => ({
    ...ref(id),
    async refresh() {
      snapshots.push(id);
      return id === "old-parent" ? parent : null;
    },
  });
  const handler = unansweredHandler({ now: () => NOW, cache: false, agentPlacements: new Map() });
  const { rows } = await handler({}, { paseo });
  assert.deepEqual(snapshots, ["old-parent"]);
  assert.deepEqual(paseo.reads.map(read => read.id), ["child"]);
  assert.equal(rows[0].workspaceId, "parent-workspace");
  assert.deepEqual(rows[0].parent, { agentId: "old-parent", title: "Planning" });
});

test("an old foreground child's question appears only in the answer queue", async () => {
  const old = NOW - 8 * DAY;
  const parent = conversation("parent", { workspaceId: "parent-workspace" });
  const child = conversation("child", {
    workspaceId: "child-workspace", updatedAt: iso(old), lastUserMessageAt: iso(old),
  });
  const paseo = fakePaseo([parent], new Map([["child", tail([assistantRow(TWO, old)])]]));
  paseo.agents.list = async ({ filter }) => ({
    entries: filter.includeBackground ? [parent, child] : [parent],
    pageInfo: { hasMore: false },
  });
  const handler = unansweredHandler({
    now: () => NOW, cache: false,
    agentPlacements: new Map([["child", { parentAgentId: "parent", background: false }]]),
  });

  const ordinary = await handler({}, { paseo });
  assert.deepEqual(ordinary.rows, []);
  assert.equal(ordinary.listedConversations.includes("child"), false);
  const queue = await handler({ queue: true }, { paseo });
  assert.equal(queue.directoryPartial, false);
  assert.deepEqual(queue.rows.map(row => row.agentId), ["child"]);
  assert.deepEqual(queue.rows[0].parent, { agentId: "parent", title: "parent" });
  assert.equal(queue.rows[0].workspaceId, "parent-workspace");
  assert.equal(queue.rows[0].conversationWorkspaceId, "child-workspace");
});

test("a conversation whose last user message is old but whose update is recent stays in scope", async () => {
  const pages = new Map([["agent-a", tail([assistantRow(TWO, NOW - HOUR)])]]);
  const paseo = fakePaseo([
    conversation("agent-a", { lastUserMessageAt: iso(NOW - 10 * DAY), updatedAt: iso(NOW - HOUR) }),
  ], pages);
  const handler = unansweredHandler({ now: () => NOW, cache: false });
  const answer = await handler({}, { paseo });
  assert.deepEqual(answer.rows.map(row => row.agentId), ["agent-a"]);
});

test("the queue walks older directory pages without changing the recent-list cache", async () => {
  const recent = conversation("recent", { updatedAt: iso(NOW - HOUR), lastUserMessageAt: iso(NOW - HOUR) });
  const old = conversation("old", { updatedAt: iso(NOW - 9 * DAY), lastUserMessageAt: iso(NOW - 9 * DAY) });
  const oldest = conversation("oldest", { updatedAt: iso(NOW - 10 * DAY), lastUserMessageAt: iso(NOW - 10 * DAY) });
  const paseo = fakePaseo([], new Map([
    ["recent", tail([assistantRow(TWO, NOW - HOUR)])],
    ["old", tail([assistantRow(TWO, NOW - 9 * DAY)])],
    ["oldest", tail([assistantRow(TWO, NOW - 10 * DAY)])],
  ]));
  const cursors = [];
  paseo.agents.list = async ({ page }) => {
    cursors.push(page.cursor ?? null);
    return page.cursor
      ? { entries: [oldest], pageInfo: { hasMore: false } }
      : { entries: [recent, old], pageInfo: { hasMore: true, nextCursor: "next" } };
  };
  const handler = unansweredHandler({ now: () => NOW });
  const ids = answer => answer.rows.map(row => row.agentId);
  const recentList = await handler({}, { paseo });
  assert.deepEqual(ids(recentList), ["recent"]);
  assert.equal(recentList.rows[0].replyText, undefined);
  const queue = await handler({ queue: true }, { paseo });
  assert.deepEqual(ids(queue), ["oldest", "old", "recent"]);
  assert.deepEqual(queue.rows.map(row => row.replyText), [TWO, TWO, TWO]);
  assert.deepEqual(ids(await handler({}, { paseo })), ["recent"]);
  // Every poll now walks older pages because pending approvals may sit on an old
  // conversation; the queue still leaves the recent answer and its rows alone.
  assert.deepEqual(cursors, [null, "next", null, "next"]);
});

test("a read that fails is named as unchecked, never guessed as answered", async () => {
  const pages = new Map([
    ["agent-a", tail([], { error: "timeline unavailable" })],
    ["agent-b", tail([], { staleCursor: true })],
  ]);
  const paseo = fakePaseo([conversation("agent-a"), conversation("agent-b")], pages);
  const handler = unansweredHandler({ now: () => NOW, cache: false });
  const answer = await handler({}, { paseo });
  assert.deepEqual(answer.rows, []);
  assert.deepEqual(answer.unchecked.map(row => row.agentId), ["agent-a", "agent-b"]);
});

test("a recheck bypasses the full answer cache and reads only eligible requested timelines", async () => {
  const pages = new Map([
    ["already-checked", tail([assistantRow(SINGLE, NOW - HOUR)])],
    ["retry", tail([], { error: "timeline unavailable" })],
  ]);
  const paseo = fakePaseo([
    conversation("already-checked"),
    conversation("retry"),
    conversation("old", { updatedAt: iso(NOW - 8 * DAY), lastUserMessageAt: iso(NOW - 8 * DAY) }),
    conversation("running", { status: "running" }),
    conversation("archived", { archivedAt: iso(NOW - DAY) }),
  ], pages);
  const handler = unansweredHandler({ now: () => NOW });
  const full = await handler({}, { paseo });
  assert.deepEqual(full.unchecked.map(row => row.agentId), ["retry"]);
  pages.set("retry", tail([assistantRow(TWO, NOW - HOUR)]));
  paseo.reads.length = 0;

  const input = rules.historyUnansweredRpc.input.parse({
    recheckAgentIds: ["retry", "retry", "old", "running", "archived", "missing"],
  });
  const rechecked = await handler(input, { paseo });
  assert.deepEqual(paseo.reads.map(read => read.id), ["retry"]);
  assert.deepEqual(rechecked.listedConversations, ["retry"]);
  assert.deepEqual(rechecked.checkedConversations, ["retry"]);
  assert.deepEqual(rechecked.rows.map(row => row.agentId), ["retry"]);
  assert.deepEqual(rechecked.unchecked, []);
  assert.equal(rechecked.permissions, undefined, "approvals are not part of the recheck");

  assert.deepEqual((await handler({}, { paseo })).rows.map(row => row.agentId), ["already-checked", "retry"],
    "a later full poll neither reuses the old unchecked list nor treats the subset as a full answer");
});

test("an empty recheck does not list the directory or touch any timeline", async () => {
  const paseo = fakePaseo([conversation("agent-a")], new Map());
  paseo.agents.list = async () => assert.fail("an empty recheck must not list");
  const answer = await unansweredHandler({ now: () => NOW, cache: false })({ recheckAgentIds: [] }, { paseo });
  assert.deepEqual(answer.rows, []);
  assert.deepEqual(answer.unchecked, []);
  assert.deepEqual(paseo.reads, []);
});

test("a recheck uses the recent scan's per-read cap and leaves a timed-out target unchecked", async () => {
  const clock = createVirtualClock(NOW);
  let release;
  const paseo = fakePaseo([conversation("retry"), conversation("other")], new Map([
    ["retry", () => new Promise(resolve => { release = resolve; })],
  ]));
  const handler = unansweredHandler({ now: clock.now, timers: clock, cache: false });
  const pending = handler({ recheckAgentIds: ["retry"] }, { paseo });
  await flush();
  assert.deepEqual(paseo.reads.map(read => read.id), ["retry"]);
  const answer = await clock.drive(pending);
  assert.deepEqual(answer.unchecked, [{ agentId: "retry", title: "retry", workspaceId: null }]);
  assert.equal(answer.readMs, rules.UNANSWERED_READ_CAP_MS);
  release(tail([]));
  await flush();
});

test("a read past the deadline is cut off and named unchecked", async () => {
  const pages = new Map([["agent-a", () => new Promise(() => {})]]);
  const paseo = fakePaseo([recentConversation("agent-a")], pages);
  const handler = unansweredHandler({ now: Date.now, cache: false, budgetMs: 40 });
  const started = Date.now();
  const answer = await handler({}, { paseo });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1_000, `the answer must not wait for the slow read (${elapsed} ms)`);
  assert.deepEqual(answer.rows, []);
  assert.deepEqual(answer.unchecked.map(row => row.agentId), ["agent-a"]);
});

test("a read slower than the deadline is cut off", async () => {
  const pages = new Map([["agent-a", () => new Promise(resolve => {
    setTimeout(() => resolve(tail([assistantRow(TWO, NOW - HOUR)])), 150);
  })]]);
  const paseo = fakePaseo([recentConversation("agent-a")], pages);
  const handler = unansweredHandler({ now: Date.now, cache: false, budgetMs: 40 });
  const answer = await handler({}, { paseo });
  assert.deepEqual(answer.rows, [], "a read that finishes after the deadline is not used");
  assert.deepEqual(answer.unchecked.map(row => row.agentId), ["agent-a"]);
});

test("a timed-out read is shared with the next poll, not duplicated", async () => {
  let release;
  const page = tail([assistantRow(TWO, NOW - HOUR)]);
  const gated = new Promise(resolve => { release = () => resolve(page); });
  const pages = new Map([["agent-a", () => gated]]);
  const paseo = fakePaseo([recentConversation("agent-a")], pages);
  const handler = unansweredHandler({ now: Date.now, cache: true, budgetMs: 40 });
  const first = await handler({}, { paseo });
  assert.deepEqual(first.rows, []);
  assert.deepEqual(first.unchecked.map(row => row.agentId), ["agent-a"]);
  assert.equal(serverModule.unansweredInflightCount(), 1,
    "the abandoned read stays shared so the next poll does not duplicate it");
  // A fresh request bypasses the short whole-answer reuse, which is what a real turn-end or
  // a later poll after the reuse window does; the shared read must still be reused.
  const second = await handler({ fresh: true }, { paseo });
  assert.deepEqual(second.unchecked.map(row => row.agentId), ["agent-a"]);
  assert.equal(paseo.reads.length, 1, "the next poll waited on the same host read");
  release();
  await new Promise(resolve => setImmediate(resolve));
  const third = await handler({ fresh: true }, { paseo });
  assert.deepEqual(third.rows.map(row => row.agentId), ["agent-a"],
    "once the host answers, the next poll reads the page");
  assert.equal(serverModule.unansweredInflightCount(), 0);
});

test("a read the answer abandoned does not write its late result to the cache", async () => {
  const page = tail([assistantRow(TWO, NOW - HOUR)]);
  const pages = new Map([["agent-a", () => new Promise(resolve => {
    setTimeout(() => resolve(page), 200);
  })]]);
  const paseo = fakePaseo([recentConversation("agent-a")], pages);
  const handler = unansweredHandler({ now: Date.now, cache: true, budgetMs: 40 });
  const first = await handler({}, { paseo });
  assert.deepEqual(first.rows, []);
  await new Promise(resolve => setTimeout(resolve, 220));
  assert.equal(serverModule.unansweredCacheStats().conversations, 0,
    "a read the answer abandoned must not write the cache when it finally settles");
});

test("the directory listing is held to the same deadline", async () => {
  const paseo = {
    agents: {
      async list() { return new Promise(() => {}); },
      ref() { return { timeline: { async refetch() { return tail([]); } } }; },
    },
  };
  const handler = unansweredHandler({ now: Date.now, cache: false, budgetMs: 40 });
  const started = Date.now();
  const answer = await handler({}, { paseo });
  assert.ok(Date.now() - started < 1_000);
  assert.deepEqual(answer.rows, []);
  assert.equal(answer.directoryPartial, true);
  assert.deepEqual(answer.unchecked, []);
});

test("a slow read spends only its own cap and the later candidates are still read", async () => {
  // The deadline is driven by a fake clock and a fake timer, never by elapsed wall time: a
  // loaded CI machine must not let agent-c finish inside the budget.
  let clock = NOW;
  const timers = {
    pending: [],
    setTimeout(callback, delayMs) {
      const handle = { callback, delayMs, cleared: false };
      this.pending.push(handle);
      return handle;
    },
    clearTimeout(handle) { handle.cleared = true; },
  };
  const hang = () => {
    setImmediate(() => {
      const handle = [...timers.pending].reverse().find(entry => !entry.cleared);
      if (!handle) return;
      handle.cleared = true;
      clock += handle.delayMs;
      handle.callback();
    });
    return new Promise(() => {});
  };
  const pages = new Map([
    ["agent-a", tail([assistantRow(TWO, NOW - HOUR)])],
    ["agent-b", hang],
    ["agent-c", tail([assistantRow(THREE, NOW - HOUR)])],
  ]);
  // Fixed activity stamps, not `recentConversation` (which reads the real clock); the order is
  // by activity and then by agent id, so the hang is always read among the first lanes no
  // matter how loaded the machine is.
  const paseo = fakePaseo([conversation("agent-a"), conversation("agent-b"), conversation("agent-c")], pages);
  const handler = unansweredHandler({ now: () => clock, cache: false, budgetMs: 50, timers });
  const answer = await handler({}, { paseo });
  assert.deepEqual(answer.rows.map(row => row.agentId), ["agent-a", "agent-c"],
    "the hang spent its own cap; the candidate behind it was still read");
  assert.deepEqual(answer.unchecked.map(row => row.agentId), ["agent-b"]);
});

// ---------------------------------------------------------------------------
// Rule 6 against origin/main: every scenario reads at least as many rows.
// ---------------------------------------------------------------------------

/**
 * Origin/main's row counts for these exact candidates and latencies, measured with the
 * review's own probe against `origin/main` (ee1fa8f). The fix must never do worse than the
 * release this branch replaces.
 */
const ORIGIN_ROWS = {
  /** 10 candidates, 200 ms each, 1500 ms screen budget. */
  tenAt200: 7,
  /** 40 candidates, 100 ms each, 1500 ms screen budget. */
  fortyAt100: 14,
};

function budgetPaseo(clock, count, latencyMs, hangFirst = false) {
  const entries = [];
  const pages = new Map();
  for (let index = 0; index < count; index += 1) {
    const id = `agent-${String(index).padStart(2, "0")}`;
    entries.push(conversation(id));
    pages.set(id, index === 0 && hangFirst
      ? () => clock.hang()
      : () => clock.read(latencyMs, tail([assistantRow(TWO, NOW - HOUR)])));
  }
  return fakePaseo(entries, pages);
}

test("budget: ten candidates at 200 ms each are all read inside the screen budget", async () => {
  const clock = createVirtualClock(NOW);
  const paseo = budgetPaseo(clock, 10, 200);
  const handler = unansweredHandler({ now: clock.now, cache: false, budgetMs: 1500, timers: clock });
  const answer = await clock.drive(handler({}, { paseo }));
  assert.equal(answer.rows.length, 10, "four lanes read ten 200 ms pages inside 1500 ms");
  assert.ok(answer.rows.length >= ORIGIN_ROWS.tenAt200,
    `${answer.rows.length} rows is not fewer than origin/main's ${ORIGIN_ROWS.tenAt200}`);
  assert.deepEqual(answer.unchecked, []);
  assert.equal(paseo.reads.length, 10);
});

test("budget: forty candidates at 100 ms each are all read inside the screen budget", async () => {
  const clock = createVirtualClock(NOW);
  const paseo = budgetPaseo(clock, 40, 100);
  const handler = unansweredHandler({ now: clock.now, cache: false, budgetMs: 1500, timers: clock });
  const answer = await clock.drive(handler({}, { paseo }));
  assert.equal(answer.rows.length, 40, "four lanes read forty 100 ms pages inside 1500 ms");
  assert.ok(answer.rows.length >= ORIGIN_ROWS.fortyAt100,
    `${answer.rows.length} rows is not fewer than origin/main's ${ORIGIN_ROWS.fortyAt100}`);
  assert.deepEqual(answer.unchecked, []);
  assert.equal(paseo.reads.length, 40);
});

test("budget: the first read never settles and the candidates behind it are still read", async () => {
  const clock = createVirtualClock(NOW);
  const paseo = budgetPaseo(clock, 6, 100, true);
  const handler = unansweredHandler({ now: clock.now, cache: false, budgetMs: 1500, timers: clock });
  const answer = await clock.drive(handler({}, { paseo }));
  assert.equal(answer.rows.length, 5, "the five candidates after the hang were all read");
  assert.deepEqual(answer.unchecked.map(row => row.agentId), ["agent-00"]);
  assert.equal(answer.readMs, 1000, "the hang spent its one-second cap, not the whole budget");
});

test("budget: the cooldown rotates the tail so every candidate is read within three scans", async () => {
  const clock = createVirtualClock(NOW);
  const entries = [];
  const pages = new Map();
  for (let index = 0; index < 40; index += 1) {
    const id = `agent-${String(index).padStart(2, "0")}`;
    entries.push(conversation(id));
    pages.set(id, () => clock.read(200, tail([assistantRow(TWO, NOW - HOUR)])));
  }
  const paseo = fakePaseo(entries, pages);
  const handler = unansweredHandler({ now: clock.now, cache: false, budgetMs: 1500, timers: clock });
  const read = new Set();
  for (let scan = 0; scan < 3; scan += 1) {
    const before = paseo.reads.length;
    const answer = await clock.drive(handler({}, { paseo }));
    for (const entry of paseo.reads.slice(before)) read.add(entry.id);
    assert.equal(answer.rows.length, 28, `scan ${scan + 1} reads 28 pages`);
    assert.equal(answer.unchecked.length, 12, `scan ${scan + 1} names the tail unchecked`);
    // The host answers the reads the answer gave up on; their lanes must come back before the
    // next scan starts, exactly as the real host's sixty-second request timeout eventually does.
    clock.flush();
    for (let tick = 0; tick < 3; tick += 1) await new Promise(setImmediate);
    clock.advance(1_000);
  }
  assert.equal(read.size, 40, "three scans cover every conversation; the cooldown rotates the tail");
});

test("an unchanged page fingerprint reuses the answer without parsing it again", async () => {
  let clock = NOW;
  let page = tail([assistantRow(TWO, NOW - HOUR)]);
  const pages = new Map([["agent-a", () => page]]);
  const paseo = fakePaseo([conversation("agent-a")], pages);
  const handler = unansweredHandler({ now: () => clock });

  const first = await handler({}, { paseo });
  assert.deepEqual(first.rows.map(row => row.questionCount), [2]);
  assert.deepEqual(serverModule.unansweredCacheStats(), { conversations: 1, computed: 1 });

  // Past the whole-answer reuse window: this poll really reads the page again.
  clock += serverModule.UNANSWERED_ANSWER_REUSE_MS + 1;
  const second = await handler({}, { paseo });
  assert.deepEqual(second.rows.map(row => row.questionCount), [2]);
  assert.deepEqual(serverModule.unansweredCacheStats(), { conversations: 1, computed: 1 },
    "the same fingerprint must not parse the reply again");
  assert.equal(paseo.reads.length, 2, "each poll past the reuse window reads the latest page to compare");

  clock += serverModule.UNANSWERED_ANSWER_REUSE_MS + 1;
  page = tail([assistantRow(TWO, NOW - HOUR), userRow("thanks", NOW - 10 * MINUTE)]);
  const third = await handler({}, { paseo });
  assert.deepEqual(third.rows, []);
  assert.equal(serverModule.unansweredCacheStats().computed, 2, "a changed page is parsed again");
});

test("an in-place rewrite of the same page is parsed again", async () => {
  let clock = NOW;
  const entry = assistantRow("Done. Anything else?", NOW - HOUR);
  const page = tail([entry]);
  const paseo = fakePaseo([conversation("agent-a")], new Map([["agent-a", page]]));
  const handler = unansweredHandler({ now: () => clock });
  const first = await handler({}, { paseo });
  assert.deepEqual(first.rows, []);
  assert.equal(serverModule.unansweredCacheStats().computed, 1);

  entry.item.text = TWO;
  clock += serverModule.UNANSWERED_ANSWER_REUSE_MS + 1;
  const second = await handler({}, { paseo });
  assert.deepEqual(second.rows.map(row => row.questionCount), [2]);
  assert.equal(serverModule.unansweredCacheStats().computed, 2,
    "a reply hash change must invalidate the cached answer");
});

test("a host without timeline access answers unsupported instead of empty", async () => {
  const handler = unansweredHandler({ now: () => NOW });
  const answer = await handler({}, { paseo: { agents: {} } });
  assert.equal(answer.unsupported, true);
  assert.deepEqual(answer.rows, []);
});

test("a directory that stops at its page cap says so", async () => {
  const pages = Array.from({ length: 50 }, (_, index) => ({
    entries: [conversation(`agent-${index}`)],
    pageInfo: { hasMore: true, nextCursor: `c${index + 1}` },
  }));
  const paseo = {
    agents: {
      async list(options) {
        const index = typeof options.page?.cursor === "string" ? Number(options.page.cursor.slice(1)) : 0;
        return pages[index];
      },
      ref() { return { timeline: { async refetch() { return tail([]); } } }; },
    },
  };
  const handler = unansweredHandler({ now: () => NOW, cache: false });
  const answer = await handler({}, { paseo });
  assert.equal(answer.directoryPartial, true);
  assert.equal(answer.rows.length, 0);
  assert.equal(answer.checkedConversations.length, 50, "every completed page contributes candidates");
});

test("the scan asks for live conversations and stops the walk at the window edge", async () => {
  let calls = 0;
  const paseo = {
    agents: {
      async list(options) {
        calls += 1;
        assert.deepEqual(options.filter, { includeArchived: false },
          "archived conversations are out of scope, so the host is not asked to page through them");
        return {
          entries: [conversation("agent-old", {
            updatedAt: iso(NOW - 8 * DAY),
            lastUserMessageAt: iso(NOW - 8 * DAY),
          })],
          pageInfo: { hasMore: true, nextCursor: "c1" },
        };
      },
      ref() { return { timeline: { async refetch() { return tail([]); } } }; },
    },
  };
  const answer = await serverModule.scanUnansweredQuestions({ paseo, now: () => NOW, cache: false, budgetMs: 1500 });
  assert.equal(calls, 1, "a page older than seven days ends the walk");
  assert.equal(answer.directoryPartial, false);
  assert.deepEqual(answer.rows, []);
});

test("a second scan inside the reuse window lists the directory once", async () => {
  let clock = NOW;
  let calls = 0;
  const paseo = {
    agents: {
      async list() {
        calls += 1;
        return { entries: [conversation("agent-a")], pageInfo: { hasMore: false } };
      },
      ref() { return { timeline: { async refetch() { return tail([assistantRow(TWO, NOW - HOUR)]) } } }; },
    },
  };
  const handler = unansweredHandler({ now: () => clock, cache: false });
  const first = await handler({}, { paseo });
  const second = await handler({}, { paseo });
  assert.equal(calls, 1, "the second scan reused the same directory answer");
  assert.deepEqual(first.rows.map(row => row.agentId), ["agent-a"]);
  assert.deepEqual(second.rows.map(row => row.agentId), ["agent-a"]);
  clock += 6_000;
  await handler({}, { paseo });
  assert.equal(calls, 2, "a directory answer older than the reuse window is read again");
});

test("a screen answer is reused for thirty seconds, and a turn-end request bypasses it", async () => {
  let clock = NOW;
  const reads = [];
  let lists = 0;
  const paseo = {
    agents: {
      async list() {
        lists += 1;
        return { entries: [conversation("agent-a")], pageInfo: { hasMore: false } };
      },
      ref() {
        return {
          timeline: {
            async refetch() {
              reads.push(clock);
              return tail([assistantRow(TWO, NOW - HOUR)]);
            },
          },
        };
      },
    },
  };
  const handler = unansweredHandler({ now: () => clock });
  const first = await handler({}, { paseo });
  assert.deepEqual(first.rows.map(row => row.agentId), ["agent-a"]);
  assert.equal(reads.length, 1);
  assert.equal(lists, 1);

  clock += serverModule.UNANSWERED_ANSWER_REUSE_MS - 1;
  const second = await handler({}, { paseo });
  assert.deepEqual(second.rows, first.rows, "the same answer is served without reading again");
  assert.equal(reads.length, 1, "a second client inside the window costs no timeline read");
  assert.equal(lists, 1);

  const afterTurn = await handler({ fresh: true }, { paseo });
  assert.deepEqual(afterTurn.rows.map(row => row.agentId), ["agent-a"]);
  assert.equal(reads.length, 2, "a turn-end request always reads again");
  assert.equal(lists, 2, "and always re-lists the directory");
});

test("a turn from an agent outside the reused directory asks for a fresh listing", async () => {
  let calls = 0;
  const paseo = {
    agents: {
      async list() {
        calls += 1;
        return { entries: [conversation("agent-a")], pageInfo: { hasMore: false } };
      },
      ref() { return { timeline: { async refetch() { return tail([]); } } }; },
    },
  };
  const scan = options => serverModule.scanUnansweredQuestions({
    paseo, now: () => NOW, budgetMs: 1000, cache: false, ...options,
  });
  await scan({});
  await scan({});
  assert.equal(calls, 1);
  await scan({ requireAgentId: "agent-new" });
  assert.equal(calls, 2, "the new conversation was not in the reused answer, so it was listed again");
});

test("a turn-end scan re-lists when the reused directory still says the agent is running", async () => {
  let clock = NOW;
  let status = "running";
  let calls = 0;
  const paseo = {
    agents: {
      async list() {
        calls += 1;
        return { entries: [conversation("agent-a", { status })], pageInfo: { hasMore: false } };
      },
      ref() { return { timeline: { async refetch() { return tail([assistantRow(TWO, NOW - HOUR)]); } } }; },
    },
  };
  const scan = options => serverModule.scanUnansweredQuestions({
    paseo, now: () => clock, budgetMs: 1000, cache: false, ...options,
  });
  // The minute scan lists while the turn is running; that row is a candidate for nobody.
  assert.deepEqual((await scan({})).rows, []);
  assert.equal(calls, 1);
  // The turn ends one second later; the reused row still says running and must not be trusted.
  status = "idle";
  clock += 1_000;
  const afterTurn = await scan({ requireAgentId: "agent-a" });
  assert.equal(calls, 2, "the reused directory predates the turn that just ended");
  assert.deepEqual(afterTurn.rows.map(row => row.agentId), ["agent-a"]);
});

// ---------------------------------------------------------------------------
// The client's source wrapper.
// ---------------------------------------------------------------------------

test("history source exposes the unanswered method only when the host has it", async () => {
  const missing = sourceModule.createHistorySource({
    days: async () => ({}),
    day: async () => ({}),
  });
  assert.equal(missing.unansweredAvailable, false);
  assert.equal((await missing.unanswered()).status, "unsupported");

  const ready = sourceModule.createHistorySource({
    days: async () => ({}),
    day: async () => ({}),
    unanswered: async () => ({ rows: [], unchecked: [], directoryPartial: false, unsupported: false, readMs: 0 }),
  });
  assert.equal(ready.unansweredAvailable, true);
  const answer = await ready.unanswered();
  assert.equal(answer.status, "ready");
  assert.deepEqual(answer.snapshot.rows, []);

  const broken = sourceModule.createHistorySource({
    days: async () => ({}),
    day: async () => ({}),
    unanswered: async () => ({ rows: "not rows" }),
  });
  assert.equal((await broken.unanswered()).status, "error");
});

// ---------------------------------------------------------------------------
// The page's refresh loop.
// ---------------------------------------------------------------------------

function fakeTimers() {
  const scheduled = [];
  const cleared = [];
  clockModule.setMyMessagesTimers({
    set(callback, ms) { scheduled.push({ callback, ms }); return scheduled.length; },
    clear(handle) { cleared.push(handle); },
  });
  return { scheduled, cleared };
}

const settle = () => new Promise(resolve => setImmediate(resolve));
const flush = async () => { await settle(); await settle(); await settle(); };

test("the block reads once on mount, every sixty seconds, and stops on leave", async t => {
  t.after(() => clockModule.setMyMessagesTimers(null));
  const timers = fakeTimers();
  let calls = 0;
  const row = { agentId: "agent-a", title: "Plan talk", askedAt: NOW - HOUR, questionCount: 2, firstQuestionTitle: "Which plan?" };
  const feed = feedModule.createMyMessagesUnansweredFeed(async () => {
    calls += 1;
    return { status: "ready", snapshot: { rows: [row], unchecked: [], directoryPartial: false } };
  });
  const published = [];
  const session = feed.mount({ publish: snapshot => published.push(snapshot) });
  await session.ready;
  assert.equal(calls, 1);
  assert.equal(published.at(-1).status, "ready");
  assert.deepEqual(published.at(-1).rows, [row]);
  assert.equal(timers.scheduled.length, 1);
  assert.ok(timers.scheduled[0].ms <= feedModule.UNANSWERED_REFRESH_MS);
  assert.ok(timers.scheduled[0].ms >= feedModule.UNANSWERED_REFRESH_MS - 1_000,
    `next wait ${timers.scheduled[0].ms} ms`);
  assert.equal(feedModule.UNANSWERED_REFRESH_MS, 60_000);

  timers.scheduled[0].callback();
  await flush();
  assert.equal(calls, 2, "the open page asks again after a minute");
  assert.equal(timers.scheduled.length, 2);

  session.stop();
  assert.equal(timers.cleared.length, 1);
  const before = published.length;
  timers.scheduled[1].callback();
  await flush();
  assert.equal(calls, 2, "a stopped page does not read");
  assert.equal(published.length, before, "a stopped page publishes nothing");
});

test("a read that lands after the page closes is ignored", async t => {
  t.after(() => clockModule.setMyMessagesTimers(null));
  fakeTimers();
  let release;
  const feed = feedModule.createMyMessagesUnansweredFeed(() => new Promise(resolve => { release = resolve; }));
  const published = [];
  const session = feed.mount({ publish: snapshot => published.push(snapshot) });
  await settle();
  session.stop();
  release({ status: "ready", snapshot: { rows: [ROW], unchecked: [], directoryPartial: false } });
  await flush();
  assert.equal(published.length, 1);
  assert.equal(published[0].status, "reading");
});

test("the standalone list sends known approval IDs and clears checked rows from a partial answer", async t => {
  t.after(() => clockModule.setMyMessagesTimers(null));
  const timers = fakeTimers();
  const approval = { agentId: "a", workspaceId: "w1", since: null, toolName: null, title: "Run" };
  const requests = [];
  const source = sourceModule.createHistorySource({
    days: async () => ({}),
    day: async () => ({}),
    async unanswered(input) {
      requests.push(input);
      return requests.length === 1 ? { rows: [], permissions: [approval] }
        : { rows: [], permissions: [], directoryPartial: true, approvalCheckedConversations: ["a"] };
    },
  });
  const feed = feedModule.createMyMessagesUnansweredFeed(source.unanswered);
  const published = [];
  const session = feed.mount({ publish: snapshot => published.push(snapshot) });
  t.after(session.stop);
  await session.ready;
  assert.deepEqual(published.at(-1).permissions, [approval]);
  timers.scheduled[0].callback();
  await flush();
  assert.deepEqual(requests, [{}, { knownApprovalIds: ["a"] }]);
  assert.deepEqual(published.at(-1).permissions, []);
});

test("a host without the method publishes unsupported and schedules nothing", async t => {
  t.after(() => clockModule.setMyMessagesTimers(null));
  const timers = fakeTimers();
  const feed = feedModule.createMyMessagesUnansweredFeed(null);
  const published = [];
  const session = feed.mount({ publish: snapshot => published.push(snapshot) });
  await session.ready;
  assert.deepEqual(published, [{ status: "unsupported", rows: [], unchecked: [], directoryPartial: false, stale: false }]);
  assert.equal(timers.scheduled.length, 0);
  session.stop();
});

test("a failed refresh keeps the last good rows and marks them stale", async t => {
  t.after(() => clockModule.setMyMessagesTimers(null));
  const timers = fakeTimers();
  let call = 0;
  const feed = feedModule.createMyMessagesUnansweredFeed(async () => {
    call += 1;
    if (call === 1) return { status: "ready", snapshot: { rows: [ROW], unchecked: [{ agentId: "agent-b", title: "Slow" }], directoryPartial: true } };
    return { status: "error" };
  });
  const published = [];
  const session = feed.mount({ publish: snapshot => published.push(snapshot) });
  await session.ready;
  assert.deepEqual(published.at(-1).rows, [ROW]);
  assert.deepEqual(published.at(-1).unchecked, [{ agentId: "agent-b", title: "Slow" }]);
  assert.equal(published.at(-1).directoryPartial, true);
  assert.equal(published.at(-1).stale, false);

  timers.scheduled[0].callback();
  await flush();
  assert.equal(published.at(-1).stale, true, "a failed refresh is marked stale");
  assert.deepEqual(published.at(-1).rows, [ROW], "the last good rows stay");
  assert.deepEqual(published.at(-1).unchecked, [{ agentId: "agent-b", title: "Slow" }]);
});

test("a malformed page is unchecked, not a failed answer", async () => {
  const paseo = fakePaseo([conversation("agent-a")], new Map([
    ["agent-a", { entries: [null], hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null, epoch: "e" }],
  ]));
  const handler = unansweredHandler({ now: () => NOW, cache: false });
  const answer = await handler({}, { paseo });
  assert.deepEqual(answer.rows, []);
  assert.deepEqual(answer.unchecked.map(row => row.agentId), ["agent-a"]);
});

test("a ready answer that says unsupported is treated as unsupported", async t => {
  t.after(() => clockModule.setMyMessagesTimers(null));
  const timers = fakeTimers();
  const feed = feedModule.createMyMessagesUnansweredFeed(async () => ({
    status: "ready",
    snapshot: { rows: [], unchecked: [], directoryPartial: false, unsupported: true, readMs: 0 },
  }));
  const published = [];
  const session = feed.mount({ publish: snapshot => published.push(snapshot) });
  await session.ready;
  assert.equal(published.at(-1).status, "unsupported");
  assert.equal(timers.scheduled.length, 1);
});

test("a slow read shortens the next wait so the cadence stays sixty seconds", async t => {
  t.after(() => clockModule.setMyMessagesTimers(null));
  const timers = fakeTimers();
  const feed = feedModule.createMyMessagesUnansweredFeed(async () => {
    await new Promise(resolve => setTimeout(resolve, 25));
    return { status: "ready", snapshot: { rows: [ROW], unchecked: [], directoryPartial: false } };
  });
  const session = feed.mount({ publish: () => {} });
  await session.ready;
  assert.ok(timers.scheduled[0].ms < 60_000, `next wait ${timers.scheduled[0].ms} ms`);
  assert.ok(timers.scheduled[0].ms > 59_000, `next wait ${timers.scheduled[0].ms} ms`);
});

test("the page block reads the shared badge store and opens no second poll", async t => {
  t.after(() => clockModule.setMyMessagesTimers(null));
  fakeTimers();
  let storeRequests = 0;
  const stopStore = badgesModule.startUnansweredBadges({
    request: async () => {
      storeRequests += 1;
      return {
        rows: [ROW], unchecked: [], checkedConversations: [ROW.agentId],
        directoryPartial: false, unsupported: false, readMs: 0,
      };
    },
    agents: { list: async () => ({ entries: [{ agent: { id: "agent-a", workspaceId: "w1" } }] }) },
    isEnabled: () => true,
    subscribeEnabled: () => () => {},
    timers: { set() { return 1; }, clear() {} },
    isDocumentVisible: () => true,
    subscribeVisibility: () => () => {},
  });
  t.after(stopStore);
  await badgesModule.unansweredBadgesReady();

  let ownRequests = 0;
  const feed = feedModule.createMyMessagesUnansweredFeed(async () => {
    ownRequests += 1;
    return { status: "error" };
  });
  const published = [];
  const session = feed.mount({ publish: snapshot => published.push(snapshot) });
  await session.ready;
  assert.equal(storeRequests, 1);
  assert.equal(ownRequests, 0, "the block must not open its own history source");
  assert.deepEqual(published.at(-1).rows, [ROW]);
  assert.equal(published.at(-1).status, "ready");
  assert.equal(published.at(-1).stale, false);
  session.stop();
});

test("the shared feed waits for its first answer and routes the recheck through the badge store", async t => {
  const targets = [{ agentId: ROW.agentId, title: ROW.title }];
  let resolveFirst;
  const first = new Promise(resolve => { resolveFirst = resolve; });
  const calls = [];
  const stopStore = badgesModule.startUnansweredBadges({
    request: async input => {
      calls.push(input);
      if (!input) return first;
      return unansweredResult([ROW], { checkedConversations: [ROW.agentId] });
    },
    isEnabled: () => true,
    subscribeEnabled: () => () => {},
    timers: { set() { return 1; }, clear() {} },
    isDocumentVisible: () => true,
    subscribeVisibility: () => () => {},
  });
  t.after(stopStore);
  const feed = feedModule.createMyMessagesUnansweredFeed(async () => {
    assert.fail("the page must not open its fallback source");
  });
  const published = [];
  const session = feed.mount({ publish: snapshot => published.push(snapshot) });
  t.after(session.stop);
  assert.equal(published.at(-1).status, "reading");
  resolveFirst(unansweredResult([], { unchecked: targets }));
  await badgesModule.unansweredBadgesReady();
  assert.equal(published.at(-1).status, "ready");
  assert.deepEqual(published.at(-1).unchecked, targets);

  await feed.recheckUnchecked([ROW.agentId]);
  assert.deepEqual(calls, [undefined, { recheckAgentIds: [ROW.agentId] }]);
  assert.deepEqual(published.at(-1).rows, [ROW]);
  assert.deepEqual(published.at(-1).unchecked, []);
  assert.equal(published.at(-1).stale, false);
});

test("the shared block shows a row again when the store rescans after an unarchive", async t => {
  t.after(() => clockModule.setMyMessagesTimers(null));
  fakeTimers();
  let rows = [];
  let handler = null;
  const pending = new Map();
  let nextId = 0;
  const stopStore = badgesModule.startUnansweredBadges({
    request: async () => ({
      rows, unchecked: [], checkedConversations: ["agent-a"],
      directoryPartial: false, unsupported: false, readMs: 0,
    }),
    agents: {
      list: async () => ({
        entries: [{ agent: { id: "agent-a", workspaceId: "w1", status: "idle", archivedAt: "2026-01-01T00:00:00.000Z" } }],
      }),
      subscribe(listener) {
        handler = listener;
        return () => {};
      },
    },
    isEnabled: () => true,
    subscribeEnabled: () => () => {},
    timers: {
      set(callback, ms) {
        const id = ++nextId;
        pending.set(id, { callback, ms });
        return id;
      },
      clear(id) { pending.delete(id); },
    },
    isDocumentVisible: () => true,
    subscribeVisibility: () => () => {},
  });
  t.after(stopStore);
  await badgesModule.unansweredBadgesReady();

  const requests = [];
  const feed = feedModule.createMyMessagesUnansweredFeed(async options => {
    requests.push(options);
    return { status: "ready", snapshot: { rows: [], unchecked: [], directoryPartial: false } };
  });
  const published = [];
  const session = feed.mount({ publish: snapshot => published.push(snapshot) });
  t.after(session.stop);
  await session.ready;
  assert.deepEqual(published.at(-1).rows, [], "the archived conversation is absent at first");

  rows = [ROW];
  handler({ kind: "upsert", agent: { id: "agent-a", workspaceId: "w1", status: "idle", archivedAt: null } });
  for (const [, item] of [...pending]) {
    if (item.ms <= badgesModule.UNANSWERED_BADGE_TURN_END_DELAY_MS) item.callback();
  }
  await badgesModule.activeUnansweredBadgeStore().idle();
  await flush();
  assert.deepEqual(published.at(-1).rows, [ROW],
    "the same page block shows the restored row without a remount");
  assert.equal(requests.length, 0, "the block still reads only the shared store");
});

// ---------------------------------------------------------------------------
// The screen block.
// ---------------------------------------------------------------------------

const FROZEN = NOW;
const screenProps = {
  host: { id: "host", label: "Host" },
  layout: { compact: false, platform: "web" },
  theme: { colors: {} },
  params: {},
};

const BASE_PREFERENCES = {
  answerStyle: "none", savedReplies: [], autoFillAnswer: true, showJumpChips: false,
  keepItemLineBreaks: false, dismissedOptionReplies: [], delegatedTools: "", delegatedCodeBlocks: "",
  hiddenTools: "", foldMessagePrefixes: "", enhancedUserBubble: true, assistantMarkdown: true,
  markdownVariant: "document", textScale: 1, foldFinishedSteps: true, foldLongOutputAfter: 15,
  collapsedStepAction: "inline", accent: "blue", customAccentEnabled: false, frostedGlass: false,
};

const DARK_THEME = {
  surface0: "#101418", foreground: "#e6edf3", foregroundMuted: "#8b949e",
  accent: "#3b82f6", accentForeground: "#ffffff", statusDanger: "#f85149",
};

function dayKey() {
  const date = new Date(FROZEN);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function daysResult() {
  return {
    days: [{ day: dayKey(), count: 1 }],
    firstDay: dayKey(), lastDay: dayKey(),
    fastConversations: 1, slowConversationIds: [], skippedDatabases: [],
    directoryPartial: false, fromCache: 0, readMs: 1,
  };
}

function unansweredResult(rows, extras = {}) {
  return { rows, unchecked: [], directoryPartial: false, unsupported: false, readMs: 1, ...extras };
}

function screenRow(index, askedAt = NOW - (index + 1) * HOUR) {
  return {
    agentId: `agent-${index}`,
    title: `Conversation ${index}`,
    askedAt,
    questionCount: index === 0 ? 2 : 1,
    firstQuestionTitle: index === 0 ? "Which plan?" : `Question ${index}`,
    // The reminder snooze keys on this replay-stable identity, not the page instant.
    replyFingerprint: `fingerprint-${index}`,
    lastUserMessageAt: NOW - (index + 2) * HOUR,
  };
}

/** A feed that publishes one fixed snapshot, for direct component tests. */
function staticFeed(snapshot) {
  return {
    mount({ publish }) {
      publish(snapshot);
      return { ready: Promise.resolve(), stop() {} };
    },
    stop() {},
  };
}

function screenFixture(t, options = {}) {
  const {
    locale = "en", compact = false, unanswered = async () => unansweredResult([]),
    preferences = {}, realTheme = false, navigation, approvalAgents, clientHost,
  } = options;
  const registered = [];
  const paseo = {
    agents: approvalAgents ?? {
      ref: () => ({ timeline: { async refetch() { return { entries: [], hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null }; } } }),
    },
  };
  const harnessOptions = {
    paseo,
    locale,
    ui: { SidebarRow: "Host.SidebarRow" },
    historyRpc: {
      days: async () => daysResult(),
      day: async () => ({ rows: [], counted: [], directoryPartial: false, fromCache: 0 }),
      search: async () => ({ total: 0, results: [], truncated: false, unreadableMonths: [], archiveError: false }),
      unanswered: async input => unanswered(input),
    },
    preferences: { ...BASE_PREFERENCES, ...preferences },
    storeRedraw: true,
  };
  if (clientHost) harnessOptions.mountClient = false;
  if (realTheme) {
    harnessOptions.themeTokens = true;
    harnessOptions.themeColors = DARK_THEME;
  }
  const h = createToolHarness("web", harnessOptions);
  const clock = h.load("client/my-messages-clock.ts");
  let clockNow = FROZEN;
  clock.setMyMessagesClock(() => clockNow);
  const timers = { scheduled: [], cleared: [] };
  clock.setMyMessagesTimers({
    set(callback, ms) { timers.scheduled.push({ callback, ms }); return timers.scheduled.length; },
    clear(handle) { timers.cleared.push(handle); },
  });
  t.after(async () => {
    const errors = [];
    for (const step of [
      () => h.unmount(),
      () => h.dispose(),
      () => clock.setMyMessagesClock(null),
      () => clock.setMyMessagesTimers(null),
      () => stop?.(),
    ]) {
      try {
        await step();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "test teardown failed");
  });
  const screens = new Map();
  const registrationHost = {
    addScreen(screen) { screens.set(screen.id, screen); registered.push(screen); return () => {}; },
    addSidebarHeaderItem: () => () => {},
  };
  let stop;
  stop = clientHost
    ? h.load("index.client.tsx").default({
      ...registrationHost,
      i18n: h.translations.runtime,
      paseo,
      rpc: (_, input) => unanswered(input),
      addSettingsScreen() {},
      ...clientHost,
    })
    : h.load("client/my-messages-screen-registration.tsx").registerMyMessagesScreen(registrationHost);
  const screen = [...screens.values()][0];
  const draw = () => h.draw({
    type: screen.Component,
    props: {
      ...screenProps,
      theme: { colors: realTheme ? DARK_THEME : {} },
      layout: { ...screenProps.layout, compact },
      navigation,
    },
  });
  const all = (tree, id) => h.nodes(tree, node => node.props.testID === id);
  const one = (tree, id) => all(tree, id)[0];
  const realTokens = realTheme
    ? h.load("client/components/theme-tokens.ts").buildThemeTokens(DARK_THEME, { ...BASE_PREFERENCES, ...preferences })
    : h.tokens;
  return { h, draw, all, one, timers, realTokens, setClock: value => { clockNow = value; } };
}

async function readyScreen(fixture) {
  let tree = fixture.draw();
  await flush();
  await flush();
  return fixture.draw();
}

test("the block sits above the calendar and shows conversation, count, title and wait", async t => {
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult([screenRow(0, NOW - 2 * HOUR)]) });
  const tree = await readyScreen(fixture);
  const block = fixture.one(tree, "my-messages-unanswered");
  assert.ok(block, "the block is present");
  assert.ok(fixture.h.text(block).includes("Unanswered question (1)"));
  assert.ok(fixture.h.text(block).includes("Conversation 0"));
  assert.ok(fixture.h.text(block).includes("2 questions"));
  assert.ok(fixture.h.text(block).includes("Which plan?"));
  assert.ok(fixture.h.text(block).includes("2 h"));
  // The block is rendered before the calendar controls, i.e. under the search box at the top.
  const text = fixture.h.text(tree);
  assert.ok(text.indexOf("Unanswered questions") < text.indexOf("Refresh"));
});

test("pressing a row opens its conversation with the host id", async t => {
  const opened = [];
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([screenRow(0)]),
    navigation: { openAgent: input => opened.push(input) },
  });
  const tree = await readyScreen(fixture);
  const row = fixture.all(tree, "my-messages-unanswered-row")[0];
  row.props.onPress();
  assert.deepEqual(opened, [{ agentId: "agent-0", serverId: "host" }]);
});

test("untyped approval rows show generic labels and wait times, and only open their conversation", async t => {
  const opened = [];
  const approvals = [
    { agentId: "agent-0", title: "Conversation 0", workspaceId: "w1", toolName: "Shell", since: NOW - 18 * MINUTE,
      input: { command: "private command" }, description: "private description" },
    { agentId: "agent-1", title: "Conversation 1", workspaceId: "w1", toolName: null, since: null },
  ];
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([screenRow(0)], { permissions: approvals }),
    navigation: { openAgent: input => opened.push(input) },
  });
  const tree = await readyScreen(fixture);
  assert.match(fixture.h.text(fixture.one(tree, "my-messages-unanswered-toggle")), /Waiting for you \(2\)/);
  assert.equal(fixture.all(tree, "my-messages-unanswered-row").length, 1, "questions still have their own row");
  const [known, fallback] = fixture.all(tree, "my-messages-unanswered-approval");
  assert.match(fixture.h.text(known), /Approval needed/);
  assert.doesNotMatch(fixture.h.text(known), /Shell/);
  assert.match(fixture.h.text(known), /18 min/);
  assert.doesNotMatch(fixture.h.text(known), /private/);
  assert.match(fixture.h.text(fallback), /Wait time unavailable/);
  assert.equal(fixture.all(known, "my-messages-unanswered-snooze").length, 0);
  known.props.onPress();
  assert.deepEqual(opened, [{ agentId: "agent-0", serverId: "host" }]);
});

test("an approval stays visible without a question or a navigation API and cannot be acted on", async t => {
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([], { unsupported: true, permissions: [
      { agentId: "agent-0", title: null, workspaceId: null, toolName: null, since: null },
    ] }),
  });
  const tree = await readyScreen(fixture);
  const row = fixture.one(tree, "my-messages-unanswered-approval");
  assert.ok(row);
  assert.equal(row.props.disabled, true);
  assert.equal(row.props.onPress, undefined);
});

const nativeScreenApprovalRequest = {
  id: "permission", kind: "tool", title: "Review shell request", description: "Run the example\nSecond line",
};
const screenApprovalRequest = {
  ...nativeScreenApprovalRequest,
  actions: [
    { id: "once", label: "Allow once", behavior: "allow" },
    { id: "always", label: "Always allow", behavior: "allow" },
    { id: "deny", label: "Deny", behavior: "deny", variant: "danger" },
  ],
};

test("approval rows label the declared kind and only tools retain a tool name", async t => {
  const opened = [];
  const cases = [
    ["tool", "Approval needed · Shell"],
    ["plan", "Plan waiting for approval"],
    ["question", "Question waiting for an answer"],
    ["mode", "Mode change waiting"],
    ["other", "Approval needed"],
    [undefined, "Approval needed"],
  ];
  const permissions = cases.map(([kind], index) => pendingApprovalFrom({
    id: `kind-${index}`, title: `Conversation ${index}`, provider: "claude", pendingPermissions: [{
      ...screenApprovalRequest, kind, name: "Shell", timestamp: index === 5 ? undefined : NOW - 18 * MINUTE,
    }],
  }));
  const fixture = screenFixture(t, {
    approvalAgents: { ref: () => ({ refresh() {}, respondToPermission() { assert.fail("navigation must not respond"); } }) },
    unanswered: async () => unansweredResult([], { permissions }),
    navigation: { openAgent: input => opened.push(input) },
  });
  const initial = await readyScreen(fixture);
  fixture.one(initial, "my-messages-unanswered-more").props.onPress();
  const rows = fixture.all(fixture.draw(), "my-messages-unanswered-approval");
  assert.deepEqual(rows.map(row => row.props.accessibilityLabel), cases.map(([, label], index) =>
    `Conversation ${index}, ${label}, ${index === 5 ? "Wait time unavailable" : "Waited 18 min"}`));
  rows[2].props.onPress();
  const details = fixture.one(fixture.draw(), "my-messages-approval-details");
  const buttons = fixture.h.nodes(details, node => node.props.accessibilityRole === "button");
  assert.deepEqual(buttons.map(button => fixture.h.text(button)), ["Open conversation"]);
  buttons[0].props.onPress();
  assert.deepEqual(opened, [{ agentId: "kind-2", serverId: "host" }]);
});
const screenApproval = { agentId: "agent-approval", title: "Awaiting review", workspaceId: "lead-workspace", toolName: "Shell",
  since: NOW - 20 * MINUTE, request: screenApprovalRequest };

test("expanded approval shows exactly three actions and confirms a dangerous denial before refreshing", async t => {
  const calls = [], sent = [], opened = [];
  const agents = { ref: id => ({
    async refresh() {
      return { agent: { id, provider: "claude", pendingPermissions: sent.length ? [] : [{ ...screenApprovalRequest, name: "Shell" }] } };
    },
    async respondToPermission(input) { sent.push(input); },
  }) };
  const fixture = screenFixture(t, {
    approvalAgents: agents,
    unanswered: async input => {
      calls.push(input);
      return unansweredResult([], { permissions: sent.length ? [] : [screenApproval] });
    },
    navigation: { openAgent: input => opened.push(input) },
  });
  let tree = await readyScreen(fixture);
  const row = fixture.one(tree, "my-messages-unanswered-approval");
  assert.doesNotMatch(fixture.h.text(row), /Run the example/);
  row.props.onPress();
  tree = fixture.draw();
  const details = fixture.one(tree, "my-messages-approval-details");
  assert.match(fixture.h.text(details), /Run the example\s+Second line/);
  assert.doesNotMatch(fixture.h.text(details), /Always allow/);
  const controls = ["allow", "deny", "open"].map(action => fixture.one(details, `my-messages-approval-${action}`));
  assert.deepEqual(controls.map(button => fixture.h.text(button)), ["Allow once", "Deny", "Open conversation"]);
  controls[2].props.onPress();
  assert.deepEqual(opened, [{ agentId: screenApproval.agentId, serverId: "host" }]);
  controls[1].props.onPress();
  assert.deepEqual(sent, []);
  tree = fixture.draw();
  const confirm = fixture.one(tree, "my-messages-approval-deny");
  assert.equal(fixture.h.text(confirm), "Confirm deny");
  confirm.props.onPress();
  confirm.props.onPress();
  await flush();
  assert.deepEqual(sent, [{ requestId: "permission", response: { behavior: "deny", selectedActionId: "deny" } }]);
  assert.deepEqual(calls.at(-1), { fresh: true, knownApprovalIds: [screenApproval.agentId] });
  assert.equal(fixture.one(fixture.draw(), "my-messages-unanswered-approval"), undefined);
});

for (const [provider, response] of [
  ["claude", { behavior: "allow", selectedActionId: "accept" }],
  ["codex", { behavior: "deny", selectedActionId: "reject", message: "Denied by user" }],
]) {
  test(`a native ${provider} tool row offers both defaults and dispatches ${response.behavior} on the first tap`, async t => {
    const sent = [];
    const pending = provider === "claude"
      ? { id: "permission", kind: "tool", name: "Bash", detail: { type: "shell", command: "echo sample" } }
      : { id: "permission", kind: "tool", name: "CodexBash", title: "Run command: echo sample" };
    const snapshot = { id: screenApproval.agentId, title: screenApproval.title, workspaceId: screenApproval.workspaceId,
      provider, pendingPermissions: [pending] };
    const nativeRow = pendingApprovalFrom(snapshot);
    const fixture = screenFixture(t, {
      approvalAgents: { ref: () => ({
        refresh: async () => ({ agent: sent.length ? { ...snapshot, pendingPermissions: [] } : snapshot }),
        respondToPermission: async input => { sent.push(input); },
      }) },
      unanswered: async () => unansweredResult([], { permissions: sent.length ? [] : [nativeRow] }),
      navigation: { openAgent() {} },
    });
    const tree = await readyScreen(fixture);
    fixture.one(tree, "my-messages-unanswered-approval").props.onPress();
    const details = fixture.one(fixture.draw(), "my-messages-approval-details");
    const controls = fixture.h.nodes(details, node => node.props.accessibilityRole === "button");
    assert.deepEqual(controls.map(button => fixture.h.text(button)), ["Allow once", "Deny", "Open conversation"]);
    const chosen = fixture.one(details, `my-messages-approval-${response.behavior}`);
    chosen.props.onPress();
    if (response.behavior === "allow") chosen.props.onPress();
    await flush();
    assert.deepEqual(sent, [{ requestId: "permission", response }]);
  });
}

test("a failed approval displays one short error and leaves the conversation available", async t => {
  const opened = [], sent = [];
  const fixture = screenFixture(t, {
    approvalAgents: { ref: id => ({
      refresh: async () => ({ agent: { id, pendingPermissions: [screenApprovalRequest] } }),
      respondToPermission: async input => { sent.push(input); throw new Error("private provider error"); },
    }) },
    unanswered: async () => unansweredResult([], { permissions: [screenApproval] }),
    navigation: { openAgent: input => opened.push(input) },
  });
  let tree = await readyScreen(fixture);
  fixture.one(tree, "my-messages-unanswered-approval").props.onPress();
  tree = fixture.draw();
  fixture.one(tree, "my-messages-approval-allow").props.onPress();
  await flush();
  tree = fixture.draw();
  assert.equal(sent.length, 1);
  assert.equal(fixture.h.text(fixture.one(tree, "my-messages-approval-error")), "Could not complete the approval.");
  assert.doesNotMatch(fixture.h.text(tree), /private provider error/);
  fixture.one(tree, "my-messages-approval-open").props.onPress();
  assert.equal(opened[0].agentId, screenApproval.agentId);
});

test("child approvals share their parent's heading, open the child, and hide responses while the lead runs", async t => {
  const opened = [];
  const parent = { agentId: "lead", title: "Lead conversation" };
  const childQuestion = { ...screenRow(0), agentId: "child-question", parent };
  const fixture = screenFixture(t, {
    approvalAgents: { ref: () => ({ refresh: async () => assert.fail("no approval lookup"), respondToPermission: async () => assert.fail("no response") }) },
    unanswered: async () => unansweredResult([childQuestion], { permissions: [{ ...screenApproval, parent, parentRunning: true }] }),
    navigation: { openAgent: input => opened.push(input) },
  });
  let tree = await readyScreen(fixture);
  assert.equal(fixture.all(tree, "my-messages-unanswered-parent").length, 1);
  assert.match(fixture.h.text(fixture.one(tree, "my-messages-unanswered-parent")), /Lead conversation/);
  const row = fixture.one(tree, "my-messages-unanswered-approval");
  assert.match(fixture.h.text(row), /Sub-agent · Awaiting review/);
  assert.match(fixture.h.text(row), /The lead agent may handle this/);
  row.props.onPress();
  assert.deepEqual(opened, [{ agentId: screenApproval.agentId, serverId: "host" }]);
  fixture.one(tree, "my-messages-approval-details-toggle").props.onPress();
  tree = fixture.draw();
  assert.ok(fixture.one(tree, "my-messages-approval-open"));
  assert.equal(fixture.one(tree, "my-messages-approval-allow"), undefined);
  assert.equal(fixture.one(tree, "my-messages-approval-deny"), undefined);
});

test("a native tool approval under a running lead hides both response controls", async t => {
  const fixture = screenFixture(t, {
    approvalAgents: { ref: () => assert.fail("no approval handle should be requested") },
    unanswered: async () => unansweredResult([], { permissions: [{
      ...screenApproval, request: nativeScreenApprovalRequest,
      parent: { agentId: "lead", title: "Lead" }, parentRunning: true,
    }] }),
    navigation: { openAgent() {} },
  });
  const tree = await readyScreen(fixture);
  fixture.one(tree, "my-messages-approval-details-toggle").props.onPress();
  const details = fixture.one(fixture.draw(), "my-messages-approval-details");
  const controls = fixture.h.nodes(details, node => node.props.accessibilityRole === "button");
  assert.deepEqual(controls.map(button => fixture.h.text(button)), ["Open conversation"]);
});

for (const fallback of ["actionless plan", "actionless question", "actionless mode", "actionless other", "missing API"]) {
  test(`expanded approval offers only Open conversation with ${fallback}`, async t => {
    const fixture = screenFixture(t, {
      approvalAgents: { ref: () => fallback === "missing API" ? {} : { refresh() {}, respondToPermission() {} } },
      unanswered: async () => unansweredResult([], { permissions: [{
        ...screenApproval, request: fallback === "missing API" ? nativeScreenApprovalRequest
          : { ...nativeScreenApprovalRequest, kind: fallback.slice("actionless ".length) },
      }] }),
      navigation: { openAgent() {} },
    });
    let tree = await readyScreen(fixture);
    fixture.one(tree, "my-messages-unanswered-approval").props.onPress();
    tree = fixture.draw();
    assert.ok(fixture.one(tree, "my-messages-approval-open"));
    assert.equal(fixture.one(tree, "my-messages-approval-allow"), undefined);
    assert.equal(fixture.one(tree, "my-messages-approval-deny"), undefined);
  });
}

test("a child row nests under a waiting parent but opens only the child's conversation", async t => {
  const opened = [];
  const parent = screenRow(0);
  const child = { ...screenRow(1), title: "API review", parent: { agentId: parent.agentId, title: parent.title } };
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([child, parent]),
    navigation: { openAgent: input => opened.push(input) },
  });
  const tree = await readyScreen(fixture);
  const rows = fixture.all(tree, "my-messages-unanswered-row");
  assert.equal(rows.length, 2);
  assert.ok(rows[0].props.accessibilityLabel.startsWith("Conversation 0"));
  assert.ok(rows[1].props.accessibilityLabel.startsWith("Sub-agent · API review"));
  assert.equal(rows[1].props.style.marginStart, 12);
  rows[1].props.onPress();
  assert.deepEqual(opened, [{ agentId: child.agentId, serverId: "host" }]);
});

test("a parent without a question is a heading and does not increase the list count", async t => {
  const child = { ...screenRow(1), title: "API review", parent: { agentId: "parent", title: "Planning" } };
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult([child]), locale: "ja" });
  const tree = await readyScreen(fixture);
  const heading = fixture.one(tree, "my-messages-unanswered-parent");
  assert.equal(fixture.h.text(heading), "Planning");
  assert.equal(heading.props.onPress, undefined);
  const rows = fixture.all(tree, "my-messages-unanswered-row");
  assert.equal(rows.length, 1);
  const japanese = require("../client/locales/ja.json");
  const childLabel = japanese.myMessages.unanswered.subAgent.replace("{{title}}", child.title);
  assert.ok(rows[0].props.accessibilityLabel.startsWith(childLabel));
  assert.equal(fixture.one(tree, "my-messages-unanswered-toggle").props.accessibilityLabel,
    fixture.h.translations.runtime.resolve(fixture.h.load("client/messages.ts").messages.message("myMessages.unanswered.titleOne")));
});

test("a parent heading stays with its first child when approvals are ordered by wait time", async t => {
  const child = { ...screenRow(0), parent: { agentId: "parent", title: "Planning" } };
  const approvals = [
    { agentId: "newer", title: "Newer approval", since: child.askedAt + MINUTE, toolName: null, workspaceId: null },
    { agentId: "older", title: "Older approval", since: child.askedAt - MINUTE, toolName: null, workspaceId: null },
  ];
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([child], { permissions: approvals }),
  });
  const tree = await readyScreen(fixture);
  const kinds = new Set(["approval", "parent", "row"].map(kind => `my-messages-unanswered-${kind}`));
  const rows = fixture.h.nodes(tree, node => kinds.has(node.props.testID));
  assert.deepEqual(rows.map(node => node.props.testID), [
    "my-messages-unanswered-approval", "my-messages-unanswered-parent",
    "my-messages-unanswered-row", "my-messages-unanswered-approval",
  ]);
  assert.match(fixture.h.text(rows[0]), /Older approval/);
  assert.match(fixture.h.text(rows[3]), /Newer approval/);
});

test("a parent below the preview limit is not repeated as a heading when the list expands", async t => {
  // The RPC returns the parent after its children. The nested view puts the parent's own
  // row where the first child references it, before the collapsed preview takes five rows.
  const parent = { ...screenRow(5), title: "Planning" };
  const children = Array.from({ length: 5 }, (_, index) => ({
    ...screenRow(index), title: `Child ${index}`, parent: { agentId: parent.agentId, title: parent.title },
  }));
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult([...children, parent]) });
  let tree = await readyScreen(fixture);
  assert.equal(fixture.one(tree, "my-messages-unanswered-parent"), undefined,
    "a parent with its own row is never a heading");
  assert.equal(fixture.all(tree, "my-messages-unanswered-row").length, 5);
  fixture.one(tree, "my-messages-unanswered-more").props.onPress();
  tree = fixture.draw();
  const rows = fixture.all(tree, "my-messages-unanswered-row");
  assert.equal(rows.length, 6);
  assert.equal(rows.filter(row => fixture.h.text(row).includes("Planning")).length, 1,
    "the parent title appears once, as its pressable row");
  assert.equal(fixture.one(tree, "my-messages-unanswered-parent"), undefined);
});

test("a row with a workspace offers a menu whose second choice stores the whole workspace", async t => {
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([{ ...screenRow(0), workspaceId: "ws-1" }]),
  });
  let tree = await readyScreen(fixture);
  const snooze = fixture.one(tree, "my-messages-unanswered-snooze");
  assert.ok(snooze, "the workspace row can be snoozed");
  assert.ok(fixture.h.text(snooze).includes("No more reminders today"));
  snooze.props.onPress({ stopPropagation() {} });
  tree = fixture.draw();
  assert.ok(fixture.one(tree, "my-messages-unanswered-snooze-menu"), "the press opens the menu");
  fixture.one(tree, "my-messages-unanswered-snooze-workspace").props.onPress({ stopPropagation() {} });
  await flush();
  tree = fixture.draw();
  const after = fixture.one(tree, "my-messages-unanswered-snooze");
  assert.ok(fixture.h.text(after).includes("No more reminders for this workspace today"));
  assert.equal(fixture.one(tree, "my-messages-unanswered-snooze-menu"), undefined, "the menu closes");
  assert.deepEqual(fixture.h.preferences.questionNudgeSnoozes,
    [{ workspaceId: "ws-1", day: dayKey() }]);
  assert.deepEqual(fixture.h.preferences.questionNudgeReplySnoozes, [],
    "the whole-workspace choice clears this row's finer entry");
});

test("the snooze menu puts Only this one first and stores exactly that reply", async t => {
  const row = { ...screenRow(0), workspaceId: "ws-1" };
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult([row]) });
  let tree = await readyScreen(fixture);
  fixture.one(tree, "my-messages-unanswered-snooze").props.onPress({ stopPropagation() {} });
  tree = fixture.draw();
  const menu = fixture.one(tree, "my-messages-unanswered-snooze-menu");
  assert.ok(menu);
  const text = fixture.h.text(menu);
  assert.ok(text.includes("Only this one"));
  assert.ok(text.includes("Whole workspace"));
  assert.ok(text.indexOf("Only this one") < text.indexOf("Whole workspace"),
    "Only this one is the first, default choice");
  fixture.one(tree, "my-messages-unanswered-snooze-one").props.onPress({ stopPropagation() {} });
  await flush();
  tree = fixture.draw();
  assert.deepEqual(fixture.h.preferences.questionNudgeReplySnoozes,
    [{
      agentId: row.agentId,
      replyFingerprint: row.replyFingerprint,
      lastUserMessageAt: row.lastUserMessageAt,
      day: dayKey(),
    }]);
  assert.deepEqual(fixture.h.preferences.questionNudgeSnoozes, [],
    "the reply choice does not mute the workspace");
  assert.ok(fixture.h.text(fixture.one(tree, "my-messages-unanswered-snooze"))
    .includes("No more reminders for this reply today"));
  assert.equal(fixture.one(tree, "my-messages-unanswered-snooze-menu"), undefined, "the menu closes");
});

test("snoozing one reply leaves the other waiting row in the same workspace actionable", async t => {
  const older = { ...screenRow(1), workspaceId: "ws-1" };
  const newer = { ...screenRow(0), workspaceId: "ws-1" };
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult([older, newer]) });
  let tree = await readyScreen(fixture);
  const buttons = fixture.all(tree, "my-messages-unanswered-snooze");
  assert.equal(buttons.length, 2);
  buttons[0].props.onPress({ stopPropagation() {} });
  tree = fixture.draw();
  fixture.one(tree, "my-messages-unanswered-snooze-one").props.onPress({ stopPropagation() {} });
  await flush();
  tree = fixture.draw();
  const labels = fixture.all(tree, "my-messages-unanswered-snooze").map(node => fixture.h.text(node));
  assert.match(labels[0], /No more reminders for this reply today/);
  assert.match(labels[1], /No more reminders today/);
  assert.doesNotMatch(labels[1], /this reply today/, "the other row is not marked as snoozed");
});

test("the last scope chosen wins and the row label follows the effective scope", async t => {
  const older = { ...screenRow(1), workspaceId: "ws-1" };
  const newer = { ...screenRow(0), workspaceId: "ws-1" };
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([older, newer]),
    preferences: {
      questionNudgeSnoozes: [{ workspaceId: "ws-1", day: dayKey() }],
      // Both scopes are present: the workspace mute is what actually applies, so the label
      // must read as the workspace even for the row that also has a finer entry.
      questionNudgeReplySnoozes: [{
        agentId: older.agentId,
        replyFingerprint: older.replyFingerprint,
        lastUserMessageAt: older.lastUserMessageAt,
        day: dayKey(),
      }],
    },
  });
  const labels = tree => fixture.all(tree, "my-messages-unanswered-snooze")
    .map(node => fixture.h.text(node));
  let tree = await readyScreen(fixture);
  assert.match(labels(tree)[0], /this workspace today/);
  assert.match(labels(tree)[1], /this workspace today/);

  // Narrow the whole-workspace mute to the older row.
  fixture.all(tree, "my-messages-unanswered-snooze")[0].props.onPress({ stopPropagation() {} });
  tree = fixture.draw();
  fixture.one(tree, "my-messages-unanswered-snooze-one").props.onPress({ stopPropagation() {} });
  await flush();
  tree = fixture.draw();
  assert.match(labels(tree)[0], /this reply today/);
  assert.match(labels(tree)[1], /No more reminders today/);
  assert.deepEqual(fixture.h.preferences.questionNudgeSnoozes, [],
    "the finer choice withdraws the workspace mute");
  assert.equal(fixture.h.preferences.questionNudgeReplySnoozes.length, 1);

  // Widen from the same row: the workspace entry comes back and this row's finer entry goes.
  fixture.all(tree, "my-messages-unanswered-snooze")[0].props.onPress({ stopPropagation() {} });
  tree = fixture.draw();
  fixture.one(tree, "my-messages-unanswered-snooze-workspace").props.onPress({ stopPropagation() {} });
  await flush();
  tree = fixture.draw();
  assert.match(labels(tree)[0], /this workspace today/);
  assert.match(labels(tree)[1], /this workspace today/);
  assert.deepEqual(fixture.h.preferences.questionNudgeReplySnoozes, [],
    "the broader choice clears this row's reply entry");
  assert.deepEqual(fixture.h.preferences.questionNudgeSnoozes,
    [{ workspaceId: "ws-1", day: dayKey() }]);
});

test("a row without a reply identity offers only the whole-workspace choice", async t => {
  const row = { ...screenRow(0), workspaceId: "ws-1" };
  delete row.replyFingerprint;
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult([row]) });
  let tree = await readyScreen(fixture);
  fixture.one(tree, "my-messages-unanswered-snooze").props.onPress({ stopPropagation() {} });
  tree = fixture.draw();
  assert.ok(fixture.one(tree, "my-messages-unanswered-snooze-menu"));
  assert.equal(fixture.one(tree, "my-messages-unanswered-snooze-one"), undefined,
    "an old daemon's row cannot be snoozed per reply");
  assert.ok(fixture.one(tree, "my-messages-unanswered-snooze-workspace"));
});

test("a row without a workspace has no snooze control", async t => {
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult([screenRow(0)]) });
  const tree = await readyScreen(fixture);
  assert.equal(fixture.one(tree, "my-messages-unanswered-snooze"), undefined);
});

test("five rows show by default and the rest open with the more control", async t => {
  const rows = Array.from({ length: 7 }, (_, index) => screenRow(index));
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult(rows) });
  let tree = await readyScreen(fixture);
  assert.equal(fixture.all(tree, "my-messages-unanswered-row").length, 5);
  const more = fixture.one(tree, "my-messages-unanswered-more");
  assert.ok(more);
  assert.ok(fixture.h.text(more).includes("2 more"));
  more.props.onPress();
  tree = fixture.draw();
  assert.equal(fixture.all(tree, "my-messages-unanswered-row").length, 7);
  assert.equal(fixture.one(tree, "my-messages-unanswered-more"), undefined);
  assert.ok(fixture.one(tree, "my-messages-unanswered-less"));
});

function waitingNames(fixture, tree) {
  return fixture.h.nodes(tree, node => [
    "my-messages-unanswered-row", "my-messages-unanswered-approval", "my-messages-unanswered-parent",
  ].includes(node.props.testID)).map(node => fixture.h.text(node).split("\n")[0]);
}

function listedAgents(agents, onTimelineRead = () => {}) {
  return {
    list: async () => ({ entries: agents.map(agent => ({ agent })) }),
    ref: agentId => ({
      refresh: async () => null,
      timeline: {
        subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
        refetch: async () => {
          onTimelineRead(agentId);
          return { entries: [], hasOlder: false };
        },
      },
    }),
  };
}

async function readyWaitingScreen(fixture) {
  await readyScreen(fixture);
  await flush(); // The screen subscribes to focus only once waiting rows are visible.
  return fixture.draw();
}

test("the focused composer's workspace moves its question and approval into the five-row preview", async t => {
  const others = Array.from({ length: 5 }, (_, index) => ({
    ...screenRow(index + 1), workspaceId: `other-${index}`,
  })).reverse();
  const current = { ...screenRow(0), workspaceId: "current" };
  const approval = { agentId: "approval", workspaceId: "current", title: "Current approval", since: NOW - MINUTE, toolName: null };
  const composer = {};
  const fixture = screenFixture(t, {
    // The active conversation need not itself be waiting, and the pill can be disabled.
    clientHost: {
      composers: selector => "focused" in selector || selector.agentId === "viewed" ? [composer] : [],
      addComposerPill: () => assert.fail("the pill is switched off"),
    },
    approvalAgents: listedAgents([{ id: "viewed", workspaceId: "current" }]),
    unanswered: async () => unansweredResult([...others, current], { permissions: [approval] }),
    preferences: {
      showAnswerCard: false,
      textScale: 1.5,
      questionNudgeSnoozes: [{ workspaceId: "current", day: dayKey() }],
    },
  });

  let tree = await readyWaitingScreen(fixture);
  assert.deepEqual(waitingNames(fixture, tree), [
    "Conversation 0", "Current approval", "Conversation 5", "Conversation 4", "Conversation 3",
  ]);
  fixture.one(tree, "my-messages-unanswered-more").props.onPress();
  fixture.one(fixture.draw(), "my-messages-unanswered-scope-toggle").props.onPress();
  tree = fixture.draw();
  assert.deepEqual(waitingNames(fixture, tree), [
    "Conversation 0", "Current approval", "Conversation 5", "Conversation 4", "Conversation 3", "Conversation 2", "Conversation 1",
  ]);
  const note = fixture.one(tree, "my-messages-unanswered-order");
  assert.match(fixture.h.text(note), /Current workspace first when known/);
  assert.equal(note.props.style.fontSize, fixture.realTokens.fs(11));
});

test("losing the composer match leaves only today's snooze priority and wait order", async t => {
  const rows = [
    { ...screenRow(3), workspaceId: "snoozed" },
    screenRow(2),
    { ...screenRow(1), workspaceId: "listed" },
    { ...screenRow(0), workspaceId: "snoozed" },
  ];
  const approval = { agentId: "approval", workspaceId: "snoozed", title: "Snoozed approval", since: NOW - 3.5 * HOUR, toolName: null };
  const composer = {};
  let focusedComposer = composer;
  const fixture = screenFixture(t, {
    clientHost: {
      composers: selector => "focused" in selector ? [focusedComposer]
        : selector.agentId === "agent-1" ? [composer] : [],
      addComposerPill: () => ({ update() {}, remove() {} }),
    },
    approvalAgents: listedAgents([{ id: "agent-1", workspaceId: "listed" }]),
    unanswered: async () => unansweredResult(rows, { permissions: [approval] }),
    preferences: { questionNudgeSnoozes: [{ workspaceId: "snoozed", day: dayKey() }] },
  });
  let tree = await readyWaitingScreen(fixture);
  assert.deepEqual(waitingNames(fixture, tree), [
    "Conversation 1", "Conversation 2", "Conversation 3", "Snoozed approval", "Conversation 0",
  ]);
  // A new handle that does not match any listed agent must not retain the old promotion.
  focusedComposer = {};
  fixture.h.notifyPreferences();
  await flush();
  tree = fixture.draw();
  assert.deepEqual(waitingNames(fixture, tree), [
    "Conversation 2", "Conversation 1", "Conversation 3", "Snoozed approval", "Conversation 0",
  ]);
});

test("a focused child does not promote its parent's different workspace", async t => {
  const child = {
    ...screenRow(0), title: "Child", workspaceId: "parent-workspace", conversationWorkspaceId: "child-workspace",
    parent: { agentId: "parent", title: "Parent" },
  };
  const other = { ...screenRow(1), workspaceId: "other" };
  const composer = {};
  const timelineReads = [];
  const agents = listedAgents([{ id: "parent", workspaceId: "parent-workspace" }], agentId => timelineReads.push(agentId));
  const fixture = screenFixture(t, {
    clientHost: {
      composers: selector => "focused" in selector || selector.agentId === child.agentId ? [composer] : [],
      addWorkspaceRowBadgeItem: () => () => {},
      addComposerPill: () => ({ update() {}, remove() {} }),
    },
    approvalAgents: agents,
    unanswered: async () => unansweredResult([other, child]),
  });
  const tree = await readyWaitingScreen(fixture);
  assert.ok(timelineReads.includes(child.agentId), "the pill discovered the hidden child's own composer");
  assert.deepEqual(waitingNames(fixture, tree), ["Conversation 1", "Parent", "Sub-agent · Child"]);
});

test("snoozing a workspace moves it behind the preview without changing either badge", async t => {
  const rows = Array.from({ length: 6 }, (_, index) => ({
    ...screenRow(index), workspaceId: `workspace-${index}`,
  })).reverse();
  const approval = { agentId: "agent-5", workspaceId: "workspace-5", title: "Oldest approval", since: NOW - 7 * HOUR, toolName: null };
  const fixture = screenFixture(t, {
    clientHost: { addWorkspaceRowBadgeItem: () => () => {} },
    approvalAgents: listedAgents(rows.map(row => ({ id: row.agentId, workspaceId: row.workspaceId }))),
    unanswered: async () => unansweredResult(rows, { permissions: [approval] }),
  });
  const badges = fixture.h.load("client/unanswered-badges.ts");
  function Counts() {
    return { type: "Counts", props: {
      sidebar: badges.useUnansweredTotalCount(),
      workspace: badges.useUnansweredWorkspaceCount("workspace-5"),
    } };
  }
  const counts = () => {
    const { sidebar, workspace } = fixture.h.draw({ type: Counts }).props;
    return [sidebar, workspace];
  };
  let tree = await readyScreen(fixture);
  assert.deepEqual(counts(), [6, 1], "a question and approval from the same conversation count once");
  assert.deepEqual(waitingNames(fixture, tree).slice(0, 2), ["Oldest approval", "Conversation 5"]);

  fixture.one(fixture.draw(), "my-messages-unanswered-snooze").props.onPress({ stopPropagation() {} });
  fixture.one(fixture.draw(), "my-messages-unanswered-snooze-workspace").props.onPress({ stopPropagation() {} });
  tree = fixture.draw();
  assert.deepEqual(waitingNames(fixture, tree), [
    "Conversation 4", "Conversation 3", "Conversation 2", "Conversation 1", "Conversation 0",
  ]);
  assert.match(fixture.h.text(fixture.one(tree, "my-messages-unanswered-more")), /2 more/);
  fixture.one(tree, "my-messages-unanswered-more").props.onPress();
  tree = fixture.draw();
  assert.deepEqual(waitingNames(fixture, tree).slice(-2), ["Oldest approval", "Conversation 5"]);
  assert.match(fixture.h.text(fixture.all(tree, "my-messages-unanswered-snooze").at(-1)),
    /No more reminders for this workspace today/);
  assert.deepEqual(counts(), [6, 1]);
});

test("the waiting list restores the wait order when today's snooze crosses local midnight", async t => {
  const oldest = { ...screenRow(1), workspaceId: "snoozed" };
  const newest = { ...screenRow(0), workspaceId: "other" };
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([oldest, newest]),
    preferences: { questionNudgeSnoozes: [{ workspaceId: "snoozed", day: dayKey() }] },
  });
  let tree = await readyScreen(fixture);
  assert.deepEqual(waitingNames(fixture, tree), ["Conversation 0", "Conversation 1"]);
  const nextDay = new Date(NOW);
  nextDay.setHours(24, 0, 0, 0);
  fixture.setClock(nextDay.getTime());
  fixture.timers.scheduled.at(-1).callback();
  tree = fixture.draw();
  assert.deepEqual(waitingNames(fixture, tree), ["Conversation 1", "Conversation 0"]);
  assert.match(fixture.h.text(fixture.one(tree, "my-messages-unanswered-snooze")),
    /No more reminders today/, "the row is actionable again after local midnight");
});

test("the header folds the block without touching the calendar", async t => {
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult([screenRow(0)]) });
  let tree = await readyScreen(fixture);
  const toggle = fixture.one(tree, "my-messages-unanswered-toggle");
  toggle.props.onPress();
  tree = fixture.draw();
  assert.equal(fixture.all(tree, "my-messages-unanswered-row").length, 0);
  assert.ok(fixture.one(tree, "my-messages-unanswered-toggle"));
  assert.ok(fixture.one(tree, "my-messages-calendar-body"));
});

test("typing in the search box hides the block", async t => {
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult([screenRow(0)]) });
  let tree = await readyScreen(fixture);
  assert.ok(fixture.one(tree, "my-messages-unanswered"));
  const input = fixture.one(tree, "my-messages-search-input");
  input.props.onChangeText("plan");
  tree = fixture.draw();
  assert.equal(fixture.one(tree, "my-messages-unanswered"), undefined);
});

test("no rows with unchecked conversations shows the count, names and retry without a waiting header", async t => {
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([], {
      unchecked: [{ agentId: "agent-x", title: "Slow" }, { agentId: "agent-y", title: "Slower" }],
      directoryPartial: false,
    }),
  });
  const tree = await readyScreen(fixture);
  const block = fixture.one(tree, "my-messages-unanswered");
  assert.ok(block, "the block must say it is incomplete");
  const notice = fixture.one(tree, "my-messages-unanswered-incomplete");
  assert.ok(notice);
  assert.ok(fixture.h.text(notice).includes("2 conversations were not checked"));
  assert.equal(fixture.one(tree, "my-messages-unanswered-toggle"), undefined);
  assert.equal(fixture.one(tree, "my-messages-unanswered-row"), undefined);
  assert.match(fixture.h.text(fixture.one(tree, "my-messages-unchecked-names")), /Slow\b[\s\S]*Slower/);
  assert.ok(fixture.one(tree, "my-messages-unchecked-recheck"));
  assert.equal(fixture.one(tree, "my-messages-unchecked-more"), undefined);
  assert.equal(fixture.one(tree, "my-messages-unchecked-conversation"), undefined, "no navigation means plain names");
  assert.equal(fixture.one(tree, "my-messages-unanswered-scope"), undefined);
});

test("no rows with a partial directory shows the generic sentence", async t => {
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([], { directoryPartial: true }),
  });
  const tree = await readyScreen(fixture);
  const notice = fixture.one(tree, "my-messages-unanswered-incomplete");
  assert.ok(notice);
  assert.ok(fixture.h.text(notice).includes("Some conversations were not checked"));
  assert.equal(fixture.one(tree, "my-messages-unchecked-recheck"), undefined, "a directory gap does not supply IDs");
  assert.equal(fixture.one(tree, "my-messages-unanswered-scope"), undefined);
});

test("a first read failure shows the failed sentence", async t => {
  const fixture = screenFixture(t, {
    unanswered: async () => { throw new Error("daemon down"); },
  });
  const tree = await readyScreen(fixture);
  const notice = fixture.one(tree, "my-messages-unanswered-incomplete");
  assert.ok(notice);
  assert.ok(fixture.h.text(notice).includes("could not be read"));
  assert.equal(fixture.one(tree, "my-messages-unanswered-scope"), undefined);
});

test("no rows and everything checked shows None and the scan scope after the read", async t => {
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult([]) });
  assert.equal(fixture.one(fixture.draw(), "my-messages-unanswered-scope"), undefined, "the first read has not answered");
  const tree = await readyScreen(fixture);
  const block = fixture.one(tree, "my-messages-unanswered");
  assert.match(fixture.h.text(block), /^None\s*Only conversations active in the last 7 days are checked$/);
  assert.equal(fixture.one(tree, "my-messages-unanswered-scope-toggle"), undefined);
  assert.equal(fixture.one(tree, "my-messages-unchecked-recheck"), undefined);
});

test("an unchecked conversation is named instead of pretending the list is complete", async t => {
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([screenRow(0)], { unchecked: [{ agentId: "agent-x", title: "Slow" }] }),
  });
  const tree = await readyScreen(fixture);
  const notice = fixture.one(tree, "my-messages-unanswered-incomplete");
  assert.ok(notice);
  assert.ok(fixture.h.text(notice).includes("1 conversation was not checked"));
  assert.match(fixture.h.text(fixture.one(tree, "my-messages-unchecked-names")), /Not checked:[\s\S]*Slow/);
});

test("the three visible unchecked names open their own conversations and the suffix counts the rest", async t => {
  const opened = [];
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([screenRow(0)], {
      unchecked: ["Alpha", "Beta", "   ", "Delta", "Echo"].map((title, index) => ({ agentId: `retry-${index}`, title })),
    }),
    navigation: { openAgent: input => opened.push(input) },
  });
  const tree = await readyScreen(fixture);
  const names = fixture.all(tree, "my-messages-unchecked-conversation");
  assert.deepEqual(names.map(node => node.props.accessibilityLabel), ["Alpha", "Beta", "Untitled conversation"]);
  const summary = fixture.h.text(fixture.one(tree, "my-messages-unchecked-names")).replace(/\n/g, "");
  assert.equal(summary, "Not checked: Alpha, Beta, Untitled conversation (and 2 more)");
  assert.match(fixture.h.text(fixture.one(tree, "my-messages-unanswered-incomplete")), /5 conversations/);
  names.forEach(node => node.props.onPress());
  assert.deepEqual(opened, [0, 1, 2].map(index => ({ agentId: `retry-${index}`, serverId: "host" })));
});

test("rechecking from the page sends every unchecked ID and merges only confirmed targets", async t => {
  const calls = [];
  const unchecked = [1, 2, 3, 4, 5].map(index => ({ agentId: `agent-${index}`, title: `Retry ${index}` }));
  let resolveRecheck;
  const recheck = new Promise(resolve => { resolveRecheck = resolve; });
  const fixture = screenFixture(t, {
    unanswered: async input => {
      calls.push(input);
      if (!input.recheckAgentIds) return unansweredResult([screenRow(0), screenRow(2)], { unchecked });
      return recheck;
    },
  });
  let tree = await readyScreen(fixture);
  const pollsBefore = fixture.timers.scheduled.length;
  const button = fixture.one(tree, "my-messages-unchecked-recheck");
  assert.equal(fixture.h.text(button), "Check these again");
  const pending = button.props.onPress();
  await flush();
  assert.deepEqual(calls, [{}, { recheckAgentIds: unchecked.map(row => row.agentId) }]);
  tree = fixture.draw();
  assert.equal(fixture.one(tree, "my-messages-unchecked-recheck").props.disabled, true);

  resolveRecheck(unansweredResult([screenRow(1)], {
    checkedConversations: ["agent-1", "agent-2", "agent-4"],
    listedConversations: ["agent-1", "agent-2", "agent-3", "agent-4"],
    unchecked: [{ agentId: "agent-3", title: "Still slow" }],
  }));
  await pending;
  tree = fixture.draw();
  assert.deepEqual(fixture.all(tree, "my-messages-unanswered-row").map(row => row.props.accessibilityLabel.split(",")[0]),
    ["Conversation 1", "Conversation 0"], "the new row joins the unaffected row and the checked-empty row leaves");
  assert.match(fixture.h.text(fixture.one(tree, "my-messages-unchecked-names")), /Still slow/);
  assert.doesNotMatch(fixture.h.text(fixture.one(tree, "my-messages-unchecked-names")), /Retry [1-5]/);
  assert.match(fixture.h.text(fixture.one(tree, "my-messages-unanswered-incomplete")), /1 conversation/);
  assert.equal(fixture.one(tree, "my-messages-unchecked-recheck").props.disabled, false);
  assert.equal(calls.length, 2, "the retry does not launch a second full scan");
  assert.equal(fixture.timers.scheduled.length, pollsBefore, "the retry leaves the normal polling cadence alone");
});

test("with waiting rows the scan scope is behind the question info toggle", async t => {
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult([screenRow(0)]) });
  let tree = await readyScreen(fixture);
  const info = () => fixture.one(tree, "my-messages-unanswered-scope-toggle");
  const note = () => fixture.one(tree, "my-messages-unanswered-scope");
  assert.equal(fixture.h.text(info()), "?");
  assert.equal(info().props.accessibilityLabel, "About the question scan");
  assert.equal(info().props.accessibilityState.expanded, false);
  assert.equal(note(), undefined);
  info().props.onPress();
  tree = fixture.draw();
  assert.equal(info().props.accessibilityState.expanded, true);
  assert.equal(fixture.h.text(note()), "Only conversations active in the last 7 days are checked");
  assert.equal(fixture.all(tree, "my-messages-unanswered-row").length, 1);
  info().props.onPress();
  tree = fixture.draw();
  assert.equal(note(), undefined);
});

test("a wait of thirty minutes or more uses the answer card's danger colour", async t => {
  const fixture = screenFixture(t, {
    realTheme: true,
    unanswered: async () => unansweredResult([
      screenRow(0, NOW - 31 * MINUTE),
      screenRow(1, NOW - 5 * MINUTE),
    ]),
  });
  const tree = await readyScreen(fixture);
  const waits = fixture.all(tree, "my-messages-unanswered-wait");
  assert.equal(waits.length, 2);
  assert.equal(waits[0].props.style.color, fixture.realTokens.danger);
  assert.equal(waits[1].props.style.color, fixture.realTokens.foregroundMuted);
});

test("the wait label and its emphasis advance with the block's own clock", async t => {
  const fixture = screenFixture(t, {
    realTheme: true,
    unanswered: async () => unansweredResult([screenRow(0, FROZEN - 20 * MINUTE)]),
  });
  let tree = await readyScreen(fixture);
  assert.ok(fixture.h.text(fixture.one(tree, "my-messages-unanswered-wait")).includes("20 min"));
  fixture.setClock(FROZEN + 20 * MINUTE);
  for (const timer of fixture.timers.scheduled.filter(entry => entry.ms >= 59_000)) timer.callback();
  await flush();
  tree = fixture.draw();
  const wait = fixture.one(tree, "my-messages-unanswered-wait");
  assert.ok(fixture.h.text(wait).includes("40 min"), fixture.h.text(wait));
  assert.equal(wait.props.style.color, fixture.realTokens.danger);
});

test("no rows with a stale refresh shows the stale sentence", async t => {
  let calls = 0;
  const fixture = screenFixture(t, {
    unanswered: async () => {
      calls += 1;
      if (calls === 1) return unansweredResult([]);
      throw new Error("daemon down");
    },
  });
  let tree = await readyScreen(fixture);
  assert.ok(fixture.one(tree, "my-messages-unanswered-scope"));
  for (const timer of fixture.timers.scheduled.filter(entry => entry.ms >= 59_000)) timer.callback();
  await flush();
  await flush();
  tree = fixture.draw();
  const block = fixture.one(tree, "my-messages-unanswered");
  assert.ok(block, "a stale refresh must draw the block even with no rows");
  const stale = fixture.one(tree, "my-messages-unanswered-stale");
  assert.ok(stale);
  assert.ok(fixture.h.text(stale).includes("may not be current"));
  assert.equal(fixture.one(tree, "my-messages-unanswered-toggle"), undefined);
});

test("a stale refresh with no rows also wins over the unchecked count", async t => {
  let calls = 0;
  const fixture = screenFixture(t, {
    unanswered: async () => {
      calls += 1;
      if (calls === 1) {
        return unansweredResult([], { unchecked: [{ agentId: "agent-x", title: "Slow" }] });
      }
      throw new Error("daemon down");
    },
  });
  let tree = await readyScreen(fixture);
  assert.ok(fixture.one(tree, "my-messages-unanswered-incomplete"));
  for (const timer of fixture.timers.scheduled.filter(entry => entry.ms >= 59_000)) timer.callback();
  await flush();
  await flush();
  tree = fixture.draw();
  assert.ok(fixture.one(tree, "my-messages-unanswered-stale"));
  assert.equal(fixture.one(tree, "my-messages-unanswered-incomplete"), undefined);
});

test("a static empty snapshot marked stale draws the block", async t => {
  const h = createToolHarness("web", { preferences: { dismissedOptionReplies: [] } });
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesTimers({ set() { return 1; }, clear() {} });
  t.after(() => {
    h.unmount();
    h.dispose();
    clock.setMyMessagesTimers(null);
  });
  const Component = h.load("client/components/my-messages-unanswered.tsx").MyMessagesUnanswered;
  const props = {
    feed: staticFeed({
      status: "ready",
      rows: [],
      unchecked: [],
      directoryPartial: false,
      stale: true,
    }),
    tokens: h.tokens,
    t: key => key,
    compact: false,
  };
  h.draw({ type: Component, props });
  const tree = h.draw({ type: Component, props });
  assert.ok(h.nodes(tree, node => node.props.testID === "my-messages-unanswered")[0],
    "a stale refresh with no rows must draw the block");
  const stale = h.nodes(tree, node => node.props.testID === "my-messages-unanswered-stale")[0];
  assert.ok(stale, "the one sentence is the stale notice");
  assert.equal(h.text(stale), "myMessages.unanswered.stale");
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-unanswered-toggle")[0], undefined);
});

test("a row that appears after the list was empty shows its real age on the first frame", async t => {
  let result = unansweredResult([screenRow(0, FROZEN - 2 * HOUR)]);
  const fixture = screenFixture(t, { unanswered: async () => result });
  let tree = await readyScreen(fixture);
  assert.ok(fixture.one(tree, "my-messages-unanswered"));

  result = unansweredResult([]);
  for (const timer of fixture.timers.scheduled.filter(entry => entry.ms >= 59_000)) timer.callback();
  await flush();
  tree = fixture.draw();
  assert.equal(fixture.one(tree, "my-messages-unanswered-row"), undefined);
  assert.ok(fixture.one(tree, "my-messages-unanswered-scope"));

  fixture.setClock(FROZEN + 90 * MINUTE);
  result = unansweredResult([screenRow(1, FROZEN + 50 * MINUTE)]);
  for (const timer of fixture.timers.scheduled.filter(entry => entry.ms >= 59_000)) timer.callback();
  await flush();
  tree = fixture.draw();
  const wait = fixture.one(tree, "my-messages-unanswered-wait");
  assert.ok(wait, "the block is visible again");
  assert.ok(fixture.h.text(wait).includes("40 min"), fixture.h.text(wait));
});

test("a failed refresh keeps the rows and says they may not be current", async t => {
  let calls = 0;
  const fixture = screenFixture(t, {
    unanswered: async () => {
      calls += 1;
      if (calls === 1) return unansweredResult([screenRow(0)]);
      throw new Error("daemon down");
    },
  });
  let tree = await readyScreen(fixture);
  assert.equal(fixture.all(tree, "my-messages-unanswered-row").length, 1);
  for (const timer of fixture.timers.scheduled.filter(entry => entry.ms >= 59_000)) timer.callback();
  await flush();
  await flush();
  tree = fixture.draw();
  assert.equal(fixture.all(tree, "my-messages-unanswered-row").length, 1, "the last good rows stay");
  const stale = fixture.one(tree, "my-messages-unanswered-stale");
  assert.ok(stale);
  assert.ok(fixture.h.text(stale).includes("may not be current"));
});

test("a dismissed card is hidden even before the next poll", async t => {
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([screenRow(0), screenRow(1)]),
    preferences: { dismissedOptionReplies: [{ agentId: "agent-0", at: NOW - HOUR }] },
  });
  const tree = await readyScreen(fixture);
  assert.equal(fixture.all(tree, "my-messages-unanswered-row").length, 1);
  assert.ok(fixture.h.text(tree).includes("Conversation 1"));
});

test("the block subscribes to answer-card session changes and releases the subscription", async t => {
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult([screenRow(0)]) });
  const session = fixture.h.load("client/option-session.ts");
  const before = session.__optionSessionListenerCount();
  const tree = await readyScreen(fixture);
  assert.ok(fixture.one(tree, "my-messages-unanswered"));
  assert.equal(session.__optionSessionListenerCount(), before + 1,
    "a mounted block must subscribe to the answer-card store");
  fixture.h.unmount();
  assert.equal(session.__optionSessionListenerCount(), before,
    "unmount must release the answer-card subscription");
});

test("a countdown started after mount hides the row without a feed poll", async t => {
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult([screenRow(0)]) });
  const session = fixture.h.load("client/option-session.ts");
  t.after(() => session.abortSendHolds());
  const tree = await readyScreen(fixture);
  assert.equal(fixture.all(tree, "my-messages-unanswered-row").length, 1);
  const drawsAfterMount = fixture.h.drawCount();
  const at = NOW - HOUR;
  session.publishAssistantReply("agent-0", { at, text: SINGLE });
  session.choose("agent-0", 0, "B", at);
  const beforeHold = session.optionSessionVersion();
  assert.equal(session.startSendHold("agent-0", at), true);
  assert.ok(session.optionSessionVersion() > beforeHold, "starting a hold notifies the subscribed block");
  // No feed publish and no draw() call: the store notification re-rendered the tree itself.
  assert.equal(fixture.h.drawCount(), drawsAfterMount, "the tree must change without another draw() call");
  assert.equal(fixture.one(fixture.h.currentTree(), "my-messages-unanswered-row"), undefined,
    "a card counting down is not waiting");
  assert.equal(session.cancelSendHold("agent-0", at), true);
  assert.equal(fixture.h.drawCount(), drawsAfterMount, "the undo also re-renders from the subscription");
  assert.equal(fixture.all(fixture.h.currentTree(), "my-messages-unanswered-row").length, 1,
    "an undone send is waiting again");
});

for (const [locale, title, hours, scope] of [
  ["en", "Unanswered question (1)", "2 h", "Only conversations active in the last 7 days are checked"],
  ["zh-CN", "还没答的题（1）", "2 小时", "只检查最近 7 天有活动的对话"],
  ["ja", "未回答の質問（1）", "2 時間", "直近 7 日間に動きがあった会話のみ確認します"],
]) {
  test(`${locale}: the block's row copy is translated`, async t => {
    const resources = require(`../client/locales/${locale}.json`);
    const fixture = screenFixture(t, {
      locale,
      unanswered: async () => unansweredResult([screenRow(1, NOW - 2 * HOUR)]),
    });
    const tree = await readyScreen(fixture);
    const text = fixture.h.text(tree);
    assert.ok(text.includes(title), title);
    assert.ok(text.includes(resources.myMessages.unanswered.questionsOne), resources.myMessages.unanswered.questionsOne);
    assert.ok(text.includes(hours), hours);
    fixture.one(tree, "my-messages-unanswered-scope-toggle").props.onPress();
    assert.equal(fixture.h.text(fixture.one(fixture.draw(), "my-messages-unanswered-scope")), scope);
  });
}

for (const [locale, expected, prefix, recheck] of [
  ["en", "2 conversations were not checked", "Not checked:", "Check these again"],
  ["zh-CN", "还有 2 个对话没查完", "未检查：", "再查一次"],
  ["ja", "2 件の会話を確認できていません", "未確認：", "未確認の会話を再チェック"],
]) {
  test(`${locale}: the zero-row incomplete sentence is translated`, async t => {
    const fixture = screenFixture(t, {
      locale,
      unanswered: async () => unansweredResult([], {
        unchecked: [{ agentId: "agent-x", title: "Slow" }, { agentId: "agent-y", title: "Slower" }],
      }),
    });
    const tree = await readyScreen(fixture);
    const notice = fixture.one(tree, "my-messages-unanswered-incomplete");
    assert.ok(notice);
    assert.ok(fixture.h.text(notice).includes(expected), expected);
    assert.equal(fixture.one(tree, "my-messages-unanswered-toggle"), undefined);
    assert.ok(fixture.h.text(fixture.one(tree, "my-messages-unchecked-names")).startsWith(prefix));
    assert.equal(fixture.h.text(fixture.one(tree, "my-messages-unchecked-recheck")), recheck);
  });
}

test("What I said unanswered rows show question titles as plain text", async t => {
  const titles = [
    "Which *cache* should the storefront keep?",
    "Run `code` and read the [guide](https://example.com)?",
    "Which plan?",
  ];
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult(titles.map((firstQuestionTitle, index) => ({
      ...screenRow(index), firstQuestionTitle,
    }))),
  });
  const tree = await readyScreen(fixture);
  const previews = fixture.all(tree, "my-messages-unanswered-row").map(row =>
    fixture.h.nodes(row, node => node.type === "Text" && node.props.numberOfLines === 1).at(-1));
  assert.deepEqual(previews.map(preview => preview.props.children), [
    "Which cache should the storefront keep?", "Run code and read the guide?", "Which plan?",
  ]);
});

// ---------------------------------------------------------------------------
// Rule: a waiting row carries the answer queue's stopped-agent wording.
// ---------------------------------------------------------------------------

const STOP_ROW_CASES = [
  ["unanswered row marks an agent that stopped before the answer", "error", "Agent stopped"],
  ["unanswered row marks a closed conversation", "closed", "Conversation closed"],
];

for (const [name, status, wording] of STOP_ROW_CASES) {
  test(name, async t => {
    const fixture = screenFixture(t, {
      unanswered: async () => unansweredResult([{ ...screenRow(0), status }, screenRow(1)]),
    });
    const tree = await readyScreen(fixture);
    const rows = fixture.all(tree, "my-messages-unanswered-row");
    assert.equal(rows.length, 2);
    const marked = fixture.one(rows[0], "my-messages-unanswered-stop");
    assert.ok(marked, "the stopped row carries the warning");
    assert.equal(fixture.h.text(marked), wording);
    assert.ok(rows[0].props.accessibilityLabel.includes(wording), "the label names the stopped state");
    const rowText = fixture.h.text(rows[0]);
    const waitText = fixture.h.text(fixture.one(rows[0], "my-messages-unanswered-wait"));
    assert.ok(rowText.indexOf(wording) > rowText.indexOf(waitText), "the warning sits after the wait time");
    // The ordinary row next to it is drawn unchanged.
    assert.equal(fixture.one(rows[1], "my-messages-unanswered-stop"), undefined);
    assert.doesNotMatch(fixture.h.text(rows[1]), /Agent stopped|Conversation closed/);
  });
}

test("unanswered row with no host status draws no stopped warning", async t => {
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([{ ...screenRow(0) }, { ...screenRow(1), status: null }]),
  });
  const tree = await readyScreen(fixture);
  const rows = fixture.all(tree, "my-messages-unanswered-row");
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(fixture.one(row, "my-messages-unanswered-stop"), undefined);
    assert.doesNotMatch(fixture.h.text(row), /Agent stopped|Conversation closed/);
    assert.ok(!row.props.accessibilityLabel.includes("Agent stopped"));
    assert.ok(!row.props.accessibilityLabel.includes("Conversation closed"));
  }
});

test("unanswered row for an ordinary waiting agent draws no stopped warning", async t => {
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([
      { ...screenRow(0), status: "idle" },
      { ...screenRow(1), status: "running" },
      { ...screenRow(2), status: "initializing" },
    ]),
  });
  const tree = await readyScreen(fixture);
  const rows = fixture.all(tree, "my-messages-unanswered-row");
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.equal(fixture.one(row, "my-messages-unanswered-stop"), undefined);
    assert.doesNotMatch(fixture.h.text(row), /Agent stopped|Conversation closed/);
  }
});

for (const [locale, wording] of [
  ["zh-CN", "代理已停止"],
  ["ja", "エージェントは停止しています"],
]) {
  test(`${locale}: unanswered row reuses the queue's stopped wording`, async t => {
    const fixture = screenFixture(t, {
      locale,
      unanswered: async () => unansweredResult([{ ...screenRow(0), status: "error" }]),
    });
    const tree = await readyScreen(fixture);
    const row = fixture.one(tree, "my-messages-unanswered-row");
    assert.equal(fixture.h.text(fixture.one(row, "my-messages-unanswered-stop")), wording);
  });
}

test("without navigation a row copies the full plain first-question title", async t => {
  const h = createToolHarness("web", { preferences: { dismissedOptionReplies: [] } });
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesTimers({ set() { return 1; }, clear() {} });
  t.after(() => {
    h.unmount();
    h.dispose();
    clock.setMyMessagesTimers(null);
  });
  const long = "Which *deployment* plan should the first version use, and on which day?";
  const plain = "Which deployment plan should the first version use, and on which day?";
  const copied = [];
  const Component = h.load("client/components/my-messages-unanswered.tsx").MyMessagesUnanswered;
  const props = {
    feed: staticFeed({
      status: "ready",
      rows: [{ ...screenRow(0), firstQuestionTitle: long }],
      unchecked: [],
      directoryPartial: false,
      stale: false,
    }),
    tokens: h.tokens,
    t: key => key,
    compact: false,
    onCopyFallback: text => copied.push(text),
  };
  h.draw({ type: Component, props });
  const tree = h.draw({ type: Component, props });
  const row = h.nodes(tree, node => node.props.testID === "my-messages-unanswered-row")[0];
  row.props.onPress();
  assert.deepEqual(copied, [plain], "the copy holds the whole plain title, not the shortened row preview");
  const preview = h.nodes(row, node => node.type === "Text" && node.props.numberOfLines === 1).at(-1);
  assert.equal(preview.props.children, `${plain.slice(0, 60)}…`);
});

test("the narrow layout keeps the block at the top without changing the page mode", async t => {
  const fixture = screenFixture(t, {
    compact: true,
    unanswered: async () => unansweredResult([screenRow(0)]),
  });
  const tree = await readyScreen(fixture);
  assert.ok(fixture.one(tree, "my-messages-unanswered"));
  assert.ok(fixture.one(tree, "my-messages-calendar-page-scroll"));
  assert.ok(fixture.one(tree, "my-messages-calendar-body"));
});

// ---------------------------------------------------------------------------
// The answer names the candidate window, and a fresh scan replaces the reused one.
// ---------------------------------------------------------------------------

test("a complete answer names the candidate window so rows that left it can be dropped", async () => {
  const pages = new Map([
    ["agent-a", tail([assistantRow(TWO, NOW - HOUR)])],
    ["agent-old", tail([assistantRow(TWO, NOW - 8 * DAY)])],
  ]);
  const paseo = fakePaseo([
    conversation("agent-a"),
    conversation("agent-old", { updatedAt: iso(NOW - 8 * DAY), lastUserMessageAt: iso(NOW - 8 * DAY) }),
  ], pages);
  const handler = unansweredHandler({ now: () => NOW, cache: false });
  const answer = await handler({}, { paseo });
  assert.deepEqual(answer.listedConversations, ["agent-a"],
    "the window names only the conversations this answer considered");
  assert.equal(answer.directoryPartial, false);
  assert.equal(typeof answer.generatedAt, "number");
});

test("a fresh answer replaces the reused one, so an answered question cannot come back", async () => {
  let pageValue = tail([assistantRow(SINGLE, NOW - 5 * MINUTE)]);
  const pages = new Map([["agent-a", () => pageValue]]);
  const paseo = fakePaseo([conversation("agent-a")], pages);
  let clock = NOW;
  const handler = unansweredHandler({ now: () => clock, cache: true });

  const first = await handler({}, { paseo });
  assert.equal(first.rows.length, 1);
  const firstGeneratedAt = first.generatedAt;

  // The person answers; the host page now ends with their message.
  pageValue = tail([
    assistantRow(SINGLE, NOW - 5 * MINUTE),
    userRow("1A", NOW - MINUTE),
  ]);
  clock = NOW + 2_000;
  const fresh = await handler({ fresh: true }, { paseo });
  assert.equal(fresh.rows.length, 0, "the turn-end scan sees the answer");
  assert.ok(fresh.generatedAt > firstGeneratedAt);

  clock = NOW + 12_000;
  const later = await handler({}, { paseo });
  assert.equal(later.rows.length, 0, "the reused answer is the fresh one, not the pre-answer one");
  assert.equal(later.generatedAt, fresh.generatedAt, "a cache hit keeps the answering scan's instant");
});

test("the existing row menu can defer a reply for one or three hours and cancel early", async t => {
  const row = { ...screenRow(0), workspaceId: "ws-1" };
  const fixture = screenFixture(t, { unanswered: async () => unansweredResult([row]) });
  const press = id => {
    const button = fixture.one(fixture.draw(), `my-messages-unanswered-${id}`);
    assert.ok(button, `${id} is available`);
    button.props.onPress({ stopPropagation() {} });
  };
  await readyScreen(fixture);
  for (const hours of [1, 3]) {
    press("snooze");
    press(`delay-${hours}`);
    await flush();
    assert.equal(fixture.h.preferences.questionNudgeReplyDelays[0].until, FROZEN + hours * HOUR);
    assert.match(fixture.h.text(fixture.one(fixture.draw(), "my-messages-unanswered-snooze")), /Reminders paused until \d\d:\d\d/);
    press("snooze");
    press("delay-cancel");
    await flush();
    assert.deepEqual(fixture.h.preferences.questionNudgeReplyDelays, []);
    assert.match(fixture.h.text(fixture.one(fixture.draw(), "my-messages-unanswered-snooze")), /No more reminders today/);
  }
});

test("the open waiting list drops the timed label on its clock tick after expiry", async t => {
  const row = { ...screenRow(0), workspaceId: "ws-1" };
  const until = FROZEN + 30_000;
  const fixture = screenFixture(t, {
    unanswered: async () => unansweredResult([row]),
    preferences: { questionNudgeReplyDelays: [{
      agentId: row.agentId, replyFingerprint: row.replyFingerprint, lastUserMessageAt: row.lastUserMessageAt, until,
    }] },
  });
  const label = tree => fixture.h.text(fixture.one(tree, "my-messages-unanswered-snooze"));
  assert.match(label(await readyScreen(fixture)), /Reminders paused until/);
  fixture.setClock(until + 1);
  fixture.timers.scheduled.at(-1).callback();
  assert.match(label(fixture.draw()), /No more reminders today/);
});
