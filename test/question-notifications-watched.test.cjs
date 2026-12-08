const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createVirtualClock } = require("./helpers/virtual-clock.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const rules = tsModules.load(join(repositoryRoot, "shared/question-notifications.ts"));
const server = tsModules.load(join(repositoryRoot, "server/question-notifications.ts"));
const stateModule = tsModules.load(join(repositoryRoot, "server/question-notification-state.ts"));

const MINUTE = 60_000;
const START = Date.UTC(2026, 2, 15, 12, 0, 0);

const SINGLE = [
  "**1）Deploy now?**",
  "A. Yes",
  "B. No",
  "",
  "Recommended: B",
].join("\n");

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

let sequence = 0;

function timelineEntry(item, at) {
  sequence += 1;
  return { timestamp: new Date(at).toISOString(), seqStart: sequence, item };
}

function assistantRow(text, at) {
  return timelineEntry({ type: "assistant_message", text }, at);
}

function userRow(text, at) {
  return timelineEntry({ type: "user_message", text }, at);
}

function tail(entries) {
  return {
    entries, hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null,
    epoch: "epoch-1",
  };
}

function conversation(id, overrides = {}) {
  return {
    agent: {
      id,
      provider: "hermes",
      title: id,
      updatedAt: new Date(START + 9 * MINUTE).toISOString(),
      lastUserMessageAt: new Date(START + 8 * MINUTE).toISOString(),
      labels: {},
      runtimeInfo: { sessionId: null },
      status: "idle",
      ...overrides,
    },
    project: {},
  };
}

/** An agent the plugin must never read: background helper or archived conversation. */
function quietConversation(id, overrides = {}) {
  return conversation(id, {
    updatedAt: new Date(START - 10 * MINUTE).toISOString(),
    lastUserMessageAt: null,
    createdAt: new Date(START - 60 * MINUTE).toISOString(),
    ...overrides,
  });
}

function fakePaseo(entries, pages, workspaceEntries = []) {
  const reads = [];
  const calls = { workspaces: 0 };
  const paseo = {
    reads,
    calls,
    agents: {
      async list(options = {}) {
        const includeBackground = options?.filter?.includeBackground === true;
        const listed = includeBackground ? entries : entries.filter(entry => !entry.agent.background);
        return { entries: listed, pageInfo: { hasMore: false, nextCursor: null } };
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
  if (workspaceEntries !== false) {
    paseo.workspaces = {
      async list() {
        calls.workspaces += 1;
        if (workspaceEntries === "hang") return new Promise(() => {});
        if (workspaceEntries instanceof Error) throw workspaceEntries;
        return { entries: workspaceEntries, pageInfo: { hasMore: false, nextCursor: null } };
      },
    };
  }
  return paseo;
}

/** A controllable clock: `now` reads it and a test advances it by hand. */
function clock(at = START) {
  const state = { at };
  return {
    now: () => state.at,
    set(value) {
      state.at = value;
      return state.at;
    },
    advance(ms) {
      state.at += ms;
      return state.at;
    },
    get value() {
      return state.at;
    },
  };
}

function service(paseo, overrides = {}) {
  const sent = [];
  const logs = [];
  const instance = server.createQuestionNotifications({
    paseo: () => paseo,
    readSettings: async () => ({ enabled: true, language: "en", dismissed: [] }),
    send: async input => {
      sent.push(input);
      return { status: "sent", notificationId: `n${sent.length}` };
    },
    now: () => START,
    startedAt: START,
    log: (message, error) => logs.push([message, error]),
    ...overrides,
  });
  return { instance, sent, logs };
}

/** A state file outside the checkout; the test process never touches the real Paseo home. */
function temporaryStateFile(t, name = "question-notifications.json") {
  const directory = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-watched-"));
  assert.equal(resolve(directory).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary state directory must live outside the repository");
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return join(directory, name);
}

async function until(ready, limitMs = 5000) {
  const stopAt = Date.now() + limitMs;
  for (let tick = 0; !ready() && Date.now() < stopAt; tick += 1) {
    await new Promise(resolveTick => (tick < 500 ? setImmediate(resolveTick) : setTimeout(resolveTick, 1)));
  }
  assert.equal(ready(), true, "the fixture reached the expected point");
}

// ---------------------------------------------------------------------------
// Watched appearance: a scan that saw nothing waiting, then a waiting reply.
// ---------------------------------------------------------------------------

test("watched: a question in a conversation with no user message is announced once", async () => {
  const when = clock(START + 10 * MINUTE);
  const entries = [quietConversation("agent-a")];
  const pages = new Map([["agent-a", tail([])]]);
  const paseo = fakePaseo(entries, pages);
  const { instance, sent } = service(paseo, { now: when.now, startedAt: START });

  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 0, "the first scan has nothing waiting");

  pages.set("agent-a", tail([assistantRow(SINGLE, START + 5 * MINUTE)]));
  when.advance(MINUTE);
  const result = await instance.runOnce();
  assert.equal(result.status, "sent");
  assert.equal(sent.length, 1, "the plugin watched the wait appear");
  assert.equal(sent[0].open.params.agentId, "agent-a");
});

test("watched: the first scan that sees a waiting reply only records it", async () => {
  const when = clock(START + 10 * MINUTE);
  const entries = [quietConversation("agent-a")];
  const pages = new Map([["agent-a", tail([assistantRow(SINGLE, START - 5 * MINUTE)])]]);
  const paseo = fakePaseo(entries, pages);
  const { instance, sent } = service(paseo, { now: when.now, startedAt: START });

  const first = await instance.runOnce();
  assert.equal(first.status, "idle", "install/upgrade must not announce a reply already waiting");
  assert.equal(first.waiting, 1);
  assert.equal(sent.length, 0);

  when.advance(MINUTE);
  const second = await instance.runOnce();
  assert.equal(second.status, "idle", "the same waiting reply is not a second chance");
  assert.equal(sent.length, 0);
});

test("watched: the same waiting reply is not announced again when the directory stamp moves", async () => {
  const when = clock(START + 10 * MINUTE);
  const entries = [quietConversation("agent-a")];
  const pages = new Map([["agent-a", tail([])]]);
  const paseo = fakePaseo(entries, pages);
  const { instance, sent } = service(paseo, { now: when.now, startedAt: START });

  await instance.runOnce();
  pages.set("agent-a", tail([assistantRow(SINGLE, START + 5 * MINUTE)]));
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 1);

  // Another plugin or a coordinator submits a message: the host moves the directory stamp,
  // so the reply's identity changes. The reply text did not, so it is still the same wait.
  entries[0].agent.lastUserMessageAt = new Date(START + 15 * MINUTE).toISOString();
  entries[0].agent.updatedAt = new Date(START + 15 * MINUTE).toISOString();
  when.advance(MINUTE);
  const after = await instance.runOnce();
  assert.equal(after.status, "idle");
  assert.equal(sent.length, 1, "a moved user-message stamp must not re-announce the same wait");
});

test("watched: clearing the wait and asking again is a new question", async () => {
  const when = clock(START + 10 * MINUTE);
  const entries = [quietConversation("agent-a")];
  const pages = new Map([["agent-a", tail([])]]);
  const paseo = fakePaseo(entries, pages);
  const { instance, sent } = service(paseo, { now: when.now, startedAt: START });

  await instance.runOnce();
  pages.set("agent-a", tail([assistantRow(SINGLE, START + 5 * MINUTE)]));
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 1);

  // A human message after the reply: the wait is gone and the marker is cleared.
  pages.set("agent-a", tail([
    assistantRow(SINGLE, START + 5 * MINUTE),
    userRow("1B", START + 12 * MINUTE),
  ]));
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 1);

  // The same words are asked again after that answer: a fresh appearance, even though the
  // conversation still has no directory user message in this fixture.
  pages.set("agent-a", tail([
    assistantRow(SINGLE, START + 5 * MINUTE),
    userRow("1B", START + 12 * MINUTE),
    assistantRow(SINGLE, START + 14 * MINUTE),
  ]));
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 2, "a later appearance of the same words is a new question");
});

