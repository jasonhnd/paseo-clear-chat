const { readFileSync } = require("node:fs");
const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const root = resolve(__dirname, "..");
const modules = createTsModules();
const rephrase = modules.load(join(root, "shared/rephrase.ts"));
const ledger = modules.load(join(root, "shared/decision-ledger.ts"));

const CARD = `1) Storage?
A Server
B File

2) Queue?
A New queue
B Old queue

3) Ship?
A Today
B Later

Reply with a letter for each.`;

const RESTATED = `1) Storage?
A Server
B File

2) Queue?
A New queue (v2)
B Old queue (v2)

3) Ship?
A Today
B Later

Reply with a letter for each.`;

const UNRELATED = `1) Colour?
A Red
B Blue

2) Size?
A Small
B Large

3) Time?
A Now
B Later

Reply with a letter for each.`;

// A different card whose Q1 and Q3 keep the old numbers and option texts but not the stems.
const OTHER_CARD = `1) Region?
A Server
B File

2) Queue?
A New queue
B Old queue

3) Rollback?
A Today
B Later

Reply with a letter for each.`;

const emptyDraft = () => ({
  choices: {}, notes: {}, customDrafts: {}, customConfirmed: {}, customOpen: {}, multi: {},
});

function question(number, stem, texts) {
  return { number, stem, options: texts.map((text, index) => ({ letter: "ABCDEFGH"[index], text })) };
}

function optionSet(...questions) {
  return {
    questions: questions.map(entry => ({
      number: entry.number,
      title: entry.stem,
      text: entry.stem,
      options: entry.options.map(option => ({ ...option, recommended: false })),
    })),
    hint: false,
    recommendedFound: false,
  };
}

