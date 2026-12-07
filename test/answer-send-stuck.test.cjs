const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const NOW = 1_700_000_000_000;
const reply = "1) First?\nA One\nB Two\n\n2) Second?\nA One\nB Two\n\nReply: A";
const otherReply = "1) Which env?\nA Staging\nB Production\n\nReply: A";
const flush = () => new Promise(setImmediate);
const byId = (h, tree, id) => h.nodes(tree, node => node.props.testID === id)[0];
const entry = (time, text, seq) => ({ timestamp: new Date(time).toISOString(), seqStart: seq, seqEnd: seq, item: { type: "user_message", text } });

function fixture(t, { locale = "en", sender, page, sendHold = true } = {}) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const h = createToolHarness("web", { locale, width: 1280, agents: { a: { status: "idle" } },
    preferences: { showAnswerCard: true, sendHold } });
  const s = h.load("client/option-session.ts");
  const drafts = {};
  const calls = [];
  const refetches = [];
  const state = { fail: false, entries: [], hasOlder: false, hasNewer: false, pages: null, deferred: null, pageError: undefined,
    epoch: "e1", windowMax: 8 };
  if (page) state.entries = page;
  // The feed records the newest host window before a card can be sent; the tests do the same.
  if (typeof s.noteTimelineWindow === "function") s.noteTimelineWindow("a", state.epoch, state.windowMax);
  const pageShape = value => ({
    agentId: "a",
    epoch: state.epoch,
    window: { minSeq: 0, maxSeq: state.windowMax, nextSeq: state.windowMax + 1 },
    ...value,
    entries: (value.entries ?? []).map(row => ({
      ...row,
      seqStart: typeof row.seqStart === "number" ? row.seqStart : 1,
      seqEnd: typeof row.seqEnd === "number" ? row.seqEnd : 1,
    })),
  });
  const handle = {
    id: "a",
    timeline: {
      refetch: async options => {
        refetches.push(options);
        if (state.deferred) return state.deferred.promise;
        if (state.fail) throw new Error("timeline unavailable");
        if (state.pageError) return pageShape({ entries: [], error: state.pageError });
        if (state.pages?.length) return pageShape(state.pages.shift());
        return pageShape({ entries: state.entries, hasOlder: state.hasOlder, hasNewer: state.hasNewer });
      },
    },
  };
  const defaultSender = async (agentId, text) => { calls.push([agentId, text]); };
  s.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  s.setOptionSender(sender ? (agentId, text) => sender(agentId, text, calls) : defaultSender, false, () => handle);
  const Card = h.load("client/components/option-card.tsx").OptionCard;
  s.publishAssistantReply("a", { at: 10, text: reply });
  const current = () => s.getOptionSessionAt("a", 10);
  const draw = (props = {}) => h.draw({ type: Card, props: { agentId: "a", at: 10, tokens: h.tokens, ...props } });
  const find = (id, tree = draw()) => byId(h, tree, id);
  const press = (id, props) => {
    const control = find(id, draw(props));
    assert.ok(control, id);
    assert.notEqual(control.props.disabled, true, id);
    control.props.onPress();
  };
  const tick = async ms => { t.mock.timers.tick(ms); await flush(); };
  const choose = () => { s.choose("a", 0, "A"); s.choose("a", 1, "B"); };
  const never = () => {
    let release;
    const sender = (agentId, text) => {
      calls.push([agentId, text]);
      return new Promise(resolve => { release = resolve; });
    };
    return { sender, release: () => release?.() };
  };
  const startNeverSend = async () => {
    choose();
    const pending = never();
    s.setOptionSender(pending.sender, false, () => handle);
    void s.sendAnswer("a", 10);
    await flush();
    return pending;
  };
  t.after(() => { h.unmount(); h.dispose(); });
  return { h, s, drafts, calls, refetches, state, handle, Card, current, draw, find, press, tick, choose, startNeverSend };
}

