const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { dirname, join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

// Paseo 0.23.0 hands a plugin two kinds of handle. `server.paseo` is the plugin's own
// connection and lives as long as the plugin; lifecycle hooks receive that same object. An
// RPC call's `context.paseo` is scoped to the call: the host opens a client for it and
// disposes the client in the same step that returns the handler's answer, and using it
// afterwards throws.
//
// These cases run the plugin against a host of that shape, and against an older host whose
// calls all share one handle, so a cache or a background pass is never written against a
// handle that died with the call that handed it over.
const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const serverModule = tsModules.load(join(repositoryRoot, "index.server.ts"));
const paseoHandle = tsModules.load(join(repositoryRoot, "server/paseo-handle.ts"));
const unanswered = tsModules.load(join(repositoryRoot, "server/unanswered-questions.ts"));
const notificationsModule = tsModules.load(join(repositoryRoot, "server/question-notifications.ts"));
const background = tsModules.load(join(repositoryRoot, "server/background-archive.ts"));
const archiveModule = tsModules.load(join(repositoryRoot, "server/history-archive.ts"));
const cacheKeys = tsModules.load(join(repositoryRoot, "server/cache-keys.ts"));

const SCOPED_CLOSED = "Caller-scoped context.paseo cannot be used after its handler returned; use the current handler's context.paseo or server.paseo.";
const MINUTE = 60_000;
const SINGLE = ["**1）Deploy now?**", "A. Yes", "B. No", "", "Recommended: B"].join("\n");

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
      updatedAt: iso(Date.now() - MINUTE),
      lastUserMessageAt: iso(Date.now() - MINUTE),
      labels: {},
      runtimeInfo: { sessionId: null },
      status: "idle",
      ...overrides,
    },
    project: {},
  };
}

/**
 * A host shaped like Paseo 0.23.0: one long-lived handle (the plugin's `server.paseo`) and a
 * fresh handle per call that is disposed the moment the handler returns. A disposed handle
 * throws on any use, and a read still in flight when the call ends rejects, as the host's
 * scoped client does when it is closed.
 *
 * `entries` and `pages` may be functions of the caller, so one session can be shown a
 * different directory from another.
 */
function scopedHost({ entries = [], pages = new Map(), gate = null } = {}) {
  const info = { lists: [], reads: [], gated: 0 };

  function create(caller) {
    let disposed = false;
    const pending = new Set();
    const guard = () => {
      if (disposed) throw new Error(SCOPED_CLOSED);
    };
    const listOf = () => (typeof entries === "function" ? entries(caller) : entries);
    const api = {
      agents: {
        async list(request) {
          guard();
          info.lists.push({ caller, request });
          // One held listing, so a test can fire a hook while this call's scan is in flight.
          if (gate && info.gated === 0) {
            info.gated += 1;
            await gate;
            guard();
          }
          return { entries: listOf(), pageInfo: { hasMore: false, nextCursor: null } };
        },
        ref(id) {
          guard();
          const agent = (listOf() ?? []).find(row => row?.agent?.id === id)?.agent ?? null;
          return {
            refresh: async () => {
              guard();
              return { agent };
            },
            timeline: {
              refetch(request) {
                guard();
                info.reads.push({ caller, id, request });
                const value = typeof pages === "function" ? pages(id, caller) : pages.get(id);
                const answer = (typeof value === "function" ? value(caller, request) : value) ?? tail([]);
                if (!answer || typeof answer.then !== "function") return answer;
                // A read that has not settled when this call's handle is disposed rejects.
                return new Promise((resolvePage, rejectPage) => {
                  const reject = error => rejectPage(error);
                  pending.add(reject);
                  answer.then(
                    page => { pending.delete(reject); resolvePage(page); },
                    error => { pending.delete(reject); rejectPage(error); },
                  );
                });
              },
            },
          };
        },
      },
    };
    return {
      api,
      close() {
        if (disposed) return;
        disposed = true;
        for (const reject of pending) reject(new Error(SCOPED_CLOSED));
        pending.clear();
      },
    };
  }

  const background = create({ background: true });
  return {
    info,
    /** The plugin's own connection: `server.paseo`, and the handle hooks receive. */
    background: background.api,
    /** One RPC call: a new handle, disposed as soon as the handler answers. */
    async call(handler, input, caller = {}) {
      const scoped = create(caller);
      try {
        return await handler(input, {
          paseo: scoped.api,
          account: { id: caller.account ?? "acct-1" },
          origin: { sessionId: caller.session ?? "session-1" },
        });
      } finally {
        scoped.close();
      }
    },
  };
}

