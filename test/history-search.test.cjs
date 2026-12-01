const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { dirname, join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const contracts = tsModules.load(join(repositoryRoot, "shared/history-search.ts"));
const rpcModule = tsModules.load(join(repositoryRoot, "server/history-rpc.ts"));

function createHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-search-home-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Paseo home must live outside the repository");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function archiveDirectory(home) {
  return join(home, "plugin-data", "clear-chat", "history");
}

function writeMonth(home, month, messages) {
  const directory = archiveDirectory(home);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(join(directory, `messages-${month}.json`), JSON.stringify({ version: 2, messages }));
}

function writeDecisions(home, month, decisions) {
  const directory = archiveDirectory(home);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(join(directory, `decisions-${month}.json`), JSON.stringify({ version: 1, decisions }));
}

function decisionRecord(overrides = {}) {
  return {
    key: "d000000000000001",
    agentId: "agent-a",
    at: Date.UTC(2026, 2, 10, 3, 0, 0),
    messageId: null,
    title: "Deploy log",
    question: 1,
    questionTitle: "Choose the deployment plan",
    letter: "B",
    optionText: "Roll out on Friday",
    note: null,
    source: "card",
    unmatched: false,
    text: "1B",
    ...overrides,
  };
}

function agentEntry(overrides = {}) {
  return {
    agent: {
      id: "agent-a",
      provider: "hermes",
      updatedAt: "2026-03-20T03:00:00.000Z",
      lastUserMessageAt: "2026-03-20T03:00:00.000Z",
      labels: {},
      runtimeInfo: { sessionId: "s1" },
      ...overrides,
    },
    project: {},
  };
}

function fakePaseo(pages, timelines = new Map(), failing = new Set()) {
  return {
    agents: {
      async list(options) {
        const cursor = options.page?.cursor;
        const index = typeof cursor === "string" ? Number(cursor.replace(/^c/, "")) : 0;
        return pages[index];
      },
      ref(id) {
        let reads = 0;
        return {
          timeline: {
            async refetch() {
              if (failing.has(id)) throw new Error("timeline unavailable");
              const script = timelines.get(id) ?? [{ entries: [], hasOlder: false }];
              const page = script[Math.min(reads, script.length - 1)];
              reads += 1;
              return {
                entries: page.entries ?? [],
                hasOlder: page.hasOlder ?? false,
                error: null,
                gap: false,
                staleCursor: false,
                startCursor: page.startCursor ?? null,
              };
            },
          },
        };
      },
    },
  };
}

function createRoot(t, rows = [{ sessionId: "s1", text: "a message from the person", at: Date.UTC(2026, 2, 20, 3, 0, 0) }]) {
  const root = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-search-root-"));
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
  const sessions = new Set(rows.map(row => row.sessionId));
  for (const session of sessions) db.prepare("INSERT INTO sessions (id) VALUES (?)").run(session);
  const insert = db.prepare(`
    INSERT INTO messages (session_id, role, content, timestamp, active, compacted, display_metadata)
    VALUES (?, 'user', ?, ?, 1, 0, null)
  `);
  for (const row of rows) insert.run(row.sessionId, row.text, row.at / 1000);
  db.close();
  return hermes;
}

function register(t, options) {
  const handlers = new Map();
  const server = { handle(contract, handler) { handlers.set(contract.name, handler); } };
  assert.equal(rpcModule.registerHistoryHandlers(server, options), true);
  t.after(() => handlers.clear());
  return handlers;
}

function directoryPage(entries = [agentEntry()]) {
  return {
    entries,
    pageInfo: { hasMore: false, nextCursor: null },
  };
}

async function search(handlers, query, timeZone = "UTC", paseo = fakePaseo([directoryPage()])) {
  return handlers.get("history.search")({ query, timeZone }, { paseo });
}

