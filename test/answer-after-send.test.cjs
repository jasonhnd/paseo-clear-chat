const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const askedAt = Date.UTC(2026, 0, 10, 12);
const now = askedAt + 60_000;
const question = "1) Which plan?\nA. Basic\nB. Pro\nC. Team\n\nReply: A";
const nextQuestion = "1) Which date?\nA. Monday\nB. Tuesday\n\nReply: A";
const flush = () => new Promise(setImmediate);

function fixture(t, { locale = "en", undo = true, queue = false, receipt = false, drafts = new Map(), keepTimers = false, reply = question, onSend, epoch, store } = {}) {
  if (!keepTimers) t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  const agent = { status: "idle", archivedAt: null };
  const calls = [];
  const withdrawals = [];
  const queued = new Map();
  const timeline = [];
  const handle = {
    id: "a",
    get status() { return agent.status; },
    get archivedAt() { return agent.archivedAt; },
    refresh: async () => ({ agent }),
    timeline: { refetch: async () => ({ agentId: "a", entries: timeline, hasOlder: false, epoch }) },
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
    preferences: { sendHold: undo, showAnswerReceipt: receipt, textScale: 1.5 } });
  const s = h.load("client/option-session.ts");
  s.setAnswerDraftStore(store ?? { read: key => drafts.get(key), write: (key, value) => drafts.set(key, value) });
  s.setOptionSender(async (_agentId, text, id) => { calls.push({ text, id }); await onSend?.(text); }, receipt, queue ? () => handle : undefined);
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
  const publish = (at = askedAt, text = reply) => s.publishAssistantReply("a", { at, text });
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
    assert.equal(f.current().answeredText, "1A", "the original receipt still belongs to 1A");
    assertAnswered(f, ["A", "C"], "1A,C");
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

function assertAnswered(f, letters, text, tree = f.drawPill()) {
  assert.ok(f.find("option-card", tree), "the answered card is open");
  for (const letter of ["A", "B", "C"]) {
    assert.equal(f.find(`option-row-${letter}`, tree).props.accessibilityState.checked, letters.includes(letter), letter);
  }
  assert.equal(f.h.text(f.find("option-answered", tree)), `Answered in the chat: ${text}`);
}

async function changeTo(f, letter) {
  f.press("option-followup-change");
  f.find("option-send");
  await flush();
  f.press(`option-row-${letter}`);
  f.press("option-send");
  await f.tick(5_000);
}

function echo(f, id, field = "clientMessageId", text = f.calls.at(-1).text) {
  f.timeline.push({ timestamp: new Date().toISOString(), item: { type: "user_message", text, [field]: id } });
}

test("an idle change updates the checkmark and summary without replacing the original receipt", async t => {
  const f = fixture(t, { receipt: true });
  const original = await f.finishOriginal();
  const before = f.current();
  assert.match(original.messageId, /^clear-chat-answer:/);
  await changeTo(f, "B");
  await f.tick(0);
  assert.deepEqual(f.calls.map(call => call.text), ["1A", "Change to: 1B"]);
  assert.match(f.calls[1].id, /^clear-chat-change:/);
  assertAnswered(f, ["B"], "1B");
  assert.equal(f.current().sentMessageId, original.messageId);
  assert.equal(f.current().sentAt, before.sentAt);
  assert.equal(f.current().answerAt, before.answerAt);
  assert.deepEqual(f.drafts.get(f.s.answerDraftKey("a", askedAt)).sentAnswer, original);
});

for (const field of ["clientMessageId", "messageId"]) {
  test(`a queued change ignores a same-text wrong ID and confirms on its exact ${field}`, async t => {
    const f = fixture(t, { queue: true, receipt: true });
    const original = await f.finishOriginal();
    const key = f.s.answerDraftKey("a", askedAt);
    const originalDraft = structuredClone(f.drafts.get(key));
    f.agent.status = "running";
    await changeTo(f, "B");
    const followup = f.calls[1];
    assert.equal(followup.behavior, "queue");
    assert.ok(f.find("option-queue-withdraw"), "the host acknowledged the queued change");
    assert.deepEqual(f.drafts.get(key), originalDraft);

    f.queued.clear();
    echo(f, original.messageId, field);
    await f.tick(2_000);
    assert.equal(f.current().sendState, "queued");
    assert.ok(f.find("option-send-unconfirmed"));
    assert.deepEqual(f.drafts.get(key), originalDraft);

    echo(f, followup.id, field);
    await f.tick(10_000);
    await f.tick(0);
    assert.equal(f.current().sendState, "sent");
    assertAnswered(f, ["B"], "1B");
    assert.deepEqual(f.calls.map(call => call.text), ["1A", "Change to: 1B"]);
    assert.equal(f.current().sentMessageId, original.messageId);
    assert.deepEqual(f.drafts.get(key).sentAnswer, original);
  });
}

