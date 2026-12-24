const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { dirname, join, resolve, sep } = require("node:path");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Per-turn token readings for the Hermes family come from the Hermes session ledger
// (`state.db` sessions.output_tokens): the server samples it before and after a turn and
// stores a reading only when the ledger difference agrees with the usage Hermes reports.
// The client maps each returned turn id to that turn's last formal reply. Per-turn
// providers keep their own reported usage.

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
  return { now, sleep, advance, step, pump, flush, queue, get time() { return time; } };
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
  const states = new Map();
  const addAgent = (agentId, settings = {}) => {
    const state = {
      id: agentId,
      sessionId: settings.sessionId ?? options.sessionId ?? "session-a",
      provider: settings.provider ?? options.provider ?? "hermes-test",
      runtimeOnly: settings.runtimeOnly ?? options.runtimeOnly ?? false,
      activeTurn: settings.activeTurn ?? options.activeTurn ?? null,
      usage: settings.usage ?? options.usage ?? null,
      refreshGate: null,
    };
    states.set(agentId, state);
    return state;
  };
  const stateFor = (agentId, create = false) => {
    let state = states.get(agentId);
    if (!state && create) state = addAgent(agentId);
    return state;
  };
  const session = stateFor("agent-a", true);
  const paseo = {
    agents: {
      ref: agentId => ({
        refresh: async () => {
          const state = stateFor(agentId ?? "agent-a", true);
          if (state.refreshGate) await state.refreshGate;
          return {
            agent: {
              id: state.id,
              provider: state.provider,
              activeTurn: state.activeTurn,
              ...(state.runtimeOnly
                ? { persistence: null, runtimeInfo: { sessionId: state.sessionId } }
                : { persistence: { sessionId: state.sessionId } }),
              ...(state.usage === null || state.usage === undefined
                ? {}
                : { lastUsage: { outputTokens: state.usage } }),
            },
          };
        },
      }),
    },
  };
  const setUsage = (value, agentId = "agent-a") => {
    stateFor(agentId, true).usage = value;
  };
  const holdRefresh = agentId => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    stateFor(agentId, true).refreshGate = gate;
    return () => {
      const state = stateFor(agentId);
      if (state) state.refreshGate = null;
      release();
    };
  };
  const agent = (overrides = {}) => {
    const id = overrides.id ?? "agent-a";
    const state = stateFor(id, true);
    return {
      id,
      provider: overrides.provider ?? state.provider,
      background: overrides.background ?? false,
      parentAgentId: overrides.parentAgentId ?? null,
      workspaceId: null,
      cwd: "/tmp",
      title: null,
      metadata: {},
    };
  };
  const startTurn = (turnId, overrides = {}) =>
    ledger.start({ agent: agent(overrides), turnId }, paseo);
  const endTurn = (turnId, kind = "completed", overrides = {}) => {
    const outcome = kind === "completed" ? { kind: "completed" }
      : kind === "failed" ? { kind: "failed", error: { message: "boom" } }
        : { kind: "canceled", reason: "stop" };
    ledger.end({ agent: agent(overrides), turnId, outcome }, paseo);
  };
  return { root, module, ledger, session, paseo, states, stateFor, addAgent, setUsage, holdRefresh, startTurn, endTurn, clock };
}

async function settleServer(clock) {
  await clock.flush(30);
}

function readTurns(ledger, agentId = "agent-a") {
  return ledger.read({ agentId }).then(result => result.turns);
}

// One verified turn on a brand-new session (row missing at start, duration 0 so it stores
// no reading) leaves a reference at `tokens` for the following tests.
async function seedRef(f, db, tokens = 1000, agentId = "agent-a") {
  const state = f.stateFor(agentId, true);
  f.startTurn("seed", { id: agentId });
  await settleServer(f.clock);
  f.setUsage(tokens, agentId);
  insertSession(db, { id: state.sessionId, outputTokens: tokens });
  f.endTurn("seed", "completed", { id: agentId });
  await settleServer(f.clock);
  return state.sessionId;
}

test("a completed Hermes turn stores the ledger difference when it matches the reported usage", async t => {
  const clock = manualClock(1_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, "hermes");
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(1200);
  f.setUsage(600);
  insertSession(db, { id: f.session.sessionId, outputTokens: 600 });
  f.endTurn("t1");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 600, durationMs: 1200 }]);
  assert.equal(f.module.openLedgerHandlesForTests(), 0);
});

test("three consecutive clean turns each store their own difference", async t => {
  const clock = manualClock(10_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  let ledgerValue = 1000;
  let usage = 1000;
  const expected = [];
  for (const [turnId, add, duration] of [["t1", 200, 500], ["t2", 300, 700], ["t3", 300, 300]]) {
    f.startTurn(turnId);
    await settleServer(clock);
    clock.advance(duration);
    ledgerValue += add;
    usage += add;
    writeSession(db, f.session.sessionId, { output_tokens: ledgerValue });
    f.setUsage(usage);
    f.endTurn(turnId);
    await settleServer(clock);
    expected.push({ turnId, tokens: add, durationMs: duration });
  }
  assert.deepEqual(await readTurns(f.ledger), expected);
});

test("a rebuilt cumulative that happens to rise above the old total still stores the true difference", async t => {
  const clock = manualClock(20_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 150_000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(1000);
  writeSession(db, f.session.sessionId, { output_tokens: 152_892 });
  f.setUsage(2892);
  f.endTurn("t1");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 2892, durationMs: 1000 }]);
});