test("the search contract names the method and rejects malformed input", () => {
  assert.equal(contracts.historySearchRpc.name, "history.search");
  assert.equal(contracts.historySearchInputSchema.safeParse({ query: "hello", timeZone: "UTC" }).success, true);
  assert.equal(contracts.historySearchInputSchema.safeParse({ query: "", timeZone: "UTC" }).success, false);
  assert.equal(contracts.historySearchInputSchema.safeParse({ query: "hello" }).success, false);
  assert.equal(contracts.historySearchResultSchema.safeParse({
    total: 0, results: [], truncated: false, unreadableMonths: [], archiveError: false,
    timelinePartial: false, countOnlyMonths: [], decisionBackfillPending: false, matchMs: 1,
  }).success, true);
  assert.equal(contracts.SEARCH_RESULT_LIMIT, 200);
  assert.equal(contracts.SEARCH_MIN_CHARS, 2);
  assert.equal(contracts.SEARCH_DEBOUNCE_MS, 250);
});

test("matching is a literal substring, case-folded and NFKC-folded, in every script", () => {
  const messages = [
    { agentId: "a", at: 5, text: "Hello WORLD from the plan" },
    { agentId: "a", at: 4, text: "今日の発言ログを確認した" },
    { agentId: "a", at: 3, text: "今天我说话很多" },
    { agentId: "a", at: 2, text: "Ｆｕｌｌ　Ｗｉｄｔｈ ＡＢＣ１２３" },
    { agentId: "a", at: 1, text: "version 1.2 (note) x.*y" },
    { agentId: "a", at: 0, text: "the ﬁle is here" },
  ];
  const titles = new Map([["a", "Log"]]);
  const find = query => contracts.searchHistoryRecords(messages, [], titles, query);

  assert.equal(find("world").total, 1, "case is ignored");
  assert.equal(find("発言").total, 1, "Japanese is a substring match");
  assert.equal(find("说话").total, 1, "Chinese is a substring match");
  assert.equal(find("abc123").total, 1, "full-width letters and digits fold to ASCII");
  assert.equal(find("full width").total, 1, "the full-width space folds to a space");

  const dot = find("1.2");
  assert.equal(dot.total, 1, "a dot is a character, not a wildcard");
  assert.equal(dot.results[0].snippet.slice(dot.results[0].matchStart, dot.results[0].matchStart + dot.results[0].matchLength), "1.2");
  assert.equal(find("(note)").total, 1, "parentheses are literal");
  assert.equal(find(".*").total, 1, "a regex-looking query only matches itself");
  assert.equal(find("x.*y").total, 1);

  const ligature = find("file");
  assert.equal(ligature.total, 1, "NFKC folds the ligature");
  const hit = ligature.results[0];
  assert.equal(hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength), "ﬁle",
    "the highlight points at the original characters, not the folded expansion");
});

test("the answer is newest first and a hit carries a snippet with the match inside it", () => {
  const messages = [
    { agentId: "a", at: 10, text: "older needle here" },
    { agentId: "a", at: 30, text: "newer needle here" },
    { agentId: "a", at: 20, text: "middle needle here" },
  ];
  const result = contracts.searchHistoryRecords(messages, [], new Map(), "needle");
  assert.equal(result.total, 3);
  assert.deepEqual(result.results.map(hit => hit.at), [30, 20, 10]);
  for (const hit of result.results) {
    assert.equal(hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength), "needle");
  }
});

