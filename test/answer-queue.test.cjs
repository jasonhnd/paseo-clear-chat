const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const NOW = Date.UTC(2026, 0, 4, 12);
const FIRST = NOW - 600_000;
const SECOND = NOW - 120_000;
const OLDER = FIRST - 120_000;
const reply = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";
const two = "1) Which plan?\nA. Ship\nB. Wait\n\n2) Which day?\nA. Today\nB. Tomorrow\n\nReply with 1A 2B.";
// A Multiple question with a cap: three ticks go past the limit and ask twice.
const cappedMulti = "1) Which files? Select all that apply. Pick up to 2 files.\nA alpha.ts\nB beta.ts\nC gamma.ts\n\nReply: A";
const row = (agentId, title, askedAt) => ({ agentId, title, askedAt, questionCount: 1, firstQuestionTitle: "Which plan?" });
const amber = row("amber", "Amber conversation", FIRST);
const blue = row("blue", "Blue conversation", SECOND);
const older = row("older", "Older conversation", OLDER);
const entry = (type, text, at) => ({ timestamp: new Date(at).toISOString(), item: { type, text } });
const assistant = (at, text = reply) => entry("assistant_message", text, at);
const user = (at, text) => entry("user_message", text, at);
function page(id, entries, patch = {}) {
  return { agentId: id, agent: { id, status: "idle", lastUserMessageAt: null }, entries, ...patch };
}
const turn = () => new Promise(setImmediate);

const { readQueueReply, queueRowsWithVerifiedReplyText } = createTsModules().load("client/answer-queue.ts");
const machine = at => user(at, "Supervised process worker started");
function queueReadHandle(status, lastUserAt, entries) {
  const agent = { id: "amber", status, lastUserMessageAt: new Date(lastUserAt).toISOString() };
  return { id: agent.id, timeline: { refetch: async () => page(agent.id, entries, { agent }) } };
}

for (const [status, skew] of [["running", 6], ["idle", 8], ["running", 400]]) {
  test(`readQueueReply keeps the waiting reply when a machine message has ${skew} ms of skew while ${status}`, async () => {
    const machineAt = FIRST + 1000;
    const handle = queueReadHandle(status, machineAt + skew, [assistant(FIRST), machine(machineAt)]);
    const running = status === "running";
    assert.deepEqual(await readQueueReply(handle, running), { at: FIRST, text: reply, running });
  });
}

for (const [label, entries, lastUserAt] of [
  ["the newer message is missing by 30 seconds", [assistant(FIRST), machine(FIRST + 1000)], FIRST + 31_000],
  ["the newer message is missing by 5 seconds", [assistant(FIRST), machine(FIRST + 1000)], FIRST + 6000],
  ["only a pre-question user row is present and the snapshot is far newer", [machine(FIRST - 1), assistant(FIRST)], FIRST + 1000],
  ["only a pre-question user row is present even within the skew window", [machine(FIRST - 1), assistant(FIRST)], FIRST + 5],
]) {
  test(`readQueueReply rejects the tail when ${label}`, async () => {
    const handle = queueReadHandle("idle", lastUserAt, entries);
    await assert.rejects(readQueueReply(handle), { message: "The conversation is newer than its timeline" });
  });
}

test("queueRowsWithVerifiedReplyText keeps the asking reply text and drops a later reply's prose", () => {
  const asked = { agentId: "amber", title: "Amber conversation", askedAt: FIRST, questionCount: 1, firstQuestionTitle: "Which plan?" };
  assert.equal(queueRowsWithVerifiedReplyText([{ ...asked, replyText: reply }])[0].replyText, reply);
  const dropped = queueRowsWithVerifiedReplyText([{ ...asked, replyText: "Still thinking about it." }])[0];
  assert.equal("replyText" in dropped, false);
  assert.equal(dropped.askedAt, FIRST);
});

test("the queue card opens and sends when the scan row names a later prose reply as its text", async t => {
  const q = fixture(t);
  q.state.rows = [{ ...amber, replyText: "Still thinking about it." }, blue];
  q.state.pages.set("amber", page("amber", [assistant(FIRST), assistant(FIRST + 1, "Still thinking about it.")]));
  await q.settle();
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]]);
});

test("readQueueReply reads the question through a host system-error row", async () => {
  // The host appends a failed turn as an assistant row starting "[System Error]"; the
  // question before it is still the reply the card sends against.
  const handle = queueReadHandle("error", FIRST, [
    assistant(FIRST),
    entry("assistant_message", "[System Error] ACP agent exited unexpectedly (1)", FIRST + 1000),
  ]);
  assert.deepEqual(await readQueueReply(handle), { at: FIRST, text: reply, running: false });
});

test("readQueueReply walks back past an ordinary prose reply to the waiting question", async () => {
  const handle = queueReadHandle("idle", FIRST, [
    assistant(FIRST),
    entry("assistant_message", "Still thinking about it.", FIRST + 1000),
  ]);
  assert.deepEqual(await readQueueReply(handle), { at: FIRST, text: reply, running: false });
});

test("readQueueReply keeps the earlier question waiting through a host system-error row and prose", async () => {
  const handle = queueReadHandle("idle", FIRST, [
    assistant(FIRST),
    entry("assistant_message", "Done. Anything else?", FIRST + 1000),
    entry("assistant_message", "[System Error] ACP agent exited unexpectedly (1)", FIRST + 2000),
  ]);
  assert.deepEqual(await readQueueReply(handle), { at: FIRST, text: reply, running: false });
});

test("readQueueReply reads the question through a host command-error row", async () => {
  const handle = queueReadHandle("idle", FIRST, [
    assistant(FIRST),
    entry("assistant_message", "[Error] plugin command failed", FIRST + 1000),
  ]);
  assert.deepEqual(await readQueueReply(handle), { at: FIRST, text: reply, running: false });
});

test("readQueueReply treats a user row with a host error prefix as the person's reply", async () => {
  const handle = queueReadHandle("idle", FIRST + 1000, [
    assistant(FIRST),
    user(FIRST + 1000, "[System Error] I got the same error"),
  ]);
  assert.equal(await readQueueReply(handle), null, "the person spoke, so the question no longer waits");
});

test("readQueueReply keeps the wait after an assistant reply that writes [Error] without the host space", async () => {
  const handle = queueReadHandle("idle", FIRST, [
    assistant(FIRST),
    entry("assistant_message", "[Error]: the tool printed a failure", FIRST + 1000),
  ]);
  assert.deepEqual(await readQueueReply(handle), { at: FIRST, text: reply, running: false });
});

function fixture(t, options = {}) {
  const state = { rows: [blue, amber], unchecked: [], directoryPartial: false, failure: false, pages: new Map([
    ["amber", page("amber", [assistant(FIRST, options.reply)])],
    ["blue", page("blue", [assistant(SECOND)])],
    ["older", page("older", [assistant(OLDER)])],
  ]) };
  const reads = [], sends = [], sendOptions = [], scans = [], refs = [];
  const agentListeners = new Map();
  const agents = {
    ref(ref) {
      refs.push(ref);
      const id = ref.id;
      return { id, timeline: { async refetch(input) {
        reads.push([id, input]);
        const value = state.pages.get(id);
        return typeof value === "function" ? value() : value;
      } }, current: () => options.permissionSnapshot?.(id), subscribe(listener) {
        agentListeners.set(id, listener);
        return () => { if (agentListeners.get(id) === listener) agentListeners.delete(id); };
      }, async send(text, sendOption) {
        sends.push([id, text]);
        sendOptions.push(sendOption);
        await options.onSend?.(id, text);
      } };
    },
  };
  const h = createToolHarness(options.platform ?? "ios", {
    locale: "en", width: options.width ?? (options.compact === false ? 1280 : 325), height: options.height,
    agents: options.agents,
    workspaces: options.workspaces,
    paseo: { agents },
    historyRpc: { async unanswered(input) {
      scans.push(input);
      if (state.failure) throw new Error("offline");
      return { rows: state.rows, unchecked: state.unchecked, checkedConversations: state.rows.map(row => row.agentId), listedConversations: [...state.rows, ...state.unchecked].map(row => row.agentId), directoryPartial: state.directoryPartial };
    } },
    preferences: { sendHold: options.hold ?? false, textScale: options.textScale ?? 1 },
  });
  const session = h.load("client/option-session.ts");
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  session.setOptionSender(() => assert.fail("the queue must not use the focused composer's sender"));
  t.after(() => { h.unmount(); session.abortSendHolds(); h.dispose(); });
  const props = {
    theme: { colors: {} }, layout: { compact: options.compact ?? true, platform: options.platform ?? "ios" },
    host: { id: "host" }, params: options.params ?? {}, navigation: options.navigation,
  };
  const draw = () => h.draw({ type: Screen, props });
  function all(id, root = draw()) { return h.nodes(root, node => node.props.testID === id); }
  function one(id, root) { return all(id, root)[0]; }
  function press(id) {
    const node = one(id);
    assert.ok(node, id);
    assert.equal(Boolean(node.props.disabled), false, id);
    node.props.onPress();
  }
  async function settle() {
    for (let i = 0; i < 5; i++) { draw(); await turn(); }
    return draw();
  }
  const updateAgent = agent => agentListeners.get(agent.id)?.({ kind: "upsert", agent });
  const listRows = () => all("answer-queue-row");
  const rowTitles = () => listRows().map(row => h.text(row).split("\n")[0]);
  const pick = index => listRows()[index].props.onPress();
  const key = (key, overrides = {}) => {
    let prevented = false;
    one("answer-queue").props.onKeyDown({
      key, nativeEvent: {}, target: { closest: () => null }, currentTarget: {},
      preventDefault() { prevented = true; }, stopPropagation() {}, ...overrides,
    });
    return prevented;
  };
  return { h, state, reads, refs, sends, sendOptions, scans, session, one, all, press, settle, updateAgent, listRows, rowTitles, pick, key };
}

