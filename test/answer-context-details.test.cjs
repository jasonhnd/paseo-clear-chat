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

test("the latest ended turn keeps its last-row key, object identity and clears with the context", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const entries = [
    user("Fix it", 1),
    tool({ type: "edit", filePath: "src/a.ts" }, 2),
    tool({ type: "shell", command: "npm test", exitCode: 1 }, 5),
  ];
  const firstScan = contexts.buildTurnContextScan(entries, null);
  assert.equal(firstScan.contexts.size, 0, "a stopped turn with no reply row published a reply context");
  assert.equal(firstScan.latest.answered.at, 5);
  assert.equal(firstScan.latest.answered.replyAt, null);
  contexts.publishCardContexts("a", firstScan.contexts, firstScan.latest);
  const first = contexts.latestEndedTurn("a");
  assert.equal(first.at, 5);
  assert.equal(first.context.fileDetails[0].path, "src/a.ts");
  assert.equal(contexts.latestTurnEntry("a"), first, "the entry does not return the stored object");
  const secondScan = contexts.buildTurnContextScan(entries, null);
  contexts.publishCardContexts("a", secondScan.contexts, secondScan.latest);
  assert.equal(contexts.latestEndedTurn("a"), first, "an unchanged latest turn lost its identity");
  contexts.clearCardContexts("a");
  assert.equal(contexts.latestEndedTurn("a"), null, "clearCardContexts kept the latest ended turn");
  assert.equal(contexts.latestTurnEntry("a"), null);
  h.unmount(); h.dispose();
});

test("latest ended turns across conversations stay under the total cap", () => {
  const h = createToolHarness("ios", { agents: {} });
  const contexts = h.load("client/answer-context.ts");
  const scan = contexts.buildTurnContextScan([
    user("Task", 1),
    tool({ type: "edit", filePath: "src/a.ts" }, 2),
  ], null);
  const total = contexts.CONTEXT_TOTAL_LIMIT;
  for (let i = 0; i <= total; i += 1) contexts.publishCardContexts(`a${i}`, scan.contexts, scan.latest);
  assert.equal(contexts.latestEndedTurn("a0"), null, "the oldest conversation was not dropped");
  assert.ok(contexts.latestEndedTurn(`a${total}`), "the newest conversation has no latest turn");
  contexts.clearCardContexts(`a${total}`);
  assert.equal(contexts.latestEndedTurn(`a${total}`), null);
  h.unmount(); h.dispose();
});

test("a late older user-only page leaves a stored answered turn in place, marked or not", () => {
  for (const withMarker of [false, true]) {
    const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
    const contexts = h.load("client/answer-context.ts");
    const publish = entries => {
      const scan = contexts.buildTurnContextScan(entries, null);
      contexts.publishCardContexts("a", scan.contexts, scan.latest);
    };
    publish([
      { at: 10, type: "user_message", text: "New task", turnId: "t2" },
      { at: 11, type: "tool_call", detail: { type: "edit", filePath: "src/new.ts" }, turnId: "t2" },
      { at: 22, type: "assistant_message", text: "Done.", turnId: "t2" },
    ]);
    if (withMarker) contexts.noteTurnTpsMissing("a", "t2", 30);
    const stored = contexts.latestTurnEntry("a");
    assert.ok(stored && stored.at === 22, `no stored entry before the late page (marker=${withMarker})`);
    publish([{ at: 8, type: "user_message", text: "Old prompt" }]);
    const after = contexts.latestTurnEntry("a");
    assert.ok(after && after.at === 22, `a late older user-only page moved the entry (marker=${withMarker})`);
    assert.equal(after, stored, `a late older user-only page replaced the entry object (marker=${withMarker})`);
    h.unmount(); h.dispose();
  }
});

test("a late older trailing page leaves a stored trailing turn in place", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const publish = entries => {
    const scan = contexts.buildTurnContextScan(entries, null);
    contexts.publishCardContexts("a", scan.contexts, scan.latest);
  };
  publish([
    { at: 10, type: "user_message", text: "Second", turnId: "t2" },
    { at: 11, type: "tool_call", detail: { type: "edit", filePath: "src/second.ts" }, turnId: "t2" },
    { at: 22, type: "assistant_message", text: "Done.", turnId: "t2" },
    { at: 30, type: "user_message", text: "Third", turnId: "t3" },
  ]);
  contexts.noteTurnTpsMissing("a", "t3", 30);
  const stored = contexts.latestTurnEntry("a");
  assert.ok(stored && stored.at === 30 && stored.context.asked === "Third", "no stored trailing entry");
  publish([{ at: 8, type: "user_message", text: "Old prompt" }]);
  const after = contexts.latestTurnEntry("a");
  assert.ok(after && after.at === 30, "a late older trailing page moved the stored trailing entry");
  assert.equal(after, stored, "a late older trailing page replaced the stored trailing object");
  h.unmount(); h.dispose();
});

