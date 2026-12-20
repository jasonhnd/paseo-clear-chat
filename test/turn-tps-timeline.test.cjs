const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

// Per-turn token/speed line in the normal conversation flow:
// - the feed calls the append RPC once per agent+turn when a reading exists;
// - duplicate completions, replays and existing timeline rows do not repeat it;
// - the server appends a fixed turn-tps row only for a visible agent's real assistant turn;
// - the renderer shows the existing localized "tps" copy.

const AGENT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const BASE = Date.parse("2026-12-20T12:00:00.000Z");
const iso = ms => new Date(BASE + ms).toISOString();
const copyByLocale = {
  en: "1,234 tokens this turn · ~38 tokens/s",
  "zh-CN": "本轮 1,234 token · 约 38 token/秒",
  ja: "このターン 1,234 token · 約 38 token/秒",
};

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

test("① 有读数的轮只上报一次，agentId／turnKey／tokens／tps 正确，答题卡读数仍在", async t => {
  const agent = await feedFixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "Hel", at: 1100 }, { text: "lo", at: 1600 }], replyAt: 2000, outputTokens: 100 });
  assert.equal(agent.reports.length, 0, "first turn has no baseline");
  await runTurn(agent, {
    turnId: "t2", startAt: 5000, replyAt: 6000, outputTokens: 1300,
    deltas: [{ text: "One ", at: 5000 }, { type: "reasoning", text: "think", at: 5300 }, { text: "done", at: 5600 }],
  });
  assert.deepEqual(agent.reports, [{ agentId: AGENT, turnKey: String(BASE + 6000), tokens: 1200, tps: 2000 }]);
  assert.deepEqual(agent.contexts.getCardContext(AGENT, BASE + 6000).tps, { tokens: 1200, tokensPerSecond: 2000 });
});

test("② 同一轮重复 turn_completed（带新流式增量）不重复上报", async t => {
  const agent = await feedFixture(t);
  await runTurn(agent, {
    turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 2000 }], replyAt: 3000,
    usage: { outputTokens: 900 },
  });
  assert.equal(agent.reports.length, 1);
  assert.deepEqual(agent.reports[0], { agentId: AGENT, turnKey: String(BASE + 3000), tokens: 900, tps: 900 });
  // A repeat completion must carry a real streaming span again, otherwise computeTurnTps is
  // null and the dedupe check is never reached. These deltas make the reading non-null.
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t1" }, 3000);
  agent.emit({ type: "timeline", provider: "mock", turnId: "t1", item: { type: "assistant_message", text: "a" } }, 3100);
  agent.emit({ type: "timeline", provider: "mock", turnId: "t1", item: { type: "assistant_message", text: "b" } }, 3600);
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 900 } }, 4001);
  await settle();
  assert.equal(agent.reports.length, 1, "repeat completion with a real reading must not report again");
});

test("②b 已有同 kind／同 turnKey 条目（重放）不重复上报，即使读数非空", async t => {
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
    turnId: "t2", startAt: 5000, deltas: [{ text: "a", at: 5000 }, { text: "b", at: 5600 }], replyAt: 6000,
    usage: { outputTokens: 1200 },
  });
  assert.equal(replayed.contexts.getCardContext(AGENT, BASE + 6000).tps.tokens, 1200, "the reading itself is non-null");
  assert.equal(replayed.reports.length, 0, "an existing timeline item with the same turnKey is not appended again");
});

test("②c 重订／replacement／rewind 之后同轮重复完成不重复上报", async t => {
  const agent = await feedFixture(t);
  await runTurn(agent, {
    turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 2000 }], replyAt: 3000,
    usage: { outputTokens: 900 },
  });
  assert.equal(agent.reports.length, 1);
  const repeatCompletion = async () => {
    agent.emit({ type: "turn_started", provider: "mock", turnId: "t1" }, 3000);
    agent.emit({ type: "timeline", provider: "mock", turnId: "t1", item: { type: "assistant_message", text: "a" } }, 3100);
    agent.emit({ type: "timeline", provider: "mock", turnId: "t1", item: { type: "assistant_message", text: "b" } }, 3600);
    agent.emit({ type: "turn_completed", provider: "mock", turnId: "t1", usage: { outputTokens: 900 } }, 4001);
    await settle();
  };

  // Re-subscribe after a terminal error, then deliver the same turn again.
  agent.emit({ type: "error", error: "socket closed" });
  await new Promise(resolve => setTimeout(resolve, 40));
  await settle();
  await repeatCompletion();
  assert.equal(agent.reports.length, 1, "after re-subscribe the same turn is not reported again");

  // Replacement invalidates the old epoch; the same turn must not be reported again.
  agent.emit({ type: "replacement", epoch: "e2" }, 5000);
  await settle();
  await repeatCompletion();
  assert.equal(agent.reports.length, 1, "after replacement the same turn is not reported again");

  // Rewind removes rows; the same turn key must not be reported again either.
  agent.emit({ type: "rewind", retireFromSeq: 0, seq: 1000 }, 6000);
  await settle();
  await repeatCompletion();
  assert.equal(agent.reports.length, 1, "after rewind the same turn is not reported again");
});

