const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Reloading the page empties the in-memory card contexts, and the conversation timeline
// carries no token or speed row. The reading is saved in the browser's own storage keyed by
// the reply instant, so a fresh page scan attaches it again to the answer card, the
// "This turn" panel and the copy summary. Nothing is written to the conversation.
// The chat footer shows the newest reading as one small, grey button that opens the turn panel.

const one = "1) Pick?\nA One\nB Two\n\nReply: A";
const BASE = Date.parse("2026-12-20T12:00:00.000Z");
const iso = ms => new Date(BASE + ms).toISOString();
const STORAGE_KEY = "paseo/clear-chat/turn-tps/v2";
const LEGACY_STORAGE_KEY = "paseo/clear-chat/turn-tps/v1";
const GAP_STORAGE_KEY = "paseo/clear-chat/turn-tps-missing/v1";
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];

async function settle() {
  for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve));
}

function memoryStorage() {
  const entries = new Map();
  return {
    entries,
    getItem(key) { return entries.has(key) ? entries.get(key) : null; },
    setItem(key, value) { entries.set(key, String(value)); },
    removeItem(key) { entries.delete(key); },
  };
}

function entry(type, payload, atMs, turnId) {
  return {
    provider: "mock",
    item: { type, ...payload },
    ...(turnId ? { turnId } : {}),
    timestamp: iso(atMs),
    seqStart: atMs,
    seqEnd: atMs,
    sourceSeqRanges: [{ startSeq: atMs, endSeq: atMs }],
    collapsed: [],
  };
}

const user = (text, atMs, turnId) => entry("user_message", { text }, atMs, turnId);
const readCall = (atMs, turnId) => entry("tool_call", { detail: { type: "read", filePath: "src/a.ts" } }, atMs, turnId);
const reply = (atMs, turnId) => entry("assistant_message", { text: one }, atMs, turnId);

async function fixture(t, options = {}) {
  const agentId = options.agentId ?? "a";
  const h = createToolHarness("web", {
    globals: options.globals,
    presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true, answerDrafts: {} } }) },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const feed = h.load("client/answer-feed.ts");
  const contexts = h.load("client/answer-context.ts");
  const state = {
    provider: options.provider ?? "mock",
    status: options.status ?? "idle",
    nextTurnPending: options.nextTurnPending ?? false,
    outputTokens: options.outputTokens ?? null,
    activeTurn: options.activeTurn ?? null,
    recent: options.recent ?? [user("Go", 100, "t0")],
    subscribeCount: 0,
    hold: options.initialHold ?? null,
    readHold: options.initialReadHold ?? null,
  };
  const subscribers = [];
  const handle = {
    async refresh() {
      const snapshot = {
        agent: {
          id: agentId,
          provider: state.provider,
          status: state.status,
          ...(state.nextTurnPending ? { nextTurnPending: true } : {}),
          activeTurn: state.activeTurn
            ? { turnId: state.activeTurn, startedAt: "startedAt" in options ? options.startedAt : iso(0) }
            : null,
          ...(state.outputTokens === null ? {} : { lastUsage: { outputTokens: state.outputTokens } }),
        },
      };
      if (state.hold) {
        const held = state.hold;
        state.hold = null;
        await held;
      }
      return snapshot;
    },
    timeline: {
      async refetch() {
        const entries = state.recent;
        if (state.readHold) {
          const held = state.readHold;
          state.readHold = null;
          await held;
        }
        return {
          requestId: "r", agentId, agent: null, direction: "tail", projection: "projected",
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
  const client = { agents: { ref: () => handle } };
  const watched = feed.startAnswerFeed({
    serverId: "srv", agentId, client,
    history: options.history ?? "full",
    ...(options.rpc ? { rpc: options.rpc } : {}),
  });
  t.after(() => watched.stop());
  let second = null;
  if (options.secondFeed) {
    second = feed.startAnswerFeed({
      serverId: "srv", agentId, client,
      history: options.secondFeed,
      ...(options.rpc ? { rpc: options.rpc } : {}),
    });
    t.after(() => second.stop());
  }
  if (!options.holdReady) {
    await watched.ready;
    if (second) await second.ready;
    await settle();
  }
  const extraFeeds = [];
  t.after(() => { for (const extra of extraFeeds) extra.stop(); });
  const startAnother = (history = "tail", rpc = options.rpc) => {
    const extra = feed.startAnswerFeed({
      serverId: "srv", agentId, client, history,
      ...(rpc ? { rpc } : {}),
    });
    extraFeeds.push(extra);
    return extra;
  };
  const emit = (event, atMs) => {
    for (const handler of [...subscribers]) {
      handler({ agentId, event, ...(atMs === undefined ? {} : { timestamp: iso(atMs) }) });
    }
  };
  return { h, feed, contexts, state, watched, emit, agentId, startAnother };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function runTurn(agent, opts) {
  const { turnId, startAt, replyAt, outputTokens, usage } = opts;
  if (outputTokens !== undefined) agent.state.outputTokens = outputTokens;
  agent.state.activeTurn = turnId;
  agent.emit({ type: "turn_started", provider: agent.state.provider, turnId }, startAt);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, reply(replyAt, turnId)];
  agent.emit({ type: "turn_completed", provider: agent.state.provider, turnId, ...(usage ? { usage } : {}) }, replyAt + 1);
  await settle();
}

test("a reload restores the saved reading on the card, the panel and the copy summary", async t => {
  const storage = memoryStorage();
  storage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({
    version: 1,
    readings: [{ agentId: "a", at: BASE + 9999, tokens: 999, tokensPerSecond: 99 }],
  }));
  const recent = [user("Go", 100, "t0"), readCall(500, "t1")];
  const agent = await fixture(t, { globals: { localStorage: storage }, recent });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 9999) ?? null, null, "a v1 reading is never restored");
  assert.equal(storage.getItem(LEGACY_STORAGE_KEY), null, "the old v1 key is deleted on load");
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2000, outputTokens: 100 });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 2000) ?? null, null, "the first turn has no baseline");
  await runTurn(agent, { turnId: "t2", startAt: 5000, replyAt: 6000, outputTokens: 1300 });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 6000), { tokens: 1200, tokensPerSecond: 1199 });

  const saved = JSON.parse(storage.getItem(STORAGE_KEY));
  assert.equal(saved.version, 2);
  assert.equal(saved.readings.length, 1, "only the turn with a reading is saved");
  assert.equal(saved.readings[0].at, BASE + 6000);

  // A fresh page: new module instances, same storage, and a timeline scan that carries no tps.
  const reloaded = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t0"), readCall(500, "t1"), reply(2000, "t1"), reply(6000, "t2")],
  });
  assert.equal(reloaded.state.recent.some(row => row.item.type === "plugin"), false, "the refresh writes no timeline row");
  assert.equal(reloaded.contexts.getTurnTps("a", BASE + 2000) ?? null, null, "a turn without a reading stays clean");
  assert.deepEqual(reloaded.contexts.getTurnTps("a", BASE + 6000), { tokens: 1200, tokensPerSecond: 1199 },
    "the saved reading is attached again by the rebuilt context scan");
  assert.deepEqual(reloaded.contexts.latestTurnTps("a"), { at: BASE + 6000, tokens: 1200, tokensPerSecond: 1199 });
  assert.equal(reloaded.contexts.latestTurnTps("a"), reloaded.contexts.latestTurnTps("a"),
    "the latest-reading snapshot keeps its identity while the reading is unchanged");

  const session = reloaded.h.load("client/option-session.ts");
  session.publishAssistantReply("a", { at: BASE + 6000, text: one });
  const OptionCard = reloaded.h.load("client/components/option-card.tsx").OptionCard;
  const drawAt = () => reloaded.h.draw({ type: OptionCard, props: { agentId: "a", at: BASE + 6000, tokens: reloaded.h.tokens } });
  const line = "1,200 tokens this turn · ~1199 tokens/s";
  let tree = drawAt();
  assert.equal(reloaded.h.text(byId(reloaded.h, tree, "option-context-tps")), line);
  byId(reloaded.h, tree, "option-context-turn").props.onPress();
  tree = drawAt();
  assert.equal(reloaded.h.text(byId(reloaded.h, tree, "option-turn-tps")), line);
  byId(reloaded.h, tree, "option-turn-copy").props.onPress();
  await settle();
  assert.ok(reloaded.h.copies[0].split("\n").includes(line), "copy summary lacks the restored reading");
});

