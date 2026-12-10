const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const at = new Date(2026, 11, 5, 12).getTime();
const reply = "1) Pick an approach?\nA One\nB Two\n\nReply with 1A.";
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const tick = () => new Promise(setImmediate);

function pressA(h, tree) {
  byId(h, tree, "option-card").props.onKeyDown({
    key: "a", nativeEvent: {}, target: { getAttribute: () => null, closest: () => null },
    preventDefault() {}, stopPropagation() {},
  });
}

function row(key, optionText, fields = {}) {
  return { key, at, letter: "A", questionText: "Which option?", optionText, ...fields };
}

function fixture(t, { reader, context = true, compact = false, locale = "en", preferences = {} } = {}) {
  const agents = { a: { status: "idle" }, b: { status: "idle" } };
  const h = createToolHarness("web", { width: compact ? 380 : 1280, locale, agents, preferences });
  t.after(() => { h.unmount(); h.dispose(); });
  const session = h.load("client/option-session.ts");
  const contexts = h.load("client/answer-context.ts");
  const { setDecisionsForAgentReader } = h.load("client/decisions-for-agent.ts");
  setDecisionsForAgentReader(reader ?? null);
  for (const id of ["a", "b"]) {
    session.publishAssistantReply(id, { at, text: reply });
    if (context) contexts.publishCardContexts(id, new Map([[at, { asked: "Compare the options", toolCalls: 2, files: null, plan: null, fileDetails: [], moreFiles: 0, readFiles: 0, commands: [], moreCommands: 0 }]]));
  }
  const { OptionCard } = h.load("client/components/option-card.tsx");
  const draw = (agentId = "a") => h.draw({ type: OptionCard, props: { agentId, at, tokens: h.tokens, surface: "popover", compact } });
  return { h, draw, agents, session };
}

async function filterFixture(t, decisions, options = {}) {
  const calls = [];
  const { h, draw } = fixture(t, { ...options, reader: async input => { calls.push(input); return { decisions }; } });
  draw();
  await tick();
  const open = () => byId(h, draw(), "option-decisions-toggle").props.onPress();
  const input = () => byId(h, draw(), "option-decisions-filter");
  const rows = () => h.nodes(draw(), node => node.props.testID === "option-decisions-row");
  const type = query => input().props.onChangeText(query);
  open();
  return { h, draw, calls, open, input, rows, type };
}

// Snapshot the rendered nodes and their styles, ignoring newly allocated event handlers.
const structure = tree => JSON.stringify(tree, (_key, value) => typeof value === "function" ? undefined : value);

test("an empty, unavailable or failed ledger leaves the card tree and context layout unchanged", async t => {
  for (const context of [true, false]) {
    const baseline = fixture(t, { context });
    const expected = structure(baseline.draw());
    for (const reader of [async () => ({ decisions: [] }), async () => { throw new Error("unsupported"); }]) {
      const { h, draw } = fixture(t, { context, reader });
      assert.equal(structure(draw()), expected, "waiting for the read adds no placeholder");
      await tick();
      const tree = draw();
      assert.equal(structure(tree), expected, "no row means the exact same rendered structure and styles");
      assert.equal(byId(h, tree, "option-decisions-toggle"), undefined);
    }
  }
});

test("the context line lists three choices, keeps the count visible, and takes only one desktop line", async t => {
  const decisions = [row("1", "SQLite"), row("2", "Friday"), row("3", "Stripe"), row("4", "Other")];
  const calls = [];
  const { h, draw } = fixture(t, { reader: async input => { calls.push(input); return { decisions }; } });
  const baseline = draw();
  await tick();
  const tree = draw();
  const block = byId(h, tree, "option-context");
  const toggle = byId(h, block, "option-decisions-toggle");
  const summary = byId(h, toggle, "option-decisions-summary");
  assert.equal(h.text(summary), "Decided here: SQLite · Friday · Stripe");
  assert.equal(toggle.props.accessibilityLabel, "Decided here: SQLite · Friday · Stripe +1");
  assert.equal(summary.props.numberOfLines, 1);
  assert.equal(summary.props.ellipsizeMode, "tail");
  assert.equal(toggle.props.style[0].flexDirection, "row");
  assert.equal(toggle.props.children[1].props.style.flexShrink, 0, "the count does not shrink with the labels");
  assert.equal(summary.props.style.lineHeight, h.tokens.fs(16));
  assert.equal(block.props.style.gap + toggle.props.style[0].marginTop, 0,
    "no stack gap is added on top of the text line");
  assert.equal(toggle.props.style[1].minHeight, undefined, "a desktop popover spends one text line, not a touch row");
  for (const id of ["option-card", "option-question-scroll", "option-footer"]) {
    assert.deepEqual(byId(h, tree, id).props.style, byId(h, baseline, id).props.style, id);
  }
  assert.equal(byId(h, tree, "option-decisions-detail"), undefined, "detail starts closed");
  assert.deepEqual(calls, [{ agentId: "a" }], "redrawing does not request the same agent again");
});

