const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");
const { createTsModules } = require("./helpers/ts-modules.cjs");

// The answer queue keeps one small record per local day: which rows were skipped and
// which rows were opened. Only a short hash of the row key is stored, so no question
// text, title or conversation id reaches the settings file. The record stops applying at
// the next local midnight, a long record is truncated on read instead of making the whole
// settings document unreadable, and an unreadable or unwritable settings document leaves
// the queue with the behaviour it had before: the marks live in this visit only.

const { localDateKey } = createTsModules().load("shared/local-day.ts");

const NOW = Date.now();
const FIRST = NOW - 600_000;
const SECOND = NOW - 120_000;
const REPLY = "1) Which plan?\nA. Ship\nB. Wait\n\nRecommended: A";
const MARKS = new Set(["Skipped", "Seen"]);
const row = (agentId, title, askedAt) => ({
  agentId, title, askedAt, questionCount: 1, firstQuestionTitle: "Which plan?", replyText: REPLY,
});
const AMBER = row("amber", "Amber conversation", FIRST);
const BLUE = row("blue", "Blue conversation", SECOND);
const turn = () => new Promise(setImmediate);

function pageOf(item, overrides = {}) {
  return {
    agentId: item.agentId, agent: { id: item.agentId, status: "idle", lastUserMessageAt: null },
    entries: [{ timestamp: new Date(item.askedAt).toISOString(), item: { type: "assistant_message", text: REPLY } }],
    ...overrides,
  };
}

/** A settings host that keeps one document, can reject a write and can hold a read. */
function settingsHost(preferences = {}, options = {}) {
  let current = structuredClone({ preferences, legacyMigrated: true, answerDrafts: {} });
  let revision = 0;
  let failWrites = options.failWrites === true;
  const writes = [];
  return {
    writes,
    get values() { return current; },
    failWrites(value) { failWrites = value; },
    async rpc(contract, input) {
      if (contract.name.endsWith(".read")) {
        if (options.hangReads) return new Promise(() => {});
        return { status: "ready", revision: String(revision), values: structuredClone(current) };
      }
      if (failWrites) throw new Error("host rejected the write");
      if (input.revision !== String(revision)) return { status: "conflict", error: "Changed elsewhere" };
      writes.push(structuredClone(input.values));
      current = structuredClone(input.values);
      revision += 1;
      return { status: "saved", revision: String(revision), values: structuredClone(current) };
    },
  };
}

async function open(t, options = {}) {
  const rows = options.rows ?? [AMBER, BLUE];
  const pages = new Map(rows.map(item => [item.agentId, options.pages?.get(item.agentId) ?? pageOf(item)]));
  const agents = {
    ref(ref) {
      const id = ref.id;
      return {
        id,
        timeline: { async refetch() { return pages.get(id) ?? pageOf(AMBER); } },
        current: () => undefined,
        subscribe: () => () => {},
        async send() {},
      };
    },
  };
  const host = options.host ?? settingsHost();
  const h = createToolHarness("ios", {
    locale: options.locale ?? "en",
    width: options.width ?? 1280,
    height: options.height ?? 900,
    presentationHost: { rpc: host.rpc },
    paseo: { agents },
    historyRpc: {
      async unanswered() {
        return {
          rows, unchecked: [], checkedConversations: rows.map(item => item.agentId),
          listedConversations: rows.map(item => item.agentId), directoryPartial: false,
        };
      },
    },
  });
  const Screen = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  const preferences = h.load("client/preferences.ts");
  const props = {
    theme: { colors: {} }, layout: { compact: false, platform: "ios" },
    host: { id: "host" }, params: options.params ?? {}, navigation: {},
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
    for (let i = 0; i < 8; i += 1) { draw(); await turn(); }
    return draw();
  }
  const listRows = () => all("answer-queue-row");
  const rowText = index => h.text(listRows()[index]);
  const rowTitle = index => rowText(index).split("\n").filter(line => line && !MARKS.has(line))[0];
  const rowTitles = () => listRows().map((_, index) => rowTitle(index));
  const pick = index => listRows()[index].props.onPress();
  const marks = index => ({
    skipped: h.nodes(listRows()[index], node => node.props.testID === "answer-queue-row-skipped").length,
    seen: h.nodes(listRows()[index], node => node.props.testID === "answer-queue-seen-dot").length,
    fresh: h.nodes(listRows()[index], node => node.props.testID === "answer-queue-new-dot").length,
  });
  let closed = false;
  const close = () => { if (closed) return; closed = true; h.unmount(); h.dispose(); };
  t.after(close);
  return { h, host, preferences, all, one, press, settle, draw, listRows, rowText, rowTitle, rowTitles, pick, marks, close };
}