test("readings loaded from storage are trimmed to the per-agent and total caps", async t => {
  const storage = memoryStorage();
  storage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({
    version: 1,
    readings: [{ agentId: "a", at: BASE + 77777, tokens: 888, tokensPerSecond: 88 }],
  }));
  const readings = [];
  for (let i = 1; i <= 60; i += 1) {
    readings.push({ agentId: "a", at: BASE + i * 1000, tokens: 100 + i, tokensPerSecond: 10 + i });
  }
  for (let i = 0; i < 460; i += 1) {
    readings.push({ agentId: `b${i}`, at: BASE + 100000 + i, tokens: 5, tokensPerSecond: 1 });
  }
  storage.setItem(STORAGE_KEY, JSON.stringify({ version: 2, readings }));
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t0"), reply(20000, "t1"), reply(21000, "t2"), reply(60000, "t3"), reply(90000, "t4")],
  });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 77777) ?? null, null, "a v1 reading is never restored");
  assert.equal(storage.getItem(LEGACY_STORAGE_KEY), null, "the old v1 key is deleted on load");
  // Per-agent cap: 60 -> 50 (oldest 10 dropped), then total cap 510 -> 500 (next 10 oldest dropped).
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 60000), { tokens: 160, tokensPerSecond: 70 });
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 21000), { tokens: 121, tokensPerSecond: 31 });
  assert.equal(agent.contexts.getTurnTps("a", BASE + 20000) ?? null, null,
    "readings beyond the caps are dropped on load, not only on write");
  agent.contexts.attachTurnTps("a", BASE + 90000, { tokens: 7, tokensPerSecond: 3 });
  const saved = JSON.parse(storage.getItem(STORAGE_KEY));
  assert.equal(saved.readings.length, 500, "a write after an over-cap load stays within the total cap");
  assert.ok(!saved.readings.some(reading => reading.at === BASE + 21000), "the oldest kept reading is trimmed first");
  assert.ok(saved.readings.some(reading => reading.at === BASE + 90000), "the new reading is saved");
});

test("a machine-envelope turn with no context block still shows its reading on the card, panel, copy and pill", async t => {
  const agent = await fixture(t, {
    recent: [user("【通知】请继续", 100, "t0")],
  });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2000, outputTokens: 1600, usage: { outputTokens: 1600 } });
  const at = BASE + 2000;
  assert.equal(agent.contexts.getCardContext("a", at), null, "a machine envelope opens no context block");
  assert.deepEqual(agent.contexts.getTurnTps("a", at), { tokens: 1600, tokensPerSecond: 1598 },
    "the reading is indexed by reply instant even without a context block");
  const line = "1,600 tokens this turn · ~1598 tokens/s";
  const Card = agent.h.load("client/components/option-card.tsx").OptionCard;
  const props = { agentId: "a", at, tokens: agent.h.tokens };
  let tree = agent.h.draw({ type: Card, props });
  assert.equal(byId(agent.h, tree, "option-context"), undefined, "no asked/turn context block appears");
  assert.equal(agent.h.text(byId(agent.h, tree, "option-context-tps")), line, "the card shows its reading");
  const turnLine = byId(agent.h, tree, "option-context-turn");
  assert.ok(turnLine, "a tps-only turn line opens the panel");
  turnLine.props.onPress();
  tree = agent.h.draw({ type: Card, props });
  assert.equal(agent.h.text(byId(agent.h, tree, "option-turn-tps")), line, "the panel shows the same reading");
  byId(agent.h, tree, "option-turn-copy").props.onPress();
  await settle();
  assert.ok(agent.h.copies[0].split("\n").includes(line), "the copy summary carries the same reading");

  const Pill = agent.h.load("client/components/turn-tps-pill.tsx").TurnTpsPill;
  const pillTree = agent.h.draw({
    type: Pill,
    props: {
      workspaceId: "w1", agentId: "a", openScreen: () => {}, openPopover: () => {},
      theme: { colors: { foregroundMuted: "#8a8a8a", foreground: "#111111" }, fontSize: { sm: 12, base: 14 } },
      host: { id: "h", label: "Host" }, layout: { compact: false, platform: "web" },
    },
  });
  assert.equal(agent.h.text(byId(agent.h, pillTree, "turn-tps-pill-line")), "Last turn 1,600 tokens · ~1598 tokens/s");
});

