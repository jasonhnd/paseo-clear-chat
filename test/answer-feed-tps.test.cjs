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
  assert.equal(agent.contexts.getCardContext("a", BASE + 2000).tps ?? null, null, "first turn has no baseline to subtract");

  await runTurn(agent, {
    turnId: "t2", startAt: 5000, replyAt: 6000, outputTokens: 1300,
    deltas: [{ text: "One ", at: 5000 }, { type: "reasoning", text: "think", at: 5300 }, { text: "done", at: 5600 }],
  });
  // Turn wall clock 5000 → 6001 = 1001 ms; 1200 tokens ÷ 1.001 s ≈ 1199 tokens/s.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 6000).tps, { tokens: 1200, tokensPerSecond: 1199 });

  // A new turn starts; the finished card's reading stays readable and no in-progress number shows.
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t3" }, 7000);
  await settle();
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 6000).tps, { tokens: 1200, tokensPerSecond: 1199 });
  assert.equal(agent.contexts.getCardContext("a", BASE + 6000).tps.tokens, 1200);
});

test("整轮平均：工具等待计入整轮时长，不再只算可见文字流", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 1500 }], replyAt: 2000, outputTokens: 100 });
  await runTurn(agent, {
    turnId: "t2", startAt: 3000, replyAt: 9000, outputTokens: 450,
    deltas: [{ text: "a", at: 3100 }, { text: "b", at: 3500 }, { text: "c", at: 6100 }, { text: "d", at: 6400 }],
  });
  // Whole turn 3000 → 9001 = 6001 ms; 350 tokens ÷ 6.001 s ≈ 58 tokens/s (the 2.6 s tool wait counts).
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 9000).tps, { tokens: 350, tokensPerSecond: 58 });
});

test("lastUsage 回落视为重建：本轮不显示、只重置基线，下一轮照常", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 1500 }], replyAt: 2000, outputTokens: 100 });
  await runTurn(agent, { turnId: "t2", startAt: 3000, deltas: [{ text: "a", at: 3000 }, { text: "b", at: 3500 }], replyAt: 4000, outputTokens: 50 });
  assert.equal(agent.contexts.getCardContext("a", BASE + 4000).tps ?? null, null, "a rebuilt counter is not a turn reading");
  await runTurn(agent, { turnId: "t3", startAt: 5000, deltas: [{ text: "a", at: 5000 }, { text: "b", at: 5500 }], replyAt: 6000, outputTokens: 150 });
  // 100 tokens over 1001 ms → ≈ 100 tokens/s.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 6000).tps, { tokens: 100, tokensPerSecond: 100 });
});

test("turn_completed 自带 usage 时直接用每轮真值，第一轮也能显示", async t => {
  const agent = await fixture(t);
  await runTurn(agent, {
    turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 2000 }], replyAt: 3000,
    usage: { outputTokens: 900 },
  });
  // 900 tokens over 2001 ms → ≈ 450 tokens/s (whole-turn average).
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 3000).tps, { tokens: 900, tokensPerSecond: 450 });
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
      assert.equal(agent.contexts.getCardContext("a", BASE + 4000).tps ?? null, null);
    });
  }
});

test("没有流式 delta 也有整轮平均：只要有整轮时间戳和 token", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2000, outputTokens: 100 });
  await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 4000, outputTokens: 300 });
  // No timeline deltas at all; 200 tokens over 1001 ms → ≈ 200 tokens/s.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 4000).tps, { tokens: 200, tokensPerSecond: 200 });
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
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 6000).tps, { tokens: 100, tokensPerSecond: 100 });
  await runTurn(agent, { turnId: "t3", startAt: 7000, replyAt: 8000, outputTokens: 250 });
  // 50 tokens over 1001 ms → ≈ 50 tokens/s.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 8000).tps, { tokens: 50, tokensPerSecond: 50 });
});

test("每轮用自己的整轮时长，不把两轮拼成一段", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2000, outputTokens: 100 });
  await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 4100, outputTokens: 300 });
  // t2 wall 3000 → 4101 = 1101 ms; 200 tokens ÷ 1.101 s ≈ 182 tokens/s.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 4100).tps, { tokens: 200, tokensPerSecond: 182 });
  // t3 has one delta only and its own 1601 ms wall clock: 100 tokens ÷ 1.601 s ≈ 62 tokens/s.
  await runTurn(agent, { turnId: "t3", startAt: 5000, deltas: [{ text: "a", at: 6500 }], replyAt: 6600, outputTokens: 400 });
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 6600).tps, { tokens: 100, tokensPerSecond: 62 });
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 4100).tps, { tokens: 200, tokensPerSecond: 182 });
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
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 168199).tps, { tokens: 10909, tokensPerSecond: 66 });
  // A short synthetic turn of 1,600 output tokens over about 3.8 s reads about 421 tokens/s.
  await runTurn(agent, { turnId: "t3", startAt: 200000, replyAt: 203799, outputTokens: 12609 });
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 203799).tps, { tokens: 1600, tokensPerSecond: 421 });
});
