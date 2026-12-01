const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const ledger = tsModules.load(join(repositoryRoot, "shared/decision-ledger.ts"));

const TWO_QUESTIONS = [
  "Here is the plan.",
  "",
  "**1）Which plan?**",
  "A. Basic",
  "B. Pro",
  "",
  "**2）Which date?**",
  "A. Monday",
  "B. Tuesday",
  "",
  "Reply with 1A 2B.",
].join("\n");

const ONE_QUESTION = [
  "**1）Which plan?**",
  "A. Basic",
  "B. Pro",
  "Reply with 1A, or 1C for your own.",
].join("\n");

function exchange(replyText, messageText, extra = {}) {
  return ledger.decisionsFromExchange({
    replyText,
    messageText,
    at: Date.UTC(2026, 11, 1, 3, 30),
    agentId: "agent-a",
    title: "Plan talk",
    messageId: "msg-1",
    ...extra,
  });
}

const EIGHT_OPTIONS = [
  "**1）Which plan?**",
  "A. One",
  "B. Two",
  "C. Three",
  "D. Four",
  "E. Five",
  "F. Six",
  "G. Seven",
  "H. Eight",
  "",
  "Reply with 1A, or 1I for your own.",
].join("\n");

/**
 * What counts as answering the card, one row per case: the card, the person's message, and the
 * answers it must produce (question number + letter), or none at all.
 */
const ANSWER_TABLE = [
  { card: "two", text: "1A 2B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1 A 2 B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1. A 2. B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1）A 2）B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1) A 2) B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1、A 2、B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1-A 2-B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1：A 2：B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1：A", answers: [[1, "A"]] },
  { card: "two", text: "1 ) A", answers: [[1, "A"]] },
  { card: "two", text: "1A2B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1A-2B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1a 2b", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1A, 2B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1A。2B。", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1A and keep it simple", answers: [[1, "A"]] },
  { card: "two", text: "1A 2B and keep it simple", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1A 另外……", answers: [[1, "A"]] },
  { card: "two", text: "1-A 2-B please", answers: [[1, "A"], [2, "B"]] },
  { card: "one", text: "a", answers: [[1, "A"]] },
  { card: "one", text: "A.", answers: [[1, "A"]] },
  { card: "one", text: "a bit about it", answers: [] },
  { card: "one", text: "a (careful)", answers: [] },
  { card: "two", text: "a", answers: [] },
  { card: "two", text: "a 2B", answers: [] },
  { card: "eight", text: "1 I think we should wait", answers: [] },
  { card: "eight", text: "1 i am not sure yet", answers: [] },
  { card: "eight", text: "i", answers: [] },
  { card: "eight", text: "I", answers: [] },
  { card: "two", text: "1 Z", answers: [] },
  { card: "two", text: "1H", answers: [[1, "H"]] },
  { card: "two", text: "1H (because budget)", answers: [[1, "H"]] },
  { card: "eight", text: "1I\n\n1I：\nmy own plan", answers: [[1, "I"]] },
  { card: "eight", text: "1I", answers: [[1, "I"]] },
  { card: "eight", text: "1 C", answers: [[1, "C"]] },
  { card: "one", text: "1.5 kg", answers: [] },
  { card: "one", text: "2026 plans", answers: [] },
  { card: "two", text: "1A 1B", answers: [[1, "A"]] },
  { card: "two", text: "1A 3B", answers: [[1, "A"], [3, "B"]] },
  { card: "two", text: "looks good", answers: [] },
  { card: "two", text: "", answers: [] },
];

const CARDS = { one: ONE_QUESTION, two: TWO_QUESTIONS, eight: EIGHT_OPTIONS };

test("the answer grammar reads the table of accepted and rejected messages", () => {
  for (const row of ANSWER_TABLE) {
    const decisions = exchange(CARDS[row.card], row.text);
    assert.deepEqual(
      decisions.map(decision => [decision.question, decision.letter]),
      row.answers,
      `${JSON.stringify(row.text)} on the ${row.card} card`,
    );
  }
});

test("a message in the card's own layout maps every letter to its question", () => {
  const decisions = exchange(TWO_QUESTIONS, "1A 2B");
  assert.equal(decisions.length, 2);
  assert.deepEqual(decisions.map(decision => [
    decision.question, decision.questionTitle, decision.letter, decision.optionText, decision.source, decision.unmatched,
  ]), [
    [1, "Which plan?", "A", "Basic", "card", false],
    [2, "Which date?", "B", "Tuesday", "card", false],
  ]);
  assert.equal(decisions[0].agentId, "agent-a");
  assert.equal(decisions[0].title, "Plan talk");
  assert.equal(decisions[0].messageId, "msg-1");
  assert.equal(decisions[0].text, "1A 2B");
});

test("typed answers count in the shapes people type, and their own words are kept", () => {
  const lower = exchange(TWO_QUESTIONS, "1a 2b");
  assert.deepEqual(lower.map(decision => [decision.question, decision.letter, decision.source]), [
    [1, "A", "typed"],
    [2, "B", "typed"],
  ]);

  const bare = exchange(ONE_QUESTION, "a");
  assert.deepEqual(bare.map(decision => [decision.question, decision.letter, decision.optionText]), [[1, "A", "Basic"]]);

  const withProse = exchange(ONE_QUESTION, "1A and keep the old one for now");
  assert.equal(withProse.length, 1);
  assert.equal(withProse[0].note, "and keep the old one for now");
  assert.equal(withProse[0].source, "typed");
});

test("a bare letter inside a sentence is ordinary chat, not an answer", () => {
  assert.deepEqual(exchange(ONE_QUESTION, "a bit about the plan"), []);
  assert.deepEqual(exchange(ONE_QUESTION, "looks good to me"), []);
  assert.deepEqual(ledger.parseAnswerText("a bit"), null);
});

test("a bold question line is the title even after a numbered list in the body", () => {
  const reply = [
    "**1）Pick a plan**",
    "1. Check the budget first",
    "A. Basic",
    "B. Pro",
    "Reply with 1A.",
  ].join("\n");
  const decisions = exchange(reply, "1A");
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].questionTitle, "Pick a plan");
});

