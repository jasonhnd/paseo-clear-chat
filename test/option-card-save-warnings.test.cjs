const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const at = 10;
const reply = "1) What should we use?\nA File\nB Folder (recommended)\n\nReply with one letter.";
const key = `a\u0000${at}`;
const validDraft = { schema: 1, replyText: reply, choices: { 0: "B" }, customDrafts: {}, customOpen: {}, activeQuestion: 0 };
// Settings accepts string keys. The card requires question indexes and rejects the whole draft.
const invalidDraft = { ...validDraft, choices: { 0: "B", invalid: "A" } };
const saveWarning = "This choice may not be saved. Details are in Settings.";
const draftWarning = "This draft could not be read back. Please choose again.";
const connectionError = "Couldn't reach Paseo. Your answer was not sent and is still on the card; press Send again when connected.";
const diagnostic = "Host storage test diagnostic";
const turn = () => new Promise(setImmediate);

async function fixture(t, { draft, locale = "en", textScale = 1, initialReadFailure = false } = {}) {
  let values = {
    preferences: { sendHold: false, cardIntroSeen: true, textScale }, legacyMigrated: true,
    answerDrafts: draft === undefined ? {} : { [key]: draft },
  };
  let revision = 0;
  const host = {
    failRead: initialReadFailure, failWrite: false,
    get draft() { return values.answerDrafts[key]; },
    async rpc(contract, input) {
      if (contract.name.endsWith(".read")) {
        if (host.failRead) throw new Error(diagnostic);
        return { status: "ready", revision: String(revision), values: structuredClone(values) };
      }
      if (host.failWrite) throw new Error(diagnostic);
      assert.equal(input.revision, String(revision));
      values = structuredClone(input.values);
      return { status: "saved", revision: String(++revision), values: structuredClone(values) };
    },
  };
  const h = createToolHarness("web", { locale, agents: { a: { status: "idle" } }, presentationHost: host, mountClient: false, storeRedraw: true });
  const prefs = h.load("client/preferences.ts");
  const sessions = h.load("client/option-session.ts");
  const { OptionCard } = h.load("client/components/option-card.tsx");
  t.after(async () => { h.unmount(); sessions.setAnswerDraftStore(null); await h.dispose(); });
  await prefs.initializeEnhancerPreferences(host.rpc);
  sessions.setAnswerDraftStore({ read: prefs.getStoredAnswerDraft, write: prefs.storeAnswerDraft, mergeOnWrite: true });
  sessions.publishAssistantReply("a", { at, text: reply });
  h.draw({ type: OptionCard, props: { agentId: "a", at, tokens: h.tokens, surface: "popover" } });
  const all = id => h.nodes(h.currentTree(), node => node.props.testID === id);
  const one = id => all(id)[0];
  return { h, prefs, sessions, host, all, one, label: id => h.text(one(id)), press: id => one(id).props.onPress() };
}

test("a failed settings read shows one fixed warning without blocking a send attempt", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t, { draft: validDraft });
  assert.equal(f.one("option-storage-warning"), undefined);
  assert.equal(f.one("option-send").props.disabled, false);

  f.host.failRead = true;
  await f.prefs.refreshEnhancerPreferences();
  assert.equal(f.all("option-storage-warning").length, 1);
  assert.equal(f.label("option-storage-warning"), saveWarning);
  const cardText = f.h.text(f.h.currentTree());
  assert.ok(f.prefs.getEnhancerPreferencesError());
  assert.ok(!cardText.includes(f.prefs.getEnhancerPreferencesError()));
  assert.ok(!cardText.includes(diagnostic));
  assert.equal(f.one("option-invalid-draft"), undefined);
  assert.equal(f.one("option-send").props.disabled, false);

  const attempts = [];
  f.sessions.setOptionSender(async (_agentId, text) => { attempts.push(text); throw new Error("Failed to fetch"); });
  f.press("option-send");
  await turn();
  assert.deepEqual(attempts, ["1B"]);
  assert.equal(f.label("option-send-error"), connectionError);
  assert.equal(f.label("option-storage-warning"), saveWarning);
  assert.equal(f.one("option-send").props.disabled, false);

  f.host.failRead = false;
  await f.prefs.refreshEnhancerPreferences();
  assert.equal(f.one("option-storage-warning"), undefined);
  assert.equal(f.label("option-send-error"), connectionError, "storage recovery does not clear the send error");
  assert.equal(f.one("option-send").props.disabled, false);
});

