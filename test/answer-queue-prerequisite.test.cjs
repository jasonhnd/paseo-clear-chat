const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

const NOW = Date.UTC(2026, 0, 4, 12);
const A1 = NOW - 900_000;
const B1 = NOW - 600_000;
const C1 = NOW - 300_000;
const reply = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";
const WS_A = "wks-a";
const WS_B = "wks-b";
const workspaces = new Map([
  [JSON.stringify(["host", WS_A]), { title: "Alpha" }],
  [JSON.stringify(["host", WS_B]), { title: "Beta" }],
]);

const entry = (type, text, at) => ({ timestamp: new Date(at).toISOString(), item: { type, text } });
const assistant = (at, text = reply) => entry("assistant_message", text, at);
const page = (id, at) => ({ agentId: id, agent: { id, status: "idle", lastUserMessageAt: null }, entries: [assistant(at)] });
const turn = () => new Promise(setImmediate);
const row = (agentId, askedAt, workspaceId, title, extra = {}) => ({
  agentId, title, askedAt, questionCount: 1, firstQuestionTitle: "Which plan?", workspaceId, ...extra,
});

function fixture(t, options = {}) {
  const state = {
    rows: options.rows ?? [
      row("a1", A1, WS_A, "Announcement", { firstQuestionTitle: "Send the announcement?" }),
      row("b1", B1, WS_B, "Release", { firstQuestionTitle: "Which build?" }),
      row("c1", C1, WS_A, "Other work", { firstQuestionTitle: "Which note?" }),
    ],
    pages: new Map(),
    directoryPartial: false,
    checkedExtra: options.checkedExtra ?? [],
    sendFails: false,
  };
  for (const item of state.rows) state.pages.set(item.agentId, page(item.agentId, item.askedAt));
  for (const [id, value] of Object.entries(options.pages ?? {})) state.pages.set(id, value);
  const sends = [];
  const scans = [];
  const agents = {
    ref(ref) {
      const id = ref.id;
      return {
        id,
        timeline: { async refetch() { return state.pages.get(id); } },
        current: () => undefined,
        subscribe: () => () => {},
        async send(text) {
          sends.push([id, text]);
          if (state.sendFails) throw new Error("send failed");
        },
      };
    },
  };
  const h = createToolHarness("ios", {
    locale: "en", width: 1280, height: 900, workspaces,
    paseo: { agents },
    historyRpc: {
      async unanswered(input) {
        scans.push(input);
        const rows = state.rows;
        return {
          rows, unchecked: [],
          checkedConversations: [...rows.map(item => item.agentId), ...state.checkedExtra],
          listedConversations: rows.map(item => item.agentId),
          directoryPartial: state.directoryPartial,
        };
      },
    },
    preferences: { sendHold: false, textScale: 1 },
  });
  const session = h.load("client/option-session.ts");
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  session.setOptionSender(() => assert.fail("the queue must not use the focused composer's sender"));
  t.after(() => { h.unmount(); session.abortSendHolds(); h.dispose(); });
  const props = { theme: { colors: {} }, layout: { compact: false, platform: "ios" }, host: { id: "host" }, params: {}, navigation: undefined };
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
  const rowTitles = () => listRows().map(node => h.text(node).split("\n")[0]);
  const text = id => h.text(one(id));
  return { h, state, sends, scans, session, one, all, press, settle, draw, listRows, rowTitles, text };
}

function enableClock(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
}

/** Choose "Release" in the open picker and return to the card that opened it. */
async function markRelease(q) {
  q.press("answer-queue-prerequisite-pick");
  await q.settle();
  const candidates = q.all("answer-queue-prerequisite-candidate");
  const release = candidates.find(node => q.h.text(node).includes("Release"));
  assert.ok(release, "the picker lists the other waiting card");
  release.props.onPress();
  await q.settle();
}

