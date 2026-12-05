import { normalizeRecallText } from "./decision-recall";

/** Eligibility measures the full option, but matches always use its normalized key. */
export function pinnedOptionKey(text: string | null | undefined): string | null {
  if (!text || Array.from(text.trim()).length < 12) return null;
  return normalizeRecallText(text) || null;
}