test("withdrawing a queued change leaves the last confirmed selection in place", async t => {
  const f = fixture(t, { queue: true });
  await f.finishOriginal();
  await changeTo(f, "B");
  await f.tick(0);
  const key = f.s.answerDraftKey("a", askedAt);
  const confirmedDraft = structuredClone(f.drafts.get(key));
  f.agent.status = "running";
  await changeTo(f, "C");
  assert.ok(f.find("option-queue-withdraw"));
  f.press("option-queue-withdraw");
  await f.tick(0);
  assert.deepEqual(f.withdrawals, [f.calls[2].id]);
  assert.ok(f.find("option-card"));
  assert.equal(f.find("option-queue-status"), undefined);
  assert.ok(f.find("option-send"), "the editor is usable again");
  f.press("option-followup-cancel");
  echo(f, f.calls[2].id);
  await f.tick(10_000);
  assertAnswered(f, ["B"], "1B");
  assert.deepEqual(f.drafts.get(key), confirmedDraft);
});

test("a second change starts from the last confirmed choice and a note leaves it unchanged", async t => {
  const f = fixture(t);
  const original = await f.finishOriginal();
  await changeTo(f, "B");
  f.press("option-followup-change");
  assert.equal(f.find("option-row-B").props.accessibilityState.selected, true);
  assert.equal(f.find("option-row-A").props.accessibilityState.selected, false);
  f.press("option-row-C");
  f.press("option-send");
  await f.tick(5_000);
  assertAnswered(f, ["C"], "1C");

  f.press("option-followup-add-note");
  f.find("option-followup-note-input").props.onChangeText("1A is not my new answer");
  assertAnswered(f, ["C"], "1C");
  f.press("option-followup-note-send");
  await f.tick(5_000);
  await f.tick(0);
  assertAnswered(f, ["C"], "1C");
  assert.deepEqual(f.calls.map(call => call.text), ["1A", "Change to: 1B", "Change to: 1C", "Note: 1A is not my new answer"]);
  assert.notEqual(f.calls[1].id, f.calls[2].id);
  assert.deepEqual(f.drafts.get(f.s.answerDraftKey("a", askedAt)).sentAnswer, original);
});

test("a confirmed change survives settings serialization and a fresh client reopening the card", async t => {
  const f = fixture(t);
  const original = await f.finishOriginal();
  await changeTo(f, "B");
  await f.tick(0);
  const key = f.s.answerDraftKey("a", askedAt);
  const schema = f.h.load("shared/settings.ts").answerDraftSchema;
  const saved = schema.parse(JSON.parse(JSON.stringify(f.drafts.get(key))));
  assert.deepEqual(saved.sentAnswer, original);
  f.h.unmount();
  f.s.abortSendHolds();

  const reloaded = fixture(t, { drafts: new Map([[key, saved]]), keepTimers: true });
  reloaded.s.publishUserMessage("a", now - 1, "1A");
  reloaded.s.publishUserMessage("a", now + 5_000, "Change to: 1B");
  reloaded.publish();
  await reloaded.tick(0);
  assertAnswered(reloaded, ["B"], "1B");
  assert.deepEqual(reloaded.calls, []);

  const misplaced = { ...saved, confirmedChange: { ...saved.confirmedChange,
    messageId: `clear-chat-change:${askedAt + 1}:other-card` } };
  const wrongCard = fixture(t, { drafts: new Map([[key, misplaced]]), keepTimers: true });
  wrongCard.publish();
  assertAnswered(wrongCard, ["A"], "1A");
});

test("a changed Other answer restores the exact written body without changing the original", async t => {
  const f = fixture(t);
  const original = await f.finishOriginal();
  f.press("option-followup-change");
  f.press("option-row-D");
  f.find("option-custom-input").props.onChangeText("Use a custom plan");
  f.press("option-custom-confirm");
  f.press("option-send");
  await f.tick(5_000);
  await f.tick(0);
  const body = "1D\n\n1D：\nUse a custom plan";
  assert.equal(f.calls[1].text, `Change to: ${body}`);
  assertAnswered(f, [], body);
  assert.equal(f.find("option-row-D").props.accessibilityState.checked, true);
  assert.match(f.h.text(f.find("option-row-D")), /Use a custom plan/);
  const key = f.s.answerDraftKey("a", askedAt);
  const saved = f.h.load("shared/settings.ts").answerDraftSchema.parse(f.drafts.get(key));
  assert.deepEqual(saved.sentAnswer, original);
  const reloaded = fixture(t, { drafts: new Map([[key, saved]]), keepTimers: true });
  reloaded.publish();
  assertAnswered(reloaded, [], body);
  assert.equal(reloaded.find("option-row-D").props.accessibilityState.checked, true);
  assert.match(reloaded.h.text(reloaded.find("option-row-D")), /Use a custom plan/);
});


test("a confirmed change keeps the per-question notes carried by its message", async t => {
  const f = fixture(t, { reply: "1) Which plan?\nA. Basic\nB. Pro\n\n2) Which date?\nA. Monday\nB. Tuesday\n\nReply: A" });
  f.publish();
  f.s.choose("a", 0, "A");
  f.s.choose("a", 1, "B");
  f.s.setNote("a", 0, "pick carefully");
  f.s.setNote("a", 1, "only after review");
  await f.s.sendAnswer("a");
  await f.tick(0);
  const key = f.s.answerDraftKey("a", askedAt);
  const original = structuredClone(f.drafts.get(key).sentAnswer);
  assert.deepEqual(original.notes, { 0: "pick carefully", 1: "only after review" });
  f.press("option-followup-change");
  f.press("option-question-0");
  f.press("option-row-B");
  f.press("option-send");
  await f.tick(5_000);
  await f.tick(0);
  const body = "1B (pick carefully) 2B (only after review)";
  assert.deepEqual(f.calls.map(call => call.text), [original.text, `Change to: ${body}`]);
  assert.equal(f.h.text(f.find("option-answered")), `Answered in the chat: ${body}`);
  assert.deepEqual(f.drafts.get(key).sentAnswer, original);
  f.press("option-followup-change");
  f.press("option-question-0");
  assert.equal(f.h.text(f.find("option-note-text")), "pick carefully");
  f.press("option-question-1");
  assert.equal(f.h.text(f.find("option-note-text")), "only after review");
});

