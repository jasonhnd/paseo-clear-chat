const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The web reply-line prototype is DOM-only and web-only. Matching is exact: a row's
// data-message-id resolves to its reply instant, and only that instant's reading is used.
// A running turn, a failed turn or any reply without its own reading shows nothing.

const rowInfo = (id, kind, messageId = id) => ({ id, messageId, user: kind === "user", reply: kind === "reply" });

const makeFakeReplyDom = () => {
  const doc = {
    defaultView: {
      getComputedStyle: el => ({ display: el.display ?? "", visibility: el.visibility ?? "visible" }),
    },
    createTreeWalker(root, whatToShow) {
      const list = [];
      const matches = node => (whatToShow === 4 ? node.nodeType === 3 : whatToShow === 1 ? node.nodeType === 1 : true);
      const visit = node => {
        for (const child of node.childNodes ?? []) {
          if (matches(child)) list.push(child);
          if (child.nodeType === 1) visit(child);
        }
      };
      visit(root);
      let index = 0;
      return { nextNode: () => list[index++] ?? null };
    },
  };
  const element = (tagName, display, box) => ({
    nodeType: 1,
    tagName,
    display,
    visibility: "visible",
    childNodes: [],
    parentElement: null,
    closest: () => null,
    getBoundingClientRect: () => box,
  });
  const attach = (parent, child) => {
    child.parentElement = parent;
    parent.childNodes.push(child);
    return child;
  };
  const text = (parent, value) => {
    parent.childNodes.push({ nodeType: 3, textContent: value, parentElement: parent });
  };
  const box = (left, right, height = 16) => ({ left, right, width: right - left, height, top: 0, bottom: height });
  return { doc, element, attach, text, box };
};

test("a turn anchors on its last reply row that has a reading", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const rows = [
    rowInfo("r0", "other"),
    rowInfo("r1", "reply", "m1a"),
    rowInfo("r2", "reply", "m1b"),
    rowInfo("r3", "user", "u1"),
    rowInfo("r4", "reply", "m2"),
    rowInfo("r5", "other"),
  ];
  const turns = mod.turnReplyRows(rows);
  assert.equal(turns.length, 2);
  assert.deepEqual(turns[0].map(r => r.id), ["r1", "r2"]);
  assert.deepEqual(turns[1].map(r => r.id), ["r4"]);
  const reading = { at: 1, tokens: 1800, tokensPerSecond: 478 };
  const picked = mod.chooseTurnAnchor(turns[0], row => row.messageId === "m1b" ? reading : null);
  assert.equal(picked.row.id, "r2");
  assert.deepEqual(picked.reading, reading);
  h.unmount(); h.dispose();
});

test("a trailing reply row without a reading (notice or empty) does not hide the reply above it", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const turn = [rowInfo("r1", "reply", "m1"), rowInfo("r2", "reply", "notice-only")];
  const reading = { at: 1, tokens: 1600, tokensPerSecond: 425 };
  const picked = mod.chooseTurnAnchor(turn, row => row.messageId === "m1" ? reading : null);
  assert.equal(picked.row.id, "r1");
  assert.equal(mod.chooseTurnAnchor(turn, () => null), null);
  h.unmount(); h.dispose();
});

test("a running turn with no reading shows nothing and older turns keep their own numbers", () => {
  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  contexts.noteAssistantMessageTimes("agent-a", [
    { messageId: "why-1", at: 1000 },
    { messageId: "why-2", at: 4000 }, // latest reply is still running: no reading yet
  ]);
  contexts.attachTurnTps("agent-a", 1000, { tokens: 1800, tokensPerSecond: 478 });
  assert.deepEqual(contexts.getReplyTps("agent-a", "why-1"), { at: 1000, tokens: 1800, tokensPerSecond: 478 });
  assert.equal(contexts.getReplyTps("agent-a", "why-2"), null);
  h.unmount(); h.dispose();
});

test("a missing reading in the middle (failed turn) never borrows a neighbour's reading", () => {
  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  contexts.noteAssistantMessageTimes("agent-b", [
    { messageId: "m1", at: 1000 },
    { messageId: "m2-failed", at: 2000 },
    { messageId: "m3", at: 3000 },
  ]);
  contexts.attachTurnTps("agent-b", 1000, { tokens: 1800, tokensPerSecond: 478 });
  contexts.attachTurnTps("agent-b", 3000, { tokens: 1600, tokensPerSecond: 425 });
  assert.equal(contexts.getReplyTps("agent-b", "m2-failed"), null);
  assert.equal(contexts.getReplyTps("agent-b", "m1").tokens, 1800);
  assert.equal(contexts.getReplyTps("agent-b", "m3").tokens, 1600);
  h.unmount(); h.dispose();
});

test("a reply whose instant has no reading, or whose message id is unknown, shows nothing", () => {
  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  contexts.noteAssistantMessageTimes("agent-c", [{ messageId: "m1", at: 1000 }]);
  contexts.attachTurnTps("agent-c", 9999, { tokens: 1800, tokensPerSecond: 478 }); // different instant
  assert.equal(contexts.getReplyTps("agent-c", "m1"), null);
  assert.equal(contexts.getReplyTps("agent-c", "never-seen"), null);
  assert.equal(contexts.getReplyTps("agent-c", ""), null);
  h.unmount(); h.dispose();
});

test("row classification recognizes host testids and known assistant message ids", () => {
  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  const mod = h.load("client/web-reply-tps.ts");
  contexts.noteAssistantMessageTimes("agent-a", [{ messageId: "why-2", at: 500 }]);
  const fake = (attrs, inner = {}) => ({
    getAttribute: key => attrs[key] ?? null,
    querySelector: selector => {
      for (const [key, value] of Object.entries(inner)) if (selector === key || selector.includes(key)) return value;
      return null;
    },
  });
  const native = mod.classifyReplyRow(fake({ "data-testid": "assistant-message", "data-message-id": "why-1" }), "row-1");
  assert.equal(native.reply, true);
  assert.equal(native.messageId, "why-1");
  assert.equal(mod.classifyReplyRow(fake({ "data-testid": "user-message" }), "x").user, true);
  const pluginReply = fake({ "data-plugin-row": "true", "data-message-id": "why-2" });
  const classified = mod.classifyReplyRow(pluginReply, "x");
  assert.equal(classified.reply, true);
  assert.equal(classified.messageId, "why-2");
  const pluginTool = fake({ "data-plugin-row": "true", "data-message-id": "tool-9" });
  assert.equal(mod.classifyReplyRow(pluginTool, "x").reply, false);
  const subagentText = fake({ "data-plugin-row": "true", "data-message-id": "subagent-reply-1" });
  assert.equal(mod.classifyReplyRow(subagentText, "x").reply, false);
  h.unmount(); h.dispose();
});

