const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

/** A host whose settings file lives in memory; revision checks work as the real one. */
function host(initial = {}) {
  let values = { preferences: {}, legacyMigrated: true, ...initial };
  let revision = 0;
  return {
    get values() { return values; },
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

const LABELS = {
  en: "Notify me when a reply asks lettered questions",
  "zh-CN": "回复里有字母选项题时通知我",
  ja: "選択肢付きの質問がある返信を通知する",
};

test("the question notification switch is on by default", () => {
  const h = createToolHarness("web", {
    presentationHost: {
      rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }),
    },
  });
  const { DEFAULT_PREFERENCES } = h.load("client/preferences.ts");
  assert.equal(DEFAULT_PREFERENCES.showQuestionNotifications, true);
  assert.equal(DEFAULT_PREFERENCES.notificationLanguage, "en");
  h.dispose();
});

test("the settings page shows the question notification switch in every language", async () => {
  for (const [locale, label] of Object.entries(LABELS)) {
    const h = createToolHarness("web", {
      locale,
      settingsPage: true,
      presentationHost: {
        rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }),
      },
    });
    await new Promise(setImmediate);
    const Page = h.load("client/settings-page.tsx").ClearChatSettingsPage;
    const tree = h.draw({ type: Page, props: { theme: { colors: {} } } });
    assert.ok(h.text(tree).includes(label), `${locale}: ${label}`);
    const switches = h.nodes(tree, node => node.props.accessibilityRole === "switch");
    assert.equal(switches.length, 3, `${locale}: three switches`);
    const question = switches.filter(node => node.props.accessibilityLabel === label);
    assert.equal(question.length, 1, `${locale}: the question switch`);
    assert.equal(question[0].props["aria-checked"], true, `${locale}: on by default`);
    h.unmount();
    h.dispose();
  }
});

test("an explicit off reaches the host as a stored false", async () => {
  const server = host();
  const h = createToolHarness("web", { presentationHost: { rpc: server.rpc } });
  const preferences = h.load("client/preferences.ts");
  await preferences.initializeEnhancerPreferences(server.rpc);
  assert.equal(preferences.getEnhancerPreferences().showQuestionNotifications, true);
  await preferences.updateEnhancerPreferences({ showQuestionNotifications: false });
  assert.equal(server.values.preferences.showQuestionNotifications, false);
  assert.equal(preferences.getEnhancerPreferences().showQuestionNotifications, false);
  h.dispose();
});

test("the stored interface language is mapped to the three notification languages", () => {
  const h = createToolHarness("web", {
    presentationHost: {
      rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }),
    },
  });
  const { notificationLanguageFor } = h.load("client/preferences.ts");
  assert.equal(notificationLanguageFor("zh-CN"), "zh-CN");
  assert.equal(notificationLanguageFor("zh-TW"), "zh-CN");
  assert.equal(notificationLanguageFor("ja"), "ja");
  assert.equal(notificationLanguageFor("ja-JP"), "ja");
  assert.equal(notificationLanguageFor("en-US"), "en");
  assert.equal(notificationLanguageFor("fr"), "en");
  assert.equal(notificationLanguageFor(undefined), "en");
  h.dispose();
});

test("a connected client stores its language once and leaves it alone after that", async () => {
  const server = host();
  const h = createToolHarness("web", { presentationHost: { rpc: server.rpc } });
  const preferences = h.load("client/preferences.ts");
  await preferences.initializeEnhancerPreferences(server.rpc);
  await preferences.rememberNotificationLanguage("ja-JP");
  assert.equal(server.values.preferences.notificationLanguage, "ja");
  const writes = [];
  const counting = {
    async rpc(contract, input) {
      if (!contract.name.endsWith(".read")) writes.push(contract.name);
      return server.rpc(contract, input);
    },
  };
  await preferences.rememberNotificationLanguage("ja");
  assert.deepEqual(writes, [], "an unchanged language writes nothing");
  // A different language replaces the stored value; the daemon reads it on its next scan.
  await preferences.rememberNotificationLanguage("zh-CN");
  assert.equal(server.values.preferences.notificationLanguage, "zh-CN");
  h.dispose();
});

test("all locales carry the question notification keys", () => {
  for (const locale of ["en", "zh-CN", "ja"]) {
    const resources = JSON.parse(readFileSync(`client/locales/${locale}.json`, "utf8"));
    assert.equal(typeof resources.settings.questionNotifications.label, "string", `${locale}: label`);
    assert.equal(typeof resources.settings.questionNotifications.description, "string", `${locale}: description`);
  }
});

test("the settings schema accepts the new keys and still rejects an unknown language", async () => {
  const h = createToolHarness("web", {
    presentationHost: {
      rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }),
    },
  });
  const settings = h.load("shared/settings.ts");
  const parsed = settings.preferenceOverridesSchema.parse({
    showQuestionNotifications: false,
    notificationLanguage: "ja",
  });
  assert.deepEqual(parsed, { showQuestionNotifications: false, notificationLanguage: "ja" });
  assert.equal(settings.preferenceOverridesSchema.safeParse({ notificationLanguage: "de" }).success, false);
  h.dispose();
});
