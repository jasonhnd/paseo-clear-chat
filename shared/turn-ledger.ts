import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Per-turn token counts read from the Hermes session ledger (`state.db` sessions rows).
 *
 * The server samples the session's cumulative `output_tokens` when a turn starts and when
 * it ends; the reading is the difference between the two settled reads. The client asks for
 * every reading of one agent and maps each by its turn id to the timeline reply row.
 */

export const MAX_LEDGER_TURN_TOKENS = 1_000_000_000;
const MAX_TIME = 8.64e15;
const MAX_TURN_ID = 128;
const MAX_AGENT_ID = 128;

/** One settled turn reading: positive output tokens and that turn's wall clock. */
export const turnLedgerTurnSchema = z.object({
  turnId: z.string().min(1).max(MAX_TURN_ID),
  tokens: z.number().int().positive().max(MAX_LEDGER_TURN_TOKENS),
  durationMs: z.number().int().nonnegative().max(MAX_TIME),
}).strict();

export const turnLedgerInputSchema = z.object({
  agentId: z.string().min(1).max(MAX_AGENT_ID).refine(id => id.trim().length > 0),
  /** When this turn is running or settling, wait for its result (bounded by the server). */
  waitTurnId: z.string().min(1).max(MAX_TURN_ID).optional(),
}).strict();

export const turnLedgerResultSchema = z.object({
  turns: z.array(turnLedgerTurnSchema),
}).strict();

export const turnLedgerRpc = defineRpc({
  name: "turn-ledger.read",
  input: turnLedgerInputSchema,
  output: turnLedgerResultSchema,
});

export type TurnLedgerInput = z.output<typeof turnLedgerInputSchema>;
export type TurnLedgerTurn = z.output<typeof turnLedgerTurnSchema>;
export type TurnLedgerResult = z.output<typeof turnLedgerResultSchema>;