test("a rebuild right after a normal turn stores the turn's own difference for both cumulative outcomes", async t => {
  await t.test("cumulative below the reference", async t2 => {
    const clock = manualClock(21_000);
    const f = serverFixture(t2, { clock });
    const db = createDatabase(f.root, null);
    await seedRef(f, db, 1000);
    f.startTurn("t1");
    await settleServer(clock);
    clock.advance(500);
    writeSession(db, f.session.sessionId, { output_tokens: 1500 });
    f.setUsage(500);
    f.endTurn("t1");
    await settleServer(clock);
    assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 500, durationMs: 500 }]);
  });

  await t.test("cumulative at or above the reference", async t2 => {
    const clock = manualClock(21_500);
    const f = serverFixture(t2, { clock });
    const db = createDatabase(f.root, null);
    await seedRef(f, db, 1000);
    f.startTurn("t1");
    await settleServer(clock);
    clock.advance(500);
    writeSession(db, f.session.sessionId, { output_tokens: 2500 });
    f.setUsage(1500);
    f.endTurn("t1");
    await settleServer(clock);
    assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 1500, durationMs: 500 }]);
  });
});

test("a new conversation starts from zero and reads its first written row", async t => {
  const clock = manualClock(22_000);
  const f = serverFixture(t, { clock, sessionId: "session-new" });
  const db = createDatabase(f.root, "fresh");
  insertSession(db, { id: "some-other-session", outputTokens: 999 });
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(800);
  f.setUsage(420);
  insertSession(db, { id: f.session.sessionId, outputTokens: 420 });
  f.endTurn("t1");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 420, durationMs: 800 }]);
});

test("a new conversation row written two seconds after the turn end is still read correctly", async t => {
  const clock = manualClock(23_000);
  const f = serverFixture(t, { clock, sessionId: "session-new-late" });
  const db = createDatabase(f.root, null);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(1000);
  f.setUsage(420);
  f.endTurn("t1");
  await settleServer(clock);
  const endAt = clock.now();
  let wrote = false;
  await clock.pump({
    maxSteps: 25,
    before: time => {
      if (!wrote && time >= endAt + 2000) {
        wrote = true;
        insertSession(db, { id: f.session.sessionId, outputTokens: 420 });
      }
    },
  });
  assert.equal(wrote, true);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 420, durationMs: 1000 }]);
});

test("a ledger row written three seconds after the turn end is still read correctly", async t => {
  const clock = manualClock(24_000);
  const f = serverFixture(t, { clock, sessionId: "session-late" });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(1000);
  f.setUsage(3892);
  f.endTurn("t1");
  await settleServer(clock);
  const endAt = clock.now();
  let wrote = false;
  await clock.pump({
    maxSteps: 30,
    before: time => {
      if (!wrote && time >= endAt + 3000) {
        wrote = true;
        writeSession(db, f.session.sessionId, { output_tokens: 3892 });
      }
    },
  });
  assert.equal(wrote, true);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 2892, durationMs: 1000 }]);
});

test("a value that keeps changing past eight seconds yields no reading", async t => {
  const clock = manualClock(25_000);
  const f = serverFixture(t, { clock, sessionId: "session-slow" });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(1000);
  f.setUsage(999_999);
  f.endTurn("t1");
  await settleServer(clock);
  const endAt = clock.now();
  let writes = 0;
  await clock.pump({
    maxSteps: 45,
    before: time => {
      writes += 1;
      writeSession(db, f.session.sessionId, { output_tokens: 1000 + (time - endAt) });
    },
  });
  assert.ok(writes >= 2, "the value was written more than once");
  assert.deepEqual(await readTurns(f.ledger), []);
  assert.equal(clock.queue.length, 0);
  assert.equal(f.module.openLedgerHandlesForTests(), 0);
});

test("a session id change between start and end yields no reading", async t => {
  const clock = manualClock(26_000);
  const f = serverFixture(t, { clock, sessionId: "session-one" });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: "session-one", outputTokens: 100 });
  insertSession(db, { id: "session-two", outputTokens: 500 });
  clock.advance(8_100);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(400);
  f.session.sessionId = "session-two";
  f.setUsage(500);
  f.endTurn("t1");
  await settleServer(clock);
  await clock.pump({ maxSteps: 5 });
  assert.deepEqual(await readTurns(f.ledger), []);
  assert.equal(clock.queue.length, 0);
});

