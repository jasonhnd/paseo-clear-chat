const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const root = resolve(__dirname, "..");
const tsModules = createTsModules();
const { isAccessDeniedError } = tsModules.load(join(root, "shared/access-denied.ts"));
const historySource = tsModules.load(join(root, "client/history-source.ts"));
const searchModule = tsModules.load(join(root, "client/my-messages-search.ts"));
const clockModule = tsModules.load(join(root, "client/my-messages-clock.ts"));
const feedModule = tsModules.load(join(root, "client/my-messages-unanswered-feed.ts"));
const badgesModule = tsModules.load(join(root, "client/unanswered-badges.ts"));
const accessDeniedState = tsModules.load(join(root, "client/access-denied-state.ts"));

const locales = Object.fromEntries(["en", "zh-CN", "ja"].map(locale => [locale, require(`../client/locales/${locale}.json`)]));
const settle = () => new Promise(resolve => setImmediate(resolve));
const flush = async () => { await settle(); await settle(); await settle(); };

/** The shape the browser client builds from the host's rpc_error payload. */
function deniedError(method = "clear-chat.history.days") {
  return Object.assign(new Error(`Session is not authorized for plugin RPC ${method}`), {
    name: "DaemonRpcError",
    code: "access_denied",
    requestType: "plugin.rpc.invoke.request",
  });
}

test("access-denied predicate: real refusal shapes are recognized", () => {
  const cases = [
    ["rpc_error payload code on a plain object", { code: "access_denied" }],
    ["DaemonRpcError with code and message", deniedError()],
    ["plugin runtime error name", { name: "PluginAccessDeniedError", message: "Session is not authorized for plugin RPC clear-chat.history.day" }],
    ["fixed sentence without code", { name: "Error", message: "Session is not authorized for plugin RPC clear-chat.history.unanswered" }],
    ["method with dots, digits and punctuation", { message: "Session is not authorized for plugin RPC clear-chat.answer.sent" }],
  ];
  for (const [name, error] of cases) assert.equal(isAccessDeniedError(error), true, name);
});

test("access-denied predicate: near misses are never treated as a permission refusal", () => {
  const cases = [
    ["disconnected host", new Error("Paseo host is disconnected: srv_1")],
    ["plugin stopped", new Error("Plugin has stopped")],
    ["request timeout", Object.assign(new Error("Request timed out after 30000ms"), { name: "TimeoutError" })],
    ["plugin not loaded", new Error("Plugin is not available: clear-chat")],
    ["plugin failed to start", Object.assign(new Error("Plugin failed to start"), { code: "handler_error" })],
    ["unknown method on an old host", Object.assign(new Error("Plugin clear-chat does not contribute RPC history.days"), { code: "handler_error" })],
    ["other permission error", Object.assign(new Error("forbidden"), { code: "forbidden" })],
    ["generic unauthorized sentence", new Error("Session is not authorized")],
    ["sentence with extra words", new Error("Session is not authorized for plugin RPC clear-chat.history.days.")],
    ["null", null],
    ["string", "access_denied"],
  ];
  for (const [name, error] of cases) assert.equal(isAccessDeniedError(error), false, name);
  assert.equal(isAccessDeniedError({ code: "handler_error", message: "Plugin crashed" }), false);
});

test("the host fixed sentence still identifies a serialized refusal", () => {
  assert.equal(isAccessDeniedError({ name: "DaemonRpcError", message: "Session is not authorized for plugin RPC clear-chat.history.search" }), true);
});

