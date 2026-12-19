import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { projectlessAgentsInputSchema } from "./projectless-report";
import { questionTitles } from "./decision-ledger";
import { parseOptionQuestions, type OptionQuestion } from "./option-questions";
import { pendingApprovalRowSchema } from "./pending-approvals";
import type { QuestionOptionPreview } from "./question-notifications";
import { isHostAssistantNotice } from "./envelope";
import { classifyUserMessage } from "./user-message-kind";

/**
 * "Unanswered questions" rules (v2).
 *
 * Scope: the conversations the "What I said" page already lists and their foreground children.
 *
 * 1. The directory includes foreground children with a live parent. They are shown below
 *    the parent and counted in its workspace, but keep their own conversation identity.
 *    Background helpers and archived conversations are out of scope. A candidate's latest
 *    activity - its last user message or the host's own update stamp, whichever is later -
 *    is within the last seven days. A host that touches `updatedAt` for a model or mode
 *    change can therefore re-enter an old conversation; the activity stamp is accepted as
 *    the host reports it.
 * 2. A conversation has an unanswered question set when all of these hold:
 *    - walking back from the end of the latest timeline page, skipping host envelopes and
 *      host error notices, the newest agent reply that is recognized by the shared
 *      option-card reader (`parseOptionQuestions`) is found, and
 *    - no human user message stands between that reply and the end of the page. Any human
 *      user message after it counts as a response, whether or not it answers a question;
 *      machine envelopes are not the person's messages and do not count. Assistant replies
 *      after it that carry no lettered questions do not end the wait, and the walk stops
 *      at the newest reply that carried questions. A reader who has spoken since a reply
 *      does not bring an earlier card back.
 *    - that reply's turn has ended: the directory says the agent is not `running`. `error`,
 *      `closed`, `idle` and `initializing` all count as not running.
 *    A conversation whose replies after its last human message carry no recognized lettered
 *    questions is not listed.
 * 3. A question set whose card the person dismissed with "Not options" is not listed. That
 *    state lives in the client's preferences, so the client removes those rows after the
 *    answer arrives; the server never guesses it. The client also subscribes to the
 *    answer-card sessions, so a dismissal is reflected without waiting for the next poll.
 *    The stored dismissal list keeps the newest 100 entries (the existing settings cap), so
 *    a dismissal older than that can reappear.
 * 4. A card whose send is still counting down (or is being sent) is not listed either.
 *    That state lives in the client's answer-card sessions, which the block subscribes to.
 *    A countdown a reload stopped has no deadline and sends nothing, so that card is
 *    waiting again.
 * 5. Display: one row per conversation with the conversation title, the number of
 *    questions, the first question's title (shortened for display) and how long it has
 *    waited, measured from the reply that asked. Rows sort longest wait first. Every count
 *    surface - the row title, the sidebar total and the workspace badge - counts
 *    conversations, not questions: one conversation is one, however many questions it
 *    carries. The wait label follows the answer card's own one-minute clock and its
 *    thirty-minute danger emphasis while the page stays open.
 *    With no rows, the block shows the scan scope after a complete read. Otherwise it
 *    keeps the failed, stale, unchecked-count or partial notice in that order. It names
 *    up to three unchecked conversations and can retry just the unchecked set. With rows,
 *    the scan scope is available from an info toggle.
 * 6. Budget: one latest-page read per candidate and 1.5 seconds is a hard ceiling for the
 *    whole answer. The directory listing and every timeline read are raced against the
 *    deadline, and at most four reads run at once across the whole process: this RPC and the
 *    notification scan share the same four lanes, and time a scan spends queued for a lane
 *    counts against its own deadline. A lane belongs to the host read, not to the answer that
 *    asked for it: a read the answer stopped waiting for keeps its lane until the host answers
 *    it or the host's own request timeout ends, and a later scan shares that same read instead
 *    of starting a duplicate, so two overlapping scans never put more than four reads on the
 *    daemon and a hung conversation occupies one lane, not one per scan. One read may take at
 *    most one second (less when the deadline is nearer), so a read that hangs occupies one lane
 *    while the other lanes keep reading the candidates behind it. A read that hits its cap is
 *    named in `unchecked`, its conversation moves behind the others for the next minute, and
 *    the answer stops waiting for it rather than reusing it. A candidate the deadline leaves
 *    unread, including one the cooldown moved behind the others, is named in `unchecked` too.
 *    A directory listing that loses leaves `directoryPartial` true. The cache key is the page
 *    fingerprint
 *    (last row's host identity, timestamp, page count and host epoch) plus a hash of the
 *    last agent reply's text, so an unchanged page is not parsed again but an in-place
 *    rewrite is. A refresh that fails keeps the last rows and marks them stale instead of
 *    presenting them as current.
 * 7. Not in this feature: an ignore control, notifications, or answering from this list.
 *    Sidebar counts are a separate client surface (`client/unanswered-badges.ts`) that
 *    reads this answer unchanged.
 */

