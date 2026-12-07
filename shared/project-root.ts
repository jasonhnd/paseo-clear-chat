/**
 * The project identity every decision surface matches on.
 *
 * A git worktree is a second checkout of the same repository in another directory. What the
 * person calls "this project" is the repository, not the directory: an answer given in the
 * main checkout and an answer given in a worktree are decisions of one project. This module
 * turns a workspace snapshot into the one string the ledger and its readers compare, and
 * decides whether a stored decision belongs to that project.
 *
 * Rules (v1):
 * 1. A git workspace's identity is its repository root (`projectRootPath`). A main checkout and
 *    every worktree of that repository resolve to the same string, which is the whole point:
 *    decisions cross worktrees, including another branch's.
 * 2. Any other workspace (no `projectKind`, `directory` or `non_git`) has no project root here.
 *    Callers keep using the agent's `cwd`, exactly as before, so a plain folder behaves as it
 *    always did.
 * 3. A path compares after trimming and without trailing separators (`/work/shop/` is
 *    `/work/shop`). This pure comparison does not touch the filesystem: the daemon resolves a
 *    repository root once on disk when it records or queries one (`server/workspace-roots.ts`),
 *    so a symlinked spelling and the on-disk case both arrive here as one string. A path the
 *    process cannot resolve keeps its spelling, and a miss is preferred to a wrong match.
 * 4. A stored decision answers to its `projectRoot` when it has one. An older record written
 *    before this field existed answers to its own `project` (the agent's cwd). That keeps a
 *    main-checkout record usable (its cwd is the repository root) while a record written
 *    inside a worktree, with no root stored, can never match the repository: there is no
 *    truthful way to guess its root.
 *
 * Known limits: a record written by an older build inside a worktree never matches its
 * repository; a repository path the process cannot resolve on disk (a stale path, or another
 * volume) stays two projects when spelled two ways; and a workspace Paseo no longer lists
 * resolves to no root, so that conversation falls back to its cwd.
 */

/** The fields of `PluginWorkspaceSnapshot` (client) or a workspace descriptor (daemon). */
export interface WorkspaceRootFields {
  /** `worktree`, `checkout`, `local_checkout` or `directory`. */
  kind?: string | null;
  /** `git`, `non_git` or `directory`. */
  projectKind?: string | null;
  /** The repository root the host reports for this workspace. */
  projectRootPath?: string | null;
  /** The workspace's own directory. */
  directory?: string | null;
}

/**
 * The comparison form of a project path: trimmed, without trailing separators. A root path
 * (`/`, `C:\`) keeps its separator, and an empty value is null rather than an empty project.
 */
export function normalizeProjectPath(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const path = value.trim();
  if (!path) return null;
  const stripped = path.replace(/[\\/]+$/, "");
  // `/` is the root itself, and `C:` without its separator means another directory on Windows.
  if (!stripped || /^[A-Za-z]:$/.test(stripped)) return path;
  return stripped;
}

/**
 * The repository root of a git workspace, or null when this workspace has no root to share.
 * Null never means "put an empty string in the ledger": callers fall back to the agent's cwd.
 *
 * A worktree's own directory is never its repository's root. The host must name a root that
 * differs from the worktree directory; an empty `projectRootPath` or the worktree path itself
 * answers null, and the caller keeps the cwd instead of treating one worktree as a project.
 * A checkout may use its own directory when the host reports no root separately.
 */
export function projectRootOfWorkspace(
  workspace: WorkspaceRootFields | null | undefined,
): string | null {
  if (!workspace) return null;
  if (workspace.projectKind !== "git") return null;
  const root = normalizeProjectPath(workspace.projectRootPath);
  const directory = normalizeProjectPath(workspace.directory);
  if (workspace.kind === "worktree") {
    if (!root) return null;
    if (directory && root === directory) return null;
    return root;
  }
  return root ?? directory;
}

/** The project a stored decision answers to: its root, or the cwd of an older record. */
export function decisionProjectKey(
  row: { project?: string | null; projectRoot?: string | null },
): string | null {
  return normalizeProjectPath(row.projectRoot) ?? normalizeProjectPath(row.project);
}

/** True when a stored decision belongs to the project identified by `projectRoot`. */
export function belongsToProject(
  row: { project?: string | null; projectRoot?: string | null },
  projectRoot: string,
): boolean {
  const key = decisionProjectKey(row);
  const wanted = normalizeProjectPath(projectRoot);
  return key !== null && wanted !== null && key === wanted;
}
