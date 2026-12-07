const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The Answer queue reads the whole turn to find the waiting reply. That same page proves
// the card context, so a queue card must show the same "Your last message" and "This turn"
// lines as the in-conversation card, and switching cards must never borrow another
// conversation's context. A context failure may remove the lines, never the card.

const NOW = Date.UTC(2026, 0, 4, 12);
const A1 = NOW - 600_000;
const B1 = NOW - 500_000;
const reply = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";
const turn = () => new Promise(setImmediate);

const row = (agentId, askedAt) => ({
  agentId,
  title: `${agentId} conversation`,
  askedAt,
  questionCount: 1,
  firstQuestionTitle: "Which plan?",
});
const entry = (type, text, at, detail) => ({
  timestamp: new Date(at).toISOString(),
  item: { type, text, ...(detail ? { detail } : {}) },
});
const page = (id, at, asked, file, command) => ({
  agentId: id,
  agent: { id, status: "idle", lastUserMessageAt: new Date(at - 3000).toISOString() },
  entries: [
    entry("user_message", asked, at - 3000),
    entry("tool_call", undefined, at - 2000, {
      type: "edit", filePath: file, unifiedDiff: "--- a\n+++ b\n@@ -1 +1 @@\n-a\n+b\n+c",
    }),
    entry("tool_call", undefined, at - 1000, {
      type: "shell", command, exitCode: 1, output: "SECRET OUTPUT",
    }),
    entry("assistant_message", reply, at),
  ],
});

function fixture(t) {
  const state = {
    rows: [row("a1", A1), row("b1", B1)],
    pages: new Map([
      ["a1", page("a1", A1, "Ship it", "/Users/someone/proj/client/a.ts", "npm test")],
      ["b1", page("b1", B1, "Wait for B", "src/b.ts", "npm run b")],
    ]),
  };
  const agents = {
    ref(ref) {
      const id = ref.id;
      return {
        id,
        timeline: { async refetch() { return state.pages.get(id); } },
        current: () => undefined,
        subscribe: () => () => {},
        async send() {},
      };
    },
  };
  const h = createToolHarness("web", {
    locale: "en",
    width: 1280,
    paseo: { agents },
    historyRpc: {
      async unanswered() {
        return {
          rows: state.rows,
          unchecked: [],
          checkedConversations: state.rows.map(item => item.agentId),
          listedConversations: state.rows.map(item => item.agentId),
          directoryPartial: false,
        };
      },
    },
    preferences: { sendHold: false, textScale: 1 },
  });
  const session = h.load("client/option-session.ts");
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  session.setOptionSender(() => assert.fail("the queue must not use the composer sender"));
  t.after(() => { h.unmount(); session.abortSendHolds(); h.dispose(); });
  const props = {
    theme: { colors: {} },
    layout: { compact: false, platform: "web" },
    host: { id: "host" },
    params: {},
  };
  const draw = () => h.draw({ type: Screen, props });
  const one = (id, root) => h.nodes(root ?? draw(), node => node.props.testID === id)[0];
  async function settle() {
    for (let i = 0; i < 6; i++) { draw(); await turn(); }
    return draw();
  }
  const listRows = () => h.nodes(draw(), node => node.props.testID === "answer-queue-row");
  const pick = index => listRows()[index].props.onPress();
  return { h, session, one, settle, listRows, pick, draw };
}

test("the queue card publishes the turn context and opens the same panel", async t => {
  const q = fixture(t);
  const contexts = q.h.load("client/answer-context.ts");
  const overlay = q.h.load("client/components/option-card.tsx");
  const tree = await q.settle();
  const context = contexts.getCardContext("a1", A1);
  assert.ok(context, "the queue read did not publish a context");
  assert.equal(context.asked, "Ship it");
  assert.equal(context.toolCalls, 2);
  assert.equal(context.files, 1);
  const contextText = q.h.text(q.one("option-context", tree));
  assert.ok(contextText.startsWith("Your last message: Ship it\nThis turn: 2 tool calls · 1 file edited\n"), contextText);
  assert.ok(q.one("option-context-turn", tree), "the turn line is missing");
  assert.ok(q.one("option-reply-open", tree), "the reply entry is missing");
  assert.equal(overlay.cardOverlayIsOpen(), false);
  q.one("option-context-turn", tree).props.onPress();
  const opened = await q.settle();
  assert.ok(q.one("option-turn-details", opened), "the panel did not open inside the queue card");
  assert.equal(overlay.cardOverlayIsOpen(), true, "the queue cannot see the open panel");
});

test("switching queue cards keeps each context on its own conversation and turn", async t => {
  const q = fixture(t);
  const contexts = q.h.load("client/answer-context.ts");
  await q.settle();
  assert.equal(contexts.getCardContext("a1", A1).asked, "Ship it");
  assert.equal(contexts.getCardContext("b1", B1), null, "b1 was not read yet");
  assert.match(q.h.text(q.one("option-context")), /Ship it/);

  q.pick(1);
  const tree = await q.settle();
  assert.equal(contexts.getCardContext("a1", A1).asked, "Ship it", "switching changed a1's context");
  assert.equal(contexts.getCardContext("b1", B1).asked, "Wait for B");
  assert.deepEqual(contexts.getCardContext("b1", B1).fileDetails.map(file => file.path), ["src/b.ts"]);
  const shown = q.h.text(q.one("option-context", tree));
  assert.match(shown, /Wait for B/);
  assert.doesNotMatch(shown, /Ship it/, "the b1 card borrowed a1's context");
});

test("a context scan failure leaves the queue card visible without the context line", async t => {
  const q = fixture(t);
  const contexts = q.h.load("client/answer-context.ts");
  const original = contexts.buildCardContexts;
  contexts.buildCardContexts = () => { throw new Error("context unavailable"); };
  t.after(() => { contexts.buildCardContexts = original; });
  const tree = await q.settle();
  assert.equal(contexts.getCardContext("a1", A1), null);
  assert.ok(q.one("option-card", tree), "the card disappeared with the context");
  assert.ok(q.one("option-reply-open", tree), "the reply entry disappeared with the context");
  assert.equal(q.one("option-context", tree), undefined, "a failed context still drew a block");
  assert.match(q.h.text(q.one("option-send", tree)), /a1 conversation/);
});

test("the queue card's panel keeps output and home paths off the screen", async t => {
  const q = fixture(t);
  await q.settle();
  q.one("option-context-turn").props.onPress();
  const tree = await q.settle();
  const panel = q.one("option-turn-details", tree);
  assert.ok(panel, "the panel did not open");
  const text = q.h.text(panel);
  assert.ok(!text.includes("SECRET OUTPUT"), "the panel shows the command output");
  assert.ok(!text.includes("/Users/someone"), "the panel shows the home path");
  assert.equal(q.one("option-turn-command-0", tree).props.style.color, q.h.tokens.danger);
});
