const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// 口径 A 的取数：每轮结束时用 handle.refresh() 的 lastUsage.outputTokens（Hermes 是会话累计，
// 本轮 = 末 − 上轮末；回落视为重建只重置基线）和流式 timeline 增量的时间戳算速度。
// 没有基线、没有流式时间、不足 0.05 秒或没有 usage 时不显示，不猜。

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
  const { turnId, startAt, deltas = [], replyAt, outputTokens, usage } = opts;
  // `outputTokens: null` means the snapshot carries no output count this turn.
  if (outputTokens !== undefined) agent.state.outputTokens = outputTokens;
  agent.state.activeTurn = turnId;
  agent.emit({ type: "turn_started", provider: "mock", turnId }, startAt);
  for (const delta of deltas) {
    agent.emit({ type: "timeline", provider: "mock", turnId, item: { type: delta.type ?? "assistant_message", text: delta.text } }, delta.at);
  }
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, replyAt, turnId)];
  agent.emit({ type: "turn_completed", provider: "mock", turnId, ...(usage ? { usage } : {}) }, replyAt + 1);
  await settle();
}

test("首轮没有基线不显示；第二轮用 lastUsage 差分和流式首末差给出读数，下一轮开始后旧卡保留", async t => {
  const agent = await fixture(t);
  // A Hermes-style turn: turn_completed carries no usage; lastUsage is the session total.
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "Hel", at: 1100 }, { text: "l", at: 1350 }, { text: "lo", at: 1600 }], replyAt: 2000, outputTokens: 100 });
  assert.equal(agent.contexts.getCardContext("a", BASE + 2000).tps ?? null, null, "first turn has no baseline to subtract");

  await runTurn(agent, {
    turnId: "t2", startAt: 5000, replyAt: 6000, outputTokens: 1300,
    deltas: [{ text: "One ", at: 5000 }, { type: "reasoning", text: "think", at: 5300 }, { text: "done", at: 5600 }],
  });
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 6000).tps, { tokens: 1200, tokensPerSecond: 2000 });

  // A new turn starts; the finished card's reading stays readable and no in-progress number shows.
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t3" }, 7000);
  await settle();
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 6000).tps, { tokens: 1200, tokensPerSecond: 2000 });
  assert.equal(agent.contexts.getCardContext("a", BASE + 6000).tps.tokens, 1200);
});

test("等工具的大间隙剔除、各段累加", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 1250 }, { text: "c", at: 1500 }], replyAt: 2000, outputTokens: 100 });
  await runTurn(agent, {
    turnId: "t2", startAt: 3000, replyAt: 9000, outputTokens: 450,
    deltas: [{ text: "a", at: 3100 }, { text: "b", at: 3500 }, { text: "c", at: 6100 }, { text: "d", at: 6400 }],
  });
  // Two segments of 400 ms and 300 ms; the 2.6 s wait for a tool is dropped. 350 tokens / 0.7 s = 500.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 9000).tps, { tokens: 350, tokensPerSecond: 500 });
});

test("lastUsage 回落视为重建：本轮不显示、只重置基线，下一轮照常", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 1250 }, { text: "c", at: 1500 }], replyAt: 2000, outputTokens: 100 });
  await runTurn(agent, { turnId: "t2", startAt: 3000, deltas: [{ text: "a", at: 3000 }, { text: "b", at: 3250 }, { text: "c", at: 3500 }], replyAt: 4000, outputTokens: 50 });
  assert.equal(agent.contexts.getCardContext("a", BASE + 4000).tps ?? null, null, "a rebuilt counter is not a turn reading");
  await runTurn(agent, { turnId: "t3", startAt: 5000, deltas: [{ text: "a", at: 5000 }, { text: "b", at: 5250 }, { text: "c", at: 5500 }], replyAt: 6000, outputTokens: 150 });
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 6000).tps, { tokens: 100, tokensPerSecond: 200 });
});

test("turn_completed 自带 usage 时直接用每轮真值，第一轮也能显示", async t => {
  const agent = await fixture(t);
  await runTurn(agent, {
    turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 1500 }, { text: "c", at: 2000 }], replyAt: 3000,
    usage: { outputTokens: 900 },
  });
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 3000).tps, { tokens: 900, tokensPerSecond: 900 });
});

