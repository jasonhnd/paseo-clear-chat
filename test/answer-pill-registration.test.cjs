const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

// The host edge: contribute() must find the conversation in front of the user, read its
// timeline, and register one composer pill for it. The app matches a pill to a composer by
// agent id, so a pill registered for another agent never shows.

const questions = "1) First?\nA One\nB Two\n\n2) Second?\nA One\nB Two\n\nReply: A";

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const composerObject = () => ({ context: "agent", prompt: "", attachments: [], agent: { metadata: {} } });

function agentApi(snapshot, calls, listCalls) {
  return {
    ref() {
      return {
        refresh: async () => ({ agent: { activeTurn: null } }),
        timeline: {
          refetch: async input => {
            calls.push(input ?? {});
            return { entries: snapshot.a ?? [], hasOlder: false };
          },
          subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
        },
      };
    },
    list: async () => {
      listCalls.count += 1;
      return { entries: (listCalls.agents ?? []).map(agent => ({ agent })) };
    },
  };
}

function replyEntry(at, text) {
  return { agentId: "a", timestamp: new Date(at).toISOString(), seqStart: 0, item: { type: "assistant_message", text } };
}

function registrationHarness(t, options = {}) {
  const focused = { agentId: "a", composer: composerObject() };
  const calls = [];
  const listCalls = { count: 0, agents: options.agents ?? [{ id: "a", workspaceId: "w1" }] };
  const h = createToolHarness("web", {
    locale: options.locale ?? "zh-CN",
    noComposerPill: options.noComposerPill,
    preferencesReady: options.preferencesReady,
    preferencesError: options.preferencesError,
    presentationHost: options.preferences
      ? { rpc: async () => ({ status: "ready", revision: "0", values: { preferences: options.preferences, legacyMigrated: true } }) }
      : undefined,
    composers: selector => {
      if (!focused.agentId) return [];
      if (!("focused" in selector)) return selector.agentId === focused.agentId ? [focused.composer] : [];
      // `separateObject` models a host whose two selectors do not share a composer handle.
      return [options.separateObject ? composerObject() : focused.composer];
    },
    paseo: { agents: agentApi(options.snapshots ?? {}, calls, listCalls) },
  });
  // The harness stores the paseo stub before `focused.composer` exists for the first call.
  listCalls.agents = options.agents ?? [{ id: "a", workspaceId: "w1" }];
  t.after(() => h.dispose());
  return { h, focused, calls, listCalls };
}

async function settle(times = 4) {
  for (let i = 0; i < times; i += 1) await tick();
}

function captureWarnings() {
  const lines = [];
  const original = console.warn;
  console.warn = (...args) => { lines.push(args.map(value => String(value)).join(" ")); };
  return { lines, restore() { console.warn = original; } };
}

test("contribute() registers the pill for the conversation in front of the user", async t => {
  const recent = Date.now() - (12 * 60 + 30) * 1000;
  const { h } = registrationHarness(t, { snapshots: { a: [replyEntry(recent, questions)] } });
  await settle();
  const live = h.composerPills.filter(record => !record.removed);
  assert.equal(live.length, 1, "one conversation with a card means one pill");
  const { contribution } = live[0];
  assert.equal(contribution.agentId, "a");
  assert.equal(contribution.workspaceId, "w1");
  assert.equal(contribution.id, "clear-chat-answer-card");
  assert.equal(contribution.button.visible, true);
  // Title and label are plugin messages: the host resolves them in the app language.
  assert.equal(h.translations.runtime.resolve(contribution.button.title), "回答卡片 · 已答 0/2 · 等了 12 分钟");
  assert.equal(h.translations.runtime.resolve(contribution.button.label), "0/2·12分");
  assert.equal(contribution.button.behavior.kind, "popover");
  assert.equal(typeof contribution.button.behavior.Content, "function");
});