test("a corrupt saved snapshot is ignored without breaking the page scan", async t => {
  for (const raw of ["not json", JSON.stringify({ readings: [{ agentId: "a", at: BASE + 20, tokens: -1, tokensPerSecond: 5 }] })]) {
    const storage = memoryStorage();
    storage.setItem(STORAGE_KEY, raw);
    const agent = await fixture(t, {
      globals: { localStorage: storage },
      recent: [user("Go", 100, "t0"), readCall(500, "t1"), reply(2000, "t2")],
    });
    assert.equal(agent.contexts.getTurnTps("a", BASE + 2000) ?? null, null);
    assert.equal(agent.contexts.latestTurnTps("a"), null);
  }
});

const pillCopy = {
  en: "Last turn 1,600 tokens · ~425 tokens/s",
  "zh-CN": "上一轮 1,600 token · 约 425 token/秒",
  ja: "前のターン 1,600 token · 約 425 token/秒",
};

test("the composer pill item draws the last-turn reading small, grey and as a button in all three languages", t => {
  for (const locale of ["en", "zh-CN", "ja"]) {
    const h = createToolHarness("web", { locale, agents: { a: { status: "idle" } } });
    t.after(() => { h.unmount(); h.dispose(); });
    const contexts = h.load("client/answer-context.ts");
    const Pill = h.load("client/components/turn-tps-pill.tsx").TurnTpsPill;
    const props = {
      workspaceId: "w1",
      agentId: "a",
      openScreen: () => {},
      openPopover: () => {},
      theme: { colors: { foregroundMuted: "#8a8a8a", foreground: "#111111" }, fontSize: { sm: 12, base: 14 } },
      host: { id: "h", label: "Host" },
      layout: { compact: false, platform: "web" },
    };
    // A plain conversation: a reply context with no answer card or option session at all.
    assert.equal(h.draw({ type: Pill, props }), null, `${locale}: no reading means no line`);
    contexts.publishCardContexts("a", contexts.buildCardContexts([
      { at: 1, type: "user_message", text: "Ship it" },
      { at: 20, type: "assistant_message", text: "Done." },
    ]));
    contexts.attachTurnTps("a", 20, { tokens: 1600, tokensPerSecond: 425 });
    const tree = h.draw({ type: Pill, props });
    const line = byId(h, tree, "turn-tps-pill-line");
    assert.ok(line, `${locale}: the pill line is missing`);
    assert.equal(h.text(line), pillCopy[locale]);
    assert.equal(line.props.style.color, "#8a8a8a", `${locale}: the line is not muted`);
    assert.ok(line.props.style.fontSize <= 12, `${locale}: the line is not small`);
    assert.equal(byId(h, tree, "turn-tps-pill").props.accessibilityRole, "button",
      `${locale}: the line is not a button`);
    assert.equal(typeof byId(h, tree, "turn-tps-pill").props.onPress, "function",
      `${locale}: the line has no press action`);
    // The newest reading wins, and an older reply does not displace it.
    contexts.publishCardContexts("a", contexts.buildCardContexts([
      { at: 1, type: "user_message", text: "Ship it" },
      { at: 20, type: "assistant_message", text: "Done." },
      { at: 40, type: "assistant_message", text: "Done." },
    ]));
    contexts.attachTurnTps("a", 40, { tokens: 700, tokensPerSecond: 10 });
    contexts.attachTurnTps("a", 20, { tokens: 1600, tokensPerSecond: 425 });
    assert.equal(contexts.latestTurnTps("a").at, 40);
    assert.match(h.text(h.draw({ type: Pill, props })), /700/);
  }
});

test("contribute registers one composer pill item and removes it on stop", async t => {
  const h = createToolHarness("web", { locale: "en" });
  t.after(() => { h.unmount(); h.dispose(); });
  const contribute = h.load("index.client.tsx").default;
  const items = [];
  let cleaned = 0;
  const client = {
    i18n: h.translations.runtime,
    addSettingsScreen() { return () => {}; },
    addComposerPillItem(contribution) { items.push(contribution); return () => { cleaned += 1; }; },
    rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }),
    paseo: { agents: { ref: () => ({ refresh: async () => null }), list: async () => ({ entries: [] }) } },
  };
  const stop = contribute(client);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, "turn-tps");
  assert.equal(h.translations.runtime.resolve(items[0].title), "Last turn speed");
  assert.equal(typeof items[0].Component, "function");
  assert.equal(items[0].Component.name, "TurnTpsPillWithFeed", "the item mounts the pill with the shared feed");
  await stop();
  assert.equal(cleaned, 1, "the pill item contribution is cleaned up with the plugin");
});

test("a visible agent's composer pill item retains one shared tail feed and releases it on unmount", async t => {
  const h = createToolHarness("web", { locale: "en" });
  t.after(() => { h.unmount(); h.dispose(); });
  const contribute = h.load("index.client.tsx").default;
  const calls = { refresh: 0, refetch: 0, subscribe: 0, stopped: 0 };
  const handle = {
    async refresh() {
      calls.refresh += 1;
      return { agent: { id: "a", activeTurn: null } };
    },
    timeline: {
      async refetch() {
        calls.refetch += 1;
        return {
          requestId: "r", agentId: "a", agent: null, direction: "tail", projection: "projected",
          epoch: "e1", reset: false, staleCursor: false, gap: false,
          window: { minSeq: 0, maxSeq: 10, nextSeq: 11 }, startCursor: null, endCursor: { epoch: "e1", seq: 10 },
          hasOlder: false, hasNewer: false, error: null, entries: [],
        };
      },
      subscribe() {
        calls.subscribe += 1;
        const stop = () => { calls.stopped += 1; };
        return Object.assign(stop, { ready: Promise.resolve(), async release() { stop(); } });
      },
    },
  };
  const items = [];
  const client = {
    i18n: h.translations.runtime,
    addSettingsScreen() { return () => {}; },
    addComposerPillItem(contribution) { items.push(contribution); return () => {}; },
    rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } }),
    paseo: { agents: { ref: () => handle, list: async () => ({ entries: [{ agent: { id: "a", workspaceId: "w1" } }] }) } },
  };
  const stop = contribute(client);
  t.after(() => { void stop(); });
  assert.equal(items.length, 1);
  const Pill = items[0].Component;
  const props = {
    agentId: "a", workspaceId: "w1", openScreen: () => {}, openPopover: () => {},
    theme: { colors: { foregroundMuted: "#8a8a8a" } }, host: { id: "h", label: "Host" },
    layout: { compact: false, platform: "web" },
  };
  // Two visible surfaces for the same agent share the one ref-counted tail feed, even though
  // no answer card exists; the feed reads the tail page so a completed turn can publish.
  h.draw([{ type: Pill, props: { ...props, key: "one" } }, { type: Pill, props: { ...props, key: "two" } }]);
  await settle();
  assert.equal(calls.subscribe, 1, "the visible agent gets exactly one timeline subscription");
  assert.ok(calls.refetch >= 1, "the shared feed reads the tail page");
  assert.equal(calls.refresh >= 1, true, "the shared feed refreshes its agent snapshot");
  h.unmount();
  await settle();
  assert.equal(calls.stopped, 1, "the shared feed stops when the last surface leaves");
});

