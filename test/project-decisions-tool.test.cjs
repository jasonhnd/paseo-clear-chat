const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const shared = tsModules.load(join(repositoryRoot, "shared/project-decisions.ts"));
const server = tsModules.load(join(repositoryRoot, "server/project-decisions-tool.ts"));
const recallModule = tsModules.load(join(repositoryRoot, "server/decision-recall.ts"));

const NOW = Date.UTC(2026, 11, 4, 3, 0);
const DAY = 24 * 60 * 60 * 1000;
const PROJECT = "/work/alpha";
const OTHER = "/work/beta";

function question(text = "Deploy where?", options = ["Fly.io", "Vercel", "Local"]) {
  return { text, options: options.map((value, index) => ({ letter: "ABCDEFGH"[index], text: value })) };
}

function row(overrides = {}) {
  return {
    at: NOW - DAY,
    agentId: "talk-a",
    project: PROJECT,
    title: "Deploy talk",
    messageId: null,
    question: 1,
    questionTitle: null,
    letter: "A",
    optionText: "Fly.io",
    note: null,
    source: "card",
    unmatched: false,
    text: "1A",
    cardQuestion: question(),
    key: "key-1",
    ...overrides,
  };
}

/** A ledger that hands back the rows it was given; `everyProject` models an over-broad reader. */
function ledgerWith(rows, options = {}) {
  return {
    calls: 0,
    async projectRows(project) {
      this.calls += 1;
      if (options.fail) throw new Error("ledger unavailable");
      if (options.cacheError) return { rows: [], cacheError: true };
      return { rows: options.everyProject ? rows.slice() : rows.filter(item => item.project === project), cacheError: false };
    },
  };
}

function toolFor(rows, options = {}) {
  const ledger = Array.isArray(rows) ? ledgerWith(rows, options) : rows;
  return {
    ledger,
    tool: server.createProjectDecisionTool({ ledger, now: () => NOW, log: () => {} }),
  };
}

async function run(tool, input = {}) {
  return await tool.execute(input, {
    agent: { id: "talk-now", workspaceId: "ws-1", parentAgentId: null, provider: "claude", cwd: PROJECT, title: null, background: false, metadata: {} },
    paseo: {},
    signal: new AbortController().signal,
  });
}

function openRequest(overrides = {}) {
  return {
    agentId: "talk-now",
    workspaceId: "ws-1",
    provider: "claude",
    cwd: PROJECT,
    reason: "create",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata: {},
    tools: [],
    env: {},
    mcpServers: {},
    ...overrides,
  };
}

function decisionLines(text) {
  return text.split("\n").filter(line => line.includes(" | "));
}

test("only the conversation's own project is answered, newest first", async () => {
  const rows = [
    row({ at: NOW - 2 * DAY, cardQuestion: question("Where should it run?"), optionText: "Fly.io" }),
    row({ at: NOW - DAY, project: OTHER, cardQuestion: question("Which database?"), optionText: "Postgres" }),
    row({ at: NOW - 3 * DAY, cardQuestion: question("Which region?"), optionText: "Tokyo" }),
  ];
  const { tool } = toolFor(rows, { everyProject: true });
  const result = await run(tool);
  assert.equal(result.isError, undefined);
  assert.ok(result.text.includes("Where should it run?"), result.text);
  assert.ok(result.text.includes("Which region?"), result.text);
  assert.equal(result.text.includes("Which database?"), false, "another project's question must not leak in");
  assert.equal(result.text.includes("Postgres"), false, "another project's option must not leak in");
  assert.ok(result.text.indexOf("Where should it run?") < result.text.indexOf("Which region?"), "newest first");
});

test("a record older than the window is left out, and days shrinks it", async () => {
  const rows = [
    row({ at: NOW - 1 * DAY, cardQuestion: question("Yesterday's question") }),
    row({ at: NOW - 40 * DAY, cardQuestion: question("Forty days ago") }),
    row({ at: NOW - 91 * DAY, cardQuestion: question("Ninety-one days ago") }),
  ];
  const { tool } = toolFor(rows);
  const defaultText = (await run(tool)).text;
  assert.ok(defaultText.includes("Yesterday's question"));
  assert.ok(defaultText.includes("Forty days ago"));
  assert.equal(defaultText.includes("Ninety-one days ago"), false);

  const narrow = (await run(tool, { days: 30 })).text;
  assert.ok(narrow.includes("Yesterday's question"));
  assert.equal(narrow.includes("Forty days ago"), false);
  assert.equal(decisionLines(narrow).length, 1, "the 30-day window leaves one decision");
});

test("limit keeps the newest rows and names how many matched", async () => {
  const rows = Array.from({ length: 25 }, (_, index) => row({
    at: NOW - (index + 1) * DAY,
    cardQuestion: question(`Question ${index}`),
    optionText: `Option ${index}`,
    key: `key-${index}`,
  }));
  const { tool } = toolFor(rows);
  const text = (await run(tool)).text;
  assert.equal(decisionLines(text).length, 20);
  assert.ok(text.includes("Question 0"));
  assert.ok(text.includes("Question 19"));
  assert.equal(text.includes("Question 20"), false);
  assert.ok(text.includes("newest 20 of 25"));

  const two = (await run(tool, { limit: 2 })).text;
  assert.equal(decisionLines(two).length, 2);
  assert.ok(two.includes("Question 0"));
  assert.ok(two.includes("Question 1"));
  assert.equal(two.includes("Question 2"), false);
});

