import type { PluginServerContext } from "@getpaseo/plugin/server";
import { decisionsForAgentRpc, type DecisionsForAgentResult } from "../shared/decisions-for-agent";
import { readDecisionLedger, type DecisionLedgerArchive } from "./decision-ledger-reader";

/**
 * A long conversation can hold hundreds of decisions; the line needs a preview, not a
 * transcript. The newest rows are enough, and a bound keeps one card open from reading it all.
 */
const LIMIT = 50;

/**
 * A read-only lookup for one conversation.
 *
 * A read that failed in any month is a failed read: a month the archive could not parse may
 * hide this conversation's decisions, so answering with the rows it happened to see would
 * state a partial history as the whole one. The card shows no line instead.
 */
export function registerDecisionsForAgent(
  server: Pick<PluginServerContext, "handle">,
  archive: DecisionLedgerArchive,
): void {
  try {
    server.handle(decisionsForAgentRpc, async ({ agentId }): Promise<DecisionsForAgentResult> => {
      const ledger = await readDecisionLedger(archive);
      if (ledger.cacheError) throw new Error("Could not read conversation decisions");
      return {
        decisions: ledger.rows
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
          })),
      };
    });
  } catch {
    // Older hosts may refuse this contract without affecting the rest of the card.
  }
}
