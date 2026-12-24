const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The card carries two grey lines above the question: the last message the person sent
// before the reply, and what that turn did. The second line only states counts the page
// can prove: tool calls in the turn, files an edit detail names, and a plan's first line.

const questions = "1) Pick?\nA One\nB Two\n\nReply: A";
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const settle = () => new Promise(resolve => setImmediate(resolve));

function entry(type, payload, at, turnId) {
  return {
    provider: "mock",
    item: { type, ...payload },
    ...(turnId ? { turnId } : {}),
    timestamp: new Date(at).toISOString(),
    seqStart: at,
    seqEnd: at,
    sourceSeqRanges: [{ startSeq: at, endSeq: at }],
    collapsed: [],
  };
}

const user = (text, at, turnId) => entry("user_message", { text }, at, turnId);
const reply = (text, at, turnId) => entry("assistant_message", { text }, at, turnId);
const shell = (at, turnId) => entry("tool_call", { callId: `c${at}`, name: "Bash", status: "completed", error: null, detail: { type: "shell", command: "ls" } }, at, turnId);
const edit = (filePath, at, turnId) => entry("tool_call", { callId: `c${at}`, name: "Edit", status: "completed", error: null, detail: { type: "edit", filePath } }, at, turnId);
const write = (filePath, at, turnId) => entry("tool_call", { callId: `c${at}`, name: "Write", status: "completed", error: null, detail: { type: "write", filePath } }, at, turnId);
const plan = (text, at, turnId) => entry("tool_call", { callId: `c${at}`, name: "Plan", status: "completed", error: null, detail: { type: "plan", text } }, at, turnId);

function scan(entries) {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const built = contexts.buildCardContexts(entries.map(item => ({
    at: Date.parse(item.timestamp),
    type: item.item.type,
    text: item.item.text,
    ...(item.turnId ? { turnId: item.turnId } : {}),
    ...(item.item.name ? { name: item.item.name } : {}),
    detail: item.item.detail,
  })));
  h.unmount(); h.dispose();
  return built;
}

