const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The two sides of local midnight below are deliberately on the same UTC day.
process.env.TZ = "Asia/Tokyo";
const YESTERDAY = "2026-12-02";
const TODAY = "2026-12-03";
const NOW = new Date(2026, 11, 3, 12).getTime();
const BEFORE_MIDNIGHT = new Date(2026, 11, 3).getTime() - 1;
const AFTER_MIDNIGHT = new Date(2026, 11, 3).getTime() + 1;
const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
};

function decision(at, title, letter, optionText) {
  return { at, agentId: title, title, question: 1, questionTitle: "Which option?",
    letter, optionText, note: null, source: "card", unmatched: false, text: `1${letter}` };
}

const waitingQuestion = {
  agentId: "waiting", title: "Release planning", askedAt: new Date(2026, 11, 1, 14).getTime(),
  questionCount: 2, firstQuestionTitle: "Which date should we choose?",
};

const pendingApproval = {
  agentId: "approval", workspaceId: null, title: "Build review", toolName: "Shell",
  since: NOW - 60_000, request: { id: "request", kind: "tool", command: "command details stay in the list" },
};

const buttonId = "my-messages-copy-handoff";

function fixture(t, options = {}) {
  const {
    byDay = {}, waiting = {}, copyText, compact = false, locale = "en", textScale = 1,
    dismissedOptionReplies = [], noWaitingRpc = false,
  } = options;
  let now = NOW;
  let timers = 0;
  const calls = [];
  const h = createToolHarness("web", {
    width: compact ? 390 : 1440, locale, copyText, preferences: { textScale, dismissedOptionReplies },
    ui: { SidebarRow: "Host.SidebarRow" },
    paseo: {
      agents: {
        async list() {
          calls.push(["directory"]);
          return { entries: [], pageInfo: { hasMore: false, nextCursor: null } };
        },
        ref: id => ({ timeline: { async refetch() { calls.push(["timeline", id]); throw new Error("Unexpected timeline read"); } } }),
      },
    },
    historyRpc: {
      days: async input => {
        calls.push(["days", input]);
        return { days: [{ day: TODAY, count: 1 }], firstDay: YESTERDAY, lastDay: TODAY,
          fastConversations: 1, slowConversationIds: [], skippedDatabases: [], directoryPartial: false, fromCache: 0, readMs: 1 };
      },
      day: async input => {
        calls.push(["day", input]);
        return { rows: [], counted: [], directoryPartial: false, fromCache: 0, decisions: byDay[input.day] ?? [] };
      },
      unanswered: noWaitingRpc ? undefined : async input => {
        calls.push(["unanswered", input]);
        return { rows: [], unchecked: [], directoryPartial: false, unsupported: false, readMs: 1, ...waiting };
      },
    },
  });
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesClock(() => now);
  clock.setMyMessagesTimers({ set() { return ++timers; }, clear() {} });
  let screen;
  const stop = h.load("client/my-messages-screen-registration.tsx").registerMyMessagesScreen({
    addScreen(value) { screen = value; return () => {}; },
    addSidebarHeaderItem: () => () => {},
  });
  t.after(() => { h.unmount(); h.dispose(); clock.setMyMessagesClock(null); clock.setMyMessagesTimers(null); });
  t.after(stop);
  const draw = () => h.draw({ type: screen.Component, props: {
    host: { id: "host", label: "Host" },
    layout: { compact, platform: "web" },
    theme: { colors: {} },
    params: {},
  } });
  const one = (tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
  const openWeek = async () => {
    draw();
    await settle();
    let tree = draw();
    assert.equal(one(tree, buttonId), undefined, "no export before the week is loaded");
    one(tree, "my-messages-week-toggle").props.onPress();
    draw();
    await settle();
    return draw();
  };
  return { h, calls, draw, one, openWeek, setNow: value => { now = value; }, timerCount: () => timers };
}

test("the handoff copies today's decisions and still-waiting rows without another read or timer", async t => {
  const f = fixture(t, {
    byDay: {
      [YESTERDAY]: [decision(BEFORE_MIDNIGHT, "Old planning", "A", "Earlier option")],
      [TODAY]: [decision(new Date(2026, 11, 3, 9, 5).getTime(), "Design review", "B", "Use the existing layout")],
    },
    waiting: { rows: [waitingQuestion], permissions: [pendingApproval] },
  });
  const tree = await f.openWeek();
  assert.match(f.h.text(f.one(tree, "my-messages-decision-week")), /Earlier option/);
  assert.ok(f.one(tree, "my-messages-unanswered-row"));
  assert.ok(f.one(tree, "my-messages-unanswered-approval"));
  assert.equal(f.h.text(f.one(tree, buttonId)), "Copy today's handoff");
  assert.equal(f.one(tree, buttonId).props.disabled, false);
  assert.equal(f.calls.filter(([method]) => method === "unanswered").length, 1);
  const callsBefore = [...f.calls];
  const timersBefore = f.timerCount();
  await f.one(tree, buttonId).props.onPress();
  await settle();
  f.draw();

  assert.deepEqual(f.h.copies, [[
    "Decided today",
    "09:05 — Design review — B — Use the existing layout",
    "",
    "Still waiting",
    "Release planning — Which date should we choose?",
    "Build review — Approval needed · Shell",
  ].join("\n")]);
  assert.deepEqual(f.calls, callsBefore);
  assert.equal(f.timerCount(), timersBefore);
  assert.deepEqual(f.h.toasts, []);
});

test("an empty decision day is copyable with the waiting list folded", async t => {
  const dismissed = { ...waitingQuestion, agentId: "dismissed", title: "Dismissed question" };
  const f = fixture(t, {
    waiting: { rows: [waitingQuestion, dismissed] },
    dismissedOptionReplies: [{ agentId: dismissed.agentId, at: dismissed.askedAt }],
  });
  let tree = await f.openWeek();
  assert.equal(f.one(tree, "my-messages-week-copy-markdown").props.disabled, true);
  f.one(tree, "my-messages-unanswered-toggle").props.onPress();
  tree = f.draw();
  assert.equal(f.one(tree, "my-messages-unanswered-row"), undefined);
  await f.one(tree, buttonId).props.onPress();
  assert.equal(f.h.copies[0], "Decided today\nNo decisions today\n\nStill waiting\nRelease planning — Which date should we choose?");
});

test("an incomplete waiting scan copies the unchecked count and available names instead of an empty claim", async t => {
  const f = fixture(t, { waiting: { unchecked: [
    { agentId: "first", title: "Planning" },
    { agentId: "second", title: "Review" },
  ] } });
  const tree = await f.openWeek();
  await f.one(tree, buttonId).props.onPress();
  assert.equal(f.h.copies[0], "Decided today\nNo decisions today\n\nStill waiting\n2 conversations were not checked.\nNot checked: Planning, Review");
});

test("an incomplete directory with no known IDs does not claim nothing is waiting", async t => {
  const f = fixture(t, { waiting: { directoryPartial: true } });
  await f.one(await f.openWeek(), buttonId).props.onPress();
  assert.match(f.h.copies[0], /Still waiting\nSome conversations were not checked\./);
  assert.doesNotMatch(f.h.copies[0], /Nothing waiting/);
});

test("a host without the waiting RPC copies an unavailable notice", async t => {
  const f = fixture(t, { noWaitingRpc: true });
  await f.one(await f.openWeek(), buttonId).props.onPress();
  assert.match(f.h.copies[0], /Still waiting\nWaiting list unavailable/);
});

test("a compact handoff copy failure leaves both lists in place and shows inline feedback without a timer", async t => {
  const f = fixture(t, {
    byDay: { [TODAY]: [decision(AFTER_MIDNIGHT, "Design review", "B", "Use the layout")] },
    waiting: { rows: [waitingQuestion] },
    copyText: async () => { throw new Error("Clipboard unavailable"); },
    compact: true, textScale: 1.5,
  });
  let tree = await f.openWeek();
  const button = f.one(tree, buttonId);
  assert.equal(f.h.dimensions.width, 390);
  assert.equal(button.props.style.minHeight, 44);
  assert.equal(button.props.style.maxWidth, "100%");
  assert.equal(button.props.children.props.style.fontSize, f.h.tokens.fs(14));
  assert.equal(button.props.children.props.numberOfLines, undefined);
  const waiting = f.h.text(f.one(tree, "my-messages-unanswered"));
  const decisions = f.h.text(f.one(tree, "my-messages-decision-week"));
  const callsBefore = [...f.calls];
  const timersBefore = f.timerCount();
  await button.props.onPress();
  tree = f.draw();
  const failed = f.one(tree, buttonId);
  assert.equal(f.h.text(failed), "Not copied");
  assert.equal(failed.props.accessibilityLabel, "Not copied");
  assert.equal(f.h.text(f.one(tree, "my-messages-unanswered")), waiting);
  assert.equal(f.h.text(f.one(tree, "my-messages-decision-week")), decisions);
  assert.deepEqual(f.h.toasts, []);
  assert.deepEqual(f.calls, callsBefore);
  assert.equal(f.timerCount(), timersBefore);
  failed.props.onBlur();
  assert.equal(f.h.text(f.one(f.draw(), buttonId)), "Copy today's handoff");
});

test("the handoff observes the local midnight boundary, not the UTC date", async t => {
  const f = fixture(t, {
    byDay: {
      [YESTERDAY]: [decision(BEFORE_MIDNIGHT, "Before midnight", "A", "Earlier")],
      [TODAY]: [decision(AFTER_MIDNIGHT, "After midnight", "C", "Later")],
    },
  });
  assert.equal(new Date(BEFORE_MIDNIGHT).getUTCDate(), new Date(AFTER_MIDNIGHT).getUTCDate());
  await f.one(await f.openWeek(), buttonId).props.onPress();
  assert.equal(f.h.copies[0], "Decided today\n00:00 — After midnight — C — Later\n\nStill waiting\nNothing waiting");
});

test("a click after midnight cannot copy the previous day's loaded handoff or start another load", async t => {
  const f = fixture(t);
  const button = f.one(await f.openWeek(), buttonId);
  const callsBefore = [...f.calls];
  f.setNow(new Date(2026, 11, 4, 0, 1).getTime());
  await button.props.onPress();
  assert.deepEqual(f.h.copies, []);
  assert.deepEqual(f.calls, callsBefore);
});

test("handoff button and section labels follow the page language", async t => {
  for (const [locale, button, decided, waiting] of [
    ["zh-CN", "复制今日交接", "今天已决定", "仍在等候"],
    ["ja", "今日の引き継ぎをコピー", "今日決めたこと", "未対応"],
  ]) {
    const f = fixture(t, { locale });
    const copy = f.one(await f.openWeek(), buttonId);
    assert.equal(f.h.text(copy), button);
    await copy.props.onPress();
    const lines = f.h.copies[0].split("\n");
    assert.equal(lines[0], decided);
    assert.equal(lines[3], waiting);
  }
});
