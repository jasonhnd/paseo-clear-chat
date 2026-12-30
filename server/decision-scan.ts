import type { PaseoApi } from "@getpaseo/client";
import { hasCardSendId } from "../shared/history-card-answer";
import { readAnswerFollowup } from "../shared/answer-followup";
import {
  decisionLetters, decisionsFromExchange, MAX_REPLY_LOOKBACK, parseOptionQuestions, type DecisionRecord,
} from "../shared/decision-ledger";
import { classifyUserMessage, type ClassifiedMessage } from "../shared/user-message-kind";
import { summarizeAnswerTurn } from "./answer-outcomes";
import type { DecisionTurns } from "./decision-turns";
import { decisionKey } from "./history-archive";
import { listHistoryConversations } from "./history-conversations";
import { dropRejectedProjectlessAgents } from "./projectless-report-cache";
import type { HistoryConversation } from "./history-reader";
import type { ProjectlessReportAgent } from "../shared/projectless-report";
import { readWorkspaceRoots, workspaceProjectRoot, canonicalProjectPath, type WorkspaceRoots } from "./workspace-roots";
import { countTimelinePageRows, newTimelineRowBudget, timelineBudgetLeft } from "../shared/timeline-page-rows";

/**
 * Reads the last day or two of conversations and records what the person decided.
 *
 * The archive of "what I said" comes from Hermes's database, which stores the person's rows
 * only. A decision needs the agent reply that asked: the card a letter answered, with its
 * question title and option text. That reply lives in the conversation timeline, so this scan
 * opens the timeline of every conversation that was active in the window and pairs each
 * answer-shaped message with the nearest agent reply before it. The window is short on
 * purpose: a page-open merge of the message archive can cover all of history from one SQLite
 * pass, but a timeline read costs more per conversation than a whole database pass.
 *
 * A conversation whose timeline cannot be read is skipped whole: half a timeline could pair an
 * answer with the wrong reply, and a missing decision is better than a wrong one. A failed
 * directory read is reported to the caller, which keeps answering without decisions.
 */

export interface DecisionScanOptions {
  /** Milliseconds since the epoch; messages before it are not decisions of this scan. */
  from: number;
  /** A directory the caller already read, so one page open walks it once. */
  conversations?: readonly HistoryConversation[];
  /** Project-less agents the client reported, when this scan reads the directory itself. */
  projectlessAgents?: readonly ProjectlessReportAgent[];
  /**
   * `workspaceId -> repository root` for this scan. The caller that already listed the
   * workspaces passes its map; otherwise the scan reads it once, before the conversations.
   */
  workspaceRoots?: WorkspaceRoots;
  decisionTurns?: DecisionTurns;
  /** Exclusive upper bound. */
  until: number;
  /** Timeline pages read per conversation; 12 pages covers a long day of chat. */
  maxPages?: number;
  /**
   * The instant this scan must be done by. A page open passes a short one so a slow
   * conversation cannot hold the calendar; whatever was not read is reported, not assumed.
   */
  deadline?: number;
  log?: (message: string, error?: unknown) => void;
}

export interface DecisionScanResult {
  decisions: DecisionRecord[];
  /** Conversations whose timeline could not be read. */
  skipped: number;
  /** Conversations whose timeline was read only in part (page budget or deadline). */
  partial: number;
  /** Conversations the deadline left unopened. */
  deferred: number;
  /** Conversations the window made this scan open. */
  scanned: number;
  /** The conversation directory itself could not be read. */
  directoryError: boolean;
}

type Agents = PaseoApi["agents"];
type Timeline = ReturnType<Agents["ref"]>["timeline"];
type TimelinePage = Awaited<ReturnType<Timeline["refetch"]>>;
type Cursor = NonNullable<TimelinePage["startCursor"]>;
type Entry = TimelinePage["entries"][number];
type TurnEvidence = Pick<DecisionRecord, "turnId" | "outcome">;
type TerminalFact = ReturnType<ReturnType<DecisionTurns["terminalSnapshot"]>>;

interface TurnGroup {
  entries: Entry[];
  page: number;
  whole: boolean;
  fact: TerminalFact;
}

interface Turn extends TurnEvidence {
  at: number;
  seq: number;
  kind: "user" | "assistant";
  text: string;
  messageId: string | null;
  cardSent?: true;
  followup?: NonNullable<ReturnType<typeof readAnswerFollowup>>;
}

function warn(message: string, error?: unknown): void {
  try {
    console.warn(`[clear-chat] ${message}`, error ?? "");
  } catch {
    // Logging must never take the plugin down.
  }
}

