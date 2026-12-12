const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const NOW = Date.UTC(2026, 0, 4, 12);
const A1 = NOW - 600_000;
const B1 = NOW - 500_000;
const A2 = NOW - 400_000;
const B2 = NOW - 300_000;
const C1 = NOW - 200_000;
const reply = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";
const WS_A = "wks-a";
const WS_B = "wks-b";
const workspaces = new Map([
  [JSON.stringify(["host", WS_A]), { title: "Alpha" }],
  [JSON.stringify(["host", WS_B]), { title: "Beta" }],
]);

const entry = (type, text, at) => ({ timestamp: new Date(at).toISOString(), item: { type, text } });
const assistant = (at, text = reply) => entry("assistant_message", text, at);
const page = (id, at) => ({ agentId: id, agent: { id, status: "idle", lastUserMessageAt: null }, entries: [assistant(at)] });
const turn = () => new Promise(setImmediate);
const row = (agentId, askedAt, workspaceId, extra = {}) => ({
  agentId,
  title: `${agentId} conversation`,
  askedAt,
  questionCount: 1,
  firstQuestionTitle: "Which plan?",
  ...(workspaceId === undefined ? {} : { workspaceId }),
  ...extra,
});

function fixture(t, options = {}) {
  const platform = options.platform ?? "ios";
  const state = {
    rows: options.rows ?? [row("a1", A1, WS_A), row("b1", B1, WS_B)],
    failure: false,
    directoryPartial: false,
    pages: new Map(),
  };
  for (const item of state.rows) state.pages.set(item.agentId, page(item.agentId, item.askedAt));
  for (const [id, value] of Object.entries(options.pages ?? {})) state.pages.set(id, value);
  const sends = [];
  const reads = [];
  const agents = {
    ref(ref) {
      const id = ref.id;
      return {
        id,
        timeline: { async refetch() { reads.push(id); return state.pages.get(id); } },
        current: () => undefined,
        subscribe: () => () => {},
        async send(text) { sends.push([id, text]); },
      };
    },
  };
  const h = createToolHarness(platform, {
    locale: "en",
    width: options.width ?? 325,
    workspaces: options.workspaces ?? workspaces,
    paseo: { agents },
    historyRpc: {
      async unanswered() {
        if (state.failure) throw new Error("offline");
        return {
          rows: state.rows,
          unchecked: [],
          checkedConversations: state.rows.map(item => item.agentId),
          listedConversations: state.rows.map(item => item.agentId),
          directoryPartial: state.directoryPartial,
        };
      },
    },
    preferences: { sendHold: options.hold ?? false, textScale: 1 },
  });
  const session = h.load("client/option-session.ts");
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  session.setOptionSender(() => assert.fail("the queue must not use the focused composer's sender"));
  t.after(() => { h.unmount(); session.abortSendHolds(); h.dispose(); });
  const props = {
    theme: { colors: {} },
    layout: { compact: options.compact ?? false, platform },
    host: { id: "host" },
    params: options.params ?? {},
    navigation: options.navigation,
  };
  const draw = () => h.draw({ type: Screen, props });
  const all = (id, root = draw()) => h.nodes(root, node => node.props.testID === id);
  const one = (id, root) => all(id, root)[0];
  function press(id) {
    const node = one(id);
    assert.ok(node, id);
    assert.equal(Boolean(node.props.disabled), false, id);
    node.props.onPress();
  }
  async function settle() {
    for (let i = 0; i < 6; i++) { draw(); await turn(); }
    return draw();
  }
  const listRows = () => all("answer-queue-row");
  const rowTitles = () => listRows().map(node => h.text(node).split("\n")[0]);
  const text = id => h.text(one(id));
  const pick = index => listRows()[index].props.onPress();
  const key = (value, overrides = {}) => {
    let prevented = false;
    one("answer-queue").props.onKeyDown({
      key: value,
      nativeEvent: {},
      target: { closest: () => null },
      currentTarget: {},
      preventDefault() { prevented = true; },
      stopPropagation() {},
      ...overrides,
    });
    return prevented;
  };
  return { h, state, sends, reads, one, all, press, settle, listRows, rowTitles, text, pick, key, draw };
}

