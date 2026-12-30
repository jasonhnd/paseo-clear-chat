import { useCallback, useSyncExternalStore } from "react";
import { getPaseoClient } from "@getpaseo/plugin/client";
import type { PaseoAgentTimelineEvent, PaseoApi } from "@getpaseo/client";
import { isHostAssistantNotice, isSystemEnvelope } from "../shared/envelope";
import { classifyUserMessage, isEmptyMessageText } from "../shared/user-message-kind";
import { attachTurnTps, buildTurnContextScan, clearCardContexts, clearLiveUserMessage, clearTurnTpsMissing, contextEntryFromTimeline, hasLiveUserMessage, hasTurnTpsReading, invalidateLatestTurn, latestTurnTpsForScan, noteAssistantMessageTimes, noteLiveUserMessage, noteTurnTpsMissing, publishCardContexts, removeTurnTps, withdrawTurnTpsMissingOnStart } from "./answer-context";
import { computeTurnTps } from "./turn-tps";
import { reportsCumulativeUsage } from "../shared/turn-tps";
import { turnLedgerRpc } from "../shared/turn-ledger";
import { isAccessDeniedError } from "../shared/access-denied";
import { noteAccessDenied, noteAccessRestored } from "./access-denied-state";
import { readBackwardPages } from "../shared/timeline-pages";
import {
  hasNewerAnswerCard,
  isCurrentAnswerReply,
  latestAssistantReplyAt,
  listOptionSessions,
  noteTimelineWindow,
  publishAssistantReply,
  publishUserMessage,
  subscribeOptionSession,
  type OptionSession,
} from "./option-session";

/**
 * Feeds answer-card state from an agent's timeline.
 *
 * A committed projected row is published with its timestamp and text, including
 * a blank assistant row: the old renderer published that text, and the row's
 * time keeps a later user message from answering the previous card. A row whose
 * turn is still the agent's active turn is withheld. The active turn is read
 * again on every reload, so a missed end event cannot hide the finished reply.
 * System envelopes are not the model's words and are not published.
 *
 * Subscription state and what each state may do:
 *
 * | state            | events                                   | reads                         | retries                    | publish / confirm |
 * |------------------|------------------------------------------|-------------------------------|----------------------------|-------------------|
 * | not ready        | control events handled on arrival; data  | none; a ready subscription    | readiness rejection backs   | never             |
 * | (starting /      | events buffered for the current          | reads its baseline after the  | off into a new subscription |                   |
 * |  resubscribing)  | subscription and data generation         | generation it started under   |                            |                   |
 * | ready            | all events handled on arrival            | each read is bound to the     | read failure backs off      | only while the    |
 * |                  |                                          | subscription + generation     | on the same binding         | binding is current|
 * |                  |                                          | that enqueued it              |                            |                   |
 * | failed (error)   | data events dropped, `accepting` false;  | none; in-flight and queued    | resubscribe only            | onSync(false) once|
 * |                  | the next subscription starts unready     | reads are void                |                            |                   |
 * | generation bump  | replacement / rewind / restore voids     | fresh read under the new      | old-generation retries give | new generation    |
 * |                  | older buffered data events               | generation when ready         | up                         | only              |
 * | stopped          | every later callback ignored             | void                          | timers cancelled           | never             |
 *
 * Rule: control events (replacement, rewind, subscription_restored, error) govern
 * the subscription itself and are handled the moment they arrive, even while the
 * first read is still pending. Data events are buffered only until the current
 * subscription is ready. A read may publish only while the subscription id and
 * data generation it was enqueued under are still current; it never samples a
 * newer generation after a retry or a place in the queue.
 */

const READ_RETRY_DELAYS_MS = [10, 20, 40];
// One summary object per agent while the card's identity does not change (see below).
const cardSnapshots = new Map<string, AnswerCardSummary | null>();
// Feeds that share one agent: one surface stopping must not clear another surface's context.
const liveFeeds = new Map<string, number>();
const RESUBSCRIBE_DELAYS_MS = [10, 20, 40];
// A read that started before a replacement, a restore, a rewind, an error or a new
// subscription cannot publish or confirm anything: the timeline it sampled is no longer
// the one live.
const VOID = Symbol("void");
// One invalidation counter per agent, shared by every feed and by the one-off press read:
// when the timeline is replaced, rewound or lost while a read is in flight, that page
// cannot prove what the live timeline holds, whichever surface started the read.
const agentGenerations = new Map<string, number>();

function noteAgentTimelineInvalidation(agentId: string): void {
  agentGenerations.set(agentId, (agentGenerations.get(agentId) ?? 0) + 1);
}

export function agentTimelineGeneration(agentId: string): number {
  return agentGenerations.get(agentId) ?? 0;
}

type TurnLedgerReply = { turns: readonly { turnId: string; tokens: number; durationMs: number }[] };
export type TurnLedgerRpc = (
  contract: typeof turnLedgerRpc,
  input: { agentId: string; waitTurnId?: string },
) => Promise<TurnLedgerReply>;

let sharedTurnLedgerRpc: TurnLedgerRpc | null = null;

/** The plugin client's RPC caller, wired once by the client entry for every feed. */
export function setTurnLedgerRpc(rpc: TurnLedgerRpc | null): void {
  sharedTurnLedgerRpc = rpc;
}

type AgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;
type TimelinePage = Awaited<ReturnType<AgentHandle["timeline"]["refetch"]>>;
type TimelineEntry = TimelinePage["entries"][number];
type Unsubscribe = ReturnType<AgentHandle["timeline"]["subscribe"]>;
type ReadBinding = { subscription: number; epoch: number };

interface PendingTurnEnd {
  completed: boolean;
  usageTokens: number | null;
  /** True when the completion repeated the previous turn's four usage fields (a resend). */
  usageNotReported: boolean;
  turnDurationMs: number | null;
  endAt: number | null;
  // Whether this turn's start instant came from a live `turn_started` event. A snapshot
  // that arrives after the end may supply a missing start only when no event did.
  startFromEvent: boolean;
  provider: string | null;
  turnId: string | null;
  /** Stamp of this turn's end event; a read requested before it may not settle it. */
  endStamp: number;
  /** True once a later turn start or end has arrived after this turn. */
  superseded: boolean;
}
const MAX_PENDING_TURN_ENDS = 8;

/** The four per-turn usage fields compared when a completion may resent stale usage. */
interface TurnUsageFields {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  totalCostUsd: number | null;
}

