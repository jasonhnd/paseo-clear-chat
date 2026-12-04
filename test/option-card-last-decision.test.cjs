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
  const sends = [];
  card.setOptionSender(async (agentId, text) => { sends.push([agentId, text]); });
  t.after(() => card.abortSendHolds());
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
    card.publishAssistantReply("a", { at, text: options.reply ?? reply });
    return h.draw({ type: Card, props: { agentId: "a", at, tokens: h.tokens } }, `reply-${at}`);
  };
  return { h, card, last, calls, draw, sends };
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

test("reuse maps a moved letter, selects only on press, and keeps the five-second send hold", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000 });
  const { h, card, draw, sends } = fixture(t, {
    reply: "1) Which plan?\nA PRO.\nB Basic\n\nReply with 1A.",
    preferences: { sendHold: true },
  });
  draw();
  await tick();
  let tree = draw();
  const reuse = byId(h, tree, "option-last-time-reuse");
  assert.equal(h.text(reuse), "Use last time's B", "the label names the historical letter");
  assert.deepEqual(card.getOptionSessionAt("a", 10).choices, {});
  assert.equal(byId(h, tree, "option-send").props.disabled, true);

  reuse.props.onPress();
  tree = draw();
  assert.equal(byId(h, tree, "option-row-A").props.accessibilityState.selected, true);
  assert.equal(byId(h, tree, "option-last-time-detail"), undefined, "reuse does not expand the hint");
  assert.equal(byId(h, tree, "option-last-time-different"), undefined);
  assert.equal(h.text(byId(h, tree, "option-send")), "Send 1A");
  t.mock.timers.tick(5000);
  assert.deepEqual(sends, [], "reuse alone never queues a send");
  byId(h, tree, "option-send").props.onPress();
  tree = draw();
  assert.equal(h.text(byId(h, tree, "option-hold-countdown")), "Sending in 5s");
  assert.equal(byId(h, tree, "option-last-time-reuse"), undefined);
  byId(h, tree, "option-hold-undo").props.onPress();
  assert.equal(h.text(byId(h, draw(), "option-send")), "Send 1A");
  t.mock.timers.tick(5000);
  assert.deepEqual(sends, []);

  byId(h, draw(), "option-send").props.onPress();
  t.mock.timers.tick(4999);
  assert.deepEqual(sends, []);
  t.mock.timers.tick(1);
  assert.equal(card.getOptionSessionAt("a", 10).sendState, "sending");
  t.mock.timers.tick(100); // The ordinary sender already waits briefly for a duplicate timeline answer.
  await tick();
  assert.deepEqual(sends, [["a", "1A"]]);
  tree = draw();
  assert.ok(byId(h, tree, "option-last-time"));
  assert.equal(byId(h, tree, "option-last-time-reuse"), undefined, "the sent card is read-only");
});

