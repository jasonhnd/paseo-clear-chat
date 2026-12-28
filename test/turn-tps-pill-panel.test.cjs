const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The last-turn speed line above the composer is a button that opens the shared read-only
// turn panel, so an ordinary conversation without an answer card can read what the turn
// changed and ran. The panel shows the same stored context and the same masking as the
// answer card's panel, keeps the reply it was opened on when a newer turn arrives, and
// never writes to the conversation or touches the composer draft.

const questions = "1) Pick?\nA One\nB Two\n\nReply: A";
const diff = ["--- a/client/answer-queue.ts", "+++ b/client/answer-queue.ts", "@@ -1,1 +1,2 @@", "-old line", "+new line", "+extra line"].join("\n");
const secondDiff = ["--- a/src/queue.ts", "+++ b/src/queue.ts", "@@ -1,1 +1,1 @@", "-gone", "+fresh"].join("\n");

const baseEntries = [
  { at: 1, type: "user_message", text: "Ship the parser change" },
  { at: 2, type: "tool_call", detail: { type: "edit", filePath: "client/answer-queue.ts", unifiedDiff: diff } },
  { at: 3, type: "tool_call", detail: { type: "write", filePath: "src/new-file.ts" } },
  { at: 4, type: "tool_call", detail: { type: "read", filePath: "src/config.ts" } },
  { at: 5, type: "tool_call", detail: { type: "shell", command: "npm test", exitCode: 1, output: "SECRET OUTPUT" } },
  { at: 6, type: "tool_call", detail: { type: "plan", text: "Fix the parser\nThen ship" } },
  { at: 20, type: "assistant_message", text: questions },
];