test("an answer that names no question on the card is kept unmatched, with its own words", () => {
  const decisions = exchange(TWO_QUESTIONS, "3C");
  assert.deepEqual(decisions.map(decision => [
    decision.question, decision.letter, decision.questionTitle, decision.optionText, decision.unmatched, decision.text,
  ]), [[3, "C", null, null, true, "3C"]]);
});

test("a letter the question does not offer stays unmatched and names the question", () => {
  const decisions = exchange(TWO_QUESTIONS, "1H");
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].unmatched, true);
  assert.equal(decisions[0].question, 1);
  assert.equal(decisions[0].questionTitle, "Which plan?");
  assert.equal(decisions[0].optionText, null);
});

test("a bare letter with more than one question is not a decision", () => {
  assert.deepEqual(exchange(TWO_QUESTIONS, "a"), []);
});

test("an answer-shaped message with no card before it is not a decision", () => {
  assert.deepEqual(exchange(null, "1A 2B"), []);
  assert.deepEqual(exchange("just chatting about the plan", "1A 2B"), []);
});

test("a custom answer keeps the person's own text and is read as the card's layout", () => {
  const decisions = exchange(ONE_QUESTION, "1C\n\n1C：\nmy own plan");
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].letter, "C");
  assert.equal(decisions[0].optionText, "my own plan");
  assert.equal(decisions[0].source, "card");
  assert.equal(decisions[0].unmatched, false);
});

test("a note in parentheses stays with its own answer", () => {
  const decisions = exchange(TWO_QUESTIONS, "1A (careful) 2B");
  assert.deepEqual(decisions.map(decision => [decision.letter, decision.note]), [["A", "careful"], ["B", null]]);
});

test("a card answer with eight options keeps the custom 'write my own' answer", () => {
  const reply = [
    "**1）Which plan?**",
    "A. One",
    "B. Two",
    "C. Three",
    "D. Four",
    "E. Five",
    "F. Six",
    "G. Seven",
    "H. Eight",
    "",
    "Reply with 1A, or 1I for your own.",
  ].join("\n");
  // The exact message the card's "write my own" layout sends.
  const decisions = exchange(reply, "1I\n\n1I：\nmy own plan");
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].letter, "I");
  assert.equal(decisions[0].optionText, "my own plan");
  assert.equal(decisions[0].source, "card");
  assert.equal(decisions[0].unmatched, false);
});

test("an unmatched answer keeps the words in its brackets, and the copy carries them", () => {
  const decisions = exchange(TWO_QUESTIONS, "1H (because budget)");
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].unmatched, true);
  assert.equal(decisions[0].note, "because budget");
  const copy = ledger.formatDecisionCopy(decisions[0], "2026-12-01", "12:30", "Plan talk", {
    chose: (letter, text) => `chose ${letter}: ${text}`,
    unmatched: answer => `answered ${answer} (question not matched)`,
    note: note => `added: ${note}`,
  });
  assert.equal(copy, "2026-12-01 12:30 〈Plan talk〉 answered 1H (question not matched) added: because budget");
});