// One row per question pair. `expect` is the only outcome the rules allow.
const pairs = [
  // carry: the option texts are unchanged, so the letter still means the same thing.
  ["identical question", question(1, "Storage?", ["Server", "File"]), question(1, "Storage?", ["Server", "File"]), "carry"],
  ["stem whitespace", question(1, "Which  storage?", ["Server", "File"]), question(1, "Which storage? ", ["Server", "File"]), "carry"],
  ["stem punctuation", question(1, "Storage?", ["Server", "File"]), question(1, "Storage!", ["Server", "File"]), "carry"],
  ["stem case", question(1, "STORAGE?", ["Server", "File"]), question(1, "storage", ["Server", "File"]), "carry"],
  ["stem bold markers", question(1, "**Storage?**", ["Server", "File"]), question(1, "Storage?", ["Server", "File"]), "carry"],
  ["stem full-width punctuation", question(1, "Storage？", ["Server", "File"]), question(1, "Storage?", ["Server", "File"]), "carry"],
  ["stem newline", question(1, "Which\nstorage?", ["Server", "File"]), question(1, "Which storage?", ["Server", "File"]), "carry"],
  ["CJK stem spaces", question(1, "数据 放在 哪里？", ["服务器", "文件"]), question(1, "数据放在哪里", ["服务器", "文件"]), "carry"],
  // A small reword is still the same stem: one extra character keeps the bigram overlap high.
  ["stem one letter longer", question(1, "Which storage?", ["Server", "File"]), question(1, "Which storages?", ["Server", "File"]), "carry"],
  ["reworded stem, same options", question(1, "Which storage?", ["Server", "File"]), question(1, "Where should the data live?", ["Server", "File"]), "uncarried"],
  ["different stem, same options", question(1, "Storage?", ["Server", "File"]), question(1, "Region?", ["Server", "File"]), "uncarried"],
  ["options reordered", question(1, "Storage?", ["Server", "File"]), question(1, "Storage?", ["File", "Server"]), "changed"],
  ["option trailing space", question(1, "Storage?", ["Server ", "File"]), question(1, "Storage?", ["Server", "File"]), "carry"],
  ["option case", question(1, "Storage?", ["SERVER", "File"]), question(1, "Storage?", ["server", "File"]), "carry"],
  ["four options same order", question(1, "Storage?", ["Server", "File", "Cache", "Other"]), question(1, "Storage?", ["Server", "File", "Cache", "Other"]), "carry"],
  ["four options reordered", question(1, "Storage?", ["Server", "File", "Cache", "Other"]), question(1, "Storage?", ["Other", "Cache", "File", "Server"]), "changed"],
  ["two-digit number", question(10, "Storage?", ["Server", "File"]), question(10, "Where?", ["Server", "File"]), "uncarried"],
  ["Japanese stem", question(1, "どこに保存？", ["サーバー", "ファイル"]), question(1, "どこに保存しますか", ["サーバー", "ファイル"]), "carry"],
  ["empty stem", question(1, "", ["Server", "File"]), question(1, "", ["Server", "File"]), "carry"],
  ["numbers 1 and 3", question(3, "Ship?", ["Today", "Later"]), question(3, "When?", ["Today", "Later"]), "uncarried"],

  // carry: small words that add no new meaning (Chinese, English, Japanese).
  ["Chinese one small word", question(1, "数据库用哪个？", ["内存", "SQLite"]), question(1, "数据库用哪一个？", ["内存", "SQLite"]), "carry"],
  ["English politeness word", question(1, "Which storage?", ["Server", "File"]), question(1, "Which storage, please?", ["Server", "File"]), "carry"],
  ["English which one", question(1, "Which should I pick?", ["Server", "File"]), question(1, "Which one should I pick?", ["Server", "File"]), "carry"],
  ["Japanese plain verb", question(1, "どこに保存する？", ["サーバー", "ファイル"]), question(1, "どこに保存しますか", ["サーバー", "ファイル"]), "carry"],
  ["Japanese masu stem", question(1, "行く？", ["はい", "いいえ"]), question(1, "行きますか", ["はい", "いいえ"]), "carry"],
  ["Japanese ichidan stem", question(1, "食べる？", ["はい", "いいえ"]), question(1, "食べますか", ["はい", "いいえ"]), "carry"],

  // uncarried: a changed qualifier or an added negation is a different question.
  ["Chinese changed qualifier", question(1, "数据库用哪个？", ["内存", "SQLite"]), question(1, "数据库用哪个版本？", ["内存", "SQLite"]), "uncarried"],
  ["Chinese added negation", question(1, "生产环境数据库用哪一个？", ["内存", "SQLite"]), question(1, "生产环境数据库不用哪一个？", ["内存", "SQLite"]), "uncarried"],
  ["Chinese changed day", question(1, "今天晚上发布？", ["是", "否"]), question(1, "明天晚上发布？", ["是", "否"]), "uncarried"],
  ["English changed qualifier", question(1, "Deploy now?", ["Yes", "No"]), question(1, "Deploy later?", ["Yes", "No"]), "uncarried"],
  ["English added negation", question(1, "Deploy now?", ["Yes", "No"]), question(1, "Don't deploy now?", ["Yes", "No"]), "uncarried"],
  ["Japanese changed question", question(1, "どこに保存？", ["サーバー", "ファイル"]), question(1, "何を保存？", ["サーバー", "ファイル"]), "uncarried"],
  ["Japanese changed day", question(1, "今夜保存？", ["サーバー", "ファイル"]), question(1, "明朝保存？", ["サーバー", "ファイル"]), "uncarried"],
  ["Japanese added negation", question(1, "データベースに保存しますか", ["はい", "いいえ"]), question(1, "データベースに保存しませんか", ["はい", "いいえ"]), "uncarried"],

  // carry: ordinary small rewords that the 0.8 similarity fallback carried before the fold.
  ["old 0.8 typo English", question(1, "Which storage?", ["Server", "File"]), question(1, "Which storagr?", ["Server", "File"]), "carry"],
  ["old 0.8 typo English middle", question(1, "Which storage?", ["Server", "File"]), question(1, "Which stotage?", ["Server", "File"]), "carry"],
  ["old 0.8 English word order", question(1, "Which storage should I use?", ["Server", "File"]), question(1, "Which storage I should use?", ["Server", "File"]), "carry"],
  ["old 0.8 English added word", question(1, "Which storage?", ["Server", "File"]), question(1, "Which storage now?", ["Server", "File"]), "carry"],
  ["old 0.8 typo Chinese", question(1, "数据库用哪个？", ["内存", "SQLite"]), question(1, "数据库用哪各？", ["内存", "SQLite"]), "carry"],
  ["old 0.8 Chinese added word", question(1, "数据库用哪个？", ["内存", "SQLite"]), question(1, "数据库用哪个好？", ["内存", "SQLite"]), "carry"],
  ["old 0.8 Chinese 哪 and 哪里", question(1, "数据库放哪？", ["内存", "SQLite"]), question(1, "数据库放哪里？", ["内存", "SQLite"]), "carry"],
  ["old 0.8 typo Japanese", question(1, "どこに保存しますか", ["サーバー", "ファイル"]), question(1, "どこに保存しまか", ["サーバー", "ファイル"]), "carry"],
  ["old 0.8 Japanese word order", question(1, "データベースに今日保存しますか", ["サーバー", "ファイル"]), question(1, "今日データベースに保存しますか", ["サーバー", "ファイル"]), "carry"],
  ["old 0.8 Japanese trailing particle", question(1, "どこに保存しますか", ["サーバー", "ファイル"]), question(1, "どこに保存しますかね", ["サーバー", "ファイル"]), "carry"],
  ["English which ones", question(1, "Which ones?", ["Server", "File"]), question(1, "Which?", ["Server", "File"]), "carry"],

  // carry: words that look like negations but are not (非常 / 特别 / 无论 / 未来 / 不错).
  ["Chinese 非常 is not a negation", question(1, "这个方案非常确定可以发布吗？", ["是", "否"]), question(1, "这个方案确定可以发布吗？", ["是", "否"]), "carry"],
  ["Chinese 特别 is not a negation", question(1, "特别重要的配置需要保存吗？", ["是", "否"]), question(1, "重要的配置需要保存吗？", ["是", "否"]), "carry"],
  ["Chinese 无论 is not a negation", question(1, "无论什么时候发布都可以吗？", ["是", "否"]), question(1, "什么时候发布都可以吗？", ["是", "否"]), "carry"],
  ["Chinese 未来 is not a negation", question(1, "未来的计划现在可以保存吗？", ["是", "否"]), question(1, "计划现在可以保存吗？", ["是", "否"]), "carry"],
  ["Chinese 不错 is not a negation", question(1, "不错的方案可以发布吗？", ["是", "否"]), question(1, "方案可以发布吗？", ["是", "否"]), "carry"],

  // uncarried: negations added with other spellings, changed digits, and Japanese prohibitions.
  ["English added negation shan't", question(1, "Should we deploy to production now?", ["Yes", "No"]), question(1, "Shan't we deploy to production now?", ["Yes", "No"]), "uncarried"],
  ["English added negation needn't", question(1, "We need to deploy the release now?", ["Yes", "No"]), question(1, "We needn't deploy the release now?", ["Yes", "No"]), "uncarried"],
  ["English added negation mightn't", question(1, "We might deploy now?", ["Yes", "No"]), question(1, "We mightn't deploy now?", ["Yes", "No"]), "uncarried"],
  ["Chinese digits changed", question(1, "端口用 8080？", ["是", "否"]), question(1, "端口用 8081？", ["是", "否"]), "uncarried"],
  ["English digits changed", question(1, "Port 80?", ["Yes", "No"]), question(1, "Port 81?", ["Yes", "No"]), "uncarried"],
  ["Japanese digits changed", question(1, "ポート8080？", ["はい", "いいえ"]), question(1, "ポート8081？", ["はい", "いいえ"]), "uncarried"],
  ["English time digit changed", question(1, "Deploy at 9?", ["Yes", "No"]), question(1, "Deploy at 8?", ["Yes", "No"]), "uncarried"],
  ["Japanese prohibition na", question(1, "保存する？", ["はい", "いいえ"]), question(1, "保存するな", ["はい", "いいえ"]), "uncarried"],
  ["Japanese negative zu", question(1, "データベースに保存する？", ["はい", "いいえ"]), question(1, "データベースに保存せず？", ["はい", "いいえ"]), "uncarried"],
  ["Japanese negative mai", question(1, "明日データベースに保存する？", ["はい", "いいえ"]), question(1, "明日データベースに保存するまい？", ["はい", "いいえ"]), "uncarried"],
  ["Japanese negative nu", question(1, "この設定のことを知る？", ["はい", "いいえ"]), question(1, "この設定のことを知らぬ？", ["はい", "いいえ"]), "uncarried"],
  ["Chinese traditional negation", question(1, "這個檔案有沒有保存的問題？", ["是", "否"]), question(1, "這個檔案有保存的問題？", ["是", "否"]), "uncarried"],

  // changed: the stem is the same, the option texts are not. No letter is guessed.
  ["one option reworded", question(1, "Storage?", ["Server", "File"]), question(1, "Storage?", ["Server", "Disk"]), "changed"],
  ["option added", question(1, "Storage?", ["Server", "File"]), question(1, "Storage?", ["Server", "File", "Cache"]), "changed"],
  ["option removed", question(1, "Storage?", ["Server", "File", "Cache"]), question(1, "Storage?", ["Server", "File"]), "changed"],
  ["letter set changed", question(1, "Storage?", ["Server", "File"]), question(1, "Storage?", ["Server", "Disk"]), "changed"],
  ["two options reworded", question(1, "Storage?", ["Server", "File", "Cache"]), question(1, "Storage?", ["Host", "File", "Disk"]), "changed"],
  ["option texts swapped", question(1, "Storage?", ["Server", "File"]), question(1, "Storage?", ["File", "Server"]), "changed"],
  ["CJK option reworded", question(1, "存储？", ["服务器", "文件"]), question(1, "存储？", ["服务器", "磁盘"]), "changed"],
  ["Japanese option reworded", question(1, "保存先？", ["サーバー", "ファイル"]), question(1, "保存先？", ["サーバー", "ディスク"]), "changed"],
  ["number ten option reworded", question(10, "Storage?", ["Server", "File"]), question(10, "Storage?", ["Server", "Disk"]), "changed"],

  // skip: neither the stem nor the option texts are equal. This is another question.
  ["different number", question(1, "Storage?", ["Server", "File"]), question(2, "Storage?", ["Server", "File"]), "skip"],
  ["different stem and options", question(1, "Storage?", ["Server", "File"]), question(1, "Colour?", ["Red", "Blue"]), "skip"],
  ["one shared option, different stem", question(1, "Storage?", ["Server", "File"]), question(1, "Colour?", ["Server", "Blue"]), "skip"],
  ["one shared option word, different stem", question(1, "Which storage?", ["Server", "File"]), question(1, "Which region?", ["Server", "EU"]), "skip"],
  ["different numbers ten and one", question(10, "Storage?", ["Server", "File"]), question(1, "Storage?", ["Server", "File"]), "skip"],
  ["letter renamed, different stem", question(1, "Storage?", ["Server", "File"]), question(1, "Where?", ["Server", "Disk"]), "skip"],
  ["option added, different stem", question(1, "Storage?", ["Server", "File"]), question(1, "Where?", ["Server", "File", "Cache"]), "skip"],
  ["CJK different stem and options", question(1, "存储？", ["服务器", "文件"]), question(1, "颜色？", ["红色", "蓝色"]), "skip"],
  ["Japanese different stem and options", question(1, "保存先？", ["サーバー", "ファイル"]), question(1, "色？", ["赤", "青"]), "skip"],
];

