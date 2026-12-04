const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const modules = createTsModules();
const load = file => modules.load(resolve(__dirname, "..", file));
const { decisionsForAgentRpc: contract } = load("shared/decisions-for-agent.ts");
const { registerHistoryHandlers } = load("server/history-rpc.ts");
const { HistoryArchive } = load("server/history-archive.ts");
const { decisionsFromExchange } = load("shared/decision-ledger.ts");
const now = Date.UTC(2026, 11, 5);

function record(key, fields = {}) {
  return {
    key, agentId: "chat-a", at: now, question: 1, project: "first-project", title: "Chat",
    messageId: null, questionTitle: "Storage", cardQuestion: { text: "Which storage?", options: [] },
    letter: "A", optionText: "SQLite", note: "A private note", text: "1A", source: "card", unmatched: false,
    ...fields,
  };
}

function handlersFor(archive) {
  const handlers = new Map();
  assert.equal(registerHistoryHandlers({ handle(rpc, handle) { handlers.set(rpc.name, handle); } }, { archive }), true);
  return handlers;
}

test("the conversation decision RPC requires a nonblank conversation ID", () => {
  assert.equal(contract.name, "decisions.for-agent");
  assert.deepEqual(contract.input.parse({ agentId: "chat-a" }), { agentId: "chat-a" });
  for (const input of [{}, { agentId: 1 }, { agentId: "" }, { agentId: " \t " }]) {
    assert.equal(contract.input.safeParse(input).success, false);
  }
});

test("the read-only lookup projects only this conversation's rows from multiple ledger months", async t => {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-agent-decisions-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const directory = join(home, "plugin-data", "clear-chat", "history");
  fs.mkdirSync(directory, { recursive: true });
  const files = {
    "decisions-2026-12.json": [
      record("second-question", { question: 2, questionTitle: "Which days?", cardQuestion: undefined, letters: ["A", "C"], optionText: "Friday; Monday" }),
      record("first-question"),
      record("other-chat", { agentId: "chat-b", optionText: "Other chat" }),
    ],
    "decisions-2026-11.json": [
      record("earlier", { at: Date.UTC(2026, 10, 30), project: null, letter: "B", cardQuestion: null, questionTitle: null, optionText: null, unmatched: true }),
    ],
  };
  for (const [name, decisions] of Object.entries(files)) {
    files[name] = JSON.stringify({ version: 1, decisions });
    fs.writeFileSync(join(directory, name), files[name]);
  }

  const archive = new HistoryArchive({ home });
  const revision = archive.decisionRevision;
  const lookup = handlersFor(archive).get(contract.name);
  const result = await lookup({ agentId: "chat-a" });
  assert.deepEqual(result, { decisions: [
    { key: "first-question", at: now, questionText: "Which storage?", letter: "A", optionText: "SQLite" },
    { key: "second-question", at: now, questionText: "Which days?", letter: "A", letters: ["A", "C"], optionText: "Friday; Monday" },
    { key: "earlier", at: Date.UTC(2026, 10, 30), questionText: null, letter: "B", optionText: null },
  ] });
  assert.deepEqual(contract.output.parse(result), result);
  assert.deepEqual(await lookup({ agentId: "Chat-a" }), { decisions: [] });
  assert.deepEqual(await lookup({ agentId: "missing" }), { decisions: [] });
  assert.equal(archive.decisionRevision, revision);
  assert.deepEqual(fs.readdirSync(directory).sort(), Object.keys(files).sort());
  for (const [name, original] of Object.entries(files)) assert.equal(fs.readFileSync(join(directory, name), "utf8"), original);
});

