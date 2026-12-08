const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { dirname, join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const backfillModule = tsModules.load(join(repositoryRoot, "server/decision-backfill.ts"));
const archiveModule = tsModules.load(join(repositoryRoot, "server/history-archive.ts"));
const background = tsModules.load(join(repositoryRoot, "server/background-archive.ts"));

const REPLY = [
  "**1）Which plan?**",
  "A. Basic",
  "B. Pro",
  "",
  "Reply with 1A.",
].join("\n");
const NOW = Date.UTC(2026, 11, 1, 11, 0); // 2026-12-01 20:00 in Tokyo
// 2026-11-20 12:30 in Tokyo, inside the sweep and before yesterday.
const ANSWER_AT = Date.UTC(2026, 10, 20, 3, 30);
const CARD_AT = Date.UTC(2026, 10, 20, 3, 0);

function createHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-backfill-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Paseo home must live outside the repository");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

/** A Hermes database with one session, so the background message read has something to open. */
function createRoot(t) {
  const root = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-backfill-hermes-"));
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

function conversation(index, lastActiveAt = ANSWER_AT) {
  return {
    id: `agent-${String(index).padStart(2, "0")}`,
    sessionId: `session-${index}`,
    title: `Talk ${index}`,
    lastActiveAt,
  };
}

function agentEntry(lastAt = ANSWER_AT) {
  return {
    agent: {
      id: "agent-00",
      title: "Talk 0",
      updatedAt: new Date(lastAt).toISOString(),
      lastUserMessageAt: new Date(lastAt).toISOString(),
      labels: {},
      runtimeInfo: { sessionId: "s1" },
    },
  };
}

/** A directory whose every conversation answers one card on 20 November. */
function fakePaseo(conversations, { fail = new Set() } = {}) {
  const reads = [];
  return {
    reads,
    agents: {
      async list() {
        return {
          entries: conversations.map(value => ({
            agent: {
              id: value.id,
              title: value.title,
              updatedAt: new Date(value.lastActiveAt).toISOString(),
              lastUserMessageAt: new Date(value.lastActiveAt).toISOString(),
              labels: {},
              runtimeInfo: { sessionId: value.sessionId },
            },
          })),
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref(id) {
        return {
          timeline: {
            async refetch() {
              reads.push(id);
              if (fail.has(id)) throw new Error("timeline unavailable");
              return {
                entries: [
                  { timestamp: new Date(CARD_AT).toISOString(), seqStart: 1, item: { type: "assistant_message", text: REPLY, messageId: `${id}-card` } },
                  { timestamp: new Date(ANSWER_AT).toISOString(), seqStart: 2, item: { type: "user_message", text: "1A", messageId: `${id}-answer` } },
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

function options(archive, paseo, conversations, extra = {}) {
  return {
    archive,
    paseo,
    conversations,
    now: NOW,
    timeZone: "Asia/Tokyo",
    log: () => {},
    ...extra,
  };
}

function decisionsFile(home) {
  return join(home, "plugin-data", "clear-chat", "history", "decisions-2026-11.json");
}

test("the sweep reads a fixed batch per run and finishes with the rest", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = Array.from({ length: 25 }, (_, index) => conversation(index));
  const paseo = fakePaseo(conversations);

  const first = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 20 }));
  assert.equal(first.scanned, 20);
  assert.equal(first.remaining, 5);
  assert.equal(first.complete, false);
  assert.equal(paseo.reads.length, 20, "one read per conversation, not one for the whole list");
  const stored = JSON.parse(fs.readFileSync(decisionsFile(home), "utf8"));
  assert.equal(stored.decisions.length, 20);

  const second = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 20 }));
  assert.equal(second.scanned, 5);
  assert.equal(second.remaining, 0);
  assert.equal(second.complete, true);
  assert.equal(second.pendingThroughDay, null);
  const all = JSON.parse(fs.readFileSync(decisionsFile(home), "utf8"));
  assert.equal(all.decisions.length, 25);
});

test("the place it reached survives a restart", async t => {
  const home = createHome(t);
  const conversations = Array.from({ length: 6 }, (_, index) => conversation(index));
  const paseo = fakePaseo(conversations);
  const first = await backfillModule.runDecisionBackfill(options(new archiveModule.HistoryArchive({ home }), paseo, conversations, { batchSize: 4 }));
  assert.equal(first.remaining, 2);

  // A new process over the same home: it reads the file and starts where the last run stopped.
  const restarted = new archiveModule.HistoryArchive({ home });
  paseo.reads.length = 0;
  const second = await backfillModule.runDecisionBackfill(options(restarted, paseo, conversations, { batchSize: 4 }));
  assert.equal(second.scanned, 2, "only the two conversations left were read");
  assert.equal(second.complete, true);
  assert.deepEqual([...new Set(paseo.reads)], ["agent-04", "agent-05"]);
});

test("a finished sweep reads no timeline again", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0), conversation(1)];
  const paseo = fakePaseo(conversations);
  await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  paseo.reads.length = 0;
  const again = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(again.scanned, 0);
  assert.equal(again.complete, true);
  assert.deepEqual(paseo.reads, [], "a completed sweep stops reading");
});

test("a forced rescan writes no duplicate decision", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const paseo = fakePaseo(conversations);
  await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(JSON.parse(fs.readFileSync(decisionsFile(home), "utf8")).decisions.length, 1);

  // A process that was off for longer than the recent pass reaches drops its place and sweeps
  // the same conversation again; the decision key keeps it one record.
  const path = join(home, "plugin-data", "clear-chat", "history", "decisions-backfill.json");
  const stored = JSON.parse(fs.readFileSync(path, "utf8"));
  // A recent pass that last completed ten days ago: the days in between were never read.
  stored.recentDay = "2026-11-21";
  stored.gapResetDay = "2026-11-20";
  fs.writeFileSync(path, JSON.stringify(stored));
  const again = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 5 }));
  assert.equal(again.scanned, 1, "the gap dropped the place and the conversation was swept again");
  assert.equal(JSON.parse(fs.readFileSync(decisionsFile(home), "utf8")).decisions.length, 1);
});

