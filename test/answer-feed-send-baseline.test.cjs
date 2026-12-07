const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The send baseline must come from the timeline window the answer feed read, not from a
// value a caller injected. The other send tests call noteTimelineWindow by hand; these
// drive the real tail-page -> publish -> noteTimelineWindow path and only then send.
const NOW = 1_700_000_000_000;
const reply = "1) First?\nA One\nB Two\n\n2) Second?\nA One\nB Two\n\nReply: A";
const flush = () => new Promise(setImmediate);

function timelineEntry(type, text, seq, at) {
  return {
    provider: "mock",
    item: { type, text },
    timestamp: new Date(at).toISOString(),
    seqStart: seq,
    seqEnd: seq,
    sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
    collapsed: [],
  };
}

function fakeHost(state) {
  const subscribers = [];
  const handle = {
    id: "a",
    async refresh() { return { agent: { id: "a", activeTurn: null } }; },
    timeline: {
      async refetch(options = {}) {
        state.refetches.push(options);
        return {
          requestId: "r", agentId: "a", agent: null,
          direction: options.direction ?? "tail", projection: "projected",
          epoch: state.epoch, reset: false, staleCursor: false, gap: false,
          window: { minSeq: 1, maxSeq: state.maxSeq, nextSeq: state.maxSeq + 1 },
          startCursor: null, endCursor: { epoch: state.epoch, seq: state.maxSeq },
          hasOlder: false, hasNewer: false, entries: state.entries, error: null,
        };
      },
      subscribe(fn) {
        subscribers.push(fn);
        return Object.assign(() => {}, { ready: Promise.resolve(), async release() {} });
      },
    },
    emit(event) { for (const fn of [...subscribers]) fn({ agentId: "a", event }); },
  };
  return handle;
}

function fixture(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const h = createToolHarness("web", { agents: { a: { status: "idle" } }, preferences: { sendHold: false } });
  const s = h.load("client/option-session.ts");
  const feed = h.load("client/answer-feed.ts");
  const drafts = new Map();
  const calls = [];
  s.setAnswerDraftStore({ read: key => drafts.get(key), write: (key, value) => { drafts.set(key, value); }, clear: key => { drafts.delete(key); } });
  const state = { epoch: "e1", maxSeq: 7, entries: [], refetches: [] };
  const handle = fakeHost(state);
  let release;
  const sender = (agentId, text) => {
    calls.push([agentId, text]);
    return new Promise(resolve => { release = resolve; });
  };
  s.setOptionSender(sender, false, () => handle);
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: { agents: { ref: () => handle } } });
  t.after(() => { watched.stop(); h.unmount(); h.dispose(); });
  return { h, s, state, handle, watched, calls, release: () => release?.() };
}

async function feedPublishedCard(t) {
  const f = fixture(t);
  f.state.entries = [timelineEntry("user_message", "hello", 1, NOW - 1000), timelineEntry("assistant_message", reply, 5, NOW)];
  await f.watched.ready;
  assert.ok(f.s.getOptionSessionAt("a", NOW), "the feed published the reply's card");
  return f;
}

test("a send takes its baseline from the window the feed read", async t => {
  const f = await feedPublishedCard(t);
  f.s.__setRestoredSendTimeoutForTests(30);
  f.s.choose("a", 0, "A");
  f.s.choose("a", 1, "B");
  void f.s.sendAnswer("a", NOW);
  await flush();
  const sending = f.s.getOptionSessionAt("a", NOW);
  assert.equal(sending.sendState, "sending");
  assert.equal(sending.sendBaselineSeq, 7, "baseline seq comes from the feed's tail page");
  assert.equal(sending.sendBaselineEpoch, "e1", "baseline epoch comes from the feed's tail page");
  t.mock.timers.tick(30);
  await flush();
  assert.equal(f.s.getOptionSessionAt("a", NOW).liveSendCheck, "timedOut", "the check window elapses");
  f.release();
  await flush();
});

test("a replayed row numbered at or before the baseline cannot settle the send", async t => {
  const f = await feedPublishedCard(t);
  f.s.__setRestoredSendTimeoutForTests(30);
  f.s.choose("a", 0, "A");
  f.s.choose("a", 1, "B");
  void f.s.sendAnswer("a", NOW);
  await flush();
  assert.equal(f.s.getOptionSessionAt("a", NOW).sendBaselineSeq, 7);
  t.mock.timers.tick(30);
  await flush();
  assert.equal(f.s.getOptionSessionAt("a", NOW).liveSendCheck, "timedOut");

  // The host restamps a replayed row to a later time but keeps its old number (3 < 7).
  f.state.entries = [...f.state.entries, timelineEntry("user_message", "1A 2B", 3, NOW + 2000)];
  f.handle.emit({ type: "timeline", item: { type: "user_message", text: "1A 2B" } });
  await flush();
  await flush();
  const afterReplay = f.s.getOptionSessionAt("a", NOW);
  assert.equal(afterReplay.sendState, "sending", "a replayed row cannot settle the send");
  assert.equal(afterReplay.readOnly, false);
  assert.equal(afterReplay.answeredText, null);

  await f.s.checkStuckLiveSend("a", NOW);
  const checked = f.s.getOptionSessionAt("a", NOW);
  assert.equal(checked.liveSendCheck, "missed", "Check now reaches the baseline without a newer echo");
  assert.notEqual(checked.sendState, "sent");
  f.release();
  await flush();
});

test("a feed row numbered past the baseline settles the send", async t => {
  const f = await feedPublishedCard(t);
  f.s.__setRestoredSendTimeoutForTests(30);
  f.s.choose("a", 0, "A");
  f.s.choose("a", 1, "B");
  void f.s.sendAnswer("a", NOW);
  await flush();
  assert.equal(f.s.getOptionSessionAt("a", NOW).sendBaselineSeq, 7);

  f.state.entries = [...f.state.entries, timelineEntry("user_message", "1A 2B", 8, NOW + 2000)];
  f.handle.emit({ type: "timeline", item: { type: "user_message", text: "1A 2B" } });
  await flush();
  await flush();
  const settled = f.s.getOptionSessionAt("a", NOW);
  assert.equal(settled.sendState, "sent", "the row numbered after the baseline settles the send");
  assert.equal(settled.readOnly, true);
  assert.equal(settled.answeredText, "1A 2B");
  f.release();
  await flush();
});
