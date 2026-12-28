const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// 口径 A 的取数：每轮结束时用 handle.refresh() 的 lastUsage.outputTokens（Hermes 是会话累计，
// 本轮 = 末 − 上轮末；回落视为重建只重置基线）和整轮墙钟（turn_started → 结束事件）算整轮平均速度。
// 没有基线、没有 token、没有整轮时长或时长为 0 时不显示，不猜。

const one = "1) Pick?\nA One\nB Two\n\nReply: A";
const BASE = Date.parse("2026-12-20T12:00:00.000Z");
const iso = ms => new Date(BASE + ms).toISOString();

async function settle() {
  for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve));
}

function entry(type, text, atMs, turnId) {
  return {
    provider: "mock",
    item: { type, text },
    ...(turnId ? { turnId } : {}),
    timestamp: iso(atMs),
    seqStart: atMs,
    seqEnd: atMs,
    sourceSeqRanges: [{ startSeq: atMs, endSeq: atMs }],
    collapsed: [],
  };
}

async function fixture(t) {
  const h = createToolHarness("web", {
    presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true, answerDrafts: {} } }) },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const feed = h.load("client/answer-feed.ts");
  const contexts = h.load("client/answer-context.ts");
  const state = { outputTokens: null, activeTurn: null, recent: [entry("user_message", "Go", 100, "t0")], subscribeCount: 0 };
  const subscribers = [];
  const handle = {
    async refresh() {
      return {
        agent: {
          id: "a",
          activeTurn: state.activeTurn ? { turnId: state.activeTurn, startedAt: iso(0) } : null,
          ...(state.outputTokens === null ? {} : { lastUsage: { outputTokens: state.outputTokens } }),
        },
      };
    },
    timeline: {
      async refetch() {
        return {
          requestId: "r", agentId: "a", agent: null, direction: "tail", projection: "projected",
          epoch: "e1", reset: false, staleCursor: false, gap: false,
          window: { minSeq: 0, maxSeq: 1000, nextSeq: 1001 }, startCursor: null, endCursor: { epoch: "e1", seq: 1000 },
          hasOlder: false, hasNewer: false, entries: state.recent, error: null,
        };
      },
      subscribe(handler) {
        state.subscribeCount += 1;
        subscribers.push(handler);
        const stop = () => {
          const index = subscribers.indexOf(handler);
          if (index >= 0) subscribers.splice(index, 1);
        };
        return Object.assign(stop, { ready: Promise.resolve(), async release() { stop(); } });
      },
    },
  };
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: { agents: { ref: () => handle } }, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;
  await settle();
  // `at` undefined omits the payload timestamp (a host that sends none must not produce a speed).
  const emit = (event, atMs) => {
    for (const handler of [...subscribers]) {
      handler({ agentId: "a", event, ...(atMs === undefined ? {} : { timestamp: iso(atMs) }) });
    }
  };
  return { h, feed, contexts, state, watched, emit };
}

async function runTurn(agent, opts) {
  const { turnId, startAt, deltas = [], replyAt, outputTokens, usage, endAt } = opts;
  // `outputTokens: null` means the snapshot carries no output count this turn.
  if (outputTokens !== undefined) agent.state.outputTokens = outputTokens;
  agent.state.activeTurn = turnId;
  agent.emit({ type: "turn_started", provider: "mock", turnId }, startAt);
  for (const delta of deltas) {
    agent.emit({ type: "timeline", provider: "mock", turnId, item: { type: delta.type ?? "assistant_message", text: delta.text } }, delta.at);
  }
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, replyAt, turnId)];
  // `endAt: null` omits the completion timestamp, modelling a host that sends none.
  const completedAt = endAt === null ? undefined : (endAt ?? replyAt + 1);
  agent.emit({ type: "turn_completed", provider: "mock", turnId, ...(usage ? { usage } : {}) }, completedAt);
  await settle();
}