test("the focused child in a hidden workspace gets its own pill and receives the answer", async t => {
  const recent = Date.now() - 1_000;
  const composer = composerObject();
  const sent = [];
  const h = createToolHarness("web", {
    addWorkspaceRowBadgeItem: () => () => {},
    presentationHost: {
      rpc: async contract => contract.name === "history.unanswered" ? {
        rows: [{ agentId: "child", title: "API review", askedAt: recent, questionCount: 2,
          firstQuestionTitle: "First?", parent: { agentId: "parent", title: "Planning" },
          workspaceId: "parent-workspace", conversationWorkspaceId: "child-workspace" }],
        unchecked: [], directoryPartial: false, unsupported: false, readMs: 0,
      } : { status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } },
    },
    composers: selector => "focused" in selector || selector.agentId === "child" ? [composer] : [],
    paseo: {
      agents: {
        list: async () => ({ entries: [{ agent: { id: "parent", workspaceId: "parent-workspace" } }] }),
        ref: agentId => ({
          send: async text => { sent.push({ agentId, text }); },
          refresh: async () => ({ agent: { status: "idle", activeTurn: null } }),
          timeline: {
            refetch: async () => ({ entries: agentId === "child"
              ? [{ ...replyEntry(recent, questions), agentId }]
              : [], hasOlder: false }),
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
          },
        }),
      },
    },
  });
  t.after(() => h.dispose());
  const badges = h.load("client/unanswered-badges.ts");
  await badges.unansweredBadgesReady();
  await settle();
  const live = h.composerPills.filter(record => !record.removed);
  assert.deepEqual(live.map(({ contribution }) => [contribution.agentId, contribution.workspaceId]),
    [["child", "child-workspace"]]);
  const session = h.load("client/option-session.ts");
  const agentId = live[0].contribution.agentId;
  session.choose(agentId, 0, "A", recent);
  session.choose(agentId, 1, "B", recent);
  assert.equal(session.startSendHold(agentId, recent), true);
  await session.sendHeldAnswer(agentId, recent);
  assert.deepEqual(sent, [{ agentId: "child", text: "1A 2B" }]);
});

test("a detached child's top-level row gives its hidden composer a pill and sends only to the child", async t => {
  const recent = Date.now() - 1_000;
  const composer = composerObject();
  const sent = [];
  const h = createToolHarness("web", {
    addWorkspaceRowBadgeItem: () => () => {},
    presentationHost: {
      rpc: async contract => contract.name === "history.unanswered" ? {
        rows: [{ agentId: "child", title: "API review", askedAt: recent, questionCount: 2,
          firstQuestionTitle: "First?", workspaceId: "child-workspace" }],
        unchecked: [], directoryPartial: false, unsupported: false, readMs: 0,
      } : { status: "ready", revision: "0", values: { preferences: {}, legacyMigrated: true } },
    },
    composers: selector => "focused" in selector || selector.agentId === "child" ? [composer] : [],
    paseo: {
      agents: {
        list: async () => ({ entries: [{ agent: { id: "other", workspaceId: "other-workspace" } }] }),
        ref: agentId => ({
          send: async text => { sent.push({ agentId, text }); },
          refresh: async () => ({ agent: { status: "idle", activeTurn: null } }),
          timeline: {
            refetch: async () => ({ entries: agentId === "child"
              ? [{ ...replyEntry(recent, questions), agentId }]
              : [], hasOlder: false }),
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
          },
        }),
      },
    },
  });
  t.after(() => h.dispose());
  await h.load("client/unanswered-badges.ts").unansweredBadgesReady();
  await settle();
  const live = h.composerPills.filter(record => !record.removed);
  assert.deepEqual(live.map(({ contribution }) => [contribution.agentId, contribution.workspaceId]),
    [["child", "child-workspace"]]);
  const { contribution: { agentId } } = live[0];
  const session = h.load("client/option-session.ts");
  session.choose(agentId, 0, "A", recent);
  session.choose(agentId, 1, "B", recent);
  assert.equal(session.startSendHold(agentId, recent), true);
  await session.sendHeldAnswer(agentId, recent);
  assert.deepEqual(sent, [{ agentId: "child", text: "1A 2B" }]);
});

