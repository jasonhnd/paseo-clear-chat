const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { dirname, join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const backfill = tsModules.load(join(repositoryRoot, "server/decision-backfill.ts"));
const archiveModule = tsModules.load(join(repositoryRoot, "server/history-archive.ts"));

const DAY = 24 * 60 * 60 * 1000;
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
// The host's answer for an archived agent whose provider session no longer exists.
const NOT_FOUND = "Internal error: not_found: Internal error";

function createHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-backfill-failed-"));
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

/** One answer card and its answer, as a host page holds them. */
function pageOf(id) {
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
}

/** A directory where every conversation answers one card on 20 November. */
function fakePaseo(conversations, failures = new Map()) {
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
              const message = failures.get(id);
              if (message) throw new Error(message);
              return pageOf(id);
            },
          },
        };
      },
    },
  };
}

/**
 * A host whose stored position for one conversation is dead, and whose re-read then fails: the
 * sequence the sweep takes when the timeline was rebuilt and the provider session is gone.
 */
function staleThenFailing(id) {
  const reads = [];
  return {
    reads,
    agents: {
      ref(agentId) {
        return {
          timeline: {
            async refetch() {
              reads.push(agentId);
              if (agentId !== id) return pageOf(agentId);
              if (reads.filter(value => value === id).length === 1) {
                return { ...pageOf(agentId), entries: [], staleCursor: true };
              }
              throw new Error(NOT_FOUND);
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

function progressPath(home) {
  return join(home, "plugin-data", "clear-chat", "history", "decisions-backfill.json");
}

function readProgress(home) {
  return JSON.parse(fs.readFileSync(progressPath(home), "utf8"));
}

function decisionsFile(home) {
  return join(home, "plugin-data", "clear-chat", "history", "decisions-2026-11.json");
}

test("a not_found read is tried once and never enters a batch again", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0), conversation(1)];
  const failures = new Map([["agent-00", NOT_FOUND]]);
  const paseo = fakePaseo(conversations, failures);

  const first = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(first.scanned, 1, "the readable conversation is still swept");
  assert.deepEqual(paseo.reads, ["agent-00", "agent-01"], "the batch still visits the unreadable one once");
  const skipped = readProgress(home).skipped;
  assert.deepEqual(Object.keys(skipped), ["agent-00"], "only the failed conversation is recorded");
  assert.equal(skipped["agent-00"].tries, 1);
  assert.equal(skipped["agent-00"].at, NOW);
  assert.match(skipped["agent-00"].reason, /not_found/);

  // The provider could answer again, but this error is permanent: there is nothing left to try.
  failures.clear();
  paseo.reads.length = 0;
  const second = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.deepEqual(paseo.reads, [], "a permanent read failure is not retried");
  assert.equal(second.remaining, 0);
  assert.equal(second.complete, true);

  // Ten days is past every retry delay the sweep uses; the gap reset re-reads the readable
  // conversation, and the permanent record still keeps the dead one out.
  paseo.reads.length = 0;
  await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + 10 * DAY }));
  assert.equal(paseo.reads.includes("agent-00"), false, "a permanent read failure never expires");
  assert.deepEqual(paseo.reads, ["agent-01"], "the long stop re-swept only what can answer");
});

test("the permanent read failure is the host's dead-session error", () => {
  const cases = [
    ["Internal error: not_found: Internal error", true],
    // Undone by configuration, not by time: both keep the backoff so a reinstall can be read.
    ["Agent agent-1234 references unavailable provider 'provider-x'", false],
    ["acp command 'provider-cli' not found", false],
    // Recognised as a failure, but not as one that can never answer: it keeps the backoff.
    ["Internal error: unknown_execution: Internal error", false],
    ["timeline unavailable", false],
    ["the request timed out", false],
  ];
  for (const [message, expected] of cases) {
    assert.equal(backfill.isPermanentReadFailure(message), expected, message);
  }
  assert.ok(Array.isArray(backfill.PERMANENT_READ_FAILURE_PATTERNS));
  assert.equal(backfill.PERMANENT_READ_FAILURE_PATTERNS.length, 1, "the whitelist stays short on purpose");
});

test("an unknown execution is classified as temporary", () => {
  const unknown = "Internal error: unknown_execution: Internal error";
  assert.equal(backfill.TEMPORARY_READ_FAILURE_PATTERNS.length, 1);
  assert.equal(backfill.TEMPORARY_READ_FAILURE_PATTERNS[0].test(unknown), true,
    "the error the provider answers for a run it does not know is on the temporary side");
  assert.equal(backfill.isTemporaryReadFailure(unknown), true);
  assert.equal(backfill.isTemporaryReadFailure(NOT_FOUND), false);
  assert.equal(backfill.classifyReadFailure(unknown), "temporary");
  assert.equal(backfill.classifyReadFailure(NOT_FOUND), "permanent");
  assert.equal(backfill.classifyReadFailure("the request timed out"), "temporary");
});

test("the retry delay starts at a day and stops at a week", () => {
  assert.equal(backfill.backfillRetryDelayMs(1), DAY);
  assert.equal(backfill.backfillRetryDelayMs(2), 2 * DAY);
  assert.equal(backfill.backfillRetryDelayMs(3), 4 * DAY);
  assert.equal(backfill.backfillRetryDelayMs(4), 7 * DAY);
  assert.equal(backfill.backfillRetryDelayMs(20), 7 * DAY, "the wait never grows past a week");
});

test("a temporary read failure waits out its delay and is tried again", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const failures = new Map([["agent-00", "timeline unavailable"]]);
  const paseo = fakePaseo(conversations, failures);

  const first = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(first.scanned, 0);
  assert.equal(readProgress(home).skipped["agent-00"].tries, 1);
  assert.equal(first.remaining, 1, "a read waiting for its retry is still waiting work");
  assert.equal(first.complete, false, "the sweep still owes this conversation a read");

  paseo.reads.length = 0;
  await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY - 1 }));
  assert.deepEqual(paseo.reads, [], "a failure younger than one day is not retried");

  const retried = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY }));
  assert.deepEqual(paseo.reads, ["agent-00"], "the day-old failure is tried again");
  assert.equal(retried.scanned, 0);
  assert.equal(readProgress(home).skipped["agent-00"].tries, 2);
  assert.equal(readProgress(home).skipped["agent-00"].at, NOW + DAY);

  paseo.reads.length = 0;
  await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + 2 * DAY }));
  assert.deepEqual(paseo.reads, [], "the second failure doubles the wait to two days");

  await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + 3 * DAY }));
  assert.deepEqual(paseo.reads, ["agent-00"], "two days after the second failure it is tried again");
});

