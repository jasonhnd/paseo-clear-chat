/**
 * Backward timeline paging shared by readers that must look past one host page.
 *
 * Since Paseo 0.23.0 a timeline page holds at most 200 rows and 512 KiB of projected JSON,
 * so `wholeTurns` is best effort and can cut a turn in half. Older hosts bound a page only
 * by `limit` (default 200) and extend it to the whole turn. This helper walks `startCursor`
 * backwards until the caller's stop condition holds, merging pages without duplicates and
 * in sequence order, while proving the epoch never changed and the cursor always moved
 * strictly older. Page count, an optional deadline and an optional cancellation bound it.
 */

export interface TimelinePageCursor {
  epoch: string;
  seq: number;
}

export interface TimelinePageLike<E> {
  entries?: readonly E[] | null;
  epoch?: unknown;
  hasOlder?: unknown;
  startCursor?: unknown;
  error?: unknown;
  gap?: unknown;
  staleCursor?: unknown;
}

export type BackwardReadStop = "enough" | "start" | "pages" | "deadline" | "cancelled" | "invalid";

export interface BackwardPageRead<E> {
  /** Merged entries, oldest first, de-duplicated where the host gives sequence numbers. */
  entries: E[];
  /** Pages fetched, including the first. */
  pages: number;
  /** Why the walk stopped. `enough` and `start` are the only complete outcomes. */
  stop: BackwardReadStop;
  /** True when `enough` or `start` proved the stop condition. */
  complete: boolean;
}

export interface BackwardPagesInput<E> {
  first: TimelinePageLike<E>;
  /** Fetch one page older than `cursor` (a `before` request). */
  before: (cursor: TimelinePageCursor) => Promise<TimelinePageLike<E>>;
  /** Total pages allowed, including the first. */
  maxPages: number;
  /** Absolute deadline in milliseconds on the same clock as `now`. */
  deadline?: number;
  now?: () => number;
  /** True once the merged entries prove what the caller needs. */
  enough?: (entries: readonly E[], pages: number) => boolean;
  /** True when the caller no longer needs the read (plugin stopped, card withdrawn). */
  cancelled?: () => boolean;
}

interface SequencedEntry {
  seqStart?: unknown;
  seqEnd?: unknown;
}

function cursorOf(value: unknown): TimelinePageCursor | null {
  if (!value || typeof value !== "object") return null;
  const { epoch, seq } = value as { epoch?: unknown; seq?: unknown };
  if (typeof epoch !== "string" || epoch.length === 0) return null;
  if (typeof seq !== "number" || !Number.isFinite(seq)) return null;
  return { epoch, seq };
}

function epochOf(page: TimelinePageLike<unknown>): string | null {
  return typeof page.epoch === "string" && page.epoch.length > 0 ? page.epoch : null;
}

function pageFailed(page: TimelinePageLike<unknown> | null | undefined): boolean {
  return !page || Boolean(page.error) || page.gap === true || page.staleCursor === true;
}

function sequenceOf(entry: SequencedEntry): number | null {
  return typeof entry.seqStart === "number" && Number.isFinite(entry.seqStart) ? entry.seqStart : null;
}

/** Merge one older page in front of the entries already read. */
function mergePages<E extends SequencedEntry>(older: readonly E[], newer: readonly E[]): E[] {
  const merged: E[] = [];
  const seen = new Set<string>();
  let ordered = true;
  for (const entry of [...older, ...newer]) {
    const seq = sequenceOf(entry);
    if (seq !== null) {
      const key = `s:${seq}`;
      if (seen.has(key)) continue;
      seen.add(key);
    } else {
      ordered = false;
    }
    merged.push(entry);
  }
  if (ordered && merged.length > 1) {
    merged.sort((left, right) => (sequenceOf(left) ?? 0) - (sequenceOf(right) ?? 0));
  }
  return merged;
}

/**
 * Read the first page and, while it has older rows and the caller has not proved enough,
 * follow `startCursor` with `before` requests within `maxPages` and `deadline`.
 */
export async function readBackwardPages<E extends SequencedEntry>(
  input: BackwardPagesInput<E>,
): Promise<BackwardPageRead<E>> {
  const now = input.now ?? Date.now;
  const maxPages = Math.max(1, Math.floor(input.maxPages));
  let page = input.first;
  if (pageFailed(page)) return { entries: [], pages: 0, stop: "invalid", complete: false };
  const epoch = epochOf(page);
  let entries = mergePages<E>([] as readonly E[], (page.entries ?? []) as readonly E[]);
  let pages = 1;
  if (input.enough?.(entries, pages)) return { entries, pages, stop: "enough", complete: true };
  if (page.hasOlder === false) return { entries, pages, stop: "start", complete: true };
  // A host that omits hasOlder has not proved the start of history.
  if (page.hasOlder !== true) return { entries, pages, stop: "invalid", complete: false };
  let previousSeq: number | null = null;
  for (;;) {
    if (pages >= maxPages) return { entries, pages, stop: "pages", complete: false };
    if (input.cancelled?.()) return { entries, pages, stop: "cancelled", complete: false };
    if (input.deadline !== undefined && now() >= input.deadline) {
      return { entries, pages, stop: "deadline", complete: false };
    }
    const cursor = cursorOf(page.startCursor);
    if (!cursor) return { entries, pages, stop: "invalid", complete: false };
    if (epoch !== null && cursor.epoch !== epoch) return { entries, pages, stop: "invalid", complete: false };
    if (previousSeq !== null && cursor.seq >= previousSeq) {
      return { entries, pages, stop: "invalid", complete: false };
    }
    previousSeq = cursor.seq;
    let older: TimelinePageLike<E>;
    try {
      older = await input.before(cursor);
    } catch {
      return { entries, pages, stop: "invalid", complete: false };
    }
    if (pageFailed(older)) return { entries, pages, stop: "invalid", complete: false };
    const olderEpoch = epochOf(older);
    if (epoch !== null && olderEpoch !== null && olderEpoch !== epoch) {
      return { entries, pages, stop: "invalid", complete: false };
    }
    entries = mergePages<E>((older.entries ?? []) as readonly E[], entries);
    pages += 1;
    page = older;
    if (input.enough?.(entries, pages)) return { entries, pages, stop: "enough", complete: true };
    if (older.hasOlder === false) return { entries, pages, stop: "start", complete: true };
    if (older.hasOlder !== true) return { entries, pages, stop: "invalid", complete: false };
  }
}