test("a multiple answer shows every chosen letter and the joined option text", async () => {
  const { tool } = toolFor([row({ letter: "A", letters: ["A", "C"], optionText: "Basic; Team" })]);
  const text = (await run(tool)).text;
  assert.ok(text.includes("A, C: Basic; Team"), text);
});

test("the note and the original message never appear", async () => {
  const { tool } = toolFor([row({ note: "my private note", text: "1A my private words" })]);
  const text = (await run(tool)).text;
  assert.equal(text.includes("my private note"), false);
  assert.equal(text.includes("my private words"), false);
  assert.equal(text.includes("1A my private words"), false);
});

test("the answer stays inside the byte budget with very long texts", async () => {
  const rows = Array.from({ length: 20 }, (_, index) => row({
    at: NOW - (index + 1) * DAY,
    cardQuestion: question("问".repeat(4000)),
    optionText: "答".repeat(4000),
    key: `long-${index}`,
  }));
  const { tool } = toolFor(rows);
  const text = (await run(tool)).text;
  assert.ok(Buffer.byteLength(text, "utf8") <= shared.PROJECT_DECISIONS_MAX_TEXT_BYTES,
    `text is ${Buffer.byteLength(text, "utf8")} bytes`);
  assert.ok(text.includes("…"), "a cut field is marked");
});

test("the dropped-line notice counts the lines that are actually shown", async () => {
  // 160 CJK characters per field make a 979-byte decision line. Two such lines plus the
  // header fit at 2,024 bytes, but the notice pushes the total past the 2,048-byte budget.
  const longQuestion = "问".repeat(160);
  const longOption = "答".repeat(160);
  const rows = Array.from({ length: 3 }, (_, index) => row({
    at: NOW - (index + 1) * DAY,
    cardQuestion: question(longQuestion),
    optionText: longOption,
    key: `footer-${index}`,
  }));
  const { tool } = toolFor(rows);
  const text = (await run(tool)).text;
  assert.equal(decisionLines(text).length, 1, "the budget leaves room for one decision line");
  assert.ok(text.includes("Showing the newest 1 of 3 matching decisions."), text);
  assert.equal(Number(text.match(/newest (\d+) of/)[1]), decisionLines(text).length);

  // A longer list keeps several lines; the notice still names exactly the kept ones.
  const medium = Array.from({ length: 20 }, (_, index) => row({
    at: NOW - (index + 1) * DAY,
    cardQuestion: question(`Question ${"q".repeat(100)}`),
    optionText: `Option ${"o".repeat(100)}`,
    key: `medium-${index}`,
  }));
  const mediumText = (await run(toolFor(medium).tool)).text;
  const shown = decisionLines(mediumText).length;
  const claimed = Number(mediumText.match(/newest (\d+) of/)[1]);
  assert.equal(claimed, shown, "the notice counts the lines really shown");
  assert.ok(shown > 1 && shown < 20, `expected a partial list, got ${shown}`);
  assert.ok(Buffer.byteLength(mediumText, "utf8") <= shared.PROJECT_DECISIONS_MAX_TEXT_BYTES);
});

test("the formatter clips a line that fits by itself but not with the notice", () => {
  const item = { at: NOW, question: "Q", letter: "A".repeat(1950), optionText: "B" };
  const text = shared.formatProjectDecisions({
    items: [item], totalForProject: 2, usableForProject: 2, inWindow: 2, olderForProject: 0, matched: 2,
  });
  assert.equal(decisionLines(text).length, 1);
  assert.ok(decisionLines(text)[0].endsWith("…"));
  assert.match(text, /Showing the newest 1 of 2 matching decisions\.$/);
  assert.ok(Buffer.byteLength(text, "utf8") <= shared.PROJECT_DECISIONS_MAX_TEXT_BYTES);
});

test("the formatter reserves both newlines when clipping an oversized first line", () => {
  // A synthetic letter label lets the formatter hit a branch ordinary capped ledger rows cannot.
  const item = { at: NOW, question: "Q", letter: "A".repeat(2131), optionText: "B" };
  const text = shared.formatProjectDecisions({
    items: [item], totalForProject: 2, usableForProject: 2, inWindow: 2, olderForProject: 0, matched: 2,
  });
  assert.equal(decisionLines(text).length, 1);
  assert.ok(decisionLines(text)[0].endsWith("…"));
  assert.match(text, /Showing the newest 1 of 2 matching decisions\.$/);
  assert.ok(Buffer.byteLength(text, "utf8") <= shared.PROJECT_DECISIONS_MAX_TEXT_BYTES);
});

