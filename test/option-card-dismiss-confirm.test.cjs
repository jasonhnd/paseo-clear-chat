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

// The harness draws host elements as plain nodes, so dispatch keys the way the DOM does:
// the target handles the event first, then each ancestor, until stopPropagation.
function chainTo(tree, id, trail = []) {
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const found = chainTo(child, id, trail);
      if (found) return found;
    }
    return null;
  }
  if (!tree || typeof tree !== "object") return null;
  const next = [...trail, tree];
  if (tree.props?.testID === id) return next;
  return chainTo(tree.props?.children, id, next);
}

function bubbleKey(tree, id, event = {}) {
  const path = chainTo(tree, id);
  assert.ok(path, `${id} is in the card`);
  const asNode = props => ({
    getAttribute: name => name === "data-testid" ? props.testID ?? null : null,
    hasAttribute: () => true,
    closest(selector) {
      if (selector === "input, textarea" || selector === "[data-answer-card-block]" || selector === '[role="link"]') return null;
      const exact = /^\[data-testid="([^"]+)"\]$/.exec(selector);
      if (exact) {
        const found = path.find(item => item.props?.testID === exact[1]);
        return found ? asNode(found.props) : null;
      }
      if (selector === '[data-testid^="option-row-"]') {
        const row = [...path].reverse().find(item => typeof item.props?.testID === "string" && item.props.testID.startsWith("option-row-"));
        return row ? asNode(row.props) : null;
      }
      return null;
    },
  });
  const origin = path[path.length - 1];
  const synthetic = {
    key: event.key, repeat: event.repeat ?? false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
    defaultPrevented: event.defaultPrevented ?? false, stopped: false, nativeEvent: event.nativeEvent ?? {},
    target: { tagName: "BUTTON", isContentEditable: false, ...asNode(origin.props) },
    preventDefault() { synthetic.defaultPrevented = true; },
    stopPropagation() { synthetic.stopped = true; },
  };
  for (let i = path.length - 1; i >= 0 && !synthetic.stopped; i -= 1) {
    const handler = path[i].props?.onKeyDown;
    if (typeof handler === "function") handler(synthetic);
  }
  return synthetic;
}

