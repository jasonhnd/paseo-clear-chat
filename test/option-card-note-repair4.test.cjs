const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Per-question notes: editable notes kept apart from the frozen send snapshot.
// 1. A reload during the countdown restores the frozen snapshot but an editable card
//    keeps the note the reader types afterwards.
// 2. A queued or sending snapshot must not replace the host draft's notes on other
//    questions: another client's saved note survives a partial queue and a withdrawal.
// 3. The frozen notes travel with the sent record so a later change message and the
//    saved sentAnswer.notes keep them.
// 4. Only the questions the message actually carries freeze a note.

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
    async send(text, options) {
      state.sends.push({ text, ...options });
      if (options?.activeTurnBehavior === "queue") state.queue = [...state.queue, { id: options.messageId, text }];
    },
  };
}

function fixture(t, drafts, state, options = {}) {
  const h = createToolHarness("web", {
    width: 390,
    agents: { a: { status: state.status } },
    preferences: { showAnswerCard: true, ...options.preferences },
    mountClient: false,
  });
  const s = h.load("client/option-session.ts");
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
  return { h, s, handle };
}

test("a countdown reload followed by an edit keeps the new note through another reload", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const first = fixture(t, drafts, state);
  first.s.choose("a", 0, "B", 10, false);
  first.s.setNote("a", 0, "旧注", 10);
  first.s.choose("a", 1, "A", 10);
  assert.equal(first.s.startSendHold("a", 10, 5_000), true);
  await sleep(100);
  const key = first.s.answerDraftKey("a", 10);
  assert.deepEqual(drafts[key].pendingSendNotes, { 0: "旧注" });
  first.s.abortSendHolds();

  const second = fixture(t, drafts, state);
  let restored = second.s.getOptionSessionAt("a", 10);
  assert.equal(restored.interruptedSend, true);
  assert.equal(restored.sendState, "idle", "a stopped countdown restores an editable card");
  assert.equal(restored.notes[0], "旧注");
  second.s.setNote("a", 0, "新注", 10);
  await sleep(800);
  assert.equal(drafts[key].notes["0"], "新注", "the edited note is what the draft keeps");
  assert.deepEqual(drafts[key].pendingSendNotes, { 0: "旧注" }, "the old message keeps its own note");

  second.s.abortSendHolds();
  const third = fixture(t, drafts, state);
  restored = third.s.getOptionSessionAt("a", 10);
  assert.equal(restored.notes[0], "新注", "the second reload keeps the edited note");
  await third.s.sendAnswer("a", 10);
  assert.equal(state.sends.at(-1).text, "1B (新注) 2A");
});

test("withdrawing a partial queue send keeps another client's note on another question", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const first = fixture(t, drafts, state);
  first.s.choose("a", 0, "B", 10, false);
  first.s.setNote("a", 0, "旧注", 10);
  await sleep(800);

  const other = fixture(t, drafts, state);
  other.s.choose("a", 1, "A", 10, false);
  other.s.setNote("a", 1, "先备份", 10);
  await sleep(800);
  const key = first.s.answerDraftKey("a", 10);
  assert.equal(drafts[key].notes["1"], "先备份");

  state.status = "running";
  await first.s.sendPartialAnswer("a", 10);
  assert.equal(state.sends.at(-1).text, "1B (旧注)");
  assert.equal(state.sends.at(-1).activeTurnBehavior, "queue");
  assert.equal(first.s.getOptionSessionAt("a", 10).sendState, "queued");
  await sleep(100);
  assert.equal(drafts[key].notes["1"], "先备份", "the queued write keeps the other client's note");
  assert.deepEqual(drafts[key].pendingSendNotes, { 0: "旧注" }, "only the sent question freezes a note");

  await first.s.withdrawQueuedAnswer("a", 10);
  assert.equal(first.s.getOptionSessionAt("a", 10).sendState, "undone");
  await sleep(100);
  assert.equal(drafts[key].notes["1"], "先备份", "the withdrawal keeps it too");
  assert.equal(drafts[key].notes["0"], "旧注");

  const reloaded = fixture(t, drafts, state);
  assert.equal(reloaded.s.getOptionSessionAt("a", 10).notes[1], "先备份");
  assert.equal(reloaded.s.answerText("a", 10), "1B (旧注) 2A (先备份)");
});

test("a queued send restored and delivered keeps its frozen note for a later change", async t => {
  const drafts = {};
  const state = { status: "running", sends: [], queue: [], entries: [] };
  const first = fixture(t, drafts, state);
  first.s.choose("a", 0, "B", 10, false);
  first.s.setNote("a", 0, "旧注", 10);
  first.s.choose("a", 1, "A", 10);
  await sleep(800);
  await first.s.sendAnswer("a", 10);
  assert.equal(state.sends[0].text, "1B (旧注) 2A");
  assert.equal(state.sends[0].activeTurnBehavior, "queue");
  assert.equal(first.s.getOptionSessionAt("a", 10).sendState, "queued");
  await sleep(100);
  const key = first.s.answerDraftKey("a", 10);
  assert.deepEqual(drafts[key].pendingSendNotes, { 0: "旧注" });
  const messageId = state.sends[0].messageId;
  first.s.abortSendHolds();

  const second = fixture(t, drafts, state);
  await sleep(100);
  let restored = second.s.getOptionSessionAt("a", 10);
  assert.equal(restored.sendState, "queued");
  assert.deepEqual(restored.sentNotes, { 0: "旧注" }, "the reload restores the frozen notes");

  state.queue = [];
  state.entries.push({
    agentId: "a", turnId: "turn-1", seqStart: 20, timestamp: new Date().toISOString(),
    item: { type: "user_message", text: "1B (旧注) 2A", clientMessageId: messageId },
  });
  second.s.recheckUnconfirmedQueuedAnswer("a", 10);
  await sleep(100);
  restored = second.s.getOptionSessionAt("a", 10);
  assert.equal(restored.sendState, "sent");
  assert.equal(drafts[key].sentAnswer.text, "1B (旧注) 2A");
  assert.deepEqual(drafts[key].sentAnswer.notes, { 0: "旧注" }, "the sent record keeps the frozen notes");

  second.s.abortSendHolds();
  const third = fixture(t, drafts, state);
  restored = third.s.getOptionSessionAt("a", 10);
  assert.equal(restored.sendState, "sent");
  assert.equal(third.s.openAnswerFollowup("a", 10, "change"), true);
  third.s.choose("a", 1, "B", 10);
  assert.equal(third.s.startAnswerFollowupHold("a", 10, "en"), true);
  await third.s.sendHeldAnswer("a", 10);
  assert.equal(state.sends.at(-1).text, "Change to: 1B (旧注) 2B");
});

test("a partial send freezes only the notes of the questions it carries", async t => {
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
  assert.deepEqual(drafts[key].sentAnswer.notes, { 0: "旧注" });
});
