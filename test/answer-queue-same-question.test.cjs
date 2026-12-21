const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

// Two queue rows ask the same question when their first question reads the same after
// Markdown, spacing and case are folded, and every option letter and option text is
// equal. The queue only points this out: the current card names the other conversations,
// every matching row carries a small mark counting those other conversations, and picking
// a name switches to that row. No answer is copied, no row is reordered and nothing is
// sent.

const NOW = Date.now();
const FIRST = NOW - 900_000;
const SECOND = NOW - 600_000;
const THIRD = NOW - 300_000;
const FOURTH = NOW - 120_000;
const FIFTH = NOW - 60_000;
const SIXTH = NOW - 30_000;

const QUESTION = "1) Which plan?\nA. Alpha\nB. Beta\n\nReply with a letter.";
const REWORDED = "1) Should we ship the plan?\nA. Alpha\nB. Beta\n\nReply with a letter.";
const ONE_CHAR = "1) Which plan?\nA. Alpha!\nB. Beta\n\nReply with a letter.";
const ONE_OPTION = "1) Which plan?\nA. Only one\n\nReply with a letter.";
const SWAPPED_OPTIONS = "1) Which plan?\nA. Beta\nB. Alpha\n\nReply with a letter.";
// The parser keeps an option block with no question line above it as a question with an
// empty body; the sentence below the options lands in `after`, which identity ignores.
const OPTIONS_FIRST = "A. Yes\nB. No\n\nDeploy now? Reply with a letter.";
const OPTIONS_FIRST_OTHER = "A. Yes\nB. No\n\nRoll back? Reply with a letter.";
const IMAGE_A = "1) ![shot](a.png)\nA. Yes\nB. No\n\nReply with a letter.";
const IMAGE_B = "1) ![shot](b.png)\nA. Yes\nB. No\n\nReply with a letter.";
const LINK_A = "1) [docs](https://example.com/a)\nA. Yes\nB. No\n\nReply with a letter.";
const LINK_B = "1) [docs](https://example.com/b)\nA. Yes\nB. No\n\nReply with a letter.";
const URL_A = "1) https://example.com/a\nA. Yes\nB. No\n\nReply with a letter.";
// Round-21 review repro: the link destination may contain backticks. The card's tokenizer
// matches the whole link at `[`, so only the label is drawn; the ticks inside the hidden
// destination are not code.
const HIDDEN_TICK_A = "1) [docs](https://example.com/`v1`)\nA. Yes\nB. No\n\nReply with a letter.";
const HIDDEN_TICK_B = "1) [docs](https://example.com/`v2`)\nA. Yes\nB. No\n\nReply with a letter.";
// The approved base folded a simple image in prose to its label, even though the card draws
// the image syntax literally. Only the image destination may differ.
const IMAGE_PROSE_A = "1) Which shot? ![shot](a.png)\nA. Yes\nB. No\n\nReply with a letter.";
const IMAGE_PROSE_B = "1) Which shot? ![shot](b.png)\nA. Yes\nB. No\n\nReply with a letter.";
const TWO_QUESTIONS = "1) Which plan?\nA. Alpha\nB. Beta\n\n2) Which day?\nA. Today\nB. Tomorrow\n\nReply with 1A 2B.";
const TWO_QUESTIONS_OTHER_SECOND = "1) Which plan?\nA. Alpha\nB. Beta\n\n2) Which database?\nA. Postgres\nB. SQLite\n\nReply with 1A 2B.";
const questionCard = (stem, options = ["Alpha", "Beta"]) =>
  `1) ${stem}\nA. ${options[0]}\nB. ${options[1]}\n\nReply with a letter.`;

// Round-19 review repro: the first question and every option label read the same, while
// the fenced command under option A differs. The card renders that block as part of
// option A, so the two replies ask different questions even though the recognised option
// text stops at `Run this:`.
const FENCE_CI = "1) Which command?\nA. Run this:\n```bash\nnpm ci\n```\nB. Wait\n\nReply with a letter.";
const FENCE_INSTALL = "1) Which command?\nA. Run this:\n```bash\nnpm install\n```\nB. Wait\n\nReply with a letter.";
const FENCE_CI_SH = "1) Which command?\nA. Run this:\n```sh\nnpm ci\n```\nB. Wait\n\nReply with a letter.";
const FENCE_CI_INDENTED = "1) Which command?\nA. Run this:\n   ```bash\n   npm ci\n   ```\nB. Wait\n\nReply with a letter.";
const FENCE_CI_UPPER = "1) Which command?\nA. Run this:\n```bash\nNPM CI\n```\nB. Wait\n\nReply with a letter.";
const FENCE_CI_TWO_SPACES = "1) Which command?\nA. Run this:\n```bash\nnpm  ci\n```\nB. Wait\n\nReply with a letter.";
const FENCE_CI_TWO_LINES = "1) Which command?\nA. Run this:\n```bash\nnpm ci\nnpm test\n```\nB. Wait\n\nReply with a letter.";
const STEM_FENCE_CI = "1) Which command?\n```bash\nnpm ci\n```\nA. Run it\nB. Wait\n\nReply with a letter.";
const STEM_FENCE_INSTALL = "1) Which command?\n```bash\nnpm install\n```\nA. Run it\nB. Wait\n\nReply with a letter.";
const LAST_FENCE_CI = "1) Which command?\nA. Run this:\nB. Then wait:\n```bash\nnpm ci\n```\n\nReply with a letter.";
const LAST_FENCE_INSTALL = "1) Which command?\nA. Run this:\nB. Then wait:\n```bash\nnpm install\n```\n\nReply with a letter.";
const INLINE_CI = "1) Which command?\nA. Run `npm ci` now\nB. Wait\n\nReply with a letter.";
const INLINE_CI_UPPER = "1) Which command?\nA. Run `NPM CI` now\nB. Wait\n\nReply with a letter.";

const entry = (type, text, at) => ({ timestamp: new Date(at).toISOString(), item: { type, text } });
const page = (id, text, at) => ({
  agentId: id,
  agent: { id, status: "idle", lastUserMessageAt: null },
  entries: [entry("assistant_message", text, at)],
});
const row = (agentId, askedAt, replyText, extra = {}) => ({
  agentId,
  title: `${agentId} conversation`,
  askedAt,
  questionCount: 1,
  firstQuestionTitle: "Which plan?",
  ...(replyText === undefined ? {} : { replyText }),
  ...extra,
});
const turn = () => new Promise(setImmediate);

/** A settings host that keeps one document, for the draft row's summary. */
function settingsHost(values = {}) {
  let current = structuredClone({ preferences: {}, legacyMigrated: true, answerDrafts: {}, ...values });
  let revision = 0;
  return {
    setDraft(key, value) { current = { ...current, answerDrafts: { ...current.answerDrafts, [key]: value } }; },
    async rpc(contract, input) {
      if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values: structuredClone(current) };
      if (input.revision !== String(revision)) return { status: "conflict", error: "Changed elsewhere" };
      current = structuredClone(input.values);
      revision += 1;
      return { status: "saved", revision: String(revision), values: structuredClone(current) };
    },
  };
}

function fixture(t, rows, options = {}) {
  const state = { rows };
  const pages = new Map(rows.filter(item => item.replyText !== undefined)
    .map(item => [item.agentId, page(item.agentId, item.replyText, item.askedAt)]));
  for (const [id, value] of Object.entries(options.pages ?? {})) pages.set(id, value);
  const agents = {
    ref(ref) {
      const id = ref.id;
      return {
        id,
        timeline: { async refetch() { return pages.get(id) ?? null; } },
        current: () => undefined,
        subscribe: () => () => {},
        async send() {},
      };
    },
  };
  const h = createToolHarness(options.platform ?? "web", {
    locale: options.locale ?? "en",
    width: options.width ?? 1280,
    height: options.height ?? 900,
    paseo: { agents },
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
    ...(options.presentationHost ? { presentationHost: options.presentationHost } : {}),
  });
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  const session = h.load("client/option-session.ts");
  t.after(() => { h.unmount(); h.dispose(); });
  const props = {
    theme: { colors: {} }, layout: { compact: false, platform: "web" }, host: { id: "host" }, params: {}, navigation: {},
  };
  const draw = () => h.draw({ type: Screen, props });
  const all = (id, root = draw()) => h.nodes(root, node => node.props.testID === id);
  const one = (id, root) => all(id, root)[0];
  async function settle() {
    for (let i = 0; i < 6; i++) { draw(); await turn(); }
    return draw();
  }
  const listRows = (root = draw()) => all("answer-queue-row", root);
  // The row's label may open with a triage word (Skipped / Seen) once the row has been
  // opened today, so the title is matched as its own comma-separated segment instead of
  // as the first characters of the label.
  const rowById = (agentId, root = draw()) => listRows(root).find(node =>
    node.props.accessibilityLabel.split(", ").includes(`${agentId} conversation`));
  const lines = node => h.text(node).split("\n");
  /** The hint draws its parts as separate nodes; the visible line is their strings in order. */
  const flat = node => h.text(node).replace(/\n/g, "");
  const names = (root = draw()) => all("answer-queue-same-question-name", root).map(node => h.text(node));
  const pressName = (name, root = draw()) => {
    const node = all("answer-queue-same-question-name", root).find(item => h.text(item) === name);
    assert.ok(node, `a name ${name}`);
    node.props.onPress();
  };
  const press = id => {
    const node = one(id);
    assert.ok(node, id);
    assert.equal(Boolean(node.props.disabled), false, id);
    node.props.onPress();
  };
  const order = () => h.nodes(draw(), () => true);
  const nameNode = (text, root = draw()) => all("answer-queue-same-question-name", root).find(item => h.text(item) === text);
  return { h, state, session, all, one, press, settle, draw, listRows, rowById, lines, flat, names, nameNode, pressName, order };
}

test("a signature folds Markdown, whitespace and case, and needs two options", () => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  const base = questionIdentity(QUESTION);
  assert.equal(typeof base, "string");
  const shouty = "**1) Which plan?**\nA.   ALPHA\nB. *Beta*\n\nReply with a letter.";
  assert.equal(questionIdentity(shouty), base, "Markdown, spacing and case do not change the identity");
  assert.notEqual(questionIdentity(ONE_CHAR), base, "one character in an option is a different question");
  assert.notEqual(questionIdentity(REWORDED), base, "a reworded question is a different question");
  assert.notEqual(questionIdentity(SWAPPED_OPTIONS), base, "swapped options are a different question");
  assert.equal(questionIdentity(ONE_OPTION), null, "a first question with one option has no signature");
  assert.equal(questionIdentity("No card here."), null);
  assert.equal(questionIdentity(undefined), null);
  assert.equal(questionIdentity(null), null);
  assert.equal(questionIdentity(""), null);
});

