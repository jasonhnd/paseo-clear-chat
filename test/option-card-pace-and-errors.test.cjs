const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const at = 10;
const reply = (count = 1) => Array.from({ length: count }, (_, i) =>
  `${i + 1}) Choose for question ${i + 1}?\nA One\nB Two`,
).join("\n\n") + "\n\nReply with one letter per question.";

function settingsHost(preferences = {}) {
  let values = { preferences, legacyMigrated: true };
  let revision = 0;
  return {
    get preferences() { return values.preferences; },
    async rpc(contract, input) {
      if (contract.name.endsWith(".read")) {
        return { status: "ready", revision: String(revision), values: structuredClone(values) };
      }
      assert.equal(input.revision, String(revision));
      values = structuredClone(input.values);
      return { status: "saved", revision: String(++revision), values: structuredClone(values) };
    },
  };
}

async function fixture(t, { platform = "web", locale = "en", surface = "popover", count = 1, host = settingsHost(), queue } = {}) {
  const h = createToolHarness(platform, { locale, agents: { a: { status: "idle" }, b: { status: "idle" } }, presentationHost: host, mountClient: false });
  t.after(() => { h.unmount(); h.dispose(); });
  const prefs = h.load("client/preferences.ts");
  await prefs.initializeEnhancerPreferences(host.rpc);
  const s = h.load("client/option-session.ts");
  const { setDecisionsForAgentReader } = h.load("client/decisions-for-agent.ts");
  const { OptionCard } = h.load("client/components/option-card.tsx");
  for (const agentId of ["a", "b"]) s.publishAssistantReply(agentId, { at, text: reply(count) });
  const draw = (agentId = "a", cardQueue = queue) => h.draw({ type: OptionCard, props: { agentId, at, tokens: h.tokens, surface, compact: platform !== "web", queue: cardQueue } });
  const one = (id, tree = draw()) => h.nodes(tree, node => node.props.testID === id)[0];
  const press = (id, input) => one(id).props.onPress(input ? { nativeEvent: input } : undefined);
  const label = id => h.text(one(id));
  const key = (key, extra = {}) => one("option-card").props.onKeyDown({
    key, nativeEvent: {}, target: { getAttribute: () => null, closest: () => null },
    preventDefault() {}, stopPropagation() {}, ...extra,
  });
  return { h, s, host, prefs, draw, one, press, label, key, setDecisionsForAgentReader, session: () => s.getOptionSessionAt("a", at) };
}

test("mouse and touch leave the selected row highlighted and require Next or the stepper", async t => {
  for (const [platform, input] of [
    ["web", { detail: 1, pointerType: "mouse" }],
    ["web", { detail: 0, pointerType: "touch" }],
    ["ios", { locationX: 10 }],
  ]) {
    const f = await fixture(t, { platform, count: 3 });
    assert.equal(f.one("option-next-question"), undefined);
    f.press("option-row-B", input);
    assert.equal(f.session().activeQuestion, 0);
    assert.deepEqual(f.session().choices, { 0: "B" });
    assert.equal(f.one("option-row-B").props.accessibilityState.selected, true);
    assert.equal(f.one("option-row-B").props.style[0].backgroundColor, f.h.tokens.accentBg);
    assert.equal(f.label("option-next-question"), "Next question ›");
    f.press("option-next-question");
    assert.equal(f.session().activeQuestion, 1);
    assert.deepEqual(f.session().choices, { 0: "B" }, "Next only navigates");
    f.press("option-question-2");
    f.press("option-row-A", input);
    assert.equal(f.session().activeQuestion, 2);
    f.press("option-next-question");
    assert.equal(f.session().activeQuestion, 1, "Next wraps to the remaining question");
    f.press("option-row-B", input);
    assert.deepEqual(f.session().choices, { 0: "B", 1: "B", 2: "A" });
    assert.equal(f.one("option-next-question"), undefined);
    assert.equal(f.one("option-send").props.disabled, false);
  }
});

test("letter and Enter activation still advance an open single choice, but not edits or Multiple", async t => {
  const f = await fixture(t, { count: 3 });
  f.key("b");
  assert.equal(f.session().activeQuestion, 1);
  f.key("b", { repeat: true });
  assert.deepEqual(f.session().choices, { 0: "B" }, "typing one letter does not answer the next question");
  f.press("option-question-0");
  f.key("a");
  assert.equal(f.session().activeQuestion, 0, "a keyboard edit never advances");
  f.press("option-question-1");
  f.press("option-multi-toggle");
  f.key("a");
  f.press("option-row-B", { detail: 1, pointerType: "mouse" });
  assert.equal(f.session().activeQuestion, 1);
  assert.deepEqual(f.session().choices, { 0: "A", 1: "A,B" });
  f.press("option-multi-toggle");
  f.press("option-row-B", { key: "Enter" });
  assert.equal(f.session().activeQuestion, 1, "Enter does not advance an already answered question");

  for (const input of [{ key: "Enter" }, { detail: 0 }]) {
    const fresh = await fixture(t, { count: 3 });
    fresh.press("option-row-B", input);
    assert.equal(fresh.session().activeQuestion, 1);
    assert.deepEqual(fresh.session().choices, { 0: "B" }, "Enter answers only the question that was active");
  }
});

