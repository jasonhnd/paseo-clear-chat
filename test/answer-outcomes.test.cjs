const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const os = require("node:os");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const root = resolve(__dirname, "..");
const agentId = "00000000-0000-4000-8000-000000000001";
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
  t.after(async () => {
    const errors = [];
    for (const step of [
      () => stop(),
      () => rmSync(home, { recursive: true, force: true }),
      () => {
        if (previous === undefined) delete process.env.PASEO_HOME;
        else process.env.PASEO_HOME = previous;
      },
    ]) {
      try {
        await step();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "test teardown failed");
  });

  const reads = [];
  // The client names the card send before the message leaves; the turn hook reads only
  // agents with such a pending send.
  const register = (agentId, messageId) => handlers.get("answers.sent")({ agentId, messageId });
  const start = (turnId, agent = { id: agentId }) =>
    hooks.get("agent.turn.before")({ agent, turnId }, { paseo: {} });
  const end = async (entries, outcome = done, { turnId = "next", agent = { id: agentId }, page = {}, refetch, startTurn = true } = {}) => {
    if (startTurn) await start(turnId, agent);
    return hooks.get("agent.turn.after")({ agent, turnId, outcome }, { paseo: { agents: { ref: agentId => ({ timeline: {
      async refetch(options) {
        reads.push({ agentId, options });
        return refetch ? await refetch() : { entries, hasOlder: false, ...page };
      },
    } }) } } });
  };

  function watch() {
    const controller = new AbortController();
    const updates = [];
    handlers.get("answers.outcomes")({}, { signal: controller.signal, push: async update => updates.push(update) });
    return { updates, stop: () => controller.abort() };
  }

  return { end, start, register, reads, watch, stop, modules };
}

test("the turn hook counts distinct touched files and the final state of each tool item", async t => {
  const f = fixture(t);
  f.register(agentId, cardMessageId);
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
  assert.deepEqual(f.reads, [{ agentId, options: { direction: "tail", limit: 1, wholeTurns: true, projection: "projected" } }]);
  assert.equal(updates.length, 1);
  const { outcome: { at, ...summary }, agentId: updatedAgentId, messageId } = updates[0];
  assert.equal(updatedAgentId, agentId);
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

  f.register(agentId, cardMessageId);
  await f.end([row(1, answered, "next2")], done, { turnId: "next2" });
  assert.equal(f.reads.length, 1);
  assert.equal(updates.length, 1);

  // The matched send is settled, so later turns of the same agent are not read either.
  await f.end([row(1, answered, "next3")], done, { turnId: "next3" });
  assert.equal(f.reads.length, 1);
});

test("a turn that opened before the card cannot be attributed to its answer", async t => {
  const cardAt = Date.now() - 1000;
  const f = fixture(t);
  const { updates } = f.watch();
  const id = `clear-chat-answer:${cardAt}:late`;
  f.register(agentId, id);

  const early = new Date(cardAt - 10 * 60_000).toISOString();
  await f.end([row(1, { ...answered, clientMessageId: id }, "early", early)], done, { turnId: "early" });
  assert.deepEqual(updates, [], "a turn that started before the card cannot claim the answer");

  const late = new Date(cardAt + 1_000).toISOString();
  await f.end([row(1, { ...answered, clientMessageId: id }, "late", late)], done, { turnId: "late" });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].outcome.turnId, "late");

  // No timestamp can prove the turn started after the card either.
  const missingId = `clear-chat-answer:${cardAt}:missing`;
  f.register(agentId, missingId);
  await f.end([row(1, { ...answered, clientMessageId: missingId }, "missing", null)], done, { turnId: "missing" });
  assert.equal(updates.length, 1);
});

test("command-shaped failure text never reaches the result", async t => {
  const f = fixture(t);
  const { updates } = f.watch();
  const second = "clear-chat-answer:20:second";
  const third = "clear-chat-answer:30:third";
  const fourth = "clear-chat-answer:40:fourth";
  f.register(agentId, cardMessageId);
  await f.end([row(1, answered)], { kind: "failed", error: { message: "Command failed: npm test -- --runInBand" } });
  f.register(agentId, second);
  await f.end([row(1, { ...answered, clientMessageId: second }, "second")],
    { kind: "failed", error: { message: "Command failed: npm test", code: "E_COMMAND_FAILED" } }, { turnId: "second" });
  f.register(agentId, third);
  await f.end([row(1, { ...answered, clientMessageId: third }, "third")],
    { kind: "failed", error: { message: "Rate limit exceeded" } }, { turnId: "third" });
  f.register(agentId, fourth);
  await f.end([row(1, { ...answered, clientMessageId: fourth }, "fourth")],
    { kind: "failed", error: { message: "Cannot read C:secret" } }, { turnId: "fourth" });

  assert.deepEqual(updates.map(({ outcome }) => outcome.error),
    [undefined, "E_COMMAND_FAILED", "Rate limit exceeded", undefined],
    "command and drive-relative text contribute no detail; a plain error line still does");
  assert.doesNotMatch(JSON.stringify(updates), /Command failed|npm|runInBand|C:secret/);
});

