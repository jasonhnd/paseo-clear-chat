/**
 * A virtual clock for the read-budget tests.
 *
 * Timeline reads answer after a fixed amount of *virtual* time and deadlines are virtual
 * timers; `drive` advances the clock from one pending event to the next and lets the scan's
 * own microtasks run in between. Nothing here waits on the wall clock, so a loaded machine
 * cannot change which candidate finishes inside a budget.
 */
function createVirtualClock(start) {
  const state = { at: start, timers: [], reads: [], order: 0 };
  const live = entry => !entry.cleared;
  const earliest = (left, right) => {
    if (!left) return right;
    if (!right) return left;
    return left.at < right.at || (left.at === right.at && left.order < right.order) ? left : right;
  };
  const clock = {
    now: () => state.at,
    /** Move the clock without firing anything; the next drive starts from here. */
    advance(ms) {
      state.at += ms;
      return state.at;
    },
    setTimeout(callback, delayMs) {
      const handle = {
        kind: "timer",
        at: state.at + Math.max(0, delayMs),
        order: state.order++,
        callback,
        cleared: false,
      };
      state.timers.push(handle);
      return handle;
    },
    clearTimeout(handle) {
      if (handle && typeof handle === "object") handle.cleared = true;
    },
    /** A timeline read that answers with `value` after `latencyMs` of virtual time. */
    read(latencyMs, value) {
      return new Promise(resolve => {
        state.reads.push({
          kind: "read",
          at: state.at + Math.max(0, latencyMs),
          order: state.order++,
          resolve: () => resolve(value),
          cleared: false,
        });
      });
    },
    /** A timeline read that never settles. */
    hang() {
      return new Promise(() => {});
    },
    /**
     * Settle every read still waiting, as a host does when a read the answer had abandoned
     * finally answers. The promises are resolved with their value; the scan that abandoned
     * them ignores the result, but the read lanes they hold are released.
     */
    flush() {
      const pending = state.reads.splice(0);
      for (const read of pending) read.resolve();
    },
    /** Run one scan to completion, moving virtual time to each pending timer or read. */
    async drive(promise) {
      let settled = false;
      let value;
      let failure;
      promise.then(
        result => { settled = true; value = result; },
        error => { settled = true; failure = error; },
      );
      while (!settled) {
        await new Promise(resolve => setImmediate(resolve));
        if (settled) break;
        const next = earliest(
          state.timers.find(live),
          state.reads.find(live),
        );
        if (!next) throw new Error("virtual clock stalled before the scan settled");
        state.at = next.at;
        if (next.kind === "timer") {
          state.timers.splice(state.timers.indexOf(next), 1);
          next.callback();
        } else {
          state.reads.splice(state.reads.indexOf(next), 1);
          next.resolve();
        }
      }
      if (failure !== undefined) throw failure;
      return value;
    },
  };
  return clock;
}

module.exports = { createVirtualClock };
