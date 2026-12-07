const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const CARD = `1) Storage?
A Server
B File

2) Queue?
A New queue
B Old queue

3) Ship?
A Today
B Later

Reply with a letter for each.`;

const RESTATED = `1) Storage?
A Server
B File

2) Queue?
A New queue (v2)
B Old queue (v2)

3) Ship?
A Today
B Later

Reply with a letter for each.`;

// Same numbers and option texts, different questions.
const OTHER_CARD = `1) Region?
A Server
B File

2) Queue?
A New queue
B Old queue

3) Rollback?
A Today
B Later

Reply with a letter for each.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function fixture(t, locale = "en") {
  const h = createToolHarness("web", { agents: { a: { status: "idle" } }, locale });
  t.after(() => { h.unmount(); h.dispose(); });
  const session = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const sent = [];
  session.setOptionSender(async (agentId, text) => { sent.push({ agentId, text }); });
  session.publishAssistantReply("a", { at: 10, text: CARD });
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } }, "card");
  const drawAt = at => {
    session.publishAssistantReply("a", { at, text: at === 20 ? RESTATED : CARD });
    return h.draw({ type: Card, props: { agentId: "a", at, tokens: h.tokens } }, "card");
  };
  const drawReply = (at, text) => {
    session.publishAssistantReply("a", { at, text });
    return h.draw({ type: Card, props: { agentId: "a", at, tokens: h.tokens } }, "card");
  };
  const press = (tree, id) => {
    const node = byId(h, tree, id);
    assert.ok(node, `missing ${id}`);
    node.props.onPress();
    return node;
  };
  return { h, session, Card, draw, drawAt, drawReply, sent, press };
}

test("the restate action opens a small input and sends the typed detail as an ordinary message", async t => {
  const f = fixture(t);
  let tree = f.draw();
  assert.ok(byId(f.h, tree, "option-rephrase"), "the card offers the action");
  f.press(tree, "option-question-1");
  tree = f.draw();
  f.press(tree, "option-rephrase");
  tree = f.draw();
  const editor = byId(f.h, tree, "option-rephrase-editor");
  assert.ok(editor, "the inline editor opens");
  const input = byId(f.h, tree, "option-rephrase-input");
  assert.ok(input, "the detail field opens");
  assert.equal(input.props.placeholder, "What is unclear? (optional)");
  input.props.onChangeText("B 和 C 有什么区别");
  tree = f.draw();
  f.press(tree, "option-rephrase-send");
  await tick();
  await tick();
  assert.deepEqual(f.sent.map(entry => entry.text), ["Please restate Q2: B 和 C 有什么区别"]);
  const session = f.session.getOptionSessionAt("a", 10);
  assert.equal(session.sendState, "idle", "the request does not put the card into a send state");
  assert.equal(session.rephrasePendingAt !== undefined, true);
  assert.equal(byId(f.h, f.draw(), "option-rephrase-editor"), undefined, "the editor closes after a send");
});

test("the request uses the interface language prefix", async t => {
  const f = fixture(t, "zh-CN");
  let tree = f.draw();
  f.press(tree, "option-question-1");
  tree = f.draw();
  f.press(tree, "option-rephrase");
  tree = f.draw();
  byId(f.h, tree, "option-rephrase-input").props.onChangeText("B 和 C 有什么区别");
  f.press(f.draw(), "option-rephrase-send");
  await tick();
  await tick();
  assert.deepEqual(f.sent.map(entry => entry.text), ["请重说第 2 题：B 和 C 有什么区别"]);
});

test("a detail that looks like an answer shows the inline warning and sends nothing", async t => {
  const f = fixture(t);
  let tree = f.draw();
  f.press(tree, "option-rephrase");
  tree = f.draw();
  byId(f.h, tree, "option-rephrase-input").props.onChangeText("2B 是什么意思");
  f.press(f.draw(), "option-rephrase-send");
  await tick();
  await tick();
  assert.equal(f.sent.length, 0);
  tree = f.draw();
  const error = byId(f.h, tree, "option-rephrase-error");
  assert.ok(error, "the warning is shown");
  assert.match(f.h.text(error), /looks like an answer/);
  assert.ok(byId(f.h, tree, "option-rephrase-editor"), "the editor stays open so the detail can be reworded");
});

test("Cancel closes the restate editor without sending", async t => {
  const f = fixture(t);
  let tree = f.draw();
  f.press(tree, "option-rephrase");
  tree = f.draw();
  assert.ok(byId(f.h, tree, "option-rephrase-editor"));
  f.press(tree, "option-rephrase-cancel");
  tree = f.draw();
  assert.equal(byId(f.h, tree, "option-rephrase-editor"), undefined);
  assert.equal(f.sent.length, 0);
});

test("the new card is marked as restated, names changed options and opens the old wording", async t => {
  const f = fixture(t);
  f.session.choose("a", 0, "B");
  f.session.setNote("a", 0, "keep this");
  f.session.choose("a", 2, "A");
  await f.session.sendRephraseRequest("a", 10, "please clarify", "en");
  let tree = f.drawAt(20);
  const banner = byId(f.h, tree, "option-rephrase-banner");
  assert.ok(banner, "the new card says it is a restatement");
  assert.match(f.h.text(banner), /Restated/);
  assert.equal(f.sent.length, 1, "the carry does not send a second message");
  assert.match(f.h.text(tree), /2 of 3 answered/, "the carried answers are painted on the card");

  // The changed line belongs to the question whose options changed.
  f.press(tree, "option-question-1");
  tree = f.drawAt(20);
  const changed = byId(f.h, tree, "option-rephrase-changed");
  assert.ok(changed, "the changed question carries a line");
  assert.match(f.h.text(changed), /A \/ B/);

  f.press(tree, "option-rephrase-banner");
  const opened = f.drawAt(20);
  const list = byId(f.h, opened, "option-rephrase-old-list");
  assert.ok(list, "the old wording opens");
  assert.match(f.h.text(list), /Storage\?/);
  assert.match(f.h.text(list), /Old queue/);
});

/* ---------------------------------------------------------------------------------------
 * The queue surface: the restate action obeys the very gate its Send button obeys.
 * ------------------------------------------------------------------------------------- */

const flatStyle = node => [].concat(node.props.style).reduce((all, part) => Object.assign(all, part ?? {}), {});

function queueCase(t, { blocked = null, current = true } = {}) {
  const h = createToolHarness("web", { agents: { a: { status: blocked === "running" ? "running" : "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const session = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const sent = [];
  const queueSent = [];
  session.setOptionSender(async (agentId, text) => { sent.push({ agentId, text }); });
  session.publishAssistantReply("a", { at: 10, text: CARD });
  const queue = {
    title: "conv",
    send: async text => { queueSent.push(text); },
    blocked,
    queueing: false,
    pendingPermission: null,
    isCurrent: () => current,
    focusOptionsOnOpen: false,
  };
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "queue", queue } }, "queue");
  return { h, draw, sent, queueSent };
}

for (const blocked of ["running", "archived"]) {
  test(`a queue card blocked as ${blocked} offers no restate action`, t => {
    const q = queueCase(t, { blocked });
    const tree = q.draw();
    assert.equal(byId(q.h, tree, "option-rephrase"), undefined, "the blocked card does not offer a send-like action");
    assert.ok(byId(q.h, tree, "option-send"), "the card itself is still drawn");
  });
}

test("a queue card that is no longer current refuses the request at the gate", async t => {
  const q = queueCase(t, { current: false });
  let tree = q.draw();
  const action = byId(q.h, tree, "option-rephrase");
  assert.ok(action, "the action is drawn while the card is still current enough to read");
  action.props.onPress();
  tree = q.draw();
  assert.ok(byId(q.h, tree, "option-rephrase-editor"), "the editor opens");
  byId(q.h, tree, "option-rephrase-send").props.onPress();
  await tick();
  await tick();
  assert.equal(q.sent.length, 0, "nothing leaves through the ordinary sender");
  assert.equal(q.queueSent.length, 0, "nothing leaves through the answer transport");
  assert.ok(byId(q.h, q.draw(), "option-rephrase-error"), "the card says the request did not go out");
});

test("an open queue card sends the request after its gate passes", async t => {
  const q = queueCase(t);
  let tree = q.draw();
  byId(q.h, tree, "option-rephrase").props.onPress();
  tree = q.draw();
  byId(q.h, tree, "option-rephrase-send").props.onPress();
  await tick();
  await tick();
  assert.deepEqual(q.sent.map(entry => entry.text), ["Please restate Q1."]);
  assert.equal(q.queueSent.length, 0, "an ordinary message never uses the answer transport");
});

/* ---------------------------------------------------------------------------------------
 * Keyboard focus and a card that says the answers were not carried over.
 * ------------------------------------------------------------------------------------- */

test("the restate controls draw the card's keyboard focus ring", async t => {
  const f = fixture(t);
  let tree = f.draw();
  const action = byId(f.h, tree, "option-rephrase");
  assert.equal(typeof action.props.onFocus, "function");
  action.props.onFocus();
  tree = f.draw();
  assert.equal(flatStyle(byId(f.h, tree, "option-rephrase")).outlineStyle, "solid");
  byId(f.h, tree, "option-rephrase").props.onPress();
  tree = f.draw();
  for (const id of ["option-rephrase-send", "option-rephrase-cancel"]) {
    const node = byId(f.h, tree, id);
    assert.equal(typeof node.props.onFocus, "function", id);
    node.props.onFocus();
    tree = f.draw();
    assert.equal(flatStyle(byId(f.h, tree, id)).outlineStyle, "solid", id);
  }

  const bannerFixture = fixture(t);
  bannerFixture.session.choose("a", 0, "B");
  bannerFixture.session.choose("a", 2, "A");
  await bannerFixture.session.sendRephraseRequest("a", 10, "", "en");
  const carriedTree = bannerFixture.drawAt(20);
  const banner = byId(bannerFixture.h, carriedTree, "option-rephrase-banner");
  assert.equal(typeof banner.props.onFocus, "function");
  banner.props.onFocus();
  const focused = bannerFixture.drawAt(20);
  assert.equal(flatStyle(byId(bannerFixture.h, focused, "option-rephrase-banner")).outlineStyle, "solid");
  assert.ok(flatStyle(banner).minHeight >= 44, "the banner is at least as tall as the card's other controls");
});

test("a card that changed the questions says the answers were not carried over", async t => {
  const f = fixture(t);
  f.session.choose("a", 0, "B");
  f.session.setNote("a", 0, "keep this");
  f.session.choose("a", 2, "A");
  await f.session.sendRephraseRequest("a", 10, "please clarify", "en");
  let tree = f.drawReply(20, OTHER_CARD);
  const banner = byId(f.h, tree, "option-rephrase-banner");
  assert.ok(banner, "the new card still offers the old wording");
  assert.match(f.h.text(banner), /not carried over/i);
  assert.match(f.h.text(tree), /0 of 3 answered/, "no answer was preselected");
  banner.props.onPress();
  tree = f.h.draw({ type: f.Card, props: { agentId: "a", at: 20, tokens: f.h.tokens } }, "card");
  const uncarried = byId(f.h, tree, "option-rephrase-uncarried");
  assert.ok(uncarried);
  assert.match(f.h.text(uncarried), /Q1, Q3/);
  const old = byId(f.h, tree, "option-rephrase-old-list");
  assert.match(f.h.text(old), /Storage\?/);
  assert.match(f.h.text(old), /Old queue/);
});

test("a second press while the request is in flight is ignored and the button reports busy", async t => {
  const f = fixture(t);
  let calls = 0;
  let release;
  f.session.setOptionSender(() => {
    calls += 1;
    return new Promise(resolve => { release = resolve; });
  });
  let tree = f.draw();
  byId(f.h, tree, "option-rephrase").props.onPress();
  tree = f.draw();
  byId(f.h, tree, "option-rephrase-send").props.onPress();
  await tick();
  tree = f.draw();
  const busy = byId(f.h, tree, "option-rephrase-send");
  assert.equal(busy.props.disabled, true, "the button is disabled while the request is in flight");
  busy.props.onPress();
  await tick();
  assert.equal(calls, 1, "the second press does not send again");
  release();
  await tick();
  await tick();
  await tick();
  tree = f.draw();
  assert.equal(byId(f.h, tree, "option-rephrase-editor"), undefined, "the editor closes after the send");
});