test("a live send past 15 s stays locked and offers Check now / Open conversation", async t => {
  const f = fixture(t);
  const { release } = await f.startNeverSend();
  assert.equal(f.current().sendState, "sending");
  assert.equal(f.current().sending, true);
  assert.equal(f.current().liveSendCheck, undefined);
  await f.tick(14_999);
  assert.equal(f.current().liveSendCheck, undefined, "the window is still open");
  await f.tick(1);
  assert.equal(f.current().sendState, "sending", "the card is still locked");
  assert.equal(f.current().sending, true);
  assert.equal(f.current().liveSendCheck, "timedOut");
  assert.equal(f.calls.length, 1, "nothing is resent automatically");

  let opened = 0;
  const tree = f.draw({ openAgent: () => { opened++; } });
  assert.equal(f.h.text(f.find("option-send-stuck-text", tree)), "Still sending — checking the conversation…");
  assert.equal(f.h.text(f.find("option-send-check", tree)), "Check now");
  assert.equal(f.h.text(f.find("option-send-open-conversation", tree)), "Open conversation");
  f.find("option-send-open-conversation", tree).props.onPress();
  assert.equal(opened, 1);
  release();
  await flush();
});

test("a late host success after the window still settles the card", async t => {
  const f = fixture(t);
  const { release } = await f.startNeverSend();
  await f.tick(15_000);
  assert.equal(f.current().liveSendCheck, "timedOut");
  release();
  await flush();
  await flush();
  const after = f.current();
  assert.equal(after.sendState, "sent");
  assert.equal(after.readOnly, true);
  assert.equal(after.answeredText, "1A 2B");
  assert.equal(after.liveSendCheck, undefined);
  await f.tick(30_000);
  assert.equal(f.current().sendState, "sent", "the cleared timer cannot re-arm the warning");
});

test("a late success still settles a card the reader returned to editing", async t => {
  const f = fixture(t);
  const pending = await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  f.press("option-send-back-to-edit");
  assert.equal(f.current().sendState, "idle");
  pending.release();
  await flush();
  await flush();
  const after = f.current();
  assert.equal(after.sendState, "sent", "the late host result is not lost");
  assert.equal(after.answeredText, "1A 2B");
  assert.equal(after.readOnly, true);
});

test("a late success leaves a changed draft alone after Back to editing", async t => {
  const f = fixture(t);
  const pending = await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  f.press("option-send-back-to-edit");
  f.s.choose("a", 0, "B");
  assert.equal(f.s.answerText("a", 10), "1B 2B");
  pending.release();
  await flush();
  await flush();
  const after = f.current();
  assert.equal(after.sendState, "idle", "the old message does not overwrite the new draft");
  assert.equal(after.readOnly, false);
  assert.equal(after.answeredText, null);
  assert.deepEqual(after.choices, { 0: "B", 1: "B" });
  assert.equal(after.lateSendNotice, true, "the old message is marked delivered instead");
});

test("an incomplete tail page is reported as a failed check, not a miss", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [];
  f.state.hasOlder = true;
  f.press("option-send-check");
  await flush();
  await flush();
  const after = f.current();
  assert.equal(after.sendState, "sending");
  assert.equal(after.liveSendCheck, "failed");
  assert.notEqual(after.sendUnconfirmed, true);
  assert.equal(f.find("option-send-again"), undefined, "an incomplete read does not offer Send again");
  assert.equal(f.h.text(f.find("option-send-stuck-text")), "Couldn't check whether this message was sent.");
});

test("a complete empty page is a miss even with no entries", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  assert.equal(f.current().liveSendCheck, "missed");
});

test("with Undo off, Send again releases only its own gate and actually sends", async t => {
  const f = fixture(t, { sendHold: false });
  await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  assert.equal(f.current().liveSendCheck, "missed");
  f.s.setOptionSender(async (agentId, text) => { f.calls.push([agentId, text]); }, false, () => f.handle);
  assert.equal(f.s.resendStuckLiveSend("a", 10), true);
  await flush();
  await flush();
  assert.equal(f.calls.length, 2, "the second attempt reaches the sender");
  assert.deepEqual(f.calls[1], ["a", "1A 2B"]);
  assert.equal(f.current().sendState, "sent");
});

test("with Undo off, the ordinary Send after Back to editing also sends", async t => {
  const f = fixture(t, { sendHold: false });
  await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  f.press("option-send-back-to-edit");
  f.s.setOptionSender(async (agentId, text) => { f.calls.push([agentId, text]); }, false, () => f.handle);
  f.press("option-send");
  await flush();
  await flush();
  assert.equal(f.calls.length, 2, "the ordinary Send is not swallowed by the old gate");
  assert.equal(f.current().sendState, "sent");
});

