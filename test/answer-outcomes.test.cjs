const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const os = require("node:os");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const root = resolve(__dirname, "..");
const cardMessageId = "clear-chat-answer:10:example";
const answered = { type: "user_message", clientMessageId: cardMessageId, text: "1A" };
const openedAt = "2026-01-01T00:00:00.000Z";
const row = (seqStart, item, turnId = "next", timestamp = openedAt) => ({ seqStart, turnId, timestamp, item });
const tool = (callId, status, detail) => ({ type: "tool_call", callId, status, detail });
const done = { kind: "completed" };

function fixture(t) {
  const home = mkdtempSync(join(os.tmpdir(), "clear-chat-outcomes-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  const modules = createTsModules();
  const hooks = new Map();
  const handlers = new Map();
  const stop = modules.load(join(root, "index.server.ts")).default({
    registerSettings: () => ({ read: async () => ({ status: "invalid" }) }),
    handle: (contract, handler) => handlers.set(contract.name, handler),
    addHook: (name, handler) => { hooks.set(name, handler); return () => hooks.delete(name); },
  });
  t.after(() => {
    stop();
    rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
  });

  const reads = [];
  // The client names the card send before the message leaves; the turn hook reads only
  // agents with such a pending send.
  const register = (agentId, messageId) => handlers.get("answers.sent")({ agentId, messageId });
  const end = (entries, outcome = done, { turnId = "next", agent = { id: "a" }, page = {}, refetch } = {}) =>
    hooks.get("agent.turn.after")({ agent, turnId, outcome }, { paseo: { agents: { ref: agentId => ({ timeline: {
      async refetch(options) {
        reads.push({ agentId, options });
        return refetch ? await refetch() : { entries, ...page };
      },
    } }) } } });

  function watch() {
    const controller = new AbortController();
    const updates = [];
    handlers.get("answers.outcomes")({}, { signal: controller.signal, push: async update => updates.push(update) });
    return { updates, stop: () => controller.abort() };
  }

  return { end, register, reads, watch, stop };
}

test("the turn hook counts distinct touched files and the final state of each tool item", async t => {
  const f = fixture(t);
  f.register("a", cardMessageId);
  const { updates } = f.watch();
  const shell = { type: "shell", command: "run-check" };
  const started = Date.now();
  await f.end([
    row(0, tool("other", "failed", shell), "previous"),
    row(1, answered),
    row(2, tool("write", "completed", { type: "write", filePath: "src/example.ts" })),
    row(4, tool("retry", "completed", shell)),
    row(3, tool("retry", "failed", shell)),
    row(5, tool("edit", "completed", { type: "edit", filePath: "./src/example.ts" })),
    row(6, tool("edit2", "completed", { type: "edit", filePath: "src/other.ts" })),
    row(7, tool("bad", "failed", shell)),
    row(8, tool("repeat-command", "completed", shell)),
    row(9, tool("read", "completed", { type: "read", filePath: "src/read-only.ts" })),
    row(10, tool("edit3", "failed", { type: "edit", filePath: "src/not-written.ts" })),
    row(11, tool("fetch", "canceled", { type: "fetch" })),
    row(12, tool("write2", "completed", { type: "write", filePath: " " })),
    row(12, tool("edit-without-path", "completed", { type: "edit" })),
    row(13, tool("future", "failed", shell), "later"),
  ]);
  assert.deepEqual(f.reads, [{ agentId: "a", options: { direction: "tail", limit: 1, wholeTurns: true, projection: "projected" } }]);
  assert.equal(updates.length, 1);
  const { outcome: { at, ...summary }, agentId, messageId } = updates[0];
  assert.equal(agentId, "a");
  assert.equal(messageId, cardMessageId);
  assert.ok(at >= started && at <= Date.now());
  assert.deepEqual(summary, { kind: "completed", turnId: "next", files: 2, commands: 3, failed: 2, failedCommands: 1 });
  assert.doesNotMatch(JSON.stringify(updates), /example\.ts|run-check|not-written/);
});

test("only turns that follow a registered card send are read", async t => {
  const f = fixture(t);
  const { updates } = f.watch();
  await f.end([row(1, answered)]);
  assert.equal(f.reads.length, 0, "a turn with no pending card send costs no timeline read");
  assert.deepEqual(updates, []);

  f.register("a", cardMessageId);
  await f.end([row(1, answered, "next2")], done, { turnId: "next2" });
  assert.equal(f.reads.length, 1);
  assert.equal(updates.length, 1);

  // The matched send is settled, so later turns of the same agent are not read either.
  await f.end([row(1, answered, "next3")], done, { turnId: "next3" });
  assert.equal(f.reads.length, 1);
});

test("a turn that opened before the card cannot be attributed to its answer", async t => {
  const cardAt = Date.parse("2027-01-01T00:00:00.000Z");
  const f = fixture(t);
  const { updates } = f.watch();
  const id = `clear-chat-answer:${cardAt}:late`;
  f.register("a", id);

  const early = new Date(cardAt - 10 * 60_000).toISOString();
  await f.end([row(1, { ...answered, clientMessageId: id }, "early", early)], done, { turnId: "early" });
  assert.deepEqual(updates, [], "a turn that started before the card cannot claim the answer");

  const late = new Date(cardAt + 1_000).toISOString();
  await f.end([row(1, { ...answered, clientMessageId: id }, "late", late)], done, { turnId: "late" });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].outcome.turnId, "late");

  // No timestamp can prove the turn started after the card either.
  const missingId = `clear-chat-answer:${cardAt}:missing`;
  f.register("a", missingId);
  await f.end([row(1, { ...answered, clientMessageId: missingId }, "missing", null)], done, { turnId: "missing" });
  assert.equal(updates.length, 1);
});

