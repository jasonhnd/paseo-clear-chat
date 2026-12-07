const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Per-question notes: the editable draft and the frozen send view are separate copies.
// The card keeps two separate note records: `notes` is always the editable draft, and
// `sentNotes` is always the copy that left (or is still in flight). A lock must never
// replace the draft, and an unlock must never leave the frozen copy in charge.
// 1. A queued card restored after a reload keeps the host draft's notes; withdrawing or
//    finding the queue entry gone can send immediately, without another reload.
// 2. Delivering a partial send must not delete another question's ordinary note.
// 3. A manually acknowledged old snapshot answers with its own notes, so a later change
//    message does not carry a draft note that never left.
// 4. A timeout, a failure, a cancelled countdown and a same-ID retry all return to the
//    editable draft.

const two = `1) Where should the data live?
A Server
B File

2) When should we ship?
A Today
B Tomorrow

Reply with a letter for each.`;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function cardHandle(state) {
  const snapshot = () => ({ id: "a", status: state.status });
  return {
    id: "a",
    get status() { return state.status; },
    queue: {
      async list() { return { items: state.queue }; },
      async withdraw(messageId) {
        const entry = state.queue.find(item => item.id === messageId);
        if (!entry) return { withdrawn: false, reason: "not_found" };
        state.queue = state.queue.filter(item => item !== entry);
        return { withdrawn: true, item: entry };
      },
    },
    refresh: async () => ({ agent: snapshot() }),
    timeline: {
      refetch: async () => ({ agentId: "a", agent: snapshot(), entries: state.entries, hasOlder: false }),
      subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
    },
    send(text, options) {
      state.sends.push({ text, ...options });
      if (options?.activeTurnBehavior === "queue") {
        state.queue = [...state.queue, { id: options.messageId, text }];
        return Promise.resolve();
      }
      if (state.failSends) return Promise.reject(new Error("Transport unavailable"));
      if (state.blockSends) return new Promise(() => {});
      return Promise.resolve();
    },
  };
}

function fixture(t, drafts, state, options = {}) {
  const h = createToolHarness("web", {
    width: 390,
    agents: { a: { status: state.status } },
    preferences: { showAnswerCard: true },
    mountClient: false,
  });
  const s = h.load("client/option-session.ts");
  if (options.timeoutMs !== undefined) s.__setRestoredSendTimeoutForTests(options.timeoutMs);
  const handle = cardHandle(state);
  s.setAnswerDraftStore({
    read: key => drafts[key],
    write: (key, value) => { drafts[key] = typeof value === "function" ? value(drafts[key]) : value; },
    clear: key => { delete drafts[key]; },
  });
  s.setOptionSender((agentId, text, messageId) => messageId
    ? handle.send(text, { messageId, activeTurnBehavior: "interrupt" })
    : handle.send(text), false, id => (id === "a" ? handle : null));
  s.publishAssistantReply("a", { at: 10, text: two });
  t.after(() => {
    s.abortSendHolds();
    s.setOptionSender(null);
    s.setAnswerDraftStore(null);
    h.unmount();
    h.dispose();
  });
  return { s, handle };
}

async function saveNote(s, index, note) {
  s.setNote("a", index, note, 10);
  await sleep(800);
}

async function queuedPartial(t, drafts, state) {
  const first = fixture(t, drafts, state);
  first.s.choose("a", 0, "B", 10, false);
  await saveNote(first.s, 0, "旧注");
  const other = fixture(t, drafts, state);
  other.s.choose("a", 1, "A", 10, false);
  await saveNote(other.s, 1, "先备份");
  state.status = "running";
  await first.s.sendPartialAnswer("a", 10);
  assert.equal(state.sends.at(-1).activeTurnBehavior, "queue");
  await sleep(100);
  return first;
}

test("a queued reload and a successful withdrawal can send the complete draft without another reload", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const first = await queuedPartial(t, drafts, state);
  first.s.abortSendHolds();

  const reloaded = fixture(t, drafts, state);
  await sleep(100);
  let restored = reloaded.s.getOptionSessionAt("a", 10);
  assert.equal(restored.sendState, "queued");
  assert.equal(restored.notes?.[1], "先备份", "the locked card still holds the editable draft");

  await reloaded.s.withdrawQueuedAnswer("a", 10);
  assert.equal(reloaded.s.getOptionSessionAt("a", 10).sendState, "undone");
  state.status = "idle";
  await reloaded.s.sendAnswer("a", 10);
  assert.equal(state.sends.at(-1).text, "1B (旧注) 2A (先备份)");
});

