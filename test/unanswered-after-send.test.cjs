const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const reply = "1) First?\nA One\nB Two\n\nReply: A";
const ROW = (agentId, askedAt, title = agentId) => ({
  agentId, title, askedAt, questionCount: 1, firstQuestionTitle: "First?",
});
const ANSWER = (rows, extras = {}) => ({
  rows,
  unchecked: [],
  checkedConversations: rows.map(row => row.agentId),
  directoryPartial: false,
  unsupported: false,
  readMs: 0,
  ...extras,
});

function fakeTimers() {
  return { set() { return 1; }, clear() {} };
}

async function fixture(t, request) {
  const h = createToolHarness("web", {
    locale: "en",
    width: 1280,
    agents: { a: { status: "idle" }, b: { status: "idle" } },
    preferences: { showAnswerCard: true, sendHold: true },
  });
  const badges = h.load("client/unanswered-badges.ts");
  const s = h.load("client/option-session.ts");
  const calls = [];
  let listings = 0;
  const stop = badges.startUnansweredBadges({
    request: async input => {
      calls.push(input);
      return request(input);
    },
    agents: {
      list: async () => {
        listings += 1;
        return {
          entries: [
            { agent: { id: "a", workspaceId: "w1", status: "idle" } },
            { agent: { id: "b", workspaceId: "w2", status: "idle" } },
          ],
        };
      },
    },
    isEnabled: () => true,
    subscribeEnabled: () => () => {},
    timers: fakeTimers(),
    isDocumentVisible: () => true,
    subscribeVisibility: () => () => {},
  });
  t.after(() => {
    stop();
    s.abortSendHolds();
    s.setOptionSender(null);
    h.unmount();
    h.dispose();
  });
  await badges.unansweredBadgesReady();
  return { h, badges, s, calls, listings: () => listings };
}

function visible(badges) {
  const snapshot = badges.activeUnansweredBadgeSnapshot();
  const rows = badges.countableUnansweredRows(snapshot.rows);
  return { snapshot, rows, count: badges.countUnansweredQuestions(rows, snapshot.workspaces, snapshot.permissions) };
}

async function confirmAnswer(s, at = 1000) {
  s.publishAssistantReply("a", { at, text: reply });
  s.choose("a", 0, "A", at);
  s.setOptionSender(async () => {});
  assert.equal(s.startSendHold("a", at, 60_000), true);
  await s.sendHeldAnswer("a", at);
  assert.equal(s.getOptionSessionAt("a", at).sendState, "sent");
}

test("a confirmed answer drops its row at once and does not flash back while the recheck runs", async t => {
  const rowA = ROW("a", 1000);
  const rowB = ROW("b", 2000);
  const approval = { agentId: "c", workspaceId: "w1", since: 900, toolName: "Shell", title: "Run" };
  let releaseRecheck;
  const gate = new Promise(resolve => { releaseRecheck = resolve; });
  let recheckRequested = false;
  const f = await fixture(t, async input => {
    if (input?.recheckAgentIds) {
      recheckRequested = true;
      return gate;
    }
    return ANSWER([rowA, rowB], { permissions: [approval] });
  });
  const before = visible(f.badges);
  assert.deepEqual(before.rows.map(row => row.agentId), ["a", "b"]);
  assert.equal(before.count.total, 3, "two conversations plus one approval");
  assert.equal(before.count.byWorkspace.get("w1"), 2);

  f.s.publishAssistantReply("a", { at: 1000, text: reply });
  f.s.choose("a", 0, "A", 1000);
  f.s.setOptionSender(async () => {});
  assert.equal(f.s.startSendHold("a", 1000, 60_000), true);
  assert.equal(visible(f.badges).rows.some(row => row.agentId === "a"), false,
    "counting down hides the row as before");
  await f.s.sendHeldAnswer("a", 1000);
  assert.equal(f.s.getOptionSessionAt("a", 1000).sendState, "sent");
  assert.equal(recheckRequested, true, "the confirmation asks about this conversation at once");
  assert.deepEqual(f.calls, [undefined, { recheckAgentIds: ["a"] }],
    "only that conversation is rechecked");
  assert.equal(f.listings(), 1, "the targeted recheck does not re-list the directory");
  assert.equal(visible(f.badges).rows.some(row => row.agentId === "a"), false,
    "the row stays hidden while the recheck is in flight");

  releaseRecheck(ANSWER([rowB], { checkedConversations: ["a"], listedConversations: ["a"] }));
  await f.badges.activeUnansweredBadgeStore().idle();
  const after = visible(f.badges);
  assert.deepEqual(after.rows.map(row => row.agentId), ["b"],
    "the answered conversation is gone and the other row stays");
  assert.deepEqual(after.snapshot.permissions, [approval], "approvals are untouched");
  assert.equal(after.count.total, 2, "one conversation plus the approval");
  assert.equal(after.count.byWorkspace.get("w1"), 1, "the workspace badge drops by one");
  assert.equal(after.count.byWorkspace.get("w2"), 1);
  assert.deepEqual(f.calls, [undefined, { recheckAgentIds: ["a"] }],
    "no full scan and no second request");
  assert.equal(f.listings(), 1);
});

