import type { HistoryDecision } from "../shared/history-rpc";
import { weekDaysOf } from "../shared/decision-week";
import type { HistoryDayState } from "./history-source";

/**
 * Reading one week of decisions.
 *
 * The week view asks the same `history.day` method the calendar's day list already uses,
 * once per day, instead of adding a range RPC. Only days up to the reader's today are
 * asked for: a later day in the current week cannot hold a decision.
 *
 * The answer says what it could not read instead of presenting it as an empty week:
 * - `unavailable` means the host has no day method at all (an old host);
 * - `failedDays` are days whose read failed;
 * - `unknownDays` are days an older host answered without a `decisions` field.
 * Only `complete` is a week the screen may call empty. Days the host answered with a
 * decision list contribute their rows; a failed or unknown day contributes nothing.
 */

export interface DecisionWeekDay {
  day: string;
  decisions: readonly HistoryDecision[];
}

export interface DecisionWeekLoad {
  weekStart: string;
  days: readonly DecisionWeekDay[];
  failedDays: readonly string[];
  unknownDays: readonly string[];
  unavailable: boolean;
  denied: boolean;
  complete: boolean;
}

export interface DecisionWeekHistory {
  day(day: string): Promise<HistoryDayState>;
}

export async function loadDecisionWeek(
  history: DecisionWeekHistory,
  weekStart: string,
  today: string,
): Promise<DecisionWeekLoad> {
  const wanted = weekDaysOf(weekStart).filter(day => day <= today);
  const answers = await Promise.all(wanted.map(async day => {
    try {
      return { day, state: await history.day(day) };
    } catch {
      return { day, state: { status: "error" } as HistoryDayState };
    }
  }));
  const days: DecisionWeekDay[] = [];
  const failedDays: string[] = [];
  const unknownDays: string[] = [];
  let unavailable = false;
  let denied = false;
  for (const { day, state } of answers) {
    if (state.status === "denied") {
      denied = true;
      continue;
    }
    if (state.status === "unsupported") {
      unavailable = true;
      continue;
    }
    if (state.status === "error") {
      failedDays.push(day);
      continue;
    }
    if (state.snapshot.decisions === undefined) {
      unknownDays.push(day);
      continue;
    }
    days.push({ day, decisions: state.snapshot.decisions });
  }
  return {
    weekStart,
    days,
    failedDays,
    unknownDays,
    unavailable,
    denied,
    complete: !denied && !unavailable && failedDays.length === 0 && unknownDays.length === 0,
  };
}