// The composer's last-turn line reads the newest saved reading. When the newest turn ends
// without a reading (failed, canceled, completed with no usable numbers, or a Hermes ledger
// miss), that line must hide instead of showing an earlier turn's numbers. The earlier
// reading stays available to the answer card, the per-reply line and the turn panel.

async function endWithoutReading(agent, opts) {
  const { turnId, startAt, endAt, type } = opts;
  agent.emit({ type: "turn_started", provider: agent.state.provider, turnId }, startAt);
  agent.emit({ type, provider: agent.state.provider, turnId }, endAt);
  await settle();
}

test("a failed turn hides the previous reading above the composer as soon as it ends", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2999, tokens: 1600, tokensPerSecond: 800 });

  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 4000);
  agent.emit({ type: "turn_failed", provider: "mock", turnId: "t2" }, 5000);
  assert.equal(agent.contexts.latestTurnTps("a"), null, "the line hides at the failure event");
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2999), { tokens: 1600, tokensPerSecond: 800 },
    "the earlier reading stays on the card and panel surfaces");
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null);

  const Pill = agent.h.load("client/components/turn-tps-pill.tsx").TurnTpsPill;
  const pillProps = {
    workspaceId: "w1", agentId: "a", openScreen: () => {}, openPopover: () => {},
    theme: { colors: { foregroundMuted: "#8a8a8a", foreground: "#111111" }, fontSize: { sm: 12, base: 14 } },
    host: { id: "h", label: "Host" }, layout: { compact: false, platform: "web" },
  };
  assert.equal(agent.h.draw({ type: Pill, props: pillProps }), null, "the composer line is not drawn");

  await runTurn(agent, { turnId: "t3", startAt: 8000, replyAt: 9000, outputTokens: 1001, usage: { outputTokens: 1001 } });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 9000, tokens: 1001, tokensPerSecond: 1000 });
  assert.ok(agent.h.draw({ type: Pill, props: pillProps }), "the line comes back with the next reading");
});

test("a canceled turn hides the previous reading above the composer as soon as it ends", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  assert.equal(agent.contexts.latestTurnTps("a").tokens, 1600);
  await endWithoutReading(agent, { turnId: "t2", startAt: 4000, endAt: 5000, type: "turn_canceled" });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2999), { tokens: 1600, tokensPerSecond: 800 });
});

test("a completed turn with no usable tokens hides the previous reading only after its read settles", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  assert.equal(agent.contexts.latestTurnTps("a").tokens, 1600);

  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 4000);
  agent.state.activeTurn = null;
  agent.state.outputTokens = null;
  agent.state.recent = [...agent.state.recent, reply(6000, "t2")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t2" }, 7000);
  assert.equal(agent.contexts.latestTurnTps("a").tokens, 1600, "the line does not flicker before the post-end read");
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null, "completed without a reading hides the old line");
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2999), { tokens: 1600, tokensPerSecond: 800 });
});

test("a Hermes turn whose ledger has no number hides the previous reading only after the RPC answers", async t => {
  const held = deferred();
  let waiting = false;
  const rpc = async (_contract, input) => {
    if (input.waitTurnId === "t1") return { turns: [{ turnId: "t1", tokens: 1600, durationMs: 2000 }] };
    if (input.waitTurnId === "t2") { waiting = true; return held.promise; }
    return { turns: [] };
  };
  const agent = await fixture(t, { provider: "hermes-test", rpc });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2999, tokens: 1600, tokensPerSecond: 800 });

  await runTurn(agent, { turnId: "t2", startAt: 5000, replyAt: 5999, outputTokens: 1900, usage: { outputTokens: 1900 } });
  assert.equal(waiting, true, "the ledger RPC for t2 was requested");
  assert.equal(agent.contexts.latestTurnTps("a").tokens, 1600, "the line waits for the ledger answer without flashing");

  held.resolve({ turns: [] });
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null, "the ledger answered without a number for t2");
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2999), { tokens: 1600, tokensPerSecond: 800 });
});

test("a failed Hermes ledger RPC hides the previous reading after it rejects", async t => {
  const rpc = async (_contract, input) => {
    if (input.waitTurnId === "t1") return { turns: [{ turnId: "t1", tokens: 1600, durationMs: 2000 }] };
    if (input.waitTurnId === "t2") throw new Error("ledger unavailable");
    return { turns: [] };
  };
  const agent = await fixture(t, { provider: "hermes-test", rpc });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  assert.equal(agent.contexts.latestTurnTps("a").tokens, 1600);
  await runTurn(agent, { turnId: "t2", startAt: 5000, replyAt: 5999, outputTokens: 1900, usage: { outputTokens: 1900 } });
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null);
});