test("a conversation whose timeline fails is retried after its wait, not every run", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0), conversation(1)];
  const fail = new Set(["agent-00"]);
  const paseo = fakePaseo(conversations, { fail });
  const first = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(first.scanned, 1);
  assert.equal(first.remaining, 1, "the failed conversation is still waiting, just not in this batch");
  assert.equal(first.complete, false, "a read waiting out its delay is not a finished sweep");
  // A run before the wait is over leaves the failed conversation alone.
  paseo.reads.length = 0;
  await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  assert.deepEqual(paseo.reads, [], "a failure younger than its wait is not retried");
  // The first run after the wait tries again, and the failure record goes with it.
  fail.clear();
  const later = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, {
    now: NOW + 24 * 60 * 60 * 1000,
  }));
  assert.equal(later.scanned, 1);
  assert.equal(later.complete, true);
});

test("a background sweep and an RPC merge of the same decisions write once", async t => {
  const home = createHome(t);
  const writes = [];
  const archive = new archiveModule.HistoryArchive({
    home,
    files: {
      writeFile: async (path, contents) => {
        writes.push(path);
        await fs.promises.writeFile(path, contents, { mode: 0o600 });
      },
    },
  });
  const conversations = [conversation(0)];
  const paseo = fakePaseo(conversations);
  await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 5 }));
  const stored = JSON.parse(fs.readFileSync(decisionsFile(home), "utf8")).decisions;
  const before = writes.filter(path => path.includes("decisions-2026-11.json")).length;
  assert.equal(before, 1);
  // The screen's merge and the sweep run together; both find nothing new and write nothing.
  await Promise.all([
    archive.mergeDecisions(stored.map(entry => ({ ...entry }))),
    backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 5 })),
  ]);
  assert.equal(writes.filter(path => path.includes("decisions-2026-11.json")).length, 1);
});

test("the day hint covers the days still waiting and clears when the sweep is done", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0), conversation(1)];
  const paseo = fakePaseo(conversations);

  const before = await backfillModule.backfillStatus(archive, conversations, NOW, "Asia/Tokyo");
  assert.equal(before.fromDay, "2026-11-01");
  assert.equal(before.pendingThroughDay, "2026-11-20", "the days up to the last waiting activity");

  await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  const after = await backfillModule.backfillStatus(archive, conversations, NOW, "Asia/Tokyo");
  assert.equal(after.pendingThroughDay, null, "a finished sweep claims no pending day");
});

