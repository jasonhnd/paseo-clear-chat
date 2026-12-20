const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

function text(node) {
  if (Array.isArray(node)) return node.map(text).join("");
  if (node == null || typeof node === "boolean") return "";
  return typeof node === "object" ? text(node.props?.children) : String(node);
}

const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, { platform = "web", locale = "en", width = 390, source, preferences } = {}) {
  const h = createToolHarness(platform, { width, locale, agents: { a: { status: "idle" } },
    ...(preferences ? { preferences } : {}) });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: source });
  t.after(() => { h.unmount(); h.dispose(); });
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, compact: true } });
  const byId = (id, tree = draw()) => h.nodes(tree, node => node.props.testID === id)[0];
  return { h, s, draw, byId, tokens: h.tokens };
}

function columnWidths({ h, draw, byId }) {
  const body = byId("option-question-content", draw());
  const block = byId("option-table-block", body);
  assert.ok(block, "the GFM table is drawn as a table block");
  const rows = h.nodes(block, node => node.props.style?.flexDirection === "row" && Array.isArray(node.props.children));
  return rows[0].props.children.map(cell => cell.props.style.width);
}

test("renders a three-column GFM table as aligned header and body cells before the options", t => {
  const table = [
    "| Check | State | Notes |",
    "| :--- | :---: | ---: |",
    "| Types | `pending` | all good |",
    "| Lint | pass | fast |",
  ].join("\n");
  const source = ["1) Which check?", table, "A) Types", "B) Lint", "", "Reply with A or B."].join("\n");
  const { h, s, draw, byId, tokens } = fixture(t, { source });
  const tree = draw();
  const body = byId("option-question-content", tree);
  const block = byId("option-table-block", body);
  assert.ok(block, "the GFM table is drawn as a table block");
  assert.equal(block.props.accessibilityLabel, "Table");
  assert.equal(block.props.dataSet?.answerCardBlock, true);
  assert.equal(block.props.style.maxWidth, "100%");
  assert.equal(block.props.style.overflowX, "auto");
  assert.ok(!h.text(block).includes("|"), "cell pipes are not drawn as text");
  assert.ok(!h.text(block).includes("---"), "the delimiter row is not drawn as text");
  assert.ok(h.text(block).includes("Check"));
  assert.ok(h.text(block).includes("Types"));
  assert.ok(h.text(block).includes("all good"));

  const header = name => h.nodes(block, node => node.type === "Text" && text(node) === name)[0];
  assert.equal(header("Check").props.style.fontWeight, "700");
  assert.equal(header("Check").props.style.textAlign, "left");
  assert.equal(header("State").props.style.fontWeight, "700");
  assert.equal(header("State").props.style.textAlign, "center");
  assert.equal(header("Notes").props.style.fontWeight, "700");
  assert.equal(header("Notes").props.style.textAlign, "right");
  const bodyCell = (name, align) => h.nodes(block, node => node.type === "Text"
    && text(node) === name && node.props.style?.fontWeight === "400" && node.props.style?.textAlign === align)[0];
  assert.ok(bodyCell("Types", "left"), "a left column keeps its default left alignment");
  assert.ok(bodyCell("pending", "center"), "a centered column aligns its inline code cell");
  assert.ok(bodyCell("all good", "right"), "a right column aligns its body cells");
  assert.ok(bodyCell("fast", "right"), "every body cell in the column keeps the alignment");

  const rows = h.nodes(block, node => node.props.style?.flexDirection === "row" && Array.isArray(node.props.children));
  assert.equal(rows.length, 3, "one header row and two body rows");
  assert.ok(rows.every(row => row.props.children.length === 3), "every row has three cells");
  const widths = rows.map(row => row.props.children.map(cell => cell.props.style.width));
  assert.deepEqual(widths[1], widths[0], "body columns line up with the header");
  assert.deepEqual(widths[2], widths[0]);
  assert.deepEqual(widths[0], [56, 88, 80],
    "Check, State and Notes are five narrow characters; the backticked pending and all good cells set the longer columns");
  assert.equal(tokens.fs(13), 13);

  assert.ok(byId("option-row-A", body), "the option after the table keeps its button");
  assert.ok(byId("option-row-B", body));
  const parsed = h.load("shared/option-questions.ts").parseOptionQuestions(source);
  assert.deepEqual(s.getOptionSession("a").set, parsed);
  assert.deepEqual(parsed.questions[0].options.map(option => [option.letter, option.text]),
    [["A", "Types"], ["B", "Lint"]]);
});

