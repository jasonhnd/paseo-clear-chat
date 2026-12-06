const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Four questions, one card. The review line names each answer with the option's own text,
// so a letter alone cannot hide the wrong pick.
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

// One multi-select question plus a single one: a partial send must keep the `A,C` run.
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
const flush = async (turns = 4) => { for (let i = 0; i < turns; i += 1) await new Promise(setImmediate); };

function cardFixture(t, extra = {}, text = reply) {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true }, ...extra });
  t.after(() => { h.unmount(); s.abortSendHolds(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text });
  const draw = (props = {}) => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, ...props } });
  const press = id => {
    const control = byId(h, draw(), id);
    assert.ok(control, id);
    assert.notEqual(control.props.disabled, true, id);
    control.props.onPress();
  };
  return { h, s, draw, press };
}

// Document order, so "above the send button" is a fact of the tree and not a guess.
function flat(tree) {
  const out = [];
  const walk = node => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== "object") return;
    out.push(node);
    walk(node.props?.children);
  };
  walk(tree);
  return out;
}

test("a fully answered card lists every answer with its option text above the send button", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  const tree = draw();
  const review = byId(h, tree, "option-send-review");
  assert.ok(review, "the card shows what it is about to send");
  const line = byId(h, tree, "option-send-review-text");
  assert.ok(line, "the review keeps its own text node");
  assert.equal(h.text(line), "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 B Evening");
  assert.equal(line.props.numberOfLines, 2, "the review takes at most two lines until expanded");
  assert.equal(line.props.ellipsizeMode, "tail");
  const nodes = flat(tree);
  const reviewAt = nodes.indexOf(review);
  const sendAt = nodes.indexOf(byId(h, tree, "option-send"));
  assert.ok(reviewAt >= 0 && sendAt >= 0);
  assert.ok(reviewAt < sendAt, "the review sits above the send button");
  assert.equal(review.props.accessibilityRole, "button");
  assert.equal(review.props.accessibilityState.expanded, false);
  assert.equal(review.props.accessibilityLabel, "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 B Evening",
    "a screen reader hears every answer even while the line is clamped");
});

test("an empty card has no review line", t => {
  const { h, draw } = cardFixture(t);
  assert.equal(byId(h, draw(), "option-send-review"), undefined);
});

test("a partial card names only the answers a partial send would carry", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 2, "B");
  const tree = draw();
  const line = byId(h, tree, "option-send-review-text");
  assert.equal(h.text(line), "Send answered: Q1 A Server · Q3 B No",
    "the only sendable message is the partial action's, so it carries that action's label");
  assert.equal(line.props.numberOfLines, 2, "a single action may use both lines");
  assert.equal(byId(h, tree, "option-send-review-partial"), undefined, "there is only one sendable message");
  assert.doesNotMatch(h.text(line), /Q2|Q4/);
  assert.equal(h.text(byId(h, tree, "option-partial-note")), "Not answered: Q2, Q4",
    "the unanswered note keeps its own line");
});

test("a written answer shows its body and an option note stays in parentheses", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "B");
  s.setNote("a", 0, "cheap");
  s.openCustom("a", 1);
  s.setCustomDraft("a", 1, "Osaka or Kyoto");
  assert.equal(s.confirmCustom("a", 1), "confirmed");
  const line = byId(h, draw(), "option-send-review-text");
  assert.equal(h.text(line), "Send answered: Q1 B File (cheap) · Q2 C Osaka or Kyoto");
});

test("a written answer still being typed is previewed as it will be sent", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "A");
  s.choose("a", 2, "A");
  s.openCustom("a", 3);
  s.setCustomDraft("a", 3, "  Sunset hours  ");
  const tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")),
    "Sending: Q1 A Server · Q2 A Tokyo · Q3 A Yes · Q4 C Sunset hours",
    "the draft is what Send will carry, so the review names it");
  assert.equal(h.text(byId(h, tree, "option-send-review-partial")),
    "Send answered: Q1 A Server · Q2 A Tokyo · Q3 A Yes",
    "the partial send still names only the confirmed answers");
});