test("a day older than the window is outside the hint's range", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const old = conversation(0, ANSWER_AT - 40 * 86_400_000);
  const status = await backfillModule.backfillStatus(archive, [old], NOW, "Asia/Tokyo");
  assert.equal(status.fromDay, "2026-11-01");
  assert.equal(status.pendingThroughDay, null, "a conversation last active 40 days ago is not in the sweep");
});

test("a directory with nothing in the window has nothing pending", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const status = await backfillModule.backfillStatus(archive, [], NOW, "Asia/Tokyo");
  assert.equal(status.pendingThroughDay, null);
  const run = await backfillModule.runDecisionBackfill(options(archive, fakePaseo([]), []));
  assert.equal(run.complete, true);
  assert.equal(run.scanned, 0);
});

test("a corrupt progress file starts the sweep over instead of failing", async t => {
  const home = createHome(t);
  const directory = dirname(decisionsFile(home));
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(join(directory, "decisions-backfill.json"), "{ not json");
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const run = await backfillModule.runDecisionBackfill(options(archive, fakePaseo(conversations), conversations));
  assert.equal(run.scanned, 1);
  const stored = JSON.parse(fs.readFileSync(join(directory, "decisions-backfill.json"), "utf8"));
  assert.equal(stored.version, 1);
  assert.equal(stored.covered["agent-00"] > 0, true);
});

test("a decision shard that cannot be written leaves the conversation open", async t => {
  const home = createHome(t);
  const directory = dirname(decisionsFile(home));
  fs.mkdirSync(directory, { recursive: true });
  // A readable file whose store cannot be updated: the merge answers cacheError and writes
  // nothing, so the conversation must not be marked as swept.
  fs.writeFileSync(decisionsFile(home), JSON.stringify({ version: 1, decisions: [] }));
  const archive = new archiveModule.HistoryArchive({
    home,
    files: {
      readFile: async path => {
        if (path.endsWith("decisions-2026-11.json")) {
          throw Object.assign(new Error("permission denied"), { code: "EACCES" });
        }
        return fs.promises.readFile(path, "utf8");
      },
    },
  });
  const conversations = [conversation(0)];
  const first = await backfillModule.runDecisionBackfill(options(archive, fakePaseo(conversations), conversations));
  assert.equal(first.scanned, 0, "nothing was stored, so nothing counts as swept");
  assert.equal(first.remaining, 1);
  assert.equal(first.complete, false);
  const progress = JSON.parse(fs.readFileSync(join(directory, "decisions-backfill.json"), "utf8"));
  assert.deepEqual(progress.covered, {}, "a failed store must not record the conversation as covered");
  const status = await backfillModule.backfillStatus(archive, conversations, NOW, "Asia/Tokyo");
  assert.equal(status.pendingThroughDay, "2026-11-20", "the day still reads as being filled in");
});

test("a stop across midnight does not drop the place, a longer one does", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const paseo = fakePaseo(conversations);
  await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  const path = join(home, "plugin-data", "clear-chat", "history", "decisions-backfill.json");
  const setRecentDay = value => {
    const stored = JSON.parse(fs.readFileSync(path, "utf8"));
    stored.recentDay = value;
    // A new day: the reset for this day has not happened yet.
    stored.gapResetDay = "2026-11-20";
    fs.writeFileSync(path, JSON.stringify(stored));
  };

  // 26 hours, crossing midnight: the recent pass ran yesterday, so every day was read.
  setRecentDay("2026-11-30");
  paseo.reads.length = 0;
  const short = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(short.scanned, 0, "a stop under two days is not a hole");
  assert.deepEqual(paseo.reads, []);

  // Four days: the days between were never read, so the sweep starts over.
  setRecentDay("2026-11-27");
  const long = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(long.scanned, 1, "a longer stop sweeps again");
  assert.equal(JSON.parse(fs.readFileSync(decisionsFile(home), "utf8")).decisions.length, 1);
});

