const { z } = require("zod");

// Draft schema from shared/settings.ts at 549b499, kept for shallow CI checkouts.
module.exports = ({ answerMessageIdSchema, answerTurnOutcomeSchema }) => z.object({
  schema: z.literal(1),
  replyText: z.string().optional(),
  choices: z.record(z.string(), z.string()).default({}),
  customDrafts: z.record(z.string(), z.string()).default({}),
  customOpen: z.record(z.string(), z.boolean()).default({}),
  /** Per-question Multiple overrides, explicit `true` and `false`; absent entries use the question's wording. */
  multi: z.record(z.string(), z.boolean()).optional(),
  activeQuestion: z.number().int().min(0).default(0),
  block: z.string().optional(),
  resumed: z.literal(true).optional(),
  interruptedSend: z.literal(true).optional(),
  pendingSendText: z.string().optional(),
  pendingSendPhase: z.enum(["holding", "sending"]).optional(),
  pendingSendAt: z.number().finite().optional(),
  pendingSendMessageId: answerMessageIdSchema.optional().catch(undefined),
  pendingSendChoices: z.record(z.string(), z.string()).optional(),
  ignoredAnswerTimes: z.array(z.number().finite()).optional(),
  sentAnswer: z.object({
    text: z.string(),
    sentAt: z.number().finite(),
    choices: z.record(z.string(), z.string()).default({}),
    answerAt: z.number().finite().optional(),
    messageId: answerMessageIdSchema.optional().catch(undefined),
    outcome: answerTurnOutcomeSchema.optional().catch(undefined),
  }).optional(),
  sendUnconfirmed: z.literal(true).optional(),
});
