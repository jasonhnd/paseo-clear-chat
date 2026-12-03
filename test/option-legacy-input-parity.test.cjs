const assert = require("node:assert/strict");
const test = require("node:test");
const { join, resolve } = require("node:path");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const mainSnapshot = require("./legacy-main-snapshot.json");
const modules = createTsModules();
const ledger = modules.load(join(repositoryRoot, "shared/decision-ledger.ts"));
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
};

/** The task's `字母,字母` shape, including `A, Cost` where the next word starts with a letter. */
function multiSyntax(text) {
  return /[A-H]\s*,\s*[A-H]/i.test(text);
}

test("answers without a multi-letter run keep main's ledger and card result", t => {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  assert.equal(mainSnapshot.length, 29);
  mainSnapshot.forEach((row, index) => {
    if (multiSyntax(row.text)) return;
    const reply = replies[row.card];
    const at = 1000 + index * 10;
    const agent = `p${index}`;
    s.publishAssistantReply(agent, { at, text: reply });
    s.publishUserMessage(agent, at + 1, row.text);
    const session = s.getOptionSessionAt(agent, at);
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
    // A partial written answer is new. Main left the card blank; the ledger rows stay the same.
    if (row.history === null && head.history && String(row.text).includes("：")) {
      return;
    }
    assert.deepEqual(head.choices, row.choices, row.text);
    assert.deepEqual(head.notes, row.notes, row.text);
    assert.deepEqual(head.custom, row.custom, row.text);
    assert.equal(head.readOnly, row.readOnly, row.text);
    assert.deepEqual(head.history, row.history, row.text);
  });
});
