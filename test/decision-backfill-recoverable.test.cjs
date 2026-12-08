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
const ANSWER_AT = Date.UTC(2026, 10, 20, 3, 30); // 2026-11-20 12:30 in Tokyo
const CARD_AT = Date.UTC(2026, 10, 20, 3, 0);
const NOT_FOUND = "Internal error: not_found: Internal error";
// The host's answer while a provider is removed from the configuration.
const PROVIDER_GONE = "Agent agent-1234 references unavailable provider 'provider-x'";
// The host's answer while the provider's executable is not installed.
const EXECUTABLE_GONE = "acp command 'provider-cli' not found";
// Both errors are written around values the host took from the configuration. The values below
// carry the `not_found` token on purpose: a path and a provider name are configuration, not
// error codes.
const EXECUTABLE_PATH_WITH_CODE = "acp command '/opt/not_found/provider-cli' not found";
const PROVIDER_NAME_WITH_CODE = "Agent agent-1234 references unavailable provider 'not_found-provider'";
// The host's answer when it checks availability before resuming a session.
const PROVIDER_UNAVAILABLE = "Provider 'provider-x' is not available. Please ensure the CLI is installed.";
const PROVIDER_UNAVAILABLE_WITH_CODE = "Provider 'not_found-provider' is not available. Please ensure the CLI is installed.";
// The same availability check with no `Reason:`: the host omits that detail when
// `isAvailable()` returns false instead of throwing, but keeps the full availability tail.
const NO_REASON_WITH_CODE =
  "Provider 'not_found-provider' is not available. Available providers: ready, alpha. " +
  "Use one of those providers, or install/configure 'not_found-provider'.";
const NO_REASON_LIST_WITH_CODE =
  "Provider 'provider-x' is not available. Available providers: ready, not_found-provider. " +
  "Use one of those providers, or install/configure 'provider-x'.";
// The long form with a `Reason:` detail before the same tail.
const REASON_WITH_LIST =
  "Provider 'provider-x' is not available. Reason: Internal error: not_found: session unavailable. " +
  "Available providers: ready. Use one of those providers, or install/configure 'provider-x'.";
// A sentence that stops before the host's last clause is not the host's message.
const UNAVAILABLE_WITHOUT_TAIL =
  "Provider 'not_found-provider' is not available. Available providers: ready.";
// The other two configuration forms the resume path can throw before a read starts.
const NO_REGISTERED_CLIENT = "No client registered for provider 'not_found-provider'";
const FOUND_BUT_UNSTARTABLE = "Command '/opt/not_found/provider-cli' was found but could not start";
// The same failure with an apostrophe inside the configured executable path.
const APOSTROPHE_PATH = "acp command '/opt/O'Brien/not_found/provider-cli' not found";
// A real dead session whose detail happens to name a missing helper command. The top-level
// code is still not_found, so the detail must not win.
const DEAD_SESSION_WITH_COMMAND_DETAIL = "Internal error: not_found: command 'helper' not found";
// The dead-session code in the shapes the host and its wrappers have been recorded with.
const DEAD_SESSION_FORMS = [
  "not_found",
  "not_found.",
  "Not_Found",
  "NOT_FOUND:",
  "Internal error: not_found: Internal error",
  "Error: Internal error: not_found: Internal error",
];

function createHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-backfill-recoverable-"));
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

test("a removed provider is swept again once the provider is back", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0), conversation(1)];
  const failures = new Map([["agent-00", PROVIDER_GONE]]);
  const paseo = fakePaseo(conversations, failures);

  const first = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(first.scanned, 1, "the readable conversation is swept in the same batch");
  assert.equal(readProgress(home).skipped["agent-00"].tries, 1);
  assert.equal(first.remaining, 1,
    "a conversation whose provider is missing is still work the sweep owes");
  assert.equal(first.complete, false);
  assert.equal(first.pendingThroughDay, "2026-11-20",
    "the day it covers is not settled while the provider can come back");

  const during = await backfill.backfillStatus(archive, conversations, NOW + 1000, "Asia/Tokyo");
  assert.equal(during.pendingThroughDay, "2026-11-20", "the day hint agrees with the run");

  // Still inside the first wait: the batch leaves it alone but does not forget it.
  paseo.reads.length = 0;
  const waiting = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY - 1 }));
  assert.equal(paseo.reads.includes("agent-00"), false, "a failure younger than its wait is not retried");
  assert.equal(waiting.remaining, 1, "waiting is not done");

  // The provider is reinstalled: the wait expires and the conversation can be read again.
  failures.clear();
  paseo.reads.length = 0;
  const retried = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY }));
  assert.equal(paseo.reads.includes("agent-00"), true, "the due retry reads the conversation again");
  assert.equal(retried.scanned, 1, "only the conversation the failure held back is swept again");
  assert.deepEqual(readProgress(home).skipped, {}, "a read that works drops the record");
  assert.equal(retried.remaining, 0);
  assert.equal(retried.complete, true);
  assert.equal(retried.pendingThroughDay, null);

  const after = await backfill.backfillStatus(archive, conversations, NOW + DAY, "Asia/Tokyo");
  assert.equal(after.pendingThroughDay, null, "the hint clears once the read worked");
});

