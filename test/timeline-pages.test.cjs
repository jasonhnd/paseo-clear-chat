// 0.23.0 bounded timeline pages: a page holds at most 200 rows and 512 KiB, and
// wholeTurns no longer guarantees a whole turn. These tests use a fake host with those
// limits and require each reader to walk back within its own caps.
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const os = require("node:os");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const root = resolve(__dirname, "..");
const MAX_ROWS = 200;
const MAX_BYTES = 512 * 1024;
const agentId = "00000000-0000-4000-8000-000000000001";
const cardMessageId = "clear-chat-answer:10:example";
const openedAt = "2026-01-01T00:00:00.000Z";
const QUESTION = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";
const done = { kind: "completed" };

function row(seq, item, turnId, timestamp = openedAt) {
  return {
    provider: "mock",
    seqStart: seq,
    seqEnd: seq,
    sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
    collapsed: [],
    turnId,
    timestamp,
    item,
  };
}

const answerRow = (seq, turnId = "t1") =>
  row(seq, { type: "user_message", clientMessageId: cardMessageId, text: "1A" }, turnId);

const shellRow = (seq, turnId = "t1") =>
  row(seq, { type: "tool_call", callId: `call-${seq}`, name: "shell", status: "completed",
    detail: { type: "shell", command: `step ${seq}`, exitCode: 0, output: "ok" } }, turnId);

const textRow = (seq, text, turnId = "t1") =>
  row(seq, { type: "assistant_message", text }, turnId);

/** A 0.23.0-shaped timeline: at most 200 rows and 512 KiB of JSON per page. */
function pagedTimeline(rows, { epoch = "e1" } = {}) {
  const calls = [];
  const size = entry => Buffer.byteLength(JSON.stringify(entry), "utf8");
  const page = (subset, before) => {
    let total = 2;
    let start = subset.length;
    const maxRows = typeof optionsLimit === "number" && optionsLimit > 0 ? Math.min(MAX_ROWS, optionsLimit) : MAX_ROWS;
    for (let index = subset.length - 1; index >= 0; index -= 1) {
      const count = subset.length - index;
      const added = size(subset[index]) + (count > 1 ? 1 : 0);
      if (count > 1 && (count > maxRows || total + added > MAX_BYTES)) break;
      total += added;
      start = index;
    }
    const entries = subset.slice(start);
    const firstSeq = entries.length ? entries[0].seqStart : null;
    const hasOlder = firstSeq !== null && rows.some(entry => entry.seqStart < firstSeq);
    return {
      requestId: "r", agentId, agent: null, direction: before ? "before" : "tail", projection: "projected",
      epoch, reset: false, staleCursor: false, gap: false,
      window: { minSeq: rows[0].seqStart, maxSeq: rows.at(-1).seqEnd, nextSeq: rows.at(-1).seqEnd + 1 },
      startCursor: entries.length ? { epoch, seq: entries[0].seqStart } : null,
      endCursor: entries.length ? { epoch, seq: entries.at(-1).seqEnd } : null,
      hasOlder, hasNewer: before, entries, error: null,
    };
  };
  let optionsLimit;
  return {
    calls,
    async refetch(options = {}) {
      calls.push(options);
      const before = options.direction === "before";
      optionsLimit = before ? options.limit : undefined;
      const subset = before ? rows.filter(entry => entry.seqStart < options.cursor.seq) : rows;
      return page(subset, before);
    },
  };
}

/** An old-host timeline: wholeTurns returns the whole last turn, hasOlder is truthful, limit is honored. */
function wholeTimeline(rows, { epoch = "e1" } = {}) {
  const calls = [];
  const tailTurn = rows.at(-1).turnId;
  const shape = (entries, before, hasOlder) => ({
    requestId: "r", agentId, agent: null, direction: before ? "before" : "tail", projection: "projected",
    epoch, reset: false, staleCursor: false, gap: false,
    window: { minSeq: rows[0].seqStart, maxSeq: rows.at(-1).seqEnd, nextSeq: rows.at(-1).seqEnd + 1 },
    startCursor: entries.length ? { epoch, seq: entries[0].seqStart } : null,
    endCursor: entries.length ? { epoch, seq: entries.at(-1).seqEnd } : null,
    hasOlder, hasNewer: before, entries, error: null,
  });
  return {
    calls,
    async refetch(options = {}) {
      calls.push(options);
      const before = options.direction === "before";
      if (!before) {
        const entries = rows.filter(entry => entry.turnId === tailTurn);
        const hasOlder = entries.length > 0 && rows.some(entry => entry.seqStart < entries[0].seqStart);
        return shape(entries, false, hasOlder);
      }
      const subset = rows.filter(entry => entry.seqStart < options.cursor.seq);
      const limit = typeof options.limit === "number" && options.limit > 0 ? options.limit : MAX_ROWS;
      const entries = subset.slice(-limit);
      const hasOlder = entries.length > 0 && rows.some(entry => entry.seqStart < entries[0].seqStart);
      return shape(entries, true, hasOlder);
    },
  };
}

