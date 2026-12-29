const fs = require("node:fs");

// Use the timer captured when this helper loads, so a test that stubs globalThis.setTimeout
// still waits here.
const originalSetTimeout = globalThis.setTimeout;

const REMOVE_ATTEMPTS = 10;
const REMOVE_DELAY_MS = 100;

/**
 * Remove the whole tree again when a write still in flight recreates an entry: rmSync's own
 * retry only repeats rmdir, it never lists the directory again. Wait briefly for the event
 * loop to finish the write, then remove the whole tree from scratch. Bounded to about a
 * second; the last error is thrown.
 */
async function removeTree(home) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      fs.rmSync(home, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = error && error.code;
      const retryable = code === "ENOTEMPTY" || code === "EBUSY" || code === "EPERM";
      if (!retryable || attempt >= REMOVE_ATTEMPTS) throw error;
      await new Promise(resolve => originalSetTimeout(resolve, REMOVE_DELAY_MS));
    }
  }
}

/**
 * Register one after hook that runs each step in order and then removes `home`. A throwing
 * step does not skip the ones after it; one error is rethrown as is, several as an
 * AggregateError.
 */
function teardown(t, home, ...steps) {
  t.after(async () => {
    const errors = [];
    for (const step of [...steps, () => removeTree(home)]) {
      try {
        await step();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "test teardown failed");
  });
}

module.exports = { teardown, removeTree };
