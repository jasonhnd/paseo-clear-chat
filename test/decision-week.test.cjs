const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const week = tsModules.load(join(repositoryRoot, "shared/decision-week.ts"));
const loads = tsModules.load(join(repositoryRoot, "client/my-messages-decision-week.ts"));
const localDay = tsModules.load(join(repositoryRoot, "shared/local-day.ts"));

const FROZEN = new Date(2026, 11, 3, 12).getTime();
const DAY = "2026-12-03";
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

function dayInput(day, decisions) {
  return { day, decisions };
}

test("a week runs Monday to Sunday and the boundary follows the local clock", () => {
  const sunday = new Date(2026, 11, 6, 23, 59).getTime();
  const monday = new Date(2026, 11, 7, 0, 0).getTime();
  assert.equal(localDay.localDateKey(sunday), "2026-12-06");
  assert.equal(localDay.localDateKey(monday), "2026-12-07");
  assert.equal(week.weekStartOf(localDay.localDateKey(sunday)), "2026-11-30");
  assert.equal(week.weekStartOf(localDay.localDateKey(monday)), "2026-12-07");
  assert.deepEqual(week.weekDaysOf("2026-11-30"), [
    "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03",
    "2026-12-04", "2026-12-05", "2026-12-06",
  ]);
});

test("a week key never moves forward past the current week", () => {
  assert.equal(week.canGoToNextWeek("2026-11-30", "2026-12-03"), false);
  assert.equal(week.canGoToNextWeek("2026-11-23", "2026-12-03"), true);
  assert.equal(week.canGoToNextWeek("2026-12-07", "2026-12-03"), false);
  assert.equal(week.shiftWeekKey("2026-11-30", -1), "2026-11-23");
  assert.equal(week.shiftWeekKey("2026-11-30", 1), "2026-12-07");
});

test("grouping reads days in order, keeps conversations together and sorts each by time", () => {
  const late = decision({ at: at("2026-12-01", 11), agentId: "agent-a" });
  const early = decision({ at: at("2026-12-01", 8), agentId: "agent-a", question: 2, text: "2B", letter: "B", optionText: "Pro" });
  const other = decision({ at: at("2026-12-01", 9), agentId: "agent-b", title: "Design talk" });
  const first = decision({ at: at("2026-11-30", 23, 59) });
  const groups = week.groupDecisionWeek(
    [dayInput("2026-12-01", [late, other, early]), dayInput("2026-11-30", [first])],
    day => day,
  );
  assert.deepEqual(groups.map(group => group.day), ["2026-11-30", "2026-12-01"]);
  assert.deepEqual(groups[1].conversations.map(group => group.agentId), ["agent-a", "agent-b"]);
  assert.deepEqual(groups[1].conversations[0].decisions.map(row => row.at), [early.at, late.at]);
  assert.deepEqual(groups[1].decisions.map(row => row.at), [early.at, late.at, other.at],
    "the flat order keeps a conversation's decisions together");
  assert.equal(groups[0].heading, "2026-11-30");
});

test("the Markdown export has a week heading, a heading per day and one item per decision", () => {
  const groups = week.groupDecisionWeek([
    dayInput("2026-11-30", [
      decision({ note: "keep it", optionText: "Basic" }),
      decision({
        at: at("2026-11-30", 10), agentId: "agent-b", title: "Design talk",
        question: 2, questionTitle: "Which color?", letter: "B", optionText: null,
        unmatched: true, text: "2B",
      }),
    ]),
    dayInput("2026-12-01", [
      decision({ at: at("2026-12-01", 9), optionText: "line one\nline two" }),
    ]),
  ], day => day === "2026-11-30" ? "Nov 30 Mon" : "Dec 1 Tue");
  const markdown = week.formatWeekMarkdown(
    { title: "Week of Nov 30–Dec 6", untitled: "Untitled conversation", days: groups },
    {
      chose: (letter, text) => `chose ${letter}: ${text}`,
      unmatched: answer => `answered ${answer} (question not matched)`,
      note: note => `added: ${note}`,
    },
  );
  assert.equal(markdown, [
    "# Week of Nov 30–Dec 6",
    "",
    "## Nov 30 Mon",
    "",
    "- Plan talk — Which plan? — chose A: Basic — added: keep it",
    "- Design talk — Which color? — answered 2B (question not matched)",
    "",
    "## Dec 1 Tue",
    "",
    "- Plan talk — Which plan? — chose A: line one line two",
    "",
  ].join("\n"));
});