test("the review stays visible next to the five-second countdown", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  assert.equal(s.startSendHold("a", 10, 5000), true);
  const tree = draw();
  assert.ok(byId(h, tree, "option-send-hold"), "precondition: the countdown replaced Send");
  assert.equal(byId(h, tree, "option-send"), undefined);
  const line = byId(h, tree, "option-send-review-text");
  assert.ok(line, "the countdown still shows what will leave");
  assert.equal(h.text(line), "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 B Evening");
  const nodes = flat(tree);
  const review = byId(h, tree, "option-send-review");
  assert.ok(review, "precondition: the review is drawn");
  const hold = byId(h, tree, "option-send-hold");
  assert.ok(hold, "precondition: the countdown row is drawn");
  assert.ok(nodes.indexOf(review) < nodes.indexOf(hold),
    "the review sits above the countdown row");
  assert.equal(s.cancelSendHold("a", 10), true);
  assert.equal(s.getOptionSessionAt("a", 10).sentReview, undefined, "Undo clears the attempt's snapshot");
});

test("pressing the review expands it into a capped scroller and leaves Send outside", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  let tree = draw();
  assert.equal(byId(h, tree, "option-send-review-text").props.numberOfLines, 2);
  assert.equal(byId(h, tree, "option-send-review-scroll"), undefined, "the clamped line needs no scroller");
  byId(h, tree, "option-send-review").props.onPress();
  tree = draw();
  assert.equal(byId(h, tree, "option-send-review-text").props.numberOfLines, undefined, "the expanded line is not clamped");
  assert.equal(byId(h, tree, "option-send-review").props.accessibilityState.expanded, true);
  assert.ok(byId(h, tree, "option-send"), "precondition: Send is still drawn");
  const scroller = byId(h, tree, "option-send-review-scroll");
  assert.ok(scroller, "the expanded review lives in a scroller");
  assert.ok(scroller.props.style.maxHeight > 0, "the scroller is height-capped");
  assert.equal(scroller.props.accessibilityLabel, "Answers to send", "the scroller has its own accessible name");
  assert.equal(inside(h, scroller, "option-send-review"), undefined, "the collapse button is not inside the scroller");
  assert.equal(inside(h, scroller, "option-send"), undefined, "Send stays outside the scrolling review");
  byId(h, tree, "option-send-review").props.onPress();
  tree = draw();
  assert.equal(byId(h, tree, "option-send-review-text").props.numberOfLines, 2);
  assert.equal(byId(h, tree, "option-send-review").props.accessibilityState.expanded, false);
});

test("an expanded review keeps the countdown's Undo and Send now outside the scroller", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  byId(h, draw(), "option-send-review").props.onPress();
  assert.equal(s.startSendHold("a", 10, 5000), true);
  const tree = draw();
  const scroller = byId(h, tree, "option-send-review-scroll");
  assert.ok(scroller);
  assert.ok(byId(h, tree, "option-hold-undo"), "precondition: Undo is drawn");
  assert.equal(inside(h, scroller, "option-hold-undo"), undefined, "Undo stays outside the scrolling review");
  assert.equal(inside(h, scroller, "option-hold-send"), undefined, "Send now stays outside the scrolling review");
  assert.equal(s.cancelSendHold("a", 10), true);
});

test("the queue card keeps the review inside its footer above the send button", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  const queue = { title: "Which plan", send: async () => {}, isCurrent: () => true };
  const tree = draw({ surface: "queue", queue });
  const footer = byId(h, tree, "answer-queue-footer");
  assert.ok(footer, "precondition: the queue footer is drawn");
  assert.ok(inside(h, footer, "option-send-review"), "the review belongs to the queue footer");
  assert.ok(inside(h, footer, "option-send"), "and the queue's send button shares that footer");
  const line = byId(h, tree, "option-send-review-text");
  assert.equal(h.text(line), "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 B Evening");
  const nodes = flat(tree);
  assert.ok(nodes.indexOf(byId(h, tree, "option-send-review")) < nodes.indexOf(byId(h, tree, "option-send")),
    "the review sits above the queue's send button");
});

