import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** The timeline item kind and version the previous release appended; the renderer still hides old rows. */
export const TURN_TPS_KIND = "turn-tps";
export const TURN_TPS_VERSION = 1;

export const MAX_TURN_TOKENS = 1_000_000_000;
export const MAX_TURN_TPS = 100_000_000;
const MAX_TIME = 8.64e15;

/** The turn key is the assistant row's epoch-millisecond timestamp, as digits. */
export const turnTpsTurnKeySchema = z.string()
  .regex(/^(0|[1-9][0-9]{0,15})$/)
  .refine(value => {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= MAX_TIME;
  });

/** Strict data: only the two positive integers an old reading row may carry. */
export const turnTpsDataSchema = z.object({
  tokens: z.number().int().positive().max(MAX_TURN_TOKENS),
  tps: z.number().int().positive().max(MAX_TURN_TPS),
}).strict();

export const turnTpsAppendInputSchema = z.object({
  agentId: z.guid().length(36),
  turnKey: turnTpsTurnKeySchema,
  tokens: z.number().int().positive().max(MAX_TURN_TOKENS),
  tps: z.number().int().positive().max(MAX_TURN_TPS),
}).strict();

export type TurnTpsAppendInput = z.output<typeof turnTpsAppendInputSchema>;

/**
 * Retired write path. The previous release appended one `turn-tps` row per finished turn so the line
 * would stay in the conversation; plugins that read the raw timeline (such as better-paseo
 * 1.9.0) treat the last row of a turn as the turn boundary. Current releases write no timeline row:
 * the RPC stays registered as a validated no-op, so a still-loaded older client gets a clean
 * `{ appended: false }` instead of an unknown-method error.
 */
export const turnTpsAppendRpc = defineRpc({
  name: "turn-tps.append",
  input: turnTpsAppendInputSchema,
  output: z.object({ appended: z.boolean() }),
});