test("首轮没有基线不显示；第二轮用 lastUsage 差分和整轮时长给出平均速度，下一轮开始后旧卡保留", async t => {
  const agent = await fixture(t);
  // A Hermes-style turn: turn_completed carries no usage; lastUsage is the session total.
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "Hel", at: 1100 }, { text: "lo", at: 1600 }], replyAt: 2000, outputTokens: 100 });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 2000) ?? null, null, "first turn has no baseline to subtract");

  await runTurn(agent, {
    turnId: "t2", startAt: 5000, replyAt: 6000, outputTokens: 1300,
    deltas: [{ text: "One ", at: 5000 }, { type: "reasoning", text: "think", at: 5300 }, { text: "done", at: 5600 }],
  });
  // Turn wall clock 5000 → 6001 = 1001 ms; 1200 tokens ÷ 1.001 s ≈ 1199 tokens/s.
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 6000), { tokens: 1200, tokensPerSecond: 1199 });

  // A new turn starts; the finished card's reading stays readable and no in-progress number shows.
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t3" }, 7000);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 6000), { tokens: 1200, tokensPerSecond: 1199 });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 6000).tokens, 1200);
});

test("整轮平均：工具等待计入整轮时长，不再只算可见文字流", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 1500 }], replyAt: 2000, outputTokens: 100 });
  await runTurn(agent, {
    turnId: "t2", startAt: 3000, replyAt: 9000, outputTokens: 450,
    deltas: [{ text: "a", at: 3100 }, { text: "b", at: 3500 }, { text: "c", at: 6100 }, { text: "d", at: 6400 }],
  });
  // Whole turn 3000 → 9001 = 6001 ms; 350 tokens ÷ 6.001 s ≈ 58 tokens/s (the 2.6 s tool wait counts).
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 9000), { tokens: 350, tokensPerSecond: 58 });
});

test("lastUsage 回落视为重建：本轮不显示、只重置基线，下一轮照常", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 1500 }], replyAt: 2000, outputTokens: 100 });
  await runTurn(agent, { turnId: "t2", startAt: 3000, deltas: [{ text: "a", at: 3000 }, { text: "b", at: 3500 }], replyAt: 4000, outputTokens: 50 });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 4000) ?? null, null, "a rebuilt counter is not a turn reading");
  await runTurn(agent, { turnId: "t3", startAt: 5000, deltas: [{ text: "a", at: 5000 }, { text: "b", at: 5500 }], replyAt: 6000, outputTokens: 150 });
  // 100 tokens over 1001 ms → ≈ 100 tokens/s.
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 6000), { tokens: 100, tokensPerSecond: 100 });
});

test("turn_completed 自带 usage 时直接用每轮真值，第一轮也能显示", async t => {
  const agent = await fixture(t);
  await runTurn(agent, {
    turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 2000 }], replyAt: 3000,
    usage: { outputTokens: 900 },
  });
  // 900 tokens over 2001 ms → ≈ 450 tokens/s (whole-turn average).
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 3000), { tokens: 900, tokensPerSecond: 450 });
});

test("只在缺数据时不显示：缺起始时间戳、缺结束时间戳、整轮时长为 0 或没有 usage", async t => {
  const cases = [
    { name: "no start timestamp", startAt: undefined, endAt: undefined, outputTokens: 300 },
    { name: "no end timestamp", startAt: 3000, endAt: null, outputTokens: 300 },
    { name: "zero duration", startAt: 4001, endAt: 4001, outputTokens: 300 },
    { name: "no usage", startAt: 3000, endAt: undefined, outputTokens: null },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, async t2 => {
      const agent = await fixture(t2);
      await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2000, outputTokens: 100 });
      // outputTokens: null leaves the lastUsage snapshot without an output count.
      await runTurn(agent, {
        turnId: "t2", startAt: scenario.startAt, endAt: scenario.endAt, replyAt: 4000, outputTokens: scenario.outputTokens,
      });
      assert.equal(agent.contexts.getTurnTps("a", BASE + 4000) ?? null, null);
    });
  }
});

test("没有流式 delta 也有整轮平均：只要有整轮时间戳和 token", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2000, outputTokens: 100 });
  await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 4000, outputTokens: 300 });
  // No timeline deltas at all; 200 tokens over 1001 ms → ≈ 200 tokens/s.
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 4000), { tokens: 200, tokensPerSecond: 200 });
});