for (const emptyDirectory of [false, true]) {
  test(`a hidden child gets its pill with counts off and a ${emptyDirectory ? "missing" : "visible"} parent in the directory`, async t => {
    await assertHiddenChildPillWithCountsOff(t, emptyDirectory);
  });
}

async function assertHiddenChildPillWithCountsOff(t, emptyDirectory) {
  const recent = Date.now() - 1_000;
  const composer = composerObject();
  const h = createToolHarness("web", {
    addWorkspaceRowBadgeItem: () => () => {},
    presentationHost: {
      rpc: async contract => contract.name === "history.unanswered" ? {
        rows: [{ agentId: "child", title: "API review", askedAt: recent, questionCount: 2,
          firstQuestionTitle: "First?", parent: { agentId: "parent", title: "Planning" },
          workspaceId: "parent-workspace", conversationWorkspaceId: "child-workspace" }],
        unchecked: [], directoryPartial: false, unsupported: false, readMs: 0,
      } : { status: "ready", revision: "0", values: { preferences: { showUnansweredCounts: false }, legacyMigrated: true } },
    },
    composers: selector => "focused" in selector || selector.agentId === "child" ? [composer] : [],
    paseo: {
      agents: {
      list: async () => ({ entries: emptyDirectory ? [] : [{ agent: { id: "parent", workspaceId: "parent-workspace" } }] }),
        ref: agentId => ({
          refresh: async () => ({ agent: { status: "idle", activeTurn: null } }),
          timeline: {
            refetch: async () => ({ entries: agentId === "child"
              ? [{ ...replyEntry(recent, questions), agentId }]
              : [], hasOlder: false }),
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
          },
        }),
      },
    },
  });
  t.after(() => h.dispose());
  const badges = h.load("client/unanswered-badges.ts");
  await badges.unansweredBadgesReady();
  await settle(12);
  assert.deepEqual(badges.activeUnansweredBadgeSnapshot().rows.map(row => row.agentId), ["child"],
    "the paused store was asked for one fresh answer");
  const live = h.composerPills.filter(record => !record.removed);
  assert.deepEqual(live.map(({ contribution }) => [contribution.agentId, contribution.workspaceId]),
    [["child", "child-workspace"]]);
}

test("an unmatched composer does not repeat child discovery on each directory retry", async t => {
  const composer = composerObject();
  const unmatched = { entries: [{ agent: { id: "other", workspaceId: "other-workspace" } }] };
  const unanswered = [];
  let focusPoll;
  let now = Date.now();
  const set = globalThis.setTimeout;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
    if (delay === 750) {
      focusPoll = callback;
      return { unref() {} };
    }
    return set(callback, delay, ...args);
  });
  const h = createToolHarness("web", {
    addWorkspaceRowBadgeItem: () => () => {},
    presentationHost: {
      rpc: async (contract, input) => {
        if (contract.name === "history.unanswered") {
          unanswered.push(input);
          return { rows: [], unchecked: [], directoryPartial: false, unsupported: false, readMs: 0 };
        }
        return { status: "ready", revision: "0", values: {
          preferences: { showUnansweredCounts: false }, legacyMigrated: true,
        } };
      },
    },
    composers: selector => "focused" in selector ? [composer] : [],
    paseo: { agents: { list: async () => unmatched } },
  });
  t.after(() => h.dispose());
  await settle(8);
  const first = unanswered.length;
  for (let i = 0; i < 2; i += 1) {
    now += 3_001;
    focusPoll();
    await settle();
  }
  assert.equal(unanswered.length, first, "retrying the normal directory adds no unanswered scan");
  assert.equal(first, 1, "a paused store performs exactly one scan for discovery");
  assert.deepEqual(h.composerPills, []);

  now += 60_000;
  focusPoll();
  await settle();
  assert.equal(unanswered.length, 2, "the same composer gets a slow retry");
});

