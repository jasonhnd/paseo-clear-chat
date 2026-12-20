const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const recall = tsModules.load(join(repositoryRoot, "shared/decision-recall.ts"));
const serverRecall = tsModules.load(join(repositoryRoot, "server/decision-recall.ts"));

const NOW = Date.UTC(2026, 11, 1, 9, 0);
const DAY = 24 * 60 * 60 * 1000;

function question(text, options) {
  return { text, options: options.map((value, index) => ({ letter: "ABCDEFGH"[index], text: value })) };
}

function row(overrides = {}) {
  const cardQuestion = overrides.cardQuestion ?? question("Which plan?", ["Basic", "Pro", "Team", "Enterprise"]);
  return {
    at: NOW - DAY,
    agentId: "talk-a",
    project: "/work/project",
    title: "Plan talk",
    letter: "B",
    optionText: "Pro",
    note: null,
    unmatched: false,
    cardQuestion,
    ...overrides,
  };
}

function query(overrides = {}) {
  return {
    project: "/work/project",
    agentId: "talk-now",
    at: NOW,
    question: question("Which plan?", ["Basic", "Pro", "Team", "Enterprise"]),
    ...overrides,
  };
}

test("question matching ignores numbering, case, width, whitespace and punctuation", () => {
  assert.equal(
    recall.normalizeRecallText("1) Which  PLAN？"),
    recall.normalizeRecallText("２、which plan"),
  );
  assert.equal(
    recall.normalizeRecallText("A1：Deploy where?"),
    recall.normalizeRecallText("deploy where"),
  );
  assert.notEqual(recall.normalizeRecallText("Deploy where?"), recall.normalizeRecallText("Deploy when?"));
  assert.equal(recall.isSameQuestion(
    question("1) Which PLAN?", ["Basic", "Pro"]),
    question("which plan", ["basic", "PRO"]),
  ), true);
});

test("option sets must share at least half of the larger set", () => {
  // 2 of 4: exactly half, matches.
  assert.equal(recall.isSameQuestion(
    question("Pick a plan", ["Basic", "Pro", "Team", "Enterprise"]),
    question("pick a plan", ["Basic", "Pro", "Hobby", "Startup"]),
  ), true);
  // 1 of 4: below half, no match.
  assert.equal(recall.isSameQuestion(
    question("Pick a plan", ["Basic", "Pro", "Team", "Enterprise"]),
    question("pick a plan", ["Basic", "Hobby", "Startup", "Free"]),
  ), false);
  // 2 of 6: half of the larger set is 3, no match even though every earlier option repeats.
  assert.equal(recall.isSameQuestion(
    question("Ship now?", ["Yes", "No"]),
    question("ship now", ["Yes", "No", "Later", "Never", "Ask", "Cancel"]),
  ), false);
  // A one-option side is never a card question.
  assert.equal(recall.isSameQuestion(question("Ship?", ["Yes"]), question("ship", ["Yes", "No"])), false);
});

test("a different project never matches, and a record without a project never matches", () => {
  const rows = [row()];
  assert.equal(recall.findPreviousDecision(rows, query({ project: "/work/other" }), { now: NOW }), null);
  assert.equal(recall.findPreviousDecision([row({ project: null })], query(), { now: NOW }), null);
  assert.equal(recall.findPreviousDecision([row({ project: undefined })], query(), { now: NOW }), null);
  assert.ok(recall.findPreviousDecision(rows, query(), { now: NOW }));
});

test("answers older than 90 days do not match, and the boundary day still does", () => {
  const boundary = row({ at: NOW - 90 * DAY });
  assert.ok(recall.findPreviousDecision([boundary], query(), { now: NOW }));
  const older = row({ at: NOW - 90 * DAY - 1 });
  assert.equal(recall.findPreviousDecision([older], query(), { now: NOW }), null);
  // A future record is not "last time" either.
  assert.equal(recall.findPreviousDecision([row({ at: NOW + 1 })], query(), { now: NOW }), null);
});

test("the most recent earlier answer wins", () => {
  const older = row({ at: NOW - 10 * DAY, letter: "A", optionText: "Basic" });
  const newer = row({ at: NOW - 2 * DAY, letter: "C", optionText: "Team" });
  const found = recall.findPreviousDecision([older, newer], query(), { now: NOW });
  assert.equal(found, newer);
});

