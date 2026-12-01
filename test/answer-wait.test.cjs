const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];

const reply = "1) Which storage?\nA Server\nB File\n\n2) Ship now?\nA Yes\nB No\n\nReply with a letter for each.";

function fixture(t, locale = "en", tokens) {
  const h = createToolHarness("web", { locale, width: 1280, agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  let nextAt = Date.now();
  const drawAt = at => {
    s.publishAssistantReply("a", { at, text: reply });
    return h.draw({ type: Card, props: { agentId: "a", at, tokens: tokens ?? h.tokens } });
  };
  return { h, s, drawAt, nextAt };
}

/** A tokens proxy with the fields the waited line reads, plus a full fallback. */
function colorTokens(danger) {
  return new Proxy({
    fs: n => n,
    fontUi: undefined,
    fontMono: undefined,
    textScale: 1,
    isDark: false,
    danger,
    foregroundMuted: "#777777",
  }, { get: (obj, key) => obj[key] ?? "#888888" });
}

test("waited time counts minutes, hours and days", () => {
  const h = createToolHarness();
  const { waitAge } = h.load("client/answer-wait.ts");
  const now = Date.UTC(2026, 10, 30, 12, 0, 0);
  assert.deepEqual(waitAge(now - 12 * 60_000, now), { unit: "minutes", value: 12 });
  assert.deepEqual(waitAge(now - 2 * 3_600_000, now), { unit: "hours", value: 2 });
  assert.deepEqual(waitAge(now - 25 * 3_600_000, now), { unit: "days", value: 1 });
  assert.deepEqual(waitAge(now - 30_000, now), { unit: "lessThanMinute" });
  // A clock that answers nothing shows no wait at all, and a negative age is not a guess.
  assert.equal(waitAge(Number.NaN, now), null);
  assert.equal(waitAge(Number.POSITIVE_INFINITY, now), null);
  assert.equal(waitAge(0, now), null);
  assert.equal(waitAge(-1, now), null);
  assert.equal(waitAge(now, Number.NaN), null);
  assert.deepEqual(waitAge(now + 60_000, now), { unit: "lessThanMinute" });
  h.dispose();
});

test("the 30-minute boundary switches the prominent colour", () => {
  const h = createToolHarness();
  const { waitIsLong } = h.load("client/answer-wait.ts");
  const now = Date.UTC(2026, 10, 30, 12, 0, 0);
  assert.equal(waitIsLong(now - (29 * 60_000 + 59_000), now), false, "29:59 is not long yet");
  assert.equal(waitIsLong(now - 30 * 60_000, now), true, "30:00 is long");
  assert.equal(waitIsLong(Number.NaN, now), false);
  h.dispose();
});

test("the panel shows the waited text in every language", t => {
  const expected = {
    en: ["Waited 12 min", "Waited 2 h", "Waited 1 d"],
    "zh-CN": ["等了 12 分钟", "等了 2 小时", "等了 1 天"],
    ja: ["12 分経過", "2 時間経過", "1 日経過"],
  };
  const now = Date.now();
  for (const [locale, copy] of Object.entries(expected)) {
    const f = fixture(t, locale);
    // Publish from the oldest reply to the newest: each draw must see its own reply as latest.
    const ages = [25 * 3_600_000, 2 * 3_600_000, 12 * 60_000];
    ages.forEach((age, index) => {
      const tree = f.drawAt(now - age - index);
      const waited = byId(f.h, tree, "option-waited");
      assert.ok(waited, `${locale}: the waited line is shown`);
      const expectedIndex = 2 - index;
      assert.equal(f.h.text(waited), copy[expectedIndex], `${locale}: ${copy[expectedIndex]}`);
    });
    f.h.unmount();
  }
});

test("the waited line is muted before 30 minutes and prominent after", t => {
  const now = Date.now();
  const short = colorTokens("#777777");
  const long = colorTokens("#ff0000");
  const shortFixture = fixture(t, "en", short);
  assert.equal(byId(shortFixture.h, shortFixture.drawAt(now - 12 * 60_000), "option-waited").props.style.color, "#777777");
  const longFixture = fixture(t, "en", long);
  assert.equal(byId(longFixture.h, longFixture.drawAt(now - 31 * 60_000), "option-waited").props.style.color, "#ff0000");
});

test("an answered card hides the waited line and starts no wait timer", async t => {
  const h = createToolHarness("web", { locale: "en", agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: false } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.setOptionSender(async () => {});
  const at = Date.now() - 10 * 60_000;
  s.publishAssistantReply("a", { at, text: reply });
  s.choose("a", 0, "A", at);
  s.choose("a", 1, "B", at);
  const intervals = [];
  const cleared = [];
  const realSetInterval = global.setInterval;
  const realClearInterval = global.clearInterval;
  global.setInterval = (fn, ms) => { const timer = realSetInterval(fn, ms); intervals.push({ ms, timer }); return timer; };
  global.clearInterval = timer => { cleared.push(timer); return realClearInterval(timer); };
  try {
    let tree = h.draw({ type: Card, props: { agentId: "a", at, tokens: h.tokens } });
    assert.ok(byId(h, tree, "option-waited"), "precondition: an unanswered card shows the wait");
    assert.deepEqual(intervals.map(entry => entry.ms), [60_000]);
    byId(h, tree, "option-send").props.onPress();
    await new Promise(resolve => setImmediate(resolve));
    tree = h.draw({ type: Card, props: { agentId: "a", at, tokens: h.tokens } });
    assert.ok(byId(h, tree, "option-answered"));
    assert.equal(byId(h, tree, "option-waited"), undefined, "an answered card shows no wait");
    assert.equal(intervals.length, 1, "no new wait timer starts for the answered card");
    assert.ok(cleared.includes(intervals[0].timer), "the unanswered card's timer is cleared");
  } finally {
    global.setInterval = realSetInterval;
    global.clearInterval = realClearInterval;
  }
});

test("a card whose reply time cannot be read shows no waited line", t => {
  const f = fixture(t, "en");
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  const Card = f.h.load("client/components/option-card.tsx").OptionCard;
  const realNow = Date.now;
  Date.now = () => Number.NaN;
  try {
    const tree = f.h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: f.h.tokens } });
    assert.equal(byId(f.h, tree, "option-waited"), undefined, "no time means no waited line");
  } finally {
    Date.now = realNow;
  }
});