test("a rejected direct change does not replace the last confirmed answer", async t => {
  const f = fixture(t, { onSend(text) { if (text === "Change to: 1C") throw new Error("offline"); } });
  await f.finishOriginal();
  await changeTo(f, "B");
  await f.tick(0);
  const key = f.s.answerDraftKey("a", askedAt);
  const saved = structuredClone(f.drafts.get(key));
  await changeTo(f, "C");
  assert.equal(f.current().sendState, "idle");
  assert.match(f.current().error, /offline/);
  f.press("option-followup-cancel");
  assertAnswered(f, ["B"], "1B");
  assert.deepEqual(f.drafts.get(key), saved);
});

test("checking a stuck direct change requires the same message ID as its attempt", async t => {
  const epoch = "current-epoch";
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const f = fixture(t, { queue: true, epoch, onSend: text => text.startsWith("Change to: ") ? pending : undefined });
  await f.finishOriginal();
  const key = f.s.answerDraftKey("a", askedAt);
  const original = structuredClone(f.drafts.get(key));
  f.s.noteTimelineWindow("a", epoch, 8);
  await changeTo(f, "B");
  await f.tick(15_000);
  assert.equal(f.current().liveSendCheck, "timedOut");
  f.s.publishUserMessage("a", Date.now(), "Change to: 1B", { seq: 9, epoch });
  echo(f, "another-device");
  f.timeline[0].seqStart = 9;
  await f.s.checkStuckLiveSend("a", askedAt);
  assert.equal(f.current().liveSendCheck, "missed");
  assert.deepEqual(f.drafts.get(key), original);

  assert.equal(f.s.resendStuckLiveSend("a", askedAt), true);
  await f.tick(5_000);
  await f.tick(15_000);
  assert.equal(f.calls[2].id, f.calls[1].id, "the retry keeps the attempt identity");
  echo(f, f.calls[2].id, "messageId");
  f.timeline[1].seqStart = 10;
  await f.s.checkStuckLiveSend("a", askedAt);
  assertAnswered(f, ["B"], "1B");
  finish();
  await f.tick(0);
  assertAnswered(f, ["B"], "1B");
});

test("an older settings write for the same receipt cannot erase a newer confirmed change", async t => {
  const f = fixture(t, { receipt: true });
  await f.finishOriginal();
  const key = f.s.answerDraftKey("a", askedAt);
  const legacy = structuredClone(f.drafts.get(key));
  await changeTo(f, "B");
  await f.tick(0);
  const older = structuredClone(f.drafts.get(key));
  await changeTo(f, "C");
  await f.tick(0);
  const latest = structuredClone(f.drafts.get(key));

  let revision = 0;
  let values = { preferences: {}, legacyMigrated: true, answerDrafts: {} };
  const rpc = async (contract, input) => {
    if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values };
    assert.equal(input.revision, String(revision));
    values = structuredClone(input.values);
    return { status: "saved", revision: String(++revision), values };
  };
  const host = createToolHarness("ios", { mountClient: false, presentationHost: { rpc } });
  t.after(() => host.dispose());
  const prefs = host.load("client/preferences.ts");
  await prefs.initializeEnhancerPreferences(rpc);
  await prefs.storeAnswerDraft(key, latest);
  await prefs.storeAnswerDraft(key, legacy);
  await prefs.storeAnswerDraft(key, older);
  const reloaded = fixture(t, { drafts: new Map([[key, values.answerDrafts[key]]]), keepTimers: true });
  reloaded.publish();
  assertAnswered(reloaded, ["C"], "1C");
  assert.deepEqual(values.answerDrafts[key].sentAnswer, legacy.sentAnswer);

  const originalOnly = fixture(t, { drafts: new Map([[key, legacy]]), keepTimers: true });
  originalOnly.publish();
  assertAnswered(originalOnly, ["A"], "1A");
});



test("returning to editing and receiving the original direct success keeps that confirmed change", async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const f = fixture(t, { queue: true, epoch: "current-epoch", onSend: text => text === "Change to: 1C" ? pending : undefined });
  await f.finishOriginal();
  await changeTo(f, "B");
  await f.tick(0);
  f.s.noteTimelineWindow("a", "current-epoch", 8);
  await changeTo(f, "C");
  await f.tick(15_000);
  assert.equal(f.current().liveSendCheck, "timedOut");
  f.timeline.length = 0;
  await f.s.checkStuckLiveSend("a", askedAt);
  assert.equal(f.current().liveSendCheck, "missed");
  assert.equal(f.s.releaseStuckLiveSend("a", askedAt), true);
  assert.equal(f.current().sendState, "idle");
  finish();
  // The host result continues as a microtask, and the confirmed draft is written on the next timer.
  await flush();
  await f.tick(0);
  assertAnswered(f, ["C"], "1C");
  const key = f.s.answerDraftKey("a", askedAt);
  f.h.unmount();
  f.s.abortSendHolds();
  const reloaded = fixture(t, { drafts: new Map([[key, f.drafts.get(key)]]), keepTimers: true });
  reloaded.publish();
  assertAnswered(reloaded, ["C"], "1C");
});