/**
 * One conversation's turns, oldest first, back to at least the first turn before `from`.
 * `complete` says the read reached that instant; a page budget or a deadline that stopped it
 * early leaves it false, and a caller that needs the whole window must not treat the turns it
 * got as the whole answer.
 */
export interface TurnRead {
  turns: Turn[];
  complete: boolean;
  /**
   * Where an unfinished read resumes: the cursor that fetched the last page, so the next run
   * reads that page again. The overlap is what keeps a question and the answer above it in one
   * read when the batch boundary falls between them.
   */
  resumeCursor: Cursor | null;
  /** The stored cursor belongs to a timeline the host rebuilt; it must be dropped. */
  stale: boolean;
  /** A page call outlived the deadline: the read stopped waiting for it. */
  timedOut: boolean;
}

const TIMED_OUT = Symbol("timed-out");

/** Wait for `work`, but never past `deadline`; a late answer is ignored, not awaited. */
async function withinDeadline<T>(work: Promise<T>, deadline: number | undefined): Promise<T | typeof TIMED_OUT> {
  if (deadline === undefined) return work;
  const remaining = deadline - Date.now();
  if (remaining <= 0) return TIMED_OUT;
  let handle: ReturnType<typeof setTimeout> | undefined;
  const guard = new Promise<typeof TIMED_OUT>(resolve => {
    handle = setTimeout(() => resolve(TIMED_OUT), remaining);
  });
  // A rejection after the timeout still needs a handler, or the process sees it as unhandled.
  work.catch(() => undefined);
  try {
    return await Promise.race([work, guard]);
  } finally {
    if (handle !== undefined) clearTimeout(handle);
  }
}

export async function readTurns(
  agents: Agents, agentId: string, from: number, maxPages: number,
  deadline?: number, startCursor?: Cursor | null,
  outcomeContext?: { turns: DecisionTurns; cwd?: string | null },
): Promise<TurnRead | null> {
  const { timeline } = agents.ref(agentId);
  const turns: Turn[] = [];
  const messages = outcomeContext && new Map<Entry, Turn>();
  const groups = new Map<string, TurnGroup>();
  let reachedTail = !startCursor;
  let cursor: Cursor | undefined = startCursor ?? undefined;
  let timedOut = false;
  let resumeCursor: Cursor | null = startCursor ?? null;
  let stale = false;
  let oldest = Number.POSITIVE_INFINITY;
  let readFrom = from;
  let complete = false;
  const rowBudget = newTimelineRowBudget();
  for (let page = 0; ; page += 1) {
    if (!timelineBudgetLeft(rowBudget, maxPages, page)) break;
    if (deadline !== undefined && Date.now() >= deadline) break;
    // The cursor this page is fetched with; resuming from it re-reads this page next time.
    const pageCursor = cursor;
    const terminal = outcomeContext?.turns.terminalSnapshot();
    const whole = outcomeContext ? { wholeTurns: true } : {};
    let pending;
    try {
      pending = timeline.refetch(cursor
        ? { direction: "before", cursor, projection: "projected", ...whole }
        : { direction: "tail", projection: "projected", ...whole });
    } catch {
      return null;
    }
    const result = await withinDeadline(pending, deadline);
    if (result === TIMED_OUT) {
      // The page never arrived; the read is not complete and this conversation's caller must
      // treat it as unfinished rather than wait for a host that may be loading it from disk.
      timedOut = true;
      break;
    }
    if (result.error || result.gap) return null;
    if (result.staleCursor) {
      // The host rebuilt this conversation's timeline: the cursor can never work again, so the
      // caller has to drop it and read from the tail instead of retrying a dead position.
      stale = true;
      break;
    }
    countTimelinePageRows(rowBudget, result);
    if (page === 0 && result.hasNewer) reachedTail = false;
    for (const entry of result.entries) {
      const { turnId } = entry;
      if (terminal && turnId) {
        const group = groups.get(turnId);
        if (group) {
          group.entries.push(entry);
          // A split contradicts the whole-turn request, so the host has not certified
          // the joined projection. Keep the observed tools but do not claim a full list.
          group.whole &&= group.page === page && Number.isFinite(entry.seqStart);
        } else {
          groups.set(turnId, {
            entries: [entry], page, whole: reachedTail && Number.isFinite(entry.seqStart),
            // This is the newest page for the turn. A terminal hook arriving while it
            // was being fetched cannot certify that every tool we read was final.
            fact: terminal(agentId, turnId),
          });
        }
      }
      const at = Date.parse(entry.timestamp);
      if (!Number.isFinite(at)) continue;
      if (at < oldest) oldest = at;
      const { item } = entry;
      if (item.type !== "user_message" && item.type !== "assistant_message") continue;
      if (typeof item.text !== "string") continue;
      const clientMessageId = item.type === "user_message" ? item.clientMessageId : undefined;
      const followup = item.type === "user_message"
        ? readAnswerFollowup(clientMessageId, item.text) ?? readAnswerFollowup(item.messageId, item.text)
        : null;
      if (followup?.kind === "change" && at >= from && followup.at <= at) readFrom = Math.min(readFrom, followup.at);
      const message: Turn = {
        at,
        // A host that omits the sequence still gets a stable order: the timestamp decides,
        // and equal instants keep the order the timeline returned them in.
        seq: Number.isFinite(entry.seqStart) ? entry.seqStart : 0,
        kind: item.type === "user_message" ? "user" : "assistant",
        text: item.text,
        messageId: item.messageId ?? null,
        ...(followup ? { followup, messageId: item.messageId ?? clientMessageId ?? null } : {}),
        ...(item.type === "user_message" && hasCardSendId(item.clientMessageId) ? { cardSent: true as const } : {}),
      };
      turns.push(message);
      if (turnId) messages?.set(entry, message);
    }
    // A tagged change can point beyond the usual window. Keep the same page and time budgets.
    if (!result.hasOlder || oldest < readFrom) {
      complete = true;
      break;
    }
    const next = result.startCursor;
    if (!next || (cursor && next.epoch === cursor.epoch && next.seq >= cursor.seq)) break;
    cursor = next;
    resumeCursor = pageCursor ?? null;
  }
  if (outcomeContext && messages) {
    for (const [turnId, { entries, whole, fact }] of groups) {
      if (!fact && !outcomeContext.turns.isActive(agentId, turnId)) continue;
      entries.sort((a, b) => a.seqStart - b.seqStart);
      const opener = entries[0];
      // Only the first entry can open the turn. A later steered answer cannot borrow it.
      if (opener?.item.type !== "user_message" || !Number.isFinite(opener.seqStart)) continue;
      const message = messages.get(opener);
      if (!message) continue;
      message.turnId = turnId;
      if (fact) message.outcome = summarizeAnswerTurn(entries, fact, outcomeContext.cwd, true, whole);
    }
  }
  turns.sort((left, right) => left.at - right.at || left.seq - right.seq);
  return { turns, complete, resumeCursor: complete || stale ? null : resumeCursor, stale, timedOut };
}