test("a compression end or a compression continuation yields no reading", async t => {
  await t.test("end_reason is compression", async t2 => {
    const clock = manualClock(27_000);
    const f = serverFixture(t2, { clock, sessionId: "session-compressed" });
    const db = createDatabase(f.root, null);
    f.startTurn("t1");
    await settleServer(clock);
    clock.advance(500);
    insertSession(db, { id: f.session.sessionId, outputTokens: 600, endReason: "compression" });
    f.setUsage(600);
    f.endTurn("t1");
    await settleServer(clock);
    await clock.pump({ maxSteps: 5 });
    assert.deepEqual(await readTurns(f.ledger), []);
  });

  await t.test("a compression continuation row points at it", async t2 => {
    const clock = manualClock(27_500);
    const f = serverFixture(t2, { clock, sessionId: "session-rotated" });
    const db = createDatabase(f.root, null);
    f.startTurn("t1");
    await settleServer(clock);
    clock.advance(500);
    insertSession(db, { id: f.session.sessionId, outputTokens: 600 });
    insertSession(db, {
      id: "session-rotated-child", outputTokens: 0, startedAt: 2000,
      parentSessionId: f.session.sessionId, source: "local",
    });
    f.setUsage(600);
    f.endTurn("t1");
    await settleServer(clock);
    await clock.pump({ maxSteps: 5 });
    assert.deepEqual(await readTurns(f.ledger), []);
  });

  await t.test("a subagent child row does not count as compression", async t2 => {
    const clock = manualClock(28_000);
    const f = serverFixture(t2, { clock, sessionId: "session-parent" });
    const db = createDatabase(f.root, null);
    f.startTurn("t1");
    await settleServer(clock);
    clock.advance(500);
    insertSession(db, { id: f.session.sessionId, outputTokens: 600 });
    insertSession(db, {
      id: "subagent-child", outputTokens: 50, startedAt: 2000,
      parentSessionId: f.session.sessionId, source: "subagent",
    });
    f.setUsage(600);
    f.endTurn("t1");
    await settleServer(clock);
    assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 600, durationMs: 500 }]);
  });
});

test("no ledger database, or an unreadable one, yields no reading and closes every handle", async t => {
  await t.test("no database exists", async t2 => {
    const clock = manualClock(29_000);
    const f = serverFixture(t2, { clock, sessionId: "session-none" });
    f.startTurn("t1");
    await settleServer(clock);
    clock.advance(500);
    const db = createDatabase(f.root, null);
    insertSession(db, { id: f.session.sessionId, outputTokens: 500 });
    f.setUsage(500);
    f.endTurn("t1");
    await settleServer(clock);
    await clock.pump({ maxSteps: 5 });
    assert.deepEqual(await readTurns(f.ledger), []);
    assert.equal(f.module.openLedgerHandlesForTests(), 0);
  });

  await t.test("one database cannot be opened", async t2 => {
    const clock = manualClock(30_000);
    const f = serverFixture(t2, { clock, sessionId: "session-broken" });
    createDatabase(f.root, "broken", { corrupt: true });
    const good = createDatabase(f.root, "good");
    f.startTurn("t1");
    await settleServer(clock);
    clock.advance(500);
    insertSession(good, { id: f.session.sessionId, outputTokens: 500 });
    f.setUsage(500);
    f.endTurn("t1");
    await settleServer(clock);
    await clock.pump({ maxSteps: 5 });
    assert.deepEqual(await readTurns(f.ledger), []);
    assert.equal(f.module.openLedgerHandlesForTests(), 0);
  });

  await t.test("a missing session row after a known start yields no reading", async t2 => {
    const clock = manualClock(31_000);
    const f = serverFixture(t2, { clock, sessionId: "session-vanished" });
    const db = createDatabase(f.root, null);
    await seedRef(f, db, 1000);
    f.startTurn("t1");
    await settleServer(clock);
    clock.advance(500);
    const writer = new DatabaseSync(db);
    writer.prepare("DELETE FROM sessions WHERE id = ?").run(f.session.sessionId);
    writer.close();
    f.endTurn("t1");
    await settleServer(clock);
    await clock.pump({ maxSteps: 5 });
    assert.deepEqual(await readTurns(f.ledger), []);
    assert.equal(f.module.openLedgerHandlesForTests(), 0);
  });
});

test("a runtimeInfo session id is used when persistence carries none", async t => {
  const clock = manualClock(32_000);
  const f = serverFixture(t, { clock, sessionId: "runtime-session", runtimeOnly: true });
  const db = createDatabase(f.root, null);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(500);
  insertSession(db, { id: f.session.sessionId, outputTokens: 100 });
  f.setUsage(100);
  f.endTurn("t1");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 100, durationMs: 500 }]);
});

test("the remembered session id is read synchronously before a slow refresh", async t => {
  const clock = manualClock(40_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  const release = f.holdRefresh("agent-a");
  f.startTurn("t1");
  await settleServer(clock);
  // While refresh is held, the turn's own tokens land in the ledger.
  writeSession(db, f.session.sessionId, { output_tokens: 1100 });
  clock.advance(100);
  release();
  await settleServer(clock);
  clock.advance(300);
  writeSession(db, f.session.sessionId, { output_tokens: 1400 });
  f.setUsage(1400);
  f.endTurn("t1");
  await settleServer(clock);
  const turns = await readTurns(f.ledger);
  assert.deepEqual(turns, [{ turnId: "t1", tokens: 400, durationMs: 400 }]);
});

test("an old session's first turn within eight seconds of load stays empty and recovers after", async t => {
  const clock = manualClock(50_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  insertSession(db, { id: f.session.sessionId, outputTokens: 1000 });
  f.setUsage(1000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(200);
  writeSession(db, f.session.sessionId, { output_tokens: 1200 });
  f.setUsage(1200);
  f.endTurn("t1");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), []);
  clock.advance(8_100);
  f.startTurn("t2");
  await settleServer(clock);
  clock.advance(200);
  writeSession(db, f.session.sessionId, { output_tokens: 1400 });
  f.setUsage(1400);
  f.endTurn("t2");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t2", tokens: 200, durationMs: 200 }]);
});

test("two normal turns back to back both store their own difference", async t => {
  const clock = manualClock(51_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(500);
  writeSession(db, f.session.sessionId, { output_tokens: 1300 });
  f.setUsage(1300);
  f.endTurn("t1");
  f.startTurn("t2");
  await settleServer(clock);
  clock.advance(500);
  writeSession(db, f.session.sessionId, { output_tokens: 1450 });
  f.setUsage(1450);
  f.endTurn("t2");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), [
    { turnId: "t1", tokens: 300, durationMs: 500 },
    { turnId: "t2", tokens: 150, durationMs: 500 },
  ]);
});