test("a late success during a new hold with the same answer stops the hold", async t => {
  const f = fixture(t);
  const pending = await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  f.s.setOptionSender(async (agentId, text) => { f.calls.push([agentId, text]); }, false, () => f.handle);
  f.press("option-send-again");
  assert.equal(f.current().sendState, "holding");
  pending.release();
  await flush();
  await flush();
  const after = f.current();
  assert.equal(after.sendState, "sent");
  assert.equal(after.holdUntil, null);
  assert.equal(after.lateSendNotice, true);
  assert.equal(f.s.cancelSendHold("a", 10), false, "the hold timer was taken, so Undo has nothing to cancel");
  await f.tick(5_000);
  await f.tick(200);
  await flush();
  assert.equal(f.calls.length, 1, "the stopped hold never sends a second copy");
  assert.ok(f.find("option-send-late-delivered"), "the card says the earlier message went out");
});

test("a late success during a new hold with a changed answer leaves the hold running", async t => {
  const f = fixture(t);
  const pending = await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  f.press("option-send-back-to-edit");
  f.s.choose("a", 0, "B");
  f.s.setOptionSender(async (agentId, text) => { f.calls.push([agentId, text]); }, false, () => f.handle);
  f.press("option-send");
  assert.equal(f.current().sendState, "holding");
  pending.release();
  await flush();
  await flush();
  let after = f.current();
  assert.equal(after.sendState, "holding", "the new hold is not settled by the old attempt");
  assert.notEqual(after.holdUntil, null);
  assert.equal(after.answeredText, null);
  assert.deepEqual(after.choices, { 0: "B", 1: "B" });
  assert.equal(after.lateSendNotice, true);
  await f.tick(5_000);
  await f.tick(200);
  await flush();
  await flush();
  after = f.current();
  assert.equal(f.calls.length, 2, "only the new hold sends");
  assert.deepEqual(f.calls[1], ["a", "1B 2B"]);
  assert.equal(after.sendState, "sent");
  assert.equal(after.answeredText, "1B 2B");
  assert.deepEqual(after.choices, { 0: "B", 1: "B" });
});

test("a long conversation finds the answer on an older page", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  f.state.pages = [
    { agentId: "a", entries: [entry(NOW + 2_000, "later human message", 10)], hasOlder: true, hasNewer: false, startCursor: { epoch: "e1", seq: 10 } },
    { agentId: "a", entries: [entry(NOW + 1_000, "1A 2B", 9)], hasOlder: true, hasNewer: true, startCursor: { epoch: "e1", seq: 9 } },
  ];
  f.press("option-send-check");
  await flush();
  await flush();
  assert.equal(f.refetches.length, 2);
  assert.equal(f.refetches[1].direction, "before");
  assert.equal(f.current().sendState, "sent");
  assert.equal(f.current().answeredText, "1A 2B");
});

test("a long conversation reaches a page that starts before the send and misses", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  f.state.pages = [
    { agentId: "a", entries: [entry(NOW + 2_000, "later human message", 10)], hasOlder: true, hasNewer: false, startCursor: { epoch: "e1", seq: 10 } },
    { agentId: "a", entries: [entry(NOW - 1_000, "an older row", 8)], hasOlder: true, hasNewer: true, startCursor: { epoch: "e1", seq: 8 } },
  ];
  f.press("option-send-check");
  await flush();
  await flush();
  assert.equal(f.refetches.length, 2);
  assert.equal(f.current().liveSendCheck, "missed", "the second page covers the send window");
});

test("three long pages that never reach the send start are an incomplete check", async t => {
  const f = fixture(t);
  f.state.windowMax = 7;
  f.s.noteTimelineWindow("a", "e1", 7);
  await f.startNeverSend();
  await f.tick(15_000);
  f.state.pages = [
    { agentId: "a", entries: [entry(NOW + 3_000, "row 3", 10)], hasOlder: true, hasNewer: false, startCursor: { epoch: "e1", seq: 10 } },
    { agentId: "a", entries: [entry(NOW + 2_000, "row 2", 9)], hasOlder: true, hasNewer: true, startCursor: { epoch: "e1", seq: 9 } },
    { agentId: "a", entries: [entry(NOW + 1_000, "row 1", 8)], hasOlder: true, hasNewer: true, startCursor: { epoch: "e1", seq: 8 } },
  ];
  f.press("option-send-check");
  await flush();
  await flush();
  assert.equal(f.refetches.length, 3);
  assert.equal(f.current().liveSendCheck, "failed");
  assert.notEqual(f.current().sendUnconfirmed, true);
  assert.equal(f.find("option-send-again"), undefined);
});

