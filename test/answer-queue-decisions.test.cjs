const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The Answer queue can show a card without the cached context block the conversation
// card relies on. The two decision lines ("Decided here", "This project") still belong
// to the card there: they are facts about the ledger, not part of the asked/turn lines.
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

const decide = ({ own = [], project = [] } = {}) => async input => input.project
  ? { decisions: own, related: project, relatedTotal: project.length }
  : { decisions: own };

function fixture(t, {
  reader,
  context = true,
  compact = false,
  locale = "en",
  preferences = {},
  surface = "queue",
  cwd = "/work/shop",
} = {}) {
  const agents = { a: { status: "idle", cwd }, b: { status: "idle", cwd } };
  const h = createToolHarness("web", { width: compact ? 380 : 1280, locale, agents, preferences });
  t.after(() => { h.unmount(); h.dispose(); });
  const session = h.load("client/option-session.ts");
  const contexts = h.load("client/answer-context.ts");
  const { setDecisionsForAgentReader } = h.load("client/decisions-for-agent.ts");
  setDecisionsForAgentReader(reader ?? null);
  for (const id of ["a", "b"]) {
    session.publishAssistantReply(id, { at, text: reply });
    if (context) {
      contexts.publishCardContexts(id, new Map([[at, {
        asked: "Compare the options", toolCalls: 2, files: null, plan: null,
        fileDetails: [], moreFiles: 0, readFiles: 0, commands: [], moreCommands: 0,
      }]]));
    }
  }
  const { OptionCard } = h.load("client/components/option-card.tsx");
  const queue = surface === "queue" ? {
    title: "Review", send: async () => {}, blocked: null, queueing: false,
    isCurrent: () => true, focusOptionsOnOpen: false,
  } : undefined;
  const draw = (agentId = "a") => h.draw({ type: OptionCard, props: {
    agentId, at, tokens: h.tokens, surface, compact, ...(queue ? { queue } : {}),
  } });
  return { h, draw, session, agents };
}

test("a queue card shows both decision lines under its context", async t => {
  const { h, draw } = fixture(t, {
    reader: decide({ own: [decision("1", "SQLite")], project: [related("Postgres")] }),
  });
  draw();
  await tick();
  const tree = draw();
  const conversation = byId(h, tree, "option-decisions-toggle");
  const project = byId(h, tree, "option-project-decisions-toggle");
  assert.ok(conversation, "the conversation line is missing on the queue card");
  assert.ok(project, "the project line is missing on a wide queue card");
  assert.equal(h.text(byId(h, conversation, "option-decisions-summary")), "Decided here: SQLite");
  const weekday = new Intl.DateTimeFormat("en", { weekday: "short" }).format(new Date(at - 24 * 60 * 60 * 1000));
  assert.equal(h.text(byId(h, project, "option-project-decisions-summary")), `This project: Postgres · ${weekday}`);
  const contextBlock = byId(h, tree, "option-context");
  assert.ok(contextBlock, "the fixture keeps the queue card's context block");
  const ids = h.nodes(contextBlock, node => ["option-decisions-toggle", "option-project-decisions-toggle"].includes(node.props.testID))
    .map(node => node.props.testID);
  assert.deepEqual(ids, ["option-decisions-toggle", "option-project-decisions-toggle"],
    "This project sits below Decided here inside the context area");
});

test("a queue card with no decisions draws no line", async t => {
  const { h, draw } = fixture(t, { reader: decide() });
  draw();
  await tick();
  const tree = draw();
  assert.equal(byId(h, tree, "option-decisions-toggle"), undefined);
  assert.equal(byId(h, tree, "option-project-decisions-toggle"), undefined);
  assert.ok(byId(h, tree, "option-card"), "the card itself still draws");
});

test("a failed decision read draws no line and leaves the card usable", async t => {
  const { h, draw, session } = fixture(t, { reader: async () => { throw new Error("ledger unavailable"); } });
  draw();
  await tick();
  const tree = draw();
  assert.equal(byId(h, tree, "option-decisions-toggle"), undefined);
  assert.equal(byId(h, tree, "option-project-decisions-toggle"), undefined);
  assert.ok(byId(h, tree, "option-question-stem"), "the question still draws");
  assert.ok(byId(h, tree, "option-send"), "the send control still draws");
  pressA(h, tree);
  assert.equal(session.answeredQuestionCount("a", at), 1, "a letter still answers the card");
});

test("the context switch hides both queue lines", async t => {
  const { h, draw } = fixture(t, {
    preferences: { showAnswerContext: false },
    reader: decide({ own: [decision("1", "SQLite")], project: [related("Postgres")] }),
  });
  draw();
  await tick();
  const tree = draw();
  assert.equal(byId(h, tree, "option-context"), undefined, "the context block stays hidden");
  assert.equal(byId(h, tree, "option-decisions-toggle"), undefined);
  assert.equal(byId(h, tree, "option-project-decisions-toggle"), undefined);
  assert.ok(byId(h, tree, "option-card"), "the card itself still draws");
});

