const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const schedulerModule = tsModules.load(join(repositoryRoot, "server/archive-scheduler.ts"));

const settle = () => new Promise(resolve => setImmediate(resolve));
const flush = async () => { await settle(); await settle(); await settle(); };

function fakeTimers() {
  let next = 0;
  const pending = new Map();
  return {
    pending,
    setTimeout(callback, delayMs) {
      next += 1;
      pending.set(next, { callback, delayMs });
      return next;
    },
    clearTimeout(handle) {
      pending.delete(handle);
    },
    /** Fires the one pending timer and returns its delay. */
    fire() {
      const entry = [...pending.entries()][0];
      if (!entry) return null;
      pending.delete(entry[0]);
      entry[1].callback();
      return entry[1].delayMs;
    },
    delays() {
      return [...pending.values()].map(entry => entry.delayMs);
    },
  };
}

test("the first run waits a minute, then every half hour", async () => {
  const timers = fakeTimers();
  let runs = 0;
  const scheduler = schedulerModule.startArchiveScheduler({
    run: async () => { runs += 1; },
    timers,
    log: () => {},
  });
  assert.deepEqual(timers.delays(), [60_000]);
  assert.equal(runs, 0, "starting the scheduler reads nothing");
  assert.equal(timers.fire(), 60_000);
  await flush();
  assert.equal(runs, 1);
  assert.deepEqual(timers.delays(), [30 * 60_000]);
  timers.fire();
  await flush();
  assert.equal(runs, 2);
  assert.deepEqual(timers.delays(), [30 * 60_000]);
  scheduler.stop();
});

test("stopping clears the pending timer and no later run happens", async () => {
  const timers = fakeTimers();
  let runs = 0;
  const scheduler = schedulerModule.startArchiveScheduler({
    run: async () => { runs += 1; },
    timers,
    log: () => {},
  });
  scheduler.stop();
  assert.equal(scheduler.stopped, true);
  assert.deepEqual(timers.delays(), [], "the timer is cleared, not left to fire");
  assert.equal(timers.fire(), null);
  await flush();
  assert.equal(runs, 0);
});

test("a run that throws is logged and the next run is still scheduled", async () => {
  const timers = fakeTimers();
  const logged = [];
  let runs = 0;
  const scheduler = schedulerModule.startArchiveScheduler({
    run: async () => { runs += 1; throw new Error("archive is unavailable"); },
    timers,
    log: (message, error) => logged.push([message, String(error)]),
  });
  timers.fire();
  await flush();
  assert.equal(runs, 1);
  assert.equal(logged.length, 1);
  assert.match(logged[0][0], /background archive run failed/);
  assert.match(logged[0][1], /archive is unavailable/);
  assert.deepEqual(timers.delays(), [30 * 60_000], "the timer survives a failed run");
  scheduler.stop();
});

test("a slow run is not overlapped by the next timer", async () => {
  const timers = fakeTimers();
  let runs = 0;
  let release;
  const scheduler = schedulerModule.startArchiveScheduler({
    run: () => {
      runs += 1;
      return new Promise(resolve => { release = resolve; });
    },
    timers,
    log: () => {},
  });
  timers.fire();
  await flush();
  assert.equal(runs, 1);
  assert.deepEqual(timers.delays(), [], "the next run is only scheduled after this one settles");
  release();
  await flush();
  assert.deepEqual(timers.delays(), [30 * 60_000]);
  scheduler.stop();
});

test("stopping during a run keeps the finished run from scheduling another", async () => {
  const timers = fakeTimers();
  let release;
  const scheduler = schedulerModule.startArchiveScheduler({
    run: () => new Promise(resolve => { release = resolve; }),
    timers,
    log: () => {},
  });
  timers.fire();
  await flush();
  scheduler.stop();
  release();
  await flush();
  assert.deepEqual(timers.delays(), []);
});