test("a plugin row classified before the bridge learns its id is reclassified when the id arrives", () => {
  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  const mod = h.load("client/web-reply-tps.ts");
  const pluginRow = {
    getAttribute: key => (key === "data-plugin-row" ? "true" : key === "data-message-id" ? "late-1" : null),
    querySelector: () => null,
  };
  // First classification happens before the feed has recorded the message id.
  assert.equal(mod.classifyReplyRow(pluginRow, "row-late").reply, false);
  const signatureBefore = mod.replyRowSignature({ messageId: "late-1", testid: "", pluginRow: "true", knownAgent: null });
  contexts.noteAssistantMessageTimes("agent-late", [{ messageId: "late-1", at: 2000 }]);
  contexts.attachTurnTps("agent-late", 2000, { tokens: 1800, tokensPerSecond: 478 });
  // Once the bridge knows the id, the classifier and the cache signature both change.
  assert.equal(mod.classifyReplyRow(pluginRow, "row-late").reply, true);
  const signatureAfter = mod.replyRowSignature({ messageId: "late-1", testid: "", pluginRow: "true", knownAgent: "agent-late" });
  assert.notEqual(signatureBefore, signatureAfter);
  assert.equal(contexts.getReplyTps("agent-late", "late-1").tokens, 1800);
  h.unmount(); h.dispose();
});

test("the message bridge keeps the same 50/500 caps as the reading table and evicts by instant", () => {
  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  // 60 ids for one agent, inserted newest-first: the oldest instants must be dropped,
  // not the first inserted.
  const entries = [];
  for (let i = 59; i >= 0; i -= 1) entries.push({ messageId: `m-${i}`, at: 10_000 + i });
  contexts.noteAssistantMessageTimes("agent-cap", entries);
  assert.equal(contexts.agentIdForAssistantMessage("m-0"), null);
  assert.equal(contexts.agentIdForAssistantMessage("m-59"), "agent-cap");
  assert.equal(contexts.agentIdForAssistantMessage("m-10"), "agent-cap");
  assert.equal(contexts.agentIdForAssistantMessage("m-9"), null);
  h.unmount(); h.dispose();
});

test("the message bridge keeps at most 500 entries across conversations", () => {
  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  // 11 conversations x 50 = 550: the 50 oldest instants (all of agent-0) are evicted.
  for (let a = 0; a < 11; a += 1) {
    const entries = [];
    for (let i = 0; i < 50; i += 1) entries.push({ messageId: `a${a}-m${i}`, at: a * 1000 + i });
    contexts.noteAssistantMessageTimes(`agent-${a}`, entries);
  }
  assert.equal(contexts.agentIdForAssistantMessage("a0-m49"), null);
  assert.equal(contexts.agentIdForAssistantMessage("a1-m0"), "agent-1");
  assert.equal(contexts.agentIdForAssistantMessage("a10-m49"), "agent-10");
  h.unmount(); h.dispose();
});

test("a host removal of our span schedules a pass, while our own appends are skipped", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  // Host removed our span: added is empty, so it must schedule a pass to put the line back.
  assert.equal(mod.shouldSkipOwnMutation({ targetOwn: false, addedOwn: [] }), false);
  // Our append: added nodes are all ours, skip.
  assert.equal(mod.shouldSkipOwnMutation({ targetOwn: false, addedOwn: [true] }), true);
  // Host append: an added node is not ours, schedule.
  assert.equal(mod.shouldSkipOwnMutation({ targetOwn: false, addedOwn: [false] }), false);
  assert.equal(mod.shouldSkipOwnMutation({ targetOwn: false, addedOwn: [true, false] }), false);
  // Edits inside our own span: skip.
  assert.equal(mod.shouldSkipOwnMutation({ targetOwn: true, addedOwn: [] }), true);
  h.unmount(); h.dispose();
});

test("the line copy reads like the card wording in each language", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const reading = { tokens: 1800, tokensPerSecond: 478 };
  assert.equal(mod.replyTpsLineText(reading, "zh-CN"), "本轮 1,800 token · 约 478 token/秒");
  assert.equal(mod.replyTpsLineText(reading, "ja"), "このターン 1,800 token · 約 478 token/秒");
  assert.equal(mod.replyTpsLineText(reading, "en-US"), "1,800 tokens this turn · ~478 tokens/s");
  h.unmount(); h.dispose();
});

test("native platforms get a no-op cleanup and touch no DOM", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const stop = mod.startWebReplyTps({ locale: "zh-CN" });
  assert.equal(typeof stop, "function");
  assert.doesNotThrow(() => stop());
  h.unmount(); h.dispose();
});

test("listTurnTps returns stored readings oldest first", () => {
  const h = createToolHarness("ios", {});
  const contexts = h.load("client/answer-context.ts");
  contexts.attachTurnTps("agent-x", 2000, { tokens: 1600, tokensPerSecond: 425 });
  contexts.attachTurnTps("agent-x", 1000, { tokens: 1800, tokensPerSecond: 478 });
  const list = contexts.listTurnTps("agent-x");
  assert.deepEqual(list.map(r => r.at), [1000, 2000]);
  assert.equal(list[1].tokens, 1600);
  assert.deepEqual(contexts.listTurnTps("other-agent"), []);
  h.unmount(); h.dispose();
});

test("the in-flow speed line aligns to the reply text, not the row edge", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  // Desktop row 840 wide: the host pads the reply body 18px inside the row.
  assert.deepEqual(
    mod.replyLineFallbackLayout({ rowLeft: 380, rowRight: 1220, rowPaddingLeft: 0, rowPaddingRight: 0, bodyLeft: 398, bodyRight: 1202 }),
    { marginLeft: 18, maxWidth: 804 },
  );
  // No padding at all: the line stays at the row edge and keeps the full body width.
  assert.deepEqual(
    mod.replyLineFallbackLayout({ rowLeft: 0, rowRight: 840, rowPaddingLeft: 0, rowPaddingRight: 0, bodyLeft: 0, bodyRight: 840 }),
    { marginLeft: 0, maxWidth: 840 },
  );
  // Row padding is subtracted from the body offset so it is not counted twice.
  assert.deepEqual(
    mod.replyLineFallbackLayout({ rowLeft: 100, rowRight: 700, rowPaddingLeft: 12, rowPaddingRight: 12, bodyLeft: 118, bodyRight: 688 }),
    { marginLeft: 6, maxWidth: 570 },
  );
  // Narrow 390px screen with its own padding: still aligns to the body edge.
  assert.deepEqual(
    mod.replyLineFallbackLayout({ rowLeft: 0, rowRight: 390, rowPaddingLeft: 12, rowPaddingRight: 12, bodyLeft: 20, bodyRight: 378 }),
    { marginLeft: 8, maxWidth: 358 },
  );
  h.unmount(); h.dispose();
});

test("an unmeasurable reply body falls back to the full-width zero-offset block", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  assert.deepEqual(
    mod.replyLineFallbackLayout({ rowLeft: 380, rowRight: 1220, rowPaddingLeft: 0, rowPaddingRight: 0, bodyLeft: null, bodyRight: null }),
    { marginLeft: 0, maxWidth: null },
  );
  // Collapsed body box (no layout yet) also falls back.
  assert.deepEqual(
    mod.replyLineFallbackLayout({ rowLeft: 0, rowRight: 390, rowPaddingLeft: 0, rowPaddingRight: 0, bodyLeft: 0, bodyRight: 0 }),
    { marginLeft: 0, maxWidth: null },
  );
  // Non-finite measurements do not leak into the style string.
  assert.deepEqual(
    mod.replyLineFallbackLayout({ rowLeft: NaN, rowRight: 1220, rowPaddingLeft: 0, rowPaddingRight: 0, bodyLeft: 398, bodyRight: 1202 }),
    { marginLeft: 0, maxWidth: null },
  );
  h.unmount(); h.dispose();
});

