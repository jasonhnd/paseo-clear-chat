const assert = require("node:assert/strict");
const test = require("node:test");
const { join, resolve } = require("node:path");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const modules = createTsModules();
const ledger = modules.load(join(repositoryRoot, "shared/decision-ledger.ts"));
const answer = modules.load(join(repositoryRoot, "shared/answer-text.ts"));
const questions = modules.load(join(repositoryRoot, "shared/option-questions.ts"));
const history = modules.load(join(repositoryRoot, "client/option-custom-history.ts"));

const plain = `1) Which checks should run before the release?
A Build
B Lint
C Tests

2) Ship now?
A Yes
B No

Reply with a letter for each.`;

const three = `1) Which storage?
A Server
B File

2) Which region?
A Tokyo
B Osaka

3) Ship now?
A Yes
B No

Reply with a letter for each.`;

const mixed = `1) First?
A One
B Two

2) Second?
A One
B Two
C Three
D Four

3) Third?
A One
B Two

Reply: A`;

const eight = `1) Which letter?
A Alpha
B Bravo
C Charlie
D Delta
E Echo
F Foxtrot
G Golf
H Hotel

Reply with a letter.`;

const replies = { plain, three, mixed, eight };

/** One row of the answer-text grammar. `ledger` is [question, letter, letters|null, note]. */
const rows = [
  { n: 1, card: "plain", text: "1A", ledger: [[1, "A", null, null]], choices: { 0: "A" } },
  { n: 2, card: "plain", text: "1A 2B", ledger: [[1, "A", null, null], [2, "B", null, null]], choices: { 0: "A", 1: "B" } },
  { n: 3, card: "plain", text: "1a 2b", ledger: [[1, "A", null, null], [2, "B", null, null]], choices: { 0: "A", 1: "B" } },
  { n: 4, card: "plain", text: "1A\n2B", ledger: [[1, "A", null, null], [2, "B", null, null]], choices: { 0: "A", 1: "B" } },
  { n: 5, card: "plain", text: "1A\r\n2B", ledger: [[1, "A", null, null], [2, "B", null, null]], choices: { 0: "A", 1: "B" } },
  { n: 6, card: "plain", text: "1A\t2B", ledger: [[1, "A", null, null], [2, "B", null, null]], choices: { 0: "A", 1: "B" } },
  { n: 7, card: "plain", text: "1A\u30002B", ledger: [[1, "A", null, null], [2, "B", null, null]], choices: { 0: "A", 1: "B" } },
  { n: 8, card: "plain", text: "1A, 2B", ledger: [[1, "A", null, null], [2, "B", null, null]], choices: { 0: "A", 1: "B" } },
  { n: 9, card: "plain", text: "1A,2B", ledger: [[1, "A", null, null], [2, "B", null, null]], choices: { 0: "A", 1: "B" } },
  { n: 10, card: "plain", text: "1A, Cost matters", ledger: [[1, "A", null, "Cost matters"]], choices: {} },
  { n: 11, card: "plain", text: "1A,Cs", ledger: [[1, "A", null, "Cs"]], choices: {} },
  { n: 12, card: "plain", text: "1A, B is better", ledger: [[1, "A", null, "B is better"]], choices: {} },
  { n: 13, card: "plain", text: "1A, C is better", ledger: [[1, "A", null, "C is better"]], choices: {} },
  { n: 14, card: "plain", text: "1A, D and E", ledger: [[1, "A", null, "D and E"]], choices: {} },
  { n: 15, card: "plain", text: "1A, B 是更好的选择", ledger: [[1, "A", null, "B 是更好的选择"]], choices: {} },
  { n: 16, card: "plain", text: "1A, C 2B", ledger: [[1, "A", ["A", "C"], null], [2, "B", null, null]], choices: { 0: "A,C", 1: "B" }, multiOn: [0] },
  { n: 17, card: "plain", text: "1A,C", ledger: [[1, "A", ["A", "C"], null]], choices: { 0: "A,C" }, multiOn: [0] },
  { n: 18, card: "plain", text: "1A, C", ledger: [[1, "A", ["A", "C"], null]], choices: { 0: "A,C" }, multiOn: [0] },
  { n: 19, card: "plain", text: "1A,C 2B", ledger: [[1, "A", ["A", "C"], null], [2, "B", null, null]], choices: { 0: "A,C", 1: "B" }, multiOn: [0] },
  { n: 20, card: "plain", text: "1A,  C", ledger: [[1, "A", null, "C"]], choices: {} },
  { n: 21, card: "plain", text: "1A,C.", ledger: [[1, "A", null, "C."]], choices: {} },
  { n: 22, card: "plain", text: "1A，C", ledger: [[1, "A", null, "C"]], choices: {} },
  { n: 23, card: "plain", text: "1A,A", ledger: [[1, "A", null, "A"]], choices: {} },
  // A note no longer blocks the card: the same token reader consumes it and keeps the note.
  { n: 24, card: "plain", text: "1A (C:\\temp\\) 2B", ledger: [[1, "A", null, "C:\\temp\\"], [2, "B", null, null]], choices: { 0: "A", 1: "B" }, notes: { 0: "C:\\temp\\" } },
  { n: 25, card: "plain", text: "1A (see C:\\temp) 2B", ledger: [[1, "A", null, "see C:\\temp"], [2, "B", null, null]], choices: { 0: "A", 1: "B" }, notes: { 0: "see C:\\temp" } },
  { n: 26, card: "plain", text: "1A (keep (old) plan)", ledger: [[1, "A", null, "keep (old) plan"]], choices: { 0: "A" }, notes: { 0: "keep (old) plan" } },
  { n: 27, card: "plain", text: "1A!", ledger: [[1, "A", null, null]], choices: {} },
  { n: 28, card: "plain", text: "1A！", ledger: [[1, "A", null, null]], choices: {} },
  { n: 29, card: "plain", text: "1A。2B。", ledger: [[1, "A", null, null], [2, "B", null, null]], choices: {} },
  { n: 30, card: "plain", text: "1A-2B", ledger: [[1, "A", null, null], [2, "B", null, null]], choices: {} },
  { n: 31, card: "plain", text: "1A2B", ledger: [[1, "A", null, null], [2, "B", null, null]], choices: {} },
  { n: 32, card: "plain", text: "hello", ledger: [], choices: {} },
  { n: 33, card: "plain", text: "1A 2B and keep it simple", ledger: [[1, "A", null, null], [2, "B", null, "and keep it simple"]], choices: {} },
  { n: 34, card: "plain", text: "1 I think", ledger: [], choices: {} },
  { n: 35, card: "plain", text: "1A,C,E", ledger: [[1, "A", null, "C,E"]], choices: {} },
  { n: 36, card: "plain", text: "1A, E", ledger: [[1, "A", null, "E"]], choices: {} },
  { n: 37, card: "plain", text: "1A, B", ledger: [[1, "A", ["A", "B"], null]], choices: { 0: "A,B" }, multiOn: [0] },
  { n: 38, card: "plain", text: "1A, B ", ledger: [[1, "A", ["A", "B"], null]], choices: { 0: "A,B" }, multiOn: [0] },
  { n: 39, card: "plain", text: "1a,c", ledger: [[1, "A", ["A", "C"], null]], choices: { 0: "A,C" }, multiOn: [0] },
  { n: 40, card: "plain", text: "1A,C\n2B", ledger: [[1, "A", ["A", "C"], null], [2, "B", null, null]], choices: { 0: "A,C", 1: "B" }, multiOn: [0] },
  { n: 41, card: "plain", text: "2B", ledger: [[2, "B", null, null]], choices: { 1: "B" } },
  { n: 42, card: "three", text: "1A 3B", ledger: [[1, "A", null, null], [3, "B", null, null]], choices: { 0: "A", 2: "B" } },
  { n: 43, card: "three", text: "1B (cheap) 2C\n\n2C：\nOsaka or Kyoto", ledger: [[1, "B", null, "cheap"], [2, "C", null, null]], choices: { 0: "B", 1: "C" }, notes: { 0: "cheap" }, custom: { 1: "Osaka or Kyoto" } },
  { n: 44, card: "mixed", text: "1B 2E\n\n2E：\ntext", ledger: [[1, "B", null, null], [2, "E", null, null]], choices: { 0: "B", 1: "E" }, custom: { 1: "text" } },
  { n: 45, card: "mixed", text: "1B 2E 3A\n\n2E：\ntext\n\nA3I：\nextra", ledger: [[1, "B", null, null], [2, "E", null, null], [3, "A", null, null]], choices: {}, history: null },
  { n: 46, card: "plain", text: "1A,B,C", ledger: [[1, "A", ["A", "B", "C"], null]], choices: { 0: "A,B,C" }, multiOn: [0] },
  { n: 47, card: "mixed", text: "2A,C", ledger: [[2, "A", ["A", "C"], null]], choices: { 1: "A,C" }, multiOn: [1] },
  { n: 48, card: "mixed", text: "2A, E", ledger: [[2, "A", null, "E"]], choices: {} },
  { n: 49, card: "plain", text: "1A,C,", ledger: [[1, "A", null, "C,"]], choices: {} },
  { n: 50, card: "plain", text: "hello 1A", ledger: [], choices: {} },
  { n: 51, card: "plain", text: "1A (see (a)) 2B", ledger: [[1, "A", null, "see (a)"], [2, "B", null, null]], choices: { 0: "A", 1: "B" }, notes: { 0: "see (a)" } },
  { n: 52, card: "eight", text: "1H", ledger: [[1, "H", null, null]], choices: { 0: "H" } },
  { n: 53, card: "eight", text: "1A\u30002H", ledger: [[1, "A", null, null], [2, "H", null, null]], choices: {} },
  { n: 54, card: "eight", text: "1A (C:\\temp\\) 2B", ledger: [[1, "A", null, "C:\\temp\\"], [2, "B", null, null]], choices: {} },
  { n: 55, card: "plain", text: "1A?", ledger: [[1, "A", null, null]], choices: {} },
  { n: 56, card: "plain", text: "1A\n2B\nplease keep it simple", ledger: [[1, "A", null, null], [2, "B", null, "please keep it simple"]], choices: {} },
  { n: 57, card: "three", text: "1A\u30002B", ledger: [[1, "A", null, null], [2, "B", null, null]], choices: { 0: "A", 1: "B" } },
  { n: 58, card: "plain", text: "1A, C\n2B", ledger: [[1, "A", ["A", "C"], null], [2, "B", null, null]], choices: { 0: "A,C", 1: "B" }, multiOn: [0] },
  { n: 59, card: "plain", text: "1A,C\t2B", ledger: [[1, "A", ["A", "C"], null], [2, "B", null, null]], choices: { 0: "A,C", 1: "B" }, multiOn: [0] },
  { n: 60, card: "plain", text: "a", ledger: [[0, "A", null, null]], choices: {} },
  { n: 61, card: "plain", text: "1A, B\n是更好的选择", ledger: [[1, "A", null, "B\n是更好的选择"]], choices: {} },
  { n: 62, card: "mixed", text: "2A,C 1B", ledger: [[2, "A", ["A", "C"], null], [1, "B", null, null]], choices: { 1: "A,C", 0: "B" }, multiOn: [1] },
  { n: 63, card: "plain", text: "1A,C (cheap) 2B", ledger: [[1, "A", ["A", "C"], "cheap"], [2, "B", null, null]], choices: { 0: "A,C", 1: "B" }, notes: { 0: "cheap" }, multiOn: [0] },
  { n: 64, card: "plain", text: "1A,C ２Ｂ", ledger: [[1, "A", ["A", "C"], null], [2, "B", null, null]], choices: { 0: "A,C", 1: "B" }, multiOn: [0] },
  { n: 65, card: "plain", text: "１Ａ,C", ledger: [[1, "A", ["A", "C"], null]], choices: { 0: "A,C" }, multiOn: [0] },
  { n: 66, card: "plain", text: "１Ａ ２Ｂ", ledger: [[1, "A", null, null], [2, "B", null, null]], choices: { 0: "A", 1: "B" } },
  // A multiple run needs its question number: a bare `Ａ,Ｃ` is not an answer on main
  // and must not lock a one-question card here.
  { n: 67, card: "eight", text: "Ａ,Ｃ", ledger: [], choices: {} },
  // A nonbreaking space is not one of the ledger's separators, so the folded restore must
  // not split there while the ledger keeps Q1 with the rest as its note.
  { n: 68, card: "plain", text: "１Ａ\u00A0２Ｂ", ledger: [[1, "A", null, "２Ｂ"]], choices: {} },
  // Leftover text after a run is prose: the card stays unselected, as it did on main.
  { n: 69, card: "plain", text: "1A,C 2B hello", ledger: [[1, "A", ["A", "C"], null], [2, "B", null, "hello"]], choices: {} },
];