test("a card can name another question first, and its draft survives the trip", async t => {
  enableClock(t);
  const q = fixture(t);
  await q.settle();
  q.press("option-row-A");
  await q.settle();
  q.press("answer-queue-prerequisite-pick");
  await q.settle();
  const candidates = q.all("answer-queue-prerequisite-candidate");
  assert.equal(candidates.length, 2, "the current card never offers itself");
  assert.equal(candidates.some(node => q.h.text(node).includes("Announcement")), false);
  q.press("answer-queue-prerequisite-cancel");
  await q.settle();
  assert.equal(q.one("answer-queue-prerequisite-picker"), undefined);

  await markRelease(q);
  assert.match(q.text("answer-queue-prerequisite-link"), /Which build\?/, "the bar names the question");
  assert.equal(q.one("option-row-A").props.accessibilityState.selected, true, "the announcement draft is untouched");

  q.press("answer-queue-prerequisite-link");
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Release/, "the linked card opens");

  q.press("option-row-B");
  q.press("option-send");
  await q.settle();
  t.mock.timers.tick(1_500);
  await q.settle();
  assert.deepEqual(q.sends, [["b1", "1B"]]);
  const sent = q.one("answer-queue-prerequisite-sent");
  assert.ok(sent, "the dependent card states the first answer was sent");
  assert.equal(q.h.text(sent), "First answer sent", "the status line carries no Go back");
  assert.equal(sent.props.accessibilityRole, undefined, "the status line is not a button");
  assert.equal(sent.props.onPress, undefined, "the status line cannot be pressed");
  assert.equal(q.one("answer-queue-prerequisite-return"), undefined, "the old button is gone");
  assert.ok(q.one("answer-queue-prerequisite-clear"), "Remove stays beside the status");
  assert.match(q.h.text(q.one("option-send")), /Announcement/, "the queue returns to the waiting card");
  assert.equal(q.one("option-row-A").props.accessibilityState.selected, true, "the draft survived the round trip");
  assert.equal(q.sends.length, 1, "the dependent card was not sent");
});

test("skipping the first card is not an answered first card", async t => {
  enableClock(t);
  const q = fixture(t);
  await q.settle();
  await markRelease(q);
  q.press("answer-queue-prerequisite-link");
  await q.settle();
  q.press("answer-queue-skip");
  await q.settle();
  assert.equal(q.sends.length, 0);
  assert.equal(q.one("answer-queue-prerequisite-sent"), undefined);
  assert.match(q.text("answer-queue-prerequisite-link"), /Which build\?/, "a skip leaves the order waiting");
});

test("a failed send never becomes an answered first card", async t => {
  enableClock(t);
  const q = fixture(t);
  q.state.sendFails = true;
  await q.settle();
  await markRelease(q);
  q.press("answer-queue-prerequisite-link");
  await q.settle();
  q.press("option-row-B");
  q.press("option-send");
  await q.settle();
  t.mock.timers.tick(1_500);
  await q.settle();
  assert.equal(q.one("answer-queue-prerequisite-sent"), undefined);
  assert.ok(q.one("option-send"), "the card stays for a retry");
});

test("a first card that leaves the queue is reported and can be removed", async t => {
  const q = fixture(t);
  await q.settle();
  await markRelease(q);
  q.state.rows = q.state.rows.filter(item => item.agentId !== "b1");
  q.press("answer-queue-refresh");
  await q.settle();
  assert.ok(q.one("answer-queue-prerequisite-missing"));
  q.press("answer-queue-prerequisite-clear");
  await q.settle();
  assert.equal(q.one("answer-queue-prerequisite-missing"), undefined);
  assert.ok(q.one("answer-queue-prerequisite-pick"), "another first card can be named after clearing");
});

