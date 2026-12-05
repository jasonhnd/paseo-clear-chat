const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const askedAt = Date.UTC(2026, 0, 10, 12);
const now = askedAt + 60_000;
const question = "1) Which plan?\nA. Basic\nB. Pro\nC. Team\n\nReply: A";
const nextQuestion = "1) Which date?\nA. Monday\nB. Tuesday\n\nReply: A";
const flush = () => new Promise(setImmediate);

function fixture(t, { locale = "en", undo = true, queue = false } = {}) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  const agent = { status: "idle", archivedAt: null };
  const calls = [];
  const drafts = new Map();
  const withdrawals = [];
  const queued = new Map();
  const timeline = [];
  const handle = {
    id: "a",
    get status() { return agent.status; },
    get archivedAt() { return agent.archivedAt; },
    refresh: async () => ({ agent }),
    timeline: { refetch: async () => ({ agentId: "a", entries: timeline, hasOlder: false }) },
    queue: {
      list: async () => ({ items: [...queued.values()] }),
      withdraw: async id => {
        withdrawals.push(id);
        return { withdrawn: queued.delete(id) };
      },
    },
    async send(text, options) {
      calls.push({ text, id: options.messageId, behavior: options.activeTurnBehavior });
      queued.set(options.messageId, { id: options.messageId, text });
    },
  };
  const h = createToolHarness("ios", { mountClient: false, locale, agents: { a: agent },
    preferences: { sendHold: undo, showAnswerReceipt: false, textScale: 1.5 } });
  const s = h.load("client/option-session.ts");
  s.setAnswerDraftStore({ read: key => drafts.get(key), write: (key, value) => drafts.set(key, value) });
  s.setOptionSender(async (_agentId, text, id) => { calls.push({ text, id }); }, false, queue ? () => handle : undefined);
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const Content = h.load("client/components/answer-pill-content.tsx").AnswerPillContent;
  const props = { agentId: "a", at: askedAt, tokens: h.tokens };
  const draw = () => h.draw({ type: Card, props });
  const drawPill = () => h.draw({ type: Content, props: {
    context: "agent", agentId: "a", workspaceId: "w", theme: { colors: {} }, close() {},
  } }, "pill");
  const find = (id, tree = draw()) => h.nodes(tree, node => node.props.testID === id)[0];
  const press = id => {
    const control = find(id);
    assert.ok(control, id);
    assert.notEqual(control.props.disabled, true, id);
    control.props.onPress();
  };
  const tick = async ms => { t.mock.timers.tick(ms); await flush(); };
  const publish = (at = askedAt, text = question) => s.publishAssistantReply("a", { at, text });
  const current = () => s.getOptionSessionAt("a", askedAt);
  const finishOriginal = async () => {
    publish();
    s.choose("a", 0, "A");
    await s.sendAnswer("a");
    s.publishUserMessage("a", now - 1, calls[0].text);
    await tick(0);
    return structuredClone(drafts.get(s.answerDraftKey("a", askedAt)).sentAnswer);
  };
  t.after(() => { h.unmount(); s.abortSendHolds(); h.dispose(); });
  return { h, s, agent, calls, drafts, timeline, queued, withdrawals, publish, drawPill, find, press, tick, current, finishOriginal };
}

