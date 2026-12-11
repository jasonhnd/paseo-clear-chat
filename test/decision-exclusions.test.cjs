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
const archiveModule = tsModules.load(join(repositoryRoot, "server/history-archive.ts"));
const rpcModule = tsModules.load(join(repositoryRoot, "server/history-rpc.ts"));
const exclusionsServer = tsModules.load(join(repositoryRoot, "server/decision-exclusions.ts"));
const exclusionsShared = tsModules.load(join(repositoryRoot, "shared/decision-exclusions.ts"));
const recallServer = tsModules.load(join(repositoryRoot, "server/decision-recall.ts"));
const projectTool = tsModules.load(join(repositoryRoot, "server/project-decisions-tool.ts"));
const weekModule = tsModules.load(join(repositoryRoot, "shared/decision-week.ts"));
const weekLoadModule = tsModules.load(join(repositoryRoot, "client/my-messages-decision-week.ts"));

/**
 * The read points this file covers, one test group each:
 * 1. the decision counts (`history.days`), 2. the day list (`history.day` + its excluded list),
 * 3. the week list and both exports, 4. "decided here" (`decisions.for-agent`), 5. "this
 * project" / the agent's project-decisions tool, 6. the "last time" hint (`decisions.recall`),
 * 7. search (the decision hit leaves, the original message stays), 8. the store itself: no
 * decision or message is rewritten, a background re-scan cannot revive an entry, restore puts
 * the record back, an unreadable table is a failed read, and the same sentence in another
 * conversation is untouched.
 */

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
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-exclusions-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Paseo home must live outside the repository");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function createRoot(t) {
  const root = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-exclusions-hermes-"));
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

function agentEntry(overrides = {}) {
  return {
    agent: {
      id: "agent-a",
      provider: "hermes",
      title: "Plan talk",
      updatedAt: new Date(ANSWER_AT).toISOString(),
      lastUserMessageAt: new Date(ANSWER_AT).toISOString(),
      labels: {},
      runtimeInfo: { sessionId: "s1" },
      ...overrides,
    },
    project: {},
  };
}

function timelineEntry(type, text, at, seq) {
  return {
    timestamp: new Date(at).toISOString(),
    seqStart: seq,
    item: type === "user"
      ? { type: "user_message", text, messageId: `m-${seq}` }
      : { type: "assistant_message", text, messageId: `m-${seq}` },
  };
}

