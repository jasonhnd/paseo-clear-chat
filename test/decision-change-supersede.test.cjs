const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { dirname, join, resolve, sep } = require("node:path");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const scanModule = tsModules.load(join(repositoryRoot, "server/decision-scan.ts"));
const archiveModule = tsModules.load(join(repositoryRoot, "server/history-archive.ts"));
const rpcModule = tsModules.load(join(repositoryRoot, "server/history-rpc.ts"));
const week = tsModules.load(join(repositoryRoot, "shared/decision-week.ts"));
const project = tsModules.load(join(repositoryRoot, "shared/project-decisions.ts"));
const rpcContracts = tsModules.load(join(repositoryRoot, "shared/history-rpc.ts"));
const followupModule = tsModules.load(join(repositoryRoot, "shared/answer-followup.ts"));

const PLAN = [
  "**1）Which plan?**",
  "A. Basic",
  "B. Pro",
  "C. Enterprise",
  "",
  "Reply with 1A.",
].join("\n");
const TWO = [
  "**1）Which plan?**",
  "A. Basic",
  "B. Pro",
  "**2）Which date?**",
  "A. Monday",
  "B. Tuesday",
  "C. Wednesday",
  "",
  "Reply with 1A 2B.",
].join("\n");

const CARD_AT = Date.UTC(2026, 10, 30, 3, 0); // 2026-11-30 12:00 JST, a Monday
const ANSWER_AT = CARD_AT + 30 * 60_000;
const CHANGE_AT = Date.UTC(2026, 11, 1, 4, 0); // 2026-12-01 13:00 JST, a Tuesday
const LATER_AT = CHANGE_AT + 30 * 60_000;
const FROM = Date.UTC(2026, 10, 30, 0, 0);
const UNTIL = Date.UTC(2026, 11, 2, 0, 0);

function agent(id, overrides = {}) {
  return {
    id,
    title: `Talk ${id}`,
    updatedAt: new Date(LATER_AT).toISOString(),
    lastUserMessageAt: new Date(LATER_AT).toISOString(),
    labels: {},
    runtimeInfo: { sessionId: `session-${id}` },
    ...overrides,
  };
}

function entry(type, text, at, seq, messageId, clientMessageId) {
  return {
    timestamp: new Date(at).toISOString(),
    seqStart: seq,
    item: {
      type: type === "user" ? "user_message" : "assistant_message",
      text,
      messageId,
      ...(clientMessageId ? { clientMessageId } : {}),
    },
  };
}

