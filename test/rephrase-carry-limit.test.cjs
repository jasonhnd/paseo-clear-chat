const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// A restatement can bring a longer run onto a card whose wording now states a cap. The
// card must keep the first letters at the moment they arrive and say so, the same way a
// restored draft does, instead of showing three ticks beside "At most 2 per answer".

const OLD_CARD = `1) Which files should we refactor? Select all that apply.
A src/app.ts
B src/db.ts
C src/ui.ts
D src/util.ts

Reply with the letters.`;

// Same question text and same option texts; only a trailing instruction adds the cap.
const CAPPED_CARD = `1) Which files should we refactor? Select all that apply.
A src/app.ts
B src/db.ts
C src/ui.ts
D src/util.ts

Pick up to two files.
Reply with the letters.`;

const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function fixture(t) {
  const h = createToolHarness("web", { agents: { a: { status: "idle" } } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const sent = [];
  s.setOptionSender(async (agentId, text) => { sent.push({ agentId, text }); });
  s.publishAssistantReply("a", { at: 10, text: OLD_CARD });
  const draw = at => h.draw({ type: Card, props: { agentId: "a", at, tokens: h.tokens } }, "card");
  return { h, s, Card, sent, draw };
}

test("carrying three ticks onto a card capped at two keeps the first two and says so", async t => {
  const { h, s, draw } = fixture(t);
  s.choose("a", 0, "A");
  s.choose("a", 0, "B");
  s.choose("a", 0, "C");
  assert.equal(s.getOptionSessionAt("a", 10).choices[0], "A,B,C", "precondition: the old card has no cap");

  const result = await s.sendRephraseRequest("a", 10, "", "en");
  assert.equal(result.ok, true, JSON.stringify(result));
  s.publishUserMessage("a", 11, result.text);
  s.publishAssistantReply("a", { at: 20, text: CAPPED_CARD });

  const next = s.getOptionSessionAt("a", 20);
  assert.equal(next.set.questions[0].maxChoices, 2, "precondition: the new wording states a cap");
  assert.equal(next.choices[0], "A,B", "the carried run is cut to the cap on arrival");
  assert.equal(next.limitNotices?.[0], "trimmed", "the cut is reported, not silent");
  assert.deepEqual(next.rephrase.carried.map(entry => [entry.number, entry.letters]), [[1, ["A", "B"]]]);
  assert.deepEqual(s.overLimitQuestions("a", 20), [], "nothing is left over the cap for Send to warn about");

  let tree = draw(20);
  assert.match(h.text(byId(h, tree, "option-multi-limit")), /At most 2 per answer/);
  assert.match(h.text(byId(h, tree, "option-multi-limit-trimmed")), /Kept the first 2/);
  assert.match(h.text(byId(h, tree, "option-send")), /1A,B\b/);
});

test("a carried run that fits the cap is left alone", async t => {
  const { s } = fixture(t);
  s.choose("a", 0, "B");
  s.choose("a", 0, "A");
  const result = await s.sendRephraseRequest("a", 10, "", "en");
  s.publishUserMessage("a", 11, result.text);
  s.publishAssistantReply("a", { at: 20, text: CAPPED_CARD });

  const next = s.getOptionSessionAt("a", 20);
  assert.equal(next.choices[0], "A,B", "both letters arrive, in option order");
  assert.equal(next.limitNotices, undefined, "no trim notice when nothing was cut");
});