test("a temporary failure keeps the days it covers in the hint until the retry succeeds", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const failures = new Map([["agent-00", "the request timed out"]]);
  const paseo = fakePaseo(conversations, failures);

  const first = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(first.scanned, 0);
  assert.equal(first.remaining, 1, "a read waiting for its retry is still waiting work");
  assert.equal(first.complete, false);
  assert.equal(first.pendingThroughDay, "2026-11-20", "the day it covers is not called settled");

  // The hint reads the file rather than a run's answer; it has to agree with it.
  const during = await backfill.backfillStatus(archive, conversations, NOW, "Asia/Tokyo");
  assert.equal(during.pendingThroughDay, "2026-11-20", "the day hint stays on while the retry waits");

  // Inside the wait the batch leaves the conversation alone and the hint still counts it.
  paseo.reads.length = 0;
  const waiting = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY - 1 }));
  assert.deepEqual(paseo.reads, [], "the batch skips a failure that is not due yet");
  assert.equal(waiting.remaining, 1);
  assert.equal(waiting.pendingThroughDay, "2026-11-20", "a day the sweep still owes is not empty");

  failures.clear();
  const retried = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY }));
  assert.equal(retried.scanned, 1, "the due retry is read again");
  assert.equal(retried.remaining, 0);
  assert.equal(retried.complete, true);
  assert.equal(retried.pendingThroughDay, null, "a day the sweep finished is settled");
  const after = await backfill.backfillStatus(archive, conversations, NOW + DAY, "Asia/Tokyo");
  assert.equal(after.pendingThroughDay, null, "the hint clears only once the read worked");
});

