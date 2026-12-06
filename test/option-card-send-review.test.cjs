const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Four questions, one card. The review line names each answer with the option's own text,
// so a letter alone cannot hide the wrong pick.
const reply = `1) Which storage?
A Server
B File

2) Which region?
A Tokyo
B Osaka

3) Ship now?
A Yes
B No

4) Which window?
A Morning
B Evening

Reply with a letter for each.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];

function cardFixture(t, extra = {}) {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true }, ...extra });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  const draw = (props = {}) => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, ...props } });
  return { h, s, draw };
}

// Document order, so "above the send button" is a fact of the tree and not a guess.
function flat(tree) {
  const out = [];
  const walk = node => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== "object") return;
    out.push(node);
    walk(node.props?.children);
  };
  walk(tree);
  return out;
}

test("a fully answered card lists every answer with its option text above the send button", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  const tree = draw();
  const review = byId(h, tree, "option-send-review");
  assert.ok(review, "the card shows what it is about to send");
  const line = byId(h, tree, "option-send-review-text");
  assert.ok(line, "the review keeps its own text node");
  assert.equal(h.text(line), "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 B Evening");
  assert.equal(line.props.numberOfLines, 2, "the review takes at most two lines until expanded");
  assert.equal(line.props.ellipsizeMode, "tail");
  const nodes = flat(tree);
  const reviewAt = nodes.indexOf(review);
  const sendAt = nodes.indexOf(byId(h, tree, "option-send"));
  assert.ok(reviewAt >= 0 && sendAt >= 0);
  assert.ok(reviewAt < sendAt, "the review sits above the send button");
  assert.equal(review.props.accessibilityRole, "button");
  assert.equal(review.props.accessibilityState.expanded, false);
  assert.equal(review.props.accessibilityLabel, "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 B Evening",
    "a screen reader hears every answer even while the line is clamped");
});

test("an empty card has no review line", t => {
  const { h, draw } = cardFixture(t);
  assert.equal(byId(h, draw(), "option-send-review"), undefined);
});

test("a partial card names only the answers a partial send would carry", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 2, "B");
  const tree = draw();
  const line = byId(h, tree, "option-send-review-text");
  assert.equal(h.text(line), "Sending: Q1 A Server · Q3 B No", "no unanswered question is previewed as sent");
  assert.doesNotMatch(h.text(line), /Q2|Q4/);
  assert.equal(h.text(byId(h, tree, "option-partial-note")), "Not answered: Q2, Q4",
    "the unanswered note keeps its own line");
});

test("a written answer shows its body and an option note stays in parentheses", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "B");
  s.setNote("a", 0, "cheap");
  s.openCustom("a", 1);
  s.setCustomDraft("a", 1, "Osaka or Kyoto");
  assert.equal(s.confirmCustom("a", 1), "confirmed");
  const line = byId(h, draw(), "option-send-review-text");
  assert.equal(h.text(line), "Sending: Q1 B File (cheap) · Q2 C Osaka or Kyoto");
});

test("a written answer still being typed is previewed as it will be sent", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "A");
  s.choose("a", 2, "A");
  s.openCustom("a", 3);
  s.setCustomDraft("a", 3, "  Sunset hours  ");
  const line = byId(h, draw(), "option-send-review-text");
  assert.equal(h.text(line), "Sending: Q1 A Server · Q2 A Tokyo · Q3 A Yes · Q4 C Sunset hours",
    "the draft is what Send will carry, so the review names it");
});

test("the review stays visible next to the five-second countdown", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  assert.equal(s.startSendHold("a", 10, 5000), true);
  const tree = draw();
  assert.ok(byId(h, tree, "option-send-hold"), "precondition: the countdown replaced Send");
  assert.equal(byId(h, tree, "option-send"), undefined);
  const line = byId(h, tree, "option-send-review-text");
  assert.ok(line, "the countdown still shows what will leave");
  assert.equal(h.text(line), "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 B Evening");
  const nodes = flat(tree);
  assert.ok(nodes.indexOf(byId(h, tree, "option-send-review")) < nodes.indexOf(byId(h, tree, "option-send-hold")),
    "the review sits above the countdown row");
  assert.equal(s.cancelSendHold("a", 10), true);
});

test("pressing the review expands it and pressing again collapses it", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  let tree = draw();
  assert.equal(byId(h, tree, "option-send-review-text").props.numberOfLines, 2);
  byId(h, tree, "option-send-review").props.onPress();
  tree = draw();
  assert.equal(byId(h, tree, "option-send-review-text").props.numberOfLines, undefined, "the expanded line is not clamped");
  assert.equal(byId(h, tree, "option-send-review").props.accessibilityState.expanded, true);
  byId(h, tree, "option-send-review").props.onPress();
  tree = draw();
  assert.equal(byId(h, tree, "option-send-review-text").props.numberOfLines, 2);
  assert.equal(byId(h, tree, "option-send-review").props.accessibilityState.expanded, false);
});

test("the queue card shows the same review above its send button", t => {
  const { h, s, draw } = cardFixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  const queue = { title: "Which plan", send: async () => {}, isCurrent: () => true };
  const tree = draw({ surface: "queue", queue });
  const footer = byId(h, tree, "answer-queue-footer");
  assert.ok(footer, "precondition: the queue footer is drawn");
  const line = byId(h, tree, "option-send-review-text");
  assert.ok(line, "the queue card names its answers too");
  assert.equal(h.text(line), "Sending: Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 B Evening");
  const nodes = flat(tree);
  assert.ok(nodes.indexOf(byId(h, tree, "option-send-review")) < nodes.indexOf(byId(h, tree, "option-send")),
    "the review sits above the queue's send button");
});

test("every locale names the review line and its expand state", () => {
  const expected = {
    en: {
      sendReview: "Sending: {{answers}}",
      sendReviewExpand: "Show all answers",
      sendReviewCollapse: "Show fewer answers",
    },
    "zh-CN": {
      sendReview: "将发送：{{answers}}",
      sendReviewExpand: "展开全部答案",
      sendReviewCollapse: "收起答案",
    },
    ja: {
      sendReview: "送信予定：{{answers}}",
      sendReviewExpand: "すべての回答を表示",
      sendReviewCollapse: "回答を折りたたむ",
    },
  };
  for (const [locale, keys] of Object.entries(expected)) {
    const card = require(`../client/locales/${locale}.json`).answerCard;
    for (const [key, value] of Object.entries(keys)) assert.equal(card[key], value, `${locale} ${key}`);
  }
});

test("the review renders in the locale's own wording", t => {
  const { h, s, draw } = cardFixture(t, { locale: "zh-CN" });
  s.choose("a", 0, "A");
  s.choose("a", 1, "B");
  s.choose("a", 2, "A");
  s.choose("a", 3, "B");
  assert.equal(h.text(byId(h, draw(), "option-send-review-text")),
    "将发送：Q1 A Server · Q2 B Osaka · Q3 A Yes · Q4 B Evening");
});
