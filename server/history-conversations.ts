import type { PaseoAgent, PaseoAgentListResult, PaseoApi } from "@getpaseo/client";
import { approvalAgentFrom, pendingApprovalFrom, PARENT_AGENT_ID_LABEL, type ApprovalAgent, type PendingApprovalRow } from "../shared/pending-approvals";
import type { ProjectlessReportAgent } from "../shared/projectless-report";
import type { HistoryConversation } from "./history-reader";
import { verifyProjectlessAgents } from "./projectless-verify";

/**
 * The conversation list the history reader works from.
 *
 * It is the same directory the "What I said" screen reads: every agent the daemon will list,
 * archived included, one page at a time. Unlike that screen, this never stops early on
 * "older than today" — the calendar asks about all of history, so every page is walked.
 * Callers that only look at recent, live conversations can ask for no archived entries and
 * for the walk to stop at the end of their activity window; the unseen-question scan does.
 * History skips child agents. The unanswered scan opts in to read their own timelines.
 *
 * A page limit reached with more pages left returns `directoryPartial: true`, the same flag
 * the screen sets. A missing or repeated cursor is a broken directory, and is thrown, exactly
 * as the screen throws, so the RPC rejects and the client shows its error state rather than
 * silently counting part of the history.
 */

export { PARENT_AGENT_ID_LABEL };

/** Same page the screen uses; the daemon's default and maximum for this request. */
const PAGE_SIZE = 200;
/** 50 pages is 10,000 conversations, well past any directory seen on a real host. */
const PAGE_LIMIT = 50;

export interface HistoryConversationList {
  conversations: HistoryConversation[];
  /** True when the walk stopped at its page or time limit. */
  directoryPartial: boolean;
  approvals?: ListedApprovals;
  /**
   * The reported project-less agents the host verified and this call accepted into the
   * directory (never a server-listed id, never a filtered child). The only rows a caller
   * may put in the report cache.
   */
  verifiedProjectless?: ProjectlessReportAgent[];
  /**
   * Ids the host refused, or whose snapshot is hidden. Present only when the caller passed
   * `projectlessAgents`. A caller may remove these from the stored report; ids past the
   * verify cap are not included.
   */
  rejectedProjectlessIds?: string[];
}

export interface ListedApprovals {
  rows: PendingApprovalRow[];
  checked: string[];
  agents: Map<string, ApprovalAgent>;
}

export interface HistoryConversationOptions {
  /** The history screens read archived conversations too; the unseen-question scan does not. */
  includeArchived?: boolean;
  /**
   * Stop paging once a page ends before this instant. The directory is sorted by the host's
   * update stamp, newest first, so every later page is older still. Used by callers with a
   * rolling activity window; the history screens leave it unset and walk every page.
   */
  notBefore?: number;
  /** Pending approvals remain actionable even after the question activity window. */
  includeApprovals?: boolean;
  /** Bound a page read without losing prior pages; null stops the walk. */
  readPage?: (load: () => Promise<PaseoAgentListResult>, page: number) => Promise<PaseoAgentListResult | null>;
  /** Only the unanswered scan uses lifecycle facts and includes foreground children. */
  unansweredAgents?: ReadonlyMap<string, UnansweredAgentPlacement>;
  /** Also look in hidden workspaces, but return only known children, including detached ones. */
  childrenInAnyWorkspace?: boolean;
  /**
   * Project-less agents a client reported from its app connection. The server connection on
   * Paseo 0.22 hides them; the report is merged after the directory walk. A server entry with
   * the same id always wins, and the same filtering rules apply to a reported agent.
   */
  projectlessAgents?: readonly ProjectlessReportAgent[];
}

export interface UnansweredAgentPlacement {
  readonly parentAgentId: string | null;
  readonly background: boolean;
  /** This foreground child's cached parent was archived. Check the directory for its current parent. */
  readonly detached?: true;
}

export function approvalDirectoryAgent(agent: PaseoAgent, placements?: ReadonlyMap<string, UnansweredAgentPlacement>): ApprovalAgent {
  const snapshot = approvalAgentFrom(agent, agent.id);
  const known = placements?.get(agent.id);
  if (known?.background) snapshot.background = true;
  if (known?.parentAgentId && !known.detached) snapshot.parentAgentId ??= known.parentAgentId;
  return snapshot;
}

