const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const url = "https://example.com/docs/guide(v2)";
const reply = [
  "1) Which **release**?",
  `Use *the stable build* and read [the guide](${url}).`,
  "A. No change",
  "**B**. Choose **stable**",
  "  Set `_FLAG=on` and see [the notes](https://example.com/notes).",
  "",
  "   ```sh",
  "   echo '*stars*'",
  "   A Not an option",
  "   ```",
  "",
  "Recommended: B",
  "",
  "2) Confirm **today**",
  "A. Yes",
  "B. No",
  "",
  "Reply with one letter per question.",
].join("\n");

function text(node) {
  if (Array.isArray(node)) return node.map(text).join("");
  if (node == null || typeof node === "boolean") return "";
  return typeof node === "object" ? text(node.props?.children) : String(node);
}

function fixture(t, { platform = "ios", locale = "en", source = reply, surface = "popover", textScale } = {}) {
  const h = createToolHarness(platform, { width: 390, locale, themeTokens: textScale !== undefined, agents: { a: { status: "idle" } } });
  const tokens = textScale === undefined ? h.tokens : h.load("client/components/theme-tokens.ts").buildThemeTokens({
    surface0: "#171717", foreground: "#eeeeee", foregroundMuted: "#bbbbbb", accent: "#5896ee", accentForeground: "#0a0a0a", statusDanger: "#dd5555",
  }, { textScale });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: source });
  t.after(() => { h.unmount(); h.dispose(); });
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens, surface, compact: true } });
  const byId = (id, tree = draw()) => h.nodes(tree, node => node.props.testID === id)[0];
  const links = tree => h.nodes(tree, node => node.props.accessibilityRole === "link");
  return { h, s, draw, byId, links, tokens };
}

function bubblePress(link, parent) {
  const event = {
    stopped: false, prevented: false,
    stopPropagation() { this.stopped = true; },
    preventDefault() { this.prevented = true; },
  };
  link.props.onPress(event);
  if (!event.stopped) parent?.props.onPress(event);
  assert.equal(event.stopped, true);
  assert.equal(event.prevented, true);
}

