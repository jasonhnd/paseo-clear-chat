const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Automatic turns (started by a system envelope or a delivered prompt row) are split
// with the host's own turn rule, so each turn counts only its own files and commands.
// Such a turn has no "Your last message" line even when an earlier turn on the page does,
// and its envelope text never reaches the card, the panel, the copy or a screen reader.

const questions = "1) Pick?\nA One\nB Two\n\nReply: A";
const queueReply = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";
const envelope = "【通知】请继续完成这一步";
const settle = () => new Promise(resolve => setImmediate(resolve));
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const resources = Object.fromEntries(["en", "zh-CN", "ja"].map(locale => [locale, require(`../client/locales/${locale}.json`)]));

const diffFor = path => ["diff --git a/" + path + " b/" + path, "--- a/" + path, "+++ b/" + path, "@@ -1,1 +1,2 @@", "-old", "+new", "+extra"].join("\n");

const user = (text, at, turnId) => ({ at, type: "user_message", text, ...(turnId ? { turnId } : {}) });
const reply = (at, turnId, text = questions) => ({ at, type: "assistant_message", text, ...(turnId ? { turnId } : {}) });
const tool = (detail, at, turnId, name) => ({ at, type: "tool_call", detail, ...(turnId ? { turnId } : {}), ...(name ? { name } : {}) });
const edit = (filePath, at, turnId) => tool({ type: "edit", filePath, unifiedDiff: diffFor(filePath) }, at, turnId);
const write = (filePath, at, turnId) => tool({ type: "write", filePath }, at, turnId);
const shell = (command, at, turnId, exitCode = 0) => tool({ type: "shell", command, exitCode }, at, turnId);
const read = (filePath, at, turnId) => tool({ type: "read", filePath }, at, turnId);
const plan = (text, at, turnId) => tool({ type: "plan", text }, at, turnId);
const delivered = (name, at, turnId) => tool({}, at, turnId, name);

function scan(entries) {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const built = contexts.buildCardContexts(entries);
  h.unmount(); h.dispose();
  return built;
}

function labelsIn(tree) {
  const out = [];
  const visit = node => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== "object") return;
    for (const key of ["accessibilityLabel", "accessibilityHint"]) {
      const value = node.props?.[key];
      if (typeof value === "string" && value) out.push(value);
    }
    visit(node.props?.children);
  };
  visit(tree);
  return out;
}

function assertNoEnvelope(h, tree, copy, text = envelope) {
  const shown = h.text(tree) ?? "";
  assert.equal(shown.includes(text), false, "the surface shows the envelope text");
  for (const label of labelsIn(tree)) {
    assert.equal(label.includes(text), false, `an accessible name carries the envelope text: ${label}`);
  }
  const askedPrefix = copy.answerCard.context.asked.replace("{{text}}", "");
  assert.equal(shown.includes(askedPrefix), false, "the asked line is drawn without an asked message");
}

