/**
 * Which Answer queue rows are new since the queue screen opened.
 *
 * The queue asks the host again every minute while its page is visible. Deciding what is
 * news is not part of drawing the list, so that rule lives here as plain data in and out:
 *
 * - Row identity is the queue's own key: conversation, reply instant and reply text. The
 *   text belongs in the key because a conversation that asks a later question at the same
 *   instant is a different question; a key built from the agent id alone would call that
 *   new question old.
 * - Only a complete scan sets the baseline. A first scan that is partial - a short
 *   directory, or a conversation its budget could not reach - may be missing rows, so it
 *   can neither call the rows it saw old nor the rows it did not see new. The first ready
 *   scan takes everything it lists as already waiting.
 * - After the baseline, a key seen for the first time is new and stays new until the
 *   reader opens that row. A key already seen never becomes new again in the same visit.
 * - Nothing is stored: leaving the queue and coming back starts over, and no other window
 *   or device sees this set.
 */

export interface QueueFreshness {
  /** The keys the first complete scan listed; null until that scan. */
  readonly baseline: ReadonlySet<string> | null;
  /** Every key a scan has listed so far in this visit. */
  readonly seen: ReadonlySet<string>;
  /** Keys that arrived after the baseline and have not been opened yet. */
  readonly fresh: ReadonlySet<string>;
}

/** The list status a scan ends with. `loading` and `error` leave the state alone. */
export type QueueScanStatus = "loading" | "ready" | "partial" | "error";

/** A queue whose first scan has not settled yet. */
export const emptyQueueFreshness: QueueFreshness = Object.freeze({
  baseline: null,
  seen: new Set<string>(),
  fresh: new Set<string>(),
});

/**
 * Fold one scan's rows and status into the freshness state. `keys` are the rows the list
 * shows after the scan - for an incomplete scan that is the merged list, not only the
 * rows it read - so a row kept from the last good answer is never announced again.
 */
export function observeQueueScan(
  state: QueueFreshness,
  keys: readonly string[],
  status: QueueScanStatus,
): QueueFreshness {
  if (status !== "ready" && status !== "partial") return state;
  const arriving = keys.filter(key => !state.seen.has(key));
  const seen = arriving.length === 0 ? state.seen : new Set([...state.seen, ...arriving]);
  if (state.baseline === null) {
    // A partial answer cannot tell an old row from an unread conversation, so the
    // baseline waits for the first complete scan; the rows of a partial first scan are
    // remembered as seen but not announced.
    return status === "ready"
      ? { baseline: new Set(keys), seen, fresh: emptyQueueFreshness.fresh }
      : { baseline: null, seen, fresh: emptyQueueFreshness.fresh };
  }
  if (arriving.length === 0) return seen === state.seen ? state : { ...state, seen };
  const fresh = new Set(state.fresh);
  for (const key of arriving) fresh.add(key);
  return { baseline: state.baseline, seen, fresh };
}

/** The reader opened one row: drop it from the new set. Other rows are untouched. */
export function markQueueRowOpened(state: QueueFreshness, key: string): QueueFreshness {
  if (!state.fresh.has(key)) return state;
  const fresh = new Set(state.fresh);
  fresh.delete(key);
  return { baseline: state.baseline, seen: state.seen, fresh };
}
