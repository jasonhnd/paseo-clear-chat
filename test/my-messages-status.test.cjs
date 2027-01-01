const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const now = new Date(2026, 2, 15, 12).getTime();
const day = "2026-03-15";
const row = (agentId, title = agentId) => ({
  agentId, title, askedAt: now - 60_000, questionCount: 3, firstQuestionTitle: "What should happen?",
  workspaceId: "workspace",
});
const agent = (id, status, count, extra = {}) => ({
  id, title: id, status, workspaceId: "workspace",
  ...(count === undefined ? {} : { backgroundWork: { count } }),
  ...extra,
});
const approval = (agentId, title = agentId) => ({
  agentId, title, workspaceId: "workspace", since: now - 30_000, toolName: "Shell",
  request: { id: `permission-${agentId}`, kind: "tool", title: "Review request" },
});
const page = (agents, nextCursor = null) => ({
  entries: agents.map(agent => ({ agent })), pageInfo: { hasMore: nextCursor !== null, nextCursor },
});
const yieldTurn = () => new Promise(setImmediate);

function fixture(t, options = {}) {
  const initial = options.agents ?? [];
  const byId = Object.fromEntries(initial.map(agent => [agent.id, agent]));
  const requests = [];
  const opened = [];
  let observer;
  const listeners = new Set();
  let releases = 0;
  let catalogReads = 0;
  const snapshot = page(initial, options.nextCursor);
  let daysReads = 0;
  const agents = {
    subscribe(listener) {
      if (options.subscribeThrows) throw new Error("update stream unavailable");
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async list(input) {
      requests.push(input);
      const minimal = input?.page?.limit === 1;
      if (input?.page?.cursor) return options.followPage(input.page.cursor);
      if (!input?.subscribe) return snapshot;
      return { ...snapshot, subscription: {
        subscribe(next) {
          if (options.subscribeOnMinimalThrows && minimal) throw new Error("subscribe failed");
          observer = next;
          next.snapshot(snapshot);
          return () => { observer = undefined; };
        },
        async release() { releases += 1; },
      } };
    },
    ref: () => ({ timeline: { async refetch() { return { entries: [], hasOlder: false }; } } }),
  };
  const unanswered = async () => ({
    rows: options.rows ?? [], permissions: options.permissions ?? [],
    unchecked: [], directoryPartial: false, unsupported: false, readMs: 0,
  });
  const ui = { SidebarRow: props => ({ type: "Host.SidebarRow", props: { ...props, children: props.trailing } }) };
  if (options.icon !== false) ui.ProviderIcon = "Host.ProviderIcon";
  const h = createToolHarness("web", {
    width: options.compact ? 390 : 1440, mountClient: false, ui, agents: byId,
    themeTokens: true, preferences: { textScale: options.textScale ?? 1 },
    paseo: { agents, providers: { async snapshot() { catalogReads++; return { entries: options.catalog ?? [] }; } } },
    historyRpc: {
      ...(options.fallback ? {} : {
        days: async () => { daysReads += 1; return { days: [{ day, count: 1 }], firstDay: day, lastDay: day, fastConversations: 1,
          slowConversationIds: [], skippedDatabases: [], directoryPartial: false, fromCache: 0, readMs: 1 }; },
        day: async () => ({ rows: [], counted: [], directoryPartial: false, fromCache: 0 }),
        ...(options.search ? { search: async () => ({ total: 0, results: [], truncated: false, unreadableMonths: [],
          archiveError: false, timelinePartial: false, timelinePartialConversations: [], countOnlyMonths: [],
          decisionBackfillPending: false, matchMs: 1 }) } : {}),
      }),
      unanswered,
    },
  });
  const clock = h.load("client/my-messages-clock.ts");
  let clockNow = now;
  const timers = new Map();
  let timerId = 0;
  clock.setMyMessagesClock(() => clockNow);
  clock.setMyMessagesTimers({
    set(callback, ms) { const id = ++timerId; timers.set(id, { callback, at: clockNow + ms }); return id; },
    clear(id) { timers.delete(id); },
  });
  const advanceClock = (ms) => {
    const target = clockNow + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, entry]) => entry.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      clockNow = due[1].at;
      due[1].callback();
    }
    clockNow = target;
  };
  let Screen;
  let Sidebar;
  const stop = h.load("client/my-messages-screen-registration.tsx").registerMyMessagesScreen({
    addScreen(screen) { Screen = screen.Component; return () => {}; },
    addSidebarHeaderItem(item) { Sidebar = item.Component; return () => {}; },
  });
  t.after(async () => { h.unmount(); await stop(); h.dispose(); });
  const props = {
    host: { id: "host", label: "Host" },
    theme: { colors: { surface0: "#101418", foreground: "#e6edf3", foregroundMuted: "#8b949e",
      accent: "#3b82f6", accentForeground: "#ffffff", statusDanger: "#f85149" } },
    layout: { compact: options.compact ?? false, platform: "web" }, params: {},
    navigation: { openAgent: input => opened.push(input) },
  };
  const Queue = h.load("client/components/answer-queue-screen.tsx").AnswerQueueScreen;
  const draw = (type = Screen, extra = {}) => h.draw({ type, props: { ...props, ...extra } });
  const settled = async (type, extra) => {
    for (let i = 0; i < 4; i++) { draw(type, extra); await yieldTurn(); }
    return draw(type, extra);
  };
  const all = (tree, id) => h.nodes(tree, node => node.props.testID === id);
  const one = (tree, id) => all(tree, id)[0];
  const group = (tree, key) => one(tree, `my-messages-status-${key}`);
  const statusRows = tree => all(tree, "my-messages-status-row").map(node => node.props.accessibilityLabel);
  const icons = tree => h.nodes(tree, node => node.type === "Host.ProviderIcon");
  const emit = payload => { for (const listener of [...listeners]) listener(payload); };
  return { h, draw, settled, Sidebar, Queue, one, all, group, statusRows, icons, requests, opened, emit,
    releases: () => releases, catalogReads: () => catalogReads, daysReads: () => daysReads,
    advanceClock, restore: agents => observer.snapshot(page(agents)), unanswered };
}