test("an answer to this same reply is never presented as last time", () => {
  const own = row({ at: NOW, agentId: "talk-now" });
  assert.equal(recall.findPreviousDecision([own], query(), { now: NOW }), null);
  const newer = row({ at: NOW + 5_000, agentId: "talk-now" });
  assert.equal(recall.findPreviousDecision([newer], query(), { now: NOW }), null);
  // A different conversation at the same instant is a genuine earlier answer.
  const elsewhere = row({ at: NOW, agentId: "talk-other" });
  assert.ok(recall.findPreviousDecision([elsewhere], query({ at: NOW + 1 }), { now: NOW }));
});

test("an older answer in this same conversation still matches", () => {
  const earlier = row({ at: NOW - 5 * DAY, agentId: "talk-now" });
  assert.ok(recall.findPreviousDecision([earlier], query(), { now: NOW }));
});

test("unmatched records and records without the card question never match", () => {
  assert.equal(recall.findPreviousDecision([row({ unmatched: true })], query(), { now: NOW }), null);
  assert.equal(recall.findPreviousDecision([row({ cardQuestion: null })], query(), { now: NOW }), null);
  assert.equal(recall.findPreviousDecision([row({ optionText: null })], query(), { now: NOW }), null);
});

test("a different choice is compared by option text, not by letter", () => {
  assert.equal(recall.choiceDiffersFromLast("Pro", "Pro"), false);
  assert.equal(recall.choiceDiffersFromLast("Pro", " pro. "), false);
  assert.equal(recall.choiceDiffersFromLast("ＰＲＯ", "pro"), false);
  assert.equal(recall.choiceDiffersFromLast("Pro", "Basic"), true);
  // Same letter, different text: still a different answer.
  assert.equal(recall.choiceDiffersFromLast("Pro", "Premier"), true);
  assert.equal(recall.choiceDiffersFromLast("Pro", ""), false);
});

function fakeArchive(rows, options = {}) {
  let reads = 0;
  let revision = options.revision ?? 1;
  return {
    get decisionRevision() { return revision; },
    bump() { revision += 1; },
    get reads() { return reads; },
    async readDecisions() {
      reads += 1;
      if (options.fail) throw new Error("unreadable");
      return { decisions: rows, cacheError: options.cacheError === true };
    },
  };
}

test("the daemon builds a per-project index and re-reads only after the ledger changes", async () => {
  const archive = fakeArchive([row()]);
  const handle = serverRecall.createDecisionRecall({ archive, now: () => NOW });
  const input = {
    project: "/work/project",
    agentId: "talk-now",
    at: NOW,
    questions: [question("Which plan?", ["Basic", "Pro", "Team", "Enterprise"])],
  };
  const first = await handle(input);
  assert.equal(first.matches.length, 1);
  assert.equal(first.matches[0].questionIndex, 0);
  assert.equal(first.matches[0].letter, "B");
  assert.equal(first.matches[0].optionText, "Pro");
  assert.deepEqual(first.matches[0].options.map(option => option.text), ["Basic", "Pro", "Team", "Enterprise"]);
  assert.equal(archive.reads, 1);
  await handle(input);
  assert.equal(archive.reads, 1, "a second card open reuses the cached index");
  archive.bump();
  await handle(input);
  assert.equal(archive.reads, 2, "a decision write invalidates the index");
});

test("a symlinked spelling of the repository finds the stored root's decisions", async t => {
  const parent = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-recall-root-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const real = join(parent, "shop");
  fs.mkdirSync(real);
  const link = join(parent, "shop-link");
  try {
    fs.symlinkSync(real, link, "dir");
  } catch {
    t.skip("this platform cannot create a directory symlink");
    return;
  }
  const canonical = fs.realpathSync(real);
  const archive = fakeArchive([row({ project: "/work/shop-api", projectRoot: canonical })]);
  const handle = serverRecall.createDecisionRecall({ archive, now: () => NOW });
  const result = await handle({
    project: link,
    agentId: "talk-now",
    at: NOW,
    questions: [question("Which plan?", ["Basic", "Pro", "Team", "Enterprise"])],
  });
  assert.equal(result.matches.length, 1, "one directory under two spellings is one project");
});