test("a failed user-only turn survives a page that only knows turn two, then the next answer moves the entry", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const publish = (entries, streamingTurnId = null) => {
    const scan = contexts.buildTurnContextScan(entries, streamingTurnId);
    contexts.publishCardContexts("a", scan.contexts, scan.latest);
  };
  const turnTwo = [
    { at: 10, type: "user_message", text: "Second", turnId: "t2" },
    { at: 11, type: "tool_call", detail: { type: "edit", filePath: "src/second.ts" }, turnId: "t2" },
    { at: 22, type: "assistant_message", text: "Done.", turnId: "t2" },
  ];
  const turnThree = { at: 30, type: "user_message", text: "Third", turnId: "t3" };
  publish([...turnTwo, turnThree]);
  contexts.noteTurnTpsMissing("a", "t3", 30);
  const third = contexts.latestTurnEntry("a");
  assert.ok(third && third.at === 30 && third.context.asked === "Third", "no entry for the failed third turn");

  // The fourth turn is running and the page that arrives recognizes only the second turn.
  const stale = contexts.buildTurnContextScan(turnTwo, "t4");
  contexts.publishCardContexts("a", stale.contexts, stale.latest);
  const kept = contexts.latestTurnEntry("a");
  assert.ok(kept && kept.at === 30, "a page that only knows turn two moved the entry off the failed third turn");
  assert.equal(kept, third, "the stale page replaced the stored trailing object");
  assert.equal(kept.context.asked, "Third");

  // The fourth turn answers: the entry moves to it.
  publish([
    ...turnTwo,
    turnThree,
    { at: 40, type: "user_message", text: "Fourth", turnId: "t4" },
    { at: 41, type: "tool_call", detail: { type: "edit", filePath: "src/fourth.ts" }, turnId: "t4" },
    { at: 50, type: "assistant_message", text: "Done.", turnId: "t4" },
  ]);
  const fourth = contexts.latestTurnEntry("a");
  assert.ok(fourth && fourth.at === 50, "the entry did not move to the answered fourth turn");
  assert.equal(fourth.context.asked, "Fourth");
  assert.equal(fourth.context.fileDetails[0].path, "src/fourth.ts");
  h.unmount(); h.dispose();
});

test("when a third message is sent and its turn runs, the entry stays on the marked second turn", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const publish = (entries, streamingTurnId = null) => {
    const scan = contexts.buildTurnContextScan(entries, streamingTurnId);
    contexts.publishCardContexts("a", scan.contexts, scan.latest);
  };
  const turnTwo = [
    { at: 10, type: "user_message", text: "Second", turnId: "t2" },
    { at: 11, type: "tool_call", detail: { type: "edit", filePath: "src/second.ts" }, turnId: "t2" },
    { at: 22, type: "assistant_message", text: "Done.", turnId: "t2" },
  ];
  publish(turnTwo);
  contexts.noteTurnTpsMissing("a", "t2", 22);
  const stored = contexts.latestTurnEntry("a");
  assert.ok(stored && stored.at === 22 && stored.context.asked === "Second");

  publish([
    ...turnTwo,
    { at: 30, type: "user_message", text: "Third", turnId: "t3" },
    { at: 31, type: "tool_call", detail: { type: "edit", filePath: "src/third.ts" }, turnId: "t3" },
  ], "t3");
  const running = contexts.latestTurnEntry("a");
  assert.ok(running && running.at === 22, "the entry followed the running third turn");
  assert.equal(running.context.asked, "Second");
  assert.equal(running, stored, "the running page replaced the stored entry object");
  h.unmount(); h.dispose();
});

test("after a mark, the same late older page replaces the stored entry as before", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const publish = entries => {
    const scan = contexts.buildTurnContextScan(entries, null);
    contexts.publishCardContexts("a", scan.contexts, scan.latest);
  };
  publish([
    { at: 10, type: "user_message", text: "New task", turnId: "t2" },
    { at: 11, type: "tool_call", detail: { type: "edit", filePath: "src/new.ts" }, turnId: "t2" },
    { at: 22, type: "assistant_message", text: "Done.", turnId: "t2" },
  ]);
  assert.equal(contexts.latestTurnEntry("a").at, 22);
  contexts.noteTurnTpsMissing("a", "end:8", 8);
  contexts.invalidateLatestTurn("a");
  publish([{ at: 8, type: "user_message", text: "Old prompt" }]);
  const after = contexts.latestTurnEntry("a");
  assert.ok(after && after.at === 8, "a marked older page did not replace the stored turn");
  assert.equal(after.context.asked, "Old prompt");
  h.unmount(); h.dispose();
});