test("a skipped row waits at the tail for the rest of the local day", async t => {
  const host = settingsHost();
  const first = await open(t, { host });
  await first.settle();
  assert.deepEqual(first.rowTitles(), [AMBER.title, BLUE.title], "the wait order starts as before");
  first.press("answer-queue-skip");
  await first.settle();
  assert.deepEqual(first.rowTitles(), [BLUE.title, AMBER.title], "the skipped row moves to the tail");
  assert.equal(first.marks(1).skipped, 1, "the tail row says it was skipped");
  assert.equal(first.h.text(first.one("answer-queue-row-skipped")), "Skipped");

  const stored = host.values.preferences.answerQueueTriage;
  assert.equal(stored.day, localDateKey(Date.now()));
  assert.equal(stored.skipped.length, 1);
  assert.match(stored.skipped[0], /^[0-9a-f]{16}$/);

  first.press("answer-queue-refresh");
  await first.settle();
  assert.deepEqual(first.rowTitles(), [BLUE.title, AMBER.title], "a refresh keeps the order");
  first.close();

  const second = await open(t, { host });
  await second.settle();
  assert.deepEqual(second.rowTitles(), [BLUE.title, AMBER.title], "coming back to the queue starts where the day left off");
  assert.equal(second.marks(1).skipped, 1);
});

test("the first frame already carries today's marks instead of reordering after paint", async t => {
  const host = settingsHost();
  const before = await open(t, { host });
  await before.settle();
  before.press("answer-queue-skip");
  await before.settle();
  assert.equal(host.values.preferences.answerQueueTriage.skipped.length, 1, "a mark is stored for the day");
  before.close();

  const q = await open(t, { host });
  // The settings read answers before the queue is drawn; this is the everyday case.
  for (let i = 0; i < 8 && !q.preferences.areEnhancerPreferencesReady(); i += 1) await turn();
  assert.equal(q.preferences.areEnhancerPreferencesReady(), true, "the settings answered before the first frame");
  const first = q.draw();
  assert.equal(q.all("answer-queue-row", first).length, 0, "the first frame has no rows yet; its head is what shows the record");
  assert.ok(q.one("answer-queue-clear-triage", first), "the first frame already knows today's record");
});

test("opening a row without answering marks it seen with a hollow dot", async t => {
  const host = settingsHost();
  const q = await open(t, { host });
  await q.settle();
  assert.equal(q.marks(0).seen, 0, "the automatically shown first card is not a row the person opened");
  q.pick(1);
  await q.settle();
  assert.equal(q.marks(1).seen, 1, "the opened row carries a hollow dot");
  assert.equal(q.marks(1).fresh, 0, "the hollow dot replaces the new-arrival dot");
  assert.equal(q.marks(1).skipped, 0);
  assert.equal(host.values.preferences.answerQueueTriage.seen.length, 1);

  q.press("answer-queue-refresh");
  await q.settle();
  assert.equal(q.marks(1).seen, 1, "a refresh keeps the mark");
  q.close();

  const again = await open(t, { host });
  await again.settle();
  assert.equal(again.marks(1).seen, 1, "the mark survives leaving and coming back");
});