test("a queued reload and an empty queue can send the complete draft without another reload", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const first = await queuedPartial(t, drafts, state);
  const messageId = state.sends.at(-1).messageId;
  first.s.abortSendHolds();

  const reloaded = fixture(t, drafts, state);
  await sleep(100);
  assert.equal(reloaded.s.getOptionSessionAt("a", 10).sendState, "queued");
  assert.equal(reloaded.s.getOptionSessionAt("a", 10).hostQueue, "confirmed");
  state.queue = [];
  reloaded.s.recheckUnconfirmedQueuedAnswer("a", 10);
  await sleep(100);
  const unlocked = reloaded.s.getOptionSessionAt("a", 10);
  assert.equal(unlocked.sendState, "idle");
  assert.equal(unlocked.sendUnconfirmed, true);
  assert.equal(unlocked.queueRetryMessageId, messageId);
  assert.equal(unlocked.notes?.[1], "先备份", "the unlocked card holds the editable draft");

  state.status = "idle";
  await reloaded.s.sendAnswer("a", 10);
  assert.equal(state.sends.at(-1).text, "1B (旧注) 2A (先备份)");
});

test("delivering a partial queued send keeps another question's ordinary note", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const first = await queuedPartial(t, drafts, state);
  const messageId = state.sends.at(-1).messageId;
  const key = first.s.answerDraftKey("a", 10);
  first.s.abortSendHolds();

  const reloaded = fixture(t, drafts, state);
  await sleep(100);
  assert.equal(reloaded.s.getOptionSessionAt("a", 10).sendState, "queued");
  state.queue = [];
  state.entries.push({
    agentId: "a", turnId: "turn-1", seqStart: 20, timestamp: new Date().toISOString(),
    item: { type: "user_message", text: "1B (旧注)", clientMessageId: messageId },
  });
  reloaded.s.recheckUnconfirmedQueuedAnswer("a", 10);
  await sleep(100);
  const sent = reloaded.s.getOptionSessionAt("a", 10);
  assert.equal(sent.sendState, "sent");
  assert.equal(drafts[key].sentAnswer?.text, "1B (旧注)");
  assert.deepEqual(drafts[key].sentAnswer?.notes, { 0: "旧注" });
  assert.equal(drafts[key].notes?.["1"], "先备份", "the ordinary draft note survives the sent write");
});

test("a manually acknowledged old snapshot answers with its frozen notes, not the edited draft", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const first = fixture(t, drafts, state);
  first.s.choose("a", 0, "B", 10, false);
  first.s.setNote("a", 0, "旧注", 10);
  first.s.choose("a", 1, "A", 10);
  assert.equal(first.s.startSendHold("a", 10, 5_000), true);
  await sleep(100);
  first.s.abortSendHolds();

  const second = fixture(t, drafts, state);
  assert.equal(second.s.getOptionSessionAt("a", 10).sendState, "idle");
  await saveNote(second.s, 0, "新注");
  second.s.abortSendHolds();

  const third = fixture(t, drafts, state);
  let restored = third.s.getOptionSessionAt("a", 10);
  assert.equal(restored.notes?.[0], "新注");
  assert.equal(restored.sentNotes?.[0], "旧注");

  third.s.publishUserMessage("a", 11, "1B (旧注) 2A");
  restored = third.s.getOptionSessionAt("a", 10);
  assert.equal(restored.sendState, "sent");
  assert.equal(restored.answeredText, "1B (旧注) 2A");
  assert.equal(restored.notes?.[0], "新注", "the editable draft stays on the card");
  assert.equal(restored.sentNotes?.[0], "旧注", "the sent view keeps the message's own note");

  assert.equal(third.s.openAnswerFollowup("a", 10, "change"), true);
  third.s.choose("a", 1, "B", 10);
  state.status = "idle";
  assert.equal(third.s.startAnswerFollowupHold("a", 10, "en"), true);
  await third.s.sendHeldAnswer("a", 10);
  assert.equal(state.sends.at(-1).text, "Change to: 1B (旧注) 2B");
});

