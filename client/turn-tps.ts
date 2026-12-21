/**
 * Per-turn token count and average speed: the provider-reported output tokens of one turn
 * over that turn's whole wall clock (whole-turn average, tool waits included).
 *
 * - Tokens are the true output count: `turn_completed.usage.outputTokens` when the provider
 *   sends it (Claude/Codex), otherwise the difference of the session's cumulative
 *   `lastUsage.outputTokens` across turn ends. A counter that went backwards means the agent
 *   was rebuilt; the baseline is reset and nothing is shown for that turn.
 * - Duration is the whole turn: the timestamp of `turn_started` to the terminal event
 *   (`turn_completed`, `turn_failed` or `turn_canceled`). A hidden-reasoning or tool-call
 *   turn's output tokens and its whole wall clock then share one scope, so a Hermes turn of
 *   10,909 output tokens over 166.2 s reads about 66 tokens/s instead of counting only a
 *   short trailing burst of visible text deltas.
 * - No reading when the data is missing: no tokens, no whole-turn duration, or a duration
 *   of zero. There is no extra rate or share threshold.
 */

export interface TurnTps {
  /** True output tokens of this turn. */
  tokens: number;
  /** Rounded whole-turn average tokens per second. */
  tokensPerSecond: number;
}

/** The reading for one completed turn, or null when the numbers cannot prove a speed. */
export function computeTurnTps(input: {
  tokens: number | null;
  /** Wall clock from the turn's start event to its terminal event, when both were stamped. */
  turnDurationMs: number | null;
}): TurnTps | null {
  const tokens = input.tokens;
  if (tokens === null || !Number.isFinite(tokens) || tokens <= 0) return null;
  const turnDurationMs = input.turnDurationMs;
  if (typeof turnDurationMs !== "number" || !Number.isFinite(turnDurationMs) || turnDurationMs <= 0) return null;
  const tokensPerSecond = Math.round(tokens / (turnDurationMs / 1_000));
  if (!Number.isFinite(tokensPerSecond) || tokensPerSecond <= 0) return null;
  return { tokens: Math.round(tokens), tokensPerSecond };
}

/** Grouping separators from literal digits, so the line reads the same in every locale. */
export function formatTokenCount(tokens: number): string {
  return String(Math.round(tokens)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