function cardFixture(t, options = {}) {
  const h = createToolHarness("ios", {
    width: 390,
    agents: { a: { status: "idle" } },
    preferences: { showAnswerCard: true, ...(options.preferences ?? {}) },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const session = h.load("client/option-session.ts");
  const contexts = h.load("client/answer-context.ts");
  const at = 20;
  session.publishAssistantReply("a", { at, text: questions });
  contexts.publishCardContexts("a", contexts.buildCardContexts((options.entries ?? []).map(item => ({
    at: Date.parse(item.timestamp),
    type: item.item.type,
    text: item.item.text,
    ...(item.turnId ? { turnId: item.turnId } : {}),
    ...(item.item.name ? { name: item.item.name } : {}),
    detail: item.item.detail,
  }))));
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  return {
    h, session, contexts,
    draw: () => h.draw({ type: Card, props: { agentId: "a", at, tokens: h.tokens } }),
  };
}

test("the card names the last message the person sent before this reply", t => {
  const f = cardFixture(t, {
    entries: [user("Compare the two storage plans", 1), shell(2), reply(questions, 20)],
  });
  const tree = f.draw();
  const block = byId(f.h, tree, "option-context");
  assert.ok(block, "the context block is missing");
  assert.equal(f.h.text(byId(f.h, tree, "option-context-asked")), "Your last message: Compare the two storage plans");
  // It sits above the question stem, at the very top of the card.
  assert.ok(f.h.text(byId(f.h, tree, "option-card")).startsWith("Your last message:"));
});

test("a machine message sharing the turn neither splits it nor becomes the asked line", t => {
  const contexts = scan([
    user("the real question", 1, "t1"),
    user("[System: background job finished]", 2, "t1"),
    user("CONTEXT: pasted by a tool", 3, "t1"),
    reply(questions, 20, "t1"),
  ]);
  assert.equal(contexts.get(20).asked, "the real question");
});

test("the asked line is one line and ends with an ellipsis when cut", async t => {
  const long = "Please compare these two plans:\n1. the file one\n2. the database one, which is slower and needs a migration, and the team has not agreed to the migration yet, so I want a recommendation before the end of the message";
  const f = cardFixture(t, { entries: [user(long, 1), reply(questions, 20)] });
  let tree = f.draw();
  const collapsed = f.h.text(byId(f.h, tree, "option-context-asked"));
  assert.ok(!collapsed.includes("\n"), "the collapsed line keeps a line break");
  assert.ok(collapsed.endsWith("…"), "the cut line does not end with an ellipsis");
  assert.ok(collapsed.length < long.length);
  byId(f.h, tree, "option-context-asked").props.onPress();
  tree = f.draw();
  const expanded = f.h.text(byId(f.h, tree, "option-context-asked"));
  assert.ok(expanded.includes("before the end of the message"), "the expanded line hides the rest of the message");
  assert.ok(expanded.includes("\n1. the file one"), "the expanded line loses its line breaks");
  byId(f.h, tree, "option-context-asked").props.onPress();
  assert.equal(f.h.text(byId(f.h, f.draw(), "option-context-asked")), collapsed, "the line does not collapse again");
});

test("tool calls are counted for this turn only", t => {
  const contexts = scan([
    user("first", 1), shell(2), shell(3), reply("Not a question.", 4),
    user("second", 5), edit("a.ts", 6), shell(7), reply(questions, 20),
  ]);
  assert.equal(contexts.get(20).toolCalls, 2);
  assert.equal(contexts.get(20).files, 1);
  // The earlier turn keeps its own count.
  assert.equal(contexts.get(4).toolCalls, 2);
  assert.equal(contexts.get(4).files, null);
});

test("files are the distinct paths a tool detail names", t => {
  const contexts = scan([
    user("change them", 1), edit("a.ts", 2), write("b.ts", 3), edit("a.ts", 4), shell(5), reply(questions, 20),
  ]);
  assert.equal(contexts.get(20).toolCalls, 4);
  assert.equal(contexts.get(20).files, 2);
});

test("a tool call whose detail names no file adds no file count", t => {
  const contexts = scan([user("look", 1), shell(2), reply(questions, 20)]);
  assert.equal(contexts.get(20).toolCalls, 1);
  assert.equal(contexts.get(20).files, null);
});

test("the turn line adds a plan's first line", t => {
  const contexts = scan([
    user("plan it", 1), plan("\n  Read the feed\n  Then publish rows", 2), reply(questions, 20),
  ]);
  assert.equal(contexts.get(20).plan, "Read the feed");
});

test("a turn with no tool calls shows the asked line only", t => {
  const f = cardFixture(t, { entries: [user("Just answer this", 1), reply(questions, 20)] });
  const tree = f.draw();
  assert.ok(byId(f.h, tree, "option-context-asked"), "the asked line is missing");
  assert.equal(byId(f.h, tree, "option-context-turn"), undefined, "an empty turn line is drawn");
});

test("a page that starts mid-turn counts what it carries and shows no asked line", t => {
  const contexts = scan([shell(2), reply(questions, 20)]);
  assert.equal(contexts.get(20).asked, null);
  assert.equal(contexts.get(20).toolCalls, 1, "the tool call on the page belongs to this turn");
  const f = cardFixture(t, { entries: [shell(2), reply(questions, 20)] });
  const tree = f.draw();
  assert.ok(byId(f.h, tree, "option-card"), "the card itself must still draw");
  assert.equal(byId(f.h, tree, "option-context-asked"), undefined, "an asked line was invented");
  assert.equal(f.h.text(byId(f.h, tree, "option-context-turn")), "This turn: 1 tool call");
});

test("the compact sheet keeps a short clickable turn line", t => {
  const h = createToolHarness("web", { locale: "en", agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const session = h.load("client/option-session.ts");
  const contexts = h.load("client/answer-context.ts");
  session.publishAssistantReply("a", { at: 20, text: questions });
  contexts.publishCardContexts("a", contexts.buildCardContexts([
    { at: 1, type: "user_message", text: "Compare the two plans" },
    { at: 2, type: "tool_call", detail: { type: "shell", command: "npm test", exitCode: 0 } },
    { at: 20, type: "assistant_message", text: questions },
  ]));
  const Content = h.load("client/components/answer-pill-content.tsx").AnswerPillContent;
  const props = { context: "agent", agentId: "a", workspaceId: "w1", theme: { colors: {} }, close: () => {}, layout: { compact: true, platform: "web" }, host: { id: "h", label: "host" } };
  let tree = h.draw({ type: Content, props });
  assert.ok(byId(h, tree, "option-context-asked"), "the sheet loses the asked line");
  const turn = byId(h, tree, "option-context-turn");
  assert.ok(turn, "the sheet hides the turn line");
  assert.equal(h.text(turn), "1 command");
  turn.props.onPress();
  tree = h.draw({ type: Content, props });
  assert.ok(byId(h, tree, "option-turn-details"), "the compact turn line does not open the panel");
  assert.ok(byId(h, tree, "option-send"), "the sheet still shows Send");
});

test("the settings switch turns the block off", t => {
  const f = cardFixture(t, {
    entries: [user("Compare the two plans", 1), reply(questions, 20)],
    preferences: { showAnswerContext: false },
  });
  const tree = f.draw();
  assert.equal(byId(f.h, tree, "option-context"), undefined);
});

test("the settings switch is on by default in all three languages", async t => {
  const resources = Object.fromEntries(["en", "zh-CN", "ja"].map(locale => [locale, require(`../client/locales/${locale}.json`)]));
  for (const locale of ["en", "zh-CN", "ja"]) {
    const h = createToolHarness("ios", {
      locale,
      settingsPage: true,
      // A host write answers "saved" with the values it stored; the switch only shows a
      // change the host accepted.
      presentationHost: {
        rpc: async (contract, input) => contract.name.endsWith(".read")
          ? { status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }
          : { status: "saved", revision: "1", values: structuredClone(input.values) },
      },
    });
    t.after(() => { h.unmount(); h.dispose(); });
    const preferences = h.load("client/preferences.ts");
    assert.equal(preferences.DEFAULT_PREFERENCES.showAnswerContext, true, `${locale}: the switch no longer defaults on`);
    await settle();
    const Page = h.load("client/settings-page.tsx").ClearChatSettingsPage;
    const tree = h.draw({ type: Page, props: { theme: { colors: {} } } });
    const copy = resources[locale].settings.answerContext;
    const toggle = h.nodes(tree, node => node.props.accessibilityRole === "switch" && node.props.accessibilityLabel === copy.label)[0];
    assert.ok(toggle, `${locale}: the switch is missing`);
    assert.equal(toggle.props["aria-checked"], true, `${locale}: the switch is not on`);
    assert.ok(h.text(tree).includes(copy.description), `${locale}: the switch description is missing`);
    toggle.props.onPress();
    await settle();
    assert.equal(preferences.getEnhancerPreferences().showAnswerContext, false, `${locale}: the switch did not store the choice`);
  }
});

test("the asked and turn lines follow the interface language", t => {
  const resources = Object.fromEntries(["en", "zh-CN", "ja"].map(locale => [locale, require(`../client/locales/${locale}.json`)]));
  for (const locale of ["en", "zh-CN", "ja"]) {
    const h = createToolHarness("ios", { locale, agents: { a: { status: "idle" } } });
    t.after(() => { h.unmount(); h.dispose(); });
    const session = h.load("client/option-session.ts");
    const contexts = h.load("client/answer-context.ts");
    session.publishAssistantReply("a", { at: 20, text: questions });
    contexts.publishCardContexts("a", contexts.buildCardContexts([
      { at: 1, type: "user_message", text: "Short question" },
      { at: 2, type: "tool_call", detail: { type: "edit", filePath: "a.ts" } },
      { at: 3, type: "tool_call", detail: { type: "edit", filePath: "b.ts" } },
      { at: 20, type: "assistant_message", text: questions },
    ]));
    const Card = h.load("client/components/option-card.tsx").OptionCard;
    const tree = h.draw({ type: Card, props: { agentId: "a", at: 20, tokens: h.tokens } });
    const copy = resources[locale].answerCard.context;
    assert.equal(h.text(byId(h, tree, "option-context-asked")), copy.asked.replace("{{text}}", "Short question"));
    const files = copy.files.replace("{{count}}", "2");
    const toolCalls = copy.toolCalls.replace("{{count}}", "2");
    assert.equal(h.text(byId(h, tree, "option-context-turn")), copy.turn.replace("{{parts}}", `${toolCalls} · ${files}`));
  }
});

test("the feed publishes the turn context with the card it belongs to", async t => {
  const h = createToolHarness("web", {
    presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true, answerDrafts: {} } }) },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const feed = h.load("client/answer-feed.ts");
  const contexts = h.load("client/answer-context.ts");
  const subscriptions = [];
  const agent = {
    async refresh() { return { agent: { id: "a", activeTurn: null } }; },
    timeline: {
      async refetch() {
        return {
          requestId: "r", agentId: "a", agent: null, direction: "tail", projection: "projected",
          epoch: "e1", reset: false, staleCursor: false, gap: false,
          window: { minSeq: 0, maxSeq: 20, nextSeq: 21 }, startCursor: null, endCursor: { epoch: "e1", seq: 20 },
          hasOlder: false, hasNewer: false, error: null,
          entries: [
            user("Ship the parser change", 1, "t1"),
            shell(2, "t1"),
            edit("client/answer-feed.ts", 3, "t1"),
            reply(questions, 20, "t1"),
          ],
        };
      },
      subscribe(handler) {
        subscriptions.push(handler);
        const stop = () => {};
        return Object.assign(stop, { ready: Promise.resolve(), async release() { stop(); } });
      },
    },
  };
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: { agents: { ref: () => agent } }, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;
  await settle();
  const context = contexts.getCardContext("a", 20);
  assert.ok(context, "the feed did not publish a context for the finished reply");
  assert.equal(context.asked, "Ship the parser change");
  assert.equal(context.toolCalls, 2);
  assert.equal(context.files, 1);
});

test("the stored asked text is capped, and clearing the conversation frees it", t => {
  const long = "x".repeat(10_000);
  const contexts = scan([user(long, 1), reply(questions, 20)]);
  assert.equal(contexts.get(20).asked.length, 4000, "the expandable line keeps at most 4 KB of text");

  const f = cardFixture(t, { entries: [user("Short question", 1), reply(questions, 20)] });
  assert.ok(f.contexts.getCardContext("a", 20), "the context is published");
  f.contexts.clearCardContexts("a");
  assert.equal(f.contexts.getCardContext("a", 20), null,
    "a conversation that is no longer visible keeps no message text");
});

test("the context toggle labels the action without hiding the message from a screen reader", t => {
  const f = cardFixture(t, { entries: [user("Compare the plans", 1), reply(questions, 20)] });
  const tree = f.draw();
  const toggle = byId(f.h, tree, "option-context-asked");
  assert.equal(toggle.props.accessibilityLabel, undefined,
    "a label on the pressable would replace the message text");
  assert.equal(toggle.props.accessibilityHint, "Show the full message");
  assert.ok(f.h.text(toggle).includes("Your last message: Compare the plans"));
});
