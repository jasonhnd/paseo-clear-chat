const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const at = new Date(2026, 2, 15, 18, 32).getTime();
const day = "2026-03-15";
const previous = "2026-03-14";
const title = "A conversation title long enough to need an ellipsis";
const text = "1B,C 2A  ";
const answer = { agentId: "agent-a", at, text };
const backfill = { fromDay: "2026-03-01", pendingThroughDay: null };
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };

function decision(question, letter, overrides = {}) {
  return {
    ...answer, title, question, letter, questionTitle: null, optionText: "An option",
    unmatched: false, note: null, source: "card", cardSent: true, ...overrides,
  };
}

const answerDecisions = [decision(1, "B", { letters: ["B", "C"] }), decision(2, "A")];

function settingsHost(initial = {}) {
  let values = { preferences: initial, legacyMigrated: true };
  let revision = 0;
  return {
    get values() { return values; },
    async rpc(contract, input) {
      if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values };
      assert.ok(contract.name.endsWith(".write"));
      assert.equal(input.revision, String(revision));
      values = input.values;
      return { status: "saved", revision: String(++revision), values };
    },
  };
}

async function fixture(t, options = {}) {
  const { rows = [answer], decisions = answerDecisions, daysPatch, dayPatch, platform = "web",
    compact = true, todayOnly = false, presentationHost, search } = options;
  const paseo = {
    agents: {
      async list() {
        return { entries: [{ agent: { id: "agent-a", title, lastUserMessageAt: new Date(at).toISOString() } }],
          pageInfo: { hasMore: false } };
      },
      ref() {
        return { timeline: { async refetch() {
          return { hasOlder: false, entries: rows.map((row, index) => ({ timestamp: new Date(row.at).toISOString(),
            seqStart: index, item: { type: "user_message", text: row.text } })) };
        } } };
      },
    },
  };
  let timer;
  const h = createToolHarness(platform, {
    paseo, width: compact ? 390 : 1440, presentationHost,
    historyRpc: todayOnly ? undefined : {
      days: async () => ({
        days: [{ day: previous, count: 1 }, { day, count: rows.length }],
        firstDay: previous, lastDay: day, fastConversations: 1, slowConversationIds: [],
        decisionDays: [{ day, count: decisions.length }], decisionBackfill: backfill,
        skippedDatabases: [], directoryPartial: false, fromCache: 0, readMs: 0, ...daysPatch,
      }),
      day: async () => ({ rows, counted: [], decisions, directoryPartial: false, fromCache: 0, ...dayPatch }),
      search,
    },
  });
  const clock = h.load("client/my-messages-clock.ts");
  clock.setMyMessagesClock(() => at);
  clock.setMyMessagesTimers({ set(callback) { timer = callback; return 1; }, clear() { timer = undefined; } });
  let screen;
  const opened = [];
  const stop = h.load("client/my-messages-screen-registration.tsx").registerMyMessagesScreen({
    addScreen(value) { screen = value; return () => {}; },
    addSidebarHeaderItem() { return () => {}; },
  });
  t.after(() => { h.unmount(); stop(); h.dispose(); });
  const draw = () => h.draw({ type: screen.Component, props: {
    host: { id: "host", label: "Host" }, params: {}, theme: { colors: {} }, layout: { compact, platform },
    navigation: { openAgent(value) { opened.push(value); } },
  } });
  const all = (tree, id) => h.nodes(tree, node => node.props.testID === id);
  const one = (tree, id) => all(tree, id)[0];
  draw();
  await flush();
  return { h, draw, all, one, opened, runTimer() { timer(); } };
}

test("one plain card message folds by question count and copies the unchanged text", async t => {
  const { draw, one, h, opened } = await fixture(t);
  let tree = draw();
  const toggle = one(tree, "my-message-fold-toggle");
  assert.equal(h.text(toggle).replace(/\s+▸$/, " ▸"), "18:32 · Answered 2 questions · 1B,C 2A ▸");
  assert.equal(toggle.props.accessibilityState.expanded, false);
  assert.equal(one(tree, "my-messages-screen-row"), undefined);
  assert.equal(one(tree, "my-message-quote"), undefined);
  one(tree, "my-message-copy").props.onPress();
  await flush();
  assert.deepEqual(h.copies, [text]);
  assert.deepEqual(opened, []);
  toggle.props.onPress();
  tree = draw();
  assert.ok(one(tree, "my-messages-screen-row"));
  assert.ok(one(tree, "my-message-copy"));
  assert.ok(one(tree, "my-message-quote"));
  assert.equal(one(tree, "my-message-fold-toggle").props.accessibilityState.expanded, true);
  assert.match(h.text(one(tree, "my-messages-screen-row")), /1B,C 2A/);
  one(tree, "my-message-fold-toggle").props.onPress();
  assert.equal(one(draw(), "my-messages-screen-row"), undefined);
});

