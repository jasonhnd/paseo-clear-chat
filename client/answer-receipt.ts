import { useCallback, useSyncExternalStore } from "react";
import type { CardSendState } from "./option-session";
import type { AnswerTurnOutcome } from "../shared/answer-outcome";

/**
 * What happened after the card's answer left.
 *
 * The send lifecycle belongs to `option-session`: a card reaches `sent` only after the
 * undo window has passed and the host accepted the message, with `sentAt` holding the
 * local time the send started. The receipt starts exactly there. Nothing is claimed
 * while the answer is held, and an undone send leaves no receipt.
 *
 * Rules:
 *
 *  1. `sent` - the send is confirmed and no later activity has been observed. The
 *     receipt says "Sent".
 *  2. `picked-up` - the agent either entered `running` after the send or reported a
 *     `lastActivityAt` later than `sentAt`. The receipt says "Picked up at HH:MM" using
 *     the first such moment it saw. An agent that was already running when the answer
 *     left is not picked up by its running state: that run predates the answer, so only
 *     activity newer than `sentAt` counts. The receipt hides ten seconds after this
 *     moment, so a normal answer does not leave a strip above the message box.
 *  3. `quiet` - ten minutes after the send with neither signal. The receipt says "No new
 *     activity for 10 minutes" and offers "Open conversation". It stays until new agent
 *     activity arrives, the reader closes it, or a newer answer card takes the button.
 *     It never claims the agent is stuck: a long tool call is silent for longer than
 *     that.
 *  4. `error` / `closed` - the host reports the agent in that state. The receipt repeats
 *     it and stays until the reader closes it.
 *  5. A recorded pickup stands even if the agent later turns idle; a later error or
 *     closed state is still shown, because it is the agent's current truth.
 *  6. A recorded terminal outcome replaces those observations, including a pickup that
 *     already hid. It describes the turn that followed the send, not why it happened.
 *
 * Cost and lifetime:
 *
 *  - One observation per focused card, fed by the composer pin from the host's pushed
 *    agent status and activity. There is no polling loop of its own.
 *  - One timer for every tracked card, armed for the earliest pending quiet or pickup-hide
 *    deadline. No card starts a timer of its own.
 *  - Dismissal wins over a later outcome. A new send on the same card starts a new receipt.
 *
 * Known limitations:
 *
 *  - Only the terminal summary from the daemon reads the timeline. A turn without a
 *    provable link to the card leaves the existing status and activity rules in place.
 *  - `lastActivityAt` is host time while `sentAt` is client time. A host clock behind the
 *    client can hide a pickup until the next activity; the running transition covers
 *    the common case.
 *  - The terminal outcome is persisted. Otherwise a reload restarts the receipt from
 *    the saved `sentAt`, which can show the quiet note as soon as the pin observes it.
 *  - A receipt dismissed with its close control stays dismissed for that card. It comes
 *    back only when a new answer is sent on the same card or a newer answer card appears.
 *  - "Open conversation" focuses the conversation's composer through the host. A host
 *    that exposes no composer for this agent has no open action from the receipt.
 */

/** Ten minutes without a new signal is the point where the receipt says nothing happened. */
export const ANSWER_RECEIPT_QUIET_MS = 10 * 60 * 1000;

/** A pickup is shown briefly; the receipt must not become permanent chrome. */
export const ANSWER_RECEIPT_PICKUP_MS = 10 * 1000;

export type AnswerReceiptPhase = "sent" | "picked-up" | "quiet" | "error" | "closed" | "outcome";

export interface AnswerReceipt {
  readonly phase: AnswerReceiptPhase;
  /** Local time of the first activity that showed the answer was picked up. */
  readonly pickedUpAt: number | null;
  readonly outcome?: AnswerTurnOutcome;
}

/**
 * The queue's view of a card it has just sent.
 *
 * The phase rules and the one shared timer are the composer receipt's; only the row's
 * lifetime differs. The composer strip goes away when its pickup sentence has had its ten
 * seconds, while the queue keeps the row so the reader can change the answer or open the
 * conversation. `statusVisible` is the only extra fact: it says whether that sentence is
 * still on screen, never whether the row exists.
 */
