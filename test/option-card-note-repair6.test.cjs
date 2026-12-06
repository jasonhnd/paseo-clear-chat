const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Per-question notes: locked previews and continue writes.
// 1. A locked or sent mixed-answer card shows the frozen preview, never a draft note
//    that has not left this client.
// 2. Continue (resume) writes must merge ordinary notes against the host's current
//    revision, so another client's saved note on another question survives; the same
//    holds for the rollback after a failed resume.

const two = `1) Where should the data live?
A Server
B File

2) When should we ship?
A Today
B Tomorrow

Reply with a letter for each.`;

const mixed = `1) Where should the data live?
A Server
B File

2) Which note?
A Short
B Long
C Other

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

function plainStore(drafts) {
  return {
    read: key => drafts[key],
    write: (key, value) => { drafts[key] = typeof value === "function" ? value(drafts[key]) : value; },
    clear: key => { delete drafts[key]; },
  };
}

function mergeStore(host, cache) {
  const store = {
    mergeOnWrite: true,
    gate: null,
    read: key => cache[key],
    write(key, value) {
      const apply = () => {
        const previous = host[key];
        const merged = typeof value === "function" ? value(previous) : value;
        if (merged === undefined) return;
        host[key] = merged;
        cache[key] = merged;
      };
      const gate = store.gate;
      if (gate) { store.gate = null; return gate.promise.then(apply); }
      apply();
      return Promise.resolve();
    },
    clear(key) { delete host[key]; delete cache[key]; },
  };
  return store;
}

function cardFixture(t, store, state, reply = mixed, status = null) {
  const h = createToolHarness("web", {
    width: 390,
    agents: { a: { status: status ?? state.status } },
    preferences: { showAnswerCard: true },
    mountClient: false,
  });
  const s = h.load("client/option-session.ts");
  const handle = cardHandle(state);
  s.setAnswerDraftStore(store);
  s.setOptionSender((agentId, text, messageId) => messageId
    ? handle.send(text, { messageId, activeTurnBehavior: "interrupt" })
    : handle.send(text), false, id => (id === "a" ? handle : null));
  s.publishAssistantReply("a", { at: 10, text: reply });
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "popover", compact: true } });
  t.after(() => {
    s.abortSendHolds();
    s.setOptionSender(null);
    s.setAnswerDraftStore(null);
    h.unmount();
    h.dispose();
  });
  return { h, s, draw, store };
}

test("a mixed locked card previews the frozen note after a reload, not the draft note", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const a = cardFixture(t, plainStore(drafts), state);
  a.s.choose("a", 0, "B", 10, false);
  a.s.setNote("a", 0, "旧注", 10);
  a.s.openCustom("a", 1, 10);
  a.s.setCustomDraft("a", 1, "Ship it", 10);
  a.s.confirmCustom("a", 1, 10);
  await sleep(800);

  // The other device changes the same question before this one sends.
  const b = cardFixture(t, plainStore(drafts), state);
  await sleep(100);
  b.s.setNote("a", 0, "新注", 10);
  await sleep(800);

  state.status = "running";
  await a.s.sendAnswer("a", 10);
  assert.equal(state.sends[0].activeTurnBehavior, "queue");
  assert.match(state.sends[0].text, /旧注/);
  const queueText = state.sends[0].text;
  const messageId = state.sends[0].messageId;
  await sleep(100);
  a.s.abortSendHolds();

  const c = cardFixture(t, plainStore(drafts), state);
  await sleep(100);
  assert.equal(c.s.getOptionSessionAt("a", 10).sendState, "queued");
  assert.equal(c.s.getOptionSessionAt("a", 10).notes?.[0], "新注");
  let preview = byId(c.h, c.draw(), "option-send-preview");
  assert.ok(preview, "the locked narrow card renders the full preview");
  assert.match(c.h.text(preview), /旧注/);
  assert.doesNotMatch(c.h.text(preview), /新注/);

  state.status = "idle";
  state.queue = [];
  state.entries.push({
    agentId: "a", turnId: "turn-1", seqStart: 20, timestamp: new Date().toISOString(),
    item: { type: "user_message", text: queueText, clientMessageId: messageId },
  });
  c.s.recheckUnconfirmedQueuedAnswer("a", 10);
  await sleep(100);
  assert.equal(c.s.getOptionSessionAt("a", 10).sendState, "sent");

  const d = cardFixture(t, plainStore(drafts), state);
  await sleep(100);
  assert.equal(d.s.getOptionSessionAt("a", 10).sendState, "sent");
  preview = byId(d.h, d.draw(), "option-send-preview");
  assert.ok(preview, "the sent narrow card renders the full preview");
  assert.match(d.h.text(preview), /旧注/);
  assert.doesNotMatch(d.h.text(preview), /新注/);
});

test("continue writes merge the host's ordinary notes on other questions", async t => {
  const host = {};
  const cacheA = {};
  const cacheB = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const a = cardFixture(t, mergeStore(host, cacheA), state, two);
  a.s.choose("a", 0, "B", 10, false);
  a.s.setNote("a", 0, "旧注", 10);
  await sleep(800);

  const b = cardFixture(t, mergeStore(host, cacheB), state, two);
  b.s.choose("a", 1, "A", 10, false);
  b.s.setNote("a", 1, "先备份", 10);
  await sleep(800);
  const key = a.s.answerDraftKey("a", 10);
  assert.equal(host[key].notes?.["1"], "先备份");

  a.s.publishUserMessage("a", 11, "Please continue.");
  assert.equal(a.s.getOptionSessionAt("a", 10).followupStatus, "waiting");
  assert.equal(await a.s.resumeAnswerDraft("a", 10), true);
  assert.equal(host[key].notes?.["0"], "旧注");
  assert.equal(host[key].notes?.["1"], "先备份", "the other client's note survives Continue");
  assert.equal(host[key].resumed, true);
});

test("a failed continue rollback keeps the host's ordinary notes on other questions", async t => {
  const host = {};
  const cacheA = {};
  const cacheB = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const aStore = mergeStore(host, cacheA);
  const a = cardFixture(t, aStore, state, two);
  a.s.choose("a", 0, "B", 10, false);
  a.s.setNote("a", 0, "旧注", 10);
  await sleep(800);

  const b = cardFixture(t, mergeStore(host, cacheB), state, two);
  b.s.choose("a", 1, "A", 10, false);
  b.s.setNote("a", 1, "先备份", 10);
  await sleep(800);
  const key = a.s.answerDraftKey("a", 10);

  a.s.publishUserMessage("a", 11, "Please continue.");
  assert.equal(a.s.getOptionSessionAt("a", 10).followupStatus, "waiting");
  let release;
  aStore.gate = { promise: new Promise(resolve => { release = resolve; }) };
  const pending = a.s.resumeAnswerDraft("a", 10);
  for (let i = 0; i < 50 && aStore.gate; i++) await sleep(10);
  assert.equal(aStore.gate, null, "the resume write reached the store");
  a.s.publishAssistantReply("a", { at: 20, text: two });
  release();
  assert.equal(await pending, false);
  assert.equal(host[key].notes?.["1"], "先备份", "the rollback keeps the other client's note");
  assert.equal(host[key].resumed, undefined);
});
