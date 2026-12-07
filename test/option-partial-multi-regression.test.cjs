const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const ledger = tsModules.load(join(repositoryRoot, "shared/decision-ledger.ts"));
const settings = tsModules.load(join(repositoryRoot, "shared/settings.ts"));
const questions = tsModules.load(join(repositoryRoot, "shared/option-questions.ts"));

const multiReply = `1) Which checks should run before the release? Select all that apply.
A Build
B Lint
C Tests

2) Ship now?
A Yes
B No

Reply with a letter for each.`;

const plainReply = `1) Which checks should run before the release?
A Build
B Lint
C Tests

2) Ship now?
A Yes
B No

Reply with a letter for each.`;

const threeReply = `1) Which storage?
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
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function parentOf(tree, id) {
  if (!tree || typeof tree !== "object") return null;
  const children = tree.props?.children;
  const list = children === undefined ? [] : Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child && typeof child === "object" && child.props?.testID === id) return tree;
    const found = parentOf(child, id);
    if (found) return found;
  }
  return null;
}

function ancestorsOf(tree, id, trail = []) {
  if (!tree || typeof tree !== "object") return null;
  const children = tree.props?.children;
  const list = children === undefined ? [] : Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child && typeof child === "object" && child.props?.testID === id) return [...trail, tree];
    const found = ancestorsOf(child, id, [...trail, tree]);
    if (found) return found;
  }
  return null;
}

function ancestorWith(tree, id, predicate) {
  return (ancestorsOf(tree, id) ?? []).reverse().find(node => predicate(node));
}

function fixture(t, options = {}) {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true }, ...options });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  return { h, s, Card };
}

function host() {
  let values = { preferences: {}, legacyMigrated: true, answerDrafts: {} };
  let revision = 0;
  return {
    get values() { return structuredClone(values); },
    async rpc(contract, input) {
      if (contract.name.endsWith(".read")) {
        return { status: "ready", revision: String(revision), values: structuredClone(values) };
      }
      if (input.revision !== String(revision)) return { status: "conflict", error: "Changed elsewhere" };
      values = structuredClone(input.values);
      revision += 1;
      return { status: "saved", revision: String(revision), values: structuredClone(values) };
    },
  };
}

function realDraftStore(preferences) {
  return {
    read: key => preferences.getStoredAnswerDraft(key),
    write: (key, draft) => preferences.storeAnswerDraft(key, draft),
    clear: key => preferences.clearStoredAnswerDraft(key),
  };
}

// M1: main parsed a comma followed by a prose word as the answer's note.
test("the ledger keeps a single answer followed by comma prose", () => {
  const one = `1) Which storage?
A Server
B File
C Cloud

