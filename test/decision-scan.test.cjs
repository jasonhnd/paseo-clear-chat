const assert = require("node:assert/strict");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const scanModule = tsModules.load(join(repositoryRoot, "server/decision-scan.ts"));

const REPLY = [
  "**1）Which plan?**",
  "A. Basic",
  "B. Pro",
  "**2）Which date?**",
  "A. Monday",
  "B. Tuesday",
  "",
  "Reply with 1A 2B.",
].join("\n");

const FROM = Date.UTC(2026, 11, 1, 0, 0);
const UNTIL = Date.UTC(2026, 11, 2, 0, 0);
const ANSWER_AT = Date.UTC(2026, 11, 1, 3, 30);
const CARD_AT = Date.UTC(2026, 11, 1, 3, 0);

function agent(id, overrides = {}) {
  return {
    id,
    title: `Talk ${id}`,
    updatedAt: new Date(ANSWER_AT).toISOString(),
    lastUserMessageAt: new Date(ANSWER_AT).toISOString(),
    labels: {},
    runtimeInfo: { sessionId: `session-${id}` },
    ...overrides,
  };
}

function entry(type, text, at, seq, messageId) {
  return {
    timestamp: new Date(at).toISOString(),
    seqStart: seq,
    item: type === "user" ? { type: "user_message", text, messageId } : { type: "assistant_message", text, messageId },
  };
}

/**
 * A directory of conversations whose timelines are page arrays, newest page first: the tail
 * page is `pages[0]`, and a `before` cursor picks the next one.
 */
function fakePaseo(agents, timelines) {
  const calls = [];
  return {
    calls,
    agents: {
      async list() {
        return { entries: agents.map(value => ({ agent: value })), pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref(id) {
        return {
          timeline: {
            async refetch(options) {
              calls.push({ id, ...options });
              const pages = timelines[id];
              if (typeof pages === "function") return pages(options);
              if (!pages) throw new Error("no timeline");
              const index = options.direction === "before" ? (options.cursor?.index ?? 0) + 1 : 0;
              const raw = pages[index];
              if (!raw) return { entries: [], hasOlder: false, startCursor: null, error: null, gap: false, staleCursor: false };
              const page = Array.isArray(raw) ? { entries: raw } : raw;
              return {
                entries: page.entries,
                hasOlder: index + 1 < pages.length,
                startCursor: { epoch: "e1", seq: 10 - index, index },
                error: null,
                gap: false,
                staleCursor: false,
              };
            },
          },
        };
      },
    },
  };
}

test("an answer is paired with the nearest agent reply before it", async () => {
  const paseo = fakePaseo([agent("a")], {
    a: [[
      entry("assistant", REPLY, CARD_AT, 1, "card-1"),
      entry("user", "1A 2B", ANSWER_AT, 2, "answer-1"),
      entry("assistant", "Done, choosing Basic and Monday.", ANSWER_AT + 60_000, 3, "reply-2"),
    ]],
  });
  const result = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL });
  assert.equal(result.scanned, 1);
  assert.deepEqual(result.decisions.map(decision => [
    decision.question, decision.questionTitle, decision.letter, decision.optionText, decision.messageId, decision.source,
  ]), [
    [1, "Which plan?", "A", "Basic", "answer-1", "card"],
    [2, "Which date?", "B", "Tuesday", "answer-1", "card"],
  ]);
  // Both records of one message share its identity and differ by question, so their keys differ.
  assert.equal(new Set(result.decisions.map(decision => decision.key)).size, 2);
  assert.equal(result.decisions[0].agentId, "a");
  assert.equal(result.decisions[0].title, "Talk a");
});

test("an answer before the window is not a decision of this scan", async () => {
  const paseo = fakePaseo([agent("a")], {
    a: [[
      entry("assistant", REPLY, CARD_AT - 2 * 86_400_000, 1, "card-1"),
      entry("user", "1A 2B", ANSWER_AT - 2 * 86_400_000, 2, "answer-1"),
    ]],
  });
  const result = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL });
  assert.deepEqual(result.decisions, []);
});