test("a fenced command is part of the question the card shows", () => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  const base = questionIdentity(FENCE_CI);
  assert.equal(typeof base, "string");
  // The fence marker and the block's shared indentation are layout, not content: the same
  // command keeps the same identity.
  assert.equal(questionIdentity(FENCE_CI_SH), base, "a different fence language shows the same command");
  assert.equal(questionIdentity(FENCE_CI_INDENTED), base, "an indented block shows the same command");
  // The card shows the command itself, so its own case, spacing and lines are content.
  assert.notEqual(questionIdentity(FENCE_INSTALL), base, "a different command is a different question");
  assert.notEqual(questionIdentity(FENCE_CI_UPPER), base, "a differently cased command is a different question");
  assert.notEqual(questionIdentity(FENCE_CI_TWO_SPACES), base, "a differently spaced command is a different question");
  assert.notEqual(questionIdentity(FENCE_CI_TWO_LINES), base, "an extra command line is a different question");
});

test("a fenced block under the question body is part of the identity too", () => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  assert.equal(typeof questionIdentity(STEM_FENCE_CI), "string");
  assert.notEqual(questionIdentity(STEM_FENCE_CI), questionIdentity(STEM_FENCE_INSTALL),
    "the body's fenced command is visible above the options");
  // A block directly under the last option is shown as that option's explanation.
  assert.equal(typeof questionIdentity(LAST_FENCE_CI), "string");
  assert.notEqual(questionIdentity(LAST_FENCE_CI), questionIdentity(LAST_FENCE_INSTALL),
    "a block shown under the last option is part of the identity");
});

test("inline code keeps its own case in the identity", () => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  assert.equal(typeof questionIdentity(INLINE_CI), "string");
  assert.notEqual(questionIdentity(INLINE_CI_UPPER), questionIdentity(INLINE_CI),
    "an inline command differing only in case is a different question");
  // Markdown around the command still folds; the command itself does not move.
  const emphasised = "1) Which command?\nA. **Run** `npm ci` now\nB. Wait\n\nReply with a letter.";
  assert.equal(questionIdentity(emphasised), questionIdentity(INLINE_CI));
});

test("the signature compares the code runs the card draws", () => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  // The renderer trims one padding space from each end of an inline run, so both of these
  // draw the same command in the same monospace run.
  const padded = "1) Which command?\nA. Run ` npm ci ` now\nB. Wait\n\nReply with a letter.";
  assert.equal(questionIdentity(padded), questionIdentity(INLINE_CI),
    "padding the card trims is not content");
  // A double-backtick run draws the whole span, literal backtick included, as code.
  const doubled = "1) Which command?\nA. Use ``a`FOO`` now\nB. Wait\n\nReply with a letter.";
  const doubledLower = "1) Which command?\nA. Use ``a`foo`` now\nB. Wait\n\nReply with a letter.";
  assert.notEqual(questionIdentity(doubledLower), questionIdentity(doubled),
    "a differently cased character inside a multi-backtick run is visible code");
  // Plain text and an inline run draw differently, so they stay different questions.
  const plain = "1) Which command?\nA. Run npm ci now\nB. Wait\n\nReply with a letter.";
  assert.notEqual(questionIdentity(plain), questionIdentity(INLINE_CI),
    "a monospace run is not the same drawing as plain text");
});

test("a hidden link destination is not part of what the card shows", () => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  // A link's destination never shows; changing only that destination cannot change the
  // question the viewer reads. Backticks inside it are not code either.
  const linkA = "1) Which command?\nA. Read [docs](https://example.com/`v1`) now\nB. Wait\n\nReply with a letter.";
  const linkB = "1) Which command?\nA. Read [docs](https://example.com/`v2`) now\nB. Wait\n\nReply with a letter.";
  assert.equal(questionIdentity(linkA), questionIdentity(linkB),
    "a hidden link destination is not part of what the card shows");
  // The label is visible, so a different label is a different question.
  const otherLabel = "1) Which command?\nA. Read [manual](https://example.com/`v1`) now\nB. Wait\n\nReply with a letter.";
  assert.notEqual(questionIdentity(otherLabel), questionIdentity(linkA),
    "the link label stays part of the identity");
});

test("the same block in another place in the stem is a different question", () => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  const beforeDeploy = "1) Which command?\nBefore deploy\n```bash\nnpm ci\n```\nAfter deploy\nA. Run it\nB. Wait\n\nReply with a letter.";
  const afterDeploy = "1) Which command?\nBefore deploy\nAfter deploy\n```bash\nnpm ci\n```\nA. Run it\nB. Wait\n\nReply with a letter.";
  assert.notEqual(questionIdentity(afterDeploy), questionIdentity(beforeDeploy),
    "the card keeps the block's place in the body, so the signature must too");
});

test("an indented fence the renderer draws as code compares as that code", () => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  // The recognition parser only starts a fence at three spaces or fewer; the card's
  // renderer draws a four-space fence as a code block too, so both cards show the command.
  const fourSpaces = "1) Which command?\nA. Run this:\n    ```bash\n    npm ci\n    ```\nB. Wait\n\nReply with a letter.";
  assert.equal(questionIdentity(fourSpaces), questionIdentity(FENCE_CI),
    "the same command in a four-space fence draws the same block");
  assert.notEqual(questionIdentity(fourSpaces), questionIdentity(FENCE_INSTALL),
    "a different command in a four-space fence is still different");
});

test("a fence the card drops after the last option takes no part", () => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  const plain = "1) Which command?\nA. Run it\nB. Wait\n\nReply with a letter.";
  const dropped = "1) Which command?\nA. Run it\nB. Wait\n\n```bash\nnpm ci\n```\n\nReply with a letter.";
  assert.equal(questionIdentity(dropped), questionIdentity(plain),
    "a block the card does not attach to the question is not compared");
});

test("only the first question is compared", () => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  assert.equal(questionIdentity(TWO_QUESTIONS), questionIdentity(TWO_QUESTIONS_OTHER_SECOND),
    "a card whose first question is the same is the same question, whatever the second asks");
});

test("a question with no text of its own has no signature", () => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  // An option block with no question line keeps an empty body; the real sentence sits
  // after the options and two different questions would otherwise compare equal.
  assert.equal(questionIdentity(OPTIONS_FIRST), null);
  assert.equal(questionIdentity(OPTIONS_FIRST_OTHER), null);
  // A body made only of an image or a link has no question to compare: the card shows the
  // image literally (so two URLs look different) and the URL of a link never shows.
  assert.equal(questionIdentity(IMAGE_A), null);
  assert.equal(questionIdentity(IMAGE_B), null);
  assert.equal(questionIdentity(LINK_A), null);
  assert.equal(questionIdentity(LINK_B), null);
  assert.equal(questionIdentity(URL_A), null);
  // A real question that carries an image keeps its signature.
  assert.equal(typeof questionIdentity("1) Which shot? ![shot](a.png)\nA. Yes\nB. No\n\nReply with a letter."), "string");
});

test("the signature cache parses a reply once per row key and drops keys that left", () => {
  const modules = createTsModules();
  const questions = modules.load("shared/option-questions.ts");
  const { cachedQuestionIdentity, retainQuestionIdentityKeys, clearQuestionIdentityCache } = modules.load("shared/question-identity.ts");
  clearQuestionIdentityCache();
  const original = questions.parseOptionQuestions;
  const parsed = [];
  questions.parseOptionQuestions = (text, ...rest) => { parsed.push(text); return original(text, ...rest); };
  try {
    const key = JSON.stringify(["alpha", FIRST, QUESTION]);
    const first = cachedQuestionIdentity(key, QUESTION);
    assert.equal(typeof first, "string");
    assert.equal(cachedQuestionIdentity(key, QUESTION), first);
    assert.deepEqual(parsed, [QUESTION], "a redraw reads the cache instead of parsing again");
    retainQuestionIdentityKeys([key]);
    assert.equal(cachedQuestionIdentity(key, QUESTION), first);
    assert.equal(parsed.length, 1, "a retained key still reads the cache");
    retainQuestionIdentityKeys([]);
    assert.equal(cachedQuestionIdentity(key, QUESTION), first);
    assert.equal(parsed.length, 2, "a dropped key parses the current reply again");
  } finally {
    questions.parseOptionQuestions = original;
  }
});

test("small words, synonyms and fillers in three languages name the same question", async t => {
  const cases = [
    ["zh small word", "数据库用哪个？", "数据库用哪一个？", ["内存", "SQLite"]],
    ["zh synonym", "用其他方案吗？", "用其它方案吗？", ["是", "否"]],
    ["zh filler", "现在发布吗？", "发布吗？", ["发布", "不发"]],
    ["en please", "Deploy where?", "Deploy where, please?", ["A", "B"]],
    ["en which one", "Which should I pick?", "Which one should I pick?", ["Server", "File"]],
    ["en filler", "Which storage?", "Which storage now?", ["Server", "File"]],
    ["ja polite", "どこに保存？", "どこに保存しますか？", ["サーバー", "ファイル"]],
    ["ja plain verb", "行く？", "行きますか", ["はい", "いいえ"]],
    ["ja copula plain", "本番ですか", "本番", ["はい", "いいえ"]],
  ];
  for (const [label, left, right, options] of cases) {
    const modules = createTsModules();
    const { questionIdentity } = modules.load("shared/question-identity.ts");
    assert.equal(questionIdentity(questionCard(left, options)), questionIdentity(questionCard(right, options)),
      `${label}: identity`);
    const q = fixture(t, [
      row("alpha", FIRST, questionCard(left, options)),
      row("beta", SECOND, questionCard(right, options)),
    ]);
    await q.settle();
    assert.equal(q.flat(q.one("answer-queue-same-question")),
      "The same question is also waiting in 1 other conversation: beta conversation ›", `${label}: hint`);
    assert.ok(q.lines(q.rowById("alpha"))[2].endsWith(" · Same question ×1"), `${label}: alpha mark`);
    assert.ok(q.lines(q.rowById("beta"))[2].endsWith(" · Same question ×1"), `${label}: beta mark`);
  }
});

test("negation, digits, versions and real time words keep queue rows apart", async t => {
  const cases = [
    ["zh negation", "数据库不用哪个？", "数据库用哪个？"],
    ["en negation", "Do not deploy?", "Deploy?"],
    ["ja negation", "保存しませんか", "保存しますか"],
    ["digits", "用 2 个还是 3 个？", "用 2 个还是 4 个？"],
    ["version", "旧版本吗？", "新版本吗？"],
    ["time", "今天部署吗？", "明天部署吗？"],
  ];
  for (const [label, left, right] of cases) {
    const modules = createTsModules();
    const { questionIdentity } = modules.load("shared/question-identity.ts");
    assert.notEqual(questionIdentity(questionCard(left)), questionIdentity(questionCard(right)),
      `${label}: identity`);
    const q = fixture(t, [row("alpha", FIRST, questionCard(left)), row("beta", SECOND, questionCard(right))]);
    await q.settle();
    assert.equal(q.one("answer-queue-same-question"), undefined, `${label}: no hint`);
    for (const agentId of ["alpha", "beta"]) {
      assert.ok(!q.lines(q.rowById(agentId))[2].includes("Same question"), `${label}: ${agentId} carries no mark`);
    }
  }
  // The canonical key folds a polite copula and verb to one stem; the queue still asks the
  // pairwise rule (`rephraseQuestionsEqual`), which keeps them apart.
  const copulaVerb = fixture(t, [
    row("alpha", FIRST, questionCard("本番ですか", ["はい", "いいえ"])),
    row("beta", SECOND, questionCard("本番しますか", ["はい", "いいえ"])),
  ]);
  await copulaVerb.settle();
  assert.equal(copulaVerb.one("answer-queue-same-question"), undefined,
    "a polite copula and a polite verb stay two questions in the queue");
  for (const agentId of ["alpha", "beta"]) {
    assert.ok(!copulaVerb.lines(copulaVerb.rowById(agentId))[2].includes("Same question"),
      `${agentId} carries no mark for the copula/verb pair`);
  }
});

