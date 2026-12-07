const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// Per-question notes: paired brackets and notes frozen with the sent snapshot.
// 1. Only an unpaired bracket becomes the small form; a matched pair stays full-width.
// 2. A queued or sending snapshot freezes its notes with its letters: a reload must not
//    take the note from the host draft another client edited.

const two = `1) Where should the data live?
A Server
B File

2) When should we ship?
A Today
B Tomorrow

Reply with a letter for each.`;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture(t, drafts) {
  const h = createToolHarness("web", { width: 390, agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true } });
  const s = h.load("client/option-session.ts");
  if (drafts) s.setAnswerDraftStore({
    read: key => drafts[key],
    write: (key, value) => { drafts[key] = typeof value === "function" ? value(drafts[key]) : value; },
    clear: key => { delete drafts[key]; },
  });
  s.publishAssistantReply("a", { at: 10, text: two });
  t.after(() => { s.abortSendHolds(); s.setOptionSender(null); s.setAnswerDraftStore(null); h.unmount(); h.dispose(); });
  return { h, s };
}

test("a matched pair stays full-width when another bracket is unpaired", t => {
  const { s } = fixture(t);
  s.choose("a", 0, "B", 10, false);
  s.setNote("a", 0, "ref(a) (", 10);
  s.choose("a", 1, "A", 10);
  assert.equal(s.answerText("a", 10), "1B (ref（a） ﹙) 2A");
});

test("an unpaired close leaves an earlier pair full-width", t => {
  const { s } = fixture(t);
  s.choose("a", 0, "B", 10, false);
  s.setNote("a", 0, ") ref(a)", 10);
  s.choose("a", 1, "A", 10);
  assert.equal(s.answerText("a", 10), "1B (﹚ ref（a）) 2A");
});

test("a sending snapshot keeps its own note after a reload", async t => {
  const drafts = {};
  const first = fixture(t, drafts);
  first.s.choose("a", 0, "B", 10, false);
  first.s.setNote("a", 0, "旧注", 10);
  first.s.choose("a", 1, "A", 10);
  await sleep(800);
  const key = first.s.answerDraftKey("a", 10);
  assert.equal(drafts[key].notes["0"], "旧注", "the first client saved its note");

  const second = fixture(t, drafts);
  second.s.setNote("a", 0, "新注", 10);
  await sleep(800);
  assert.equal(drafts[key].notes["0"], "新注", "the other client saved a different note");

  // The first client sends the answer it already shows; the host draft still holds the
  // other note. The sender never settles, so the snapshot stays in flight.
  first.s.setOptionSender(() => new Promise(() => {}));
  void first.s.sendAnswer("a", 10);
  await sleep(200);
  assert.match(drafts[key].pendingSendText, /旧注/, "the pending text carries the note that was sent");
  assert.deepEqual(drafts[key].pendingSendNotes, { 0: "旧注" }, "the snapshot froze the note beside the letters");

  const third = fixture(t, drafts);
  const restored = third.s.getOptionSessionAt("a", 10);
  assert.equal(restored.sentText, "1B (旧注) 2A", "the restored snapshot keeps the sent text");
  assert.equal(restored.notes[0], "新注", "the editable draft keeps the host's note");
  assert.equal(restored.sentNotes[0], "旧注", "the frozen copy keeps the sent note");
});