/** One conversation whose timeline is the given entries, oldest first. */
function fakePaseo(entries) {
  return {
    agents: {
      async list() {
        return { entries: [{ agent: agent("a") }], pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref() {
        return {
          timeline: {
            async refetch() {
              return {
                entries, hasOlder: false, startCursor: null,
                error: null, gap: false, staleCursor: false,
              };
            },
          },
        };
      },
    },
  };
}

function changeEntry(at, body, messageId, nonce) {
  return entry("user", `Change to: ${body}`, at, 4, messageId, `clear-chat-change:${CARD_AT}:${nonce}`);
}

async function scan(entries, from = FROM, until = UNTIL) {
  return (await scanModule.collectDecisions(fakePaseo(entries), { from, until })).decisions;
}

function byKey(rows, key) {
  return rows.find(row => row.key === key);
}

test("a change points at the answer it replaced and both records stay", async () => {
  const rows = await scan([
    entry("assistant", PLAN, CARD_AT, 1, "card-1"),
    entry("user", "1B", ANSWER_AT, 2, "answer-1"),
    changeEntry(LATER_AT, "1C", "change-1", "one"),
  ]);
  assert.equal(rows.length, 2, "the original and the change, nothing else");
  const originalKey = archiveModule.decisionKey("a", "answer-1", ANSWER_AT, 1);
  const original = byKey(rows, originalKey);
  const changed = rows.find(row => row.messageId === "change-1");
  assert.ok(original, "the original answer keeps its record");
  assert.ok(changed, "the change is its own record");
  assert.equal(changed.supersedes, originalKey);
  assert.deepEqual(changed.changedFrom, { letter: "B", at: ANSWER_AT });
  assert.equal(original.supersededBy.key, changed.key);
  assert.deepEqual(original.supersededBy, { key: changed.key, letter: "C", at: LATER_AT });
  assert.equal(changed.letter, "C");
  assert.equal(changed.optionText, "Enterprise");
  assert.equal(changed.questionTitle, "Which plan?");
});

test("a change to one question of a card leaves the other question alone", async () => {
  const rows = await scan([
    entry("assistant", TWO, CARD_AT, 1, "card-2"),
    entry("user", "1A 2B", ANSWER_AT, 2, "answer-2"),
    changeEntry(LATER_AT, "1A 2C", "change-2", "two"),
  ]);
  assert.deepEqual(rows.map(row => [row.question, row.letter, row.at]), [
    [1, "A", ANSWER_AT],
    [2, "B", ANSWER_AT],
    [2, "C", LATER_AT],
  ], "no second row for the question whose answer did not move");
  const q1 = rows.find(row => row.question === 1);
  const q2 = rows.find(row => row.question === 2 && row.at === ANSWER_AT);
  assert.equal(q1.supersededBy, undefined);
  assert.equal(q2.supersededBy.letter, "C");
  assert.equal(rows[2].supersedes, q2.key);
  assert.deepEqual(rows[2].changedFrom, { letter: "B", at: ANSWER_AT });
});

test("an earlier answer outside the window still links, and the change is in the window", async () => {
  const from = Date.UTC(2026, 11, 1, 0, 0); // the original answer is the day before
  const rows = await scan([
    entry("assistant", PLAN, CARD_AT, 1, "card-3"),
    entry("user", "1B", ANSWER_AT, 2, "answer-3"),
    changeEntry(LATER_AT, "1C", "change-3", "three"),
  ], from, UNTIL);
  const originalKey = archiveModule.decisionKey("a", "answer-3", ANSWER_AT, 1);
  const original = byKey(rows, originalKey);
  const changed = rows.find(row => row.messageId === "change-3");
  assert.ok(original, "the replaced record is written so the day view can name the change");
  assert.equal(original.at, ANSWER_AT);
  assert.equal(original.supersededBy.key, changed.key);
  assert.equal(changed.supersedes, originalKey);
});

test("a change with no reachable earlier answer stays an independent record", async () => {
  // The card is in this page, but the answer it is supposed to replace is not.
  const rows = await scan([
    entry("assistant", PLAN, CARD_AT, 1, "card-4"),
    changeEntry(LATER_AT, "1C", "change-4", "four"),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].letter, "C");
  assert.equal(rows[0].supersedes, undefined, "a missing original is never guessed");
  assert.equal(rows[0].changedFrom, undefined);
});

test("a second change replaces the first change, not the original", async () => {
  const rows = await scan([
    entry("assistant", PLAN, CARD_AT, 1, "card-5"),
    entry("user", "1B", ANSWER_AT, 2, "answer-5"),
    changeEntry(CHANGE_AT, "1C", "change-5a", "five-a"),
    changeEntry(LATER_AT, "1A", "change-5b", "five-b"),
  ]);
  const original = rows.find(row => row.messageId === "answer-5");
  const first = rows.find(row => row.messageId === "change-5a");
  const second = rows.find(row => row.messageId === "change-5b");
  assert.equal(first.supersedes, original.key);
  assert.equal(first.changedFrom.letter, "B");
  assert.equal(first.supersededBy.key, second.key);
  assert.equal(second.supersedes, first.key);
  assert.equal(second.changedFrom.letter, "C");
  assert.equal(second.supersededBy, undefined);
});

test("two ordinary answers to one question are still two decisions", async () => {
  const rows = await scan([
    entry("assistant", PLAN, CARD_AT, 1, "card-6"),
    entry("user", "1B", ANSWER_AT, 2, "answer-6a"),
    entry("user", "1C", LATER_AT, 3, "answer-6b"),
  ]);
  assert.deepEqual(rows.map(row => [row.letter, row.supersedes, row.changedFrom]), [
    ["B", undefined, undefined],
    ["C", undefined, undefined],
  ], "without a change message the old behaviour is unchanged");
});

function decision(overrides = {}) {
  return {
    at: new Date(2026, 10, 30, 10).getTime(),
    agentId: "agent-a",
    title: "Plan talk",
    question: 1,
    questionTitle: "Which plan?",
    letter: "B",
    optionText: "Pro",
    note: null,
    source: "card",
    unmatched: false,
    text: "1B",
    ...overrides,
  };
}

const MONDAY = "2026-11-30";
const TUESDAY = "2026-12-01";

function changedWeekRows() {
  const monday = decision({ at: new Date(2026, 10, 30, 10).getTime(), key: "key-b" });
  const tuesday = decision({
    at: new Date(2026, 11, 1, 9).getTime(), key: "key-c",
    letter: "C", optionText: "Enterprise", text: "Change to: 1C",
    supersedes: "key-b", changedFrom: { letter: "B", at: monday.at },
  });
  monday.supersededBy = { key: tuesday.key, letter: tuesday.letter, at: tuesday.at };
  return { monday, tuesday };
}

test("the week keeps only the last answer of a change and counts it once", () => {
  const { monday, tuesday } = changedWeekRows();
  const groups = week.groupDecisionWeek([
    { day: MONDAY, decisions: [monday] },
    { day: TUESDAY, decisions: [tuesday] },
  ], day => day);
  assert.deepEqual(groups.map(group => group.day), [TUESDAY], "the replaced Monday row is not drawn");
  assert.equal(groups[0].decisions.length, 1);
  assert.equal(groups[0].decisions[0].letter, "C");
  assert.deepEqual(groups[0].decisions[0].changedFrom, { letter: "B", at: monday.at });
  assert.equal(groups.reduce((total, group) => total + group.decisions.length, 0), 1,
    "the week count treats the change as one decision");
});

test("the week merges a chain down to its last answer", () => {
  const monday = decision({ key: "key-b" });
  const tuesday = decision({
    at: new Date(2026, 11, 1, 9).getTime(), key: "key-c",
    letter: "C", optionText: "Enterprise",
    supersedes: "key-b", changedFrom: { letter: "B", at: monday.at },
  });
  const wednesday = decision({
    at: new Date(2026, 11, 2, 9).getTime(), key: "key-d",
    letter: "A", optionText: "Basic",
    supersedes: "key-c", changedFrom: { letter: "C", at: tuesday.at },
  });
  const groups = week.groupDecisionWeek([
    { day: MONDAY, decisions: [monday] },
    { day: TUESDAY, decisions: [tuesday] },
    { day: "2026-12-02", decisions: [wednesday] },
  ], day => day);
  assert.deepEqual(groups.map(group => group.decisions.map(row => row.letter)), [["A"]]);
  assert.equal(groups[0].decisions[0].changedFrom.letter, "C");
});

test("an old repeated answer without a pointer is not merged", () => {
  const monday = decision({ key: "old-b" });
  const tuesday = decision({
    at: new Date(2026, 11, 1, 9).getTime(), key: "old-c",
    letter: "C", optionText: "Enterprise",
  });
  const groups = week.groupDecisionWeek([
    { day: MONDAY, decisions: [monday] },
    { day: TUESDAY, decisions: [tuesday] },
  ], day => day);
  assert.equal(groups.length, 2, "no supersedes marker, so both rows stay");
  assert.equal(groups.reduce((total, group) => total + group.decisions.length, 0), 2);
});

test("the week reader without keys still follows changedFrom", () => {
  const monday = decision(); // no key
  const tuesday = decision({
    at: new Date(2026, 11, 1, 9).getTime(),
    letter: "C", optionText: "Enterprise",
    changedFrom: { letter: "B", at: monday.at },
  });
  delete monday.key;
  const groups = week.groupDecisionWeek([
    { day: MONDAY, decisions: [monday] },
    { day: TUESDAY, decisions: [tuesday] },
  ], day => day);
  assert.deepEqual(groups.map(group => group.day), [TUESDAY]);
});

test("the exports carry the last answer and the CSV header is unchanged", () => {
  const { monday, tuesday } = changedWeekRows();
  const groups = week.groupDecisionWeek([
    { day: MONDAY, decisions: [monday] },
    { day: TUESDAY, decisions: [tuesday] },
  ], day => day);
  const words = {
    chose: (letter, text) => `chose ${letter}: ${text}`,
    unmatched: answer => `answered ${answer}`,
    note: note => `added: ${note}`,
  };
  const markdown = week.formatWeekMarkdown({
    title: "Week of Nov 30",
    untitled: "Untitled conversation",
    days: groups,
  }, words);
  assert.equal((markdown.match(/^- /gm) ?? []).length, 1, "one item for the changed question");
  assert.ok(markdown.includes("chose C: Enterprise"), markdown);
  assert.equal(markdown.includes("Pro"), false);

  const csv = week.formatWeekCsv({ days: groups, untitled: "Untitled conversation" });
  assert.equal(csv.split("\n")[0], "date,time,conversation,question,letter,option,note");
  assert.equal(csv.split("\n").filter(line => line.startsWith("2026-")).length, 1);
  assert.ok(csv.includes(",C,Enterprise,"), csv);
  assert.equal(csv.includes(",B,Pro,"), false);
});

test("the agent tool returns the last answer and names the one it replaced", () => {
  const projectPath = "/work/alpha";
  const question = { text: "Which plan?", options: [{ letter: "A", text: "Basic" }, { letter: "B", text: "Pro" }, { letter: "C", text: "Enterprise" }] };
  const original = {
    at: ANSWER_AT, agentId: "agent-a", project: projectPath, question: 1, key: "key-b",
    letter: "B", optionText: "Pro", cardQuestion: question, unmatched: false,
  };
  const changed = {
    at: LATER_AT, agentId: "agent-a", project: projectPath, question: 1, key: "key-c",
    letter: "C", optionText: "Enterprise", cardQuestion: question, unmatched: false,
    supersedes: "key-b", changedFrom: { letter: "B", at: ANSWER_AT },
  };
  const selection = project.selectProjectDecisions([original, changed], {
    project: projectPath, now: Date.UTC(2026, 11, 2, 0, 0),
  });
  assert.deepEqual(selection.items.map(item => [item.letter, item.optionText]), [["C", "Enterprise"]]);
  assert.equal(selection.matched, 1);
  const text = project.formatProjectDecisions(selection, {});
  assert.ok(text.includes("C: Enterprise"), text);
  assert.ok(text.includes("changed from B on Tue"), text);
  assert.equal(text.includes("Pro"), false, "the replaced answer is not shown");
  assert.equal(text.includes("newest 1 of 2"), false, "the count is the merged number");
});

test("a future-dated change does not hide the answer it names", () => {
  const projectPath = "/work/alpha";
  const question = { text: "Which plan?", options: [{ letter: "A", text: "Basic" }, { letter: "B", text: "Pro" }, { letter: "C", text: "Enterprise" }] };
  const original = {
    at: ANSWER_AT, agentId: "agent-a", project: projectPath, question: 1, key: "key-b",
    letter: "B", optionText: "Pro", cardQuestion: question, unmatched: false,
  };
  const future = {
    at: Date.UTC(2026, 11, 20, 0, 0), agentId: "agent-a", project: projectPath, question: 1, key: "key-c",
    letter: "C", optionText: "Enterprise", cardQuestion: question, unmatched: false,
    supersedes: "key-b", changedFrom: { letter: "B", at: ANSWER_AT },
  };
  const selection = project.selectProjectDecisions([original, future], {
    project: projectPath, now: Date.UTC(2026, 11, 2, 0, 0),
  });
  assert.deepEqual(selection.items.map(item => item.letter), ["B"],
    "a record that cannot be shown must not remove the decision that can");
});

test("the agent tool does not merge two ordinary answers or guess from a number", () => {
  const projectPath = "/work/alpha";
  const question = { text: "Which plan?", options: [{ letter: "A", text: "Basic" }, { letter: "B", text: "Pro" }] };
  const first = {
    at: ANSWER_AT, agentId: "agent-a", project: projectPath, question: 1,
    letter: "A", optionText: "Basic", cardQuestion: question, unmatched: false,
  };
  const second = {
    at: LATER_AT, agentId: "agent-a", project: projectPath, question: 1,
    letter: "B", optionText: "Pro", cardQuestion: question, unmatched: false,
  };
  const selection = project.selectProjectDecisions([first, second], {
    project: projectPath, now: Date.UTC(2026, 11, 2, 0, 0),
  });
  assert.equal(selection.items.length, 2, "no pointer, no merge");
  assert.equal(selection.matched, 2);
});

/** The shape the project lookup reads; every field a real ledger row carries is optional there. */
function toolRow(overrides = {}) {
  return {
    at: ANSWER_AT, agentId: "agent-a", project: "/work/alpha", question: 1, key: "key-b",
    letter: "B", optionText: "Pro",
    cardQuestion: {
      text: "Which plan?",
      options: [{ letter: "A", text: "Basic" }, { letter: "B", text: "Pro" }, { letter: "C", text: "Enterprise" }],
    },
    unmatched: false,
    ...overrides,
  };
}

function changeToolRow(overrides = {}) {
  return toolRow({
    at: LATER_AT, key: "key-c", letter: "C", optionText: "Enterprise",
    supersedes: "key-b", changedFrom: { letter: "B", at: ANSWER_AT },
    ...overrides,
  });
}

test("the project lookup never hides another question, another conversation or a later answer", () => {
  const cases = [
    {
      name: "another question",
      target: toolRow(),
      change: changeToolRow({ question: 2 }),
      now: Date.UTC(2026, 11, 2, 0, 0),
    },
    {
      name: "another conversation",
      target: toolRow({ agentId: "agent-x" }),
      change: changeToolRow(),
      now: Date.UTC(2026, 11, 2, 0, 0),
    },
    {
      name: "a later answer",
      target: toolRow({ at: LATER_AT + 60_000 }),
      change: changeToolRow({ changedFrom: { letter: "B", at: LATER_AT + 60_000 } }),
      now: Date.UTC(2026, 11, 3, 0, 0),
    },
  ];
  for (const entry of cases) {
    const selection = project.selectProjectDecisions([entry.target, entry.change], {
      project: "/work/alpha", now: entry.now,
    });
    assert.equal(selection.items.length, 2,
      `${entry.name}: a bad pointer must not remove a decision that can be shown`);
  }
});

test("a week pointer never hides another question, another conversation or a later answer", () => {
  const monday = new Date(2026, 10, 30, 10).getTime();
  const tuesday = new Date(2026, 11, 1, 9).getTime();
  const wednesday = new Date(2026, 11, 2, 9).getTime();
  const cases = [
    {
      name: "another question",
      target: decision({ at: monday, key: "key-b" }),
      change: decision({
        at: tuesday, key: "key-c", question: 2, letter: "C", optionText: "Enterprise",
        supersedes: "key-b", changedFrom: { letter: "B", at: monday },
      }),
      days: [MONDAY, TUESDAY],
    },
    {
      name: "another conversation",
      target: decision({ at: monday, key: "key-b", agentId: "agent-x" }),
      change: decision({
        at: tuesday, key: "key-c", letter: "C", optionText: "Enterprise",
        supersedes: "key-b", changedFrom: { letter: "B", at: monday },
      }),
      days: [MONDAY, TUESDAY],
    },
    {
      name: "a later answer",
      target: decision({ at: wednesday, key: "key-b" }),
      change: decision({
        at: tuesday, key: "key-c", letter: "C", optionText: "Enterprise",
        supersedes: "key-b", changedFrom: { letter: "B", at: wednesday },
      }),
      days: [TUESDAY, "2026-12-02"],
    },
  ];
  for (const entry of cases) {
    const groups = week.groupDecisionWeek([
      { day: entry.days[0], decisions: [entry.target] },
      { day: entry.days[1], decisions: [entry.change] },
    ], day => day);
    assert.equal(groups.reduce((total, group) => total + group.decisions.length, 0), 2,
      `${entry.name}: a bad pointer must not remove a row from the week`);
  }
});

test("a change row keeps its own terminal facts and the replaced row keeps its own", () => {
  const followup = followupModule.readAnswerFollowup(`clear-chat-change:${CARD_AT}:facts`, "Change to: 1C");
  assert.deepEqual(followup, { kind: "change", at: CARD_AT, body: "1C" });
  const originalOutcome = {
    turnId: "turn-b", kind: "completed", at: ANSWER_AT,
    files: 1, filePaths: ["notes/b.md"], commands: 0, failed: 0, failedCommands: 0,
  };
  const changeOutcome = {
    turnId: "turn-c", kind: "completed", at: LATER_AT,
    files: 2, filePaths: ["notes/c.md", "notes/c2.md"], commands: 1, failed: 0, failedCommands: 0,
  };
  const rows = scanModule.decisionsOfConversation(
    { id: "a", title: "Plan talk", cwd: "/work/alpha" },
    [
      { at: CARD_AT, seq: 1, kind: "assistant", text: PLAN, messageId: "card-facts" },
      {
        at: ANSWER_AT, seq: 2, kind: "user", text: "1B", messageId: "answer-facts",
        cardSent: true, turnId: "turn-b", outcome: originalOutcome,
      },
      {
        at: LATER_AT, seq: 3, kind: "user", text: "Change to: 1C", messageId: "change-facts",
        followup, cardSent: true, turnId: "turn-c", outcome: changeOutcome,
      },
    ],
    FROM, UNTIL,
  );
  const original = rows.find(row => row.messageId === "answer-facts");
  const changed = rows.find(row => row.messageId === "change-facts");
  assert.ok(original);
  assert.ok(changed);
  assert.equal(changed.cardSent, true);
  assert.equal(changed.turnId, "turn-c");
  assert.deepEqual(changed.outcome, changeOutcome);
  assert.equal(original.cardSent, true, "the replaced row keeps its own card evidence");
  assert.equal(original.turnId, "turn-b", "the change does not overwrite the replaced row's turn");
  assert.deepEqual(original.outcome, originalOutcome, "the change does not overwrite the replaced row's outcome");
  assert.equal(original.supersededBy.key, changed.key);
});

function tempHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-supersede-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

test("the archive keeps the change markers through a weaker rescan", async t => {
  const home = tempHome(t);
  const archive = new archiveModule.HistoryArchive({ home });
  const originalKey = archiveModule.decisionKey("a", "answer-1", ANSWER_AT, 1);
  const changeKey = archiveModule.decisionKey("a", "change-1", LATER_AT, 1);
  const originalOutcome = {
    turnId: "turn-b", kind: "completed", at: ANSWER_AT,
    files: 1, filePaths: ["notes/b.md"], commands: 0, failed: 0, failedCommands: 0,
  };
  const changeOutcome = {
    turnId: "turn-c", kind: "completed", at: LATER_AT,
    files: 2, filePaths: ["notes/c.md", "notes/c2.md"], commands: 1, failed: 0, failedCommands: 0,
  };
  const original = {
    key: originalKey, at: ANSWER_AT, agentId: "a", project: "/work/alpha", title: "Plan talk",
    messageId: "answer-1", question: 1, questionTitle: "Which plan?", letter: "B",
    optionText: "Pro", note: null, source: "card", unmatched: false, text: "1B",
    cardSent: true, turnId: "turn-b", outcome: originalOutcome,
  };
  const changed = {
    ...original, key: changeKey, at: LATER_AT, messageId: "change-1", letter: "C",
    optionText: "Enterprise", text: "Change to: 1C",
    cardSent: true, turnId: "turn-c", outcome: changeOutcome,
    supersedes: originalKey, changedFrom: { letter: "B", at: ANSWER_AT },
  };
  await archive.mergeDecisions([original, changed]);
  const stored = await archive.readDecisions();
  const storedChange = byKey(stored.decisions, changeKey);
  assert.equal(storedChange.supersedes, originalKey);
  assert.deepEqual(storedChange.changedFrom, { letter: "B", at: ANSWER_AT });
  assert.equal(storedChange.cardSent, true, "the change row's card evidence is written");
  assert.equal(storedChange.turnId, "turn-c");
  assert.deepEqual(storedChange.outcome, changeOutcome);

  // A scan that could not reach the earlier answer writes the change without its marker.
  const weaker = { ...changed };
  delete weaker.supersedes;
  delete weaker.changedFrom;
  delete weaker.cardSent;
  delete weaker.turnId;
  delete weaker.outcome;
  await archive.mergeDecisions([weaker]);
  const again = byKey((await archive.readDecisions()).decisions, changeKey);
  assert.equal(again.supersedes, originalKey, "the marker is evidence, not a lossy projection");
  assert.deepEqual(again.changedFrom, { letter: "B", at: ANSWER_AT });
  assert.equal(again.cardSent, true, "a weaker rescan does not drop the card evidence");
  assert.equal(again.turnId, "turn-c", "a weaker rescan does not drop the turn");
  assert.deepEqual(again.outcome, changeOutcome, "a weaker rescan does not drop the outcome");
});

function hermesRoot(t) {
  const root = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-supersede-hermes-"));
  assert.equal(resolve(root).startsWith(`${repositoryRoot}${sep}`), false);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const hermes = join(root, "hermes");
  const path = join(hermes, "state.db");
  fs.mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY);
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT,
      timestamp REAL NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      compacted INTEGER NOT NULL DEFAULT 0,
      display_metadata TEXT
    );
  `);
  db.prepare("INSERT INTO sessions (id) VALUES (?)").run("s1");
  const insert = db.prepare(`
    INSERT INTO messages (session_id, role, content, timestamp, active, compacted, display_metadata)
    VALUES (?, ?, ?, ?, 1, 0, NULL)
  `);
  insert.run("s1", "user", "1B", ANSWER_AT / 1000);
  insert.run("s1", "user", "Change to: 1C", LATER_AT / 1000);
  db.close();
  return hermes;
}

function historyAgent() {
  return {
    agent: {
      id: "a", provider: "hermes", title: "Plan talk",
      updatedAt: new Date(LATER_AT).toISOString(),
      lastUserMessageAt: new Date(LATER_AT).toISOString(),
      labels: {}, runtimeInfo: { sessionId: "s1" },
    },
    project: {},
  };
}

function historyPaseo() {
  const entries = [
    entry("assistant", PLAN, CARD_AT, 1, "card-1"),
    entry("user", "1B", ANSWER_AT, 2, "answer-1"),
    changeEntry(LATER_AT, "1C", "change-1", "rpc"),
  ];
  return {
    agents: {
      async list() {
        return { entries: [historyAgent()], pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref() {
        return {
          timeline: {
            async refetch() {
              return { entries, hasOlder: false, startCursor: null, error: null, gap: false, staleCursor: false };
            },
          },
        };
      },
    },
  };
}

test("the day answer keeps Monday's row and names Tuesday's change", async t => {
  const home = tempHome(t);
  const hermes = hermesRoot(t);
  const handlers = new Map();
  const archive = new archiveModule.HistoryArchive({ home });
  const now = Date.UTC(2026, 11, 1, 11, 0); // 2026-12-01 20:00 JST
  const registered = rpcModule.registerHistoryHandlers(
    { handle(contract, handler) { handlers.set(contract.name, handler); } },
    { root: hermes, home, archive, now: () => now, log: () => {} },
  );
  assert.equal(registered, true);
  const paseo = historyPaseo();
  await handlers.get("history.days")({ timeZone: "Asia/Tokyo" }, { paseo });

  // 2026-11-30 12:30 JST, the original answer's local day.
  const monday = await handlers.get("history.day")({ day: "2026-11-30", timeZone: "Asia/Tokyo" }, { paseo });
  assert.equal(monday.decisions.length, 1, "the replaced row is still on its own day");
  assert.equal(monday.decisions[0].letter, "B");
  assert.equal(monday.decisions[0].supersededBy.letter, "C");
  assert.equal(monday.decisions[0].supersededBy.at, LATER_AT);
  assert.equal(rpcContracts.historyDecisionSchema.safeParse(monday.decisions[0]).success, true,
    "the day RPC's contract accepts the new fields");

  // 2026-12-01 13:00 JST, the change's day.
  const tuesday = await handlers.get("history.day")({ day: "2026-12-01", timeZone: "Asia/Tokyo" }, { paseo });
  assert.equal(tuesday.decisions.length, 1, "the change is one row on its own day");
  assert.equal(tuesday.decisions[0].letter, "C");
  assert.equal(tuesday.decisions[0].supersedes, monday.decisions[0].key);
  assert.deepEqual(tuesday.decisions[0].changedFrom, { letter: "B", at: ANSWER_AT });
});

test("the day answer and the week keep the change row's outcome and card evidence", async t => {
  const home = tempHome(t);
  const hermes = hermesRoot(t);
  const handlers = new Map();
  const archive = new archiveModule.HistoryArchive({ home });
  const originalKey = archiveModule.decisionKey("a", "answer-1", ANSWER_AT, 1);
  const changeKey = archiveModule.decisionKey("a", "change-1", LATER_AT, 1);
  const changeOutcome = {
    turnId: "turn-c", kind: "completed", at: LATER_AT,
    files: 2, filePaths: ["notes/c.md", "notes/c2.md"], commands: 1, failed: 0, failedCommands: 0,
  };
  const original = {
    key: originalKey, at: ANSWER_AT, agentId: "a", project: "/work/alpha", title: "Plan talk",
    messageId: "answer-1", question: 1, questionTitle: "Which plan?", letter: "B",
    optionText: "Pro", note: null, source: "card", unmatched: false, text: "1B",
    cardSent: true, turnId: "turn-b",
    outcome: {
      turnId: "turn-b", kind: "completed", at: ANSWER_AT,
      files: 1, filePaths: ["notes/b.md"], commands: 0, failed: 0, failedCommands: 0,
    },
  };
  const changed = {
    ...original, key: changeKey, at: LATER_AT, messageId: "change-1", letter: "C",
    optionText: "Enterprise", text: "Change to: 1C", turnId: "turn-c", outcome: changeOutcome,
    supersedes: originalKey, changedFrom: { letter: "B", at: ANSWER_AT },
  };
  await archive.mergeDecisions([original, changed]);
  const registered = rpcModule.registerHistoryHandlers(
    { handle(contract, handler) { handlers.set(contract.name, handler); } },
    { root: hermes, home, archive, now: () => Date.UTC(2026, 11, 1, 11, 0), log: () => {} },
  );
  assert.equal(registered, true);
  const tuesday = await handlers.get("history.day")({ day: "2026-12-01", timeZone: "Asia/Tokyo" }, { paseo: historyPaseo() });
  assert.equal(tuesday.decisions.length, 1);
  assert.equal(tuesday.decisions[0].letter, "C");
  assert.equal(tuesday.decisions[0].cardSent, true, "the day answer keeps the change row's card evidence");
  assert.deepEqual(tuesday.decisions[0].outcome, changeOutcome);
  assert.equal(rpcContracts.historyDecisionSchema.safeParse(tuesday.decisions[0]).success, true);
  const groups = week.groupDecisionWeek([{ day: "2026-12-01", decisions: tuesday.decisions }], day => day);
  assert.equal(groups[0].decisions.length, 1);
  assert.equal(groups[0].decisions[0].cardSent, true, "the week keeps the change row's card evidence");
  assert.deepEqual(groups[0].decisions[0].outcome, changeOutcome);
});

function renderCard(t, row, locale = "en") {
  const h = createToolHarness("web", { locale });
  t.after(() => { h.unmount(); h.dispose(); });
  const { DecisionCard } = h.load("client/components/my-messages-decision-card.tsx");
  const { translate, initializeClientTranslations } = h.load("client/translation.ts");
  initializeClientTranslations({ i18n: h.translations.runtime });
  const tree = h.draw({ type: DecisionCard, props: {
    decision: row, day: MONDAY, time: "10:00", tokens: { ...h.tokens, fs: size => size },
    t: translate, locale, compact: false, onCopy: () => {}, untitled: "Untitled",
  } });
  const one = id => h.nodes(tree, node => node.props.testID === id)[0];
  return { h, tree, one };
}

test("the day card names the change on the replaced answer and the replaced answer on the change", t => {
  const { monday, tuesday } = changedWeekRows();
  const original = renderCard(t, monday);
  assert.equal(original.h.text(original.one("my-messages-decision-superseded")), "Changed to C on Tue");
  assert.equal(original.one("my-messages-decision-changed-from"), undefined);

  const changed = renderCard(t, tuesday);
  assert.equal(changed.h.text(changed.one("my-messages-decision-changed-from")), "changed from B · Tue");
  assert.equal(changed.one("my-messages-decision-superseded"), undefined);
});

test("the change line is translated in every locale", t => {
  const { tuesday } = changedWeekRows();
  const zh = renderCard(t, tuesday, "zh-CN");
  assert.equal(zh.h.text(zh.one("my-messages-decision-changed-from")), "由 B 改来 · 周二");
  const ja = renderCard(t, tuesday, "ja");
  assert.equal(ja.h.text(ja.one("my-messages-decision-changed-from")), "B から変更 · 火");
});