test("the answer feed records assistant message ids against their reply instants", async t => {
  const BASE = Date.parse("2026-12-20T12:00:00.000Z");
  const iso = ms => new Date(BASE + ms).toISOString();
  const entries = [
    { provider: "mock", item: { type: "user_message", text: "Go", messageId: "u1" }, timestamp: iso(100), seqStart: 100, seqEnd: 100, sourceSeqRanges: [{ startSeq: 100, endSeq: 100 }], collapsed: [] },
    { provider: "mock", item: { type: "assistant_message", text: "Hi", messageId: "a1" }, timestamp: iso(500), seqStart: 200, seqEnd: 200, sourceSeqRanges: [{ startSeq: 200, endSeq: 200 }], collapsed: [] },
  ];
  const h = createToolHarness("web", {});
  t.after(() => { h.unmount(); h.dispose(); });
  const feed = h.load("client/answer-feed.ts");
  const contexts = h.load("client/answer-context.ts");
  const handle = {
    async refresh() { return { agent: { id: "a", activeTurn: null } }; },
    timeline: {
      async refetch() {
        return { requestId: "r", agentId: "a", agent: null, direction: "tail", projection: "projected", epoch: "e1", reset: false, staleCursor: false, gap: false, window: { minSeq: 0, maxSeq: 1000, nextSeq: 1001 }, startCursor: null, endCursor: { epoch: "e1", seq: 1000 }, hasOlder: false, hasNewer: false, entries, error: null };
      },
      subscribe() { return Object.assign(() => {}, { ready: Promise.resolve(), async release() {} }); },
    },
  };
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: { agents: { ref: () => handle } }, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;
  for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve));
  // The feed bridged a1 → BASE + 500; only a reading stored at that exact instant resolves.
  assert.equal(contexts.getReplyTps("a", "a1"), null);
  contexts.attachTurnTps("a", BASE + 500, { tokens: 1800, tokensPerSecond: 478 });
  assert.deepEqual(contexts.getReplyTps("a", "a1"), { at: BASE + 500, tokens: 1800, tokensPerSecond: 478 });
  assert.equal(contexts.getReplyTps("a", "a2"), null);
});

test("a footer with a host turn-footer mounts there; a missing one waits then falls back left in the toolbar", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  assert.equal(mod.REPLY_LINE_FOOTER_WAIT_MS, 600);
  const base = { firstSeenAt: 10_000, rootHasFooter: false, rootSeenFooter: false, rootConfirmedAbsent: false, footerGoneAt: null };
  // better-paseo's footer and the host turn-footer are both there: mount after the timing button.
  assert.deepEqual(mod.replyLinePlacement({ ...base, hasFooter: true, hasTurnFooter: true, now: 10_000 }), { placement: "turn-footer", waitMs: null });
  // better-paseo's footer mounts before the host turn-footer: wait for it, draw nothing yet.
  assert.deepEqual(mod.replyLinePlacement({ ...base, hasFooter: true, hasTurnFooter: false, now: 10_000 }), { placement: "wait", waitMs: 600 });
  assert.deepEqual(mod.replyLinePlacement({ ...base, hasFooter: true, hasTurnFooter: false, now: 10_300 }), { placement: "wait", waitMs: 300 });
  // The late turn-footer shows up: mount there instead of the toolbar.
  assert.deepEqual(mod.replyLinePlacement({ ...base, hasFooter: true, hasTurnFooter: true, now: 10_200 }), { placement: "turn-footer", waitMs: null });
  // Still missing after the full stretch: fall back to the toolbar row (drawn left after its content).
  assert.deepEqual(mod.replyLinePlacement({ ...base, hasFooter: true, hasTurnFooter: false, now: 10_600 }), { placement: "toolbar", waitMs: null });
  // No better-paseo footer yet: the in-flow fallback keeps the same wait as before.
  assert.deepEqual(mod.replyLinePlacement({ ...base, hasFooter: false, hasTurnFooter: false, now: 10_000 }), { placement: "wait", waitMs: 600 });
  assert.deepEqual(mod.replyLinePlacement({ ...base, hasFooter: false, hasTurnFooter: false, now: 10_599 }), { placement: "wait", waitMs: 1 });
  assert.deepEqual(mod.replyLinePlacement({ ...base, hasFooter: false, hasTurnFooter: false, now: 10_600 }), { placement: "inline", waitMs: null });
  h.unmount(); h.dispose();
});

test("a footerless root is confirmed after one wait and later rows go in-flow at once", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  // While the root has not shown a footer, a new row waits.
  assert.deepEqual(
    mod.replyLinePlacement({ hasFooter: false, hasTurnFooter: false, now: 20_000, firstSeenAt: 20_000, rootHasFooter: false, rootSeenFooter: false, rootConfirmedAbsent: false, footerGoneAt: null }),
    { placement: "wait", waitMs: 600 },
  );
  // Once confirmed, a row scrolled in later is placed immediately.
  assert.deepEqual(
    mod.replyLinePlacement({ hasFooter: false, hasTurnFooter: false, now: 30_000, firstSeenAt: 30_000, rootHasFooter: false, rootSeenFooter: false, rootConfirmedAbsent: true, footerGoneAt: null }),
    { placement: "inline", waitMs: null },
  );
  h.unmount(); h.dispose();
});

test("footers disappearing mid-page wait one stretch before the in-flow fallback", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const base = { hasFooter: false, hasTurnFooter: false, firstSeenAt: 5_000, rootHasFooter: false, rootSeenFooter: true, rootConfirmedAbsent: false, footerGoneAt: 5_000 };
  // While the root still shows footers elsewhere, a row without one keeps waiting.
  assert.deepEqual(mod.replyLinePlacement({ ...base, rootHasFooter: true, now: 9_000 }), { placement: "wait", waitMs: null });
  // Footers are gone now: wait the same stretch from the first footerless look.
  assert.deepEqual(mod.replyLinePlacement({ ...base, now: 5_300 }), { placement: "wait", waitMs: 300 });
  assert.deepEqual(mod.replyLinePlacement({ ...base, now: 5_600 }), { placement: "inline", waitMs: null });
  // A footer seen again wins over the wait.
  assert.deepEqual(
    mod.replyLinePlacement({ ...base, hasFooter: true, hasTurnFooter: true, now: 5_100 }),
    { placement: "turn-footer", waitMs: null },
  );
  h.unmount(); h.dispose();
});