test("a timeline read that stops at its page budget is not marked covered", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const paseo = {
    agents: {
      async list() {
        return {
          entries: [{ agent: { id: "agent-00", title: "Talk", updatedAt: new Date(ANSWER_AT).toISOString(), lastUserMessageAt: new Date(ANSWER_AT).toISOString(), labels: {}, runtimeInfo: { sessionId: "s1" } } }],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return {
          timeline: {
            // Always another older page: the read never reaches the start of the window.
            async refetch(options) {
              const seq = options.cursor?.seq ?? 100;
              return {
                entries: [{ timestamp: new Date(CARD_AT).toISOString(), seqStart: seq, item: { type: "assistant_message", text: REPLY, messageId: `m-${seq}` } }],
                hasOlder: true,
                startCursor: { epoch: "e1", seq: seq - 1 },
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
  const run = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 5 }));
  assert.equal(run.scanned, 0, "an unfinished read is not a sweep");
  assert.equal(run.remaining, 1);
  assert.equal(run.complete, false);
  const progress = JSON.parse(fs.readFileSync(join(home, "plugin-data", "clear-chat", "history", "decisions-backfill.json"), "utf8"));
  assert.deepEqual(progress.covered, {});
});

test("a stop of exactly two days still leaves a day unread and sweeps again", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const paseo = fakePaseo(conversations);
  await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  const path = join(home, "plugin-data", "clear-chat", "history", "decisions-backfill.json");
  const setRecentDay = value => {
    const stored = JSON.parse(fs.readFileSync(path, "utf8"));
    stored.recentDay = value;
    // Each case stands on its own day, so the once-a-day reset applies to it.
    stored.gapResetDay = "2026-11-01";
    fs.writeFileSync(path, JSON.stringify(stored));
  };

  // Yesterday: every day was read by the recent pass, so the place stands.
  setRecentDay("2026-11-30");
  paseo.reads.length = 0;
  const oneDay = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(oneDay.scanned, 0);

  // Exactly two days: the tail of that day was never read by any pass.
  setRecentDay("2026-11-29");
  const twoDays = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(twoDays.scanned, 1, "a two-day stop is a hole, not a settled day");

  // Three days, the same rule.
  setRecentDay("2026-11-28");
  const threeDays = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(threeDays.scanned, 1);
});

test("a recent pass that keeps failing keeps the place from advancing", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const paseo = fakePaseo(conversations);
  await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  const path = join(home, "plugin-data", "clear-chat", "history", "decisions-backfill.json");
  const stored = JSON.parse(fs.readFileSync(path, "utf8"));
  assert.equal(stored.recentDay, "2026-12-01", "a complete recent pass records its day");

  // The next run's recent pass failed: the day stays at yesterday, so tomorrow it is a hole.
  const failed = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { recentComplete: false }));
  assert.equal(failed.scanned, 0);
  const afterFailure = JSON.parse(fs.readFileSync(path, "utf8"));
  assert.equal(afterFailure.recentDay, "2026-12-01", "a failed recent pass does not claim the day");

  // Now move the clock a day and fail again: the day before yesterday is a hole and the
  // conversation has to be read again.
  const tomorrow = NOW + 2 * 24 * 60 * 60 * 1000;
  const reset = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, {
    now: tomorrow, recentComplete: false,
  }));
  assert.equal(reset.scanned, 1, "a hole is swept even though the recent pass failed");
});

test("a conversation read in page batches resumes where it stopped, not at the tail", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  let seq = 200;
  let resumeMode = false;
  const calls = [];
  const paseo = {
    agents: {
      async list() {
        return {
          entries: [{ agent: { id: "agent-00", title: "Talk", updatedAt: new Date(ANSWER_AT).toISOString(), lastUserMessageAt: new Date(ANSWER_AT).toISOString(), labels: {}, runtimeInfo: { sessionId: "s1" } } }],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return {
          timeline: {
            async refetch(options) {
              calls.push(options.direction === "before" ? `before:${options.cursor?.seq}` : "tail");
              if (resumeMode && options.direction === "before") {
                // The page after the stored cursor contains the rest of the window.
                return {
                  entries: [{ timestamp: new Date(CARD_AT).toISOString(), seqStart: seq, item: { type: "assistant_message", text: REPLY, messageId: `m-${seq}` } }],
                  hasOlder: false, startCursor: null, error: null, gap: false, staleCursor: false,
                };
              }
              seq -= 1;
              return {
                entries: [{ timestamp: new Date(CARD_AT).toISOString(), seqStart: seq, item: { type: "assistant_message", text: REPLY, messageId: `m-${seq}` } }],
                hasOlder: true, startCursor: { epoch: "e1", seq }, error: null, gap: false, staleCursor: false,
              };
            },
          },
        };
      },
    },
  };

  const first = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 5 }));
  assert.equal(first.scanned, 0);
  assert.equal(calls.length, 60, "one page batch per run");
  const stored = JSON.parse(fs.readFileSync(join(home, "plugin-data", "clear-chat", "history", "decisions-backfill.json"), "utf8"));
  assert.equal(typeof stored.resume["agent-00"].seq, "number");

  calls.length = 0;
  resumeMode = true;
  const second = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 5 }));
  assert.equal(second.scanned, 1);
  assert.equal(calls.length, 1, "the second run continues from the stored cursor");
  assert.match(calls[0], /^before:/);
  const after = JSON.parse(fs.readFileSync(join(home, "plugin-data", "clear-chat", "history", "decisions-backfill.json"), "utf8"));
  assert.equal(after.resume["agent-00"], undefined, "a finished conversation keeps no cursor");
});