test("option comparison uses the vocabulary fold item by item, never half overlap", async t => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  const synonymLeft = questionCard("用哪个方案？", ["其他", "Alpha now"]);
  const synonymRight = questionCard("用哪一个方案？", ["其它", "Alpha"]);
  assert.equal(questionIdentity(synonymLeft), questionIdentity(synonymRight),
    "small-word and filler differences in options fold along with the stem");
  const same = fixture(t, [row("alpha", FIRST, synonymLeft), row("beta", SECOND, synonymRight)]);
  await same.settle();
  assert.equal(same.flat(same.one("answer-queue-same-question")),
    "The same question is also waiting in 1 other conversation: beta conversation ›");
  assert.ok(same.lines(same.rowById("alpha"))[2].endsWith(" · Same question ×1"));
  assert.ok(same.lines(same.rowById("beta"))[2].endsWith(" · Same question ×1"));

  // Options keep a polite Japanese copula apart from a polite verb: only the verb ending
  // folds, so 本番ですか and 本番しますか are different options.
  const politeVerbLeft = questionCard("どれ？", ["本番ですか", "いいえ"]);
  const politeVerbRight = questionCard("どれ？", ["本番しますか", "いいえ"]);
  assert.notEqual(questionIdentity(politeVerbLeft), questionIdentity(politeVerbRight),
    "a polite copula and a polite verb in an option do not fold to the same option");
  const politeVerb = fixture(t, [row("alpha", FIRST, politeVerbLeft), row("beta", SECOND, politeVerbRight)]);
  await politeVerb.settle();
  assert.equal(politeVerb.one("answer-queue-same-question"), undefined,
    "copula and verb options are not the same question in the queue");
  for (const agentId of ["alpha", "beta"]) {
    assert.ok(!politeVerb.lines(politeVerb.rowById(agentId))[2].includes("Same question"), `${agentId} carries no mark`);
  }
  const politeSameLeft = questionCard("どれ？", ["どこに保存？", "いいえ"]);
  const politeSameRight = questionCard("どれ？", ["どこに保存しますか？", "いいえ"]);
  assert.equal(questionIdentity(politeSameLeft), questionIdentity(politeSameRight),
    "a plain verb and its polite form still fold to the same option");

  const halfLeft = questionCard("数据库用哪个？", ["内存", "SQLite"]);
  const halfRight = questionCard("数据库用哪一个？", ["内存", "Postgres"]);
  assert.notEqual(questionIdentity(halfLeft), questionIdentity(halfRight),
    "one of two options in common is not the same options");
  const half = fixture(t, [row("alpha", FIRST, halfLeft), row("beta", SECOND, halfRight)]);
  await half.settle();
  assert.equal(half.one("answer-queue-same-question"), undefined, "half the options in common never matches");
  for (const agentId of ["alpha", "beta"]) {
    assert.ok(!half.lines(half.rowById(agentId))[2].includes("Same question"), `${agentId} carries no mark`);
  }
});

test("three rows with the same question name the other two above the card and mark every row", async t => {
  const q = fixture(t, [
    row("alpha", FIRST, QUESTION),
    row("beta", SECOND, QUESTION),
    row("gamma", THIRD, QUESTION),
  ]);
  await q.settle();

  const hint = q.one("answer-queue-same-question");
  assert.ok(hint, "the current card carries the hint line");
  assert.equal(q.flat(hint), "The same question is also waiting in 2 other conversations: beta conversation · gamma conversation ›");
  assert.deepEqual(q.names(), ["beta conversation", "gamma conversation"], "the other two are named once each");

  const nodes = q.order();
  const hintAt = nodes.findIndex(node => node.props.testID === "answer-queue-same-question");
  const cardAt = nodes.findIndex(node => node.props.testID === "answer-queue-active");
  assert.ok(hintAt >= 0 && cardAt >= 0);
  assert.ok(hintAt < cardAt, "the hint sits above the current card");

  // Both places count the other conversations: the hint says two, and every row's mark
  // says two, even on the row the reader is looking at.
  for (const agentId of ["alpha", "beta", "gamma"]) {
    const detail = q.lines(q.rowById(agentId))[2];
    assert.ok(detail.endsWith(" · Same question ×2"), `${agentId} carries the mark: ${detail}`);
    assert.equal(q.rowById(agentId).props.accessibilityLabel.includes("Same question ×2"), true, `${agentId}'s label names it`);
    assert.ok(detail.includes("Which plan? · A Alpha · B Beta"), `${agentId} keeps its title and preview`);
  }
});

test("an option that differs by one character and a reworded question show nothing", async t => {
  const oneChar = fixture(t, [row("alpha", FIRST, QUESTION), row("beta", SECOND, ONE_CHAR)]);
  await oneChar.settle();
  assert.equal(oneChar.one("answer-queue-same-question"), undefined);
  for (const agentId of ["alpha", "beta"]) {
    assert.ok(!oneChar.lines(oneChar.rowById(agentId))[2].includes("Same question"));
  }

  const reworded = fixture(t, [row("alpha", FIRST, QUESTION), row("beta", SECOND, REWORDED)]);
  await reworded.settle();
  assert.equal(reworded.one("answer-queue-same-question"), undefined);
  for (const agentId of ["alpha", "beta"]) {
    assert.ok(!reworded.lines(reworded.rowById(agentId))[2].includes("Same question"));
  }
});

// The review repro (fixed head 32b8654): the queue used to badge these two rows as the
// same question although the open card showed a different command under option A. The
// badge must follow the card's visible content, not the recognised text alone.
test("two rows whose option A shows a different command are not the same question", async t => {
  const q = fixture(t, [row("alpha", FIRST, FENCE_CI), row("beta", SECOND, FENCE_INSTALL)]);
  await q.settle();
  const active = q.one("answer-queue-active");
  assert.ok(active, "the current card is drawn");
  assert.match(q.h.text(active), /Run this:\nnpm ci/, "the card shows option A's fenced command");
  assert.equal(q.one("answer-queue-same-question"), undefined,
    "no hint when the visible command differs");
  for (const agentId of ["alpha", "beta"]) {
    assert.ok(!q.lines(q.rowById(agentId))[2].includes("Same question"), `${agentId} carries no mark`);
  }
});

// The positive control: the same visible command still matches, so the fix is not "no
// code question ever matches". A different fence marker and indentation are layout only.
test("two rows whose option A shows the same command are still the same question", async t => {
  const q = fixture(t, [row("alpha", FIRST, FENCE_CI), row("beta", SECOND, FENCE_CI_SH)]);
  await q.settle();
  assert.equal(q.flat(q.one("answer-queue-same-question")),
    "The same question is also waiting in 1 other conversation: beta conversation ›");
  assert.ok(q.lines(q.rowById("alpha"))[2].endsWith(" · Same question ×1"));
  assert.ok(q.lines(q.rowById("beta"))[2].endsWith(" · Same question ×1"));
});

test("a row without replyText takes no part and only one row shows no hint", async t => {
  const q = fixture(t, [
    row("alpha", FIRST, QUESTION),
    row("beta", SECOND, undefined),
    row("gamma", THIRD, QUESTION),
  ]);
  await q.settle();
  assert.equal(q.flat(q.one("answer-queue-same-question")),
    "The same question is also waiting in 1 other conversation: gamma conversation ›");
  assert.deepEqual(q.names(), ["gamma conversation"]);
  assert.ok(q.lines(q.rowById("alpha"))[2].endsWith(" · Same question ×1"));
  assert.ok(q.lines(q.rowById("gamma"))[2].endsWith(" · Same question ×1"));
  assert.ok(!q.lines(q.rowById("beta"))[2].includes("Same question"), "a row without replyText is never marked");
  assert.ok(!q.lines(q.rowById("beta"))[2].includes("A Alpha"), "and keeps its old second line");

  const alone = fixture(t, [row("alpha", FIRST, QUESTION)]);
  await alone.settle();
  assert.equal(alone.one("answer-queue-same-question"), undefined, "one row has nothing to compare with");
  assert.ok(!alone.lines(alone.rowById("alpha"))[2].includes("Same question"));
});

test("rows whose questions carry no text of their own never match", async t => {
  const images = fixture(t, [row("alpha", FIRST, IMAGE_A), row("beta", SECOND, IMAGE_B)]);
  await images.settle();
  assert.equal(images.one("answer-queue-same-question"), undefined,
    "two images with the same alt text are not the same question");
  for (const agentId of ["alpha", "beta"]) {
    assert.ok(!images.lines(images.rowById(agentId))[2].includes("Same question"));
  }

  const optionsFirst = fixture(t, [row("alpha", FIRST, OPTIONS_FIRST), row("beta", SECOND, OPTIONS_FIRST_OTHER)]);
  await optionsFirst.settle();
  assert.equal(optionsFirst.one("answer-queue-same-question"), undefined,
    "an option block with no question line takes no part");
  for (const agentId of ["alpha", "beta"]) {
    assert.ok(!optionsFirst.lines(optionsFirst.rowById(agentId))[2].includes("Same question"));
  }
});

test("more than three matching conversations list at most three names", async t => {
  const q = fixture(t, [
    row("alpha", FIRST, QUESTION),
    row("beta", SECOND, QUESTION),
    row("gamma", THIRD, QUESTION),
    row("delta", FOURTH, QUESTION),
    row("epsilon", FIFTH, QUESTION),
  ]);
  await q.settle();
  assert.equal(q.flat(q.one("answer-queue-same-question")),
    "The same question is also waiting in 4 other conversations: beta conversation · gamma conversation · delta conversation ›");
  assert.deepEqual(q.names(), ["beta conversation", "gamma conversation", "delta conversation"]);
  assert.ok(q.lines(q.rowById("epsilon"))[2].endsWith(" · Same question ×4"));
});

test("pressing a name switches to that row and the hint follows the new card", async t => {
  const q = fixture(t, [
    row("alpha", FIRST, QUESTION),
    row("beta", SECOND, QUESTION),
    row("gamma", THIRD, QUESTION),
  ]);
  await q.settle();
  q.pressName("gamma conversation");
  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-active")), /gamma conversation/);
  assert.equal(q.flat(q.one("answer-queue-same-question")),
    "The same question is also waiting in 2 other conversations: alpha conversation · beta conversation ›");
  assert.equal(q.rowById("gamma").props.accessibilityState.selected, true);
});

