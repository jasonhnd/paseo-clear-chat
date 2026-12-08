const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const NOW = Date.UTC(2026, 0, 4, 12);
const FIRST = NOW - 600_000;
const SECOND = NOW - 120_000;
const reply = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";
const row = (agentId, title, askedAt) => ({ agentId, title, askedAt, questionCount: 1, firstQuestionTitle: "Which plan?" });
const amber = row("amber", "Amber conversation", FIRST);
const blue = row("blue", "Blue conversation", SECOND);
const entry = (at, text) => ({ timestamp: new Date(at).toISOString(), item: { type: "assistant_message", text } });
const page = (id, entries) => ({ agentId: id, agent: { id, status: "idle", lastUserMessageAt: null }, entries });
const turn = () => new Promise(setImmediate);

// Default keys Paseo itself binds, copied from the host's own keybinding table. "Cmd+" rows are
// its macOS table and "Ctrl+" rows the Windows/Linux one; a plugin writes "Mod+" and the host
// resolves it per platform, so the check below tries every platform form. Sources: the installed
// 0.20.0 server bundle this plugin compiles against, and the 0.20.1 server bundle of the host
// where the old default collided with New agent. Keep both lists in step with the host.
const HOST_DEFAULT_COMBOS_0_20_0 = [
  "Alt+[",
  "Alt+]",
  "Alt+Digit",
  "Alt+Shift+[",
  "Alt+Shift+]",
  "Alt+Shift+Digit",
  "Alt+Shift+W",
  "Cmd+,",
  "Cmd+.",
  "Cmd+[",
  "Cmd+]",
  "Cmd+\\\\",
  "Cmd+Alt+Digit",
  "Cmd+Alt+Shift+ArrowDown",
  "Cmd+Alt+Shift+ArrowLeft",
  "Cmd+Alt+Shift+ArrowRight",
  "Cmd+Alt+Shift+ArrowUp",
  "Cmd+Alt+T",
  "Cmd+B",
  "Cmd+D",
  "Cmd+Digit",
  "Cmd+E",
  "Cmd+K",
  "Cmd+L",
  "Cmd+N",
  "Cmd+O",
  "Cmd+P",
  "Cmd+Shift+\\\\",
  "Cmd+Shift+A",
  "Cmd+Shift+ArrowDown",
  "Cmd+Shift+ArrowLeft",
  "Cmd+Shift+ArrowRight",
  "Cmd+Shift+ArrowUp",
  "Cmd+Shift+B",
  "Cmd+Shift+Backspace",
  "Cmd+Shift+D",
  "Cmd+Shift+E",
  "Cmd+Shift+F",
  "Cmd+Shift+G",
  "Cmd+Shift+P",
  "Cmd+Shift+T",
  "Cmd+Shift+W",
  "Cmd+T",
  "Cmd+W",
  "Ctrl+,",
  "Ctrl+.",
  "Ctrl+[",
  "Ctrl+]",
  "Ctrl+`",
  "Ctrl+Alt+T",
  "Ctrl+B",
  "Ctrl+D",
  "Ctrl+Digit",
  "Ctrl+E",
  "Ctrl+K",
  "Ctrl+L",
  "Ctrl+N",
  "Ctrl+O",
  "Ctrl+P",
  "Ctrl+Shift+A",
  "Ctrl+Shift+B",
  "Ctrl+Shift+Backspace",
  "Ctrl+Shift+D",
  "Ctrl+Shift+E",
  "Ctrl+Shift+F",
  "Ctrl+Shift+G",
  "Ctrl+Shift+P",
  "Ctrl+Shift+T",
  "Ctrl+T",
  "Ctrl+W",
  "Enter",
  "Escape",
  "Shift+?",
  "Shift+Tab",
  "Space",
];
const HOST_DEFAULT_COMBOS_0_20_1 = [
  "Alt+[",
  "Alt+]",
  "Alt+`",
  "Alt+Digit",
  "Alt+Shift+[",
  "Alt+Shift+]",
  "Alt+Shift+`",
  "Alt+Shift+Digit",
  "Alt+Shift+W",
  "Cmd+,",
  "Cmd+.",
  "Cmd+[",
  "Cmd+]",
  "Cmd+\\\\",
  "Cmd+Alt+Digit",
  "Cmd+Alt+Shift+ArrowDown",
  "Cmd+Alt+Shift+ArrowLeft",
  "Cmd+Alt+Shift+ArrowRight",
  "Cmd+Alt+Shift+ArrowUp",
  "Cmd+Alt+T",
  "Cmd+B",
  "Cmd+D",
  "Cmd+Digit",
  "Cmd+E",
  "Cmd+K",
  "Cmd+L",
  "Cmd+N",
  "Cmd+O",
  "Cmd+P",
  "Cmd+Shift+[",
  "Cmd+Shift+]",
  "Cmd+Shift+\\\\",
  "Cmd+Shift+A",
  "Cmd+Shift+ArrowDown",
  "Cmd+Shift+ArrowLeft",
  "Cmd+Shift+ArrowRight",
  "Cmd+Shift+ArrowUp",
  "Cmd+Shift+B",
  "Cmd+Shift+Backspace",
  "Cmd+Shift+D",
  "Cmd+Shift+E",
  "Cmd+Shift+F",
  "Cmd+Shift+G",
  "Cmd+Shift+P",
  "Cmd+Shift+T",
  "Cmd+Shift+W",
  "Cmd+T",
  "Cmd+W",
  "Cmd+Z",
  "Ctrl+,",
  "Ctrl+.",
  "Ctrl+[",
  "Ctrl+]",
  "Ctrl+`",
  "Ctrl+Alt+T",
  "Ctrl+B",
  "Ctrl+D",
  "Ctrl+Digit",
  "Ctrl+E",
  "Ctrl+K",
  "Ctrl+L",
  "Ctrl+N",
  "Ctrl+O",
  "Ctrl+P",
  "Ctrl+Shift+A",
  "Ctrl+Shift+B",
  "Ctrl+Shift+Backspace",
  "Ctrl+Shift+D",
  "Ctrl+Shift+E",
  "Ctrl+Shift+F",
  "Ctrl+Shift+G",
  "Ctrl+Shift+P",
  "Ctrl+Shift+T",
  "Ctrl+Shift+Tab",
  "Ctrl+T",
  "Ctrl+Tab",
  "Ctrl+W",
  "Ctrl+Z",
  "Enter",
  "Escape",
  "Mod+/",
  "Mod+Shift+/",
  "Shift+?",
  "Shift+Tab",
  "Space",
];
const HOST_DEFAULT_COMBOS = [...new Set([...HOST_DEFAULT_COMBOS_0_20_0, ...HOST_DEFAULT_COMBOS_0_20_1])];
const HOST_DEFAULT_COMBO_COUNT = 85;