const theme = {
  colors: {
    surface0: "#111111", surface1: "#1a1a1a", surface2: "#222222", border: "#333333",
    foreground: "#eeeeee", foregroundMuted: "#8a8a8a", accent: "#4f9dff", accentForeground: "#000000",
    statusSuccess: "#4cb782", statusWarning: "#d9a53f", statusDanger: "#ff6b6b",
  },
  fontSize: { sm: 12, base: 14 },
};

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const settle = async () => { for (let i = 0; i < 4; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const flatStyle = style => Array.isArray(style) ? Object.assign({}, ...style) : (style ?? {});

function pillProps(agentId = "a", extra = {}) {
  return {
    workspaceId: "w1", agentId, openScreen() {}, openPopover() {},
    theme, host: { id: "h", label: "Host" }, layout: { compact: false, platform: "web" },
    ...extra,
  };
}

function pillFixture(t, options = {}) {
  const h = createToolHarness(options.platform ?? "web", {
    locale: options.locale ?? "en",
    width: options.width ?? 1280,
    height: options.height ?? 800,
    agents: { a: { status: "idle" }, b: { status: "idle" } },
    preferences: { showAnswerCard: true, showAnswerContext: true, ...(options.preferences ?? {}) },
    ...(options.copyText ? { copyText: options.copyText } : {}),
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const contexts = h.load("client/answer-context.ts");
  const session = h.load("client/option-session.ts");
  const Pill = h.load("client/components/turn-tps-pill.tsx").TurnTpsPill;
  const props = options.props ?? pillProps("a");
  const draw = (treeProps = props) => h.draw({ type: Pill, props: treeProps });
  const one = (id, tree) => byId(h, tree ?? draw(), id);
  const press = (id, tree) => {
    const node = one(id, tree ?? draw());
    assert.ok(node, `missing ${id}`);
    node.props.onPress();
    return draw();
  };
  return { h, contexts, session, Pill, props, draw, one, press };
}

function publishTurn(contexts, agentId, entries, streamingTurnId = null) {
  const scan = contexts.buildTurnContextScan(entries, streamingTurnId);
  contexts.publishCardContexts(agentId, scan.contexts, scan.latest);
  return scan;
}

function seedTurn(contexts, options = {}) {
  const agentId = options.agentId ?? "a";
  const entries = options.entries ?? baseEntries;
  publishTurn(contexts, agentId, entries);
  contexts.attachTurnTps(agentId, options.at ?? 20, options.tps ?? { tokens: 1600, tokensPerSecond: 425 });
}

// Makes the latest reading for one conversation appear empty while the component stays
// mounted. The hook still runs so the render has the same hook sequence; only its result
// is replaced with null.
function latestReadingControl(contexts, agentId = null) {
  const original = contexts.useLatestTurnTps;
  let hidden = false;
  contexts.useLatestTurnTps = id => {
    const reading = original(id);
    return hidden && (agentId === null || id === agentId) ? null : reading;
  };
  return {
    hide() { hidden = true; },
    show() { hidden = false; },
  };
}

function cardFixture(t, options = {}) {
  const h = createToolHarness(options.platform ?? "ios", {
    width: options.width ?? 390,
    height: options.height ?? 900,
    locale: options.locale ?? "en",
    agents: { a: { status: "idle" } },
    preferences: { showAnswerCard: true },
    ...(options.copyText ? { copyText: options.copyText } : {}),
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const session = h.load("client/option-session.ts");
  const contexts = h.load("client/answer-context.ts");
  const at = options.at ?? 20;
  session.publishAssistantReply("a", { at, text: questions });
  contexts.publishCardContexts("a", contexts.buildCardContexts(options.entries ?? baseEntries));
  if (options.tps !== null) contexts.attachTurnTps("a", at, options.tps ?? { tokens: 1600, tokensPerSecond: 425 });
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const drawAt = () => h.draw({ type: Card, props: { agentId: "a", at, tokens: h.tokens } });
  const one = (id, tree) => byId(h, tree ?? drawAt(), id);
  const press = (id, tree) => {
    const node = one(id, tree ?? drawAt());
    assert.ok(node, `missing ${id}`);
    node.props.onPress();
    return drawAt();
  };
  return { h, session, contexts, at, drawAt, one, press };
}

function panelRows(h, tree) {
  const panel = byId(h, tree, "option-turn-details");
  assert.ok(panel, "the panel body is missing");
  const rows = [];
  const visit = node => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== "object") return;
    const tid = node.props?.testID;
    if (typeof tid === "string") {
      const children = node.props.children;
      const text = typeof children === "string" ? children
        : Array.isArray(children) && children.every(child => typeof child === "string") ? children.join("") : null;
      rows.push([tid, text]);
    }
    visit(node.props?.children);
  };
  visit(panel);
  return rows;
}

function panelSnapshot(h, tree) {
  const panel = byId(h, tree, "option-turn-details");
  assert.ok(panel, "the panel body is missing");
  const styleKeys = ["color", "fontFamily", "fontSize", "fontWeight", "textDecorationLine", "gap", "maxWidth", "maxHeight", "width", "alignSelf", "padding", "borderWidth", "borderColor", "borderRadius"];
  const rows = [];
  const visit = node => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== "object") return;
    const tid = node.props?.testID;
    if (typeof tid === "string") {
      const children = node.props.children;
      const text = typeof children === "string" ? children
        : Array.isArray(children) && children.every(child => typeof child === "string") ? children.join("") : null;
      const flat = flatStyle(node.props.style);
      const style = {};
      for (const key of styleKeys) if (flat[key] !== undefined) style[key] = flat[key];
      rows.push({ testID: tid, type: typeof node.type === "function" ? node.type.name : node.type, text, style });
    }
    visit(node.props?.children);
  };
  visit(panel);
  return rows;
}

test("mouse press on the last-turn line opens the shared read-only turn panel", t => {
  const f = pillFixture(t);
  seedTurn(f.contexts);
  const tree = f.draw();
  const pill = f.one("turn-tps-pill", tree);
  assert.ok(pill, "the last-turn line is missing");
  assert.equal(pill.props.accessibilityRole, "button");
  assert.equal(pill.props.accessibilityLabel, "Last turn 1,600 tokens · ~425 tokens/s");
  assert.equal(pill.props.accessibilityHint, "Show this turn's files and commands");
  assert.equal(pill.props.accessibilityState.expanded, false);
  assert.deepEqual(flatStyle(pill.props.style), { paddingHorizontal: 6, paddingVertical: 2 });
  const line = f.one("turn-tps-pill-line", tree);
  assert.equal(f.h.text(line), "Last turn 1,600 tokens · ~425 tokens/s");
  assert.equal(line.props.style.color, "#8a8a8a");
  assert.equal(line.props.style.fontSize, 12);
  assert.equal(line.props.style.lineHeight, 17);
  assert.equal(line.props.numberOfLines, 1);

  const opened = f.press("turn-tps-pill", tree);
  const modal = f.h.nodes(opened, node => node.type === "SDK.Modal")[0];
  assert.ok(modal, "the panel did not open");
  assert.equal(modal.props.title, "This turn");
  assert.ok(f.one("option-turn-details", opened), "the panel body is missing");
  assert.equal(f.h.text(f.one("option-turn-asked", opened)), "Your last message: Ship the parser change");
  assert.equal(f.h.text(f.one("option-turn-tps", opened)), "1,600 tokens this turn · ~425 tokens/s");
  assert.equal(f.h.text(f.one("option-turn-file-0", opened)), "client/answer-queue.ts +2 −1");
  assert.equal(f.h.text(f.one("option-turn-file-1", opened)), "src/new-file.ts");
  assert.equal(f.h.text(f.one("option-turn-read-files", opened)), "Read 1 file");
  assert.equal(f.h.text(f.one("option-turn-command-0", opened)), "npm test · exit 1");
  assert.equal(f.h.text(f.one("option-turn-plan", opened)), "Plan: Fix the parser");
  const panelText = f.h.text(f.one("option-turn-details", opened));
  assert.ok(!panelText.includes("SECRET OUTPUT"), "the panel shows a command output");
  assert.ok(!panelText.includes("new line"), "the panel shows a diff body");
  assert.equal(f.one("option-context-turn", opened), undefined, "the pill opened a card's turn line");
  assert.equal(f.h.nodes(modal, node => node.props.testID === "option-send" || node.props.testID === "option-send-answered").length, 0,
    "the panel carries an answer control");
  assert.equal(f.h.nodes(modal, node => typeof node.props.testID === "string" && node.props.testID.startsWith("option-row-")).length, 0,
    "the panel carries an option row");
  assert.equal(f.one("turn-tps-pill", opened).props.accessibilityState.expanded, true);

  f.h.nodes(opened, node => node.type === "SDK.Modal")[0].props.onOpenChange(false);
  const closed = f.draw();
  assert.equal(f.one("option-turn-details", closed), undefined, "the panel did not close");
  assert.equal(f.one("turn-tps-pill", closed).props.accessibilityState.expanded, false);
});

test("keyboard Tab, Enter and Space open the panel once and ignore composing keys", t => {
  const f = pillFixture(t);
  seedTurn(f.contexts);
  const tree = f.draw();
  const pill = f.one("turn-tps-pill", tree);
  assert.equal(pill.props.tabIndex, 0, "the line is not in the Tab order");
  assert.equal(typeof pill.props.onKeyDown, "function");
  let prevented = 0;
  let stopped = 0;
  const key = (name, extra = {}) => ({
    key: name,
    nativeEvent: { isComposing: false },
    preventDefault() { prevented += 1; },
    stopPropagation() { stopped += 1; },
    ...extra,
  });
  pill.props.onKeyDown(key("Tab"));
  assert.equal(f.one("option-turn-details", f.draw()), undefined, "a non-activation key opened the panel");
  assert.equal(prevented, 0);
  const composingPill = f.one("turn-tps-pill", f.draw());
  composingPill.props.onKeyDown(key("Enter", { nativeEvent: { isComposing: true } }));
  assert.equal(f.one("option-turn-details", f.draw()), undefined, "a composing Enter opened the panel");
  const repeatedPill = f.one("turn-tps-pill", f.draw());
  repeatedPill.props.onKeyDown(key(" ", { repeat: true }));
  assert.equal(f.one("option-turn-details", f.draw()), undefined, "a key repeat opened the panel");
  prevented = 0;
  stopped = 0;
  const enterPill = f.one("turn-tps-pill", f.draw());
  enterPill.props.onKeyDown(key("Enter"));
  assert.equal(prevented, 1);
  assert.equal(stopped, 1);
  const opened = f.draw();
  assert.ok(f.one("option-turn-details", opened), "Enter did not open the panel");
  f.h.nodes(opened, node => node.type === "SDK.Modal")[0].props.onOpenChange(false);
  const afterEnter = f.draw();
  assert.equal(f.one("option-turn-details", afterEnter), undefined);
  const spacePill = f.one("turn-tps-pill", afterEnter);
  spacePill.props.onKeyDown(key(" "));
  assert.ok(f.one("option-turn-details", f.draw()), "Space did not open the panel");
});

test("hover underlines the line without changing its type or size", t => {
  const f = pillFixture(t);
  seedTurn(f.contexts);
  const before = f.one("turn-tps-pill-line", f.draw());
  const base = { color: before.props.style.color, fontSize: before.props.style.fontSize, lineHeight: before.props.style.lineHeight };
  assert.equal(before.props.style.textDecorationLine, undefined);
  f.one("turn-tps-pill", f.draw()).props.onHoverIn();
  const hovered = f.one("turn-tps-pill-line", f.draw());
  assert.equal(hovered.props.style.textDecorationLine, "underline");
  assert.equal(hovered.props.style.color, base.color);
  assert.equal(hovered.props.style.fontSize, base.fontSize);
  assert.equal(hovered.props.style.lineHeight, base.lineHeight);
  f.one("turn-tps-pill", f.draw()).props.onHoverOut();
  const left = f.one("turn-tps-pill-line", f.draw());
  assert.equal(left.props.style.textDecorationLine, undefined);
});

test("closing with Esc or an outside click returns focus to the line and leaves the draft alone", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const composer = {
    prompt: "draft in progress",
    focus() { throw new Error("the pill must not focus the composer"); },
    insertText() { throw new Error("the pill must not write to the composer"); },
  };
  const h = createToolHarness("web", {
    locale: "en",
    agents: { a: { status: "idle" } },
    preferences: { showAnswerCard: true },
    useComposers: () => [composer],
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const contexts = h.load("client/answer-context.ts");
  seedTurn(contexts);
  const Pill = h.load("client/components/turn-tps-pill.tsx").TurnTpsPill;
  let openedScreens = 0;
  let openedPopovers = 0;
  const props = pillProps("a", {
    openScreen() { openedScreens += 1; },
    openPopover() { openedPopovers += 1; },
  });
  const draw = () => h.draw({ type: Pill, props });
  const tree = draw();
  const pill = byId(h, tree, "turn-tps-pill");
  const focused = [];
  pill.props.ref({
    isConnected: true,
    hidden: false,
    getClientRects: () => [{}],
    focus: options => focused.push(options),
  });
  pill.props.onPress();
  const opened = draw();
  const modal = h.nodes(opened, node => node.type === "SDK.Modal")[0];
  assert.ok(modal, "the panel did not open");
  assert.deepEqual(focused, [], "focus moved before the panel closed");
  modal.props.onOpenChange(false);
  assert.deepEqual(focused, [], "focus moved before the close callback ran");
  t.mock.timers.tick(0);
  assert.deepEqual(focused, [{ preventScroll: true }], "the line did not get focus back");
  assert.equal(draw() && byId(h, draw(), "option-turn-details"), undefined);
  assert.equal(composer.prompt, "draft in progress");
  assert.equal(openedScreens, 0);
  assert.equal(openedPopovers, 0);

  // A line that left the card or changed conversation gets no focus back.
  const again = draw();
  const second = byId(h, again, "turn-tps-pill");
  const stale = [];
  second.props.ref({
    isConnected: false,
    hidden: false,
    getClientRects: () => [{}],
    focus: options => stale.push(options),
  });
  second.props.onPress();
  const reopened = draw();
  h.nodes(reopened, node => node.type === "SDK.Modal")[0].props.onOpenChange(false);
  t.mock.timers.tick(0);
  assert.deepEqual(stale, [], "focus moved to a detached line");
});

test("the pill line and panel speak English, Simplified Chinese and Japanese", t => {
  const copy = {
    en: {
      pill: "Last turn 1,600 tokens · ~425 tokens/s", title: "This turn", hint: "Show this turn's files and commands",
      asked: "Your last message: Ship the parser change", files: "Files", commands: "Commands",
      summary: "Copy summary", tps: "1,600 tokens this turn · ~425 tokens/s",
    },
    "zh-CN": {
      pill: "上一轮 1,600 token · 约 425 token/秒", title: "这一轮", hint: "查看这一轮改的文件和命令",
      asked: "你最后说：Ship the parser change", files: "文件", commands: "命令",
      summary: "复制摘要", tps: "本轮 1,600 token · 约 425 token/秒",
    },
    ja: {
      pill: "前のターン 1,600 token · 約 425 token/秒", title: "このターン", hint: "このターンのファイルとコマンドを表示",
      asked: "最後に送ったメッセージ：Ship the parser change", files: "ファイル", commands: "コマンド",
      summary: "概要をコピー", tps: "このターン 1,600 token · 約 425 token/秒",
    },
  };
  for (const [locale, expected] of Object.entries(copy)) {
    const f = pillFixture(t, { locale });
    seedTurn(f.contexts);
    const tree = f.draw();
    const pill = f.one("turn-tps-pill", tree);
    assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), expected.pill, `${locale}: pill line`);
    assert.equal(pill.props.accessibilityLabel, expected.pill, `${locale}: accessible name`);
    assert.equal(pill.props.accessibilityHint, expected.hint, `${locale}: hint`);
    const opened = f.press("turn-tps-pill", tree);
    const modal = f.h.nodes(opened, node => node.type === "SDK.Modal")[0];
    assert.equal(modal.props.title, expected.title, `${locale}: title`);
    assert.equal(f.h.text(f.one("option-turn-asked", opened)), expected.asked, `${locale}: asked line`);
    assert.equal(f.h.text(f.one("option-turn-files-heading", opened)), expected.files, `${locale}: files heading`);
    assert.equal(f.h.text(f.one("option-turn-commands-heading", opened)), expected.commands, `${locale}: commands heading`);
    assert.equal(f.h.text(f.one("option-turn-tps", opened)), expected.tps, `${locale}: speed line`);
    assert.equal(f.h.text(f.one("option-turn-copy", opened)), expected.summary, `${locale}: copy label`);
  }
});

test("a turn with no context block opens with its speed and the empty details line", t => {
  const f = pillFixture(t);
  f.contexts.publishCardContexts("a", f.contexts.buildCardContexts([
    { at: 1, type: "user_message", text: "【通知】请继续" },
    { at: 20, type: "assistant_message", text: "Done." },
  ]));
  f.contexts.attachTurnTps("a", 20, { tokens: 1600, tokensPerSecond: 425 });
  assert.equal(f.contexts.getCardContext("a", 20), null);
  const tree = f.draw();
  assert.ok(f.one("turn-tps-pill", tree), "the speed line disappeared with no context");
  const opened = f.press("turn-tps-pill", tree);
  assert.equal(f.one("option-turn-asked", opened), undefined, "an asked line appeared without a human message");
  assert.equal(f.h.text(f.one("option-turn-tps", opened)), "1,600 tokens this turn · ~425 tokens/s");
  assert.equal(f.h.text(f.one("option-turn-empty", opened)), "No file or command details for this turn.");
  assert.equal(f.one("option-turn-files-heading", opened), undefined);
  assert.equal(f.one("option-turn-commands-heading", opened), undefined);
  f.press("option-turn-copy", opened);
  return settle().then(() => {
    assert.equal(f.h.copies.length, 1);
    assert.ok(f.h.copies[0].includes("1,600 tokens this turn · ~425 tokens/s"));
  });
});

test("a completed turn with no reading keeps a plain This turn entry and opens its panel", t => {
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", baseEntries);
  assert.ok(f.contexts.getCardContext("a", 20), "the fixture has no context");
  assert.equal(f.contexts.latestTurnTps("a"), null);
  const tree = f.draw();
  const pill = f.one("turn-tps-pill", tree);
  assert.ok(pill, "the entry is missing without a reading");
  assert.equal(pill.props.accessibilityRole, "button");
  assert.equal(pill.props.accessibilityLabel, "This turn");
  assert.equal(pill.props.accessibilityHint, "Show this turn's files and commands");
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "This turn");
  assert.ok(!/\d/.test(f.h.text(f.one("turn-tps-pill-line", tree))), "the entry shows a number");
  assert.equal(pill.props.style[0].paddingHorizontal, 6);
  assert.equal(pill.props.style[0].paddingVertical, 2);
  const opened = f.press("turn-tps-pill", tree);
  assert.equal(f.h.nodes(opened, node => node.type === "SDK.Modal")[0].props.title, "This turn");
  assert.equal(f.h.text(f.one("option-turn-asked", opened)), "Your last message: Ship the parser change");
  assert.equal(f.h.text(f.one("option-turn-file-0", opened)), "client/answer-queue.ts +2 −1");
  assert.equal(f.h.text(f.one("option-turn-command-0", opened)), "npm test · exit 1");
  assert.equal(f.one("option-turn-tps", opened), undefined, "a speed line appeared without a reading");
  f.h.nodes(opened, node => node.type === "SDK.Modal")[0].props.onOpenChange(false);
  const closed = f.draw();
  assert.equal(f.one("option-turn-details", closed), undefined, "the entry panel did not close");
  assert.equal(f.one("turn-tps-pill", closed).props.accessibilityState.expanded, false);

  f.contexts.attachTurnTps("a", 20, { tokens: 1600, tokensPerSecond: 425 });
  const withReading = f.draw();
  assert.equal(f.h.text(f.one("turn-tps-pill-line", withReading)), "Last turn 1,600 tokens · ~425 tokens/s",
    "the entry did not switch back to the reading line");
});