test("a name is a one-line 44px target and a long name is cut", async t => {
  const longLatin = "A very long conversation name that would wrap the hint line";
  const longWide = "非常长的对话名称非常长的对话名称非常长的对话名称";
  const q = fixture(t, [
    row("alpha", FIRST, QUESTION),
    row("beta", SECOND, QUESTION, { title: longLatin }),
    row("gamma", THIRD, QUESTION, { title: longWide }),
  ]);
  await q.settle();

  assert.ok(q.nameNode("A very long conversa…"), `the long Latin name is cut: ${q.names().join(" | ")}`);
  assert.ok(q.nameNode("非常长的对话名称非常…"), `the long wide name is cut: ${q.names().join(" | ")}`);
  assert.equal(q.names().some(name => name.includes(longLatin)), false, "the full long name is never drawn");
  for (const node of q.all("answer-queue-same-question-name")) {
    assert.ok(Number(node.props.style.minHeight) >= 44, `a name is at least 44px tall: ${node.props.style.minHeight}`);
    assert.ok(Number(node.props.style.minWidth) >= 44, `a name is at least 44px wide: ${node.props.style.minWidth}`);
    assert.equal(Boolean(node.props.disabled), false, "an idle card leaves every name pressable");
    const label = q.h.nodes(node, item => item.type === "Text")[0];
    assert.equal(label.props.numberOfLines, 1, "a name stays on one line");
  }
});

test("a name cannot be picked while the card is sending", async t => {
  const q = fixture(t, [
    row("alpha", FIRST, QUESTION),
    row("beta", SECOND, QUESTION),
    row("gamma", THIRD, QUESTION),
  ]);
  await q.settle();
  q.session.publishAssistantReply("alpha", { at: FIRST, text: QUESTION }, true);
  q.session.choose("alpha", 0, "A", FIRST);
  let finish;
  const dispatch = new Promise(resolve => { finish = resolve; });
  const sending = q.session.sendAnswer("alpha", FIRST, () => dispatch);
  try {
    await q.settle();
    const name = q.nameNode("beta conversation");
    assert.ok(name, "the hint still names the other conversations while the card sends");
    assert.equal(Boolean(name.props.disabled), true, "a name is disabled while the card sends");
    assert.equal(name.props.accessibilityState.disabled, true, "and says so to a screen reader");
    const activeBefore = q.h.text(q.one("answer-queue-active"));
    name.props.onPress();
    await q.settle();
    assert.equal(q.h.text(q.one("answer-queue-active")), activeBefore, "pressing it changes nothing");
  } finally {
    finish();
    await sending;
  }
});

test("a redraw reads the cached signature instead of parsing the same reply again", async t => {
  const q = fixture(t, [row("alpha", FIRST, QUESTION), row("beta", SECOND, QUESTION), row("gamma", THIRD, QUESTION)]);
  await q.settle();
  const questions = q.h.load("shared/option-questions.ts");
  const original = questions.parseOptionQuestions;
  const parsed = [];
  questions.parseOptionQuestions = (text, ...rest) => { parsed.push(text); return original(text, ...rest); };
  t.after(() => { questions.parseOptionQuestions = original; });

  q.draw(); q.draw(); q.draw();
  assert.deepEqual(parsed.filter(text => text === QUESTION), [], "drawing reads the cache");

  const replacement = "1) Which database?\nA. Postgres\nB. SQLite\n\nReply with a letter.";
  q.state.rows = [row("alpha", FIRST, QUESTION), row("beta", SECOND, QUESTION), row("gamma", THIRD, replacement)];
  q.press("answer-queue-refresh");
  await q.settle();
  const afterRefresh = parsed.filter(text => text === replacement).length;
  assert.ok(afterRefresh >= 1, "a changed reply takes a new key and is parsed on the refresh");
  q.draw(); q.draw();
  assert.equal(parsed.filter(text => text === replacement).length, afterRefresh,
    "a redraw reads the caches instead of parsing the same reply again");
  assert.equal(q.flat(q.one("answer-queue-same-question")),
    "The same question is also waiting in 1 other conversation: beta conversation ›");
  assert.ok(!q.lines(q.rowById("gamma"))[2].includes("Same question"));
});

test("the draft summary keeps both separators outside the segment that may shrink", async t => {
  // The test renderer has no layout, so the two widths draw the same structure. Real
  // spacing at 1440 and 390 is measured on a real page, not here.
  for (const width of [1440, 390]) {
    const host = settingsHost();
    host.setDraft(`alpha\u0000${FIRST}`, { schema: 1, choices: { 0: "B" }, customDrafts: {}, customOpen: {}, activeQuestion: 0 });
    const q = fixture(t, [row("alpha", FIRST, QUESTION)], { width, presentationHost: { rpc: host.rpc } });
    await q.settle();
    const rowNode = q.rowById("alpha");
    const [title, count, mark, wait, detail] = q.h.nodes(rowNode, node => node.type === "Text");
    assert.equal(title.props.numberOfLines, 1);
    assert.equal(count.props.numberOfLines, 1);
    assert.equal(mark.props.numberOfLines, 1);
    assert.equal(wait.props.numberOfLines, 1);
    assert.equal(detail.props.numberOfLines, 1);
    assert.equal(count.props.style.flexShrink, 0, `${width}: the question count keeps its width`);
    assert.equal(mark.props.style.flexShrink, 1, `${width}: only the draft segment may shrink`);
    assert.equal(wait.props.style.flexShrink, 0, `${width}: the wait keeps its width`);
    assert.ok(q.h.text(count).endsWith(" · "), `${width}: the separator before the draft lives in the fixed segment`);
    assert.ok(q.h.text(wait).startsWith(" · "), `${width}: the separator after the draft lives in the fixed segment`);
    assert.ok(!q.h.text(mark).endsWith(" · ") && !q.h.text(mark).startsWith(" · "),
      `${width}: no separator sits in the segment a narrow row truncates`);
    assert.ok(q.h.text(count).startsWith("1 question · "), `${width}: the summary starts with the question count`);
    assert.ok(q.h.text(mark).startsWith("Draft · 1/1"), `${width}: the draft segment keeps its own sentence`);
    assert.match(q.h.text(wait), /^ · \d+ (min|h|d)$/, `${width}: the wait text is drawn after its separator`);
  }
});

test("the zh-CN hint and row mark are translated", async t => {
  const q = fixture(t, [
    row("alpha", FIRST, QUESTION),
    row("beta", SECOND, QUESTION),
    row("gamma", THIRD, QUESTION),
  ], { locale: "zh-CN" });
  await q.settle();
  assert.equal(q.flat(q.one("answer-queue-same-question")),
    "同样的问题也在 2 个对话里等你：beta conversation · gamma conversation ›");
  assert.ok(q.lines(q.rowById("beta"))[2].endsWith(" · 同题 ×2"));
});


// The row list may fill up to 40% of the window. When it does, the open card keeps a usable
// question body: the list yields instead of holding its full share, and the card area keeps
// a floor so a three-question draft's footer cannot collapse the scroll to 0 px. The same
// squeeze exists in the previous release (14 px there); round 19's just-answered block made it 0.
const flatStyle = (style) => {
  const out = {};
  const visit = (value) => {
    if (!value) return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (typeof value === "object") Object.assign(out, value);
  };
  visit(style);
  return out;
};

// The queue column is a flex box, not a scroller, so any height the two floors ask for
// beyond the window is cut off rather than scrolled. Both floors therefore come out of one
// budget that spends the heights the page reports: the chrome above the list, the card
// footer and Skip, and one list row. These values are what the acceptance page measures at
// 390 wide and at 1440 wide.
const CHROME_NARROW = 243;
const CHROME_WIDE = 220;
const FOOTER = 50;
const SKIP = 44;
const ROW = 44;
const STEM = 52;
const CARD_GAP = 8; // the column gap between the card body and Skip

// Deliver the heights the browser would report, then let the screen redraw on them.
function reportLayout(q, tree, chrome) {
  const fire = (id, height) => {
    const node = q.one(id, tree);
    assert.ok(node, id);
    assert.equal(typeof node.props.onLayout, "function", `${id} reports its height`);
    node.props.onLayout({ nativeEvent: { layout: { height } } });
  };
  fire("answer-queue-chrome", chrome);
  fire("answer-queue-tail", 0);
  fire("answer-queue-footer", FOOTER);
  fire("answer-queue-skip", SKIP);
  const rowNode = q.one("answer-queue-row", tree);
  if (rowNode?.props?.onLayout) rowNode.props.onLayout({ nativeEvent: { layout: { height: ROW } } });
}

test("a long queue lets the list yield and keeps the open card above its floor", async t => {
  const rows = Array.from({ length: 9 }, (_, i) => row(`agent${i}`, NOW - i * 60_000, QUESTION));
  const q = fixture(t, rows, { width: 1440, height: 900 });
  let tree = await q.settle();
  if (!q.one("answer-queue-list", tree)) {
    q.press("answer-queue-list-toggle");
    tree = await q.settle();
  }
  reportLayout(q, tree, CHROME_WIDE);
  tree = await q.settle();
  const list = flatStyle(q.one("answer-queue-list", tree).props.style);
  assert.equal(list.flexShrink, 1, "the list yields instead of holding its full 40% share");
  assert.equal(list.maxHeight, 132, "the list caps at about three rows so the card keeps its room");
  assert.equal(list.minHeight, 132, "a wide window keeps room for about three rows");
  const active = flatStyle(q.one("answer-queue-active", tree).props.style);
  assert.equal(active.minHeight, FOOTER + SKIP + CARD_GAP + STEM,
    `the card keeps its measured footer, the gap, Skip and one stem line, got ${active.minHeight}`);
  assert.ok(active.minHeight < 480, "the card no longer asks for a 53% share of the window");
  const scroll = flatStyle(q.one("answer-queue-card-scroll", tree).props.style);
  assert.equal(scroll.flex, 1, "the question body is the part that flexes");
  assert.equal(scroll.minHeight, STEM, "the question scroll keeps one stem line and its reveal margin");
});

test("the card floor follows a smaller window", async t => {
  const rows = Array.from({ length: 9 }, (_, i) => row(`agent${i}`, NOW - i * 60_000, QUESTION));
  const q = fixture(t, rows, { width: 390, height: 844 });
  let tree = await q.settle();
  if (!q.one("answer-queue-list", tree)) {
    q.press("answer-queue-list-toggle");
    tree = await q.settle();
  }
  reportLayout(q, tree, CHROME_NARROW);
  tree = await q.settle();
  const list = flatStyle(q.one("answer-queue-list", tree).props.style);
  assert.equal(list.maxHeight, 132, "the narrow list caps at about three rows");
  assert.equal(list.minHeight, 132, "390x844 keeps about three rows of the list");
  const active = flatStyle(q.one("answer-queue-active", tree).props.style);
  assert.equal(active.minHeight, FOOTER + SKIP + CARD_GAP + STEM,
    `the narrow card keeps its measured footer, the gap, Skip and one stem line, got ${active.minHeight}`);
  assert.ok(CHROME_NARROW + list.minHeight + active.minHeight <= 844,
    "the card footer lands inside the window at 390x844");
});
test("a queue of one or two rows keeps its content height on a wide window", async t => {
  for (const count of [1, 2]) {
    const rows = Array.from({ length: count }, (_, i) => row(`agent${i}`, NOW - i * 60_000, QUESTION));
    const q = fixture(t, rows, { width: 1440, height: 900 });
    const tree = await q.settle();
    const list = flatStyle(q.one("answer-queue-list", tree).props.style);
    assert.equal(list.minHeight, undefined, `${count} rows: a short list adds no blank space`);
    assert.equal(list.maxHeight, Math.floor(900 * 0.4), `${count} rows: a short list keeps the 40% cap`);
  }
});