for (const [name, oldQuestion, newQuestion, expected] of pairs) {
  test(`matching: ${name} -> ${expected}`, () => {
    // The old card holds one answer, so a question that is not carried has something to lose.
    const draft = { ...emptyDraft(), choices: { 0: "A" } };
    const result = rephrase.carryRephraseAnswers([oldQuestion], draft, optionSet(newQuestion));
    const outcome = result.carried.length ? "carry"
      : result.changed.length ? "changed"
      : result.uncarried.length ? "uncarried" : "skip";
    assert.equal(outcome, expected);
    assert.equal(result.matched, expected !== "skip");
    if (expected === "changed") assert.ok(result.changed[0].letters.length > 0);
    if (expected === "skip") assert.deepEqual(result.changed, []);
    if (expected === "uncarried") {
      assert.deepEqual(result.choices, {});
      assert.deepEqual(result.changed, []);
    }
  });
}

test("the stem rule accepts equality and a small reword, not a different question", () => {
  assert.equal(rephrase.rephraseStemsMatch("Storage?", "Storage"), true);
  assert.equal(rephrase.rephraseStemsMatch("Which storage?", "Which storages?"), true);
  assert.equal(rephrase.rephraseStemsMatch("Storage?", "Region?"), false);
  assert.equal(rephrase.rephraseStemsMatch("", ""), true);
  assert.equal(rephrase.rephraseStemsMatch("", "Storage?"), false);
  assert.ok(rephrase.rephraseStemSimilarity("Which storage?", "Which storages?") >= rephrase.REPHRASE_STEM_SIMILARITY_MIN);
  assert.ok(rephrase.rephraseStemSimilarity("Storage?", "Region?") < rephrase.REPHRASE_STEM_SIMILARITY_MIN);
});