test("an empty ledger says the ledger has no records, not that nothing was decided", async () => {
  const { tool } = toolFor([]);
  assert.equal((await run(tool)).text, shared.NO_PROJECT_RECORDS_TEXT);
  assert.ok(!/nothing (has been|was) decided/i.test(shared.NO_PROJECT_RECORDS_TEXT));
});

test("records outside the window are named as earlier records, not as none", async () => {
  const { tool } = toolFor([row({ at: NOW - 200 * DAY })]);
  const text = (await run(tool)).text;
  assert.notEqual(text, shared.NO_PROJECT_RECORDS_TEXT);
  assert.ok(text.includes("older records"), text);
});

/** A tool fed by the shipped revision-checked ledger, the path the plugin really runs. */
function realLedgerTool(rows, revision = 1) {
  const ledger = recallModule.createDecisionLedger({
    archive: {
      decisionRevision: revision,
      async readDecisions() {
        return { decisions: rows, cacheError: false };
      },
    },
    log: () => {},
  });
  return server.createProjectDecisionTool({ ledger, now: () => NOW, log: () => {} });
}

test("records the real ledger keeps but cannot show are not reported as no records", async () => {
  // The ledger index names these rows, but none can be shown: an unmatched letter, a legacy
  // row without a question, and a row without option text.
  const unshowable = [
    row({ unmatched: true, key: "unmatched-1" }),
    row({ cardQuestion: null, key: "legacy-1" }),
    row({ optionText: null, key: "no-option-1" }),
  ];
  const text = (await run(realLedgerTool(unshowable))).text;
  assert.notEqual(text, shared.NO_PROJECT_RECORDS_TEXT, "records exist, so this is not an empty project");
  assert.ok(text.includes("none that can be shown"), text);
  assert.equal(decisionLines(text).length, 0);

  // An empty project still says the ledger has no records for it.
  assert.equal((await run(realLedgerTool([]))).text, shared.NO_PROJECT_RECORDS_TEXT);

  // Rows that name another directory do not make this project non-empty.
  assert.equal((await run(realLedgerTool([row({ project: OTHER })]))).text, shared.NO_PROJECT_RECORDS_TEXT);
});

test("future-dated records alone do not claim the ledger has older records", async () => {
  const future = (await run(toolFor([row({ at: NOW + 10 * DAY })]).tool)).text;
  assert.equal(/older records/i.test(future), false, future);
  assert.ok(future.includes("in the last 90 days"), future);

  // Control: a really older row is still named as such.
  const older = (await run(toolFor([row({ at: NOW - 200 * DAY })]).tool)).text;
  assert.ok(older.includes("older records"), older);

  // A future row beside a really older row justifies the older-records sentence.
  const mixed = (await run(toolFor([
    row({ at: NOW + 10 * DAY }),
    row({ at: NOW - 200 * DAY, key: "old-1" }),
  ]).tool)).text;
  assert.ok(mixed.includes("older records"), mixed);
});

test("rows that cannot be shown are not presented as decisions", async () => {
  const rows = [
    row({ unmatched: true, cardQuestion: null, optionText: null }),
    row({ cardQuestion: null }),
    row({ optionText: null }),
    row({ cardQuestion: question("   ") }),
  ];
  const { tool } = toolFor(rows);
  const text = (await run(tool)).text;
  assert.equal(decisionLines(text).length, 0);
  assert.ok(text.includes("none that can be shown"), text);
});

test("query matches the question or an option by normalized text", async () => {
  const rows = [
    row({ at: NOW - DAY, cardQuestion: question("Deploy where?", ["Fly.io", "Vercel"]), optionText: "Fly.io" }),
    row({ at: NOW - 2 * DAY, cardQuestion: question("Which plan?", ["Basic", "Pro"]), optionText: "Pro", letter: "B" }),
  ];
  const { tool } = toolFor(rows);
  const deploy = (await run(tool, { query: " DEPLOY " })).text;
  assert.ok(deploy.includes("Deploy where?"));
  assert.equal(deploy.includes("Which plan?"), false);

  const option = (await run(tool, { query: "pro" })).text;
  assert.ok(option.includes("Which plan?"));
  assert.equal(option.includes("Deploy where?"), false);

  const missing = (await run(tool, { query: "zzz" })).text;
  assert.ok(missing.includes("No decisions"), missing);
  assert.ok(missing.includes("zzz"));
});

test("the open hook attaches the tool without adding a system prompt", async () => {
  const { tool } = toolFor([]);
  const hook = server.createProjectDecisionOpenHook({ readEnabled: async () => true, tool });
  const request = openRequest();
  const result = await hook(request);
  assert.ok(result, "the interactive open gets a result");
  assert.equal(result.tools.length, 1);
  assert.equal(result.tools[0].name, shared.PROJECT_DECISIONS_TOOL_NAME);
  assert.ok(/read-only/i.test(result.tools[0].description));
  assert.equal(Object.prototype.hasOwnProperty.call(result, "appendSystemPrompt"), false,
    "no appendSystemPrompt may be returned");
  assert.deepEqual(request.tools, [], "the request's own tools are not mutated");

  // Another plugin's prompt is passed through untouched; this plugin neither adds nor strips it.
  const echoed = await hook(openRequest({ appendSystemPrompt: ["another plugin's text"] }));
  assert.deepEqual(echoed.appendSystemPrompt, ["another plugin's text"]);
  assert.equal(echoed.appendSystemPrompt.some(text => text.includes(shared.PROJECT_DECISIONS_TOOL_NAME)), false);
});