export interface AnswerQueueReceipt {
  readonly phase: AnswerReceiptPhase;
  readonly pickedUpAt: number | null;
  readonly statusVisible: boolean;
  readonly outcome?: AnswerTurnOutcome;
}

export interface AnswerReceiptObservation {
  agentId: string;
  at: number;
  /** The card's own send state; only a held, sending or sent card is observed. */
  sendState: CardSendState;
  /** The send's start time, the reference every later signal is compared with. */
  sentAt?: number;
  /** The status showing before this send; `running` here predates the answer. */
  baselineStatus?: string | null;
  status: string | null;
  lastActivityAt: number | null;
  outcome?: AnswerTurnOutcome;
}

export interface AnswerReceiptClock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

const systemClock: AnswerReceiptClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

let clock: AnswerReceiptClock = systemClock;

interface ReceiptEntry {
  sentAt: number;
  /** The send was confirmed; only then does the ten-minute deadline mean anything. */
  confirmed: boolean;
  /** The agent's status before the send was confirmed; `running` here predates the answer. */
  baselineStatus: string | null;
  status: string | null;
  lastActivityAt: number | null;
  pickedUpAt: number | null;
  quiet: boolean;
  /** The reader closed the receipt; it stays closed for this card. */
  dismissed: boolean;
  /** The pickup note has had its ten seconds; the strip goes away. */
  hidden: boolean;
  outcome?: AnswerTurnOutcome;
}

const entries = new Map<string, ReceiptEntry>();
/** Cards the Answer queue has sent; they share the phase rules and the one timer. */
const queueEntries = new Map<string, ReceiptEntry>();
const snapshots = new Map<string, AnswerReceipt>();
const queueSnapshots = new Map<string, AnswerQueueReceipt>();
const listeners = new Set<() => void>();
let timer: unknown = null;
let timerAt = Infinity;

const keyOf = (agentId: string, at: number) => `${agentId}\u0000${at}`;

