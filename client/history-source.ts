import {
  historyDayRpc,
  historyDaysRpc,
  type HistoryDayResult,
  type HistoryDaysResult,
} from "../shared/history-rpc";
import {
  historyUnansweredRpc,
  type UnansweredQuestionsInput,
  type UnansweredQuestionsResult,
} from "../shared/unanswered-questions";
import {
  historySearchRpc,
  type HistorySearchResult,
} from "../shared/history-search";
import { decisionExclusionsSetRpc } from "../shared/decision-exclusions";
import { isAccessDeniedError } from "../shared/access-denied";
import { noteAccessDenied, noteAccessRestored } from "./access-denied-state";
import type { ProjectlessReportAgent } from "../shared/projectless-report";

/**
 * The client's side of the history RPCs.
 *
 * A surface wires the two `useRpc` results in and gets states back, never exceptions:
 *
 *     const days = useRpc(historyDaysRpc);
 *     const day = useRpc(historyDayRpc);
 *     const search = useRpc(historySearchRpc);
 *     const source = createHistorySource({ days, day, search });
 *
 * `unsupported` means this host cannot answer at all: there is no call to make (no RPC
 * surface, or one of the two calendar methods is missing) or the failure carries an explicit
 * unknown-method code. `error` means the call ran and failed, or the answer did not match the
 * contract. Both let the calendar fall back to the timeline path without a broken screen.
 *
 * The source asks for both calls or neither: a host that offers only one method would
 * otherwise show a calendar whose day view silently disagrees with its counts.
 */

export type HistoryStatus<Snapshot> =
  | { status: "ready"; snapshot: Snapshot }
  | { status: "unsupported" }
  /** The host refused the call for lack of permission; the caller can explain why. */
  | { status: "denied" }
  | { status: "error" };

export type HistoryDaysState = HistoryStatus<HistoryDaysResult>;
export type HistoryDayState = HistoryStatus<HistoryDayResult>;
export type HistorySearchState = HistoryStatus<HistorySearchResult>;
export type HistoryUnansweredState = HistoryStatus<UnansweredQuestionsResult>;

/** The RPC calls, as `useRpc(contract)` returns them. */
export interface HistoryCalls {
  days?: (input: { timeZone: string }) => Promise<unknown>;
  day?: (input: { day: string; timeZone: string }) => Promise<unknown>;
  search?: (input: { query: string; timeZone: string }) => Promise<unknown>;
  unanswered?: (input: UnansweredQuestionsInput) => Promise<unknown>;
  /** `decisions.exclusions.set`: exclude one recorded decision, or put it back. */
  exclusions?: (input: { key: string; excluded: boolean }) => Promise<unknown>;
  /**
   * The project-less agents the app connection sees (`client/projectless-report.ts`). Called
   * before each history read and attached as `projectlessAgents`; `undefined` (an older host,
   * an unreadable directory) means the field is left out and the call is exactly as before.
   */
  projectless?: () => Promise<readonly ProjectlessReportAgent[] | undefined>;
}

export interface HistorySource {
  /** Both calendar calls exist on this client; false means the surface is unsupported. */
  readonly available: boolean;
  /** The search method exists as well; false means the screen hides the search box. */
  readonly searchAvailable: boolean;
  /** The unanswered-questions method exists; false means the block stays hidden. */
  readonly unansweredAvailable: boolean;
  /** The exclusion method exists; false means the day card offers no "not a decision". */
  readonly exclusionsAvailable: boolean;
  /** The zone sent with every call; the daemon falls back to its own clock if unknown. */
  readonly timeZone: string;
  days(): Promise<HistoryDaysState>;
  day(day: string): Promise<HistoryDayState>;
  search(query: string): Promise<HistorySearchState>;
  unanswered(input?: UnansweredQuestionsInput): Promise<HistoryUnansweredState>;
  /**
   * Exclude one recorded decision, or put it back. True means the table now holds the requested
   * state; false is any failure (no method, a rejected call, a damaged table, a refused record).
   */
  setExclusion(key: string, excluded: boolean): Promise<boolean>;
}

