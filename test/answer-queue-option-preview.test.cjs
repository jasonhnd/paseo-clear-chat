const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const NOW = Date.UTC(2026, 0, 4, 12);
const ASKED = NOW - 600_000;
const entry = (type, text, at) => ({ timestamp: new Date(at).toISOString(), item: { type, text } });
const page = (id, text, at = ASKED) => ({
  agentId: id,
  agent: { id, status: "idle", lastUserMessageAt: null },
  entries: [entry("assistant_message", text, at)],
});
const row = (agentId, replyText, extra = {}) => ({
  agentId,
  title: agentId,
  askedAt: ASKED,
  questionCount: 1,
  firstQuestionTitle: "Which plan?",
  ...(replyText === undefined ? {} : { replyText }),
  ...extra,
});
const turn = () => new Promise(setImmediate);

const plan = "1) Which plan?\nA. Alpha\nB. Beta\n\nReply with a letter.";
const control = "1) Control?\nA. Yes\nB. No\n\nReply with a letter.";

function fixture(t, rows, pages, options = {}) {
  const state = { rows, pages };
  const h = createToolHarness("web", {
    locale: "en",
    width: options.width ?? 1280,
    height: 900,
    paseo: {
      agents: {
        ref(ref) {
          const id = ref.id;
          return {
            id,
            timeline: { refetch: async () => state.pages.get(id) ?? null },
            subscribe: () => () => {},
            current: () => null,
          };
        },
      },
    },
    historyRpc: {
      async unanswered() {
        return {
          rows: state.rows,
          unchecked: [],
          checkedConversations: state.rows.map(item => item.agentId),
          listedConversations: state.rows.map(item => item.agentId),
          directoryPartial: false,
        };
      },
    },
    preferences: { sendHold: false, textScale: 1 },
  });
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  t.after(() => { h.unmount(); h.dispose(); });
  const props = {
    theme: { colors: {} },
    layout: { compact: false, platform: "web" },
    host: { id: "host" },
    params: {},
    navigation: {},
  };
  const draw = () => h.draw({ type: Screen, props });
  const rowsOf = (root = draw()) => h.nodes(root, node => node.props.testID === "answer-queue-row");
  const rowById = (agentId, root = draw()) => rowsOf(root).find(node => node.props.accessibilityLabel.startsWith(agentId));
  const lines = node => h.text(node).split("\n");
  const detailNode = node => h.nodes(node, child => child.props.testID === "answer-queue-row-detail")[0];
  async function settle() {
    for (let i = 0; i < 5; i++) {
      draw();
      await turn();
    }
    return draw();
  }
  return { h, state, draw, rowsOf, rowById, lines, detailNode, settle };
}

// The oldest row is opened as the card, so give it a page whose reply the card can bind.
const baseRows = extra => [
  row("a-control"),
  row("b-valid", plan, extra),
];
const basePages = () => new Map([["a-control", page("a-control", control)]]);

test("a row previews up to three of the first question's options as plain text", async t => {
  const reply = "1) Which rollout?\nA. Full\nB. 10%\nC. 1%\nD. None\n\nReply with a letter.";
  const q = fixture(t, [row("a-control"), row("b-valid", reply)], basePages());
  await q.settle();
  const lines = q.lines(q.rowById("b-valid"));
  assert.equal(lines[2], "Which plan? · A Full · B 10% · C 1%");
  assert.equal(lines[2].split("A ").length - 1, 1, "the letter appears once");
  assert.ok(!lines[2].includes("D None"), "a fourth option is not shown");
});

test("a row without replyText, without parsed options, or with one option keeps its old line", async t => {
  const q = fixture(t, [
    row("a-control"),
    row("b-valid", plan),
    row("c-empty"),
    row("d-null", "No lettered options here."),
    row("e-one", "1) Which plan?\nA. Only one"),
  ], basePages());
  await q.settle();
  const summary = q.lines(q.rowById("b-valid"))[1];
  assert.match(summary, /^1 question · /);
  for (const agentId of ["c-empty", "d-null", "e-one"]) {
    const lines = q.lines(q.rowById(agentId));
    assert.equal(lines[2], "Which plan?", `${agentId} keeps the detail line alone`);
    assert.equal(lines[1], summary, `${agentId} keeps the same summary`);
    assert.equal(lines.length, 3, `${agentId} adds no third line`);
  }
});

