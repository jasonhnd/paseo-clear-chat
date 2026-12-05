const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const oldDraftSchema = require("./fixtures/answer-draft-549b499.cjs");

const agentId = "queue-agent";
const workspaceId = "queue-workspace";
const now = Date.UTC(2026, 0, 4, 12);
const at = now - 60_000;
const reply = "1) Which plan?\nA. Ship\nB. Wait\n\nReply: A";
const row = { agentId, title: "Planning", askedAt: at, questionCount: 1, firstQuestionTitle: "Which plan?", replyText: reply };
const item = (type, text, time, fields = {}) => ({
  agentId, turnId: "finished-turn", seqStart: time, timestamp: new Date(time).toISOString(), item: { type, text, ...fields },
});
const flush = () => new Promise(setImmediate);
const unsupportedQueue = "Update the host to view or manage an agent's message queue.";

function fixture(t, options = {}) {
  if (!options.keepTimers) t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  const snapshot = { id: agentId, workspaceId, status: options.status ?? "running", activeTurn: { turnId: "active-turn" } };
  const question = options.reply ?? reply;
  const state = {
    entries: [item("assistant_message", question, at)], rows: [{ ...row, replyText: question }], queue: [], queueError: null, sendError: null,
    omitQueuedItem: false, withdrawReason: null, timelineReads: 0, timelineError: null,
    tailPage: {}, olderPages: new Map(), beforeCursors: [], timelineDirections: [],
  };
  const sends = [], withdrawals = [], registrations = [];
  const queue = {
    async list() {
      if (options.support === "unsupported") throw new Error(unsupportedQueue);
      if (state.queueError) throw state.queueError;
      return { items: state.queue, held: false };
    },
    async withdraw(messageId) {
      withdrawals.push(messageId);
      if (state.withdrawReason) return { withdrawn: false, reason: state.withdrawReason };
      const queued = state.queue.find(entry => entry.id === messageId);
      if (!queued) return { withdrawn: false, reason: "not_found" };
      state.queue = state.queue.filter(entry => entry !== queued);
      return { withdrawn: true, item: queued };
    },
  };
  const handle = {
    id: agentId, ...(options.support === "missing" ? {} : { queue }),
    refresh: async () => ({ agent: snapshot }),
    timeline: {
      refetch: async request => {
        state.timelineReads++;
        state.timelineDirections.push(request?.direction);
        if (state.timelineError) throw state.timelineError;
        if (request?.direction === "before") {
          state.beforeCursors.push(request.cursor);
          const page = state.olderPages.get(request.cursor?.seq);
          if (!page || page instanceof Error) throw page ?? new Error("Unexpected timeline cursor");
          return { agentId, agent: snapshot, entries: [], ...page };
        }
        return { agentId, agent: snapshot, entries: state.entries, hasOlder: false, ...state.tailPage };
      },
      subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
    },
    async send(text, sendOptions) {
      sends.push({ text, ...sendOptions });
      if (sendOptions?.activeTurnBehavior === "queue" && !state.omitQueuedItem && !state.sendError) {
        state.queue = [...state.queue, { id: sendOptions.messageId, text, state: "queued" }];
      }
      if (state.sendError) throw state.sendError;
    },
  };
  const composer = { context: "agent", agent: { metadata: {} } };
  const h = createToolHarness("ios", {
    locale: "en", agents: { [agentId]: snapshot }, paseo: { agents: {
      ref: () => handle,
      list: async () => ({ entries: [{ agent: snapshot }] }),
    } },
    composers: () => [composer],
    pluginSubscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
    historyRpc: { unanswered: async () => ({
      rows: state.rows, unchecked: [], checkedConversations: [agentId], listedConversations: [agentId], directoryPartial: false,
    }) },
    presentationHost: {
      rpc: async (contract, input) => {
        if (contract.name === "answers.sent") { registrations.push(input); return { accepted: true }; }
        return { status: "ready", revision: "0", values: { preferences: {
          sendHold: options.hold ?? false, showAnswerReceipt: options.receipt,
        }, legacyMigrated: true } };
      },
    },
  });
  const store = h.load("client/option-session.ts");
  if (options.drafts) {
    const schema = h.load("shared/settings.ts").answerDraftSchema;
    store.setAnswerDraftStore({ read: key => options.drafts.get(key), write: (key, draft) => options.drafts.set(key, schema.parse(draft)) });
  }
  const Content = h.load("client/components/answer-pill-content.tsx").AnswerPillContent;
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  const common = { theme: { colors: {} }, layout: { compact: true, platform: "ios" }, host: { id: "host" } };
  const draw = () => h.draw(options.screen
    ? { type: Screen, props: { ...common, params: {} } }
    : { type: Content, props: { ...common, context: "agent", agentId, workspaceId, close() {} } });
  const one = id => h.nodes(draw(), node => node.props.testID === id)[0];
  const press = id => {
    const control = one(id);
    assert.ok(control, id);
    assert.notEqual(control.props.disabled, true, id);
    control.props.onPress();
  };
  const copy = id => h.text(one(id));
  async function settle() {
    for (let i = 0; i < 6; i++) { draw(); await flush(); }
  }
  const pill = () => {
    const record = h.composerPills.find(item => !item.removed);
    const button = record && Object.assign({}, record.contribution.button, ...record.patches);
    return button ? h.translations.runtime.resolve(button.label) : null;
  };
  const deliver = (identity = sends.at(-1).messageId) => {
    state.queue = [];
    state.entries.push(item("user_message", sends.at(-1).text, Date.now(), { clientMessageId: identity }));
  };
  t.after(() => { h.unmount(); h.dispose(); store.abortSendHolds(); });
  return { store, one, copy, press, settle, sends, state, snapshot, pill, withdrawals, registrations, deliver, close: h.unmount, load: h.load };
}