test("重订阅后用刷新快照当基线：下一轮直接显示，再下一轮照常", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2000, outputTokens: 100 });
  const before = agent.state.subscribeCount;
  agent.emit({ type: "error", error: "socket closed" });
  await new Promise(resolve => setTimeout(resolve, 40));
  await settle();
  assert.equal(agent.state.subscribeCount, before + 1, "the feed did not resubscribe");
  // The resubscription's refresh snapshot carries the session total (100) while idle, so the
  // next turn is differenced against that snapshot instead of waiting for a turn to establish a baseline.
  await runTurn(agent, { turnId: "t2", startAt: 5000, replyAt: 6000, outputTokens: 200 });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 6000), { tokens: 100, tokensPerSecond: 100 });
  await runTurn(agent, { turnId: "t3", startAt: 7000, replyAt: 8000, outputTokens: 250 });
  // 50 tokens over 1001 ms → ≈ 50 tokens/s.
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 8000), { tokens: 50, tokensPerSecond: 50 });
});

test("每轮用自己的整轮时长，不把两轮拼成一段", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2000, outputTokens: 100 });
  await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 4100, outputTokens: 300 });
  // t2 wall 3000 → 4101 = 1101 ms; 200 tokens ÷ 1.101 s ≈ 182 tokens/s.
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 4100), { tokens: 200, tokensPerSecond: 182 });
  // t3 has one delta only and its own 1601 ms wall clock: 100 tokens ÷ 1.601 s ≈ 62 tokens/s.
  await runTurn(agent, { turnId: "t3", startAt: 5000, deltas: [{ text: "a", at: 6500 }], replyAt: 6600, outputTokens: 400 });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 6600), { tokens: 100, tokensPerSecond: 62 });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 4100), { tokens: 200, tokensPerSecond: 182 });
});

test("whole-turn math: 10,909 tokens over 166.2 s ~= 66 tokens/s, 1,600 over ~3.8 s ~= 421 tokens/s", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2000, outputTokens: 100 });
  // Per-turn math on the historical 10,909 reading: that number was later proved to be the
  // session total (the turn itself produced 3,585 tokens, ~22 tokens/s), so only its shape
  // is exercised here. The turn spans 166.2 s; its 12 text deltas arrive in the last 2.927 s.
  const burst = [];
  for (let i = 0; i < 12; i += 1) burst.push({ text: "x", at: 163273 + i * 266 });
  await runTurn(agent, { turnId: "t2", startAt: 2000, replyAt: 168199, outputTokens: 11009, deltas: burst });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 168199), { tokens: 10909, tokensPerSecond: 66 });
  // A short synthetic turn of 1,600 output tokens over about 3.8 s reads about 421 tokens/s.
  await runTurn(agent, { turnId: "t3", startAt: 200000, replyAt: 203799, outputTokens: 12609 });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 203799), { tokens: 1600, tokensPerSecond: 421 });
});

// A turn already running when a feed attaches has no `turn_started` event on this page. The
// refresh snapshot's `activeTurn` carries the same start instant the host put on that event
// (`startedAt`, possibly null). It is used only for the turn the snapshot names, and only
// while no live start event for that turn was received.

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function snapshotFixture(t, opts = {}) {
  const h = createToolHarness("web", {
    globals: opts.globals,
    presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true, answerDrafts: {} } }) },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const feed = h.load("client/answer-feed.ts");
  const contexts = h.load("client/answer-context.ts");
  const state = {
    provider: opts.provider ?? "mock",
    outputTokens: opts.outputTokens ?? null,
    activeTurn: opts.activeTurn ?? null,
    activeTurnStartedAt: "activeTurnStartedAt" in opts ? opts.activeTurnStartedAt : iso(0),
    recent: opts.recent ?? [entry("user_message", "Go", 100, "t0")],
    subscribeCount: 0,
    hold: null,
    readHold: null,
    refetchCalls: 0,
  };
  const snapshot = () => ({
    agent: {
      id: "a",
      provider: state.provider,
      activeTurn: state.activeTurn ? { turnId: state.activeTurn, startedAt: state.activeTurnStartedAt } : null,
      ...(state.outputTokens === null ? {} : { lastUsage: { outputTokens: state.outputTokens } }),
    },
  });
  const subscribers = [];
  const handle = {
    async refresh() {
      // The host samples the snapshot when the request is made.
      const sampled = snapshot();
      if (state.hold) {
        const held = state.hold;
        state.hold = null;
        await held;
      }
      return sampled;
    },
    timeline: {
      async refetch() {
        state.refetchCalls += 1;
        const entries = state.recent;
        if (state.readHold) {
          const held = state.readHold;
          state.readHold = null;
          await held;
        }
        return {
          requestId: "r", agentId: "a", agent: null, direction: "tail", projection: "projected",
          epoch: "e1", reset: false, staleCursor: false, gap: false,
          window: { minSeq: 0, maxSeq: 1000, nextSeq: 1001 }, startCursor: null, endCursor: { epoch: "e1", seq: 1000 },
          hasOlder: false, hasNewer: false, entries, error: null,
        };
      },
      subscribe(handler) {
        state.subscribeCount += 1;
        subscribers.push(handler);
        const stop = () => {
          const index = subscribers.indexOf(handler);
          if (index >= 0) subscribers.splice(index, 1);
        };
        return Object.assign(stop, { ready: Promise.resolve(), async release() { stop(); } });
      },
    },
  };
  const watched = feed.startAnswerFeed({
    serverId: "srv", agentId: "a", client: { agents: { ref: () => handle } },
    history: opts.history ?? "tail",
    ...(opts.rpc ? { rpc: opts.rpc } : {}),
  });
  t.after(() => watched.stop());
  const extraFeeds = [];
  t.after(() => { for (const extra of extraFeeds) extra.stop(); });
  const startAnother = (history = "tail", rpc = opts.rpc) => {
    const extra = feed.startAnswerFeed({
      serverId: "srv", agentId: "a", client: { agents: { ref: () => handle } }, history,
      ...(rpc ? { rpc } : {}),
    });
    extraFeeds.push(extra);
    return extra;
  };
  if (!opts.holdReady) {
    await watched.ready;
    await settle();
  }
  const emit = (event, atMs) => {
    for (const handler of [...subscribers]) {
      handler({ agentId: "a", event, ...(atMs === undefined ? {} : { timestamp: iso(atMs) }) });
    }
  };
  return { h, feed, contexts, state, watched, emit, handle, startAnother };
}