test("the line is hidden when the context switch is off", async t => {
  const preferences = { showAnswerContext: false };
  const baseline = fixture(t, { preferences });
  const expected = structure(baseline.draw());
  const { h, draw } = fixture(t, { preferences, reader: async () => ({ decisions: [row("1", "SQLite")] }) });
  draw();
  await tick();
  const tree = draw();
  assert.equal(byId(h, tree, "option-decisions-toggle"), undefined);
  assert.equal(byId(h, tree, "option-context"), undefined);
  assert.equal(structure(tree), expected, "the hidden line leaves the card exactly as it was");
});

test("the count covers every returned row", async t => {
  const decisions = Array.from({ length: 50 }, (_, index) => row(`row-${index}`, `Choice ${index}`));
  const { h, draw } = fixture(t, { reader: async () => ({ decisions }) });
  draw();
  await tick();
  const summary = byId(h, draw(), "option-decisions-summary");
  assert.match(h.text(summary), /^Decided here: Choice 0 · Choice 1 · Choice 2$/);
  const toggle = byId(h, draw(), "option-decisions-toggle");
  assert.match(h.text(toggle), /\+47 ›$/, "the count covers every returned row");
});

test("the decision list opens outside the question layout and blocks card shortcuts while it is open", async t => {
  const decisions = [
    row("1", "SQLite"),
    row("2", "Friday; Monday", { questionText: "Which days are available?", letters: ["A", "C"] }),
    row("3", "Stripe"),
    row("4", null, { questionText: null, letter: "B" }),
  ];
  const { h, draw, session } = fixture(t, { reader: async () => ({ decisions }) });
  draw();
  await tick();
  const closed = draw();
  byId(h, closed, "option-decisions-toggle").props.onPress();
  const opened = draw();
  const modal = h.nodes(opened, node => node.type === "SDK.Modal")[0];
  assert.equal(modal.props.title, "Decided here");
  assert.equal(byId(h, opened, "option-decisions-toggle").props.accessibilityState.expanded, true);
  const list = byId(h, modal, "option-decisions-detail");
  assert.equal(list.type, "SDK.FlatList", "the modal scrolls through the host's list");
  assert.equal(list.props.style.maxHeight, 280);
  const items = h.nodes(list, node => node.props.testID === "option-decisions-row");
  assert.equal(items.length, 4, "the overflow decisions are in the list");
  assert.equal(h.text(items[1]), "Dec 5, 2026\nWhich days are available?\nA, C — Friday; Monday");
  assert.equal(h.text(items[3]), "Dec 5, 2026\nQuestion unavailable\nB");
  assert.equal(structure(byId(h, opened, "option-question-scroll")), structure(byId(h, closed, "option-question-scroll")));
  // The host parks focus on the modal title and its close button; a letter pressed there must
  // not reach the card even when the target carries no card test id.
  byId(h, opened, "option-card").props.onKeyDown({
    key: "a", nativeEvent: {}, target: { getAttribute: () => null },
    preventDefault: () => assert.fail("modal shortcuts must not reach the question"),
  });
  assert.equal(session.answeredQuestionCount("a", at), 0, "viewing decisions does not pick an answer");
  modal.props.onOpenChange(false);
  const after = draw();
  assert.equal(byId(h, after, "option-decisions-detail"), undefined);
  assert.equal(byId(h, after, "option-decisions-toggle").props.accessibilityState.expanded, false);
  pressA(h, after);
  assert.equal(session.answeredQuestionCount("a", at), 1, "the same shortcut normally selects an answer");
});