/** Seven days of activity, measured as a rolling window from the daemon's clock. */
export const UNANSWERED_ACTIVE_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** One latest-page read per candidate; the whole answer stops at this budget. */
export const UNANSWERED_BUDGET_MS = 1500;
/** Longest one timeline read may take, unless the whole answer's deadline is nearer. */
export const UNANSWERED_READ_CAP_MS = 1_000;
/** Timeline reads one scan may run at the same time. */
export const UNANSWERED_READ_LANES = 4;
/** A conversation whose read hit its cap is read behind the others for this long. */
export const UNANSWERED_READ_RETRY_MS = 60_000;
/** Conversations kept in the fingerprint cache, mirroring the timeline search cache. */
export const UNANSWERED_CACHE_LIMIT = 64;
/** Longest first-question title the row shows before an ellipsis. */
export const UNANSWERED_TITLE_MAX = 60;

/**
 * One row of the latest timeline page, reduced to what the rules need. The server builds
 * this from the host's projected entries; tests build it directly.
 */
export interface UnansweredTimelineEntry {
  kind: "user" | "assistant" | "other";
  /** Milliseconds since the epoch; 0 when the row's timestamp could not be read. */
  at: number;
  /** The reply text for an assistant row, or the sent text for a user row. */
  text?: string;
  /**
   * A user row written by the person rather than automation. Absent is treated as human:
   * a caller that cannot classify a message must not let it hide an unanswered question.
   */
  human?: boolean;
}

/** Reduce a projected host row to the facts used by the scan and the queue's send check. */
export function unansweredTimelineEntry(entry: {
  timestamp: string;
  item: { type: string; text?: unknown };
}): UnansweredTimelineEntry {
  const parsed = Date.parse(entry.timestamp);
  const at = Number.isFinite(parsed) ? parsed : 0;
  const { type, text } = entry.item;
  if (type === "assistant_message" && typeof text === "string" && !isHostAssistantNotice(text)) {
    return { kind: "assistant", at, text };
  }
  if (type === "user_message" && typeof text === "string") {
    const message = classifyUserMessage(text);
    return { kind: "user", at, text: message.text, human: message.kind === "human" };
  }
  return { kind: "other", at };
}

/** The reply that asked, as the row and the cache keep it. */
export interface UnansweredReply {
  /** Milliseconds of the reply that asked. */
  at: number;
  questionCount: number;
  /** The first question's title; may be empty when the card had no title line. */
  firstQuestionTitle: string;
  /** Internal daemon projection, not part of the unanswered RPC. */
  firstQuestionOptionPreviews?: readonly QuestionOptionPreview[];
}