test("a turn already running when the feed attaches uses the snapshot start for its reading", async t => {
  const agent = await snapshotFixture(t, {
    activeTurn: "t1", activeTurnStartedAt: iso(1000),
    recent: [entry("user_message", "Go", 100, "t1")],
  });
  // Mounted mid-turn: no turn_started event is delivered; the turn completes 20 s after the
  // snapshot's start with its own output usage.
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 20000, "t1")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 900 } }, 21000);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 20000), { tokens: 900, tokensPerSecond: 45 });
});

test("a snapshot start that is missing, empty, malformed or after the end yields no reading", async t => {
  const cases = [
    { name: "missing", startedAt: null },
    { name: "empty", startedAt: "" },
    { name: "malformed", startedAt: "not-a-time" },
    { name: "after the end", startedAt: iso(21001) },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, async t2 => {
      const agent = await snapshotFixture(t2, {
        activeTurn: "t1", activeTurnStartedAt: scenario.startedAt,
        recent: [entry("user_message", "Go", 100, "t1")],
      });
      agent.state.activeTurn = null;
      agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 20000, "t1")];
      agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 900 } }, 21000);
      await settle();
      assert.equal(agent.contexts.getTurnTps("a", BASE + 20000) ?? null, null);
      assert.equal(agent.contexts.latestTurnTps("a") ?? null, null);
    });
  }
});

test("a live turn_started event wins over the snapshot start", async t => {
  const agent = await snapshotFixture(t, { activeTurn: null });
  agent.state.activeTurn = "t1";
  agent.state.activeTurnStartedAt = iso(500);
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t1" }, 5000);
  // A refresh triggered while the turn runs returns a different snapshot start.
  agent.emit({ type: "timeline", provider: "mock", turnId: "t1", item: { type: "user_message", text: "more" } }, 6000);
  await settle();
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 10000, "t1")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 500 } }, 15000);
  await settle();
  // Event start 5000 -> end 15000 = 10 s; 500 tokens -> 50 tokens/s (snapshot 500 would read 34).
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 10000), { tokens: 500, tokensPerSecond: 50 });
});

test("two consecutive snapshot-started turns keep their own starts", async t => {
  const agent = await snapshotFixture(t, {
    activeTurn: "t1", activeTurnStartedAt: iso(1000),
    recent: [entry("user_message", "Go", 100, "t1")],
  });
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 20000, "t1")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 900 } }, 21000);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 20000), { tokens: 900, tokensPerSecond: 45 });

  // The next turn is already running in the next snapshot; no live start event is delivered.
  agent.state.activeTurn = "t2";
  agent.state.activeTurnStartedAt = iso(30000);
  agent.emit({ type: "timeline", provider: "mock", item: { type: "user_message", text: "Again" } }, 29000);
  await settle();
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 49000, "t2")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t2", usage: { outputTokens: 400 } }, 50000);
  await settle();
  // Own start 30000 -> end 50000 = 20 s; 400 tokens -> 20 tokens/s (carrying t1's start reads 8).
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 49000), { tokens: 400, tokensPerSecond: 20 });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 20000), { tokens: 900, tokensPerSecond: 45 });
});