function ledgerOf(reply, text) {
  return ledger.decisionsFromExchange({ replyText: reply, messageText: text, at: 1, agentId: "a", title: null, messageId: null })
    .map(row => [row.question, row.letter, row.letters ?? null, row.note]);
}

test("the answer-text grammar table covers ledger, card and the multiple switch", t => {
  assert.ok(rows.length >= 60, `table has ${rows.length} rows`);
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  rows.forEach((row, index) => {
    const reply = replies[row.card];
    const at = 3000 + index * 10;
    const agent = `g${index}`;
    const label = `row ${row.n} ${JSON.stringify(row.text)}`;
    s.publishAssistantReply(agent, { at, text: reply });
    s.publishUserMessage(agent, at + 1, row.text);
    const session = s.getOptionSessionAt(agent, at);
    assert.deepEqual(ledgerOf(reply, row.text), row.ledger, label);
    assert.deepEqual(session.choices, row.choices, label);
    assert.deepEqual(session.notes, row.notes ?? {}, label);
    assert.deepEqual(session.customConfirmed, row.custom ?? {}, label);
    assert.equal(session.readOnly, true, label);
    const multiOn = new Set(row.multiOn ?? []);
    for (let i = 0; i < session.set.questions.length; i += 1) {
      assert.equal(session.multi[i] === true, multiOn.has(i), `${label} multi ${i}`);
    }
    if (row.history !== undefined) {
      const decoded = history.parseCustomAnswerHistory(questions.parseOptionQuestions(reply), row.text);
      assert.equal(decoded, row.history, label);
    }
  });
});