const connection = "Couldn't reach Paseo. Your answer was not sent and is still on the card; press Send again when connected.";
const ended = "This conversation has ended, so the answer was not sent. Open the conversation to check.";
const unconfirmed = require("../client/locales/en.json").answerCard.sendUnconfirmed;
const sdkError = (reason, code) => Object.assign(new Error(reason), { code });

test("send errors use fixed copy and keep the raw reason in a fresh, collapsed Details toggle", async t => {
  const f = await fixture(t, { host: settingsHost({ sendHold: false }) });
  const cases = [
    [new Error("Failed to fetch"), connection],
    [sdkError("Transport not connected", "DAEMON_CONNECTION_LOST"), connection],
    [sdkError("Timed out waiting for connection to send message", "DAEMON_REQUEST_TIMEOUT"), connection],
    [new Error("Agent is archived: sample"), ended],
    [new Error("Conversation has ended"), ended],
    [new Error("Host rejected the answer\nAdditional diagnostic"), unconfirmed],
    [sdkError("No response to send_agent_message_request after 30000ms", "DAEMON_REQUEST_TIMEOUT"), unconfirmed],
    [sdkError("Relay lost after dispatch", "DAEMON_CONNECTION_LOST"), unconfirmed],
    [new Error("Timed out"), unconfirmed],
  ];
  f.press("option-row-B");
  for (const [error, copy] of [...cases, cases.at(-1)]) {
    f.s.setOptionSender(async () => { throw error; });
    await f.s.sendAnswer("a", at);
    assert.equal(f.label("option-send-error"), copy);
    assert.equal(f.one("option-send-error").props.accessibilityRole, "alert");
    assert.ok(!f.h.text(f.draw()).includes(error.message), "collapsed details do not render the reason");
    assert.equal(f.label("option-send-error-details"), "Details");
    assert.equal(f.one("option-send-error-details").props.accessibilityState.expanded, false);
    assert.equal(f.one("option-send-error-reason"), undefined);
    f.press("option-send-error-details");
    assert.equal(f.one("option-send-error-details").props.accessibilityState.expanded, true);
    assert.equal(f.label("option-send-error-reason"), error.message);
    assert.equal(f.label("option-send-error"), copy);
    assert.deepEqual(f.session().choices, { 0: "B" });
    assert.equal(f.one("option-send").props.disabled, false);
  }
  f.press("option-send-error-details");
  assert.equal(f.one("option-send-error-reason"), undefined);
  const sent = [];
  f.s.setOptionSender(async (_agentId, text) => { sent.push(text); });
  f.press("option-send");
  await new Promise(setImmediate);
  assert.deepEqual(sent, ["1B"]);
  assert.equal(f.one("option-send-error"), undefined);
  await f.prefs.refreshEnhancerPreferences();
  assert.equal(f.host.preferences.cardIntroSeen, true);
});

for (const [locale, notSent] of [["en", /was not sent/i], ["zh-CN", /没发出去/]]) {
  for (const [scenario, reason] of [
    ["a missing outcome", "agent_request_outcome_unknown"],
    ["a run-start deadline", "Codex run did not start within 30 seconds (phase: run start)"],
  ]) {
    test(`${scenario} leaves the send unconfirmed in ${locale}`, async t => {
      const f = await fixture(t, { locale });
      f.press("option-row-B");
      f.s.setOptionSender(async () => { throw new Error(reason); });
      await f.s.sendAnswer("a", at);
      const notice = f.label("option-send-error");
      assert.doesNotMatch(notice, notSent, "the main notice must not claim the answer was not sent");
      assert.equal(notice, require(`../client/locales/${locale}.json`).answerCard.sendUnconfirmed);
      assert.equal(f.one("option-send-error-reason"), undefined);
      f.press("option-send-error-details");
      assert.equal(f.label("option-send-error-reason"), reason);
    });
  }
}

test("a timeline echo wins if the transport later loses the acknowledgement", async t => {
  const f = await fixture(t);
  f.press("option-row-B");
  f.s.setOptionSender(async (agentId, text) => {
    f.s.publishUserMessage(agentId, at + 1, text);
    throw sdkError("No response to send_agent_message_request after 30000ms", "DAEMON_REQUEST_TIMEOUT");
  });
  await f.s.sendAnswer("a", at);
  assert.equal(f.session().sendState, "sent");
  assert.equal(f.one("option-send-error"), undefined);
  await f.prefs.refreshEnhancerPreferences();
  assert.equal(f.host.preferences.cardIntroSeen, true);
});