test("the CSV export quotes commas, quotes and line breaks and keeps full-width text intact", () => {
  const groups = week.groupDecisionWeek([
    dayInput("2026-12-01", [
      decision({
        at: at("2026-12-01", 9, 5),
        title: "Plan, talk",
        questionTitle: "Say \"yes\"",
        optionText: "line1\nline2",
        note: "全角，メモ",
      }),
    ]),
  ], day => day);
  const csv = week.formatWeekCsv({ days: groups, untitled: "Untitled conversation" });
  assert.equal(csv, [
    "date,time,conversation,question,letter,option,note",
    "2026-12-01,09:05,\"Plan, talk\",\"Say \"\"yes\"\"\",A,\"line1",
    "line2\",全角，メモ",
    "",
  ].join("\n"));
  assert.ok(csv.includes(",全角，メモ"), "a full-width comma is text, not a delimiter");
});

test("loading a week reads Monday through today and names the days it could not read", async () => {
  const calls = [];
  const history = {
    async day(day) {
      calls.push(day);
      if (day === "2026-12-01") return { status: "error" };
      if (day === "2026-12-02") return {
        status: "ready",
        snapshot: { rows: [], directoryPartial: false, fromCache: 0 },
      };
      return {
        status: "ready",
        snapshot: { rows: [], directoryPartial: false, fromCache: 0, decisions: [decision()] },
      };
    },
  };
  const loaded = await loads.loadDecisionWeek(history, "2026-11-30", "2026-12-03");
  assert.deepEqual(calls, ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]);
  assert.deepEqual(loaded.failedDays, ["2026-12-01"]);
  assert.deepEqual(loaded.unknownDays, ["2026-12-02"]);
  assert.equal(loaded.complete, false);
  assert.deepEqual(loaded.days.map(day => day.day), ["2026-11-30", "2026-12-03"]);
});

function agent(id, title) {
  return {
    id, title, updatedAt: new Date(at(DAY, 10)).toISOString(),
    lastUserMessageAt: new Date(at(DAY, 10)).toISOString(), labels: {},
  };
}

function dayResult(decisions) {
  return {
    rows: [],
    counted: [],
    directoryPartial: false,
    fromCache: 0,
    decisions,
  };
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
  const { locale = "en", compact = false, byDay = {}, failedDays = [], unknownDays = [] } = options;
  const opened = [];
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
      days: [{ day: DAY, count: 2 }],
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
    day: async input => {
      if (failedDays.includes(input.day)) return { status: "error" };
      if (unknownDays.includes(input.day)) {
        return { status: "ready", snapshot: { rows: [], directoryPartial: false, fromCache: 0 } };
      }
      return dayResult(byDay[input.day] ?? []);
    },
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
      navigation: { openAgent: input => opened.push(input) },
    },
  });
  const all = (tree, id) => h.nodes(tree, node => node.props.testID === id);
  const one = (tree, id) => all(tree, id)[0];
  return { h, draw, all, one, opened };
}

test("the week view sits beside the decisions filter and opens the conversation of a row", async t => {
  const { h, draw, all, one, opened } = fixture(t, {
    byDay: {
      "2026-11-30": [
        decision({ note: "keep it" }),
        decision({ at: at("2026-11-30", 10), agentId: "agent-b", title: "Design talk" }),
      ],
    },
  });
  let tree = draw();
  await flush();
  tree = draw();
  assert.equal(all(tree, "my-messages-decision-week").length, 0, "the week view starts closed");
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(one(tree, "my-messages-decision-week"));
  assert.ok(h.text(one(tree, "my-messages-week-count")).includes("Decisions this week: 2"), h.text(one(tree, "my-messages-week-count")));
  const body = h.text(one(tree, "my-messages-decision-week"));
  for (const expected of ["Plan talk", "Which plan?", "You chose A: Basic", "Added: keep it", "Design talk"]) {
    assert.ok(body.includes(expected), `${expected} missing from ${body}`);
  }
  assert.equal(one(tree, "my-messages-week-next").props.disabled, true, "the current week has no next week");
  one(tree, "my-messages-decision-body").props.onPress();
  assert.deepEqual(opened, [{ agentId: "agent-a", serverId: "host" }]);
});

