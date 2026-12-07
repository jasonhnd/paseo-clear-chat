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
  const press = (tree, id) => {
    const node = byId(h, tree, id);
    assert.ok(node, `missing ${id}`);
    node.props.onPress();
    return node;
  };
  return { h, session, Card, draw, drawAt, sent, press };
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