test("the panel lists every file and command and expands the rest from the pill", t => {
  const entries = [{ at: 1, type: "user_message", text: "Do a lot" }];
  for (let i = 0; i < 14; i += 1) entries.push({ at: 10 + i, type: "tool_call", detail: { type: "edit", filePath: `src/f${i}.ts` } });
  for (let i = 0; i < 10; i += 1) entries.push({ at: 40 + i, type: "tool_call", detail: { type: "shell", command: `echo ${i}`, exitCode: i === 0 ? 2 : 0 } });
  entries.push({ at: 100, type: "assistant_message", text: questions });
  const f = pillFixture(t);
  seedTurn(f.contexts, { entries, at: 100, tps: { tokens: 3000, tokensPerSecond: 12 } });
  let tree = f.press("turn-tps-pill");
  assert.equal(f.h.text(f.one("option-turn-file-0", tree)), "src/f0.ts");
  assert.ok(f.one("option-turn-file-11", tree), "the twelfth file is missing");
  assert.equal(f.one("option-turn-file-12", tree), undefined, "a thirteenth file row is drawn");
  assert.equal(f.h.text(f.one("option-turn-more-files", tree)), "2 more");
  assert.equal(f.h.text(f.one("option-turn-command-0", tree)), "echo 0 · exit 2");
  assert.ok(f.one("option-turn-command-7", tree), "the eighth command is missing");
  assert.equal(f.one("option-turn-command-8", tree), undefined, "a ninth command row is drawn");
  assert.equal(f.h.text(f.one("option-turn-more-commands", tree)), "2 more commands");
  f.press("option-turn-more-files", tree);
  tree = f.draw();
  assert.equal(f.h.text(f.one("option-turn-file-13", tree)), "src/f13.ts");
  assert.equal(f.one("option-turn-more-files", tree), undefined);
  f.press("option-turn-more-commands", tree);
  tree = f.draw();
  assert.equal(f.h.text(f.one("option-turn-command-9", tree)), "echo 9 · exit 0");
  assert.equal(f.one("option-turn-more-commands", tree), undefined);
});