/**
 * Every decision one conversation made inside the window (paired as rule 7 says).
 *
 * A `Change answer` message repeats the whole card. Its row for a question whose answer moved
 * carries `supersedes` (the earlier record's key) and `changedFrom` (that answer and its
 * instant), and the earlier record gains `supersededBy`; both records stay in the ledger. A
 * question the change left alone gets no new row at all. The earlier answer must be in this
 * read and must sit on the same card; when it is not, the change stays an independent record
 * rather than guessing which answer it replaced.
 */
export const REPLY_LOOKBACK = MAX_REPLY_LOOKBACK;

/**
 * The scan's one reading of a non-assistant turn: the person's own words or machine text.
 * Exposed so the rule can be pinned directly; the answer parser only reads from the start of
 * a message, so a row that opens with a host error prefix cannot also produce a decision row.
 */
export function readUserTurn(text: string): ClassifiedMessage {
  return classifyUserMessage(text);
}

/**
 * Two records name the same answer when the card offers the same letters and their option
 * texts agree. A change repeats the whole card, so the questions the person did not touch
 * must not turn into a second decision.
 */
function sameAnswer(left: DecisionRecord, right: DecisionRecord): boolean {
  if (left.unmatched || right.unmatched) return false;
  return decisionLetters(left).join(",") === decisionLetters(right).join(",")
    && (left.optionText ?? "") === (right.optionText ?? "");
}

/** The part of a record a change points at: its letters and the message's instant. */
function answerBefore(decision: DecisionRecord) {
  return {
    letter: decision.letter,
    ...(decision.letters && decision.letters.length > 1 ? { letters: [...decision.letters] } : {}),
    at: decision.at,
  };
}

