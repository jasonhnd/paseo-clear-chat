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

test("the footer wait holds a new line for a late footer and falls in-flow after one stretch", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  assert.equal(mod.REPLY_LINE_FOOTER_WAIT_MS, 600);
  const base = { firstSeenAt: 10_000, rootHasFooter: false, rootSeenFooter: false, rootConfirmedAbsent: false, footerGoneAt: null };
  // No footer yet: wait instead of inserting the in-flow block at once.
  assert.deepEqual(mod.replyLinePlacement({ ...base, hasFooter: false, now: 10_000 }), { placement: "wait", waitMs: 600 });
  // Footer mounts 120ms later: the line goes straight into the footer.
  assert.deepEqual(mod.replyLinePlacement({ ...base, hasFooter: true, now: 10_120 }), { placement: "footer", waitMs: null });
  // Without a footer the wait runs out and the line goes in-flow.
  assert.deepEqual(mod.replyLinePlacement({ ...base, hasFooter: false, now: 10_599 }), { placement: "wait", waitMs: 1 });
  assert.deepEqual(mod.replyLinePlacement({ ...base, hasFooter: false, now: 10_600 }), { placement: "inline", waitMs: null });
  h.unmount(); h.dispose();
});

test("a footerless root is confirmed after one wait and later rows go in-flow at once", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  // While the root has not shown a footer, a new row waits.
  assert.deepEqual(
    mod.replyLinePlacement({ hasFooter: false, now: 20_000, firstSeenAt: 20_000, rootHasFooter: false, rootSeenFooter: false, rootConfirmedAbsent: false, footerGoneAt: null }),
    { placement: "wait", waitMs: 600 },
  );
  // Once confirmed, a row scrolled in later is placed immediately.
  assert.deepEqual(
    mod.replyLinePlacement({ hasFooter: false, now: 30_000, firstSeenAt: 30_000, rootHasFooter: false, rootSeenFooter: false, rootConfirmedAbsent: true, footerGoneAt: null }),
    { placement: "inline", waitMs: null },
  );
  h.unmount(); h.dispose();
});

test("footers disappearing mid-page wait one stretch before the in-flow fallback", () => {
  const h = createToolHarness("ios", {});
  const mod = h.load("client/web-reply-tps.ts");
  const base = { hasFooter: false, firstSeenAt: 5_000, rootHasFooter: false, rootSeenFooter: true, rootConfirmedAbsent: false, footerGoneAt: 5_000 };
  // While the root still shows footers elsewhere, a row without one keeps waiting.
  assert.deepEqual(mod.replyLinePlacement({ ...base, rootHasFooter: true, now: 9_000 }), { placement: "wait", waitMs: null });
  // Footers are gone now: wait the same stretch from the first footerless look.
  assert.deepEqual(mod.replyLinePlacement({ ...base, now: 5_300 }), { placement: "wait", waitMs: 300 });
  assert.deepEqual(mod.replyLinePlacement({ ...base, now: 5_600 }), { placement: "inline", waitMs: null });
  // A footer seen again wins over the wait.
  assert.deepEqual(mod.replyLinePlacement({ ...base, hasFooter: true, now: 5_100 }), { placement: "footer", waitMs: null });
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
  // The next check lands the line in the footer instead of keeping it in flow.
  assert.deepEqual(
    mod.replyLinePlacement({
      hasFooter: true,
      now: 12_000,
      firstSeenAt: 10_000,
      rootHasFooter: true,
      rootSeenFooter: decision.seenFooter,
      rootConfirmedAbsent: decision.confirmedAbsent,
      footerGoneAt: null,
    }),
    { placement: "footer", waitMs: null },
  );
  h.unmount(); h.dispose();
});