test("copula and polite verb endings never fold to the same stem", () => {
  for (const noun of ["本番", "保存", "削除", "公開", "設定", "確認", "送信", "更新"]) {
    assert.equal(rephrase.rephraseStemsMatch(`${noun}ですか`, `${noun}しますか`), false, `${noun}ですか / ${noun}しますか`);
    assert.equal(rephrase.rephraseStemsMatch(`${noun}ですか`, `${noun}する？`), false, `${noun}ですか / ${noun}する？`);
  }
  assert.equal(rephrase.rephraseStemsMatch("どこですか", "どこ"), true, "a bare stem still matches a copula");
  assert.equal(rephrase.rephraseStemsMatch("保存？", "保存しますか"), true, "a bare stem still matches a verb stem");
});

test("small-word matching still requires every option letter to match", () => {
  const draft = { ...emptyDraft(), choices: { 0: "B" }, notes: { 0: "keep" } };
  const result = rephrase.carryRephraseAnswers(
    [question(1, "数据库用哪个？", ["内存", "SQLite"])],
    draft,
    optionSet(question(1, "数据库用哪一个？", ["内存", "MySQL"])),
  );
  assert.equal(result.carried.length, 0);
  assert.deepEqual(result.changed.map(entry => entry.number), [1]);
  assert.deepEqual(result.choices, {});
  assert.deepEqual(result.notes, {});
});

const smallWordPairs = [
  ["Chinese", question(1, "数据库用哪个？", ["内存", "SQLite"]), question(1, "数据库用哪一个？", ["内存", "SQLite"])],
  ["English", question(1, "Which storage?", ["Server", "File"]), question(1, "Which storage, please?", ["Server", "File"])],
  ["Japanese", question(1, "どこに保存？", ["サーバー", "ファイル"]), question(1, "どこに保存しますか", ["サーバー", "ファイル"])],
];

for (const [language, oldQuestion, newQuestion] of smallWordPairs) {
  test(`${language}: a small-word restatement carries the answer and the note`, () => {
    const draft = { ...emptyDraft(), choices: { 0: "B" }, notes: { 0: "keep this note" } };
    const result = rephrase.carryRephraseAnswers([oldQuestion], draft, optionSet(newQuestion));
    assert.deepEqual(result.choices, { 0: "B" });
    assert.deepEqual(result.notes, { 0: "keep this note" });
    assert.deepEqual(result.carried.map(entry => [entry.number, entry.letters, entry.applied]), [[1, ["B"], true]]);
  });

  test(`${language}: a small-word restatement carries the Other draft open and unconfirmed`, () => {
    const draft = { ...emptyDraft(), customDrafts: { 0: "my own words" } };
    const result = rephrase.carryRephraseAnswers([oldQuestion], draft, optionSet(newQuestion));
    assert.deepEqual(result.customDrafts, { 0: "my own words" });
    assert.deepEqual(result.customOpen, { 0: true });
    assert.deepEqual(result.choices, {});
  });

  test(`${language}: a small-word restatement carries a confirmed written answer as open text`, () => {
    const draft = { ...emptyDraft(), customConfirmed: { 0: "written and confirmed" } };
    const result = rephrase.carryRephraseAnswers([oldQuestion], draft, optionSet(newQuestion));
    assert.deepEqual(result.customDrafts, { 0: "written and confirmed" });
    assert.deepEqual(result.customOpen, { 0: true });
    assert.deepEqual(result.choices, {});
  });
}

test("a question that changed with nothing answered is not reported as lost", () => {
  const result = rephrase.carryRephraseAnswers(
    [question(1, "Storage?", ["Server", "File"])], emptyDraft(), optionSet(question(1, "Region?", ["Server", "File"])),
  );
  assert.deepEqual(result.uncarried, []);
  assert.equal(result.matched, false);
});