test("the compact and docked footers draw the same review above Send", t => {
  for (const extra of [{ surface: "popover", compact: true }, { surface: "popover", compact: false }]) {
    const { h, s, draw } = cardFixture(t);
    s.choose("a", 0, "A");
    s.choose("a", 1, "B");
    s.choose("a", 2, "A");
    s.choose("a", 3, "B");
    let tree = draw(extra);
    const footer = byId(h, tree, "option-footer");
    assert.ok(footer, `${JSON.stringify(extra)}: the pinned footer is drawn`);
    assert.ok(inside(h, footer, "option-send-review"), `${JSON.stringify(extra)}: the review is in the footer`);
    assert.ok(inside(h, footer, "option-send"), `${JSON.stringify(extra)}: Send is in the same footer`);
    byId(h, tree, "option-send-review").props.onPress();
    tree = draw(extra);
    const scroller = byId(h, tree, "option-send-review-scroll");
    assert.ok(scroller, `${JSON.stringify(extra)}: expanded review scrolls`);
    assert.ok(scroller.props.style.maxHeight > 0);
    assert.equal(inside(h, scroller, "option-send"), undefined, `${JSON.stringify(extra)}: Send is outside`);
  }
});

test("a partial send with an unconfirmed draft names only what leaves", async t => {
  const { h, s, draw } = cardFixture(t);
  const sent = [];
  s.setOptionSender(async (_agentId, text) => { sent.push(text); });
  s.choose("a", 0, "A");
  s.openCustom("a", 1);
  s.setCustomDraft("a", 1, "Kyoto side trip");
  let tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Send answered: Q1 A Server",
    "the unconfirmed draft is not part of what a partial send carries");
  assert.equal(byId(h, tree, "option-send-review-partial"), undefined, "there is only one sendable result");
  assert.doesNotMatch(h.text(byId(h, tree, "option-send-review")), /Kyoto|Q2/);
  assert.equal(h.text(byId(h, tree, "option-partial-note")), "Not answered: Q2–Q4");
  byId(h, tree, "option-send-answered").props.onPress();
  await flush();
  assert.deepEqual(sent, ["1A"], "the message carries exactly the previewed answer");
  assert.equal(s.getOptionSessionAt("a", 10).sentText, "1A");
});

test("the five-second partial countdown freezes the same answers as the preview", async t => {
  const { h, s, draw } = cardFixture(t, { preferences: { sendHold: true } });
  const sent = [];
  s.setOptionSender(async (_agentId, text) => { sent.push(text); });
  s.choose("a", 0, "A");
  s.openCustom("a", 1);
  s.setCustomDraft("a", 1, "Kyoto side trip");
  let tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Send answered: Q1 A Server");
  byId(h, tree, "option-send-answered").props.onPress();
  tree = draw();
  assert.ok(byId(h, tree, "option-send-hold"), "precondition: the partial countdown replaced the buttons");
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Send answered: Q1 A Server",
    "the countdown keeps showing only what it froze");
  assert.doesNotMatch(h.text(byId(h, tree, "option-send-review")), /Kyoto|Q2/);
  assert.equal(s.getOptionSessionAt("a", 10).sentText, "1A");
  byId(h, tree, "option-hold-send").props.onPress();
  await flush();
  assert.deepEqual(sent, ["1A"], "Send now leaves the frozen message, not the live draft");
});

test("the main Send with another question open only confirms the draft and sends nothing", async t => {
  const { h, s, draw } = cardFixture(t);
  const sent = [];
  s.setOptionSender(async (_agentId, text) => { sent.push(text); });
  s.choose("a", 0, "A");
  s.openCustom("a", 1);
  s.setCustomDraft("a", 1, "Kyoto side trip");
  let tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Send answered: Q1 A Server");
  byId(h, tree, "option-send").props.onPress();
  await flush();
  assert.deepEqual(sent, [], "Send only confirms the open question when another one is still blank");
  assert.equal(s.missingQuestion("a", 10), 2, "the card moved on to the next open question");
  tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")),
    "Send answered: Q1 A Server · Q2 C Kyoto side trip",
    "the confirmed draft now belongs to the answers a later send carries");
  assert.doesNotMatch(h.text(byId(h, tree, "option-send-review")), /Q3/);
});

