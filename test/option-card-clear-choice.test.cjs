const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Four questions, one card. Q2 is the question whose answer is taken back.
const reply = `1) Which storage?
A Server
B File

2) Which region?
A Tokyo
B Osaka

3) Ship now?
A Yes
B No

4) Which window?
A Morning
B Evening

Reply with a letter for each.`;

// A multiple question followed by a single one.
const multiReply = `1) Which checks should run before the release? Select all that apply.
A Build
B Lint
C Tests

2) Ship now?
A Yes
B No

Reply with a letter for each.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const inside = (h, root, id) => h.nodes(root, node => node.props.testID === id)[0];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture(t, text = reply) {
  const h = createToolHarness("web", { width: 1280, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  t.after(() => { h.unmount(); s.abortSendHolds(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text });
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  return { h, s, draw };
}

test("the clear control appears only on an answered current question", t => {
  const { h, s, draw } = fixture(t);
  assert.equal(byId(h, draw(), "option-clear-question"), undefined, "an empty question has nothing to take back");

  s.choose("a", 0, "A");
  let tree = draw();
  assert.equal(s.getOptionSessionAt("a", 10).activeQuestion, 1, "choosing Q1 moves on to Q2");
  assert.equal(byId(h, tree, "option-clear-question"), undefined, "Q2 is still unanswered");

  s.setActiveQuestion("a", 0);
  tree = draw();
  const control = byId(h, tree, "option-clear-question");
  assert.ok(control, "an answered current question offers the control");
  assert.equal(h.text(control), "Unanswer this question");
  assert.equal(control.props.accessibilityRole, "button");
  assert.equal(inside(h, byId(h, tree, "option-row-A"), "option-clear-question"), undefined,
    "the control is not inside an option row, so pressing it cannot choose an option");

  // A written answer still being typed is not confirmed, so it is not yet an answer.
  s.setActiveQuestion("a", 1);
  s.openCustom("a", 1);
  s.setCustomDraft("a", 1, "Kyoto");
  tree = draw();
  assert.equal(byId(h, tree, "option-clear-question"), undefined, "an open Other field is not an answer");
});

test("clearing Q2 leaves the other answers and updates progress, the partial note and the review", t => {
  const { h, s, draw } = fixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.setActiveQuestion("a", 1);
  let tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-answered")), "Send answered (3/4)");
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Send answered: Q1 A Server · Q2 B Osaka · Q3 A Yes");

  byId(h, tree, "option-clear-question").props.onPress();
  tree = draw();
  const session = s.getOptionSessionAt("a", 10);
  assert.deepEqual(session.choices, { 0: "A", 2: "A" }, "only Q2 lost its answer");
  assert.equal(session.customConfirmed[1], undefined);
  assert.equal(session.activeQuestion, 1, "the card stays on the question that was cleared");
  assert.equal(session.dismissed, false, "clearing does not close the card");
  assert.equal(session.sendState, "idle", "clearing never sends");
  assert.equal(session.answeredText, null);
  assert.equal(byId(h, tree, "option-clear-question"), undefined, "an unanswered question no longer offers the control");
  assert.equal(h.text(byId(h, tree, "option-send-answered")), "Send answered (2/4)", "progress drops back");
  assert.equal(h.text(byId(h, tree, "option-partial-note")), "Not answered: Q2, Q4", "Q2 joins the open questions");
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Send answered: Q1 A Server · Q3 A Yes",
    "the send review drops the cleared answer");
  assert.match(h.text(byId(h, tree, "option-send")), /Choose an answer for Q2/,
    "Send names the question that just became open");
});

test("a multiple question clears with its own label, keeps Multiple and drops its note", t => {
  const { h, s, draw } = fixture(t, multiReply);
  s.choose("a", 0, "A");
  s.choose("a", 0, "C");
  s.setNote("a", 0, "after the freeze");
  let tree = draw();
  const control = byId(h, tree, "option-clear-question");
  assert.ok(control);
  assert.equal(h.text(control), "Clear this question", "a multiple question says clear, not unanswer");
  assert.equal(h.text(byId(h, tree, "option-check-A")), "☑");

  control.props.onPress();
  tree = draw();
  const session = s.getOptionSessionAt("a", 10);
  assert.equal(session.choices[0], undefined);
  assert.equal(session.customConfirmed[0], undefined);
  assert.equal(session.notes[0], undefined, "the note belongs to the answer that is gone");
  assert.equal(session.multi[0], true, "the Multiple switch stays on");
  assert.equal(h.text(byId(h, tree, "option-check-A")), "☐");
  assert.equal(byId(h, tree, "option-clear-question"), undefined);
});

test("clearing keeps another question's note and takes back a confirmed written answer", t => {
  const { h, s, draw } = fixture(t);
  s.choose("a", 0, "B");
  s.setNote("a", 0, "keep this");
  s.setNote("a", 1, "drop this");
  s.openCustom("a", 1);
  s.setCustomDraft("a", 1, "Osaka or Kyoto");
  assert.equal(s.confirmCustom("a", 1), "confirmed");
  s.setActiveQuestion("a", 1);
  let tree = draw();
  assert.equal(h.text(byId(h, tree, "option-clear-question")), "Unanswer this question");

  byId(h, tree, "option-clear-question").props.onPress();
  tree = draw();
  const session = s.getOptionSessionAt("a", 10);
  assert.equal(session.choices[1], undefined);
  assert.equal(session.customConfirmed[1], undefined);
  assert.equal(session.customDrafts[1], "Osaka or Kyoto", "the text stays as a draft the reader can edit");
  assert.equal(session.customOpen[1], false, "the written-answer field closes so Send cannot carry it");
  assert.equal(session.notes[1], undefined);
  assert.equal(session.notes[0], "keep this", "another question's note is untouched");
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Send answered: Q1 B File (keep this)");
});

for (const state of ["read-only", "sending", "countdown", "queued"]) {
  test(`the clear control is hidden while ${state}`, t => {
    const { h, s, draw } = fixture(t);
    s.choose("a", 0, "A");
    s.setActiveQuestion("a", 0);
    let tree = draw();
    assert.ok(byId(h, tree, "option-clear-question"), "precondition: an editable card offers it");
    if (state === "read-only") s.publishUserMessage("a", 11, "1A");
    if (state === "sending") s.getOptionSessionAt("a", 10).sending = true;
    if (state === "countdown") assert.equal(s.startPartialSendHold("a", 10), true);
    if (state === "queued") s.getOptionSessionAt("a", 10).sendState = "queued";
    tree = draw();
    assert.equal(byId(h, tree, "option-clear-question"), undefined);
  });
}

test("clearing returns focus to the first option", async t => {
  const { h, s, draw } = fixture(t);
  s.choose("a", 0, "B");
  s.setActiveQuestion("a", 0);
  const focused = [];
  const tree = draw();
  byId(h, tree, "option-card").props.ref({
    querySelector: selector => selector === '[data-testid="option-row-A"]'
      ? { focus: options => focused.push([selector, options]) }
      : null,
  });
  byId(h, tree, "option-clear-question").props.onPress();
  await sleep(10);
  assert.deepEqual(focused, [['[data-testid="option-row-A"]', { preventScroll: true }]],
    "focus goes to the first option, not the Other row or Send");
});