/**
 * The unanswered question set at the end of one latest-page read, or null.
 *
 * The newest assistant row that is the model's own reply and carries lettered questions is
 * the reply considered, provided no human user message stands after it. A host notice row
 * (a failed turn's `[System Error] …` or a failed out-of-band command's `[Error] …`) is not
 * the model's words: it is skipped, and prose assistant replies after the asking reply are
 * skipped too while the reader has not spoken. A human user row after the asking reply ends
 * the wait, whether or not it answers a question; an earlier card behind it is never
 * revived. A user row that opens with one of those host prefixes is still the person. Only
 * the shared option-card reader decides whether a reply carries lettered questions.
 */
export function unansweredQuestionIn(
  entries: readonly UnansweredTimelineEntry[],
  previewOptions?: (options: Readonly<OptionQuestion["options"]>) => readonly QuestionOptionPreview[],
): UnansweredReply | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind === "user" && entry.human !== false) return null;
    // A caller may hand over a row that still carries host text; the mapper above already
    // drops these, and this check keeps the rule true for direct callers too.
    if (entry.kind !== "assistant" || typeof entry.text !== "string" || isHostAssistantNotice(entry.text)) continue;
    const set = parseOptionQuestions(entry.text);
    if (!set) continue;
    if (!Number.isFinite(entry.at) || entry.at <= 0) return null;
    const first = set.questions[0];
    if (!first) return null;
    // The bold `**1）…**` line an agent writes above its options is the title the person
    // reads on the card; the ledger's own title reader decides it, with the parsed question's
    // first sentence as the fallback.
    const title = questionTitles(entry.text, set)[0] ?? first.title;
    return {
      at: entry.at,
      questionCount: set.questions.length,
      firstQuestionTitle: plainTitle(title),
      ...(previewOptions ? { firstQuestionOptionPreviews: previewOptions(first.options) } : {}),
    };
  }
  return null;
}

/** A fallback title may still carry the caller's bold markers; the row shows plain text. */
function plainTitle(text: string): string {
  const trimmed = text.trim();
  const bold = /^\*\*([\s\S]*?)\*\*$/.exec(trimmed);
  return (bold ? bold[1]! : trimmed).trim();
}

/**
 * How a non-running agent's status reads on the answer queue.
 *
 * `error` means the agent stopped before the answer (`Agent stopped`); `closed` means the
 * conversation was closed (`Conversation closed`). `idle` and `initializing` are ordinary
 * waiting states, and a host that reports no status keeps today's behavior. The queue still
 * lists the row and still allows the send: the state is a warning, not a guarantee, because
 * a closed conversation may be woken by a new message and an error may be temporary.
 */
export type UnansweredAgentStop = "stopped" | "closed";

/** The warning an agent status carries on the queue, or null for an ordinary wait. */
export function unansweredAgentStop(status: string | null | undefined): UnansweredAgentStop | null {
  if (status === "error") return "stopped";
  if (status === "closed") return "closed";
  return null;
}

/** The directory facts the scope rules read. */
export interface UnansweredConversationFacts {
  /** Milliseconds of the latest activity (last user message or host update stamp). */
  activityAt: number;
  /** Milliseconds the host archived it, or null/absent when it is not archived. */
  archivedAt?: number | null;
  /** The host's agent status; `running` means the turn has not ended. */
  status?: string | null;
}

/**
 * True when the conversation is in scope: not archived, its agent is not running, and its
 * latest activity is inside the seven-day window. An activity stamp the directory could not
 * parse (0) is never treated as recent.
 */
export function unansweredDirectoryCandidate(
  conversation: UnansweredConversationFacts,
  now: number,
): boolean {
  if (conversation.archivedAt !== undefined && conversation.archivedAt !== null) return false;
  if (conversation.status === "running") return false;
  if (!Number.isFinite(now) || !Number.isFinite(conversation.activityAt) || conversation.activityAt <= 0) {
    return false;
  }
  return now - conversation.activityAt <= UNANSWERED_ACTIVE_WINDOW_MS;
}

/** One answer card's identity: the conversation and the reply time that asked. */
export interface UnansweredCardKey {
  agentId: string;
  at: number;
}

