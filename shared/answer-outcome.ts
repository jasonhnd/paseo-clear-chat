import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const ANSWER_OUTCOME_HISTORY_LIMIT = 200;
export const ANSWER_OUTCOME_PATH_LIMIT = 3;

export const answerOutcomePathSchema = z.string().min(1).max(4096)
  .regex(/^(?![\\/]|[a-z]:)[^\u0000-\u001f\u007f-\u009f\u2028\u2029]+(?![\s\S])/i);

const MAX_TIME = 8.64e15;
const messageIdPattern = /^clear-chat-answer:(0|[1-9][0-9]{0,15}):[a-z0-9-]+(?![\s\S])/;
export const answerMessageIdSchema = z.string().max(128).refine(id => answerCardTime(id) !== undefined);
// Paseo's agent manager uses GUIDs, including for imported or resumed agents.
export const answerAgentIdSchema = z.guid().length(36);

export function answerMessageId(cardAt: number): string | undefined {
  if (!Number.isSafeInteger(cardAt) || cardAt < 0 || cardAt > MAX_TIME) return undefined;
  const nonce = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `clear-chat-answer:${cardAt}:${nonce}`;
}

export function answerCardTime(messageId: string): number | undefined {
  if (messageId.length > 128) return undefined;
  const digits = messageIdPattern.exec(messageId)?.[1];
  const at = Number(digits);
  return Number.isSafeInteger(at) && at <= MAX_TIME ? at : undefined;
}

// Only fixed, reviewed strings may reach a receipt. A shape check on arbitrary
// provider codes is not sufficient: filenames and secrets can look like codes.
const failureCodes = z.enum(["ENOENT", "EACCES", "EPERM", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "E_COMMAND_FAILED"]);
const failureSummaries = z.enum([
  "Timed out", "Rate limit exceeded", "Provider unavailable", "Internal server error",
  "Connection reset by peer", "Model overloaded, try again later", "Context length exceeded",
]);

export function safeAnswerFailure(error?: { message?: string; code?: string }): string | undefined {
  const code = failureCodes.safeParse(error?.code).data;
  const message = typeof error?.message === "string" ? error.message.slice(0, 121) : "";
  const firstLineEnd = message.search(/[\r\n\u2028\u2029]/);
  // Do not recognize a summary made by truncating an untrusted line.
  const line = firstLineEnd === -1 ? (message.length <= 120 ? message : "") : message.slice(0, firstLineEnd);
  return code ?? failureSummaries.safeParse(line.trim()).data;
}

export const answerTurnOutcomeSchema = z.object({
  turnId: z.string().min(1),
  kind: z.enum(["completed", "failed", "canceled"]),
  at: z.number().int().positive().max(MAX_TIME),
  files: z.number().int().nonnegative().optional(),
  // Undefined is legacy or unobserved. Null means the file projection was incomplete.
  filePaths: z.array(answerOutcomePathSchema).max(ANSWER_OUTCOME_PATH_LIMIT).nullable().optional(),
  commands: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  failedCommands: z.number().int().nonnegative(),
  error: z.string().min(1).max(120).optional(),
}).refine(outcome => outcome.failedCommands <= outcome.commands && outcome.failedCommands <= outcome.failed)
  // A valid total includes names that could not be displayed. An empty list still means zero.
  .refine(({ filePaths, files }) => !filePaths || (files !== undefined
    && (filePaths.length === 0 ? files === 0 : filePaths.length <= files)))
  .transform(({ error, ...outcome }): typeof outcome & { error?: string } => {
    // Saved drafts and event payloads may predate the allowlist. Never reuse free text.
    const safe = outcome.kind === "failed" ? failureCodes.safeParse(error).data ?? failureSummaries.safeParse(error).data : undefined;
    return safe ? { ...outcome, error: safe } : outcome;
  });

export type AnswerTurnOutcome = z.output<typeof answerTurnOutcomeSchema>;

export const decisionOutcomeSchema = z.union([
  z.object({ kind: z.literal("inProgress") }),
  answerTurnOutcomeSchema,
]);
export type DecisionOutcome = z.output<typeof decisionOutcomeSchema>;

export const answerOutcomes = defineSubscription({
  name: "answers.outcomes",
  input: z.object({}),
  event: z.object({
    agentId: answerAgentIdSchema,
    messageId: answerMessageIdSchema,
    outcome: answerTurnOutcomeSchema,
  }),
});

/** The client registers a card send before the message leaves, so the daemon only reads the
 * timeline for turns that may carry an answer this feature sent. */
export const answerSentRpc = defineRpc({
  name: "answers.sent",
  input: z.object({ agentId: answerAgentIdSchema, messageId: answerMessageIdSchema }),
  output: z.object({ accepted: z.boolean() }),
});

export type AnswerOutcomeEvent = z.output<typeof answerOutcomes.event>;