test("the tool is left off when the switch is off", async () => {
  let reads = 0;
  const { ledger, tool } = toolFor([]);
  const hook = server.createProjectDecisionOpenHook({
    readEnabled: async () => { reads += 1; return false; },
    tool,
  });
  assert.equal(await hook(openRequest()), undefined);
  assert.equal(reads, 1);
  assert.equal(ledger.calls, 0, "the ledger is not read when the tool is off");
});

test("a history open gets no tool and does not read the setting", async () => {
  let reads = 0;
  const { tool } = toolFor([]);
  const hook = server.createProjectDecisionOpenHook({
    readEnabled: async () => { reads += 1; return true; },
    tool,
  });
  assert.equal(await hook(openRequest({ purpose: "history" })), undefined);
  assert.equal(reads, 0);
});

test("a failed setting read leaves the open untouched", async () => {
  const { tool } = toolFor([]);
  const hook = server.createProjectDecisionOpenHook({
    readEnabled: async () => { throw new Error("settings unavailable"); },
    tool,
  });
  assert.equal(await hook(openRequest()), undefined);
});

test("opening a conversation never reads the ledger", async () => {
  const { ledger, tool } = toolFor([], { fail: true });
  const hook = server.createProjectDecisionOpenHook({ readEnabled: async () => true, tool });
  const result = await hook(openRequest());
  assert.ok(result);
  assert.equal(ledger.calls, 0);
});

test("the registered open hook survives a missing payload and refuses an incomplete request", async t => {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-decisions-hook-"));
  const previousHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const originalWarn = console.warn;
  let cleanup;
  t.after(async () => {
    const errors = [];
    for (const step of [
      () => { if (cleanup) cleanup(); },
      () => { globalThis.setTimeout = originalSetTimeout; },
      () => { globalThis.clearTimeout = originalClearTimeout; },
      () => { console.warn = originalWarn; },
      () => {
        if (previousHome === undefined) delete process.env.PASEO_HOME;
        else process.env.PASEO_HOME = previousHome;
      },
      () => fs.rmSync(home, { recursive: true, force: true }),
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
  // The plugin schedules its background timers at start; a test never runs them.
  globalThis.setTimeout = () => ({ stub: 1 });
  globalThis.clearTimeout = () => {};
  console.warn = () => {};

  const indexModules = createTsModules();
  const index = indexModules.load(join(repositoryRoot, "index.server.ts"));
  const hooks = new Map();
  cleanup = index.default({
    registerSettings: () => ({
      read: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }),
    }),
    handle: () => {},
    addHook(name, handler) {
      hooks.set(name, handler);
      return () => {};
    },
    notifications: { send: async () => ({}) },
  });
  const handler = hooks.get("agent.open.before");
  assert.equal(typeof handler, "function");

  // The host may hand the callback no envelope at all; that must not throw.
  for (const payload of [undefined, null, {}, { request: undefined }]) {
    assert.equal(await handler(payload, {}), undefined);
  }
  // A request missing required fields is dropped, not echoed back for the host to reject.
  assert.equal(await handler({ request: { purpose: "interactive", tools: [] } }, {}), undefined);

  // A complete interactive request still gets the tool with every key intact.
  const complete = await handler({ request: openRequest({ appendSystemPrompt: ["another plugin's text"] }) }, {});
  assert.ok(complete);
  assert.equal(complete.tools.at(-1).name, shared.PROJECT_DECISIONS_TOOL_NAME);
  assert.deepEqual(complete.appendSystemPrompt, ["another plugin's text"]);
  for (const key of Object.keys(openRequest())) {
    assert.equal(Object.hasOwn(complete, key), true, `the returned request keeps ${key}`);
  }
});

for (const field of ["title", "labels"]) {
  test(`the open hook ignores a request missing only ${field}`, async () => {
    let reads = 0;
    const { tool } = toolFor([]);
    const hook = server.createProjectDecisionOpenHook({
      readEnabled: async () => { reads += 1; return true; },
      tool,
    });
    const request = openRequest();
    delete request[field];
    assert.equal(await hook(request), undefined, `a missing ${field} must not be echoed to the host`);
    assert.equal(reads, 0);
  });
}

test("the open hook ignores invalid request fields and preserves valid settings and transports", async () => {
  const { tool } = toolFor([]);
  const hook = server.createProjectDecisionOpenHook({ readEnabled: async () => true, tool });
  for (const [field, value] of [
    ["title", 42], ["labels", []], ["labels", { owner: false }], ["reason", "restart"],
    ["env", { MODE: 42 }], ["mcpServers", { broken: null }],
    ["mcpServers", { broken: { type: "stdio", command: "mcp", args: [42] } }],
    ["mcpServers", { broken: { type: "http", url: "https://example.test/mcp", headers: { Accept: 42 } } }],
  ]) {
    assert.equal(await hook(openRequest({ [field]: value })), undefined, `invalid ${field}`);
  }
  const request = openRequest({
    workspaceId: null,
    title: "A conversation",
    labels: { scope: "local" },
    env: { MODE: "test" },
    mcpServers: {
      stdio: { type: "stdio", command: "mcp", args: ["serve"], env: { MODE: "test" } },
      http: { type: "http", url: "https://example.test/mcp", headers: { Accept: "application/json" } },
      sse: { type: "sse", url: "https://example.test/events", alwaysLoad: true },
    },
    appendSystemPrompt: ["First existing instruction", "Second existing instruction"],
  });
  delete request.background;
  delete request.metadata;
  for (const reason of ["create", "resume", "refresh", "import"]) {
    const valid = { ...request, reason };
    assert.deepEqual(await hook(valid), { ...valid, tools: [tool] });
  }
});

test("a ledger failure is an error result, never a crash", async () => {
  const broken = toolFor([], { fail: true });
  const thrown = await run(broken.tool);
  assert.equal(thrown.isError, true);
  assert.ok(/could not read/i.test(thrown.text), thrown.text);

  const unreadable = toolFor([], { cacheError: true });
  const partial = await run(unreadable.tool);
  assert.equal(partial.isError, true);
  assert.ok(/could not read/i.test(partial.text), partial.text);
});

test("an unknown project is refused instead of answering for another one", async () => {
  const { tool } = toolFor([row()]);
  const result = await tool.execute({}, {
    agent: { id: "a", workspaceId: null, parentAgentId: null, provider: "claude", cwd: "", title: null, background: false, metadata: {} },
    paseo: {},
    signal: new AbortController().signal,
  });
  assert.equal(result.isError, true);
  assert.ok(/project/i.test(result.text), result.text);
});

test("the settings page offers the lookup switch and it defaults on", async () => {
  const resources = require("../client/locales/zh-CN.json");
  const h = createToolHarness("ios", {
    locale: "zh-CN",
    settingsPage: true,
    presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }) },
  });
  await new Promise(setImmediate);
  assert.equal(h.load("client/preferences.ts").DEFAULT_PREFERENCES.allowProjectDecisionLookup, true);
  const Page = h.load("client/settings-page.tsx").ClearChatSettingsPage;
  const tree = h.draw({ type: Page, props: { theme: { colors: {} } } });
  const text = h.text(tree);
  assert.ok(text.includes(resources.settings.projectDecisions.label), resources.settings.projectDecisions.label);
  assert.ok(text.includes(resources.settings.projectDecisions.description), resources.settings.projectDecisions.description);
  h.unmount();
});

