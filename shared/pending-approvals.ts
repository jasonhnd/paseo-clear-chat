import { defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";

const approvalActionSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  behavior: z.enum(["allow", "deny"]),
  variant: z.enum(["primary", "secondary", "danger"]).optional(),
  scope: z.enum(["allow_once", "reject_once", "other"]).optional(),
});
const approvalRequestSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["tool", "plan", "question", "mode", "other"]),
  title: z.string().optional(),
  description: z.string().optional(),
  command: z.string().optional(),
  actions: z.array(approvalActionSchema).optional(),
});

export const pendingApprovalRowSchema = z.object({
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  title: z.string().nullable(),
  toolName: z.string().nullable(),
  since: z.number().finite().positive().nullable(),
  parent: z.object({ agentId: z.string(), title: z.string().nullable() }).optional(),
  parentRunning: z.boolean().optional(),
  request: approvalRequestSchema.optional(),
});

export type PendingApprovalRow = z.output<typeof pendingApprovalRowSchema>;
export type ApprovalAction = z.output<typeof approvalActionSchema>;

const normalizeAction = (text: string) => text.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const broadAction = /\b(?:always|session|global(?:ly)?|all|forever|permanent(?:ly)?|persistent|remember|policy|future|workspace|project|ask again|never)\b/;

type ApprovalActionPair = { allow: ApprovalAction; deny: ApprovalAction; hostDefaults?: true };
const hostToolActions = {
  allow: { id: "accept", label: "Allow once", behavior: "allow", variant: "primary" },
  deny: { id: "reject", label: "Deny", behavior: "deny", variant: "danger", intent: "dismiss" },
  hostDefaults: true,
} as const;

/** Use the host's defaults only for tools that omit actions. Other defaults can change agent mode. */
export function approvalActionPair(request: PendingApprovalRow["request"]): ApprovalActionPair | null {
  if (!request || ![request.title, request.description, request.command].some(text => text?.trim())) return null;
  if (request.actions === undefined) return request.kind === "tool" ? hostToolActions : null;
  const once = (action: ApprovalAction, behavior: ApprovalAction["behavior"]) => {
    if (action.behavior !== behavior) return false;
    const id = normalizeAction(action.id);
    const label = normalizeAction(action.label);
    if (broadAction.test(id) || broadAction.test(label)) return false;
    if (action.scope !== undefined) return action.scope === (behavior === "allow" ? "allow_once" : "reject_once");
    return behavior === "allow"
      ? id === "once" || [id, label].some(text => /^(?:allow|approve) once$/.test(text))
      : [id, label].some(text => /^(?:deny|reject)(?: once)?$/.test(text));
  };
  const allow = request.actions.filter(action => once(action, "allow"));
  const deny = request.actions.filter(action => once(action, "deny"));
  const ids = new Set(request.actions.map(action => action.id));
  return allow.length === 1 && deny.length === 1 && ids.size === request.actions.length
    ? { allow: allow[0]!, deny: deny[0]! } : null;
}

// The hook is only a signal to fetch a new snapshot. No permission details travel on it.
export const pendingApprovalsChanged = defineSubscription({
  name: "history.approvals-changed",
  input: z.object({}),
  event: z.object({}),
});

export interface ApprovalRequest {
  name?: string;
  requestedAt?: unknown;
  createdAt?: unknown;
  timestamp?: unknown;
  metadata?: unknown;
  detail?: unknown;
}