test("a failed check still offers Open conversation, Check again and Back to editing", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  f.state.fail = true;
  f.press("option-send-check");
  await flush();
  await flush();
  assert.equal(f.current().liveSendCheck, "failed");
  let opened = 0;
  const tree = f.draw({ openAgent: () => { opened++; } });
  assert.ok(f.find("option-send-check", tree), "Check again");
  assert.ok(f.find("option-send-open-conversation", tree), "Open conversation");
  assert.ok(f.find("option-send-back-to-edit", tree), "Back to editing");
  assert.equal(f.find("option-send-again", tree), undefined, "failed never pushes Send again");
  f.find("option-send-open-conversation", tree).props.onPress();
  assert.equal(opened, 1);
  f.press("option-send-back-to-edit");
  assert.equal(f.current().sendState, "idle");
  assert.equal(f.current().sendUnconfirmed, true, "the old message may have been sent");
  assert.deepEqual(f.current().choices, { 0: "A", 1: "B" });
});

test("a late success clears the unconfirmed warning so only one conclusion shows", async t => {
  const f = fixture(t);
  const pending = await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  f.press("option-send-back-to-edit");
  f.s.choose("a", 0, "B");
  pending.release();
  await flush();
  await flush();
  const after = f.current();
  assert.equal(after.lateSendNotice, true);
  assert.equal(after.sendUnconfirmed, false, "the confirmed notice and the unconfirmed warning are exclusive");
  assert.equal(after.interruptedSend, false);
  const tree = f.draw();
  assert.equal(f.find("option-send-unconfirmed", tree), undefined);
  assert.ok(f.find("option-send-late-delivered", tree));
});

test("sending the late-confirmed text again needs one warning press first", async t => {
  const f = fixture(t, { sendHold: false });
  const pending = await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  f.press("option-send-back-to-edit");
  f.s.choose("a", 0, "B");
  pending.release();
  await flush();
  await flush();
  f.s.choose("a", 0, "A");
  assert.equal(f.s.answerText("a", 10), "1A 2B");
  f.s.setOptionSender(async (agentId, text) => { f.calls.push([agentId, text]); }, false, () => f.handle);
  f.press("option-send");
  await flush();
  assert.equal(f.calls.length, 1, "the first press only warns");
  assert.ok(f.find("option-send-duplicate-again"));
  assert.equal(f.current().sendState, "idle");
  f.press("option-send");
  await flush();
  await flush();
  assert.equal(f.calls.length, 2, "the second press sends the duplicate");
  assert.equal(f.current().sendState, "sent");
});

test("a late timeline echo after the window also settles the card", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  assert.equal(f.current().liveSendCheck, "timedOut");
  f.s.publishUserMessage("a", NOW + 500, "1A 2B");
  const after = f.current();
  assert.equal(after.sendState, "sent");
  assert.equal(after.answeredText, "1A 2B");
  assert.equal(after.readOnly, true);
  assert.equal(after.liveSendCheck, undefined);
});

test("a rejected send clears the live window instead of showing a check row", async t => {
  const f = fixture(t);
  f.choose();
  f.s.setOptionSender(async () => { throw new Error("network down"); }, false, () => f.handle);
  await f.s.sendAnswer("a", 10);
  await flush();
  assert.equal(f.current().sendState, "idle");
  assert.equal(f.current().error, "network down");
  await f.tick(30_000);
  assert.equal(f.current().liveSendCheck, undefined);
  assert.equal(f.find("option-send-stuck"), undefined);
});

test("teardown clears the live check and leaves the restored path", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  assert.equal(f.current().liveSendCheck, "timedOut");
  f.s.abortSendHolds();
  const after = f.current();
  assert.equal(after.sendState, "sending");
  assert.equal(after.sending, false);
  assert.equal(after.restoredSendCheck, true);
  assert.equal(after.liveSendCheck, undefined);
  await f.tick(15_000);
  await flush();
  assert.equal(f.current().sendState, "idle", "the restored check still gets its own window");
  assert.equal(f.current().sendUnconfirmed, true);
});

