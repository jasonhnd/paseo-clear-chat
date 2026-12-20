import type { PaseoApi } from "@getpaseo/client";
import type { PluginArchiveWarning } from "@getpaseo/plugin/server";
import {
  ARCHIVE_WARNING_CODE,
  archiveWarningMessage,
  countUnansweredInWorkspace,
  countUncheckedInWorkspace,
} from "../shared/archive-warning";
import type { ProjectlessReportAgent } from "../shared/projectless-report";
import type { UnansweredAgentPlacement } from "./history-conversations";
import {
  scanUnansweredQuestions,
  type DeadlineTimers,
} from "./unanswered-questions";

/**
 * The checks the host runs before archiving a workspace. It reads the same scan as the
 * unanswered block and the question notifications, so the count can never disagree with the
 * sidebar. A scan that did not finish never claims an exact count: with conversations left
 * unchecked in this workspace, or with a partial directory, it reports "at least" the rows it
 * found and names what was not checked; a workspace with no found row but unchecked
 * conversations still warns that questions may remain.
 */

export interface WorkspaceArchiveWarningsOptions {
  paseo: PaseoApi | null | undefined;
  workspaceId: string;
  language: "en" | "zh-CN" | "ja";
  agentPlacements?: ReadonlyMap<string, UnansweredAgentPlacement>;
  projectlessAgents?: readonly ProjectlessReportAgent[];
  now?: () => number;
  budgetMs?: number;
  timers?: DeadlineTimers;
  log?: (m: string, e?: unknown) => void;
}

export async function workspaceArchiveWarnings(
  options: WorkspaceArchiveWarningsOptions,
): Promise<PluginArchiveWarning[]> {
  const result = await scanUnansweredQuestions({
    paseo: options.paseo,
    now: options.now ?? Date.now,
    budgetMs: options.budgetMs ?? 2_000,
    cache: true,
    agentPlacements: options.agentPlacements,
    projectlessAgents: options.projectlessAgents,
    timers: options.timers,
  });
  if (result.unsupported) return [];
  const count = countUnansweredInWorkspace(result.rows, options.workspaceId);
  const unchecked = countUncheckedInWorkspace(result.unchecked, options.workspaceId);
  const directoryPartial = result.directoryPartial === true;
  if (count === 0 && unchecked === 0 && !directoryPartial) return [];
  return [{
    code: ARCHIVE_WARNING_CODE,
    message: archiveWarningMessage(options.language, count, { unchecked, directoryPartial }),
  }];
}