test("a decision shard that cannot be written leaves the day unread and the sweep recovers it", async t => {
  const home = createHome(t);
  const hermes = createRoot(t);
  const day0 = Date.UTC(2026, 10, 30, 3, 0); // 2026-11-30 12:00 in Tokyo
  const day2 = day0 + 2 * 24 * 60 * 60 * 1000;
  const { writeFile } = fs.promises;
  const failing = new archiveModule.HistoryArchive({
    home,
    files: {
      writeFile: async (path, contents) => {
        if (path.includes("decisions-2026-11.json")) throw new Error("disk full");
        await writeFile(path, contents, { mode: 0o600 });
      },
    },
  });
  const atTheTime = { id: "agent-00", sessionId: "s1", title: "Talk 0", lastActiveAt: day0 };
  const paseo = {
    agents: {
      async list() {
        return {
          entries: [{ agent: { id: "agent-00", title: "Talk 0", updatedAt: new Date(day0).toISOString(), lastUserMessageAt: new Date(day0).toISOString(), labels: {}, runtimeInfo: { sessionId: "s1" } } }],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return {
          timeline: {
            async refetch() {
              return {
                entries: [
                  { timestamp: new Date(day0 - 30 * 60 * 1000).toISOString(), seqStart: 1, item: { type: "assistant_message", text: REPLY, messageId: "card" } },
                  { timestamp: new Date(day0).toISOString(), seqStart: 2, item: { type: "user_message", text: "1A", messageId: "answer" } },
                ],
                hasOlder: false, startCursor: null, error: null, gap: false, staleCursor: false,
              };
            },
          },
        };
      },
    },
  };
  void atTheTime;
  const first = await background.archiveRecent({
    archive: failing, paseo, root: hermes, now: () => day0, timeZone: "Asia/Tokyo", log: () => {},
  });
  assert.equal(first.decisions, 1, "the recent pass found the decision");
  assert.equal(fs.existsSync(decisionsFile(home)), false, "nothing reached the archive");
  const progress = JSON.parse(fs.readFileSync(join(home, "plugin-data", "clear-chat", "history", "decisions-backfill.json"), "utf8"));
  assert.equal(progress.recentDay, null, "a day whose decisions were not stored is not a successful day");

  // Two days later the shard works again. The day is now outside the recent window, so only
  // the sweep can recover it, and it does: no successful recent day means a gap.
  const healthy = new archiveModule.HistoryArchive({ home });
  const later = await background.archiveRecent({
    archive: healthy, paseo, root: hermes, now: () => day2, timeZone: "Asia/Tokyo", log: () => {},
  });
  assert.equal(later.backfill.complete, true);
  const records = JSON.parse(fs.readFileSync(decisionsFile(home), "utf8")).decisions;
  assert.deepEqual(records.map(entry => [entry.question, entry.letter, entry.optionText]), [[1, "A", "Basic"]]);
  const after = JSON.parse(fs.readFileSync(join(home, "plugin-data", "clear-chat", "history", "decisions-backfill.json"), "utf8"));
  assert.equal(after.recentDay, "2026-12-02");
});

test("no successful recent day keeps every day open instead of falling back to the last attempt", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const paseo = fakePaseo(conversations);
  const path = join(home, "plugin-data", "clear-chat", "history", "decisions-backfill.json");
  const first = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { recentComplete: false }));
  assert.equal(first.scanned, 1);
  const progress = JSON.parse(fs.readFileSync(path, "utf8"));
  assert.equal(progress.recentDay, null, "an unread recent pass records no day");

  // A new day with the recent pass still failing: the day before yesterday is a hole, so the
  // conversation is read again, and the decision is still one record.
  const nextDay = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, {
    now: NOW + 24 * 60 * 60 * 1000, recentComplete: false,
  }));
  assert.equal(nextDay.scanned, 1, "a hole is swept even with no successful day to compare");
  assert.equal(JSON.parse(fs.readFileSync(decisionsFile(home), "utf8")).decisions.length, 1);
});