test("with the last question drafted, Send carries the draft and Send answered does not", async t => {
  const sendLast = async pressId => {
    const { h, s, draw } = cardFixture(t);
    const sent = [];
    s.setOptionSender(async (_agentId, text) => { sent.push(text); });
    s.choose("a", 0, "A");
    s.choose("a", 1, "B");
    s.choose("a", 2, "A");
    s.openCustom("a", 3);
    s.setCustomDraft("a", 3, "Sunset hours");
    const tree = draw();
    assert.equal(h.text(byId(h, tree, "option-send-review-text")),
      "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 C Sunset hours",
      "the whole-card line names the draft Send will confirm");
    assert.equal(h.text(byId(h, tree, "option-send-review-partial")),
      "Send answered: Q1 A Server · Q2 B Osaka · Q3 A Yes",
      "the secondary action is named separately because it leaves without the draft");
    byId(h, tree, pressId).props.onPress();
    await flush();
    return sent;
  };
  assert.deepEqual(await sendLast("option-send-answered"), ["1A 2B 3A"],
    "Send answered leaves exactly its own line");
  assert.deepEqual(await sendLast("option-send"), ["1A 2B 3A 4C\n\n4C：\nSunset hours"],
    "Send leaves exactly the line that names the draft");
});

test("a confirmed written answer is named in the review and leaves with the partial send", async t => {
  const { h, s, draw } = cardFixture(t);
  const sent = [];
  s.setOptionSender(async (_agentId, text) => { sent.push(text); });
  s.choose("a", 0, "B");
  s.openCustom("a", 1);
  s.setCustomDraft("a", 1, "Osaka or Kyoto");
  assert.equal(s.confirmCustom("a", 1), "confirmed");
  const tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")),
    "Send answered: Q1 B File · Q2 C Osaka or Kyoto");
  byId(h, tree, "option-send-answered").props.onPress();
  await flush();
  assert.deepEqual(sent, ["1B 2C\n\n2C：\nOsaka or Kyoto"]);
});

test("a multi-select answer keeps its A,C run and every option text in the review", async t => {
  const { h, s, draw } = cardFixture(t, {}, multiReply);
  const sent = [];
  s.setOptionSender(async (_agentId, text) => { sent.push(text); });
  s.choose("a", 0, "A");
  s.choose("a", 0, "C");
  assert.equal(s.getOptionSessionAt("a", 10).multi[0], true);
  const tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Send answered: Q1 A,C Build, Tests");
  assert.doesNotMatch(h.text(byId(h, tree, "option-send-review")), /Q2/);
  byId(h, tree, "option-send-answered").props.onPress();
  await flush();
  assert.deepEqual(sent, ["1A,C"]);
});

test("an expanded review keeps a written answer's line breaks, indentation and repeated spaces", async t => {
  const { h, s, draw } = cardFixture(t);
  const sent = [];
  s.setOptionSender(async (_agentId, text) => { sent.push(text); });
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  for (let step = 0; step < 3; step += 1) byId(h, draw(), "option-question-next").props.onPress();
  let tree = draw();
  byId(h, tree, "option-row-C").props.onPress();
  tree = draw();
  byId(h, tree, "option-custom-input").props.onChangeText("if ready:\n    deploy()  now");
  tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")),
    "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 C if ready: deploy() now",
    "the collapsed state is a one-line summary");
  byId(h, tree, "option-send-review").props.onPress();
  tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")),
    "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 C if ready:\n    deploy()  now",
    "expanding restores the body exactly as the message carries it");
  const nodes = flat(tree);
  assert.ok(nodes.indexOf(byId(h, tree, "option-send-review")) >= 0);
  const send = byId(h, tree, "option-send");
  assert.ok(send, "precondition: Send is drawn next to the expanded review");
  byId(h, tree, "option-send").props.onPress();
  await flush();
  assert.deepEqual(sent, ["1A 2B 3A 4C\n\n4C：\nif ready:\n    deploy()  now"],
    "the message keeps the same whitespace the expanded review shows");
});

