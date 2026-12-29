const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { join, resolve, sep } = require("node:path");
const test = require("node:test");
const { createTsModules } = require("./helpers/ts-modules.cjs");
const { teardown } = require("./helpers/teardown.cjs");

const repositoryRoot = resolve(__dirname, "..");
const tsModules = createTsModules();
const rules = tsModules.load(join(repositoryRoot, "shared/question-notifications.ts"));
const server = tsModules.load(join(repositoryRoot, "server/question-notifications.ts"));
const unanswered = tsModules.load(join(repositoryRoot, "server/unanswered-questions.ts"));
const localDay = tsModules.load(join(repositoryRoot, "shared/local-day.ts"));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 2, 15, 12, 0, 0);

const SINGLE = [
  "**1）Deploy now?**",
  "A. Yes",
  "B. No",
  "",
  "Recommended: B",
].join("\n");

const TWO = [
  "**1）Which plan?**",
  "A. Ship today",
  "B. Wait",
  "",
  "**2）Which day?**",
  "A. Monday",
  "B. Tuesday",
  "",
  "Reply with 1A 2B.",
].join("\n");

let sequence = 0;

function timelineEntry(item, at) {
  sequence += 1;
  return { timestamp: new Date(at).toISOString(), seqStart: sequence, item };
}

function assistantRow(text, at) {
  return timelineEntry({ type: "assistant_message", text }, at);
}

function userRow(text, at) {
  return timelineEntry({ type: "user_message", text }, at);
}

function tail(entries) {
  return {
    entries, hasOlder: false, error: null, gap: false, staleCursor: false, startCursor: null,
    epoch: "epoch-1",
  };
}

function conversation(id, overrides = {}) {
  return {
    agent: {
      id,
      provider: "hermes",
      title: id,
      updatedAt: new Date(START + MINUTE).toISOString(),
      lastUserMessageAt: new Date(START + MINUTE).toISOString(),
      labels: {},
      runtimeInfo: { sessionId: null },
      status: "idle",
      workspaceId: "ws-1",
      ...overrides,
    },
    project: {},
  };
}

function fakePaseo(entries, pages) {
  return {
    agents: {
      async list() {
        return { entries, pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref(id) {
        return {
          timeline: {
            async refetch() {
              const value = pages.get(id);
              return typeof value === "function" ? value() : value ?? tail([]);
            },
          },
        };
      },
    },
  };
}

/** A controllable clock: `now` reads it; the test sets it explicitly. */
function clock(at = START) {
  const state = { at };
  return {
    now: () => state.at,
    set(value) {
      state.at = value;
      return state.at;
    },
    advance(ms) {
      state.at += ms;
      return state.at;
    },
    get value() {
      return state.at;
    },
  };
}

function service(paseo, overrides = {}) {
  const sent = [];
  const logs = [];
  const instance = server.createQuestionNotifications({
    paseo: () => paseo,
    readSettings: async () => ({ enabled: true, language: "en", dismissed: [] }),
    send: async input => {
      sent.push(input);
      return { status: "sent", notificationId: `n${sent.length}` };
    },
    now: () => START,
    startedAt: START,
    log: (message, error) => logs.push([message, error]),
    ...overrides,
  });
  return { instance, sent, logs };
}

/** A state file outside the checkout; the test never touches the real Paseo home. */
function temporaryStateFile(t, name = "question-notifications.json") {
  const directory = fs.mkdtempSync(join(os.tmpdir(), "clear-chat-nudge-"));
  assert.equal(resolve(directory).startsWith(`${repositoryRoot}${sep}`), false,
    "a temporary state directory must live outside the repository");
  teardown(t, directory);
  return join(directory, name);
}

/** A local wall-clock instant, built with the machine's own zone. */
function localAt(dayOffset, hour, minute) {
  return new Date(2026, 2, 15 + dayOffset, hour, minute, 0, 0).getTime();
}

function settings(overrides = {}) {
  return {
    enabled: true,
    language: "en",
    dismissed: [],
    ...overrides,
  };
}

/** The fixture where one reply asked at START+5m and the first notification went out at START+10m. */
function liveQuestion() {
  const entries = [conversation("agent-a", {
    updatedAt: new Date(START + 5 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 5 * MINUTE).toISOString(),
  })];
  const pages = new Map([["agent-a", tail([assistantRow(SINGLE, START + 5 * MINUTE)])]]);
  return fakePaseo(entries, pages);
}

test.beforeEach(() => unanswered.clearUnansweredCache());

test("nudge: 29:59 after the first notification sends nothing, 30:00 sends one", async () => {
  const when = clock(START + 10 * MINUTE);
  const { instance, sent } = service(liveQuestion(), { now: when.now });
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 1, "the first notification");

  when.set(START + 10 * MINUTE + 30 * MINUTE - 1_000);
  assert.equal((await instance.runOnce()).status, "idle");
  assert.equal(sent.length, 1, "29:59 is not yet the reminder");

  when.set(START + 10 * MINUTE + 30 * MINUTE);
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 2, "30:00 is the reminder");
  assert.equal(sent[1].open.params.agentId, "agent-a");
  assert.equal(sent[1].open.params.askedAt, String(START + 5 * MINUTE), "the reminder carries the named card identity");
  assert.notEqual(sent[1].key, sent[0].key, "the reminder key must differ from the first key");
  assert.match(sent[1].key, /^n1:/);
  assert.equal(sent[1].title, "Still waiting for an answer");
  assert.equal(sent[1].body, "“agent-a” · 1 question · waiting 35 min · Deploy now? · A Yes · B No");

  when.advance(MINUTE);
  await instance.runOnce();
  assert.equal(sent.length, 2, "one identity is reminded at level one only once");
});

