const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");

function createHome() {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-index-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Paseo home must live outside the repository");
  return home;
}

/**
 * Stop the plugin first (its timers write into the home), run the restorations, then remove
 * the directory; a failing step does not skip the steps after it.
 */
function teardown(t, home, ...steps) {
  t.after(async () => {
    const errors = [];
    for (const step of [
      ...steps,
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
    if (errors.length > 1) throw new AggregateError(errors, "test teardown failed");
  });
}

test("the creation hook links a foreground child even when the agent list has no parent label", async t => {
  const home = createHome();
  const previousHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  let cleanup = null;
  teardown(t, home,
    () => cleanup?.(),
    () => {
      if (previousHome === undefined) delete process.env.PASEO_HOME;
      else process.env.PASEO_HOME = previousHome;
    });
  const server = createTsModules().load(join(repositoryRoot, "index.server.ts"));
  const handlers = new Map();
  const hooks = new Map();
  cleanup = server.default({
    registerSettings: () => ({ read: async () => ({ status: "invalid" }) }),
    handle(contract, handler) { handlers.set(contract.name, handler); },
    addHook(name, handler) { hooks.set(name, handler); return () => {}; },
  });
  const at = new Date(Date.now() - 60_000).toISOString();
  const agent = (id, workspaceId, status) => ({
    agent: { id, workspaceId, status, title: id, updatedAt: at, labels: {} },
  });
  const entries = [agent("parent", "parent-workspace", "running"), agent("child", "child-workspace", "idle")];
  const paseo = {
    agents: {
      list: async ({ filter }) => ({ entries: filter.includeBackground ? entries : entries.slice(0, 1) }),
      ref: id => ({
        timeline: { refetch: async () => ({
          entries: id === "child" ? [{
            timestamp: at, seqStart: 1,
            item: { type: "assistant_message", text: "**1) Deploy now?**\nA. Yes\nB. No\n\nRecommended: B" },
          }] : [],
          hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null,
        }) },
      }),
    },
  };
  const rpc = handlers.get("history.unanswered");
  assert.deepEqual((await rpc({}, { paseo })).rows, []);
  await hooks.get("agent.create.after")({
    agent: { id: "child", parentAgentId: "parent", background: false },
  }, { paseo });
  const { rows } = await rpc({}, { paseo });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].agentId, "child");
  assert.equal(rows[0].workspaceId, "parent-workspace");
  assert.equal(rows[0].parent.agentId, "parent");
});

test("archiving a parent keeps a detached child's hidden-workspace question as a top-level row", async t => {
  const home = createHome();
  const previousHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  let cleanup = null;
  teardown(t, home,
    () => cleanup?.(),
    () => {
      if (previousHome === undefined) delete process.env.PASEO_HOME;
      else process.env.PASEO_HOME = previousHome;
    });
  const server = createTsModules().load(join(repositoryRoot, "index.server.ts"));
  const handlers = new Map();
  const hooks = new Map();
  cleanup = server.default({
    registerSettings: () => ({ read: async () => ({ status: "invalid" }) }),
    handle(contract, handler) { handlers.set(contract.name, handler); },
    addHook(name, handler) { hooks.set(name, handler); return () => {}; },
  });

  const at = new Date(Date.now() - 60_000).toISOString();
  const parent = { id: "parent", workspaceId: "parent-workspace", status: "running", updatedAt: at };
  const children = [
    { id: "detached", workspaceId: "child-workspace", workspaceHidden: true },
    { id: "archived", workspaceId: "parent-workspace" },
    { id: "helper", workspaceId: "child-workspace", workspaceHidden: true },
  ].map(child => ({
    ...child, status: "idle", updatedAt: at, labels: { "paseo.parent-agent-id": parent.id },
  }));
  const agents = [parent, ...children];
  const snapshots = [];
  const questions = "**1) Deploy now?**\nA. Yes\nB. No\n\nRecommended: B";
  const paseo = {
    agents: {
      list: async ({ filter }) => ({
        entries: agents.filter(agent => (filter.includeArchived || !agent.archivedAt)
          && (filter.includeBackground || !agent.workspaceHidden)).map(agent => ({ agent })),
      }),
      ref: id => ({
        refresh: async () => {
          snapshots.push(id);
          return { agent: agents.find(agent => agent.id === id) };
        },
        timeline: { refetch: async () => ({
          entries: [{ timestamp: at, seqStart: 1, item: { type: "assistant_message", text: questions } }],
          hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null,
        }) },
      }),
    },
  };
  for (const { id } of children) {
    await hooks.get("agent.create.after")({ agent: {
      id, parentAgentId: parent.id, background: id === "helper",
    } }, { paseo });
  }
  const rpc = handlers.get("history.unanswered");
  const waiting = (await rpc({}, { paseo })).rows;
  assert.deepEqual(waiting.map(row => row.agentId).sort(), ["archived", "detached"]);
  assert.ok(waiting.every(row => row.parent?.agentId === parent.id && row.workspaceId === parent.workspaceId));

  // The host archives the parent and same-workspace child, but detaches the survivors.
  parent.archivedAt = children[1].archivedAt = new Date().toISOString();
  children[0].labels = children[2].labels = {};
  await hooks.get("agent.archive.after")({ agent: { id: parent.id } }, { paseo });

  const after = await rpc({}, { paseo });
  assert.deepEqual(after.rows.map(row => row.agentId), ["detached"],
    "the detached question survives, without restoring the archived child or background helper");
  assert.equal(after.rows[0].parent, undefined);
  assert.equal(after.rows[0].workspaceId, "child-workspace");
  assert.deepEqual(snapshots, [], "a detached conversation no longer needs its archived parent's snapshot");
});