test("switching the queue card switches the decisions with it", async t => {
  const reader = async input => input.project
    ? { decisions: [], related: [], relatedTotal: 0 }
    : { decisions: [decision("1", input.agentId === "a" ? "SQLite" : "Friday")] };
  const { h, draw } = fixture(t, { reader });
  draw("a");
  await tick();
  assert.equal(h.text(byId(h, draw("a"), "option-decisions-summary")), "Decided here: SQLite");
  draw("b");
  await tick();
  assert.equal(h.text(byId(h, draw("b"), "option-decisions-summary")), "Decided here: Friday");
});

test("a queue card without a cached context block still shows its decisions", async t => {
  const { h, draw } = fixture(t, {
    context: false,
    reader: decide({ own: [decision("1", "SQLite")], project: [related("Postgres")] }),
  });
  draw();
  await tick();
  const tree = draw();
  assert.equal(byId(h, tree, "option-context"), undefined, "there is no asked/turn block to draw");
  const conversation = byId(h, tree, "option-decisions-toggle");
  assert.ok(conversation, "the conversation line must not depend on the context block");
  assert.equal(h.text(byId(h, conversation, "option-decisions-summary")), "Decided here: SQLite");
  assert.ok(byId(h, tree, "option-project-decisions-toggle"), "the wide queue keeps the project line");
});

test("a conversation card keeps its old context requirement", async t => {
  const { h, draw } = fixture(t, {
    surface: "popover",
    context: true,
    reader: decide({ own: [decision("1", "SQLite")], project: [related("Postgres")] }),
  });
  draw();
  await tick();
  const withContext = draw();
  assert.ok(byId(h, withContext, "option-decisions-toggle"), "a conversation card still shows Decided here");
  assert.ok(byId(h, withContext, "option-project-decisions-toggle"), "a conversation card still shows This project");

  const noContext = fixture(t, {
    surface: "popover",
    context: false,
    reader: decide({ own: [decision("1", "SQLite")], project: [related("Postgres")] }),
  });
  noContext.draw();
  await tick();
  const tree = noContext.draw();
  assert.equal(byId(noContext.h, tree, "option-decisions-toggle"), undefined,
    "without a context block the conversation card keeps its old behaviour");
  assert.equal(byId(noContext.h, tree, "option-project-decisions-toggle"), undefined);
});

test("a compact queue card keeps only the conversation line", async t => {
  const { h, draw } = fixture(t, {
    compact: true,
    reader: decide({ own: [decision("1", "SQLite")], project: [related("Postgres")] }),
  });
  draw();
  await tick();
  const tree = draw();
  const conversation = byId(h, tree, "option-decisions-toggle");
  assert.ok(conversation, "the narrow queue keeps the conversation line");
  assert.equal(h.text(byId(h, conversation, "option-decisions-summary")), "Decided here: SQLite");
  assert.equal(byId(h, tree, "option-project-decisions-toggle"), undefined,
    "the narrow queue drops the project line");
});

test("a compact queue card without a context block keeps the conversation line only", async t => {
  const { h, draw } = fixture(t, {
    compact: true,
    context: false,
    reader: decide({ own: [decision("1", "SQLite")], project: [related("Postgres")] }),
  });
  draw();
  await tick();
  const tree = draw();
  assert.equal(byId(h, tree, "option-context"), undefined);
  assert.ok(byId(h, tree, "option-decisions-toggle"), "the conversation line still draws");
  assert.equal(byId(h, tree, "option-project-decisions-toggle"), undefined);
});

// The two lists open in a host portal. The queue asks cardOverlayIsOpen() before it takes
// a card key, so an open list has to register like the reply viewer and the turn panel.
test("an open decisions list is registered as a card overlay", async t => {
  const { h, draw, session } = fixture(t, {
    reader: decide({ own: [decision("1", "SQLite")], project: [related("Postgres")] }),
  });
  const overlay = h.load("client/components/option-card.tsx");
  draw();
  await tick();
  const tree = draw();
  assert.equal(overlay.cardOverlayIsOpen(), false, "a card with both lists closed registers nothing");

  byId(h, tree, "option-decisions-toggle").props.onPress();
  const opened = draw();
  assert.ok(h.nodes(opened, node => node.type === "SDK.Modal").length, "the conversation list did not open");
  assert.equal(overlay.cardOverlayIsOpen(), true, "the queue cannot see the open conversation list");
  pressA(h, opened);
  assert.equal(session.answeredQuestionCount("a", at), 0, "a letter must not answer behind the open list");
  h.nodes(opened, node => node.type === "SDK.Modal")[0].props.onOpenChange(false);
  draw();
  assert.equal(overlay.cardOverlayIsOpen(), false, "closing the conversation list gives the keys back");

  byId(h, draw(), "option-project-decisions-toggle").props.onPress();
  const project = draw();
  assert.ok(h.nodes(project, node => node.type === "SDK.Modal").length, "the project list did not open");
  assert.equal(overlay.cardOverlayIsOpen(), true, "the queue cannot see the open project list");
  h.nodes(project, node => node.type === "SDK.Modal")[0].props.onOpenChange(false);
  draw();
  assert.equal(overlay.cardOverlayIsOpen(), false, "closing the project list gives the keys back");
});

