const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// 口径 A：每轮结束显示「本轮真输出 token · 约 N token/秒」，速度是整轮平均：
// 整轮输出 token ÷ 整轮时长（turn_started → 结束事件，工具等待计入）。只在缺数据时不出数。

const questions = "1) Pick?\nA One\nB Two\n\nReply: A";
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const settle = () => new Promise(resolve => setImmediate(resolve));

test("computeTurnTps divides by the whole turn: 3,585 tokens / 166.2 s ~= 22, 1,600 / 3.8 s ~= 421", () => {
  const h = createToolHarness("ios", {});
  const tps = h.load("client/turn-tps.ts");
  // Real Hermes shape: the cumulative counter moved 7,324 -> 10,909, so that turn really
  // produced 3,585 output tokens over 166.2 s (~22 tokens/s).
  assert.deepEqual(tps.computeTurnTps({ tokens: 3585, turnDurationMs: 166200 }), { tokens: 3585, tokensPerSecond: 22 });
  // Plain per-turn math on the historical 10,909 number (which was in fact a session total).
  assert.deepEqual(tps.computeTurnTps({ tokens: 10909, turnDurationMs: 166200 }), { tokens: 10909, tokensPerSecond: 66 });
  // A synthetic short turn: 1,600 tokens over about 3.8 s reads about 421 tokens/s.
  assert.deepEqual(tps.computeTurnTps({ tokens: 1600, turnDurationMs: 3800 }), { tokens: 1600, tokensPerSecond: 421 });
  assert.deepEqual(tps.computeTurnTps({ tokens: 1200, turnDurationMs: 30000 }), { tokens: 1200, tokensPerSecond: 40 });
  assert.deepEqual(tps.computeTurnTps({ tokens: 350, turnDurationMs: 6001 }), { tokens: 350, tokensPerSecond: 58 }, "tool waits count toward the whole turn");
  h.unmount(); h.dispose();
});

test("computeTurnTps 只在缺数据时返回 null：没有 token、没有整轮时长、时长为 0", () => {
  const h = createToolHarness("ios", {});
  const tps = h.load("client/turn-tps.ts");
  assert.equal(tps.computeTurnTps({ tokens: null, turnDurationMs: 1000 }), null);
  assert.equal(tps.computeTurnTps({ tokens: 0, turnDurationMs: 1000 }), null);
  assert.equal(tps.computeTurnTps({ tokens: 500, turnDurationMs: null }), null);
  assert.equal(tps.computeTurnTps({ tokens: 500, turnDurationMs: 0 }), null, "a zero duration is not a speed");
  assert.equal(tps.computeTurnTps({ tokens: 500, turnDurationMs: Number.NaN }), null);
  h.unmount(); h.dispose();
});

test("formatTokenCount 用千分位", () => {
  const h = createToolHarness("ios", {});
  const tps = h.load("client/turn-tps.ts");
  assert.equal(tps.formatTokenCount(999), "999");
  assert.equal(tps.formatTokenCount(1234), "1,234");
  assert.equal(tps.formatTokenCount(1234567), "1,234,567");
  h.unmount(); h.dispose();
});

const copyByLocale = {
  en: "1,234 tokens this turn · ~38 tokens/s",
  "zh-CN": "本轮 1,234 token · 约 38 token/秒",
  ja: "このターン 1,234 token · 約 38 token/秒",
};

function cardFixture(t, locale) {
  const h = createToolHarness("ios", {
    width: 390,
    locale,
    agents: { a: { status: "idle" } },
    preferences: { showAnswerCard: true },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const session = h.load("client/option-session.ts");
  const contexts = h.load("client/answer-context.ts");
  const entries = [
    { at: 1, type: "user_message", text: "Ship it" },
    { at: 2, type: "tool_call", detail: { type: "read", filePath: "src/a.ts" } },
    { at: 20, type: "assistant_message", text: questions },
  ];
  session.publishAssistantReply("a", { at: 20, text: questions });
  contexts.publishCardContexts("a", contexts.buildCardContexts(entries));
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const drawAt = (value = 20) => h.draw({ type: Card, props: { agentId: "a", at: value, tokens: h.tokens } });
  return { h, session, contexts, entries, drawAt, one: (id, tree) => byId(h, tree ?? drawAt(), id) };
}

for (const locale of ["en", "zh-CN", "ja"]) {
  test(`${locale}: 答题卡和「这一轮」面板显示本轮 token 与速度，复制摘要同款`, async t => {
    const f = cardFixture(t, locale);
    const before = f.drawAt();
    assert.equal(f.one("option-context-tps", before), undefined, "no reading means no line");
    f.contexts.attachTurnTps("a", 20, { tokens: 1234, tokensPerSecond: 38 });
    const tree = f.drawAt();
    assert.equal(f.h.text(f.one("option-context-tps", tree)), copyByLocale[locale]);
    f.one("option-context-turn", tree).props.onPress();
    const opened = f.drawAt();
    assert.equal(f.h.text(f.one("option-turn-tps", opened)), copyByLocale[locale]);
    f.one("option-turn-copy", opened).props.onPress();
    await settle();
    assert.ok(f.h.copies[0].split("\n").includes(copyByLocale[locale]), "copy summary lacks the reading");
  });
}

test("重新扫描时间线后已算好的读数还在，别的卡不会凭空多出读数", t => {
  const f = cardFixture(t, "en");
  f.contexts.attachTurnTps("a", 20, { tokens: 1234, tokensPerSecond: 38 });
  f.contexts.publishCardContexts("a", f.contexts.buildCardContexts(f.entries));
  const kept = f.contexts.getCardContext("a", 20);
  assert.deepEqual(kept.tps, { tokens: 1234, tokensPerSecond: 38 });
  assert.equal(f.h.text(f.one("option-context-tps", f.drawAt())), copyByLocale.en);
  // A context the scan rebuilt from a page without a reading stays clean.
  const other = f.contexts.buildCardContexts([
    { at: 1, type: "user_message", text: "Ship it" },
    { at: 20, type: "assistant_message", text: questions },
    { at: 40, type: "assistant_message", text: questions },
  ]).get(40);
  assert.equal(other.tps ?? null, null);
});