test("a conversation whose timeline fails is skipped whole, not half-read", async () => {
  const paseo = fakePaseo([agent("a"), agent("b")], {
    a: [[entry("assistant", REPLY, CARD_AT, 1, "card-1"), entry("user", "1A 2B", ANSWER_AT, 2, "answer-1")]],
    b: () => { throw new Error("timeline unavailable"); },
  });
  const result = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL });
  assert.equal(result.decisions.length, 2, "the readable conversation is still recorded");
  assert.equal(result.skipped, 1);
});

test("a card on an older page is found by paging back", async () => {
  const paseo = fakePaseo([agent("a")], {
    a: [
      { entries: [entry("user", "1A 2B", ANSWER_AT, 3, "answer-1")] },
      { entries: [entry("assistant", REPLY, CARD_AT, 2, "card-1")] },
    ],
  });
  const result = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL });
  assert.equal(result.decisions.length, 2);
  assert.deepEqual(result.decisions.map(decision => decision.questionTitle), ["Which plan?", "Which date?"]);
});

test("a machine message is not a decision even when it looks like one", async () => {
  const paseo = fakePaseo([agent("a")], {
    a: [[
      entry("assistant", REPLY, CARD_AT, 1, "card-1"),
      entry("user", "CONTEXT: some pasted material 1A 2B", ANSWER_AT, 2, "answer-1"),
    ]],
  });
  const result = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL });
  assert.deepEqual(result.decisions, []);
});

test("a host error prefix on a user row is still the person's words", () => {
  // The prefix is host text only on assistant rows; the scan must read a user row that
  // opens with it as the person, so a later answer in that row still belongs to them.
  assert.equal(scanModule.readUserTurn("[System Error] ACP agent exited unexpectedly (1)\n1A 2B").kind, "human");
  assert.equal(scanModule.readUserTurn("[Error] plugin command failed\n1A 2B").kind, "human");
  assert.equal(scanModule.readUserTurn("CONTEXT: pasted material\n1A 2B").kind, "machine");
});

test("a conversation whose last activity is older than the window is not opened", async () => {
  const paseo = fakePaseo([agent("a", { lastUserMessageAt: new Date(FROM - 86_400_000).toISOString(), updatedAt: new Date(FROM - 86_400_000).toISOString() })], {
    a: [[entry("assistant", REPLY, CARD_AT, 1, "card-1"), entry("user", "1A 2B", ANSWER_AT, 2, "answer-1")]],
  });
  const result = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL });
  assert.equal(result.scanned, 0);
  assert.deepEqual(result.decisions, []);
  assert.deepEqual(paseo.calls, []);
});

test("a host without the timeline API answers with nothing instead of throwing", async () => {
  const result = await scanModule.collectDecisions({ agents: { list: async () => ({ entries: [], pageInfo: { hasMore: false } }) } }, { from: FROM, until: UNTIL });
  assert.deepEqual(result, { decisions: [], skipped: 0, partial: 0, deferred: 0, scanned: 0, directoryError: false });
  assert.deepEqual(await scanModule.collectDecisions(null, { from: FROM, until: UNTIL }), {
    decisions: [], skipped: 0, partial: 0, deferred: 0, scanned: 0, directoryError: false,
  });
});

test("a failed conversation directory is reported so the caller can answer without decisions", async () => {
  const paseo = { agents: { list: async () => { throw new Error("directory down"); }, ref() { throw new Error("no"); } } };
  const logged = [];
  const result = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL, log: (message) => logged.push(message) });
  assert.equal(result.directoryError, true);
  assert.deepEqual(result.decisions, []);
  assert.equal(logged.length, 1);
});

