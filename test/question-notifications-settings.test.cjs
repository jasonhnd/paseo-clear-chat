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
  assert.equal(DEFAULT_PREFERENCES.questionNudgeAfter30Minutes, true,
    "the thirty-minute reminder is on by default");
  assert.equal(DEFAULT_PREFERENCES.questionNudgeAfter2Hours, false,
    "the two-hour reminder is off by default");
  assert.equal(DEFAULT_PREFERENCES.questionNudgeQuietStart, "");
  assert.equal(DEFAULT_PREFERENCES.questionNudgeQuietEnd, "");
  assert.deepEqual(DEFAULT_PREFERENCES.questionNudgeSnoozes, []);
  assert.deepEqual(DEFAULT_PREFERENCES.questionNudgeReplySnoozes, []);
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
    assert.equal(switches.length, 11, `${locale}: eleven switches`);
    const question = switches.filter(node => node.props.accessibilityLabel === label);
    assert.equal(question.length, 1, `${locale}: the question switch`);
    assert.equal(question[0].props["aria-checked"], true, `${locale}: on by default`);
    const r = JSON.parse(readFileSync(`client/locales/${locale}.json`, "utf8"));
    const { description, optionPreview } = r.settings.questionNotifications;
    assert.ok(h.text(tree).includes(`${description}${locale === "en" ? " " : ""}${optionPreview}`),
      `${locale}: the two notification sentences use the locale's spacing`);
    for (const expected of [
      r.settings.questionNotifications.remind30Label,
      r.settings.questionNotifications.remind2hLabel,
      r.settings.questionNotifications.quietLabel,
    ]) {
      assert.ok(h.text(tree).includes(expected), `${locale}: ${expected}`);
    }
    for (const expected of [
      r.settings.questionNotifications.quietStart,
      r.settings.questionNotifications.quietEnd,
    ]) {
      assert.equal(h.nodes(tree, node => node.props.accessibilityLabel === expected).length, 1,
        `${locale}: ${expected}`);
    }
    const reminder = switches.filter(node =>
      node.props.accessibilityLabel === r.settings.questionNotifications.remind30Label);
    const second = switches.filter(node =>
      node.props.accessibilityLabel === r.settings.questionNotifications.remind2hLabel);
    assert.equal(reminder.length, 1, `${locale}: the thirty-minute switch`);
    assert.equal(second.length, 1, `${locale}: the two-hour switch`);
    assert.equal(reminder[0].props["aria-checked"], true, `${locale}: thirty minutes on`);
    assert.equal(second[0].props["aria-checked"], false, `${locale}: two hours off`);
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

test("every locale shows a separate, default-off approval notification switch", async () => {
  for (const locale of Object.keys(LABELS)) {
    const server = host({ preferences: { showQuestionNotifications: false } });
    const h = createToolHarness("web", { locale, settingsPage: true, presentationHost: { rpc: server.rpc } });
    try {
      await new Promise(setImmediate);
      const Page = h.load("client/settings-page.tsx").ClearChatSettingsPage;
      const tree = h.draw({ type: Page, props: { theme: { colors: {} } } });
      const { settings } = require(`../client/locales/${locale}.json`);
      const [approval] = h.nodes(tree, node => node.props.accessibilityRole === "switch"
        && node.props.accessibilityLabel === settings.approvalNotifications.label);
      assert.ok(approval, locale);
      assert.equal(approval.props["aria-checked"], false, locale);
      assert.ok(h.text(tree).includes(settings.approvalNotifications.description), locale);
      approval.props.onPress();
      await new Promise(setImmediate);
      assert.equal(server.values.preferences.showApprovalNotifications, true, locale);
      assert.equal(server.values.preferences.showQuestionNotifications, false, locale);
    } finally {
      h.unmount();
      h.dispose();
    }
  }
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
  // This test drives the preferences module directly; no client may connect alongside it.
  const h = createToolHarness("web", { mountClient: false, presentationHost: { rpc: server.rpc } });
  const preferences = h.load("client/preferences.ts");
  const writes = [];
  // Install the counting host on the module itself: a separate object that is never passed
  // to `initializeEnhancerPreferences` would not observe a single write.
  const counting = {
    async rpc(contract, input) {
      if (!contract.name.endsWith(".read")) writes.push(contract.name);
      return server.rpc(contract, input);
    },
  };
  await preferences.initializeEnhancerPreferences(counting.rpc);
  await preferences.rememberNotificationLanguage("ja-JP");
  assert.equal(server.values.preferences.notificationLanguage, "ja");
  assert.equal(writes.length, 1);
  await preferences.rememberNotificationLanguage("ja");
  assert.equal(writes.length, 1, "an unchanged language writes nothing");
  await preferences.rememberNotificationLanguage("ja", { explicit: true });
  assert.equal(writes.length, 1, "even an explicit call with the same language writes nothing");
  // A real language switch is explicit; the daemon reads the new value on its next scan.
  await preferences.rememberNotificationLanguage("zh-CN", { explicit: true });
  assert.equal(writes.length, 2);
  assert.equal(server.values.preferences.notificationLanguage, "zh-CN");
  h.dispose();
});

