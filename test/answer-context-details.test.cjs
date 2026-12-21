const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The "This turn" panel is only as good as the facts the scan keeps. These tests pin
// the detail rules: diff counts exclude file headers, a truncated diff gives no counts,
// write never invents them, command text is one truncated line, and the stored context
// stays inside the 200-file / 100-command caps without keeping a diff body or an output.

const questions = "1) Pick?\nA One\nB Two\n\nReply: A";
const settle = () => new Promise(resolve => setImmediate(resolve));

function scan(entries) {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const built = contexts.buildCardContexts(entries);
  h.unmount(); h.dispose();
  return built;
}

const user = (text, at) => ({ at, type: "user_message", text });
const reply = (at) => ({ at, type: "assistant_message", text: questions });
const tool = (detail, at) => ({ at, type: "tool_call", detail });

function diff(pairs) {
  return ["diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ b/src/a.ts", ...pairs].join("\n");
}

test("diff counts skip the --- and +++ file headers", () => {
  const h = createToolHarness("ios", {});
  const details = h.load("client/turn-details.ts");
  const counts = details.countDiffLines([
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1111111..2222222 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,2 +1,3 @@",
    " context",
    "-old",
    "+new",
    "+extra",
    "@@ -10,1 +11,1 @@",
    "-gone",
    "+fresh",
  ].join("\n"));
  assert.deepEqual(counts, { added: 3, deleted: 2 });
  h.unmount(); h.dispose();
});

test("a deleted or added content line that starts with --- or +++ is still counted", () => {
  const h = createToolHarness("ios", {});
  const details = h.load("client/turn-details.ts");
  // Inside a hunk, "--- x" is a deleted line whose content is "-- x"; treating it as a
  // new file header would silently drop the rest of the hunk.
  const counts = details.countDiffLines([
    "diff --git a/a.txt b/a.txt",
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,1 +1,1 @@",
    "--- old content",
    "+++ new content",
    "@@ -5,1 +5,1 @@",
    "-tail",
    "+head",
  ].join("\n"));
  assert.deepEqual(counts, { added: 2, deleted: 2 });
  h.unmount(); h.dispose();
});

test("a second file section in one diff does not count its headers", () => {
  const h = createToolHarness("ios", {});
  const details = h.load("client/turn-details.ts");
  const counts = details.countDiffLines([
    "diff --git a/a.txt b/a.txt",
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,1 +1,1 @@",
    "-one",
    "+two",
    "diff --git a/b.txt b/b.txt",
    "--- a/b.txt",
    "+++ b/b.txt",
    "@@ -1,1 +1,1 @@",
    "-three",
    "+four",
  ].join("\n"));
  assert.deepEqual(counts, { added: 2, deleted: 2 });
  h.unmount(); h.dispose();
});

test("an absent or truncated diff gives no counts instead of a guess", () => {
  const h = createToolHarness("ios", {});
  const details = h.load("client/turn-details.ts");
  assert.equal(details.countDiffLines(undefined), null);
  assert.equal(details.countDiffLines(""), null);
  assert.equal(details.countDiffLines("   \n"), null);
  assert.equal(details.countDiffLines("--- a/a.ts\n+++ b/a.ts\n"), null, "headers alone prove no counts");
  assert.equal(details.countDiffLines([
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -1,1 +1,1 @@",
    "-old",
    "+new",
    "... [diff truncated]",
  ].join("\n")), null);
  h.unmount(); h.dispose();
});

test("an absolute path shows a tail and never the local user name", () => {
  const h = createToolHarness("ios", {});
  const details = h.load("client/turn-details.ts");
  assert.equal(details.displayTurnPath("/Users/someone/projects/app/client/card.tsx"), "projects/app/client/card.tsx");
  assert.equal(details.displayTurnPath("/home/someone/card.ts"), "card.ts");
  assert.equal(details.displayTurnPath("C:\\Users\\someone\\app\\src\\card.ts"), "app/src/card.ts");
  assert.equal(details.displayTurnPath("client/components/option-card.tsx"), "client/components/option-card.tsx");
  assert.equal(details.displayTurnPath("~/app/src/card.ts"), "app/src/card.ts");
  const long = `src/${"deep/".repeat(30)}file.ts`;
  const shown = details.displayTurnPath(long);
  assert.ok(shown.length <= 80, "a long relative path is cut");
  assert.ok(shown.endsWith("file.ts"), "a cut path keeps its tail");
  h.unmount(); h.dispose();
});

