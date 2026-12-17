const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const rules = createTsModules().load(join(repositoryRoot, "shared/unanswered-questions.ts"));

const questions = "1) First?\nA One\nB Two\n\n2) Second?\nA One\nB Two\n\nReply: A";
const otherQuestions = "1) Third?\nA One\nB Two\n\nReply: A";

const NOW = Date.UTC(2026, 2, 15, 12, 0, 0);
const HOUR = 60 * 60_000;
const assistant = (text, at) => ({ kind: "assistant", at, text });
const human = (text, at) => ({ kind: "user", at, text, human: true });
const machine = (at) => ({ kind: "user", at, text: "[System: continue]", human: false });

function clientFixture(t) {
  const h = createToolHarness("web", {
    locale: "en",
    agents: { a: { status: "idle" } },
    preferences: { sendHold: false },
  });
  const session = h.load("client/option-session.ts");
  const pill = h.load("client/answer-pill.ts");
  const { AnswerPillContent } = h.load("client/components/answer-pill-content.tsx");
  const drafts = {};
  session.setAnswerDraftStore({
    read: key => drafts[key],
    write: (key, value) => { drafts[key] = value; },
    clear: key => { delete drafts[key]; },
  });
  const sends = [];
  session.setOptionSender(async (agentId, text, messageId) => { sends.push([agentId, text, messageId]); }, true);
  const registrations = [];
  const controller = pill.createAnswerPill({
    focusedAgent: () => ({ workspaceId: "w1", agentId: "a" }),
    register(input) {
      const record = {
        input,
        patches: [],
        removed: false,
        update(patch) { this.patches.push(patch); },
        remove() { this.removed = true; },
      };
      registrations.push(record);
      return record;
    },
    showAnswerCard: () => true,
    startFeed: () => () => {},
    label: card => `Answer card ${card.answeredCount}/${card.questionCount}`,
    title: card => `Answer card · ${card.answeredCount}/${card.questionCount} answered`,
    content: () => null,
    subscribe: session.subscribeOptionSession,
    agentStatus: () => "idle",
    agentActivity: () => ({ status: "idle", lastActivityAt: null }),
  });
  t.after(() => {
    controller.stop();
    session.setOptionSender(null);
    session.setAnswerDraftStore(null);
    h.unmount();
    h.dispose();
  });
  const props = {
    context: "agent", agentId: "a", workspaceId: "w1", theme: { colors: {} },
    layout: { compact: false, platform: "web" }, close: () => {},
  };
  const draw = () => h.draw({ type: AnswerPillContent, props });
  const byId = id => h.nodes(h.currentTree(), node => node.props?.testID === id)[0];
  const press = id => {
    const control = byId(id);
    assert.ok(control, `${id} is visible`);
    assert.notEqual(control.props.disabled, true, `${id} is enabled`);
    control.props.onPress();
    draw();
  };
  return {
    h, session, pill, controller, sends, draw, byId, press,
    live: () => registrations.filter(record => !record.removed),
  };
}

// ---------------------------------------------------------------------------
// Shared rule: walk back from the newest reply only while the reader has not spoken.
// ---------------------------------------------------------------------------

test("rule: a prose reply after a waiting question keeps that question waiting", () => {
  const found = rules.unansweredQuestionIn([
    assistant(questions, NOW - 2 * HOUR),
    assistant("Still thinking about it.", NOW - HOUR),
  ]);
  assert.ok(found, "the earlier question is still waiting");
  assert.equal(found.at, NOW - 2 * HOUR);
  assert.equal(found.questionCount, 2);
  assert.equal(found.firstQuestionTitle, "First?");
});

test("rule: a user message after the question stops the walk back", () => {
  assert.equal(rules.unansweredQuestionIn([
    assistant(questions, NOW - 3 * HOUR),
    human("thanks", NOW - 2 * HOUR),
    assistant("Still thinking about it.", NOW - HOUR),
    assistant("Done.", NOW - 30 * 60_000),
  ]), null, "a card the reader answered does not come back");
});

test("rule: a machine envelope does not stop the walk back", () => {
  const found = rules.unansweredQuestionIn([
    assistant(questions, NOW - 2 * HOUR),
    machine(NOW - HOUR),
    assistant("Still thinking about it.", NOW - 30 * 60_000),
  ]);
  assert.ok(found);
  assert.equal(found.at, NOW - 2 * HOUR);
});