test("a stale timeline cursor is dropped and the conversation is read from its tail", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const calls = [];
  let phase = "pages";
  const paseo = {
    agents: {
      async list() {
        return {
          entries: [{ agent: { id: "agent-00", title: "Talk", updatedAt: new Date(ANSWER_AT).toISOString(), lastUserMessageAt: new Date(ANSWER_AT).toISOString(), labels: {}, runtimeInfo: { sessionId: "s1" } } }],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return {
          timeline: {
            async refetch(options) {
              calls.push(options.direction === "before" ? `before:${options.cursor?.seq ?? options.cursor?.epoch}` : "tail");
              if (phase === "pages") {
                const seq = options.cursor?.seq ?? 300;
                if (seq <= 240) {
                  return { entries: [{ timestamp: new Date(CARD_AT).toISOString(), seqStart: seq, item: { type: "assistant_message", text: REPLY, messageId: `m-${seq}` } }], hasOlder: false, startCursor: null, error: null, gap: false, staleCursor: false };
                }
                return { entries: [{ timestamp: new Date(CARD_AT).toISOString(), seqStart: seq, item: { type: "assistant_message", text: REPLY, messageId: `m-${seq}` } }], hasOlder: true, startCursor: { epoch: "old", seq: seq - 1 }, error: null, gap: false, staleCursor: false };
              }
              // After a restart the stored epoch no longer exists.
              return { entries: [], hasOlder: true, startCursor: null, error: null, gap: false, staleCursor: true };
            },
          },
        };
      },
    },
  };
  await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 5 }));
  const path = join(home, "plugin-data", "clear-chat", "history", "decisions-backfill.json");
  let progress = JSON.parse(fs.readFileSync(path, "utf8"));
  assert.equal(typeof progress.resume["agent-00"].seq, "number");

  phase = "stale";
  const second = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 5 }));
  assert.equal(second.scanned, 0, "the stale run could not finish this time");
  progress = JSON.parse(fs.readFileSync(path, "utf8"));
  assert.equal(progress.resume["agent-00"], undefined, "a dead cursor is not kept");
  assert.equal(calls.some(call => call === "tail"), true, "the retry started from the tail");
});

test("a question and its answer split across two batches are still paired", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const pages = [];
  // Newest first: 59 filler pages fill the first batch, then the answer, then the card.
  for (let index = 0; index < 59; index += 1) pages.push({ entries: [{ timestamp: new Date(CARD_AT).toISOString(), seqStart: 200 - index, item: { type: "assistant_message", text: "filler", messageId: `f-${index}` } }] });
  pages.push({ entries: [{ timestamp: new Date(ANSWER_AT).toISOString(), seqStart: 100, item: { type: "user_message", text: "1A", messageId: "answer" } }] });
  pages.push({ entries: [{ timestamp: new Date(CARD_AT).toISOString(), seqStart: 99, item: { type: "assistant_message", text: REPLY, messageId: "card" } }] });
  const paseo = {
    agents: {
      async list() {
        return {
          entries: [{ agent: { id: "agent-00", title: "Talk", updatedAt: new Date(ANSWER_AT).toISOString(), lastUserMessageAt: new Date(ANSWER_AT).toISOString(), labels: {}, runtimeInfo: { sessionId: "s1" } } }],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return {
          timeline: {
            async refetch(options) {
              // The cursor's seq encodes the page it starts at: `before {seq: 1000 - n}` reads
              // page n.
              const index = options.direction === "before" ? 1000 - (options.cursor?.seq ?? 1000) : 0;
              const page = pages[index] ?? { entries: [] };
              const isLast = index >= pages.length - 1;
              return {
                entries: page.entries,
                hasOlder: !isLast,
                startCursor: isLast ? null : { epoch: "e1", seq: 1000 - (index + 1) },
                error: null, gap: false, staleCursor: false,
              };
            },
          },
        };
      },
    },
  };
  const first = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 5 }));
  assert.equal(first.scanned, 0, "the first batch stops before the card");
  const second = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 5 }));
  assert.equal(second.scanned, 1);
  const storedDecisions = JSON.parse(fs.readFileSync(join(home, "plugin-data", "clear-chat", "history", "decisions-2026-11.json"), "utf8")).decisions;
  assert.deepEqual(storedDecisions.map(entry => [entry.question, entry.letter]), [[1, "A"]]);
});

