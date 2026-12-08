const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The queue row marks a stored, unsent draft with how many of the row's questions
// already hold something: letters, an Other body or a note. It never names a letter,
// never counts a sent card, and a failed draft read leaves the row exactly as it was.

const NOW = Date.now();
const FIRST = NOW - 5 * 60_000;
const SECOND = NOW - 3 * 60_000;
const REPLY = "1) Which plan?\nA. Ship\nB. Wait\n\n2) Which day?\nA. Today\nB. Tomorrow\n\n3) Which slot?\nA. Morning\nB. Evening\n\nReply with 1A 2B.";

const draftKey = (agentId, at) => `${agentId}\u0000${at}`;
const draft = (patch = {}) => ({ schema: 1, choices: {}, customDrafts: {}, customOpen: {}, activeQuestion: 0, notes: {}, ...patch });
const row = (agentId, askedAt, questionCount = 3, replyText = REPLY) => ({
  agentId, title: `${agentId} conversation`, askedAt, questionCount, firstQuestionTitle: "Which plan?", replyText,
});

/** A settings host that keeps one document and can hold a write open. */
function settingsHost(values = {}) {
  let current = structuredClone({ preferences: {}, legacyMigrated: true, answerDrafts: {}, ...values });
  let revision = 0;
  let hang = false;
  const writes = [];
  return {
    writes,
    get values() { return current; },
    setDraft(key, value) { current = { ...current, answerDrafts: { ...current.answerDrafts, [key]: value } }; },
    clearDraft(key) {
      const answerDrafts = { ...current.answerDrafts };
      delete answerDrafts[key];
      current = { ...current, answerDrafts };
    },
    hangWrites(value) { hang = value; },
    async rpc(contract, input) {
      if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values: structuredClone(current) };
      if (hang) return new Promise(() => {});
      if (input.revision !== String(revision)) return { status: "conflict", error: "Changed elsewhere" };
      writes.push(structuredClone(input.values));
      current = structuredClone(input.values);
      revision += 1;
      return { status: "saved", revision: String(revision), values: structuredClone(current) };
    },
  };
}

function page(id, at, text) {
  return { agentId: id, agent: { id, status: "idle", lastUserMessageAt: null },
    entries: [{ timestamp: new Date(at).toISOString(), item: { type: "assistant_message", text } }] };
}

const turn = () => new Promise(setImmediate);

function fixture(t, options = {}) {
  const rows = options.rows ?? [row("amber", FIRST)];
  const pages = new Map(rows.map(item => [item.agentId, page(item.agentId, item.askedAt, item.replyText ?? REPLY)]));
  const agents = {
    ref(ref) {
      const id = ref.id;
      return {
        id,
        timeline: { async refetch() { return pages.get(id) ?? page(id, FIRST, REPLY); } },
        current: () => undefined,
        subscribe: () => () => {},
        async send() {},
      };
    },
  };
  const host = options.host ?? settingsHost();
  let scans = 0;
  const h = createToolHarness(options.platform ?? "ios", {
    locale: options.locale ?? "en",
    width: options.width ?? 390,
    height: options.height ?? 844,
    ...(options.mountClient === false ? { mountClient: false } : {}),
    presentationHost: { rpc: host.rpc },
    paseo: { agents },
    historyRpc: {
      async unanswered() {
        scans += 1;
        return { rows, unchecked: [], checkedConversations: rows.map(item => item.agentId),
          listedConversations: rows.map(item => item.agentId), directoryPartial: false };
      },
    },
  });
  const preferences = h.load("client/preferences.ts");
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  t.after(() => { h.unmount(); h.dispose(); });
  const props = { theme: { colors: {} }, layout: { compact: true, platform: "ios" }, host: { id: "host" }, params: {}, navigation: {} };
  const draw = () => h.draw({ type: Screen, props });
  const all = (id, root = draw()) => h.nodes(root, node => node.props.testID === id);
  const one = (id, root) => all(id, root)[0];
  const press = id => {
    const node = one(id);
    assert.ok(node, id);
    assert.equal(Boolean(node.props.disabled), false, id);
    node.props.onPress();
  };
  async function settle() {
    for (let i = 0; i < 6; i++) {
      const toggle = one("answer-queue-list-toggle");
      if (toggle && h.text(toggle).includes("▾")) toggle.props.onPress();
      draw(); await turn();
    }
    return draw();
  }
  const listRows = () => all("answer-queue-row");
  const rowText = index => h.text(listRows()[index]);
  return { h, host, preferences, all, one, press, settle, draw, listRows, rowText, scans: () => scans };
}

