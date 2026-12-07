import { realpath } from "node:fs/promises";
import type { PaseoApi } from "@getpaseo/client";
import { normalizeProjectPath, projectRootOfWorkspace } from "../shared/project-root";

/**
 * `workspaceId -> repository root` for one scan.
 *
 * The decision ledger records one project per decision. The conversation directory already
 * carries the agent's `cwd` and its `workspaceId`; the repository root lives on the workspace,
 * which is a separate list. This module reads that list once per scan and maps each workspace
 * to the string the ledger, the "last time" hint, the "This project" line and the agent tool
 * all compare (`shared/project-root.ts`).
 *
 * Rules:
 * - One `workspaces.list()` call per scan, never one per conversation: a scan walks hundreds
 *   of conversations and the workspace list does not change between them.
 * - A host without the workspace API, a refused call, or an entry without a git root adds
 *   nothing to the map. A conversation without a mapping keeps its `cwd` as the project, which
 *   is exactly the behaviour before this feature; an empty string is never written.
 * - Only a git workspace gets a root. Any other workspace is left out, so the caller's `cwd`
 *   stays its project and a plain folder behaves as it did.
 * - Every root is resolved on disk once, when it enters the map: a symlinked spelling and the
 *   on-disk case become the same string, so one repository cannot be recorded as two projects.
 *   A path this process cannot resolve keeps its normalized spelling; the read side resolves
 *   the root it asks with the same way, so a stored root and a fresh snapshot still meet.
 */

/** The root of one workspace, or null when this host or workspace cannot supply one. */
export type WorkspaceRoots = ReadonlyMap<string, string>;

const NO_ROOTS: WorkspaceRoots = new Map();

/**
 * The filesystem's own spelling of a project path, or its normalized spelling when the path
 * cannot be resolved (a stale or unreported path, or a platform that cannot read it). Both the
 * writer and the readers call this, so a repository is one string whichever side asks.
 */
export async function canonicalProjectPath(value: string | null | undefined): Promise<string | null> {
  const normalized = normalizeProjectPath(value);
  if (!normalized) return null;
  try {
    return normalizeProjectPath(await realpath(normalized)) ?? normalized;
  } catch {
    return normalized;
  }
}

interface WorkspaceListEntry {
  id?: unknown;
  workspaceKind?: unknown;
  projectKind?: unknown;
  projectRootPath?: unknown;
  workspaceDirectory?: unknown;
}

/**
 * Read every workspace's project root once. Never throws: a failed or unsupported read is an
 * empty map, and the caller falls back to each conversation's cwd.
 */
export async function readWorkspaceRoots(
  paseo: PaseoApi | null | undefined,
  log?: (message: string, error?: unknown) => void,
): Promise<WorkspaceRoots> {
  const workspaces = paseo?.workspaces;
  if (!workspaces || typeof workspaces.list !== "function") return NO_ROOTS;
  let entries: unknown[];
  try {
    const result = await workspaces.list();
    entries = Array.isArray(result?.entries) ? result.entries : [];
  } catch (error) {
    try {
      log?.("could not list workspaces for the project root", error);
    } catch {
      // Logging must never take the scan down.
    }
    return NO_ROOTS;
  }
  const roots = new Map<string, string>();
  for (const entry of entries as WorkspaceListEntry[]) {
    const id = typeof entry?.id === "string" ? entry.id : "";
    if (!id) continue;
    const root = await canonicalProjectPath(projectRootOfWorkspace({
      kind: typeof entry.workspaceKind === "string" ? entry.workspaceKind : null,
      projectKind: typeof entry.projectKind === "string" ? entry.projectKind : null,
      projectRootPath: typeof entry.projectRootPath === "string" ? entry.projectRootPath : null,
      directory: typeof entry.workspaceDirectory === "string" ? entry.workspaceDirectory : null,
    }));
    if (root) roots.set(id, root);
  }
  return roots;
}

/**
 * The repository root of an agent's workspace, or null when this scan cannot name one.
 *
 * Null is a real answer and is never replaced with the cwd here: the ledger's `projectRoot` must
 * mean "this is the repository", because a record without one is matched only through its own
 * cwd. A non-git workspace, an unknown workspace and a host that cannot list workspaces all
 * answer null, and the record keeps the cwd it always had.
 */
export function workspaceProjectRoot(
  roots: WorkspaceRoots,
  conversation: { workspaceId?: string | null },
): string | null {
  const workspaceId = typeof conversation.workspaceId === "string" ? conversation.workspaceId : "";
  if (!workspaceId) return null;
  return roots.get(workspaceId) ?? null;
}
