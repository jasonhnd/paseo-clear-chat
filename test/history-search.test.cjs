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
const timelineModule = tsModules.load(join(repositoryRoot, "server/search-timeline.ts"));
const rpcModule = tsModules.load(join(repositoryRoot, "server/history-rpc.ts"));

// The timeline cache lives for the plugin process; tests start each case with none.
test.beforeEach(() => timelineModule.clearTimelineSearchCache());

/**
 * The production engine: messages are fed first (source, archive, timeline) and decisions
 * last, exactly as `server/history-search.ts` does. Tests must not use a wrapper with a
 * different order; that is how a decision/message duplicate hid once.
 */
function collect(messages, decisions, titles, query, limit) {
  const collector = contracts.createSearchCollector(query, titles, limit);
  for (const message of messages) collector.addMessage(message);
  for (const decision of decisions) collector.addDecision(decision);
  return collector.finish();
}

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

test("the search result schema keeps the continuation flag and leaves it absent when unsent", () => {
  const base = {
    total: 0, results: [], truncated: false, unreadableMonths: [], archiveError: false,
    timelinePartial: false, countOnlyMonths: [], decisionBackfillPending: false, matchMs: 1,
  };
  const continuable = contracts.historySearchResultSchema.parse({ ...base, timelineContinuable: true });
  assert.equal(continuable.timelineContinuable, true, "a sent flag survives parsing");
  const absent = contracts.historySearchResultSchema.parse(base);
  assert.equal(absent.timelineContinuable, undefined, "an unsent flag stays undefined");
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
  const find = query => collect(messages, [], titles, query);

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
  const result = collect(messages, [], new Map(), "needle");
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
  assert.equal(byPlainText.total, 0, "the decision ledger's old utterance is not a message source");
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

function timelineEntry(text, at, seq = 1, id = null) {
  return {
    item: { type: "user_message", text, messageId: id },
    timestamp: new Date(at).toISOString(),
    seqStart: seq,
  };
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

  timelineModule.clearTimelineSearchCache();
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
    const result = collect(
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
  const woman = collect([{ agentId: "a", at: 1, text }], [], new Map(), "👩🏽");
  assert.equal(woman.total, 1);
  let hit = woman.results[0];
  assert.equal(hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength), "👩🏽");
  const family = collect([{ agentId: "a", at: 1, text }], [], new Map(), "👨‍👩‍👧");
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

/** One message that is also the utterance of one decision. */
function decisionAndMessage() {
  const at = Date.UTC(2026, 2, 10, 3, 0, 0);
  const text = "1B Friday works for me";
  return {
    message: { agentId: "agent-a", at, text, id: "m-1" },
    // The decision was recorded from an earlier wording of the same message.
    decision: decisionRecord({
      at, agentId: "agent-a", text: "1B Friday is fine", messageId: "m-1",
      questionTitle: "Choose the deployment plan", optionText: "Roll out on Friday",
    }),
    titles: new Map([["agent-a", "Deploy log"]]),
  };
}

test("a decision and its message collapse to one hit in either feed order", () => {
  const { message, decision, titles } = decisionAndMessage();
  for (const messageFirst of [true, false]) {
    const collector = contracts.createSearchCollector("friday", titles, 200);
    if (messageFirst) {
      collector.addMessage(message);
      collector.addDecision(decision);
    } else {
      collector.addDecision(decision);
      collector.addMessage(message);
    }
    const result = collector.finish();
    assert.equal(result.total, 1, messageFirst ? "message first" : "decision first");
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].kind, "decision");
  }
});

test("the production RPC returns one decision row when the message and decision both match", async t => {
  const at = Date.UTC(2026, 2, 10, 3, 0, 0);
  const hermes = createRoot(t, [{ sessionId: "s1", text: "1B Friday works for me", at }]);
  const home = createHome(t);
  writeDecisions(home, "2026-03", [decisionRecord({
    at, agentId: "agent-a", text: "1B Friday works for me",
    questionTitle: "Choose the deployment plan", optionText: "Roll out on Friday",
  })]);
  const handlers = register(t, { root: hermes, home });
  const result = await search(handlers, "friday");
  assert.equal(result.total, 1);
  assert.deepEqual(result.results.map(hit => hit.kind), ["decision"]);
});

test("lowercase sigma and Hangul syllable plus jamo match and keep their rows", () => {
  const cases = [
    { text: "標準偏差は ασ=0.05 でした", query: "σ=0", highlight: "σ=0" },
    { text: "각이 있다", query: "각이", highlight: "각이" },
  ];
  for (const item of cases) {
    const result = collect([{ agentId: "a", at: 1, text: item.text }], [], new Map(), item.query);
    assert.equal(result.total, 1, item.text);
    assert.equal(result.results.length, 1);
    const hit = result.results[0];
    assert.equal(hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength), item.highlight);
    assert.equal(contracts.foldSearchValue(item.text), contracts.foldSearchText(item.text).value);
  }
});

test("20,000 random strings never count a hit without drawing its row", () => {
  let seed = 0x2f6e2b1;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const alphabet = [
    "a", "b", "c", "e", "σ", "Σ", "α", "가", "ᆨ", "각", "\u0301",
    "か", "\u3099", "ｶ", "ﾞ", "👩", "🏽", " ", "1", "日", "本", "語", "。",
  ];
  let checked = 0;
  for (let round = 0; round < 20_000; round += 1) {
    const length = 6 + Math.floor(random() * 12);
    let text = "";
    for (let index = 0; index < length; index += 1) {
      text += alphabet[Math.floor(random() * alphabet.length)];
    }
    const chars = [...text];
    const start = Math.floor(random() * Math.max(1, chars.length - 4));
    const size = 2 + Math.floor(random() * 2);
    const query = chars.slice(start, start + size).join("");
    if (query !== query.trim()) continue;
    if ([...query.trim()].length < 2) continue;
    const foldedWords = contracts.foldSearchQuery(query);
    if ([...contracts.foldSearchValue(query)].length < 2) continue;
    if ([...query].length >= [...text].length) continue;
    // A query that starts inside a composition cluster (a lone combining mark, half-width
    // voiced mark or trailing jamo) is not a standalone search term; skip those draws.
    if (/^[\p{M}\uff9e\uff9f\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff]/u.test(query)) continue;
    const after = text.slice(text.indexOf(query) + query.length);
    if (/^[\p{M}\uff9e\uff9f\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff]/u.test(after)) continue;
    // A word that starts or ends inside a composition cluster is not a standalone search
    // term; the highlight keeps the whole cluster. Skip those draws, as above.
    const folded = contracts.foldSearchText(text);
    const firstIndex = folded.value.indexOf(foldedWords[0]);
    if (firstIndex >= 0) {
      const start = folded.starts[firstIndex];
      const end = folded.ends[firstIndex + foldedWords[0].length - 1];
      if (start === undefined || end === undefined
        || contracts.foldSearchValue(text.slice(start, end)) !== foldedWords[0]) continue;
    }
    assert.equal(contracts.foldSearchValue(text), contracts.foldSearchText(text).value,
      `fold mismatch for ${JSON.stringify(text)}`);
    const result = collect([{ agentId: "a", at: 1, text }], [], new Map(), query);
    checked += 1;
    assert.equal(result.total, 1,
      `an exact substring query found ${result.total} for ${JSON.stringify(query)} in ${JSON.stringify(text)}`);
    assert.equal(result.results.length, 1);
    const hit = result.results[0];
    assert.ok(hit.matchLength > 0);
    assert.ok(hit.matchStart + hit.matchLength <= hit.snippet.length);
    const highlighted = hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength);
    assert.equal(contracts.foldSearchValue(highlighted), foldedWords[0],
      `highlight ${JSON.stringify(highlighted)} is not the first query word ${JSON.stringify(foldedWords[0])}`);
  }
  assert.ok(checked > 10_000, `only ${checked} random queries checked`);
});

