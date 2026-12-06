import type { Translate } from "./translation";

/**
 * How long an answer card has waited for an answer, measured from the reply that
 * asked the questions. The reply timestamp is the only clock the card owns; a
 * card whose timestamp is not a finite number shows no wait at all rather than
 * guessing one.
 */
export const WAIT_LONG_MS = 30 * 60_000;

export type WaitAge =
  | { unit: "lessThanMinute" }
  | { unit: "minutes"; value: number }
  | { unit: "hours"; value: number }
  | { unit: "days"; value: number };

export function waitAge(at: number, now = Date.now()): WaitAge | null {
  // A zero or negative timestamp is not a reply time the card can stand behind.
  if (!Number.isFinite(at) || at <= 0 || !Number.isFinite(now)) return null;
  const elapsed = Math.max(0, now - at);
  if (elapsed < 60_000) return { unit: "lessThanMinute" };
  if (elapsed < 3_600_000) return { unit: "minutes", value: Math.floor(elapsed / 60_000) };
  if (elapsed < 86_400_000) return { unit: "hours", value: Math.floor(elapsed / 3_600_000) };
  return { unit: "days", value: Math.floor(elapsed / 86_400_000) };
}

/** The waiting lists share the same age calculation, with shorter labels in the queue. */
export function formatWaitText(t: Translate, at: number, now: number, compact = false): string | null {
  const age = waitAge(at, now);
  if (!age) return null;
  if (age.unit === "lessThanMinute") return t(compact ? "answerQueue.waitLessThanMinute" : "answerCard.waitedLessThanMinute");
  if (age.unit === "minutes") return t(compact ? "answerQueue.waitMinutes" : "answerCard.waitedMinutes", { minutes: age.value });
  if (age.unit === "hours") return t(compact ? "answerQueue.waitHours" : "answerCard.waitedHours", { hours: age.value });
  return t(compact ? "answerQueue.waitDays" : "answerCard.waitedDays", { days: age.value });
}

/** True once the card has waited 30 minutes or longer. */
export function waitIsLong(at: number, now = Date.now()): boolean {
  if (!Number.isFinite(at) || at <= 0 || !Number.isFinite(now)) return false;
  return now - at >= WAIT_LONG_MS;
}

/**
 * A stable value for the pill controller's change check: the wait is republished
 * when the unit or its count changes, not on every minute tick of the clock.
 */
export function waitBucket(at: number, now = Date.now()): string | null {
  const age = waitAge(at, now);
  if (!age) return null;
  return age.unit === "lessThanMinute" ? "lessThanMinute" : `${age.unit}:${age.value}`;
}
