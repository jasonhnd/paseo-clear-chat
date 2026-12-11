import type { PluginServerContext } from "@getpaseo/plugin/server";
import { decisionExclusionsSetRpc } from "../shared/decision-exclusions";
import type { HistoryArchive } from "./history-archive";

/**
 * `decisions.exclusions.set`: the one write the exclusion feature has.
 *
 * Additive like every other history method: a host that refuses it keeps the calendar, the
 * search and the ledger reads; the day card then draws no "not a decision" action. The handler
 * itself writes only the small exclusion table through the archive's queue and lock, so it can
 * never race a decision merge or another exclusion.
 */
export function registerDecisionExclusions(
  server: Pick<PluginServerContext, "handle"> | null | undefined,
  archive: HistoryArchive,
): boolean {
  if (!server || typeof server.handle !== "function") return false;
  try {
    server.handle(decisionExclusionsSetRpc, input => archive.setDecisionExclusion(input.key, input.excluded));
    return true;
  } catch {
    // A host can refuse this contract; the rest of the plugin keeps working.
    return false;
  }
}
