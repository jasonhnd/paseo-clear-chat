const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The web reply-line prototype is DOM-only and web-only. These tests pin the matching rule
// (each turn's last assistant row pairs with one stored reading, from the newest end) and the
// native no-op promise, without a browser.

test("each turn's last assistant row pairs with one reading from the newest end", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const row = (id, kind) => ({ id, user: kind === "user", reply: kind === "reply" });
  const rows = [
    row("r0", "other"),
    row("r1", "reply"),
    row("r2", "reply"), // last assistant block of turn 1
    row("r3", "user"),
    row("r4", "reply"),
    row("r5", "other"),
  ];
  const readings = [
    { at: 100, tokens: 1800, tokensPerSecond: 478 },
    { at: 200, tokens: 1600, tokensPerSecond: 425 },
  ];
  const paired = mod.pairTurnRowsWithReadings(rows, readings);
  assert.equal(paired.size, 2);
  assert.equal(paired.get("r2").tokens, 1800);
  assert.equal(paired.get("r4").tokens, 1600);
  assert.equal(paired.has("r1"), false);
  h.unmount(); h.dispose();
});

test("a mounted tail with fewer turns keeps the newest readings", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const rows = [
    { id: "a", user: true, reply: false },
    { id: "b", user: false, reply: true },
  ];
  const readings = [
    { at: 1, tokens: 100, tokensPerSecond: 10 },
    { at: 2, tokens: 200, tokensPerSecond: 20 },
    { at: 3, tokens: 300, tokensPerSecond: 30 },
  ];
  const paired = mod.pairTurnRowsWithReadings(rows, readings);
  assert.equal(paired.size, 1);
  assert.deepEqual(paired.get("b"), { at: 3, tokens: 300, tokensPerSecond: 30 });
  h.unmount(); h.dispose();
});

test("row classification recognizes host testids and better-paseo plugin reply rows", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const fake = (attrs, inner = {}) => ({
    getAttribute: key => attrs[key] ?? null,
    querySelector: selector => {
      for (const [key, value] of Object.entries(inner)) if (selector === key || selector.includes(key)) return value;
      return null;
    },
    innerText: attrs.innerText ?? "",
  });
  assert.equal(mod.classifyReplyRow(fake({ "data-testid": "assistant-message" }), "x").reply, true);
  assert.equal(mod.classifyReplyRow(fake({ "data-testid": "user-message" }), "x").user, true);
  const pluginReply = fake({ "data-plugin-row": "true", innerText: "Answer A recorded." });
  assert.equal(mod.classifyReplyRow(pluginReply, "x").reply, true);
  const pluginTool = fake({ "data-plugin-row": "true", innerText: "Ran echo hi" }, { '[data-testid^="tool-call"]': {} });
  assert.equal(mod.classifyReplyRow(pluginTool, "x").reply, false);
  const pluginReplyWithFooter = fake({ "data-plugin-row": "true", innerText: "Answer A recorded. 15:50" });
  assert.equal(mod.classifyReplyRow(pluginReplyWithFooter, "x").reply, true);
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
