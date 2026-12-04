import type { PaseoAgentListResult, PaseoApi } from "@getpaseo/client";
import { pendingApprovalFrom, type PendingApprovalRow } from "../shared/pending-approvals";
import type { HistoryConversation } from "./history-reader";

/**
 * The conversation list the history reader works from.
 *
 * It is the same directory the "What I said" screen reads: every agent the daemon will list,
 * archived included, one page at a time. Unlike that screen, this never stops early on
 * "older than today" — the calendar asks about all of history, so every page is walked.
 * Callers that only look at recent, live conversations can ask for no archived entries and
 * for the walk to stop at the end of their activity window; the unseen-question scan does.
 * Child agents are skipped: their work belongs to the parent conversation, and a sub-agent
 * reuses no Hermes session of its own to count.
 *
 * A page limit reached with more pages left returns `directoryPartial: true`, the same flag
 * the screen sets. A missing or repeated cursor is a broken directory, and is thrown, exactly
 * as the screen throws, so the RPC rejects and the client shows its error state rather than
 * silently counting part of the history.
 */

export const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";

/** Same page the screen uses; the daemon's default and maximum for this request. */
const PAGE_SIZE = 200;
/** 50 pages is 10,000 conversations, well past any directory seen on a real host. */
const PAGE_LIMIT = 50;

export interface HistoryConversationList {
  conversations: HistoryConversation[];
  /** True when the walk stopped at its page or time limit. */
  directoryPartial: boolean;
  approvals?: { rows: PendingApprovalRow[]; checked: string[] };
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
}

export async function listHistoryConversations(
  paseo: PaseoApi,
  options: HistoryConversationOptions = {},
): Promise<HistoryConversationList> {
  const includeArchived = options.includeArchived !== false;
  const found = new Map<string, HistoryConversation>();
  const approvals = options.includeApprovals ? { rows: new Array<PendingApprovalRow>(), checked: new Array<string>() } : undefined;
  const approvalSeen = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let directoryPartial = false;
  for (let page = 0; page < PAGE_LIMIT; page += 1) {
    const load = () => paseo.agents.list({
      filter: { includeArchived },
      sort: [{ key: "updated_at", direction: "desc" }],
      page: cursor === undefined ? { limit: PAGE_SIZE } : { limit: PAGE_SIZE, cursor },
    });
    const result = await (options.readPage ? options.readPage(load, page) : load());
    if (result === null) {
      directoryPartial = true;
      break;
    }
    for (const { agent } of result.entries) {
      if (approvals && agent?.id && !approvalSeen.has(agent.id)) {
        approvalSeen.add(agent.id);
        approvals.checked.push(agent.id);
        const row = pendingApprovalFrom(agent);
        if (row) approvals.rows.push(row);
      }
      if (!agent?.id || found.has(agent.id)) continue;
      if (agent.labels?.[PARENT_AGENT_ID_LABEL]?.trim()) continue;
      const archived = Date.parse(agent.archivedAt ?? "");
      found.set(agent.id, {
        id: agent.id,
        sessionId: agent.runtimeInfo?.sessionId ?? null,
        title: agent.title ?? null,
        lastActiveAt: lastActiveAt(agent),
        activityAt: Math.max(lastActiveAt(agent), timestampOf(agent.updatedAt)),
        lastUserMessageAt: lastUserMessageAt(agent),
        // An archive stamp that cannot be read still means archived: it must not re-enter scope.
        archivedAt: agent.archivedAt ? (Number.isFinite(archived) ? archived : 0) : null,
        status: typeof agent.status === "string" ? agent.status : null,
        cwd: typeof agent.cwd === "string" && agent.cwd ? agent.cwd : null,
        workspaceId: typeof agent.workspaceId === "string" ? agent.workspaceId : null,
      });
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
  return { conversations: [...found.values()], directoryPartial, approvals };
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