test("a missing provider executable is retried as well", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const failures = new Map([["agent-00", EXECUTABLE_GONE]]);
  const paseo = fakePaseo(conversations, failures);

  const first = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(first.scanned, 0);
  assert.equal(first.remaining, 1, "a missing executable leaves the work owed");
  assert.equal(readProgress(home).skipped["agent-00"].tries, 1);

  failures.clear();
  paseo.reads.length = 0;
  const retried = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY }));
  assert.deepEqual(paseo.reads, ["agent-00"], "reinstalling the executable makes the day reachable again");
  assert.equal(retried.scanned, 1);
  assert.deepEqual(readProgress(home).skipped, {});
});

test("only a proven dead session is permanent", () => {
  assert.equal(backfill.isPermanentReadFailure(NOT_FOUND), true);
  assert.equal(backfill.isPermanentReadFailure(PROVIDER_GONE), false,
    "a removed provider can be put back");
  assert.equal(backfill.isPermanentReadFailure(EXECUTABLE_GONE), false,
    "a missing executable can be installed again");
  for (const reason of DEAD_SESSION_FORMS) {
    assert.equal(backfill.isPermanentReadFailure(reason), true,
      `the dead-session code stays permanent: ${reason}`);
  }
  assert.equal(backfill.isPermanentReadFailure(EXECUTABLE_PATH_WITH_CODE), false,
    "an executable path that contains not_found is still a missing executable");
  assert.equal(backfill.isPermanentReadFailure(PROVIDER_NAME_WITH_CODE), false,
    "a provider name that contains not_found is still a removed provider");
  assert.equal(backfill.isRecoverableReadFailure(EXECUTABLE_PATH_WITH_CODE), true);
  assert.equal(backfill.isRecoverableReadFailure(PROVIDER_NAME_WITH_CODE), true);
  assert.equal(backfill.isPermanentReadFailure(PROVIDER_UNAVAILABLE), false,
    "a provider the host reports unavailable before resuming can be installed again");
  assert.equal(backfill.isPermanentReadFailure(PROVIDER_UNAVAILABLE_WITH_CODE), false,
    "a provider name that contains not_found in the preflight message is still configuration");
  assert.equal(backfill.isPermanentReadFailure(APOSTROPHE_PATH), false,
    "an apostrophe inside the executable path does not break the quoted field");
  assert.equal(backfill.isRecoverableReadFailure(PROVIDER_UNAVAILABLE_WITH_CODE), true);
  assert.equal(backfill.isRecoverableReadFailure(APOSTROPHE_PATH), true);
  assert.equal(backfill.isPermanentReadFailure(NO_REASON_WITH_CODE), false,
    "an availability failure without Reason is still configuration");
  assert.equal(backfill.isRecoverableReadFailure(NO_REASON_WITH_CODE), true);
  assert.equal(backfill.isPermanentReadFailure(NO_REASON_LIST_WITH_CODE), false,
    "a not_found inside the available-provider list is still configuration");
  assert.equal(backfill.isRecoverableReadFailure(NO_REASON_LIST_WITH_CODE), true);
  assert.equal(backfill.isPermanentReadFailure(REASON_WITH_LIST), false,
    "the Reason long form with the full availability tail is still configuration");
  assert.equal(backfill.isRecoverableReadFailure(REASON_WITH_LIST), true);
  assert.equal(backfill.isPermanentReadFailure(UNAVAILABLE_WITHOUT_TAIL), true,
    "an availability sentence without the host's final clause is not that message");
  assert.equal(backfill.isRecoverableReadFailure(UNAVAILABLE_WITHOUT_TAIL), false);
  assert.equal(backfill.isPermanentReadFailure(NO_REGISTERED_CLIENT), false,
    "a provider with no registered client is still a configuration state");
  assert.equal(backfill.isPermanentReadFailure(FOUND_BUT_UNSTARTABLE), false,
    "an executable that exists but cannot start is still a configuration state");
  assert.equal(backfill.isPermanentReadFailure(DEAD_SESSION_WITH_COMMAND_DETAIL), true,
    "a dead session whose detail names a missing command is still a dead session");
  assert.equal(backfill.classifyReadFailure(PROVIDER_GONE), "temporary");
  assert.equal(backfill.classifyReadFailure(EXECUTABLE_GONE), "temporary");
  assert.equal(backfill.classifyReadFailure(EXECUTABLE_PATH_WITH_CODE), "temporary");
  assert.equal(backfill.classifyReadFailure(PROVIDER_NAME_WITH_CODE), "temporary");
  assert.equal(backfill.classifyReadFailure(NOT_FOUND), "permanent");
  // The recoverable forms are recognised by their quoted field, never by loose words: a dead
  // session that merely mentions a provider or a command stays permanent.
  assert.equal(backfill.isPermanentReadFailure(
    "Internal error: not_found: Internal error; the provider is not available"), true);
  assert.equal(backfill.isPermanentReadFailure(
    "Internal error: not_found: Internal error (command output unavailable)"), true);
  assert.ok(Array.isArray(backfill.PERMANENT_READ_FAILURE_PATTERNS));
  assert.equal(backfill.PERMANENT_READ_FAILURE_PATTERNS.length, 1,
    "the permanent list names only the error that proves the session is gone");
});

