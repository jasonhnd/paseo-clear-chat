const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The "This turn" line is a button that opens a read-only panel: files with diff
// counts, a read-file count, commands with exit codes and a copy summary. The panel
// never carries an answer control and never shows a diff body or a command output.

const questions = "1) Pick?\nA One\nB Two\n\nReply: A";
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const settle = () => new Promise(resolve => setImmediate(resolve));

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

function cardFixture(t, options = {}) {
  const h = createToolHarness(options.platform ?? "ios", {
    width: options.width ?? 390,
    locale: options.locale ?? "en",
    agents: { a: { status: "idle" } },
    preferences: { showAnswerCard: true, ...(options.preferences ?? {}) },
    ...(options.copyText ? { copyText: options.copyText } : {}),
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const session = h.load("client/option-session.ts");
  const contexts = h.load("client/answer-context.ts");
  const at = options.at ?? 20;
  session.publishAssistantReply("a", { at, text: questions });
  contexts.publishCardContexts("a", contexts.buildCardContexts(options.entries ?? baseEntries));
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const drawAt = (value = at) => h.draw({ type: Card, props: {
    agentId: "a", at: value, tokens: h.tokens,
    ...(options.compact ? { compact: true } : {}),
  } });
  const one = (id, tree) => byId(h, tree ?? drawAt(), id);
  const press = (id, tree) => {
    const control = one(id, tree);
    assert.ok(control, id);
    control.props.onPress();
    return drawAt();
  };
  return { h, session, contexts, at, drawAt, one, press };
}

test("the turn line is a button that opens a read-only panel", t => {
  const f = cardFixture(t);
  const tree = f.drawAt();
  const button = f.one("option-context-turn", tree);
  assert.ok(button, "the turn line is missing");
  assert.equal(button.props.accessibilityRole, "button");
  assert.equal(button.props.accessibilityState.expanded, false);
  const opened = f.press("option-context-turn", tree);
  const modal = f.h.nodes(opened, node => node.type === "SDK.Modal")[0];
  assert.ok(modal, "the panel did not open");
  assert.equal(modal.props.title, "This turn");
  assert.ok(f.one("option-turn-details", opened), "the panel body is missing");
  // The card's answer controls are not in the panel.
  const ids = f.h.nodes(modal, node => typeof node.props.testID === "string").map(node => node.props.testID);
  assert.ok(!ids.includes("option-send"), "the panel carries Send");
  assert.ok(!ids.includes("option-send-answered"), "the panel carries Send answered");
  assert.equal(ids.filter(id => id.startsWith("option-row-")).length, 0, "the panel carries an option row");
  assert.equal(f.one("option-context-turn", opened).props.accessibilityState.expanded, true);
});

test("the panel lists files with diff counts, read files, commands and the plan", t => {
  const f = cardFixture(t);
  const tree = f.press("option-context-turn");
  assert.equal(f.h.text(f.one("option-turn-file-0", tree)), "client/answer-queue.ts +2 −1");
  assert.equal(f.h.text(f.one("option-turn-file-1", tree)), "src/new-file.ts", "a write must not invent counts");
  assert.equal(f.h.text(f.one("option-turn-read-files", tree)), "Read 1 file");
  assert.equal(f.h.text(f.one("option-turn-command-0", tree)), "npm test · exit 1");
  assert.equal(f.h.text(f.one("option-turn-plan", tree)), "Plan: Fix the parser");
  // The diff body and the command output never reach the panel.
  const text = f.h.text(f.one("option-turn-details", tree));
  assert.ok(!text.includes("new line"), "the panel shows a diff body");
  assert.ok(!text.includes("SECRET OUTPUT"), "the panel shows a command output");
});

test("a failed command uses the warning colour, a successful one does not", t => {
  const entries = [
    { at: 1, type: "user_message", text: "Run both" },
    { at: 2, type: "tool_call", detail: { type: "shell", command: "false", exitCode: 1 } },
    { at: 3, type: "tool_call", detail: { type: "shell", command: "true", exitCode: 0 } },
    { at: 20, type: "assistant_message", text: questions },
  ];
  const f = cardFixture(t, { entries });
  const tree = f.press("option-context-turn");
  assert.equal(f.one("option-turn-command-0", tree).props.style.color, f.h.tokens.danger);
  assert.equal(f.one("option-turn-command-1", tree).props.style.color, f.h.tokens.foreground);
});

test("a missing exit code is shown as unknown, not as success", t => {
  const entries = [
    { at: 1, type: "user_message", text: "Run it" },
    { at: 2, type: "tool_call", detail: { type: "shell", command: "sleep 1", exitCode: null } },
    { at: 20, type: "assistant_message", text: questions },
  ];
  const f = cardFixture(t, { entries });
  const tree = f.press("option-context-turn");
  assert.equal(f.h.text(f.one("option-turn-command-0", tree)), "sleep 1 · exit —");
  assert.equal(f.one("option-turn-command-0", tree).props.style.color, f.h.tokens.foreground);
});

test("a shell call without a command does not promise a hidden command", t => {
  const entries = [
    { at: 1, type: "user_message", text: "Run it" },
    { at: 2, type: "tool_call", detail: { type: "shell" } },
    { at: 20, type: "assistant_message", text: questions },
  ];
  const f = cardFixture(t, { entries });
  const tree = f.drawAt();
  assert.equal(f.h.text(f.one("option-context-turn", tree)), "This turn: 1 tool call");
  const opened = f.press("option-context-turn", tree);
  assert.ok(f.one("option-turn-empty", opened), "the empty state is missing");
  assert.equal(f.one("option-turn-more-commands", opened), undefined, "a missing command is counted as hidden");
  assert.ok(!f.h.text(f.one("option-turn-details", opened)).includes("more command"));
});

test("the panel and the copy show the masked command, never the secret", async t => {
  const entries = [
    { at: 1, type: "user_message", text: "Run it" },
    { at: 2, type: "tool_call", detail: {
      type: "shell",
      command: "OPENAI_API_KEY=sk-abc cat /Users/someone/app/secret.txt --token abc --verbose",
      exitCode: 1,
    } },
    { at: 20, type: "assistant_message", text: questions },
  ];
  const f = cardFixture(t, { entries });
  let tree = f.press("option-context-turn");
  const row = f.h.text(f.one("option-turn-command-0", tree));
  assert.equal(row, "OPENAI_API_KEY=*** cat ~/app/secret.txt --token *** --verbose · exit 1");
  const panel = f.h.text(f.one("option-turn-details", tree));
  assert.ok(!panel.includes("sk-abc"), "the panel shows the key");
  assert.ok(!panel.includes("/Users/someone"), "the panel shows the user path");
  f.press("option-turn-copy");
  await settle();
  const summary = f.h.copies[0];
  assert.ok(!summary.includes("sk-abc"), "the copy shows the key");
  assert.ok(!summary.includes("/Users/someone"), "the copy shows the user path");
  assert.ok(summary.includes("OPENAI_API_KEY=*** cat ~/app/secret.txt --token *** --verbose · exit 1"));
});

// The sample password is fake. The colon and the at sign are escaped so a secret scanner
// cannot rewrite this page; the command text is the same either way.
const sampleUrl = password => `https://\x3a${password}\x40example.invalid`;
const plainUrl = `curl ${sampleUrl("Demo42")}/health`;
const maskedUrl = `curl ${sampleUrl("***")}/health`;

for (const [label, command, masked] of [
  ["proxy authentication", "curl --proxy-user svc:Demo42 https://example.invalid", "curl --proxy-user svc:*** https://example.invalid"],
  ["MySQL password", "mysql -pDemo42", "mysql -p***"],
  ["URL without a username", plainUrl, maskedUrl],
  ["two-layer shell", String.raw`sh -c "sh -c \"TOKEN=Demo42\""`, String.raw`sh -c "sh -c \"TOKEN=***\""`],
  ["partially quoted proxy password", 'curl --proxy-user svc:"Demo42"', 'curl --proxy-user svc:"***"'],
  ["escaped separator", String.raw`echo text\;mysql -pShow`, String.raw`echo text\;mysql -p***`],
  ["empty MySQL password", 'mysql -p""', 'mysql -p""'],
  ["unbalanced two-layer shell", String.raw`sh -c "sh -c \"TOKEN='Demo42\""`, String.raw`sh -c "sh -c \"***\""`],
  ["nested shell with an escaped payload", String.raw`sh -c "sh -c \"echo \$1\"; curl ` + sampleUrl("Demo42") + `/a"`, String.raw`sh -c "sh -c \"echo \$1\"; curl ` + sampleUrl("***") + `/a"`],
]) {
  test(`${label} is formatted in the turn panel and copied summary`, async t => {
    const entries = [
      { at: 1, type: "user_message", text: "Run it" },
      { at: 2, type: "tool_call", detail: { type: "shell", command, exitCode: 0 } },
      { at: 20, type: "assistant_message", text: questions },
    ];
    const f = cardFixture(t, { entries });
    const tree = f.press("option-context-turn");
    const panel = f.h.text(f.one("option-turn-details", tree));
    f.press("option-turn-copy", tree);
    await settle();
    assert.equal(f.h.copies.length, 1);
    for (const [surface, text] of [["panel", panel], ["clipboard", f.h.copies[0]]]) {
      assert.ok(text.includes(`${masked} · exit 0`), `${surface} should show the expected command`);
      if (masked !== command) assert.doesNotMatch(text, /Demo42/u, `${surface} should hide the sample password`);
    }
  });
}

const uncertainCases = require("./fixtures/uncertain-commands.json");

for (const item of uncertainCases) {
  test(`${item.label} is hidden on the card and in the copy`, async t => {
    const entries = [
      { at: 1, type: "user_message", text: "Run it" },
      { at: 2, type: "tool_call", detail: { type: "shell", command: item.command, exitCode: 0 } },
      { at: 20, type: "assistant_message", text: questions },
    ];
    const f = cardFixture(t, { entries });
    const tree = f.press("option-context-turn");
    const panel = f.h.text(f.one("option-turn-details", tree));
    f.press("option-turn-copy", tree);
    await settle();
    for (const surface of [panel, f.h.copies[0]]) {
      for (const secret of item.hidden) {
        assert.equal(surface.includes(secret), false, `${item.label} shows ${secret}`);
      }
    }
  });
}

test("the panel lists 12 files and 8 commands first, and expands the rest on press", t => {
  const entries = [{ at: 1, type: "user_message", text: "Do a lot" }];
  for (let i = 0; i < 14; i += 1) entries.push({ at: 10 + i, type: "tool_call", detail: { type: "edit", filePath: `src/f${i}.ts` } });
  for (let i = 0; i < 10; i += 1) entries.push({ at: 40 + i, type: "tool_call", detail: { type: "shell", command: `echo ${i}`, exitCode: 0 } });
  entries.push({ at: 100, type: "assistant_message", text: questions });
  const f = cardFixture(t, { entries, at: 100 });
  let tree = f.press("option-context-turn");
  assert.ok(f.one("option-turn-file-11", tree), "the twelfth file is missing");
  assert.equal(f.one("option-turn-file-12", tree), undefined, "a thirteenth file row is drawn");
  assert.equal(f.h.text(f.one("option-turn-more-files", tree)), "2 more");
  tree = f.press("option-turn-more-files", tree);
  assert.ok(f.one("option-turn-file-13", tree), "the last file did not expand");
  assert.equal(f.one("option-turn-more-files", tree), undefined, "the file expand control stayed after expanding");
  assert.ok(f.one("option-turn-command-7", tree), "the eighth command is missing");
  assert.equal(f.one("option-turn-command-8", tree), undefined, "a ninth command row is drawn");
  assert.equal(f.h.text(f.one("option-turn-more-commands", tree)), "2 more commands");
  tree = f.press("option-turn-more-commands", tree);
  assert.ok(f.one("option-turn-command-9", tree), "the last command did not expand");
  assert.equal(f.one("option-turn-more-commands", tree), undefined, "the command expand control stayed after expanding");
});

test("a 20-file 15-command turn expands to every row and still masks commands", t => {
  const entries = [{ at: 1, type: "user_message", text: "Do everything" }];
  for (let i = 0; i < 20; i += 1) entries.push({ at: 10 + i, type: "tool_call", detail: { type: "edit", filePath: `src/f${i}.ts` } });
  for (let i = 0; i < 15; i += 1) entries.push({ at: 40 + i, type: "tool_call", detail: {
    type: "shell", command: i === 14 ? "OPENAI_API_KEY=sk-abc echo 14" : `echo ${i}`, exitCode: 0,
  } });
  entries.push({ at: 100, type: "assistant_message", text: questions });
  const f = cardFixture(t, { entries, at: 100 });
  let tree = f.press("option-context-turn");
  assert.equal(f.one("option-turn-file-12", tree), undefined);
  assert.equal(f.h.text(f.one("option-turn-more-files", tree)), "8 more");
  assert.equal(f.one("option-turn-command-8", tree), undefined);
  assert.equal(f.h.text(f.one("option-turn-more-commands", tree)), "7 more commands");
  tree = f.press("option-turn-more-files", tree);
  tree = f.press("option-turn-more-commands", tree);
  assert.equal(f.h.text(f.one("option-turn-file-19", tree)), "src/f19.ts");
  assert.equal(f.one("option-turn-file-20", tree), undefined);
  assert.equal(f.h.text(f.one("option-turn-command-14", tree)), "OPENAI_API_KEY=*** echo 14 · exit 0");
  assert.equal(f.one("option-turn-command-15", tree), undefined);
  const panel = f.h.text(f.one("option-turn-details", tree));
  assert.ok(!panel.includes("sk-abc"), "the expanded panel shows the key");
  assert.equal(f.one("option-turn-more-files", tree), undefined);
  assert.equal(f.one("option-turn-more-commands", tree), undefined);
});

test("rows beyond the 200-file and 100-command caps keep a remainder line", t => {
  const entries = [{ at: 1, type: "user_message", text: "Way too much" }];
  for (let i = 0; i < 203; i += 1) entries.push({ at: 10 + i, type: "tool_call", detail: { type: "edit", filePath: `src/f${i}.ts` } });
  for (let i = 0; i < 104; i += 1) entries.push({ at: 300 + i, type: "tool_call", detail: { type: "shell", command: `echo ${i}`, exitCode: 0 } });
  entries.push({ at: 500, type: "assistant_message", text: questions });
  const f = cardFixture(t, { entries, at: 500 });
  let tree = f.press("option-context-turn");
  assert.equal(f.h.text(f.one("option-turn-more-files", tree)), "188 more");
  assert.equal(f.h.text(f.one("option-turn-truncated-files", tree)), "3 more not saved");
  assert.equal(f.h.text(f.one("option-turn-more-commands", tree)), "92 more commands");
  assert.equal(f.h.text(f.one("option-turn-truncated-commands", tree)), "4 more commands not saved");
  tree = f.press("option-turn-more-files", tree);
  tree = f.press("option-turn-more-commands", tree);
  assert.equal(f.h.text(f.one("option-turn-file-199", tree)), "src/f199.ts");
  assert.equal(f.one("option-turn-file-200", tree), undefined, "a row past the file cap is drawn");
  assert.equal(f.h.text(f.one("option-turn-command-99", tree)), "echo 99 · exit 0");
  assert.equal(f.one("option-turn-command-100", tree), undefined, "a row past the command cap is drawn");
  assert.equal(f.h.text(f.one("option-turn-truncated-files", tree)), "3 more not saved");
  assert.equal(f.h.text(f.one("option-turn-truncated-commands", tree)), "4 more commands not saved");
});

test("copy summary copies the panel lines without a diff body or an output", async t => {
  const f = cardFixture(t);
  f.press("option-context-turn");
  f.press("option-turn-copy");
  await settle();
  assert.equal(f.h.copies.length, 1, "the copy control did not copy once");
  const summary = f.h.copies[0];
  assert.ok(summary.startsWith("This turn"), summary);
  assert.ok(summary.includes("client/answer-queue.ts +2 −1"), summary);
  assert.ok(summary.includes("src/new-file.ts"), summary);
  assert.ok(summary.includes("Read 1 file"), summary);
  assert.ok(summary.includes("npm test · exit 1"), summary);
  assert.ok(summary.includes("Plan: Fix the parser"), summary);
  assert.ok(!summary.includes("diff --git"), "the summary carries the diff");
  assert.ok(!summary.includes("new line"), "the summary carries a diff body line");
  assert.ok(!summary.includes("SECRET OUTPUT"), "the summary carries a command output");
});

test("a failed copy is reported without closing the panel", async t => {
  const f = cardFixture(t, { copyText: async () => { throw new Error("clipboard unavailable"); } });
  f.press("option-context-turn");
  f.press("option-turn-copy");
  await settle();
  const tree = f.drawAt();
  assert.equal(f.h.text(f.one("option-turn-copy", tree)), "Could not copy");
  assert.ok(f.one("option-turn-details", tree), "the panel closed after a failed copy");
});

test("the compact layout keeps a short clickable line and opens the same panel", t => {
  const entries = [
    { at: 1, type: "user_message", text: "Do two files" },
    { at: 2, type: "tool_call", detail: { type: "edit", filePath: "a.ts" } },
    { at: 3, type: "tool_call", detail: { type: "edit", filePath: "b.ts" } },
    { at: 4, type: "tool_call", detail: { type: "shell", command: "npm test", exitCode: 0 } },
    { at: 5, type: "tool_call", detail: { type: "shell", command: "npm run lint", exitCode: 0 } },
    { at: 20, type: "assistant_message", text: questions },
  ];
  const f = cardFixture(t, { compact: true, entries });
  const tree = f.drawAt();
  const line = f.one("option-context-turn", tree);
  assert.ok(line, "the compact layout hides the turn line");
  assert.equal(f.h.text(line), "2 files · 2 commands");
  assert.equal(line.props.accessibilityRole, "button");
  const opened = f.press("option-context-turn", tree);
  assert.ok(f.one("option-turn-details", opened), "the compact line did not open the panel");
  assert.equal(f.h.text(f.one("option-turn-command-0", opened)), "npm test · exit 0");
});

test("opening the panel changes no answer and blocks the card's letter keys", t => {
  const f = cardFixture(t, { platform: "web" });
  f.session.choose("a", 0, "A", 20);
  const before = f.session.getOptionSessionAt("a", 20);
  f.press("option-context-turn");
  const opened = f.session.getOptionSessionAt("a", 20);
  assert.deepEqual(opened.choices, before.choices, "opening the panel changed the answers");
  let prevented = false;
  f.one("option-card").props.onKeyDown({
    key: "b",
    target: { getAttribute: () => null, closest: () => null },
    nativeEvent: {},
    preventDefault() { prevented = true; },
    stopPropagation() {},
  });
  const after = f.session.getOptionSessionAt("a", 20);
  assert.deepEqual(after.choices, before.choices, "a letter key answered behind the panel");
  assert.equal(prevented, false, "the card consumed a key while the panel is open");
});

test("a read-only card still opens the turn panel", async t => {
  const f = cardFixture(t);
  f.session.publishUserMessage("a", 21, "1A");
  await settle();
  const tree = f.press("option-context-turn");
  assert.ok(f.one("option-turn-details", tree), "an answered card loses the turn panel");
});

test("leaving the card closes the panel and does not reopen it", t => {
  const f = cardFixture(t);
  f.press("option-context-turn");
  assert.ok(f.one("option-turn-details"));
  const missing = f.drawAt(21);
  assert.equal(byId(f.h, missing, "option-card"), undefined);
  const back = f.drawAt(20);
  assert.equal(f.one("option-turn-details", back), undefined, "the panel reopened after the card changed");
  assert.equal(f.one("option-context-turn", back).props.accessibilityState.expanded, false);
});

test("the panel title, the button and the copy speak each language", t => {
  for (const [locale, title, copy] of [
    ["zh-CN", "这一轮", "复制摘要"],
    ["ja", "このターン", "概要をコピー"],
  ]) {
    const f = cardFixture(t, { locale });
    const tree = f.press("option-context-turn");
    const modal = f.h.nodes(tree, node => node.type === "SDK.Modal")[0];
    assert.equal(modal.props.title, title);
    assert.equal(f.h.text(f.one("option-turn-copy", tree)), copy);
  }
});

test("closing the panel returns focus to the turn line on web", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = cardFixture(t, { platform: "web" });
  const tree = f.drawAt();
  const entry = f.one("option-context-turn", tree);
  const focused = [];
  entry.props.ref({
    isConnected: true,
    hidden: false,
    getClientRects: () => [{}],
    focus: options => focused.push(options),
  });
  const opened = f.press("option-context-turn", tree);
  assert.deepEqual(focused, [], "focus moved before the panel closed");
  const modal = f.h.nodes(opened, node => node.type === "SDK.Modal")[0];
  assert.ok(modal, "the panel did not open");
  modal.props.onOpenChange(false);
  assert.deepEqual(focused, [], "focus moved before the close callback ran");
  t.mock.timers.tick(0);
  assert.deepEqual(focused, [{ preventScroll: true }], "the turn line did not get focus back");
});

test("closing the panel does not focus a turn line that left the card", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = cardFixture(t, { platform: "web" });
  const tree = f.drawAt();
  const focused = [];
  f.one("option-context-turn", tree).props.ref({
    isConnected: false,
    hidden: false,
    getClientRects: () => [{}],
    focus: options => focused.push(options),
  });
  const opened = f.press("option-context-turn", tree);
  f.h.nodes(opened, node => node.type === "SDK.Modal")[0].props.onOpenChange(false);
  t.mock.timers.tick(0);
  assert.deepEqual(focused, [], "focus moved to a detached turn line");
});
