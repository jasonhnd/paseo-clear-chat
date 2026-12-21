const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// 口径 A：每轮结束显示「本轮真输出 token · 约 N token/秒」。
// token 取 lastUsage 的差分，时长取流式增量事件的首末差（>2 秒的等工具间隙剔除、各段累加）。

const questions = "1) Pick?\nA One\nB Two\n\nReply: A";
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const settle = () => new Promise(resolve => setImmediate(resolve));

test("streamingDurationMs 累加各段跨度，超过 2 秒的间隙不计", () => {
  const h = createToolHarness("ios", {});
  const tps = h.load("client/turn-tps.ts");
  assert.equal(tps.streamingDurationMs([]), 0);
  assert.equal(tps.streamingDurationMs([1000]), 0, "a single delta has no span");
  assert.equal(tps.streamingDurationMs([1000, 1500, 2000]), 1000);
  assert.equal(tps.streamingDurationMs([0, 2000]), 2000, "exactly 2 s is not a large gap");
  assert.equal(tps.streamingDurationMs([0, 400, 3000, 3400]), 800, "a 2.6 s tool wait is dropped");
  assert.equal(tps.streamingDurationMs([0, 400, 3000, 3400, 3900]), 1300);
  assert.equal(tps.streamingDurationMs([0, 100, Number.NaN, 200]), 200);
  h.unmount(); h.dispose();
});

test("computeTurnTps 不足 0.05 秒、没有 usage 或没有 token 时返回 null", () => {
  const h = createToolHarness("ios", {});
  const tps = h.load("client/turn-tps.ts");
  assert.deepEqual(tps.computeTurnTps({ tokens: 1234, durationMs: 1000 }), { tokens: 1234, tokensPerSecond: 1234 });
  assert.deepEqual(tps.computeTurnTps({ tokens: 1200, durationMs: 600 }), { tokens: 1200, tokensPerSecond: 2000 });
  assert.equal(tps.computeTurnTps({ tokens: 500, durationMs: 49 }), null, "under 0.05 s is not a speed");
  assert.ok(tps.computeTurnTps({ tokens: 500, durationMs: 50 }), "0.05 s is enough");
  assert.equal(tps.computeTurnTps({ tokens: null, durationMs: 1000 }), null);
  assert.equal(tps.computeTurnTps({ tokens: 0, durationMs: 1000 }), null);
  assert.equal(tps.computeTurnTps({ tokens: 500, durationMs: 0 }), null);
  h.unmount(); h.dispose();
});

test("computeTurnTps 拒绝太稀或比整轮短一大截的流式样本（10909／2927 ms 那条）", () => {
  const h = createToolHarness("ios", {});
  const tps = h.load("client/turn-tps.ts");
  // The real reading stored by 0.22.1.4: 10,909 output tokens over a 2.927 s trailing burst
  // inside a 166.2 s seven-call Hermes turn.
  assert.equal(tps.computeTurnTps({ tokens: 10909, durationMs: 2927, stampCount: 12, turnDurationMs: 166200 }), null);
  assert.equal(tps.computeTurnTps({ tokens: 10909, durationMs: 2927, stampCount: 2 }), null, "two delta timestamps cannot prove a span");
  assert.equal(tps.computeTurnTps({ tokens: 1200, durationMs: 1000, stampCount: 10, turnDurationMs: 20000 }), null, "under 10% of the turn is a burst");
  assert.deepEqual(tps.computeTurnTps({ tokens: 1200, durationMs: 30000, stampCount: 16, turnDurationMs: 30500 }), { tokens: 1200, tokensPerSecond: 40 });
  assert.deepEqual(tps.computeTurnTps({ tokens: 1200, durationMs: 1000, stampCount: 10, turnDurationMs: 2000 }), { tokens: 1200, tokensPerSecond: 1200 });
  assert.deepEqual(tps.computeTurnTps({ tokens: 1200, durationMs: 700, stampCount: 4, turnDurationMs: 6000 }), { tokens: 1200, tokensPerSecond: 1714 }, "a tool-wait turn above the ratio still reports");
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