test("editing after a released change keeps the edit while recording the delivered change", async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const f = fixture(t, { queue: true, onSend: text => text === "Change to: 1C" ? pending : undefined });
  await f.finishOriginal();
  await changeTo(f, "B");
  await f.tick(0);
  f.s.noteTimelineWindow("a", "current-epoch", 8);
  await changeTo(f, "C");
  await f.tick(15_000);
  f.timeline.length = 0;
  await f.s.checkStuckLiveSend("a", askedAt);
  f.s.releaseStuckLiveSend("a", askedAt);
  f.press("option-row-D");
  finish();
  await f.tick(0);
  assert.equal(f.current().sendState, "idle");
  assert.equal(f.find("option-row-D").props.accessibilityState.selected, true);
  assert.equal(f.find("option-row-C").props.accessibilityState.selected, false);
  f.press("option-followup-cancel");
  assertAnswered(f, ["C"], "1C");
});

test("a confirmed change observed later cannot replace one delivered earlier", async t => {
  const f = fixture(t, { receipt: true });
  await f.finishOriginal();
  const key = f.s.answerDraftKey("a", askedAt);
  await changeTo(f, "B");
  await f.tick(0);
  const earlier = structuredClone(f.drafts.get(key));
  earlier.confirmedChange.confirmedAt = now + 60_000;
  await changeTo(f, "C");
  await f.tick(0);
  const later = structuredClone(f.drafts.get(key));
  later.confirmedChange.confirmedAt = now + 1_000;
  assert.ok(earlier.confirmedChange.confirmedAt > later.confirmedChange.confirmedAt);

  let revision = 0;
  let values = { preferences: {}, legacyMigrated: true, answerDrafts: {} };
  const rpc = async (contract, input) => {
    if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values };
    assert.equal(input.revision, String(revision));
    values = structuredClone(input.values);
    return { status: "saved", revision: String(++revision), values };
  };
  const host = createToolHarness("ios", { mountClient: false, presentationHost: { rpc } });
  t.after(() => host.dispose());
  const prefs = host.load("client/preferences.ts");
  await prefs.initializeEnhancerPreferences(rpc);
  await prefs.storeAnswerDraft(key, later);
  await prefs.storeAnswerDraft(key, earlier);
  const reloaded = fixture(t, { drafts: new Map([[key, values.answerDrafts[key]]]), keepTimers: true });
  reloaded.publish();
  assertAnswered(reloaded, ["C"], "1C");
});
test("saving a confirmed change does not overwrite a replaced first answer", async t => {
  const f = fixture(t, { receipt: true });
  await f.finishOriginal();
  const key = f.s.answerDraftKey("a", askedAt);
  f.press("option-followup-change");
  f.press("option-row-B");
  f.press("option-send");
  const saved = f.drafts.get(key);
  const replacement = { ...saved, sentAnswer: { ...saved.sentAnswer, messageId: `clear-chat-answer:${askedAt}:replacement` } };
  f.drafts.set(key, replacement);
  await f.tick(5_000);
  await f.tick(0);
  assertAnswered(f, ["B"], "1B");
  assert.deepEqual(f.drafts.get(key), replacement);
});
test("a direct change keeps the host timeline sequence and a later host delivery", async t => {
  const epoch = "host-epoch";
  const direct = (seq, keepTimers = false) => {
    const box = fixture(t, {
      receipt: true, keepTimers, epoch,
      onSend: text => {
        if (!text.startsWith("Change to:")) return;
        box.s.publishUserMessage("a", now + seq, text, { seq, epoch });
      },
    });
    return box;
  };
  const earlier = direct(12);
  await earlier.finishOriginal();
  earlier.s.noteTimelineWindow("a", epoch, 10);
  await changeTo(earlier, "B");
  await earlier.tick(0);
  const key = earlier.s.answerDraftKey("a", askedAt);
  const first = structuredClone(earlier.drafts.get(key));
  assert.equal(first.confirmedChange.deliveryEpoch, epoch);
  assert.equal(first.confirmedChange.deliverySeq, 12);
  assert.notEqual(first.confirmedChange.deliveryEpoch, "local");

  const later = direct(15, true);
  await later.finishOriginal();
  later.s.noteTimelineWindow("a", epoch, 13);
  await changeTo(later, "C");
  await later.tick(0);
  const second = structuredClone(later.drafts.get(key));
  assert.equal(second.confirmedChange.deliveryEpoch, epoch);
  assert.equal(second.confirmedChange.deliverySeq, 15);
  assertAnswered(later, ["C"], "1C");

  let revision = 0;
  let values = { preferences: {}, legacyMigrated: true, answerDrafts: {} };
  const rpc = async (contract, input) => {
    if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values };
    assert.equal(input.revision, String(revision));
    values = structuredClone(input.values);
    return { status: "saved", revision: String(++revision), values };
  };
  const host = createToolHarness("ios", { mountClient: false, presentationHost: { rpc } });
  t.after(() => host.dispose());
  const prefs = host.load("client/preferences.ts");
  await prefs.initializeEnhancerPreferences(rpc);
  await prefs.storeAnswerDraft(key, first);
  await prefs.storeAnswerDraft(key, second);
  const reloaded = fixture(t, { drafts: new Map([[key, values.answerDrafts[key]]]), keepTimers: true });
  reloaded.publish();
  assertAnswered(reloaded, ["C"], "1C");
  assert.equal(values.answerDrafts[key].confirmedChange.deliverySeq, 15);

  const unnumbered = fixture(t, { receipt: true, keepTimers: true });
  await unnumbered.finishOriginal();
  await changeTo(unnumbered, "B");
  await unnumbered.tick(0);
  const bare = unnumbered.drafts.get(key).confirmedChange;
  assert.equal(bare.deliveryEpoch, undefined);
  assert.equal(bare.deliverySeq, undefined);
});