test("a card with several questions is answered in one call and keyed by index", async () => {
  const archive = fakeArchive([
    row(),
    row({
      at: NOW - 3 * DAY,
      letter: "A",
      optionText: "Monday",
      cardQuestion: question("Which date?", ["Monday", "Tuesday"]),
    }),
  ]);
  const handle = serverRecall.createDecisionRecall({ archive, now: () => NOW });
  const result = await handle({
    project: "/work/project",
    agentId: "talk-now",
    at: NOW,
    questions: [
      question("Which plan?", ["Basic", "Pro"]),
      question("Which date?", ["Monday", "Tuesday"]),
      question("Which colour?", ["Red", "Blue"]),
    ],
  });
  assert.equal(archive.reads, 1);
  assert.deepEqual(result.matches.map(match => match.questionIndex), [0, 1]);
});

test("a failed ledger read is retried on the next card open", async () => {
  let reads = 0;
  const archive = {
    decisionRevision: 1,
    async readDecisions() {
      reads += 1;
      if (reads === 1) throw new Error("temporary");
      return { decisions: [row()], cacheError: false };
    },
  };
  const handle = serverRecall.createDecisionRecall({ archive, now: () => NOW, log: () => {} });
  const input = {
    project: "/work/project",
    agentId: "talk-now",
    at: NOW,
    questions: [question("Which plan?", ["Basic", "Pro", "Team", "Enterprise"])],
  };
  const first = await handle(input);
  assert.deepEqual(first.matches, []);
  const second = await handle(input);
  assert.equal(second.matches.length, 1, "a failed read is not cached");
  assert.equal(reads, 2);
});

test("an unreadable ledger answers no match and never throws", async () => {
  const throwing = serverRecall.createDecisionRecall({ archive: fakeArchive([], { fail: true }), now: () => NOW, log: () => {} });
  const failed = await throwing(query());
  assert.deepEqual(failed.matches, []);
  const corrupt = serverRecall.createDecisionRecall({ archive: fakeArchive([row()], { cacheError: true }), now: () => NOW, log: () => {} });
  const empty = await corrupt(query());
  assert.deepEqual(empty.matches, []);
});

// --- "This project": another conversation, same project, a related but different question ---

// The design's own example: the Han subject 数据库 and the product names in the options.
const dbCard = question("测试数据要不要用同一个数据库？", ["要，用 Postgres", "不要，用 SQLite"]);
const dbEarlier = question("数据库用哪个？", ["MySQL", "Postgres", "SQLite"]);

function related(overrides = {}) {
  return { project: "/work/project", agentId: "talk-now", questions: [dbCard], ...overrides };
}

test("a shared Han subject plus a shared product name tie two different questions in one project", () => {
  const earlier = row({ agentId: "talk-api", cardQuestion: dbEarlier, letter: "B", optionText: "Postgres" });
  const found = recall.findRelatedProjectDecisions([earlier], related(), { now: NOW });
  assert.equal(found.total, 1);
  assert.deepEqual(found.items, [earlier]);
});

test("a shared Latin word ties two different questions, with case and width folded", () => {
  const card = question("Which runtime should the queue use?", ["Node", "Bun"]);
  const earlierQuestion = question("Which runtime do the queue workers use?", ["Deno", "Node"]);
  for (const text of ["Node", "NODE", "ＮＯＤＥ", " node. "]) {
    const earlier = row({
      agentId: "talk-worker",
      cardQuestion: { text: earlierQuestion.text, options: earlierQuestion.options.map(option => option.letter === "B" ? { ...option, text } : option) },
      letter: "B",
      optionText: text.trim(),
    });
    assert.equal(recall.findRelatedProjectDecisions([earlier], related({ questions: [card] }), { now: NOW }).total, 1, text);
  }
});

test("options alone can tie two questions whose titles share nothing", () => {
  const card = question("Where should the queue live?", ["Postgres-backed", "Redis"]);
  const earlier = row({ agentId: "talk-api", cardQuestion: question("Which store for sessions?", ["Postgres", "Redis"]), optionText: "Postgres" });
  assert.equal(recall.findRelatedProjectDecisions([earlier], related({ questions: [card] }), { now: NOW }).total, 1);
});

