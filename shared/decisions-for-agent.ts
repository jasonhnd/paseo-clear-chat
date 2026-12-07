import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import {
  recallQuestionSchema,
  relatedDecisionSchema,
  RELATED_DECISION_LIMIT,
} from "./decision-recall";

const letter = z.string().regex(/^[A-Z]$/);

/**
 * "What this conversation decided" (the `Decided here` line) plus, when the card names its
 * project and its questions, "what this project decided elsewhere" (the `This project` line).
 *
 * The project and the question texts travel with the request because the relatedness rule is
 * a text comparison, and that comparison belongs on the daemon beside the project check: the
 * caller never filters rows itself. Both new inputs are optional so the same contract still
 * answers a caller that only wants this conversation's decisions, and the daemon then omits
 * the related fields entirely.
 */
export const decisionsForAgentRpc = defineRpc({
  name: "decisions.for-agent",
  input: z.object({
    agentId: z.string().min(1).max(256).refine(id => id.trim().length > 0),
    /** The agent's cwd from the host snapshot; a worktree is its own project. */
    project: z.string().min(1).max(4096).refine(value => value.trim().length > 0).optional(),
    /** The card's questions, as shown; required for the related line, absent on a plain read. */
    questions: z.array(recallQuestionSchema).min(1).max(50).optional(),
  }),
  output: z.object({
    decisions: z.array(z.object({
      key: z.string(),
      at: z.number().min(-8.64e15).max(8.64e15),
      questionText: z.string().nullable(),
      letter,
      letters: z.array(letter).min(2).max(26).optional(),
      optionText: z.string().nullable(),
    })),
    /** At most two decisions from other conversations in this project, newest first. */
    related: z.array(relatedDecisionSchema).max(RELATED_DECISION_LIMIT).optional(),
    /** Every distinct related decision, including the ones the two-item line left out. */
    relatedTotal: z.number().int().nonnegative().optional(),
  }),
});

export type DecisionsForAgentInput = z.output<typeof decisionsForAgentRpc.input>;
export type DecisionsForAgentResult = z.output<typeof decisionsForAgentRpc.output>;