test("a late ledger reading for the marked turn withdraws the marker; an earlier turn's reading does not", async t => {
  let extra = [];
  const rpc = async (_contract, input) => {
    if (input.waitTurnId === "t1") return { turns: [{ turnId: "t1", tokens: 1600, durationMs: 2000 }] };
    if (input.waitTurnId === "t2") return { turns: [] };
    return { turns: extra };
  };
  const agent = await fixture(t, { provider: "hermes-test", rpc });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  await runTurn(agent, { turnId: "t2", startAt: 5000, replyAt: 5999, outputTokens: 1900, usage: { outputTokens: 1900 } });
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null, "t2 has no ledger number");

  // An earlier turn's reading arriving later does not withdraw t2's marker.
  extra = [{ turnId: "t1", tokens: 1700, durationMs: 1700 }];
  agent.emit({ type: "replacement" });
  await new Promise(resolve => setTimeout(resolve, 20));
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2999), { tokens: 1700, tokensPerSecond: 1000 });
  assert.equal(agent.contexts.latestTurnTps("a"), null, "an earlier turn's late reading leaves the marker");

  // The ledger later writes t2: its own reading shows and the marker is withdrawn.
  extra = [{ turnId: "t1", tokens: 1700, durationMs: 1700 }, { turnId: "t2", tokens: 1900, durationMs: 1900 }];
  agent.emit({ type: "replacement" });
  await new Promise(resolve => setTimeout(resolve, 20));
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 5999), { tokens: 1900, tokensPerSecond: 1000 });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 5999, tokens: 1900, tokensPerSecond: 1000 });
});

test("a turn without a reading stays hidden after a reload with the same storage and the next reading shows", async t => {
  const storage = memoryStorage();
  const agent = await fixture(t, { globals: { localStorage: storage } });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 4000);
  agent.emit({ type: "turn_failed", provider: "mock", turnId: "t2" }, 5000);
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  const saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.equal(saved.gaps.length, 1);
  assert.equal(saved.gaps[0].agentId, "a");
  assert.equal(saved.gaps[0].turnId, "t2");
  assert.equal(saved.gaps[0].endedAt, BASE + 5000);

  const reloaded = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t0"), reply(2999, "t1")],
  });
  assert.equal(reloaded.contexts.latestTurnTps("a"), null, "the marker survives a reload");
  assert.deepEqual(reloaded.contexts.getTurnTps("a", BASE + 2999), { tokens: 1600, tokensPerSecond: 800 });

  await runTurn(reloaded, { turnId: "t3", startAt: 8000, replyAt: 9000, outputTokens: 1001, usage: { outputTokens: 1001 } });
  assert.deepEqual(reloaded.contexts.latestTurnTps("a"), { at: BASE + 9000, tokens: 1001, tokensPerSecond: 1000 });
});

test("switching conversations keeps each conversation's own hidden reading", async t => {
  const storage = memoryStorage();
  const a = await fixture(t, { globals: { localStorage: storage } });
  await runTurn(a, { turnId: "t1", startAt: 1000, replyAt: 2999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  await endWithoutReading(a, { turnId: "t2", startAt: 4000, endAt: 5000, type: "turn_canceled" });
  assert.equal(a.contexts.latestTurnTps("a"), null);

  const b = await fixture(t, { globals: { localStorage: storage }, agentId: "b" });
  await runTurn(b, { turnId: "b1", startAt: 1000, replyAt: 2999, outputTokens: 700, usage: { outputTokens: 700 } });
  assert.deepEqual(b.contexts.latestTurnTps("b"), { at: BASE + 2999, tokens: 700, tokensPerSecond: 350 });
  assert.equal(b.contexts.latestTurnTps("a"), null, "conversation a stays hidden");

  await runTurn(a, { turnId: "t3", startAt: 8000, replyAt: 9000, outputTokens: 1001, usage: { outputTokens: 1001 } });
  assert.equal(a.contexts.latestTurnTps("a").tokens, 1001);
  assert.equal(b.contexts.latestTurnTps("b").tokens, 700, "conversation b keeps its own reading");
});

test("two feeds on one conversation (tail and full) hide the line once without duplicate markers", async t => {
  const storage = memoryStorage();
  const agent = await fixture(t, { globals: { localStorage: storage }, history: "tail", secondFeed: "full" });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  assert.equal(agent.contexts.latestTurnTps("a").tokens, 1600);
  await endWithoutReading(agent, { turnId: "t2", startAt: 4000, endAt: 5000, type: "turn_failed" });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  const saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.equal(saved.gaps.length, 1, "one marker for the conversation");
});

test("a corrupt marker snapshot is ignored and saved readings keep working", async t => {
  const raws = [
    "not json",
    JSON.stringify({ gaps: [{ agentId: "a", turnId: 5, endedAt: "x" }] }),
    JSON.stringify({ version: 1, gaps: [null, { agentId: "", turnId: "t", endedAt: 1 }] }),
  ];
  for (const raw of raws) {
    const storage = memoryStorage();
    storage.setItem(STORAGE_KEY, JSON.stringify({
      version: 2,
      readings: [{ agentId: "a", at: BASE + 2999, tokens: 1600, tokensPerSecond: 800 }],
    }));
    storage.setItem(GAP_STORAGE_KEY, raw);
    const agent = await fixture(t, {
      globals: { localStorage: storage },
      recent: [user("Go", 100, "t0"), reply(2999, "t1")],
    });
    assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2999, tokens: 1600, tokensPerSecond: 800 });
  }
});

// A turn that already has a reading is never marked as having none: the two subscriptions
// for one conversation judge independently, and one of them may lack its own start or get
// a failed ledger answer for the same turn.

test("two feeds on one conversation: a reading attached by one is not marked missing by the other", async t => {
  const agent = await fixture(t, { startedAt: null, history: "tail" });
  agent.state.activeTurn = "t2";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 4000);
  await settle();
  // The second feed attaches mid-turn: its snapshot has no usable start.
  const second = agent.startAnother("full");
  await second.ready;
  await settle();
  agent.state.activeTurn = null;
  agent.state.outputTokens = null;
  agent.state.recent = [...agent.state.recent, reply(23000, "t2")];
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t2", usage: { outputTokens: 900 } }, 24000);
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 23000), { tokens: 900, tokensPerSecond: 45 });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 23000, tokens: 900, tokensPerSecond: 45 },
    "the second feed's missing start must not hide the reading");
});