test("Check now finds the exact answer in one projected tail page", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [{ timestamp: new Date(NOW + 1_000).toISOString(), seqStart: 9, seqEnd: 9, item: { type: "user_message", text: "1A 2B" } }];
  f.press("option-send-check");
  await flush();
  await flush();
  const after = f.current();
  assert.equal(after.sendState, "sent");
  assert.equal(after.answeredText, "1A 2B");
  assert.equal(after.answerAt, NOW + 1_000);
  assert.equal(f.refetches.length, 1, "one check reads one page");
  assert.deepEqual(f.refetches[0], { direction: "tail", projection: "projected", wholeTurns: true });
  assert.equal(f.find("option-send-stuck"), undefined, "the stuck row is gone after settling");
});

test("a complete page without the answer offers Back to editing and keeps every choice", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  let session = f.current();
  assert.equal(session.sendState, "sending", "the card stays locked until the reader chooses");
  assert.equal(session.liveSendCheck, "missed");
  assert.equal(f.calls.length, 1, "a miss never resends");
  const tree = f.draw();
  assert.equal(f.h.text(f.find("option-send-not-confirmed-text", tree)), "The host has not confirmed this message.");
  assert.equal(f.h.text(f.find("option-send-duplicate-warning", tree)),
    "If the first message actually arrived, this sends a second one.");
  assert.equal(f.h.text(f.find("option-send-back-to-edit", tree)), "Back to editing");
  assert.equal(f.h.text(f.find("option-send-again", tree)), "Send again");

  f.press("option-send-back-to-edit");
  session = f.current();
  assert.equal(session.sendState, "idle");
  assert.equal(session.sending, false);
  assert.equal(session.readOnly, false);
  assert.deepEqual(session.choices, { 0: "A", 1: "B" });
  assert.equal(session.sendUnconfirmed, true);
  assert.equal(session.liveSendCheck, undefined);
  assert.ok(f.find("option-send"), "the normal Send control is back");
});

test("Send again is manual, warns first, and uses the ordinary send path", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  assert.equal(f.current().liveSendCheck, "missed");
  assert.equal(f.calls.length, 1, "no automatic resend while the reader decides");
  const tree = f.draw();
  assert.ok(f.find("option-send-duplicate-warning", tree), "the duplicate warning is visible before the press");
  // The first host call never returned; the manual second call is allowed to succeed.
  f.s.setOptionSender(async (agentId, text) => { f.calls.push([agentId, text]); }, false, () => f.handle);
  f.press("option-send-again");
  assert.ok(f.find("option-send-hold"), "the resend goes through the normal undo window");
  await f.tick(4_999);
  assert.equal(f.calls.length, 1, "nothing leaves before the ordinary deadline");
  await f.tick(1);
  await f.tick(100);
  await flush();
  await flush();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[1], ["a", "1A 2B"]);
  assert.equal(f.current().sendState, "sent");
});

test("a failed check keeps the card locked and never claims the message is missing", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  f.state.fail = true;
  f.press("option-send-check");
  await flush();
  await flush();
  let session = f.current();
  assert.equal(session.sendState, "sending");
  assert.equal(session.liveSendCheck, "failed");
  assert.notEqual(session.sendUnconfirmed, true);
  const tree = f.draw();
  assert.equal(f.h.text(f.find("option-send-stuck-text", tree)), "Couldn't check whether this message was sent.");
  assert.equal(f.h.text(f.find("option-send-check", tree)), "Check again");

  f.state.fail = false;
  f.state.entries = [{ timestamp: new Date(NOW + 2_000).toISOString(), seqStart: 9, seqEnd: 9, item: { type: "user_message", text: "1A 2B" } }];
  f.press("option-send-check");
  await flush();
  await flush();
  session = f.current();
  assert.equal(session.sendState, "sent", "a later successful check still settles it");
  assert.equal(session.answeredText, "1A 2B");
});

test("a new assistant reply during a manual check leaves both cards independent", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  let resolvePage;
  f.state.deferred = { promise: new Promise(resolve => { resolvePage = resolve; }) };
  void f.s.checkStuckLiveSend("a", 10);
  await flush();
  assert.equal(f.current().liveSendCheck, "checking");
  f.s.publishAssistantReply("a", { at: 20, text: otherReply });
  assert.equal(f.s.getOptionSessionAt("a", 20).sendState, "idle");
  assert.equal(f.s.getOptionSessionAt("a", 20).readOnly, false);
  resolvePage({ agentId: "a", epoch: "e1", window: { minSeq: 0, maxSeq: 8, nextSeq: 9 }, entries: [], hasOlder: false, hasNewer: false });
  await flush();
  await flush();
  assert.equal(f.current().liveSendCheck, "missed", "the old card finishes its own check");
  assert.equal(f.s.getOptionSessionAt("a", 20).sendState, "idle", "the new card is untouched");
});