test("a broken recent pass resets the sweep once a day, so every conversation is reached", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = Array.from({ length: 25 }, (_, index) => conversation(index));
  const paseo = fakePaseo(conversations);
  const path = join(home, "plugin-data", "clear-chat", "history", "decisions-backfill.json");
  fs.mkdirSync(dirname(path), { recursive: true });
  fs.writeFileSync(path, JSON.stringify({ version: 1, windowDays: 31, lastRunAt: NOW, recentDay: "2026-11-29", covered: {}, resume: {} }));

  const seen = new Set();
  for (let run = 0; run < 3; run += 1) {
    const before = paseo.reads.length;
    await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 20, recentComplete: false }));
    for (const id of paseo.reads.slice(before)) seen.add(id);
  }
  assert.equal(seen.size, 25, "the reset happens once, so the batch moves on instead of repeating");
});

test("one run a day still reaches every conversation and keeps a long read's place", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = Array.from({ length: 25 }, (_, index) => conversation(index));
  const paseo = fakePaseo(conversations);
  const path = join(home, "plugin-data", "clear-chat", "history", "decisions-backfill.json");
  fs.mkdirSync(dirname(path), { recursive: true });
  fs.writeFileSync(path, JSON.stringify({ version: 1, windowDays: 31, lastRunAt: NOW, recentDay: "2026-11-27", gapResetDay: "2026-11-27", covered: {}, resume: {} }));

  const seen = new Set();
  for (let day = 0; day < 3; day += 1) {
    const before = paseo.reads.length;
    await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, {
      batchSize: 20, recentComplete: false, now: NOW + day * 24 * 60 * 60 * 1000,
    }));
    for (const id of paseo.reads.slice(before)) seen.add(id);
  }
  assert.equal(seen.size, 25, "the batch rotates from where it stopped, one run a day");

  // A conversation longer than one batch keeps its place across the nightly reset.
  const longHome = createHome(t);
  const longArchive = new archiveModule.HistoryArchive({ home: longHome });
  const longPath = join(longHome, "plugin-data", "clear-chat", "history", "decisions-backfill.json");
  fs.mkdirSync(dirname(longPath), { recursive: true });
  fs.writeFileSync(longPath, JSON.stringify({ version: 1, windowDays: 31, lastRunAt: NOW, recentDay: "2026-11-27", gapResetDay: "2026-11-27", covered: {}, resume: {} }));
  let seq = 20000;
  const longPaseo = {
    agents: {
      async list() {
        return {
          entries: [{ agent: { id: "agent-00", title: "Talk", updatedAt: new Date(ANSWER_AT).toISOString(), lastUserMessageAt: new Date(ANSWER_AT).toISOString(), labels: {}, runtimeInfo: { sessionId: "s1" } } }],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref() {
        return {
          timeline: {
            async refetch(options) {
              const start = options.cursor?.seq ?? seq;
              if (start <= 16000) {
                return { entries: [{ timestamp: new Date(ANSWER_AT).toISOString(), seqStart: 999, item: { type: "user_message", text: "1A", messageId: "answer" } }, { timestamp: new Date(CARD_AT).toISOString(), seqStart: 998, item: { type: "assistant_message", text: REPLY, messageId: "card" } }], hasOlder: false, startCursor: null, error: null, gap: false, staleCursor: false };
              }
              return { entries: [{ timestamp: new Date(CARD_AT).toISOString(), seqStart: start, item: { type: "assistant_message", text: "filler", messageId: `f-${start}` } }], hasOlder: true, startCursor: { epoch: "e1", seq: start - 60 }, error: null, gap: false, staleCursor: false };
            },
          },
        };
      },
    },
  };
  await backfillModule.runDecisionBackfill(options(longArchive, longPaseo, [conversation(0)], {
    batchSize: 5, recentComplete: false, now: NOW,
  }));
  const afterDayOne = JSON.parse(fs.readFileSync(longPath, "utf8"));
  assert.equal(typeof afterDayOne.resume["agent-00"].seq, "number", "the first batch keeps its place");
  for (let day = 1; day < 3; day += 1) {
    await backfillModule.runDecisionBackfill(options(longArchive, longPaseo, [conversation(0)], {
      batchSize: 5, recentComplete: false, now: NOW + day * 24 * 60 * 60 * 1000,
    }));
  }
  const progress = JSON.parse(fs.readFileSync(longPath, "utf8"));
  assert.equal(typeof progress.resume["agent-00"]?.seq, "number", "the nightly reset does not send the read back to its tail");

});