test("the running composer queues once, ignores other human messages, and only then shows a receipt", async t => {
  const f = fixture(t);
  await f.settle();
  f.press("option-row-A");
  assert.equal(f.copy("option-send"), "Queue · sends after this turn");
  const press = f.one("option-send").props.onPress;
  press();
  press();
  await f.settle();
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].activeTurnBehavior, "queue");
  assert.equal(f.sends[0].text, "1A");
  assert.deepEqual(f.registrations.map(entry => entry.messageId), [f.sends[0].messageId]);
  assert.equal(f.copy("option-queue-status"), "Queued");
  assert.equal(f.pill(), "Queued");
  assert.equal(f.one("option-answered"), undefined);

  f.store.publishUserMessage(agentId, now + 1, "1A");
  f.store.publishUserMessage(agentId, now + 2, "Use a different plan");
  f.store.publishAssistantReply(agentId, { at: now + 3, text: reply.replace("Ship", "Restart") });
  await f.settle();
  assert.equal(f.pill(), "Queued");
  assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "queued");
  assert.deepEqual(f.withdrawals, []);
  assert.equal(f.state.queue[0].id, f.sends[0].messageId);

  f.deliver();
  t.mock.timers.tick(2_000);
  await f.settle();
  assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "sent");
  assert.equal(f.store.getOptionSessionAt(agentId, at).answeredText, "1A");
});

test("an idle composer sends immediately with the existing wording, behavior, and receipt", async t => {
  const f = fixture(t, { status: "idle" });
  await f.settle();
  f.press("option-row-B");
  assert.equal(f.copy("option-send"), "Send 1B");
  f.press("option-send");
  await f.settle();
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].activeTurnBehavior, "interrupt");
  assert.equal(f.sends[0].text, "1B");
  assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "sent");
  assert.match(f.pill(), /^Sent/);
});

for (const readback of ["failed", "wrong ID"]) {
  test(`after a ${readback} queue read-back the answer is unconfirmed and cannot be duplicated`, async t => {
    const f = fixture(t);
    await f.settle();
    f.press("option-row-A");
    f.state.omitQueuedItem = true;
    if (readback === "failed") f.state.queueError = new Error("Offline");
    else f.state.queue = [{ id: "unrelated", text: "1A" }];
    f.press("option-send");
    await f.settle();
    assert.equal(f.copy("option-send-unconfirmed"), "The last send may not have gone through.");
    assert.equal(f.pill(), "Send unconfirmed");
    assert.equal(f.one("option-answered"), undefined);
    assert.equal(f.one("option-queue-withdraw"), undefined);
    await f.store.sendAnswer(agentId, at);
    assert.equal(f.sends.length, 1);
  });
}

async function sendWithFailedQueueRead(f) {
  await f.settle();
  f.press("option-row-A");
  f.state.queueError = new Error("Offline");
  f.state.omitQueuedItem = true;
  f.press("option-send");
  await f.settle();
  assert.equal(f.copy("option-send-unconfirmed"), "The last send may not have gone through.");
  assert.equal(f.one("option-send"), undefined);
}