test("a table reply measures the whole table width, not the first column", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const dom = makeFakeReplyDom();
  const row = dom.element("DIV", "flex", dom.box(380, 1220, 100));
  row.ownerDocument = dom.doc;
  const table = dom.attach(row, dom.element("TABLE", "table", dom.box(398, 1000, 40)));
  const tbody = dom.attach(table, dom.element("TBODY", "table-row-group", dom.box(398, 1000, 40)));
  const tr = dom.attach(tbody, dom.element("TR", "table-row", dom.box(398, 1000, 20)));
  const td = dom.attach(tr, dom.element("TD", "table-cell", dom.box(398, 480, 20)));
  const para = dom.attach(td, dom.element("P", "block", dom.box(398, 480, 20)));
  dom.text(para, "A");
  const line = { contains: () => false };
  assert.deepEqual(mod.replyBodyBox(row, line), { left: 398, right: 1000 });
  assert.equal(mod.replyBodyBoxClimbs("TD", "table-cell"), true);
  assert.equal(mod.replyBodyBoxClimbs("TR", "table-row"), true);
  assert.equal(mod.replyBodyBoxClimbs("TABLE", "table"), false);
  h.unmount(); h.dispose();
});

test("a reply with only images measures the first visible image", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const dom = makeFakeReplyDom();
  const row = dom.element("DIV", "flex", dom.box(380, 1220, 200));
  row.ownerDocument = dom.doc;
  dom.attach(row, dom.element("IMG", "inline-block", dom.box(380, 380, 0)));
  dom.attach(row, dom.element("IMG", "inline-block", dom.box(398, 600, 120)));
  const line = { contains: () => false };
  assert.deepEqual(mod.replyBodyBox(row, line), { left: 398, right: 600 });
  h.unmount(); h.dispose();
});

test("a footer arriving 900ms later removes in-flow lines and flips the root state at once", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  // The line waited the full stretch without a footer, so the root is confirmed footerless.
  assert.deepEqual(
    mod.decideFooterArrival({ addedFooter: true, rootSeenFooter: false, rootConfirmedAbsent: true }),
    { removeInFlow: true, seenFooter: true, confirmedAbsent: false, schedule: true },
  );
  // A root that had seen a footer, lost it, and confirmed footerless flips the same way.
  assert.deepEqual(
    mod.decideFooterArrival({ addedFooter: true, rootSeenFooter: true, rootConfirmedAbsent: true }),
    { removeInFlow: true, seenFooter: true, confirmedAbsent: false, schedule: true },
  );
  h.unmount(); h.dispose();
});

test("a footer nested inside a newly added container is still detected", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const selector = mod.FOOTER_SELECTOR;
  assert.equal(mod.nodeAddsFooter({ nodeType: 1, matches: sel => sel === selector, querySelector: () => null }), true);
  assert.equal(mod.nodeAddsFooter({ nodeType: 1, matches: () => false, querySelector: sel => (sel === selector ? {} : null) }), true);
  h.unmount(); h.dispose();
});

test("unrelated added nodes do not flip the root or touch in-flow lines", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  assert.equal(mod.nodeAddsFooter({ nodeType: 1, matches: () => false, querySelector: () => null }), false);
  assert.equal(mod.nodeAddsFooter({ nodeType: 3, matches: () => true, querySelector: () => ({}) }), false);
  assert.deepEqual(
    mod.decideFooterArrival({ addedFooter: false, rootSeenFooter: false, rootConfirmedAbsent: true }),
    { removeInFlow: false, seenFooter: false, confirmedAbsent: true, schedule: false },
  );
  assert.deepEqual(
    mod.decideFooterArrival({ addedFooter: false, rootSeenFooter: true, rootConfirmedAbsent: false }),
    { removeInFlow: false, seenFooter: true, confirmedAbsent: false, schedule: false },
  );
  h.unmount(); h.dispose();
});

test("enabling the footer plugin while the page is open flips a confirmed-footerless root", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  // The page ran without the plugin, the root was confirmed footerless and the line is in flow.
  const decision = mod.decideFooterArrival({ addedFooter: true, rootSeenFooter: false, rootConfirmedAbsent: true });
  assert.deepEqual(decision, { removeInFlow: true, seenFooter: true, confirmedAbsent: false, schedule: true });
  // The next check lands the line in the host footer instead of keeping it in flow.
  assert.deepEqual(
    mod.replyLinePlacement({
      hasFooter: true,
      hasTurnFooter: true,
      now: 12_000,
      firstSeenAt: 10_000,
      rootHasFooter: true,
      rootSeenFooter: decision.seenFooter,
      rootConfirmedAbsent: decision.confirmedAbsent,
      footerGoneAt: null,
    }),
    { placement: "turn-footer", waitMs: null },
  );
  h.unmount(); h.dispose();
});

const makeTurnFooterDom = () => {
  const order = [];
  const rect = (width, height, left = 0) => ({ left, right: left + width, top: 0, bottom: height, width, height });
  const matches = (element, selector) => {
    const testid = /^\[data-testid="([^"]+)"\]$/.exec(selector);
    if (testid) return element.attrs["data-testid"] === testid[1];
    if (selector === "[data-history-row-id]") return element.attrs["data-history-row-id"] !== undefined;
    return false;
  };
  const walk = (element, out) => {
    for (const child of element.children) {
      out.push(child);
      walk(child, out);
    }
  };
  const make = (tagName, attrs = {}, box = rect(0, 24), text = "") => {
    const element = {
      nodeType: 1,
      tagName,
      attrs: { ...attrs },
      children: [],
      parentElement: null,
      textContent: text,
      getAttribute: name => element.attrs[name] ?? null,
      setAttribute: (name, value) => { element.attrs[name] = value; },
      getBoundingClientRect: () => box,
      contains(other) {
        let node = other;
        while (node) {
          if (node === element) return true;
          node = node.parentElement;
        }
        return false;
      },
      compareDocumentPosition(other) {
        if (other === element) return 0;
        const a = order.indexOf(element), b = order.indexOf(other);
        if (a < 0 || b < 0) return 0;
        return b > a ? 4 : 2;
      },
      querySelectorAll(selector) {
        const out = [];
        walk(element, out);
        return out.filter(child => matches(child, selector));
      },
      querySelector(selector) {
        const out = [];
        walk(element, out);
        return out.find(child => matches(child, selector)) ?? null;
      },
    };
    order.push(element);
    return element;
  };
  const attach = (parent, child) => { child.parentElement = parent; parent.children.push(child); return child; };
  const root = make("div", {}, rect(600, 400));
  return { root, make, attach, rect };
};