test("the list, the card and the chrome always fit inside the window", async t => {
  for (const [width, height, chrome, listFloorWanted] of [
    [1440, 900, CHROME_WIDE, 132],
    [1280, 720, CHROME_WIDE, 115],
    [1024, 768, CHROME_WIDE, 123],
    [768, 1024, CHROME_WIDE, 132],
    [390, 844, CHROME_NARROW, 132],
    [390, 700, CHROME_NARROW, 112],
    [390, 600, CHROME_NARROW, 96],
  ]) {
    const rows = Array.from({ length: 15 }, (_, i) => row(`agent${i}`, NOW - i * 60_000, QUESTION));
    const q = fixture(t, rows, { width, height });
    let tree = await q.settle();
    if (!q.one("answer-queue-list", tree)) {
      q.press("answer-queue-list-toggle");
      tree = await q.settle();
    }
    reportLayout(q, tree, chrome);
    tree = await q.settle();
    const listNode = q.one("answer-queue-list", tree);
    const listFloor = listNode ? flatStyle(listNode.props.style).minHeight ?? 0 : 0;
    const active = flatStyle(q.one("answer-queue-active", tree).props.style);
    assert.equal(listFloor, listFloorWanted, `${width}x${height}: the list keeps its budgeted height`);
    assert.ok(chrome + listFloor + active.minHeight <= height,
      `${width}x${height}: chrome ${chrome} + list ${listFloor} + card ${active.minHeight} must fit ${height}`);
    assert.equal(active.minHeight, FOOTER + SKIP + CARD_GAP + STEM,
      `${width}x${height}: the footer, the gap, Skip and one stem line come from the measurements`);
  }
});

// ---------------------------------------------------------------------------
// Display-boundary cases: the card's own split, trim and join are the boundary.
// Each case reads the drawn card and the queue mark together, so a signature that
// disagrees with the drawing cannot pass by comparing signatures only.

const q_flat = (q, id) => q.flat(q.one(id));
const cardText = (q, id) => {
  const node = q.one(id);
  assert.ok(node, `the card draws ${id}`);
  return q.h.text(node);
};
const noSameQuestion = (q, ids) => {
  assert.equal(q.one("answer-queue-same-question"), undefined, "no hint");
  for (const id of ids) {
    assert.ok(!q.lines(q.rowById(id))[2].includes("Same question"), `${id} carries no mark`);
  }
};


// 1. An inline run cut by the option's title/detail boundary is two literal half-runs on
// the card, never one code run. The signature must not rejoin it.
const TITLE_DETAIL_SPLIT = "1) Which command?\nA. Run `npm\nci` now\nB. Wait\n\nReply with a letter.";
const TITLE_DETAIL_ONE = "1) Which command?\nA. Run `npm ci` now\nB. Wait\n\nReply with a letter.";
test("an inline run split across an option's title and detail stays split", async t => {
  const q = fixture(t, [row("alpha", FIRST, TITLE_DETAIL_SPLIT), row("beta", SECOND, TITLE_DETAIL_ONE)]);
  await q.settle();
  const split = cardText(q, "option-row-A");
  assert.match(split, /Run `npm\nci` now/, `the split card draws the backticks literally: ${JSON.stringify(split)}`);
  noSameQuestion(q, ["alpha", "beta"]);
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  assert.notEqual(questionIdentity(TITLE_DETAIL_SPLIT), questionIdentity(TITLE_DETAIL_ONE),
    "the signature keeps the card's title/detail boundary");
});

// 2. The card trims a stem's text block before its Markdown reader; an indented fence
// becomes a fence and its body keeps the indentation it has. Four spaces stay visible.
const STEM_FOUR_KEEP = "    ~~~\n    npm ci\n    ~~~\nWhich command?\nA. Run it\nB. Wait\n\nReply with a letter.";
const STEM_FOUR_FLUSH = "    ~~~\nnpm ci\n    ~~~\nWhich command?\nA. Run it\nB. Wait\n\nReply with a letter.";
const STEM_THREE_START = "   ~~~\n   npm ci\n   ~~~\nWhich command?\nA. Run it\nB. Wait\n\nReply with a letter.";
const STEM_FOUR_AFTER = "Which command?\n    ~~~\n    npm ci\n    ~~~\nA. Run it\nB. Wait\n\nReply with a letter.";
const STEM_THREE_AFTER = "Which command?\n   ~~~\n   npm ci\n   ~~~\nA. Run it\nB. Wait\n\nReply with a letter.";
test("a stem fence keeps the indentation its body is drawn with", async t => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  assert.equal(typeof questionIdentity(STEM_FOUR_KEEP), "string");

  const kept = fixture(t, [row("alpha", FIRST, STEM_FOUR_KEEP), row("beta", SECOND, STEM_FOUR_FLUSH)]);
  await kept.settle();
  assert.match(cardText(kept, "option-question-stem"), /^ {4}npm ci$/m,
    "the four-space body keeps its four spaces in the drawn code block");
  noSameQuestion(kept, ["alpha", "beta"]);

  // At the very start of a stem the card drops a three-space fence (no stem line has
  // started when it closes) but draws the four-space one; the two are not equal.
  const three = fixture(t, [row("alpha", FIRST, STEM_THREE_START), row("beta", SECOND, STEM_FOUR_KEEP)]);
  await three.settle();
  assert.doesNotMatch(cardText(three, "option-question-stem"), /npm ci/,
    "the three-space fence at the stem start is not drawn at all");
  noSameQuestion(three, ["alpha", "beta"]);

  // After a stem line both fences are drawn, and both dedent to the same command.
  const same = fixture(t, [row("alpha", FIRST, STEM_FOUR_AFTER), row("beta", SECOND, STEM_THREE_AFTER)]);
  await same.settle();
  assert.match(cardText(same, "option-question-stem"), /^npm ci$/m,
    "both fences draw the same command after a stem line");
  assert.equal(same.flat(same.one("answer-queue-same-question")),
    "The same question is also waiting in 1 other conversation: beta conversation ›");
  assert.ok(same.lines(same.rowById("alpha"))[2].endsWith(" · Same question ×1"));

  assert.notEqual(questionIdentity(STEM_FOUR_KEEP), questionIdentity(STEM_FOUR_FLUSH),
    "the visible indentation is part of the code run");
  assert.notEqual(questionIdentity(STEM_THREE_START), questionIdentity(STEM_FOUR_KEEP),
    "a block the card drops is not the same as one it draws");
  assert.equal(questionIdentity(STEM_FOUR_AFTER), questionIdentity(STEM_THREE_AFTER),
    "the same drawn command is the same code run");
});

// 3. Emphasis that splits a word draws the word whole; the fold must join the runs without
// inventing a space, and must not match a differently spaced wording.
const EMPH_SPLIT_WORD = "1) Which command?\nA. case**fold** now\nB. Wait\n\nReply with a letter.";
const EMPH_PLAIN_WORD = "1) Which command?\nA. casefold now\nB. Wait\n\nReply with a letter.";
const EMPH_SPACED_WORD = "1) Which command?\nA. case fold now\nB. Wait\n\nReply with a letter.";
test("emphasis inside a word does not split it in the identity", async t => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  const same = fixture(t, [row("alpha", FIRST, EMPH_SPLIT_WORD), row("beta", SECOND, EMPH_PLAIN_WORD)]);
  await same.settle();
  assert.ok(q_flat(same, "option-row-A").includes("casefold now"),
    "the card draws the emphasised word as one word");
  assert.ok(same.one("answer-queue-same-question"), "the same drawn word is the same question");
  assert.ok(same.lines(same.rowById("alpha"))[2].endsWith(" · Same question ×1"));

  const spaced = fixture(t, [row("alpha", FIRST, EMPH_SPLIT_WORD), row("beta", SECOND, EMPH_SPACED_WORD)]);
  await spaced.settle();
  assert.ok(q_flat(spaced, "option-row-A").includes("casefold now"));
  noSameQuestion(spaced, ["alpha", "beta"]);

  assert.equal(questionIdentity(EMPH_SPLIT_WORD), questionIdentity(EMPH_PLAIN_WORD),
    "the drawn word is whole in both");
  assert.notEqual(questionIdentity(EMPH_SPLIT_WORD), questionIdentity(EMPH_SPACED_WORD),
    "a space the card draws is content");
});

// 4. A body that is only a link has no words of its own, even when its destination carries
// nested parentheses. A visible label with real prose around it still takes part; the
// hidden destination does not.
const LINK_PAREN_A = "1) [docs](https://example.com/a(b)c)\nA. Yes\nB. No\n\nReply with a letter.";
const LINK_PAREN_B = "1) [docs](https://example.com/d(e)f)\nA. Yes\nB. No\n\nReply with a letter.";
const PROSE_LINK_A = "1) Which docs? [docs](https://example.com/a(b)c)\nA. Yes\nB. No\n\nReply with a letter.";
const PROSE_LINK_B = "1) Which docs? [docs](https://example.com/d(e)f)\nA. Yes\nB. No\n\nReply with a letter.";
const PROSE_LINK_LABEL = "1) Which docs? [manual](https://example.com/a(b)c)\nA. Yes\nB. No\n\nReply with a letter.";
test("a link-only body with a nested-parenthesis destination has no identity", async t => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  assert.equal(questionIdentity(LINK_PAREN_A), null);
  assert.equal(questionIdentity(LINK_PAREN_B), null);
  const links = fixture(t, [row("alpha", FIRST, LINK_PAREN_A), row("beta", SECOND, LINK_PAREN_B)]);
  await links.settle();
  const linkStem = cardText(links, "option-question-stem");
  assert.equal(linkStem.split("\n")[0], "docs", "the label is the visible stem");
  assert.ok(!linkStem.includes("example.com"), "the destination never shows");
  noSameQuestion(links, ["alpha", "beta"]);

  const prose = fixture(t, [row("alpha", FIRST, PROSE_LINK_A), row("beta", SECOND, PROSE_LINK_B)]);
  await prose.settle();
  assert.equal(questionIdentity(PROSE_LINK_A), questionIdentity(PROSE_LINK_B),
    "the hidden destination is not compared");
  assert.ok(prose.one("answer-queue-same-question"));
  const label = fixture(t, [row("alpha", FIRST, PROSE_LINK_A), row("beta", SECOND, PROSE_LINK_LABEL)]);
  await label.settle();
  assert.notEqual(questionIdentity(PROSE_LINK_A), questionIdentity(PROSE_LINK_LABEL),
    "the visible label is compared");
  noSameQuestion(label, ["alpha", "beta"]);
});

