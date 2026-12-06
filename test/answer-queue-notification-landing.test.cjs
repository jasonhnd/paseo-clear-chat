"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const NOW = Date.UTC(2026, 0, 4, 12);
const FIRST = NOW - 600_000;
const SECOND = NOW - 120_000;
const OLDER = FIRST - 120_000;
const reply = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";
const row = (agentId, title, askedAt) => ({ agentId, title, askedAt, questionCount: 1, firstQuestionTitle: "Which plan?" });
const amber = row("amber", "Amber conversation", FIRST);
const blue = row("blue", "Blue conversation", SECOND);
const older = row("older", "Older conversation", OLDER);
const entry = (type, text, at) => ({ timestamp: new Date(at).toISOString(), item: { type, text } });
const assistant = (at, text = reply) => entry("assistant_message", text, at);
const turn = () => new Promise(setImmediate);

function fixture(t, options = {}) {
  const state = {
    rows: options.rows ?? [amber, older],
    unchecked: options.unchecked ?? [],
    directoryPartial: options.directoryPartial ?? false,
    failure: false,
    blockSend: null,
    pages: new Map([
      ["amber", page("amber", [assistant(FIRST)])],
      ["blue", page("blue", [assistant(SECOND)])],
      ["older", page("older", [assistant(OLDER)])],
    ]),
  };
  const reads = [], sends = [], scans = [];
  const agents = { ref(ref) {
    const id = ref.id;
    return { id, timeline: { async refetch() {
      reads.push(id);
      const value = state.pages.get(id);
      return typeof value === "function" ? value() : value;
    } }, subscribe() { return () => {}; }, async send(text) {
      sends.push([id, text]);
      if (state.blockSend) await state.blockSend;
    } };
  } };
  const h = createToolHarness(options.platform ?? "web", {
    locale: "en",
    width: 1280,
    height: 800,
    paseo: { agents },
    historyRpc: { async unanswered(input) {
      scans.push(input);
      if (state.failure) throw new Error("offline");
      return {
        rows: state.rows,
        unchecked: state.unchecked,
        checkedConversations: state.rows.map(item => item.agentId),
        listedConversations: [...state.rows, ...state.unchecked].map(item => item.agentId),
        directoryPartial: state.directoryPartial,
      };
    } },
    preferences: { sendHold: options.hold ?? false },
  });
  const session = h.load("client/option-session.ts");
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  session.setOptionSender(() => assert.fail("composer sender"));
  t.after(() => { h.unmount(); session.abortSendHolds(); h.dispose(); });
  const props = {
    theme: { colors: {} },
    layout: { compact: false, platform: options.platform ?? "web" },
    host: { id: "host" },
    params: options.params ?? {},
  };
  const draw = () => h.draw({ type: Screen, props });
  const all = id => h.nodes(draw(), node => node.props.testID === id);
  const one = id => all(id)[0];
  const press = id => { const node = one(id); assert.ok(node, id); assert.equal(Boolean(node.props.disabled), false, id); node.props.onPress(); };
  async function settle() { for (let i = 0; i < 8; i++) { draw(); await turn(); } return draw(); }
  const listRows = () => all("answer-queue-row");
  const rowTitles = () => listRows().map(item => h.text(item).split("\n")[0]);
  const header = () => one("answer-queue-target") ? h.text(one("answer-queue-target")) : "";
  const activeText = () => one("option-send") ? h.text(one("option-send")) : "";
  const pressTitle = title => {
    const index = rowTitles().indexOf(title);
    assert.notEqual(index, -1, `missing row ${title}: ${rowTitles().join(", ")}`);
    const node = listRows()[index];
    assert.equal(Boolean(node.props.disabled), false, `${title} disabled`);
    node.props.onPress();
  };
  return { h, state, reads, sends, scans, session, one, press, settle, listRows, rowTitles, header, activeText, pressTitle };
}

function page(id, entries, patch = {}) {
  return { agentId: id, agent: { id, status: "idle", lastUserMessageAt: null }, entries, ...patch };
}

async function partialBlue(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const q = fixture(t, {
    params: { agentId: "blue" },
    hold: true,
    rows: [amber, older],
    unchecked: [{ agentId: "blue", title: blue.title }],
  });
  await q.settle();
  assert.equal(q.header(), "", `unsettled header: ${q.header()}`);
  assert.match(q.activeText(), /Older conversation/);
  q.pressTitle("Amber conversation");
  await q.settle();
  assert.match(q.activeText(), /Amber conversation/);
  return q;
}

