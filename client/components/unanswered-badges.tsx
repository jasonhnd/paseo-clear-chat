import React from "react";
import { Text } from "react-native";
import {
  useTranslation,
  type PluginClientContext,
  type PluginSidebarItemProps,
  type PluginWorkspaceRowBadgeItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow, WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { messages } from "../messages";
import {
  startUnansweredBadges,
  useUnansweredBadgeSnapshot,
  useUnansweredTotalCount,
  useUnansweredWorkspaceCount,
  type UnansweredBadgeAgentDirectory,
} from "../unanswered-badges";
import { refreshEnhancerPreferences } from "../preferences";
import { historyUnansweredRpc } from "../../shared/unanswered-questions";
import { createProjectlessReporter, type ProjectlessAgentDirectory } from "../projectless-report";
import { pendingApprovalsChanged } from "../../shared/pending-approvals";

/**
 * The workspace row badge: the number of conversations waiting for an answer in that
 * workspace. `WorkspaceRowBadge` has no press handler in plugin 0.18.2, so this badge is
 * not a button; the "What I said" row is the way into the list.
 */
export type UnansweredWorkspaceBadgeProps = PluginWorkspaceRowBadgeItemProps;

export function WorkspaceUnansweredBadge({ workspaceId }: UnansweredWorkspaceBadgeProps) {
  const count = useUnansweredWorkspaceCount(workspaceId);
  const { permissions, workspaces } = useUnansweredBadgeSnapshot();
  const hasApprovals = permissions.some(row => (row.workspaceId ?? workspaces.get(row.agentId)) === workspaceId);
  const { t } = useTranslation(messages);
  if (count <= 0) return null;
  return (
    <WorkspaceRowBadge
      label={String(count)}
      tone="warning"
      accessibilityLabel={hasApprovals
        ? count === 1 ? t("unansweredBadge.waitingOne") : t("unansweredBadge.waiting", { count })
        : count === 1 ? t("unansweredBadge.workspaceOne") : t("unansweredBadge.workspace", { count })}
    />
  );
}

/**
 * The right-hand total on the "What I said" sidebar row. It draws nothing at zero, so a
 * quiet host keeps the plain row.
 */
export function UnansweredSidebarCount({ theme }: Pick<PluginSidebarItemProps, "theme">) {
  const count = useUnansweredTotalCount();
  const hasApprovals = useUnansweredBadgeSnapshot().permissions.length > 0;
  const { t } = useTranslation(messages);
  if (count <= 0) return null;
  return (
    <Text
      testID="unanswered-sidebar-count"
      accessibilityLabel={hasApprovals
        ? count === 1 ? t("unansweredBadge.waitingOne") : t("unansweredBadge.waiting", { count })
        : count === 1 ? t("unansweredBadge.sidebarOne") : t("unansweredBadge.sidebar", { count })}
      style={{
        color: theme.colors.foregroundMuted,
        fontSize: 12,
        fontWeight: "600",
        fontVariant: ["tabular-nums"],
      }}
    >
      {String(count)}
    </Text>
  );
}

/**
 * Register the one shared count source and the workspace row badge item. The sidebar row
 * lives in the "What I said" registration and reads the same store. A host without
 * `addWorkspaceRowBadgeItem` registers neither surface.
 */
export function registerUnansweredBadges(client: PluginClientContext): () => void {
  // Both surfaces read the one store; a host without the badge API (which predates the
  // sidebar total as well) registers neither rather than polling for a count nobody draws.
  if (typeof client.addWorkspaceRowBadgeItem !== "function") return () => {};
  const agents = (client.paseo as unknown as { agents?: UnansweredBadgeAgentDirectory }).agents ?? null;
  // The app connection sees project-less agents the server connection hides on Paseo 0.22;
  // the report rides on every unanswered call so the count includes them too.
  const projectless = createProjectlessReporter(agents as unknown as ProjectlessAgentDirectory);
  const stopStore = startUnansweredBadges({
    request: async options => {
      const body = options ?? {};
      if (body.projectlessAgents !== undefined) return client.rpc(historyUnansweredRpc, body);
      const report = await projectless();
      return client.rpc(historyUnansweredRpc, report === undefined ? body : { ...body, projectlessAgents: report });
    },
    agents,
    subscribeApprovalChanges: listener => {
      try {
        const handle = client.subscribe?.(pendingApprovalsChanged, {}, listener);
        void handle?.ready.catch(() => {});
        return () => handle?.();
      } catch {
        return () => {};
      }
    },
    // A switch written by another window is picked up when this page becomes visible; the
    // badge then hides without a reload. Same-window toggles already publish at once.
    syncPreferences: refreshEnhancerPreferences,
  });
  const removeBadge = client.addWorkspaceRowBadgeItem({
    id: "unanswered-questions",
    title: messages.message("unansweredBadge.waitingItemTitle"),
    icon: "MessageCircleQuestion",
    Component: WorkspaceUnansweredBadge,
  });
  return () => {
    void removeBadge();
    stopStore();
  };
}
