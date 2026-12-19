const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const week = tsModules.load(join(repositoryRoot, "shared/decision-week.ts"));
const contracts = tsModules.load(join(repositoryRoot, "shared/history-rpc.ts"));
const historyRpc = tsModules.load(join(repositoryRoot, "server/history-rpc.ts"));
const archiveModule = tsModules.load(join(repositoryRoot, "server/history-archive.ts"));

const FROZEN = new Date(2026, 11, 3, 12).getTime();
const DAY = "2026-12-03";
const CLEAR_CHAT_ROOT = "/Users/dev/code/clear-chat";
const CLEAR_CHAT_WORKTREE = "/Users/dev/code/clear-chat-worktrees/lock-fix";
const PAYMENTS_ROOT = "/Users/dev/code/payments";
const settle = () => new Promise(resolve => setImmediate(resolve));
const flush = async () => { await settle(); await settle(); await settle(); await settle(); };

function at(day, hour, minute = 0) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date, hour, minute).getTime();
}

function decision(overrides = {}) {
  return {
    at: at("2026-11-30", 9, 5),
    agentId: "agent-a",
    title: "Plan talk",
    question: 1,
    questionTitle: "Which plan?",
    letter: "A",
    optionText: "Basic",
    note: null,
    source: "card",
    unmatched: false,
    text: "1A",
    ...overrides,
  };
}

const copyWords = {
  chose: (letter, text) => `chose ${letter}: ${text}`,
  unmatched: answer => `answered ${answer} (question not matched)`,
  ambiguous: (answer, count) => `answered ${answer} (${count} questions, cannot tell which one)`,
  note: note => `added: ${note}`,
};

test("a project name is the last folder of the repository root, then of the working directory", () => {
  assert.equal(week.projectNameFromPath("/Users/dev/code/clear-chat"), "clear-chat");
  assert.equal(week.projectNameFromPath("/Users/dev/code/clear-chat/"), "clear-chat");
  assert.equal(week.projectNameFromPath("C:\\work\\clear-chat"), "clear-chat");
  assert.equal(week.projectNameFromPath(""), null);
  assert.equal(week.projectNameFromPath("/"), null);
  assert.equal(week.projectNameFromPath(null), null);
  assert.equal(week.projectNameFromPath(undefined), null);

  assert.equal(
    week.decisionWeekProject(decision({ projectRoot: CLEAR_CHAT_ROOT, project: CLEAR_CHAT_WORKTREE })),
    "clear-chat",
    "the repository root wins over the worktree's working directory",
  );
  assert.equal(
    week.decisionWeekProject(decision({ projectRoot: null, project: PAYMENTS_ROOT })),
    "payments",
    "a record without a root falls back to its working directory",
  );
  assert.equal(
    week.decisionWeekProject(decision({})),
    week.DECISION_WEEK_OTHER_PROJECT,
    "a record with neither path is Other",
  );
});

test("project counts add up to the unfiltered rows and worktrees of one repository count once", () => {
  const groups = week.groupDecisionWeek([
    {
      day: "2026-11-30",
      decisions: [
        decision({ at: at("2026-11-30", 9), agentId: "agent-a", projectRoot: CLEAR_CHAT_ROOT, project: CLEAR_CHAT_ROOT }),
        decision({ at: at("2026-11-30", 10), agentId: "agent-b", projectRoot: CLEAR_CHAT_ROOT, project: CLEAR_CHAT_WORKTREE }),
      ],
    },
    {
      day: "2026-12-01",
      decisions: [
        decision({ at: at("2026-12-01", 9), agentId: "agent-c", projectRoot: PAYMENTS_ROOT }),
        decision({ at: at("2026-12-01", 10), agentId: "agent-d", questionTitle: "Which file?" }),
      ],
    },
  ], day => day);

  const total = groups.reduce((sum, day) => sum + day.decisions.length, 0);
  assert.equal(total, 4);
  const counts = week.countDecisionWeekProjects(groups);
  const byProject = new Map(counts.map(entry => [entry.project, entry.count]));
  assert.equal(byProject.get("clear-chat"), 2, "two worktrees of one repository are one project");
  assert.equal(byProject.get("payments"), 1);
  assert.equal(byProject.get(week.DECISION_WEEK_OTHER_PROJECT), 1);
  assert.equal(counts.reduce((sum, entry) => sum + entry.count, 0), total, "the chips add up to the rows");
  assert.equal(counts[counts.length - 1].project, week.DECISION_WEEK_OTHER_PROJECT, "Other sits last");
  assert.equal(counts[0].project, "clear-chat", "the largest project comes first");
});

