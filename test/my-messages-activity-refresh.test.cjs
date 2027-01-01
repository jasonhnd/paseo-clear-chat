const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const activityModule = createTsModules().load(join(resolve(__dirname, ".."), "client/my-messages-activity-refresh.ts"));
const PARENT = "paseo.parent-agent-id";
const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve)); };

function setup(overrides = {}) {
  let now = 100_000;
  const timers = new Map();
  let nextId = 1;
  const flags = {
    shown: true, ready: true, reading: false,
    stats: { finishedAt: Number.NEGATIVE_INFINITY, durationMs: 0 },
    readDelay: 0, gate: null, ...overrides,
  };
  const reads = [];
  const api = {
    set(callback, ms) { const id = nextId++; timers.set(id, { at: now + ms, cb: callback }); return id; },
    clear(id) { timers.delete(id); },
  };
  const activity = activityModule.createActivityRefresh({
    now: () => now,
    timers: api,
    isShown: () => flags.shown,
    isReady: () => flags.ready,
    isReading: () => flags.reading,
    lastRead: () => flags.stats,
    quietRead: async () => {
      const startedAt = now;
      reads.push(startedAt);
      flags.reading = true;
      if (flags.gate) await flags.gate;
      if (flags.readDelay) now += flags.readDelay;
      flags.reading = false;
      flags.stats = { finishedAt: now, durationMs: now - startedAt };
    },
  });
  const advance = (ms) => {
    const target = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].cb();
    }
    now = target;
  };
  const agent = (id, extras = {}) => ({ kind: "upsert", agent: { id, status: "idle", lastUserMessageAt: "2026-03-15T00:00:00Z", labels: {}, ...extras } });
  return { activity, flags, reads, advance, agent, timerCount: () => timers.size };
}

test("a sent message reads once about a second after the last event", async () => {
  const t = setup();
  t.activity.handleUpdate(t.agent("a"));
  t.activity.handleUpdate(t.agent("a", { lastUserMessageAt: "2026-03-15T00:00:05Z" }));
  t.advance(999);
  await flush();
  assert.equal(t.reads.length, 0);
  t.advance(1);
  await flush();
  assert.equal(t.reads.length, 1);
});

test("a burst of twenty conversations reads once within ten seconds and once more after", async () => {
  const t = setup();
  for (let i = 0; i < 20; i += 1) t.activity.handleUpdate(t.agent(`a${i}`));
  for (let i = 0; i < 20; i += 1) {
    t.activity.handleUpdate(t.agent(`a${i}`, { lastUserMessageAt: "2026-03-15T00:00:05Z" }));
  }
  t.advance(1_100);
  await flush();
  assert.equal(t.reads.length, 1);
  t.activity.handleUpdate(t.agent("a0", { lastUserMessageAt: "2026-03-15T00:00:09Z" }));
  t.advance(5_000);
  await flush();
  assert.equal(t.reads.length, 1, "the ten-second gap holds the next read");
  t.advance(5_000);
  await flush();
  assert.equal(t.reads.length, 2, "the last change is read once the gap passes");
});

test("a slow read raises the gap to ten times its duration", async () => {
  const t = setup({ readDelay: 5_000 });
  t.activity.handleUpdate(t.agent("a"));
  t.activity.handleUpdate(t.agent("a", { lastUserMessageAt: "2026-03-15T00:00:05Z" }));
  t.advance(1_000);
  await flush();
  assert.equal(t.reads.length, 1);
  t.activity.handleUpdate(t.agent("a", { lastUserMessageAt: "2026-03-15T00:00:09Z" }));
  t.advance(49_000);
  await flush();
  assert.equal(t.reads.length, 1, "fifty seconds after the slow read began");
  t.advance(1_000);
  await flush();
  assert.equal(t.reads.length, 2);
});

test("a hidden page remembers the event and reads once when shown", async () => {
  const t = setup({ shown: false });
  t.activity.handleUpdate(t.agent("a"));
  t.activity.handleUpdate(t.agent("a", { lastUserMessageAt: "2026-03-15T00:00:05Z" }));
  t.advance(60_000);
  await flush();
  assert.equal(t.reads.length, 0);
  t.flags.shown = true;
  assert.equal(t.activity.notifyShown(), true);
  await flush();
  assert.equal(t.reads.length, 1);
  assert.equal(t.activity.notifyShown(), false, "a second shown signal does not read again");
  await flush();
  assert.equal(t.reads.length, 1);
});

test("subagent updates never trigger a read", async () => {
  const t = setup();
  t.activity.handleUpdate(t.agent("child", { status: "running", labels: { [PARENT]: "parent" } }));
  t.advance(2_000);
  await flush();
  assert.equal(t.reads.length, 0);
});

