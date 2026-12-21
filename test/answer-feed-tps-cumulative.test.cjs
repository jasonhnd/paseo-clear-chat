const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Cumulative usage providers (Hermes): `turn_completed.usage.outputTokens` and
// `lastUsage.outputTokens` are the ACP session's running total, so a turn's count is the
// difference from the previous turn's total. A lower total means the session was rebuilt:
// the baseline resets and that turn shows nothing. With no baseline a turn is shown only
// when the full timeline proves it is the agent's first completed turn.
// Per-turn providers (Claude, Codex, ...) keep using the reported value unchanged.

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

async function fixture(t, opts = {}) {
  const h = createToolHarness("web", {
    presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true, answerDrafts: {} } }) },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const feed = h.load("client/answer-feed.ts");
  const contexts = h.load("client/answer-context.ts");
  const state = {
    provider: opts.provider ?? "mock",
    outputTokens: opts.outputTokens ?? null,
    activeTurn: opts.activeTurn ?? null,
    recent: opts.recent ?? [entry("user_message", "Go", 100, "t0")],
    subscribeCount: 0,
  };
  const subscribers = [];
  const handle = {
    async refresh() {
      return {
        agent: {
          id: "a",
          provider: state.provider,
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
  const watched = feed.startAnswerFeed({
    serverId: "srv", agentId: "a", client: { agents: { ref: () => handle } },
    history: opts.history ?? "full",
  });
  t.after(() => watched.stop());
  await watched.ready;
  await settle();
  const emit = (event, atMs) => {
    for (const handler of [...subscribers]) {
      handler({ agentId: "a", event, ...(atMs === undefined ? {} : { timestamp: iso(atMs) }) });
    }
  };
  return { h, feed, contexts, state, watched, emit };
}

async function runTurn(agent, opts) {
  const { turnId, startAt, replyAt, outputTokens, usage } = opts;
  if (outputTokens !== undefined) agent.state.outputTokens = outputTokens;
  agent.state.activeTurn = turnId;
  agent.emit({ type: "turn_started", provider: agent.state.provider, turnId }, startAt);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, replyAt, turnId)];
  agent.emit({ type: "turn_completed", provider: agent.state.provider, turnId, ...(usage ? { usage } : {}) }, replyAt + 1);
  await settle();
}

test("Hermes cumulative totals 1600 -> 3400 -> 5000 yield turns of 1600, 1800 and 1600", async t => {
  const agent = await fixture(t, { provider: "hermes-test" });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  // 1600 tokens over 1000 ms -> 1600 tokens/s.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 1999).tps, { tokens: 1600, tokensPerSecond: 1600 });

  await runTurn(agent, { turnId: "t2", startAt: 5000, replyAt: 5499, outputTokens: 3400, usage: { outputTokens: 3400 } });
  // 3400 - 1600 = 1800 tokens over 500 ms -> 3600 tokens/s.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 5499).tps, { tokens: 1800, tokensPerSecond: 3600 });

  await runTurn(agent, { turnId: "t3", startAt: 7000, replyAt: 7999, outputTokens: 5000, usage: { outputTokens: 5000 } });
  // 5000 - 3400 = 1600 tokens over 1000 ms -> 1600 tokens/s.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 7999).tps, { tokens: 1600, tokensPerSecond: 1600 });
});

test("cumulative counter fallback: a smaller total is a rebuilt session, shows nothing, resets baseline", async t => {
  const agent = await fixture(t, { provider: "hermes-test" });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 3999, outputTokens: 5000, usage: { outputTokens: 5000 } });
  // 5000 - 1600 = 3400 tokens over 1000 ms.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 3999).tps, { tokens: 3400, tokensPerSecond: 3400 });

  await runTurn(agent, { turnId: "t3", startAt: 5000, replyAt: 5999, outputTokens: 800, usage: { outputTokens: 800 } });
  assert.equal(agent.contexts.getCardContext("a", BASE + 5999).tps ?? null, null, "a lower total is a rebuilt session, not a turn reading");

  await runTurn(agent, { turnId: "t4", startAt: 7000, replyAt: 7999, outputTokens: 1000, usage: { outputTokens: 1000 } });
  // 1000 - 800 = 200 tokens over 1000 ms.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 7999).tps, { tokens: 200, tokensPerSecond: 200 });
});

test("no baseline and not the agent's first turn: shows nothing, then differences the next turn", async t => {
  const agent = await fixture(t, {
    provider: "hermes-test",
    recent: [entry("user_message", "Earlier", 50, "t0"), entry("assistant_message", one, 60, "t0"), entry("user_message", "Go", 100, "t0")],
  });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 5000, usage: { outputTokens: 5000 } });
  assert.equal(agent.contexts.getCardContext("a", BASE + 1999).tps ?? null, null, "an earlier reply means the total is not this turn's count");

  await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 3999, outputTokens: 5300, usage: { outputTokens: 5300 } });
  // Baseline moved to 5000 when t1 ended; 5300 - 5000 = 300 tokens over 1000 ms.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 3999).tps, { tokens: 300, tokensPerSecond: 300 });
});

