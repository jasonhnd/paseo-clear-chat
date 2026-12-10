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

test("Decided here and the agent lookup skip an answer a later change replaced", async () => {
  const original = record("first", { letter: "A", optionText: "Postgres", at: now - 1000 });
  const changed = record("second", {
    letter: "B", optionText: "SQLite", at: now,
    supersedes: "first", changedFrom: { letter: "A", at: now - 1000 },
  });
  const repeated = record("plain-older", { question: 3, letter: "A", optionText: "Postgres", at: now - 3000 });
  const repeatedLater = record("plain-newer", { question: 3, letter: "B", optionText: "MySQL", at: now - 2500 });
  const otherConversation = record("foreign", { agentId: "chat-b", optionText: "Other chat", supersedes: "first" });
  const lookup = relatedHandlers(archiveOf([original, changed, repeated, repeatedLater, otherConversation]));
  const result = await lookup({ agentId: "chat-a" });
  assert.deepEqual(result.decisions.map(row => [row.key, row.optionText]), [
    ["second", "SQLite"],
    ["plain-newer", "MySQL"],
    ["plain-older", "Postgres"],
  ]);
  assert.ok(!result.decisions.some(row => row.key === "first"));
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

// --- "This project": the related decisions another conversation already made ---

const { registerDecisionsForAgent } = load("server/decisions-for-agent.ts");

/** Register only this contract, with an injected clock, so the 90-day window is pinnable. */
function relatedHandlers(archive, nowMs = now) {
  const handlers = new Map();
  registerDecisionsForAgent({ handle(rpc, handle) { handlers.set(rpc.name, handle); } }, archive, { now: () => nowMs });
  return handlers.get(contract.name);
}

const dbCard = { text: "测试数据要不要用同一个数据库？", options: [
  { letter: "A", text: "要，用 Postgres" }, { letter: "B", text: "不要，用 SQLite" },
] };
const dbEarlier = { text: "数据库用哪个？", options: [
  { letter: "A", text: "MySQL" }, { letter: "B", text: "Postgres" }, { letter: "C", text: "SQLite" },
] };

function relatedRecord(key, fields = {}) {
  return record(key, {
    agentId: "chat-api",
    cardQuestion: dbEarlier,
    letter: "B",
    optionText: "Postgres",
    ...fields,
  });
}

function archiveOf(decisions) {
  return { decisionRevision: 1, async readDecisions() { return { decisions, cacheError: false }; } };
}

test("the contract takes an optional project and its questions and rejects a blank project", () => {
  const input = contract.input;
  assert.deepEqual(input.parse({ agentId: "chat-a" }), { agentId: "chat-a" });
  const withProject = input.parse({ agentId: "chat-a", project: "/work/shop", questions: [dbCard] });
  assert.equal(withProject.project, "/work/shop");
  assert.equal(withProject.questions.length, 1);
  for (const bad of [{ project: "" }, { project: " " }, { project: 1 }, { questions: [] },
    { questions: [{ text: "", options: dbCard.options }] },
    { questions: [{ text: "Q", options: [{ letter: "A", text: "only" }] }] }]) {
    assert.equal(input.safeParse({ agentId: "chat-a", ...bad }).success, false, JSON.stringify(bad));
  }
  assert.equal(input.safeParse({ agentId: "chat-a", questions: Array.from({ length: 51 }, () => dbCard) }).success, false);
});

test("another conversation's related decision travels with this conversation's own rows", async () => {
  const lookup = relatedHandlers(archiveOf([
    record("own", { cardQuestion: dbEarlier, optionText: "SQLite" }),
    relatedRecord("api-db", { at: now - 1000 }),
  ]));
  const result = await lookup({ agentId: "chat-a", project: "first-project", questions: [dbCard] });
  assert.deepEqual(result.decisions.map(row => row.key), ["own"]);
  assert.equal(result.related.length, 1);
  assert.deepEqual(result.related[0], {
    at: now - 1000, agentId: "chat-api", title: "Chat", letter: "B", optionText: "Postgres",
    questionText: "数据库用哪个？", options: dbEarlier.options,
  });
  assert.equal(result.relatedTotal, 1);
  assert.deepEqual(contract.output.parse(result), result);
});

test("a read without a project or without questions keeps the old answer shape", async () => {
  const lookup = relatedHandlers(archiveOf([record("own"), relatedRecord("api-db")]));
  const plain = await lookup({ agentId: "chat-a" });
  assert.deepEqual(Object.keys(plain).sort(), ["decisions"]);
  const noQuestions = await lookup({ agentId: "chat-a", project: "first-project" });
  assert.deepEqual(Object.keys(noQuestions).sort(), ["decisions"]);
  const emptyQuestions = await lookup({ agentId: "chat-a", project: "first-project", questions: [] });
  assert.deepEqual(Object.keys(emptyQuestions).sort(), ["decisions"]);
});

test("the daemon refuses another project, this conversation and the same question", async () => {
  const lookup = relatedHandlers(archiveOf([
    relatedRecord("other-project", { project: "second-project" }),
    relatedRecord("no-project", { project: null }),
    relatedRecord("same-chat", { agentId: "chat-a" }),
    relatedRecord("same-question", { cardQuestion: dbCard }),
    relatedRecord("unmatched", { unmatched: true }),
    relatedRecord("kept"),
  ]));
  const result = await lookup({ agentId: "chat-a", project: "first-project", questions: [dbCard] });
  assert.deepEqual(result.related.map(row => row.agentId), ["chat-api"]);
  assert.equal(result.relatedTotal, 1);
});

test("the daemon returns every related row, newest first, and counts them", async () => {
  const lookup = relatedHandlers(archiveOf([
    relatedRecord("first", { at: now - 3000, agentId: "chat-a-api" }),
    relatedRecord("second", { at: now - 2000, agentId: "chat-b-api", cardQuestion: { text: "数据库能不能换成 Postgres？", options: [{ letter: "A", text: "能" }, { letter: "B", text: "不能" }] }, letter: "A", optionText: "能" }),
    relatedRecord("third", { at: now - 1000, agentId: "chat-c-api", cardQuestion: { text: "数据库什么时候迁移到 Postgres？", options: [{ letter: "A", text: "今天" }, { letter: "B", text: "明天" }] }, letter: "A", optionText: "今天" }),
  ]));
  const result = await lookup({ agentId: "chat-a", project: "first-project", questions: [dbCard] });
  assert.deepEqual(result.related.map(row => row.agentId), ["chat-c-api", "chat-b-api", "chat-a-api"]);
  assert.equal(result.relatedTotal, 3);
  assert.deepEqual(contract.output.parse(result), result);
});

test("a related decision older than the window, or dated in the future, never appears", async () => {
  const day = 24 * 60 * 60 * 1000;
  const lookup = relatedHandlers(archiveOf([
    relatedRecord("old", { at: now - 91 * day }),
    relatedRecord("boundary", { at: now - 90 * day }),
    relatedRecord("future", { at: now + 1 }),
  ]));
  const result = await lookup({ agentId: "chat-a", project: "first-project", questions: [dbCard] });
  assert.deepEqual(result.related.map(() => "kept"), ["kept"]);
  assert.equal(result.relatedTotal, 1);
});

test("a failed ledger read still rejects and never reports an empty related line", async () => {
  const lookup = relatedHandlers({ decisionRevision: 9, async readDecisions() { return { decisions: [], cacheError: true }; } });
  await assert.rejects(() => lookup({ agentId: "chat-a", project: "first-project", questions: [dbCard] }));
});

test("a related decision made in another worktree of the same repository is offered", async () => {
  // The card asks with the repository root; the earlier answer was given in a worktree of it.
  const lookup = relatedHandlers(archiveOf([
    relatedRecord("worktree-db", { at: now - 1000, project: "/work/shop-api", projectRoot: "/work/shop" }),
  ]));
  const fromCheckout = await lookup({ agentId: "chat-a", project: "/work/shop", questions: [dbCard] });
  assert.deepEqual(fromCheckout.related.map(row => row.agentId), ["chat-api"], "the worktree's answer reaches the checkout");
  const fromWorktree = await lookup({ agentId: "chat-a", project: "/work/shop/", questions: [dbCard] });
  assert.equal(fromWorktree.relatedTotal, 1, "and the other way round, with a trailing separator");
  const otherRepo = await lookup({ agentId: "chat-a", project: "/work/other", questions: [dbCard] });
  assert.equal(otherRepo.relatedTotal ?? 0, 0);
});

test("an older related record without a root is not borrowed by a worktree", async () => {
  const lookup = relatedHandlers(archiveOf([
    relatedRecord("legacy-worktree", { at: now - 1000, project: "/work/shop-api", projectRoot: null }),
  ]));
  const fromRoot = await lookup({ agentId: "chat-a", project: "/work/shop", questions: [dbCard] });
  assert.equal(fromRoot.relatedTotal ?? 0, 0, "nothing names its repository");
  const fromOldKey = await lookup({ agentId: "chat-a", project: "/work/shop-api", questions: [dbCard] });
  assert.equal(fromOldKey.relatedTotal, 1, "its own old cwd still answers that exact key");
});