function statefulTimeline(rows, counter, delay = 0) {
  return {
    agents: {
      async list() {
        const at = rows.length ? rows[rows.length - 1].at : Date.UTC(2026, 2, 10);
        return {
          entries: [agentEntry({
            id: "claude-agent", title: "Claude build", provider: "claude",
            runtimeInfo: { sessionId: null },
            updatedAt: new Date(at).toISOString(), lastUserMessageAt: new Date(at).toISOString(),
          })],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return {
          timeline: {
            async refetch() {
              counter.reads += 1;
              if (delay) await new Promise(resolve => setTimeout(resolve, delay));
              return {
                entries: rows.map((row, index) => timelineEntry(row.text, row.at, index + 1, row.id)),
                hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null,
              };
            },
          },
        };
      },
    },
  };
}

/** A paged timeline with an epoch, where a cursor can be rejected once as stale. */
function pagedTimeline(state, pageSize = 2) {
  const page = (rows, epoch) => {
    const hasOlder = rows.length > 0 && rows[0].seq > 1;
    return {
      entries: rows.map(row => timelineEntry(row.text, row.at, row.seq, row.id)),
      hasOlder,
      error: null,
      gap: false,
      staleCursor: false,
      startCursor: hasOlder ? { epoch, seq: rows[0].seq } : null,
      epoch,
    };
  };
  return {
    agents: {
      async list() {
        const at = state.rows.length ? state.rows[state.rows.length - 1].at : Date.UTC(2026, 2, 10);
        // A test may pin the directory's last user message to a row older than the tail.
        const lastUserMessageAt = state.lastUserMessageAt ?? at;
        return {
          entries: [agentEntry({
            id: "claude-agent", title: "Claude build", provider: "claude",
            runtimeInfo: { sessionId: null },
            updatedAt: new Date(at).toISOString(),
            lastUserMessageAt: new Date(lastUserMessageAt).toISOString(),
          })],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return {
          timeline: {
            async refetch(options) {
              state.reads += 1;
              const epoch = state.epoch;
              if (!options || options.direction === "tail") {
                return page(state.rows.slice(-pageSize), epoch);
              }
              const cursor = options.cursor;
              if (cursor.epoch !== epoch) {
                return {
                  entries: [], hasOlder: false, error: null, gap: false,
                  staleCursor: true, startCursor: null, epoch,
                };
              }
              if (state.staleOnce?.has(cursor.seq)) {
                state.staleOnce.delete(cursor.seq);
                return {
                  entries: [], hasOlder: false, error: null, gap: false,
                  staleCursor: true, startCursor: null, epoch,
                };
              }
              return page(state.rows.filter(row => row.seq < cursor.seq).slice(-pageSize), epoch);
            },
          },
        };
      },
    },
  };
}

test("the cache fingerprint reuses, appends and drops a rewind even with lastActiveAt unchanged", async t => {
  const hermes = createRoot(t, []);
  const firstAt = Date.UTC(2026, 2, 10, 1, 0, 0);
  const secondAt = Date.UTC(2026, 2, 12, 1, 0, 0);
  const thirdAt = Date.UTC(2026, 2, 15, 1, 0, 0);
  const rows = [
    { text: "needle one", at: firstAt, id: "m1" },
    { text: "needle two", at: secondAt, id: "m2" },
  ];
  const counter = { reads: 0 };
  const paseo = statefulTimeline(rows, counter);
  const handlers = register(t, { root: hermes, home: createHome(t) });

  const first = await search(handlers, "needle", "UTC", paseo);
  assert.equal(first.total, 2);
  assert.equal(counter.reads, 1);
  const second = await search(handlers, "needle", "UTC", paseo);
  assert.equal(second.total, 2);
  assert.equal(counter.reads, 2, "each search verifies the latest page");
  assert.equal(second.timelinePartial, false);

  rows.push({ text: "needle three", at: thirdAt, id: "m3" });
  const appended = await search(handlers, "needle", "UTC", paseo);
  assert.equal(appended.total, 3, "append is detected with lastActiveAt unchanged");
  assert.equal(counter.reads, 3);

  // Rewind: the newest cached turn disappears, but the conversation timestamp stays put.
  rows.splice(0, rows.length, { text: "needle one", at: firstAt, id: "m1" });
  const rewound = await search(handlers, "needle", "UTC", paseo);
  assert.equal(rewound.total, 1, "a rewound message is not served from cache");
  assert.deepEqual(rewound.results.map(hit => hit.text), ["needle one"]);
  assert.equal(counter.reads, 4, "the fingerprint mismatch forced a fresh read");
});

test("a cached append still covers the directory's older user message", async t => {
  const firstAt = Date.UTC(2026, 2, 10, 1, 0, 0);
  const at = index => firstAt + index * 60_000;
  const state = {
    reads: 0,
    epoch: "e1",
    // The directory's last user message is the oldest row, so only the instants the first
    // read cached can cover it once the appended page is read on its own.
    lastUserMessageAt: at(0),
    rows: [
      { seq: 1, text: "needle one", at: at(0), id: "m1" },
      { seq: 2, text: "needle two", at: at(1), id: "m2" },
      { seq: 3, text: "needle three", at: at(2), id: "m3" },
      { seq: 4, text: "needle four", at: at(3), id: "m4" },
    ],
  };
  const paseo = pagedTimeline(state);
  const handlers = register(t, { root: createRoot(t, []), home: createHome(t) });
  const first = await search(handlers, "needle", "UTC", paseo);
  assert.equal(first.total, 4);
  assert.equal(first.timelinePartial, false);

  state.rows.push({ seq: 5, text: "【automation】run the task", at: at(4), id: "m5" });
  const appended = await search(handlers, "needle", "UTC", paseo);
  assert.equal(appended.total, 4, "the appended machine envelope is not a hit");
  assert.equal(appended.timelinePartial, false,
    "the cached instants still cover the directory's older user message after the append");
});

test("a cached partial read keeps its earlier instants when it extends older", async () => {
  const firstAt = Date.UTC(2026, 2, 10, 1, 0, 0);
  const at = index => firstAt + index * 60_000;
  const state = {
    reads: 0,
    epoch: "e1",
    rows: [
      { seq: 1, text: "needle one", at: at(0), id: "m1" },
      { seq: 2, text: "needle two", at: at(1), id: "m2" },
      { seq: 3, text: "needle three", at: at(2), id: "m3" },
      { seq: 4, text: "needle four", at: at(3), id: "m4" },
      { seq: 5, text: "needle five", at: at(4), id: "m5" },
      { seq: 6, text: "needle six", at: at(5), id: "m6" },
    ],
  };
  const paseo = pagedTimeline(state);
  const conversation = {
    id: "claude-agent", sessionId: null, title: "Claude build", lastActiveAt: at(5),
  };
  const first = await timelineModule.collectTimelineSearchMessages(paseo, [conversation], { maxPages: 2 });
  assert.equal(first.partial, true);
  assert.deepEqual(first.userMessages.map(item => item.at), [at(2), at(3), at(4), at(5)]);

  const second = await timelineModule.collectTimelineSearchMessages(paseo, [conversation], { maxPages: 6 });
  assert.equal(second.partial, false);
  assert.deepEqual(second.userMessages.map(item => item.at),
    [at(0), at(1), at(2), at(3), at(4), at(5)],
    "the instants read before the extension are not dropped");
});

test("two concurrent searches share one timeline read", async t => {
  const hermes = createRoot(t, []);
  const at = Date.UTC(2026, 2, 10, 1, 0, 0);
  const rows = [{ text: "needle one", at, id: "m1" }];
  const counter = { reads: 0 };
  const paseo = statefulTimeline(rows, counter, 30);
  const handlers = register(t, { root: hermes, home: createHome(t) });
  timelineModule.clearTimelineSearchCache();
  const [left, right] = await Promise.all([
    search(handlers, "needle", "UTC", paseo),
    search(handlers, "needle", "UTC", paseo),
  ]);
  assert.equal(left.total, 1);
  assert.equal(right.total, 1);
  assert.equal(counter.reads, 1, "the second search waited on the same read");
});

test("a partial timeline keeps its cursor and completes on a later search", async t => {
  const firstAt = Date.UTC(2026, 2, 10, 1, 0, 0);
  const secondAt = Date.UTC(2026, 2, 11, 1, 0, 0);
  const thirdAt = Date.UTC(2026, 2, 12, 1, 0, 0);
  const c1 = { epoch: 1, seq: 3 };
  const c2 = { epoch: 1, seq: 2 };
  const c3 = { epoch: 1, seq: 1 };
  const page = (entries, hasOlder, startCursor) => ({
    entries, hasOlder, error: null, gap: false, staleCursor: false, startCursor,
  });
  const paseo = {
    agents: {
      ref() {
        return {
          timeline: {
            async refetch(options) {
              if (!options || options.direction === "tail") {
                return page([timelineEntry("needle one", thirdAt, 3, "m3")], true, c1);
              }
              if (options.cursor === c1) return page([timelineEntry("needle two", secondAt, 2, "m2")], true, c2);
              return page([timelineEntry("needle three", firstAt, 1, "m1")], false, null);
            },
          },
        };
      },
    },
  };
  const conversation = {
    id: "claude-agent", sessionId: null, title: "Claude build", lastActiveAt: thirdAt,
  };
  timelineModule.clearTimelineSearchCache();
  const first = await timelineModule.collectTimelineSearchMessages(paseo, [conversation], { maxPages: 2 });
  assert.equal(first.messages.length, 2);
  assert.equal(first.partial, true);
  assert.deepEqual(first.partialConversations, [{ agentId: "claude-agent", title: "Claude build" }]);
  const second = await timelineModule.collectTimelineSearchMessages(paseo, [conversation], { maxPages: 2 });
  assert.equal(second.messages.length, 3, "the older page is read on the next search");
  assert.equal(second.partial, false, "the name leaves the notice once the read is complete");
  assert.deepEqual(second.partialConversations, []);
});

test("a timeline epoch change re-reads the conversation even when the tail is unchanged", async () => {
  const at = Date.UTC(2026, 2, 10, 1, 0, 0);
  const state = {
    reads: 0,
    epoch: "e1",
    rows: [
      { seq: 1, text: "needle one", at, id: "m1" },
      { seq: 2, text: "needle two", at: at + 1, id: "m2" },
      { seq: 3, text: "needle old middle", at: at + 2, id: "m3" },
      { seq: 4, text: "needle four", at: at + 3, id: "m4" },
      { seq: 5, text: "needle five", at: at + 4, id: "m5" },
      { seq: 6, text: "needle six", at: at + 5, id: "m6" },
    ],
  };
  const paseo = pagedTimeline(state);
  const conversation = {
    id: "claude-agent", sessionId: null, title: "Claude build", lastActiveAt: at + 5,
  };
  const first = await timelineModule.collectTimelineSearchMessages(paseo, [conversation], { maxPages: 6 });
  assert.equal(first.messages.length, 6);

  // A reload rebuilds the timeline under a new epoch; the tail rows are byte-for-byte
  // unchanged, but a middle turn was rewritten. The epoch must force a whole re-read.
  state.rows[2].text = "needle fresh middle";
  state.epoch = "e2";
  const second = await timelineModule.collectTimelineSearchMessages(paseo, [conversation], { maxPages: 6 });
  assert.equal(second.messages.length, 6);
  assert.ok(second.messages.some(message => message.text === "needle fresh middle"));
  assert.ok(!second.messages.some(message => message.text === "needle old middle"),
    "the cached middle turn did not survive the epoch change");
});

test("a stale older cursor is dropped and the conversation is read again from its tail", async () => {
  const at = Date.UTC(2026, 2, 10, 1, 0, 0);
  const state = {
    reads: 0,
    epoch: "e1",
    staleOnce: new Set([5]),
    rows: [
      { seq: 1, text: "needle one", at, id: "m1" },
      { seq: 2, text: "needle two", at: at + 1, id: "m2" },
      { seq: 3, text: "needle three", at: at + 2, id: "m3" },
      { seq: 4, text: "needle four", at: at + 3, id: "m4" },
      { seq: 5, text: "needle five", at: at + 4, id: "m5" },
      { seq: 6, text: "needle six", at: at + 5, id: "m6" },
    ],
  };
  const paseo = pagedTimeline(state);
  const conversation = {
    id: "claude-agent", sessionId: null, title: "Claude build", lastActiveAt: at + 5,
  };
  const first = await timelineModule.collectTimelineSearchMessages(paseo, [conversation], { maxPages: 1 });
  assert.equal(first.messages.length, 2);
  assert.equal(first.partial, true);

  // The stored cursor is invalid once. A stale cursor is not a host failure: drop the
  // entry, read the latest page again and finish within this search.
  const second = await timelineModule.collectTimelineSearchMessages(paseo, [conversation], { maxPages: 6 });
  assert.equal(second.messages.length, 6);
  assert.equal(second.partial, false, "a stale cursor does not leave the entry partial forever");
  assert.deepEqual(second.partialConversations, []);
});

test("a conversation that disappears from the directory is not served from its cache", async () => {
  const at = Date.UTC(2026, 2, 10, 1, 0, 0);
  const state = {
    reads: 0,
    epoch: "e1",
    rows: [
      { seq: 1, text: "needle one", at, id: "m1" },
      { seq: 2, text: "needle two", at: at + 1, id: "m2" },
    ],
  };
  const paseo = pagedTimeline(state);
  const conversation = {
    id: "claude-agent", sessionId: null, title: "Claude build", lastActiveAt: at + 1,
  };
  const first = await timelineModule.collectTimelineSearchMessages(paseo, [conversation], { maxPages: 2 });
  assert.equal(first.messages.length, 2);
  const gone = await timelineModule.collectTimelineSearchMessages(paseo, [], { maxPages: 2 });
  assert.deepEqual(gone.messages, []);
  assert.equal(gone.partial, false);
});

test("a timeline that only returns the latest turn names the conversation as partial", async t => {
  const earlyAt = Date.UTC(2026, 2, 10, 3, 0, 0);
  const lateAt = Date.UTC(2026, 2, 12, 3, 0, 0);
  const hermes = createRoot(t, []);
  const entries = [agentEntry({
    id: "claude-agent", title: "Claude build", provider: "claude",
    runtimeInfo: { sessionId: null },
    updatedAt: new Date(lateAt).toISOString(),
    lastUserMessageAt: new Date(earlyAt).toISOString(),
  })];
  const timelines = new Map([[
    "claude-agent",
    [{ entries: [timelineEntry("needle latest turn", lateAt, 2, "m2")], hasOlder: false }],
  ]]);
  const handlers = register(t, { root: hermes, home: createHome(t) });
  const result = await search(handlers, "earlyword", "UTC", fakePaseo([directoryPage(entries)], timelines));
  assert.equal(result.total, 0);
  assert.equal(result.timelinePartial, true, "a directory message outside the timeline is a gap");
  assert.deepEqual(result.timelinePartialConversations, [{ agentId: "claude-agent", title: "Claude build" }]);
});

test("a decision instant older than the timeline also exposes missing history", async t => {
  const earlyAt = Date.UTC(2026, 2, 10, 3, 0, 0);
  const lateAt = Date.UTC(2026, 2, 12, 3, 0, 0);
  const hermes = createRoot(t, []);
  const home = createHome(t);
  writeDecisions(home, "2026-03", [decisionRecord({
    at: earlyAt, agentId: "claude-agent", text: "the earlier utterance",
    questionTitle: "Choose the plan", optionText: "Roll out Friday",
  })]);
  const entries = [agentEntry({
    id: "claude-agent", title: "Claude build", provider: "claude",
    runtimeInfo: { sessionId: null },
    updatedAt: new Date(lateAt).toISOString(),
    lastUserMessageAt: new Date(lateAt).toISOString(),
  })];
  const timelines = new Map([[
    "claude-agent",
    [{ entries: [timelineEntry("needle latest turn", lateAt, 2, "m2")], hasOlder: false }],
  ]]);
  const handlers = register(t, { root: hermes, home });
  const result = await search(handlers, "earlyword", "UTC", fakePaseo([directoryPage(entries)], timelines));
  assert.equal(result.total, 0);
  assert.equal(result.timelinePartial, true, "the ledger proves an older turn the timeline did not return");
  assert.deepEqual(result.timelinePartialConversations, [{ agentId: "claude-agent", title: "Claude build" }]);
});

test("a conversation with no user message is not named as incomplete", async t => {
  const at = Date.UTC(2026, 2, 12, 3, 0, 0);
  const hermes = createRoot(t, []);
  const entries = [agentEntry({
    id: "claude-agent", title: "Schedule runner", provider: "claude",
    runtimeInfo: { sessionId: null },
    updatedAt: new Date(at).toISOString(),
    lastUserMessageAt: null,
  })];
  const timelines = new Map([[
    "claude-agent",
    [{ entries: [], hasOlder: false }],
  ]]);
  const handlers = register(t, { root: hermes, home: createHome(t) });
  const result = await search(handlers, "needle", "UTC", fakePaseo([directoryPage(entries)], timelines));
  assert.equal(result.total, 0);
  assert.equal(result.timelinePartial, false, "the updatedAt fallback is not a user message");
  assert.deepEqual(result.timelinePartialConversations, []);
});

test("a newer updatedAt than the last user message is not a coverage gap", async t => {
  const userAt = Date.UTC(2026, 2, 10, 3, 0, 0);
  const updatedAt = Date.UTC(2026, 2, 12, 3, 0, 0);
  const hermes = createRoot(t, []);
  const entries = [agentEntry({
    id: "claude-agent", title: "Agent chat", provider: "claude",
    runtimeInfo: { sessionId: null },
    updatedAt: new Date(updatedAt).toISOString(),
    lastUserMessageAt: null,
  })];
  const timelines = new Map([[
    "claude-agent",
    [{ entries: [timelineEntry("needle user turn", userAt, 1, "m1")], hasOlder: false }],
  ]]);
  const handlers = register(t, { root: hermes, home: createHome(t) });
  const result = await search(handlers, "needle", "UTC", fakePaseo([directoryPage(entries)], timelines));
  assert.equal(result.total, 1);
  assert.equal(result.timelinePartial, false, "updatedAt must not stand in for a user message");
  assert.deepEqual(result.timelinePartialConversations, []);
});

test("a machine envelope as the last user message is not a coverage gap", async t => {
  const earlyAt = Date.UTC(2026, 2, 10, 3, 0, 0);
  const lateAt = Date.UTC(2026, 2, 12, 3, 0, 0);
  const hermes = createRoot(t, []);
  const entries = [agentEntry({
    id: "claude-agent", title: "Claude build", provider: "claude",
    runtimeInfo: { sessionId: null },
    updatedAt: new Date(lateAt).toISOString(),
    lastUserMessageAt: new Date(lateAt).toISOString(),
  })];
  const timelines = new Map([[
    "claude-agent",
    [{
      entries: [
        timelineEntry("needle earlier", earlyAt, 1, "m1"),
        timelineEntry("【automation】run the task", lateAt, 2, "m2"),
      ],
      hasOlder: false,
    }],
  ]]);
  const paseo = fakePaseo([directoryPage(entries)], timelines);
  const handlers = register(t, { root: hermes, home: createHome(t) });
  const result = await search(handlers, "needle", "UTC", paseo);
  assert.equal(result.total, 1, "the human message is still a hit");
  assert.equal(result.timelinePartial, false, "a machine envelope proves the timeline read that day");
  assert.deepEqual(result.timelinePartialConversations, []);

  // The day page counts the same machine row as proof it could read the day, so the two
  // judgements agree instead of the search calling an answered day a missing range.
  const screenFeed = tsModules.load(join(repositoryRoot, "client/my-messages-screen-feed.ts"));
  const dayStart = Date.UTC(2026, 2, 12, 0, 0, 0);
  const read = await screenFeed.readConversation(
    paseo.agents,
    { id: "claude-agent", title: "Claude build", lastUserMessageAt: new Date(lateAt).toISOString(), lastAt: lateAt },
    dayStart, dayStart + 86_400_000, 40, () => true,
  );
  assert.equal(read.unavailable, false, "the day page reads the day as answered");
});

test("an archived older message the answer shows is not a coverage gap", async t => {
  const earlyAt = Date.UTC(2026, 2, 10, 3, 0, 0);
  const lateAt = Date.UTC(2026, 2, 12, 3, 0, 0);
  const hermes = createRoot(t, []);
  const home = createHome(t);
  writeMonth(home, "2026-03", [
    { key: "a000000000000011", sessionId: "old-session", agentId: "claude-agent", at: earlyAt, text: "needle old" },
    { key: "a000000000000012", sessionId: "old-session", agentId: "claude-agent", at: lateAt, text: "needle latest" },
  ]);
  const entries = [agentEntry({
    id: "claude-agent", title: "Claude build", provider: "claude",
    runtimeInfo: { sessionId: null },
    updatedAt: new Date(lateAt).toISOString(),
    lastUserMessageAt: new Date(lateAt).toISOString(),
  })];
  const timelines = new Map([[
    "claude-agent",
    [{ entries: [timelineEntry("needle latest", lateAt, 1, "m1")], hasOlder: false }],
  ]]);
  const handlers = register(t, { root: hermes, home });
  const result = await search(handlers, "needle", "UTC", fakePaseo([directoryPage(entries)], timelines));
  assert.equal(result.total, 2, "both the timeline turn and the archived one are hits");
  assert.deepEqual(result.results.map(hit => hit.text).sort(), ["needle latest", "needle old"]);
  assert.equal(result.timelinePartial, false, "the answer already shows the older archived message");
  assert.deepEqual(result.timelinePartialConversations, []);
});

test("an archived older message the answer does not show still names the conversation", async t => {
  const earlyAt = Date.UTC(2026, 2, 10, 3, 0, 0);
  const lateAt = Date.UTC(2026, 2, 12, 3, 0, 0);
  const hermes = createRoot(t, []);
  const home = createHome(t);
  writeMonth(home, "2026-03", [
    { key: "a000000000000013", sessionId: "old-session", agentId: "claude-agent", at: earlyAt, text: "unrelated old note" },
  ]);
  const entries = [agentEntry({
    id: "claude-agent", title: "Claude build", provider: "claude",
    runtimeInfo: { sessionId: null },
    updatedAt: new Date(lateAt).toISOString(),
    lastUserMessageAt: new Date(lateAt).toISOString(),
  })];
  const timelines = new Map([[
    "claude-agent",
    [{ entries: [timelineEntry("needle latest", lateAt, 1, "m1")], hasOlder: false }],
  ]]);
  const handlers = register(t, { root: hermes, home });
  const result = await search(handlers, "needle", "UTC", fakePaseo([directoryPage(entries)], timelines));
  assert.equal(result.total, 1);
  assert.equal(result.timelinePartial, true, "the archived turn is not in the answer");
  assert.deepEqual(result.timelinePartialConversations, [{ agentId: "claude-agent", title: "Claude build" }]);
});

test("archived evidence is matched per conversation at the same instant", async t => {
  const sharedAt = Date.UTC(2026, 2, 10, 3, 0, 0);
  const agentAAt = Date.UTC(2026, 2, 12, 3, 0, 0);
  const agentBAt = Date.UTC(2026, 2, 12, 4, 0, 0);
  const hermes = createRoot(t, []);
  const home = createHome(t);
  writeMonth(home, "2026-03", [
    // Conversation A's archived turn is older than its timeline and does not match the
    // query, so the answer does not show it: a real coverage gap.
    { key: "a000000000000021", sessionId: "old-a", agentId: "agent-a", at: sharedAt, text: "an unrelated older note" },
    // Conversation B archived the same instant, and that turn is in the answer. It proves
    // B is covered; it must not clear A's evidence just because the instants are equal.
    { key: "a000000000000022", sessionId: "old-b", agentId: "agent-b", at: sharedAt, text: "needle at the shared instant" },
  ]);
  const entries = [
    agentEntry({
      id: "agent-a", title: "Agent A", provider: "claude",
      runtimeInfo: { sessionId: null },
      updatedAt: new Date(agentAAt).toISOString(), lastUserMessageAt: new Date(agentAAt).toISOString(),
    }),
    agentEntry({
      id: "agent-b", title: "Agent B", provider: "claude",
      runtimeInfo: { sessionId: null },
      updatedAt: new Date(agentBAt).toISOString(), lastUserMessageAt: new Date(agentBAt).toISOString(),
    }),
  ];
  const timelines = new Map([
    ["agent-a", [{ entries: [timelineEntry("needle latest a", agentAAt, 1, "a1")], hasOlder: false }]],
    ["agent-b", [{ entries: [timelineEntry("needle latest b", agentBAt, 1, "b1")], hasOlder: false }]],
  ]);
  const handlers = register(t, { root: hermes, home });
  const result = await search(handlers, "needle", "UTC", fakePaseo([directoryPage(entries)], timelines));
  assert.equal(result.total, 3);
  assert.equal(result.timelinePartial, true, "the other conversation's hit does not clear this gap");
  assert.deepEqual(result.timelinePartialConversations, [{ agentId: "agent-a", title: "Agent A" }]);
});

test("a directory user message newer than the timeline is a coverage gap", async t => {
  // Same day on purpose: the day check further down finds a user row for the directory's
  // day, so only the `lastUserMessageAt > latest + 1000` comparison can see this gap.
  const timelineAt = Date.UTC(2026, 2, 12, 1, 0, 0);
  const userAt = Date.UTC(2026, 2, 12, 3, 0, 0);
  assert.equal(new Date(timelineAt).toISOString().slice(0, 10),
    new Date(userAt).toISOString().slice(0, 10),
    "the fixture must stay inside one day, or the day check would catch this gap instead");
  const hermes = createRoot(t, []);
  const entries = [agentEntry({
    id: "claude-agent", title: "Claude build", provider: "claude",
    runtimeInfo: { sessionId: null },
    updatedAt: new Date(userAt).toISOString(),
    lastUserMessageAt: new Date(userAt).toISOString(),
  })];
  const timelines = new Map([[
    "claude-agent",
    [{ entries: [timelineEntry("needle latest turn", timelineAt, 1, "m1")], hasOlder: false }],
  ]]);
  const handlers = register(t, { root: hermes, home: createHome(t) });
  const result = await search(handlers, "needle", "UTC", fakePaseo([directoryPage(entries)], timelines));
  assert.equal(result.total, 1, "the turns that were read still answer");
  assert.equal(result.timelinePartial, true, "the directory's newer message is outside the read range");
  assert.deepEqual(result.timelinePartialConversations, [{ agentId: "claude-agent", title: "Claude build" }]);
});

test("a directory day with no timeline user message is a coverage gap", async t => {
  const beforeAt = Date.UTC(2026, 2, 10, 12, 0, 0);
  const afterAt = Date.UTC(2026, 2, 12, 0, 10, 0);
  const userAt = Date.UTC(2026, 2, 11, 23, 50, 0);
  const hermes = createRoot(t, []);
  const entries = [agentEntry({
    id: "claude-agent", title: "Claude build", provider: "claude",
    runtimeInfo: { sessionId: null },
    updatedAt: new Date(afterAt).toISOString(),
    lastUserMessageAt: new Date(userAt).toISOString(),
  })];
  const timelines = new Map([[
    "claude-agent",
    [{
      entries: [
        timelineEntry("needle before", beforeAt, 1, "m1"),
        timelineEntry("needle after", afterAt, 2, "m2"),
      ],
      hasOlder: false,
    }],
  ]]);
  const handlers = register(t, { root: hermes, home: createHome(t) });
  const result = await search(handlers, "needle", "UTC", fakePaseo([directoryPage(entries)], timelines));
  assert.equal(result.total, 2);
  assert.equal(result.timelinePartial, true, "the directory's day is missing from the timeline");
  assert.deepEqual(result.timelinePartialConversations, [{ agentId: "claude-agent", title: "Claude build" }]);
});

test("a conversation already named partial is named once", async t => {
  const earlyAt = Date.UTC(2026, 2, 10, 3, 0, 0);
  const lateAt = Date.UTC(2026, 2, 12, 3, 0, 0);
  const hermes = createRoot(t, []);
  const entries = [agentEntry({
    id: "claude-agent", title: "Claude build", provider: "claude",
    runtimeInfo: { sessionId: null },
    updatedAt: new Date(lateAt).toISOString(),
    lastUserMessageAt: new Date(earlyAt).toISOString(),
  })];
  // The page budget already named this conversation, and the directory adds a second
  // reason: the same name must not appear twice in the notice.
  const timelines = new Map([[
    "claude-agent",
    [{ entries: [timelineEntry("needle latest turn", lateAt, 2, "m2")], hasOlder: true }],
  ]]);
  const handlers = register(t, { root: hermes, home: createHome(t) });
  const result = await search(handlers, "needle", "UTC", fakePaseo([directoryPage(entries)], timelines));
  assert.equal(result.timelinePartial, true);
  assert.deepEqual(result.timelinePartialConversations, [{ agentId: "claude-agent", title: "Claude build" }]);
});

test("the timeline cache evicts by conversation count and total messages", async t => {
  const at = Date.UTC(2026, 2, 10, 1, 0, 0);
  const makePaseo = index => ({
    agents: {
      ref() {
        return {
          timeline: {
            async refetch() {
              return {
                entries: [
                  timelineEntry(`needle ${index}a`, at, 1, `m${index}a`),
                  timelineEntry(`needle ${index}b`, at + 1, 2, `m${index}b`),
                ],
                hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null,
              };
            },
          },
        };
      },
    },
  });
  timelineModule.clearTimelineSearchCache();
  for (let index = 0; index < 3; index += 1) {
    await timelineModule.collectTimelineSearchMessages(
      makePaseo(index),
      [{ id: `slow-${index}`, sessionId: null, title: `Slow ${index}`, lastActiveAt: at }],
      { cacheLimit: 2, messageLimit: 100 },
    );
  }
  assert.deepEqual(timelineModule.timelineSearchCacheStats(), { conversations: 2, messages: 4 });
  timelineModule.clearTimelineSearchCache();
  for (let index = 0; index < 3; index += 1) {
    await timelineModule.collectTimelineSearchMessages(
      makePaseo(index),
      [{ id: `slow-${index}`, sessionId: null, title: `Slow ${index}`, lastActiveAt: at }],
      { cacheLimit: 8, messageLimit: 3 },
    );
  }
  const stats = timelineModule.timelineSearchCacheStats();
  assert.ok(stats.conversations <= 2, `conversations ${stats.conversations}`);
  assert.ok(stats.messages <= 3, `messages ${stats.messages}`);
});

test("every exact substring query around capital sigma still matches (167 cases)", () => {
  const prefixes = ["", "a", "A", "α", "Α", "1", " ", ".", "=", "-", "１", "日"];
  const suffixes = ["", "a", "A", "α", "Α", "1", " ", ".", "=", "-", "１", "日"];
  let checked = 0;
  for (const prefix of prefixes) {
    for (const suffix of suffixes) {
      const text = `${prefix}Σ${suffix}`;
      for (let start = 0; start < text.length; start += 1) {
        for (let length = 2; length <= 4 && start + length <= text.length; length += 1) {
          const query = text.slice(start, start + length);
          if (!query.trim()) continue;
          const foldedWords = contracts.foldSearchQuery(query);
          if ([...contracts.foldSearchValue(query.trim())].length < 2) continue;
          checked += 1;
          const result = collect([{ agentId: "a", at: 1, text }], [], new Map(), query);
          assert.equal(result.total, 1, `query ${JSON.stringify(query)} in ${JSON.stringify(text)}`);
          const hit = result.results[0];
          const highlighted = hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength);
          assert.equal(contracts.foldSearchValue(highlighted), foldedWords[0]);
        }
      }
    }
  }
  assert.equal(checked, 360, "the report's 167 missing cases are all fixed (360 total)");
});

test("two different messages in the same millisecond stay two rows", async t => {
  const at = Date.UTC(2026, 2, 10, 3, 0, 0);
  const hermes = createRoot(t, [
    { sessionId: "s1", text: "needle alpha", at },
    { sessionId: "s1", text: "needle beta", at },
  ]);
  const handlers = register(t, { root: hermes, home: createHome(t) });
  const result = await search(handlers, "needle");
  assert.equal(result.total, 2);
  assert.deepEqual(result.results.map(hit => hit.text).sort(), ["needle alpha", "needle beta"]);

  // The same rule without host ids: the ordinal at this instant keeps them apart.
  const idless = collect([
    { agentId: "a", at: 1, text: "needle alpha" },
    { agentId: "a", at: 1, text: "needle beta" },
  ], [], new Map(), "needle");
  assert.equal(idless.total, 2);
});

test("two identical messages in the same millisecond with different ids stay two rows", async t => {
  const at = Date.UTC(2026, 2, 10, 3, 0, 0);
  const hermes = createRoot(t, [
    { sessionId: "s1", text: "needle same", at },
    { sessionId: "s1", text: "needle same", at },
  ]);
  const handlers = register(t, { root: hermes, home: createHome(t) });
  const result = await search(handlers, "needle");
  assert.equal(result.total, 2, "the host ids, not the identical text, decide identity");
  assert.equal(result.results.length, 2);

  // Same rule through the collector: two different ids never collapse on content.
  const ided = collect([
    { agentId: "a", at, text: "needle same", id: "m1" },
    { agentId: "a", at, text: "needle same", id: "m2" },
  ], [], new Map(), "needle");
  assert.equal(ided.total, 2);
  assert.equal(ided.results.length, 2);
});

test("the decision ledger's old wording is not returned when the live message changed", async t => {
  const at = Date.UTC(2026, 2, 10, 3, 0, 0);
  const hermes = createRoot(t, [{ sessionId: "s1", text: "1B Friday works for me", at }]);
  const home = createHome(t);
  writeDecisions(home, "2026-03", [decisionRecord({
    at, agentId: "agent-a", text: "1B Friday is fine",
    questionTitle: "Choose the deployment plan", optionText: "Roll out on Friday",
  })]);
  const handlers = register(t, { root: hermes, home });
  const result = await search(handlers, "fine");
  assert.equal(result.total, 0, "the ledger's stored utterance is not a message source");
});

test("a partial timeline names the conversations whose older messages are missing", async t => {
  const hermes = createRoot(t, []);
  const at = Date.UTC(2026, 2, 15, 0, 30, 0);
  const entries = [agentEntry({
    id: "claude-agent", title: "Claude build", provider: "claude",
    runtimeInfo: { sessionId: null },
    updatedAt: new Date(at).toISOString(), lastUserMessageAt: new Date(at).toISOString(),
  })];
  const timelines = new Map([[
    "claude-agent",
    [{ entries: [timelineEntry("needle from claude", at)], hasOlder: true }],
  ]]);
  const handlers = register(t, { root: hermes, home: createHome(t) });
  const result = await search(handlers, "needle", "UTC", fakePaseo([directoryPage(entries)], timelines));
  assert.equal(result.timelinePartial, true);
  assert.deepEqual(result.timelinePartialConversations, [{ agentId: "claude-agent", title: "Claude build" }]);
});

test("the decision ledger's old wording is never searched as a message", async t => {
  const hermes = createRoot(t, []);
  const home = createHome(t);
  const at = Date.UTC(2026, 2, 15, 0, 30, 0);
  writeDecisions(home, "2026-03", [decisionRecord({
    at, agentId: "claude-agent", text: "ledger old wording", title: "Claude build",
    questionTitle: "Unrelated question", optionText: "Unrelated option",
  })]);
  const entries = [agentEntry({
    id: "claude-agent", title: "Claude build", provider: "claude",
    runtimeInfo: { sessionId: null },
    updatedAt: new Date(at).toISOString(), lastUserMessageAt: new Date(at).toISOString(),
  })];
  const handlers = register(t, { root: hermes, home });
  // The ledger keeps the decision, but its stored user utterance is not a message source.
  const result = await search(
    handlers, "ledger old", "UTC",
    fakePaseo([directoryPage(entries)], new Map(), new Set(["claude-agent"])),
  );
  assert.equal(result.total, 0);
  assert.equal(result.timelinePartial, true);
});

test("every query word must appear in the message, in any order", () => {
  const messages = [
    { agentId: "a", at: 30, text: "the deployment plan is ready" },
    { agentId: "a", at: 20, text: "plan only here" },
    { agentId: "a", at: 10, text: "deployment only here" },
  ];
  const titles = new Map([["a", "Log"]]);
  const both = collect(messages, [], titles, "plan deployment");
  assert.equal(both.total, 1, "both words in one message");
  assert.equal(both.results[0].at, 30);
  const reversed = collect(messages, [], titles, "deployment plan");
  assert.equal(reversed.total, 1, "word order does not matter");
  assert.equal(reversed.results[0].at, 30);
  assert.equal(collect(messages, [], titles, "plan missing").total, 0,
    "one missing word matches nothing");
  assert.equal(collect([
    { agentId: "a", at: 2, text: "alpha one" },
    { agentId: "a", at: 1, text: "omega two" },
  ], [], titles, "alpha omega").total, 0, "words split across two messages do not combine");
});

test("words far apart in the text still match together", () => {
  const text = `alpha ${"x".repeat(120)} omega`;
  const result = collect([{ agentId: "a", at: 1, text }], [], new Map(), "omega alpha");
  assert.equal(result.total, 1);
  const hit = result.results[0];
  assert.equal(hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength), "omega",
    "the highlight is the first query word even when a later word comes first in the text");
});