/** The plugin server with the minimum a host offers, plus its own handle when `paseo` is set. */
function loadPlugin(options = {}) {
  const handlers = new Map();
  const hooks = new Map();
  const sent = [];
  const server = {
    registerSettings: () => ({
      read: async () => (options.preferences === undefined
        ? { status: "invalid" }
        : { status: "ready", revision: "r1", values: { preferences: options.preferences } }),
    }),
    handle(contract, handler) { handlers.set(contract.name, handler); },
    addHook(name, handler) { hooks.set(name, handler); return () => {}; },
    notifications: {
      send: async input => {
        sent.push(input);
        return { status: "sent", notificationId: `n${sent.length}` };
      },
    },
  };
  if (options.paseo !== undefined) server.paseo = options.paseo;
  const cleanup = serverModule.default(server);
  return { handlers, hooks, sent, cleanup };
}

function temporaryHome(t, remove = true) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-scoped-paseo-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Paseo home must live outside the repository");
  if (remove) {
    // A stopped plugin may still finish one write; retry briefly on ENOTEMPTY.
    t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
  }
  return home;
}

function withPaseoHome(t) {
  const previous = process.env.PASEO_HOME;
  const home = temporaryHome(t, false);
  process.env.PASEO_HOME = home;
  let stopPlugin = () => {};
  // Stop the plugin first (its timers write into the home), then restore the environment,
  // then remove the directory; a failing step does not skip the steps after it.
  t.after(async () => {
    const errors = [];
    for (const step of [
      () => stopPlugin(),
      () => {
        if (previous === undefined) delete process.env.PASEO_HOME;
        else process.env.PASEO_HOME = previous;
      },
      // A stopped plugin may still finish one write; retry briefly on ENOTEMPTY.
      () => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }),
    ]) {
      try {
        await step();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "plugin teardown failed");
  });
  return stop => { stopPlugin = stop; };
}

/** A Hermes database holding one user message per instant, under session `s1`. */
function createHermesRoot(t, instants) {
  const root = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-scoped-paseo-hermes-"));
  assert.equal(resolve(root).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Hermes root must live outside the repository");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const hermes = join(root, "hermes");
  const path = join(hermes, "state.db");
  fs.mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY);
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT,
      timestamp REAL NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      compacted INTEGER NOT NULL DEFAULT 0,
      display_metadata TEXT
    );
  `);
  db.prepare("INSERT INTO sessions (id) VALUES (?)").run("s1");
  for (const at of instants) {
    db.prepare(`
      INSERT INTO messages (session_id, role, content, timestamp, active, compacted, display_metadata)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("s1", "user", "question", at / 1000, 1, 0, null);
  }
  db.close();
  return hermes;
}

/**
 * Let the pending work run until `ready()` holds; fail the test if it never does. Bounded by
 * time, not by a tick count, so a slow machine does not turn a wait into a flake.
 */
async function until(ready, limitMs = 5000) {
  const stopAt = Date.now() + limitMs;
  for (let tick = 0; !ready() && Date.now() < stopAt; tick += 1) {
    await new Promise(resolveTick => (tick < 500 ? setImmediate(resolveTick) : setTimeout(resolveTick, 1)));
  }
  assert.equal(ready(), true, "the fixture reached the expected point");
}

test.beforeEach(() => unanswered.clearUnansweredCache());