function queueFocusProbe(q, document = { visibilityState: "visible", activeElement: null }) {
  const focused = [];
  const attach = (tree, title, visibility = {}) => {
    const card = q.one("option-card", tree);
    const nodes = new Map(q.h.nodes(card, node => /^option-(row-[A-Z]|send|stopped-confirm-send|limit-(trim|send-anyway|confirm|cancel))$/.test(node.props.testID ?? "")).map(({ props }) => {
      const id = props.testID;
      const element = {
        getAttribute: name => name === "data-testid" ? id : null,
        closest: selector => selector === '[data-testid^="option-row-"]' && id.startsWith("option-row-") ? element : null,
        matches: () => !!props.disabled,
        focus(options) { document.activeElement = element; focused.push([title, id, options]); },
      };
      return [`[data-testid="${id}"]`, element];
    }));
    card.props.ref({ ownerDocument: document, querySelector: selector => nodes.get(selector) ?? null, ...visibility });
  };
  const key = (value, overrides = {}) => {
    let stopped = false;
    const event = {
      key: value, nativeEvent: {}, target: document.activeElement, currentTarget: {}, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { stopped = true; }, ...overrides,
    };
    if (event.target?.getAttribute) q.one("option-card").props.onKeyDown(event);
    if (!stopped) q.one("answer-queue").props.onKeyDown(event);
    return event.defaultPrevented;
  };
  return { attach, focused, key };
}

for (const [label, text, letter] of [
  ["recommended option", "1) Pick one?\nA. Ship\nB. Wait\n\nRecommended: B", "B"],
  ["first option when there is no recommendation", "1) Pick one?\nA. Ship\nB. Wait\n\nReply with a letter.", "A"],
]) {
  test(`a card in the visible queue focuses its ${label} without refocusing on redraw`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const q = fixture(t, { compact: false, platform: "web", reply: text, textScale: 1.3 });
    const probe = queueFocusProbe(q);
    const tree = await q.settle();
    probe.attach(tree, amber.title);
    assert.equal(q.one("answer-queue-keyboard-hint", tree).props.style.fontSize, q.h.tokens.fs(13));
    assert.deepEqual(probe.focused, [], "focus waits until the new card has committed");
    t.mock.timers.tick(0);
    probe.attach(await q.settle(), amber.title);
    t.mock.timers.tick(0);
    assert.deepEqual(probe.focused, [[amber.title, `option-row-${letter}`, { preventScroll: true }]]);
  });
}

test("a queue card does not take focus if its screen is hidden at handoff", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const q = fixture(t, { compact: false, platform: "web" });
  const probe = queueFocusProbe(q);
  probe.attach(await q.settle(), amber.title, { checkVisibility: () => false });
  t.mock.timers.tick(0);
  assert.deepEqual(probe.focused, []);
});

test("J and K give the verified destination card focus and its letter key still reaches Send", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const q = fixture(t, { compact: false, platform: "web" });
  const probe = queueFocusProbe(q);
  const expected = (title, id) => [title, id, { preventScroll: true }];
  const bluePage = page("blue", [assistant(SECOND, "1) Pick one?\nA. Ship\nB. Wait\n\nRecommended: B")]);
  let finishVerification;
  q.state.pages.set("blue", () => new Promise(resolve => { finishVerification = resolve; }));

  probe.attach(await q.settle(), amber.title);
  t.mock.timers.tick(0);
  assert.equal(probe.key("j"), true);
  const loading = await q.settle();
  assert.equal(q.one("option-card", loading), undefined);
  t.mock.timers.tick(0);
  assert.deepEqual(probe.focused, [expected(amber.title, "option-row-A")]);

  finishVerification(bluePage);
  probe.attach(await q.settle(), blue.title);
  t.mock.timers.tick(0);
  assert.equal(probe.key("k"), true);
  probe.attach(await q.settle(), amber.title);
  t.mock.timers.tick(0);
  assert.equal(probe.key("b"), true);
  probe.attach(await q.settle(), amber.title);
  t.mock.timers.tick(0);
  assert.equal(q.session.getOptionSessionAt("amber", FIRST).choices[0], "B");
  assert.deepEqual(q.sends, []);
  assert.deepEqual(probe.focused, [expected(amber.title, "option-row-A"), expected(blue.title, "option-row-B"),
    expected(amber.title, "option-row-A"), expected(amber.title, "option-send")]);
});

test("list arrows keep row focus while J from the list hands focus to the new card", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const q = fixture(t, { compact: false, platform: "web" });
  const probe = queueFocusProbe(q);
  probe.attach(await q.settle(), amber.title);
  t.mock.timers.tick(0);
  const rowFocus = [];
  const rows = [0, 1].map(index => ({ focus: () => rowFocus.push(index) }));
  const fromList = index => ({
    target: { closest: selector => selector === '[data-testid="answer-queue-row"]' ? rows[index] : null },
    currentTarget: { querySelectorAll: () => rows },
  });
  assert.equal(q.key("j", fromList(0)), true);
  probe.attach(await q.settle(), blue.title);
  t.mock.timers.tick(0);
  assert.equal(q.key("ArrowUp", fromList(1)), true);
  probe.attach(await q.settle(), amber.title);
  t.mock.timers.tick(0);
  assert.deepEqual(rowFocus, [0]);
  assert.deepEqual(probe.focused.map(([title, id]) => [title, id]), [[amber.title, "option-row-A"], [blue.title, "option-row-A"]]);
});

test("a pending question on the active queue card only opens that conversation", async t => {
  const opened = [];
  const q = fixture(t, {
    navigation: { openAgent: target => opened.push(target) },
    permissionSnapshot: id => ({ id, status: "idle", pendingPermissions: [{ id: "permission", kind: "plan" }] }),
  });
  await q.settle();
  assert.match(q.h.text(q.one("option-pending-permission")), /waiting for you: plan approval/);
  q.updateAgent({ id: "amber", status: "idle", pendingPermissions: [{ id: "permission", kind: "question", actions: null }] });
  const notice = q.one("option-pending-permission");
  assert.match(q.h.text(notice), /This conversation is also waiting for you: question/);
  q.press("option-pending-permission-open");
  assert.deepEqual(opened, [{ agentId: "amber", serverId: "host" }]);
  assert.deepEqual(q.sends, []);
  q.updateAgent({ id: "amber", status: "idle", pendingPermissions: [] });
  assert.equal(q.one("option-pending-permission"), undefined);
});

test("a live running update explains the disabled Send and advances after verifying the reply", async t => {
  const agents = { amber: { status: "idle" } };
  const q = fixture(t, { agents });
  await q.settle();
  q.press("option-row-A");
  const staleSend = q.one("option-send").props.onPress;
  agents.amber.status = "running";
  q.state.pages.set("amber", page("amber", [assistant(FIRST), user(FIRST + 1, "1B")], { agent: { id: "amber", status: "running" } }));
  const send = q.one("option-send");
  assert.equal(send.props.disabled, true);
  assert.equal(q.h.text(send), "Waiting for the agent…");
  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-changed")), /Amber conversation/);
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
  staleSend();
  assert.deepEqual(q.sends, []);
});

