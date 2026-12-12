const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const NOW = Date.UTC(2026, 0, 4, 12);
const timeOf = at => { const date = new Date(at); return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`; };
const timesIn = value => (value.match(/\b\d{2}:\d{2}\b/g) ?? []).length;
const pickedUpSentence = { en: /^Picked up at \d{2}:\d{2}$/, ja: /^受け取りました · \d{2}:\d{2}$/, "zh-CN": /^已接上 · \d{2}:\d{2}$/ };
const reply = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";
const entry = (type, text, at) => ({ timestamp: new Date(at).toISOString(), item: { type, text } });
const page = (id, askedAt) => ({ agentId: id, agent: { id, status: "idle", lastUserMessageAt: null }, entries: [entry("assistant_message", reply, askedAt)] });

/** Oldest first, so the queue selects and we answer in this same order. */
function specs(count) {
  const names = ["Amber", "Blue", "Coral", "Delta", "Echo", "Frost"];
  return names.slice(0, count).map((name, index) => ({
    id: name.toLowerCase(),
    title: `${name} conversation`,
    askedAt: NOW - (count - index) * 120_000,
  }));
}

function fixture(t, options = {}) {
  const list = options.specs ?? specs(1);
  const rows = list.map(spec => ({ agentId: spec.id, title: spec.title, askedAt: spec.askedAt, questionCount: 1, firstQuestionTitle: "Which plan?" }));
  const pages = new Map(list.map(spec => [spec.id, page(spec.id, spec.askedAt)]));
  const agents = options.agents ?? Object.fromEntries(list.map(spec => [spec.id, { status: "idle" }]));
  const sends = [], opens = [];
  const timelineReaders = [], timelineStops = [];
  let timelineReads = 0;
  let timelineFails = false;
  let timelineGate = null;
  const gateQueue = [];
  const h = createToolHarness("ios", {
    width: 325,
    locale: options.locale,
    agents,
    paseo: { agents: { ref(ref) {
      const id = typeof ref === "string" ? ref : ref.id;
      return {
        id,
        current: () => undefined,
        subscribe: () => () => {},
        async refresh() { return { agent: { activeTurn: null } }; },
        timeline: {
          async refetch() {
            timelineReads += 1;
            if (timelineFails) throw new Error("timeline unavailable");
            const gate = gateQueue.shift() ?? timelineGate;
            if (gate) await gate.promise;
            return pages.get(id);
          },
          subscribe(handler) {
            const reader = { id, handler };
            timelineReaders.push(reader);
            const stop = () => {
              const at = timelineReaders.indexOf(reader);
              if (at >= 0) timelineReaders.splice(at, 1);
              timelineStops.push(id);
            };
            return Object.assign(stop, { ready: options.subscribeReady ? options.subscribeReady(id) : Promise.resolve() });
          },
        },
        async send(text, sendOption) {
          sends.push([id, text]);
          await options.onSend?.(id, text, sendOption);
        },
      };
    } } },
    historyRpc: { async unanswered() {
      return {
        rows, unchecked: [], checkedConversations: rows.map(row => row.agentId),
        listedConversations: rows.map(row => row.agentId), directoryPartial: false,
      };
    } },
    preferences: { sendHold: false, textScale: 1, ...options.preferences },
  });
  const session = h.load("client/option-session.ts");
  const receipt = h.load("client/answer-receipt.ts");
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  session.setOptionSender(async () => { throw new Error("the queue uses its own send path"); });
  t.after(() => { receipt.__setAnswerReceiptClockForTests(null); h.unmount(); session.abortSendHolds(); h.dispose(); });
  const props = {
    theme: { colors: {} }, layout: { compact: true, platform: "ios" }, host: { id: "host" }, params: {},
    navigation: { openAgent: input => { opens.push(input); } },
  };
  const draw = () => h.draw({ type: Screen, props });
  const all = (id, root = draw()) => h.nodes(root, node => node.props.testID === id);
  const one = (id, root) => all(id, root)[0];
  async function settle() {
    for (let i = 0; i < 10; i++) { draw(); await new Promise(setImmediate); }
    return draw();
  }
  /** Answer the card the queue shows, wait out its 1.5 s receipt and let the queue advance. */
  async function answerCurrent(beforeRetire) {
    const option = one("option-row-A");
    assert.ok(option, "the queue card offers option A");
    option.props.onPress();
    await settle();
    const send = one("option-send");
    assert.ok(send, "the answered card offers Send");
    assert.equal(Boolean(send.props.disabled), false, "the answered card may send");
    send.props.onPress();
    await settle();
    if (beforeRetire) await beforeRetire();
    t.mock.timers.tick(1500);
    await settle();
  }
  const recentText = id => all(id).map(node => h.text(node));
  /** The host gains an assistant reply; no client cache is touched. */
  const addReply = (spec, text, at = spec.askedAt + 5000) => {
    const current = pages.get(spec.id);
    current.entries = [...current.entries, entry("assistant_message", text, at)];
  };
  /** Deliver a host timeline event to the subscriptions the queue opened. */
  const emit = (spec, event = { type: "turn_completed", turnId: "turn-new" }) => {
    for (const reader of [...timelineReaders]) if (reader.id === spec.id) reader.handler({ agentId: spec.id, event });
  };
  const pushReply = (spec, text, at) => { addReply(spec, text, at); emit(spec); };
  const failTimeline = (value = true) => { timelineFails = value; };
  /** Hold the next timeline reads until the test releases or rejects them. */
  const gateTimeline = () => {
    let settleGate;
    const promise = new Promise((resolve, reject) => { settleGate = { resolve, reject }; });
    const gate = { promise, ...settleGate };
    gateQueue.push(gate);
    return gate;
  };
  return {
    h, list, rows, agents, sends, opens, session, receipt, props, draw, all, one, settle, answerCurrent, recentText,
    addReply, emit, pushReply, failTimeline, gateTimeline, pages, timelineReaders, timelineStops,
    get timelineReads() { return timelineReads; },
  };
}

test("answering three cards keeps three recently answered rows in answer order", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const list = specs(3);
  const q = fixture(t, { specs: list });
  await q.settle();
  for (const spec of list) await q.answerCurrent();

  assert.equal(q.all("answer-queue-recent-row").length, 3, "three answers leave three rows");
  assert.deepEqual(q.recentText("answer-queue-recent-name"), list.map(spec => spec.title));
  assert.deepEqual(q.recentText("answer-queue-recent-status"), ["Sent", "Sent", "Sent"]);
  const times = q.recentText("answer-queue-recent-time");
  assert.equal(times.length, 3, "each row names its send time");
  for (const time of times) assert.match(time, /^\d{2}:\d{2}$/);
});

test("more than five answers keep only the five latest rows", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const list = specs(6);
  const q = fixture(t, { specs: list });
  await q.settle();
  for (const spec of list) await q.answerCurrent();

  assert.equal(q.all("answer-queue-recent-row").length, 5, "the block is capped at five");
  assert.deepEqual(q.recentText("answer-queue-recent-name"), list.slice(1).map(spec => spec.title));
});

test("an agent that starts working says Picked up and the sentence goes after ten seconds", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  assert.deepEqual(q.recentText("answer-queue-recent-status"), ["Sent"]);

  q.agents[spec.id].status = "running";
  await q.settle();
  const picked = q.one("answer-queue-recent-status");
  assert.ok(picked, "a pickup replaces Sent for that row");
  assert.match(q.h.text(picked), /^Picked up at \d{2}:\d{2}$/);

  const sent = q.session.getOptionSessionAt(spec.id, spec.askedAt);
  assert.equal(timesIn(q.h.text(q.one("answer-queue-recent-row"))), 1,
    "the pickup sentence is the row's only clock time");
  assert.equal(q.one("answer-queue-recent-time"), undefined,
    "the send time is not drawn beside the pickup sentence");

  t.mock.timers.tick(10_000);
  await q.settle();
  assert.equal(q.all("answer-queue-recent-row").length, 1, "the row itself stays");
  assert.equal(q.one("answer-queue-recent-status"), undefined, "the pickup sentence is withdrawn");
  assert.equal(q.h.text(q.one("answer-queue-recent-time")), timeOf(sent.sentAt),
    "the send time comes back after the pickup sentence leaves");
});

test("ten minutes without a signal says there was no new activity", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();

  t.mock.timers.tick(600_000);
  await q.settle();
  assert.equal(q.h.text(q.one("answer-queue-recent-status")), "No new activity for 10 minutes");
  assert.ok(q.one("answer-queue-recent-open"), "the quiet row still opens the conversation");
});

test("Change answer opens the read-only card through the existing change action", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();

  const change = q.one("answer-queue-recent-change");
  assert.ok(change, "an answer that is still the latest offers Change answer");
  assert.equal(q.h.text(change), "Change answer");
  change.props.onPress();
  await q.settle();

  const card = q.one("answer-queue-recent-card");
  assert.ok(card, "pressing Change answer opens the card");
  assert.ok(q.one("option-card", card), "the existing card is drawn");
  const session = q.session.getOptionSessionAt(spec.id, spec.askedAt);
  assert.equal(session.postSend.kind, "change");
  assert.equal(session.sendState, "idle", "the card is editable again, not a second send path");
});

test("a newer reply replaces Change answer with Open conversation", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  assert.ok(q.one("answer-queue-recent-change"));

  q.session.publishAssistantReply(spec.id, { at: spec.askedAt + 5000, text: "Done." });
  await q.settle();
  assert.equal(q.one("answer-queue-recent-change"), undefined, "an old card cannot be changed");
  const open = q.one("answer-queue-recent-open");
  assert.ok(open, "the row keeps one way back to the conversation");
  open.props.onPress();
  assert.deepEqual(q.opens, [{ agentId: spec.id, serverId: "host" }]);
});

test("leaving the queue clears the rows and stops observing them", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  assert.ok(q.one("answer-queue-recent-row"));
  assert.equal(q.receipt.__queueAnswerReceiptTrackingCount(), 1);

  q.h.unmount();
  assert.equal(q.receipt.__queueAnswerReceiptTrackingCount(), 0, "nothing is observed after unmount");
  await q.settle();
  assert.equal(q.one("answer-queue-recent"), undefined, "a new visit starts with an empty block");
});

test("a failed send stays in the queue and never enters the block", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec], onSend: async () => { throw new Error("offline"); } });
  await q.settle();
  await q.answerCurrent();

  assert.deepEqual(q.sends.map(([id]) => id), [spec.id]);
  assert.equal(q.all("answer-queue-recent-row").length, 0, "an unconfirmed send is not a receipt");
  assert.ok(q.one("option-card"), "the card stays in the queue for a retry");
});

test("an empty block observes nothing and all rows share one timer", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const list = specs(2);
  const q = fixture(t, { specs: list });
  await q.settle();
  assert.equal(q.receipt.__queueAnswerReceiptTrackingCount(), 0, "no rows, no observation");
  assert.equal(q.receipt.__answerReceiptTimerCount(), 0, "no rows, no timer");

  for (const spec of list) await q.answerCurrent();
  assert.equal(q.receipt.__queueAnswerReceiptTrackingCount(), 2);
  assert.equal(q.receipt.__answerReceiptTimerCount(), 1, "every tracked card shares one timer");
});

test("a row pushed out of the five-row block stops being observed", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const list = specs(6);
  const q = fixture(t, { specs: list });
  await q.settle();
  for (const spec of list) await q.answerCurrent();

  assert.equal(q.all("answer-queue-recent-row").length, 5, "the block still shows five rows");
  assert.equal(q.receipt.__queueAnswerReceiptTrackingCount(), 5,
    "the dropped row is not observed any more");
  const dropped = list[0];
  assert.equal(q.receipt.answerQueueReceiptFor(dropped.id, dropped.askedAt), null,
    "the dropped row has no receipt left");
  assert.equal(q.receipt.__answerReceiptTimerCount(), 1, "the surviving rows keep one timer");

  t.mock.timers.tick(600_000);
  await q.settle();
  assert.equal(q.receipt.answerQueueReceiptFor(dropped.id, dropped.askedAt), null,
    "its quiet deadline cannot fire after it left the block");
});

test("the receipt setting off hides the block and observes nothing", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec], preferences: { showAnswerReceipt: false } });
  await q.settle();
  await q.answerCurrent();

  assert.equal(q.one("answer-queue-recent"), undefined, "no block while the setting is off");
  assert.equal(q.receipt.__queueAnswerReceiptTrackingCount(), 0, "nothing is observed either");
  assert.equal(q.receipt.__answerReceiptTimerCount(), 0, "and no timer runs for it");
});

test("an answer acknowledged before the card retires still says Picked up", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  // The agent starts on this answer inside the 1.5 s receipt window, so the queue's first
  // look already sees `running`; the status before the send is what proves the pickup.
  await q.answerCurrent(async () => {
    q.agents[spec.id].status = "running";
    await q.settle();
  });

  const status = q.one("answer-queue-recent-status");
  assert.ok(status, "the row carries a status sentence");
  assert.match(q.h.text(status), /^Picked up at \d{2}:\d{2}$/);
});

test("a newer reply withdraws a stale Sent from the row", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  assert.equal(q.h.text(q.one("answer-queue-recent-status")), "Sent");

  q.session.publishAssistantReply(spec.id, { at: spec.askedAt + 5000, text: "Done." });
  await q.settle();
  assert.equal(q.one("answer-queue-recent-status"), undefined,
    "a reply that arrived after the send is not still called Sent");
  assert.ok(q.one("answer-queue-recent-open"), "the row opens the conversation instead");
});

test("an ordinary row offers Open conversation beside Change answer", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();

  const open = q.one("answer-queue-recent-open");
  assert.ok(open, "every row has a way back to the conversation");
  assert.equal(q.h.text(open), "Open conversation");
  open.props.onPress();
  assert.deepEqual(q.opens, [{ agentId: spec.id, serverId: "host" }]);
});

test("an agent in error says so in its row", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();

  q.agents[spec.id].status = "error";
  await q.settle();
  assert.equal(q.h.text(q.one("answer-queue-recent-status")), "The agent reported an error");
});

test("a closed conversation says so in its row", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();

  q.agents[spec.id].status = "closed";
  await q.settle();
  assert.equal(q.h.text(q.one("answer-queue-recent-status")), "This conversation is closed");
});

test("a recorded outcome outranks the agent's error state in the row", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();

  const sent = q.session.getOptionSessionAt(spec.id, spec.askedAt);
  q.agents[spec.id].status = "error";
  q.receipt.observeQueueAnswerReceipt({
    agentId: spec.id, at: spec.askedAt, sendState: "sent", sentAt: sent.sentAt,
    status: "error", lastActivityAt: null,
    outcome: { turnId: "turn-1", kind: "completed", at: new Date(2026, 0, 1, 18, 52).getTime(), files: 2, commands: 3, failed: 1, failedCommands: 1 },
  });
  await q.settle();
  assert.match(q.h.text(q.one("answer-queue-recent-status")),
    /^Done \d{2}:\d{2} · 2 files · 3 commands \(1 failed\)$/,
    "the turn's own summary wins over the later error state");
});

test("a reply read from the host timeline replaces Change answer with Open conversation", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  assert.ok(q.one("answer-queue-recent-change"), "the tail read confirms this card is still latest");

  q.pushReply(spec, "Done.");
  await q.settle();

  assert.equal(q.one("answer-queue-recent-change"), undefined, "the old card cannot be changed");
  assert.ok(q.one("answer-queue-recent-open"), "the row keeps one way back to the conversation");
  assert.equal(q.session.getOptionSessionAt(spec.id, spec.askedAt).postSend, undefined,
    "the row did not open a stale editor");
});

test("without a confirmed tail read only Open conversation is offered", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  // The queue can still read the card; the row's own tail read is the one that fails.
  await q.answerCurrent(async () => { q.failTimeline(); await q.settle(); });

  assert.equal(q.one("answer-queue-recent-change"), undefined, "freshness is unknown, so no change action");
  const open = q.one("answer-queue-recent-open");
  assert.ok(open, "the row keeps one way back to the conversation");
  open.props.onPress();
  assert.deepEqual(q.opens, [{ agentId: spec.id, serverId: "host" }]);
});

test("pressing Change answer after a newer host reply opens the conversation instead of the stale card", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  const change = q.one("answer-queue-recent-change");
  assert.ok(change, "the row offers Change answer before the press");

  // The host has the reply, but its subscription event has not reached the queue yet.
  q.addReply(spec, "Done.");
  change.props.onPress();
  await q.settle();

  assert.equal(q.one("answer-queue-recent-card"), undefined, "no outdated edit opens");
  assert.equal(q.session.getOptionSessionAt(spec.id, spec.askedAt).postSend, undefined,
    "the card stays on its sent record");
  assert.deepEqual(q.opens, [{ agentId: spec.id, serverId: "host" }]);
  assert.equal(q.sends.length, 1, "no second message is sent");
});

test("a completed turn without a newer reply keeps Change answer", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();

  q.emit(spec, { type: "turn_completed", turnId: "turn-empty" });
  await q.settle();
  assert.ok(q.one("answer-queue-recent-change"), "a finished turn alone is not a newer reply");
});

test("a reply that arrives after Change answer opened withdraws the stale card", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();

  q.one("answer-queue-recent-change").props.onPress();
  await q.settle();
  assert.ok(q.one("answer-queue-recent-card"), "the edit is open while the card is current");

  q.pushReply(spec, "Done.");
  await q.settle();

  assert.equal(q.one("answer-queue-recent-card"), undefined, "an outdated edit does not stay open");
  assert.equal(q.one("answer-queue-recent-change"), undefined);
  assert.ok(q.one("answer-queue-recent-open"));
});

test("leaving the queue stops the timeline watch", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  assert.equal(q.timelineReaders.length, 1, "the recent row watches its conversation");

  q.h.unmount();
  assert.equal(q.timelineReaders.length, 0, "leaving the queue stops the watch");
});

test("activity alone does not count as a newer reply", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();

  q.agents[spec.id].lastActivityAt = new Date(NOW + 5000).toISOString();
  q.agents[spec.id].status = "running";
  await q.settle();
  assert.ok(q.one("answer-queue-recent-change"), "activity is not a reply");
});

test("a closed conversation offers only Open conversation", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();

  q.agents[spec.id].status = "closed";
  await q.settle();
  assert.equal(q.one("answer-queue-recent-change"), undefined);
  assert.ok(q.one("answer-queue-recent-open"));
});

test("a confirmed row does not poll the timeline", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  const reads = q.timelineReads;

  t.mock.timers.tick(60_000);
  await q.settle();
  assert.equal(q.timelineReads, reads, "no timed read");
});

test("a press whose row left neither publishes a late reply nor acts", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  const change = q.one("answer-queue-recent-change");
  assert.ok(change, "the row offers Change answer before the press");

  const gate = q.gateTimeline();
  change.props.onPress();
  await new Promise(setImmediate);
  // The host answers the press with a newer reply, and the reader leaves the queue first.
  q.addReply(spec, "Done.");
  const before = q.session.latestAssistantReplyAt(spec.id);
  q.h.unmount();
  gate.resolve();
  for (let i = 0; i < 8; i++) await Promise.resolve();

  assert.equal(q.session.latestAssistantReplyAt(spec.id), before,
    "a read that outlived its row does not publish");
  assert.equal(q.session.getOptionSessionAt(spec.id, spec.askedAt).postSend, undefined,
    "no stale editor opens");
  assert.deepEqual(q.opens, [], "the gone row does not navigate");
});

test("a late read failure after the row left does not navigate", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();

  const gate = q.gateTimeline();
  q.one("answer-queue-recent-change").props.onPress();
  await new Promise(setImmediate);
  q.h.unmount();
  gate.reject(new Error("offline"));
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.deepEqual(q.opens, [], "a rejected read on a gone row is not a navigation");
});

test("double-pressing Change answer performs one action and the later press wins", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();

  const gate = q.gateTimeline();
  const change = q.one("answer-queue-recent-change");
  change.props.onPress();
  change.props.onPress();
  await new Promise(setImmediate);
  gate.resolve();
  await q.settle();

  assert.equal(q.one("answer-queue-recent-card") !== undefined, true, "one editor opens");
  assert.equal(q.session.getOptionSessionAt(spec.id, spec.askedAt).postSend.kind, "change");
  assert.deepEqual(q.opens, [], "an older completion does not also navigate");
});

test("an empty tail page leaves freshness unknown though the cache still names the card", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  assert.ok(q.one("answer-queue-recent-change"));

  // Timeline replacement: the tail no longer contains the card, the shared cache still does.
  q.pages.get(spec.id).entries = [];
  q.emit(spec, { type: "turn_completed", turnId: "turn-empty" });
  await q.settle();
  assert.equal(q.one("answer-queue-recent-change"), undefined,
    "a read that does not name the card cannot keep Change answer");
  assert.ok(q.one("answer-queue-recent-open"));
});

test("pressing Change answer when the page names only an older reply opens the conversation", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  const change = q.one("answer-queue-recent-change");
  assert.ok(change);

  q.pages.get(spec.id).entries = [entry("assistant_message", "An older reply.", spec.askedAt - 60_000)];
  const gate = q.gateTimeline();
  change.props.onPress();
  await new Promise(setImmediate);
  gate.resolve();
  await q.settle();

  assert.equal(q.one("answer-queue-recent-card"), undefined, "no editor opens");
  assert.equal(q.session.getOptionSessionAt(spec.id, spec.askedAt).postSend, undefined);
  assert.deepEqual(q.opens, [{ agentId: spec.id, serverId: "host" }],
    "the row falls back to the conversation");
});

test("a subscription that never became ready cannot confirm Change answer", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec], subscribeReady: () => Promise.reject(new Error("not ready")) });
  await q.settle();
  await q.answerCurrent();

  assert.equal(q.one("answer-queue-recent-change"), undefined,
    "a rejected readiness is not a confirmation");
  assert.ok(q.one("answer-queue-recent-open"), "the row keeps one way back");
});

test("an older press on another row cannot navigate away from the editor a newer row opened", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const list = specs(2);
  const q = fixture(t, { specs: list });
  await q.settle();
  for (const spec of list) await q.answerCurrent();
  const [a, b] = list;
  assert.equal(q.all("answer-queue-recent-change").length, 2, "both rows offer Change answer");

  const gateA = q.gateTimeline();
  q.all("answer-queue-recent-change")[0].props.onPress();
  await new Promise(setImmediate);
  // The user moves to row B while A's read is still open, and B opens its editor.
  q.all("answer-queue-recent-change")[1].props.onPress();
  await q.settle();
  assert.ok(q.one("answer-queue-recent-card"), "row B opened its editor");

  gateA.resolve();
  await q.settle();
  assert.equal(q.session.getOptionSessionAt(a.id, a.askedAt).postSend, undefined,
    "the stale press on row A does not open its editor");
  assert.ok(q.session.getOptionSessionAt(b.id, b.askedAt).postSend,
    "row B's editor stays open");
  assert.deepEqual(q.opens, [], "neither press navigates away from the open editor");
  assert.ok(q.one("answer-queue-recent-card"), "the newer row still shows its card");
});

test("a superseded press's late failure cannot clear the editor a newer press opened", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  const change = q.one("answer-queue-recent-change");
  assert.ok(change, "the row offers Change answer");

  const first = q.gateTimeline();
  change.props.onPress();
  await new Promise(setImmediate);
  const second = q.gateTimeline();
  change.props.onPress();
  await new Promise(setImmediate);
  // The newer press opens the editor first; the older read then fails late.
  second.resolve();
  await q.settle();
  assert.ok(q.one("answer-queue-recent-card"), "the newer press opened the editor");
  const readsAfterOpen = q.timelineReads;

  first.reject(new Error("offline"));
  await q.settle();
  assert.ok(q.one("answer-queue-recent-card"), "the superseded failure cannot clear the newer editor");
  assert.equal(q.session.getOptionSessionAt(spec.id, spec.askedAt).postSend.kind, "change");
  assert.deepEqual(q.opens, [], "the discarded failure does not navigate either");
  assert.equal(q.timelineReads, readsAfterOpen, "the discarded failure does not trigger another read");
});

test("a tail page that reports newer data cannot confirm Change answer", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  assert.ok(q.one("answer-queue-recent-change"), "the complete tail page confirmed the card");

  q.pages.get(spec.id).hasNewer = true;
  q.emit(spec, { type: "turn_completed", turnId: "turn-new" });
  await q.settle();
  assert.equal(q.one("answer-queue-recent-change"), undefined,
    "a page with omitted newer rows is not complete freshness evidence");
  assert.ok(q.one("answer-queue-recent-open"));
});


test("the recent-answer row starts its next edit from the confirmed change", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  const first = q.session.getOptionSessionAt(spec.id, spec.askedAt);
  q.session.setOptionSender(async (id, text) => { q.sends.push([id, text]); });

  q.one("answer-queue-recent-change").props.onPress();
  await q.settle();
  assert.ok(q.one("answer-queue-recent-card"));
  q.one("option-row-B").props.onPress();
  await q.settle();
  q.one("option-send").props.onPress();
  t.mock.timers.tick(5_000);
  await q.settle();
  assert.deepEqual(q.sends, [[spec.id, "1A"], [spec.id, "Change to: 1B"]]);
  assert.equal(q.one("answer-queue-recent-card"), undefined);
  assert.equal(q.session.getOptionSessionAt(spec.id, spec.askedAt).sentAt, first.sentAt);
  assert.equal(q.session.getOptionSessionAt(spec.id, spec.askedAt).sentMessageId, first.sentMessageId);

  q.one("answer-queue-recent-change").props.onPress();
  await q.settle();
  assert.ok(q.one("answer-queue-recent-card"));
  assert.equal(q.one("option-row-B").props.accessibilityState.selected, true);
  assert.equal(q.one("option-row-A").props.accessibilityState.selected, false);
});

test("a pickup in the next minute does not keep the earlier send time beside it", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.UTC(2026, 0, 4, 12, 0, 50) });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  const sent = q.session.getOptionSessionAt(spec.id, spec.askedAt).sentAt;

  q.agents[spec.id].lastActivityAt = new Date(sent + 20_000).toISOString();
  q.agents[spec.id].status = "running";
  await q.settle();
  const row = q.h.text(q.one("answer-queue-recent-row"));
  assert.match(row, /Picked up at \d{2}:\d{2}/, "the row carries the pickup time");
  assert.equal(timesIn(row), 1, "only the later pickup time is on the row");
  assert.ok(!row.includes(timeOf(sent)), `the earlier send time ${timeOf(sent)} is not repeated`);

  // The pickup is 20 s after the send, so its ten seconds end 30 s after the send.
  t.mock.timers.tick(30_000);
  await q.settle();
  assert.equal(q.h.text(q.one("answer-queue-recent-time")), timeOf(sent),
    "after the pickup sentence leaves, the row keeps the send time");
});

for (const [locale, pattern] of Object.entries(pickedUpSentence)) {
  test(`${locale}: the pickup row names its clock time once`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
    const [spec] = specs(1);
    const q = fixture(t, { specs: [spec], locale });
    await q.settle();
    await q.answerCurrent();

    q.agents[spec.id].status = "running";
    await q.settle();
    const status = q.one("answer-queue-recent-status");
    assert.ok(status, "the row carries a pickup sentence");
    assert.match(q.h.text(status), pattern);
    assert.equal(timesIn(q.h.text(q.one("answer-queue-recent-row"))), 1,
      "the whole row names one time in this language");

    t.mock.timers.tick(10_000);
    await q.settle();
    assert.equal(q.one("answer-queue-recent-status"), undefined);
    assert.match(q.h.text(q.one("answer-queue-recent-time")), /^\d{2}:\d{2}$/);
  });
}

test("a completed turn's summary does not add a second time to the row", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const [spec] = specs(1);
  const q = fixture(t, { specs: [spec] });
  await q.settle();
  await q.answerCurrent();
  const sent = q.session.getOptionSessionAt(spec.id, spec.askedAt);

  q.receipt.observeQueueAnswerReceipt({
    agentId: spec.id, at: spec.askedAt, sendState: "sent", sentAt: sent.sentAt,
    status: "idle", lastActivityAt: null,
    outcome: { turnId: "turn-1", kind: "completed", at: sent.sentAt + 120_000, files: 2, commands: 3, failed: 1, failedCommands: 1 },
  });
  await q.settle();
  const status = q.one("answer-queue-recent-status");
  assert.ok(status, "the row carries the turn summary");
  assert.match(q.h.text(status), /^Done \d{2}:\d{2} · 2 files · 3 commands \(1 failed\)$/);
  assert.equal(timesIn(q.h.text(q.one("answer-queue-recent-row"))), 1,
    "the summary's time is the only time on the row");
  assert.equal(q.one("answer-queue-recent-time"), undefined,
    "the separate send time is not drawn beside the summary");
});