const cursor = seq => ({ epoch: "epoch-1", seq });

function setHostPages(f, count, oldestItem) {
  const maxSeq = count === 2 ? 201 : 500;
  const olderCursors = [];
  for (let end = maxSeq; end > 0;) {
    const start = Math.max(1, end - 199);
    const page = {
      entries: Array.from({ length: end - start + 1 }, (_, i) => {
        const seq = start + i;
        const entry = seq === 1 && oldestItem ? oldestItem : item("assistant_message", "Other reply.", now + seq);
        return { ...entry, seqStart: seq, seqEnd: seq, turnId: `turn-${seq}` };
      }),
      window: { minSeq: 1, maxSeq, nextSeq: maxSeq + 1 },
      startCursor: cursor(start), endCursor: cursor(end),
      hasOlder: start > 1, hasNewer: end < maxSeq, gap: false, staleCursor: false,
    };
    if (end === maxSeq) f.state.tailPage = page;
    else {
      f.state.olderPages.set(end + 1, page);
      olderCursors.push(cursor(end + 1));
    }
    end = start - 1;
  }
  return olderCursors;
}

for (const queueReadable of [true, false]) {
  const pageCount = queueReadable ? 2 : 3;
  test(`an exact ID on the oldest of ${pageCount} host-shaped pages settles the card with the queue ${queueReadable ? "empty" : "unreadable"}`, async t => {
    const f = fixture(t, { screen: queueReadable });
    await sendWithFailedQueueRead(f);
    const { messageId } = f.sends[0];
    if (queueReadable) f.state.queueError = null;
    const cursors = setHostPages(f, pageCount,
      item("user_message", "1A", now + 1, { [queueReadable ? "clientMessageId" : "messageId"]: messageId }));
    f.snapshot.status = "idle";
    await f.settle();

    const session = f.store.getOptionSessionAt(agentId, at);
    assert.equal(session.sendState, "sent");
    assert.equal(session.queueRetryMessageId, undefined);
    assert.equal(session.answerAt, now + 1);
    assert.deepEqual(f.state.beforeCursors, cursors);
    assert.equal(f.one("option-send"), undefined);
    await f.store.sendAnswer(agentId, at);
    assert.equal(f.sends.length, 1);
  });
}

for (const [fault, page] of [
  ["throws", new Error("Offline")],
  ["reports a gap", { gap: true, hasOlder: false }],
  ["reports an error", { error: "Timeline unavailable", hasOlder: false }],
  ["reports a stale cursor", { staleCursor: true, hasOlder: false }],
  ["omits a required start cursor", { hasOlder: true, endCursor: cursor(39) }],
  ["repeats its start cursor", { hasOlder: true, startCursor: cursor(40), endCursor: cursor(39) }],
]) {
  test(`an empty queue leaves the card locked when an older timeline page ${fault}`, async t => {
    const f = fixture(t);
    await sendWithFailedQueueRead(f);
    f.state.queueError = null;
    f.state.tailPage = { hasOlder: true, hasNewer: false, startCursor: cursor(40) };
    f.state.olderPages.set(40, page);
    f.snapshot.status = "idle";
    await f.settle();

    assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "queued");
    assert.deepEqual(f.state.beforeCursors, [cursor(40)]);
    assert.equal(f.copy("option-send-unconfirmed"), "The last send may not have gone through.");
    assert.equal(f.one("option-send"), undefined);
    await f.store.sendAnswer(agentId, at);
    assert.equal(f.sends.length, 1);
  });
}

test("an empty queue does not unlock a card when the timeline scan reaches its page cap", async t => {
  const f = fixture(t);
  await sendWithFailedQueueRead(f);
  f.state.queueError = null;
  f.state.tailPage = { hasOlder: true, hasNewer: false, startCursor: cursor(40) };
  const cursors = Array.from({ length: 19 }, (_, i) => cursor(40 - i));
  for (const { seq } of cursors) {
    f.state.olderPages.set(seq, { hasOlder: true, hasNewer: true, startCursor: cursor(seq - 1), endCursor: cursor(seq - 1) });
  }
  f.state.olderPages.set(21, { hasOlder: false, hasNewer: true, endCursor: cursor(20) });
  f.snapshot.status = "idle";
  await f.settle();

  assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "queued");
  assert.deepEqual(f.state.beforeCursors, cursors);
  assert.equal(f.copy("option-send-unconfirmed"), "The last send may not have gone through.");
  assert.equal(f.one("option-send"), undefined);
  await f.store.sendAnswer(agentId, at);
  assert.equal(f.sends.length, 1);
});

