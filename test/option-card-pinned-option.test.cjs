const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const pinnedText = "Keep the current layout.\nLeave the toolbar unchanged.";
const replacement = "Try a different layout next week.";
const originalReply = `1) What stays?\nA ${pinnedText}\nB ${replacement}\n\nReply with 1A.`;
const matchingReply = "1) How should this look?\nA Move the toolbar below the content.\nB ＫＥＥＰ the CURRENT layout!  Leave the toolbar unchanged\n\nReply with 1A.";
const tick = () => new Promise(setImmediate);
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const at = 100;

function host(preferences = {}, answerDrafts = {}) {
  let values = { preferences: { sendHold: true, showLastDecision: false, ...preferences }, legacyMigrated: true, answerDrafts };
  let revision = 0;
  return {
    get values() { return values; },
    get revision() { return revision; },
    async rpc(contract, input) {
      if (contract.name.endsWith(".read")) return { status: "ready", revision: String(revision), values: structuredClone(values) };
      assert.match(contract.name, /\.write$/);
      assert.equal(input.revision, String(revision));
      values = structuredClone(input.values);
      return { status: "saved", revision: String(++revision), values: structuredClone(values) };
    },
  };
}

async function fixture(t, presentationHost = host(), options = {}) {
  const h = createToolHarness("ios", {
    width: 390, locale: options.locale ?? "en", presentationHost, settingsPage: true,
    mountClient: false, storeRedraw: true,
    agents: {
      source: { status: "idle", cwd: "/project-one" },
      target: { status: "idle", cwd: "/project-two" },
      other: { status: "idle" },
    },
  });
  const preferences = h.load("client/preferences.ts");
  await preferences.initializeEnhancerPreferences(presentationHost.rpc);
  const card = h.load("client/option-session.ts");
  if (options.persistDrafts) card.setAnswerDraftStore({
    read: preferences.getStoredAnswerDraft, write: preferences.storeAnswerDraft,
    clear: preferences.clearStoredAnswerDraft, mergeOnWrite: true,
  });
  const sends = [];
  card.setOptionSender(async (agentId, text) => { sends.push({ agentId, text }); });
  t.after(() => { h.unmount(); card.abortSendHolds(); h.dispose(); });
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  const draw = (agentId = "source") => h.draw({ type: Card, props: { agentId, at, tokens: h.tokens } }, agentId);
  const publish = (agentId, text) => card.publishAssistantReply(agentId, { at, text });
  const one = (id, tree = h.currentTree()) => byId(h, tree, id);
  const press = id => one(id).props.onPress();
  return { h, card, draw, publish, one, press, sends };
}

test("only a selected option of at least twelve characters with a matchable key can be pinned", async t => {
  const { card, draw, publish, one, press } = await fixture(t);
  publish("source", "1) What stays?\nA No\nB abcdefghijk\nC 甲乙丙丁戊己庚辛壬癸子丑\nD ............\n\nReply with 1A.");
  draw();
  assert.equal(one("option-pin-C"), undefined, "an unselected eligible option has no action");
  press("option-row-A");
  assert.equal(one("option-pin-A"), undefined);
  press("option-row-B");
  assert.equal(one("option-pin-B"), undefined, "eleven characters stay below the boundary");
  press("option-row-D");
  assert.equal(one("option-pin-D"), undefined, "punctuation alone has no comparison key");
  press("option-row-C");
  assert.ok(one("option-pin-C"), "twelve characters are eligible");
  card.openCustom("source", 0, at);
  card.setCustomDraft("source", 0, "Write a long answer instead.", at);
  card.confirmCustom("source", 0, at);
  assert.equal(one("option-pin-C"), undefined, "a written answer is not an offered option");
});

test("pinning saves the full option in host settings, reloads, and replaces the one existing pin", async t => {
  const server = host({ textScale: 1.15 });
  const first = await fixture(t, server);
  first.publish("source", originalReply);
  first.draw();
  first.press("option-row-A");
  assert.equal(first.h.text(first.one("option-pin-A")), "Pin this option");
  first.press("option-pin-A");
  await tick();
  assert.equal(server.values.preferences.pinnedOptionText, pinnedText);
  assert.equal(server.values.preferences.textScale, 1.15);
  assert.deepEqual(server.values.answerDrafts, {});
  assert.deepEqual(first.sends, []);

  const fresh = await fixture(t, server);
  fresh.publish("target", matchingReply);
  fresh.draw("target");
  assert.equal(fresh.h.text(fresh.one("option-pinned-hint")), `You pinned: ${pinnedText}`);
  fresh.publish("source", originalReply);
  fresh.draw();
  fresh.press("option-row-B");
  fresh.press("option-pin-B");
  await tick();
  assert.equal(server.values.preferences.pinnedOptionText, replacement);
  assert.equal(fresh.one("option-pinned-hint", fresh.draw("target")), undefined, "the previous pin no longer matches");
});