test("a read that stops at its page budget is reported as partial, not settled", async () => {
  const paseo = {
    agents: {
      async list() {
        return { entries: [{ agent: agent("a") }], pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref() {
        return {
          timeline: {
            // Always one more older page, so the read can never reach the start of the window.
            async refetch(options) {
              const seq = options.cursor?.seq ?? 100;
              return {
                entries: [entry("assistant", REPLY, CARD_AT, seq)],
                hasOlder: true,
                startCursor: { epoch: "e1", seq: seq - 1 },
                error: null,
                gap: false,
                staleCursor: false,
              };
            },
          },
        };
      },
    },
  };
  const result = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL, maxPages: 3 });
  assert.equal(result.partial, 1, "the day is not settled");
  assert.equal(result.skipped, 0);
});

test("a deadline stops the scan and names what it did not open", async () => {
  const conversations = [agent("a"), agent("b"), agent("c")];
  const paseo = fakePaseo(conversations, {
    a: [[entry("assistant", REPLY, CARD_AT, 1), entry("user", "1A 2B", ANSWER_AT, 2)]],
    b: [[entry("assistant", REPLY, CARD_AT, 1), entry("user", "1A 2B", ANSWER_AT, 2)]],
    c: [[entry("assistant", REPLY, CARD_AT, 1), entry("user", "1A 2B", ANSWER_AT, 2)]],
  });
  const result = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL, deadline: Date.now() - 1 });
  assert.equal(result.deferred, 3);
  assert.equal(result.scanned, 0, "no conversation was opened, so none counts as scanned");
  assert.deepEqual(paseo.calls, [], "no timeline was opened after the deadline");
});
test("a page call that outlives the deadline stops the scan inside the budget", async () => {
  const conversations = [agent("a"), agent("b")];
  const paseo = fakePaseo(conversations, {
    a: async () => {
      await new Promise(resolve => setTimeout(resolve, 1000));
      return { entries: [entry("assistant", REPLY, CARD_AT, 1)], hasOlder: false, startCursor: null, error: null, gap: false, staleCursor: false };
    },
    b: [[entry("assistant", REPLY, CARD_AT, 1), entry("user", "1A 2B", ANSWER_AT, 2)]],
  });
  const started = Date.now();
  const result = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL, deadline: started + 60 });
  const elapsed = Date.now() - started;
  // Wide margin for a loaded CI machine; the point is that the scan does not wait out the 1s page.
  assert.ok(elapsed < 800, `the scan returned in ${elapsed}ms, not after the 1000ms page`);
  assert.equal(result.partial, 1, "the timed-out conversation is not settled");
});


test("the scan looks back for the card and stops at another answer", async () => {
  const note = "The draft is ready.";
  const build = (entries) => fakePaseo([agent("a")], { a: [entries] });
  const run = async paseo => (await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL })).decisions
    .map(decision => [decision.question, decision.letter, decision.unmatched]);

  // The card is one reply back, with an ordinary reply in between.
  assert.deepEqual(await run(build([
    entry("assistant", REPLY, CARD_AT - 180, 1),
    entry("assistant", note, CARD_AT - 120, 2),
    entry("user", "1A 2B", ANSWER_AT, 3),
  ])), [[1, "A", false], [2, "B", false]]);

  // Three replies back still reaches it.
  assert.deepEqual(await run(build([
    entry("assistant", REPLY, CARD_AT - 240, 1),
    entry("assistant", "b", CARD_AT - 200, 2),
    entry("assistant", "c", CARD_AT - 160, 3),
    entry("assistant", note, CARD_AT - 120, 4),
    entry("user", "1A", ANSWER_AT, 5),
  ])), [[1, "A", false]]);

  // Four replies back is too far: the answer is kept unmatched, not dropped.
  assert.deepEqual(await run(build([
    entry("assistant", REPLY, CARD_AT - 300, 1),
    entry("assistant", "b", CARD_AT - 260, 2),
    entry("assistant", "c", CARD_AT - 220, 3),
    entry("assistant", "d", CARD_AT - 180, 4),
    entry("assistant", note, CARD_AT - 140, 5),
    entry("user", "1A", ANSWER_AT, 6),
  ])), [[1, "A", true]]);

  // The same card answered in two messages: both answers belong to it.
  assert.deepEqual((await run(build([
    entry("assistant", REPLY, CARD_AT - 300, 1),
    entry("user", "1A", CARD_AT - 240, 2),
    entry("assistant", note, CARD_AT - 200, 3),
    entry("user", "2B", ANSWER_AT, 4),
  ]))), [[1, "A", false], [2, "B", false]]);

  // Answering the same question again is a new record, still on the same card.
  assert.deepEqual((await run(build([
    entry("assistant", REPLY, CARD_AT - 300, 1),
    entry("user", "1A", CARD_AT - 240, 2),
    entry("assistant", note, CARD_AT - 200, 3),
    entry("user", "1B", ANSWER_AT, 4),
  ]))), [[1, "A", false], [1, "B", false]]);

  // A card before the window still pairs an answer inside it, and an answer before the window
  // does not turn the later one into an unmatched record.
  assert.deepEqual((await run(build([
    entry("assistant", REPLY, FROM - 3 * 60 * 60 * 1000, 1),
    entry("user", "1A", FROM - 2 * 60 * 60 * 1000, 2),
    entry("assistant", note, FROM - 60 * 60 * 1000, 3),
    entry("user", "2B", FROM + 60 * 60 * 1000, 4),
  ]))), [[2, "B", false]]);

  // A bare letter with no card in reach is chat, not a decision.
  assert.deepEqual(await run(build([
    entry("assistant", note, CARD_AT - 120, 1),
    entry("user", "a", ANSWER_AT, 2),
  ])), []);
});

