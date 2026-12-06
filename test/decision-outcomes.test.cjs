const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const modules = createTsModules();
const load = path => modules.load(resolve(__dirname, "..", path));
const { HistoryArchive } = load("server/history-archive.ts");
const { registerHistoryHandlers } = load("server/history-rpc.ts");
const { createDecisionTurns } = load("server/decision-turns.ts");
const { historyDayResultSchema } = load("shared/history-rpc.ts");
const at = Date.UTC(2026, 11, 1, 12);
const day = "2026-12-01";
const cwd = resolve("/", "example-project");
const agent = { id: "conversation", cwd, title: "Planning", updatedAt: new Date(at).toISOString(), labels: {} };
const turnId = "answer-turn";
const terminal = { turnId, at, commands: 0, failed: 0, failedCommands: 0, kind: "completed" };

function entry(seqStart, item, id = turnId) {
  return { seqStart, item, turnId: id, timestamp: new Date(at + seqStart).toISOString() };
}

const edit = (seq, filePath, name = "edit", status = "completed", callId = `c${seq}`) => entry(seq, {
  type: "tool_call", callId, name, status, detail: { type: "edit", filePath, unifiedDiff: "Preview" },
});

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "clear-chat-decision-outcome-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const archive = new HistoryArchive({ home });
  const turns = createDecisionTurns();
  const entries = [
    entry(1, { type: "assistant_message", text: "1) Which plan?\nA Basic\nB Pro\n\nReply with 1A." }, "question-turn"),
    entry(2, { type: "user_message", text: "1A", messageId: "answer" }),
  ];
  const handlers = new Map();
  const reads = [];
  let pages;
  const paseo = { agents: {
    list: async () => ({ entries: [{ agent }], pageInfo: { hasMore: false, nextCursor: null } }),
    ref: () => ({ timeline: { async refetch(options) {
      reads.push(options);
      onRead?.();
      if (pages) return pages(options);
      return { entries, hasOlder: false, gap: false, staleCursor: false };
    } } }),
  } };
  let onRead;
  const root = join(home, "empty-hermes");
  const host = { handle: (contract, handler) => handlers.set(contract.name, handler) };
  registerHistoryHandlers(host, { archive, root, decisionTurns: turns, now: () => at + 1000 });
  const context = { paseo };
  const scan = () => handlers.get("history.days")({ timeZone: "UTC" }, context);
  const dayRows = async (context = { paseo }) => historyDayResultSchema.parse(
    await handlers.get("history.day")({ timeZone: "UTC", day }, context),
  ).decisions;
  return {
    archive, context, entries, reads, scan, dayRows,
    start: () => turns.start({ agent, turnId }),
    end: (outcome = { kind: "completed" }) => turns.end({ agent, turnId, outcome }),
    beforeRead: callback => { onRead = callback; },
    usePages: callback => { pages = callback; },
    reload: () => registerHistoryHandlers(host, { archive: new HistoryArchive({ home }), root }),
    forgetLifecycle: () => turns.clear(),
    shard: () => readFileSync(join(home, "plugin-data", "clear-chat", "history", "decisions-2026-12.json"), "utf8"),
  };
}

function render(t, row, { locale = "en", scale = 1.5 } = {}) {
  const h = createToolHarness("web", { locale });
  t.after(() => { h.unmount(); h.dispose(); });
  const { DecisionCard } = h.load("client/components/my-messages-decision-card.tsx");
  const { translate, initializeClientTranslations } = h.load("client/translation.ts");
  initializeClientTranslations({ i18n: h.translations.runtime });
  const tree = h.draw({ type: DecisionCard, props: {
    decision: row, day, time: "12:00", tokens: { ...h.tokens, fs: size => size * scale },
    t: translate, compact: true, onCopy: () => {}, untitled: "Untitled",
  } });
  const one = id => h.nodes(tree, node => node.props.testID === id)[0];
  const line = one("my-messages-decision-outcome");
  return { line, text: h.text(line).replaceAll("\n", " "), body: one("my-messages-decision-body") };
}

test("a finished timeline archives normalized edit paths and renders their names", async t => {
  const f = fixture(t);
  f.entries.push(
    edit(3, "src/a.ts"), edit(4, join(cwd, "src", "a.ts")), edit(5, "src/b.ts"),
    edit(6, "src/failed.ts", "edit", "failed"),
    edit(7, "src/read-only.ts", "read", "completed", "read"),
  );
  f.entries.at(-1).item.detail.type = "read";
  f.end();
  await f.scan();
  const [row] = await f.dayRows();
  assert.deepEqual(row.outcome.filePaths, [join("src", "a.ts"), join("src", "b.ts")]);
  assert.equal(row.outcome.files, 2);
  assert.equal(f.reads[0].wholeTurns, true);
  assert.equal(render(t, row).text, "Changed: src/a.ts, src/b.ts");
  assert.doesNotMatch(f.shard(), /src\/failed\.ts|src\/read-only\.ts/);

  f.forgetLifecycle();
  await f.scan();
  f.reload();
  assert.deepEqual((await f.dayRows())[0].outcome, row.outcome, "a rescan without hooks and an archive reload keep the facts");
});

