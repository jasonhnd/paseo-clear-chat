const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { dirname, join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const contracts = tsModules.load(join(repositoryRoot, "shared/history-rpc.ts"));
const conversationsModule = tsModules.load(join(repositoryRoot, "server/history-conversations.ts"));
const rpcModule = tsModules.load(join(repositoryRoot, "server/history-rpc.ts"));
const sourceModule = tsModules.load(join(repositoryRoot, "client/history-source.ts"));

function createHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-paseo-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Paseo home must live outside the repository");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function agentEntry(overrides = {}) {
  return {
    agent: {
      id: "agent-a",
      provider: "hermes",
      updatedAt: "2026-11-20T03:00:00.000Z",
      lastUserMessageAt: "2026-11-20T03:00:00.000Z",
      labels: {},
      runtimeInfo: { sessionId: "s1" },
      ...overrides,
    },
    project: {},
  };
}

function fakePaseo(pages) {
  const calls = [];
  return {
    calls,
    agents: {
      async list(options) {
        calls.push(options);
        const cursor = options.page?.cursor;
        const index = typeof cursor === "string" ? Number(cursor.replace(/^c/, "")) : 0;
        return pages[index];
      },
    },
  };
}

function createRoot(t) {
  const root = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-history-rpc-"));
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
  `).run("s1", "user", "a message from the person", Date.UTC(2026, 10, 20, 3, 0, 0) / 1000, 1, 0, null);
  db.close();
  return hermes;
}

test("the history contracts name both methods and reject malformed input", () => {
  assert.equal(contracts.historyDaysRpc.name, "history.days");
  assert.equal(contracts.historyDayRpc.name, "history.day");
  assert.equal(contracts.historyDaysInputSchema.safeParse({ timeZone: "Asia/Tokyo" }).success, true);
  assert.equal(contracts.historyDaysInputSchema.safeParse({ timeZone: "" }).success, false);
  assert.equal(contracts.historyDaysInputSchema.safeParse({}).success, false);
  assert.equal(contracts.historyDayInputSchema.safeParse({ day: "2026-11-20", timeZone: "UTC" }).success, true);
  assert.equal(contracts.historyDayInputSchema.safeParse({ day: "2026-1-2", timeZone: "UTC" }).success, false);
  assert.equal(contracts.historyDayInputSchema.safeParse({ day: "2026-11-20" }).success, false);
});

test("the history result contracts carry the fields the calendar needs", () => {
  const snapshot = {
    days: [{ day: "2026-11-20", count: 2 }],
    firstDay: "2026-11-20",
    lastDay: "2026-11-20",
    fastConversations: 1,
    slowConversationIds: ["agent-b"],
    skippedDatabases: ["profiles/work/state.db"],
    directoryPartial: false,
    fromCache: 0,
    readMs: 7,
  };
  assert.equal(contracts.historyDaysResultSchema.safeParse(snapshot).success, true);
  assert.equal(contracts.historyDaysResultSchema.safeParse({ ...snapshot, days: [{ day: "2026-11-20", count: -1 }] }).success, false);
  assert.equal(contracts.historyDaysResultSchema.safeParse({ ...snapshot, firstDay: "20 November" }).success, false);
  assert.equal(contracts.historyDaysResultSchema.safeParse({ ...snapshot, directoryPartial: "no" }).success, false);
  const { directoryPartial: _ignored, ...withoutPartial } = snapshot;
  assert.equal(contracts.historyDaysResultSchema.safeParse(withoutPartial).success, false,
    "directoryPartial is part of the contract, not an optional extra");
  const { fromCache: _alsoIgnored, ...withoutFromCache } = snapshot;
  assert.equal(contracts.historyDaysResultSchema.safeParse(withoutFromCache).success, false,
    "fromCache is part of the contract, not an optional extra");
  assert.equal(contracts.historyDayResultSchema.safeParse({
    rows: [{ agentId: "agent-a", at: Date.UTC(2026, 10, 20, 3, 0, 0), text: "hello" }],
    directoryPartial: true,
    fromCache: 2,
  }).success, true);
  assert.equal(contracts.historyDayResultSchema.safeParse({ rows: [{ agentId: "agent-a", at: 1 }] }).success, false);
  assert.equal(contracts.historyDayResultSchema.safeParse({ rows: [], directoryPartial: null }).success, false);
  assert.equal(contracts.historyDayResultSchema.safeParse({ rows: [], directoryPartial: false }).success, false);
});

test("the conversation list walks every page, keeps archived agents and skips child agents", async () => {
  const pages = [
    {
      entries: [
        agentEntry(),
        agentEntry({ id: "agent-child", labels: { [conversationsModule.PARENT_AGENT_ID_LABEL]: "agent-a" } }),
      ],
      pageInfo: { hasMore: true, nextCursor: "c1" },
    },
    {
      entries: [agentEntry({ id: "agent-archived", archivedAt: "2026-01-01T00:00:00.000Z", runtimeInfo: { sessionId: null } })],
      pageInfo: { hasMore: false, nextCursor: null },
    },
  ];
  const paseo = fakePaseo(pages);
  const { conversations, directoryPartial } = await conversationsModule.listHistoryConversations(paseo);
  assert.deepEqual(conversations.map(entry => entry.id), ["agent-a", "agent-archived"]);
  assert.deepEqual(conversations.map(entry => entry.sessionId), ["s1", null]);
  assert.equal(directoryPartial, false);
  assert.equal(paseo.calls.length, 2);
  assert.deepEqual(paseo.calls[0].filter, { includeArchived: true });
  assert.equal(paseo.calls[0].page.limit, 200);
  assert.equal(paseo.calls[1].page.cursor, "c1");
});

test("a page limit reached with more pages left marks the directory partial", async () => {
  const calls = [];
  const paseo = {
    agents: {
      async list(options) {
        calls.push(options);
        const cursor = options.page?.cursor;
        const index = typeof cursor === "string" ? Number(cursor.replace(/^c/, "")) : 0;
        return {
          entries: [agentEntry({ id: `agent-${index}` })],
          pageInfo: { hasMore: true, nextCursor: `c${index + 1}` },
        };
      },
    },
  };
  const { conversations, directoryPartial } = await conversationsModule.listHistoryConversations(paseo);
  assert.equal(directoryPartial, true);
  assert.equal(conversations.length, 50);
  assert.equal(calls.length, 50);
});

test("a repeated agent id is listed once", async () => {
  const pages = [
    { entries: [agentEntry(), agentEntry({ id: "agent-b" })], pageInfo: { hasMore: true, nextCursor: "c1" } },
    { entries: [agentEntry(), agentEntry({ id: "agent-c" })], pageInfo: { hasMore: false, nextCursor: null } },
  ];
  const { conversations, directoryPartial } = await conversationsModule.listHistoryConversations(fakePaseo(pages));
  assert.deepEqual(conversations.map(entry => entry.id), ["agent-a", "agent-b", "agent-c"]);
  assert.equal(directoryPartial, false);
});

test("a repeated or missing cursor rejects instead of returning half a directory", async () => {
  const repeated = [
    { entries: [agentEntry()], pageInfo: { hasMore: true, nextCursor: "c1" } },
    { entries: [agentEntry()], pageInfo: { hasMore: true, nextCursor: "c1" } },
  ];
  await assert.rejects(conversationsModule.listHistoryConversations(fakePaseo(repeated)),
    /Conversation directory returned an invalid cursor/);
  const missing = [{ entries: [agentEntry()], pageInfo: { hasMore: true, nextCursor: null } }];
  await assert.rejects(conversationsModule.listHistoryConversations(fakePaseo(missing)),
    /Conversation directory returned an invalid cursor/);
});

test("the most recent activity stamps a conversation, falling back to updatedAt", async () => {
  const pages = [{
    entries: [
      agentEntry({ id: "agent-last", lastUserMessageAt: "2026-11-21T00:00:00.000Z" }),
      agentEntry({ id: "agent-updated", lastUserMessageAt: null, updatedAt: "2026-11-22T00:00:00.000Z" }),
      agentEntry({ id: "agent-unknown", lastUserMessageAt: null, updatedAt: "not a date" }),
    ],
    pageInfo: { hasMore: false, nextCursor: null },
  }];
  const { conversations } = await conversationsModule.listHistoryConversations(fakePaseo(pages));
  assert.deepEqual(conversations.map(entry => [entry.id, entry.lastActiveAt]), [
    ["agent-last", Date.parse("2026-11-21T00:00:00.000Z")],
    ["agent-updated", Date.parse("2026-11-22T00:00:00.000Z")],
    ["agent-unknown", 0],
  ]);
});

test("registering on a host without an RPC surface is a no-op, not a startup failure", () => {
  assert.equal(rpcModule.registerHistoryHandlers({}), false);
  assert.equal(rpcModule.registerHistoryHandlers(null), false);
  assert.equal(rpcModule.registerHistoryHandlers({ handle: 42 }), false);
  // An older host can expose `handle` for its own contracts and refuse these.
  assert.equal(rpcModule.registerHistoryHandlers({
    handle() { throw new Error("removed RPC"); },
  }), false);
});

test("a host that refuses the second contract leaves no half-working client surface", async t => {
  const handlers = new Map();
  let calls = 0;
  const server = {
    handle(contract, handler) {
      calls += 1;
      if (calls === 2) throw new Error("removed RPC");
      handlers.set(contract.name, handler);
    },
  };
  assert.equal(rpcModule.registerHistoryHandlers(server, { home: createHome(t) }), false);
  assert.deepEqual([...handlers.keys()], ["history.days"]);
  // The one contract the host accepted must not serve a half surface.
  const paseo = { agents: { list: async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null } }) } };
  await assert.rejects(handlers.get("history.days")({ timeZone: "UTC" }, { paseo }),
    /Clear Chat history reader is unavailable/);
  // The client asks for both calls or neither; one function alone is unsupported.
  const source = sourceModule.createHistorySource({ days: async () => ({}) });
  assert.deepEqual(await source.days(), { status: "unsupported" });
  assert.deepEqual(await source.day("2026-11-20"), { status: "unsupported" });
});

test("the handlers answer days and one day from the real reader against a temporary root", async t => {
  const hermes = createRoot(t);
  const handlers = new Map();
  const server = { handle(contract, handler) { handlers.set(contract.name, handler); } };
  const home = createHome(t);
  assert.equal(rpcModule.registerHistoryHandlers(server, { root: hermes, home }), true);
  assert.deepEqual([...handlers.keys()].sort(), ["decisions.for-agent", "decisions.recall", "history.day", "history.days", "history.search", "history.unanswered"]);

  const paseo = fakePaseo([{
    entries: [
      agentEntry(),
      // A child agent can share its parent's session; it must not add a second count.
      agentEntry({ id: "agent-child", labels: { [conversationsModule.PARENT_AGENT_ID_LABEL]: "agent-a" } }),
    ],
    pageInfo: { hasMore: false, nextCursor: null },
  }]);
  const days = await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo });
  assert.deepEqual(days.days, [{ day: "2026-11-20", count: 1 }]);
  assert.equal(days.fastConversations, 1);
  assert.deepEqual(days.slowConversationIds, []);
  assert.deepEqual(days.skippedDatabases, []);
  assert.equal(days.directoryPartial, false);
  assert.equal(days.fromCache, 0);

  const detail = await handlers.get("history.day")({ day: "2026-11-20", timeZone: "Asia/Tokyo" }, { paseo });
  assert.deepEqual(detail.rows.map(row => [row.agentId, row.text]), [["agent-a", "a message from the person"]]);
  assert.equal(detail.directoryPartial, false);
  assert.equal(detail.fromCache, 0);
});

test("a count-only archive record is named so the client can drop the timeline's copy", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const directory = join(home, "plugin-data", "clear-chat", "history");
  fs.mkdirSync(directory, { recursive: true });
  // 2026-11-20 01:00 in Tokyo; the day already counts it, but the record has no text to list.
  const countedAt = Date.UTC(2026, 10, 19, 16, 0, 0);
  fs.writeFileSync(join(directory, "messages-2026-11.json"), JSON.stringify({
    version: 2,
    messages: [{ key: "c0ffee0000000000", sessionId: "session-gone", agentId: "agent-a", at: countedAt }],
  }));
  const handlers = new Map();
  rpcModule.registerHistoryHandlers(
    { handle(contract, handler) { handlers.set(contract.name, handler); } },
    { root: hermes, home },
  );
  const paseo = fakePaseo([{ entries: [agentEntry()], pageInfo: { hasMore: false, nextCursor: null } }]);
  const days = await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo });
  assert.deepEqual(days.days, [{ day: "2026-11-20", count: 2 }]);
  const detail = await handlers.get("history.day")({ day: "2026-11-20", timeZone: "Asia/Tokyo" }, { paseo });
  assert.deepEqual(detail.rows.map(row => row.text), ["a message from the person"],
    "a record without text is not a row");
  assert.deepEqual(detail.counted, [{ agentId: "agent-a", at: countedAt }],
    "the day names the message it counted without listing");
});

test("a day answer reads only the UTC shards its own day can touch", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const directory = join(home, "plugin-data", "clear-chat", "history");
  fs.mkdirSync(directory, { recursive: true });
  const countedAt = Date.UTC(2026, 10, 19, 16, 0, 0); // 2026-11-20 01:00 in Tokyo
  fs.writeFileSync(join(directory, "messages-2026-11.json"), JSON.stringify({
    version: 2,
    messages: [{ key: "c0ffee0000000000", sessionId: "session-gone", agentId: "agent-a", at: countedAt }],
  }));
  // A shard no local day in November can reach. It is unreadable, and reading it would make
  // the whole day answer report a cache error; a scoped read never opens it.
  fs.writeFileSync(join(directory, "messages-2025-01.json"), "{ this is not json");
  const handlers = new Map();
  rpcModule.registerHistoryHandlers(
    { handle(contract, handler) { handlers.set(contract.name, handler); } },
    { root: hermes, home },
  );
  const paseo = fakePaseo([{ entries: [agentEntry()], pageInfo: { hasMore: false, nextCursor: null } }]);
  const detail = await handlers.get("history.day")({ day: "2026-11-20", timeZone: "Asia/Tokyo" }, { paseo });
  assert.equal(detail.cacheError, undefined, "the day did not read the unreachable shard");
  assert.deepEqual(detail.counted, [{ agentId: "agent-a", at: countedAt }]);
  assert.deepEqual(detail.rows.map(row => row.text), ["a message from the person"]);

  // A day whose local midnight falls in the previous UTC month reads both shards it can touch.
  const tokyo = await handlers.get("history.day")({ day: "2026-12-01", timeZone: "Asia/Tokyo" }, { paseo });
  assert.equal(tokyo.cacheError, undefined);
  assert.deepEqual(tokyo.rows, [], "the December day has nothing on it");
});

test("a day wholly inside one UTC month does not open its neighbour's shard", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const directory = join(home, "plugin-data", "clear-chat", "history");
  fs.mkdirSync(directory, { recursive: true });
  const marchAt = Date.UTC(2026, 2, 31, 12, 0, 0); // 2026-03-31 noon UTC
  fs.writeFileSync(join(directory, "messages-2026-03.json"), JSON.stringify({
    version: 2,
    messages: [{ key: "c0ffee0000000000", sessionId: "session-gone", agentId: "agent-a", at: marchAt, text: "march text" }],
  }));
  // The April shard is damaged. A 31 March day in UTC never reaches it, so its text must come
  // back; the old fixed window opened it and dropped the March row with it.
  fs.writeFileSync(join(directory, "messages-2026-04.json"), "{ this is not json");
  const handlers = new Map();
  rpcModule.registerHistoryHandlers(
    { handle(contract, handler) { handlers.set(contract.name, handler); } },
    { root: hermes, home },
  );
  const paseo = fakePaseo([{ entries: [agentEntry()], pageInfo: { hasMore: false, nextCursor: null } }]);
  const detail = await handlers.get("history.day")({ day: "2026-03-31", timeZone: "UTC" }, { paseo });
  assert.deepEqual(detail.rows.map(row => row.text), ["march text"]);
  assert.equal(detail.cacheError, undefined, "the April shard was not opened for a March day");
});

test("a failed neighbouring shard keeps the readable shard's text and marks the day", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const directory = join(home, "plugin-data", "clear-chat", "history");
  fs.mkdirSync(directory, { recursive: true });
  // 2026-04-01 in Tokyo runs from 31 March 15:00Z to 1 April 15:00Z, so the local day really
  // does touch both shards. March is readable and April is damaged.
  const marchAt = Date.UTC(2026, 2, 31, 16, 0, 0); // 2026-04-01 01:00 in Tokyo
  fs.writeFileSync(join(directory, "messages-2026-03.json"), JSON.stringify({
    version: 2,
    messages: [{ key: "c0ffee0000000000", sessionId: "session-gone", agentId: "agent-a", at: marchAt, text: "march text" }],
  }));
  fs.writeFileSync(join(directory, "messages-2026-04.json"), "{ this is not json");
  const handlers = new Map();
  rpcModule.registerHistoryHandlers(
    { handle(contract, handler) { handlers.set(contract.name, handler); } },
    { root: hermes, home },
  );
  const paseo = fakePaseo([{ entries: [agentEntry()], pageInfo: { hasMore: false, nextCursor: null } }]);
  const detail = await handlers.get("history.day")({ day: "2026-04-01", timeZone: "Asia/Tokyo" }, { paseo });
  assert.deepEqual(detail.rows.map(row => row.text), ["march text"],
    "a damaged neighbouring shard does not take the readable shard's text with it");
  assert.equal(detail.cacheError, true, "the day is still marked as possibly incomplete");
});

test("the local day bounds follow the zone, including a daylight-saving day", () => {
  const reader = tsModules.load(join(repositoryRoot, "server/history-reader.ts"));
  const tokyo = reader.zoneDayBounds("2026-12-01", "Asia/Tokyo");
  assert.equal(tokyo.from, Date.UTC(2026, 10, 30, 15, 0, 0));
  assert.equal(tokyo.until, Date.UTC(2026, 11, 1, 15, 0, 0));
  const spring = reader.zoneDayBounds("2026-03-08", "America/New_York");
  assert.equal(spring.from, Date.UTC(2026, 2, 8, 5, 0, 0));
  assert.equal(spring.until - spring.from, 23 * 60 * 60 * 1000, "the spring day is 23 hours long");
  const autumn = reader.zoneDayBounds("2026-11-01", "America/New_York");
  assert.equal(autumn.from, Date.UTC(2026, 10, 1, 4, 0, 0));
  assert.equal(autumn.until - autumn.from, 25 * 60 * 60 * 1000, "the autumn day is 25 hours long");
});

test("a valid shard envelope with a bad record is a failed shard, not a complete answer", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const directory = join(home, "plugin-data", "clear-chat", "history");
  fs.mkdirSync(directory, { recursive: true });
  const marchAt = Date.UTC(2026, 2, 31, 16, 0, 0); // 2026-04-01 01:00 in Tokyo
  fs.writeFileSync(join(directory, "messages-2026-03.json"), JSON.stringify({
    version: 2,
    messages: [{ key: "c0ffee0000000000", sessionId: "session-gone", agentId: "agent-a", at: marchAt, text: "march text" }],
  }));
  // The envelope parses and names itself version 2, but one record has no usable instant.
  fs.writeFileSync(join(directory, "messages-2026-04.json"), JSON.stringify({
    version: 2,
    messages: [{ key: "bad0000000000000", sessionId: "session-gone", agentId: "agent-a", at: "not an instant" }],
  }));
  const handlers = new Map();
  rpcModule.registerHistoryHandlers(
    { handle(contract, handler) { handlers.set(contract.name, handler); } },
    { root: hermes, home },
  );
  const paseo = fakePaseo([{ entries: [agentEntry()], pageInfo: { hasMore: false, nextCursor: null } }]);
  const detail = await handlers.get("history.day")({ day: "2026-04-01", timeZone: "Asia/Tokyo" }, { paseo });
  assert.deepEqual(detail.rows.map(row => row.text), ["march text"],
    "the readable shard's text is kept");
  assert.equal(detail.cacheError, true, "a shard with a bad record is not a complete answer");
});

test("a finite instant no date can hold is a defective record, not a failed day", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const directory = join(home, "plugin-data", "clear-chat", "history");
  fs.mkdirSync(directory, { recursive: true });
  const marchAt = Date.UTC(2026, 2, 31, 16, 0, 0); // 2026-04-01 01:00 in Tokyo
  fs.writeFileSync(join(directory, "messages-2026-03.json"), JSON.stringify({
    version: 2,
    messages: [{ key: "c0ffee0000000000", sessionId: "session-gone", agentId: "agent-a", at: marchAt, text: "march text" }],
  }));
  // 1e20 passes Number.isFinite, but `new Date(1e20)` is an invalid date and formatting the
  // local day throws RangeError, which used to fail the whole answer. The record is skipped
  // like any other defective one; the good record beside it and the neighbour shard stay.
  fs.writeFileSync(join(directory, "messages-2026-04.json"), JSON.stringify({
    version: 2,
    messages: [
      { key: "bad0000000000000", sessionId: "session-gone", agentId: "agent-a", at: 1e20, text: "out of range" },
      { key: "beef000000000000", sessionId: "session-gone", agentId: "agent-b", at: Date.UTC(2026, 3, 1, 3, 0, 0), text: "april text" },
    ],
  }));
  const handlers = new Map();
  rpcModule.registerHistoryHandlers(
    { handle(contract, handler) { handlers.set(contract.name, handler); } },
    { root: hermes, home },
  );
  const paseo = fakePaseo([{ entries: [agentEntry()], pageInfo: { hasMore: false, nextCursor: null } }]);
  const detail = await handlers.get("history.day")({ day: "2026-04-01", timeZone: "Asia/Tokyo" }, { paseo });
  assert.deepEqual(detail.rows.map(row => row.text), ["april text", "march text"],
    "the records that can be dated keep their text");
  assert.equal(detail.cacheError, true, "the day is still marked as possibly incomplete");
});

test("a shard that vanishes after the listing is reported, not read as empty", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const directory = join(home, "plugin-data", "clear-chat", "history");
  fs.mkdirSync(directory, { recursive: true });
  const marchAt = Date.UTC(2026, 2, 31, 16, 0, 0);
  fs.writeFileSync(join(directory, "messages-2026-03.json"), JSON.stringify({
    version: 2,
    messages: [{ key: "c0ffee0000000000", sessionId: "session-gone", agentId: "agent-a", at: marchAt, text: "march text" }],
  }));
  const handlers = new Map();
  rpcModule.registerHistoryHandlers(
    { handle(contract, handler) { handlers.set(contract.name, handler); } },
    {
      root: hermes,
      home,
      // The April shard is listed, then gone before it can be read: a read that promises the
      // whole day cannot call that an empty shard.
      files: {
        readdir: async path => [
          ...await fs.promises.readdir(path, { withFileTypes: true }),
          { name: "messages-2026-04.json", isFile: () => true, isDirectory: () => false },
        ],
      },
    },
  );
  const paseo = fakePaseo([{ entries: [agentEntry()], pageInfo: { hasMore: false, nextCursor: null } }]);
  const detail = await handlers.get("history.day")({ day: "2026-04-01", timeZone: "Asia/Tokyo" }, { paseo });
  assert.deepEqual(detail.rows.map(row => row.text), ["march text"]);
  assert.equal(detail.cacheError, true, "a shard that vanished after the listing is a failed shard");
});

test("a local day that does not exist opens no archive shard", async t => {
  const hermes = createRoot(t);
  const home = createHome(t);
  const directory = join(home, "plugin-data", "clear-chat", "history");
  fs.mkdirSync(directory, { recursive: true });
  // Samoa skipped 30 December 2011, and the shape-valid 2026-13-01 is not a date. Both would
  // have opened a shard that cannot hold anything for them; a damaged shard then marked a day
  // that has nothing on it.
  fs.writeFileSync(join(directory, "messages-2011-12.json"), "{ this is not json");
  fs.writeFileSync(join(directory, "messages-1969-12.json"), "{ this is not json");
  const handlers = new Map();
  rpcModule.registerHistoryHandlers(
    { handle(contract, handler) { handlers.set(contract.name, handler); } },
    { root: hermes, home },
  );
  const paseo = fakePaseo([{ entries: [agentEntry()], pageInfo: { hasMore: false, nextCursor: null } }]);
  const skipped = await handlers.get("history.day")({ day: "2011-12-30", timeZone: "Pacific/Apia" }, { paseo });
  assert.deepEqual(skipped.rows, []);
  assert.equal(skipped.cacheError, undefined, "the skipped day opened no shard");
  const malformed = await handlers.get("history.day")({ day: "2026-13-01", timeZone: "UTC" }, { paseo });
  assert.deepEqual(malformed.rows, []);
  assert.equal(malformed.cacheError, undefined, "a shape-valid day that is not a date opened no shard");
});

test("a partial directory reaches both RPC results", async t => {
  const hermes = createRoot(t);
  const handlers = new Map();
  rpcModule.registerHistoryHandlers(
    { handle(contract, handler) { handlers.set(contract.name, handler); } },
    { root: hermes, home: createHome(t) },
  );
  const paseo = {
    agents: {
      async list(options) {
        const cursor = options.page?.cursor;
        const index = typeof cursor === "string" ? Number(cursor.replace(/^c/, "")) : 0;
        return {
          entries: index === 0 ? [agentEntry()] : [],
          pageInfo: { hasMore: true, nextCursor: `c${index + 1}` },
        };
      },
    },
  };
  const days = await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo });
  assert.equal(days.directoryPartial, true);
  assert.deepEqual(days.days, [{ day: "2026-11-20", count: 1 }]);
  const detail = await handlers.get("history.day")({ day: "2026-11-20", timeZone: "Asia/Tokyo" }, { paseo });
  assert.equal(detail.directoryPartial, true);
  assert.equal(detail.rows.length, 1);
});

test("a failing conversation list rejects the call so the client can show an error", async t => {
  const hermes = createRoot(t);
  const handlers = new Map();
  rpcModule.registerHistoryHandlers(
    { handle(contract, handler) { handlers.set(contract.name, handler); } },
    { root: hermes, home: createHome(t) },
  );
  const paseo = { agents: { list: async () => { throw new Error("directory unavailable"); } } };
  await assert.rejects(handlers.get("history.days")({ timeZone: "UTC" }, { paseo }), /directory unavailable/);
});

test("the client reports unsupported when the host has no RPC surface", async () => {
  const source = sourceModule.createHistorySource(null, "Asia/Tokyo");
  assert.deepEqual(await source.days(), { status: "unsupported" });
  assert.deepEqual(await source.day("2026-11-20"), { status: "unsupported" });
  const partial = sourceModule.createHistorySource({ days: async () => ({}) }, "Asia/Tokyo");
  assert.deepEqual(await partial.days(), { status: "unsupported" });
  assert.deepEqual(await partial.day("2026-11-20"), { status: "unsupported" });
});

test("the client separates an explicit unknown-method code from a failed call", async () => {
  const snapshot = {
    days: [], firstDay: null, lastDay: null, fastConversations: 0,
    slowConversationIds: [], skippedDatabases: [], directoryPartial: false, fromCache: 0, readMs: 1,
  };
  const unavailable = Object.assign(new Error("no such method"), { code: "METHOD_NOT_FOUND" });
  const missing = sourceModule.createHistorySource({
    days: async () => { throw unavailable; },
    day: async () => snapshot,
  });
  assert.deepEqual(await missing.days(), { status: "unsupported" });

  // Text that merely says "not supported" is a failed read, not a missing surface.
  const textOnly = sourceModule.createHistorySource({
    days: async () => { throw new Error("Plugin RPC method history.days is not supported"); },
    day: async () => ({ rows: [], directoryPartial: false, fromCache: 0 }),
  });
  assert.deepEqual(await textOnly.days(), { status: "error" });
  const handlerError = Object.assign(new Error("Request failed: read error"), { code: "handler_error" });
  const failed = sourceModule.createHistorySource({
    days: async () => { throw handlerError; },
    day: async () => ({ rows: [], directoryPartial: false, fromCache: 0 }),
  });
  assert.deepEqual(await failed.days(), { status: "error" });
});

test("the client rejects an answer that does not match the contract", async () => {
  const source = sourceModule.createHistorySource({
    days: async () => ({ days: "not an array" }),
    day: async () => ({ rows: [{ agentId: "agent-a" }] }),
  });
  assert.deepEqual(await source.days(), { status: "error" });
  assert.deepEqual(await source.day("2026-11-20"), { status: "error" });
});

test("the client returns the parsed snapshot and sends the source's zone with every call", async () => {
  const seen = [];
  const snapshot = {
    days: [{ day: "2026-11-20", count: 2 }],
    firstDay: "2026-11-20",
    lastDay: "2026-11-20",
    fastConversations: 1,
    slowConversationIds: [],
    skippedDatabases: [],
    directoryPartial: false,
    fromCache: 0,
    readMs: 4,
  };
  const source = sourceModule.createHistorySource({
    days: async input => { seen.push(["days", input]); return snapshot; },
    day: async input => { seen.push(["day", input]); return { rows: [], directoryPartial: false, fromCache: 0 }; },
  }, "America/New_York");
  assert.deepEqual(await source.days(), { status: "ready", snapshot });
  assert.deepEqual(await source.day("2026-11-20"), { status: "ready", snapshot: { rows: [], directoryPartial: false, fromCache: 0 } });
  assert.deepEqual(seen, [
    ["days", { timeZone: "America/New_York" }],
    ["day", { day: "2026-11-20", timeZone: "America/New_York" }],
  ]);
  assert.equal(source.timeZone, "America/New_York");
});

test("the client falls back to a usable zone and reads only explicit unknown-method codes", () => {
  assert.match(sourceModule.createHistorySource(null).timeZone, /\S/);
  assert.equal(sourceModule.isUnsupportedMethod(Object.assign(new Error("x"), { code: "METHOD_NOT_FOUND" })), true);
  assert.equal(sourceModule.isUnsupportedMethod(Object.assign(new Error("x"), { code: "PLUGIN_RPC_METHOD_NOT_FOUND" })), true);
  assert.equal(sourceModule.isUnsupportedMethod(new Error("unknown method history.days")), false);
  assert.equal(sourceModule.isUnsupportedMethod(Object.assign(new Error("x"), { code: "handler_error" })), false);
  assert.equal(sourceModule.isUnsupportedMethod(null), false);
});

function countSqliteOpens(t) {
  const original = process.getBuiltinModule;
  let opens = 0;
  process.getBuiltinModule = id => {
    const mod = original.call(process, id);
    if (id !== "node:sqlite" || mod === undefined) return mod;
    return new Proxy(mod, {
      get(target, prop, receiver) {
        if (prop === "DatabaseSync") {
          return function CountingDatabaseSync(...args) {
            opens += 1;
            return new mod.DatabaseSync(...args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  };
  t.after(() => { process.getBuiltinModule = original; });
  return () => opens;
}

function onePagePaseo() {
  return fakePaseo([{ entries: [agentEntry()], pageInfo: { hasMore: false, nextCursor: null } }]);
}

test("two history.days calls arriving together with the same input share one database read", async t => {
  const hermes = createRoot(t);
  const handlers = new Map();
  rpcModule.registerHistoryHandlers({ handle(contract, handler) { handlers.set(contract.name, handler); } }, {
    root: hermes, home: createHome(t),
  });
  const opens = countSqliteOpens(t);
  const days = handlers.get("history.days");
  const [first, second] = await Promise.all([
    days({ timeZone: "Asia/Tokyo" }, { paseo: onePagePaseo() }),
    days({ timeZone: "Asia/Tokyo" }, { paseo: onePagePaseo() }),
  ]);
  assert.deepEqual(first.days, [{ day: "2026-11-20", count: 1 }]);
  assert.deepEqual(second.days, first.days);
  assert.equal(first.fastConversations, 1);
  assert.equal(second.fastConversations, 1);
  assert.equal(opens(), 1, "the whole-database read must run once for the pair");
  // history.day is never merged into the share.
  const detail = await handlers.get("history.day")({ day: "2026-11-20", timeZone: "Asia/Tokyo" }, { paseo: onePagePaseo() });
  assert.deepEqual(detail.rows.map(row => row.text), ["a message from the person"]);
  assert.equal(opens(), 2);
});

test("history.days reads again for a different input and for a later call", async t => {
  const hermes = createRoot(t);
  const handlers = new Map();
  rpcModule.registerHistoryHandlers({ handle(contract, handler) { handlers.set(contract.name, handler); } }, {
    root: hermes, home: createHome(t),
  });
  const opens = countSqliteOpens(t);
  const days = handlers.get("history.days");
  const [tokyo, shared, utc] = await Promise.all([
    days({ timeZone: "Asia/Tokyo" }, { paseo: onePagePaseo() }),
    days({ timeZone: "Asia/Tokyo" }, { paseo: onePagePaseo() }),
    days({ timeZone: "UTC" }, { paseo: onePagePaseo() }),
  ]);
  assert.deepEqual(tokyo.days, shared.days);
  assert.deepEqual(utc.days, [{ day: "2026-11-20", count: 1 }]);
  assert.equal(opens(), 2, "the two Tokyo calls share; the UTC call reads for itself");
  const later = await days({ timeZone: "Asia/Tokyo" }, { paseo: onePagePaseo() });
  assert.deepEqual(later.days, tokyo.days);
  assert.equal(opens(), 3, "a finished snapshot is not kept as a cache");
});

test("the read share reuses only reads that started after a call arrived, and drops failures", () => {
  const share = rpcModule.createHistoryReadShare();
  const first = share.arrive();
  const second = share.arrive();
  let loads = 0;
  assert.throws(() => share.read(first, "k", () => { loads += 1; throw new Error("boom"); }), /boom/);
  const own = share.read(second, "k", () => { loads += 1; return { messages: [] }; });
  assert.deepEqual(own, { messages: [] });
  assert.equal(loads, 2, "a failed load is not shared: the next caller loads for itself");

  const waiting = share.arrive();
  const reader = share.arrive();
  const older = share.read(reader, "k", () => { loads += 1; return { messages: [1] }; });
  assert.deepEqual(older, { messages: [1] });
  // A call arriving after that read started must not reuse it even while another caller waits.
  const late = share.arrive();
  const fresh = share.read(late, "k", () => { loads += 1; return { messages: [2] }; });
  assert.deepEqual(fresh, { messages: [2] });
  assert.equal(loads, 4);
  assert.deepEqual(share.read(waiting, "k", () => { loads += 100; return { messages: [3] }; }),
    { messages: [2] }, "the waiting caller takes the fresher read");
  assert.equal(loads, 4);
  // With nobody waiting the last snapshot is gone: the next caller reads.
  const after = share.arrive();
  assert.deepEqual(share.read(after, "k", () => { loads += 1; return { messages: [4] }; }), { messages: [4] });
  assert.equal(loads, 5);
  share.release(after);
});
