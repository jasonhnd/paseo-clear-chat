const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const first = "1) Which rollout?\nA Blue-green\nB Canary\n\n2) Which database?\nA Postgres\nB SQLite\n\nReply with a letter for each.";
const second = "1) Which region?\nA East\nB West\n\nReply with a letter.";
const third = "1) Which release?\nA Stable\nB Preview\n\nReply with a letter.";
const prose = "Thanks. I will use whatever you pick.";

function fixture(t, options = {}) {
  const agents = { a: { status: "idle", cwd: options.lastDecision ? "test-project" : undefined } };
  const h = createToolHarness("web", {
    locale: options.locale ?? "en", agents, storeRedraw: true, mountClient: false,
    preferences: { sendHold: options.sendHold ?? false, textScale: options.textScale ?? 1 },
  });
  const session = h.load("client/option-session.ts");
  const lastDecision = h.load("client/last-decision.ts");
  if (options.lastDecision) lastDecision.setLastDecisionReader(async () => ({ matches: [options.lastDecision] }));
  const { AnswerPillContent } = h.load("client/components/answer-pill-content.tsx");
  const data = new Map();
  session.setAnswerDraftStore({
    read: key => data.get(key),
    write: (key, value) => data.set(key, typeof value === "function" ? value(data.get(key)) : value),
    clear: key => data.delete(key),
  });
  const sends = [];
  session.setOptionSender(async (agentId, text) => { sends.push([agentId, text]); });
  let closes = 0;
  const props = {
    context: "agent", agentId: "a", workspaceId: "w1", theme: { colors: {} },
    layout: { compact: options.compact ?? false, platform: "web" }, close: () => { closes += 1; },
  };
  const publish = (at, text, agentId = "a") => session.publishAssistantReply(agentId, { at, text });
  const draw = () => h.draw({ type: AnswerPillContent, props });
  const byId = id => h.nodes(h.currentTree(), node => node.props.testID === id)[0];
  const press = id => {
    const control = byId(id);
    assert.ok(control, `${id} is visible`);
    assert.notEqual(control.props.disabled, true, `${id} is enabled`);
    control.props.onPress();
    draw();
  };
  t.after(() => {
    h.unmount();
    session.setOptionSender(null);
    session.setAnswerDraftStore(null);
    lastDecision.setLastDecisionReader(null);
    h.dispose();
  });
  publish(10, first);
  draw();
  return { h, session, data, sends, agents, publish, draw, byId, press, closes: () => closes,
    view: () => h.text(byId("option-question-content")) };
}

test("an open panel keeps its question, choices, and position until Show it is pressed", t => {
  const f = fixture(t);
  f.press("option-row-B");
  f.press("option-question-1");
  f.press("option-row-A");
  assert.match(f.view(), /Which database/);
  assert.equal(f.byId("option-show-newer"), undefined);

  f.publish(20, second);
  assert.match(f.view(), /Which database/);
  assert.match(f.byId("option-row-A").props.accessibilityLabel, /Postgres/);
  assert.equal(f.byId("option-row-A").props.accessibilityState.selected, true);
  assert.equal(f.h.text(f.byId("option-show-newer")), "A newer question is waiting · Show it");

  f.press("option-show-newer");
  assert.match(f.view(), /Which region/);
  assert.equal(f.byId("option-show-newer"), undefined);
  assert.deepEqual(f.session.getOptionSessionAt("a", 10).choices, { 0: "B", 1: "A" });
  assert.deepEqual(f.session.getOptionSessionAt("a", 20).choices, {});

  f.publish(30, third);
  assert.match(f.view(), /Which region/, "the newly selected card is also kept");
  f.press("option-show-newer");
  assert.match(f.view(), /Which release/);
  assert.equal(f.closes(), 0);
});

test("Show it opens the newest card, not the first card that arrived", t => {
  const f = fixture(t);
  f.publish(20, second);
  const showIt = f.byId("option-show-newer");
  f.publish(30, third);
  assert.match(f.view(), /Which rollout/);
  showIt.props.onPress();
  f.draw();
  assert.match(f.view(), /Which release/);
  assert.equal(f.byId("option-show-newer"), undefined);
});

test("sending the kept card sends its choices and the next open shows the newest card", async t => {
  const f = fixture(t);
  f.press("option-row-B");
  f.press("option-question-1");
  f.press("option-row-A");
  f.publish(20, second);
  f.press("option-send");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.sends, [["a", "1B 2A"]]);
  assert.equal(f.session.getOptionSessionAt("a", 10).sendState, "sent");
  assert.equal(f.byId("option-card"), undefined, "the panel does not switch before closing");
  assert.equal(f.closes(), 1);
  f.h.unmount();
  f.draw();
  assert.match(f.view(), /Which region/);
  assert.equal(f.byId("option-show-newer"), undefined);
});

