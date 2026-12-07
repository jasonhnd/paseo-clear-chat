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
  const data = options.data ?? {};
  s.setAnswerDraftStore({ read: key => data[key], write: (key, value) => { data[key] = value; }, clear: key => { delete data[key]; } });
  s.setOptionSender(options.sender ?? (async () => {}), options.trackOutcome === true);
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
    h, s, receipt, clock, agents, controller, registrations, focusState, draw, data,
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
  assert.ok(byId(f.h, tree, "option-followup-add-note"), "the strip opens the answered card");

  f.agents.a.status = "running";
  const pickedAt = f.clock.now() + 30_000;
  f.clock.setNow(pickedAt);
  await f.controller.refresh();
  assert.equal(f.label(f.live()[0]), "Picked up");
  tree = f.draw();
  assert.equal(statusText(f, tree), `Picked up at ${localClock(pickedAt)}`);

  f.clock.tick(10_000);
  await f.controller.refresh();
  assert.equal(f.label(f.live()[0]), "Answered", "the pickup note has ten seconds and then gives way to the card");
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
  assert.equal(byId(f.h, f.draw(), "option-receipt"), undefined, "close removes the receipt");
  assert.equal(f.label(f.live()[0]), "Answered");

  f.focusState.current = { workspaceId: "w1", agentId: "b" };
  await f.controller.refresh();
  assert.equal(f.live().length, 0, "b has no receipt of its own");
  f.focusState.current = { workspaceId: "w1", agentId: "a" };
  await f.controller.refresh();
  assert.equal(byId(f.h, f.draw(), "option-receipt"), undefined, "a closed receipt stays closed");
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
  assert.equal(f.label(f.live()[0]), "Answered", "a newer prose reply cannot keep saying Sent");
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
  assert.equal(f.label(f.live()[0]), "Answered", "the card remains accessible without a receipt");
  assert.equal(byId(f.h, f.draw(), "option-receipt"), undefined);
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
    assert.equal(switches.length, 12, `${locale}: twelve switches`);
    const receipt = switches.filter(node => node.props.accessibilityLabel === label);
    assert.equal(receipt.length, 1, `${locale}: the receipt switch`);
    assert.equal(receipt[0].props["aria-checked"], true, `${locale}: on by default`);
    h.unmount();
    h.dispose();
  }
});

const terminal = (kind, overrides = {}) => ({
  turnId: "turn-1", kind, at: new Date(2026, 0, 1, 18, 52).getTime(),
  files: 2, commands: 3, failed: 1, failedCommands: 1, ...overrides,
});

function deliver(f, outcome, overrides = {}) {
  const messageId = f.s.getOptionSessionAt("a", 10).sentMessageId;
  assert.ok(messageId, "the card issued a correlation ID");
  f.s.receiveAnswerOutcome({ agentId: "a", messageId, outcome, ...overrides });
}

test("file names do not change the composer receipt copy or the pickup timer", async t => {
  const f = fixture(t, { trackOutcome: true });
  await send(f);
  f.agents.a.status = "running";
  await f.controller.refresh();
  f.clock.tick(9_999);
  await f.controller.refresh();
  assert.match(statusText(f, f.draw()), /^Picked up at /);
  f.clock.tick(1);
  await f.controller.refresh();
  assert.equal(byId(f.h, f.draw(), "option-receipt"), undefined);

  deliver(f, terminal("completed", { filePaths: ["src/one.ts", "src/two.ts"] }));
  await f.controller.refresh();
  assert.equal(statusText(f, f.draw()), "Done 18:52 · 2 files · 3 commands (1 failed)");
});