test("Got it dismisses the intro across cards and fresh clients, and the copy follows Undo", async t => {
  const f = await fixture(t);
  f.setDecisionsForAgentReader(async () => ({ decisions: [] }));
  f.draw();
  await new Promise(setImmediate);
  assert.equal(f.prefs.getEnhancerPreferences().cardIntroSeen, false);
  assert.equal(f.label("option-card-intro-text"), "Pick an option and press Send. Your answer is sent as a chat message; you can undo it for 5 seconds.");
  await f.prefs.updateEnhancerPreferences({ sendHold: false });
  assert.equal(f.label("option-card-intro-text"), "Pick an option and press Send. Your answer is sent as a chat message.");
  assert.equal(f.label("option-card-intro-dismiss"), "Got it");
  f.press("option-card-intro-dismiss");
  assert.equal(f.one("option-card-intro"), undefined);
  assert.equal(f.one("option-card-intro", f.draw("b")), undefined);
  await f.prefs.refreshEnhancerPreferences();
  assert.equal(f.host.preferences.cardIntroSeen, true);
  const fresh = await fixture(t, { host: f.host, surface: "dock" });
  fresh.setDecisionsForAgentReader(async () => ({ decisions: [] }));
  fresh.draw();
  await new Promise(setImmediate);
  assert.equal(fresh.one("option-card-intro"), undefined);
});

test("the intro waits for decisions, stays hidden in the queue, and does not consume the preference", async t => {
  const f = await fixture(t);
  f.h.load("client/answer-context.ts").publishCardContexts("a", new Map([[at, { asked: "Compare options", toolCalls: 0, files: null, plan: null, fileDetails: [], moreFiles: 0, readFiles: 0, commands: [], moreCommands: 0 }]]));
  f.setDecisionsForAgentReader(async ({ agentId }) => ({ decisions: agentId === "a" ? [
    { key: "earlier", at, letter: "A", questionText: "Which option?", optionText: "Choice one" },
  ] : [] }));
  assert.equal(f.one("option-card-intro"), undefined, "no flash while the decision read is pending");
  await new Promise(setImmediate);
  assert.ok(f.one("option-decisions-toggle"));
  assert.equal(f.one("option-card-intro"), undefined);
  const queue = { title: "Conversation", send: async () => {}, blocked: null, isCurrent: () => true };
  f.draw("b", queue);
  await new Promise(setImmediate);
  assert.equal(f.one("option-card-intro", f.draw("b", queue)), undefined);
  assert.equal(f.prefs.getEnhancerPreferences().cardIntroSeen, false);
  assert.ok(f.one("option-card-intro", f.draw("b")));
});

test("drawing a queue card after a conversation card still renders the option card", async t => {
  const f = await fixture(t);
  assert.ok(f.one("option-card"));
  const queue = { title: "Conversation", send: async () => {}, blocked: null, isCurrent: () => true };
  const tree = f.draw("b", queue);
  assert.ok(f.one("option-card", tree), "a queue on a mounted card must not break the hook order");
});

test("a failed decision read hides the intro without marking it seen", async t => {
  const f = await fixture(t);
  let reads = 0;
  f.setDecisionsForAgentReader(async () => {
    reads++;
    throw new Error("Decision read failed");
  });
  f.draw();
  await new Promise(setImmediate);
  assert.equal(reads, 1);
  assert.equal(f.one("option-card-intro"), undefined, "a failed read is not proof that there are no decisions");
  assert.equal(f.prefs.getEnhancerPreferences().cardIntroSeen, false);
  assert.equal(Object.hasOwn(f.host.preferences, "cardIntroSeen"), false);
});

test("the intro stays hidden when there is no decision reader", async t => {
  const f = await fixture(t);
  assert.equal(f.one("option-card-intro"), undefined);
});

test("a failed send and an undone hold keep the intro, but a completed held partial send persists it", async t => {
  const f = await fixture(t, { count: 2, surface: "dock" });
  f.setDecisionsForAgentReader(async () => ({ decisions: [] }));
  f.draw();
  await new Promise(setImmediate);
  f.press("option-row-A");
  f.press("option-send-answered");
  assert.ok(f.one("option-card-intro"));
  f.press("option-hold-undo");
  assert.equal(f.prefs.getEnhancerPreferences().cardIntroSeen, false);
  f.s.setOptionSender(async () => { throw new Error("Unavailable"); });
  f.press("option-send-answered");
  await f.s.sendHeldAnswer("a", at);
  assert.ok(f.one("option-card-intro"));
  assert.equal(f.host.preferences.cardIntroSeen, undefined);
  const sent = [];
  f.s.setOptionSender(async (_agentId, text) => { sent.push(text); });
  f.press("option-send-answered");
  await f.s.sendHeldAnswer("a", at);
  assert.deepEqual(sent, ["1A"]);
  f.draw("b");
  await new Promise(setImmediate);
  assert.equal(f.one("option-card-intro", f.draw("b")), undefined);
  await f.prefs.refreshEnhancerPreferences();
  const fresh = await fixture(t, { host: f.host });
  fresh.setDecisionsForAgentReader(async () => ({ decisions: [] }));
  fresh.draw();
  await new Promise(setImmediate);
  assert.equal(fresh.one("option-card-intro"), undefined);
});
