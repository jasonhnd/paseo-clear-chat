import {
  SEARCH_DEBOUNCE_MS,
  SEARCH_MIN_CHARS,
  SEARCH_RESULT_LIMIT,
  type HistorySearchHit,
  type HistorySearchResult,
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
  /**
   * The answer says another search of the same query reaches older rows. Null when the
   * answer did not carry the field; the screen then keeps its earlier behavior.
   */
  timelineContinuable: boolean | null;
  /**
   * The current answer came from a Continue press. A fresh search offers the button while
   * it is partial; after a press, a partial answer that cannot continue hides it.
   */
  continued: boolean;
  /** Months whose messages are stored as counts only; their text cannot be searched. */
  countOnlyMonths: readonly string[];
  /** The decision sweep still covers older days, so decision hits may be short. */
  decisionBackfillPending: boolean;
  /** A second search for the same query is in flight, reading further back. */
  continuing: boolean;
  /** The last continue call failed; the hits and the partial notice are still the old ones. */
  continueError: boolean;
}

export interface MyMessagesSearch {
  subscribe(listener: () => void): () => void;
  getState(): MyMessagesSearchState;
  /** Called on every change of the input. */
  input(raw: string): void;
  /** Called by the clear control, Escape, and the date jump. */
  clear(): void;
  /**
   * Asks the host for the same query again, so a partial timeline read can go further.
   * Only valid while a search is ready and its timeline was partial; the old hits stay until
   * the answer lands, and typing, clearing, Escape or a date jump cancels this call.
   */
  continueSearch(): void;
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
  timelineContinuable: null,
  continued: false,
  countOnlyMonths: [],
  decisionBackfillPending: false,
  continuing: false,
  continueError: false,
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
        timelineContinuable: answer.snapshot.timelineContinuable ?? null,
        continued: false,
        countOnlyMonths: answer.snapshot.countOnlyMonths,
        decisionBackfillPending: answer.snapshot.decisionBackfillPending,
        continuing: false,
        continueError: false,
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
      timelineContinuable: null,
      continued: false,
      countOnlyMonths: [],
      decisionBackfillPending: false,
      continuing: false,
      continueError: false,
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
      timelineContinuable: null,
      continued: false,
      countOnlyMonths: [],
      decisionBackfillPending: false,
      continuing: false,
      continueError: false,
    };
  }

  /**
   * The answer to a continued search is the same query's complete answer; the hits the old
   * list had and this answer lacks are kept. A conversation evicted from the host's timeline
   * cache is read again from its newest page, so a continued answer may hold fewer rows than
   * the list already shown. Identity uses the hit's stable fields: a message is its
   * conversation, instant and full text; a decision is its conversation, instant, number,
   * letter and chosen option.
   *
   * One utterance is one row on the server: a matched decision withdraws its own message
   * (withdrawMessage pairs the two by conversation, instant and text). The merge applies the
   * same rule across the two answers, and the new answer decides the side: an utterance the
   * new answer carries as a decision drops its old message row, and one it carries as a
   * message drops its old decision rows. Several decisions on one utterance (one message
   * answering several questions) all stay.
   *
   * The order is the server's: newest first, then conversation id, decision number, decision
   * before message, and text. The total is at least the number of distinct hits known, and an
   * answer that was itself truncated keeps its count, so continuing never shrinks the count.
   */
  function merged(
    previous: Pick<MyMessagesSearchState, "results" | "total" | "truncated">,
    next: HistorySearchResult,
  ) {
    const known = new Set(next.results.map(hitKey));
    const sides = new Map<string, { message: boolean }>();
    for (const hit of next.results) {
      const key = utteranceKey(hit);
      const side = sides.get(key) ?? { message: false };
      if (hit.kind === "message") side.message = true;
      sides.set(key, side);
    }
    const kept = previous.results.filter(hit => {
      if (known.has(hitKey(hit))) return false;
      const side = sides.get(utteranceKey(hit));
      if (!side) return true;
      // The new answer speaks for this utterance: an old message row is replaced by whatever
      // new side holds, and old decisions go when the new answer shows the message instead.
      if (hit.kind === "message") return false;
      return !side.message;
    });
    const all = [...next.results, ...kept].sort(compareHits);
    const results = all.slice(0, SEARCH_RESULT_LIMIT);
    const total = Math.max(next.total, all.length, previous.truncated ? previous.total : 0);
    return { results, total, truncated: total > results.length };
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
    continueSearch() {
      if (state.status !== "ready" || !state.timelinePartial || state.continuing) return;
      // The button is gone once a continued answer said another search reaches nothing new;
      // a stray press then must not send the same query again.
      if (state.continued && state.timelineContinuable === false) return;
      const query = state.query;
      const previous = state;
      const current = ticket;
      if (!search) {
        emit({ status: "unsupported", ...cleared(query) });
        return;
      }
      emit({ continuing: true, continueError: false });
      void (async () => {
        let answer;
        try {
          answer = await search(query);
        } catch (error) {
          if (current !== ticket) return;
          if (isAccessDeniedError(error)) emit({ status: "denied", ...cleared(query) });
          else emit({ continuing: false, continueError: true });
          return;
        }
        if (current !== ticket) return;
        if (answer.status === "ready") {
          emit({
            status: "ready",
            query,
            ...merged(previous, answer.snapshot),
            unreadableMonths: answer.snapshot.unreadableMonths,
            archiveError: answer.snapshot.archiveError,
            timelinePartial: answer.snapshot.timelinePartial,
            timelinePartialConversations: answer.snapshot.timelinePartialConversations,
            timelineContinuable: answer.snapshot.timelineContinuable ?? null,
            continued: true,
            countOnlyMonths: answer.snapshot.countOnlyMonths,
            decisionBackfillPending: answer.snapshot.decisionBackfillPending,
            continuing: false,
            continueError: false,
          });
          return;
        }
        if (answer.status === "denied") emit({ status: "denied", ...cleared(query) });
        else if (answer.status === "unsupported") emit({ status: "unsupported", ...cleared(query) });
        else emit({ continuing: false, continueError: true });
      })();
    },
    stop() {
      ticket += 1;
      cancelTimer();
      listeners.clear();
    },
  };
}

/** The server's utterance identity without the kind: conversation, instant and full text. */
function utteranceKey(hit: HistorySearchHit): string {
  return `${hit.agentId}\u0000${hit.at}\u0000${hit.text}`;
}

/** A hit's stable identity across two answers: nothing positional, nothing from the snippet. */
function hitKey(hit: HistorySearchHit): string {
  if (hit.kind === "decision" && hit.decision) {
    const decision = hit.decision;
    return `decision\u0000${hit.agentId}\u0000${hit.at}\u0000${decision.question}\u0000${decision.letter}\u0000${decision.optionText ?? ""}`;
  }
  return `message\u0000${hit.agentId}\u0000${hit.at}\u0000${hit.text}`;
}

/** The server's order (compareHits), using only the fields a hit carries. */
function compareHits(left: HistorySearchHit, right: HistorySearchHit): number {
  if (left.at !== right.at) return right.at - left.at;
  if (left.agentId !== right.agentId) return left.agentId < right.agentId ? -1 : 1;
  const leftQuestion = left.kind === "decision" ? left.decision?.question ?? 0 : 0;
  const rightQuestion = right.kind === "decision" ? right.decision?.question ?? 0 : 0;
  if (leftQuestion !== rightQuestion) return leftQuestion - rightQuestion;
  if (left.kind !== right.kind) return left.kind === "decision" ? -1 : 1;
  return left.text < right.text ? -1 : left.text > right.text ? 1 : 0;
}
