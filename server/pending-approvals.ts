import { createHash } from "node:crypto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  approvalAgentFrom, approvalParentId, approvalParentPlacement, excludedApprovalAgent,
  pendingApprovalsChanged, type ApprovalSnapshot,
} from "../shared/pending-approvals";
import { questionNotificationLanguage } from "../shared/question-notifications";
import { invalidatePendingApprovals } from "./unanswered-questions";

const notificationCopy = {
  en: { title: "Approval needed", body: "Open the conversation to review the request.", child: "A sub-agent is waiting for approval" },
  "zh-CN": { title: "有请求待审批", body: "打开对话查看请求。", child: "有子助手正在等待审批" },
  ja: { title: "承認待ちのリクエスト", body: "会話を開いてリクエストを確認できます。", child: "子エージェントが承認を待っています" },
} as const;

type Paseo = Parameters<typeof invalidatePendingApprovals>[0];
const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** Permission hooks do not carry the archive or internal flags. Check the current snapshot. */
async function readApprovalAgent(paseo: Paseo, id: string) {
  try {
    const snapshot = await paseo.agents.ref(id).refresh();
    if (snapshot === null) return null;
    return snapshot?.agent ? approvalAgentFrom(snapshot.agent, id) : undefined;
  } catch {
    return undefined;
  }
}

export function registerPendingApprovalHooks(
  server: PluginServerContext,
  readPreferences: () => Promise<{ showApprovalNotifications?: boolean; notificationLanguage?: string } | null>,
  onArchive?: (agentId: string, paseo: Paseo) => void,
): () => void {
  let stopped = false;
  const subscribers = new Set<() => void>();
  const remove: (() => void)[] = [];
  const pending = new Map<string, { agentId: string }>();
  const childRequests = new Map<string, { workspaceId: string; agentId: string; ancestorIds: readonly string[] }>();
  const workspaceBatches = new Map<string, { requests: Set<string>; announced: boolean }>();
  const releaseChild = (key: string) => {
    const tracked = childRequests.get(key);
    if (!tracked) return;
    childRequests.delete(key);
    const batch = workspaceBatches.get(tracked.workspaceId);
    if (!batch) return;
    batch.requests.delete(key);
    if (batch.requests.size === 0) workspaceBatches.delete(tracked.workspaceId);
  };
  const notifyChange = (paseo: Parameters<typeof invalidatePendingApprovals>[0]) => {
    if (stopped) return;
    invalidatePendingApprovals(paseo);
    for (const push of subscribers) push();
  };
  try {
    server.handle(pendingApprovalsChanged, (_input, { signal, push }) => {
      if (stopped || signal.aborted) return;
      const send = () => { void Promise.resolve().then(() => push({})).catch(() => {}); };
      subscribers.add(send);
      signal.addEventListener("abort", () => { subscribers.delete(send); }, { once: true });
    });
  } catch {
    // The client can also refresh from agent updates or its poll.
  }
  try {
    remove.push(server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
      if (stopped || excludedApprovalAgent(agent as ApprovalSnapshot)) return;
      notifyChange(paseo);
      // The host already notifies for its native question card.
      if (request?.kind === "question") return;
      // Only a new request can notify. No snapshot, request detail or response is persisted.
      const agentId = agent.id;
      const requestId = request?.id;
      if (!requestId || !server.notifications) return;
      const pair = digest(agentId, requestId);
      if (pending.has(pair) || childRequests.has(pair)) return;
      const attempt = { agentId };
      pending.set(pair, attempt);
      const cancelled = () => stopped || pending.get(pair) !== attempt;
      try {
        const preferences = await readPreferences();
        if (cancelled() || preferences?.showApprovalNotifications !== true) return;
        const snapshot = await readApprovalAgent(paseo, agentId);
        if (cancelled() || snapshot === null || (snapshot && excludedApprovalAgent(snapshot))) return;
        const copy = notificationCopy[questionNotificationLanguage(preferences.notificationLanguage)];
        const parentId = snapshot?.parentAgentId || approvalParentId(agent);
        if (parentId) {
          const placement = await approvalParentPlacement(agentId, parentId, id => readApprovalAgent(paseo, id));
          if (!placement || cancelled()) return;
          const { workspaceId, ancestorIds } = placement;
          const batch = workspaceBatches.get(workspaceId) ?? { requests: new Set<string>(), announced: false };
          workspaceBatches.set(workspaceId, batch);
          batch.requests.add(pair);
          childRequests.set(pair, { workspaceId, agentId, ancestorIds });
          if (batch.announced) return;
          batch.announced = true;
          try {
            const result = await server.notifications.send({
              title: copy.child, body: copy.body,
              key: `child-approval:${digest(workspaceId, pair)}`,
              open: { type: "agent", agentId },
            });
            // The pinned SDK predates the focused suppression result reported by newer hosts.
            const status: string | undefined = result?.status;
            if (status === "suppressed") batch.announced = false;
          } catch {
            batch.announced = false;
            releaseChild(pair);
          }
          return;
        }
        if (agent.background || snapshot?.background) return;
        await server.notifications.send({
          title: copy.title, body: copy.body,
          key: `approval:${pair}`,
          open: { type: "agent", agentId },
        });
      } catch {
        // An unavailable settings or notification surface must not affect a permission request.
      } finally {
        if (pending.get(pair) === attempt) pending.delete(pair);
      }
    }));
  } catch {
    // Older hosts may not expose this hook.
  }
  try {
    remove.push(server.addHook("agent.permission.after", async ({ agent, requestId }, { paseo }) => {
      const pair = digest(agent.id, requestId);
      pending.delete(pair);
      releaseChild(pair);
      if (!excludedApprovalAgent(agent as ApprovalSnapshot)) notifyChange(paseo);
    }));
  } catch {
    // Older hosts may not expose this hook.
  }
  try {
    remove.push(server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
      if (!agent?.id) return;
      for (const [key, attempt] of pending) if (attempt.agentId === agent.id) pending.delete(key);
      for (const [key, tracked] of childRequests) {
        if (tracked.agentId === agent.id || tracked.ancestorIds.includes(agent.id)) releaseChild(key);
      }
      onArchive?.(agent.id, paseo);
      notifyChange(paseo);
    }));
  } catch {
    // Older hosts may not expose this hook.
  }
  return () => {
    stopped = true;
    pending.clear();
    childRequests.clear();
    workspaceBatches.clear();
    subscribers.clear();
    for (const cleanup of remove) {
      try { cleanup(); } catch { /* The host may have already removed the hook. */ }
    }
  };
}
