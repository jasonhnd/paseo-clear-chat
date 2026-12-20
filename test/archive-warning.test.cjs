const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();

const MINUTE = 60_000;
const QUESTION = "**1) Deploy now?**\nA. Yes\nB. No\n\nRecommended: B";

function createHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-archive-warning-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Paseo home must live outside the repository");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

let sequence = 0;

function timelineEntry(text, at) {
  sequence += 1;
  return { timestamp: new Date(at).toISOString(), seqStart: sequence, item: { type: "assistant_message", text } };
}

function tail(entries) {
  return {
    entries, hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null,
    epoch: "epoch-1",
  };
}

function conversation(id, workspaceId, at = Date.now() - MINUTE) {
  return {
    agent: {
      id,
      provider: "hermes",
      title: id,
      updatedAt: new Date(at).toISOString(),
      lastUserMessageAt: new Date(at).toISOString(),
      labels: {},
      runtimeInfo: { sessionId: null },
      status: "idle",
      workspaceId,
    },
    project: {},
  };
}

function fakePaseo(entries, pages) {
  return {
    agents: {
      async list() {
        return { entries, pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref(id) {
        return {
          timeline: {
            async refetch() {
              return tail(pages.get(id) ?? []);
            },
          },
        };
      },
    },
  };
}

function startServer(t, options = {}) {
  const home = createHome(t);
  const previousHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previousHome;
  });
  const handlers = new Map();
  const hooks = new Map();
  const server = tsModules.load(join(repositoryRoot, "index.server.ts"));
  const preferences = { notificationLanguage: options.language ?? "zh-CN" };
  const cleanup = server.default({
    registerSettings: () => ({
      read: options.readSettings ?? (async () => ({ status: "ready", values: { preferences } })),
    }),
    handle(contract, handler) { handlers.set(contract.name, handler); },
    addHook(name, handler) {
      if (options.unsupportedHooks?.includes(name)) {
        throw new Error(`Unknown lifecycle hook: ${name}`);
      }
      hooks.set(name, handler);
      return () => {};
    },
  });
  t.after(cleanup);
  return { hooks, handlers };
}

function workspace(id) {
  return { id, projectId: null, cwd: `/${id}`, name: id, archivedAt: null, untrusted: false, metadata: {} };
}

test("the archive hook warns when the workspace still has a question waiting", async t => {
  const { hooks } = startServer(t, { language: "zh-CN" });
  const paseo = fakePaseo(
    [conversation("a1", "w1")],
    new Map([["a1", [timelineEntry(QUESTION, Date.now() - MINUTE)]]]),
  );
  const handler = hooks.get("workspace.archive.before");
  assert.equal(typeof handler, "function", "the archive hook is registered");
  assert.deepEqual(
    await handler({ workspace: workspace("w1") }, { paseo }),
    { warnings: [{ code: "clear-chat.unanswered", message: "这个工作区还有 1 道题没答。" }] },
  );
});

test("the archive hook stays silent for another workspace", async t => {
  const { hooks } = startServer(t, { language: "zh-CN" });
  const paseo = fakePaseo(
    [conversation("a1", "w1"), conversation("a2", "w2")],
    new Map([["a2", [timelineEntry(QUESTION, Date.now() - MINUTE)]]]),
  );
  const handler = hooks.get("workspace.archive.before");
  assert.equal(typeof handler, "function", "the archive hook is registered");
  assert.deepEqual(await handler({ workspace: workspace("w1") }, { paseo }), { warnings: [] });
});

test("two conversations in one workspace count two questions", async t => {
  const { hooks } = startServer(t, { language: "zh-CN" });
  const paseo = fakePaseo(
    [conversation("a1", "w1"), conversation("a2", "w1")],
    new Map([
      ["a1", [timelineEntry(QUESTION, Date.now() - MINUTE)]],
      ["a2", [timelineEntry(QUESTION, Date.now() - 2 * MINUTE)]],
    ]),
  );
  const handler = hooks.get("workspace.archive.before");
  assert.equal(typeof handler, "function", "the archive hook is registered");
  assert.deepEqual(
    await handler({ workspace: workspace("w1") }, { paseo }),
    { warnings: [{ code: "clear-chat.unanswered", message: "这个工作区还有 2 道题没答。" }] },
  );
});

test("the archive hook stays silent on a host without the hook", async t => {
  const { hooks, handlers } = startServer(t, {
    language: "zh-CN",
    unsupportedHooks: ["workspace.archive.before"],
  });
  assert.equal(hooks.has("workspace.archive.before"), false);
  assert.equal(typeof hooks.get("agent.turn.before"), "function");
  assert.equal(typeof handlers.get("history.unanswered"), "function");
});

test("a failing scan reports no warning instead of blocking the archive", async t => {
  const scanFailure = startServer(t, { language: "zh-CN" });
  const failingPaseo = {
    agents: {
      async list() { throw new Error("directory unavailable"); },
      ref() { throw new Error("no agent reads expected"); },
    },
  };
  const scanHandler = scanFailure.hooks.get("workspace.archive.before");
  assert.equal(typeof scanHandler, "function", "the archive hook is registered");
  assert.deepEqual(await scanHandler({ workspace: workspace("w1") }, { paseo: failingPaseo }), { warnings: [] });

  const settingsFailure = startServer(t, {
    readSettings: async () => { throw new Error("settings unavailable"); },
  });
  const paseo = fakePaseo(
    [conversation("a1", "w1")],
    new Map([["a1", [timelineEntry(QUESTION, Date.now() - MINUTE)]]]),
  );
  const settingsHandler = settingsFailure.hooks.get("workspace.archive.before");
  assert.equal(typeof settingsHandler, "function", "the archive hook is registered");
  assert.deepEqual(await settingsHandler({ workspace: workspace("w1") }, { paseo }), { warnings: [] });
});

test("the archive warning rules count rows and write the sentence in each language", () => {
  const rules = tsModules.load(join(repositoryRoot, "shared/archive-warning.ts"));
  assert.equal(rules.ARCHIVE_WARNING_CODE, "clear-chat.unanswered");
  assert.equal(
    rules.countUnansweredInWorkspace(
      [{ workspaceId: "w1" }, { workspaceId: "w2" }, { workspaceId: null }, { workspaceId: "w1" }],
      "w1",
    ),
    2,
  );
  assert.equal(rules.archiveWarningMessage("en", 1), "1 question in this workspace is still unanswered.");
  assert.equal(rules.archiveWarningMessage("en", 2), "2 questions in this workspace are still unanswered.");
  assert.equal(rules.archiveWarningMessage("zh-CN", 1), "这个工作区还有 1 道题没答。");
  assert.equal(rules.archiveWarningMessage("zh-CN", 2), "这个工作区还有 2 道题没答。");
  assert.equal(rules.archiveWarningMessage("ja", 1), "このワークスペースにはまだ 1 件の未回答の質問があります。");
  assert.equal(rules.archiveWarningMessage("ja", 2), "このワークスペースにはまだ 2 件の未回答の質問があります。");
});