test("reload during a stuck live send restores checking and still unlocks after its window", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const drafts = {};
  const first = createToolHarness("web", { locale: "en", agents: { a: { status: "idle" } } });
  const s1 = first.load("client/option-session.ts");
  s1.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  s1.setOptionSender(() => new Promise(() => {}));
  s1.publishAssistantReply("a", { at: 10, text: reply });
  s1.choose("a", 0, "A"); s1.choose("a", 1, "B");
  void s1.sendAnswer("a", 10);
  await flush();
  t.mock.timers.tick(15_000);
  await flush();
  assert.equal(s1.getOptionSessionAt("a", 10).liveSendCheck, "timedOut");
  first.unmount(); first.dispose();

  const second = createToolHarness("web", { locale: "en", agents: { a: { status: "idle" } } });
  t.after(() => { second.unmount(); second.dispose(); });
  const s2 = second.load("client/option-session.ts");
  s2.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  s2.__setRestoredSendTimeoutForTests(200);
  s2.publishAssistantReply("a", { at: 10, text: reply });
  const restored = s2.getOptionSessionAt("a", 10);
  assert.equal(restored.sendState, "sending");
  assert.equal(restored.restoredSendCheck, true);
  await flush();
  t.mock.timers.tick(200);
  await flush();
  const after = s2.getOptionSessionAt("a", 10);
  assert.equal(after.sendState, "idle");
  assert.equal(after.sendUnconfirmed, true);
  assert.deepEqual(after.choices, { 0: "A", 1: "B" });
  assert.equal(s2.startSendHold("a", 10, 60_000), true, "the unlocked card can be sent again");
  s2.cancelSendHold("a", 10);
});

test("an ordinary fast send never shows the stuck row", async t => {
  const f = fixture(t);
  f.choose();
  await f.s.sendAnswer("a", 10);
  await flush();
  assert.equal(f.current().sendState, "sent");
  assert.equal(f.current().liveSendCheck, undefined);
  const tree = f.draw();
  assert.equal(f.find("option-send-stuck", tree), undefined);
  await f.tick(30_000);
  assert.equal(f.current().sendState, "sent");
  assert.equal(f.find("option-send-stuck"), undefined);
});

test("a follow-up send gets the same live check window", async t => {
  const f = fixture(t);
  f.choose();
  await f.s.sendAnswer("a", 10);
  await flush();
  assert.equal(f.current().sendState, "sent");
  assert.equal(f.s.openAnswerFollowup("a", 10, "note"), true);
  f.s.updateAnswerFollowupNote("a", 10, "one more thing");
  assert.equal(f.s.startAnswerFollowupHold("a", 10, "en"), true);
  let release;
  f.s.setOptionSender(() => new Promise(resolve => { release = resolve; }), false, () => f.handle);
  void f.s.sendHeldAnswer("a", 10);
  await flush();
  assert.equal(f.current().sendState, "sending");
  await f.tick(15_000);
  assert.equal(f.current().liveSendCheck, "timedOut");
  release();
  await flush();
  await flush();
  assert.equal(f.current().sendState, "sent");
  assert.equal(f.current().liveSendCheck, undefined);
});

test("a replayed older answer with a restamped time is never this send's confirmation", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  const load = NOW + 60 * 60 * 1000;
  f.state.entries = [
    // Same text, older number; the host import restamped its time to "now".
    entry(load, "1A 2B", 3),
    entry(load, "a later reply", 4),
  ];
  f.press("option-send-check");
  await flush();
  await flush();
  const after = f.current();
  assert.equal(after.sendState, "sending", "an older same-text row cannot confirm this send");
  assert.notEqual(after.answeredText, "1A 2B");
  assert.equal(after.liveSendCheck, "missed", "the page reached the send and held no new echo");
  assert.equal(f.calls.length, 1, "nothing is resent");
});

test("a host clock behind the client still settles on a newer number", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  // The host clock is 60 s behind the client; the new echo is still after the baseline number.
  f.state.entries = [entry(NOW - 60_000, "1A 2B", 9)];
  f.press("option-send-check");
  await flush();
  await flush();
  assert.equal(f.current().sendState, "sent", "a newer number wins over a behind clock");
});

