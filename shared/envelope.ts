/**
 * The host's automation envelopes, recognized from the text of a user-side message.
 *
 * Some rows in a conversation's timeline come from the host rather than from the person
 * typing: a bracketed notification, a wrapped system tag, or a supervised-process line.
 * They are not the model's words and not the reader's words, so both the answer feed and
 * the What I said screen skip them.
 */

const ENVELOPE_TAGS = new Set([
  "system-notice", "system-reminder", "irc", "system-interrupt", "paseo-system", "agent-response",
]);
const PROCESS_LINE = /^Supervised process ([\w.-]+) ((?:exited|started|stopped|restarted|failed|is ready)\b.*)$/;

export function isSystemEnvelope(text: string): boolean {
  const trimmed = text.trim();
  const process = trimmed.match(PROCESS_LINE);
  if (process && !trimmed.includes("\n")) return true;
  const tag = trimmed.match(/^<([\w-]+)(?:\s[^>]*)?>/)?.[1]?.toLowerCase();
  return tag ? ENVELOPE_TAGS.has(tag) : false;
}

/**
 * The host's own error text on an assistant row. A failed turn is appended as
 * `[System Error] <message>`, and a failed out-of-band command (such as `/goal pause`) as
 * `[Error] <message>`; neither row carries an error field, so the leading text is the only
 * marker. Each entry includes the space after the bracket because the host always writes
 * `<prefix> <message>`: the space keeps a model reply such as `[Error]: ...` or
 * `[Errors] ...` an ordinary reply, while a model reply that opens with the exact spaced
 * prefix is still skipped as host text - the row has no field that could tell them apart.
 * When the host changes its wording, this list must change with it.
 *
 * This check belongs to the assistant side only. The same text on a user row is the person
 * speaking — pasting a host error back is an ordinary message — so the user side keeps
 * treating it as human, and `isSystemEnvelope` above does not list these prefixes.
 */
const HOST_ERROR_PREFIXES = ["[System Error] ", "[Error] "];

/**
 * True for an assistant row the host wrote rather than the model: one of the automation
 * envelopes above or one of the host's error notices. Only assistant reading surfaces call
 * this; user rows go through `classifyUserMessage`, where these prefixes stay the person's
 * own words.
 */
export function isHostAssistantNotice(text: string): boolean {
  if (isSystemEnvelope(text)) return true;
  const trimmed = text.trim();
  return HOST_ERROR_PREFIXES.some(prefix => trimmed.startsWith(prefix));
}