test("a not_found conversation is still never retried", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0), conversation(1)];
  const failures = new Map([["agent-00", NOT_FOUND]]);
  const paseo = fakePaseo(conversations, failures);

  const first = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(first.scanned, 1);
  assert.equal(first.remaining, 0, "a dead session is not work the sweep is waiting on");
  assert.equal(first.complete, true);

  failures.clear();
  paseo.reads.length = 0;
  await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + 10 * DAY }));
  assert.equal(paseo.reads.includes("agent-00"), false, "the proven dead session stays out of every batch");
});

test("a provider failure stored by an older build is retried after its wait", async t => {
  const home = createHome(t);
  fs.mkdirSync(dirname(progressPath(home)), { recursive: true });
  // The record an earlier version wrote when it classified a removed provider as permanent.
  fs.writeFileSync(progressPath(home), JSON.stringify({
    version: 1,
    windowDays: 31,
    lastRunAt: NOW - 2 * DAY,
    recentDay: "2026-11-30",
    gapResetDay: "2026-11-30",
    rotation: null,
    covered: {},
    resume: {},
    skipped: {
      "agent-00": { reason: PROVIDER_GONE, at: NOW - 2 * DAY, tries: 1 },
      "agent-01": { reason: EXECUTABLE_GONE, at: NOW - 2 * DAY, tries: 1 },
    },
  }));
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0), conversation(1)];
  const paseo = fakePaseo(conversations);

  const run = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.deepEqual(paseo.reads, ["agent-00", "agent-01"],
    "the stale records are classified by their reason, so both conversations come back");
  assert.equal(run.scanned, 2);
  assert.deepEqual(readProgress(home).skipped, {}, "the successful reads drop the old records");
});

test("a waiting failure does not take the batch's only slot", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0), conversation(1)];
  const failures = new Map([["agent-00", PROVIDER_GONE]]);
  const paseo = fakePaseo(conversations, failures);

  const first = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 1 }));
  assert.deepEqual(paseo.reads, ["agent-00"], "the batch starts with the newest conversation");

  paseo.reads.length = 0;
  const second = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { batchSize: 1 }));
  assert.deepEqual(paseo.reads, ["agent-01"],
    "the waiting conversation frees the slot for one that can be read now");
  assert.equal(second.scanned, 1);
  assert.equal(second.remaining, 1, "the waiting conversation is still owed a read");
});