function fakePaseo(clientMessageId, entries) {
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
                entries: entries ?? [timelineEntry("assistant", REPLY, CARD_AT, 1), user],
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

function register(t, home, hermes, files) {
  const handlers = new Map();
  const archive = new archiveModule.HistoryArchive({ home, files, now: () => NOW });
  const server = { handle(contract, handler) { handlers.set(contract.name, handler); } };
  const registered = rpcModule.registerHistoryHandlers(
    server,
    { root: hermes, home, archive, now: () => NOW, log: () => {} },
  );
  assert.equal(registered, true);
  assert.equal(exclusionsServer.registerDecisionExclusions(server, archive), true);
  handlers.archive = archive;
  return handlers;
}

const DAY_INPUT = { day: "2026-12-01", timeZone: "Asia/Tokyo" };

function storeFile(home, name = "decisions-2026-12.json") {
  return join(home, "plugin-data", "clear-chat", "history", name);
}

function exclusionsFile(home) {
  return storeFile(home, exclusionsShared.DECISION_EXCLUSIONS_FILE);
}

function record(overrides = {}) {
  const base = {
    key: archiveModule.decisionKey("agent-a", "msg-1", ANSWER_AT, 1),
    agentId: "agent-a",
    title: "Plan talk",
    at: ANSWER_AT,
    messageId: "msg-1",
    question: 1,
    questionTitle: "Which plan?",
    letter: "A",
    optionText: "Basic",
    note: null,
    source: "card",
    unmatched: false,
    text: "1A",
  };
  return { ...base, ...overrides };
}

function cardQuestion() {
  return {
    text: "Which plan?",
    options: [{ letter: "A", text: "Basic" }, { letter: "B", text: "Pro" }],
  };
}

/** Every file under the archive directory with its bytes hashed. */
function directoryHashes(home) {
  const directory = join(home, "plugin-data", "clear-chat", "history");
  if (!fs.existsSync(directory)) return {};
  return Object.fromEntries(fs.readdirSync(directory).sort().map(name => {
    const path = join(directory, name);
    const stat = fs.statSync(path);
    return [name, stat.isFile() ? createHash("sha256").update(fs.readFileSync(path)).digest("hex") : "dir"];
  }));
}

function weekWords() {
  return {
    chose: (letter, text) => `chose ${letter}: ${text}`,
    unmatched: answer => `answered ${answer} (question not matched)`,
    note: note => `added: ${note}`,
  };
}

test("the store moves a record between the count and the excluded list without rewriting it", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home, now: () => NOW });
  const kept = record();
  const dropped = record({
    key: archiveModule.decisionKey("agent-a", "msg-2", ANSWER_AT + 1000, 1),
    messageId: "msg-2", at: ANSWER_AT + 1000, letter: "B", optionText: "Pro", text: "1B",
  });
  await archive.mergeDecisions([kept, dropped]);
  const decisionBytes = fs.readFileSync(storeFile(home), "utf8");
  const revision = archive.decisionRevision;

  const excluded = await archive.setDecisionExclusion(dropped.key, true);
  assert.deepEqual(excluded, { key: dropped.key, excluded: true, changed: true });
  assert.equal(archive.decisionRevision, revision + 1, "a cached ledger copy re-reads after the write");

  const read = await archive.readDecisions();
  assert.deepEqual(read.decisions.map(row => row.key), [kept.key], "the count keeps only the active record");
  assert.deepEqual(read.excluded.map(row => row.key), [dropped.key]);
  assert.equal(fs.readFileSync(storeFile(home), "utf8"), decisionBytes,
    "no decision record was rewritten or deleted");
  const table = JSON.parse(fs.readFileSync(exclusionsFile(home), "utf8"));
  assert.equal(table.version, exclusionsShared.DECISION_EXCLUSIONS_VERSION);
  assert.deepEqual(Object.keys(table.exclusions), [dropped.key]);
  assert.equal(typeof table.exclusions[dropped.key].excludedAt, "number");
  assert.equal(JSON.stringify(table).includes("Basic"), false, "the table stores no sentence or option");
  assert.equal(JSON.stringify(table).includes("1B"), false);

  const restored = await archive.setDecisionExclusion(dropped.key, false);
  assert.equal(restored.changed, true);
  const back = await archive.readDecisions();
  assert.equal(back.decisions.length, 2);
  assert.deepEqual(back.excluded, []);
  // Restoring is idempotent: the same state again writes nothing.
  assert.equal((await archive.setDecisionExclusion(dropped.key, false)).changed, false);
});

test("a background re-scan of the same key cannot revive an excluded decision", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home, now: () => NOW });
  const original = record();
  await archive.mergeDecisions([original]);
  assert.equal((await archive.setDecisionExclusion(original.key, true)).changed, true);

  // The sweep reads the same utterance again, now with a corrected note: same key, newer words.
  const rescan = { ...original, text: "1A use the simple one", note: "use the simple one" };
  await archive.mergeDecisions([rescan]);
  const read = await archive.readDecisions();
  assert.deepEqual(read.decisions, [], "the excluded key stays out of the count");
  assert.equal(read.excluded.length, 1);
  assert.equal(read.excluded[0].note, "use the simple one", "the record itself still follows the source");
  // A later change chain naming the excluded record must not silently make it active again.
  const later = record({
    key: archiveModule.decisionKey("agent-a", "msg-3", ANSWER_AT + 2000, 1),
    messageId: "msg-3", at: ANSWER_AT + 2000, letter: "B", optionText: "Pro", text: "1B",
    supersedes: original.key,
    changedFrom: { letter: "A", at: ANSWER_AT },
  });
  await archive.mergeDecisions([{ ...original, supersededBy: { key: later.key, letter: "B", at: later.at } }, later]);
  const after = await archive.readDecisions();
  assert.equal(after.decisions.some(row => row.key === original.key), false,
    "the excluded record did not become active through the change chain");
  assert.equal(after.excluded.some(row => row.key === original.key), true);
});