test("no result is guessed from a missing turn, an old run, or an incomplete read", async t => {
  const f = fixture(t);
  f.register(agentId, cardMessageId);
  const { updates } = f.watch();
  await f.end([row(1, answered)], done, { turnId: null });
  const child = { id: "00000000-0000-4000-8000-000000000002", parentAgentId: agentId };
  const background = { id: "00000000-0000-4000-8000-000000000003", background: true };
  f.register(child.id, cardMessageId);
  f.register(background.id, cardMessageId);
  await f.end([row(1, answered)], done, { agent: child });
  await f.end([row(1, answered)], done, { agent: background });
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
  f.register(agentId, cardMessageId);
  const live = f.watch();
  await f.end([row(1, answered)], { kind: "failed", error: { message: "Timed out\nAdditional output" } });
  await f.end([row(1, answered)], done);
  assert.equal(live.updates.length, 1);
  assert.equal(live.updates[0].outcome.kind, "failed");
  assert.equal(live.updates[0].outcome.error, "Timed out");
  live.stop();

  const second = "clear-chat-answer:20:second";
  const third = "clear-chat-answer:30:third";
  f.register(agentId, second);
  const privateError = { kind: "failed", error: { message: "Cannot open src/private file.ts", code: "ENOENT" } };
  await f.end([row(1, { ...answered, clientMessageId: second }, "second")], privateError, { turnId: "second" });
  f.register(agentId, third);
  await f.end([row(1, { ...answered, clientMessageId: third }, "third")], { kind: "canceled", reason: "Private reason" }, { turnId: "third" });
  const { updates } = f.watch();
  assert.deepEqual(updates.map(({ outcome }) => [outcome.kind, outcome.error]), [["failed", "Timed out"], ["failed", "ENOENT"], ["canceled", undefined]]);
  assert.equal(live.updates.length, 1, "a released subscriber sees no later turns");
  assert.doesNotMatch(JSON.stringify(updates), /private file|Private reason|Additional output/);
});

test("an in-flight timeline read cannot publish after contribution cleanup", async t => {
  const f = fixture(t);
  f.register(agentId, cardMessageId);
  const { updates } = f.watch();
  let finish;
  const pending = f.end([], done, { refetch: () => new Promise(resolve => { finish = resolve; }) });
  await Promise.resolve();
  f.stop();
  finish({ entries: [row(1, answered)] });
  await pending;
  assert.deepEqual(updates, []);
});

test("failure receipts never expose arbitrary text or codes, including in stored drafts", async t => {
  const f = fixture(t);
  const { updates } = f.watch();
  const errors = [
    { message: "Cannot open README" },
    { message: 'Cannot read "C:private"' },
    { message: "Cannot open .秘密" },
    { message: "terraform plan failed" },
    { message: "Invalid API key example-token-value" },
    { message: "Command failed", code: "README" },
    { message: "Cannot open README", code: "ENOENT" },
  ];
  for (const [i, error] of errors.entries()) {
    const messageId = `clear-chat-answer:10:error-${i}`;
    const turnId = `failure-${i}`;
    f.register(agentId, messageId);
    await f.end([row(1, { ...answered, clientMessageId: messageId }, turnId)], { kind: "failed", error }, { turnId });
  }
  assert.deepEqual(updates.map(({ outcome }) => outcome.error), [...Array(6).fill(undefined), "ENOENT"]);

  const { answerDraftSchema } = f.modules.load(join(root, "shared/settings.ts"));
  const failed = updates[0].outcome;
  const stored = answerDraftSchema.parse({ schema: 1, sentAnswer: { text: "1A", sentAt: 10,
    outcome: { ...failed, error: "Cannot open README" } } }).sentAnswer;
  assert.equal(stored.outcome.kind, "failed");
  assert.equal(stored.outcome.error, undefined, "legacy draft text must not reach a restored receipt");
  assert.equal(stored.text, "1A");
});