test("a failed settings save restores the switch to the stored value", async () => {
  let values = { preferences: { allowProjectDecisionLookup: true, notificationLanguage: "en" }, legacyMigrated: true };
  let revision = 1;
  let failWrites = false;
  const rpc = async (contract, input) => {
    if (contract.name.endsWith(".read")) {
      return { status: "ready", revision: String(revision), values: structuredClone(values) };
    }
    if (failWrites) throw new Error("host unavailable");
    values = structuredClone(input.values);
    revision += 1;
    return { status: "saved", revision: String(revision), values: structuredClone(values) };
  };
  const h = createToolHarness("ios", { locale: "en-US", settingsPage: true, presentationHost: { rpc } });
  try {
    await new Promise(setImmediate);
    const preferences = h.load("client/preferences.ts");
    assert.equal(preferences.getEnhancerPreferences().allowProjectDecisionLookup, true);

    failWrites = true;
    await preferences.updateEnhancerPreferences({ allowProjectDecisionLookup: false });

    // The host still stores the switch on, so the screen must not show Off.
    assert.equal(values.preferences.allowProjectDecisionLookup, true, "the host write failed");
    assert.equal(preferences.getEnhancerPreferences().allowProjectDecisionLookup, true,
      "a failed save keeps the stored value on screen");
    assert.match(preferences.getEnhancerPreferencesError(), /cannot save its host settings/);

    // The next open reads the host value; the tool stays attached, matching the switch.
    const enabled = await server.projectDecisionLookupEnabled({
      read: async () => ({ status: "ready", values }),
    });
    assert.equal(enabled, true);
    const { tool } = toolFor([]);
    const hook = server.createProjectDecisionOpenHook({ readEnabled: async () => enabled, tool });
    const opened = await hook(openRequest());
    assert.equal(opened.tools.at(-1).name, shared.PROJECT_DECISIONS_TOOL_NAME);

    // The page shows the failure notice and a switch that matches the host.
    const en = require("../client/locales/en.json");
    const Page = h.load("client/settings-page.tsx").ClearChatSettingsPage;
    const tree = h.draw({ type: Page, props: { theme: { colors: {} } } });
    assert.ok(h.text(tree).includes("cannot save its host settings"), h.text(tree));
    const toggle = h.nodes(tree, node =>
      node.props?.accessibilityRole === "switch"
      && node.props?.accessibilityLabel === en.settings.projectDecisions.label)[0];
    assert.ok(toggle, "the project decisions switch is drawn");
    assert.equal(toggle.props["aria-checked"], true, "the switch shows the stored value");
  } finally {
    h.unmount();
    h.dispose();
  }
});