test("tail-only history cannot prove a first turn: no baseline reads as no reading", async t => {
  const agent = await fixture(t, { provider: "hermes-test", history: "tail" });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  assert.equal(agent.contexts.getCardContext("a", BASE + 1999).tps ?? null, null, "a partial page cannot claim the first turn");

  await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 3999, outputTokens: 1900, usage: { outputTokens: 1900 } });
  // 1900 - 1600 = 300 tokens over 1000 ms.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 3999).tps, { tokens: 300, tokensPerSecond: 300 });
});

test("per-turn providers (Claude, Codex, generic ACP) use the reported value unchanged", async t => {
  for (const provider of ["claude", "codex", "acp", "acp-custom"]) {
    await t.test(provider, async t2 => {
      const agent = await fixture(t2, { provider });
      await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 1600, usage: { outputTokens: 1600 } });
      assert.deepEqual(agent.contexts.getCardContext("a", BASE + 1999).tps, { tokens: 1600, tokensPerSecond: 1600 });
      await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 3999, outputTokens: 3400, usage: { outputTokens: 3400 } });
      assert.deepEqual(agent.contexts.getCardContext("a", BASE + 3999).tps, { tokens: 3400, tokensPerSecond: 3400 }, "a per-turn count must not be differenced");
    });
  }
});

test("real Hermes shape: cumulative 7324 -> 10909 over 166.2 s yields 3,585 tokens, ~22 tokens/s", async t => {
  const agent = await fixture(t, { provider: "hermes-test" });
  await runTurn(agent, { turnId: "t1", startAt: 0, replyAt: 999, outputTokens: 7324, usage: { outputTokens: 7324 } });
  // Earlier turns accumulated 7,324 tokens; this turn's cumulative total is 10,909.
  await runTurn(agent, { turnId: "t2", startAt: 2000, replyAt: 168199, outputTokens: 10909, usage: { outputTokens: 10909 } });
  // 10,909 - 7,324 = 3,585 tokens over 166.2 s -> 3,585 / 166.2 ~= 21.6 -> 22 tokens/s.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 168199).tps, { tokens: 3585, tokensPerSecond: 22 });
});

test("refresh snapshot baseline: Hermes first turn after a reload differs against lastUsage", async t => {
  const agent = await fixture(t, {
    provider: "hermes-test",
    outputTokens: 1600,
    recent: [entry("user_message", "Earlier", 50, "t0"), entry("assistant_message", one, 60, "t0"), entry("user_message", "Go", 100, "t1")],
  });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 1900, usage: { outputTokens: 1900 } });
  // The reload snapshot's 1600 is the baseline; 1900 - 1600 = 300 tokens over 1000 ms.
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 1999).tps, { tokens: 300, tokensPerSecond: 300 });
});

test("refresh snapshot baseline: a lower later total shows nothing and resets the baseline", async t => {
  const agent = await fixture(t, {
    provider: "hermes-test",
    outputTokens: 5000,
    recent: [entry("user_message", "Earlier", 50, "t0"), entry("assistant_message", one, 60, "t0"), entry("user_message", "Go", 100, "t1")],
  });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 800, usage: { outputTokens: 800 } });
  assert.equal(agent.contexts.getCardContext("a", BASE + 1999).tps ?? null, null, "a lower total than the snapshot is a rebuilt session");
  await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 3999, outputTokens: 1000, usage: { outputTokens: 1000 } });
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 3999).tps, { tokens: 200, tokensPerSecond: 200 });
});

test("a turn already running at the refresh gives no reading, even as a proven first turn", async t => {
  const agent = await fixture(t, {
    provider: "hermes-test",
    outputTokens: 5000,
    activeTurn: "t1",
    recent: [entry("user_message", "Go", 100, "t1")],
  });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 5300, usage: { outputTokens: 5300 } });
  assert.equal(agent.contexts.getCardContext("a", BASE + 1999).tps ?? null, null,
    "the snapshot was taken while this turn was running, so it is not a baseline");
  await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 3999, outputTokens: 5600, usage: { outputTokens: 5600 } });
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 3999).tps, { tokens: 300, tokensPerSecond: 300 });
});

test("reportsCumulativeUsage matches Hermes provider ids only", t => {
  const h = createToolHarness("web", {});
  t.after(() => { h.unmount(); h.dispose(); });
  const tps = h.load("client/turn-tps.ts");
  for (const id of ["hermes", "hermes-custom", "HERMES-CUSTOM"]) {
    assert.equal(tps.reportsCumulativeUsage(id), true, `${id} reports cumulative usage`);
  }
  for (const id of ["acp", "acp-agent", "acp:custom", "copilot", "cursor", "claude", "codex", "mock", "opencode", "gemini", "", null, undefined]) {
    assert.equal(tps.reportsCumulativeUsage(id), false, `${String(id)} reports per-turn usage`);
  }
});
