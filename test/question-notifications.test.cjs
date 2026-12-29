const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createVirtualClock } = require("./helpers/virtual-clock.cjs");
const { teardown } = require("./helpers/teardown.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const rules = tsModules.load(join(repositoryRoot, "shared/question-notifications.ts"));
const server = tsModules.load(join(repositoryRoot, "server/question-notifications.ts"));
const stateModule = tsModules.load(join(repositoryRoot, "server/question-notification-state.ts"));
const unanswered = tsModules.load(join(repositoryRoot, "server/unanswered-questions.ts"));

const MINUTE = 60_000;
const START = Date.UTC(2026, 2, 15, 12, 0, 0);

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
      updatedAt: new Date(Date.now() - MINUTE).toISOString(),
      lastUserMessageAt: new Date(Date.now() - MINUTE).toISOString(),
      labels: {},
      runtimeInfo: { sessionId: null },
      status: "idle",
      ...overrides,
    },
    project: {},
  };
}

function fakePaseo(entries, pages) {
  const reads = [];
  return {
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
}

/** A controllable clock: `now` reads it, the fake timer advances it when it fires. */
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

/**
 * Let the pending work run until `ready()` holds; fail the test if it never does.
 * Bounded by time, not by a tick count: file I/O resolves on the thread pool, and on a busy
 * machine a fixed number of event-loop turns can pass before a read or write completes.
 */
async function until(ready, limitMs = 5000) {
  const stopAt = Date.now() + limitMs;
  for (let tick = 0; !ready() && Date.now() < stopAt; tick += 1) {
    await new Promise(resolveTick => (tick < 500 ? setImmediate(resolveTick) : setTimeout(resolveTick, 1)));
  }
  assert.equal(ready(), true, "the fixture reached the expected point");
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
  const directory = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-notify-"));
  assert.equal(resolve(directory).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary state directory must live outside the repository");
  teardown(t, directory);
  return join(directory, name);
}

test("children share their parent's notification across scans, while a different workspace gets its own", async () => {
  const parentLabel = parent => ({ "paseo.parent-agent-id": parent });
  const creation = START + MINUTE;
  const askedAt = creation + MINUTE;
  const siblingAt = askedAt + 5 * MINUTE;
  const c = clock(askedAt + 1);
  const at = value => new Date(value).toISOString();
  const lead = (id, workspaceId) => conversation(id, { workspaceId, updatedAt: at(creation) });
  const child = (id, parent, overrides = {}) => conversation(id, {
    labels: parentLabel(parent), workspaceId: "hidden", createdAt: at(creation), updatedAt: at(askedAt),
    lastUserMessageAt: null, ...overrides,
  });
  const visible = [lead("lead-a", "workspace-a"), lead("lead-b", "workspace-b")];
  const hidden = [
    child("first", "lead-a"), child("second", "lead-a"), child("sibling", "lead-a", { status: "running" }),
    child("another-workspace", "lead-b"), child("another-sibling", "lead-b"),
    child("helper", "lead-a", { background: true }),
    child("old-child", "lead-a", { createdAt: at(START - MINUTE) }),
  ];
  const pages = new Map(hidden.map(({ agent }) => [agent.id, tail([assistantRow(SINGLE, askedAt)])]));
  const paseo = fakePaseo(visible, pages);
  paseo.agents.list = async ({ filter }) => ({
    entries: filter.includeBackground ? [...visible, ...hidden] : visible,
    pageInfo: { hasMore: false },
  });
  pages.set("another-sibling", tail([assistantRow(SINGLE, askedAt + 1)]));
  c.set(askedAt + 2);
  paseo.workspaces = { list: async () => ({ entries: [
    { id: "workspace-a", projectDisplayName: "Shop" },
    { id: "workspace-b", projectDisplayName: "Docs" },
  ] }) };
  const { instance, sent } = service(paseo, { now: c.now, startedAt: START, agentPlacements: new Map() });
  await instance.runOnce();
  assert.equal(sent.length, 2, "one alert per parent workspace, including children with no user message");
  const byTarget = Object.fromEntries(sent.map(item => [item.open.params.agentId, item.title]));
  assert.deepEqual(byTarget, {
    first: "Longest-waiting conversation in the “Shop” project · 2 conversations waiting in this batch",
    "another-workspace": "Longest-waiting conversation in the “Docs” project · 2 conversations waiting in this batch",
  });
  assert.ok(!paseo.reads.some(read => read.id === "helper"));

  const sibling = hidden.find(({ agent }) => agent.id === "sibling").agent;
  Object.assign(sibling, { status: "idle", updatedAt: at(siblingAt) });
  pages.set("sibling", tail([assistantRow(SINGLE, siblingAt)]));
  c.set(siblingAt + 1);
  await instance.runOnce({ freshDirectory: true });
  assert.equal(sent.length, 2, "a later sibling joins the workspace's active alert");

  const nextAt = siblingAt + MINUTE;
  for (const id of ["first", "second", "sibling"]) {
    pages.set(id, tail([assistantRow(SINGLE, askedAt), userRow("1A", nextAt - 1)]));
  }
  c.set(nextAt);
  await instance.runOnce({ freshDirectory: true });
  pages.set("sibling", tail([assistantRow(SINGLE, nextAt + 1)]));
  Object.assign(sibling, { lastUserMessageAt: at(nextAt), updatedAt: at(nextAt + 1) });
  c.set(nextAt + 2);
  await instance.runOnce({ freshDirectory: true });
  assert.equal(sent.length, 3, "a new question can notify after the prior batch is no longer waiting");
  assert.equal(sent.at(-1).open.params.agentId, "sibling");
});

test("a detached child in a hidden workspace can notify before its first user message", async () => {
  const { noteAgentPlacement, forgetArchivedAgentPlacement } = tsModules.load(
    join(repositoryRoot, "server/agent-placements.ts"),
  );
  const agentPlacements = new Map();
  const createdAt = START + MINUTE;
  const askedAt = createdAt + MINUTE;
  const parentId = "archived-parent";
  const child = conversation("detached", {
    workspaceId: "hidden", createdAt: new Date(createdAt).toISOString(),
    updatedAt: new Date(askedAt).toISOString(), lastUserMessageAt: null,
  });
  const pages = new Map([[child.agent.id, tail([assistantRow(SINGLE, askedAt)])]]);
  const paseo = fakePaseo([], pages);
  paseo.agents.list = async ({ filter }) => ({
    entries: filter.includeBackground ? [child] : [], pageInfo: { hasMore: false },
  });
  noteAgentPlacement(agentPlacements, { id: child.agent.id, parentAgentId: parentId, background: false });
  forgetArchivedAgentPlacement(agentPlacements, parentId);

  const { instance, sent } = service(paseo, { now: () => askedAt + MINUTE, agentPlacements });
  await instance.runOnce();
  assert.deepEqual(sent.map(item => item.open), [
    { type: "screen", screenId: "answer-queue", params: {
      agentId: child.agent.id, askedAt: String(askedAt),
      replyFingerprint: "8089b139", lastUserMessageAt: "null",
    } },
  ]);
  await instance.runOnce({ freshDirectory: true });
  assert.equal(sent.length, 1, "the detached reply still has just one notification identity");
});

// ---------------------------------------------------------------------------
// Rule 1: what counts as a new question.
// ---------------------------------------------------------------------------

test.beforeEach(() => unanswered.clearUnansweredCache());

test("rule 1: a reply with lettered questions that arrives after start sends one notification", async () => {
  const when = clock(START + 10 * MINUTE);
  const agentA = conversation("agent-a");
  const pages = new Map([["agent-a", tail([assistantRow(TWO, START + 9 * MINUTE)])]]);
  const paseo = fakePaseo([agentA], pages);
  const { instance, sent } = service(paseo, { now: when.now });
  const result = await instance.runOnce();
  assert.equal(result.status, "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].open.params.agentId, "agent-a");
  assert.deepEqual(sent[0].open, { type: "screen", screenId: "answer-queue", params: {
    agentId: "agent-a", askedAt: String(START + 9 * MINUTE),
    replyFingerprint: "92854236", lastUserMessageAt: String(Date.parse(agentA.agent.lastUserMessageAt)),
  } });
  assert.match(sent[0].title, /agent-a/);
  assert.equal(sent[0].body, "2 questions · Which plan? · A Ship today · B Wait");
  assert.deepEqual(paseo.reads.map(read => read.options.direction), ["tail"]);
});

test("rule 1: a prose reply after the asking reply keeps the fingerprint, identity and reminder clock", async t => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  const askedAt = START + 5 * MINUTE;
  const entry = conversation("agent-a", {
    updatedAt: new Date(askedAt).toISOString(),
    lastUserMessageAt: new Date(askedAt - 2 * MINUTE).toISOString(),
  });
  const pages = new Map([["agent-a", tail([assistantRow(TWO, askedAt)])]]);
  const paseo = fakePaseo([entry], pages);
  const scan = (options = {}) => unanswered.scanUnansweredQuestions({
    paseo, now: when.now, budgetMs: 1500, cache: false, ...options,
  });

  const first = await scan();
  assert.equal(first.rows.length, 1);
  const firstRow = first.rows[0];
  assert.equal(firstRow.replyFingerprint, "92854236", "the asking reply keeps the baseline fingerprint");

  // The agent adds a prose reply after the question; the directory's user message does not move.
  pages.set("agent-a", tail([
    assistantRow(TWO, askedAt),
    assistantRow("Still thinking about it.", askedAt + 30_000),
  ]));
  const second = await scan();
  assert.equal(second.rows.length, 1);
  const secondRow = second.rows[0];
  assert.equal(secondRow.askedAt, firstRow.askedAt, "the wait still starts at the asking reply");
  assert.equal(secondRow.replyFingerprint, firstRow.replyFingerprint, "the later prose reply leaves the fingerprint unchanged");
  assert.equal(rules.questionReplyStillWaiting({
    replyFingerprint: firstRow.replyFingerprint,
    askedAt: firstRow.askedAt,
    lastUserMessageAt: firstRow.lastUserMessageAt,
  }, secondRow), true, "the same waiting reply is still recognised as waiting");
  const seen = new Set([rules.questionNotificationKey(firstRow)]);
  assert.equal(rules.selectNewQuestionRows([secondRow], { seen, dismissed: [] }).length, 0,
    "the same identity is not selected as a new notification");
  assert.equal(rules.selectNewQuestionRows([secondRow], { seen: new Set(), dismissed: [] }).length, 1,
    "the selector is not empty when the identity is unseen");
  const queue = await scan({ queue: true });
  assert.equal(queue.rows[0].replyText, TWO, "the queue row carries the asking reply's text, not the later prose");

  const { instance, sent } = service(paseo, { now: when.now, startedAt: START, stateFile: file });
  when.set(START + 10 * MINUTE);
  pages.set("agent-a", tail([assistantRow(TWO, askedAt)]));
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 1);
  await instance.flushState();
  const before = JSON.parse(fs.readFileSync(file, "utf8")).replies.find(item => item.agentId === "agent-a");
  assert.equal(before.replyFingerprint, "92854236");
  assert.equal(typeof before.notifiedAt, "number", "the first notification starts the reminder clock");

  pages.set("agent-a", tail([
    assistantRow(TWO, askedAt),
    assistantRow("Still thinking about it.", askedAt + 30_000),
  ]));
  when.advance(MINUTE);
  const again = await instance.runOnce({ freshDirectory: true });
  assert.notEqual(again.status, "sent");
  assert.equal(sent.length, 1, "the prose reply does not send a second notification");
  await instance.flushState();
  const after = JSON.parse(fs.readFileSync(file, "utf8")).replies.find(item => item.agentId === "agent-a");
  assert.equal(after.replyFingerprint, before.replyFingerprint);
  assert.equal(after.lastUserMessageAt, before.lastUserMessageAt);
  assert.equal(after.notifiedAt, before.notifiedAt, "the reminder clock is not reset");
});

test("rule 1: a human message after the reply means the person answered", async () => {
  const when = clock(START + 10 * MINUTE);
  const pages = new Map([["agent-a", tail([
    assistantRow(TWO, START + 5 * MINUTE), userRow("1A 2B", START + 6 * MINUTE),
  ])]]);
  const paseo = fakePaseo([conversation("agent-a")], pages);
  const { instance, sent } = service(paseo, { now: when.now });
  const result = await instance.runOnce();
  assert.equal(result.status, "idle");
  assert.equal(result.waiting, 0);
  assert.equal(sent.length, 0);
});

test("rule 1: a reply without lettered questions is never notified", async () => {
  const when = clock(START + 10 * MINUTE);
  const pages = new Map([["agent-a", tail([assistantRow("[System] done", START + 5 * MINUTE)])]]);
  const paseo = fakePaseo([conversation("agent-a")], pages);
  const { instance, sent } = service(paseo, { now: when.now });
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 0);
});

