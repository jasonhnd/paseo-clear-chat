import { defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const pendingApprovalRowSchema = z.object({
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  title: z.string().nullable(),
  toolName: z.string().nullable(),
  since: z.number().finite().positive().nullable(),
});

export type PendingApprovalRow = z.output<typeof pendingApprovalRowSchema>;

// The hook is only a signal to fetch a new snapshot. No permission details travel on it.
export const pendingApprovalsChanged = defineSubscription({
  name: "history.approvals-changed",
  input: z.object({}),
  event: z.object({}),
});

interface ApprovalRequest {
  name?: string;
  metadata?: unknown;
}

interface ApprovalSnapshot {
  id?: string;
  provider?: string;
  workspaceId?: string;
  title?: string | null;
  archivedAt?: string | null;
  status?: string;
  background?: boolean;
  internal?: boolean;
  parentAgentId?: string | null;
  labels?: Readonly<Record<string, string>>;
  pendingPermissions?: readonly ApprovalRequest[];
  requiresAttention?: boolean;
  attentionReason?: string | null;
  attentionTimestamp?: string | null;
}

// These host adapters put a tool or permission identifier in `name`, not a title.
const nativeToolProviders = new Set(["claude", "codex", "opencode", "omp"]);
const acpToolMetadata = z.object({ rawRequest: z.object({ toolCall: z.object({
  kind: z.enum(["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other"]),
}) }) });

function approvalToolName(provider: string | undefined, request: ApprovalRequest): string | null {
  const { name } = request;
  if (provider && nativeToolProviders.has(provider)) {
    return typeof name === "string" && name.length <= 80 && /^[a-zA-Z0-9_]/.test(name)
      && !/[^a-zA-Z0-9_.:-]/.test(name) ? name : null;
  }
  // ACP can fall back to the request title, even for a name that looks like a known kind.
  // Show only a standard kind proven by the host adapter's structured request metadata.
  const parsed = acpToolMetadata.safeParse(request.metadata);
  const kind = parsed.success ? parsed.data.rawRequest.toolCall.kind : null;
  return kind === name ? kind : null;
}

/** Project only the facts shown in the waiting list, never request input or display text. */
export function pendingApprovalFrom(agent: ApprovalSnapshot): PendingApprovalRow | null {
  if (!agent.id || agent.archivedAt || agent.status === "closed" || agent.background || agent.internal
    || agent.parentAgentId || agent.labels?.["paseo.parent-agent-id"]?.trim()) return null;
  const request = Array.isArray(agent.pendingPermissions) ? agent.pendingPermissions[0] : undefined;
  if (!request && !(agent.requiresAttention === true && agent.attentionReason === "permission")) return null;
  // Only an attention stamped for this permission request can say how long it has waited.
  // A finished or failed turn's timestamp belongs to that turn, not to the new request.
  const since = agent.attentionReason === "permission"
    ? Date.parse(agent.attentionTimestamp ?? "")
    : NaN;
  return {
    agentId: agent.id,
    workspaceId: agent.workspaceId ?? null,
    title: agent.title ?? null,
    toolName: request ? approvalToolName(agent.provider, request) : null,
    since: Number.isFinite(since) && since > 0 ? since : null,
  };
}

/** An incomplete directory can clear approvals for the agents it actually saw. */
export function mergePendingApprovals(
  previous: readonly PendingApprovalRow[],
  incoming: readonly PendingApprovalRow[] | undefined,
  checked: readonly string[] | undefined,
  partial: boolean,
): readonly PendingApprovalRow[] {
  if (incoming === undefined) return [];
  if (!partial) return incoming;
  const seen = new Set(checked);
  for (const row of incoming) seen.add(row.agentId);
  return [...incoming, ...previous.filter(row => !seen.has(row.agentId))];
}