for (const sendMode of ["whole-card", "partial"]) {
  test(`a ${sendMode} send shows its terminal receipt even with an older unanswered card`, async t => {
    const sent = [];
    const f = fixture(t, { trackOutcome: true, sendHold: true, sender: async (_agentId, text) => { sent.push(text); } });
    // One turn can publish two cards without a user message between them.
    f.s.publishAssistantReply("a", { at: 5, text: reply });
    const partial = sendMode === "partial";
    if (partial) f.s.clearChoice("a", 1, 10);
    const startHold = partial ? f.s.startPartialSendHold : f.s.startSendHold;
    assert.equal(startHold("a", 10), true);
    await f.s.sendHeldAnswer("a", 10);
    assert.deepEqual(sent, [partial ? "1A" : "1A 2B"]);
    f.clock.setNow(f.s.getOptionSessionAt("a", 10).sentAt);
    f.s.publishUserMessage("a", 11, sent[0]);
    f.s.publishAssistantReply("a", { at: 20, text: "The work is complete." });
    deliver(f, terminal("completed"));
    await f.controller.refresh();
    assert.equal(f.s.getOptionSessionAt("a", 5).sendState, "idle");
    assert.equal(f.live().length, 1, "the older card cannot open and must not block the receipt pill");
    assert.equal(f.icon(f.live()[0]), "Check");
    assert.equal(statusText(f, f.draw()), "Done 18:52 · 2 files · 3 commands (1 failed)");
  });
}

test("dismissing a newer answer card does not bring back an older terminal receipt", async t => {
  const f = fixture(t, { trackOutcome: true });
  await send(f);
  deliver(f, terminal("completed"));
  await f.controller.refresh();
  assert.equal(statusText(f, f.draw()), "Done 18:52 · 2 files · 3 commands (1 failed)");

  f.s.publishAssistantReply("a", { at: 30, text: reply });
  await f.controller.refresh();
  assert.ok(byId(f.h, f.draw(), "option-card"));
  f.s.dismiss("a", 30);
  await f.controller.refresh();
  assert.equal(f.live().length, 0, "the previous reply's receipt cannot reclaim the pill");
  assert.equal(byId(f.h, f.draw(), "option-receipt"), undefined);
});

test("the terminal receipt returns after pickup fades and survives a reload", async t => {
  const f = fixture(t, { trackOutcome: true });
  f.s.setAnswerDraftStore({
    read: key => f.data[key],
    write: (key, draft) => {
      const next = typeof draft === "function" ? draft(f.data[key]) : draft;
      if (next !== undefined) f.data[key] = next;
    },
  });
  await send(f);
  f.agents.a.status = "running";
  await f.controller.refresh();
  f.clock.tick(10_000);
  await f.controller.refresh();
  assert.equal(byId(f.h, f.draw(), "option-receipt"), undefined);

  deliver(f, terminal("completed"));
  f.s.publishAssistantReply("a", { at: 20, text: "A later reply with no questions." });
  await f.controller.refresh();
  assert.equal(f.receipt.__answerReceiptTimerCount(), 0);
  assert.equal(statusText(f, f.draw()), "Done 18:52 · 2 files · 3 commands (1 failed)");

  await new Promise(resolve => setTimeout(resolve, 0));
  const schema = f.h.load("shared/settings.ts").presentationSettings.schema;
  const data = schema.parse({ answerDrafts: f.data }).answerDrafts;
  const stored = data[f.s.answerDraftKey("a", 10)].sentAnswer;
  assert.deepEqual(stored.outcome, terminal("completed"));
  const restored = fixture(t, { data });
  await restored.controller.refresh();
  assert.equal(statusText(restored, restored.draw()), "Done 18:52 · 2 files · 3 commands (1 failed)");

  const legacy = structuredClone(data);
  delete legacy[f.s.answerDraftKey("a", 10)].sentAnswer.outcome;
  delete legacy[f.s.answerDraftKey("a", 10)].sentAnswer.messageId;
  const old = fixture(t, { data: schema.parse({ answerDrafts: legacy }).answerDrafts });
  await old.controller.refresh();
  assert.equal(statusText(old, old.draw()), "Sent", "old drafts keep the original receipt");

  const malformed = structuredClone(data);
  malformed[f.s.answerDraftKey("a", 10)].sentAnswer.outcome = { kind: "completed", files: -1 };
  const degraded = schema.parse({ answerDrafts: malformed }).answerDrafts[f.s.answerDraftKey("a", 10)].sentAnswer;
  assert.equal(degraded.outcome, undefined);
  assert.equal(degraded.text, stored.text, "bad optional data must not discard the sent answer");
});