Reply with a letter.`;
  const prose = ledger.decisionsFromExchange({ replyText: one, messageText: "1A, Cost matters", at: 1, agentId: "a", title: null, messageId: null });
  assert.deepEqual(prose.map(row => [row.question, row.letter, row.note]), [[1, "A", "Cost matters"]]);
  const tight = ledger.decisionsFromExchange({ replyText: one, messageText: "1A,Cs", at: 1, agentId: "a", title: null, messageId: null });
  assert.deepEqual(tight.map(row => [row.question, row.letter, row.note]), [[1, "A", "Cs"]]);
});

test("a spaced comma multi answer rebuilds the card", t => {
  const { s } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: plainReply });
  s.publishUserMessage("a", 11, "1A, C 2B");
  const card = s.getOptionSessionAt("a", 10);
  assert.equal(card.readOnly, true);
  assert.deepEqual(card.choices, { 0: "A,C", 1: "B" });
  assert.equal(card.multi[0], true);
});

test("a single answer followed by comma prose still rebuilds its letter", t => {
  const { s } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: plainReply });
  s.publishUserMessage("a", 11, "1A, Cost matters");
  const card = s.getOptionSessionAt("a", 10);
  assert.equal(card.readOnly, true);
  assert.equal(card.choices[0], undefined, "comma prose is not a pure answer token, so the card stays unselected like main");
  assert.equal(card.choices[1], undefined, "prose is not read as a second answer");
});

// M2: host settings must keep an explicit Multiple on and off.
test("the presentation settings schema keeps explicit Multiple on and off", () => {
  const key = "a\u000010";
  const parsed = settings.presentationSettings.schema.safeParse({
    preferences: {},
    legacyMigrated: true,
    answerDrafts: {
      [key]: { schema: 1, choices: {}, customDrafts: {}, customOpen: {}, activeQuestion: 0, multi: { 0: true, 1: false } },
    },
  });
  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.data.answerDrafts[key].multi, { 0: true, 1: false });
});

test("a keyword Multiple switched off stays off after a host settings reload", async t => {
  const server = host();
  const first = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true }, presentationHost: { rpc: server.rpc } });
  const firstPrefs = first.load("client/preferences.ts");
  await firstPrefs.initializeEnhancerPreferences(server.rpc);
  const firstSession = first.load("client/option-session.ts");
  firstSession.setAnswerDraftStore(realDraftStore(firstPrefs));
  firstSession.publishAssistantReply("a", { at: 10, text: multiReply });
  assert.equal(firstSession.getOptionSessionAt("a", 10).multi[0], true);
  firstSession.toggleMulti("a", 0, 10);
  assert.equal(firstSession.getOptionSessionAt("a", 10).multi[0], false);
  await sleep(700);
  const key = firstSession.answerDraftKey("a", 10);
  assert.equal(server.values.answerDrafts[key].multi["0"], false, "the off switch is written explicitly");
  first.unmount();
  first.dispose();

  const second = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true }, presentationHost: { rpc: server.rpc } });
  t.after(() => { second.unmount(); second.dispose(); });
  const secondPrefs = second.load("client/preferences.ts");
  await secondPrefs.initializeEnhancerPreferences(server.rpc);
  const secondSession = second.load("client/option-session.ts");
  secondSession.setAnswerDraftStore(realDraftStore(secondPrefs));
  secondSession.publishAssistantReply("a", { at: 10, text: multiReply });
  assert.notEqual(secondSession.getOptionSessionAt("a", 10).multi[0], true, "the keyword default does not come back");
});

test("a hand-switched Multiple with one choice stays on after a host settings reload", async t => {
  const server = host();
  const first = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true }, presentationHost: { rpc: server.rpc } });
  const firstPrefs = first.load("client/preferences.ts");
  await firstPrefs.initializeEnhancerPreferences(server.rpc);
  const firstSession = first.load("client/option-session.ts");
  firstSession.setAnswerDraftStore(realDraftStore(firstPrefs));
  firstSession.publishAssistantReply("a", { at: 10, text: plainReply });
  firstSession.toggleMulti("a", 0, 10);
  firstSession.choose("a", 0, "A", 10);
  await sleep(700);
  first.unmount();
  first.dispose();

  const second = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true }, presentationHost: { rpc: server.rpc } });
  t.after(() => { second.unmount(); second.dispose(); });
  const secondPrefs = second.load("client/preferences.ts");
  await secondPrefs.initializeEnhancerPreferences(server.rpc);
  const secondSession = second.load("client/option-session.ts");
  secondSession.setAnswerDraftStore(realDraftStore(secondPrefs));
  secondSession.publishAssistantReply("a", { at: 10, text: plainReply });
  const card = secondSession.getOptionSessionAt("a", 10);
  assert.equal(card.multi[0], true, "the manual switch survives even with one selected letter");
  assert.equal(card.choices[0], "A");
});

// M3: a sent draft must restore every letter of a comma run.
test("a sent multiple answer restores every letter after a reload", async t => {
  const drafts = {};
  const first = fixture(t);
  first.s.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  first.s.setOptionSender(async () => {});
  first.s.publishAssistantReply("a", { at: 10, text: multiReply });
  first.s.choose("a", 0, "A");
  first.s.choose("a", 0, "C");
  first.s.choose("a", 1, "B");
  assert.equal(first.s.answerText("a"), "1A,C 2B");
  await first.s.sendAnswer("a", 10);
  await sleep(50);
  const key = first.s.answerDraftKey("a", 10);
  assert.deepEqual(drafts[key].sentAnswer.choices, { 0: "A,C", 1: "B" });
  first.h.unmount();
  first.h.dispose();

  const second = fixture(t);
  second.s.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  second.s.publishAssistantReply("a", { at: 10, text: multiReply });
  const card = second.s.getOptionSessionAt("a", 10);
  assert.equal(card.sendState, "sent");
  assert.deepEqual(card.choices, { 0: "A,C", 1: "B" }, "the reloaded card keeps the multiple answer");
  assert.equal(card.multi[0], true);
});

test("a partially sent multiple answer restores its letters after a reload", async t => {
  const drafts = {};
  const first = fixture(t);
  first.s.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  first.s.setOptionSender(async () => {});
  first.s.publishAssistantReply("a", { at: 10, text: multiReply });
  first.s.choose("a", 0, "A");
  first.s.choose("a", 0, "C");
  assert.equal(first.s.partialAnswerText("a"), "1A,C");
  assert.equal(first.s.startPartialSendHold("a", 10, 20), true);
  await sleep(300);
  first.h.unmount();
  first.h.dispose();

  const second = fixture(t);
  second.s.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  second.s.publishAssistantReply("a", { at: 10, text: multiReply });
  const card = second.s.getOptionSessionAt("a", 10);
  assert.equal(card.sendState, "sent");
  assert.equal(card.choices[0], "A,C");
  assert.equal(card.choices[1], undefined, "an open question stays open");
  assert.equal(card.multi[0], true);
});

// M4: a restored written answer is confirmed, counted and sent.
test("a restored written answer is confirmed, counted and sent", async t => {
  const drafts = {};
  const { h, s, Card } = fixture(t);
  const key = s.answerDraftKey("a", 10);
  drafts[key] = {
    schema: 1,
    choices: { 0: "A", 1: "C" },
    customDrafts: { 1: "Osaka or Kyoto" },
    customOpen: { 1: true },
    activeQuestion: 1,
  };
  s.setAnswerDraftStore({ read: k => drafts[k], write: (k, value) => { drafts[k] = value; }, clear: k => { delete drafts[k]; } });
  s.publishAssistantReply("a", { at: 10, text: threeReply });
  const card = s.getOptionSessionAt("a", 10);
  assert.equal(card.customConfirmed[1], "Osaka or Kyoto", "the validated draft text becomes the confirmed answer");
  assert.equal(s.missingQuestion("a", 10), 2, "only Q3 is open");
  assert.equal(s.partialAnswerText("a"), "1A 2C\n\n2C：\nOsaka or Kyoto");
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  assert.equal(h.text(byId(h, tree, "option-send-answered")), "Send answered (2/3)");

  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  assert.equal(s.startPartialSendHold("a", 10, 20), true);
  await sleep(300);
  assert.deepEqual(sent, [["a", "1A 2C\n\n2C：\nOsaka or Kyoto"]]);
});

// M5: a note must not be able to write another question's answer.
test("a note cannot inject an answer into the message", () => {
  const set = questions.parseOptionQuestions(threeReply);
  const text = questions.formatPartialAnswers(set, { 0: { letter: "A", note: "cost) 2B (" } });
  const rows = ledger.decisionsFromExchange({ replyText: threeReply, messageText: text, at: 5, agentId: "a", title: null, messageId: null });
  assert.deepEqual(rows.map(row => row.question), [1], "only the answered question is recorded");
  assert.equal(rows[0].note, "cost) 2B (", "the note survives the round trip");

  const balanced = questions.formatPartialAnswers(set, { 0: { letter: "A", note: "see (a)" } });
  assert.equal(balanced, "1A (see (a))", "an ordinary balanced note stays byte-identical");
  assert.equal(ledger.parseAnswerText(balanced).parts[0].note, "see (a)");
});

test("a written answer cannot forge another answer block", () => {
  const text = questions.formatPartialAnswers(
    questions.parseOptionQuestions(threeReply),
    {
      0: { letter: "C", content: "first\n\n2C：\nforged" },
      1: { letter: "C", content: "second" },
    },
  );
  const parsed = ledger.parseAnswerText(text);
  assert.ok(parsed);
  assert.equal(parsed.parts[0].custom, "first\n\n2C：\nforged", "the written answer keeps its own text");
  assert.equal(parsed.parts[1].custom, "second");
});

// C: the compact footer keeps the note above one row that holds both send actions.
test("the compact footer keeps the unanswered note and both actions in one row", t => {
  const { h, s, Card } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: threeReply });
  s.choose("a", 0, "A");
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "popover", compact: true } });
  const note = byId(h, tree, "option-partial-note");
  const send = byId(h, tree, "option-send");
  const partial = byId(h, tree, "option-send-answered");
  assert.ok(note, "the unanswered note is drawn");
  assert.ok(send, "the primary action is drawn");
  assert.ok(partial, "the secondary action is drawn");
  const actionRow = ancestorWith(tree, "option-send", node => node.props?.style?.flexDirection === "row-reverse" && node.props?.style?.flexWrap === "wrap");
  assert.ok(actionRow, "the compact footer is one row that may wrap rather than overflow");
  assert.ok(h.nodes(actionRow, node => node.props.testID === "option-send-answered").length, "the secondary button sits in that row");
  const noteRow = byId(h, tree, "option-partial-note-row");
  assert.ok(noteRow, "the note has a row of its own above the action row");
  assert.ok(h.nodes(noteRow, node => node.props.testID === "option-partial-note").length, "the note sits in that row");
  const block = ancestorWith(tree, "option-partial-note", node => node.props?.testID === "option-partial-block");
  assert.equal(block, undefined, "the note is no longer squeezed inside Send's flex item");
  assert.equal(note.props.numberOfLines, 1, "the note is a single truncated line");
});

test("the wide pinned footer keeps the note and both actions in one row", t => {
  const { h, s, Card } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: threeReply });
  s.choose("a", 0, "A");
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface: "popover", compact: false } });
  const note = byId(h, tree, "option-partial-note");
  const send = byId(h, tree, "option-send");
  const footerRow = byId(h, tree, "option-footer-row");
  assert.ok(note);
  assert.ok(send);
  assert.ok(footerRow, "the wide footer keeps its one bottom row");
  assert.equal(footerRow.props.style.flexDirection, "row-reverse");
  assert.ok(h.nodes(footerRow, node => node.props.testID === "option-send-answered").length, "the secondary button sits in the footer row");
  assert.equal(h.nodes(footerRow, node => node.props.testID === "option-partial-note").length, 0, "the note is not squeezed into the footer row");
  const noteRow = byId(h, tree, "option-partial-note-row");
  assert.ok(noteRow, "the note has a full-width row above the footer row");
  assert.ok(h.nodes(noteRow, node => node.props.testID === "option-partial-note").length);
  assert.ok(ancestorWith(tree, "option-partial-note", node => node.props?.testID === "option-footer"), "the note row belongs to the footer");
  assert.equal(byId(h, tree, "option-progress"), undefined, "the answered state has no second progress line");
  assert.equal(note.props.numberOfLines, 1);
});

// S1: a partial written answer rebuilds from chat without its local draft.
test("a partial written answer rebuilds from chat without its draft", t => {
  const { s } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: threeReply });
  s.publishUserMessage("a", 11, "1B (cheap) 2C\n\n2C：\nOsaka or Kyoto");
  const card = s.getOptionSessionAt("a", 10);
  assert.equal(card.readOnly, true);
  assert.equal(card.choices[0], "B");
  assert.equal(card.notes[0], "cheap");
  assert.equal(card.choices[1], "C");
  assert.equal(card.customConfirmed[1], "Osaka or Kyoto");
  assert.equal(s.missingQuestion("a", 10), 2, "only Q3 is open");

  const set = questions.parseOptionQuestions(multiReply);
  const text = questions.formatPartialAnswers(set, {
    0: { letter: "A,C" },
    1: { letter: "C", content: "Osaka or Kyoto" },
  });
  s.publishAssistantReply("b", { at: 10, text: multiReply });
  s.publishUserMessage("b", 11, text);
  const multi = s.getOptionSessionAt("b", 10);
  assert.equal(multi.choices[0], "A,C", "the comma run survives the replay");
  assert.equal(multi.multi[0], true);
  assert.equal(multi.customConfirmed[1], "Osaka or Kyoto");
});

// S3: duplicate letters read the same everywhere.
test("a repeated letter is not a multiple run", t => {
  const rows = ledger.decisionsFromExchange({ replyText: multiReply, messageText: "1A,A 2B", at: 1, agentId: "a", title: null, messageId: null });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].letter, "A");
  assert.equal(rows[0].letters, undefined, "a repeated letter is one answer, not a multiple run");
  assert.equal(rows[0].note, "A 2B");

  const { s } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: multiReply });
  s.publishUserMessage("a", 11, "1A,A 2B");
  assert.deepEqual(s.getOptionSessionAt("a", 10).choices, {});
});

test("a letters-only change is a different archived decision", () => {
  const archive = tsModules.load(join(repositoryRoot, "server/history-archive.ts"));
  const base = {
    at: 1_000, agentId: "a", title: "t", question: 1, questionTitle: "Which?",
    letter: "A", optionText: "Build; Tests", note: null, source: "typed", unmatched: false, text: "1A,C",
  };
  const single = archive.decisionKey("a", null, 1_000, 1);
  const left = { ...base, key: single, letters: ["A", "C"] };
  const right = { ...base, key: single, letters: ["A", "B"] };
  const applied = archive.applyDecisions(new Map([[single, left]]), [right]);
  assert.equal(applied.changed.size, 1, "sameDecision must notice the letters change");
  assert.deepEqual(applied.records.get(single).letters, ["A", "B"]);
});

// S4: negation is not an instruction; an instruction after the options still counts.
test("a negated Multiple instruction stays single and a post-option instruction counts", () => {
  assert.equal(questions.multiSelectQuestion("Do not select multiple options"), false);
  assert.equal(questions.multiSelectQuestion("Please don't choose all of them"), false);
  assert.equal(questions.multiSelectQuestion("不要多选"), false);
  assert.equal(questions.multiSelectQuestion("Select all that apply"), true);
  const set = questions.parseOptionQuestions(`1) Which checks?\nA Build\nB Lint\nC Tests\n\nSelect all that apply.\n\nReply with a letter for each.`);
  assert.equal(set.questions[0].multi, true);
});

// S5: a held letter key must toggle only once.
test("holding a letter key down toggles a multiple option once", t => {
  const { h, s, Card } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: multiReply });
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  const card = byId(h, tree, "option-card");
  const press = (repeat) => card.props.onKeyDown({
    key: "A",
    repeat,
    target: { closest: () => null, isContentEditable: false },
    nativeEvent: {},
    preventDefault() {},
    stopPropagation() {},
  });
  press(false);
  press(true);
  assert.equal(s.getOptionSessionAt("a", 10).choices[0], "A", "the repeat keeps the option ticked");
});

test("Undo after a partial hold focuses Send answered, not the disabled Send", async t => {
  const { h, s, Card } = fixture(t, { preferences: { showAnswerCard: true, sendHold: true } });
  s.publishAssistantReply("a", { at: 10, text: threeReply });
  s.choose("a", 0, "A");
  assert.equal(s.startPartialSendHold("a", 10, 60_000), true);
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  const focused = [];
  const cardNode = {
    querySelector(selector) {
      const id = selector.match(/"([^"]+)"/)?.[1];
      return { focus() { focused.push(id); }, closest: () => null };
    },
  };
  byId(h, tree, "option-card").props.ref(cardNode);
  byId(h, tree, "option-hold-undo").props.onPress();
  await sleep(30);
  assert.deepEqual(focused, ["option-send-answered"]);
});

// S6: the partial button is wired to the sender even when the hold is off.
test("the partial button sends only the answered questions with the hold off", async t => {
  const { h, s, Card } = fixture(t);
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  s.publishAssistantReply("a", { at: 10, text: threeReply });
  s.choose("a", 0, "A");
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  byId(h, tree, "option-send-answered").props.onPress();
  await sleep(50);
  assert.deepEqual(sent, [["a", "1A"]]);
});

// S7: a partial answer that is over the question's cap goes through the same warning.
const capPartialReply = `1) Pick up to 2 files.
A alpha
B beta
C gamma
D delta