test("a web read through a scoped handle leaves the background reminder and archive working", async t => {
  const stopPlugin = withPaseoHome(t);
  const askedAt = Date.now() - MINUTE;
  const host = scopedHost({
    entries: [conversation("agent-a", {
      updatedAt: iso(askedAt), lastUserMessageAt: iso(askedAt - 2 * MINUTE),
      runtimeInfo: { sessionId: "s1" },
    })],
    pages: new Map([["agent-a", tail([assistantRow(SINGLE, askedAt)])]]),
  });
  const plugin = loadPlugin({ paseo: host.background });
  stopPlugin(plugin.cleanup);
  const read = plugin.handlers.get("history.unanswered");

  // The screen reads once, through the call-scoped handle the host just opened.
  const answer = await host.call(read, {}, { account: "acct-1", session: "session-1" });
  assert.deepEqual(answer.rows.map(row => row.agentId), ["agent-a"]);
  assert.equal(paseoHandle.currentPaseo(), host.background,
    "a call-scoped handle must not replace the plugin's own handle");

  // The background reminder still reaches the person: it reads through `currentPaseo`.
  const sent = [];
  const notifications = notificationsModule.createQuestionNotifications({
    paseo: () => paseoHandle.currentPaseo(),
    readSettings: async () => ({
      enabled: true, language: "en", dismissed: [], notifyWithoutUserMessage: false,
      remindAfter30Minutes: false, remindAfter2Hours: false, quietStart: null, quietEnd: null,
      snoozes: [], replySnoozes: [],
    }),
    send: async input => {
      sent.push(input);
      return { status: "sent", notificationId: "n1" };
    },
    now: () => Date.now(),
    startedAt: askedAt - 10 * MINUTE,
  });
  const run = await notifications.runOnce();
  assert.equal(run.status, "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].open.params.agentId, "agent-a");

  // The background archive still runs: it lists the directory and stores the day's message.
  const home = temporaryHome(t);
  const root = createHermesRoot(t, [askedAt]);
  const archive = new archiveModule.HistoryArchive({ home });
  const pass = await background.archiveRecent({
    archive, paseo: paseoHandle.currentPaseo(), root, now: () => Date.now(), log: () => {},
  });
  assert.notEqual(pass.skipped, "no-handle", "the archive pass had a handle");
  assert.equal(pass.messages, 1);
  assert.ok(pass.backfill, "the background pass ran to its sweep");
});

test("the plugin's own reminder scan reads through the background handle", async t => {
  const stopPlugin = withPaseoHome(t);
  let entries = [];
  let page = tail([]);
  const host = scopedHost({ entries: () => entries, pages: () => page });
  const plugin = loadPlugin({ paseo: host.background, preferences: {} });
  stopPlugin(plugin.cleanup);
  // The question arrives after the plugin started, so it is not an install baseline.
  await new Promise(resolveTick => setTimeout(resolveTick, 20));
  const askedAt = Date.now();
  entries = [conversation("agent-a", {
    updatedAt: iso(askedAt), lastUserMessageAt: iso(askedAt), runtimeInfo: { sessionId: "s1" },
  })];
  page = tail([assistantRow(SINGLE, askedAt)]);

  // A turn ends: the plugin's own notifier scans two seconds later, through currentPaseo.
  await plugin.hooks.get("agent.turn.after")({
    agent: { id: "agent-a", provider: "claude-code", background: false, labels: {} },
    turnId: "turn-1",
    outcome: { kind: "completed" },
  }, { paseo: host.background });
  await until(() => plugin.sent.length === 1, 8000);
  assert.equal(plugin.sent[0].open.params.agentId, "agent-a");
  assert.equal(host.info.lists.some(item => item.caller?.background === true), true,
    "the reminder scan read through the plugin's own handle");
});

test("a second read from the same account and session reuses the cached answer", async () => {
  const askedAt = Date.now() - MINUTE;
  const host = scopedHost({
    entries: [conversation("agent-a", { updatedAt: iso(askedAt), lastUserMessageAt: iso(askedAt - 2 * MINUTE) })],
    pages: new Map([["agent-a", tail([assistantRow(SINGLE, askedAt)])]]),
  });
  const handlers = new Map();
  const server = { handle(contract, handler) { handlers.set(contract.name, handler); } };
  assert.equal(unanswered.registerUnansweredQuestions(server, {}), true);
  const read = handlers.get("history.unanswered");

  const first = await host.call(read, {}, { account: "acct-1", session: "session-1" });
  assert.deepEqual(first.rows.map(row => row.agentId), ["agent-a"]);
  const lists = host.info.lists.length;
  const reads = host.info.reads.length;

  const second = await host.call(read, {}, { account: "acct-1", session: "session-1" });
  assert.deepEqual(second.rows.map(row => row.agentId), ["agent-a"]);
  assert.equal(host.info.lists.length, lists, "the second call lists no directory");
  assert.equal(host.info.reads.length, reads, "the second call reads no timeline");
  assert.equal(second.generatedAt, first.generatedAt, "the same scan answers both calls");
});

test("an ended turn or an approval makes the next read of the same caller fresh", async t => {
  const stopPlugin = withPaseoHome(t);
  const askedAt = Date.now() - MINUTE;
  let page = tail([assistantRow(SINGLE, askedAt)]);
  const host = scopedHost({
    entries: [conversation("agent-a", { updatedAt: iso(askedAt), lastUserMessageAt: iso(askedAt - 2 * MINUTE) })],
    pages: () => page,
  });
  const plugin = loadPlugin({ paseo: host.background });
  stopPlugin(plugin.cleanup);
  const read = plugin.handlers.get("history.unanswered");
  const caller = { account: "acct-1", session: "session-1" };

  // A first read fills the caller's answer.
  assert.deepEqual((await host.call(read, {}, caller)).rows.map(row => row.agentId), ["agent-a"]);

  // The person has answered; the page the host now serves holds no waiting question.
  page = tail([assistantRow(SINGLE, askedAt), userRow("1A", askedAt + 30_000)]);

  // A turn ends. The hook holds the plugin's own handle, not the caller's key.
  await plugin.hooks.get("agent.turn.after")({
    agent: { id: "agent-a", provider: "claude-code", background: false, labels: {} },
    turnId: "turn-1",
    outcome: { kind: "completed" },
  }, { paseo: host.background });
  assert.deepEqual((await host.call(read, {}, caller)).rows, [],
    "the answer cached before the turn ended is no longer served");

  // Fill it again with the current (answered) page's answer.
  assert.deepEqual((await host.call(read, {}, caller)).rows, []);
  page = tail([assistantRow(SINGLE, askedAt + 60_000)]);

  // A permission request arrives and is resolved: the approval hooks invalidate too.
  await plugin.hooks.get("agent.permission.before")({
    agent: { id: "agent-a", status: "idle", labels: {} },
    request: { kind: "question" },
  }, { paseo: host.background });
  assert.deepEqual((await host.call(read, {}, caller)).rows.map(row => row.agentId), ["agent-a"],
    "the answer cached before the approval is no longer served");
});

test("an old host keeps the answer a scan finished after a turn ended", async t => {
  const stopPlugin = withPaseoHome(t);
  const askedAt = Date.now() - MINUTE;
  let releaseGate;
  const gate = new Promise(resolve => { releaseGate = resolve; });
  let lists = 0;
  const paseo = {
    agents: {
      async list() {
        lists += 1;
        if (lists === 1) await gate;
        return {
          entries: [conversation("agent-a", { updatedAt: iso(askedAt), lastUserMessageAt: iso(askedAt - 2 * MINUTE) })],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return {
          refresh: async () => ({ agent: null }),
          timeline: { async refetch() { return tail([assistantRow(SINGLE, askedAt)]); } },
        };
      },
    },
  };
  const plugin = loadPlugin();
  stopPlugin(plugin.cleanup);
  const read = plugin.handlers.get("history.unanswered");

  const pending = read({}, { paseo });
  await until(() => lists >= 1);
  // A turn ends while the scan is listing the directory.
  await plugin.hooks.get("agent.turn.after")({
    agent: { id: "agent-a", provider: "claude-code", background: false, labels: {} },
    turnId: "turn-1",
    outcome: { kind: "completed" },
  }, { paseo });
  releaseGate();
  const first = await pending;
  assert.deepEqual(first.rows.map(row => row.agentId), ["agent-a"]);
  const listed = lists;

  // Before 0.23.0 a turn hook never moved the revision, so the scan still stored its answer.
  const second = await read({}, { paseo });
  assert.equal(second.generatedAt, first.generatedAt, "the answer survived the turn hook on an old host");
  assert.equal(lists, listed, "the second read listed nothing");
});

test("a scoped host drops the answer a scan read before a turn ended", async t => {
  const stopPlugin = withPaseoHome(t);
  const askedAt = Date.now() - MINUTE;
  let releaseGate;
  const gate = new Promise(resolve => { releaseGate = resolve; });
  const host = scopedHost({
    entries: [conversation("agent-a", { updatedAt: iso(askedAt), lastUserMessageAt: iso(askedAt - 2 * MINUTE) })],
    pages: new Map([["agent-a", tail([assistantRow(SINGLE, askedAt)])]]),
    gate,
  });
  const plugin = loadPlugin({ paseo: host.background });
  stopPlugin(plugin.cleanup);
  const read = plugin.handlers.get("history.unanswered");
  const caller = { account: "acct-1", session: "session-1" };

  const pending = host.call(read, {}, caller);
  await until(() => host.info.lists.length >= 1);
  await plugin.hooks.get("agent.turn.after")({
    agent: { id: "agent-a", provider: "claude-code", background: false, labels: {} },
    turnId: "turn-1",
    outcome: { kind: "completed" },
  }, { paseo: host.background });
  releaseGate();
  const first = await pending;
  assert.deepEqual(first.rows.map(row => row.agentId), ["agent-a"]);
  const listed = host.info.lists.length;

  // On 0.23.0 the hook invalidates every caller's key, so the pre-turn answer is not stored.
  await host.call(read, {}, caller);
  assert.ok(host.info.lists.length > listed, "the answer read before the turn ended was not stored");
});

test("two sessions of one account, and two accounts of one session, never share an answer", async () => {
  const askedAt = Date.now() - MINUTE;
  const entries = caller => (caller.session === "session-2"
    ? [conversation("agent-b", { updatedAt: iso(askedAt), lastUserMessageAt: iso(askedAt - 2 * MINUTE) })]
    : [conversation("agent-a", { updatedAt: iso(askedAt), lastUserMessageAt: iso(askedAt - 2 * MINUTE) })]);
  const host = scopedHost({
    entries,
    pages: new Map([
      ["agent-a", tail([assistantRow(SINGLE, askedAt)])],
      ["agent-b", tail([assistantRow(SINGLE, askedAt)])],
    ]),
  });
  const handlers = new Map();
  unanswered.registerUnansweredQuestions({ handle(contract, handler) { handlers.set(contract.name, handler); } }, {});
  const read = handlers.get("history.unanswered");

  const first = await host.call(read, {}, { account: "acct-1", session: "session-1" });
  assert.deepEqual(first.rows.map(row => row.agentId), ["agent-a"]);
  const lists = host.info.lists.length;

  const otherSession = await host.call(read, {}, { account: "acct-1", session: "session-2" });
  assert.deepEqual(otherSession.rows.map(row => row.agentId), ["agent-b"],
    "a second session of the same account reads its own directory");
  assert.ok(host.info.lists.length > lists, "the second session did not reuse the first session's answer");

  const lists2 = host.info.lists.length;
  const otherAccount = await host.call(read, {}, { account: "acct-2", session: "session-1" });
  assert.deepEqual(otherAccount.rows.map(row => row.agentId), ["agent-a"]);
  assert.ok(host.info.lists.length > lists2,
    "another account on the same session id did not reuse the first account's answer");
});

test("a call missing an account or a session shares nothing with the next call", async () => {
  const askedAt = Date.now() - MINUTE;
  const host = scopedHost({
    entries: [conversation("agent-a", { updatedAt: iso(askedAt), lastUserMessageAt: iso(askedAt - 2 * MINUTE) })],
    pages: new Map([["agent-a", tail([assistantRow(SINGLE, askedAt)])]]),
  });
  const handlers = new Map();
  unanswered.registerUnansweredQuestions({ handle(contract, handler) { handlers.set(contract.name, handler); } }, {});
  const read = handlers.get("history.unanswered");

  const anonymous = async (context) => {
    const scoped = { agents: host.background.agents };
    return read({}, { ...context, paseo: scoped });
  };
  // No account id: the call's own handle is its key and nothing survives the call.
  await anonymous({ origin: { sessionId: "session-1" } });
  const lists = host.info.lists.length;
  await anonymous({ origin: { sessionId: "session-1" } });
  assert.ok(host.info.lists.length > lists, "a call without an account id reused nothing");
  // No session id either: still no sharing.
  const lists2 = host.info.lists.length;
  await anonymous({ account: { id: "acct-1" } });
  const lists3 = host.info.lists.length;
  assert.ok(lists3 > lists2);
  await anonymous({ account: { id: "acct-1" } });
  assert.ok(host.info.lists.length > lists3, "a call without a session id reused nothing");
});

test("a call never waits on a read the call before it gave up on", async t => {
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));
  const askedAt = Date.now() - MINUTE;
  let reads = 0;
  let settleGate;
  const gated = new Promise(resolvePage => { settleGate = resolvePage; });
  const host = scopedHost({
    entries: [conversation("agent-a", { updatedAt: iso(askedAt), lastUserMessageAt: iso(askedAt - 2 * MINUTE) })],
    pages: new Map([["agent-a", () => {
      reads += 1;
      return reads === 1 ? gated : tail([assistantRow(SINGLE, askedAt)]);
    }]]),
  });
  const handlers = new Map();
  unanswered.registerUnansweredQuestions({
    handle(contract, handler) { handlers.set(contract.name, handler); },
  }, { budgetMs: 300 });
  const read = handlers.get("history.unanswered");
  const caller = { account: "acct-1", session: "session-1" };

  // The first call's page read hangs; a second call by the same caller arrives while it is
  // still in flight.
  const firstCall = host.call(read, {}, caller);
  await until(() => host.info.reads.length === 1);
  const secondCall = host.call(read, { fresh: true }, caller);

  // The first call gives up on its read and returns; its handle is disposed and the host
  // rejects the read it still had in flight.
  const first = await firstCall;
  assert.deepEqual(first.rows, []);
  assert.deepEqual(first.unchecked.map(row => row.agentId), ["agent-a"]);

  const second = await secondCall;
  assert.deepEqual(second.rows.map(row => row.agentId), ["agent-a"],
    "the second call read the page itself instead of waiting on the disposed call's read");
  assert.deepEqual(second.unchecked, []);
  settleGate(tail([]));
  await new Promise(resolveTick => setImmediate(resolveTick));
  assert.deepEqual(unhandled, [], "the abandoned read's rejection was handled");
});