test("masking and copy summary match the answer card panel for the same turn", async t => {
  const longAsked = `Please ship the parser change ${"without breaking anything ".repeat(8)}`.trim();
  const entries = [
    { at: 1, type: "user_message", text: longAsked },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "/Users/someone/app/src/a.ts", unifiedDiff: secondDiff } },
    { at: 3, type: "tool_call", detail: {
      type: "shell",
      command: "OPENAI_API_KEY=sk-abc cat /Users/someone/app/secret.txt --token abc --verbose",
      exitCode: 1,
    } },
    { at: 20, type: "assistant_message", text: questions },
  ];
  const card = cardFixture(t, { entries });
  const cardOpened = card.press("option-context-turn");
  const cardRows = panelRows(card.h, cardOpened);
  const cardAsked = card.h.text(card.one("option-context-asked", cardOpened));
  card.press("option-turn-copy", cardOpened);
  await settle();
  const cardSummary = card.h.copies[0];

  const pill = pillFixture(t);
  seedTurn(pill.contexts, { entries });
  const pillOpened = pill.press("turn-tps-pill");
  const pillRows = panelRows(pill.h, pillOpened);
  const pillAsked = pill.h.text(pill.one("option-turn-asked", pillOpened));
  assert.equal(pillAsked, cardAsked, "the asked line is masked differently from the card");
  assert.ok(pillAsked.endsWith("…"), "a long asked message did not end with an ellipsis");
  assert.equal(pillAsked.includes(longAsked), false, "the asked line shows the unmasked message");
  assert.deepEqual(pillRows.filter(([id]) => id !== "option-turn-asked"), cardRows, "the panel output differs from the card");
  const panelText = pill.h.text(pill.one("option-turn-details", pillOpened));
  for (const secret of ["sk-abc", "/Users/someone"]) {
    assert.equal(panelText.includes(secret), false, `the pill panel shows ${secret}`);
    assert.equal(card.h.text(card.one("option-turn-details", cardOpened)).includes(secret), false, `the card panel shows ${secret}`);
  }
  assert.ok(panelText.includes("OPENAI_API_KEY=*** cat ~/app/secret.txt --token *** --verbose · exit 1"));
  assert.ok(panelText.includes("app/src/a.ts +1 −1"));
  pill.press("option-turn-copy", pillOpened);
  await settle();
  assert.equal(pill.h.copies.length, 1);
  assert.equal(pill.h.copies[0], cardSummary, "the copy summary differs from the card");
  assert.ok(pill.h.copies[0].includes("1,600 tokens this turn · ~425 tokens/s"));
});

test("a new turn arriving while the panel is open leaves the opened turn on screen", t => {
  const firstTurn = [
    { at: 1, type: "user_message", text: "First task" },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "src/a.ts" } },
    { at: 20, type: "assistant_message", text: questions },
  ];
  const f = pillFixture(t);
  f.contexts.publishCardContexts("a", f.contexts.buildCardContexts(firstTurn));
  f.contexts.attachTurnTps("a", 20, { tokens: 1600, tokensPerSecond: 425 });
  let tree = f.press("turn-tps-pill");
  assert.equal(f.h.text(f.one("option-turn-tps", tree)), "1,600 tokens this turn · ~425 tokens/s");
  assert.equal(f.h.text(f.one("option-turn-file-0", tree)), "src/a.ts");
  assert.equal(f.h.text(f.one("option-turn-asked", tree)), "Your last message: First task");

  const secondTurn = [
    ...firstTurn,
    { at: 30, type: "user_message", text: "Second task" },
    { at: 31, type: "tool_call", detail: { type: "edit", filePath: "src/b.ts" } },
    { at: 40, type: "assistant_message", text: questions },
  ];
  f.contexts.publishCardContexts("a", f.contexts.buildCardContexts(secondTurn));
  f.contexts.attachTurnTps("a", 40, { tokens: 700, tokensPerSecond: 10 });
  tree = f.draw();
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "Last turn 700 tokens · ~10 tokens/s");
  assert.ok(f.one("option-turn-details", tree), "the panel closed when the new turn arrived");
  assert.equal(f.h.text(f.one("option-turn-tps", tree)), "1,600 tokens this turn · ~425 tokens/s");
  assert.equal(f.h.text(f.one("option-turn-file-0", tree)), "src/a.ts");
  assert.equal(f.h.text(f.one("option-turn-asked", tree)), "Your last message: First task");
  assert.equal(f.one("option-turn-file-1", tree), undefined, "the newer turn's file appeared in the open panel");

  f.h.nodes(tree, node => node.type === "SDK.Modal")[0].props.onOpenChange(false);
  tree = f.draw();
  assert.equal(f.one("option-turn-details", tree), undefined);
  tree = f.press("turn-tps-pill", tree);
  assert.equal(f.h.text(f.one("option-turn-tps", tree)), "700 tokens this turn · ~10 tokens/s");
  assert.equal(f.h.text(f.one("option-turn-file-0", tree)), "src/b.ts");
  assert.equal(f.h.text(f.one("option-turn-asked", tree)), "Your last message: Second task");
});

test("switching conversations closes the panel and does not reopen it on return", t => {
  const f = pillFixture(t);
  seedTurn(f.contexts, { agentId: "a", at: 20, tps: { tokens: 1600, tokensPerSecond: 425 } });
  seedTurn(f.contexts, {
    agentId: "b", at: 40, tps: { tokens: 700, tokensPerSecond: 10 },
    entries: [
      { at: 30, type: "user_message", text: "Other chat" },
      { at: 31, type: "tool_call", detail: { type: "edit", filePath: "src/b.ts" } },
      { at: 40, type: "assistant_message", text: questions },
    ],
  });
  let tree = f.press("turn-tps-pill");
  assert.ok(f.one("option-turn-details", tree));
  tree = f.draw(pillProps("b"));
  assert.equal(f.one("option-turn-details", tree), undefined, "the panel stayed open across a conversation switch");
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "Last turn 700 tokens · ~10 tokens/s");
  assert.equal(f.one("turn-tps-pill", tree).props.accessibilityState.expanded, false);
  tree = f.draw(pillProps("a"));
  assert.equal(f.one("option-turn-details", tree), undefined, "the panel reopened on returning");
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "Last turn 1,600 tokens · ~425 tokens/s");
});

test("native keeps the same button and panel without web-only keyboard or focus props", t => {
  const f = pillFixture(t, { platform: "ios", props: { ...pillProps("a"), layout: { compact: false, platform: "ios" } } });
  seedTurn(f.contexts);
  const tree = f.draw();
  const pill = f.one("turn-tps-pill", tree);
  assert.equal(pill.props.accessibilityRole, "button");
  assert.equal(typeof pill.props.onPress, "function");
  assert.equal(pill.props.tabIndex, undefined);
  assert.equal(pill.props.onKeyDown, undefined);
  const opened = f.press("turn-tps-pill", tree);
  assert.ok(f.one("option-turn-details", opened), "the native panel did not open");
  assert.equal(f.h.text(f.one("option-turn-file-0", opened)), "client/answer-queue.ts +2 −1");
  f.h.nodes(opened, node => node.type === "SDK.Modal")[0].props.onOpenChange(false);
  assert.equal(f.one("option-turn-details", f.draw()), undefined);
});

