import type { PaseoAgentHandle } from "@getpaseo/client";
import { buildCardContexts, contextEntryFromTimeline, type CardTurnContext } from "./answer-context";
import { unansweredQuestionIn, unansweredTimelineEntry, type UnansweredQuestionRow } from "../shared/unanswered-questions";
import { parseOptionQuestions } from "../shared/option-questions";
import { readBackwardPages } from "../shared/timeline-pages";

export const QUEUE_RECEIPT_MS = 1_500;
// One bounded host page (200 rows / 512 KiB since Paseo 0.23.0) may not hold the question
// or a later human reply. Walk back within these limits; an undecided read throws, never null.
// The one thing that settles it without holding the question is reaching rows older than it:
// the question cannot sit below its own instant, so it is no longer waiting.
const QUEUE_REPLY_MAX_PAGES = 20;
const QUEUE_REPLY_PAGE_BUDGET_MS = 3_000;

// The host stamps lastUserMessageAt only after the timeline write for that user row
// resolves, so the skew is the write latency: 6–8 ms when idle, more under load. Two
// seconds absorbs a slow write; a genuinely missing message would also need another
// post-question user row in the tail within that window to be mistaken for it.
const QUEUE_USER_STAMP_TOLERANCE_MS = 2_000;

export interface QueueReply {
  at: number;
  text: string;
  running: boolean;
  /** The same turn's card context, when the page proves it. Never blocks the card. */
  context?: CardTurnContext;
}

/** Null means the listed reply is no longer waiting. A failed read must not be treated as null. */
export async function readQueueReply(
  handle: PaseoAgentHandle,
  allowRunning = false,
  askedAt?: number,
): Promise<QueueReply | null> {
  const page = await handle.timeline.refetch({ direction: "tail", projection: "projected", wholeTurns: true });
  if (!page || page.error || page.gap || page.staleCursor || page.hasNewer || !Array.isArray(page.entries)
    || page.agentId !== handle.id || page.agent?.id !== handle.id) {
    throw new Error("Could not verify the latest conversation");
  }
  const running = page.agent.status === "running";
  if (page.agent.archivedAt || (running && !allowRunning)) return null;
  // The current turn's prose is not a finished question. Keep its user rows, which
  // can still prove that the reader already moved past the listed question.
  const activeTurn = page.agent.activeTurn?.turnId;
  const mapEntries = (raw: readonly (typeof page.entries)[number][]) => raw
    .filter(entry => !running || !activeTurn || entry.turnId !== activeTurn || entry.item.type !== "assistant_message")
    .map(unansweredTimelineEntry);
  const provesHumanReply = (entries: ReturnType<typeof mapEntries>) =>
    entries.some(entry => entry.kind === "user" && entry.human !== false);
  const cutoff = typeof askedAt === "number" && Number.isFinite(askedAt) ? askedAt : null;
  // The row first in the timeline order (smallest seqStart) is the oldest one the read has
  // reached. A timestamp out of order on some later row proves nothing about how far back the
  // read got, so only that row's time is compared with the question.
  const oldestInOrder = (raw: readonly (typeof page.entries)[number][]) => {
    let first: { seq: number; at: number } | null = null;
    for (const entry of raw) {
      const seq = entry.seqStart;
      if (typeof seq !== "number" || !Number.isFinite(seq)) continue;
      if (first !== null && seq >= first.seq) continue;
      first = { seq, at: Date.parse(entry.timestamp) };
    }
    return first !== null && Number.isFinite(first.at) ? first.at : null;
  };
  // Nothing on the tail page settles it while older rows exist: the asking reply may sit
  // just behind the page budget, and an undecided read must never withdraw the question.
  let reachedPastQuestion = false;
  const read = await readBackwardPages({
    first: page,
    before: cursor => handle.timeline.refetch({ direction: "before", cursor, projection: "projected" }),
    maxPages: QUEUE_REPLY_MAX_PAGES,
    deadline: Date.now() + QUEUE_REPLY_PAGE_BUDGET_MS,
    enough: raw => {
      const entries = mapEntries(raw);
      if (unansweredQuestionIn(entries) !== null || provesHumanReply(entries)) return true;
      // The row first in timeline order is already older than the question: the read has
      // reached past the question without finding it waiting, which proves it is gone.
      const oldest = oldestInOrder(raw);
      if (cutoff !== null && oldest !== null && oldest < cutoff) {
        reachedPastQuestion = true;
        return true;
      }
      return false;
    },
  });
  const entries = mapEntries(read.entries);
  const waiting = unansweredQuestionIn(entries);
  if (!waiting) {
    // A human row proves the person already replied; the start of the timeline proves
    // there is no earlier question; rows older than the question with no question on them
    // prove it is no longer waiting. Anything else (page cap, deadline, bad page) is
    // unverified: throw, because null would retire a question that may still wait.
    if (provesHumanReply(entries) || read.stop === "start" || reachedPastQuestion) return null;
    throw new Error("Could not verify the latest conversation");
  }
  const reply = entries.find((entry: ReturnType<typeof unansweredTimelineEntry>) => entry.kind === "assistant" && entry.at === waiting.at);
  if (reply?.text === undefined) return null;
  // If the snapshot knows about a newer user message that the projected tail did not
  // include, the read has not proved this question is still waiting.
  const userAt = Date.parse(page.agent.lastUserMessageAt ?? "");
  if (userAt > waiting.at && !entries.some(entry => entry.kind === "user" && entry.at > waiting.at
    && Math.abs(entry.at - userAt) <= QUEUE_USER_STAMP_TOLERANCE_MS)) {
    throw new Error("The conversation is newer than its timeline");
  }
  // The read already carries the whole turn. Scan the same page for the card context, but
  // never let a context problem hide the card: a failed scan simply leaves the line out.
  let context: CardTurnContext | undefined;
  try {
    context = buildCardContexts(read.entries.map(contextEntryFromTimeline)).get(waiting.at);
  } catch {
    context = undefined;
  }
  return { at: waiting.at, text: reply.text, running, ...(context ? { context } : {}) };
}

/**
 * A queue row's `replyText` names the asking reply. When a later reply without questions
 * sits behind it, the daemon's text for that field is the later reply's prose rather than
 * the asking reply; drop such a text so the row binds to the page read's own question.
 */
export function queueRowsWithVerifiedReplyText(rows: readonly UnansweredQuestionRow[]): UnansweredQuestionRow[] {
  return rows.map(row => {
    if (row.replyText === undefined || parseOptionQuestions(row.replyText)) return row;
    const { replyText: _laterReply, ...rest } = row;
    return rest;
  });
}
