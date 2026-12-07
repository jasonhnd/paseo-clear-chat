const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// One card, one question, one project. The card asks the daemon for its conversation's
// decisions and, when the agent's snapshot carries a cwd, for that project's related ones.
const at = new Date(2026, 11, 5, 12).getTime();
const reply = "1) Pick an approach?\nA One\nB Two\n\nReply with 1A.";
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const tick = () => new Promise(setImmediate);
const structure = tree => JSON.stringify(tree, (_key, value) => typeof value === "function" ? undefined : value);

function pressA(h, tree) {
  byId(h, tree, "option-card").props.onKeyDown({
    key: "a", nativeEvent: {}, target: { getAttribute: () => null, closest: () => null },
    preventDefault() {}, stopPropagation() {},
  });
}

function decision(key, optionText, fields = {}) {
  return { key, at, letter: "A", questionText: "Which option?", optionText, ...fields };
}

/** One related decision as the daemon returns it: another conversation in the same project. */
function related(optionText, fields = {}) {
  return {
    at: at - 24 * 60 * 60 * 1000,
    agentId: "b",
    title: "API talk",
    letter: "B",
    optionText,
    questionText: "数据库用哪个？",
    options: [{ letter: "A", text: "MySQL" }, { letter: "B", text: optionText }],
    ...fields,
  };
}

function fixture(t, { reader, context = true, compact = false, locale = "en", preferences = {}, cwd = "/work/shop", replyText = reply } = {}) {
  const agents = { a: { status: "idle", ...(cwd ? { cwd } : {}) }, b: { status: "idle", cwd: "/work/other" } };
  const h = createToolHarness("web", { width: compact ? 380 : 1280, locale, agents, preferences });
  t.after(() => { h.unmount(); h.dispose(); });
  const session = h.load("client/option-session.ts");
  const contexts = h.load("client/answer-context.ts");
  const { setDecisionsForAgentReader } = h.load("client/decisions-for-agent.ts");
  setDecisionsForAgentReader(reader ?? null);
  for (const id of ["a", "b"]) {
    session.publishAssistantReply(id, { at, text: replyText });
    if (context) contexts.publishCardContexts(id, new Map([[at, { asked: "Compare the options", toolCalls: 2, files: null, plan: null, fileDetails: [], moreFiles: 0, readFiles: 0, commands: [], moreCommands: 0 }]]));
  }
  const { OptionCard } = h.load("client/components/option-card.tsx");
  const draw = (agentId = "a") => h.draw({ type: OptionCard, props: { agentId, at, tokens: h.tokens, surface: "popover", compact } });
  return { h, draw, agents, session };
}

const emptyRead = async () => ({ decisions: [], related: [], relatedTotal: 0 });

test("no related decision leaves the card exactly as it was", async t => {
  const baseline = fixture(t, { reader: async () => ({ decisions: [] }) });
  const expected = structure(baseline.draw());
  await tick();
  assert.equal(structure(baseline.draw()), expected, "the plain read adds no line");

  const { h, draw } = fixture(t, { reader: emptyRead });
  draw();
  await tick();
  const tree = draw();
  assert.equal(byId(h, tree, "option-project-decisions-toggle"), undefined);
  assert.equal(structure(tree), expected, "an empty related list adds no line and no placeholder");
});

test("the line names the earlier choice and its weekday, under Decided here", async t => {
  const { h, draw } = fixture(t, {
    reader: async () => ({ decisions: [decision("1", "SQLite")], related: [related("Postgres")], relatedTotal: 1 }),
  });
  draw();
  await tick();
  const tree = draw();
  const conversation = byId(h, tree, "option-decisions-toggle");
  const project = byId(h, tree, "option-project-decisions-toggle");
  assert.ok(conversation, "the conversation line keeps its place");
  assert.ok(project, "the project line exists");
  const weekday = new Intl.DateTimeFormat("en", { weekday: "short" }).format(new Date(at - 24 * 60 * 60 * 1000));
  const summary = byId(h, project, "option-project-decisions-summary");
  assert.equal(h.text(summary), `This project: Postgres · ${weekday}`);
  assert.equal(project.props.accessibilityLabel, `This project: Postgres · ${weekday}`);
  assert.equal(summary.props.numberOfLines, 1);
  assert.equal(summary.props.ellipsizeMode, "tail");
  assert.equal(project.props.accessibilityState.expanded, false);
  const grey = h.nodes(tree, node => ["option-decisions-toggle", "option-project-decisions-toggle"].includes(node.props.testID));
  assert.deepEqual(grey.map(node => node.props.testID), ["option-decisions-toggle", "option-project-decisions-toggle"],
    "This project sits below Decided here");
});

test("the card asks once for this conversation and once for the project", async t => {
  const calls = [];
  const { h, draw } = fixture(t, { reader: async input => { calls.push(input); return { decisions: [], related: [], relatedTotal: 0 }; } });
  draw();
  await tick();
  draw();
  await tick();
  assert.equal(calls.length, 2, "a redraw does not ask again");
  assert.deepEqual(calls[0], { agentId: "a" }, "Decided here never depends on the project read");
  assert.deepEqual(calls[1], {
    agentId: "a",
    project: "/work/shop",
    questions: [{ text: "Pick an approach?", options: [{ letter: "A", text: "One" }, { letter: "B", text: "Two" }] }],
  });
});

