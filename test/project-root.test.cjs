const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const root = tsModules.load(join(repositoryRoot, "shared/project-root.ts"));

const worktree = {
  kind: "worktree",
  projectKind: "git",
  projectRootPath: "/work/shop",
  directory: "/work/shop-api",
};
const checkout = {
  kind: "checkout",
  projectKind: "git",
  projectRootPath: "/work/shop",
  directory: "/work/shop",
};

test("a project path compares without trailing separators but keeps a real root", () => {
  assert.equal(root.normalizeProjectPath("/work/shop/"), "/work/shop");
  assert.equal(root.normalizeProjectPath("  /work/shop//  "), "/work/shop");
  assert.equal(root.normalizeProjectPath("/"), "/");
  assert.equal(root.normalizeProjectPath("C:\\"), "C:\\");
  assert.equal(root.normalizeProjectPath("C:\\work\\shop\\"), "C:\\work\\shop");
  assert.equal(root.normalizeProjectPath(""), null);
  assert.equal(root.normalizeProjectPath("   "), null);
  assert.equal(root.normalizeProjectPath(null), null);
  assert.equal(root.normalizeProjectPath(undefined), null);
  // Two different spellings stay two projects: no case folding, no symlink search.
  assert.notEqual(root.normalizeProjectPath("/Work/Shop"), root.normalizeProjectPath("/work/shop"));
});

test("a git worktree and its checkout report the same project root", () => {
  assert.equal(root.projectRootOfWorkspace(worktree), "/work/shop");
  assert.equal(root.projectRootOfWorkspace(checkout), "/work/shop");
  // The worktree's own directory never becomes the project.
  assert.notEqual(root.projectRootOfWorkspace(worktree), worktree.directory);
  // The host's own kinds are read the same way.
  assert.equal(root.projectRootOfWorkspace({ ...worktree, kind: "local_checkout" }), "/work/shop");
});

test("a workspace that is not a git repository has no project root", () => {
  assert.equal(root.projectRootOfWorkspace({ kind: "directory", projectKind: "directory", projectRootPath: "/work/notes", directory: "/work/notes" }), null);
  assert.equal(root.projectRootOfWorkspace({ kind: "checkout", projectKind: "non_git", projectRootPath: "/work/notes", directory: "/work/notes" }), null);
  // An older snapshot with no project kind cannot prove a repository.
  assert.equal(root.projectRootOfWorkspace({ kind: "worktree", projectRootPath: "/work/shop", directory: "/work/shop-api" }), null);
  assert.equal(root.projectRootOfWorkspace(null), null);
  assert.equal(root.projectRootOfWorkspace(undefined), null);
});

test("a worktree never borrows its own directory as the project root", () => {
  // The host must name a root that differs from the worktree; an empty field or the worktree
  // path itself is not proof of a repository root, so the caller keeps its cwd.
  assert.equal(root.projectRootOfWorkspace({ ...worktree, projectRootPath: "" }), null);
  assert.equal(root.projectRootOfWorkspace({ ...worktree, projectRootPath: "   " }), null);
  assert.equal(root.projectRootOfWorkspace({ ...worktree, projectRootPath: worktree.directory }), null);
  assert.equal(root.projectRootOfWorkspace({ ...worktree, projectRootPath: `${worktree.directory}/` }), null);
  assert.equal(root.projectRootOfWorkspace({ ...worktree, projectRootPath: "", directory: "" }), null);
  assert.equal(root.projectRootOfWorkspace({ projectKind: "git" }), null);
  // A checkout may use its own directory when the host reports no root separately.
  assert.equal(root.projectRootOfWorkspace({
    kind: "checkout", projectKind: "git", projectRootPath: "", directory: "/work/shop",
  }), "/work/shop");
});

test("a stored decision answers to its root, and an older one only to its own cwd", () => {
  assert.equal(root.decisionProjectKey({ project: "/work/shop-api", projectRoot: "/work/shop" }), "/work/shop");
  assert.equal(root.decisionProjectKey({ project: "/work/shop-api/" }), "/work/shop-api");
  assert.equal(root.decisionProjectKey({ project: "/work/shop", projectRoot: null }), "/work/shop");
  assert.equal(root.decisionProjectKey({ project: null, projectRoot: "/work/shop" }), "/work/shop");
  assert.equal(root.decisionProjectKey({}), null);
  assert.equal(root.decisionProjectKey({ project: "", projectRoot: "  " }), null);
});

test("worktrees of one repository share decisions; another repository does not", () => {
  const fromCheckout = { project: "/work/shop", projectRoot: "/work/shop" };
  const fromWorktree = { project: "/work/shop-api", projectRoot: "/work/shop" };
  const anotherRepository = { project: "/work/other-api", projectRoot: "/work/other" };
  assert.equal(root.belongsToProject(fromCheckout, "/work/shop"), true);
  assert.equal(root.belongsToProject(fromWorktree, "/work/shop"), true, "a worktree's decision belongs to the repository");
  assert.equal(root.belongsToProject(anotherRepository, "/work/shop"), false);
  // The cwd a worktree used to be keyed by is not a project of its own any more.
  assert.equal(root.belongsToProject(fromWorktree, "/work/shop-api"), false);
  // A trailing separator on either side is the same directory.
  assert.equal(root.belongsToProject(fromWorktree, "/work/shop/"), true);
});

test("an older record without a root matches only when its own cwd is exactly the root", () => {
  // Written in the main checkout before this feature: its cwd was the repository root.
  assert.equal(root.belongsToProject({ project: "/work/shop" }, "/work/shop"), true);
  // Written in a worktree before this feature: nothing truthfully names its root.
  assert.equal(root.belongsToProject({ project: "/work/shop-api" }, "/work/shop"), false);
  // A root cannot be borrowed from the other side either.
  assert.equal(root.belongsToProject({ projectRoot: "/work/shop" }, "/work/shop-api"), false);
  assert.equal(root.belongsToProject({ project: null }, "/work/shop"), false);
  assert.equal(root.belongsToProject({ project: "/work/shop" }, ""), false);
});