test("two Hermes feeds: a failed ledger RPC in one does not mark the turn the other read", async t => {
  const goodRpc = async (_contract, input) => ({
    turns: input.waitTurnId === "t2" ? [{ turnId: "t2", tokens: 1600, durationMs: 2000 }] : [],
  });
  const badRpc = async (_contract, input) => {
    if (input.waitTurnId === "t2") {
      await new Promise(resolve => setTimeout(resolve, 15));
      throw new Error("ledger unavailable");
    }
    return { turns: [] };
  };
  const agent = await fixture(t, { provider: "hermes-test", rpc: goodRpc });
  const second = agent.startAnother("full", badRpc);
  await second.ready;
  await settle();
  agent.state.recent = [...agent.state.recent, reply(5999, "t2")];
  agent.state.activeTurn = null;
  agent.emit({ type: "turn_started", provider: "hermes-test", turnId: "t2" }, 5000);
  agent.emit({ type: "turn_completed", provider: "hermes-test", turnId: "t2", usage: { outputTokens: 1600 } }, 6000);
  await new Promise(resolve => setTimeout(resolve, 40));
  await settle();
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 5999), { tokens: 1600, tokensPerSecond: 800 });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 5999, tokens: 1600, tokensPerSecond: 800 },
    "the failed ledger answer must not hide the reading");
});

// A completed turn whose post-end read is still pending when the next turn starts must still
// leave its marker behind.

test("a completed turn with no usage followed immediately by the next turn hides the earlier line", async t => {
  const agent = await fixture(t);
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2999, outputTokens: 1600, usage: { outputTokens: 1600 } });
  assert.equal(agent.contexts.latestTurnTps("a").tokens, 1600);

  agent.state.outputTokens = null;
  agent.state.recent = [...agent.state.recent, reply(5999, "t2")];
  agent.state.activeTurn = null;
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 4000);
  agent.emit({ type: "turn_completed", provider: "mock", turnId: "t2" }, 6000);
  // The next turn starts before t2's post-end read could consume its pending end.
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t3" }, 7000);
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null, "the completed turn without a reading hides the earlier line");
  assert.deepEqual(agent.contexts.getTurnTps("a", BASE + 2999), { tokens: 1600, tokensPerSecond: 800 });
});

// Turns that ended while the user was looking at another conversation leave no end event.
// The reopened page carries the last reading's own reply row and a newer turn after it.

function seedReading(storage) {
  storage.setItem(STORAGE_KEY, JSON.stringify({
    version: 2,
    readings: [{ agentId: "a", at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 }],
  }));
}

test("a turn that failed while the conversation was closed hides the last reading when it reopens", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [
      user("Go", 100, "t0"), reply(2000, "t1"),
      user("Next", 5000, "t2"),
      entry("assistant_message", { text: "[System Error] failed" }, 6000, "t2"),
    ],
  });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  const saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 6000 }]);
});

test("a turn that finished with no reading while the conversation was closed hides the last reading", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [
      user("Go", 100, "t0"), reply(2000, "t1"),
      user("Next", 5000, "t2"), reply(6000, "t2"),
    ],
  });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  const saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 6000 }]);
});

test("rewritten page times leave the last reading untouched", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [
      user("Go", 90000, "t0"), reply(91000, "t1"),
      user("Next", 92000, "t2"), reply(93000, "t2"),
    ],
  });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 });
  assert.equal(storage.getItem(GAP_STORAGE_KEY), null);
});

test("tool rows, plugin rows and system envelopes after the reading row do not start a newer turn", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const recent = [
    user("Go", 100, "t1"), reply(2000, "t1"),
    entry("tool_call", { detail: { type: "read", filePath: "src/a.ts" } }, 2500, "t1"),
    entry("plugin", { id: "x", pluginId: "clear-chat", kind: "turn-tps", version: 1, data: {} }, 2600),
    user("<system-notice>ping</system-notice>", 2700, "t2"),
    entry("assistant_message", { text: "[System Error] failed" }, 2800, "t2"),
  ];
  const agent = await fixture(t, { globals: { localStorage: storage }, recent });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 });
  assert.equal(storage.getItem(GAP_STORAGE_KEY), null);
});

test("Hermes: a newer turn whose ledger number arrives on reopening shows that number", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const rpc = async (_contract, input) => ({
    turns: input.waitTurnId ? [] : [{ turnId: "t2", tokens: 1900, durationMs: 1900 }],
  });
  const agent = await fixture(t, {
    provider: "hermes-test", rpc,
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t1"), reply(2000, "t1"), user("Next", 5000, "t2"), reply(6000, "t2")],
  });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 6000, tokens: 1900, tokensPerSecond: 1000 });
  assert.equal(storage.getItem(GAP_STORAGE_KEY), null);
});

test("Hermes: a newer turn the ledger has no number for hides the last reading after the backfill", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const rpc = async () => ({ turns: [] });
  const agent = await fixture(t, {
    provider: "hermes-test", rpc,
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t1"), reply(2000, "t1"), user("Next", 5000, "t2"), reply(6000, "t2")],
  });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  const saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 6000 }]);
});

test("Hermes: a failed backfill RPC does not mark a newer turn from the page scan", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const rpc = async () => { throw new Error("ledger unavailable"); };
  const agent = await fixture(t, {
    provider: "hermes-test", rpc,
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t1"), reply(2000, "t1"), user("Next", 5000, "t2"), reply(6000, "t2")],
  });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 });
  assert.equal(storage.getItem(GAP_STORAGE_KEY), null);
});

// A running or queued turn that has no active turn yet must not be taken for a finished
// turn; only a truly idle snapshot lets the offline page scan hide the previous reading.

test("a running, initializing or queued snapshot with no active turn does not hide the last reading", async t => {
  const cases = [
    { name: "running", status: "running", nextTurnPending: false },
    { name: "initializing", status: "initializing", nextTurnPending: false },
    { name: "queued", status: "idle", nextTurnPending: true },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, async t2 => {
      const storage = memoryStorage();
      seedReading(storage);
      const agent = await fixture(t2, {
        globals: { localStorage: storage },
        status: scenario.status,
        nextTurnPending: scenario.nextTurnPending,
        recent: [user("Go", 100, "t0"), reply(2000, "t1"), user("Next", 5000, "t2")],
      });
      assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 });
      assert.equal(storage.getItem(GAP_STORAGE_KEY), null);
    });
  }
});