test("the source and the archive are deduped, and archive-only months are still searched", async t => {
  const at = Date.UTC(2026, 2, 12, 3, 0, 0);
  const editedAt = Date.UTC(2026, 2, 13, 3, 0, 0);
  const hermes = createRoot(t, [
    { sessionId: "s1", text: "shared duplicate line", at },
    // The source rewrote this message; the archive still holds the earlier wording.
    { sessionId: "s1", text: "rewritten current wording", at: editedAt },
  ]);
  const home = createHome(t);
  writeMonth(home, "2026-03", [
    // The source still has this session: its archived copy is not a second message.
    { key: "a000000000000001", sessionId: "s1", agentId: "agent-a", at, text: "shared duplicate line" },
    // Hermes no longer has this session, so this copy is the only one left. Same
    // conversation and same utterance as the source row: still one hit, not two.
    { key: "a000000000000002", sessionId: "gone-1", agentId: "agent-a", at, text: "shared duplicate line" },
    { key: "a000000000000003", sessionId: "gone-1", agentId: "agent-gone", at: at - 1000, text: "archived secret only" },
    // Same session and instant as the rewritten source message: the source wins.
    { key: "a000000000000004", sessionId: "s1", agentId: "agent-a", at: editedAt, text: "stale archived wording" },
  ]);
  const handlers = register(t, { root: hermes, home });
  const duplicate = await search(handlers, "duplicate");
  assert.equal(duplicate.total, 1, "one utterance, however many stores hold it");
  assert.equal(duplicate.results.length, 1);
  const archived = await search(handlers, "archived secret");
  assert.equal(archived.total, 1);
  assert.equal(archived.results[0].agentId, "agent-gone");
  assert.equal(archived.results[0].title, null, "a gone conversation has no directory title");

  // The source edited a message after it was archived. The archive's old wording must not
  // answer a search the live message no longer matches, or the page would show text that is
  // no longer what the person said. This is the part exact-text dedupe cannot do.
  const stale = await search(handlers, "stale archived");
  assert.equal(stale.total, 0, "a present session's archived copy is not searched");
  const current = await search(handlers, "rewritten");
  assert.equal(current.total, 1, "the live wording is searched");
  assert.equal(current.results[0].snippet.includes("rewritten"), true);
});

test("a decision hit comes back as a decision with its own fields", async t => {
  const hermes = createRoot(t, []);
  const home = createHome(t);
  writeDecisions(home, "2026-03", [decisionRecord()]);
  const handlers = register(t, { root: hermes, home });

  const byTitle = await search(handlers, "deployment");
  assert.equal(byTitle.total, 1);
  assert.equal(byTitle.results[0].kind, "decision");
  assert.equal(byTitle.results[0].decision.questionTitle, "Choose the deployment plan");
  assert.equal(byTitle.results[0].decision.letter, "B");
  assert.equal(byTitle.results[0].text, "1B", "the person's own message is still copyable");

  const byOption = await search(handlers, "FRIDAY");
  assert.equal(byOption.total, 1, "the chosen option's text is searched, case-folded");
  assert.equal(byOption.results[0].kind, "decision");

  const byPlainText = await search(handlers, "1B");
  assert.equal(byPlainText.total, 0, "a decision is not matched by its letter-only message");
});

test("more than 200 matches are counted in full and cut at the newest 200", async t => {
  const base = Date.UTC(2026, 2, 1, 0, 0, 0);
  const rows = [];
  for (let index = 0; index < 205; index += 1) {
    rows.push({ sessionId: "s1", text: `needle number ${index}`, at: base + index * 1000 });
  }
  const hermes = createRoot(t, rows);
  const handlers = register(t, { root: hermes, home: createHome(t) });
  const result = await search(handlers, "needle");
  assert.equal(result.total, 205);
  assert.equal(result.results.length, 200);
  assert.equal(result.truncated, true);
  assert.equal(result.results[0].at, base + 204 * 1000, "the newest match is first");
  assert.equal(result.results[199].at, base + 5 * 1000);
});

test("a month that cannot be read leaves the other months and says which one failed", async t => {
  const hermes = createRoot(t, []);
  const home = createHome(t);
  writeMonth(home, "2026-02", [
    { key: "b000000000000001", sessionId: "gone-2", agentId: "agent-a", at: Date.UTC(2026, 1, 3, 3, 0, 0), text: "survives in february" },
  ]);
  const directory = archiveDirectory(home);
  fs.writeFileSync(join(directory, "messages-2026-04.json"), "{ this is not json");
  const handlers = register(t, { root: hermes, home });

  const result = await search(handlers, "survives");
  assert.equal(result.total, 1, "the readable month still answers");
  assert.deepEqual(result.unreadableMonths, ["2026-04"]);
  assert.equal(result.archiveError, true, "the answer says the archive was not whole");
});