test("reuse applies all moved letters at once without changing another question or copying notes", async t => {
  const { h, card, draw, sends } = fixture(t, {
    reply: "1) Which checks?\nA Tests\nB Lint\nC Build; Package\n\n2) Which day?\nA Monday\nB Tuesday\n\nReply with 1A 2B.",
    matches: [match({
      letter: "A", letters: ["A", "C"], questionText: "Which checks?", optionText: "Build; Package; Tests", note: "Earlier reason",
      options: [{ letter: "A", text: "Build; Package" }, { letter: "B", text: "Lint" }, { letter: "C", text: "Tests" }],
    })],
  });
  draw();
  card.choose("a", 1, "B", 10);
  await tick();
  let tree = draw();
  const reuse = byId(h, tree, "option-last-time-reuse");
  assert.equal(h.text(reuse), "Use last time's A, C");
  assert.equal(byId(h, tree, "option-multi-toggle").props.accessibilityState.checked, false);
  reuse.props.onPress();
  reuse.props.onPress();
  tree = draw();
  assert.equal(byId(h, tree, "option-multi-toggle").props.accessibilityState.checked, true);
  assert.equal(byId(h, tree, "option-row-A").props.accessibilityState.checked, true);
  assert.equal(byId(h, tree, "option-row-C").props.accessibilityState.checked, true);
  assert.equal(byId(h, tree, "option-row-B").props.accessibilityState.checked, false);
  assert.equal(byId(h, tree, "option-last-time-different"), undefined, "reordered option texts are still the same choices");
  assert.equal(byId(h, tree, "option-last-time-reuse"), undefined, "the reused set is already selected");
  assert.equal(card.getOptionSessionAt("a", 10).activeQuestion, 0);
  assert.equal(card.answerText("a", 10), "1A,C 2B");
  assert.equal(h.text(byId(h, tree, "option-send")), "Send 1A,C 2B");
  assert.deepEqual(sends, []);
  byId(h, tree, "option-row-C").props.onPress();
  tree = draw();
  assert.ok(byId(h, tree, "option-last-time-different"));
  assert.equal(byId(h, tree, "option-last-time-reuse"), undefined);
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
  const staleReuse = byId(h, tree, "option-last-time-reuse").props.onPress;
  byId(h, tree, "option-row-A").props.onPress();
  tree = draw();
  assert.ok(byId(h, tree, "option-last-time-different"), "A differs from last time's B");
  assert.equal(byId(h, tree, "option-last-time-reuse"), undefined);
  staleReuse();
  assert.equal(h.text(byId(h, draw(), "option-send")), "Send 1A", "a stale button cannot replace an answer");
  byId(h, tree, "option-row-B").props.onPress();
  tree = draw();
  assert.equal(byId(h, tree, "option-last-time-different"), undefined, "B is the same answer as last time");
  assert.ok(byId(h, tree, "option-last-time"), "the hint remains visible");
  assert.equal(byId(h, tree, "option-last-time-reuse"), undefined, "the matching answer is already selected");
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

test("a written answer hides reuse without changing the difference note", async t => {
  const { h, card, draw } = fixture(t);
  draw();
  await tick();
  card.openCustom("a", 0, 10);
  card.setCustomDraft("a", 0, "A different plan", 10);
  card.confirmCustom("a", 0, 10);
  const tree = draw();
  assert.ok(byId(h, tree, "option-last-time"));
  assert.equal(byId(h, tree, "option-last-time-reuse"), undefined);
  assert.equal(byId(h, tree, "option-last-time-different"), undefined);
});

test("the hint stays visible without reuse when a previous choice cannot be mapped", async t => {
  for (const [name, options] of [
    ["no recorded letter", { matches: [match({ letter: undefined })] }],
    ["historical written answer", { matches: [match({ letter: "I", optionText: "A written plan" })] }],
    ["chosen option removed", {
      reply: "1) Which plan?\nA Basic\nB Team\nC Enterprise\n\nReply with 1A.",
      matches: [match({ options: [...match().options, { letter: "C", text: "Team" }] })],
    }],
    ["one of several choices removed", {
      reply: "1) Which plan?\nA Basic\nB Pro\nC Enterprise\n\nReply with 1A.",
      matches: [match({ letter: "A", letters: ["A", "C"], optionText: "Basic; Team", options: [...match().options, { letter: "C", text: "Team" }] })],
    }],
    ["two current options with the same normalized text", { reply: "1) Which plan?\nA Basic\nB Pro\nC PRO.\n\nReply with 1A." }],
  ]) {
    const { h, draw } = fixture(t, options);
    draw();
    await tick();
    const tree = draw();
    assert.ok(byId(h, tree, "option-last-time"), name);
    assert.equal(byId(h, tree, "option-last-time-reuse"), undefined, name);
    assert.equal(byId(h, tree, "option-send").props.disabled, true, name);
  }
});

test("no line or reuse when there is no match, the project is unknown, the setting is off, or the ledger fails", async t => {
  for (const [name, options, expectedCalls] of [
    ["no match", { matches: [] }, 1],
    ["no cwd", { agents: { a: { status: "idle" } } }, 0],
    ["setting off", { showLastDecision: false }, 0],
    ["ledger fails", { readerFails: true }, 1],
  ]) {
    const { h, calls, draw } = fixture(t, options);
    draw();
    await tick();
    const tree = draw();
    assert.equal(byId(h, tree, "option-last-time"), undefined, name);
    assert.equal(byId(h, tree, "option-last-time-reuse"), undefined, name);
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
    en: ["Last time (Nov 20, “Plan talk”): B — Pro", "Use last time's B"],
    "zh-CN": ["上次（11月20日，「Plan talk」）：B — Pro", "用上次的 B"],
    ja: ["前回（11月20日、「Plan talk」）：B — Pro", "前回のBを使う"],
  };
  for (const [locale, [line, button]] of Object.entries(expected)) {
    const { h, draw } = fixture(t, { locale });
    draw();
    await tick();
    const tree = draw();
    assert.equal(h.text(byId(h, tree, "option-last-time")), line, locale);
    assert.equal(h.text(byId(h, tree, "option-last-time-reuse")), button, locale);
  }
});