test("a partial send keeps the written body and a note cannot invent another answer", () => {
  const set = questions.parseOptionQuestions(three);
  const note = "cost) 2B (";
  const noted = questions.formatPartialAnswers(set, { 0: { letter: "A", note } });
  assert.deepEqual(ledgerOf(three, noted), [[1, "A", null, note]]);
  const body = "  keep  \r\n";
  const written = questions.formatPartialAnswers(set, { 0: { letter: "C", content: body } });
  assert.ok(written.includes(body), written);
  assert.equal(history.parseCustomAnswerHistory(set, written)[0].content, body);
  assert.deepEqual(ledgerOf(three, written).map(row => row[0]), [1]);
  const marked = "x\n\nA3I：\nextra";
  const escaped = questions.formatPartialAnswers(set, { 0: { letter: "C", content: marked } });
  assert.equal(history.parseCustomAnswerHistory(set, escaped)[0].content, marked);
  const slashed = "x\n\n2C\\：\nkeep";
  const slashWire = questions.formatPartialAnswers(set, { 0: { letter: "C", content: slashed } });
  assert.equal(history.parseCustomAnswerHistory(set, slashWire)[0].content, slashed);
  assert.equal(ledger.parseAnswerText(slashWire).parts[0].custom, slashed);
});

test("an option list through H replays a partial written answer as I", () => {
  const set = questions.parseOptionQuestions(eight);
  const wire = questions.formatPartialAnswers(set, { 0: { letter: "I", content: "text" } });
  assert.match(wire, /^1I\n\n1I：\ntext$/);
  const decoded = history.parseCustomAnswerHistory(set, wire);
  assert.equal(decoded[0].letter, "I");
  assert.equal(decoded[0].content, "text");
  assert.deepEqual(ledgerOf(eight, wire), [[1, "I", null, null]]);
});