test("rule 1: a running, archived or stale conversation is not read", async () => {
  const when = clock(START + 10 * MINUTE);
  for (const options of [{ status: "running" }, { archivedAt: new Date(START).toISOString() }]) {
    const paseo = fakePaseo([conversation("agent-a", options)], new Map());
    const { instance, sent } = service(paseo, { now: when.now });
    await instance.runOnce();
    assert.equal(sent.length, 0, JSON.stringify(options));
    assert.equal(paseo.reads.length, 0, JSON.stringify(options));
  }
  const paseo = fakePaseo([conversation("agent-a")], new Map([["agent-a", tail([], {
    staleCursor: "c1",
  })]]));
  const { instance, sent } = service(paseo, { now: when.now });
  await instance.runOnce();
  assert.equal(sent.length, 0, "a page the host marked stale is not a reply");
});

test("rule 1: the daemon has no host handle yet", async () => {
  const { instance, sent } = service(null, { now: () => START });
  assert.equal((await instance.runOnce()).status, "no-host");
  assert.equal(sent.length, 0);
});

test("rule 1: a host without timeline access answers unsupported", async () => {
  const { instance, sent } = service({ agents: {} }, { now: () => START });
  assert.equal((await instance.runOnce()).status, "unsupported");
  assert.equal(sent.length, 0);
});

test("rule 11: the banner names the questions, not the agent's reply text", () => {
  const text = rules.formatQuestionNotification([ROW], "en");
  assert.equal(text.title, "Questions waiting in “Nightly build”");
  assert.equal(text.body, "2 questions · Which plan?");
  assert.ok(!text.body.includes("Reply with 1A 2B"), "the reply preview belongs to the host's notice");
});

// ---------------------------------------------------------------------------
// Rule 12: not in this feature.
// ---------------------------------------------------------------------------

test("rule 12: a reply that is not a question set never sends", async () => {
  const when = clock(START + 10 * MINUTE);
  const paseo = fakePaseo([conversation("agent-a")], new Map([
    ["agent-a", tail([assistantRow("Finished the build. Anything else?", START + 5 * MINUTE)])],
  ]));
  const { instance, sent } = service(paseo, { now: when.now });
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 0);
});

// ---------------------------------------------------------------------------
// Rule 2: state the server cannot see.
// ---------------------------------------------------------------------------

test("rule 2: a card dismissed with Not options is not notified", async () => {
  const when = clock(START + 10 * MINUTE);
  const askedAt = START + 5 * MINUTE;
  const paseo = fakePaseo([conversation("agent-a")], new Map([["agent-a", tail([assistantRow(TWO, askedAt)])]]));
  const { instance, sent } = service(paseo, {
    now: when.now,
    readSettings: async () => ({
      enabled: true, language: "en", dismissed: [{ agentId: "agent-a", at: askedAt }],
    }),
  });
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 0);
});

test("rule 2: a card dismissed before it was announced stays dismissed after a replay", async (t) => {
  const file = temporaryStateFile(t);
  const askedAt = START + 6 * MINUTE;
  const stamp = {
    updatedAt: new Date(askedAt).toISOString(),
    lastUserMessageAt: new Date(START + 5 * MINUTE).toISOString(),
  };
  const dismissed = [{ agentId: "agent-a", at: askedAt }];
  const settings = async () => ({ enabled: true, language: "en", dismissed });
  const first = service(fakePaseo([conversation("agent-a", { ...stamp })], new Map([
    ["agent-a", tail([userRow("q1", START + 5 * MINUTE), assistantRow(SINGLE, askedAt)])],
  ])), { now: () => START + 10 * MINUTE, startedAt: START, stateFile: file, readSettings: settings });
  assert.equal((await first.instance.runOnce()).status, "idle");
  assert.equal(first.sent.length, 0, "a dismissed card is not notified");
  await first.instance.flushState();

  // A daemon restart rebuilds the page through a replay: every row is restamped, so the
  // dismissal's page instant no longer matches. The identity recorded when the card was
  // dismissed does, and the card must stay quiet.
  const replayAt = START + 40 * MINUTE;
  const second = service(fakePaseo([conversation("agent-a", { ...stamp })], new Map([
    ["agent-a", tail([userRow("q1", replayAt), assistantRow(SINGLE, replayAt)])],
  ])), { now: () => replayAt, startedAt: replayAt, stateFile: file, readSettings: settings });
  const after = await second.instance.runOnce();
  assert.equal(after.status, "idle");
  assert.equal(second.sent.length, 0, "a replay that rewrites askedAt does not resurrect a dismissed card");
});

// ---------------------------------------------------------------------------
// Rule 3: startup baseline.
// ---------------------------------------------------------------------------

const QUIET = {
  updatedAt: new Date(START - 10 * MINUTE).toISOString(),
  lastUserMessageAt: new Date(START - 10 * MINUTE).toISOString(),
};

test("rule 3: a question that was already waiting when the plugin started is a baseline", async () => {
  const when = clock(START + 10 * MINUTE);
  const paseo = fakePaseo([conversation("agent-a", QUIET)], new Map([
    ["agent-a", tail([assistantRow(TWO, START - 5 * MINUTE)])],
  ]));
  const { instance, sent } = service(paseo, { now: when.now });
  const result = await instance.runOnce();
  assert.equal(result.status, "idle");
  assert.equal(result.waiting, 1, "the scan still read the waiting question");
  assert.equal(result.fresh, 0);
  assert.equal(sent.length, 0);
  // A later scan does not turn the baseline into a notification either.
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 0);
});

test("rule 3: a first install whose page came from a replay keeps a pre-install question quiet", async () => {
  const when = clock(START + 10 * MINUTE);
  const replayAt = START + 9 * MINUTE;
  // The daemon cold-starts and rebuilds the conversation with an ACP replay: every row on
  // the page carries the load instant, while the host record still holds the person's own
  // message from before the install.
  const paseo = fakePaseo([conversation("agent-a", {
    updatedAt: new Date(replayAt).toISOString(),
    lastUserMessageAt: new Date(START - 15 * MINUTE).toISOString(),
  })], new Map([
    ["agent-a", tail([
      userRow("old question", replayAt),
      assistantRow(SINGLE, replayAt),
    ])],
  ]));
  const { instance, sent } = service(paseo, { now: when.now });
  const result = await instance.runOnce();
  assert.equal(result.status, "idle");
  assert.equal(result.waiting, 1, "the scan still read the waiting question");
  assert.equal(sent.length, 0, "a restamped page must not turn a pre-install question into news");
});

test("rule 3: a baseline reply stays a baseline after the host refreshes the activity stamp", async () => {
  const when = clock(START + 10 * MINUTE);
  const entries = [conversation("agent-a", QUIET)];
  const paseo = fakePaseo(entries, new Map([
    ["agent-a", tail([assistantRow(TWO, START - 5 * MINUTE)])],
  ]));
  const { instance, sent } = service(paseo, { now: when.now });
  assert.equal((await instance.runOnce()).status, "idle");
  // A title, status or mode change touches the host's update stamp without adding a reply;
  // the stored last-user-message record does not move. The reply was already put in this
  // first-install process's identity set, so it is still not news.
  const touched = new Date(when.value).toISOString();
  entries[0].agent.updatedAt = touched;
  when.advance(MINUTE);
  const second = await instance.runOnce();
  assert.equal(second.status, "idle");
  assert.equal(second.fresh, 0);
  assert.equal(sent.length, 0, "an activity refresh must not unfreeze a remembered reply");
});

test("rule 3: a reply outside the first scan is new even with a timestamp before startup", async () => {
  const when = clock(START + 10 * MINUTE);
  const active = {
    updatedAt: new Date(START + 2 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 2 * MINUTE).toISOString(),
  };
  let page = tail([assistantRow("Done. Anything else?", START - 30 * MINUTE)]);
  const paseo = fakePaseo([conversation("agent-a", active)], new Map([["agent-a", () => page]]));
  const { instance, sent } = service(paseo, { now: when.now });
  const first = await instance.runOnce();
  assert.equal(first.status, "idle");
  assert.equal(sent.length, 0, "nothing was waiting in the first scan");
  // The reply only becomes visible now, and its provider stamp is older than the start
  // instant. The conversation is active after start-up, so it is news, not a baseline.
  page = tail([assistantRow(TWO, START - 5 * MINUTE)]);
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 1, "a reply outside the baseline is new regardless of its stamp");
});

test("rule 3: forty-one conversations do not turn the forty-first's old reply into news", async () => {
  const when = clock(START + 20 * MINUTE);
  const entries = [];
  const pages = new Map();
  for (let index = 0; index < 41; index += 1) {
    const id = `agent-${String(index).padStart(2, "0")}`;
    // The first forty were active after start-up; the forty-first was already quiet.
    const at = index < 40
      ? new Date(START + (40 - index) * MINUTE).toISOString()
      : new Date(START - 41 * MINUTE).toISOString();
    entries.push(conversation(id, { updatedAt: at, lastUserMessageAt: at }));
    pages.set(id, tail([assistantRow(SINGLE, START - 5 * MINUTE)]));
  }
  const paseo = fakePaseo(entries, pages);
  const { instance, sent } = service(paseo, { now: when.now });
  const first = await instance.runOnce();
  assert.equal(paseo.reads.length, 40,
    "every scan, including the first, reads at most forty conversations");
  assert.equal(first.status, "sent", "the forty conversations active after start-up are news");
  assert.equal(sent.length, 1);
  // A title or status update makes the forty-first the most recently active conversation.
  // It touches `updatedAt` only; `lastUserMessageAt` still says the person last spoke before
  // start-up, so the old reply is recognised when the scan finally reads it.
  const touched = new Date(when.value).toISOString();
  entries[40].agent.updatedAt = touched;
  when.advance(MINUTE);
  const before = paseo.reads.length;
  const second = await instance.runOnce();
  assert.equal(paseo.reads.length - before, 40, "the steady-state window is forty");
  assert.equal(second.fresh, 0);
  assert.equal(second.status, "idle");
  assert.equal(sent.length, 1, "the forty-first's old reply must not be announced");
});

test("rule 3: a replayed old reply with a new askedAt and a new updatedAt is not news", async () => {
  const clock = createVirtualClock(START + 10 * MINUTE);
  let slow = true;
  let release;
  const gate = new Promise(resolve => { release = value => resolve(value); });
  const quiet = {
    updatedAt: new Date(START - 10 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START - 10 * MINUTE).toISOString(),
  };
  const pages = new Map([
    ["agent-a", () => clock.read(10, tail([assistantRow(TWO, START - 5 * MINUTE)]))],
    ["agent-b", () => (slow
      ? gate
      : clock.read(10, tail([assistantRow(SINGLE, START + 9 * MINUTE)])))],
  ]);
  const entries = [
    conversation("agent-a", quiet),
    conversation("agent-b", { ...quiet }),
  ];
  const paseo = fakePaseo(entries, pages);
  const { instance, sent } = service(paseo, { now: clock.now, timers: clock, budgetMs: 50 });
  const first = await clock.drive(instance.runOnce());
  assert.equal(first.status, "idle");
  assert.equal(sent.length, 0, "only the quiet old reply was read, and it is not news");
  // The slow read now answers. The host's ACP `session/load` replay reports the same old
  // reply with the load instant as both `askedAt` and live `updatedAt`; `lastUserMessageAt`
  // is the stored value and stays before start-up. Rule 3 must not call this news.
  slow = false;
  entries[1].agent.updatedAt = new Date(START + 9 * MINUTE).toISOString();
  release(tail([assistantRow(SINGLE, START + 9 * MINUTE)]));
  await new Promise(resolve => setImmediate(resolve));
  const second = await clock.drive(instance.runOnce());
  assert.equal(second.status, "idle");
  assert.equal(second.waiting, 2);
  assert.equal(sent.length, 0, "a replay that rewrites the reply and activity times is not a new question");
});