test("only a stored, identified, card-typed, unchained record can be excluded", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home, now: () => NOW });
  const missing = await archive.setDecisionExclusion("no-such-key", true);
  assert.equal(missing.changed, false);
  assert.equal(missing.reason, "not-found");

  const sent = record({
    key: archiveModule.decisionKey("agent-a", "m-sent", ANSWER_AT + 1000, 1),
    messageId: "m-sent", at: ANSWER_AT + 1000, cardSent: true,
  });
  const noId = record({
    key: archiveModule.decisionKey("agent-a", null, ANSWER_AT + 2000, 1),
    messageId: null, at: ANSWER_AT + 2000,
  });
  const older = record({
    key: archiveModule.decisionKey("agent-a", "m-old", ANSWER_AT + 3000, 1),
    messageId: "m-old", at: ANSWER_AT + 3000,
  });
  const change = record({
    key: archiveModule.decisionKey("agent-a", "m-new", ANSWER_AT + 4000, 1),
    messageId: "m-new", at: ANSWER_AT + 4000, letter: "B", optionText: "Pro", text: "1B",
    supersedes: older.key,
    changedFrom: { letter: "A", at: older.at },
  });
  const plain = record({
    key: archiveModule.decisionKey("agent-a", "m-plain", ANSWER_AT + 5000, 1),
    messageId: "m-plain", at: ANSWER_AT + 5000,
  });
  // An older record can carry a card-send shaped id without the flag; the id itself is evidence.
  const sendId = record({
    key: archiveModule.decisionKey("agent-a", "clear-chat-answer:1796095800000:old", ANSWER_AT + 6000, 1),
    messageId: "clear-chat-answer:1796095800000:old", at: ANSWER_AT + 6000,
  });
  await archive.mergeDecisions([
    sent, noId, { ...older, supersededBy: { key: change.key, letter: "B", at: change.at } }, change, plain, sendId,
  ]);

  assert.equal((await archive.setDecisionExclusion(sent.key, true)).reason, "not-eligible",
    "a card send is proof, not a misread");
  assert.equal((await archive.setDecisionExclusion(sendId.key, true)).reason, "not-eligible",
    "a card-send shaped message id is evidence even without the flag");
  assert.equal((await archive.setDecisionExclusion(noId.key, true)).reason, "not-eligible",
    "an instant-keyed record has no stable identity to bind an exclusion to");
  assert.equal((await archive.setDecisionExclusion(older.key, true)).reason, "not-eligible",
    "the replaced half of a change chain is not excludable");
  assert.equal((await archive.setDecisionExclusion(change.key, true)).reason, "not-eligible",
    "the replacing half of a change chain is not excludable either");
  assert.equal(fs.existsSync(exclusionsFile(home)), false, "a refused exclusion writes nothing");
  // An ordinary record in the same store still works.
  assert.equal((await archive.setDecisionExclusion(plain.key, true)).changed, true);
});

test("an unreadable exclusion table is a failed decision read, not an empty ledger", async t => {
  const home = createHome(t);
  const hermes = createRoot(t);
  fs.mkdirSync(dirname(storeFile(home)), { recursive: true });
  const archive = new archiveModule.HistoryArchive({ home, now: () => NOW });
  await archive.mergeDecisions([record()]);
  fs.writeFileSync(exclusionsFile(home), "{ this is not the table");

  const read = await archive.readDecisions();
  assert.equal(read.cacheError, true);
  assert.deepEqual(read.decisions, [], "an unclassified record is not presented as a decision");
  assert.deepEqual(read.excluded, []);

  const handlers = register(t, home, hermes);
  const days = await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });
  assert.equal(days.decisionDays, undefined, "the count is unknown, not zero");
  const detail = await handlers.get("history.day")(DAY_INPUT, { paseo: fakePaseo() });
  assert.equal(detail.decisions, undefined);
  assert.equal(detail.excludedDecisions, undefined);
  await assert.rejects(handlers.get("decisions.for-agent")({ agentId: "agent-a" }),
    /Could not read conversation decisions/);

  const tool = projectTool.createProjectDecisionTool({
    ledger: recallServer.createDecisionLedger({ archive, log: () => {} }),
    now: () => NOW,
    log: () => {},
  });
  const answer = await tool.execute({ days: 90 }, { agent: { cwd: "/work/alpha" }, paseo: {} });
  assert.equal(answer.isError, true);
  assert.match(answer.text, /could not read/i);
});