test("full-width spaces, repeated spaces and surrounding spaces all separate words", () => {
  const messages = [{ agentId: "a", at: 1, text: "Deploy the plan on Friday" }];
  for (const query of ["plan\u3000Friday", "plan   Friday", "  plan Friday  ", "\tplan\nFriday\t"]) {
    const result = collect(messages, [], new Map(), query);
    assert.equal(result.total, 1, JSON.stringify(query));
  }
  assert.deepEqual(contracts.foldSearchQuery("plan\u3000Friday"), ["plan", "friday"]);
  assert.deepEqual(contracts.foldSearchQuery("  plan   plan  "), ["plan"]);
});

test("full-width, half-width and letter case fold on both sides of a word query", () => {
  const messages = [{ agentId: "a", at: 1, text: "ＰＬＡＮ the ＦＲＩＤＡＹ rollout" }];
  for (const query of ["plan friday", "ＰＬＡＮ　ＦＲＩＤＡＹ", "Plan\u3000Friday"]) {
    assert.equal(collect(messages, [], new Map(), query).total, 1, JSON.stringify(query));
  }
  assert.equal(collect([{ agentId: "a", at: 1, text: "plain plan" }], [], new Map(), "plan friday").total, 0);
});

test("punctuation and regex characters inside a word are literal", () => {
  const messages = [
    { agentId: "a", at: 2, text: "version 1.2 (note) x.*y [a]" },
    { agentId: "a", at: 1, text: "version 1x2 note" },
  ];
  const result = collect(messages, [], new Map(), "x.*y (note)");
  assert.equal(result.total, 1);
  assert.equal(result.results[0].at, 2);
  assert.equal(collect([{ agentId: "a", at: 1, text: "abc" }], [], new Map(), "a.c").total, 0,
    "a dot inside a word is not a wildcard");
});

