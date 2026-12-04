const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const shared = tsModules.load(join(repositoryRoot, "shared/project-decisions.ts"));
const server = tsModules.load(join(repositoryRoot, "server/project-decisions-tool.ts"));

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
  assert.ok(text.includes("none with a stored question"), text);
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