test("the day count drops on exclusion and the day read names the excluded record", async t => {
  const home = createHome(t);
  const hermes = createRoot(t);
  const handlers = register(t, home, hermes);
  const days = () => handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });
  const day = () => handlers.get("history.day")(DAY_INPUT, { paseo: fakePaseo() });

  const before = await days();
  assert.deepEqual(before.decisionDays, [{ day: "2026-12-01", count: 1 }]);
  const detail = await day();
  assert.equal(detail.decisions.length, 1);
  assert.deepEqual(detail.excludedDecisions, []);
  assert.equal(detail.decisions[0].identified, true, "the record carries a stable id");
  const key = detail.decisions[0].key;

  const written = await handlers.get("decisions.exclusions.set")({ key, excluded: true });
  assert.deepEqual(written, { key, excluded: true, changed: true });

  const after = await days();
  assert.deepEqual(after.decisionDays, [], "the day's decision count is zero, not stale");
  assert.deepEqual(after.days, before.days, "message counts never move with a decision exclusion");
  const excludedDay = await day();
  assert.deepEqual(excludedDay.decisions, []);
  assert.equal(excludedDay.excludedDecisions.length, 1);
  assert.equal(excludedDay.excludedDecisions[0].key, key);
  assert.equal(excludedDay.excludedDecisions[0].text, "1A", "the original sentence stays readable");
  assert.equal(excludedDay.excludedDecisions[0].questionTitle, "Which plan?");
  assert.equal(excludedDay.excludedDecisions[0].optionText, "Basic");
  assert.deepEqual(excludedDay.rows.map(row => row.text), ["1A"], "the message list is untouched");

  const restored = await handlers.get("decisions.exclusions.set")({ key, excluded: false });
  assert.equal(restored.changed, true);
  assert.deepEqual((await days()).decisionDays, [{ day: "2026-12-01", count: 1 }]);
  assert.equal((await day()).decisions.length, 1);
});

test("search drops the decision hit but still finds the original words", async t => {
  const home = createHome(t);
  const hermes = createRoot(t);
  const handlers = register(t, home, hermes);
  const search = query => handlers.get("history.search")({ query, timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });
  // A page open is what scans and stores the decision; the day and search reads are read-only.
  await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });

  const asDecision = await search("Basic");
  assert.equal(asDecision.total, 1);
  assert.equal(asDecision.results[0].kind, "decision");

  const key = (await handlers.get("history.day")(DAY_INPUT, { paseo: fakePaseo() })).decisions[0].key;
  await handlers.get("decisions.exclusions.set")({ key, excluded: true });

  const noDecision = await search("Basic");
  assert.equal(noDecision.total, 0, "the option text no longer matches a decision");
  const stillThere = await search("1A");
  assert.equal(stillThere.total, 1);
  assert.equal(stillThere.results[0].kind, "message");
  assert.equal(stillThere.results[0].text, "1A", "the original message is still searchable");
  // The search did not fail: an exclusion is not a read error.
  assert.equal(noDecision.archiveError, false);
});

test("decided here and the last-time hint stop offering an excluded answer", async t => {
  const home = createHome(t);
  const hermes = createRoot(t);
  const handlers = register(t, home, hermes);
  const paseo = fakePaseo();
  await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo });
  const key = (await handlers.get("history.day")(DAY_INPUT, { paseo })).decisions[0].key;

  const here = await handlers.get("decisions.for-agent")({ agentId: "agent-a" });
  assert.equal(here.decisions.length, 1);

  await handlers.get("decisions.exclusions.set")({ key, excluded: true });
  const after = await handlers.get("decisions.for-agent")({ agentId: "agent-a" });
  assert.deepEqual(after.decisions, [], "this conversation no longer lists it");

  await handlers.get("decisions.exclusions.set")({ key, excluded: false });
  assert.equal((await handlers.get("decisions.for-agent")({ agentId: "agent-a" })).decisions.length, 1);
});

