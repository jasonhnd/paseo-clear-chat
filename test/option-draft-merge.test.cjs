const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Two questions, so one can be answered locally while another answer is stored.
const reply = `1) Which storage?
A Server
B File

2) Which region?
A Tokyo
B Osaka

Reply with a letter for each.`;

const draft = (choices, multi) => ({
  schema: 1,
  choices,
  customDrafts: {},
  customOpen: {},
  activeQuestion: 0,
  ...(multi ? { multi } : {}),
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture(t) {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: false } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const drafts = new Map();
  const control = { blocked: true };
  s.setAnswerDraftStore({
    read: key => { if (control.blocked) throw new Error("draft store not ready"); return drafts.get(key); },
    write: (key, value) => { drafts.set(key, value); },
    clear: key => { drafts.delete(key); },
  });
  t.after(() => s.setAnswerDraftStore(null));
  return { h, s, drafts, control, key: () => s.answerDraftKey("a", 10) };
}

test("a queued draft write keeps an answer saved before the read failed", async t => {
  const f = fixture(t);
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  // Q2 was saved earlier, but this client cannot read the draft yet.
  f.drafts.set(f.key(), draft({ 1: "B" }));
  f.s.choose("a", 0, "A");
  await sleep(500); // the first write attempt cannot read the saved draft
  assert.equal(f.drafts.get(f.key())?.choices[1], "B", "the untouched saved answer is not replaced by the queued write");

  f.control.blocked = false;
  f.s.publishAssistantReply("a", { at: 12, text: "Later." });
  const card = f.s.getOptionSessionAt("a", 10);
  assert.deepEqual(card.choices, { 0: "A", 1: "B" }, "the card shows the local answer and the restored one");
  await sleep(500); // the deferred write retries once the store answers
  assert.deepEqual(f.drafts.get(f.key())?.choices, { 0: "A", 1: "B" }, "the merged draft keeps both answers");

  // A fresh client, standing in for a reload, reads both answers back.
  const h2 = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: false } });
  t.after(() => { h2.unmount(); h2.dispose(); });
  const s2 = h2.load("client/option-session.ts");
  s2.setAnswerDraftStore({
    read: key => f.drafts.get(key),
    write: (key, value) => { f.drafts.set(key, value); },
    clear: key => { f.drafts.delete(key); },
  });
  t.after(() => s2.setAnswerDraftStore(null));
  s2.publishAssistantReply("a", { at: 10, text: reply });
  assert.deepEqual(s2.getOptionSessionAt("a", 10).choices, { 0: "A", 1: "B" }, "a reload restores both answers");
});

test("turning Multiple on keeps a saved single answer", async t => {
  const f = fixture(t);
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.drafts.set(f.key(), draft({ 0: "A" })); // Q1 A saved, unreadable at first
  f.s.toggleMulti("a", 0);
  assert.equal(f.s.getOptionSessionAt("a", 10).multi[0], true);

  f.control.blocked = false;
  f.s.publishAssistantReply("a", { at: 11, text: "Later." });
  const card = f.s.getOptionSessionAt("a", 10);
  assert.equal(card.choices[0], "A", "the saved single answer comes back under Multiple");
  assert.equal(card.multi[0], true, "the switch the reader turned on stays on");
  assert.equal(card.readOnly, false);

  await sleep(500);
  assert.equal(f.drafts.get(f.key())?.choices[0], "A", "the switch edit does not write the saved answer away");
  assert.equal(f.drafts.get(f.key())?.multi?.[0], true, "the explicit switch value is stored");
});

test("a late run cannot come back after the reader switched Multiple off", async t => {
  const f = fixture(t);
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.s.toggleMulti("a", 0); // single -> multiple, no local letter
  f.s.toggleMulti("a", 0); // multiple -> single, still no local letter
  // The draft saved before the reader acted still says A,C with the switch on.
  const before = f.s.getOptionSessionAt("a", 10);
  assert.equal(before.choices[0], undefined);
  f.drafts.set(f.key(), draft({ 0: "A,C" }, { 0: true }));
  f.control.blocked = false;
  f.s.publishAssistantReply("a", { at: 11, text: "Later." });
  const card = f.s.getOptionSessionAt("a", 10);
  assert.equal(card.choices[0], undefined, "the late run is not painted back");
  assert.notEqual(card.multi[0], true, "the switch stays off");
});

test("an explicit clear is the only thing that deletes a stored answer", async t => {
  const f = fixture(t);
  f.control.blocked = false;
  f.drafts.set(f.key(), draft({ 0: "A", 1: "B" }));
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  assert.deepEqual(f.s.getOptionSessionAt("a", 10).choices, { 0: "A", 1: "B" });
  f.s.clearChoice("a", 0);
  await sleep(500);
  assert.deepEqual(f.drafts.get(f.key())?.choices, { 1: "B" }, "only the cleared question leaves the draft");
  assert.deepEqual(f.s.getOptionSessionAt("a", 10).choices, { 1: "B" });
});