export function decisionsOfConversation(
  conversation: { id: string; title?: string | null; cwd?: string | null; projectRoot?: string | null; projectless?: boolean },
  turns: readonly Turn[],
  from: number,
  until: number,
): DecisionRecord[] {
  const decisions: DecisionRecord[] = [];
  // The nearest few agent replies, newest first, and the reply the last matched answer used.
  // The barrier is that reply's own object, so a second message answering the same card still
  // reaches it, while an answer that paired with a different card stops the look-back there.
  const replies: Turn[] = [];
  const changeTargets = new Set(turns.flatMap(turn => turn.followup?.kind === "change" ? [turn.followup.at] : []));
  const targetReplies = new Map<number, string | null>();
  // The assistant turn behind each card instant. Two different replies at one instant cannot
  // be told apart, so that instant points at nothing and a change through it is left alone.
  const assistantAt = new Map<number, Turn | null>();
  // The latest answer recorded for each question of each card, in this read. A change names
  // the answer it replaced through this map; a question the change left alone stays here
  // unchanged, so a later change still points at the answer the person really edited.
  const answersByCard = new Map<Turn, Map<number, DecisionRecord>>();
  // The rows this call already appended, so superseding one updates that object instead of
  // appending a second copy with the same key.
  const emitted = new Set<DecisionRecord>();
  let barrier: Turn | null = null;
  const build = (turn: Turn, messageText: string, replyTexts: string[]): DecisionRecord[] => {
    return decisionsFromExchange({
      replyTexts,
      messageText,
      at: turn.at,
      agentId: conversation.id,
      project: conversation.cwd ?? null,
      projectRoot: conversation.projectRoot ?? null,
      ...(conversation.projectless ? { projectless: true } : {}),
      title: conversation.title ?? null,
      messageId: turn.messageId,
    }).map(row => ({
      ...row,
      text: turn.followup ? turn.text : row.text,
      ...(turn.cardSent ? { cardSent: true as const } : {}),
      ...(turn.turnId ? { turnId: turn.turnId } : {}), ...(turn.outcome ? { outcome: turn.outcome } : {}),
      key: decisionKey(row.agentId, row.messageId, row.at, row.question),
    }));
  };
  const remember = (card: Turn | null, rows: readonly DecisionRecord[]): void => {
    if (!card || rows.length === 0) return;
    let byQuestion = answersByCard.get(card);
    if (!byQuestion) {
      byQuestion = new Map();
      answersByCard.set(card, byQuestion);
    }
    for (const row of rows) {
      if (!row.unmatched) byQuestion.set(row.question, row);
    }
  };
  for (const turn of turns) {
    if (turn.kind === "assistant") {
      const seen = assistantAt.get(turn.at);
      if (seen === undefined) assistantAt.set(turn.at, turn);
      else if (seen !== null && seen.text !== turn.text) assistantAt.set(turn.at, null);
      if (changeTargets.has(turn.at)) {
        // A timestamp shared by different replies cannot safely identify the question.
        const previous = targetReplies.get(turn.at);
        targetReplies.set(turn.at, previous === undefined || previous === turn.text ? turn.text : null);
      }
      replies.unshift(turn);
      if (replies.length > REPLY_LOOKBACK + 1) {
        replies.pop();
        if (barrier !== null && !replies.includes(barrier)) barrier = null;
      }
      continue;
    }
    if (turn.followup) {
      const reply = turn.followup.kind === "change" ? targetReplies.get(turn.followup.at) : undefined;
      if (!reply || !parseOptionQuestions(reply)) continue;
      const rows = build(turn, turn.followup.body, [reply]);
      const card = assistantAt.get(turn.followup.at) ?? null;
      const inWindow = turn.at >= from && turn.at < until;
      const answered = card ? answersByCard.get(card) : undefined;
      for (const row of rows) {
        const original = answered?.get(row.question);
        const supersedable = original !== undefined && !original.unmatched && !row.unmatched;
        // The change repeats the whole card. A question whose answer did not move is not a
        // second decision: its original row stays, the ledger gains no duplicate.
        if (supersedable && sameAnswer(original, row)) continue;
        if (supersedable) {
          row.supersedes = original.key;
          row.changedFrom = answerBefore(original);
          if (inWindow) {
            const supersededBy = { key: row.key, ...answerBefore(row) };
            if (emitted.has(original)) {
              original.supersededBy = supersededBy;
            } else {
              const updated = { ...original, supersededBy };
              decisions.push(updated);
              emitted.add(updated);
            }
          }
        }
        if (inWindow) {
          decisions.push(row);
          emitted.add(row);
        }
        // Even a change before the window is remembered: a later change in this read may
        // chain to it, and its key is the same one the archive already holds.
        remember(card, [row]);
      }
      continue;
    }
    const classified = readUserTurn(turn.text);
    if (classified.kind !== "human") continue;
    // The barrier belongs to the conversation, not the window: an answer before the window
    // still stops a later answer from reaching past it. Only the recording is windowed.
    const limit = barrier !== null && replies.includes(barrier) ? replies.indexOf(barrier) + 1 : replies.length;
    const candidates = replies.slice(0, Math.min(REPLY_LOOKBACK + 1, limit));
    let cardIndex = -1;
    for (const [index, candidate] of candidates.entries()) {
      if (parseOptionQuestions(candidate.text)) {
        cardIndex = index;
        break;
      }
    }
    if (cardIndex >= 0) {
      const reachable = candidates.slice(0, cardIndex + 1);
      const rows = build(turn, classified.text, reachable.map(candidate => candidate.text));
      // Answers before the window are read only because a change reached back for this card;
      // remembering them lets that change name the answer it replaced.
      remember(candidates[cardIndex]!, rows);
      if (turn.at >= from && turn.at < until) {
        decisions.push(...rows);
        for (const row of rows) emitted.add(row);
      }
    } else if (turn.at >= from && turn.at < until) {
      const rows = build(turn, classified.text, candidates.map(candidate => candidate.text));
      decisions.push(...rows);
      for (const row of rows) emitted.add(row);
    }
    // Only an answer that found a card sets the barrier; one that found nothing names no card
    // and must not block the next message.
    if (cardIndex >= 0) barrier = candidates[cardIndex]!;
  }
  return decisions;
}