test("a command keeps only its first line, cut to 120 characters", () => {
  const h = createToolHarness("ios", {});
  const details = h.load("client/turn-details.ts");
  assert.equal(details.truncateCommandLine("npm test\n--watch"), "npm test");
  assert.equal(details.truncateCommandLine("   \n\t"), null);
  const long = "npm run " + "x".repeat(300);
  const shown = details.truncateCommandLine(long);
  assert.equal(Array.from(shown).length, 120);
  assert.ok(shown.endsWith("…"));
  h.unmount(); h.dispose();
});

test("the scan keeps file details, diff counts, read files, commands and the plan", () => {
  const contexts = scan([
    user("Ship it", 1),
    tool({ type: "edit", filePath: "client/answer-queue.ts", unifiedDiff: diff([
      "@@ -1,1 +1,2 @@",
      "-old",
      "+new",
      "+extra",
    ]) }, 2),
    tool({ type: "write", filePath: "src/new-file.ts" }, 3),
    tool({ type: "read", filePath: "src/config.ts" }, 4),
    tool({ type: "shell", command: "npm test\n--watch", exitCode: 1, output: "secret output" }, 5),
    tool({ type: "plan", text: "Fix the parser\nThen ship" }, 6),
    reply(20),
  ]);
  const context = contexts.get(20);
  assert.equal(context.files, 2, "write and edit both count as changed files");
  assert.deepEqual(context.fileDetails, [
    { path: "client/answer-queue.ts", added: 2, deleted: 1 },
    { path: "src/new-file.ts", added: null, deleted: null },
  ]);
  assert.equal(context.moreFiles, 0);
  assert.equal(context.readFiles, 1, "a read file is not a changed file");
  assert.deepEqual(context.commands, [{ command: "npm test", exitCode: 1 }]);
  assert.equal(context.moreCommands, 0);
  assert.equal(context.plan, "Fix the parser");
  // The context never keeps a diff body or a tool output.
  assert.ok(!JSON.stringify(context).includes("diff --git"));
  assert.ok(!JSON.stringify(context).includes("secret output"));
});

test("a write never invents added or deleted lines", () => {
  const contexts = scan([
    user("Write it", 1),
    tool({ type: "write", filePath: "src/new.ts" }, 2),
    reply(20),
  ]);
  assert.deepEqual(contexts.get(20).fileDetails, [{ path: "src/new.ts", added: null, deleted: null }]);
});

test("two edits of one file add their diff counts together", () => {
  const countsA = diff(["@@ -1,1 +1,1 @@", "-old", "+new"]);
  const countsB = diff(["@@ -5,1 +5,2 @@", "-two", "+three", "+four"]);
  const contexts = scan([
    user("Edit twice", 1),
    tool({ type: "edit", filePath: "src/a.ts", unifiedDiff: countsA }, 2),
    tool({ type: "edit", filePath: "src/a.ts", unifiedDiff: countsB }, 3),
    reply(20),
  ]);
  const context = contexts.get(20);
  assert.equal(context.files, 1);
  assert.deepEqual(context.fileDetails, [{ path: "src/a.ts", added: 3, deleted: 2 }]);
});

test("a truncated edit on the same file makes the whole count unknown", () => {
  const valid = diff(["@@ -1,1 +1,1 @@", "-old", "+new"]);
  const cut = [diff(["@@ -5,1 +5,1 @@", "-two", "+three"]), "... [diff truncated]"].join("\n");
  const contexts = scan([
    user("Edit twice", 1),
    tool({ type: "edit", filePath: "src/a.ts", unifiedDiff: valid }, 2),
    tool({ type: "edit", filePath: "src/a.ts", unifiedDiff: cut }, 3),
    reply(20),
  ]);
  assert.deepEqual(contexts.get(20).fileDetails, [{ path: "src/a.ts", added: null, deleted: null }]);
});