test("a repeated letter is numbered from its own later row, not the earlier same text", async t => {
  const epoch = "host-epoch";
  const f = fixture(t, { receipt: true, epoch });
  await f.finishOriginal();
  const key = f.s.answerDraftKey("a", askedAt);
  const land = async (letter, seq) => {
    f.s.noteTimelineWindow("a", epoch, seq - 2);
    await changeTo(f, letter);
    await f.tick(0);
    f.s.publishUserMessage("a", now + seq, f.calls.at(-1).text, { seq, epoch });
    await f.tick(0);
  };
  await land("B", 12);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, 12);
  await land("C", 15);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, 15);
  assertAnswered(f, ["C"], "1C");

  f.s.noteTimelineWindow("a", epoch, 15);
  await changeTo(f, "B");
  await f.tick(0);
  f.s.publishUserMessage("a", now + 16, "not this change", { seq: 16, epoch });
  await f.tick(0);
  assert.notEqual(f.current().confirmedChange?.deliverySeq, 12, "the earlier Change to: 1B must not number this send");
  f.s.publishUserMessage("a", now + 18, "Change to: 1B", { seq: 18, epoch });
  await f.tick(0);
  assert.equal(f.current().confirmedChange.deliverySeq, 18);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, 18);
  assert.equal(f.drafts.get(key).confirmedChange.deliveryEpoch, epoch);
  assert.match(f.drafts.get(key).confirmedChange.text, /1B$/);
  assertAnswered(f, ["B"], "1B");
});

const hostEpoch = "host-epoch";

async function sendLetter(f, letter, floor) {
  f.s.noteTimelineWindow("a", hostEpoch, floor);
  await changeTo(f, letter);
  await f.tick(0);
  return f.calls.at(-1);
}

function hostRow(f, seq, id, text) {
  f.s.publishUserMessage("a", now + seq, text, { seq, epoch: hostEpoch, messageId: id });
}

test("one device keeps the later row when the same letter is chosen again", async t => {
  const f = fixture(t, { receipt: true, epoch: hostEpoch });
  await f.finishOriginal();
  const key = f.s.answerDraftKey("a", askedAt);
  const first = await sendLetter(f, "B", 10);
  hostRow(f, 12, first.id, first.text);
  await f.tick(0);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, 12);
  const back = await sendLetter(f, "A", 14);
  await f.tick(0);
  assert.equal(f.drafts.get(key).confirmedChange.claimSeq, 14, "the send baseline is saved with the change");
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, undefined);
  hostRow(f, 18, back.id, back.text);
  await f.tick(0);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, 18);
  assert.equal(f.drafts.get(key).confirmedChange.deliveryEpoch, hostEpoch);
  assertAnswered(f, ["A"], "1A");
});

test("a reload before the host row arrives keeps the later unnumbered change", async t => {
  const f = fixture(t, { receipt: true, epoch: hostEpoch });
  await f.finishOriginal();
  const key = f.s.answerDraftKey("a", askedAt);
  const first = await sendLetter(f, "B", 10);
  hostRow(f, 12, first.id, first.text);
  await f.tick(0);
  const middle = await sendLetter(f, "C", 13);
  hostRow(f, 15, middle.id, middle.text);
  await f.tick(0);
  const numbered = structuredClone(f.drafts.get(key));
  assert.equal(numbered.confirmedChange.deliverySeq, 15);
  const again = await sendLetter(f, "B", 15);
  await f.tick(0);
  const pending = structuredClone(f.drafts.get(key));
  assert.equal(pending.confirmedChange.claimSeq, 15);
  assert.equal(pending.confirmedChange.deliverySeq, undefined);
  assert.match(pending.confirmedChange.text, /1B$/);

  let revision = 0;
  let values = { preferences: {}, legacyMigrated: true, answerDrafts: {} };
  const rpc = async (contract, input) => {
    if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values };
    assert.equal(input.revision, String(revision));
    values = structuredClone(input.values);
    return { status: "saved", revision: String(++revision), values };
  };
  const host = createToolHarness("ios", { mountClient: false, presentationHost: { rpc } });
  t.after(() => host.dispose());
  const prefs = host.load("client/preferences.ts");
  await prefs.initializeEnhancerPreferences(rpc);
  await prefs.storeAnswerDraft(key, numbered);
  await prefs.storeAnswerDraft(key, pending);
  assert.match(values.answerDrafts[key].confirmedChange.text, /1B$/);
  assert.equal(values.answerDrafts[key].confirmedChange.claimSeq, 15);

  const reloaded = fixture(t, { drafts: new Map([[key, values.answerDrafts[key]]]), keepTimers: true, epoch: hostEpoch });
  reloaded.publish();
  assertAnswered(reloaded, ["B"], "1B");
  hostRow(reloaded, 18, again.id, again.text);
  await reloaded.tick(0);
  assert.equal(reloaded.drafts.get(key).confirmedChange.deliverySeq, 18);
  assertAnswered(reloaded, ["B"], "1B");
});