for (const pageCount of [2, 3]) {
  test(`an empty queue and ${pageCount} complete host-shaped pages allow one same-ID retry and stop polling`, async t => {
    const f = fixture(t);
    await sendWithFailedQueueRead(f);
    const { messageId } = f.sends[0];
    f.state.queueError = null;
    const cursors = setHostPages(f, pageCount);
    f.snapshot.status = "idle";
    await f.settle();

    assert.deepEqual(f.state.beforeCursors, cursors);
    const calls = f.state.timelineDirections.length;
    t.mock.timers.tick(10_000);
    await f.settle();
    assert.deepEqual(f.state.timelineDirections.slice(calls), []);
    assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "idle");
    assert.equal(f.store.getOptionSessionAt(agentId, at).queueRetryMessageId, messageId);
    assert.equal(f.one("option-send")?.props.disabled, false);
    const resend = f.one("option-send").props.onPress;
    resend();
    resend();
    await f.settle();
    assert.deepEqual(f.sends.map(send => [send.activeTurnBehavior, send.messageId]), [
      ["queue", messageId], ["interrupt", messageId],
    ]);
  });
}

for (const hasNewer of [true, false]) {
  test(`an older page that ends at the requested cursor keeps the card locked with hasNewer ${hasNewer}`, async t => {
    const f = fixture(t);
    await sendWithFailedQueueRead(f);
    f.state.queueError = null;
    const [requested] = setHostPages(f, 2);
    const older = f.state.olderPages.get(requested.seq);
    older.hasNewer = hasNewer;
    older.endCursor = requested;
    older.entries[0].seqEnd = requested.seq;
    f.snapshot.status = "idle";
    await f.settle();

    assert.deepEqual(f.state.beforeCursors, [requested]);
    assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "queued");
    assert.equal(f.copy("option-send-unconfirmed"), "The last send may not have gone through.");
    assert.equal(f.one("option-send"), undefined);
    await f.store.sendAnswer(agentId, at);
    assert.equal(f.sends.length, 1);
  });
}

test("newer rows reported by the tail leave recovery locked with one walk per trigger", async t => {
  const f = fixture(t, { screen: true });
  await sendWithFailedQueueRead(f);
  const cursors = setHostPages(f, 2);
  f.state.tailPage.hasNewer = true;
  f.state.queueError = null;

  // The agent stream can observe the turn end before the Answer queue renders it.
  f.store.noteComposerAnswerStatus(agentId, "running");
  f.snapshot.status = "idle";
  f.store.noteComposerAnswerStatus(agentId, "idle");
  await flush();
  await f.settle();
  assert.deepEqual(f.state.beforeCursors, cursors);
  assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "queued");

  const calls = f.state.timelineDirections.length;
  t.mock.timers.tick(10_000);
  await f.settle();
  assert.deepEqual(f.state.timelineDirections.slice(calls), ["tail"]);

  f.close();
  await f.settle();
  assert.deepEqual(f.state.beforeCursors, [...cursors, ...cursors]);
  assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "queued");
  const afterReopen = f.state.timelineDirections.length;
  t.mock.timers.tick(10_000);
  await f.settle();
  assert.deepEqual(f.state.timelineDirections.slice(afterReopen), ["tail"]);
  assert.equal(f.sends.length, 1);
});

test("the ten-second recheck while running reads only the tail and can settle a tail match", async t => {
  const f = fixture(t);
  await sendWithFailedQueueRead(f);
  t.mock.timers.tick(2_000);
  await f.settle();
  f.state.queueError = null;
  setHostPages(f, 3);

  const calls = f.state.timelineDirections.length;
  t.mock.timers.tick(10_000);
  await f.settle();
  assert.deepEqual(f.state.timelineDirections.slice(calls), ["tail"]);
  assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "queued");
  assert.equal(f.one("option-send"), undefined);

  const afterMiss = f.state.timelineDirections.length;
  f.state.queueError = new Error("Offline");
  f.state.tailPage.entries.at(-1).item = { type: "user_message", text: "1A", clientMessageId: f.sends[0].messageId };
  t.mock.timers.tick(10_000);
  await f.settle();
  assert.deepEqual(f.state.timelineDirections.slice(afterMiss), ["tail"]);
  assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "sent");
  assert.equal(f.sends.length, 1);
});