test("没有流式时间戳、时长不足 0.05 秒或没有 usage 时不显示", async t => {
  const cases = [
    { name: "no timestamps", deltas: [{ text: "a" }, { text: "b" }, { text: "c" }], outputTokens: 300 },
    { name: "same timestamp", deltas: [{ text: "a", at: 3000 }, { text: "b", at: 3000 }, { text: "c", at: 3000 }], outputTokens: 300 },
    { name: "no usage", deltas: [{ text: "a", at: 3000 }, { text: "b", at: 3250 }, { text: "c", at: 3500 }], outputTokens: null },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, async t2 => {
      const agent = await fixture(t2);
      await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 1250 }, { text: "c", at: 1500 }], replyAt: 2000, outputTokens: 100 });
      // outputTokens: null leaves the lastUsage snapshot without an output count.
      await runTurn(agent, {
        turnId: "t2", startAt: 3000, deltas: scenario.deltas, replyAt: 4000, outputTokens: scenario.outputTokens,
      });
      assert.equal(agent.contexts.getCardContext("a", BASE + 4000).tps ?? null, null);
    });
  }
});

test("重订阅后重置基线：下一轮先不显示，再下一轮照常", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 1250 }, { text: "c", at: 1500 }], replyAt: 2000, outputTokens: 100 });
  const before = agent.state.subscribeCount;
  agent.emit({ type: "error", error: "socket closed" });
  await new Promise(resolve => setTimeout(resolve, 40));
  await settle();
  assert.equal(agent.state.subscribeCount, before + 1, "the feed did not resubscribe");
  await runTurn(agent, { turnId: "t2", startAt: 5000, deltas: [{ text: "a", at: 5000 }, { text: "b", at: 5250 }, { text: "c", at: 5500 }], replyAt: 6000, outputTokens: 200 });
  assert.equal(agent.contexts.getCardContext("a", BASE + 6000).tps ?? null, null, "a resubscribed feed has no baseline yet");
  await runTurn(agent, { turnId: "t3", startAt: 7000, deltas: [{ text: "a", at: 7000 }, { text: "b", at: 7250 }, { text: "c", at: 7500 }], replyAt: 8000, outputTokens: 250 });
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 8000).tps, { tokens: 50, tokensPerSecond: 100 });
});

test("下一轮开始时清空上一轮留下的流式时间，不把两轮拼成一段", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 1250 }, { text: "c", at: 1500 }], replyAt: 2000, outputTokens: 100 });
  await runTurn(agent, { turnId: "t2", startAt: 3000, deltas: [{ text: "a", at: 3000 }, { text: "b", at: 3500 }, { text: "c", at: 4000 }], replyAt: 4100, outputTokens: 300 });
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 4100).tps, { tokens: 200, tokensPerSecond: 200 });
  // One delta only in the next turn: without a reset the old stamps would give a 6.5 s span.
  await runTurn(agent, { turnId: "t3", startAt: 5000, deltas: [{ text: "a", at: 6500 }], replyAt: 6600, outputTokens: 400 });
  assert.equal(agent.contexts.getCardContext("a", BASE + 6600).tps ?? null, null, "previous turn stamps leaked into this turn");
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 4100).tps, { tokens: 200, tokensPerSecond: 200 });
});

test("真实形状：长轮末尾的短流式突发（10,909 token／2.927 秒）不出假字速，长流式轮给出合理值", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 1250 }, { text: "c", at: 1500 }], replyAt: 2000, outputTokens: 100 });
  // Hermes-style turn: 7 API calls over ~166 s; only the visible answer arrives as 12 text
  // deltas in the last 2.927 s. The cumulative counter moved by 10,909.
  const burst = [];
  for (let i = 0; i < 12; i += 1) burst.push({ text: "x", at: 163273 + i * 266 });
  await runTurn(agent, { turnId: "t2", startAt: 2000, replyAt: 168200, outputTokens: 11009, deltas: burst });
  assert.equal(agent.contexts.getCardContext("a", BASE + 168200).tps ?? null, null, "a 2.9 s burst is not the speed of a 166 s turn");
  // A turn that streams continuously for 30 s with 1,200 output tokens reads ~40 token/s.
  const steady = [];
  for (let i = 0; i < 16; i += 1) steady.push({ text: "y", at: 300000 + i * 2000 });
  await runTurn(agent, { turnId: "t3", startAt: 299000, replyAt: 330000, outputTokens: 12209, deltas: steady });
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 330000).tps, { tokens: 1200, tokensPerSecond: 40 });
});
