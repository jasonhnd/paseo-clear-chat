import { PARENT_AGENT_ID_LABEL } from "../shared/pending-approvals";
import type { ProjectlessReportAgent } from "../shared/projectless-report";

/**
 * The client's side of the project-less agent report.
 *
 * On Paseo 0.22 a project-less workspace (`projectId === null`) and its agents are hidden from
 * any daemon connection that did not advertise `projectlessWorkspaces`. The plugin server
 * process's connection does not, so `history.days`/`day`/`search`/`unanswered` cannot list
 * them; the app connection the plugin client runs on does see them. This module reads the
 * app connection's `agents.list`, keeps only the entries whose `project` is null, and turns
 * each into the small validated report row the history RPCs accept as `projectlessAgents`.
 *
 * An older host (0.21.x) has no project-less workspaces: no entry has `project === null`, so
 * the report is an empty array. A host without `agents.list` or a failed read returns
 * `undefined`, which the callers treat as "omit the field" — never as "no project-less
 * agents", so a transient failure cannot erase a cache the server already holds.
 */

/** How many entries one page asks for; the daemon's maximum for this request. */
export const PROJECTLESS_PAGE_SIZE = 200;
/** How many pages the report walks; far past any real directory's project-less agents. */
export const PROJECTLESS_PAGE_LIMIT = 5;
/** How long one resolved directory answer is reused by the screen's reporter. */
export const PROJECTLESS_REPORT_MAX_AGE_MS = 5_000;

/** The part of the app connection's `agents` directory this module reads. */
export interface ProjectlessAgentDirectory {
  list?(options?: unknown): Promise<{
    entries?: readonly unknown[];
    pageInfo?: { hasMore?: boolean; nextCursor?: string | null } | null;
  } | null | undefined>;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * One directory entry as a report row, or null when the entry is not project-less or carries
 * no usable id. The host's 0.20 typings describe `project` as an object; 0.22 may send null,
 * so the field is read loosely.
 */
export function projectlessAgentFromEntry(entry: unknown): ProjectlessReportAgent | null {
  if (!entry || typeof entry !== "object") return null;
  const record = entry as { project?: unknown; agent?: unknown };
  if (record.project !== null) return null;
  if (!record.agent || typeof record.agent !== "object") return null;
  const agent = record.agent as Record<string, unknown>;
  const id = text(agent.id);
  if (!id) return null;
  const labels = agent.labels && typeof agent.labels === "object"
    ? agent.labels as Record<string, unknown>
    : null;
  const parentAgentId = text(labels?.[PARENT_AGENT_ID_LABEL]);
  const runtimeInfo = agent.runtimeInfo && typeof agent.runtimeInfo === "object"
    ? agent.runtimeInfo as Record<string, unknown>
    : null;
  const sessionId = text(runtimeInfo?.sessionId);
  const row: ProjectlessReportAgent = { id };
  const workspaceId = text(agent.workspaceId);
  if (workspaceId !== null) row.workspaceId = workspaceId;
  const cwd = text(agent.cwd);
  if (cwd !== null) row.cwd = cwd;
  const title = text(agent.title);
  if (title !== null) row.title = title;
  const createdAt = text(agent.createdAt);
  if (createdAt !== null) row.createdAt = createdAt;
  const updatedAt = text(agent.updatedAt);
  if (updatedAt !== null) row.updatedAt = updatedAt;
  const lastUserMessageAt = text(agent.lastUserMessageAt);
  if (lastUserMessageAt !== null) row.lastUserMessageAt = lastUserMessageAt;
  const archivedAt = text(agent.archivedAt);
  if (archivedAt !== null) row.archivedAt = archivedAt;
  const status = text(agent.status);
  if (status !== null) row.status = status;
  if (sessionId !== null) row.sessionId = sessionId;
  if (parentAgentId !== null) row.parentAgentId = parentAgentId;
  if (agent.background === true) row.background = true;
  if (agent.internal === true) row.internal = true;
  return row;
}

/**
 * Walk the app connection's directory and return every project-less agent. Archived agents
 * are included: history counts them. `undefined` means the directory could not be read.
 */
export async function readProjectlessReport(
  agents: ProjectlessAgentDirectory | null | undefined,
): Promise<ProjectlessReportAgent[] | undefined> {
  if (!agents || typeof agents.list !== "function") return undefined;
  const found: ProjectlessReportAgent[] = [];
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < PROJECTLESS_PAGE_LIMIT; page += 1) {
    let result: Awaited<ReturnType<NonNullable<ProjectlessAgentDirectory["list"]>>>;
    try {
      result = await agents.list({
        filter: { includeArchived: true },
        sort: [{ key: "updated_at", direction: "desc" }],
        page: cursor === undefined
          ? { limit: PROJECTLESS_PAGE_SIZE }
          : { limit: PROJECTLESS_PAGE_SIZE, cursor },
      });
    } catch {
      return undefined;
    }
    if (!result || !Array.isArray(result.entries)) return undefined;
    for (const entry of result.entries) {
      const row = projectlessAgentFromEntry(entry);
      if (!row || seenIds.has(row.id)) continue;
      seenIds.add(row.id);
      found.push(row);
    }
    if (!result.pageInfo?.hasMore) break;
    const next = result.pageInfo.nextCursor;
    if (!next || seenCursors.has(next)) break;
    seenCursors.add(next);
    cursor = next;
  }
  return found;
}

/**
 * A short-lived reporter over one `agents` directory. The screen asks before every history
 * call (search asks on each debounced query), so the resolved report is reused for a few
 * seconds and concurrent callers share one read. A failed read is not cached.
 */
export function createProjectlessReporter(
  agents: ProjectlessAgentDirectory | null | undefined,
  options: { maxAgeMs?: number; now?: () => number } = {},
): () => Promise<ProjectlessReportAgent[] | undefined> {
  const maxAgeMs = options.maxAgeMs ?? PROJECTLESS_REPORT_MAX_AGE_MS;
  const nowMs = options.now ?? Date.now;
  let cached: { at: number; value: ProjectlessReportAgent[] } | null = null;
  let inflight: Promise<ProjectlessReportAgent[] | undefined> | null = null;
  return () => {
    if (cached && nowMs() - cached.at <= maxAgeMs) return Promise.resolve(cached.value);
    if (inflight) return inflight;
    inflight = readProjectlessReport(agents).then(value => {
      inflight = null;
      if (value !== undefined) cached = { at: nowMs(), value };
      return value;
    }, () => {
      inflight = null;
      return undefined;
    });
    return inflight;
  };
}