/** One row the daemon found, before the client's own dismiss and send state apply. */
export interface UnansweredQuestionRow {
  agentId: string;
  title: string | null;
  /** Milliseconds of the agent reply that asked. */
  askedAt: number;
  questionCount: number;
  firstQuestionTitle: string;
  /** Exact question identity, returned only for the answer queue. */
  replyText?: string;
  /** Hash of the reply text; with `agentId` and `lastUserMessageAt` it names one reply
   *  across a host replay (the reminder snooze keys on it). */
  replyFingerprint?: string;
  /** The directory's latest user message, for the same stable reply identity. */
  lastUserMessageAt?: number | null;
  /** For a child, the parent's visible workspace, never the child's own workspace.
   *  The host workspace of the conversation is what the reminder snooze is keyed by (rule 13). */
  workspaceId?: string | null;
  /** Display grouping only. Opening and answering always use agentId. */
  parent?: { agentId: string; title: string | null };
  /** The child's actual workspace, for its composer pill. Never a badge destination. */
  conversationWorkspaceId?: string | null;
  /**
   * The host's agent status at scan time. `error` and `closed` mean the agent stopped
   * before the answer; the queue shows that instead of pretending the send is ordinary.
   * Absent on older daemons, which then draw no warning.
   */
  status?: string | null;
}

/** A conversation that could not be read inside the budget. */
export interface UnansweredConversation {
  agentId: string;
  title: string | null;
  /** The workspace the directory listing gave it. Absent on older daemons, where the
   *  client says the ownership is unknown instead of filing it under another project. */
  workspaceId?: string | null;
}

function hasCardKey(keys: readonly UnansweredCardKey[], row: UnansweredQuestionRow): boolean {
  return keys.some(key => key.agentId === row.agentId && key.at === row.askedAt);
}

/**
 * Rows the page may show: the daemon's rows minus the cards the person dismissed with
 * "Not options" and minus the cards whose send is still counting down or in flight.
 */
export function visibleUnansweredRows(
  rows: readonly UnansweredQuestionRow[],
  dismissed: readonly UnansweredCardKey[],
  pending: readonly UnansweredCardKey[],
): UnansweredQuestionRow[] {
  return rows.filter(row => !hasCardKey(dismissed, row) && !hasCardKey(pending, row));
}

/** Longest wait first; the conversation id breaks a tie so two polls agree. */
export function sortUnansweredRows<T extends UnansweredQuestionRow>(rows: readonly T[]): T[] {
  return [...rows].sort((left, right) => left.askedAt - right.askedAt
    || (left.agentId < right.agentId ? -1 : left.agentId > right.agentId ? 1 : 0));
}

/**
 * The first question's title on one line, shortened to `UNANSWERED_TITLE_MAX` code points.
 * Line breaks and runs of whitespace collapse first, so a multi-line title stays readable.
 */
export function unansweredTitlePreview(text: string, max: number = UNANSWERED_TITLE_MAX): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const characters = [...flat];
  return characters.length > max ? `${characters.slice(0, max).join("")}…` : flat;
}

/**
 * The `history.unanswered` contract.
 *
 * The daemon reads the conversation directory and one latest timeline page per candidate.
 * No message text crosses the boundary: a row carries the conversation id and title, the
 * reply time, the question count, the first question's title, the reply-text hash and the
 * directory's last user message. The hash and stamp let a client key a reminder snooze on a
 * reply identity that a host replay does not rewrite. The client owns the two
 * states only it can know (a dismissed card and a card still counting down), so they are
 * not in this answer.
 */
