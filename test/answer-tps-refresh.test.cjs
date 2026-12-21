const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Reloading the page empties the in-memory card contexts, and the conversation timeline
// carries no token or speed row. The reading is saved in the browser's own storage keyed by
// the reply instant, so a fresh page scan attaches it again to the answer card, the
// "This turn" panel and the copy summary. Nothing is written to the conversation.
// The chat footer shows the newest reading as one small, grey, non-interactive line.

const one = "1) Pick?\nA One\nB Two\n\nReply: A";
const BASE = Date.parse("2026-12-20T12:00:00.000Z");
const iso = ms => new Date(BASE + ms).toISOString();
const STORAGE_KEY = "paseo/clear-chat/turn-tps/v1";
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
  const { turnId, startAt, replyAt, outputTokens } = opts;
  if (outputTokens !== undefined) agent.state.outputTokens = outputTokens;
  agent.state.activeTurn = turnId;
  agent.emit({ type: "turn_started", provider: "mock", turnId }, startAt);
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, reply(replyAt, turnId)];
  agent.emit({ type: "turn_completed", provider: "mock", turnId }, replyAt + 1);
  await settle();
}

test("a reload restores the saved reading on the card, the panel and the copy summary", async t => {
  const storage = memoryStorage();
  const recent = [user("Go", 100, "t0"), readCall(500, "t1")];
  const agent = await fixture(t, { globals: { localStorage: storage }, recent });
  await runTurn(agent, { turnId: "t1", startAt: 1000, replyAt: 2000, outputTokens: 100 });
  assert.equal(agent.contexts.getCardContext("a", BASE + 2000).tps ?? null, null, "the first turn has no baseline");
  await runTurn(agent, { turnId: "t2", startAt: 5000, replyAt: 6000, outputTokens: 1300 });
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 6000).tps, { tokens: 1200, tokensPerSecond: 1199 });

  const saved = JSON.parse(storage.getItem(STORAGE_KEY));
  assert.equal(saved.readings.length, 1, "only the turn with a reading is saved");
  assert.equal(saved.readings[0].at, BASE + 6000);

  // A fresh page: new module instances, same storage, and a timeline scan that carries no tps.
  const reloaded = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t0"), readCall(500, "t1"), reply(2000, "t1"), reply(6000, "t2")],
  });
  assert.equal(reloaded.state.recent.some(row => row.item.type === "plugin"), false, "the refresh writes no timeline row");
  assert.equal(reloaded.contexts.getCardContext("a", BASE + 2000).tps ?? null, null, "a turn without a reading stays clean");
  assert.deepEqual(reloaded.contexts.getCardContext("a", BASE + 6000).tps, { tokens: 1200, tokensPerSecond: 1199 },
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
  const readings = [];
  for (let i = 1; i <= 60; i += 1) {
    readings.push({ agentId: "a", at: BASE + i * 1000, tokens: 100 + i, tokensPerSecond: 10 + i });
  }
  for (let i = 0; i < 460; i += 1) {
    readings.push({ agentId: `b${i}`, at: BASE + 100000 + i, tokens: 5, tokensPerSecond: 1 });
  }
  storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, readings }));
  const agent = await fixture(t, {
    globals: { localStorage: storage },
    recent: [user("Go", 100, "t0"), reply(20000, "t1"), reply(21000, "t2"), reply(60000, "t3"), reply(90000, "t4")],
  });
  // Per-agent cap: 60 -> 50 (oldest 10 dropped), then total cap 510 -> 500 (next 10 oldest dropped).
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 60000).tps, { tokens: 160, tokensPerSecond: 70 });
  assert.deepEqual(agent.contexts.getCardContext("a", BASE + 21000).tps, { tokens: 121, tokensPerSecond: 31 });
  assert.equal(agent.contexts.getCardContext("a", BASE + 20000).tps ?? null, null,
    "readings beyond the caps are dropped on load, not only on write");
  agent.contexts.attachTurnTps("a", BASE + 90000, { tokens: 7, tokensPerSecond: 3 });
  const saved = JSON.parse(storage.getItem(STORAGE_KEY));
  assert.equal(saved.readings.length, 500, "a write after an over-cap load stays within the total cap");
  assert.ok(!saved.readings.some(reading => reading.at === BASE + 21000), "the oldest kept reading is trimmed first");
  assert.ok(saved.readings.some(reading => reading.at === BASE + 90000), "the new reading is saved");
});

test("a corrupt saved snapshot is ignored without breaking the page scan", async t => {
  for (const raw of ["not json", JSON.stringify({ readings: [{ agentId: "a", at: BASE + 20, tokens: -1, tokensPerSecond: 5 }] })]) {
    const storage = memoryStorage();
    storage.setItem(STORAGE_KEY, raw);
    const agent = await fixture(t, {
      globals: { localStorage: storage },
      recent: [user("Go", 100, "t0"), readCall(500, "t1"), reply(2000, "t2")],
    });
    assert.equal(agent.contexts.getCardContext("a", BASE + 2000).tps ?? null, null);
    assert.equal(agent.contexts.latestTurnTps("a"), null);
  }
});

const pillCopy = {
  en: "Last turn 1,600 tokens · ~425 tokens/s",
  "zh-CN": "上一轮 1,600 token · 约 425 token/秒",
  ja: "前のターン 1,600 token · 約 425 token/秒",
};

test("the composer pill item draws the last-turn reading small, grey and non-interactive in all three languages", t => {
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
    assert.equal(h.nodes(tree, node => node.props.accessibilityRole === "button" || typeof node.props.onPress === "function").length, 0,
      `${locale}: the line must not be pressable or focusable`);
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
  assert.equal(items[0].Component, h.load("client/components/turn-tps-pill.tsx").TurnTpsPill);
  await stop();
  assert.equal(cleaned, 1, "the pill item contribution is cleaned up with the plugin");
});
