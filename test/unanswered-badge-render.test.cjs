const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const ui = {
  WorkspaceRowBadge: props => ({ type: "WorkspaceRowBadge", props }),
  // The host draws the trailing slot; the stub does the same so the count component runs.
  SidebarRow: props => ({ type: "SidebarRow", props: { ...props, children: props.trailing } }),
};

const HOST = { id: "host", label: "Host" };
const LAYOUT = { compact: false, platform: "web" };
const THEME = { colors: { foregroundMuted: "#8a8a8a", foreground: "#f5f5f5" } };

const ROW = (agentId, questionCount) => ({
  agentId,
  title: null,
  askedAt: 1_000,
  questionCount,
  firstQuestionTitle: "Question",
});

const AGENTS = [
  { agent: { id: "a", workspaceId: "w1", status: "idle" } },
  { agent: { id: "b", workspaceId: "w1", status: "idle" } },
  { agent: { id: "c", workspaceId: "w2", status: "idle" } },
];

function setup(t, options = {}) {
  let requests = 0;
  const h = createToolHarness("web", {
    ui,
    preferences: { showUnansweredCounts: true, ...options.preferences },
  });
  t.after(() => {
    h.unmount();
    h.dispose();
  });
  const badges = h.load("client/unanswered-badges.ts");
  const stop = badges.startUnansweredBadges({
    request: async () => {
      requests += 1;
      return {
        rows: options.rows ?? [ROW("a", 2), ROW("b", 1), ROW("c", 1)],
        permissions: options.permissions,
        unchecked: [],
        directoryPartial: false,
        unsupported: false,
        readMs: 0,
      };
    },
    agents: { list: async () => ({ entries: options.agents ?? AGENTS }) },
  });
  t.after(stop);
  return { h, badges, requests: () => requests };
}

const badgeProps = workspaceId => ({ workspaceId, host: HOST, layout: LAYOUT, theme: THEME });

test("a workspace badge shows the conversations waiting in that workspace", async t => {
  const { h, badges } = setup(t);
  await badges.unansweredBadgesReady();
  const Badge = h.load("client/components/unanswered-badges.tsx").WorkspaceUnansweredBadge;
  const w1 = h.draw({ type: Badge, props: badgeProps("w1") }, "badge-w1");
  assert.equal(w1.type, "WorkspaceRowBadge");
  assert.equal(w1.props.label, "2", "one conversation counts once, however many questions it asks");
  assert.equal(w1.props.tone, "warning");
  assert.equal(w1.props.accessibilityLabel, "2 conversations waiting");
  const w2 = h.draw({ type: Badge, props: badgeProps("w2") }, "badge-w2");
  assert.equal(w2.props.label, "1");
  assert.equal(w2.props.accessibilityLabel, "1 conversation waiting");
});

test("an approval counts in its own workspace without double-counting a conversation with questions", async t => {
  const { h, badges } = setup(t, {
    rows: [ROW("a", 2)],
    agents: [],
    permissions: [
      { agentId: "a", workspaceId: "w1", title: null, since: 1_000, toolName: "Shell" },
      { agentId: "b", workspaceId: "w2", title: null, since: null, toolName: null },
      { agentId: "c", workspaceId: null, title: null, since: null, toolName: null },
    ],
  });
  await badges.unansweredBadgesReady();
  const { WorkspaceUnansweredBadge: Badge, UnansweredSidebarCount: Sidebar } = h.load("client/components/unanswered-badges.tsx");
  for (const workspaceId of ["w1", "w2"]) {
    assert.equal(h.draw({ type: Badge, props: badgeProps(workspaceId) }, workspaceId).props.label, "1");
  }
  const sidebar = h.draw({ type: Sidebar, props: { theme: THEME } });
  assert.equal(h.text(sidebar), "3");
  assert.equal(sidebar.props.accessibilityLabel, "3 conversations waiting");
});

test("a workspace with no waiting questions draws no badge", async t => {
  const { h, badges } = setup(t);
  await badges.unansweredBadgesReady();
  const Badge = h.load("client/components/unanswered-badges.tsx").WorkspaceUnansweredBadge;
  const empty = h.draw({ type: Badge, props: badgeProps("w3") }, "badge-w3");
  assert.equal(empty, null);
});

test("a waiting conversation with no known workspace stays in the sidebar total only", async t => {
  const { h, badges } = setup(t, { rows: [ROW("a", 2), ROW("gone", 4)] });
  await badges.unansweredBadgesReady();
  const Badge = h.load("client/components/unanswered-badges.tsx").WorkspaceUnansweredBadge;
  const w1 = h.draw({ type: Badge, props: badgeProps("w1") }, "badge-w1");
  assert.equal(w1.props.label, "1");

  const Sidebar = h.load("client/my-messages-screen-registration.tsx").MyMessagesSidebarItem;
  const tree = h.draw({
    type: Sidebar,
    props: { openScreen() {}, currentScreen: null, host: HOST, layout: LAYOUT, theme: THEME },
  });
  const row = h.nodes(tree, node => node.type === "SidebarRow")[0];
  assert.ok(row);
  const count = h.nodes(tree, node => node.props.testID === "unanswered-sidebar-count")[0];
  assert.equal(count.props.children, "2");
  assert.equal(count.props.accessibilityLabel, "2 unanswered conversations");
});

