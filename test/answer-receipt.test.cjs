const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const reply = `1) Which storage?
A Server
B File

2) Ship now?
A Yes
B No

Reply with a letter for each.`;
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const statusText = (f, tree) => f.h.text(byId(f.h, tree, "option-receipt-status"));

/** A fake clock: nothing here waits on the wall clock. */
function manualClock(start) {
  const state = { at: start, timers: [], order: 0 };
  return {
    now: () => state.at,
    setNow(at) { state.at = at; },
    setTimeout(callback, delayMs) {
      const handle = { at: state.at + Math.max(0, delayMs), order: state.order++, callback, cleared: false };
      state.timers.push(handle);
      return handle;
    },
    clearTimeout(handle) {
      if (handle && typeof handle === "object") handle.cleared = true;
    },
    tick(ms) {
      const target = state.at + ms;
      for (;;) {
        const due = state.timers
          .filter(timer => !timer.cleared && timer.at <= target)
          .sort((left, right) => left.at - right.at || left.order - right.order)[0];
        if (!due) break;
        state.timers.splice(state.timers.indexOf(due), 1);
        state.at = due.at;
        due.callback();
      }
      state.at = target;
      return state.at;
    },
    pending: () => state.timers.filter(timer => !timer.cleared).length,
  };
}

function localClock(at) {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function fixture(t, options = {}) {
  const agents = options.agents ?? { a: { status: "idle" } };
  const h = createToolHarness("web", {
    agents,
    locale: options.locale,
    preferences: { showAnswerCard: true, showAnswerReceipt: options.showReceipt !== false, sendHold: options.sendHold === true },
    useComposers: options.useComposers,
  });
  const s = h.load("client/option-session.ts");
  const receipt = h.load("client/answer-receipt.ts");
  const pill = h.load("client/answer-pill.ts");
  const data = {};
  s.setAnswerDraftStore({ read: key => data[key], write: (key, value) => { data[key] = value; }, clear: key => { delete data[key]; } });
  s.setOptionSender(async () => {});
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  const clock = manualClock(Date.now());
  receipt.__setAnswerReceiptClockForTests({
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  });
  const registrations = [];
  const focusState = { current: options.focus ?? { workspaceId: "w1", agentId: "a" } };
  const copy = { sent: "Sent", "picked-up": "Picked up", quiet: "No new activity for 10 minutes", error: "The agent reported an error", closed: "This conversation is closed" };
  const controller = pill.createAnswerPill({
    focusedAgent: () => focusState.current,
    register(input) {
      const record = { input, patches: [], removed: false, update(patch) { this.patches.push(patch); }, remove() { this.removed = true; } };
      registrations.push(record);
      return record;
    },
    showAnswerCard: () => true,
    showAnswerReceipt: () => options.showReceipt !== false,
    startFeed: () => () => {},
    label: card => `Answer card ${card.answeredCount}/${card.questionCount}`,
    title: card => `Answer card · ${card.answeredCount}/${card.questionCount} answered`,
    content: () => null,
    subscribe: s.subscribeOptionSession,
    agentStatus: agentId => agents[agentId]?.status ?? null,
    agentActivity: agentId => ({
      status: agents[agentId]?.status ?? null,
      lastActivityAt: agents[agentId]?.lastActivityAt ? Date.parse(agents[agentId].lastActivityAt) : null,
    }),
    receiptLabel: value => copy[value.phase],
    receiptTitle: value => copy[value.phase],
  });
  const Content = h.load("client/components/answer-pill-content.tsx").AnswerPillContent;
  const draw = () => h.draw({
    type: Content,
    props: { context: "agent", agentId: "a", workspaceId: "w1", theme: { colors: {} }, close: () => {}, layout: { compact: false, platform: "web" }, host: { id: "h", label: "host" } },
  }, "receipt");
  t.after(() => {
    controller.stop();
    receipt.__setAnswerReceiptClockForTests(null);
    s.setAnswerDraftStore(null);
    h.unmount();
    h.dispose();
  });
  return {
    h, s, receipt, clock, agents, controller, registrations, focusState, draw,
    live: () => registrations.filter(record => !record.removed),
    label: record => record.patches.at(-1)?.label ?? record.input.button.label,
    icon: record => record.patches.at(-1)?.icon ?? record.input.button.icon,
  };
}

async function send(f) {
  await f.s.sendAnswer("a", 10);
  f.clock.setNow(f.s.getOptionSessionAt("a", 10).sentAt);
  await f.controller.refresh();
}

test("the strip says Sent after the send and Picked up when the agent starts working", async t => {
  const f = fixture(t);
  await send(f);
  assert.equal(f.live().length, 1, "the sent answer keeps one strip where the button was");
  assert.equal(f.label(f.live()[0]), "Sent");
  let tree = f.draw();
  assert.equal(statusText(f, tree), "Sent");
  assert.equal(byId(f.h, tree, "option-card"), undefined, "the strip never opens the answer card");

  f.agents.a.status = "running";
  const pickedAt = f.clock.now() + 30_000;
  f.clock.setNow(pickedAt);
  await f.controller.refresh();
  assert.equal(f.label(f.live()[0]), "Picked up");
  tree = f.draw();
  assert.equal(statusText(f, tree), `Picked up at ${localClock(pickedAt)}`);

  f.clock.tick(10_000);
  await f.controller.refresh();
  assert.equal(f.live().length, 0, "a pickup note has ten seconds and then goes");
  assert.equal(f.receipt.__answerReceiptTimerCount(), 0);
});

test("activity after the send counts even when the agent never leaves running", async t => {
  const startedBefore = Date.now() - 60_000;
  const f = fixture(t, { agents: { a: { status: "running", lastActivityAt: new Date(startedBefore).toISOString() } } });
  await send(f);
  assert.equal(f.label(f.live()[0]), "Sent", "the run predates the answer");

  const pickedAt = f.clock.now() + 5_000;
  f.agents.a.lastActivityAt = new Date(pickedAt).toISOString();
  f.clock.setNow(pickedAt);
  await f.controller.refresh();
  assert.equal(f.label(f.live()[0]), "Picked up");
  assert.equal(statusText(f, f.draw()), `Picked up at ${localClock(pickedAt)}`);
});

test("nothing is shown during the undo window or after Undo", async t => {
  const f = fixture(t, { showReceipt: false, sendHold: true });
  f.s.startSendHold("a", 10, 5_000);
  await f.controller.refresh();
  assert.equal(f.receipt.answerReceiptFor("a", 10), null, "the undo window claims nothing");
  assert.equal(f.receipt.__answerReceiptTimerCount(), 0, "an unconfirmed send starts no timer");
  f.s.cancelSendHold("a", 10);
  await f.controller.refresh();
  assert.equal(f.receipt.answerReceiptFor("a", 10), null, "an undone send leaves no receipt");
});

test("nine minutes fifty-nine is still Sent; ten minutes offers the quiet note and Open conversation", async t => {
  const focusCalls = [];
  const f = fixture(t, {
    useComposers: () => [{ prompt: "", insertText() {}, focus: async () => { focusCalls.push("focus"); } }],
  });
  await send(f);
  assert.equal(f.label(f.live()[0]), "Sent");

  f.clock.setNow(f.clock.now() + 599_000);
  await f.controller.refresh();
  assert.equal(f.label(f.live()[0]), "Sent", "nine minutes fifty-nine is not ten minutes");
  assert.equal(byId(f.h, f.draw(), "option-receipt-open"), undefined);

  f.clock.tick(1_000);
  await f.controller.refresh();
  assert.equal(f.label(f.live()[0]), "No new activity for 10 minutes");
  const tree = f.draw();
  assert.equal(statusText(f, tree), "No new activity for 10 minutes");
  const open = byId(f.h, tree, "option-receipt-open");
  assert.ok(open, "the quiet note offers the conversation");
  assert.equal(f.h.text(open), "Open conversation");
  open.props.onPress();
  assert.deepEqual(focusCalls, ["focus"]);
  assert.ok(byId(f.h, tree, "option-receipt-close"), "the quiet streak can be dismissed");
});

test("an agent error or a closed conversation is repeated as reported", async t => {
  const f = fixture(t);
  await send(f);
  f.agents.a.status = "error";
  await f.controller.refresh();
  assert.equal(statusText(f, f.draw()), "The agent reported an error");
  assert.equal(f.label(f.live()[0]), "The agent reported an error");
  assert.ok(byId(f.h, f.draw(), "option-receipt-close"), "an error can be dismissed");
  f.agents.a.status = "closed";
  await f.controller.refresh();
  assert.equal(statusText(f, f.draw()), "This conversation is closed");
});

test("the close control dismisses the strip for that card, and switching away does not bring it back", async t => {
  const f = fixture(t);
  await send(f);
  const close = byId(f.h, f.draw(), "option-receipt-close");
  assert.ok(close);
  close.props.onPress();
  await f.controller.refresh();
  assert.equal(f.live().length, 0, "close removes the strip");

  f.focusState.current = { workspaceId: "w1", agentId: "b" };
  await f.controller.refresh();
  assert.equal(f.live().length, 0, "b has no receipt of its own");
  f.focusState.current = { workspaceId: "w1", agentId: "a" };
  await f.controller.refresh();
  assert.equal(f.live().length, 0, "a closed receipt stays closed");
});

test("a newer answer card takes the pill back from the receipt", async t => {
  const f = fixture(t);
  await send(f);
  assert.equal(f.label(f.live()[0]), "Sent");
  f.s.publishAssistantReply("a", { at: 30, text: reply });
  await f.controller.refresh();
  assert.equal(f.live().length, 1);
  assert.equal(f.label(f.live()[0]), "Answer card 0/2", "the new answer card wins");
  const tree = f.draw();
  assert.ok(byId(f.h, tree, "option-card"), "the new answer card is drawn");
  assert.equal(byId(f.h, tree, "option-receipt"), undefined);
});

test("a later reply never leaves a stale Sent strip", async t => {
  const f = fixture(t);
  await send(f);
  assert.equal(f.live().length, 1);
  f.s.publishAssistantReply("a", { at: 20, text: "Done." });
  await f.controller.refresh();
  assert.equal(f.live().length, 0, "a newer reply cannot keep saying Sent");
});

test("the setting is on by default and off hides the receipt and stops tracking", async t => {
  const on = createToolHarness("web", {
    presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }) },
  });
  const preferences = on.load("client/preferences.ts");
  assert.equal(preferences.DEFAULT_PREFERENCES.showAnswerReceipt, true);
  on.dispose();

  const f = fixture(t, { showReceipt: false });
  await send(f);
  assert.equal(f.live().length, 0, "switched off, a sent card leaves no button");
  assert.equal(f.receipt.__answerReceiptTrackingCount(), 0);
  assert.equal(f.receipt.__answerReceiptTimerCount(), 0);
});

