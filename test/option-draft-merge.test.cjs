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

function fixture(t, drafts = new Map()) {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: false } });
  t.after(() => { h.unmount(); h.dispose(); });
  const s = h.load("client/option-session.ts");
  const control = { blocked: true, reads: 0, writes: 0 };
  s.setAnswerDraftStore({
    read: key => { control.reads++; if (control.blocked) throw new Error("draft store not ready"); return drafts.get(key); },
    write: (key, value) => { control.writes++; drafts.set(key, value); },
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

test("switching Multiple off rejects an unseen run on the card, in storage and after reload", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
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

  t.mock.timers.tick(400);
  await flush();
  assert.deepEqual(f.drafts.get(f.key()).choices, {});
  assert.equal(f.drafts.get(f.key()).multi[0], false);
  const reloaded = fixture(t, f.drafts);
  reloaded.control.blocked = false;
  reloaded.s.publishAssistantReply("a", { at: 10, text: reply });
  assert.deepEqual(reloaded.s.getOptionSessionAt("a", 10).choices, {});
  assert.equal(reloaded.s.getOptionSessionAt("a", 10).multi[0], false);
});

test("an explicit clear only deletes the targeted answer", async t => {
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

const flush = () => new Promise(setImmediate);

for (const [name, queue] of [["ordinary", false], ["queue", true]]) {
  test(`a replacement reply cannot inherit an old draft on the ${name} card`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture(t);
    const replacement = reply.replace("Which region?", "Which backup?");
    f.control.blocked = false;
    f.drafts.set(f.key(), {
      ...draft({ 1: "B" }, { 1: true }), replyText: reply,
      customDrafts: { 1: "Old note" }, customOpen: { 1: true },
    });
    f.s.publishAssistantReply("a", { at: 10, text: replacement }, queue);
    assert.deepEqual(f.s.getOptionSessionAt("a", 10).choices, {});

    f.s.choose("a", 0, "A");
    t.mock.timers.tick(400);
    await flush();
    const saved = f.drafts.get(f.key());
    assert.deepEqual(saved.choices, { 0: "A" }, "only the replacement reply's answer is saved");
    assert.equal(saved.replyText, replacement);
    assert.deepEqual(saved.customDrafts, {});
    assert.equal(saved.customOpen[1], undefined);
    assert.equal(saved.multi?.[1], undefined);

    const reloaded = fixture(t, f.drafts);
    reloaded.control.blocked = false;
    reloaded.s.publishAssistantReply("a", { at: 10, text: replacement }, queue);
    assert.equal(reloaded.s.partialAnswerText("a", 10), "1A");
  });
}

test("a late legacy draft merged by an ordinary card stays unbound", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  f.control.blocked = false;
  f.s.publishAssistantReply("a", { at: 10, text: reply });
  f.drafts.set(f.key(), draft({ 1: "B" }));
  f.s.choose("a", 0, "A");
  t.mock.timers.tick(400);
  await flush();
  const saved = f.drafts.get(f.key());
  assert.deepEqual(saved.choices, { 0: "A", 1: "B" });
  assert.equal(saved.replyText, undefined, "a write must not certify an anonymous answer");

  const reloaded = fixture(t, f.drafts);
  reloaded.control.blocked = false;
  reloaded.s.publishAssistantReply("a", { at: 10, text: reply }, true);
  assert.deepEqual(reloaded.s.getOptionSessionAt("a", 10).choices, {});
});

for (const [name, storedReply, expected] of [
  ["merges the same reply", reply, { 0: "A", 1: "B" }],
  ["rejects a different reply", reply.replace("Which region?", "Which backup?"), { 0: "A" }],
]) {
  test(`a revision-checked draft write ${name} after a conflict`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let values = { preferences: {}, legacyMigrated: true, answerDrafts: {} };
    let revision = 0;
    let writes = 0;
    const rpc = async (contract, input) => {
      if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values: structuredClone(values) };
      assert.equal(input.revision, String(revision));
      if (++writes === 1) {
        values.answerDrafts[key] = { ...draft({ 1: "B" }), replyText: storedReply };
        return { status: "conflict", revision: String(++revision) };
      }
      values = structuredClone(input.values);
      return { status: "saved", revision: String(++revision), values: structuredClone(values) };
    };
    const h = createToolHarness("web", { presentationHost: { rpc }, mountClient: false });
    const p = h.load("client/preferences.ts");
    const s = h.load("client/option-session.ts");
    t.after(() => { s.setAnswerDraftStore(null); h.unmount(); h.dispose(); });
    await p.initializeEnhancerPreferences(rpc);
    s.setAnswerDraftStore({ read: p.getStoredAnswerDraft, write: p.storeAnswerDraft, mergeOnWrite: true });
    const key = s.answerDraftKey("a", 10);
    s.publishAssistantReply("a", { at: 10, text: reply });
    s.choose("a", 0, "A");
    t.mock.timers.tick(400);
    await flush();
    assert.equal(writes, 2);
    assert.deepEqual(values.answerDrafts[key]?.choices, expected);
    assert.equal(values.answerDrafts[key]?.replyText, reply);
  });
}

