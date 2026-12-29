const fs = require("node:fs");

// Use the timer captured when this helper loads, so a test that stubs globalThis.setTimeout
// still waits here.
const originalSetTimeout = globalThis.setTimeout;

const REMOVE_ATTEMPTS = 10;       // per directory: at most 10 tries, ~0.9 s with the delay below
const REMOVE_DELAY_MS = 100;
const REMOVE_TOTAL_BUDGET_MS = 3000; // all directories of one test together: at most 3 s

/**
 * Remove the whole tree again when a write still in flight recreates an entry: rmSync's own
 * retry only repeats rmdir, it never lists the directory again. Wait briefly for the event
 * loop to finish the write, then remove the whole tree from scratch. Bounded per directory
 * and by the shared deadline; the last error is thrown.
 */
async function removeTree(home, deadline = Date.now() + REMOVE_TOTAL_BUDGET_MS) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      fs.rmSync(home, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = error && error.code;
      const retryable = code === "ENOTEMPTY" || code === "EBUSY" || code === "EPERM";
      const wait = Math.min(REMOVE_DELAY_MS, deadline - Date.now());
      if (!retryable || attempt >= REMOVE_ATTEMPTS || wait <= 0) throw error;
      await new Promise(resolve => originalSetTimeout(resolve, wait));
    }
  }
}

// One after hook per test context; every teardown call on the same t joins it.
const pendingByTest = new WeakMap();

/**
 * Register one after hook for this test context (later calls join it). Pass a null home for
 * a steps-only group: no directory is removed. Steps-only groups run first, in the order
 * they were registered, as separate after hooks would: a leak check in an early group must
 * run before a later group's stop can clear what it looks for. Groups with a home then run
 * last-registered first, so a second startServer's restore puts back the first server's
 * home before the first group restores the original value. Every group's steps (stop the
 * plugin, restore the environment) run before any directory is removed; a throwing step
 * does not skip the others. Errors are reported together at the end.
 */
function teardown(t, home, ...steps) {
  let entry = pendingByTest.get(t);
  if (!entry) {
    entry = { groups: [] };
    pendingByTest.set(t, entry);
    t.after(async () => {
      const errors = [];
      const groups = [
        ...entry.groups.filter(group => group.home == null),
        ...entry.groups.filter(group => group.home != null).reverse(),
      ];
      for (const group of groups) {
        for (const step of group.steps) {
          try {
            await step();
          } catch (error) {
            errors.push(error);
          }
        }
      }
      const deadline = Date.now() + REMOVE_TOTAL_BUDGET_MS;
      for (const group of groups) {
        // A steps-only group (null home) has no directory to remove.
        if (group.home == null) continue;
        try {
          await removeTree(group.home, deadline);
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "test teardown failed");
    });
  }
  entry.groups.push({ home, steps });
}

module.exports = { teardown, removeTree };
