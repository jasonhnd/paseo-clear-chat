const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

// 0.22.1 retires the per-turn timeline row:
// - the feed no longer reports a reading to the plugin server (and keeps the card reading);
// - the server's `turn-tps.append` RPC is a validated no-op that never touches the timeline;
// - the `turn-tps/1` renderer stays registered but returns null, while old rows still parse;
// - a long-turn shape (166 s turn with only a 2.9 s trailing burst of text deltas) reads the
//   whole-turn average, not a burst speed. The 10,909 figure exercised here was actually a
//   session total; that turn itself produced 3,585 tokens (~22 tokens/s).

const AGENT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const BASE = Date.parse("2026-12-20T12:00:00.000Z");
const iso = ms => new Date(BASE + ms).toISOString();

const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve)); };

function replyEntry(atMs, turnId, text = "1) Pick?\nA One\nB Two\n\nReply: A") {
  return {
    provider: "mock",
    item: { type: "assistant_message", text },
    ...(turnId ? { turnId } : {}),
    timestamp: iso(atMs),
    seqStart: atMs,
    seqEnd: atMs,
    sourceSeqRanges: [{ startSeq: atMs, endSeq: atMs }],
    collapsed: [],
  };
}

function pluginEntry(atMs, turnKey, data = { tokens: 1200, tps: 2000 }) {
  return {
    provider: "mock",
    item: { type: "plugin", id: `turn-tps:${turnKey}`, pluginId: "clear-chat", kind: "turn-tps", version: 1, data },
    timestamp: iso(atMs),
    seqStart: atMs,
    seqEnd: atMs,
    sourceSeqRanges: [{ startSeq: atMs, endSeq: atMs }],
    collapsed: [],
  };
}

async function feedFixture(t, opts = {}) {
  const h = createToolHarness("web", {
    presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true, answerDrafts: {} } }) },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const feed = h.load("client/answer-feed.ts");
  const contexts = h.load("client/answer-context.ts");
  const reports = [];
  const state = {
    outputTokens: null,
    activeTurn: null,
    recent: [{ provider: "mock", item: { type: "user_message", text: "Go" }, timestamp: iso(100), seqStart: 100, seqEnd: 100, sourceSeqRanges: [{ startSeq: 100, endSeq: 100 }], collapsed: [] }],
    ...(opts.state ?? {}),
  };
  const subscribers = [];
  const handle = {
    async refresh() {
      return {
        agent: {
          id: AGENT,
          activeTurn: state.activeTurn ? { turnId: state.activeTurn, startedAt: iso(0) } : null,
          ...(state.outputTokens === null ? {} : { lastUsage: { outputTokens: state.outputTokens } }),
        },
      };
    },
    timeline: {
      async refetch() {
        return {
          requestId: "r", agentId: AGENT, agent: null, direction: "tail", projection: "projected",
          epoch: "e1", reset: false, staleCursor: false, gap: false,
          window: { minSeq: 0, maxSeq: 1000, nextSeq: 1001 }, startCursor: null, endCursor: { epoch: "e1", seq: 1000 },
          hasOlder: false, hasNewer: false, entries: state.recent, error: null,
        };
      },
      subscribe(handler) {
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
    serverId: "srv", agentId: AGENT, client: { agents: { ref: () => handle } }, history: "tail",
    // A caller from the previous release still passing the old option must never be called again.
    reportTurnTps: input => { reports.push(input); },
  });
  t.after(() => watched.stop());
  await watched.ready;
  await settle();
  const emit = (event, atMs) => {
    for (const handler of [...subscribers]) handler({ agentId: AGENT, event, ...(atMs === undefined ? {} : { timestamp: iso(atMs) }) });
  };
  return { h, feed, contexts, state, watched, emit, reports };
}

async function runTurn(agent, opts) {
  const { turnId, startAt, deltas = [], replyAt, outputTokens, usage } = opts;
  if (outputTokens !== undefined) agent.state.outputTokens = outputTokens;
  agent.state.activeTurn = turnId;
  agent.emit({ type: "turn_started", provider: "mock", turnId }, startAt);
  for (const delta of deltas) {
    agent.emit({ type: "timeline", provider: "mock", turnId, item: { type: delta.type ?? "assistant_message", text: delta.text } }, delta.at);
  }
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, replyEntry(replyAt, turnId)];
  agent.emit({ type: "turn_completed", provider: "mock", turnId, ...(usage ? { usage } : {}) }, replyAt + 1);
  await settle();
}