export const unansweredQuestionsInputSchema = z.object({
  /**
   * A turn or permission state changed and the caller needs a new directory snapshot.
   */
  fresh: z.boolean().optional(),
  /** Previously displayed approvals to recheck by ID if the directory cannot confirm them. */
  knownApprovalIds: z.array(z.string()).optional(),
  /** The explicitly opened queue checks live conversations regardless of activity age. */
  queue: z.literal(true).optional(),
  /** On a retry, give previously unchecked conversations the first available read lanes. */
  queueUnchecked: z.array(z.string()).max(10_000).optional(),
  /** Recheck only these conversations in the recent question scan, without scanning approvals. */
  recheckAgentIds: z.array(z.string()).max(20_000).optional(),
  /** Recheck only these conversations while keeping the queue's whole-live-directory scope.
   *  The queue uses this instead of `recheckAgentIds`, which turns queue mode off. */
  queueRecheckAgentIds: z.array(z.string()).max(10_000).optional(),
  /** Project-less agents the client's app connection sees; omitted by older clients. */
  projectlessAgents: projectlessAgentsInputSchema,
});

export type UnansweredQuestionsInput = z.input<typeof unansweredQuestionsInputSchema>;

export const unansweredQuestionRowSchema = z.object({
  agentId: z.string(),
  /** The conversation's title at read time. */
  title: z.string().nullable(),
  /** Milliseconds of the agent reply that asked. */
  askedAt: z.number().finite(),
  /** How many questions the reply carried. */
  questionCount: z.number().int().positive(),
  /** The first question's title, uncut; the client shortens it for display. */
  firstQuestionTitle: z.string(),
  replyText: z.string().optional(),
  /** The reply-text hash and the directory's user message: a replay-stable reply identity. */
  replyFingerprint: z.string().optional(),
  lastUserMessageAt: z.number().finite().nullable().optional(),
  /** The workspace a reminder snooze is keyed by; null when the host did not name one. */
  workspaceId: z.string().nullable().optional(),
  parent: z.object({ agentId: z.string(), title: z.string().nullable() }).optional(),
  conversationWorkspaceId: z.string().nullable().optional(),
  /** Scan-time agent status; an older daemon omits it and the client draws no warning. */
  status: z.string().nullable().optional(),
});

export const unansweredConversationSchema = z.object({
  agentId: z.string(),
  title: z.string().nullable(),
  workspaceId: z.string().nullable().optional(),
});

export const unansweredQuestionsResultSchema = z.object({
  /** Longest wait first. */
  rows: z.array(unansweredQuestionRowSchema),
  /** One row per agent blocked on an approval, independent of its timeline or status. */
  permissions: z.array(pendingApprovalRowSchema).optional(),
  /** Agents examined for approvals when the directory is incomplete. */
  approvalCheckedConversations: z.array(z.string()).optional(),
  /** Candidates the budget, a failed read or a stale page left unchecked. */
  unchecked: z.array(unansweredConversationSchema).default([]),
  /**
   * Conversations whose latest page was read successfully. A conversation named here
   * without a row has no waiting reply any more; the client may drop its last row.
   */
  checkedConversations: z.array(z.string()).default([]),
  /**
   * Every eligible conversation in this answer's scope (the whole candidate window, or
   * only the requested IDs for a recheck). A complete listing can rule out an omitted
   * conversation within that scope. An absent list cannot rule out any conversation.
   */
  listedConversations: z.array(z.string()).optional(),
  /** The directory stopped at its page or time limit, so the candidate list may be short. */
  directoryPartial: z.boolean().default(false),
  /** The host has no timeline API. */
  unsupported: z.boolean().default(false),
  /** Milliseconds the reads took. */
  readMs: z.number().nonnegative().default(0),
  /**
   * The instant (daemon clock) the scan behind this answer started. An answer older than
   * the one a client already holds must not replace it: a reused or late answer could
   * otherwise bring back a question the person already answered. Absent on older daemons.
   */
  generatedAt: z.number().finite().optional(),
});

export const historyUnansweredRpc = defineRpc({
  name: "history.unanswered",
  input: unansweredQuestionsInputSchema,
  output: unansweredQuestionsResultSchema,
});

export type UnansweredQuestionsResult = z.output<typeof unansweredQuestionsResultSchema>;