// ---------------------------------------------------------------------------
// answer-outcomes: the turn receipt must see the whole turn.
// ---------------------------------------------------------------------------

function outcomeFixture(t) {
  const home = mkdtempSync(join(os.tmpdir(), "clear-chat-pages-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  const modules = createTsModules();
  const hooks = new Map();
  const handlers = new Map();
  const stop = modules.load(join(root, "index.server.ts")).default({
    registerSettings: () => ({ read: async () => ({ status: "invalid" }) }),
    handle: (contract, handler) => handlers.set(contract.name, handler),
    addHook: (name, handler) => { hooks.set(name, handler); return () => hooks.delete(name); },
  });
  const updates = [];
  const controller = new AbortController();
  t.after(async () => {
    const errors = [];
    for (const step of [
      () => stop(),
      () => rmSync(home, { recursive: true, force: true }),
      () => {
        if (previous === undefined) delete process.env.PASEO_HOME;
        else process.env.PASEO_HOME = previous;
      },
      () => controller.abort(),
    ]) {
      try {
        await step();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "test teardown failed");
  });
  handlers.get("answers.outcomes")({}, { signal: controller.signal, push: async update => updates.push(update) });
  handlers.get("answers.sent")({ agentId, messageId: cardMessageId });
  const agent = { id: agentId };
  const run = async (timeline, turnId = "t1") => {
    hooks.get("agent.turn.before")({ agent, turnId }, { paseo: {} });
    await hooks.get("agent.turn.after")({ agent, turnId, outcome: done }, {
      paseo: { agents: { ref: id => (id === agentId ? { timeline } : {}) } },
    });
  };
  return { updates, run, timeline: rows => pagedTimeline(rows) };
}

test("page walk: a 260-row turn whose opener is the card answer still reports the outcome", async t => {
  const f = outcomeFixture(t);
  const rows = [answerRow(1), ...Array.from({ length: 259 }, (_, index) => shellRow(index + 2))];
  const timeline = f.timeline(rows);
  await f.run(timeline);
  assert.equal(f.updates.length, 1, "the turn receipt is published");
  assert.equal(f.updates[0].messageId, cardMessageId);
  assert.equal(f.updates[0].outcome.commands, 259);
  assert.equal(f.updates[0].outcome.files, 0);
  assert.equal(timeline.calls.length, 3, "the cut tail page peeks one row, then reads the older page");
  assert.deepEqual(timeline.calls[0], { direction: "tail", limit: 1, wholeTurns: true, projection: "projected" });
  assert.equal(timeline.calls[1].direction, "before");
  assert.equal(timeline.calls[1].limit, 1, "the peek reads a single row");
  assert.equal(timeline.calls[1].cursor.seq, rows[60].seqStart);
  assert.equal(timeline.calls[2].direction, "before");
  assert.equal(timeline.calls[2].limit, undefined, "same-turn peek falls back to full pages");
  assert.equal(timeline.calls[2].cursor.seq, rows[59].seqStart);
});

test("page walk: a steered user message at the page edge is not taken for the opener", async t => {
  const f = outcomeFixture(t);
  const rows = [
    row(5, { type: "user_message", text: "earlier turn question" }, "prev"),
    answerRow(10),
    ...Array.from({ length: 17 }, (_, index) => shellRow(index + 11)),
    row(28, { type: "user_message", clientMessageId: "steered-mid-turn", text: "wait, also do X" }, "t1"),
    ...Array.from({ length: 40 }, (_, index) => shellRow(index + 29)),
    // The tail page's first row is itself a mid-turn user message.
    row(69, { type: "user_message", clientMessageId: "steered-edge", text: "one more thing" }, "t1"),
    ...Array.from({ length: 199 }, (_, index) => shellRow(index + 70)),
  ];
  const timeline = f.timeline(rows);
  await f.run(timeline);
  assert.equal(f.updates.length, 1, "the real opener is still found behind the steered rows");
  assert.equal(f.updates[0].messageId, cardMessageId);
  assert.equal(timeline.calls.length, 3);
  assert.equal(timeline.calls[1].limit, 1);
  assert.equal(timeline.calls[1].cursor.seq, 69, "paging passed the edge user_message to the earlier turn");
  assert.equal(timeline.calls[2].cursor.seq, 68);
});

test("page walk: a turn larger than 512 KiB is read across several pages", async t => {
  const f = outcomeFixture(t);
  const big = "x".repeat(12_000);
  const rows = [answerRow(1)];
  for (let seq = 2; seq <= 131; seq += 1) rows.push(textRow(seq, big));
  const timeline = f.timeline(rows);
  assert.ok(Buffer.byteLength(JSON.stringify(rows)) > MAX_BYTES, "the turn exceeds one page in bytes");
  await f.run(timeline);
  assert.equal(f.updates.length, 1, "the receipt is published from the merged pages");
  assert.equal(timeline.calls.length >= 4, true, "more than two bounded pages were needed");
});

test("page walk: an epoch change mid-walk publishes no guessed outcome", async t => {
  const f = outcomeFixture(t);
  const rows = [answerRow(1), ...Array.from({ length: 259 }, (_, index) => shellRow(index + 2))];
  const timeline = pagedTimeline(rows);
  const calls = [];
  const flaky = {
    calls,
    async refetch(options = {}) {
      calls.push(options);
      const page = await timeline.refetch(options);
      if (options.direction === "before") return { ...page, epoch: "e2", startCursor: { epoch: "e2", seq: page.startCursor.seq } };
      return page;
    },
  };
  await f.run(flaky);
  assert.deepEqual(f.updates, [], "a changed epoch cannot prove the turn");
  assert.equal(calls.length, 2);
});

test("page walk: an old-host whole-turn page adds one single-row peek, never a full page", async t => {
  const f = outcomeFixture(t);
  const rows = [
    row(0, { type: "user_message", text: "previous turn" }, "prev"),
    answerRow(1),
    ...Array.from({ length: 259 }, (_, index) => shellRow(index + 2)),
  ];
  const timeline = wholeTimeline(rows);
  await f.run(timeline);
  assert.equal(timeline.calls.length, 2, "the whole-turn page plus one tiny peek at the row before it");
  assert.equal(timeline.calls[0].direction, "tail");
  assert.equal(timeline.calls[1].direction, "before");
  assert.equal(timeline.calls[1].limit, 1);
  assert.equal(timeline.calls[1].cursor.seq, rows[1].seqStart);
  assert.equal(f.updates.length, 1);
  assert.equal(f.updates[0].outcome.commands, 259);
});

// ---------------------------------------------------------------------------
// answer-queue.readQueueReply: page back while undecided; a cap throws, and a page that
// reaches past the question without holding it proves the question is gone.
// ---------------------------------------------------------------------------

const { readQueueReply, queueRowsWithVerifiedReplyText } = createTsModules().load("client/answer-queue.ts");
void queueRowsWithVerifiedReplyText;

function queueHandle(rows, { epoch = "e1" } = {}) {
  const timeline = pagedTimeline(rows, { epoch });
  const handle = {
    id: agentId,
    timeline: {
      async refetch(options = {}) {
        const page = await timeline.refetch(options);
        return { ...page, agentId, agent: { id: agentId, status: "idle", lastUserMessageAt: null } };
      },
    },
  };
  return { handle, calls: timeline.calls };
}

test("page walk: a queue question on the second page still waits in the queue", async t => {
  const questionAt = Date.parse("2026-01-01T00:01:00.000Z");
  const rows = [
    row(1, { type: "user_message", text: "please ask me" }, "t0"),
    row(5, { type: "assistant_message", text: QUESTION }, "t1", new Date(questionAt).toISOString()),
    ...Array.from({ length: 225 }, (_, index) => textRow(index + 6, "still working on it")),
  ];
  const { handle, calls } = queueHandle(rows);
  const reply = await readQueueReply(handle);
  assert.deepEqual(reply, { at: questionAt, text: QUESTION, running: false });
  assert.equal(calls.length, 2, "the tail page had no card and no human reply, so one older page was read");
  assert.equal(calls[1].direction, "before");
});

test("page walk: a queue read capped before any proof throws instead of returning null", async t => {
  const rows = Array.from({ length: 4200 }, (_, index) => textRow(index + 1, "just prose"));
  const { handle, calls } = queueHandle(rows);
  await assert.rejects(readQueueReply(handle), { message: "Could not verify the latest conversation" });
  assert.equal(calls.length, 20, "the walk stops at its page cap");
});

function runningHandle(rows, activeTurnId) {
  const { handle, calls } = queueHandle(rows);
  const refetch = handle.timeline.refetch;
  handle.timeline.refetch = async options => {
    const page = await refetch(options);
    return { ...page, agent: { ...page.agent, status: "running", activeTurn: { turnId: activeTurnId } } };
  };
  return { handle, calls };
}

test("page walk: a running agent does not turn an unverified queue read into a withdrawn card", async t => {
  const rows = Array.from({ length: 4200 }, (_, index) => textRow(index + 1, "just prose"));
  const { handle, calls } = runningHandle(rows, "t1");
  await assert.rejects(readQueueReply(handle, true), { message: "Could not verify the latest conversation" });
  assert.equal(calls.length, 20, "the walk stops at its page cap");
});

test("page walk: a question inside the running turn is still withdrawn once the read has passed it", async t => {
  const questionAt = Date.parse("2026-01-01T00:01:00.000Z");
  const rows = [
    row(1, { type: "assistant_message", text: "earlier prose" }, "t0", new Date(questionAt - 60_000).toISOString()),
    row(2, { type: "assistant_message", text: QUESTION }, "live", new Date(questionAt).toISOString()),
  ];
  const { handle, calls } = runningHandle(rows, "live");
  assert.equal(await readQueueReply(handle, true, questionAt), null);
  assert.equal(calls.length, 1);
});

test("page walk: an ordinary queue conversation reads one page only", async t => {
  const questionAt = Date.parse("2026-01-01T00:01:00.000Z");
  const rows = [
    row(1, { type: "user_message", text: "please ask me" }, "t0"),
    row(2, { type: "assistant_message", text: QUESTION }, "t1", new Date(questionAt).toISOString()),
  ];
  const { handle, calls } = queueHandle(rows);
  assert.deepEqual(await readQueueReply(handle), { at: questionAt, text: QUESTION, running: false });
  assert.equal(calls.length, 1, "a card on the tail page settles it without paging");
});

// ---------------------------------------------------------------------------
// server/unanswered-questions: undecided reads walk three extra pages, then unchecked.
// ---------------------------------------------------------------------------

const serverModule = createTsModules().load(join(root, "server/unanswered-questions.ts"));

function paseoWith(rows, { hasOlderForever = false } = {}) {
  const timeline = pagedTimeline(rows);
  if (hasOlderForever) {
    const base = timeline.refetch;
    timeline.refetch = async options => {
      const page = await base(options);
      return { ...page, hasOlder: true };
    };
  }
  const id = agentId;
  return {
    timeline,
    paseo: {
      agents: {
        async list() {
          return {
            entries: [{ agent: {
              id, provider: "hermes", title: "agent", updatedAt: new Date().toISOString(),
              lastUserMessageAt: new Date().toISOString(), labels: {}, runtimeInfo: { sessionId: null }, status: "idle",
            } }],
            pageInfo: { hasMore: false, nextCursor: null },
          };
        },
        ref() { return { timeline }; },
      },
    },
  };
}

test("page walk: the unanswered scan finds a waiting card just behind the page budget", async () => {
  const rows = [
    row(1, { type: "user_message", text: "please ask me" }, "t0"),
    row(5, { type: "assistant_message", text: QUESTION }, "t1", new Date().toISOString()),
    ...Array.from({ length: 225 }, (_, index) => textRow(index + 6, "still working")),
  ];
  const { paseo, timeline } = paseoWith(rows);
  const result = await serverModule.scanUnansweredQuestions({
    paseo, now: () => Date.now(), budgetMs: 1500, cache: false,
  });
  assert.deepEqual(result.rows.map(item => item.agentId), [agentId]);
  assert.equal(result.rows[0].questionCount, 1);
  assert.deepEqual(result.unchecked, []);
  assert.ok(result.checkedConversations.includes(agentId));
  assert.equal(timeline.calls.length, 2);
});

test("page walk: the unanswered scan capped after three extra pages reports unchecked, not no question", async () => {
  const rows = Array.from({ length: 2000 }, (_, index) => textRow(index + 1, "just prose"));
  const { paseo, timeline } = paseoWith(rows, { hasOlderForever: true });
  const result = await serverModule.scanUnansweredQuestions({
    paseo, now: () => Date.now(), budgetMs: 1500, cache: false,
  });
  assert.deepEqual(result.rows, []);
  assert.deepEqual(result.unchecked.map(item => item.agentId), [agentId]);
  assert.equal(result.checkedConversations.includes(agentId), false, "an undecided read is not a proven blank");
  assert.equal(timeline.calls.length, 4, "the tail page and three extra pages");
});

test("page walk: an ordinary unanswered scan reads one page", async () => {
  const rows = [
    row(1, { type: "user_message", text: "please ask me" }, "t0"),
    row(2, { type: "assistant_message", text: QUESTION }, "t1", new Date().toISOString()),
  ];
  const { paseo, timeline } = paseoWith(rows);
  const result = await serverModule.scanUnansweredQuestions({
    paseo, now: () => Date.now(), budgetMs: 1500, cache: false,
  });
  assert.deepEqual(result.rows.map(item => item.agentId), [agentId]);
  assert.equal(timeline.calls.length, 1);
});

// ---------------------------------------------------------------------------
// client/answer-feed: the non-full read completes a cut newest turn, one page otherwise.
// ---------------------------------------------------------------------------

function feedAgent(rows) {
  const timeline = pagedTimeline(rows);
  const handle = {
    id: agentId,
    async refresh() { return { agent: { id: agentId, activeTurn: null } }; },
    timeline: {
      refetch: timeline.refetch,
      subscribe() {
        const stop = () => {};
        return Object.assign(stop, { ready: Promise.resolve(), async release() { stop(); } });
      },
    },
  };
  return { handle, calls: timeline.calls };
}

test("page walk: the tail read walks back when the newest turn was cut at the page start", async t => {
  const h = createToolHarness("web", {});
  t.after(() => { h.unmount(); h.dispose(); });
  const feed = h.load("client/answer-feed.ts");
  const session = h.load("client/option-session.ts");
  const base = Date.parse(openedAt);
  const at = seq => new Date(base + seq * 1_000).toISOString();
  const rows = [
    row(1, { type: "assistant_message", text: "older turn reply" }, "t0", at(1)),
    row(10, { type: "user_message", text: "please ask me" }, "t1", at(10)),
    row(15, { type: "assistant_message", text: QUESTION }, "t1", at(15)),
    ...Array.from({ length: 254 }, (_, index) => row(index + 16, {
      type: "tool_call", callId: `call-${index + 16}`, name: "shell", status: "completed",
      detail: { type: "shell", command: `step ${index + 16}`, exitCode: 0, output: "ok" },
    }, "t1", at(index + 16))),
  ];
  const { handle, calls } = feedAgent(rows);
  const watched = feed.startAnswerFeed({
    serverId: "srv", agentId, client: { agents: { ref: () => handle } }, history: "tail",
  });
  t.after(() => watched.stop());
  await watched.ready;
  for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2, "the cut tail page was completed by one older page");
  assert.equal(calls[0].wholeTurns, true);
  assert.equal(calls[1].direction, "before");
  assert.ok(session.getOptionSessionAt(agentId, base + 15_000), "the card cut off the tail page was published");
});

test("page walk: an ordinary tail read with an earlier turn on its page reads one page", async t => {
  const h = createToolHarness("web", {});
  t.after(() => { h.unmount(); h.dispose(); });
  const feed = h.load("client/answer-feed.ts");
  const rows = [
    row(1, { type: "assistant_message", text: "older turn reply" }, "t0"),
    row(2, { type: "user_message", text: "next" }, "t1"),
    row(3, { type: "assistant_message", text: "done" }, "t1"),
  ];
  const { handle, calls } = feedAgent(rows);
  const watched = feed.startAnswerFeed({
    serverId: "srv", agentId, client: { agents: { ref: () => handle } }, history: "tail",
  });
  t.after(() => watched.stop());
  await watched.ready;
  for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1, "the newest turn's start was already on the page");
});

// ---------------------------------------------------------------------------
// Rework: missing hasOlder, read errors, deadline and older-page question cache.
// ---------------------------------------------------------------------------

test("rework: a page that omits hasOlder cannot be called the start of history", async t => {
  const rows = [textRow(1, "just prose")];
  const timeline = pagedTimeline(rows);
  const handle = {
    id: agentId,
    timeline: {
      async refetch(options = {}) {
        const page = await timeline.refetch(options);
        delete page.hasOlder;
        return { ...page, agentId, agent: { id: agentId, status: "idle", lastUserMessageAt: null } };
      },
    },
  };
  await assert.rejects(readQueueReply(handle), { message: "Could not verify the latest conversation" });
});

test("rework: a failed older page in the unanswered scan is unchecked, not a thrown read", async t => {
  const rows = [
    row(1, { type: "user_message", text: "please ask me" }, "t0"),
    row(5, { type: "assistant_message", text: QUESTION }, "t1", new Date().toISOString()),
    ...Array.from({ length: 225 }, (_, index) => textRow(index + 6, "still working")),
  ];
  const { paseo, timeline } = paseoWith(rows);
  const failing = timeline.refetch;
  timeline.refetch = async options => {
    if (options.direction === "before") {
      timeline.calls.push(options);
      throw new Error("older page failed");
    }
    return failing(options);
  };
  const result = await serverModule.scanUnansweredQuestions({
    paseo, now: () => Date.now(), budgetMs: 1500, cache: false,
  });
  assert.deepEqual(result.rows, []);
  assert.deepEqual(result.unchecked.map(item => item.agentId), [agentId]);
  assert.equal(timeline.calls.length, 2);
});

test("rework: the unanswered scan passes its own read deadline into paging", async t => {
  let clock = Date.now();
  const started = clock;
  const rows = Array.from({ length: 400 }, (_, index) => textRow(index + 1, "just prose"));
  const { paseo, timeline } = paseoWith(rows);
  const base = timeline.refetch;
  timeline.refetch = async options => {
    const page = await base(options);
    if (options.direction !== "before") clock = started + 1_001;
    return page;
  };
  const result = await serverModule.scanUnansweredQuestions({
    paseo, now: () => clock, budgetMs: 1500, cache: false,
  });
  assert.deepEqual(result.rows, []);
  assert.deepEqual(result.unchecked.map(item => item.agentId), [agentId]);
  assert.equal(timeline.calls.length, 1, "the read deadline had already passed, so no older page was requested");
});

test("rework: a question found on an older page is re-read when that row changes", async t => {
  const questionAt = new Date().toISOString();
  const otherQuestion = "1) Deploy now?\nA. Yes\nB. No\n\nRecommended: A";
  const rows = [
    row(1, { type: "user_message", text: "please ask me" }, "t0"),
    row(5, { type: "assistant_message", text: QUESTION }, "t1", questionAt),
    ...Array.from({ length: 225 }, (_, index) => textRow(index + 6, "still working")),
  ];
  const { paseo, timeline } = paseoWith(rows);
  const scan = () => serverModule.scanUnansweredQuestions({
    paseo, now: () => Date.now(), budgetMs: 1500, cache: true, queue: true,
  });
  const first = await scan();
  assert.equal(first.rows[0].replyText, QUESTION);
  rows[1].item.text = otherQuestion;
  const second = await scan();
  assert.equal(second.rows[0].replyText, otherQuestion, "the changed question is not served from the old cache");
  assert.notEqual(second.rows[0].replyFingerprint, first.rows[0].replyFingerprint);
  assert.equal(timeline.calls.length, 4, "both reads walked to the older page");
});

test("rework: a hung queue page is still awaited; the deadline only applies between pages", async () => {
  const questionAt = Date.parse("2026-01-01T00:01:00.000Z");
  const rows = [
    row(1, { type: "user_message", text: "please ask me" }, "t0"),
    row(5, { type: "assistant_message", text: QUESTION }, "t1", new Date(questionAt).toISOString()),
    ...Array.from({ length: 225 }, (_, index) => textRow(index + 6, "still working")),
  ];
  const timeline = pagedTimeline(rows);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const handle = {
    id: agentId,
    timeline: {
      async refetch(options = {}) {
        if (options.direction === "before") await gate;
        const page = await timeline.refetch(options);
        return { ...page, agentId, agent: { id: agentId, status: "idle", lastUserMessageAt: null } };
      },
    },
  };
  const realNow = Date.now;
  const base = realNow();
  const pending = readQueueReply(handle);
  await new Promise(resolve => setImmediate(resolve));
  Date.now = () => base + 60_000;
  let settled = false;
  pending.then(() => { settled = true; }, () => { settled = true; });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(settled, false, "an in-flight page is awaited exactly as before");
  Date.now = realNow;
  release();
  await pending;
});

test("a queue read that reaches rows older than the question proves it is gone", async t => {
  const questionAt = Date.parse("2026-01-01T00:01:00.000Z");
  const rows = [
    row(0, { type: "assistant_message", text: "much earlier prose" }, "t0", new Date(questionAt - 120_000).toISOString()),
    row(1, { type: "assistant_message", text: "prose before the question" }, "t0", new Date(questionAt - 60_000).toISOString()),
    ...Array.from({ length: 199 }, (_, index) => row(index + 2, {
      type: "assistant_message", text: "still working",
    }, "t1", new Date(questionAt + (index + 1) * 1_000).toISOString())),
  ];
  const timeline = pagedTimeline(rows);
  const handle = {
    id: agentId,
    timeline: {
      async refetch(options = {}) {
        const page = await timeline.refetch(options);
        return { ...page, agentId, agent: { id: agentId, status: "idle", lastUserMessageAt: null } };
      },
    },
  };
  assert.equal(await readQueueReply(handle, false, questionAt), null,
    "the page reached past the question without holding it or a reply to it");
  assert.equal(timeline.calls.length, 1, "the earliest row on the tail page is already older than the question");
});

test("a queue read is not withdrawn by a row whose timestamp is out of order", async t => {
  const questionAt = Date.parse("2026-01-01T00:01:00.000Z");
  const rows = [
    row(1, { type: "assistant_message", text: "much earlier prose" }, "t0", new Date(questionAt - 60_000).toISOString()),
    row(5, { type: "assistant_message", text: QUESTION }, "t1", new Date(questionAt).toISOString()),
    ...Array.from({ length: 260 }, (_, index) => row(index + 6, {
      type: "assistant_message", text: "still working",
    }, "t1", new Date(questionAt + (index + 1) * 1_000).toISOString())),
  ];
  // One row far newer in sequence carries a clock behind the question.
  rows[200] = { ...rows[200], timestamp: new Date(questionAt - 120_000).toISOString() };
  const timeline = pagedTimeline(rows);
  const handle = {
    id: agentId,
    timeline: {
      async refetch(options = {}) {
        const page = await timeline.refetch(options);
        return { ...page, agentId, agent: { id: agentId, status: "idle", lastUserMessageAt: null } };
      },
    },
  };
  assert.deepEqual(await readQueueReply(handle, false, questionAt),
    { at: questionAt, text: QUESTION, running: false },
    "the row first in timeline order is newer than the question, so the walk continues to the page that holds it");
});

test("a queue read that walks back past the question proves it is gone", async t => {
  const questionAt = Date.parse("2026-01-01T00:01:00.000Z");
  const rows = [
    row(1, { type: "assistant_message", text: "before the question" }, "t0", new Date(questionAt - 60_000).toISOString()),
    row(2, { type: "assistant_message", text: "still before" }, "t0", new Date(questionAt - 30_000).toISOString()),
    ...Array.from({ length: 401 }, (_, index) => row(index + 3, {
      type: "assistant_message", text: "prose after",
    }, "t1", new Date(questionAt + (index + 1) * 1_000).toISOString())),
  ];
  const timeline = pagedTimeline(rows);
  const handle = {
    id: agentId,
    timeline: {
      async refetch(options = {}) {
        const page = await timeline.refetch(options);
        return { ...page, agentId, agent: { id: agentId, status: "idle", lastUserMessageAt: null } };
      },
    },
  };
  assert.equal(await readQueueReply(handle, false, questionAt), null);
  assert.equal(timeline.calls.length, 3, "two older pages held only later prose; the third reached past the question");
});
