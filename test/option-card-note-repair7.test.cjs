const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Seventh repair round: the change follow-up must preview the message it will send.
// The answer that left keeps its own notes; the ordinary draft on the card may hold a
// different note and must not appear in the change preview.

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
      return Promise.resolve();
    },
  };
}

function fixture(t, drafts, state) {
  const h = createToolHarness("web", {
    width: 390,
    agents: { a: { status: state.status } },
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
  s.publishAssistantReply("a", { at: 10, text: mixed });
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "popover", compact: true } });
  t.after(() => {
    s.abortSendHolds();
    s.setOptionSender(null);
    s.setAnswerDraftStore(null);
    h.unmount();
    h.dispose();
  });
  return { h, s, draw };
}

test("a change follow-up previews the frozen note and equals the message it sends", async t => {
  const drafts = {};
  const state = { status: "idle", sends: [], queue: [], entries: [] };
  const a = fixture(t, drafts, state);
  a.s.choose("a", 0, "B", 10, false);
  a.s.setNote("a", 0, "旧注", 10);
  a.s.openCustom("a", 1, 10);
  a.s.setCustomDraft("a", 1, "Ship it", 10);
  a.s.confirmCustom("a", 1, 10);
  await sleep(800);

  // Another device saves a different note before this one sends.
  const b = fixture(t, drafts, state);
  await sleep(100);
  b.s.setNote("a", 0, "新注", 10);
  await sleep(800);

  await a.s.sendAnswer("a", 10);
  await sleep(100);
  a.s.abortSendHolds();
  const key = a.s.answerDraftKey("a", 10);
  assert.equal(drafts[key].sentAnswer?.text.includes("旧注"), true);

  const c = fixture(t, drafts, state);
  await sleep(100);
  const sent = c.s.getOptionSessionAt("a", 10);
  assert.equal(sent.sendState, "sent");
  assert.equal(sent.notes?.[0], "新注");
  assert.equal(sent.sentNotes?.[0], "旧注");
  assert.equal(c.s.openAnswerFollowup("a", 10, "change"), true);
  c.s.openCustom("a", 1, 10);
  c.s.setCustomDraft("a", 1, "Ship tonight", 10);
  c.s.confirmCustom("a", 1, 10);

  const preview = byId(c.h, c.draw(), "option-send-preview");
  assert.ok(preview, "the change card renders the full preview");
  const previewText = c.h.text(preview);
  assert.match(previewText, /旧注/);
  assert.doesNotMatch(previewText, /新注/);
  assert.match(previewText, /^Change to: /);

  assert.equal(c.s.startAnswerFollowupHold("a", 10, "en"), true);
  await c.s.sendHeldAnswer("a", 10);
  assert.equal(state.sends.at(-1).text, previewText, "the preview is the message that leaves");
});
