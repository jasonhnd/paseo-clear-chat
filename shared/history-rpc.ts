import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { decisionOutcomeSchema } from "./answer-outcome";
import { projectlessAgentsInputSchema } from "./projectless-report";

/**
 * Contracts for the read-only history reader.
 *
 * Two questions cross the plugin boundary, and both carry the reader's own time zone: the
 * number of messages a person typed on each local day, and what those messages were on one
 * day. The daemon answers from Hermes's SQLite history without replaying a conversation, so
 * a day boundary must follow the reader's clock, not the daemon's.
 */

/** `YYYY-MM-DD`. The reader still filters rows by the zone day, so shape is all this checks. */
const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** `YYYY-MM`, a local month. */
const monthSchema = z.string().regex(/^\d{4}-\d{2}$/);

export const historyDaysInputSchema = z.object({
  timeZone: z.string().min(1).max(64),
  /** Project-less agents the client's app connection sees; omitted by older clients. */
  projectlessAgents: projectlessAgentsInputSchema,
});

export const historyDayCountSchema = z.object({
  day: daySchema,
  count: z.number().int().nonnegative(),
});

/**
 * One conversation's messages in one local month, counted from the same merged records
 * the day cells are drawn from. `lastAt` only breaks count ties in the "most talked-to"
 * list: the conversation that spoke more recently comes first.
 */
export const historyConversationMonthSchema = z.object({
  month: monthSchema,
  agentId: z.string(),
  title: z.string().nullable(),
  count: z.number().int().nonnegative(),
  lastAt: z.number().finite(),
});

/** How far the slow catch-up sweep still has to go, as the day view needs it. */
export const historyDecisionBackfillSchema = z.object({
  /** The first local day the sweep covers. */
  fromDay: daySchema,
  /** The latest day whose decisions may still be missing; null once the sweep is done. */
  pendingThroughDay: daySchema.nullable(),
});

export const historyDaysResultSchema = z.object({
  /** Only days with at least one message, oldest first. */
  days: z.array(historyDayCountSchema),
  firstDay: daySchema.nullable(),
  lastDay: daySchema.nullable(),
  /**
   * Per conversation, per month counts for the left panel. Optional so a host that
   * predates the left panel still answers; the client then marks the ranking incomplete.
   */
  conversationMonths: z.array(historyConversationMonthSchema).optional(),
  /**
   * Per day, how many questions the person answered. Optional so an earlier host still
   * answers; the client then draws no decision mark at all.
   */
  decisionDays: z.array(historyDayCountSchema).optional(),
  /**
   * The past days the sweep is still filling in. Optional so an earlier host still answers;
   * without it the screen shows no hint rather than claiming a day is complete.
   */
  decisionBackfill: historyDecisionBackfillSchema.optional(),
  /**
   * Some conversations of the last two days could not be read, or one decision shard could
   * not be read, so the decision list and its counts may be short. Optional.
   */
  decisionPartial: z.boolean().optional(),
  /** Conversations the fast path could read, and the ones it could not. */
  fastConversations: z.number().int().nonnegative(),
  slowConversationIds: z.array(z.string()),
  /** Hermes databases that were open but unreadable, named relative to the Hermes root. */
  skippedDatabases: z.array(z.string()),
  /** True when the conversation directory hit its page limit before the last page. */
  directoryPartial: z.boolean(),
  /** Rows from sessions this fast read did not complete (Hermes deleted or could not read them). */
  fromCache: z.number().int().nonnegative(),
  /** The archive could not be read or written; the answer is the fast read alone. */
  cacheError: z.boolean().optional(),
  /** UTC months where the size cap made new records count-only. */
  cacheFull: z.array(z.string()).optional(),
  readMs: z.number().nonnegative(),
});

export const historyDayInputSchema = z.object({
  day: daySchema,
  timeZone: z.string().min(1).max(64),
  /** Project-less agents the client's app connection sees; omitted by older clients. */
  projectlessAgents: projectlessAgentsInputSchema,
});

export const historyDayRowSchema = z.object({
  agentId: z.string(),
  /** Milliseconds since the epoch. */
  at: z.number().finite(),
  text: z.string(),
});

/** One message this answer counted but cannot list: the archive kept only its count. */
const historyDayCountedSchema = z.object({
  agentId: z.string(),
  /** Milliseconds since the epoch. */
  at: z.number().finite(),
});

/** The answer a change replaced: what the card held before the person changed it. */
const decisionAnswerBeforeSchema = z.object({
  letter: z.string().regex(/^[A-Z]$/),
  letters: z.array(z.string().regex(/^[A-Z]$/)).min(2).max(26).optional(),
  /** Milliseconds since the epoch of the replaced answer's message. */
  at: z.number().finite(),
});

/** The change that replaced an answer: the answer now, plus the replacement's decision key. */
const decisionAnswerAfterSchema = decisionAnswerBeforeSchema.extend({
  key: z.string().min(1).max(64),
});

/**
 * One question the person answered on that day. `unmatched` means the answer could not be
 * paired with a question on the card, so the question title and option text are absent and
 * only the words and the letter are kept.
 */