/**
 * The decisions the window's conversations made. Never throws: a host without the timeline
 * API, a failed directory read and a broken conversation all answer "nothing new" here, and
 * every other part of the history RPC keeps working.
 */
export async function collectDecisions(
  paseo: PaseoApi | null | undefined,
  options: DecisionScanOptions,
): Promise<DecisionScanResult> {
  const log = options.log ?? warn;
  const agents = paseo?.agents;
  if (!agents || typeof agents.ref !== "function") {
    return { decisions: [], skipped: 0, partial: 0, deferred: 0, scanned: 0, directoryError: false };
  }
  let conversations: readonly HistoryConversation[];
  if (options.conversations) {
    conversations = options.conversations;
  } else {
    try {
      const listed = await listHistoryConversations(paseo!, {
        projectlessAgents: options.projectlessAgents,
      });
      conversations = listed.conversations;
      if (listed.rejectedProjectlessIds?.length) {
        await dropRejectedProjectlessAgents(listed.rejectedProjectlessIds);
      }
    } catch (error) {
      log("could not read the conversation directory for decisions", error);
      return { decisions: [], skipped: 0, partial: 0, deferred: 0, scanned: 0, directoryError: true };
    }
  }
  const active = conversations.filter(conversation => conversation.lastActiveAt >= options.from);
  // The repository root of each workspace, read once: a scan walks hundreds of conversations
  // and the workspace list does not change between them. A host that cannot answer leaves an
  // empty map, and every conversation keeps its cwd as its project, exactly as before.
  const roots = options.workspaceRoots ?? await readWorkspaceRoots(paseo, log);
  const decisions: DecisionRecord[] = [];
  let skipped = 0;
  let partial = 0;
  let deferred = 0;
  let scanned = 0;
  for (const [index, conversation] of active.entries()) {
    if (options.deadline !== undefined && Date.now() >= options.deadline) {
      deferred = active.length - index;
      break;
    }
    scanned += 1;
    let read: TurnRead | null;
    try {
      read = await readTurns(agents, conversation.id, options.from, options.maxPages ?? 12, options.deadline, undefined,
        options.decisionTurns && { turns: options.decisionTurns, cwd: conversation.cwd });
    } catch (error) {
      log(`could not read the timeline of ${conversation.id} for decisions`, error);
      read = null;
    }
    if (!read) {
      skipped += 1;
      continue;
    }
    // A read that stopped at its page budget or outlived the deadline may be missing an
    // answer, so the day it covers is reported as possibly incomplete instead of settled.
    if (!read.complete) partial += 1;
    try {
      const projectRoot = workspaceProjectRoot(roots, conversation);
      // A git workspace keys its decisions by the root, so its cwd is only a legacy fallback
      // and stays as it was. Without a root the cwd is the project itself, so it is resolved
      // once; readers resolve the card's request the same way, and a new record then meets it.
      const projectCwd = projectRoot
        ? conversation.cwd
        : await canonicalProjectPath(conversation.cwd) ?? conversation.cwd;
      decisions.push(...decisionsOfConversation(
        { ...conversation, cwd: projectCwd, projectRoot },
        read.turns, options.from, options.until,
      ));
    } catch (error) {
      log(`could not pair answers in ${conversation.id}`, error);
      skipped += 1;
    }
  }
  return { decisions, skipped, partial, deferred, scanned, directoryError: false };
}
