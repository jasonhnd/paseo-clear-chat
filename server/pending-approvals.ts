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

/** The hook payload before Paseo 0.19 had no `background` field, though its type declared one. */
type BackgroundProbeAgent = { readonly id: string; readonly background?: boolean };

/**
 * A helper or background assistant is not a conversation the person waits on, and its
 * permission request must not ring. The hook payload carries `background` on 0.19 and later;
 * older hosts only expose it on the agent snapshot, so ask the host for this one agent by id
 * (a background agent stays addressable by id even when directory lists hide it). A failed
 * lookup keeps the previous behaviour instead of dropping a notification for a real
 * conversation; `docs/DEVELOPMENT.md` names that limit.
 */
async function isBackgroundApproval(
  paseo: Parameters<typeof invalidatePendingApprovals>[0],
  agent: BackgroundProbeAgent,
): Promise<boolean> {
  if (agent.background === true) return true;
  if (agent.background === false) return false;
  try {
    const snapshot = await paseo.agents.ref(agent.id).refresh();
    return snapshot?.agent?.background === true;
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
      try {
        const preferences = await readPreferences();
        if (stopped || preferences?.showApprovalNotifications !== true) return;
        if (await isBackgroundApproval(paseo, agent)) return;
        const key = createHash("sha256").update(JSON.stringify([agentId, requestId])).digest("hex");
        await server.notifications.send({
          ...notificationCopy[questionNotificationLanguage(preferences.notificationLanguage)],
          key: `approval:${key}`,
          open: { type: "agent", agentId },
        });
      } catch {
        // An unavailable settings or notification surface must not affect a permission request.
      }
    }));
  } catch {
    // Older hosts may not expose this hook.
  }
  try {
    remove.push(server.addHook("agent.permission.after", async ({ agent }, { paseo }) => {
      if (!agent.parentAgentId && !agent.background) notifyChange(paseo);
    }));
  } catch {
    // Older hosts may not expose this hook.
  }
  return () => {
    stopped = true;
    subscribers.clear();
    for (const cleanup of remove) {
      try { cleanup(); } catch { /* The host may have already removed the hook. */ }
    }
  };
}