test("a refresh that sampled the running turn before it ended may supply its start only for that turn", async t => {
  const agent = await snapshotFixture(t, {
    activeTurn: "t1", activeTurnStartedAt: null,
    recent: [entry("user_message", "Go", 100, "t1")],
  });
  agent.state.activeTurnStartedAt = iso(1000);
  const held = deferred();
  agent.state.hold = held.promise;
  agent.emit({ type: "timeline", provider: "mock", turnId: "t1", item: { type: "user_message", text: "more" } }, 5000);
  await settle();
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 20000, "t1")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 900 } }, 21000);
  await settle();
  held.resolve();
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 20000), { tokens: 900, tokensPerSecond: 45 });
});

test("a refresh that sampled another turn may not supply the ended turn's start", async t => {
  const agent = await snapshotFixture(t, {
    activeTurn: "t1", activeTurnStartedAt: null,
    recent: [entry("user_message", "Go", 100, "t1")],
  });
  agent.state.activeTurn = "other";
  agent.state.activeTurnStartedAt = iso(1000);
  const held = deferred();
  agent.state.hold = held.promise;
  agent.emit({ type: "timeline", provider: "mock", turnId: "t1", item: { type: "user_message", text: "more" } }, 5000);
  await settle();
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 20000, "t1")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 900 } }, 21000);
  await settle();
  held.resolve();
  await settle();
  assert.equal(agent.contexts.getTurnTps("a", BASE + 20000) ?? null, null);
});

test("a reconnect drops the previous turn's snapshot start", async t => {
  const agent = await snapshotFixture(t, {
    activeTurn: "t1", activeTurnStartedAt: iso(1000),
    recent: [entry("user_message", "Go", 100, "t1")],
  });
  agent.emit({ type: "error", error: "socket closed" });
  agent.state.activeTurn = "t2";
  agent.state.activeTurnStartedAt = null;
  await new Promise(resolve => setTimeout(resolve, 40));
  await settle();
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 30000, "t2")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t2", usage: { outputTokens: 900 } }, 31000);
  await settle();
  assert.equal(agent.contexts.getTurnTps("a", BASE + 30000) ?? null, null);
});

test("Hermes readings still come from the ledger and ignore the snapshot start", async t => {
  const rpc = async (_contract, input) => ({
    turns: input.waitTurnId === "t1" ? [{ turnId: "t1", tokens: 1600, durationMs: 2000 }] : [],
  });
  const agent = await snapshotFixture(t, {
    provider: "hermes-test", activeTurn: "t1", activeTurnStartedAt: iso(1000), rpc,
    recent: [entry("user_message", "Go", 100, "t1")],
  });
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 20000, "t1")];
  agent.emit({ type: "turn_completed", provider: "hermes-test", turnId: "t1", usage: { outputTokens: 1600 } }, 21000);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 20000), { tokens: 1600, tokensPerSecond: 800 });
});

test("a Hermes turn with no ledger number stays blank despite the snapshot start and usage", async t => {
  const rpc = async () => ({ turns: [] });
  const agent = await snapshotFixture(t, {
    provider: "hermes-test", activeTurn: "t1", activeTurnStartedAt: iso(1000), rpc,
    recent: [entry("user_message", "Go", 100, "t1")],
  });
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 20000, "t1")];
  agent.emit({ type: "turn_completed", provider: "hermes-test", turnId: "t1", usage: { outputTokens: 900 } }, 21000);
  await settle();
  assert.equal(agent.contexts.getTurnTps("a", BASE + 20000) ?? null, null);
});

// A turn's end stays pending until a page read requested after that end settles it.
// A newer turn does not discard an earlier pending end: it marks it superseded so the
// earlier turn can still attach its own reading, using only its own reported usage.

function memoryStorage() {
  const entries = new Map();
  return {
    getItem(key) { return entries.has(key) ? entries.get(key) : null; },
    setItem(key, value) { entries.set(key, String(value)); },
    removeItem(key) { entries.delete(key); },
  };
}

