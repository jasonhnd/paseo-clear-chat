const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { teardown } = require("./helpers/teardown.cjs");

test("What I said opens the registered Answer queue without another sidebar item", async t => {
  const h = createToolHarness("web", { locale: "en" });
  const screens = [];
  const removed = [];
  const sidebarItems = [];
  const openScreen = t.mock.fn();
  const registerPanel = t.mock.fn(() => () => {});
  const registerHeaderButton = t.mock.fn(() => ({ remove() {} }));
  const stop = h.load("index.client.tsx").default({
    i18n: h.translations.runtime,
    paseo: {
      agents: {},
      workspaces: { list: async () => ({ entries: [{ id: "workspace" }] }) },
    },
    rpc() {},
    addSettingsScreen() {},
    addScreen(screen) { screens.push(screen); return () => { removed.push(screen.id); }; },
    addSidebarHeaderItem(item) { sidebarItems.push(item.id); return () => {}; },
    openScreen,
    addAgentPanel: registerPanel,
    addHeaderButton: registerHeaderButton,
    openPanel() {},
  });
  let stopped = false;
  const stopOnce = async () => {
    if (stopped) return;
    stopped = true;
    await stop();
  };
  teardown(t, null, stopOnce, () => h.dispose());

  await new Promise(setImmediate);
  assert.deepEqual(screens.map(screen => screen.id), ["my-messages-today", "answer-queue"]);
  assert.deepEqual(sidebarItems, ["my-messages-today"]);
  assert.equal(registerPanel.mock.callCount(), 0);
  // Clear Chat registers no conversation header button at all.
  assert.equal(registerHeaderButton.mock.callCount(), 0);
  const tree = h.draw({ type: screens[0].Component, props: {
    host: { id: "host" }, theme: { colors: {} }, layout: { compact: true, platform: "web" }, params: {},
  } });
  const row = h.nodes(tree, node => node.props.testID === "my-messages-answer-queue")[0];
  assert.equal(h.text(row), "Answer queue");
  row.props.onPress();
  assert.deepEqual(openScreen.mock.calls[0].arguments, [{ screenId: "answer-queue" }]);
  h.unmount();
  await stopOnce();
  assert.deepEqual(removed, ["my-messages-today", "answer-queue"]);
});