// Keys Chrome and Edge keep for themselves, from their published shortcut lists (Windows and the
// Mac list) plus the macOS log-out chord. A browser-level key fires before the page sees it, so a
// default in this set would open a browser panel instead of the queue: Edge uses Control+Shift+Y
// for Collections, which ruled out that candidate. Snapshot, not a complete browser table.
const BROWSER_RESERVED_COMBOS = [
  "Mod+Shift+A", "Mod+Shift+B", "Mod+Shift+C", "Mod+Shift+D", "Mod+Shift+E", "Mod+Shift+G",
  "Mod+Shift+H", "Mod+Shift+I", "Mod+Shift+J", "Mod+Shift+K", "Mod+Shift+L", "Mod+Shift+M",
  "Mod+Shift+N", "Mod+Shift+O", "Mod+Shift+P", "Mod+Shift+Q", "Mod+Shift+R", "Mod+Shift+S",
  "Mod+Shift+T", "Mod+Shift+U", "Mod+Shift+V", "Mod+Shift+W", "Mod+Shift+Y", "Mod+Shift+Z",
  "Mod+Shift+Delete", "Mod+Shift+Enter", "Mod+Shift+Tab", "Mod+Q", "Mod+H", "Mod+M", "Mod+N",
  "Mod+T", "Mod+W",
];