test("③ 没有 usage 的轮不上报", async t => {
  const agent = await feedFixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, deltas: [{ text: "a", at: 1000 }, { text: "b", at: 1500 }], replyAt: 2000, outputTokens: 100 });
  await runTurn(agent, { turnId: "t2", startAt: 3000, deltas: [{ text: "a", at: 3000 }, { text: "b", at: 3500 }], replyAt: 4000, outputTokens: null });
  assert.equal(agent.reports.length, 0);
});

for (const locale of ["en", "zh-CN", "ja"]) {
  test(`④ ${locale}: 时间线条目组件显示三语 tps 文案`, t => {
    const h = createToolHarness("ios", { locale });
    t.after(() => { h.unmount(); h.dispose(); });
    const TurnTpsLine = h.load("client/components/turn-tps-line.tsx").TurnTpsLine;
    const tree = h.draw({
      type: TurnTpsLine,
      props: {
        agentId: AGENT,
        item: { type: "plugin", kind: "turn-tps", version: 1, data: { tokens: 1234, tps: 38 } },
        theme: { colors: {} },
        host: { id: "host", label: "Host" },
        layout: { compact: false, platform: "ios" },
        timestamp: new Date(),
      },
    });
    const line = h.nodes(tree, node => node.props.testID === "turn-tps-text")[0];
    assert.ok(line, "the line is rendered");
    assert.equal(h.text(line), copyByLocale[locale]);
  });
}

function serverFixture(t, opts = {}) {
  const modules = createTsModules();
  const root = require("node:path").resolve(__dirname, "..");
  const { turnTpsAppendRpc, turnTpsAppendInputSchema } = modules.load(require("node:path").join(root, "shared/turn-tps.ts"));
  const { registerTurnTpsTimeline } = modules.load(require("node:path").join(root, "server/turn-tps-timeline.ts"));
  const handlers = new Map();
  const appended = [];
  const appendCalls = { count: 0 };
  const page = opts.page ?? { entries: [replyEntry(6000, "t2")], error: null };
  const agent = opts.agent === undefined
    ? { id: AGENT, workspaceId: "w1", archivedAt: null, internal: false, background: false }
    : opts.agent;
  const workspaces = opts.workspaces ?? [{ id: "w1" }];
  const paseo = {
    agents: {
      ref: id => ({
        async refresh() { return agent === null ? null : { agent }; },
        timeline: {
          async refetch() { return page; },
          async append(item) {
            appendCalls.count += 1;
            if (opts.appendGate) await opts.appendGate;
            if (opts.failAppend) throw new Error("append failed");
            appended.push(item);
            return { seq: 1, epoch: "e1" };
          },
        },
      }),
    },
    workspaces: { async list() { return { entries: workspaces }; } },
  };
  const ok = registerTurnTpsTimeline({ handle(rpc, handler) { handlers.set(rpc.name, handler); } });
  t.after(() => {});
  return { ok, handlers, paseo, appended, appendCalls, contract: turnTpsAppendRpc, inputSchema: turnTpsAppendInputSchema, page };
}

const validInput = () => ({ agentId: AGENT, turnKey: String(BASE + 6000), tokens: 1200, tps: 2000 });

test("⑥ 合法请求追加恰好 1 条 turn-tps，kind／version／data 固定", async t => {
  const f = serverFixture(t);
  assert.equal(f.ok, true);
  const handler = f.handlers.get(f.contract.name);
  const result = await handler(validInput(), { paseo: f.paseo });
  assert.deepEqual(result, { appended: true });
  assert.deepEqual(f.appended, [{
    type: "plugin",
    id: `turn-tps:${BASE + 6000}`,
    kind: "turn-tps",
    version: 1,
    data: { tokens: 1200, tps: 2000 },
  }]);
});