test("filtering by project keeps the day and conversation grouping", () => {
  const groups = week.groupDecisionWeek([
    {
      day: "2026-11-30",
      decisions: [
        decision({ at: at("2026-11-30", 9), agentId: "agent-a", projectRoot: CLEAR_CHAT_ROOT }),
        decision({ at: at("2026-11-30", 10), agentId: "agent-b", title: "Design talk", projectRoot: PAYMENTS_ROOT }),
      ],
    },
    {
      day: "2026-12-01",
      decisions: [
        decision({ at: at("2026-12-01", 9), agentId: "agent-a", projectRoot: CLEAR_CHAT_ROOT, question: 2, text: "2B" }),
        decision({ at: at("2026-12-01", 10), agentId: "agent-c", title: "Unknown talk" }),
      ],
    },
  ], day => `heading:${day}`);

  assert.deepEqual(week.filterDecisionWeek(groups, null), groups, "no filter leaves the week alone");

  const clearChat = week.filterDecisionWeek(groups, "clear-chat");
  assert.deepEqual(clearChat.map(day => day.day), ["2026-11-30", "2026-12-01"], "both day groups stay");
  assert.deepEqual(clearChat.map(day => day.heading), ["heading:2026-11-30", "heading:2026-12-01"]);
  assert.deepEqual(clearChat.map(day => day.conversations.map(group => group.agentId)), [["agent-a"], ["agent-a"]]);
  assert.deepEqual(
    clearChat.flatMap(day => day.decisions.map(row => week.decisionWeekProject(row))),
    ["clear-chat", "clear-chat"],
  );
  assert.deepEqual(clearChat[1].decisions.map(row => row.question), [2], "a conversation keeps its own order");

  const other = week.filterDecisionWeek(groups, week.DECISION_WEEK_OTHER_PROJECT);
  assert.deepEqual(other.map(day => day.day), ["2026-12-01"], "a day with no matching row is left out");
  assert.deepEqual(other[0].conversations.map(group => group.agentId), ["agent-c"]);

  const payments = week.filterDecisionWeek(groups, "payments");
  assert.deepEqual(payments.map(day => day.day), ["2026-11-30"]);
  assert.deepEqual(payments[0].decisions.map(row => row.title), ["Design talk"]);
});

test("project data and a project filter change neither export", () => {
  const plainRows = [
    decision({ at: at("2026-11-30", 9), agentId: "agent-a" }),
    decision({
      at: at("2026-11-30", 10), agentId: "agent-b", title: "Design talk",
      question: 2, questionTitle: "Which color?", letter: "B", optionText: "Blue", text: "2B", note: "keep it",
    }),
    decision({ at: at("2026-12-01", 9), agentId: "agent-c", title: "Unknown talk" }),
  ];
  const projectRows = plainRows.map((row, index) => ({
    ...row,
    projectRoot: index === 0 ? CLEAR_CHAT_ROOT : index === 1 ? PAYMENTS_ROOT : undefined,
    project: index === 0 ? CLEAR_CHAT_WORKTREE : undefined,
  }));
  const plainGroups = week.groupDecisionWeek([{ day: "2026-11-30", decisions: plainRows.slice(0, 2) }, { day: "2026-12-01", decisions: plainRows.slice(2) }], day => day);
  const projectGroups = week.groupDecisionWeek([{ day: "2026-11-30", decisions: projectRows.slice(0, 2) }, { day: "2026-12-01", decisions: projectRows.slice(2) }], day => day);
  const document = days => ({ title: "Week of Nov 30", untitled: "Untitled conversation", days });

  assert.equal(week.formatWeekMarkdown(document(projectGroups), copyWords), week.formatWeekMarkdown(document(plainGroups), copyWords));
  assert.equal(week.formatWeekCsv(document(projectGroups)), week.formatWeekCsv(document(plainGroups)));
  assert.equal(week.formatWeekCsv(document(projectGroups)).split("\n")[0], "date,time,conversation,question,letter,option,note");

  const filtered = week.filterDecisionWeek(projectGroups, "clear-chat");
  assert.notEqual(week.formatWeekMarkdown(document(filtered), copyWords), week.formatWeekMarkdown(document(projectGroups), copyWords),
    "the filter does hide rows, so the equality above is not vacuous");
  assert.notEqual(week.formatWeekCsv(document(filtered)), week.formatWeekCsv(document(projectGroups)));
});