test("workspace chips appear only when the queue spans more than one workspace", async t => {
  const single = fixture(t, { rows: [row("a1", A1, WS_A), row("a2", A2, WS_A)] });
  await single.settle();
  assert.equal(single.one("answer-queue-workspace-chips"), undefined);
  assert.equal(single.one("answer-queue-filter-all"), undefined);

  const multi = fixture(t, { rows: [row("a1", A1, WS_A), row("a2", A2, WS_A), row("b1", B1, WS_B)] });
  await multi.settle();
  assert.ok(multi.one("answer-queue-workspace-chips"));
  assert.equal(multi.text("answer-queue-filter-all"), "All 3");
  assert.equal(multi.text("answer-queue-filter-workspace-wks-a"), "Alpha 2");
  assert.equal(multi.text("answer-queue-filter-workspace-wks-b"), "Beta 1");
  assert.equal(multi.one("answer-queue-filter-all").props.style.minHeight, 44, "chips reach the screen's 44 touch height");
  assert.equal(multi.one("answer-queue-filter-workspace-wks-a").props.style.minHeight, 44);
});

test("same-name workspaces are told apart by their directory tail", async t => {
  const sameNames = new Map([
    [JSON.stringify(["host", WS_A]), { title: "Alpha", directory: "/work/one/alpha" }],
    [JSON.stringify(["host", WS_B]), { title: "Alpha", directory: "/work/two/beta" }],
  ]);
  const q = fixture(t, { workspaces: sameNames, rows: [row("a1", A1, WS_A), row("b1", B1, WS_B)] });
  await q.settle();
  assert.equal(q.text("answer-queue-filter-workspace-wks-a"), "Alpha · alpha 1");
  assert.equal(q.text("answer-queue-filter-workspace-wks-b"), "Alpha · beta 1");
});

test("a chip limits the list, the next card and the counts to its workspace", async t => {
  const q = fixture(t, { rows: [row("a1", A1, WS_A), row("b1", B1, WS_B), row("a2", A2, WS_A), row("x", C1, undefined)] });
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["a1 conversation", "b1 conversation", "a2 conversation", "x conversation"]);
  assert.equal(q.text("answer-queue-filter-all"), "All 4");
  assert.match(q.h.text(q.one("option-send")), /a1 conversation/);

  q.press("answer-queue-filter-workspace-wks-a");
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["a1 conversation", "a2 conversation"]);
  assert.equal(q.text("answer-queue-filter-workspace-wks-a"), "Alpha 2");
  assert.equal(q.text("answer-queue-filter-all"), "All 4");
  assert.match(q.h.text(q.one("option-send")), /a1 conversation/, "the current card belongs to the filter and stays");

  q.press("answer-queue-filter-workspace-wks-b");
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["b1 conversation"]);
  assert.match(q.h.text(q.one("option-send")), /b1 conversation/, "another workspace selects its next card");

  q.press("answer-queue-filter-all");
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["a1 conversation", "b1 conversation", "a2 conversation", "x conversation"]);
  assert.match(q.h.text(q.one("option-send")), /b1 conversation/, "All keeps a card it already contains");
});

test("sending a card lowers its workspace count and advances inside the workspace", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const q = fixture(t, { rows: [row("a1", A1, WS_A), row("a2", A2, WS_A), row("b1", B1, WS_B)] });
  await q.settle();
  q.press("answer-queue-filter-workspace-wks-a");
  await q.settle();
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  t.mock.timers.tick(1_500);
  await q.settle();
  assert.deepEqual(q.sends, [["a1", "1A"]]);
  assert.equal(q.text("answer-queue-filter-workspace-wks-a"), "Alpha 1");
  assert.match(q.h.text(q.one("option-send")), /a2 conversation/);
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  t.mock.timers.tick(1_500);
  await q.settle();
  assert.equal(q.text("answer-queue-filter-workspace-wks-a"), "Alpha 0");
  assert.equal(q.text("answer-queue-workspace-empty"), "Alpha: no question in this check.");
  q.press("answer-queue-see-all");
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["b1 conversation"]);
  assert.match(q.h.text(q.one("option-send")), /b1 conversation/);
});