test("watched: the switch off keeps the earlier behaviour, and turning it on does not replay", async () => {
  const when = clock(START + 10 * MINUTE);
  const entries = [quietConversation("agent-a")];
  const pages = new Map([["agent-a", tail([])]]);
  const paseo = fakePaseo(entries, pages);
  let watched = false;
  const { instance, sent } = service(paseo, {
    now: when.now,
    startedAt: START,
    readSettings: async () => ({
      enabled: true, language: "en", dismissed: [], notifyWithoutUserMessage: watched,
    }),
  });

  await instance.runOnce();
  pages.set("agent-a", tail([assistantRow(SINGLE, START + 5 * MINUTE)]));
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 0, "the switch is off: the old install baseline applies");

  watched = true;
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 0, "a wait recorded while off is not replayed when the switch is turned on");

  // A later wait after the conversation was seen empty is announced again.
  pages.set("agent-a", tail([
    assistantRow(SINGLE, START + 5 * MINUTE),
    userRow("1B", START + 12 * MINUTE),
  ]));
  when.advance(MINUTE);
  await instance.runOnce();
  pages.set("agent-a", tail([
    assistantRow(SINGLE, START + 5 * MINUTE),
    userRow("1B", START + 12 * MINUTE),
    assistantRow(TWO, START + 20 * MINUTE),
  ]));
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 1, "the switch back on covers new appearances");
});