test("a two-question card previews only the first question's options", async t => {
  const reply = "1) Which plan?\nA. Alpha\nB. Beta\n\n2) Which day?\nA. Gamma\nB. Delta\n\nReply with a letter.";
  const q = fixture(t, [row("a-control"), row("b-valid", reply)], basePages());
  await q.settle();
  const detail = q.lines(q.rowById("b-valid"))[2];
  assert.equal(detail, "Which plan? · A Alpha · B Beta");
  assert.ok(!detail.includes("Gamma") && !detail.includes("Delta"), "the second question's options never join");
});

test("each preview matches previewQuestionOptions, cut to four words or 28 units with an ellipsis", async t => {
  const long = "x".repeat(40);
  const reply = `1) Which plan?\nA. one two three four five six\nB. ${long}\nC. short\n\nReply with a letter.`;
  const modules = createTsModules();
  const { parseOptionQuestions } = modules.load("shared/option-questions.ts");
  const { previewQuestionOptions } = modules.load("shared/question-notifications.ts");
  const parsed = parseOptionQuestions(reply).questions[0];
  const previews = previewQuestionOptions(parsed.options);
  const expected = previews.map(({ letter, text }) => `${letter} ${text}`).join(" · ");
  assert.equal(previews[0].text, "one two three four…");
  assert.equal(previews[1].text, `${"x".repeat(27)}…`);
  assert.ok(previews.every(({ text }) => text.length <= 28));

  const q = fixture(t, [row("a-control"), row("b-valid", reply)], basePages());
  await q.settle();
  assert.equal(q.lines(q.rowById("b-valid"))[2], `Which plan? · ${expected}`);
});

test("bold and backtick markers in an option stay characters, not Markdown nodes", async t => {
  const reply = "1) Which plan?\nA. **Full** plan\nB. `inline` code\n\nReply with a letter.";
  const q = fixture(t, [row("a-control"), row("b-valid", reply)], basePages());
  await q.settle();
  const node = q.detailNode(q.rowById("b-valid"));
  assert.equal(typeof node.props.children, "string", "the preview is one plain-text child");
  assert.ok(node.props.children.includes("A **Full** plan"), "the bold markers are characters");
  assert.ok(node.props.children.includes("B `inline` code"), "the backticks are characters");
  assert.equal(q.h.nodes(node, child => child !== node && child.type === "Text").length, 0);
});

test("the preview shares the detail line's single line and follows it", async t => {
  const q = fixture(t, [row("a-control"), row("b-valid", plan)], basePages());
  await q.settle();
  const node = q.detailNode(q.rowById("b-valid"));
  assert.equal(node.props.numberOfLines, 1);
  assert.ok(node.props.children.indexOf("Which plan?") < node.props.children.indexOf("A Alpha"),
    "the question title comes before the preview, so narrowing the window cuts the preview first");
  const lines = q.lines(q.rowById("b-valid"));
  assert.equal(lines[0], "b-valid");
  assert.match(lines[1], /^1 question · /, "the title and the wait time stay on the first line");
  assert.equal(lines.length, 3, "the row keeps its two existing lines");
});

// This renderer has no text layout or ellipsis: it can pin the row's structure and
// single-line texts, not what a 390-wide window cuts first. The narrow-window order
// (title and wait time stay, the preview is lost first) stays a real-page check.
test("the row keeps its two-line structure with every text on one line", async t => {
  const q = fixture(t, baseRows(), basePages());
  await q.settle();
  const row = q.rowById("b-valid");
  const lines = q.lines(row);
  assert.equal(lines[0], "b-valid", "the title keeps its own line");
  assert.match(lines[1], /^1 question · /, "the wait time shares the title line");
  assert.equal(lines[2], "Which plan? · A Alpha · B Beta");
  const nodes = q.h.nodes(row, node => node.type === "Text");
  assert.deepEqual(nodes.map(node => node.props.numberOfLines), [1, 1, 1], "each text stays on one line");
  assert.equal(row.props.children.length, 2, "the row keeps the first line and the detail line");
});

test("a row with no detail line gives the preview the second line alone", async t => {
  const q = fixture(t, [row("a-control"), row("b-valid", plan, { firstQuestionTitle: "" })], basePages());
  await q.settle();
  const lines = q.lines(q.rowById("b-valid"));
  assert.equal(lines[2], "A Alpha · B Beta");
  assert.equal(lines.length, 3);
});