test("the filter narrows only the open list by a question or chosen option substring", async t => {
  const { h, draw, calls, rows, type } = await filterFixture(t, [
    row("1", "Friday", { questionText: "Which release date?" }),
    row("2", "Preview first", { questionText: "How should the release be announced?" }),
    row("3", "SQLite"),
  ]);
  const content = h.nodes(draw(), node => node.type === "Modal.Content")[0];
  assert.deepEqual(content.props.children.map(child => child.props.testID), ["option-decisions-filter", "option-decisions-detail"]);
  const summary = h.text(byId(h, draw(), "option-decisions-summary"));
  assert.equal(rows().length, 3);

  type("lease");
  assert.deepEqual(rows().map(item => h.text(item.props.children[1])), ["Which release date?", "How should the release be announced?"]);
  type("view fi");
  assert.deepEqual(rows().map(item => h.text(item.props.children[2])), ["A — Preview first"]);
  assert.equal(h.text(byId(h, draw(), "option-decisions-summary")), summary);

  type("");
  assert.equal(rows().length, 3);
  assert.deepEqual(calls, [{ agentId: "a" }], "filtering does not request decisions again");
});

test("one character or a query reduced to one character leaves the full list", async t => {
  const { h, draw, rows, type } = await filterFixture(t, [row("1", "Friday"), row("2", "SQLite")]);
  for (const query of ["f", "  f  ", "😺", "ﬁ", "f !", "？！", "  "]) {
    type(query);
    assert.equal(rows().length, 2, query);
    assert.equal(byId(h, draw(), "option-decisions-no-matches"), undefined, query);
  }
});

test("the filter folds case and width and ignores whitespace and punctuation", async t => {
  const { h, rows, type } = await filterFixture(t, [
    row("1", "Wait", { questionText: "1) Deploy\nwhere?" }),
    row("2", "Friday", { questionText: "Deploy when?" }),
  ]);
  type("  ２）　ＤＥＰＬＯＹ　 ＷＨＥＲ?  ");
  assert.deepEqual(rows().map(item => h.text(item.props.children[2])), ["A — Wait"]);
});

test("each locale shows a scaled filter and a short no-match line", async t => {
  const copy = {
    en: ["Filter decisions", "No matching decisions"],
    "zh-CN": ["筛选决定", "没有匹配的决定"],
    ja: ["決めたことを絞り込む", "一致する決定はありません"],
  };
  for (const [locale, [label, noMatches]] of Object.entries(copy)) {
    const { h, draw, input, rows, type } = await filterFixture(t, [
      row("1", "Friday"), row("2", null, { questionText: null, letter: "B" }),
    ], { locale, compact: true, preferences: { textScale: 1.3 } });
    assert.equal(input().type, "SDK.TextInput");
    assert.equal(input().props.accessibilityLabel, label);
    assert.equal(input().props.placeholder, label);
    assert.equal(input().props.style.fontSize, h.tokens.fs(14));
    assert.equal(input().props.style.lineHeight, h.tokens.fs(20));
    assert.equal(input().props.style.minHeight, 44);
    assert.equal(byId(h, draw(), "option-decisions-no-matches"), undefined);

    type("unavailable");
    assert.equal(rows().length, 0, "missing text and its display fallback do not match");
    const empty = byId(h, draw(), "option-decisions-no-matches");
    assert.equal(h.text(empty), noMatches);
    assert.equal(empty.props.style.fontSize, h.tokens.fs(12));
  }
});

test("filtered rows are still non-pressable and reopening starts with the full list", async t => {
  const { h, draw, open, input, rows, type } = await filterFixture(t, [row("1", "Friday"), row("2", "SQLite")]);
  type("fri");
  const filtered = rows();
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].type, "View");
  assert.equal(h.nodes(filtered, node => node.type === "Pressable" || node.props.onPress || node.props.onClick
    || ["button", "link"].includes(node.props.accessibilityRole)).length, 0);
  h.nodes(draw(), node => node.type === "SDK.Modal")[0].props.onOpenChange(false);
  assert.equal(input(), undefined);
  open();
  assert.equal(input().props.value, "");
  assert.equal(rows().length, 2);
});