test("this project's related line stops offering an excluded answer", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home, now: () => NOW });
  const question = {
    text: "Which plan for the database migration?",
    options: [{ letter: "A", text: "Basic rollout" }, { letter: "B", text: "Pro rollout" }],
  };
  const row = record({
    messageId: "m-related",
    key: archiveModule.decisionKey("agent-b", "m-related", ANSWER_AT, 1),
    agentId: "agent-b",
    project: "/work/alpha",
    questionTitle: "Which plan for the database migration?",
    cardQuestion: question,
    optionText: "Basic rollout",
  });
  await archive.mergeDecisions([row]);
  const server = { handlers: new Map(), handle(contract, handler) { this.handlers.set(contract.name, handler); } };
  assert.equal(rpcModule.registerHistoryHandlers(server, { home, archive, now: () => NOW, log: () => {} }), true);
  const call = () => server.handlers.get("decisions.for-agent")({
    agentId: "agent-a",
    project: "/work/alpha",
    questions: [{
      text: "Please plan the database migration",
      options: [{ letter: "A", text: "Basic rollout" }, { letter: "B", text: "Pro rollout" }],
    }],
  });

  assert.equal((await call()).related.length, 1, "another conversation's related answer is offered before the exclusion");
  assert.equal((await archive.setDecisionExclusion(row.key, true)).changed, true);
  assert.deepEqual((await call()).related, [], "an excluded answer is not offered as this project's decision");
  assert.equal((await archive.setDecisionExclusion(row.key, false)).changed, true);
  assert.equal((await call()).related.length, 1);
});

test("the last-time hint skips an excluded answer and returns after restore", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home, now: () => NOW });
  const question = cardQuestion();
  const row = record({
    messageId: "m-recall",
    key: archiveModule.decisionKey("agent-a", "m-recall", ANSWER_AT, 1),
    project: "/work/alpha",
    cardQuestion: question,
  });
  await archive.mergeDecisions([row]);
  const server = { handlers: new Map(), handle(contract, handler) { this.handlers.set(contract.name, handler); } };
  assert.equal(recallServer.registerDecisionRecall(server, { archive, now: () => NOW, log: () => {} }), true);
  const call = () => server.handlers.get("decisions.recall")({
    project: "/work/alpha",
    agentId: "agent-b",
    at: NOW,
    questions: [{ text: "Which plan?", options: question.options }],
  });

  assert.equal((await call()).matches.length, 1, "the earlier answer is offered before the exclusion");
  assert.equal((await archive.setDecisionExclusion(row.key, true)).changed, true);
  assert.deepEqual((await call()).matches, [], "an excluded answer is not offered as last time");
  assert.equal((await archive.setDecisionExclusion(row.key, false)).changed, true);
  assert.equal((await call()).matches.length, 1);
});

test("the project decisions tool and the week list and exports leave the excluded row out", async t => {
  const home = createHome(t);
  const hermes = createRoot(t);
  const handlers = register(t, home, hermes);
  const paseo = fakePaseo();
  await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo });
  const key = (await handlers.get("history.day")(DAY_INPUT, { paseo })).decisions[0].key;
  const project = "/work/alpha";
  const archive = handlers.archive;
  // The scan writes the project as the conversation's cwd; the record above may carry none, so
  // store one naming this project to exercise the agent tool and the week's project grouping.
  await archive.mergeDecisions([record({
    messageId: "m-proj",
    key: archiveModule.decisionKey("agent-a", "m-proj", ANSWER_AT + 60_000, 1),
    at: ANSWER_AT + 60_000,
    project,
    cardQuestion: cardQuestion(),
  })]);

  const tool = projectTool.createProjectDecisionTool({
    ledger: recallServer.createDecisionLedger({ archive, log: () => {} }),
    now: () => NOW,
    log: () => {},
  });
  const runTool = () => tool.execute({ days: 90 }, { agent: { cwd: project }, paseo: {} });
  const beforeTool = await runTool();
  assert.ok(beforeTool.text.includes("Which plan?"), beforeTool.text);
  assert.ok(beforeTool.text.includes("Basic"), beforeTool.text);

  // The week reads the same day answers the calendar does, then groups and exports them.
  const weekOf = () => {
    const history = {
      async day(day) {
        const snapshot = await handlers.get("history.day")({ day, timeZone: "Asia/Tokyo" }, { paseo });
        return { status: "ready", snapshot };
      },
    };
    const weekStart = weekModule.weekStartOf("2026-12-01");
    return weekLoadModule.loadDecisionWeek(history, weekStart, "2026-12-01");
  };
  const exportedWeek = load => weekModule.groupDecisionWeek(load.days, day => day);
  const beforeWeek = exportedWeek(await weekOf());
  const beforeMarkdown = weekModule.formatWeekMarkdown(
    { title: "Week", untitled: "Untitled", days: beforeWeek }, weekWords(),
  );
  const beforeCsv = weekModule.formatWeekCsv({ days: beforeWeek, untitled: "Untitled" });
  assert.ok(beforeMarkdown.includes("Basic"), beforeMarkdown);
  assert.ok(beforeCsv.includes("Basic"), beforeCsv);

  const projectKey = (await archive.readDecisions()).decisions.find(row => row.messageId === "m-proj").key;
  assert.equal((await archive.setDecisionExclusion(key, true)).changed, true);
  assert.equal((await archive.setDecisionExclusion(projectKey, true)).changed, true);

  const afterTool = await runTool();
  assert.equal(afterTool.text.includes("Which plan?"), false, afterTool.text);
  assert.equal(afterTool.text.includes("Basic"), false, afterTool.text);
  const afterWeek = exportedWeek(await weekOf());
  const afterMarkdown = weekModule.formatWeekMarkdown(
    { title: "Week", untitled: "Untitled", days: afterWeek }, weekWords(),
  );
  const afterCsv = weekModule.formatWeekCsv({ days: afterWeek, untitled: "Untitled" });
  assert.equal(afterMarkdown.includes("Basic"), false, "the week Markdown export omits it");
  assert.equal(afterCsv.includes("Basic"), false, "the week CSV export omits it");
  assert.equal(afterWeek.length, 0, "no day group survives when its only rows are excluded");
});

