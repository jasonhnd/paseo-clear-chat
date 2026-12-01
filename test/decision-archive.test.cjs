const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { dirname, join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const archiveModule = tsModules.load(join(repositoryRoot, "server/history-archive.ts"));

const AT = Date.UTC(2026, 11, 1, 3, 30);
const NEXT_MONTH = Date.UTC(2027, 0, 2, 3, 30);

function createHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-decisions-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Paseo home must live outside the repository");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

/** A writer that records every file the archive really asked it to write. */
function countingFiles(extra = {}) {
  const writes = [];
  return {
    writes,
    files: {
      ...extra,
      writeFile: async (path, contents) => {
        writes.push(path);
        await fs.promises.writeFile(path, contents, { mode: 0o600 });
      },
    },
  };
}

function record(overrides = {}) {
  const base = {
    key: archiveModule.decisionKey("agent-a", "msg-1", AT, 1),
    agentId: "agent-a",
    title: "Plan talk",
    at: AT,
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

function decisionsFile(home, month = "2026-12") {
  return join(home, "plugin-data", "clear-chat", "history", `decisions-${month}.json`);
}

test("the key is the conversation, message and question, never the text", () => {
  const first = archiveModule.decisionKey("agent-a", "msg-1", AT, 1);
  assert.equal(first, archiveModule.decisionKey("agent-a", "msg-1", AT, 1));
  assert.notEqual(first, archiveModule.decisionKey("agent-a", "msg-1", AT, 2));
  assert.notEqual(first, archiveModule.decisionKey("agent-b", "msg-1", AT, 1));
  assert.notEqual(first, archiveModule.decisionKey("agent-a", "msg-2", AT, 1));
  // No host message id: the instant is the identity.
  assert.equal(
    archiveModule.decisionKey("agent-a", null, AT, 1),
    archiveModule.decisionKey("agent-a", null, AT, 1),
  );
});

test("a decision is stored under the month of its instant", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const merged = await archive.mergeDecisions([record(), record({ at: NEXT_MONTH, key: archiveModule.decisionKey("agent-a", "msg-2", NEXT_MONTH, 1), messageId: "msg-2" })]);
  assert.equal(merged.cacheError, false);
  assert.equal(merged.decisions.length, 2);
  const december = JSON.parse(fs.readFileSync(decisionsFile(home), "utf8"));
  assert.equal(december.version, archiveModule.DECISION_ARCHIVE_VERSION);
  assert.equal(december.decisions.length, 1);
  const january = JSON.parse(fs.readFileSync(decisionsFile(home, "2027-01"), "utf8"));
  assert.equal(january.decisions.length, 1);
  assert.deepEqual((await archive.readDecisions(["2027-01"])).decisions.map(entry => entry.key),
    [archiveModule.decisionKey("agent-a", "msg-2", NEXT_MONTH, 1)]);
});

test("merging the same exchange twice keeps one record and writes nothing the second time", async t => {
  const home = createHome(t);
  const { writes, files } = countingFiles();
  const archive = new archiveModule.HistoryArchive({ home, files });
  await archive.mergeDecisions([record()]);
  await archive.mergeDecisions([record()]);
  const store = JSON.parse(fs.readFileSync(decisionsFile(home), "utf8"));
  assert.equal(store.decisions.length, 1);
  assert.equal(writes.filter(path => path.includes("decisions-2026-12.json")).length, 1,
    "the second merge found nothing to change and wrote no file");
});

test("editing the source message updates its record instead of adding one", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  await archive.mergeDecisions([record({ text: "1A", note: null })]);
  await archive.mergeDecisions([record({ text: "1A use the simple one", note: "use the simple one" })]);
  const store = JSON.parse(fs.readFileSync(decisionsFile(home), "utf8"));
  assert.equal(store.decisions.length, 1, "the key ignores the text, so a rewrite replaces the record");
  assert.equal(store.decisions[0].text, "1A use the simple one");
  assert.equal(store.decisions[0].note, "use the simple one");
});

test("a background merge and an RPC merge of the same records write once", async t => {
  const home = createHome(t);
  const { writes, files } = countingFiles();
  const archive = new archiveModule.HistoryArchive({ home, files });
  const records = [record(), record({
    key: archiveModule.decisionKey("agent-a", "msg-1", AT, 2),
    question: 2, questionTitle: "Which date?", letter: "B", optionText: "Tuesday", text: "1A 2B",
  })];
  // The two callers the plugin has: the timed run and a page open. They share one archive, so
  // one queue decides the order and the second merge sees the first one's write.
  await Promise.all([archive.mergeDecisions(records), archive.mergeDecisions(records)]);
  const store = JSON.parse(fs.readFileSync(decisionsFile(home), "utf8"));
  assert.equal(store.decisions.length, 2);
  assert.equal(writes.filter(path => path.includes("decisions-2026-12.json")).length, 1);
});

test("corrupt content is renamed aside and the archive keeps working", async t => {
  const home = createHome(t);
  const directory = dirname(decisionsFile(home));
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(decisionsFile(home), "{ this is not json");
  const archive = new archiveModule.HistoryArchive({ home });
  const read = await archive.readDecisions();
  assert.equal(read.decisions.length, 0);
  assert.equal(read.cacheError, true, "a read that promises a whole day cannot call this empty");
  const merged = await archive.mergeDecisions([record()]);
  assert.equal(merged.cacheError, false);
  assert.deepEqual(merged.decisions.map(entry => entry.key), [record().key]);
  const names = fs.readdirSync(directory);
  assert.equal(names.some(name => name.startsWith("decisions-2026-12.json.bad-")), true,
    "the damaged copy is kept for inspection");
});

test("a file that cannot be read is not renamed and the merge does not write", async t => {
  const home = createHome(t);
  const directory = dirname(decisionsFile(home));
  fs.mkdirSync(directory, { recursive: true });
  const original = JSON.stringify({ version: 1, decisions: [record()] });
  fs.writeFileSync(decisionsFile(home), original);
  const archive = new archiveModule.HistoryArchive({
    home,
    files: {
      readFile: async path => {
        if (path.endsWith("decisions-2026-12.json")) {
          throw Object.assign(new Error("permission denied"), { code: "EACCES" });
        }
        return fs.promises.readFile(path, "utf8");
      },
    },
  });
  const merged = await archive.mergeDecisions([record({ optionText: "Pro" })]);
  assert.equal(merged.cacheError, true);
  // The bytes on disk are untouched, and the file is still where it was.
  assert.equal(fs.readFileSync(decisionsFile(home), "utf8"), original);
  assert.deepEqual(fs.readdirSync(directory).filter(name => name.includes(".bad-")), []);
});

test("a valid file with a defective record is reported, not emptied", async t => {
  const home = createHome(t);
  const directory = dirname(decisionsFile(home));
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(decisionsFile(home), JSON.stringify({
    version: 1,
    decisions: [record(), { key: "bad", agentId: "agent-a", at: "not an instant" }],
  }));
  const archive = new archiveModule.HistoryArchive({ home });
  const read = await archive.readDecisions();
  assert.deepEqual(read.decisions.map(entry => entry.key), [record().key], "the good record is still usable");
  assert.equal(read.cacheError, true, "the file is not a complete answer");
});

test("a recent merge adds the rows of the days it read and keeps every other month", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const old = { sessionId: "s1", agentId: "agent-a", at: Date.UTC(2026, 9, 1, 3, 0), text: "October words" };
  const full = await archive.merge([old], ["s1"], []);
  assert.deepEqual(full.messages.map(message => message.text), ["October words"]);

  const recent = await archive.mergeRecent([
    { sessionId: "s1", agentId: "agent-a", at: AT, text: "December words" },
  ]);
  assert.deepEqual(recent.messages.map(message => message.text).sort(), ["December words", "October words"],
    "a day-scoped merge never removes another day's records");
  const again = await archive.mergeRecent([{ sessionId: "s1", agentId: "agent-a", at: AT, text: "December words" }]);
  assert.equal(again.cacheError, false);
  const months = JSON.parse(fs.readFileSync(join(home, "plugin-data", "clear-chat", "history", "meta.json"), "utf8"));
  assert.deepEqual(months.months, { "2026-10": 1, "2026-12": 1 });
});