test("nudge: two waiting conversations merge into one reminder naming the longest wait", async () => {
  const when = clock(START + 10 * MINUTE);
  const entries = [
    conversation("agent-a", {
      updatedAt: new Date(START + 5 * MINUTE).toISOString(),
      lastUserMessageAt: new Date(START + 5 * MINUTE).toISOString(),
    }),
    conversation("agent-b", {
      updatedAt: new Date(START + 8 * MINUTE).toISOString(),
      lastUserMessageAt: new Date(START + 8 * MINUTE).toISOString(),
    }),
  ];
  const pages = new Map([
    ["agent-a", tail([assistantRow(SINGLE, START + 5 * MINUTE)])],
    ["agent-b", tail([assistantRow(TWO, START + 8 * MINUTE)])],
  ]);
  const { instance, sent } = service(fakePaseo(entries, pages), { now: when.now });
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 1);

  when.advance(30 * MINUTE);
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 2, "one reminder covers both conversations");
  assert.equal(sent[1].open.params.agentId, "agent-a", "the tap highlights the longest wait in the queue");
  assert.equal(sent[1].body, "Still 2 conversations waiting · longest 35 min in “agent-a” · Deploy now? · A Yes · B No");

  when.advance(MINUTE);
  await instance.runOnce();
  assert.equal(sent.length, 2, "both identities were covered by the one reminder");
});

test("nudge: the two-hour level is off by default and sends when switched on", async () => {
  const when = clock(START + 10 * MINUTE);
  const off = service(liveQuestion(), { now: when.now });
  await off.instance.runOnce();
  when.advance(30 * MINUTE);
  await off.instance.runOnce();
  assert.equal(off.sent.length, 2, "the thirty-minute reminder");
  when.advance(2 * HOUR);
  await off.instance.runOnce();
  assert.equal(off.sent.length, 2, "the two-hour level is off by default");

  unanswered.clearUnansweredCache();
  const secondWhen = clock(START + 10 * MINUTE);
  const on = service(liveQuestion(), {
    now: secondWhen.now,
    readSettings: async () => settings({ remindAfter2Hours: true }),
  });
  await on.instance.runOnce();
  secondWhen.advance(30 * MINUTE);
  await on.instance.runOnce();
  secondWhen.advance(2 * HOUR);
  assert.equal((await on.instance.runOnce()).status, "sent");
  assert.equal(on.sent.length, 3, "the two-hour level sends when enabled");
  assert.match(on.sent[2].key, /^n2:/);
  assert.match(on.sent[2].title, /2 hours/);
  assert.equal(on.sent[2].body, "“agent-a” · 1 question · waiting 2 h 35 min · Deploy now? · A Yes · B No");
  assert.deepEqual(on.sent[2].open, on.sent[0].open);
  assert.deepEqual(Object.keys(on.sent[2]).sort(), ["body", "key", "open", "title"]);
});

test("nudge: a host error that echoes the reminder body is logged without option text", async () => {
  const when = clock(START + 10 * MINUTE);
  let calls = 0;
  const { instance, logs } = service(liveQuestion(), {
    now: when.now,
    send: async ({ body }) => {
      if (++calls === 1) return { status: "sent", notificationId: "n1" };
      throw new Error(`host rejected ${body}`);
    },
  });
  assert.equal((await instance.runOnce()).status, "sent");
  when.advance(30 * MINUTE);
  assert.equal((await instance.runOnce()).status, "error");
  assert.deepEqual(logs, [["a question reminder could not be sent", undefined]]);
});