test("the same sentence in another conversation is not excluded with it", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home, now: () => NOW });
  const one = record({ messageId: "m-a", key: archiveModule.decisionKey("agent-a", "m-a", ANSWER_AT, 1) });
  const two = record({
    messageId: "m-b",
    key: archiveModule.decisionKey("agent-b", "m-b", ANSWER_AT, 1),
    agentId: "agent-b",
  });
  await archive.mergeDecisions([one, two]);
  await archive.setDecisionExclusion(one.key, true);
  const read = await archive.readDecisions();
  assert.deepEqual(read.decisions.map(row => row.agentId), ["agent-b"]);
  assert.deepEqual(read.excluded.map(row => row.agentId), ["agent-a"]);
  // A restore of the other key does not touch this one.
  await archive.setDecisionExclusion(two.key, true);
  const both = await archive.readDecisions();
  assert.deepEqual(both.decisions, []);
  assert.equal(both.excluded.length, 2);
});

test("the exclusion write touches no message file and no decision file", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home, now: () => NOW });
  await archive.mergeDecisions([record()]);
  await archive.merge([{ sessionId: "s1", agentId: "agent-a", at: ANSWER_AT, text: "1A" }], ["s1"], ["s1"]);
  const before = directoryHashes(home);
  const key = record().key;
  assert.equal((await archive.setDecisionExclusion(key, true)).changed, true);
  const after = directoryHashes(home);
  const added = Object.keys(after).filter(name => before[name] === undefined);
  const changed = Object.keys(after).filter(name => before[name] !== undefined && before[name] !== after[name]);
  assert.deepEqual(added, [exclusionsShared.DECISION_EXCLUSIONS_FILE], "only the exclusion table is new");
  assert.deepEqual(changed, [], "no message shard and no decision shard was rewritten");
});