test("a failed recheck keeps the conversation in the list and count", async t => {
  const rowA = ROW("a", 1000);
  const rowB = ROW("b", 2000);
  const f = await fixture(t, async input => {
    if (input?.recheckAgentIds) throw new Error("daemon unavailable");
    return ANSWER([rowA, rowB]);
  });
  await confirmAnswer(f.s);
  await f.badges.activeUnansweredBadgeStore().idle();
  assert.deepEqual(f.calls, [undefined, { recheckAgentIds: ["a"] }]);
  const snapshot = f.badges.activeUnansweredBadgeSnapshot();
  assert.deepEqual(snapshot.rows.map(row => row.agentId), ["a", "b"],
    "a failed recheck must not delete the row");
  assert.equal(snapshot.stale, true);
  const rows = f.badges.countableUnansweredRows(snapshot.rows);
  assert.deepEqual(rows.map(row => row.agentId), ["a", "b"],
    "the kept row is visible again, not silently hidden");
});

test("an unchecked conversation stays in the list after its answer is confirmed", async t => {
  const rowA = ROW("a", 1000);
  const rowB = ROW("b", 2000);
  const f = await fixture(t, async input => {
    if (input?.recheckAgentIds) {
      return ANSWER([], {
        unchecked: [{ agentId: "a", title: "a" }],
        checkedConversations: [],
        listedConversations: ["a"],
      });
    }
    return ANSWER([rowA, rowB]);
  });
  await confirmAnswer(f.s);
  await f.badges.activeUnansweredBadgeStore().idle();
  assert.deepEqual(f.calls, [undefined, { recheckAgentIds: ["a"] }]);
  const snapshot = f.badges.activeUnansweredBadgeSnapshot();
  assert.deepEqual(snapshot.rows.map(row => row.agentId), ["a", "b"],
    "an unread conversation keeps its row");
  assert.deepEqual(snapshot.unchecked.map(row => row.agentId), ["a"]);
  assert.equal(snapshot.stale, true);
  const rows = f.badges.countableUnansweredRows(snapshot.rows);
  assert.deepEqual(rows.map(row => row.agentId), ["a", "b"]);
});

test("an echo that confirms the card before send returns does not flash its row back", async t => {
  const rowA = ROW("a", 1000);
  const rowB = ROW("b", 2000);
  let releaseRecheck;
  const recheckGate = new Promise(resolve => { releaseRecheck = resolve; });
  const f = await fixture(t, async input => {
    if (input?.recheckAgentIds) return recheckGate;
    return ANSWER([rowA, rowB]);
  });
  let releaseSender;
  const senderGate = new Promise(resolve => { releaseSender = resolve; });
  let enterSender;
  const senderEntered = new Promise(resolve => { enterSender = resolve; });
  let observedRows;
  f.s.publishAssistantReply("a", { at: 1000, text: reply });
  f.s.choose("a", 0, "A", 1000);
  f.s.setOptionSender(async (agentId, text) => {
    f.s.publishUserMessage(agentId, 1500, text);
    observedRows = f.badges.countableUnansweredRows(f.badges.activeUnansweredBadgeSnapshot().rows)
      .map(row => row.agentId);
    enterSender();
    await senderGate;
  });
  const sending = f.s.sendAnswer("a", 1000);
  await senderEntered;
  assert.equal(f.s.getOptionSessionAt("a", 1000).sendState, "sent",
    "the echo has already confirmed the card before send calls return");
  assert.deepEqual(observedRows, ["b"],
    "the confirmed row stays hidden when the echo re-renders the surfaces");
  assert.deepEqual(f.calls, [undefined, { recheckAgentIds: ["a"] }],
    "the echo confirmation starts one targeted recheck at once");
  releaseSender();
  await sending;
  assert.deepEqual(f.calls, [undefined, { recheckAgentIds: ["a"] }],
    "settleSent does not recheck the same card twice");
  assert.deepEqual(
    f.badges.countableUnansweredRows(f.badges.activeUnansweredBadgeSnapshot().rows).map(row => row.agentId),
    ["b"],
    "the row does not flash back when send returns",
  );
  releaseRecheck(ANSWER([rowB], { checkedConversations: ["a"], listedConversations: ["a"] }));
  await f.badges.activeUnansweredBadgeStore().idle();
  assert.deepEqual(visible(f.badges).rows.map(row => row.agentId), ["b"]);
});