test("lettered rows stay open with notes, Other text, typed input, or ambiguous provenance", async t => {
  const rows = [
    { ...answer, at: at - 1000, text: "1A (a note)" },
    { ...answer, at: at - 2000, text: "1B\n\n1B：\nA written answer" },
    { ...answer, at: at - 3000, text: "1A" },
    { ...answer, at: at - 4000, text: "1A" },
    { ...answer, at: at - 5000, text: "1A" },
    { ...answer, at: at - 6000, text: "1A" },
    { ...answer, at: at - 6000, text: "1A" },
    { ...answer, at: at - 7000, text: "2B" },
  ];
  const decisions = [
    decision(1, "A", { ...rows[0], note: "a note" }),
    decision(1, "B", { ...rows[1], optionText: "A written answer" }),
    decision(1, "A", { ...rows[2], source: "typed" }),
    decision(1, "A", { ...rows[3], cardSent: undefined }),
    decision(1, "A", { ...rows[4], agentId: "different-agent" }),
    decision(1, "A", rows[5]),
    decision(2, "B", { ...rows[7], at: rows[7].at - 1 }),
    decision(2, "B", { ...rows[7], text: "2A", letter: "A" }),
  ];
  const { all, draw } = await fixture(t, { rows, decisions });
  assert.equal(all(draw(), "my-message-fold-toggle").length, 0);
  assert.equal(all(draw(), "my-messages-screen-row").length, rows.length);
});

test("pending, partial, unknown and inconsistent ledgers do not fold", async t => {
  for (const options of [
    { daysPatch: { decisionBackfill: { ...backfill, pendingThroughDay: day } } },
    { daysPatch: { decisionPartial: true } },
    { daysPatch: { decisionBackfill: undefined } },
    { daysPatch: { decisionBackfill: { ...backfill, fromDay: "2026-03-16" } } },
    { daysPatch: { decisionDays: undefined } },
    { daysPatch: { decisionDays: [{ day, count: 3 }] } },
    { dayPatch: { decisions: undefined } },
  ]) {
    const { one, draw } = await fixture(t, options);
    assert.ok(one(draw(), "my-messages-screen-row"));
    assert.equal(one(draw(), "my-message-fold-toggle"), undefined);
  }
});

test("the fold switch defaults on, turns folding off, and keeps its value after a fresh mount", async t => {
  const presentationHost = settingsHost();
  const first = await fixture(t, { presentationHost });
  const toggle = first.one(first.draw(), "my-messages-fold-answers");
  assert.equal(toggle.props.accessibilityLabel, "Fold answer-card answers");
  assert.equal(toggle.props.accessibilityState.checked, true);
  toggle.props.onPress();
  assert.ok(first.one(first.draw(), "my-messages-screen-row"));
  await flush();
  assert.equal(presentationHost.values.preferences.foldAnswerCardAnswers, false);
  const reopened = await fixture(t, { presentationHost });
  assert.equal(reopened.one(reopened.draw(), "my-messages-fold-answers").props.accessibilityState.checked, false);
  assert.ok(reopened.one(reopened.draw(), "my-messages-screen-row"));
  reopened.one(reopened.draw(), "my-messages-fold-answers").props.onPress();
  await flush();
  assert.ok(reopened.one(reopened.draw(), "my-message-fold-toggle"));
  assert.equal(presentationHost.values.preferences.foldAnswerCardAnswers, true);
});

function assertTightActions(f, tree, openId) {
  const { h, one } = f;
  const textTitle = one(tree, "my-message-title");
  assert.equal(textTitle.props.numberOfLines, 1);
  assert.equal(textTitle.props.ellipsizeMode, "tail");
  assert.ok(one(tree, openId).props.accessibilityLabel.includes(title));
  const strip = one(tree, "my-message-actions");
  assert.deepEqual(h.text(strip).split(/\s+/), ["Copy", "·", "Quote"]);
  for (const id of ["my-message-copy", "my-message-quote"]) {
    const button = one(strip, id);
    assert.equal(button.props.style.minHeight, 44);
    assert.equal(button.props.style.minWidth, 44);
    assert.equal(button.props.style.borderWidth, undefined);
  }
}