test("the undo window keeps the earlier card until the send succeeds", async t => {
  const f = fixture(t, { sendHold: true });
  f.press("option-row-B");
  f.press("option-question-1");
  f.press("option-row-A");
  f.press("option-send");
  f.publish(20, second);
  assert.match(f.view(), /Which database/);
  assert.ok(f.byId("option-show-newer"));
  assert.equal(f.closes(), 0);
  f.press("option-hold-undo");
  assert.equal(f.byId("option-hold-send"), undefined);
  assert.deepEqual(f.sends, []);
  assert.equal(f.closes(), 0);

  f.press("option-send");
  f.press("option-hold-send");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.sends, [["a", "1B 2A"]]);
  assert.equal(f.closes(), 1);
  f.h.unmount();
  f.draw();
  assert.match(f.view(), /Which region/);
});

test("Not options asks once, then dismisses the kept card and the next open shows the newest card", t => {
  const f = fixture(t);
  f.publish(20, second);
  f.press("option-dismiss");
  assert.ok(f.byId("option-dismiss-confirm"), "the kept card asks before closing");
  assert.ok(f.session.getOptionSessionAt("a", 10));
  f.press("option-dismiss-yes");
  assert.equal(f.session.getOptionSessionAt("a", 10), null);
  assert.equal(f.byId("option-card"), undefined, "the panel does not switch before closing");
  assert.equal(f.closes(), 1);
  f.h.unmount();
  f.draw();
  assert.match(f.view(), /Which region/);
  assert.equal(f.byId("option-show-newer"), undefined);
});

test("closing the panel keeps the earlier draft but reopens on the newest card", t => {
  const f = fixture(t);
  f.press("option-row-B");
  f.publish(20, second);
  assert.match(f.view(), /Which rollout/);
  f.h.unmount();
  f.draw();
  assert.match(f.view(), /Which region/);
  assert.equal(f.byId("option-show-newer"), undefined);
  assert.equal(f.session.getOptionSessionAt("a", 10).choices[0], "B");
});

test("a question in another conversation does not add the switch action", t => {
  const f = fixture(t);
  f.publish(20, second, "b");
  assert.match(f.view(), /Which rollout/);
  assert.equal(f.byId("option-show-newer"), undefined);
});

test("the existing follow-up rule ends the kept card without letting it send", async t => {
  const f = fixture(t);
  const { session } = f;
  f.press("option-row-B");
  f.press("option-question-1");
  f.press("option-row-A");
  const staleSend = f.byId("option-send").props.onPress;
  f.data.set(session.answerDraftKey("a", 10), {
    schema: 1, replyText: first, choices: { 0: "B", 1: "A" }, customDrafts: {}, customOpen: {}, activeQuestion: 1,
  });
  session.publishUserMessage("a", 15, "Please wait until tomorrow.");
  assert.equal(session.getOptionSessionAt("a", 10).followupStatus, "waiting");
  f.publish(20, second);
  assert.equal(session.getOptionSessionAt("a", 10).followupStatus, "ended");
  assert.match(f.view(), /Which database/);
  assert.ok(f.byId("option-ended-message"));
  assert.ok(f.byId("option-show-newer"));
  for (const id of ["option-resume", "option-send", "option-send-answered", "option-hold-send"]) {
    assert.equal(f.byId(id), undefined, `${id} must not be offered`);
  }
  staleSend();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.sends, []);
  f.press("option-show-newer");
  assert.match(f.view(), /Which region/);
});

test("the running reply placeholder still hides an editable kept card", t => {
  const f = fixture(t);
  f.agents.a.status = "running";
  f.publish(20, second);
  assert.ok(f.byId("option-pill-waiting"));
  assert.equal(f.byId("option-card"), undefined);
  assert.equal(f.byId("option-show-newer"), undefined);
  f.agents.a.status = "idle";
  f.draw();
  assert.match(f.view(), /Which rollout/);
  assert.ok(f.byId("option-show-newer"));
});

test("the compact switch action is localized and scales with the card text", t => {
  const expected = { "zh-CN": "有新问题待回答 · 查看", ja: "新しい質問があります · 表示する" };
  for (const [locale, label] of Object.entries(expected)) {
    const f = fixture(t, { locale, compact: true, textScale: 1.3 });
    f.publish(20, second);
    const button = f.byId("option-show-newer");
    assert.equal(button.props.accessibilityRole, "button");
    assert.equal(f.h.text(button), label);
    assert.equal(button.props.children.props.style.fontSize, f.h.tokens.fs(13));
    assert.equal(button.props.children.props.numberOfLines, undefined, "the full text can wrap");
  }
});