test("the backfill writes the workspace's repository root, resolved on disk", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const parent = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-backfill-root-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const real = join(parent, "shop");
  fs.mkdirSync(real);
  const link = join(parent, "shop-link");
  try {
    fs.symlinkSync(real, link, "dir");
  } catch {
    t.skip("this platform cannot create a directory symlink");
    return;
  }
  const canonical = fs.realpathSync(real);
  const conversations = [{ ...conversation(0), workspaceId: "ws-1", cwd: "/work/shop-api" }];
  const paseo = fakePaseo(conversations);
  let listCalls = 0;
  paseo.workspaces = {
    async list() {
      listCalls += 1;
      return {
        entries: [{
          id: "ws-1", workspaceKind: "worktree", projectKind: "git",
          projectRootPath: link, workspaceDirectory: "/work/shop-api",
        }],
      };
    },
  };

  const run = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(run.scanned, 1);
  assert.equal(listCalls, 1, "one workspace list for the whole batch");
  const stored = JSON.parse(fs.readFileSync(decisionsFile(home), "utf8"));
  assert.ok(stored.decisions.length > 0, "the conversation produced decisions");
  for (const decision of stored.decisions) {
    assert.equal(decision.project, "/work/shop-api", "the cwd is still recorded");
    assert.equal(decision.projectRoot, canonical, "the symlinked root is recorded once, resolved");
  }
});

test("an injected workspace-roots map is written without a host list", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [{ ...conversation(0), workspaceId: "ws-1", cwd: "/work/shop-api" }];
  const paseo = fakePaseo(conversations); // no workspaces API: only the injected map supplies a root

  await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, {
    workspaceRoots: new Map([["ws-1", "/work/shop"]]),
  }));
  const stored = JSON.parse(fs.readFileSync(decisionsFile(home), "utf8"));
  assert.ok(stored.decisions.length > 0);
  for (const decision of stored.decisions) {
    assert.equal(decision.projectRoot, "/work/shop");
  }
});

test("a non-git workspace or a failed list writes no project root", async t => {
  const cases = [
    {
      label: "non-git",
      entries: [{
        id: "ws-1", workspaceKind: "directory", projectKind: "non_git",
        projectRootPath: "/work/notes", workspaceDirectory: "/work/notes",
      }],
    },
    { label: "failed list", fail: true },
  ];
  for (const item of cases) {
    const home = createHome(t);
    const archive = new archiveModule.HistoryArchive({ home });
    const conversations = [{ ...conversation(0), workspaceId: "ws-1", cwd: "/work/notes" }];
    const paseo = fakePaseo(conversations);
    paseo.workspaces = item.fail
      ? { async list() { throw new Error("no workspace list"); } }
      : { async list() { return { entries: item.entries }; } };

    await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
    const stored = JSON.parse(fs.readFileSync(decisionsFile(home), "utf8"));
    assert.ok(stored.decisions.length > 0, `${item.label}: the conversation produced decisions`);
    for (const decision of stored.decisions) {
      assert.equal(decision.project, "/work/notes", item.label);
      assert.equal("projectRoot" in decision, false, `${item.label}: no guessed root is written`);
    }
  }
});

test("an idle sweep does not list workspaces", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  let calls = 0;
  const paseo = {
    agents: fakePaseo([]).agents,
    workspaces: {
      async list() {
        calls += 1;
        return { entries: [] };
      },
    },
  };
  const run = await backfillModule.runDecisionBackfill(options(archive, paseo, []));
  assert.equal(run.complete, true);
  assert.equal(calls, 0, "an empty batch costs no workspace call");
});