test("an expanded option note follows the message's own whitespace rule", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.setNote("a", 0, "  slow\n but  sure  ");
  let tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Send answered: Q1 A Server (slow but sure)");
  byId(h, tree, "option-send-review").props.onPress();
  tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Send answered: Q1 A Server (slow  but  sure)",
    "newlines become spaces and the ends are trimmed, but the typed spaces stay");
});

test("both send actions are labelled apart, take one line each, and the open note names the partial action", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.openCustom("a", 3);
  s.setCustomDraft("a", 3, "Sunset hours");
  const tree = draw();
  const whole = byId(h, tree, "option-send-review-text");
  const partial = byId(h, tree, "option-send-review-partial");
  assert.equal(h.text(whole), "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 C Sunset hours",
    "the whole-card line uses the action's own label");
  assert.equal(whole.props.numberOfLines, 1, "two actions share the collapsed area, one line each");
  assert.equal(h.text(partial), "Send answered: Q1 A Server · Q2 B Osaka · Q3 A Yes",
    "the partial line uses the action's own label");
  assert.equal(partial.props.numberOfLines, 1);
  assert.equal(h.text(byId(h, tree, "option-partial-note")), "Send answered — not answered: Q4",
    "the unanswered note says which action leaves it behind");
});

test("a restored send names only its frozen message, or hides the review when no snapshot was stored", t => {
  const restored = extra => {
    const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
    const s = h.load("client/option-session.ts");
    const Card = h.load("client/components/option-card.tsx").OptionCard;
    const drafts = {};
    drafts[s.answerDraftKey("a", 10)] = {
      schema: 1, replyText: reply, choices: { 0: "A", 1: "B" }, customDrafts: {}, customOpen: {}, activeQuestion: 0,
      interruptedSend: true, pendingSendText: "1A", pendingSendPhase: "sending", pendingSendAt: 1000,
      pendingSendChoices: { 0: "A" }, ...extra,
    };
    s.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
    s.__setRestoredSendTimeoutForTests(60_000);
    s.publishAssistantReply("a", { at: 10, text: reply });
    const session = s.getOptionSessionAt("a", 10);
    assert.equal(session.sendState, "sending", "precondition: the restored send is being checked");
    assert.equal(session.restoredSendCheck, true);
    t.after(() => { h.unmount(); h.dispose(); });
    return { h, tree: h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } }) };
  };
  const frozen = restored({ pendingSendReview: { kind: "partial", segments: ["Q1 A Server"] } });
  assert.equal(frozen.h.text(byId(frozen.h, frozen.tree, "option-send-review-text")), "Send answered: Q1 A Server",
    "the checking card names the message it is checking");
  assert.doesNotMatch(frozen.h.text(byId(frozen.h, frozen.tree, "option-send-review")), /Q2/,
    "the live draft's extra answer is not shown as part of the message");
  const missing = restored({});
  assert.ok(byId(missing.h, missing.tree, "option-send-checking"), "precondition: the existing checking state is drawn");
  assert.equal(byId(missing.h, missing.tree, "option-send-review"), undefined,
    "without a trusted snapshot the checking card hides a new review");
});

test("the dock footer keeps the review above Send and Send outside the scroller", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  let tree = draw({ surface: "dock" });
  const footer = byId(h, tree, "option-footer");
  assert.ok(footer, "precondition: the dock footer is drawn");
  assert.ok(inside(h, footer, "option-send-review"), "the review belongs to the dock footer");
  assert.ok(inside(h, footer, "option-send"), "Send is in the same footer");
  const nodes = flat(tree);
  assert.ok(nodes.indexOf(byId(h, tree, "option-send-review")) < nodes.indexOf(byId(h, tree, "option-send")),
    "the dock review sits above Send");
  byId(h, tree, "option-send-review").props.onPress();
  tree = draw({ surface: "dock" });
  const scroller = byId(h, tree, "option-send-review-scroll");
  assert.ok(scroller, "the dock's expanded review scrolls");
  assert.ok(byId(h, tree, "option-send"), "precondition: Send is still drawn");
  assert.equal(inside(h, scroller, "option-send"), undefined, "Send stays outside the scroller");
});