test("a fast outcome waits for send confirmation and later unrelated turns cannot replace it", async t => {
  let confirm;
  const f = fixture(t, { trackOutcome: true, sender: () => new Promise(resolve => { confirm = resolve; }) });
  const sending = f.s.sendAnswer("a", 10);
  await new Promise(setImmediate);
  deliver(f, terminal("canceled"));
  await f.controller.refresh();
  assert.equal(f.s.getOptionSessionAt("a", 10).sentOutcome, undefined);
  assert.equal(byId(f.h, f.draw(), "option-receipt"), undefined);
  confirm();
  await sending;
  await f.controller.refresh();
  assert.equal(statusText(f, f.draw()), "Canceled");

  deliver(f, terminal("completed", { turnId: "later" }));
  deliver(f, terminal("failed", { turnId: "other-agent" }), { agentId: "b" });
  deliver(f, terminal("failed", { turnId: "different-send" }), { messageId: "clear-chat-answer:10:different" });
  await f.controller.refresh();
  assert.equal(f.s.getOptionSessionAt("a", 10).sentOutcome.turnId, "turn-1");
  assert.equal(statusText(f, f.draw()), "Canceled");
});

test("outcomes respect dismissal, newer cards and the receipt setting", async t => {
  const dismissed = fixture(t, { trackOutcome: true });
  await send(dismissed);
  byId(dismissed.h, dismissed.draw(), "option-receipt-close").props.onPress();
  deliver(dismissed, terminal("completed"));
  await dismissed.controller.refresh();
  assert.equal(byId(dismissed.h, dismissed.draw(), "option-receipt"), undefined);

  const replaced = fixture(t, { trackOutcome: true });
  await send(replaced);
  replaced.s.publishAssistantReply("a", { at: 30, text: reply });
  deliver(replaced, terminal("completed"));
  await replaced.controller.refresh();
  assert.ok(byId(replaced.h, replaced.draw(), "option-card"));
  assert.equal(byId(replaced.h, replaced.draw(), "option-receipt"), undefined);

  const disabled = fixture(t, { trackOutcome: true, showReceipt: false });
  await send(disabled);
  assert.equal(disabled.s.getOptionSessionAt("a", 10).sentMessageId, undefined);
  assert.equal(byId(disabled.h, disabled.draw(), "option-receipt"), undefined);
});

test("long, silent work still reports only a lack of new activity", async t => {
  const f = fixture(t, { trackOutcome: true, agents: { a: { status: "running" } } });
  await send(f);
  f.clock.tick(600_000);
  await f.controller.refresh();
  assert.equal(statusText(f, f.draw()), "No new activity for 10 minutes");
  assert.equal(f.s.getOptionSessionAt("a", 10).sentOutcome, undefined);
});

test("terminal summaries localize counts, errors and cancellations", async t => {
  const copy = {
    en: ["Done 18:52 · 1 file · 0 commands · 1 tool failed", "Failed: Timed out", "Canceled"],
    "zh-CN": ["18:52 完成 · 1 个文件 · 0 条命令 · 1 个工具调用失败", "失败：Timed out", "已取消"],
    ja: ["18:52 完了 · ファイル 1 件 · コマンド 0 件 · ツール呼び出し 1 件が失敗", "失敗：Timed out", "キャンセル済み"],
  };
  for (const [locale, expected] of Object.entries(copy)) {
    const cases = [terminal("completed", { files: 1, commands: 0, failedCommands: 0 }), terminal("failed", { error: "Timed out" }), terminal("canceled")];
    for (const [index, outcome] of cases.entries()) {
      const f = fixture(t, { locale, trackOutcome: true });
      await send(f);
      deliver(f, outcome);
      await f.controller.refresh();
      assert.equal(statusText(f, f.draw()), expected[index], locale);
    }
  }
});

