import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const ANSWER_OUTCOME_HISTORY_LIMIT = 200;

const messageIdPattern = /^clear-chat-answer:([0-9]+):[a-z0-9-]+$/;
export const answerMessageIdSchema = z.string().max(128).regex(messageIdPattern);

export function answerMessageId(cardAt: number): string | undefined {
  if (!Number.isSafeInteger(cardAt) || cardAt < 0) return undefined;
  const nonce = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `clear-chat-answer:${cardAt}:${nonce}`;
}

export function answerCardTime(messageId: string): number | undefined {
  const digits = messageIdPattern.exec(messageId)?.[1];
  const at = Number(digits);
  return Number.isSafeInteger(at) ? at : undefined;
}

export const answerTurnOutcomeSchema = z.object({
  turnId: z.string().min(1),
  kind: z.enum(["completed", "failed", "canceled"]),
  at: z.number().int().positive().max(8.64e15),
  files: z.number().int().nonnegative(),
  commands: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  failedCommands: z.number().int().nonnegative(),
  error: z.string().min(1).max(120).optional(),
});

export type AnswerTurnOutcome = z.output<typeof answerTurnOutcomeSchema>;

export const answerOutcomes = defineSubscription({
  name: "answers.outcomes",
  input: z.object({}),
  event: z.object({
    agentId: z.string().min(1),
    messageId: answerMessageIdSchema,
    outcome: answerTurnOutcomeSchema,
  }),
});

/** The client registers a card send before the message leaves, so the daemon only reads the
 * timeline for turns that may carry an answer this feature sent. */
export const answerSentRpc = defineRpc({
  name: "answers.sent",
  input: z.object({ agentId: z.string().min(1), messageId: answerMessageIdSchema }),
  output: z.object({}),
});

export type AnswerOutcomeEvent = z.output<typeof answerOutcomes.event>;
