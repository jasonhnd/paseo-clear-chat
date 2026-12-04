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

function fixture(t, { platform = "ios", locale = "en", source = reply, surface = "popover" } = {}) {
  const h = createToolHarness(platform, { width: 390, locale, agents: { a: { status: "idle" } } });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: source });
  t.after(() => { h.unmount(); h.dispose(); });
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, surface, compact: true } });
  const byId = (id, tree = draw()) => h.nodes(tree, node => node.props.testID === id)[0];
  const links = tree => h.nodes(tree, node => node.props.accessibilityRole === "link");
  return { h, s, draw, byId, links };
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
  assert.equal(code.filter(node => text(node) === "echo '*stars*'\nA Not an option").length, 1);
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