test("a Chinese table sizes its columns from the characters, not a fixed 8 px", t => {
  const table = [
    "| 配置项 | 保存位置 | 是否必填 |",
    "| --- | --- | --- |",
    "| 数据库 | 数据目录 | 是 |",
  ].join("\n");
  const source = ["1) Which store?", table, "A) 内存", "B) SQLite", "", "Reply with A or B."].join("\n");
  const f = fixture(t, { source });
  const widths = columnWidths(f);
  assert.deepEqual(widths, [56, 68, 68]);
  [3, 4, 4].forEach((characters, column) => {
    assert.ok(widths[column] - 12 >= characters * 13,
      `column ${column} inner width ${widths[column] - 12} fits ${characters} characters at 13 px`);
  });
});

test("a larger text scale widens the columns with the text", t => {
  const table = [
    "| 配置项 | 保存位置 | 是否必填 |",
    "| --- | --- | --- |",
    "| 数据库 | 数据目录 | 是 |",
  ].join("\n");
  const source = ["1) Which store?", table, "A) 内存", "B) SQLite", "", "Reply with A or B."].join("\n");
  const f = fixture(t, { source, preferences: { textScale: 1.3 } });
  assert.equal(f.tokens.fs(13), 17);
  assert.deepEqual(columnWidths(f), [67, 84, 84]);
});

test("a long cell is capped at 220 px and a short one at 56 px", t => {
  const table = [
    "| 名称 | 长句 | 两字 |",
    "| --- | --- | --- |",
    `| 甲 | ${"汉字".repeat(20)} | 一 |`,
  ].join("\n");
  const source = ["1) Which?", table, "A) 甲", "B) 乙", "", "Reply: A"].join("\n");
  const f = fixture(t, { source });
  assert.deepEqual(columnWidths(f), [56, 220, 56]);
});

test("an English table keeps its earlier widths", t => {
  const table = [
    "| Check | State | Notes |",
    "| --- | --- | --- |",
    "| Types | pending | all good |",
  ].join("\n");
  const source = ["1) Which check?", table, "A) Types", "B) Lint", "", "Reply with A or B."].join("\n");
  const f = fixture(t, { source });
  assert.deepEqual(columnWidths(f), [56, 72, 80]);
});

test("the r29 English table keeps every column at least as wide as the old fixed 8 px rule", t => {
  const cells = [["Plan", "Monthly", "Overage"], ["Free", "0", "5"], ["Pro", "12", "2"]];
  const table = [
    `| ${cells[0].join(" | ")} |`,
    "| :--- | :---: | ---: |",
    ...cells.slice(1).map(row => `| ${row.join(" | ")} |`),
  ].join("\n");
  const source = [
    "1) Which plan should the pricing page lead with?",
    "",
    "### Recommendation",
    "",
    "- fast to render",
    "- cheap to host",
    "",
    table,
    "",
    "A) Free plan",
    "B) Pro plan",
    "",
    "Reply with the letter.",
  ].join("\n");
  const f = fixture(t, { source });
  const widths = columnWidths(f);
  assert.deepEqual(widths, [56, 72, 72], "the default widths match the old 8 px rule, so Monthly and Overage still fit one line");
  const oldWidths = cells[0].map((_, column) => {
    const longest = Math.max(...cells.map(row => Array.from(row[column]).length));
    return Math.max(56, Math.min(220, longest * 8 + 16));
  });
  widths.forEach((width, column) => assert.ok(width >= oldWidths[column],
    `column ${column} width ${width} is at least the old ${oldWidths[column]} px`));
});