test("only the last card with its own confirmed send offers follow-ups, even with receipts off", async t => {
  const f = fixture(t);
  f.publish();
  assert.equal(f.find("option-followup-add-note"), undefined);
  f.s.choose("a", 0, "A");
  f.press("option-send");
  assert.ok(f.find("option-send-hold"));
  assert.equal(f.find("option-followup-change"), undefined);
  await f.tick(5_000);
  await f.tick(100);
  assert.deepEqual(f.calls.map(call => call.text), ["1A"]);
  assert.equal(f.find("option-row-B").props.onPress, undefined);
  assert.equal(f.h.text(f.find("option-followup-add-note")), "Add a note");
  assert.equal(f.h.text(f.find("option-followup-change")), "Change answer");
  assert.ok(f.find("option-followup-add-note", f.drawPill()), "the composer pill can reopen the card");
  f.publish(askedAt + 2_000, "The initial plan is ready.");
  assert.ok(f.find("option-followup-change", f.drawPill()), "ordinary prose is not a newer question");
  f.publish(askedAt + 3_000, nextQuestion);
  f.s.dismiss("a", askedAt + 3_000);
  assert.equal(f.find("option-followup-add-note"), undefined);
  assert.equal(f.find("option-followup-change"), undefined);
  assert.ok(f.find("option-ended-message"));
});

test("a chat-typed answer does not enable post-send actions", t => {
  const f = fixture(t);
  f.publish();
  f.s.publishUserMessage("a", askedAt + 1, "1A");
  assert.equal(f.current().readOnly, true);
  assert.equal(f.find("option-followup-add-note"), undefined);
  assert.equal(f.find("option-followup-change"), undefined);
});

for (const ended of ["closed", "archived", "newer question"]) {
  test(`follow-ups cannot be sent after ${ended} even if already on hold`, async t => {
    const f = fixture(t, { queue: true });
    await f.finishOriginal();
    f.press("option-followup-add-note");
    f.find("option-followup-note-input").props.onChangeText("Do not send after the card has ended.");
    f.press("option-followup-note-send");
    if (ended === "closed") f.agent.status = "closed";
    else if (ended === "archived") f.agent.archivedAt = new Date().toISOString();
    else f.publish(now + 1, nextQuestion);
    await f.tick(5_000);
    assert.deepEqual(f.calls.map(call => call.text), ["1A"]);
    assert.equal(f.find("option-followup-add-note"), undefined);
    assert.equal(f.find("option-followup-change"), undefined);
    assert.ok(f.find("option-ended-message"));
  });
}

const copies = {
  en: ["Add a note", "Change answer", "Note: 1B is only a reference", "Change to: 1A,C"],
  "zh-CN": ["补充说明", "改选", "补充：1B is only a reference", "改成：1A,C"],
  ja: ["補足を追加", "回答を変更", "補足：1B is only a reference", "変更：1A,C"],
};