export interface ApprovalSnapshot {
  id?: string;
  provider?: string;
  workspaceId?: string | null;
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

export type ApprovalAgent = Pick<ApprovalSnapshot, "title" | "workspaceId" | "status" | "parentAgentId" | "background" | "internal" | "archivedAt"> & { id: string };

export function approvalParentId(agent: Pick<ApprovalSnapshot, "parentAgentId" | "labels">): string | null {
  return agent.parentAgentId?.trim() || agent.labels?.[PARENT_AGENT_ID_LABEL]?.trim() || null;
}

export function approvalAgentFrom(agent: ApprovalSnapshot, id: string): ApprovalAgent {
  const { title, workspaceId, status, background, internal, archivedAt } = agent;
  return { id, title, workspaceId, status, background, internal, archivedAt, parentAgentId: approvalParentId(agent) };
}

export function excludedApprovalAgent(agent: ApprovalAgent | ApprovalSnapshot): boolean {
  return Boolean(agent.archivedAt || agent.status === "closed" || agent.internal);
}

/** Undefined means an inconclusive lookup. Null means no valid parent workspace. */
export async function approvalParentPlacement(
  childId: string,
  parentId: string,
  lookup: (id: string) => Promise<ApprovalAgent | null | undefined>,
) {
  const seen = new Set([childId]);
  const ancestorIds: string[] = [];
  let id = parentId;
  let immediate: ApprovalAgent | undefined;
  let parentRunning = false;
  for (;;) {
    if (seen.has(id)) return null;
    seen.add(id);
    const parent = await lookup(id);
    if (!parent) return parent;
    if (excludedApprovalAgent(parent)) return null;
    immediate ??= parent;
    ancestorIds.push(id);
    parentRunning ||= parent.status === "running";
    if (!parent.parentAgentId) {
      if (!parent.workspaceId || parent.background) return null;
      return { workspaceId: parent.workspaceId, parent: { agentId: immediate.id, title: immediate.title ?? null }, parentRunning, ancestorIds };
    }
    id = parent.parentAgentId;
  }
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

const acpOptions = z.object({ rawRequest: z.object({ options: z.array(z.object({
  optionId: z.string(), kind: z.string(),
})) }) });
const shellDetail = z.object({ type: z.literal("shell"), command: z.string() });

function projectRequest(request: ApprovalRequest): PendingApprovalRow["request"] {
  const parsed = approvalRequestSchema.omit({ actions: true, command: true }).safeParse(request);
  if (!parsed.success) return undefined;
  const detail = shellDetail.safeParse(request.detail);
  const options = acpOptions.safeParse(request.metadata);
  // Malformed provider actions must not become eligible for the host defaults.
  const rawActions = (request as { actions?: unknown }).actions;
  const actions = z.array(approvalActionSchema.omit({ scope: true })).safeParse(rawActions);
  return {
    ...parsed.data,
    ...(detail.success && detail.data.command.trim() ? { command: detail.data.command } : {}),
    ...(actions.success ? {
      actions: actions.data.map(action => {
        if (!options.success) return action;
        const matches = options.data.rawRequest.options.filter(option => option.optionId === action.id);
        const kind = matches.length === 1 ? matches[0]!.kind : "other";
        return { ...action, scope: kind === "allow_once" || kind === "reject_once" ? kind : "other" };
      }),
    } : rawActions === undefined ? {} : { actions: [] }),
  };
}

function approvalTimestamp(value: unknown): number | null {
  const at = typeof value === "number" ? value
    : typeof value === "string" && Number.isNaN(Number(value)) ? Date.parse(value) : NaN;
  return Number.isFinite(at) && at > 0 && at <= 8.64e15 ? at : null;
}

/** Project display fields in memory. Input, provider metadata and tool output never travel. */
export function pendingApprovalFrom(agent: ApprovalSnapshot): PendingApprovalRow | null {
  if (!agent.id || excludedApprovalAgent(agent) || (agent.background && !approvalParentId(agent))) return null;
  const request = Array.isArray(agent.pendingPermissions) ? agent.pendingPermissions[0] : undefined;
  if (!request && !(agent.requiresAttention === true && agent.attentionReason === "permission")) return null;
  // Prefer a timestamp on the request itself. Unrelated attention and turn activity do not date it.
  const metadata = request?.metadata;
  const metadataRequestedAt = metadata && typeof metadata === "object" && "requestedAt" in metadata
    ? metadata.requestedAt : undefined;
  const since = approvalTimestamp(request?.requestedAt) ?? approvalTimestamp(request?.createdAt)
    ?? approvalTimestamp(request?.timestamp) ?? approvalTimestamp(metadataRequestedAt)
    ?? (agent.attentionReason === "permission" ? approvalTimestamp(agent.attentionTimestamp) : null);
  const projected = request ? projectRequest(request) : undefined;
  return {
    agentId: agent.id,
    workspaceId: agent.workspaceId ?? null,
    title: agent.title ?? null,
    toolName: request ? approvalToolName(agent.provider, request) : null,
    since,
    ...(projected ? { request: projected } : {}),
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