test("the week view draws one row for a change and names the answer it replaced", async t => {
  const monday = decision({ at: at("2026-11-30", 10), key: "key-b" });
  const tuesday = decision({
    at: at("2026-12-01", 9), key: "key-c", letter: "C", optionText: "Enterprise",
    text: "Change to: 1C", supersedes: "key-b", changedFrom: { letter: "B", at: monday.at },
  });
  monday.supersededBy = { key: tuesday.key, letter: "C", at: tuesday.at };
  const { h, draw, one } = fixture(t, { byDay: { "2026-11-30": [monday], "2026-12-01": [tuesday] } });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.equal(h.text(one(tree, "my-messages-week-count")), "Decisions this week: 1",
    "the change is one decision, not two");
  const body = h.text(one(tree, "my-messages-decision-week"));
  assert.ok(body.includes("changed from B · Mon"), body);
  assert.ok(body.includes("You chose C: Enterprise"), body);
  assert.equal(body.includes("You chose B: Pro"), false, "the replaced Monday row is not drawn");
  one(tree, "my-messages-week-copy-csv").props.onPress();
  await flush();
  const csv = h.copies.at(-1);
  assert.equal(csv.split("\n").filter(line => line.startsWith("2026-")).length, 1, csv);
  assert.ok(csv.includes(",C,Enterprise,"), csv);
});

test("the week arrows move one week back and stop offering the current week's next", async t => {
  const { draw, one } = fixture(t, { byDay: {} });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.equal(one(tree, "my-messages-week-next").props.disabled, true);
  one(tree, "my-messages-week-prev").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.equal(one(tree, "my-messages-week-next").props.disabled, false, "an older week can move forward again");
  assert.ok(one(tree, "my-messages-week-count"));
});

test("the week view uses the same decision outcome line", async t => {
  const { h, draw, one } = fixture(t, { byDay: { "2026-11-30": [decision({ outcome: {
    kind: "completed", turnId: "turn", at: FROZEN, files: 1, filePaths: ["done.ts"], commands: 0, failed: 0, failedCommands: 0,
  } })] } });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  draw();
  await flush();
  assert.equal(h.text(one(draw(), "my-messages-decision-outcome")), "Changed: done.ts");
});

test("an empty week says nothing has been decided and disables both copy controls", async t => {
  const { h, draw, one } = fixture(t, { byDay: {} });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-week-empty")).includes("Nothing has been decided this week yet"));
  assert.equal(one(tree, "my-messages-week-copy-markdown").props.disabled, true);
  assert.equal(one(tree, "my-messages-week-copy-csv").props.disabled, true);
  one(tree, "my-messages-week-copy-markdown").props.onPress?.();
  await flush();
  assert.equal(h.copies.length, 0, "a disabled control copies nothing");
});

test("the copy controls copy Markdown and CSV and show the existing Copied feedback", async t => {
  const { h, draw, one } = fixture(t, {
    byDay: { "2026-11-30": [decision({ note: "keep it" })] },
  });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-copy-markdown").props.onPress();
  await flush();
  assert.equal(h.copies.length, 1);
  assert.ok(h.copies[0].startsWith("# Week of"), h.copies[0]);
  assert.ok(h.copies[0].includes("\n## Nov 30 Mon\n"), h.copies[0]);
  assert.ok(h.copies[0].includes("- Plan talk — Which plan? — chose A: Basic — added: keep it"), h.copies[0]);
  assert.equal(h.toasts.at(-1), "Copied");
  one(tree, "my-messages-week-copy-csv").props.onPress();
  await flush();
  assert.ok(h.copies[1].startsWith("date,time,conversation,question,letter,option,note\n"), h.copies[1]);
  assert.ok(h.copies[1].includes("2026-11-30,09:05,Plan talk,Which plan?,A,Basic,keep it"), h.copies[1]);
});