test("a different project, a record without a project, this conversation and the same question never appear", () => {
  const base = { cardQuestion: dbEarlier, optionText: "Postgres" };
  assert.equal(recall.findRelatedProjectDecisions([row({ ...base, project: "/work/other" })], related(), { now: NOW }).total, 0, "other project");
  assert.equal(recall.findRelatedProjectDecisions([row({ ...base, project: null })], related(), { now: NOW }).total, 0, "no project");
  assert.equal(recall.findRelatedProjectDecisions([row({ ...base, agentId: "talk-now" })], related(), { now: NOW }).total, 0, "this conversation");
  // The same question belongs to "Last time", even when its options changed enough for that hint to stay silent.
  assert.equal(recall.findRelatedProjectDecisions([row({ ...base, cardQuestion: question("测试数据要不要用同一个数据库？", ["要", "不要"]) })], related(), { now: NOW }).total, 0, "same question");
  assert.equal(recall.findRelatedProjectDecisions([row({ ...base, cardQuestion: { ...dbCard, options: [{ letter: "A", text: "Maybe" }, { letter: "B", text: "Later" }] } })], related(), { now: NOW }).total, 0, "same title, other options");
});

test("unshowable, out-of-window and future rows never appear", () => {
  const base = { cardQuestion: dbEarlier, optionText: "Postgres" };
  assert.equal(recall.findRelatedProjectDecisions([row({ ...base, unmatched: true })], related(), { now: NOW }).total, 0);
  assert.equal(recall.findRelatedProjectDecisions([row({ ...base, cardQuestion: null })], related(), { now: NOW }).total, 0);
  assert.equal(recall.findRelatedProjectDecisions([row({ ...base, optionText: null })], related(), { now: NOW }).total, 0);
  assert.equal(recall.findRelatedProjectDecisions([row({ ...base, at: NOW - 90 * DAY - 1 })], related(), { now: NOW }).total, 0, "older than 90 days");
  assert.equal(recall.findRelatedProjectDecisions([row({ ...base, at: NOW - 90 * DAY })], related(), { now: NOW }).total, 1, "the boundary day still counts");
  assert.equal(recall.findRelatedProjectDecisions([row({ ...base, at: NOW + 1 })], related(), { now: NOW }).total, 0, "future");
});

test("question grammar and short words never tie two unrelated questions", () => {
  const stopCards = [
    [question("What should we choose?", ["One", "Two"]), question("What should I pick?", ["Three", "Four"])],
    [question("要不要用缓存？", ["是", "否"]), question("要不要部署？", ["好的", "不用"])],
    [question("Use sql for this?", ["One", "Two"]), question("Pick sql version", ["Three", "Four"])],
    [question("Postgres setup?", ["Yes", "No"]), question("PostgreSQL config?", ["Yes", "No"])],
  ];
  for (const [card, earlierText] of stopCards) {
    const earlier = row({ agentId: "talk-api", cardQuestion: earlierText, optionText: earlierText.options[0].text });
    assert.equal(recall.findRelatedProjectDecisions([earlier], related({ questions: [card] }), { now: NOW }).total, 0,
      `${card.text} / ${earlierText.text}`);
  }
});

test("one shared strong term is not enough on its own", () => {
  // A single Han subject, even a specific one, does not tie: the bar is two strong terms.
  const card = question("数据库备份策略定哪种？", ["每天全量", "每周全量"]);
  const earlier = question("数据库恢复流程怎么走？", ["自动", "手动"]);
  const earlierRow = row({ agentId: "talk-api", cardQuestion: earlier, optionText: "自动" });
  assert.equal(recall.findRelatedProjectDecisions([earlierRow], related({ questions: [card] }), { now: NOW }).total, 0);
});

test("overlapping windows of one shared Han phrase count as one term", () => {
  // 用户设置 yields two shared three-character windows (用户设, 户设置), but it is one phrase.
  const card = question("用户设置页要支持暗色吗？", ["要", "不要"]);
  const earlier = question("用户设置文件放哪？", ["仓库", "家目录"]);
  const earlierRow = row({ agentId: "talk-api", cardQuestion: earlier, optionText: "家目录" });
  assert.equal(recall.findRelatedProjectDecisions([earlierRow], related({ questions: [card] }), { now: NOW }).total, 0);
});

