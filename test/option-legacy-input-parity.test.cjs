const assert = require("node:assert/strict");
const test = require("node:test");
const { join, resolve } = require("node:path");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const mainSnapshot = require("./legacy-main-snapshot.json");
const modules = createTsModules();
const ledger = modules.load(join(repositoryRoot, "shared/decision-ledger.ts"));
const answerText = modules.load(join(repositoryRoot, "shared/answer-text.ts"));
const questionSets = modules.load(join(repositoryRoot, "shared/option-questions.ts"));
const history = modules.load(join(repositoryRoot, "client/option-custom-history.ts"));
const optionQuestions = modules.load(join(repositoryRoot, "client/option-questions.ts"));

const replies = {
  plain: `1) Which checks should run before the release?
A Build
B Lint
C Tests

2) Ship now?
A Yes
B No

Reply with a letter for each.`,
  three: `1) Which storage?
A Server
B File

2) Which region?
A Tokyo
B Osaka

3) Ship now?
A Yes
B No

Reply with a letter for each.`,
  mixed: `1) First?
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

Reply: A`,
  eight: `1) Which letter?
A Alpha
B Bravo
C Charlie
D Delta
E Echo
F Foxtrot
G Golf
H Hotel

Reply with a letter.`,
};

test("answers without a multi-letter run keep main's ledger and card result", t => {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  assert.equal(mainSnapshot.length, 38);
  mainSnapshot.forEach((row, index) => {
    const reply = replies[row.card];
    const at = 1000 + index * 10;
    const agent = `p${index}`;
    s.publishAssistantReply(agent, { at, text: reply });
    s.publishUserMessage(agent, at + 1, row.text);
    const session = s.getOptionSessionAt(agent, at);
    const refs = questionSets.parseOptionQuestions(reply).questions.map((question, i) => ({
      identifier: String(question.number ?? i + 1).toUpperCase(),
      letters: question.options.map(option => option.letter),
    }));
    if (row.shape !== undefined) {
      assert.equal(answerText.containsAnswerShape(row.text, refs), row.shape, `${row.text} shape`);
    }
    const rows = ledger.decisionsFromExchange({ replyText: reply, messageText: row.text, at: 1, agentId: "a", title: null, messageId: null });
    const decoded = history.parseCustomAnswerHistory(optionQuestions.parseOptionQuestions(reply), row.text);
    const head = {
      ledger: rows.map(item => ({ q: item.question, letter: item.letter, letters: item.letters ?? null, note: item.note })),
      choices: session ? session.choices : null,
      notes: session ? session.notes : null,
      custom: session ? session.customConfirmed : null,
      readOnly: session ? session.readOnly : null,
      history: decoded,
    };
    if (row.text === "1A, C 2B") {
      assert.deepEqual(head.ledger, [
        { q: 1, letter: "A", letters: ["A", "C"], note: null },
        { q: 2, letter: "B", letters: null, note: null },
      ], row.text);
      assert.deepEqual(head.choices, { 0: "A,C", 1: "B" }, row.text);
      assert.deepEqual(head.notes, {}, row.text);
      assert.deepEqual(head.custom, {}, row.text);
      assert.equal(head.readOnly, true, row.text);
      assert.equal(session.multi[0], true, row.text);
      return;
    }
    assert.deepEqual(head.ledger, row.ledger, row.text);
    // A comma before the next question number is one answer on main's card and two here,
    // matching the ledger main already recorded.
    if (row.text === "1A, 2B" || row.text === "1A,2B") {
      assert.deepEqual(head.choices, { 0: "A", 1: "B" }, row.text);
      assert.deepEqual(head.notes, row.notes, row.text);
      assert.deepEqual(head.custom, row.custom, row.text);
      assert.equal(head.readOnly, row.readOnly, row.text);
      assert.deepEqual(head.history, row.history, row.text);
      return;
    }
    // A partial written answer is new. Main left the card blank; the ledger rows stay
    // the same. The card state is locked here, not skipped.
    if (row.text === "1B (cheap) 2C\n\n2C：\nOsaka or Kyoto") {
      assert.deepEqual(head.choices, { 0: "B", 1: "C" }, row.text);
      assert.deepEqual(head.notes, { 0: "cheap" }, row.text);
      assert.deepEqual(head.custom, { 1: "Osaka or Kyoto" }, row.text);
      assert.equal(head.readOnly, true, row.text);
      assert.ok(head.history, row.text);
      return;
    }
    if (row.text === "1B 2E\n\n2E：\ntext") {
      assert.deepEqual(head.choices, { 0: "B", 1: "E" }, row.text);
      assert.deepEqual(head.notes, {}, row.text);
      assert.deepEqual(head.custom, { 1: "text" }, row.text);
      assert.equal(head.readOnly, true, row.text);
      assert.ok(head.history, row.text);
      return;
    }
    // A parenthetical note is now part of the token, so the card restores the letter and
    // the note where main left the card blank. The ledger rows are unchanged. This is the
    // round-14 review's second Must; `eight` keeps main's blank card because `2B` names no
    // question there.
    const noteRow = row.card === "plain" ? {
      "1A (keep (old) plan)": { choices: { 0: "A" }, notes: { 0: "keep (old) plan" } },
      "1A (C:\\temp\\) 2B": { choices: { 0: "A", 1: "B" }, notes: { 0: "C:\\temp\\" } },
      "1A (see C:\\temp) 2B": { choices: { 0: "A", 1: "B" }, notes: { 0: "see C:\\temp" } },
    }[row.text] : undefined;
    if (noteRow) {
      assert.deepEqual(head.ledger, row.ledger, row.text);
      assert.deepEqual(head.choices, noteRow.choices, row.text);
      assert.deepEqual(head.notes, noteRow.notes, row.text);
      assert.deepEqual(head.custom, {}, row.text);
      assert.equal(head.readOnly, true, row.text);
      assert.equal(head.history, null, row.text);
      return;
    }
    assert.deepEqual(head.choices, row.choices, row.text);
    assert.deepEqual(head.notes, row.notes, row.text);
    assert.deepEqual(head.custom, row.custom, row.text);
    assert.equal(head.readOnly, row.readOnly, row.text);
    assert.deepEqual(head.history, row.history, row.text);
  });
});
