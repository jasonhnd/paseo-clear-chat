import { useAgent, useWorkspace } from "@getpaseo/plugin/client";
import type { WorkspaceRef } from "@getpaseo/plugin/client";
import { normalizeProjectPath, projectRootOfWorkspace } from "../shared/project-root";

/**
 * The project identity the card sends with its two decision reads.
 *
 * The card used to send the agent's `cwd`. That made every git worktree a project of its own, so
 * an answer given in the main checkout was invisible inside the repository's worktrees, and one
 * given in a worktree was invisible everywhere else. This hook reads the agent's workspace once
 * and returns the repository root the host reports for it (`shared/project-root.ts`), which
 * every worktree of that repository shares.
 *
 * Falling back is deliberate and never invents a project: a workspace the host cannot resolve,
 * a workspace that is not a git repository, and a card drawn without any workspace (for example
 * a test fixture) keep the agent's `cwd`, exactly what the card sent before. A conversation with
 * neither a root nor a cwd sends nothing and draws no decision lines.
 */

/** A reference no host resolves; `useWorkspace` answers null for it, so the cwd fallback applies. */
const NO_WORKSPACE = Object.freeze({ kind: "workspace", hostId: "", id: "", key: "" }) as unknown as WorkspaceRef;

interface ProjectIdentity {
  workspace: WorkspaceRef | null;
  cwd: string | null;
}

/** Two reads of one agent are equal while its workspace and cwd stay put. */
function sameProjectIdentity(left: ProjectIdentity | null, right: ProjectIdentity | null): boolean {
  return left?.workspace?.key === right?.workspace?.key && left?.cwd === right?.cwd;
}

/** The project root of this conversation, or its cwd when the host gives no root. */
export function useProjectRoot(agentId: string): string | null {
  const identity = useAgent(
    agentId,
    agent => ({ workspace: agent.workspace ?? null, cwd: agent.cwd ?? null }),
    sameProjectIdentity,
  );
  const root = useWorkspace(identity?.workspace ?? NO_WORKSPACE, snapshot => projectRootOfWorkspace(snapshot));
  return normalizeProjectPath(root) ?? normalizeProjectPath(identity?.cwd);
}