test("a plain client load cannot overwrite the language another client stored", async () => {
  const server = host({ preferences: { notificationLanguage: "ja" } });
  const h = createToolHarness("web", { presentationHost: { rpc: server.rpc } });
  const preferences = h.load("client/preferences.ts");
  const writes = [];
  const counting = {
    async rpc(contract, input) {
      if (!contract.name.endsWith(".read")) writes.push(contract.name);
      return server.rpc(contract, input);
    },
  };
  await preferences.initializeEnhancerPreferences(counting.rpc);
  await preferences.rememberNotificationLanguage("en-US");
  assert.deepEqual(writes, [], "a plain call must not flip the stored language");
  assert.equal(server.values.preferences.notificationLanguage, "ja");
  await preferences.rememberNotificationLanguage("en-US", { explicit: true });
  assert.equal(writes.length, 1, "an explicit switch may replace it");
  assert.equal(server.values.preferences.notificationLanguage, "en");
  h.dispose();
});

test("a language write leaves the legacy browser import open", async () => {
  const server = host({ legacyMigrated: false });
  const h = createToolHarness("web", { mountClient: false, presentationHost: { rpc: server.rpc } });
  const preferences = h.load("client/preferences.ts");
  await preferences.initializeEnhancerPreferences(server.rpc);
  await preferences.rememberNotificationLanguage("ja");
  assert.equal(server.values.preferences.notificationLanguage, "ja");
  assert.equal(server.values.legacyMigrated, false,
    "a language write is not an explicit settings edit");
  h.dispose();
});

test("a client that only connects does not rewrite the stored language", async () => {
  const server = host({ preferences: { notificationLanguage: "ja" } });
  const h = createToolHarness("web", { locale: "en-US", presentationHost: { rpc: server.rpc } });
  const writes = [];
  const stop = h.load("index.client.tsx").default({
    i18n: h.translations.runtime,
    paseo: { agents: {} },
    rpc: async (contract, input) => {
      if (!contract.name.endsWith(".read")) writes.push(contract.name);
      return server.rpc(contract, input);
    },
    addSettingsScreen() { return () => {}; },
    addScreen() { return () => {}; },
    addSidebarHeaderItem() { return () => {}; },
    addAgentPanel() { return () => {}; },
    addHeaderButton() { return { remove() {} }; },
    openPanel() {},
  });
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.deepEqual(writes, [], "connecting alone must not write the language");
  assert.equal(server.values.preferences.notificationLanguage, "ja", "the stored value is untouched");
  stop();
  h.dispose();
});

test("a connecting client seeds a missing language with its own", async () => {
  const server = host();
  const writes = [];
  // The harness mounts the client the way the host does; it is the connection under test.
  const h = createToolHarness("web", {
    locale: "ja-JP",
    presentationHost: {
      rpc: async (contract, input) => {
        if (!contract.name.endsWith(".read")) writes.push(contract.name);
        return server.rpc(contract, input);
      },
    },
  });
  for (let tick = 0; tick < 3; tick += 1) await new Promise(setImmediate);
  assert.equal(server.values.preferences.notificationLanguage, "ja",
    "a host with no stored language keeps the language the person is using");
  assert.equal(writes.length, 1, "the connect seeds the value exactly once");
  h.dispose();
});

test("a language call that lands before the settings read is replayed, not dropped", async () => {
  const server = host();
  const h = createToolHarness("web", { mountClient: false, presentationHost: { rpc: server.rpc } });
  const preferences = h.load("client/preferences.ts");
  const writes = [];
  const counting = {
    async rpc(contract, input) {
      if (!contract.name.endsWith(".read")) writes.push(contract.name);
      return server.rpc(contract, input);
    },
  };
  // The settings page can mount before the first read answers; the seed must survive.
  await preferences.rememberNotificationLanguage("ja-JP");
  await preferences.initializeEnhancerPreferences(counting.rpc);
  for (let tick = 0; tick < 3; tick += 1) await new Promise(setImmediate);
  assert.equal(server.values.preferences.notificationLanguage, "ja");
  assert.equal(writes.length, 1, "the early call is replayed once the settings are readable");
  h.dispose();
});