test("a split previous write never shows the partial value or an inflated next turn", async t => {
  const clock = manualClock(60_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(1000);
  insertSession(db, { id: f.session.sessionId, outputTokens: 1500 });
  f.setUsage(2000);
  f.endTurn("t1");
  await settleServer(clock);
  f.startTurn("t2");
  await settleServer(clock);
  writeSession(db, f.session.sessionId, { output_tokens: 2000 });
  await clock.step();
  clock.advance(300);
  writeSession(db, f.session.sessionId, { output_tokens: 2300 });
  f.setUsage(2300);
  f.endTurn("t2");
  await settleServer(clock);
  const turns = await readTurns(f.ledger);
  const t1 = turns.find(turn => turn.turnId === "t1");
  const t2 = turns.find(turn => turn.turnId === "t2");
  if (t1) assert.equal(t1.tokens, 2000);
  if (t2) assert.equal(t2.tokens, 300);
  assert.equal(turns.some(turn => turn.tokens === 1500 || turn.tokens === 800), false,
    "neither the partial value nor an inflated next turn is stored");
});

test("three rapid turns with the first write landing late never store a wrong count", async t => {
  const clock = manualClock(70_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(100);
  f.setUsage(1500);
  f.endTurn("t1");
  f.startTurn("t2");
  await settleServer(clock);
  clock.advance(100);
  f.setUsage(1600);
  f.endTurn("t2");
  f.startTurn("t3");
  await settleServer(clock);
  clock.advance(100);
  f.setUsage(1700);
  f.endTurn("t3");
  await settleServer(clock);
  writeSession(db, f.session.sessionId, { output_tokens: 1700 });
  await clock.pump({ maxSteps: 45 });
  const turns = await readTurns(f.ledger);
  for (const [turnId, expected] of [["t1", 500], ["t2", 100], ["t3", 100]]) {
    const entry = turns.find(turn => turn.turnId === turnId);
    if (entry) assert.equal(entry.tokens, expected, `${turnId} must be empty or its own count`);
  }
});

test("a reference turn with a late 2000 write and a 500 next turn stores both counts", async t => {
  const clock = manualClock(80_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(500);
  f.setUsage(3000);
  f.endTurn("t1");
  await settleServer(clock);
  f.startTurn("t2");
  await settleServer(clock);
  writeSession(db, f.session.sessionId, { output_tokens: 3000 });
  await clock.step();
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 3500 });
  f.setUsage(3500);
  f.endTurn("t2");
  await settleServer(clock);
  const turns = await readTurns(f.ledger);
  assert.deepEqual(turns.map(turn => ({ turnId: turn.turnId, tokens: turn.tokens })), [
    { turnId: "t1", tokens: 2000 },
    { turnId: "t2", tokens: 500 },
  ]);
});

test("the same next turn stays empty when the reference turn's write never lands", async t => {
  const clock = manualClock(81_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(500);
  f.setUsage(3000);
  f.endTurn("t1");
  await settleServer(clock);
  f.startTurn("t2");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 1500 });
  f.setUsage(3500);
  f.endTurn("t2");
  await settleServer(clock);
  await clock.pump({ maxSteps: 25 });
  assert.deepEqual(await readTurns(f.ledger), []);
});

test("a failed turn with a late 800 write keeps the next turn empty", async t => {
  const clock = manualClock(82_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(400);
  f.setUsage(1000);
  f.endTurn("t1", "failed");
  await settleServer(clock);
  f.startTurn("t2");
  await settleServer(clock);
  clock.advance(200);
  writeSession(db, f.session.sessionId, { output_tokens: 2000 });
  f.setUsage(2000);
  f.endTurn("t2");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), []);
});

test("a canceled turn that wrote nothing leaves the turn right after it empty until eight seconds pass", async t => {
  const clock = manualClock(83_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(100);
  f.endTurn("t1", "canceled");
  await settleServer(clock);
  f.startTurn("t2");
  await settleServer(clock);
  clock.advance(200);
  writeSession(db, f.session.sessionId, { output_tokens: 1200 });
  f.setUsage(1200);
  f.endTurn("t2");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), []);
  clock.advance(8_100);
  f.startTurn("t3");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 1300 });
  f.setUsage(1300);
  f.endTurn("t3");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t3", tokens: 100, durationMs: 100 }]);
});

test("a canceled turn whose tokens land late keeps the next turn empty", async t => {
  const clock = manualClock(84_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(100);
  f.endTurn("t1", "canceled");
  await settleServer(clock);
  f.startTurn("t2");
  await settleServer(clock);
  clock.advance(200);
  writeSession(db, f.session.sessionId, { output_tokens: 1600 });
  f.setUsage(1600);
  f.endTurn("t2");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), []);
});

test("a background turn with usage verifies the reference and the next turn stores its own difference", async t => {
  const clock = manualClock(85_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn(null);
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 1500 });
  f.setUsage(1500);
  f.endTurn(null);
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), []);
  clock.advance(1000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(200);
  writeSession(db, f.session.sessionId, { output_tokens: 1700 });
  f.setUsage(1700);
  f.endTurn("t1");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 200, durationMs: 200 }]);
});