test("records written before the project fields still parse and land in Other", () => {
  const legacy = contracts.historyDecisionSchema.safeParse(decision());
  assert.equal(legacy.success, true);
  assert.equal(legacy.data.projectRoot, undefined);
  assert.equal(legacy.data.project, undefined);

  const updated = contracts.historyDecisionSchema.safeParse(decision({
    projectRoot: CLEAR_CHAT_ROOT, project: CLEAR_CHAT_WORKTREE,
  }));
  assert.equal(updated.success, true);
  assert.equal(updated.data.projectRoot, CLEAR_CHAT_ROOT);
  assert.equal(updated.data.project, CLEAR_CHAT_WORKTREE);

  const groups = week.groupDecisionWeek([{ day: "2026-11-30", decisions: [legacy.data] }], day => day);
  assert.deepEqual(week.countDecisionWeekProjects(groups), [{ project: week.DECISION_WEEK_OTHER_PROJECT, count: 1 }]);
});

function createHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-week-projects-"));
  assert.equal(resolve(home).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary Paseo home must live outside the repository");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

test("the day answer carries the ledger's project fields and leaves old rows alone", async t => {
  const home = createHome(t);
  const directory = join(home, "plugin-data", "clear-chat", "history");
  fs.mkdirSync(directory, { recursive: true });
  const answerAt = Date.UTC(2026, 11, 1, 3, 30); // 2026-12-01 12:30 in Tokyo
  const legacyAt = answerAt + 60_000;
  const withProject = {
    key: archiveModule.decisionKey("agent-a", "m-1", answerAt, 1),
    agentId: "agent-a", title: "Plan talk", at: answerAt, messageId: "m-1",
    question: 1, questionTitle: "Which plan?", letter: "A", optionText: "Basic",
    note: null, source: "card", unmatched: false, text: "1A",
    project: CLEAR_CHAT_WORKTREE, projectRoot: CLEAR_CHAT_ROOT,
  };
  const legacy = {
    key: archiveModule.decisionKey("agent-a", "m-2", legacyAt, 1),
    agentId: "agent-a", title: "Plan talk", at: legacyAt, messageId: "m-2",
    question: 1, questionTitle: "Which plan?", letter: "A", optionText: "Basic",
    note: null, source: "card", unmatched: false, text: "1A",
  };
  fs.writeFileSync(join(directory, "decisions-2026-12.json"),
    JSON.stringify({ version: 1, decisions: [withProject, legacy] }));

  const handlers = new Map();
  const archive = new archiveModule.HistoryArchive({ home });
  const registered = historyRpc.registerHistoryHandlers(
    { handle(contract, handler) { handlers.set(contract.name, handler); } },
    { root: join(home, "hermes"), home, archive, now: () => Date.UTC(2026, 11, 1, 11), log: () => {} },
  );
  assert.equal(registered, true);
  const paseo = {
    agents: { list: async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null } }) },
  };
  const detail = await handlers.get("history.day")({ day: "2026-12-01", timeZone: "Asia/Tokyo" }, { paseo });
  const parsed = contracts.historyDayResultSchema.safeParse(detail);
  assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
  assert.equal(detail.decisions.length, 2);

  const current = detail.decisions.find(row => row.key === withProject.key);
  assert.equal(current.projectRoot, CLEAR_CHAT_ROOT);
  assert.equal(current.project, CLEAR_CHAT_WORKTREE);
  const old = detail.decisions.find(row => row.key === legacy.key);
  assert.equal(old.projectRoot, undefined, "an old record answers without inventing a project");
  assert.equal(old.project, undefined);
});