test("the placement map keeps only the newest entries within its limit", () => {
  const placementsModule = createTsModules().load(join(repositoryRoot, "server/agent-placements.ts"));
  const placements = new Map();
  const child = (id, background = false) => ({ id, parentAgentId: "parent", background });
  placementsModule.noteAgentPlacement(placements, child("first"), 2);
  placementsModule.noteAgentPlacement(placements, child("helper", true), 2);
  assert.deepEqual([...placements.keys()], ["first", "helper"]);
  placementsModule.noteAgentPlacement(placements, child("third"), 2);
  assert.deepEqual([...placements.keys()], ["helper", "third"], "the oldest placement leaves at the limit");
  placementsModule.noteAgentPlacement(placements, { id: "top", parentAgentId: null, background: false }, 2);
  assert.deepEqual([...placements.keys()], ["helper", "third"], "a top-level foreground agent is not placement data");
});

test("stopping the plugin removes the hook, clears the timer and forgets the handle", async t => {
  const home = createHome();
  const previousHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  const tsModules = createTsModules();
  const server = tsModules.load(join(repositoryRoot, "index.server.ts"));
  const handle = tsModules.load(join(repositoryRoot, "server/paseo-handle.ts"));

  const scheduled = [];
  const cleared = [];
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const originalWarn = console.warn;
  let cleanup = null;
  // The plugin clears its timers through clearTimeout while it stops, so it must stop before
  // the globals are restored; calling cleanup() twice is safe.
  teardown(t, home,
    () => cleanup?.(),
    () => {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
      console.warn = originalWarn;
    },
    () => {
      if (previousHome === undefined) delete process.env.PASEO_HOME;
      else process.env.PASEO_HOME = previousHome;
    });
  globalThis.setTimeout = (callback, delay) => {
    scheduled.push(delay);
    return { stub: scheduled.length };
  };
  globalThis.clearTimeout = handle => cleared.push(handle);
  // A migration on a fresh home is expected to say what it did; keep the run quiet.
  console.warn = () => {};

  let removed = 0;
  const hooks = [];
  const hookHandlers = new Map();
  cleanup = server.default({
    registerSettings: () => ({
      read: async () => ({ status: "invalid", revision: "0", error: "not read here" }),
    }),
    handle: () => {},
    addHook(name, handler) {
      hooks.push(name);
      hookHandlers.set(name, handler);
      return () => { removed += 1; };
    },
  });

  assert.deepEqual(hooks, ["agent.open.before", "agent.turn.before", "agent.turn.after", "agent.create.after", "workspace.archive.before", "agent.permission.before", "agent.permission.after", "agent.archive.after"],
    "an open, both turn edges, an archive, a creation, the archive check and both permission edges are all registered");
  assert.deepEqual(scheduled, [60_000, 15_000],
    "the archive waits a minute and the first question scan fifteen seconds");
  assert.equal(typeof cleanup, "function");

  // Helpers do not trigger scans. Foreground child and top-level turns coalesce.
  const turnContext = { paseo: { agents: { list: async () => ({ entries: [], pageInfo: { hasMore: false } }) } } };
  const hookHandler = hookHandlers.get("agent.turn.after");
  assert.equal(typeof hookHandler, "function");
  // A turn start also invalidates the reused answer; it cannot take this test down.
  await hookHandlers.get("agent.turn.before")({ agent: { id: "top" }, turnId: null }, turnContext);
  await hookHandlers.get("agent.archive.after")({ agent: { id: "top" }, archivedAt: new Date().toISOString() }, turnContext);
  assert.equal(scheduled.length, 2, "neither invalidation schedules a scan");
  await hookHandler({ agent: { id: "helper", parentAgentId: null, background: true } }, turnContext);
  assert.equal(scheduled.length, 2, "a background agent's turn does not schedule a scan");
  await hookHandler({ agent: { id: "child", parentAgentId: "parent", background: false } }, turnContext);
  assert.equal(scheduled.length, 3, "a foreground child agent's turn schedules a scan");
  await hookHandler({ agent: { id: "top", parentAgentId: null, background: false } }, turnContext);
  assert.equal(scheduled.length, 3);
  assert.equal(scheduled[2], 2_000, "the top-level turn shares the scheduled scan");

  // A host handle that the RPC path remembered goes away with the plugin.
  handle.rememberPaseo({ agents: { list: async () => ({ entries: [], pageInfo: { hasMore: false } }) } });
  assert.notEqual(handle.currentPaseo(), null);

  cleanup();
  assert.equal(removed, hooks.length, "all hook registrations were removed");
  assert.deepEqual(cleared, [{ stub: 1 }, { stub: 2 }, { stub: 3 }],
    "the archive timer, the loop timer and the turn-end timer were all cleared");
  assert.equal(handle.currentPaseo(), null, "the host handle did not outlive the plugin");
});