test("a query without spaces still searches Chinese and Japanese as one whole word", () => {
  const messages = [
    { agentId: "a", at: 3, text: "今天我说话很多" },
    { agentId: "a", at: 2, text: "今日の発言ログを確認した" },
    { agentId: "a", at: 1, text: "别的话" },
  ];
  assert.equal(collect(messages, [], new Map(), "说话很多").total, 1);
  assert.equal(collect(messages, [], new Map(), "発言ログ").total, 1);
  assert.equal(collect(messages, [], new Map(), "我说话").total, 1);
  assert.equal(collect(messages, [], new Map(), "ログ 発言").total, 1,
    "a space splits the query into words even inside Japanese text");
});

test("repeated query words are searched once and a one-character word needs a longer query", () => {
  const messages = [
    { agentId: "a", at: 2, text: "x marks the plan" },
    { agentId: "a", at: 1, text: "plan only" },
  ];
  assert.deepEqual(contracts.foldSearchQuery("plan plan PLAN"), ["plan"]);
  const repeated = collect([{ agentId: "a", at: 1, text: "plan and plan again" }], [], new Map(), "plan plan");
  assert.equal(repeated.total, 1);
  const mixed = collect(messages, [], new Map(), "x plan");
  assert.equal(mixed.total, 1, "the whole query is long enough and every word must still appear");
  assert.equal(mixed.results[0].at, 2);
  assert.equal(collect(messages, [], new Map(), "x").total, 0, "a one-character query alone stays too short");
  assert.equal(collect([{ agentId: "a", at: 1, text: "a b" }], [], new Map(), "a b").total, 1,
    "a two-word query of single characters is searchable");
});