test("watched: a helper and an archived conversation stay out of scope", async () => {
  const when = clock(START + 10 * MINUTE);
  const entries = [
    quietConversation("agent-a"),
    quietConversation("helper", { background: true }),
    quietConversation("archived", { archivedAt: new Date(START - 20 * MINUTE).toISOString() }),
  ];
  const pages = new Map([
    ["agent-a", tail([])],
    ["helper", tail([])],
    ["archived", tail([])],
  ]);
  const paseo = fakePaseo(entries, pages);
  const { instance, sent } = service(paseo, {
    now: when.now, startedAt: START, agentPlacements: new Map(),
  });
  await instance.runOnce();

  pages.set("agent-a", tail([assistantRow(SINGLE, START + 5 * MINUTE)]));
  pages.set("helper", tail([assistantRow(SINGLE, START + 5 * MINUTE)]));
  pages.set("archived", tail([assistantRow(SINGLE, START + 5 * MINUTE)]));
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 1);
  assert.deepEqual(paseo.reads.map(read => read.id), ["agent-a", "agent-a"],
    "the background helper and the archived conversation are never read");
});

test("watched: a conversation first read while already waiting is old when it enters the window", async () => {
  const when = clock(START + 10 * MINUTE);
  const early = quietConversation("agent-early", {
    updatedAt: new Date(START + 8 * MINUTE).toISOString(),
  });
  const late = quietConversation("agent-late", {
    updatedAt: new Date(START + 7 * MINUTE).toISOString(),
  });
  const pages = new Map([
    ["agent-early", tail([])],
    ["agent-late", tail([assistantRow(SINGLE, START - 5 * MINUTE)])],
  ]);
  const paseo = fakePaseo([early, late], pages);
  const { instance, sent } = service(paseo, {
    now: when.now, startedAt: START, maxConversations: 1,
  });

  assert.equal((await instance.runOnce()).status, "idle");
  assert.deepEqual(paseo.reads.map(read => read.id), ["agent-early"]);

  // The waiting conversation becomes the most recently active one and enters the window for
  // the first time. Its reply is older than the install, and no scan has seen it empty.
  early.agent.updatedAt = new Date(START + 9 * MINUTE).toISOString();
  late.agent.updatedAt = new Date(START + 11 * MINUTE).toISOString();
  when.advance(MINUTE);
  const result = await instance.runOnce();
  assert.equal(result.status, "idle");
  assert.equal(sent.length, 0, "first read while waiting is not a watched appearance");
  assert.deepEqual(paseo.reads.map(read => read.id), ["agent-early", "agent-late"]);
});