test("rule 3: a partial directory does not make an old reply from a quiet conversation news", async () => {
  const clock = createVirtualClock(START + 10 * MINUTE);
  let partial = true;
  let page = 0;
  const activity = (id) => ({
    updatedAt: new Date(START - (id === "agent-late" ? 8 : 10) * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START - (id === "agent-late" ? 8 : 10) * MINUTE).toISOString(),
  });
  const paseo = {
    agents: {
      async list() {
        if (!partial) {
          return {
            entries: [conversation("agent-late", activity("agent-late"))],
            pageInfo: { hasMore: false, nextCursor: null },
          };
        }
        const index = page;
        page += 1;
        return {
          entries: [conversation(`agent-p${index}`, activity("old"))],
          pageInfo: { hasMore: true, nextCursor: `c${index}` },
        };
      },
      ref(id) {
        return {
          timeline: {
            async refetch() {
              const at = id === "agent-late" ? START - 4 * MINUTE : START - 5 * MINUTE;
              return tail([assistantRow(TWO, at)]);
            },
          },
        };
      },
    },
  };
  const { instance, sent } = service(paseo, { now: clock.now, timers: clock, budgetMs: 1_000 });
  const first = await clock.drive(instance.runOnce());
  assert.equal(first.status, "idle");
  assert.equal(sent.length, 0);
  // The next scan lists the whole directory and reads the old reply the partial scan never saw.
  partial = false;
  clock.advance(6_000);
  const second = await clock.drive(instance.runOnce());
  assert.equal(second.status, "idle");
  assert.equal(sent.length, 0, "a partial first scan must not turn a quiet old reply into news");
});

// ---------------------------------------------------------------------------
// Rule 4: once per reply.
// ---------------------------------------------------------------------------

test("rule 4: the same reply is sent once, and a later reply in that conversation is new", async () => {
  const when = clock(START + 10 * MINUTE);
  let page = tail([assistantRow(TWO, START + 5 * MINUTE)]);
  const paseo = fakePaseo([conversation("agent-a")], new Map([["agent-a", () => page]]));
  const { instance, sent } = service(paseo, { now: when.now });
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 1, "the same reply is never sent twice");

  when.advance(5 * MINUTE);
  page = tail([assistantRow(SINGLE, when.value)]);
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 2, "a later reply is a new question set");
});

test("rule 4: the key carries the agent, the reply-text hash and the directory's user message", () => {
  const a = {
    agentId: "a", askedAt: START, replyFingerprint: "f1", lastUserMessageAt: START + 5 * MINUTE,
  };
  assert.equal(rules.questionNotificationKey(a), `a\u0000f1\u0000${START + 5 * MINUTE}`);
  assert.equal(
    rules.questionNotificationKey({ ...a, lastUserMessageAt: null }),
    "a\u0000f1\u0000null",
    "a conversation with no user message still has one key",
  );
  assert.notEqual(
    rules.questionNotificationKey(a),
    rules.questionNotificationKey({ ...a, replyFingerprint: "f2" }),
  );
  assert.equal(
    rules.questionNotificationKey(a),
    rules.questionNotificationKey({ ...a, askedAt: START + 1 }),
    "a replay that rewrites the reply instant keeps the same identity",
  );
  assert.notEqual(
    rules.questionNotificationKey(a),
    rules.questionNotificationKey({ ...a, lastUserMessageAt: START + 6 * MINUTE }),
    "the person's next message is a new identity",
  );
  assert.notEqual(
    rules.questionNotificationKey(a),
    rules.questionNotificationKey({ ...a, agentId: "b" }),
  );
});

test("rule 4: the identity set is bounded", () => {
  assert.equal(rules.QUESTION_NOTIFICATION_SEEN_LIMIT, 500);
  const rows = [];
  for (let index = 0; index < 3; index += 1) {
    rows.push({ ...ROW, agentId: `agent-${index}`, askedAt: START + index, replyFingerprint: `f${index}` });
  }
  const seen = new Set(rows.map(row => rules.questionNotificationKey(row)));
  assert.equal(rules.selectNewQuestionRows(rows, { seen }).length, 0);
});

test("rule 4: the host dedup key names the reply, not the page instant a replay rewrites", async () => {
  const messageAt = START + 5 * MINUTE;
  const stamp = {
    updatedAt: new Date(START + 6 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(messageAt).toISOString(),
  };
  const live = service(fakePaseo([conversation("agent-a", { ...stamp })], new Map([
    ["agent-a", tail([userRow("q1", messageAt), assistantRow(SINGLE, START + 6 * MINUTE)])],
  ])), { now: () => START + 10 * MINUTE, startedAt: START });
  assert.equal((await live.instance.runOnce()).status, "sent");
  // The same reply on a replayed page: the page instant moved, the directory stamp did not.
  const replayAt = START + 40 * MINUTE;
  const replay = service(fakePaseo([conversation("agent-a", { ...stamp })], new Map([
    ["agent-a", tail([userRow("q1", replayAt), assistantRow(SINGLE, replayAt)])],
  ])), { now: () => replayAt, startedAt: START });
  assert.equal((await replay.instance.runOnce()).status, "sent");
  assert.equal(live.sent.length, 1);
  assert.equal(replay.sent.length, 1);
  assert.equal(live.sent[0].key, replay.sent[0].key,
    "the host dedup key of one reply must survive a replay that rewrites askedAt");
  assert.match(live.sent[0].key, /^q:[0-9a-f]{64}$/,
    "a digest keeps the key fixed-length whatever the agent id looks like");
});

// ---------------------------------------------------------------------------
// Rules 3 and 4: the identity file across restarts, first install, cleanup.
// ---------------------------------------------------------------------------

test("rule 3: a daemon restart reads the identity file; a replay stays quiet and a downtime reply is news", async (t) => {
  const file = temporaryStateFile(t);
  const quiet = {
    updatedAt: new Date(START - 10 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START - 10 * MINUTE).toISOString(),
  };
  const firstPaseo = fakePaseo([conversation("agent-a", { ...quiet })], new Map([
    ["agent-a", tail([assistantRow(SINGLE, START - 5 * MINUTE)])],
  ]));
  const first = service(firstPaseo, {
    now: () => START + 10 * MINUTE,
    startedAt: START,
    stateFile: file,
  });
  assert.equal((await first.instance.runOnce()).status, "idle");
  await first.instance.flushState();
  assert.equal(fs.existsSync(file), true, "the first run writes the identity file");
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(stored.version, 2);
  assert.equal(stored.replies.length, 1);
  assert.equal(stored.replies[0].agentId, "agent-a");
  assert.equal(typeof stored.replies[0].replyFingerprint, "string");
  assert.ok(stored.replies[0].replyFingerprint.length > 0);
  assert.deepEqual(Object.keys(stored.replies[0]).sort(),
    ["agentId", "lastUserMessageAt", "replyFingerprint"],
    "the file holds the conversation, the reply-text hash and the directory's user message");

  // The daemon comes back. Loading both agents replays their stored replies; the host rewrites
  // `askedAt` and live `updatedAt` to the load instant, but the identity file still names the
  // old reply. `agent-b`'s reply answers a message the person sent while the plugin was off:
  // its identity is new and its user-message stamp is after the install instant.
  const replayedAt = START + 20 * MINUTE;
  const secondPaseo = fakePaseo([
    conversation("agent-a", { ...quiet, updatedAt: new Date(replayedAt).toISOString() }),
    conversation("agent-b", {
      updatedAt: new Date(replayedAt).toISOString(),
      lastUserMessageAt: new Date(START + 15 * MINUTE).toISOString(),
    }),
  ], new Map([
    ["agent-a", tail([assistantRow(SINGLE, replayedAt)])],
    ["agent-b", tail([assistantRow(TWO, START + 15 * MINUTE)])],
  ]));
  const second = service(secondPaseo, {
    now: () => replayedAt,
    startedAt: replayedAt,
    stateFile: file,
  });
  const result = await second.instance.runOnce();
  assert.equal(result.status, "sent");
  assert.equal(result.fresh, 1, "only the reply that arrived during downtime is new");
  assert.doesNotMatch(second.sent[0].title, /2 conversations/,
    "the replayed old reply must not be merged into the notification");
  assert.deepEqual(second.sent.map(item => item.open.params.agentId), ["agent-b"],
    "the replayed old reply is suppressed and the downtime reply is announced");
});

test("rule 4: a replay that reshapes the page keeps an already-notified identity", async (t) => {
  const file = temporaryStateFile(t);
  const askedAt = START + 5 * MINUTE;
  // The person's own question was in the live page before the reply. The restart replays the
  // same conversation with that row outside the window: a different split, the same reply,
  // and every row carries the load instant instead of the original one.
  let page = tail([
    userRow("q1", START + 1 * MINUTE),
    userRow("q2", START + 2 * MINUTE),
    assistantRow(SINGLE, askedAt),
  ]);
  const stamp = new Date(START + 4 * MINUTE).toISOString();
  const entries = [conversation("agent-a", { updatedAt: stamp, lastUserMessageAt: stamp })];
  const paseo = fakePaseo(entries, new Map([["agent-a", () => page]]));
  const first = service(paseo, { now: () => START + 10 * MINUTE, startedAt: START, stateFile: file });
  assert.equal((await first.instance.runOnce()).status, "sent");
  await first.instance.flushState();

  const replayAt = START + 20 * MINUTE;
  page = tail([
    userRow("q2", replayAt),
    assistantRow(SINGLE, replayAt),
  ]);
  const second = service(fakePaseo(entries, new Map([["agent-a", () => page]])), {
    now: () => replayAt,
    startedAt: replayAt,
    stateFile: file,
  });
  const result = await second.instance.runOnce();
  assert.equal(result.status, "idle");
  assert.equal(result.waiting, 1, "the replayed page still shows the waiting reply");
  assert.equal(second.sent.length, 0,
    "the page's person-message count and row split are not part of the identity");
});

test("rule 3: a first install never announces questions that were already waiting in forty-one conversations", async () => {
  const when = clock(START + 20 * MINUTE);
  const entries = [];
  const pages = new Map();
  for (let index = 0; index < 41; index += 1) {
    const id = `agent-${String(index).padStart(2, "0")}`;
    const at = new Date(START - (10 + index) * MINUTE).toISOString();
    entries.push(conversation(id, { updatedAt: at, lastUserMessageAt: at }));
    pages.set(id, tail([assistantRow(SINGLE, START - 5 * MINUTE)]));
  }
  const paseo = fakePaseo(entries, pages);
  const { instance, sent } = service(paseo, { now: when.now });
  await instance.runOnce();
  assert.equal(sent.length, 0, "the forty conversations read first are all old");
  // A non-turn update brings the unread forty-first into the forty-conversation window. Its
  // last user message is still before start-up, so it is old too.
  entries[40].agent.updatedAt = new Date(when.value).toISOString();
  when.advance(MINUTE);
  await instance.runOnce();
  assert.equal(sent.length, 0, "a first install never announces a pre-start reply, even one read later");
  // The person now speaks in agent-00 and the agent answers with a new question set.
  const spokeAt = new Date(when.value + MINUTE).toISOString();
  entries[0].agent.lastUserMessageAt = spokeAt;
  entries[0].agent.updatedAt = spokeAt;
  pages.set("agent-00", tail([assistantRow(TWO, when.value + MINUTE)]));
  when.advance(2 * MINUTE);
  const result = await instance.runOnce();
  assert.equal(result.status, "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].open.params.agentId, "agent-00", "a reply to a post-install user message is news");
});

test("rule 3: an old question first read after a restart is still a baseline", async (t) => {
  const file = temporaryStateFile(t);
  const entries = [];
  const pages = new Map();
  for (let index = 0; index < 41; index += 1) {
    const id = `agent-${String(index).padStart(2, "0")}`;
    const at = new Date(START - (10 + index) * MINUTE).toISOString();
    entries.push(conversation(id, { updatedAt: at, lastUserMessageAt: at }));
    pages.set(id, tail([assistantRow(SINGLE, START - 5 * MINUTE)]));
  }
  const first = service(fakePaseo(entries, pages), {
    now: () => START + 10 * MINUTE,
    startedAt: START,
    stateFile: file,
  });
  assert.equal((await first.instance.runOnce()).status, "idle",
    "the forty questions read on the first run were all waiting before install");
  await first.instance.flushState();
  // A non-turn update lifts the never-read forty-first into the window. The plugin has
  // restarted, so only the install instant recorded in the state file can say that its
  // question was already waiting before the plugin existed.
  entries[40].agent.updatedAt = new Date(START + 20 * MINUTE).toISOString();
  const second = service(fakePaseo(entries, pages), {
    now: () => START + 30 * MINUTE,
    startedAt: START + 30 * MINUTE,
    stateFile: file,
  });
  const result = await second.instance.runOnce();
  assert.equal(result.status, "idle");
  assert.equal(result.waiting, 40, "the lifted question was read with the rest of the window");
  assert.equal(second.sent.length, 0, "an old question the first run never read stays a baseline");
});

test("rule 3: a machine message moves the directory stamp, so the same question asked again is news", async () => {
  const when = clock(START + 10 * MINUTE);
  // Another plugin or a coordinator submits a prompt; the host moves the conversation's
  // last-user-message record with it. The agent then asks the same words again: the identity
  // has moved, so this is a new question, once.
  const paseo = fakePaseo([conversation("agent-a", {
    updatedAt: new Date(START + 5 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 5 * MINUTE).toISOString(),
  })], new Map([
    ["agent-a", tail([
      assistantRow(SINGLE, START - 10 * MINUTE),
      userRow("[System: coordinator] keep going", START + 4 * MINUTE),
      assistantRow(SINGLE, START + 5 * MINUTE),
    ])],
  ]));
  const { instance, sent } = service(paseo, { now: when.now });
  const result = await instance.runOnce();
  assert.equal(result.status, "sent");
  assert.equal(sent.length, 1,
    "the host stamp includes automation, so a re-asked question is announced once");
});

test("rule 4: answering releases the identity, so the same words asked again notify again", async (t) => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  let page = tail([assistantRow(SINGLE, START + 5 * MINUTE)]);
  const paseo = fakePaseo([conversation("agent-a", {
    updatedAt: new Date(START + 4 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 4 * MINUTE).toISOString(),
  })], new Map([["agent-a", () => page]]));
  const { instance, sent } = service(paseo, { now: when.now, stateFile: file });
  assert.equal((await instance.runOnce()).status, "sent");
  // The person answers. The next scan reads the page successfully and sees no waiting reply.
  page = tail([
    assistantRow(SINGLE, START + 5 * MINUTE),
    userRow("1A", START + 6 * MINUTE),
  ]);
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "idle");
  // The agent asks exactly the same words again: it is a new question, not a duplicate.
  page = tail([assistantRow(SINGLE, START + 8 * MINUTE)]);
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 2);
});

