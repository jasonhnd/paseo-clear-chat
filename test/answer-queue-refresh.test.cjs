const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const NOW = Date.UTC(2026, 0, 4, 12);
const FIRST = NOW - 600_000;
const SECOND = NOW - 500_000;
const NEWEST = NOW - 60_000;
const MINUTE = 60_000;
const reply = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";

const entry = (type, text, at) => ({ timestamp: new Date(at).toISOString(), item: { type, text } });
const assistant = (at, text = reply) => entry("assistant_message", text, at);
const page = (id, at, text = reply) => ({ agentId: id, agent: { id, status: "idle", lastUserMessageAt: null }, entries: [assistant(at, text)] });
const row = (agentId, askedAt, extra = {}) => ({
  agentId, title: `${agentId} conversation`, askedAt, questionCount: 1, firstQuestionTitle: "Which plan?", ...extra,
});
const turn = () => new Promise(setImmediate);
// Loaded inside each pure test so a missing module fails that test, not the whole file.
const freshnessModule = () => createTsModules().load("shared/answer-queue-freshness.ts");

/** A stand-in for the page's document that can flip its visibility and notify listeners. */
function fakeDocument(visibility = "visible") {
  const listeners = new Set();
  const document = {
    visibilityState: visibility,
    addEventListener(type, listener) { if (type === "visibilitychange") listeners.add(listener); },
    removeEventListener(type, listener) { if (type === "visibilitychange") listeners.delete(listener); },
  };
  return {
    document,
    listeners,
    show(next) {
      document.visibilityState = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

function fixture(t, options = {}) {
  const state = {
    rows: options.rows ?? [row("amber", FIRST), row("blue", SECOND)],
    pages: new Map([["amber", page("amber", FIRST)], ["blue", page("blue", SECOND)]]),
    failure: false,
    directoryPartial: false,
  };
  const scans = [];
  const sends = [];
  const refs = [];
  const screen = options.document ?? fakeDocument(options.visibility ?? "visible");
  const agents = {
    ref(ref) {
      const id = ref.id;
      refs.push(ref);
      return {
        id,
        timeline: { async refetch() { const value = state.pages.get(id); return typeof value === "function" ? value() : value; } },
        current: () => undefined,
        subscribe: () => () => {},
        async send(text) {
          sends.push([id, text]);
          await options.onSend?.(id, text);
        },
      };
    },
  };
  const h = createToolHarness(options.platform ?? "ios", {
    locale: "en",
    width: options.compact === true ? 325 : 1280,
    height: 900,
    globals: { document: screen.document },
    paseo: { agents },
    historyRpc: {
      async unanswered(input) {
        scans.push(input);
        if (state.failure) throw new Error("offline");
        const rows = state.rows;
        return {
          rows,
          unchecked: [],
          checkedConversations: rows.map(item => item.agentId),
          listedConversations: rows.map(item => item.agentId),
          directoryPartial: state.directoryPartial,
        };
      },
    },
    preferences: { sendHold: options.hold ?? false, textScale: 1 },
  });
  const session = h.load("client/option-session.ts");
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  session.setOptionSender(() => assert.fail("the queue must not use the focused composer's sender"));
  t.after(() => { h.unmount(); session.abortSendHolds(); h.dispose(); });
  const props = {
    theme: { colors: {} },
    layout: { compact: options.compact ?? false, platform: options.platform ?? "ios" },
    host: { id: "host" }, params: {}, navigation: undefined,
  };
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
    for (let i = 0; i < 6; i++) { draw(); await turn(); }
    return draw();
  }
  const listRows = () => all("answer-queue-row");
  const rowTitles = () => listRows().map(item => h.text(item).split("\n")[0]);
  const pick = index => listRows()[index].props.onPress();
  const text = id => h.text(one(id));
  return { h, state, scans, sends, refs, session, screen, all, one, press, settle, draw, listRows, rowTitles, pick, text };
}

function enableClock(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: NOW });
}

