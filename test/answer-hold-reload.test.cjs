const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const reply = "1) First?\nA One\nB Two\n\n2) Second?\nA One\nB Two\n\nReply: A";
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function reloadFixture(t, drafts, locale = "en") {
  const h = createToolHarness("web", { locale, agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  s.setAnswerDraftStore({
    read: key => drafts[key],
    write: (key, value) => { drafts[key] = value; },
    clear: key => { delete drafts[key]; },
  });
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  return { h, s, Card };
}

test("a reload during the countdown restores the choices and says the send was interrupted", async t => {
  const drafts = {};
  const first = reloadFixture(t, drafts);
  first.s.setOptionSender(async () => {});
  first.s.choose("a", 0, "A");
  first.s.choose("a", 1, "B");
  // A long window: the test reads the draft before the old process would ever send.
  assert.equal(first.s.startSendHold("a", 10, 60_000), true);
  await sleep(30);
  const stored = drafts[first.s.answerDraftKey("a", 10)];
  assert.ok(stored, "the draft is written during the countdown");
  assert.equal(stored.interruptedSend, true, "the draft records the interrupted send");
  assert.deepEqual(stored.choices, { 0: "A", 1: "B" });
  first.h.dispose();
  first.h.unmount();

  const expected = {
    en: "The last send was interrupted; your answer was not sent.",
    "zh-CN": "上次的发送被中断，答案没有发出。",
    ja: "前回の送信は中断され、回答は送信されていません。",
  };
  for (const [locale, copy] of Object.entries(expected)) {
    const second = reloadFixture(t, drafts, locale);
    const session = second.s.getOptionSessionAt("a", 10);
    assert.deepEqual(session.choices, { 0: "A", 1: "B" }, `${locale}: choices survive the reload`);
    assert.equal(session.interruptedSend, true, `${locale}: the interruption is known`);
    assert.equal(session.readOnly, false, `${locale}: the card is editable again`);
    assert.equal(session.holdUntil, null, `${locale}: no countdown survives the reload`);
    const tree = second.h.draw({ type: second.Card, props: { agentId: "a", at: 10, tokens: second.h.tokens } });
    const notice = byId(second.h, tree, "option-send-interrupted");
    assert.ok(notice, `${locale}: the interruption is not silent`);
    assert.equal(second.h.text(notice), copy, locale);
    second.h.unmount();
    second.h.dispose();
  }
});

test("a reload during the countdown keeps a written answer as well as the choices", async t => {
  const drafts = {};
  const first = reloadFixture(t, drafts);
  first.s.setOptionSender(async () => {});
  first.s.choose("a", 0, "A");
  first.s.openCustom("a", 1);
  first.s.setCustomDraft("a", 1, "my own answer");
  assert.equal(first.s.confirmCustom("a", 1), "confirmed");
  assert.equal(first.s.startSendHold("a", 10, 60_000), true);
  await sleep(30);
  first.h.dispose();
  first.h.unmount();

  const second = reloadFixture(t, drafts);
  const session = second.s.getOptionSessionAt("a", 10);
  assert.equal(session.choices[0], "A");
  assert.equal(session.choices[1], second.s.customLetterFor("a", 1, 10));
  assert.equal(session.customDrafts[1], "my own answer");
  assert.equal(session.interruptedSend, true);
  assert.equal(session.readOnly, false);
});

test("an undone countdown keeps its hold-window messages out of the answer after a reload", async t => {
  const drafts = {};
  const first = reloadFixture(t, drafts);
  first.s.choose("a", 0, "A");
  first.s.choose("a", 1, "B");
  assert.equal(first.s.startSendHold("a", 10, 60_000), true);
  first.s.publishUserMessage("a", 11, "hold on, one more thing");
  assert.equal(first.s.cancelSendHold("a", 10), true);
  await sleep(30);
  assert.deepEqual(drafts[first.s.answerDraftKey("a", 10)].ignoredAnswerTimes, [11]);
  first.h.dispose();
  first.h.unmount();

  const second = reloadFixture(t, drafts);
  second.s.publishUserMessage("a", 11, "hold on, one more thing");
  const session = second.s.getOptionSessionAt("a", 10);
  assert.notEqual(session.answeredText, "hold on, one more thing");
  assert.deepEqual(session.choices, { 0: "A", 1: "B" });
});

test("an old draft without the marker restores without the interruption notice", async t => {
  const drafts = {};
  const h = createToolHarness("web", { locale: "en", agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  s.setAnswerDraftStore({
    read: key => drafts[key],
    write: (key, value) => { drafts[key] = value; },
    clear: key => { delete drafts[key]; },
  });
  drafts[s.answerDraftKey("a", 10)] = { schema: 1, choices: { 0: "B" }, customDrafts: {}, customOpen: {}, activeQuestion: 0 };
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  const session = s.getOptionSessionAt("a", 10);
  assert.equal(session.choices[0], "B");
  assert.equal(session.interruptedSend, false);
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  assert.equal(byId(h, tree, "option-send-interrupted"), undefined);
});