function settingsHost() {
  const host = {
    values: { preferences: { allowProjectDecisionLookup: true, showAnswerContext: true, notificationLanguage: "en" }, legacyMigrated: true },
    revision: 0,
    async save(input) {
      host.values = structuredClone(input.values);
      host.revision += 1;
      return { status: "saved", revision: String(host.revision), values: structuredClone(host.values) };
    },
    async read() {
      return { status: "ready", revision: String(host.revision), values: structuredClone(host.values) };
    },
    async rpc(contract, input) {
      if (contract.name.endsWith(".read")) return host.read();
      assert.equal(input.revision, String(host.revision));
      return host.save(input);
    },
  };
  return host;
}

for (const firstKey of ["allowProjectDecisionLookup", "showAnswerContext"]) {
  test(`failed edits to two different switches both roll back with ${firstKey} first`, async () => {
    const preferences = createTsModules().load(join(repositoryRoot, "client/preferences.ts"));
    const host = settingsHost();
    const { tool } = toolFor([]);
    const open = server.createProjectDecisionOpenHook({ readEnabled: () => server.projectDecisionLookupEnabled(host), tool });
    await preferences.initializeEnhancerPreferences(host.rpc);
    const save = host.save;
    const writes = [];
    host.save = async input => {
      writes.push(input.values.preferences[firstKey]);
      throw new Error("host unavailable");
    };
    const secondKey = firstKey === "allowProjectDecisionLookup" ? "showAnswerContext" : "allowProjectDecisionLookup";
    await Promise.all([
      preferences.updateEnhancerPreferences({ [firstKey]: false }),
      preferences.updateEnhancerPreferences({ [secondKey]: false }),
    ]);
    assert.deepEqual(writes, [false, true], "both writes ran, and the second used the stored value for the first switch");
    assert.equal(preferences.getEnhancerPreferences()[firstKey], host.values.preferences[firstKey], "first switch matches the host");
    assert.equal(preferences.getEnhancerPreferences()[secondKey], host.values.preferences[secondKey], "second switch matches the host");
    assert.match(preferences.getEnhancerPreferencesError(), /cannot save its host settings/);
    assert.equal((await open(openRequest())).tools.at(-1), tool);

    host.save = save;
    await preferences.updateEnhancerPreferences({ allowProjectDecisionLookup: false });
    assert.equal(preferences.getEnhancerPreferences().allowProjectDecisionLookup, false);
    assert.equal(host.values.preferences.allowProjectDecisionLookup, false);
    assert.equal(await open(openRequest()), undefined);
    assert.equal(preferences.getEnhancerPreferencesError(), null);
  });
}

test("an earlier failure does not undo a newer edit to the same switch", async () => {
  const preferences = createTsModules().load(join(repositoryRoot, "client/preferences.ts"));
  const host = settingsHost();
  await preferences.initializeEnhancerPreferences(host.rpc);
  let rejectWrite;
  const writes = [];
  host.save = input => {
    writes.push(input.values.preferences.showAnswerContext);
    return new Promise((_resolve, reject) => { rejectWrite = reject; });
  };
  const first = preferences.updateEnhancerPreferences({ showAnswerContext: false });
  const second = preferences.updateEnhancerPreferences({ showAnswerContext: false });
  await new Promise(setImmediate);
  rejectWrite(new Error("first write failed"));
  await first;
  await new Promise(setImmediate);
  assert.equal(preferences.getEnhancerPreferences().showAnswerContext, false, "the newer edit is still pending");
  rejectWrite(new Error("second write failed"));
  await second;
  assert.deepEqual(writes, [false, false]);
  assert.equal(preferences.getEnhancerPreferences().showAnswerContext, host.values.preferences.showAnswerContext);
});

test("a failed lookup edit uses the freshly read value saved by another window", async () => {
  const preferences = createTsModules().load(join(repositoryRoot, "client/preferences.ts"));
  const host = settingsHost();
  await preferences.initializeEnhancerPreferences(host.rpc);
  await host.save({ values: { ...host.values, preferences: { ...host.values.preferences, allowProjectDecisionLookup: false } } });
  assert.equal(preferences.getEnhancerPreferences().allowProjectDecisionLookup, true, "the local window has not refreshed yet");
  const read = host.read;
  host.save = async () => {
    host.read = async () => { throw new Error("host unavailable"); };
    throw new Error("host unavailable");
  };
  await preferences.updateEnhancerPreferences({ allowProjectDecisionLookup: false });
  assert.match(preferences.getEnhancerPreferencesError(), /cannot save its host settings/);
  assert.equal(preferences.getEnhancerPreferences().allowProjectDecisionLookup, host.values.preferences.allowProjectDecisionLookup,
    "rollback shows the latest value even if only the pre-write read succeeded");
  host.read = read;
  const { tool } = toolFor([]);
  const open = server.createProjectDecisionOpenHook({ readEnabled: () => server.projectDecisionLookupEnabled(host), tool });
  assert.equal(await open(openRequest()), undefined);
});

