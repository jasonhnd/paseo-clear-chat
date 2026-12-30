import {
  SEARCH_DEBOUNCE_MS,
  SEARCH_MIN_CHARS,
  type HistorySearchHit,
} from "../shared/history-search";
import type { HistorySource } from "./history-source";
import { isAccessDeniedError } from "../shared/access-denied";
import { currentTimers, type FeedTimers } from "./my-messages-clock";

/**
 * State for the search box on the "What I said" page.
 *
 * Typing schedules one call after a short pause instead of one call per keystroke. Every
 * input change takes a new ticket; a result whose ticket is no longer current is dropped, so
 * a slow answer to an older query can never overwrite the newer one. Clearing the box (the
 * clear control, Escape, or the date jump) returns the page to its calendar state at once.
 */

export type MyMessagesSearchStatus =
  | "idle"
  | "waiting"
  | "searching"
  | "ready"
  | "denied"
  | "error"
  | "unsupported";

export interface MyMessagesSearchState {
  status: MyMessagesSearchStatus;
  /** The trimmed query the current state belongs to. */
  query: string;
  results: readonly HistorySearchHit[];
  total: number;
  truncated: boolean;
  unreadableMonths: readonly string[];
  archiveError: boolean;
  /** Some conversations the calendar reaches through its timeline were not fully read. */
  timelinePartial: boolean;
  /** The conversations whose older messages may be missing. */
  timelinePartialConversations: readonly { agentId: string; title: string | null }[];
  /** Months whose messages are stored as counts only; their text cannot be searched. */
  countOnlyMonths: readonly string[];
  /** The decision sweep still covers older days, so decision hits may be short. */
  decisionBackfillPending: boolean;
}

export interface MyMessagesSearch {
  subscribe(listener: () => void): () => void;
  getState(): MyMessagesSearchState;
  /** Called on every change of the input. */
  input(raw: string): void;
  /** Called by the clear control, Escape, and the date jump. */
  clear(): void;
  stop(): void;
}

export interface MyMessagesSearchOptions {
  delayMs?: number;
  /** Timer table, so a test can fire the pause without waiting for it. */
  timers?: FeedTimers;
}

const IDLE: MyMessagesSearchState = {
  status: "idle",
  query: "",
  results: [],
  total: 0,
  truncated: false,
  unreadableMonths: [],
  archiveError: false,
  timelinePartial: false,
  timelinePartialConversations: [],
  countOnlyMonths: [],
  decisionBackfillPending: false,
};

export function createMyMessagesSearch(
  search: HistorySource["search"] | null,
  options: MyMessagesSearchOptions = {},
): MyMessagesSearch {
  const timers = options.timers ?? currentTimers();
  const delayMs = options.delayMs ?? SEARCH_DEBOUNCE_MS;
  const listeners = new Set<() => void>();
  let state: MyMessagesSearchState = IDLE;
  let ticket = 0;
  let timer: unknown = null;

  function emit(patch: Partial<MyMessagesSearchState>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function cancelTimer(): void {
    if (timer === null) return;
    timers.clear(timer);
    timer = null;
  }

  function countChars(value: string): number {
    return [...value].length;
  }

  async function run(query: string, current: number): Promise<void> {
    if (current !== ticket) return;
    if (!search) {
      emit({ status: "unsupported", query });
      return;
    }
    emit({ status: "searching", query });
    let answer;
    try {
      answer = await search(query);
    } catch (error) {
      if (current !== ticket) return;
      emit({ status: isAccessDeniedError(error) ? "denied" : "error", query });
      return;
    }
    // The ticket is checked after the await as well: a slow answer to an older query must
    // not land on the newer state.
    if (current !== ticket) return;
    if (answer.status === "ready") {
      emit({
        status: "ready",
        query,
        results: answer.snapshot.results,
        total: answer.snapshot.total,
        truncated: answer.snapshot.truncated,
        unreadableMonths: answer.snapshot.unreadableMonths,
        archiveError: answer.snapshot.archiveError,
        timelinePartial: answer.snapshot.timelinePartial,
        timelinePartialConversations: answer.snapshot.timelinePartialConversations,
        countOnlyMonths: answer.snapshot.countOnlyMonths,
        decisionBackfillPending: answer.snapshot.decisionBackfillPending,
      });
      return;
    }
    emit({
      status: answer.status === "unsupported" ? "unsupported" : answer.status === "denied" ? "denied" : "error",
      query,
      results: [],
      total: 0,
      truncated: false,
      unreadableMonths: [],
      archiveError: false,
      timelinePartial: false,
      timelinePartialConversations: [],
      countOnlyMonths: [],
      decisionBackfillPending: false,
    });
  }

  function cleared(query: string): Partial<MyMessagesSearchState> {
    return {
      query,
      results: [],
      total: 0,
      truncated: false,
      unreadableMonths: [],
      archiveError: false,
      timelinePartial: false,
      timelinePartialConversations: [],
      countOnlyMonths: [],
      decisionBackfillPending: false,
    };
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState() {
      return state;
    },
    input(raw) {
      const query = raw.trim();
      ticket += 1;
      cancelTimer();
      if (countChars(query) < SEARCH_MIN_CHARS) {
        emit({ status: "idle", ...cleared(query) });
        return;
      }
      if (!search) {
        // A host without the method has nothing to wait for; the screen hides the box, so
        // this state is only a safe fallback.
        emit({ status: "unsupported", ...cleared(query) });
        return;
      }
      // Keep the page on the calendar while the pause runs, but drop the previous query's
      // hits: they do not answer this query.
      emit({ status: "waiting", ...cleared(query) });
      const current = ticket;
      timer = timers.set(() => {
        timer = null;
        void run(query, current);
      }, delayMs);
    },
    clear() {
      ticket += 1;
      cancelTimer();
      emit({ ...IDLE });
    },
    stop() {
      ticket += 1;
      cancelTimer();
      listeners.clear();
    },
  };
}
