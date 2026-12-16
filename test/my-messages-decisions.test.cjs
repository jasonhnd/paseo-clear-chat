const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const FROZEN = new Date(2026, 2, 15, 12).getTime();
const settle = () => new Promise(resolve => setImmediate(resolve));
const flush = async () => { await settle(); await settle(); await settle(); };

const DAY = "2026-03-15";

function at(hour, minute = 0) {
  return new Date(2026, 2, 15, hour, minute).getTime();
}

function agent(id, title) {
  return {
    id, title, updatedAt: new Date(at(10)).toISOString(),
    lastUserMessageAt: new Date(at(10)).toISOString(), labels: {},
  };
}

function daysResult(extras = {}) {
  return {
    days: [{ day: DAY, count: 2 }],
    firstDay: DAY,
    lastDay: DAY,
    fastConversations: 1,
    slowConversationIds: [],
    skippedDatabases: [],
    directoryPartial: false,
    fromCache: 0,
    readMs: 3,
    ...extras,
  };
}

function decision(overrides = {}) {
  return {
    at: at(9, 5),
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

function dayResult(decisions, extras = {}) {
  const rows = [
    { agentId: "agent-a", at: at(9), text: "1A" },
    { agentId: "agent-a", at: at(10), text: "something else entirely" },
  ];
  return {
    rows,
    counted: [],
    directoryPartial: false,
    fromCache: 0,
    decisions,
    ...extras,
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
  const {
    decisions = [decision()], decisionsKnown = true, dayDecisionsKnown = true, locale = "en", compact = false,
    decisionBackfill, decisionPartial = false, excludedDecisions = [],
    firstDay = DAY, extraDecisionDays = [],
  } = options;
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
    days: async () => daysResult({
      ...(firstDay === DAY ? {} : {
        firstDay,
        days: [{ day: firstDay, count: 1 }, { day: DAY, count: 2 }],
      }),
      ...(decisionsKnown ? {
        decisionDays: [
          ...(decisions.length > 0 ? [{ day: DAY, count: decisions.length }] : []),
          ...extraDecisionDays,
        ],
      } : {}),
      ...(decisionBackfill === undefined ? {} : { decisionBackfill }),
      ...(decisionPartial ? { decisionPartial: true } : {}),
    }),
    day: async () => dayResult(decisions, {
      ...(dayDecisionsKnown ? {} : { decisions: undefined }),
      excludedDecisions,
    }),
  };
  const h = createToolHarness("web", { paseo, ui: { SidebarRow: "Host.SidebarRow" }, historyRpc, locale, preferences: { ...BASE_PREFERENCES } });
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesClock(() => FROZEN);
  clock.setMyMessagesTimers({ set() { throw new Error("Calendar reads must not schedule timers"); }, clear() {} });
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

test("the toggle swaps the day's messages for its decisions and back", async t => {
  const { h, draw, all, one } = fixture(t);
  let tree = draw();
  await flush();
  tree = draw();
  assert.ok(one(tree, "my-messages-screen-list"), "the day starts as a message list");
  assert.equal(all(tree, "my-messages-decision-card").length, 0);
  assert.equal(String(one(tree, "my-messages-decisions-toggle").props.accessibilityLabel), "Only decisions");

  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  assert.equal(all(tree, "my-messages-screen-list").length, 0, "the message list is gone");
  assert.equal(all(tree, "my-messages-decision-card").length, 1);
  const onToggle = one(tree, "my-messages-decisions-toggle");
  assert.equal(String(onToggle.props.accessibilityLabel), "Only decisions",
    "the switch keeps one label when it is on");
  assert.equal(onToggle.props.accessibilityState.checked, true, "the switch reports itself as on");
  assert.ok(h.text(onToggle).startsWith("✓ "), `the visible label carries the check mark: ${h.text(onToggle)}`);
  const text = h.text(one(tree, "my-messages-decision-card"));
  for (const expected of ["09:05", "Plan talk", "Which plan?", "You chose A: Basic"]) {
    assert.ok(text.includes(expected), `${expected} missing from ${text}`);
  }

  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  assert.ok(one(tree, "my-messages-screen-list"), "turning the toggle off brings the message list back");
  const offToggle = one(tree, "my-messages-decisions-toggle");
  assert.equal(String(offToggle.props.accessibilityLabel), "Only decisions", "the label is the same off");
  assert.equal(offToggle.props.accessibilityState.checked, false, "the switch reports itself as off");
  assert.equal(h.text(offToggle), "Only decisions", "the check mark leaves with the switch");
});

test("What I said decision cards show question titles as plain text", async t => {
  const titles = [
    "Which *cache* should the storefront keep?",
    "Run `code` and read the [guide](https://example.com)?",
    "Which plan?",
  ];
  const { draw, all, one } = fixture(t, {
    decisions: titles.map((questionTitle, index) => decision({ questionTitle, at: at(9, 7 - index) })),
  });
  draw();
  await flush();
  one(draw(), "my-messages-decisions-toggle").props.onPress();
  const questions = all(draw(), "my-messages-decision-question");
  assert.deepEqual(questions.map(question => question.props.children), [
    "Which cache should the storefront keep?", "Run code and read the guide?", "Which plan?",
  ]);
  assert.deepEqual(questions.map(question => question.props.numberOfLines), [2, 2, 2]);
});

test("the copy control copies the dated line with the conversation and the choice", async t => {
  const { h, draw, all, one } = fixture(t);
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  one(tree, "my-messages-decision-copy").props.onPress();
  await flush();
  assert.deepEqual(h.copies, ["2026-03-15 09:05 〈Plan talk〉 Which plan? chose A: Basic"]);
  assert.equal(h.toasts.at(-1), "Copied");
  assert.equal(all(tree, "my-messages-decision-copy").length, 1);
});

test("the day view shows the outcome below the decision", async t => {
  const { h, draw, one } = fixture(t, { decisions: [decision({ outcome: { kind: "inProgress" } })] });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  const body = one(draw(), "my-messages-decision-body");
  assert.match(h.text(body), /You chose A: Basic\nIn progress$/);
});

test("pressing the card opens the conversation", async t => {
  const { draw, one, opened } = fixture(t);
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  one(tree, "my-messages-decision-body").props.onPress();
  assert.deepEqual(opened, [{ agentId: "agent-a", serverId: "host" }]);
});

test("an unmatched answer says the question was not matched", async t => {
  const { h, draw, one } = fixture(t, {
    decisions: [decision({ question: 3, questionTitle: null, letter: "C", optionText: null, note: null, unmatched: true, text: "3C" })],
  });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  const text = h.text(one(tree, "my-messages-decision-card"));
  assert.ok(text.includes("Answered 3C (question not matched)"), text);
  assert.equal(one(tree, "my-messages-decision-choice"), undefined);
});

test("a long option is cut to two lines and can be opened", async t => {
  const long = { ...decision(), optionText: "Basic plan with a long explanation ".repeat(8) };
  const { draw, one } = fixture(t, { decisions: [long] });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  assert.equal(one(tree, "my-messages-decision-choice").props.numberOfLines, 2);
  one(tree, "my-messages-decision-expand").props.onPress();
  tree = draw();
  assert.equal(one(tree, "my-messages-decision-choice").props.numberOfLines, undefined);
});

test("a day with a decision gets a mark and the month summary counts it", async t => {
  const { h, draw, all, one } = fixture(t);
  let tree = draw();
  await flush();
  tree = draw();
  assert.equal(all(tree, "my-messages-calendar-decision-mark").length, 1,
    "one cell carries the decision mark");
  const panel = h.text(one(tree, "my-messages-calendar-month-panel"));
  assert.ok(panel.includes("Decisions this month: 1"), panel);
  assert.equal(String(one(tree, "my-messages-decisions-toggle").props.accessibilityState.checked), "false");
});

test("a month without decisions says zero and marks no cell", async t => {
  const { h, draw, all, one } = fixture(t, { decisions: [] });
  let tree = draw();
  await flush();
  tree = draw();
  assert.equal(all(tree, "my-messages-calendar-decision-mark").length, 0);
  assert.ok(h.text(one(tree, "my-messages-calendar-month-panel")).includes("Decisions this month: 0"));
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-decision-list")).includes("No decisions on this day"));
});

test("a host that does not report decisions says so instead of calling the day empty", async t => {
  const { h, draw, one } = fixture(t, { decisions: [], decisionsKnown: false, dayDecisionsKnown: false });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  const text = h.text(one(tree, "my-messages-decision-list"));
  assert.ok(text.includes("Decisions are not available right now."), text);
  assert.equal(text.includes("No decisions on this day"), false);
});

test("a day the sweep still covers says so instead of looking empty", async t => {
  const { h, draw, one } = fixture(t, {
    decisions: [],
    decisionBackfill: { fromDay: "2026-03-01", pendingThroughDay: "2026-03-20" },
  });
  let tree = draw();
  await flush();
  tree = draw();
  assert.equal(one(tree, "my-messages-decisions-backfill"), undefined, "the hint is only for the decisions view");
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-decisions-backfill")).includes("Still recording the decisions from these days"));
  assert.equal(one(tree, "my-messages-decisions-empty"), undefined, "the day is not called empty while it is being filled");
});

test("a finished sweep shows no hint", async t => {
  const { draw, one } = fixture(t, {
    decisions: [],
    decisionBackfill: { fromDay: "2026-03-01", pendingThroughDay: null },
  });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  assert.equal(one(tree, "my-messages-decisions-backfill"), undefined);
});

test("a day outside the sweep's range shows no hint", async t => {
  const { draw, one } = fixture(t, {
    decisions: [],
    decisionBackfill: { fromDay: "2026-03-20", pendingThroughDay: "2026-03-30" },
  });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  assert.equal(one(tree, "my-messages-decisions-backfill"), undefined);
});

test("a month the sweep still covers shows its decision count as a lower bound", async t => {
  const { h, draw, one } = fixture(t, {
    decisionBackfill: { fromDay: "2026-03-01", pendingThroughDay: "2026-03-20" },
  });
  let tree = draw();
  await flush();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-calendar-month-decisions")).includes("Decisions this month: 1+"),
    h.text(one(tree, "my-messages-calendar-month-decisions")));
});

test("unread conversations say the decision list may be short", async t => {
  const { h, draw, one } = fixture(t, { decisionPartial: true });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-decisions-partial")).includes("some decisions may be missing"));
});

test("a finished sweep takes the plus off the month count", async t => {
  const { h, draw, one } = fixture(t, {
    decisionBackfill: { fromDay: "2026-03-01", pendingThroughDay: null },
  });
  let tree = draw();
  await flush();
  tree = draw();
  assert.ok(h.text(one(tree, "my-messages-calendar-month-decisions")).includes("Decisions this month: 1"),
    "the count is exact once the sweep is done");
  assert.equal(h.text(one(tree, "my-messages-calendar-month-decisions")).includes("+"), false);
});

test("the newer sentences are in every locale", () => {
  const resources = Object.fromEntries(["en", "zh-CN", "ja"].map(locale => [locale, require(`../client/locales/${locale}.json`)]));
  for (const locale of ["en", "zh-CN", "ja"]) {
    const decisions = resources[locale].myMessages.decisions;
    for (const key of ["backfill", "partial", "monthCountPending"]) {
      assert.equal(typeof decisions[key], "string", `${locale}.${key}`);
      assert.match(decisions[key], /\{\{count\}\}|\S/);
    }
  }
  assert.equal(resources["zh-CN"].myMessages.decisions.monthCountPending, "本月拍板 {{count}}+ 次");
  assert.equal(resources["zh-CN"].myMessages.decisions.partial, "有些对话没读全，部分决定可能没记上。");
});

test("the new sentences are in every locale", () => {
  const resources = Object.fromEntries(["en", "zh-CN", "ja"].map(locale => [locale, require(`../client/locales/${locale}.json`)]));
  assert.equal(resources["zh-CN"].myMessages.decisions.only, "只看决定");
  assert.equal(resources["zh-CN"].myMessages.decisions.monthCount, "本月拍板 {{count}} 次");
  assert.equal(resources["zh-CN"].myMessages.decisions.unmatched, "回了 {{answer}}（题目没对上）");
  assert.match(resources.ja.myMessages.decisions.only, /\S/);
  assert.match(resources.en.myMessages.decisions.only, /\S/);
});

test("same-day changes collapse to the latest explicit answer", async t => {
  const [latest, previous] = changeAgain();
  const unrelated = decision({ at: at(13), key: "key-c", question: 2, letter: "C", optionText: "Other" });
  const { h, draw, all, one } = fixture(t, { decisions: [latest, previous, unrelated] });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  const cards = all(tree, "my-messages-decision-card");
  assert.equal(cards.length, 2);
  assert.match(h.text(cards[0]), /Saturday/);
  assert.match(h.text(one(tree, "my-messages-decision-history-count")), /1 more change/);
  assert.equal(h.text(tree).includes("Friday"), false);
  one(tree, "my-messages-decision-history-toggle").props.onPress();
  tree = draw();
  assert.match(h.text(one(tree, "my-messages-decision-history")), /09:00/);
  assert.match(h.text(one(tree, "my-messages-decision-history")), /Friday/);
  one(tree, "my-messages-decision-copy").props.onPress();
  await flush();
  assert.deepEqual(h.copies, ["2026-03-15 12:00 〈Plan talk〉 Which plan? chose A: Saturday"]);
  assert.match(h.text(one(tree, "my-messages-calendar-month-panel")), /Decisions this month: 3/);
});

function changeAgain() {
  const first = decision({ at: at(9), key: "key-b", letter: "B", optionText: "Friday" });
  const second = decision({
    at: at(12), key: "key-a", letter: "A", optionText: "Saturday",
    supersedes: first.key, changedFrom: { letter: "B", at: first.at },
  });
  first.supersededBy = { key: second.key, letter: second.letter, at: second.at };
  return [second, first];
}

test("same-day grouping leaves an unlinked repeat and the excluded section alone", async t => {
  const [latest, previous] = changeAgain();
  const repeat = decision({ at: at(14), key: "key-d", letter: "D", optionText: "No chain" });
  const excluded = decision({ at: at(15), key: "key-e", letter: "E", optionText: "Excluded" });
  const { h, draw, all, one } = fixture(t, { decisions: [latest, previous, repeat], excludedDecisions: [excluded] });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  assert.equal(all(tree, "my-messages-decision-card").length, 2, "the explicit earlier row is folded and the unlinked repeat stays");
  assert.match(h.text(one(tree, "my-messages-decision-history-count")), /1 more change/);
  assert.match(h.text(one(tree, "my-messages-decision-excluded-list")), /Excluded/);
  assert.equal(all(tree, "my-messages-decision-restore").length, 1);
});

test("an explicit change across local midnight and a missing target do not fold rows", async t => {
  const [latest, previous] = changeAgain();
  previous.at = at(0) - 60_000;
  latest.changedFrom.at = previous.at;
  const missing = decision({ at: at(13), key: "missing", supersedes: "absent" });
  const excluded = decision({ at: at(15), key: "key-e", letter: "E", optionText: "Excluded" });
  const { h, draw, all, one } = fixture(t, { decisions: [latest, previous, missing], excludedDecisions: [excluded] });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  const cards = all(tree, "my-messages-decision-card");
  assert.equal(cards.length, 3, "a cross-day earlier answer and an unlinked row stay visible");
  assert.equal(all(tree, "my-messages-decision-history-count").length, 0);
  assert.match(h.text(one(tree, "my-messages-decision-excluded-list")), /Excluded/);
});

for (const [locale, count] of [["en", "2 more changes"], ["zh-CN", "另有 2 次改选"], ["ja", "他 2 回の変更"]]) {
  test(`${locale}: the day shows the localized count and both earlier changes`, async t => {
    const [middle, first] = changeAgain();
    const latest = decision({
      at: at(14), key: "key-c", letter: "C", optionText: "Sunday ".repeat(40),
      supersedes: middle.key, changedFrom: { letter: "A", at: middle.at },
    });
    const { h, draw, all, one, opened } = fixture(t, { locale, decisions: [latest, middle, first] });
    let tree = draw();
    await flush();
    tree = draw();
    one(tree, "my-messages-decisions-toggle").props.onPress();
    tree = draw();
    assert.equal(all(tree, "my-messages-decision-card").length, 1);
    assert.equal(h.text(one(tree, "my-messages-decision-history-count")), count);
    one(tree, "my-messages-decision-expand").props.onPress();
    tree = draw();
    assert.equal(h.text(one(tree, "my-messages-decision-history")).includes("Friday"), false);
    const body = one(tree, "my-messages-decision-body");
    const toggle = one(tree, "my-messages-decision-history-toggle");
    assert.equal(h.nodes(body, node => node.props.testID === toggle.props.testID).length, 0);
    assert.equal(h.text(toggle), count, "the history count is the button label");
    toggle.props.onPress();
    tree = draw();
    const history = h.text(one(tree, "my-messages-decision-history"));
    assert.match(history, /12:00 · A: Saturday/);
    assert.match(history, /09:00 · B: Friday/);
    assert.deepEqual(opened, []);
  });
}

test("unmatched answers and competing changes stay visible", async t => {
  const [latest, previous] = changeAgain();
  const competing = decision({ at: at(14), key: "competing", supersedes: previous.key });
  const unmatched = decision({ at: at(15), key: "unmatched", unmatched: true, supersedes: latest.key });
  const { draw, all, one } = fixture(t, { decisions: [latest, previous, competing, unmatched] });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  assert.equal(all(tree, "my-messages-decision-card").length, 4);
  assert.equal(all(tree, "my-messages-decision-history-count").length, 0);
});

function pressMonth(draw, one, id, times) {
  for (let step = 0; step < times; step += 1) one(draw(), id).props.onPress();
}

test("the current month keeps its decision sentence and another month names that month", async t => {
  for (const compact of [false, true]) {
    const { h, draw, all, one } = fixture(t, {
      compact,
      firstDay: "2025-11-03",
      extraDecisionDays: [{ day: "2025-11-03", count: 3 }],
    });
    let tree = draw();
    await flush();
    tree = draw();
    assert.equal(h.text(one(tree, "my-messages-calendar-month-title")), "This month");
    assert.equal(h.text(one(tree, "my-messages-calendar-month-decisions")), "Decisions this month: 1");
    assert.equal(all(tree, "my-messages-calendar-decision-mark").length, 1);
    assert.equal(all(tree, "my-messages-calendar-row").length, 6);
    assert.equal(h.text(one(tree, "my-messages-week-toggle")), "This week");
    assert.equal(one(tree, "my-messages-decision-week"), undefined);

    pressMonth(draw, one, "my-messages-calendar-prev", 4);
    tree = draw();
    assert.equal(h.text(one(tree, "my-messages-calendar-month-title")), "November 2025");
    assert.equal(h.text(one(tree, "my-messages-calendar-month-decisions")), "Decisions in November: 3");
    assert.equal(all(tree, "my-messages-calendar-decision-mark").length, 1);
    assert.equal(all(tree, "my-messages-calendar-row").length, 6);
    assert.equal(h.text(one(tree, "my-messages-week-toggle")), "This week");

    h.setLocale("zh-CN");
    tree = draw();
    assert.equal(h.text(one(tree, "my-messages-calendar-month-title")), "2025年11月");
    assert.equal(h.text(one(tree, "my-messages-calendar-month-decisions")), "11 月拍板 3 次");

    h.setLocale("ja");
    tree = draw();
    assert.equal(h.text(one(tree, "my-messages-calendar-month-title")), "2025年11月");
    assert.equal(h.text(one(tree, "my-messages-calendar-month-decisions")), "11月の決定 3 件");

    h.setLocale("en");
    pressMonth(draw, one, "my-messages-calendar-next", 4);
    tree = draw();
    assert.equal(h.text(one(tree, "my-messages-calendar-month-title")), "This month");
    assert.equal(h.text(one(tree, "my-messages-calendar-month-decisions")), "Decisions this month: 1");
    assert.equal(all(tree, "my-messages-calendar-decision-mark").length, 1);

    h.setLocale("zh-CN");
    assert.equal(h.text(one(draw(), "my-messages-calendar-month-decisions")), "本月拍板 1 次");
    h.setLocale("ja");
    assert.equal(h.text(one(draw(), "my-messages-calendar-month-decisions")), "今月の決定 1 件");
  }
});

test("a past month the sweep still covers names that month and keeps the lower bound", async t => {
  const { h, draw, one } = fixture(t, {
    firstDay: "2026-02-10",
    extraDecisionDays: [{ day: "2026-02-10", count: 2 }],
    decisionBackfill: { fromDay: "2026-02-01", pendingThroughDay: "2026-02-20" },
  });
  let tree = draw();
  await flush();
  tree = draw();
  assert.equal(h.text(one(tree, "my-messages-calendar-month-decisions")), "Decisions this month: 1");
  pressMonth(draw, one, "my-messages-calendar-prev", 1);
  tree = draw();
  assert.equal(h.text(one(tree, "my-messages-calendar-month-title")), "February 2026");
  assert.equal(h.text(one(tree, "my-messages-calendar-month-decisions")), "Decisions in February: 2+");
  h.setLocale("zh-CN");
  assert.equal(h.text(one(draw(), "my-messages-calendar-month-decisions")), "2 月拍板 2+ 次");
  h.setLocale("ja");
  assert.equal(h.text(one(draw(), "my-messages-calendar-month-decisions")), "2月の決定 2+ 件");
});

test("a named month has a decision sentence in every locale", () => {
  const resources = Object.fromEntries(["en", "zh-CN", "ja"].map(locale => [locale, require(`../client/locales/${locale}.json`)]));
  assert.equal(resources.en.myMessages.decisions.monthCountNamed, "Decisions in {{month}}: {{count}}");
  assert.equal(resources.en.myMessages.decisions.monthCountNamedPending, "Decisions in {{month}}: {{count}}+");
  assert.equal(resources["zh-CN"].myMessages.decisions.monthCountNamed, "{{month}}拍板 {{count}} 次");
  assert.equal(resources["zh-CN"].myMessages.decisions.monthCountNamedPending, "{{month}}拍板 {{count}}+ 次");
  assert.equal(resources.ja.myMessages.decisions.monthCountNamed, "{{month}}の決定 {{count}} 件");
  assert.equal(resources.ja.myMessages.decisions.monthCountNamedPending, "{{month}}の決定 {{count}}+ 件");
  assert.equal(resources["zh-CN"].myMessages.decisions.monthCount, "本月拍板 {{count}} 次");
  assert.equal(resources["zh-CN"].myMessages.decisions.monthCountPending, "本月拍板 {{count}}+ 次");
});

test("a legacy change with an unambiguous time and letter folds its previous answer", async t => {
  const [latest, previous] = changeAgain();
  delete latest.supersedes;
  delete previous.key;
  const { h, draw, all, one } = fixture(t, { decisions: [latest, previous] });
  let tree = draw();
  await flush();
  tree = draw();
  one(tree, "my-messages-decisions-toggle").props.onPress();
  tree = draw();
  assert.equal(all(tree, "my-messages-decision-card").length, 1);
  assert.equal(h.text(one(tree, "my-messages-decision-history-count")), "1 more change");
});