test("a normalized match across projects selects only the current letter and only in the current draft", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 200 });
  const savedDraft = { schema: 1, replyText: originalReply, choices: { 0: "A" }, customDrafts: {}, customOpen: {}, activeQuestion: 0 };
  const sourceKey = `source\u0000${at}`;
  const server = host({ pinnedOptionText: pinnedText }, { [sourceKey]: savedDraft });
  const { h, card, draw, publish, one, press, sends } = await fixture(t, server, { persistDrafts: true });
  publish("source", originalReply);
  publish("target", matchingReply);
  publish("other", matchingReply);
  assert.ok(one("option-pinned-hint", draw("other")), "a conversation without a project still matches");
  draw("target");
  assert.equal(h.text(one("option-pinned-hint")), `You pinned: ${pinnedText}`);
  assert.equal(h.text(one("option-pinned-select-B")), "Select B");
  assert.equal(one("option-pinned-select-A"), undefined);
  assert.equal(one("option-send").props.disabled, true);
  assert.equal(server.revision, 0, "displaying a match does not write");

  press("option-pinned-select-B");
  assert.equal(one("option-row-B").props.accessibilityState.selected, true);
  assert.equal(h.text(one("option-send")), "Send 1B");
  assert.equal(card.getOptionSessionAt("target", at).sendState, "idle");
  assert.equal(card.getOptionSessionAt("target", at).holdUntil, null);
  assert.deepEqual(card.getOptionSessionAt("source", at).choices, { 0: "A" });
  assert.deepEqual(card.getOptionSessionAt("other", at).choices, {});
  t.mock.timers.tick(5000);
  await tick();
  assert.deepEqual(sends, [], "no message is sent or queued by selection");
  assert.equal(server.revision, 1, "the only write saves the target draft");
  assert.deepEqual(server.values.answerDrafts[sourceKey], savedDraft);
  assert.deepEqual(server.values.answerDrafts[`target\u0000${at}`].choices, { 0: "B" });
  assert.equal(server.values.answerDrafts[`other\u0000${at}`], undefined);
  assert.equal(server.values.preferences.pinnedOptionText, pinnedText);
});

test("the same question or a partial text match does not produce a pin hint", async t => {
  const { draw, publish, one } = await fixture(t, host({ pinnedOptionText: pinnedText }));
  publish("target", `1) What stays?\nA Keep the current layout.\nB ${pinnedText} for now.\nC No\n\nReply with 1A.`);
  draw("target");
  assert.equal(one("option-pinned-hint"), undefined);
  assert.equal(one("option-pinned-select-A"), undefined);
  assert.equal(one("option-pinned-select-B"), undefined);
  assert.equal(one("option-unpin"), undefined);
});

test("unpinning on a card removes hints everywhere and invalidates a stale selection button", async t => {
  const server = host({ pinnedOptionText: pinnedText });
  const { card, draw, publish, one, press } = await fixture(t, server);
  publish("source", originalReply);
  publish("target", matchingReply);
  draw("target");
  const staleSelect = one("option-pinned-select-B").props.onPress;
  press("option-unpin");
  assert.equal(one("option-pinned-hint"), undefined, "the displayed card updates immediately");
  staleSelect();
  assert.deepEqual(card.getOptionSessionAt("target", at).choices, {});
  await tick();
  assert.equal(server.values.preferences.pinnedOptionText, null);
  assert.equal(one("option-pinned-hint", draw()), undefined);
  const fresh = await fixture(t, server);
  fresh.publish("target", matchingReply);
  assert.equal(fresh.one("option-pinned-hint", fresh.draw("target")), undefined);
});

test("settings can unpin without opening a matching card", async t => {
  const server = host({ pinnedOptionText: pinnedText, notificationLanguage: "en" });
  const { h, one, press } = await fixture(t, server);
  const Settings = h.load("client/settings-page.tsx").ClearChatSettingsPage;
  const tree = h.draw({ type: Settings, props: { theme: { colors: {} } } });
  assert.match(h.text(tree), /You pinned: Keep the current layout\./);
  press("settings-unpin-option");
  await tick();
  assert.equal(server.values.preferences.pinnedOptionText, null);
  assert.equal(one("settings-unpin-option"), undefined);
});