test("the real ledger excludes unresolved bare letters before capping but keeps numbered unmatched answers", async t => {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-agent-decisions-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const directory = join(home, "plugin-data", "clear-chat", "history");
  fs.mkdirSync(directory, { recursive: true });
  const exchange = { at: now, agentId: "chat-a", title: null, messageId: null };
  const [ambiguous] = decisionsFromExchange({
    ...exchange, messageText: "A",
    replyText: "1) Which plan?\nA. Basic\nB. Pro\n\n2) Which date?\nA. Monday\nB. Tuesday\n\nReply with 1A 2B.",
  });
  const [numbered] = decisionsFromExchange({ ...exchange, at: now - 50, messageText: "2B" });
  assert.deepEqual([ambiguous.question, ambiguous.unmatched, ambiguous.ambiguousQuestions], [0, true, 2]);
  assert.deepEqual([numbered.question, numbered.unmatched, numbered.letter], [2, true, "B"]);

  const confirmed = Array.from({ length: 49 }, (_, index) => record(`confirmed-${index}`, { at: now - index - 1 }));
  const entries = [
    { ...ambiguous, key: "ambiguous" }, { ...numbered, key: "numbered" }, ...confirmed,
    { ...ambiguous, key: "ambiguous-only", agentId: "chat-b" },
  ];
  fs.writeFileSync(join(directory, "decisions-2026-12.json"), JSON.stringify({ version: 1, decisions: entries }));
  const archive = new HistoryArchive({ home });
  const ledger = await archive.readDecisions();
  assert.equal(ledger.cacheError, false, "the archive accepts the unresolved and numbered rows");
  assert.equal(ledger.decisions.length, entries.length);
  const lookup = handlersFor(archive).get(contract.name);
  assert.deepEqual(await lookup({ agentId: "chat-b" }), { decisions: [] }, "only unresolved answers should produce no decision line");
  const result = await lookup({ agentId: "chat-a" });
  assert.deepEqual(result.decisions.map(row => row.key), [...confirmed.map(row => row.key), "numbered"],
    "the unresolved row does not take a slot from a numbered answer");
  assert.deepEqual(result.decisions.at(-1), { key: "numbered", at: now - 50, questionText: null, letter: "B", optionText: null });
});

test("rows without a conversation ID never reach a conversation", async () => {
  const archive = {
    decisionRevision: 0,
    async readDecisions() {
      return { decisions: [record("kept"), record("no-agent", { agentId: "" }), record("other", { agentId: "chat-b" })], cacheError: false };
    },
  };
  const lookup = handlersFor(archive).get(contract.name);
  const result = await lookup({ agentId: "chat-a" });
  assert.deepEqual(result.decisions.map(row => row.key), ["kept"]);
});

test("a read that failed in any month rejects instead of reporting no decisions", async () => {
  const archive = {
    decisionRevision: 4,
    async readDecisions() { return { decisions: [record("readable")], cacheError: true }; },
  };
  const lookup = handlersFor(archive).get(contract.name);
  await assert.rejects(() => lookup({ agentId: "chat-a" }), /Could not read conversation decisions/);
});

test("a long conversation answers with at most its newest fifty decisions", async () => {
  const decisions = Array.from({ length: 60 }, (_, index) => record(`row-${index}`, { at: now - index * 1000 }));
  const archive = {
    decisionRevision: 1,
    async readDecisions() { return { decisions, cacheError: false }; },
  };
  const lookup = handlersFor(archive).get(contract.name);
  const result = await lookup({ agentId: "chat-a" });
  assert.equal(result.decisions.length, 50);
  assert.equal(result.decisions[0].key, "row-0", "the newest decision stays first");
  assert.equal(result.decisions[49].key, "row-49", "the oldest rows beyond the bound are left out");
  assert.deepEqual(contract.output.parse(result), result);
});

test("the same archive read serves both card lookups until a decision is written", async () => {
  let revision = 0;
  let reads = 0;
  const archive = {
    get decisionRevision() { return revision; },
    async readDecisions() {
      reads += 1;
      return { decisions: revision ? [record("new")] : [], cacheError: false };
    },
  };
  const handlers = handlersFor(archive);
  const lookup = handlers.get(contract.name);
  const recall = handlers.get("decisions.recall");
  const query = { agentId: "chat-a", project: "first-project", at: now, questions: [] };
  await Promise.all([lookup({ agentId: "chat-a" }), recall(query)]);
  assert.equal(reads, 1);
  assert.deepEqual(await lookup({ agentId: "chat-a" }), { decisions: [] });
  assert.equal(reads, 1);
  revision++;
  assert.deepEqual((await lookup({ agentId: "chat-a" })).decisions.map(row => row.key), ["new"]);
  assert.equal(reads, 2);
});

test("a host can decline the conversation decision RPC and keep the existing handlers", () => {
  const methods = [];
  const server = { handle(rpc) {
    if (rpc.name === contract.name) throw new Error("unsupported");
    methods.push(rpc.name);
  } };
  assert.equal(registerHistoryHandlers(server), true);
  assert.ok(methods.includes("decisions.recall"));
  assert.ok(methods.includes("history.day"));
});
