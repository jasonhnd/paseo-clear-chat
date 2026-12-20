const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

function fixture(t) {
  const h = createToolHarness("web", { locale: "en", mountClient: false });
  t.after(h.unmount);
  const contribute = h.load("index.client.tsx").default;
  const screens = new Map();
  const commands = new Map();
  const client = {
    i18n: h.translations.runtime,
    paseo: { agents: {} },
    rpc() {},
    addSettingsScreen() {},
    addSidebarHeaderItem() { return () => {}; },
    addScreen(screen) {
      screens.set(screen.id, screen);
      return () => { screens.delete(screen.id); };
    },
  };
  const addCommandCenterItem = t.mock.fn(item => {
    commands.set(item.id, item);
    return () => { commands.delete(item.id); };
  });
  return { h, contribute, screens, commands, client, addCommandCenterItem };
}

test("the global Answer queue command has a localized title and opens the registered screen", async t => {
  const { h, contribute, screens, commands, client, addCommandCenterItem } = fixture(t);
  const stop = contribute({ ...client, addCommandCenterItem });
  t.after(async () => {
    await stop();
    assert.equal(commands.size, 0);
    assert.equal(screens.size, 0);
  });
  assert.equal(addCommandCenterItem.mock.callCount(), 1);
  const item = commands.get("answer-queue");
  assert.equal(item.context, "global");
  assert.deepEqual(item.keywords, ["answer", "question", "queue", "答题", "问题", "队列", "回答", "質問", "キュー"]);
  for (const [locale, title] of [["en", "Answer queue"], ["zh-CN", "答题队列"], ["ja", "回答キュー"]]) {
    h.setLocale(locale);
    assert.equal(h.translations.runtime.resolve(item.title), title);
  }
  const openScreen = t.mock.fn();
  await item.onSelect({ context: "global", openScreen });
  assert.equal(openScreen.mock.callCount(), 1);
  assert.deepEqual(openScreen.mock.calls[0].arguments, [{ screenId: "answer-queue" }]);
  const screen = screens.get(openScreen.mock.calls[0].arguments[0].screenId);
  const tree = h.draw({ type: screen.Component, props: {
    host: { id: "host" }, theme: { colors: {} }, layout: { compact: true, platform: "web" }, params: {},
  } });
  assert.equal(h.nodes(tree, node => node.props.testID === "answer-queue").length, 1);
});

test("the command center row leaves an already-open answer queue alone", async t => {
  const { h, contribute, screens, commands, client, addCommandCenterItem } = fixture(t);
  const stop = contribute({ ...client, addCommandCenterItem });
  t.after(async () => {
    await stop();
    assert.equal(commands.size, 0);
    assert.equal(screens.size, 0);
  });
  const item = commands.get("answer-queue");
  const openScreen = t.mock.fn();
  await item.onSelect({ context: "global", openScreen });
  assert.equal(openScreen.mock.callCount(), 1, "the first click opens the queue");
  assert.deepEqual(openScreen.mock.calls[0].arguments, [{ screenId: "answer-queue" }]);
  const screen = screens.get("answer-queue");
  h.draw({ type: screen.Component, props: {
    host: { id: "host" }, theme: { colors: {} }, layout: { compact: true, platform: "web" }, params: {},
  } });
  assert.equal(h.nodes(h.currentTree(), node => node.props.testID === "answer-queue").length, 1);
  await item.onSelect({ context: "global", openScreen });
  assert.equal(openScreen.mock.callCount(), 1, "a click while the queue is open does not stack a second one");
  h.unmount();
  await item.onSelect({ context: "global", openScreen });
  assert.equal(openScreen.mock.callCount(), 2, "closing the queue gives the command center row back");
  assert.deepEqual(openScreen.mock.calls[1].arguments, [{ screenId: "answer-queue" }]);
});

test("a host without the command center API still registers the Answer queue screen", async t => {
  const { contribute, screens, commands, client } = fixture(t);
  const stop = contribute(client);
  assert.equal(screens.has("answer-queue"), true);
  assert.equal(commands.size, 0);
  await stop();
});

test("the command is not registered when the host cannot register its target screen", async t => {
  const { contribute, client, addCommandCenterItem } = fixture(t);
  const stop = contribute({ ...client, addScreen: undefined, addCommandCenterItem });
  assert.equal(addCommandCenterItem.mock.callCount(), 0);
  await stop();
});
