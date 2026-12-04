import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const letter = z.string().regex(/^[A-Z]$/);

export const decisionsForAgentRpc = defineRpc({
  name: "decisions.for-agent",
  input: z.object({ agentId: z.string().min(1).max(256).refine(id => id.trim().length > 0) }),
  output: z.object({
    decisions: z.array(z.object({
      key: z.string(),
      at: z.number().min(-8.64e15).max(8.64e15),
      questionText: z.string().nullable(),
      letter,
      letters: z.array(letter).min(2).max(26).optional(),
      optionText: z.string().nullable(),
    })),
  }),
});

export type DecisionsForAgentInput = z.output<typeof decisionsForAgentRpc.input>;
export type DecisionsForAgentResult = z.output<typeof decisionsForAgentRpc.output>;