test("rule 4: the same words asked again after an answer are news without an answered-page scan", async (t) => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  let page = tail([assistantRow(SINGLE, START + 5 * MINUTE)]);
  const entries = [conversation("agent-a", {
    updatedAt: new Date(START + 5 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 5 * MINUTE).toISOString(),
  })];
  const paseo = fakePaseo(entries, new Map([["agent-a", () => page]]));
  const { instance, sent } = service(paseo, { now: when.now, stateFile: file });
  assert.equal((await instance.runOnce()).status, "sent");
  // The person answers and the agent asks the same words again during that turn. The
  // conversation is running while the turn lasts, so no scan is ever handed the page that
  // ends with the person's answer; the next scan already sees the re-asked card. The answer
  // itself moved the host's last-user-message record, which is what makes the identity new.
  const answeredAt = new Date(START + 6 * MINUTE).toISOString();
  entries[0].agent.updatedAt = answeredAt;
  entries[0].agent.lastUserMessageAt = answeredAt;
  page = tail([
    assistantRow(SINGLE, START + 5 * MINUTE),
    userRow("1A", START + 6 * MINUTE),
    assistantRow(SINGLE, START + 9 * MINUTE),
  ]);
  when.advance(2 * MINUTE);
  const again = await instance.runOnce();
  assert.equal(again.status, "sent");
  assert.equal(sent.length, 2, "the answer makes the same words a new question");
});

test("rule 4: a corrupt state file is treated as no file, logged once, and replaced by a valid write", async (t) => {
  const file = temporaryStateFile(t);
  fs.writeFileSync(file, "{ not json", "utf8");
  const when = clock(START + 10 * MINUTE);
  const paseo = fakePaseo([conversation("agent-a", QUIET)], new Map([
    ["agent-a", tail([assistantRow(TWO, START - 5 * MINUTE)])],
  ]));
  const { instance, sent, logs } = service(paseo, { now: when.now, stateFile: file });
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 0, "the corrupt file is not trusted as an empty seen set");
  assert.equal(logs.filter(([message]) => /not valid/.test(message)).length, 1);
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(logs.filter(([message]) => /not valid/.test(message)).length, 1,
    "the read failure is written once, not on every scan");
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(stored.version, 2, "the next successful write replaces the corrupt file");
  assert.equal(stored.replies.length, 1);
});

test("rule 4: a write failure is logged once and the in-memory set still suppresses repeats", async (t) => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  const paseo = fakePaseo([conversation("agent-a", {
    updatedAt: new Date(START + 2 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 2 * MINUTE).toISOString(),
  })], new Map([["agent-a", tail([assistantRow(TWO, START + 5 * MINUTE)])]]));
  const { instance, sent, logs } = service(paseo, {
    now: when.now,
    stateFile: file,
    stateWriteFile: async () => { throw new Error("read-only data directory"); },
  });
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 1, "a failed write does not stop the notification");
  assert.equal(logs.filter(([message]) => /could not be written/.test(message)).length, 1);
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 1, "the in-memory identity still suppresses the same reply");
  assert.equal(logs.filter(([message]) => /could not be written/.test(message)).length, 1,
    "one line per failure streak, not one per scan");
});

test("rule 4: a configured state file name is both read and written", async (t) => {
  const file = temporaryStateFile(t, "custom-notification-state.json");
  const timers = { setTimeout: () => 1, clearTimeout: () => {} };
  const state = new stateModule.QuestionNotificationState({
    file, writeDebounceMs: 10_000, timers,
  });
  state.setInstalledAt(START);
  state.remember({ agentId: "agent-a", replyFingerprint: "f" });
  await state.flush();
  assert.equal(fs.existsSync(file), true, "the writer honours the configured file name");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).replies.length, 1);
  // A new instance reads the same file it just wrote: load and write name one path.
  const reloaded = new stateModule.QuestionNotificationState({ file });
  await reloaded.load();
  assert.equal(reloaded.fileExists, true);
  assert.equal(reloaded.has(rules.questionNotificationKey({ agentId: "agent-a", replyFingerprint: "f" })), true);
});

test("rule 4: a version 1 file is no file, and the first write is version 2", async (t) => {
  const file = temporaryStateFile(t);
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    replies: [{ agentId: "old-agent", replyFingerprint: "old-fingerprint" }],
  }), "utf8");
  const when = clock(START + 60 * MINUTE);
  const stamp = {
    updatedAt: new Date(START + 50 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 40 * MINUTE).toISOString(),
  };
  const { instance, sent } = service(fakePaseo([conversation("agent-a", { ...stamp })], new Map([
    ["agent-a", tail([assistantRow(SINGLE, START + 50 * MINUTE)])],
  ])), { now: when.now, startedAt: when.value, stateFile: file });
  const result = await instance.runOnce();
  await instance.flushState();
  assert.equal(result.status, "idle", "the upgrade start is the install instant, so this reply is old");
  assert.equal(sent.length, 0);
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(stored.version, 2);
  assert.equal(stored.installedAt, when.value, "the install instant is this start, not a value taken from the v1 file");
  assert.deepEqual(
    stored.replies.map(entry => [entry.agentId, entry.lastUserMessageAt]),
    [["agent-a", START + 40 * MINUTE]],
    "the baseline reply was recorded in the new format",
  );
});

test("rule 4: the 500-identity cap never drops a reply that is still waiting", () => {
  const keyOf = index => rules.questionNotificationKey({
    agentId: `agent-${index}`,
    replyFingerprint: `f-${index}`,
  });
  const state = new stateModule.QuestionNotificationState({ file: null, limit: 500 });
  for (let index = 0; index < 500; index += 1) {
    state.remember({ agentId: `agent-${index}`, replyFingerprint: `f-${index}` });
  }
  assert.equal(state.size, 500);
  // The oldest identity is still waiting; it must survive the new one being remembered.
  state.remember(
    { agentId: "agent-new", replyFingerprint: "f-new" },
    new Set([keyOf(0), keyOf(499)]),
  );
  assert.equal(state.size, 500);
  assert.equal(state.has(keyOf(0)), true, "a waiting identity was not evicted");
  assert.equal(state.has(keyOf(1)), false, "the oldest identity that is not waiting was evicted");

  // If every held identity is still waiting, the soft cap steps aside instead of forgetting a
  // reply the person has not answered.
  const pinned = new Set();
  for (let index = 0; index < 501; index += 1) pinned.add(keyOf(index));
  const allWaiting = new stateModule.QuestionNotificationState({ file: null, limit: 500 });
  for (let index = 0; index < 501; index += 1) {
    allWaiting.remember({ agentId: `agent-${index}`, replyFingerprint: `f-${index}` }, pinned);
  }
  assert.equal(allWaiting.size, 501, "every identity belongs to a waiting conversation");
  assert.equal(allWaiting.has(keyOf(0)), true);
});

// ---------------------------------------------------------------------------
// Rule 5: several at once.
// ---------------------------------------------------------------------------

test("rule 5: two waiting conversations become one notification naming the longest wait", async () => {
  const when = clock(START + 20 * MINUTE);
  const older = START + 5 * MINUTE;
  const newer = START + 10 * MINUTE;
  const paseo = fakePaseo(
    [conversation("agent-a", { title: "Nightly build" }), conversation("agent-b", { title: "Release notes" })],
    new Map([
      ["agent-a", tail([assistantRow(TWO, older)])],
      ["agent-b", tail([assistantRow(SINGLE, newer)])],
    ]),
  );
  const { instance, sent } = service(paseo, { now: when.now });
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 1, "one scan sends one notification");
  assert.match(sent[0].title, /^2 conversations are waiting for an answer$/);
  assert.match(sent[0].body, /Nightly build/);
  assert.match(sent[0].body, /2 questions/);
  assert.match(sent[0].body, /Which plan\?/);
  assert.match(sent[0].body, /and 1 more/);
  assert.equal(sent[0].open.params.agentId, "agent-a", "the longest wait is highlighted in the queue");
});

// ---------------------------------------------------------------------------
// Rule 6: title and body.
// ---------------------------------------------------------------------------

const ROW = {
  agentId: "agent-a",
  title: "Nightly build",
  askedAt: START,
  questionCount: 2,
  firstQuestionTitle: "Which plan?",
  replyFingerprint: "f1",
};

test("rule 6: the text follows the stored interface language and falls back to English", () => {
  const en = rules.formatQuestionNotification([ROW], "en");
  assert.equal(en.title, "Questions waiting in “Nightly build”");
  assert.equal(en.body, "2 questions · Which plan?");
  const zh = rules.formatQuestionNotification([ROW], "zh-CN");
  assert.equal(zh.title, "「Nightly build」有题在等你回答");
  assert.equal(zh.body, "2 道题 · Which plan?");
  const ja = rules.formatQuestionNotification([ROW], "ja");
  assert.equal(ja.title, "「Nightly build」に回答待ちの質問があります");
  assert.equal(ja.body, "質問 2 件 · Which plan?");
  assert.equal(rules.formatQuestionNotification([ROW], "fr").title, en.title);
  assert.equal(rules.questionNotificationLanguage("zh-CN"), "zh-CN");
  assert.equal(rules.questionNotificationLanguage("ja"), "ja");
  assert.equal(rules.questionNotificationLanguage(undefined), "en");
  assert.equal(rules.questionNotificationLanguage("de"), "en");
});