test("renders inline styles and an option fence without changing recognition or answer text", async t => {
  const { h, s, draw, byId, links } = fixture(t);
  const tree = draw();
  const body = byId("option-question-content", tree);
  const row = byId("option-row-B", tree);
  assert.match(text(body), /Which release\?\nUse the stable build and read the guide\./);
  assert.match(text(row), /Choose stableSet _FLAG=on and see the notes\./);
  assert.doesNotMatch(text(body), /\*\*|`|\]\(|https:\/\//);
  assert.equal(h.nodes(body, node => node.props.style?.fontWeight === "700" && text(node) === "release").length, 1);
  assert.equal(h.nodes(body, node => node.props.style?.fontStyle === "italic" && text(node) === "the stable build").length, 1);
  const code = h.nodes(row, node => node.props.style?.fontFamily === h.tokens.fontMono && node.props.selectable);
  assert.equal(code.filter(node => text(node) === "_FLAG=on").length, 1);
  const fence = byId("option-code-block", body);
  assert.equal(text(fence), "echo '*stars*'\nA Not an option");
  assert.equal(fence.props.horizontal, true);
  assert.doesNotMatch(text(row), /echo|Not an option/);
  assert.ok(text(body).indexOf("echo '*stars*'") > text(body).indexOf("Recommended"));
  assert.equal(row.props.accessibilityLabel, "B: Choose stable\nSet _FLAG=on and see the notes.\necho '*stars*'\nA Not an option");
  assert.match(text(row), /Recommended/);

  const parsed = h.load("shared/option-questions.ts").parseOptionQuestions(reply);
  assert.deepEqual(s.getOptionSession("a").set, parsed);
  assert.deepEqual(parsed.questions[0].options.map(o => o.letter), ["A", "B"]);
  assert.doesNotMatch(parsed.questions[0].options[1].text, /echo/);
  bubblePress(links(body).find(node => text(node) === "the guide"));
  assert.deepEqual(h.links, [url]);
  row.props.onPress();
  // A pointer choice stays on the question; Next question moves on.
  assert.match(text(byId("option-question-content")), /Which release\?/);
  byId("option-next-question").props.onPress();
  assert.match(text(byId("option-question-content")), /Confirm today/);
  byId("option-row-A").props.onPress();
  assert.match(text(byId("option-send")), /Send 1B 2A/);
  const sent = [];
  s.setOptionSender(async (_agent, answer) => sent.push(answer));
  byId("option-send").props.onPress();
  await new Promise(setImmediate);
  assert.deepEqual(sent, ["1B 2A"]);
});

test("closed stem fences render between prose without changing the recognized question or buttons", t => {
  const heading = "1) Which implementation?";
  const tail = ["Keep current behavior.", "A) Current", "B) Proposed", "", "Reply with A or B."];
  const code = ["- oldCall()", "+ newCall()", "A) Not an option", "C) Not an option either", "Select all that apply.", "  indented"];
  const source = [heading, "", "  ```diff", ...code.map(line => `  ${line}`), "  ```", "", ...tail].join("\r\n");
  const { h, s, byId, tokens } = fixture(t, { platform: "web", source, textScale: 1.3 });
  const body = byId("option-question-content");
  const block = byId("option-code-block", body);
  assert.equal(text(block), code.join("\n"));
  assert.match(text(body), /Which implementation\?[\s\S]*- oldCall\(\)[\s\S]*Keep current behavior\.[\s\S]*Current/);
  assert.equal(block.props.style.backgroundColor, tokens.surfaceCode);
  const codeText = block.props.children;
  assert.equal(codeText.props.style.fontFamily, tokens.fontMono);
  assert.equal(codeText.props.style.fontWeight, "400");
  assert.equal(codeText.props.style.fontSize, tokens.fs(13));
  assert.equal(codeText.props.style.lineHeight, tokens.fs(18));
  assert.equal(h.nodes(body, node => node.props.style?.fontWeight === "700" && text(node).includes("oldCall")).length, 0);
  const minus = h.nodes(block, node => node.type === "Text" && text(node) === code[0])[0];
  const plus = h.nodes(block, node => node.type === "Text" && text(node) === code[1])[0];
  assert.deepEqual(minus.props.style, { color: tokens.syntax.diffRemoveMarker, backgroundColor: tokens.syntax.diffRemoveBg });
  assert.deepEqual(plus.props.style, { color: tokens.syntax.diffAddMarker, backgroundColor: tokens.syntax.diffAddBg });

  const { parseOptionQuestions } = h.load("shared/option-questions.ts");
  const set = s.getOptionSession("a").set;
  assert.deepEqual(set, parseOptionQuestions([heading, "", "", ...tail].join("\n")));
  assert.deepEqual(set.questions[0].options.map(o => o.letter), ["A", "B"]);
  assert.equal(h.nodes(body, node => node.props.testID === "option-row-A").length, 1);
  assert.equal(h.nodes(body, node => node.props.accessibilityLabel === "A: Current").length, 1);
  const other = h.nodes(body, node => node.props.testID === "option-row-C");
  assert.deepEqual(other.map(text), ["COtherWrite your own answer"]);
});

test("an unclosed fence containing apparent options and a reply hint still produces no card", t => {
  const source = ["1) Which implementation?", "```diff", "+ newCall()", "A) Current", "B) Proposed", "Reply with A or B."].join("\n");
  const { h, s, byId } = fixture(t, { source });
  assert.equal(h.load("shared/option-questions.ts").parseOptionQuestions(source), null);
  assert.equal(s.getOptionSession("a"), null);
  assert.equal(byId("option-card"), undefined);
});

test("a long option diff scrolls on both axes without wrapping or taking over the option row", t => {
  const code = ["- previous", `+${"unbroken".repeat(100)}`, ...Array.from({ length: 8 }, (_, i) => `  context ${i}`)].join("\n");
  const source = ["1) Which implementation?", "A) Proposed", "```diff", code, "```", "B) Current", "", "Reply with A or B."].join("\n");
  const { s, byId, tokens } = fixture(t, { platform: "web", locale: "ja", source, textScale: 1.15 });
  const row = byId("option-row-A");
  const block = byId("option-code-block");
  const codeText = block.props.children;
  assert.equal(text(row), "AProposed");
  assert.equal(row.props.accessibilityLabel, `A：Proposed\n${code}`);
  assert.equal(s.getOptionSession("a").set.questions[0].options[0].text, "Proposed");
  assert.equal(text(block), code);
  assert.equal(block.props.accessibilityLabel, "コードブロック");
  assert.equal(block.props.tabIndex, 0);
  assert.equal(block.props.style.maxWidth, "100%");
  assert.equal(block.props.style.overflowX, "auto");
  assert.equal(block.props.style.overflowY, "auto");
  assert.equal(block.props.style.maxHeight, 8 * tokens.fs(18) + 2 * codeText.props.style.padding);
  assert.equal(codeText.props.style.whiteSpace, "pre");
  assert.equal(codeText.props.style.overflowWrap, "normal");
  assert.equal(codeText.props.selectable, true);
  byId("option-card").props.onKeyDown({
    key: "b", nativeEvent: {},
    target: { closest: selector => selector === "[data-answer-card-block]" ? { hasAttribute: name => name === "data-answer-card-block" } : null },
    preventDefault() { assert.fail("The card intercepted a key in the code block"); },
    stopPropagation() { assert.fail("The card intercepted a key in the code block"); },
  });
  assert.deepEqual(s.getOptionSession("a").choices, {});
});