/** Only preferences is needed: the counting rule lives beside the draft reader. */
async function draftReader(t, values = {}) {
  const host = settingsHost(values);
  const h = createToolHarness("ios", { mountClient: false, presentationHost: { rpc: host.rpc } });
  const preferences = h.load("client/preferences.ts");
  await preferences.initializeEnhancerPreferences(host.rpc);
  t.after(() => { h.unmount(); h.dispose(); });
  return { host, preferences };
}

test("the count helper follows the documented table", async t => {
  const { preferences } = await draftReader(t, { answerDrafts: { "a\u00001": draft({ choices: { 0: "B" } }) } });
  const count = (key, total, reply) => preferences.answerDraftQuestionCount(key, total, reply);

  assert.equal(count("missing\u00002", 3), null, "no entry has no mark");
  assert.equal(count("a\u00001", 0), null, "a total that is not positive has no mark");
  assert.equal(count("a\u00001", -2), null);
  assert.equal(count("a\u00001", 1.5), null);
  assert.equal(count("a\u00001", Number.NaN), null);
  assert.equal(count("a\u00001", 3), 1, "one letter counts once");

  for (const [label, raw] of [["a string", "garbage"], ["an array", ["B"]], ["null", null]]) {
    const { preferences: reader } = await draftReader(t, { answerDrafts: { "b\u00001": raw } });
    assert.equal(reader.answerDraftQuestionCount("b\u00001", 3), null, `${label} has no mark`);
  }
  const { preferences: empty } = await draftReader(t, { answerDrafts: { "c\u00001": {} } });
  assert.equal(empty.answerDraftQuestionCount("c\u00001", 3), null, "an empty entry has no mark");
  const { preferences: emptyChoices } = await draftReader(t, { answerDrafts: { "e\u00001": draft({ choices: {} }) } });
  assert.equal(emptyChoices.answerDraftQuestionCount("e\u00001", 3), null, "an empty choice set has no mark");
});

test("sent, mismatched and empty drafts carry no count", async t => {
  const mismatched = draft({ replyText: "the earlier reply", choices: { 0: "B", 1: "C" } });
  const legacy = draft({ choices: { 0: "B" } });
  const sent = draft({ choices: { 0: "B" }, sentAnswer: { text: "1B", sentAt: 1, choices: { 0: "B" } } });
  const blank = draft({ choices: { 0: " ", 1: "\t" }, customDrafts: { 2: "\u3000" }, notes: { 0: "\n" } });
  const { preferences } = await draftReader(t, { answerDrafts: {
    "a\u00001": mismatched, "b\u00001": legacy, "c\u00001": sent, "d\u00001": blank,
  } });

  assert.equal(preferences.answerDraftQuestionCount("a\u00001", 3, "the current reply"), null,
    "a draft of another reply at the same instant marks nothing");
  assert.equal(preferences.answerDraftQuestionCount("a\u00001", 3, "the earlier reply"), 2,
    "the same reply text still counts");
  assert.equal(preferences.answerDraftQuestionCount("a\u00001", 3), 2, "a missing row text cannot prove a mismatch");
  assert.equal(preferences.answerDraftQuestionCount("b\u00001", 3, "the current reply"), 1,
    "a draft written before replies carried their text still counts");
  assert.equal(preferences.answerDraftQuestionCount("c\u00001", 3), null, "a sent card has no mark");
  assert.equal(preferences.answerDraftQuestionCount("d\u00001", 3), null, "whitespace alone is not an answer");
});

test("only Other text or only a note still counts its question once", async t => {
  const both = draft({ customDrafts: { 1: "Ship it" }, notes: { 1: "remember this" } });
  const { preferences } = await draftReader(t, { answerDrafts: { "a\u00001": both } });
  assert.equal(preferences.answerDraftQuestionCount("a\u00001", 3), 1, "one question counts once");
  assert.equal(preferences.answerDraftQuestionCount("a\u00001", 2), 1, "a count may exceed its total");
});

