import { isSystemEnvelope } from "./envelope";

/**
 * Who sent a user-side timeline row, and what a row copies.
 *
 * A conversation's user side carries two kinds of row: what the person typed, and what
 * automation put there — bracketed envelopes, wrapped instruction tags, pasted context
 * headers. The "What I said" screen lists only the first kind, so this module decides the
 * kind from the text alone. The table is data rather than a rule so a new envelope shape
 * is one line, and so a test can pin every entry.
 *
 * Recognition is by leading text, so a message that opens with one of these strings for
 * another reason is counted as a machine message. `MACHINE_PREFIXES` stays narrow for that
 * reason: only shapes no person types at the start of a sentence are listed.
 *
 * The text a row carries is the message as it was sent. Trimming is for deciding a kind and
 * for asking whether there is anything to copy; it never edits the copy.
 */
export const MACHINE_PREFIXES: readonly string[] = [
  "【",
  "[ASYNC DELEGATION",
  // Hermes compaction rows sit on the user side but nobody typed the frame: the handoff
  // summary, the preserved tail that can hold the person's own earlier message, and the
  // older summary format still stripped on resume. `compactionHumanText` unpacks the words
  // a person did type out of the merged shapes before the kind is decided.
  "[CONTEXT COMPACTION",
  "[CONTEXT SUMMARY",
  "[IMPORTANT",
  "[PRIOR CONTEXT",
  "[System:",
  "[T3 Code",
  "<t3_code_instructions>",
  "CONTEXT:",
  "You've reached the maximum number",
  "发件：",
];

/** A message a person inserted mid-turn. Counted as the person's own words. */
export const OUT_OF_BAND_OPEN = "[OUT-OF-BAND USER MESSAGE";
export const OUT_OF_BAND_CLOSE = "[/OUT-OF-BAND USER MESSAGE]";

export type UserMessageKind = "human" | "machine";

export interface ClassifiedMessage {
  kind: UserMessageKind;
  /** What a row shows and copies: an unwrapped body, else the message as sent. */
  text: string;
}

/**
 * The body inside an out-of-band wrapper, or null when the text is not a complete wrapper.
 *
 * A wrapper is an opening marker line, a body, and a closing marker line, and it only counts
 * when both markers are real lines: the first line starts with the opening marker and ends
 * with `]`, and the closing marker stands alone on its own line. Anything else —
 * a sentence that mentions the marker, an opener with no closer — is not a wrapper, and the
 * whole text stays the person's own words, to read and to copy.
 *
 * The body between the markers is returned exactly as it stands, line endings included.
 * Only the line break that separates the body from the closing marker is dropped, because it
 * belongs to the wrapper's layout.
 */
export function outOfBandBody(text: string): string | null {
  if (!text.startsWith(OUT_OF_BAND_OPEN)) return null;
  const openEnd = text.indexOf("\n");
  if (openEnd < 0 || !text.slice(0, openEnd).replace(/\r$/, "").endsWith("]")) return null;
  const bodyStart = openEnd + 1;
  // Use the last standalone marker so quoted markers inside the body are preserved.
  for (let closeAt = text.lastIndexOf(OUT_OF_BAND_CLOSE); closeAt >= bodyStart;
    closeAt = text.lastIndexOf(OUT_OF_BAND_CLOSE, closeAt - 1)) {
    const end = closeAt + OUT_OF_BAND_CLOSE.length;
    if (text[closeAt - 1] !== "\n") continue;
    if (end !== text.length && text[end] !== "\n" && !text.startsWith("\r\n", end)) continue;
    const bodyEnd = closeAt === bodyStart ? bodyStart : closeAt - (text[closeAt - 2] === "\r" ? 2 : 1);
    return text.slice(bodyStart, bodyEnd);
  }
  return null;
}

/** True when there is nothing a person could read in a message (spaces and blank lines only). */
export function isEmptyMessageText(text: string): boolean {
  return text.trim().length === 0;
}