test("a missing diff or a write on the same file hides the whole count", () => {
  const valid = diff(["@@ -1,1 +1,2 @@", "-old", "+new", "+extra"]);
  const cases = [
    // An edit with no diff at all first, then a countable edit.
    [
      tool({ type: "edit", filePath: "src/a.ts" }, 2),
      tool({ type: "edit", filePath: "src/a.ts", unifiedDiff: valid }, 3),
    ],
    // A write first, then a countable edit.
    [
      tool({ type: "write", filePath: "src/a.ts" }, 2),
      tool({ type: "edit", filePath: "src/a.ts", unifiedDiff: valid }, 3),
    ],
    // A countable edit, then a write.
    [
      tool({ type: "edit", filePath: "src/a.ts", unifiedDiff: valid }, 2),
      tool({ type: "write", filePath: "src/a.ts" }, 3),
    ],
    // An empty diff string is no diff.
    [
      tool({ type: "edit", filePath: "src/a.ts", unifiedDiff: "  \n" }, 2),
      tool({ type: "edit", filePath: "src/a.ts", unifiedDiff: valid }, 3),
    ],
  ];
  for (const tools of cases) {
    const context = scan([user("Edit it", 1), ...tools, reply(20)]).get(20);
    assert.deepEqual(context.fileDetails, [{ path: "src/a.ts", added: null, deleted: null }]);
  }
});

test("a shell call without command text is not counted or shown", () => {
  const mixed = scan([
    user("Run it", 1),
    tool({ type: "shell" }, 2),
    tool({ type: "shell", command: "npm test", exitCode: 0 }, 3),
    reply(20),
  ]).get(20);
  assert.deepEqual(mixed.commands, [{ command: "npm test", exitCode: 0 }]);
  assert.equal(mixed.moreCommands, 0, "a missing command became a hidden extra");
  assert.equal(mixed.commands.length + mixed.moreCommands, 1);

  const empty = scan([
    user("Run it", 1),
    tool({ type: "shell" }, 2),
    reply(20),
  ]).get(20);
  assert.deepEqual(empty.commands, []);
  assert.equal(empty.moreCommands, 0, "an empty panel reports a hidden command");
});

test("a command is masked before it enters the stored context", () => {
  const context = scan([
    user("Run it", 1),
    tool({
      type: "shell",
      command: "OPENAI_API_KEY=sk-abc cat /Users/someone/app/secret.txt --token abc",
      exitCode: 1,
    }, 2),
    reply(20),
  ]).get(20);
  assert.equal(context.commands[0].command, "OPENAI_API_KEY=*** cat ~/app/secret.txt --token ***");
  assert.ok(!JSON.stringify(context).includes("sk-abc"));
});

test("a turn with 20 files and 15 commands keeps every row, and only rows beyond 200/100 become a count", () => {
  const twenty = [user("Do a lot", 1)];
  for (let i = 0; i < 20; i += 1) twenty.push(tool({ type: "edit", filePath: `src/file-${i}.ts` }, 10 + i));
  for (let i = 0; i < 15; i += 1) twenty.push(tool({ type: "shell", command: `echo ${i}`, exitCode: 0 }, 40 + i));
  twenty.push(reply(100));
  const context = scan(twenty).get(100);
  assert.equal(context.fileDetails.length, 20);
  assert.equal(context.moreFiles, 0);
  assert.equal(context.commands.length, 15);
  assert.equal(context.moreCommands, 0);
  assert.equal(context.fileDetails[19].path, "src/file-19.ts");
  assert.equal(context.commands[14].command, "echo 14");

  const many = [user("Do even more", 1)];
  for (let i = 0; i < 203; i += 1) many.push(tool({ type: "edit", filePath: `src/many-${i}.ts` }, 10 + i));
  for (let i = 0; i < 104; i += 1) many.push(tool({ type: "shell", command: `echo ${i}`, exitCode: 0 }, 300 + i));
  many.push(reply(500));
  const capped = scan(many).get(500);
  assert.equal(capped.fileDetails.length, 200);
  assert.equal(capped.moreFiles, 3);
  assert.equal(capped.commands.length, 100);
  assert.equal(capped.moreCommands, 4);
  assert.equal(capped.fileDetails[0].path, "src/many-0.ts");
  assert.equal(capped.fileDetails[199].path, "src/many-199.ts");
  assert.equal(capped.commands[0].command, "echo 0");
  assert.equal(capped.commands[99].command, "echo 99");
});