test("turn end checks older pages when a confirmed queue entry disappeared before the next poll", async t => {
  const f = fixture(t);
  await f.settle();
  f.press("option-row-A");
  f.press("option-send");
  await f.settle();
  assert.equal(f.copy("option-queue-status"), "Queued");
  f.state.queue = [];
  const cursors = setHostPages(f, 2, item("user_message", "1A", now + 1, { clientMessageId: f.sends[0].messageId }));
  f.snapshot.status = "idle";
  await f.settle();
  assert.deepEqual(f.state.beforeCursors, cursors);
  assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "sent");
  assert.equal(f.sends.length, 1);
});

for (const [fault, breakCoverage] of [
  ["has no end cursor", page => { page.endCursor = null; }],
  ["leaves a hole before the tail", page => { page.endCursor = cursor(page.endCursor.seq - 1); }],
  ["contains a row that overlaps the tail despite its end cursor", page => { page.entries.at(-1).seqEnd++; }],
  ["comes from a timeline that grew after the tail read", page => { page.window.maxSeq++; page.window.nextSeq++; }],
]) {
  test(`recovery stays locked when an older page ${fault}`, async t => {
    const f = fixture(t);
    await sendWithFailedQueueRead(f);
    f.state.queueError = null;
    const cursors = setHostPages(f, 3);
    const page = f.state.olderPages.get(cursors.at(-1).seq);
    // Exercise coverage independently of the old hasNewer veto.
    for (const older of f.state.olderPages.values()) older.hasNewer = false;
    breakCoverage(page);
    f.snapshot.status = "idle";
    await f.settle();
    assert.deepEqual(f.state.beforeCursors, cursors);
    assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "queued");
    assert.equal(f.copy("option-send-unconfirmed"), "The last send may not have gone through.");
    assert.equal(f.sends.length, 1);
  });
}

test("an exact timeline ID confirms the queued send even with an invalid timestamp", async t => {
  const f = fixture(t);
  await sendWithFailedQueueRead(f);
  f.deliver();
  f.state.entries.at(-1).timestamp = "invalid";
  f.state.queueError = null;
  f.snapshot.status = "idle";
  await f.settle();

  const session = f.store.getOptionSessionAt(agentId, at);
  assert.equal(session.sendState, "sent");
  assert.equal(session.answerAt, null);
  assert.ok(Number.isFinite(session.sentAt));
  assert.equal(f.one("option-send"), undefined);
  await f.store.sendAnswer(agentId, at);
  assert.equal(f.sends.length, 1);
});

test("ending the turn confirms the exact queued message from the timeline even if the queue is unreadable", async t => {
  const f = fixture(t);
  await sendWithFailedQueueRead(f);
  f.deliver();
  f.snapshot.status = "idle";
  await f.settle();
  assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "sent");
  assert.match(f.pill(), /^Sent/);
  assert.equal(f.sends.length, 1);
});

test("ending the turn with no matching message in the timeline or queue allows a same-ID resend", async t => {
  const f = fixture(t);
  await sendWithFailedQueueRead(f);
  f.deliver("different-message");
  f.state.queueError = null;
  f.snapshot.status = "idle";
  await f.settle();
  assert.equal(f.one("option-send")?.props.disabled, false);
  assert.equal(f.copy("option-send-unconfirmed"), "The last send may not have gone through. You can send again.");
  assert.equal(f.one("option-answered"), undefined);
  const resend = f.one("option-send").props.onPress;
  resend();
  resend();
  await f.settle();
  assert.deepEqual(f.sends.map(send => [send.text, send.activeTurnBehavior, send.messageId]), [
    ["1A", "queue", f.sends[0].messageId], ["1A", "interrupt", f.sends[0].messageId],
  ]);
});

test("ending the turn checks the timeline but keeps the card locked if the queue is still unreadable", async t => {
  const f = fixture(t);
  await sendWithFailedQueueRead(f);
  const reads = f.state.timelineReads;
  f.snapshot.status = "idle";
  await f.settle();
  assert.ok(f.state.timelineReads > reads);
  assert.equal(f.copy("option-send-unconfirmed"), "The last send may not have gone through.");
  assert.equal(f.one("option-send"), undefined);
  assert.equal(f.one("option-answered"), undefined);
  await f.store.sendAnswer(agentId, at);
  assert.equal(f.sends.length, 1);
});