function fixture(t, options = {}) {
  const agents = options.agents ?? { a: { status: "idle", cwd: "/workspace/demo" } };
  const h = createToolHarness("web", { width: 900, ...options, agents, preferences: { showAnswerCard: true, ...options.preferences } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const draw = (at = 10, path = "card") => {
    s.publishAssistantReply("a", { at, text: at === 11 ? other : reply });
    return h.draw({ type: Card, props: {
      agentId: "a", at, tokens: h.tokens,
      ...(options.surface ? { surface: options.surface } : {}),
      ...(options.keptEditable ? { keptEditable: true } : {}),
    } }, path);
  };
  const press = (id, at = 10) => {
    const control = byId(h, draw(at), id);
    assert.ok(control, `${id} is visible`);
    control.props.onPress();
    return draw(at);
  };
  const key = (tree, id, event) => bubbleKey(tree, id, event);
  return { h, s, draw, press, key, agents };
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

test("the confirmation row can shrink to a narrow card", t => {
  const { h, draw, press } = fixture(t);
  draw();
  const tree = press("option-dismiss");
  const row = byId(h, tree, "option-dismiss-confirm");
  assert.equal(row.props.style.minWidth, 0, "the row may shrink below its text width");
  assert.equal(row.props.style.maxWidth, "100%", "the row never grows past the card");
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

test("Escape cancels the confirmation from anywhere in the card", t => {
  const { h, draw, press, key } = fixture(t);
  draw();
  const open = press("option-dismiss");
  const event = key(open, "option-row-B", { key: "Escape" });
  const tree = draw();
  assert.equal(event.defaultPrevented, true, "Escape is consumed while the confirmation is open");
  assert.equal(byId(h, tree, "option-dismiss-confirm"), undefined);
  assert.ok(byId(h, tree, "option-dismiss"));
  assert.ok(byId(h, tree, "option-card"));
});

test("a letter on Yes neither changes the answer nor opens the custom field", t => {
  const { h, s, draw, press, key } = fixture(t);
  draw();
  const open = press("option-dismiss");
  key(open, "option-dismiss-yes", { key: "A" });
  let tree = draw();
  let session = s.getOptionSessionAt("a", 10);
  assert.ok(session, "the card stays open");
  assert.equal(session.choices[0], undefined, "A did not answer question 1");
  assert.equal(session.activeQuestion, 0, "A did not move to question 2");
  assert.ok(byId(h, tree, "option-dismiss-confirm"), "the confirmation is still asking");

  key(tree, "option-dismiss-yes", { key: "C" });
  tree = draw();
  session = s.getOptionSessionAt("a", 10);
  assert.equal(session?.customOpen[0], undefined, "the custom letter did not open the Other field");
  assert.ok(byId(h, tree, "option-dismiss-confirm"));
});

test("Enter on Yes confirms once", t => {
  const { h, s, draw, press, key } = fixture(t);
  draw();
  const open = press("option-dismiss");
  const event = key(open, "option-dismiss-yes", { key: "Enter" });
  assert.equal(event.defaultPrevented, true, "Enter is consumed by Yes");
  const tree = draw();
  assert.equal(byId(h, tree, "option-card"), undefined);
  assert.equal(s.getOptionSessionAt("a", 10), null);
});

test("Enter outside Yes and Space on Yes keep the existing contract", t => {
  const { h, s, draw, press, key } = fixture(t);
  draw();
  let open = press("option-dismiss");
  key(open, "option-card", { key: "Enter" });
  let tree = draw();
  assert.ok(byId(h, tree, "option-dismiss-confirm"), "Enter outside the button does not confirm");
  assert.ok(s.getOptionSessionAt("a", 10));

  open = press("option-question-1");
  open = press("option-dismiss");
  key(open, "option-dismiss-yes", { key: " " });
  tree = draw(10);
  assert.equal(byId(h, tree, "option-card"), undefined);
  assert.equal(s.getOptionSessionAt("a", 10), null);
});

test("a replacement question set at the same reply drops the confirmation and refuses the stale Yes", t => {
  const { h, s, draw, press } = fixture(t);
  draw();
  const open = press("option-dismiss");
  const staleYes = byId(h, open, "option-dismiss-yes");
  assert.ok(staleYes);
  s.publishAssistantReply("a", { at: 10, text: other }, true);
  // The captured button must not close the replaced set even before the card is redrawn.
  staleYes.props.onPress();
  assert.ok(s.getOptionSessionAt("a", 10), "the stale confirmation cannot close the replaced card");
  const replaced = draw();
  assert.equal(byId(h, replaced, "option-dismiss-confirm"), undefined, "the old confirmation is gone");
  assert.ok(byId(h, replaced, "option-dismiss"), "the new question set asks again");
});

test("hiding the card clears the pending confirmation before it returns", t => {
  const { h, draw, press, agents } = fixture(t);
  draw();
  press("option-dismiss");
  agents.a.status = "running";
  const hidden = draw();
  assert.equal(byId(h, hidden, "option-card"), undefined, "the card is hidden while the agent runs");
  agents.a.status = "idle";
  const shown = draw();
  assert.equal(byId(h, shown, "option-dismiss-confirm"), undefined, "the old confirmation did not come back");
  assert.ok(byId(h, shown, "option-dismiss"));
});

test("holding Enter on Yes never confirms; a fresh press does", t => {
  const { h, s, draw, press, key } = fixture(t);
  draw();
  const open = press("option-dismiss");
  const held = key(open, "option-dismiss-yes", { key: "Enter", repeat: true });
  assert.equal(held.defaultPrevented, true, "the repeat still suppresses the native click");
  assert.ok(s.getOptionSessionAt("a", 10), "the repeated keydown must not close the card");
  let tree = draw();
  assert.ok(byId(h, tree, "option-dismiss-confirm"), "the confirmation is still asking");

  key(tree, "option-dismiss-yes", { key: "Enter" });
  tree = draw();
  assert.equal(byId(h, tree, "option-card"), undefined, "a fresh Enter confirms");
  assert.equal(s.getOptionSessionAt("a", 10), null);
});

test("one Enter keydown closes the card through a single dismiss call", t => {
  const { h, s, draw, press, key } = fixture(t);
  const original = s.dismiss;
  let calls = 0;
  s.dismiss = (...args) => { calls += 1; return original(...args); };
  t.after(() => { s.dismiss = original; });
  draw();
  const open = press("option-dismiss");
  key(open, "option-dismiss-yes", { key: "Enter", repeat: true });
  assert.equal(calls, 0, "a repeated keydown does not dismiss");
  key(open, "option-dismiss-yes", { key: "Enter" });
  assert.equal(calls, 1, "one physical press dismisses once");
  key(open, "option-dismiss-yes", { key: "Enter" });
  assert.equal(calls, 1, "a later keydown on the closed card has nothing to dismiss");
});

test("a newer reply clears the confirmation on the kept card and refuses its stale Yes", t => {
  const { h, s, draw, press } = fixture(t, { surface: "popover", keptEditable: true });
  draw();
  const open = press("option-dismiss");
  const staleYes = byId(h, open, "option-dismiss-yes");
  assert.ok(staleYes);
  // A prose reply keeps this card on screen in the popover; its component props do not change.
  s.publishAssistantReply("a", { at: 11, text: "All set." });
  // The captured button must not close the card even before the redraw.
  staleYes.props.onPress();
  assert.ok(s.getOptionSessionAt("a", 10), "a stale Yes cannot close the card after a newer reply");
  const redrawn = draw();
  assert.ok(byId(h, redrawn, "option-card"), "the kept card stays open");
  assert.equal(byId(h, redrawn, "option-dismiss-confirm"), undefined, "the confirmation is gone");
  assert.ok(byId(h, redrawn, "option-dismiss"));
});

test("a newer reply redraws the kept card and clears the confirmation without a manual draw", t => {
  const { h, s, draw, press } = fixture(t, { surface: "popover", keptEditable: true, storeRedraw: true, snapshotRedraw: true });
  draw();
  press("option-dismiss");
  s.publishAssistantReply("a", { at: 11, text: "All set." });
  const redrawn = h.currentTree();
  assert.ok(byId(h, redrawn, "option-card"), "the card redrew itself");
  assert.equal(byId(h, redrawn, "option-dismiss-confirm"), undefined, "the store update cleared the confirmation");
  assert.ok(byId(h, redrawn, "option-dismiss"), "the button is back");
  assert.ok(s.getOptionSessionAt("a", 10), "the card itself was not dismissed");
});

test("a handled Escape or an input-method Escape does not cancel the confirmation", t => {
  const { h, draw, press, key } = fixture(t);
  draw();
  const open = press("option-dismiss");
  key(open, "option-row-B", { key: "Escape", defaultPrevented: true });
  let tree = draw();
  assert.ok(byId(h, tree, "option-dismiss-confirm"), "an already handled Escape is left alone");
  key(tree, "option-row-B", { key: "Escape", nativeEvent: { isComposing: true } });
  tree = draw();
  assert.ok(byId(h, tree, "option-dismiss-confirm"), "an Escape during composition is left alone");
});

test("closing the floating panel while it asks does not dismiss the card", t => {
  const { h, s, draw, press } = fixture(t, { surface: "popover", keptEditable: true });
  draw();
  press("option-dismiss");
  // The host's menu overlay handles Escape first and closes the whole panel.
  h.unmount();
  const session = s.getOptionSessionAt("a", 10);
  assert.ok(session, "the card was not dismissed");
  assert.equal(session.dismissed, false);
  const reopened = draw();
  assert.ok(byId(h, reopened, "option-card"), "the card comes back");
  assert.equal(byId(h, reopened, "option-dismiss-confirm"), undefined, "the confirmation did not survive the closed panel");
  assert.ok(byId(h, reopened, "option-dismiss"));
});