test("nudge: an answered question is never reminded", async () => {
  const when = clock(START + 10 * MINUTE);
  const entries = [conversation("agent-a", {
    updatedAt: new Date(START + 5 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 5 * MINUTE).toISOString(),
  })];
  const pages = new Map([["agent-a", tail([assistantRow(SINGLE, START + 5 * MINUTE)])]]);
  const { instance, sent } = service(fakePaseo(entries, pages), { now: when.now });
  await instance.runOnce();
  assert.equal(sent.length, 1);

  const answeredAt = START + 15 * MINUTE;
  entries[0].agent.lastUserMessageAt = new Date(answeredAt).toISOString();
  entries[0].agent.updatedAt = new Date(answeredAt).toISOString();
  pages.set("agent-a", tail([
    assistantRow(SINGLE, START + 5 * MINUTE), userRow("1A", answeredAt),
  ]));
  when.set(START + 41 * MINUTE);
  const result = await instance.runOnce();
  assert.equal(result.waiting, 0);
  assert.equal(sent.length, 1, "no reminder for a question the person already answered");
});

test("nudge: a restart does not repeat a reminder that was already sent", async t => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  const first = service(liveQuestion(), { now: when.now, startedAt: START, stateFile: file });
  await first.instance.runOnce();
  when.advance(30 * MINUTE);
  await first.instance.runOnce();
  assert.equal(first.sent.length, 2);
  await first.instance.flushState();
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(typeof stored.replies[0].notifiedAt, "number");
  assert.equal(typeof stored.replies[0].remindedAt, "number");
  assert.equal(stored.replies[0].remindedAt, when.value);

  // The daemon restarts: the page is replayed and every row carries the load instant.
  const restartAt = when.value + MINUTE;
  const replayEntries = [conversation("agent-a", {
    updatedAt: new Date(START + 5 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 5 * MINUTE).toISOString(),
  })];
  const replayPage = new Map([["agent-a", tail([assistantRow(SINGLE, restartAt)])]]);
  const second = service(fakePaseo(replayEntries, replayPage), {
    now: () => restartAt, startedAt: restartAt, stateFile: file,
  });
  assert.equal((await second.instance.runOnce()).status, "idle");
  assert.equal(second.sent.length, 0, "the persisted reminder is not sent again");
});

test("nudge: an upgraded state file with no reminder clock does not burst", async t => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  const first = service(liveQuestion(), { now: when.now, startedAt: START, stateFile: file });
  await first.instance.runOnce();
  await first.instance.flushState();

  // Rewrite the entry the way the previous release stored it: no reminder fields at all.
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  delete stored.replies[0].notifiedAt;
  delete stored.replies[0].waitingSince;
  delete stored.replies[0].remindedAt;
  delete stored.replies[0].reminded2At;
  fs.writeFileSync(file, JSON.stringify(stored));

  const upgraded = service(liveQuestion(), {
    now: () => START + 45 * MINUTE, startedAt: START, stateFile: file,
  });
  await upgraded.instance.runOnce();
  assert.equal(upgraded.sent.length, 0, "an identity from the old file never reminds");

  // A reply that arrives after the upgrade is a new identity and still gets the ladder.
  const entries = [conversation("agent-a", {
    updatedAt: new Date(START + 50 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 50 * MINUTE).toISOString(),
  })];
  const pages = new Map([["agent-a", tail([
    userRow("q2", START + 50 * MINUTE), assistantRow(SINGLE, START + 51 * MINUTE),
  ])]]);
  const later = service(fakePaseo(entries, pages), {
    now: () => START + 51 * MINUTE, startedAt: START, stateFile: file,
  });
  let laterStopped = false;
  const stopLater = () => {
    if (laterStopped) return;
    laterStopped = true;
    later.instance.stop();
  };
  teardown(t, null, stopLater);
  await later.instance.runOnce();
  assert.equal(later.sent.length, 1, "a new reply is a first notification");
  await later.instance.flushState();
  stopLater();
  const at = START + 51 * MINUTE + 30 * MINUTE;
  const reminder = service(fakePaseo(entries, pages), { now: () => at, startedAt: START, stateFile: file });
  await reminder.instance.runOnce();
  assert.equal(reminder.sent.length, 1, "the new identity gets its reminder");
});