// --- One repository is one project: the scan records the workspace's repository root ---

function timelineOf(at = ANSWER_AT) {
  return {
    a: [[
      entry("assistant", REPLY, at - 30_000, 1, "card-1"),
      entry("user", "1A 2B", at, 2, "answer-1"),
    ]],
  };
}

function withWorkspaces(paseo, entries) {
  let calls = 0;
  paseo.workspaces = {
    get calls() { return calls; },
    async list() { calls += 1; return { entries }; },
  };
  return paseo;
}

test("a decision records the repository root of its workspace beside the cwd", async () => {
  const paseo = withWorkspaces(
    fakePaseo([agent("a", { cwd: "/work/shop-api", workspaceId: "ws-wt" })], timelineOf()),
    [{ id: "ws-wt", workspaceKind: "worktree", projectKind: "git", projectRootPath: "/work/shop", workspaceDirectory: "/work/shop-api" }],
  );
  const result = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL });
  assert.equal(result.decisions.length, 2);
  for (const decision of result.decisions) {
    assert.equal(decision.project, "/work/shop-api", "the cwd is still recorded as it was");
    assert.equal(decision.projectRoot, "/work/shop", "and the root the worktree shares");
  }
});

test("one workspace list serves the whole scan", async () => {
  const paseo = withWorkspaces(
    fakePaseo([
      agent("a", { cwd: "/work/shop", workspaceId: "ws-main" }),
      agent("b", { cwd: "/work/shop-api", workspaceId: "ws-wt" }),
    ], {
      a: [[entry("assistant", REPLY, CARD_AT, 1, "card-a"), entry("user", "1A 2B", ANSWER_AT, 2, "answer-a")]],
      b: [[entry("assistant", REPLY, CARD_AT, 1, "card-b"), entry("user", "1A 2B", ANSWER_AT, 2, "answer-b")]],
    }),
    [
      { id: "ws-main", workspaceKind: "checkout", projectKind: "git", projectRootPath: "/work/shop", workspaceDirectory: "/work/shop" },
      { id: "ws-wt", workspaceKind: "worktree", projectKind: "git", projectRootPath: "/work/shop", workspaceDirectory: "/work/shop-api" },
    ],
  );
  const result = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL });
  assert.equal(paseo.workspaces.calls, 1, "one list call for both conversations");
  assert.deepEqual([...new Set(result.decisions.map(decision => decision.projectRoot))], ["/work/shop"]);
  assert.deepEqual([...new Set(result.decisions.map(decision => decision.project))].sort(), ["/work/shop", "/work/shop-api"]);
});