test("a late outcome cannot overwrite a newer saved answer for the same card", async t => {
  let revision = 0;
  let values = { preferences: {}, legacyMigrated: true, answerDrafts: {} };
  const rpc = async (contract, input) => {
    if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values };
    assert.equal(input.revision, String(revision));
    revision += 1;
    values = input.values;
    return { status: "saved", revision: String(revision), values };
  };
  const h = createToolHarness("web", { mountClient: false, presentationHost: { rpc } });
  t.after(() => h.dispose());
  const prefs = h.load("client/preferences.ts");
  const s = h.load("client/option-session.ts");
  await prefs.initializeEnhancerPreferences(rpc);
  s.setOptionSender(async () => {}, true);
  s.setAnswerDraftStore({
    read: prefs.getStoredAnswerDraft, write: prefs.storeAnswerDraft, writeOutcome: prefs.storeAnswerOutcome,
  });
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  await s.sendAnswer("a", 10);
  const key = s.answerDraftKey("a", 10);
  await new Promise(resolve => setTimeout(resolve, 0));
  const stored = values.answerDrafts[key];
  assert.equal(stored.sentAnswer.text, "1A 2B");
  const newer = { ...stored, activeQuestion: 1, choices: { 0: "B" },
    sentAnswer: { text: "1B", choices: { 0: "B" }, sentAt: 50, answerAt: 51, messageId: "clear-chat-answer:10:newer" } };
  await prefs.storeAnswerDraft(key, newer);

  deliver({ s }, terminal("completed"));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(values.answerDrafts[key], newer);
});

test("an outcome patch retries a settings conflict without touching a replacement answer", async t => {
  const h = createToolHarness("web", { mountClient: false, presentationHost: {} });
  t.after(() => h.dispose());
  const prefs = h.load("client/preferences.ts");
  const messageId = "clear-chat-answer:10:original";
  const original = { text: "1A", sentAt: 20, answerAt: 21, choices: { 0: "A" }, messageId };
  const newer = { text: "1B", sentAt: 30, answerAt: 31, choices: { 0: "B" }, messageId: "clear-chat-answer:10:newer" };
  const draft = { schema: 1, choices: {}, customDrafts: {}, customOpen: {}, activeQuestion: 1, block: "kept" };
  let values = { preferences: {}, legacyMigrated: true, answerDrafts: {
    card: { ...draft, sentAnswer: original },
    matched: { ...draft, sentAnswer: original },
  } };
  let revision = 0;
  let writes = 0;
  await prefs.initializeEnhancerPreferences(async (contract, input) => {
    if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values };
    writes += 1;
    assert.equal(input.revision, String(revision));
    revision += 1;
    if (writes === 1) {
      values.answerDrafts.card = { ...draft, sentAnswer: newer };
      return { status: "conflict", error: "stale revision" };
    }
    values = input.values;
    return { status: "saved", revision: String(revision), values };
  });
  const outcome = terminal("completed");
  await prefs.storeAnswerOutcome("card", messageId, outcome);
  assert.deepEqual(values.answerDrafts.card, { ...draft, sentAnswer: newer });
  assert.equal(writes, 1, "no retry write after the fresh read discovers a different send");
  await prefs.storeAnswerOutcome("matched", messageId, outcome);
  assert.deepEqual(values.answerDrafts.matched, { ...draft, sentAnswer: { ...original, outcome } });
  assert.equal(writes, 2);
  await prefs.storeAnswerOutcome("matched", messageId, terminal("canceled"));
  await prefs.storeAnswerOutcome("missing", messageId, outcome);
  assert.equal(writes, 2, "the first result wins and a patch cannot create a draft");
});

test("a receipt with no exact file total keeps command and failure counts in every locale", async t => {
  for (const [locale, copy] of Object.entries({
    en: "Done 18:52 · 3 commands (1 failed)",
    "zh-CN": "18:52 完成 · 3 条命令（1 条失败）",
    ja: "18:52 完了 · コマンド 3 件（1 件失敗）",
  })) {
    const f = fixture(t, { locale, trackOutcome: true });
    await send(f);
    deliver(f, terminal("completed", { files: undefined }));
    await f.controller.refresh();
    assert.equal(statusText(f, f.draw()), copy, locale);
  }
});