test("a reply row pairs with its host turn-footer inside the row or right after it, never across another row", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  // Footer inside the row (older replies).
  const inside = makeTurnFooterDom();
  const rowIn = inside.make("div", { "data-history-row-id": "r1" }, inside.rect(600, 80));
  const footerIn = inside.make("div", { "data-testid": "turn-footer" }, inside.rect(600, 24));
  inside.attach(rowIn, footerIn);
  inside.attach(inside.root, rowIn);
  assert.equal(mod.findTurnFooterForRow(rowIn, inside.root), footerIn);
  // Newest reply: its turn-footer sits after the row, outside it.
  const outside = makeTurnFooterDom();
  const rowOut = outside.make("div", { "data-history-row-id": "r1" }, outside.rect(600, 80));
  const footerOut = outside.make("div", { "data-testid": "turn-footer" }, outside.rect(600, 24));
  outside.attach(outside.root, rowOut);
  outside.attach(outside.root, footerOut);
  assert.equal(mod.findTurnFooterForRow(rowOut, outside.root), footerOut);
  // Another visible row sits between the reply and that footer: never borrow it.
  const blocked = makeTurnFooterDom();
  const rowA = blocked.make("div", { "data-history-row-id": "r1" }, blocked.rect(600, 80));
  const rowB = blocked.make("div", { "data-history-row-id": "r2" }, blocked.rect(600, 60));
  const footerB = blocked.make("div", { "data-testid": "turn-footer" }, blocked.rect(600, 24));
  blocked.attach(blocked.root, rowA);
  blocked.attach(blocked.root, rowB);
  blocked.attach(blocked.root, footerB);
  assert.equal(mod.findTurnFooterForRow(rowA, blocked.root), null);
  // A zero-height (not laid out) row in between does not block the pairing.
  const ghosted = makeTurnFooterDom();
  const rowZ = ghosted.make("div", { "data-history-row-id": "r1" }, ghosted.rect(600, 80));
  const ghost = ghosted.make("div", { "data-history-row-id": "ghost" }, ghosted.rect(600, 0));
  const footerZ = ghosted.make("div", { "data-testid": "turn-footer" }, ghosted.rect(600, 24));
  ghosted.attach(ghosted.root, rowZ);
  ghosted.attach(ghosted.root, ghost);
  ghosted.attach(ghosted.root, footerZ);
  assert.equal(mod.findTurnFooterForRow(rowZ, ghosted.root), footerZ);
  // An unlaid-out footer (height 0) is not used.
  const hidden = makeTurnFooterDom();
  const rowH = hidden.make("div", { "data-history-row-id": "r1" }, hidden.rect(600, 80));
  const footerH = hidden.make("div", { "data-testid": "turn-footer" }, hidden.rect(600, 0));
  hidden.attach(hidden.root, rowH);
  hidden.attach(hidden.root, footerH);
  assert.equal(mod.findTurnFooterForRow(rowH, hidden.root), null);
  h.unmount(); h.dispose();
});

test("the timing anchor stays on the timing Pressable when hover moves the label testid", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const dom = makeTurnFooterDom();
  const footer = dom.make("div", { "data-testid": "turn-footer" }, dom.rect(300, 24));
  const container = dom.make("div", {}, dom.rect(300, 24));
  const pressable = dom.make("div", {}, dom.rect(150, 24));
  const labelFirst = dom.make("div", { "data-testid": "turn-footer-timing-label" }, dom.rect(80, 16), "Worked for 3s");
  const labelSecond = dom.make("div", {}, dom.rect(84, 16), "Ended at 10:31");
  dom.attach(footer, container);
  dom.attach(container, pressable);
  dom.attach(pressable, labelFirst);
  dom.attach(pressable, labelSecond);
  const before = mod.turnFooterAnchor(footer);
  assert.equal(before.footer, footer);
  assert.equal(before.container, container);
  assert.equal(before.pressable, pressable);
  // Hover/click swaps which text carries the testid; both have the same Pressable parent.
  delete labelFirst.attrs["data-testid"];
  labelSecond.attrs["data-testid"] = "turn-footer-timing-label";
  const after = mod.turnFooterAnchor(footer);
  assert.equal(after.container, container);
  assert.equal(after.pressable, pressable);
  // A footer without the timing label has no anchor to mount after.
  delete labelSecond.attrs["data-testid"];
  assert.equal(mod.turnFooterAnchor(footer), null);
  h.unmount(); h.dispose();
});

const makeMeasureRig = () => {
  const rect = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height });
  const doc = {
    createRange() {
      let target = null;
      return {
        selectNodeContents(element) { target = element; },
        getClientRects() { return target && target.glyphRect ? [target.glyphRect] : []; },
      };
    },
  };
  const durationGlyph = rect(454, -215.5, 58.19, 15);
  const durationEl = {
    nodeType: 1,
    textContent: "工作了 3s",
    ownerDocument: doc,
    parentElement: null,
    getBoundingClientRect: () => rect(454, -221, 553.8, 24),
    glyphRect: durationGlyph,
  };
  const endedEl = {
    nodeType: 1,
    textContent: "2:47",
    ownerDocument: doc,
    parentElement: null,
    getBoundingClientRect: () => rect(454, -221, 553.8, 24),
    glyphRect: rect(454, -215.5, 32, 15),
  };
  const pressable = {
    nodeType: 1,
    children: [durationEl, endedEl],
    parentElement: null,
    getBoundingClientRect: () => rect(454, -221, 553.8, 24),
    querySelector: selector => (selector === '[data-testid="turn-footer-timing-label"]'
      ? pressable.children.find(child => child.getAttribute && child.getAttribute("data-testid") === "turn-footer-timing-label") ?? null
      : null),
  };
  durationEl.parentElement = pressable;
  endedEl.parentElement = pressable;
  durationEl.getAttribute = name => (name === "data-testid" ? "turn-footer-timing-label" : name === "aria-hidden" ? "false" : null);
  endedEl.getAttribute = name => (name === "aria-hidden" ? "true" : null);
  let containerBox = rect(398, -221, 804, 24);
  const container = { nodeType: 1, children: [], parentElement: null, getBoundingClientRect: () => containerBox };
  pressable.parentElement = container;
  const footer = { nodeType: 1, getAttribute: () => null };
  const origin = { getBoundingClientRect: () => rect(390, -221, 820, 56) };
  const lineBox = rect(0, 0, 186.2, 16);
  const lineGlyph = rect(0, 1, 186.2, 13);
  const line = {
    nodeType: 1,
    ownerDocument: doc,
    offsetParent: origin,
    getBoundingClientRect: () => lineBox,
    glyphRect: lineGlyph,
  };
  return {
    rect,
    anchor: { footer, container, pressable },
    line,
    durationEl,
    endedEl,
    setEndedWidth: width => { endedEl.glyphRect = rect(454, -215.5, width, 15); },
    setContainerBox: box => { containerBox = box; },
    hover: on => {
      if (on) {
        durationEl.getAttribute = name => (name === "aria-hidden" ? "true" : null);
        endedEl.getAttribute = name => (name === "data-testid" ? "turn-footer-timing-label" : name === "aria-hidden" ? "false" : null);
      } else {
        durationEl.getAttribute = name => (name === "data-testid" ? "turn-footer-timing-label" : name === "aria-hidden" ? "false" : null);
        endedEl.getAttribute = name => (name === "aria-hidden" ? "true" : null);
      }
    },
  };
};

