const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const questions = tsModules.load(join(repositoryRoot, "shared/option-questions.ts"));
const ledger = tsModules.load(join(repositoryRoot, "shared/decision-ledger.ts"));
const week = tsModules.load(join(repositoryRoot, "shared/decision-week.ts"));

// Q1 asks for several checks; Q2 stays a single answer.
const reply = `1) Which checks should run before the release? Select all that apply.
A Build
B Lint
C Tests

2) Ship now?
A Yes
B No

Reply with a letter for each.`;
// The same card without any multiple wording: Multiple has to be switched on by hand.
const plain = `1) Which checks should run before the release?
A Build
B Lint
C Tests

2) Ship now?
A Yes
B No

Reply with a letter for each.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const tick = () => new Promise(setImmediate);

function cardFixture(t, text = reply, platform = "web") {
  const h = createToolHarness(platform, { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text });
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
  return { h, s, draw };
}

test("question wording decides the default, the switch covers the rest", () => {
  const multi = questions.parseOptionQuestions(reply);
  assert.equal(multi.questions[0].multi, true, "select all that apply");
  assert.equal(multi.questions[1].multi, false, "a plain question stays single");
  for (const wording of ["可多选：今晚做哪些检查？", "複数選択してください: どの検査?", "Choose all of the files to keep."]) {
    const set = questions.parseOptionQuestions(`1) ${wording}\nA One\nB Two\n\nReply with a letter for each.`);
    assert.equal(set?.questions[0]?.multi, true, wording);
  }
  assert.equal(questions.multiSelectQuestion("Which plan?"), false);
  assert.equal(questions.multiSelectQuestion("All of these look fine?"), false, "a bare all is not a multiple question");
});

test("the card starts multi, ticks several options and never advances", t => {
  const { h, s, draw } = cardFixture(t);
  let tree = draw();
  const toggle = byId(h, tree, "option-multi-toggle");
  assert.ok(toggle);
  assert.equal(toggle.props.accessibilityRole, "checkbox");
  assert.equal(toggle.props.accessibilityState.checked, true);
  assert.match(h.text(toggle), /Multiple/);
  assert.equal(byId(h, tree, "option-row-A").props.accessibilityRole, "checkbox");
  assert.equal(byId(h, tree, "option-row-A").props.accessibilityState.checked, false);
  assert.equal(byId(h, tree, "option-row-A").props.accessibilityState.selected, undefined);

  byId(h, tree, "option-row-A").props.onPress();
  tree = draw();
  assert.equal(s.getOptionSession("a").choices[0], "A");
  assert.equal(byId(h, tree, "option-row-A").props.accessibilityState.checked, true);
  assert.equal(h.text(byId(h, tree, "option-check-A")), "☑");
  assert.equal(h.text(byId(h, tree, "option-check-B")), "☐");
  assert.equal(s.getOptionSession("a").activeQuestion, 0, "ticking does not move to the next question");

  byId(h, tree, "option-row-C").props.onPress();
  tree = draw();
  assert.equal(s.getOptionSession("a").choices[0], "A,C", "letters stay in option order");

  byId(h, tree, "option-row-A").props.onPress();
  assert.equal(s.getOptionSession("a").choices[0], "C", "a second press unticks");

  byId(h, tree, "option-row-B").props.onPress();
  assert.equal(s.getOptionSession("a").choices[0], "B,C");
  assert.equal(s.getOptionSession("a").activeQuestion, 0);
});

test("the keyboard toggles letters in a multiple question and does not jump", t => {
  const { h, s, draw } = cardFixture(t, reply);
  const tree = draw();
  const press = key => byId(h, tree, "option-card").props.onKeyDown({
    key,
    target: { closest: () => null, isContentEditable: false },
    nativeEvent: {},
    preventDefault() {},
    stopPropagation() {},
  });
  press("A"); press("C");
  assert.equal(s.getOptionSession("a").choices[0], "A,C");
  assert.equal(s.getOptionSession("a").activeQuestion, 0);
  press("a");
  assert.equal(s.getOptionSession("a").choices[0], "C");
});

test("the Multiple switch flips a plain question and keeps the first letter when turned off", t => {
  const { h, s, draw } = cardFixture(t, plain);
  let tree = draw();
  assert.equal(byId(h, tree, "option-multi-toggle").props.accessibilityState.checked, false);
  assert.equal(byId(h, tree, "option-row-A").props.accessibilityRole, "button");
  byId(h, tree, "option-multi-toggle").props.onPress();
  tree = draw();
  assert.equal(byId(h, tree, "option-multi-toggle").props.accessibilityState.checked, true);
  assert.equal(byId(h, tree, "option-row-A").props.accessibilityRole, "checkbox");
  byId(h, tree, "option-row-A").props.onPress();
  byId(h, tree, "option-row-C").props.onPress();
  assert.equal(s.getOptionSession("a").choices[0], "A,C");
  byId(h, draw(), "option-multi-toggle").props.onPress();
  assert.equal(s.getOptionSession("a").multi[0], false, "the off switch is stored explicitly so a reload cannot turn it back on");
  assert.equal(s.getOptionSession("a").choices[0], "A", "turning Multiple off keeps one valid answer");
});

test("a multiple answer sends as 1A,C and a single answer stays 2B", t => {
  const { s } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 0, "C");
  s.choose("a", 1, "B");
  assert.equal(s.answerText("a"), "1A,C 2B");
  assert.equal(s.answerIndex("a"), "1A,C 2B");
  assert.equal(s.missingQuestion("a"), null);
  assert.equal(s.partialAnswerText("a"), "1A,C 2B", "a full card formats through the same path");
});

test("choices survive a reload and old single-letter drafts still read", t => {
  const { h, s } = cardFixture(t);
  const store = {};
  s.setAnswerDraftStore({
    read: key => store[key],
    write: (key, draft) => { store[key] = draft; },
    clear: key => { delete store[key]; },
  });
  store[s.answerDraftKey("b", 20)] = { schema: 1, choices: { 0: "A,C" }, customDrafts: {}, customOpen: {}, activeQuestion: 0, multi: { 0: true } };
  s.publishAssistantReply("b", { at: 20, text: plain });
  const restored = s.getOptionSession("b");
  assert.equal(restored.choices[0], "A,C", "the comma run is stored and read back");
  assert.equal(restored.multi[0], true, "the switch comes back too");

  store[s.answerDraftKey("c", 30)] = { schema: 1, choices: { 0: "B" }, customDrafts: {}, customOpen: {}, activeQuestion: 0 };
  s.publishAssistantReply("c", { at: 30, text: plain });
  const legacy = s.getOptionSession("c");
  assert.equal(legacy.choices[0], "B", "a draft from before Multiple is still one answer");
  assert.equal(legacy.multi[0], undefined);
});

test("a typed 1A,C answer rebuilds the card with the switch on", t => {
  const { s } = cardFixture(t, plain);
  s.publishUserMessage("a", 11, "1A,C 2B");
  const answered = s.getOptionSession("a", 10);
  assert.equal(answered.readOnly, true);
  assert.equal(answered.choices[0], "A,C");
  assert.equal(answered.multi[0], true);
  assert.equal(answered.choices[1], "B");
});

test("the ledger keeps every chosen letter and joins the chosen texts", () => {
  const rows = ledger.decisionsFromExchange({ replyText: reply, messageText: "1A,C 2B", at: 1_000, agentId: "a", title: "t", messageId: null });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].letters, ["A", "C"]);
  assert.equal(rows[0].letter, "A", "the first letter stays for old readers");
  assert.equal(rows[0].optionText, "Build; Tests");
  assert.equal(ledger.decisionAnswerLabel(rows[0]), "1A,C");
  assert.equal(ledger.decisionLetterLabel(rows[0]), "A, C");
  assert.equal(rows[1].letters, undefined);
  assert.equal(rows[1].optionText, "No");

  const spaced = ledger.decisionsFromExchange({ replyText: reply, messageText: "1A, C 2B", at: 1_000, agentId: "a", title: "t", messageId: null });
  assert.deepEqual(spaced[0].letters, ["A", "C"], "a space after the comma reads the same");

  const copy = ledger.formatDecisionCopy(rows[0], "2026-12-03", "10:00", "Release talk", {
    chose: (letter, text) => `chose ${letter}: ${text}`,
    unmatched: answer => `answered ${answer}`,
    note: note => `added: ${note}`,
  });
  assert.match(copy, /chose A, C: Build; Tests/);
});

test("the week list and both exports show the multiple answer", () => {
  const decision = {
    at: Date.UTC(2026, 11, 3, 3, 0), agentId: "a", title: "Release talk", question: 1,
    questionTitle: "Which checks?", letter: "A", letters: ["A", "C"], optionText: "Build; Tests",
    note: null, source: "card", unmatched: false, text: "1A,C",
  };
  const group = { agentId: "a", title: "Release talk", decisions: [decision] };
  const days = [{ day: "2026-12-03", heading: "Thu", conversations: [group], decisions: [decision] }];
  const words = {
    chose: (letter, text) => `chose ${letter}: ${text}`,
    unmatched: answer => `answered ${answer}`,
    note: note => `added: ${note}`,
  };
  const markdown = week.formatWeekMarkdown({ title: "Week of Dec 1", untitled: "Untitled", days }, words);
  assert.match(markdown, /chose A, C: Build; Tests/);
  const csv = week.formatWeekCsv({ days, untitled: "Untitled" });
  assert.match(csv, /"A, C"/, "the comma joins one quoted field, not a new column");
});

test("the decision card in \"What I said\" shows both letters", t => {
  const h = createToolHarness("ios", { width: 390, agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const DecisionCard = h.load("client/components/my-messages-decision-card.tsx").DecisionCard;
  const decision = {
    at: 1_000, agentId: "a", title: "Release talk", question: 1,
    questionTitle: "Which checks?", letter: "A", letters: ["A", "C"], optionText: "Build; Tests",
    note: null, source: "card", unmatched: false, text: "1A,C",
  };
  const t9 = (key, params) => key === "myMessages.decisions.choice"
    ? `You chose ${params.letter}: ${params.text}`
    : key === "myMessages.decisions.copyChoice" ? `chose ${params.letter}: ${params.text}` : key;
  const tree = h.draw({
    type: DecisionCard,
    props: { decision, day: "2026-12-03", time: "10:00", tokens: h.tokens, t: t9, compact: false, onCopy: () => {}, untitled: "Untitled" },
  });
  assert.equal(h.text(byId(h, tree, "my-messages-decision-choice")), "You chose A, C: Build; Tests");
});

test("unticking the last letter blocks a late draft from painting it back", t => {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  let ready = false;
  const stored = { schema: 1, choices: { 0: "C", 1: "A" }, customDrafts: {}, customOpen: {}, activeQuestion: 0, multi: { 0: true } };
  s.setAnswerDraftStore({
    read: () => { if (!ready) throw new Error("not ready"); return stored; },
    write: () => {},
    clear: () => {},
  });
  t.after(() => s.setAnswerDraftStore(null));
  s.publishAssistantReply("a", { at: 10, text: plain });
  s.toggleMulti("a", 0, 10);
  s.choose("a", 0, "A", 10);
  s.choose("a", 0, "A", 10);
  assert.equal(s.getOptionSessionAt("a", 10).choices[0], undefined);
  ready = true;
  s.publishAssistantReply("a", { at: 11, text: "later" });
  const card = s.getOptionSessionAt("a", 10);
  assert.equal(card.choices[0], undefined, "a late draft must not paint the cleared letter back");
  assert.equal(card.choices[1], "A", "an untouched question is still restored");
  assert.equal(card.readOnly, false);
});

test("the last-time hint names every letter of a multiple answer", async t => {
  const h = createToolHarness("ios", {
    width: 390,
    locale: "en",
    agents: { a: { status: "idle", cwd: "/work/project" } },
    preferences: { showAnswerCard: true, showLastDecision: true },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const card = h.load("client/option-session.ts");
  const last = h.load("client/last-decision.ts");
  last.resetLastDecisionCache();
  last.setLastDecisionReader(async () => ({
    matches: [{
      questionIndex: 0,
      at: new Date(2026, 10, 20, 10, 0).getTime(),
      agentId: "talk-before",
      title: "Release talk",
      letter: "A",
      letters: ["A", "C"],
      optionText: "Build; Tests",
      questionText: "Which checks?",
      options: [{ letter: "A", text: "Build" }, { letter: "B", text: "Lint" }, { letter: "C", text: "Tests" }],
      note: null,
    }],
  }));
  t.after(() => last.setLastDecisionReader(null));
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  card.publishAssistantReply("a", { at: 10, text: reply });
  h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } }, "card");
  await tick(); await tick(); await tick();
  const tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } }, "card");
  assert.equal(h.text(byId(h, tree, "option-last-time")), "Last time (Nov 20, “Release talk”): A, C — Build; Tests");
});