// 5. A stem table is still non-code: the approved fold compared its text with case folded,
// and the card keeps drawing it as a table block, not as a verbatim code run.
const TABLE_SAFE = "| Mode | Default |\n| Safe | Yes |\nWhich command?\nA. Run it\nB. Wait\n\nReply with a letter.";
const TABLE_SAFE_UPPER = "| MODE | DEFAULT |\n| SAFE | YES |\nWhich command?\nA. Run it\nB. Wait\n\nReply with a letter.";
const TABLE_OTHER = "| Mode | Default |\n| Unsafe | Yes |\nWhich command?\nA. Run it\nB. Wait\n\nReply with a letter.";
test("a stem table keeps the approved case fold without becoming code", async t => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  const same = fixture(t, [row("alpha", FIRST, TABLE_SAFE), row("beta", SECOND, TABLE_SAFE_UPPER)]);
  await same.settle();
  assert.ok(same.one("option-table-block"), "the stem table is drawn as a table block");
  assert.match(cardText(same, "option-table-block"), /Safe \| Yes/);
  assert.equal(questionIdentity(TABLE_SAFE), questionIdentity(TABLE_SAFE_UPPER),
    "the approved non-code fold is case-insensitive");
  assert.ok(same.one("answer-queue-same-question"), "the folded table matches");

  const other = fixture(t, [row("alpha", FIRST, TABLE_SAFE), row("beta", SECOND, TABLE_OTHER)]);
  await other.settle();
  assert.notEqual(questionIdentity(TABLE_SAFE), questionIdentity(TABLE_OTHER),
    "different table words are a different question");
  noSameQuestion(other, ["alpha", "beta"]);
});

// 6. Round-20 review repro: `\`` is an escape the card's tokenizer resolves to a literal
// backtick that the card draws. Joining the tokenized runs and folding them again with the
// raw Markdown patterns used to strip those literal backticks and call the two drawings
// the same question.
const LITERAL_TICKS = "1) Which command?\nA. Print \\`npm\\` now\nB. Wait\n\nReply with a letter.";
const PLAIN_TICKS = "1) Which command?\nA. Print npm now\nB. Wait\n\nReply with a letter.";
test("a card that draws literal escaped backticks is not the same text", async t => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  const q = fixture(t, [row("alpha", FIRST, LITERAL_TICKS), row("beta", SECOND, PLAIN_TICKS)]);
  await q.settle();
  assert.match(q_flat(q, "option-row-A"), /Print `npm` now/,
    "the first card draws the escaped backticks literally");
  q.rowById("beta").props.onPress();
  await q.settle();
  const peer = q_flat(q, "option-row-A");
  assert.match(peer, /Print npm now/, `the peer card draws the plain option: ${JSON.stringify(peer)}`);
  assert.ok(!peer.includes("`"), "the peer card has no literal backticks");
  noSameQuestion(q, ["alpha", "beta"]);
  assert.notEqual(questionIdentity(LITERAL_TICKS), questionIdentity(PLAIN_TICKS),
    "a literal backtick the card draws is content");
});

// 7. Round-20 review repro: a stem that is one inline code span draws every character in
// monospace, including `[docs](url)`. It has visible content of its own and takes part in
// matching; a body that is only a link (no code span) still has no words of its own.
const CODE_LINK = "1) `[docs](https://example.com/a(b)c)`\nA. Yes\nB. No\n\nReply with a letter.";
const CODE_LINK_OTHER = "1) `[docs](https://example.com/d(e)f)`\nA. Yes\nB. No\n\nReply with a letter.";
test("an inline code span that prints like a link still has its own text", async t => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  assert.equal(typeof questionIdentity(CODE_LINK), "string", "the code span draws its own content");
  assert.notEqual(questionIdentity(CODE_LINK), questionIdentity(CODE_LINK_OTHER),
    "different code is a different drawing");
  assert.equal(questionIdentity(LINK_PAREN_A), null, "a pure link still has no words of its own");

  const q = fixture(t, [row("alpha", FIRST, CODE_LINK), row("beta", SECOND, CODE_LINK)]);
  await q.settle();
  assert.match(cardText(q, "option-question-stem"), /\[docs\]\(https:\/\/example\.com\/a\(b\)c\)/,
    "the first card draws the whole code span literally");
  assert.equal(q.flat(q.one("answer-queue-same-question")),
    "The same question is also waiting in 1 other conversation: beta conversation ›");
  assert.ok(q.lines(q.rowById("alpha"))[2].endsWith(" · Same question ×1"));
  assert.ok(q.lines(q.rowById("beta"))[2].endsWith(" · Same question ×1"));
  q.rowById("beta").props.onPress();
  await q.settle();
  assert.match(cardText(q, "option-question-stem"), /\[docs\]\(https:\/\/example\.com\/a\(b\)c\)/,
    "the selected peer card draws the whole code span, not a stale first card");
  assert.equal(q.flat(q.one("answer-queue-same-question")),
    "The same question is also waiting in 1 other conversation: alpha conversation ›",
    "the hint follows the selected row, so the card actually switched");
  assert.ok(q.lines(q.rowById("alpha"))[2].endsWith(" · Same question ×1"));
  assert.ok(q.lines(q.rowById("beta"))[2].endsWith(" · Same question ×1"));

  const mixed = fixture(t, [row("alpha", FIRST, CODE_LINK), row("beta", SECOND, LINK_PAREN_A)]);
  await mixed.settle();
  assert.match(cardText(mixed, "option-question-stem"), /\[docs\]\(https:\/\/example\.com\/a\(b\)c\)/,
    "the code card draws its code");
  assert.equal(mixed.one("answer-queue-same-question"), undefined,
    "a code span is not the same drawing as a folded link label");
  for (const agentId of ["alpha", "beta"]) {
    assert.ok(!mixed.lines(mixed.rowById(agentId))[2].includes("Same question"), `${agentId} carries no mark`);
  }
  mixed.rowById("beta").props.onPress();
  await mixed.settle();
  const linkStem = cardText(mixed, "option-question-stem");
  assert.equal(linkStem.split("\n")[0], "docs", "the selected link card draws only its label");
  assert.ok(!linkStem.includes("example.com"), "the selected link card never draws its destination");
  noSameQuestion(mixed, ["alpha", "beta"]);
});

// 8. Round-21 review repro: the card matches the link at `[` before it reaches the ticks, so
// backticks in a link destination are hidden link text, not visible code. Two link-only
// bodies that differ only there have no identity and get no hint or row mark.
test("backticks in a hidden link destination are not visible code", async t => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  assert.equal(questionIdentity(HIDDEN_TICK_A), null, "a link-only body has no words of its own");
  assert.equal(questionIdentity(HIDDEN_TICK_B), null, "the ticks sit inside the hidden destination");

  const q = fixture(t, [row("alpha", FIRST, HIDDEN_TICK_A), row("beta", SECOND, HIDDEN_TICK_B)]);
  await q.settle();
  assert.equal(cardText(q, "option-question-stem").split("\n")[0], "docs",
    "the first card draws only the link label");
  assert.ok(!cardText(q, "option-question-stem").includes("v1"), "the destination never shows");
  noSameQuestion(q, ["alpha", "beta"]);
  q.rowById("beta").props.onPress();
  await q.settle();
  assert.equal(cardText(q, "option-question-stem").split("\n")[0], "docs",
    "the selected peer card also draws only the label");
  assert.ok(!cardText(q, "option-question-stem").includes("v2"), "the peer destination never shows");
  noSameQuestion(q, ["alpha", "beta"]);
});

// 9. The approved base folded a simple image in prose to its label: the card draws
// `![shot](a.png)` literally, but two stems that differ only in that destination were the
// same question. An image-only body still has no identity.
test("a simple image in prose folds to its label as the approved base did", async t => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  assert.equal(typeof questionIdentity(IMAGE_PROSE_A), "string", "the prose around the image is own text");
  assert.equal(questionIdentity(IMAGE_PROSE_A), questionIdentity(IMAGE_PROSE_B),
    "only the hidden image destination differs");
  assert.equal(questionIdentity(IMAGE_A), null, "an image-only body still has no identity");
  assert.equal(questionIdentity(IMAGE_B), null, "an image-only body is never matched by its picture");

  const q = fixture(t, [row("alpha", FIRST, IMAGE_PROSE_A), row("beta", SECOND, IMAGE_PROSE_B)]);
  await q.settle();
  const firstStem = cardText(q, "option-question-stem");
  assert.ok(firstStem.includes("Which shot?"), `the first card draws the question: ${JSON.stringify(firstStem)}`);
  assert.ok(firstStem.includes("![shot](a.png)"), "the card still draws the image syntax literally");
  assert.equal(q.flat(q.one("answer-queue-same-question")),
    "The same question is also waiting in 1 other conversation: beta conversation ›");
  assert.ok(q.lines(q.rowById("alpha"))[2].endsWith(" · Same question ×1"));
  assert.ok(q.lines(q.rowById("beta"))[2].endsWith(" · Same question ×1"));
  q.rowById("beta").props.onPress();
  await q.settle();
  const peerStem = cardText(q, "option-question-stem");
  assert.ok(peerStem.includes("Which shot?"), `the selected peer card draws the question: ${JSON.stringify(peerStem)}`);
  assert.ok(peerStem.includes("![shot](b.png)"), "the selected peer card draws its own image literal");
  assert.equal(q.flat(q.one("answer-queue-same-question")),
    "The same question is also waiting in 1 other conversation: alpha conversation ›",
    "the hint follows the selected row");
});

// 10. Round-22 review repro: an escaped `!`, `[` and `]` around a real link draw literally.
// The card draws `![shot](fallback).` with `shot` as a link, not an image. Identity must not
// re-read the joined drawing as image syntax and fold it to `shot`; a genuinely identical
// escaped stem still matches, so the case is not simply excluded.
const joined = (q, id) => cardText(q, id).replace(/\n/g, "");
const ESCAPED_IMAGE = "1) Print !\\[[shot](https://example.com/help)\\](fallback).\nA. Yes\nB. No\n\nReply with a letter.";
const ESCAPED_IMAGE_PLAIN = "1) Print shot.\nA. Yes\nB. No\n\nReply with a letter.";
test("an escaped image sequence is literal text, not a folded image", async t => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  assert.notEqual(questionIdentity(ESCAPED_IMAGE), questionIdentity(ESCAPED_IMAGE_PLAIN),
    "the escaped drawing keeps its brackets and fallback");
  assert.equal(questionIdentity(ESCAPED_IMAGE), questionIdentity(ESCAPED_IMAGE),
    "an identical escaped stem still has an identity");

  const q = fixture(t, [row("alpha", FIRST, ESCAPED_IMAGE), row("beta", SECOND, ESCAPED_IMAGE_PLAIN)]);
  await q.settle();
  const first = joined(q, "option-question-stem");
  assert.ok(first.includes("![shot](fallback)."), `the card draws the escaped sequence literally: ${JSON.stringify(first)}`);
  noSameQuestion(q, ["alpha", "beta"]);
  q.rowById("beta").props.onPress();
  await q.settle();
  const peer = joined(q, "option-question-stem");
  assert.ok(peer.includes("Print shot."), `the peer card draws plain text: ${JSON.stringify(peer)}`);
  assert.ok(!peer.includes("![shot]"), "the peer card draws no image syntax");
  noSameQuestion(q, ["alpha", "beta"]);

  const same = fixture(t, [row("alpha", FIRST, ESCAPED_IMAGE), row("beta", SECOND, ESCAPED_IMAGE)]);
  await same.settle();
  assert.ok(same.one("answer-queue-same-question"), "two identical escaped stems still match");
});

