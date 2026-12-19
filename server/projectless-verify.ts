import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import { PARENT_AGENT_ID_LABEL } from "../shared/pending-approvals";
import { normalizeProjectlessAgents, type ProjectlessReportAgent } from "../shared/projectless-report";

/**
 * Host verification of a client's project-less agent report.
 *
 * A reported row is only a hint that an id exists: its `sessionId`, `cwd`, `title` and the
 * rest are never trusted. On Paseo 0.22 the exact-id timeline read has no project-less gate
 * (`handleFetchAgentTimelineRequest`), and its response carries the daemon's own agent
 * snapshot (`payload.agent`). One tail page read per reported id therefore proves the agent
 * exists and yields the authoritative `sessionId`, `cwd`, `title`, labels and stamps; a
 * forged id fails there and is dropped before any state database or cache is touched. When
 * the host snapshot has no `sessionId`, the verified row keeps null: the history reader then
 * falls back to the timeline instead of reading any Hermes session.
 */

/** Most reported ids one call will verify with the host; past this the report is ignored. */
export const PROJECTLESS_VERIFY_LIMIT = 100;

function hostReportAgent(agent: PaseoAgent): ProjectlessReportAgent | null {
  const labels = agent.labels && typeof agent.labels === "object"
    ? agent.labels as Record<string, unknown>
    : null;
  const parent = labels?.[PARENT_AGENT_ID_LABEL];
  const runtimeInfo = agent.runtimeInfo as { sessionId?: unknown } | null | undefined;
  const row: ProjectlessReportAgent = { id: agent.id };
  row.sessionId = typeof runtimeInfo?.sessionId === "string" ? runtimeInfo.sessionId : null;
  row.workspaceId = typeof agent.workspaceId === "string" ? agent.workspaceId : null;
  row.cwd = typeof agent.cwd === "string" ? agent.cwd : null;
  row.title = typeof agent.title === "string" ? agent.title : null;
  row.createdAt = typeof agent.createdAt === "string" ? agent.createdAt : null;
  row.updatedAt = typeof agent.updatedAt === "string" ? agent.updatedAt : null;
  row.lastUserMessageAt = typeof agent.lastUserMessageAt === "string" ? agent.lastUserMessageAt : null;
  row.archivedAt = typeof agent.archivedAt === "string" ? agent.archivedAt : null;
  row.status = typeof agent.status === "string" ? agent.status : null;
  row.parentAgentId = typeof parent === "string" ? parent : null;
  if (agent.background === true) row.background = true;
  if (agent.internal === true) row.internal = true;
  // Re-validate the host's own snapshot with the shared bounds, so a malformed host value
  // can never widen the contract.
  return normalizeProjectlessAgents([row])?.[0] ?? null;
}

/**
 * Verify one reported id with the host's exact-id timeline read. Null when the agent does
 * not exist, the read fails, or the snapshot does not name the same id.
 */
export async function verifyProjectlessAgent(
  paseo: PaseoApi | null | undefined,
  id: string,
): Promise<ProjectlessReportAgent | null> {
  const agents = paseo?.agents;
  if (!agents || typeof agents.ref !== "function" || typeof id !== "string" || !id) return null;
  let page: Awaited<ReturnType<ReturnType<typeof agents.ref>["timeline"]["refetch"]>>;
  try {
    page = await agents.ref(id).timeline.refetch({ direction: "tail", projection: "projected" });
  } catch {
    return null;
  }
  if (!page || (page as { error?: unknown }).error) return null;
  const agent = (page as { agent?: PaseoAgent | null }).agent;
  if (!agent || agent.id !== id) return null;
  return hostReportAgent(agent);
}

/**
 * Verify a list of hints, in order, skipping ids the server directory already listed.
 * Unverifiable hints are dropped; the returned rows are the only ones a caller may merge
 * into a directory or write into the cache.
 */
export async function verifyProjectlessAgents(
  paseo: PaseoApi | null | undefined,
  report: readonly ProjectlessReportAgent[] | undefined,
  options: { skip?: ReadonlySet<string> } = {},
): Promise<ProjectlessReportAgent[]> {
  if (!report || report.length === 0) return [];
  const verified: ProjectlessReportAgent[] = [];
  const seen = new Set<string>();
  for (const hint of report) {
    if (verified.length >= PROJECTLESS_VERIFY_LIMIT) break;
    if (options.skip?.has(hint.id) || seen.has(hint.id)) continue;
    seen.add(hint.id);
    const row = await verifyProjectlessAgent(paseo, hint.id);
    if (row) verified.push(row);
  }
  return verified;
}