test("rule 14: a single conversation's title names its project first", () => {
  const withProject = rules.formatQuestionNotification([{ ...ROW, projectName: "shop" }], "en");
  assert.equal(withProject.title, "shop · Nightly build");
  assert.equal(withProject.body, "2 questions · Which plan?", "the body is unchanged");
  assert.equal(
    rules.formatQuestionNotification([{ ...ROW, projectName: "  shop  " }], "en").title,
    "shop · Nightly build",
    "the project name is flattened",
  );
  assert.equal(
    rules.formatQuestionNotification([{ ...ROW, title: null, projectName: "shop" }], "en").title,
    "shop · a conversation",
  );
});

test("a cross-project first notification names the oldest conversation's project and keeps the batch total", async () => {
  const when = clock(START + 20 * MINUTE);
  const entries = [
    conversation("newer", { workspaceId: "docs", title: "Release notes" }),
    conversation("oldest", { workspaceId: "shop", title: "Nightly build" }),
  ];
  const paseo = fakePaseo(entries, new Map([
    ["newer", tail([assistantRow(SINGLE, START + 10 * MINUTE)])],
    ["oldest", tail([assistantRow(TWO, START + 5 * MINUTE)])],
  ]));
  paseo.workspaces = { list: async () => ({ entries: [
    { id: "docs", projectDisplayName: "Docs" },
    { id: "shop", projectDisplayName: "Shop" },
  ] }) };
  const { instance, sent } = service(paseo, { now: when.now });
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, "Longest-waiting conversation in the “Shop” project · 2 conversations waiting in this batch");
  assert.match(sent[0].body, /^“Nightly build” · 2 questions · Which plan\?/);
  assert.equal(sent[0].open.params.agentId, "oldest");
});

test("batch first notification falls back to the count when the project directory rejects", async () => {
  const when = clock(START + 20 * MINUTE);
  const entries = [
    conversation("oldest", { workspaceId: "shop" }),
    conversation("newer", { workspaceId: "docs" }),
  ];
  const paseo = fakePaseo(entries, new Map([
    ["oldest", tail([assistantRow(TWO, START + 5 * MINUTE)])],
    ["newer", tail([assistantRow(SINGLE, START + 10 * MINUTE)])],
  ]));
  let workspaceReads = 0;
  paseo.workspaces = { list: async () => {
    workspaceReads += 1;
    throw new Error("directory unavailable");
  } };
  const { instance, sent } = service(paseo, { now: when.now });
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(workspaceReads, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, "2 conversations are waiting for an answer");
  assert.equal(sent[0].open.params.agentId, "oldest");
});

test("batch titles localize the project label and fall back to the count when the oldest project is missing", () => {
  const newest = { ...ROW, agentId: "agent-b", projectName: "Docs" };
  const oldest = { ...ROW, projectName: "  Nightly\nJobs  " };
  for (const [language, title, fallback] of [
    ["en", "Longest-waiting conversation in the “Nightly Jobs” project · 2 conversations waiting in this batch", "2 conversations are waiting for an answer"],
    ["zh-CN", "最久的对话在『Nightly Jobs』项目 · 本批共 2 个对话在等", "有 2 个对话在等你回答"],
    ["ja", "最も長く待っている会話は「Nightly Jobs」プロジェクト · 今回は計 2 件が回答待ち", "2 件の会話が回答を待っています"],
  ]) {
    assert.equal(rules.formatQuestionNotification([oldest, newest], language).title, title);
    for (const projectName of [undefined, null, " \n "]) {
      assert.equal(rules.formatQuestionNotification([{ ...oldest, projectName }, newest], language).title, fallback);
    }
  }
});

for (const [label, glyph, remainder] of [
  ["ZWJ emoji", "👩‍🚀", 3],
  ["combining accent", "e\u0301", 1],
  ["flag", "🇯🇵", 2],
]) {
  test(`batch project and conversation names preserve a ${label} at the cutoff`, () => {
    const titlePrefix = "Longest-waiting conversation in the “";
    const titleSuffix = "” project · 2 conversations waiting in this batch";
    const projectBudget = 150 - titlePrefix.length - titleSuffix.length - 1;
    const conversationBudget = 79;
    const newest = { ...ROW, agentId: "agent-b" };
    for (const fits of [false, true]) {
      const reserved = fits ? glyph.length : remainder;
      const project = "p".repeat(projectBudget - reserved);
      const conversation = "c".repeat(conversationBudget - reserved);
      const oldest = { ...ROW, projectName: `${project}${glyph} end`, title: `${conversation}${glyph} end` };
      const kept = fits ? glyph : "";
      const { title } = rules.formatQuestionNotification([oldest, newest], "en");
      const { body } = rules.formatQuestionReminder([oldest, newest], "en", 1, 40 * MINUTE);
      assert.deepEqual({ title, body }, {
        title: `${titlePrefix}${project}${kept}…${titleSuffix}`,
        body: `Still 2 conversations waiting · longest 40 min in “${conversation}${kept}…”`,
      });
    }
  });
}

test("long batch names fit host limits without cutting the batch count or splitting an emoji", () => {
  const oldest = { ...ROW, projectName: "🚀".repeat(200), title: "🗺".repeat(200), firstQuestionTitle: "題".repeat(100) };
  const newest = { ...ROW, agentId: "agent-b" };
  const { title } = rules.formatQuestionNotification([oldest, newest], "en");
  assert.match(title, /^Longest-waiting conversation in the “(?:🚀)+…” project · 2 conversations waiting in this batch$/u);
  assert.ok(title.length <= 150 && Array.from(title).length <= 150);
  oldest.firstQuestionOptionPreviews = [{ letter: "A", text: "Yes" }];
  const { body } = rules.formatQuestionReminder([oldest, newest], "en", 2, 120 * MINUTE);
  assert.match(body, /^Still 2 conversations waiting · longest 2 h in “(?:🗺)+…” · 題{79}… · A Yes$/u);
  assert.ok(body.length <= 480 && Array.from(body).length <= 480);
});

test("rule 6: the first three option previews keep their letters and original text in every language", () => {
  const row = {
    ...ROW,
    firstQuestionOptionPreviews: rules.previewQuestionOptions([
      { letter: "A", text: "全量", recommended: false },
      { letter: "C", text: "10%", recommended: false },
      { letter: "E", text: "段階切替", recommended: false },
      { letter: "H", text: "No rollout", recommended: true },
    ]),
  };
  assert.deepEqual(row.firstQuestionOptionPreviews, [
    { letter: "A", text: "全量" }, { letter: "C", text: "10%" }, { letter: "E", text: "段階切替" },
  ]);
  const preview = "Which plan? · A 全量 · C 10% · E 段階切替";
  for (const [language, questions, reminderBody] of [
    ["en", "2 questions", "“Nightly build” · 2 questions · waiting 30 min"],
    ["zh-CN", "2 道题", "「Nightly build」· 2 道题 · 已等 30 分钟"],
    ["ja", "質問 2 件", "「Nightly build」· 質問 2 件 · 待ち時間 30 分"],
  ]) {
    assert.equal(rules.formatQuestionNotification([row], language).body, `${questions} · ${preview}`);
    assert.equal(rules.formatQuestionReminder([row], language, 1, 30 * MINUTE).body,
      `${reminderBody} · ${preview}`);
  }
});

test("rule 6: previews flatten whitespace, shorten words and cap unspaced text safely", () => {
  const previews = rules.previewQuestionOptions([
    { letter: "A", text: "  Ship\n\tto  one region before the others  " },
    { letter: "B", text: "🚀".repeat(40) },
    { letter: "C", text: "全量切替".repeat(20) },
  ]);
  assert.deepEqual(previews, [
    { letter: "A", text: "Ship to one region…" },
    { letter: "B", text: `${"🚀".repeat(13)}…` },
    { letter: "C", text: `${"全量切替".repeat(7).slice(0, 27)}…` },
  ]);
  const row = { ...ROW, firstQuestionTitle: "", firstQuestionOptionPreviews: previews };
  assert.match(rules.formatQuestionNotification([row], "en").body, /^2 questions · A Ship to one region… · B /);
  assert.equal(rules.formatQuestionReminder([ROW], "en", 2, 120 * MINUTE).body,
    "“Nightly build” · 2 questions · waiting 2 h", "no preview leaves the old reminder body alone");
});

for (const hasSegmenter of [true, false]) {
  test(`rule 6: option previews keep whole graphemes (Intl.Segmenter ${hasSegmenter ? "available" : "unavailable"})`, t => {
    if (!hasSegmenter) {
      const segmenter = Object.getOwnPropertyDescriptor(Intl, "Segmenter");
      Object.defineProperty(Intl, "Segmenter", { ...segmenter, value: undefined });
      t.after(() => Object.defineProperty(Intl, "Segmenter", segmenter));
    }
    const { previewQuestionOptions } = createTsModules().load(join(repositoryRoot, "shared/question-notifications.ts"));
    for (const grapheme of ["👨‍👩‍👧‍👦", "🇯🇵", "👍🏽", "e\u0301"]) {
      const crossing = "x".repeat(27 - grapheme.length + 1);
      const fitting = "x".repeat(27 - grapheme.length);
      assert.deepEqual(previewQuestionOptions([
        { letter: "A", text: `${crossing}${grapheme}xxxx` },
        { letter: "B", text: `${fitting}${grapheme}xxxx` },
      ]), [
        { letter: "A", text: `${crossing}…` },
        { letter: "B", text: `${fitting}${grapheme}…` },
      ], `preview boundary for ${grapheme}`);
    }
  });
}

test("rule 6: the body budget drops whole trailing options before touching the question or batch summary", () => {
  const first = { ...ROW, firstQuestionTitle: "題".repeat(95) };
  const second = { ...ROW, agentId: "agent-b" };
  const base = rules.formatQuestionNotification([first, second], "en").body;
  const limit = rules.QUESTION_NOTIFICATION_BODY_MAX;
  // Synthetic larger excerpts exercise the whole-body guard independently of the per-option cap.
  const text = "x".repeat(limit - base.length - " · A ".length);
  const atLimit = rules.formatQuestionNotification([{
    ...first, firstQuestionOptionPreviews: [{ letter: "A", text }, { letter: "B", text: "Wait" }],
  }, second], "en").body;
  assert.equal(atLimit.length, limit);
  assert.equal(atLimit, base.replace(" · and 1 more", ` · A ${text} · and 1 more`));

  const tooLong = { ...first, firstQuestionOptionPreviews: [{ letter: "A", text: "🚀".repeat(limit) }] };
  assert.equal(rules.formatQuestionNotification([tooLong, second], "en").body, base);
  const reminder = rules.formatQuestionReminder([tooLong, second], "en", 2, 120 * MINUTE).body;
  assert.equal(reminder, `Still 2 conversations waiting · longest 2 h in “Nightly build” · ${"題".repeat(79)}…`);
});

test("rule 6: option previews stay out of the unanswered RPC and persisted notification state", async (t) => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  const reply = "**1）Which rollout?**\nA. Full\nB. 10%\nC. 1%\nD. None\n\nRecommended: C";
  const paseo = fakePaseo([conversation("agent-a")], new Map([
    ["agent-a", tail([assistantRow(reply, START + 5 * MINUTE)])],
  ]));
  let handler;
  unanswered.registerUnansweredQuestions({ handle(_contract, fn) { handler = fn; } }, { now: when.now });
  const waiting = await handler({}, { paseo });
  assert.equal(waiting.rows.length, 1);
  assert.equal(Object.hasOwn(waiting.rows[0], "firstQuestionOptionPreviews"), false);

  const { instance, sent } = service(paseo, { now: when.now, stateFile: file });
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent[0].body, "1 question · Which rollout? · A Full · B 10% · C 1%");
  assert.deepEqual(Object.keys(sent[0]).sort(), ["body", "key", "open", "title"]);
  const state = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(state, /Full|10%|1%|None|firstQuestionOptionPreviews/);
});

test("rule 6: a missing conversation title and a missing question title still read as a sentence", () => {
  const noTitle = rules.formatQuestionNotification([{ ...ROW, title: null }], "en");
  assert.equal(noTitle.title, "Questions waiting in “a conversation”");
  const noQuestion = rules.formatQuestionNotification([{ ...ROW, firstQuestionTitle: "" }], "en");
  assert.equal(noQuestion.body, "2 questions");
  const zh = rules.formatQuestionNotification([{ ...ROW, title: null, firstQuestionTitle: "" }], "zh-CN");
  assert.equal(zh.title, "「一个对话」有题在等你回答");
  assert.equal(zh.body, "2 道题");
});