test("an error status still lets the idle page scan hide a turn that ended without a reading", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    status: "error",
    recent: [user("Go", 100, "t0"), reply(2000, "t1"), user("Next", 5000, "t2"), reply(6000, "t2")],
  });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
});

test("a marker made from a stale idle snapshot is withdrawn when that turn starts", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t0"), reply(2000, "t1")],
  });
  agent.state.recent = [...agent.state.recent, user("Next", 5000, "t2")];
  agent.emit({ type: "timeline", provider: "mock", item: { type: "user_message", text: "Next" } }, 5000);
  await settle();
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 },
    "sending a message does not hide the previous reading while its turn has not started");

  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 5100);
  await settle();
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 },
    "the previous reading stays while the turn is running");

  agent.emit({ type: "turn_failed", provider: "mock", turnId: "t2" }, 6000);
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null, "the real end hides the previous reading");
});

test("a marker is withdrawn when a later snapshot names that turn as active", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t0"), reply(2000, "t1"), user("Next", 5000, "t2")],
  });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  agent.state.activeTurn = "t2";
  agent.state.activeTurnStartedAt = iso(4000);
  agent.emit({ type: "timeline", provider: "mock", item: { type: "user_message", text: "more" } }, 5200);
  await settle();
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 });
});

test("a later reply with the same known turn id as the reading row is not a newer turn", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t1"), reply(2000, "t1"), reply(3000, "t1")],
  });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 });
  assert.equal(storage.getItem(GAP_STORAGE_KEY), null);
});

test("a later reply with no turn id after an untagged reading row is not a newer turn", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [
      entry("user_message", { text: "Go" }, 100),
      entry("assistant_message", { text: one }, 2000),
      entry("assistant_message", { text: one }, 3000),
    ],
  });
  // Both reading row and later row have no turn id: a later reply alone is not a new turn.
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 });
  assert.equal(storage.getItem(GAP_STORAGE_KEY), null);
});

test("an untagged offline marker is withdrawn when a new turn starts", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [
      entry("user_message", { text: "Go" }, 100),
      entry("assistant_message", { text: one }, 2000),
      entry("user_message", { text: "Next" }, 4000),
    ],
  });
  // The first page read saw a human user message after the reading row with no reply yet:
  // an unanswered marker without a turn id.
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  const saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: `end:${BASE + 4000}`, endedAt: BASE + 4000, unanswered: true }]);

  agent.state.activeTurn = "t9";
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t9" }, 4100);
  await settle();
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 });
});

test("a later reply without a turn id still starts a newer turn after a tagged reading row", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [
      user("Go", 100, "t1"), reply(2000, "t1"),
      entry("assistant_message", { text: one }, 3000),
    ],
  });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  const saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: `end:${BASE + 3000}`, endedAt: BASE + 3000 }]);
});

test("Hermes: an answered backfill that arrives before the page scan still marks a missing newer turn", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const rpc = async () => ({ turns: [] });
  const agent = await fixture(t, {
    provider: "hermes-test", rpc,
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t1"), reply(2000, "t1")],
  });
  agent.state.recent = [user("Go", 100, "t1"), reply(2000, "t1"), user("Next", 5000, "t2"), reply(6000, "t2")];
  agent.emit({ type: "subscription_restored" });
  await settle();
  await new Promise(resolve => setTimeout(resolve, 30));
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  const saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 6000 }]);
});

test("Hermes: a page scan that arrives before the backfill waits for it and then marks a missing newer turn", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const held = deferred();
  let backfills = 0;
  const rpc = async (_contract, input) => {
    if (input.waitTurnId) return { turns: [] };
    backfills += 1;
    if (backfills === 1) return { turns: [] };
    return held.promise;
  };
  const agent = await fixture(t, {
    provider: "hermes-test", rpc,
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t1"), reply(2000, "t1")],
  });
  agent.state.recent = [user("Go", 100, "t1"), reply(2000, "t1"), user("Next", 5000, "t2"), reply(6000, "t2")];
  agent.emit({ type: "subscription_restored" });
  await settle();
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 },
    "the line waits for the backfill answer");
  held.resolve({ turns: [] });
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  const saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 6000 }]);
});

test("Hermes: a backfill that fills the newer turn shows its reading", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const rpc = async (_contract, input) => ({
    turns: input.waitTurnId ? [] : [{ turnId: "t2", tokens: 1900, durationMs: 1900 }],
  });
  const agent = await fixture(t, {
    provider: "hermes-test", rpc,
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t1"), reply(2000, "t1")],
  });
  agent.state.recent = [user("Go", 100, "t1"), reply(2000, "t1"), user("Next", 5000, "t2"), reply(6000, "t2")];
  agent.emit({ type: "subscription_restored" });
  await settle();
  await new Promise(resolve => setTimeout(resolve, 20));
  await settle();
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 6000, tokens: 1900, tokensPerSecond: 1000 });
  assert.equal(storage.getItem(GAP_STORAGE_KEY), null);
});

test("an answered background turn without a turn id stays hidden across the next turn", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [
      user("Go", 100, "t1"), reply(2000, "t1"),
      entry("assistant_message", { text: "background reply" }, 3000),
    ],
  });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  let saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: `end:${BASE + 3000}`, endedAt: BASE + 3000 }]);

  agent.emit({ type: "turn_started", provider: "mock", turnId: "t9" }, 9000);
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null, "the finished background turn stays hidden");
  saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: `end:${BASE + 3000}`, endedAt: BASE + 3000 }]);

  await runTurn(agent, { turnId: "t9", startAt: 9000, replyAt: 10000, outputTokens: 1001, usage: { outputTokens: 1001 } });
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 10000, tokens: 1001, tokensPerSecond: 1000 });
  assert.deepEqual(JSON.parse(storage.getItem(GAP_STORAGE_KEY)).gaps, []);
});

test("a late duplicate turn_started does not withdraw a failed turn's marker", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t1"), reply(2000, "t1")],
  });
  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 4000);
  agent.emit({ type: "turn_failed", provider: "mock", turnId: "t2" }, 5000);
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  let saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 5000 }]);

  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 6000);
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null, "the definite marker stays when the same turn starts again");
  saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 5000 }]);
});