test("the three screen groups keep questions and approvals separate from running and holding agents", async t => {
  const f = fixture(t, {
    agents: [agent("running", "running", 3), agent("stopped", "idle", 2), agent("zero", "idle", 0),
      agent("unknown", "idle"), agent("waiting", "idle"), agent("approval", "idle")],
    rows: [row("waiting", "Waiting question")], permissions: [approval("approval", "Review request")],
  });
  const tree = await f.settled();
  assert.deepEqual(f.statusRows(f.group(tree, "working")), ["running"]);
  assert.deepEqual(f.statusRows(f.group(tree, "holding")), ["stopped"]);
  const waiting = f.group(tree, "waiting");
  assert.match(f.h.text(waiting), /Waiting for me/);
  assert.ok(f.one(waiting, "my-messages-unanswered-row"));
  assert.ok(f.one(waiting, "my-messages-unanswered-approval"));
  for (const node of [f.one(waiting, "my-messages-unanswered-row"), f.one(waiting, "my-messages-unanswered-approval"),
    ...f.all(tree, "my-messages-status-row")]) node.props.onPress();
  // An approval row keeps its existing press: it expands Allow once / Deny in place.
  assert.deepEqual(f.opened, ["waiting", "running", "stopped"].map(agentId => ({ agentId, serverId: "host" })));
  assert.ok(f.one(f.draw(), "my-messages-approval-details"));
  assert.equal(f.opened.length, 3);
});

test("a zero background-work count is supported but appears only as None, like other settled empty groups", async t => {
  const f = fixture(t, { agents: [agent("finished", "idle", 0)] });
  const tree = await f.settled();
  assert.match(f.h.text(f.group(tree, "waiting")), /Waiting for me\s*None/);
  assert.match(f.h.text(f.group(tree, "working")), /^Working\s*None$/);
  assert.match(f.h.text(f.group(tree, "holding")), /^Still holding\s*None$/);
  assert.deepEqual(f.statusRows(tree), []);
});

test("the holding group stays hidden when the raw host directory has no background-work field", async t => {
  const f = fixture(t, { agents: [agent("running", "running"), agent("finished", "idle")] });
  const tree = await f.settled();
  assert.deepEqual(f.statusRows(f.group(tree, "working")), ["running"]);
  assert.equal(f.group(tree, "holding"), undefined);
});