test("a ready scan that still lacks the target must not cancel a countdown on the card the reader picked", async t => {
  const q = await partialBlue(t);
  q.press("option-row-A");
  q.press("option-send");
  assert.ok(q.one("option-hold-undo"), "countdown did not start");
  q.state.unchecked = [];
  q.state.directoryPartial = false;
  q.state.rows = [amber, older];
  q.press("answer-queue-refresh");
  await q.settle();
  const before = {
    header: q.header(),
    active: q.activeText(),
    hold: q.session.getOptionSessionAt("amber", FIRST)?.holdUntil ?? null,
    choice: q.session.getOptionSessionAt("amber", FIRST)?.choices?.[0] ?? null,
    undo: !!q.one("option-hold-undo"),
  };
  t.mock.timers.tick(5000);
  await q.settle();
  const after = { sends: q.sends, header: q.header(), active: q.activeText() };
  assert.equal(before.header, "The question from the notification was already answered", JSON.stringify({ before, after }));
  // During the countdown the Send button is replaced by Undo, so the picked card is the one
  // still showing Undo rather than a fresh Send label.
  assert.equal(before.undo, true, `absent settle yanked the reader: ${JSON.stringify({ before, after })}`);
  assert.notEqual(before.hold, null, `absent settle cancelled the countdown: ${JSON.stringify({ before, after })}`);
  assert.deepEqual(after.sends, [["amber", "1A"]], `the picked card's answer was dropped: ${JSON.stringify({ before, after })}`);
  assert.equal(before.choice, "A");
});

test("finding the target after a manual pick keeps the unsent choice and does not send it", async t => {
  const q = await partialBlue(t);
  q.press("option-row-B");
  assert.equal(q.one("option-row-B").props.accessibilityState.selected, true);
  q.state.rows = [amber, older, blue];
  q.state.unchecked = [];
  q.state.directoryPartial = true;
  q.press("answer-queue-refresh");
  await q.settle();
  assert.match(q.header(), /From notification: Blue conversation/, q.header());
  assert.doesNotMatch(q.header(), /already answered/);
  assert.match(q.activeText(), /Blue conversation/);
  t.mock.timers.tick(5000);
  await q.settle();
  assert.deepEqual(q.sends, []);
  q.pressTitle("Amber conversation");
  await q.settle();
  assert.equal(q.one("option-row-B").props.accessibilityState.selected, true, "yank dropped the draft");
  assert.deepEqual(q.sends, []);
  assert.equal(q.session.getOptionSessionAt("amber", FIRST).choices[0], "B");
});

test("an error refresh does not cancel a countdown or say the notification was answered", async t => {
  const q = await partialBlue(t);
  q.press("option-row-A");
  q.press("option-send");
  assert.ok(q.one("option-hold-undo"));
  q.state.failure = true;
  q.press("answer-queue-refresh");
  await q.settle();
  const card = q.one("answer-queue-active");
  assert.equal(q.header(), "", q.header());
  assert.match(card ? q.h.text(card) : "", /Amber conversation/, "error refresh left the picked card");
  assert.ok(q.one("option-hold-undo"), "error refresh cancelled the countdown");
  assert.notEqual(q.session.getOptionSessionAt("amber", FIRST).holdUntil, null);
  assert.equal(q.one("answer-queue-skip").props.disabled, false);
  t.mock.timers.tick(5000);
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]]);
});

test("a send already in flight is not retargeted when the notification card appears", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const q = fixture(t, {
    params: { agentId: "blue" },
    hold: false,
    rows: [amber, older],
    unchecked: [{ agentId: "blue", title: blue.title }],
  });
  q.state.blockSend = gate;
  await q.settle();
  q.pressTitle("Amber conversation");
  await q.settle();
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  assert.equal(q.session.getOptionSessionAt("amber", FIRST).sending, true);
  assert.deepEqual(q.sends, [["amber", "1A"]]);
  q.state.rows = [amber, older, blue];
  q.state.unchecked = [];
  q.state.directoryPartial = true;
  q.press("answer-queue-refresh");
  await q.settle();
  assert.match(q.activeText(), /Amber conversation/, `in-flight send was yanked: ${q.activeText()} header=${q.header()}`);
  assert.doesNotMatch(q.header(), /already answered/);
  assert.deepEqual(q.sends, [["amber", "1A"]]);
  release();
  await q.settle();
  t.mock.timers.tick(1500);
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]], `extra send: ${JSON.stringify(q.sends)}`);
  assert.match(q.header(), /From notification: Blue conversation/, `did not land after the in-flight send: ${q.header()} active=${q.activeText()}`);
  assert.match(q.activeText(), /Blue conversation/);
});