test("a language call queued before the first read is dropped when the client is disposed", async () => {
  let release;
  const read = new Promise(resolve => { release = resolve; });
  const writes = [];
  // The harness mounts the client the way the host does; its first settings read is the one
  // that is still unanswered when the client goes away.
  const h = createToolHarness("web", {
    locale: "ja-JP",
    presentationHost: {
      rpc: async (contract, input) => {
        if (contract.name.endsWith(".read")) {
          const values = await read;
          return { status: "ready", revision: "0", values };
        }
        writes.push(contract.name);
        return { status: "saved", revision: "1", values: input.values };
      },
    },
  });
  const preferences = h.load("client/preferences.ts");
  // A settings page can make this call before the first read answers.
  await preferences.rememberNotificationLanguage("ja-JP");
  h.dispose();
  release({ preferences: {}, legacyMigrated: true });
  for (let tick = 0; tick < 5; tick += 1) await new Promise(setImmediate);
  assert.deepEqual(writes, [], "a disposed client must not replay the queued language write");
  assert.equal(preferences.getEnhancerPreferences().notificationLanguage, "en",
    "the language stays at its default because nothing was written");
});

test("a snooze stores one workspace and local day, replacing that workspace's earlier day", async () => {
  const server = host();
  const h = createToolHarness("web", { mountClient: false, presentationHost: { rpc: server.rpc } });
  const preferences = h.load("client/preferences.ts");
  await preferences.initializeEnhancerPreferences(server.rpc);
  await preferences.snoozeQuestionNudges("ws-1", "2026-12-03");
  assert.deepEqual(server.values.preferences.questionNudgeSnoozes,
    [{ workspaceId: "ws-1", day: "2026-12-03" }]);
  await preferences.snoozeQuestionNudges("ws-1", "2026-12-04");
  assert.deepEqual(server.values.preferences.questionNudgeSnoozes,
    [{ workspaceId: "ws-1", day: "2026-12-04" }],
    "a second snooze for the same workspace replaces its day");
  await preferences.snoozeQuestionNudges("ws-2", "2026-12-04");
  assert.deepEqual(server.values.preferences.questionNudgeSnoozes.map(entry => entry.workspaceId),
    ["ws-1", "ws-2"]);
  h.dispose();
});

test("a reply snooze stores one reply and local day, keeping workspace entries", async () => {
  const server = host();
  const h = createToolHarness("web", { mountClient: false, presentationHost: { rpc: server.rpc } });
  const preferences = h.load("client/preferences.ts");
  await preferences.initializeEnhancerPreferences(server.rpc);
  await preferences.snoozeQuestionNudges("ws-1", "2026-12-03");
  await preferences.snoozeQuestionNudgeReply("agent-a", 1000, "2026-12-03");
  assert.deepEqual(server.values.preferences.questionNudgeReplySnoozes,
    [{ agentId: "agent-a", askedAt: 1000, day: "2026-12-03" }]);
  assert.deepEqual(server.values.preferences.questionNudgeSnoozes,
    [{ workspaceId: "ws-1", day: "2026-12-03" }], "the workspace entry is untouched");

  await preferences.snoozeQuestionNudgeReply("agent-a", 1000, "2026-12-04");
  assert.deepEqual(server.values.preferences.questionNudgeReplySnoozes,
    [{ agentId: "agent-a", askedAt: 1000, day: "2026-12-04" }],
    "a second snooze for the same reply replaces its day");
  await preferences.snoozeQuestionNudgeReply("agent-a", 2000, "2026-12-04");
  await preferences.snoozeQuestionNudgeReply("agent-b", 1000, "2026-12-04");
  assert.deepEqual(server.values.preferences.questionNudgeReplySnoozes,
    [
      { agentId: "agent-a", askedAt: 1000, day: "2026-12-04" },
      { agentId: "agent-a", askedAt: 2000, day: "2026-12-04" },
      { agentId: "agent-b", askedAt: 1000, day: "2026-12-04" },
    ],
    "a new reply in the same conversation is a separate entry");

  await preferences.snoozeQuestionNudgeReply("", 1000, "2026-12-04");
  await preferences.snoozeQuestionNudgeReply("agent-c", Number.NaN, "2026-12-04");
  assert.equal(server.values.preferences.questionNudgeReplySnoozes.length, 3,
    "an empty agent id or a bad instant writes nothing");
  h.dispose();
});