test("an option line starting with a dash is still recognized and sent as a choice", async t => {
  const source = ["1) Which?", "- A：first", "- B：second", "", "Reply: A"].join("\n");
  const { h, s, draw, byId } = fixture(t, { platform: "ios", source });
  let tree = draw();
  const body = byId("option-question-content", tree);
  const parsed = h.load("shared/option-questions.ts").parseOptionQuestions(source);
  assert.deepEqual(parsed.questions[0].options.map(option => [option.letter, option.text]),
    [["A", "first"], ["B", "second"]]);
  assert.deepEqual(s.getOptionSession("a").set, parsed);
  assert.ok(byId("option-row-A", body));
  assert.ok(byId("option-row-B", body));
  assert.match(h.text(byId("option-row-A", body)), /first/);
  assert.ok(!h.text(body).includes("- A："), "the dash is not drawn as part of the option line");
  assert.equal(h.nodes(body, node => node.type === "Text" && text(node) === "•").length, 0,
    "option lines do not become list items");

  const sent = [];
  s.setOptionSender(async (_agent, answer) => sent.push(answer));
  byId("option-row-A", tree).props.onPress();
  tree = draw();
  byId("option-send", tree).props.onPress();
  await settle();
  assert.deepEqual(sent, ["1A"]);
});

test("does not parse a table or heading inside a fenced code block in the stem", t => {
  const code = ["# not a heading", "| Mode | Default |", "| --- | --- |", "| Safe | Yes |"].join("\n");
  const source = ["1) Which?", "```", code, "```", "A) Run", "B) Wait", "", "Reply: A"].join("\n");
  const { h, s, draw, byId } = fixture(t, { source });
  const tree = draw();
  const body = byId("option-question-content", tree);
  const codeBlock = byId("option-code-block", body);
  assert.ok(codeBlock, "the fence is drawn as a code block");
  assert.ok(h.text(codeBlock).includes("| --- |"));
  assert.ok(h.text(codeBlock).includes("# not a heading"));
  assert.equal(byId("option-table-block", body), undefined, "pipes inside a fence are not a table");
  assert.equal(h.nodes(body, node => node.props.accessibilityRole === "header").length, 0,
    "a hash line inside a fence is not a heading");
  assert.deepEqual(s.getOptionSession("a").set, h.load("shared/option-questions.ts").parseOptionQuestions(source));
  assert.ok(byId("option-row-A", body));
});

