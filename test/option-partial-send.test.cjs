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

const sixReply = `1) Which storage?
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

5) Who signs?
A Me
B Bot

6) Which channel?
A Email
B Chat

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
  assert.equal(h.text(byId(h, tree, "option-partial-note")), "Not answered: Q2, Q3");
  assert.match(h.text(byId(h, tree, "option-send")), /Choose an answer for Q2/, "Send still names the open question");
  assert.equal(byId(h, tree, "option-send").props.disabled, true);

  s.choose("a", 2, "B");
  tree = draw();
  assert.equal(h.text(byId(h, tree, "option-send-answered")), "Send answered (2/3)");
  assert.equal(h.text(byId(h, tree, "option-partial-note")), "Not answered: Q2");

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
  assert.ok(block, "the secondary button keeps its block in Send's row");
  assert.ok(inside(h, block, "option-send-answered"));
  assert.equal(inside(h, block, "option-partial-note"), undefined, "the note is no longer squeezed into Send's row");
  let note = byId(h, tree, "option-partial-note");
  assert.ok(note, "the unanswered note is still shown in the answered state");
  assert.equal(note.props.numberOfLines, 1, "a wrapped note would grow the footer again");
  assert.equal(note.props.ellipsizeMode, "tail");
  assert.equal(note.props.accessibilityLabel, "Not answered: Q2, Q3. Only the questions you answered are sent.", "the full sentence stays available to screen readers");
  assert.equal(byId(h, tree, "option-progress"), undefined, "the secondary button carries the count in the answered state");
  const noteRow = byId(h, tree, "option-partial-note-row");
  assert.ok(noteRow, "the note takes a row of its own above the action row");
  assert.ok(inside(h, noteRow, "option-partial-note"));
  assert.equal(inside(h, row, "option-partial-note"), undefined, "the note never shares the flex row with Send");

  // Compact sheet: the same note row above the same single action row.
  tree = draw({ surface: "popover", compact: true });
  row = h.nodes(tree, node => node.props?.style?.flexDirection === "row-reverse" && node.props?.style?.flexWrap === "wrap")[0];
  assert.ok(row, "the compact footer keeps one action row");
  assert.ok(inside(h, row, "option-send-answered"), "Send answered shares the compact action row with Send");
  assert.ok(inside(h, row, "option-send"), "the main Send stays in the same compact action row");
  const compactBlock = inside(h, row, "option-partial-block");
  assert.ok(compactBlock, "the compact row keeps the secondary button block");
  assert.equal(inside(h, compactBlock, "option-partial-note"), undefined, "the compact note is not squeezed beside Send");
  note = byId(h, tree, "option-partial-note");
  assert.ok(note);
  assert.equal(note.props.numberOfLines, 1, "the compact note is a single truncated line");
  assert.equal(note.props.ellipsizeMode, "tail");
  const compactNoteRow = byId(h, tree, "option-partial-note-row");
  assert.ok(compactNoteRow, "the compact sheet also gives the note a full-width row");
  assert.ok(inside(h, compactNoteRow, "option-partial-note"));
});

test("the unanswered note owns a full-width row in every footer layout", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  for (const extra of [{}, { surface: "popover", compact: false }, { surface: "popover", compact: true }, { surface: "timeline" }]) {
    const tree = draw(extra);
    const note = byId(h, tree, "option-partial-note");
    const noteRow = byId(h, tree, "option-partial-note-row");
    const row = byId(h, tree, "option-footer-row");
    assert.ok(note, `${JSON.stringify(extra)}: the note is drawn`);
    assert.ok(noteRow, `${JSON.stringify(extra)}: the note has its own row`);
    assert.ok(inside(h, noteRow, "option-partial-note"));
    // The row that holds Send must not contain the note: a flex sibling with
    // minWidth: 0 can squeeze it below its text width, and numberOfLines then clips it.
    if (row) assert.equal(inside(h, row, "option-partial-note"), undefined);
    const block = byId(h, tree, "option-partial-block");
    assert.ok(block, `${JSON.stringify(extra)}: the secondary button keeps its block`);
    assert.equal(block.props.style.flexShrink, 0, `${JSON.stringify(extra)}: the block may not be squeezed under its own button`);
    assert.equal(inside(h, block, "option-partial-note"), undefined);
    assert.equal(note.props.numberOfLines, 1);
  }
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

test("every locale names the partial send, the open questions and the full screen-reader line", () => {
  const expected = {
    en: {
      sendAnswered: "Send answered ({{chosen}}/{{total}})",
      partialNote: "Not answered: {{questions}}",
      partialNoteMany: "Not answered: {{count}} questions",
      partialNoteFull: "{{note}}. Only the questions you answered are sent.",
      questionListSeparator: ", ",
    },
    "zh-CN": {
      sendAnswered: "先发已答的（{{chosen}}/{{total}}）",
      partialNote: "未答：{{questions}}",
      partialNoteMany: "未答：{{count}} 题",
      partialNoteFull: "{{note}}。只发送已答的题。",
      questionListSeparator: "、",
    },
    ja: {
      sendAnswered: "回答済みを送信（{{chosen}}/{{total}}）",
      partialNote: "未回答：{{questions}}",
      partialNoteMany: "未回答：{{count}} 問",
      partialNoteFull: "{{note}}。回答済みの質問だけを送信します。",
      questionListSeparator: "、",
    },
  };
  for (const [locale, keys] of Object.entries(expected)) {
    const card = require(`../client/locales/${locale}.json`).answerCard;
    for (const [key, value] of Object.entries(keys)) assert.equal(card[key], value, `${locale} ${key}`);
    assert.doesNotMatch(card.sendAnswered, /\{\{questions\}\}/, `${locale} sendAnswered carries the count`);
  }
});

test("the three locales show only the short unanswered line and keep the explanation off it", t => {
  for (const [locale, text] of [["en", "Not answered: Q2, Q3"], ["zh-CN", "未答：Q2、Q3"], ["ja", "未回答：Q2、Q3"]]) {
    const h = createToolHarness("web", { width: 390, locale, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
    t.after(() => { h.unmount(); h.dispose(); });
    const s = h.load("client/option-session.ts");
    const Card = h.load("client/components/option-card.tsx").OptionCard;
    s.publishAssistantReply("a", { at: 10, text: reply });
    s.choose("a", 0, "A");
    const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
    const note = byId(h, tree, "option-partial-note");
    assert.equal(h.text(note), text, locale);
    assert.doesNotMatch(h.text(note), /agent|由 agent|agent が/, `${locale} makes no promise about the agent`);
    assert.match(note.props.accessibilityLabel, /Q2/, `${locale} label still names the open questions`);
  }
});

test("five consecutive open questions compress to a range that stays short", t => {
  const h = createToolHarness("web", { width: 390, locale: "en", agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: sixReply });
  s.choose("a", 0, "A");
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  assert.equal(h.text(byId(h, tree, "option-partial-note")), "Not answered: Q2–Q6");
  assert.equal(h.text(byId(h, tree, "option-send-answered")), "Send answered (1/6)");
});