// ---------------------------------------------------------------------------
// Project name in the title.
// ---------------------------------------------------------------------------

test("project: the title puts the project name before the conversation name", async () => {
  const when = clock(START + 10 * MINUTE);
  const entries = [conversation("agent-a", {
    title: "Nightly check",
    workspaceId: "wks-1",
    lastUserMessageAt: new Date(START + 8 * MINUTE).toISOString(),
  })];
  const pages = new Map([["agent-a", tail([assistantRow(SINGLE, START + 9 * MINUTE)])]]);
  const paseo = fakePaseo(entries, pages, [
    { id: "wks-1", projectDisplayName: "shop", name: "shop" },
  ]);
  const { instance, sent } = service(paseo, { now: when.now, startedAt: START });
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, "shop · Nightly check");
  assert.equal(paseo.calls.workspaces, 1, "the workspace directory is read once per send");
});

test("project: a name that cannot be read falls back to the conversation title", async () => {
  const cases = [
    { name: "a failing workspace list", workspaceEntries: new Error("no workspaces") },
    { name: "a workspace missing from the list", workspaceEntries: [] },
    {
      name: "an empty project display name",
      workspaceEntries: [{ id: "wks-1", projectDisplayName: "   ", name: "wks-1" }],
    },
    { name: "a host without the workspaces API", workspaceEntries: false },
    { name: "a workspace list that is not an array", workspaceEntries: 42 },
  ];
  for (const testCase of cases) {
    const when = clock(START + 10 * MINUTE);
    const entries = [conversation("agent-a", {
      title: "Nightly check",
      workspaceId: "wks-1",
      lastUserMessageAt: new Date(START + 8 * MINUTE).toISOString(),
    })];
    const pages = new Map([["agent-a", tail([assistantRow(SINGLE, START + 9 * MINUTE)])]]);
    const paseo = fakePaseo(entries, pages, testCase.workspaceEntries);
    const { instance, sent, logs } = service(paseo, { now: when.now, startedAt: START });
    const result = await instance.runOnce();
    assert.equal(result.status, "sent", testCase.name);
    assert.equal(sent.length, 1, testCase.name);
    assert.equal(sent[0].title, "Questions waiting in “Nightly check”", testCase.name);
    assert.equal(sent[0].title.includes("wks-1"), false,
      `${testCase.name}: the workspace id is never used as a project name`);
    if (testCase.workspaceEntries instanceof Error) {
      assert.equal(logs.some(([message]) => /project name/.test(message)), true,
        `${testCase.name}: the failure is logged`);
    }
  }
});

test("project: a cut title keeps the project name", () => {
  const project = "p".repeat(135);
  const text = rules.formatQuestionNotification([{
    agentId: "agent-a",
    title: "Nightly check",
    questionCount: 1,
    firstQuestionTitle: "Deploy now?",
    replyFingerprint: "f1",
    projectName: project,
  }], "en");
  assert.equal(text.title.startsWith(project), true, "the project name survives the cut");
  assert.ok(text.title.length <= rules.QUESTION_NOTIFICATION_TITLE_MAX);
  assert.ok(text.title.endsWith("…"), "a cut conversation name carries an ellipsis");

  const huge = rules.formatQuestionNotification([{
    agentId: "agent-a",
    title: "Nightly check",
    questionCount: 1,
    firstQuestionTitle: "Deploy now?",
    replyFingerprint: "f1",
    projectName: "q".repeat(200),
  }], "en");
  assert.ok(huge.title.length <= rules.QUESTION_NOTIFICATION_TITLE_MAX);
  assert.equal(huge.title.startsWith("q".repeat(100)), true,
    "a project name longer than the whole title is still kept first");
  assert.equal(huge.title.includes("Nightly check"), false);
});