test("draws headings and lists in the stem while copying the original markdown unchanged", async t => {
  const source = [
    "1) Which plan?",
    "### Details",
    "- fast",
    "- cheap",
    "| Col | Value |",
    "| --- | --- |",
    "| a | 1 |",
    "A) Yes",
    "B) No",
    "",
    "Reply: A",
  ].join("\n");
  const { h, s, draw, byId, tokens } = fixture(t, { source });
  const tree = draw();
  const body = byId("option-question-content", tree);
  const stem = byId("option-question-stem", body);
  const heading = h.nodes(body, node => node.props.accessibilityRole === "header");
  assert.equal(heading.length, 1);
  assert.equal(text(heading[0]), "Details");
  assert.equal(heading[0].props.style.fontWeight, "700");
  assert.equal(heading[0].props.style.fontSize, tokens.fs(16));
  const markers = h.nodes(body, node => node.type === "Text" && text(node) === "•");
  assert.equal(markers.length, 2);
  for (const marker of markers) {
    assert.equal(marker.props.style.flex, undefined, "a list marker does not stretch with flex");
    assert.equal(marker.props.style.flexGrow, 0);
    assert.equal(marker.props.style.flexShrink, 0);
  }
  const itemText = h.nodes(body, node => node.type === "Text" && text(node) === "fast")[0];
  assert.ok(itemText, "the list item text is drawn");
  assert.equal(itemText.props.style.flex, 1, "the list item text fills the rest of the row");
  assert.equal(itemText.props.style.minWidth, 0);
  assert.equal(heading[0].props.style.flex, undefined, "a heading inside the stem column does not flex");
  assert.equal(heading[0].props.style.marginBottom, undefined, "only the outer stem container carries the bottom margin");
  const stemContainer = h.nodes(body, node => node.props.style?.gap === 4 && node.props.style?.flex === 1
    && node.props.style?.marginBottom === 4)[0];
  assert.ok(stemContainer, "the outer stem container keeps the card's flex and bottom margin");
  assert.ok(!h.text(stem).includes("###"), "the heading marker is not drawn");
  assert.ok(!h.text(stem).includes("- fast"), "the list marker is not drawn");
  const tableBlock = byId("option-table-block", body);
  assert.ok(tableBlock);
  assert.ok(h.text(tableBlock).includes("Value"));
  assert.ok(byId("option-row-A", body));
  assert.deepEqual(s.getOptionSession("a").set, h.load("shared/option-questions.ts").parseOptionQuestions(source));

  byId("option-copy-question", tree).props.onPress();
  await settle();
  assert.equal(h.copies.length, 1);
  assert.ok(h.copies[0].includes("### Details\n- fast\n- cheap"),
    `the copied question keeps its raw heading and list lines: ${JSON.stringify(h.copies[0])}`);
  assert.ok(h.copies[0].includes("| Col | Value |\n| --- | --- |\n| a | 1 |"),
    `the copied question keeps its raw table lines: ${JSON.stringify(h.copies[0])}`);
});

// Component-level: a real card with numbered steps in the stem reaches the same ordered
// list drawing (see "numbered steps in a real card stem draw as an ordered list..." below).
test("the stem markdown component renders ordered list markers, nested depth and heading levels when drawn directly", t => {
  const h = createToolHarness("ios", { width: 390, locale: "en" });
  t.after(() => { h.unmount(); h.dispose(); });
  const { cardTextBlocks } = h.load("shared/card-blocks.ts");
  assert.deepEqual(cardTextBlocks("#hashtag\n*italic*"), [{ kind: "text", text: "#hashtag\n*italic*" }]);
  const Stem = h.load("client/components/card-stem-markdown.tsx").CardStemMarkdown;
  const style = { color: "#eeeeee", fontFamily: "system", fontSize: h.tokens.fs(13) };
  const tree = h.draw({ type: Stem, props: {
    text: ["# Top", "### Sub", "1. first", "2. second", "- bullet", "  - nested", "tail"].join("\n"),
    style, tokens: h.tokens, linkHint: "Open link", selectable: true,
  } });
  const top = h.nodes(tree, node => node.type === "Text" && text(node) === "Top")[0];
  assert.equal(top.props.accessibilityRole, "header");
  assert.equal(top.props.style.fontSize, h.tokens.fs(18));
  assert.equal(top.props.style.fontWeight, "700");
  const sub = h.nodes(tree, node => node.type === "Text" && text(node) === "Sub")[0];
  assert.equal(sub.props.accessibilityRole, "header");
  assert.equal(sub.props.style.fontSize, h.tokens.fs(16));
  assert.equal(h.nodes(tree, node => node.type === "Text" && text(node) === "1.").length, 1);
  assert.equal(h.nodes(tree, node => node.type === "Text" && text(node) === "2.").length, 1);
  assert.equal(h.nodes(tree, node => node.type === "Text" && text(node) === "•").length, 2);
  const rows = h.nodes(tree, node => node.props.style?.flexDirection === "row");
  const nested = rows.find(row => text(row).includes("nested"));
  const topLevel = rows.find(row => text(row).includes("bullet"));
  assert.ok(nested && topLevel);
  assert.equal(topLevel.props.style.marginLeft, 0);
  assert.equal(nested.props.style.marginLeft, 14);
  assert.ok(h.text(tree).includes("first"));
  assert.ok(h.text(tree).includes("second"));
  assert.ok(h.text(tree).includes("tail"));
  assert.ok(!h.text(tree).includes("# Top"));
  assert.ok(!h.text(tree).includes("1. first"));
});