test("the block's own feed rechecks its conversation when an answer is confirmed", async t => {
  const h = createToolHarness("web", {
    locale: "en",
    width: 1280,
    agents: { a: { status: "idle" }, b: { status: "idle" } },
    preferences: { showAnswerCard: true, sendHold: true },
  });
  const s = h.load("client/option-session.ts");
  const feedModule = h.load("client/my-messages-unanswered-feed.ts");
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesTimers({ set() { return 1; }, clear() {} });
  const rowA = ROW("a", 1000);
  const rowB = ROW("b", 2000);
  const calls = [];
  const feed = feedModule.createMyMessagesUnansweredFeed(async input => {
    calls.push(input);
    if (input?.recheckAgentIds) {
      return { status: "ready", snapshot: ANSWER([], { checkedConversations: ["a"], listedConversations: ["a"] }) };
    }
    return { status: "ready", snapshot: ANSWER([rowA, rowB]) };
  });
  const published = [];
  const session = feed.mount({ publish: snapshot => published.push(snapshot) });
  t.after(() => {
    session.stop();
    clock.setMyMessagesTimers(null);
    s.abortSendHolds();
    s.setOptionSender(null);
    h.unmount();
    h.dispose();
  });
  await session.ready;
  assert.deepEqual(published.at(-1).rows.map(row => row.agentId), ["a", "b"]);

  s.publishAssistantReply("a", { at: 1000, text: reply });
  s.choose("a", 0, "A", 1000);
  s.setOptionSender(async () => {});
  assert.equal(s.startSendHold("a", 1000, 60_000), true);
  await s.sendHeldAnswer("a", 1000);
  assert.deepEqual(calls, [undefined, { recheckAgentIds: ["a"] }],
    "the feed rechecks only the conversation whose answer was confirmed");
  assert.deepEqual(
    h.load("client/unanswered-badges.ts").countableUnansweredRows(published.at(-1).rows).map(row => row.agentId),
    ["b"],
    "the confirmed row is held while the targeted recheck is in flight",
  );
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(published.at(-1).rows.map(row => row.agentId), ["b"],
    "the feed drops the answered conversation without waiting for the next poll");
  assert.equal(published.at(-1).stale, false);
});

test("the block's own feed ignores a recheck answer older than the one it already holds", async t => {
  const h = createToolHarness("web", {
    locale: "en",
    width: 1280,
    agents: { a: { status: "idle" }, b: { status: "idle" } },
    preferences: { showAnswerCard: true, sendHold: true },
  });
  const s = h.load("client/option-session.ts");
  const feedModule = h.load("client/my-messages-unanswered-feed.ts");
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesTimers({ set() { return 1; }, clear() {} });
  const rowA = ROW("a", 1000);
  const rowB = ROW("b", 2000);
  const calls = [];
  const feed = feedModule.createMyMessagesUnansweredFeed(async input => {
    calls.push(input);
    if (input?.recheckAgentIds) {
      return {
        status: "ready",
        snapshot: ANSWER([], {
          generatedAt: 500,
          checkedConversations: ["a"],
          listedConversations: ["a"],
        }),
      };
    }
    return { status: "ready", snapshot: ANSWER([rowA, rowB], { generatedAt: 2000 }) };
  });
  const published = [];
  const session = feed.mount({ publish: snapshot => published.push(snapshot) });
  t.after(() => {
    session.stop();
    clock.setMyMessagesTimers(null);
    s.abortSendHolds();
    s.setOptionSender(null);
    h.unmount();
    h.dispose();
  });
  await session.ready;
  assert.deepEqual(published.at(-1).rows.map(row => row.agentId), ["a", "b"]);

  s.publishAssistantReply("a", { at: 1000, text: reply });
  s.choose("a", 0, "A", 1000);
  s.setOptionSender(async () => {});
  assert.equal(s.startSendHold("a", 1000, 60_000), true);
  await s.sendHeldAnswer("a", 1000);
  assert.deepEqual(calls, [undefined, { recheckAgentIds: ["a"] }]);
  await new Promise(resolve => setImmediate(resolve));
  const last = published.at(-1);
  assert.deepEqual(last.rows.map(row => row.agentId), ["a", "b"],
    "a recheck answer older than the held answer must not delete the row");
  assert.equal(last.stale, true);
});

test("an older recheck answer leaves the row visible instead of stuck hidden", async t => {
  const rowA = ROW("a", 1000);
  const rowB = ROW("b", 2000);
  const f = await fixture(t, async input => {
    if (input?.recheckAgentIds) {
      return ANSWER([], { generatedAt: 500, checkedConversations: ["a"], listedConversations: ["a"] });
    }
    return ANSWER([rowA, rowB], { generatedAt: 1000 });
  });
  await confirmAnswer(f.s);
  await f.badges.activeUnansweredBadgeStore().idle();
  assert.deepEqual(f.calls, [undefined, { recheckAgentIds: ["a"] }]);
  const snapshot = f.badges.activeUnansweredBadgeSnapshot();
  assert.deepEqual(snapshot.rows.map(row => row.agentId), ["a", "b"],
    "a stale recheck answer must not delete the row");
  assert.deepEqual(f.badges.countableUnansweredRows(snapshot.rows).map(row => row.agentId), ["a", "b"],
    "the row is visible once the recheck settles");
  assert.equal(snapshot.stale, true);
});