test("reopening the same card rechecks an unconfirmed queue without waiting for the turn to end", async t => {
  const f = fixture(t);
  await sendWithFailedQueueRead(f);
  f.close();
  f.state.queueError = null;
  await f.settle();
  assert.equal(f.one("option-send")?.props.disabled, false);
  f.state.omitQueuedItem = false;
  f.press("option-send");
  await f.settle();
  assert.deepEqual(f.sends.map(send => [send.activeTurnBehavior, send.messageId]), [
    ["queue", f.sends[0].messageId], ["queue", f.sends[0].messageId],
  ]);
  assert.equal(f.copy("option-queue-status"), "Queued");
});

test("an empty recovery queue does not unlock the card when the timeline cannot be checked", async t => {
  const f = fixture(t);
  await sendWithFailedQueueRead(f);
  const reads = f.state.timelineReads;
  f.state.queueError = null;
  f.state.timelineError = new Error("Offline");
  f.snapshot.status = "idle";
  await f.settle();
  assert.ok(f.state.timelineReads > reads);
  assert.equal(f.copy("option-send-unconfirmed"), "The last send may not have gone through.");
  assert.equal(f.one("option-send"), undefined);
  assert.equal(f.one("option-answered"), undefined);
});

test("the Answer queue reuses the recovered ID on an idle resend", async t => {
  const f = fixture(t, { screen: true });
  await sendWithFailedQueueRead(f);
  f.state.queueError = null;
  f.snapshot.status = "idle";
  await f.settle();
  assert.equal(f.one("option-send")?.props.disabled, false);
  f.press("option-send");
  await f.settle();
  assert.deepEqual(f.sends.map(send => [send.activeTurnBehavior, send.messageId]), [
    ["queue", f.sends[0].messageId], ["interrupt", f.sends[0].messageId],
  ]);
  assert.match(f.copy("answer-queue-receipt"), /Sent to Planning/);
});

test("the recovered queue ID survives a reload and held retry without receipt tracking", async t => {
  const drafts = new Map();
  const f = fixture(t, { drafts });
  await sendWithFailedQueueRead(f);
  f.state.queueError = null;
  f.snapshot.status = "idle";
  await f.settle();
  t.mock.timers.tick(0);
  await f.settle();
  const draft = drafts.get(f.store.answerDraftKey(agentId, at));
  assert.equal(draft?.queueRetryMessageId, f.sends[0].messageId);
  f.close();
  f.store.abortSendHolds();

  const reloaded = fixture(t, { drafts, keepTimers: true, status: "idle", receipt: false, hold: true });
  await reloaded.settle();
  assert.equal(reloaded.copy("option-send-unconfirmed"), "The last send may not have gone through. You can send again.");
  reloaded.press("option-send");
  reloaded.press("option-hold-undo");
  reloaded.press("option-send");
  assert.deepEqual(reloaded.sends, []);
  reloaded.press("option-hold-send");
  await reloaded.settle();
  assert.deepEqual(reloaded.sends.map(send => [send.text, send.activeTurnBehavior, send.messageId]), [
    ["1A", "interrupt", f.sends[0].messageId],
  ]);
});

test("queue disappearance with a different timeline message ID does not confirm delivery", async t => {
  const f = fixture(t);
  await f.settle();
  f.press("option-row-A");
  f.press("option-send");
  await f.settle();
  f.deliver("same-text-from-another-device");
  t.mock.timers.tick(2_000);
  await f.settle();
  assert.equal(f.copy("option-send-unconfirmed"), "The last send may not have gone through.");
  assert.equal(f.one("option-answered"), undefined);
  f.deliver();
  t.mock.timers.tick(10_000);
  await f.settle();
  assert.match(f.pill(), /^Sent/);
});