test("a visible queue scans at the minute mark and never before it", async t => {
  enableClock(t);
  const q = fixture(t);
  await q.settle();
  assert.equal(q.scans.length, 1, "opening the queue scans once");
  t.mock.timers.tick(MINUTE - 1_000);
  await q.settle();
  assert.equal(q.scans.length, 1, "59 seconds is not a minute");
  t.mock.timers.tick(1_000);
  await q.settle();
  assert.equal(q.scans.length, 2, "the minute mark scans once");
  t.mock.timers.tick(MINUTE);
  await q.settle();
  assert.equal(q.scans.length, 3, "the clock keeps running");
});

test("a hidden queue does not scan, and coming back scans at once", async t => {
  enableClock(t);
  const q = fixture(t);
  await q.settle();
  assert.equal(q.scans.length, 1);
  q.screen.show("hidden");
  t.mock.timers.tick(2 * MINUTE);
  await q.settle();
  assert.equal(q.scans.length, 1, "a hidden page never scans");
  q.screen.show("visible");
  await q.settle();
  assert.equal(q.scans.length, 2, "becoming visible scans before the next minute");
  t.mock.timers.tick(MINUTE - 1_000);
  await q.settle();
  assert.equal(q.scans.length, 2, "the clock restarted from the return");
  t.mock.timers.tick(1_000);
  await q.settle();
  assert.equal(q.scans.length, 3);
});

test("a new row joins the list without replacing the card being answered", async t => {
  enableClock(t);
  const q = fixture(t, { platform: "web" });
  const first = await q.settle();
  assert.match(q.text("option-send"), /amber conversation/);
  assert.ok(q.one("answer-queue-keyboard-hint", first), "precondition: the card is verified");
  const refsBefore = q.refs.length;
  q.state.rows = [row("amber", FIRST), row("blue", SECOND), row("green", NEWEST)];
  q.state.pages.set("green", page("green", NEWEST));
  t.mock.timers.tick(MINUTE);
  const after = await q.settle();
  assert.deepEqual(q.rowTitles(), ["amber conversation", "blue conversation", "green conversation"]);
  assert.match(q.text("option-send"), /amber conversation/, "the current card does not move to the new row");
  assert.equal(q.refs.length, refsBefore, "the scan never reloads the card: its agent handle was not asked for again");
  assert.ok(q.one("answer-queue-keyboard-hint", after), "the card still verified the same row object");
  assert.equal(q.text("answer-queue-new-since"), "1 new since you opened");
  assert.equal(q.all("answer-queue-new-dot").length, 1, "only the new row carries a dot");
});

test("opening a new row clears its dot and its count", async t => {
  enableClock(t);
  const q = fixture(t);
  await q.settle();
  q.state.rows = [row("amber", FIRST), row("blue", SECOND), row("green", NEWEST)];
  q.state.pages.set("green", page("green", NEWEST));
  t.mock.timers.tick(MINUTE);
  await q.settle();
  assert.equal(q.all("answer-queue-new-dot").length, 1);
  q.pick(2);
  const after = await q.settle();
  assert.equal(q.all("answer-queue-new-dot", after).length, 0, "opening the row clears its dot");
  assert.equal(q.one("answer-queue-new-since", after), undefined, "and the count with it");
  assert.match(q.text("option-send"), /green conversation/, "the row that was opened is now the card");
});

test("a failed scan keeps the old rows and shows the existing error line", async t => {
  enableClock(t);
  const q = fixture(t);
  await q.settle();
  assert.equal(q.listRows().length, 2);
  q.state.failure = true;
  t.mock.timers.tick(MINUTE);
  const after = await q.settle();
  assert.deepEqual(q.rowTitles(), ["amber conversation", "blue conversation"], "a failed scan never empties the list");
  assert.equal(q.h.text(after).includes("Couldn’t load the answer queue."), true);
  assert.equal(q.one("answer-queue-empty", after), undefined);
  assert.match(q.text("option-send"), /amber conversation/);
});