test("live updates move a running row into holding, then out when the count drops, and reset on a new snapshot", async t => {
  const f = fixture(t, { agents: [agent("live", "running", 0)] });
  await f.settled();
  f.emit({ kind: "upsert", agent: agent("live", "idle", 1) });
  let tree = f.draw();
  assert.deepEqual(f.statusRows(f.group(tree, "working")), []);
  assert.deepEqual(f.statusRows(f.group(tree, "holding")), ["live"]);
  f.emit({ kind: "upsert", agent: agent("live", "idle", 0) });
  tree = f.draw();
  assert.match(f.h.text(f.group(tree, "holding")), /None/);
  f.restore([agent("live", "running")]);
  tree = f.draw();
  assert.equal(f.group(tree, "holding"), undefined);
  f.emit({ kind: "remove", agentId: "live" });
  assert.deepEqual(f.statusRows(f.draw()), []);
  f.h.unmount();
  assert.equal(f.releases(), 1);
});

test("later directory pages count, without undoing a live update during the read", async t => {
  let resolvePage;
  const f = fixture(t, { agents: [agent("first", "running")], nextCursor: "later",
    followPage: () => new Promise(resolve => { resolvePage = resolve; }) });
  await f.settled();
  f.emit({ kind: "upsert", agent: agent("other", "idle", 0) });
  resolvePage(page([agent("other", "running"), agent("last", "idle", 1)]));
  const tree = await f.settled();
  assert.deepEqual(f.statusRows(f.group(tree, "working")), ["first"]);
  assert.deepEqual(f.statusRows(f.group(tree, "holding")), ["last"]);
  assert.equal(f.requests.filter(input => input?.subscribe).length, 1);
});

test("the Today fallback still has the live status strip without implying that questions were checked", async t => {
  const f = fixture(t, { fallback: true, compact: true, agents: [agent("running", "running")] });
  const tree = await f.settled();
  assert.deepEqual(f.statusRows(f.group(tree, "working")), ["running"]);
  assert.match(f.h.text(f.group(tree, "waiting")), /Not available/);
  assert.equal(f.group(tree, "holding"), undefined);
});

test("working and holding rows do not change the waiting-conversation sidebar badge", async t => {
  const f = fixture(t, {
    agents: [agent("both", "idle"), agent("approval", "idle"), agent("working", "running", 1), agent("holding", "idle", 1)],
    rows: [row("both")], permissions: [approval("both"), approval("approval")],
  });
  const badges = f.h.load("client/unanswered-badges.ts");
  const stop = badges.startUnansweredBadges({ request: f.unanswered });
  t.after(stop);
  await badges.unansweredBadgesReady();
  const tree = await f.settled();
  assert.deepEqual(f.statusRows(tree), ["working", "holding"]);
  const sidebar = f.draw(f.Sidebar, { openScreen() {} });
  assert.equal(f.h.text(f.one(sidebar, "unanswered-sidebar-count")), "2");
});

test("the host icon sits before titles in the status groups, unanswered questions and approvals", async t => {
  const f = fixture(t, {
    agents: [agent("running", "running", 0, { provider: "claude" }), agent("holding", "idle", 1, { provider: "custom-agent" }),
      agent("waiting", "idle", 0, { provider: "codex" }), agent("review", "idle", 0, { provider: "hermes" })],
    rows: [row("waiting")], permissions: [approval("review")],
    catalog: [{ provider: "custom-agent", iconSvg: "<svg/>" }],
  });
  const tree = await f.settled();
  for (const [row, provider] of [[f.one(f.group(tree, "working"), "my-messages-status-row"), "claude"],
    [f.one(f.group(tree, "holding"), "my-messages-status-row"), "custom-agent"],
    [f.one(tree, "my-messages-unanswered-row"), "codex"],
    [f.one(tree, "my-messages-unanswered-approval"), "hermes"]]) {
    const [icon] = f.icons(row);
    assert.equal(icon.props.provider, provider);
    assert.equal(icon.props.hostId, "host");
    assert.equal(icon.props.color, undefined);
    const line = f.h.nodes(row, node => Array.isArray(node.props.children) && node.props.children.includes(icon))[0];
    assert.equal(line.props.children[0], icon);
    assert.equal(line.props.children[1].props.numberOfLines, 1);
  }
  assert.equal(f.catalogReads(), 1);
});

