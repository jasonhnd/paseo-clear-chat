const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const reply = `1) Where should the data live?
A Server
B File

2) When should we ship?
A Today
B Tomorrow

Reply with a letter for each.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture(t, drafts) {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  const s = h.load("client/option-session.ts");
  if (drafts) s.setAnswerDraftStore({
    read: key => drafts[key],
    write: (key, value) => { drafts[key] = value; },
    clear: key => { delete drafts[key]; },
  });
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  t.after(() => { s.abortSendHolds(); s.setAnswerDraftStore(null); h.unmount(); h.dispose(); });
  const draw = (props = {}) => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, ...props } });
  const press = id => {
    const control = byId(h, draw(), id);
    assert.ok(control, id);
    assert.notEqual(control.props.disabled, true, id);
    control.props.onPress();
  };
  return { h, s, draw, press };
}

test("a note on a letter answer joins the one answer message", t => {
  const { h, s, draw, press } = fixture(t);
  // Keep the card on Q1: a first choice would otherwise advance to the next question.
  s.choose("a", 0, "B", 10, false);

  let tree = draw();
  const add = byId(h, tree, "option-note-add");
  assert.ok(add, "a letter answer offers a note");
  assert.equal(h.text(add), "Add a note");

  press("option-note-add");
  tree = draw();
  const input = byId(h, tree, "option-note-input");
  assert.ok(input, "pressing the button opens the one-line input");
  assert.equal(input.props.maxLength, 200);
  input.props.onChangeText("先备份，再发");
  input.props.onBlur();

  assert.equal(s.getOptionSessionAt("a", 10).notes[0], "先备份，再发");
  tree = draw();
  assert.equal(h.text(byId(h, tree, "option-note-text")), "先备份，再发");
  const review = h.text(byId(h, tree, "option-send-review-text"));
  assert.match(review, /Q1 B File \(先备份，再发\)/, review);

  s.choose("a", 1, "A");
  const message = s.answerText("a");
  assert.equal(message, "1B (先备份，再发) 2A");
  assert.ok(!message.includes("\n"), "the note never starts a second message");
});

test("the note input keeps what is typed and the message folds it at 200 characters", t => {
  const { h, s, draw, press } = fixture(t);
  s.choose("a", 0, "B", 10, false);
  press("option-note-add");
  byId(h, draw(), "option-note-input").props.onChangeText("first\nsecond\r\nthird");
  assert.equal(s.getOptionSessionAt("a", 10).notes[0], "first\nsecond\r\nthird", "the field keeps the typed text");
  s.choose("a", 1, "A");
  assert.equal(s.answerText("a"), "1B (first second third) 2A", "the message folds line breaks");

  s.setNote("a", 0, "x".repeat(250));
  assert.equal(s.getOptionSessionAt("a", 10).notes[0].length, 250, "the field keeps the typed length");
  assert.equal(s.answerText("a"), `1B (${"x".repeat(200)}) 2A`, "the message stops at 200 characters");
});

test("a note stays with its own question and can be edited and cleared", t => {
  const { h, s, draw, press } = fixture(t);
  s.choose("a", 0, "B", 10, false);
  s.setNote("a", 0, "keep this");

  s.setActiveQuestion("a", 1);
  let tree = draw();
  assert.equal(byId(h, tree, "option-note-text"), undefined, "Q2 does not show Q1's note");
  assert.equal(byId(h, tree, "option-note-add"), undefined, "Q2 has no letter answer yet");

  s.choose("a", 1, "A", 10, false);
  assert.equal(byId(h, draw(), "option-note-add") !== undefined, true);

  s.setActiveQuestion("a", 0);
  tree = draw();
  assert.equal(h.text(byId(h, tree, "option-note-text")), "keep this");
  press("option-note-edit");
  const input = byId(h, draw(), "option-note-input");
  assert.ok(input, "editing reopens the input");
  assert.equal(input.props.value, "keep this");
  input.props.onBlur();

  press("option-note-clear");
  assert.equal(s.getOptionSessionAt("a", 10).notes[0], undefined);
  tree = draw();
  assert.equal(byId(h, tree, "option-note-text"), undefined);
  assert.match(h.text(byId(h, tree, "option-send-review-text")), /^Sending: Q1 B File ·/);
  assert.doesNotMatch(h.text(byId(h, tree, "option-send-review-text")), /\(keep this\)/);
});

test("a written answer hides the note and clears it", t => {
  const { h, s, draw } = fixture(t);
  s.choose("a", 0, "B", 10, false);
  s.setNote("a", 0, "keep this");
  s.openCustom("a", 0);

  assert.equal(s.getOptionSessionAt("a", 10).notes[0], undefined, "Other's own text replaces the note");
  const tree = draw();
  assert.equal(byId(h, tree, "option-note-add"), undefined);
  assert.equal(byId(h, tree, "option-note-text"), undefined);
  assert.equal(byId(h, tree, "option-note-input"), undefined);

  s.setCustomDraft("a", 0, "File, then check it");
  s.confirmCustom("a", 0);
  assert.equal(byId(h, draw(), "option-note-add"), undefined);
  s.choose("a", 1, "A");
  assert.ok(s.answerText("a").includes("1C："), "Other still sends its block layout");
});

test("a note is saved with the draft and comes back on reload", async t => {
  const drafts = {};
  const first = fixture(t, drafts);
  first.s.choose("a", 0, "B", 10, false);
  first.s.setNote("a", 0, "先备份");
  await sleep(450);

  const stored = drafts[first.s.answerDraftKey("a", 10)];
  assert.ok(stored, "the draft is written");
  assert.equal(stored.notes["0"], "先备份");

  const second = fixture(t, drafts);
  const restored = second.s.getOptionSessionAt("a", 10);
  assert.equal(restored.notes[0], "先备份");
  assert.equal(second.h.text(byId(second.h, second.draw(), "option-note-text")), "先备份");

  second.s.setNote("a", 0, "");
  await sleep(450);
  assert.equal(drafts[second.s.answerDraftKey("a", 10)].notes, undefined, "a cleared note is not written back");
  const third = fixture(t, drafts);
  assert.deepEqual(third.s.getOptionSessionAt("a", 10).notes, {});
  assert.equal(byId(third.h, third.draw(), "option-note-text"), undefined);
});

test("a draft written before notes existed still loads", t => {
  const drafts = {};
  const key = ["a", 10].join("\u0000");
  drafts[key] = { schema: 1, replyText: reply, choices: { 0: "B" }, customDrafts: {}, customOpen: {}, activeQuestion: 0 };
  const { h, s, draw } = fixture(t, drafts);
  const session = s.getOptionSessionAt("a", 10);
  assert.deepEqual(session.notes, {});
  assert.equal(byId(h, draw(), "option-note-add") !== undefined, true);
  s.choose("a", 1, "A");
  assert.equal(s.answerText("a"), "1B 2A");
});
