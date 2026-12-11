const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const NOW = Date.UTC(2026, 0, 4, 12);
const A1 = NOW - 900_000;
const A2 = NOW - 300_000;
const reply = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";
const WS_A = "wks-a";
const WS_B = "wks-b";
const workspaces = new Map([
  [JSON.stringify(["host", WS_A]), { title: "Alpha" }],
  [JSON.stringify(["host", WS_B]), { title: "Beta" }],
]);

const entry = (type, text, at) => ({ timestamp: new Date(at).toISOString(), item: { type, text } });
const page = (id, at) => ({ agentId: id, agent: { id, status: "idle", lastUserMessageAt: null }, entries: [entry("assistant_message", reply, at)] });
const turn = () => new Promise(setImmediate);
const row = (agentId, askedAt, workspaceId, title = `${agentId} conversation`) => ({
  agentId, title, askedAt, questionCount: 1, firstQuestionTitle: "Which plan?", workspaceId,
});

/** One scan answer; every field the screen reads is present unless a case overrides it. */
function scan(values) {
  return {
    rows: [], unchecked: [], checkedConversations: [], listedConversations: [],
    directoryPartial: false, ...values,
  };
}

/**
 * A queue screen whose scans are handed out one at a time, so a case can finish a newer
 * scan before an older one and watch which answer the list keeps.
 */
function fixture(t) {
  const state = { pages: new Map(), pending: [] };
  const scans = [];
  const agents = {
    ref(ref) {
      const id = ref.id;
      return {
        id,
        timeline: { async refetch() { return state.pages.get(id); } },
        current: () => undefined,
        subscribe: () => () => {},
        async send() {},
      };
    },
  };
  const h = createToolHarness("ios", {
    locale: "en", width: 1280, height: 900, workspaces,
    paseo: { agents },
    historyRpc: {
      unanswered(input) {
        scans.push(input);
        return new Promise(resolve => state.pending.push({ input, resolve }));
      },
    },
    preferences: { sendHold: false, textScale: 1 },
  });
  const session = h.load("client/option-session.ts");
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  session.setOptionSender(() => assert.fail("the queue must not use the focused composer's sender"));
  t.after(() => { h.unmount(); session.abortSendHolds(); h.dispose(); });
  const props = { theme: { colors: {} }, layout: { compact: false, platform: "ios" }, host: { id: "host" }, params: {}, navigation: undefined };
  const draw = () => h.draw({ type: Screen, props });
  const all = (id, root = draw()) => h.nodes(root, node => node.props.testID === id);
  const one = (id, root) => all(id, root)[0];
  const press = id => {
    const node = one(id);
    assert.ok(node, id);
    assert.equal(Boolean(node.props.disabled), false, id);
    node.props.onPress();
  };
  async function settle() {
    for (let i = 0; i < 6; i++) { draw(); await turn(); }
    return draw();
  }
  /** Take the request at `index` and answer it, then let the screen settle. */
  const answer = async (index, values) => {
    const waiting = state.pending[index];
    assert.ok(waiting, `scan ${index} is waiting`);
    state.pending.splice(index, 1);
    waiting.resolve(scan(values));
    await settle();
    return waiting.input;
  };
  const pendingInput = index => state.pending[index]?.input;
  return { h, state, scans, one, all, press, settle, draw, answer, pendingInput };
}

test("a scoped recheck that started before a newer full scan does not overwrite it", async t => {
  const q = fixture(t);
  await q.settle();
  await q.answer(0, {
    rows: [row("a1", A1, WS_A, "Alpha talk"), row("b1", A1, WS_B, "Beta talk")],
    unchecked: [{ agentId: "a2", title: "Settle talk", workspaceId: WS_A }],
    checkedConversations: ["a1", "b1"], listedConversations: ["a1", "b1", "a2"], generatedAt: 1000,
  });
  q.press("answer-queue-filter-workspace-wks-a");
  await q.settle();
  q.press("answer-queue-coverage-recheck");
  await q.settle();
  assert.deepEqual(q.pendingInput(0), { fresh: true, queue: true, queueRecheckAgentIds: ["a2"] });
  q.press("answer-queue-refresh");
  await q.settle();
  // The newer full scan finishes first and reads the whole workspace.
  await q.answer(1, {
    rows: [row("b1", A1, WS_B, "Beta talk")], unchecked: [],
    checkedConversations: ["a1", "b1", "a2"], listedConversations: ["a1", "b1", "a2"],
    generatedAt: 3000,
  });
  assert.ok(q.one("answer-queue-workspace-empty"), "the newer full scan read the workspace");
  // The older subset lands afterwards; it must not put the unread entry back.
  await q.answer(0, {
    rows: [], unchecked: [{ agentId: "a2", title: "Settle talk", workspaceId: WS_A }],
    checkedConversations: [], listedConversations: ["a2"], generatedAt: 2000,
  });
  assert.equal(q.one("answer-queue-coverage"), undefined, "an older subset result is dropped");
  assert.ok(q.one("answer-queue-workspace-empty"), "the workspace stays empty");
});

test("a full scan that started before a scoped recheck cannot reopen its unread entry", async t => {
  const q = fixture(t);
  await q.settle();
  await q.answer(0, {
    rows: [row("a1", A1, WS_A, "Alpha talk"), row("b1", A1, WS_B, "Beta talk")],
    unchecked: [{ agentId: "a2", title: "Settle talk", workspaceId: WS_A }],
    checkedConversations: ["a1", "b1"], listedConversations: ["a1", "b1", "a2"], generatedAt: 1000,
  });
  q.press("answer-queue-filter-workspace-wks-a");
  await q.settle();
  q.press("answer-queue-refresh");
  await q.settle();
  q.press("answer-queue-coverage-recheck");
  await q.settle();
  assert.deepEqual(q.pendingInput(1), { fresh: true, queue: true, queueRecheckAgentIds: ["a2"] });
  // The subset finishes first with the card it read.
  await q.answer(1, {
    rows: [row("a2", A2, WS_A, "Settle talk")],
    unchecked: [], checkedConversations: ["a2"], listedConversations: ["a2"], generatedAt: 2500,
  });
  assert.equal(q.one("answer-queue-coverage"), undefined, "the recheck read the unread conversation");
  // The older full scan lands last and still says it is unread.
  await q.answer(0, {
    rows: [row("a1", A1, WS_A, "Alpha talk"), row("b1", A1, WS_B, "Beta talk")],
    unchecked: [{ agentId: "a2", title: "Settle talk", workspaceId: WS_A }],
    checkedConversations: ["a1", "b1"], listedConversations: ["a1", "b1", "a2"], generatedAt: 2000,
  });
  assert.equal(q.one("answer-queue-coverage"), undefined, "the older full scan is dropped, not merged");
  assert.ok(q.one("answer-queue-row"), "the rows it read stay on screen");
});
