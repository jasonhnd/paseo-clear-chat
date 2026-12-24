const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Hermes-family usage is an in-memory session total that resets when the agent is rebuilt,
// so the client never differences it. A Hermes turn's reading comes only from the session
// ledger RPC; without a ledger reading, no turn of a Hermes agent shows anything, even when
// the cumulative total is present and changes between turns.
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

test("Hermes cumulative totals 1600 -> 3400 -> 5000 without a ledger reading show nothing", async t => {
  const agent = await fixture(t, { provider: "hermes-test" });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 1999) ?? null, null);

  await runTurn(agent, { turnId: "t2", startAt: 5000, replyAt: 5499, outputTokens: 3400, usage: { outputTokens: 3400 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 5499) ?? null, null);

  await runTurn(agent, { turnId: "t3", startAt: 7000, replyAt: 7999, outputTokens: 5000, usage: { outputTokens: 5000 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 7999) ?? null, null);
});

test("Hermes cumulative counter fallback: a smaller total without a ledger reading shows nothing", async t => {
  const agent = await fixture(t, { provider: "hermes-test" });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 3999, outputTokens: 5000, usage: { outputTokens: 5000 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 3999) ?? null, null);

  await runTurn(agent, { turnId: "t3", startAt: 5000, replyAt: 5999, outputTokens: 800, usage: { outputTokens: 800 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 5999) ?? null, null);

  await runTurn(agent, { turnId: "t4", startAt: 7000, replyAt: 7999, outputTokens: 1000, usage: { outputTokens: 1000 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 7999) ?? null, null);
});

test("Hermes without a baseline and not the agent's first turn shows nothing on every turn", async t => {
  const agent = await fixture(t, {
    provider: "hermes-test",
    recent: [entry("user_message", "Earlier", 50, "t0"), entry("assistant_message", one, 60, "t0"), entry("user_message", "Go", 100, "t0")],
  });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 5000, usage: { outputTokens: 5000 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 1999) ?? null, null);

  await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 3999, outputTokens: 5300, usage: { outputTokens: 5300 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 3999) ?? null, null);
});

test("Hermes tail-only history without a ledger reading shows nothing on every turn", async t => {
  const agent = await fixture(t, { provider: "hermes-test", history: "tail" });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 1999) ?? null, null);

  await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 3999, outputTokens: 1900, usage: { outputTokens: 1900 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 3999) ?? null, null);
});

test("per-turn providers (Claude, Codex, generic ACP) use the reported value unchanged", async t => {
  for (const provider of ["claude", "codex", "acp", "acp-custom"]) {
    await t.test(provider, async t2 => {
      const agent = await fixture(t2, { provider });
      await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 1600, usage: { outputTokens: 1600 } });
      assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 1999), { tokens: 1600, tokensPerSecond: 1600 });
      await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 3999, outputTokens: 3400, usage: { outputTokens: 3400 } });
      assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 3999), { tokens: 3400, tokensPerSecond: 3400 }, "a per-turn count must not be differenced");
    });
  }
});

test("real Hermes shape: cumulative 7324 -> 10909 without a ledger reading shows nothing", async t => {
  const agent = await fixture(t, { provider: "hermes-test" });
  await runTurn(agent, { turnId: "t1", startAt: 0, replyAt: 999, outputTokens: 7324, usage: { outputTokens: 7324 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 999) ?? null, null);
  await runTurn(agent, { turnId: "t2", startAt: 2000, replyAt: 168199, outputTokens: 10909, usage: { outputTokens: 10909 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 168199) ?? null, null);
});

test("refresh snapshot baseline: Hermes first turn after a reload without a ledger reading shows nothing", async t => {
  const agent = await fixture(t, {
    provider: "hermes-test",
    outputTokens: 1600,
    recent: [entry("user_message", "Earlier", 50, "t0"), entry("assistant_message", one, 60, "t0"), entry("user_message", "Go", 100, "t1")],
  });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 1900, usage: { outputTokens: 1900 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 1999) ?? null, null);
});

test("refresh snapshot baseline: a lower later total without a ledger reading shows nothing", async t => {
  const agent = await fixture(t, {
    provider: "hermes-test",
    outputTokens: 5000,
    recent: [entry("user_message", "Earlier", 50, "t0"), entry("assistant_message", one, 60, "t0"), entry("user_message", "Go", 100, "t1")],
  });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 800, usage: { outputTokens: 800 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 1999) ?? null, null);
  await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 3999, outputTokens: 1000, usage: { outputTokens: 1000 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 3999) ?? null, null);
});

test("a turn already running at the refresh without a ledger reading shows nothing on every turn", async t => {
  const agent = await fixture(t, {
    provider: "hermes-test",
    outputTokens: 5000,
    activeTurn: "t1",
    recent: [entry("user_message", "Go", 100, "t1")],
  });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 1999, outputTokens: 5300, usage: { outputTokens: 5300 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 1999) ?? null, null);
  await runTurn(agent, { turnId: "t2", startAt: 3000, replyAt: 3999, outputTokens: 5600, usage: { outputTokens: 5600 } });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 3999) ?? null, null);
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