test("the answer card panel output is unchanged after moving the shared component", t => {
  const f = cardFixture(t, { tps: { tokens: 1234, tokensPerSecond: 38 } });
  const opened = f.press("option-context-turn");
  const modal = f.h.nodes(opened, node => node.type === "SDK.Modal")[0];
  assert.equal(modal.props.title, "This turn");
  assert.deepEqual(panelSnapshot(f.h, opened), [
    { testID: "option-turn-details", type: "View", text: null, style: { gap: 8, width: "100%", alignSelf: "center" } },
    { testID: "option-turn-scroll", type: "ScrollView", text: null, style: { maxHeight: 450 } },
    { testID: "option-turn-tps", type: "Text", text: "1,234 tokens this turn · ~38 tokens/s", style: { color: "#888888", fontFamily: "#888888", fontSize: 13 } },
    { testID: "option-turn-files-heading", type: "Text", text: "Files", style: { color: "#888888", fontFamily: "#888888", fontSize: 13, fontWeight: "700" } },
    { testID: "option-turn-file-0", type: "Text", text: "client/answer-queue.ts +2 −1", style: { color: "#888888", fontFamily: "#888888", fontSize: 13 } },
    { testID: "option-turn-file-1", type: "Text", text: "src/new-file.ts", style: { color: "#888888", fontFamily: "#888888", fontSize: 13 } },
    { testID: "option-turn-read-files", type: "Text", text: "Read 1 file", style: { color: "#888888", fontFamily: "#888888", fontSize: 12 } },
    { testID: "option-turn-commands-heading", type: "Text", text: "Commands", style: { color: "#888888", fontFamily: "#888888", fontSize: 13, fontWeight: "700" } },
    { testID: "option-turn-command-0", type: "Text", text: "npm test · exit 1", style: { color: "#888888", fontFamily: "#888888", fontSize: 13 } },
    { testID: "option-turn-plan", type: "Text", text: "Plan: Fix the parser", style: { color: "#888888", fontFamily: "#888888", fontSize: 13 } },
    { testID: "option-turn-copy", type: "Pressable", text: null, style: { alignSelf: "flex-start", borderWidth: 1, borderColor: "#888888", borderRadius: 8 } },
  ]);
  assert.equal(f.h.text(f.one("option-turn-copy", opened)), "Copy summary");
});

test("a reading going away keeps the open panel and returning does not switch its turn", t => {
  const f = pillFixture(t);
  seedTurn(f.contexts);
  const reading = latestReadingControl(f.contexts);
  let tree = f.press("turn-tps-pill");
  assert.equal(f.h.text(f.one("option-turn-tps", tree)), "1,600 tokens this turn · ~425 tokens/s");
  assert.equal(f.h.text(f.one("option-turn-file-0", tree)), "client/answer-queue.ts +2 −1");
  assert.equal(f.h.text(f.one("option-turn-asked", tree)), "Your last message: Ship the parser change");

  reading.hide();
  tree = f.draw();
  assert.equal(f.one("turn-tps-pill", tree), undefined, "the line drew without a reading");
  assert.ok(f.one("option-turn-details", tree), "the open panel disappeared with the reading");
  assert.equal(f.h.text(f.one("option-turn-tps", tree)), "1,600 tokens this turn · ~425 tokens/s");
  assert.equal(f.h.text(f.one("option-turn-file-0", tree)), "client/answer-queue.ts +2 −1");
  assert.equal(f.h.text(f.one("option-turn-asked", tree)), "Your last message: Ship the parser change");

  const secondTurn = [
    ...baseEntries,
    { at: 30, type: "user_message", text: "Second task" },
    { at: 31, type: "tool_call", detail: { type: "edit", filePath: "src/b.ts" } },
    { at: 40, type: "assistant_message", text: questions },
  ];
  f.contexts.publishCardContexts("a", f.contexts.buildCardContexts(secondTurn));
  f.contexts.attachTurnTps("a", 40, { tokens: 700, tokensPerSecond: 10 });
  tree = f.draw();
  assert.equal(f.one("turn-tps-pill", tree), undefined, "the line drew without a reading");
  assert.equal(f.h.text(f.one("option-turn-tps", tree)), "1,600 tokens this turn · ~425 tokens/s");
  assert.equal(f.h.text(f.one("option-turn-file-0", tree)), "client/answer-queue.ts +2 −1");
  assert.equal(f.one("option-turn-file-2", tree), undefined, "the newer turn's file appeared in the open panel");

  reading.show();
  tree = f.draw();
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "Last turn 700 tokens · ~10 tokens/s");
  assert.equal(f.h.text(f.one("option-turn-tps", tree)), "1,600 tokens this turn · ~425 tokens/s");
  assert.equal(f.h.text(f.one("option-turn-file-0", tree)), "client/answer-queue.ts +2 −1");
  assert.equal(f.h.text(f.one("option-turn-asked", tree)), "Your last message: Ship the parser change");
  assert.equal(f.one("option-turn-file-2", tree), undefined, "the panel switched to the newer turn");
  assert.equal(f.h.nodes(tree, node => node.props.testID === "option-turn-details").length, 1, "the panel opened twice");
  assert.equal(f.h.nodes(tree, node => node.type === "SDK.Modal").length, 1, "a second modal opened");
  assert.equal(f.one("turn-tps-pill", tree).props.accessibilityState.expanded, true);
});

test("closing a panel with no reading does not move focus and stays closed when the reading returns", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = pillFixture(t);
  seedTurn(f.contexts);
  const reading = latestReadingControl(f.contexts);
  let tree = f.draw();
  const pill = f.one("turn-tps-pill", tree);
  const focused = [];
  pill.props.ref({
    isConnected: true,
    hidden: false,
    getClientRects: () => [{}],
    focus: options => focused.push(options),
  });
  tree = f.press("turn-tps-pill", tree);
  assert.ok(f.one("option-turn-details", tree), "the panel did not open");
  reading.hide();
  tree = f.draw();
  assert.ok(f.one("option-turn-details", tree), "the open panel disappeared with the reading");
  pill.props.ref(null);
  const modal = f.h.nodes(tree, node => node.type === "SDK.Modal")[0];
  assert.ok(modal, "the panel modal is missing");
  assert.doesNotThrow(() => modal.props.onOpenChange(false));
  tree = f.draw();
  assert.equal(f.one("option-turn-details", tree), undefined, "the panel stayed open after closing");
  assert.doesNotThrow(() => t.mock.timers.tick(0));
  assert.deepEqual(focused, [], "focus moved to a missing line");
  reading.show();
  tree = f.draw();
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "Last turn 1,600 tokens · ~425 tokens/s");
  assert.equal(f.one("option-turn-details", tree), undefined, "the panel reopened when the reading returned");
  assert.equal(f.one("turn-tps-pill", tree).props.accessibilityState.expanded, false);
});

test("no reading and a turn with nothing to show draws nothing", t => {
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", []);
  assert.equal(f.draw(), null, "something drew without a turn");
  publishTurn(f.contexts, "a", [
    { at: 1, type: "user_message", text: "【通知】请继续" },
    { at: 20, type: "assistant_message", text: "Done." },
  ]);
  assert.equal(f.contexts.latestTurnTps("a"), null);
  assert.equal(f.contexts.latestTurnEntry("a"), null, "an automatic turn with no details produced an entry");
  const tree = f.draw();
  assert.equal(tree, null, "something drew with no reading and no turn details");
  assert.equal(f.h.nodes(tree, node => node.props.testID === "turn-tps-pill" || node.props.testID === "option-turn-details").length, 0);
});