test("the Answer queue renders Markdown and an option link does not choose or send", async t => {
  const source = "1) Choose **now**?\nA. Check _today_\n  Run `verify` and read [the guide](https://example.com/guide).\nB. Wait\n\nReply: A";
  const q = fixture(t, { reply: source });
  await q.settle();
  const body = q.one("option-question-content");
  const row = q.one("option-row-A", body);
  assert.doesNotMatch(q.h.text(body), /\*\*|`|\]\(/);
  assert.equal(row.props.accessibilityLabel, "A: Check today\nRun verify and read the guide.");
  const link = q.h.nodes(row, node => node.props.accessibilityRole === "link")[0];
  let stopped = false;
  link.props.onPress({ stopPropagation() { stopped = true; }, preventDefault() {} });
  if (!stopped) row.props.onPress();
  assert.equal(stopped, true);
  assert.deepEqual(q.h.links, ["https://example.com/guide"]);
  assert.deepEqual(q.sends, []);
  assert.equal(q.one("option-send").props.disabled, true);
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]]);
});

test("an inconclusive running check preserves the draft and lets the reader continue", async t => {
  const agents = { amber: { status: "idle" } };
  const q = fixture(t, { agents });
  await q.settle();
  q.press("option-row-A");
  agents.amber.status = "running";
  q.state.pages.set("amber", page("amber", [], { gap: true }));
  await q.settle();
  assert.equal(q.session.getOptionSessionAt("amber", FIRST).choices[0], "A");
  assert.ok(q.one("answer-queue-retry"));
  q.press("answer-queue-skip");
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
  assert.deepEqual(q.sends, []);
});

test("a complete refresh retires a missing active card but a partial refresh does not", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const q = fixture(t);
  await q.settle();
  q.state.rows = [blue];
  q.state.unchecked = [amber];
  q.press("answer-queue-refresh");
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Amber conversation/, "a partial scan cannot prove the card is gone");
  q.state.unchecked = [];
  q.press("answer-queue-refresh");
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
  assert.match(q.h.text(q.one("answer-queue-changed")), /Amber conversation/);
  assert.deepEqual(q.sends, []);
});

const draftStore = drafts => ({
  read: key => drafts.get(key),
  write: (key, draft) => { drafts.set(key, draft); },
  clear: key => { drafts.delete(key); },
});

test("a legacy draft cannot preselect letters on a replacement after reload", async t => {
  const replacement = reply.replace("Ship", "Restart");
  const q = fixture(t, { reply: replacement });
  const key = q.session.answerDraftKey("amber", FIRST);
  q.session.setAnswerDraftStore(draftStore(new Map([[key, {
    schema: 1, choices: { 0: "A" }, customDrafts: {}, customOpen: {}, activeQuestion: 0,
  }]])));
  // The ordinary timeline may hydrate the shared session before the queue opens.
  q.session.publishAssistantReply("amber", { at: FIRST, text: replacement });
  assert.equal(q.session.getOptionSessionAt("amber", FIRST).choices[0], "A");
  await q.settle();
  assert.equal(q.session.getOptionSessionAt("amber", FIRST).choices[0], undefined);
  assert.equal(q.one("option-send").props.disabled, true);
  q.one("option-send").props.onPress();
  assert.deepEqual(q.sends, []);
});

test("a saved draft restores choices and custom text only for its exact reply", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const drafts = new Map();
  const original = fixture(t, { reply: two });
  const store = draftStore(drafts);
  const { answerDraftSchema } = original.h.load("shared/settings.ts");
  original.session.setAnswerDraftStore({ ...store, write: (key, draft) => store.write(key, answerDraftSchema.parse(draft)) });
  await original.settle();
  original.session.choose("amber", 0, "A", FIRST);
  original.session.openCustom("amber", 1, FIRST);
  original.session.setCustomDraft("amber", 1, "Next Friday", FIRST);
  original.session.confirmCustom("amber", 1, FIRST);
  t.mock.timers.tick(400);
  await original.settle();
  const stored = drafts.get(original.session.answerDraftKey("amber", FIRST));
  assert.equal(stored.replyText, two);

  const same = fixture(t, { reply: two });
  same.session.setAnswerDraftStore(draftStore(drafts));
  await same.settle();
  assert.equal(same.session.getOptionSessionAt("amber", FIRST).choices[0], "A");
  assert.equal(same.session.getOptionSessionAt("amber", FIRST).customConfirmed[1], "Next Friday");

  const changed = fixture(t, { reply: two.replace("Ship", "Restart") });
  changed.session.setAnswerDraftStore(draftStore(drafts));
  await changed.settle();
  const card = changed.session.getOptionSessionAt("amber", FIRST);
  assert.deepEqual(card.choices, {});
  assert.deepEqual(card.customDrafts, {});
  assert.deepEqual(card.customConfirmed, {});
  assert.equal(changed.one("option-send").props.disabled, true);
  assert.deepEqual(changed.sends, []);
});

test("a queue row cannot open a different reply at the same timestamp", async t => {
  const q = fixture(t, { reply: reply.replace("Ship", "Restart") });
  q.state.rows = [blue, { ...amber, replyText: reply }];
  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-changed")), /Amber conversation/);
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
  assert.deepEqual(q.sends, []);
});

test("an archive event on the bound handle rechecks and advances without sending", async t => {
  const q = fixture(t);
  await q.settle();
  q.press("option-row-A");
  const agent = { id: "amber", status: "idle", archivedAt: new Date(NOW).toISOString() };
  q.state.pages.set("amber", page("amber", [assistant(FIRST)], { agent }));
  q.updateAgent(agent);
  const send = q.one("option-send");
  assert.equal(send.props.disabled, true);
  assert.equal(q.h.text(send), "Conversation archived");
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
  assert.deepEqual(q.sends, []);
});

test("a failed turn's system-error row still opens the stopped row's question card", async t => {
  // The server now keeps the row; this walks the card read with the same page shape the
  // host writes, so the queue's row, warning and card are all exercised together.
  const q = fixture(t, { compact: false, agents: { amber: { status: "error" } } });
  q.state.rows = [{ ...amber, status: "error" }, blue];
  q.state.pages.set("amber", page("amber", [
    assistant(FIRST),
    entry("assistant_message", "[System Error] ACP agent exited unexpectedly (1)", FIRST + 1000),
  ], { agent: { id: "amber", status: "error", lastUserMessageAt: new Date(FIRST).toISOString() } }));
  await q.settle();
  assert.match(q.h.text(q.listRows()[0]), /Agent stopped/);
  assert.ok(q.one("option-card"), "the waiting card is still open");
  assert.match(q.h.text(q.one("option-question-stem")), /Which plan\?/);
});

test("a stopped agent is named on the row and the card, and Send asks once before sending", async t => {
  const opened = [];
  const q = fixture(t, { compact: false, agents: { amber: { status: "error" } }, navigation: { openAgent: target => opened.push(target) } });
  q.state.rows = [{ ...amber, status: "error" }, blue];
  await q.settle();
  assert.match(q.h.text(q.listRows()[0]), /Agent stopped/);
  const notice = q.one("answer-queue-agent-stopped");
  assert.ok(notice, "the card names the stopped agent");
  assert.match(q.h.text(notice), /This agent stopped before you answered\. The answer may not be delivered\./);
  q.press("answer-queue-open-agent");
  assert.deepEqual(opened, [{ agentId: "amber", serverId: "host" }]);

  q.press("option-row-A");
  const send = q.one("option-send");
  assert.equal(send.props.disabled, false, "a stopped agent never disables the answer");
  assert.equal(q.h.text(send), "Answer anyway");
  q.press("option-send");
  assert.deepEqual(q.sends, [], "the first press only asks");
  assert.ok(q.one("option-stopped-confirm"), "the confirmation replaces nothing and appears in place");
  assert.match(q.h.text(q.one("option-stopped-confirm-text")), /Send the answer anyway\?/);
  q.press("option-stopped-confirm-send");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]], "the confirmed answer keeps the ordinary message");
});

test("a closed conversation is named as closed and keeps the same confirmation", async t => {
  const q = fixture(t, { compact: false, agents: { amber: { status: "closed" } } });
  q.state.rows = [{ ...amber, status: "closed" }, blue];
  await q.settle();
  assert.match(q.h.text(q.listRows()[0]), /Conversation closed/);
  assert.match(q.h.text(q.one("answer-queue-agent-stopped")), /stopped before you answered/);
  q.press("option-row-A");
  assert.equal(q.h.text(q.one("option-send")), "Answer anyway");
  q.press("option-send");
  assert.deepEqual(q.sends, []);
  assert.ok(q.one("option-stopped-confirm"));
});

for (const status of ["idle", "initializing"]) {
  test(`a ${status} agent keeps the ordinary Send and sends on the first press`, async t => {
    const q = fixture(t, { compact: false, agents: { amber: { status } } });
    q.state.rows = [{ ...amber, status }, blue];
    await q.settle();
    assert.doesNotMatch(q.h.text(q.listRows()[0]), /Agent stopped|Conversation closed/);
    assert.equal(q.one("answer-queue-agent-stopped"), undefined);
    q.press("option-row-A");
    assert.equal(q.h.text(q.one("option-send")), "Send to Amber conversation");
    q.press("option-send");
    await q.settle();
    assert.deepEqual(q.sends, [["amber", "1A"]]);
  });
}

test("a row without a status and no live snapshot keeps today's card", async t => {
  const q = fixture(t, { compact: false });
  await q.settle();
  assert.doesNotMatch(q.h.text(q.listRows()[0]), /Agent stopped|Conversation closed/);
  assert.equal(q.one("answer-queue-agent-stopped"), undefined);
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]]);
});

test("a recovered agent clears the warning and a pending confirmation", async t => {
  const agents = { amber: { status: "error" } };
  const q = fixture(t, { compact: false, agents });
  q.state.rows = [{ ...amber, status: "error" }, blue];
  await q.settle();
  q.press("option-row-A");
  q.press("option-send");
  assert.ok(q.one("option-stopped-confirm"));
  agents.amber.status = "idle";
  q.updateAgent({ id: "amber", status: "idle" });
  await q.settle();
  assert.equal(q.one("option-stopped-confirm"), undefined);
  assert.equal(q.one("answer-queue-agent-stopped"), undefined);
  assert.doesNotMatch(q.h.text(q.listRows()[0]), /Agent stopped/);
  assert.equal(q.h.text(q.one("option-send")), "Send to Amber conversation");
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]]);
});

test("a live error appears on the open card and on its row", async t => {
  const agents = { amber: { status: "idle" } };
  const q = fixture(t, { compact: false, agents });
  q.state.rows = [{ ...amber, status: "idle" }, blue];
  await q.settle();
  q.press("option-row-A");
  assert.equal(q.one("answer-queue-agent-stopped"), undefined);
  agents.amber.status = "error";
  q.updateAgent({ id: "amber", status: "error" });
  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-agent-stopped")), /stopped before you answered/);
  assert.match(q.h.text(q.listRows()[0]), /Agent stopped/);
  assert.equal(q.h.text(q.one("option-send")), "Answer anyway");
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, []);
  assert.ok(q.one("option-stopped-confirm"));
});

test("an archived conversation keeps the archived label even when its status is error", async t => {
  const q = fixture(t, { agents: { amber: { status: "error" } } });
  q.state.rows = [{ ...amber, status: "error" }, blue];
  await q.settle();
  q.press("option-row-A");
  const agent = { id: "amber", status: "error", archivedAt: new Date(NOW).toISOString() };
  q.state.pages.set("amber", page("amber", [assistant(FIRST)], { agent }));
  q.updateAgent(agent);
  const send = q.one("option-send");
  assert.equal(send.props.disabled, true);
  assert.equal(q.h.text(send), "Conversation archived");
  assert.notEqual(q.h.text(send), "Answer anyway");
  assert.equal(q.one("answer-queue-agent-stopped"), undefined, "the archive label is not doubled");
});

test("a partial answer on a stopped agent asks once and sends the same partial text", async t => {
  const q = fixture(t, { compact: false, agents: { amber: { status: "error" } }, reply: two });
  q.state.rows = [{ ...amber, status: "error" }, blue];
  await q.settle();
  q.press("option-row-A");
  q.press("option-send-answered");
  assert.deepEqual(q.sends, []);
  assert.ok(q.one("option-stopped-confirm"));
  q.press("option-stopped-confirm-send");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]]);
});

test("an over-cap answer on a stopped agent clears both gates and keeps the same text", async t => {
  const q = fixture(t, { compact: false, agents: { amber: { status: "error" } }, reply: cappedMulti });
  q.state.rows = [{ ...amber, status: "error" }, blue];
  await q.settle();
  q.press("option-row-A");
  q.press("option-row-B");
  q.press("option-row-C");
  q.press("option-send");
  assert.deepEqual(q.sends, [], "the stopped gate asks before the cap warning");
  assert.ok(q.one("option-stopped-confirm"));
  assert.equal(q.one("option-multi-limit-over"), undefined, "the cap warning waits behind the stopped gate");
  q.press("option-stopped-confirm-send");
  assert.deepEqual(q.sends, [], "the cap still needs its own answer");
  assert.equal(q.one("option-stopped-confirm"), undefined);
  assert.equal(q.h.text(q.one("option-multi-limit-over")), "The question asks for at most 2; 3 are selected.");
  q.press("option-limit-send-anyway");
  assert.equal(q.h.text(q.one("option-limit-confirm-text")), "Send more than the limit?");
  q.press("option-limit-confirm");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A,B,C"]], "the confirmed text is exactly what the card held");
});

test("the stopped confirmation hands keyboard focus to its own Send anyway, then to Keep only", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const q = fixture(t, { compact: false, platform: "web", agents: { amber: { status: "error" } }, reply: cappedMulti });
  q.state.rows = [{ ...amber, status: "error" }, blue];
  const probe = queueFocusProbe(q);
  probe.attach(await q.settle(), amber.title);
  t.mock.timers.tick(0);
  q.press("option-row-A");
  q.press("option-row-B");
  q.press("option-row-C");
  probe.attach(await q.settle(), amber.title);
  t.mock.timers.tick(0);
  probe.focused.length = 0;
  q.press("option-send");
  probe.attach(await q.settle(), amber.title);
  t.mock.timers.tick(0);
  assert.deepEqual(probe.focused.map(([, id]) => id), ["option-stopped-confirm-send"]);
  probe.focused.length = 0;
  const stoppedSend = q.one("option-stopped-confirm-send");
  assert.ok(stoppedSend);
  stoppedSend.props.onPress({ nativeEvent: { key: "Enter" } });
  probe.attach(await q.settle(), amber.title);
  t.mock.timers.tick(0);
  assert.deepEqual(probe.focused.map(([, id]) => id), ["option-limit-trim"]);
});

test("a refreshed replacement at the same timestamp gets a fresh card, not the old selections", async t => {
  const q = fixture(t, { hold: true });
  q.state.rows = [blue, { ...amber, replyText: reply }];
  await q.settle();
  q.press("option-row-A");
  q.press("option-send");
  const staleSendNow = q.one("option-hold-send").props.onPress;
  const replacement = reply.replace("Ship", "Restart");
  q.state.rows = [blue, { ...amber, replyText: replacement }];
  q.state.pages.set("amber", page("amber", [assistant(FIRST, replacement)]));
  q.press("answer-queue-refresh");
  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-changed")), /Amber conversation/);
  assert.equal(q.session.getOptionSessionAt("amber", FIRST).replyText, replacement);
  assert.equal(q.session.getOptionSessionAt("amber", FIRST).choices[0], undefined);
  q.press("option-row-B");
  q.press("option-send");
  staleSendNow();
  assert.ok(q.one("option-hold-send"), "the old handler cannot consume the replacement's countdown");
  assert.deepEqual(q.sends, []);
  q.press("option-hold-undo");
});

test("compact queue orders the list, uses large controls, pins Send and advances after the receipt", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const q = fixture(t);
  q.press("answer-queue-list-toggle");
  await q.settle();
  assert.deepEqual(q.scans, [{ fresh: true, queue: true }]);
  assert.deepEqual(q.refs.map(ref => [ref.hostId, ref.id]), [["host", "amber"]]);
  const rows = q.all("answer-queue-row");
  assert.deepEqual(rows.map(row => q.h.text(row).split("\n")[0]), [amber.title, blue.title]);
  assert.equal(q.all("option-card").length, 1);
  const options = q.one("answer-queue-card-scroll");
  const footer = q.one("answer-queue-footer");
  assert.equal(q.all("option-send", options).length, 0, "Send stays outside the scrolling options");
  assert.equal(q.one("option-send", footer).props.style[0].minHeight, 50);
  assert.equal(q.one("option-multi-toggle", options).props.style[0].minHeight, 44,
    "the Multiple switch grows from 30 to a 44-point target");
  assert.match(q.h.text(q.one("option-send", footer)), /Answer Q1 to send to Amber conversation/);
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]]);
  assert.match(q.sendOptions[0].messageId, new RegExp(`^clear-chat-answer:${FIRST}:`));
  assert.deepEqual(q.reads.map(([id]) => id), ["amber", "amber"]);
  assert.equal(q.h.text(q.one("answer-queue-receipt")), "Sent to Amber conversation");
  assert.equal(q.all("option-card").length, 0, "no second card is shown over the receipt");
  t.mock.timers.tick(1499);
  assert.ok(q.one("answer-queue-receipt"));
  t.mock.timers.tick(1);
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Answer Q1 to send to Blue conversation/);
  assert.equal(q.all("option-card").length, 1);
  assert.equal(q.all("answer-queue-row").length, 1, "a lagging scan cannot bring back a sent card");
});

test("the queue reuses the earlier option without dispatching until Send finishes its hold", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const q = fixture(t, { agents: { amber: { status: "idle", cwd: "/work/project" } }, hold: true });
  const last = q.h.load("client/last-decision.ts");
  last.setLastDecisionReader(async () => ({ matches: [{
    questionIndex: 0, at: OLDER, agentId: "older", title: "Earlier conversation",
    questionText: "Which plan?", letter: "B", optionText: "Ship", note: null,
    options: [{ letter: "A", text: "Wait" }, { letter: "B", text: "Ship" }],
  }] }));
  t.after(() => last.setLastDecisionReader(null));
  await q.settle();
  assert.equal(q.h.text(q.one("option-last-time-reuse")), "Use last time's B");
  assert.equal(q.one("option-send").props.disabled, true);

  q.press("option-last-time-reuse");
  assert.equal(q.one("option-row-A").props.accessibilityState.selected, true);
  assert.equal(q.one("option-send").props.disabled, false);
  assert.equal(q.h.text(q.one("option-send")), "Send to Amber conversation");
  assert.deepEqual(q.reads.map(([id]) => id), ["amber"], "selection does not start the send check");
  assert.deepEqual(q.sends, []);

  q.press("option-send");
  assert.equal(q.h.text(q.one("option-hold-countdown")), "Sending in 5s");
  t.mock.timers.tick(4999);
  assert.deepEqual(q.sends, []);
  t.mock.timers.tick(1);
  await q.settle();
  assert.deepEqual(q.reads.map(([id]) => id), ["amber", "amber"]);
  assert.deepEqual(q.sends, [["amber", "1A"]]);
});

test("a reorder cannot retarget a held answer, and an old Undo cannot cancel the next card", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const q = fixture(t, { hold: true, platform: "web", compact: false });
  await q.settle();
  q.press("option-row-B");
  q.press("option-send");
  const undoAmber = q.one("option-hold-undo").props.onPress;
  assert.equal(q.h.text(q.one("option-hold-countdown")), "Sending in 5s");
  q.state.rows = [blue, older, amber];
  q.press("answer-queue-refresh");
  await q.settle();
  assert.equal(q.h.text(q.one("option-hold-send")), "Send now to Amber conversation");
  t.mock.timers.tick(4999);
  assert.deepEqual(q.sends, []);
  t.mock.timers.tick(1);
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1B"]]);
  assert.ok(q.one("answer-queue-receipt"));
  t.mock.timers.tick(1500);
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Older conversation/);
  q.press("option-row-A");
  q.press("option-send");
  undoAmber();
  assert.ok(q.one("option-hold-undo"), "the next card still has its own countdown");
  q.press("option-hold-undo");
  assert.equal(q.session.getOptionSessionAt("older", OLDER).choices[0], "A");
  t.mock.timers.tick(5000);
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1B"]]);
});

for (const [label, change, dispatch] of [
  ["a reply from another device during Undo", () => page("amber", [assistant(FIRST), user(FIRST + 1, "1B")]), "timer"],
  ["the same answer from another device", () => page("amber", [assistant(FIRST), user(FIRST + 1, "1A")]), "send-now"],
  ["a different question set at the same timestamp", () => page("amber", [assistant(FIRST, reply.replace("Ship", "Restart"))]), "direct"],
  ["a newer question reply", () => page("amber", [assistant(FIRST), assistant(FIRST + 1, reply)]), "direct"],
  ["a running conversation", () => page("amber", [assistant(FIRST)], { agent: { id: "amber", status: "running" } }), "direct"],
]) {
  test(`the queue does not send after ${label}`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
    const q = fixture(t, { hold: dispatch !== "direct" });
    await q.settle();
    q.press("option-row-A");
    if (dispatch !== "direct") q.press("option-send");
    q.state.pages.set("amber", change());
    if (dispatch === "timer") t.mock.timers.tick(5000);
    if (dispatch === "send-now") q.press("option-hold-send");
    if (dispatch === "direct") q.press("option-send");
    await q.settle();
    assert.deepEqual(q.sends, []);
    assert.equal(q.one("answer-queue-receipt"), undefined);
    assert.match(q.h.text(q.one("answer-queue-changed")), /Amber conversation/);
    assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
  });
}

test("the queue still sends the waiting card after a newer prose reply", async t => {
  const q = fixture(t);
  await q.settle();
  q.press("option-row-A");
  q.state.pages.set("amber", page("amber", [assistant(FIRST), assistant(FIRST + 1, "All done.")]));
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]]);
});

test("an incomplete or wrong-agent timeline fails closed and preserves the answer for retry", async t => {
  const q = fixture(t);
  await q.settle();
  q.press("option-row-A");
  for (const invalid of [
    page("amber", [assistant(FIRST)], { gap: true }),
    page("blue", [assistant(FIRST)]),
    page("amber", [assistant(FIRST)], { agent: { id: "amber", status: "idle", lastUserMessageAt: new Date(FIRST + 1).toISOString() } }),
  ]) {
    q.state.pages.set("amber", invalid);
    q.press("option-send");
    await q.settle();
    assert.deepEqual(q.sends, []);
    assert.equal(q.h.text(q.one("option-send-error")), "Your answer was not sent. Press Send to try again.");
    assert.equal(q.session.getOptionSessionAt("amber", FIRST).choices[0], "A");
  }
  q.state.pages.set("amber", page("amber", [assistant(FIRST), user(FIRST + 1, "[System: continue]")]));
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]], "automation does not count as a human response");
});

test("a live answer arriving during verification wins over an older read response", async t => {
  const q = fixture(t);
  await q.settle();
  q.press("option-row-A");
  let finish;
  q.state.pages.set("amber", () => new Promise(resolve => { finish = resolve; }));
  q.press("option-send");
  assert.equal(typeof finish, "function");
  q.session.publishUserMessage("amber", FIRST + 1, "1A");
  assert.equal(q.one("answer-queue-receipt"), undefined, "the matching remote echo is not a send receipt");
  finish(page("amber", [assistant(FIRST)]));
  await q.settle();
  assert.deepEqual(q.sends, []);
  assert.match(q.h.text(q.one("answer-queue-changed")), /Amber conversation/);
});

test("a rejected send does not show a receipt or advance the queue", async t => {
  const q = fixture(t, { onSend() { throw new Error("Not connected"); } });
  await q.settle();
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]]);
  assert.equal(q.one("answer-queue-receipt"), undefined);
  assert.match(q.h.text(q.one("option-send-error")), /^Couldn't reach Paseo\./);
  assert.match(q.h.text(q.one("option-send")), /Amber conversation/);
});

test("partial Send now rechecks and uses the captured payload for its own conversation", async t => {
  const q = fixture(t, { hold: true, reply: two });
  await q.settle();
  q.press("option-row-B");
  assert.match(q.h.text(q.one("option-send-answered")), /Send 1\/2 to Amber conversation/);
  q.press("option-send-answered");
  q.press("option-hold-send");
  await q.settle();
  assert.deepEqual(q.reads.map(([id]) => id), ["amber", "amber"]);
  assert.deepEqual(q.sends, [["amber", "1B"]]);
});

test("a partial or failed queue scan is not presented as an empty queue", async t => {
  const q = fixture(t);
  q.state.rows = [];
  q.state.unchecked = [{ agentId: "amber", title: amber.title }];
  await q.settle();
  assert.equal(q.one("answer-queue-empty"), undefined);
  q.state.failure = true;
  q.press("answer-queue-refresh");
  await q.settle();
  assert.deepEqual(q.scans.at(-1), { fresh: true, queue: true, queueUnchecked: ["amber"] });
  assert.equal(q.one("answer-queue-empty"), undefined);
  q.state.unchecked = [];
  q.state.failure = false;
  q.press("answer-queue-refresh");
  await q.settle();
  assert.equal(q.h.text(q.one("answer-queue-empty")), "No questions waiting.");
});

test("a notification opens its card first, reveals the selected row and keeps the matching header when collapsed", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const q = fixture(t, { params: { agentId: "blue" } });
  await q.settle();
  const list = q.one("answer-queue-list");
  assert.ok(list, "the named row opens the list even in the compact layout");
  assert.deepEqual(q.reads.map(([id]) => id), ["blue"], "the older card is never loaded first");
  assert.deepEqual(q.rowTitles(), [amber.title, blue.title], "the list retains oldest-first order");
  const [first, second] = q.listRows();
  assert.equal(first.props.accessibilityState.selected, false);
  assert.equal(second.props.accessibilityState.selected, true);
  const scrolls = [];
  list.props.ref.current = { scrollTo: input => scrolls.push(input) };
  list.props.onLayout({ nativeEvent: { layout: { height: 44 } } });
  first.props.onLayout({ nativeEvent: { layout: { y: 0, height: 44 } } });
  second.props.onLayout({ nativeEvent: { layout: { y: 44, height: 44 } } });
  assert.deepEqual(scrolls, [{ y: 44, animated: false }]);
  q.press("answer-queue-list-toggle");
  assert.equal(q.one("answer-queue-list"), undefined);
  assert.equal(q.h.text(q.one("answer-queue-target")), "From notification: Blue conversation · answering");
  assert.match(q.h.text(q.one("option-send")), /Answer Q1 to send to Blue conversation/);
  q.press("answer-queue-list-toggle");
  q.pick(0);
  await q.settle();
  assert.equal(q.one("answer-queue-target"), undefined, "choosing a different card clears the named header");
  assert.match(q.h.text(q.one("option-send")), /Amber conversation/);
});

for (const [label, update] of [
  ["not in the scan", q => { q.state.rows = [amber, older]; }],
  ["answered since the scan", q => { q.state.pages.set("blue", page("blue", [assistant(SECOND), user(SECOND + 1, "1B")])); }],
  ["replaced since the scan", q => {
    q.state.rows = [amber, { ...blue, replyText: reply }];
    q.state.pages.set("blue", page("blue", [assistant(SECOND, reply.replace("Ship", "Restart"))]));
  }],
  ["archived since the scan", q => {
    q.state.pages.set("blue", page("blue", [assistant(SECOND)], { agent: { id: "blue", status: "idle", archivedAt: new Date(NOW).toISOString() } }));
  }],
]) {
  test(`a notified card ${label} falls back to the oldest waiting card without naming it as the notification`, async t => {
    const q = fixture(t, { params: { agentId: "blue" } });
    update(q);
    await q.settle();
    assert.equal(q.h.text(q.one("answer-queue-target")), "The question from the notification was already answered");
    assert.match(q.h.text(q.one("option-send")), q.state.rows.includes(older) ? /Older conversation/ : /Amber conversation/);
    assert.deepEqual(q.listRows().filter(row => row.props.accessibilityState.selected).length, 1);
  });
}

test("a notification header waits for the timeline check before claiming the card is ready", async t => {
  const q = fixture(t, { params: { agentId: "blue" } });
  let finish;
  q.state.pages.set("blue", () => new Promise(resolve => { finish = resolve; }));
  await q.settle();
  assert.equal(q.one("answer-queue-target"), undefined);
  assert.equal(q.one("option-card"), undefined);
  assert.deepEqual(q.reads.map(([id]) => id), ["blue"]);
  finish(page("blue", [assistant(SECOND)]));
  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-target")), /Blue conversation/);
});

test("a notification opens a card already in the Undo countdown and lets the reader undo it", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const q = fixture(t, { params: { agentId: "blue" }, hold: true });
  q.session.publishAssistantReply("blue", { at: SECOND, text: reply }, true);
  q.session.choose("blue", 0, "A", SECOND);
  assert.equal(q.session.startSendHold("blue", SECOND, 5000, async text => { q.sends.push(["blue", text]); }), true);

  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-target")), /From notification: Blue conversation/);
  assert.deepEqual(q.rowTitles(), [amber.title, blue.title]);
  assert.equal(q.listRows()[1].props.accessibilityState.selected, true);
  q.press("option-hold-undo");
  t.mock.timers.tick(5000);
  await q.settle();
  assert.deepEqual(q.sends, []);
  assert.equal(q.one("option-row-A").props.accessibilityState.selected, true);
});

test("a notification opens a card already sending and keeps its row selected", async t => {
  const q = fixture(t, { params: { agentId: "blue" } });
  q.session.publishAssistantReply("blue", { at: SECOND, text: reply }, true);
  q.session.choose("blue", 0, "A", SECOND);
  let finish;
  const dispatch = new Promise(resolve => { finish = resolve; });
  const sending = q.session.sendAnswer("blue", SECOND, () => dispatch);
  try {
    assert.equal(q.session.getOptionSessionAt("blue", SECOND).sending, true);
    await q.settle();
    assert.match(q.h.text(q.one("answer-queue-target")), /From notification: Blue conversation/);
    assert.deepEqual(q.rowTitles(), [amber.title, blue.title]);
    assert.equal(q.listRows()[1].props.accessibilityState.selected, true);
  } finally {
    finish();
    await sending;
  }
});

test("a notification waits for a complete scan before declaring an unchecked target answered", async t => {
  const q = fixture(t, { params: { agentId: "blue" } });
  q.state.rows = [amber];
  q.state.unchecked = [{ agentId: "blue", title: blue.title }];
  await q.settle();
  assert.equal(q.one("answer-queue-target"), undefined, "an unchecked target has no notification banner");
  assert.match(q.h.text(q.one("option-send")), /Amber conversation/);

  q.state.rows = [blue, amber];
  q.state.unchecked = [];
  q.press("answer-queue-refresh");
  await q.settle();
  assert.deepEqual(q.scans.at(-1), { fresh: true, queue: true, queueUnchecked: ["blue"] });
  assert.match(q.h.text(q.one("answer-queue-target")), /From notification: Blue conversation/);
  assert.equal(q.listRows()[1].props.accessibilityState.selected, true);
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
});

test("a notification waits for a complete scan before declaring a missing target answered", async t => {
  const q = fixture(t, { params: { agentId: "blue" } });
  q.state.rows = [amber];
  q.state.directoryPartial = true;
  await q.settle();
  assert.equal(q.one("answer-queue-target"), undefined, "a partial directory does not settle a missing target");

  q.state.failure = true;
  q.press("answer-queue-refresh");
  await q.settle();
  assert.equal(q.one("answer-queue-target"), undefined, "a scan error does not settle a missing target");

  q.state.failure = false;
  q.state.directoryPartial = false;
  q.press("answer-queue-refresh");
  await q.settle();
  assert.equal(q.h.text(q.one("answer-queue-target")), "The question from the notification was already answered");
  assert.match(q.h.text(q.one("option-send")), /Amber conversation/);
});

for (const status of ["partial", "error"]) {
  test(`a pending notification allows navigation when refresh ends in ${status} and lands when found`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
    const q = fixture(t, { params: { agentId: "blue" }, platform: "web", hold: true });
    q.state.rows = [amber, older];
    q.state.unchecked = [{ agentId: "blue", title: blue.title }];
    await q.settle();

    q.state.failure = status === "error";
    q.press("answer-queue-refresh");
    const screen = await q.settle();
    assert.deepEqual(q.scans.at(-1).queueUnchecked, ["blue"]);
    assert.match(q.h.text(screen), status === "error" ? /Couldn’t load the answer queue/ : /Some conversations couldn’t be checked/);
    assert.equal(q.one("answer-queue-target"), undefined);
    assert.match(q.h.text(q.one("option-send")), /Older conversation/);
    assert.equal(q.one("answer-queue-skip").props.disabled, false, `Skip stays enabled when refresh ends in ${status}`);
    assert.deepEqual(q.listRows().map(row => row.props.disabled), [false, false]);

    q.press("answer-queue-skip");
    await q.settle();
    assert.match(q.h.text(q.one("option-send")), /Amber conversation/);
    q.pick(1);
    await q.settle();
    assert.match(q.h.text(q.one("option-send")), /Older conversation/);
    assert.equal(q.key("k"), true);
    await q.settle();
    assert.match(q.h.text(q.one("option-send")), /Amber conversation/);
    assert.equal(q.key("j"), true);
    await q.settle();
    assert.match(q.h.text(q.one("option-send")), /Older conversation/);
    assert.equal(q.key("l"), true);
    await q.settle();
    assert.match(q.h.text(q.one("option-send")), /Amber conversation/);
    assert.equal(q.one("answer-queue-target"), undefined);

    q.press("option-row-A");
    q.press("option-send");
    assert.ok(q.one("option-hold-undo"));
    q.state.failure = false;
    q.state.rows = [amber, older, blue];
    q.state.unchecked = [];
    q.state.directoryPartial = true;
    q.press("answer-queue-refresh");
    await q.settle();
    assert.match(q.h.text(q.one("answer-queue-target")), /From notification: Blue conversation/);
    assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
    t.mock.timers.tick(5000);
    await q.settle();
    assert.deepEqual(q.sends, []);
    assert.equal(q.session.getOptionSessionAt("amber", FIRST).choices[0], "A");
  });
}

for (const [label, askedAt, rowIndex] of [
  ["a numeric card identity", SECOND, 1],
  ["a string card identity", String(SECOND), 1],
]) {
  test(`a notification carrying ${label} lands on that exact card`, async t => {
    const newerBlue = row("blue", "Blue conversation", SECOND);
    const q = fixture(t, { params: { agentId: "blue", askedAt } });
    q.state.rows = [amber, newerBlue];
    await q.settle();
    assert.match(q.h.text(q.one("answer-queue-target")), /From notification: Blue conversation/);
    assert.equal(q.listRows()[rowIndex].props.accessibilityState.selected, true);
    assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
    assert.deepEqual(q.reads.map(([id]) => id), ["blue"]);
  });
}

test("a notification whose named card is gone falls back to that conversation's first row", async t => {
  const q = fixture(t, { params: { agentId: "blue", askedAt: String(SECOND - 1000) }, compact: false });
  const replacement = row("blue", "Blue conversation", SECOND + 60_000);
  q.state.rows = [amber, replacement];
  // The scan lists a newer question in that conversation, so its timeline has to carry
  // that reply: a row and its timeline never disagree in a real scan, and the card would
  // rightly retire a row whose askedAt its timeline cannot confirm.
  q.state.pages.set("blue", page("blue", [assistant(SECOND + 60_000)]));
  await q.settle();
  assert.equal(q.h.text(q.one("answer-queue-target")), "The question from the notification was already answered");
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
  assert.equal(q.listRows()[1].props.accessibilityState.selected, true);
});

test("a legacy notification with only agentId still lands on that conversation's first row", async t => {
  const q = fixture(t, { params: { agentId: "blue" }, compact: false });
  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-target")), /From notification: Blue conversation/);
  assert.equal(q.listRows()[1].props.accessibilityState.selected, true);
});

test("a malformed card identity falls back to the conversation's first row without error", async t => {
  const q = fixture(t, { params: { agentId: "blue", askedAt: "not-a-number" }, compact: false });
  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-target")), /From notification: Blue conversation/);
  assert.equal(q.listRows()[1].props.accessibilityState.selected, true);
});

test("an empty card identity falls back to the conversation's first row without error", async t => {
  const q = fixture(t, { params: { agentId: "blue", askedAt: "" }, compact: false });
  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-target")), /From notification: Blue conversation/);
  assert.equal(q.listRows()[1].props.accessibilityState.selected, true);
});

test("a replayed page stamp still lands the notified question instead of claiming it was answered", async t => {
  // An ACP session/load replay rewrites the page's askedAt. The reply-text hash and the
  // directory's last user message survive it, and those are what the plugin already keys a
  // notification by, so the notification still names this card after the replay.
  const replayed = { ...row("blue", "Blue conversation", SECOND + 5_000), replyFingerprint: "fp-blue", lastUserMessageAt: FIRST };
  const q = fixture(t, {
    params: { agentId: "blue", askedAt: String(SECOND), replyFingerprint: "fp-blue", lastUserMessageAt: String(FIRST) },
    compact: false,
  });
  q.state.rows = [amber, replayed];
  q.state.pages.set("blue", page("blue", [assistant(SECOND + 5_000)]));
  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-target")), /From notification: Blue conversation/);
  assert.equal(q.listRows()[1].props.accessibilityState.selected, true);
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
});

test("a notification does not claim the card was answered before the queue scan is ready", async t => {
  // The scan is incomplete, so it cannot prove the named card is gone: the banner must not
  // tell the reader it was already answered while the list is still partial.
  const q = fixture(t, {
    params: { agentId: "blue", askedAt: String(SECOND), replyFingerprint: "fp-old", lastUserMessageAt: "null" },
    compact: false,
  });
  q.state.rows = [amber, { ...row("blue", "Blue conversation", SECOND + 1_000), replyFingerprint: "fp-other" }];
  q.state.pages.set("blue", page("blue", [assistant(SECOND + 1_000)]));
  q.state.directoryPartial = true;
  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-target")), /From notification: Blue conversation/);
  assert.equal(q.listRows()[1].props.accessibilityState.selected, true);
});

test("both stamps moving at once does not claim the notified question was answered", async t => {
  // The page stamp and the directory's last user message both moved, so neither the stable
  // identity nor the exact stamp names the card any more. The same reply text is still
  // waiting though, so the queue cannot confirm it was answered: open that conversation's
  // card without the already-answered banner.
  const moved = { ...row("blue", "Blue conversation", SECOND + 5_000), replyFingerprint: "fp-blue", lastUserMessageAt: FIRST + 60_000 };
  const q = fixture(t, {
    params: { agentId: "blue", askedAt: String(SECOND), replyFingerprint: "fp-blue", lastUserMessageAt: String(FIRST) },
    compact: false,
  });
  q.state.rows = [amber, moved];
  q.state.pages.set("blue", page("blue", [assistant(SECOND + 5_000)]));
  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-target")), /From notification: Blue conversation/);
  assert.doesNotMatch(q.h.text(q.one("answer-queue-target")), /already answered/);
  assert.equal(q.listRows()[1].props.accessibilityState.selected, true);
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
  // If namedCardGone ever stops checking the same-fingerprint row, this banner comes back.
});

test("a notified question with no same-fingerprint row left still shows already answered", async t => {
  // A ready scan lists a different reply in that conversation and none with the notified
  // fingerprint: the named question really is gone, so the banner stands and the landing
  // stays on that conversation's first row.
  const q = fixture(t, {
    params: { agentId: "blue", askedAt: String(SECOND), replyFingerprint: "fp-blue", lastUserMessageAt: String(FIRST) },
    compact: false,
  });
  const replacement = { ...row("blue", "Blue conversation", SECOND + 60_000), replyFingerprint: "fp-other", lastUserMessageAt: FIRST + 3_600_000 };
  q.state.rows = [amber, replacement];
  q.state.pages.set("blue", page("blue", [assistant(SECOND + 60_000)]));
  await q.settle();
  assert.equal(q.h.text(q.one("answer-queue-target")), "The question from the notification was already answered");
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
  assert.equal(q.listRows()[1].props.accessibilityState.selected, true);
});

test("only the directory stamp moving still lands the notified question by its page stamp", async t => {
  // The stable identity misses because lastUserMessageAt moved, but the exact page stamp
  // still names this row, so the card is recognised and no already-answered banner shows.
  const q = fixture(t, {
    params: { agentId: "blue", askedAt: String(SECOND), replyFingerprint: "fp-blue", lastUserMessageAt: String(FIRST) },
    compact: false,
  });
  q.state.rows = [amber, { ...row("blue", "Blue conversation", SECOND), replyFingerprint: "fp-blue", lastUserMessageAt: FIRST + 60_000 }];
  q.state.pages.set("blue", page("blue", [assistant(SECOND)]));
  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-target")), /From notification: Blue conversation/);
  assert.doesNotMatch(q.h.text(q.one("answer-queue-target")), /already answered/);
  assert.equal(q.listRows()[1].props.accessibilityState.selected, true);
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
});

test("a notified fingerprint with no row left in its conversation still shows already answered", async t => {
  // A ready scan lists nothing for that conversation at all and no row carries the notified
  // fingerprint: the named question is confirmed gone, so the banner stands; the landing
  // falls back to the oldest waiting card as before.
  const q = fixture(t, {
    params: { agentId: "blue", askedAt: String(SECOND), replyFingerprint: "fp-blue", lastUserMessageAt: String(FIRST) },
    compact: false,
  });
  q.state.rows = [amber, older];
  q.state.pages.set("blue", page("blue", [assistant(SECOND)]));
  await q.settle();
  assert.equal(q.h.text(q.one("answer-queue-target")), "The question from the notification was already answered");
  assert.match(q.h.text(q.one("option-send")), /Older conversation/);
  assert.equal(q.listRows()[0].props.accessibilityState.selected, true);
});

test("selecting a row switches the card and keeps a draft when returning to it", async t => {
  const q = fixture(t, { compact: false });
  await q.settle();
  q.press("option-row-B");
  const second = q.listRows()[1];
  assert.equal(second.props.accessibilityRole, "button");
  assert.equal(second.props.style({ pressed: false }).backgroundColor, undefined);
  second.props.onHoverIn();
  assert.equal(q.listRows()[1].props.style({ pressed: false }).backgroundColor, q.h.tokens.surface1);
  assert.equal(q.listRows()[1].props.style({ pressed: true }).backgroundColor, q.h.tokens.surface2);
  q.pick(1);
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
  assert.equal(q.listRows()[1].props.accessibilityState.selected, true);
  assert.equal(q.listRows()[1].props.style({ pressed: false }).backgroundColor, q.h.tokens.accentBg);
  q.pick(0);
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Amber conversation/);
  assert.equal(q.one("option-row-B").props.accessibilityState.selected, true);
  assert.deepEqual(q.sends, []);
});

test("skipping a healthy card moves it to the tail without hiding it, even on refresh", async t => {
  const q = fixture(t, { compact: false });
  q.state.rows = [blue, amber, older];
  await q.settle();
  q.press("answer-queue-skip");
  await q.settle();
  assert.deepEqual(q.rowTitles(), [amber.title, blue.title, older.title]);
  assert.match(q.h.text(q.one("option-send")), /Amber conversation/);
  q.press("answer-queue-refresh");
  await q.settle();
  assert.deepEqual(q.rowTitles(), [amber.title, blue.title, older.title]);
  q.pick(2);
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Older conversation/);
});

test("leaving a card during its Undo countdown cancels the queued send and preserves the answer", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const q = fixture(t, { compact: false, hold: true });
  await q.settle();
  q.press("option-row-A");
  q.press("option-send");
  assert.ok(q.one("option-hold-undo"));
  q.pick(1);
  await q.settle();
  t.mock.timers.tick(5000);
  assert.deepEqual(q.sends, []);
  q.pick(0);
  await q.settle();
  assert.equal(q.session.getOptionSessionAt("amber", FIRST).holdUntil, null);
  assert.equal(q.one("option-row-A").props.accessibilityState.selected, true);
});

test("queue shortcuts move rows, reserve arrows for list focus and leave option letters alone", async t => {
  const q = fixture(t, { platform: "web", compact: false });
  await q.settle();
  assert.equal(q.key("a"), false);
  assert.equal(q.key("ArrowDown"), false);
  assert.equal(q.key("j"), true);
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
  assert.equal(q.key("k"), true);
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Amber conversation/);

  const focused = [];
  const nodes = [0, 1].map(index => ({ focus: () => focused.push(index) }));
  const fromList = index => ({
    target: { closest: selector => selector.includes("answer-queue-row") ? nodes[index] : null },
    currentTarget: { querySelectorAll: () => nodes },
  });
  assert.equal(q.key("ArrowDown", fromList(0)), true);
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
  assert.equal(q.key("ArrowUp", fromList(1)), true);
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Amber conversation/);
  assert.deepEqual(focused, [1, 0]);
  assert.equal(q.key("l", { repeat: true }), false);
  assert.equal(q.key("l"), true);
  await q.settle();
  assert.deepEqual(q.rowTitles(), [blue.title, amber.title]);
});

test("queue shortcuts ignore Other, inputs, editable content, modifiers and composition", async t => {
  const q = fixture(t, { platform: "web", compact: false });
  await q.settle();
  q.press("option-row-C");
  assert.ok(q.one("option-custom-input"));
  for (const input of ["input", "textarea", '[data-testid="option-custom-input"]', '[role="textbox"]', "select"]) {
    for (const key of ["j", "k", "l", "ArrowDown", "ArrowUp"]) {
      assert.equal(q.key(key, { target: { closest: selector => selector.includes(input) ? {} : null } }), false, `${key} in ${input}`);
    }
  }
  assert.equal(q.key("l", { target: { isContentEditable: true } }), false);
  assert.equal(q.key("l", { ctrlKey: true }), false);
  assert.equal(q.key("l", { nativeEvent: { isComposing: true } }), false);
  await q.settle();
  assert.deepEqual(q.rowTitles(), [amber.title, blue.title]);
  assert.ok(q.one("option-custom-input"));
  assert.deepEqual(q.reads.map(([id]) => id), ["amber"]);
});

test("queue rows show a compact wait and question count and only a known workspace title", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const workspaces = new Map([
    [JSON.stringify(["host", "known"]), { title: "  Planning  " }],
    [JSON.stringify(["other-host", "unavailable"]), { title: "Different host" }],
  ]);
  const q = fixture(t, { compact: false, height: 800, workspaces });
  const at = NOW - 2 * 3_600_000;
  q.state.rows = [
    { ...amber, askedAt: at, questionCount: 3, workspaceId: "known" },
    { ...older, askedAt: SECOND - 1000, firstQuestionTitle: "", workspaceId: "known" },
    { ...blue, workspaceId: "unavailable" },
  ];
  q.state.pages.set("amber", page("amber", [assistant(at)]));
  await q.settle();
  const [known, onlyWorkspace, unknown] = q.listRows();
  assert.deepEqual(q.h.text(known).split("\n"), [amber.title, "3 questions · 2 h", "Planning · Which plan?"]);
  assert.deepEqual(q.h.text(onlyWorkspace).split("\n"), [older.title, "1 question · 2 min", "Planning"]);
  assert.deepEqual(q.h.text(unknown).split("\n"), [blue.title, "1 question · 2 min", "Which plan?"]);
  const [title, metadata] = q.h.nodes(known, node => node.type === "Text");
  assert.equal(title.props.numberOfLines, 1);
  assert.equal(title.props.style.flex, 1, "the title yields space to metadata");
  assert.equal(metadata.props.style.flexShrink, 0);
  const list = q.one("answer-queue-list");
  // Three rows waiting: the list caps at about three rows (128 of a 800 px window), not at
  // the old 40% share, so the open card always gets the rest of the column.
  assert.equal(list.props.style.maxHeight, 128);
  assert.equal(list.props.style.height, undefined, "the height is a cap, not a fixed height");
});

test("Answer queue rows show question titles as plain text", async t => {
  const q = fixture(t, { compact: false });
  q.state.rows = [amber, blue, { ...older, askedAt: SECOND + 1000 }].map((row, index) => ({
    ...row,
    firstQuestionTitle: [
      "Which *cache* should the storefront keep?",
      "Run `code` and read the [guide](https://example.com)?",
      "Which plan?",
    ][index],
  }));
  await q.settle();
  const details = q.listRows().map(row => q.h.nodes(row, node => node.type === "Text").at(-1));
  const expected = ["Which cache should the storefront keep?", "Run code and read the guide?", "Which plan?"];
  assert.deepEqual(details.map(detail => detail.props.children), expected);
  assert.deepEqual(details.map(detail => detail.props.numberOfLines), [1, 1, 1]);
  q.listRows().forEach((row, index) => assert.ok(row.props.accessibilityLabel.endsWith(expected[index])));
});

const childRow = (title, agentId = "lead") => ({ ...amber, parent: { agentId, title } });
const detailOf = (q, row) => q.h.nodes(row, node => node.type === "Text").at(-1).props.children;

test("a child's queue row names its lead before the first question and a root row keeps the workspace line", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const workspaces = new Map([[JSON.stringify(["host", "shop"]), { title: "shop" }]]);
  const q = fixture(t, { compact: false, height: 800, workspaces });
  q.state.rows = [
    { ...childRow("API migration"), workspaceId: "shop" },
    { ...blue, workspaceId: "shop" },
  ];
  await q.settle();
  const [child, root] = q.listRows();
  assert.equal(detailOf(q, child), "Sub-agent of API migration · Which plan?");
  assert.equal(detailOf(q, root), "shop · Which plan?");
  assert.equal(q.h.nodes(child, node => node.type === "Text").at(-1).props.numberOfLines, 1);
  assert.ok(child.props.accessibilityLabel.endsWith("Sub-agent of API migration · Which plan?"));
  assert.ok(root.props.accessibilityLabel.endsWith("shop · Which plan?"));
  assert.deepEqual(q.rowTitles(), [amber.title, blue.title], "the wait order and row titles are unchanged");
});

test("the active card shows the lead above the child title and still sends to the child", async t => {
  const q = fixture(t);
  q.state.rows = [childRow("API migration"), blue];
  await q.settle();
  const line = q.one("answer-queue-parent");
  assert.equal(q.h.text(line), "Sub-agent of API migration");
  assert.equal(line.props.numberOfLines, 1);
  const texts = q.h.nodes(q.one("answer-queue-active"), node => node.type === "Text");
  assert.deepEqual(texts.slice(0, 2).map(node => node.props.children),
    ["Sub-agent of API migration", amber.title], "the grey line sits above the card title");
  assert.match(q.h.text(q.one("option-send")), /Amber conversation/);
  assert.doesNotMatch(q.h.text(q.one("option-send")), /API migration/);
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]]);
  assert.equal(q.h.text(q.one("answer-queue-receipt")), "Sent to Amber conversation");
});

test("a root card draws no sub-agent line", async t => {
  const q = fixture(t, { compact: false });
  await q.settle();
  assert.equal(q.one("answer-queue-parent"), undefined);
  assert.doesNotMatch(q.h.text(q.one("answer-queue-active")), /Sub-agent of/);
  assert.equal(detailOf(q, q.listRows()[0]), "Which plan?");
});

for (const [label, title] of [["no title", null], ["an empty title", ""], ["a blank title", "   "]]) {
  test(`a child with ${label} on its lead falls back to Untitled conversation`, async t => {
    const q = fixture(t, { compact: false });
    q.state.rows = [childRow(title), blue];
    await q.settle();
    assert.equal(q.h.text(q.one("answer-queue-parent")), "Sub-agent of Untitled conversation");
    assert.equal(detailOf(q, q.listRows()[0]), "Sub-agent of Untitled conversation · Which plan?");
  });
}

for (const [label, title, shown] of [
  ["a Latin name", "API migration for the shop rewrite and the legacy checkout", "API migration for the sh…"],
  ["a Han name", "接口迁移和旧结算流程的缓存选择", "接口迁移和旧结算流程的缓…"],
  ["a name that exactly fits", "API migration for the sh", "API migration for the sh"],
]) {
  test(`a long ${label} is cut on the row only when it must be, and the first question still shows`, async t => {
    const q = fixture(t, { compact: false });
    q.state.rows = [childRow(title), blue];
    await q.settle();
    const detail = detailOf(q, q.listRows()[0]);
    assert.equal(detail, `Sub-agent of ${shown} · Which plan?`);
    assert.equal(q.h.text(q.one("answer-queue-parent")), `Sub-agent of ${title}`,
      "the full name still fits the card's own line");
  });
}

// This harness models only the direct parent the server sends in `row.parent`
// (`{ agentId, title }`); a grandparent chain cannot be built here, so the name
// checks what it can: one parent name, not a chain.
test("a child's row names only its nearest parent, never an ancestor chain", async t => {
  const q = fixture(t, { compact: false });
  q.state.rows = [childRow("Routes", "lead-2"), blue];
  await q.settle();
  assert.equal(q.h.text(q.one("answer-queue-parent")), "Sub-agent of Routes");
  const detail = detailOf(q, q.listRows()[0]);
  assert.equal(detail, "Sub-agent of Routes · Which plan?");
  assert.equal(detail.split("Sub-agent of").length - 1, 1);
});

test("the compact queue exposes Q3 directly and uses the jump dialog for longer cards", async t => {
  for (const count of [3, 5]) {
    const reply = Array.from({ length: count }, (_, i) => `${i + 1}) Plan ${i + 1}?\nA Ship\nB Wait`).join("\n\n") + "\n\nReply with one letter per question.";
    const q = fixture(t, { width: 390, reply });
    await q.settle();
    const card = q.one("answer-queue-card-scroll");
    assert.equal(q.one("option-tabs", card).type, "View");
    assert.equal(q.h.nodes(card, node => node.type === "ScrollView" && node.props.horizontal).length, 0);
    if (count === 5) {
      assert.equal(q.one("option-question-2", card), undefined);
      assert.equal(q.one("option-question-picker", card).props.style[0].minHeight, 44);
      q.press("option-question-picker");
    }
    q.press("option-question-2");
    assert.equal(q.h.text(q.one("option-question-position")), `3/${count}`);
    assert.deepEqual(q.session.getOptionSessionAt("amber", FIRST).choices, {});
    assert.ok(q.one("option-send", q.one("answer-queue-footer")));
  }
});

test("the 390 px queue scales its controls and card without smaller targets or a horizontal list", async t => {
  const base = fixture(t, { width: 390, reply: two });
  const large = fixture(t, { width: 390, reply: two, textScale: 1.3 });
  large.state.rows = [blue, { ...amber, title: "A long conversation title with enough words to fill the entire compact queue" }];
  await base.settle();
  await large.settle();
  large.press("answer-queue-list-toggle");
  large.press("option-row-A");
  const tree = await large.settle();
  assert.equal(large.h.dimensions.width, 390);
  assert.ok(large.one("answer-queue-list", tree));
  assert.equal(large.h.nodes(tree, node => node.props.horizontal === true).length, 0);
  for (const [id, size] of [["answer-queue-list-toggle", 19.5], ["answer-queue-refresh", 17], ["option-send", 17]]) {
    const node = large.one(id, tree);
    const normal = base.one(id);
    const minHeight = item => [item.props.style].flat().find(style => style?.minHeight).minHeight;
    assert.equal(minHeight(node), minHeight(normal), id);
    assert.ok(minHeight(node) >= 44, id);
    assert.equal(large.h.nodes(node, child => child.type === "Text")[0].props.style.fontSize, size, id);
  }
  assert.equal(large.one("option-send-answered", tree).props.style[0].minHeight, 44);
  assert.equal(large.one("option-send", tree).props.style[0].maxWidth, "100%");
});

test("the queue keeps touch-sized question steps and partial Send and names the missing question", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const q = fixture(t, { reply: two });
  await q.settle();
  const options = q.one("answer-queue-card-scroll");
  const footer = q.one("answer-queue-footer");
  assert.equal(q.one("option-tabs", options).type, "View");
  assert.equal(q.one("option-question-0", options).props.style[0].minHeight, 44);
  assert.equal(q.one("option-send", footer).props.style[0].minHeight, 50);
  assert.equal(q.h.text(q.one("option-send", footer)), "Answer Q1 to send to Amber conversation");
  q.press("option-row-B");
  assert.equal(q.h.text(q.one("option-send")), "Answer Q2 to send to Amber conversation");
  assert.equal(q.one("option-send-answered").props.style[0].minHeight, 44,
    "the partial Send grows from 28 to a 44-point target");
  q.press("option-question-1");
  q.press("option-row-C");
  q.one("option-custom-input").props.onChangeText("Next Friday");
  await q.settle();
  assert.equal(q.h.text(q.one("option-send")), "Confirm Q2 to send to Amber conversation");
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1B 2C\n\n2C：\nNext Friday"]]);
});

test("skipping every remaining card shows a restart and retries them in skip order", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const q = fixture(t, { params: { agentId: "blue" } });
  q.state.rows = [amber, blue];
  q.state.pages.set("amber", page("amber", [], { error: "timeline unavailable" }));
  q.state.pages.set("blue", page("blue", [], { error: "timeline unavailable" }));
  await q.settle();
  assert.ok(q.one("answer-queue-skip"));
  q.press("answer-queue-skip");
  await q.settle();
  assert.ok(q.one("answer-queue-skip"));
  q.press("answer-queue-skip");
  await q.settle();
  assert.equal(q.h.text(q.one("answer-queue-skipped")), "You skipped 2 questions");
  assert.equal(q.h.text(q.one("answer-queue-restart")), "· Go through them again");
  assert.equal(q.one("answer-queue-empty"), undefined);
  assert.deepEqual(q.rowTitles(), [blue.title, amber.title], "both skipped rows remain visible");
  q.state.pages.set("blue", page("blue", [assistant(SECOND)]));
  q.state.pages.set("amber", page("amber", [assistant(FIRST)]));
  q.press("answer-queue-restart");
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Blue conversation/);
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  t.mock.timers.tick(1500);
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Amber conversation/);
});

test("the queue card asks before closing: the first press and Cancel keep it, Yes advances", async t => {
  const q = fixture(t, { compact: false });
  await q.settle();
  assert.deepEqual(q.rowTitles(), [amber.title, blue.title], "the longest wait comes first");
  q.press("option-dismiss");
  assert.ok(q.one("option-dismiss-confirm"), "the first press asks in place");
  assert.ok(q.session.getOptionSessionAt("amber", FIRST), "the first press keeps the queue card");
  assert.match(q.h.text(q.one("option-question-content")), /Which plan/);
  assert.deepEqual(q.rowTitles(), [amber.title, blue.title], "the first press does not advance");
  q.press("option-dismiss-cancel");
  assert.equal(q.one("option-dismiss-confirm"), undefined);
  assert.ok(q.session.getOptionSessionAt("amber", FIRST), "Cancel keeps the queue card");
  assert.match(q.h.text(q.one("option-question-content")), /Which plan/);
  q.press("option-dismiss");
  q.press("option-dismiss-yes");
  assert.equal(q.session.getOptionSessionAt("amber", FIRST), null, "only Yes closes the card");
  await q.settle();
  assert.deepEqual(q.rowTitles(), [blue.title], "the queue advances only after Yes");
  assert.deepEqual(q.sends, [], "closing a card never sends an answer");
});

test("the card footer and Skip never shrink into the column", async t => {
  const q = fixture(t);
  await q.settle();
  const skip = q.one("answer-queue-skip");
  assert.ok(skip, "Skip is drawn under the card");
  assert.equal(skip.props.style.flexShrink, 0, "Skip keeps its measured height");
  const footer = q.one("answer-queue-footer");
  assert.ok(footer, "the card footer is drawn inside the card");
  assert.equal(footer.props.style.flexShrink, 0, "the card footer keeps its measured height");
});