test("a host without a workspace list, a non-git workspace and a failed list keep the cwd alone", async () => {
  const cases = [
    fakePaseo([agent("a", { cwd: "/work/notes", workspaceId: "ws-1" })], timelineOf()),
    withWorkspaces(fakePaseo([agent("a", { cwd: "/work/notes", workspaceId: "ws-1" })], timelineOf()),
      [{ id: "ws-1", workspaceKind: "directory", projectKind: "non_git", projectRootPath: "/work/notes", workspaceDirectory: "/work/notes" }]),
    (() => {
      const paseo = fakePaseo([agent("a", { cwd: "/work/notes", workspaceId: "ws-1" })], timelineOf());
      paseo.workspaces = { async list() { throw new Error("no workspace API"); } };
      return paseo;
    })(),
  ];
  for (const paseo of cases) {
    const result = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL, log: () => {} });
    assert.equal(result.decisions.length, 2);
    for (const decision of result.decisions) {
      assert.equal(decision.project, "/work/notes");
      assert.equal("projectRoot" in decision, false, "no empty or guessed root is written");
    }
  }
});

test("a scanned decision is found by a card asking for the repository root", async () => {
  const paseo = withWorkspaces(
    fakePaseo([agent("a", { cwd: "/work/shop-api", workspaceId: "ws-wt" })], timelineOf()),
    [{ id: "ws-wt", workspaceKind: "worktree", projectKind: "git", projectRootPath: "/work/shop", workspaceDirectory: "/work/shop-api" }],
  );
  const scan = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL });
  const recall = tsModules.load(join(repositoryRoot, "shared/decision-recall.ts"));
  const question = { text: "Which plan?", options: [{ letter: "A", text: "Basic" }, { letter: "B", text: "Pro" }] };
  const query = project => ({ project, agentId: "other-talk", at: ANSWER_AT + 1000, question });
  assert.equal(recall.findPreviousDecision(scan.decisions, query("/work/shop"), { now: ANSWER_AT + 1000 }).letter, "A");
  // The worktree's own directory is not a project of its own any more.
  assert.equal(recall.findPreviousDecision(scan.decisions, query("/work/shop-api"), { now: ANSWER_AT + 1000 }), null);
});

const ONE_QUESTION_REPLY = [
  "**1）Which plan?**",
  "A. Basic",
  "B. Pro",
  "",
  "Reply with a letter.",
].join("\n");

test("a typed choice with a lead-in is scanned as a decision", async () => {
  const paseo = fakePaseo([agent("a")], {
    a: [[
      entry("assistant", ONE_QUESTION_REPLY, CARD_AT, 1, "card-1"),
      entry("user", "选 A", ANSWER_AT, 2, "answer-1"),
    ]],
  });
  const result = await scanModule.collectDecisions(paseo, { from: FROM, until: UNTIL });
  assert.deepEqual(result.decisions.map(decision => [
    decision.question, decision.questionTitle, decision.letter, decision.optionText, decision.source, decision.messageId,
  ]), [[1, "Which plan?", "A", "Basic", "typed", "answer-1"]]);
  assert.equal(result.decisions[0].unmatched, false);
  assert.equal(result.decisions[0].text, "选 A");
  assert.equal(new Set(result.decisions.map(decision => decision.key)).size, 1);

  // A second lead-in message on the same card is its own decision with its own key.
  const two = fakePaseo([agent("a")], {
    a: [[
      entry("assistant", ONE_QUESTION_REPLY, CARD_AT, 1, "card-1"),
      entry("user", "选 A", ANSWER_AT, 2, "answer-1"),
      entry("user", "就 B 吧", ANSWER_AT + 60_000, 3, "answer-2"),
    ]],
  });
  const both = await scanModule.collectDecisions(two, { from: FROM, until: UNTIL });
  assert.deepEqual(both.decisions.map(decision => [decision.letter, decision.optionText, decision.messageId]), [
    ["A", "Basic", "answer-1"],
    ["B", "Pro", "answer-2"],
  ]);
  assert.equal(new Set(both.decisions.map(decision => decision.key)).size, 2);
});