test("multiple matching letters are separate actions and a repeat press never unticks a choice", async t => {
  const { card, draw, publish, one, press } = await fixture(t, host({ pinnedOptionText: pinnedText }));
  publish("target", `1) Select all that apply.\nA ${pinnedText}\nB KEEP the current layout! Leave the toolbar unchanged.\nC Move the toolbar below the content.\n\n2) When?\nA Today\nB Tomorrow\n\nReply with 1A 2B.`);
  draw("target");
  assert.equal(one("option-multi-toggle").props.accessibilityState.checked, true);
  assert.ok(one("option-pinned-select-A"));
  press("option-row-C");
  assert.ok(one("option-pin-C"), "an explicitly checked eligible option can be pinned");
  const selectB = one("option-pinned-select-B").props.onPress;
  selectB();
  selectB();
  const session = card.getOptionSessionAt("target", at);
  assert.deepEqual(session.choices, { 0: "B,C" });
  assert.equal(session.activeQuestion, 0);
  assert.equal(one("option-pinned-select-B"), undefined);
});

test("a card cannot pin during a send hold or change an answer after it is sent", async t => {
  const server = host({ pinnedOptionText: pinnedText });
  const { card, draw, publish, one, press } = await fixture(t, server);
  publish("target", matchingReply);
  draw("target");
  const selectB = one("option-pinned-select-B").props.onPress;
  press("option-row-A");
  const pinA = one("option-pin-A").props.onPress;
  press("option-send");
  assert.equal(one("option-pin-A"), undefined);
  assert.equal(one("option-pinned-select-B"), undefined);
  pinA();
  selectB();
  press("option-hold-undo");
  card.publishUserMessage("target", at + 1, "1A");
  draw("target");
  assert.ok(one("option-pinned-hint"));
  assert.equal(one("option-pinned-select-B"), undefined);
  assert.equal(one("option-pin-A"), undefined);
  pinA();
  selectB();
  await tick();
  assert.equal(server.values.preferences.pinnedOptionText, pinnedText);
  assert.deepEqual(card.getOptionSessionAt("target", at).choices, { 0: "A" });
});

test("a pin and last-time reuse are independent and use their own letters and rules", async t => {
  const { h, draw, publish, one, press } = await fixture(t, host({ pinnedOptionText: pinnedText, showLastDecision: true }));
  const last = h.load("client/last-decision.ts");
  const calls = [];
  last.setLastDecisionReader(async input => {
    calls.push(input);
    return { matches: [{
      questionIndex: 0, at: 10, agentId: "earlier", title: "Layout discussion", letter: "A", note: null,
      optionText: "Move the toolbar below the content.", questionText: input.questions[0].text, options: input.questions[0].options,
    }] };
  });
  publish("target", matchingReply);
  draw("target");
  await tick();
  draw("target");
  assert.ok(one("option-last-time"));
  assert.equal(h.text(one("option-last-time-reuse")), "Use last time's A");
  assert.equal(h.text(one("option-pinned-select-B")), "Select B");
  press("option-pinned-select-B");
  assert.ok(one("option-last-time"));
  assert.ok(one("option-last-time-different"));
  assert.equal(one("option-last-time-reuse"), undefined, "the existing rule hides reuse on an answered question");
  press("option-unpin");
  assert.equal(one("option-pinned-hint"), undefined);
  assert.ok(one("option-last-time-different"));
  assert.equal(calls.length, 1, "pinning does not refresh the ledger lookup");
  assert.equal(calls[0].project, "/project-two");
});

for (const [locale, [pin, pinLabel, hint, select, unpin]] of Object.entries({
  en: ["Pin this option", "Pin option A", "You pinned: ", "Select B", "Unpin option"],
  "zh-CN": ["固定此选项", "固定选项 A", "已固定：", "选中 B", "取消固定"],
  ja: ["この選択肢を固定", "選択肢Aを固定", "固定した選択肢：", "Bを選択", "固定を解除"],
})) {
  test(`${locale}: pin controls translate and follow the card text scale`, async t => {
    const { h, draw, publish, one, press } = await fixture(t, host({ textScale: 1.3 }), { locale });
    publish("source", originalReply);
    publish("target", matchingReply);
    draw();
    press("option-row-A");
    assert.equal(h.text(one("option-pin-A")), pin);
    assert.equal(one("option-pin-A").props.accessibilityLabel, pinLabel);
    press("option-pin-A");
    await tick();
    draw("target");
    assert.equal(h.text(one("option-pinned-hint")), hint + pinnedText);
    assert.equal(h.text(one("option-pinned-select-B")), select);
    assert.equal(h.text(one("option-unpin")), unpin);
    for (const element of [one("option-pinned-hint"), one("option-pinned-select-B").props.children, one("option-unpin").props.children]) {
      assert.equal(element.props.style.fontSize, h.tokens.fs(12));
      assert.equal(element.props.style.lineHeight, h.tokens.fs(17));
    }
  });
}