test("a host clock ahead of the client does not promote an older answer", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  // The host clock is 60 s ahead; the older answer is still at an older number.
  f.state.entries = [entry(NOW + 60_000, "1A 2B", 3)];
  f.press("option-send-check");
  await flush();
  await flush();
  assert.equal(f.current().sendState, "sending", "an old number wins over an ahead clock");
  assert.equal(f.current().liveSendCheck, "missed");
});

test("Check now stops at its card-level cap instead of staying in checking", async t => {
  const f = fixture(t);
  const previousCap = f.s.__setLiveCheckTimeoutForTests(500);
  t.after(() => { f.s.__setLiveCheckTimeoutForTests(previousCap); });
  await f.startNeverSend();
  await f.tick(15_000);
  let resolvePage;
  f.state.deferred = { promise: new Promise(resolve => { resolvePage = resolve; }) };
  f.press("option-send-check");
  await flush();
  assert.equal(f.current().liveSendCheck, "checking");
  await f.tick(500);
  assert.equal(f.current().liveSendCheck, "failed", "the card stops waiting on the read");
  assert.equal(f.current().sendState, "sending");
  // A page that returns after the cap cannot change the failed conclusion.
  resolvePage({ agentId: "a", epoch: "e1", window: { minSeq: 0, maxSeq: 8, nextSeq: 9 },
    entries: [entry(NOW + 1_000, "1A 2B", 9)], hasOlder: false, hasNewer: false });
  await flush();
  await flush();
  assert.equal(f.current().liveSendCheck, "failed");
  assert.equal(f.current().sendState, "sending");
});

test("a changed epoch cannot be compared and fails the check", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  f.state.epoch = "e2";
  f.state.entries = [entry(NOW + 1_000, "1A 2B", 9)];
  f.press("option-send-check");
  await flush();
  await flush();
  assert.equal(f.current().liveSendCheck, "failed");
  assert.equal(f.current().sendState, "sending", "a rebuilt timeline never claims the send");
});

test("a send with no recorded number is failed rather than guessed", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const h = createToolHarness("web", { locale: "en", agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: true } });
  const s = h.load("client/option-session.ts");
  const drafts = {};
  s.setAnswerDraftStore({ read: key => drafts[key], write: (key, value) => { drafts[key] = value; }, clear: key => { delete drafts[key]; } });
  const handle = { id: "a", timeline: { refetch: async () => ({ agentId: "a", epoch: "e1", window: { minSeq: 0, maxSeq: 0, nextSeq: 1 }, entries: [], hasOlder: false, hasNewer: false }) } };
  s.setOptionSender(() => new Promise(() => {}), false, () => handle);
  s.publishAssistantReply("a", { at: 10, text: reply });
  s.choose("a", 0, "A"); s.choose("a", 1, "B");
  void s.sendAnswer("a", 10);
  await flush();
  t.mock.timers.tick(15_000);
  await flush();
  assert.equal(s.getOptionSessionAt("a", 10).sendBaselineSeq, undefined, "no feed read means no number");
  await s.checkStuckLiveSend("a", 10);
  await flush();
  assert.equal(s.getOptionSessionAt("a", 10).liveSendCheck, "failed");
  assert.equal(s.getOptionSessionAt("a", 10).sendState, "sending");
  h.unmount(); h.dispose();
});

test("a partial send of the late-confirmed text warns before it sends again", async t => {
  const f = fixture(t, { sendHold: false });
  f.s.choose("a", 0, "A");
  const pending = (() => {
    let release;
    const sender = (agentId, text) => {
      f.calls.push([agentId, text]);
      return new Promise(resolve => { release = resolve; });
    };
    f.s.setOptionSender(sender, false, () => f.handle);
    return { release: () => release?.() };
  })();
  void f.s.sendPartialAnswer("a", 10);
  await flush();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  f.press("option-send-back-to-edit");
  f.s.choose("a", 0, "B");
  pending.release();
  await flush();
  await flush();
  assert.equal(f.current().lastConfirmedText, "1A", "the late result confirmed the partial text");
  assert.equal(f.current().sendState, "idle");
  f.s.choose("a", 0, "A");
  const beforePress = f.calls.length;
  const quiet = f.draw();
  assert.equal(f.find("option-send-duplicate-again", quiet), undefined, "no warning before the press");
  f.press("option-send-answered");
  await flush();
  assert.equal(f.current().duplicateSendWarningFor, "1A");
  assert.equal(f.current().sendState, "idle", "the first press only warns");
  assert.equal(f.calls.length, beforePress, "the first press sends nothing");
  const warned = f.draw();
  const warningLine = f.find("option-send-duplicate-again", warned);
  assert.ok(warningLine, "the partial duplicate warning is drawn on the card");
  assert.equal(f.h.text(warningLine), "This exact answer was just sent. Press Send again to send another copy.");
  assert.equal(f.s.startPartialSendHold("a", 10, 60_000), true, "the second press starts the hold");
  f.s.cancelSendHold("a", 10);
});

