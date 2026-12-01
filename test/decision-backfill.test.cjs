const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { dirname, join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const backfillModule = tsModules.load(join(repositoryRoot, "server/decision-backfill.ts"));
const archiveModule = tsModules.load(join(repositoryRoot, "server/history-archive.ts"));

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

function conversation(index, lastActiveAt = ANSWER_AT) {
  return {
    id: `agent-${String(index).padStart(2, "0")}`,
    sessionId: `session-${index}`,
    title: `Talk ${index}`,
    lastActiveAt,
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
  stored.lastRunAt = NOW - 10 * 24 * 60 * 60 * 1000;
  fs.writeFileSync(path, JSON.stringify(stored));
  const again = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 5 }));
  assert.equal(again.scanned, 1, "the gap dropped the place and the conversation was swept again");
  assert.equal(JSON.parse(fs.readFileSync(decisionsFile(home), "utf8")).decisions.length, 1);
});

test("a conversation whose timeline fails keeps its place open for the next run", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0), conversation(1)];
  const paseo = fakePaseo(conversations, { fail: new Set(["agent-00"]) });
  const first = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(first.scanned, 1);
  assert.equal(first.remaining, 1, "the unreadable conversation is still waiting");
  paseo.agents = fakePaseo(conversations).agents;
  const second = await backfillModule.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(second.scanned, 1);
  assert.equal(second.complete, true);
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
