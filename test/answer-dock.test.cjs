const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const reply = `1) Which storage?
A Server
B File
C Both

2) Which region?
A North
B South

3) Ship now?
A Yes
B No

Reply with a letter for each.`;

const settle = () => new Promise(resolve => setImmediate(resolve));

async function fixture(t, options = {}) {
  const at = Date.now() - 10_000;
  const calls = [];
  const sent = [];
  const listeners = new Set();
  const timelineListeners = new Map();
  const composers = { a: {}, b: {} };
  const agents = { a: { status: "idle" }, b: { status: "idle" } };
  let panel, tab;
  let shown = "a", focused = "a";
  let otherAgentId = options.otherAgent ?? null;
  let noSplits = Boolean(options.noSplits);
  let throwAfterOpen = false;
  let delayedClose = null;
  let layoutReady = !options.layoutThrows && !options.coldStart;
  let layoutHydrated = !options.coldStart;
  let layoutLookups = 0;
  let chatActive = !options.noActiveChat;
  const chatPaneKind = options.chatPaneKind ?? "main";
  const chatPaneId = options.chatPaneId ?? chatPaneKind;
  let serial = 0;
  const notify = () => [...listeners].forEach(listener => listener({ type: "changed" }));
  const layout = {
    workspaceId: "w",
    get() {
      if (throwAfterOpen) { throwAfterOpen = false; throw new Error("Layout read failed"); }
      if (!layoutHydrated) return { panes: [], tabs: [], focusedPaneId: null, focusedTabId: null, explorer: { visible: false } };
      const chat = options.subagentChat
        ? { id: "chat", paneId: chatPaneId, panelId: "paseo/subagent", params: { parentAgentId: "p", subagentId: shown } }
        : { id: "chat", paneId: chatPaneId, panelId: "paseo/agent", params: { agentId: shown } };
      const otherChat = otherAgentId
        ? { id: "chat-other", paneId: "other", panelId: "paseo/agent", params: { agentId: otherAgentId } }
        : undefined;
      const paneIds = [...new Set(["main", chatPaneId, ...(otherChat ? ["other"] : []), ...(tab ? [tab.paneId] : [])])];
      const panes = paneIds.map(id => ({
        id, kind: id === chatPaneId ? chatPaneKind : "main",
        activeTabId: tab?.paneId === id ? tab.id
          : otherChat?.paneId === id ? otherChat.id
          : chatActive && id === chatPaneId ? chat.id : null,
        tabIds: [chat, otherChat, tab].filter(item => item?.paneId === id).map(item => item.id),
      }));
      const tabs = [chat, otherChat, tab].filter(Boolean);
      const focusedPaneId = focused ? (chatPaneKind === "explorer" ? "main" : chatPaneId) : tab?.paneId ?? null;
      return { panes, tabs, focusedPaneId,
        focusedTabId: panes.find(pane => pane.id === focusedPaneId)?.activeTabId ?? null,
        explorer: { visible: chatPaneKind === "explorer" } };
    },
    open(target, settings) {
      calls.push(["open", target, settings]);
      if (options.openThrows) throw new Error("Cannot open a panel");
      // The host keeps one tab per panel and conversation: opening the same target reuses it.
      if (tab && tab.panelId === target.panelId && tab.params.agentId === target.params?.agentId) {
        tab = { ...tab, params: target.params };
        if (options.focusPanel) focused = null;
        notify();
        return { tabId: tab.id, paneId: tab.paneId };
      }
      const paneId = noSplits ? "main" : settings?.placement?.type === "pane" ? settings.placement.paneId : "side";
      tab = { id: `dock-${++serial}`, paneId, panelId: target.panelId, params: target.params };
      if (options.throwAfterOpen) throwAfterOpen = true;
      if (options.focusPanel) focused = null;
      notify();
      return { tabId: tab.id, paneId: tab.paneId };
    },
    close(id) {
      calls.push(["close", id]);
      if (options.closeThrows) throw new Error("Cannot close a panel");
      if (tab?.id !== id) return;
      if (options.delayClose) { delayedClose = id; return; }
      tab = undefined;
      if (!focused) focused = shown;
      notify();
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const h = createToolHarness("web", {
    agents, preferences: { sendHold: true, ...(options.preferences ?? {}) }, locale: options.locale ?? "en",
    globals: options.globals,
    storeRedraw: options.storeRedraw,
    ui: { Icon: props => ({ type: "SDK.Icon", props }) },
    ...(options.noPanel ? {} : { addAgentPanel(value) {
      if (options.registrationThrows) throw new Error("Cannot register an agent panel");
      panel = value;
      return () => { panel = undefined; };
    } }),
    ...(options.noLayout ? {} : { workspaceLayout: workspaceId => {
      layoutLookups += 1;
      assert.equal(workspaceId, "w");
      if (!layoutReady) throw new Error("No layout for this workspace");
      return options.incompleteLayout ? { open: layout.open } : layout;
    } }),
    composers: selector => {
      const id = "focused" in selector ? focused : selector.agentId;
      return id ? [composers[id]] : [];
    },
    paseo: { agents: {
      list: async () => ({ entries: Object.keys(agents).map(id => ({ agent: { id, workspaceId: "w", status: agents[id].status } })) }),
      ref(ref) {
        const agentId = typeof ref === "string" ? ref : ref.id;
        return {
          refresh: async () => ({ agent: { ...agents[agentId], id: agentId, activeTurn: null } }),
          send: async text => { sent.push([agentId, text]); },
          timeline: {
            refetch: async () => ({ entries: [], hasOlder: false }),
            subscribe(listener) {
              const set = timelineListeners.get(agentId) ?? new Set();
              set.add(listener);
              timelineListeners.set(agentId, set);
              return Object.assign(() => set.delete(listener), { ready: Promise.resolve() });
            },
          },
        };
      },
    } },
  });
  t.after(async () => { h.unmount(); await h.dispose(); });
  const session = h.load("client/option-session.ts");
  const publish = (agentId, time = at) => session.publishAssistantReply(agentId, { at: time, text: options.reply ?? reply });
  if (options.initialCard !== false) {
    publish("a");
    await settle();
  }

  const byId = (tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
  const props = (compact = false, agentId = shown) => ({ context: "agent", agentId, workspaceId: "w",
    theme: { colors: {} }, host: { id: "test-host" }, layout: { compact, platform: options.platform ?? "web" } });
  const button = () => {
    const record = h.composerPills.find(item => !item.removed && item.contribution.agentId === shown);
    return record ? Object.assign({}, record.contribution.button, ...record.patches) : undefined;
  };
  const openEvents = () => calls.filter(([type]) => type === "open");
  const closePopover = () => calls.push(["popover-close"]);
  const drawPopover = (compact = false, Content = button().behavior.Content) =>
    h.draw({ type: Content, props: { ...props(compact), close: closePopover } }, "popover");
  const drawIcon = (compact = false) => {
    const icon = button().icon;
    if (typeof icon === "function") return h.draw({ type: icon, props: { ...props(compact), size: 16, color: "#000" } }, "icon");
  };
  const drawPanel = (compact = false, target = tab) => h.draw({ type: panel.Component, props: {
    ...props(compact, target.params.agentId), params: target.params, tab: { id: target.id }, revision: 0, navigation: options.navigation,
  } }, "panel");
  return { h, at, session, agents, calls, sent, listeners, timelineListeners, byId, button, publish,
    drawPopover, drawIcon, drawPanel, openEvents, get panel() { return panel; }, get tab() { return tab; },
    get focused() { return focused; },
    closePanel() { layout.close(tab.id); },
    show(agentId) { shown = focused = agentId; notify(); },
    setChatActive(value) { chatActive = value; notify(); },
    makeLayoutReady() { layoutReady = true; },
    hydrateLayout() { layoutHydrated = true; },
    restoreTab() { return layout.open({ panelId: panel.id, params: { agentId: shown } }); },
    dockTabs() { return layout.get().tabs.filter(item => item.panelId === (panel?.id ?? "answer-card")); },
    layoutState() { return layout.get(); },
    layoutLookups() { return layoutLookups; },
    setOtherAgent(agentId) { otherAgentId = agentId; notify(); },
    allowSplits() { noSplits = false; },
    setNoSplits(value) { noSplits = Boolean(value); },
    flushClose() {
      if (delayedClose === null || tab?.id !== delayedClose) return;
      delayedClose = null;
      tab = undefined;
      if (!focused) focused = shown;
      notify();
    },
  };
}

function dockFocusProbe(f, document) {
  const focused = [];
  const draw = () => {
    const tree = f.drawPanel();
    const tabId = f.tab.id;
    f.byId(tree, "option-card").props.ref({
      ownerDocument: document,
      querySelector(selector) {
        const id = /^\[data-testid="([^"]+)"\]$/.exec(selector)?.[1];
        if (!f.byId(tree, id)) return null;
        return { focus(options) { focused.push([tabId, id, options]); } };
      },
    });
  };
  return { draw, focused };
}

test("each dock opening focuses its recommended option once across redraws and remounts", async t => {
  const document = { activeElement: null };
  const f = await fixture(t, { globals: { document }, reply: `${reply}\n\nRecommended: 1B` });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const probe = dockFocusProbe(f, document);
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  const first = f.tab.id;
  probe.draw();
  t.mock.timers.tick(0);
  probe.draw();
  t.mock.timers.tick(0);
  f.h.unmount();
  probe.draw();
  t.mock.timers.tick(0);
  const expected = id => [id, "option-row-B", { preventScroll: true }];
  assert.deepEqual(probe.focused, [expected(first)]);

  f.closePanel();
  f.publish("a", f.at + 1);
  await settle();
  f.drawIcon();
  assert.notEqual(f.tab.id, first);
  probe.draw();
  t.mock.timers.tick(0);
  assert.deepEqual(probe.focused, [expected(first), expected(f.tab.id)]);
});

for (const [label, editor, beforeOpen] of [
  ["a textarea held focus at open", { closest: selector => selector.includes("textarea") ? {} : null }, true],
  ["an editable composer takes focus before the handoff", { isContentEditable: true }, false],
]) {
  test(`the dock skips its opening focus when ${label}`, async t => {
    const document = { activeElement: beforeOpen ? editor : null };
    const f = await fixture(t, { globals: { document } });
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const probe = dockFocusProbe(f, document);
    f.byId(f.drawPopover(), "option-dock").props.onPress();
    // Exercise both the focus captured before the host opens the tab and the live focus check.
    document.activeElement = beforeOpen ? null : editor;
    probe.draw();
    t.mock.timers.tick(0);
    assert.equal(document.activeElement, beforeOpen ? null : editor);
    document.activeElement = null;
    f.h.unmount();
    probe.draw();
    t.mock.timers.tick(0);
    assert.deepEqual(probe.focused, []);

    f.closePanel();
    f.publish("a", f.at + 1);
    await settle();
    f.drawIcon();
    probe.draw();
    t.mock.timers.tick(0);
    assert.deepEqual(probe.focused, [[f.tab.id, "option-row-A", { preventScroll: true }]]);
  });
}

test("the dock's pending-plan notice opens the same host conversation without sending", async t => {
  const opened = [];
  const f = await fixture(t, { navigation: { openAgent: input => opened.push(input) } });
  f.agents.a.pendingPermissions = [{ id: "permission", kind: "plan", actions: null }];
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.drawPanel();
  await settle();
  const panel = f.drawPanel();
  assert.match(f.h.text(f.byId(panel, "option-pending-permission")), /waiting for you: plan approval/);
  f.byId(panel, "option-pending-permission-open").props.onPress();
  assert.deepEqual(opened, [{ agentId: "a", serverId: "test-host" }]);
  assert.deepEqual(f.sent, []);
});

test("a wide card opts in once and the side panel shares the existing answer draft", async t => {
  const f = await fixture(t);
  const { h, byId, drawPopover, drawPanel, calls, button, session, at } = f;
  const Content = button().behavior.Content;
  f.drawIcon();
  assert.equal(f.openEvents().length, 0, "a first card does not open a panel");
  assert.equal(h.translations.runtime.resolve(f.panel.title), "Answer card");
  assert.deepEqual(f.panel.locations, ["workspace"]);

  const before = drawPopover();
  byId(before, "option-row-A").props.onPress();
  const dock = byId(drawPopover(), "option-dock");
  assert.equal(h.text(dock), "Dock to the side");
  dock.props.onPress();
  dock.props.onPress();
  await settle();
  assert.deepEqual(calls, [["open", { panelId: f.panel.id, params: { agentId: "a" } }, { placement: { type: "beside" } }], ["popover-close"]]);
  assert.equal(f.focused, "a", "the chat composer is still focused after docking");
  assert.equal(button(), undefined, "the pill cannot open another surface while docked");
  assert.equal(drawPopover(false, Content), null, "a late popover mount cannot render a second card");
  const side = drawPanel();
  assert.equal(byId(side, "answer-dock").props.style.maxWidth, 420);
  assert.equal(byId(side, "option-card").props.style.maxHeight, undefined, "the dock does not inherit the popover cap");
  assert.ok(byId(side, "option-question-scroll"));
  assert.ok(byId(side, "option-footer"));
  assert.equal(byId(side, "option-dock"), undefined);
  assert.equal(session.getOptionSessionAt("a", at).choices[0], "A");
  assert.equal(f.timelineListeners.get("a").size, 1, "docking does not create a second timeline feed");
});

for (const [label, options] of [
  ["a subagent conversation", { subagentChat: true }],
  ["an agent conversation in Explorer", { chatPaneKind: "explorer" }],
  ["an agent conversation in the existing side pane", { chatPaneId: "side" }],
]) {
  test(`the Dock control opens a separate answer panel for ${label}`, async t => {
    const f = await fixture(t, options);
    const dock = f.byId(f.drawPopover(), "option-dock");
    assert.ok(dock, "a supported chat offers docking");
    dock.props.onPress();
    assert.equal(f.openEvents().length, 1, "pressing Dock asks the host to open a panel");
    assert.ok(f.tab, "the answer tab stays open alongside the chat");
    assert.notEqual(f.tab.paneId, options.chatPaneId ?? options.chatPaneKind ?? "main");
    assert.ok(f.byId(f.drawPanel(), "option-card"));
  });
}

test("a wide card only offers docking while its conversation is visible in a pane", async t => {
  const f = await fixture(t, { noActiveChat: true, storeRedraw: true });
  const tree = f.drawPopover();
  assert.ok(f.byId(tree, "option-card"));
  assert.equal(f.byId(tree, "option-dock"), undefined);
  assert.deepEqual(f.calls, []);
  f.setChatActive(true);
  assert.ok(f.byId(f.h.currentTree(), "option-dock"));
  f.setChatActive(false);
  assert.equal(f.byId(f.h.currentTree(), "option-dock"), undefined);
});

test("the dock renders the same inline Markdown as the ordinary card", async t => {
  const source = "1) Which **build**?\nA. Keep `stable`\n  Read [the guide](https://example.com/guide)\nB. Wait\n\nReply: A";
  const f = await fixture(t, { reply: source });
  const popover = f.drawPopover();
  f.byId(popover, "option-dock").props.onPress();
  const panel = f.drawPanel();
  for (const tree of [popover, panel]) {
    const body = f.byId(tree, "option-question-content");
    const row = f.byId(body, "option-row-A");
    assert.doesNotMatch(f.h.text(body), /\*\*|`|\]\(/);
    assert.equal(row.props.accessibilityLabel, "A: Keep stable\nRead the guide");
    assert.equal(f.h.nodes(row, node => node.props.accessibilityRole === "link").length, 1);
  }
});

test("a wide native tablet keeps the popover without offering a split", async t => {
  const f = await fixture(t, { platform: "ios", noSplits: true });
  const tree = f.drawPopover();
  assert.ok(f.byId(tree, "option-card"));
  assert.equal(f.byId(tree, "option-dock"), undefined);
  assert.deepEqual(f.calls, []);
});

test("the dock uses the same Multiple, Other, partial send, Undo, and composer receipt", async t => {
  const f = await fixture(t);
  const { h, byId, drawPanel, session, at, sent } = f;
  byId(f.drawPopover(), "option-dock").props.onPress();
  byId(drawPanel(), "option-multi-toggle").props.onPress();
  byId(drawPanel(), "option-row-A").props.onPress();
  byId(drawPanel(), "option-row-C").props.onPress();
  byId(drawPanel(), "option-question-1").props.onPress();
  byId(drawPanel(), "option-row-C").props.onPress();
  byId(drawPanel(), "option-custom-input").props.onChangeText("Use the staging region");
  byId(drawPanel(), "option-custom-confirm").props.onPress();
  assert.equal(session.getOptionSessionAt("a", at).choices[0], "A,C");
  assert.equal(session.getOptionSessionAt("a", at).customConfirmed[1], "Use the staging region");
  const partial = byId(drawPanel(), "option-send-answered");
  assert.equal(h.text(partial), "Send answered (2/3)");
  partial.props.onPress();
  assert.equal(h.text(byId(drawPanel(), "option-hold-countdown")), "Sending in 5s");
  assert.deepEqual(sent, []);
  byId(drawPanel(), "option-hold-undo").props.onPress();
  assert.equal(h.text(byId(drawPanel(), "option-send-answered")), "Send answered (2/3)");
  assert.deepEqual(sent, []);

  byId(drawPanel(), "option-send-answered").props.onPress();
  byId(drawPanel(), "option-hold-send").props.onPress();
  await settle();
  assert.deepEqual(sent, [["a", "1A,C 2C\n\n2C：\nUse the staging region"]]);
  assert.equal(f.tab, undefined, "a confirmed partial answer closes the tab");
  assert.equal(f.button().icon, "Check");
  assert.ok(byId(f.drawPopover(), "option-receipt"));
});

test("closing the dock returns the draft and a new card does not take over an open popover", async t => {
  const f = await fixture(t);
  const { byId, session, at, calls } = f;
  byId(f.drawPopover(), "option-dock").props.onPress();
  byId(f.drawPanel(), "option-row-B").props.onPress();
  f.closePanel();
  await settle();
  f.drawIcon();
  assert.equal(f.openEvents().length, 1, "closing does not immediately reopen the same card");
  assert.ok(byId(f.drawPopover(), "option-card"));
  assert.equal(session.getOptionSessionAt("a", at).choices[0], "B");
  f.publish("a", at + 1);
  await settle();
  f.drawIcon();
  await settle();
  assert.equal(f.openEvents().length, 1, "the newer card does not auto-dock over an open card");
  assert.notDeepEqual(calls.at(-1), ["popover-close"], "the newer card does not close the popover");
  const kept = f.drawPopover();
  assert.equal(byId(kept, "option-row-B").props.accessibilityState.selected, true);
  byId(kept, "option-show-newer").props.onPress();
  assert.equal(byId(f.drawPopover(), "option-show-newer"), undefined);
  assert.equal(session.getOptionSessionAt("a", at + 1).choices[0], undefined);
  f.h.unmount();
  f.drawIcon();
  assert.equal(f.openEvents().length, 1, "closing the popover does not auto-dock a card it already offered");
  f.publish("a", at + 2);
  await settle();
  f.drawIcon();
  await settle();
  assert.equal(f.openEvents().length, 2, "a later card still auto-docks when no popover is open");
  assert.ok(byId(f.drawPanel(), "option-card"));

  f.show("b");
  f.publish("b", at + 3);
  await new Promise(resolve => setTimeout(resolve, 800));
  assert.equal(f.tab, undefined, "a side tab does not outlive the conversation it sits beside");
  f.drawIcon();
  assert.equal(f.openEvents().length, 2, "another conversation has not opted in");
  assert.ok(byId(f.drawPopover(), "option-card"));
});

test("compact layouts keep the sheet and close an already docked card on resize", async t => {
  const f = await fixture(t);
  const { byId, at } = f;
  assert.ok(byId(f.drawPopover(true), "option-card"));
  assert.equal(byId(f.drawPopover(true), "option-dock"), undefined);
  f.drawIcon(true);
  assert.equal(f.openEvents().length, 0);

  byId(f.drawPopover(), "option-dock").props.onPress();
  const tab = f.tab;
  assert.equal(f.drawPanel(true, tab), null);
  await settle();
  assert.equal(f.tab, undefined);
  assert.ok(byId(f.drawPopover(true), "option-card"));

  f.publish("a", at + 1);
  await settle();
  f.drawIcon(true);
  f.drawIcon(false);
  assert.equal(f.openEvents().length, 1, "widening does not move a card first offered in the sheet");
  f.h.unmount();
  f.publish("a", at + 2);
  await settle();
  f.drawIcon();
  assert.equal(f.openEvents().length, 2, "a new wide card remembers the opt-in");
});

for (const capability of ["noLayout", "noPanel", "registrationThrows", "layoutThrows", "incompleteLayout"]) {
  test(`the existing popover works when the docking capability is unavailable (${capability})`, async t => {
    const f = await fixture(t, { [capability]: true });
    const tree = f.drawPopover();
    assert.ok(f.byId(tree, "option-card"));
    assert.equal(f.byId(tree, "option-dock"), undefined);
    assert.deepEqual(f.calls, []);
  });
}

for (const failure of ["openThrows", "noSplits"]) {
  test(`a failed dock leaves the popover and does not remember an opt-in (${failure})`, async t => {
    const f = await fixture(t, { [failure]: true });
    f.byId(f.drawPopover(), "option-dock").props.onPress();
    assert.equal(f.tab, undefined);
    assert.equal(f.calls.some(([operation]) => operation === "popover-close"), false);
    const tree = f.drawPopover();
    assert.ok(f.byId(tree, "option-card"));
    assert.equal(f.byId(tree, "option-dock"), undefined, "a rejected placement is not offered again in this popover");
    f.publish("a", f.at + 1);
    await settle();
    f.drawIcon();
    assert.equal(f.openEvents().length, 1);
  });
}

test("restored or stale tabs cannot show an answer or open a panel on first use", async t => {
  const f = await fixture(t);
  const stalePress = f.byId(f.drawPopover(), "option-dock").props.onPress;
  f.publish("a", f.at + 1);
  stalePress();
  assert.equal(f.openEvents().length, 0, "a control captured from an older reply has no authority over the newer one");
  f.restoreTab();
  assert.equal(f.drawPanel(), null);
  assert.equal(f.tab, undefined, "the host cannot restore a blank answer tab without an active dock");
});

test("a host-restored tab closes when its cold-start layout becomes available", async t => {
  const f = await fixture(t, { coldStart: true });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { tabId } = f.restoreTab();
  assert.equal(f.drawPanel(), null);
  assert.equal(f.tab.id, tabId, "the layout cannot close the restored tab yet");
  f.makeLayoutReady();
  t.mock.timers.tick(1000);
  assert.equal(f.openEvents().length, 1, "recovery does not open another tab");
  assert.equal(f.tab.id, tabId, "the tab has not appeared in the layout snapshot yet");
  assert.deepEqual(f.calls.map(([operation]) => operation), ["open"]);
  f.hydrateLayout();
  t.mock.timers.tick(1000);
  assert.equal(f.tab, undefined, "the restored tab closes without a panel rerender");
  assert.deepEqual(f.calls.at(-1), ["close", tabId]);
});

test("unmounting a restored panel cancels its pending layout retry", async t => {
  const f = await fixture(t, { coldStart: true });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  f.restoreTab();
  assert.equal(f.drawPanel(), null);
  f.h.unmount();
  f.makeLayoutReady();
  f.hydrateLayout();
  t.mock.timers.tick(1000);
  assert.deepEqual(f.calls.map(([operation]) => operation), ["open"]);
});

test("a restored tab stops retrying after ten seconds if the host cannot close it", async t => {
  const f = await fixture(t, { closeThrows: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const { tabId } = f.restoreTab();
  assert.equal(f.drawPanel(), null);
  const closeAttempts = () => f.calls.filter(([operation]) => operation === "close").length;
  for (let i = 0; i < 40; i++) t.mock.timers.tick(250);
  const attempts = closeAttempts();
  assert.ok(attempts > 1, "the host has time to recover from a temporary failure");
  t.mock.timers.tick(1_000);
  assert.equal(closeAttempts(), attempts, "no further close attempts after the retry window");
  assert.equal(f.tab.id, tabId, "the user can still close the tab");
});

test("plugin shutdown clears the restored tab retry even before the panel unmounts", async t => {
  const f = await fixture(t, { coldStart: true });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const schedule = t.mock.method(globalThis, "setTimeout");
  const cancel = t.mock.method(globalThis, "clearTimeout");
  f.restoreTab();
  assert.equal(f.drawPanel(), null);
  const retry = schedule.mock.calls.find(call => call.arguments[1] === 250)?.result;
  assert.notEqual(retry, undefined, "the restored panel scheduled a retry");
  await f.h.dispose();
  assert.ok(cancel.mock.calls.some(call => call.arguments[0] === retry), "plugin shutdown clears the pending retry");
});

test("dismissal and an answer typed in chat close the dock without touching the sender", async t => {
  const f = await fixture(t);
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.byId(f.drawPanel(), "option-dismiss").props.onPress();
  const asked = f.drawPanel();
  assert.ok(f.byId(asked, "option-dismiss-confirm"), "the dock asks before closing");
  assert.ok(f.tab, "the dock stays open while it asks");
  f.byId(asked, "option-dismiss-yes").props.onPress();
  assert.equal(f.tab, undefined);
  f.publish("a", f.at + 1);
  await settle();
  f.drawIcon();
  assert.ok(f.tab);
  f.session.publishUserMessage("a", f.at + 2, "1A 2B 3A");
  assert.equal(f.tab, undefined);
  assert.deepEqual(f.sent, []);
});

test("a replaced reply closes its own tab before a new card docks and sends", async t => {
  const f = await fixture(t);
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  const previous = f.tab.id;
  f.publish("a", f.at + 1);
  assert.equal(f.tab, undefined);
  assert.deepEqual(f.calls.at(-1), ["close", previous]);
  await settle();
  f.drawIcon();
  assert.notEqual(f.tab?.id, previous);
  for (const [index, letter] of ["B", "A", "B"].entries()) {
    f.byId(f.drawPanel(), `option-question-${index}`).props.onPress();
    f.byId(f.drawPanel(), `option-row-${letter}`).props.onPress();
  }
  f.byId(f.drawPanel(), "option-send").props.onPress();
  f.byId(f.drawPanel(), "option-hold-send").props.onPress();
  await settle();
  assert.deepEqual(f.sent, [["a", "1B 2A 3B"]]);
  assert.equal(f.tab, undefined);
});

test("a new card waits for a replaced tab close before docking once", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const f = await fixture(t, { globals: { localStorage: storage }, delayClose: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  const previous = f.tab.id;
  f.publish("a", f.at + 1);
  await settle();
  assert.ok(f.calls.some(([operation, id]) => operation === "close" && id === previous), "the old tab is asked to close");
  f.h.unmount();
  f.drawIcon();
  assert.equal(f.openEvents().length, 1, "the new dock waits while the old close is still landing");
  f.flushClose();
  t.mock.timers.tick(250);
  assert.equal(f.openEvents().length, 2, "the new card docks once the old close lands");
  assert.ok(f.tab, "the new dock stays open");
  assert.equal(f.dockTabs().length, 1);
  assert.deepEqual(choiceKeys(storage), ["w/a"]);
  t.mock.timers.tick(10_000);
  assert.equal(f.openEvents().length, 2, "a successful dock does not open again");
  assert.equal(f.dockTabs().length, 1);
});

test("a close that never reports the tab gone stops waiting after two seconds", async t => {
  const storage = memoryStorage({});
  const f = await fixture(t, { globals: { localStorage: storage }, delayClose: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.publish("a", f.at + 1);
  await settle();
  f.h.unmount();
  f.drawIcon();
  assert.equal(f.openEvents().length, 1, "the old close is still pending");
  t.mock.timers.tick(2_500);
  assert.equal(f.openEvents().length, 2, "the new card opens after the wait limit");
  assert.equal(f.dockTabs().length, 1);
});

test("a manual dock right after a cancel stays on the card and opens once the close lands", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage }, delayClose: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  const first = f.tab.id;
  f.byId(f.drawPanel(), "answer-dock-undock").props.onPress();
  assert.ok(f.calls.some(([operation, id]) => operation === "close" && id === first), "cancelling asks the tab to close");
  assert.deepEqual(choiceKeys(storage), [], "cancelling forgets the choice");
  const pressed = f.byId(f.drawPopover(), "option-dock");
  assert.ok(pressed, "the card still offers Dock while the close lands");
  pressed.props.onPress();
  assert.equal(f.openEvents().length, 1, "the waiting press opens nothing yet");
  assert.ok(f.byId(f.drawPopover(), "option-dock"), "a waiting press does not fail the card");
  f.flushClose();
  t.mock.timers.tick(50);
  assert.equal(f.openEvents().length, 2, "the card docks once the old tab is gone");
  assert.equal(f.dockTabs().length, 1);
  assert.deepEqual(choiceKeys(storage), ["w/a"]);
  t.mock.timers.tick(2_000);
  assert.equal(f.openEvents().length, 2, "the retry stops after the single dock");
  assert.equal(f.dockTabs().length, 1);
});

test("a manual dock after a close that failed waits for nothing and remembers", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage }, closeThrows: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  const first = f.tab.id;
  f.byId(f.drawPanel(), "answer-dock-undock").props.onPress();
  assert.equal(f.tab.id, first, "the host could not close the tab");
  assert.deepEqual(choiceKeys(storage), []);
  const pressed = f.byId(f.drawPopover(), "option-dock");
  assert.ok(pressed, "the card still offers Dock after a failed close");
  pressed.props.onPress();
  assert.equal(f.openEvents().length, 2, "the manual dock opens at once instead of waiting");
  assert.equal(f.tab.id, first, "the reused tab stays docked");
  assert.equal(f.dockTabs().length, 1);
  assert.ok(f.calls.some(([operation]) => operation === "popover-close"));
  assert.deepEqual(choiceKeys(storage), ["w/a"]);
  t.mock.timers.tick(2_500);
  assert.equal(f.openEvents().length, 2, "a failed close leaves no retry behind");
});

test("a waiting manual dock stops when the card unmounts", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage }, delayClose: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.byId(f.drawPanel(), "answer-dock-undock").props.onPress();
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  assert.ok(f.byId(f.drawPopover(), "option-dock"), "the waiting press keeps the Dock control");
  f.h.unmount();
  f.flushClose();
  t.mock.timers.tick(2_500);
  assert.equal(f.openEvents().length, 1, "an unmounted card does not dock later");
  assert.equal(f.tab, undefined);
});

test("a waiting manual dock stops when the card is replaced", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage }, delayClose: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.byId(f.drawPanel(), "answer-dock-undock").props.onPress();
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  assert.ok(f.byId(f.drawPopover(), "option-dock"), "the waiting press keeps the Dock control");
  f.publish("a", f.at + 1);
  await settle();
  f.flushClose();
  t.mock.timers.tick(2_500);
  assert.equal(f.openEvents().length, 1, "a replaced card is not docked by the old press");
  assert.equal(f.tab, undefined);
});

test("a waiting manual dock stops when the conversation changes", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage }, delayClose: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.byId(f.drawPanel(), "answer-dock-undock").props.onPress();
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  assert.ok(f.byId(f.drawPopover(), "option-dock"), "the waiting press keeps the Dock control");
  f.show("b");
  f.flushClose();
  t.mock.timers.tick(2_500);
  assert.equal(f.openEvents().length, 1, "a conversation left behind does not dock later");
  assert.equal(f.tab, undefined);
});

test("stopping the plugin cancels a waiting manual dock", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage }, delayClose: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.byId(f.drawPanel(), "answer-dock-undock").props.onPress();
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  assert.ok(f.byId(f.drawPopover(), "option-dock"), "the waiting press keeps the Dock control");
  await f.h.dispose();
  f.flushClose();
  t.mock.timers.tick(2_500);
  assert.equal(f.openEvents().length, 1, "a stopped plugin does not dock later");
  assert.equal(f.tab, undefined);
});

test("pressing Undock again cancels a waiting manual dock", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage }, delayClose: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  const panel = f.drawPanel();
  f.byId(f.drawPanel(), "answer-dock-undock").props.onPress();
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  assert.ok(f.byId(f.drawPopover(), "option-dock"), "the waiting press keeps the Dock control");
  f.byId(panel, "answer-dock-undock").props.onPress();
  f.flushClose();
  t.mock.timers.tick(2_500);
  assert.equal(f.openEvents().length, 1, "a cancelled wait does not dock later");
  assert.equal(f.tab, undefined);
});

test("a host rejection while a manual dock waits marks the card failed", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage }, delayClose: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.byId(f.drawPanel(), "answer-dock-undock").props.onPress();
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  assert.ok(f.byId(f.drawPopover(), "option-dock"), "the waiting press keeps the Dock control");
  f.setNoSplits(true);
  f.flushClose();
  t.mock.timers.tick(50);
  assert.equal(f.openEvents().length, 2, "the retry asks the host again");
  assert.equal(f.byId(f.drawPopover(), "option-dock"), undefined, "a real rejection is shown as failed");
  f.flushClose();
  assert.equal(f.tab, undefined, "the rejected tab is closed");
  t.mock.timers.tick(2_500);
  assert.equal(f.openEvents().length, 2, "a rejected retry does not keep asking");
});

test("another conversation in the same workspace keeps its Dock control while a close is pending", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage }, delayClose: true, initialCard: false });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  f.publish("a", f.at);
  await settle();
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  const first = f.tab.id;
  f.publish("a", f.at + 1);
  await settle();
  assert.ok(f.calls.some(([operation, id]) => operation === "close" && id === first), "the replaced conversation closes its tab");
  f.show("b");
  f.publish("b", f.at);
  await settle();
  const pressed = f.byId(f.drawPopover(), "option-dock");
  assert.ok(pressed, "the other conversation still offers Dock");
  pressed.props.onPress();
  assert.equal(f.openEvents().length, 1, "the other conversation waits instead of failing or opening");
  assert.ok(f.byId(f.drawPopover(), "option-dock"), "a waiting press keeps the control on the other conversation");
  f.flushClose();
  t.mock.timers.tick(50);
  assert.equal(f.openEvents().length, 2, "the other conversation docks once the close lands");
  assert.equal(f.tab.params.agentId, "b");
  assert.equal(f.dockTabs().length, 1);
  t.mock.timers.tick(2_000);
  assert.equal(f.openEvents().length, 2, "the retry stops after the single dock");
});

test("a restored tab waits for a pending close instead of closing itself", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage }, delayClose: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  const first = f.tab.id;
  f.publish("a", f.at + 1);
  await settle();
  f.restoreTab();
  const closes = () => f.calls.filter(([operation]) => operation === "close");
  assert.equal(closes().length, 1, "the replaced dock tab is closing");
  assert.equal(closes()[0][1], first);
  assert.equal(f.drawPanel(), null);
  assert.equal(closes().length, 1, "the restored tab is not closed while the earlier close is pending");
  f.flushClose();
  t.mock.timers.tick(5_000);
  assert.equal(closes().length, 1, "no close is asked after the pending tab is gone");
  t.mock.timers.tick(6_000);
  assert.equal(closes().length, 1, "the restored retry stops after its window");
});

test("turning off the answer card also closes its dock", async t => {
  const f = await fixture(t);
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.h.preferences.showAnswerCard = false;
  f.h.notifyPreferences();
  await settle();
  assert.equal(f.tab, undefined);
  assert.equal(f.button(), undefined);
});

test("plugin shutdown closes its dock and releases the tab and timeline watchers", async t => {
  const f = await fixture(t, { focusPanel: true });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  assert.equal(f.focused, null);
  f.h.unmount();
  assert.equal(f.listeners.size, 1);
  await f.h.dispose();
  assert.equal(f.listeners.size, 0);
  assert.equal(f.timelineListeners.get("a").size, 0);
  assert.equal(f.panel, undefined);
  assert.equal(f.tab, undefined);
});

const DOCK_STORAGE_KEY = "paseo/clear-chat/answer-dock/v1";

function memoryStorage(initial) {
  const data = new Map(Object.entries(initial ?? {}));
  return {
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
    removeItem(key) { data.delete(key); },
  };
}

function dockChoices(storage) {
  const raw = storage.getItem(DOCK_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.choices) ? parsed.choices : [];
  } catch { return []; }
}

function choiceKeys(storage) {
  return dockChoices(storage).map(choice => `${choice.workspaceId}/${choice.agentId}`);
}

test("a dock choice survives a reload and docks the next card in that conversation", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  const preferencesBefore = JSON.stringify(first.h.preferences);
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  assert.ok(first.tab);
  assert.deepEqual(choiceKeys(storage), ["w/a"]);
  assert.equal(JSON.stringify(first.h.preferences), preferencesBefore, "the dock choice is not written to plugin settings");

  const reloaded = await fixture(t, { globals: { localStorage: storage }, initialCard: false });
  assert.equal(reloaded.openEvents().length, 0, "no card has arrived yet");
  reloaded.publish("a", reloaded.at);
  await settle();
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 1, "the next card docks after a reload");
  assert.deepEqual(reloaded.calls, [["open", { panelId: reloaded.panel.id, params: { agentId: "a" } }, { placement: { type: "beside" } }]]);
  assert.ok(reloaded.byId(reloaded.drawPanel(), "option-card"));
});

test("the stored dock choice is keyed by workspace and conversation", async t => {
  const storage = memoryStorage({
    [DOCK_STORAGE_KEY]: JSON.stringify({ version: 1, choices: [{ workspaceId: "elsewhere", agentId: "a", at: 1 }] }),
  });
  const f = await fixture(t, { globals: { localStorage: storage } });
  f.drawIcon();
  assert.equal(f.openEvents().length, 0, "a choice stored for another workspace does not apply here");
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  assert.deepEqual(choiceKeys(storage).sort(), ["elsewhere/a", "w/a"]);
});

test("a reload keeps other conversations out of the dock", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, initialCard: false });
  reloaded.show("b");
  reloaded.publish("b", reloaded.at);
  await settle();
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 0, "another conversation has not opted in");
  reloaded.show("a");
  reloaded.publish("a", reloaded.at);
  await settle();
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 1, "the conversation that opted in docks again");
});

test("a reload docks the card that was open once per load", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage } });
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 1, "the unanswered card open at the reload docks again");
  const opened = reloaded.tab.id;
  reloaded.closePanel();
  await settle();
  reloaded.h.unmount();
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 1, "the same card docks only once on this load");
  assert.equal(reloaded.calls.filter(([operation]) => operation === "close").at(-1)?.[1], opened);
});

test("the dock Undock control forgets the choice and returns the draft to the pill", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage } });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.byId(f.drawPanel(), "option-row-B").props.onPress();
  const panel = f.drawPanel();
  const undock = f.byId(panel, "answer-dock-undock");
  assert.ok(undock, "the dock panel offers its own Undock control");
  assert.equal(undock.props.accessibilityRole, "button");
  assert.equal(typeof undock.props.onPress, "function");
  undock.props.onPress();
  assert.equal(f.tab, undefined, "undocking closes the dock tab");
  assert.equal(f.session.getOptionSessionAt("a", f.at).choices[0], "B", "the draft is kept");
  assert.deepEqual(choiceKeys(storage), [], "undocking forgets the choice");
  await settle();
  assert.ok(f.byId(f.drawPopover(), "option-card"), "the card returns to the composer pill");
  f.h.unmount();
  f.publish("a", f.at + 1);
  await settle();
  f.drawIcon();
  assert.equal(f.openEvents().length, 1, "the next card does not dock after the choice was forgotten");

  const reloaded = await fixture(t, { globals: { localStorage: storage } });
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 0, "the forgotten choice stays forgotten after a reload");
});

test("docking again after a cancel remembers the conversation again", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage } });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.byId(f.drawPanel(), "answer-dock-undock").props.onPress();
  await settle();
  f.h.unmount();
  f.publish("a", f.at + 1);
  await settle();
  f.drawIcon();
  assert.equal(f.openEvents().length, 1, "the cancelled conversation does not dock a newer card");
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  assert.equal(f.openEvents().length, 2, "pressing Dock opts in again");
  assert.deepEqual(choiceKeys(storage), ["w/a"]);
  const reloaded = await fixture(t, { globals: { localStorage: storage } });
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 1, "the new choice survives a reload");
});

test("sending the answer closes the dock without forgetting the choice", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage } });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  for (const [index, letter] of ["B", "A", "B"].entries()) {
    f.byId(f.drawPanel(), `option-question-${index}`).props.onPress();
    f.byId(f.drawPanel(), `option-row-${letter}`).props.onPress();
  }
  f.byId(f.drawPanel(), "option-send").props.onPress();
  f.byId(f.drawPanel(), "option-hold-send").props.onPress();
  await settle();
  assert.equal(f.sent.length, 1);
  assert.equal(f.tab, undefined, "sending closes the dock");
  assert.deepEqual(choiceKeys(storage), ["w/a"], "sending does not forget the choice");
  const reloaded = await fixture(t, { globals: { localStorage: storage } });
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 1, "the next card after a reload docks again");
});

test("a narrow layout keeps the remembered choice for the next wide card", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const narrow = await fixture(t, { globals: { localStorage: storage } });
  assert.ok(narrow.byId(narrow.drawPopover(true), "option-card"));
  narrow.drawIcon(true);
  assert.equal(narrow.openEvents().length, 0, "a narrow layout keeps the sheet");
  assert.deepEqual(choiceKeys(storage), ["w/a"], "a narrow layout does not clear the choice");
  narrow.drawIcon(false);
  assert.equal(narrow.openEvents().length, 0, "widening does not move a card first offered in the sheet");
  narrow.h.unmount();
  narrow.publish("a", narrow.at + 1);
  await settle();
  narrow.drawIcon(false);
  assert.equal(narrow.openEvents().length, 1, "the next wide card docks");
});

test("switching conversations does not forget the dock choice", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage } });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.show("b");
  f.publish("b", f.at + 1);
  await settle();
  assert.equal(f.tab, undefined, "the dock does not stay beside another conversation");
  assert.deepEqual(choiceKeys(storage), ["w/a"], "switching conversations does not forget the choice");
  f.h.unmount();
  f.show("a");
  await settle();
  f.publish("a", f.at + 2);
  await settle();
  f.drawIcon();
  assert.equal(f.openEvents().length, 2, "the next card in the original conversation docks again");
});

test("switching tabs does not forget the dock choice", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage } });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.setChatActive(false);
  await settle();
  assert.equal(f.tab, undefined, "the dock closes when its conversation tab is not in front");
  assert.deepEqual(choiceKeys(storage), ["w/a"], "switching tabs does not forget the choice");
  f.setChatActive(true);
  f.h.unmount();
  f.publish("a", f.at + 1);
  await settle();
  f.drawIcon();
  assert.equal(f.openEvents().length, 2, "the next card docks when the conversation tab is back");
});

test("a tab closed by the host does not forget the dock choice", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage } });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.closePanel();
  await settle();
  assert.equal(f.tab, undefined);
  assert.deepEqual(choiceKeys(storage), ["w/a"], "a host close is not a cancel");
  const reloaded = await fixture(t, { globals: { localStorage: storage } });
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 1, "the next card after a reload docks again");
});

test("a corrupt stored dock record is treated as no remembered choice", async t => {
  const storage = memoryStorage({ [DOCK_STORAGE_KEY]: "{broken" });
  const f = await fixture(t, { globals: { localStorage: storage } });
  f.drawIcon();
  assert.equal(f.openEvents().length, 0, "a corrupt record does not dock the first card");
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  assert.equal(f.openEvents().length, 1, "docking still works");
  assert.deepEqual(choiceKeys(storage), ["w/a"], "a new choice replaces the corrupt record");

  const wrongShape = memoryStorage({ [DOCK_STORAGE_KEY]: JSON.stringify({ version: 1, choices: "nope" }) });
  const second = await fixture(t, { globals: { localStorage: wrongShape } });
  second.drawIcon();
  assert.equal(second.openEvents().length, 0, "a malformed record is ignored");
});

test("unreadable browser storage keeps the in-page dock working without errors", async t => {
  const writes = [];
  const throwingGet = {
    getItem() { throw new Error("storage blocked"); },
    setItem(key, value) { writes.push([key, value]); },
  };
  const f = await fixture(t, { globals: { localStorage: throwingGet } });
  f.drawIcon();
  assert.equal(f.openEvents().length, 0, "a failed read means nothing is remembered");
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  assert.equal(f.openEvents().length, 1, "docking still opens the panel");
  assert.equal(writes.some(([key, value]) => key === DOCK_STORAGE_KEY && JSON.parse(value).choices.some(choice => choice.workspaceId === "w" && choice.agentId === "a")), true,
    "docking still writes the choice");
});

test("a failing storage write keeps this page working and forgets the choice on reload", async t => {
  const attemptedWrites = [];
  const setItemThrows = {
    getItem() { return null; },
    setItem(key) { attemptedWrites.push(key); throw new Error("quota exceeded"); },
  };
  const f = await fixture(t, { globals: { localStorage: setItemThrows } });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  assert.equal(f.openEvents().length, 1);
  assert.ok(attemptedWrites.includes(DOCK_STORAGE_KEY), "docking tries to store the choice");
  f.h.unmount();
  f.publish("a", f.at + 1);
  await settle();
  f.drawIcon();
  assert.equal(f.openEvents().length, 2, "the page keeps its in-memory choice");

  const reloaded = await fixture(t, { globals: { localStorage: setItemThrows } });
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 0, "nothing was stored for the next load");
});

test("a browser without usable storage still opens the dock", async t => {
  let reads = 0;
  const globals = {};
  Object.defineProperty(globals, "localStorage", { get() { reads += 1; throw new Error("disabled"); } });
  const f = await fixture(t, { globals });
  f.drawIcon();
  assert.ok(reads > 0, "the dock checks the browser storage before deciding");
  assert.equal(f.openEvents().length, 0);
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  assert.equal(f.openEvents().length, 1);
});

test("the stored dock choices keep at most two hundred conversations", async t => {
  const choices = Array.from({ length: 200 }, (_, index) => ({ workspaceId: "w", agentId: `old-${index}`, at: 1000 + index }));
  const storage = memoryStorage({ [DOCK_STORAGE_KEY]: JSON.stringify({ version: 1, choices }) });
  const f = await fixture(t, { globals: { localStorage: storage } });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  const kept = choiceKeys(storage);
  assert.equal(kept.length, 200);
  assert.ok(kept.includes("w/a"));
  assert.ok(!kept.includes("w/old-0"), "the least recently used conversation is dropped");
  assert.ok(kept.includes("w/old-199"));

  const oversized = Array.from({ length: 201 }, (_, index) => ({ workspaceId: "w", agentId: `old-${index}`, at: 1000 + index }));
  const trimmedStorage = memoryStorage({ [DOCK_STORAGE_KEY]: JSON.stringify({ version: 1, choices: oversized }) });
  const second = await fixture(t, { globals: { localStorage: trimmedStorage } });
  second.byId(second.drawPopover(), "option-dock").props.onPress();
  const trimmed = choiceKeys(trimmedStorage);
  assert.equal(trimmed.length, 200);
  assert.ok(!trimmed.includes("w/old-0") && !trimmed.includes("w/old-1"), "an oversized record is trimmed on load and write");
  assert.ok(trimmed.includes("w/old-200") && trimmed.includes("w/a"));
});

test("using a stored dock choice refreshes its place before the oldest is dropped", async t => {
  const choices = [
    { workspaceId: "w", agentId: "a", at: 1000 },
    ...Array.from({ length: 199 }, (_, index) => ({ workspaceId: "w", agentId: `old-${index}`, at: 1001 + index })),
  ];
  const storage = memoryStorage({ [DOCK_STORAGE_KEY]: JSON.stringify({ version: 1, choices }) });
  const f = await fixture(t, { globals: { localStorage: storage } });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  await settle();
  f.show("b");
  f.publish("b", f.at + 1);
  await settle();
  f.drawPopover();
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  const kept = choiceKeys(storage);
  assert.equal(kept.length, 200);
  assert.ok(kept.includes("w/a"), "the recently used conversation stays");
  assert.ok(kept.includes("w/b"));
  assert.ok(!kept.includes("w/old-0"), "the least recently used other conversation is dropped");
});

test("a restored answer tab stays when its conversation remembers the dock", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage } });
  const restored = reloaded.restoreTab();
  reloaded.drawPanel();
  const tree = reloaded.drawPanel();
  assert.equal(reloaded.tab.id, restored.tabId, "the restored tab is kept instead of opening another");
  assert.equal(reloaded.dockTabs().length, 1, "no duplicate answer tab is opened");
  assert.ok(reloaded.byId(tree, "option-card"), "the restored panel shows the current card");
  assert.equal(reloaded.calls.filter(([operation]) => operation === "close").length, 0, "a remembered restored tab is not closed");
  assert.equal(reloaded.openEvents().length, 2, "the restored tab is opened once and then reused");
});

test("a restored answer tab waits for its card before deciding to keep it", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, initialCard: false });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const restored = reloaded.restoreTab();
  assert.equal(reloaded.drawPanel(), null);
  t.mock.timers.tick(1000);
  assert.equal(reloaded.tab?.id, restored.tabId, "the restored tab is not closed before its card is known");
  assert.equal(reloaded.calls.filter(([operation]) => operation === "close").length, 0);
  reloaded.publish("a", reloaded.at);
  await settle();
  reloaded.drawPanel();
  const tree = reloaded.drawPanel();
  assert.equal(reloaded.tab.id, restored.tabId, "the restored tab is kept for its card");
  assert.equal(reloaded.dockTabs().length, 1);
  assert.ok(reloaded.byId(tree, "option-card"));
});

test("a restored answer tab without a remembered choice closes at once without waiting for its card", async t => {
  const storage = memoryStorage();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, initialCard: false });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const restored = reloaded.restoreTab();
  assert.equal(reloaded.drawPanel(), null);
  assert.equal(reloaded.tab, undefined, "the unremembered restored tab closes before any card arrives");
  assert.deepEqual(reloaded.calls.filter(([operation]) => operation === "close").at(-1), ["close", restored.tabId]);
});

test("a remembered restored answer tab waits three seconds for its card, then closes and the later card docks once", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, initialCard: false });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const restored = reloaded.restoreTab();
  reloaded.drawPanel();
  for (let index = 0; index < 11; index++) t.mock.timers.tick(250);
  assert.equal(reloaded.tab?.id, restored.tabId, "the restored tab waits for its card within three seconds");
  t.mock.timers.tick(250);
  assert.equal(reloaded.tab, undefined, "the restored tab closes at three seconds without its card");
  assert.deepEqual(reloaded.calls.filter(([operation]) => operation === "close").at(-1), ["close", restored.tabId]);
  assert.equal(reloaded.dockTabs().length, 0);
  reloaded.publish("a", 2000);
  await settle();
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 2, "the later card docks once more");
  assert.equal(reloaded.dockTabs().length, 1, "the later card leaves a single answer tab");
  assert.notEqual(reloaded.tab.id, restored.tabId);
});

test("a remembered restored answer tab keeps the ten second layout retry while the layout is not ready", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, coldStart: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const restored = reloaded.restoreTab();
  reloaded.drawPanel();
  for (let index = 0; index < 20; index++) t.mock.timers.tick(250);
  assert.equal(reloaded.tab?.id, restored.tabId, "the layout retry window outlasts the three second card wait");
  reloaded.makeLayoutReady();
  reloaded.hydrateLayout();
  t.mock.timers.tick(1000);
  const tree = reloaded.drawPanel();
  assert.equal(reloaded.tab.id, restored.tabId, "the restored tab is adopted once the layout is ready");
  assert.equal(reloaded.dockTabs().length, 1);
  assert.equal(reloaded.calls.filter(([operation]) => operation === "close").length, 0);
  assert.ok(reloaded.byId(tree, "option-card"));
});

test("a host without a layout API keeps the remembered choice for the next supported card", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const unavailable = await fixture(t, { globals: { localStorage: storage }, layoutThrows: true });
  assert.ok(unavailable.byId(unavailable.drawPopover(), "option-card"));
  unavailable.drawIcon();
  assert.equal(unavailable.openEvents().length, 0, "without a layout the card stays in the popover");
  assert.deepEqual(choiceKeys(storage), ["w/a"], "the unavailable layout does not clear the choice");
  unavailable.makeLayoutReady();
  unavailable.h.unmount();
  unavailable.publish("a", unavailable.at + 1);
  await settle();
  unavailable.drawIcon();
  assert.equal(unavailable.openEvents().length, 1, "the next card docks once the layout is available");
});

test("the dock Undock control is translated in every language", async t => {
  const expected = { en: "Undock", "zh-CN": "取消停靠", ja: "右側の固定を解除" };
  for (const [locale, label] of Object.entries(expected)) {
    const f = await fixture(t, { locale });
    f.byId(f.drawPopover(), "option-dock").props.onPress();
    const undock = f.byId(f.drawPanel(), "answer-dock-undock");
    assert.ok(undock, locale);
    assert.equal(f.h.text(undock), label, locale);
    assert.equal(undock.props.accessibilityLabel, label, locale);
  }
});

test("the Undock control stays a small right-aligned link with the card's focus ring", async t => {
  const f = await fixture(t);
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  const panel = f.drawPanel();
  const row = f.h.nodes(panel, node => node.type === "View" && node.props.style?.flexDirection === "row")[0];
  assert.ok(row, "the control sits in its own row");
  assert.equal(row.props.style.justifyContent, "flex-end");
  let undock = f.byId(panel, "answer-dock-undock");
  assert.equal(undock.props.style.minHeight, 28, "the Undock row does not take a 44 px touch target from the card");
  assert.equal(undock.props.style.outlineStyle, "none");
  assert.equal(undock.props.children.props.style.fontSize, f.h.tokens.fs(13), "the label keeps its font size");
  undock.props.onFocus();
  undock = f.byId(f.drawPanel(), "answer-dock-undock");
  assert.equal(undock.props.style.outlineStyle, "solid");
  assert.equal(undock.props.style.outlineWidth, 2);
  assert.equal(undock.props.style.outlineOffset, -2);
  assert.equal(undock.props.style.outlineColor, f.h.tokens.accent);
  undock.props.onBlur();
  undock = f.byId(f.drawPanel(), "answer-dock-undock");
  assert.equal(undock.props.style.outlineStyle, "none");
});

test("opening the dock focuses the recommended option, not the Undock control", async t => {
  const document = { activeElement: null };
  const f = await fixture(t, { globals: { document }, reply: `${reply}\n\nRecommended: 1B` });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const probe = dockFocusProbe(f, document);
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  const undock = f.byId(f.drawPanel(), "answer-dock-undock");
  assert.ok(undock);
  assert.equal(undock.props.autoFocus, undefined, "the Undock control does not ask for focus");
  probe.draw();
  t.mock.timers.tick(0);
  assert.deepEqual(probe.focused, [[f.tab.id, "option-row-B", { preventScroll: true }]]);
});

test("pressing Undock returns focus to the answer button above the message box", async t => {
  const focused = [];
  const pillButton = { tagName: "BUTTON", tabIndex: 0, focus(options) { focused.push(options); } };
  const f = await fixture(t);
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.byId(f.drawPanel(), "answer-dock-undock").props.onPress();
  await settle();
  assert.ok(f.button(), "the answer button is back above the message box");
  const tree = f.drawIcon();
  const anchor = f.h.nodes(tree, node => typeof node.props.ref === "function")[0];
  assert.ok(anchor, "the answer button icon carries the DOM anchor for its button");
  anchor.props.ref({ closest: selector => selector.includes("button") ? pillButton : null });
  anchor.props.ref({ closest: () => pillButton });
  assert.deepEqual(focused, [{ preventScroll: true }]);
});

test("two windows follow the latest stored dock choice without touching an open panel", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  const second = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  assert.deepEqual(choiceKeys(storage), ["w/a"]);
  second.h.unmount();
  second.publish("a", second.at + 1);
  await settle();
  second.drawIcon();
  assert.equal(second.openEvents().length, 1, "a window loaded earlier follows the latest stored choice");
  const secondTab = second.tab.id;
  const secondCloses = second.calls.filter(([operation]) => operation === "close").length;
  first.h.unmount();
  first.byId(first.drawPanel(), "answer-dock-undock").props.onPress();
  assert.deepEqual(choiceKeys(storage), [], "the other window forgot the choice");
  assert.equal(second.tab.id, secondTab, "the open panel in the other window is left alone");
  assert.equal(second.calls.filter(([operation]) => operation === "close").length, secondCloses);

  second.h.unmount();
  second.publish("a", second.at + 2);
  await settle();
  second.drawIcon();
  assert.equal(second.openEvents().length, 1, "the next card follows the latest stored choice");
  assert.equal(second.tab, undefined);
});

test("an automatic dock leaves another conversation on the other side alone", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, otherAgent: "b" });
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 0, "the card does not open over another conversation");
  assert.equal(reloaded.tab, undefined);
  assert.deepEqual(choiceKeys(storage), ["w/a"], "the remembered choice stays");
  assert.equal(reloaded.layoutState().panes.find(pane => pane.id === "other").activeTabId, "chat-other");
  assert.ok(reloaded.byId(reloaded.drawPopover(), "option-card"), "the card stays above the composer");
  const dock = reloaded.byId(reloaded.drawPopover(), "option-dock");
  assert.ok(dock, "the dock control is still offered");
  dock.props.onPress();
  assert.equal(reloaded.openEvents().length, 1, "a manual Dock press still opens");
  assert.equal(reloaded.tab.paneId, "other");
  assert.deepEqual(choiceKeys(storage), ["w/a"]);
});

test("a skipped automatic dock is judged again with the next card", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, otherAgent: "b" });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  reloaded.drawIcon();
  t.mock.timers.tick(10_000);
  assert.equal(reloaded.openEvents().length, 0, "the blocked card is not retried while the conversation stays");
  reloaded.publish("a", reloaded.at + 1);
  await settle();
  reloaded.h.unmount();
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 0, "the next card is still blocked by the other conversation");
  reloaded.setOtherAgent(null);
  t.mock.timers.tick(10_000);
  assert.equal(reloaded.openEvents().length, 0, "the blocked card does not open when the other pane empties");
  reloaded.h.unmount();
  reloaded.publish("a", reloaded.at + 2);
  await settle();
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 1, "the next card docks when the other pane is not a conversation");
  assert.equal(reloaded.tab.paneId, "side", "a blank other pane is not overwritten");
});

test("an automatic dock still opens beside a blank other pane", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, chatPaneId: "side" });
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 1, "a blank other pane does not stop the automatic dock");
  assert.deepEqual(reloaded.calls.at(-1), ["open", { panelId: reloaded.panel.id, params: { agentId: "a" } }, { placement: { type: "pane", paneId: "main" } }]);
  assert.equal(reloaded.tab.paneId, "main");
  assert.equal(reloaded.dockTabs().length, 1);
});

test("a restored answer tab closes instead of covering another conversation", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, otherAgent: "b" });
  const restored = reloaded.restoreTab();
  reloaded.drawPanel();
  assert.equal(reloaded.tab, undefined, "the restored tab closes instead of covering the other conversation");
  assert.deepEqual(reloaded.calls.filter(([operation]) => operation === "close").at(-1), ["close", restored.tabId]);
  assert.equal(reloaded.dockTabs().length, 0);
  assert.equal(reloaded.openEvents().length, 1, "no panel opens over the other conversation");
  assert.equal(reloaded.layoutState().panes.find(pane => pane.id === "other").activeTabId, "chat-other");
});

test("an automatic dock retries once the layout recovers and opens a single tab", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, layoutThrows: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 0, "the layout is not ready yet");
  t.mock.timers.tick(500);
  assert.equal(reloaded.openEvents().length, 0);
  reloaded.makeLayoutReady();
  t.mock.timers.tick(250);
  assert.equal(reloaded.openEvents().length, 1, "the card docks after the layout appears");
  assert.equal(reloaded.dockTabs().length, 1);
  assert.ok(reloaded.byId(reloaded.drawPanel(), "option-card"));
  t.mock.timers.tick(10_000);
  assert.equal(reloaded.openEvents().length, 1, "a successful dock does not keep retrying");
  assert.equal(reloaded.dockTabs().length, 1);
});

test("an automatic dock retries once the chat pane appears", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, coldStart: true });
  reloaded.makeLayoutReady();
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 0, "the chat pane is not in the layout yet");
  reloaded.hydrateLayout();
  t.mock.timers.tick(250);
  assert.equal(reloaded.openEvents().length, 1, "the card docks when the chat pane appears");
  assert.equal(reloaded.dockTabs().length, 1);
});

test("an automatic dock stops retrying after ten seconds of layout failures", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, layoutThrows: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  reloaded.drawIcon();
  assert.equal(reloaded.layoutLookups(), 1);
  for (let index = 0; index < 40; index++) t.mock.timers.tick(250);
  const attempts = reloaded.layoutLookups();
  assert.ok(attempts > 1, "a failed automatic dock is retried while the layout is unavailable");
  t.mock.timers.tick(1_000);
  assert.equal(reloaded.layoutLookups(), attempts, "no further attempts after the retry window");
  reloaded.makeLayoutReady();
  t.mock.timers.tick(250);
  assert.equal(reloaded.layoutLookups(), attempts, "a late layout does not restart the stopped retry");
  assert.equal(reloaded.openEvents().length, 0);
});

test("pressing Undock can return focus to an enclosing button when closest misses", async t => {
  const focused = [];
  const button = { tagName: "BUTTON", getAttribute: () => null, querySelector: () => null, focus(options) { focused.push(options); } };
  const f = await fixture(t);
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  f.byId(f.drawPanel(), "answer-dock-undock").props.onPress();
  await settle();
  const tree = f.drawIcon();
  const anchor = f.h.nodes(tree, node => typeof node.props.ref === "function")[0];
  anchor.props.ref({ closest: () => null, tagName: "DIV", getAttribute: () => null, parentElement: button });
  assert.deepEqual(focused, [{ preventScroll: true }]);
});

for (const [label, shape] of [
  ["an input", { tagName: "INPUT" }],
  ["a textarea", { tagName: "TEXTAREA" }],
  ["a textbox role element", { tagName: "DIV", role: "textbox" }],
  ["a contenteditable element", { tagName: "DIV", contenteditable: "true" }],
  ["a wrapper around an editable field", { tagName: "DIV", wrapsEditable: true }],
]) {
  test(`returning focus never selects ${label} in the ancestor walk`, async t => {
    const focused = [];
    const candidate = {
      tagName: shape.tagName, tabIndex: 0,
      getAttribute(name) {
        if (name === "role") return shape.role ?? null;
        if (name === "contenteditable") return shape.contenteditable ?? null;
        return null;
      },
      querySelector: selector => shape.wrapsEditable && (selector.includes("textarea") || selector.includes("textbox")) ? {} : null,
      focus(options) { focused.push(options); },
    };
    const f = await fixture(t);
    f.byId(f.drawPopover(), "option-dock").props.onPress();
    f.byId(f.drawPanel(), "answer-dock-undock").props.onPress();
    await settle();
    const tree = f.drawIcon();
    const anchor = f.h.nodes(tree, node => typeof node.props.ref === "function")[0];
    anchor.props.ref({ closest: () => null, tagName: "DIV", getAttribute: () => null, parentElement: candidate });
    assert.deepEqual(focused, []);
  });
}

test("a reload without split support opens and closes one tab and never retries", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, noSplits: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  reloaded.drawIcon();
  const closeCalls = () => reloaded.calls.filter(([operation]) => operation === "close");
  assert.equal(reloaded.openEvents().length, 1, "the rejected automatic open happens once");
  assert.equal(closeCalls().length, 1);
  assert.equal(reloaded.tab, undefined);
  assert.deepEqual(choiceKeys(storage), ["w/a"], "the remembered choice stays");
  t.mock.timers.tick(10_000);
  assert.equal(reloaded.openEvents().length, 1, "the rejected placement does not retry");
  assert.equal(closeCalls().length, 1);
  reloaded.allowSplits();
  reloaded.h.unmount();
  reloaded.drawIcon();
  t.mock.timers.tick(1_000);
  assert.equal(reloaded.openEvents().length, 1, "a later empty split does not reopen the skipped card");
  assert.equal(reloaded.tab, undefined);
  assert.equal(reloaded.dockTabs().length, 0);
});

test("a manual dock without a split keeps the popover failure without retrying", async t => {
  const storage = memoryStorage();
  const f = await fixture(t, { globals: { localStorage: storage }, noSplits: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  f.byId(f.drawPopover(), "option-dock").props.onPress();
  assert.equal(f.openEvents().length, 1);
  assert.equal(f.calls.filter(([operation]) => operation === "close").length, 1);
  assert.equal(f.tab, undefined);
  assert.deepEqual(choiceKeys(storage), [], "a rejected manual dock does not remember");
  assert.equal(f.calls.some(([operation]) => operation === "popover-close"), false);
  const kept = f.drawPopover();
  assert.ok(f.byId(kept, "option-card"));
  assert.equal(f.byId(kept, "option-dock"), undefined, "the rejected placement is not offered again");
  t.mock.timers.tick(10_000);
  assert.equal(f.openEvents().length, 1, "a manual rejection does not retry");
});

test("an automatic dock that throws after opening tries once and closes its tab", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, throwAfterOpen: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  reloaded.drawIcon();
  assert.equal(reloaded.openEvents().length, 1);
  assert.equal(reloaded.calls.filter(([operation]) => operation === "close").length, 1);
  assert.equal(reloaded.tab, undefined);
  assert.equal(reloaded.dockTabs().length, 0);
  assert.deepEqual(choiceKeys(storage), ["w/a"], "a failed automatic open does not clear the choice");
  t.mock.timers.tick(10_000);
  assert.equal(reloaded.openEvents().length, 1, "the failed attempt is not retried");
  reloaded.agents.a.status = "ready";
  reloaded.h.unmount();
  reloaded.drawIcon();
  t.mock.timers.tick(1_000);
  assert.equal(reloaded.openEvents().length, 1, "a later rerender does not retry the failed card");
});

test("agent status changes do not extend the automatic dock retry window", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, layoutThrows: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  reloaded.drawIcon();
  for (let step = 0; step < 4; step++) {
    t.mock.timers.tick(1_000);
    reloaded.agents.a.status = step % 2 === 0 ? "ready" : "idle";
    reloaded.drawIcon();
  }
  t.mock.timers.tick(6_000);
  const attempts = reloaded.layoutLookups();
  assert.ok(attempts > 4, "the failed dock is retried while the window is open");
  t.mock.timers.tick(2_000);
  assert.equal(reloaded.layoutLookups(), attempts, "retries stop ten seconds after the first attempt");
  reloaded.agents.a.status = "ready";
  reloaded.drawIcon();
  reloaded.makeLayoutReady();
  t.mock.timers.tick(250);
  assert.equal(reloaded.layoutLookups(), attempts, "a status change and a late layout do not restart the window");
  assert.equal(reloaded.openEvents().length, 0);
});

test("clearing the stored choice while an automatic dock retries stops it without writing back", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, layoutThrows: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  reloaded.drawIcon();
  assert.equal(reloaded.layoutLookups(), 1);
  storage.removeItem(DOCK_STORAGE_KEY);
  reloaded.makeLayoutReady();
  t.mock.timers.tick(250);
  assert.equal(reloaded.openEvents().length, 0, "a cleared choice is not opened again");
  assert.equal(storage.getItem(DOCK_STORAGE_KEY), null, "the cleared choice is not written back");
  assert.equal(reloaded.tab, undefined);
  t.mock.timers.tick(10_000);
  assert.equal(reloaded.openEvents().length, 0);
  assert.equal(storage.getItem(DOCK_STORAGE_KEY), null);
});

test("a new card gets its own automatic dock retry window", async t => {
  const storage = memoryStorage();
  const first = await fixture(t, { globals: { localStorage: storage } });
  first.byId(first.drawPopover(), "option-dock").props.onPress();
  const reloaded = await fixture(t, { globals: { localStorage: storage }, layoutThrows: true });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  reloaded.drawIcon();
  t.mock.timers.tick(9_000);
  assert.ok(reloaded.layoutLookups() > 1, "the first card keeps retrying within its window");
  reloaded.publish("a", reloaded.at + 1);
  await settle();
  reloaded.h.unmount();
  reloaded.drawIcon();
  const afterNewCard = reloaded.layoutLookups();
  t.mock.timers.tick(2_500);
  assert.ok(reloaded.layoutLookups() > afterNewCard, "the new card's window starts again");
  reloaded.makeLayoutReady();
  t.mock.timers.tick(250);
  assert.equal(reloaded.openEvents().length, 1, "the new card docks once the layout is ready");
  assert.equal(reloaded.dockTabs().length, 1);
});