test("a count larger than the total prints as it is", async t => {
  const { preferences } = await draftReader(t, { answerDrafts: {
    "a\u00001": draft({ choices: { 0: "B", 1: "C", 2: "A" } }),
  } });
  assert.equal(preferences.answerDraftQuestionCount("a\u00001", 2), 3);
});

test("the row shows Draft · 2/3 and never names the letters", async t => {
  const host = settingsHost();
  host.setDraft(draftKey("amber", FIRST), draft({ choices: { 0: "B", 1: "C" }, activeQuestion: 2 }));
  const q = fixture(t, { rows: [row("amber", FIRST)], host });
  await q.settle();

  const text = q.rowText(0);
  const lines = text.split("\n");
  const detailLine = lines[lines.length - 1];
  const summaryText = lines.slice(1, -1).join("\n");
  assert.ok(summaryText.includes("3 questions"), summaryText);
  assert.ok(summaryText.indexOf("3 questions") < summaryText.indexOf("Draft · 2/3"), summaryText);
  assert.ok(summaryText.indexOf("Draft · 2/3") < summaryText.indexOf("5 min"), summaryText);
  // The row's second line previews the reply's own option letters, so the no-letter rule
  // is checked on the summary lines and on the label's summary segment: the draft mark
  // itself still never names what was chosen, and the preview stays where it was.
  assert.ok(!/\b[BC]\b/.test(summaryText), `the mark must not name a stored letter: ${summaryText}`);
  assert.match(detailLine, /A Ship · B Wait/, "the option preview still rides the second line");
  const label = q.listRows()[0].props.accessibilityLabel;
  assert.ok(label.includes("Draft · 2/3"), label);
  assert.ok(!/\b[BC]\b/.test(label.split(", ")[1]), label);
});

for (const [locale, sentence] of [["zh-CN", "草稿 · 2/3"], ["ja", "下書き · 2/3"]]) {
  test(`${locale} translates the mark and keeps the numbers`, async t => {
    const host = settingsHost();
    host.setDraft(draftKey("amber", FIRST), draft({ choices: { 0: "B", 1: "C" } }));
    const q = fixture(t, { rows: [row("amber", FIRST)], host, locale });
    await q.settle();
    const text = q.rowText(0);
    assert.ok(text.includes(sentence), text);
    // The preview on the detail line carries the reply's own letters; the summary must not.
    assert.ok(!/\b[BC]\b/.test(text.split("\n").slice(1, -1).join("\n")), text);
  });
}

test("a missing key, empty choices or a sent card shows no mark", async t => {
  const host = settingsHost();
  host.setDraft(draftKey("blue", SECOND), draft({ choices: {} }));
  host.setDraft(draftKey("green", SECOND + 1000), draft({ choices: { 0: "B" }, sentAnswer: { text: "1B", sentAt: 1, choices: { 0: "B" } } }));
  const q = fixture(t, { rows: [
    row("amber", FIRST), row("blue", SECOND), row("green", SECOND + 1000),
  ], host });
  await q.settle();
  assert.equal(q.listRows().length, 3, "all three rows rendered");
  for (let index = 0; index < 3; index += 1) {
    assert.ok(!q.rowText(index).includes("Draft"), `row ${index}: ${q.rowText(index)}`);
  }
});

test("only Other text or only a note marks the row", async t => {
  const host = settingsHost();
  host.setDraft(draftKey("amber", FIRST), draft({ customDrafts: { 1: "Ship it" } }));
  host.setDraft(draftKey("blue", SECOND), draft({ notes: { 2: "remember this" } }));
  const q = fixture(t, { rows: [row("amber", FIRST), row("blue", SECOND)], host });
  await q.settle();
  assert.ok(q.rowText(0).includes("Draft · 1/3"), q.rowText(0));
  assert.ok(q.rowText(1).includes("Draft · 1/3"), q.rowText(1));
});

test("a whitespace-only draft shows no mark", async t => {
  const host = settingsHost();
  host.setDraft(draftKey("amber", FIRST), draft({ choices: { 0: "  " }, customDrafts: { 1: "\t\t" }, notes: { 2: "\u3000" } }));
  const q = fixture(t, { rows: [row("amber", FIRST)], host });
  await q.settle();
  assert.ok(!q.rowText(0).includes("Draft"), q.rowText(0));
});