test("a host that answers another shape leaves the card unchanged", async t => {
  const baseline = fixture(t, {});
  const expected = structure(baseline.draw());
  await tick();
  // A settings payload for an unrelated contract, or a partial older host: no arrays at all.
  const { h, draw } = fixture(t, { reader: async () => ({ status: "ready", revision: "0", values: {} }) });
  draw();
  await tick();
  const tree = draw();
  assert.equal(byId(h, tree, "option-project-decisions-toggle"), undefined);
  assert.equal(structure(tree), expected, "an unusable answer is no answer, never a broken card");
});

test("a failed project read never takes this conversation's line with it", async t => {
  const calls = [];
  const { h, draw } = fixture(t, {
    reader: async input => {
      calls.push(input);
      if (input.project) throw new Error("the related read failed");
      return { decisions: [decision("1", "One")] };
    },
  });
  draw();
  await tick();
  const tree = draw();
  assert.ok(byId(h, tree, "option-decisions-toggle"), "Decided here still draws");
  assert.equal(byId(h, tree, "option-project-decisions-toggle"), undefined);
  assert.equal(calls.length, 2);
});

test("a blank question stem keeps Decided here and asks for no related read", async t => {
  const calls = [];
  const contract = h => h.load("shared/decisions-for-agent.ts").decisionsForAgentRpc;
  const { h, draw } = fixture(t, {
    replyText: "A One\nB Two\n\nReply with A.",
    reader: async input => {
      calls.push(input);
      assert.equal(contract(h).input.safeParse(input).success, true, JSON.stringify(input));
      return input.questions ? { decisions: [], related: [], relatedTotal: 0 } : { decisions: [decision("1", "One")] };
    },
  });
  draw();
  await tick();
  const tree = draw();
  assert.ok(byId(h, tree, "option-decisions-toggle"), "Decided here still draws");
  assert.equal(byId(h, tree, "option-project-decisions-toggle"), undefined);
  assert.deepEqual(calls, [{ agentId: "a" }], "the blank question is never sent");
});

test("more than two related decisions says how many it left out and the opened list shows every one", async t => {
  const { h, draw } = fixture(t, {
    reader: async () => ({
      decisions: [],
      related: [
        related("Postgres"),
        related("SQLite", { agentId: "c", at: at - 2 * 24 * 60 * 60 * 1000 }),
        related("MySQL", { agentId: "d", at: at - 3 * 24 * 60 * 60 * 1000 }),
      ],
      relatedTotal: 3,
    }),
  });
  draw();
  await tick();
  const tree = draw();
  const weekday = new Intl.DateTimeFormat("en", { weekday: "short" }).format(new Date(at - 24 * 60 * 60 * 1000));
  const older = new Intl.DateTimeFormat("en", { weekday: "short" }).format(new Date(at - 2 * 24 * 60 * 60 * 1000));
  const toggle = byId(h, tree, "option-project-decisions-toggle");
  assert.equal(h.text(byId(h, toggle, "option-project-decisions-summary")),
    `This project: Postgres · ${weekday}; SQLite · ${older}`);
  assert.match(h.text(toggle), /1 more ›$/);
  assert.equal(toggle.props.accessibilityLabel, `This project: Postgres · ${weekday}; SQLite · ${older} 1 more`);
  toggle.props.onPress();
  const opened = draw();
  const list = byId(h, opened, "option-project-decisions-detail");
  const rows = h.nodes(list, node => node.props.testID === "option-project-decisions-row");
  assert.equal(rows.length, 3, "every related decision is in the opened list, not only the two on the line");
});

test("the expanded list shows the date, the earlier question and every option it offered", async t => {
  const { h, draw } = fixture(t, {
    reader: async () => ({ decisions: [], related: [related("Postgres", { letter: "B", letters: undefined })], relatedTotal: 1 }),
  });
  draw();
  await tick();
  const closed = draw();
  byId(h, closed, "option-project-decisions-toggle").props.onPress();
  const opened = draw();
  const modal = h.nodes(opened, node => node.type === "SDK.Modal")[0];
  assert.equal(modal.props.title, "Decided in this project");
  assert.equal(byId(h, opened, "option-project-decisions-toggle").props.accessibilityState.expanded, true);
  const list = byId(h, modal, "option-project-decisions-detail");
  assert.equal(list.type, "SDK.FlatList");
  assert.equal(list.props.style.maxHeight, 280);
  const rows = h.nodes(list, node => node.props.testID === "option-project-decisions-row");
  assert.equal(rows.length, 1);
  assert.match(h.text(rows[0]), /Dec 4, 2026/);
  assert.match(h.text(rows[0]), /数据库用哪个？/);
  assert.match(h.text(rows[0]), /A — MySQL/);
  assert.match(h.text(rows[0]), /B — Postgres/);
  assert.match(h.text(rows[0]), /Your answer then: B/);
  assert.deepEqual(structure(byId(h, opened, "option-question-scroll")), structure(byId(h, closed, "option-question-scroll")));
  modal.props.onOpenChange(false);
  assert.equal(byId(h, draw(), "option-project-decisions-detail"), undefined);
  assert.equal(byId(h, draw(), "option-project-decisions-toggle").props.accessibilityState.expanded, false);
});