test("the query is split on whitespace before folding, so a fold that yields a space stays in its word", () => {
  // U+00B4 ACUTE ACCENT folds to a space plus a combining acute accent.
  assert.equal("\u00b4".normalize("NFKC").startsWith(" "), true);
  assert.deepEqual(contracts.foldSearchQuery("a\u00b4b"), ["a \u0301b"]);
  const contiguous = collect([{ agentId: "a", at: 1, text: "note a\u00b4b here" }], [], new Map(), "a\u00b4b");
  assert.equal(contiguous.total, 1);
  const hit = contiguous.results[0];
  assert.equal(hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength), "a\u00b4b");
  // Folding before splitting would turn the query into the separate words "a" and "́b",
  // which this text has apart from each other.
  const apart = collect([{ agentId: "a", at: 1, text: "a e\u0301b" }], [], new Map(), "a\u00b4b");
  assert.equal(apart.total, 0);
});

test("the snippet marks both cut ends with an ellipsis around the first word", () => {
  const text = `${"p".repeat(50)}needle ${"q".repeat(100)} word ${"r".repeat(100)}`;
  const hit = collect([{ agentId: "a", at: 1, text }], [], new Map(), "needle word").results[0];
  assert.equal(hit.snippet.startsWith("…"), true, "text before the window is marked");
  assert.equal(hit.snippet.endsWith("…"), true, "text after the window is marked");
  assert.equal(hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength), "needle");
  assert.equal(hit.matchStart, 31, "the leading ellipsis counts in the snippet offset");
  assert.equal(hit.matchLength, 6);

  const atStart = collect([{ agentId: "a", at: 1, text: "needle word at the front" }], [], new Map(), "needle word").results[0];
  assert.equal(atStart.snippet.startsWith("…"), false, "nothing is cut off before the window");
  assert.equal(atStart.snippet.endsWith("…"), false);
  assert.equal(atStart.matchStart, 0);

  const atEnd = collect([{ agentId: "a", at: 1, text: "word at the end needle" }], [], new Map(), "needle word").results[0];
  assert.equal(atEnd.snippet.startsWith("…"), false);
  assert.equal(atEnd.snippet.endsWith("…"), false, "nothing is cut off after the window");
  assert.equal(atEnd.snippet.slice(atEnd.matchStart, atEnd.matchStart + atEnd.matchLength), "needle");
});