test("⑦ 同一 agentId＋turnKey 重复请求不重复追加；页内已有条目也不追加", async t => {
  const f = serverFixture(t);
  const handler = f.handlers.get(f.contract.name);
  assert.deepEqual(await handler(validInput(), { paseo: f.paseo }), { appended: true });
  assert.deepEqual(await handler(validInput(), { paseo: f.paseo }), { appended: false });
  assert.equal(f.appended.length, 1);

  const replay = serverFixture(t, {
    page: { entries: [replyEntry(6000, "t2"), pluginEntry(6100, String(BASE + 6000))], error: null },
  });
  const replayHandler = replay.handlers.get(replay.contract.name);
  assert.deepEqual(await replayHandler(validInput(), { paseo: replay.paseo }), { appended: false });
  assert.equal(replay.appended.length, 0);
});

test("⑦b 两个并发请求同一键只 append 1 次，结果一真一假", async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const f = serverFixture(t, { appendGate: gate });
  const handler = f.handlers.get(f.contract.name);
  // Start both before releasing the append gate so both requests are in flight together.
  const first = handler(validInput(), { paseo: f.paseo });
  const second = handler(validInput(), { paseo: f.paseo });
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  release();
  const results = await Promise.all([first, second]);
  assert.equal(results.filter(result => result.appended).length, 1, "only one request appends");
  assert.equal(results.filter(result => !result.appended).length, 1, "the other is a no-op");
  assert.equal(f.appendCalls.count, 1, "append is called exactly once");
  assert.equal(f.appended.length, 1);
});

test("⑦c append 失败时释放占位，同一键随后可以重试", async t => {
  const f = serverFixture(t, { failAppend: true });
  const handler = f.handlers.get(f.contract.name);
  await assert.rejects(() => handler(validInput(), { paseo: f.paseo }), /append failed/);
  const second = serverFixture(t, {});
  const secondHandler = second.handlers.get(second.contract.name);
  assert.deepEqual(await secondHandler(validInput(), { paseo: second.paseo }), { appended: true });
  // The failed registration released its placeholder: a retry on the same handler reaches append again.
  const retry = await handler(validInput(), { paseo: f.paseo }).catch(error => error);
  assert.match(String(retry), /append failed/);
  assert.equal(f.appendCalls.count, 2, "the failed append was retried after the placeholder was released");
});

test("⑧ 非法 agentId／不存在轮／不可见工作区／非法 kind 与 data 被拒", async t => {
  // Contract schema is strict: only agentId, turnKey, tokens, tps.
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
  assert.equal(f.appended.length, 0);

  // Unknown agent.
  const unknown = serverFixture(t, { agent: null });
  await assert.rejects(() => unknown.handlers.get(unknown.contract.name)(validInput(), { paseo: unknown.paseo }), /Unknown agent/);
  // Wrong id returned by refresh.
  const mismatch = serverFixture(t, { agent: { id: OTHER, workspaceId: "w1" } });
  await assert.rejects(() => mismatch.handlers.get(mismatch.contract.name)(validInput(), { paseo: mismatch.paseo }), /Unknown agent/);
  // Workspace not visible.
  const hidden = serverFixture(t, { workspaces: [{ id: "w2" }] });
  await assert.rejects(() => hidden.handlers.get(hidden.contract.name)(validInput(), { paseo: hidden.paseo }), /Workspace is not visible/);
  // Archived / internal / background agents.
  const archived = serverFixture(t, { agent: { id: AGENT, workspaceId: "w1", archivedAt: iso(1) } });
  await assert.rejects(() => archived.handlers.get(archived.contract.name)(validInput(), { paseo: archived.paseo }), /not available/);
  const internalAgent = serverFixture(t, { agent: { id: AGENT, workspaceId: "w1", internal: true } });
  await assert.rejects(() => internalAgent.handlers.get(internalAgent.contract.name)(validInput(), { paseo: internalAgent.paseo }), /not available/);
  const backgroundAgent = serverFixture(t, { agent: { id: AGENT, workspaceId: "w1", background: true } });
  await assert.rejects(() => backgroundAgent.handlers.get(backgroundAgent.contract.name)(validInput(), { paseo: backgroundAgent.paseo }), /not available/);
  // Turn key does not match any assistant row.
  const noTurn = serverFixture(t, { page: { entries: [replyEntry(4000, "t1")], error: null } });
  await assert.rejects(() => noTurn.handlers.get(noTurn.contract.name)(validInput(), { paseo: noTurn.paseo }), /Unknown turn/);
  // A plugin row alone is not an assistant turn.
  const pluginOnly = serverFixture(t, { page: { entries: [pluginEntry(6000, String(BASE + 6000))], error: null } });
  await assert.rejects(() => pluginOnly.handlers.get(pluginOnly.contract.name)(validInput(), { paseo: pluginOnly.paseo }), /Unknown turn/);
});