test("nudge: quiet hours, including a segment across midnight, hold reminders and send one after", async () => {
  const install = localAt(0, 21, 0);
  const firstAt = localAt(0, 21, 40);
  const entries = [conversation("agent-a", {
    updatedAt: new Date(localAt(0, 21, 35)).toISOString(),
    lastUserMessageAt: new Date(localAt(0, 21, 35)).toISOString(),
  })];
  const pages = new Map([["agent-a", tail([assistantRow(SINGLE, localAt(0, 21, 36))])]]);
  const when = clock(firstAt);
  const { instance, sent } = service(fakePaseo(entries, pages), {
    now: when.now,
    startedAt: install,
    readSettings: async () => settings({ quietStart: "22:00", quietEnd: "08:00" }),
  });
  await instance.runOnce();
  assert.equal(sent.length, 1);

  for (const at of [localAt(0, 22, 10), localAt(0, 23, 59), localAt(1, 0, 30), localAt(1, 7, 59)]) {
    when.set(at);
    await instance.runOnce();
    assert.equal(sent.length, 1, `quiet at ${new Date(at).toString()}`);
  }
  when.set(localAt(1, 8, 0));
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 2, "one reminder after the quiet period, not one per missed scan");
  assert.match(sent[1].body, /waiting 10 h 25 min/);

  when.set(localAt(1, 8, 1));
  await instance.runOnce();
  assert.equal(sent.length, 2, "the reminder is not repeated after the quiet period");
});

test("nudge: a snoozed workspace is quiet today and comes back after local midnight", async () => {
  const when = clock(START + 10 * MINUTE);
  const day = localDay.localDateKey(when.value);
  let snoozes = [];
  const { instance, sent } = service(liveQuestion(), {
    now: when.now,
    readSettings: async () => settings({ snoozes }),
  });
  await instance.runOnce();
  assert.equal(sent.length, 1, "the first notification is not a reminder and was already sent");
  snoozes = [{ workspaceId: "ws-1", day }];
  when.advance(30 * MINUTE);
  await instance.runOnce();
  assert.equal(sent.length, 1, "no reminder while the workspace is snoozed today");

  when.set(localAt(1, 0, 1));
  await instance.runOnce();
  assert.equal(sent.length, 2, "the snooze expired at local midnight");
});

test("nudge: a snooze today leaves the first notification alone and only holds reminders", async () => {
  const firstAt = localAt(0, 23, 0);
  const entries = [conversation("agent-a", {
    updatedAt: new Date(localAt(0, 22, 55)).toISOString(),
    lastUserMessageAt: new Date(localAt(0, 22, 55)).toISOString(),
  })];
  const pages = new Map([["agent-a", tail([assistantRow(SINGLE, localAt(0, 22, 56))])]]);
  const when = clock(firstAt);
  const { instance, sent } = service(fakePaseo(entries, pages), {
    now: when.now,
    startedAt: localAt(0, 22, 0),
    readSettings: async () => settings({
      snoozes: [{ workspaceId: "ws-1", day: localDay.localDateKey(firstAt) }],
    }),
  });
  await instance.runOnce();
  assert.equal(sent.length, 1, "the first notification is not affected by the snooze");
  when.advance(30 * MINUTE);
  await instance.runOnce();
  assert.equal(sent.length, 1, "no reminder while the workspace is snoozed today");
  when.set(localAt(1, 0, 1));
  await instance.runOnce();
  assert.equal(sent.length, 2, "the waiting question is reminded once the snooze has expired");
});

test("nudge: a reply snooze holds only that reply and leaves its workspace's other row alone", async (t) => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  const entries = [
    conversation("agent-a", {
      updatedAt: new Date(START + 5 * MINUTE).toISOString(),
      lastUserMessageAt: new Date(START + 5 * MINUTE).toISOString(),
    }),
    conversation("agent-b", {
      updatedAt: new Date(START + 8 * MINUTE).toISOString(),
      lastUserMessageAt: new Date(START + 8 * MINUTE).toISOString(),
    }),
  ];
  const pages = new Map([
    ["agent-a", tail([assistantRow(SINGLE, START + 5 * MINUTE)])],
    ["agent-b", tail([assistantRow(SINGLE, START + 8 * MINUTE)])],
  ]);
  let replySnoozes = [];
  const { instance, sent } = service(fakePaseo(entries, pages), {
    now: when.now,
    stateFile: file,
    readSettings: async () => settings({ replySnoozes }),
  });
  await instance.runOnce();
  await instance.flushState();
  assert.equal(sent.length, 1, "one merged first notification");
  const stored = JSON.parse(fs.readFileSync(file, "utf8")).replies
    .find(entry => entry.agentId === "agent-a");
  assert.ok(stored.replyFingerprint);

  replySnoozes = [{
    agentId: "agent-a",
    replyFingerprint: stored.replyFingerprint,
    lastUserMessageAt: stored.lastUserMessageAt,
    day: localDay.localDateKey(START + 40 * MINUTE),
  }];
  when.set(START + 40 * MINUTE);
  await instance.runOnce();
  assert.equal(sent.length, 2, "only the other reply is reminded");
  assert.equal(sent[1].open.params.agentId, "agent-b");
  assert.match(sent[1].body, /agent-b/);
  assert.doesNotMatch(sent[1].body, /agent-a/);

  // The next day the entry stops matching; both due replies can be reminded again.
  when.set(localAt(1, 12, 0));
  await instance.runOnce();
  assert.equal(sent.length, 3, "a snooze expires at local midnight");
  assert.equal(sent[2].open.params.agentId, "agent-a", "the previously snoozed row is the longest wait");
});

