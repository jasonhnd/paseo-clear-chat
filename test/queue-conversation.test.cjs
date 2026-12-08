const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const NOW = Date.UTC(2026, 0, 4, 12);
const FIRST = NOW - 600_000;
const SECOND = NOW - 120_000;
const reply = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";
const otherReply = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: B";
const row = (agentId, title, askedAt) => ({ agentId, title, askedAt, questionCount: 1, firstQuestionTitle: "Which plan?" });
const amber = row("amber", "Amber conversation", FIRST);
const blue = row("blue", "Blue conversation", SECOND);
const entry = (at, text) => ({ timestamp: new Date(at).toISOString(), item: { type: "assistant_message", text } });
const page = (id, entries) => ({ agentId: id, agent: { id, status: "idle", lastUserMessageAt: null }, entries });
const turn = () => new Promise(setImmediate);
const titles = { amber: "Amber conversation", blue: "Blue conversation" };

function agentChatStub() {
  return props => ({ type: "Host.AgentChat", props });
}

/** The nearest node whose direct children include the given testID. */
function parentOf(h, root, childTestID) {
  return h.nodes(root, node => {
    const children = Array.isArray(node.props?.children) ? node.props.children : [node.props?.children];
    return children.some(child => child && typeof child === "object" && child.props?.testID === childTestID);
  })[0];
}

