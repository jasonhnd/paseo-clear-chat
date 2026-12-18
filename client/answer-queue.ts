import type { PaseoAgentHandle } from "@getpaseo/client";
import { buildCardContexts, contextEntryFromTimeline, type CardTurnContext } from "./answer-context";
import { unansweredQuestionIn, unansweredTimelineEntry, type UnansweredQuestionRow } from "../shared/unanswered-questions";
import { parseOptionQuestions } from "../shared/option-questions";

export const QUEUE_RECEIPT_MS = 1_500;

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
export async function readQueueReply(handle: PaseoAgentHandle, allowRunning = false): Promise<QueueReply | null> {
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
  const entries = page.entries
    .filter(entry => !running || !activeTurn || entry.turnId !== activeTurn || entry.item.type !== "assistant_message")
    .map(unansweredTimelineEntry);
  const waiting = unansweredQuestionIn(entries);
  if (!waiting) return null;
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
    context = buildCardContexts(page.entries.map(contextEntryFromTimeline)).get(waiting.at);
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