test("a decision matches when every word is in its title or all words are in its option", async t => {
  const hermes = createRoot(t, []);
  const home = createHome(t);
  writeDecisions(home, "2026-03", [decisionRecord({
    questionTitle: "Choose the deployment plan",
    optionText: "Roll out on Friday",
  })]);
  const handlers = register(t, { root: hermes, home });

  const byTitle = await search(handlers, "plan deployment");
  assert.equal(byTitle.total, 1);
  assert.equal(byTitle.results[0].kind, "decision");
  assert.equal(byTitle.results[0].matchedField, "questionTitle");
  assert.equal((await search(handlers, "deployment choose")).total, 1, "title words in any order");

  const byOption = await search(handlers, "friday out");
  assert.equal(byOption.total, 1);
  assert.equal(byOption.results[0].matchedField, "optionText");

  const split = await search(handlers, "choose friday");
  assert.equal(split.total, 0, "words from the title and the option do not combine across fields");
});

test("two-word hits come from the Hermes source, the archive and a slow timeline", async t => {
  const at = Date.UTC(2026, 2, 20, 3, 0, 0);
  const hermes = createRoot(t, [
    { sessionId: "s1", text: "source alpha omega", at },
  ]);
  const home = createHome(t);
  writeMonth(home, "2026-02", [
    { key: "d000000000000001", sessionId: "gone-1", agentId: "agent-a", at: at - 1000, text: "archive omega alpha" },
  ]);
  const slowAt = Date.UTC(2026, 2, 15, 0, 30, 0);
  const entries = [
    agentEntry(),
    agentEntry({
      id: "claude-agent", title: "Claude build", provider: "claude",
      runtimeInfo: { sessionId: null },
      updatedAt: new Date(slowAt).toISOString(), lastUserMessageAt: new Date(slowAt).toISOString(),
    }),
  ];
  const timelines = new Map([[
    "claude-agent",
    [{ entries: [timelineEntry("slow omega alpha", slowAt)], hasOlder: false }],
  ]]);
  const handlers = register(t, { root: hermes, home });
  const result = await search(handlers, "alpha omega", "UTC", fakePaseo([directoryPage(entries)], timelines));
  assert.equal(result.total, 3, "source, archive and timeline each answer");
  assert.deepEqual(
    result.results.map(hit => hit.text).sort(),
    ["archive omega alpha", "slow omega alpha", "source alpha omega"],
  );
});