function assertWideVisibility(f, surfaceId) {
  const { one, draw } = f;
  const visible = () => one(draw(), "my-message-actions").props.style.opacity === 1;
  const surface = () => one(draw(), surfaceId);
  assert.equal(visible(), false);
  assert.equal(one(draw(), "my-message-actions").props.pointerEvents, "none");
  surface().props.onPointerEnter();
  assert.equal(visible(), true);
  surface().props.onFocus();
  surface().props.onPointerLeave();
  assert.equal(visible(), true, "keyboard focus keeps the strip visible");
  surface().props.onBlur({ relatedTarget: {}, currentTarget: { contains: () => true } });
  assert.equal(visible(), true, "focus can move from the row to Copy or Quote");
  surface().props.onBlur({ relatedTarget: null });
  assert.equal(visible(), false);
}

test("calendar and fallback Today use one-line titles and show actions by layout", async t => {
  for (const todayOnly of [true, false]) {
    for (const [platform, compact] of [["web", true], ["web", false], ["ios", true]]) {
      const f = await fixture(t, { todayOnly, platform, compact, decisions: [] });
      const tree = f.draw();
      assertTightActions(f, tree, "my-messages-screen-row");
      if (platform === "web" && !compact) assertWideVisibility(f, "my-message-row-surface");
      else assert.equal(f.one(tree, "my-message-actions").props.style.opacity, 1);
    }
  }
});

test("search keeps the original match and tags the card answer independently of the fold switch", async t => {
  const hit = { ...answer, kind: "message", title, snippet: text, matchStart: 0, matchLength: 2, cardAnswer: true };
  for (const compact of [true, false]) {
    const f = await fixture(t, { compact, presentationHost: settingsHost({ foldAnswerCardAnswers: false }),
      search: async ({ query }) => {
        assert.equal(query, "1B");
        return { total: 1, results: [hit], truncated: false, unreadableMonths: [], archiveError: false };
      },
    });
    f.one(f.draw(), "my-messages-search-input").props.onChangeText("1B");
    f.runTimer();
    await flush();
    const tree = f.draw();
    assert.equal(f.h.text(f.one(tree, "my-messages-search-hit")), "1B");
    assert.equal(f.h.text(f.one(tree, "my-messages-search-card-answer")), "Answer-card answer");
    assert.match(f.one(tree, "my-messages-search-open").props.accessibilityLabel, /Answer-card answer/);
    assertTightActions(f, tree, "my-messages-search-open");
    if (compact) assert.equal(f.one(tree, "my-message-actions").props.style.opacity, 1);
    else assertWideVisibility(f, "my-messages-search-result");
  }
});

test("the calendar names the dot and includes the decision count only on marked days", async t => {
  const { h, draw, one, all } = await fixture(t, { daysPatch: {
    days: [{ day: previous, count: 1 }, { day, count: 43 }],
    decisionDays: [{ day, count: 2 }],
  } });
  const tree = draw();
  const cell = prefix => all(tree, "my-messages-calendar-cell").find(node => node.props.accessibilityLabel.startsWith(prefix));
  assert.equal(h.text(one(tree, "my-messages-calendar-decision-legend")), "Has decisions");
  const marked = cell("Mar 15 Sun");
  const unmarked = cell("Mar 14 Sat");
  assert.match(marked.props.accessibilityLabel, /43 messages · 2 decisions$/);
  assert.doesNotMatch(unmarked.props.accessibilityLabel, /decision/);
  assert.ok(one(marked, "my-messages-calendar-decision-mark"));
  assert.equal(one(unmarked, "my-messages-calendar-decision-mark"), undefined);
  marked.props.onHoverIn();
  assert.equal(h.text(one(draw(), "my-messages-calendar-tooltip")), "Mar 15 Sun · 43 messages · 2 decisions");
  one(draw(), "my-messages-calendar-row").props.onLayout({ nativeEvent: { layout: { width: 155 } } });
  const narrow = one(draw(), "my-messages-calendar-tooltip");
  assert.equal(h.text(narrow), "Mar 15 · 43 messages · 2 decisions");
  unmarked.props.onHoverIn();
  assert.doesNotMatch(h.text(one(draw(), "my-messages-calendar-tooltip")), /decision/);
});
