const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// A queued card keeps the answer line it showed before the send. The line is built from
// the frozen send snapshot, stays read-only, and disappears when the queue entry is taken
// back.

const two = `1) Where should the data live?
A Server
B File

2) When should we ship?
A Today
B Tomorrow

Reply with a letter for each.`;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];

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
      if (options?.activeTurnBehavior === "queue") state.queue = [...state.queue, { id: options.messageId, text }];
      return Promise.resolve();
    },
  };
}

function fixture(t, drafts, state, agentStatus = state.status) {
  const h = createToolHarness("web", {
    width: 390,
    agents: { a: { status: agentStatus } },
    preferences: { showAnswerCard: true },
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
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  t.after(() => {
    s.abortSendHolds();
    s.setOptionSender(null);
    s.setAnswerDraftStore(null);
    h.unmount();
    h.dispose();
  });
  return { h, s, draw };
}

async function queueCard(t, drafts, state) {
  const a = fixture(t, drafts, state);
  a.s.choose("a", 0, "B", 10, false);
  a.s.setNote("a", 0, "旧注", 10);
  a.s.choose("a", 1, "A", 10);
  await sleep(800);
  state.status = "running";
  await a.s.sendAnswer("a", 10);
  assert.equal(a.s.getOptionSessionAt("a", 10).sendState, "queued");
  await sleep(100);
  return a;
}

test("a queued card shows the frozen answer line with its note", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const a = await queueCard(t, drafts, state);
  const line = byId(a.h, a.draw(), "option-queued-review");
  assert.ok(line, "the queued card keeps the answer line");
  assert.match(a.h.text(line), /旧注/);
  assert.equal(byId(a.h, a.draw(), "option-note-add"), undefined);
  assert.equal(byId(a.h, a.draw(), "option-note-edit"), undefined);
  assert.equal(byId(a.h, a.draw(), "option-note-clear"), undefined);
});

test("a reloaded queued card shows the same frozen answer line", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const a = await queueCard(t, drafts, state);
  a.s.abortSendHolds();

  const b = fixture(t, drafts, state);
  await sleep(100);
  assert.equal(b.s.getOptionSessionAt("a", 10).sendState, "queued");
  const line = byId(b.h, b.draw(), "option-queued-review");
  assert.ok(line, "the restored queued card keeps the answer line");
  assert.match(b.h.text(line), /旧注/);
});

test("the queued answer line does not take a later draft note", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const a = fixture(t, drafts, state);
  a.s.choose("a", 0, "B", 10, false);
  a.s.setNote("a", 0, "旧注", 10);
  a.s.choose("a", 1, "A", 10);
  await sleep(800);

  const other = fixture(t, drafts, state);
  await sleep(100);
  other.s.setNote("a", 0, "新注", 10);
  await sleep(800);

  state.status = "running";
  await a.s.sendAnswer("a", 10);
  await sleep(100);
  a.s.abortSendHolds();

  const b = fixture(t, drafts, state);
  await sleep(100);
  assert.equal(b.s.getOptionSessionAt("a", 10).sendState, "queued");
  assert.equal(b.s.getOptionSessionAt("a", 10).notes?.[0], "新注");
  const line = byId(b.h, b.draw(), "option-queued-review");
  assert.ok(line);
  assert.match(b.h.text(line), /旧注/);
  assert.doesNotMatch(b.h.text(line), /新注/);
});

test("withdrawing the queue entry removes the queued answer line", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const a = await queueCard(t, drafts, state);
  a.s.abortSendHolds();
  const b = fixture(t, drafts, state, "idle");
  await sleep(100);
  assert.ok(byId(b.h, b.draw(), "option-queued-review"));

  await b.s.withdrawQueuedAnswer("a", 10);
  assert.equal(b.s.getOptionSessionAt("a", 10).sendState, "undone");
  state.status = "idle";
  const tree = b.h.draw();
  assert.equal(byId(b.h, tree, "option-queued-review"), undefined);
  assert.ok(byId(b.h, tree, "option-send"), "the card is editable again");
});