async function settleMore() {
  for (let i = 0; i < 40; i += 1) await new Promise(resolve => setImmediate(resolve));
}

test("a completed turn keeps its reading when the next turn starts at once", async t => {
  const agent = await snapshotFixture(t);
  agent.state.activeTurn = "t1";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t1" }, 1000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 2000, "t1")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 900 } }, 2001);
  agent.state.activeTurn = "t2";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 3000);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 900, tokensPerSecond: 899 });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 900, tokensPerSecond: 899 },
    "the finished turn attaches its own reading while the next turn runs");

  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 6000, "t2")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t2", usage: { outputTokens: 1500 } }, 6001);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 900, tokensPerSecond: 899 });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 6000), { tokens: 1500, tokensPerSecond: 500 });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 6000, tokens: 1500, tokensPerSecond: 500 });
});

test("two turns that both end before the next page read settle on their own replies", async t => {
  const agent = await snapshotFixture(t);
  agent.state.activeTurn = "t1";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t1" }, 1000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 2000, "t1")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 900 } }, 2001);
  agent.state.activeTurn = "t2";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 3000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 6000, "t2")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t2", usage: { outputTokens: 1500 } }, 6001);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 900, tokensPerSecond: 899 });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 6000), { tokens: 1500, tokensPerSecond: 500 });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 6000, tokens: 1500, tokensPerSecond: 500 });
});

test("a superseded turn without its reply row attaches nothing to another row", async t => {
  const agent = await snapshotFixture(t);
  agent.state.activeTurn = "t1";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t1" }, 1000);
  agent.state.activeTurn = null;
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 900 } }, 2001);
  agent.state.activeTurn = "t2";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 3000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 6000, "t2")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t2", usage: { outputTokens: 1500 } }, 6001);
  await settle();
  assert.equal(agent.contexts.getTurnTps("a", BASE + 2000), null, "the missing reply row gets no reading");
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 6000), { tokens: 1500, tokensPerSecond: 500 });
  assert.equal(agent.contexts.listTurnTps("a").length, 1, "only the second turn has a reading");
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 6000, tokens: 1500, tokensPerSecond: 500 });
});

test("a superseded turn without its own usage stays empty and does not merge two turns into the next", async t => {
  const agent = await snapshotFixture(t, { outputTokens: 1000 });
  agent.state.outputTokens = 2000;
  agent.state.activeTurn = "t1";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t1" }, 1000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 2000, "t1")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1" }, 2001);
  agent.state.activeTurn = "t2";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 3000);
  agent.state.activeTurn = null;
  agent.state.outputTokens = 3500;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 6000, "t2")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t2" }, 6001);
  await settle();
  assert.equal(agent.contexts.getTurnTps("a", BASE + 2000), null);
  assert.equal(agent.contexts.getTurnTps("a", BASE + 6000), null,
    "the next turn must not show both turns' tokens from the snapshot difference");
  assert.equal(agent.contexts.latestTurnTps("a"), null);
});

test("a superseded turn keeps its reading while the next failed turn hides the composer line", async t => {
  const agent = await snapshotFixture(t);
  agent.state.activeTurn = "t1";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t1" }, 1000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 2000, "t1")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 900 } }, 2001);
  agent.state.activeTurn = "t2";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 3000);
  agent.state.activeTurn = null;
  agent.emit({ type: "turn_failed", provider: "mock", turnId: "t2" }, 4000);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 900, tokensPerSecond: 899 });
  assert.equal(agent.contexts.latestTurnTps("a"), null, "the failed turn hides the last-turn line");
});

test("a page read requested before a turn ends does not settle it until the next read", async t => {
  const agent = await snapshotFixture(t);
  agent.state.activeTurn = "t0";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t0" }, 1000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 2000, "t0")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t0", usage: { outputTokens: 500 } }, 2001);
  await settle();
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 500, tokensPerSecond: 500 });

  let releaseRead;
  const readHeld = new Promise(resolve => { releaseRead = resolve; });
  agent.state.readHold = readHeld;
  agent.state.recent = [...agent.state.recent, entry("user_message", "Next", 2500, "t1")];
  agent.emit({ type: "timeline", provider: "mock", item: { type: "user_message", text: "Next" } }, 2500);
  await settle();

  let releaseRefresh;
  const refreshHeld = new Promise(resolve => { releaseRefresh = resolve; });
  agent.state.hold = refreshHeld;
  agent.state.activeTurn = "t1";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t1" }, 3000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 4000, "t1")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 900 } }, 4001);
  releaseRead();
  await settle();
  assert.equal(agent.contexts.getTurnTps("a", BASE + 4000) ?? null, null,
    "the read requested before the end did not settle the turn");
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 500, tokensPerSecond: 500 });

  releaseRefresh();
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 4000), { tokens: 900, tokensPerSecond: 899 });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 4000, tokens: 900, tokensPerSecond: 899 });
});