test("the Answer queue draws known icons only, with no placeholder for a missing or unknown provider", async t => {
  const f = fixture(t, {
    agents: [agent("known", "idle", 0, { provider: "claude" }), agent("missing", "idle", 0),
      agent("unknown", "idle", 0, { provider: "not-a-provider" }), agent("no-art", "idle", 0, { provider: "custom-agent" })],
    rows: ["known", "missing", "unknown", "no-art"].map(id => row(id)),
    catalog: [{ provider: "custom-agent" }],
  });
  const tree = await f.settled(f.Queue);
  const rows = f.all(tree, "answer-queue-row");
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map(row => f.icons(row).map(icon => icon.props.provider)), [["claude"], [], [], []]);
  const line = rows[1].props.children[0];
  // A row that is not new has no leading dot; after that come the provider icon (absent
  // here) and the title.
  const [dot, icon, title] = line.props.children;
  assert.equal(dot, null, "a row that is not new carries no dot");
  assert.equal(icon, null, "a provider without an icon draws no placeholder");
  assert.equal(title.props.children, "missing");
});

test("a host without ProviderIcon renders plain titles and does not request the icon catalog", async t => {
  const f = fixture(t, {
    icon: false, agents: [agent("running", "running", 0, { provider: "claude" }), agent("waiting", "idle", 0, { provider: "codex" })],
    rows: [row("waiting")],
  });
  const tree = await f.settled();
  assert.equal(f.icons(tree).length, 0);
  assert.deepEqual(f.statusRows(tree), ["running"]);
  assert.match(f.h.text(f.one(tree, "my-messages-unanswered-row")), /waiting/);
  assert.equal(f.catalogReads(), 0);
});

test("at 390 px the groups stack within the vertical page scroll and long titles can shrink to one line", async t => {
  const long = "LongUnbrokenConversationTitle".repeat(20);
  const f = fixture(t, { compact: true, textScale: 1.3,
    agents: [agent("running", "running", 0, { title: long, provider: "claude" }),
      agent("holding", "idle", 1, { title: long }), agent("asking", "idle", 0), agent("review", "idle", 0)],
    rows: [row("asking", long)], permissions: [approval("review", long)] });
  const tree = await f.settled();
  const scroll = f.one(tree, "my-messages-calendar-page-scroll");
  const strip = f.one(scroll, "my-messages-status-strip");
  assert.equal(f.h.dimensions.width, 390);
  assert.ok(strip);
  assert.notEqual(scroll.props.horizontal, true);
  assert.equal(strip.props.style.flexDirection, "column");
  assert.equal(strip.props.style.alignItems, "stretch");
  for (const key of ["waiting", "working", "holding"]) {
    const style = f.group(strip, key).props.style;
    assert.equal(style.minWidth, 0);
    assert.equal(style.width, undefined);
  }
  const titles = f.h.nodes(strip, node => node.type === "Text" && node.props.children === long);
  assert.equal(titles.length, 4);
  for (const title of titles) {
    assert.equal(title.props.numberOfLines, 1);
    assert.equal(title.props.style.flex, 1);
    assert.equal(title.props.style.minWidth, 0);
    assert.ok(title.props.style.fontSize > 12, "titles follow the selected text scale");
  }
  f.one(strip, "my-messages-unanswered-approval").props.onPress();
  const approvalRow = f.one(f.draw(), "my-messages-unanswered-approval");
  const [approvalTitle] = f.h.nodes(approvalRow, node => node.type === "Text" && node.props.children === long);
  assert.equal(approvalTitle.props.numberOfLines, 1);
  assert.equal(f.one(strip, "my-messages-status-row").props.accessibilityLabel, long);
});