test("a change with no send baseline does not copy the only earlier same-text row", async t => {
  const f = fixture(t, { receipt: true, epoch: hostEpoch });
  await f.finishOriginal();
  const key = f.s.answerDraftKey("a", askedAt);
  await changeTo(f, "B");
  await f.tick(0);
  const sent = f.calls.at(-1);
  assert.equal(f.drafts.get(key).confirmedChange.claimSeq, undefined);
  hostRow(f, 12, "clear-chat-change:1:earlier", sent.text);
  await f.tick(0);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, undefined);
  assertAnswered(f, ["B"], "1B");
});

test("another device sending the same text on this card does not donate its sequence", async t => {
  const f = fixture(t, { receipt: true, epoch: hostEpoch });
  await f.finishOriginal();
  const key = f.s.answerDraftKey("a", askedAt);
  const again = await sendLetter(f, "B", 15);
  await f.tick(0);
  hostRow(f, 21, again.id + "-other-device", again.text);
  await f.tick(0);
  assert.notEqual(f.drafts.get(key).confirmedChange.deliverySeq, 21);
  hostRow(f, 18, again.id, again.text);
  await f.tick(0);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, 18);
  assertAnswered(f, ["B"], "1B");
});

test("another card sending the same text does not donate its sequence", async t => {
  const f = fixture(t, { receipt: true, epoch: hostEpoch });
  await f.finishOriginal();
  const key = f.s.answerDraftKey("a", askedAt);
  const ours = await sendLetter(f, "B", 15);
  await f.tick(0);
  hostRow(f, 30, "clear-chat-change:" + (askedAt + 5000) + ":other-card", ours.text);
  await f.tick(0);
  assert.notEqual(f.drafts.get(key).confirmedChange.deliverySeq, 30);
  hostRow(f, 18, ours.id, ours.text);
  await f.tick(0);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, 18);
  assertAnswered(f, ["B"], "1B");
});

test("an older draft without a send baseline stays unnumbered on first open", async t => {
  const f = fixture(t, { receipt: true, epoch: hostEpoch });
  await f.finishOriginal();
  const key = f.s.answerDraftKey("a", askedAt);
  const sent = await sendLetter(f, "B", 10);
  hostRow(f, 12, sent.id, sent.text);
  await f.tick(0);
  const legacy = structuredClone(f.drafts.get(key));
  delete legacy.confirmedChange.deliverySeq;
  delete legacy.confirmedChange.deliveryEpoch;
  delete legacy.confirmedChange.claimSeq;
  delete legacy.confirmedChange.claimEpoch;
  f.h.unmount();
  f.s.abortSendHolds();
  const opened = fixture(t, { drafts: new Map([[key, legacy]]), keepTimers: true, epoch: hostEpoch });
  opened.publish();
  assertAnswered(opened, ["B"], "1B");
  hostRow(opened, 12, sent.id, sent.text);
  await opened.tick(0);
  assert.equal(opened.current().confirmedChange.deliverySeq, undefined);
  assertAnswered(opened, ["B"], "1B");
});

/** Host settings writes, including the second comparison inside storeAnswerDraft. */
async function hostDraftStore(t) {
  let revision = 0;
  let values = { preferences: {}, legacyMigrated: true, answerDrafts: {} };
  const rpc = async (contract, input) => {
    if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values };
    assert.equal(input.revision, String(revision));
    values = structuredClone(input.values);
    return { status: "saved", revision: String(++revision), values };
  };
  const host = createToolHarness("ios", { mountClient: false, presentationHost: { rpc } });
  t.after(() => host.dispose());
  const prefs = host.load("client/preferences.ts");
  await prefs.initializeEnhancerPreferences(rpc);
  return {
    store(drafts) {
      return {
        mergeOnWrite: true,
        read: key => prefs.getStoredAnswerDraft(key),
        write: async (key, draft) => {
          await prefs.storeAnswerDraft(key, draft);
          drafts.set(key, prefs.getStoredAnswerDraft(key));
        },
        clear: async key => {
          await prefs.clearStoredAnswerDraft(key);
          drafts.delete(key);
        },
      };
    },
  };
}

async function settleStore(f) {
  await f.tick(0);
  await flush();
  await f.tick(250);
  await flush();
  await f.tick(0);
  await flush();
}

async function answerOriginal(f) {
  f.publish();
  f.s.choose("a", 0, "A");
  await f.s.sendAnswer("a");
  f.s.publishUserMessage("a", now - 1, f.calls[0].text);
  await settleStore(f);
  const key = f.s.answerDraftKey("a", askedAt);
  assert.equal(f.drafts.get(key).sentAnswer.text, "1A");
  return key;
}

