const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const recall = tsModules.load(join(repositoryRoot, "shared/decision-recall.ts"));
const serverRecall = tsModules.load(join(repositoryRoot, "server/decision-recall.ts"));

const NOW = Date.UTC(2026, 11, 1, 9, 0);
const DAY = 24 * 60 * 60 * 1000;

function question(text, options) {
  return { text, options: options.map((value, index) => ({ letter: "ABCDEFGH"[index], text: value })) };
}

function row(overrides = {}) {
  const cardQuestion = overrides.cardQuestion ?? question("Which plan?", ["Basic", "Pro", "Team", "Enterprise"]);
  return {
    at: NOW - DAY,
    agentId: "talk-a",
    project: "/work/project",
    title: "Plan talk",
    letter: "B",
    optionText: "Pro",
    note: null,
    unmatched: false,
    cardQuestion,
    ...overrides,
  };
}

function query(overrides = {}) {
  return {
    project: "/work/project",
    agentId: "talk-now",
    at: NOW,
    question: question("Which plan?", ["Basic", "Pro", "Team", "Enterprise"]),
    ...overrides,
  };
}

test("question matching ignores numbering, case, width, whitespace and punctuation", () => {
  assert.equal(
    recall.normalizeRecallText("1) Which  PLAN？"),
    recall.normalizeRecallText("２、which plan"),
  );
  assert.equal(
    recall.normalizeRecallText("A1：Deploy where?"),
    recall.normalizeRecallText("deploy where"),
  );
  assert.notEqual(recall.normalizeRecallText("Deploy where?"), recall.normalizeRecallText("Deploy when?"));
  assert.equal(recall.isSameQuestion(
    question("1) Which PLAN?", ["Basic", "Pro"]),
    question("which plan", ["basic", "PRO"]),
  ), true);
});

test("option sets must share at least half of the larger set", () => {
  // 2 of 4: exactly half, matches.
  assert.equal(recall.isSameQuestion(
    question("Pick a plan", ["Basic", "Pro", "Team", "Enterprise"]),
    question("pick a plan", ["Basic", "Pro", "Hobby", "Startup"]),
  ), true);
  // 1 of 4: below half, no match.
  assert.equal(recall.isSameQuestion(
    question("Pick a plan", ["Basic", "Pro", "Team", "Enterprise"]),
    question("pick a plan", ["Basic", "Hobby", "Startup", "Free"]),
  ), false);
  // 2 of 6: half of the larger set is 3, no match even though every earlier option repeats.
  assert.equal(recall.isSameQuestion(
    question("Ship now?", ["Yes", "No"]),
    question("ship now", ["Yes", "No", "Later", "Never", "Ask", "Cancel"]),
  ), false);
  // A one-option side is never a card question.
  assert.equal(recall.isSameQuestion(question("Ship?", ["Yes"]), question("ship", ["Yes", "No"])), false);
});

test("a different project never matches, and a record without a project never matches", () => {
  const rows = [row()];
  assert.equal(recall.findPreviousDecision(rows, query({ project: "/work/other" }), { now: NOW }), null);
  assert.equal(recall.findPreviousDecision([row({ project: null })], query(), { now: NOW }), null);
  assert.equal(recall.findPreviousDecision([row({ project: undefined })], query(), { now: NOW }), null);
  assert.ok(recall.findPreviousDecision(rows, query(), { now: NOW }));
});

test("answers older than 90 days do not match, and the boundary day still does", () => {
  const boundary = row({ at: NOW - 90 * DAY });
  assert.ok(recall.findPreviousDecision([boundary], query(), { now: NOW }));
  const older = row({ at: NOW - 90 * DAY - 1 });
  assert.equal(recall.findPreviousDecision([older], query(), { now: NOW }), null);
  // A future record is not "last time" either.
  assert.equal(recall.findPreviousDecision([row({ at: NOW + 1 })], query(), { now: NOW }), null);
});

test("the most recent earlier answer wins", () => {
  const older = row({ at: NOW - 10 * DAY, letter: "A", optionText: "Basic" });
  const newer = row({ at: NOW - 2 * DAY, letter: "C", optionText: "Team" });
  const found = recall.findPreviousDecision([older, newer], query(), { now: NOW });
  assert.equal(found, newer);
});

test("an answer to this same reply is never presented as last time", () => {
  const own = row({ at: NOW, agentId: "talk-now" });
  assert.equal(recall.findPreviousDecision([own], query(), { now: NOW }), null);
  const newer = row({ at: NOW + 5_000, agentId: "talk-now" });
  assert.equal(recall.findPreviousDecision([newer], query(), { now: NOW }), null);
  // A different conversation at the same instant is a genuine earlier answer.
  const elsewhere = row({ at: NOW, agentId: "talk-other" });
  assert.ok(recall.findPreviousDecision([elsewhere], query({ at: NOW + 1 }), { now: NOW }));
});