test("① 对话流不再挂字速行：不上报、不写时间线，答题卡读数仍在", async t => {
  const agent = await feedFixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "Hel", at: 1100 }, { text: "lo", at: 1600 }], replyAt: 2000, outputTokens: 100 });
  assert.equal(agent.reports.length, 0, "first turn has no baseline");
  await runTurn(agent, {
    turnId: "t2", startAt: 5000, replyAt: 6000, outputTokens: 1300,
    deltas: [{ text: "One ", at: 5000 }, { type: "reasoning", text: "think", at: 5300 }, { text: "done", at: 5600 }],
  });
  assert.equal(agent.reports.length, 0, "the retired report callback is never called");
  assert.equal(agent.state.recent.some(entry => entry.item.type === "plugin"), false, "no timeline row is written");
  assert.deepEqual(agent.contexts.getCardContext(AGENT, BASE + 6000).tps, { tokens: 1200, tokensPerSecond: 1199 });
});

test("② long-turn shape: a 166 s turn with 12 text deltas in the last 2.927 s reads the whole-turn average, not a burst speed", async t => {
  const agent = await feedFixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 0, deltas: [{ text: "a", at: 0 }, { text: "b", at: 500 }, { text: "c", at: 1000 }], replyAt: 1500, outputTokens: 100 });
  const deltas = [];
  for (let i = 0; i < 12; i += 1) deltas.push({ text: "x", at: 163273 + i * 266 });
  await runTurn(agent, {
    turnId: "t2", startAt: 2000, replyAt: 168200, outputTokens: 11009,
    // turn_started 2000, reply+1 = 168201 → 166,201 ms wall clock; 12 deltas span 2.927 s.
    deltas,
  });
  assert.deepEqual(agent.contexts.getCardContext(AGENT, BASE + 168200).tps, { tokens: 10909, tokensPerSecond: 66 });
});

test("③ Hermes 无 usage 的轮不上报也不出数", async t => {
  const agent = await feedFixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 1250 }, { text: "c", at: 1500 }], replyAt: 2000, outputTokens: 100 });
  await runTurn(agent, { turnId: "t2", startAt: 3000, deltas: [{ text: "a", at: 3000 }, { text: "b", at: 3250 }, { text: "c", at: 3500 }], replyAt: 4000, outputTokens: null });
  assert.equal(agent.reports.length, 0);
  assert.equal(agent.contexts.getCardContext(AGENT, BASE + 4000).tps ?? null, null);
});

test("④ 旧行渲染器返回 null，schema 仍能解析旧 data（tokens／tps）", t => {
  const h = createToolHarness("ios", {});
  t.after(() => { h.unmount(); h.dispose(); });
  const TurnTpsLine = h.load("client/components/turn-tps-line.tsx").TurnTpsLine;
  const { turnTpsDataSchema } = createTsModules().load(require("node:path").join(__dirname, "..", "shared/turn-tps.ts"));
  assert.equal(turnTpsDataSchema.safeParse({ tokens: 10909, tps: 3727 }).success, true);
  assert.equal(turnTpsDataSchema.safeParse({ tokens: 10909 }).success, false);
  const tree = h.draw({
    type: TurnTpsLine,
    props: {
      agentId: AGENT,
      item: { type: "plugin", kind: "turn-tps", version: 1, pluginId: "clear-chat", data: { tokens: 10909, tps: 3727 } },
      theme: { colors: {} },
      host: { id: "host", label: "Host" },
      layout: { compact: false, platform: "ios" },
      timestamp: new Date(),
    },
  });
  assert.equal(tree, null, "old turn-tps rows draw nothing instead of an unavailable notice");
});