test("a native table scrolls inside its own horizontal viewport without widening the card", t => {
  const table = ["| A | B | C |", "| --- | --- | --- |", "| one | two | three |"].join("\n");
  const source = ["1) Which?", table, "A) Yes", "B) No", "", "Reply: A"].join("\n");
  const { draw, byId } = fixture(t, { platform: "ios", source });
  const body = byId("option-question-content", draw());
  const block = byId("option-table-block", body);
  assert.ok(block);
  assert.equal(block.type, "ScrollView");
  assert.equal(block.props.horizontal, true);
  assert.equal(block.props.nestedScrollEnabled, true);
  assert.equal(block.props.accessibilityLabel, "Table");
  assert.equal(block.props.style.maxWidth, "100%");
  assert.ok(byId("option-row-A", body));
});

test("numbered steps in a real card stem draw as an ordered list and copy the original markdown", async t => {
  const source = [
    "迁移前要先做两步：",
    "1. 停写",
    "2. 切库",
    "用哪套？",
    "A 内存",
    "B 磁盘",
    "",
    "回复 1A 或 1B",
  ].join("\n");
  const { h, s, draw, byId } = fixture(t, { source });
  let tree = draw();
  assert.equal(h.text(byId("option-question-0", tree)), "Q1");
  const body = byId("option-question-content", tree);
  const stem = byId("option-question-stem", body);
  assert.ok(stem, "the stem draws through the stem block");
  assert.equal(h.nodes(stem, node => node.type === "Text" && text(node) === "1.").length, 1);
  assert.equal(h.nodes(stem, node => node.type === "Text" && text(node) === "2.").length, 1);
  assert.ok(h.text(stem).includes("停写"));
  assert.ok(h.text(stem).includes("切库"));
  assert.ok(!h.text(stem).includes("1. 停写"));
  assert.ok(!h.text(stem).includes("2. 切库"));

  byId("option-copy-question", tree).props.onPress();
  await settle();
  assert.equal(h.copies.length, 1);
  assert.ok(h.copies[0].includes("1. 停写\n2. 切库"), JSON.stringify(h.copies[0]));

  const sent = [];
  s.setOptionSender(async (_agent, answer) => sent.push(answer));
  tree = draw();
  byId("option-row-A", tree).props.onPress();
  tree = draw();
  byId("option-send", tree).props.onPress();
  await settle();
  assert.deepEqual(sent, ["1A"]);
});

test("ordered list markers for the ideographic enumeration comma", t => {
  const source = ["1、停写", "2、切库", "用哪套？", "A 内存", "B 磁盘", "", "回复 1A 或 1B"].join("\n");
  const { h, draw, byId } = fixture(t, { source });
  const tree = draw();
  const body = byId("option-question-content", tree);
  const stem = byId("option-question-stem", body);
  assert.equal(h.nodes(stem, node => node.type === "Text" && text(node) === "1.").length, 1);
  assert.equal(h.nodes(stem, node => node.type === "Text" && text(node) === "2.").length, 1);
  assert.ok(h.text(stem).includes("停写"));
  assert.ok(h.text(stem).includes("切库"));
  assert.ok(!h.text(stem).includes("1、"));
  assert.ok(!h.text(stem).includes("2、"));
});

test("a dot without trailing whitespace stays ordinary stem text", t => {
  const h = createToolHarness("web", { width: 390, locale: "en" });
  t.after(() => { h.unmount(); h.dispose(); });
  const { cardTextBlocks } = h.load("shared/card-blocks.ts");
  assert.deepEqual(cardTextBlocks("1.停写\n2.0 倍"), [{ kind: "text", text: "1.停写\n2.0 倍" }]);
  assert.equal(cardTextBlocks("1、停写")[0].kind, "list-item");
});