test("first sight triggers only when running; a finished turn triggers too", async () => {
  const first = setup();
  first.activity.handleUpdate(first.agent("idle"));
  first.advance(2_000);
  await flush();
  assert.equal(first.reads.length, 0, "first sight of an idle conversation only records it");
  first.activity.handleUpdate(first.agent("idle", { status: "running" }));
  first.advance(1_100);
  await flush();
  assert.equal(first.reads.length, 0, "starting a turn is not a sent message");
  first.activity.handleUpdate(first.agent("idle", { status: "idle" }));
  first.advance(1_100);
  await flush();
  assert.equal(first.reads.length, 1, "running to idle reads");

  const running = setup();
  running.activity.handleUpdate(running.agent("busy", { status: "running" }));
  running.advance(1_100);
  await flush();
  assert.equal(running.reads.length, 1, "first sight of a running conversation counts as sent");
});

test("an event during a read is read once after the gap", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const t = setup({ gate });
  t.activity.handleUpdate(t.agent("a"));
  t.activity.handleUpdate(t.agent("a", { lastUserMessageAt: "2026-03-15T00:00:05Z" }));
  t.advance(1_000);
  await flush();
  assert.equal(t.reads.length, 1);
  t.activity.handleUpdate(t.agent("a", { lastUserMessageAt: "2026-03-15T00:00:09Z" }));
  t.advance(1_000);
  release();
  await flush();
  assert.equal(t.reads.length, 1, "the read in flight is not joined by another");
  t.advance(9_999);
  await flush();
  assert.equal(t.reads.length, 1, "the queued event waits for the gap");
  t.advance(1);
  await flush();
  assert.equal(t.reads.length, 2, "the queued event is read once after the gap");
});

test("dispose clears the pending timer and ignores later updates", async () => {
  const t = setup();
  t.activity.handleUpdate(t.agent("a"));
  t.activity.handleUpdate(t.agent("a", { lastUserMessageAt: "2026-03-15T00:00:05Z" }));
  assert.ok(t.timerCount() > 0);
  t.activity.dispose();
  assert.equal(t.timerCount(), 0);
  t.activity.handleUpdate(t.agent("b", { status: "running" }));
  t.advance(60_000);
  await flush();
  assert.equal(t.reads.length, 0);
});

test("an event during a user refresh reads once after that refresh settles", async () => {
  const t = setup({ reading: true });
  t.activity.handleUpdate(t.agent("a"));
  t.activity.handleUpdate(t.agent("a", { lastUserMessageAt: "2026-03-15T00:00:05Z" }));
  t.advance(1_500);
  await flush();
  assert.equal(t.reads.length, 0, "nothing reads while the refresh is in flight");
  t.flags.reading = false;
  t.flags.stats = { finishedAt: 101_500, durationMs: 1_000 };
  t.activity.notifyState();
  t.advance(9_999);
  await flush();
  assert.equal(t.reads.length, 0, "the gap after the refresh still holds");
  t.advance(1);
  await flush();
  assert.equal(t.reads.length, 1, "the queued event is read after the refresh");
});

test("an event while the page is still opening reads once it is ready", async () => {
  const t = setup({ ready: false, reading: true });
  t.activity.handleUpdate(t.agent("a"));
  t.activity.handleUpdate(t.agent("a", { lastUserMessageAt: "2026-03-15T00:00:05Z" }));
  t.advance(2_000);
  await flush();
  assert.equal(t.reads.length, 0);
  t.flags.reading = false;
  t.flags.ready = true;
  t.flags.stats = { finishedAt: 102_000, durationMs: 2_000 };
  t.activity.notifyState();
  t.advance(19_999);
  await flush();
  assert.equal(t.reads.length, 0, "the gap after the opening read still holds");
  t.advance(1);
  await flush();
  assert.equal(t.reads.length, 1);
});

test("a steady stream of events every half second still reads on the allowed cadence", async () => {
  const t = setup();
  t.activity.handleUpdate(t.agent("a"));
  let stamp = Date.UTC(2026, 2, 15, 0, 0, 0);
  const starts = [];
  for (let tick = 0; tick < 120; tick += 1) {
    t.advance(500);
    stamp += 500;
    t.activity.handleUpdate(t.agent("a", { lastUserMessageAt: new Date(stamp).toISOString() }));
    await flush();
    if (t.reads.length > starts.length) starts.push(t.reads.at(-1));
  }
  assert.ok(t.reads.length >= 2, "the stream is read, not starved by the debounce");
  assert.ok(t.reads.length <= 7, "reads stay within the ten-second cadence");
  for (let i = 1; i < starts.length; i += 1) {
    assert.ok(starts[i] - starts[i - 1] >= 10_000, "no two reads are closer than the gap");
  }
});

test("events on a permission page schedule nothing and are read once it is ready again", async () => {
  const t = setup({ ready: false, reading: false });
  t.activity.handleUpdate(t.agent("a"));
  t.activity.handleUpdate(t.agent("a", { lastUserMessageAt: "2026-03-15T00:00:05Z" }));
  assert.equal(t.timerCount(), 0, "no timer spins while the page cannot read");
  t.advance(60_000);
  await flush();
  assert.equal(t.reads.length, 0);
  assert.equal(t.timerCount(), 0);
  t.flags.ready = true;
  t.activity.notifyState();
  t.advance(1_000);
  await flush();
  assert.equal(t.reads.length, 1, "the page reads once it is ready again");
});