test("withdrawing in the composer restores the frozen choice and enables a new send", async t => {
  const f = fixture(t);
  await f.settle();
  f.press("option-row-B");
  f.press("option-send");
  await f.settle();
  const withdraw = f.one("option-queue-withdraw").props.onPress;
  withdraw();
  withdraw();
  await f.settle();
  assert.deepEqual(f.withdrawals, [f.sends[0].messageId]);
  assert.equal(f.store.getOptionSessionAt(agentId, at).choices[0], "B");
  assert.equal(f.one("option-send").props.disabled, false);
  assert.equal(f.copy("option-send"), "Queue · sends after this turn");
  assert.equal(f.one("option-answered"), undefined);
  f.press("option-send");
  await f.settle();
  assert.notEqual(f.sends[0].messageId, f.sends[1].messageId);
});

test("a withdrawal that loses the race does not unlock the draft or resend", async t => {
  const f = fixture(t);
  await f.settle();
  f.press("option-row-B");
  f.press("option-send");
  await f.settle();
  f.state.withdrawReason = "already_dispatching";
  f.press("option-queue-withdraw");
  await f.settle();
  assert.equal(f.copy("option-queue-status"), "Queued");
  assert.equal(f.one("option-send"), undefined);
  assert.equal(f.sends.length, 1);
  f.deliver();
  t.mock.timers.tick(2_000);
  await f.settle();
  assert.equal(f.store.getOptionSessionAt(agentId, at).sendState, "sent");
});

for (const support of ["missing", "unsupported"]) {
  test(`the running composer keeps its waiting state when queue support is ${support}`, async t => {
    const f = fixture(t, { support });
    await f.settle();
    assert.ok(f.one("option-pill-waiting"));
    assert.equal(f.one("option-send"), undefined);
    assert.deepEqual(f.sends, []);
  });
}

test("a rejected queue behavior never falls back to interrupt or leaves the queue label on", async t => {
  const f = fixture(t);
  await f.settle();
  f.state.sendError = new Error("Update the Paseo host to queue a message behind a running turn without an agent sender.");
  f.press("option-row-A");
  f.press("option-send");
  await f.settle();
  assert.deepEqual(f.sends.map(send => send.activeTurnBehavior), ["queue"]);
  assert.ok(f.one("option-pill-waiting"));
  assert.equal(f.store.getOptionSessionAt(agentId, at).choices[0], "A");
});

test("the Answer queue keeps the active card through refresh, withdraws, then advances only after delivery", async t => {
  const f = fixture(t, { screen: true });
  f.state.entries.push({
    ...item("assistant_message", reply.replace("Ship", "Restart"), now), turnId: "active-turn",
  });
  await f.settle();
  f.press("option-row-A");
  assert.equal(f.copy("option-send"), "Queue · sends after this turn");
  const send = f.one("option-send").props.onPress;
  send();
  send();
  await f.settle();
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].activeTurnBehavior, "queue");
  assert.equal(f.copy("option-queue-status"), "Queued");
  assert.equal(f.pill(), "Queued");
  f.state.rows = [];
  f.press("answer-queue-refresh");
  await f.settle();
  assert.equal(f.one("answer-queue-receipt"), undefined);
  f.press("option-queue-withdraw");
  await f.settle();
  assert.equal(f.store.getOptionSessionAt(agentId, at).choices[0], "A");
  assert.equal(f.one("option-send").props.disabled, false);
  f.press("option-send");
  await f.settle();
  assert.equal(f.copy("option-queue-status"), "Queued");
  f.deliver();
  t.mock.timers.tick(2_000);
  await f.settle();
  assert.match(f.copy("answer-queue-receipt"), /Sent to Planning/);
});

test("the Answer queue dispatches once when a running machine message has timestamp skew", async t => {
  const f = fixture(t, { screen: true });
  await f.settle();
  f.press("option-row-A");
  const machineAt = now - 1000;
  f.state.entries.push({ ...item("user_message", "Supervised process worker started", machineAt), turnId: "active-turn" });
  f.snapshot.lastUserMessageAt = new Date(machineAt + 6).toISOString();
  f.press("option-send");
  await f.settle();
  assert.deepEqual(f.sends.map(send => [send.text, send.activeTurnBehavior]), [["1A", "queue"]]);
  assert.equal(f.copy("option-queue-status"), "Queued");
});

test("the Answer queue uses the same receipt and immediate behavior for an idle conversation", async t => {
  const f = fixture(t, { screen: true, status: "idle" });
  await f.settle();
  f.press("option-row-B");
  assert.equal(f.copy("option-send"), "Send to Planning");
  f.press("option-send");
  await f.settle();
  assert.deepEqual(f.sends.map(send => [send.text, send.activeTurnBehavior]), [["1B", "interrupt"]]);
  assert.match(f.copy("answer-queue-receipt"), /Sent to Planning/);
});

