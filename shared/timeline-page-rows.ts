/**
 * Row-budgeted timeline paging for hosts that bound a page by rows and bytes.
 *
 * A host since the bounded-page release caps every timeline page at 200 rows and 512 KiB of
 * projected JSON, so a page with large rows can hold far fewer than 200 rows while still
 * reporting `hasOlder: true`. Readers that only count pages then cover less history than the
 * same page budget covered before. A host that reports `totalCount` (the timeline's active
 * projected row count) on page responses is read with the row budget. A host that does not
 * send `totalCount` keeps the page-count walk unchanged; such hosts return a full page (at
 * least the default 200-row limit, or more when a page was extended) whenever `hasOlder` is
 * true, so counting rows is not needed there and must not change their walks.
 *
 * A reader with a page budget of N therefore keeps exactly N pages on hosts without
 * `totalCount`, and on a host that reports it may fetch more pages while it has read fewer
 * than N * 200 rows, up to the smaller of N * 4 pages and 320 pages in all. Whichever cap is
 * reached first ends the walk, and the read stays incomplete unless the caller's own stop
 * condition proved it.
 *
 * Rows are counted as page entries: the host's row budget counts projected rows (one entry
 * may cover several source sequence numbers), which is what `entries.length` holds.
 */

/** Rows a bounded page may hold when the caller does not ask for a limit. */
export const TIMELINE_PAGE_ROW_LIMIT = 200;
/** Hard cap on pages when the host bounds pages, as a multiple of the caller's page budget. */
export const TIMELINE_PAGE_CAP_FACTOR = 4;
/** Absolute page ceiling for one read on a host that bounds pages. */
export const TIMELINE_PAGE_HARD_CAP = 320;

export interface TimelinePageRows {
  readonly entries?: readonly unknown[] | null;
  readonly totalCount?: unknown;
}

export interface TimelineRowBudget {
  /** Page entries read by this walk. */
  rows: number;
  /** Null until the first page tells whether the host bounds its pages. */
  bounded: boolean | null;
}

export function newTimelineRowBudget(): TimelineRowBudget {
  return { rows: 0, bounded: null };
}

/** True when the page comes from a host that reports the timeline's total row count. */
export function reportsBoundedTimelinePages(page: TimelinePageRows): boolean {
  return typeof page.totalCount === "number" && Number.isFinite(page.totalCount);
}

/** Count one fetched page; the first page decides whether the host bounds pages. */
export function countTimelinePageRows(budget: TimelineRowBudget, page: TimelinePageRows): void {
  if (budget.bounded === null) budget.bounded = reportsBoundedTimelinePages(page);
  budget.rows += page.entries?.length ?? 0;
}

/** Pages allowed: the caller's page budget, or four times it on a host that bounds pages. */
export function timelinePageLimit(pages: number, bounded: boolean): number {
  return bounded ? Math.min(pages * TIMELINE_PAGE_CAP_FACTOR, TIMELINE_PAGE_HARD_CAP) : pages;
}

/** Rows allowed under the caller's page budget: as many as that many full pages held. */
export function timelineRowLimit(pages: number): number {
  return pages * TIMELINE_PAGE_ROW_LIMIT;
}

/**
 * True while another page is allowed: under the page cap, and under the row cap when the
 * host bounds pages. `usedPages` counts pages already fetched, including the first.
 */
export function timelineBudgetLeft(budget: TimelineRowBudget, pages: number, usedPages: number): boolean {
  const bounded = budget.bounded === true;
  if (usedPages >= timelinePageLimit(pages, bounded)) return false;
  return !(bounded && budget.rows >= timelineRowLimit(pages));
}