/** `lastActivityAt` is an ISO string on the host snapshot; anything else is no evidence. */
export function lastActivityTime(value: string | null | undefined): number | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Local wall clock, independent of the app language. */
export function formatReceiptTime(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function phaseOf(entry: ReceiptEntry, now: number): AnswerReceiptPhase {
  if (entry.outcome) return "outcome";
  if (entry.status === "error") return "error";
  if (entry.status === "closed") return "closed";
  if (entry.pickedUpAt !== null) return "picked-up";
  if (entry.quiet || now - entry.sentAt >= ANSWER_RECEIPT_QUIET_MS) return "quiet";
  return "sent";
}

/** A closed receipt, or one whose pickup note has had its ten seconds, draws nothing. */
function visibleAt(entry: ReceiptEntry, now: number): boolean {
  if (!entry.confirmed || entry.dismissed) return false;
  if (entry.outcome) return true;
  if (entry.hidden) return false;
  if (entry.pickedUpAt === null) return true;
  if (entry.status === "error" || entry.status === "closed") return true;
  return now < entry.pickedUpAt + ANSWER_RECEIPT_PICKUP_MS;
}

function snapshotFor(key: string): AnswerReceipt | null {
  const entry = entries.get(key);
  if (!entry) return null;
  const now = clock.now();
  if (!visibleAt(entry, now)) return null;
  const phase = phaseOf(entry, now);
  const previous = snapshots.get(key);
  // A stable identity between reads: `useSyncExternalStore` compares by reference.
  if (previous && previous.phase === phase && previous.pickedUpAt === entry.pickedUpAt && previous.outcome === entry.outcome) return previous;
  const next: AnswerReceipt = { phase, pickedUpAt: entry.pickedUpAt, ...(entry.outcome ? { outcome: entry.outcome } : {}) };
  snapshots.set(key, next);
  return next;
}

function clearTimer(): void {
  if (timer === null) return;
  clock.clearTimeout(timer);
  timer = null;
  timerAt = Infinity;
}

function deadlineOf(entry: ReceiptEntry): number | null {
  if (entry.dismissed || entry.hidden || entry.outcome) return null;
  if (entry.status === "error" || entry.status === "closed") return null;
  if (entry.pickedUpAt !== null) return entry.pickedUpAt + ANSWER_RECEIPT_PICKUP_MS;
  if (!entry.confirmed || entry.quiet) return null;
  return entry.sentAt + ANSWER_RECEIPT_QUIET_MS;
}

/** One timer for every card, aimed at the earliest pending quiet or pickup-hide deadline. */
function armTimer(): void {
  let earliest = Infinity;
  for (const entry of [...entries.values(), ...queueEntries.values()]) {
    const deadline = deadlineOf(entry);
    if (deadline !== null && deadline > clock.now() && deadline < earliest) earliest = deadline;
  }
  if (earliest === Infinity) { clearTimer(); return; }
  if (timer !== null && timerAt === earliest) return;
  clearTimer();
  timerAt = earliest;
  timer = clock.setTimeout(onReceiptDeadline, Math.max(0, earliest - clock.now()));
  (timer as { unref?: () => void } | null)?.unref?.();
}

function onReceiptDeadline(): void {
  timer = null;
  timerAt = Infinity;
  const now = clock.now();
  let changed = false;
  for (const entry of [...entries.values(), ...queueEntries.values()]) {
    if (entry.dismissed || entry.hidden || entry.outcome) continue;
    if (entry.status === "error" || entry.status === "closed") continue;
    if (entry.pickedUpAt !== null) {
      if (now >= entry.pickedUpAt + ANSWER_RECEIPT_PICKUP_MS) {
        entry.hidden = true;
        changed = true;
      }
      continue;
    }
    if (!entry.quiet && now >= entry.sentAt + ANSWER_RECEIPT_QUIET_MS) {
      entry.quiet = true;
      changed = true;
    }
  }
  armTimer();
  if (changed) notify();
}

function notify(): void {
  for (const listener of listeners) {
    try { listener(); } catch { /* One subscriber must not block the rest. */ }
  }
}

export function subscribeAnswerReceipt(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Feed one card observation. Called by the composer pin for the focused conversation, so
 * the receipt survives the answer button's removal.
 */
export function observeAnswerReceipt(input: AnswerReceiptObservation): void {
  if (input.sendState !== "holding" && input.sendState !== "sending" && input.sendState !== "sent") return;
  const sentAt = input.sentAt;
  if (sentAt === undefined || !Number.isFinite(sentAt) || !Number.isFinite(input.at)) return;
  const key = keyOf(input.agentId, input.at);
  let entry = entries.get(key);
  let changed = false;
  if (!entry) {
    entry = { sentAt, confirmed: false, baselineStatus: input.status, status: null, lastActivityAt: null, pickedUpAt: null, quiet: false, dismissed: false, hidden: false };
    entries.set(key, entry);
    changed = true;
  }
  if (entry.sentAt !== sentAt) {
    // A second send on the same card starts a new receipt.
    entry.sentAt = sentAt;
    entry.confirmed = false;
    entry.baselineStatus = input.status;
    entry.status = null;
    entry.lastActivityAt = null;
    entry.pickedUpAt = null;
    entry.quiet = false;
    entry.dismissed = false;
    entry.hidden = false;
    entry.outcome = undefined;
    changed = true;
  }
  if (input.sendState !== "sent") {
    // Still held or in flight: this is the state that was showing when Send was pressed.
    if (entry.baselineStatus !== input.status) { entry.baselineStatus = input.status; changed = true; }
    if (entry.status !== input.status) { entry.status = input.status; changed = true; }
    if (entry.lastActivityAt !== input.lastActivityAt) { entry.lastActivityAt = input.lastActivityAt; changed = true; }
    if (changed) { armTimer(); notify(); }
    return;
  }
  if (applySentObservation(entry, input)) changed = true;
  if (changed) { armTimer(); notify(); }
}

/**
 * The sent path shared by the composer receipt and the queue's receipt: status, activity,
 * pickup, quiet and the pickup-hide deadline. One rule set, two stores with different
 * lifetimes.
 */
function applySentObservation(entry: ReceiptEntry, input: AnswerReceiptObservation): boolean {
  let changed = false;
  if (entry.status !== input.status) { entry.status = input.status; changed = true; }
  if (entry.lastActivityAt !== input.lastActivityAt) { entry.lastActivityAt = input.lastActivityAt; changed = true; }
  if (!entry.confirmed) { entry.confirmed = true; changed = true; }
  if (input.outcome && entry.outcome !== input.outcome) { entry.outcome = input.outcome; changed = true; }
  if (entry.outcome) return changed;
  if (entry.pickedUpAt === null) {
    const newer = input.lastActivityAt !== null && input.lastActivityAt > entry.sentAt;
    const startedRunning = input.status === "running" && entry.baselineStatus !== "running";
    if (newer || startedRunning) {
      entry.pickedUpAt = newer ? input.lastActivityAt! : clock.now();
      changed = true;
    }
  }
  if (!entry.quiet && entry.pickedUpAt === null && clock.now() - entry.sentAt >= ANSWER_RECEIPT_QUIET_MS) {
    entry.quiet = true;
    changed = true;
  }
  if (entry.pickedUpAt !== null && entry.status !== "error" && entry.status !== "closed"
    && clock.now() >= entry.pickedUpAt + ANSWER_RECEIPT_PICKUP_MS && !entry.hidden) {
    entry.hidden = true;
    changed = true;
  }
  return changed;
}

/** The store's view of one card, for a caller that is not a React render. */
export function answerReceiptFor(agentId: string, at: number): AnswerReceipt | null {
  return snapshotFor(keyOf(agentId, at));
}

/** The reader closed the receipt: it stays closed for this card and its timer is dropped. */
export function dismissAnswerReceipt(agentId: string, at: number): void {
  const key = keyOf(agentId, at);
  const entry = entries.get(key);
  if (!entry || entry.dismissed) return;
  entry.dismissed = true;
  snapshots.delete(key);
  armTimer();
  notify();
}

/**
 * The Answer queue's view. It keeps the row after the composer strip would have gone, so
 * a pickup only withdraws its sentence (`statusVisible`); the row stays until the queue
 * leaves or a newer answer pushes it out of the five-row block.
 */
function queueSnapshotFor(key: string): AnswerQueueReceipt | null {
  const entry = queueEntries.get(key);
  if (!entry || !entry.confirmed) return null;
  const now = clock.now();
  const phase = phaseOf(entry, now);
  const statusVisible = phase === "picked-up"
    ? entry.pickedUpAt !== null && now < entry.pickedUpAt + ANSWER_RECEIPT_PICKUP_MS
    : true;
  const previous = queueSnapshots.get(key);
  if (previous && previous.phase === phase && previous.pickedUpAt === entry.pickedUpAt
    && previous.statusVisible === statusVisible && previous.outcome === entry.outcome) return previous;
  const next: AnswerQueueReceipt = { phase, pickedUpAt: entry.pickedUpAt, statusVisible,
    ...(entry.outcome ? { outcome: entry.outcome } : {}) };
  queueSnapshots.set(key, next);
  return next;
}

/**
 * Feed one card the queue has sent. The queue reads status and activity from its rows;
 * the phase and timer rules are the composer receipt's.
 */
export function observeQueueAnswerReceipt(input: AnswerReceiptObservation): void {
  if (input.sendState !== "sent") return;
  const sentAt = input.sentAt;
  if (sentAt === undefined || !Number.isFinite(sentAt) || !Number.isFinite(input.at)) return;
  const key = keyOf(input.agentId, input.at);
  let entry = queueEntries.get(key);
  let changed = false;
  if (!entry) {
    entry = { sentAt, confirmed: false, baselineStatus: queueBaseline(key, input), status: null, lastActivityAt: null, pickedUpAt: null, quiet: false, dismissed: false, hidden: false };
    queueEntries.set(key, entry);
    changed = true;
  }
  if (entry.sentAt !== sentAt) {
    // A second send on the same card starts a new receipt.
    entry.sentAt = sentAt;
    entry.confirmed = false;
    entry.baselineStatus = queueBaseline(key, input);
    entry.status = null;
    entry.lastActivityAt = null;
    entry.pickedUpAt = null;
    entry.quiet = false;
    entry.dismissed = false;
    entry.hidden = false;
    entry.outcome = undefined;
    changed = true;
  }
  if (applySentObservation(entry, input)) changed = true;
  if (changed) { armTimer(); notify(); }
}

/**
 * The status that was showing before this send.
 *
 * The queue's row is only created when the card retires, about a second and a half after
 * Send; an agent that starts working inside that window would look like it had been
 * running before the answer. The card also feeds the composer receipt while it is open,
 * so that record already holds the status from before the send was confirmed. Use it when
 * it belongs to this same send, and take the observation's own status otherwise.
 */
function queueBaseline(key: string, input: AnswerReceiptObservation): string | null {
  if (input.baselineStatus !== undefined) return input.baselineStatus;
  const prior = entries.get(key);
  return prior && prior.sentAt === input.sentAt ? prior.baselineStatus : input.status;
}

/** The queue's view of one sent card, or null before the send is known to be confirmed. */
export function answerQueueReceiptFor(agentId: string, at: number): AnswerQueueReceipt | null {
  return queueSnapshotFor(keyOf(agentId, at));
}

/**
 * Keep only the cards still in the block. A row pushed out of the five stops being
 * observed: its quiet deadline no longer arms the shared timer or notifies anyone.
 */
export function retainQueueAnswerReceipts(keys: readonly { agentId: string; at: number }[]): void {
  if (queueEntries.size === 0) return;
  const keep = new Set(keys.map(item => keyOf(item.agentId, item.at)));
  let changed = false;
  for (const key of [...queueEntries.keys()]) {
    if (keep.has(key)) continue;
    queueEntries.delete(key);
    queueSnapshots.delete(key);
    changed = true;
  }
  if (!changed) return;
  armTimer();
  notify();
}

/** The queue left: its rows are gone, so their observations and timer stop too. */
export function forgetQueueAnswerReceipts(): void {
  if (queueEntries.size === 0) return;
  queueEntries.clear();
  queueSnapshots.clear();
  armTimer();
  notify();
}

export function useAnswerQueueReceipt(agentId: string, at: number): AnswerQueueReceipt | null {
  const read = useCallback(() => queueSnapshotFor(keyOf(agentId, at)), [agentId, at]);
  return useSyncExternalStore(subscribeAnswerReceipt, read, read);
}

export function useAnswerReceipt(agentId: string, at: number): AnswerReceipt | null {
  const read = useCallback(() => snapshotFor(keyOf(agentId, at)), [agentId, at]);
  return useSyncExternalStore(subscribeAnswerReceipt, read, read);
}

/** Test-only: how many cards are tracked. */
export function __answerReceiptTrackingCount(): number {
  return entries.size;
}

/** Test-only: how many queue-sent cards the recent block is observing. */
export function __queueAnswerReceiptTrackingCount(): number {
  return queueEntries.size;
}

/** Test-only: at most one shared timer exists, whatever the number of cards. */
export function __answerReceiptTimerCount(): number {
  return timer === null ? 0 : 1;
}

/** Test-only: swap the clock, and drop every entry so cases cannot leak into each other. */
export function __setAnswerReceiptClockForTests(next: AnswerReceiptClock | null): void {
  clearTimer();
  entries.clear();
  queueEntries.clear();
  snapshots.clear();
  queueSnapshots.clear();
  clock = next ?? systemClock;
}