test("project: a stalled name lookup falls back after two seconds without the project name", async () => {
  const clock = createVirtualClock(START + 10 * MINUTE);
  const entries = [
    conversation("agent-a", {
      title: "Nightly check",
      workspaceId: "wks-1",
      lastUserMessageAt: new Date(START + 8 * MINUTE).toISOString(),
    }),
    conversation("agent-b", {
      title: "Nightly check",
      workspaceId: "wks-1",
      lastUserMessageAt: new Date(START + 8 * MINUTE).toISOString(),
    }),
  ];
  const pages = new Map([
    ["agent-a", () => clock.read(10, tail([assistantRow(SINGLE, START + 9 * MINUTE)]))],
    ["agent-b", tail([])],
  ]);
  const paseo = fakePaseo(entries, pages, "hang");
  const { instance, sent, logs } = service(paseo, {
    now: clock.now, startedAt: START, timers: clock, budgetMs: 4_000,
  });

  const firstStart = clock.now();
  const first = await clock.drive(instance.runOnce());
  assert.equal(first.status, "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, "Questions waiting in “Nightly check”",
    "a name that never answers leaves the conversation title");
  assert.equal(paseo.calls.workspaces, 1, "the name lookup was attempted");
  const firstElapsed = clock.now() - firstStart;
  assert.ok(firstElapsed >= 2_000 && firstElapsed <= 2_100,
    `the name lookup waits at most two seconds when the scan budget allows it (${firstElapsed} ms)`);
  assert.equal(logs.filter(([message]) => /did not answer in time/.test(message)).length, 1);

  // A second fresh conversation in a later scan times out again; the failure kind is logged once.
  pages.set("agent-b", () => clock.read(10, tail([assistantRow(SINGLE, START + 9 * MINUTE)])));
  clock.advance(MINUTE);
  const second = await clock.drive(instance.runOnce());
  assert.equal(second.status, "sent");
  assert.equal(sent.length, 2);
  assert.equal(logs.filter(([message]) => /did not answer in time/.test(message)).length, 1,
    "the timeout is logged once, not on every scan");
});