test("the record stops applying at the next local midnight", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: new Date(2026, 0, 4, 23, 59).getTime() });
  const at = new Date(2026, 0, 4, 23, 50).getTime();
  const rows = [row("amber", "Amber conversation", at), row("blue", "Blue conversation", at + 60_000)];
  const host = settingsHost();
  const q = await open(t, { host, rows });
  await q.settle();
  q.press("answer-queue-skip");
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["Blue conversation", "Amber conversation"]);
  assert.equal(host.values.preferences.answerQueueTriage.day, "2026-01-04");

  t.mock.timers.tick(2 * 60_000);
  await q.settle();
  assert.deepEqual(q.rowTitles(), ["Amber conversation", "Blue conversation"], "the new local day starts in wait order");
  assert.equal(q.marks(0).skipped, 0);
  assert.equal(host.values.preferences.answerQueueTriage.day, "2026-01-04", "the old day is never rewritten as the new one");
});

test("a record over the limit is truncated on read and never makes the settings unreadable", async t => {
  const day = localDateKey(Date.now());
  const old = Array.from({ length: 260 }, (_, index) => (index + 1).toString(16).padStart(16, "0"));
  const host = settingsHost({ answerQueueTriage: { day, skipped: old, seen: [] } });
  const q = await open(t, { host, rows: [AMBER] });
  await q.settle();
  assert.equal(q.listRows().length, 1, "the queue still draws its row");
  assert.equal(q.preferences.areEnhancerPreferencesReady(), true, "the settings document still reads");
  assert.equal(q.preferences.getStoredQueueTriage(day).skipped.length, 200, "only the newest 200 are kept");

  q.press("answer-queue-skip");
  await q.settle();
  const stored = host.values.preferences.answerQueueTriage;
  assert.equal(stored.skipped.length, 200, "a write keeps the limit too");
  assert.match(stored.skipped[199], /^[0-9a-f]{16}$/);
  assert.equal(stored.skipped.includes(old[0]), false, "the oldest entries are dropped first");
});

test("a malformed stored record is dropped without making the other settings unreadable", async t => {
  const day = localDateKey(Date.now());
  const shapes = [
    { name: "a bad hash", record: { day, skipped: ["zzzzzzzzzzzzzzzz"], seen: [] } },
    { name: "a wrong type", record: "nope" },
    { name: "a missing day", record: { skipped: [], seen: [] } },
    { name: "a null list", record: { day, skipped: null, seen: [] } },
  ];
  for (const shape of shapes) {
    const host = settingsHost({ accent: "jade", answerQueueTriage: shape.record });
    const q = await open(t, { host, rows: [AMBER] });
    await q.settle();
    assert.equal(q.preferences.areEnhancerPreferencesReady(), true, `${shape.name}: the settings document still reads`);
    assert.equal(q.preferences.getEnhancerPreferences().accent, "jade", `${shape.name}: another setting still reads`);
    assert.deepEqual(q.preferences.getStoredQueueTriage(day), { day, skipped: [], seen: [] },
      `${shape.name}: no mark survives the dropped record`);
    assert.equal(q.listRows().length, 1, `${shape.name}: the queue still draws its row`);
    q.close();
  }
});

test("only a short hash of the row key reaches the settings", async t => {
  const host = settingsHost();
  const q = await open(t, { host });
  await q.settle();
  q.pick(1);
  await q.settle();
  q.pick(0);
  await q.settle();
  q.press("answer-queue-skip");
  await q.settle();

  const stored = host.values.preferences.answerQueueTriage;
  const serialized = JSON.stringify(stored);
  for (const text of [AMBER.title, BLUE.title, "amber", "blue", "Which plan?", "Ship", REPLY]) {
    assert.equal(serialized.includes(text), false, `the record must not carry ${text}`);
  }
  assert.equal(stored.seen.length, 2, "both rows the person opened are remembered");
  assert.equal(stored.skipped.length, 1);
  for (const hash of [...stored.skipped, ...stored.seen]) assert.match(hash, /^[0-9a-f]{16}$/);
});