test("matching pairs by the number shown on the card, not by position", () => {
  const oldQuestions = [
    question(1, "Storage?", ["Server", "File"]),
    question(2, "Queue?", ["New", "Old"]),
  ];
  const result = rephrase.carryRephraseAnswers(
    oldQuestions,
    emptyDraft(),
    optionSet(question(2, "Queue?", ["New", "Old"]), question(1, "Storage?", ["Server", "File"])),
  );
  assert.deepEqual(result.carried.map(entry => [entry.number, entry.newIndex]), [[2, 0], [1, 1]]);
});

test("empty sets match nothing", () => {
  const result = rephrase.carryRephraseAnswers([], emptyDraft(), optionSet());
  assert.equal(result.matched, false);
  assert.deepEqual(result.carried, []);
  assert.deepEqual(result.changed, []);
  assert.deepEqual(result.uncarried, []);
  assert.deepEqual(result.skipped, []);
});

/* ---------------------------------------------------------------------------------------
 * Session integration: the request message, the 10-minute window, one-shot carry, the
 * new card's own draft winning, and the ledger staying empty.
 * ------------------------------------------------------------------------------------- */

function fixture(t) {
  const h = createToolHarness("web", { agents: { a: { status: "idle" }, b: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const data = {};
  s.setAnswerDraftStore({ read: key => data[key], write: (key, value) => { data[key] = value; } });
  t.after(() => s.setAnswerDraftStore(null));
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push({ agentId, text }); });
  return { h, s, sent };
}

async function requestOnCard(s, at = 10, detail = "what is the difference between B and C?", language = "en") {
  s.publishAssistantReply("a", { at, text: CARD });
  s.choose("a", 0, "B");
  s.setNote("a", 0, "keep this");
  s.choose("a", 2, "A");
  const result = await s.sendRephraseRequest("a", at, detail, language);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

test("the request is an ordinary message, keeps the draft, and carries into the new card", async t => {
  const { s, sent } = fixture(t);
  const result = await requestOnCard(s);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].agentId, "a");
  assert.equal(sent[0].text, "Please restate Q2: what is the difference between B and C?");
  const old = s.getOptionSessionAt("a", 10);
  assert.equal(old.sendState, "idle", "the card is not put into a send state");
  assert.equal(old.rephrasePendingAt !== undefined, true);

  // The host echoes the message like any other user message.
  s.publishUserMessage("a", 11, result.text);
  const waiting = s.getOptionSessionAt("a", 10);
  assert.equal(waiting.readOnly, true, "an ordinary message makes the old card read-only");
  assert.equal(waiting.followupStatus, "waiting", "the draft is kept for Continue answering");
  assert.equal(waiting.choices[0], "B");
  assert.equal(waiting.choices[2], "A");
  assert.equal(waiting.notes[0], "keep this");

  s.publishAssistantReply("a", { at: 20, text: RESTATED });
  const next = s.getOptionSessionAt("a", 20);
  assert.deepEqual(next.choices, { 0: "B", 2: "A" });
  assert.equal(next.notes[0], "keep this");
  assert.equal(next.customDrafts[1], undefined, "the changed question is not guessed at");
  assert.deepEqual(next.rephrase.carried.map(entry => entry.number).sort(), [1, 3]);
  assert.deepEqual(next.rephrase.changed.map(entry => entry.number), [2]);
  assert.deepEqual(next.rephrase.changed[0].letters, ["A", "B"]);
  assert.equal(next.sendState, "idle");
  assert.equal(sent.length, 1, "carrying never sends anything");
});

test("the ledger records no decision for the restatement message", () => {
  const message = rephrase.formatRephraseMessage("en", 2, "what is the difference between B and C?");
  const rows = ledger.decisionsFromExchange({
    replyText: CARD, messageText: message, at: 11, agentId: "a", title: null, messageId: null,
  });
  assert.deepEqual(rows, []);
  // Sibling case: the same fixture does record a real answer, so the empty result is not dead.
  const answered = ledger.decisionsFromExchange({
    replyText: CARD, messageText: "1B 3A", at: 11, agentId: "a", title: null, messageId: null,
  });
  assert.deepEqual(answered.map(row => [row.question, row.letter]), [[1, "B"], [3, "A"]]);
});

test("a detail that looks like an answer is refused before the host sees it", async t => {
  const { s, sent } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: CARD });
  const result = await s.sendRephraseRequest("a", 10, "2B 是什么意思", "en");
  assert.deepEqual(result, { ok: false, reason: "answerShape" });
  assert.equal(sent.length, 0);
  assert.equal(s.getOptionSessionAt("a", 10).rephrasePendingAt, undefined);
});

test("the 10-minute window starts when the host accepts the request", async t => {
  const { s } = fixture(t);
  let now = 1_000_000;
  s.__setRephraseClockForTests(() => now);
  t.after(() => s.__setRephraseClockForTests(null));
  await requestOnCard(s);
  now += rephrase.REPHRASE_WINDOW_MS;
  s.publishAssistantReply("a", { at: 20, text: RESTATED });
  assert.deepEqual(s.getOptionSessionAt("a", 20).choices, { 0: "B", 2: "A" }, "the last millisecond still counts");

  const second = fixture(t);
  let later = 1_000_000;
  second.s.__setRephraseClockForTests(() => later);
  t.after(() => second.s.__setRephraseClockForTests(null));
  await requestOnCard(second.s);
  later += rephrase.REPHRASE_WINDOW_MS + 1;
  second.s.publishAssistantReply("a", { at: 20, text: RESTATED });
  assert.deepEqual(second.s.getOptionSessionAt("a", 20).choices, {}, "past the window nothing is carried");
  assert.equal(second.s.getOptionSessionAt("a", 20).rephrase, undefined);
});