test("a failed choice write warns until a later choice write succeeds", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  f.host.failWrite = true;
  f.press("option-row-A");
  t.mock.timers.tick(400);
  await turn();
  assert.equal(f.label("option-storage-warning"), saveWarning);
  assert.equal(f.one("option-send").props.disabled, false);
  assert.equal(f.host.draft, undefined);

  f.host.failWrite = false;
  f.press("option-row-B");
  t.mock.timers.tick(400);
  await turn();
  assert.equal(f.one("option-storage-warning"), undefined);
  assert.deepEqual(f.host.draft.choices, { 0: "B" });
  assert.equal(f.one("option-send").props.disabled, false);
});

test("an invalid draft restores no choices and a new selection clears the warning before saving", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t, { draft: invalidDraft });
  assert.equal(f.label("option-invalid-draft"), draftWarning);
  assert.equal(f.one("option-storage-warning"), undefined);
  assert.deepEqual(f.sessions.getOptionSessionAt("a", at).choices, {});
  assert.equal(f.one("option-row-A").props.accessibilityState.selected, false);
  assert.equal(f.one("option-row-B").props.accessibilityState.selected, false);
  assert.equal(f.one("option-send").props.disabled, true);

  f.press("option-row-A");
  assert.equal(f.one("option-invalid-draft"), undefined);
  assert.deepEqual(f.host.draft, invalidDraft, "the new selection clears the warning before the draft is rewritten");
  assert.equal(f.one("option-send").props.disabled, false);
});

test("an invalid draft warning clears only after a rewrite succeeds if no letter was picked", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t, { draft: invalidDraft });
  f.host.failWrite = true;
  f.press("option-multi-toggle");
  t.mock.timers.tick(400);
  await turn();
  assert.equal(f.label("option-invalid-draft"), draftWarning);
  assert.equal(f.label("option-storage-warning"), saveWarning);

  f.host.failWrite = false;
  f.press("option-multi-toggle");
  assert.equal(f.label("option-invalid-draft"), draftWarning);
  t.mock.timers.tick(400);
  await turn();
  assert.equal(f.one("option-invalid-draft"), undefined);
  assert.equal(f.one("option-storage-warning"), undefined);
  assert.deepEqual(f.host.draft.choices, {});
});

for (const [name, draft, selected] of [
  ["valid", validDraft, true],
  ["missing", undefined, false],
  ["for a different reply", { ...validDraft, replyText: "A different question" }, false],
]) {
  test(`a draft that is ${name} keeps the normal card without warnings`, async t => {
    const f = await fixture(t, { draft });
    assert.equal(f.one("option-invalid-draft"), undefined);
    assert.equal(f.one("option-storage-warning"), undefined);
    assert.equal(f.one("option-row-B").props.accessibilityState.selected, selected);
    assert.equal(f.one("option-send").props.disabled, !selected);
  });
}

for (const picked of [false, true]) {
  test(`a late invalid draft ${picked ? "does not warn after a new choice" : "warns once readable"}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = await fixture(t, { draft: invalidDraft, initialReadFailure: true });
    assert.equal(f.one("option-invalid-draft"), undefined, "a failed read is not an invalid draft");
    if (picked) f.press("option-row-A");
    f.host.failRead = false;
    await f.prefs.refreshEnhancerPreferences();
    f.sessions.publishAssistantReply("b", { at, text: reply });
    assert.equal(f.label("option-invalid-draft"), picked ? "" : draftWarning);
    assert.deepEqual(f.sessions.getOptionSessionAt("a", at).choices, picked ? { 0: "A" } : {});
  });
}

for (const [locale, storageCopy, draftCopy] of [
  ["zh-CN", "这次选择可能没存上。原因在设置页。", "这份草稿读不回来，选择要重选。"],
  ["ja", "今回の選択が保存されていない可能性があります。詳しくは設定画面をご確認ください。", "下書きを読み込めませんでした。もう一度選び直してください。"],
]) {
  test(`${locale}: both warnings use localized copy and respect the card text scale`, async t => {
    const f = await fixture(t, { draft: invalidDraft, locale, textScale: 1.3 });
    f.host.failRead = true;
    await f.prefs.refreshEnhancerPreferences();
    for (const [id, copy] of [["option-storage-warning", storageCopy], ["option-invalid-draft", draftCopy]]) {
      const warning = f.one(id);
      assert.equal(f.h.text(warning), copy);
      assert.equal(warning.props.style.fontSize, 15.5);
      assert.equal(warning.props.style.lineHeight, 21);
    }
  });
}