/**
 * A helper is hidden from the person, so it never becomes a row. Lifecycle hooks are the
 * primary source: the creation and turn hooks report `background` before any directory read,
 * and the map remembers it. A host that omits the flag from a directory answer (or an agent
 * created while the plugin was off) falls back to the directory's own `background` and
 * `internal` flags; an agent that has none of them is a foreground child and stays in scope.
 */
function isBackgroundAgent(
  agent: PaseoAgent,
  placement: UnansweredAgentPlacement | undefined,
): boolean {
  return placement?.background === true || agent.background === true || agent.internal === true;
}

export function historyConversationFromAgent(
  agent: PaseoAgent,
  options: HistoryConversationOptions,
): HistoryConversation | null {
  const placement = options.unansweredAgents?.get(agent.id);
  const directoryParent = agent.labels?.[PARENT_AGENT_ID_LABEL]?.trim() || null;
  const parentAgentId = placement && !placement.detached ? placement.parentAgentId : directoryParent;
  if (options.unansweredAgents) {
    if (isBackgroundAgent(agent, placement)) return null;
    if (options.childrenInAnyWorkspace && !parentAgentId && !placement?.detached) return null;
  } else if (parentAgentId) return null;
  const archived = Date.parse(agent.archivedAt ?? "");
  return {
    id: agent.id,
    sessionId: agent.runtimeInfo?.sessionId ?? null,
    title: agent.title ?? null,
    lastActiveAt: lastActiveAt(agent),
    activityAt: Math.max(lastActiveAt(agent), timestampOf(agent.updatedAt)),
    lastUserMessageAt: lastUserMessageAt(agent),
    // An unreadable archive stamp still means archived.
    archivedAt: agent.archivedAt ? (Number.isFinite(archived) ? archived : 0) : null,
    status: typeof agent.status === "string" ? agent.status : null,
    cwd: typeof agent.cwd === "string" && agent.cwd ? agent.cwd : null,
    workspaceId: typeof agent.workspaceId === "string" ? agent.workspaceId : null,
    ...(options.unansweredAgents && (parentAgentId || placement?.detached) ? {
      createdAt: timestampOf(agent.createdAt),
    } : {}),
    ...(parentAgentId ? { parentAgentId } : {}),
  };
}