test("rule: a newest reply with its own questions keeps its own card", () => {
  const found = rules.unansweredQuestionIn([
    assistant(questions, NOW - 2 * HOUR),
    assistant(otherQuestions, NOW - HOUR),
  ]);
  assert.ok(found);
  assert.equal(found.at, NOW - HOUR);
  assert.equal(found.questionCount, 1);
  assert.equal(found.firstQuestionTitle, "Third?");
});

test("rule: three replies with only the first asking find the first card", () => {
  const found = rules.unansweredQuestionIn([
    assistant(questions, NOW - 3 * HOUR),
    assistant("Working on it.", NOW - 2 * HOUR),
    assistant("Still working.", NOW - HOUR),
  ]);
  assert.ok(found);
  assert.equal(found.at, NOW - 3 * HOUR);
  assert.equal(found.questionCount, 2);
});

// ---------------------------------------------------------------------------
// Client: the pill, the popover card, and the send follow the same rule.
// ---------------------------------------------------------------------------

test("client: a prose reply after a waiting question keeps the earlier card in the pill and sends once", async t => {
  const f = clientFixture(t);
  f.session.publishAssistantReply("a", { at: 10, text: questions });
  f.session.publishAssistantReply("a", { at: 20, text: "Still thinking about it." });

  const card = f.pill.currentPillCard("a");
  assert.ok(card, "the waiting card stays on the pill");
  assert.equal(card.at, 10);
  assert.equal(card.questionCount, 2);
  assert.equal(f.session.getOptionSession("a")?.at, 10, "the current card names the waiting reply");

  await f.controller.refresh();
  assert.equal(f.live().length, 1, "the composer button is registered");
  assert.equal(f.live()[0].input.button.label, "Answer card 0/2");

  f.draw();
  assert.ok(f.byId("option-card"), "the popover draws the card");
  assert.ok(f.byId("option-send"), "the card offers Send");
  f.press("option-row-B");
  f.press("option-question-1");
  f.press("option-row-A");
  f.press("option-send");
  await new Promise(setImmediate);

  assert.equal(f.sends.length, 1, "the answer sends once");
  assert.equal(f.sends[0][0], "a");
  assert.equal(f.sends[0][1], "1B 2A");
  assert.match(f.sends[0][2] ?? "", /^clear-chat-answer:10:/, "the send credential names the asking reply");
});

test("client: a card the reader answered is not revived by a later prose reply", async t => {
  const f = clientFixture(t);
  f.session.publishAssistantReply("a", { at: 10, text: questions });
  f.session.publishUserMessage("a", 15, "thanks, later");
  f.session.publishAssistantReply("a", { at: 20, text: "Still thinking about it." });

  assert.equal(f.pill.currentPillCard("a"), null, "an answered card offers no pill");
  assert.equal(f.session.getOptionSession("a"), null, "no session is current after the reader spoke");
  await f.controller.refresh();
  assert.equal(f.live().length, 0, "no composer button is registered");
  f.draw();
  assert.equal(f.byId("option-card"), undefined, "the popover draws no card");
});

test("client: a newest reply with its own questions shows the newest card as before", async t => {
  const f = clientFixture(t);
  f.session.publishAssistantReply("a", { at: 10, text: questions });
  f.session.publishAssistantReply("a", { at: 15, text: "Still thinking about it." });
  f.session.publishAssistantReply("a", { at: 20, text: otherQuestions });

  const card = f.pill.currentPillCard("a");
  assert.ok(card);
  assert.equal(card.at, 20);
  assert.equal(card.questionCount, 1);
  await f.controller.refresh();
  assert.equal(f.live().length, 1);
  assert.equal(f.live()[0].input.button.label, "Answer card 0/1");
});

test("client: three replies with only the first asking keep that card drawable", async t => {
  const f = clientFixture(t);
  f.session.publishAssistantReply("a", { at: 10, text: questions });
  f.session.publishAssistantReply("a", { at: 20, text: "Working on it." });
  f.session.publishAssistantReply("a", { at: 30, text: "Still working." });

  const card = f.pill.currentPillCard("a");
  assert.ok(card);
  assert.equal(card.at, 10);
  await f.controller.refresh();
  assert.equal(f.live().length, 1);
  assert.equal(f.live()[0].input.button.label, "Answer card 0/2");
  f.draw();
  assert.ok(f.byId("option-card"), "the popover draws the first reply's card");
  assert.ok(f.byId("option-send"), "the card offers Send");
});