test("a recent merge writes only the month it changed", async t => {
  const home = createHome(t);
  const { writes, files } = countingFiles();
  const archive = new archiveModule.HistoryArchive({ home, files });
  await archive.merge([{ sessionId: "s1", agentId: "agent-a", at: Date.UTC(2026, 9, 1, 3, 0), text: "October words" }], ["s1"], []);
  writes.length = 0;
  await archive.mergeRecent([{ sessionId: "s1", agentId: "agent-a", at: AT, text: "December words" }]);
  const monthWrites = writes.filter(path => path.includes("messages-"));
  assert.deepEqual(monthWrites.map(path => path.split(".json")[0].split("messages-")[1]), ["2026-12"],
    "the October shard was not rewritten");
});

test("a recent merge under another process's lock reads no shard", async t => {
  const home = createHome(t);
  const reads = [];
  const files = {
    readFile: async path => {
      reads.push(path);
      return fs.promises.readFile(path, "utf8");
    },
  };
  const archive = new archiveModule.HistoryArchive({ home, files });
  await archive.merge([{ sessionId: "s1", agentId: "agent-a", at: AT, text: "today" }], ["s1"], []);
  const directory = join(home, "plugin-data", "clear-chat", "history");
  // A fresh lock, as another plugin process would hold it.
  fs.writeFileSync(join(directory, ".lock"), JSON.stringify({ pid: 1, token: "other", at: Date.now() }));
  reads.length = 0;
  const merged = await archive.mergeRecent([{ sessionId: "s1", agentId: "agent-a", at: AT + 1000, text: "new" }]);
  assert.equal(merged.cacheError, true, "the merge could not take the lock");
  assert.deepEqual(reads.filter(path => path.includes("messages-")), [],
    "no shard was parsed before or after the lock");
  fs.rmSync(join(directory, ".lock"), { force: true });
});