test("reply snoozes keep the newest 100 entries", async () => {
  const server = host();
  const h = createToolHarness("web", { mountClient: false, presentationHost: { rpc: server.rpc } });
  const preferences = h.load("client/preferences.ts");
  await preferences.initializeEnhancerPreferences(server.rpc);
  for (let index = 0; index < 105; index += 1) {
    await preferences.snoozeQuestionNudgeReply(`agent-${index}`, 1000 + index, "2026-12-03");
  }
  const stored = server.values.preferences.questionNudgeReplySnoozes;
  assert.equal(stored.length, 100);
  assert.deepEqual(stored[0], { agentId: "agent-5", askedAt: 1005, day: "2026-12-03" },
    "the oldest entries are dropped");
  assert.deepEqual(stored.at(-1), { agentId: "agent-104", askedAt: 1104, day: "2026-12-03" });
  h.dispose();
});

test("all locales carry the question notification keys", () => {
  for (const locale of ["en", "zh-CN", "ja"]) {
    const resources = JSON.parse(readFileSync(`client/locales/${locale}.json`, "utf8"));
    assert.equal(typeof resources.settings.questionNotifications.label, "string", `${locale}: label`);
    assert.equal(typeof resources.settings.questionNotifications.description, "string", `${locale}: description`);
    for (const key of ["optionPreview", "remind30Label", "remind30Description", "remind2hLabel", "remind2hDescription", "quietLabel", "quietDescription", "quietStart", "quietEnd"]) {
      assert.equal(typeof resources.settings.questionNotifications[key], "string", `${locale}: ${key}`);
    }
    for (const key of ["snooze", "snoozed", "snoozeOne", "snoozeOneHint", "snoozeWorkspace", "snoozeWorkspaceHint", "snoozedOne", "snoozedWorkspace", "snoozeMenuLabel"]) {
      assert.equal(typeof resources.myMessages.unanswered[key], "string", `${locale}: ${key}`);
    }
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
    questionNudgeAfter30Minutes: false,
    questionNudgeAfter2Hours: true,
    questionNudgeQuietStart: "22:00",
    questionNudgeQuietEnd: "08:00",
    questionNudgeSnoozes: [{ workspaceId: "ws-1", day: "2026-12-03" }],
    questionNudgeReplySnoozes: [{ agentId: "agent-a", askedAt: 1000, day: "2026-12-03" }],
  });
  assert.deepEqual(parsed, {
    showQuestionNotifications: false,
    notificationLanguage: "ja",
    questionNudgeAfter30Minutes: false,
    questionNudgeAfter2Hours: true,
    questionNudgeQuietStart: "22:00",
    questionNudgeQuietEnd: "08:00",
    questionNudgeSnoozes: [{ workspaceId: "ws-1", day: "2026-12-03" }],
    questionNudgeReplySnoozes: [{ agentId: "agent-a", askedAt: 1000, day: "2026-12-03" }],
  });
  assert.equal(settings.preferenceOverridesSchema.safeParse({ notificationLanguage: "de" }).success, false);
  assert.equal(settings.preferenceOverridesSchema.safeParse({ questionNudgeQuietStart: "22:000" }).success, false);
  assert.equal(settings.preferenceOverridesSchema.safeParse({ questionNudgeSnoozes: [{ workspaceId: "ws-1", day: "today" }] }).success, false);
  assert.equal(settings.preferenceOverridesSchema.safeParse({ questionNudgeReplySnoozes: [{ agentId: "agent-a", askedAt: 1000 }] }).success, false);
  assert.equal(settings.preferenceOverridesSchema.safeParse({ questionNudgeReplySnoozes: [{ agentId: "", askedAt: 1000, day: "2026-12-03" }] }).success, false);
  assert.equal(settings.preferenceOverridesSchema.safeParse({ questionNudgeReplySnoozes: [{ agentId: "agent-a", askedAt: "1000", day: "2026-12-03" }] }).success, false);
  assert.equal(settings.preferenceOverridesSchema.safeParse({ questionNudgeReplySnoozes: [{ agentId: "agent-a", askedAt: 1000, day: "today" }] }).success, false);
  h.dispose();
});