test("a partial answer keeps its message text and shares the running card's undo hold", async t => {
  const f = fixture(t, { hold: true, reply: `${reply}\n\n2) Which day?\nA. Today\nB. Tomorrow\n\nReply with 1A 2B.` });
  await f.settle();
  f.press("option-row-A");
  assert.equal(f.copy("option-send-answered"), "Queue answered (1/2)");
  f.press("option-send-answered");
  assert.equal(f.copy("option-hold-countdown"), "Queueing in 5s");
  f.press("option-hold-undo");
  assert.equal(f.copy("option-send-answered"), "Queue answered (1/2)");
  assert.deepEqual(f.sends, []);
  f.press("option-send-answered");
  f.press("option-hold-send");
  await f.settle();
  assert.deepEqual(f.sends.map(send => [send.text, send.activeTurnBehavior]), [["1A", "queue"]]);
  f.press("option-queue-withdraw");
  await f.settle();
  assert.equal(f.copy("option-send-answered"), "Queue answered (1/2)");
});

test("a newly queued draft preserves its pending ID, text, and send phase in the old schema", async t => {
  const drafts = new Map();
  const f = fixture(t, { drafts });
  await f.settle();
  f.press("option-row-B");
  f.press("option-send");
  await f.settle();
  t.mock.timers.tick(0);
  await f.settle();
  const key = f.store.answerDraftKey(agentId, at);
  const schemaPath = process.env.CLEAR_CHAT_TEST_OLD_SETTINGS;
  const parsed = schemaPath
    ? createTsModules().load(schemaPath).presentationSettings.schema.parse({ answerDrafts: Object.fromEntries(drafts) }).answerDrafts[key]
    : oldDraftSchema(f.load("shared/answer-outcome.ts")).safeParse(drafts.get(key)).data;
  assert.equal(parsed?.pendingSendMessageId, f.sends[0].messageId);
  assert.equal(parsed.pendingSendText, "1B");
  assert.equal(parsed.pendingSendPhase, "sending");
  assert.equal(parsed.interruptedSend, true);
  assert.equal(parsed.pendingSendQueued, undefined);
});

for (const legacy of [false, true]) test(`a reloaded ${legacy ? "legacy" : "new"} queued draft checks the same host ID without sending again`, async t => {
  const drafts = new Map();
  const original = fixture(t, { drafts });
  await original.settle();
  original.press("option-row-B");
  original.press("option-send");
  await original.settle();
  t.mock.timers.tick(0);
  await original.settle();
  const key = original.store.answerDraftKey(agentId, at);
  const draft = drafts.get(key);
  assert.equal(draft.pendingSendPhase, "sending");
  assert.equal(draft.pendingSendQueued, true);
  assert.equal(draft.pendingSendMessageId, original.sends[0].messageId);
  original.store.abortSendHolds();
  if (legacy) {
    const { pendingSendQueued, ...rest } = draft;
    drafts.set(key, { ...rest, pendingSendPhase: "queued" });
  }

  const reloaded = fixture(t, { drafts, keepTimers: true });
  reloaded.state.queue = original.state.queue;
  await reloaded.settle();
  assert.equal(reloaded.copy("option-queue-status"), "Queued");
  assert.deepEqual(reloaded.sends, []);
  reloaded.press("option-queue-withdraw");
  await reloaded.settle();
  assert.deepEqual(reloaded.withdrawals, [draft.pendingSendMessageId]);
  assert.equal(reloaded.store.getOptionSessionAt(agentId, at).choices[0], "B");
  assert.equal(reloaded.one("option-send").props.disabled, false);
});

test("the five-second hold still runs before a queued send and rechecks for idle at dispatch", async t => {
  const f = fixture(t, { hold: true });
  await f.settle();
  f.press("option-row-A");
  f.press("option-send");
  assert.ok(f.one("option-hold-undo"));
  t.mock.timers.tick(4_999);
  await f.settle();
  assert.deepEqual(f.sends, []);
  f.snapshot.status = "idle";
  t.mock.timers.tick(1);
  t.mock.timers.tick(100);
  await f.settle();
  assert.deepEqual(f.sends.map(send => send.activeTurnBehavior), ["interrupt"]);
  assert.match(f.pill(), /^Sent/);
});
