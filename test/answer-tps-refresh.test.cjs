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
  const h = createToolHarness("web", {
    globals: options.globals,
    presentationHost: { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true, answerDrafts: {} } }) },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const feed = h.load("client/answer-feed.ts");
  const contexts = h.load("client/answer-context.ts");
  const state = {
    outputTokens: options.outputTokens ?? null,
    activeTurn: null,
    recent: options.recent ?? [user("Go", 100, "t0")],
    subscribeCount: 0,
  };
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
  const watched = feed.startAnswerFeed({
    serverId: "srv", agentId: "a", client: { agents: { ref: () => handle } },
    history: options.history ?? "full",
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
  agent.emit({ type: "turn_started", provider: "mock", turnId }, startAt);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, reply(replyAt, turnId)];
  agent.emit({ type: "turn_completed", provider: "mock", turnId, ...(usage ? { usage } : {}) }, replyAt + 1);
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