test("an ordinary follow-up keeps an unsaved answer after the read retry budget expires", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { s, control, drafts, key } = fixture(t);
  const card = () => s.getOptionSessionAt("a", 10);
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.choose("a", 0, "A");
  t.mock.timers.tick(400);
  s.publishUserMessage("a", 11, "Please keep the logs.");
  assert.deepEqual(card().choices, { 0: "A" });
  assert.equal(card().followupStatus, "unsafe");
  assert.equal(card().readOnly, true);

  for (let retry = 0; retry < 9; retry++) t.mock.timers.tick(200);
  const reads = control.reads;
  t.mock.timers.tick(1000);
  assert.equal(control.reads, reads, "no ongoing read loop");
  assert.equal(control.writes, 0, "no blind write");
  assert.equal(drafts.get(key()), undefined);

  control.blocked = false;
  s.publishUserMessage("a", 12, "Keep the traces as well.");
  assert.equal(card().followupStatus, "unsafe", "a readable absence is not Ended while there are unsaved edits");
  assert.deepEqual(card().choices, { 0: "A" });
  t.mock.timers.tick(0);
  await flush();
  assert.deepEqual(drafts.get(key()).choices, { 0: "A" });
  assert.equal(card().followupStatus, "waiting");
  assert.equal(await s.resumeAnswerDraft("a", 10), true);
  assert.deepEqual(card().choices, { 0: "A" });
});

for (const clickBeforeSave of [false, true]) {
  test(`Continue applies the merged draft when clicked ${clickBeforeSave ? "during" : "after"} a queued save`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { s, drafts, control, key } = fixture(t);
    const card = () => s.getOptionSessionAt("a", 10);
    drafts.set(key(), draft({ 1: "B" }));
    s.publishAssistantReply("a", { at: 10, text: reply });
    s.choose("a", 0, "A");
    s.publishUserMessage("a", 11, "Please keep the logs.");
    assert.equal(card().followupStatus, "waiting");
    assert.deepEqual(card().choices, { 0: "A" });
    const click = clickBeforeSave ? s.resumeAnswerDraft("a", 10) : null;
    t.mock.timers.tick(400); // the first write-time read still fails
    control.blocked = false;
    t.mock.timers.tick(200);
    await flush();
    assert.deepEqual(drafts.get(key()).choices, { 0: "A", 1: "B" });
    if (!clickBeforeSave) {
      assert.equal(card().readOnly, true);
      assert.deepEqual(card().choices, { 0: "A", 1: "B" }, "the waiting card reconciles the saved answers");
    }
    assert.equal(await (click ?? s.resumeAnswerDraft("a", 10)), true);
    assert.equal(card().readOnly, false);
    assert.equal(s.answerText("a", 10), "1A 2B");
  });
}

test("a failed host save does not prevent the next edit from saving against the fresh draft", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let values = { preferences: {}, legacyMigrated: true, answerDrafts: {} };
  let revision = 0;
  let fail = true;
  let writes = 0;
  const rpc = async (contract, input) => {
    if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values: structuredClone(values) };
    writes++;
    if (fail) throw new Error("host write failed");
    assert.equal(input.revision, String(revision));
    values = structuredClone(input.values);
    return { status: "saved", revision: String(++revision), values: structuredClone(values) };
  };
  const h = createToolHarness("web", { presentationHost: { rpc }, mountClient: false });
  const p = h.load("client/preferences.ts");
  const s = h.load("client/option-session.ts");
  t.after(() => { s.setAnswerDraftStore(null); h.unmount(); h.dispose(); });
  await p.initializeEnhancerPreferences(rpc);
  s.setAnswerDraftStore({ read: p.getStoredAnswerDraft, write: p.storeAnswerDraft, clear: p.clearStoredAnswerDraft });
  const key = s.answerDraftKey("a", 10);
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.choose("a", 0, "A");
  t.mock.timers.tick(400);
  await flush();
  assert.equal(writes, 1);
  assert.throws(() => p.getStoredAnswerDraft(key), "a failed save invalidates the cache");

  fail = false;
  values.answerDrafts[key] = draft({ 1: "B" });
  revision++;
  s.toggleMulti("a", 0);
  t.mock.timers.tick(400);
  await flush();
  assert.equal(writes, 2);
  assert.deepEqual(values.answerDrafts[key].choices, { 0: "A", 1: "B" }, "recovery merges the failed edit with the fresh host draft");
  assert.equal(values.answerDrafts[key].multi[0], true);
  assert.deepEqual(p.getStoredAnswerDraft(key).choices, { 0: "A", 1: "B" });
});

test("a local run is written and restored with its local Multiple mode", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  const multipleReply = reply.replace("Which storage?", "Which storage? Select all that apply.");
  f.drafts.set(f.key(), draft({ 0: "A,B", 1: "B" }, { 0: false }));
  f.s.publishAssistantReply("a", { at: 10, text: multipleReply });
  f.s.choose("a", 0, "A");
  f.s.choose("a", 0, "B");
  f.control.blocked = false;
  f.s.publishAssistantReply("a", { at: 11, text: "Later." });
  assert.deepEqual(f.s.getOptionSessionAt("a", 10).choices, { 0: "A,B", 1: "B" });
  t.mock.timers.tick(400);
  await flush();
  assert.deepEqual(f.drafts.get(f.key()).choices, { 0: "A,B", 1: "B" });
  assert.equal(f.drafts.get(f.key()).multi[0], true);
  const reloaded = fixture(t, f.drafts);
  reloaded.control.blocked = false;
  reloaded.s.publishAssistantReply("a", { at: 10, text: multipleReply });
  assert.deepEqual(reloaded.s.getOptionSessionAt("a", 10).choices, { 0: "A,B", 1: "B" });
  assert.equal(reloaded.s.getOptionSessionAt("a", 10).multi[0], true);
});
