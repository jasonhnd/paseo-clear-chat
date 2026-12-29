const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const HINT = "my-messages-approval-notification-hint";
const LINK = "my-messages-approval-notification-settings";
const DISMISS = "my-messages-approval-notification-dismiss";
const APPROVAL = "my-messages-unanswered-approval";
const COPY = "Approvals don't notify by default. Turn it on in Settings.";
const NOW = Date.UTC(2026, 2, 15, 12);
const approval = (agentId, title, since) => ({ agentId, title, since, workspaceId: null, toolName: null });
const question = index => ({
  agentId: `question-${index}`, title: `Conversation ${index}`, askedAt: NOW - 100_000 + index,
  questionCount: 1, firstQuestionTitle: "Which plan?",
});
const approvals = [approval("new", "Newer approval", NOW - 30_000), approval("old", "Older approval", NOW - 60_000)];

function settingsHost(preferences = {}, readGate) {
  let values = { preferences: { notificationLanguage: "en", ...preferences }, legacyMigrated: true };
  let revision = 0;
  return {
    get preferences() { return values.preferences; },
    async rpc(contract, input) {
      if (contract.name === "settings.presentation.read") {
        await readGate;
        return { status: "ready", revision: String(revision), values: structuredClone(values) };
      }
      if (contract.name !== "settings.presentation.write") throw new Error("Unexpected settings RPC");
      assert.equal(input.revision, String(revision));
      values = structuredClone(input.values);
      return { status: "saved", revision: String(++revision), values: structuredClone(values) };
    },
  };
}

