const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The web reply-line prototype is DOM-only and web-only. Matching is exact: a row's
// data-message-id resolves to its reply instant, and only that instant's reading is used.
// A running turn, a failed turn or any reply without its own reading shows nothing.

test("each turn's last assistant row is the only anchor", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const row = (id, kind, messageId = id) => ({ id, messageId, user: kind === "user", reply: kind === "reply" });
  const rows = [
    row("r0", "other"),
    row("r1", "reply", "m1a"),
    row("r2", "reply", "m1b"), // last assistant block of turn 1
    row("r3", "user", "u1"),
    row("r4", "reply", "m2"),
    row("r5", "other"),
  ];
  const anchors = mod.turnAnchorRows(rows);
  assert.deepEqual(anchors.map(a => a.id), ["r2", "r4"]);
  assert.equal(anchors[0].messageId, "m1b");
  h.unmount(); h.dispose();
});

test("a running turn with no reading shows nothing and older turns keep their own numbers", () => {
  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  contexts.noteAssistantMessageTimes("agent-a", [
    { messageId: "why-1", at: 1000 },
    { messageId: "why-2", at: 4000 }, // latest reply is still running: no reading yet
  ]);
  contexts.attachTurnTps("agent-a", 1000, { tokens: 1800, tokensPerSecond: 478 });
  assert.deepEqual(contexts.getReplyTps("agent-a", "why-1"), { at: 1000, tokens: 1800, tokensPerSecond: 478 });
  assert.equal(contexts.getReplyTps("agent-a", "why-2"), null);
  h.unmount(); h.dispose();
});

test("a missing reading in the middle (failed turn) never borrows a neighbour's reading", () => {
  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  contexts.noteAssistantMessageTimes("agent-b", [
    { messageId: "m1", at: 1000 },
    { messageId: "m2-failed", at: 2000 },
    { messageId: "m3", at: 3000 },
  ]);
  contexts.attachTurnTps("agent-b", 1000, { tokens: 1800, tokensPerSecond: 478 });
  contexts.attachTurnTps("agent-b", 3000, { tokens: 1600, tokensPerSecond: 425 });
  assert.equal(contexts.getReplyTps("agent-b", "m2-failed"), null);
  assert.equal(contexts.getReplyTps("agent-b", "m1").tokens, 1800);
  assert.equal(contexts.getReplyTps("agent-b", "m3").tokens, 1600);
  h.unmount(); h.dispose();
});

test("a reply whose instant has no reading, or whose message id is unknown, shows nothing", () => {
  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  contexts.noteAssistantMessageTimes("agent-c", [{ messageId: "m1", at: 1000 }]);
  contexts.attachTurnTps("agent-c", 9999, { tokens: 1800, tokensPerSecond: 478 }); // different instant
  assert.equal(contexts.getReplyTps("agent-c", "m1"), null);
  assert.equal(contexts.getReplyTps("agent-c", "never-seen"), null);
  assert.equal(contexts.getReplyTps("agent-c", ""), null);
  h.unmount(); h.dispose();
});

test("row classification recognizes host testids and known assistant message ids", () => {
  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  const mod = h.load("client/web-reply-tps.ts");
  contexts.noteAssistantMessageTimes("agent-a", [{ messageId: "why-2", at: 500 }]);
  const fake = (attrs, inner = {}) => ({
    getAttribute: key => attrs[key] ?? null,
    querySelector: selector => {
      for (const [key, value] of Object.entries(inner)) if (selector === key || selector.includes(key)) return value;
      return null;
    },
  });
  const native = mod.classifyReplyRow(fake({ "data-testid": "assistant-message", "data-message-id": "why-1" }), "row-1");
  assert.equal(native.reply, true);
  assert.equal(native.messageId, "why-1");
  assert.equal(mod.classifyReplyRow(fake({ "data-testid": "user-message" }), "x").user, true);
  // better-paseo plugin row whose message id is a known assistant reply.
  const pluginReply = fake({ "data-plugin-row": "true", "data-message-id": "why-2" });
  const classified = mod.classifyReplyRow(pluginReply, "x");
  assert.equal(classified.reply, true);
  assert.equal(classified.messageId, "why-2");
  // Tool, reasoning, subagent or other plugin rows have their own ids: never a reply.
  const pluginTool = fake({ "data-plugin-row": "true", "data-message-id": "tool-9" });
  assert.equal(mod.classifyReplyRow(pluginTool, "x").reply, false);
  const subagentText = fake({ "data-plugin-row": "true", "data-message-id": "subagent-reply-1" });
  assert.equal(mod.classifyReplyRow(subagentText, "x").reply, false);
  h.unmount(); h.dispose();
});