test("an empty queue turns into a list when the first new row arrives, already read", async t => {
  enableClock(t);
  const q = fixture(t, { rows: [] });
  const empty = await q.settle();
  assert.ok(q.one("answer-queue-empty", empty));
  q.state.rows = [row("green", NEWEST)];
  q.state.pages.set("green", page("green", NEWEST));
  t.mock.timers.tick(MINUTE);
  const after = await q.settle();
  assert.equal(q.one("answer-queue-empty", after), undefined);
  assert.deepEqual(q.rowTitles(), ["green conversation"]);
  assert.match(q.text("option-send"), /green conversation/, "the only row opens as the card");
  assert.equal(q.one("answer-queue-new-dot", after), undefined, "a card the queue opened for you is not left marked new");
  assert.equal(q.one("answer-queue-new-since", after), undefined, "and it is not counted as unread");
});

test("an automatic scan leaves the empty state in place and keeps Refresh usable", async t => {
  enableClock(t);
  const q = fixture(t, { rows: [] });
  await q.settle();
  assert.ok(q.one("answer-queue-empty"));
  t.mock.timers.tick(MINUTE);
  const during = q.draw();
  assert.ok(q.one("answer-queue-empty", during), "an automatic scan does not replace the empty state");
  assert.equal(q.h.text(during).includes("Looking for questions…"), false, "no loading line for a background scan");
  assert.equal(Boolean(q.one("answer-queue-refresh", during).props.disabled), false, "the Refresh button stays usable");
  const after = await q.settle();
  assert.ok(q.one("answer-queue-empty", after));
});

test("a manual Refresh still shows that it is looking", async t => {
  enableClock(t);
  const q = fixture(t, { rows: [] });
  await q.settle();
  q.press("answer-queue-refresh");
  const during = q.draw();
  assert.equal(q.one("answer-queue-empty", during), undefined, "a manual refresh takes over the empty state");
  assert.equal(q.h.text(during).includes("Looking for questions…"), true);
  assert.equal(Boolean(q.one("answer-queue-refresh", during).props.disabled), true);
  assert.ok(q.one("answer-queue-empty", await q.settle()));
});

test("a scan while the answer is in flight leaves the card and the send alone", async t => {
  enableClock(t);
  const q = fixture(t, { onSend: () => new Promise(() => {}) });
  await q.settle();
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]]);
  assert.equal(q.one("option-send").props.accessibilityState.disabled, true, "the send is in flight");
  const refsBefore = q.refs.length;
  q.state.rows = [row("amber", FIRST), row("blue", SECOND), row("green", NEWEST)];
  q.state.pages.set("green", page("green", NEWEST));
  t.mock.timers.tick(MINUTE);
  const after = await q.settle();
  assert.equal(q.scans.length, 2, "the scan ran while the answer was in flight");
  assert.deepEqual(q.sends, [["amber", "1A"]], "a scan never cancels or repeats the send");
  assert.equal(q.refs.length, refsBefore, "the in-flight card is not reloaded by the scan");
  assert.ok(q.one("option-send", after), "the card stays on screen");
  assert.equal(q.one("option-send", after).props.accessibilityState.disabled, true);
  assert.match(q.h.text(q.one("answer-queue-active", after)), /amber conversation/);
});

test("a refresh during the undo countdown neither cancels nor sends the answer", async t => {
  enableClock(t);
  const q = fixture(t, { hold: true });
  await q.settle();
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [], "the answer is still in its undo window");
  t.mock.timers.tick(4_000);
  await q.settle();
  const refsBefore = q.refs.length;
  q.press("answer-queue-refresh");
  await q.settle();
  assert.deepEqual(q.sends, [], "a refresh does not cancel the countdown");
  assert.equal(q.refs.length, refsBefore, "a refresh does not reload the card either");
  t.mock.timers.tick(1_000);
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]], "the held answer still goes out exactly once");
});