test("a re-read that fails after a dead position is recorded too", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0), conversation(1)];
  const paseo = staleThenFailing("agent-00");

  const first = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(first.scanned, 1, "the readable conversation is still swept");
  const skipped = readProgress(home).skipped;
  assert.match(skipped["agent-00"].reason, /not_found/, "the failed re-read leaves its own record");
  assert.equal(backfill.isPermanentReadFailure(skipped["agent-00"].reason), true);
  assert.equal(skipped["agent-00"].tries, 1, "the dead position is not counted as a second try");

  // Without the record the conversation would come back in every batch, which is what the
  // dead position costs when the re-read fails.
  paseo.reads.length = 0;
  await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.deepEqual(paseo.reads, [], "the recorded failure keeps it out of the next batches");
});

test("a read that succeeds clears the conversation's failure record", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const failures = new Map([["agent-00", "timeline unavailable"]]);
  const paseo = fakePaseo(conversations, failures);

  await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(Object.keys(readProgress(home).skipped).length, 1);

  failures.clear();
  const second = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY }));
  assert.equal(second.scanned, 1);
  assert.deepEqual(readProgress(home).skipped, {}, "a read that works drops the record");
  assert.equal(readProgress(home).covered["agent-00"] > 0, true);
});

test("a progress file written before the field existed still sweeps", async t => {
  const home = createHome(t);
  fs.mkdirSync(dirname(progressPath(home)), { recursive: true });
  fs.writeFileSync(progressPath(home), JSON.stringify({
    version: 1,
    windowDays: 31,
    lastRunAt: NOW - DAY,
    recentDay: "2026-11-30",
    gapResetDay: "2026-11-30",
    rotation: null,
    covered: {},
    resume: {},
  }));
  const archive = new archiveModule.HistoryArchive({ home });
  const read = await archive.readBackfillProgress();
  assert.equal(read.cacheError, false);
  assert.deepEqual(read.progress.skipped, {}, "an old file reads back with no failure records");

  const conversations = [conversation(0), conversation(1)];
  const run = await backfill.runDecisionBackfill(options(archive, fakePaseo(conversations), conversations));
  assert.equal(run.scanned, 2);
  assert.deepEqual(readProgress(home).skipped, {}, "the new field is written empty rather than missing");
});

test("a bloated failure map is truncated to its newest records on read", async t => {
  const home = createHome(t);
  fs.mkdirSync(dirname(progressPath(home)), { recursive: true });
  assert.equal(archiveModule.BACKFILL_SKIP_LIMIT, 2000);
  const skipped = {};
  for (let index = 0; index < 2005; index += 1) {
    skipped[`old-${String(index).padStart(4, "0")}`] = {
      reason: NOT_FOUND,
      at: NOW - (2005 - index) * 1000,
      tries: 1,
    };
  }
  // A hand-edited or older-format record must not take the whole map down with it.
  skipped.broken = { at: NOW };
  fs.writeFileSync(progressPath(home), JSON.stringify({
    version: 1, windowDays: 31, lastRunAt: NOW, recentDay: "2026-12-01", covered: {}, resume: {}, skipped,
  }));

  const archive = new archiveModule.HistoryArchive({ home });
  const read = await archive.readBackfillProgress();
  assert.equal(read.cacheError, false, "a big map is still a readable progress file");
  const entries = read.progress.skipped;
  assert.equal(Object.keys(entries).length, archiveModule.BACKFILL_SKIP_LIMIT);
  assert.equal(entries["old-0000"], undefined, "the oldest record is dropped first");
  assert.equal(entries["old-0004"], undefined);
  assert.ok(entries["old-0005"], "the boundary record is kept");
  assert.ok(entries["old-2004"], "the newest record survives");
  assert.equal(entries.broken, undefined, "a record without a readable reason is dropped");
});

test("a failure map written as an array is not read as one", async t => {
  const home = createHome(t);
  fs.mkdirSync(dirname(progressPath(home)), { recursive: true });
  fs.writeFileSync(progressPath(home), JSON.stringify({
    version: 1, windowDays: 31, lastRunAt: NOW, recentDay: "2026-12-01", covered: {},
    // A hand-edited file can carry the wrong shape: numeric keys must not pass for ids.
    resume: [{ epoch: "e1", seq: 4 }],
    skipped: [{ reason: NOT_FOUND, at: NOW, tries: 1 }],
  }));

  const archive = new archiveModule.HistoryArchive({ home });
  const read = await archive.readBackfillProgress();
  assert.equal(read.cacheError, false, "a wrongly shaped field is not a broken progress file");
  assert.deepEqual(read.progress.skipped, {}, "an array is not a map of conversation ids");
  assert.deepEqual(read.progress.resume, {}, "the same holds for the resume positions");
});