test("project: the name lookup never outlives the scan budget", async () => {
  const clock = createVirtualClock(START + 10 * MINUTE);
  const entries = [];
  const pages = new Map();
  // Twelve quiet conversations occupy three 900 ms read waves; the waiting conversation is the
  // thirteenth candidate, read in the fourth wave. The name lookup then gets only the remaining
  // 400 ms of the four-second budget.
  for (let index = 0; index < 12; index += 1) {
    const id = `quiet-${String(index).padStart(2, "0")}`;
    entries.push(conversation(id, {
      updatedAt: new Date(START + 9 * MINUTE + index * 100).toISOString(),
      lastUserMessageAt: new Date(START + 8 * MINUTE).toISOString(),
    }));
    pages.set(id, () => clock.read(900, tail([])));
  }
  entries.push(conversation("agent-waiting", {
    title: "Nightly check",
    workspaceId: "wks-1",
    updatedAt: new Date(START + 1 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 8 * MINUTE).toISOString(),
  }));
  pages.set("agent-waiting", () => clock.read(900, tail([assistantRow(SINGLE, START + 9 * MINUTE)])));

  const paseo = fakePaseo(entries, pages, "hang");
  const { instance, sent, logs } = service(paseo, {
    now: clock.now, startedAt: START, timers: clock, budgetMs: 4_000,
  });
  const started = clock.now();
  const result = await clock.drive(instance.runOnce());
  const elapsed = clock.now() - started;
  assert.equal(result.status, "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, "Questions waiting in “Nightly check”");
  assert.equal(paseo.calls.workspaces, 1);
  assert.ok(elapsed <= 4_000, `the scan took ${elapsed} ms, past the 4000 ms budget`);
  assert.equal(logs.filter(([message]) => /did not answer in time/.test(message)).length, 1);
});

// ---------------------------------------------------------------------------
// The state file's waiting markers.
// ---------------------------------------------------------------------------

test("state: waiting markers are bounded and evicted least recently scanned first", async () => {
  const state = new stateModule.QuestionNotificationState({ file: null, limit: 3 });
  state.setInstalledAt(START);
  state.observe("a", { replyFingerprint: null });
  state.observe("b", { replyFingerprint: "f-b" });
  state.observe("c", { replyFingerprint: null });
  assert.equal(state.observation("a").replyFingerprint, null);
  assert.equal(state.observation("b").replyFingerprint, "f-b");
  assert.equal(state.waitingSize, 3);

  state.observe("d", { replyFingerprint: "f-d" });
  assert.equal(state.observation("a"), undefined, "the least recently scanned marker is dropped");
  assert.equal(state.waitingSize, 3);

  // Reading one again makes it the newest, so the next insert drops the next-oldest one.
  state.observe("b", { replyFingerprint: "f-b" });
  state.observe("e", { replyFingerprint: null });
  assert.equal(state.observation("b").replyFingerprint, "f-b");
  assert.equal(state.observation("c"), undefined);
  assert.equal(state.observation("d").replyFingerprint, "f-d");
  assert.equal(state.observation("e").replyFingerprint, null);
});

test("state: waiting markers survive a reload and an older version 2 file still loads", async (t) => {
  const file = temporaryStateFile(t);
  const first = new stateModule.QuestionNotificationState({ file });
  first.setInstalledAt(START);
  first.remember({ agentId: "agent-a", replyFingerprint: "f-a" });
  first.observe("agent-a", { replyFingerprint: "f-a", askedAt: START + 5 * MINUTE, lastUserMessageAt: null });
  first.observe("agent-b", { replyFingerprint: null });
  await first.flush();
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(stored.version, 2, "the marker addition does not change the file version");
  assert.deepEqual(
    stored.waiting.map(entry =>
      [entry.agentId, entry.replyFingerprint, entry.askedAt, entry.lastUserMessageAt]),
    [
      ["agent-a", "f-a", START + 5 * MINUTE, null],
      ["agent-b", null, null, null],
    ],
  );

  const reloaded = new stateModule.QuestionNotificationState({ file });
  await reloaded.load();
  assert.equal(reloaded.fileExists, true);
  assert.equal(reloaded.observation("agent-a").replyFingerprint, "f-a");
  assert.equal(reloaded.observation("agent-a").askedAt, START + 5 * MINUTE);
  assert.equal(reloaded.observation("agent-b").replyFingerprint, null);
  assert.equal(reloaded.observation("never-seen"), undefined);

  // A file written before this feature has no `waiting` array: it is still a valid version 2
  // file, so the identity set and the install instant survive the upgrade.
  const directory = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-watched-old-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const legacy = join(directory, "question-notifications.json");
  fs.writeFileSync(legacy, JSON.stringify({
    version: 2,
    installedAt: START,
    replies: [{ agentId: "agent-a", replyFingerprint: "f-a", lastUserMessageAt: null }],
  }), "utf8");
  const old = new stateModule.QuestionNotificationState({ file: legacy });
  await old.load();
  assert.equal(old.fileExists, true);
  assert.equal(old.installedAt, START);
  assert.equal(old.has(rules.questionNotificationKey({ agentId: "agent-a", replyFingerprint: "f-a" })), true);
  assert.equal(old.observation("agent-a"), undefined, "no marker is invented for an old file");
});

// ---------------------------------------------------------------------------
// Upgrade boundaries: an old file, a deleted file and a restart with markers.
// ---------------------------------------------------------------------------

/** Run one service scan and return the state file's parsed contents. */
async function scanWithState(t, paseo, options) {
  const file = options.stateFile ?? temporaryStateFile(t);
  const run = service(paseo, { ...options, stateFile: file });
  const result = await run.instance.runOnce();
  await run.instance.flushState();
  return { ...run, result, file };
}

test("upgrade: an old version 2 file without markers does not announce the waiting batch", async (t) => {
  const when = clock(START + 10 * MINUTE);
  const entries = ["agent-a", "agent-b", "agent-c"].map(id => conversation(id, {
    updatedAt: new Date(START + 9 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 8 * MINUTE).toISOString(),
  }));
  const pages = new Map(entries.map(({ agent }) => [
    agent.id,
    tail([assistantRow(SINGLE, START - 5 * MINUTE)]),
  ]));
  const paseo = fakePaseo(entries, pages);
  const file = temporaryStateFile(t);

  // A build before rule 14 already announced these replies and wrote their identities. It had
  // no `waiting` array, so on the upgrade read no conversation has been observed yet.
  const before = await scanWithState(t, paseo, { now: when.now, startedAt: START, stateFile: file });
  assert.equal(before.result.status, "sent");
  assert.equal(before.sent.length, 1, "the old build announced the batch once");
  const oldDocument = JSON.parse(fs.readFileSync(file, "utf8"));
  delete oldDocument.waiting;
  fs.writeFileSync(file, JSON.stringify(oldDocument), "utf8");

  // The upgrade starts later; the same three replies are still waiting.
  when.advance(2 * MINUTE);
  const after = await scanWithState(t, paseo, { now: when.now, startedAt: when.value, stateFile: file });
  assert.equal(after.result.status, "idle");
  assert.equal(after.result.waiting, 3);
  assert.equal(after.sent.length, 0, "an upgrade must not announce a waiting batch");
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(stored.installedAt, START, "the upgrade keeps the original install instant");
  assert.equal(stored.waiting.length, 3, "the first upgrade scan records the three observations");
});

test("upgrade: a deleted state file does not announce the waiting batch again", async (t) => {
  const when = clock(START + 10 * MINUTE);
  const entries = [conversation("agent-a", {
    lastUserMessageAt: new Date(START + 8 * MINUTE).toISOString(),
  })];
  const pages = new Map([["agent-a", tail([assistantRow(SINGLE, START + 9 * MINUTE)])]]);
  const paseo = fakePaseo(entries, pages);
  const file = temporaryStateFile(t);

  const first = await scanWithState(t, paseo, { now: when.now, startedAt: START, stateFile: file });
  assert.equal(first.result.status, "sent");
  assert.equal(first.sent.length, 1);
  fs.rmSync(file);

  // A lost file is a new install instant: every reply that is already waiting is old.
  when.advance(2 * MINUTE);
  const second = await scanWithState(t, paseo, { now: when.now, startedAt: when.value, stateFile: file });
  assert.equal(second.result.status, "idle");
  assert.equal(second.sent.length, 0, "a missing state file must not release a batch");
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(stored.installedAt, when.value, "the new start becomes the install instant");
});

test("restart: a marker loaded from the file keeps a moved stamp from announcing the same wait", async (t) => {
  const when = clock(START + 10 * MINUTE);
  const entries = [quietConversation("agent-a")];
  const pages = new Map([["agent-a", tail([])]]);
  const paseo = fakePaseo(entries, pages);
  const file = temporaryStateFile(t);

  await scanWithState(t, paseo, { now: when.now, startedAt: START, stateFile: file });
  pages.set("agent-a", tail([assistantRow(SINGLE, START + 5 * MINUTE)]));
  when.advance(MINUTE);
  const sent = await scanWithState(t, paseo, { now: when.now, startedAt: START, stateFile: file });
  assert.equal(sent.result.status, "sent");
  assert.equal(sent.sent.length, 1);

  // The daemon restarts. Before it starts, another plugin moves the directory stamp; the reply
  // itself did not change, so the loaded marker must keep the wait quiet.
  entries[0].agent.lastUserMessageAt = new Date(START + 15 * MINUTE).toISOString();
  entries[0].agent.updatedAt = new Date(START + 15 * MINUTE).toISOString();
  when.advance(2 * MINUTE);
  const restarted = await scanWithState(t, paseo, { now: when.now, startedAt: when.value, stateFile: file });
  assert.equal(restarted.result.status, "idle");
  assert.equal(restarted.sent.length, 0, "the marker survives the restart and the moved stamp");
});

test("upgrade boundary: a moved stamp before the upgrade can repeat one already announced reply", async (t) => {
  // This is the documented boundary of rule 14: an old file has identities but no markers, so
  // the first upgrade scan falls back to the pre-rule identity rules. The guide states that a
  // reply whose stamp another plugin moved before the upgrade can be announced once more. The
  // test pins that boundary so a future change cannot widen or silently narrow it.
  const when = clock(START + 10 * MINUTE);
  const entries = [conversation("agent-a", {
    updatedAt: new Date(START + 9 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 8 * MINUTE).toISOString(),
  })];
  const pages = new Map([["agent-a", tail([assistantRow(SINGLE, START + 5 * MINUTE)])]]);
  const paseo = fakePaseo(entries, pages);
  const file = temporaryStateFile(t);

  const before = await scanWithState(t, paseo, { now: when.now, startedAt: START, stateFile: file });
  assert.equal(before.result.status, "sent");
  assert.equal(before.sent.length, 1);
  const oldDocument = JSON.parse(fs.readFileSync(file, "utf8"));
  delete oldDocument.waiting;
  fs.writeFileSync(file, JSON.stringify(oldDocument), "utf8");

  entries[0].agent.lastUserMessageAt = new Date(START + 15 * MINUTE).toISOString();
  entries[0].agent.updatedAt = new Date(START + 15 * MINUTE).toISOString();
  when.advance(2 * MINUTE);
  const after = await scanWithState(t, paseo, { now: when.now, startedAt: when.value, stateFile: file });
  assert.equal(after.result.status, "sent");
  assert.equal(after.sent.length, 1, "the old identity set cannot recognise a moved stamp");
});

// ---------------------------------------------------------------------------
// The reminder ladder follows the first send, including a watched one.
// ---------------------------------------------------------------------------

test("reminder: a watched appearance starts the thirty-minute clock", async () => {
  const when = clock(START + 10 * MINUTE);
  const entries = [quietConversation("agent-a")];
  const pages = new Map([["agent-a", tail([])]]);
  const paseo = fakePaseo(entries, pages);
  const { instance, sent } = service(paseo, { now: when.now, startedAt: START });

  await instance.runOnce();
  pages.set("agent-a", tail([assistantRow(SINGLE, START + 5 * MINUTE)]));
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 1);
  const firstAt = when.value;

  // Still waiting, one minute short of the reminder.
  when.set(firstAt + 29 * MINUTE);
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 1);

  // The reminder clock is the plugin's own first-send instant.
  when.set(firstAt + 30 * MINUTE);
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 2);
  assert.match(sent[1].key, /^n1:/);
  assert.equal(sent[1].open.params.agentId, "agent-a");
});