test("a scan that misses the card during the undo countdown still lets it send", async t => {
  enableClock(t);
  const q = fixture(t, { hold: true });
  await q.settle();
  t.mock.timers.tick(MINUTE - 1_000);
  await q.settle();
  q.press("option-row-A");
  q.press("option-send");
  await q.settle();
  assert.deepEqual(q.sends, [], "the undo window is open");
  q.state.rows = [row("blue", SECOND)];
  t.mock.timers.tick(1_000);
  const during = await q.settle();
  assert.equal(q.scans.length, 2, "the minute scan ran while the countdown was open");
  assert.match(q.h.text(q.one("answer-queue-active", during)), /amber conversation/, "the busy card is not retired");
  assert.ok(q.one("option-hold-undo", during), "the countdown survives the scan");
  t.mock.timers.tick(4_000);
  await q.settle();
  assert.deepEqual(q.sends, [["amber", "1A"]], "the held answer still goes out");
});

test("a complete scan that misses an idle card still advances to the next one", async t => {
  enableClock(t);
  const q = fixture(t);
  await q.settle();
  assert.match(q.text("option-send"), /amber conversation/);
  q.state.rows = [row("blue", SECOND)];
  t.mock.timers.tick(MINUTE);
  const after = await q.settle();
  assert.match(q.h.text(q.one("answer-queue-active", after)), /blue conversation/);
  assert.match(q.h.text(q.one("answer-queue-changed", after)), /amber conversation/);
});

test("a later question from the same agent counts as a new row", async t => {
  enableClock(t);
  const laterReply = "1) Which cache?\nA. Redis\nB. In-process\n\nRecommended: B";
  const q = fixture(t, { rows: [row("amber", FIRST), row("blue", SECOND, { replyText: reply })] });
  q.state.pages.set("blue", page("blue", SECOND, reply));
  await q.settle();
  assert.equal(q.all("answer-queue-new-dot").length, 0, "the baseline is not new");
  q.state.rows = [row("amber", FIRST), row("blue", SECOND, { replyText: laterReply })];
  q.state.pages.set("blue", page("blue", SECOND, laterReply));
  t.mock.timers.tick(MINUTE);
  const after = await q.settle();
  assert.equal(q.all("answer-queue-new-dot", after).length, 1, "same agent id, different reply text is a new line");
  assert.equal(q.text("answer-queue-new-since"), "1 new since you opened");
});

test("an incomplete scan keeps the rows the last complete one had", async t => {
  enableClock(t);
  const q = fixture(t);
  await q.settle();
  assert.equal(q.listRows().length, 2);
  q.state.directoryPartial = true;
  q.state.rows = [row("blue", SECOND)];
  t.mock.timers.tick(MINUTE);
  const after = await q.settle();
  assert.deepEqual(q.rowTitles(), ["amber conversation", "blue conversation"], "the unreached row is merged back, not dropped");
  assert.equal(q.h.text(after).includes("Some conversations couldn’t be checked."), true);
  assert.equal(q.one("answer-queue-empty", after), undefined);
});

test("a first partial scan sets no baseline and announces nothing", () => {
  const { emptyQueueFreshness, observeQueueScan } = freshnessModule();
  let state = observeQueueScan(emptyQueueFreshness, ["a"], "partial");
  assert.equal(state.baseline, null, "a partial first scan cannot say what was already waiting");
  assert.deepEqual([...state.fresh], []);
  state = observeQueueScan(state, ["a", "b"], "ready");
  assert.notEqual(state.baseline, null);
  assert.deepEqual([...state.fresh], [], "the first complete scan is all old");
  state = observeQueueScan(state, ["a", "b", "c"], "ready");
  assert.deepEqual([...state.fresh], ["c"]);
  assert.equal(["a", "b", "c"].filter(key => state.fresh.has(key)).length, 1);
});

test("a ready scan after the baseline marks only the unseen keys, and opening drops one", () => {
  const { emptyQueueFreshness, markQueueRowOpened, observeQueueScan } = freshnessModule();
  let state = observeQueueScan(emptyQueueFreshness, ["a"], "ready");
  assert.deepEqual([...state.fresh], []);
  state = observeQueueScan(state, ["a", "b", "c"], "partial");
  assert.deepEqual([...state.fresh], ["b", "c"], "a later partial scan still reports keys it has never seen");
  state = markQueueRowOpened(state, "b");
  assert.deepEqual([...state.fresh], ["c"]);
  const again = observeQueueScan(state, ["a"], "error");
  assert.equal(again, state, "an error changes nothing");
});