test("the host-footer line sits after the timing glyphs although the timing button fills the row", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const rig = makeMeasureRig();
  // Real host shape: the flex:1 timing button (and its width:100% label box) spans the whole
  // remaining row, while the duration glyphs only reach 512.19 from x 454.
  const geometry = mod.measureTurnFooterGeometry(rig.anchor, rig.line);
  assert.ok(geometry);
  // left = glyph right (512.19) + 8, converted from the offsetParent at x 390: 130.19.
  assert.ok(Math.abs(geometry.leftPx - 130.19) < 0.01, `left ${geometry.leftPx}`);
  // maxWidth runs from that left edge to the container's right edge (1202): 681.
  assert.equal(geometry.maxWidthPx, 681);
  // The 16px line box is centered on the duration glyphs (center -208): top -215.5 - (-221) = 5.5.
  assert.ok(Math.abs(geometry.topPx - 5.5) < 0.01, `top ${geometry.topPx}`);
  // It is nowhere near the row's right edge (what a flex child after the filling button got).
  assert.ok(geometry.leftPx < 200);
  // The style uses absolute positioning and takes no flow space.
  const target = { style: {} };
  mod.applyReplyLineMountStyles(target, "turn-footer", {
    turnFooterLeftPx: geometry.leftPx,
    turnFooterTopPx: geometry.topPx,
    maxWidthPx: geometry.maxWidthPx,
  });
  assert.equal(target.style.position, "absolute");
  assert.equal(target.style.left, "130.19px");
  assert.equal(target.style.top, "5.5px");
  assert.equal(target.style.maxWidth, "681px");
  assert.equal(target.style.pointerEvents, "none");
  assert.equal(target.style.whiteSpace, "nowrap");
  assert.equal(target.style.textOverflow, "ellipsis");
  assert.ok(!target.style.flex && !target.style.minWidth && !target.style.alignSelf && !target.style.transform);
  h.unmount(); h.dispose();
});

test("hover follows a longer ended wording, keeps the duration width for a shorter one, and restores", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const rig = makeMeasureRig();
  const base = mod.measureTurnFooterGeometry(rig.anchor, rig.line);
  // Ended wording with a date is longer than "工作了 3s": the line moves after the wider one.
  rig.setEndedWidth(72);
  rig.hover(true);
  const longer = mod.measureTurnFooterGeometry(rig.anchor, rig.line);
  assert.ok(Math.abs(longer.leftPx - 144) < 0.01, `hover left ${longer.leftPx}`);
  assert.equal(longer.maxWidthPx, 1202 - 534);
  // A shorter ended wording does not pull the line left of the duration wording.
  rig.setEndedWidth(32);
  const shorter = mod.measureTurnFooterGeometry(rig.anchor, rig.line);
  assert.ok(Math.abs(shorter.leftPx - base.leftPx) < 0.01);
  assert.equal(shorter.maxWidthPx, base.maxWidthPx);
  // Leaving hover restores the duration position.
  rig.hover(false);
  const restored = mod.measureTurnFooterGeometry(rig.anchor, rig.line);
  assert.ok(Math.abs(restored.leftPx - base.leftPx) < 0.01);
  assert.equal(restored.maxWidthPx, base.maxWidthPx);
  h.unmount(); h.dispose();
});

test("a resized row caps the line at the remaining width and truncates with an ellipsis", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const rig = makeMeasureRig();
  const wide = mod.measureTurnFooterGeometry(rig.anchor, rig.line);
  assert.equal(wide.maxWidthPx, 681);
  // Narrow the row: left stays after the timing glyphs, the width cap shrinks (1202 -> 600).
  rig.setContainerBox(rig.rect(398, -221, 202, 24));
  const narrow = mod.measureTurnFooterGeometry(rig.anchor, rig.line);
  assert.ok(Math.abs(narrow.leftPx - wide.leftPx) < 0.01);
  assert.equal(narrow.maxWidthPx, Math.floor(600 - 520.19));
  assert.equal(narrow.maxWidthPx, 79);
  const target = { style: {} };
  mod.applyReplyLineMountStyles(target, "turn-footer", {
    turnFooterLeftPx: narrow.leftPx,
    turnFooterTopPx: narrow.topPx,
    maxWidthPx: narrow.maxWidthPx,
  });
  assert.equal(target.style.maxWidth, "79px");
  assert.equal(target.style.display, "block");
  assert.equal(target.style.overflow, "hidden");
  assert.equal(target.style.textOverflow, "ellipsis");
  // Widen again: the cap grows back instead of holding the narrow value.
  rig.setContainerBox(rig.rect(398, -221, 804, 24));
  const restored = mod.measureTurnFooterGeometry(rig.anchor, rig.line);
  assert.equal(restored.maxWidthPx, 681);
  // Less room than the text itself: the cap clamps at 0 rather than going negative.
  rig.setContainerBox(rig.rect(398, -221, 100, 24));
  const tiny = mod.measureTurnFooterGeometry(rig.anchor, rig.line);
  assert.equal(tiny.maxWidthPx, 0);
  h.unmount(); h.dispose();
});

test("unchanged geometry does not rewrite the line styles", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const store = {};
  const writes = [];
  const style = {};
  const keys = ["position", "top", "left", "transform", "zIndex", "maxWidth", "marginLeft", "marginTop", "flex", "minWidth", "alignSelf", "display", "pointerEvents", "fontSize", "lineHeight", "color", "whiteSpace", "overflow", "textOverflow", "userSelect"];
  for (const key of keys) {
    Object.defineProperty(style, key, {
      enumerable: true,
      get: () => store[key] ?? "",
      set: value => { writes.push(key); store[key] = value; },
    });
  }
  const target = { style };
  const values = { turnFooterLeftPx: 130.19, turnFooterTopPx: 5.5, maxWidthPx: 681 };
  mod.applyReplyLineMountStyles(target, "turn-footer", values);
  assert.equal(store.position, "absolute");
  assert.equal(store.left, "130.19px");
  const after = writes.length;
  mod.applyReplyLineMountStyles(target, "turn-footer", values);
  assert.equal(writes.length, after, "identical values must not write style again");
  mod.applyReplyLineMountStyles(target, "turn-footer", { ...values, turnFooterLeftPx: 144 });
  assert.equal(store.left, "144px");
  assert.ok(writes.length > after);
  h.unmount(); h.dispose();
});

test("the toolbar fallback starts right after the existing content, not at the right edge", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  // Desktop footer row 380..1220 with content up to 700: the line starts at 708, left-aligned.
  assert.deepEqual(
    mod.replyLineToolbarLayout({ footerLeft: 380, footerRight: 1220, contentRight: 700 }),
    { offsetLeft: 328, maxWidth: 504 },
  );
  // Content near the right edge leaves too little room: no layout (line hidden as before).
  assert.equal(mod.replyLineToolbarLayout({ footerLeft: 0, footerRight: 358, contentRight: 330 }), null);
  // Narrow leftover is still a left-aligned truncating line.
  assert.deepEqual(
    mod.replyLineToolbarLayout({ footerLeft: 0, footerRight: 200, contentRight: 100 }),
    { offsetLeft: 108, maxWidth: 84 },
  );
  h.unmount(); h.dispose();
});