test("rule 6: title and body stay under the host's 160 and 500 character limits", () => {
  const long = {
    ...ROW,
    title: "会".repeat(200),
    firstQuestionTitle: "题".repeat(200),
  };
  const text = rules.formatQuestionNotification([long], "en");
  assert.ok([...text.title].length <= 150, "title");
  assert.ok([...text.body].length <= 480, "body");
  assert.ok(text.title.includes("…"), "the conversation name is cut, not the sentence");
  assert.ok(text.body.endsWith("…"));
  assert.equal(rules.formatQuestionNotification([], "en"), null);
});

test("rule 6: the title and body cut points stay below the host's limits", () => {
  assert.equal(rules.QUESTION_NOTIFICATION_TITLE_MAX, 150);
  assert.equal(rules.QUESTION_NOTIFICATION_BODY_MAX, 480);
  const title = rules.truncateNotificationText("x".repeat(400), rules.QUESTION_NOTIFICATION_TITLE_MAX);
  assert.equal(title.length, 150);
  assert.ok(title.endsWith("…"));
  const body = rules.truncateNotificationText("y".repeat(900), rules.QUESTION_NOTIFICATION_BODY_MAX);
  assert.equal(body.length, 480);
  assert.ok(body.endsWith("…"));
  // The host counts UTF-16 units. A title of 80 emoji is 160 units before the template,
  // so a code-point cut would let the host split a surrogate pair.
  const emojiRow = { ...ROW, title: "🚀".repeat(80), firstQuestionTitle: "🚀".repeat(80) };
  const emoji = rules.formatQuestionNotification([emojiRow], "en");
  assert.ok(emoji.title.length <= 160, `title is ${emoji.title.length} UTF-16 units`);
  assert.ok(emoji.body.length <= 500, `body is ${emoji.body.length} UTF-16 units`);
  const hasLoneSurrogate = value => [...value].some(character => {
    const codePoint = character.codePointAt(0);
    return codePoint >= 0xd800 && codePoint <= 0xdfff;
  });
  assert.equal(hasLoneSurrogate(emoji.title), false, "the title cut must not split a surrogate pair");
  assert.equal(hasLoneSurrogate(emoji.body), false, "the body cut must not split a surrogate pair");
});

// ---------------------------------------------------------------------------
// Rule 7: the tap opens the Answer queue.
// ---------------------------------------------------------------------------

test("rule 7: the notification opens the Answer queue on the named conversation", async () => {
  const when = clock(START + 10 * MINUTE);
  const agentB = conversation("agent-b");
  const paseo = fakePaseo([agentB], new Map([
    ["agent-b", tail([assistantRow(SINGLE, START + 4 * MINUTE)])],
  ]));
  const { instance, sent } = service(paseo, { now: when.now });
  await instance.runOnce();
  assert.deepEqual(sent[0].open, { type: "screen", screenId: "answer-queue", params: {
    agentId: "agent-b", askedAt: String(START + 4 * MINUTE),
    replyFingerprint: "8089b139", lastUserMessageAt: String(Date.parse(agentB.agent.lastUserMessageAt)),
  } });
});

// ---------------------------------------------------------------------------
// Rule 8: the setting.
// ---------------------------------------------------------------------------

test("rule 8: an explicit off, or settings that cannot be read, send nothing", async () => {
  const when = clock(START + 10 * MINUTE);
  const paseo = fakePaseo([conversation("agent-a")], new Map([
    ["agent-a", tail([assistantRow(TWO, START + 5 * MINUTE)])],
  ]));
  const off = service(paseo, {
    now: when.now,
    readSettings: async () => ({ enabled: false, language: "en", dismissed: [] }),
  });
  assert.equal((await off.instance.runOnce()).status, "disabled");
  assert.equal(off.sent.length, 0);

  const unreadable = service(paseo, { now: when.now, readSettings: async () => null });
  assert.equal((await unreadable.instance.runOnce()).status, "settings");
  assert.equal(unreadable.sent.length, 0);

  const thrown = service(paseo, { now: when.now, readSettings: async () => { throw new Error("no"); } });
  assert.equal((await thrown.instance.runOnce()).status, "settings");
  assert.equal(thrown.sent.length, 0);
  assert.equal(thrown.logs.length, 1);
});

test("rule 8: a missing value is on, only false turns it off", () => {
  assert.equal(rules.questionNotificationsEnabled(undefined), true);
  assert.equal(rules.questionNotificationsEnabled(true), true);
  assert.equal(rules.questionNotificationsEnabled(false), false);
  assert.deepEqual(
    server.questionNotificationSettings({}),
    {
      enabled: true,
      language: "en",
      dismissed: [],
      notifyWithoutUserMessage: true,
      remindAfter30Minutes: true,
      remindAfter2Hours: false,
      quietStart: null,
      quietEnd: null,
      snoozes: [],
      replySnoozes: [],
    },
  );
  assert.equal(
    server.questionNotificationSettings({ questionNotifyWithoutUserMessage: false }).notifyWithoutUserMessage,
    false,
    "only an explicit false turns the watched appearance off",
  );
  assert.equal(
    server.questionNotificationSettings({ questionNotifyWithoutUserMessage: true }).notifyWithoutUserMessage,
    true,
  );
  assert.equal(server.questionNotificationSettings({ showQuestionNotifications: false }).enabled, false);
  assert.equal(server.questionNotificationSettings({ showQuestionNotifications: true }).enabled, true);
  assert.equal(server.questionNotificationSettings({ notificationLanguage: "ja" }).language, "ja");
  assert.equal(server.questionNotificationSettings({ notificationLanguage: "xx" }).language, "en");
  assert.deepEqual(
    server.questionNotificationSettings({ dismissedOptionReplies: [{ agentId: "a", at: 1 }] }).dismissed,
    [{ agentId: "a", at: 1 }],
  );
});

// ---------------------------------------------------------------------------
// Rule 9: host answers and failures.
// ---------------------------------------------------------------------------

test("rule 9: a rate-limited send is logged, retried once by a later scan, then given up", async () => {
  const when = clock(START + 10 * MINUTE);
  const paseo = fakePaseo([conversation("agent-a")], new Map([
    ["agent-a", tail([assistantRow(TWO, START + 5 * MINUTE)])],
  ]));
  let calls = 0;
  const { instance, logs } = service(paseo, {
    now: when.now,
    send: async () => {
      calls += 1;
      return { status: "rate_limited" };
    },
  });
  assert.equal((await instance.runOnce()).status, "error");
  assert.equal(calls, 1);
  assert.match(logs[0][0], /rate_limited/);
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "error");
  assert.equal(calls, 2, "the next scan tries once more");
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(calls, 2, "after two failed attempts the reply is given up");
});

test("rule 9: a thrown send is logged without option text and never retried in the same scan", async () => {
  const when = clock(START + 10 * MINUTE);
  const paseo = fakePaseo([conversation("agent-a")], new Map([
    ["agent-a", tail([assistantRow(TWO, START + 5 * MINUTE)])],
  ]));
  let calls = 0;
  const { instance, logs } = service(paseo, {
    now: when.now,
    send: async ({ body }) => { calls += 1; throw new Error(`host rejected ${body}`); },
  });
  await instance.runOnce();
  assert.equal(calls, 1);
  assert.equal(logs.length, 1);
  assert.deepEqual(logs, [["a question notification could not be sent", undefined]]);
});

test("rule 9: a deduplicated answer counts as delivered and is not retried", async () => {
  const when = clock(START + 10 * MINUTE);
  const paseo = fakePaseo([conversation("agent-a")], new Map([
    ["agent-a", tail([assistantRow(TWO, START + 5 * MINUTE)])],
  ]));
  let calls = 0;
  const { instance } = service(paseo, {
    now: when.now,
    send: async () => { calls += 1; return { status: "deduplicated" }; },
  });
  assert.equal((await instance.runOnce()).status, "sent");
  when.advance(MINUTE);
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(calls, 1);
});

// ---------------------------------------------------------------------------
// Rule 10: frequency and budget.
// ---------------------------------------------------------------------------

test("rule 10: one scan reads only the most recently active conversations", async () => {
  const when = clock(START + 20 * MINUTE);
  const pages = new Map([
    ["agent-a", tail([assistantRow(TWO, START + 5 * MINUTE)])],
    ["agent-b", tail([assistantRow(SINGLE, START + 10 * MINUTE)])],
  ]);
  const paseo = fakePaseo([
    conversation("agent-a", { updatedAt: new Date(START + 4 * MINUTE).toISOString(), lastUserMessageAt: new Date(START + 4 * MINUTE).toISOString() }),
    conversation("agent-b", { updatedAt: new Date(START + 9 * MINUTE).toISOString(), lastUserMessageAt: new Date(START + 9 * MINUTE).toISOString() }),
  ], pages);
  const { instance, sent } = service(paseo, { now: when.now, maxConversations: 1 });
  await instance.runOnce();
  assert.deepEqual(paseo.reads.map(read => read.id), ["agent-b"]);
  assert.equal(sent[0].open.params.agentId, "agent-b");
});

test("rule 10: every scan reads at most the forty most recently active conversations", async () => {
  const when = clock(START + 20 * MINUTE);
  const entries = [];
  const pages = new Map();
  for (let index = 0; index < 41; index += 1) {
    const id = `agent-${String(index).padStart(2, "0")}`;
    const activity = new Date(START + (100 - index) * MINUTE).toISOString();
    entries.push(conversation(id, { updatedAt: activity, lastUserMessageAt: activity }));
    pages.set(id, tail([assistantRow(SINGLE, START + MINUTE)]));
  }
  const paseo = fakePaseo(entries, pages);
  const { instance, sent } = service(paseo, { now: when.now });
  // The first scan applies the same forty-conversation cap as every later scan.
  await instance.runOnce();
  assert.equal(rules.QUESTION_NOTIFICATION_MAX_CONVERSATIONS, 40);
  assert.equal(paseo.reads.length, 40, "the first scan reads forty candidates");
  const before = paseo.reads.length;
  when.advance(MINUTE);
  await instance.runOnce();
  assert.equal(paseo.reads.length - before, 40, "the steady-state scan reads forty");
  const steady = paseo.reads.slice(before).map(read => read.id);
  assert.ok(!steady.includes("agent-40"),
    "the least recently active conversation is the one left out");
  assert.equal(sent.length, 1, "the forty-one rows are merged into one notification");
});

test("rule 10: forty conversations at 120 ms each are all read inside the scan budget", async () => {
  // Origin/main read 32 rows of these 40 in the same 4000 ms budget (review probe); the fix
  // must not read fewer. Four lanes read 40 pages of 120 ms in about 1200 ms.
  const ORIGIN_ROWS = 32;
  const clock = createVirtualClock(START + 20 * MINUTE);
  const entries = [];
  const pages = new Map();
  for (let index = 0; index < 40; index += 1) {
    const id = `agent-${String(index).padStart(2, "0")}`;
    const activity = new Date(START + (100 - index) * MINUTE).toISOString();
    entries.push(conversation(id, { updatedAt: activity, lastUserMessageAt: activity }));
    pages.set(id, () => clock.read(120, tail([assistantRow(TWO, START + MINUTE)])));
  }
  const paseo = fakePaseo(entries, pages);
  const { instance, sent } = service(paseo, { now: clock.now, timers: clock, budgetMs: 4000 });
  const result = await clock.drive(instance.runOnce());
  assert.equal(result.status, "sent");
  assert.equal(result.waiting, 40);
  assert.ok(result.waiting >= ORIGIN_ROWS,
    `${result.waiting} rows is not fewer than origin/main's ${ORIGIN_ROWS}`);
  assert.equal(paseo.reads.length, 40, "every candidate answered inside the budget");
  assert.equal(sent.length, 1, "the forty rows are still merged into one notification");
});