test("rows without a workspace group under Other and child rows use the parent workspace", async t => {
  const q = fixture(t, { rows: [
    row("a1", A1, WS_A, { conversationWorkspaceId: WS_B }),
    row("x", B1, undefined),
    row("y", C1, null),
  ] });
  await q.settle();
  assert.equal(q.text("answer-queue-filter-all"), "All 3");
  assert.equal(q.text("answer-queue-filter-workspace-wks-a"), "Alpha 1", "a child row groups by its parent workspace");
  assert.equal(q.text("answer-queue-filter-other"), "Other 2");
  assert.equal(q.text("answer-queue-workspace-chips").includes("Beta"), false, "a child's own workspace never splits the parent project");
  q.press("answer-queue-filter-other");
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["x conversation", "y conversation"]);
});

test("J and K stay inside the filtered workspace", async t => {
  const q = fixture(t, { platform: "web", compact: false, rows: [row("a1", A1, WS_A), row("b1", B1, WS_B), row("a2", A2, WS_A)] });
  await q.settle();
  q.press("answer-queue-filter-workspace-wks-a");
  await q.settle();
  assert.equal(q.key("j"), true);
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /a2 conversation/);
  assert.equal(q.reads.includes("b1"), false, "J never selects a card from another workspace");
  assert.equal(q.key("k"), true);
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /a1 conversation/);
});

test("restart after a filter only revisits that workspace's skipped rows", async t => {
  const q = fixture(t, { rows: [row("a1", A1, WS_A), row("b1", B1, WS_B), row("a2", A2, WS_A)] });
  await q.settle();
  q.pick(1);
  await q.settle();
  q.press("answer-queue-skip");
  await q.settle();
  q.press("answer-queue-skip");
  await q.settle();
  q.press("answer-queue-filter-workspace-wks-a");
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["a2 conversation", "a1 conversation"]);
  q.press("answer-queue-skip");
  await q.settle();
  assert.equal(q.text("answer-queue-skipped"), "You skipped 2 questions");
  q.press("answer-queue-restart");
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["a1 conversation", "a2 conversation"]);
  q.press("answer-queue-filter-all");
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["a1 conversation", "a2 conversation", "b1 conversation"], "the other project's skipped row stays skipped");
});

test("a card counting down is not hidden when the filter changes", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const q = fixture(t, { hold: true, rows: [row("a1", A1, WS_A), row("b1", B1, WS_B)] });
  await q.settle();
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  assert.ok(q.one("option-hold-send"), "the send is counting down");
  q.press("answer-queue-filter-workspace-wks-b");
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["b1 conversation"]);
  assert.ok(q.one("option-card"), "the counting-down card stays on screen");
  assert.match(q.h.text(q.one("option-hold-send")), /a1 conversation/);
  q.press("option-hold-send");
  await q.settle();
  assert.deepEqual(q.sends, [["a1", "1A"]]);
  t.mock.timers.tick(1_500);
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /b1 conversation/, "the queue continues inside the new filter");
});

test("dismissing a card lowers its workspace chip count", async t => {
  const q = fixture(t, { rows: [row("a1", A1, WS_A), row("b1", B1, WS_B), row("b2", B2, WS_B)] });
  await q.settle();
  assert.equal(q.text("answer-queue-filter-workspace-wks-b"), "Beta 2");
  q.pick(1);
  await q.settle();
  q.press("option-dismiss");
  q.press("option-dismiss-yes");
  await q.settle();
  assert.equal(q.text("answer-queue-filter-workspace-wks-b"), "Beta 1");
});

test("the workspace filter is not remembered after the queue is reopened", async t => {
  const q = fixture(t, { rows: [row("a1", A1, WS_A), row("b1", B1, WS_B)] });
  await q.settle();
  q.press("answer-queue-filter-workspace-wks-a");
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["a1 conversation"]);
  q.h.unmount();
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["a1 conversation", "b1 conversation"]);
  assert.equal(q.one("answer-queue-filter-all").props.accessibilityState.selected, true);
});