function usageField(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The compared fields of a usage object, or null when it carries none of them. */
function turnUsageFields(usage: unknown): TurnUsageFields | null {
  if (!usage || typeof usage !== "object") return null;
  const raw = usage as Record<string, unknown>;
  const fields: TurnUsageFields = {
    inputTokens: usageField(raw.inputTokens),
    outputTokens: usageField(raw.outputTokens),
    cachedInputTokens: usageField(raw.cachedInputTokens),
    totalCostUsd: usageField(raw.totalCostUsd),
  };
  if (fields.inputTokens === null && fields.outputTokens === null
    && fields.cachedInputTokens === null && fields.totalCostUsd === null) return null;
  return fields;
}

/** Missing equals only missing; context-window fields are never compared. */
function sameTurnUsage(a: TurnUsageFields, b: TurnUsageFields): boolean {
  return a.inputTokens === b.inputTokens
    && a.outputTokens === b.outputTokens
    && a.cachedInputTokens === b.cachedInputTokens
    && a.totalCostUsd === b.totalCostUsd;
}

export interface AnswerCardSummary {
  agentId: string;
  at: number;
  questionCount: number;
  answeredCount: number;
  hostQueue?: OptionSession["hostQueue"];
}

export interface AnswerFeed {
  ready: Promise<void>;
  stop(): void;
  currentCard(): AnswerCardSummary | null;
}

function warnFeed(message: string, error: unknown): void {
  console.warn(`Clear Chat answer feed ${message}`, error);
}

function answeredCount(session: OptionSession): number {
  const total = session.set.questions.length;
  let answered = 0;
  for (let i = 0; i < total; i += 1) {
    if (session.choices[i] !== undefined || session.customConfirmed[i] !== undefined) answered += 1;
  }
  return answered;
}

/** Latest finished, recognized, unanswered card. Dismissed cards are already gone. */
export function currentAnswerCard(agentId: string): AnswerCardSummary | null {
  let best: OptionSession | null = null;
  for (const session of listOptionSessions(agentId)) {
    if (session.dismissed || session.superseded) continue;
    if (session.postSend && session.sendState !== "queued") continue;
    // A card with a valid draft that an ordinary follow-up message pushed into the
    // waiting state is read-only until the reader continues it, but it must stay
    // reachable: the composer button is the only way back to the card. A card that a
    // newer answer card replaced is ended and stays off the button.
    if (session.readOnly && !(session.followupStatus === "waiting" && !hasNewerAnswerCard(agentId, session.at))) continue;
    // A card behind a newer card or after the reader has spoken is not current. Resumed
    // cards and queued answers keep their own reachability rules.
    if (!session.readOnly && !session.resumed && session.sendState !== "queued" && !isCurrentAnswerReply(agentId, session.at)) continue;
    // Keep a queued answer reachable for withdrawal even if another reply arrives.
    if (!best || (session.hostQueue && !best.hostQueue)
      || (!!session.hostQueue === !!best.hostQueue && session.at > best.at)) best = session;
  }
  const next = best ? { agentId, at: best.at, questionCount: best.set.questions.length, answeredCount: answeredCount(best),
    ...(best.hostQueue ? { hostQueue: best.hostQueue } : {}) } : null;
  // `useCurrentAnswerCard` hands this straight to `useSyncExternalStore`, which re-reads it
  // after every commit and compares by identity: a fresh object each read re-renders until
  // React throws error #185. The same card keeps the same summary object.
  const cached = cardSnapshots.get(agentId) ?? null;
  if (cached && next && cached.at === next.at && cached.questionCount === next.questionCount && cached.answeredCount === next.answeredCount && cached.hostQueue === next.hostQueue) return cached;
  if (!cached && !next) return null;
  cardSnapshots.set(agentId, next);
  return next;
}

export function useCurrentAnswerCard(agentId: string): AnswerCardSummary | null {
  const read = useCallback(() => currentAnswerCard(agentId), [agentId]);
  return useSyncExternalStore(subscribeOptionSession, read, read);
}

function publishEntries(agentId: string, entries: readonly TimelineEntry[], streamingTurnId: string | null, epoch?: string): void {
  const ordered = [...entries].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp) || a.seqStart - b.seqStart);
  // Publish the context first, so a card that appears on this pass already has its lines.
  const scan = buildTurnContextScan(ordered.map(contextEntryFromTimeline), streamingTurnId);
  publishCardContexts(agentId, scan.contexts, scan.latest);
  const assistantTimes: { messageId: string; at: number }[] = [];
  for (const entry of ordered) {
    const at = Date.parse(entry.timestamp);
    const item = entry.item;
    if (item.type === "user_message") {
      if (!isSystemEnvelope(item.text)) {
        const messageId = typeof item.clientMessageId === "string" && item.clientMessageId ? item.clientMessageId
          : typeof item.messageId === "string" && item.messageId ? item.messageId : undefined;
        publishUserMessage(agentId, at, item.text, { seq: entry.seqStart, epoch, ...(messageId ? { messageId } : {}) });
      }
    } else if (item.type === "assistant_message") {
      // The DOM row carries this message id; bridging it to the reply instant lets the web
      // reply line find its own reading (or none, while the turn is still running).
      if (typeof item.messageId === "string" && item.messageId) assistantTimes.push({ messageId: item.messageId, at });
      if (streamingTurnId && entry.turnId === streamingTurnId) continue;
      if (isHostAssistantNotice(item.text)) continue;
      publishAssistantReply(agentId, { at, text: item.text });
    }
  }
  if (assistantTimes.length) noteAssistantMessageTimes(agentId, assistantTimes);
}

// A bounded host page (200 rows / 512 KiB since Paseo 0.23.0) need not hold the newest
// turn from its start; the non-full read walks back to its turn boundary within these
// limits. An ordinary conversation still reads one page.
const LAST_TURN_MAX_PAGES = 12;
const LAST_TURN_PAGE_BUDGET_MS = 3_000;

/** The newest tagged turn id on a page, or null when the host tagged no turn. */
function newestTurnId(entries: readonly TimelineEntry[]): string | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const turnId = entries[index]!.turnId;
    if (typeof turnId === "string" && turnId.length > 0) return turnId;
  }
  return null;
}

async function readPages(handle: AgentHandle, full: boolean): Promise<{ entries: TimelineEntry[]; epoch?: string; maxSeq?: number }> {
  const firstPage = await handle.timeline.refetch({
    direction: "tail",
    projection: "projected",
    ...(full ? {} : { wholeTurns: true }),
  });
  const epoch = firstPage.epoch;
  const maxSeq = firstPage.window?.maxSeq;
  // `hasNewer` on the tail page means the host knows of rows this page omitted, so its
  // newest reply is not proof of the conversation's newest reply. Older pages may carry
  // the flag by construction; only the first (tail) page is judged by it.
  if (firstPage.error || firstPage.gap || firstPage.staleCursor || firstPage.hasNewer) {
    throw new Error(firstPage.error || "Timeline page is incomplete");
  }
  if (!full) {
    const tailTurnId = newestTurnId(firstPage.entries);
    if (!tailTurnId) return { entries: [...firstPage.entries], epoch, maxSeq };
    const read = await readBackwardPages({
      first: firstPage,
      before: cursor => handle.timeline.refetch({ direction: "before", cursor, projection: "projected" }),
      maxPages: LAST_TURN_MAX_PAGES,
      deadline: Date.now() + LAST_TURN_PAGE_BUDGET_MS,
      enough: entries => entries.some(entry =>
        typeof entry.turnId === "string" && entry.turnId.length > 0 && entry.turnId !== tailTurnId),
    });
    if (read.stop === "invalid") throw new Error("Timeline page is incomplete");
    return { entries: read.entries, epoch, maxSeq };
  }
  const collected: TimelineEntry[] = [...firstPage.entries];
  const seen = new Set<string>();
  let page = firstPage;
  for (;;) {
    if (!page.hasOlder || !page.startCursor) break;
    const cursor = page.startCursor;
    const key = `${cursor.epoch}:${cursor.seq}`;
    if (seen.has(key)) break;
    seen.add(key);
    page = await handle.timeline.refetch({ direction: "before", cursor, projection: "projected" });
    if (page.error || page.gap || page.staleCursor) throw new Error(page.error || "Timeline page is incomplete");
    collected.unshift(...page.entries);
  }
  return { entries: collected, epoch, maxSeq };
}