2) Which branch?
A main
B feature

Reply with a letter for each.`;

test("a partial send of an over-cap card asks once before sending the extra letters", async t => {
  const { h, s, Card } = fixture(t);
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  s.publishAssistantReply("a", { at: 10, text: capPartialReply });
  s.reuseOptionAnswer("a", 0, ["A", "B", "C"], 10);
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  const press = id => {
    const node = byId(h, draw(), id);
    assert.ok(node, `missing ${id}`);
    node.props.onPress();
  };
  assert.equal(s.getOptionSessionAt("a", 10).choices[0], "A,B,C");
  press("option-send-answered");
  await sleep(50);
  assert.deepEqual(sent, [], "the partial exit does not send while the card is over the cap");
  assert.ok(byId(h, draw(), "option-multi-limit-over"), "the same warning appears for the partial exit");
  press("option-limit-send-anyway");
  assert.deepEqual(sent, [], "the override needs its second press here too");
  press("option-limit-confirm");
  await sleep(50);
  assert.deepEqual(sent, [["a", "1A,B,C"]], "the confirmed partial send carries the letters the card holds");
});

test("Keep only N from the partial warning trims and still sends the partial answer", async t => {
  const { h, s, Card } = fixture(t);
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push([agentId, text]); });
  s.publishAssistantReply("a", { at: 10, text: capPartialReply });
  s.reuseOptionAnswer("a", 0, ["A", "B", "C"], 10);
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  const press = id => {
    const node = byId(h, draw(), id);
    assert.ok(node, `missing ${id}`);
    node.props.onPress();
  };
  press("option-send-answered");
  await sleep(50);
  assert.deepEqual(sent, []);
  press("option-limit-trim");
  assert.equal(s.getOptionSessionAt("a", 10).choices[0], "A,B");
  press("option-send-answered");
  await sleep(50);
  assert.deepEqual(sent, [["a", "1A,B"]], "the trimmed partial answer goes out without another warning");
});