test("a background turn with no reported usage is unverified and the next turn recovers after eight seconds", async t => {
  const clock = manualClock(86_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn(null);
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 1500 });
  f.setUsage(null);
  f.endTurn(null);
  await settleServer(clock);
  clock.advance(10_000);
  f.setUsage(1000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(200);
  writeSession(db, f.session.sessionId, { output_tokens: 1700 });
  f.setUsage(1200);
  f.endTurn("t1");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t1", tokens: 200, durationMs: 200 }]);
});

test("a completed turn whose end refresh has no usage stays empty", async t => {
  const clock = manualClock(87_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(200);
  writeSession(db, f.session.sessionId, { output_tokens: 1200 });
  f.setUsage(null);
  f.endTurn("t1");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), []);
});

test("two agents on one session with a slow refresh never store a wrong count", async t => {
  const clock = manualClock(100_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  const shared = "session-shared";
  f.addAgent("agent-b", { sessionId: shared, usage: 1000 });
  f.session.sessionId = shared;
  insertSession(db, { id: shared, outputTokens: 1000 });
  f.setUsage(1000);
  clock.advance(8_100);
  f.setUsage(1000);
  f.startTurn("seed-a");
  await settleServer(clock);
  writeSession(db, shared, { output_tokens: 1100 });
  f.setUsage(1100);
  f.endTurn("seed-a");
  await settleServer(clock);
  f.setUsage(1100, "agent-b");
  f.startTurn("seed-b", { id: "agent-b" });
  await settleServer(clock);
  writeSession(db, shared, { output_tokens: 1200 });
  f.setUsage(1200, "agent-b");
  f.endTurn("seed-b", "completed", { id: "agent-b" });
  await settleServer(clock);
  const releaseB = f.holdRefresh("agent-b");
  f.setUsage(1200, "agent-b");
  f.startTurn("b1", { id: "agent-b" });
  await settleServer(clock);
  clock.advance(9_000);
  f.setUsage(1200, "agent-a");
  f.startTurn("a1");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, shared, { output_tokens: 1800 });
  f.setUsage(1800, "agent-a");
  f.endTurn("a1");
  await settleServer(clock);
  releaseB();
  await settleServer(clock);
  f.setUsage(2100, "agent-b");
  clock.advance(100);
  writeSession(db, shared, { output_tokens: 2100 });
  f.endTurn("b1", "completed", { id: "agent-b" });
  await settleServer(clock);
  const aTurns = await readTurns(f.ledger, "agent-a");
  const bTurns = await readTurns(f.ledger, "agent-b");
  assert.deepEqual(aTurns, [{ turnId: "a1", tokens: 600, durationMs: 100 }]);
  assert.deepEqual(bTurns, []);
});

test("two agents on one session with overlapping turns both stay empty", async t => {
  const clock = manualClock(101_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  const shared = "session-overlap";
  f.addAgent("agent-b", { sessionId: shared, usage: 1000 });
  f.session.sessionId = shared;
  insertSession(db, { id: shared, outputTokens: 1000 });
  f.setUsage(1000);
  clock.advance(8_100);
  f.startTurn("t1");
  await settleServer(clock);
  f.setUsage(1000, "agent-b");
  f.startTurn("u1", { id: "agent-b" });
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, shared, { output_tokens: 1200 });
  f.setUsage(1200);
  f.endTurn("t1");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, shared, { output_tokens: 1300 });
  f.setUsage(1300, "agent-b");
  f.endTurn("u1", "completed", { id: "agent-b" });
  await settleServer(clock);
  await clock.pump({ maxSteps: 25 });
  assert.deepEqual(await readTurns(f.ledger, "agent-a"), []);
  assert.deepEqual(await readTurns(f.ledger, "agent-b"), []);
});

test("a turn on a background agent is verified silently and never stores a reading", async t => {
  const clock = manualClock(109_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  f.addAgent("agent-bg", { sessionId: "session-bg" });
  f.startTurn("bg1", { id: "agent-bg", background: true });
  await settleServer(clock);
  clock.advance(100);
  insertSession(db, { id: "session-bg", outputTokens: 500 });
  f.setUsage(500, "agent-bg");
  f.endTurn("bg1", "completed", { id: "agent-bg", background: true });
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger, "agent-bg"), []);
  assert.equal(f.ledger.stateForTests().refs, 1, "the background turn updated the reference");
});

test("after an interruption three quick turns leave the first empty and the next two right", async t => {
  const clock = manualClock(111_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn("c1");
  await settleServer(clock);
  clock.advance(100);
  f.endTurn("c1", "canceled");
  await settleServer(clock);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 1300 });
  f.setUsage(1300);
  f.endTurn("t1");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), []);
  f.startTurn("t2");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 1450 });
  f.setUsage(1450);
  f.endTurn("t2");
  await settleServer(clock);
  f.startTurn("t3");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 1550 });
  f.setUsage(1550);
  f.endTurn("t3");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), [
    { turnId: "t2", tokens: 150, durationMs: 100 },
    { turnId: "t3", tokens: 100, durationMs: 100 },
  ]);
});