test("nudge: a reply snooze survives an ACP replay that restamps every row", async (t) => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  const entries = [conversation("agent-a", {
    updatedAt: new Date(START + 5 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 5 * MINUTE).toISOString(),
  })];
  const pages = new Map([["agent-a", tail([assistantRow(SINGLE, START + 5 * MINUTE)])]]);
  let replySnoozes = [];
  const { instance, sent } = service(fakePaseo(entries, pages), {
    now: when.now,
    startedAt: START,
    stateFile: file,
    readSettings: async () => settings({ replySnoozes }),
  });
  await instance.runOnce();
  await instance.flushState();
  assert.equal(sent.length, 1);
  const stored = JSON.parse(fs.readFileSync(file, "utf8")).replies[0];
  replySnoozes = [{
    agentId: "agent-a",
    replyFingerprint: stored.replyFingerprint,
    lastUserMessageAt: stored.lastUserMessageAt,
    day: localDay.localDateKey(START + 40 * MINUTE),
  }];

  // The host replays the conversation: every page row is stamped with the load instant,
  // which is much later than the reply's original page instant. The directory's last user
  // message is untouched by a replay, so the stable identity still matches.
  pages.set("agent-a", tail([assistantRow(SINGLE, START + 35 * MINUTE)]));
  unanswered.clearUnansweredCache();
  // Prove the fixture really rewrote the page time: the scan row's askedAt moved while the
  // reply-text hash stayed the same.
  const replayedPage = await unanswered.scanUnansweredQuestions({
    paseo: fakePaseo(entries, pages),
    now: () => START + 40 * MINUTE,
    budgetMs: 4_000,
    cache: false,
    freshDirectory: true,
  });
  assert.equal(replayedPage.rows[0]?.askedAt, START + 35 * MINUTE,
    "the replayed page must carry the load instant as askedAt");
  assert.equal(replayedPage.rows[0]?.replyFingerprint, stored.replyFingerprint,
    "the reply text itself did not change");

  when.set(START + 40 * MINUTE);
  await instance.runOnce({ freshDirectory: true });
  assert.equal(sent.length, 1, "the 30-minute reminder stays held after the replay");
  assert.equal(sent.filter(item => /^n1:/.test(item.key)).length, 0);

  // Negative control: the same replayed page without the snooze reminds, proving the scan
  // really saw the restamped row rather than reusing a cached pre-replay answer.
  unanswered.clearUnansweredCache();
  const control = service(fakePaseo(entries, pages), {
    now: () => START + 40 * MINUTE,
    stateFile: file,
    readSettings: async () => settings({}),
  });
  await control.instance.runOnce({ freshDirectory: true });
  assert.equal(control.sent.length, 1, "without the snooze the replay still reminds");
  assert.match(control.sent[0].key, /^n1:/);
});

test("nudge: a new question in the same conversation is still announced", async (t) => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  const entries = [conversation("agent-a", {
    updatedAt: new Date(START + 5 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 5 * MINUTE).toISOString(),
  })];
  const pages = new Map([["agent-a", tail([assistantRow(SINGLE, START + 5 * MINUTE)])]]);
  let replySnoozes = [];
  const { instance, sent } = service(fakePaseo(entries, pages), {
    now: when.now,
    stateFile: file,
    readSettings: async () => settings({ replySnoozes }),
  });
  await instance.runOnce();
  await instance.flushState();
  assert.equal(sent.length, 1, "the first notification is not affected by a reply snooze");
  const stored = JSON.parse(fs.readFileSync(file, "utf8")).replies[0];
  replySnoozes = [{
    agentId: "agent-a",
    replyFingerprint: stored.replyFingerprint,
    lastUserMessageAt: stored.lastUserMessageAt,
    day: localDay.localDateKey(START + 80 * MINUTE),
  }];
  when.set(START + 40 * MINUTE);
  await instance.runOnce();
  assert.equal(sent.length, 1, "the snoozed reply's reminder is held");

  // The person answers, and the agent asks a different question: a different reply text.
  const answeredAt = new Date(START + 44 * MINUTE).toISOString();
  Object.assign(entries[0].agent, { lastUserMessageAt: answeredAt, updatedAt: answeredAt });
  pages.set("agent-a", tail([
    assistantRow(SINGLE, START + 5 * MINUTE),
    userRow("1A", START + 44 * MINUTE),
    assistantRow(TWO, START + 45 * MINUTE),
  ]));
  unanswered.clearUnansweredCache();
  when.set(START + 45 * MINUTE);
  await instance.runOnce({ freshDirectory: true });
  assert.equal(sent.length, 2, "the new question is announced even though the old one is snoozed");

  when.set(START + 80 * MINUTE);
  await instance.runOnce();
  assert.equal(sent.length, 3, "the old reply's snooze does not hold the new question's reminder");
});