test("the written failure map keeps the newest records only", async t => {
  const home = createHome(t);
  fs.mkdirSync(dirname(progressPath(home)), { recursive: true });
  const skipped = {};
  for (let index = 0; index < 2000; index += 1) {
    skipped[`old-${String(index).padStart(4, "0")}`] = {
      reason: NOT_FOUND,
      at: NOW - 5000 + index,
      tries: 1,
    };
  }
  fs.writeFileSync(progressPath(home), JSON.stringify({
    version: 1, windowDays: 31, lastRunAt: NOW, recentDay: "2026-11-30", gapResetDay: "2026-11-30",
    covered: {}, resume: {}, skipped,
  }));

  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const paseo = fakePaseo(conversations, new Map([["agent-00", NOT_FOUND]]));
  const run = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(run.scanned, 0);

  const written = readProgress(home).skipped;
  assert.equal(Object.keys(written).length, archiveModule.BACKFILL_SKIP_LIMIT);
  assert.ok(written["agent-00"], "the newest failure is kept");
  assert.equal(written["old-0000"], undefined, "the oldest record made room for it");
  assert.match(written["agent-00"].reason, /not_found/);
});

test("one failing conversation does not cost the batch its readable slots", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = Array.from({ length: 25 }, (_, index) => conversation(index));
  const failures = new Map(["agent-00", "agent-01", "agent-02", "agent-03", "agent-04"].map(id => [id, NOT_FOUND]));
  const paseo = fakePaseo(conversations, failures);

  const first = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 20 }));
  const firstRun = paseo.reads.slice();
  assert.equal(firstRun.length, 20, "the batch is still twenty conversations");
  assert.equal(first.scanned, 15, "five slots were spent on conversations that cannot answer");

  const second = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 20 }));
  const secondRun = paseo.reads.slice(firstRun.length);
  assert.deepEqual(secondRun, ["agent-20", "agent-21", "agent-22", "agent-23", "agent-24"],
    "the unreadable five no longer take slots");
  assert.equal(second.scanned, 5);
  assert.equal(second.remaining, 0);
  assert.equal(second.complete, true);

  const stored = JSON.parse(fs.readFileSync(decisionsFile(home), "utf8"));
  assert.equal(stored.decisions.length, 20, "every readable conversation was recorded");
  for (const id of failures.keys()) {
    assert.equal(paseo.reads.filter(read => read === id).length, 1, `${id} was read exactly once`);
  }
});

test("the gap reset does not revive a permanently unreadable conversation", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0), conversation(1)];
  const failures = new Map([["agent-00", NOT_FOUND]]);
  const paseo = fakePaseo(conversations, failures);
  await backfill.runDecisionBackfill(options(archive, paseo, conversations));

  const stored = readProgress(home);
  stored.recentDay = "2026-11-01";
  stored.gapResetDay = "2026-11-01";
  fs.writeFileSync(progressPath(home), JSON.stringify(stored));

  paseo.reads.length = 0;
  const afterReset = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY }));
  assert.deepEqual(paseo.reads, ["agent-01"], "the reset re-reads the readable one and not the dead one");
  assert.equal(afterReset.scanned, 1);
});

test("the day hint clears when only unreadable conversations are left", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const before = await backfill.backfillStatus(archive, conversations, NOW, "Asia/Tokyo");
  assert.equal(before.pendingThroughDay, "2026-11-20");

  const paseo = fakePaseo(conversations, new Map([["agent-00", NOT_FOUND]]));
  const run = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(run.remaining, 0);
  assert.equal(run.complete, true, "a permanent failure is not work the sweep is still waiting on");
  assert.equal(run.pendingThroughDay, null);

  const after = await backfill.backfillStatus(archive, conversations, NOW, "Asia/Tokyo");
  assert.equal(after.pendingThroughDay, null, "a conversation that will never answer is not pending work");
});