test("an old host without server.paseo keeps one handle for every call", async t => {
  const stopPlugin = withPaseoHome(t);
  const askedAt = Date.now() - MINUTE;
  const paseo = {
    info: { lists: 0, reads: 0 },
    agents: {
      async list() {
        paseo.info.lists += 1;
        return {
          entries: [conversation("agent-a", { updatedAt: iso(askedAt), lastUserMessageAt: iso(askedAt - 2 * MINUTE) })],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return {
          refresh: async () => ({ agent: null }),
          timeline: {
            async refetch() {
              paseo.info.reads += 1;
              return tail([assistantRow(SINGLE, askedAt)]);
            },
          },
        };
      },
    },
  };
  const plugin = loadPlugin();
  stopPlugin(plugin.cleanup);
  const read = plugin.handlers.get("history.unanswered");

  const first = await read({}, { paseo });
  assert.deepEqual(first.rows.map(row => row.agentId), ["agent-a"]);
  assert.equal(paseoHandle.currentPaseo(), paseo, "the handle is still remembered as before");
  const lists = paseo.info.lists;
  const reads = paseo.info.reads;

  // Same handle: the answer is reused, exactly as before 0.23.0.
  const second = await read({}, { paseo });
  assert.deepEqual(second.rows.map(row => row.agentId), ["agent-a"]);
  assert.equal(paseo.info.lists, lists);
  assert.equal(paseo.info.reads, reads);
  assert.equal(second.generatedAt, first.generatedAt);

  // The hook's invalidation reaches that handle's answer, as before.
  await plugin.hooks.get("agent.turn.after")({
    agent: { id: "agent-a", provider: "claude-code", background: false, labels: {} },
    turnId: "turn-1",
    outcome: { kind: "completed" },
  }, { paseo });
  await read({}, { paseo });
  assert.ok(paseo.info.reads > reads, "the invalidation cleared the answer under the remembered handle");
});

test("a call reads through its own handle, never the background handle", async t => {
  const stopPlugin = withPaseoHome(t);
  const askedAt = Date.now() - MINUTE;
  const host = scopedHost({
    entries: [],
    pages: new Map(),
  });
  const plugin = loadPlugin({ paseo: host.background });
  stopPlugin(plugin.cleanup);
  const read = plugin.handlers.get("history.unanswered");

  const before = host.info.lists.length;
  const answer = await host.call(read, {}, { account: "acct-1", session: "session-1" });
  assert.deepEqual(answer.rows, []);
  const added = host.info.lists.slice(before);
  assert.ok(added.length > 0, "the call listed the directory");
  for (const item of added) {
    assert.deepEqual(item.caller, { account: "acct-1", session: "session-1" },
      "the directory was listed through the call's own handle");
  }
  assert.equal(host.info.lists.some(item => item.caller?.background === true), false,
    "the background handle was not used for this call");
});

test("the table of account and session keys is bounded", () => {
  const cacheKeys = tsModules.load(join(repositoryRoot, "server/cache-keys.ts"));
  const first = cacheKeys.callerCacheKey({ paseo: {}, account: { id: "acct" }, origin: { sessionId: "session-0" } });
  const kept = cacheKeys.callerCacheKey({ paseo: {}, account: { id: "acct" }, origin: { sessionId: "session-0" } });
  assert.equal(kept, first, "the same account and session map to one key object");
  for (let index = 1; index <= cacheKeys.CALLER_KEY_LIMIT; index += 1) {
    cacheKeys.callerCacheKey({ paseo: {}, account: { id: "acct" }, origin: { sessionId: `session-${index}` } });
  }
  assert.equal(cacheKeys.callerKeyCount(), cacheKeys.CALLER_KEY_LIMIT);
  const again = cacheKeys.callerCacheKey({ paseo: {}, account: { id: "acct" }, origin: { sessionId: "session-1" } });
  assert.notEqual(again, undefined);
  const evicted = cacheKeys.callerCacheKey({ paseo: {}, account: { id: "acct" }, origin: { sessionId: "session-0" } });
  assert.notEqual(evicted, first, "the oldest unused pair was evicted and gets a fresh key object");
});

test("an old host lets an abandoned read finish for the poll that shares it", async () => {
  const askedAt = Date.now() - MINUTE;
  let releaseTail;
  const tailGate = new Promise(resolve => { releaseTail = resolve; });
  let beforeReads = 0;
  const paseo = {
    agents: {
      async list() {
        return {
          entries: [conversation("agent-a", { updatedAt: iso(askedAt), lastUserMessageAt: iso(askedAt - MINUTE) })],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return {
          refresh: async () => ({ agent: null }),
          timeline: {
            async refetch(options) {
              if (options?.direction === "before") {
                beforeReads += 1;
                return { ...tail([assistantRow(SINGLE, askedAt)]), hasOlder: false, startCursor: null };
              }
              return tailGate;
            },
          },
        };
      },
    },
  };

  // The first scan gives up on the hung tail read after 60 ms; the read stays in flight.
  const first = await unanswered.scanUnansweredQuestions({ paseo, now: Date.now, budgetMs: 60, cache: true });
  assert.deepEqual(first.rows, []);
  assert.equal(unanswered.unansweredInflightCount(), 1, "the read is still shared");

  // A second poll through the same handle shares that read; it finishes and walks back to the
  // page that holds the question.
  const second = unanswered.scanUnansweredQuestions({ paseo, now: Date.now, budgetMs: 3_000, cache: true });
  releaseTail({
    entries: [assistantRow("just prose", askedAt)],
    hasOlder: true, error: null, gap: false, staleCursor: false,
    startCursor: { epoch: "epoch-1", seq: 4 }, epoch: "epoch-1",
  });
  const answer = await second;
  assert.deepEqual(answer.rows.map(row => row.agentId), ["agent-a"]);
  assert.equal(beforeReads, 1, "the shared read walked back one older page and found the question");
});

test("a scoped host stops an abandoned read at its current page", async t => {
  const stopPlugin = withPaseoHome(t);
  const askedAt = Date.now() - MINUTE;
  const host = scopedHost({ entries: [], pages: new Map() });
  const plugin = loadPlugin({ paseo: host.background });
  stopPlugin(plugin.cleanup);

  let releaseBefore;
  const beforeGate = new Promise(resolve => { releaseBefore = resolve; });
  let reads = 0;
  const paseo = {
    agents: {
      async list() {
        return {
          entries: [conversation("agent-a", { updatedAt: iso(askedAt), lastUserMessageAt: iso(askedAt - MINUTE) })],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return {
          refresh: async () => ({ agent: null }),
          timeline: {
            async refetch(options) {
              reads += 1;
              if (options?.direction === "before") return beforeGate;
              return {
                entries: [assistantRow("just prose", askedAt)],
                hasOlder: true, error: null, gap: false, staleCursor: false,
                startCursor: { epoch: "epoch-1", seq: 4 }, epoch: "epoch-1",
              };
            },
          },
        };
      },
    },
  };

  const first = await unanswered.scanUnansweredQuestions({ paseo, now: Date.now, budgetMs: 60, cache: true });
  assert.deepEqual(first.rows, []);
  const atAbandon = reads;
  releaseBefore({ ...tail([assistantRow(SINGLE, askedAt)]), hasOlder: true, startCursor: { epoch: "epoch-1", seq: 2 } });
  await new Promise(resolveTick => setTimeout(resolveTick, 30));
  assert.equal(reads, atAbandon,
    "the abandoned read stopped paging on a host whose call handle dies with the call");
});

test("an evicted account and session pair starts with an empty answer cache", async () => {
  const askedAt = Date.now() - MINUTE;
  const host = scopedHost({
    entries: [conversation("agent-a", { updatedAt: iso(askedAt), lastUserMessageAt: iso(askedAt - 2 * MINUTE) })],
    pages: new Map([["agent-a", tail([assistantRow(SINGLE, askedAt)])]]),
  });
  const handlers = new Map();
  unanswered.registerUnansweredQuestions({ handle(contract, handler) { handlers.set(contract.name, handler); } }, {});
  const read = handlers.get("history.unanswered");
  const caller = { account: "acct-1", session: "session-1" };

  assert.deepEqual((await host.call(read, {}, caller)).rows.map(row => row.agentId), ["agent-a"]);
  const listed = host.info.lists.length;
  await host.call(read, {}, caller);
  assert.equal(host.info.lists.length, listed, "the pair's answer is cached while its key is in the table");

  // Push the pair out of the bounded table with pairs that are newer.
  for (let index = 0; index < cacheKeys.CALLER_KEY_LIMIT; index += 1) {
    cacheKeys.callerCacheKey({ paseo: {}, account: { id: "acct-1" }, origin: { sessionId: `other-${index}` } });
  }
  const third = await host.call(read, {}, caller);
  assert.deepEqual(third.rows.map(row => row.agentId), ["agent-a"]);
  assert.ok(host.info.lists.length > listed,
    "the answer stored under the evicted key is not served to the pair's new key");
});