test("nudge: a first-build askedAt snooze still holds its same-day reply", async (t) => {
  const file = temporaryStateFile(t);
  const day = localDay.localDateKey(START + 40 * MINUTE);
  const when = clock(START + 10 * MINUTE);
  const replySnoozes = [{ agentId: "agent-a", askedAt: START + 5 * MINUTE, day }];
  const first = service(liveQuestion(), {
    now: when.now, stateFile: file, readSettings: async () => settings({ replySnoozes }),
  });
  await first.instance.runOnce();
  await first.instance.flushState();
  assert.equal(first.sent.length, 1);
  when.set(START + 40 * MINUTE);
  await first.instance.runOnce();
  assert.equal(first.sent.length, 1, "the legacy entry still matches its own page instant");

  // A replay rewrites the page instant; a legacy entry stops matching, which is the
  // accepted boundary for entries written before the stable identity.
  const replayed = new Map([["agent-a", tail([assistantRow(SINGLE, START + 35 * MINUTE)])]]);
  unanswered.clearUnansweredCache();
  const second = service(fakePaseo([conversation("agent-a", {
    updatedAt: new Date(START + 5 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 5 * MINUTE).toISOString(),
  })], replayed), {
    now: () => START + 45 * MINUTE,
    stateFile: file,
    readSettings: async () => settings({ replySnoozes }),
  });
  await second.instance.runOnce({ freshDirectory: true });
  assert.equal(second.sent.length, 1, "the replayed instant no longer matches the legacy entry");
  assert.match(second.sent[0].key, /^n1:/);
});

test("nudge: the settings read keeps workspace snoozes and drops malformed reply snoozes", () => {
  const parsed = server.questionNotificationSettings({
    questionNudgeSnoozes: [
      { workspaceId: "ws-1", day: "2026-12-03" },
      { workspaceId: "", day: "2026-12-03" },
      { workspaceId: "ws-2", day: "today" },
    ],
    questionNudgeReplySnoozes: [
      { agentId: "agent-a", replyFingerprint: "f1", lastUserMessageAt: 1000, day: "2026-12-03" },
      { agentId: "agent-b", askedAt: 2000, day: "2026-12-03" },
      { agentId: "", replyFingerprint: "f2", lastUserMessageAt: null, day: "2026-12-03" },
      { agentId: "agent-c", replyFingerprint: "f3", lastUserMessageAt: null, day: "03-12-2026" },
      { agentId: "agent-d", replyFingerprint: "", askedAt: "2000", day: "2026-12-03" },
    ],
  });
  assert.deepEqual(parsed.snoozes, [{ workspaceId: "ws-1", day: "2026-12-03" }],
    "an older workspace-only list still parses");
  assert.deepEqual(parsed.replySnoozes, [
    { agentId: "agent-a", replyFingerprint: "f1", lastUserMessageAt: 1000, day: "2026-12-03" },
    { agentId: "agent-b", askedAt: 2000, day: "2026-12-03" },
  ], "the stable shape and the first build's shape both survive");
});

test("nudge: the master switch off stops both the first notification and the reminder", async () => {
  const when = clock(START + 10 * MINUTE);
  const { instance, sent } = service(liveQuestion(), {
    now: when.now,
    readSettings: async () => settings({ enabled: false }),
  });
  await instance.runOnce();
  when.advance(45 * MINUTE);
  await instance.runOnce();
  assert.equal(sent.length, 0);
});

test("nudge: an ACP replay that restamps the page does not restart the reminder clock", async t => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  const first = service(liveQuestion(), { now: when.now, startedAt: START, stateFile: file });
  await first.instance.runOnce();
  assert.equal(first.sent.length, 1);
  await first.instance.flushState();

  const restartAt = START + 30 * MINUTE;
  const entries = [conversation("agent-a", {
    updatedAt: new Date(START + 5 * MINUTE).toISOString(),
    lastUserMessageAt: new Date(START + 5 * MINUTE).toISOString(),
  })];
  const replayed = new Map([["agent-a", tail([assistantRow(SINGLE, restartAt)])]]);
  const second = service(fakePaseo(entries, replayed), {
    now: () => restartAt, startedAt: restartAt, stateFile: file,
  });
  let secondStopped = false;
  const stopSecond = () => {
    if (secondStopped) return;
    secondStopped = true;
    second.instance.stop();
  };
  teardown(t, null, stopSecond);
  await second.instance.runOnce();
  assert.equal(second.sent.length, 0, "20 minutes of real waiting is not 30");
  stopSecond();

  // The original notification was sent at START+10m, so the reminder is due at START+40m.
  const due = service(fakePaseo(entries, replayed), {
    now: () => START + 40 * MINUTE, startedAt: restartAt, stateFile: file,
  });
  await due.instance.runOnce();
  assert.equal(due.sent.length, 1, "the reminder follows the plugin's own first-send instant");
  assert.match(due.sent[0].key, /^n1:/);
});