test("unrelated pairs that share only grammar windows or generic words never tie", () => {
  const pairs = [
    [question("用户的登录方式用哪种？", ["密码", "SSO"]), question("用户的头像存哪？", ["S3", "本地"])],
    [question("订单的状态怎么改？", ["手动", "自动"]), question("订单的金额怎么退？", ["原路", "余额"])],
    [question("接口的超时设多少？", ["5 秒", "30 秒"]), question("接口的日志存哪？", ["文件", "数据库"])],
    [question("测试的账号用哪个？", ["公共", "个人"]), question("测试的报告发给谁？", ["团队", "客户"])],
    [question("部署的脚本放哪？", ["仓库", "家目录"]), question("部署的时间定哪天？", ["周五", "周一"])],
    [question("前端的测试要不要跑全量？", ["要", "不要"]), question("接口的测试用哪个框架？", ["Jest", "Vitest"])],
    [question("生产的数据要不要备份？", ["要", "不要"]), question("测试的数据放在哪？", ["本地", "远程"])],
    [question("这个接口要不要加缓存？", ["要", "不要"]), question("这个接口的鉴权用哪种？", ["Token", "Cookie"])],
    [question("Which test data should we use?", ["Fixtures", "Production"]), question("Which test runner should we use?", ["Jest", "Vitest"])],
    [question("How large should the build be?", ["Small", "Large"]), question("Which build tool do we use?", ["Vite", "Webpack"])],
    [question("Update the code comments?", ["Yes", "No"]), question("Which code formatter do we use?", ["Prettier", "Biome"])],
    [question("Do we need a data backup?", ["Yes", "No"]), question("Where does the data live?", ["S3", "Disk"])],
    [question("Which file should hold the config?", ["JSON", "YAML"]), question("Which config file do we load?", ["Local", "Remote"])],
    [question("Use the main branch?", ["Yes", "No"]), question("Which main branch name?", ["main", "trunk"])],
  ];
  for (const [card, earlier] of pairs) {
    const earlierRow = row({ agentId: "talk-api", cardQuestion: earlier, optionText: earlier.options[1].text });
    assert.equal(recall.findRelatedProjectDecisions([earlierRow], related({ questions: [card] }), { now: NOW }).total, 0,
      `${card.text} / ${earlier.text}`);
  }
});

test("at most two related decisions, newest first, with the total for the rest", () => {
  const rows = [
    row({ agentId: "talk-a", at: NOW - 3 * DAY, cardQuestion: dbEarlier, optionText: "Postgres" }),
    row({ agentId: "talk-b", at: NOW - 2 * DAY, cardQuestion: question("数据库能不能换成 Postgres？", ["能", "不能"]), optionText: "能" }),
    row({ agentId: "talk-c", at: NOW - 1 * DAY, cardQuestion: question("数据库什么时候迁移到 Postgres？", ["今天", "明天"]), optionText: "今天" }),
  ];
  const found = recall.findRelatedProjectDecisions(rows, related(), { now: NOW });
  assert.equal(found.total, 3);
  assert.deepEqual(found.items.map(item => item.agentId), ["talk-c", "talk-b", "talk-a"]);
  assert.equal(recall.RELATED_DECISION_LIMIT, 2);
});

test("one earlier question answered twice counts once, at its latest answer", () => {
  const older = row({ agentId: "talk-api", at: NOW - 5 * DAY, cardQuestion: dbEarlier, letter: "A", optionText: "MySQL" });
  const newer = row({ agentId: "talk-api", at: NOW - DAY, cardQuestion: dbEarlier, letter: "B", optionText: "Postgres" });
  const found = recall.findRelatedProjectDecisions([older, newer], related(), { now: NOW });
  assert.equal(found.total, 1);
  assert.deepEqual(found.items, [newer]);
});

test("a card whose own words carry no strong term asks for nothing", () => {
  const card = question("Which one?", ["A one", "B two"]);
  const earlier = row({ agentId: "talk-api", cardQuestion: dbEarlier, optionText: "Postgres" });
  assert.deepEqual(recall.findRelatedProjectDecisions([earlier], related({ questions: [card] }), { now: NOW }), { items: [], total: 0 });
});

test("the card copy of a related row keeps the earlier options for the expanded line", () => {
  const earlier = row({ agentId: "talk-api", title: "API talk", cardQuestion: dbEarlier, letter: "B", optionText: "Postgres" });
  assert.deepEqual(recall.relatedDecisionOf(earlier), {
    at: NOW - DAY, agentId: "talk-api", title: "API talk", letter: "B", optionText: "Postgres",
    questionText: "数据库用哪个？", options: dbEarlier.options,
  });
  assert.equal(recall.relatedDecisionOf({ ...earlier, cardQuestion: null }), null);
  assert.equal(recall.relatedDecisionOf({ ...earlier, optionText: null }), null);
});