test("single mode sends the first letter and an echo does not paint an unsent choice", t => {
  const drafts = {};
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  s.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  const singleKey = s.answerDraftKey("single", 10);
  drafts[singleKey] = { schema: 1, choices: { 0: "A,C" }, customDrafts: {}, customOpen: {}, activeQuestion: 0, multi: { 0: false } };
  s.publishAssistantReply("single", { at: 10, text: plain });
  const single = s.getOptionSessionAt("single", 10);
  assert.equal(single.choices[0], "A");
  assert.notEqual(single.multi[0], true);
  assert.equal(s.partialAnswerText("single", 10), "1A");

  const echoKey = s.answerDraftKey("echo", 20);
  drafts[echoKey] = {
    schema: 1,
    choices: { 0: "A", 1: "C" },
    customDrafts: { 1: "   " },
    customOpen: { 1: true },
    activeQuestion: 0,
    interruptedSend: true,
    pendingSendText: "1A",
    pendingSendPhase: "sending",
    pendingSendChoices: { 0: "A", 1: "C" },
  };
  s.publishAssistantReply("echo", { at: 20, text: three });
  const pending = s.getOptionSessionAt("echo", 20);
  assert.equal(pending.choices[1], undefined);
  assert.deepEqual(pending.sentChoices, { 0: "A" });
  s.publishUserMessage("echo", 21, "1A");
  const settled = s.getOptionSessionAt("echo", 20);
  assert.equal(settled.readOnly, true);
  assert.equal(settled.choices[0], "A");
  assert.equal(settled.choices[1], undefined);
  assert.equal(settled.answeredText, "1A");
});