test("search unmounts the status strip: the page keeps one directory subscription and still reads quietly", async t => {
  const f = fixture(t, { agents: [agent("a", "idle")], search: true });
  let tree = await f.settled();
  const subscribeRequests = () => f.requests.filter(input => input?.subscribe).length;
  assert.equal(subscribeRequests(), 1, "the status strip holds the only directory subscription");
  assert.equal(f.releases(), 0);

  f.one(tree, "my-messages-search-input").props.onChangeText("hello");
  await yieldTurn();
  tree = f.draw();
  await yieldTurn();
  await yieldTurn();
  tree = f.draw();
  await new Promise(resolve => setTimeout(resolve, 30));
  await yieldTurn();
  tree = f.draw();
  assert.equal(subscribeRequests(), 2, "the page takes one minimal subscription while searching");
  assert.equal(f.requests.at(-1).page.limit, 1);
  assert.equal(f.one(tree, "my-messages-status-strip"), undefined, "the status strip is unmounted while searching");
  const beforeDays = f.daysReads();

  f.emit({ kind: "upsert", agent: agent("a", "idle") });
  f.emit({ kind: "upsert", agent: { ...agent("a", "idle"), lastUserMessageAt: new Date(now + 5_000).toISOString() } });
  f.advanceClock(11_000);
  await yieldTurn();
  await yieldTurn();
  assert.equal(f.daysReads(), beforeDays + 1, "sending a message still triggers one quiet read");
  assert.ok(f.one(f.draw(), "my-messages-search-input"), "the search box stays open");

  f.one(f.draw(), "my-messages-search-input").props.onChangeText("");
  await yieldTurn();
  tree = f.draw();
  await yieldTurn();
  await yieldTurn();
  tree = f.draw();
  assert.ok(f.one(tree, "my-messages-status-strip"), "the status strip is back after clearing the search");
  assert.equal(f.releases(), 1, "the page released its own search subscription");
  assert.equal(subscribeRequests() - f.releases(), 1, "only the status strip's subscription is alive");
  f.h.unmount();
  await yieldTurn();
  await yieldTurn();
  assert.equal(f.releases(), subscribeRequests(), "unmounting releases every subscription");
});

test("a throwing update stream leaves the calendar page working and quiet", async t => {
  const f = fixture(t, { agents: [agent("a", "idle")], subscribeThrows: true });
  let tree = await f.settled();
  assert.ok(f.one(tree, "my-messages-screen-summary"), "the calendar list still draws");
  assert.equal(f.requests.filter(input => input?.subscribe).length, 0, `no directory subscription is read: ${JSON.stringify(f.requests.filter(input => input?.subscribe))}`);
  const before = f.daysReads();
  f.one(tree, "my-messages-screen-refresh").props.onPress();
  await yieldTurn();
  await yieldTurn();
  assert.equal(f.daysReads(), before + 1, "Refresh still reads the days");
  f.h.unmount();
  await yieldTurn();
});

test("a throwing update stream leaves the today-only page working and quiet", async t => {
  const f = fixture(t, { fallback: true, compact: true, agents: [agent("a", "idle")], subscribeThrows: true });
  let tree = await f.settled();
  assert.ok(f.one(tree, "my-messages-screen-summary"), "the today list still draws");
  assert.equal(f.requests.filter(input => input?.subscribe).length, 0);
  const before = f.requests.length;
  f.one(tree, "my-messages-screen-refresh").props.onPress();
  await yieldTurn();
  await yieldTurn();
  assert.ok(f.requests.length > before, "Refresh still reads the directory");
  f.h.unmount();
  await yieldTurn();
});

test("a failing search subscription releases the minimal directory subscription", async t => {
  const f = fixture(t, { agents: [agent("a", "idle")], search: true, subscribeOnMinimalThrows: true });
  let tree = await f.settled();
  f.one(tree, "my-messages-search-input").props.onChangeText("hello");
  await yieldTurn();
  await yieldTurn();
  tree = f.draw();
  await yieldTurn();
  await yieldTurn();
  assert.equal(f.requests.filter(input => input?.page?.limit === 1).length, 1, "the page asked for its minimal subscription");
  assert.equal(f.releases(), 1, "the subscription whose subscribe threw is released");
  assert.ok(f.one(f.draw(), "my-messages-search-input"), "the page stays usable");
});