test("letter shortcuts resume when an open decision list disappears after a failed read", async t => {
  let failed = false;
  const { h, draw, agents, session } = fixture(t, { reader: async () => {
    if (failed) throw new Error("ledger unavailable");
    return { decisions: [row("1", "SQLite")] };
  } });
  draw();
  await tick();
  byId(h, draw(), "option-decisions-toggle").props.onPress();
  assert.ok(byId(h, draw(), "option-decisions-detail"));

  failed = true;
  agents.a.lastActivityAt = new Date(at + 1).toISOString();
  draw();
  await tick();
  const hidden = draw();
  assert.equal(byId(h, hidden, "option-decisions-toggle"), undefined);
  assert.equal(byId(h, hidden, "option-decisions-detail"), undefined);
  pressA(h, hidden);
  assert.equal(session.answeredQuestionCount("a", at), 1, "the missing modal must not intercept the letter");
});

test("the decision list stays closed when rows return after an empty read", async t => {
  let decisions = [row("1", "SQLite")];
  const { h, draw, agents } = fixture(t, { reader: async () => ({ decisions }) });
  draw();
  await tick();
  byId(h, draw(), "option-decisions-toggle").props.onPress();
  assert.ok(byId(h, draw(), "option-decisions-detail"));

  decisions = [];
  agents.a.lastActivityAt = new Date(at + 1).toISOString();
  draw();
  await tick();
  assert.equal(byId(h, draw(), "option-decisions-toggle"), undefined);

  decisions = [row("2", "Friday")];
  agents.a.lastActivityAt = new Date(at + 2).toISOString();
  draw();
  await tick();
  const restored = draw();
  const toggle = byId(h, restored, "option-decisions-toggle");
  assert.equal(toggle.props.accessibilityState.expanded, false, "restored rows must not reopen the list");
  assert.equal(byId(h, restored, "option-decisions-detail"), undefined);
  toggle.props.onPress();
  assert.match(h.text(byId(h, draw(), "option-decisions-detail")), /Friday/);
});

test("turning off context closes the decision list and restores letter shortcuts", async t => {
  const { h, draw, session } = fixture(t, { reader: async () => ({ decisions: [row("1", "SQLite")] }) });
  draw();
  await tick();
  byId(h, draw(), "option-decisions-toggle").props.onPress();
  assert.ok(byId(h, draw(), "option-decisions-detail"));
  const { updateEnhancerPreferences } = h.load("client/preferences.ts");

  await updateEnhancerPreferences({ showAnswerContext: false });
  const hidden = draw();
  assert.equal(byId(h, hidden, "option-context"), undefined);
  assert.equal(byId(h, hidden, "option-decisions-detail"), undefined);
  pressA(h, hidden);
  assert.equal(session.answeredQuestionCount("a", at), 1, "disabling context must release the keyboard");

  await updateEnhancerPreferences({ showAnswerContext: true });
  const restored = draw();
  assert.equal(byId(h, restored, "option-decisions-toggle").props.accessibilityState.expanded, false);
  assert.equal(byId(h, restored, "option-decisions-detail"), undefined);
});

test("the custom input cannot confirm on Enter while the decision list is open", async t => {
  const { h, draw, session } = fixture(t, { reader: async () => ({ decisions: [row("1", "SQLite")] }) });
  session.openCustom("a", 0, at);
  session.setCustomDraft("a", 0, "A written answer", at);
  draw();
  await tick();
  const closed = draw();
  let inputKeyDown;
  byId(h, closed, "option-custom-input").props.ref({
    addEventListener(type, fn) { if (type === "keydown") inputKeyDown = fn; },
    removeEventListener() {},
  });
  byId(h, closed, "option-decisions-toggle").props.onPress();
  const modal = h.nodes(draw(), node => node.type === "SDK.Modal")[0];
  assert.ok(modal);
  const pressEnter = () => inputKeyDown({ key: "Enter", preventDefault() {}, stopPropagation() {} });
  pressEnter();
  assert.equal(session.answeredQuestionCount("a", at), 0, "an open modal must block custom confirmation");

  modal.props.onOpenChange(false);
  draw();
  pressEnter();
  assert.equal(session.answeredQuestionCount("a", at), 1, "Enter can confirm again after closing the modal");
});

test("a switched conversation closes the list instead of showing another conversation's rows", async t => {
  const decisions = [row("1", "SQLite")];
  const { h, draw } = fixture(t, { reader: async ({ agentId }) => ({ decisions: agentId === "a" ? decisions : [row("2", "Friday")] }) });
  draw("a");
  await tick();
  byId(h, draw("a"), "option-decisions-toggle").props.onPress();
  assert.ok(byId(h, draw("a"), "option-decisions-detail"));
  draw("b");
  await tick();
  assert.equal(byId(h, draw("b"), "option-decisions-detail"), undefined);
});