test("every language registers the same localized label", async t => {
  const expected = {
    en: ["Answer card · 0/2 answered · waiting 12 min", "0/2 · 12m"],
    "zh-CN": ["回答卡片 · 已答 0/2 · 等了 12 分钟", "0/2·12分"],
    ja: ["回答カード · 回答済み 0/2 · 12 分経過", "0/2·12分"],
  };
  const recent = Date.now() - (12 * 60 + 30) * 1000;
  for (const [locale, copy] of Object.entries(expected)) {
    const { h } = registrationHarness(t, { locale, snapshots: { a: [replyEntry(recent, questions)] } });
    await settle();
    const live = h.composerPills.filter(record => !record.removed);
    assert.equal(live.length, 1, locale);
    const { button } = live[0].contribution;
    assert.equal(h.translations.runtime.resolve(button.title), copy[0], locale);
    assert.equal(h.translations.runtime.resolve(button.label), copy[1], locale);
    h.dispose();
  }
});

test("the pill label fits the host button and the title keeps the full name", () => {
  // The host draws a plugin button at most 160 px wide with a single line of label and no
  // icon here; about 12 ASCII columns fit. Count full-width characters as two columns.
  const expected = {
    en: ["Answer 12/12", "Answer card · 12/12 answered"],
    "zh-CN": ["回答 12/12", "回答卡片 · 已答 12/12"],
    ja: ["回答 12/12", "回答カード · 回答済み 12/12"],
  };
  const columns = value => [...value].reduce((sum, character) =>
    sum + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(character) ? 2 : 1), 0);
  for (const [locale, [labelText, titleText]] of Object.entries(expected)) {
    const h = createToolHarness("web", { locale });
    const { messages } = h.load("client/messages.ts");
    const label = h.translations.runtime.resolve(messages.message("answerCard.pillLabel", { chosen: 12, total: 12 }));
    const title = h.translations.runtime.resolve(messages.message("answerCard.pillTitle", { chosen: 12, total: 12 }));
    assert.equal(label, labelText, `${locale}: short label on the button`);
    assert.equal(title, titleText, `${locale}: full name for the tooltip and screen readers`);
    assert.ok(columns(label) <= 12, `${locale}: ${JSON.stringify(label)} is ${columns(label)} columns wide; at most 12 fit`);
    h.dispose();
  }
});

test("the waited pill label still fits the host button", () => {
  const columns = value => [...value].reduce((sum, character) =>
    sum + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(character) ? 2 : 1), 0);
  const cases = [
    ["en", "pillLabelWaitMinutes", { minutes: 12 }, "12/12 · 12m"],
    ["zh-CN", "pillLabelWaitMinutes", { minutes: 12 }, "12/12·12分"],
    ["ja", "pillLabelWaitMinutes", { minutes: 12 }, "12/12·12分"],
    ["zh-CN", "pillLabelWaitHours", { hours: 12 }, "12/12·12小时"],
    ["zh-CN", "pillLabelWaitDays", { days: 12 }, "12/12·12天"],
    ["zh-CN", "pillLabelWaitUnderMinute", {}, "12/12·<1分"],
  ];
  for (const [locale, key, params, expected] of cases) {
    const h = createToolHarness("web", { locale });
    const { messages } = h.load("client/messages.ts");
    const label = h.translations.runtime.resolve(messages.message(`answerCard.${key}`, { chosen: 12, total: 12, ...params }));
    assert.equal(label, expected, locale);
    assert.ok(columns(label) <= 12, `${locale}: ${JSON.stringify(label)} is ${columns(label)} columns wide; at most 12 fit`);
    h.dispose();
  }
});