test("switching between host footer, toolbar and in-flow mounts clears every stale position style", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const target = { style: {} };
  const s = target.style;
  mod.applyReplyLineMountStyles(target, "turn-footer", { turnFooterLeftPx: 130.19, turnFooterTopPx: 5.5, maxWidthPx: 681 });
  assert.equal(s.position, "absolute");
  assert.equal(s.display, "block");
  assert.equal(s.left, "130.19px");
  assert.equal(s.top, "5.5px");
  assert.equal(s.maxWidth, "681px");
  assert.equal(s.pointerEvents, "none");
  assert.equal(s.whiteSpace, "nowrap");
  assert.equal(s.overflow, "hidden");
  assert.equal(s.textOverflow, "ellipsis");
  assert.equal(s.lineHeight, "16px");
  assert.ok(!s.transform && !s.zIndex && !s.flex && !s.minWidth && !s.alignSelf && !s.marginLeft && !s.marginTop);
  // Move to the toolbar fallback: turn-footer offsets are overwritten/cleared.
  mod.applyReplyLineMountStyles(target, "toolbar", { toolbarLeftPx: 328, toolbarTopPx: 4, maxWidthPx: 504 });
  assert.equal(s.position, "absolute");
  assert.equal(s.top, "0");
  assert.equal(s.left, "0");
  assert.equal(s.zIndex, "1");
  assert.equal(s.transform, "translate(328px, 4px)");
  assert.equal(s.maxWidth, "504px");
  assert.ok(!s.flex && !s.minWidth && !s.alignSelf && !s.marginTop && !s.marginLeft);
  // Move to the in-flow fallback: absolute/transform styles are cleared, inline offsets set.
  mod.applyReplyLineMountStyles(target, "inline", { inlineMarginLeftPx: 18, inlineMaxWidthPx: 804 });
  assert.equal(s.position, "static");
  assert.equal(s.marginTop, "2px");
  assert.equal(s.marginLeft, "18px");
  assert.equal(s.maxWidth, "804px");
  assert.ok(!s.transform && !s.top && !s.left && !s.zIndex && !s.flex && !s.minWidth && !s.alignSelf);
  // And back to the host footer: nothing from the toolbar or in-flow mount survives.
  mod.applyReplyLineMountStyles(target, "turn-footer", { turnFooterLeftPx: 144, turnFooterTopPx: 5.5, maxWidthPx: 668 });
  assert.equal(s.position, "absolute");
  assert.equal(s.left, "144px");
  assert.equal(s.top, "5.5px");
  assert.equal(s.maxWidth, "668px");
  assert.ok(!s.transform && !s.zIndex && !s.marginLeft && !s.marginTop && !s.flex && !s.minWidth && !s.alignSelf);
  // A span left in the old right-aligned absolute style loses transform/offsets/width cap.
  const legacy = { style: { position: "absolute", top: "0", left: "0", transform: "translate(900px, 2px)", zIndex: "1", maxWidth: "120px", marginLeft: "8px" } };
  mod.applyReplyLineMountStyles(legacy, "turn-footer", { turnFooterLeftPx: 10, turnFooterTopPx: 2, maxWidthPx: 150 });
  assert.equal(legacy.style.position, "absolute");
  assert.equal(legacy.style.left, "10px");
  assert.equal(legacy.style.top, "2px");
  assert.equal(legacy.style.maxWidth, "150px");
  assert.ok(!legacy.style.transform && !legacy.style.zIndex && !legacy.style.marginLeft);
  h.unmount(); h.dispose();
});

const makeWebRenderRig = () => {
  const state = { hidden: false };
  const rect = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height });
  const zero = () => rect(0, 0, 0, 0);
  const matchesSelector = (element, selector) => {
    const testid = /^\[data-testid="([^"]+)"\]$/.exec(selector);
    if (testid) return element.attrs["data-testid"] === testid[1];
    if (selector === "[data-history-row-id]") return element.attrs["data-history-row-id"] !== undefined;
    if (selector === "[data-web-reply-tps]") return element.attrs["data-web-reply-tps"] !== undefined;
    return false;
  };
  const doc = {};
  const origin = { getBoundingClientRect: () => (state.hidden ? zero() : rect(390, 0, 820, 56)) };
  const make = (tag, attrs, box, glyphRect) => {
    const element = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      attrs: { ...attrs },
      children: [],
      parentElement: null,
      style: {},
      textContent: "",
      ownerDocument: doc,
      offsetParent: null,
      getBoundingClientRect: () => (state.hidden ? zero() : (box ?? zero())),
      getAttribute: name => element.attrs[name] ?? null,
      setAttribute: (name, value) => { element.attrs[name] = String(value); },
      closest(selector) { let node = element; while (node) { if (matchesSelector(node, selector)) return node; node = node.parentElement; } return null; },
      querySelectorAll(selector) { const out = []; const walk = node => { for (const child of node.children) { if (matchesSelector(child, selector)) out.push(child); walk(child); } }; walk(element); return out; },
      querySelector(selector) { return element.querySelectorAll(selector)[0] ?? null; },
      contains(other) { let node = other; while (node) { if (node === element) return true; node = node.parentElement; } return false; },
      compareDocumentPosition: () => 0,
      appendChild(child) { if (child.parentElement) child.parentElement.removeChild(child); child.parentElement = element; element.children.push(child); return child; },
      insertBefore(child, ref) { if (child.parentElement) child.parentElement.removeChild(child); child.parentElement = element; const index = ref ? element.children.indexOf(ref) : -1; if (index >= 0) element.children.splice(index, 0, child); else element.children.push(child); return child; },
      removeChild(child) { const index = element.children.indexOf(child); if (index >= 0) element.children.splice(index, 1); child.parentElement = null; return child; },
      remove() { if (element.parentElement) element.parentElement.removeChild(element); },
      insertAdjacentElement(position, node) { if (!element.parentElement) return null; element.parentElement.insertBefore(node, position === "afterend" ? element.nextElementSibling : element); return node; },
      get nextElementSibling() { if (!element.parentElement) return null; const siblings = element.parentElement.children; return siblings[siblings.indexOf(element) + 1] ?? null; },
    };
    if (glyphRect) element.glyphRect = glyphRect;
    return element;
  };
  const body = make("body", {});
  let root = null;
  doc.body = body;
  doc.documentElement = body;
  doc.defaultView = { addEventListener() {}, removeEventListener() {} };
  doc.addEventListener = () => {};
  doc.removeEventListener = () => {};
  doc.contains = node => { let current = node; while (current) { if (current === body) return true; current = current.parentElement; } return false; };
  doc.createRange = () => {
    let target = null;
    return {
      selectNodeContents(element) { target = element; },
      getClientRects() { return target && target.glyphRect ? [target.glyphRect] : []; },
    };
  };
  doc.createElement = tag => {
    const element = make(tag, {}, rect(0, 0, 186.2, 16), rect(0, 1, 186.2, 13));
    element.offsetParent = origin;
    return element;
  };
  doc.querySelectorAll = selector => {
    if (selector === '[data-testid="agent-chat-scroll"]') return root ? [root] : [];
    const out = [];
    const walk = node => { for (const child of node.children) { if (matchesSelector(child, selector)) out.push(child); walk(child); } };
    walk(body);
    return out;
  };
  doc.querySelector = selector => doc.querySelectorAll(selector)[0] ?? null;
  root = make("div", { "data-testid": "agent-chat-scroll" }, rect(380, 0, 840, 600));
  body.appendChild(root);
  const makeRow = (rowId, messageId, widths) => {
    const row = make("div", { "data-history-row-id": rowId, "data-message-id": messageId, "data-testid": "assistant-message" }, rect(380, 0, 840, 148));
    const toolbar = make("div", { "data-testid": "footer-toolbar" }, rect(398, 20, 804, 24));
    const turnFooter = make("div", { "data-testid": "turn-footer" }, rect(390, 0, 820, 56));
    const container = make("div", {}, rect(398, 0, 804, 24));
    const actions = make("div", {}, rect(398, 0, 48, 24));
    const pressable = make("button", {}, rect(454, 0, 553.8, 24));
    const duration = make("div", { "data-testid": "turn-footer-timing-label", "aria-hidden": "false" }, rect(454, 0, 553.8, 24), rect(454, 5.5, widths.duration, 15));
    const ended = make("div", { "aria-hidden": "true" }, rect(454, 0, 553.8, 24), rect(454, 5.5, widths.ended, 15));
    duration.textContent = "工作了 3s";
    ended.textContent = "2:47";
    pressable.appendChild(duration);
    pressable.appendChild(ended);
    container.appendChild(actions);
    container.appendChild(pressable);
    turnFooter.appendChild(container);
    row.appendChild(toolbar);
    row.appendChild(turnFooter);
    root.appendChild(row);
    return { row, toolbar, turnFooter, container, pressable, duration, ended };
  };
  const addUserRow = rowId => {
    const row = make("div", { "data-history-row-id": rowId, "data-testid": "user-message" }, rect(380, 0, 840, 101));
    root.appendChild(row);
    return row;
  };
  return { state, doc, root, makeRow, addUserRow, rect };
};