test("words typed after several answers belong to the last one only", () => {
  const decisions = exchange(TWO_QUESTIONS, "1A 2B and keep it simple");
  assert.deepEqual(decisions.map(decision => [decision.letter, decision.note]), [["A", null], ["B", "and keep it simple"]]);
});

test("answers on separate lines and after a colon are all read", () => {
  assert.deepEqual(ledger.parseAnswerText("1A\n2B"), {
    parts: [
      { number: 1, letter: "A", spaced: false, note: null, custom: null },
      { number: 2, letter: "B", spaced: false, note: null, custom: null },
    ],
    prose: null,
  });
  const lines = exchange(TWO_QUESTIONS, "1A\n2B\nplease keep it simple");
  assert.deepEqual(lines.map(decision => [decision.letter, decision.note]), [["A", null], ["B", "please keep it simple"]]);
  const colon = exchange(TWO_QUESTIONS, "1A: 2B");
  assert.deepEqual(colon.map(decision => [decision.question, decision.letter]), [[1, "A"], [2, "B"]]);
  const afterLine = exchange(ONE_QUESTION, "1A\nand one more thing");
  assert.equal(afterLine.length, 1);
  assert.equal(afterLine[0].note, "and one more thing");
});

test("a note with brackets of its own keeps the whole note", () => {
  const decisions = exchange(ONE_QUESTION, "1A (keep (old) plan)");
  assert.equal(decisions[0].note, "keep (old) plan");
});

test("the copy text names the day, the conversation, the question and the choice", () => {
  const decisions = exchange(TWO_QUESTIONS, "1A 2B");
  const copy = ledger.formatDecisionCopy(decisions[0], "2026-12-01", "12:30", "Plan talk", {
    chose: (letter, text) => `选了 ${letter}：${text}`,
    unmatched: answer => `回了 ${answer}（题目没对上）`,
    note: note => `补充：${note}`,
  });
  assert.equal(copy, "2026-12-01 12:30 〈Plan talk〉 Which plan? 选了 A：Basic");
  const unmatched = ledger.formatDecisionCopy(
    exchange(TWO_QUESTIONS, "3C")[0], "2026-12-01", "12:30", "Plan talk",
    {
      chose: (letter, text) => `选了 ${letter}：${text}`,
      unmatched: answer => `回了 ${answer}（题目没对上）`,
      note: note => `补充：${note}`,
    },
  );
  assert.equal(unmatched, "2026-12-01 12:30 〈Plan talk〉 回了 3C（题目没对上）");
});

test("the copy text carries the person's added words", () => {
  const decisions = exchange(ONE_QUESTION, "1A and keep it simple");
  const copy = ledger.formatDecisionCopy(decisions[0], "2026-12-01", "12:30", "Plan talk", {
    chose: (letter, text) => `chose ${letter}: ${text}`,
    unmatched: answer => `answered ${answer} (question not matched)`,
    note: note => `added: ${note}`,
  });
  assert.equal(copy, "2026-12-01 12:30 〈Plan talk〉 Which plan? chose A: Basic added: and keep it simple");
});

test("the previous day key crosses a month and a year", () => {
  const { previousDayKey } = tsModules.load(join(repositoryRoot, "shared/local-day.ts"));
  assert.equal(previousDayKey("2026-12-01"), "2026-11-30");
  assert.equal(previousDayKey("2026-01-01"), "2025-12-31");
  assert.equal(previousDayKey("not a day"), "not a day");
});

test("a letter the card does not offer and a spaced one are ordinary prose", () => {
  // `I` is only an answer when the card really has that slot: a plain sentence that starts
  // with `1 I` is not one.
  assert.deepEqual(exchange(TWO_QUESTIONS, "1 I think we should wait"), []);
  assert.deepEqual(exchange(TWO_QUESTIONS, "1 i am not sure yet"), []);
  assert.deepEqual(exchange(ONE_QUESTION, "i"), []);
  assert.deepEqual(exchange(TWO_QUESTIONS, "1 Z"), []);
  // The same letters without the space, or with the card's own layout, still count.
  const compact = exchange(ONE_QUESTION, "1A");
  assert.equal(compact.length, 1);
  assert.equal(compact[0].letter, "A");
  assert.equal(compact[0].unmatched, false);
});