test("a changed replyText replaces the preview instead of reusing the old row key", async t => {
  const q = fixture(t, baseRows(), basePages());
  await q.settle();
  assert.equal(q.lines(q.rowById("b-valid"))[2], "Which plan? · A Alpha · B Beta");
  const replacement = "1) Which plan?\nA. Gamma\nB. Delta\n\nReply with a letter.";
  q.state.rows = [row("a-control"), row("b-valid", replacement)];
  q.h.nodes(q.draw(), node => node.props.testID === "answer-queue-refresh")[0].props.onPress();
  await q.settle();
  const detail = q.lines(q.rowById("b-valid"))[2];
  assert.equal(detail, "Which plan? · A Gamma · B Delta");
  assert.ok(!detail.includes("Alpha"), "the old preview is gone");
});

test("a redraw reads the cached preview and does not parse the same reply again", async t => {
  const q = fixture(t, baseRows(), basePages());
  await q.settle();
  assert.equal(q.lines(q.rowById("b-valid"))[2], "Which plan? · A Alpha · B Beta");
  const questions = q.h.load("shared/option-questions.ts");
  const original = questions.parseOptionQuestions;
  const parsed = [];
  questions.parseOptionQuestions = (text, ...rest) => {
    parsed.push(text);
    return original(text, ...rest);
  };
  t.after(() => { questions.parseOptionQuestions = original; });
  q.draw();
  q.draw();
  q.draw();
  assert.deepEqual(parsed.filter(text => text === plan), [], "drawing reads the cache");
  const replacement = "1) Which plan?\nA. Gamma\nB. Delta\n\nReply with a letter.";
  q.state.rows = [row("a-control"), row("b-valid", replacement)];
  q.h.nodes(q.draw(), node => node.props.testID === "answer-queue-refresh")[0].props.onPress();
  await q.settle();
  const parsedAfterRefresh = parsed.filter(text => text === replacement).length;
  assert.ok(parsedAfterRefresh >= 1, "a changed reply takes a new key and is parsed on the refresh");
  q.draw();
  q.draw();
  assert.equal(parsed.filter(text => text === replacement).length, parsedAfterRefresh,
    "a redraw reads the caches instead of parsing the same reply again");
});

test("the adapter returns the notification's shape and nothing for unreadable replies", () => {
  const modules = createTsModules();
  const { optionPreviewText } = modules.load("shared/option-preview.ts");
  assert.equal(optionPreviewText(plan), "A Alpha · B Beta");
  assert.equal(optionPreviewText(undefined), null);
  assert.equal(optionPreviewText(null), null);
  assert.equal(optionPreviewText(""), null);
  assert.equal(optionPreviewText("Just a reply."), null);
  assert.equal(optionPreviewText("1) Which plan?\nA. Only one\n\nReply with a letter."), null);
});

test("the row adapter and previewQuestionOptions agree on the same input", () => {
  const modules = createTsModules();
  const { optionPreviewText } = modules.load("shared/option-preview.ts");
  const { parseOptionQuestions } = modules.load("shared/option-questions.ts");
  const { previewQuestionOptions } = modules.load("shared/question-notifications.ts");
  const replies = [
    plan,
    "1) Which rollout?\nA. Full\nB. 10%\nC. 1%\nD. None\n\nReply with a letter.",
    "1) Which plan?\nA. **Full** plan\nB. `code`\nC. short\n\nReply with a letter.",
    "1) Which plan?\nA. one two three four five six\nB. " + "y".repeat(40) + "\n\nReply with a letter.",
  ];
  for (const reply of replies) {
    const previews = previewQuestionOptions(parseOptionQuestions(reply).questions[0].options);
    assert.equal(optionPreviewText(reply), previews.map(({ letter, text }) => `${letter} ${text}`).join(" · "));
  }
});

test("the cache drops entries when the list refresh no longer carries their keys", () => {
  const modules = createTsModules();
  const { cachedOptionPreviewText, retainOptionPreviewKeys, clearOptionPreviewCache } = modules.load("shared/option-preview.ts");
  clearOptionPreviewCache();
  const key = JSON.stringify(["b-valid", ASKED, plan]);
  assert.equal(cachedOptionPreviewText(key, plan), "A Alpha · B Beta");
  assert.equal(cachedOptionPreviewText(key, "1) Which plan?\nA. Gamma\nB. Delta\n\nReply with a letter."), "A Alpha · B Beta",
    "a redraw reads the stored value instead of parsing again");
  retainOptionPreviewKeys([]);
  assert.equal(cachedOptionPreviewText(key, "1) Which plan?\nA. Gamma\nB. Delta\n\nReply with a letter."), "A Gamma · B Delta",
    "a dropped key parses the current reply");
});