// 11. Round-22 review repro: an empty-alt image-only body draws its filename but has no
// label to fold. The filename is picture syntax, not prose, so both bodies stay null and
// two different filenames never get a badge or a peer hint.
const EMPTY_IMAGE_A = "1) ![](A.png)\nA. Yes\nB. No\n\nReply with a letter.";
const EMPTY_IMAGE_B = "1) ![](a.png)\nA. Yes\nB. No\n\nReply with a letter.";
test("an empty-alt image-only stem keeps its literal drawing and no identity", async t => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  assert.equal(questionIdentity(EMPTY_IMAGE_A), null, "the empty label leaves no text of its own");
  assert.equal(questionIdentity(EMPTY_IMAGE_B), null, "the filename is not prose");

  const q = fixture(t, [row("alpha", FIRST, EMPTY_IMAGE_A), row("beta", SECOND, EMPTY_IMAGE_B)]);
  await q.settle();
  assert.ok(joined(q, "option-question-stem").includes("![](A.png)"), "the first card draws the literal image");
  noSameQuestion(q, ["alpha", "beta"]);
  q.rowById("beta").props.onPress();
  await q.settle();
  assert.ok(joined(q, "option-question-stem").includes("![](a.png)"), "the peer draws its own literal image");
  noSameQuestion(q, ["alpha", "beta"]);
});

// 12. Round-22 review repro: a bare URL whose last letter is emphasized is still one URL.
// With nothing else in the body it has no words of its own; real prose around the same URL
// keeps its words, so the positive control still takes part and only the URL is compared.
const URL_EMPH_A = "1) https://example.com/**A**!\nA. Yes\nB. No\n\nReply with a letter.";
const URL_EMPH_B = "1) https://example.com/**a**!\nA. Yes\nB. No\n\nReply with a letter.";
const URL_PROSE_A = "1) See https://example.com/**A** now?\nA. Yes\nB. No\n\nReply with a letter.";
const URL_PROSE_A_LOWER = "1) See https://example.com/**a** now?\nA. Yes\nB. No\n\nReply with a letter.";
const URL_PROSE_B = "1) See https://example.com/**B** now?\nA. Yes\nB. No\n\nReply with a letter.";
test("a bare URL split by emphasis is one URL, while prose around it still counts", async t => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  assert.equal(questionIdentity(URL_EMPH_A), null, "the whole URL is URL text, not a word");
  assert.equal(questionIdentity(URL_EMPH_B), null, "the emphasized tail does not add a word");

  const q = fixture(t, [row("alpha", FIRST, URL_EMPH_A), row("beta", SECOND, URL_EMPH_B)]);
  await q.settle();
  const first = joined(q, "option-question-stem");
  assert.ok(first.includes("https://example.com/A"), `the first card draws its path: ${JSON.stringify(first)}`);
  noSameQuestion(q, ["alpha", "beta"]);
  q.rowById("beta").props.onPress();
  await q.settle();
  assert.ok(joined(q, "option-question-stem").includes("https://example.com/a"), "the peer draws its own path");
  noSameQuestion(q, ["alpha", "beta"]);

  assert.equal(typeof questionIdentity(URL_PROSE_A), "string", "prose around the URL is still own text");
  assert.equal(questionIdentity(URL_PROSE_A), questionIdentity(URL_PROSE_A_LOWER),
    "the emphasized URL tail folds with the rest of the drawing");
  assert.notEqual(questionIdentity(URL_PROSE_A), questionIdentity(URL_PROSE_B),
    "a different URL path is a different drawing");
  const prose = fixture(t, [row("alpha", FIRST, URL_PROSE_A), row("beta", SECOND, URL_PROSE_A_LOWER)]);
  await prose.settle();
  assert.ok(joined(prose, "option-question-stem").includes("See https://example.com/A now?"),
    "the card keeps the prose and the URL");
  assert.ok(prose.one("answer-queue-same-question"), "the prose control matches");
});// ---------------------------------------------------------------------------------------
// Round-23: same-question render boundary. The card drawing must stay the approved one
// (98a70c18), and the comparison must read the drawing instead of a source label: an
// empty-label image is a picture (no words of its own) whose visible interior is what the
// card draws; prose that only overlaps a bare URL contributes no words; code the card shows
// counts even inside a URL. The matrix and the fixed seed are frozen before this run.
//
// A frozen copy of the approved tokenizer (98a70c18) is the render oracle: `cardMarkdown`
// must return the same Part[] drawing byte for byte, and `plainCardText` the same text.
const LEGACY_INLINE = new RegExp([
  "\\\\(?<escaped>[\\\\`*_!\\[\\]()])",
  "(?<!`)(?<ticks>`+)(?!`)(?<code>[\\s\\S]+?)(?<!`)\\k<ticks>(?!`)",
  String.raw`(?<image>!?)\[(?<label>[^\]\n]+)\]\((?<url><[^<>\s]+>|(?:[^()<>\s]|\([^()<>\s]*\))+)\)`,
  String.raw`(?<!\*)(?<stars>\*{1,3})(?![\s*])(?<starText>.+?)(?<![\s*])\k<stars>(?!\*)`,
  String.raw`(?<![\p{L}\p{N}_])(?<underscores>_{1,3})(?![\s_])(?<underText>.+?)(?<![\s_])\k<underscores>(?![\p{L}\p{N}_])`,
].join("|"), "gu");

function legacyInline(text, depth = 0, allowLinks = true) {
  if (depth >= 4) return [text];
  const parts = [];
  let offset = 0;
  for (const match of text.matchAll(LEGACY_INLINE)) {
    const { escaped, code, image, label, url, stars, starText, underscores, underText } = match.groups;
    if (match.index > offset) parts.push(text.slice(offset, match.index));
    offset = match.index + match[0].length;
    if (escaped) parts.push(escaped);
    else if (code !== undefined) {
      const value = code.replace(/\n/g, " ");
      parts.push({ code: /^ .* $/.test(value) && /[^ ]/.test(value) ? value.slice(1, -1) : value });
    } else if (label !== undefined && url !== undefined) {
      if (image || !allowLinks) parts.push(match[0]);
      else parts.push({ children: legacyInline(label, depth + 1, false), url: url.replace(/^<|>$/g, "") });
    } else {
      parts.push({ children: legacyInline(starText ?? underText, depth + 1, allowLinks), emphasis: stars ?? underscores });
    }
  }
  if (offset < text.length) parts.push(text.slice(offset));
  return parts;
}

