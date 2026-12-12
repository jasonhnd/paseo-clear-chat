import type { UnansweredConversation, UnansweredQuestionRow, UnansweredQuestionsResult } from "../shared/unanswered-questions";
import { mergeUnansweredRecheck } from "./unanswered-badges";

/**
 * Queue coverage: which listed conversations a queue scan could not read, and which
 * workspace each one belongs to. The queue's `unchecked` entries carry the workspace the
 * directory listing gave them; a listing that named none (an older daemon omits the field,
 * a scan that could not place the conversation sends null) stays "unknown" instead of
 * being filed under the current project.
 */
export interface QueueCoverage {
  known: UnansweredConversation[];
  unknown: UnansweredConversation[];
}

function workspaceKey(conversation: UnansweredConversation): string | null {
  const id = conversation.workspaceId;
  if (id === undefined || id === null) return null;
  const trimmed = id.trim();
  return trimmed === "" ? null : trimmed;
}

export function queueCoverage(unchecked: readonly UnansweredConversation[]): QueueCoverage {
  const known: UnansweredConversation[] = [];
  const unknown: UnansweredConversation[] = [];
  for (const conversation of unchecked) {
    (workspaceKey(conversation) === null ? unknown : known).push(conversation);
  }
  return { known, unknown };
}

/** The unread conversations a filter names. `null` is All; "" is the Other group. */
export function coverageForFilter(coverage: QueueCoverage, filter: string | null): UnansweredConversation[] {
  return filter === null
    ? coverage.known
    : coverage.known.filter(conversation => workspaceKey(conversation) === filter);
}

/** The agent ids a scoped recheck may read; only conversations with a known workspace. */
export function coverageRecheckIds(unchecked: readonly UnansweredConversation[], filter: string | null): string[] {
  const coverage = queueCoverage(unchecked);
  return coverageForFilter(coverage, filter).map(conversation => conversation.agentId);
}

/**
 * Merge a recheck that was scoped to `agentIds`. Only those conversations change: a row
 * the daemon re-read replaces or leaves, an ID still unchecked stays in the list, and an
 * ID neither read nor listed keeps its previous state (a timeout is not evidence).
 */
export function mergeQueueRecheck(
  rows: readonly UnansweredQuestionRow[],
  unchecked: readonly UnansweredConversation[],
  result: UnansweredQuestionsResult,
  agentIds: readonly string[],
): { rows: UnansweredQuestionRow[]; unchecked: UnansweredConversation[] } {
  const merged = mergeUnansweredRecheck({ rows, unchecked }, result, agentIds);
  return { rows: [...merged.rows], unchecked: [...merged.unchecked] };
}