test("the receipt speaks en, zh-CN and ja", async t => {
  const copy = {
    en: { sent: "Sent", quiet: "No new activity for 10 minutes", open: "Open conversation" },
    "zh-CN": { sent: "已发送", quiet: "10 分钟没有新活动", open: "打开对话" },
    ja: { sent: "送信済み", quiet: "10 分間新しい動きがありません", open: "会話を開く" },
  };
  for (const [locale, expected] of Object.entries(copy)) {
    const f = fixture(t, { locale });
    await send(f);
    let tree = f.draw();
    assert.equal(statusText(f, tree), expected.sent, locale);
    f.clock.tick(600_000);
    await f.controller.refresh();
    tree = f.draw();
    assert.equal(statusText(f, tree), expected.quiet, locale);
    assert.equal(f.h.text(byId(f.h, tree, "option-receipt-open")), expected.open, locale);
  }
});

test("two cards share one quiet timer", async t => {
  const h = createToolHarness("web", { locale: "en" });
  const receipt = h.load("client/answer-receipt.ts");
  const clock = manualClock(Date.now());
  receipt.__setAnswerReceiptClockForTests({
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  });
  const now = clock.now();
  receipt.observeAnswerReceipt({ agentId: "a", at: 10, sendState: "sent", sentAt: now, status: "idle", lastActivityAt: null });
  receipt.observeAnswerReceipt({ agentId: "b", at: 20, sendState: "sent", sentAt: now + 100, status: "idle", lastActivityAt: null });
  assert.equal(receipt.__answerReceiptTrackingCount(), 2);
  assert.equal(receipt.__answerReceiptTimerCount(), 1, "one timer for every card");
  receipt.__setAnswerReceiptClockForTests(null);
  h.unmount();
  h.dispose();
});

test("the settings page offers the receipt switch in every language", async t => {
  const labels = {
    en: "Show whether the agent picked up my answer",
    "zh-CN": "显示 agent 是否已接上我的回答",
    ja: "エージェントが回答を受け取ったかを表示",
  };
  for (const [locale, label] of Object.entries(labels)) {
    const h = createToolHarness("web", {
      locale,
      settingsPage: true,
      presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }) },
    });
    await new Promise(setImmediate);
    const Page = h.load("client/settings-page.tsx").ClearChatSettingsPage;
    const tree = h.draw({ type: Page, props: { theme: { colors: {} } } });
    assert.ok(h.text(tree).includes(label), `${locale}: ${label}`);
    const switches = h.nodes(tree, node => node.props.accessibilityRole === "switch");
    assert.equal(switches.length, 11, `${locale}: eleven switches`);
    const receipt = switches.filter(node => node.props.accessibilityLabel === label);
    assert.equal(receipt.length, 1, `${locale}: the receipt switch`);
    assert.equal(receipt[0].props["aria-checked"], true, `${locale}: on by default`);
    h.unmount();
    h.dispose();
  }
});