for (const quiet of [false, true]) {
  test(`timed snooze holds a reply across midnight${quiet ? " and respects quiet hours" : ""}`, async t => {
    const file = temporaryStateFile(t);
    const firstAt = localAt(0, 22, 0);
    const until = localAt(1, 1, 0);
    const when = clock(firstAt);
    const userAt = firstAt - 2 * MINUTE;
    const entries = [conversation("agent-a", { lastUserMessageAt: new Date(userAt).toISOString() })];
    const pages = new Map([["agent-a", tail([assistantRow(SINGLE, firstAt - MINUTE)])]]);
    let delays = [];
    const { instance, sent } = service(fakePaseo(entries, pages), {
      now: when.now,
      startedAt: firstAt - HOUR,
      stateFile: file,
      readSettings: async () => server.questionNotificationSettings({
        questionNudgeAfter2Hours: true,
        questionNudgeReplyDelays: delays,
        ...(quiet ? { questionNudgeQuietStart: "22:15", questionNudgeQuietEnd: "02:00" } : {}),
      }),
    });
    await instance.runOnce();
    await instance.flushState();
    assert.equal(sent.length, 1);
    const { agentId, replyFingerprint, lastUserMessageAt } = JSON.parse(fs.readFileSync(file, "utf8")).replies[0];
    assert.ok(replyFingerprint);
    delays = [{ agentId, replyFingerprint, lastUserMessageAt, until }];
    when.set(until - 1);
    await instance.runOnce();
    assert.equal(sent.length, 1, "the same reply is held past midnight, until the absolute cutoff");
    when.set(until);
    await instance.runOnce();
    if (quiet) {
      assert.equal(sent.length, 1, "expiry does not override quiet hours");
      when.set(localAt(1, 2, 0));
      await instance.runOnce();
    }
    assert.equal(sent.length, 2, "one escalation is sent when scans can resume");
    assert.match(sent[1].key, /^n2:/);
    when.advance(MINUTE);
    await instance.runOnce();
    assert.equal(sent.length, 2, "no already-sent or lower reminder is replayed");
  });
}

test("timed snooze leaves a new question's first notification and reminder eligible", async t => {
  const file = temporaryStateFile(t);
  const when = clock(START + 10 * MINUTE);
  const userAt = START + 5 * MINUTE;
  const entries = [conversation("agent-a", { lastUserMessageAt: new Date(userAt).toISOString() })];
  const pages = new Map([["agent-a", tail([assistantRow(SINGLE, userAt)])]]);
  let delays = [];
  const { instance, sent } = service(fakePaseo(entries, pages), {
    now: when.now, stateFile: file,
    readSettings: async () => server.questionNotificationSettings({ questionNudgeReplyDelays: delays }),
  });
  await instance.runOnce();
  await instance.flushState();
  assert.equal(sent.length, 1);
  const { agentId, replyFingerprint, lastUserMessageAt } = JSON.parse(fs.readFileSync(file, "utf8")).replies[0];
  delays = [{ agentId, replyFingerprint, lastUserMessageAt, until: when.value + HOUR }];
  when.advance(30 * MINUTE);
  await instance.runOnce();
  assert.equal(sent.length, 1, "the old reply's due reminder is held");
  const answeredAt = when.value + MINUTE;
  const askedAt = answeredAt + MINUTE;
  Object.assign(entries[0].agent, { lastUserMessageAt: new Date(answeredAt).toISOString(), updatedAt: new Date(askedAt).toISOString() });
  pages.set(agentId, tail([assistantRow(SINGLE, userAt), userRow("1A", answeredAt), assistantRow(TWO, askedAt)]));
  unanswered.clearUnansweredCache();
  when.set(askedAt);
  await instance.runOnce({ freshDirectory: true });
  assert.equal(sent.length, 2, "first notification for the new reply goes out immediately");
  when.advance(30 * MINUTE);
  await instance.runOnce();
  assert.equal(sent.length, 3, "the new reply also gets its own reminder");
});