test("no shared RPC or subscription declaration opens permissions", () => {
  let count = 0;
  const scan = (text) => {
    const pattern = /\b(?:defineRpc|defineSubscription)\s*\(\s*\{/g;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      count += 1;
      const start = text.indexOf("{", match.index);
      let depth = 0;
      let quote = null;
      let escaped = false;
      for (let index = start; index < text.length; index += 1) {
        const char = text[index];
        if (quote !== null) {
          if (escaped) { escaped = false; continue; }
          if (char === "\\") { escaped = true; continue; }
          if (char === quote) quote = null;
          continue;
        }
        if (char === "\"" || char === "'" || char === "`") { quote = char; continue; }
        if (char === "{") depth += 1;
        else if (char === "}") {
          depth -= 1;
          if (depth === 0) {
            const block = text.slice(start, index + 1);
            assert.equal(/\bpermissions\s*:/.test(block), false, `permissions declared near offset ${start}`);
            break;
          }
        }
      }
    }
  };
  for (const file of readdirSync(join(root, "shared"))) {
    if (!file.endsWith(".ts")) continue;
    scan(readFileSync(join(root, "shared", file), "utf8"));
  }
  assert.equal(count, 12);
});

test("history source reports a denied call separately from a failure or an old host", async () => {
  const refuse = async () => { throw deniedError(); };
  const denied = historySource.createHistorySource({ days: refuse, day: refuse, search: refuse, unanswered: refuse }, "UTC");
  assert.deepEqual(await denied.days(), { status: "denied" });
  assert.deepEqual(await denied.day("2026-03-15"), { status: "denied" });
  assert.deepEqual(await denied.search("plan"), { status: "denied" });
  assert.deepEqual(await denied.unanswered(), { status: "denied" });

  const offline = async () => { throw new Error("Paseo host is disconnected: srv_1"); };
  const failed = historySource.createHistorySource({ days: offline, day: offline, search: offline, unanswered: offline }, "UTC");
  assert.deepEqual(await failed.days(), { status: "error" });
  assert.deepEqual(await failed.day("2026-03-15"), { status: "error" });
  assert.deepEqual(await failed.search("plan"), { status: "error" });
  assert.deepEqual(await failed.unanswered(), { status: "error" });

  const old = historySource.createHistorySource({ days: offline, day: offline }, "UTC");
  assert.deepEqual(await old.days(), { status: "error" });
  assert.deepEqual(await old.search("plan"), { status: "unsupported" });
  const empty = historySource.createHistorySource(null, "UTC");
  assert.deepEqual(await empty.days(), { status: "unsupported" });
});

test("search controller carries the denied state and its copy", async () => {
  const timers = { set(callback) { callback(); return 1; }, clear() {} };
  const denied = searchModule.createMyMessagesSearch(async () => ({ status: "denied" }), { timers });
  denied.input("plan");
  await flush();
  assert.equal(denied.getState().status, "denied");
  assert.equal(denied.getState().results.length, 0);

  const thrown = searchModule.createMyMessagesSearch(async () => { throw deniedError("clear-chat.history.search"); }, { timers });
  thrown.input("plan");
  await flush();
  assert.equal(thrown.getState().status, "denied");

  const failed = searchModule.createMyMessagesSearch(async () => ({ status: "error" }), { timers });
  failed.input("plan");
  await flush();
  assert.equal(failed.getState().status, "error");
});

test("the unanswered block feed reports a refusal once and stops its minute poll", async t => {
  const scheduled = [];
  let cleared = 0;
  clockModule.setMyMessagesTimers({
    set(callback, ms) { scheduled.push({ callback, ms }); return scheduled.length; },
    clear() { cleared += 1; },
  });
  t.after(() => clockModule.setMyMessagesTimers(null));
  let calls = 0;
  const feed = feedModule.createMyMessagesUnansweredFeed(async () => {
    calls += 1;
    return { status: "denied" };
  });
  const published = [];
  const session = feed.mount({ publish: snapshot => published.push(snapshot) });
  await session.ready;
  assert.equal(calls, 1);
  assert.equal(published.at(-1).status, "denied");
  assert.equal(published.at(-1).rows.length, 0);
  assert.equal(scheduled.filter(entry => entry.ms === 60_000).length, 0, "no minute timer is armed while refused");
  assert.equal(scheduled.length, 1, "the shared low-frequency retry is the only timer");
  assert.equal(scheduled[0].ms, accessDeniedState.ACCESS_DENIED_RETRY_MS);
  assert.equal(cleared, 0);
  session.stop();
  assert.equal(cleared, 1, "stopping the block clears the retry timer");
});

test("the shared unanswered badge store hides counts, stops polling and recovers after a refresh", async () => {
  const scheduled = new Map();
  let nextId = 0;
  clockModule.setMyMessagesTimers({
    set(callback, ms) { const id = ++nextId; scheduled.set(id, { callback, ms }); return id; },
    clear(id) { scheduled.delete(id); },
  });
  let refuse = true;
  const store = badgesModule.createUnansweredBadgeStore({
    request: async () => {
      if (refuse) throw deniedError("clear-chat.history.unanswered");
      return {
        rows: [{ agentId: "agent-a", title: "Plan talk", askedAt: 1_000, questionCount: 1, firstQuestionTitle: "Which plan?" }],
        permissions: [], unchecked: [], directoryPartial: false, unsupported: false, readMs: 0,
      };
    },
    isEnabled: () => true,
    isDocumentVisible: () => true,
    subscribeVisibility: () => () => {},
    subscribeApprovalChanges: () => () => {},
    agents: null,
  });
  await store.start();
  await store.idle();
  clockModule.setMyMessagesTimers(null);
  assert.equal(store.getSnapshot().denied, true);
  assert.equal(store.getSnapshot().rows.length, 0);
  assert.equal(scheduled.size, 1, "only the shared low-frequency retry is armed while refused");
  assert.equal([...scheduled.values()][0].ms, accessDeniedState.ACCESS_DENIED_RETRY_MS, "no minute scan arms while refused");

  refuse = false;
  await store.refresh({ fresh: true });
  await store.idle();
  assert.equal(store.getSnapshot().denied, false);
  assert.equal(store.getSnapshot().rows.length, 1);
  assert.equal(scheduled.size, 1, "the minute scan arms again after recovery");
  store.stop();
});

test("locales carry the permission copy in all three languages", () => {
  for (const locale of ["en", "zh-CN", "ja"]) {
    const copy = locales[locale].accessDenied;
    assert.ok(copy && copy.full.includes("daemon.manage"), locale);
    assert.ok(copy.short.includes("daemon.manage"), locale);
    assert.equal(locales[locale].startup.accessDenied, copy.full, locale);
  }
  assert.equal(locales["zh-CN"].accessDenied.full,
    "这台共享宿主上，Clear Chat 要 daemon.manage 权限才能读数据。请宿主的主人给你这个权限。");
});

async function flushTimers() {
  await flush();
}

test("the What I said screen explains a refused history call instead of an empty calendar", async t => {
  let allow = false;
  const h = createToolHarness("web", {
    locale: "zh-CN",
    ui: { SidebarRow: props => ({ type: "SidebarRow", props }) },
    paseo: {
      agents: {
        async list() { return { entries: [], pageInfo: { hasMore: false, nextCursor: null } }; },
        ref() { return { timeline: { async refetch() { return { entries: [], hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null }; } } }; },
      },
    },
    historyRpc: {
      days: async () => {
        if (!allow) throw deniedError();
        return { days: [{ day: "2026-03-15", count: 1 }], firstDay: "2026-03-15", lastDay: "2026-03-15",
          fastConversations: 1, slowConversationIds: [], skippedDatabases: [], directoryPartial: false, fromCache: 0, readMs: 1 };
      },
      day: async () => {
        if (!allow) throw deniedError();
        return { rows: [], counted: [], directoryPartial: false, fromCache: 0, decisions: [] };
      },
      search: async () => { throw deniedError("clear-chat.history.search"); },
      unanswered: async () => { throw deniedError("clear-chat.history.unanswered"); },
    },
  });
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesClock(() => new Date(2026, 2, 15, 12).getTime());
  clock.setMyMessagesTimers({ set() { return 1; }, clear() {} });
  t.after(() => { h.unmount(); h.dispose(); clock.setMyMessagesClock(null); clock.setMyMessagesTimers(null); });
  const screens = new Map();
  const stop = h.load("client/my-messages-screen-registration.tsx").registerMyMessagesScreen({
    addScreen(screen) { screens.set(screen.id, screen); return () => {}; },
    addSidebarHeaderItem: () => () => {},
  });
  t.after(stop);
  const Screen = [...screens.values()][0].Component;
  const draw = () => h.draw({ type: Screen, props: { host: { id: "host" }, theme: { colors: {} }, layout: { compact: false, platform: "web" }, params: {} } });
  draw();
  await flush();
  const tree = draw();
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-access-denied").length, 1);
  assert.equal(h.text(tree).includes(locales["zh-CN"].accessDenied.full), true);
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-screen-retry").length, 0);
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-calendar-days-failed").length, 0);

  allow = true;
  h.nodes(tree, node => node.props.testID === "my-messages-access-denied-refresh")[0].props.onPress();
  for (let i = 0; i < 5; i += 1) { draw(); await flush(); }
  const recovered = draw();
  assert.equal(h.nodes(recovered, node => node.props.testID === "my-messages-access-denied").length, 0);
  assert.equal(h.nodes(recovered, node => node.props.testID === "my-messages-screen-summary").length, 1);
});

test("the answer queue explains a refusal instead of an empty or failed list and stops its minute poll", async t => {
  t.mock.timers.enable({ apis: ["setInterval"], now: Date.now() });
  const scans = [];
  const h = createToolHarness("web", {
    locale: "en",
    paseo: { agents: {} },
    historyRpc: {
      async unanswered() {
        scans.push(1);
        throw deniedError("clear-chat.history.unanswered");
      },
    },
    preferences: { sendHold: false, textScale: 1 },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  const draw = () => h.draw({
    type: Screen,
    props: { theme: { colors: {} }, layout: { compact: false, platform: "web" }, host: { id: "host" }, params: {}, navigation: undefined },
  });
  for (let i = 0; i < 5; i += 1) { draw(); await flush(); }
  const tree = draw();
  assert.equal(h.nodes(tree, node => node.props.testID === "answer-queue-access-denied").length, 1);
  assert.equal(h.text(tree).includes(locales.en.accessDenied.full), true);
  assert.equal(h.nodes(tree, node => node.props.testID === "answer-queue-empty").length, 0);
  assert.equal(h.text(tree).includes("Couldn’t load the answer queue."), false);
  assert.equal(scans.length, 1);
  t.mock.timers.tick(180_000);
  await flush();
  assert.equal(scans.length, 1, "no minute poll while refused");
});

test("the unanswered block renders the short permission sentence", async t => {
  const h = createToolHarness("web", { locale: "en" });
  t.after(() => { h.unmount(); h.dispose(); });
  const feed = h.load("client/my-messages-unanswered-feed.ts").createMyMessagesUnansweredFeed(async () => ({ status: "denied" }));
  const Unanswered = h.load("client/components/my-messages-unanswered.tsx").MyMessagesUnanswered;
  const en = require("../client/locales/en.json");
  const translate = key => key.split(".").reduce((value, part) => value?.[part], en);
  const tokens = { foreground: "#111", foregroundMuted: "#666", warning: "#a60", danger: "#a00", border: "#ccc", accent: "#06f", accentBg: "#eef", surface0: "#fff", fontUi: "System", fs: n => n };
  const draw = () => h.draw({ type: Unanswered, props: { feed, tokens, t: translate, compact: false } });
  draw();
  await flush();
  const tree = draw();
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-unanswered-denied").length, 1);
  assert.equal(h.text(tree).includes(en.accessDenied.short), true);
});

test("the shared low-frequency retry keeps one timer for every refused surface and stops when they leave", t => {
  const scheduled = new Map();
  let nextId = 0;
  clockModule.setMyMessagesTimers({
    set(callback, ms) { const id = ++nextId; scheduled.set(id, { callback, ms }); return id; },
    clear(id) { scheduled.delete(id); },
  });
  t.after(() => { clockModule.setMyMessagesTimers(null); delete globalThis.document; accessDeniedState.resetAccessDeniedState(); });
  const fire = () => {
    const [id, entry] = [...scheduled.entries()][0];
    scheduled.delete(id);
    entry.callback();
  };
  let first = 0;
  let second = 0;
  const stopFirst = accessDeniedState.subscribeAccessDeniedRetry(() => { first += 1; });
  const stopSecond = accessDeniedState.subscribeAccessDeniedRetry(() => { second += 1; });
  assert.equal(scheduled.size, 1, "two surfaces share one timer");
  assert.equal([...scheduled.values()][0].ms, accessDeniedState.ACCESS_DENIED_RETRY_MS);
  fire();
  assert.equal(first, 1);
  assert.equal(second, 1);
  assert.equal(scheduled.size, 1, "the retry keeps one timer armed");
  globalThis.document = { visibilityState: "hidden" };
  fire();
  assert.equal(first, 1, "a hidden page does not retry");
  assert.equal(scheduled.size, 1);
  delete globalThis.document;
  stopFirst();
  assert.equal(scheduled.size, 1, "one surface leaving keeps the timer for the other");
  stopSecond();
  assert.equal(scheduled.size, 0, "the last surface leaving clears the timer");
});

test("the settings page names the missing permission in all three languages and recovers on retry", async () => {
  const preferences = tsModules.load(join(root, "client/preferences.ts"));
  const translation = tsModules.load(join(root, "client/translation.ts"));
  let allow = false;
  const rpc = async () => {
    if (!allow) throw deniedError("clear-chat.presentation-settings.read");
    return { status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } };
  };
  await preferences.initializeEnhancerPreferences(rpc);
  assert.equal(preferences.getEnhancerPreferencesError(), locales.en.startup.accessDenied);
  assert.equal(accessDeniedState.isAnyAccessDenied(), true);
  for (const locale of ["en", "zh-CN", "ja"]) {
    const t = key => key.split(".").reduce((value, part) => value?.[part], locales[locale]);
    assert.equal(translation.translatedDiagnostic(preferences.getEnhancerPreferencesError(), t),
      locales[locale].startup.accessDenied, locale);
  }
  allow = true;
  await preferences.retryEnhancerPreferences();
  assert.equal(preferences.getEnhancerPreferencesError(), null);
  assert.equal(accessDeniedState.isAnyAccessDenied(), false);
  accessDeniedState.resetAccessDeniedState();
});

test("search recovers once the permission is granted", async () => {
  const timers = { set(callback) { callback(); return 1; }, clear() {} };
  let allow = false;
  const search = searchModule.createMyMessagesSearch(async query => {
    if (!allow) throw deniedError("clear-chat.history.search");
    return {
      status: "ready",
      snapshot: {
        results: [{ agentId: "a", at: 1, text: query }], total: 1, truncated: false,
        unreadableMonths: [], archiveError: false, timelinePartial: false,
        timelinePartialConversations: [], countOnlyMonths: [], decisionBackfillPending: false,
      },
    };
  }, { timers });
  search.input("plan");
  await flush();
  assert.equal(search.getState().status, "denied");
  allow = true;
  search.input("plan");
  await flush();
  assert.equal(search.getState().status, "ready");
  assert.equal(search.getState().total, 1);
});

test("the answer queue hides the empty count while refused and reads again after recovery", async t => {
  let allow = false;
  const h = createToolHarness("web", {
    locale: "en",
    paseo: { agents: {} },
    historyRpc: {
      async unanswered() {
        if (!allow) throw deniedError("clear-chat.history.unanswered");
        return {
          rows: [{ agentId: "agent-a", title: "Plan talk", askedAt: 1_000, questionCount: 1, firstQuestionTitle: "Which plan?" }],
          permissions: [], unchecked: [], directoryPartial: false, unsupported: false, readMs: 0,
        };
      },
    },
    preferences: { sendHold: false, textScale: 1 },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  const draw = () => h.draw({
    type: Screen,
    props: { theme: { colors: {} }, layout: { compact: false, platform: "web" }, host: { id: "host" }, params: {}, navigation: undefined },
  });
  for (let i = 0; i < 5; i += 1) { draw(); await flush(); }
  let tree = draw();
  assert.equal(h.nodes(tree, node => node.props.testID === "answer-queue-list-toggle").length, 0);
  assert.equal(h.text(tree).includes("Waiting (0)"), false);
  assert.equal(h.nodes(tree, node => node.props.testID === "answer-queue-access-denied").length, 1);
  allow = true;
  h.nodes(tree, node => node.props.testID === "answer-queue-refresh")[0].props.onPress();
  for (let i = 0; i < 5; i += 1) { draw(); await flush(); }
  tree = draw();
  assert.equal(h.nodes(tree, node => node.props.testID === "answer-queue-access-denied").length, 0);
  assert.ok(h.text(tree).includes("Plan talk"), h.text(tree));
});

test("the week view hides its zero count while refused", async t => {
  const h = createToolHarness("web", { locale: "en" });
  t.after(() => { h.unmount(); h.dispose(); });
  const Week = h.load("client/components/my-messages-decision-week.tsx").MyMessagesDecisionWeek;
  const en = locales.en;
  const translate = (key, params = {}) => {
    const raw = key.split(".").reduce((value, part) => value?.[part], en);
    return String(raw ?? key).replace(/\{\{(\w+)\}\}/g, (_, name) => String(params[name] ?? ""));
  };
  const load = {
    weekStart: "2026-11-30", days: [], failedDays: [], unknownDays: [],
    unavailable: false, denied: true, complete: false,
  };
  const tree = h.draw({
    type: Week,
    props: {
      load, today: "2026-12-03", weekStart: "2026-11-30", onWeekChange() {},
      tokens: h.tokens, t: translate, locale: "en", compact: false, untitled: "Untitled", onCopy() {},
    },
  });
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-week-count").length, 0);
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-week-denied").length, 1);
});

test("the answer card writes the short sentence while its ledger read is refused", async t => {
  const h = createToolHarness("web", { locale: "zh-CN", agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const state = h.load("client/access-denied-state.ts");
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: "1) Pick?\nA One\nB Two\n\nReply: A" });
  state.noteAccessDenied("ledger");
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  const denied = h.nodes(tree, node => node.props.testID === "option-context-access-denied");
  assert.equal(denied.length, 1);
  assert.equal(h.text(denied[0]), locales["zh-CN"].accessDenied.short);
});

test("the answer receipt writes the short sentence while outcomes are refused", async t => {
  const h = createToolHarness("web", { locale: "zh-CN", agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const state = h.load("client/access-denied-state.ts");
  const s = h.load("client/option-session.ts");
  const receipt = h.load("client/answer-receipt.ts");
  receipt.__setAnswerReceiptClockForTests(null);
  s.setAnswerDraftStore({ read: () => undefined, write() {}, clear() {} });
  s.setOptionSender(async () => {}, true);
  s.publishAssistantReply("a", { at: 10, text: "1) Pick?\nA One\nB Two\n\nReply: A" });
  s.choose("a", 0, "A");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  await s.sendAnswer("a", 10);
  h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  state.noteAccessDenied("outcomes");
  const Content = h.load("client/components/answer-pill-content.tsx").AnswerPillContent;
  const tree = h.draw({
    type: Content,
    props: { context: "agent", agentId: "a", workspaceId: "w1", theme: { colors: {} }, close() {}, layout: { compact: false, platform: "web" }, host: { id: "h", label: "host" } },
  }, "receipt");
  const denied = h.nodes(tree, node => node.props.testID === "option-receipt-access-denied");
  assert.equal(denied.length, 1);
  assert.equal(h.text(denied[0]), locales["zh-CN"].accessDenied.short);
  receipt.__setAnswerReceiptClockForTests(null);
});

test("an outcomes subscription refused for lack of permission resubscribes and clears on success", async t => {
  let attempts = 0;
  const h = createToolHarness("web", {
    locale: "en",
    pluginSubscribe(contract, input, onEvent, options) {
      attempts += 1;
      assert.equal(contract.name, "answers.outcomes");
      if (attempts === 1) {
        const error = deniedError("clear-chat.answers.outcomes");
        options?.onClosed?.({ error });
        return Object.assign(() => {}, { ready: Promise.reject(error) });
      }
      return Object.assign(() => {}, { ready: Promise.resolve() });
    },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  await flush();
  const state = h.load("client/access-denied-state.ts");
  assert.equal(state.isAnyAccessDenied(), true, "the refusal marks outcomes");
  state.retryAccessDeniedNow();
  await flush();
  assert.equal(attempts, 2, "the shared retry subscribes again");
  assert.equal(state.isAnyAccessDenied(), false, "a successful subscription clears the refusal");
});

test("a disconnected send keeps the outcomes refusal and a real accept clears it", async t => {
  const at = Date.now() - 60_000;
  const questions = "1) One?\nA Yes\nB No\n\nReply: A";
  let mode = "denied";
  const composer = { context: "agent", prompt: "", attachments: [], agent: { metadata: {} } };
  const h = createToolHarness("web", {
    locale: "en",
    composers: selector => {
      if ("focused" in selector) return [composer];
      return selector.agentId === "a" ? [composer] : [];
    },
    paseo: {
      agents: {
        ref() {
          return {
            send: async () => {},
            refresh: async () => ({ agent: { activeTurn: null } }),
            timeline: {
              refetch: async () => ({ entries: [{ agentId: "a", timestamp: new Date(at).toISOString(), seqStart: 0, item: { type: "assistant_message", text: questions } }], hasOlder: false }),
              subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
            },
          };
        },
        list: async () => ({ entries: [{ agent: { id: "a", workspaceId: "w1" } }], pageInfo: { hasMore: false, nextCursor: null } }),
      },
    },
    pluginSubscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
    presentationHost: {
      rpc(contract) {
        if (contract.name === "answers.sent") {
          if (mode === "denied") return Promise.reject(deniedError("clear-chat.answers.sent"));
          if (mode === "offline") return Promise.reject(new Error("Paseo host is disconnected: srv_1"));
          return Promise.resolve({ accepted: true });
        }
        return Promise.resolve({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } });
      },
    },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  for (let i = 0; i < 6; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
  const state = h.load("client/access-denied-state.ts");
  const s = h.load("client/option-session.ts");
  s.choose("a", 0, "A", at);
  await s.sendAnswer("a", at);
  assert.equal(state.isAnyAccessDenied(), true, "the refused registration marks outcomes");
  mode = "offline";
  const offlineAt = at + 1_000;
  s.publishAssistantReply("a", { at: offlineAt, text: questions });
  s.choose("a", 0, "B", offlineAt);
  await s.sendAnswer("a", offlineAt);
  assert.equal(state.isAnyAccessDenied(), true, "a disconnected send does not clear the refusal");
  mode = "accepted";
  const acceptedAt = at + 2_000;
  s.publishAssistantReply("a", { at: acceptedAt, text: questions });
  s.choose("a", 0, "B", acceptedAt);
  await s.sendAnswer("a", acceptedAt);
  assert.equal(state.isAnyAccessDenied(), false, "an accepted registration clears the refusal");
});

test("a normal host keeps its calendar render and request count", async t => {
  const counts = { days: 0, day: 0 };
  const h = createToolHarness("web", {
    locale: "en",
    ui: { SidebarRow: props => ({ type: "SidebarRow", props }) },
    paseo: {
      agents: {
        async list() { return { entries: [], pageInfo: { hasMore: false, nextCursor: null } }; },
        ref() { return { timeline: { async refetch() { return { entries: [], hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null }; } } }; },
      },
    },
    historyRpc: {
      days: async () => {
        counts.days += 1;
        return { days: [{ day: "2026-03-15", count: 1 }], firstDay: "2026-03-15", lastDay: "2026-03-15",
          fastConversations: 1, slowConversationIds: [], skippedDatabases: [], directoryPartial: false, fromCache: 0, readMs: 1 };
      },
      day: async () => {
        counts.day += 1;
        return { rows: [], counted: [], directoryPartial: false, fromCache: 0, decisions: [] };
      },
      search: async () => ({ hits: [], total: 0, truncated: false }),
      unanswered: async () => ({ rows: [], permissions: [], unchecked: [], directoryPartial: false, unsupported: false, readMs: 0 }),
    },
  });
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesClock(() => new Date(2026, 2, 15, 12).getTime());
  clock.setMyMessagesTimers({ set() { return 1; }, clear() {} });
  t.after(() => { h.unmount(); h.dispose(); clock.setMyMessagesClock(null); clock.setMyMessagesTimers(null); });
  const screens = new Map();
  const stop = h.load("client/my-messages-screen-registration.tsx").registerMyMessagesScreen({
    addScreen(screen) { screens.set(screen.id, screen); return () => {}; },
    addSidebarHeaderItem: () => () => {},
  });
  t.after(stop);
  const Screen = [...screens.values()][0].Component;
  const draw = () => h.draw({ type: Screen, props: { host: { id: "host" }, theme: { colors: {} }, layout: { compact: false, platform: "web" }, params: {} } });
  draw();
  await flush();
  const tree = draw();
  assert.equal(counts.days, 1);
  assert.equal(counts.day, 1);
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-access-denied").length, 0);
  assert.equal(h.text(tree).includes(locales.en.accessDenied.full), false);
});

test("an old host without the history methods keeps its today page", async t => {
  const h = createToolHarness("web", {
    locale: "en",
    ui: { SidebarRow: props => ({ type: "SidebarRow", props }) },
    paseo: {
      agents: {
        async list() { return { entries: [], pageInfo: { hasMore: false, nextCursor: null } }; },
        ref() { return { timeline: { async refetch() { return { entries: [], hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null }; } } }; },
      },
    },
  });
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesClock(() => new Date(2026, 2, 15, 12).getTime());
  clock.setMyMessagesTimers({ set() { return 1; }, clear() {} });
  t.after(() => { h.unmount(); h.dispose(); clock.setMyMessagesClock(null); clock.setMyMessagesTimers(null); });
  const screens = new Map();
  const stop = h.load("client/my-messages-screen-registration.tsx").registerMyMessagesScreen({
    addScreen(screen) { screens.set(screen.id, screen); return () => {}; },
    addSidebarHeaderItem: () => () => {},
  });
  t.after(stop);
  const Screen = [...screens.values()][0].Component;
  const draw = () => h.draw({ type: Screen, props: { host: { id: "host" }, theme: { colors: {} }, layout: { compact: false, platform: "web" }, params: {} } });
  draw();
  await flush();
  const tree = draw();
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-access-denied").length, 0);
  assert.equal(h.nodes(tree, node => node.props.testID === "my-messages-screen-summary").length, 1);
});

function screenDeniedFixture(t, { allow = false } = {}) {
  const state = { allow, days: 0, day: 0, gate: null };
  const h = createToolHarness("web", {
    locale: "en",
    ui: { SidebarRow: props => ({ type: "SidebarRow", props }) },
    paseo: {
      agents: {
        async list() { return { entries: [], pageInfo: { hasMore: false, nextCursor: null } }; },
        ref() { return { timeline: { async refetch() { return { entries: [], hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null }; } } }; },
      },
    },
    historyRpc: {
      days: async () => {
        state.days += 1;
        if (state.gate) await state.gate;
        if (!state.allow) throw deniedError();
        return { days: [{ day: "2026-03-15", count: 1 }], firstDay: "2026-03-15", lastDay: "2026-03-15",
          fastConversations: 1, slowConversationIds: [], skippedDatabases: [], directoryPartial: false, fromCache: 0, readMs: 1 };
      },
      day: async () => {
        state.day += 1;
        if (!state.allow) throw deniedError("clear-chat.history.day");
        return { rows: [], counted: [], directoryPartial: false, fromCache: 0, decisions: [] };
      },
      search: async () => ({ status: "ready", snapshot: { results: [], total: 0, truncated: false, unreadableMonths: [], archiveError: false, timelinePartial: false, timelinePartialConversations: [], countOnlyMonths: [], decisionBackfillPending: false } }),
      unanswered: async () => ({ rows: [], permissions: [], unchecked: [], directoryPartial: false, unsupported: false, readMs: 0 }),
    },
  });
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesClock(() => new Date(2026, 2, 15, 12).getTime());
  const scheduled = new Map();
  let nextId = 0;
  clock.setMyMessagesTimers({
    set(callback, ms) { const id = ++nextId; scheduled.set(id, { callback, ms }); return id; },
    clear(id) { scheduled.delete(id); },
  });
  t.after(() => { h.unmount(); h.dispose(); clock.setMyMessagesClock(null); clock.setMyMessagesTimers(null); });
  const screens = new Map();
  const stop = h.load("client/my-messages-screen-registration.tsx").registerMyMessagesScreen({
    addScreen(screen) { screens.set(screen.id, screen); return () => {}; },
    addSidebarHeaderItem: () => () => {},
  });
  t.after(stop);
  const Screen = [...screens.values()][0].Component;
  const draw = () => h.draw({ type: Screen, props: { host: { id: "host" }, theme: { colors: {} }, layout: { compact: false, platform: "web" }, params: {} } });
  const settleDraw = async (times = 5) => {
    let tree;
    for (let i = 0; i < times; i += 1) { tree = draw(); await flush(); }
    return tree;
  };
  const accessState = h.load("client/access-denied-state.ts");
  return { h, state, clock, scheduled, draw, settleDraw, accessState };
}

test("a refused What I said page retries on the shared reconnect trigger and recovers", async t => {
  const f = screenDeniedFixture(t);
  let tree = await f.settleDraw();
  assert.equal(f.h.nodes(tree, node => node.props.testID === "my-messages-access-denied").length, 1);
  assert.equal(f.state.days, 1);
  f.state.allow = true;
  f.accessState.retryAccessDeniedNow();
  tree = await f.settleDraw();
  assert.equal(f.h.nodes(tree, node => node.props.testID === "my-messages-access-denied").length, 0);
  assert.equal(f.h.nodes(tree, node => node.props.testID === "my-messages-screen-summary").length, 1);
  assert.equal(f.state.days, 2);
});

test("the shared five-minute retry recovers a refused What I said page", async t => {
  const f = screenDeniedFixture(t);
  let tree = await f.settleDraw();
  assert.equal(f.h.nodes(tree, node => node.props.testID === "my-messages-access-denied").length, 1);
  const entry = [...f.scheduled.entries()].find(([, timer]) => timer.ms === f.accessState.ACCESS_DENIED_RETRY_MS);
  assert.ok(entry, "the refused page arms the shared retry");
  f.scheduled.delete(entry[0]);
  f.state.allow = true;
  entry[1].callback();
  tree = await f.settleDraw();
  assert.equal(f.h.nodes(tree, node => node.props.testID === "my-messages-access-denied").length, 0);
  assert.equal(f.h.nodes(tree, node => node.props.testID === "my-messages-screen-summary").length, 1);
});

test("a refused page keeps the sentence while retrying and only one read runs at a time", async t => {
  const f = screenDeniedFixture(t);
  let tree = await f.settleDraw();
  assert.equal(f.h.nodes(tree, node => node.props.testID === "my-messages-access-denied").length, 1);
  let release;
  f.state.gate = new Promise(resolve => { release = resolve; });
  const before = f.state.days;
  f.h.nodes(tree, node => node.props.testID === "my-messages-access-denied-refresh")[0].props.onPress();
  for (let i = 0; i < 3; i += 1) {
    tree = f.draw();
    await flush();
    assert.equal(f.h.nodes(tree, node => node.props.testID === "my-messages-access-denied").length, 1, "the sentence stays while retrying");
    assert.equal(f.h.nodes(tree, node => node.props.testID === "my-messages-screen-summary").length, 0, "no calendar flashes");
  }
  f.accessState.retryAccessDeniedNow();
  tree = await f.settleDraw(2);
  assert.equal(f.state.days, before + 1, "one read at a time");
  release();
  f.state.gate = null;
  tree = await f.settleDraw();
  assert.equal(f.h.nodes(tree, node => node.props.testID === "my-messages-access-denied").length, 1, "still refused keeps the sentence");
  assert.equal(f.h.nodes(tree, node => node.props.testID === "my-messages-screen-summary").length, 0);
});

test("a refused page unsubscribes the shared retry when it unmounts", async t => {
  const f = screenDeniedFixture(t);
  await f.settleDraw();
  const armed = () => [...f.scheduled.values()].filter(timer => timer.ms === f.accessState.ACCESS_DENIED_RETRY_MS).length;
  assert.equal(armed(), 1, "the refused page arms the shared retry");
  f.h.unmount();
  assert.equal(armed(), 0, "unmounting clears the retry timer");
});

test("a normal host arms no retry timer", async t => {
  const f = screenDeniedFixture(t, { allow: true });
  const tree = await f.settleDraw();
  assert.equal(f.h.nodes(tree, node => node.props.testID === "my-messages-screen-summary").length, 1);
  assert.equal([...f.scheduled.values()].filter(timer => timer.ms === f.accessState.ACCESS_DENIED_RETRY_MS).length, 0);
  assert.equal(f.state.days, 1);
});