function legacyCardMarkdown(text) {
  const lines = text.split("\n");
  const parts = [];
  let start = 0;
  for (let i = 0; i < lines.length; i++) {
    const opening = /^( *)(`{3,}(?!`)[^`]*|~{3,}.*)$/.exec(lines[i]);
    if (!opening) continue;
    const marker = /^(`+|~+)/.exec(opening[2])[0];
    let end = i + 1;
    for (; end < lines.length; end++) {
      const closing = /^(`+|~+)$/.exec(lines[end].trim())?.[0];
      if (closing?.startsWith(marker)) break;
    }
    if (end === lines.length) break;
    if (i > start) parts.push(...legacyInline(`${lines.slice(start, i).join("\n")}\n`));
    const indent = opening[1].length;
    const body = lines.slice(i + 1, end).map(line => line.slice(Math.min(indent, /^ */.exec(line)[0].length)));
    if (body.length) parts.push({ code: body.join("\n") });
    if (end + 1 < lines.length) parts.push("\n");
    start = end + 1;
    i = end;
  }
  if (start < lines.length) parts.push(...legacyInline(lines.slice(start).join("\n")));
  return parts;
}

function legacyPlainCardText(text) {
  const flatten = parts => parts.map(part => typeof part === "string" ? part : "code" in part ? part.code : flatten(part.children)).join("");
  return flatten(legacyCardMarkdown(text));
}

/** A canonical byte form for a Part[] drawing: object keys in a fixed order. */
function drawingKey(parts) {
  return JSON.stringify(parts, (_key, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    if ("code" in value) return { code: value.code };
    return { children: value.children, emphasis: value.emphasis, url: value.url };
  });
}

/** The frozen seed: a small LCG, so the same 3000 strings are generated on every node. */
function seeded(seed) {
  let state = seed >>> 0;
  return () => ((state = (state * 1664525 + 1013904223) >>> 0) / 4294967296);
}

const RENDER_ATOMS = [
  "alpha", "Beta", "x", "y", "word", "two words", " ", "  ", "!", "?", "(", ")", ".",
  "**bold**", "**ALPHA**", "_it_", "`code`", "`npm ci`", "`A`", "`a`",
  "[docs](https://example.com/a)", "[docs](https://example.com/`v1`)", "[x](https://example.com/x)",
  "![](A.png)", "![](a.png)", "![](**a**.png)", "![](`a`.png)", "![]([x](https://example.com/x))",
  "![](a\\!b)", "![](_b_)", "![](a*b*c)", "![](https://example.com/a.png)", "![shot](b.png)",
  "https://example.com/a", "https://example.com/**A**B)", "https://example.com/**`A`**!",
];
const SEED_STRINGS = (() => {
  const random = seeded(20261208);
  const out = [];
  for (let index = 0; index < 3000; index++) {
    const count = 1 + Math.floor(random() * 6);
    let text = "";
    for (let atom = 0; atom < count; atom++) text += RENDER_ATOMS[Math.floor(random() * RENDER_ATOMS.length)];
    out.push(text);
  }
  return out;
})();
const DIRECTED_STRINGS = (() => {
  const urls = [
    "https://example.com/a.png", "https://example.com/a*b*c", "https://example.com/a**b**c",
    "https://example.com/_b_/x", "https://example.com/a_1_/x", "https://example.com/a`b`c",
    "https://example.com/a\\!b", "https://example.com/a\\*b", "https://example.com/a[1](2)b",
    "a*b*c", "_b_", "a`b`c", "a\\!b",
  ];
  const wrappers = [u => `![](${u})`, u => `x![](${u})`, u => `![](${u})y`, u => `x ![](${u}) y`,
    u => `**![](${u})**`, u => `![](${u})![shot](b.png)`];
  return urls.flatMap(url => wrappers.map(wrap => wrap(url)));
})();

test("the card drawing stays byte-identical to the approved tokenizer on the frozen seed", () => {
  const modules = createTsModules();
  const { cardMarkdown, plainCardText } = modules.load("shared/card-markdown.ts");
  let drawings = 0;
  for (const text of [...SEED_STRINGS, ...DIRECTED_STRINGS]) {
    const now = drawingKey(cardMarkdown(text));
    const before = drawingKey(legacyCardMarkdown(text));
    if (now !== before) {
      drawings += 1;
      assert.fail(`the drawing changed for ${JSON.stringify(text)}\n  approved: ${before}\n  candidate: ${now}`);
    }
    assert.equal(plainCardText(text), legacyPlainCardText(text), `the drawn text changed for ${JSON.stringify(text)}`);
  }
  assert.equal(drawings, 0, "no drawing may differ from the approved tokenizer");
});

const stemReply = stem => `1) ${stem}\nA. Yes\nB. No\n\nReply with a letter.`;
const identityOf = (modules, stem) => modules.load("shared/question-identity.ts").questionIdentity(stemReply(stem));

test("an empty-alt image alone is a picture, but beside prose its drawn filename is compared", () => {
  const modules = createTsModules();
  assert.equal(identityOf(modules, "![](A.png)"), null, "an image-only body has no words of its own");
  assert.equal(identityOf(modules, "![](a.png)"), null, "the filename is picture syntax, not prose");
  assert.equal(identityOf(modules, "x ![](A.png) y"), identityOf(modules, "x ![](a.png) y"),
    "the approved fold still ignores the picture's case");
  assert.notEqual(identityOf(modules, "x ![](A.png) y"), identityOf(modules, "x ![](B.png) y"),
    "two drawn filenames are two drawings");
  assert.notEqual(identityOf(modules, "x ![](A.png) y"), identityOf(modules, "x y"),
    "the drawn picture is not the text without it");
});

test("an empty-alt image's inner Markdown is drawn and compared the way the card draws it", () => {
  const modules = createTsModules();
  const { plainCardText } = modules.load("shared/card-markdown.ts");
  assert.equal(plainCardText("x ![](**a**.png) y"), "x ![](a.png) y", "stars inside the alt draw their emphasis");
  assert.equal(plainCardText("x ![](`a`.png) y"), "x ![](a.png) y", "ticks inside the alt draw a code run");
  assert.equal(plainCardText("x ![]([x](https://example.com/x)) y"), "x ![](x) y", "a link inside the alt keeps its label");
  assert.equal(plainCardText("x ![](_b_) y"), "x ![](b) y", "underscores inside the alt draw their emphasis");
  assert.equal(identityOf(modules, "x ![](**a**.png) y"), identityOf(modules, "x ![](a.png) y"),
    "the same drawn text is the same question");
  assert.notEqual(identityOf(modules, "x ![](`a`.png) y"), identityOf(modules, "x ![](a.png) y"),
    "a visible code run is compared verbatim");
  assert.notEqual(identityOf(modules, "x ![]([x](https://example.com/x)) y"), identityOf(modules, "x ![](y) y"),
    "the drawn link label is content");
});

test("a bare URL's cut tail is not words of its own", () => {
  const modules = createTsModules();
  assert.equal(identityOf(modules, "https://example.com/**A**B)"), null,
    "the B shares the URL's interval and the ) is not a word");
  assert.equal(identityOf(modules, "https://example.com/**a**b)"), null, "same for the lower-case tail");
  assert.equal(identityOf(modules, "See https://example.com/**A** now?"),
    identityOf(modules, "See https://example.com/**a** now?"), "prose around the URL still folds");
  assert.notEqual(identityOf(modules, "See https://example.com/**A** now?"),
    identityOf(modules, "See https://example.com/**B** now?"), "a different URL path is a different drawing");
});

test("code inside a bare URL still has words of its own", () => {
  const modules = createTsModules();
  const upper = identityOf(modules, "https://example.com/**`A`**!");
  const lower = identityOf(modules, "https://example.com/**`a`**!");
  assert.equal(typeof upper, "string", "a visible code run inside the URL still has words of its own");
  assert.notEqual(upper, lower, "code is compared verbatim, case included");
});

test("the approved table, linked-image, hidden-destination and option-code boundaries stay", () => {
  const modules = createTsModules();
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  assert.equal(typeof questionIdentity("1) Ask?\n| Mode | Default |\n| Safe | Yes |\nA. Yes\nB. No\n\nReply with a letter."), "string",
    "a real table still has words of its own");
  assert.equal(questionIdentity("1) Ask?\n| Mode | Default |\n| Safe | Yes |\nA. Yes\nB. No\n\nReply with a letter."),
    questionIdentity("1) Ask? | Mode | Default | | safe | yes |\nA. Yes\nB. No\n\nReply with a letter."),
    "the approved table fold is untouched");
  assert.equal(identityOf(modules, "[docs](https://example.com/`v1`)"), null, "a link-only body still has no words");
  assert.equal(identityOf(modules, "![shot](a.png)"), null, "a non-empty image-only body still has no words");
  assert.equal(identityOf(modules, "Which shot? ![shot](a.png)"), identityOf(modules, "Which shot? ![shot](b.png)"),
    "a non-empty image in prose still folds to its label");
  assert.equal(identityOf(modules, "**ALPHA** mode"), identityOf(modules, "alpha mode"), "normal emphasis still folds");
  assert.notEqual(identityOf(modules, "**ALPHA** mode"), identityOf(modules, "**BETA** mode"), "normal emphasis is content");
  const ci = "1) Which command?\nA. Run `npm ci` now\nB. Wait\n\nReply with a letter.";
  const install = "1) Which command?\nA. Run `npm install` now\nB. Wait\n\nReply with a letter.";
  assert.notEqual(questionIdentity(ci), questionIdentity(install), "option code is compared verbatim");
});

// ---------------------------------------------------------------------------------------
// Round-24: cross-boundary pairing. The approved drawing scans a text block as one
// string, so an emphasis or code pair may open inside an empty-label image's literal and
// close after its `)`. Qualification may call the picture a picture, but the drawing — and
// therefore the comparison — must keep pairing exactly as the approved tokenizer did. The
// two review counterexamples are frozen here with same-family star, underscore, backtick,
// escape, parenthesis and adjacent image/link combinations.
const CROSS_BOUNDARY_STRINGS = [
  "![](a*b) c*",
  "x ![](a`b) c` y",
  "x ![](a**b) c** y",
  "x ![](_b) c_ y",
  "x ![](a``b) c`` y",
  "x ![]((a)*b) c* y",
  "x ![]((a)`b) c` y",
  "x ![](a*b\\!c) d* e",
  "x ![](a\\!b) c",
  "x ![](*a) ![](b*) y",
  "x ![](*a) [y](https://example.com/y) b*) z",
  "x ![]([x](https://example.com/x))[y](https://example.com/y) y",
  "x ![](a*b) c* ![](_d) e_ y",
  "x ![](a*b) c* [y](https://example.com/y) d*",
];

test("cross-boundary emphasis and code runs stay in the drawing", () => {
  const modules = createTsModules();
  const { cardMarkdown, plainCardText } = modules.load("shared/card-markdown.ts");
  assert.equal(plainCardText("![](a*b) c*"), "![](ab) c",
    "a star pair that opens inside the picture and closes after it draws as emphasis");
  assert.equal(plainCardText("x ![](a`b) c` y"), "x ![](ab) c y",
    "a tick pair that opens inside the picture and closes after it draws as code");
  for (const text of CROSS_BOUNDARY_STRINGS) {
    assert.equal(drawingKey(cardMarkdown(text)), drawingKey(legacyCardMarkdown(text)),
      `the drawing changed for ${JSON.stringify(text)}`);
    assert.equal(plainCardText(text), legacyPlainCardText(text),
      `the drawn text changed for ${JSON.stringify(text)}`);
  }
});

test("the identity compares the cross-boundary drawing, not the source label", () => {
  const modules = createTsModules();
  // Two cards that draw the same text are the same question, even when one pairs a star
  // across the picture boundary and the other writes the folded text.
  assert.equal(identityOf(modules, "x ![](a*b) c*"), identityOf(modules, "x ![](ab) c"),
    "the star pair draws the same text as the folded prose");
  // A visible code run is compared verbatim, so the tick pair is a different drawing.
  assert.notEqual(identityOf(modules, "x ![](a`b) c` y"), identityOf(modules, "x ![](ab) c y"),
    "code paired across the boundary is compared verbatim");
  // The picture's drawn interior is content: a different drawn letter is a different card.
  assert.notEqual(identityOf(modules, "x ![](a*b) c*"), identityOf(modules, "x ![](a*b) d*"),
    "the folded drawing is compared, not the source label");
});

// ---------------------------------------------------------------------------------------
// Round-25: the tokenizer stops at depth 4 and returns the rest of the text as one string.
// That raw tail is drawn literally even when it is exactly the bytes of an image, so the
// identity must compare those bytes and may fold an image only where the tokenizer's image
// branch actually ran. The deep pair below was the review's counterexample: both cards drew
// `![s](a)` and `![s](b)` while the identity called both `s`.
const DEEP_IMAGE_A = "*_**__![s](a)__**_*";
const DEEP_IMAGE_B = "*_**__![s](b)__**_*";

test("a deep literal image string is compared as the text the card draws", () => {
  const modules = createTsModules();
  const { plainCardText } = modules.load("shared/card-markdown.ts");
  const deepA = identityOf(modules, DEEP_IMAGE_A);
  const deepB = identityOf(modules, DEEP_IMAGE_B);
  assert.equal(plainCardText(DEEP_IMAGE_A), "![s](a)", "the card draws the depth-limit tail literally");
  assert.equal(plainCardText(DEEP_IMAGE_B), "![s](b)");
  assert.equal(typeof deepA, "string", "the visible literal has words of its own");
  assert.equal(deepA, identityOf(modules, DEEP_IMAGE_A), "the same deep text is still the same question");
  assert.notEqual(deepA, deepB, "a different deep image string is a different question");
  assert.notEqual(deepA, identityOf(modules, "_s_"), "the literal is not the image label alone");
});

test("an image the tokenizer did match still folds to its label when it is nested", () => {
  const modules = createTsModules();
  // The image branch runs at every depth below the limit, so these are real pictures: two
  // destinations draw the same label and remain the same question.
  assert.equal(identityOf(modules, "see *_![shot](a.png)_* now"),
    identityOf(modules, "see *_![shot](b.png)_* now"), "a nested recognized image folds");
  assert.equal(identityOf(modules, "see **![shot](a.png)** now"),
    identityOf(modules, "see **![shot](b.png)** now"), "emphasis does not change the label fold");
  assert.equal(identityOf(modules, "Which shot? ![shot](a.png)"),
    identityOf(modules, "Which shot? ![shot](b.png)"), "the approved prose image fold stays");
  assert.notEqual(identityOf(modules, "see *_![shot](a.png)_* now"),
    identityOf(modules, "see *_![shot](a.png)_* later"), "the prose around the picture is content");
});

test("a literal or a code run that merely looks like an image is never folded", () => {
  const modules = createTsModules();
  // A real code run draws the same bytes in monospace; its text is compared verbatim.
  assert.notEqual(identityOf(modules, "Print `![s](a)` now"), identityOf(modules, "Print `![s](b)` now"),
    "a code run is not an image part");
  // A backslash at the tokenizer's depth limit leaves the escape itself visible.
  assert.notEqual(identityOf(modules, "*_**__\\![s](a)__**_*"),
    identityOf(modules, "*_**__\\![s](b)__**_*"), "the deep escaped text stays literal");
  // The approved escaped-image repro still differs from the text without the syntax.
  const { questionIdentity } = modules.load("shared/question-identity.ts");
  assert.notEqual(questionIdentity(ESCAPED_IMAGE), questionIdentity(ESCAPED_IMAGE_PLAIN),
    "an escaped image sequence is not an image");
  // A link's hidden destination never draws, even when it contains image syntax.
  assert.equal(identityOf(modules, "see [x](https://example.com/![s](a)) now"),
    identityOf(modules, "see [x](https://example.com/![s](b)) now"),
    "image syntax inside a hidden destination is not an image part");
});
