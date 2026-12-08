import type { PluginServerContext } from "@getpaseo/plugin/server";
import { decisionsForAgentRpc, type DecisionsForAgentResult } from "../shared/decisions-for-agent";
import {
  findRelatedProjectDecisions,
  relatedDecisionOf,
  type RelatedDecision,
} from "../shared/decision-recall";
import { readDecisionLedger, type DecisionLedgerArchive } from "./decision-ledger-reader";
import { canonicalProjectPath } from "./workspace-roots";

/**
 * A long conversation can hold hundreds of decisions; the line needs a preview, not a
 * transcript. The newest rows are enough, and a bound keeps one card open from reading it all.
 */
const LIMIT = 50;

export interface DecisionsForAgentOptions {
  /** Injected clock, so tests pin the 90-day window without waiting. */
  now?: () => number;
  /** How far back a related decision still counts; 90 days unless a test asks for another span. */
  windowMs?: number;
}

/**
 * A read-only lookup for one conversation, plus the project's earlier decisions in other
 * conversations when the card names its project and questions.
 *
 * A read that failed in any month is a failed read: a month the archive could not parse may
 * hide this conversation's decisions, so answering with the rows it happened to see would
 * state a partial history as the whole one. The card shows no line instead — neither line,
 * because both come from the same read.
 *
 * The related matching runs here, on the daemon, and checks the project itself
 * (`findRelatedProjectDecisions`), so a caller cannot leak one project's decisions into
 * another by passing an over-broad set of rows.
 */
export function registerDecisionsForAgent(
  server: Pick<PluginServerContext, "handle">,
  archive: DecisionLedgerArchive,
  options: DecisionsForAgentOptions = {},
): void {
  const now = options.now ?? Date.now;
  try {
    server.handle(decisionsForAgentRpc, async ({ agentId, project, questions }): Promise<DecisionsForAgentResult> => {
      const ledger = await readDecisionLedger(archive);
      if (ledger.cacheError) throw new Error("Could not read conversation decisions");
      const decisions = ledger.rows
        // Question zero is an unresolved bare letter. Keep numbered answers even without a card match.
        .filter(row => row.agentId && row.agentId === agentId && row.question > 0)
        .sort((left, right) => right.at - left.at || left.question - right.question)
        .slice(0, LIMIT)
        .map(row => ({
          key: row.key,
          at: row.at,
          questionText: row.cardQuestion?.text?.trim() || row.questionTitle?.trim() || null,
          letter: row.letter,
          ...(row.letters ? { letters: row.letters } : {}),
          optionText: row.optionText,
        }));
      // A caller that names neither a project nor its questions asked only about this
      // conversation; the related fields stay absent rather than empty.
      if (!project || !questions || questions.length === 0) return { decisions };
      // The ledger stores the root resolved when the decision was written; the card sends the
      // host's spelling. Resolve the query once so both name the same repository.
      const projectRoot = await canonicalProjectPath(project) ?? project;
      const related = findRelatedProjectDecisions(
        ledger.rows,
        { project: projectRoot, agentId, questions },
        { now: now(), ...(options.windowMs === undefined ? {} : { windowMs: options.windowMs }) },
      );
      const items: RelatedDecision[] = [];
      let dropped = 0;
      for (const row of related.items) {
        const item = relatedDecisionOf(row);
        if (item) items.push(item);
        else dropped += 1;
      }
      return { decisions, related: items, relatedTotal: related.total - dropped };
    });
  } catch {
    // Older hosts may refuse this contract without affecting the rest of the card.
  }
}