test("rule 10: a read that hangs spends its own slice, so later candidates are still read", async () => {
  const when = clock(START + 20 * MINUTE);
  const timers = {
    pending: [],
    setTimeout(callback, delayMs) {
      const handle = { callback, delayMs, cleared: false };
      this.pending.push(handle);
      return handle;
    },
    clearTimeout(handle) { handle.cleared = true; },
  };
  /** A page that never settles; it fires the read's own deadline when it is asked for. */
  const hang = () => {
    setImmediate(() => {
      const handle = [...timers.pending].reverse().find(entry => !entry.cleared);
      if (!handle) return;
      handle.cleared = true;
      when.advance(handle.delayMs);
      handle.callback();
    });
    return new Promise(() => {});
  };
  const pages = new Map([
    ["agent-a", tail([assistantRow(TWO, START + 5 * MINUTE)])],
    ["agent-b", hang],
    ["agent-c", tail([assistantRow(TWO, START + 6 * MINUTE)])],
  ]);
  const paseo = fakePaseo([
    conversation("agent-a", { updatedAt: new Date(START + 19 * MINUTE).toISOString(), lastUserMessageAt: new Date(START + 19 * MINUTE).toISOString() }),
    conversation("agent-b", { updatedAt: new Date(START + 18 * MINUTE).toISOString(), lastUserMessageAt: new Date(START + 18 * MINUTE).toISOString() }),
    conversation("agent-c", { updatedAt: new Date(START + 17 * MINUTE).toISOString(), lastUserMessageAt: new Date(START + 17 * MINUTE).toISOString() }),
  ], pages);
  const { instance, sent } = service(paseo, { now: when.now, timers, budgetMs: 50 });
  const result = await instance.runOnce();
  assert.equal(result.status, "sent");
  assert.deepEqual(sent.map(item => item.open.params.agentId), ["agent-a"]);
  assert.deepEqual(paseo.reads.map(read => read.id), ["agent-a", "agent-b", "agent-c"],
    "agent-c is read after the hung read spent only its share");
});

test("rule 10: a conversation whose read never settles cannot starve the next one", async () => {
  // The first scan used to read only the hanging conversation and send nothing; the second
  // scan read it again and the waiting conversation behind it was never reached.
  const when = clock(START + 20 * MINUTE);
  const timers = {
    pending: [],
    setTimeout(callback, delayMs) {
      const handle = { callback, delayMs, cleared: false };
      this.pending.push(handle);
      return handle;
    },
    clearTimeout(handle) { handle.cleared = true; },
  };
  let release;
  const gate = new Promise(resolve => { release = value => resolve(value); });
  const hang = () => {
    setImmediate(() => {
      const handle = [...timers.pending].reverse().find(entry => !entry.cleared);
      if (!handle) return;
      handle.cleared = true;
      when.advance(handle.delayMs);
      handle.callback();
    });
    return gate;
  };
  const pages = new Map([
    ["agent-a", hang],
    ["agent-b", tail([assistantRow(SINGLE, START + 5 * MINUTE)])],
  ]);
  const paseo = fakePaseo([
    conversation("agent-a", { updatedAt: new Date(START + 19 * MINUTE).toISOString(), lastUserMessageAt: new Date(START + 19 * MINUTE).toISOString() }),
    conversation("agent-b", { updatedAt: new Date(START + 18 * MINUTE).toISOString(), lastUserMessageAt: new Date(START + 18 * MINUTE).toISOString() }),
  ], pages);
  const { instance, sent } = service(paseo, { now: when.now, timers, budgetMs: 50 });
  const first = await instance.runOnce();
  assert.equal(first.status, "sent", "the waiting conversation behind the hang still notified");
  assert.deepEqual(sent.map(item => item.open.params.agentId), ["agent-b"]);
  assert.deepEqual(paseo.reads.map(read => read.id), ["agent-a", "agent-b"]);
  // The host finally answers the read the first scan gave up on; its page is not a question.
  release(tail([assistantRow("Done. Anything else?", START + 4 * MINUTE)]));
  await new Promise(resolve => setImmediate(resolve));
  const second = await instance.runOnce();
  assert.equal(second.status, "idle");
  assert.equal(sent.length, 1, "the same reply is not sent twice");
});

test("rule 10: a directory that only partly listed is written to the log", async () => {
  const when = clock(START + 10 * MINUTE);
  const paseo = {
    agents: {
      list() { return new Promise(() => {}); },
      ref() { return { timeline: { async refetch() { return tail([]); } } }; },
    },
  };
  const { instance, logs, sent } = service(paseo, { now: when.now, budgetMs: 20 });
  const result = await instance.runOnce();
  assert.equal(result.status, "idle");
  assert.equal(sent.length, 0);
  assert.ok(logs.some(([message]) => /partly listed/.test(message)),
    "a partial directory must not look like a quiet one");
});

test("rule 10: the number of reads that did not finish is written to the log", async () => {
  const clock = createVirtualClock(START + 10 * MINUTE);
  const activity = new Date(START + 2 * MINUTE).toISOString();
  const paseo = fakePaseo([conversation("agent-a", {
    updatedAt: activity,
    lastUserMessageAt: activity,
  })], new Map([["agent-a", () => clock.hang()]]));
  const { instance, logs } = service(paseo, { now: clock.now, timers: clock, budgetMs: 50 });
  const result = await clock.drive(instance.runOnce());
  assert.equal(result.status, "idle");
  assert.ok(logs.some(([message]) => message === "1 conversation(s) could not be read this scan"),
    "a scan that left a conversation unchecked must say so instead of looking quiet");
});

test("rule 10: two calls never run two scans; the second shares the first", async () => {
  const when = clock(START + 10 * MINUTE);
  const paseo = fakePaseo([conversation("agent-a")], new Map([
    ["agent-a", tail([assistantRow(TWO, START + 5 * MINUTE)])],
  ]));
  const { instance, sent } = service(paseo, { now: when.now });
  const [first, second] = await Promise.all([instance.runOnce(), instance.runOnce()]);
  assert.equal(sent.length, 1);
  assert.deepEqual(first, second);
  assert.equal(paseo.reads.length, 1);
});

test("rule 10: turn-end triggers coalesce into one extra scan", async () => {
  const scheduled = [];
  const timers = {
    setTimeout(callback, delayMs) {
      const handle = { callback, delayMs, cleared: false };
      scheduled.push(handle);
      return handle;
    },
    clearTimeout(handle) { handle.cleared = true; },
  };
  const { instance } = service(null, { timers, now: () => START });
  instance.start();
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].delayMs, rules.QUESTION_NOTIFICATION_FIRST_DELAY_MS);
  instance.scheduleSoon();
  instance.scheduleSoon();
  instance.scheduleSoon();
  assert.equal(scheduled.length, 2, "a burst of turns adds one scan");
  assert.equal(scheduled[1].delayMs, rules.QUESTION_NOTIFICATION_TRIGGER_DELAY_MS);
  instance.stop();
  assert.equal(scheduled[1].cleared, true);
  assert.equal(instance.started, false);
});

test("rule 10: a turn that ends inside the directory reuse window is announced once", async (t) => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  const listedAt = when.value;
  const messageAt = listedAt + 500;
  const askedAt = listedAt + 3_000;
  const entries = [conversation("agent-a", {
    updatedAt: new Date(START + 9 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 5 * MINUTE).toISOString(),
  })];
  let page = tail([assistantRow("Working on it.", START + 9 * MINUTE)]);
  const paseo = fakePaseo(entries, new Map([["agent-a", () => page]]));
  const { instance, sent } = service(paseo, { now: when.now, startedAt: START, stateFile: file });
  // The minute scan lists the directory while the turn is still writing.
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 0);
  // The person's message and the answer that asks both land inside the five-second window.
  when.advance(messageAt - when.value);
  page = tail([userRow("q1", messageAt), assistantRow(SINGLE, askedAt)]);
  entries[0].agent.lastUserMessageAt = new Date(messageAt).toISOString();
  entries[0].agent.updatedAt = new Date(askedAt).toISOString();
  // The turn ends at askedAt; the trigger scan runs two seconds later.
  when.advance(askedAt + 2_000 - when.value);
  assert.equal((await instance.runOnce({ requireAgentId: "agent-a" })).status, "sent");
  assert.equal(sent.length, 1);
  // The next minute scan lists the directory again and reads the same user-message stamp.
  when.advance(MINUTE + 2_000);
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 1,
    "a trigger scan must not stamp the reply with a user message from before the turn");
});

test("rule 10: a trigger that shares a running scan still stamps the reply after the turn", async (t) => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  const listedAt = when.value;
  const messageAt = listedAt + 200;
  const askedAt = listedAt + 1_500;
  const entries = [];
  const pages = new Map();
  // Nineteen conversations with newer activity are read before the target, so the scan
  // reaches it late and is still running when the turn ends.
  for (let index = 0; index < 19; index += 1) {
    const at = START + 9 * MINUTE - index * 1_000;
    const id = `filler-${String(index).padStart(2, "0")}`;
    entries.push(conversation(id, {
      updatedAt: new Date(at).toISOString(),
      lastUserMessageAt: new Date(at).toISOString(),
    }));
    pages.set(id, tail([assistantRow("Plain text.", at)]));
  }
  const target = conversation("agent-a", {
    updatedAt: new Date(START + 5 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 4 * MINUTE).toISOString(),
  });
  entries.push(target);
  let targetPage = tail([assistantRow("Plain text.", START + 6 * MINUTE)]);
  let listCalls = 0;
  let readEntered = false;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const paseo = {
    agents: {
      async list() {
        listCalls += 1;
        // The snapshot the scan started with; the person's message lands after it.
        return {
          entries: structuredClone(entries),
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref(id) {
        return {
          timeline: {
            async refetch() {
              if (id === "agent-a") {
                readEntered = true;
                await gate;
                return targetPage;
              }
              when.advance(100);
              return pages.get(id);
            },
          },
        };
      },
    },
  };
  const { instance, sent } = service(paseo, { now: when.now, startedAt: START, stateFile: file });
  const periodic = instance.runOnce();
  await until(() => readEntered);
  // The person's message and the whole turn land after the listing while the target read is
  // still in flight; the turn-end trigger arrives two seconds after the reply.
  when.set(askedAt + 2_000);
  targetPage = tail([userRow("q1", messageAt), assistantRow(SINGLE, askedAt)]);
  target.agent.lastUserMessageAt = new Date(messageAt).toISOString();
  target.agent.updatedAt = new Date(askedAt).toISOString();
  const trigger = instance.runOnce({ requireAgentId: "agent-a", freshDirectory: true });
  assert.equal(trigger, periodic, "the trigger arrives while the scan is running and shares it");
  assert.equal(listCalls, 1, "the shared scan does not list the directory for the trigger");
  release();
  const first = await periodic;
  assert.equal(first.status, "sent");
  assert.equal(sent.length, 1);
  const listsAfterFirstScan = listCalls;
  // The next minute scan lists again and reads the same user-message stamp.
  when.set(listedAt + 65_000);
  const second = await instance.runOnce();
  assert.equal(second.status, "idle");
  assert.equal(sent.length, 1, "the same reply is announced once, whichever scan read it");
  assert.equal(listsAfterFirstScan, 2,
    "the reply that ended after the listing was stamped from one more listing");
});

test("rule 4: a reply that ends after the listing waits for the next scan when the relist fails", async (t) => {
  const file = temporaryStateFile(t);
  const listedAt = START + 10 * MINUTE;
  const messageAt = listedAt + 200;
  const askedAt = listedAt + 1_500;
  const when = clock(listedAt);
  const target = conversation("agent-a", {
    updatedAt: new Date(START + 9 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 4 * MINUTE).toISOString(),
  });
  const entries = [target];
  let listCalls = 0;
  const paseo = {
    agents: {
      async list() {
        listCalls += 1;
        if (listCalls === 2) throw new Error("directory unavailable");
        return {
          entries: structuredClone(entries),
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return {
          timeline: {
            async refetch() {
              // The reply lands after the listing and the host records the person's message.
              when.set(askedAt);
              target.agent.lastUserMessageAt = new Date(messageAt).toISOString();
              target.agent.updatedAt = new Date(askedAt).toISOString();
              return tail([userRow("q1", messageAt), assistantRow(SINGLE, askedAt)]);
            },
          },
        };
      },
    },
  };
  const { instance, sent } = service(paseo, { now: when.now, startedAt: START, stateFile: file });
  const result = await instance.runOnce();
  assert.equal(result.status, "idle", "an unrefreshed reply is not stamped with the old instant");
  assert.equal(result.waiting, 1);
  assert.equal(sent.length, 0);
  assert.equal(listCalls, 2, "the scan tried to list the directory again");
  await instance.flushState();
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).replies.length, 0,
    "no identity was recorded from the listing that predates the reply");
  // The next scan reads the same reply with the host's current stamp and announces it once.
  when.set(listedAt + 65_000);
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 1);
  when.set(listedAt + 125_000);
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 1, "the reply is announced once after the deferral");
});