test("the sidebar row hides its total when the workspace list has no waiting question", async t => {
  const { h, badges } = setup(t, { rows: [] });
  await badges.unansweredBadgesReady();
  const Sidebar = h.load("client/my-messages-screen-registration.tsx").MyMessagesSidebarItem;
  const tree = h.draw({
    type: Sidebar,
    props: { openScreen() {}, currentScreen: null, host: HOST, layout: LAYOUT, theme: THEME },
  });
  const row = h.nodes(tree, node => node.type === "SidebarRow")[0];
  assert.ok(row);
  assert.equal(h.nodes(tree, node => node.props.testID === "unanswered-sidebar-count").length, 0);
});

test("turning the setting off hides both the workspace badge and the sidebar total", async t => {
  const { h, badges } = setup(t, { preferences: { showUnansweredCounts: false } });
  await badges.unansweredBadgesReady();
  const Badge = h.load("client/components/unanswered-badges.tsx").WorkspaceUnansweredBadge;
  assert.equal(h.draw({ type: Badge, props: badgeProps("w1") }, "badge-w1"), null);

  const Sidebar = h.load("client/my-messages-screen-registration.tsx").MyMessagesSidebarItem;
  const tree = h.draw({
    type: Sidebar,
    props: { openScreen() {}, currentScreen: null, host: HOST, layout: LAYOUT, theme: THEME },
  });
  const row = h.nodes(tree, node => node.type === "SidebarRow")[0];
  assert.ok(row);
  assert.equal(h.nodes(tree, node => node.props.testID === "unanswered-sidebar-count").length, 0);
});

test("client startup registers one workspace row badge item", async t => {
  const h = createToolHarness("web");
  t.after(() => { h.unmount(); h.dispose(); });
  const badges = h.load("client/components/unanswered-badges.tsx");
  const registered = [];
  const stop = badges.registerUnansweredBadges({
    rpc: async () => ({
      rows: [], unchecked: [], directoryPartial: false, unsupported: false, readMs: 0,
    }),
    paseo: { agents: { list: async () => ({ entries: [] }) } },
    addWorkspaceRowBadgeItem(item) {
      registered.push(item);
      return () => {};
    },
  });
  t.after(stop);
  await new Promise(setImmediate);
  assert.equal(registered.length, 1);
  assert.equal(registered[0].id, "unanswered-questions");
  assert.equal(registered[0].icon, "MessageCircleQuestion");
  assert.equal(typeof registered[0].Component, "function");
});

test("drawing five workspace badges does not add a second history call", async t => {
  const { h, badges, requests } = setup(t);
  await badges.unansweredBadgesReady();
  assert.equal(requests(), 1);
  const Badge = h.load("client/components/unanswered-badges.tsx").WorkspaceUnansweredBadge;
  for (const workspaceId of ["w1", "w2", "w3", "w4", "w5"]) {
    h.draw({ type: Badge, props: badgeProps(workspaceId) }, `badge-${workspaceId}`);
  }
  // A badge that rendered would fire its refresh in a microtask; assert after it, otherwise
  // the test passes even when every render starts its own request.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests(), 1);
});

test("the title, sidebar total and workspace badge count the same conversations", async t => {
  // One conversation, two questions: every surface counts one conversation.
  const { h, badges } = setup(t, {
    rows: [ROW("a", 2)],
    agents: [{ agent: { id: "a", workspaceId: "w1", status: "idle" } }],
  });
  await badges.unansweredBadgesReady();

  const Badge = h.load("client/components/unanswered-badges.tsx").WorkspaceUnansweredBadge;
  const workspace = h.draw({ type: Badge, props: badgeProps("w1") }, "badge-w1");
  assert.equal(workspace.props.label, "1");

  const Sidebar = h.load("client/my-messages-screen-registration.tsx").MyMessagesSidebarItem;
  const sidebarTree = h.draw({
    type: Sidebar,
    props: { openScreen() {}, currentScreen: null, host: HOST, layout: LAYOUT, theme: THEME },
  });
  const sidebar = h.nodes(sidebarTree, node => node.props.testID === "unanswered-sidebar-count")[0];
  assert.equal(sidebar.props.children, "1");

  const resources = require("../client/locales/en.json");
  const translate = (key, params = {}) => {
    const raw = key.split(".").reduce((value, part) => value?.[part], resources);
    return String(raw ?? key).replace(/\{\{(\w+)\}\}/g, (_, name) => String(params[name] ?? ""));
  };
  const Component = h.load("client/components/my-messages-unanswered.tsx").MyMessagesUnanswered;
  const feed = {
    mount({ publish }) {
      publish({ status: "ready", rows: [ROW("a", 2)], unchecked: [], directoryPartial: false, stale: false });
      return { ready: Promise.resolve(), stop() {} };
    },
    stop() {},
  };
  const blockTree = h.draw({
    type: Component,
    props: { feed, tokens: h.tokens, t: translate, compact: false },
  }, "block");
  await new Promise(resolve => setImmediate(resolve));
  const text = h.text(h.draw({
    type: Component,
    props: { feed, tokens: h.tokens, t: translate, compact: false },
  }, "block"));
  assert.ok(text.includes("Unanswered question (1)"), text);
  assert.ok(text.includes("2 questions"), "the row still says how many questions it asks");
});