test("a tall native fence has a vertical viewport around its horizontal scroll view", t => {
  const code = Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n");
  const source = ["Pick?", "~~~", code, "~~~", "A) Yes", "B) No", "", "Reply: A"].join("\n");
  const { h, byId, tokens } = fixture(t, { platform: "android", locale: "zh-CN", source, textScale: 1 });
  const block = byId("option-code-block");
  assert.equal(block.type, "ScrollView");
  assert.notEqual(block.props.horizontal, true);
  assert.equal(block.props.nestedScrollEnabled, true);
  const inner = h.nodes(block, node => node.type === "ScrollView" && node.props.horizontal)[0];
  assert.equal(inner.props.nestedScrollEnabled, true);
  assert.equal(block.props.style.maxHeight, 8 * tokens.fs(18) + 2 * inner.props.contentContainerStyle.padding);
  assert.equal(text(inner), code);
  assert.equal(inner.props.children.props.accessibilityLabel, `代码块\n${code}`);
});

test("a GFM stem table renders as a grid while bare pipe rows stay a literal monospace block", t => {
  const table = ["| Check | State |", "| --- | --- |", "| **Types** | `pending` |"].join("\n");
  const bare = "Name | Status\n`lint | types` | Passed";
  const source = ["1) Which check?", table, "", "| Single | row |", "> A skipped quote", "| Also | single |", "", bare,
    "A) Types", "| Still | option text |", "| Still | option text |", "B) Lint", "", "Reply with A or B."].join("\n");
  const { h, s, byId, tokens } = fixture(t, { platform: "web", source, textScale: 1 });
  const body = byId("option-question-content");
  const blocks = h.nodes(body, node => node.props.testID === "option-table-block");
  assert.equal(blocks.length, 2);
  const [grid, literal] = blocks;
  assert.equal(grid.props.accessibilityLabel, "Table");
  assert.equal(grid.props.style.overflowX, "auto");
  assert.doesNotMatch(text(grid), /\|/);
  assert.ok(text(grid).includes("Check"));
  assert.ok(text(grid).includes("Types"));
  const header = h.nodes(grid, node => node.type === "Text" && text(node) === "Check")[0];
  assert.equal(header.props.style.fontWeight, "700");
  const stateHeader = h.nodes(grid, node => node.type === "Text" && text(node) === "State")[0];
  assert.equal(stateHeader.props.style.fontWeight, "700");
  assert.ok(text(grid).includes("pending"));
  assert.equal(literal.props.accessibilityLabel, "Table");
  assert.equal(literal.props.style.overflowX, "auto");
  assert.equal(text(literal), bare);
  assert.equal(literal.props.children.props.style.fontFamily, tokens.fontMono);
  assert.equal(literal.props.children.props.style.fontWeight, "400");
  const bold = h.nodes(body, node => node.props.style?.fontWeight === "700").map(text);
  assert.ok(bold.some(value => value.includes("| Single | row |\n| Also | single |")));
  assert.ok(bold.every(value => !value.includes("| Check | State |")));
  assert.match(text(byId("option-row-A", body)), /Still \| option text/);
  assert.deepEqual(s.getOptionSession("a").set, h.load("shared/option-questions.ts").parseOptionQuestions(source));
});

test("an option link opens without choosing and an ordinary press still chooses", t => {
  const { h, s, byId, links } = fixture(t, { locale: "zh-CN" });
  const row = byId("option-row-B");
  const link = links(row)[0];
  assert.equal(text(link), "the notes");
  assert.equal(link.props.style.textDecorationLine, "underline");
  assert.equal(link.props.accessibilityHint, "打开外部链接");
  assert.match(row.props.accessibilityLabel, /^B：Choose stable\n/);
  bubblePress(link, row);
  assert.deepEqual(h.links, ["https://example.com/notes"]);
  assert.deepEqual(s.getOptionSession("a").choices, {});
  assert.equal(s.getOptionSession("a").activeQuestion, 0);
  row.props.onPress();
  assert.equal(s.getOptionSession("a").choices[0], "B");
});

