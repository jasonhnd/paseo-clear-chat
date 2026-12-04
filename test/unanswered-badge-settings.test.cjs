const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const LABELS = {
  en: "Show waiting counts in the sidebar",
  "zh-CN": "在侧栏显示待处理数量",
  ja: "対応待ちの件数をサイドバーに表示",
};

/** A revision-checked in-memory settings host, like the real settings RPC. */
function settingsHost(initial = {}) {
  let values = { preferences: {}, legacyMigrated: true, ...initial };
  let revision = 0;
  return {
    get values() { return structuredClone(values); },
    async rpc(contract, input) {
      if (contract.name.endsWith(".read")) {
        return { status: "ready", revision: String(revision), values: structuredClone(values) };
      }
      if (input.revision !== String(revision)) return { status: "conflict", error: "changed" };
      values = structuredClone(input.values);
      revision += 1;
      return { status: "saved", revision: String(revision), values: structuredClone(values) };
    },
  };
}

test("the sidebar count switch is on by default", () => {
  const h = createToolHarness("web", {
    presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }) },
  });
  const { DEFAULT_PREFERENCES } = h.load("client/preferences.ts");
  assert.equal(DEFAULT_PREFERENCES.showUnansweredCounts, true);
  h.dispose();
});

test("every locale carries the sidebar count copy", () => {
  for (const locale of ["en", "zh-CN", "ja"]) {
    const resources = JSON.parse(readFileSync(`client/locales/${locale}.json`, "utf8"));
    assert.equal(resources.settings.unansweredCounts.waitingLabel, LABELS[locale], `${locale}: settings label`);
    for (const key of ["waitingItemTitle", "waiting", "waitingOne", "workspace", "workspaceOne", "sidebar", "sidebarOne"]) {
      assert.equal(typeof resources.unansweredBadge[key], "string", `${locale}: unansweredBadge.${key}`);
    }
  }
});

test("the settings page shows the sidebar count switch and stores an explicit off", async () => {
  for (const [locale, label] of Object.entries(LABELS)) {
    const server = settingsHost();
    const h = createToolHarness("web", {
      locale,
      settingsPage: true,
      presentationHost: { rpc: server.rpc },
    });
    await new Promise(setImmediate);
    const Page = h.load("client/settings-page.tsx").ClearChatSettingsPage;
    const tree = h.draw({ type: Page, props: { theme: { colors: {} } } });
    assert.ok(h.text(tree).includes(label), `${locale}: ${label}`);
    const toggle = h.nodes(tree, node => node.props.accessibilityRole === "switch"
      && node.props.accessibilityLabel === label)[0];
    assert.ok(toggle, `${locale}: the switch is drawn`);
    assert.equal(toggle.props["aria-checked"], true, `${locale}: on by default`);
    toggle.props.onPress();
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    assert.equal(server.values.preferences.showUnansweredCounts, false, `${locale}: stored off`);
    h.unmount();
    h.dispose();
  }
});

test("waiting copy preserves the legacy sidebar count keys in every locale", () => {
  const legacy = {
    "en": [
      "Show unanswered counts in the sidebar",
      "Counts the lettered questions still waiting in each workspace's conversations. It refreshes on start, once a minute while the app is open, and when a turn ends.",
      "Unanswered questions"
    ],
    "zh-CN": [
      "在侧栏显示未回答的题数",
      "统计各工作区对话中还没回答的字母题。启动时、应用打开期间每分钟一次、以及回合结束时都会刷新。",
      "未回答的问题"
    ],
    "ja": [
      "未回答の質問数をサイドバーに表示",
      "各ワークスペースの会話で回答待ちの選択式質問を数えます。起動時、アプリを開いている間は 1 分に 1 回、ターン終了時にも更新します。",
      "未回答の質問"
    ]
  };
  for (const [locale, expected] of Object.entries(legacy)) {
    const resources = JSON.parse(readFileSync(`client/locales/${locale}.json`, "utf8"));
    const { label, description } = resources.settings.unansweredCounts;
    assert.deepEqual([label, description, resources.unansweredBadge.itemTitle], expected, locale);
  }
});
