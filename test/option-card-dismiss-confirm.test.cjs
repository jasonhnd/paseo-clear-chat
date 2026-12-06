const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const reply = `1) Which storage?
A Server
B File (recommended)

2) Ship now?
A Yes
B No

Reply with a letter for each.`;
const other = `1) Which region?
A East
B West

Reply with a letter.`;
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];

function fixture(t, options = {}) {
  const h = createToolHarness("web", { width: 900, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const draw = (at = 10, path = "card") => {
    s.publishAssistantReply("a", { at, text: at === 11 ? other : reply });
    return h.draw({ type: Card, props: { agentId: "a", at, tokens: h.tokens } }, path);
  };
  const press = (id, at = 10) => {
    const control = byId(h, draw(at), id);
    assert.ok(control, `${id} is visible`);
    control.props.onPress();
    return draw(at);
  };
  const key = (tree, id, event) => byId(h, tree, id).props.onKeyDown({
    nativeEvent: {}, preventDefault() {}, stopPropagation() {}, ...event,
  });
  return { h, s, draw, press, key };
}

test("the first Not options press asks in place and keeps the card, its choice and its draft", t => {
  const { h, s, draw, press } = fixture(t);
  draw();
  s.choose("a", 0, "B");
  s.setCustomDraft("a", 1, "Ship after lunch");
  const before = s.getOptionSessionAt("a", 10);
  const tree = press("option-dismiss");
  assert.ok(byId(h, tree, "option-card"), "the card stays");
  assert.equal(byId(h, tree, "option-dismiss"), undefined, "the button is replaced by the confirmation");
  const confirm = byId(h, tree, "option-dismiss-confirm");
  assert.ok(confirm, "the confirmation row is in place");
  const confirmText = h.text(confirm);
  for (const expected of ["Not an options card?", "Yes, close", "Cancel"]) assert.ok(confirmText.includes(expected), expected);
  assert.ok(byId(h, tree, "option-dismiss-yes"));
  assert.ok(byId(h, tree, "option-dismiss-cancel"));
  const after = s.getOptionSessionAt("a", 10);
  assert.ok(after, "the session is still open");
  assert.deepEqual(after.choices, before.choices);
  assert.deepEqual(after.customDrafts, before.customDrafts);
  assert.equal(after.dismissed, before.dismissed);
});

test("Cancel returns to the same card with the same choice and draft", t => {
  const { h, s, draw, press } = fixture(t);
  draw();
  s.choose("a", 0, "B");
  s.setCustomDraft("a", 1, "Ship after lunch");
  press("option-dismiss");
  const cancelled = press("option-dismiss-cancel");
  assert.equal(byId(h, cancelled, "option-dismiss-confirm"), undefined);
  assert.ok(byId(h, cancelled, "option-dismiss"), "the Not options button is back");
  assert.ok(byId(h, cancelled, "option-card"));
  const session = s.getOptionSessionAt("a", 10);
  assert.ok(session, "the card was not dismissed");
  assert.equal(session.choices[0], "B");
  assert.equal(session.customDrafts[1], "Ship after lunch");
});

test("only Yes, close dismisses the card", t => {
  const { h, s, draw, press } = fixture(t);
  draw();
  const confirm = press("option-dismiss");
  assert.ok(byId(h, confirm, "option-dismiss-yes"));
  const closed = press("option-dismiss-yes");
  assert.equal(byId(h, closed, "option-card"), undefined);
  assert.equal(byId(h, closed, "option-dismiss-confirm"), undefined);
  assert.equal(s.getOptionSessionAt("a", 10), null);
});

test("switching questions drops the pending confirmation", t => {
  const { h, draw, press } = fixture(t);
  draw();
  press("option-dismiss");
  const second = press("option-question-1");
  assert.equal(byId(h, second, "option-dismiss-confirm"), undefined, "no confirmation on the other question");
  assert.ok(byId(h, second, "option-dismiss"));
  const reopened = press("option-dismiss");
  assert.ok(byId(h, reopened, "option-dismiss-confirm"), "the next press asks on the current question");
});

test("a pending confirmation does not follow the card to another reply", t => {
  const { h, draw, press } = fixture(t);
  draw();
  const opened = press("option-dismiss");
  assert.ok(byId(h, opened, "option-card"), "the first card stays open while it asks");
  const next = draw(11);
  assert.equal(byId(h, next, "option-dismiss-confirm"), undefined);
  assert.ok(byId(h, next, "option-dismiss"));
});

test("Escape cancels the confirmation", t => {
  const { h, draw, press, key } = fixture(t);
  draw();
  const open = press("option-dismiss");
  let prevented = false;
  key(open, "option-dismiss-confirm", { key: "Escape", preventDefault: () => { prevented = true; } });
  const tree = draw();
  assert.equal(prevented, true, "Escape is consumed while the confirmation is open");
  assert.equal(byId(h, tree, "option-dismiss-confirm"), undefined);
  assert.ok(byId(h, tree, "option-dismiss"));
  assert.ok(byId(h, tree, "option-card"));
});

test("Enter and Space confirm only on the Yes button; letters never trigger it", t => {
  const { h, s, draw, press, key } = fixture(t);
  draw();
  let open = press("option-dismiss");
  key(open, "option-card", { key: "Enter", target: { closest: () => null, getAttribute: () => null } });
  let tree = draw();
  assert.ok(byId(h, tree, "option-dismiss-confirm"), "Enter outside the button does not confirm");
  assert.ok(s.getOptionSessionAt("a", 10));

  open = press("option-question-1");
  open = press("option-dismiss");
  byId(h, open, "option-dismiss-yes").props.onKeyDown({ key: "A", nativeEvent: {}, preventDefault() {}, stopPropagation() {} });
  tree = draw();
  assert.ok(byId(h, tree, "option-dismiss-confirm"), "a letter does not confirm");
  assert.ok(s.getOptionSessionAt("a", 10), "a letter does not dismiss");

  byId(h, open, "option-dismiss-yes").props.onKeyDown({ key: " ", nativeEvent: {}, preventDefault() {}, stopPropagation() {} });
  tree = draw(10);
  assert.equal(byId(h, tree, "option-card"), undefined);
  assert.equal(s.getOptionSessionAt("a", 10), null);
});