test("real page reload before the queued change arrives shows that change once the host row lands", async t => {
  const epoch = "host-epoch";
  const prefs = await hostDraftStore(t);
  const drafts = new Map();
  const f = fixture(t, { queue: true, epoch, drafts, store: prefs.store(drafts) });
  const key = await answerOriginal(f);
  f.agent.status = "running";
  await changeTo(f, "B");
  await settleStore(f);
  const queued = f.calls.at(-1);
  assert.equal(queued.text, "Change to: 1B");
  assert.equal(queued.behavior, "queue");
  assert.equal(f.drafts.get(key).sentAnswer.text, "1A");
  f.h.unmount();
  f.s.abortSendHolds();

  const reloaded = fixture(t, { queue: true, epoch, drafts, store: prefs.store(drafts), keepTimers: true });
  reloaded.publish();
  await settleStore(reloaded);
  reloaded.s.publishUserMessage("a", now + 30, queued.text, { seq: 12, epoch, messageId: queued.id });
  await settleStore(reloaded);
  assertAnswered(reloaded, ["B"], "1B");
  assert.equal(reloaded.drafts.get(key).sentAnswer.text, "1A");
});

test("a second change with the same timeline window survives the real draft store and a reload", async t => {
  const epoch = "host-epoch";
  const prefs = await hostDraftStore(t);
  const drafts = new Map();
  const f = fixture(t, { epoch, drafts, store: prefs.store(drafts) });
  const key = await answerOriginal(f);
  f.s.noteTimelineWindow("a", epoch, 10);
  await changeTo(f, "B");
  await settleStore(f);
  await changeTo(f, "C");
  await settleStore(f);
  f.h.unmount();
  f.s.abortSendHolds();

  const reloaded = fixture(t, { epoch, drafts, store: prefs.store(drafts), keepTimers: true });
  reloaded.publish();
  await settleStore(reloaded);
  assertAnswered(reloaded, ["C"], "1C");
  assert.equal(reloaded.drafts.get(key).sentAnswer.text, "1A");
});

async function openReal(t, extra = {}) {
  const prefs = await hostDraftStore(t);
  const drafts = new Map();
  const f = fixture(t, { epoch: hostEpoch, receipt: true, ...extra, drafts, store: prefs.store(drafts) });
  const key = await answerOriginal(f);
  const reopen = () => fixture(t, { epoch: hostEpoch, receipt: true, ...extra, drafts, store: prefs.store(drafts), keepTimers: true });
  return { f, key, prefs, drafts, reopen };
}

test("real store keeps the later row when the same letter is chosen again", async t => {
  const { f, key, reopen } = await openReal(t);
  const first = await sendLetter(f, "B", 10);
  await settleStore(f);
  hostRow(f, 12, first.id, first.text);
  await settleStore(f);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, 12);
  const back = await sendLetter(f, "A", 14);
  await settleStore(f);
  assert.equal(f.drafts.get(key).confirmedChange.claimSeq, 14);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, undefined);
  hostRow(f, 18, back.id, back.text);
  await settleStore(f);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, 18);
  assertAnswered(f, ["A"], "1A");
  f.h.unmount();
  f.s.abortSendHolds();
  const again = reopen();
  again.publish();
  await settleStore(again);
  assert.equal(again.drafts.get(key).confirmedChange.deliverySeq, 18);
  assertAnswered(again, ["A"], "1A");
  assert.equal(again.drafts.get(key).sentAnswer.text, "1A");
});

test("real store keeps a later unnumbered change across reload", async t => {
  const { f, key, reopen } = await openReal(t);
  const first = await sendLetter(f, "B", 10);
  await settleStore(f);
  hostRow(f, 12, first.id, first.text);
  await settleStore(f);
  const middle = await sendLetter(f, "C", 13);
  await settleStore(f);
  hostRow(f, 15, middle.id, middle.text);
  await settleStore(f);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, 15);
  const again = await sendLetter(f, "B", 15);
  await settleStore(f);
  assert.equal(f.drafts.get(key).confirmedChange.claimSeq, 15);
  assert.match(f.drafts.get(key).confirmedChange.text, /1B$/);
  f.h.unmount();
  f.s.abortSendHolds();
  const reloaded = reopen();
  reloaded.publish();
  await settleStore(reloaded);
  assertAnswered(reloaded, ["B"], "1B");
  hostRow(reloaded, 18, again.id, again.text);
  await settleStore(reloaded);
  assert.equal(reloaded.drafts.get(key).confirmedChange.deliverySeq, 18);
  assertAnswered(reloaded, ["B"], "1B");
  assert.equal(reloaded.drafts.get(key).sentAnswer.text, "1A");
});

test("real store does not copy an earlier same-text row when the change has no baseline", async t => {
  const { f, key, reopen } = await openReal(t);
  await changeTo(f, "B");
  await settleStore(f);
  const sent = f.calls.at(-1);
  assert.equal(f.drafts.get(key).confirmedChange.claimSeq, undefined);
  hostRow(f, 12, "clear-chat-change:1:earlier", sent.text);
  await settleStore(f);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, undefined);
  assertAnswered(f, ["B"], "1B");
  f.h.unmount();
  f.s.abortSendHolds();
  const reloaded = reopen();
  reloaded.publish();
  await settleStore(reloaded);
  hostRow(reloaded, 12, "clear-chat-change:1:earlier", sent.text);
  await settleStore(reloaded);
  assert.equal(reloaded.drafts.get(key).confirmedChange.deliverySeq, undefined);
  assertAnswered(reloaded, ["B"], "1B");
});