test("a query shorter than two characters searches nothing", async t => {
  const hermes = createRoot(t, [{ sessionId: "s1", text: "a message", at: Date.UTC(2026, 2, 20, 3, 0, 0) }]);
  const handlers = register(t, { root: hermes, home: createHome(t) });
  const result = await search(handlers, "a");
  assert.equal(result.total, 0);
  assert.deepEqual(result.results, []);
  assert.equal(result.truncated, false);
});

function timelineEntry(text, at, seq = 1) {
  return { item: { type: "user_message", text }, timestamp: new Date(at).toISOString(), seqStart: seq };
}

test("a message the calendar reaches through a timeline is found by search", async t => {
  const hermes = createRoot(t, [{
    sessionId: "s1", text: "hermes yesterday note", at: Date.UTC(2026, 2, 14, 1, 0, 0),
  }]);
  const at = Date.UTC(2026, 2, 15, 0, 30, 0);
  const entries = [
    agentEntry(),
    agentEntry({
      id: "claude-agent", title: "Claude build", provider: "claude",
      runtimeInfo: { sessionId: null },
      updatedAt: new Date(at).toISOString(), lastUserMessageAt: new Date(at).toISOString(),
    }),
  ];
  const timelines = new Map([[
    "claude-agent",
    [{ entries: [timelineEntry("needle from claude", at)], hasOlder: false }],
  ]]);
  const paseo = fakePaseo([directoryPage(entries)], timelines);
  const handlers = register(t, { root: hermes, home: createHome(t) });

  const result = await search(handlers, "needle", "UTC", paseo);
  assert.equal(result.total, 1, "the message the day page shows is searchable");
  assert.equal(result.results[0].agentId, "claude-agent");
  assert.equal(result.results[0].title, "Claude build");
  assert.equal(result.timelinePartial, false);
});

test("a timeline read that stops short is reported instead of called complete", async t => {
  const hermes = createRoot(t, []);
  const at = Date.UTC(2026, 2, 15, 0, 30, 0);
  const entries = [agentEntry({
    id: "claude-agent", title: "Claude build", provider: "claude",
    runtimeInfo: { sessionId: null },
    updatedAt: new Date(at).toISOString(), lastUserMessageAt: new Date(at).toISOString(),
  })];
  // hasOlder with no startCursor: the pass cannot continue, so the read is partial.
  const timelines = new Map([[
    "claude-agent",
    [{ entries: [timelineEntry("needle from claude", at)], hasOlder: true }],
  ]]);
  const handlers = register(t, { root: hermes, home: createHome(t) });
  const partial = await search(handlers, "needle", "UTC", fakePaseo([directoryPage(entries)], timelines));
  assert.equal(partial.total, 1, "the page that was read still answers");
  assert.equal(partial.timelinePartial, true, "the unread pages are reported");

  const failing = await search(
    handlers, "needle", "UTC", fakePaseo([directoryPage(entries)], new Map(), new Set(["claude-agent"])),
  );
  assert.equal(failing.total, 0);
  assert.equal(failing.timelinePartial, true, "a conversation that cannot be read is reported");
});

test("NFKC composes across code points and the highlight maps back to the original text", () => {
  const cases = [
    { text: "cafe\u0301 au lait", query: "café", highlight: "cafe\u0301", label: "NFD accent" },
    { text: "\uff76\uff9e\uff72\uff84\uff9e", query: "ガイド", highlight: "\uff76\uff9e\uff72\uff84\uff9e", label: "half-width kana" },
    { text: "\u304b\u3099\u3044\u3069", query: "がいど", highlight: "\u304b\u3099\u3044\u3069", label: "combining dakuten" },
    { text: "ΟΣ", query: "ος", highlight: "ΟΣ", label: "word-final sigma" },
  ];
  for (const item of cases) {
    const result = contracts.searchHistoryRecords(
      [{ agentId: "a", at: 1, text: item.text }], [], new Map(), item.query,
    );
    assert.equal(result.total, 1, item.label);
    const hit = result.results[0];
    assert.equal(
      hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength),
      item.highlight,
      `${item.label} highlight`,
    );
  }
  assert.equal(contracts.foldSearchValue("cafe\u0301"), "café");
  assert.equal(contracts.foldSearchValue("\uff76\uff9e\uff72\uff84\uff9e"), "ガイド");
  assert.equal(contracts.foldSearchValue("\u304b\u3099\u3044\u3069"), "がいど");
});

