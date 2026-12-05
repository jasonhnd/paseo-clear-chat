const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const reply = "1) Which release?\nA Stable\nB Preview\n\nReply: A";
const at = Date.now() - 60_000;
const turn = () => new Promise(setImmediate);
const request = kind => ({ id: "permission", kind, name: "Request", actions: null });
const agent = (id, kinds) => ({ id, status: "idle", pendingPermissions: kinds.map(request) });

function fixture(t, { refresh, popover = false, close = () => {} } = {}) {
  const refs = [];
  const listeners = new Map();
  const h = createToolHarness("ios", {
    agents: { current: { status: "idle" }, other: { status: "idle" } },
    preferences: { textScale: 1.4, showAnswerContext: false },
    paseo: { agents: { ref(ref) {
      refs.push(ref);
      return {
        refresh: async () => ({ agent: refresh ? await refresh(ref.id) : agent(ref.id, []) }),
        subscribe(listener) {
          listeners.set(ref.id, listener);
          return () => listeners.delete(ref.id);
        },
        respondToPermission() { assert.fail("the answer card cannot respond to permissions"); },
      };
    } } },
  });
  const session = h.load("client/option-session.ts");
  session.setOptionSender(() => assert.fail("opening a conversation must not send an answer"));
  for (const id of ["current", "other"]) session.publishAssistantReply(id, { at, text: reply });
  const Card = popover ? h.load("client/components/answer-pill-content.tsx").AnswerPillContent
    : h.load("client/components/option-card.tsx").OptionCard;
  const draw = (agentId = "current", openAgent) => h.draw({ type: Card, props: popover ? {
    agentId, context: "agent", workspaceId: "workspace", host: { id: "host" },
    theme: { colors: {} }, layout: { compact: true, platform: "ios" }, close,
  } : { agentId, at, serverId: "host", tokens: h.tokens, openAgent } });
  const byId = (tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
  const notice = tree => byId(tree, "option-pending-permission");
  const update = (id, snapshot) => listeners.get(id)?.({ kind: "upsert", agent: snapshot });
  t.after(() => { h.unmount(); h.dispose(); });
  return { h, session, refs, listeners, draw, byId, notice, update };
}

test("the letter card shows one scaled plan or question notice for its own conversation", async t => {
  const f = fixture(t, { refresh: id => agent(id, ["tool", "plan", "question"]) });
  const opened = [];
  const draw = () => f.draw("current", () => opened.push("current"));
  draw();
  await turn();
  const plan = f.notice(draw());
  const texts = f.h.nodes(plan, node => node.type === "Text");
  assert.equal(f.h.text(texts[0]), "This conversation is also waiting for you: plan approval");
  assert.ok(texts.every(node => node.props.style.fontSize === f.h.tokens.fs(12)));
  const buttons = f.h.nodes(plan, node => node.props.accessibilityRole === "button");
  assert.deepEqual(buttons.map(button => f.h.text(button)), ["Open conversation"]);
  f.byId(draw(), "option-row-A").props.onPress();
  buttons[0].props.onPress();
  assert.deepEqual(opened, ["current"]);
  assert.deepEqual(f.session.getOptionSessionAt("current", at).choices, { 0: "A" });
  assert.equal(f.session.getOptionSessionAt("current", at).sendState, "idle");
  assert.deepEqual(f.refs, [{ kind: "agent", key: "current", hostId: "host", id: "current" }]);
  f.update("current", agent("current", ["question"]));
  assert.match(f.h.text(f.notice(draw())), /waiting for you: question/);
  f.update("current", agent("current", []));
  assert.equal(f.notice(draw()), undefined);
});

test("the notice ignores other kinds and agents, including a stale read after an update or switch", async t => {
  let finish;
  const f = fixture(t, { refresh: id => id === "current" ? new Promise(resolve => { finish = resolve; }) : agent(id, []) });
  assert.equal(f.notice(f.draw()), undefined);
  const lateListener = f.listeners.get("current");
  f.update("current", agent("other", ["plan"]));
  assert.equal(f.notice(f.draw()), undefined);
  f.update("current", agent("current", ["tool", "mode", "other", undefined]));
  finish(agent("current", ["plan"]));
  await turn();
  assert.equal(f.notice(f.draw()), undefined);

  f.update("current", agent("current", ["question"]));
  assert.ok(f.notice(f.draw()));
  assert.equal(f.notice(f.draw("other")), undefined);
  assert.equal(f.listeners.has("current"), false);
  lateListener({ kind: "upsert", agent: agent("current", ["question"]) });
  await turn();
  assert.equal(f.notice(f.draw("other")), undefined);
});

test("opening the conversation from a composer sheet only dismisses the sheet", async t => {
  let closes = 0;
  const f = fixture(t, { refresh: id => agent(id, ["question"]), popover: true, close: () => { closes++; } });
  f.draw();
  await turn();
  const tree = f.draw();
  assert.match(f.h.text(f.notice(tree)), /waiting for you: question/);
  f.byId(tree, "option-pending-permission-open").props.onPress();
  assert.equal(closes, 1);
  assert.equal(f.session.getOptionSessionAt("current", at).sendState, "idle");
});