test("an older answer in this same conversation still matches", () => {
  const earlier = row({ at: NOW - 5 * DAY, agentId: "talk-now" });
  assert.ok(recall.findPreviousDecision([earlier], query(), { now: NOW }));
});

test("unmatched records and records without the card question never match", () => {
  assert.equal(recall.findPreviousDecision([row({ unmatched: true })], query(), { now: NOW }), null);
  assert.equal(recall.findPreviousDecision([row({ cardQuestion: null })], query(), { now: NOW }), null);
  assert.equal(recall.findPreviousDecision([row({ optionText: null })], query(), { now: NOW }), null);
});

test("a different choice is compared by option text, not by letter", () => {
  assert.equal(recall.choiceDiffersFromLast("Pro", "Pro"), false);
  assert.equal(recall.choiceDiffersFromLast("Pro", " pro. "), false);
  assert.equal(recall.choiceDiffersFromLast("ＰＲＯ", "pro"), false);
  assert.equal(recall.choiceDiffersFromLast("Pro", "Basic"), true);
  // Same letter, different text: still a different answer.
  assert.equal(recall.choiceDiffersFromLast("Pro", "Premier"), true);
  assert.equal(recall.choiceDiffersFromLast("Pro", ""), false);
});

function fakeArchive(rows, options = {}) {
  let reads = 0;
  let revision = options.revision ?? 1;
  return {
    get decisionRevision() { return revision; },
    bump() { revision += 1; },
    get reads() { return reads; },
    async readDecisions() {
      reads += 1;
      if (options.fail) throw new Error("unreadable");
      return { decisions: rows, cacheError: options.cacheError === true };
    },
  };
}

test("the daemon builds a per-project index and re-reads only after the ledger changes", async () => {
  const archive = fakeArchive([row()]);
  const handle = serverRecall.createDecisionRecall({ archive, now: () => NOW });
  const input = {
    project: "/work/project",
    agentId: "talk-now",
    at: NOW,
    questions: [question("Which plan?", ["Basic", "Pro", "Team", "Enterprise"])],
  };
  const first = await handle(input);
  assert.equal(first.matches.length, 1);
  assert.equal(first.matches[0].questionIndex, 0);
  assert.equal(first.matches[0].letter, "B");
  assert.equal(first.matches[0].optionText, "Pro");
  assert.deepEqual(first.matches[0].options.map(option => option.text), ["Basic", "Pro", "Team", "Enterprise"]);
  assert.equal(archive.reads, 1);
  await handle(input);
  assert.equal(archive.reads, 1, "a second card open reuses the cached index");
  archive.bump();
  await handle(input);
  assert.equal(archive.reads, 2, "a decision write invalidates the index");
});

test("a card with several questions is answered in one call and keyed by index", async () => {
  const archive = fakeArchive([
    row(),
    row({
      at: NOW - 3 * DAY,
      letter: "A",
      optionText: "Monday",
      cardQuestion: question("Which date?", ["Monday", "Tuesday"]),
    }),
  ]);
  const handle = serverRecall.createDecisionRecall({ archive, now: () => NOW });
  const result = await handle({
    project: "/work/project",
    agentId: "talk-now",
    at: NOW,
    questions: [
      question("Which plan?", ["Basic", "Pro"]),
      question("Which date?", ["Monday", "Tuesday"]),
      question("Which colour?", ["Red", "Blue"]),
    ],
  });
  assert.equal(archive.reads, 1);
  assert.deepEqual(result.matches.map(match => match.questionIndex), [0, 1]);
});

test("a failed ledger read is retried on the next card open", async () => {
  let reads = 0;
  const archive = {
    decisionRevision: 1,
    async readDecisions() {
      reads += 1;
      if (reads === 1) throw new Error("temporary");
      return { decisions: [row()], cacheError: false };
    },
  };
  const handle = serverRecall.createDecisionRecall({ archive, now: () => NOW, log: () => {} });
  const input = {
    project: "/work/project",
    agentId: "talk-now",
    at: NOW,
    questions: [question("Which plan?", ["Basic", "Pro", "Team", "Enterprise"])],
  };
  const first = await handle(input);
  assert.deepEqual(first.matches, []);
  const second = await handle(input);
  assert.equal(second.matches.length, 1, "a failed read is not cached");
  assert.equal(reads, 2);
});

test("an unreadable ledger answers no match and never throws", async () => {
  const throwing = serverRecall.createDecisionRecall({ archive: fakeArchive([], { fail: true }), now: () => NOW, log: () => {} });
  const failed = await throwing(query());
  assert.deepEqual(failed.matches, []);
  const corrupt = serverRecall.createDecisionRecall({ archive: fakeArchive([row()], { cacheError: true }), now: () => NOW, log: () => {} });
  const empty = await corrupt(query());
  assert.deepEqual(empty.matches, []);
});