test("unsupported destinations, images, HTML, and unmatched markers do not become interactive", t => {
  const source = [
    "1) Pick?",
    "A. [script](javascript:alert(1)) [relative](/guide) ![preview](https://example.com/photo.png)",
    "   <b>literal HTML</b> and *an unmatched marker",
    "B. __Bold__ and _italic_ and snake_case",
    "",
    "Reply: A",
  ].join("\n");
  const { h, byId, links } = fixture(t, { source });
  assert.deepEqual(links(byId("option-question-content")), []);
  assert.deepEqual(h.links, []);
  assert.match(text(byId("option-row-A")), /script relative !\[preview\]\(https:\/\/example\.com\/photo\.png\)/);
  assert.match(text(byId("option-row-A")), /<b>literal HTML<\/b> and \*an unmatched marker/);
  assert.equal(h.nodes(byId("option-row-A"), node => node.type === "Image").length, 0);
  assert.equal(byId("option-row-B").props.accessibilityLabel, "B: Bold and italic and snake_case");
});

test("a 390-wide popover constrains long selectable code to wrapping inline text", t => {
  const command = "x".repeat(600);
  const source = `1) Run \`${command}\`?\nA. Use \`${command}\`\nB. Skip\n\nRecommended: A`;
  const { h, byId } = fixture(t, { platform: "web", source });
  const row = byId("option-row-A");
  const column = h.nodes(row, node => node.props.dataSet?.optionText)[0];
  const label = column.props.children[0];
  const code = h.nodes(label, node => text(node) === command)[0];
  assert.equal(h.dimensions.width, 390);
  assert.equal(h.nodes(byId("option-card"), node => node.type === "ScrollView" && node.props.horizontal === true).length, 0);
  assert.equal(column.props.style.flex, 1);
  assert.equal(column.props.style.minWidth, 0);
  assert.equal(label.props.style.overflowWrap, "anywhere");
  assert.equal(label.props.style.whiteSpace, "pre-wrap");
  assert.equal(label.props.selectable, true);
  assert.equal(code.props.selectable, true);
  assert.equal(code.props.dataSet.pmono, true);
  assert.equal(text(code), command, "wrapping does not insert break characters into copied code");
  const question = h.nodes(byId("option-question-content"), node => text(node) === `Run ${command}?`)[0];
  assert.equal(question.props.style.minWidth, 0);
  assert.equal(question.props.style.overflowWrap, "anywhere");
});

test("web link keyboard activation and even a bubbled row event do not select", t => {
  const { s, byId, links } = fixture(t, { platform: "web", locale: "ja" });
  const row = byId("option-row-B");
  const link = links(row)[0];
  assert.equal(link.props.tabIndex, 0);
  assert.equal(link.props.accessibilityHint, "外部リンクを開きます");
  const opened = [];
  const desktop = Object.getOwnPropertyDescriptor(globalThis, "paseoDesktop");
  Object.defineProperty(globalThis, "paseoDesktop", { configurable: true, value: { opener: { openUrl: value => opened.push(value) } } });
  t.after(() => desktop ? Object.defineProperty(globalThis, "paseoDesktop", desktop) : delete globalThis.paseoDesktop);
  const target = { closest: selector => selector === '[role="link"]' ? { getAttribute: () => "link" } : null };
  const event = { target, nativeEvent: {}, stopPropagation() {}, preventDefault() {} };
  link.props.onKeyDown({ ...event, key: "Enter" });
  row.props.onPress(event);
  byId("option-card").props.onKeyDown({ ...event, key: "b" });
  assert.deepEqual(opened, ["https://example.com/notes"]);
  assert.deepEqual(s.getOptionSession("a").choices, {});

  const selection = Object.getOwnPropertyDescriptor(globalThis, "getSelection");
  Object.defineProperty(globalThis, "getSelection", { configurable: true, value: () => ({ isCollapsed: false, anchorNode: {} }) });
  t.after(() => selection ? Object.defineProperty(globalThis, "getSelection", selection) : delete globalThis.getSelection);
  row.props.onPress({ target: { closest: selector => selector === "[data-option-text]" ? { contains: () => true } : null } });
  assert.deepEqual(s.getOptionSession("a").choices, {}, "selecting code to copy does not choose a letter");
  row.props.onPress({ target: { closest: () => null } });
  assert.equal(s.getOptionSession("a").choices[0], "B");
});