test("a damaged exclusion table is kept, reported, and never rebuilt from an empty one", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home, now: () => NOW });
  const kept = record();
  const other = record({
    key: archiveModule.decisionKey("agent-a", "msg-2", ANSWER_AT + 1000, 1),
    messageId: "msg-2", at: ANSWER_AT + 1000, letter: "B", optionText: "Pro", text: "1B",
  });
  const later = record({
    key: archiveModule.decisionKey("agent-a", "msg-3", ANSWER_AT + 2000, 1),
    messageId: "msg-3", at: ANSWER_AT + 2000, letter: "B", optionText: "Pro", text: "1B",
  });
  await archive.mergeDecisions([kept, other, later]);
  assert.equal((await archive.setDecisionExclusion(kept.key, true)).changed, true);
  assert.equal((await archive.setDecisionExclusion(other.key, true)).changed, true);
  const goodTable = fs.readFileSync(exclusionsFile(home), "utf8");
  // A damaged table, as an interrupted write or a bad edit leaves it.
  const damaged = "{ \"version\": 1, \"exclusions\": ";
  fs.writeFileSync(exclusionsFile(home), damaged);

  // The client's write path is the real RPC handler over this real store: a restore must not
  // look done just because the answer carries no cacheError and no reason.
  const handlers = new Map();
  const server = { handle(contract, handler) { handlers.set(contract.name, handler); } };
  assert.equal(exclusionsServer.registerDecisionExclusions(server, archive), true);
  const historySource = tsModules.load(join(repositoryRoot, "client/history-source.ts"));
  const source = historySource.createHistorySource({
    days: async () => ({}),
    day: async () => ({}),
    exclusions: input => handlers.get("decisions.exclusions.set")(input),
  });
  assert.equal(await source.setExclusion(kept.key, false), false,
    "a restore over an unreadable table is not reported as done");

  // The unreadable table stays where it is: no renamed copy, no new table built from empty.
  assert.equal(fs.readFileSync(exclusionsFile(home), "utf8"), damaged,
    "the unreadable table is left untouched");
  assert.deepEqual(
    fs.readdirSync(dirname(exclusionsFile(home)))
      .filter(name => name.startsWith(`${exclusionsShared.DECISION_EXCLUSIONS_FILE}.bad-`)),
    [],
    "the table was not moved aside",
  );

  const restore = await archive.setDecisionExclusion(kept.key, false);
  assert.equal(restore.cacheError, true);
  assert.equal(restore.changed, false);
  const excludeAnother = await archive.setDecisionExclusion(later.key, true);
  assert.equal(excludeAnother.cacheError, true,
    "an exclusion over a damaged table may not silently drop the other entries");
  assert.equal(fs.readFileSync(exclusionsFile(home), "utf8"), damaged,
    "a refused write leaves the damaged table for a repair");

  const read = await archive.readDecisions();
  assert.equal(read.cacheError, true, "the exclusion state stays unknown, not empty");
  assert.deepEqual(read.decisions, []);
  assert.deepEqual(read.excluded, []);

  // After a repair, the two earlier exclusions are still in force; none re-entered the count.
  fs.writeFileSync(exclusionsFile(home), goodTable);
  const repaired = await archive.readDecisions();
  assert.equal(repaired.cacheError, false);
  assert.deepEqual(repaired.decisions.map(row => row.key), [later.key]);
  assert.deepEqual(repaired.excluded.map(row => row.key).sort(), [kept.key, other.key].sort());
});

test("one malformed entry fails the whole exclusion table instead of reactivating that record", async t => {
  const home = createHome(t);
  const hermes = createRoot(t);
  const archive = new archiveModule.HistoryArchive({ home, now: () => NOW });
  const first = record();
  const second = record({
    key: archiveModule.decisionKey("agent-a", "msg-2", ANSWER_AT + 1000, 1),
    messageId: "msg-2", at: ANSWER_AT + 1000, letter: "B", optionText: "Pro", text: "1B",
  });
  await archive.mergeDecisions([first, second]);
  assert.equal((await archive.setDecisionExclusion(first.key, true)).changed, true);
  assert.equal((await archive.setDecisionExclusion(second.key, true)).changed, true);

  // Both entries were excluded; one loses its instant while the rest of the file still
  // parses. Dropping only that entry used to make its record count as an active decision.
  const table = JSON.parse(fs.readFileSync(exclusionsFile(home), "utf8"));
  table.exclusions[second.key] = { excludedAt: "yesterday" };
  const damaged = JSON.stringify(table);
  fs.writeFileSync(exclusionsFile(home), damaged);

  const read = await archive.readDecisions();
  assert.equal(read.cacheError, true, "a partly unreadable table is a failed read");
  assert.deepEqual(read.decisions, [], "no record is presented as active while the table is unknown");
  assert.deepEqual(read.excluded, []);
  assert.equal(fs.readFileSync(exclusionsFile(home), "utf8"), damaged, "the read did not rewrite the table");

  // The caller's own read surface reports unknown too, not the surviving entry's count.
  const handlers = register(t, home, hermes);
  const days = await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo: fakePaseo() });
  assert.equal(days.decisionDays, undefined, "the day count is unknown, not the one readable entry");

  // Repairing the entry brings both exclusions back; nothing was lost. (The day read above
  // scanned and stored one more decision, which stays an ordinary active record.)
  table.exclusions[second.key] = { excludedAt: NOW };
  fs.writeFileSync(exclusionsFile(home), JSON.stringify(table));
  const repaired = await archive.readDecisions();
  assert.equal(repaired.cacheError, false);
  assert.deepEqual(repaired.excluded.map(row => row.key).sort(), [first.key, second.key].sort(),
    "both exclusions are back after the repair");
  assert.equal(repaired.decisions.some(row => row.key === first.key || row.key === second.key), false,
    "neither record re-entered the count");
});
