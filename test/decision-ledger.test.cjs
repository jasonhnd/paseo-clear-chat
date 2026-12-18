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
 * Rule v2, one row per real message: the card, the person's text, the answers it must produce
 * (question number + letter; 0 means a bare letter that named no question), and the words that
 * must stay as the last answer's note.
 */
const ANSWER_TABLE = [
  // Rule 1: every separator people type between the number and the letter.
  { card: "two", text: "1A 2B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1 A 2 B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1. A 2. B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1）A 2）B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1) A 2) B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1、A 2、B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1-A 2-B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1：A 2：B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1，A 2，B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1,A 2,B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1;A 2;B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1；A", answers: [[1, "A"]] },
  { card: "two", text: "1：A", answers: [[1, "A"]] },
  { card: "two", text: "1 ) A", answers: [[1, "A"]] },
  { card: "two", text: "1A2B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1A-2B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1a 2b", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1A, 2B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1A。2B。", answers: [[1, "A"], [2, "B"]] },
  // Rule 2: any punctuation may close an answer.
  { card: "two", text: "1A!", answers: [[1, "A"]] },
  { card: "two", text: "1A！", answers: [[1, "A"]] },
  { card: "two", text: "1A?", answers: [[1, "A"]] },
  { card: "two", text: "1A？", answers: [[1, "A"]] },
  { card: "two", text: "1A…", answers: [[1, "A"]] },
  { card: "two", text: "1A！2B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1A！ 2B", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1A 2B！", answers: [[1, "A"], [2, "B"]] },
  { card: "two", text: "1A（预算有限）", answers: [[1, "A"]], note: "预算有限" },
  { card: "two", text: "1A（保留旧方案）", answers: [[1, "A"]], note: "保留旧方案" },
  { card: "two", text: "1A 2B（补充）", answers: [[1, "A"], [2, "B"]], note: "补充" },
  // Rule 3: the words after the last answer belong to the last question.
  { card: "two", text: "1A and keep it simple", answers: [[1, "A"]], note: "and keep it simple" },
  { card: "two", text: "1A 2B and keep it simple", answers: [[1, "A"], [2, "B"]], note: "and keep it simple" },
  { card: "two", text: "1A 另外……", answers: [[1, "A"]], note: "另外……" },
  { card: "two", text: "1-A 2-B please", answers: [[1, "A"], [2, "B"]], note: "please" },
  { card: "two", text: "1A吧", answers: [[1, "A"]], note: "吧" },
  { card: "two", text: "1A 2B吧", answers: [[1, "A"], [2, "B"]], note: "吧" },
  { card: "two", text: "1A 的话我就不去了", answers: [[1, "A"]], note: "的话我就不去了" },
  // Rule 2's exception: an English sentence starting with a number and a letter.
  { card: "eight", text: "1 I think we should wait", answers: [] },
  { card: "eight", text: "1 i am not sure yet", answers: [] },
  { card: "eight", text: "1 a lot better", answers: [] },
  // Rule 4: a letter the card does not offer.
  { card: "two", text: "1 Z", answers: [] },
  { card: "two", text: "1H", answers: [[1, "H"]] },
  { card: "two", text: "1H (because budget)", answers: [[1, "H"]], note: "because budget" },
  { card: "eight", text: "1I\n\n1I：\nmy own plan", answers: [[1, "I"]] },
  { card: "eight", text: "1I", answers: [[1, "I"]] },
  { card: "eight", text: "1 C", answers: [[1, "C"]] },
  // Rule 5: a bare letter, and only when the whole message is that letter.
  { card: "one", text: "a", answers: [[1, "A"]] },
  { card: "one", text: "A.", answers: [[1, "A"]] },
  { card: "one", text: "a!", answers: [[1, "A"]] },
  { card: "one", text: "a?", answers: [[1, "A"]] },
  { card: "one", text: "a bit about it", answers: [] },
  { card: "one", text: "a bit. Actually no.", answers: [] },
  { card: "one", text: "a lot. Go ahead.", answers: [] },
  { card: "one", text: "a, because it's better.", answers: [] },
  { card: "one", text: "a b.", answers: [] },
  { card: "one", text: "a (careful)", answers: [] },
  { card: "two", text: "a", answers: [[0, "A"]] },
  { card: "two", text: "a 2B", answers: [] },
  { card: "eight", text: "i", answers: [] },
  { card: "eight", text: "I", answers: [] },
  // Rule 6: a lead-in choice that several questions could answer is not recorded.
  { card: "two", text: "选 A", answers: [] },
  { card: "two", text: "就 B 吧", answers: [] },
  // Things that look like answers and are not.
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
    if ("note" in row) {
      assert.equal(decisions.at(-1)?.note ?? null, row.note, `note of ${JSON.stringify(row.text)}`);
    }
  }
});

