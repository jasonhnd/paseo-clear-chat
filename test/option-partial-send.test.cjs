const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const ledger = createTsModules().load(join(repositoryRoot, "shared/decision-ledger.ts"));

// Three questions, one card. Two of them are answered in most tests, so Q2 is the open one.
const reply = `1) Which storage?
A Server
B File

2) Which region?
A Tokyo
B Osaka

3) Ship now?
A Yes
B No

Reply with a letter for each.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const inside = (h, root, id) => h.nodes(root, node => node.props.testID === id)[0];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function cardFixture(t, platform = "web") {
  const h = createToolHarness(platform, { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  const draw = (extra = {}) => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, ...extra } });
  return { h, s, draw };
}

test("the partial button appears only between one answer and all of them", t => {
  const { h, s, draw } = cardFixture(t);
  let tree = draw();
  assert.equal(byId(h, tree, "option-send-answered"), undefined, "an empty card has nothing to send");
  assert.equal(byId(h, tree, "option-partial-note"), undefined);
  assert.match(h.text(byId(h, tree, "option-send")), /Choose an answer for Q1/);

  s.choose("a", 0, "A");
  tree = draw();
  const partial = byId(h, tree, "option-send-answered");
  assert.ok(partial, "one answer is enough to offer the secondary exit");
  assert.equal(h.text(partial), "Send answered (1/3)");
  assert.equal(partial.props.accessibilityRole, "button");
  assert.equal(partial.props.style[0].backgroundColor, undefined, "the secondary exit carries no fill");
  assert.equal(partial.props.style[0].borderWidth, undefined, "and no outline of its own");
  assert.equal(partial.props.style[0].borderRadius, undefined, "it is a text button, not a boxed control");
  assert.match(h.text(byId(h, tree, "option-partial-note")), /Unanswered: Q2, Q3/);
  assert.match(h.text(byId(h, tree, "option-send")), /Choose an answer for Q2/, "Send still names the open question");
  assert.equal(byId(h, tree, "option-send").props.disabled, true);

  s.choose("a", 2, "B");
  tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-answered")), "Send answered (2/3)");
  assert.match(h.text(byId(h, tree, "option-partial-note")), /Unanswered: Q2\./);

  s.choose("a", 1, "A");
  tree = draw();
  assert.equal(byId(h, tree, "option-send-answered"), undefined, "a complete card only offers Send");
  assert.equal(byId(h, tree, "option-partial-note"), undefined);
  assert.equal(h.text(byId(h, tree, "option-send")), "Send 1A 2A 3B");
  assert.equal(byId(h, tree, "option-send").props.style[0].backgroundColor, h.tokens.accent, "Send is the only filled action");
});

test("the footer keeps both send actions on one row and the unanswered note on one line", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  // Desktop popover: Send, the secondary text button and the one-line note share a single row.
  let tree = draw({ surface: "popover", compact: false });
  let row = byId(h, tree, "option-footer-row");
  assert.ok(row, "the pinned footer keeps its action row");
  assert.equal(row.props.style.flexDirection, "row-reverse", "Send is laid out first so a wrap cannot push it down");
  assert.equal(row.props.style.flexWrap, "wrap");
  assert.ok(inside(h, row, "option-send-answered"), "Send answered shares the pinned footer row with Send");
  assert.ok(inside(h, row, "option-send"), "the main Send stays in the same pinned footer row");
  const block = byId(h, tree, "option-partial-block");
  assert.ok(block, "the note and the secondary button share one block in Send's row");
  assert.ok(inside(h, block, "option-partial-note"));
  assert.ok(inside(h, block, "option-send-answered"));
  let note = byId(h, tree, "option-partial-note");
  assert.ok(note, "the unanswered note is still shown in the answered state");
  assert.equal(note.props.numberOfLines, 1, "a wrapped note would grow the footer again");
  assert.equal(note.props.ellipsizeMode, "tail");
  assert.match(note.props.accessibilityLabel, /Only the questions you answered are sent/, "the full sentence stays available to screen readers");
  assert.equal(byId(h, tree, "option-progress"), undefined, "the secondary button carries the count in the answered state");

  // Compact sheet: the same single-row block, without a separate note line.
  tree = draw({ surface: "popover", compact: true });
  row = h.nodes(tree, node => node.props?.style?.flexDirection === "row-reverse" && node.props?.style?.flexWrap === "wrap")[0];
  assert.ok(row, "the compact footer keeps one action row");
  assert.ok(inside(h, row, "option-send-answered"), "Send answered shares the compact action row with Send");
  assert.ok(inside(h, row, "option-send"), "the main Send stays in the same compact action row");
  const compactBlock = inside(h, row, "option-partial-block");
  assert.ok(compactBlock, "the compact row keeps the note and the secondary button together");
  assert.ok(inside(h, compactBlock, "option-partial-note"));
  note = byId(h, tree, "option-partial-note");
  assert.ok(note);
  assert.equal(note.props.numberOfLines, 1, "the compact note is a single truncated line");
  assert.equal(note.props.ellipsizeMode, "tail");
});

test("a partial send holds for five seconds, sends only the answers, and Undo keeps them", async t => {
  const { h, s, draw } = cardFixture(t);
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  s.choose("a", 0, "A");
  s.choose("a", 2, "B");
  assert.equal(s.partialAnswerText("a"), "1A 3B", "the message names no unanswered question and has no trailing space");

  assert.equal(s.startPartialSendHold("a", 10, 5000), true);
  assert.equal(s.partialAnswerText("a"), "1A 3B");
  assert.equal(s.sendHoldRemaining("a", 10), 5);
  const holding = s.getOptionSessionAt("a", 10);
  assert.equal(holding.sendState, "holding");
  assert.equal(holding.sentText, "1A 3B");

  // The confirmation strip stays on the card while the countdown runs.
  const holdingTree = draw();
  assert.match(h.text(byId(h, holdingTree, "option-partial-note")), /Q2/);
  assert.equal(byId(h, holdingTree, "option-send-answered"), undefined, "the countdown replaces both send buttons");

  assert.equal(s.cancelSendHold("a", 10), true);
  const undone = s.getOptionSessionAt("a", 10);
  assert.equal(undone.sendState, "undone");
  assert.deepEqual(undone.choices, { 0: "A", 2: "B" }, "Undo restores the two answers, not an empty card");
  assert.equal(s.missingQuestion("a", 10), 1);
  await sleep(30);
  assert.deepEqual(sent, [], "an undone partial send never leaves");
  assert.equal(h.text(byId(h, draw(), "option-send-answered")), "Send answered (2/3)", "the secondary button carries the restored count");

  assert.equal(s.startPartialSendHold("a", 10, 20), true);
  await sleep(300);
  assert.deepEqual(sent, [["a", "1A 3B"]], "only the answered questions left");
  assert.equal(s.getOptionSessionAt("a", 10).sendState, "sent");
  assert.equal(h.text(byId(h, draw(), "option-answered")), "Answered in the chat: 1A 3B");
});

test("Send itself still refuses a card with an open question", async t => {
  const { s } = cardFixture(t);
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  s.choose("a", 0, "A");
  await s.sendAnswer("a", 10);
  assert.deepEqual(sent, [], "the main Send needs every question");
  assert.equal(s.getOptionSessionAt("a", 10).sendState, "idle");
  assert.equal(s.answerText("a"), null);
});

test("a partial send with a written answer keeps the card's block layout", async t => {
  const { s } = cardFixture(t);
  s.choose("a", 0, "B");
  s.openCustom("a", 1);
  s.setCustomDraft("a", 1, "Osaka or Kyoto");
  assert.equal(s.confirmCustom("a", 1), "confirmed");
  assert.equal(s.partialAnswerText("a"), "1B 2C\n\n2C：\nOsaka or Kyoto");
  s.setNote("a", 0, "cheap");
  assert.equal(s.partialAnswerText("a"), "1B (cheap) 2C\n\n2C：\nOsaka or Kyoto");
});

test("the ledger pairs partial answers by question number and never shifts a row", t => {
  const rows = ledger.decisionsFromExchange({
    replyText: reply,
    messageText: "1A 3B",
    at: 1_000,
    agentId: "a",
    title: "t",
    messageId: null,
  });
  assert.deepEqual(rows.map(row => row.question), [1, 3], "missing Q2 leaves two rows, not a shifted three");
  assert.deepEqual(rows.map(row => row.letter), ["A", "B"]);
  assert.deepEqual(rows.map(row => row.optionText), ["Server", "No"]);
  assert.deepEqual(rows.map(row => row.questionTitle), ["Which storage?", "Ship now?"], "each row keeps its own question");
  assert.ok(rows.every(row => row.unmatched === false));
  assert.ok(rows.every(row => row.source === "typed"), "a partial message is not the card's full layout");

  // The written-answer layout reads back with its own question too.
  const custom = ledger.decisionsFromExchange({
    replyText: reply,
    messageText: "1B (cheap) 2C\n\n2C：\nOsaka or Kyoto",
    at: 1_000,
    agentId: "a",
    title: "t",
    messageId: null,
  });
  assert.deepEqual(custom.map(row => row.question), [1, 2]);
  assert.deepEqual(custom.map(row => row.optionText), ["File", "Osaka or Kyoto"]);
  assert.equal(custom[1].letter, "C");
});

test("a partial answer keeps the note out of the message and in the ledger", t => {
  const { s } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 2, "A");
  s.setNote("a", 2, "before friday");
  const text = s.partialAnswerText("a");
  assert.equal(text, "1A 3A (before friday)");
  assert.doesNotMatch(text, /unanswered|not answered|Q2/i, "the explanation never enters the message body");
  const rows = ledger.decisionsFromExchange({ replyText: reply, messageText: text, at: 5, agentId: "a", title: null, messageId: null });
  assert.deepEqual(rows.map(row => row.question), [1, 3]);
  assert.equal(rows[1].note, "before friday");
});

test("every locale names the partial send and the open questions", () => {
  for (const locale of ["en", "zh-CN", "ja"]) {
    const card = require(`../client/locales/${locale}.json`).answerCard;
    assert.match(card.sendAnswered, /\{\{chosen\}\}\/\{\{total\}\}/, `${locale} sendAnswered`);
    assert.match(card.partialNote, /\{\{questions\}\}/, `${locale} partialNote`);
  }
  assert.equal(require("../client/locales/en.json").answerCard.sendAnswered, "Send answered ({{chosen}}/{{total}})");
  assert.equal(require("../client/locales/zh-CN.json").answerCard.sendAnswered, "先发已答的（{{chosen}}/{{total}}）");
  assert.equal(require("../client/locales/ja.json").answerCard.sendAnswered, "回答済みを送信（{{chosen}}/{{total}}）");
});
