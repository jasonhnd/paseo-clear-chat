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
    preferences: { showAnswerCard: true, sendHold: false, ...options.preferences },
    useComposers: options.useComposers,
  });
  const s = h.load("client/option-session.ts");
  const receipt = h.load("client/answer-receipt.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  const clock = manualClock(Date.now());
  receipt.__setAnswerReceiptClockForTests({
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  });
  t.after(() => {
    receipt.__setAnswerReceiptClockForTests(null);
    h.unmount();
    h.dispose();
  });
  const draw = (agentId = "a", at = 10) => h.draw(
    { type: Card, props: { agentId, at, tokens: h.tokens } },
    `card-${agentId}-${at}`,
  );
  return { h, s, receipt, clock, sent, agents, draw };
}

test("the card says Sent after the send and Picked up when the agent starts working", async t => {
  const f = fixture(t);
  await f.s.sendAnswer("a", 10);
  const sentAt = f.s.getOptionSessionAt("a", 10).sentAt;
  f.clock.setNow(sentAt);
  let tree = f.draw();
  assert.equal(statusText(f, tree), "Sent");

  f.agents.a.status = "running";
  const pickedAt = sentAt + 30_000;
  f.clock.setNow(pickedAt);
  tree = f.draw();
  assert.equal(statusText(f, tree), `Picked up at ${localClock(pickedAt)}`);
});

test("activity after the send counts even when the agent never leaves running", async t => {
  const startedBefore = Date.now() - 60_000;
  const f = fixture(t, { agents: { a: { status: "running", lastActivityAt: new Date(startedBefore).toISOString() } } });
  await f.s.sendAnswer("a", 10);
  const sentAt = f.s.getOptionSessionAt("a", 10).sentAt;
  f.clock.setNow(sentAt);
  let tree = f.draw();
  assert.equal(statusText(f, tree), "Sent", "the run predates the answer");

  const pickedAt = sentAt + 5_000;
  f.agents.a.lastActivityAt = new Date(pickedAt).toISOString();
  f.clock.setNow(pickedAt);
  tree = f.draw();
  assert.equal(statusText(f, tree), `Picked up at ${localClock(pickedAt)}`);
});

test("nothing is shown during the undo window or after Undo", async t => {
  const f = fixture(t, { preferences: { sendHold: true } });
  assert.equal(f.s.startSendHold("a", 10, 5_000), true);
  let tree = f.draw();
  assert.equal(byId(f.h, tree, "option-receipt"), undefined, "the undo window claims nothing");
  assert.equal(f.s.cancelSendHold("a", 10), true);
  tree = f.draw();
  assert.equal(byId(f.h, tree, "option-receipt"), undefined, "an undone send leaves no receipt");
  await new Promise(setImmediate);
  assert.deepEqual(f.sent, []);
});

test("nine minutes fifty-nine is still Sent; ten minutes offers the quiet note and Open conversation", async t => {
  const focusCalls = [];
  const f = fixture(t, {
    useComposers: () => [{ prompt: "", insertText() {}, focus: async () => { focusCalls.push("focus"); } }],
  });
  await f.s.sendAnswer("a", 10);
  const sentAt = f.s.getOptionSessionAt("a", 10).sentAt;
  f.clock.setNow(sentAt);
  let tree = f.draw();
  assert.equal(statusText(f, tree), "Sent");

  f.clock.setNow(sentAt + 599_000);
  tree = f.draw();
  assert.equal(statusText(f, tree), "Sent", "nine minutes fifty-nine is not ten minutes");
  assert.equal(byId(f.h, tree, "option-receipt-open"), undefined);

  f.clock.tick(1_000);
  tree = f.draw();
  assert.equal(statusText(f, tree), "No new activity for 10 minutes");
  const open = byId(f.h, tree, "option-receipt-open");
  assert.ok(open, "the quiet note offers the conversation");
  assert.equal(f.h.text(open), "Open conversation");
  open.props.onPress();
  assert.deepEqual(focusCalls, ["focus"]);
});

test("an agent error or a closed conversation is repeated as reported", async t => {
  const f = fixture(t);
  await f.s.sendAnswer("a", 10);
  f.clock.setNow(f.s.getOptionSessionAt("a", 10).sentAt);
  f.agents.a.status = "error";
  assert.equal(statusText(f, f.draw()), "The agent reported an error");
  f.agents.a.status = "closed";
  assert.equal(statusText(f, f.draw()), "This conversation is closed");
});

test("unmounting the card clears the quiet timer", async t => {
  const f = fixture(t);
  await f.s.sendAnswer("a", 10);
  f.clock.setNow(f.s.getOptionSessionAt("a", 10).sentAt);
  f.draw();
  assert.equal(f.receipt.__answerReceiptTrackingCount(), 1);
  assert.equal(f.receipt.__answerReceiptTimerCount(), 1);
  f.h.unmount();
  assert.equal(f.receipt.__answerReceiptTrackingCount(), 0);
  assert.equal(f.receipt.__answerReceiptTimerCount(), 0);
});

test("two cards share one quiet timer", async t => {
  const f = fixture(t, { agents: { a: { status: "idle" }, b: { status: "idle" } } });
  f.s.publishAssistantReply("b", { at: 20, text: reply });
  f.s.choose("b", 0, "A");
  f.s.choose("b", 1, "B");
  await f.s.sendAnswer("a", 10);
  await f.s.sendAnswer("b", 20);
  f.clock.setNow(f.s.getOptionSessionAt("a", 10).sentAt);
  f.draw("a", 10);
  f.draw("b", 20);
  assert.equal(f.receipt.__answerReceiptTrackingCount(), 2);
  assert.equal(f.receipt.__answerReceiptTimerCount(), 1, "one timer for every card");
});

test("the setting is on by default and off hides the receipt and stops tracking", async t => {
  const on = createToolHarness("web", {
    presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }) },
  });
  const preferences = on.load("client/preferences.ts");
  assert.equal(preferences.DEFAULT_PREFERENCES.showAnswerReceipt, true);
  on.dispose();

  const f = fixture(t, { preferences: { showAnswerReceipt: false } });
  await f.s.sendAnswer("a", 10);
  f.clock.setNow(f.s.getOptionSessionAt("a", 10).sentAt);
  const tree = f.draw();
  assert.equal(byId(f.h, tree, "option-receipt"), undefined);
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
    await f.s.sendAnswer("a", 10);
    const sentAt = f.s.getOptionSessionAt("a", 10).sentAt;
    f.clock.setNow(sentAt);
    let tree = f.draw();
    assert.equal(statusText(f, tree), expected.sent, locale);
    f.clock.tick(600_000);
    tree = f.draw();
    assert.equal(statusText(f, tree), expected.quiet, locale);
    assert.equal(f.h.text(byId(f.h, tree, "option-receipt-open")), expected.open, locale);
  }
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
    assert.equal(switches.length, 4, `${locale}: four switches`);
    const receipt = switches.filter(node => node.props.accessibilityLabel === label);
    assert.equal(receipt.length, 1, `${locale}: the receipt switch`);
    assert.equal(receipt[0].props["aria-checked"], true, `${locale}: on by default`);
    h.unmount();
    h.dispose();
  }
});