test("an unregistered opener does not borrow a different pending send", async t => {
  const f = fixture(t);
  const { updates } = f.watch();
  const other = "clear-chat-answer:10:other";
  f.register(agentId, other);
  await f.end([row(1, answered)]);
  assert.deepEqual(updates.map(update => update.messageId), []);
  await f.end([row(1, { ...answered, clientMessageId: other }, "second")], done, { turnId: "second" });
  assert.deepEqual(updates.map(update => update.messageId), [other]);
});

test("a turn that starts before registration cannot claim an answer steered into it", async t => {
  const f = fixture(t);
  const { updates } = f.watch();
  const other = "clear-chat-answer:10:other";
  f.register(agentId, other);
  await f.start("next");
  f.register(agentId, cardMessageId);
  await f.end([row(1, answered)], done, { startTurn: false });
  assert.deepEqual(updates, [], "the first recorded user row is not proof of turn admission");

  await f.end([row(1, answered, "unknown-start")], done, { turnId: "unknown-start", startTurn: false });
  assert.deepEqual(updates, [], "a missing start hook is not proof of turn admission");
});

test("answer registration rejects noncanonical agent IDs and out-of-range card timestamps", t => {
  const f = fixture(t);
  const { answerSentRpc } = f.modules.load(join(root, "shared/answer-outcome.ts"));
  const accepts = (agent, id) => answerSentRpc.input.safeParse({ agentId: agent, messageId: id }).success;
  assert.equal(accepts(agentId, cardMessageId), true);
  assert.equal(accepts("x".repeat(1_000_000), cardMessageId), false);
  assert.equal(accepts("not-an-agent", cardMessageId), false);
  assert.equal(accepts(agentId, "clear-chat-answer:8640000000000001:too-late"), false);
});

test("unmatched registrations are capped per agent and across agents", async t => {
  const f = fixture(t);
  const { updates } = f.watch();
  for (let i = 0; i < 300; i++) f.register(agentId, `clear-chat-answer:10:one-${i}`);
  await f.end([row(1, { ...answered, clientMessageId: "clear-chat-answer:10:one-299" })]);
  assert.equal(updates.length, 0, "the per-agent cap rejects new unmatched sends");

  // Fill the global cap with syntactically valid, distinct agents.
  for (let i = 2; i < 1200; i++) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    f.register(id, cardMessageId);
    if (i === 1199) await f.end([row(1, answered, "flood")], done, { turnId: "flood", agent: { id } });
  }
  assert.equal(updates.length, 0, "the global cap rejects new unmatched sends");
});

test("a lossy apply_patch projection does not report its first path as the exact total", async t => {
  const f = fixture(t);
  const { updates } = f.watch();
  f.register(agentId, cardMessageId);
  const patch = { ...tool("patch", "completed", {
    type: "edit", filePath: "first.txt", unifiedDiff: "diff --git a/first.txt b/first.txt\n[Diff truncated]",
  }), name: "apply_patch" };
  await f.end([row(1, answered), row(2, patch), row(3, tool("run", "completed", { type: "shell" }))]);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].outcome.files, undefined, "the count is unknown, not one");
  assert.equal(updates[0].outcome.commands, 1);
  assert.doesNotMatch(JSON.stringify(updates), /first\.txt/);
});

test("the composer receipt matches the count-only baseline for the ledger patch alias", async t => {
  const f = fixture(t);
  const { updates } = f.watch();
  f.register(agentId, cardMessageId);
  await f.end([
    row(1, answered),
    row(2, { ...tool("edit", "completed", { type: "edit", filePath: "src/a.ts" }), name: "edit" }),
    row(3, { ...tool("pathless", "completed", { type: "edit" }), name: "edit" }),
    row(4, { ...tool("patch", "completed", { type: "unknown", input: {} }), name: "patch" }),
    row(5, { ...tool("shell", "failed", { type: "shell" }), name: "shell" }),
  ]);
  assert.equal(updates.length, 1);
  const { at, ...receipt } = updates[0].outcome;
  assert.deepEqual(receipt, { turnId: "next", kind: "completed", files: 1, commands: 1, failed: 1, failedCommands: 1 });
});

test("a structured multi-file patch counts all distinct paths", async t => {
  const f = fixture(t);
  const { updates } = f.watch();
  f.register(agentId, cardMessageId);
  const patch = { ...tool("patch", "completed", {
    type: "unknown", input: { files: [{ path: "first.txt" }, { path: "second.txt" }, { path: "./first.txt" }] }, output: null,
  }), name: "apply_patch" };
  await f.end([row(1, answered), row(2, patch), row(3, tool("write", "completed", { type: "write", filePath: "first.txt" }))]);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].outcome.files, 2);
  assert.doesNotMatch(JSON.stringify(updates), /first\.txt|second\.txt/);
});