/** Newest finished assistant reply in this page set; null when the page names none. */
function latestAssistantEntryAt(entries: readonly TimelineEntry[], streamingTurnId: string | null): number | null {
  let latest: number | null = null;
  for (const entry of entries) {
    if (entry.item.type !== "assistant_message") continue;
    if (streamingTurnId && entry.turnId === streamingTurnId) continue;
    if (isHostAssistantNotice(entry.item.text)) continue;
    const at = Date.parse(entry.timestamp);
    if (Number.isFinite(at) && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

/**
 * Newest formal assistant reply belonging to one turn id, with the same assistant-row
 * rules as `latestAssistantEntryAt`: host notice rows are skipped and a still-streaming
 * turn is not attached yet.
 */
function latestAssistantEntryAtForTurn(
  entries: readonly TimelineEntry[], turnId: string, streamingTurnId: string | null,
): number | null {
  let latest: number | null = null;
  for (const entry of entries) {
    if (entry.item.type !== "assistant_message") continue;
    if (entry.turnId !== turnId) continue;
    if (streamingTurnId && entry.turnId === streamingTurnId) continue;
    if (isHostAssistantNotice(entry.item.text)) continue;
    const at = Date.parse(entry.timestamp);
    if (Number.isFinite(at) && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

/** Turn row types a page can hold; plugin rows and other foreign rows never move a turn. */
const OFFLINE_TURN_ROW_TYPES = new Set(["user_message", "assistant_message", "reasoning", "tool_call", "provider_switch"]);
/** Rows that answer a turn: an assistant reply, a host error notice, a tool call or reasoning. */
const OFFLINE_RESPONSE_ROW_TYPES = new Set(["assistant_message", "reasoning", "tool_call"]);

interface OfflineTurnGap {
  turnId: string | null;
  endedAt: number;
  /** True when the newer turn shows only user messages and no response row at all. */
  unanswered: boolean;
}

/**
 * A newer turn after the newest saved reading's reply row. The reply row must still exist
 * on the page with the same instant (a host replay that rewrote row times gives no proof,
 * so nothing changes). After that row there must be a user message or an assistant reply
 * row starting a different turn: plugin rows, system envelopes and host notices do not
 * count as the first row of a newer turn, and tool or reasoning rows after the reading row
 * inside its own turn do not start a newer turn. A later row that carries the same known
 * turn id as the reading row is still that same turn. When neither row carries a turn id,
 * only a human user message starts a newer turn.
 *
 * Rows after that point split into newer turns whenever a human user message follows a turn
 * that already has a response row. A turn with any response row (assistant reply, host
 * notice, tool, reasoning) is answered: its last row gives the marker. When the page ends
 * with a turn that shows only user messages, that turn is not answered yet and never moves
 * the marker: the marker stays on the answered part. Only a page whose newer turn has no
 * response row at all is provisional (`unanswered`).
 */
function offlineTurnWithoutReading(entries: readonly TimelineEntry[], readingAt: number): OfflineTurnGap | null {
  const ordered = [...entries].sort((left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp) || left.seqStart - right.seqStart);
  const turnIdOf = (entry: TimelineEntry): string | null =>
    typeof entry.turnId === "string" && entry.turnId ? entry.turnId : null;
  let readingIndex = -1;
  let readingTurnId: string | null = null;
  for (let i = 0; i < ordered.length; i += 1) {
    const item = ordered[i]!.item;
    if (item.type !== "assistant_message") continue;
    if (isHostAssistantNotice(item.text)) continue;
    if (Date.parse(ordered[i]!.timestamp) === readingAt) {
      readingIndex = i;
      readingTurnId = turnIdOf(ordered[i]!);
    }
  }
  if (readingIndex < 0) return null;
  const sameKnownTurn = (entry: TimelineEntry): boolean => {
    const turnId = turnIdOf(entry);
    return readingTurnId !== null && turnId !== null && turnId === readingTurnId;
  };
  const isNewerUserMessage = (entry: TimelineEntry): boolean => {
    const item = entry.item;
    if (item.type !== "user_message") return false;
    const text = item.text ?? "";
    if (isEmptyMessageText(text) || isSystemEnvelope(text)) return false;
    if (sameKnownTurn(entry)) return false;
    if (readingTurnId === null && turnIdOf(entry) === null) {
      // No turn id on either row: only a human message proves a newer turn.
      const message = classifyUserMessage(text);
      if (message.kind !== "human" || isEmptyMessageText(message.text)) return false;
    }
    return true;
  };
  const startsNewerTurn = (entry: TimelineEntry): boolean => {
    const item = entry.item;
    if (item.type === "user_message") return isNewerUserMessage(entry);
    if (item.type === "assistant_message") {
      if (isHostAssistantNotice(item.text)) return false;
      if (sameKnownTurn(entry)) return false;
      if (readingTurnId === null && turnIdOf(entry) === null) return false;
      return true;
    }
    return false;
  };
  let evidenceIndex = -1;
  for (let i = readingIndex + 1; i < ordered.length; i += 1) {
    if (startsNewerTurn(ordered[i]!)) {
      evidenceIndex = i;
      break;
    }
  }
  if (evidenceIndex < 0) return null;
  interface NewerTurnSpan {
    turnId: string | null;
    endedAt: number | null;
    answered: boolean;
  }
  const spans: NewerTurnSpan[] = [];
  let current: NewerTurnSpan = { turnId: null, endedAt: null, answered: false };
  for (let i = evidenceIndex; i < ordered.length; i += 1) {
    const entry = ordered[i]!;
    const item = entry.item;
    if (!OFFLINE_TURN_ROW_TYPES.has(item.type)) continue;
    // A newer user message after a turn that already has a response row starts the next
    // turn; whatever comes after stays out of the answered part.
    if (current.answered && item.type === "user_message" && isNewerUserMessage(entry)) {
      spans.push(current);
      current = { turnId: null, endedAt: null, answered: false };
    }
    const at = Date.parse(entry.timestamp);
    if (Number.isFinite(at) && (current.endedAt === null || at > current.endedAt)) current.endedAt = at;
    if (typeof entry.turnId === "string" && entry.turnId) current.turnId = entry.turnId;
    if (OFFLINE_RESPONSE_ROW_TYPES.has(item.type)) current.answered = true;
  }
  spans.push(current);
  let answeredSpan: NewerTurnSpan | null = null;
  for (let i = spans.length - 1; i >= 0; i -= 1) {
    if (spans[i]!.answered && spans[i]!.endedAt !== null) {
      answeredSpan = spans[i]!;
      break;
    }
  }
  const span = answeredSpan ?? spans[spans.length - 1] ?? null;
  if (!span || span.endedAt === null) return null;
  return { turnId: span.turnId, endedAt: span.endedAt, unanswered: answeredSpan === null };
}

/**
 * One bounded tail read for a surface that must confirm the newest reply before acting.
 * It follows the feed's page rules and publication, but never subscribes and never retries.
 * A thrown read means the caller cannot tell whether the card is still current; null also
 * covers a timeline that was replaced, rewound or lost while this read was in flight.
 */
export interface LatestAnswerReplyRead { at: number | null; generation: number }

export async function readLatestAnswerReply(input: {
  serverId: string; agentId: string; client?: PaseoApi; shouldPublish?: () => boolean;
}): Promise<LatestAnswerReplyRead | null> {
  const api = input.client ?? getPaseoClient(input.serverId);
  const handle = api.agents.ref(input.agentId);
  const generation = agentTimelineGeneration(input.agentId);
  const refreshed = await handle.refresh();
  const { entries, epoch, maxSeq } = await readPages(handle, false);
  const streamingTurnId = refreshed?.agent.activeTurn?.turnId ?? null;
  // A successful read proves only what this page contains. The shared cache may still name
  // an earlier card after a timeline replacement, so it is never used as proof by itself.
  const pageLatest = latestAssistantEntryAt(entries, streamingTurnId);
  // A replacement, rewind, reconnect or terminal error while the read was in flight means
  // the page cannot prove what the live timeline holds: nothing here may publish or restore
  // a confirmation from the superseded window.
  if (generation !== agentTimelineGeneration(input.agentId)) return null;
  // A row that unmounted while the read was in flight must not publish into shared state.
  if (!input.shouldPublish || input.shouldPublish()) {
    publishEntries(input.agentId, entries, streamingTurnId, epoch);
    noteTimelineWindow(input.agentId, epoch, maxSeq);
  }
  return { at: pageLatest, generation };
}

export function startAnswerFeed(input: { serverId: string; agentId: string; client?: PaseoApi; history?: "tail" | "full"; rpc?: TurnLedgerRpc; onSync?: (ok: boolean, latest: number | null) => void }): AnswerFeed {
  // A surface that only needs the newest reply reads the tail page first; `full` (the default)
  // walks every older page up front for surfaces that list earlier cards.
  const historyFull = (input.history ?? "full") !== "tail";
  const api = input.client ?? getPaseoClient(input.serverId);
  const handle = api.agents.ref(input.agentId);
  let stopped = false;
  // Data events are delivered only after the current subscription is ready. Until then the
  // first read establishes the timeline, and anything the host sends is buffered.
  let accepting = false;
  let streamingTurnId: string | null = null;
  // Whether the tracked turn already delivered a matching `turn_completed`. A completed turn's
  // committed row is displayable even if a delayed refresh still names that turn as active.
  // A live start makes the tracked turn streaming again.
  let streamingTurnEnded = false;
  // A refresh response describes the host when that request was made. A `turn_started`
  // that arrives while the response is in flight is newer than the snapshot: the stale
  // response cannot become the current turn, or that turn's completion would be compared
  // with the previous turn and dropped. Only a live start event moves this stamp.
  let turnStartStamp = 0;
  // A matching completion that lands while a response is in flight is newer than the
  // snapshot's "active turn" for that same id. Remember which id ended and when.
  let turnEndStamp = 0;
  let lastEndedTurnId: string | null = null;
  // Per-turn token/speed (see turn-tps.ts). `prevOutputTokens` is the session total at the
  // previous turn's end for providers without per-turn usage: this turn = end − previous end.
  // A fresh feed or a resubscription takes the refresh snapshot's `lastUsage.outputTokens`
  // as the baseline when the host is idle, so the next turn shows at once. Hermes-family
  // agents never touch this baseline: their readings come from the session ledger RPC.
  let prevOutputTokens: number | null = null;
  // Per-subscription memory of the last reported per-turn usage. ACP hosts resend the
  // previous turn's usage when a turn reports none: a completion whose inputTokens,
  // outputTokens, cachedInputTokens and totalCostUsd all repeat this memory is judged not
  // reported. Context-window fields change on their own and are not compared. Two turns
  // whose real usage is identical are therefore read as a resend (an accepted tradeoff).
  // Hermes-family turns never read or write this memory. Kept across resets on purpose:
  // a stale memory can only hide a number that repeats the previous turn.
  let lastCompletedUsage: TurnUsageFields | null = null;
  // Arrival number of every turn event: assigned in onMessage before queueing, kept while
  // queued, never reset on error or reconnect. A snapshot read is qualified only when no
  // turn event arrived between its request and its response.
  let turnEventArrival = 0;
  // A qualified idle snapshot's lastUsage with the arrival number of its refresh request.
  let snapshotUsage: { fields: TurnUsageFields; arrival: number } | null = null;
  // Verdicts for the last 16 completed turn ids (true when judged not reported); a
  // completion arriving again keeps its first verdict and changes nothing.
  const completedVerdicts = new Map<string, boolean>();
  const startArrivals = new Map<string, number>();
  const MAX_REMEMBERED_TURNS = 16;
  const remember = <K, V>(table: Map<K, V>, key: K, value: V): void => {
    table.delete(key);
    table.set(key, value);
    while (table.size > MAX_REMEMBERED_TURNS) {
      const oldest = table.keys().next().value;
      if (oldest === undefined) break;
      table.delete(oldest);
    }
  };
  // Provider of the tracked turn, from its stream event; the snapshot's provider is the fallback.
  let currentTurnProvider: string | null = null;
  // Provider named by the latest agent snapshot; Hermes triggers the ledger RPC.
  let feedProvider: string | null = null;
  // Subscription whose first ledger backfill request has been issued.
  let ledgerBackfillSubscription = -1;
  // Consecutive failed backfill attempts for one subscription; retried a few times.
  let ledgerBackfillFailures = 0;
  let ledgerBackfillFailureSubscription = -1;
  // Set once this subscription and data generation got a successful ledger backfill answer;
  // cleared when the subscription or generation changes. A page scan then settles a Hermes
  // candidate from the stored ledger results instead of waiting for another answer.
  let ledgerBackfillAnswered = false;
  // Turn-end ledger requests still in flight for this subscription: their own answer decides
  // whether that turn has a reading, so an offline page scan must not mark it meanwhile.
  const pendingLedgerTurns = new Set<string>();
  let ledgerClaimToken = 0;
  const MAX_LEDGER_BACKFILL_RETRIES = 3;
  // Wall-clock start of the tracked turn (its `turn_started` timestamp, or the refresh
  // snapshot's `activeTurn.startedAt` while no live start event was received for it); the
  // whole-turn average uses the span from here to the terminal event as its denominator.
  let turnStartedAt: number | null = null;
  // A live `turn_started` event owns the start instant of its turn: a snapshot can fill in
  // a missing start from a snapshot but must never override the event's timestamp.
  let turnStartedFromEvent = false;
  // Set when a turn ends and consumed by the next refresh requested after it. A queue of
  // per-turn entries: a later start or end marks earlier entries superseded instead of
  // dropping them, so consecutive turns can still settle their own reading. Each entry
  // keeps the stamp of its end event, so a page read requested before that end never
  // settles it. Bounded; the oldest entry is settled as a miss when the queue overflows.
  let pendingTurnEnds: PendingTurnEnd[] = [];
  let firstReadSettled = false;
  let tpsEndStamp = 0;
  // Latest successful page snapshot, so a settled ledger reading can find its reply row
  // even when the RPC answers before or after the timeline read.
  let latestEntries: readonly TimelineEntry[] = [];
  let latestPageTurnId: string | null = null;
  const ledgerResults = new Map<string, { tokens: number; durationMs: number }>();
  const appliedLedger = new Map<string, { at: number; signature: string }>();
  // A newer turn found on the page while nobody watched this conversation, waiting for the
  // Hermes ledger answer before deciding whether it has a reading of its own.
  let pendingOfflineGap: { readingAt: number; turnId: string | null; endedAt: number; unanswered: boolean } | null = null;
  const timestampOf = (message: PaseoAgentTimelineEvent): number | null => {
    const raw = (message as { timestamp?: unknown }).timestamp;
    const at = typeof raw === "string" ? Date.parse(raw) : Number.NaN;
    return Number.isFinite(at) ? at : null;
  };
  // A turn start from a snapshot is only usable when it is a parseable timestamp string;
  // a missing, empty or malformed value never gets replaced by another instant.
  const parseTurnStartedAt = (raw: unknown): number | null => {
    if (typeof raw !== "string" || raw === "") return null;
    const at = Date.parse(raw);
    return Number.isFinite(at) ? at : null;
  };
  const eventProvider = (event: PaseoAgentTimelineEvent["event"]): string | null => {
    const raw = (event as { provider?: unknown }).provider;
    return typeof raw === "string" && raw ? raw : null;
  };
  const turnGapKey = (turnId: string | null, endedAt: number): string =>
    turnId && turnId.length > 0 ? turnId : `end:${endedAt}`;
  // The composer's last-turn line hides behind a marker keyed by turn id and end instant.
  // A turn without an event timestamp still gets a marker so an earlier reading cannot show.
  const noteTurnMissing = (turnId: string | null, endAt: number | null): void => {
    const endedAt = endAt ?? Date.now();
    noteTurnTpsMissing(input.agentId, turnGapKey(turnId, endedAt), endedAt);
  };
  const clearTurnMissing = (turnId: string | null, evidence: number | null): void => {
    const endedAt = evidence ?? Date.now();
    clearTurnTpsMissing(
      input.agentId,
      turnGapKey(turnId, endedAt),
      evidence ?? undefined,
    );
  };
  const numericOutputTokens = (usage: unknown): number | null => {
    const value = usage && typeof usage === "object" ? (usage as { outputTokens?: unknown }).outputTokens : undefined;
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  };
  // Runs when a completion arrives, not at settlement: a completion that repeats the
  // previous turn's four usage fields is the host resending stale usage, so the turn has no
  // number of its own. The same applies when this turn's own start arrived after a qualified
  // idle snapshot and repeats that snapshot's usage: the snapshot is the previous turn. A
  // turn whose start was never seen never compares against the snapshot. Turn ids already
  // judged keep their verdict and change nothing; completions without a turn id compare by
  // arrival order.
  const judgeCompletedUsage = (rawTurnId: string | null, usage: unknown): { usageTokens: number | null; usageNotReported: boolean } => {
    const turnId = typeof rawTurnId === "string" && rawTurnId.length > 0 ? rawTurnId : null;
    if (turnId !== null) {
      const remembered = completedVerdicts.get(turnId);
      if (remembered !== undefined) {
        if (remembered) return { usageTokens: null, usageNotReported: true };
        return { usageTokens: numericOutputTokens(usage), usageNotReported: false };
      }
    }
    const fields = turnUsageFields(usage);
    let usageNotReported = false;
    const startArrival = turnId !== null ? startArrivals.get(turnId) : undefined;
    if (fields !== null) {
      if (lastCompletedUsage !== null && sameTurnUsage(fields, lastCompletedUsage)) {
        usageNotReported = true;
      } else if (turnId !== null && snapshotUsage !== null && startArrival !== undefined
        && startArrival > snapshotUsage.arrival && sameTurnUsage(fields, snapshotUsage.fields)) {
        usageNotReported = true;
      }
    }
    if (fields !== null && !usageNotReported) {
      lastCompletedUsage = fields;
      // This turn's own report is now the host's latest usage: an older snapshot baseline
      // must not judge a later turn that happens to repeat it.
      if (snapshotUsage !== null && startArrival !== undefined && startArrival > snapshotUsage.arrival) {
        snapshotUsage = null;
      }
    }
    if (turnId !== null) remember(completedVerdicts, turnId, usageNotReported);
    if (usageNotReported) return { usageTokens: null, usageNotReported: true };
    return { usageTokens: numericOutputTokens(usage), usageNotReported: false };
  };
  // Drops pending entries that will never settle. A completed turn still has no reading:
  // mark it first (a turn that already has a reading is ignored). Hermes turns settle
  // through the ledger request issued on their end event and keep that path untouched.
  const noteDroppedPendingTurnEnd = (dropped: PendingTurnEnd): void => {
    if (dropped.completed) {
      if (!reportsCumulativeUsage(dropped.provider ?? feedProvider)) noteTurnMissing(dropped.turnId, dropped.endAt);
    }
    if (reportsCumulativeUsage(dropped.provider ?? feedProvider)) return;
    // A dropped entry leaves no trustworthy snapshot baseline for the next turn's
    // difference, whether or not it carried its own usage.
    prevOutputTokens = null;
  };
  const clearPendingTurnEnds = (): void => {
    const dropped = pendingTurnEnds;
    pendingTurnEnds = [];
    for (const entry of dropped) noteDroppedPendingTurnEnd(entry);
  };
  const resetTurnTps = () => {
    prevOutputTokens = null;
    currentTurnProvider = null;
    turnStartedAt = null;
    turnStartedFromEvent = false;
    clearPendingTurnEnds();
    clearLiveUserMessage(input.agentId);
    firstReadSettled = false;
    pendingOfflineGap = null;
    ledgerBackfillAnswered = false;
    pendingLedgerTurns.clear();
    latestEntries = [];
    latestPageTurnId = null;
    ledgerResults.clear();
    tpsEndStamp += 1;
  };
  // A snapshot may supply the start instant of the tracked turn only while no live
  // `turn_started` event for that turn has been received, and only for the turn the
  // snapshot itself names. A snapshot sampled while the turn was running and delivered
  // after its end can fill the pending end only under the same proof (same turn id, no
  // event, no start yet); otherwise nothing is shown.
  const fillTurnStartFromSnapshot = (turnId: string, snapshotStartedAt: number | null): void => {
    if (snapshotStartedAt === null) return;
    if (streamingTurnId !== turnId) return;
    if (!streamingTurnEnded) {
      if (turnStartedAt === null && !turnStartedFromEvent) turnStartedAt = snapshotStartedAt;
      return;
    }
    if (turnStartedAt !== null) return;
    let pending: PendingTurnEnd | undefined;
    for (let i = pendingTurnEnds.length - 1; i >= 0; i -= 1) {
      if (pendingTurnEnds[i]!.turnId === turnId) { pending = pendingTurnEnds[i]; break; }
    }
    if (!pending || pending.startFromEvent) return;
    if (pending.turnDurationMs !== null || pending.endAt === null) return;
    pending.turnDurationMs = pending.endAt >= snapshotStartedAt
      ? pending.endAt - snapshotStartedAt
      : null;
  };
  // A turn that finished while this conversation had no live subscription leaves no end
  // event: the page must carry the last reading's own reply row and a newer turn after it.
  // Only a truly idle snapshot qualifies (a running or queued turn with no active turn yet
  // must not hide the previous reading). Hermes waits for this generation's ledger backfill;
  // when that answer already arrived, the stored ledger results settle it now.
  const evaluateOfflineGap = (snapshotIdle: boolean, snapshotProvider: string | null, firstSuccessfulRead: boolean): void => {
    if (!snapshotIdle) { pendingOfflineGap = null; return; }
    const latest = latestTurnTpsForScan(input.agentId);
    if (!latest) { pendingOfflineGap = null; return; }
    const candidate = offlineTurnWithoutReading(latestEntries, latest.at);
    if (!candidate) { pendingOfflineGap = null; return; }
    // A turn still waiting in the pending queue has not settled yet: this scan may not
    // judge it, and an untagged candidate cannot be matched against a non-empty queue.
    if (pendingTurnEnds.length > 0 && (candidate.turnId === null || pendingTurnEnds.some(entry => entry.turnId === candidate.turnId))) {
      pendingOfflineGap = null;
      return;
    }
    // A live turn whose ledger answer is still in flight settles through that answer.
    if (candidate.turnId && pendingLedgerTurns.has(candidate.turnId)) {
      pendingOfflineGap = null;
      return;
    }
    // A provisional marker is written only by the first successful page read of this
    // subscription/data generation, and never while a live user message is still waiting
    // for its turn to start or end.
    const provisionalAllowed = firstSuccessfulRead && !hasLiveUserMessage(input.agentId);
    if (candidate.unanswered && !provisionalAllowed) return;
    if (reportsCumulativeUsage(snapshotProvider ?? feedProvider)) {
      if (ledgerBackfillAnswered) {
        pendingOfflineGap = null;
        const latestNow = latestTurnTpsForScan(input.agentId);
        const filledByTurn = candidate.turnId ? hasTurnTpsReading(input.agentId, candidate.turnId) : false;
        const filledByNewerReading = latestNow !== null && latestNow.at > latest.at;
        if (!filledByTurn && !filledByNewerReading) {
          noteTurnTpsMissing(input.agentId, turnGapKey(candidate.turnId, candidate.endedAt), candidate.endedAt, candidate.unanswered);
        }
        return;
      }
      pendingOfflineGap = { readingAt: latest.at, turnId: candidate.turnId, endedAt: candidate.endedAt, unanswered: candidate.unanswered };
      return;
    }
    pendingOfflineGap = null;
    noteTurnTpsMissing(input.agentId, turnGapKey(candidate.turnId, candidate.endedAt), candidate.endedAt, candidate.unanswered);
  };
  let chain: Promise<void> = Promise.resolve();
  let resubscribeAttempt = 0;
  let resubscribeTimer: ReturnType<typeof setTimeout> | null = null;
  let wakeSleep: (() => void) | null = null;
  // Every subscription gets its own id: a callback from a retired subscription cannot
  // accept events, enqueue reads, or report readiness for the live one.
  let subscriptionId = 0;
  // Every replacement/rewind/restore/error/new subscription starts a new data generation:
  // reads that sampled the previous timeline are void, even when they complete later.
  let dataEpoch = 0;
  let current: Unsubscribe | null = null;
  const queued: { subscription: number; epoch: number; message: PaseoAgentTimelineEvent; arrival: number }[] = [];

  const binding = (): ReadBinding => ({ subscription: subscriptionId, epoch: dataEpoch });
  const bindingIsCurrent = (candidate: ReadBinding): boolean =>
    !stopped && candidate.subscription === subscriptionId && candidate.epoch === dataEpoch;

  const applyLedgerResults = (at: ReadBinding): void => {
    if (stopped || !bindingIsCurrent(at)) return;
    for (const [turnId, result] of ledgerResults) {
      const replyAt = latestAssistantEntryAtForTurn(latestEntries, turnId, latestPageTurnId);
      if (replyAt === null) continue;
      const reading = computeTurnTps({ tokens: result.tokens, turnDurationMs: result.durationMs });
      if (!reading) continue;
      const signature = `${replyAt}:${result.tokens}:${result.durationMs}`;
      const applied = appliedLedger.get(turnId);
      if (applied && applied.signature === signature) continue;
      if (applied && applied.at !== replyAt) removeTurnTps(input.agentId, applied.at);
      appliedLedger.set(turnId, { at: replyAt, signature });
      attachTurnTps(input.agentId, replyAt, reading, turnId);
      // A ledger reading can arrive for a turn whose end had already hidden the composer
      // line; that turn now has a reading, so its marker is withdrawn.
      clearTurnMissing(turnId, replyAt);
    }
  };

  // Detached from the timeline read chain: a slow or failing ledger RPC never delays or
  // blocks the page queue, and a result from a retired subscription never lands.
  const requestLedgerSync = (waitTurnId: string | null, at: ReadBinding, turnEndAt: number | null = null): void => {
    const rpc = input.rpc ?? sharedTurnLedgerRpc;
    if (stopped || !bindingIsCurrent(at)) return;
    if (!rpc) {
      // No ledger to ask: a completed Hermes turn cannot get a reading.
      if (waitTurnId) noteTurnMissing(waitTurnId, turnEndAt);
      else pendingOfflineGap = null;
      return;
    }
    const previousClaim = ledgerBackfillSubscription;
    const claimToken = ++ledgerClaimToken;
    ledgerBackfillSubscription = subscriptionId;
    const isBackfill = waitTurnId === null;
    const recordFailure = () => {
      if (ledgerClaimToken !== claimToken) return;
      if (ledgerBackfillSubscription === subscriptionId && previousClaim !== subscriptionId) {
        ledgerBackfillSubscription = previousClaim;
      }
      if (isBackfill) {
        if (ledgerBackfillFailureSubscription !== subscriptionId) {
          ledgerBackfillFailureSubscription = subscriptionId;
          ledgerBackfillFailures = 0;
        }
        ledgerBackfillFailures += 1;
      }
    };
    const recordSuccess = () => {
      if (!isBackfill) return;
      ledgerBackfillFailureSubscription = subscriptionId;
      ledgerBackfillFailures = 0;
    };
    const ledgerMissed = (): void => {
      if (waitTurnId) noteTurnMissing(waitTurnId, turnEndAt);
    };
    try {
      if (waitTurnId) pendingLedgerTurns.add(waitTurnId);
      const reply = rpc(turnLedgerRpc, waitTurnId ? { agentId: input.agentId, waitTurnId } : { agentId: input.agentId });
      void Promise.resolve(reply).then(result => {
        recordSuccess();
        noteAccessRestored("ledger");
        if (waitTurnId) pendingLedgerTurns.delete(waitTurnId);
        if (stopped || !bindingIsCurrent(at)) return;
        // This subscription and data generation now has its ledger answer; a later page scan
        // can settle a Hermes candidate from the stored results without another request.
        if (isBackfill) ledgerBackfillAnswered = true;
        const turns = result && Array.isArray(result.turns) ? result.turns : [];
        for (const turn of turns) {
          if (!turn || typeof turn.turnId !== "string" || !turn.turnId) continue;
          if (typeof turn.tokens !== "number" || !Number.isFinite(turn.tokens) || turn.tokens <= 0) continue;
          if (typeof turn.durationMs !== "number" || !Number.isFinite(turn.durationMs) || turn.durationMs < 0) continue;
          const existing = ledgerResults.get(turn.turnId);
          if (existing && existing.tokens === turn.tokens && existing.durationMs === turn.durationMs) continue;
          ledgerResults.set(turn.turnId, { tokens: turn.tokens, durationMs: turn.durationMs });
        }
        applyLedgerResults(at);
        if (waitTurnId) {
          const entry = ledgerResults.get(waitTurnId);
          const hasReading = !!entry
            && computeTurnTps({ tokens: entry.tokens, turnDurationMs: entry.durationMs }) !== null;
          // The ledger answered for this turn and has no usable number: hide the earlier
          // reading. When it has a number, applyLedgerResults attaches it as soon as the
          // turn's reply row is on the page (and withdraws the marker then).
          if (!hasReading) ledgerMissed();
        } else if (pendingOfflineGap) {
          // The backfill answered: a number for the newer turn (or any newer reading) keeps
          // the line; an answer without one marks the newer turn as having no reading.
          const candidate = pendingOfflineGap;
          pendingOfflineGap = null;
          const latestNow = latestTurnTpsForScan(input.agentId);
          const filledByTurn = candidate.turnId ? hasTurnTpsReading(input.agentId, candidate.turnId) : false;
          const filledByNewerReading = latestNow !== null && latestNow.at > candidate.readingAt;
          if (!filledByTurn && !filledByNewerReading && !(candidate.unanswered && hasLiveUserMessage(input.agentId))) {
            noteTurnTpsMissing(input.agentId, turnGapKey(candidate.turnId, candidate.endedAt), candidate.endedAt, candidate.unanswered);
          }
        }
      }).catch((error: unknown) => {
        recordFailure();
        if (isAccessDeniedError(error)) noteAccessDenied("ledger");
        if (waitTurnId) pendingLedgerTurns.delete(waitTurnId);
        // A failed ledger read shows no number and must not disturb the timeline feed.
        if (stopped || !bindingIsCurrent(at)) return;
        if (waitTurnId) ledgerMissed();
        else pendingOfflineGap = null;
      });
    } catch (error) {
      recordFailure();
      if (isAccessDeniedError(error)) noteAccessDenied("ledger");
      if (waitTurnId) pendingLedgerTurns.delete(waitTurnId);
      // A synchronous RPC failure is the same silent miss.
      if (bindingIsCurrent(at)) {
        if (waitTurnId) ledgerMissed();
        else pendingOfflineGap = null;
      }
    }
  };
  // The first ledger backfill is sent once per subscription, as soon as the provider is
  // known after the first read (a snapshot may omit it until a later refresh or event).
  // A failed attempt releases the claim so the next timeline read can retry it.
  const requestLedgerBackfillOnce = (at: ReadBinding, provider: string | null = feedProvider): void => {
    if (!provider || !reportsCumulativeUsage(provider)) return;
    if (ledgerBackfillSubscription === subscriptionId) return;
    if (ledgerBackfillFailureSubscription === subscriptionId
      && ledgerBackfillFailures > MAX_LEDGER_BACKFILL_RETRIES) return;
    requestLedgerSync(null, at);
  };

  const sync = async (full: boolean, at: ReadBinding): Promise<number | null | typeof VOID> => {
    // Sample the stamps before the request: a response requested before a newer start event
    // describes an older host state and must not replace the turn that event recorded. A
    // matching completion delivered during the request also outranks the snapshot for its id.
    const startStampAtRequest = turnStartStamp;
    const endStampAtRequest = turnEndStamp;
    const tpsStampAtRequest = tpsEndStamp;
    const arrivalAtRequest = turnEventArrival;
    const refreshed = await handle.refresh();
    const arrivalAtResponse = turnEventArrival;
    const activeTurn = refreshed?.agent.activeTurn ?? null;
    const activeTurnId = activeTurn?.turnId ?? null;
    const snapshotStartedAt = parseTurnStartedAt(activeTurn?.startedAt);
    const snapshotStatus = typeof refreshed?.agent?.status === "string" ? refreshed.agent.status : null;
    const snapshotNextTurnPending = refreshed?.agent?.nextTurnPending === true;
    const snapshotIdle = activeTurn === null
      && snapshotNextTurnPending !== true
      && snapshotStatus !== "running"
      && snapshotStatus !== "initializing";
    const snapshotUsageFields = turnUsageFields(refreshed?.agent?.lastUsage);
    const refreshedOutput = refreshed?.agent?.lastUsage?.outputTokens;
    const outputTokens = typeof refreshedOutput === "number" && Number.isFinite(refreshedOutput) ? refreshedOutput : null;
    if (typeof refreshed?.agent?.provider === "string" && refreshed.agent.provider) {
      feedProvider = refreshed.agent.provider;
    }
    // Record the turn the host names before the page is awaited: a completion that arrives
    // while this read is in flight then belongs to that turn and can queue its own read.
    // The binding is checked first, so a superseded read cannot adopt the live timeline.
    if (!bindingIsCurrent(at)) return VOID;
    // A snapshot that names the marked turn proves that turn was running, not finished: the
    // premature marker is withdrawn and the reading shows again. A stale snapshot that
    // predates an end/failure event that arrived during this read cannot withdraw anything.
    if (activeTurnId !== null && startStampAtRequest === turnStartStamp && tpsStampAtRequest === tpsEndStamp) {
      withdrawTurnTpsMissingOnStart(input.agentId, activeTurnId);
    }
    if (startStampAtRequest === turnStartStamp) {
      if (activeTurnId !== null && activeTurnId === streamingTurnId && streamingTurnEnded) {
        // A refresh cannot make a turn active again after a matching completion; only a
        // newer start event can. The snapshot was sampled while that turn was running, so
        // it may supply the turn's start when no live start event did.
        fillTurnStartFromSnapshot(activeTurnId, snapshotStartedAt);
      } else if (activeTurnId !== null && activeTurnId === lastEndedTurnId && endStampAtRequest !== turnEndStamp) {
        // The response sampled this turn before its completion was delivered: the page this
        // read returns is requested afterwards, so its finished row must not be withheld.
        streamingTurnId = activeTurnId;
        streamingTurnEnded = true;
        fillTurnStartFromSnapshot(activeTurnId, snapshotStartedAt);
      } else {
        if (activeTurnId !== streamingTurnId) {
          // A different turn (or no turn) is now tracked: the previous turn's start never
          // belongs to it.
          turnStartedAt = null;
          turnStartedFromEvent = false;
        }
        streamingTurnId = activeTurnId;
        streamingTurnEnded = false;
        if (activeTurnId !== null) fillTurnStartFromSnapshot(activeTurnId, snapshotStartedAt);
      }
    }
    // These pages are judged against the turn that is current now, not a stale snapshot.
    // A turn already known to have completed is not streaming: its committed row publishes.
    const snapshotProvider = typeof refreshed?.agent?.provider === "string" ? refreshed.agent.provider : null;
    // A fresh page, a reconnect or an idle refresh replaces the remembered previous turn
    // usage. The snapshot's lastUsage is qualified only when no turn event arrived between
    // its request and its response, the host was idle and no turn is streaming.
    if (!reportsCumulativeUsage(snapshotProvider)
      && arrivalAtRequest === arrivalAtResponse
      && snapshotIdle
      && streamingTurnId === null
      && snapshotUsageFields !== null) {
      snapshotUsage = { fields: snapshotUsageFields, arrival: arrivalAtRequest };
    }
    const pageTurnId = streamingTurnEnded ? null : streamingTurnId;
    const { entries, epoch: pageEpoch, maxSeq } = await readPages(handle, full);
    // Work queued before an error or a generation change keeps its original binding: it
    // cannot adopt the newer generation and publish under a subscription it never saw.
    if (!bindingIsCurrent(at)) return VOID;
    const firstSuccessfulRead = !firstReadSettled;
    publishEntries(input.agentId, entries, pageTurnId, pageEpoch);
    noteTimelineWindow(input.agentId, pageEpoch, maxSeq);
    latestEntries = entries;
    latestPageTurnId = pageTurnId;
    let settledAnyTurnEnd = false;
    const remaining: PendingTurnEnd[] = [];
    for (const ended of pendingTurnEnds) {
      // A read requested before this turn ended cannot settle it; a later read does.
      if (ended.endStamp > tpsStampAtRequest) { remaining.push(ended); continue; }
      settledAnyTurnEnd = true;
      if (ended.superseded) {
        // A superseded turn may only use the usage its own end event carried and its own
        // reply row found by turn id: the snapshot total may already include the next turn.
        if (ended.completed && ended.usageTokens !== null) {
          if (ended.turnId) {
            const reading = computeTurnTps({
              tokens: ended.usageTokens,
              turnDurationMs: ended.turnDurationMs,
            });
            const at = reading ? latestAssistantEntryAtForTurn(entries, ended.turnId, pageTurnId) : null;
            if (reading && at !== null) {
              attachTurnTps(input.agentId, at, reading, ended.turnId);
              clearTurnMissing(ended.turnId, ended.endAt ?? at);
            } else {
              noteTurnMissing(ended.turnId, ended.endAt);
            }
          } else {
            // Without a turn id the reply row cannot be matched: it stays a miss.
            noteTurnMissing(ended.turnId, ended.endAt);
          }
        } else if (ended.completed) {
          // No own usage for a superseded turn: it stays a miss.
          noteTurnMissing(ended.turnId, ended.endAt);
        }
        // A superseded settlement never leaves the snapshot total as the next turn's
        // baseline, whatever the turn's outcome or own usage: the snapshot may already
        // include part of the next turn and would make its difference too small.
        prevOutputTokens = null;
        continue;
      }
      if (reportsCumulativeUsage(ended.provider ?? snapshotProvider)) {
        // Hermes family readings come from the session ledger RPC, never from the
        // cumulative provider counter; that request is issued on the turn-end event.
      } else if (ended.completed) {
        let tokens: number | null = ended.usageTokens;
        if (tokens === null && !ended.usageNotReported && outputTokens !== null) {
          // A lower counter means the agent was rebuilt: reset the baseline, show nothing.
          tokens = prevOutputTokens !== null && outputTokens >= prevOutputTokens ? outputTokens - prevOutputTokens : null;
        }
        if (outputTokens !== null) prevOutputTokens = outputTokens;
        const reading = computeTurnTps({
          tokens,
          turnDurationMs: ended.turnDurationMs,
        });
        const at = reading ? latestAssistantEntryAt(entries, pageTurnId) : null;
        if (reading && at !== null) {
          attachTurnTps(input.agentId, at, reading, turnGapKey(ended.turnId, ended.endAt ?? at));
          // This turn has its own reading: it replaces an earlier turn's hidden marker.
          clearTurnMissing(ended.turnId, ended.endAt ?? at);
        } else {
          // Completed without usable numbers (or with no reply row): the composer's
          // last-turn line must not keep showing an earlier turn's reading.
          noteTurnMissing(ended.turnId, ended.endAt);
        }
      } else if (outputTokens !== null) {
        // A failed or canceled turn can still have spent tokens; move the baseline to its end.
        prevOutputTokens = outputTokens;
      }
    }
    pendingTurnEnds = remaining;
    if (!settledAnyTurnEnd && pendingTurnEnds.length === 0 && tpsStampAtRequest === tpsEndStamp) {
      // The idle host's snapshot total becomes the baseline for the next turn. A turn that
      // was running at the refresh (or started while the snapshot was in flight) yields no
      // baseline, so its end cannot be mistaken for a whole turn's output.
      if (!reportsCumulativeUsage(snapshotProvider) && prevOutputTokens === null) {
        if (activeTurnId !== null) {
          // No baseline is taken while a turn is running; its end still yields no reading.
        } else if (streamingTurnId === null && outputTokens !== null) {
          prevOutputTokens = outputTokens;
        }
      }
    }
    applyLedgerResults(at);
    evaluateOfflineGap(snapshotIdle, refreshed?.agent?.provider ?? null, firstSuccessfulRead);
    requestLedgerBackfillOnce(at);
    firstReadSettled = true;
    return latestAssistantEntryAt(entries, pageTurnId);
  };

  const sleep = (ms: number) => new Promise<void>(resolve => {
    wakeSleep = resolve;
    const timer = setTimeout(() => {
      if (wakeSleep === resolve) wakeSleep = null;
      resolve();
    }, ms);
    const finish = () => {
      clearTimeout(timer);
      resolve();
    };
    wakeSleep = finish;
  });

  const syncWithRetry = async (full: boolean, at: ReadBinding): Promise<boolean | typeof VOID> => {
    for (let attempt = 0; ; attempt += 1) {
      if (!bindingIsCurrent(at)) return VOID;
      try {
        const latest = await sync(full, at);
        // A stop during the read rejects both publication and a success callback: the
        // feed that is gone must not confirm a watch that replaced it. The same holds for
        // a read whose timeline was replaced while it was in flight.
        if (latest === VOID || !bindingIsCurrent(at)) return VOID;
        input.onSync?.(true, latest);
        return true;
      } catch (error) {
        if (!bindingIsCurrent(at)) return VOID;
        warnFeed("could not read the timeline", error);
        input.onSync?.(false, null);
        const delay = READ_RETRY_DELAYS_MS[attempt];
        if (delay === undefined) return false;
        // The next attempt keeps this binding; a generation change during the sleep makes
        // the loop give up instead of retrying under the replacement subscription.
        await sleep(delay);
      }
    }
  };

  const enqueue = (full: boolean, at: ReadBinding): void => {
    chain = chain.then(async () => {
      if (!bindingIsCurrent(at)) return;
      await syncWithRetry(full, at);
    }).catch(error => {
      warnFeed("could not read the timeline", error);
    });
  };

  const retireCurrent = () => {
    const previous = current;
    current = null;
    if (!previous) return;
    try {
      previous();
    } catch (error) {
      warnFeed("could not close the timeline subscription", error);
    }
  };

  /** A terminal subscription error: stop trusting everything this subscription started. */
  const fail = (error: string): void => {
    warnFeed("lost the timeline subscription", error);
    // An error ends this subscription: void its in-flight reads and callbacks, hold data
    // events back until the next subscription is ready, and withdraw any confirmation
    // before the retry timer runs.
    subscriptionId += 1;
    dataEpoch += 1;
    accepting = false;
    queued.length = 0;
    resetTurnTps();
    noteAgentTimelineInvalidation(input.agentId);
    retireCurrent();
    input.onSync?.(false, null);
    scheduleResubscribe();
  };

  /** Data events: only meaningful while the subscription that delivered them is live. */
  const dispatchData = (message: PaseoAgentTimelineEvent, arrival: number): void => {
    const event = message.event;
    if (event.type === "turn_started") {
      // The turn is running, not finished: a premature marker for this same turn (or an
      // offline marker with no turn id) is withdrawn; its real end decides again.
      if (event.turnId) remember(startArrivals, event.turnId, arrival);
      clearLiveUserMessage(input.agentId);
      for (const pending of pendingTurnEnds) pending.superseded = true;
      withdrawTurnTpsMissingOnStart(input.agentId, event.turnId ?? null);
      if (event.turnId) {
        streamingTurnId = event.turnId;
        streamingTurnEnded = false;
        turnStartStamp += 1;
        // A new turn starts: remember its wall-clock start. Earlier pending ends stay in
        // the queue, marked superseded, so they can still settle their own reading.
        turnStartedAt = timestampOf(message);
        turnStartedFromEvent = true;
        currentTurnProvider = eventProvider(event);
        requestLedgerBackfillOnce(binding(), currentTurnProvider ?? feedProvider);
        pendingOfflineGap = null;
        tpsEndStamp += 1;
      }
      return;
    }
    if (event.type === "turn_completed" || event.type === "turn_failed" || event.type === "turn_canceled") {
      clearLiveUserMessage(input.agentId);
      if (streamingTurnId && event.turnId !== streamingTurnId) return;
      if (event.type === "turn_completed" && streamingTurnId) {
        // A completed turn is no longer streaming: its committed row may publish even if a
        // delayed refresh still names it. Failed and canceled turns keep the old filter.
        streamingTurnEnded = true;
        lastEndedTurnId = streamingTurnId;
        turnEndStamp += 1;
      }
      const completedUsage = event.type === "turn_completed" ? event.usage : undefined;
      const endAt = timestampOf(message);
      const turnDurationMs = turnStartedAt !== null && endAt !== null && endAt >= turnStartedAt ? endAt - turnStartedAt : null;
      const endedProvider = eventProvider(event) ?? currentTurnProvider ?? feedProvider;
      const endedTurnId = event.turnId ?? streamingTurnId;
      pendingOfflineGap = null;
      for (const pending of pendingTurnEnds) pending.superseded = true;
      const endStamp = ++tpsEndStamp;
      if (!reportsCumulativeUsage(endedProvider)) {
        if (pendingTurnEnds.length >= MAX_PENDING_TURN_ENDS) {
          const oldest = pendingTurnEnds.shift();
          if (oldest) noteDroppedPendingTurnEnd(oldest);
        }
        const judged = event.type === "turn_completed"
          ? judgeCompletedUsage(event.turnId ?? null, completedUsage)
          : { usageTokens: null, usageNotReported: false };
        pendingTurnEnds.push({
          completed: event.type === "turn_completed",
          usageTokens: judged.usageTokens,
          usageNotReported: judged.usageNotReported,
          turnDurationMs,
          endAt,
          startFromEvent: turnStartedFromEvent,
          provider: endedProvider,
          turnId: endedTurnId,
          endStamp,
          superseded: false,
        });
      }
      currentTurnProvider = null;
      turnStartedAt = null;
      turnStartedFromEvent = false;
      if (event.type !== "turn_completed") {
        // A failed or canceled turn has no reading: the composer's last-turn line hides as
        // soon as the end event arrives.
        noteTurnMissing(endedTurnId, endAt);
      }
      enqueue(false, binding());
      if (reportsCumulativeUsage(endedProvider)) {
        // The turn ended: ask the server for its ledger reading. The request stays off
        // the timeline read chain and only publishes while this subscription is current.
        requestLedgerSync(endedTurnId, binding(), endAt);
      }
      return;
    }
    if (event.type === "timeline") {
      const item = event.item;
      if (item.type === "user_message") {
        noteLiveUserMessage(input.agentId);
        enqueue(false, binding());
      } else if (item.type === "assistant_message" && streamingTurnId === null) enqueue(false, binding());
    }
  };

  const makeOnMessage = (subscription: number) => (message: PaseoAgentTimelineEvent) => {
    // A callback delivered by a subscription this feed already retired cannot steer it.
    if (stopped || subscription !== subscriptionId || message.agentId !== input.agentId) return;
    const event = message.event;
    // Every turn event gets an arrival number before any queueing or acceptance check; the
    // number travels with the event and is never reset by errors or reconnects.
    let arrival = 0;
    if (event.type === "turn_started" || event.type === "turn_completed"
      || event.type === "turn_failed" || event.type === "turn_canceled") {
      arrival = ++turnEventArrival;
    }
    // Terminal and generation-invalidating events steer the subscription itself, so they
    // are handled on arrival even while the first read is still pending. Buffering them
    // would let an older generation hide an error that followed a replacement.
    if (event.type === "error") {
      fail(event.error);
      return;
    }
    if (event.type === "replacement" || event.type === "rewind" || event.type === "subscription_restored") {
      // A replacement invalidates the previous epoch; a rewind removes rows without
      // changing the wire epoch; a restore may have missed updates. All three void the
      // reads that sampled the old timeline, whatever their page numbers say.
      dataEpoch += 1;
      queued.length = 0;
      resetTurnTps();
      invalidateLatestTurn(input.agentId);
      noteAgentTimelineInvalidation(input.agentId);
      if (accepting) {
        enqueue(event.type === "subscription_restored" ? false : historyFull, binding());
        if (reportsCumulativeUsage(feedProvider)) {
          // Reconnect or timeline replacement: reply instants may have changed, so fetch
          // the readings again and re-attach each turn to its current last reply row.
          requestLedgerSync(null, binding());
        }
      }
      return;
    }
    if (!accepting) {
      // A user message buffered while the first read is in flight still counts as seen
      // live: that turn has not started or ended yet, so the scan must not mark it.
      if (event.type === "timeline" && event.item.type === "user_message") noteLiveUserMessage(input.agentId);
      queued.push({ subscription, epoch: dataEpoch, message, arrival });
      return;
    }
    dispatchData(message, arrival);
  };

  /**
   * Establish the timeline for a subscription that just became ready. A generation change
   * while the baseline read is in flight restarts the baseline under the new generation;
   * only then does the feed start accepting data events.
   */
  const establish = async (subscription: number): Promise<void> => {
    while (!stopped && subscription === subscriptionId) {
      const at = binding();
      const outcome = await syncWithRetry(historyFull, at);
      if (stopped || subscription !== subscriptionId) return;
      // The epoch can change between the retry's last check and this resume: that baseline
      // is for a timeline that is no longer live, so reread instead of becoming ready.
      if (outcome === VOID || !bindingIsCurrent(at)) continue;
      accepting = true;
      const buffered = queued.splice(0);
      for (const item of buffered) {
        if (stopped || subscription !== subscriptionId) return;
        if (item.subscription !== subscription || item.epoch !== dataEpoch) continue;
        dispatchData(item.message, item.arrival);
      }
      await chain;
      return;
    }
  };

  const scheduleResubscribe = () => {
    if (stopped || resubscribeAttempt >= RESUBSCRIBE_DELAYS_MS.length) {
      if (!stopped) warnFeed("stopped retrying the timeline subscription", "retry limit");
      return;
    }
    const delay = RESUBSCRIBE_DELAYS_MS[resubscribeAttempt] ?? 40;
    resubscribeAttempt += 1;
    if (resubscribeTimer) clearTimeout(resubscribeTimer);
    resubscribeTimer = setTimeout(() => {
      resubscribeTimer = null;
      if (stopped) return;
      // A resubscription retires the old subscription (and every read it started) before
      // the new one is asked to become ready.
      const subscription = subscriptionId + 1;
      dataEpoch += 1;
      queued.length = 0;
      resetTurnTps();
      retireCurrent();
      let next: Unsubscribe;
      try {
        next = handle.timeline.subscribe(makeOnMessage(subscription));
      } catch (error) {
        warnFeed("could not resubscribe to the timeline", error);
        scheduleResubscribe();
        return;
      }
      subscriptionId = subscription;
      current = next;
      void next.ready.then(() => {
        if (stopped || subscription !== subscriptionId) return;
        resubscribeAttempt = 0;
        // Recovery from a rejected first readiness must still accept and drain events.
        void establish(subscription);
      }).catch(error => {
        if (stopped || subscription !== subscriptionId) return;
        warnFeed("could not resubscribe to the timeline", error);
        scheduleResubscribe();
      });
    }, delay);
  };

  const initialSubscription = subscriptionId + 1;
  current = handle.timeline.subscribe(makeOnMessage(initialSubscription));
  subscriptionId = initialSubscription;
  // Count only a live feed; a synchronous subscribe throw must not strand the count.
  liveFeeds.set(input.agentId, (liveFeeds.get(input.agentId) ?? 0) + 1);
  const ready = (async () => {
    try {
      await current?.ready;
    } catch (error) {
      warnFeed("could not subscribe to the timeline", error);
      if (!stopped && initialSubscription === subscriptionId) scheduleResubscribe();
      // A subscription that never became ready cannot prove freshness; wait for a later
      // resubscribe instead of confirming through a one-off read.
      return;
    }
    if (stopped || initialSubscription !== subscriptionId) return;
    await establish(initialSubscription);
  })();

  return {
    ready,
    stop() {
      if (stopped) return;
      stopped = true;
      accepting = false;
      if (resubscribeTimer) clearTimeout(resubscribeTimer);
      resubscribeTimer = null;
      wakeSleep?.();
      wakeSleep = null;
      retireCurrent();
      queued.length = 0;
      // Only the last feed for this agent drops its card context; a queue row leaving must
      // not clear the context the pill/dock still draws from.
      const remaining = (liveFeeds.get(input.agentId) ?? 1) - 1;
      if (remaining > 0) liveFeeds.set(input.agentId, remaining);
      else { liveFeeds.delete(input.agentId); clearCardContexts(input.agentId); }
    },
    currentCard: () => currentAnswerCard(input.agentId),
  };
}