export const historyDecisionSchema = z.object({
  /** Milliseconds since the epoch of the person's message. */
  at: z.number().finite(),
  agentId: z.string(),
  /**
   * The repository root of the conversation's workspace, when the ledger recorded one. Every
   * worktree of one repository writes the same value, so the week view counts them as one
   * project. Optional so a record written before the field existed, or answered by an older
   * daemon, still parses; such a row falls back to `project`, then to Other.
   */
  projectRoot: z.string().nullable().optional(),
  /** The agent's working directory when the ledger recorded one; the fallback project name. */
  project: z.string().nullable().optional(),
  title: z.string().nullable(),
  question: z.number().int().nonnegative(),
  /** Set when a bare letter answered a card with several questions; the count of them. */
  ambiguousQuestions: z.number().int().positive().nullable().optional(),
  questionTitle: z.string().nullable(),
  letter: z.string().min(1).max(1),
  /** A multiple answer's letters in the order written; absent on single answers and on
   * records written before multiple selection existed. */
  letters: z.array(z.string().regex(/^[A-Z]$/)).min(2).max(26).optional(),
  optionText: z.string().nullable(),
  note: z.string().nullable(),
  source: z.enum(["card", "typed"]),
  /** The conversation's workspace belongs to no project (Paseo 0.22 project-less workspace). */
  projectless: z.literal(true).optional(),
  /**
   * The ledger keyed this record by a host message id, not only by its instant. The first
   * version offers "not a decision" only for such a record; absent on an older daemon's answer.
   */
  identified: z.literal(true).optional(),
  /** The ledger has a card-send ID, not just text shaped like a card answer. */
  cardSent: z.literal(true).optional(),
  outcome: decisionOutcomeSchema.optional().catch(undefined),
  unmatched: z.boolean(),
  /** The person's message, as it was sent. */
  text: z.string(),
  /** The ledger's identity for this record; a change points at an earlier record with it. */
  key: z.string().min(1).max(64).optional(),
  /** The key of the record this `Change answer` message replaced. */
  supersedes: z.string().min(1).max(64).optional(),
  /** The answer this change replaced, named for the week list. */
  changedFrom: decisionAnswerBeforeSchema.optional(),
  /** Set on the replaced answer; the day view names the change that replaced it. */
  supersededBy: decisionAnswerAfterSchema.optional(),
});

export const historyDayResultSchema = z.object({
  /** Newest first. */
  rows: z.array(historyDayRowSchema),
  /**
   * Records whose count is already in `history.days` but that have no text to list. On disk
   * the archive keeps the whole record, `{ key, sessionId, agentId, at }`, and drops only its
   * text; this answer names the conversation and the instant alone. A timeline row at the
   * same conversation and instant may be that record or a different message written in the
   * same millisecond, so a match is ambiguous rather than proof of the same message. Optional
   * so a host that predates it still answers.
   */
  counted: z.array(historyDayCountedSchema).optional(),
  /**
   * The questions the person answered on this day, newest first. Optional so a host that
   * predates the decision ledger still answers.
   */
  decisions: z.array(historyDecisionSchema).optional(),
  /**
   * The day's records the person marked "not a decision", newest first. They are left out of
   * `decisions` and of every count and export; the day view names them so one can be restored.
   * Optional: an older daemon never answers it, and the card then draws no excluded section.
   */
  excludedDecisions: z.array(historyDecisionSchema).optional(),
  /** True when the conversation directory hit its page limit before the last page. */
  directoryPartial: z.boolean(),
  /** Rows from sessions this fast read did not complete (Hermes deleted or could not read them). */
  fromCache: z.number().int().nonnegative(),
  /**
   * An archive shard this day needed could not be read, or held a record that is not a
   * record. The readable shards' rows and counts are still in the answer; the day is
   * possibly incomplete and is not cached.
   */
  cacheError: z.boolean().optional(),
  /** UTC months where the size cap made new records count-only. */
  cacheFull: z.array(z.string()).optional(),
});

export const historyDaysRpc = defineRpc({
  name: "history.days",
  input: historyDaysInputSchema,
  output: historyDaysResultSchema,
});

export const historyDayRpc = defineRpc({
  name: "history.day",
  input: historyDayInputSchema,
  output: historyDayResultSchema,
});

export type HistoryDaysInput = z.output<typeof historyDaysInputSchema>;
export type HistoryDayInput = z.output<typeof historyDayInputSchema>;
export type HistoryDayCount = z.output<typeof historyDayCountSchema>;
export type HistoryConversationMonth = z.output<typeof historyConversationMonthSchema>;
export type HistoryDaysResult = z.output<typeof historyDaysResultSchema>;
export type HistoryDayRow = z.output<typeof historyDayRowSchema>;
export type HistoryDecision = z.output<typeof historyDecisionSchema>;
export type HistoryDecisionBackfill = z.output<typeof historyDecisionBackfillSchema>;
export type HistoryDayResult = z.output<typeof historyDayResultSchema>;