function cardFixture(t, options = {}) {
  const h = createToolHarness(options.platform ?? "web", {
    width: options.width ?? 390,
    height: 900,
    locale: options.locale ?? "en",
    agents: { a: { status: "idle" } },
    preferences: { showAnswerCard: true, showAnswerContext: true, ...(options.preferences ?? {}) },
    ...(options.copyText ? { copyText: options.copyText } : {}),
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const session = h.load("client/option-session.ts");
  const contexts = h.load("client/answer-context.ts");
  const at = options.at ?? 20;
  session.publishAssistantReply("a", { at, text: options.replyText ?? questions });
  contexts.publishCardContexts("a", contexts.buildCardContexts(options.entries ?? []));
  if (options.tps) contexts.attachTurnTps("a", at, options.tps);
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const draw = (extra = {}) => h.draw({ type: Card, props: {
    agentId: "a", at, tokens: h.tokens,
    ...(options.compact ? { compact: true } : {}),
    ...extra,
  } });
  const one = (id, tree) => byId(h, tree ?? draw(), id);
  const press = (id, tree) => {
    const node = one(id, tree);
    assert.ok(node, `missing ${id}`);
    node.props.onPress();
    return draw();
  };
  return { h, session, contexts, at, draw, one, press, copy: resources[options.locale ?? "en"] };
}

function pillFixture(t, options = {}) {
  const locale = options.locale ?? "en";
  const h = createToolHarness("web", {
    locale, width: 1280, height: 800,
    agents: { a: { status: "idle" } },
    preferences: { showAnswerCard: true, showAnswerContext: true },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const contexts = h.load("client/answer-context.ts");
  const at = options.at ?? 20;
  contexts.publishCardContexts("a", contexts.buildCardContexts(options.entries ?? []));
  contexts.attachTurnTps("a", at, options.tps ?? { tokens: 1600, tokensPerSecond: 425 });
  const Pill = h.load("client/components/turn-tps-pill.tsx").TurnTpsPill;
  const props = {
    workspaceId: "w1", agentId: "a", openScreen() {}, openPopover() {},
    theme: {
      colors: {
        surface0: "#111111", surface1: "#1a1a1a", surface2: "#222222", border: "#333333",
        foreground: "#eeeeee", foregroundMuted: "#8a8a8a", accent: "#4f9dff", accentForeground: "#000000",
        statusSuccess: "#4cb782", statusWarning: "#d9a53f", statusDanger: "#ff6b6b",
      },
      fontSize: { sm: 12, base: 14 },
    },
    host: { id: "h", label: "Host" }, layout: { compact: false, platform: "web" },
  };
  const draw = () => h.draw({ type: Pill, props });
  const one = (id, tree) => byId(h, tree ?? draw(), id);
  const press = (id, tree) => {
    const node = one(id, tree);
    assert.ok(node, `missing ${id}`);
    node.props.onPress();
    return draw();
  };
  return { h, contexts, at, draw, one, press, copy: resources[locale] };
}

function queueFixture(t, options = {}) {
  const locale = options.locale ?? "en";
  const NOW = Date.UTC(2026, 0, 4, 12);
  const askedAt = NOW - 60_000;
  const row = { agentId: "qa", title: "Queued conversation", askedAt, questionCount: 1, firstQuestionTitle: "Which plan?" };
  const entry = (type, payload, at, turnId) => ({
    timestamp: new Date(at).toISOString(),
    ...(turnId ? { turnId } : {}),
    item: { type, ...payload },
  });
  const page = {
    agentId: "qa",
    agent: { id: "qa", status: "idle", lastUserMessageAt: new Date(askedAt - 3000).toISOString() },
    entries: [
      entry("user_message", { text: envelope }, askedAt - 3000, "t1"),
      entry("tool_call", { callId: "c1", name: "Edit", status: "completed", error: null,
        detail: { type: "edit", filePath: "src/auto.ts", unifiedDiff: diffFor("src/auto.ts") } }, askedAt - 2000, "t1"),
      entry("tool_call", { callId: "c2", name: "Bash", status: "completed", error: null,
        detail: { type: "shell", command: "npm test", exitCode: 1 } }, askedAt - 1000, "t1"),
      entry("assistant_message", { text: queueReply }, askedAt, "t1"),
    ],
  };
  const agents = { ref: () => ({
    id: "qa",
    timeline: { refetch: async () => page },
    subscribe: () => () => {},
    send: async () => {},
  }) };
  const h = createToolHarness("web", {
    locale, width: 1280, height: 900,
    agents: { qa: { status: "idle" } },
    paseo: { agents },
    historyRpc: {
      async unanswered() {
        return { rows: [row], unchecked: [], checkedConversations: ["qa"], listedConversations: ["qa"], directoryPartial: false };
      },
    },
    preferences: { showAnswerCard: true, showAnswerContext: true },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  const draw = () => h.draw({ type: Screen, props: {
    theme: { colors: {} }, layout: { compact: false, platform: "web" }, host: { id: "host" }, params: {},
  } });
  const one = (id, tree) => h.nodes(tree ?? draw(), node => node.props.testID === id)[0];
  const settleQueue = async () => { for (let i = 0; i < 6; i += 1) { draw(); await settle(); } return draw(); };
  return { h, draw, one, settleQueue, askedAt, copy: resources[locale] };
}

test("an automatic page records its turn context and draws no asked line", t => {
  const entries = [
    user(envelope, 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    shell("npm test", 3, "t1", 1),
    reply(20, "t1"),
  ];
  const contexts = scan(entries);
  const context = contexts.get(20);
  assert.ok(context, "the automatic turn recorded no context");
  assert.equal(context.asked, null, "an automatic turn borrowed words for the asked line");
  assert.equal(context.toolCalls, 2);
  assert.equal(context.files, 1);
  assert.deepEqual(context.fileDetails, [{ path: "src/a.ts", added: 2, deleted: 1 }]);
  assert.deepEqual(context.commands, [{ command: "npm test", exitCode: 1 }]);

  const f = cardFixture(t, { entries });
  const tree = f.draw();
  assert.equal(f.one("option-context-asked", tree), undefined, "an asked line appeared for an automatic turn");
  assert.equal(f.h.text(f.one("option-context-turn", tree)), "This turn: 2 tool calls · 1 file edited");
  const opened = f.press("option-context-turn", tree);
  assert.equal(f.one("option-turn-asked", opened), undefined, "the panel invented an asked line");
  assert.equal(f.h.text(f.one("option-turn-file-0", opened)), "src/a.ts +2 −1");
  assert.equal(f.h.text(f.one("option-turn-command-0", opened)), "npm test · exit 1");
  assertNoEnvelope(f.h, opened, f.copy);
});

test("a later automatic turn counts only its own files and commands", t => {
  const entries = [
    user("Ship the parser change", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    shell("npm test", 3, "t1"),
    reply(10, "t1", "Done."),
    user(envelope, 20, "t2"),
    edit("src/b.ts", 21, "t2"),
    shell("npm run lint", 22, "t2"),
    reply(30, "t2"),
  ];
  const contexts = scan(entries);
  const first = contexts.get(10);
  assert.equal(first.asked, "Ship the parser change");
  assert.equal(first.toolCalls, 2);
  assert.deepEqual(first.fileDetails.map(file => file.path), ["src/a.ts"]);
  assert.deepEqual(first.commands.map(command => command.command), ["npm test"]);

  const second = contexts.get(30);
  assert.ok(second, "the automatic turn recorded no context");
  assert.equal(second.asked, null, "the automatic turn carried the earlier human message");
  assert.equal(second.toolCalls, 2, "the earlier turn's tool calls were added to this turn");
  assert.equal(second.files, 1);
  assert.deepEqual(second.fileDetails.map(file => file.path), ["src/b.ts"]);
  assert.deepEqual(second.commands.map(command => command.command), ["npm run lint"]);

  const f = cardFixture(t, { entries, at: 30 });
  const tree = f.draw();
  assert.equal(f.one("option-context-asked", tree), undefined);
  assert.equal(f.h.text(f.one("option-context-turn", tree)), "This turn: 2 tool calls · 1 file edited");
  const opened = f.press("option-context-turn", tree);
  assert.equal(f.h.text(f.one("option-turn-file-0", opened)), "src/b.ts +2 −1");
  assert.equal(f.one("option-turn-file-1", opened), undefined, "the earlier turn's file leaked in");
  assert.equal(f.h.text(f.one("option-turn-command-0", opened)), "npm run lint · exit 0");
  assert.equal(f.one("option-turn-command-1", opened), undefined, "the earlier turn's command leaked in");
});

test("three turns in a row each keep their own counts", t => {
  const entries = [
    user("first", 1, "t1"),
    shell("ls", 2, "t1"),
    reply(3, "t1", "ok"),
    user(envelope, 10, "t2"),
    edit("src/a.ts", 11, "t2"),
    shell("npm test", 12, "t2"),
    reply(13, "t2", "q1"),
    user("【通知】第二条自动消息", 20, "t3"),
    read("src/c.ts", 21, "t3"),
    plan("Third plan\nThen stop", 22, "t3"),
    reply(23, "t3", "q2"),
  ];
  const contexts = scan(entries);
  assert.deepEqual(
    { asked: contexts.get(3).asked, toolCalls: contexts.get(3).toolCalls, files: contexts.get(3).files, commands: contexts.get(3).commands },
    { asked: "first", toolCalls: 1, files: null, commands: [{ command: "ls", exitCode: 0 }] });
  assert.equal(contexts.get(13).asked, null);
  assert.equal(contexts.get(13).toolCalls, 2);
  assert.deepEqual(contexts.get(13).fileDetails.map(file => file.path), ["src/a.ts"]);
  assert.deepEqual(contexts.get(13).commands.map(command => command.command), ["npm test"]);
  assert.equal(contexts.get(23).asked, null);
  assert.equal(contexts.get(23).toolCalls, 2);
  assert.equal(contexts.get(23).files, null);
  assert.equal(contexts.get(23).readFiles, 1);
  assert.deepEqual(contexts.get(23).commands, []);
  assert.equal(contexts.get(23).plan, "Third plan");
});

test("an automatic message with the same turn id does not split the turn", t => {
  const entries = [
    user("human task", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    user(envelope, 3, "t1"),
    shell("npm test", 4, "t1"),
    reply(5, "t1"),
    user(envelope, 10, "t2"),
    edit("src/b.ts", 11, "t2"),
    user("[System: background job finished]", 12, "t2"),
    shell("npm run b", 13, "t2"),
    reply(14, "t2"),
  ];
  const contexts = scan(entries);
  const human = contexts.get(5);
  assert.equal(human.asked, "human task");
  assert.equal(human.toolCalls, 2);
  assert.deepEqual(human.fileDetails.map(file => file.path), ["src/a.ts"]);
  assert.deepEqual(human.commands.map(command => command.command), ["npm test"]);
  const automatic = contexts.get(14);
  assert.equal(automatic.asked, null);
  assert.equal(automatic.toolCalls, 2);
  assert.deepEqual(automatic.fileDetails.map(file => file.path), ["src/b.ts"]);
  assert.deepEqual(automatic.commands.map(command => command.command), ["npm run b"]);
});

test("a background turn without turn ids starts at its trigger row", t => {
  const entries = [
    user("human start", 1),
    shell("ls", 2),
    reply(3),
    delivered("heartbeat", 10),
    edit("src/bg.ts", 11),
    shell("make bg", 12),
    reply(20),
  ];
  const contexts = scan(entries);
  const human = contexts.get(3);
  assert.equal(human.asked, "human start");
  assert.equal(human.toolCalls, 1);
  assert.deepEqual(human.commands.map(command => command.command), ["ls"]);
  const background = contexts.get(20);
  assert.ok(background, "the background turn recorded no context");
  assert.equal(background.asked, null, "the background turn borrowed the earlier human message");
  assert.equal(background.toolCalls, 3, "the trigger row and the two tool calls belong to this turn");
  assert.equal(background.files, 1);
  assert.deepEqual(background.fileDetails.map(file => file.path), ["src/bg.ts"]);
  assert.deepEqual(background.commands, [{ command: "make bg", exitCode: 0 }]);
});

test("a human message in the middle of a turn starts its own count", t => {
  const entries = [
    user("first task", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    reply(3, "t1", "ok"),
    user("steer here", 4, "t1"),
    edit("src/b.ts", 5, "t1"),
    shell("npm test", 6, "t1"),
    reply(7, "t1"),
  ];
  const contexts = scan(entries);
  const before = contexts.get(3);
  assert.equal(before.asked, "first task");
  assert.equal(before.toolCalls, 1);
  assert.deepEqual(before.fileDetails.map(file => file.path), ["src/a.ts"]);
  const after = contexts.get(7);
  assert.equal(after.asked, "steer here");
  assert.equal(after.toolCalls, 2);
  assert.deepEqual(after.fileDetails.map(file => file.path), ["src/b.ts"]);
  assert.deepEqual(after.commands.map(command => command.command), ["npm test"]);
});

test("the context entry mapper carries the turn id and tool name", () => {
  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  const mapped = contexts.contextEntryFromTimeline({
    timestamp: new Date(20).toISOString(),
    turnId: "t1",
    item: { type: "tool_call", name: "heartbeat", detail: { type: "shell", command: "ls", exitCode: 0 } },
  });
  assert.equal(mapped.turnId, "t1");
  assert.equal(mapped.name, "heartbeat");
  assert.equal(mapped.at, 20);
  const plain = contexts.contextEntryFromTimeline({ timestamp: new Date(10).toISOString(), item: { type: "assistant_message", text: "hi" } });
  assert.equal(plain.turnId, undefined);
  const reasoning = contexts.contextEntryFromTimeline({
    timestamp: new Date(30).toISOString(),
    turnId: "t1",
    item: { type: "reasoning", text: "thinking" },
  });
  assert.equal(reasoning.type, "reasoning", "reasoning rows are carried into the scan");
  assert.equal(reasoning.turnId, "t1");
  h.unmount(); h.dispose();
});

for (const locale of ["en", "zh-CN", "ja"]) {
  test(`${locale}: an automatic turn shows the turn line, panel, queue, narrow sheet and copy without an asked line`, async t => {
    const copy = resources[locale].answerCard;
    const entries = [
      user(envelope, 1, "t1"),
      edit("src/a.ts", 2, "t1"),
      shell("npm test", 3, "t1", 1),
      reply(20, "t1"),
    ];

    // The answer card: one line, the turn line; the panel and copy carry no asked line.
    const f = cardFixture(t, { entries, locale, tps: { tokens: 1234, tokensPerSecond: 38 } });
    const tree = f.draw();
    assert.equal(f.one("option-context-asked", tree), undefined);
    const turn = f.one("option-context-turn", tree);
    assert.ok(turn, "the turn line is missing without an asked line");
    assert.equal(f.h.text(turn), copy.context.turn.replace("{{parts}}",
      `${copy.context.toolCalls.replace("{{count}}", "2")} · ${copy.context.filesOne}`));
    assertNoEnvelope(f.h, tree, resources[locale], envelope);
    const opened = f.press("option-context-turn", tree);
    const modal = f.h.nodes(opened, node => node.type === "SDK.Modal")[0];
    assert.ok(modal, "the panel did not open");
    assert.equal(modal.props.title, copy.turnDetails.title);
    assert.equal(f.one("option-turn-asked", opened), undefined);
    assert.equal(f.h.text(f.one("option-turn-files-heading", opened)), copy.turnDetails.filesHeading);
    assert.equal(f.h.text(f.one("option-turn-file-0", opened)), "src/a.ts +2 −1");
    assert.equal(f.h.text(f.one("option-turn-commands-heading", opened)), copy.turnDetails.commandsHeading);
    const exitOne = copy.turnDetails.exit.replace("{{code}}", "1");
    assert.equal(f.h.text(f.one("option-turn-command-0", opened)), `npm test · ${exitOne}`);
    assertNoEnvelope(f.h, opened, resources[locale], envelope);
    f.press("option-turn-copy", opened);
    await settle();
    assert.equal(f.h.copies.length, 1);
    assert.ok(f.h.copies[0].startsWith(copy.turnDetails.title), f.h.copies[0]);
    assert.ok(f.h.copies[0].includes("src/a.ts +2 −1"), f.h.copies[0]);
    assert.ok(f.h.copies[0].includes(`npm test · ${exitOne}`), f.h.copies[0]);
    assert.equal(f.h.copies[0].includes(envelope), false, "the copy summary carries the envelope text");
    assert.equal(f.h.copies[0].includes(copy.context.asked.replace("{{text}}", "")), false);
    // A read-only card keeps the same turn line and opens the same panel.
    f.session.publishUserMessage("a", 21, "1A");
    await settle();
    const readOnly = f.draw();
    assert.ok(f.one("option-card", readOnly));
    assert.equal(f.one("option-context-asked", readOnly), undefined);
    assert.ok(f.one("option-context-turn", readOnly), "the read-only card lost its turn line");
    assert.ok(f.one("option-turn-details", f.press("option-context-turn", readOnly)), "the read-only card lost the panel");

    // The composer's narrow sheet: no asked line, the turn line still opens the panel.
    const narrowH = createToolHarness("web", { locale, agents: { a: { status: "idle" } } });
    t.after(() => { narrowH.unmount(); narrowH.dispose(); });
    const narrowSession = narrowH.load("client/option-session.ts");
    const narrowContexts = narrowH.load("client/answer-context.ts");
    narrowSession.publishAssistantReply("a", { at: 20, text: questions });
    narrowContexts.publishCardContexts("a", narrowContexts.buildCardContexts(entries));
    const Content = narrowH.load("client/components/answer-pill-content.tsx").AnswerPillContent;
    const sheetProps = {
      context: "agent", agentId: "a", workspaceId: "w1", theme: { colors: {} }, close: () => {},
      layout: { compact: true, platform: "web" }, host: { id: "h", label: "host" },
    };
    let sheet = narrowH.draw({ type: Content, props: sheetProps });
    assert.equal(byId(narrowH, sheet, "option-context-asked"), undefined);
    const sheetTurn = byId(narrowH, sheet, "option-context-turn");
    assert.ok(sheetTurn, "the narrow sheet lost its turn line without an asked line");
    assert.equal(narrowH.text(sheetTurn), `${copy.turnDetails.filesOne} · ${copy.turnDetails.commandsOne}`);
    assertNoEnvelope(narrowH, sheet, resources[locale], envelope);
    sheetTurn.props.onPress();
    sheet = narrowH.draw({ type: Content, props: sheetProps });
    assert.ok(byId(narrowH, sheet, "option-turn-details"), "the narrow turn line did not open the panel");
    assert.equal(byId(narrowH, sheet, "option-turn-asked"), undefined);

    // The last-turn panel opened from the composer line.
    const pill = pillFixture(t, { locale, entries });
    const pillTree = pill.draw();
    assert.ok(pill.one("turn-tps-pill", pillTree), "the pill line is missing");
    const pillOpened = pill.press("turn-tps-pill", pillTree);
    assert.equal(pill.one("option-turn-asked", pillOpened), undefined, "the last-turn panel invented an asked line");
    assert.equal(pill.h.text(pill.one("option-turn-tps", pillOpened)), copy.turnDetails.tps.replace("{{tokens}}", "1,600").replace("{{tps}}", "425"));
    assert.equal(pill.h.text(pill.one("option-turn-file-0", pillOpened)), "src/a.ts +2 −1");
    assert.equal(pill.h.text(pill.one("option-turn-command-0", pillOpened)), `npm test · ${exitOne}`);
    assertNoEnvelope(pill.h, pillOpened, resources[locale], envelope);
    pill.press("option-turn-copy", pillOpened);
    await settle();
    assert.equal(pill.h.copies.length, 1);
    assert.equal(pill.h.copies[0].includes(envelope), false);
    assert.equal(pill.h.copies[0].includes(copy.context.asked.replace("{{text}}", "")), false);

    // The Answer queue card builds the same context from its own page read.
    const q = queueFixture(t, { locale });
    const qTree = await q.settleQueue();
    const qContext = q.h.load("client/answer-context.ts").getCardContext("qa", q.askedAt);
    assert.ok(qContext, "the queue read published no context");
    assert.equal(qContext.asked, null);
    assert.equal(q.h.nodes(qTree, node => node.props.testID === "option-context-asked").length, 0);
    const qTurn = q.one("option-context-turn", qTree);
    assert.ok(qTurn, "the queue card lost its turn line");
    assert.equal(q.h.text(qTurn), copy.context.turn.replace("{{parts}}",
      `${copy.context.toolCalls.replace("{{count}}", "2")} · ${copy.context.filesOne}`));
    assertNoEnvelope(q.h, qTree, resources[locale], envelope);
    qTurn.props.onPress();
    const qOpened = await q.settleQueue();
    assert.ok(q.one("option-turn-details", qOpened), "the queue card's panel did not open");
    assert.equal(q.one("option-turn-asked", qOpened), undefined);
    assert.equal(q.h.text(q.one("option-turn-file-0", qOpened)), "src/auto.ts +2 −1");
    q.one("option-turn-copy", qOpened).props.onPress();
    await settle();
    assert.equal(q.h.copies.length, 1);
    assert.equal(q.h.copies[0].includes(envelope), false);
  });
}

test("a 502-row turn with 500 tool calls and 30 files lists every file and keeps the caps", t => {
  const entries = [user(envelope, 1, "big")];
  let at = 10;
  for (let i = 0; i < 30; i += 1) entries.push(edit(`src/file-${i}.ts`, at++, "big"));
  for (let i = 0; i < 100; i += 1) entries.push(shell(`echo ${i}`, at++, "big"));
  for (let i = 0; i < 370; i += 1) entries.push(read("src/shared.ts", at++, "big"));
  entries.push(reply(at, "big"));
  assert.equal(entries.length, 502, "the fixture must carry 502 rows");

  const contexts = scan(entries);
  const context = contexts.get(at);
  assert.ok(context, "the long automatic turn recorded no context");
  assert.equal(context.asked, null);
  assert.equal(context.toolCalls, 500);
  assert.equal(context.files, 30);
  assert.equal(context.fileDetails.length, 30);
  assert.equal(context.moreFiles, 0);
  assert.deepEqual(context.fileDetails.map(file => file.path), Array.from({ length: 30 }, (_, i) => `src/file-${i}.ts`));
  assert.equal(context.commands.length, 100);
  assert.equal(context.moreCommands, 0);
  assert.equal(context.commands[99].command, "echo 99");
  assert.equal(context.readFiles, 1);

  const f = cardFixture(t, { entries, at });
  const tree = f.draw();
  assert.equal(f.h.text(f.one("option-context-turn", tree)), "This turn: 500 tool calls · 30 files edited");
  let opened = f.press("option-context-turn", tree);
  assert.equal(f.h.text(f.one("option-turn-file-0", opened)), "src/file-0.ts +2 −1");
  assert.equal(f.h.text(f.one("option-turn-more-files", opened)), "18 more");
  opened = f.press("option-turn-more-files", opened);
  assert.equal(f.h.text(f.one("option-turn-file-29", opened)), "src/file-29.ts +2 −1");
  assert.equal(f.one("option-turn-file-30", opened), undefined);
  assert.equal(f.h.text(f.one("option-turn-more-commands", opened)), "92 more commands");
  opened = f.press("option-turn-more-commands", opened);
  assert.equal(f.h.text(f.one("option-turn-command-99", opened)), "echo 99 · exit 0");
  assert.equal(f.one("option-turn-command-100", opened), undefined);
});

const reasoning = (at, turnId) => ({ at, type: "reasoning", ...(turnId ? { turnId } : {}) });
const plugin = at => ({ at, type: "plugin", text: "another plugin appended this row" });

test("a background round without a turn id after a tagged human turn counts on its own", t => {
  const entries = [
    user("tagged task", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    reply(3, "t1", "ok"),
    reasoning(20),
    edit("src/b.ts", 21),
    shell("npm run bg", 22),
    reply(30),
  ];
  const contexts = scan(entries);
  const human = contexts.get(3);
  assert.equal(human.asked, "tagged task");
  assert.equal(human.toolCalls, 1);
  assert.deepEqual(human.fileDetails.map(file => file.path), ["src/a.ts"]);
  const background = contexts.get(30);
  assert.ok(background, "the background round recorded no context");
  assert.equal(background.asked, null, "the background round borrowed the tagged turn's message");
  assert.equal(background.toolCalls, 2, "reasoning is not a tool call and the tagged tool call leaked in");
  assert.deepEqual(background.fileDetails.map(file => file.path), ["src/b.ts"]);
  assert.deepEqual(background.commands, [{ command: "npm run bg", exitCode: 0 }]);
});

test("a background round that starts with a tool call after a tagged reply is a new turn", t => {
  const entries = [
    user("tagged task", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    reply(3, "t1", "ok"),
    tool({ type: "shell", command: "background job", exitCode: 0 }, 4),
    reply(5),
  ];
  const contexts = scan(entries);
  assert.equal(contexts.get(3).asked, "tagged task");
  const background = contexts.get(5);
  assert.ok(background, "the background round recorded no context");
  assert.equal(background.asked, null);
  assert.equal(background.toolCalls, 1);
  assert.equal(background.files, null, "the tagged turn's file leaked into the background round");
  assert.deepEqual(background.commands.map(command => command.command), ["background job"]);
});

test("five consecutive untagged background turns each keep their own counts", t => {
  const entries = [];
  const replies = [];
  let at = 1_000;
  for (let i = 1; i <= 5; i += 1) {
    if (i % 2 === 1) entries.push(reasoning(at));
    entries.push(edit(`src/bg-${i}.ts`, at + 100));
    entries.push(shell(`echo bg-${i}`, at + 200));
    entries.push(reply(at + 300, undefined, `bg reply ${i}`));
    replies.push(at + 300);
    at = at + 300 + 31_000;
  }
  const contexts = scan(entries);
  assert.equal(contexts.size, 5);
  for (let i = 0; i < 5; i += 1) {
    const context = contexts.get(replies[i]);
    assert.ok(context, `background turn ${i + 1} recorded no context`);
    assert.equal(context.asked, null);
    assert.equal(context.toolCalls, 2, `background turn ${i + 1} mixed in another turn`);
    assert.deepEqual(context.fileDetails.map(file => file.path), [`src/bg-${i + 1}.ts`]);
    assert.deepEqual(context.commands.map(command => command.command), [`echo bg-${i + 1}`]);
  }
});

test("a tagged turn after background rounds starts its own count", t => {
  const entries = [
    reasoning(1_000),
    edit("src/bg.ts", 1_100),
    reply(1_200, undefined, "bg reply"),
    user("tagged next", 60_000, "t2"),
    edit("src/tagged.ts", 60_100, "t2"),
    shell("npm test", 60_200, "t2"),
    reply(60_300, "t2"),
  ];
  const contexts = scan(entries);
  assert.equal(contexts.get(1_200).asked, null);
  assert.deepEqual(contexts.get(1_200).fileDetails.map(file => file.path), ["src/bg.ts"]);
  const tagged = contexts.get(60_300);
  assert.equal(tagged.asked, "tagged next");
  assert.equal(tagged.toolCalls, 2);
  assert.deepEqual(tagged.fileDetails.map(file => file.path), ["src/tagged.ts"]);
  assert.deepEqual(tagged.commands.map(command => command.command), ["npm test"]);
});

test("a reply followed five seconds later by more work in an untagged automatic turn stays one turn", t => {
  const entries = [
    reasoning(1_000),
    edit("src/a.ts", 1_100),
    reply(1_200, undefined, "Still working."),
    reasoning(6_200),
    shell("npm test", 6_300),
    reply(7_000),
  ];
  const contexts = scan(entries);
  assert.equal(contexts.get(1_200).toolCalls, 1, "the snapshot before the mid-turn reply is lost");
  const final = contexts.get(7_000);
  assert.ok(final, "the continued round recorded no context");
  assert.equal(final.asked, null);
  assert.equal(final.toolCalls, 2, "the turn split at the reply five seconds earlier");
  assert.deepEqual(final.fileDetails.map(file => file.path), ["src/a.ts"]);
  assert.deepEqual(final.commands.map(command => command.command), ["npm test"]);
});

test("a plugin row inside a tagged turn does not split it or replace the last turn row", t => {
  const entries = [
    user("tagged task", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    plugin(3),
    edit("src/b.ts", 4, "t1"),
    reply(5, "t1"),
  ];
  const contexts = scan(entries);
  const context = contexts.get(5);
  assert.equal(context.asked, "tagged task");
  assert.equal(context.toolCalls, 2);
  assert.deepEqual(context.fileDetails.map(file => file.path), ["src/a.ts", "src/b.ts"]);
});

test("a plugin row between a tagged reply and an untagged background round does not hide the tagged row", t => {
  const entries = [
    user("tagged task", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    reply(3, "t1", "ok"),
    plugin(4),
    reasoning(5),
    edit("src/b.ts", 6),
    reply(7),
  ];
  const contexts = scan(entries);
  assert.equal(contexts.get(3).asked, "tagged task");
  const background = contexts.get(7);
  assert.ok(background, "the background round recorded no context");
  assert.equal(background.asked, null, "the plugin row let the background round merge into the tagged turn");
  assert.equal(background.toolCalls, 1);
  assert.deepEqual(background.fileDetails.map(file => file.path), ["src/b.ts"]);
});

test("a plugin row inside an untagged automatic turn does not split it", t => {
  const entries = [
    reasoning(1_000),
    edit("src/a.ts", 1_100),
    plugin(1_200),
    shell("npm test", 1_300),
    reply(2_000),
  ];
  const contexts = scan(entries);
  const context = contexts.get(2_000);
  assert.ok(context, "the automatic turn recorded no context");
  assert.equal(context.asked, null);
  assert.equal(context.toolCalls, 2);
  assert.deepEqual(context.fileDetails.map(file => file.path), ["src/a.ts"]);
  assert.deepEqual(context.commands.map(command => command.command), ["npm test"]);
});

test("old records with no turn ids and a human start keep one accumulating turn", t => {
  const entries = [
    user("old task", 1_000),
    edit("src/a.ts", 1_100),
    reply(1_200, undefined, "ok"),
    reasoning(40_000),
    edit("src/b.ts", 40_100),
    reply(41_000),
  ];
  const contexts = scan(entries);
  assert.equal(contexts.get(1_200).asked, "old task");
  assert.equal(contexts.get(1_200).toolCalls, 1);
  const final = contexts.get(41_000);
  assert.equal(final.asked, "old task", "the untagged human turn split after its reply");
  assert.equal(final.toolCalls, 2);
  assert.deepEqual(final.fileDetails.map(file => file.path), ["src/a.ts", "src/b.ts"]);
});

test("an untagged answer after tagged human words and tagged tools stays in the human turn", t => {
  const entries = [
    user("tagged task", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    shell("npm test", 3, "t1"),
    reply(4, undefined, questions),
  ];
  const contexts = scan(entries);
  const context = contexts.get(4);
  assert.ok(context, "the untagged answer recorded no context");
  assert.equal(context.asked, "tagged task", "the untagged answer lost its asked line");
  assert.equal(context.toolCalls, 2, "the tagged tool calls were dropped from the turn");
  assert.equal(context.files, 1);
  assert.deepEqual(context.fileDetails.map(file => file.path), ["src/a.ts"]);
  assert.deepEqual(context.commands, [{ command: "npm test", exitCode: 0 }]);
});

test("an untagged tool call and answer after a tagged human message stay in the human turn", t => {
  const entries = [
    user("tagged task", 1, "t1"),
    edit("src/a.ts", 2),
    shell("npm test", 3),
    reply(4),
  ];
  const contexts = scan(entries);
  const context = contexts.get(4);
  assert.ok(context, "the untagged answer recorded no context");
  assert.equal(context.asked, "tagged task", "the untagged answer lost its asked line");
  assert.equal(context.toolCalls, 2);
  assert.equal(context.files, 1);
  assert.deepEqual(context.fileDetails.map(file => file.path), ["src/a.ts"]);
  assert.deepEqual(context.commands, [{ command: "npm test", exitCode: 0 }]);
});

test("an untagged answer after a tagged reasoning row stays in the human turn", t => {
  const entries = [
    user("tagged task", 1, "t1"),
    reasoning(2, "t1"),
    edit("src/a.ts", 3, "t1"),
    reasoning(4, "t1"),
    reply(5),
  ];
  const contexts = scan(entries);
  const context = contexts.get(5);
  assert.ok(context, "the untagged answer recorded no context");
  assert.equal(context.asked, "tagged task", "the untagged answer lost its asked line");
  assert.equal(context.toolCalls, 1, "the tagged tool call was dropped from the turn");
  assert.deepEqual(context.fileDetails.map(file => file.path), ["src/a.ts"]);
});

test("an untagged answer directly after a tagged human message stays in the human turn", t => {
  const contexts = scan([user("only message", 1, "t1"), reply(2)]);
  const context = contexts.get(2);
  assert.ok(context, "the untagged answer recorded no context");
  assert.equal(context.asked, "only message", "the untagged answer lost its asked line");
  assert.equal(context.toolCalls, 0);
});

test("an untagged reasoning, tool call or answer after a tagged reply still starts an automatic turn", t => {
  const withReasoning = scan([
    user("tagged task", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    reply(3, "t1", "ok"),
    reasoning(4),
    shell("echo bg", 5),
    reply(6),
  ]);
  assert.equal(withReasoning.get(3).asked, "tagged task");
  assert.equal(withReasoning.get(3).toolCalls, 1);
  const fromReasoning = withReasoning.get(6);
  assert.ok(fromReasoning, "the reasoning-led automatic turn recorded no context");
  assert.equal(fromReasoning.asked, null, "the untagged reasoning joined the tagged turn");
  assert.equal(fromReasoning.toolCalls, 1, "the tagged turn's tool call leaked into the automatic turn");
  assert.deepEqual(fromReasoning.commands.map(command => command.command), ["echo bg"]);

  const withTool = scan([
    user("tagged task", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    reply(3, "t1", "ok"),
    shell("echo bg", 4),
    reply(5),
  ]);
  assert.equal(withTool.get(3).asked, "tagged task");
  const fromTool = withTool.get(5);
  assert.ok(fromTool, "the tool-led automatic turn recorded no context");
  assert.equal(fromTool.asked, null, "the untagged tool call joined the tagged turn");
  assert.equal(fromTool.toolCalls, 1);
  assert.equal(fromTool.files, null, "the tagged turn's file leaked into the automatic turn");
  assert.deepEqual(fromTool.commands.map(command => command.command), ["echo bg"]);

  const withAnswer = scan([
    user("tagged task", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    reply(3, "t1", "ok"),
    reply(4, undefined, "background reply"),
    shell("echo bg", 5),
    reply(6),
  ]);
  assert.equal(withAnswer.get(3).asked, "tagged task");
  const fromAnswer = withAnswer.get(6);
  assert.ok(fromAnswer, "the answer-led automatic turn recorded no context");
  assert.equal(fromAnswer.asked, null, "the untagged answer after a tagged reply joined the tagged turn");
  assert.equal(fromAnswer.toolCalls, 1);
  assert.equal(fromAnswer.files, null, "the tagged turn's file leaked into the automatic turn");
  assert.deepEqual(fromAnswer.commands.map(command => command.command), ["echo bg"]);
});

test("a plugin row between tagged turn rows and an untagged answer does not split the human turn", t => {
  const entries = [
    user("tagged task", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    plugin(3),
    reply(4),
  ];
  const contexts = scan(entries);
  const context = contexts.get(4);
  assert.ok(context, "the untagged answer recorded no context");
  assert.equal(context.asked, "tagged task", "the plugin row split the human turn");
  assert.equal(context.toolCalls, 1);
  assert.deepEqual(context.fileDetails.map(file => file.path), ["src/a.ts"]);
});

test("same-millisecond rows order by seq and keep input order without a seq", t => {
  const at = 50;
  const base = [
    user("same millisecond task", at, "t1"),
    edit("src/a.ts", at, "t1"),
    reply(at, "t1"),
  ];
  const withSeq = [base[2], base[0], base[1]].map(entry => ({ ...entry, seq: base.indexOf(entry) + 1 }));
  const sorted = scan(base.map((entry, index) => ({ ...entry, seq: index + 1 })));
  const scrambled = scan(withSeq);
  for (const result of [sorted, scrambled]) {
    const context = result.get(at);
    assert.ok(context, "the same-millisecond turn recorded no context");
    assert.equal(context.asked, "same millisecond task");
    assert.equal(context.toolCalls, 1);
    assert.equal(context.files, 1);
  }
  assert.deepEqual(scrambled.get(at), sorted.get(at));

  const reversedWithoutSeq = scan([base[2], base[1], base[0]]);
  assert.equal(reversedWithoutSeq.get(at), undefined, "rows without a seq must keep their input order");
  const orderedWithoutSeq = scan(base);
  assert.equal(orderedWithoutSeq.get(at)?.asked, "same millisecond task");
  assert.equal(orderedWithoutSeq.get(at)?.toolCalls, 1);

  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  const mapped = contexts.contextEntryFromTimeline({
    timestamp: new Date(at).toISOString(),
    seqStart: 7,
    item: { type: "assistant_message", text: "hi" },
  });
  assert.equal(mapped.seq, 7);
  const unmapped = contexts.contextEntryFromTimeline({
    timestamp: new Date(at).toISOString(),
    item: { type: "assistant_message", text: "hi" },
  });
  assert.equal(unmapped.seq, undefined);
  h.unmount(); h.dispose();
});

test("the answer queue reads same-millisecond rows in seq order regardless of input order", async t => {
  const NOW = Date.UTC(2026, 0, 4, 12);
  const askedAt = NOW;
  const row = { agentId: "qa", title: "Queued conversation", askedAt, questionCount: 1, firstQuestionTitle: "Which plan?" };
  const entries = [
    { timestamp: new Date(askedAt).toISOString(), seqStart: 1, turnId: "t1",
      item: { type: "user_message", text: "Ship the queue" } },
    { timestamp: new Date(askedAt).toISOString(), seqStart: 2, turnId: "t1",
      item: { type: "tool_call", callId: "c1", name: "Edit", status: "completed", error: null,
        detail: { type: "edit", filePath: "src/queue.ts", unifiedDiff: diffFor("src/queue.ts") } } },
    { timestamp: new Date(askedAt).toISOString(), seqStart: 3, turnId: "t1",
      item: { type: "assistant_message", text: queueReply } },
  ];
  const readContext = async entryList => {
    const agents = { ref: () => ({
      id: "qa",
      timeline: { refetch: async () => ({
        agentId: "qa",
        agent: { id: "qa", status: "idle", lastUserMessageAt: new Date(askedAt - 3000).toISOString() },
        entries: entryList,
      }) },
      subscribe: () => () => {},
      send: async () => {},
    }) };
    const h = createToolHarness("web", {
      locale: "en", width: 1280, height: 900,
      agents: { qa: { status: "idle" } },
      paseo: { agents },
      historyRpc: {
        async unanswered() {
          return { rows: [row], unchecked: [], checkedConversations: ["qa"], listedConversations: ["qa"], directoryPartial: false };
        },
      },
      preferences: { showAnswerCard: true, showAnswerContext: true },
    });
    t.after(() => { h.unmount(); h.dispose(); });
    const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
    const draw = () => h.draw({ type: Screen, props: {
      theme: { colors: {} }, layout: { compact: false, platform: "web" }, host: { id: "host" }, params: {},
    } });
    for (let i = 0; i < 6; i += 1) { draw(); await settle(); }
    draw();
    return h.load("client/answer-context.ts").getCardContext("qa", askedAt);
  };

  const sorted = await readContext(entries);
  assert.ok(sorted, "the sorted queue page published no context");
  assert.equal(sorted.asked, "Ship the queue");
  assert.equal(sorted.toolCalls, 1);
  assert.deepEqual(sorted.fileDetails.map(file => file.path), ["src/queue.ts"]);

  // Scrambled input keeps the asking reply last, since the queue's own waiting scan reads
  // the page from the end; swapping the user and tool rows still depends on seq order.
  const scrambled = await readContext([entries[1], entries[0], entries[2]]);
  assert.ok(scrambled, "the scrambled queue page published no context");
  assert.deepEqual(scrambled, sorted, "the queue read depends on the input row order");
});

test("a late untagged tool call or reasoning after a tagged turn row starts an automatic turn", t => {
  const afterHuman = scan([
    user("tagged task", 1_000, "t1"),
    edit("src/a.ts", 1_100, "t1"),
    shell("background job", 1_000_000),
    reply(1_000_100),
    shell("second background job", 1_000_200),
    reply(1_000_300),
  ]);
  const first = afterHuman.get(1_000_100);
  assert.ok(first, "the late background turn recorded no context");
  assert.equal(first.asked, null, "the late untagged tool call kept the tagged turn's asked line");
  assert.equal(first.toolCalls, 1, "the tagged turn's tool call leaked into the background turn");
  assert.equal(first.files, null);
  assert.deepEqual(first.commands.map(command => command.command), ["background job"]);
  assert.equal(afterHuman.get(1_000_300).asked, null);
  assert.equal(afterHuman.get(1_000_300).toolCalls, 2);

  const afterTool = scan([
    user("tagged task", 1_000, "t1"),
    edit("src/a.ts", 1_100, "t1"),
    shell("late shell", 31_200),
    reply(31_300),
  ]);
  const toolTurn = afterTool.get(31_300);
  assert.ok(toolTurn, "the tool-led background turn recorded no context");
  assert.equal(toolTurn.asked, null, "the late untagged tool call joined the tagged turn");
  assert.equal(toolTurn.toolCalls, 1);
  assert.equal(toolTurn.files, null);

  const afterReasoning = scan([
    user("tagged task", 1_000, "t1"),
    reasoning(1_100, "t1"),
    reasoning(31_200),
    edit("src/b.ts", 31_300),
    reply(31_400),
  ]);
  const reasoningTurn = afterReasoning.get(31_400);
  assert.ok(reasoningTurn, "the reasoning-led background turn recorded no context");
  assert.equal(reasoningTurn.asked, null, "the late untagged reasoning joined the tagged turn");
  assert.equal(reasoningTurn.toolCalls, 1);
  assert.deepEqual(reasoningTurn.fileDetails.map(file => file.path), ["src/b.ts"]);

  const shortGap = scan([
    user("tagged task", 1_000, "t1"),
    edit("src/a.ts", 1_100, "t1"),
    shell("inner shell", 2_000),
    reply(2_100),
  ]);
  assert.equal(shortGap.get(2_100).asked, "tagged task");
  assert.equal(shortGap.get(2_100).toolCalls, 2);

  const lateReply = scan([
    user("tagged task", 1_000, "t1"),
    edit("src/a.ts", 1_100, "t1"),
    reply(60_000),
  ]);
  assert.equal(lateReply.get(60_000).asked, "tagged task", "an untagged reply stayed in the tagged turn");
  assert.equal(lateReply.get(60_000).toolCalls, 1);
});

test("an untagged reply keeps its turn, and a later untagged row starts a new automatic turn", t => {
  const entries = [
    user("tagged task", 1_000, "t1"),
    reasoning(1_020, "t1"),
    edit("src/a.ts", 1_030, "t1"),
    reply(1_040, undefined, questions),
    shell("background job", 58_148),
    reply(58_200),
  ];
  const contexts = scan(entries);
  const human = contexts.get(1_040);
  assert.ok(human, "the untagged reply recorded no context");
  assert.equal(human.asked, "tagged task");
  assert.equal(human.toolCalls, 1);
  assert.deepEqual(human.fileDetails.map(file => file.path), ["src/a.ts"]);
  const background = contexts.get(58_200);
  assert.ok(background, "the later background turn recorded no context");
  assert.equal(background.asked, null, "the background turn kept the human asked line");
  assert.equal(background.toolCalls, 1, "the human turn's tool call leaked into the background turn");
  assert.equal(background.files, null);
  assert.deepEqual(background.commands.map(command => command.command), ["background job"]);

  const fromReasoning = scan([
    user("tagged task", 1_000, "t1"),
    reply(1_100),
    reasoning(60_000),
    shell("bg reasoning", 60_100),
    reply(60_200),
  ]);
  assert.equal(fromReasoning.get(1_100).asked, "tagged task");
  const reasoningTurn = fromReasoning.get(60_200);
  assert.ok(reasoningTurn, "the reasoning-started background turn recorded no context");
  assert.equal(reasoningTurn.asked, null);
  assert.equal(reasoningTurn.toolCalls, 1);
  assert.deepEqual(reasoningTurn.commands.map(command => command.command), ["bg reasoning"]);

  const fromAnswer = scan([
    user("tagged task", 1_000, "t1"),
    reply(1_100, undefined, "first answer"),
    reply(60_000, undefined, "second answer"),
    shell("bg answer", 60_100),
    reply(60_200),
  ]);
  assert.equal(fromAnswer.get(1_100).asked, "tagged task");
  const answerTurn = fromAnswer.get(60_200);
  assert.ok(answerTurn, "the answer-started background turn recorded no context");
  assert.equal(answerTurn.asked, null);
  assert.equal(answerTurn.toolCalls, 1);
});

test("same-millisecond rows without a seq sort after rows with one", t => {
  const at = 50;
  const task = { ...user("task", at, "t1"), seq: 1 };
  const early = { ...shell("early", at, "t1"), seq: 10 };
  const late = { ...shell("late", at, "t1"), seq: 20 };
  const answer = { ...reply(at, "t1"), seq: 30 };
  const latest = { ...shell("latest", at, "t1"), seq: 40 };
  const secondAnswer = { ...reply(at, "t1", "second"), seq: 50 };
  const noSeq = shell("untagged", at, "t1");
  const scrambled = scan([late, noSeq, early, task, latest, secondAnswer, answer]);
  const context = scrambled.get(at);
  assert.ok(context, "the same-millisecond turn recorded no context");
  assert.equal(context.asked, "task");
  assert.equal(context.toolCalls, 3, "the untagged row was counted before the tagged rows");
  assert.deepEqual(context.commands.map(command => command.command), ["early", "late", "latest"]);

  const missingFirst = scan([noSeq, task, answer]);
  const ordered = missingFirst.get(at);
  assert.ok(ordered, "the tagged-only rows recorded no context");
  assert.equal(ordered.asked, "task");
  assert.equal(ordered.toolCalls, 0, "a row without a seq sorted before tagged rows");

  const bothMissing = scan([task, noSeq, reply(at, "t1")]);
  assert.equal(bothMissing.get(at)?.toolCalls, 1, "rows without a seq must keep their input order");
});

test("a tagged turn's untagged reply waits 30 s before a new automatic turn", t => {
  const within = scan([
    user("tagged task", 1_000, "t1"),
    reply(1_040, undefined, questions),
    reasoning(27_040),
    shell("background job", 28_040),
    reply(28_400),
  ]);
  assert.equal(within.get(1_040)?.asked, "tagged task");
  const held = within.get(28_400);
  assert.ok(held, "the same-turn continuation recorded no context");
  assert.equal(held.asked, "tagged task", "a row 26 s after the reply split the tagged turn");
  assert.equal(held.toolCalls, 1);
  assert.deepEqual(held.commands.map(command => command.command), ["background job"]);

  const split = scan([
    user("tagged task", 1_000, "t1"),
    reply(1_040, undefined, questions),
    reasoning(31_040),
    shell("bg job", 32_040),
    reply(32_400),
  ]);
  assert.equal(split.get(1_040)?.asked, "tagged task");
  const background = split.get(32_400);
  assert.ok(background, "the continuation recorded no context");
  assert.equal(background.asked, null, "a row 30 s after the reply stayed in the tagged turn");
  assert.equal(background.toolCalls, 1);
  assert.deepEqual(background.commands.map(command => command.command), ["bg job"]);
});

test("an untagged system-error row after a tagged reply stays in the turn it ends", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const built = contexts.buildTurnContextScan([
    user("Fix the build", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    shell("npm test", 3, "t1", 1),
    reply(4, "t1", "Done."),
    reply(10, undefined, "[System Error] ACP agent exited unexpectedly (1)"),
  ], null);
  contexts.publishCardContexts("a", built.contexts, built.latest);
  const entry = contexts.latestTurnEntry("a");
  assert.ok(entry, "a turn ending in a host error notice produced no entry");
  assert.equal(entry.at, 10, "the entry did not take the notice's instant");
  assert.equal(entry.replyAt, 4, "the notice became the formal reply instant");
  assert.equal(entry.context.asked, "Fix the build");
  assert.equal(entry.context.fileDetails[0].path, "src/a.ts");
  assert.deepEqual(entry.context.commands.map(command => command.command), ["npm test"]);
  assert.equal(built.latest.unansweredTurns.length, 0);
  assert.equal(built.contexts.has(10), false, "the notice stored a reply-keyed context");
  h.unmount(); h.dispose();
});

test("an untagged system-error row after tool rows without a reply keeps their turn", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const built = contexts.buildTurnContextScan([
    user("Run it", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    shell("npm test", 3, "t1", 1),
    reply(10, undefined, "[System Error] provider crashed"),
  ], null);
  contexts.publishCardContexts("a", built.contexts, built.latest);
  const entry = contexts.latestTurnEntry("a");
  assert.ok(entry, "a turn with tools and a host error notice produced no entry");
  assert.equal(entry.at, 10);
  assert.equal(entry.replyAt, null, "a host notice became a reply instant");
  assert.equal(entry.context.asked, "Run it");
  assert.equal(entry.context.fileDetails[0].path, "src/a.ts");
  assert.deepEqual(entry.context.commands.map(command => command.command), ["npm test"]);
  assert.equal(built.contexts.has(10), false, "the notice stored a reply-keyed context");
  h.unmount(); h.dispose();
});

test("an untagged system-error row after a user-only turn keeps that turn", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const built = contexts.buildTurnContextScan([
    user("Just words", 1, "t1"),
    reply(10, undefined, "[System Error] provider crashed"),
  ], null);
  contexts.publishCardContexts("a", built.contexts, built.latest);
  const entry = contexts.latestTurnEntry("a");
  assert.ok(entry, "a user-only turn ending in a host error notice produced no entry");
  assert.equal(entry.at, 10);
  assert.equal(entry.context.asked, "Just words");
  assert.equal(entry.replyAt, null);
  assert.equal(built.contexts.has(10), false, "the notice stored a reply-keyed context");
  h.unmount(); h.dispose();
});

test("an untagged error row after an answered turn keeps the entry on that turn", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const built = contexts.buildTurnContextScan([
    user("Ship it", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    reply(3, "t1", "Done."),
    reply(10, undefined, "[Error] plugin command failed"),
  ], null);
  contexts.publishCardContexts("a", built.contexts, built.latest);
  const entry = contexts.latestTurnEntry("a");
  assert.ok(entry, "an answered turn followed by an error row produced no entry");
  assert.equal(entry.at, 10);
  assert.equal(entry.replyAt, 3);
  assert.equal(entry.context.asked, "Ship it");
  assert.equal(entry.context.fileDetails[0].path, "src/a.ts");
  assert.equal(built.contexts.has(10), false, "the error row stored a reply-keyed context");
  h.unmount(); h.dispose();
});

test("a background round after an untagged host notice still starts its own turn", () => {
  const built = scan([
    user("Tagged task", 1_000, "t1"),
    edit("src/a.ts", 2_000, "t1"),
    reply(3_000, "t1", "Done."),
    reply(10_000, undefined, "[System Error] failed"),
    reasoning(30_000),
    shell("echo bg", 31_000),
    reply(32_000, undefined, "Background reply"),
  ]);
  assert.equal(built.has(10_000), false, "the notice stored a reply-keyed context");
  assert.equal(built.get(3_000)?.asked, "Tagged task");
  assert.equal(built.get(3_000)?.files, 1);
  const background = built.get(32_000);
  assert.ok(background, "the background round recorded no context");
  assert.equal(background.asked, null, "the background round joined the tagged turn");
  assert.equal(background.files, null, "the tagged turn's file leaked into the background round");
  assert.deepEqual(background.commands.map(command => command.command), ["echo bg"]);
});

test("a running next turn after an untagged failure notice keeps the entry on the failed turn", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const built = contexts.buildTurnContextScan([
    user("Fix the build", 1, "t1"),
    edit("src/a.ts", 2, "t1"),
    reply(3, "t1", "Done."),
    reply(10, undefined, "[System Error] provider crashed"),
    user("Next task", 20, "t2"),
    edit("src/b.ts", 21, "t2"),
  ], "t2");
  contexts.publishCardContexts("a", built.contexts, built.latest);
  const entry = contexts.latestTurnEntry("a");
  assert.ok(entry, "the failed turn lost its entry while the next turn ran");
  assert.equal(entry.at, 10);
  assert.equal(entry.context.asked, "Fix the build");
  assert.equal(entry.context.fileDetails[0].path, "src/a.ts");
  h.unmount(); h.dispose();
});

test("a host notice with no earlier turn follows the normal turn rule", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const built = contexts.buildTurnContextScan([
    reply(10, undefined, "[System Error] provider crashed"),
  ], null);
  contexts.publishCardContexts("a", built.contexts, built.latest);
  assert.equal(built.latest.answered?.at, 10);
  assert.equal(built.latest.answered?.context.asked, null);
  assert.equal(contexts.latestTurnEntry("a"), null, "a lone host notice drew an entry");
  h.unmount(); h.dispose();
});