test("a settings write that fails leaves this visit's order and does not break the queue", async t => {
  const host = settingsHost({}, { failWrites: true });
  const q = await open(t, { host });
  await q.settle();
  q.press("answer-queue-skip");
  await q.settle();
  assert.deepEqual(q.rowTitles(), [BLUE.title, AMBER.title], "the row still moves for this visit");
  assert.equal(q.marks(1).skipped, 1);
  assert.equal(q.h.text(q.one("answer-queue")).includes("Couldn’t load the answer queue."), false,
    "a failed write never turns the list into an error");
  q.close();

  const again = await open(t, { host });
  await again.settle();
  assert.deepEqual(again.rowTitles(), [AMBER.title, BLUE.title], "nothing was remembered");
  assert.equal(again.marks(0).skipped + again.marks(1).skipped, 0);
});

test("an unreadable settings document leaves the queue working for this visit", async t => {
  const host = settingsHost({}, { hangReads: true });
  const q = await open(t, { host });
  await q.settle();
  assert.equal(q.listRows().length, 2, "the rows are drawn before the settings answer");
  q.press("answer-queue-skip");
  await q.settle();
  assert.deepEqual(q.rowTitles(), [BLUE.title, AMBER.title]);
  assert.equal(q.marks(1).skipped, 1);
  assert.equal(q.h.text(q.one("answer-queue")).includes("Couldn’t load the answer queue."), false);
});

test("the clear button forgets today's marks and puts the rows back in wait order", async t => {
  const host = settingsHost();
  const q = await open(t, { host });
  await q.settle();
  q.press("answer-queue-skip");
  await q.settle();
  q.pick(1);
  await q.settle();
  assert.ok(q.one("answer-queue-clear-triage"), "the queue head offers the clear action");

  q.press("answer-queue-clear-triage");
  await q.settle();
  assert.deepEqual(q.rowTitles(), [AMBER.title, BLUE.title], "the wait order is back");
  assert.equal(q.marks(0).skipped, 0);
  assert.equal(q.marks(0).seen, 0);
  assert.equal(q.marks(1).skipped, 0);
  assert.equal(q.marks(1).seen, 0);
  assert.equal(q.one("answer-queue-clear-triage"), undefined, "nothing left to clear means no button");
  const stored = host.values.preferences.answerQueueTriage;
  assert.deepEqual(stored.skipped, []);
  assert.deepEqual(stored.seen, []);
});

test("Go through them again still restarts every skipped row", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const host = settingsHost();
  const q = await open(t, {
    host,
    params: { agentId: "blue" },
    pages: new Map([
      ["amber", pageOf(AMBER, { error: "timeline unavailable" })],
      ["blue", pageOf(BLUE, { error: "timeline unavailable" })],
    ]),
  });
  await q.settle();
  assert.ok(q.one("answer-queue-skip"));
  q.press("answer-queue-skip");
  await q.settle();
  assert.ok(q.one("answer-queue-skip"));
  q.press("answer-queue-skip");
  await q.settle();
  assert.equal(q.h.text(q.one("answer-queue-skipped")), "You skipped 2 questions");
  assert.equal(q.h.text(q.one("answer-queue-restart")), "· Go through them again");
  assert.deepEqual(q.rowTitles(), [BLUE.title, AMBER.title], "both skipped rows stay listed");

  q.press("answer-queue-restart");
  await q.settle();
  assert.equal(q.one("answer-queue-skipped"), undefined, "the skipped summary is gone");
  assert.deepEqual(q.rowTitles(), [BLUE.title, AMBER.title], "the revisited rows keep their skip order and are waiting again");
  assert.equal(q.marks(0).skipped, 0);
  assert.equal(q.marks(1).skipped, 0);
  assert.deepEqual(host.values.preferences.answerQueueTriage.skipped, [], "the restart forgets the day's skips");
});