export async function listHistoryConversations(
  paseo: PaseoApi,
  options: HistoryConversationOptions = {},
): Promise<HistoryConversationList> {
  const includeArchived = options.includeArchived !== false;
  const found = new Map<string, HistoryConversation>();
  // Every id the server's own directory answered, whether or not it became a row: a child,
  // a helper or an internal agent the server listed must never come back through a report.
  const seenIds = new Set<string>();
  const approvals: ListedApprovals | undefined = options.includeApprovals ? { rows: [], checked: [], agents: new Map() } : undefined;
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let directoryPartial = false;
  for (let page = 0; page < PAGE_LIMIT; page += 1) {
    const load = () => paseo.agents.list({
      filter: { includeArchived, ...(options.childrenInAnyWorkspace ? { includeBackground: true } : {}) },
      sort: [{ key: "updated_at", direction: "desc" }],
      page: cursor === undefined ? { limit: PAGE_SIZE } : { limit: PAGE_SIZE, cursor },
    });
    const result = await (options.readPage ? options.readPage(load, page) : load());
    if (result === null) {
      directoryPartial = true;
      break;
    }
    for (const entry of result.entries) {
      const agent = entry.agent;
      if (agent?.id) seenIds.add(agent.id);
      if (approvals && agent?.id && !approvals.agents.has(agent.id)) {
        const placement = approvalDirectoryAgent(agent, options.unansweredAgents);
        approvals.agents.set(agent.id, placement);
        if (!options.childrenInAnyWorkspace || placement.parentAgentId) {
          approvals.checked.push(agent.id);
          const row = pendingApprovalFrom({ ...agent, ...placement });
          if (row) approvals.rows.push(row);
        }
      }
      if (!agent?.id || found.has(agent.id)) continue;
      const conversation = historyConversationFromAgent(agent, options);
      // Paseo 0.23.3 also lists project-less agents on the plugin connection, marked `project: null`.
      if (conversation) found.set(agent.id, entry.project === null ? { ...conversation, projectless: true } : conversation);
    }
    if (!result.pageInfo?.hasMore) break;
    if (!approvals && options.notBefore !== undefined && pageEndsBefore(result.entries, options.notBefore)) break;
    if (page + 1 === PAGE_LIMIT) {
      directoryPartial = true;
      break;
    }
    const next = result.pageInfo.nextCursor;
    if (!next || seenCursors.has(next)) {
      throw new Error("Conversation directory returned an invalid cursor");
    }
    seenCursors.add(next);
    cursor = next;
  }
  const batch = await verifyProjectlessAgents(paseo, options.projectlessAgents, { skip: seenIds });
  const verifiedProjectless: ProjectlessReportAgent[] = [];
  for (const verified of batch.rows) {
    // The client's fields are hints only. `verified` is the host snapshot. A hidden agent
    // (internal / background, which the server directory already refuses to list) never
    // becomes a row and is named in `failedIds` so the stored report drops it too.
    const conversation = historyConversationFromAgent(reportAgent(verified), options);
    if (!conversation) continue;
    if (!includeArchived && conversation.archivedAt !== null) continue;
    found.set(verified.id, { ...conversation, projectless: true });
    verifiedProjectless.push(verified);
  }
  return {
    conversations: [...found.values()],
    directoryPartial,
    approvals,
    ...(options.projectlessAgents !== undefined ? {
      verifiedProjectless,
      rejectedProjectlessIds: batch.failedIds,
    } : {}),
  };
}

/**
 * Build the agent shape `historyConversationFromAgent` reads from one reported entry. Only
 * the validated fields travel; `sessionId` is `runtimeInfo.sessionId`, and the child label is
 * the same label the host puts on a directory entry.
 */
function reportAgent(entry: ProjectlessReportAgent): PaseoAgent {
  return {
    id: entry.id,
    title: entry.title ?? null,
    cwd: entry.cwd ?? null,
    workspaceId: entry.workspaceId ?? null,
    createdAt: entry.createdAt ?? undefined,
    updatedAt: entry.updatedAt ?? undefined,
    lastUserMessageAt: entry.lastUserMessageAt ?? null,
    archivedAt: entry.archivedAt ?? undefined,
    status: entry.status ?? null,
    background: entry.background,
    internal: entry.internal,
    runtimeInfo: entry.sessionId === undefined ? undefined : { sessionId: entry.sessionId },
    labels: entry.parentAgentId ? { [PARENT_AGENT_ID_LABEL]: entry.parentAgentId } : {},
  } as unknown as PaseoAgent;
}

/**
 * True when the page's last entry is stamped before `instant`. The host sorts newest first,
 * so no later page can hold a newer entry. An unreadable stamp is not proof, so the walk
 * keeps going instead of stopping on it.
 */
function pageEndsBefore(
  entries: readonly { agent?: { updatedAt?: string } }[],
  instant: number,
): boolean {
  const last = entries[entries.length - 1]?.agent;
  const at = Date.parse(last?.updatedAt ?? "");
  return Number.isFinite(at) && at < instant;
}

function lastActiveAt(agent: { lastUserMessageAt?: string | null; updatedAt?: string }): number {
  const lastMessage = Date.parse(agent.lastUserMessageAt ?? "");
  if (Number.isFinite(lastMessage)) return lastMessage;
  const updated = Date.parse(agent.updatedAt ?? "");
  return Number.isFinite(updated) ? updated : 0;
}

/** A timestamp used for the activity window; an unreadable one contributes nothing. */
function timestampOf(value: string | null | undefined): number {
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The directory's latest user message only, never the `updatedAt` fallback. */
function lastUserMessageAt(agent: { lastUserMessageAt?: string | null }): number | null {
  const at = Date.parse(agent.lastUserMessageAt ?? "");
  return Number.isFinite(at) ? at : null;
}
