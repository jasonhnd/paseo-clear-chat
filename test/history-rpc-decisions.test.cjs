const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { dirname, join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const rpcModule = tsModules.load(join(repositoryRoot, "server/history-rpc.ts"));
const backfillModule = tsModules.load(join(repositoryRoot, "server/decision-backfill.ts"));
const archiveModule = tsModules.load(join(repositoryRoot, "server/history-archive.ts"));

const REPLY = [
  "**1）Which plan?**",
  "A. Basic",
  "B. Pro",
  "",
  "Reply with 1A.",
].join("\n");

const ANSWER_AT = Date.UTC(2026, 11, 1, 3, 30); // 2026-12-01 12:30 in Tokyo
const CARD_AT = Date.UTC(2026, 11, 1, 3, 0);
const NOW = Date.UTC(2026, 11, 1, 11, 0); // 2026-12-01 20:00 in Tokyo

function createHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-rpc-decisions-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Paseo home must live outside the repository");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function createRoot(t) {
  const root = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-rpc-hermes-"));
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
  db.prepare(`
    INSERT INTO messages (session_id, role, content, timestamp, active, compacted, display_metadata)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run("s1", "user", "1A", ANSWER_AT / 1000, 1, 0, null);
  db.close();
  return hermes;
}

function agentEntry() {
  return {
    agent: {
      id: "agent-a",
      provider: "hermes",
      title: "Plan talk",
      updatedAt: new Date(ANSWER_AT).toISOString(),
      lastUserMessageAt: new Date(ANSWER_AT).toISOString(),
      labels: {},
      runtimeInfo: { sessionId: "s1" },
    },
    project: {},
  };
}

function timelineEntry(type, text, at, seq) {
  return {
    timestamp: new Date(at).toISOString(),
    seqStart: seq,
    item: type === "user" ? { type: "user_message", text, messageId: `m-${seq}` } : { type: "assistant_message", text, messageId: `m-${seq}` },
  };
}

function fakePaseo(clientMessageId) {
  const user = timelineEntry("user", "1A", ANSWER_AT, 2);
  if (clientMessageId) user.item.clientMessageId = clientMessageId;
  return {
    agents: {
      async list() {
        return { entries: [agentEntry()], pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref(id) {
        return {
          timeline: {
            async refetch() {
              return {
                entries: [
                  timelineEntry("assistant", REPLY, CARD_AT, 1),
                  user,
                ],
                hasOlder: false,
                startCursor: null,
                error: null,
                gap: false,
                staleCursor: false,
              };
            },
          },
        };
      },
    },
  };
}

/** Every file under the archive directory with its bytes hashed, to prove a call wrote nothing. */
function directorySnapshot(home) {
  const directory = join(home, "plugin-data", "clear-chat", "history");
  if (!fs.existsSync(directory)) return null;
  return Object.fromEntries(fs.readdirSync(directory).sort().map(name => {
    const path = join(directory, name);
    const stat = fs.statSync(path);
    return [name, stat.isFile() ? createHash("sha256").update(fs.readFileSync(path)).digest("hex") : "dir"];
  }));
}

function register(t, home, hermes, files) {
  const handlers = new Map();
  const archive = new archiveModule.HistoryArchive({ home, files });
  const registered = rpcModule.registerHistoryHandlers(
    { handle(contract, handler) { handlers.set(contract.name, handler); } },
    { root: hermes, home, archive, now: () => NOW, log: () => {} },
  );
  assert.equal(registered, true);
  return handlers;
}

test("the days RPC records today's decisions and reports them per day", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const handlers = register(t, home, hermes);
  const days = await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });
  assert.deepEqual(days.decisionDays, [{ day: "2026-12-01", count: 1 }]);
  assert.deepEqual(days.days, [{ day: "2026-12-01", count: 1 }], "the message counts are unchanged");

  const detail = await handlers.get("history.day")({ day: "2026-12-01", timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });
  assert.equal(detail.decisions.length, 1);
  assert.deepEqual({
    question: detail.decisions[0].question,
    questionTitle: detail.decisions[0].questionTitle,
    letter: detail.decisions[0].letter,
    optionText: detail.decisions[0].optionText,
    title: detail.decisions[0].title,
    source: detail.decisions[0].source,
    unmatched: detail.decisions[0].unmatched,
  }, {
    question: 1,
    questionTitle: "Which plan?",
    letter: "A",
    optionText: "Basic",
    title: "Plan talk",
    source: "card",
    unmatched: false,
  });
  assert.deepEqual(detail.rows.map(row => row.text), ["1A"], "the message rows are unchanged");
});

test("the day RPC writes nothing at all", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const handlers = register(t, home, hermes);
  await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });
  const before = directorySnapshot(home);
  assert.ok(before && Object.keys(before).some(name => name.startsWith("decisions-")),
    "the days call stored the decision");
  const mtimes = Object.keys(before).map(name => fs.statSync(join(home, "plugin-data", "clear-chat", "history", name)).mtimeMs);
  const detail = await handlers.get("history.day")({ day: "2026-11-30", timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });
  assert.deepEqual(detail.decisions, [], "a day with no decision answers an empty list");
  const after = directorySnapshot(home);
  assert.deepEqual(after, before, "the day call left every file byte-identical");
  assert.deepEqual(
    Object.keys(after).map(name => fs.statSync(join(home, "plugin-data", "clear-chat", "history", name)).mtimeMs),
    mtimes,
  );
});

test("day and search reads distinguish card sends from identically shaped typed text", async t => {
  const home = createHome(t);
  const handlers = register(t, home, createRoot(t));
  const day = { day: "2026-12-01", timeZone: "Asia/Tokyo" };
  const refresh = paseo => handlers.get("history.days")({ timeZone: day.timeZone }, { paseo });
  const detail = paseo => handlers.get("history.day")(day, { paseo });
  const search = paseo => handlers.get("history.search")({ query: "1A", timeZone: day.timeZone }, { paseo });
  const plain = fakePaseo();
  const sent = fakePaseo(`clear-chat-answer:${CARD_AT}:send-id`);

  await refresh(plain);
  const unmarked = (await detail(plain)).decisions[0];
  assert.equal(unmarked.source, "card", "the old parser still recognizes the layout");
  assert.equal(unmarked.cardSent, undefined);
  assert.equal((await search(plain)).results[0].cardAnswer, undefined);

  await refresh(sent);
  const marked = (await detail(sent)).decisions[0];
  assert.equal(marked.cardSent, true);
  const found = await search(sent);
  assert.equal(found.total, 1);
  assert.equal(found.results[0].kind, "message");
  assert.equal(found.results[0].text, "1A");
  assert.equal(found.results[0].cardAnswer, true);

  await refresh(plain);
  const decisions = (await detail(plain)).decisions;
  assert.equal(decisions.length, 1, "the client send ID is not a new ledger key");
  assert.equal(decisions[0].cardSent, true, "a projection that omits the client ID does not erase known provenance");
});

test("two page opens of the same exchange store one decision", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const handlers = register(t, home, hermes);
  await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });
  await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });
  const file = join(home, "plugin-data", "clear-chat", "history", "decisions-2026-12.json");
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(stored.decisions.length, 1);
  const days = await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });
  assert.deepEqual(days.decisionDays, [{ day: "2026-12-01", count: 1 }]);
});

test("the days answer names the past the sweep still covers", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const handlers = register(t, home, hermes);
  const first = await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });
  assert.deepEqual(first.decisionBackfill, { fromDay: "2026-11-01", pendingThroughDay: "2026-11-29" },
    "nothing has been swept yet, so the last day before yesterday is still open");

  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [{ id: "agent-a", sessionId: "s1", title: "Plan talk", lastActiveAt: ANSWER_AT }];
  const run = await backfillModule.runDecisionBackfill({
    archive, paseo: fakePaseo(), conversations, now: NOW, timeZone: "Asia/Tokyo", log: () => {},
  });
  assert.equal(run.complete, true);
  const second = await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });
  assert.deepEqual(second.decisionBackfill, { fromDay: "2026-11-01", pendingThroughDay: null },
    "a finished sweep leaves no pending day");
});

test("a shard that cannot be read costs its own months, not every decision mark", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const directory = join(home, "plugin-data", "clear-chat", "history");
  fs.mkdirSync(directory, { recursive: true });
  const november = Date.UTC(2026, 10, 20, 3, 30); // 2026-11-20 12:30 in Tokyo
  const record = {
    key: archiveModule.decisionKey("agent-a", "m-nov", november, 1),
    agentId: "agent-a", title: "Plan talk", at: november, messageId: "m-nov",
    question: 1, questionTitle: "Which plan?", letter: "A", optionText: "Basic",
    note: null, source: "card", unmatched: false, text: "1A",
  };
  fs.writeFileSync(join(directory, "decisions-2026-11.json"), JSON.stringify({ version: 1, decisions: [record] }));
  fs.writeFileSync(join(directory, "decisions-2026-12.json"), JSON.stringify({ version: 1, decisions: [] }));
  const handlers = register(t, home, hermes, {
    readFile: async path => {
      if (path.endsWith("decisions-2026-12.json")) {
        throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      }
      return fs.promises.readFile(path, "utf8");
    },
  });
  const days = await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });
  assert.deepEqual(days.decisionDays, [{ day: "2026-11-20", count: 1 }],
    "the readable month keeps its mark");
  assert.equal(days.decisionPartial, true, "the answer says the picture may be short");
});

test("a conversation whose timeline cannot be read marks the decisions as partial", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const handlers = register(t, home, hermes);
  const paseo = fakePaseo();
  paseo.agents.ref = () => ({ timeline: { async refetch() { throw new Error("timeline down"); } } });
  const days = await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo });
  assert.equal(days.decisionPartial, true);
  assert.deepEqual(days.days, [{ day: "2026-12-01", count: 1 }], "the message counts still answer");
});

test("a slow host page cannot hold a page open past the budget", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const handlers = register(t, home, hermes);
  const paseo = fakePaseo();
  paseo.agents.ref = () => ({
    timeline: {
      async refetch() {
        await new Promise(resolve => setTimeout(resolve, 3000));
        return { entries: [], hasOlder: false, startCursor: null, error: null, gap: false, staleCursor: false };
      },
    },
  });
  const started = Date.now();
  const days = await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1800, `the days answer returned in ${elapsed}ms with a 1500ms budget`);
  assert.equal(days.decisionPartial, true, "a timed-out read is reported, not hidden");
});

test("a host without a timeline keeps answering, with no decision marks", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const handlers = register(t, home, hermes);
  const paseo = { agents: { list: async () => ({ entries: [agentEntry()], pageInfo: { hasMore: false, nextCursor: null } }) } };
  const days = await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo });
  assert.deepEqual(days.decisionDays, []);
  assert.deepEqual(days.days, [{ day: "2026-12-01", count: 1 }]);
  const detail = await handlers.get("history.day")({ day: "2026-12-01", timeZone: "Asia/Tokyo" }, { paseo });
  assert.deepEqual(detail.decisions, []);
  assert.deepEqual(detail.rows.map(row => row.text), ["1A"]);
});

test("a conversation whose timeline fails does not fail the days RPC", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const handlers = register(t, home, hermes);
  const paseo = fakePaseo();
  paseo.agents.ref = () => ({ timeline: { async refetch() { throw new Error("timeline down"); } } });
  const days = await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo });
  assert.deepEqual(days.decisionDays, []);
  assert.deepEqual(days.days, [{ day: "2026-12-01", count: 1 }], "the message counts still answer");
});
