const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

test("the undo window is on by default in the real preferences", () => {
  const h = createToolHarness("web", {
    presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }) },
  });
  const { DEFAULT_PREFERENCES } = h.load("client/preferences.ts");
  assert.equal(DEFAULT_PREFERENCES.sendHold, true);
  h.dispose();
});

test("the settings page shows the undo switch and labels it in every language", async t => {
  const expected = {
    en: "Hold sends for 5 seconds so you can undo",
    "zh-CN": "发送前留 5 秒撤销",
    ja: "送信前に 5 秒間の取り消しを設ける",
  };
  for (const [locale, label] of Object.entries(expected)) {
    const h = createToolHarness("web", {
      locale,
      settingsPage: true,
      presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }) },
    });
    await new Promise(setImmediate);
    const Page = h.load("client/settings-page.tsx").ClearChatSettingsPage;
    const tree = h.draw({ type: Page, props: { theme: { colors: {} } } });
    const text = h.text(tree);
    assert.ok(text.includes(label), `${locale}: ${label}`);
    assert.equal(h.nodes(tree, node => node.props.accessibilityRole === "switch").length, 11, `${locale}: eleven switches`);
    h.unmount();
    h.dispose();
  }
});

test("all locales carry the new waited, hold and undo keys", () => {
  for (const locale of ["en", "zh-CN", "ja"]) {
    const resources = JSON.parse(readFileSync(`client/locales/${locale}.json`, "utf8"));
    for (const key of ["waitedMinutes", "waitedHours", "waitedDays", "holdCountdown", "holdUndo", "holdSendNow"]) {
      assert.equal(typeof resources.answerCard[key], "string", `${locale}: answerCard.${key}`);
    }
    assert.equal(typeof resources.settings.sendHold.label, "string", `${locale}: settings.sendHold.label`);
  }
});