test("a hidden chat root keeps its lines in place, and a new reading mounts when it is shown again", async t => {
  const h = createToolHarness("web", {});
  const previous = { document: globalThis.document, MutationObserver: globalThis.MutationObserver, ResizeObserver: globalThis.ResizeObserver };
  const rig = makeWebRenderRig();
  const mutationObservers = [];
  const resizeObservers = [];
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; this.options = null; mutationObservers.push(this); }
    observe(target, options) { this.target = target; this.options = options; }
    disconnect() { this.disconnected = true; }
  }
  class FakeResizeObserver {
    constructor(callback) { this.callback = callback; this.targets = []; resizeObservers.push(this); }
    observe(target) { this.targets.push(target); }
    disconnect() { this.disconnected = true; }
  }
  globalThis.document = rig.doc;
  globalThis.MutationObserver = FakeMutationObserver;
  globalThis.ResizeObserver = FakeResizeObserver;
  let stop = () => {};
  t.after(() => {
    stop();
    h.unmount();
    h.dispose();
    globalThis.document = previous.document;
    globalThis.MutationObserver = previous.MutationObserver;
    globalThis.ResizeObserver = previous.ResizeObserver;
  });
  const contexts = h.load("client/answer-context.ts");
  const mod = h.load("client/web-reply-tps.ts");
  const row1 = rig.makeRow("r1", "m1", { duration: 58.19, ended: 32 });
  rig.addUserRow("r1u");
  const row2 = rig.makeRow("r2", "m2", { duration: 58.19, ended: 32 });
  contexts.noteAssistantMessageTimes("agent-h", [{ messageId: "m1", at: 1000 }, { messageId: "m2", at: 2000 }]);
  contexts.attachTurnTps("agent-h", 1000, { tokens: 1800, tokensPerSecond: 478 });
  const tick = ms => new Promise(resolve => setTimeout(resolve, ms));
  stop = mod.startWebReplyTps({ locale: "zh-CN" });
  await tick(220);
  const rootObserver = mutationObservers.find(observer => observer.target === rig.root);
  const resizeObserver = resizeObservers.find(observer => observer.targets.includes(rig.root));
  assert.ok(rootObserver, "the chat root gets a mutation observer");
  assert.ok(resizeObserver, "the chat root gets a resize observer");
  // Report the visible size once, the way a ResizeObserver does on observe.
  resizeObserver.callback([{ target: rig.root, contentRect: { width: 840, height: 600 } }]);
  await tick(220);
  const lines = () => rig.doc.querySelectorAll('[data-testid="web-reply-tps-line"]');
  assert.equal(lines().length, 1);
  const line1 = lines()[0];
  assert.equal(line1.parentElement, row1.container);
  assert.equal(row1.pressable.nextElementSibling, line1);
  assert.equal(line1.style.position, "absolute");
  assert.equal(line1.style.left, "130.19px");
  assert.equal(line1.style.top, "5.5px");
  assert.equal(line1.style.maxWidth, "681px");
  // Hover/tap flips aria-hidden and moves the timing testid; the observer repositions the
  // line right in its callback, without waiting for the 150ms render throttle.
  row1.duration.attrs["aria-hidden"] = "true";
  delete row1.duration.attrs["data-testid"];
  row1.ended.attrs["aria-hidden"] = "false";
  row1.ended.attrs["data-testid"] = "turn-footer-timing-label";
  row1.ended.glyphRect = rig.rect(454, 5.5, 72, 15);
  rootObserver.callback([
    { type: "attributes", target: row1.duration },
    { type: "attributes", target: row1.ended },
  ]);
  assert.equal(line1.style.left, "144px");
  assert.equal(line1.style.maxWidth, "668px");
  // Back to the duration wording: the line returns to the duration edge.
  row1.duration.attrs["aria-hidden"] = "false";
  row1.duration.attrs["data-testid"] = "turn-footer-timing-label";
  row1.ended.attrs["aria-hidden"] = "true";
  delete row1.ended.attrs["data-testid"];
  rootObserver.callback([{ type: "attributes", target: row1.duration }]);
  assert.equal(line1.style.left, "130.19px");
  // Hide the chat root (background tab): the root's box goes to zero.
  rig.state.hidden = true;
  resizeObserver.callback([{ target: rig.root, contentRect: { width: 0, height: 0 } }]);
  await tick(220);
  assert.equal(lines().length, 1);
  assert.equal(line1.parentElement, row1.container, "a hidden root must not move the line");
  assert.equal(line1.style.position, "absolute");
  assert.equal(line1.style.left, "130.19px");
  // A reading arriving while the root is hidden mounts on the next visible pass, not while hidden.
  contexts.attachTurnTps("agent-h", 2000, { tokens: 1600, tokensPerSecond: 425 });
  await tick(220);
  assert.equal(lines().length, 1);
  // Show the root again: the resize observer schedules a render; the existing line stays
  // after the timing wording and the new reading mounts on its own turn-footer.
  rig.state.hidden = false;
  resizeObserver.callback([{ target: rig.root, contentRect: { width: 840, height: 600 } }]);
  await tick(220);
  assert.equal(lines().length, 2);
  assert.equal(line1.parentElement, row1.container);
  assert.equal(row1.pressable.nextElementSibling, line1);
  assert.equal(line1.style.left, "130.19px");
  const line2 = lines().find(element => element !== line1);
  assert.equal(line2.parentElement, row2.container);
  assert.equal(row2.pressable.nextElementSibling, line2);
  assert.equal(line2.style.position, "absolute");
  assert.equal(line2.style.left, "130.19px");
  assert.equal(line2.style.maxWidth, "681px");
});