test("a comma run is an answer shape only when the tokenizer restores the whole message", () => {
  const offered = [
    { identifier: "1", letters: ["A", "B", "C"] },
    { identifier: "2", letters: ["A", "B"] },
  ];
  assert.equal(answer.containsAnswerShape("1A,C hello"), false);
  assert.equal(answer.containsAnswerShape("1A,C ２Ｂ"), false, "a prefix run is not a shape until the whole message restores");
  assert.equal(answer.containsAnswerShape("1A,C ２Ｂ", offered), true);
  assert.equal(answer.containsAnswerShape("use 1A for now"), true);
  assert.equal(answer.containsAnswerShape("1A,C 2B hello", offered), false, "trailing prose keeps a run out of the answer branch");
  assert.equal(answer.containsAnswerShape("1A,C 2B", offered), true);
  assert.equal(answer.containsAnswerShape("1A, Cost matters", offered), true, "main's prose-with-a-note read stays");
  assert.deepEqual(answer.matchCardChoices("1A,C ２Ｂ", offered), { 0: "A,C", 1: "B" });
  assert.deepEqual(answer.matchCardChoices("１Ａ,C", offered), { 0: "A,C" });
  assert.deepEqual(answer.matchCardChoices("１Ａ ２Ｂ", offered), { 0: "A", 1: "B" });
});

test("a comma before a non-offered letter keeps main's answer shape", () => {
  // Main's second check reads the later `2B`; the new run rule must not suppress it
  // just because the comma prose after the first letter is not a valid multiple answer.
  const offered = [
    { identifier: "1", letters: ["A", "B", "C"] },
    { identifier: "2", letters: ["A", "B"] },
  ];
  const one = [{ identifier: "1", letters: ["A", "B", "C"] }];
  for (const [text, refs, expected] of [
    ["1A, D 2B", offered, true],
    ["1A, D 2B hello", offered, true],
    ["1A, D 2B (note)", offered, true],
    ["1A, D", offered, true],
    ["1A, D 2B", one, true],
    ["1A, D 2B", [{ identifier: "1", letters: ["A", "B", "C", "D"] }, { identifier: "2", letters: ["A", "B"] }], true],
  ]) {
    assert.equal(answer.containsAnswerShape(text, refs), expected, text);
  }
});

test("a run inside a word or a note is not an answer shape", () => {
  const offered = [{ identifier: "1", letters: ["A", "B", "C"] }];
  // No token boundary before the digit, and the offered letter check keeps a note
  // from turning into a run.
  assert.equal(answer.containsAnswerShape("Q1A,C", offered), false);
  assert.equal(answer.containsAnswerShape("(1A,C)", offered), false);
});

test("a comma run with trailing prose leaves a saved draft resumable", t => {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const drafts = {};
  drafts[s.answerDraftKey("d", 10)] = { schema: 1, choices: { 0: "A" }, customDrafts: {}, customOpen: {}, activeQuestion: 0 };
  s.setAnswerDraftStore({ read: key => drafts[key], write: (_key, value) => { drafts[_key] = value; }, clear: _key => { delete drafts[_key]; } });
  t.after(() => s.setAnswerDraftStore(null));
  s.publishAssistantReply("d", { at: 10, text: plain });
  s.publishUserMessage("d", 11, "1A,C 2B hello");
  const card = s.getOptionSessionAt("d", 10);
  assert.equal(card.readOnly, true);
  assert.equal(card.followupStatus, "waiting", "the saved draft keeps the card resumable");
  assert.equal(card.choices[0], "A", "the saved draft survives the prose instead of being erased");
});
