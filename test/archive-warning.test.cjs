const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createVirtualClock } = require("./helpers/virtual-clock.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();

const MINUTE = 60_000;
const QUESTION = "**1) Deploy now?**\nA. Yes\nB. No\n\nRecommended: B";

function createHome() {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-archive-warning-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Paseo home must live outside the repository");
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

function clockPaseo(clock, entries, pages) {
  return {
    agents: {
      async list() {
        return { entries, pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref(id) {
        return {
          timeline: {
            refetch() {
              const page = pages.get(id);
              if (typeof page === "function") return page();
              return Promise.resolve(tail(page ?? []));
            },
          },
        };
      },
    },
  };
}

function startServer(t, options = {}) {
  const home = createHome();
  const previousHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  let cleanup = null;
  // Stop the plugin first (its timers write into the home), then restore the environment,
  // then remove the directory; a failing step does not skip the steps after it.
  t.after(async () => {
    const errors = [];
    for (const step of [
      () => cleanup?.(),
      () => {
        if (previousHome === undefined) delete process.env.PASEO_HOME;
        else process.env.PASEO_HOME = previousHome;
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
    if (errors.length > 1) throw new AggregateError(errors, "server teardown failed");
  });
  const handlers = new Map();
  const hooks = new Map();
  const server = tsModules.load(join(repositoryRoot, "index.server.ts"));
  const preferences = { notificationLanguage: options.language ?? "zh-CN" };
  cleanup = server.default({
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

test("an unchecked conversation in the workspace reports at least the questions found", async t => {
  const scan = tsModules.load(join(repositoryRoot, "server/unanswered-questions.ts"));
  scan.clearUnansweredCache();
  t.after(() => scan.clearUnansweredCache());
  const clock = createVirtualClock(Date.now());
  const paseo = clockPaseo(
    clock,
    [conversation("atleast-1", "w1"), conversation("atleast-2", "w1")],
    new Map([
      ["atleast-1", () => clock.read(100, tail([timelineEntry(QUESTION, Date.now() - MINUTE)]))],
      ["atleast-2", () => clock.hang()],
    ]),
  );
  const archive = tsModules.load(join(repositoryRoot, "server/archive-warning.ts"));
  const warnings = await clock.drive(archive.workspaceArchiveWarnings({
    paseo, workspaceId: "w1", language: "zh-CN", now: clock.now, budgetMs: 1_500, timers: clock,
  }));
  assert.deepEqual(warnings, [{
    code: "clear-chat.unanswered",
    message: "这个工作区至少 1 道题没答（还有 1 个对话没查完）。",
  }]);
});

test("a workspace with only unchecked conversations still warns that questions may remain", async t => {
  const scan = tsModules.load(join(repositoryRoot, "server/unanswered-questions.ts"));
  scan.clearUnansweredCache();
  t.after(() => scan.clearUnansweredCache());
  const clock = createVirtualClock(Date.now());
  const paseo = clockPaseo(
    clock,
    [conversation("mayremain-1", "w1")],
    new Map([["mayremain-1", () => clock.hang()]]),
  );
  const archive = tsModules.load(join(repositoryRoot, "server/archive-warning.ts"));
  const warnings = await clock.drive(archive.workspaceArchiveWarnings({
    paseo, workspaceId: "w1", language: "zh-CN", now: clock.now, budgetMs: 1_500, timers: clock,
  }));
  assert.deepEqual(warnings, [{
    code: "clear-chat.unanswered",
    message: "这个工作区可能还有题没答（还有 1 个对话没查完）。",
  }]);
});

test("unchecked conversations in another workspace keep the exact sentence", async t => {
  const scan = tsModules.load(join(repositoryRoot, "server/unanswered-questions.ts"));
  scan.clearUnansweredCache();
  t.after(() => scan.clearUnansweredCache());
  const clock = createVirtualClock(Date.now());
  const paseo = clockPaseo(
    clock,
    [conversation("exact-1", "w1"), conversation("exact-2", "w2")],
    new Map([
      ["exact-1", () => clock.read(100, tail([timelineEntry(QUESTION, Date.now() - MINUTE)]))],
      ["exact-2", () => clock.hang()],
    ]),
  );
  const archive = tsModules.load(join(repositoryRoot, "server/archive-warning.ts"));
  const warnings = await clock.drive(archive.workspaceArchiveWarnings({
    paseo, workspaceId: "w1", language: "zh-CN", now: clock.now, budgetMs: 1_500, timers: clock,
  }));
  assert.deepEqual(warnings, [{
    code: "clear-chat.unanswered",
    message: "这个工作区还有 1 道题没答。",
  }]);
});

test("a partial directory warns without claiming an exact count", async t => {
  const scan = tsModules.load(join(repositoryRoot, "server/unanswered-questions.ts"));
  scan.clearUnansweredCache();
  t.after(() => scan.clearUnansweredCache());
  const clock = createVirtualClock(Date.now());
  const paseo = {
    agents: {
      list() { return clock.read(5_000, { entries: [], pageInfo: { hasMore: false, nextCursor: null } }); },
      ref() { throw new Error("no timeline reads expected"); },
    },
  };
  const archive = tsModules.load(join(repositoryRoot, "server/archive-warning.ts"));
  const warnings = await clock.drive(archive.workspaceArchiveWarnings({
    paseo, workspaceId: "w1", language: "zh-CN", now: clock.now, budgetMs: 1_000, timers: clock,
  }));
  assert.deepEqual(warnings, [{
    code: "clear-chat.unanswered",
    message: "这个工作区可能还有题没答（对话目录没列全）。",
  }]);
});

test("a partial directory with found questions still counts them as at least", async t => {
  const scan = tsModules.load(join(repositoryRoot, "server/unanswered-questions.ts"));
  scan.clearUnansweredCache();
  t.after(() => scan.clearUnansweredCache());
  const clock = createVirtualClock(Date.now());
  let page = 0;
  const paseo = {
    agents: {
      async list() {
        const index = page;
        page += 1;
        return {
          entries: index === 0 ? [conversation("atleast-dir-1", "w1")] : [],
          pageInfo: { hasMore: true, nextCursor: `cursor-${index + 1}` },
        };
      },
      ref() {
        return {
          timeline: {
            refetch: () => clock.read(100, tail([timelineEntry(QUESTION, Date.now() - MINUTE)])),
          },
        };
      },
    },
  };
  const archive = tsModules.load(join(repositoryRoot, "server/archive-warning.ts"));
  const warnings = await clock.drive(archive.workspaceArchiveWarnings({
    paseo, workspaceId: "w1", language: "zh-CN", now: clock.now, budgetMs: 1_500, timers: clock,
  }));
  assert.deepEqual(warnings, [{
    code: "clear-chat.unanswered",
    message: "这个工作区至少 1 道题没答（对话目录没列全）。",
  }]);
});

test("the archive warning names unchecked conversations and a partial directory in each language", () => {
  const rules = tsModules.load(join(repositoryRoot, "shared/archive-warning.ts"));
  assert.equal(
    rules.countUncheckedInWorkspace(
      [{ workspaceId: "w1" }, { workspaceId: "w2" }, { workspaceId: null }, { workspaceId: "w1" }],
      "w1",
    ),
    2,
  );
  assert.equal(rules.archiveWarningMessage("zh-CN", 1, { unchecked: 1 }),
    "这个工作区至少 1 道题没答（还有 1 个对话没查完）。");
  assert.equal(rules.archiveWarningMessage("zh-CN", 2, { unchecked: 3 }),
    "这个工作区至少 2 道题没答（还有 3 个对话没查完）。");
  assert.equal(rules.archiveWarningMessage("en", 1, { unchecked: 1 }),
    "At least 1 question in this workspace is still unanswered (1 conversation was not checked).");
  assert.equal(rules.archiveWarningMessage("en", 3, { unchecked: 2 }),
    "At least 3 questions in this workspace are still unanswered (2 conversations were not checked).");
  assert.equal(rules.archiveWarningMessage("ja", 1, { unchecked: 1 }),
    "このワークスペースには少なくとも 1 件の未回答の質問があります（まだ 1 件の会話を確認できていません）。");
  assert.equal(rules.archiveWarningMessage("ja", 2, { unchecked: 3 }),
    "このワークスペースには少なくとも 2 件の未回答の質問があります（まだ 3 件の会話を確認できていません）。");
  assert.equal(rules.archiveWarningMessage("zh-CN", 0, { unchecked: 1 }),
    "这个工作区可能还有题没答（还有 1 个对话没查完）。");
  assert.equal(rules.archiveWarningMessage("en", 0, { unchecked: 2 }),
    "This workspace may still have unanswered questions (2 conversations were not checked).");
  assert.equal(rules.archiveWarningMessage("ja", 0, { unchecked: 1 }),
    "このワークスペースにはまだ未回答の質問があるかもしれません（まだ 1 件の会話を確認できていません）。");
  assert.equal(rules.archiveWarningMessage("zh-CN", 1, { directoryPartial: true }),
    "这个工作区至少 1 道题没答（对话目录没列全）。");
  assert.equal(rules.archiveWarningMessage("en", 2, { directoryPartial: true }),
    "At least 2 questions in this workspace are still unanswered (the conversation list was incomplete).");
  assert.equal(rules.archiveWarningMessage("ja", 1, { directoryPartial: true }),
    "このワークスペースには少なくとも 1 件の未回答の質問があります（会話一覧が不完全です）。");
  assert.equal(rules.archiveWarningMessage("zh-CN", 0, { directoryPartial: true }),
    "这个工作区可能还有题没答（对话目录没列全）。");
  assert.equal(rules.archiveWarningMessage("zh-CN", 1, { unchecked: 1, directoryPartial: true }),
    "这个工作区至少 1 道题没答（还有 1 个对话没查完，对话目录没列全）。");
  assert.equal(rules.archiveWarningMessage("en", 1, { unchecked: 1, directoryPartial: true }),
    "At least 1 question in this workspace is still unanswered (1 conversation was not checked, the conversation list was incomplete).");
  assert.equal(rules.archiveWarningMessage("ja", 1, { unchecked: 1, directoryPartial: true }),
    "このワークスペースには少なくとも 1 件の未回答の質問があります（まだ 1 件の会話を確認できていません、会話一覧が不完全です）。");
});
