import { createHash } from "node:crypto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { pendingApprovalsChanged } from "../shared/pending-approvals";
import { questionNotificationLanguage } from "../shared/question-notifications";
import { invalidatePendingApprovals } from "./unanswered-questions";

const notificationCopy = {
  en: { title: "Approval needed", body: "Open the conversation to review the request." },
  "zh-CN": { title: "有请求待审批", body: "打开对话查看请求。" },
  ja: { title: "承認待ちのリクエスト", body: "会話を開いてリクエストを確認できます。" },
} as const;

type BackgroundProbeAgent = { readonly id: string; readonly background?: boolean };

/**
 * When the hook omits `background`, check the agent by ID. A background or missing
 * agent should not notify. A failed lookup is not proof that the agent is missing.
 */
async function shouldSkipApprovalNotification(
  paseo: Parameters<typeof invalidatePendingApprovals>[0],
  agent: BackgroundProbeAgent,
): Promise<boolean> {
  if (agent.background === true) return true;
  if (agent.background === false) return false;
  try {
    const snapshot = await paseo.agents.ref(agent.id).refresh();
    return snapshot === null || snapshot?.agent?.background === true;
  } catch {
    return false;
  }
}

export function registerPendingApprovalHooks(
  server: PluginServerContext,
  readPreferences: () => Promise<{ showApprovalNotifications?: boolean; notificationLanguage?: string } | null>,
): () => void {
  let stopped = false;
  const subscribers = new Set<() => void>();
  const remove: (() => void)[] = [];
  const pending = new Map<string, symbol>();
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
      if (stopped || agent.parentAgentId || agent.background) return;
      notifyChange(paseo);
      // Only a new request can notify. No snapshot, request detail or response is persisted.
      const agentId = agent.id;
      const requestId = request?.id;
      if (!requestId || !server.notifications) return;
      const pair = JSON.stringify([agentId, requestId]);
      if (pending.has(pair)) return;
      const attempt = Symbol();
      pending.set(pair, attempt);
      const cancelled = () => stopped || pending.get(pair) !== attempt;
      try {
        const preferences = await readPreferences();
        if (cancelled() || preferences?.showApprovalNotifications !== true) return;
        if (await shouldSkipApprovalNotification(paseo, agent) || cancelled()) return;
        const key = createHash("sha256").update(pair).digest("hex");
        await server.notifications.send({
          ...notificationCopy[questionNotificationLanguage(preferences.notificationLanguage)],
          key: `approval:${key}`,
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
      pending.delete(JSON.stringify([agent.id, requestId]));
      if (!agent.parentAgentId && !agent.background) notifyChange(paseo);
    }));
  } catch {
    // Older hosts may not expose this hook.
  }
  return () => {
    stopped = true;
    pending.clear();
    subscribers.clear();
    for (const cleanup of remove) {
      try { cleanup(); } catch { /* The host may have already removed the hook. */ }
    }
  };
}