test("a draft of another reply at the same instant shows no mark", async t => {
  const host = settingsHost();
  host.setDraft(draftKey("amber", FIRST), draft({ replyText: "an earlier reply", choices: { 0: "B" } }));
  const q = fixture(t, { rows: [row("amber", FIRST)], host });
  await q.settle();
  assert.ok(!q.rowText(0).includes("Draft"), q.rowText(0));
});

test("a draft read that fails keeps the row and does not fail the list", async t => {
  const host = settingsHost();
  host.setDraft(draftKey("amber", FIRST), draft({ choices: { 0: "B" } }));
  const q = fixture(t, { rows: [row("amber", FIRST)], host });
  await q.settle();
  assert.ok(q.rowText(0).includes("Draft · 1/3"), "the mark is there before the read fails");

  // A draft write that never answers makes every draft read throw SettingsFailure.
  host.hangWrites(true);
  void q.preferences.storeAnswerDraft(draftKey("blue", SECOND), draft({ choices: { 0: "B" } }));
  q.press("answer-queue-refresh");
  await q.settle();

  assert.equal(q.listRows().length, 1, "the row must stay");
  assert.ok(!q.rowText(0).includes("Draft"), "a failed read is no mark");
  assert.ok(!q.h.text(q.draw()).includes("Couldn’t load the answer queue."),
    "the list must not turn into an error");
});

test("a draft cache that is not ready yet keeps the row, then marks it once it is", async t => {
  const host = settingsHost();
  host.setDraft(draftKey("amber", FIRST), draft({ choices: { 0: "B" } }));
  const q = fixture(t, { rows: [row("amber", FIRST)], host, mountClient: false });
  await q.settle();
  assert.equal(q.listRows().length, 1, "the row is drawn before the settings answer");
  assert.ok(!q.rowText(0).includes("Draft"), "an unready cache is no mark");
  assert.ok(!q.h.text(q.one("answer-queue")).includes("Couldn’t load the answer queue."));

  const scans = q.scans();
  await q.preferences.initializeEnhancerPreferences(host.rpc);
  await q.settle();
  assert.equal(q.scans(), scans, "the cache becoming readable re-reads without a new scan");
  assert.ok(q.rowText(0).includes("Draft · 1/3"), q.rowText(0));
});

test("a cleared draft loses its mark on the next read", async t => {
  const host = settingsHost();
  const key = draftKey("amber", FIRST);
  host.setDraft(key, draft({ choices: { 0: "B", 1: "C" } }));
  const q = fixture(t, { rows: [row("amber", FIRST)], host });
  await q.settle();
  assert.ok(q.rowText(0).includes("Draft · 2/3"), q.rowText(0));

  await q.preferences.clearStoredAnswerDraft(key);
  q.press("answer-queue-refresh");
  await q.settle();
  assert.ok(!q.rowText(0).includes("Draft"), q.rowText(0));
});

test("a narrow row keeps the count and the wait while only the draft may shrink", async t => {
  const host = settingsHost();
  host.setDraft(draftKey("amber", FIRST), draft({ choices: { 0: "B", 1: "C" } }));
  const q = fixture(t, { rows: [row("amber", FIRST)], host, width: 390, height: 844 });
  await q.settle();

  const texts = q.h.nodes(q.listRows()[0], node => node.type === "Text");
  const [title, count, mark, wait] = texts;
  assert.equal(title.props.numberOfLines, 1, "the title stays on one line");
  assert.equal(count.props.numberOfLines, 1, "the count stays on one line");
  assert.equal(count.props.style.flexShrink, 0, "the count keeps its width");
  assert.equal(wait.props.numberOfLines, 1, "the wait stays on one line");
  assert.equal(wait.props.style.flexShrink, 0, "the wait keeps its width, so a clipped row loses the mark first");
  assert.equal(mark.props.numberOfLines, 1, "the mark stays on one line");
  assert.equal(mark.props.style.flexShrink, 1, "only the mark may shrink");
  assert.ok(q.h.text(count).includes("3 questions"), q.h.text(count));
  assert.ok(q.h.text(mark).includes("Draft · 2/3"), q.h.text(mark));
  assert.ok(q.h.text(wait).includes("5 min"), q.h.text(wait));
  // The preview on the detail line carries the reply's letters; the summary lines must not.
  assert.ok(!/\b[BC]\b/.test(q.h.text(q.listRows()[0]).split("\n").slice(1, -1).join("\n")), "the letters never reach the summary");
});