test("the line copy reads like the card wording in each language", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const reading = { tokens: 1800, tokensPerSecond: 478 };
  assert.equal(mod.replyTpsLineText(reading, "zh-CN"), "本轮 1,800 token · 约 478 token/秒");
  assert.equal(mod.replyTpsLineText(reading, "ja"), "このターン 1,800 token · 約 478 token/秒");
  assert.equal(mod.replyTpsLineText(reading, "en-US"), "1,800 tokens this turn · ~478 tokens/s");
  h.unmount(); h.dispose();
});

test("native platforms get a no-op cleanup and touch no DOM", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const stop = mod.startWebReplyTps({ locale: "zh-CN" });
  assert.equal(typeof stop, "function");
  assert.doesNotThrow(() => stop());
  h.unmount(); h.dispose();
});

test("listTurnTps returns stored readings oldest first", () => {
  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  contexts.attachTurnTps("agent-x", 2000, { tokens: 1600, tokensPerSecond: 425 });
  contexts.attachTurnTps("agent-x", 1000, { tokens: 1800, tokensPerSecond: 478 });
  const list = contexts.listTurnTps("agent-x");
  assert.deepEqual(list.map(r => r.at), [1000, 2000]);
  assert.equal(list[1].tokens, 1600);
  assert.deepEqual(contexts.listTurnTps("other-agent"), []);
  h.unmount(); h.dispose();
});

test("the answer feed records assistant message ids against their reply instants", async t => {
  const BASE = Date.parse("2026-12-20T12:00:00.000Z");
  const iso = ms => new Date(BASE + ms).toISOString();
  const entries = [
    { provider: "mock", item: { type: "user_message", text: "Go", messageId: "u1" }, timestamp: iso(100), seqStart: 100, seqEnd: 100, sourceSeqRanges: [{ startSeq: 100, endSeq: 100 }], collapsed: [] },
    { provider: "mock", item: { type: "assistant_message", text: "Hi", messageId: "a1" }, timestamp: iso(500), seqStart: 200, seqEnd: 200, sourceSeqRanges: [{ startSeq: 200, endSeq: 200 }], collapsed: [] },
  ];
  const h = createToolHarness("web", {});
  t.after(() => { h.unmount(); h.dispose(); });
  const feed = h.load("client/answer-feed.ts");
  const contexts = h.load("client/answer-context.ts");
  const handle = {
    async refresh() { return { agent: { id: "a", activeTurn: null } }; },
    timeline: {
      async refetch() {
        return { requestId: "r", agentId: "a", agent: null, direction: "tail", projection: "projected", epoch: "e1", reset: false, staleCursor: false, gap: false, window: { minSeq: 0, maxSeq: 1000, nextSeq: 1001 }, startCursor: null, endCursor: { epoch: "e1", seq: 1000 }, hasOlder: false, hasNewer: false, entries, error: null };
      },
      subscribe() { return Object.assign(() => {}, { ready: Promise.resolve(), async release() {} }); },
    },
  };
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: { agents: { ref: () => handle } }, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;
  for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve));
  // The feed bridged a1 → BASE + 500; only a reading stored at that exact instant resolves.
  assert.equal(contexts.getReplyTps("a", "a1"), null);
  contexts.attachTurnTps("a", BASE + 500, { tokens: 1800, tokensPerSecond: 478 });
  assert.deepEqual(contexts.getReplyTps("a", "a1"), { at: BASE + 500, tokens: 1800, tokensPerSecond: 478 });
  assert.equal(contexts.getReplyTps("a", "a2"), null);
});