// --- One repository is one project: worktrees share its decisions ---

const REPO = "/work/shop";
const WORKTREE = "/work/shop-api";

test("a decision made in a worktree is the repository's decision", () => {
  const inCheckout = row({ agentId: "talk-checkout", at: NOW - 4 * DAY, project: REPO });
  const inWorktree = row({
    agentId: "talk-worktree", at: NOW - 2 * DAY, project: WORKTREE, projectRoot: REPO,
  });
  const inAnotherRepo = row({
    agentId: "talk-other", at: NOW - DAY, project: "/work/other-api", projectRoot: "/work/other",
  });
  const found = recall.findPreviousDecision([inCheckout, inWorktree, inAnotherRepo], query({ project: REPO }), { now: NOW });
  assert.equal(found, inWorktree, "the newest answer of either checkout wins, and another repository never ties");
  // The worktree's own directory is not a project of its own any more.
  assert.equal(recall.findPreviousDecision([inWorktree], query({ project: WORKTREE }), { now: NOW }), null);
  // A trailing separator on either side is the same repository.
  assert.equal(recall.findPreviousDecision([inCheckout], query({ project: `${REPO}/` }), { now: NOW }), inCheckout);
});

test("a record's stored root decides its project, never its old cwd", () => {
  // Root wins: a record whose cwd is the repository root but whose root is another project.
  const moved = row({ project: REPO, projectRoot: "/work/other" });
  assert.equal(recall.findPreviousDecision([moved], query({ project: REPO }), { now: NOW }), null);
  assert.equal(recall.findPreviousDecision([moved], query({ project: "/work/other" }), { now: NOW }), moved);
});

test("a record written before roots existed matches only its own directory", () => {
  // Written in the main checkout: its cwd was the repository root, so it still matches.
  const legacyCheckout = row({ at: NOW - DAY, project: REPO });
  assert.ok(recall.findPreviousDecision([legacyCheckout], query({ project: REPO }), { now: NOW }));
  // Written in a worktree before this feature: there is no truthful way to reach its root.
  const legacyWorktree = row({ at: NOW - DAY, project: WORKTREE, projectRoot: null });
  assert.equal(recall.findPreviousDecision([legacyWorktree], query({ project: REPO }), { now: NOW }), null);
  assert.ok(recall.findPreviousDecision([legacyWorktree], query({ project: WORKTREE }), { now: NOW }),
    "its own old cwd still answers that exact key, which no card sends for a worktree now");
});

test("a related decision from another worktree of the same repository is offered", () => {
  const earlier = row({
    agentId: "talk-api", at: NOW - DAY, project: WORKTREE, projectRoot: REPO,
    cardQuestion: dbEarlier, letter: "B", optionText: "Postgres",
  });
  const found = recall.findRelatedProjectDecisions([earlier], related({ project: REPO }), { now: NOW });
  assert.equal(found.total, 1);
  assert.deepEqual(found.items, [earlier]);
  // The worktree's own directory names no project of its own.
  assert.deepEqual(recall.findRelatedProjectDecisions([earlier], related({ project: WORKTREE }), { now: NOW }), { items: [], total: 0 });
  // Another repository's row never crosses over, even with the same root spelling on the left.
  const other = { ...earlier, project: "/work/other-api", projectRoot: "/work/other" };
  assert.equal(recall.findRelatedProjectDecisions([other], related({ project: REPO }), { now: NOW }).total, 0);
});

// --- Small words: wording that adds no meaning still names the same question ---

test("small words that do not change the question still match", () => {
  assert.equal(recall.isSameQuestion(
    question("数据库用哪个？", ["内存", "SQLite"]),
    question("数据库用哪一个？", ["内存", "SQLite"]),
  ), true);
  assert.equal(recall.isSameQuestion(
    question("Deploy where?", ["A", "B"]),
    question("Deploy where, please?", ["A", "B"]),
  ), true);
  assert.equal(recall.isSameQuestion(
    question("Which?", ["A", "B"]),
    question("Which one?", ["A", "B"]),
  ), true);
  assert.equal(recall.isSameQuestion(
    question("どこに保存？", ["A", "B"]),
    question("どこに保存しますか？", ["A", "B"]),
  ), true);
  assert.equal(recall.isSameQuestion(
    question("1) 数据库用哪个？", ["A", "B"]),
    question("数据库用哪一个？", ["A", "B"]),
  ), true);
});