test("an executable path that contains not_found is retried and stores the decision", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const failures = new Map([["agent-00", EXECUTABLE_PATH_WITH_CODE]]);
  const paseo = fakePaseo(conversations, failures);

  const first = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(first.scanned, 0);
  assert.equal(first.remaining, 1, "the missing executable is still work the sweep owes");
  assert.equal(first.complete, false);
  assert.equal(first.pendingThroughDay, "2026-11-20");
  assert.equal(readProgress(home).skipped["agent-00"].tries, 1);

  // Inside the first wait the batch leaves it alone.
  paseo.reads.length = 0;
  const waiting = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY - 1 }));
  assert.equal(paseo.reads.includes("agent-00"), false, "a failure younger than its wait is not retried");
  assert.equal(waiting.remaining, 1);

  // The executable is installed: the due retry reads the conversation for real, stores its
  // answer, and drops the failure record.
  failures.clear();
  paseo.reads.length = 0;
  const retried = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY }));
  assert.deepEqual(paseo.reads, ["agent-00"], "the due retry really reads the conversation");
  assert.equal(retried.scanned, 1);
  assert.deepEqual(readProgress(home).skipped, {}, "a read that works drops the record");
  assert.equal(retried.remaining, 0);
  assert.equal(retried.complete, true);
  const stored = await archive.readDecisions();
  assert.deepEqual(stored.decisions.map(entry => [entry.agentId, entry.messageId]),
    [["agent-00", "agent-00-answer"]],
    "the recovered decision is in the durable store, not merely counted");
});

test("a preflight availability failure is retried and stores the decision", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const failures = new Map([["agent-00", PROVIDER_UNAVAILABLE_WITH_CODE]]);
  const paseo = fakePaseo(conversations, failures);

  const first = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(first.scanned, 0);
  assert.equal(first.remaining, 1, "the unavailable provider is still work the sweep owes");
  assert.equal(first.complete, false);
  assert.equal(first.pendingThroughDay, "2026-11-20");
  assert.equal(readProgress(home).skipped["agent-00"].tries, 1);

  // Inside the first wait the batch leaves it alone.
  paseo.reads.length = 0;
  const waiting = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY - 1 }));
  assert.equal(paseo.reads.includes("agent-00"), false, "a failure younger than its wait is not retried");
  assert.equal(waiting.remaining, 1);

  // The provider is installed: the due retry reads for real and stores the answer.
  failures.clear();
  paseo.reads.length = 0;
  const retried = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY }));
  assert.deepEqual(paseo.reads, ["agent-00"], "the due retry really reads the conversation");
  assert.equal(retried.scanned, 1);
  assert.deepEqual(readProgress(home).skipped, {}, "a read that works drops the record");
  assert.equal(retried.remaining, 0);
  assert.equal(retried.complete, true);
  const stored = await archive.readDecisions();
  assert.deepEqual(stored.decisions.map(entry => [entry.agentId, entry.messageId]),
    [["agent-00", "agent-00-answer"]],
    "the recovered decision is in the durable store, not merely counted");
});

test("a no-Reason availability failure is retried and stores the decision", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0), conversation(1)];
  const failures = new Map([
    ["agent-00", NO_REASON_WITH_CODE],
    ["agent-01", NO_REASON_LIST_WITH_CODE],
  ]);
  const paseo = fakePaseo(conversations, failures);

  const first = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(first.scanned, 0);
  assert.equal(first.remaining, 2, "both no-Reason availability failures are work the sweep owes");
  assert.equal(first.complete, false);
  assert.equal(first.pendingThroughDay, "2026-11-20");
  assert.equal(readProgress(home).skipped["agent-00"].tries, 1);
  assert.equal(readProgress(home).skipped["agent-01"].tries, 1);

  // Inside the first wait the batch leaves both alone.
  paseo.reads.length = 0;
  const waiting = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY - 1 }));
  assert.deepEqual(paseo.reads, [], "a failure younger than its wait is not retried");
  assert.equal(waiting.remaining, 2);

  // The provider is installed: the due retry reads for real and stores the answers.
  failures.clear();
  paseo.reads.length = 0;
  const retried = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY }));
  assert.deepEqual([...paseo.reads].sort(), ["agent-00", "agent-01"],
    "the due retry really reads both conversations");
  assert.equal(retried.scanned, 2);
  assert.deepEqual(readProgress(home).skipped, {}, "reads that work drop the records");
  assert.equal(retried.remaining, 0);
  assert.equal(retried.complete, true);
  const stored = await archive.readDecisions();
  assert.deepEqual(stored.decisions.map(entry => [entry.agentId, entry.messageId]).sort(),
    [["agent-00", "agent-00-answer"], ["agent-01", "agent-01-answer"]],
    "both recovered decisions are in the durable store");
});