test("command-shaped failure text never reaches the result", async t => {
  const f = fixture(t);
  const { updates } = f.watch();
  const second = "clear-chat-answer:20:second";
  const third = "clear-chat-answer:30:third";
  const fourth = "clear-chat-answer:40:fourth";
  f.register("a", cardMessageId);
  await f.end([row(1, answered)], { kind: "failed", error: { message: "Command failed: npm test -- --runInBand" } });
  f.register("a", second);
  await f.end([row(1, { ...answered, clientMessageId: second }, "second")],
    { kind: "failed", error: { message: "Command failed: npm test", code: "E_COMMAND_FAILED" } }, { turnId: "second" });
  f.register("a", third);
  await f.end([row(1, { ...answered, clientMessageId: third }, "third")],
    { kind: "failed", error: { message: "Rate limit exceeded" } }, { turnId: "third" });
  f.register("a", fourth);
  await f.end([row(1, { ...answered, clientMessageId: fourth }, "fourth")],
    { kind: "failed", error: { message: "Cannot read C:secret" } }, { turnId: "fourth" });

  assert.deepEqual(updates.map(({ outcome }) => outcome.error),
    [undefined, "E_COMMAND_FAILED", "Rate limit exceeded", undefined],
    "command and drive-relative text contribute no detail; a plain error line still does");
  assert.doesNotMatch(JSON.stringify(updates), /Command failed|npm|runInBand|C:secret/);
});

test("no result is guessed from a missing turn, an old run, or an incomplete read", async t => {
  const f = fixture(t);
  f.register("a", cardMessageId);
  const { updates } = f.watch();
  await f.end([row(1, answered)], done, { turnId: null });
  await f.end([row(1, answered)], done, { agent: { id: "child", parentAgentId: "a" } });
  await f.end([row(1, answered)], done, { agent: { id: "helper", background: true } });
  assert.equal(f.reads.length, 0);
  await f.end([row(1, answered, "later")]);
  await f.end([
    row(0, { type: "user_message", text: "1A", clientMessageId: "unrelated-message" }),
    row(1, answered),
  ]);
  await f.end([row(1, answered)], done, { page: { gap: true } });
  await f.end([row(1, answered)], done, { page: { staleCursor: true } });
  await f.end([row(1, answered)], done, { refetch: async () => { throw new Error("Unavailable"); } });
  await f.end([row(1, { type: "assistant_message", text: "I finished." })]);
  assert.deepEqual(updates, []);
});

test("the first terminal outcome wins and is replayed without raw paths or cancellation reasons", async t => {
  const f = fixture(t);
  f.register("a", cardMessageId);
  const live = f.watch();
  await f.end([row(1, answered)], { kind: "failed", error: { message: "Timed out\nAdditional output" } });
  await f.end([row(1, answered)], done);
  assert.equal(live.updates.length, 1);
  assert.equal(live.updates[0].outcome.kind, "failed");
  assert.equal(live.updates[0].outcome.error, "Timed out");
  live.stop();

  const second = "clear-chat-answer:20:second";
  const third = "clear-chat-answer:30:third";
  f.register("a", second);
  const privateError = { kind: "failed", error: { message: "Cannot open src/private file.ts", code: "ENOENT" } };
  await f.end([row(1, { ...answered, clientMessageId: second }, "second")], privateError, { turnId: "second" });
  f.register("a", third);
  await f.end([row(1, { ...answered, clientMessageId: third }, "third")], { kind: "canceled", reason: "Private reason" }, { turnId: "third" });
  const { updates } = f.watch();
  assert.deepEqual(updates.map(({ outcome }) => [outcome.kind, outcome.error]), [["failed", "Timed out"], ["failed", "ENOENT"], ["canceled", undefined]]);
  assert.equal(live.updates.length, 1, "a released subscriber sees no later turns");
  assert.doesNotMatch(JSON.stringify(updates), /private file|Private reason|Additional output/);
});

test("an in-flight timeline read cannot publish after contribution cleanup", async t => {
  const f = fixture(t);
  f.register("a", cardMessageId);
  const { updates } = f.watch();
  let finish;
  const pending = f.end([], done, { refetch: () => new Promise(resolve => { finish = resolve; }) });
  f.stop();
  finish({ entries: [row(1, answered)] });
  await pending;
  assert.deepEqual(updates, []);
});