test("a letter pressed while the project list is open never answers the card", async t => {
  const { h, draw, session } = fixture(t, {
    reader: async () => ({ decisions: [], related: [related("Postgres")], relatedTotal: 1 }),
  });
  draw();
  await tick();
  byId(h, draw(), "option-project-decisions-toggle").props.onPress();
  const opened = draw();
  byId(h, opened, "option-card").props.onKeyDown({
    key: "a", nativeEvent: {}, target: { getAttribute: () => null },
    preventDefault: () => assert.fail("the open list must own the key"),
  });
  assert.equal(session.answeredQuestionCount("a", at), 0);
  h.nodes(opened, node => node.type === "SDK.Modal")[0].props.onOpenChange(false);
  pressA(h, draw());
  assert.equal(session.answeredQuestionCount("a", at), 1, "the shortcut works again once the list is closed");
});

test("turning off the context switch hides both grey lines", async t => {
  const preferences = { showAnswerContext: false };
  const baseline = fixture(t, { preferences });
  const expected = structure(baseline.draw());
  const { h, draw } = fixture(t, {
    preferences,
    reader: async () => ({ decisions: [decision("1", "SQLite")], related: [related("Postgres")], relatedTotal: 1 }),
  });
  draw();
  await tick();
  const tree = draw();
  assert.equal(byId(h, tree, "option-context"), undefined);
  assert.equal(byId(h, tree, "option-project-decisions-toggle"), undefined);
  assert.equal(structure(tree), expected);
});

test("the project line does not depend on the Last time switch", async t => {
  const { h, draw } = fixture(t, {
    preferences: { showLastDecision: false },
    reader: async () => ({ decisions: [], related: [related("Postgres")], relatedTotal: 1 }),
  });
  draw();
  await tick();
  assert.ok(byId(h, draw(), "option-project-decisions-toggle"));
});

test("a conversation without a project asks only for its own decisions", async t => {
  const calls = [];
  // A conversation without a project gets the old shape from the daemon: no related fields at all.
  const { h, draw } = fixture(t, { cwd: null, reader: async input => { calls.push(input); return { decisions: [] }; } });
  draw();
  await tick();
  assert.deepEqual(calls[0], { agentId: "a" });
  assert.equal(byId(h, draw(), "option-project-decisions-toggle"), undefined);
});

test("switching conversations drops the previous project line instead of showing it for another chat", async t => {
  const { h, draw } = fixture(t, {
    reader: async ({ agentId }) => agentId === "a"
      ? { decisions: [], related: [related("Postgres")], relatedTotal: 1 }
      : { decisions: [], related: [related("SQLite", { agentId: "z" })], relatedTotal: 1 },
  });
  draw("a");
  await tick();
  assert.ok(byId(h, draw("a"), "option-project-decisions-toggle"));
  const weekday = new Intl.DateTimeFormat("en", { weekday: "short" }).format(new Date(at - 24 * 60 * 60 * 1000));
  assert.equal(byId(h, draw("b"), "option-project-decisions-toggle"), undefined, "no line until the other read settles");
  await tick();
  assert.equal(h.text(byId(h, draw("b"), "option-project-decisions-summary")), `This project: SQLite · ${weekday}`);
});

test("each locale shows the line in its own words", async t => {
  const copy = { en: "This project: ", "zh-CN": "本项目定过：", ja: "このプロジェクトの決定：" };
  for (const [locale, prefix] of Object.entries(copy)) {
    const { h, draw } = fixture(t, {
      locale,
      reader: async () => ({ decisions: [], related: [related("Postgres")], relatedTotal: 1 }),
    });
    draw();
    await tick();
    const summary = byId(h, draw(), "option-project-decisions-summary");
    assert.ok(h.text(summary).startsWith(prefix), `${locale}: ${h.text(summary)}`);
  }
});

test("compact rows keep the host touch height and take a focus ring", async t => {
  const { h, draw } = fixture(t, {
    compact: true,
    reader: async () => ({ decisions: [], related: [related("Postgres")], relatedTotal: 1 }),
  });
  draw();
  await tick();
  const toggle = byId(h, draw(), "option-project-decisions-toggle");
  assert.equal(toggle.props.style[1].minHeight, 44);
  assert.equal(toggle.props.style[2].outlineStyle, "none");
  toggle.props.onFocus();
  assert.equal(byId(h, draw(), "option-project-decisions-toggle").props.style[2].outlineStyle, "solid");
  toggle.props.onBlur();
  assert.equal(byId(h, draw(), "option-project-decisions-toggle").props.style[2].outlineStyle, "none");
});