test("an old preflight record is retried after its wait without migration", async t => {
  const home = createHome(t);
  const AT = NOW - 3 * 60 * 60 * 1000;
  fs.mkdirSync(dirname(progressPath(home)), { recursive: true });
  fs.writeFileSync(progressPath(home), JSON.stringify({
    version: 1,
    windowDays: 31,
    lastRunAt: AT,
    recentDay: "2026-11-30",
    gapResetDay: "2026-11-30",
    rotation: null,
    covered: {},
    resume: {},
    skipped: { "agent-00": { reason: PROVIDER_UNAVAILABLE_WITH_CODE, at: AT, tries: 1 } },
  }));
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const paseo = fakePaseo(conversations);

  const waiting = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.deepEqual(paseo.reads, [], "the stored record keeps the conversation out until its wait ends");
  assert.equal(waiting.remaining, 1, "the preflight failure from an older build is not settled");
  assert.equal(waiting.complete, false);
  assert.equal(readProgress(home).skipped["agent-00"].reason, PROVIDER_UNAVAILABLE_WITH_CODE,
    "the old record is read as written, with no migration");

  const retried = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY }));
  assert.deepEqual(paseo.reads, ["agent-00"]);
  assert.equal(retried.scanned, 1);
  assert.deepEqual(readProgress(home).skipped, {}, "the successful read drops the old record");
  const stored = await archive.readDecisions();
  assert.deepEqual(stored.decisions.map(entry => entry.agentId), ["agent-00"],
    "the recovered decision is in the durable store");
});

test("a dead session whose detail names a missing command stays out", async t => {
  const home = createHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0), conversation(1), conversation(2)];
  const failures = new Map([
    ["agent-00", NOT_FOUND],
    ["agent-01", DEAD_SESSION_WITH_COMMAND_DETAIL],
    ["agent-02", "not_found"],
  ]);
  const paseo = fakePaseo(conversations, failures);

  const first = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.equal(first.remaining, 0, "no dead session is work the sweep is waiting on");
  assert.equal(first.complete, true);

  failures.clear();
  paseo.reads.length = 0;
  await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + 10 * DAY }));
  assert.equal(paseo.reads.includes("agent-00"), false);
  assert.equal(paseo.reads.includes("agent-01"), false,
    "the command detail inside a dead-session error does not make it retryable");
  assert.equal(paseo.reads.includes("agent-02"), false,
    "a bare not_found is still never retried by the sweep");
});

test("an ambiguous provider record from an older build is retried after its wait", async t => {
  const home = createHome(t);
  const AT = NOW - 3 * 60 * 60 * 1000;
  fs.mkdirSync(dirname(progressPath(home)), { recursive: true });
  // The record the previous build wrote when a provider name contained `not_found`.
  fs.writeFileSync(progressPath(home), JSON.stringify({
    version: 1,
    windowDays: 31,
    lastRunAt: AT,
    recentDay: "2026-11-30",
    gapResetDay: "2026-11-30",
    rotation: null,
    covered: {},
    resume: {},
    skipped: { "agent-00": { reason: PROVIDER_NAME_WITH_CODE, at: AT, tries: 1 } },
  }));
  const archive = new archiveModule.HistoryArchive({ home });
  const conversations = [conversation(0)];
  const paseo = fakePaseo(conversations);

  // The stored raw reason is classified again: not permanent, still inside its one-day wait.
  const waiting = await backfill.runDecisionBackfill(options(archive, paseo, conversations));
  assert.deepEqual(paseo.reads, [], "the stored record keeps the conversation out until its wait ends");
  assert.equal(waiting.remaining, 1, "a provider name that contains not_found is not settled");
  assert.equal(waiting.complete, false);
  assert.equal(readProgress(home).skipped["agent-00"].reason, PROVIDER_NAME_WITH_CODE,
    "the old record is read as written, with no migration");

  // The wait expires: the old record is enough, the conversation is read and its answer stored.
  const retried = await backfill.runDecisionBackfill(options(archive, paseo, conversations, { now: NOW + DAY }));
  assert.deepEqual(paseo.reads, ["agent-00"]);
  assert.equal(retried.scanned, 1);
  assert.deepEqual(readProgress(home).skipped, {}, "the successful read drops the old record");
  const stored = await archive.readDecisions();
  assert.deepEqual(stored.decisions.map(entry => entry.agentId), ["agent-00"],
    "the recovered decision is in the durable store");
});