test("a lost write response reconciles the switch with the value the host saved", async () => {
  const preferences = createTsModules().load(join(repositoryRoot, "client/preferences.ts"));
  const host = settingsHost();
  await preferences.initializeEnhancerPreferences(host.rpc);
  const save = host.save;
  host.save = async input => {
    await save(input);
    throw new Error("write response lost");
  };
  await preferences.updateEnhancerPreferences({ allowProjectDecisionLookup: false });
  assert.equal(host.values.preferences.allowProjectDecisionLookup, false);
  assert.equal(preferences.getEnhancerPreferences().allowProjectDecisionLookup, false);
});

test("the lookup switch shows the confirmed value while a write is pending", async () => {
  const host = settingsHost();
  const save = host.save;
  let completeWrite;
  host.save = input => new Promise(resolve => { completeWrite = () => resolve(save(input)); });
  const h = createToolHarness("ios", { locale: "en-US", settingsPage: true, presentationHost: { rpc: host.rpc } });
  try {
    await new Promise(setImmediate);
    const en = require("../client/locales/en.json");
    const Page = h.load("client/settings-page.tsx").ClearChatSettingsPage;
    const drawLookup = () => h.nodes(h.draw({ type: Page, props: { theme: { colors: {} } } }), node =>
      node.props?.accessibilityRole === "switch" && node.props.accessibilityLabel === en.settings.projectDecisions.label)[0];

    drawLookup().props.onPress();
    await new Promise(setImmediate);
    const pending = drawLookup().props;
    assert.equal(pending["aria-checked"], true, "the host has not saved Off yet");
    assert.equal(pending.accessibilityState.busy, true);
    assert.equal(pending.disabled, true);
    assert.equal(host.values.preferences.allowProjectDecisionLookup, true);

    completeWrite();
    await new Promise(setImmediate);
    const confirmed = drawLookup().props;
    assert.equal(confirmed["aria-checked"], false);
    assert.ok(!confirmed.disabled);
    assert.equal(host.values.preferences.allowProjectDecisionLookup, false);
  } finally {
    h.unmount();
    h.dispose();
  }
});

// --- One repository is one project: the tool reads the repository root ---

const WORKTREE_PROJECT = "/work/alpha-wt";

function workspacePaseo(entries, fail = false) {
  return {
    calls: 0,
    workspaces: {
      async list() {
        this.calls = (this.calls ?? 0) + 1;
        if (fail) throw new Error("workspace list unavailable");
        return { entries };
      },
    },
  };
}

function contextFor(agent, paseo) {
  return {
    agent: { id: "talk-now", workspaceId: "ws-1", parentAgentId: null, provider: "claude", title: null, background: false, metadata: {}, ...agent },
    paseo,
    signal: new AbortController().signal,
  };
}

test("the tool asks the ledger for the repository root, so a worktree reads the checkout's decisions", async () => {
  const rows = [row({ project: PROJECT, projectRoot: PROJECT })];
  const ledger = { seen: [], async projectRows(project) { this.seen.push(project); return { rows, cacheError: false }; } };
  const tool = server.createProjectDecisionTool({ ledger, now: () => NOW, log: () => {} });
  const paseo = workspacePaseo([{
    id: "ws-1", workspaceKind: "worktree", projectKind: "git",
    projectRootPath: PROJECT, workspaceDirectory: WORKTREE_PROJECT,
  }]);
  const result = await tool.execute({}, contextFor({ cwd: WORKTREE_PROJECT }, paseo));
  assert.deepEqual(ledger.seen, [PROJECT], "the repository root is the project, not the worktree's directory");
  assert.match(result.text, /Fly\.io/, "the checkout's decision is shown");
  assert.equal(paseo.workspaces.calls, 1);
});

test("the tool falls back to the cwd when the host cannot name a root", async () => {
  // A failed list, a non-git workspace and a missing entry all keep yesterday's behaviour.
  // The cwd is a subdirectory of the worktree on purpose: a fallback must be the agent's own
  // directory, never the workspace directory that a worktree must not claim as its root.
  const cwd = `${WORKTREE_PROJECT}/src`;
  for (const paseo of [
    workspacePaseo([], true),
    workspacePaseo([{ id: "ws-1", workspaceKind: "directory", projectKind: "directory", projectRootPath: WORKTREE_PROJECT, workspaceDirectory: WORKTREE_PROJECT }]),
    workspacePaseo([{ id: "ws-other", workspaceKind: "worktree", projectKind: "git", projectRootPath: PROJECT, workspaceDirectory: PROJECT }]),
    // A worktree whose root is empty or its own directory cannot prove a repository root.
    workspacePaseo([{ id: "ws-1", workspaceKind: "worktree", projectKind: "git", projectRootPath: "", workspaceDirectory: WORKTREE_PROJECT }]),
    workspacePaseo([{ id: "ws-1", workspaceKind: "worktree", projectKind: "git", projectRootPath: WORKTREE_PROJECT, workspaceDirectory: WORKTREE_PROJECT }]),
    {},
  ]) {
    const ledger = { seen: [], async projectRows(project) { this.seen.push(project); return { rows: [], cacheError: false }; } };
    const tool = server.createProjectDecisionTool({ ledger, now: () => NOW, log: () => {} });
    await tool.execute({}, contextFor({ cwd }, paseo));
    assert.deepEqual(ledger.seen, [cwd]);
  }
});