function serverFixture(t) {
  const modules = createTsModules();
  const root = require("node:path").resolve(__dirname, "..");
  const { turnTpsAppendRpc, turnTpsAppendInputSchema } = modules.load(require("node:path").join(root, "shared/turn-tps.ts"));
  const { registerTurnTpsTimeline } = modules.load(require("node:path").join(root, "server/turn-tps-timeline.ts"));
  const handlers = new Map();
  const calls = { append: 0, refetch: 0, refresh: 0, list: 0 };
  const paseo = {
    agents: {
      ref: () => ({
        async refresh() { calls.refresh += 1; return { agent: { id: AGENT, workspaceId: "w1" } }; },
        timeline: {
          async refetch() { calls.refetch += 1; return { entries: [replyEntry(6000, "t2")], error: null }; },
          async append() { calls.append += 1; return { seq: 1, epoch: "e1" }; },
        },
      }),
    },
    workspaces: { async list() { calls.list += 1; return { entries: [{ id: "w1" }] }; } },
  };
  const ok = registerTurnTpsTimeline({ handle(rpc, handler) { handlers.set(rpc.name, handler); } });
  t.after(() => {});
  return { ok, handlers, paseo, calls, contract: turnTpsAppendRpc, inputSchema: turnTpsAppendInputSchema };
}

const validInput = () => ({ agentId: AGENT, turnKey: String(BASE + 6000), tokens: 1200, tps: 2000 });

test("⑤ 服务端 handler 是空操作：mock timeline 断言 append／refetch 0 次调用", async t => {
  const f = serverFixture(t);
  assert.equal(f.ok, true);
  const handler = f.handlers.get(f.contract.name);
  assert.deepEqual(await handler(validInput(), { paseo: f.paseo }), { appended: false });
  assert.deepEqual(await handler(validInput(), { paseo: f.paseo }), { appended: false });
  assert.deepEqual(f.calls, { append: 0, refetch: 0, refresh: 0, list: 0 }, "the retired handler never reads or writes the host timeline");
});

test("⑥ 非法请求仍被拒；schema 只收 agentId／turnKey／tokens／tps", async t => {
  const f = serverFixture(t);
  const schema = f.inputSchema;
  assert.equal(schema.safeParse(validInput()).success, true);
  for (const bad of [
    { ...validInput(), agentId: "not-a-guid" },
    { ...validInput(), kind: "other" },
    { ...validInput(), extra: true },
    { ...validInput(), turnKey: "abc" },
    { ...validInput(), turnKey: "0" },
    { ...validInput(), tokens: 0 },
    { ...validInput(), tokens: -5 },
    { ...validInput(), tokens: 1.5 },
    { ...validInput(), tokens: "1200" },
    { ...validInput(), tps: 0 },
    { ...validInput(), tps: "38" },
    { ...validInput(), data: { tokens: 1200, tps: 2000 } },
  ]) {
    assert.equal(schema.safeParse(bad).success, false, `should reject ${JSON.stringify(bad)}`);
  }
  const handler = f.handlers.get(f.contract.name);
  await assert.rejects(() => handler({ ...validInput(), tokens: 0 }, { paseo: f.paseo }), /Invalid turn TPS request/);
  await assert.rejects(() => handler({ ...validInput(), kind: "other" }, { paseo: f.paseo }), /Invalid turn TPS request/);
  assert.deepEqual(f.calls, { append: 0, refetch: 0, refresh: 0, list: 0 });
});

test("⑦ 旧行仍在时间线时也不写新行，答题卡读数仍可读", async t => {
  const key = String(BASE + 6000);
  const replayed = await feedFixture(t, {
    state: {
      recent: [
        { provider: "mock", item: { type: "user_message", text: "Go" }, timestamp: iso(100), seqStart: 100, seqEnd: 100, sourceSeqRanges: [{ startSeq: 100, endSeq: 100 }], collapsed: [] },
        replyEntry(6000, "t2"),
        pluginEntry(6000, key),
      ],
    },
  });
  await runTurn(replayed, {
    turnId: "t2", startAt: 5000, deltas: [{ text: "a", at: 5000 }, { text: "b", at: 5300 }, { text: "c", at: 5600 }], replyAt: 6000,
    usage: { outputTokens: 1200 },
  });
  assert.equal(replayed.contexts.getCardContext(AGENT, BASE + 6000).tps.tokens, 1200, "the card reading is still attached");
  assert.equal(replayed.reports.length, 0);
  assert.equal(replayed.state.recent.filter(entry => entry.item.type === "plugin").length, 1, "no second plugin row is added");
});