test("an interrupted turn whose tokens land during the next turn stays out of it and the next recovers", async t => {
  const clock = manualClock(112_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn("c1");
  await settleServer(clock);
  clock.advance(100);
  f.endTurn("c1", "canceled");
  await settleServer(clock);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(100);
  f.setUsage(1600);
  f.endTurn("t1");
  await settleServer(clock);
  writeSession(db, f.session.sessionId, { output_tokens: 1600 });
  await clock.step();
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), []);
  f.startTurn("t2");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 1700 });
  f.setUsage(1700);
  f.endTurn("t2");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t2", tokens: 100, durationMs: 100 }]);
});

test("a recent unverified turn that never reconciles stays empty after eight seconds", async t => {
  const clock = manualClock(113_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn("c1");
  await settleServer(clock);
  clock.advance(100);
  f.endTurn("c1", "canceled");
  await settleServer(clock);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 1300 });
  f.setUsage(999_999);
  f.endTurn("t1");
  await settleServer(clock);
  await clock.pump({ maxSteps: 25 });
  assert.deepEqual(await readTurns(f.ledger), []);
  assert.equal(clock.queue.length, 0);
  assert.equal(f.ledger.stateForTests().unverified, 1);
});

test("another agent's activity blocks the catch-up recovery", async t => {
  const clock = manualClock(114_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  const shared = "session-shared-recover";
  f.addAgent("agent-b", { sessionId: shared, usage: 1000 });
  f.session.sessionId = shared;
  clock.advance(8_100);
  await seedRef(f, db, 1000);
  f.startTurn(null, { id: "agent-b" });
  await settleServer(clock);
  f.endTurn(null, "canceled", { id: "agent-b" });
  await settleServer(clock);
  f.startTurn("c1");
  await settleServer(clock);
  clock.advance(100);
  f.endTurn("c1", "canceled");
  await settleServer(clock);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, shared, { output_tokens: 1300 });
  f.setUsage(1300);
  f.endTurn("t1");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), []);
  assert.equal(f.ledger.stateForTests().unverified, 2,
    "both agents remain unverified; a recovery would have cleared the active agent's mark");
});

test("a new conversation whose first turn was interrupted or failed recovers on the following turns", async t => {
  for (const kind of ["canceled", "failed"]) {
    await t.test(kind, async t2 => {
      const clock = manualClock(115_000);
      const f = serverFixture(t2, { clock, sessionId: `session-first-${kind}` });
      const db = createDatabase(f.root, null);
      f.startTurn("c1");
      await settleServer(clock);
      clock.advance(100);
      f.endTurn("c1", kind);
      await settleServer(clock);
      f.startTurn("t1");
      await settleServer(clock);
      clock.advance(100);
      insertSession(db, { id: f.session.sessionId, outputTokens: 300 });
      f.setUsage(300);
      f.endTurn("t1");
      await settleServer(clock);
      assert.deepEqual(await readTurns(f.ledger), []);
      f.startTurn("t2");
      await settleServer(clock);
      clock.advance(100);
      writeSession(db, f.session.sessionId, { output_tokens: 450 });
      f.setUsage(450);
      f.endTurn("t2");
      await settleServer(clock);
      f.startTurn("t3");
      await settleServer(clock);
      clock.advance(100);
      writeSession(db, f.session.sessionId, { output_tokens: 550 });
      f.setUsage(550);
      f.endTurn("t3");
      await settleServer(clock);
      assert.deepEqual(await readTurns(f.ledger), [
        { turnId: "t2", tokens: 150, durationMs: 100 },
        { turnId: "t3", tokens: 100, durationMs: 100 },
      ]);
    });
  }
});

test("an interrupted turn after a rebuild recovers on the following turns", async t => {
  const clock = manualClock(116_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.setUsage(0);
  f.startTurn("c1");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 1400 });
  f.endTurn("c1", "canceled");
  await settleServer(clock);
  f.startTurn("t2");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 1600 });
  f.setUsage(200);
  f.endTurn("t2");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), []);
  f.startTurn("t3");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 1900 });
  f.setUsage(500);
  f.endTurn("t3");
  await settleServer(clock);
  f.startTurn("t4");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 2200 });
  f.setUsage(800);
  f.endTurn("t4");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), [
    { turnId: "t3", tokens: 300, durationMs: 100 },
    { turnId: "t4", tokens: 300, durationMs: 100 },
  ]);
});

test("a rebuilt turn whose interrupted write lands late never stores a wrong count and recovers", async t => {
  const clock = manualClock(117_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.setUsage(0);
  f.startTurn("c1");
  await settleServer(clock);
  clock.advance(100);
  f.endTurn("c1", "canceled");
  await settleServer(clock);
  f.startTurn("t2");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 1200 });
  f.setUsage(200);
  f.endTurn("t2");
  await settleServer(clock);
  await clock.step();
  assert.deepEqual(await readTurns(f.ledger), []);
  f.startTurn("t3");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 1900 });
  f.setUsage(500);
  f.endTurn("t3");
  await settleServer(clock);
  await clock.pump({ maxSteps: 25 });
  assert.deepEqual(await readTurns(f.ledger), []);
  f.startTurn("t4");
  await settleServer(clock);
  clock.advance(100);
  writeSession(db, f.session.sessionId, { output_tokens: 2000 });
  f.setUsage(600);
  f.endTurn("t4");
  await settleServer(clock);
  assert.deepEqual(await readTurns(f.ledger), [{ turnId: "t4", tokens: 100, durationMs: 100 }]);
});