test("opening the card keeps the mark while its draft is still stored", async t => {
  // The design resumes the stored draft when the card opens and drops the mark only after
  // a send or a clear, so opening alone must not hide the row's stored draft.
  const host = settingsHost();
  host.setDraft(draftKey("amber", FIRST), draft({ choices: { 0: "B", 1: "B" } }));
  const q = fixture(t, { rows: [row("amber", FIRST)], host });
  await q.settle();
  assert.ok(q.one("option-card"), "the queue opened the card");
  assert.ok(q.rowText(0).includes("Draft · 2/3"), q.rowText(0));
});

test("choosing answers updates the mark without a scan or a Refresh", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = settingsHost();
  const q = fixture(t, { rows: [row("amber", FIRST)], host });
  await q.settle();
  const session = q.h.load("client/option-session.ts");
  session.setAnswerDraftStore({
    read: key => q.preferences.getStoredAnswerDraft(key),
    write: (key, value) => q.preferences.storeAnswerDraft(key, value),
    clear: key => q.preferences.clearStoredAnswerDraft(key),
    mergeOnWrite: true,
  });
  const scans = q.scans();

  q.press("option-row-B");
  q.press("option-question-1");
  q.press("option-row-B");
  t.mock.timers.tick(400);
  await turn(); await turn();
  await q.settle();

  assert.ok(q.rowText(0).includes("Draft · 2/3"), q.rowText(0));
  assert.equal(q.scans(), scans, "the mark updated from the draft write, not a scan");
});

test("sending removes the mark without a scan or a Refresh", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = settingsHost({ preferences: { sendHold: false } });
  const q = fixture(t, { rows: [row("amber", FIRST)], host });
  await q.settle();
  const session = q.h.load("client/option-session.ts");
  session.setAnswerDraftStore({
    read: key => q.preferences.getStoredAnswerDraft(key),
    write: (key, value) => q.preferences.storeAnswerDraft(key, value),
    clear: key => q.preferences.clearStoredAnswerDraft(key),
    mergeOnWrite: true,
  });
  q.press("option-row-B");
  q.press("option-question-1");
  q.press("option-row-B");
  q.press("option-question-2");
  q.press("option-row-B");
  t.mock.timers.tick(400);
  await turn(); await turn();
  await q.settle();
  assert.ok(q.rowText(0).includes("Draft · 3/3"), q.rowText(0));
  const scans = q.scans();

  q.press("option-send");
  await turn(); await turn();
  t.mock.timers.tick(0);
  await turn(); await turn();
  await q.settle();

  assert.ok(!q.rowText(0).includes("Draft"), q.rowText(0));
  assert.equal(session.getOptionSessionAt("amber", FIRST)?.sendState, "sent", "the card really sent");
  assert.equal(q.scans(), scans, "the mark dropped from the sent record, not a scan");
});

test("clearing the answers removes the mark without a scan or a Refresh", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = settingsHost();
  const q = fixture(t, { rows: [row("amber", FIRST)], host });
  await q.settle();
  const session = q.h.load("client/option-session.ts");
  session.setAnswerDraftStore({
    read: key => q.preferences.getStoredAnswerDraft(key),
    write: (key, value) => q.preferences.storeAnswerDraft(key, value),
    clear: key => q.preferences.clearStoredAnswerDraft(key),
    mergeOnWrite: true,
  });
  q.press("option-row-B");
  q.press("option-question-1");
  q.press("option-row-B");
  t.mock.timers.tick(400);
  await turn(); await turn();
  await q.settle();
  assert.ok(q.rowText(0).includes("Draft · 2/3"), q.rowText(0));
  const scans = q.scans();

  q.press("option-question-0");
  q.press("option-clear-question");
  q.press("option-question-1");
  q.press("option-clear-question");
  t.mock.timers.tick(400);
  await turn(); await turn();
  await q.settle();

  assert.ok(!q.rowText(0).includes("Draft"), q.rowText(0));
  assert.deepEqual(session.getOptionSessionAt("amber", FIRST)?.choices, {}, "the answers were cleared");
  assert.equal(q.scans(), scans, "the mark dropped from the cleared draft, not a scan");
});