test("an answered turn's marker stays when a trailing user-only turn starts", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [
      user("Go", 100, "t1"), reply(2000, "t1"),
      user("Next", 5000, "t2"), reply(6000, "t2"),
      user("Later", 7000, "t3"),
    ],
  });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  let saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 6000 }],
    "the trailing user-only turn does not move the marker");

  agent.emit({ type: "turn_started", provider: "mock", turnId: "t3" }, 7100);
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 6000 }]);
});

test("a provisional offline marker upgrades to definite once the page shows that turn's reply", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  storage.setItem(GAP_STORAGE_KEY, JSON.stringify({
    version: 1, gaps: [{ agentId: "a", turnId: "t2", endedAt: BASE + 5000, unanswered: true }],
  }));
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t1"), reply(2000, "t1"), user("Next", 5000, "t2"), reply(6000, "t2")],
  });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  let saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 6000 }],
    "the page scan upgraded the provisional marker to definite");

  agent.emit({ type: "turn_started", provider: "mock", turnId: "t9" }, 7000);
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null, "a definite marker stays across the next turn");
  saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 6000 }]);
});

test("a provisional marker with the same turn and end still upgrades to definite", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  storage.setItem(GAP_STORAGE_KEY, JSON.stringify({
    version: 1, gaps: [{ agentId: "a", turnId: "t2", endedAt: BASE + 6000, unanswered: true }],
  }));
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t1"), reply(2000, "t1"), user("Next", 5000, "t2"), reply(6000, "t2")],
  });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  const saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 6000 }],
    "the same turn and end upgrade when only the provisional flag differs");
});

test("a provisional marker cannot replace a definite marker that still hides a reading", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t1"), reply(2000, "t1"), user("Next", 5000, "t2"), reply(6000, "t2")],
  });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  agent.contexts.noteTurnTpsMissing("a", "t2", BASE + 6000, true);
  agent.contexts.noteTurnTpsMissing("a", `end:${BASE + 7000}`, BASE + 7000, true);
  const saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 6000 }]);
});

test("Hermes: a definite ledger-miss marker stays hidden when a new turn starts", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const rpc = async () => ({ turns: [] });
  const agent = await fixture(t, {
    provider: "hermes-test", rpc,
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t1"), reply(2000, "t1")],
  });
  agent.emit({ type: "turn_started", provider: "hermes-test", turnId: "t2" }, 4000);
  agent.state.recent = [...agent.state.recent, user("Next", 5000, "t2"), reply(6000, "t2")];
  agent.emit({ type: "turn_completed", provider: "hermes-test", turnId: "t2", usage: { outputTokens: 100 } }, 7000);
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  let saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 7000 }]);

  agent.emit({ type: "turn_started", provider: "hermes-test", turnId: "t3" }, 8000);
  await settle();
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 7000 }]);
});

// A sent message that is still waiting for its turn must not make the composer line
// disappear. Only the first page read of a subscription/data generation may write a
// provisional marker, and never while a live message is waiting.

test("sending a message into an idle snapshot keeps the previous reading shown", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t0"), reply(2000, "t1")],
  });
  agent.state.recent = [...agent.state.recent, user("Next", 5000, "t2")];
  agent.emit({ type: "timeline", provider: "mock", item: { type: "user_message", text: "Next" } }, 5000);
  await settle();
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 });
  assert.equal(storage.getItem(GAP_STORAGE_KEY), null, "no provisional marker was written for the waiting turn");
});

test("a second subscription attached while the sent message waits keeps the reading shown", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t0"), reply(2000, "t1")],
  });
  agent.state.recent = [...agent.state.recent, user("Next", 5000, "t2")];
  agent.emit({ type: "timeline", provider: "mock", item: { type: "user_message", text: "Next" } }, 5000);
  await settle();
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 });

  const second = agent.startAnother("full");
  await second.ready;
  await settle();
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 },
    "a newly attached full subscription must not mark the waiting turn");
  assert.equal(storage.getItem(GAP_STORAGE_KEY), null);
});

test("a later idle page read that only shows a user message keeps the previous reading shown", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t0"), reply(2000, "t1")],
  });
  agent.state.recent = [...agent.state.recent, user("Next", 5000, "t2")];
  // A read that is not the first successful read of its subscription: no live user event.
  agent.emit({ type: "timeline", provider: "mock", item: { type: "assistant_message", text: "" } }, 5100);
  await settle();
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 });
  assert.equal(storage.getItem(GAP_STORAGE_KEY), null, "a later scan may not write a provisional marker");
});

test("a user message buffered while the first read is in flight keeps the saved reading shown", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t0"), reply(2000, "t1"), user("Next", 5000, "t2")],
    initialHold: held,
    holdReady: true,
  });
  agent.emit({ type: "timeline", provider: "mock", item: { type: "user_message", text: "Next" } }, 5000);
  release();
  await agent.watched.ready;
  await settle();
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 });
  assert.equal(storage.getItem(GAP_STORAGE_KEY), null, "the buffered user message blocked the provisional marker");
});

test("offline reopen with only a user message hides provisionally and returns when the turn starts", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t0"), reply(2000, "t1"), user("Next", 5000, "t2")],
  });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  const saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 5000, unanswered: true }]);

  agent.emit({ type: "turn_started", provider: "mock", turnId: "t2" }, 5100);
  await settle();
  assert.deepEqual(agent.contexts.latestTurnTps("a"), { at: BASE + 2000, tokens: 1600, tokensPerSecond: 800 });
  assert.deepEqual(JSON.parse(storage.getItem(GAP_STORAGE_KEY)).gaps, [],
    "the provisional marker is withdrawn on start");
});

test("offline reopen with an answered turn that has no reading hides the earlier reading", async t => {
  const storage = memoryStorage();
  seedReading(storage);
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t0"), reply(2000, "t1"), user("Next", 5000, "t2"), readCall(6000, "t2")],
  });
  assert.equal(agent.contexts.latestTurnTps("a"), null);
  const saved = JSON.parse(storage.getItem(GAP_STORAGE_KEY));
  assert.deepEqual(saved.gaps, [{ agentId: "a", turnId: "t2", endedAt: BASE + 6000 }]);
});
