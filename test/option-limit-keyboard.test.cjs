const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const cappedMulti = `1) Which files? Select all that apply. Pick up to 2 files.
A alpha.ts
B beta.ts
C gamma.ts
D delta.ts

Reply: A`;
const cappedTwo = `1) Which files? Select all that apply. Pick up to 2 files.
A alpha.ts
B beta.ts
C gamma.ts
D delta.ts

2) Which branch?
A main
B feature

Reply with a letter for each.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const KEYBOARD = [{ key: "Enter" }, { detail: 0 }];
const POINTER = { detail: 1, pointerType: "mouse" };

function fixture(t, { locale = "en", text = cappedMulti } = {}) {
  const h = createToolHarness("web", {
    locale, width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: false },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.setOptionSender(async () => {});
  t.after(() => s.setOptionSender(null));
  s.publishAssistantReply("a", { at: 10, text });
  const focusCalls = [];
  let tree;
  const card = {
    querySelector(selector) {
      const id = selector.match(/"([^"]+)"/)?.[1];
      const node = byId(h, tree, id);
      if (!node) return null;
      return {
        getAttribute: name => name === "data-testid" ? id : null,
        focus(options) {
          focusCalls.push([id, options]);
          node.props.onFocus?.();
        },
      };
    },
  };
  const draw = () => {
    tree = h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens } });
    const root = byId(h, tree, "option-card");
    if (root) root.props.ref(card);
    return tree;
  };
  const press = (id, input) => {
    const node = byId(h, draw(), id);
    assert.ok(node, id);
    node.props.onPress?.(input ? { nativeEvent: input } : undefined);
  };
  const settle = async () => {
    draw();
    await tick();
    return draw();
  };
  const chooseFirstThree = () => {
    press("option-row-A", POINTER);
    press("option-row-B", POINTER);
    press("option-row-C", POINTER);
  };
  return { h, s, draw, press, settle, chooseFirstThree, focusCalls };
}

for (const input of KEYBOARD) {
  test(`keyboard Send over the cap focuses Keep only and draws its ring (${Object.keys(input)[0]})`, async t => {
    const f = fixture(t);
    f.chooseFirstThree();
    f.focusCalls.length = 0;
    f.press("option-send", input);
    const tree = await f.settle();
    assert.ok(byId(f.h, tree, "option-multi-limit-over"), "the warning is open");
    assert.deepEqual(f.focusCalls, [["option-limit-trim", { preventScroll: true }]]);
    const trim = byId(f.h, tree, "option-limit-trim");
    assert.equal(trim.props.style[1].outlineStyle, "solid");
    assert.equal(trim.props.style[1].outlineWidth, 2);
    assert.equal(byId(f.h, tree, "option-limit-send-anyway").props.style[1].outlineStyle, "none");
    assert.equal(byId(f.h, tree, "option-send").props.style[1].outlineStyle, "none");
  });
}

test("keyboard Send answered over the cap focuses Keep only with the ring", async t => {
  const f = fixture(t, { text: cappedTwo });
  f.chooseFirstThree();
  f.focusCalls.length = 0;
  f.press("option-send-answered", { key: "Enter" });
  const tree = await f.settle();
  assert.ok(byId(f.h, tree, "option-multi-limit-over"), "the warning is open for the partial exit");
  assert.deepEqual(f.focusCalls, [["option-limit-trim", { preventScroll: true }]]);
  assert.equal(byId(f.h, tree, "option-limit-trim").props.style[1].outlineStyle, "solid");
});

test("a pointer Send over the cap shows the warning without moving focus or forcing a ring", async t => {
  const f = fixture(t);
  f.chooseFirstThree();
  f.focusCalls.length = 0;
  f.press("option-send", POINTER);
  const tree = await f.settle();
  assert.ok(byId(f.h, tree, "option-multi-limit-over"), "the warning is open");
  assert.deepEqual(f.focusCalls, [], "a mouse press does not hand focus to the warning");
  assert.equal(byId(f.h, tree, "option-limit-trim").props.style[1].outlineStyle, "none");
  assert.equal(byId(f.h, tree, "option-limit-send-anyway").props.style[1].outlineStyle, "none");
});

test("warning buttons draw a keyboard focus ring and sit before Send in tab order", async t => {
  const f = fixture(t);
  f.chooseFirstThree();
  f.press("option-send", { key: "Enter" });
  let tree = await f.settle();
  const trim = byId(f.h, tree, "option-limit-trim");
  const anyway = byId(f.h, tree, "option-limit-send-anyway");
  assert.equal(typeof trim.props.onFocus, "function");
  trim.props.onFocus();
  tree = f.draw();
  assert.equal(byId(f.h, tree, "option-limit-trim").props.style[1].outlineStyle, "solid");
  assert.equal(byId(f.h, tree, "option-limit-send-anyway").props.style[1].outlineStyle, "none");
  byId(f.h, tree, "option-limit-send-anyway").props.onFocus();
  tree = f.draw();
  assert.equal(byId(f.h, tree, "option-limit-send-anyway").props.style[1].outlineStyle, "solid");
  assert.equal(byId(f.h, tree, "option-limit-trim").props.style[1].outlineStyle, "none");

  const ids = f.h.nodes(tree, node => typeof node.props.testID === "string").map(node => node.props.testID);
  assert.ok(ids.indexOf("option-limit-trim") < ids.indexOf("option-limit-send-anyway"));
  assert.ok(ids.indexOf("option-limit-send-anyway") < ids.indexOf("option-send"));
});

test("the override confirmation takes focus on keyboard and shows a ring on both buttons", async t => {
  const f = fixture(t);
  f.chooseFirstThree();
  f.press("option-send", { key: "Enter" });
  await f.settle();
  f.focusCalls.length = 0;
  f.press("option-limit-send-anyway", { key: "Enter" });
  let tree = await f.settle();
  assert.equal(byId(f.h, tree, "option-limit-confirm-text").props.children, "Send more than the limit?");
  assert.deepEqual(f.focusCalls, [["option-limit-confirm", { preventScroll: true }]]);
  const confirm = byId(f.h, tree, "option-limit-confirm");
  assert.equal(confirm.props.style[1].outlineStyle, "solid");
  assert.equal(typeof byId(f.h, tree, "option-limit-cancel").props.onFocus, "function");
  byId(f.h, tree, "option-limit-cancel").props.onFocus();
  tree = f.draw();
  assert.equal(byId(f.h, tree, "option-limit-cancel").props.style[1].outlineStyle, "solid");
  assert.equal(byId(f.h, tree, "option-limit-confirm").props.style[1].outlineStyle, "none");
  const ids = f.h.nodes(tree, node => typeof node.props.testID === "string").map(node => node.props.testID);
  assert.ok(ids.indexOf("option-limit-confirm") < ids.indexOf("option-limit-cancel"));
  assert.ok(ids.indexOf("option-limit-cancel") < ids.indexOf("option-send"));
});

test("cancelling the override returns keyboard focus to Send without sending", async t => {
  const f = fixture(t);
  f.chooseFirstThree();
  f.press("option-send", { key: "Enter" });
  await f.settle();
  f.press("option-limit-send-anyway", { key: "Enter" });
  await f.settle();
  f.focusCalls.length = 0;
  f.press("option-limit-cancel", { key: "Enter" });
  const tree = await f.settle();
  assert.equal(byId(f.h, tree, "option-limit-confirm-text"), undefined);
  assert.equal(byId(f.h, tree, "option-multi-limit-over"), undefined);
  assert.deepEqual(f.focusCalls, [["option-send", { preventScroll: true }]]);
  assert.equal(byId(f.h, tree, "option-send").props.style[1].outlineStyle, "solid");
  assert.equal(f.s.getOptionSessionAt("a", 10).choices[0], "A,B,C");
});

test("the over-cap hint tells screen readers that another pick asks before sending in all three languages", t => {
  const expected = {
    en: "At most 2 per answer. Picking one more asks before sending.",
    "zh-CN": "最多选 2 项。再多选会在发送前确认。",
    ja: "最大 2 つまで選べます。超えて選ぶと送信前に確認します。",
  };
  for (const [locale, hint] of Object.entries(expected)) {
    const f = fixture(t, { locale });
    f.press("option-row-A", POINTER);
    f.press("option-row-B", POINTER);
    const tree = f.draw();
    assert.equal(byId(f.h, tree, "option-row-C").props.accessibilityHint, hint, locale);
  }
});