const PRIOR_CONTEXT_OPEN = "[PRIOR CONTEXT — for reference only; not a new message]";
const PRIOR_CONTEXT_CLOSE = "[END OF PRIOR CONTEXT — COMPACTION SUMMARY BELOW]";
const SUMMARY_END_START = "--- END OF CONTEXT SUMMARY";
const SUMMARY_END_EXACT = "--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---";
const INFLIGHT_OPEN = "[STILL IN PROGRESS";
const MAX_COMPACTION_DEPTH = 3;

/** One unwrap of a compaction carrier: undefined = not a carrier, null = no words inside. */
function carriedOnce(trimmed: string): string | null | undefined {
  if (trimmed.startsWith(PRIOR_CONTEXT_OPEN)) {
    const afterOpen = trimmed.slice(PRIOR_CONTEXT_OPEN.length).replace(/^\r?\n/, "");
    const closeAt = afterOpen.indexOf(PRIOR_CONTEXT_CLOSE);
    const body = (closeAt >= 0 ? afterOpen.slice(0, closeAt) : afterOpen).trim();
    return body.length > 0 ? body : null;
  }
  if (trimmed.startsWith("[CONTEXT COMPACTION") || trimmed.startsWith("[CONTEXT SUMMARY]:")) {
    const lines = trimmed.split(/\r?\n/);
    // The last line that is exactly Hermes's own end marker bounds the summary. Only when
    // the whole text has none does a looser line shape count, for older Hermes markers.
    let marker = -1;
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      if ((lines[index] ?? "").trim() === SUMMARY_END_EXACT) {
        marker = index;
        break;
      }
    }
    if (marker < 0) {
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = (lines[index] ?? "").trim();
        if (line.startsWith(SUMMARY_END_START) && line.endsWith("---")) {
          marker = index;
          break;
        }
      }
    }
    if (marker < 0) return null;
    const body = lines.slice(marker + 1).join("\n").trim();
    return body.length > 0 ? body : null;
  }
  return undefined;
}

/** True when the text opens with one of Hermes's compaction carriers. */
export function isCompactionCarrier(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.startsWith(PRIOR_CONTEXT_OPEN)
    || trimmed.startsWith("[CONTEXT COMPACTION")
    || trimmed.startsWith("[CONTEXT SUMMARY]:");
}

/**
 * The person's own words carried inside a Hermes compaction row, or null.
 *
 * Hermes folds a summary into a user-side row and can keep a real user message in the same
 * row: ahead of the summary between the PRIOR CONTEXT header and its delimiter, or after
 * the last summary end marker. That embedded text is the person's words, not the frame.
 * A restated in-flight request is not counted again because the original has its own row.
 * Nested carriers are unwrapped at most three deep; text that is not a carrier returns null.
 */
export function compactionHumanText(text: string): string | null {
  let current = text.trim();
  let unwrapped = false;
  for (let depth = 0; depth < MAX_COMPACTION_DEPTH; depth += 1) {
    const next = carriedOnce(current);
    if (next === undefined) return unwrapped ? current : null;
    unwrapped = true;
    if (next === null || next.startsWith(INFLIGHT_OPEN)) return null;
    current = next;
  }
  return null;
}

/** Classifies a user-side row. `envelope` is the host-envelope check the answer feed uses. */
export function classifyUserMessage(text: string, envelope: boolean = isSystemEnvelope(text)): ClassifiedMessage {
  const body = outOfBandBody(text);
  if (body !== null) return { kind: "human", text: body };
  if (envelope) return { kind: "machine", text };
  const carried = compactionHumanText(text);
  if (carried !== null) {
    const inner = classifyUserMessage(carried);
    if (inner.kind === "human" && !isEmptyMessageText(inner.text)) return { kind: "human", text: inner.text };
    return { kind: "machine", text };
  }
  const trimmed = text.trim();
  if (MACHINE_PREFIXES.some(prefix => trimmed.startsWith(prefix))) return { kind: "machine", text };
  return { kind: "human", text };
}

/** The first `maxLines` lines of a message, and whether anything was left out. */
export function messagePreview(text: string, maxLines: number = 3): { preview: string; truncated: boolean } {
  const lines = text.split(/\r?\n/);
  if (lines.length <= maxLines) return { preview: text, truncated: false };
  return { preview: lines.slice(0, maxLines).join("\n"), truncated: true };
}