export function createHistorySource(
  calls: HistoryCalls | null | undefined,
  timeZone: string = defaultTimeZone(),
): HistorySource {
  const zone = timeZone.trim() || defaultTimeZone();
  // Both or neither: one missing method makes the whole surface unsupported.
  const both = typeof calls?.days === "function" && typeof calls?.day === "function";
  const invokeDays = both ? calls?.days : undefined;
  const invokeDay = both ? calls?.day : undefined;
  // Search is additive, but only makes sense when the calendar exists: the box lives on the
  // calendar page. An older daemon without the method leaves the page as it was.
  const invokeSearch = both && typeof calls?.search === "function" ? calls.search : undefined;
  // The unanswered block is the same kind of addition: hidden when the method is absent.
  const invokeUnanswered = both && typeof calls?.unanswered === "function" ? calls.unanswered : undefined;
  // "Not a decision" is a write, and only meaningful on a host that also reads the calendar.
  const invokeExclusions = both && typeof calls?.exclusions === "function" ? calls.exclusions : undefined;
  const reporter = typeof calls?.projectless === "function" ? calls.projectless : null;
  /** Attach the current project-less report unless the caller already supplied one. */
  function withReport<T extends object>(input: T): T | Promise<T> {
    if (!reporter) return input;
    if ("projectlessAgents" in (input as Record<string, unknown>)) return input;
    return reporter().then(
      report => report === undefined ? input : { ...input, projectlessAgents: report } as T,
      () => input,
    );
  }
  /** No reporter keeps the exact synchronous call path every existing surface had. */
  function read<Snapshot, T extends object>(
    invoke: ((input: never) => Promise<unknown>) | undefined,
    schema: ParsedSchema<Snapshot>,
    input: T,
  ): Promise<HistoryStatus<Snapshot>> {
    const attached = withReport(input);
    return attached instanceof Promise
      ? attached.then(value => request(invoke, schema, value))
      : request(invoke, schema, attached);
  }
  return {
    available: both,
    searchAvailable: invokeSearch !== undefined,
    unansweredAvailable: invokeUnanswered !== undefined,
    exclusionsAvailable: invokeExclusions !== undefined,
    timeZone: zone,
    days() {
      return read(invokeDays, historyDaysRpc.output, { timeZone: zone });
    },
    day(day) {
      return read(invokeDay, historyDayRpc.output, { day, timeZone: zone });
    },
    search(query) {
      return read(invokeSearch, historySearchRpc.output, { query, timeZone: zone });
    },
    unanswered(input = {}) {
      return read(invokeUnanswered, historyUnansweredRpc.output, input);
    },
    /**
     * The write behind "not a decision". True means this call proved the new state: the server
     * read the table and reported a change. False is any answer that does not prove it — no
     * method, a rejected call, a shape this client cannot read, `cacheError` (the table could
     * not be read; on a damaged table the server refuses and leaves the file alone), a refused
     * record, or a no-op that only claims the state already held. A no-op cannot be checked
     * from here, and treating it as done is what once made a restore over a damaged table look
     * finished while every earlier exclusion silently re-entered the counts. The card keeps the
     * row and offers a retry on false.
     */
    async setExclusion(key, excluded) {
      if (typeof invokeExclusions !== "function") return false;
      try {
        const value = await invokeExclusions({ key, excluded });
        const parsed = decisionExclusionsSetRpc.output.safeParse(value);
        if (!parsed.success) return false;
        return parsed.data.cacheError !== true
          && parsed.data.reason === undefined
          && parsed.data.changed === true
          && parsed.data.excluded === excluded;
      } catch {
        return false;
      }
    },
  };
}

/** The reader's zone as this device spells it, with a safe fallback for old engines. */
export function defaultTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone && zone.trim() ? zone : "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * Codes that mean "this host has no such method". Paseo surfaces a failed RPC as a
 * `DaemonRpcError` whose `code` comes from the `rpc_error` payload. The older hosts this
 * plugin used to support (0.16 and 0.17) have no dedicated code: an unregistered plugin
 * method is reported as `handler_error`, the same code as any failed call, so on those
 * hosts a missing method shows as `error`, never `unsupported`. `unsupported` is therefore
 * reached only when the client has no call to make; the codes below are for a host that
 * adds an explicit one.
 * Reading the code (never the message) keeps an ordinary read failure from being mistaken
 * for an old host.
 */
const UNKNOWN_METHOD_CODES = new Set([
  "METHOD_NOT_FOUND",
  "PLUGIN_RPC_METHOD_NOT_FOUND",
  "UNKNOWN_METHOD",
  "UNSUPPORTED_METHOD",
]);

export function isUnsupportedMethod(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && UNKNOWN_METHOD_CODES.has(code);
}

interface ParsedSchema<Snapshot> {
  safeParse(value: unknown): { success: true; data: Snapshot } | { success: false };
}

async function request<Snapshot>(
  invoke: ((input: never) => Promise<unknown>) | undefined,
  schema: ParsedSchema<Snapshot>,
  input: unknown,
): Promise<HistoryStatus<Snapshot>> {
  if (typeof invoke !== "function") return { status: "unsupported" };
  let value: unknown;
  try {
    value = await invoke(input as never);
    noteAccessRestored("history");
  } catch (error) {
    if (isAccessDeniedError(error)) {
      noteAccessDenied("history");
      return { status: "denied" };
    }
    return isUnsupportedMethod(error) ? { status: "unsupported" } : { status: "error" };
  }
  const parsed = schema.safeParse(value);
  return parsed.success ? { status: "ready", snapshot: parsed.data } : { status: "error" };
}