const replylessTurnTwo = [
  { at: 10, type: "user_message", text: "Second", turnId: "t2" },
  { at: 11, type: "tool_call", detail: { type: "edit", filePath: "src/second.ts" }, turnId: "t2" },
  { at: 22, type: "assistant_message", text: "Done.", turnId: "t2" },
];
const replylessThird = { at: 30, type: "user_message", text: "Third", turnId: "t3" };
const replylessFourth = { at: 40, type: "user_message", text: "Fourth", turnId: "t4" };

test("a reply-less third turn keeps the entry while the fourth message is sent and runs", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const publish = (entries, streamingTurnId = null) => {
    const scan = contexts.buildTurnContextScan(entries, streamingTurnId);
    contexts.publishCardContexts("a", scan.contexts, scan.latest);
  };
  publish([...replylessTurnTwo, replylessThird]);
  contexts.noteTurnTpsMissing("a", "t3", 30);
  const third = contexts.latestTurnEntry("a");
  assert.ok(third && third.at === 30 && third.context.asked === "Third", "no entry for the failed third turn");

  // The fourth message is sent: the page ends in two user-only turns and no turn runs.
  publish([...replylessTurnTwo, replylessThird, replylessFourth]);
  const sent = contexts.latestTurnEntry("a");
  assert.ok(sent && sent.at === 30, "the page right after sending the fourth message moved the entry");
  assert.equal(sent.context.asked, "Third");
  assert.equal(sent, third);

  // The fourth turn starts running.
  publish([...replylessTurnTwo, replylessThird, replylessFourth], "t4");
  const running = contexts.latestTurnEntry("a");
  assert.ok(running && running.at === 30, "the running fourth turn moved the entry");
  assert.equal(running.context.asked, "Third");
  assert.equal(running, third);

  // A refresh while the fourth turn runs only recognizes the second turn.
  const stale = contexts.buildTurnContextScan(replylessTurnTwo, "t4");
  contexts.publishCardContexts("a", stale.contexts, stale.latest);
  const refreshed = contexts.latestTurnEntry("a");
  assert.ok(refreshed && refreshed.at === 30, "a refresh that only knows turn two moved the entry");
  assert.equal(refreshed.context.asked, "Third");
  assert.equal(refreshed, third);
  h.unmount(); h.dispose();
});

test("an answered fourth turn moves the entry off the failed third turn", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const publish = entries => {
    const scan = contexts.buildTurnContextScan(entries, null);
    contexts.publishCardContexts("a", scan.contexts, scan.latest);
  };
  publish([...replylessTurnTwo, replylessThird]);
  contexts.noteTurnTpsMissing("a", "t3", 30);
  publish([
    ...replylessTurnTwo,
    replylessThird,
    replylessFourth,
    { at: 41, type: "tool_call", detail: { type: "edit", filePath: "src/fourth.ts" }, turnId: "t4" },
    { at: 50, type: "assistant_message", text: "Done.", turnId: "t4" },
  ]);
  const fourth = contexts.latestTurnEntry("a");
  assert.ok(fourth && fourth.at === 50, "the entry did not move to the answered fourth turn");
  assert.equal(fourth.context.asked, "Fourth");
  assert.equal(fourth.context.fileDetails[0].path, "src/fourth.ts");
  h.unmount(); h.dispose();
});

test("a reply-less fourth turn ending with its own marker moves the entry to it", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const publish = entries => {
    const scan = contexts.buildTurnContextScan(entries, null);
    contexts.publishCardContexts("a", scan.contexts, scan.latest);
  };
  publish([...replylessTurnTwo, replylessThird]);
  contexts.noteTurnTpsMissing("a", "t3", 30);
  publish([...replylessTurnTwo, replylessThird, replylessFourth]);
  contexts.noteTurnTpsMissing("a", "t4", 40);
  const fourth = contexts.latestTurnEntry("a");
  assert.ok(fourth && fourth.at === 40, "the entry did not move to the failed fourth turn");
  assert.equal(fourth.context.asked, "Fourth");
  h.unmount(); h.dispose();
});