test("up to three safe names are retained and all distinct files contribute to the total", async t => {
  const f = fixture(t);
  const paths = [join(cwd, "src", "one.ts"), join(cwd, "two.ts"), resolve("/", "other-project", "three.ts"),
    "four.ts", "five.ts", "six.ts", "./six.ts"];
  f.entries.push(entry(3, { type: "tool_call", name: "apply_patch", callId: "patch", status: "completed",
    detail: { type: "unknown", input: { files: paths.map(path => ({ path })) } } }));
  f.end();
  await f.scan();
  const [row] = await f.dayRows();
  assert.deepEqual(row.outcome.filePaths, ["src/one.ts", "two.ts", "three.ts"]);
  assert.equal(row.outcome.files, 6);
  assert.doesNotMatch(f.shard(), /other-project|four\.ts|five\.ts|six\.ts/);
  const drawn = render(t, row);
  assert.equal(drawn.text, "Changed: src/one.ts, two.ts, three.ts and 3 more");
  assert.equal(drawn.line.props.children[1].props.style.flexShrink, 0, "the remainder stays visible on a narrow row");
  assert.match(drawn.body.props.accessibilityLabel, /and 3 more$/);
});

test("a patch preview, a pathless edit and a pending file tool cannot prove a complete file list", async t => {
  for (const [name, path, status] of [
    ["apply_patch", "preview.ts", "completed"], ["patch", "preview.ts", "completed"],
    ["edit", undefined, "completed"], ["edit", "preview.ts", "running"],
  ]) {
    const f = fixture(t);
    f.entries.push(edit(3, path, name, status));
    f.end();
    await f.scan();
    const [row] = await f.dayRows();
    assert.equal(row.outcome.filePaths, null);
    assert.equal(render(t, row).text, "File list incomplete");
  }
});

test("zero files are shown only when the terminal scan knows the list is complete", async t => {
  const f = fixture(t);
  await f.scan();
  assert.equal(render(t, (await f.dayRows())[0]).line, undefined, "a historical turn without a terminal hook is unknown");
  f.end();
  await f.scan();
  const [row] = await f.dayRows();
  assert.deepEqual(row.outcome.filePaths, []);
  assert.equal(row.outcome.files, 0);
  assert.equal(render(t, row).text, "No files changed");
});

test("a turn split across projected pages shows an incomplete list and combines tool evidence", async t => {
  const f = fixture(t);
  const startCursor = { epoch: "timeline", seq: 3 };
  const later = entry(3, { type: "user_message", text: "1B", messageId: "steered" });
  const command = entry(5, { type: "tool_call", callId: "run", name: "shell", status: "failed", detail: { type: "shell" } });
  f.usePages(({ direction }) => direction === "tail"
    ? { entries: [later, edit(4, "src/hidden.ts"), command], hasOlder: true, startCursor }
    : { entries: f.entries, hasOlder: false, hasNewer: true });
  f.end();
  await f.scan();

  const rows = await f.dayRows();
  const opener = rows.find(row => row.text === "1A");
  assert.equal(render(t, opener).text, "File list incomplete");
  assert.equal(opener.outcome.filePaths, null);
  assert.equal(opener.outcome.files, undefined);
  assert.equal(opener.outcome.commands, 1);
  assert.equal(opener.outcome.failedCommands, 1);
  assert.equal(rows.find(row => row.text === "1B").outcome, undefined);
  assert.deepEqual(f.reads, [
    { direction: "tail", projection: "projected", wholeTurns: true },
    { direction: "before", cursor: startCursor, projection: "projected", wholeTurns: true },
  ]);
});

test("a tail page with unread newer entries cannot certify zero files", async t => {
  const f = fixture(t);
  f.usePages(() => ({ entries: f.entries, hasOlder: false, hasNewer: true }));
  f.end();
  await f.scan();
  const [row] = await f.dayRows();
  assert.equal(render(t, row).text, "File list incomplete");
  assert.equal(row.outcome.filePaths, null);
});

test("a newer incomplete scan corrects a stored zero and a complete rescan restores names", async t => {
  const f = fixture(t);
  await f.scan();
  const [record] = (await f.archive.readDecisions()).decisions;
  await f.archive.mergeDecisions([{ ...record, turnId, outcome: { ...terminal, files: 0, filePaths: [] } }]);
  assert.equal(render(t, (await f.dayRows())[0]).text, "No files changed");

  f.end();
  f.entries.push(edit(3, undefined));
  await f.scan();
  const [incomplete] = await f.dayRows();
  assert.equal(incomplete.outcome.filePaths, null);
  assert.equal(render(t, incomplete).text, "File list incomplete");

  f.entries[2] = edit(3, "src/recovered.ts");
  await f.scan();
  const [complete] = await f.dayRows();
  assert.deepEqual(complete.outcome.filePaths, ["src/recovered.ts"]);
  assert.equal(render(t, complete).text, "Changed: src/recovered.ts");

  f.entries[2] = edit(3, undefined);
  await f.scan();
  assert.deepEqual((await f.dayRows())[0].outcome, complete.outcome, "a weaker scan cannot erase known names");
});

