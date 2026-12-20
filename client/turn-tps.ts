/**
 * Per-turn token count and speed (口径 A): the provider-reported output tokens over the
 * time the turn actually spent streaming text.
 *
 * - Tokens are the true output count: `turn_completed.usage.outputTokens` when the provider
 *   sends it (Claude/Codex), otherwise the difference of the session's cumulative
 *   `lastUsage.outputTokens` across turn ends. A counter that went backwards means the agent
 *   was rebuilt; the baseline is reset and nothing is shown for that turn.
 * - Duration is the span of the streaming `timeline` deltas (assistant text and reasoning)
 *   from first to last. A gap over `TPS_GAP_MS` is a wait for a tool, so it starts a new
 *   segment and the segments are added up.
 * - A turn under `TPS_MIN_DURATION_MS`, without tokens or without stream timestamps gets no
 *   reading at all: a made-up speed is worse than no line.
 */

export interface TurnTps {
  /** True output tokens of this turn. */
  tokens: number;
  /** Rounded tokens per second over the streaming time. */
  tokensPerSecond: number;
}

/** A gap longer than this between two deltas is a wait, not generation time. */
export const TPS_GAP_MS = 2_000;
/** Shorter spans cannot give a meaningful speed. */
export const TPS_MIN_DURATION_MS = 50;

/** Sum of the span of each streaming segment; gaps over `TPS_GAP_MS` are skipped. */
export function streamingDurationMs(timestamps: readonly number[]): number {
  let total = 0;
  let segmentStart: number | null = null;
  let segmentEnd = 0;
  for (const stamp of timestamps) {
    if (!Number.isFinite(stamp)) continue;
    if (segmentStart === null) {
      segmentStart = stamp;
      segmentEnd = stamp;
      continue;
    }
    if (stamp - segmentEnd > TPS_GAP_MS) {
      total += segmentEnd - segmentStart;
      segmentStart = stamp;
    }
    segmentEnd = stamp;
  }
  if (segmentStart !== null) total += segmentEnd - segmentStart;
  return total;
}

/** The reading for one completed turn, or null when the numbers cannot prove a speed. */
export function computeTurnTps(input: { tokens: number | null; durationMs: number }): TurnTps | null {
  const tokens = input.tokens;
  if (tokens === null || !Number.isFinite(tokens) || tokens <= 0) return null;
  if (!Number.isFinite(input.durationMs) || input.durationMs < TPS_MIN_DURATION_MS) return null;
  const tokensPerSecond = Math.round(tokens / (input.durationMs / 1_000));
  if (!Number.isFinite(tokensPerSecond) || tokensPerSecond <= 0) return null;
  return { tokens: Math.round(tokens), tokensPerSecond };
}

/** Grouping separators from literal digits, so the line reads the same in every locale. */
export function formatTokenCount(tokens: number): string {
  return String(Math.round(tokens)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