function registrationFixture(t, options = {}) {
  const h = createToolHarness("web", { locale: "en", mountClient: false, actionsHost: options.actionsHost });
  t.after(h.unmount);
  const contribute = h.load("index.client.tsx").default;
  const screens = new Map();
  const commands = new Map();
  const actions = new Map();
  const bindings = [];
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
  const addAction = t.mock.fn(action => {
    actions.set(action.id, action);
    return () => { actions.delete(action.id); };
  });
  const addKeybinding = t.mock.fn(binding => {
    bindings.push(binding);
    return () => {
      const index = bindings.indexOf(binding);
      if (index >= 0) bindings.splice(index, 1);
    };
  });
  return { h, contribute, screens, commands, actions, bindings, client, addCommandCenterItem, addAction, addKeybinding };
}

function screenFixture(t, options = {}) {
  const agents = {
    ref(ref) {
      const id = ref.id;
      return {
        id,
        timeline: { async refetch() { return page(id, [entry(id === "amber" ? FIRST : SECOND, reply)]); } },
        current: () => null,
        subscribe() { return () => {}; },
        async send() {},
      };
    },
  };
  const h = createToolHarness("web", {
    locale: "en",
    width: options.width ?? 1440,
    agents: options.agents,
    actionsHost: true,
    paseo: { agents },
    historyRpc: {
      async unanswered() {
        const rows = [blue, amber];
        return {
          rows,
          unchecked: [],
          checkedConversations: rows.map(item => item.agentId),
          listedConversations: rows.map(item => item.agentId),
          directoryPartial: false,
        };
      },
    },
    preferences: { sendHold: false, textScale: 1 },
  });
  const session = h.load("client/option-session.ts");
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  session.setOptionSender(() => assert.fail("the queue must not use the focused composer's sender"));
  t.after(() => { h.unmount(); session.abortSendHolds(); h.dispose(); });
  const draw = () => h.draw({ type: Screen, props: {
    theme: { colors: {} }, layout: { compact: false, platform: "web" }, host: { id: "host" }, params: {},
  } });
  async function settle() {
    for (let i = 0; i < 5; i++) { draw(); await turn(); }
    return draw();
  }
  const all = (id, root = draw()) => h.nodes(root, node => node.props.testID === id);
  const one = (id, root) => all(id, root)[0];
  const activeAgentId = (root = draw()) => {
    const card = one("answer-queue-active", root);
    assert.ok(card, "a card is open");
    const header = h.nodes(card, node => node.props.accessibilityRole === "header")[0];
    const text = h.text(header);
    return text === "Amber conversation" ? "amber" : text === "Blue conversation" ? "blue" : null;
  };
  const key = (value, overrides = {}) => {
    let prevented = false;
    one("answer-queue").props.onKeyDown({
      key: value, nativeEvent: {}, target: { closest: () => null }, currentTarget: {},
      preventDefault() { prevented = true; }, stopPropagation() {}, ...overrides,
    });
    return prevented;
  };
  const focusQueueOn = element => {
    one("answer-queue").props.ref({
      ownerDocument: { visibilityState: "visible", activeElement: element },
      contains: () => true,
      closest: () => null,
      focus() {},
    });
  };
  return { h, session, draw, settle, all, one, activeAgentId, key, focusQueueOn };
}

test("a host with action and keybinding support registers the queue shortcut", async t => {
  const f = registrationFixture(t, { actionsHost: true });
  const stop = f.contribute({ ...f.client, addCommandCenterItem: f.addCommandCenterItem, addAction: f.addAction, addKeybinding: f.addKeybinding });
  t.after(stop);
  const open = f.actions.get("open-answer-queue");
  assert.ok(open, "the open action is registered");
  assert.equal(open.context, "global");
  assert.equal(typeof open.run, "function");
  assert.equal(f.addAction.mock.callCount(), 3, "open, next and previous");
  const openBinding = f.bindings.find(binding => binding.action === "open-answer-queue");
  assert.ok(openBinding, "the open action has a key");
  assert.equal(openBinding.combo, "Mod+Shift+X", "the default key is the modifier form, not a platform name");
  const next = f.bindings.find(binding => binding.action === "next-card");
  const previous = f.bindings.find(binding => binding.action === "previous-card");
  assert.equal(next.combo, "J");
  assert.equal(previous.combo, "K");
  assert.deepEqual(next.when, { scope: "answer-queue" }, "the card keys only apply inside the queue");
  for (const locale of ["en", "zh-CN", "ja"]) {
    f.h.setLocale(locale);
    for (const action of ["open-answer-queue", "next-card", "previous-card"]) {
      assert.ok(String(f.h.translations.runtime.resolve(f.actions.get(action).title)).length > 0, `${locale} ${action}`);
    }
  }
});