function agent(id, title) {
  return {
    id, title, updatedAt: new Date(at(DAY, 10)).toISOString(),
    lastUserMessageAt: new Date(at(DAY, 10)).toISOString(), labels: {},
  };
}

function dayResult(decisions) {
  return { rows: [], counted: [], directoryPartial: false, fromCache: 0, decisions };
}

const screenProps = {
  host: { id: "host", label: "Host" },
  layout: { compact: false, platform: "web" },
  theme: { colors: {} },
  params: {},
};

const BASE_PREFERENCES = {
  answerStyle: "none", savedReplies: [], autoFillAnswer: true, showJumpChips: false,
  keepItemLineBreaks: false, dismissedOptionReplies: [], delegatedTools: "", delegatedCodeBlocks: "",
  hiddenTools: "", foldMessagePrefixes: "", enhancedUserBubble: true, assistantMarkdown: true,
  markdownVariant: "document", textScale: 1, foldFinishedSteps: true, foldLongOutputAfter: 15,
  collapsedStepAction: "inline", accent: "blue", customAccentEnabled: false, frostedGlass: false,
};

function fixture(t, options = {}) {
  const { locale = "en", compact = false, byDay = {} } = options;
  const paseo = {
    agents: {
      async list() {
        return { entries: [agent("agent-a", "Plan talk")].map(value => ({ agent: value })), pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref() {
        return { timeline: { async refetch() { return { entries: [], hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null }; } } };
      },
    },
  };
  const historyRpc = {
    days: async () => ({
      days: [{ day: DAY, count: 3 }],
      firstDay: "2026-11-01",
      lastDay: DAY,
      fastConversations: 1,
      slowConversationIds: [],
      skippedDatabases: [],
      directoryPartial: false,
      fromCache: 0,
      readMs: 3,
      decisionDays: [{ day: "2026-11-30", count: 2 }],
      decisionBackfill: { fromDay: "2026-11-01", pendingThroughDay: null },
    }),
    day: async input => dayResult(byDay[input.day] ?? []),
  };
  const h = createToolHarness("web", { paseo, ui: { SidebarRow: "Host.SidebarRow" }, historyRpc, locale, preferences: { ...BASE_PREFERENCES } });
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesClock(() => FROZEN);
  clock.setMyMessagesTimers({ set() { throw new Error("Week reads must not schedule timers"); }, clear() {} });
  t.after(() => { h.unmount(); h.dispose(); clock.setMyMessagesClock(null); clock.setMyMessagesTimers(null); });
  const screens = new Map();
  const stop = h.load("client/my-messages-screen-registration.tsx").registerMyMessagesScreen({
    addScreen(screen) { screens.set(screen.id, screen); return () => {}; },
    addSidebarHeaderItem: () => () => {},
  });
  t.after(stop);
  const screen = [...screens.values()][0];
  const draw = () => h.draw({
    type: screen.Component,
    props: {
      ...screenProps,
      theme: { colors: {} },
      layout: { ...screenProps.layout, compact },
      navigation: { openAgent: () => {} },
    },
  });
  const all = (tree, id) => h.nodes(tree, node => node.props.testID === id);
  const one = (tree, id) => all(tree, id)[0];
  return { h, draw, all, one };
}

async function openWeek(f) {
  let tree = f.draw();
  await flush();
  tree = f.draw();
  f.one(tree, "my-messages-week-toggle").props.onPress();
  tree = f.draw();
  await flush();
  return f.draw();
}

test("the week view offers a chip per project and filters only the screen", async t => {
  const f = fixture(t, {
    byDay: {
      "2026-11-30": [
        decision({ at: at("2026-11-30", 9), agentId: "agent-a", title: "Plan talk", questionTitle: "Which plan?", projectRoot: CLEAR_CHAT_ROOT }),
        decision({
          at: at("2026-11-30", 10), agentId: "agent-b", title: "Design talk",
          question: 2, questionTitle: "Which color?", letter: "B", optionText: "Blue", text: "2B",
          projectRoot: PAYMENTS_ROOT,
        }),
      ],
      "2026-12-01": [
        decision({ at: at("2026-12-01", 9), agentId: "agent-c", title: "Unknown talk", questionTitle: "Which file?" }),
      ],
    },
  });
  let tree = await openWeek(f);
  assert.equal(f.h.text(f.one(tree, "my-messages-week-count")), "Decisions this week: 3");
  assert.equal(f.h.text(f.one(tree, "my-messages-week-conversation-title")), "Plan talk");
  assert.equal(f.h.text(f.one(tree, "my-messages-week-conversation-project")).trim(), "· clear-chat",
    "a conversation names its project beside the title");
  const chips = f.all(tree, "my-messages-week-project-chip");
  assert.equal(chips.length, 3, "two projects and Other");
  const labels = chips.map(node => f.h.text(node));
  assert.ok(labels.some(label => label.startsWith("clear-chat")), labels.join(" | "));
  assert.ok(labels.some(label => label.startsWith("payments")), labels.join(" | "));
  assert.ok(labels.some(label => label.startsWith("Other")), labels.join(" | "));
  assert.ok(f.h.text(f.one(tree, "my-messages-week-project-all")).startsWith("All 3"));

  f.one(tree, "my-messages-week-copy-markdown").props.onPress();
  await flush();
  const markdownBefore = f.h.copies.at(-1);
  f.one(tree, "my-messages-week-copy-csv").props.onPress();
  await flush();
  const csvBefore = f.h.copies.at(-1);

  const chip = label => f.all(tree, "my-messages-week-project-chip").find(node => f.h.text(node).startsWith(label));
  chip("clear-chat").props.onPress();
  tree = f.draw();
  let body = f.h.text(f.one(tree, "my-messages-decision-week"));
  assert.ok(body.includes("Which plan?"), body);
  assert.equal(body.includes("Which color?"), false, "another project's row is hidden");
  assert.equal(body.includes("Which file?"), false, "Other is hidden too");
  assert.ok(body.includes("Nov 30"), "the day group stays");
  assert.equal(f.h.text(f.one(tree, "my-messages-week-count")), "Decisions this week: 3", "the count is the unfiltered week");
  assert.equal(chip("clear-chat").props.accessibilityState.selected, true);
  assert.equal(f.one(tree, "my-messages-week-project-all").props.accessibilityState.selected, false);

  f.one(tree, "my-messages-week-copy-markdown").props.onPress();
  await flush();
  assert.equal(f.h.copies.at(-1), markdownBefore, "Markdown keeps every decision while the screen is filtered");
  f.one(tree, "my-messages-week-copy-csv").props.onPress();
  await flush();
  assert.equal(f.h.copies.at(-1), csvBefore, "CSV keeps every decision while the screen is filtered");

  f.one(tree, "my-messages-week-project-all").props.onPress();
  tree = f.draw();
  body = f.h.text(f.one(tree, "my-messages-decision-week"));
  assert.ok(body.includes("Which color?"), body);
  assert.ok(body.includes("Which file?"), body);

  const other = f.all(tree, "my-messages-week-project-chip").find(node => f.h.text(node).startsWith("Other"));
  other.props.onPress();
  tree = f.draw();
  body = f.h.text(f.one(tree, "my-messages-decision-week"));
  assert.ok(body.includes("Which file?"), body);
  assert.equal(body.includes("Which plan?"), false);
  assert.equal(body.includes("Design talk"), false);
});

test("a long conversation title leaves the project label outside its truncating line", async t => {
  const longTitle = "Plan the release cutover and the rollback window before Friday";
  const f = fixture(t, {
    byDay: {
      "2026-11-30": [
        decision({ at: at("2026-11-30", 9), agentId: "agent-a", title: longTitle, projectRoot: CLEAR_CHAT_ROOT }),
      ],
    },
  });
  const tree = await openWeek(f);
  const conversation = f.one(tree, "my-messages-week-conversation");
  const texts = f.h.nodes(conversation, node => node.type === "Text").map(node => f.h.text(node));
  assert.equal(
    texts.some(value => value.includes(longTitle) && value.includes("clear-chat")),
    false,
    "no one-line text holds the title and the project together, so truncating the title cannot hide the project",
  );

  const titleNode = f.one(tree, "my-messages-week-conversation-title");
  assert.equal(f.h.text(titleNode), longTitle);
  assert.equal(titleNode.props.numberOfLines, 1, "the title keeps its single truncating line");
  assert.equal(titleNode.props.style.flexShrink, 1, "the title is the part that gives way");
  assert.equal(titleNode.props.style.minWidth, 0, "the title may shrink below its own text width");

  const projectNode = f.one(tree, "my-messages-week-conversation-project");
  assert.equal(f.h.text(projectNode).trim(), "· clear-chat");
  assert.equal(projectNode.props.style.flexShrink, 0, "the project label keeps its width");
  assert.equal(projectNode.props.numberOfLines, undefined, "the label is not itself cut to one line");
  assert.ok(
    f.h.text(conversation).replace(/\n/g, "").includes(`${longTitle} · clear-chat`),
    "the title and the label still read as one line",
  );
});

function crowdedWeek() {
  return {
    "2026-11-30": [
      decision({ projectRoot: CLEAR_CHAT_ROOT }),
      decision({
        at: at("2026-11-30", 10), agentId: "agent-b", title: "Design talk",
        questionTitle: "Which color?", projectRoot: PAYMENTS_ROOT,
      }),
      decision({
        at: at("2026-11-30", 11), agentId: "agent-c", title: "Deploy talk",
        questionTitle: "Which region?", projectRoot: "/Users/dev/code/storefront",
      }),
      decision({
        at: at("2026-11-30", 12), agentId: "agent-d", title: "Infra talk",
        questionTitle: "Which cluster?", projectRoot: "/Users/dev/code/infra",
      }),
      decision({
        at: at("2026-11-30", 13), agentId: "agent-e", title: "Ops talk",
        questionTitle: "Which runbook?", projectRoot: "/Users/dev/code/ops",
      }),
    ],
  };
}

test("narrow: the project chips wrap so every project is visible without sideways scrolling", async t => {
  const f = fixture(t, { compact: true, byDay: crowdedWeek() });
  let tree = await openWeek(f);
  const week = f.one(tree, "my-messages-decision-week");
  assert.equal(f.h.nodes(week, node => node.props.horizontal === true).length, 0,
    "the compact week has no horizontal scroller");
  const row = f.one(tree, "my-messages-week-project-chips");
  assert.equal(row.type, "View");
  assert.equal(row.props.accessibilityLabel, "Filter by project");
  assert.equal(row.props.style.flexDirection, "row");
  assert.equal(row.props.style.flexWrap, "wrap");
  assert.equal(row.props.style.gap, 6);
  const chips = f.all(tree, "my-messages-week-project-chip");
  assert.equal(chips.length, 5, "a crowded week still draws one chip per project");
  for (const chip of chips) {
    assert.equal(chip.props.style.maxWidth, "100%", "a long project name stays within the row");
    assert.ok(chip.props.style.minHeight >= 44, "each wrapped chip keeps a 44 px target");
    assert.match(f.h.text(chip), / \d+$/, "the label and its count stay whole");
  }

  const chip = label => f.all(tree, "my-messages-week-project-chip").find(node => f.h.text(node).startsWith(label));
  chip("payments").props.onPress();
  tree = f.draw();
  let body = f.h.text(f.one(tree, "my-messages-decision-week"));
  assert.ok(body.includes("Which color?"), body);
  assert.equal(body.includes("Which plan?"), false, "another project's row is hidden");
  assert.equal(body.includes("Which region?"), false);
  assert.equal(f.all(tree, "my-messages-week-project-chip").length, 5,
    "filtering keeps every chip within reach");
  assert.equal(chip("payments").props.accessibilityState.selected, true);

  f.one(tree, "my-messages-week-project-all").props.onPress();
  tree = f.draw();
  body = f.h.text(f.one(tree, "my-messages-decision-week"));
  assert.ok(body.includes("Which plan?"), body);
  assert.ok(body.includes("Which color?"), body);
});

test("wide: the project chips wrap so every project is visible without sideways scrolling", async t => {
  const f = fixture(t, { compact: false, byDay: crowdedWeek() });
  let tree = await openWeek(f);
  const week = f.one(tree, "my-messages-decision-week");
  assert.equal(f.h.nodes(week, node => node.props.horizontal === true).length, 0,
    "the wide week has no horizontal scroller");
  const row = f.one(tree, "my-messages-week-project-chips");
  assert.equal(row.type, "View");
  assert.equal(row.props.accessibilityLabel, "Filter by project");
  assert.equal(row.props.style.flexDirection, "row");
  assert.equal(row.props.style.flexWrap, "wrap");
  assert.equal(row.props.style.gap, 6);
  const chips = f.all(tree, "my-messages-week-project-chip");
  assert.equal(chips.length, 5, "a crowded week still draws one chip per project");
  for (const chip of chips) {
    assert.equal(chip.props.style.maxWidth, "100%", "a long project name stays within the row");
    assert.equal(chip.props.style.minHeight, 32, "wide chips keep their original height");
    assert.equal(chip.props.style.flexShrink, 0, "a chip keeps its own width and the row wraps");
    assert.match(f.h.text(chip), / \d+$/, "the label and its count stay whole");
    const label = f.h.nodes(chip, node => node.type === "Text")[0];
    assert.equal(label.props.numberOfLines, 1, "an overlong project name ends in an ellipsis");
  }

  f.one(tree, "my-messages-week-copy-markdown").props.onPress();
  await flush();
  const markdownBefore = f.h.copies.at(-1);
  f.one(tree, "my-messages-week-copy-csv").props.onPress();
  await flush();
  const csvBefore = f.h.copies.at(-1);
  assert.match(markdownBefore, /Which plan\?/);
  assert.match(markdownBefore, /Which color\?/);

  const chip = label => f.all(tree, "my-messages-week-project-chip").find(node => f.h.text(node).startsWith(label));
  chip("payments").props.onPress();
  tree = f.draw();
  let body = f.h.text(f.one(tree, "my-messages-decision-week"));
  assert.ok(body.includes("Which color?"), body);
  assert.equal(body.includes("Which plan?"), false, "another project's row is hidden");
  assert.equal(body.includes("Which region?"), false);
  assert.equal(f.all(tree, "my-messages-week-project-chip").length, 5,
    "filtering keeps every chip within reach");
  assert.equal(chip("payments").props.accessibilityState.selected, true);
  assert.equal(f.h.text(f.one(tree, "my-messages-week-count")), "Decisions this week: 5",
    "the count is the unfiltered week");

  f.one(tree, "my-messages-week-copy-markdown").props.onPress();
  await flush();
  assert.equal(f.h.copies.at(-1), markdownBefore, "Markdown keeps every decision while the screen is filtered");
  f.one(tree, "my-messages-week-copy-csv").props.onPress();
  await flush();
  assert.equal(f.h.copies.at(-1), csvBefore, "CSV keeps every decision while the screen is filtered");

  f.one(tree, "my-messages-week-project-all").props.onPress();
  tree = f.draw();
  body = f.h.text(f.one(tree, "my-messages-decision-week"));
  assert.ok(body.includes("Which plan?"), body);
  assert.ok(body.includes("Which color?"), body);
});

test("wide: a long project name is capped at the full row and ends in an ellipsis", async t => {
  const longProject = "an-extraordinarily-long-repository-name-for-the-weekly-project-chips";
  const f = fixture(t, {
    compact: false,
    byDay: {
      "2026-11-30": [
        decision({ at: at("2026-11-30", 9), agentId: "agent-a", projectRoot: `/Users/dev/code/${longProject}` }),
      ],
    },
  });
  const tree = await openWeek(f);
  const chip = f.all(tree, "my-messages-week-project-chip").find(node => f.h.text(node).startsWith(longProject));
  assert.ok(chip, "the chip shows the project name");
  assert.equal(f.h.text(chip), `${longProject} 1`, "the label and its count stay whole");
  assert.equal(chip.props.style.maxWidth, "100%", "the chip cannot grow past the row");
  const label = f.h.nodes(chip, node => node.type === "Text")[0];
  assert.equal(label.props.numberOfLines, 1, "the long name is cut to one line with an ellipsis");
});
