import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** The timeline item kind and version this plugin appends and renders. */
export const TURN_TPS_KIND = "turn-tps";
export const TURN_TPS_VERSION = 1;
export const TURN_TPS_PLUGIN_ID = "clear-chat";
export const TURN_TPS_ITEM_ID_PREFIX = "turn-tps:";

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

/** Strict data: only the two positive integers a reading is made of. */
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

export function turnTpsItemId(turnKey: string): string {
  return TURN_TPS_ITEM_ID_PREFIX + turnKey;
}

/**
 * Appends one turn's token/speed reading to that agent's timeline. The kind, version and
 * data shape are fixed by the server; the client only names the agent, turn and two numbers.
 *
 * Host plugin RPC handlers receive no caller identity (PluginHandlerContext has only
 * `paseo`), so the server cannot prove the caller is that agent's own client. The RPC itself
 * requires daemon.manage on the connecting client; the handler still checks the agent's
 * workspace is visible, the turn is a real assistant row, and one reading per turn.
 */
export const turnTpsAppendRpc = defineRpc({
  name: "turn-tps.append",
  input: turnTpsAppendInputSchema,
  output: z.object({ appended: z.boolean() }),
});