test("a host without the shortcut APIs still loads and keeps the command center row", async t => {
  const f = registrationFixture(t);
  const stop = f.contribute({ ...f.client, addCommandCenterItem: f.addCommandCenterItem });
  t.after(stop);
  assert.equal(f.addCommandCenterItem.mock.callCount(), 1);
  assert.ok(f.commands.has("answer-queue"));
  assert.equal(f.actions.size, 0);
  assert.equal(f.bindings.length, 0);
  assert.ok(f.screens.has("answer-queue"), "the screen is still registered");
});

test("the shortcut opens the existing answer queue screen", async t => {
  const f = registrationFixture(t, { actionsHost: true });
  const stop = f.contribute({ ...f.client, addCommandCenterItem: f.addCommandCenterItem, addAction: f.addAction, addKeybinding: f.addKeybinding });
  t.after(stop);
  const openScreen = t.mock.fn();
  await f.actions.get("open-answer-queue").run({ context: "global", openScreen });
  assert.equal(openScreen.mock.callCount(), 1);
  assert.deepEqual(openScreen.mock.calls[0].arguments, [{ screenId: "answer-queue" }]);
  assert.ok(f.screens.has("answer-queue"), "it is the same screen, not a new one");
});

test("the card keys only respond while the queue screen is mounted", async t => {
  const q = screenFixture(t);
  await q.settle();
  assert.equal(q.h.actionScopeActive("answer-queue"), true);
  assert.deepEqual(q.h.actionActions().sort(), ["next-card", "previous-card"]);
  const first = q.activeAgentId();
  assert.equal(q.h.runAction("next-card"), "handled");
  await q.settle();
  assert.notEqual(q.activeAgentId(), first, "one action moves the card");
  q.h.unmount();
  assert.equal(q.h.actionScopeActive("answer-queue"), false);
  assert.notEqual(q.h.runAction("next-card"), "handled", "an unmounted queue does not answer the key");
});

test("one press moves one card, and the DOM listener no longer handles J or K", async t => {
  const q = screenFixture(t);
  await q.settle();
  const first = q.activeAgentId();
  assert.equal(q.h.runAction("next-card"), "handled");
  await q.settle();
  const second = q.activeAgentId();
  assert.notEqual(second, first);
  assert.equal(q.h.runAction("previous-card"), "handled");
  await q.settle();
  assert.equal(q.activeAgentId(), first, "previous returns one card, not two");
  q.h.runAction("next-card");
  await q.settle();
  const afterAction = q.activeAgentId();
  assert.equal(q.key("j"), false, "the queue leaves J to the action, so it cannot fire twice");
  await q.settle();
  assert.equal(q.activeAgentId(), afterAction, "the second path did not move the card again");
});

test("J and K do not switch cards while the focus is in a text box or the conversation", async t => {
  const q = screenFixture(t);
  await q.settle();
  const before = q.activeAgentId();
  const editor = { isContentEditable: false, closest: selector => selector.startsWith("input, textarea") ? editor : null };
  q.focusQueueOn(editor);
  assert.equal(q.h.runAction("next-card"), "declined");
  await q.settle();
  assert.equal(q.activeAgentId(), before, "typing in a text box keeps the card");
  const panel = { isContentEditable: false, closest: selector => selector.includes("answer-queue-conversation") ? panel : null };
  q.focusQueueOn(panel);
  assert.equal(q.h.runAction("previous-card"), "declined");
  await q.settle();
  assert.equal(q.activeAgentId(), before, "the conversation keeps its own keys");
});