test("batch reminder bodies name the longest-waiting conversation in every language", () => {
  const oldest = { agentId: "agent-a", title: "Nightly build", projectName: "Shop", questionCount: 1 };
  const newest = { ...oldest, agentId: "agent-b", title: "Release notes" };
  for (const [language, title, body, fallback] of [
    ["en", "Still waiting for an answer", "Still 2 conversations waiting · longest 40 min in “Nightly build”", "a conversation"],
    ["zh-CN", "还在等你回答", "还有 2 个对话在等 · 最久等了 40 分钟的是『Nightly build』", "一个对话"],
    ["ja", "まだ回答を待っています", "まだ 2 件の会話が回答待ちです · 最長 40 分は「Nightly build」", "ある会話"],
  ]) {
    assert.deepEqual(rules.formatQuestionReminder([oldest, newest], language, 1, 40 * MINUTE), {
      title, body, agentId: oldest.agentId,
    });
    assert.equal(rules.formatQuestionReminder([{ ...oldest, title: " " }, newest], language, 1, 40 * MINUTE).body,
      body.replace("Nightly build", fallback));
  }
  assert.equal(rules.formatQuestionReminder([oldest], "en", 1, 40 * MINUTE).body,
    "“Nightly build” · 1 question · waiting 40 min");
});


test("an already delayed reply still gets its first notification and holds its own reminder", async () => {
  const when = clock(START + 10 * MINUTE);
  const paseo = liveQuestion();
  const { rows } = await unanswered.scanUnansweredQuestions({ paseo, now: when.now, cache: false });
  assert.equal(rows.length, 1, "the delay targets the same reply that the notification scan will read");
  const { agentId, replyFingerprint, lastUserMessageAt } = rows[0];
  const until = when.value + HOUR;
  const { instance, sent } = service(paseo, {
    now: when.now,
    readSettings: async () => server.questionNotificationSettings({
      questionNudgeReplyDelays: [{ agentId, replyFingerprint, lastUserMessageAt, until }],
    }),
  });

  assert.equal((await instance.runOnce()).status, "sent", "the exact delayed reply still sends its first alert");
  assert.equal(sent.length, 1);
  assert.match(sent[0].key, /^q:/);
  assert.equal(sent[0].open.params.agentId, agentId);
  when.advance(30 * MINUTE);
  assert.deepEqual(await instance.runOnce(), { status: "idle", waiting: 1, fresh: 0 },
    "the same reply's otherwise due reminder is held by the delay");
  assert.equal(sent.length, 1);
  when.set(until);
  assert.equal((await instance.runOnce()).status, "sent");
  assert.equal(sent.length, 2);
  assert.match(sent[1].key, /^n1:/);
});

for (const end of ["expiry", "cancellation"]) {
  test(`workspace mute holds both due replies after delay ${end}`, async () => {
    const firstAt = localAt(0, 10, 0);
    const when = clock(firstAt);
    const userAt = firstAt - 5 * MINUTE;
    const entries = [conversation("oldest", { lastUserMessageAt: new Date(userAt).toISOString() }),
      conversation("newer", { lastUserMessageAt: new Date(userAt).toISOString() })];
    const paseo = fakePaseo(entries, new Map([
      ["oldest", tail([assistantRow(SINGLE, userAt + MINUTE)])],
      ["newer", tail([assistantRow(TWO, userAt + 2 * MINUTE)])],
    ]));
    const { rows } = await unanswered.scanUnansweredQuestions({ paseo, now: when.now, cache: false });
    assert.equal(rows.length, 2);
    const { agentId, replyFingerprint, lastUserMessageAt } = rows.find(row => row.agentId === "oldest");
    const until = firstAt + HOUR;
    let delays = [{ agentId, replyFingerprint, lastUserMessageAt, until }];
    let workspaceMutes = [{ workspaceId: "ws-1", day: localDay.localDateKey(firstAt) }];
    const { instance, sent } = service(paseo, {
      now: when.now, startedAt: firstAt - HOUR,
      readSettings: async () => server.questionNotificationSettings({
        questionNudgeReplyDelays: delays, questionNudgeSnoozes: workspaceMutes,
      }),
    });

    assert.equal((await instance.runOnce()).status, "sent");
    assert.equal(sent.length, 1);
    assert.match(sent[0].body, /and 1 more\b/);
    when.advance(30 * MINUTE);
    assert.deepEqual(await instance.runOnce(), { status: "idle", waiting: 2, fresh: 0 });
    if (end === "expiry") when.set(until);
    else delays = [];
    assert.deepEqual(await instance.runOnce(), { status: "idle", waiting: 2, fresh: 0 },
      "the workspace mute still holds the delayed reply and its peer");
    assert.equal(sent.length, 1);

    workspaceMutes = [];
    assert.equal((await instance.runOnce()).status, "sent");
    assert.equal(sent.length, 2);
    assert.match(sent[1].key, /^n1:/);
    assert.match(sent[1].body, /^Still 2 conversations waiting/);
  });
}