function fixture(t, options = {}) {
  const rows = options.rows ?? [blue, amber];
  const pages = new Map([
    ["amber", page("amber", [entry(FIRST, options.amberReply ?? reply)])],
    ["blue", page("blue", [entry(SECOND, options.blueReply ?? reply)])],
  ]);
  const agents = {
    ref(ref) {
      const id = ref.id;
      return {
        id,
        timeline: { async refetch() { return pages.get(id); } },
        current: () => null,
        subscribe() { return () => {}; },
        async send() {},
      };
    },
  };
  const width = options.width ?? 1440;
  const h = createToolHarness("web", {
    locale: "en",
    width,
    height: options.height ?? 900,
    agents: options.agents,
    actionsHost: options.actionsHost,
    paseo: { agents },
    ui: options.ui === undefined ? { AgentChat: agentChatStub() } : options.ui,
    historyRpc: {
      async unanswered() {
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
  const props = {
    theme: { colors: {} },
    layout: { compact: width < 600, platform: "web" },
    host: { id: "host" },
    params: {},
  };
  const draw = () => h.draw({ type: Screen, props });
  async function settle() {
    for (let i = 0; i < 5; i++) { draw(); await turn(); }
    return draw();
  }
  const all = (id, root = draw()) => h.nodes(root, node => node.props.testID === id);
  const one = (id, root) => all(id, root)[0];
  const activeRow = (root = draw()) => all("answer-queue-row", root).find(node => node.props.accessibilityState?.selected);
  const activeAgentId = (root = draw()) => {
    // The list can be collapsed on a narrow layout, so read the open card's own header.
    const card = one("answer-queue-active", root);
    assert.ok(card, "a card is open");
    const header = h.nodes(card, node => node.props.accessibilityRole === "header")[0];
    assert.ok(header, "the open card names its conversation");
    const title = h.text(header);
    return Object.keys(titles).find(id => titles[id] === title);
  };
  const press = id => {
    const node = one(id);
    assert.ok(node, id);
    assert.equal(Boolean(node.props.disabled), false, id);
    node.props.onPress();
  };
  const key = (value, overrides = {}) => {
    let prevented = false;
    one("answer-queue").props.onKeyDown({
      key: value, nativeEvent: {}, target: { closest: () => null }, currentTarget: {},
      preventDefault() { prevented = true; }, stopPropagation() {}, ...overrides,
    });
    return prevented;
  };
  return { h, session, draw, settle, all, one, activeRow, activeAgentId, press, key };
}

test("a 1440 wide queue shows the current conversation without a composer", async t => {
  const q = fixture(t, { width: 1440 });
  const tree = await q.settle();
  const panel = q.one("answer-queue-conversation", tree);
  assert.ok(panel, "the wide layout puts the conversation beside the queue");
  const chat = q.one("answer-queue-agent-chat", tree);
  assert.ok(chat, "the panel mounts the host's conversation");
  assert.equal(chat.props.agentId, q.activeAgentId(tree));
  assert.equal(chat.props.composer, false, "the panel never offers a second composer");
  assert.equal(q.all("answer-queue-conversation-sheet", tree).length, 0, "no sheet on a wide layout");
});

test("the conversation follows the card and remounts when identity changes", async t => {
  const q = fixture(t, { width: 1440 });
  const first = await q.settle();
  const before = q.one("answer-queue-agent-chat", first);
  const beforeAgent = q.activeAgentId(first);
  assert.equal(before.props.agentId, beforeAgent);
  const other = q.all("answer-queue-row", first).find(node => node.props.accessibilityState?.selected !== true);
  other.props.onPress();
  const next = await q.settle();
  const after = q.one("answer-queue-agent-chat", next);
  const afterAgent = q.activeAgentId(next);
  assert.notEqual(afterAgent, beforeAgent);
  assert.equal(after.props.agentId, afterAgent);
  assert.equal(q.all("answer-queue-agent-chat", next).length, 1, "the old panel is unmounted, not kept hidden");
  const expected = JSON.stringify([afterAgent, afterAgent === "amber" ? FIRST : SECOND, undefined]);
  assert.equal(after.props.key, expected, "the key names the card, not just the agent");
});

test("a same-agent card with a new reply text gets a new panel key", async t => {
  const h = createToolHarness("web", { locale: "en", ui: { AgentChat: agentChatStub() } });
  t.after(() => { h.unmount(); h.dispose(); });
  const Panel = h.load("client/components/queue-conversation.tsx").QueueConversation;
  const props = { hostId: "host", agentId: "amber", tokens: h.tokens };
  const first = h.draw({ type: Panel, props: { ...props, conversationKey: JSON.stringify(["amber", FIRST, reply]) } });
  const one = h.nodes(first, node => node.props.testID === "answer-queue-agent-chat")[0];
  assert.equal(one.props.key, JSON.stringify(["amber", FIRST, reply]));
  const second = h.draw({ type: Panel, props: { ...props, conversationKey: JSON.stringify(["amber", FIRST, otherReply]) } });
  const chat = h.nodes(second, node => node.props.testID === "answer-queue-agent-chat");
  assert.equal(chat.length, 1);
  assert.equal(chat[0].props.key, JSON.stringify(["amber", FIRST, otherReply]));
  assert.equal(chat[0].props.composer, false);
});

test("a 390 wide queue keeps one column and opens the conversation as a sheet", async t => {
  const q = fixture(t, { width: 390 });
  let tree = await q.settle();
  assert.equal(q.all("answer-queue-conversation", tree).length, 0, "no side panel on a narrow layout");
  const button = q.one("answer-queue-conversation-open", tree);
  assert.ok(button, "the card offers the conversation button");
  const beforeAgent = q.activeAgentId(tree);
  q.press("answer-queue-list-toggle");
  tree = await q.settle();
  const list = q.one("answer-queue-list", tree);
  assert.ok(list, "the list is on screen");
  // A real ScrollView owns its offset; the fixture keeps the same object across draws so a
  // remount or a reset would show up as a changed scrollTop or a scroll call.
  const scroller = {
    scrollTop: 0, calls: [],
    scrollTo(options) { this.calls.push(options.y); this.scrollTop = options.y; },
  };
  assert.equal(typeof list.props.ref, "object", "the list keeps its scroll view ref");
  list.props.ref.current = scroller;
  scroller.scrollTop = 120;
  list.props.onScroll({ nativeEvent: { contentOffset: { y: scroller.scrollTop } } });
  list.props.onLayout({ nativeEvent: { layout: { y: 0, height: 300, width: 390, x: 0 } } });
  button.props.onPress();
  const open = await q.settle();
  const sheet = q.one("answer-queue-conversation-sheet", open);
  assert.ok(sheet, "the button opens the full-screen sheet");
  const chat = q.one("answer-queue-agent-chat", open);
  assert.equal(chat.props.agentId, beforeAgent);
  assert.equal(chat.props.composer, false);
  assert.ok(q.one("answer-queue-list", open), "the queue stays mounted underneath");
  q.press("answer-queue-conversation-hide");
  const closed = await q.settle();
  assert.equal(q.all("answer-queue-conversation-sheet", closed).length, 0);
  assert.equal(q.activeAgentId(closed), beforeAgent, "closing keeps the current card");
  assert.ok(q.one("answer-queue-list", closed), "the list was never unmounted");
  assert.equal(scroller.scrollTop, 120, "the list still sits at the offset it was left at");
  assert.deepEqual(scroller.calls, [], "opening or closing the sheet never scrolls the list");
});

test("a host without action hooks keeps J off the card under the sheet", async t => {
  const q = fixture(t, { width: 390 });
  let tree = await q.settle();
  const before = q.activeAgentId(tree);
  q.press("answer-queue-conversation-open");
  tree = await q.settle();
  assert.ok(q.one("answer-queue-conversation-sheet", tree));
  assert.equal(q.key("j"), false, "the queue does not handle a key while the sheet covers it");
  assert.equal(q.key("a"), false, "a letter key is not handled behind the sheet");
  tree = await q.settle();
  assert.equal(q.activeAgentId(tree), before, "the covered card did not change");
  q.press("answer-queue-conversation-hide");
  tree = await q.settle();
  assert.equal(q.key("j"), true, "closing gives the queue its keys back");
  tree = await q.settle();
  assert.notEqual(q.activeAgentId(tree), before, "one press moves one card");
});

test("the card shortcut declines while the sheet covers the card", async t => {
  const q = fixture(t, { width: 390, actionsHost: true });
  let tree = await q.settle();
  const before = q.activeAgentId(tree);
  const optionState = () => JSON.stringify(q.h.nodes(tree, node =>
    typeof node.props?.testID === "string" && node.props.testID.startsWith("option-row-"))
    .map(node => [node.props.testID, node.props.accessibilityState?.selected]));
  const options = optionState();
  q.press("answer-queue-conversation-open");
  tree = await q.settle();
  assert.equal(q.h.runAction("next-card"), "declined", "the card action declines while the sheet is open");
  assert.equal(q.h.runAction("previous-card"), "declined");
  assert.equal(q.key("j"), false, "the DOM path stays out too");
  tree = await q.settle();
  assert.equal(q.activeAgentId(tree), before, "the covered card did not change");
  assert.equal(optionState(), options, "the covered card's options did not change");
  q.press("answer-queue-conversation-hide");
  tree = await q.settle();
  assert.equal(q.h.runAction("next-card"), "handled", "closing gives the shortcut back");
  tree = await q.settle();
  assert.notEqual(q.activeAgentId(tree), before, "one action moves one card");
});

test("the open sheet takes the keyboard and closing returns it to the opener", async t => {
  const q = fixture(t, { width: 390 });
  let tree = await q.settle();
  const opened = [];
  q.one("answer-queue-conversation-open", tree).props.ref({ focus: options => opened.push(options) });
  q.press("answer-queue-conversation-open");
  tree = await q.settle();
  const focused = [];
  q.one("answer-queue-conversation-sheet", tree).props.ref({ focus: options => focused.push(options) });
  assert.equal(focused.length, 1, "the sheet takes the focus when it mounts");
  q.press("answer-queue-conversation-hide");
  await q.settle();
  assert.equal(opened.length, 1, "closing puts the focus back on the button that opened it");
});

test("a host that exports AgentChat as a wrapped component still gets the pane", async t => {
  const MemoChat = { $$typeof: Symbol.for("react.memo"), type: agentChatStub() };
  const q = fixture(t, { width: 1440, ui: { AgentChat: MemoChat } });
  const tree = await q.settle();
  assert.ok(q.one("answer-queue-conversation", tree), "the export exists, so the pane exists");
  const chat = q.one("answer-queue-agent-chat", tree);
  assert.equal(chat.type, MemoChat, "the host's own component object is rendered");
  assert.equal(chat.props.agentId, q.activeAgentId(tree));
  assert.equal(chat.props.composer, false);
});

test("the one-column queue keeps the card column centred", async t => {
  for (const [label, options, collapse] of [
    ["an old host", { width: 1440, ui: {} }, false],
    ["a wide window with the pane collapsed", { width: 1440 }, true],
    ["a narrow window", { width: 390 }, false],
  ]) {
    const q = fixture(t, options);
    let tree = await q.settle();
    if (collapse) {
      q.press("answer-queue-conversation-toggle");
      tree = await q.settle();
    }
    assert.equal(q.all("answer-queue-conversation", tree).length, 0, `${label}: no pane`);
    const wrapper = parentOf(q.h, tree, "answer-queue-column");
    assert.ok(wrapper, `${label}: the card column sits in the row/column wrapper`);
    assert.equal(wrapper.props.style.flexDirection, "column", `${label}: one column`);
    assert.equal(wrapper.props.style.alignItems, "center", `${label}: the column is centred across the wrapper`);
    assert.equal(wrapper.props.style.justifyContent, "center", `${label}: the column is centred down the wrapper`);
    assert.equal(q.one("answer-queue-column", tree).props.style.maxWidth, 680, `${label}: card width unchanged`);
  }
});

test("an open wide pane lays the queue out as a stretched row", async t => {
  const q = fixture(t, { width: 1440 });
  const tree = await q.settle();
  const wrapper = parentOf(q.h, tree, "answer-queue-column");
  assert.ok(wrapper);
  assert.equal(wrapper.props.style.flexDirection, "row");
  assert.equal(wrapper.props.style.alignItems, "stretch", "both columns fill the height");
  assert.equal(wrapper.props.style.justifyContent, "center");
  assert.ok(q.one("answer-queue-conversation", tree), "the pane is beside the cards");
});

test("a host without AgentChat shows no panel and no button and keeps the queue", async t => {
  for (const width of [1440, 390]) {
    const q = fixture(t, { width, ui: {} });
    const tree = await q.settle();
    assert.ok(q.one("answer-queue", tree), "the queue still renders");
    assert.ok(q.one("answer-queue-active", tree), "its card is still there");
    assert.equal(q.all("answer-queue-conversation", tree).length, 0, `no panel at ${width}`);
    assert.equal(q.all("answer-queue-conversation-open", tree).length, 0, `no button at ${width}`);
    assert.equal(q.all("answer-queue-conversation-toggle", tree).length, 0, `no toggle at ${width}`);
  }
});

test("hiding the wide panel leaves the card column at its old width", async t => {
  const q = fixture(t, { width: 1440 });
  let tree = await q.settle();
  assert.ok(q.one("answer-queue-column", tree));
  assert.equal(q.one("answer-queue-column", tree).props.style.maxWidth, 680);
  q.press("answer-queue-conversation-toggle");
  tree = await q.settle();
  assert.equal(q.all("answer-queue-conversation", tree).length, 0, "the collapsed panel takes no space");
  const column = q.one("answer-queue-column", tree);
  assert.equal(column.props.style.maxWidth, 680, "the cards keep their old maximum width");
});

test("the queue's keys still work outside the panel and stop at its edge", async t => {
  const q = fixture(t, { width: 1440 });
  let tree = await q.settle();
  const before = q.activeAgentId(tree);
  assert.equal(q.key("j"), true, "the letter keys still reach the queue");
  tree = await q.settle();
  const after = q.activeAgentId(tree);
  assert.notEqual(after, before, "J moved to the next card");
  const blocked = q.key("j", {
    target: { closest: selector => selector.includes("answer-queue-conversation") ? { tagName: "DIV" } : null },
  });
  assert.equal(blocked, false, "a key inside the panel is left to the panel");
  tree = await q.settle();
  assert.equal(q.activeAgentId(tree), after, "the queue did not handle that key");
});