test("the feed reads the newest page only when the pin asks for it", async t => {
  const { calls } = registrationHarness(t, { snapshots: { a: [replyEntry(Date.parse("2026-01-01T10:00:00Z"), questions)] } });
  await settle();
  assert.ok(calls.length > 0, "precondition: the feed must have read the timeline");
  assert.deepEqual(calls.map(call => call.direction), ["tail"], "the pin needs the newest reply, not every older page");
});

test("a host without the composer-pill API keeps the rest of the plugin working", async t => {
  const warnings = captureWarnings();
  const { h } = registrationHarness(t, { noComposerPill: true, snapshots: { a: [replyEntry(Date.parse("2026-01-01T10:00:00Z"), questions)] } });
  await settle();
  warnings.restore();
  assert.equal(h.settingsScreens.size, 1, "the settings screen still registers");
  assert.equal(warnings.lines.filter(line => line.includes("no composer pill API")).length, 1, "the reason is said once");
});

test("a composer that matches no listed agent is reported once and backed off", async t => {
  const warnings = captureWarnings();
  const { h, listCalls } = registrationHarness(t, {
    separateObject: true,
    snapshots: { a: [replyEntry(Date.parse("2026-01-01T10:00:00Z"), questions)] },
  });
  await settle(8);
  warnings.restore();
  assert.equal(h.composerPills.length, 0, "a composer that matches no agent shows no pill");
  assert.equal(listCalls.count, 1, "the list is not read on every tick");
  assert.equal(warnings.lines.filter(line => line.includes("cannot match")).length, 1);
});

test("an empty agent list is reported once and backed off", async t => {
  const warnings = captureWarnings();
  const { h, listCalls } = registrationHarness(t, { agents: [], snapshots: { a: [replyEntry(Date.parse("2026-01-01T10:00:00Z"), questions)] } });
  await settle(8);
  warnings.restore();
  assert.equal(h.composerPills.length, 0);
  assert.equal(listCalls.count, 1, "the list is not read on every tick");
  assert.equal(warnings.lines.filter(line => line.includes("no agents")).length, 1);
});

test("a conversation with no card registers no pill and reads no pill body", async t => {
  const { h, focused } = registrationHarness(t, { snapshots: { a: [] } });
  await settle();
  assert.equal(h.composerPills.filter(record => !record.removed).length, 0);
  focused.agentId = null;
  await settle();
  assert.equal(h.composerPills.length, 0);
});

test("a settings read that has not finished yet waits without asking the host", async t => {
  const { h, listCalls } = registrationHarness(t, {
    preferencesReady: false,
    snapshots: { a: [replyEntry(Date.parse("2026-01-01T10:00:00Z"), questions)] },
  });
  await settle(8);
  assert.equal(h.composerPills.length, 0, "the stored switch is unknown, so the pin waits");
  assert.equal(listCalls.count, 0, "nothing is read before the switch is known");
});

test("a failed settings read keeps the default and says so once", async t => {
  const warnings = captureWarnings();
  const { h } = registrationHarness(t, {
    preferencesReady: false,
    preferencesError: "settings read failed",
    snapshots: { a: [replyEntry(Date.parse("2026-01-01T10:00:00Z"), questions)] },
  });
  await settle(8);
  warnings.restore();
  const live = h.composerPills.filter(record => !record.removed);
  assert.equal(live.length, 1, "the default is on, so the pin still appears");
  assert.equal(warnings.lines.filter(line => line.includes("default")).length, 1, "the reason is said once");
});

test("the switched-off card does not read the agent list at all", async t => {
  const { h, listCalls } = registrationHarness(t, {
    preferences: { showAnswerCard: false },
    snapshots: { a: [replyEntry(Date.parse("2026-01-01T10:00:00Z"), questions)] },
  });
  await settle(8);
  assert.equal(h.composerPills.length, 0, "the switch is off");
  assert.equal(listCalls.count, 0, "a switched-off pin asks the host for nothing");
});