test("an unchanged scan keeps its context object, a changed command makes a new one", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const entries = [
    user("Run it", 1),
    tool({ type: "shell", command: "npm test", exitCode: 1 }, 2),
    reply(20),
  ];
  contexts.publishCardContexts("a", contexts.buildCardContexts(entries));
  const first = contexts.getCardContext("a", 20);
  contexts.publishCardContexts("a", contexts.buildCardContexts(entries));
  assert.equal(contexts.getCardContext("a", 20), first, "an unchanged context must keep its identity");
  const changed = entries.map(entry => entry.type === "tool_call"
    ? { ...entry, detail: { ...entry.detail, exitCode: 0 } }
    : entry);
  contexts.publishCardContexts("a", contexts.buildCardContexts(changed));
  const second = contexts.getCardContext("a", 20);
  assert.notEqual(second, first);
  assert.equal(second.commands[0].exitCode, 0);
  h.unmount(); h.dispose();
});

test("the feed passes command, exit code, diff and read paths into the context", async t => {
  const h = createToolHarness("web", {
    presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true, answerDrafts: {} } }) },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const feed = h.load("client/answer-feed.ts");
  const contexts = h.load("client/answer-context.ts");
  const entry = (type, payload, at) => ({
    provider: "mock", item: { type, ...payload }, timestamp: new Date(at).toISOString(),
    seqStart: at, seqEnd: at, sourceSeqRanges: [{ startSeq: at, endSeq: at }], collapsed: [],
  });
  const agent = {
    async refresh() { return { agent: { id: "a", activeTurn: null } }; },
    timeline: {
      async refetch() {
        return {
          requestId: "r", agentId: "a", agent: null, direction: "tail", projection: "projected",
          epoch: "e1", reset: false, staleCursor: false, gap: false,
          window: { minSeq: 0, maxSeq: 20, nextSeq: 21 }, startCursor: null, endCursor: { epoch: "e1", seq: 20 },
          hasOlder: false, hasNewer: false, error: null,
          entries: [
            entry("user_message", { text: "Ship the parser change" }, 1),
            entry("tool_call", { callId: "c1", name: "Edit", status: "completed", error: null,
              detail: { type: "edit", filePath: "client/answer-feed.ts", unifiedDiff: diff(["@@ -1,1 +1,1 @@", "-a", "+b"]) } }, 2),
            entry("tool_call", { callId: "c2", name: "Read", status: "completed", error: null,
              detail: { type: "read", filePath: "src/config.ts" } }, 3),
            entry("tool_call", { callId: "c3", name: "Bash", status: "completed", error: null,
              detail: { type: "shell", command: "npm test", exitCode: 1, output: "hidden" } }, 4),
            entry("assistant_message", { text: questions }, 20),
          ],
        };
      },
      subscribe() { const stop = () => {}; return Object.assign(stop, { ready: Promise.resolve(), async release() { stop(); } }); },
    },
  };
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: { agents: { ref: () => agent } }, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;
  await settle();
  const context = contexts.getCardContext("a", 20);
  assert.ok(context, "the feed published no context");
  assert.deepEqual(context.fileDetails, [{ path: "client/answer-feed.ts", added: 1, deleted: 1 }]);
  assert.equal(context.readFiles, 1);
  assert.deepEqual(context.commands, [{ command: "npm test", exitCode: 1 }]);
  assert.ok(!JSON.stringify(context).includes("hidden"));
});
