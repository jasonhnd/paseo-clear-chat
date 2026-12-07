const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const reply = "1) Which plan?\nA Basic\nB Pro\n\nReply with 1A.";
const at = 10;

/** A workspace reference as a host sends it, with the key the harness looks it up by. */
function workspaceRef(id) {
  return { kind: "workspace", hostId: "host-1", id, key: JSON.stringify(["host-1", id]) };
}

function fixture(t, options = {}) {
  const workspace = options.workspace === undefined ? workspaceRef("ws-1") : options.workspace;
  const agents = {
    a: {
      status: "idle",
      cwd: options.cwd ?? "/work/shop-api",
      ...(workspace ? { workspace } : {}),
    },
  };
  const workspaces = new Map();
  if (workspace && options.snapshot !== undefined) workspaces.set(workspace.key, options.snapshot);
  const h = createToolHarness("ios", {
    width: 390,
    locale: "en",
    agents,
    ...(workspace && options.snapshot !== undefined ? { workspaces } : {}),
    preferences: { showAnswerCard: true, showLastDecision: true },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const card = h.load("client/option-session.ts");
  const last = h.load("client/last-decision.ts");
  last.resetLastDecisionCache();
  const calls = [];
  last.setLastDecisionReader(async input => { calls.push(input); return { matches: [] }; });
  t.after(() => last.setLastDecisionReader(null));
  const { OptionCard } = h.load("client/components/option-card.tsx");
  card.publishAssistantReply("a", { at, text: reply });
  const draw = () => h.draw({ type: OptionCard, props: { agentId: "a", at, tokens: h.tokens } }, `reply-${at}`);
  return { h, draw, calls };
}

const tick = () => new Promise(setImmediate);

test("a card in a worktree asks for its repository root, not the worktree directory", async t => {
  const { draw, calls } = fixture(t, {
    cwd: "/work/shop-api",
    snapshot: { kind: "worktree", projectKind: "git", projectRootPath: "/work/shop", directory: "/work/shop-api" },
  });
  draw();
  await tick();
  draw();
  await tick();
  assert.equal(calls.length, 1, "one read per card open");
  assert.equal(calls[0].project, "/work/shop");
});

test("a card in the main checkout and one in a worktree send the same project", async t => {
  const checkout = fixture(t, {
    cwd: "/work/shop",
    workspace: workspaceRef("ws-1"),
    snapshot: { kind: "checkout", projectKind: "git", projectRootPath: "/work/shop", directory: "/work/shop" },
  });
  checkout.draw();
  await tick();
  assert.equal(checkout.calls[0].project, "/work/shop");
});

test("a non-git workspace, an unreadable snapshot and no workspace keep the agent's cwd", async t => {
  const cases = [
    // A plain folder is not a repository.
    { cwd: "/work/notes", snapshot: { kind: "directory", projectKind: "directory", projectRootPath: "/work/notes", directory: "/work/notes" } },
    // The host lists no snapshot for the workspace.
    { cwd: "/work/notes" },
    // A host whose agent snapshot carries no workspace at all.
    { cwd: "/work/notes", workspace: null },
  ];
  for (const options of cases) {
    const { draw, calls } = fixture(t, options);
    draw();
    await tick();
    assert.equal(calls[0].project, options.cwd, JSON.stringify(options));
  }
});

test("a trailing separator on the root is normalized before it is sent", async t => {
  const { draw, calls } = fixture(t, {
    cwd: "/work/shop-api",
    snapshot: { kind: "worktree", projectKind: "git", projectRootPath: "/work/shop/", directory: "/work/shop-api" },
  });
  draw();
  await tick();
  assert.equal(calls[0].project, "/work/shop");
});
