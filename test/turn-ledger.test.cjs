const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { dirname, join, resolve, sep } = require("node:path");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Per-turn token readings for the Hermes family come from the Hermes session ledger
// (`state.db` sessions.output_tokens): the server samples it before and after a turn,
// settles the end value with two equal reads, and the client maps each returned turn id
// to that turn's last formal reply. Per-turn providers keep their own reported usage.

const repositoryRoot = resolve(__dirname, "..");
const SCHEMA = `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    output_tokens INTEGER DEFAULT 0,
    started_at REAL NOT NULL DEFAULT 0,
    end_reason TEXT,
    parent_session_id TEXT,
    source TEXT,
    model_config TEXT
  );
`;

function makeRoot(t) {
  const root = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-turn-ledger-"));
  assert.equal(resolve(root).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Hermes root must live outside the repository");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function dbPath(root, profile) {
  return profile ? join(root, "profiles", profile, "state.db") : join(root, "state.db");
}

function createDatabase(root, profile, { corrupt = false } = {}) {
  const path = dbPath(root, profile);
  fs.mkdirSync(dirname(path), { recursive: true });
  if (corrupt) {
    fs.writeFileSync(path, "this is not a database at all");
    return path;
  }
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  db.close();
  return path;
}

function insertSession(path, row) {
  const db = new DatabaseSync(path);
  try {
    db.prepare(`
      INSERT INTO sessions (id, output_tokens, started_at, end_reason, parent_session_id, source, model_config)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.id,
      row.outputTokens ?? 0,
      row.startedAt ?? 1000,
      row.endReason ?? null,
      row.parentSessionId ?? null,
      row.source ?? "local",
      row.modelConfig ?? null,
    );
  } finally {
    db.close();
  }
}

function writeSession(path, id, patch) {
  const db = new DatabaseSync(path);
  try {
    const fields = [];
    const values = [];
    for (const [column, value] of Object.entries(patch)) {
      fields.push(`${column} = ?`);
      values.push(value);
    }
    if (!fields.length) return;
    values.push(id);
    db.prepare(`UPDATE sessions SET ${fields.join(", ")} WHERE id = ?`).run(...values);
  } finally {
    db.close();
  }
}

function manualClock(start = 1_000_000) {
  let time = start;
  const queue = [];
  const flush = async (rounds = 12) => {
    for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve));
  };
  const now = () => time;
  const sleep = ms => new Promise(resolve => { queue.push({ ms, resolve }); });
  const advance = ms => { time += ms; };
  const resolveNext = async () => {
    await flush(4);
    const item = queue.shift();
    if (!item) return false;
    item.resolve();
    await flush(6);
    return true;
  };
  const step = async before => {
    await flush(4);
    const item = queue.shift();
    if (!item) return false;
    time += item.ms;
    if (before) await before(time);
    item.resolve();
    await flush(6);
    return true;
  };
  const pump = async ({ maxSteps = 60, before } = {}) => {
    for (let i = 0; i < maxSteps; i += 1) {
      const did = await step(before);
      if (!did) return;
    }
  };
  return { now, sleep, advance, resolveNext, step, pump, flush, queue, get time() { return time; } };
}

function serverFixture(t, options = {}) {
  const root = options.root ?? makeRoot(t);
  const tsModules = createTsModules();
  const module = tsModules.load(join(repositoryRoot, "server/turn-ledger.ts"));
  const clock = options.clock ?? null;
  const ledger = module.createTurnLedger({
    root,
    ...(clock ? { now: clock.now, sleep: clock.sleep } : {}),
    ...(options.ledger ?? {}),
  });
  t.after(() => ledger.stop());
  const session = {
    id: options.sessionId ?? "session-a",
    provider: options.provider ?? "hermes-test",
    runtimeOnly: options.runtimeOnly ?? false,
    activeTurn: options.activeTurn ?? null,
  };
  const paseo = {
    agents: {
      ref: () => ({
        refresh: async () => {
          if (options.refreshDelayMs && clock && session.activeTurn) await clock.sleep(options.refreshDelayMs);
          return {
            agent: {
              id: "agent-a",
              provider: session.provider,
              activeTurn: session.activeTurn,
              ...(session.runtimeOnly
                ? { persistence: null, runtimeInfo: { sessionId: session.id } }
                : { persistence: { sessionId: session.id } }),
            },
          };
        },
      }),
    },
  };
  const agent = (overrides = {}) => ({
    id: overrides.id ?? "agent-a",
    provider: overrides.provider ?? session.provider,
    background: overrides.background ?? false,
    parentAgentId: overrides.parentAgentId ?? null,
    workspaceId: null,
    cwd: "/tmp",
    title: null,
    metadata: {},
  });
  const startTurn = (turnId, overrides = {}) =>
    ledger.start({ agent: agent(overrides), turnId }, paseo);
  const endTurn = (turnId, kind = "completed", overrides = {}) => {
    const outcome = kind === "completed" ? { kind: "completed" }
      : kind === "failed" ? { kind: "failed", error: { message: "boom" } }
        : { kind: "canceled", reason: "stop" };
    ledger.end({ agent: agent(overrides), turnId, outcome }, paseo);
  };
  return { root, module, ledger, session, paseo, startTurn, endTurn, clock };
}

async function settleServer(clock, extra = 20) {
  await clock.flush(extra);
}

// Fire the start trust re-read timers without moving the simulated clock, so a turn's
// recorded duration still reflects only the test's own advance() calls.
async function confirmStart(clock) {
  for (let i = 0; i < 4; i += 1) {
    await clock.flush(8);
    while (clock.queue.length) {
      const item = clock.queue.shift();
      item.resolve();
    }
  }
  await clock.flush(8);
}

function readTurns(ledger, agentId = "agent-a") {
  return ledger.read({ agentId }).then(result => result.turns);
}

test("a completed Hermes turn stores the ledger difference and its whole-turn duration", async t => {
  const clock = manualClock(1_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, "hermes");
  insertSession(db, { id: f.session.id, outputTokens: 1000 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(1200);
  writeSession(db, f.session.id, { output_tokens: 1600 });
  f.endTurn("t1");
  await settleServer(clock);
  await clock.step();
  const turns = await readTurns(f.ledger);
  assert.deepEqual(turns, [{ turnId: "t1", tokens: 600, durationMs: 1200 }]);
  assert.equal(f.module.openLedgerHandlesForTests(), 0);
});

test("three consecutive turns each read the ledger without carrying a counter between them", async t => {
  const clock = manualClock(10_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  const expected = [
    { turnId: "t1", end: 300, duration: 500 },
    { turnId: "t2", end: 600, duration: 700 },
    { turnId: "t3", end: 900, duration: 300 },
  ];
  for (const turn of expected) {
    f.startTurn(turn.turnId);
    await confirmStart(clock);
    clock.advance(turn.duration);
    writeSession(db, f.session.id, { output_tokens: turn.end });
    f.endTurn(turn.turnId);
    await settleServer(clock);
    await clock.step();
    await settleServer(clock);
  }
  const turns = await readTurns(f.ledger);
  assert.deepEqual(turns, [
    { turnId: "t1", tokens: 200, durationMs: 500 },
    { turnId: "t2", tokens: 300, durationMs: 700 },
    { turnId: "t3", tokens: 300, durationMs: 300 },
  ]);
});

test("the ledger keeps the true count when an in-memory total would happen to rise by 211", async t => {
  // The ledger diff is 2,892; the old in-memory differencing path could read 211 when a
  // rebuilt counter landed just above the previous total.
  const clock = manualClock(2_000);
  const f = serverFixture(t, { clock, sessionId: "session-ledger-example" });
  const db = createDatabase(f.root, "hermes");
  insertSession(db, { id: f.session.id, outputTokens: 150_000 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(1000);
  writeSession(db, f.session.id, { output_tokens: 152_892 });
  f.endTurn("t1");
  await settleServer(clock);
  await clock.step();
  const turns = await readTurns(f.ledger);
  assert.deepEqual(turns, [{ turnId: "t1", tokens: 2892, durationMs: 1000 }]);
});

test("a new conversation starts from zero and reads its first written row", async t => {
  const clock = manualClock(3_000);
  const f = serverFixture(t, { clock, sessionId: "session-new" });
  const db = createDatabase(f.root, "fresh");
  insertSession(db, { id: "some-other-session", outputTokens: 999 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(800);
  insertSession(db, { id: f.session.id, outputTokens: 420 });
  f.endTurn("t1");
  await settleServer(clock);
  await clock.step();
  const turns = await readTurns(f.ledger);
  assert.deepEqual(turns, [{ turnId: "t1", tokens: 420, durationMs: 800 }]);
});

test("a ledger row written three seconds after the turn end is still read correctly", async t => {
  const clock = manualClock(4_000);
  const f = serverFixture(t, { clock, sessionId: "session-late" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 1000 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(1000);
  f.endTurn("t1");
  await settleServer(clock);
  const endAt = f.clock.time;
  let wrote = false;
  await clock.pump({
    maxSteps: 30,
    before: time => {
      if (!wrote && time >= endAt + 3000) {
        wrote = true;
        writeSession(db, f.session.id, { output_tokens: 3892 });
      }
    },
  });
  const turns = await readTurns(f.ledger);
  assert.equal(wrote, true);
  assert.deepEqual(turns, [{ turnId: "t1", tokens: 2892, durationMs: 1000 }]);
});

test("a value that keeps changing past eight seconds yields no reading", async t => {
  const clock = manualClock(5_000);
  const f = serverFixture(t, { clock, sessionId: "session-slow" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(1000);
  f.endTurn("t1");
  await settleServer(clock);
  const endAt = clock.now();
  let writes = 0;
  await clock.pump({
    maxSteps: 40,
    before: time => {
      writes += 1;
      writeSession(db, f.session.id, { output_tokens: 100 + (time - endAt) });
    },
  });
  assert.ok(writes >= 2, "the value was written more than once");
  assert.deepEqual(await readTurns(f.ledger), []);
  assert.equal(clock.queue.length, 0);
  assert.equal(f.module.openLedgerHandlesForTests(), 0);
});

test("a failed or canceled turn yields no reading and leaves the next turn clean", async t => {
  const clock = manualClock(6_000);
  const f = serverFixture(t, { clock, sessionId: "session-failed" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 500 });
  f.endTurn("t1", "failed");
  await settleServer(clock);
  await clock.step(); // the failed turn's tail settles at its written value
  assert.deepEqual(await readTurns(f.ledger), []);
  assert.equal(clock.queue.length, 0);

  f.startTurn("t2");
  await confirmStart(clock);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 700 });
  f.endTurn("t2", "canceled");
  await settleServer(clock);
  await clock.step(); // the canceled turn's tail settles too
  assert.deepEqual(await readTurns(f.ledger), []);
  assert.equal(clock.queue.length, 0);

  f.startTurn("t3");
  await confirmStart(clock);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 800 });
  f.endTurn("t3");
  await settleServer(clock);
  await clock.step();
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t3", tokens: 100, durationMs: 500 }]);
});

test("a session id change between start and end yields no reading", async t => {
  const clock = manualClock(7_000);
  const f = serverFixture(t, { clock, sessionId: "session-one" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: "session-one", outputTokens: 100 });
  insertSession(db, { id: "session-two", outputTokens: 500 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(400);
  f.session.id = "session-two";
  f.endTurn("t1");
  await settleServer(clock);
  await clock.pump({ maxSteps: 5 });
  assert.deepEqual(await readTurns(f.ledger), []);
  assert.equal(clock.queue.length, 0);
});

test("a compression end or a compression continuation yields no reading", async t => {
  await t.test("end_reason is compression", async t2 => {
    const clock = manualClock(8_000);
    const f = serverFixture(t2, { clock, sessionId: "session-compressed" });
    const db = createDatabase(f.root, null);
    insertSession(db, { id: f.session.id, outputTokens: 100 });
    f.startTurn("t1");
    await confirmStart(clock);
    clock.advance(500);
    writeSession(db, f.session.id, { output_tokens: 600, end_reason: "compression" });
    f.endTurn("t1");
    await settleServer(clock);
    await clock.pump({ maxSteps: 5 });
    assert.deepEqual(await readTurns(f.ledger), []);
  });

  await t.test("a compression continuation row points at it", async t2 => {
    const clock = manualClock(9_000);
    const f = serverFixture(t2, { clock, sessionId: "session-rotated" });
    const db = createDatabase(f.root, null);
    insertSession(db, { id: f.session.id, outputTokens: 100 });
    f.startTurn("t1");
    await confirmStart(clock);
    clock.advance(500);
    writeSession(db, f.session.id, { output_tokens: 600 });
    insertSession(db, {
      id: "session-rotated-child", outputTokens: 0, startedAt: 2000,
      parentSessionId: f.session.id, source: "local",
    });
    f.endTurn("t1");
    await settleServer(clock);
    await clock.pump({ maxSteps: 5 });
    assert.deepEqual(await readTurns(f.ledger), []);
  });

  await t.test("a subagent child row does not count as compression", async t2 => {
    const clock = manualClock(9_500);
    const f = serverFixture(t2, { clock, sessionId: "session-parent" });
    const db = createDatabase(f.root, null);
    insertSession(db, { id: f.session.id, outputTokens: 100 });
    f.startTurn("t1");
    await confirmStart(clock);
    clock.advance(500);
    writeSession(db, f.session.id, { output_tokens: 600 });
    insertSession(db, {
      id: "subagent-child", outputTokens: 50, startedAt: 2000,
      parentSessionId: f.session.id, source: "subagent",
    });
    f.endTurn("t1");
    await settleServer(clock);
    await clock.step();
    assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 500, durationMs: 500 }]);
  });
});

test("no ledger database, or an unreadable one, yields no reading and closes every handle", async t => {
  await t.test("no database exists", async t2 => {
    const clock = manualClock(10_000);
    const f = serverFixture(t2, { clock, sessionId: "session-none" });
    f.startTurn("t1");
    await confirmStart(clock);
    clock.advance(500);
    createDatabase(f.root, null);
    const db = dbPath(f.root, null);
    insertSession(db, { id: f.session.id, outputTokens: 500 });
    f.endTurn("t1");
    await settleServer(clock);
    await clock.pump({ maxSteps: 5 });
    assert.deepEqual(await readTurns(f.ledger), []);
    assert.equal(f.module.openLedgerHandlesForTests(), 0);
  });

  await t.test("one database cannot be opened", async t2 => {
    const clock = manualClock(11_000);
    const f = serverFixture(t2, { clock, sessionId: "session-broken" });
    createDatabase(f.root, "broken", { corrupt: true });
    const good = createDatabase(f.root, "good");
    f.startTurn("t1");
    await confirmStart(clock);
    clock.advance(500);
    insertSession(good, { id: f.session.id, outputTokens: 500 });
    f.endTurn("t1");
    await settleServer(clock);
    await clock.pump({ maxSteps: 5 });
    assert.deepEqual(await readTurns(f.ledger), []);
    assert.equal(f.module.openLedgerHandlesForTests(), 0);
  });

  await t.test("a missing session row after a known start yields no reading", async t2 => {
    const clock = manualClock(12_000);
    const f = serverFixture(t2, { clock, sessionId: "session-vanished" });
    const db = createDatabase(f.root, null);
    insertSession(db, { id: f.session.id, outputTokens: 100 });
    f.startTurn("t1");
    await confirmStart(clock);
    clock.advance(500);
    const writer = new DatabaseSync(db);
    writer.prepare("DELETE FROM sessions WHERE id = ?").run(f.session.id);
    writer.close();
    f.endTurn("t1");
    await settleServer(clock);
    await clock.pump({ maxSteps: 5 });
    assert.deepEqual(await readTurns(f.ledger), []);
    assert.equal(f.module.openLedgerHandlesForTests(), 0);
  });
});

test("a runtimeInfo session id is used when persistence carries none", async t => {
  const clock = manualClock(13_000);
  const f = serverFixture(t, { clock, sessionId: "runtime-session", runtimeOnly: true });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 50 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 150 });
  f.endTurn("t1");
  await settleServer(clock);
  await clock.step();
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 100, durationMs: 500 }]);
});

test("two back-to-back turns finish the first one from the next start baseline", async t => {
  const clock = manualClock(14_000);
  const f = serverFixture(t, { clock, sessionId: "session-close" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(1000);
  writeSession(db, f.session.id, { output_tokens: 300 });
  f.endTurn("t1");
  await settleServer(clock);
  // The first end read saw 300 and the settle sleep is still pending.
  assert.equal(clock.queue.length, 1);
  clock.advance(50);
  f.startTurn("t2");
  await settleServer(clock);
  await confirmStart(clock);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 200, durationMs: 1000 }]);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 450 });
  f.endTurn("t2");
  await settleServer(clock);
  await clock.pump({ maxSteps: 3 });
  assert.deepEqual(await readTurns(f.ledger), [
    { turnId: "t1", tokens: 200, durationMs: 1000 },
    { turnId: "t2", tokens: 150, durationMs: 500 },
  ]);
});

test("a start baseline read more than 500 ms after the turn started yields no reading, and startedAt sets the duration", async t => {
  await t.test("late start read is discarded", async t2 => {
    const clock = manualClock(20_000);
    const f = serverFixture(t2, { clock, sessionId: "session-late-start" });
    const db = createDatabase(f.root, null);
    insertSession(db, { id: f.session.id, outputTokens: 100 });
    f.session.activeTurn = { turnId: "t1", startedAt: new Date(clock.now() - 600).toISOString() };
    f.startTurn("t1");
    await confirmStart(clock);
    clock.advance(1000);
    writeSession(db, f.session.id, { output_tokens: 300 });
    f.endTurn("t1");
    await settleServer(clock);
    await clock.step();
    assert.deepEqual(await readTurns(f.ledger), []);
  });

  await t.test("a start inside 500 ms uses startedAt for the duration", async t2 => {
    const clock = manualClock(30_000);
    const f = serverFixture(t2, { clock, sessionId: "session-early-start" });
    const db = createDatabase(f.root, null);
    insertSession(db, { id: f.session.id, outputTokens: 100 });
    f.session.activeTurn = { turnId: "t1", startedAt: new Date(clock.now() - 200).toISOString() };
    f.startTurn("t1");
    await confirmStart(clock);
    clock.advance(1000);
    writeSession(db, f.session.id, { output_tokens: 300 });
    f.endTurn("t1");
    await settleServer(clock);
    await clock.step();
    assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 200, durationMs: 1200 }]);
  });
});

test("the remembered session id is read synchronously before a slow refresh, and a changed session is re-read", async t => {
  await t.test("slow refresh still uses the synchronous read", async t2 => {
    const clock = manualClock(40_000);
    const f = serverFixture(t2, { clock, sessionId: "session-slow-refresh", refreshDelayMs: 800 });
    const db = createDatabase(f.root, null);
    insertSession(db, { id: f.session.id, outputTokens: 100 });
    f.startTurn("t1");
    await confirmStart(clock);
    clock.advance(500);
    writeSession(db, f.session.id, { output_tokens: 200 });
    f.endTurn("t1");
    await settleServer(clock);
    await clock.step();
    // The second turn's refresh is slow; the baseline must be the synchronous read at hook time.
    f.session.activeTurn = { turnId: "t2", startedAt: new Date(clock.now() - 100).toISOString() };
    f.startTurn("t2");
    await settleServer(clock);
    // Release the delayed refresh (it queued a sleep of refreshDelayMs).
    while (clock.queue.length) await clock.step();
    clock.advance(500);
    writeSession(db, f.session.id, { output_tokens: 350 });
    f.endTurn("t2");
    await settleServer(clock);
    await clock.pump({ maxSteps: 5 });
    const turns = await readTurns(f.ledger);
    assert.deepEqual(turns.map(turn => ({ turnId: turn.turnId, tokens: turn.tokens })), [
      { turnId: "t1", tokens: 100 },
      { turnId: "t2", tokens: 150 },
    ]);
    assert.ok(turns.every(turn => turn.durationMs > 0));
  });

  await t.test("a changed session invalidates the remembered baseline", async t2 => {
    const clock = manualClock(50_000);
    const f = serverFixture(t2, { clock, sessionId: "session-old", refreshDelayMs: 1 });
    const db = createDatabase(f.root, null);
    insertSession(db, { id: "session-old", outputTokens: 100 });
    insertSession(db, { id: "session-new", outputTokens: 500 });
    f.startTurn("t1");
    await confirmStart(clock);
    while (clock.queue.length) await clock.step();
    clock.advance(500);
    writeSession(db, "session-old", { output_tokens: 200 });
    f.endTurn("t1");
    await settleServer(clock);
    while (clock.queue.length) await clock.step();
    f.session.id = "session-new";
    f.session.activeTurn = null;
    f.startTurn("t2");
    await settleServer(clock);
    while (clock.queue.length) await clock.step();
    clock.advance(500);
    writeSession(db, "session-new", { output_tokens: 600 });
    f.endTurn("t2");
    await settleServer(clock);
    await clock.pump({ maxSteps: 5 });
    const turns = await readTurns(f.ledger);
    assert.deepEqual(turns.map(turn => ({ turnId: turn.turnId, tokens: turn.tokens })), [
      { turnId: "t1", tokens: 100 },
      { turnId: "t2", tokens: 100 },
    ]);
    assert.ok(turns.every(turn => turn.durationMs > 0));
  });
});

test("back-to-back turns resolve both turns: A ends and B starts in the same millisecond", async t => {
  const clock = manualClock(60_000);
  const f = serverFixture(t, { clock, sessionId: "session-ab" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(1000);
  writeSession(db, f.session.id, { output_tokens: 300 });
  f.endTurn("t1");
  // Same millisecond: B starts before A's end settle has read anything.
  f.startTurn("t2");
  await settleServer(clock);
  await clock.step(); // the 150 ms re-read
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 200, durationMs: 1000 }]);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 450 });
  f.endTurn("t2");
  await settleServer(clock);
  await clock.pump({ maxSteps: 5 });
  assert.deepEqual(await readTurns(f.ledger), [
    { turnId: "t1", tokens: 200, durationMs: 1000 },
    { turnId: "t2", tokens: 150, durationMs: 650 },
  ]);
});

test("a late write from the previous turn never lands in the next turn, and the following turn recovers", async t => {
  const clock = manualClock(70_000);
  const f = serverFixture(t, { clock, sessionId: "session-ab-race" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 0 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(1000);
  // The previous turn's 2,000 tokens have not reached the ledger when the next turn samples.
  f.endTurn("t1");
  await settleServer(clock);
  f.startTurn("t2");
  await settleServer(clock);
  await confirmStart(clock);
  assert.deepEqual(await readTurns(f.ledger), []);
  writeSession(db, f.session.id, { output_tokens: 2000 });
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 2500 });
  f.endTurn("t2");
  await settleServer(clock);
  await clock.pump({ maxSteps: 25 });
  assert.deepEqual(await readTurns(f.ledger), []);
  f.startTurn("t3");
  await confirmStart(clock);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 2800 });
  f.endTurn("t3");
  await settleServer(clock);
  await clock.step();
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t3", tokens: 300, durationMs: 500 }]);
});

test("a failed turn's late write stays out of the next turn, and the following turn recovers", async t => {
  const clock = manualClock(18_000);
  const f = serverFixture(t, { clock, sessionId: "session-failed-late" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(400);
  f.endTurn("t1", "failed");
  await settleServer(clock);
  f.startTurn("t2");
  await settleServer(clock);
  await confirmStart(clock);
  writeSession(db, f.session.id, { output_tokens: 800 });
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 1000 });
  f.endTurn("t2");
  await settleServer(clock);
  await clock.pump({ maxSteps: 25 });
  assert.deepEqual(await readTurns(f.ledger), []);
  f.startTurn("t3");
  await confirmStart(clock);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 1300 });
  f.endTurn("t3");
  await settleServer(clock);
  await clock.step();
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t3", tokens: 300, durationMs: 500 }]);
});

test("a canceled turn followed immediately by the next turn keeps both empty until a clean turn", async t => {
  const clock = manualClock(19_000);
  const f = serverFixture(t, { clock, sessionId: "session-cancel-late" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(400);
  f.endTurn("t1", "canceled");
  f.startTurn("t2");
  await settleServer(clock);
  await confirmStart(clock);
  writeSession(db, f.session.id, { output_tokens: 800 });
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 1000 });
  f.endTurn("t2");
  await settleServer(clock);
  await clock.pump({ maxSteps: 25 });
  assert.deepEqual(await readTurns(f.ledger), []);
  f.startTurn("t3");
  await confirmStart(clock);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 1300 });
  f.endTurn("t3");
  await settleServer(clock);
  await clock.step();
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t3", tokens: 300, durationMs: 500 }]);
});

test("a failed turn that already settled lets the next turn store a reading", async t => {
  const clock = manualClock(21_000);
  const f = serverFixture(t, { clock, sessionId: "session-failed-settled" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(400);
  writeSession(db, f.session.id, { output_tokens: 500 });
  f.endTurn("t1", "failed");
  await settleServer(clock);
  await clock.step();
  assert.deepEqual(await readTurns(f.ledger), []);
  f.startTurn("t2");
  await confirmStart(clock);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 700 });
  f.endTurn("t2");
  await settleServer(clock);
  await clock.step();
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t2", tokens: 200, durationMs: 500 }]);
});

test("a failed turn that wrote nothing settles after the full window and the next turn reads normally", async t => {
  const clock = manualClock(22_000);
  const f = serverFixture(t, { clock, sessionId: "session-failed-empty" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(300);
  f.endTurn("t1", "failed");
  await settleServer(clock);
  await clock.pump({ maxSteps: 22 });
  assert.deepEqual(await readTurns(f.ledger), []);
  f.startTurn("t2");
  await confirmStart(clock);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 400 });
  f.endTurn("t2");
  await settleServer(clock);
  await clock.step();
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t2", tokens: 300, durationMs: 500 }]);
});

test("two normal turns back to back both store their own difference", async t => {
  const clock = manualClock(23_000);
  const f = serverFixture(t, { clock, sessionId: "session-adjacent" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(1000);
  writeSession(db, f.session.id, { output_tokens: 300 });
  f.endTurn("t1");
  await settleServer(clock);
  f.startTurn("t2");
  await settleServer(clock);
  await confirmStart(clock);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 200, durationMs: 1000 }]);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 450 });
  f.endTurn("t2");
  await settleServer(clock);
  await clock.step();
  assert.deepEqual(await readTurns(f.ledger), [
    { turnId: "t1", tokens: 200, durationMs: 1000 },
    { turnId: "t2", tokens: 150, durationMs: 500 },
  ]);
});

test("another writer between turns that has settled does not disturb the next turn", async t => {
  const clock = manualClock(24_000);
  const f = serverFixture(t, { clock, sessionId: "session-other-writer" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(1000);
  writeSession(db, f.session.id, { output_tokens: 300 });
  f.endTurn("t1");
  await settleServer(clock);
  await clock.step();
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 200, durationMs: 1000 }]);
  writeSession(db, f.session.id, { output_tokens: 400 });
  f.startTurn("t2");
  await confirmStart(clock);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 500 });
  f.endTurn("t2");
  await settleServer(clock);
  await clock.step();
  assert.deepEqual(await readTurns(f.ledger), [
    { turnId: "t1", tokens: 200, durationMs: 1000 },
    { turnId: "t2", tokens: 100, durationMs: 500 },
  ]);
});

test("a next turn that starts before the previous end event is never proven", async t => {
  const clock = manualClock(25_000);
  const f = serverFixture(t, { clock, sessionId: "session-no-end" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(1000);
  writeSession(db, f.session.id, { output_tokens: 300 });
  f.startTurn("t2");
  await confirmStart(clock);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 450 });
  f.endTurn("t2");
  await settleServer(clock);
  await clock.pump({ maxSteps: 25 });
  assert.deepEqual(await readTurns(f.ledger), []);
});

test("a session change starts the new session from its own baseline and drops the old tail", async t => {
  const clock = manualClock(26_000);
  const f = serverFixture(t, { clock, sessionId: "session-old-tail" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: "session-old-tail", outputTokens: 100 });
  insertSession(db, { id: "session-new-tail", outputTokens: 500 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(500);
  writeSession(db, "session-old-tail", { output_tokens: 600 });
  f.endTurn("t1");
  await settleServer(clock);
  f.session.id = "session-new-tail";
  f.session.activeTurn = null;
  f.startTurn("t2");
  await settleServer(clock);
  await confirmStart(clock);
  assert.deepEqual(await readTurns(f.ledger), []);
  clock.advance(500);
  writeSession(db, "session-new-tail", { output_tokens: 600 });
  f.endTurn("t2");
  await settleServer(clock);
  await clock.step();
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t2", tokens: 100, durationMs: 500 }]);
});

test("two agents sharing one session id with overlapping turns both yield no reading", async t => {
  await t.test("both turns running at the same time", async t2 => {
    const clock = manualClock(27_000);
    const f = serverFixture(t2, { clock, sessionId: "session-shared" });
    const db = createDatabase(f.root, null);
    insertSession(db, { id: f.session.id, outputTokens: 100 });
    f.startTurn("t1");
    await confirmStart(clock);
    f.startTurn("u1", { id: "agent-b" });
    await confirmStart(clock);
    clock.advance(500);
    writeSession(db, f.session.id, { output_tokens: 200 });
    f.endTurn("t1");
    await settleServer(clock);
    clock.advance(500);
    writeSession(db, f.session.id, { output_tokens: 300 });
    f.endTurn("u1", "completed", { id: "agent-b" });
    await settleServer(clock);
    await clock.pump({ maxSteps: 25 });
    assert.deepEqual(await readTurns(f.ledger, "agent-a"), []);
    assert.deepEqual(await readTurns(f.ledger, "agent-b"), []);
    assert.equal(f.module.openLedgerHandlesForTests(), 0);
  });

  await t.test("the first turn ended but its tail was still unsettled", async t2 => {
    const clock = manualClock(27_500);
    const f = serverFixture(t2, { clock, sessionId: "session-shared-unsettled" });
    const db = createDatabase(f.root, null);
    insertSession(db, { id: f.session.id, outputTokens: 100 });
    f.startTurn("t1");
    await confirmStart(clock);
    clock.advance(500);
    writeSession(db, f.session.id, { output_tokens: 200 });
    f.endTurn("t1");
    await settleServer(clock);
    f.startTurn("u1", { id: "agent-b" });
    await settleServer(clock);
    await confirmStart(clock);
    clock.advance(500);
    writeSession(db, f.session.id, { output_tokens: 300 });
    f.endTurn("u1", "completed", { id: "agent-b" });
    await settleServer(clock);
    await clock.pump({ maxSteps: 25 });
    assert.deepEqual(await readTurns(f.ledger, "agent-a"), []);
    assert.deepEqual(await readTurns(f.ledger, "agent-b"), []);
  });
});

test("stopping the ledger clears tails and live turn state", async t => {
  const clock = manualClock(28_000);
  const f = serverFixture(t, { clock, sessionId: "session-stop-tail" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(500);
  f.endTurn("t1", "failed");
  await settleServer(clock);
  assert.equal(f.ledger.tailStateForTests().tails, 1);
  assert.equal(f.ledger.tailStateForTests().liveTurns, 1);
  assert.ok(f.ledger.pendingDelaysForTests() >= 1);
  f.ledger.stop();
  assert.deepEqual(f.ledger.tailStateForTests(), { tails: 0, liveTurns: 0 });
  assert.equal(f.ledger.pendingDelaysForTests(), 0);
  assert.equal(f.ledger.pendingWaitersForTests(), 0);
  assert.equal(f.module.openLedgerHandlesForTests(), 0);
});

test("readings are capped at 500 in total across agents", async t => {
  const root = makeRoot(t);
  const tsModules = createTsModules();
  const module = tsModules.load(join(repositoryRoot, "server/turn-ledger.ts"));
  let time = 80_000;
  const ledger = module.createTurnLedger({
    root,
    now: () => time,
    sleep: async ms => { time += ms; },
  });
  t.after(() => ledger.stop());
  const db = createDatabase(root, null);
  insertSession(db, { id: "session-cap", outputTokens: 0 });
  const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent: { persistence: { sessionId: "session-cap" } } }) }) } };
  let value = 0;
  for (let i = 0; i < 501; i += 1) {
    const agentId = `cap-agent-${Math.floor(i / 50)}`;
    const agent = { id: agentId, provider: "hermes-test", background: false };
    ledger.start({ agent, turnId: `t${i}` }, paseo);
    for (let j = 0; j < 8; j += 1) await new Promise(resolve => setImmediate(resolve));
    time += 10;
    value += 10;
    writeSession(db, "session-cap", { output_tokens: value });
    ledger.end({ agent, turnId: `t${i}`, outcome: { kind: "completed" } }, paseo);
    for (let j = 0; j < 16; j += 1) await new Promise(resolve => setImmediate(resolve));
  }
  const counts = [];
  for (let a = 0; a <= 10; a += 1) {
    counts.push((await ledger.read({ agentId: `cap-agent-${a}` })).turns.length);
  }
  assert.equal(counts.reduce((sum, count) => sum + count, 0), 500);
  assert.equal(counts[0], 49, "the oldest reading was dropped at the total cap");
  assert.equal(counts[10], 1);
  assert.equal(module.openLedgerHandlesForTests(), 0);
});

test("the next start does not finish the previous turn when its baseline changes in the re-read window", async t => {
  const clock = manualClock(15_000);
  const f = serverFixture(t, { clock, sessionId: "session-close-other" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(1000);
  writeSession(db, f.session.id, { output_tokens: 300 });
  f.endTurn("t1");
  await settleServer(clock);
  assert.equal(clock.queue.length, 1);
  // A background/other write moved the row before the next turn's start read.
  clock.advance(50);
  writeSession(db, f.session.id, { output_tokens: 350 });
  f.startTurn("t2");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), []);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 450 });
  f.endTurn("t2");
  await settleServer(clock);
  await clock.pump({ maxSteps: 25 });
  // The re-read saw 450 instead of 350: neither turn can be proven.
  assert.deepEqual(await readTurns(f.ledger), []);
});

test("background turns and turns without an id never enter the readings or disturb a pending read", async t => {
  const clock = manualClock(16_000);
  const f = serverFixture(t, { clock, sessionId: "session-bg" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 300 });
  f.endTurn("t1");
  await settleServer(clock);
  assert.equal(clock.queue.length, 1);
  // A background turn and an id-less turn for the same agent are ignored and do not
  // supersede the pending settle of t1.
  f.startTurn("bg", { background: true });
  f.endTurn("bg", "completed", { background: true });
  f.startTurn(null);
  f.endTurn(null);
  await settleServer(clock);
  assert.equal(clock.queue.length, 1, "the background turn did not cancel t1's settle wait");
  await clock.step();
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 200, durationMs: 500 }]);

  // Another Hermes agent's background turn is ignored too.
  f.session.id = "session-helper";
  f.startTurn("helper-turn", { id: "helper-agent", background: true });
  f.endTurn("helper-turn", "completed", { id: "helper-agent", background: true });
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger, "helper-agent"), []);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 200, durationMs: 500 }]);
});

test("stopping the ledger clears readings, timers and waiters", async t => {
  const clock = manualClock(17_000);
  const f = serverFixture(t, { clock, sessionId: "session-stop" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.id, outputTokens: 100 });
  f.startTurn("t1");
  await confirmStart(clock);
  clock.advance(500);
  writeSession(db, f.session.id, { output_tokens: 300 });
  f.endTurn("t1");
  await settleServer(clock);
  assert.equal(clock.queue.length, 1);
  let waiterSettled = false;
  const waiting = f.ledger.read({ agentId: "agent-a", waitTurnId: "t1" }).then(result => {
    waiterSettled = true;
    return result;
  });
  await settleServer(clock);
  assert.equal(waiterSettled, false);
  f.ledger.stop();
  const result = await waiting;
  assert.deepEqual(result, { turns: [] });
  assert.deepEqual(await readTurns(f.ledger), []);
  assert.equal(f.ledger.pendingDelaysForTests(), 0);
  assert.equal(f.ledger.pendingWaitersForTests(), 0);
  assert.equal(f.module.openLedgerHandlesForTests(), 0);
});

test("the read RPC waits for a named running turn and times out when it never settles", async t => {
  const root = makeRoot(t);
  const tsModules = createTsModules();
  const module = tsModules.load(join(repositoryRoot, "server/turn-ledger.ts"));
  const ledger = module.createTurnLedger({ root, pollIntervalMs: 5, settleMaxWaitMs: 300, rpcWaitMs: 350 });
  t.after(() => ledger.stop());
  const db = createDatabase(root, null);
  insertSession(db, { id: "session-rpc", outputTokens: 100 });
  const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent: { persistence: { sessionId: "session-rpc" } } }) }) } };
  const agent = { id: "agent-rpc", provider: "hermes-test", background: false };
  ledger.start({ agent, turnId: "a1" }, paseo);
  await new Promise(resolve => setTimeout(resolve, 5));
  const started = Date.now();
  const waiting = ledger.read({ agentId: "agent-rpc", waitTurnId: "a1" });
  // Let the start re-read settle before the turn writes its tokens.
  await new Promise(resolve => setTimeout(resolve, 200));
  writeSession(db, "session-rpc", { output_tokens: 400 });
  ledger.end({ agent, turnId: "a1", outcome: { kind: "completed" } }, paseo);
  const waited = await waiting;
  const elapsed = Date.now() - started;
  assert.equal(waited.turns.length, 1);
  assert.equal(waited.turns[0].turnId, "a1");
  assert.equal(waited.turns[0].tokens, 300);
  assert.ok(waited.turns[0].durationMs > 0);
  assert.ok(elapsed >= 150 && elapsed < 600, `waited ${elapsed} ms for the settled turn`);

  // A turn that never ends makes the wait time out and returns what is already stored.
  ledger.start({ agent, turnId: "a2" }, paseo);
  await new Promise(resolve => setTimeout(resolve, 5));
  const timeoutStart = Date.now();
  const timedOut = await ledger.read({ agentId: "agent-rpc", waitTurnId: "a2" });
  const timeoutElapsed = Date.now() - timeoutStart;
  assert.equal(timedOut.turns.some(turn => turn.turnId === "a2"), false);
  assert.equal(timedOut.turns.length, 1);
  assert.ok(timeoutElapsed >= 250 && timeoutElapsed < 900, `timed out after ${timeoutElapsed} ms`);
});

test("the shared RPC contract validates its input and output strictly", t => {
  const shared = createTsModules().load(join(repositoryRoot, "shared/turn-ledger.ts"));
  assert.equal(shared.turnLedgerRpc.name, "turn-ledger.read");
  assert.equal(shared.turnLedgerInputSchema.safeParse({ agentId: "a" }).success, true);
  assert.equal(shared.turnLedgerInputSchema.safeParse({ agentId: "a", waitTurnId: "t1" }).success, true);
  assert.equal(shared.turnLedgerInputSchema.safeParse({ agentId: "a", extra: 1 }).success, false);
  assert.equal(shared.turnLedgerInputSchema.safeParse({}).success, false);
  assert.equal(shared.turnLedgerInputSchema.safeParse({ agentId: "  " }).success, false);
  assert.equal(shared.turnLedgerInputSchema.safeParse({ agentId: "a", waitTurnId: "" }).success, false);
  assert.equal(shared.turnLedgerTurnSchema.safeParse({ turnId: "t1", tokens: 0, durationMs: 1 }).success, false);
  assert.equal(shared.turnLedgerTurnSchema.safeParse({ turnId: "t1", tokens: 5, durationMs: 1 }).success, true);
  assert.equal(shared.turnLedgerTurnSchema.safeParse({ turnId: "t1", tokens: 5, durationMs: 1, x: 2 }).success, false);
  assert.equal(shared.turnLedgerResultSchema.safeParse({ turns: [] }).success, true);
  assert.equal(shared.turnLedgerResultSchema.safeParse({ turns: [], x: 1 }).success, false);
  const server = createTsModules().load(join(repositoryRoot, "server/turn-ledger.ts"));
  const registered = new Map();
  const ok = server.registerTurnLedgerRpc({ handle(contract, handler) { registered.set(contract.name, handler); } },
    { read: async input => ({ turns: [{ turnId: "t1", tokens: 7, durationMs: 10 }] }) });
  assert.equal(ok, true);
  assert.equal(typeof registered.get("turn-ledger.read"), "function");
});

// ---------------------------------------------------------------------------
// Client answer-feed tests

const one = "1) Pick?\nA One\nB Two\n\nReply: A";
const BASE = Date.parse("2026-12-20T12:00:00.000Z");
const iso = ms => new Date(BASE + ms).toISOString();

async function settle() {
  for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve));
}

function entry(type, text, atMs, turnId) {
  return {
    provider: "mock",
    item: { type, text },
    ...(turnId ? { turnId } : {}),
    timestamp: iso(atMs),
    seqStart: atMs,
    seqEnd: atMs,
    sourceSeqRanges: [{ startSeq: atMs, endSeq: atMs }],
    collapsed: [],
  };
}

async function feedFixture(t, opts = {}) {
  const h = createToolHarness(opts.platform ?? "web", {
    globals: opts.globals,
    presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true, answerDrafts: {} } }) },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const feed = h.load("client/answer-feed.ts");
  const contexts = h.load("client/answer-context.ts");
  const state = {
    provider: opts.provider ?? "hermes-test",
    outputTokens: opts.outputTokens ?? null,
    activeTurn: opts.activeTurn ?? null,
    recent: opts.recent ?? [entry("user_message", "Go", 100, "t0")],
    subscribeCount: 0,
    refetchCount: 0,
  };
  const subscribers = [];
  const handle = {
    async refresh() {
      return {
        agent: {
          id: "a",
          provider: state.provider,
          activeTurn: state.activeTurn ? { turnId: state.activeTurn, startedAt: iso(0) } : null,
          ...(state.outputTokens === null ? {} : { lastUsage: { outputTokens: state.outputTokens } }),
        },
      };
    },
    timeline: {
      async refetch() {
        state.refetchCount += 1;
        return {
          requestId: "r", agentId: "a", agent: null, direction: "tail", projection: "projected",
          epoch: "e1", reset: false, staleCursor: false, gap: false,
          window: { minSeq: 0, maxSeq: 1000, nextSeq: 1001 }, startCursor: null, endCursor: { epoch: "e1", seq: 1000 },
          hasOlder: false, hasNewer: false, entries: state.recent, error: null,
        };
      },
      subscribe(handler) {
        state.subscribeCount += 1;
        subscribers.push(handler);
        const stop = () => {
          const index = subscribers.indexOf(handler);
          if (index >= 0) subscribers.splice(index, 1);
        };
        return Object.assign(stop, { ready: Promise.resolve(), async release() { stop(); } });
      },
    },
  };
  let rpcImpl = opts.rpc ?? (async () => ({ turns: [] }));
  const rpcCalls = [];
  const rpc = async (contract, input) => {
    rpcCalls.push({ name: contract?.name, input });
    return rpcImpl(contract, input);
  };
  const watched = feed.startAnswerFeed({
    serverId: "srv", agentId: "a", client: { agents: { ref: () => handle } },
    history: opts.history ?? "tail", rpc,
  });
  t.after(() => watched.stop());
  await watched.ready;
  await settle();
  const emit = (event, atMs) => {
    for (const handler of [...subscribers]) {
      handler({ agentId: "a", event, ...(atMs === undefined ? {} : { timestamp: iso(atMs) }) });
    }
  };
  return {
    h, feed, contexts, state, watched, emit, rpcCalls,
    setRpc(next) { rpcImpl = next; },
  };
}

async function runTurn(agent, opts) {
  const { turnId, startAt, replyAt, outputTokens, usage, endAt = replyAt + 1, entries, provider } = opts;
  if (outputTokens !== undefined) agent.state.outputTokens = outputTokens;
  agent.state.activeTurn = turnId;
  agent.emit({ type: "turn_started", provider: provider ?? agent.state.provider, turnId }, startAt);
  agent.state.activeTurn = null;
  if (entries) agent.state.recent = [...agent.state.recent, ...entries];
  else agent.state.recent = [...agent.state.recent, entry("assistant_message", one, replyAt, turnId)];
  agent.emit({
    type: "turn_completed", provider: provider ?? agent.state.provider, turnId,
    ...(usage ? { usage } : {}),
  }, endAt);
  await settle();
}

test("a Hermes turn uses the ledger reading of 2,892, not the 211 the old counter difference showed", async t => {
  const ledgerTurns = new Map();
  const agent = await feedFixture(t, {
    provider: "hermes-test",
    history: "full",
    rpc: async (_contract, input) => ({
      turns: input.waitTurnId ? [ledgerTurns.get(input.waitTurnId)].filter(Boolean) : [...ledgerTurns.values()],
    }),
  });
  await runTurn(agent, {
    turnId: "t0", startAt: 500, replyAt: 900, outputTokens: 2681, usage: { outputTokens: 2681 },
  });
  // The counter then resets and its first new total happens to be 211 above the last one;
  // the old differencing path would show 211 for this turn.
  ledgerTurns.set("t1", { turnId: "t1", tokens: 2892, durationMs: 1000 });
  await runTurn(agent, {
    turnId: "t1", startAt: 1000, replyAt: 2000, outputTokens: 2892, usage: { outputTokens: 2892 },
  });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 2892, tokensPerSecond: 2892 });
  assert.ok(agent.rpcCalls.some(call => call.input.waitTurnId === "t1"),
    "the turn end asked the ledger for this turn id");
});

test("ledger results pair each turn id with its last formal reply, skipping host notices", async t => {
  const ledgerTurns = new Map();
  const agent = await feedFixture(t, {
    provider: "hermes-test",
    rpc: async (_contract, input) => ({
      turns: input.waitTurnId ? [ledgerTurns.get(input.waitTurnId)].filter(Boolean) : [...ledgerTurns.values()],
    }),
  });
  ledgerTurns.set("t1", { turnId: "t1", tokens: 500, durationMs: 1000 });
  await runTurn(agent, {
    turnId: "t1", startAt: 1000, replyAt: 2200, outputTokens: 500,
    entries: [
      entry("assistant_message", one, 1800, "t1"),
      entry("assistant_message", one, 2200, "t1"),
      entry("assistant_message", "[System Error] failed", 2600, "t1"),
    ],
  });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 1800) ?? null, null);
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2200), { tokens: 500, tokensPerSecond: 500 });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 2600) ?? null, null);

  ledgerTurns.set("t2", { turnId: "t2", tokens: 700, durationMs: 2000 });
  await runTurn(agent, {
    turnId: "t2", startAt: 3000, replyAt: 4000, outputTokens: 1200, usage: { outputTokens: 1200 },
  });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 4000), { tokens: 700, tokensPerSecond: 350 });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2200), { tokens: 500, tokensPerSecond: 500 });
});

test("a page opened after a turn finished backfills the reading from the ledger", async t => {
  const agent = await feedFixture(t, {
    provider: "hermes-test",
    recent: [
      entry("user_message", "Go", 100, "t1"),
      entry("assistant_message", one, 2000, "t1"),
    ],
    rpc: async () => ({ turns: [{ turnId: "t1", tokens: 1600, durationMs: 1000 }] }),
  });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 1600, tokensPerSecond: 1600 });
  assert.ok(agent.rpcCalls.length >= 1);
});

test("a reconnect after a missed turn end backfills the reading from the ledger", async t => {
  await t.test("resubscription after a subscription error", async t2 => {
    let current = [];
    const agent = await feedFixture(t2, {
      provider: "hermes-test",
      recent: [
        entry("user_message", "Go", 100, "t1"),
        entry("assistant_message", one, 2000, "t1"),
      ],
      rpc: async () => ({ turns: current }),
    });
    assert.equal(agent.contexts.getTurnTps("a", BASE + 2000) ?? null, null);
    const before = agent.state.subscribeCount;
    current = [{ turnId: "t1", tokens: 1600, durationMs: 1000 }];
    agent.emit({ type: "error", error: "socket closed" });
    await new Promise(resolve => setTimeout(resolve, 60));
    await settle();
    assert.equal(agent.state.subscribeCount, before + 1, "the feed resubscribed");
    assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 1600, tokensPerSecond: 1600 });
  });

  await t.test("subscription_restored after a reconnect", async t2 => {
    let current = [];
    const agent = await feedFixture(t2, {
      provider: "hermes-test",
      recent: [
        entry("user_message", "Go", 100, "t1"),
        entry("assistant_message", one, 2000, "t1"),
      ],
      rpc: async () => ({ turns: current }),
    });
    assert.equal(agent.contexts.getTurnTps("a", BASE + 2000) ?? null, null);
    current = [{ turnId: "t1", tokens: 900, durationMs: 1500 }];
    agent.emit({ type: "subscription_restored" });
    await settle();
    assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 900, tokensPerSecond: 600 });
  });
});

test("a slow ledger RPC never blocks the timeline read queue", async t => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const agent = await feedFixture(t, {
    provider: "hermes-test",
    rpc: () => pending,
  });
  const afterReady = agent.state.refetchCount;
  assert.ok(afterReady >= 1, "the first timeline read completed while the RPC was still pending");
  agent.emit({ type: "timeline", provider: "hermes-test", turnId: "t0", item: { type: "user_message", text: "Next" } }, 150);
  await settle();
  assert.ok(agent.state.refetchCount > afterReady, "timeline reads continued while the RPC was pending");
  release({ turns: [] });
  await settle();
});

test("a failing ledger RPC is silent and shows no reading", async t => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args); };
  t.after(() => { console.warn = originalWarn; });
  const agent = await feedFixture(t, {
    provider: "hermes-test",
    rpc: async () => { throw new Error("rpc down"); },
  });
  await runTurn(agent, {
    turnId: "t1", startAt: 1000, replyAt: 2000, outputTokens: 500, usage: { outputTokens: 500 },
  });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 2000) ?? null, null);
  assert.equal(warnings.filter(args => /answer feed|ledger/i.test(String(args[0]))).length, 0);
});

test("late ledger answers after stop or a timeline generation change are not written", async t => {
  await t.test("after stop", async t2 => {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const agent = await feedFixture(t2, {
      provider: "hermes-test",
      recent: [
        entry("user_message", "Go", 100, "t1"),
        entry("assistant_message", one, 2000, "t1"),
      ],
      rpc: () => pending,
    });
    agent.watched.stop();
    release({ turns: [{ turnId: "t1", tokens: 800, durationMs: 1000 }] });
    await settle();
    assert.equal(agent.contexts.getTurnTps("a", BASE + 2000) ?? null, null);
  });

  await t.test("after replacement", async t2 => {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    let calls = 0;
    const agent = await feedFixture(t2, {
      provider: "hermes-test",
      recent: [
        entry("user_message", "Go", 100, "t1"),
        entry("assistant_message", one, 2000, "t1"),
      ],
      rpc: () => {
        calls += 1;
        return calls === 1 ? pending : Promise.resolve({ turns: [] });
      },
    });
    agent.emit({ type: "replacement" });
    release({ turns: [{ turnId: "t1", tokens: 800, durationMs: 1000 }] });
    await settle();
    assert.equal(agent.contexts.getTurnTps("a", BASE + 2000) ?? null, null);
  });
});

test("repeated ledger answers for the same turn notify the UI only once", async t => {
  let current = [];
  const agent = await feedFixture(t, {
    provider: "hermes-test",
    recent: [
      entry("user_message", "Go", 100, "t1"),
      entry("assistant_message", one, 2000, "t1"),
    ],
    rpc: async () => ({ turns: current }),
  });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 2000) ?? null, null);
  let notifications = 0;
  const unsubscribe = agent.contexts.subscribeCardContexts(() => { notifications += 1; });
  t.after(unsubscribe);
  current = [{ turnId: "t1", tokens: 1234, durationMs: 1000 }];
  agent.emit({ type: "subscription_restored" });
  await settle();
  assert.equal(notifications, 1);
  agent.emit({ type: "subscription_restored" });
  await settle();
  assert.equal(notifications, 1, "a repeated answer for the same turn did not notify again");
});

test("turn end events without a provider fall back to the snapshot provider", async t => {
  const agent = await feedFixture(t, {
    provider: "hermes-test",
    rpc: async (_contract, input) => ({
      turns: input.waitTurnId === "t1" ? [{ turnId: "t1", tokens: 321, durationMs: 1000 }] : [],
    }),
  });
  agent.state.activeTurn = "t1";
  agent.emit({ type: "turn_started", turnId: "t1" }, 1000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 2000, "t1")];
  agent.emit({ type: "turn_completed", turnId: "t1" }, 2001);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 321, tokensPerSecond: 321 });
});

test("replacement and rewind refetch the ledger and re-attach the turn at its new reply time", async t => {
  for (const event of ["replacement", "rewind"]) {
    await t.test(event, async t2 => {
      const agent = await feedFixture(t2, {
        provider: "hermes-test",
        recent: [
          entry("user_message", "Go", 100, "t1"),
          entry("assistant_message", one, 2000, "t1"),
        ],
        rpc: async () => ({ turns: [{ turnId: "t1", tokens: 500, durationMs: 1000 }] }),
      });
      assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 500, tokensPerSecond: 500 });
      const before = agent.rpcCalls.length;
      agent.state.recent = [
        entry("user_message", "Go", 100, "t1"),
        entry("assistant_message", one, 2500, "t1"),
      ];
      agent.emit({ type: event });
      await settle();
      assert.ok(agent.rpcCalls.length > before, `${event} requested the ledger again`);
      assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2500), { tokens: 500, tokensPerSecond: 500 });
      assert.equal(agent.contexts.getTurnTps("a", BASE + 2000) ?? null, null,
        "the reading moved off the replaced reply instant");
    });
  }
});

test("a turn first attached to an earlier reply moves to the final reply without leaving both", async t => {
  const agent = await feedFixture(t, {
    provider: "hermes-test",
    recent: [
      entry("user_message", "Go", 100, "t1"),
      entry("assistant_message", one, 2000, "t1"),
    ],
    rpc: async () => ({ turns: [{ turnId: "t1", tokens: 700, durationMs: 1000 }] }),
  });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 700, tokensPerSecond: 700 });
  agent.state.recent = [
    ...agent.state.recent,
    entry("assistant_message", one, 2600, "t1"),
  ];
  agent.emit({ type: "timeline", provider: "hermes-test", turnId: "t1", item: { type: "user_message", text: "Next" } }, 3000);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2600), { tokens: 700, tokensPerSecond: 700 });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 2000) ?? null, null,
    "the earlier reply reading was removed");
});

test("Claude turns keep their own reported usage and never call the ledger RPC", async t => {
  const agent = await feedFixture(t, { provider: "claude" });
  await runTurn(agent, {
    turnId: "t1", startAt: 1000, replyAt: 2999, outputTokens: 900, usage: { outputTokens: 900 },
  });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2999), { tokens: 900, tokensPerSecond: 450 });
  await runTurn(agent, {
    turnId: "t2", startAt: 4000, replyAt: 4999, outputTokens: 400, usage: { outputTokens: 400 },
  });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 4999), { tokens: 400, tokensPerSecond: 400 });
  assert.equal(agent.rpcCalls.length, 0, "a per-turn provider never asks the ledger RPC");
});

test("a native page without localStorage reads the previous Hermes turn on its first timeline read", async t => {
  const agent = await feedFixture(t, {
    platform: "ios",
    provider: "hermes-test",
    recent: [
      entry("user_message", "Go", 100, "t1"),
      entry("assistant_message", one, 2800, "t1"),
    ],
    rpc: async (_contract, input) => ({
      turns: input.waitTurnId ? [] : [{ turnId: "t1", tokens: 1600, durationMs: 2000 }],
    }),
  });
  assert.equal(typeof globalThis.localStorage, "undefined");
  assert.deepEqual(agent.contexts.latestTurnTps("a"), {
    at: BASE + 2800, tokens: 1600, tokensPerSecond: 800,
  });
  // The composer's "last turn" line reads the same hook.
  const Probe = () => {
    const latest = agent.contexts.useLatestTurnTps("a");
    return { type: "Text", props: { children: latest ? `${latest.tokens}@${latest.tokensPerSecond}` : "none" } };
  };
  const tree = agent.h.draw({ type: Probe, props: {} });
  assert.match(agent.h.text(tree), /1600@800/);
});

test("readings are stored under the v2 key and the v1 key is deleted", t => {
  const entries = new Map();
  const storage = {
    entries,
    getItem(key) { return entries.has(key) ? entries.get(key) : null; },
    setItem(key, value) { entries.set(key, String(value)); },
    removeItem(key) { entries.delete(key); },
  };
  const legacyKey = "paseo/clear-chat/turn-tps/v1";
  const currentKey = "paseo/clear-chat/turn-tps/v2";
  storage.setItem(legacyKey, JSON.stringify({
    version: 1,
    readings: [{ agentId: "a", at: BASE + 20, tokens: 999, tokensPerSecond: 99 }],
  }));
  const h = createToolHarness("web", { globals: { localStorage: storage } });
  t.after(() => { h.unmount(); h.dispose(); });
  const contexts = h.load("client/answer-context.ts");
  assert.equal(contexts.getTurnTps("a", BASE + 20) ?? null, null, "the old v1 reading is not restored");
  assert.equal(storage.getItem(legacyKey), null, "the old v1 key is deleted");
  contexts.attachTurnTps("a", BASE + 30, { tokens: 12, tokensPerSecond: 4 });
  const saved = JSON.parse(storage.getItem(currentKey));
  assert.equal(saved.version, 2);
  assert.deepEqual(saved.readings, [{ agentId: "a", at: BASE + 30, tokens: 12, tokensPerSecond: 4 }]);
  assert.equal(storage.getItem(legacyKey), null);
});