test("a request never crosses conversations or reaches an older card", async t => {
  const { s } = fixture(t);
  await requestOnCard(s);
  s.publishAssistantReply("b", { at: 20, text: RESTATED });
  assert.deepEqual(s.getOptionSessionAt("b", 20).choices, {});
  assert.equal(s.getOptionSessionAt("b", 20).rephrase, undefined);
  assert.equal(s.getOptionSessionAt("a", 20), null, "only a later reply on the same agent qualifies");
});

test("only the first later card consumes the request", async t => {
  const { s } = fixture(t);
  await requestOnCard(s);
  s.publishAssistantReply("a", { at: 20, text: RESTATED });
  assert.deepEqual(s.getOptionSessionAt("a", 20).choices, { 0: "B", 2: "A" });
  s.publishAssistantReply("a", { at: 30, text: RESTATED });
  assert.deepEqual(s.getOptionSessionAt("a", 30).choices, {});
  assert.equal(s.getOptionSessionAt("a", 30).rephrase, undefined);
});

test("an unrelated reply does not consume the request; the next matching card still carries", async t => {
  const { s } = fixture(t);
  await requestOnCard(s);
  s.publishAssistantReply("a", { at: 20, text: UNRELATED });
  assert.deepEqual(s.getOptionSessionAt("a", 20).choices, {});
  assert.equal(s.getOptionSessionAt("a", 20).rephrase, undefined);
  s.publishAssistantReply("a", { at: 30, text: RESTATED });
  assert.deepEqual(s.getOptionSessionAt("a", 30).choices, { 0: "B", 2: "A" });
});

test("same numbers and options on a different question carry nothing and are named", async t => {
  const { s } = fixture(t);
  await requestOnCard(s);
  s.publishAssistantReply("a", { at: 20, text: OTHER_CARD });
  const next = s.getOptionSessionAt("a", 20);
  assert.deepEqual(next.choices, {}, "no letter is preselected on a question that changed");
  assert.deepEqual(next.notes, {});
  assert.equal(s.answerText("a", 20), null);
  assert.deepEqual(next.rephrase.carried, []);
  assert.deepEqual(next.rephrase.changed, []);
  assert.deepEqual(next.rephrase.uncarried, [1, 3]);
  // The first later card consumes the request, whatever the outcome; a later card gets none.
  s.publishAssistantReply("a", { at: 30, text: RESTATED });
  assert.deepEqual(s.getOptionSessionAt("a", 30).choices, {});
  assert.equal(s.getOptionSessionAt("a", 30).rephrase, undefined);
});

test("the product send gate refuses a full-width answer shape in the typed detail", async t => {
  const { s, sent } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: CARD });
  const result = await s.sendRephraseRequest("a", 10, "１Ａ ２Ｂ", "en");
  assert.deepEqual(result, { ok: false, reason: "answerShape" });
  assert.equal(sent.length, 0);
});

test("a request on a card that a newer reply already replaced is refused", async t => {
  const { s, sent } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: CARD });
  s.publishAssistantReply("a", { at: 20, text: RESTATED });
  const result = await s.sendRephraseRequest("a", 10, "", "en");
  assert.deepEqual(result, { ok: false, reason: "unavailable" });
  assert.equal(sent.length, 0);
});

test("the queue card's gate blocks the request before anything is sent", async t => {
  const { s, sent } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: CARD });
  assert.deepEqual(await s.sendRephraseRequest("a", 10, "", "en", { blocked: "running", isCurrent: () => true }),
    { ok: false, reason: "unavailable" });
  assert.deepEqual(await s.sendRephraseRequest("a", 10, "", "en", { blocked: "archived", isCurrent: () => true }),
    { ok: false, reason: "unavailable" });
  assert.deepEqual(await s.sendRephraseRequest("a", 10, "", "en", { blocked: null, isCurrent: () => false }),
    { ok: false, reason: "unavailable" });
  assert.equal(sent.length, 0);
  const allowed = await s.sendRephraseRequest("a", 10, "", "en", { blocked: null, isCurrent: () => true });
  assert.equal(allowed.ok, true);
  assert.equal(sent.length, 1);
});

test("the new card's own draft wins over a carried answer", async t => {
  const h = createToolHarness("web", { agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const data = {};
  s.setAnswerDraftStore({ read: key => data[key], write: (key, value) => { data[key] = value; } });
  t.after(() => s.setAnswerDraftStore(null));
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push({ agentId, text }); });
  s.publishAssistantReply("a", { at: 10, text: CARD });
  s.choose("a", 0, "B");
  s.setNote("a", 0, "old note");
  s.choose("a", 2, "A");
  await s.sendRephraseRequest("a", 10, "", "en");
  data[s.answerDraftKey("a", 20)] = {
    schema: 1, choices: { 0: "A" }, customDrafts: {}, customOpen: {}, activeQuestion: 0, replyText: RESTATED,
  };
  s.publishAssistantReply("a", { at: 20, text: RESTATED });
  const next = s.getOptionSessionAt("a", 20);
  assert.equal(next.choices[0], "A", "the reader's newer draft keeps Q1");
  assert.equal(next.notes[0], undefined);
  assert.equal(next.choices[2], "A", "Q3 was untouched and is carried");
  assert.deepEqual(next.rephrase.carried.map(entry => entry.number), [3]);
});