test("the pending turn-end queue keeps at most eight entries and marks the oldest as a miss", async t => {
  const storage = memoryStorage();
  const agent = await snapshotFixture(t, { globals: { localStorage: storage } });
  const recent = [...agent.state.recent];
  for (let i = 1; i <= 9; i += 1) {
    agent.state.activeTurn = `t${i}`;
    agent.emit({ type: "turn_started", provider: "mock", turnId: `t${i}` }, i * 1000);
    agent.state.activeTurn = null;
    recent.push(entry("assistant_message", one, i * 1000 + 500, `t${i}`));
    agent.state.recent = recent;
    agent.emit({ type: "turn_completed", provider: "mock", turnId: `t${i}`, usage: { outputTokens: 100 + i } }, i * 1000 + 501);
  }
  const saved = JSON.parse(storage.getItem("paseo/clear-chat/turn-tps-missing/v1"));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t1", endedAt: BASE + 1501 }]);
  await settleMore();
  assert.equal(agent.contexts.getTurnTps("a", BASE + 1500), null, "the dropped oldest turn has no reading");
  assert.ok(agent.contexts.getTurnTps("a", BASE + 9500), "the newest turn kept its reading");
});

test("a subscription reset clears pending turn ends and marks each unsettled completed turn as a miss", async t => {
  const storage = memoryStorage();
  const agent = await snapshotFixture(t, { globals: { localStorage: storage } });
  agent.state.activeTurn = "t1";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t1" }, 1000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 2000, "t1")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 900 } }, 2001);
  agent.state.activeTurn = "t2";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 3000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 6000, "t2")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t2", usage: { outputTokens: 1500 } }, 6001);
  agent.emit({ type: "error", error: "socket closed" });
  await new Promise(resolve => setTimeout(resolve, 50));
  await settle();
  assert.equal(agent.contexts.getTurnTps("a", BASE + 2000), null);
  assert.equal(agent.contexts.getTurnTps("a", BASE + 6000), null);
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  assert.deepEqual(JSON.parse(storage.getItem("paseo/clear-chat/turn-tps-missing/v1")).gaps,
    [{ agentId: "a", turnId: "t2", endedAt: BASE + 6001 }]);
});

test("a superseded turn with own usage clears the difference baseline so the next no-usage turn stays empty", async t => {
  const agent = await snapshotFixture(t, { outputTokens: 1000 });
  agent.state.outputTokens = 1200;
  agent.state.activeTurn = "t1";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t1" }, 1000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 2000, "t1")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 200 } }, 2001);
  agent.state.activeTurn = "t2";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 2500);
  // The snapshot taken for t1's settling read already counts part of t2's output.
  agent.state.outputTokens = 1500;
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 200, tokensPerSecond: 200 });

  agent.state.activeTurn = null;
  agent.state.outputTokens = 2000;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 6000, "t2")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t2" }, 6001);
  await settle();
  assert.equal(agent.contexts.getTurnTps("a", BASE + 6000), null,
    "the next turn must stay empty rather than show a partial difference");
  assert.equal(agent.contexts.latestTurnTps("a"), null);

  agent.state.activeTurn = "t3";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t3" }, 8000);
  agent.state.activeTurn = null;
  agent.state.outputTokens = 2300;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 9000, "t3")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t3" }, 9001);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 200, tokensPerSecond: 200 });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 9000), { tokens: 300, tokensPerSecond: 300 },
    "the next turn recovers once the idly settled baseline is usable");
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 9000, tokens: 300, tokensPerSecond: 300 });
});