test("a later complete zero can replace an incomplete file list", async t => {
  const f = fixture(t);
  f.end();
  f.entries.push(edit(3, undefined));
  await f.scan();
  assert.equal((await f.dayRows())[0].outcome.filePaths, null);

  f.entries.pop();
  await f.scan();
  const [row] = await f.dayRows();
  assert.deepEqual(row.outcome.filePaths, []);
  assert.equal(render(t, row).text, "No files changed");
});

test("a rejected display name does not hide safe names or shrink the total", async t => {
  const f = fixture(t);
  f.entries.push(edit(3, "C:\\outside\\hidden.ts"), edit(4, "src/safe.ts"));
  f.end();
  await f.scan();
  const [row] = await f.dayRows();
  assert.deepEqual(row.outcome.filePaths, ["src/safe.ts"]);
  assert.equal(row.outcome.files, 2);
  assert.equal(render(t, row).text, "Changed: src/safe.ts and 1 more");
  assert.doesNotMatch(f.shard(), /outside|hidden\.ts/);
});

test("when every display name is rejected, a positive total never renders as zero", async t => {
  const f = fixture(t);
  f.entries.push(edit(3, "C:\\outside\\hidden.ts"));
  f.end();
  await f.scan();
  const [row] = await f.dayRows();
  assert.equal(row.outcome.files, 1);
  assert.equal(row.outcome.filePaths, null);
  assert.equal(render(t, row).text, "File list incomplete");
});

test("a failed or cancelled turn uses fixed copy instead of raw errors or file names", async t => {
  for (const [outcome, label] of [
    [{ kind: "failed", error: { message: "Untrusted failure" } }, "This turn failed"],
    [{ kind: "canceled", reason: "Untrusted cancellation" }, "This turn was cancelled"],
  ]) {
    const f = fixture(t);
    f.entries.push(edit(3, "not-shown.ts"));
    f.end(outcome);
    await f.scan();
    const [row] = await f.dayRows();
    assert.equal(row.outcome.kind, outcome.kind);
    assert.equal(render(t, row).text, label);
    assert.doesNotMatch(f.shard(), /Untrusted|not-shown/);
  }
});

test("progress is live, and a later user message cannot borrow the opener's outcome", async t => {
  const f = fixture(t);
  f.entries.push(entry(3, { type: "user_message", text: "1B", messageId: "steered" }));
  f.start();
  await f.scan();
  const [steered, opener] = await f.dayRows();
  assert.equal(steered.outcome, undefined);
  assert.equal(render(t, opener).text, "In progress");
  assert.doesNotMatch(f.shard(), /inProgress/);

  f.beforeRead(() => f.end());
  await f.scan();
  assert.equal((await f.dayRows())[1].outcome, undefined, "a finish during the fetch cannot certify that page");
  f.beforeRead(undefined);
  f.entries.push(edit(4, "done.ts"));
  await f.scan();
  assert.equal(render(t, (await f.dayRows())[1]).text, "Changed: done.ts");
});

test("an old count-only terminal outcome loads without fabricating file names or a no-files line", async t => {
  const f = fixture(t);
  await f.scan();
  const [record] = (await f.archive.readDecisions()).decisions;
  await f.archive.mergeDecisions([{ ...record, outcome: { ...terminal, files: 0 } }]);
  f.reload();
  const [row] = await f.dayRows();
  assert.equal(row.outcome.files, 0);
  assert.equal(row.outcome.filePaths, undefined);
  assert.equal(render(t, row).line, undefined);
});

test("a long path is shortened and uses scaled one-line text", async t => {
  const f = fixture(t);
  const path = `src/${"directory/".repeat(12)}long-file.ts`;
  f.entries.push(edit(3, path));
  f.end();
  await f.scan();
  const [row] = await f.dayRows();
  assert.deepEqual(row.outcome.filePaths, [path], "display shortening does not change the recorded name");
  const drawn = render(t, row);
  assert.match(drawn.text, /^Changed: src\/.*….*long-file\.ts$/);
  assert.ok(drawn.text.length < path.length);
  assert.equal(drawn.line.props.children[0].props.numberOfLines, 1);
  assert.equal(drawn.line.props.children[0].props.ellipsizeMode, "tail");
  assert.equal(drawn.line.props.children[0].props.style.fontSize, 18);
  assert.equal(render(t, row, { locale: "zh-CN" }).text.startsWith("已修改："), true);
  assert.equal(render(t, row, { locale: "ja" }).text.startsWith("変更："), true);
});