test("random multi-word queries match exactly when every word is a folded substring", () => {
  let seed = 0x51a7c3d;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const alphabet = [
    "a", "b", "c", "e", "σ", "Σ", "α", "가", "ᆨ", "각", "\u0301",
    "か", "\u3099", "ｶ", "ﾞ", "👩", "🏽", " ", "\u3000", "1", "日", "本", "語", "。", ".",
  ];
  const separators = [" ", "\u3000", "  ", "\t", " \n "];
  let hits = 0;
  let misses = 0;
  let cleanHighlights = 0;
  for (let round = 0; round < 20_000; round += 1) {
    const length = 6 + Math.floor(random() * 12);
    let text = "";
    for (let index = 0; index < length; index += 1) {
      text += alphabet[Math.floor(random() * alphabet.length)];
    }
    const tokens = [];
    const count = 1 + Math.floor(random() * 3);
    for (let index = 0; index < count; index += 1) {
      if (random() < 0.65) {
        const start = Math.floor(random() * (text.length - 1));
        const size = 1 + Math.floor(random() * Math.min(3, text.length - start));
        tokens.push(text.slice(start, start + size));
      } else {
        const size = 1 + Math.floor(random() * 2);
        let token = "";
        for (let unit = 0; unit < size; unit += 1) {
          token += alphabet[Math.floor(random() * alphabet.length)];
        }
        tokens.push(token);
      }
    }
    const query = tokens.join(separators[Math.floor(random() * separators.length)]);
    if (!query.trim()) continue;
    const words = [];
    for (const part of query.trim().split(/\s+/)) {
      const word = contracts.foldSearchValue(part);
      if (word && !words.includes(word)) words.push(word);
    }
    if (words.length === 0) continue;
    const usable = [...contracts.foldSearchValue(query.trim())].length >= 2;
    const foldedText = contracts.foldSearchValue(text);
    const expected = usable && words.every(word => foldedText.includes(word));
    const folded = contracts.foldSearchText(text);
    const firstIndex = folded.value.indexOf(words[0]);
    let cleanHighlight = false;
    if (firstIndex >= 0) {
      const start = folded.starts[firstIndex];
      const end = folded.ends[firstIndex + words[0].length - 1];
      cleanHighlight = start !== undefined && end !== undefined
        && contracts.foldSearchValue(text.slice(start, end)) === words[0];
    }
    const result = collect([{ agentId: "a", at: 1, text }], [], new Map(), query);
    if (!expected) {
      misses += 1;
      assert.equal(result.total, 0,
        `expected no hit for ${JSON.stringify(query)} in ${JSON.stringify(text)}`);
      continue;
    }
    hits += 1;
    assert.equal(result.total, 1,
      `expected a hit for ${JSON.stringify(query)} in ${JSON.stringify(text)}`);
    assert.equal(result.results.length, 1);
    const hit = result.results[0];
    assert.ok(hit.matchLength > 0);
    assert.ok(hit.matchStart + hit.matchLength <= hit.snippet.length);
    const highlighted = hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength);
    // Words that stay on composition-cluster boundaries must highlight exactly; a word
    // ending inside a cluster keeps the whole cluster, so the exact check skips those draws.
    if (cleanHighlight) {
      cleanHighlights += 1;
      assert.equal(contracts.foldSearchValue(highlighted), words[0],
        `highlight ${JSON.stringify(highlighted)} is not the first word ${JSON.stringify(words[0])}`);
    }
  }
  assert.ok(hits > 5_000, `only ${hits} random queries hit`);
  assert.ok(misses > 1_000, `only ${misses} random queries missed`);
  assert.ok(cleanHighlights > 3_000, `only ${cleanHighlights} highlights checked`);
});

test("searching the same query again reads further back and finds the first sentence", async t => {
  const firstAt = Date.UTC(2026, 2, 1, 0, 0, 0);
  const at = index => firstAt + index * 60_000;
  const state = {
    reads: 0,
    epoch: "e1",
    rows: Array.from({ length: 1302 }, (_, index) => ({
      seq: index + 1,
      text: index === 0 ? "the first sentence the person typed" : `filler line ${index + 1}`,
      at: at(index),
      id: `m${index + 1}`,
    })),
  };
  const paseo = pagedTimeline(state, 100);
  const handlers = register(t, { root: createRoot(t, []), home: createHome(t) });

  const first = await search(handlers, "first sentence", "UTC", paseo);
  assert.equal(first.total, 0, "the first search stops before the oldest page");
  assert.equal(first.timelinePartial, true);
  assert.ok(first.timelinePartialConversations.some(item => item.agentId === "claude-agent"));

  const second = await search(handlers, "first sentence", "UTC", paseo);
  assert.equal(second.total, 1, "the next search continues from the saved cursor");
  assert.equal(second.results[0].text, "the first sentence the person typed");
  assert.equal(second.timelinePartial, false, "the conversation is complete after the second search");
});

/** A timeline page shaped the way the host answers refetch. */
function hostPage(entries, { hasOlder = false, startCursor = null, staleCursor = false, error = null } = {}) {
  return { entries, hasOlder, error, gap: false, staleCursor, startCursor };
}

/**
 * A host whose directory lists the given conversations, each with its own timeline. The
 * spec's `respond(cursor)` gets the cursor refetch was called with (null for the latest
 * page) and returns the page; every call is recorded under `reads` for that conversation.
 */
function scriptedHost(specs) {
  const reads = new Map(specs.map(spec => [spec.id, []]));
  return {
    reads,
    paseo: {
      agents: {
        async list() {
          return {
            entries: specs.map(spec => agentEntry({
              id: spec.id,
              title: spec.title,
              provider: "claude",
              runtimeInfo: { sessionId: null },
              updatedAt: new Date(spec.updatedAt).toISOString(),
              lastUserMessageAt: spec.lastUserMessageAt === null ? null : new Date(spec.lastUserMessageAt).toISOString(),
            })),
            pageInfo: { hasMore: false, nextCursor: null },
          };
        },
        ref(id) {
          const spec = specs.find(item => item.id === id);
          return {
            timeline: {
              async refetch(options) {
                const cursor = options?.cursor ?? null;
                reads.get(id).push(cursor);
                return spec.respond(cursor);
              },
            },
          };
        },
      },
    },
  };
}

/** A timeline over fixed rows, paged from the newest end by sequence number. */
function pagedResponder(rows, { pageSize = 2, epoch = "e1" } = {}) {
  const entriesOf = list => list.map(row => timelineEntry(row.text, row.at, row.seq, row.id));
  const hasOlderThan = list => list.length > 0 && list[0].seq > 1;
  return cursor => {
    if (!cursor) {
      const tail = rows.slice(-pageSize);
      return hostPage(entriesOf(tail), {
        hasOlder: hasOlderThan(tail),
        startCursor: hasOlderThan(tail) ? { epoch, seq: tail[0].seq } : null,
      });
    }
    if (cursor.epoch !== epoch) return hostPage([], { staleCursor: true });
    const older = rows.filter(row => row.seq < cursor.seq).slice(-pageSize);
    return hostPage(entriesOf(older), {
      hasOlder: hasOlderThan(older),
      startCursor: hasOlderThan(older) ? { epoch, seq: older[0].seq } : null,
    });
  };
}

test("a conversation whose latest page keeps failing cannot be continued", async t => {
  const handlers = register(t, { root: createRoot(t, []), home: createHome(t) });
  const entries = [agentEntry({
    id: "claude-agent", title: "Claude build", provider: "claude", runtimeInfo: { sessionId: null },
  })];
  const paseo = fakePaseo([directoryPage(entries)], new Map(), new Set(["claude-agent"]));
  timelineModule.clearTimelineSearchCache();
  const first = await search(handlers, "needle", "UTC", paseo);
  assert.equal(first.timelinePartial, true);
  assert.equal(first.timelineContinuable, false, "a failed page read is not something another search gets past");
  const second = await search(handlers, "needle", "UTC", paseo);
  assert.equal(second.timelinePartial, true);
  assert.equal(second.timelineContinuable, false, "asking again lands on the same failure");
});

test("a conversation whose latest page fails once is read to its beginning on the next search", async () => {
  const at = index => Date.UTC(2026, 2, 10, 1, 0, 0) + index * 60_000;
  let reads = 0;
  const host = scriptedHost([{
    id: "claude-agent", title: "Claude build", lastUserMessageAt: at(1), updatedAt: at(1),
    respond: () => {
      reads += 1;
      if (reads === 1) return hostPage([], { error: "timeline unavailable" });
      return hostPage([timelineEntry("needle read on the next try", at(0), 1, "m1")], { hasOlder: false });
    },
  }]);
  const conversation = { id: "claude-agent", sessionId: null, title: "Claude build", lastActiveAt: at(1) };
  timelineModule.clearTimelineSearchCache();
  const first = await timelineModule.collectTimelineSearchMessages(host.paseo, [conversation], { maxPages: 4 });
  assert.equal(first.partial, true);
  assert.equal(first.continuable, false, "the failed latest page leaves nothing to page from");
  assert.deepEqual(first.messages, []);

  const second = await timelineModule.collectTimelineSearchMessages(host.paseo, [conversation], { maxPages: 4 });
  assert.equal(second.partial, false, "the retried read reaches the conversation's beginning");
  assert.equal(second.continuable, false, "nothing is left to read");
  assert.deepEqual(second.messages.map(message => message.text), ["needle read on the next try"]);
});