test("a restored send that times out returns to the editable draft", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const first = fixture(t, drafts, state);
  first.s.choose("a", 0, "B", 10, false);
  await saveNote(first.s, 0, "旧注");
  first.s.choose("a", 1, "A", 10);
  const other = fixture(t, drafts, state);
  await saveNote(other.s, 1, "先备份");

  state.blockSends = true;
  void first.s.sendAnswer("a", 10);
  await sleep(100);
  first.s.abortSendHolds();

  const reloaded = fixture(t, drafts, state, { timeoutMs: 20 });
  await sleep(200);
  const unlocked = reloaded.s.getOptionSessionAt("a", 10);
  assert.equal(unlocked.sendState, "idle");
  assert.equal(unlocked.sendUnconfirmed, true);
  assert.equal(unlocked.notes?.[1], "先备份", "the timeout returns to the editable draft");
  assert.equal(unlocked.sentNotes, undefined, "the timeout drops the frozen copy");
});

test("a same-ID retry after an empty queue uses the complete edited draft", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const first = await queuedPartial(t, drafts, state);
  const messageId = state.sends.at(-1).messageId;
  const key = first.s.answerDraftKey("a", 10);
  assert.equal(drafts[key].replyText, two);
  assert.equal(drafts[key].pendingSendQueued, true);
  assert.equal(drafts[key].pendingSendPhase, "sending");
  assert.equal(drafts[key].pendingSendMessageId, messageId);
  first.s.abortSendHolds();

  const reloaded = fixture(t, drafts, state);
  await sleep(100);
  assert.equal(reloaded.s.getOptionSessionAt("a", 10).sendState, "queued");
  assert.equal(reloaded.s.getOptionSessionAt("a", 10).hostQueue, "confirmed");
  state.queue = [];
  reloaded.s.recheckUnconfirmedQueuedAnswer("a", 10);
  await sleep(100);
  assert.equal(reloaded.s.getOptionSessionAt("a", 10).queueRetryMessageId, messageId);
  await saveNote(reloaded.s, 0, "新注");
  state.status = "idle";
  await reloaded.s.sendAnswer("a", 10);
  assert.equal(state.sends.at(-1).messageId, messageId);
  assert.equal(state.sends.at(-1).text, "1B (新注) 2A (先备份)");
});

test("an explicit send failure keeps the editable draft for the next send", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [], failSends: true };
  const first = fixture(t, drafts, state);
  first.s.choose("a", 0, "B", 10, false);
  await saveNote(first.s, 0, "旧注");
  first.s.choose("a", 1, "A", 10);
  await first.s.sendAnswer("a", 10);
  const failed = first.s.getOptionSessionAt("a", 10);
  assert.equal(failed.sendState, "idle");
  assert.ok(failed.sendError);
  assert.equal(failed.notes?.[0], "旧注");
  assert.equal(failed.sentNotes, undefined);
  state.failSends = false;
  await saveNote(first.s, 0, "新注");
  await first.s.sendAnswer("a", 10);
  assert.equal(state.sends.at(-1).text, "1B (新注) 2A");
});

test("cancelling the countdown keeps the editable draft for the next send", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const first = fixture(t, drafts, state);
  first.s.choose("a", 0, "B", 10, false);
  first.s.setNote("a", 0, "旧注", 10);
  first.s.choose("a", 1, "A", 10);
  assert.equal(first.s.startSendHold("a", 10, 5_000), true);
  assert.equal(first.s.cancelSendHold("a", 10), true);
  assert.equal(first.s.getOptionSessionAt("a", 10).sentNotes, undefined);
  await saveNote(first.s, 0, "新注");
  await first.s.sendAnswer("a", 10);
  assert.equal(state.sends.at(-1).text, "1B (新注) 2A");
});

test("a partial send keeps the draft note on a question it did not carry", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const f = fixture(t, drafts, state);
  f.s.choose("a", 0, "B", 10, false);
  f.s.setNote("a", 0, "旧注", 10);
  f.s.setNote("a", 1, "待定", 10);
  await f.s.sendPartialAnswer("a", 10);
  await sleep(100);
  const key = f.s.answerDraftKey("a", 10);
  assert.equal(state.sends.at(-1).text, "1B (旧注)");
  assert.deepEqual(drafts[key].sentAnswer?.notes, { 0: "旧注" });
  assert.equal(drafts[key].notes?.["1"], "待定", "the unanswered question's draft note stays");
});