test("an unconfirmed Other text is carried open and unconfirmed", async t => {
  const h = createToolHarness("web", { agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  s.setOptionSender(async () => {});
  s.publishAssistantReply("a", { at: 10, text: CARD });
  s.openCustom("a", 0, 10);
  s.setCustomDraft("a", 0, "half-typed thought", 10);
  await s.sendRephraseRequest("a", 10, "", "en");
  s.publishAssistantReply("a", { at: 20, text: RESTATED });
  const next = s.getOptionSessionAt("a", 20);
  assert.equal(next.customDrafts[0], "half-typed thought");
  assert.equal(next.customOpen[0], true);
  assert.equal(next.customConfirmed[0], undefined);
  assert.equal(next.choices[0], undefined);
});

test("a confirmed written answer becomes an open, unconfirmed draft", async t => {
  const h = createToolHarness("web", { agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  s.setOptionSender(async () => {});
  s.publishAssistantReply("a", { at: 10, text: CARD });
  s.openCustom("a", 0, 10);
  s.setCustomDraft("a", 0, "written but never sent", 10);
  assert.equal(s.confirmCustom("a", 0, 10), "confirmed");
  await s.sendRephraseRequest("a", 10, "", "en");
  s.publishAssistantReply("a", { at: 20, text: RESTATED });
  const next = s.getOptionSessionAt("a", 20);
  assert.equal(next.customDrafts[0], "written but never sent");
  assert.equal(next.customOpen[0], true);
  assert.equal(next.customConfirmed[0], undefined, "the written answer is not auto-confirmed");
  assert.equal(next.choices[0], undefined);
});

test("a failed send leaves no request and keeps the card editable", async t => {
  const h = createToolHarness("web", { agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  s.setOptionSender(async () => { throw new Error("offline"); });
  s.publishAssistantReply("a", { at: 10, text: CARD });
  const result = await s.sendRephraseRequest("a", 10, "", "en");
  assert.deepEqual(result, { ok: false, reason: "send" });
  const card = s.getOptionSessionAt("a", 10);
  assert.equal(card.rephrasePendingAt, undefined);
  assert.equal(card.readOnly, false);
  s.publishAssistantReply("a", { at: 20, text: RESTATED });
  assert.deepEqual(s.getOptionSessionAt("a", 20).choices, {});
});

const ZH_OLD_CARD = `1) 数据库用哪个？
A 内存
B SQLite

2) 端口用哪个？
A 8080
B 9090

Reply with a letter for each.`;

const ZH_SMALL_WORD_CARD = `1) 数据库用哪一个？
A 内存
B SQLite

2) 端口用哪一个？
A 8080
B 9090

Reply with a letter for each.`;

test("a Chinese small-word restatement brings answers, notes and written text onto the new card", async t => {
  const { s, sent } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: ZH_OLD_CARD });
  s.choose("a", 0, "B");
  s.setNote("a", 0, "内存太小");
  s.openCustom("a", 1, 10);
  s.setCustomDraft("a", 1, "自定义端口", 10);
  assert.equal(s.confirmCustom("a", 1, 10), "confirmed");
  const result = await s.sendRephraseRequest("a", 10, "", "zh-CN");
  assert.equal(result.ok, true, JSON.stringify(result));
  s.publishAssistantReply("a", { at: 20, text: ZH_SMALL_WORD_CARD });
  const next = s.getOptionSessionAt("a", 20);
  assert.equal(next.choices[0], "B");
  assert.equal(next.notes[0], "内存太小");
  assert.equal(next.customDrafts[1], "自定义端口");
  assert.equal(next.customOpen[1], true);
  assert.equal(next.customConfirmed[1], undefined, "the written answer is not auto-confirmed");
  assert.deepEqual(next.rephrase.carried.map(entry => entry.number).sort(), [1, 2]);
  assert.deepEqual(next.rephrase.uncarried, []);
  assert.equal(sent.length, 1, "carrying never sends anything");
});

test("no request means no carry, and a reload has no request to replay", async t => {
  const { s } = fixture(t);
  s.publishAssistantReply("a", { at: 10, text: CARD });
  s.choose("a", 0, "B");
  s.publishAssistantReply("a", { at: 20, text: RESTATED });
  assert.deepEqual(s.getOptionSessionAt("a", 20).choices, {});
  assert.equal(s.getOptionSessionAt("a", 20).rephrase, undefined);
});

const stemSamples = {
  zh: {
    carry: [
      ["数据库用哪个？", "数据库用哪一个？"],
      ["数据库用哪个？", "数据库用哪个好？"],
      ["不时发布更新吗？", "发布更新吗？"],
      ["今天晚上发布？", "今天晚上发布吗？"],
      ["这个方案非常确定可以发布吗？", "这个方案确定可以发布吗？"],
      ["只保存配置吗？", "仅保存配置吗？"],
      ["这两个方案有什么区别吗？", "这两个方案有什么差别吗？"],
      ["现在发布到生产环境吗？", "发布到生产环境吗？"],
      ["这个特别的功能可以关闭吗？", "这个特殊的功能可以关闭吗？"],
      ["这个类别的配置可以删除吗？", "这个类型的配置可以删除吗？"],
      ["别的方式可以保存配置吗？", "其他方式可以保存配置吗？"],
      ["其他方式可以保存配置吗？", "其它方式可以保存配置吗？"],
      ["其他方式可以保存配置吗？", "其余方式可以保存配置吗？"],
      ["其他方式怎么选？", "其它方式怎么选？"],
      ["其他方式怎么选？", "其余方式怎么选？"],
      ["僅保存配置嗎？", "只保存配置嗎？"],
    ],
    block: [
      ["过滤这些日志吗？", "不过滤这些日志吗？"],
      ["发布这个版本？", "禁止发布这个版本？"],
      ["发布这个版本吗？", "无意发布这个版本吗？"],
      ["上午发布到生产环境？", "下午发布到生产环境？"],
      ["数据库用哪个？", "数据库用哪个版？"],
      ["旧版本可以发布吗？", "新版本可以发布吗？"],
      ["只保存配置？", "保存配置？"],
      ["部署到生产环境吗？", "明天部署到生产环境吗？"],
      ["别保存这个配置吗？", "保存这个配置吗？"],
    ],
  },
  en: {
    carry: [
      ["Which storage?", "Which storage, please?"],
      ["Which storage?", "Which storage now?"],
      ["Which storage?", "Which storagr?"],
      ["Deploy to production?", "Deploy to production now?"],
      ["Which should I pick?", "Which one should I pick?"],
    ],
    block: [
      ["Deploy now?", "Don't deploy now?"],
      ["Deploy to production?", "Deploy to production tomorrow?"],
      ["Deploy the release next week?", "Deploy the release last week?"],
      ["Should we deploy to production now?", "Shan't we deploy to production now?"],
      ["Ship version 2?", "Ship version 3?"],
      ["Deploy next Friday?", "Deploy this Friday?"],
    ],
  },
  ja: {
    carry: [
      ["どこに保存？", "どこに保存しますか"],
      ["保存しますか", "保存しますかな"],
      ["この設定は必要？", "この設定は必要な？"],
      ["データベースに保存しますか", "データベースに必ず保存しますか"],
      ["来ますか", "くる？"],
      ["行く？", "行きますか"],
      ["いずれの設定を保存しますか", "どの設定を保存しますか"],
      ["どのバージョン？", "どの版？"],
      ["ヴァージョンは？", "版は？"],
    ],
    block: [
      ["保存する？", "保存するな"],
      ["保存しますか", "今夜保存しますか"],
      ["来週このビルドをリリースしますか", "先週このビルドをリリースしますか"],
      ["午前にこの設定を保存しますか", "午後にこの設定を保存しますか"],
      ["データベースに保存しますか", "データベースに保存しませんか"],
      ["本番ですか", "本番しますか"],
    ],
  },
};

for (const [language, groups] of Object.entries(stemSamples)) {
  test(`${language}: representative restatements still carry`, () => {
    assert.ok(groups.carry.length >= 5);
    for (const [left, right] of groups.carry) {
      assert.equal(rephrase.rephraseStemsMatch(left, right), true, `${left} / ${right}`);
    }
  });
  test(`${language}: representative meaning changes do not carry`, () => {
    assert.ok(groups.block.length >= 5);
    for (const [left, right] of groups.block) {
      assert.equal(rephrase.rephraseStemsMatch(left, right), false, `${left} / ${right}`);
    }
  });
}

test("the fixed reask corpus matches every labeled pair", () => {
  const corpus = JSON.parse(readFileSync(join(root, "test/fixtures/reask-corpus.json"), "utf8"));
  const counts = { "应带": 0, "不应带": 0, "已知会误配": 0 };
  assert.equal(corpus.pairs.length, 217);
  for (const row of corpus.pairs) {
    assert.ok(row.reason, row.id);
    const got = rephrase.rephraseStemsMatch(row.left, row.right);
    counts[row.label] += 1;
    if (row.label === "不应带") assert.equal(got, false, row.id);
    else assert.equal(got, true, `${row.id} (${row.label})`);
  }
  assert.deepEqual(counts, { "应带": 95, "不应带": 119, "已知会误配": 3 });
});

test("short synonym stems carry on the folded form and on the similarity path", () => {
  for (const [left, right] of [
    ["其他方式怎么选？", "其它方式怎么选？"],
    ["其他方式怎么选？", "其余方式怎么选？"],
    ["只保存配置吗？", "仅保存配置吗？"],
    ["僅保存配置嗎？", "只保存配置嗎？"],
    ["どのバージョン？", "どの版？"],
    ["ヴァージョンは？", "版は？"],
  ]) {
    assert.equal(rephrase.rephraseStemsMatch(left, right), true, `${left} / ${right}`);
  }
  assert.ok(rephrase.rephraseStemSimilarity("其他方式怎么选？", "其它方式怎么选？") >= rephrase.REPHRASE_STEM_SIMILARITY_MIN);
  assert.ok(rephrase.rephraseStemSimilarity("ヴァージョンは？", "版は？") >= rephrase.REPHRASE_STEM_SIMILARITY_MIN);
  // The old-versus-new, negation and time guards still run before any folding.
  assert.equal(rephrase.rephraseStemsMatch("旧版本可以发布吗？", "新版本可以发布吗？"), false);
  assert.equal(rephrase.rephraseStemsMatch("其他方式怎么选？", "其他方式不要怎么选？"), false);
  assert.equal(rephrase.rephraseStemsMatch("其他方式怎么选？", "明天其他方式怎么选？"), false);
});