test("each lifecycle hook drops the reused answer, so the next plain poll rescans", async t => {
  const home = createHome();
  const previousHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  const originalWarn = console.warn;
  let cleanup = null;
  teardown(t, home,
    () => cleanup?.(),
    () => { console.warn = originalWarn; },
    () => {
      if (previousHome === undefined) delete process.env.PASEO_HOME;
      else process.env.PASEO_HOME = previousHome;
    });
  console.warn = () => {};
  const tsModules = createTsModules();
  const server = tsModules.load(join(repositoryRoot, "index.server.ts"));

  const handlers = new Map();
  const hookHandlers = new Map();
  cleanup = server.default({
    registerSettings: () => ({
      read: async () => ({ status: "invalid", revision: "0", error: "not read here" }),
    }),
    handle(contract, handler) { handlers.set(contract.name, handler); },
    notifications: { send: async () => "sent" },
    addHook(name, handler) { hookHandlers.set(name, handler); return () => {}; },
  });
  const rpc = handlers.get("history.unanswered");
  assert.equal(typeof rpc, "function");

  const MIN = 60_000;
  const question = ["**1) Deploy now?**", "A. Yes", "B. No", "", "Recommended: B"].join("\n");
  let seq = 0;
  const entry = (item, at) => ({ timestamp: new Date(at).toISOString(), seqStart: ++seq, item });
  const tail = entries => ({ entries, hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null, epoch: "e" });

  for (const hook of ["agent.turn.before", "agent.turn.after", "agent.archive.after", "agent.create.after"]) {
    const now = Date.now();
    const state = { refetches: 0, page: [entry({ type: "assistant_message", text: question }, now - 5 * MIN)] };
    const at = new Date(now - 5 * MIN).toISOString();
    const paseo = {
      agents: {
        async list() {
          return {
            entries: [{
              agent: { id: "agent-a", provider: "hermes", title: "agent-a", updatedAt: at, lastUserMessageAt: at,
                labels: {}, runtimeInfo: { sessionId: null }, status: "idle", workspaceId: "ws-1" },
              project: {},
            }],
            pageInfo: { hasMore: false, nextCursor: null },
          };
        },
        ref() { return { timeline: { async refetch() { state.refetches += 1; return tail(state.page); } } }; },
      },
    };
    const first = await rpc({}, { paseo });
    const reused = await rpc({}, { paseo });
    assert.equal(first.rows.length, 1, `${hook}: the question is counted`);
    assert.equal(reused.rows.length, 1, `${hook}: a second poll inside 30 s reuses the answer`);
    assert.equal(state.refetches, 1, `${hook}: the reused answer did not read the page again`);
    // The person answers; the page now ends with their own message.
    state.page = [...state.page, entry({ type: "user_message", text: "1A" }, now - MIN)];
    await hookHandlers.get(hook)({ agent: { id: "agent-a" }, turnId: null, archivedAt: new Date().toISOString() }, { paseo });
    const after = await rpc({}, { paseo });
    assert.equal(state.refetches, 2, `${hook}: the next plain poll read the page again`);
    assert.equal(after.rows.length, 0, `${hook}: the answered question is gone`);
  }
});