test("an echo that takes over a released card clears its unconfirmed notice", async t => {
  const f = fixture(t);
  await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  assert.equal(f.current().liveSendCheck, "missed");
  assert.equal(f.s.releaseStuckLiveSend("a", 10), true);
  assert.equal(f.current().sendUnconfirmed, true);
  f.s.choose("a", 0, "B");
  f.s.publishUserMessage("a", NOW + 1_000, "1A 2B");
  await flush();
  const adopted = f.current();
  assert.equal(adopted.readOnly, true, "the chat message becomes the card's answer");
  assert.equal(adopted.answeredText, "1A 2B");
  assert.equal(adopted.sendUnconfirmed, false, "the takeover clears may-not-have-sent");
  assert.equal(adopted.interruptedSend, false);
  await f.tick(0);
  await flush();
  assert.equal(f.drafts[f.s.answerDraftKey("a", 10)], undefined, "the cleared flags do not come back on reload");
});

test("a late success stays confirmed after a reload", async t => {
  const f = fixture(t);
  const pending = await f.startNeverSend();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  f.press("option-send-back-to-edit");
  f.s.choose("a", 0, "B");
  pending.release();
  await flush();
  await flush();
  await f.tick(0);
  await flush();
  assert.equal(f.current().lateSendNotice, true);
  assert.equal(f.current().sendUnconfirmed, false);

  f.h.unmount(); f.h.dispose();
  const h2 = createToolHarness("web", { locale: "en", agents: { a: { status: "idle" } }, preferences: { showAnswerCard: true, sendHold: true } });
  t.after(() => { h2.unmount(); h2.dispose(); });
  const s2 = h2.load("client/option-session.ts");
  s2.setAnswerDraftStore({ read: key => f.drafts[key], write: (key, value) => { f.drafts[key] = value; }, clear: key => { delete f.drafts[key]; } });
  s2.publishAssistantReply("a", { at: 10, text: reply });
  const after = s2.getOptionSessionAt("a", 10);
  assert.equal(after.sendState, "idle");
  assert.equal(after.lateSendNotice, true, "the confirmed notice survives the reload");
  assert.notEqual(after.sendUnconfirmed, true, "the reload does not go back to may-not-have-sent");
  assert.equal(after.lastConfirmedText, "1A 2B");
});

test("follow-up Send again starts the follow-up hold instead of doing nothing", async t => {
  const f = fixture(t);
  f.choose();
  await f.s.sendAnswer("a", 10);
  await flush();
  assert.equal(f.current().sendState, "sent");
  assert.equal(f.s.openAnswerFollowup("a", 10, "note"), true);
  f.s.updateAnswerFollowupNote("a", 10, "one more thing");
  assert.equal(f.s.startAnswerFollowupHold("a", 10, "en"), true);
  let release;
  f.s.setOptionSender((agentId, text) => {
    f.calls.push([agentId, text]);
    return new Promise(resolve => { release = resolve; });
  }, false, () => f.handle);
  void f.s.sendHeldAnswer("a", 10);
  await flush();
  await f.tick(15_000);
  f.state.entries = [];
  f.press("option-send-check");
  await flush();
  await flush();
  assert.equal(f.current().liveSendCheck, "missed");
  assert.equal(f.s.resendStuckLiveSend("a", 10, undefined, "en"), true, "Send again is no longer a no-op");
  assert.equal(f.current().sendState, "holding");
  assert.ok(f.current().postSend, "the card keeps its sent record");
  await f.tick(5_000);
  await f.tick(200);
  await flush();
  await flush();
  assert.equal(f.calls.length, 3, "the follow-up hold sends the retried follow-up once");
  assert.match(f.calls[2][1], /one more thing/);
  if (release) release();
  await flush();
});

