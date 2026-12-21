/**
 * Per-turn token count and average speed: the provider-reported output tokens of one turn
 * over that turn's whole wall clock (whole-turn average, tool waits included).
 *
 * - Tokens are the true output count: `turn_completed.usage.outputTokens` when the provider
 *   sends per-turn usage (Claude/Codex), otherwise the difference of the session's cumulative
 *   `lastUsage.outputTokens` across turn ends. Cumulative providers (Hermes, see
 *   `reportsCumulativeUsage`) send a session total in `turn_completed.usage.outputTokens` too,
 *   so their turns are differenced the same way. A counter that went backwards means the
 *   agent was rebuilt; the baseline is reset and nothing is shown for that turn.
 * - Duration is the whole turn: the timestamp of `turn_started` to the terminal event
 *   (`turn_completed`, `turn_failed` or `turn_canceled`). A hidden-reasoning or tool-call
 *   turn's output tokens and its whole wall clock then share one scope, so a Hermes turn
 *   whose cumulative counter moved from 7,324 to 10,909 (3,585 output tokens for that turn)
 *   over 166.2 s reads about 22 tokens/s instead of counting only a short trailing burst of
 *   visible text deltas.
 * - No reading when the data is missing: no tokens, no whole-turn duration, or a duration
 *   of zero. There is no extra rate or share threshold.
 */

export interface TurnTps {
  /** True output tokens of this turn. */
  tokens: number;
  /** Rounded whole-turn average tokens per second. */
  tokensPerSecond: number;
}

/**
 * Whether a provider's `usage.outputTokens` is a session-cumulative counter instead of the
 * turn's own count. Hermes accumulates `session_completion_tokens` across turns of one ACP
 * session, so its turn count must be differenced from the previous turn's total; per-turn
 * providers (Claude, Codex, OpenCode, ...) must keep using the reported value unchanged.
 *
 * Single decision point for that rule. Only Hermes is proven cumulative. Other ACP-family
 * providers (copilot, cursor, kimi, ...) are unverified: differencing a per-turn count would
 * corrupt it, so they keep the per-turn path. `provider` is the id the client sees on stream
 * events and in the agent snapshot (custom Hermes entries look like `hermes-pm-*`); a
 * custom provider's `extends: acp` configuration is not part of the client payload. Adjust
 * this predicate when the rule is finalized.
 */
export function reportsCumulativeUsage(provider: string | null | undefined): boolean {
  if (typeof provider !== "string") return false;
  return provider.trim().toLowerCase().startsWith("hermes");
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
