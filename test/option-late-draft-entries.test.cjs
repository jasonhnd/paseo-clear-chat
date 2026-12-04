const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Q1 starts Multiple (its wording says "Select all that apply"); Q2 stays single.
const reply = `1) Which checks should run before the release? Select all that apply.
A Build
B Lint
C Tests

2) Ship now?
A Yes
B No

Reply with a letter for each.`;

function fixture(t) {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  let armed = false;
  const drafts = new Map();
  s.setAnswerDraftStore({
    read: key => { if (!armed) throw new Error("draft store not ready"); return drafts.get(key); },
    write: () => {},
    clear: () => {},
  });
  t.after(() => s.setAnswerDraftStore(null));
  return {
    s,
    begin() { armed = false; drafts.clear(); },
    arm(agentId, at, draft) { drafts.set(s.answerDraftKey(agentId, at), draft); armed = true; },
    deliver(agentId, at) { s.publishAssistantReply(agentId, { at: at + 1, text: "later" }); },
    card(agentId, at = 10) { return s.getOptionSessionAt(agentId, at); },
  };
}

// One row per entry that empties or rewrites a question's answer. The draft was saved
// before the reader acted and arrives afterwards; it must not paint the old answer back
// on the question the reader changed, while untouched questions still restore.
const rows = [
  {
    name: "unticking the last checkbox",
    agent: "u",
    act(s) {
      s.choose("u", 0, "C", 10);
      s.choose("u", 0, "C", 10);
    },
    draft: { choices: { 0: "C", 1: "A" }, multi: { 0: true } },
    check(card) {
      assert.equal(card.choices[0], undefined, "the cleared question stays empty");
      assert.equal(card.choices[1], "A", "an untouched question is still restored");
    },
  },
  {
    name: "clearChoice",
    agent: "c",
    act(s) {
      s.choose("c", 0, "C", 10);
      s.clearChoice("c", 0, 10);
    },
    draft: { choices: { 0: "C", 1: "A" }, multi: { 0: true } },
    check(card) {
      assert.equal(card.choices[0], undefined);
      assert.equal(card.choices[1], "A");
    },
  },
  {
    name: "opening the written answer",
    agent: "o",
    act(s) {
      s.choose("o", 0, "C", 10);
      s.openCustom("o", 0, 10);
    },
    draft: { choices: { 0: "C", 1: "A" }, multi: { 0: true } },
    check(card) {
      assert.equal(card.choices[0], undefined, "a late draft must not reselect the option");
      assert.equal(card.choices[1], "A");
      assert.equal(card.customOpen[0], true);
    },
  },
  {
    name: "editing a confirmed written answer",
    agent: "e",
    act(s) {
      s.openCustom("e", 0, 10);
      s.setCustomDraft("e", 0, "own words", 10);
      s.confirmCustom("e", 0, 10);
      s.setCustomDraft("e", 0, "own words revised", 10);
    },
    draft: { choices: { 0: "C", 1: "A" }, multi: {} },
    check(card) {
      assert.equal(card.choices[0], undefined);
      assert.equal(card.customConfirmed[0], undefined, "the old confirmation is gone");
      assert.equal(card.choices[1], "A");
    },
  },
  {
    name: "turning Multiple off while no letter is chosen",
    agent: "n",
    act(s) {
      s.toggleMulti("n", 0, 10);
    },
    draft: { choices: { 0: "A,C", 1: "A" }, multi: { 0: true } },
    check(card) {
      assert.equal(card.choices[0], undefined, "a late draft must not paint the run back");
      assert.notEqual(card.multi[0], true, "the switch stays off");
      assert.equal(card.choices[1], "A", "an untouched question is still restored");
    },
  },
  {
    name: "turning Multiple off",
    agent: "m",
    act(s) {
      s.choose("m", 0, "A", 10);
      s.choose("m", 0, "C", 10);
      s.toggleMulti("m", 0, 10);
    },
    draft: { choices: { 0: "A,C", 1: "A" }, multi: { 0: true } },
    check(card) {
      assert.equal(card.choices[0], "A", "the single answer the reader kept stays");
      assert.notEqual(card.multi[0], true, "a late draft must not switch Multiple back on");
      assert.equal(card.choices[1], "A");
    },
  },
  {
    name: "choosing a different single answer",
    agent: "s",
    act(s) {
      s.choose("s", 1, "A", 10);
      s.choose("s", 1, "B", 10);
    },
    draft: { choices: { 1: "A" }, multi: { 1: true } },
    check(card) {
      assert.equal(card.choices[1], "B", "the later answer wins");
      assert.notEqual(card.multi[1], true, "a late draft must not switch Multiple on");
    },
  },
  {
    name: "confirming a written answer",
    agent: "w",
    act(s) {
      s.openCustom("w", 0, 10);
      s.setCustomDraft("w", 0, "own words", 10);
      s.confirmCustom("w", 0, 10);
    },
    draft: { choices: { 0: "C", 1: "A" }, multi: {} },
    check(card) {
      assert.equal(card.choices[0], "D", "the confirmed written answer stays");
      assert.equal(card.customConfirmed[0], "own words");
      assert.equal(card.choices[1], "A");
    },
  },
  {
    name: "undoing a send hold",
    agent: "z",
    act(s) {
      s.choose("z", 0, "A", 10);
      s.startSendHold("z", 10, 60_000);
      s.cancelSendHold("z", 10);
    },
    draft: { choices: { 0: "C", 1: "B" }, multi: { 0: true } },
    check(card) {
      assert.equal(card.choices[0], "A", "Undo keeps the reader's answer");
      assert.equal(card.choices[1], "B", "an untouched question is still restored");
    },
  },
];