test("the composer pill still shows the newest card's count and label", async t => {
  const f = fixture(t);
  const { createAnswerPill } = f.h.load("client/answer-pill.ts");
  const buttons = [];
  const controller = createAnswerPill({
    focusedAgent: () => ({ workspaceId: "w1", agentId: "a" }),
    showAnswerCard: () => true,
    startFeed: () => () => {},
    label: card => `Answer card ${card.answeredCount}/${card.questionCount}`,
    title: card => `Answer card · ${card.answeredCount}/${card.questionCount} answered`,
    content: () => null,
    register({ button }) {
      buttons.push(button);
      return { update: patch => Object.assign(button, patch), remove: () => {} };
    },
    subscribe: f.session.subscribeOptionSession,
  });
  t.after(() => controller.stop());
  f.press("option-row-B");
  await controller.refresh();
  assert.equal(buttons[0].label, "Answer card 1/2");
  f.publish(20, second);
  await controller.refresh();
  assert.match(f.view(), /Which rollout/);
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].label, "Answer card 0/1");
  assert.equal(buttons[0].title, "Answer card · 0/1 answered");
});

test("an ordinary assistant reply leaves the open card editable without a switch line", async t => {
  const f = fixture(t);
  f.press("option-row-B");
  f.publish(20, prose);
  assert.match(f.view(), /Which rollout/, "an open card does not go blank after prose");
  assert.equal(f.byId("option-show-newer"), undefined);
  assert.equal(f.byId("option-receipt"), undefined);
  assert.equal(f.byId("option-row-B").props.accessibilityState.selected, true);
  f.press("option-question-1");
  f.press("option-row-A");
  f.press("option-send");
  await new Promise(setImmediate);
  assert.deepEqual(f.sends, [["a", "1B 2A"]]);
});

test("a newer card followed by prose leaves the open card editable and Show it still works", t => {
  const f = fixture(t);
  f.press("option-row-B");
  f.publish(20, second);
  f.publish(30, prose);
  assert.match(f.view(), /Which rollout/, "prose does not hide the kept card when a newer card is waiting");
  assert.equal(f.h.text(f.byId("option-show-newer")), "A newer question is waiting · Show it");
  f.press("option-row-A");
  assert.equal(f.session.getOptionSessionAt("a", 10).choices[0], "A");
  f.press("option-show-newer");
  assert.match(f.view(), /Which region/);
  assert.equal(f.byId("option-show-newer"), undefined);
  assert.equal(f.closes(), 0);
});

test("the kept card can return to the first question after a newer card arrives", t => {
  const f = fixture(t);
  f.press("option-row-B");
  f.press("option-question-1");
  f.publish(20, second);
  assert.match(f.view(), /Which database/);
  f.press("option-question-0");
  assert.equal(f.session.getOptionSessionAt("a", 10).activeQuestion, 0, "the stepper still changes the kept card's question");
  assert.match(f.view(), /Which rollout/);
  assert.equal(f.byId("option-row-B").props.accessibilityState.selected, true);
});

test("the kept card can reuse the last decision after a newer card arrives", async t => {
  const f = fixture(t, { lastDecision: {
    questionIndex: 0, at: 1, agentId: "previous-conversation", title: "Earlier rollout",
    letter: "A", optionText: "Canary", questionText: "Which rollout?",
    options: [{ letter: "A", text: "Canary" }, { letter: "B", text: "Blue-green" }], note: null,
  } });
  await new Promise(setImmediate);
  f.publish(20, second);
  f.press("option-last-time-reuse");
  assert.equal(f.session.getOptionSessionAt("a", 10).choices[0], "B", "reuse selects the matching option on the kept card");
  assert.deepEqual(f.session.getOptionSessionAt("a", 20).choices, {});
  assert.deepEqual(f.sends, []);
});

test("reopening after send shows the newest card even if the host kept the panel mounted", async t => {
  const f = fixture(t);
  f.press("option-row-B");
  f.press("option-question-1");
  f.press("option-row-A");
  f.publish(20, second);
  f.press("option-send");
  await new Promise(setImmediate);
  assert.deepEqual(f.sends, [["a", "1B 2A"]]);
  assert.equal(f.closes(), 1);

  // Simulate a host that hides the panel on close and renders the same instance on reopen.
  f.draw();
  assert.match(f.view(), /Which region/, "reopening the same mounted panel must not stay blank");
  assert.equal(f.byId("option-show-newer"), undefined);
  assert.equal(f.closes(), 1);
});
