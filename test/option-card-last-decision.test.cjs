const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const reply = "1) Which plan?\nA Basic\nB Pro\n\nReply with 1A.";

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const tick = () => new Promise(setImmediate);

/** A previous decision as the daemon answers it, one per question index. */
function match(overrides = {}) {
  return {
    questionIndex: 0,
    at: new Date(2026, 10, 20, 10, 0).getTime(), // Nov 20, local time
    agentId: "talk-before",
    title: "Plan talk",
    letter: "B",
    optionText: "Pro",
    questionText: "1) Which plan?",
    options: [
      { letter: "A", text: "Basic" },
      { letter: "B", text: "Pro" },
    ],
    note: null,
    ...overrides,
  };
}

function fixture(t, options = {}) {
  const agents = options.agents ?? { a: { status: "idle", cwd: "/work/project" } };
  const h = createToolHarness("ios", {
    width: 390,
    locale: options.locale ?? "en",
    agents,
    preferences: { showAnswerCard: true, showLastDecision: options.showLastDecision ?? true, ...options.preferences },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const card = h.load("client/option-session.ts");
  const last = h.load("client/last-decision.ts");
  last.resetLastDecisionCache();
  const calls = [];
  last.setLastDecisionReader(async input => {
    calls.push(input);
    if (options.readerFails) throw new Error("ledger unavailable");
    return { matches: options.matches ?? [match()] };
  });
  t.after(() => last.setLastDecisionReader(null));
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const draw = (at = 10) => {
    card.publishAssistantReply("a", { at, text: reply });
    return h.draw({ type: Card, props: { agentId: "a", at, tokens: h.tokens } }, `reply-${at}`);
  };
  return { h, card, last, calls, draw };
}

test("a repeated question shows the earlier answer under the question", async t => {
  const { h, draw } = fixture(t);
  draw();
  await tick();
  const tree = draw();
  const line = byId(h, tree, "option-last-time");
  assert.ok(line, "the last-time line is drawn");
  assert.equal(h.text(line), "Last time (Nov 20, “Plan talk”): B — Pro");
  // It is a fact about the ledger, not a recommendation: no imperative wording.
  assert.doesNotMatch(h.text(line), /should|recommend|try/i);
});

test("opening the line shows the earlier question and every option", async t => {
  const { h, draw } = fixture(t);
  draw();
  await tick();
  let tree = draw();
  assert.equal(byId(h, tree, "option-last-time-detail"), undefined);
  byId(h, tree, "option-last-time-toggle").props.onPress();
  tree = draw();
  const detail = byId(h, tree, "option-last-time-detail");
  assert.ok(detail);
  const text = h.text(detail);
  assert.match(text, /1\) Which plan\?/);
  assert.match(text, /A — Basic/);
  assert.match(text, /B — Pro/);
  assert.match(text, /Your answer then: B/);
});

test("choosing a different option adds the difference line, the same one does not", async t => {
  const { h, draw } = fixture(t);
  draw();
  await tick();
  let tree = draw();
  byId(h, tree, "option-row-A").props.onPress();
  tree = draw();
  assert.ok(byId(h, tree, "option-last-time-different"), "A differs from last time's B");
  byId(h, tree, "option-row-B").props.onPress();
  tree = draw();
  assert.equal(byId(h, tree, "option-last-time-different"), undefined, "B is the same answer as last time");
});

test("the difference is judged by option text, not by letter", async t => {
  // Last time the same letter B meant something else.
  const { h, draw } = fixture(t, { matches: [match({ letter: "B", optionText: "Premier" })] });
  draw();
  await tick();
  let tree = draw();
  byId(h, tree, "option-row-B").props.onPress();
  tree = draw();
  assert.ok(byId(h, tree, "option-last-time-different"));
});

test("no line when the project is unknown, the setting is off, or the ledger fails", async t => {
  for (const [name, options, expectedCalls] of [
    ["no cwd", { agents: { a: { status: "idle" } } }, 0],
    ["setting off", { showLastDecision: false }, 0],
    ["ledger fails", { readerFails: true }, 1],
  ]) {
    const { h, calls, draw } = fixture(t, options);
    draw();
    await tick();
    const tree = draw();
    assert.equal(byId(h, tree, "option-last-time"), undefined, name);
    assert.ok(byId(h, tree, "option-card"), `${name}: the card still draws`);
    assert.equal(calls.length, expectedCalls, `${name}: the host is asked only when there is a project and the setting is on`);
  }
});

test("one card open asks the daemon once, with every question", async t => {
  const twoQuestions = "1) Which plan?\nA Basic\nB Pro\n\n2) Which date?\nA Monday\nB Tuesday\n\nReply with 1A 2B.";
  const h = createToolHarness("ios", {
    width: 390,
    locale: "en",
    agents: { a: { status: "idle", cwd: "/work/project" } },
    preferences: { showAnswerCard: true, showLastDecision: true },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const card = h.load("client/option-session.ts");
  const last = h.load("client/last-decision.ts");
  last.resetLastDecisionCache();
  const calls = [];
  last.setLastDecisionReader(async input => { calls.push(input); return { matches: [] }; });
  t.after(() => last.setLastDecisionReader(null));
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  card.publishAssistantReply("a", { at: 10, text: twoQuestions });
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } }, "two");
  draw();
  await tick();
  draw();
  draw();
  await tick();
  assert.equal(calls.length, 1, "redrawing the same card does not ask again");
  assert.equal(calls[0].questions.length, 2, "both questions travel in one request");
  assert.equal(calls[0].project, "/work/project");
  assert.equal(calls[0].agentId, "a");
});

test("the line follows the interface language in en, zh-CN and ja", async t => {
  const expected = {
    en: "Last time (Nov 20, “Plan talk”): B — Pro",
    "zh-CN": "上次（11月20日，「Plan talk」）：B — Pro",
    ja: "前回（11月20日、「Plan talk」）：B — Pro",
  };
  for (const [locale, line] of Object.entries(expected)) {
    const { h, draw } = fixture(t, { locale });
    draw();
    await tick();
    const tree = draw();
    assert.equal(h.text(byId(h, tree, "option-last-time")), line, locale);
  }
});