test("a failed draft read and an ordinary message keep the saved answer for Continue", async t => {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  let blocked = false;
  const drafts = new Map();
  s.setAnswerDraftStore({
    read: key => { if (blocked) throw new Error("draft write in flight"); return drafts.get(key); },
    write: (key, value) => { drafts.set(key, value); },
    clear: key => { drafts.delete(key); },
  });
  t.after(() => s.setAnswerDraftStore(null));
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  s.publishAssistantReply("lost", { at: 10, text: reply });
  s.choose("lost", 0, "A", 10);
  await sleep(450); // the card's 400 ms draft write
  assert.deepEqual(drafts.get(s.answerDraftKey("lost", 10))?.choices, { 0: "A" });

  blocked = true;
  s.publishUserMessage("lost", 11, "hello");
  let card = s.getOptionSessionAt("lost", 10);
  assert.equal(card.followupStatus, "unsafe");
  assert.equal(card.readOnly, true);
  assert.equal(card.choices[0], "A", "the local snapshot survives the unread state");

  blocked = false;
  s.publishAssistantReply("lost", { at: 12, text: "later" });
  card = s.getOptionSessionAt("lost", 10);
  assert.equal(card.followupStatus, "waiting");
  assert.equal(card.choices[0], "A", "the saved answer is still in the card");

  assert.equal(await s.resumeAnswerDraft("lost", 10), true);
  card = s.getOptionSessionAt("lost", 10);
  assert.equal(card.readOnly, false);
  assert.equal(card.choices[0], "A", "Continue opens with the answer the draft still holds");
  assert.deepEqual(drafts.get(s.answerDraftKey("lost", 10))?.choices, { 0: "A" });
});

test("a late draft cannot paint back any question the reader cleared or rewrote", t => {
  const f = fixture(t);
  for (const row of rows) {
    f.begin();
    f.s.publishAssistantReply(row.agent, { at: 10, text: reply });
    row.act(f.s);
    const before = f.card(row.agent);
    f.arm(row.agent, 10, {
      schema: 1,
      choices: row.draft.choices,
      customDrafts: {},
      customOpen: {},
      activeQuestion: 0,
      ...(Object.keys(row.draft.multi).length ? { multi: row.draft.multi } : {}),
    });
    f.deliver(row.agent, 10);
    const after = f.card(row.agent);
    assert.ok(after, row.name);
    row.check(after, before);
    assert.equal(after.readOnly, false, `${row.name}: the card stays editable`);
  }
});