test("a word that changes the meaning is still another question", () => {
  const pairs = [
    ["Deploy where?", "Deploy when?"],
    ["Which plan?", "Which plane?"],
    ["数据库不用哪个？", "数据库用哪个？"],
    ["用 2 个还是 3 个？", "用 2 个还是 4 个？"],
    ["今天部署吗？", "明天部署吗？"],
    ["旧版本吗？", "新版本吗？"],
    ["只保存 A 吗？", "保存 A 吗？"],
  ];
  for (const [left, right] of pairs) {
    assert.equal(
      recall.isSameQuestion(question(left, ["A", "B"]), question(right, ["A", "B"])),
      false,
      `${left} / ${right}`,
    );
  }
  assert.equal(recall.isSameQuestion(
    question("现在发布吗？", ["A", "B"]),
    question("发布吗？", ["A", "B"]),
  ), true);
});

test("a compound word ending in 现 keeps its 现在 rather than losing it as a filler", () => {
  const pairs = [
    ["发现在哪里？", "发在哪里？"],
    ["发现在哪里？", "发哪里？"],
    ["表现在哪里？", "表在哪里？"],
    ["出现在哪里？", "出在哪里？"],
    ["实现在哪里？", "实在哪里？"],
    ["体现在哪里？", "体在哪里？"],
  ];
  for (const [left, right] of pairs) {
    assert.equal(
      recall.isSameQuestion(question(left, ["A", "B"]), question(right, ["A", "B"])),
      false,
      `${left} / ${right}`,
    );
  }
  assert.equal(recall.isSameQuestion(
    question("现在发布吗？", ["A", "B"]),
    question("发布吗？", ["A", "B"]),
  ), true);
});

test("options still need at least half in common after a small-word match", () => {
  assert.equal(recall.isSameQuestion(
    question("数据库用哪个？", ["内存", "SQLite"]),
    question("数据库用哪一个？", ["MySQL", "Postgres"]),
  ), false);
  assert.equal(recall.isSameQuestion(
    question("数据库用哪个？", ["内存", "SQLite"]),
    question("数据库用哪一个？", ["内存", "Postgres"]),
  ), true);
});

test("findPreviousDecision finds an earlier answer through a small word", () => {
  const earlier = row({
    cardQuestion: question("数据库用哪个？", ["内存", "SQLite"]),
    letter: "B",
    optionText: "SQLite",
  });
  const found = recall.findPreviousDecision([earlier], query({
    question: question("数据库用哪一个？", ["内存", "SQLite"]),
  }), { now: NOW });
  assert.equal(found, earlier);
});

test("a related row that is the same question after the fold is not offered twice", () => {
  const card = question("数据库用哪个？", ["MySQL", "Postgres", "SQLite"]);
  const foldedSame = row({
    agentId: "talk-api",
    cardQuestion: question("数据库用哪一个？", ["MySQL", "Postgres", "SQLite"]),
    letter: "B",
    optionText: "Postgres",
  });
  assert.equal(recall.findRelatedProjectDecisions([foldedSame], related({ questions: [card] }), { now: NOW }).total, 0);
  const genuinelyRelated = row({
    agentId: "talk-api",
    cardQuestion: question("数据库什么时候迁移到 Postgres？", ["今天", "明天"]),
    letter: "A",
    optionText: "今天",
  });
  const found = recall.findRelatedProjectDecisions([foldedSame, genuinelyRelated], related({ questions: [card] }), { now: NOW });
  assert.equal(found.total, 1);
  assert.deepEqual(found.items, [genuinelyRelated]);
});

test("a polite Japanese stem matches its plain form but a copula does not match a verb", () => {
  assert.equal(recall.isSameQuestion(
    question("本番ですか", ["はい", "いいえ"]),
    question("本番", ["はい", "いいえ"]),
  ), true);
  assert.equal(recall.isSameQuestion(
    question("本番ですか", ["はい", "いいえ"]),
    question("本番しますか", ["はい", "いいえ"]),
  ), false);
});