test("compact decision labels are localized, short, and take the host touch height with a focus ring", async t => {
  const english = "😀😀😀😀😀😀😀😀😀😀\n1234567890123456789";
  for (const [locale, title] of [["en", "Decided here: "], ["zh-CN", "本对话已定："], ["ja", "この会話で決めたこと："]]) {
    const { h, draw } = fixture(t, { locale, compact: true, reader: async () => ({ decisions: [row("1", english)] }) });
    draw();
    await tick();
    const tree = draw();
    const toggle = byId(h, tree, "option-decisions-toggle");
    const summary = byId(h, tree, "option-decisions-summary");
    assert.equal(summary.props.numberOfLines, 1);
    assert.equal(h.text(summary), `${title}😀😀😀😀😀😀😀😀😀😀 123456…`);
    assert.doesNotMatch(toggle.props.accessibilityLabel, /\+\d|should/i);
    assert.equal(toggle.props.style[1].minHeight, 44, "a sheet row is a touch target");
    assert.equal(toggle.props.style[2].outlineStyle, "none", "no ring until the line has focus");
    toggle.props.onFocus();
    const focused = draw();
    assert.equal(byId(h, focused, "option-decisions-toggle").props.style[2].outlineStyle, "solid");
    toggle.props.onBlur();
    assert.equal(byId(h, draw(), "option-decisions-toggle").props.style[2].outlineStyle, "none");
    byId(h, draw(), "option-decisions-toggle").props.onPress();
    assert.ok(h.text(byId(h, draw(), "option-decisions-detail")).includes(english));
  }
});

test("switching conversations hides the old decision and ignores a late response from it", async t => {
  const pending = new Map();
  const { h, draw, agents } = fixture(t, { reader: ({ agentId }) => new Promise(resolve => pending.set(agentId, resolve)) });
  draw("a");
  await tick();
  pending.get("a")({ decisions: [row("1", "SQLite")] });
  await tick();
  assert.match(h.text(byId(h, draw("a"), "option-decisions-summary")), /SQLite/);

  agents.a.lastActivityAt = new Date(at + 1).toISOString();
  draw("a");
  await tick();
  assert.equal(byId(h, draw("b"), "option-decisions-summary"), undefined);
  await tick();
  pending.get("b")({ decisions: [row("2", "Friday")] });
  await tick();
  pending.get("a")({ decisions: [row("3", "Private to first chat")] });
  await tick();
  assert.equal(h.text(byId(h, draw("b"), "option-decisions-summary")), "Decided here: Friday");
});
test("a first change still being sent becomes read-only on the original answer when a newer card arrives", async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const { h, draw, session } = fixture(t, { reader: async () => ({ decisions: [] }) });
  session.setOptionSender(async (_agentId, text) => { if (text === "Change to: 1B") await pending; }, false);
  session.choose("a", 0, "A");
  await session.sendAnswer("a", at);
  session.publishUserMessage("a", at + 1, "1A");
  await tick();
  assert.equal(session.openAnswerFollowup("a", at, "change"), true);
  session.choose("a", 0, "B");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.equal(session.startAnswerFollowupHold("a", at, "en"), true);
  t.mock.timers.tick(5000);
  await tick();
  await tick();
  assert.equal(session.getOptionSessionAt("a", at).sending, true);
  session.publishAssistantReply("a", { at: at + 10_000, text: "1) Which plan?\nA Alpha\nB Beta\n\nReply with 1A." });
  await tick();
  const tree = draw();
  assert.equal(byId(h, tree, "option-row-A").props.accessibilityState.checked, true);
  assert.equal(byId(h, tree, "option-row-B").props.accessibilityState.checked, false);
  assert.equal(h.text(byId(h, tree, "option-answered")), "Answered in the chat: 1A");
  finish();
  await tick();
  const confirmed = draw();
  assert.equal(byId(h, confirmed, "option-row-A").props.accessibilityState.checked, false);
  assert.equal(byId(h, confirmed, "option-row-B").props.accessibilityState.checked, true);
  assert.equal(h.text(byId(h, confirmed, "option-answered")), "Answered in the chat: 1B");
});