test("a trailing separator on the cwd is normalized before the ledger lookup", async () => {
  const ledger = { seen: [], async projectRows(project) { this.seen.push(project); return { rows: [], cacheError: false }; } };
  const tool = server.createProjectDecisionTool({ ledger, now: () => NOW, log: () => {} });
  await tool.execute({}, contextFor({ cwd: `${PROJECT}//` }, {}));
  assert.deepEqual(ledger.seen, [PROJECT], "the ledger's key never carries the separator");
});

test("a symlinked workspace root asks the ledger for the resolved directory", async t => {
  const parent = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-tool-root-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const real = join(parent, "shop");
  fs.mkdirSync(real);
  const link = join(parent, "shop-link");
  try {
    fs.symlinkSync(real, link, "dir");
  } catch {
    t.skip("this platform cannot create a directory symlink");
    return;
  }
  const canonical = fs.realpathSync(real);
  const ledger = { seen: [], async projectRows(project) { this.seen.push(project); return { rows: [], cacheError: false }; } };
  const tool = server.createProjectDecisionTool({ ledger, now: () => NOW, log: () => {} });
  const paseo = workspacePaseo([{
    id: "ws-1", workspaceKind: "worktree", projectKind: "git",
    projectRootPath: link, workspaceDirectory: WORKTREE_PROJECT,
  }]);
  await tool.execute({}, contextFor({ cwd: WORKTREE_PROJECT }, paseo));
  assert.deepEqual(ledger.seen, [canonical], "one repository keeps one string under either spelling");
});

test("a ledger row written in a worktree belongs to its repository's selection", () => {
  const selection = shared.selectProjectDecisions([
    row({ project: WORKTREE_PROJECT, projectRoot: PROJECT }),
    row({ at: NOW - 2 * DAY, project: "/work/beta", projectRoot: "/work/beta" }),
  ], { project: PROJECT, now: NOW });
  assert.equal(selection.items.length, 1);
  assert.equal(selection.totalForProject, 1);
  // The worktree's own directory names no project now.
  const byOldKey = shared.selectProjectDecisions([
    row({ project: WORKTREE_PROJECT, projectRoot: PROJECT }),
  ], { project: WORKTREE_PROJECT, now: NOW });
  assert.equal(byOldKey.totalForProject, 0);
});

test("a change recorded in a worktree replaces the answer it names in the checkout", () => {
  const checkoutAnswer = row({ at: NOW - 2 * DAY, project: PROJECT, projectRoot: PROJECT, key: "key-b", letter: "A", optionText: "Fly.io" });
  const worktreeChange = row({
    at: NOW - DAY, project: WORKTREE_PROJECT, projectRoot: PROJECT, key: "key-c", letter: "B", optionText: "Render",
    supersedes: "key-b", changedFrom: { letter: "A", at: NOW - 2 * DAY },
  });
  const selection = shared.selectProjectDecisions([checkoutAnswer, worktreeChange], { project: PROJECT, now: NOW });
  assert.deepEqual(selection.items.map(item => item.letter), ["B"],
    "one repository is one project, so the change hides the checkout's answer");
  assert.equal(selection.matched, 1);
});

test("a change recorded in a worktree replaces an answer recorded there when the checkout asks", () => {
  // The real scan writes one directory string per conversation: an answer and its later
  // change both carry the worktree directory when the agent worked there, while the main
  // checkout asks by repository root. Both lookup maps in `supersededRows` must see those
  // rows, not only the loop that builds the final list.
  const worktreeAnswer = row({ at: NOW - 2 * DAY, project: WORKTREE_PROJECT, projectRoot: PROJECT, key: "key-b", letter: "A", optionText: "Fly.io" });
  const worktreeChange = row({
    at: NOW - DAY, project: WORKTREE_PROJECT, projectRoot: PROJECT, key: "key-c", letter: "B", optionText: "Render",
    supersedes: "key-b", changedFrom: { letter: "A", at: NOW - 2 * DAY },
  });
  const selection = shared.selectProjectDecisions([worktreeAnswer, worktreeChange], { project: PROJECT, now: NOW });
  assert.deepEqual(selection.items.map(item => item.letter), ["B"],
    "the change hides the answer it names even though both rows carry the worktree directory");
  assert.equal(selection.matched, 1);
  assert.equal(selection.totalForProject, 1);
});