test("switching conversations still closes a panel kept without a reading", t => {
  const f = pillFixture(t);
  seedTurn(f.contexts);
  seedTurn(f.contexts, {
    agentId: "b", at: 40, tps: { tokens: 700, tokensPerSecond: 10 },
    entries: [
      { at: 30, type: "user_message", text: "Other chat" },
      { at: 31, type: "tool_call", detail: { type: "edit", filePath: "src/b.ts" } },
      { at: 40, type: "assistant_message", text: questions },
    ],
  });
  const reading = latestReadingControl(f.contexts, "a");
  let tree = f.press("turn-tps-pill");
  assert.ok(f.one("option-turn-details", tree), "the panel did not open");
  reading.hide();
  tree = f.draw();
  assert.ok(f.one("option-turn-details", tree), "the open panel disappeared with the reading");
  tree = f.draw(pillProps("b"));
  assert.equal(f.one("option-turn-details", tree), undefined, "the panel stayed open across a conversation switch");
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "Last turn 700 tokens · ~10 tokens/s");
  assert.equal(f.one("turn-tps-pill", tree).props.accessibilityState.expanded, false);
  reading.show();
  tree = f.draw(pillProps("a"));
  assert.equal(f.one("option-turn-details", tree), undefined, "the panel reopened on returning");
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "Last turn 1,600 tokens · ~425 tokens/s");
});

test("a stopped turn with no reply row still opens its files, commands and copy summary", async t => {
  const entries = [
    { at: 1, type: "user_message", text: "Fix the build" },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "src/a.ts" } },
    { at: 3, type: "tool_call", detail: { type: "shell", command: "npm run build", exitCode: 1 } },
  ];
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", entries);
  assert.equal(f.contexts.latestTurnTps("a"), null);
  const ended = f.contexts.latestEndedTurn("a");
  assert.equal(ended.at, 3, "the latest turn is keyed by its last row instant");
  assert.equal(ended.replyAt, null, "a turn with no reply row has no reply instant");
  assert.equal(ended.context.asked, "Fix the build");
  assert.equal(ended.context.fileDetails[0].path, "src/a.ts");
  const tree = f.draw();
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "This turn");
  const opened = f.press("turn-tps-pill", tree);
  assert.equal(f.h.text(f.one("option-turn-asked", opened)), "Your last message: Fix the build");
  assert.equal(f.h.text(f.one("option-turn-file-0", opened)), "src/a.ts");
  assert.equal(f.h.text(f.one("option-turn-command-0", opened)), "npm run build · exit 1");
  assert.equal(f.one("option-turn-tps", opened), undefined, "a speed line appeared without a reading");
  assert.equal(f.one("option-turn-empty", opened), undefined, "the panel showed the empty line with details");
  f.press("option-turn-copy", opened);
  await settle();
  assert.equal(f.h.copies.length, 1);
  assert.ok(f.h.copies[0].includes("src/a.ts"));
  assert.ok(f.h.copies[0].includes("npm run build · exit 1"));
  assert.equal(f.h.copies[0].includes("token"), false, "the copy summary invented a speed line");
});

test("a failed turn with a host error notice opens its details from the entry", t => {
  const entries = [
    { at: 1, type: "user_message", text: "Run the migration" },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "src/db.ts" } },
    { at: 20, type: "assistant_message", text: "[System Error] provider crashed" },
  ];
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", entries);
  assert.equal(f.contexts.latestTurnTps("a"), null);
  const ended = f.contexts.latestEndedTurn("a");
  assert.equal(ended.at, 20);
  assert.equal(ended.replyAt, null, "a host notice is not a formal reply instant");
  const tree = f.draw();
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "This turn");
  const opened = f.press("turn-tps-pill", tree);
  assert.equal(f.h.text(f.one("option-turn-asked", opened)), "Your last message: Run the migration");
  assert.equal(f.h.text(f.one("option-turn-file-0", opened)), "src/db.ts");
  assert.equal(f.one("option-turn-tps", opened), undefined);
});

test("a trailing user-only turn is not switched to until it ends", t => {
  const entries = [
    { at: 1, type: "user_message", text: "First task" },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "src/a.ts" } },
    { at: 3, type: "assistant_message", text: "Done." },
    { at: 10, type: "user_message", text: "Just sent" },
  ];
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", entries);
  assert.equal(f.contexts.latestEndedTurn("a").at, 3, "a fresh user message became the latest ended turn");
  const before = f.draw();
  const openedBefore = f.press("turn-tps-pill", before);
  assert.equal(f.h.text(f.one("option-turn-asked", openedBefore)), "Your last message: First task");
  assert.equal(f.h.text(f.one("option-turn-file-0", openedBefore)), "src/a.ts");
  f.h.nodes(openedBefore, node => node.type === "SDK.Modal")[0].props.onOpenChange(false);

  f.contexts.noteTurnTpsMissing("a", "end:200", 200);
  assert.equal(f.contexts.latestEndedTurn("a").at, 10, "a definite marker ending after the message did not count it");
  const after = f.draw();
  const openedAfter = f.press("turn-tps-pill", after);
  assert.equal(f.h.text(f.one("option-turn-asked", openedAfter)), "Your last message: Just sent");
  assert.equal(f.h.text(f.one("option-turn-empty", openedAfter)), "No file or command details for this turn.");
  assert.equal(f.one("option-turn-tps", openedAfter), undefined);
});

test("a definite marker matches a trailing user-only turn by its turn id", t => {
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", [{ at: 10, type: "user_message", text: "Only words", turnId: "t9" }]);
  assert.equal(f.contexts.latestTurnEntry("a"), null, "a just-sent turn without a marker produced an entry");
  assert.equal(f.draw(), null);
  f.contexts.noteTurnTpsMissing("a", "t9", 5);
  const ended = f.contexts.latestEndedTurn("a");
  assert.equal(ended !== null && ended.at, 10);
  const tree = f.draw();
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "This turn");
  const opened = f.press("turn-tps-pill", tree);
  assert.equal(f.h.text(f.one("option-turn-asked", opened)), "Your last message: Only words");
  assert.equal(f.h.text(f.one("option-turn-empty", opened)), "No file or command details for this turn.");
});

test("a provisional missing-reading marker keeps the entry hidden", t => {
  const entries = [
    { at: 1, type: "user_message", text: "Ship it" },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "src/a.ts" } },
  ];
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", entries);
  assert.ok(f.contexts.latestTurnEntry("a"), "the entry is missing before the marker");
  f.contexts.noteTurnTpsMissing("a", "end:500", 500, true);
  assert.equal(f.contexts.latestTurnTps("a"), null);
  assert.equal(f.contexts.latestTurnEntry("a"), null, "the entry showed behind a provisional marker");
  assert.equal(f.draw(), null, "something drew behind a provisional marker");
});

test("a newer turn ending without a reading shows the ended turn entry instead of older numbers", t => {
  const f = pillFixture(t);
  seedTurn(f.contexts);
  assert.ok(f.one("turn-tps-pill-line", f.draw()));
  f.contexts.noteTurnTpsMissing("a", "t2", 1000);
  assert.equal(f.contexts.latestTurnTps("a"), null);
  const tree = f.draw();
  const line = f.h.text(f.one("turn-tps-pill-line", tree));
  assert.equal(line, "This turn", "the older reading stayed in the line");
  assert.ok(!/\d/.test(line), "the entry shows a number");
  const opened = f.press("turn-tps-pill", tree);
  assert.equal(f.h.text(f.one("option-turn-file-0", opened)), "client/answer-queue.ts +2 −1");
});