for (const [locale, [add, change, noteText, changeText]] of Object.entries(copies)) {
  test(`${locale}: note and change each require a new send and preserve the original record`, async t => {
    const f = fixture(t, { locale, undo: false });
    const original = await f.finishOriginal();
    assert.equal(f.h.text(f.find("option-followup-add-note")), add);
    assert.equal(f.h.text(f.find("option-followup-change")), change);

    f.press("option-followup-add-note");
    const input = f.find("option-followup-note-input");
    assert.equal(input.props.multiline, false);
    assert.equal(input.props.style.fontSize, f.h.tokens.fs(13));
    input.props.onChangeText("  ");
    const emptySend = f.find("option-followup-note-send");
    assert.equal(emptySend.props.disabled, true);
    emptySend.props.onPress();
    assert.equal(f.find("option-send-hold"), undefined);
    assert.equal(f.calls.length, 1);
    input.props.onChangeText("  1B is only a reference  ");
    const send = f.find("option-followup-note-send").props.onPress;
    send();
    send();
    assert.ok(f.find("option-send-hold"));
    await f.tick(4_999);
    assert.equal(f.calls.length, 1);
    await f.tick(1);
    assert.equal(f.calls[1].text, noteText);
    assert.match(f.calls[1].id, /^clear-chat-note:/);
    assert.equal(f.current().answeredText, "1A");

    f.press("option-followup-change");
    assert.equal(f.calls.length, 2);
    assert.equal(f.find("option-row-A").props.disabled, false);
    f.press("option-multi-toggle");
    f.press("option-row-C");
    f.press("option-send");
    f.press("option-hold-undo");
    assert.equal(f.find("option-row-C").props.accessibilityState.checked, true);
    assert.equal(f.find("option-send-hold"), undefined);
    await f.tick(5_000);
    assert.equal(f.calls.length, 2);
    f.press("option-send");
    const sendNow = f.find("option-hold-send").props.onPress;
    sendNow();
    sendNow();
    await f.tick(5_000);
    assert.deepEqual(f.calls.map(call => call.text), ["1A", noteText, changeText]);
    assert.match(f.calls[2].id, /^clear-chat-change:/);
    assert.equal(f.current().answeredText, "1A");
    assert.deepEqual(f.drafts.get(f.s.answerDraftKey("a", askedAt)).sentAnswer, original);

    const entry = (type, at, text, fields) => ({
      timestamp: new Date(at).toISOString(), seqStart: at, item: { type, text, ...fields },
    });
    const prose = Array.from({ length: 5 }, (_, index) =>
      entry("assistant_message", now + 10 + index, "A prose reply after the original send."));
    const hostRows = [
      entry("assistant_message", askedAt, question),
      entry("user_message", now, "1A", { messageId: "original" }),
      ...prose,
      entry("user_message", now + 20, noteText, { messageId: "note", clientMessageId: f.calls[1].id }),
      entry("user_message", now + 30, changeText, { clientMessageId: f.calls[2].id }),
    ];
    const { readTurns, decisionsOfConversation } = f.h.load("server/decision-scan.ts");
    const host = { agents: { ref: () => ({ timeline: { refetch: async ({ direction }) => direction === "tail"
      ? { entries: hostRows.slice(2), hasOlder: true, startCursor: { epoch: "e", seq: 2 } }
      : { entries: hostRows.slice(0, 2), hasOlder: false } } }) } };
    const read = await readTurns(host.agents, "a", now + 10, 3);
    const rows = decisionsOfConversation({ id: "a" }, read.turns, now, now + 31);
    assert.deepEqual(rows.map(row => [row.at, row.messageId, row.questionTitle, row.letter, row.letters, row.text]), [
      [now, "original", "Which plan?", "A", undefined, "1A"],
      [now + 30, f.calls[2].id, "Which plan?", "A", ["A", "C"], changeText],
    ]);
    assert.notEqual(rows[0].key, rows[1].key);
  });
}

test("Undo and queue withdrawal restore the note, and a later intentional send has a fresh identity", async t => {
  const f = fixture(t, { queue: true });
  await f.finishOriginal();
  f.press("option-followup-add-note");
  f.find("option-followup-note-input").props.onChangeText("Keep this note");
  f.press("option-followup-note-send");
  f.press("option-hold-undo");
  await f.tick(5_000);
  assert.equal(f.calls.length, 1);
  assert.equal(f.find("option-followup-note-input").props.value, "Keep this note");

  f.agent.status = "running";
  f.find("option-followup-note-send");
  await flush();
  f.press("option-followup-note-send");
  await f.tick(5_000);
  assert.equal(f.calls[1].behavior, "queue");
  const withdraw = f.find("option-queue-withdraw").props.onPress;
  withdraw();
  withdraw();
  await flush();
  assert.deepEqual(f.withdrawals, [f.calls[1].id]);
  assert.equal(f.find("option-followup-note-input").props.value, "Keep this note");

  f.press("option-followup-note-send");
  await f.tick(5_000);
  assert.equal(f.calls[2].behavior, "queue");
  assert.notEqual(f.calls[2].id, f.calls[1].id);
  f.queued.clear();
  f.timeline.push({ timestamp: new Date().toISOString(), item: { type: "user_message", clientMessageId: f.calls[2].id } });
  await f.tick(2_000);
  assert.equal(f.current().sendState, "sent");
  assert.equal(f.current().answeredText, "1A");
  assert.ok(f.find("option-followup-add-note"));
});