test("two turns ending before one read with only the earlier turn's usage leave the later turn empty", async t => {
  const agent = await snapshotFixture(t);
  agent.state.activeTurn = "t1";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t1" }, 1000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 2000, "t1")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 200 } }, 2001);
  agent.state.activeTurn = "t2";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 3000);
  agent.state.activeTurn = null;
  agent.state.outputTokens = 2000;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 6000, "t2")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t2" }, 6001);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 200, tokensPerSecond: 200 });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 6000), null);
  assert.equal(agent.contexts.latestTurnTps("a"), null);
});

test("a dropped queued turn with its own usage clears the baseline so the next difference does not merge turns", async t => {
  const storage = memoryStorage();
  const agent = await snapshotFixture(t, { globals: { localStorage: storage } });
  const recent = [...agent.state.recent];
  agent.state.outputTokens = 4000;
  for (let i = 1; i <= 8; i += 1) {
    agent.state.activeTurn = `t${i}`;
    agent.emit({ type: "turn_started", provider: "mock", turnId: `t${i}` }, i * 1000);
    agent.state.activeTurn = null;
    recent.push(entry("assistant_message", one, i * 1000 + 500, `t${i}`));
    agent.state.recent = recent;
    agent.emit({ type: "turn_completed", provider: "mock", turnId: `t${i}`, usage: { outputTokens: 100 + i } }, i * 1000 + 501);
  }
  agent.state.activeTurn = "t9";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t9" }, 9000);
  agent.state.activeTurn = null;
  recent.push(entry("assistant_message", one, 9500, "t9"));
  agent.state.recent = recent;
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t9" }, 9501);
  await settleMore();
  assert.equal(agent.contexts.getTurnTps("a", BASE + 1500), null, "the dropped oldest turn has no reading");
  assert.ok(agent.contexts.getTurnTps("a", BASE + 2500), "the remaining superseded turns kept their readings");
  assert.equal(agent.contexts.getTurnTps("a", BASE + 9500), null, "the no-usage newest turn stays empty");

  agent.state.activeTurn = "t10";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t10" }, 10000);
  agent.state.activeTurn = null;
  agent.state.outputTokens = 4300;
  recent.push(entry("assistant_message", one, 11000, "t10"));
  agent.state.recent = recent;
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t10" }, 11001);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 11000), { tokens: 300, tokensPerSecond: 300 },
    "the next turn's difference starts from the settled baseline, not the dropped turn");
});

test("two subscriptions settle the same consecutive turns without duplicates or cross-attachment", async t => {
  const agent = await snapshotFixture(t);
  const second = agent.startAnother("full");
  await second.ready;
  await settle();
  agent.state.activeTurn = "t1";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t1" }, 1000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 2000, "t1")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 900 } }, 2001);
  agent.state.activeTurn = "t2";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 3000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 6000, "t2")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t2", usage: { outputTokens: 1500 } }, 6001);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 900, tokensPerSecond: 899 });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 6000), { tokens: 1500, tokensPerSecond: 500 });
  assert.equal(agent.contexts.listTurnTps("a").length, 2);
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 6000, tokens: 1500, tokensPerSecond: 500 });
});

test("Hermes: two consecutive turns each take their own ledger reading", async t => {
  const results = {
    t1: { turnId: "t1", tokens: 1600, durationMs: 2000 },
    t2: { turnId: "t2", tokens: 900, durationMs: 3000 },
  };
  const rpc = async (_contract, input) => {
    if (input.waitTurnId) {
      const result = results[input.waitTurnId];
      return { turns: result ? [result] : [] };
    }
    return { turns: Object.values(results) };
  };
  const agent = await snapshotFixture(t, { provider: "hermes-test", rpc });
  agent.state.activeTurn = "t1";
  agent.emit({ type: "turn_started", provider: "hermes-test", turnId: "t1" }, 1000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 2000, "t1")];
  agent.emit({ type: "turn_completed", provider: "hermes-test", turnId: "t1", usage: { outputTokens: 1600 } }, 2001);
  agent.state.activeTurn = "t2";
  agent.emit({ type: "turn_started", provider: "hermes-test", turnId: "t2" }, 3000);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 6000, "t2")];
  agent.emit({ type: "turn_completed", provider: "hermes-test", turnId: "t2", usage: { outputTokens: 900 } }, 6001);
  await new Promise(resolve => setTimeout(resolve, 20));
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2000), { tokens: 1600, tokensPerSecond: 800 });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 6000), { tokens: 900, tokensPerSecond: 300 });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 6000, tokens: 900, tokensPerSecond: 300 });
});
