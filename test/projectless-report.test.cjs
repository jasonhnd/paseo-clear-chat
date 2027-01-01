const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { dirname, join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

// Paseo 0.22 project-less workspaces: the plugin server connection hides agents whose
// workspace has no project; the client reports them with the history RPCs. Every fake
// server directory here filters out `project === null`, like the real 0.22 daemon.

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const report = tsModules.load(join(repositoryRoot, "shared/projectless-report.ts"));
const contracts = tsModules.load(join(repositoryRoot, "shared/history-rpc.ts"));
const searchRules = tsModules.load(join(repositoryRoot, "shared/history-search.ts"));
const unansweredRules = tsModules.load(join(repositoryRoot, "shared/unanswered-questions.ts"));
const historyRpc = tsModules.load(join(repositoryRoot, "server/history-rpc.ts"));
const conversationsModule = tsModules.load(join(repositoryRoot, "server/history-conversations.ts"));
const unansweredServer = tsModules.load(join(repositoryRoot, "server/unanswered-questions.ts"));
const scanModule = tsModules.load(join(repositoryRoot, "server/decision-scan.ts"));
const background = tsModules.load(join(repositoryRoot, "server/background-archive.ts"));
const cacheModule = tsModules.load(join(repositoryRoot, "server/projectless-report-cache.ts"));
const verifyModule = tsModules.load(join(repositoryRoot, "server/projectless-verify.ts"));
const archiveModule = tsModules.load(join(repositoryRoot, "server/history-archive.ts"));
const week = tsModules.load(join(repositoryRoot, "shared/decision-week.ts"));
const clientReport = tsModules.load(join(repositoryRoot, "client/projectless-report.ts"));
const sourceModule = tsModules.load(join(repositoryRoot, "client/history-source.ts"));

const NOW = Date.UTC(2026, 11, 1, 11, 0);
const CARD_AT = Date.UTC(2026, 11, 1, 3, 0);
const ANSWER_AT = Date.UTC(2026, 11, 1, 3, 30);
const DAY = "2026-12-01";
const REPLY = ["**1）Which plan?**", "A. Basic", "B. Pro", "", "Reply with 1A."].join("\n");

function iso(at) {
  return new Date(at).toISOString();
}

function createHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-projectless-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Paseo home must live outside the repository");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function createHermes(t, sessions) {
  const root = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-projectless-hermes-"));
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
  for (const [sessionId, messages] of sessions) {
    db.prepare("INSERT INTO sessions (id) VALUES (?)").run(sessionId);
    for (const [text, at] of messages) {
      db.prepare(`
        INSERT INTO messages (session_id, role, content, timestamp, active, compacted, display_metadata)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(sessionId, "user", text, at / 1000, 1, 0, null);
    }
  }
  db.close();
  return hermes;
}

function agentEntry(id, overrides = {}) {
  return {
    agent: {
      id,
      provider: "hermes",
      title: `Talk ${id}`,
      updatedAt: iso(ANSWER_AT),
      lastUserMessageAt: iso(ANSWER_AT),
      labels: {},
      runtimeInfo: { sessionId: `session-${id}` },
      status: "idle",
      ...overrides,
    },
    project: {},
  };
}

function projectlessEntry(overrides = {}) {
  return {
    agent: {
      id: "np-1",
      provider: "hermes",
      title: "NP talk",
      cwd: "/data/home/qa/home/workspaces/wks_da10ad63ac29baad",
      workspaceId: "wks_da10ad63ac29baad",
      createdAt: iso(CARD_AT - 3600_000),
      updatedAt: iso(ANSWER_AT),
      lastUserMessageAt: iso(ANSWER_AT),
      archivedAt: null,
      labels: {},
      runtimeInfo: { sessionId: "s-np" },
      status: "idle",
      ...overrides,
    },
    project: null,
  };
}

function reportRow(agent, overrides = {}) {
  return {
    id: agent.id,
    sessionId: agent.runtimeInfo?.sessionId ?? null,
    workspaceId: agent.workspaceId ?? null,
    cwd: agent.cwd ?? null,
    title: agent.title ?? null,
    createdAt: agent.createdAt ?? null,
    updatedAt: agent.updatedAt ?? null,
    lastUserMessageAt: agent.lastUserMessageAt ?? null,
    archivedAt: agent.archivedAt ?? null,
    status: agent.status ?? null,
    ...overrides,
  };
}

function timelinePage(entries) {
  return {
    entries, hasOlder: false, startCursor: null, error: null, gap: false, staleCursor: false,
  };
}

function assistantRow(text, at, seq) {
  return { timestamp: iso(at), seqStart: seq, item: { type: "assistant_message", text } };
}

function userRow(text, at, seq) {
  return { timestamp: iso(at), seqStart: seq, item: { type: "user_message", text } };
}

/**
 * A daemon connection that filters project-less entries out of `agents.list`, exactly like
 * 0.22's server side. Its exact-id timeline read (`agents.ref(id).timeline.refetch`) has no
 * such gate and carries the daemon's own agent snapshot as `agent`, like the real host.
 */
function serverPaseo(entries, timelines = {}) {
  const listCalls = [];
  const timelineReads = [];
  const byId = new Map(entries.map(entry => [entry.agent.id, entry]));
  return {
    listCalls,
    timelineReads,
    agents: {
      async list(options) {
        listCalls.push(options);
        return {
          entries: entries.filter(entry => entry.project !== null),
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref(id) {
        return {
          timeline: {
            async refetch(options) {
              timelineReads.push({ id, options });
              const entry = byId.get(id);
              if (!entry) {
                return { ...timelinePage([]), agent: null, error: `Unknown agent '${id}'` };
              }
              const pages = timelines[id];
              const page = typeof pages === "function" ? pages(options) : pages;
              const base = page ?? timelinePage([]);
              return base.agent !== undefined ? base : { ...base, agent: entry.agent };
            },
          },
        };
      },
    },
  };
}

/**
 * A daemon connection shaped like Paseo 0.23.3's plugin connection: the directory it
 * returns includes project-less entries (`project: null`), while hidden helpers and
 * internal agents stay out of the directory as on the real host.
 */
function newHostPaseo(entries, timelines = {}) {
  const listCalls = [];
  const timelineReads = [];
  const byId = new Map(entries.map(entry => [entry.agent.id, entry]));
  const visible = entries.filter(entry => entry.agent.background !== true && entry.agent.internal !== true);
  return {
    listCalls,
    timelineReads,
    agents: {
      async list(options) {
        listCalls.push(options);
        return {
          entries: visible,
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref(id) {
        return {
          timeline: {
            async refetch(options) {
              timelineReads.push({ id, options });
              const entry = byId.get(id);
              if (!entry) {
                return { ...timelinePage([]), agent: null, error: `Unknown agent '${id}'` };
              }
              const pages = timelines[id];
              const page = typeof pages === "function" ? pages(options) : pages;
              const base = page ?? timelinePage([]);
              return base.agent !== undefined ? base : { ...base, agent: entry.agent };
            },
          },
        };
      },
    },
  };
}

function registerHistory(options = {}) {
  const handlers = new Map();
  const server = { handle(contract, handler) { handlers.set(contract.name, handler); } };
  assert.equal(historyRpc.registerHistoryHandlers(server, { log: () => {}, ...options }), true);
  return handlers;
}

// ---------------------------------------------------------------------------
// Report validation
// ---------------------------------------------------------------------------

test("a report is validated: bad rows dropped, duplicates collapsed, capped at the limit", () => {
  assert.equal(report.normalizeProjectlessAgents(undefined), undefined);
  assert.equal(report.normalizeProjectlessAgents(null), undefined);
  assert.equal(report.normalizeProjectlessAgents("not an array"), undefined);
  assert.equal(report.normalizeProjectlessAgents({ id: "np-1" }), undefined);
  const rows = report.normalizeProjectlessAgents([
    { id: "np-1", title: "first", updatedAt: iso(ANSWER_AT) },
    { title: "missing id" },
    { id: "", title: "empty id" },
    { id: 42 },
    { id: "np-1", title: "duplicate" },
    { id: "np-2", background: "yes" },
    { id: "np-3", sessionId: "s-3" },
  ]);
  assert.deepEqual(rows.map(row => row.id), ["np-1", "np-3"]);
  assert.equal(rows[0].title, "first", "the first duplicate wins");
  assert.equal(rows[1].sessionId, "s-3");
  const many = Array.from({ length: report.PROJECTLESS_REPORT_LIMIT + 25 }, (_, index) => ({ id: `np-${index}` }));
  const capped = report.normalizeProjectlessAgents(many);
  assert.equal(capped.length, report.PROJECTLESS_REPORT_LIMIT);
  assert.equal(capped[0].id, "np-0");
  assert.equal(capped[capped.length - 1].id, `np-${report.PROJECTLESS_REPORT_LIMIT - 1}`);
});

test("every history input accepts the optional report and stays valid without it", () => {
  const row = { id: "np-1", title: "NP talk" };
  const days = contracts.historyDaysInputSchema.parse({ timeZone: "UTC", projectlessAgents: [row, { title: "bad" }] });
  assert.deepEqual(days.projectlessAgents, [{ id: "np-1", title: "NP talk" }]);
  assert.equal(contracts.historyDaysInputSchema.parse({ timeZone: "UTC" }).projectlessAgents, undefined);
  const day = contracts.historyDayInputSchema.parse({ day: DAY, timeZone: "UTC", projectlessAgents: [row] });
  assert.deepEqual(day.projectlessAgents.map(entry => entry.id), ["np-1"]);
  const search = searchRules.historySearchInputSchema.parse({ query: "np", timeZone: "UTC", projectlessAgents: [row] });
  assert.deepEqual(search.projectlessAgents.map(entry => entry.id), ["np-1"]);
  const unanswered = unansweredRules.unansweredQuestionsInputSchema.parse({ fresh: true, projectlessAgents: [row] });
  assert.deepEqual(unanswered.projectlessAgents.map(entry => entry.id), ["np-1"]);
  assert.equal(unansweredRules.unansweredQuestionsInputSchema.parse({ fresh: true }).projectlessAgents, undefined);
});

// ---------------------------------------------------------------------------
// Directory merge
// ---------------------------------------------------------------------------

test("reported agents join the directory; a server entry with the same id wins", async t => {
  const server = agentEntry("server-1", { title: "Server title" });
  const hidden = projectlessEntry();
  const paseo = serverPaseo([server, hidden]);
  const listed = await conversationsModule.listHistoryConversations(paseo, {
    projectlessAgents: [
      reportRow(server.agent, { title: "Reported title" }),
      reportRow(hidden.agent),
      reportRow(hidden.agent, { title: "Duplicate report" }),
    ],
  });
  const ids = listed.conversations.map(entry => entry.id).sort();
  assert.deepEqual(ids, ["np-1", "server-1"]);
  const serverRow = listed.conversations.find(entry => entry.id === "server-1");
  assert.equal(serverRow.title, "Server title", "the server directory wins for its own id");
  assert.equal(serverRow.projectless, undefined);
  const reported = listed.conversations.find(entry => entry.id === "np-1");
  assert.equal(reported.title, "NP talk", "the first duplicate report wins");
  assert.equal(reported.projectless, true);
  assert.equal(reported.sessionId, "s-np");
  assert.equal(reported.workspaceId, "wks_da10ad63ac29baad");
  assert.equal(reported.cwd, "/data/home/qa/home/workspaces/wks_da10ad63ac29baad");
  const without = await conversationsModule.listHistoryConversations(paseo);
  assert.deepEqual(without.conversations.map(entry => entry.id), ["server-1"]);
});

// ---------------------------------------------------------------------------
// Paseo 0.23.3: the plugin directory lists project-less entries itself
// ---------------------------------------------------------------------------

test("a project-less directory entry keeps its mark when a report also names it", async () => {
  const hidden = projectlessEntry();
  const paseo = newHostPaseo([hidden]);
  const listed = await conversationsModule.listHistoryConversations(paseo, {
    projectlessAgents: [reportRow(hidden.agent)],
  });
  assert.deepEqual(listed.conversations.map(row => [row.id, row.projectless]), [["np-1", true]]);
  assert.deepEqual(listed.verifiedProjectless, [], "the directory entry wins and the report is skipped");
  assert.equal(paseo.timelineReads.length, 0, "the listed id is never verified again");
});

test("a project-less directory entry is marked without any report", async () => {
  const hidden = projectlessEntry();
  const paseo = newHostPaseo([hidden]);
  const listed = await conversationsModule.listHistoryConversations(paseo);
  assert.deepEqual(listed.conversations.map(row => [row.id, row.projectless]), [["np-1", true]]);
});

test("only a null project is marked; a project object, missing field and undefined are not", async () => {
  const withProject = agentEntry("agent-1");
  const missingField = { agent: agentEntry("agent-2").agent };
  const undefinedProject = { agent: agentEntry("agent-3").agent, project: undefined };
  const paseo = newHostPaseo([withProject, missingField, undefinedProject]);
  const listed = await conversationsModule.listHistoryConversations(paseo);
  assert.deepEqual(listed.conversations.map(row => row.id).sort(), ["agent-1", "agent-2", "agent-3"]);
  for (const row of listed.conversations) assert.equal(row.projectless, undefined, row.id);
});

test("an old host that hides project-less entries still marks the reported one", async () => {
  const hidden = projectlessEntry();
  const paseo = serverPaseo([hidden]);
  const listed = await conversationsModule.listHistoryConversations(paseo, {
    projectlessAgents: [reportRow(hidden.agent)],
  });
  assert.deepEqual(listed.conversations.map(row => [row.id, row.projectless]), [["np-1", true]]);
});

test("a project-less child or hidden helper never becomes a row", async () => {
  const child = projectlessEntry({
    id: "np-child",
    labels: { [conversationsModule.PARENT_AGENT_ID_LABEL]: "np-1" },
  });
  const helper = projectlessEntry({ id: "np-bg", background: true });
  const internal = projectlessEntry({ id: "np-int", internal: true });
  const paseo = newHostPaseo([child, helper, internal]);
  const listed = await conversationsModule.listHistoryConversations(paseo, {
    projectlessAgents: [{ id: "np-bg" }, { id: "np-int" }],
  });
  assert.deepEqual(listed.conversations, []);
  assert.deepEqual(listed.verifiedProjectless, []);
});

// ---------------------------------------------------------------------------
// history.days / history.day / history.search
// ---------------------------------------------------------------------------

test("history.days and history.day include a reported project-less agent; old clients stay unchanged", async t => {
  const home = createHome(t);
  const root = createHermes(t, [
    ["s-1", [["hello from project agent", ANSWER_AT]]],
    ["s-np", [["np message", ANSWER_AT]]],
  ]);
  const normal = agentEntry("agent-1", { runtimeInfo: { sessionId: "s-1" } });
  const hidden = projectlessEntry();
  const paseo = serverPaseo([normal, hidden]);
  const handlers = registerHistory({ home, root, now: () => NOW });
  const reportInput = { projectlessAgents: [reportRow(hidden.agent)] };

  const daysBefore = await handlers.get("history.days")({ timeZone: "UTC" }, { paseo });
  assert.deepEqual(daysBefore.days, [{ day: DAY, count: 1 }]);
  assert.equal(daysBefore.conversationMonths.some(row => row.agentId === "np-1"), false);
  const daysAfter = await handlers.get("history.days")({ timeZone: "UTC", ...reportInput }, { paseo });
  assert.deepEqual(daysAfter.days, [{ day: DAY, count: 2 }]);
  assert.ok(daysAfter.conversationMonths.some(row => row.agentId === "np-1" && row.title === "NP talk" && row.count === 1));

  const dayBefore = await handlers.get("history.day")({ day: DAY, timeZone: "UTC" }, { paseo });
  assert.deepEqual(dayBefore.rows.map(row => row.agentId), ["agent-1"]);
  const dayAfter = await handlers.get("history.day")({ day: DAY, timeZone: "UTC", ...reportInput }, { paseo });
  assert.ok(dayAfter.rows.some(row => row.agentId === "np-1" && row.text === "np message"));
});

test("history.search finds a reported project-less message; without the report nothing changes", async t => {
  const home = createHome(t);
  const root = createHermes(t, [
    ["s-1", [["hello from project agent", ANSWER_AT]]],
    ["s-np", [["np searchable words", ANSWER_AT]]],
  ]);
  const normal = agentEntry("agent-1", { runtimeInfo: { sessionId: "s-1" } });
  const hidden = projectlessEntry();
  const paseo = serverPaseo([normal, hidden]);
  const handlers = registerHistory({ home, root, now: () => NOW });
  const input = { query: "np searchable", timeZone: "UTC" };

  const before = await handlers.get("history.search")(input, { paseo });
  assert.equal(before.total, 0);
  assert.deepEqual(before.results, []);
  const after = await handlers.get("history.search")({ ...input, projectlessAgents: [reportRow(hidden.agent)] }, { paseo });
  assert.equal(after.total, 1);
  assert.equal(after.results[0].agentId, "np-1");
  assert.equal(after.results[0].title, "NP talk");
  assert.equal(after.results[0].text, "np searchable words");
});

// ---------------------------------------------------------------------------
// history.unanswered
// ---------------------------------------------------------------------------

function unansweredHandler(options) {
  const handlers = new Map();
  const server = { handle(contract, handler) { handlers.set(contract.name, handler); } };
  assert.equal(unansweredServer.registerUnansweredQuestions(server, options), true);
  return handlers.get("history.unanswered");
}

test("history.unanswered lists a waiting question from a reported project-less agent", async t => {
  const home = createHome(t);
  const hidden = projectlessEntry({ lastUserMessageAt: iso(NOW - 2 * 3600_000), updatedAt: iso(NOW - 3600_000) });
  const paseo = serverPaseo([hidden], {
    "np-1": timelinePage([assistantRow(REPLY, NOW - 3600_000, 1)]),
  });
  const handler = unansweredHandler({ now: () => NOW, cache: false, home });

  const before = await handler({}, { paseo });
  assert.deepEqual(before.rows, []);
  const after = await handler({ projectlessAgents: [reportRow(hidden.agent)] }, { paseo });
  assert.deepEqual(after.rows.map(row => [row.agentId, row.title, row.questionCount, row.firstQuestionTitle]), [
    ["np-1", "NP talk", 1, "Which plan?"],
  ]);
  assert.equal(paseo.timelineReads.some(read => read.id === "np-1"), true, "read by exact id");
});

test("a changed report is not hidden by the unanswered answer cache", async t => {
  const home = createHome(t);
  const hidden = projectlessEntry({ lastUserMessageAt: iso(NOW - 2 * 3600_000), updatedAt: iso(NOW - 3600_000) });
  const paseo = serverPaseo([hidden], {
    "np-1": timelinePage([assistantRow(REPLY, NOW - 3600_000, 1)]),
  });
  const handler = unansweredHandler({ now: () => NOW, home });
  const first = await handler({}, { paseo });
  assert.deepEqual(first.rows, []);
  const second = await handler({ projectlessAgents: [reportRow(hidden.agent)] }, { paseo });
  assert.deepEqual(second.rows.map(row => row.agentId), ["np-1"]);
});

// ---------------------------------------------------------------------------
// Decision scan and background archive
// ---------------------------------------------------------------------------

test("decision-scan reads a reported project-less conversation and marks its decision", async t => {
  const hidden = projectlessEntry();
  const timelines = {
    "np-1": timelinePage([
      assistantRow(REPLY, CARD_AT, 1),
      userRow("1A", ANSWER_AT, 2),
    ]),
  };
  const paseo = serverPaseo([hidden], timelines);
  const before = await scanModule.collectDecisions(paseo, { from: CARD_AT - 3600_000, until: ANSWER_AT + 3600_000 });
  assert.equal(before.scanned, 0);
  assert.deepEqual(before.decisions, []);
  const after = await scanModule.collectDecisions(paseo, {
    from: CARD_AT - 3600_000,
    until: ANSWER_AT + 3600_000,
    projectlessAgents: [reportRow(hidden.agent)],
  });
  assert.equal(after.scanned, 1);
  assert.deepEqual(after.decisions.map(row => [row.agentId, row.question, row.letter, row.optionText, row.projectless]), [
    ["np-1", 1, "A", "Basic", true],
  ]);
});

test("background archive stores messages and decisions of a reported project-less agent", async t => {
  const home = createHome(t);
  const hermes = createHermes(t, [["s-np", [["1A", ANSWER_AT]]]]);
  const hidden = projectlessEntry();
  const timelines = {
    "np-1": timelinePage([
      assistantRow(REPLY, CARD_AT, 1),
      userRow("1A", ANSWER_AT, 2),
    ]),
  };
  const paseo = serverPaseo([hidden], timelines);
  const archive = new archiveModule.HistoryArchive({ home });
  const base = { archive, paseo, root: hermes, now: () => NOW, timeZone: "UTC", log: () => {} };

  const before = await background.archiveRecent(base);
  assert.equal(before.skipped, "nothing-active");
  assert.equal(before.messages, 0);
  const historyDir = join(home, "plugin-data", "clear-chat", "history");
  assert.equal(fs.existsSync(join(historyDir, "decisions-2026-12.json")), false);
  assert.equal(fs.existsSync(join(historyDir, "messages-2026-12.json")), false);

  const after = await background.archiveRecent({ ...base, projectless: async () => [reportRow(hidden.agent)] });
  assert.equal(after.skipped, null);
  assert.equal(after.messages, 1);
  assert.equal(after.decisions, 1);
  const decisions = JSON.parse(fs.readFileSync(
    join(home, "plugin-data", "clear-chat", "history", "decisions-2026-12.json"), "utf8",
  ));
  assert.deepEqual(decisions.decisions.map(row => [row.agentId, row.letter, row.optionText, row.projectless]), [
    ["np-1", "A", "Basic", true],
  ]);
});

// ---------------------------------------------------------------------------
// Paseo 0.23.3 end to end: scan, ledger merge and the week bucket
// ---------------------------------------------------------------------------

test("a new-host project-less decision is marked, replaces its unmarked ledger row and joins the no-project bucket", async t => {
  const home = createHome(t);
  const hidden = projectlessEntry();
  const timelines = {
    "np-1": timelinePage([
      { timestamp: iso(CARD_AT), seqStart: 1, item: { type: "assistant_message", text: REPLY, messageId: "card-1" } },
      { timestamp: iso(ANSWER_AT), seqStart: 2, item: { type: "user_message", text: "1A", messageId: "answer-1" } },
    ]),
  };
  const paseo = newHostPaseo([hidden], timelines);
  const window = { from: CARD_AT - 3600_000, until: ANSWER_AT + 3600_000 };

  // The ledger row an unmarked scan wrote before the fix: the same directory entry,
  // read without the project-less mark.
  const oldConversation = conversationsModule.historyConversationFromAgent(hidden.agent, {});
  const oldScan = await scanModule.collectDecisions(paseo, { ...window, conversations: [oldConversation] });
  assert.equal(oldScan.decisions.length, 1);
  assert.equal(oldScan.decisions[0].projectless, undefined);
  const archive = new archiveModule.HistoryArchive({ home });
  await archive.mergeDecisions(oldScan.decisions);
  assert.equal((await archive.readDecisions()).decisions.length, 1);

  const scan = await scanModule.collectDecisions(paseo, window);
  assert.equal(scan.decisions.length, 1);
  assert.equal(scan.decisions[0].projectless, true);
  assert.equal(scan.decisions[0].key, oldScan.decisions[0].key, "the same decision keeps its key");
  await archive.mergeDecisions(scan.decisions);
  const stored = await archive.readDecisions();
  assert.equal(stored.decisions.length, 1, "the rescan replaces the row in place");
  assert.equal(stored.decisions[0].projectless, true);

  const handlers = registerHistory({ home, archive, root: join(home, "hermes"), now: () => NOW });
  const detail = await handlers.get("history.day")({ day: DAY, timeZone: "UTC" }, { paseo });
  assert.equal(detail.decisions.length, 1);
  assert.equal(detail.decisions[0].projectless, true);
  const groups = week.groupDecisionWeek([{ day: DAY, decisions: detail.decisions }], day => day);
  assert.deepEqual(week.countDecisionWeekProjects(groups), [
    { project: week.DECISION_WEEK_NO_PROJECT, count: 1 },
  ]);
});

// ---------------------------------------------------------------------------
// Cache: file, restart, expiry
// ---------------------------------------------------------------------------

test("the latest report is cached in memory and on disk, survives a restart and expires", async t => {
  const home = createHome(t);
  cacheModule.forgetProjectlessReportCache();
  const agent = { id: "np-1", title: "NP talk", updatedAt: iso(ANSWER_AT) };
  const saved = await cacheModule.rememberProjectlessAgents([agent, { id: "np-1", title: "dupe" }], { home, now: () => NOW });
  assert.deepEqual(saved.map(row => row.id), ["np-1"]);
  const file = cacheModule.projectlessReportFile(home);
  assert.equal(file, join(home, "plugin-data", "clear-chat", "projectless-agents.json"));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, "the report cache file is private");
  assert.equal(fs.statSync(join(home, "plugin-data", "clear-chat")).mode & 0o777, 0o700,
    "the plugin data directory is private");
  const body = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual({ version: body.version, savedAt: body.savedAt, ids: body.agents.map(row => row.id) }, {
    version: 1, savedAt: NOW, ids: ["np-1"],
  });
  assert.deepEqual((await cacheModule.cachedProjectlessAgents({ home, now: () => NOW + 1000 })).map(row => row.id), ["np-1"]);

  // A fresh process reads the file the same way.
  cacheModule.forgetProjectlessReportCache();
  assert.deepEqual((await cacheModule.cachedProjectlessAgents({ home, now: () => NOW + 1000 })).map(row => row.id), ["np-1"]);
  // An expired report is treated as no report at all.
  assert.equal(await cacheModule.cachedProjectlessAgents({
    home, now: () => NOW + cacheModule.PROJECTLESS_REPORT_TTL_MS + 1,
  }), undefined);
  cacheModule.forgetProjectlessReportCache();
  assert.equal(await cacheModule.cachedProjectlessAgents({
    home, now: () => NOW + cacheModule.PROJECTLESS_REPORT_TTL_MS + 1,
  }), undefined);

  // An omitted field leaves the cache alone; an explicit empty report clears it.
  await cacheModule.rememberProjectlessAgents([agent], { home, now: () => NOW });
  await cacheModule.rememberProjectlessAgents(undefined, { home, now: () => NOW + 10 });
  assert.deepEqual((await cacheModule.cachedProjectlessAgents({ home, now: () => NOW + 20 })).map(row => row.id), ["np-1"]);
  await cacheModule.rememberProjectlessAgents([], { home, now: () => NOW + 30 });
  assert.deepEqual(await cacheModule.cachedProjectlessAgents({ home, now: () => NOW + 40 }), []);

  // A broken array whose every row is rejected must not wipe the last good report.
  await cacheModule.rememberProjectlessAgents([agent], { home, now: () => NOW + 50 });
  assert.equal(await cacheModule.rememberProjectlessAgents([{ title: "missing id" }, { id: 7 }], { home, now: () => NOW + 60 }), undefined);
  assert.deepEqual((await cacheModule.cachedProjectlessAgents({ home, now: () => NOW + 70 })).map(row => row.id), ["np-1"]);
  // A non-array value is not a report either.
  assert.equal(await cacheModule.rememberProjectlessAgents("bad", { home, now: () => NOW + 80 }), undefined);
  assert.deepEqual((await cacheModule.cachedProjectlessAgents({ home, now: () => NOW + 90 })).map(row => row.id), ["np-1"]);
  cacheModule.forgetProjectlessReportCache();

  // A future savedAt or an unknown version is treated as no report.
  fs.writeFileSync(file, JSON.stringify({ version: 1, savedAt: NOW + 1000, agents: [agent] }));
  assert.equal(await cacheModule.cachedProjectlessAgents({ home, now: () => NOW }), undefined);
  fs.writeFileSync(file, JSON.stringify({ version: 2, savedAt: NOW, agents: [agent] }));
  assert.equal(await cacheModule.cachedProjectlessAgents({ home, now: () => NOW }), undefined);
});

// ---------------------------------------------------------------------------
// Security: a report is only an id hint; the host verifies it
// ---------------------------------------------------------------------------

test("a report cannot bring back an agent the server listed and filtered out", async t => {
  const home = createHome(t);
  const root = createHermes(t, [["s-child", [["child body", ANSWER_AT]]]]);
  const child = agentEntry("child-1", {
    title: "Real child",
    labels: { [conversationsModule.PARENT_AGENT_ID_LABEL]: "parent-1" },
    runtimeInfo: { sessionId: "s-child" },
  });
  const paseo = serverPaseo([child]);
  const handlers = registerHistory({ home, root, now: () => NOW });
  const before = await handlers.get("history.day")({ day: DAY, timeZone: "UTC" }, { paseo });
  assert.deepEqual(before.rows, []);
  const report = {
    day: DAY,
    timeZone: "UTC",
    projectlessAgents: [{ id: "child-1", sessionId: "s-child", title: "Smuggled", cwd: "/etc/passwd" }],
  };
  const after = await handlers.get("history.day")(report, { paseo });
  assert.deepEqual(after.rows, [], "a server-listed child is never adopted from a report");
  const listed = await conversationsModule.listHistoryConversations(paseo, {
    projectlessAgents: [{ id: "child-1", sessionId: "s-child", title: "Smuggled" }],
  });
  assert.deepEqual(listed.conversations, []);
  assert.equal(paseo.timelineReads.some(read => read.id === "child-1"), false,
    "a server-listed id is rejected before any host read");
  cacheModule.forgetProjectlessReportCache();
  assert.equal(await cacheModule.cachedProjectlessAgents({ home, now: () => NOW }), undefined);
});

test("a project-less child reported by the client is filtered by the host's own labels", async t => {
  const home = createHome(t);
  const root = createHermes(t, []);
  const child = projectlessEntry({
    id: "np-child",
    title: "Hidden child",
    labels: { [conversationsModule.PARENT_AGENT_ID_LABEL]: "np-1" },
  });
  const paseo = serverPaseo([child]);
  const handlers = registerHistory({ home, root, now: () => NOW });
  const answer = await handlers.get("history.day")({
    day: DAY,
    timeZone: "UTC",
    projectlessAgents: [{ id: "np-child", parentAgentId: null }],
  }, { paseo });
  assert.deepEqual(answer.rows, []);
  const listed = await conversationsModule.listHistoryConversations(paseo, {
    projectlessAgents: [{ id: "np-child", parentAgentId: null }],
  });
  assert.deepEqual(listed.conversations, []);
  assert.deepEqual(listed.verifiedProjectless, []);
  cacheModule.forgetProjectlessReportCache();
  assert.equal(await cacheModule.cachedProjectlessAgents({ home, now: () => NOW }), undefined);
});

test("a forged report id cannot read an arbitrary Hermes session or enter the cache", async t => {
  const home = createHome(t);
  const root = createHermes(t, [["s-secret", [["SECRET-BODY", ANSWER_AT]]]]);
  const paseo = serverPaseo([agentEntry("agent-1")]);
  const handlers = registerHistory({ home, root, now: () => NOW });
  const answer = await handlers.get("history.day")({
    day: DAY,
    timeZone: "UTC",
    projectlessAgents: [{ id: "not-a-real-agent", sessionId: "s-secret", cwd: "/etc", title: "Forged" }],
  }, { paseo });
  assert.deepEqual(answer.rows, []);
  assert.equal(JSON.stringify(answer).includes("SECRET-BODY"), false);
  assert.equal(paseo.timelineReads.some(read => read.id === "not-a-real-agent"), true,
    "the host exact-id read is what rejects the forged id");
  cacheModule.forgetProjectlessReportCache();
  assert.equal(await cacheModule.cachedProjectlessAgents({ home, now: () => NOW }), undefined);
});

test("a verified project-less agent uses the host's sessionId, cwd and title, not the report's", async t => {
  const home = createHome(t);
  const root = createHermes(t, [
    ["s-secret", [["SECRET-BODY", ANSWER_AT]]],
    ["s-np", [["np real text", ANSWER_AT]]],
  ]);
  const hidden = projectlessEntry();
  const paseo = serverPaseo([hidden]);
  const handlers = registerHistory({ home, root, now: () => NOW });
  const answer = await handlers.get("history.day")({
    day: DAY,
    timeZone: "UTC",
    projectlessAgents: [{ id: "np-1", sessionId: "s-secret", cwd: "/etc/passwd", title: "Forged title" }],
  }, { paseo });
  assert.deepEqual(answer.rows.map(row => [row.agentId, row.text]), [["np-1", "np real text"]]);
  assert.equal(JSON.stringify(answer).includes("SECRET-BODY"), false);
  const cached = await cacheModule.cachedProjectlessAgents({ home, now: () => NOW });
  assert.deepEqual(cached.map(row => [row.id, row.sessionId, row.cwd, row.title]), [
    ["np-1", "s-np", hidden.agent.cwd, "NP talk"],
  ]);
  cacheModule.forgetProjectlessReportCache();
});

test("without a host sessionId the verified agent never falls back to a reported one", async t => {
  const home = createHome(t);
  const root = createHermes(t, [["s-secret", [["SECRET-BODY", ANSWER_AT]]]]);
  const hidden = projectlessEntry({ runtimeInfo: {} });
  const paseo = serverPaseo([hidden]);
  const handlers = registerHistory({ home, root, now: () => NOW });
  const answer = await handlers.get("history.day")({
    day: DAY,
    timeZone: "UTC",
    projectlessAgents: [{ id: "np-1", sessionId: "s-secret" }],
  }, { paseo });
  assert.deepEqual(answer.rows, []);
  assert.equal(JSON.stringify(answer).includes("SECRET-BODY"), false);
  const cached = await cacheModule.cachedProjectlessAgents({ home, now: () => NOW });
  assert.deepEqual(cached.map(row => [row.id, row.sessionId]), [["np-1", null]]);
  cacheModule.forgetProjectlessReportCache();
});

// ---------------------------------------------------------------------------
// Week view project label
// ---------------------------------------------------------------------------

test("a project-less decision is its own week bucket and never the cwd's last segment", async () => {
  assert.equal(
    week.decisionWeekProject({ project: "/data/home/qa/home/workspaces/wks_da10ad63ac29baad", projectRoot: null, projectless: true }),
    week.DECISION_WEEK_NO_PROJECT,
  );
  assert.notEqual(week.decisionWeekProject({ project: "/x/wks_da10ad63ac29baad", projectless: true }), "wks_da10ad63ac29baad");
  assert.equal(week.decisionWeekProject({ project: "/Users/dev/code/clear-chat", projectRoot: null }), "clear-chat");
  const decision = (overrides = {}) => ({
    at: ANSWER_AT, agentId: "np-1", title: "NP talk", question: 1, questionTitle: "Which plan?",
    letter: "A", optionText: "Basic", note: null, source: "card", unmatched: false, text: "1A",
    project: "/data/home/qa/home/workspaces/wks_da10ad63ac29baad", ...overrides,
  });
  const groups = week.groupDecisionWeek([{
    day: DAY,
    decisions: [
      decision({ projectless: true }),
      decision({ agentId: "agent-1", project: "/Users/dev/code/clear-chat" }),
    ],
  }], day => day);
  const counts = week.countDecisionWeekProjects(groups);
  assert.deepEqual(
    Object.fromEntries(counts.map(entry => [entry.project, entry.count])),
    { [week.DECISION_WEEK_NO_PROJECT]: 1, "clear-chat": 1 },
  );
  const noProjectGroup = week.filterDecisionWeek(groups, week.DECISION_WEEK_NO_PROJECT)
    .flatMap(day => day.conversations);
  assert.equal(noProjectGroup.length, 1);
  assert.equal(week.decisionWeekGroupProject(noProjectGroup[0]), week.DECISION_WEEK_NO_PROJECT);

  const locales = Object.fromEntries(["zh-CN", "en", "ja"].map(locale => [locale, require(`../client/locales/${locale}.json`)]));
  assert.equal(locales["zh-CN"].myMessages.decisions.projectNone, "无项目");
  assert.equal(locales.en.myMessages.decisions.projectNone, "No project");
  assert.equal(locales.ja.myMessages.decisions.projectNone, "プロジェクトなし");
});

// ---------------------------------------------------------------------------
// Client: report from the app connection, attached by the history source
// ---------------------------------------------------------------------------

test("the client builds a report only from project-less entries of its app directory", async () => {
  const hidden = projectlessEntry();
  const archived = projectlessEntry({ id: "np-2", title: "Archived NP", archivedAt: iso(NOW - 1000), runtimeInfo: { sessionId: null } });
  const directory = {
    async list() {
      return {
        entries: [
          agentEntry("agent-1"),
          hidden,
          archived,
          { agent: hidden.agent, project: { projectKey: "p" } },
          { agent: { id: "no-project-field" }, project: undefined },
        ],
        pageInfo: { hasMore: false, nextCursor: null },
      };
    },
  };
  const rows = await clientReport.readProjectlessReport(directory);
  assert.deepEqual(rows.map(row => row.id), ["np-1", "np-2"]);
  assert.equal(rows[0].sessionId, "s-np");
  assert.equal(rows[0].cwd, "/data/home/qa/home/workspaces/wks_da10ad63ac29baad");
  assert.equal(rows[0].workspaceId, "wks_da10ad63ac29baad");
  assert.equal(rows[1].archivedAt, iso(NOW - 1000));
  assert.equal(await clientReport.readProjectlessReport(null), undefined);
  assert.equal(await clientReport.readProjectlessReport({}), undefined);
  assert.equal(await clientReport.readProjectlessReport({ list: async () => { throw new Error("no host"); } }), undefined);
});

test("the client reporter reuses its directory read briefly and does not cache failures", async () => {
  let calls = 0;
  let fail = false;
  const directory = {
    async list() {
      calls += 1;
      if (fail) throw new Error("busy");
      return { entries: [projectlessEntry()], pageInfo: { hasMore: false, nextCursor: null } };
    },
  };
  let clock = 1000;
  const reporter = clientReport.createProjectlessReporter(directory, { maxAgeMs: 5000, now: () => clock });
  assert.deepEqual((await reporter()).map(row => row.id), ["np-1"]);
  clock += 1000;
  assert.deepEqual((await reporter()).map(row => row.id), ["np-1"]);
  assert.equal(calls, 1, "a second read inside the window reuses the first");
  clock += 5000;
  await reporter();
  assert.equal(calls, 2);
  fail = true;
  clock += 6000;
  assert.equal(await reporter(), undefined);
  fail = false;
  assert.deepEqual((await reporter()).map(row => row.id), ["np-1"], "a failed read is retried");
  assert.equal(calls, 4);
});

test("the history source attaches the report to every call and omits it without one", async () => {
  const calls = [];
  const daysOutput = {
    days: [], firstDay: null, lastDay: null, fastConversations: 0, slowConversationIds: [],
    skippedDatabases: [], directoryPartial: false, fromCache: 0, readMs: 0,
  };
  const dayOutput = { rows: [], directoryPartial: false, fromCache: 0 };
  const searchOutput = { total: 0, results: [], truncated: false, unreadableMonths: [], archiveError: false };
  const unansweredOutput = { rows: [], unchecked: [], checkedConversations: [], directoryPartial: false, unsupported: false };
  const callsImpl = {
    days: async input => { calls.push(["days", input]); return daysOutput; },
    day: async input => { calls.push(["day", input]); return dayOutput; },
    search: async input => { calls.push(["search", input]); return searchOutput; },
    unanswered: async input => { calls.push(["unanswered", input]); return unansweredOutput; },
  };
  const reportRows = [{ id: "np-1", title: "NP talk" }];
  const source = sourceModule.createHistorySource({ ...callsImpl, projectless: async () => reportRows }, "UTC");
  assert.equal((await source.days()).status, "ready");
  assert.equal((await source.day(DAY)).status, "ready");
  assert.equal((await source.search("np")).status, "ready");
  assert.equal((await source.unanswered({ fresh: true })).status, "ready");
  assert.deepEqual(calls.map(([name]) => name), ["days", "day", "search", "unanswered"]);
  for (const [, input] of calls) assert.deepEqual(input.projectlessAgents, reportRows);

  const plainCalls = [];
  const plain = sourceModule.createHistorySource({
    days: async input => { plainCalls.push(input); return daysOutput; },
    day: async input => { plainCalls.push(input); return dayOutput; },
  }, "UTC");
  assert.equal((await plain.days()).status, "ready");
  assert.equal("projectlessAgents" in plainCalls[0], false, "no reporter keeps the old input exactly");

  const failedCalls = [];
  const failed = sourceModule.createHistorySource({
    days: async input => { failedCalls.push(input); return daysOutput; },
    day: async input => { failedCalls.push(input); return dayOutput; },
    projectless: async () => undefined,
  }, "UTC");
  assert.equal((await failed.days()).status, "ready");
  assert.equal("projectlessAgents" in failedCalls[0], false, "an unreadable directory omits the field");
});

// ---------------------------------------------------------------------------
// Review round 2: verify budget, and hidden agents must not be adopted
// ---------------------------------------------------------------------------

test("a reported hidden agent is dropped and its Hermes body is never read", async t => {
  const home = createHome(t);
  const root = createHermes(t, [
    ["s-bg", [["BG-BODY", ANSWER_AT]]],
    ["s-int", [["INT-BODY", ANSWER_AT]]],
    ["s-np", [["np real text", ANSWER_AT]]],
  ]);
  const bg = projectlessEntry({
    id: "bg-1", title: "Helper", background: true, runtimeInfo: { sessionId: "s-bg" },
  });
  const internal = projectlessEntry({
    id: "int-1", title: "Internal", internal: true, runtimeInfo: { sessionId: "s-int" },
  });
  const kept = projectlessEntry();
  const paseo = serverPaseo([bg, internal, kept]);
  const handlers = registerHistory({ home, root, now: () => NOW });
  cacheModule.forgetProjectlessReportCache();
  await handlers.get("history.day")({
    day: DAY, timeZone: "UTC", projectlessAgents: [reportRow(kept.agent)],
  }, { paseo });
  const answer = await handlers.get("history.day")({
    day: DAY,
    timeZone: "UTC",
    projectlessAgents: [
      { id: "bg-1", sessionId: "s-secret", title: "Forged" },
      { id: "int-1", sessionId: "s-secret", title: "Forged" },
    ],
  }, { paseo });
  assert.deepEqual(answer.rows, []);
  const body = JSON.stringify(answer);
  assert.equal(body.includes("BG-BODY"), false);
  assert.equal(body.includes("INT-BODY"), false);
  const listed = await conversationsModule.listHistoryConversations(paseo, {
    projectlessAgents: [{ id: "bg-1" }, { id: "int-1" }],
  });
  assert.deepEqual(listed.conversations, []);
  assert.deepEqual(listed.verifiedProjectless, []);
  const cached = await cacheModule.cachedProjectlessAgents({ home, now: () => NOW }) ?? [];
  assert.deepEqual(cached.map(row => row.id), ["np-1"], "hidden rejects must not wipe a good cached id");
  cacheModule.forgetProjectlessReportCache();
});

test("one history call verifies at most the cap, one row at a time, and stays bounded", { timeout: 20_000 }, async t => {
  cacheModule.forgetProjectlessReportCache();
  const home = createHome(t);
  const root = createHermes(t, []);
  const reads = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const paseo = {
    agents: {
      async list() {
        return { entries: [], pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref(id) {
        return {
          timeline: {
            async refetch(options) {
              inFlight += 1;
              maxInFlight = Math.max(maxInFlight, inFlight);
              reads.push({ id, options });
              await new Promise(resolve => setTimeout(resolve, 30));
              inFlight -= 1;
              return { entries: [], error: `Unknown agent '${id}'`, agent: null };
            },
          },
        };
      },
    },
  };
  const handlers = registerHistory({ home, root, now: () => NOW });
  const started = Date.now();
  const answer = await handlers.get("history.day")({
    day: DAY,
    timeZone: "UTC",
    projectlessAgents: Array.from({ length: 500 }, (_, index) => ({ id: `bulk-${index}` })),
  }, { paseo });
  const elapsed = Date.now() - started;
  assert.equal(answer.rows.length, 0);
  assert.equal(verifyModule.PROJECTLESS_VERIFY_LIMIT, 50);
  assert.ok(reads.length > 1);
  assert.ok(reads.length <= verifyModule.PROJECTLESS_VERIFY_LIMIT, `reads ${reads.length}`);
  assert.ok(reads.length < 500);
  for (const read of reads) assert.equal(read.options && read.options.limit, 1);
  assert.ok(maxInFlight > 1, "verification has to run more than one read at a time");
  assert.ok(maxInFlight <= verifyModule.PROJECTLESS_VERIFY_CONCURRENCY);
  assert.ok(elapsed < 8_000, `elapsed ${elapsed}ms`);
  cacheModule.forgetProjectlessReportCache();
});

test("unanswered verifies each reported id once even though it lists two directories", async t => {
  const home = createHome(t);
  const hidden = projectlessEntry({
    lastUserMessageAt: iso(NOW - 2 * 3600_000),
    updatedAt: iso(NOW - 3600_000),
  });
  const paseo = serverPaseo([hidden], {
    "np-1": timelinePage([assistantRow(REPLY, NOW - 3600_000, 1)]),
  });
  const handler = unansweredHandler({
    now: () => NOW,
    cache: false,
    home,
    agentPlacements: new Map(),
  });
  cacheModule.forgetProjectlessReportCache();
  const answer = await handler({ projectlessAgents: [reportRow(hidden.agent)] }, { paseo });
  assert.deepEqual(answer.rows.map(row => row.agentId), ["np-1"]);
  const verifyReads = paseo.timelineReads.filter(read => read.options && read.options.limit === 1);
  assert.equal(verifyReads.length, 1);
  cacheModule.forgetProjectlessReportCache();
});

test("a verified id is not refetched again inside the short cache window", async () => {
  const hidden = projectlessEntry();
  const paseo = serverPaseo([hidden]);
  await conversationsModule.listHistoryConversations(paseo, {
    projectlessAgents: [reportRow(hidden.agent)],
  });
  const first = paseo.timelineReads.length;
  assert.equal(first, 1);
  await conversationsModule.listHistoryConversations(paseo, {
    projectlessAgents: [reportRow(hidden.agent)],
  });
  assert.equal(paseo.timelineReads.length, first);
});

test("a failed re-check drops that cached id and does not wipe the others", async t => {
  const home = createHome(t);
  const root = createHermes(t, [["s-np", [["np real text", ANSWER_AT]]]]);
  const kept = projectlessEntry();
  const gone = projectlessEntry({
    id: "np-gone", title: "Gone", runtimeInfo: { sessionId: "s-gone" },
  });
  const handlers = registerHistory({ home, root, now: () => NOW });
  cacheModule.forgetProjectlessReportCache();
  await handlers.get("history.day")({
    day: DAY,
    timeZone: "UTC",
    projectlessAgents: [reportRow(kept.agent), reportRow(gone.agent)],
  }, { paseo: serverPaseo([kept, gone]) });
  assert.deepEqual(
    (await cacheModule.cachedProjectlessAgents({ home, now: () => NOW })).map(row => row.id).sort(),
    ["np-1", "np-gone"],
  );
  // The host has deleted np-gone. This call reports only that id, so a full replace
  // would not run; the rejection itself has to take the stale row out.
  await handlers.get("history.day")({
    day: DAY,
    timeZone: "UTC",
    projectlessAgents: [{ id: "np-gone" }],
  }, { paseo: serverPaseo([kept]) });
  assert.deepEqual(
    (await cacheModule.cachedProjectlessAgents({ home, now: () => NOW })).map(row => row.id),
    ["np-1"],
  );
  cacheModule.forgetProjectlessReportCache();
});

test("verification snapshots are reused for a minute and then read again", async () => {
  let clock = 5_000_000;
  const reads = [];
  const paseo = {
    agents: {
      ref(id) {
        return {
          timeline: {
            async refetch(options) {
              reads.push(options);
              return {
                error: null,
                agent: { id, title: "T", labels: {}, runtimeInfo: { sessionId: "s" } },
              };
            },
          },
        };
      },
    },
  };
  const now = () => clock;
  const report = [{ id: "ttl-agent" }];
  const first = await verifyModule.verifyProjectlessAgents(paseo, report, { now });
  assert.equal(first.rows.length, 1);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].limit, 1);
  clock += 1_000;
  await verifyModule.verifyProjectlessAgents(paseo, report, { now });
  assert.equal(reads.length, 1, "inside the minute the same id is not read again");
  clock += verifyModule.PROJECTLESS_VERIFY_CACHE_MS;
  await verifyModule.verifyProjectlessAgents(paseo, report, { now });
  assert.equal(reads.length, 2);
});

test("one hung host read times out and a late snapshot is not cached", { timeout: 8_000 }, async () => {
  const pending = [];
  const reads = [];
  const paseo = {
    agents: {
      ref() {
        return {
          timeline: {
            refetch(options) {
              reads.push(options);
              return new Promise(resolve => pending.push(resolve));
            },
          },
        };
      },
    },
  };
  const started = Date.now();
  const row = await verifyModule.verifyProjectlessAgent(paseo, "hang");
  const elapsed = Date.now() - started;
  assert.equal(row, null);
  assert.ok(elapsed < verifyModule.PROJECTLESS_VERIFY_TIMEOUT_MS + 1_500, `elapsed ${elapsed}ms`);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].limit, 1);
  pending[0]({
    error: null,
    agent: { id: "hang", title: "Late", labels: {}, runtimeInfo: { sessionId: "s-late" } },
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  const again = await verifyModule.verifyProjectlessAgent(paseo, "hang");
  assert.equal(again, null);
  assert.equal(reads.length, 2, "a snapshot that arrives after the timeout must not satisfy the next check");
});