test("a paged conversation is continuable until its oldest page is read", async () => {
  const at = index => Date.UTC(2026, 2, 10, 1, 0, 0) + index * 60_000;
  const state = {
    reads: 0,
    epoch: "e1",
    rows: Array.from({ length: 8 }, (_, index) => ({
      seq: index + 1, text: `needle ${index + 1}`, at: at(index), id: `m${index + 1}`,
    })),
  };
  const paseo = pagedTimeline(state, 2);
  const conversation = { id: "claude-agent", sessionId: null, title: "Claude build", lastActiveAt: at(7) };
  timelineModule.clearTimelineSearchCache();
  const first = await timelineModule.collectTimelineSearchMessages(paseo, [conversation], { maxPages: 2 });
  assert.equal(first.partial, true);
  assert.equal(first.continuable, true, "older pages are still reachable through the saved cursor");
  const second = await timelineModule.collectTimelineSearchMessages(paseo, [conversation], { maxPages: 2 });
  assert.equal(second.partial, true);
  assert.equal(second.continuable, true, "the walk stopped at its page budget again, with a cursor left");
  const third = await timelineModule.collectTimelineSearchMessages(paseo, [conversation], { maxPages: 2 });
  assert.equal(third.partial, false);
  assert.equal(third.continuable, false, "nothing is left to read");
});

test("one failing conversation does not stop a continuable one, and the search stops being continuable once that one is read", async () => {
  const at = index => Date.UTC(2026, 2, 10, 1, 0, 0) + index * 60_000;
  const longRows = Array.from({ length: 4 }, (_, index) => ({
    seq: index + 1, text: `needle long ${index + 1}`, at: at(index), id: `l${index + 1}`,
  }));
  const host = scriptedHost([
    {
      id: "broken", title: "Broken", lastUserMessageAt: at(0), updatedAt: at(0),
      respond: () => hostPage([], { error: "timeline unavailable" }),
    },
    {
      id: "long", title: "Long", lastUserMessageAt: at(3), updatedAt: at(3),
      respond: pagedResponder(longRows, { pageSize: 2 }),
    },
  ]);
  const long = { id: "long", sessionId: null, title: "Long", lastActiveAt: at(3) };
  const broken = { id: "broken", sessionId: null, title: "Broken", lastActiveAt: at(0) };
  timelineModule.clearTimelineSearchCache();
  const first = await timelineModule.collectTimelineSearchMessages(host.paseo, [long, broken], { maxPages: 1 });
  assert.equal(first.partial, true);
  assert.equal(first.continuable, true, "the long conversation still has a cursor to page from");
  assert.deepEqual(first.partialConversations.map(item => item.agentId), ["long", "broken"]);

  const second = await timelineModule.collectTimelineSearchMessages(host.paseo, [long, broken], { maxPages: 6 });
  assert.equal(second.partial, true, "the broken conversation is still named");
  assert.equal(second.continuable, false, "the only conversation that could go further is now read to its beginning");
  assert.deepEqual(second.partialConversations.map(item => item.agentId), ["broken"]);
});

test("a page read that fails partway through does not leave the search continuable", async () => {
  const at = index => Date.UTC(2026, 2, 10, 1, 0, 0) + index * 60_000;
  const host = scriptedHost([{
    id: "claude-agent", title: "Claude build", lastUserMessageAt: at(2), updatedAt: at(2),
    respond: cursor => (cursor
      ? hostPage([], { error: "page failed" })
      : hostPage([timelineEntry("needle tail", at(2), 3, "m3")], { hasOlder: true, startCursor: { epoch: "e1", seq: 2 } })),
  }]);
  const conversation = { id: "claude-agent", sessionId: null, title: "Claude build", lastActiveAt: at(2) };
  timelineModule.clearTimelineSearchCache();
  const result = await timelineModule.collectTimelineSearchMessages(host.paseo, [conversation], { maxPages: 4 });
  assert.equal(result.partial, true);
  assert.equal(result.continuable, false, "the walk ended on a host error, not on its own budget");
});

test("a cursor the host rejects does not leave the search continuable", async () => {
  const at = index => Date.UTC(2026, 2, 10, 1, 0, 0) + index * 60_000;
  const host = scriptedHost([{
    id: "claude-agent", title: "Claude build", lastUserMessageAt: at(2), updatedAt: at(2),
    respond: cursor => (cursor
      ? hostPage([], { staleCursor: true })
      : hostPage([timelineEntry("needle tail", at(2), 3, "m3")], { hasOlder: true, startCursor: { epoch: "e1", seq: 2 } })),
  }]);
  const conversation = { id: "claude-agent", sessionId: null, title: "Claude build", lastActiveAt: at(2) };
  timelineModule.clearTimelineSearchCache();
  const result = await timelineModule.collectTimelineSearchMessages(host.paseo, [conversation], { maxPages: 4 });
  assert.equal(result.partial, true);
  assert.equal(result.continuable, false, "a cursor the host rejects is not one another search can page from");
});

test("a cursor that does not move ends the walk instead of spending the page budget", async () => {
  const at = index => Date.UTC(2026, 2, 10, 1, 0, 0) + index * 60_000;
  const same = { epoch: "e1", seq: 2 };
  const host = scriptedHost([{
    id: "claude-agent", title: "Claude build", lastUserMessageAt: at(2), updatedAt: at(2),
    respond: () => hostPage(
      [timelineEntry("needle same page", at(2), 3, "m3")],
      { hasOlder: true, startCursor: same },
    ),
  }]);
  const conversation = { id: "claude-agent", sessionId: null, title: "Claude build", lastActiveAt: at(2) };
  timelineModule.clearTimelineSearchCache();
  const result = await timelineModule.collectTimelineSearchMessages(host.paseo, [conversation], { maxPages: 4 });
  assert.equal(result.partial, true);
  assert.equal(result.continuable, false, "the host keeps handing back the cursor it was asked with");
  assert.equal(host.reads.get("claude-agent").length, 2,
    "one page past the tail showed the cursor did not move; the remaining budget is not spent on it");
});

test("a conversation with a coverage gap only is partial but cannot be continued", async t => {
  const earlyAt = Date.UTC(2026, 2, 10, 3, 0, 0);
  const lateAt = Date.UTC(2026, 2, 12, 3, 0, 0);
  const entries = [agentEntry({
    id: "claude-agent", title: "Claude build", provider: "claude",
    runtimeInfo: { sessionId: null },
    updatedAt: new Date(lateAt).toISOString(),
    lastUserMessageAt: new Date(earlyAt).toISOString(),
  })];
  const timelines = new Map([[
    "claude-agent",
    [{ entries: [timelineEntry("needle latest turn", lateAt, 2, "m2")], hasOlder: false }],
  ]]);
  const handlers = register(t, { root: createRoot(t, []), home: createHome(t) });
  timelineModule.clearTimelineSearchCache();
  const result = await search(handlers, "earlyword", "UTC", fakePaseo([directoryPage(entries)], timelines));
  assert.equal(result.total, 0);
  assert.equal(result.timelinePartial, true, "the directory knows a message the timeline did not return");
  assert.deepEqual(result.timelinePartialConversations, [{ agentId: "claude-agent", title: "Claude build" }]);
  assert.equal(result.timelineContinuable, false,
    "the timeline is read to its beginning; another search returns the same rows");
});

test("a coverage gap leaves the search continuable only while a long conversation beside it has pages left", async t => {
  const earlyAt = Date.UTC(2026, 2, 10, 3, 0, 0);
  const lateAt = Date.UTC(2026, 2, 12, 3, 0, 0);
  const at = index => Date.UTC(2026, 2, 1, 0, 0, 0) + index * 60_000;
  const longRows = Array.from({ length: 30 }, (_, index) => ({
    seq: index + 1, text: `needle long ${index + 1}`, at: at(index), id: `l${index + 1}`,
  }));
  const host = scriptedHost([
    {
      id: "gap", title: "Gap chat", lastUserMessageAt: earlyAt, updatedAt: lateAt,
      respond: () => hostPage([timelineEntry("needle gap turn", lateAt, 2, "g2")], { hasOlder: false }),
    },
    {
      id: "long", title: "Long chat", lastUserMessageAt: at(29), updatedAt: at(29),
      respond: pagedResponder(longRows, { pageSize: 2 }),
    },
  ]);
  const handlers = register(t, { root: createRoot(t, []), home: createHome(t) });
  timelineModule.clearTimelineSearchCache();
  const first = await search(handlers, "needle", "UTC", host.paseo);
  assert.equal(first.timelinePartial, true);
  assert.deepEqual(first.timelinePartialConversations.map(item => item.agentId), ["long", "gap"],
    "the timeline's own partial list first, then the coverage gaps");
  assert.equal(first.timelineContinuable, true, "the long conversation was cut short by the page budget");

  const second = await search(handlers, "needle", "UTC", host.paseo);
  assert.equal(second.timelinePartial, true, "the gap conversation is still named");
  assert.deepEqual(second.timelinePartialConversations.map(item => item.agentId), ["gap"]);
  assert.equal(second.timelineContinuable, false,
    "the long conversation is complete; the gap alone is not something another search gets past");
});
