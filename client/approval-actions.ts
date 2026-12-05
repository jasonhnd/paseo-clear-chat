import type { PaseoAgentActions, PaseoAgentHandle } from "@getpaseo/client";
import {
  approvalActionPair, approvalAgentFrom, approvalParentId, approvalParentPlacement,
  pendingApprovalFrom, type ApprovalAction, type PendingApprovalRow,
} from "../shared/pending-approvals";
import { currentTimers } from "./my-messages-clock";
import type { Translate } from "./translation";

export type ApprovalAgents = Pick<PaseoAgentActions, "ref">;

export function approvalWaitingLabel({ request, toolName }: PendingApprovalRow, t: Translate): string {
  switch (request?.kind) {
    case "plan": return t("myMessages.unanswered.approvalPlan");
    case "question": return t("myMessages.unanswered.approvalQuestion");
    case "mode": return t("myMessages.unanswered.approvalMode");
    case "tool":
      if (toolName) return t("myMessages.unanswered.approvalTool", { tool: toolName });
  }
  return t("myMessages.unanswered.approval");
}

/** Non-tool requests are handled in the host conversation, not in the waiting list. */
export function inlineApprovalActionPair(request: PendingApprovalRow["request"]) {
  return request?.kind === "tool" ? approvalActionPair(request) : null;
}

export function approvalHandle(agents: ApprovalAgents | undefined, id: string): PaseoAgentHandle | undefined {
  try {
    const handle = agents?.ref(id);
    if (typeof handle?.respondToPermission === "function" && typeof handle.refresh === "function") return handle;
  } catch {
    // Older hosts may not expose this agent handle.
  }
  return undefined;
}

const pause = (ms: number) => new Promise<void>(resolve => { currentTimers().set(resolve, ms); });

/** A click dispatches at most once. The SDK acknowledges dispatch, not provider resolution. */
export async function respondToPendingApproval(
  agents: ApprovalAgents,
  row: PendingApprovalRow,
  choice: ApprovalAction["behavior"],
  confirmed: boolean,
  wait = pause,
): Promise<boolean> {
  const request = row.request;
  const pair = inlineApprovalActionPair(request);
  const action = pair?.[choice];
  if (!request || !pair || !action || row.parentRunning) return false;
  if (!pair.hostDefaults && action.variant === "danger" && !confirmed) return false;
  const handle = approvalHandle(agents, row.agentId);
  if (!handle) return false;
  try {
    const snapshot = (await handle.refresh())?.agent;
    if (snapshot?.id !== row.agentId) return false;
    const currentParent = approvalParentId(snapshot);
    if (currentParent && currentParent !== row.parent?.agentId) return false;
    const live = pendingApprovalFrom({ ...snapshot, parentAgentId: currentParent ?? row.parent?.agentId })?.request;
    const livePair = inlineApprovalActionPair(live);
    const liveAction = livePair?.[choice];
    if (!live || !liveAction || live.id !== request.id || live.kind !== request.kind
      || live.title !== request.title || live.description !== request.description || live.command !== request.command
      || livePair.hostDefaults !== pair.hostDefaults || liveAction.id !== action.id || liveAction.label !== action.label
      || liveAction.variant !== action.variant || liveAction.scope !== action.scope) return false;

    if (row.parent) {
      const placement = await approvalParentPlacement(row.agentId, row.parent.agentId, async id => {
        const parent = (await agents.ref(id).refresh())?.agent;
        return parent?.id === id && parent.status ? approvalAgentFrom(parent, id) : undefined;
      });
      if (!placement || placement.parentRunning || placement.workspaceId !== row.workspaceId) return false;
    }
    await handle.respondToPermission({
      requestId: request.id,
      response: {
        behavior: choice, selectedActionId: action.id,
        ...(pair.hostDefaults && choice === "deny" ? { message: "Denied by user" } : {}),
      },
    });
    // Give the host time to apply the response. These are read-only checks, never retries.
    for (const delay of [0, 250, 750, 2_000]) {
      if (delay) await wait(delay);
      const remaining = (await handle.refresh())?.agent;
      if (remaining?.id === row.agentId && Array.isArray(remaining.pendingPermissions)
        && !remaining.pendingPermissions.some(item => item.id === request.id)) return true;
    }
  } catch {
    // Provider and transport error strings can contain request details.
  }
  return false;
}