test("a day the week view could not read marks the week as short", async t => {
  const { h, draw, one } = fixture(t, { byDay: {}, failedDays: ["2026-12-01"] });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(
    h.text(one(tree, "my-messages-week-partial")).includes("Some days could not be read"),
    h.text(one(tree, "my-messages-week-partial")),
  );
});

test("the week view renders in the compact layout", async t => {
  const { h, draw, one } = fixture(t, {
    compact: true,
    byDay: { "2026-11-30": [decision()] },
  });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-week-toggle").props.onPress();
  tree = draw();
  await flush();
  tree = draw();
  assert.ok(one(tree, "my-messages-decision-week"));
  assert.equal(h.text(one(tree, "my-messages-week-count")), "Decisions this week: 1");
  assert.equal(one(tree, "my-messages-week-copy-markdown").props.disabled, false);
  assert.ok(h.text(one(tree, "my-messages-week-day")).includes("Nov 30"));
});

test("the week view and its export copy are translated in every locale", async t => {
  const resources = Object.fromEntries(["en", "zh-CN", "ja"].map(locale => [locale, require(`../client/locales/${locale}.json`)]));
  for (const locale of ["en", "zh-CN", "ja"]) {
    const decisions = resources[locale].myMessages.decisions;
    for (const key of ["week", "weekPrev", "weekNext", "weekCount", "weekEmpty", "weekLoading", "weekPartial", "copyMarkdown", "copyCsv", "markdownTitle"]) {
      assert.equal(typeof decisions[key], "string", `${locale}.${key}`);
      assert.match(decisions[key], /\S/);
    }
  }
  assert.equal(resources["zh-CN"].myMessages.decisions.week, "这一周");
  assert.equal(resources["zh-CN"].myMessages.decisions.weekCount, "这周定了 {{count}} 件");
  assert.equal(resources["zh-CN"].myMessages.decisions.weekEmpty, "这周还没有定过的事");
  assert.equal(resources["zh-CN"].myMessages.decisions.copyMarkdown, "复制为 Markdown");
  assert.equal(resources["zh-CN"].myMessages.decisions.copyCsv, "复制为 CSV");
  assert.equal(resources["zh-CN"].myMessages.decisions.markdownTitle, "这一周：{{range}}");
  assert.match(resources.ja.myMessages.decisions.markdownTitle, /今週：/);

  const zh = fixture(t, {
    locale: "zh-CN",
    byDay: { "2026-11-30": [decision()] },
  });
  let tree = zh.draw();
  await flush();
  tree = zh.draw();
  assert.equal(zh.h.text(zh.one(tree, "my-messages-week-toggle")), "这一周");
  zh.one(tree, "my-messages-week-toggle").props.onPress();
  tree = zh.draw();
  await flush();
  tree = zh.draw();
  assert.equal(zh.h.text(zh.one(tree, "my-messages-week-count")), "这周定了 1 件");
  zh.one(tree, "my-messages-week-copy-markdown").props.onPress();
  await flush();
  assert.ok(zh.h.copies[0].startsWith("# 这一周："), zh.h.copies[0]);
  assert.ok(zh.h.copies[0].includes("选了 A：Basic"), zh.h.copies[0]);
  assert.equal(zh.h.text(zh.one(tree, "my-messages-week-copy-markdown")), "复制为 Markdown");

  const ja = fixture(t, { locale: "ja", byDay: {} });
  let jaTree = ja.draw();
  await flush();
  jaTree = ja.draw();
  assert.equal(ja.h.text(ja.one(jaTree, "my-messages-week-toggle")), "今週");
  ja.one(jaTree, "my-messages-week-toggle").props.onPress();
  jaTree = ja.draw();
  await flush();
  jaTree = ja.draw();
  assert.equal(ja.h.text(ja.one(jaTree, "my-messages-week-empty")), "今週はまだ何も決めていません");
  assert.equal(ja.h.text(ja.one(jaTree, "my-messages-week-copy-csv")), "CSV としてコピー");
});
