import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { hasCardSendEvidence } from "./history-card-answer";

/**
 * Excluding a recorded decision ("not a decision").
 *
 * A message can look like an answer although it was discussion (`2B 的回滚脚本谁核过？先别跑`).
 * The ledger keeps the record; this table lets the person say "do not count this one" without
 * deleting anything, editing the original message or sending a new answer to any agent.
 *
 * Rules (v1):
 * 1. One entry per decision key: conversation, original message and question number, the key
 *    `history-archive.decisionKey` computes. Text is never stored here; the original message
 *    stays in the messages archive and stays searchable as a message.
 * 2. A reader applies the table at the one place decisions are read (`readDecisions`), so the
 *    day counts, the day list, the week list and both exports, search, the "last time" hint,
 *    "decided here", "this project" and the agent's project-decisions tool all see the same
 *    state. The day read also names the excluded records of its own day so one can be restored.
 * 3. Restoring removes the entry. It writes no decision, re-sends nothing, and cannot rewind an
 *    agent that already read an older answer.
 * 4. A background re-scan that upserts the same decision again leaves the entry in force: the
 *    entry is keyed, not derived from the record, and a merge never removes entries. A later
 *    `Change answer` chain that names an excluded record does not silently make it active.
 * 5. Eligibility (first version): the stored record must exist, carry a host message id (a
 *    stable identity, not only its instant), carry its own text, have no card-send evidence
 *    (the flag or a message id shaped like a card send), and not be part of a change chain
 *    (`supersedes`/`supersededBy`). The server enforces this when excluding; restoring an
 *    existing entry only removes it.
 * 6. An unreadable exclusion table is a failed decision read (`cacheError`), never "nothing is
 *    excluded": every caller keeps its existing error semantics. A write that finds the table
 *    unreadable answers the same failure, leaves the file untouched and never rebuilds it from
 *    an empty table; one malformed entry makes the whole file unreadable, because the missing
 *    entry cannot be told apart from "not excluded".
 */

export const DECISION_EXCLUSIONS_VERSION = 1;
export const DECISION_EXCLUSIONS_FILE = "decision-exclusions.json";

export interface DecisionExclusionEntry {
  /** When the person excluded it, milliseconds since the epoch. */
  excludedAt: number;
}

/** Every entry, keyed by the decision key. */
export type DecisionExclusionTable = Record<string, DecisionExclusionEntry>;

export const decisionExclusionEntrySchema = z.object({
  excludedAt: z.number().finite(),
});

/**
 * `decisions.exclusions.set`: exclude one decision key, or put it back.
 *
 * A successful write answers `changed: true`. An entry that already had the requested state
 * answers `changed: false` without writing. `cacheError` means the table could not be read or
 * written; an unreadable table is never rebuilt and its file is left in place, so the state
 * stays unknown until someone repairs it. `reason` names a record that cannot be excluded at
 * all (`not-found`, `not-eligible`). The caller keeps the row and offers a retry on either
 * kind of failure.
 */
export const decisionExclusionsSetRpc = defineRpc({
  name: "decisions.exclusions.set",
  input: z.object({
    key: z.string().min(1).max(64),
    excluded: z.boolean(),
  }),
  output: z.object({
    key: z.string().min(1).max(64),
    excluded: z.boolean(),
    changed: z.boolean(),
    cacheError: z.boolean().optional(),
    reason: z.enum(["not-found", "not-eligible"]).optional(),
  }),
});

export type DecisionExclusionsSetInput = z.output<typeof decisionExclusionsSetRpc.input>;
export type DecisionExclusionResult = z.output<typeof decisionExclusionsSetRpc.output>;

/** One stored entry, or null when the value is not this version's entry. */
export function readExclusionEntry(value: unknown): DecisionExclusionEntry | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const at = record.excludedAt;
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  return { excludedAt: at };
}

/** The whole table, or null when the file is not this version and shape. */
export function parseDecisionExclusions(value: unknown): DecisionExclusionTable | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.version !== DECISION_EXCLUSIONS_VERSION) return null;
  const raw = record.exclusions;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const table: DecisionExclusionTable = {};
  for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
    const parsed = readExclusionEntry(entry);
    // One unreadable entry makes the whole file unknown: its record cannot be told apart from
    // one that was never excluded, and treating the rest as a good table would put that record
    // back into the counts without a failed read. The caller keeps the file and reports it.
    if (!parsed) return null;
    table[key] = parsed;
  }
  return table;
}

/**
 * The record-side rule the server applies before it writes an exclusion. `messageId` must be a
 * host identity: a record keyed only by its instant cannot prove that a later read will find
 * the same utterance, so it stays view-only in the first version. A message id shaped like a
 * card send is evidence even when the older record lacks the `cardSent` flag; the card's
 * projection and this server rule must refuse the same rows.
 */
export function decisionExclusionEligible(record: {
  messageId?: string | null;
  text?: string | null;
  cardSent?: boolean;
  supersedes?: string;
  supersededBy?: unknown;
}): boolean {
  return typeof record.messageId === "string" && record.messageId.trim().length > 0
    && typeof record.text === "string" && record.text.trim().length > 0
    && !hasCardSendEvidence({ cardSent: record.cardSent === true ? true : undefined, messageId: record.messageId })
    && !record.supersedes
    && record.supersededBy === undefined;
}

/**
 * The same rule on the card's projection: `identified` says the ledger keyed the record by a
 * host message id, not only by its instant. The card only offers the action when this passes.
 */
export function canExcludeDecision(decision: {
  key?: string;
  identified?: boolean;
  text?: string | null;
  cardSent?: boolean;
  supersedes?: string;
  supersededBy?: unknown;
}): boolean {
  // The exclusion is bound to the decision key; without one the card has nothing to write.
  return typeof decision.key === "string" && decision.key.length > 0
    && decision.identified === true
    && typeof decision.text === "string" && decision.text.trim().length > 0
    && decision.cardSent !== true
    && !decision.supersedes
    && decision.supersededBy === undefined;
}