// The screen's own key handler is not the only path: a host with the action hooks runs J
// and K through a global action, which never sees the DOM event.
const queueRow = (agentId, title, askedAt) => ({ agentId, title, askedAt, questionCount: 1, firstQuestionTitle: "Pick an approach?" });
const queuePage = (id, askedAt) => ({
  agentId: id, agent: { id, status: "idle", lastUserMessageAt: null },
  entries: [{ timestamp: new Date(askedAt).toISOString(), item: { type: "assistant_message", text: reply } }],
});

function queueFixture(t) {
  const rows = [queueRow("a", "Alpha", at), queueRow("b", "Beta", at - 60_000)];
  const pages = new Map(rows.map(row => [row.agentId, queuePage(row.agentId, row.askedAt)]));
  const agents = {
    ref(ref) {
      const id = ref.id;
      return {
        id,
        timeline: { async refetch() { return pages.get(id); } },
        current: () => null,
        subscribe() { return () => {}; },
        async send() {},
      };
    },
  };
  const h = createToolHarness("web", {
    locale: "en", width: 1280, actionsHost: true, paseo: { agents },
    ui: { AgentChat: props => ({ type: "Host.AgentChat", props }) },
    historyRpc: {
      async unanswered() {
        return {
          rows, unchecked: [],
          checkedConversations: rows.map(row => row.agentId),
          listedConversations: rows.map(row => row.agentId),
          directoryPartial: false,
        };
      },
    },
    preferences: { sendHold: false, textScale: 1 },
  });
  const session = h.load("client/option-session.ts");
  h.load("client/decisions-for-agent.ts").setDecisionsForAgentReader(decide({ own: [decision("1", "SQLite")] }));
  for (const row of rows) session.publishAssistantReply(row.agentId, { at: row.askedAt, text: reply });
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  session.setOptionSender(() => assert.fail("the queue must not use the focused composer's sender"));
  t.after(() => { h.unmount(); session.abortSendHolds(); h.dispose(); });
  const draw = () => h.draw({ type: Screen, props: {
    theme: { colors: {} }, layout: { compact: false, platform: "web" }, host: { id: "host" }, params: {},
  } });
  async function settle() {
    for (let i = 0; i < 6; i++) { draw(); await tick(); }
    return draw();
  }
  const one = (id, root = draw()) => h.nodes(root, node => node.props.testID === id)[0];
  const key = value => {
    let prevented = false;
    one("answer-queue").props.onKeyDown({
      key: value, nativeEvent: {}, target: { closest: () => null }, currentTarget: {},
      preventDefault() { prevented = true; }, stopPropagation() {},
    });
    return prevented;
  };
  const activeTitle = (root = draw()) => {
    const card = one("answer-queue-active", root);
    assert.ok(card, "a card is open");
    const header = h.nodes(card, node => node.props.accessibilityRole === "header")[0];
    assert.ok(header, "the open card names its conversation");
    return h.text(header);
  };
  return { h, draw, settle, one, key, activeTitle };
}

test("the queue shortcuts stay out while a decisions list is open", async t => {
  const q = queueFixture(t);
  const overlay = q.h.load("client/components/option-card.tsx");
  let tree = await q.settle();
  const before = q.activeTitle(tree);
  assert.ok(q.one("option-decisions-toggle", tree), "the fixture queue card shows the conversation line");
  q.one("option-decisions-toggle", tree).props.onPress();
  tree = await q.settle();
  assert.ok(q.h.nodes(tree, node => node.type === "SDK.Modal").length, "the decisions list did not open");
  assert.equal(overlay.cardOverlayIsOpen(), true, "the queue cannot see the open decisions list");
  assert.equal(q.h.runAction("next-card"), "declined", "J acts on the card behind the open list");
  assert.equal(q.h.runAction("previous-card"), "declined", "K acts on the card behind the open list");
  assert.equal(q.key("j"), false, "the fallback J key moved the queue");
  assert.equal(q.key("k"), false, "the fallback K key moved the queue");
  assert.equal(q.key("l"), false, "L skipped the card behind the open list");
  tree = await q.settle();
  assert.equal(q.activeTitle(tree), before, "a shortcut changed the card behind the open list");

  q.h.nodes(tree, node => node.type === "SDK.Modal")[0].props.onOpenChange(false);
  tree = await q.settle();
  assert.equal(overlay.cardOverlayIsOpen(), false, "closing the list gives the shortcuts back");
  assert.equal(q.h.runAction("next-card"), "handled", "the card key still works after closing");
  tree = await q.settle();
  assert.notEqual(q.activeTitle(tree), before, "one action moves one card");
});
