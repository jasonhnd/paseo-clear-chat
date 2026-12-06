const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The card can open the reply it came from. The question parser deliberately keeps only
// the lines between a question and its first option, so the paragraphs before the first
// question and after the last option never reach the card. The viewer shows the reply
// exactly as the host delivered it: no re-parse, no trimming.

const intro = "Two plans are on the table.";
const q1 = "1) Which plan?";
const q1Options = "A Fast but changes the API\nB Slower but keeps the API";
const q2 = "2) When should it land?";
const q2Options = "A This week\nB Next month";
const outro = "That is the whole trade-off.";
const replyText = [intro, "", q1, q1Options, "", q2, q2Options, "", outro].join("\n");

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, { platform = "web", locale = "en", width = 390 } = {}) {
  const h = createToolHarness(platform, {
    locale,
    width,
    agents: { a: { status: "idle" } },
    preferences: { showAnswerCard: true },
  });
  t.after(() => { h.unmount(); h.dispose(); });
  const session = h.load("client/option-session.ts");
  const contexts = h.load("client/answer-context.ts");
  const at = 20;
  session.publishAssistantReply("a", { at, text: replyText });
  contexts.publishCardContexts("a", contexts.buildCardContexts([
    { at: 1, type: "user_message", text: "Compare the two plans" },
    { at: 2, type: "tool_call", detail: { type: "shell" } },
    { at, type: "assistant_message", text: replyText },
  ]));
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const draw = () => h.draw({ type: Card, props: { agentId: "a", at, tokens: h.tokens } });
  const one = (id, tree) => byId(h, tree ?? draw(), id);
  const press = id => {
    const control = one(id);
    assert.ok(control, id);
    assert.equal(Boolean(control.props.disabled), false, id);
    control.props.onPress();
    return draw();
  };
  return { h, session, draw, one, press, current: () => session.getOptionSessionAt("a", at) };
}

test("the card offers the turn's reply next to the context lines", t => {
  const f = fixture(t);
  const button = f.one("option-reply-open");
  if (!button) console.error("DEBUG", JSON.stringify({
    session: !!f.current(),
    replyText: f.current()?.replyText?.slice(0, 20),
    ids: f.h.nodes(f.draw(), node => typeof node.props?.testID === "string").map(node => node.props.testID),
  }));
  assert.ok(button, "the reply button is missing");
  assert.equal(f.h.text(button), "Read this turn's reply");
  assert.equal(button.props.accessibilityRole, "button");
  assert.equal(button.props.accessibilityState.expanded, false);
  assert.ok(f.one("option-context-asked"), "the button is detached from the context block");
});

test("the viewer shows the whole reply, including paragraphs the card drops", t => {
  const f = fixture(t);
  const cardText = f.h.text(f.one("option-card"));
  assert.ok(!cardText.includes(intro), "the card itself should not carry the opening paragraphs");
  assert.ok(!cardText.includes(outro), "the card itself should not carry the closing paragraph");
  f.press("option-reply-open");
  const modal = f.h.nodes(f.draw(), node => node.type === "SDK.Modal")[0];
  assert.ok(modal, "the reply viewer did not open");
  assert.equal(modal.props.title, "This turn's reply");
  const body = f.one("option-reply-body");
  assert.ok(body, "the viewer body is missing");
  // Every line stays byte-for-byte, including the question and option text repeating.
  assert.equal(f.h.text(body), replyText);
});

test("closing the viewer keeps the choices, the draft and the current question", t => {
  const f = fixture(t);
  f.press("option-row-A");
  f.press("option-row-B");
  const before = f.current();
  assert.deepEqual(before.choices, { 0: "A", 1: "B" });
  assert.equal(before.activeQuestion, 1);
  f.press("option-reply-open");
  const open = f.current();
  assert.deepEqual(open.choices, before.choices, "opening the viewer changes the answers");
  assert.equal(open.activeQuestion, before.activeQuestion, "opening the viewer moves the card");
  const modal = f.h.nodes(f.draw(), node => node.type === "SDK.Modal")[0];
  modal.props.onOpenChange(false);
  const tree = f.draw();
  assert.equal(f.one("option-reply-body", tree), undefined, "the viewer stays mounted after closing");
  const after = f.current();
  assert.deepEqual(after.choices, before.choices);
  assert.equal(after.activeQuestion, before.activeQuestion);
  assert.equal(f.one("option-question-1", tree).props.accessibilityState.selected, true);
});

test("the viewer carries no answer controls", t => {
  const f = fixture(t);
  f.press("option-reply-open");
  const body = f.one("option-reply-body");
  assert.equal(f.h.nodes(body, node => node.props.testID === "option-send").length, 0);
  assert.equal(f.h.nodes(body, node => String(node.props.testID ?? "").startsWith("option-row-")).length, 0);
});

test("an answered read-only card still shows the turn's reply", async t => {
  const f = fixture(t);
  f.session.publishUserMessage("a", 21, "1A 2B");
  await settle();
  const session = f.current();
  assert.equal(session.readOnly, true);
  const button = f.one("option-reply-open");
  assert.ok(button, "a read-only card loses the reply button");
  f.press("option-reply-open");
  assert.ok(f.one("option-reply-body"), "a read-only card cannot open the reply");
});

test("the viewer is bounded on a wide window and full width on a phone", t => {
  const wide = fixture(t, { platform: "web", width: 1440 });
  wide.press("option-reply-open");
  assert.equal(wide.one("option-reply-body").props.style.maxWidth, 720);
  const phone = fixture(t, { platform: "ios", width: 390 });
  phone.press("option-reply-open");
  assert.equal(phone.one("option-reply-body").props.style.maxWidth, undefined);
});

test("the button and the title speak each language", t => {
  for (const [locale, open, title] of [
    ["zh-CN", "看这一轮原话", "这一轮它说的"],
    ["ja", "このターンの返信を読む", "このターンの返信"],
  ]) {
    const f = fixture(t, { locale });
    assert.equal(f.h.text(f.one("option-reply-open")), open);
    f.press("option-reply-open");
    const modal = f.h.nodes(f.draw(), node => node.type === "SDK.Modal")[0];
    assert.equal(modal.props.title, title);
  }
});