function fixture(t, {
  host = settingsHost(), locale = "en", permissions = approvals, rows = [question(1)], openSettings, fallback = false,
} = {}) {
  const screens = new Map();
  const settings = new Map();
  const opened = [];
  const paseo = { agents: { list: async () => ({ entries: [] }), ref: () => ({}) } };
  const h = createToolHarness("web", {
    locale, paseo, presentationHost: host, mountClient: false, storeRedraw: true,
    historyRpc: {
      days: async () => {
        if (fallback) throw Object.assign(new Error("Unsupported"), { code: "METHOD_NOT_FOUND" });
        return { days: [], firstDay: null, lastDay: null, fastConversations: 0, slowConversationIds: [],
          skippedDatabases: [], directoryPartial: false, fromCache: 0, readMs: 1 };
      },
      day: async () => ({ rows: [], counted: [], directoryPartial: false, fromCache: 0 }),
      unanswered: async () => ({ rows, permissions, unchecked: [], directoryPartial: false, unsupported: false, readMs: 1 }),
    },
  });
  h.load("client/my-messages-clock.ts").setMyMessagesClock(() => NOW);
  const stop = h.load("index.client.tsx").default({
    i18n: h.translations.runtime, paseo, rpc: host.rpc,
    ...(openSettings === undefined ? {} : { openSettings }),
    addSettingsScreen(screen) { settings.set(screen.id, screen); return () => {}; },
    addScreen(screen) { screens.set(screen.id, screen); return () => {}; },
    addSidebarHeaderItem() { return () => {}; },
    addComposerPill() { return { update() {}, remove() {} }; },
    composers: () => [],
  });
  t.after(async () => {
    const errors = [];
    for (const step of [() => h.unmount(), () => stop()]) {
      try {
        await step();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "test teardown failed");
  });
  const draw = (screenId = "my-messages-today") => h.draw({ type: screens.get(screenId).Component, props: {
    host: { id: "host" }, theme: { colors: {} }, layout: { compact: fallback, platform: "web" }, params: {},
    navigation: { openAgent: input => opened.push(input) },
  } });
  const all = (id, tree = h.currentTree()) => h.nodes(tree, node => node.props.testID === id);
  const one = (id, tree) => all(id, tree)[0];
  async function ready() {
    draw();
    await new Promise(setImmediate);
    draw();
    await new Promise(setImmediate);
    return draw();
  }
  return { h, draw, ready, all, one, opened, settings, prefs: h.load("client/preferences.ts") };
}

test("the default-off hint is under the first displayed approval, independent of the card intro", async t => {
  const f = fixture(t, { host: settingsHost({ cardIntroSeen: true, textScale: 1.35 }) });
  const tree = await f.ready();
  const waiting = f.one("my-messages-status-waiting");
  assert.equal(f.all(APPROVAL, waiting).length, 2);
  assert.equal(f.all(HINT, waiting).length, 1);
  const [row] = f.h.nodes(waiting, node => Array.isArray(node.props.children)
    && node.props.children.some(child => child?.props?.testID === HINT));
  assert.ok(row);
  assert.match(f.h.text(f.one(APPROVAL, row)), /Older approval/);
  const hint = f.one(HINT, row);
  const [line] = f.h.nodes(hint, node => node.type === "Text" && f.h.text(node) === COPY);
  assert.ok(line);
  assert.equal(line.props.style.fontSize, f.h.tokens.fs(11));
  assert.equal(f.all(LINK, tree).length, 0);
  assert.equal(line.props.onPress, undefined);
  assert.equal(line.props.accessibilityRole, undefined);
});

test("dismissing the hint hides it immediately and on a new client with another approval", async t => {
  const host = settingsHost({ showApprovalNotifications: false, cardIntroSeen: false });
  const f = fixture(t, { host, openSettings: t.mock.fn() });
  await f.ready();
  assert.ok(f.one(HINT));
  const dismiss = f.one(DISMISS);
  assert.equal(f.h.text(dismiss), "×");
  assert.equal(dismiss.props.accessibilityLabel, "Dismiss approval notification hint");
  dismiss.props.onPress();
  assert.equal(f.one(HINT), undefined, "the mounted screen updates before the write returns");
  assert.deepEqual(f.opened, []);
  await f.prefs.refreshEnhancerPreferences();
  assert.deepEqual(host.preferences, {
    notificationLanguage: "en", showApprovalNotifications: false, cardIntroSeen: false, approvalNotificationHintSeen: true,
  });

  const reload = fixture(t, { host, permissions: [approval("next", "Next approval", null)] });
  await reload.ready();
  assert.ok(reload.one(APPROVAL));
  assert.equal(reload.one(HINT), undefined);
});

test("notifications on hides the hint without marking it seen", async t => {
  const host = settingsHost({ showApprovalNotifications: true });
  const f = fixture(t, { host });
  await f.ready();
  assert.ok(f.one(APPROVAL));
  assert.equal(f.one(HINT), undefined);
  await f.prefs.updateEnhancerPreferences({ showApprovalNotifications: false });
  assert.ok(f.one(HINT));
  await f.prefs.updateEnhancerPreferences({ showApprovalNotifications: true });
  assert.equal(f.one(HINT), undefined);
  assert.equal(Object.hasOwn(host.preferences, "approvalNotificationHintSeen"), false);
});

for (const [locale, copy, fallback] of [
  ["en", COPY, false],
  ["zh-CN", "审批默认不通知。要响，去设置里打开。", true],
  ["ja", "承認リクエストの通知は初期設定ではオフです。設定でオンにできます。", false],
]) {
  test(`the ${locale} hint opens the registered settings page when the host supports it`, async t => {
    const openSettings = t.mock.fn();
    const f = fixture(t, { locale, openSettings, fallback });
    await f.ready();
    const link = f.one(LINK);
    assert.equal(f.h.text(link), copy);
    assert.equal(link.props.accessibilityRole, "link");
    link.props.onPress();
    assert.deepEqual([...f.settings.keys()], ["chat-presentation"]);
    assert.deepEqual(openSettings.mock.calls.map(call => call.arguments), [["chat-presentation"]]);
    assert.deepEqual(f.opened, []);
    assert.ok(f.one(HINT), "opening settings does not dismiss the hint");
    assert.equal(f.prefs.getEnhancerPreferences().showApprovalNotifications, false);
  });
}

test("the hint waits for settings and does not flash before a saved dismissal loads", async t => {
  let release;
  const readGate = new Promise(resolve => { release = resolve; });
  const f = fixture(t, { host: settingsHost({ approvalNotificationHintSeen: true }, readGate) });
  try {
    await f.ready();
    assert.ok(f.one(APPROVAL));
    assert.equal(f.one(HINT), undefined);
  } finally {
    release();
    await f.prefs.refreshEnhancerPreferences();
  }
  assert.equal(f.prefs.getEnhancerPreferences().approvalNotificationHintSeen, true);
  assert.equal(f.one(HINT), undefined);
});

test("question rows never show the hint, and a folded-away approval gets it when revealed", async t => {
  const f = fixture(t, { rows: Array.from({ length: 5 }, (_, index) => question(index)), openSettings: true });
  await f.ready();
  assert.equal(f.all("my-messages-unanswered-row").length, 5);
  assert.equal(f.one(APPROVAL), undefined);
  assert.equal(f.one(HINT), undefined);
  f.one("my-messages-unanswered-more").props.onPress();
  f.draw();
  assert.equal(f.all(APPROVAL).length, 2);
  assert.equal(f.all(HINT).length, 1);
  assert.equal(f.one(LINK), undefined, "a non-callable capability stays plain text");
});

test("a host question request never carries the hint; the first request that would notify does", async t => {
  const asking = (agentId, title, since) => ({
    ...approval(agentId, title, since), request: { id: `${agentId}-request`, kind: "question", title: "Choose a release channel" },
  });
  const onlyQuestions = fixture(t, { permissions: [asking("ask-new", "Release plan", NOW - 30_000), asking("ask-old", "Deploy check", NOW - 60_000)] });
  await onlyQuestions.ready();
  assert.equal(onlyQuestions.all(APPROVAL).length, 2);
  assert.equal(onlyQuestions.one(HINT), undefined);

  const mixed = fixture(t, { permissions: [approval("tool", "Tool request", NOW - 30_000), asking("ask", "Release plan", NOW - 60_000)] });
  await mixed.ready();
  const waiting = mixed.one("my-messages-status-waiting");
  assert.equal(mixed.all(HINT, waiting).length, 1);
  const [row] = mixed.h.nodes(waiting, node => Array.isArray(node.props.children)
    && node.props.children.some(child => child?.props?.testID === HINT));
  assert.match(mixed.h.text(mixed.one(APPROVAL, row)), /Tool request/);
});

test("the approval notification hint is absent from the answer card and queue", async t => {
  const f = fixture(t);
  await f.ready();
  assert.ok(f.one(HINT));
  const row = question(1);
  f.h.load("client/option-session.ts").publishAssistantReply(row.agentId, {
    at: row.askedAt, text: "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A",
  });
  const { OptionCard } = f.h.load("client/components/option-card.tsx");
  f.h.draw({ type: OptionCard, props: {
    agentId: row.agentId, at: row.askedAt, tokens: f.h.tokens, surface: "popover", compact: false,
  } });
  assert.ok(f.one("option-card"));
  assert.equal(f.one(HINT), undefined);

  f.draw("answer-queue");
  await new Promise(setImmediate);
  const queue = f.draw("answer-queue");
  assert.match(f.h.text(queue), /Which plan\?/);
  assert.equal(f.one(HINT), undefined);
});
