const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const FROZEN = new Date(2026, 2, 15, 12).getTime();
const settle = () => new Promise(resolve => setImmediate(resolve));
const flush = async () => { await settle(); await settle(); await settle(); await settle(); };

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

const ORIGINAL = "2B 的回滚脚本谁核过？先别跑";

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
    key: "key-1",
    identified: true,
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
    excludedDecisions: [],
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
    decisions = [decision()], excluded = [], locale = "en", compact = false,
    exclusionsRpc = true, exclusionOutcome = "saved",
  } = options;
  const calls = { days: 0, day: 0, exclusions: [] };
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
    days: async () => {
      calls.days += 1;
      return daysResult({ decisionDays: decisions.length > 0 ? [{ day: DAY, count: decisions.length }] : [] });
    },
    day: async () => {
      calls.day += 1;
      return dayResult(decisions, { excludedDecisions: excluded });
    },
    ...(exclusionsRpc ? {
      exclusions: async input => {
        calls.exclusions.push(input);
        return exclusionOutcome === "saved"
          ? { key: input.key, excluded: input.excluded, changed: true }
          : { key: input.key, excluded: input.excluded, changed: false, cacheError: true };
      },
    } : {}),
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
      navigation: { openAgent: () => {} },
    },
  });
  const all = (tree, id) => h.nodes(tree, node => node.props.testID === id);
  const one = (tree, id) => all(tree, id)[0];
  return { h, draw, all, one, calls };
}

async function openDecisions(t, options = {}) {
  const f = fixture(t, options);
  let tree = f.draw();
  await flush();
  tree = f.draw();
  f.one(tree, "my-messages-decisions-toggle").props.onPress();
  return { ...f, tree: () => { const next = f.draw(); return next; } };
}

test("Not a decision asks first, shows the original sentence, and writes only on confirm", async t => {
  const f = await openDecisions(t, { decisions: [decision({ key: "key-1", text: ORIGINAL, letter: "B", optionText: "Pro" })] });
  let tree = f.tree();
  assert.equal(f.all(tree, "my-messages-decision-exclude").length, 1, "the eligible row offers the action");
  f.one(tree, "my-messages-decision-exclude").props.onPress();
  tree = f.tree();
  const confirm = f.one(tree, "my-messages-decision-exclude-confirm");
  assert.ok(confirm, "the confirm block opens");
  const words = f.h.text(confirm);
  assert.ok(words.includes("Mark this as not a decision?"), words);
  assert.ok(words.includes(ORIGINAL), `the original sentence is shown: ${words}`);
  assert.ok(words.includes("Question 1"), `the question number is shown: ${words}`);
  assert.ok(words.includes("B") && words.includes("Pro"), `the matched option is shown: ${words}`);
  assert.deepEqual(f.calls.exclusions, [], "opening the confirm writes nothing");

  await f.one(tree, "my-messages-decision-exclude-apply").props.onPress();
  await flush();
  assert.deepEqual(f.calls.exclusions, [{ key: "key-1", excluded: true }]);
  assert.equal(f.calls.day, 2, "a confirmed write re-reads the day so the count and list move");
});

test("a failed exclusion keeps the row, says so, and does not refresh", async t => {
  const f = await openDecisions(t, { exclusionOutcome: "failed" });
  let tree = f.tree();
  f.one(tree, "my-messages-decision-exclude").props.onPress();
  tree = f.tree();
  await f.one(tree, "my-messages-decision-exclude-apply").props.onPress();
  await flush();
  tree = f.tree();
  assert.ok(f.one(tree, "my-messages-decision-exclude-failed"), "the retry line is shown");
  assert.equal(f.all(tree, "my-messages-decision-card").length, 1, "the row is still there");
  assert.equal(f.calls.day, 1, "nothing was re-read on failure");
});

test("an ineligible record offers no Not a decision action", async t => {
  // One eligible row beside one ineligible row: exactly one control proves the rule filters,
  // rather than the feature being absent everywhere.
  const mixed = await openDecisions(t, {
    decisions: [decision({ key: "key-1" }), decision({ key: "key-2", at: at(9, 6), identified: undefined })],
  });
  assert.equal(mixed.all(mixed.tree(), "my-messages-decision-exclude").length, 1,
    "a record without a host message id stays view-only while its eligible neighbour offers the action");
  const sent = await openDecisions(t, { decisions: [decision({ cardSent: true })] });
  assert.equal(sent.all(sent.tree(), "my-messages-decision-exclude").length, 0,
    "a card send is not a misread");
  const oldHost = await openDecisions(t, { exclusionsRpc: false });
  assert.equal(oldHost.all(oldHost.tree(), "my-messages-decision-exclude").length, 0,
    "a host without the write method offers no action");
});

test("the day names its Excluded rows and Restore writes the opposite", async t => {
  const f = await openDecisions(t, { decisions: [], excluded: [decision({ key: "key-9", text: ORIGINAL })] });
  let tree = f.tree();
  const list = f.one(tree, "my-messages-decision-excluded-list");
  assert.ok(list, "the excluded section is drawn");
  const words = f.h.text(list);
  assert.ok(words.includes("Excluded (1)"), words);
  assert.ok(words.includes(ORIGINAL), `the original sentence stays beside the row: ${words}`);
  assert.ok(words.includes("Not counted as a decision"), words);
  assert.equal(f.all(tree, "my-messages-decision-card").length, 0, "an excluded row is not in the active list");

  await f.one(tree, "my-messages-decision-restore").props.onPress();
  await flush();
  assert.deepEqual(f.calls.exclusions, [{ key: "key-9", excluded: false }]);
  assert.equal(f.calls.day, 2, "restoring re-reads the day");
});

test("a failed restore keeps the excluded row and says so", async t => {
  const f = await openDecisions(t, { decisions: [], excluded: [decision()], exclusionOutcome: "failed" });
  let tree = f.tree();
  await f.one(tree, "my-messages-decision-restore").props.onPress();
  await flush();
  tree = f.tree();
  assert.ok(f.one(tree, "my-messages-decision-restore-failed"));
  assert.equal(f.calls.day, 1);
});

test("the new sentences are in every locale", () => {
  const resources = Object.fromEntries(["en", "zh-CN", "ja"].map(locale => [locale, require(`../client/locales/${locale}.json`)]));
  for (const locale of ["en", "zh-CN", "ja"]) {
    const decisions = resources[locale].myMessages.decisions;
    for (const key of [
      "excludeAction", "excludeConfirmTitle", "excludeConfirmBody", "excludeConfirmSource",
      "excludeConfirmQuestion", "excludeConfirmOption", "excludeConfirm", "excludeCancel",
      "excludeFailed", "excludedSection", "excludedHint", "restoreAction", "restoreFailed",
    ]) {
      assert.equal(typeof decisions[key], "string", `${locale}.${key}`);
      assert.match(decisions[key], /\S/);
    }
  }
  assert.equal(resources["zh-CN"].myMessages.decisions.excludeAction, "不计作决定");
  assert.equal(resources["zh-CN"].myMessages.decisions.excludeConfirm, "从有效决定里排除");
  assert.equal(resources["zh-CN"].myMessages.decisions.restoreAction, "恢复计入");
});