// A client that both registers the shortcut and can draw the queue screen: the guard has to
// work across the two, so one harness loads both and shares the module state a real client has.
function openGuardFixture(t) {
  const agents = {
    ref(ref) {
      const id = ref.id;
      return {
        id,
        timeline: { async refetch() { return page(id, [entry(FIRST, reply)]); } },
        current: () => null,
        subscribe() { return () => {}; },
        async send() {},
      };
    },
  };
  const h = createToolHarness("web", {
    locale: "en",
    width: 1440,
    actionsHost: true,
    mountClient: false,
    paseo: { agents },
    historyRpc: {
      async unanswered() {
        const rows = [blue, amber];
        return {
          rows,
          unchecked: [],
          checkedConversations: rows.map(item => item.agentId),
          listedConversations: rows.map(item => item.agentId),
          directoryPartial: false,
        };
      },
    },
    preferences: { sendHold: false, textScale: 1 },
  });
  const actions = new Map();
  const openScreen = t.mock.fn();
  const client = {
    i18n: h.translations.runtime,
    paseo: { agents },
    rpc() {},
    addSettingsScreen() {},
    addSidebarHeaderItem() { return () => {}; },
    addScreen() { return () => {}; },
    addCommandCenterItem() { return () => {}; },
    addAction(action) { actions.set(action.id, action); return () => { actions.delete(action.id); }; },
    addKeybinding() { return () => {}; },
  };
  const stop = h.load("index.client.tsx").default(client);
  t.after(stop);
  const session = h.load("client/option-session.ts");
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  session.setOptionSender(() => assert.fail("the queue must not use the focused composer's sender"));
  t.after(() => { h.unmount(); session.abortSendHolds(); h.dispose(); });
  const draw = () => h.draw({ type: Screen, props: {
    theme: { colors: {} }, layout: { compact: false, platform: "web" }, host: { id: "host" }, params: {},
  } });
  async function settle() {
    for (let i = 0; i < 5; i++) { draw(); await turn(); }
    return draw();
  }
  const runOpen = () => actions.get("open-answer-queue").run({ context: "global", openScreen });
  return { h, settle, draw, runOpen, openScreen };
}

test("the shortcut leaves the queue that is already open alone", async t => {
  const f = openGuardFixture(t);
  await f.runOpen();
  assert.equal(f.openScreen.mock.callCount(), 1, "the first press opens the queue");
  await f.settle();
  await f.runOpen();
  assert.equal(f.openScreen.mock.callCount(), 1, "a press while the queue is open does not stack a second one");
  f.h.unmount();
  await f.runOpen();
  assert.equal(f.openScreen.mock.callCount(), 2, "closing the queue gives the shortcut back");
  assert.deepEqual(f.openScreen.mock.calls[1].arguments, [{ screenId: "answer-queue" }]);
});

test("the default queue key is not one the host or the browser already uses", t => {
  const h = createToolHarness("web", { locale: "en", mountClient: false });
  t.after(h.unmount);
  const { OPEN_ANSWER_QUEUE_COMBO } = h.load("shared/answer-queue.ts");
  assert.match(OPEN_ANSWER_QUEUE_COMBO, /^Mod\+(?:Shift\+)?[A-Za-z]$/, "the default is the modifier form the host resolves per platform");
  assert.equal(HOST_DEFAULT_COMBOS.length, HOST_DEFAULT_COMBO_COUNT, "the host table has no duplicates");
  assert.ok(HOST_DEFAULT_COMBO_COUNT >= 80, "the host table is not empty");
  assert.ok(HOST_DEFAULT_COMBOS.includes("Cmd+Shift+A"), "the table carries the New agent key the old default collided with");
  assert.ok(HOST_DEFAULT_COMBOS.includes("Ctrl+Shift+A"), "and its Windows/Linux form");
  const key = OPEN_ANSWER_QUEUE_COMBO.slice("Mod+".length);
  for (const prefix of ["", "Cmd+", "Ctrl+", "Mod+"]) {
    assert.equal(HOST_DEFAULT_COMBOS.includes(prefix + key), false, `${prefix + key} is one of the host's own keys`);
  }
  assert.ok(BROWSER_RESERVED_COMBOS.includes("Mod+Shift+Y"), "the browser table carries the Edge Collections key");
  assert.equal(BROWSER_RESERVED_COMBOS.includes(OPEN_ANSWER_QUEUE_COMBO), false, `${OPEN_ANSWER_QUEUE_COMBO} is a browser shortcut`);
});