test("the review keeps the frozen line while the message is in flight and drops it once sent", async t => {
  const { h, s, draw } = cardFixture(t);
  const sent = [];
  let release;
  s.setOptionSender(async (_agentId, text) => { sent.push(text); await new Promise(resolve => { release = resolve; }); });
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  byId(h, draw(), "option-send").props.onPress();
  await flush();
  assert.equal(s.getOptionSessionAt("a", 10).sendState, "sending", "precondition: the send is in flight");
  const tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")),
    "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 B Evening",
    "the sending card still names the frozen message");
  release();
  await flush();
  const settled = s.getOptionSessionAt("a", 10);
  assert.equal(settled.readOnly, true);
  assert.equal(settled.sentReview, undefined, "a terminal send clears the attempt's snapshot");
});

test("a failed send clears its frozen review and the retry shows the live answers", async t => {
  const { h, s, draw } = cardFixture(t);
  const sent = [];
  let fail = true;
  s.setOptionSender(async (_agentId, text) => {
    if (fail) throw new Error("offline");
    sent.push(text);
  });
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  byId(h, draw(), "option-send").props.onPress();
  await flush();
  let session = s.getOptionSessionAt("a", 10);
  assert.equal(session.sendState, "idle", "precondition: the failed send returned to idle");
  assert.equal(session.sentReview, undefined, "a failed attempt does not keep its review");
  s.choose("a", 3, "A");
  let tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 A Morning",
    "the retry previews the answers it would now carry");
  fail = false;
  byId(h, tree, "option-send").props.onPress();
  await flush();
  assert.deepEqual(sent, ["1A 2B 3A 4A"]);
});

test("a written answer typed after switching questions is reviewed only once it is confirmed", async t => {
  const { h, s, draw } = cardFixture(t);
  const sent = [];
  s.setOptionSender(async (_agentId, text) => { sent.push(text); });
  s.choose("a", 0, "A");
  let tree = draw();
  byId(h, tree, "option-row-C").props.onPress();
  tree = draw();
  byId(h, tree, "option-custom-input").props.onChangeText("Kyoto side trip");
  tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Send answered: Q1 A Server",
    "the unconfirmed draft is not part of the only sendable message");
  byId(h, tree, "option-send").props.onPress();
  await flush();
  assert.deepEqual(sent, [], "Send only confirms the open question while others stay blank");
  assert.equal(s.missingQuestion("a", 10), 2);
  tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Send answered: Q1 A Server · Q2 C Kyoto side trip",
    "the confirmed draft now belongs to the answers a later send carries");
  assert.doesNotMatch(h.text(byId(h, tree, "option-send-review")), /Q3/);
});

test("a whole-card multi answer previews and sends the same comma run", async t => {
  const { h, s, draw } = cardFixture(t, {}, multiReply);
  const sent = [];
  s.setOptionSender(async (_agentId, text) => { sent.push(text); });
  s.choose("a", 0, "A");
  s.choose("a", 0, "C");
  s.choose("a", 1, "B");
  const tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Sending: Q1 A,C Build, Tests · Q2 B No");
  byId(h, tree, "option-send").props.onPress();
  await flush();
  assert.deepEqual(sent, ["1A,C 2B"]);
});

test("a whole-card countdown that expires sends exactly the previewed message", async t => {
  const { h, s, draw } = cardFixture(t);
  const sent = [];
  s.setOptionSender(async (_agentId, text) => { sent.push(text); });
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  assert.equal(s.startSendHold("a", 10, 20), true);
  let tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-review-text")),
    "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 B Evening");
  await new Promise(resolve => setTimeout(resolve, 260));
  assert.deepEqual(sent, ["1A 2B 3A 4B"], "the expired countdown sends the text its review named");
  assert.equal(s.getOptionSessionAt("a", 10).readOnly, true);
});

