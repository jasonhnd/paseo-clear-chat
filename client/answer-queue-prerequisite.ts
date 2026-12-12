import type { UnansweredQuestionRow } from "../shared/unanswered-questions";

/** The queue's row identity: conversation, reply time and exact reply text. */
export const queueRowKey = (row: UnansweredQuestionRow): string =>
  JSON.stringify([row.agentId, row.askedAt, row.replyText]);

/** One card names the other card that has to be answered first. */
export interface PrerequisiteMark {
  dependentKey: string;
  prerequisiteKey: string;
}

/**
 * Record one pair for this queue visit. A card never waits for itself; a new pair replaces
 * the old one because the first version carries one link per visit, not a chain.
 */
export function markPrerequisite(
  current: PrerequisiteMark | null,
  dependentKey: string,
  prerequisiteKey: string,
): PrerequisiteMark | null {
  if (dependentKey === prerequisiteKey) return current;
  return { dependentKey, prerequisiteKey };
}

/** The cards a dependent card may name: every listed card except itself. */
export function prerequisiteCandidates(
  rows: readonly UnansweredQuestionRow[],
  dependentKey: string,
): UnansweredQuestionRow[] {
  return rows.filter(row => queueRowKey(row) !== dependentKey);
}

export type PrerequisiteView =
  | { status: "waiting"; row: UnansweredQuestionRow }
  | { status: "sent" }
  | { status: "missing" }
  | { status: "unverified" };

/**
 * What the dependent card says now. A send this visit confirmed outlives the row it
 * removed: a disappeared card is never rewritten as answered, and a partial scan says the
 * state could not be checked instead of claiming the card is gone.
 */
export function prerequisiteView(
  mark: PrerequisiteMark | null,
  rows: readonly UnansweredQuestionRow[],
  sentKeys: ReadonlySet<string>,
  options: { partial?: boolean } = {},
): PrerequisiteView | null {
  if (!mark) return null;
  if (sentKeys.has(mark.prerequisiteKey)) return { status: "sent" };
  const row = rows.find(item => queueRowKey(item) === mark.prerequisiteKey);
  if (row) return { status: "waiting", row };
  return { status: options.partial ? "unverified" : "missing" };
}