test("a bare letter on a card with several questions is kept, not guessed", () => {
  const decisions = exchange(TWO_QUESTIONS, "a");
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].unmatched, true);
  assert.equal(decisions[0].ambiguousQuestions, 2);
  assert.equal(decisions[0].question, 0);
  assert.equal(decisions[0].letter, "A");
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

test("an answer with no card in reach is kept unmatched, and a bare letter is not", () => {
  const none = exchange(null, "1A 2B");
  assert.deepEqual(none.map(decision => [decision.question, decision.letter, decision.unmatched]),
    [[1, "A", true], [2, "B", true]]);
  const plain = exchange("just chatting about the plan", "1A 2B");
  assert.deepEqual(plain.map(decision => [decision.question, decision.letter, decision.unmatched]),
    [[1, "A", true], [2, "B", true]]);
  assert.deepEqual(exchange(null, "a"), [], "a bare letter without a card is chat");
});

test("an answer looks back through a few replies for its card", () => {
  const at = { at: 1, agentId: "a", title: "t", messageId: "m" };
  const oneBack = ledger.decisionsFromExchange({ ...at, replyTexts: ["just a note", TWO_QUESTIONS], messageText: "1A" });
  assert.deepEqual(oneBack.map(decision => [decision.question, decision.letter, decision.unmatched]), [[1, "A", false]]);

  const threeBack = ledger.decisionsFromExchange({ ...at, replyTexts: ["d", "c", "b", TWO_QUESTIONS], messageText: "1A" });
  assert.deepEqual(threeBack.map(decision => [decision.question, decision.letter, decision.unmatched]), [[1, "A", false]]);

  const fourBack = ledger.decisionsFromExchange({ ...at, replyTexts: ["e", "d", "c", "b", TWO_QUESTIONS], messageText: "1A" });
  assert.deepEqual(fourBack.map(decision => [decision.question, decision.unmatched]), [[1, true]]);

  const bare = ledger.decisionsFromExchange({ ...at, replyTexts: ["e", "d", "c", "b", TWO_QUESTIONS], messageText: "a" });
  assert.deepEqual(bare, []);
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
    bare: false,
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

test("a closing mark before a note keeps the note clean and the next answer", () => {
  const rows = exchange(TWO_QUESTIONS, "1A！（预算有限）2B");
  assert.deepEqual(rows.map(decision => [decision.question, decision.letter, decision.note]),
    [[1, "A", "预算有限"], [2, "B", null]]);
  for (const text of ["1A!（预算有限）", "1A？（预算有限）", "1A…（补充）", "1A。（补充）"]) {
    const one = exchange(TWO_QUESTIONS, text);
    assert.equal(one.length, 1, text);
    assert.deepEqual([one[0].question, one[0].letter, one[0].note],
      [1, "A", text.includes("补充") ? "补充" : "预算有限"], text);
  }
});

test("a bare letter belongs to the only question that offers it", () => {
  const mixed = [
    "**1）Which plan?**",
    "A. Basic",
    "B. Pro",
    "**2）Which date?**",
    "B. Monday",
    "C. Tuesday",
    "",
    "Reply with 1A 2B.",
  ].join("\n");
  const onlyFirst = exchange(mixed, "a");
  assert.deepEqual(onlyFirst.map(decision => [decision.question, decision.letter, decision.unmatched, decision.optionText]),
    [[1, "A", false, "Basic"]]);

  const both = exchange(mixed, "b");
  assert.deepEqual(both.map(decision => [decision.question, decision.letter, decision.unmatched, decision.ambiguousQuestions ?? null]),
    [[0, "B", true, 2]]);
});

const MIXED_QUESTIONS = [
  "**1）Which plan?**",
  "A. Basic",
  "B. Pro",
  "**2）Which date?**",
  "B. Monday",
  "C. Tuesday",
  "",
  "Reply with 1A 2B.",
].join("\n");

// A hint on its own line after a blank line: the last option keeps its own text alone.
const CLEAN_ONE_QUESTION = [
  "**1）Which plan?**",
  "A. Basic",
  "B. Pro",
  "",
  "Reply with a letter.",
].join("\n");

test("a short lead-in naming one option is a typed decision", () => {
  for (const text of ["选 B", "就 B 吧", "我选 B", "用 B", "要 B", "选B", "选 B。"]) {
    const decisions = exchange(CLEAN_ONE_QUESTION, text);
    assert.deepEqual(
      decisions.map(decision => [
        decision.question, decision.questionTitle, decision.letter, decision.optionText, decision.source, decision.unmatched,
      ]),
      [[1, "Which plan?", "B", "Pro", "typed", false]],
      text,
    );
    assert.equal(decisions[0].note, null, text);
    assert.equal(decisions[0].text, text);
  }
});

test("a short lead-in with extra words or a question mark is ordinary chat", () => {
  for (const text of [
    "选 A 还是 B？", "选 A？", "选A?", "选 A 因为便宜", "选 A 方案", "我觉得选 A", "选 A、B", "选 A 或 B", "选 A 吧，谢谢",
    "我选 A 了，就这样", "还是选 A", "我选 A 是对的", "选项 A 是什么", "A 吧", "选 Z",
  ]) {
    assert.deepEqual(exchange(CLEAN_ONE_QUESTION, text), [], text);
  }
});

test("lead-in choices in English and Japanese are read on a single card", () => {
  for (const text of ["choose B", "I pick B", "go with B", "choose option B", "B にします", "Bで", "B でお願いします"]) {
    assert.deepEqual(
      exchange(CLEAN_ONE_QUESTION, text).map(decision => [decision.question, decision.letter, decision.optionText, decision.source]),
      [[1, "B", "Pro", "typed"]],
      text,
    );
  }
  for (const text of ["choose A or B", "use A for now", "pick A and B", "I pick A. But maybe B", "B にします？", "A で B", "B にしますが"]) {
    assert.deepEqual(exchange(CLEAN_ONE_QUESTION, text), [], text);
  }
});

test("a short lead-in on a several-question card that cannot be told apart is not recorded", () => {
  for (const text of ["选 A", "就 B 吧", "choose A", "A にします"]) {
    assert.deepEqual(exchange(TWO_QUESTIONS, text), [], text);
  }
  // The same letter typed alone still leaves the unmatched record that names the ambiguity.
  const bare = exchange(TWO_QUESTIONS, "a");
  assert.deepEqual(bare.map(decision => [decision.question, decision.letter, decision.unmatched, decision.ambiguousQuestions ?? null]),
    [[0, "A", true, 2]]);

  // One question offers the letter: the lead-in answers that one; both offering it is not read.
  assert.deepEqual(
    exchange(MIXED_QUESTIONS, "选 A").map(decision => [
      decision.question, decision.questionTitle, decision.letter, decision.optionText, decision.source, decision.unmatched,
    ]),
    [[1, "Which plan?", "A", "Basic", "typed", false]],
  );
  assert.deepEqual(exchange(MIXED_QUESTIONS, "选 B"), [], "both questions offer B");
});

test("a short lead-in with no card in reach is ordinary chat", () => {
  assert.deepEqual(exchange(null, "选 A"), []);
  assert.deepEqual(exchange("just chatting", "选 A"), []);
  assert.deepEqual(exchange(null, "选 B"), []);
  assert.deepEqual(exchange("just chatting", "choose B"), []);
});

test("parseAnswerText reads a lead-in as a bare answer part", () => {
  assert.deepEqual(ledger.parseAnswerText("选 A"), {
    parts: [{ number: null, letter: "A", spaced: false, note: null, custom: null, leadIn: true }],
    prose: null,
    bare: true,
  });
  assert.equal(ledger.parseAnswerText("I pick B").parts[0].letter, "B");
});