test("the queue's Send leaves exactly the reviewed message", async t => {
  const { h, s, draw } = cardFixture(t);
  const sent = [];
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  const queue = { title: "Which plan", send: async text => { sent.push(text); }, blocked: null, queueing: false, isCurrent: () => true };
  const tree = draw({ surface: "queue", queue });
  assert.equal(h.text(byId(h, tree, "option-send-review-text")), "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 B Evening");
  const send = byId(h, tree, "option-send");
  assert.ok(send, "precondition: the queue's Send is drawn");
  send.props.onPress();
  await flush();
  assert.deepEqual(sent, ["1A 2B 3A 4B"]);
});

test("a read-only card has no review line", async t => {
  const { h, s, draw } = cardFixture(t);
  s.setOptionSender(async () => {});
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  await s.sendAnswer("a", 10);
  assert.equal(s.getOptionSessionAt("a", 10).readOnly, true, "precondition: the card settled read-only");
  const tree = draw();
  assert.equal(byId(h, tree, "option-send-review"), undefined);
});

test("a queued card shows the frozen review while it waits", async t => {
  const { h, s, draw } = cardFixture(t);
  const queued = [];
  const handle = {
    id: "a",
    refresh: async () => ({ agent: { status: "running" } }),
    timeline: { refetch: async () => ({ agentId: "a", entries: [], hasOlder: false }) },
    queue: {
      list: async () => ({ items: queued.map(entry => ({ ...entry })) }),
      withdraw: async () => ({ withdrawn: true }),
    },
    async send(text, options) { queued.push({ id: options.messageId, text }); },
  };
  s.choose("a", 0, "A");
  await s.sendPartialAnswer("a", 10, async (text, queueAnswer) => { await queueAnswer(handle); });
  assert.equal(s.getOptionSessionAt("a", 10).sendState, "queued", "precondition: the answer waits in the host queue");
  assert.equal(queued[0].text, "1A");
  const tree = draw();
  const line = byId(h, tree, "option-queued-review");
  assert.ok(line, "the queued card keeps the answer line");
  assert.equal(h.text(line), "Queued: Q1 A Server");
  assert.equal(byId(h, tree, "option-note-add"), undefined);
  assert.equal(byId(h, tree, "option-note-input"), undefined);
  assert.equal(byId(h, tree, "option-send"), undefined);
});

test("every locale names the review line, its partial line, and the expand state", () => {
  const expected = {
    en: {
      sendReview: "Sending: {{answers}}",
      sendReviewPartial: "Send answered: {{answers}}",
      sendReviewExpand: "Show all answers",
      sendReviewCollapse: "Show fewer answers",
      sendReviewList: "Answers to send",
      sendReviewPartialNote: "Send answered — not answered: {{questions}}",
      sendReviewPartialNoteMany: "Send answered — {{count}} questions not answered",
    },
    "zh-CN": {
      sendReview: "将发送：{{answers}}",
      sendReviewPartial: "先发已答：{{answers}}",
      sendReviewExpand: "展开全部答案",
      sendReviewCollapse: "收起答案",
      sendReviewList: "将发送的答案",
      sendReviewPartialNote: "先发已答 — 未答：{{questions}}",
      sendReviewPartialNoteMany: "先发已答 — {{count}} 题未答",
    },
    ja: {
      sendReview: "送信予定：{{answers}}",
      sendReviewPartial: "回答済みを送信：{{answers}}",
      sendReviewExpand: "すべての回答を表示",
      sendReviewCollapse: "回答を折りたたむ",
      sendReviewList: "送信する回答",
      sendReviewPartialNote: "回答済みを送信 — 未回答：{{questions}}",
      sendReviewPartialNoteMany: "回答済みを送信 — {{count}} 問が未回答",
    },
  };
  for (const [locale, keys] of Object.entries(expected)) {
    const card = require(`../client/locales/${locale}.json`).answerCard;
    for (const [key, value] of Object.entries(keys)) assert.equal(card[key], value, `${locale} ${key}`);
  }
});

test("the review renders in the locale's own wording", t => {
  const { h, s, draw } = cardFixture(t, { locale: "zh-CN" });
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  assert.equal(h.text(byId(h, draw(), "option-send-review-text")),
    "将发送：Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 B Evening");
});