test("an owed previous write recovered by the usage delta stays empty or correct and later recovers", async t => {
  for (const placement of ["before next turn", "during next turn"]) {
    await t.test(placement, async t2 => {
      const clock = manualClock(placement === "before next turn" ? 118_000 : 119_000);
      const f = serverFixture(t2, { clock });
      const db = createDatabase(f.root, null);
      await seedRef(f, db, 1000);
      f.startTurn("o1");
      await settleServer(clock);
      clock.advance(100);
      f.setUsage(3000);
      f.endTurn("o1");
      await settleServer(clock);
      f.startTurn("t1");
      await settleServer(clock);
      clock.advance(100);
      writeSession(db, f.session.sessionId, { output_tokens: 1300 });
      f.setUsage(3300);
      f.endTurn("t1");
      await settleServer(clock);
      await clock.pump({ maxSteps: 25 });
      assert.deepEqual(await readTurns(f.ledger), [], "the recovery turn itself stays empty");
      if (placement === "before next turn") {
        writeSession(db, f.session.sessionId, { output_tokens: 3300 });
      }
      f.startTurn("t2");
      await settleServer(clock);
      clock.advance(100);
      if (placement === "before next turn") {
        writeSession(db, f.session.sessionId, { output_tokens: 3500 });
      } else {
        writeSession(db, f.session.sessionId, { output_tokens: 1500 });
        writeSession(db, f.session.sessionId, { output_tokens: 3500 });
      }
      f.setUsage(3500);
      f.endTurn("t2");
      await settleServer(clock);
      await clock.pump({ maxSteps: 25 });
      const afterLate = await readTurns(f.ledger);
      const t2Turn = afterLate.find(turn => turn.turnId === "t2");
      if (t2Turn) assert.equal(t2Turn.tokens, 200);
      f.startTurn("t3");
      await settleServer(clock);
      clock.advance(100);
      writeSession(db, f.session.sessionId, { output_tokens: 3600 });
      f.setUsage(3600);
      f.endTurn("t3");
      await settleServer(clock);
      const turns = await readTurns(f.ledger);
      assert.deepEqual(turns, [{ turnId: "t3", tokens: 100, durationMs: 100 }]);
    });
  }
});

test("stopping the ledger clears readings, refs, timers and waiters", async t => {
  const clock = manualClock(110_000);
  const f = serverFixture(t, { clock });
  const db = createDatabase(f.root, null);
  await seedRef(f, db, 1000);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(500);
  f.setUsage(3000);
  f.endTurn("t1");
  await settleServer(clock);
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
  assert.deepEqual(f.ledger.stateForTests(), { refs: 0, unverified: 0, sessions: 0, pending: 0 });
  assert.equal(f.module.openLedgerHandlesForTests(), 0);
});

test("the read RPC waits for verification and is released on early exits", async t => {
  const root = makeRoot(t);
  const tsModules = createTsModules();
  const module = tsModules.load(join(repositoryRoot, "server/turn-ledger.ts"));
  const ledger = module.createTurnLedger({ root, pollIntervalMs: 5, settleMaxWaitMs: 150, rpcWaitMs: 250 });
  t.after(() => ledger.stop());
  const db = createDatabase(root, null);
  let usage = 0;
  const paseo = {
    agents: {
      ref: () => ({
        refresh: async () => ({
          agent: { persistence: { sessionId: "session-rpc" }, lastUsage: { outputTokens: usage } },
        }),
      }),
    },
  };
  const agent = { id: "agent-rpc", provider: "hermes-test", background: false };
  ledger.start({ agent, turnId: "a1" }, paseo);
  await new Promise(resolve => setTimeout(resolve, 10));
  const waitStart = Date.now();
  const waiting = ledger.read({ agentId: "agent-rpc", waitTurnId: "a1" });
  await new Promise(resolve => setTimeout(resolve, 10));
  usage = 300;
  insertSession(db, { id: "session-rpc", outputTokens: 300 });
  ledger.end({ agent, turnId: "a1", outcome: { kind: "completed" } }, paseo);
  const waited = await waiting;
  assert.equal(waited.turns.length, 1);
  assert.equal(waited.turns[0].turnId, "a1");
  assert.equal(waited.turns[0].tokens, 300);
  assert.ok(Date.now() - waitStart < 200, "the waiter was released when the turn verified");

  ledger.start({ agent, turnId: "a2" }, paseo);
  await new Promise(resolve => setTimeout(resolve, 10));
  const failedStart = Date.now();
  const failedWait = ledger.read({ agentId: "agent-rpc", waitTurnId: "a2" });
  ledger.end({ agent, turnId: "a2", outcome: { kind: "failed", error: { message: "boom" } } }, paseo);
  const failedResult = await failedWait;
  assert.ok(Date.now() - failedStart < 100, "a failed turn releases its waiter immediately");
  assert.equal(failedResult.turns.length, 1);

  ledger.start({ agent, turnId: "a3" }, paseo);
  const timeoutStart = Date.now();
  const timedOut = await ledger.read({ agentId: "agent-rpc", waitTurnId: "a3" });
  const timeoutElapsed = Date.now() - timeoutStart;
  assert.equal(timedOut.turns.length, 1);
  assert.ok(timeoutElapsed >= 200 && timeoutElapsed < 600, `timed out after ${timeoutElapsed} ms`);
});