// ---------------------------------------------------------------------------
// The rule helpers stay explicit so a later edit cannot flip the polarity.
// ---------------------------------------------------------------------------

test("rules: the watched decision distinguishes never seen, seen empty and the same reply", () => {
  const row = { replyFingerprint: "f1", askedAt: START + 5 * MINUTE, lastUserMessageAt: START + 4 * MINUTE };
  const empty = { replyFingerprint: null, askedAt: null, lastUserMessageAt: null };
  const seen = { replyFingerprint: "f1", askedAt: START + 5 * MINUTE, lastUserMessageAt: START + 4 * MINUTE };
  assert.equal(rules.questionAppearanceIsWatched(undefined, row), false, "never seen");
  assert.equal(rules.questionAppearanceIsWatched(empty, row), true, "seen empty");
  assert.equal(rules.questionAppearanceIsWatched(seen, row), false, "same reply still waiting");
  assert.equal(rules.questionReplyStillWaiting(undefined, row), false);
  assert.equal(rules.questionReplyStillWaiting(empty, row), false);
  assert.equal(rules.questionReplyStillWaiting(seen, row), true);
  assert.equal(rules.questionReplyStillWaiting({ ...seen, replyFingerprint: "f0" }, row), false);
  // A moved stamp with the same reply page instant is another plugin's message, not a re-ask.
  assert.equal(rules.questionReplyStillWaiting(
    { ...seen, lastUserMessageAt: START + 1 * MINUTE }, row,
  ), true);
  // A moved stamp with a newer reply is the same words asked again after a human answer.
  assert.equal(rules.questionReplyStillWaiting(
    seen,
    { ...row, askedAt: START + 9 * MINUTE, lastUserMessageAt: START + 6 * MINUTE },
  ), false);
});