test("a partial read that drops the first card marks it unverified, not missing", async t => {
  const q = fixture(t);
  await q.settle();
  await markRelease(q);
  q.state.rows = q.state.rows.filter(item => item.agentId !== "b1");
  q.state.directoryPartial = true;
  // The scan says b1 was checked and no longer asks, yet the directory is incomplete.
  q.state.checkedExtra = ["b1"];
  q.press("answer-queue-refresh");
  await q.settle();
  assert.ok(q.one("answer-queue-prerequisite-unverified"));
});

test("one waiting card has no first-card action", async t => {
  const q = fixture(t, { rows: [row("a1", A1, WS_A, "Only card")] });
  await q.settle();
  assert.equal(q.one("answer-queue-prerequisite-pick"), undefined);
});

test("a first answer sent returns to the waiting card and leaves a status line, not a button", async t => {
  enableClock(t);
  const q = fixture(t, {
    rows: [
      row("z1", A1 - 60_000, WS_A, "Older talk", { firstQuestionTitle: "Which note?" }),
      row("a1", A1, WS_A, "Announcement", { firstQuestionTitle: "Send the announcement?" }),
      row("b1", B1, WS_B, "Release", { firstQuestionTitle: "Which build?" }),
    ],
  });
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Older talk/, "an older card is at the head of the queue");
  const announcement = q.listRows().find(node => q.h.text(node).includes("Announcement"));
  assert.ok(announcement, "the announcement row is listed");
  announcement.props.onPress();
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Announcement/);
  await markRelease(q);
  q.press("answer-queue-prerequisite-link");
  await q.settle();
  assert.match(q.h.text(q.one("option-send")), /Release/, "the linked card opens");
  q.press("option-row-B");
  q.press("option-send");
  await q.settle();
  t.mock.timers.tick(1_500);
  await q.settle();
  assert.deepEqual(q.sends, [["b1", "1B"]]);
  assert.match(q.h.text(q.one("option-send")), /Announcement/, "the queue returns to the card that named it");
  const sent = q.one("answer-queue-prerequisite-sent");
  assert.ok(sent, "the waiting card states the first answer was sent");
  assert.equal(q.h.text(sent), "First answer sent", "the status line carries no Go back");
  assert.equal(sent.props.accessibilityRole, undefined, "the status line is not a button");
  assert.equal(sent.props.onPress, undefined, "the status line cannot be pressed");
  assert.equal(q.one("answer-queue-prerequisite-return"), undefined, "the old button is gone");
  assert.ok(q.one("answer-queue-prerequisite-clear"), "Remove stays beside the status");
  assert.match(q.h.text(q.one("option-send")), /Announcement/, "the queue stays on the card that named it");
});

test("an unfinished scan offers no card as the first question", async t => {
  const q = fixture(t);
  q.state.directoryPartial = true;
  await q.settle();
  assert.equal(q.one("answer-queue-prerequisite-pick"), undefined);
});

test("the prerequisite rules refuse self, replace a pair, and read sent before missing", () => {
  const rules = createTsModules().load("client/answer-queue-prerequisite.ts");
  const a = row("a1", A1, WS_A, "Announcement");
  const b = row("b1", B1, WS_B, "Release");
  const c = row("c1", C1, WS_A, "Other work");
  const key = rules.queueRowKey;
  assert.equal(rules.markPrerequisite(null, key(a), key(a)), null, "a card cannot wait for itself");
  const mark = rules.markPrerequisite(null, key(a), key(b));
  assert.deepEqual(mark, { dependentKey: key(a), prerequisiteKey: key(b) });
  assert.deepEqual(rules.prerequisiteCandidates([a, b, c], key(a)).map(key), [key(b), key(c)]);
  assert.deepEqual(rules.prerequisiteView(mark, [a, c], new Set([key(b)])), { status: "sent" },
    "a confirmed send outlives the row");
  assert.deepEqual(rules.prerequisiteView(mark, [a, c], new Set()), { status: "missing" });
  assert.deepEqual(rules.prerequisiteView(mark, [a, c], new Set(), { partial: true }), { status: "unverified" });
});
