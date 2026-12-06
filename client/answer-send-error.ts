type SendErrorKind = "connection" | "ended" | "other" | "unconfirmed";

/** A local guard rejected the send before calling the host. */
export class AnswerNotDispatchedError extends Error {}

export function describeSendError(error: unknown): { reason: string; kind: SendErrorKind } {
  const value = error !== null && typeof error === "object" ? error as { message?: unknown; code?: unknown } : null;
  const raw = typeof value?.message === "string" ? value.message : String(error);
  const reason = raw.trim() ? raw.slice(0, 160) : "Send failed";
  const message = raw.replace(/\s+/g, " ").trim();
  const result = (kind: SendErrorKind) => ({ reason, kind });

  if (error instanceof AnswerNotDispatchedError) return result("other");
  if (value?.code === "agent_request_outcome_unknown" || /\bagent_request_outcome_unknown\b/i.test(message)
    || / run did not start within \d+ seconds? \(phase: run start\)$/i.test(message)) {
    return result("unconfirmed");
  }
  // The SDK uses the same codes for a failure before dispatch and a lost reply.
  // Only recognizable pre-dispatch errors get the definite connection message.
  if (/^(?:transport not connected|not connected)(?:$|\s*\()/i.test(message)
    || /^(?:timed out waiting for connection to send message|connection lost before message could be sent|sender unavailable)$/i.test(message)) {
    return result("connection");
  }
  if (value?.code === "DAEMON_REQUEST_TIMEOUT" || value?.code === "DAEMON_CONNECTION_LOST"
    || /\b(?:no response|acknowledg\w*|connection lost|connection closed|socket hang up|connection reset|econnreset|response timed out|timed out waiting for (?:a |the )?(?:response|message|reply))\b/i.test(message)) {
    return result("unconfirmed");
  }
  if (/\b(?:agent|conversation|session)\s+(?:(?:is|was|has been|has)\s+)?(?:archived|ended|not found|no longer exists)\b/i.test(message)) {
    return result("ended");
  }
  if (/^(?:failed to fetch|load failed|unable to connect\b|could(?:n't| not) (?:connect to|reach) Paseo\b|network(?:\s+(?:down|failed|error|request failed)|error\b)|(?:connect(?:ion)? (?:timed out|timeout|refused))\b|ECONNREFUSED\b|ENETUNREACH\b|ENOTFOUND\b)/i.test(message)) {
    return result("connection");
  }
  // Without evidence of a pre-dispatch failure, the host may already have the answer.
  return result("unconfirmed");
}