test("while a new turn is running the entry keeps pointing at the previous ended turn", t => {
  const entries = [
    { at: 1, type: "user_message", text: "Older task", turnId: "t1" },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "src/old.ts" }, turnId: "t1" },
    { at: 3, type: "assistant_message", text: "Done.", turnId: "t1" },
    { at: 10, type: "user_message", text: "Previous task", turnId: "t2" },
    { at: 11, type: "tool_call", detail: { type: "edit", filePath: "src/prev.ts" }, turnId: "t2" },
    { at: 12, type: "assistant_message", text: "Done.", turnId: "t2" },
    { at: 20, type: "user_message", text: "Running task" },
    { at: 21, type: "tool_call", detail: { type: "edit", filePath: "src/run.ts" }, turnId: "t3" },
  ];
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", entries, "t3");
  const ended = f.contexts.latestEndedTurn("a");
  assert.equal(ended.at, 12, "the entry followed the running turn or an earlier turn");
  assert.equal(ended.context.fileDetails[0].path, "src/prev.ts");
  const tree = f.draw();
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "This turn");
  const opened = f.press("turn-tps-pill", tree);
  assert.equal(f.h.text(f.one("option-turn-asked", opened)), "Your last message: Previous task");
  assert.equal(f.h.text(f.one("option-turn-file-0", opened)), "src/prev.ts");
  assert.equal(f.one("option-turn-file-1", opened), undefined, "the running turn's file appeared in the panel");
});

test("a reading arriving while the entry panel is open switches the line and adds its speed line", t => {
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", baseEntries);
  assert.equal(f.contexts.latestTurnTps("a"), null);
  let tree = f.press("turn-tps-pill");
  assert.equal(f.h.text(f.one("option-turn-asked", tree)), "Your last message: Ship the parser change");
  assert.equal(f.h.text(f.one("option-turn-file-0", tree)), "client/answer-queue.ts +2 −1");
  assert.equal(f.one("option-turn-tps", tree), undefined);
  f.contexts.attachTurnTps("a", 20, { tokens: 1600, tokensPerSecond: 425 });
  tree = f.draw();
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "Last turn 1,600 tokens · ~425 tokens/s");
  assert.ok(f.one("option-turn-details", tree), "the open panel closed when the reading arrived");
  assert.equal(f.h.text(f.one("option-turn-tps", tree)), "1,600 tokens this turn · ~425 tokens/s");
  assert.equal(f.h.text(f.one("option-turn-file-0", tree)), "client/answer-queue.ts +2 −1");
  assert.equal(f.h.text(f.one("option-turn-asked", tree)), "Your last message: Ship the parser change");
});

test("a new turn arriving while an entry panel is open leaves the opened turn on screen", t => {
  const first = [
    { at: 1, type: "user_message", text: "Old task" },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "src/old.ts" } },
  ];
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", first);
  let tree = f.press("turn-tps-pill");
  assert.equal(f.h.text(f.one("option-turn-asked", tree)), "Your last message: Old task");
  assert.equal(f.h.text(f.one("option-turn-file-0", tree)), "src/old.ts");
  const second = [
    ...first,
    { at: 10, type: "user_message", text: "New task" },
    { at: 11, type: "tool_call", detail: { type: "edit", filePath: "src/new.ts" } },
    { at: 20, type: "assistant_message", text: questions },
  ];
  publishTurn(f.contexts, "a", second);
  f.contexts.attachTurnTps("a", 20, { tokens: 700, tokensPerSecond: 10 });
  tree = f.draw();
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "Last turn 700 tokens · ~10 tokens/s");
  assert.ok(f.one("option-turn-details", tree), "the entry panel closed when a new turn arrived");
  assert.equal(f.h.text(f.one("option-turn-asked", tree)), "Your last message: Old task");
  assert.equal(f.h.text(f.one("option-turn-file-0", tree)), "src/old.ts");
  assert.equal(f.one("option-turn-file-1", tree), undefined, "the newer turn's file appeared in the open panel");
  assert.equal(f.one("option-turn-tps", tree), undefined, "the newer reading appeared in the opened turn");
});

test("switching conversations closes an entry panel and does not reopen it on return", t => {
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", [
    { at: 1, type: "user_message", text: "Chat a" },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "src/a.ts" } },
  ]);
  publishTurn(f.contexts, "b", [
    { at: 30, type: "user_message", text: "Chat b" },
    { at: 31, type: "tool_call", detail: { type: "edit", filePath: "src/b.ts" } },
  ]);
  let tree = f.press("turn-tps-pill");
  assert.ok(f.one("option-turn-details", tree));
  tree = f.draw(pillProps("b"));
  assert.equal(f.one("option-turn-details", tree), undefined, "the entry panel stayed open across a switch");
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "This turn");
  assert.equal(f.one("turn-tps-pill", tree).props.accessibilityState.expanded, false);
  tree = f.draw(pillProps("a"));
  assert.equal(f.one("option-turn-details", tree), undefined, "the entry panel reopened on returning");
  assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), "This turn");
});

test("keyboard Enter and Space open an entry panel and closing returns focus to the entry", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", [
    { at: 1, type: "user_message", text: "Stop here" },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "src/a.ts" } },
  ]);
  let tree = f.draw();
  const pill = f.one("turn-tps-pill", tree);
  assert.equal(pill.props.tabIndex, 0, "the entry is not in the Tab order");
  const focused = [];
  pill.props.ref({
    isConnected: true, hidden: false, getClientRects: () => [{}], focus: options => focused.push(options),
  });
  const key = name => ({ key: name, nativeEvent: { isComposing: false }, preventDefault() {}, stopPropagation() {} });
  pill.props.onKeyDown(key("Enter"));
  tree = f.draw();
  assert.ok(f.one("option-turn-details", tree), "Enter did not open the entry panel");
  assert.equal(f.one("turn-tps-pill", tree).props.accessibilityState.expanded, true);
  f.h.nodes(tree, node => node.type === "SDK.Modal")[0].props.onOpenChange(false);
  tree = f.draw();
  assert.equal(f.one("option-turn-details", tree), undefined);
  t.mock.timers.tick(0);
  assert.deepEqual(focused, [{ preventScroll: true }], "the entry did not get focus back");
  f.one("turn-tps-pill", tree).props.onKeyDown(key(" "));
  assert.ok(f.one("option-turn-details", f.draw()), "Space did not open the entry panel");
});

test("the entry speaks English, Simplified Chinese and Japanese", t => {
  const copy = {
    en: { title: "This turn", hint: "Show this turn's files and commands", asked: "Your last message: Ship it" },
    "zh-CN": { title: "这一轮", hint: "查看这一轮改的文件和命令", asked: "你最后说：Ship it" },
    ja: { title: "このターン", hint: "このターンのファイルとコマンドを表示", asked: "最後に送ったメッセージ：Ship it" },
  };
  for (const [locale, expected] of Object.entries(copy)) {
    const f = pillFixture(t, { locale });
    publishTurn(f.contexts, "a", [
      { at: 1, type: "user_message", text: "Ship it" },
      { at: 2, type: "tool_call", detail: { type: "edit", filePath: "src/a.ts" } },
    ]);
    const tree = f.draw();
    const pill = f.one("turn-tps-pill", tree);
    assert.ok(pill, `${locale}: entry missing`);
    assert.equal(f.h.text(f.one("turn-tps-pill-line", tree)), expected.title, `${locale}: line`);
    assert.equal(pill.props.accessibilityLabel, expected.title, `${locale}: accessible name`);
    assert.equal(pill.props.accessibilityHint, expected.hint, `${locale}: hint`);
    const opened = f.press("turn-tps-pill", tree);
    assert.equal(f.h.nodes(opened, node => node.type === "SDK.Modal")[0].props.title, expected.title, `${locale}: title`);
    assert.equal(f.h.text(f.one("option-turn-asked", opened)), expected.asked, `${locale}: asked line`);
    assert.equal(f.h.text(f.one("option-turn-file-0", opened)), "src/a.ts", `${locale}: file`);
  }
});