test("the store reads back an answer letter beyond H", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const letterI = record({ key: archiveModule.decisionKey("agent-a", "msg-i", AT, 1), messageId: "msg-i", letter: "I", optionText: "my own plan" });
  const lower = record({ key: archiveModule.decisionKey("agent-a", "msg-lower", AT, 2), messageId: "msg-lower", question: 2, letter: "i" });
  const merged = await archive.mergeDecisions([letterI, lower]);
  assert.equal(merged.cacheError, false);
  const read = await archive.readDecisions();
  assert.deepEqual(read.decisions.map(entry => entry.letter), ["I"], "a lowercase letter is not a stored answer");
  assert.equal(read.decisions[0].optionText, "my own plan");
});

test("an ambiguous bare-letter decision survives the archive and copies as ambiguous", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const ambiguous = record({
    key: archiveModule.decisionKey("agent-a", "msg-a", AT, 0),
    messageId: "msg-a",
    question: 0,
    questionTitle: null,
    letter: "A",
    optionText: null,
    unmatched: true,
    ambiguousQuestions: 2,
    text: "a",
  });
  const merged = await archive.mergeDecisions([ambiguous]);
  assert.equal(merged.cacheError, false);
  const read = await archive.readDecisions();
  assert.deepEqual(read.decisions.map(entry => [entry.question, entry.letter, entry.unmatched, entry.ambiguousQuestions]),
    [[0, "A", true, 2]]);
  const ledger = tsModules.load(join(repositoryRoot, "shared/decision-ledger.ts"));
  const copy = ledger.formatDecisionCopy(read.decisions[0], "2026-12-01", "12:30", "Plan talk", {
    chose: (letter, text) => `chose ${letter}: ${text}`,
    unmatched: answer => `answered ${answer} (question not matched)`,
    ambiguous: (answer, count) => `answered ${answer} (${count} questions, cannot tell which one)`,
    note: note => `added: ${note}`,
  });
  assert.equal(copy, "2026-12-01 12:30 〈Plan talk〉 answered A (2 questions, cannot tell which one)");
});

test("a question zero that is not unmatched is refused by the store", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const bad = record({ question: 0, unmatched: false });
  const merged = await archive.mergeDecisions([bad]);
  assert.equal(merged.decisions.length, 0, "a record with no question and no unmatched flag is not a decision");
  assert.equal(fs.existsSync(decisionsFile(home)), false);
});