test("two user messages in a row under the second turn's marker keep the entry on that turn", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const publish = entries => {
    const scan = contexts.buildTurnContextScan(entries, null);
    contexts.publishCardContexts("a", scan.contexts, scan.latest);
  };
  publish(replylessTurnTwo);
  contexts.noteTurnTpsMissing("a", "t2", 22);
  const second = contexts.latestTurnEntry("a");
  assert.ok(second && second.at === 22 && second.context.asked === "Second", "no entry for the answered second turn");
  publish([
    ...replylessTurnTwo,
    { at: 30, type: "user_message", text: "Third", turnId: "t3" },
    { at: 40, type: "user_message", text: "Fourth", turnId: "t4" },
  ]);
  const after = contexts.latestTurnEntry("a");
  assert.ok(after && after.at === 22, "an unclaimed user-only turn became the entry");
  assert.equal(after.context.asked, "Second");
  assert.equal(after, second);
  h.unmount(); h.dispose();
});

test("a provisional marker on the reply-less third turn draws no entry", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const scan = contexts.buildTurnContextScan([...replylessTurnTwo, replylessThird], null);
  contexts.publishCardContexts("a", scan.contexts, scan.latest);
  contexts.noteTurnTpsMissing("a", "t3", 30, true);
  assert.equal(contexts.latestTurnEntry("a"), null, "a provisional marker drew an entry");
  h.unmount(); h.dispose();
});

test("two identical pages that end in unanswered turns keep the same entry object", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const publish = entries => {
    const scan = contexts.buildTurnContextScan(entries, null);
    contexts.publishCardContexts("a", scan.contexts, scan.latest);
  };
  publish([...replylessTurnTwo, replylessThird]);
  contexts.noteTurnTpsMissing("a", "t3", 30);
  const page = [...replylessTurnTwo, replylessThird, replylessFourth];
  publish(page);
  const first = contexts.latestTurnEntry("a");
  assert.ok(first && first.at === 30, "no entry for the failed third turn after the fourth message");
  publish(page);
  assert.equal(contexts.latestTurnEntry("a"), first, "an identical page replaced the entry object");
  h.unmount(); h.dispose();
});

test("only the newest eight reply-less turns are kept after the answered turn", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const publish = entries => {
    const scan = contexts.buildTurnContextScan(entries, null);
    contexts.publishCardContexts("a", scan.contexts, scan.latest);
  };
  publish(replylessTurnTwo);
  const many = [...replylessTurnTwo];
  for (let index = 0; index < 9; index += 1) {
    many.push({ at: 30 + index, type: "user_message", text: `Note ${index}`, turnId: `u${index}` });
  }
  publish(many);
  contexts.noteTurnTpsMissing("a", "u0", 30);
  const entry = contexts.latestTurnEntry("a");
  assert.ok(entry && entry.at === 22, "a dropped older user-only turn was still counted");
  assert.equal(entry.context.asked, "Second");
  h.unmount(); h.dispose();
});

test("a running final turn still collects an earlier reply-less turn from the same page", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const scan = contexts.buildTurnContextScan([
    ...replylessTurnTwo,
    replylessThird,
    replylessFourth,
    { at: 41, type: "tool_call", detail: { type: "edit", filePath: "src/fourth.ts" }, turnId: "t4" },
  ], "t4");
  contexts.publishCardContexts("a", scan.contexts, scan.latest);
  contexts.noteTurnTpsMissing("a", "t3", 30);
  const entry = contexts.latestTurnEntry("a");
  assert.ok(entry && entry.at === 30, "the earlier reply-less turn was not collected while the last turn runs");
  assert.equal(entry.context.asked, "Third");
  h.unmount(); h.dispose();
});

test("the asked line skips a compaction summary and keeps words carried in a merged row", () => {
  const h = createToolHarness("ios", { agents: { a: { status: "idle" } } });
  const contexts = h.load("client/answer-context.ts");
  const END = "--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---";
  const publish = entries => {
    const scan = contexts.buildTurnContextScan(entries, null);
    contexts.publishCardContexts("a", scan.contexts, scan.latest);
  };
  publish([
    { at: 10, type: "user_message", text: "[CONTEXT COMPACTION — REFERENCE ONLY] summary", turnId: "t1" },
    { at: 11, type: "assistant_message", text: "Done.", turnId: "t1" },
  ]);
  assert.equal(contexts.latestTurnEntry("a")?.context.asked ?? null, null, "a standalone summary is not the asked line");
  publish([
    { at: 10, type: "user_message", text: `[CONTEXT COMPACTION — REFERENCE ONLY] s\n\n${END}\n\nthe real question`, turnId: "t2" },
    { at: 11, type: "assistant_message", text: "Done.", turnId: "t2" },
  ]);
  assert.equal(contexts.latestTurnEntry("a")?.context.asked, "the real question");
  h.unmount(); h.dispose();
});