test("an older page read does not move the entry backwards", t => {
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", [
    { at: 10, type: "user_message", text: "Newer task", turnId: "t2" },
    { at: 11, type: "tool_call", detail: { type: "edit", filePath: "src/new.ts" }, turnId: "t2" },
    { at: 20, type: "assistant_message", text: "Done.", turnId: "t2" },
  ]);
  const entry = f.contexts.latestTurnEntry("a");
  assert.equal(entry.at, 20);
  publishTurn(f.contexts, "a", [
    { at: 1, type: "user_message", text: "Older task", turnId: "t1" },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "src/old.ts" }, turnId: "t1" },
    { at: 5, type: "assistant_message", text: "Done.", turnId: "t1" },
  ]);
  assert.equal(f.contexts.latestTurnEntry("a"), entry, "an older page replaced the entry");
  assert.equal(f.contexts.latestEndedTurn("a").at, 20);
});

test("an untagged running turn keeps the stored previous entry and never falls back to an older one", t => {
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", [
    { at: 10, type: "user_message", text: "Previous task", turnId: "t2" },
    { at: 11, type: "tool_call", detail: { type: "edit", filePath: "src/prev.ts" }, turnId: "t2" },
    { at: 22, type: "assistant_message", text: "Done.", turnId: "t2" },
  ]);
  const stored = f.contexts.latestTurnEntry("a");
  publishTurn(f.contexts, "a", [
    { at: 10, type: "user_message", text: "Previous task", turnId: "t2" },
    { at: 11, type: "tool_call", detail: { type: "edit", filePath: "src/prev.ts" }, turnId: "t2" },
    { at: 22, type: "assistant_message", text: "Done.", turnId: "t2" },
    { at: 30, type: "user_message", text: "Running task" },
    { at: 31, type: "tool_call", detail: { type: "edit", filePath: "src/run.ts" } },
  ], "t3");
  assert.equal(f.contexts.latestTurnEntry("a"), stored, "the untagged running turn changed the entry");
  assert.equal(f.contexts.latestEndedTurn("a").at, 22);
  assert.equal(f.contexts.latestEndedTurn("a").context.fileDetails[0].path, "src/prev.ts");

  // A stored newer turn is kept when an older page arrives with an untagged running turn.
  const older = [
    { at: 1, type: "user_message", text: "Older task", turnId: "t1" },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "src/old.ts" }, turnId: "t1" },
    { at: 5, type: "assistant_message", text: "Done.", turnId: "t1" },
    { at: 30, type: "user_message", text: "Running task" },
    { at: 31, type: "tool_call", detail: { type: "edit", filePath: "src/run.ts" } },
  ];
  publishTurn(f.contexts, "a", older, "t3");
  assert.equal(f.contexts.latestEndedTurn("a").at, 22, "an older page with an untagged running turn moved the entry back");
});

test("an untagged running turn with no earlier turn draws nothing", t => {
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", [
    { at: 30, type: "user_message", text: "Running task" },
    { at: 31, type: "tool_call", detail: { type: "edit", filePath: "src/run.ts" } },
  ], "t3");
  assert.equal(f.contexts.latestEndedTurn("a"), null);
  assert.equal(f.contexts.latestTurnEntry("a"), null);
  assert.equal(f.draw(), null, "an untagged running turn with no earlier turn drew an entry");
});

test("a tagged previous turn with the new turn not on the page still counts as ended", t => {
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", [
    { at: 10, type: "user_message", text: "Previous task", turnId: "t2" },
    { at: 11, type: "tool_call", detail: { type: "edit", filePath: "src/prev.ts" }, turnId: "t2" },
    { at: 22, type: "assistant_message", text: "Done.", turnId: "t2" },
  ], "t3");
  const ended = f.contexts.latestEndedTurn("a");
  assert.ok(ended, "a tagged earlier turn was treated as the running turn");
  assert.equal(ended.at, 22);
  assert.equal(ended.context.asked, "Previous task");
  assert.equal(f.h.text(f.one("turn-tps-pill-line", f.draw())), "This turn");
});

test("a page with only the running turn keeps the stored previous entry", t => {
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", [
    { at: 10, type: "user_message", text: "Previous task", turnId: "t2" },
    { at: 11, type: "tool_call", detail: { type: "edit", filePath: "src/prev.ts" }, turnId: "t2" },
    { at: 22, type: "assistant_message", text: "Done.", turnId: "t2" },
  ]);
  const stored = f.contexts.latestTurnEntry("a");
  assert.equal(stored.at, 22);
  publishTurn(f.contexts, "a", [
    { at: 30, type: "user_message", text: "Running task" },
    { at: 31, type: "tool_call", detail: { type: "edit", filePath: "src/run.ts" }, turnId: "t3" },
  ], "t3");
  assert.equal(f.contexts.latestTurnEntry("a"), stored, "a page with only the running turn dropped the stored entry");
  assert.equal(f.contexts.latestEndedTurn("a").at, 22);
  assert.equal(f.h.text(f.one("turn-tps-pill-line", f.draw())), "This turn");
});

test("a marked conversation clears an uncertain page, keeps the mark, then follows a clear page", t => {
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", [
    { at: 1, type: "user_message", text: "Old task", turnId: "t1" },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "src/old.ts" }, turnId: "t1" },
    { at: 3, type: "assistant_message", text: "Done.", turnId: "t1" },
  ]);
  assert.ok(f.contexts.latestTurnEntry("a"));
  f.contexts.invalidateLatestTurn("a");
  publishTurn(f.contexts, "a", [
    { at: 1, type: "user_message", text: "Old task", turnId: "t1" },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "src/old.ts" }, turnId: "t1" },
    { at: 3, type: "assistant_message", text: "Done.", turnId: "t1" },
    { at: 30, type: "user_message", text: "Running task" },
    { at: 31, type: "tool_call", detail: { type: "edit", filePath: "src/run.ts" } },
  ], "t3");
  assert.equal(f.contexts.latestEndedTurn("a"), null, "a marked uncertain page kept a stored turn");
  assert.equal(f.contexts.latestTurnEntry("a"), null);
  assert.equal(f.draw(), null, "a marked uncertain page drew an entry");
  publishTurn(f.contexts, "a", [
    { at: 50, type: "user_message", text: "Correct task", turnId: "t4" },
    { at: 51, type: "tool_call", detail: { type: "edit", filePath: "src/right.ts" }, turnId: "t4" },
    { at: 60, type: "assistant_message", text: "Done.", turnId: "t4" },
  ]);
  const entry = f.contexts.latestTurnEntry("a");
  assert.ok(entry, "the clear page after the held mark left no entry");
  assert.equal(entry.at, 60);
  assert.equal(entry.context.asked, "Correct task");
  assert.equal(entry.context.fileDetails[0].path, "src/right.ts");
});

test("an uncertain running page with an earlier turn but no stored entry draws nothing", t => {
  const f = pillFixture(t);
  publishTurn(f.contexts, "a", [
    { at: 10, type: "user_message", text: "Previous task", turnId: "t2" },
    { at: 11, type: "tool_call", detail: { type: "edit", filePath: "src/prev.ts" }, turnId: "t2" },
    { at: 22, type: "assistant_message", text: "Done.", turnId: "t2" },
    { at: 30, type: "user_message", text: "Running task" },
    { at: 31, type: "tool_call", detail: { type: "edit", filePath: "src/run.ts" } },
  ], "t3");
  assert.equal(f.contexts.latestEndedTurn("a"), null, "the scan gave the second-to-last turn as answered");
  assert.equal(f.contexts.latestTurnEntry("a"), null);
  assert.equal(f.draw(), null, "an uncertain running page with no stored entry drew an entry");
});