test("emoji clusters keep their exact highlight range", () => {
  const text = "family 👨‍👩‍👧 and 👩🏽 here";
  const woman = contracts.searchHistoryRecords([{ agentId: "a", at: 1, text }], [], new Map(), "👩🏽");
  assert.equal(woman.total, 1);
  let hit = woman.results[0];
  assert.equal(hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength), "👩🏽");
  const family = contracts.searchHistoryRecords([{ agentId: "a", at: 1, text }], [], new Map(), "👨‍👩‍👧");
  assert.equal(family.total, 1);
  hit = family.results[0];
  assert.equal(hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength), "👨‍👩‍👧");
});

test("count-only archive months and an unreadable decision shard are named", async t => {
  const hermes = createRoot(t, []);
  const home = createHome(t);
  const at = Date.UTC(2026, 4, 5, 3, 0, 0);
  writeMonth(home, "2026-05", [
    { key: "c000000000000001", sessionId: "gone-3", agentId: "agent-a", at, text: "searchable text" },
    // A record after the month cap: identity only, no text to search.
    { key: "c000000000000002", sessionId: "gone-3", agentId: "agent-a", at: at + 1000 },
  ]);
  writeDecisions(home, "2026-03", [decisionRecord()]);
  fs.writeFileSync(join(archiveDirectory(home), "decisions-2026-04.json"), "{ this is not json");
  const handlers = register(t, { root: hermes, home });

  const result = await search(handlers, "searchable");
  assert.equal(result.total, 1);
  assert.deepEqual(result.countOnlyMonths, ["2026-05"]);
  assert.deepEqual(result.unreadableMonths, ["2026-04"]);
  assert.equal(result.archiveError, true);
  assert.equal(result.decisionBackfillPending, false);
  assert.ok(result.matchMs >= 0);
});

test("a decision hit names the matched field", async t => {
  const hermes = createRoot(t, []);
  const home = createHome(t);
  writeDecisions(home, "2026-03", [decisionRecord()]);
  const handlers = register(t, { root: hermes, home });
  const byTitle = await search(handlers, "deployment");
  assert.equal(byTitle.results[0].matchedField, "questionTitle");
  const byOption = await search(handlers, "friday");
  assert.equal(byOption.results[0].matchedField, "optionText");
});

test("a partial directory still keeps the source copy and the archive-only one", async t => {
  const at = Date.UTC(2026, 2, 12, 3, 0, 0);
  const hermes = createRoot(t, [{ sessionId: "s1", text: "shared duplicate line", at }]);
  const home = createHome(t);
  writeMonth(home, "2026-03", [
    { key: "a000000000000001", sessionId: "s1", agentId: "agent-a", at, text: "shared duplicate line" },
    { key: "a000000000000002", sessionId: "gone-1", agentId: "agent-a", at, text: "shared duplicate line" },
  ]);
  const handlers = register(t, { root: hermes, home });
  let calls = 0;
  const paseo = {
    agents: {
      async list() {
        calls += 1;
        return {
          entries: [agentEntry()],
          pageInfo: { hasMore: true, nextCursor: `c${calls}` },
        };
      },
      ref() {
        return { timeline: { async refetch() {
          return { entries: [], hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null };
        } } };
      },
    },
  };
  const result = await search(handlers, "duplicate", "UTC", paseo);
  assert.equal(result.total, 1, "a partial directory does not resurrect the archived copy");
});
