const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");

function createHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-index-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Paseo home must live outside the repository");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

test("stopping the plugin removes the hook, clears the timer and forgets the handle", t => {
  const home = createHome(t);
  const previousHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previousHome;
  });
  const tsModules = createTsModules();
  const server = tsModules.load(join(repositoryRoot, "index.server.ts"));
  const handle = tsModules.load(join(repositoryRoot, "server/paseo-handle.ts"));

  const scheduled = [];
  const cleared = [];
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const originalWarn = console.warn;
  t.after(() => {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    console.warn = originalWarn;
  });
  globalThis.setTimeout = (callback, delay) => {
    scheduled.push(delay);
    return { stub: scheduled.length };
  };
  globalThis.clearTimeout = handle => cleared.push(handle);
  // A migration on a fresh home is expected to say what it did; keep the run quiet.
  console.warn = () => {};

  let removed = false;
  const hooks = [];
  const cleanup = server.default({
    registerSettings: () => ({
      read: async () => ({ status: "invalid", revision: "0", error: "not read here" }),
    }),
    handle: () => {},
    addHook(name) {
      hooks.push(name);
      return () => { removed = true; };
    },
  });

  assert.deepEqual(hooks, ["agent.turn.after"]);
  assert.deepEqual(scheduled, [60_000, 15_000],
    "the archive waits a minute and the first question scan fifteen seconds");
  assert.equal(typeof cleanup, "function");

  // A host handle that the RPC path remembered goes away with the plugin.
  handle.rememberPaseo({ agents: { list: async () => ({ entries: [], pageInfo: { hasMore: false } }) } });
  assert.notEqual(handle.currentPaseo(), null);

  cleanup();
  assert.equal(removed, true, "the hook registration was removed");
  assert.deepEqual(cleared, [{ stub: 1 }, { stub: 2 }], "both pending timers were cleared");
  assert.equal(handle.currentPaseo(), null, "the host handle did not outlive the plugin");
});