test("real store does not take another device's sequence for the same text", async t => {
  const { f, key, reopen } = await openReal(t);
  const again = await sendLetter(f, "B", 15);
  await settleStore(f);
  hostRow(f, 21, again.id + "-other-device", again.text);
  await settleStore(f);
  assert.notEqual(f.drafts.get(key).confirmedChange.deliverySeq, 21);
  hostRow(f, 18, again.id, again.text);
  await settleStore(f);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, 18);
  f.h.unmount();
  f.s.abortSendHolds();
  const reloaded = reopen();
  reloaded.publish();
  await settleStore(reloaded);
  assert.equal(reloaded.drafts.get(key).confirmedChange.deliverySeq, 18);
  assertAnswered(reloaded, ["B"], "1B");
});

test("real store does not take another card's sequence for the same text", async t => {
  const { f, key, reopen } = await openReal(t);
  const ours = await sendLetter(f, "B", 15);
  await settleStore(f);
  hostRow(f, 30, "clear-chat-change:" + (askedAt + 5000) + ":other-card", ours.text);
  await settleStore(f);
  assert.notEqual(f.drafts.get(key).confirmedChange.deliverySeq, 30);
  hostRow(f, 18, ours.id, ours.text);
  await settleStore(f);
  assert.equal(f.drafts.get(key).confirmedChange.deliverySeq, 18);
  f.h.unmount();
  f.s.abortSendHolds();
  const reloaded = reopen();
  reloaded.publish();
  await settleStore(reloaded);
  assert.equal(reloaded.drafts.get(key).confirmedChange.deliverySeq, 18);
  assertAnswered(reloaded, ["B"], "1B");
});

test("real store leaves an older draft without a baseline unnumbered", async t => {
  const { f, key, prefs, drafts } = await openReal(t);
  const sent = await sendLetter(f, "B", 10);
  await settleStore(f);
  hostRow(f, 12, sent.id, sent.text);
  await settleStore(f);
  const legacy = structuredClone(f.drafts.get(key));
  delete legacy.confirmedChange.deliverySeq;
  delete legacy.confirmedChange.deliveryEpoch;
  delete legacy.confirmedChange.claimSeq;
  delete legacy.confirmedChange.claimEpoch;
  f.h.unmount();
  f.s.abortSendHolds();
  const store = prefs.store(drafts);
  await store.clear(key);
  await store.write(key, legacy);
  const opened = fixture(t, { epoch: hostEpoch, receipt: true, drafts, store, keepTimers: true });
  opened.publish();
  await settleStore(opened);
  assertAnswered(opened, ["B"], "1B");
  hostRow(opened, 12, sent.id, sent.text);
  await settleStore(opened);
  assert.equal(opened.current().confirmedChange.deliverySeq, undefined);
  assertAnswered(opened, ["B"], "1B");
  assert.equal(opened.drafts.get(key).sentAnswer.text, "1A");
});

test("real store keeps the later change when only that change has a baseline", async t => {
  const { f, key, reopen } = await openReal(t);
  await changeTo(f, "B");
  await settleStore(f);
  assert.equal(f.drafts.get(key).confirmedChange.claimSeq, undefined);
  f.s.noteTimelineWindow("a", hostEpoch, 10);
  await changeTo(f, "C");
  await settleStore(f);
  assert.equal(f.drafts.get(key).confirmedChange.claimSeq, 10);
  f.h.unmount();
  f.s.abortSendHolds();
  const reloaded = reopen();
  reloaded.publish();
  await settleStore(reloaded);
  assertAnswered(reloaded, ["C"], "1C");
  assert.equal(reloaded.drafts.get(key).sentAnswer.text, "1A");
});

test("real store keeps a released change after its baseline was cleared", async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const prefs = await hostDraftStore(t);
  const drafts = new Map();
  const f = fixture(t, {
    queue: true, epoch: "current-epoch", drafts, store: prefs.store(drafts),
    onSend: text => text === "Change to: 1C" ? pending : undefined,
  });
  const key = await answerOriginal(f);
  await changeTo(f, "B");
  await settleStore(f);
  f.s.noteTimelineWindow("a", "current-epoch", 8);
  await changeTo(f, "C");
  await f.tick(15_000);
  assert.equal(f.current().liveSendCheck, "timedOut");
  f.timeline.length = 0;
  await f.s.checkStuckLiveSend("a", askedAt);
  assert.equal(f.s.releaseStuckLiveSend("a", askedAt), true);
  finish();
  await flush();
  await settleStore(f);
  assertAnswered(f, ["C"], "1C");
  f.h.unmount();
  f.s.abortSendHolds();
  const reloaded = fixture(t, { drafts, store: prefs.store(drafts), keepTimers: true, epoch: "current-epoch" });
  reloaded.publish();
  await settleStore(reloaded);
  assertAnswered(reloaded, ["C"], "1C");
  assert.equal(reloaded.drafts.get(key).sentAnswer.text, "1A");
});