test("readings are capped at 500 in total across agents", async t => {
  const root = makeRoot(t);
  const tsModules = createTsModules();
  const module = tsModules.load(join(repositoryRoot, "server/turn-ledger.ts"));
  let time = 80_000;
  const ledger = module.createTurnLedger({ root, now: () => time, sleep: async ms => { time += ms; } });
  t.after(() => ledger.stop());
  const db = createDatabase(root, null);
  const ledgerValues = new Map();
  const usageValues = new Map();
  const paseo = {
    agents: {
      ref: agentId => ({
        refresh: async () => ({
          agent: {
            persistence: { sessionId: `session-${agentId}` },
            lastUsage: { outputTokens: usageValues.get(agentId) ?? 0 },
          },
        }),
      }),
    },
  };
  for (let i = 0; i < 501; i += 1) {
    const agentId = `cap-agent-${Math.floor(i / 50)}`;
    const agent = { id: agentId, provider: "hermes-test", background: false };
    const sid = `session-${agentId}`;
    const startVal = ledgerValues.get(agentId) ?? 0;
    const hasRow = ledgerValues.has(agentId);
    usageValues.set(agentId, startVal);
    ledger.start({ agent, turnId: `t${i}` }, paseo);
    for (let j = 0; j < 8; j += 1) await new Promise(resolve => setImmediate(resolve));
    time += 10;
    const nextLedger = startVal + 10;
    ledgerValues.set(agentId, nextLedger);
    if (hasRow) writeSession(db, sid, { output_tokens: nextLedger });
    else insertSession(db, { id: sid, outputTokens: nextLedger });
    usageValues.set(agentId, nextLedger);
    ledger.end({ agent, turnId: `t${i}`, outcome: { kind: "completed" } }, paseo);
    for (let j = 0; j < 24; j += 1) await new Promise(resolve => setImmediate(resolve));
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

test("a new conversation's second turn never shows the late first turn's 2000 plus its own 500", async t => {
  const clock = manualClock(105_000);
  const f = serverFixture(t, { clock, sessionId: "session-second" });
  const db = createDatabase(f.root, null);
  f.startTurn("t1");
  await settleServer(clock);
  clock.advance(500);
  f.setUsage(2000);
  f.endTurn("t1");
  await settleServer(clock);
  f.startTurn("t2");
  await settleServer(clock);
  clock.advance(500);
  f.setUsage(2500);
  insertSession(db, { id: f.session.sessionId, outputTokens: 2500 });
  f.endTurn("t2");
  await settleServer(clock);
  await clock.pump({ maxSteps: 25 });
  const turns = await readTurns(f.ledger);
  assert.equal(turns.some(turn => turn.tokens === 2500), false);
  for (const [turnId, expected] of [["t1", 2000], ["t2", 500]]) {
    const entry = turns.find(turn => turn.turnId === turnId);
    if (entry) assert.equal(entry.tokens, expected, `${turnId} must be empty or its own count`);
  }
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
    provider: opts.provider === undefined ? "hermes-test" : opts.provider,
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

test("the first ledger backfill is sent once after the provider becomes known", async t => {
  const agent = await feedFixture(t, { provider: null, rpc: async () => ({ turns: [] }) });
  assert.equal(agent.rpcCalls.length, 0, "no ledger request while the provider is unknown");
  agent.state.provider = "hermes-test";
  agent.emit({ type: "timeline", provider: "hermes-test", turnId: "t0", item: { type: "user_message", text: "Next" } }, 150);
  await settle();
  const initialReads = agent.rpcCalls.filter(call => call.input && call.input.waitTurnId === undefined);
  assert.equal(initialReads.length, 1, "one backfill request after the provider is known");
  agent.emit({ type: "timeline", provider: "hermes-test", turnId: "t0", item: { type: "user_message", text: "Again" } }, 200);
  await settle();
  const repeatedReads = agent.rpcCalls.filter(call => call.input && call.input.waitTurnId === undefined);
  assert.equal(repeatedReads.length, 1, "the backfill is not repeated for the same subscription");
});

test("a failed first ledger backfill is retried on the next timeline read", async t => {
  let calls = 0;
  const agent = await feedFixture(t, {
    provider: "hermes-test",
    recent: [
      entry("user_message", "Go", 100, "t1"),
      entry("assistant_message", one, 2000, "t1"),
    ],
    rpc: async (_contract, input) => {
      calls += 1;
      if (calls === 1) throw new Error("rpc down");
      return { turns: input.waitTurnId ? [] : [{ turnId: "t1", tokens: 1600, durationMs: 1000 }] };
    },
  });
  assert.equal(calls, 1, "the first backfill was attempted once");
  assert.equal(agent.contexts.getTurnTps("a", BASE + 2000) ?? null, null);
  agent.emit({ type: "timeline", provider: "hermes-test", turnId: "t0", item: { type: "user_message", text: "Next" } }, 150);
  await settle();
  assert.equal(calls, 2, "the next timeline read retried the backfill");
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 1600, tokensPerSecond: 1600 });
});

test("repeated ledger backfill failures stop after three retries", async t => {
  let calls = 0;
  const agent = await feedFixture(t, {
    provider: "hermes-test",
    rpc: async () => {
      calls += 1;
      throw new Error("rpc down");
    },
  });
  assert.equal(calls, 1, "the first backfill failed once");
  for (let i = 0; i < 5; i += 1) {
    agent.emit({ type: "timeline", provider: "hermes-test", turnId: "t0", item: { type: "user_message", text: `Next ${i}` } }, 150 + i);
    await settle();
  }
  assert.equal(calls, 4, "the initial attempt plus three retries");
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
