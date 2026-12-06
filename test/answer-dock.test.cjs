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
  let layoutReady = !options.layoutThrows && !options.coldStart;
  let layoutHydrated = !options.coldStart;
  let chatActive = !options.noActiveChat;
  const chatPaneKind = options.chatPaneKind ?? "main";
  const chatPaneId = options.chatPaneId ?? chatPaneKind;
  let serial = 0;
  const notify = () => [...listeners].forEach(listener => listener({ type: "changed" }));
  const layout = {
    workspaceId: "w",
    get() {
      if (!layoutHydrated) return { panes: [], tabs: [], focusedPaneId: null, focusedTabId: null, explorer: { visible: false } };
      const chat = options.subagentChat
        ? { id: "chat", paneId: chatPaneId, panelId: "paseo/subagent", params: { parentAgentId: "p", subagentId: shown } }
        : { id: "chat", paneId: chatPaneId, panelId: "paseo/agent", params: { agentId: shown } };
      const panes = [...new Set(["main", chatPaneId, ...(tab ? [tab.paneId] : [])])].map(id => ({
        id, kind: id === chatPaneId ? chatPaneKind : "main",
        activeTabId: tab?.paneId === id ? tab.id : chatActive && id === chatPaneId ? chat.id : null,
        tabIds: [chat, tab].filter(item => item?.paneId === id).map(item => item.id),
      }));
      const focusedPaneId = focused ? (chatPaneKind === "explorer" ? "main" : chatPaneId) : tab?.paneId ?? null;
      return { panes, tabs: tab ? [chat, tab] : [chat], focusedPaneId,
        focusedTabId: panes.find(pane => pane.id === focusedPaneId)?.activeTabId ?? null,
        explorer: { visible: chatPaneKind === "explorer" } };
    },
    open(target, settings) {
      calls.push(["open", target, settings]);
      if (options.openThrows) throw new Error("Cannot open a panel");
      const paneId = options.noSplits ? "main" : settings?.placement.type === "pane" ? settings.placement.paneId : "side";
      tab = { id: `dock-${++serial}`, paneId, panelId: target.panelId, params: target.params };
      if (options.focusPanel) focused = null;
      notify();
      return { tabId: tab.id, paneId: tab.paneId };
    },
    close(id) {
      calls.push(["close", id]);
      if (options.closeThrows) throw new Error("Cannot close a panel");
      if (tab?.id !== id) return;
      tab = undefined;
      if (!focused) focused = shown;
      notify();
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const h = createToolHarness("web", {
    agents, preferences: { sendHold: true }, locale: options.locale ?? "en",
    globals: options.globals,
    storeRedraw: options.storeRedraw,
    ui: { Icon: props => ({ type: "SDK.Icon", props }) },
    ...(options.noPanel ? {} : { addAgentPanel(value) {
      if (options.registrationThrows) throw new Error("Cannot register an agent panel");
      panel = value;
      return () => { panel = undefined; };
    } }),
    ...(options.noLayout ? {} : { workspaceLayout: workspaceId => {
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
  publish("a");
  await settle();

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
    if (typeof icon === "function") h.draw({ type: icon, props: { ...props(compact), size: 16, color: "#000" } }, "icon");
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