test("rule 4: a replay that restamps the page after the listing keeps the identity", async (t) => {
  const file = temporaryStateFile(t);
  const messageAt = START + 4 * MINUTE;
  const liveAt = START + 5 * MINUTE;
  const entries = [conversation("agent-a", {
    updatedAt: new Date(liveAt).toISOString(),
    lastUserMessageAt: new Date(messageAt).toISOString(),
  })];
  const live = service(fakePaseo(entries, new Map([
    ["agent-a", tail([userRow("q1", messageAt), assistantRow(SINGLE, liveAt)])],
  ])), { now: () => START + 10 * MINUTE, startedAt: START, stateFile: file });
  assert.equal((await live.instance.runOnce()).status, "sent");
  await live.instance.flushState();

  // The daemon restarts: the host replays the conversation and stamps every page row with the
  // load instant, which is after this scan's listing. The directory stamp is untouched. The
  // restart is twenty minutes after the first notification, before the reminder level exists,
  // so this test still measures the identity alone.
  const listedAt = START + 30 * MINUTE;
  const loadAt = listedAt + 1_500;
  const when = clock(listedAt);
  let listCalls = 0;
  const paseo = {
    agents: {
      async list() {
        listCalls += 1;
        return {
          entries: structuredClone(entries),
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return {
          timeline: {
            async refetch() {
              when.set(loadAt);
              return tail([userRow("q1", loadAt), assistantRow(SINGLE, loadAt)]);
            },
          },
        };
      },
    },
  };
  const replay = service(paseo, { now: when.now, startedAt: listedAt, stateFile: file });
  const result = await replay.instance.runOnce();
  assert.equal(result.status, "idle");
  assert.equal(result.waiting, 1);
  assert.equal(replay.sent.length, 0,
    "the directory stamp did not move, so the reply stays seen");
  assert.equal(listCalls, 2,
    "the restamped page instant made the scan list the directory once more");
  await replay.instance.flushState();
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).replies.length, 1,
    "the second listing neither added nor dropped the reply's identity");
});

test("rule 10: the loop runs again a minute after the previous scan settles", async () => {
  const scheduled = [];
  const timers = {
    setTimeout(callback, delayMs) {
      const handle = { callback, delayMs };
      scheduled.push(handle);
      return handle;
    },
    clearTimeout() {},
  };
  const { instance } = service(null, { timers, now: () => START });
  instance.start();
  scheduled[0].callback();
  await new Promise(setImmediate);
  assert.equal(scheduled.length, 2);
  assert.equal(scheduled[1].delayMs, rules.QUESTION_NOTIFICATION_INTERVAL_MS);
  instance.stop();
});

test("rule 10: a scan that stop() interrupted sends nothing", async () => {
  const when = clock(START + 10 * MINUTE);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const paseo = {
    agents: {
      async list() {
        return { entries: [conversation("agent-a")], pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref() {
        return {
          timeline: {
            async refetch() {
              await gate;
              return tail([assistantRow(TWO, START + 5 * MINUTE)]);
            },
          },
        };
      },
    },
  };
  const { instance, sent } = service(paseo, { now: when.now, budgetMs: 5000 });
  const running = instance.runOnce();
  await new Promise(setImmediate);
  instance.stop();
  release();
  const result = await running;
  assert.equal(sent.length, 0, "a stopped plugin must not send an in-flight reply");
  assert.equal(result.status, "idle");
});

test("rule 10: a stop during the identity flush sends nothing and the reply survives a restart", async (t) => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  const replayAt = START + 9 * MINUTE;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let writerEntered = false;
  const replayPage = () => tail([
    userRow("q1", replayAt),
    assistantRow(SINGLE, replayAt),
  ]);
  const paseo = fakePaseo([conversation("agent-a", {
    updatedAt: new Date(replayAt).toISOString(),
    lastUserMessageAt: new Date(START + 4 * MINUTE).toISOString(),
  })], new Map([["agent-a", replayPage]]));
  const { instance, sent } = service(paseo, {
    now: when.now,
    stateFile: file,
    stateWriteFile: async (path, contents) => {
      writerEntered = true;
      await gate;
      fs.writeFileSync(path, contents);
    },
  });
  const running = instance.runOnce();
  await until(() => writerEntered);
  assert.equal(writerEntered, true, "the identity write started");
  instance.stop();
  release();
  const result = await running;
  assert.equal(result.status, "idle");
  assert.equal(sent.length, 0, "a plugin stopped while writing its identities asks the host for nothing");
  // The identity recorded for the cancelled send was withdrawn again: a restart must not
  // treat the reply as seen, or the stopped plugin would lose it forever.
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(stored.replies.length, 0, "the cancelled identity was forgotten");
  assert.equal(stored.version, 2);
  const restart = service(fakePaseo([conversation("agent-a", {
    updatedAt: new Date(replayAt).toISOString(),
    lastUserMessageAt: new Date(START + 4 * MINUTE).toISOString(),
  })], new Map([["agent-a", replayPage]])), {
    now: () => START + 30 * MINUTE,
    startedAt: START + 30 * MINUTE,
    stateFile: file,
  });
  const after = await restart.instance.runOnce();
  assert.equal(after.status, "sent");
  assert.equal(restart.sent.length, 1, "the reply stopped mid-send is announced after the restart");
});

test("rule 10: a send that never answers is timed out and the loop keeps its minute", async () => {
  const when = clock(START + 10 * MINUTE);
  const scheduled = [];
  const timers = {
    setTimeout(callback, delayMs) {
      const handle = { callback, delayMs, cleared: false };
      scheduled.push(handle);
      return handle;
    },
    clearTimeout(handle) { handle.cleared = true; },
  };
  const paseo = fakePaseo([conversation("agent-a")], new Map([
    ["agent-a", tail([assistantRow(TWO, START + 5 * MINUTE)])],
  ]));
  const { instance, logs } = service(paseo, {
    now: when.now,
    timers,
    sendTimeoutMs: 50,
    send: () => new Promise(() => {}),
  });
  instance.start();
  scheduled[0].callback();
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  const deadline = scheduled.find(entry => entry.delayMs === 50 && !entry.cleared);
  assert.ok(deadline, "the send was given its own deadline");
  deadline.callback();
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.ok(logs.some(([message]) => /did not answer in time/.test(message)),
    "the timeout is written as one failure line");
  const next = scheduled.find(entry => entry.delayMs === rules.QUESTION_NOTIFICATION_INTERVAL_MS && !entry.cleared);
  assert.ok(next, "the hung send did not stop the next minute's scan");
  instance.stop();
});

// ---------------------------------------------------------------------------
// Process-wide read lanes and the cooldown window.
// ---------------------------------------------------------------------------

test("rule 10: the screen scan and the notification scan share four read lanes", async () => {
  const entries = [];
  const pages = new Map();
  for (let index = 0; index < 40; index += 1) {
    const id = `agent-${String(index).padStart(2, "0")}`;
    const activity = new Date(Date.now() - (index + 1) * MINUTE).toISOString();
    entries.push(conversation(id, { updatedAt: activity, lastUserMessageAt: activity }));
    pages.set(id, tail([assistantRow(TWO, START + MINUTE)]));
  }
  const paseo = fakePaseo(entries, pages);
  let active = 0;
  let maxActive = 0;
  const ref = paseo.agents.ref;
  paseo.agents.ref = id => {
    const timeline = ref(id).timeline;
    return {
      timeline: {
        async refetch(options) {
          active += 1;
          maxActive = Math.max(maxActive, active);
          try {
            await new Promise(resolve => setTimeout(resolve, 150));
            return await timeline.refetch(options);
          } finally {
            active -= 1;
          }
        },
      },
    };
  };
  let handler = null;
  unanswered.registerUnansweredQuestions({ handle(_contract, fn) { handler = fn; } }, {
    now: Date.now,
    budgetMs: 1500,
    cache: false,
  });
  const { instance, sent } = service(paseo, { now: Date.now, startedAt: START, budgetMs: 4000 });
  // The screen starts first; the notification scan starts 200 ms later, when the screen is
  // already reading its second batch. Without a shared lane pool the daemon sees eight reads
  // at once, exactly the review probe's offset case.
  const screenRun = handler({}, { paseo });
  await new Promise(resolve => setTimeout(resolve, 200));
  const [screen, notification] = await Promise.all([screenRun, instance.runOnce()]);
  assert.ok(screen.rows.length > 0);
  assert.ok(notification.waiting > 0);
  assert.equal(sent.length, 1);
  assert.ok(maxActive <= 4, `the daemon saw ${maxActive} timeline reads at once`);
});

test("rule 10: a cooled conversation stays in the forty-conversation window and is named unchecked", async () => {
  const clock = createVirtualClock(START + 20 * MINUTE);
  const entries = [];
  const pages = new Map();
  for (let index = 0; index < 41; index += 1) {
    const id = `agent-${String(index).padStart(2, "0")}`;
    const activity = index < 40
      ? new Date(START + (40 - index) * MINUTE).toISOString()
      : new Date(START - 41 * MINUTE).toISOString();
    entries.push(conversation(id, { updatedAt: activity, lastUserMessageAt: activity }));
    pages.set(id, index === 39
      ? () => clock.hang()
      : () => clock.read(10, tail([assistantRow(SINGLE, START - 5 * MINUTE)])));
  }
  const paseo = fakePaseo(entries, pages);
  const scan = () => unanswered.scanUnansweredQuestions({
    paseo,
    now: clock.now,
    budgetMs: 4000,
    cache: false,
    limit: 40,
    timers: clock,
  });
  const first = await clock.drive(scan());
  assert.ok(first.unchecked.some(row => row.agentId === "agent-39"));
  // Inside the cooldown minute the conversation must stay in the window and be named
  // unchecked; sorting it out of the window would make it vanish without a trace.
  clock.advance(1_000);
  const second = await clock.drive(scan());
  assert.ok(second.unchecked.some(row => row.agentId === "agent-39"),
    "the cooled conversation stayed in the read window and is named unchecked");
});

// ---------------------------------------------------------------------------
// Shared rules: baseline, selector, key bounds.
// ---------------------------------------------------------------------------

test("rules: the selector drops seen identities, not a time cut", () => {
  assert.equal(rules.questionWasWaitingBefore(null, START), true);
  assert.equal(rules.questionWasWaitingBefore(undefined, START), true);
  assert.equal(rules.questionWasWaitingBefore(START, START), true);
  assert.equal(rules.questionWasWaitingBefore(START - 1, START), true);
  assert.equal(rules.questionWasWaitingBefore(START + 1, START), false);
  const rows = [
    { ...ROW, agentId: "old", askedAt: START - 1 },
    { ...ROW, agentId: "new", askedAt: START + 1 },
    { ...ROW, agentId: "seen", askedAt: START + 2 },
  ];
  const seen = new Set([rules.questionNotificationKey(rows[2])]);
  assert.deepEqual(
    rules.selectNewQuestionRows(rows, { seen }).map(row => row.agentId),
    ["old", "new"],
  );
  assert.deepEqual(
    rules.selectNewQuestionRows(rows, {
      seen: new Set(), dismissed: [{ agentId: "new", at: START + 1 }],
    }).map(row => row.agentId),
    ["old", "seen"],
  );
});

test("rules: the host dedup key stays inside the 128 character limit", async () => {
  const when = clock(START + 10 * MINUTE);
  const longId = "agent-" + "x".repeat(200);
  const paseo = fakePaseo([conversation(longId)], new Map([
    [longId, tail([assistantRow(TWO, START + 5 * MINUTE)])],
  ]));
  const { instance, sent } = service(paseo, { now: when.now });
  await instance.runOnce();
  assert.equal(sent.length, 1);
  assert.ok(sent[0].key.length >= 1 && sent[0].key.length <= 128, sent[0].key);
  assert.ok(sent[0].title.length <= 160);
  assert.ok(sent[0].body.length <= 500);
});
