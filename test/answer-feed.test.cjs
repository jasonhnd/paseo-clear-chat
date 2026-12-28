const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolHarness } = require("./helpers/tool-harness.cjs");

const one = "1) Pick?\nA One\nB Two\n\nReply: A";
const two = "1) Pick?\nA One\nB Two\n\n2) Next?\nA Yes\nB No\n\nReply: A";

function entry(type, text, at, turnId) {
  return {
    provider: "mock",
    item: { type, text },
    ...(turnId ? { turnId } : {}),
    timestamp: new Date(at).toISOString(),
    seqStart: at,
    seqEnd: at,
    sourceSeqRanges: [{ startSeq: at, endSeq: at }],
    collapsed: [],
  };
}

function page(entries, hasOlder, hasNewer = false) {
  return {
    requestId: "r",
    agentId: "a",
    agent: null,
    direction: hasOlder ? "tail" : "before",
    projection: "projected",
    epoch: "e1",
    reset: false,
    staleCursor: false,
    gap: false,
    window: { minSeq: 0, maxSeq: 1, nextSeq: 2 },
    startCursor: hasOlder ? { epoch: "e1", seq: 1 } : null,
    endCursor: { epoch: "e1", seq: 2 },
    hasOlder,
    hasNewer,
    entries,
    error: null,
  };
}

function createAgent(id, readyPlan) {
  const state = {
    older: [], recent: [], activeTurn: null, stopped: 0, failReads: 0, hasNewer: false,
    calls: [], subscribeCount: 0, readGates: [], refreshCalls: 0, refreshGates: [],
  };
  const subscribers = [];
  const handle = {
    id,
    async refresh() {
      state.refreshCalls += 1;
      // A response describes the host when the request was made: a gated response keeps the
      // turn it sampled even if the live state changes before the caller receives it.
      const sampledTurn = state.activeTurn;
      if (state.refreshGates.length > 0) {
        const gate = state.refreshGates.shift();
        await gate.promise;
      }
      return {
        agent: {
          id,
          activeTurn: sampledTurn
            ? { turnId: sampledTurn, startedAt: new Date(0).toISOString() }
            : null,
        },
      };
    },
    timeline: {
      async refetch(options = {}) {
        state.calls.push(options);
        if (state.failReads > 0) {
          state.failReads -= 1;
          throw new Error("timeline unavailable");
        }
        const older = options.direction === "before";
        // A gated read snapshots its page first and delivers it later: this is the row set
        // the request actually sampled, even if the timeline changes while it is in flight.
        const result = page(older ? state.older : state.recent, !older && state.older.length > 0, state.hasNewer);
        if (state.readGates.length > 0) {
          const gate = state.readGates.shift();
          await gate.promise;
        }
        return result;
      },
      subscribe(handler) {
        state.subscribeCount += 1;
        const attempt = state.subscribeCount;
        subscribers.push(handler);
        const stop = () => {
          state.stopped += 1;
          const index = subscribers.indexOf(handler);
          if (index >= 0) subscribers.splice(index, 1);
        };
        return Object.assign(stop, {
          ready: readyPlan ? Promise.resolve().then(() => readyPlan(id, attempt)) : Promise.resolve(),
          async release() { stop(); },
        });
      },
    },
    emit(event) {
      for (const handler of [...subscribers]) handler({ agentId: id, event });
    },
  };
  return { state, handle };
}

function createClient(readyPlan) {
  const agents = new Map();
  function agent(id) {
    let found = agents.get(id);
    if (!found) {
      found = createAgent(id, readyPlan);
      agents.set(id, found);
    }
    return found;
  }
  return {
    agent,
    client: { agents: { ref: id => agent(id).handle } },
  };
}

async function settle() {
  for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve));
}

/** Hold the next timeline read and return a release function; the page was already sampled. */
function gateNextRead(agent) {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  agent.state.readGates.push({ promise });
  return release;
}

/** Hold the next refresh response; it keeps the active turn sampled at request time. */
function gateNextRefresh(agent) {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  agent.state.refreshGates.push({ promise });
  return release;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function settingsRpc() {
  let revision = 0;
  let values = { preferences: {}, legacyMigrated: true, answerDrafts: {} };
  return async (contract, input) => {
    const name = String(contract && contract.name || "");
    if (name.endsWith(".read")) return { status: "ready", revision: String(revision), values: structuredClone(values) };
    if (name.endsWith(".write")) {
      values = structuredClone(input.values);
      return { status: "saved", revision: String(++revision), values: structuredClone(values) };
    }
    throw new Error(`unexpected rpc ${name}`);
  };
}

async function fixture(t, options = {}) {
  const rpc = settingsRpc();
  const h = createToolHarness("web", { presentationHost: { rpc } });
  const session = h.load("client/option-session.ts");
  const feed = h.load("client/answer-feed.ts");
  const preferences = h.load("client/preferences.ts");
  await preferences.initializeEnhancerPreferences(rpc);
  const drafts = new Map();
  session.setAnswerDraftStore({
    read: key => drafts.get(key),
    write: (key, value) => { drafts.set(key, value); },
    clear: key => { drafts.delete(key); },
  });
  const host = createClient(options.readyPlan);
  t.after(() => { h.unmount(); h.dispose(); });
  return { h, session, feed, host, preferences, drafts };
}

test("loads history, including an older page, and does not feed the same reply twice", async t => {
  const { session, feed, host } = await fixture(t);
  const agent = host.agent("a");
  agent.state.older = [entry("assistant_message", one, 10, "t0"), entry("user_message", "B", 11, "t0")];
  agent.state.recent = [entry("assistant_message", two, 20, "t1")];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client });
  t.after(() => watched.stop());
  await watched.ready;
  assert.equal(session.getOptionSessionAt("a", 10).readOnly, true);
  assert.equal(session.getOptionSessionAt("a", 10).choices[0], "B");
  assert.equal(session.getOptionSession("a").at, 20);
  assert.equal(session.getOptionSession("a").readOnly, false);
  const card = watched.currentCard();
  assert.equal(card.questionCount, 2);
  assert.equal(card.answeredCount, 0);
  assert.equal(card.at, 20);
  let notices = 0;
  const stop = session.subscribeOptionSession(() => { notices += 1; });
  t.after(stop);
  agent.handle.emit({ type: "subscription_restored" });
  await settle();
  assert.equal(notices, 0);
  assert.equal(session.getOptionSession("a").at, 20);
  assert.equal(agent.state.calls[0].direction, "tail");
  assert.equal(agent.state.calls[0].projection, "projected");
  const olderCall = agent.state.calls.find(call => call.direction === "before");
  assert.equal(olderCall.projection, "projected");
  assert.deepEqual(olderCall.cursor, { epoch: "e1", seq: 1 });
  const restored = agent.state.calls.filter(call => call.wholeTurns === true);
  assert.ok(restored.length >= 1);
  assert.equal(restored.at(-1).direction, "tail");
  assert.equal(restored.at(-1).projection, "projected");
});

test("a streaming reply does not open a card until the turn finishes", async t => {
  const { session, feed, host } = await fixture(t);
  const agent = host.agent("a");
  agent.state.activeTurn = "live";
  agent.state.recent = [entry("assistant_message", one, 30, "live")];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client });
  t.after(() => watched.stop());
  await watched.ready;
  assert.equal(session.getOptionSession("a"), null);
  assert.equal(watched.currentCard(), null);
  agent.handle.emit({
    type: "timeline",
    provider: "mock",
    turnId: "live",
    item: { type: "assistant_message", text: "\n2) Next?\nA Yes\nB No" },
  });
  await settle();
  assert.equal(watched.currentCard(), null);
  agent.state.activeTurn = null;
  agent.state.recent = [entry("assistant_message", two, 31, "live")];
  agent.handle.emit({ type: "turn_completed", provider: "mock", turnId: "live" });
  await settle();
  const card = watched.currentCard();
  assert.ok(card, "finished reply is missing");
  assert.equal(card.questionCount, 2);
  assert.equal(card.answeredCount, 0);
  assert.equal(session.getOptionSession("a").at, 31);
});

test("a later user answer makes the card read-only and a prose note keeps the draft", async t => {
  const { session, feed, host, drafts } = await fixture(t);
  const agent = host.agent("a");
  agent.state.recent = [entry("assistant_message", two, 10, "t1")];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client });
  t.after(() => watched.stop());
  await watched.ready;
  session.choose("a", 0, "A");
  assert.equal(watched.currentCard().answeredCount, 1);
  agent.state.recent = [
    entry("assistant_message", two, 10, "t1"),
    entry("user_message", "wait a moment", 11, "t1"),
  ];
  agent.handle.emit({
    type: "timeline",
    provider: "mock",
    item: { type: "user_message", text: "wait a moment" },
  });
  await settle();
  await new Promise(resolve => setTimeout(resolve, 450));
  const held = session.getOptionSessionAt("a", 10);
  assert.equal(held.readOnly, true);
  assert.equal(held.answeredText, "wait a moment");
  // The card is read-only until the reader continues it, but its saved draft must stay
  // reachable from the composer button: the pill is the only way back to the card.
  assert.equal(watched.currentCard()?.at, 10);
  assert.equal(watched.currentCard()?.answeredCount, 1);
  assert.equal(drafts.get("a\u000010").choices["0"], "A");

  const answered = host.agent("b");
  answered.state.recent = [entry("assistant_message", two, 10, "tb")];
  const other = feed.startAnswerFeed({ serverId: "srv", agentId: "b", client: host.client });
  t.after(() => other.stop());
  await other.ready;
  answered.state.recent = [
    entry("assistant_message", two, 10, "tb"),
    entry("user_message", "1A 2B", 12, "tb"),
  ];
  answered.handle.emit({
    type: "timeline",
    provider: "mock",
    item: { type: "user_message", text: "1A 2B" },
  });
  await settle();
  const done = session.getOptionSessionAt("b", 10);
  assert.equal(done.readOnly, true);
  assert.deepEqual(done.choices, { 0: "A", 1: "B" });
  assert.equal(other.currentCard(), null);
  assert.equal(session.getOptionSessionAt("a", 10).answeredText, "wait a moment");
  assert.equal(session.getOptionSessionAt("b", 10).readOnly, true);
});

test("a system envelope and a dismissed reply stay off the card", async t => {
  const { session, feed, host, preferences } = await fixture(t);
  const agent = host.agent("a");
  const envelope = `<system-notice>\n${two}\n</system-notice>`;
  agent.state.recent = [
    entry("assistant_message", envelope, 10, "t0"),
    entry("assistant_message", two, 20, "t1"),
  ];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client });
  t.after(() => watched.stop());
  await watched.ready;
  assert.equal(session.getOptionSessionAt("a", 10), null);
  assert.equal(watched.currentCard().at, 20);
  session.dismiss("a");
  await settle();
  assert.equal(session.getOptionSession("a"), null);
  assert.ok(preferences.getEnhancerPreferences().dismissedOptionReplies.some(item => item.agentId === "a" && item.at === 20));
  agent.handle.emit({ type: "subscription_restored" });
  await settle();
  assert.equal(session.getOptionSessionAt("a", 20), null);
  assert.equal(watched.currentCard(), null);
});

test("a host system-error row after the question leaves that card on the feed", async t => {
  // A failed turn is appended by the host as an assistant row starting "[System Error]".
  // It is not the model's reply, so the question before it stays the current card.
  const { session, feed, host } = await fixture(t);
  const agent = host.agent("a");
  agent.state.recent = [
    entry("assistant_message", two, 10, "t0"),
    entry("assistant_message", "[System Error] ACP agent exited unexpectedly (1)", 20, "t1"),
  ];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client });
  t.after(() => watched.stop());
  await watched.ready;
  assert.equal(session.getOptionSessionAt("a", 10)?.replyText, two);
  assert.equal(watched.currentCard()?.at, 10, "the question stays the card, not the host error");
});

test("switching agents does not mix timelines and unmount cancels the subscription", async t => {
  const { session, feed, host } = await fixture(t);
  const first = host.agent("a");
  const second = host.agent("b");
  first.state.recent = [entry("assistant_message", one, 10, "ta")];
  second.state.recent = [entry("assistant_message", two, 10, "tb")];
  const watchedA = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client });
  const watchedB = feed.startAnswerFeed({ serverId: "srv", agentId: "b", client: host.client });
  await Promise.all([watchedA.ready, watchedB.ready]);
  assert.equal(session.getOptionSession("a").set.questions.length, 1);
  assert.equal(session.getOptionSession("b").set.questions.length, 2);
  assert.equal(watchedA.currentCard().questionCount, 1);
  assert.equal(watchedB.currentCard().questionCount, 2);
  watchedA.stop();
  assert.equal(first.state.stopped, 1);
  first.state.recent = [entry("assistant_message", two, 40, "later")];
  first.handle.emit({ type: "turn_completed", provider: "mock" });
  await settle();
  assert.equal(session.getOptionSession("a").set.questions.length, 1);
  assert.equal(session.getOptionSessionAt("a", 40), null);
  watchedB.stop();
  second.handle.emit({ type: "turn_completed", provider: "mock" });
  await settle();
  assert.equal(second.state.stopped, 1);
});

test("the current card reports how many questions are answered while it is still open", async t => {
  const { h, session, feed, host } = await fixture(t);
  const agent = host.agent("a");
  agent.state.recent = [entry("assistant_message", two, 10, "t1")];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client });
  t.after(() => watched.stop());
  await watched.ready;
  function Probe() {
    const card = feed.useCurrentAnswerCard("a");
    return card ? `${card.questionCount}/${card.answeredCount}` : "empty";
  }
  assert.equal(h.text(h.draw({ type: Probe, props: {} })), "2/0");
  session.choose("a", 0, "B");
  assert.equal(h.text(h.draw({ type: Probe, props: {} })), "2/1");
  assert.equal(feed.currentAnswerCard("a").answeredCount, 1);
  agent.state.recent = [entry("assistant_message", "Ordinary reply", 50, "t2")];
  agent.handle.emit({ type: "turn_completed", provider: "mock" });
  await settle();
  assert.equal(session.getOptionSession("a")?.at, 10, "a prose reply leaves the waiting card current");
  assert.equal(session.getOptionSession("a")?.readOnly, false);
  assert.equal(feed.currentAnswerCard("a").at, 10);
  assert.equal(h.text(h.draw({ type: Probe, props: {} })), "2/1");
});

function warnSpy(t) {
  const warnings = [];
  const previous = console.warn;
  console.warn = (...args) => { warnings.push(args.map(part => String(part)).join(" ")); };
  t.after(() => { console.warn = previous; });
  return warnings;
}

test("a restored subscription publishes the reply once the open turn is gone", async t => {
  const { session, feed, host } = await fixture(t);
  const agent = host.agent("a");
  agent.state.activeTurn = "live";
  agent.state.recent = [entry("assistant_message", one, 30, "live")];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client });
  t.after(() => watched.stop());
  await watched.ready;
  assert.equal(watched.currentCard(), null);
  agent.state.activeTurn = null;
  agent.state.recent = [entry("assistant_message", two, 31, "live")];
  agent.handle.emit({ type: "subscription_restored" });
  await settle();
  const card = watched.currentCard();
  assert.ok(card, "finished reply stayed hidden after the turn was gone");
  assert.equal(card.questionCount, 2);
  assert.equal(session.getOptionSession("a").at, 31);
});

test("a different turn ending does not publish the reply that is still streaming", async t => {
  const { feed, host } = await fixture(t);
  const agent = host.agent("a");
  agent.state.activeTurn = "live";
  agent.state.recent = [entry("assistant_message", two, 30, "live")];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client });
  t.after(() => watched.stop());
  await watched.ready;
  assert.equal(watched.currentCard(), null);
  agent.handle.emit({ type: "turn_completed", provider: "mock", turnId: "other" });
  await settle();
  assert.equal(watched.currentCard(), null);
  agent.state.activeTurn = null;
  agent.handle.emit({ type: "turn_completed", provider: "mock", turnId: "live" });
  await settle();
  assert.equal(watched.currentCard().questionCount, 2);
});

test("a failed first read retries on the next event and keeps the subscription", async t => {
  const warnings = warnSpy(t);
  const { feed, host } = await fixture(t);
  const agent = host.agent("a");
  agent.state.failReads = 4;
  agent.state.recent = [entry("assistant_message", two, 10, "t1")];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client });
  t.after(() => watched.stop());
  await watched.ready;
  assert.equal(watched.currentCard(), null);
  assert.ok(warnings.some(line => line.includes("timeline unavailable")));
  assert.equal(agent.state.stopped, 0);
  assert.equal(agent.state.subscribeCount, 1);
  agent.state.recent = [entry("assistant_message", two, 10, "t1")];
  agent.handle.emit({ type: "turn_completed", provider: "mock" });
  await settle();
  assert.ok(agent.state.calls.length > 4);
  assert.equal(watched.currentCard().questionCount, 2);
  watched.stop();
  assert.equal(agent.state.stopped, 1);
  assert.equal(agent.state.subscribeCount, 1);
});

test("a blank assistant row keeps later prose off the earlier card", async t => {
  const { session, feed, host } = await fixture(t);
  const agent = host.agent("a");
  agent.state.recent = [
    entry("assistant_message", two, 10, "t1"),
    entry("assistant_message", "", 20, "t2"),
  ];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client });
  t.after(() => watched.stop());
  await watched.ready;
  agent.state.recent = [
    entry("assistant_message", two, 10, "t1"),
    entry("assistant_message", "", 20, "t2"),
    entry("user_message", "hello", 30, "t3"),
  ];
  agent.handle.emit({
    type: "timeline",
    provider: "mock",
    item: { type: "user_message", text: "hello" },
  });
  await settle();
  const card = session.getOptionSessionAt("a", 10);
  assert.equal(card.readOnly, false);
  assert.equal(card.answeredText, null);
});

test("a timeline error resubscribes and unmount cancels further retries", async t => {
  const warnings = warnSpy(t);
  const { feed, host } = await fixture(t);
  const agent = host.agent("a");
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client });
  t.after(() => watched.stop());
  await watched.ready;
  agent.state.recent = [entry("assistant_message", two, 10, "t1")];
  agent.handle.emit({ type: "error", error: "socket closed" });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(agent.state.subscribeCount >= 2, "subscription was not replaced");
  assert.equal(watched.currentCard().questionCount, 2);
  assert.ok(warnings.some(line => line.includes("socket closed") || line.includes("subscription")));
  const subscribed = agent.state.subscribeCount;
  watched.stop();
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(agent.state.subscribeCount, subscribed);
});

test("a rejected first readiness does not confirm and the recovered feed still accepts events", async t => {
  const { feed, host } = await fixture(t, {
    readyPlan: (id, attempt) => attempt === 1 ? Promise.reject(new Error("not ready")) : Promise.resolve(),
  });
  const agent = host.agent("a");
  agent.state.recent = [entry("assistant_message", two, 10, "t1")];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client });
  t.after(() => watched.stop());
  await watched.ready;
  assert.equal(watched.currentCard(), null, "a rejected readiness cannot confirm a card");

  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(watched.currentCard().questionCount, 2, "the retry reads after it becomes ready");
  assert.ok(agent.state.subscribeCount >= 2, "a new subscription replaced the failed one");
  assert.ok(agent.state.stopped >= 1, "the subscription that failed readiness is retired");

  // The recovered feed must accept later events, not buffer them forever.
  agent.state.recent = [entry("assistant_message", one, 20, "t2")];
  agent.handle.emit({ type: "turn_completed", provider: "mock", turnId: "t2" });
  await settle();
  assert.equal(watched.currentCard().questionCount, 1, "the recovered feed processes turn completions");
});

test("a tail page that reports newer data is not a successful confirmation", async t => {
  const { feed, host } = await fixture(t);
  const agent = host.agent("a");
  agent.state.recent = [entry("assistant_message", two, 10, "t1")];
  agent.state.hasNewer = true;
  const seen = [];
  const watched = feed.startAnswerFeed({
    serverId: "srv", agentId: "a", client: host.client,
    onSync: (ok, latest) => seen.push([ok, latest]),
  });
  t.after(() => watched.stop());
  await watched.ready;
  assert.equal(seen.some(([ok]) => ok), false, "a page with omitted newer rows cannot confirm");
});

test("a held first read cannot publish past a buffered replacement and terminal error", async t => {
  const warnings = warnSpy(t);
  const { session, feed, host } = await fixture(t);
  const agent = host.agent("a");
  agent.state.recent = [entry("assistant_message", two, 10, "t1")];
  const release = gateNextRead(agent);
  const seen = [];
  const watched = feed.startAnswerFeed({
    serverId: "srv", agentId: "a", client: host.client, history: "tail",
    onSync: (ok, latest) => seen.push([ok, latest]),
  });
  t.after(() => watched.stop());
  await settle();
  assert.equal(agent.state.calls.length, 1, "the first read is the held one");

  // The replacement and then the terminal error arrive while that read is still pending.
  agent.handle.emit({ type: "replacement", epoch: "e2" });
  agent.handle.emit({ type: "error", error: "socket closed" });
  release();
  await settle();

  assert.equal(seen.some(([ok]) => ok), false, "the held read must not confirm after the error");
  assert.equal(session.getOptionSessionAt("a", 10), null, "the held read must not publish");
  assert.equal(agent.state.stopped, 1, "the error retires the first subscription");
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.ok(agent.state.subscribeCount >= 2, "the error starts the next subscription");
  assert.equal(watched.currentCard()?.at, 10, "the recovered subscription publishes the live timeline");
  assert.ok(warnings.length > 0);
});

test("a buffered replacement cannot swallow the terminal error of a recovering subscription", async t => {
  const secondReady = deferred();
  const { session, feed, host } = await fixture(t, {
    readyPlan: (id, attempt) => attempt === 2 ? secondReady.promise : Promise.resolve(),
  });
  const agent = host.agent("a");
  agent.state.recent = [];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;

  agent.handle.emit({ type: "error", error: "socket closed" });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(agent.state.subscribeCount, 2, "the first error started a replacement subscription");

  // While the replacement subscription is not ready, a replacement and then an error
  // arrive. The error must end that subscription too, not be filtered by the replacement.
  agent.state.recent = [entry("assistant_message", two, 10, "t1")];
  agent.handle.emit({ type: "replacement", epoch: "e2" });
  agent.handle.emit({ type: "error", error: "socket closed again" });
  secondReady.resolve();
  await settle();

  assert.ok(agent.state.stopped >= 2, "the terminal error retires the replacement subscription");
  assert.equal(session.getOptionSessionAt("a", 10), null,
    "the buffered replacement must not publish before the next subscription is ready");
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.ok(agent.state.subscribeCount >= 3, "the error starts another subscription");
  assert.equal(watched.currentCard()?.at, 10, "the next ready subscription publishes");
});

test("a read queued before an error cannot publish under the replacement subscription", async t => {
  const never = new Promise(() => {});
  const { session, feed, host } = await fixture(t, {
    readyPlan: (id, attempt) => attempt === 2 ? never : Promise.resolve(),
  });
  const agent = host.agent("a");
  agent.state.recent = [];
  const seen = [];
  const watched = feed.startAnswerFeed({
    serverId: "srv", agentId: "a", client: host.client, history: "tail",
    onSync: (ok, latest) => seen.push([ok, latest]),
  });
  t.after(() => watched.stop());
  await watched.ready;

  agent.state.recent = [entry("assistant_message", two, 10, "t1")];
  const release = gateNextRead(agent);
  agent.handle.emit({ type: "turn_completed", provider: "mock", turnId: "t1" });
  agent.handle.emit({ type: "turn_completed", provider: "mock", turnId: "t1" });
  await settle();
  agent.handle.emit({ type: "error", error: "socket closed" });
  release();
  await settle();
  await new Promise(resolve => setTimeout(resolve, 60));

  assert.equal(session.getOptionSessionAt("a", 10), null, "the queued read must not publish after the error");
  assert.equal(seen.some(([ok, latest]) => ok && latest === 10), false,
    "a read queued before the error must not confirm under the next subscription");
});

test("a sleeping retry cannot adopt a subscription that replaced the failed one", async t => {
  const never = new Promise(() => {});
  const { session, feed, host } = await fixture(t, {
    readyPlan: (id, attempt) => attempt === 2 ? never : Promise.resolve(),
  });
  const agent = host.agent("a");
  agent.state.recent = [];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;

  agent.state.recent = [entry("assistant_message", two, 10, "t1")];
  agent.state.failReads = 1;
  agent.handle.emit({ type: "turn_completed", provider: "mock", turnId: "t1" });
  await new Promise(resolve => setTimeout(resolve, 3));
  agent.handle.emit({ type: "error", error: "socket closed" });
  await new Promise(resolve => setTimeout(resolve, 60));

  assert.equal(session.getOptionSessionAt("a", 10), null, "the retry must not publish under the new subscription");
});

test("a replacement during a press read cannot restore the old confirmation", async t => {
  const { h, session, host } = await fixture(t);
  const freshness = h.load("client/recent-answer-freshness.ts");
  const agent = host.agent("a");
  agent.state.recent = [entry("assistant_message", two, 10, "t1")];
  const releaseWatch = freshness.retainRecentAnswerWatch("a", host.client);
  t.after(() => releaseWatch());
  await settle();
  assert.equal(freshness.recentAnswerWatchLatest("a"), 10);

  const release = gateNextRead(agent);
  const result = freshness.confirmRecentAnswerCurrent("a", 10, host.client);
  await settle();

  // The timeline is replaced while the press read is still holding the old page.
  agent.state.recent = [];
  agent.handle.emit({ type: "replacement", epoch: "e2" });
  await settle();
  assert.equal(freshness.recentAnswerWatchLatest("a"), null, "the replacement withdrew the confirmation");
  release();

  assert.equal(await result, "unknown", "the old press page cannot confirm a superseded timeline");
  assert.equal(freshness.recentAnswerWatchLatest("a"), null, "the old press page must not restore the confirmation");
  assert.equal(session.getOptionSessionAt("a", 10)?.replyText, two, "the old press page changed no stored reply");
});

test("a rewind voids a read that started before it and rereads the timeline", async t => {
  const { h, session, host } = await fixture(t);
  const freshness = h.load("client/recent-answer-freshness.ts");
  const agent = host.agent("a");
  agent.state.recent = [];
  const releaseWatch = freshness.retainRecentAnswerWatch("a", host.client);
  t.after(() => releaseWatch());
  await settle();
  assert.equal(freshness.recentAnswerWatchLatest("a"), null);
  const callsBefore = agent.state.calls.length;

  agent.state.recent = [entry("assistant_message", two, 10, "t1")];
  const release = gateNextRead(agent);
  agent.handle.emit({ type: "turn_completed", provider: "mock", turnId: "t1" });
  await settle();

  // The rewind removes the rows this pending read sampled, without changing the wire epoch.
  // The pinned host retires the half-open range [retireFromSeq, seq); the mock removes the
  // rows that range names, so the held page really lost its row.
  agent.state.recent = agent.state.recent.filter(row => !(row.seqStart >= 5 && row.seqStart < 11));
  agent.handle.emit({ type: "rewind", epoch: "e1", seq: 11, retireFromSeq: 5 });
  release();
  await settle();

  assert.equal(session.getOptionSessionAt("a", 10), null, "the pre-rewind page must not publish");
  assert.equal(freshness.recentAnswerWatchLatest("a"), null, "the pre-rewind page must not confirm");
  assert.ok(agent.state.calls.length > callsBefore + 1, "the rewind rereads the timeline");
});

test("a completion during a recovery read is not dropped with the previous turn", async t => {
  const { session, feed, host } = await fixture(t);
  const agent = host.agent("a");
  // The feed remembers turn A; its completion and B's start are missed while disconnected.
  agent.state.activeTurn = "t1";
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;
  assert.equal(agent.state.calls.length, 1, "the baseline read saw turn A");

  // The restore names the active turn B and holds its page.
  agent.state.activeTurn = "t2";
  const release = gateNextRead(agent);
  agent.handle.emit({ type: "subscription_restored" });
  await settle();
  assert.equal(agent.state.calls.length, 2, "the restore read is the held one");

  // B completes while that read is still in flight. The completion belongs to the turn
  // the host named, so it must queue a read of its own instead of being matched to A.
  agent.handle.emit({ type: "turn_completed", provider: "mock", turnId: "t2" });
  agent.state.activeTurn = null;
  agent.state.recent = [entry("assistant_message", one, 20, "t2")];
  release();
  await settle();
  assert.equal(agent.state.calls.length, 3, "the completion queued a read after the recovery one");
  assert.equal(session.getOptionSession("a")?.at, 20, "the reply finished during the recovery read is shown");
});

test("a turn started during a held refresh is not replaced by that older snapshot", async t => {
  const { session, feed, host } = await fixture(t);
  const agent = host.agent("a");
  // The feed is accepting and already tracks turn A from its baseline.
  agent.state.activeTurn = "t1";
  agent.state.recent = [entry("assistant_message", one, 10, "t1")];
  const seen = [];
  const watched = feed.startAnswerFeed({
    serverId: "srv", agentId: "a", client: host.client, history: "tail",
    onSync: (ok, latest) => seen.push([ok, latest]),
  });
  t.after(() => watched.stop());
  await watched.ready;
  seen.length = 0;

  // A recovery refresh samples turn B and holds its response.
  agent.state.activeTurn = "t2";
  const releaseRefresh = gateNextRefresh(agent);
  agent.handle.emit({ type: "subscription_restored" });
  await settle();
  assert.equal(agent.state.refreshCalls, 2, "the recovery refresh is the held one");

  // Turn C starts before the B response is delivered. The page read that follows samples
  // rows before C's reply exists, so only a follow-up read can show it.
  agent.handle.emit({ type: "turn_started", provider: "mock", turnId: "t3" });
  const releasePage = gateNextRead(agent);
  releaseRefresh();
  await settle();

  // C finishes while that page is in flight. Its completion must queue a read instead of
  // being compared with the stale B snapshot and dropped.
  agent.handle.emit({ type: "turn_completed", provider: "mock", turnId: "t3" });
  agent.state.activeTurn = null;
  agent.state.recent = [entry("assistant_message", two, 30, "t3")];
  releasePage();
  await settle();

  assert.equal(watched.currentCard()?.at, 30, "the newer turn's completion reached the card");
  assert.equal(session.getOptionSession("a")?.at, 30, "the newer turn's reply was published");
  assert.equal(seen.filter(([ok, latest]) => ok && latest === 30).length, 1,
    "the newer turn's read reported exactly once");
});

test("a recovery snapshot without an active turn is adopted when no newer start arrives", async t => {
  const { feed, host } = await fixture(t);
  const agent = host.agent("a");
  agent.state.activeTurn = "t1";
  agent.state.recent = [entry("assistant_message", one, 10, "t1")];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;

  // The recovery says no turn is active. No live start arrives while that read is pending,
  // so the snapshot's null must be adopted: the feed must stop treating t1 as streaming.
  agent.state.activeTurn = null;
  const releaseRefresh = gateNextRefresh(agent);
  agent.handle.emit({ type: "subscription_restored" });
  await settle();
  const releasePage = gateNextRead(agent);
  releaseRefresh();
  await settle();
  releasePage();
  await settle();

  // With no turn tracked, a committed assistant row event reads the tail again; while a
  // turn were still tracked, that event alone would not queue a read.
  const callsBefore = agent.state.refreshCalls;
  agent.handle.emit({ type: "timeline", provider: "mock", item: { type: "assistant_message", text: "Later" } });
  await settle();
  assert.equal(agent.state.refreshCalls, callsBefore + 1, "the null snapshot was adopted");
});

test("a completed reply on the recovery page is not withheld by the turn that just ended", async t => {
  const { session, feed, host } = await fixture(t);
  const agent = host.agent("a");
  agent.state.activeTurn = "t1";
  agent.state.recent = [entry("assistant_message", one, 10, "t1")];
  const seen = [];
  const watched = feed.startAnswerFeed({
    serverId: "srv", agentId: "a", client: host.client, history: "tail",
    onSync: (ok, latest) => seen.push([ok, latest]),
  });
  t.after(() => watched.stop());
  await watched.ready;
  seen.length = 0;

  // A recovery refresh samples turn B and holds its response.
  agent.state.activeTurn = "t2";
  const releaseRefresh = gateNextRefresh(agent);
  agent.handle.emit({ type: "subscription_restored" });
  await settle();
  assert.equal(agent.state.refreshCalls, 2, "the recovery refresh is the held one");

  // C starts and completes before that response lands, so the recovery page is requested
  // after C finished and really contains C's finished reply.
  agent.handle.emit({ type: "turn_started", provider: "mock", turnId: "t3" });
  agent.handle.emit({ type: "turn_completed", provider: "mock", turnId: "t3" });
  agent.state.recent = [
    entry("assistant_message", one, 10, "t1"),
    entry("assistant_message", two, 30, "t3"),
  ];
  const releasePage = gateNextRead(agent);
  releaseRefresh();
  await settle();

  // The follow-up cannot save this page: every attempt fails.
  agent.state.failReads = 4;
  releasePage();
  await settle();
  await new Promise(resolve => setTimeout(resolve, 120));

  assert.equal(watched.currentCard()?.at, 30, "the reply read on the first recovery page is shown");
  assert.equal(session.getOptionSession("a")?.at, 30, "the completed reply was published");
  assert.ok(seen.some(([ok, latest]) => ok && latest === 30), "onSync sees the completed turn");
});

test("a completion during a refresh that sampled the same turn ends it for the page filter", async t => {
  const { feed, host } = await fixture(t);
  const agent = host.agent("a");
  agent.state.activeTurn = "t1";
  agent.state.recent = [entry("assistant_message", one, 10, "t1")];
  const seen = [];
  const watched = feed.startAnswerFeed({
    serverId: "srv", agentId: "a", client: host.client, history: "tail",
    onSync: (ok, latest) => seen.push([ok, latest]),
  });
  t.after(() => watched.stop());
  await watched.ready;
  seen.length = 0;

  // C is already tracked, and the held refresh samples C as the active turn.
  agent.handle.emit({ type: "turn_started", provider: "mock", turnId: "t3" });
  agent.state.activeTurn = "t3";
  const releaseRefresh = gateNextRefresh(agent);
  agent.handle.emit({ type: "subscription_restored" });
  await settle();

  // C completes before the response that names C arrives. The page is requested after the
  // completion, so it contains the reply the stale snapshot calls streaming.
  agent.handle.emit({ type: "turn_completed", provider: "mock", turnId: "t3" });
  agent.state.recent = [
    entry("assistant_message", one, 10, "t1"),
    entry("assistant_message", two, 30, "t3"),
  ];
  const releasePage = gateNextRead(agent);
  releaseRefresh();
  await settle();

  agent.state.failReads = 4;
  releasePage();
  await settle();
  await new Promise(resolve => setTimeout(resolve, 120));

  assert.equal(watched.currentCard()?.at, 30, "the turn ended by the time its page was read");
  assert.ok(seen.some(([ok, latest]) => ok && latest === 30), "the first page reports the finished turn");
});

test("a reply row on a page returned while its turn is still streaming stays withheld", async t => {
  const { feed, host } = await fixture(t);
  const agent = host.agent("a");
  agent.state.activeTurn = "t1";
  agent.state.recent = [entry("assistant_message", one, 10, "t1")];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;

  agent.state.activeTurn = "t2";
  const releaseRefresh = gateNextRefresh(agent);
  agent.handle.emit({ type: "subscription_restored" });
  await settle();
  agent.handle.emit({ type: "turn_started", provider: "mock", turnId: "t3" });
  agent.state.recent = [
    entry("assistant_message", one, 10, "t1"),
    entry("assistant_message", two, 30, "t3"),
  ];
  const releasePage = gateNextRead(agent);
  releaseRefresh();
  await settle();
  releasePage();
  await settle();
  assert.equal(watched.currentCard()?.at, 10, "a row from the still-streaming turn is not published");

  // Its completion makes the same row displayable on the next read.
  agent.handle.emit({ type: "turn_completed", provider: "mock", turnId: "t3" });
  agent.state.activeTurn = null;
  await settle();
  assert.equal(watched.currentCard()?.at, 30, "the finished row publishes after its completion");
});

test("the latest ended turn entry follows the feed through a completed turn and a running turn", async t => {
  const { h, feed, host } = await fixture(t);
  const contexts = h.load("client/answer-context.ts");
  const agent = host.agent("a");
  const edit = (filePath, at, turnId) => ({
    provider: "mock",
    item: { type: "tool_call", detail: { type: "edit", filePath } },
    turnId,
    timestamp: new Date(at).toISOString(),
    seqStart: at, seqEnd: at,
    sourceSeqRanges: [{ startSeq: at, endSeq: at }],
    collapsed: [],
  });
  agent.state.recent = [
    entry("user_message", "Previous task", 10, "t1"),
    edit("src/prev.ts", 11, "t1"),
    entry("assistant_message", one, 12, "t1"),
  ];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;
  await settle();
  assert.equal(contexts.latestTurnTps("a"), null, "a turn finished without usage produced a reading");
  const first = contexts.latestTurnEntry("a");
  assert.ok(first, "a completed turn with no reading produced no entry");
  assert.equal(first.at, 12);
  assert.equal(first.context.asked, "Previous task");
  assert.equal(first.context.fileDetails[0].path, "src/prev.ts");

  // The next turn is running: its user message (no turn id) and tool row are excluded.
  agent.state.activeTurn = "t2";
  agent.handle.emit({ type: "turn_started", provider: "mock", turnId: "t2" });
  agent.state.recent = [
    ...agent.state.recent,
    entry("user_message", "Next task", 20),
    edit("src/next.ts", 21, "t2"),
  ];
  agent.handle.emit({ type: "timeline", item: { type: "user_message", text: "Next task" } });
  await settle();
  const running = contexts.latestTurnEntry("a");
  assert.ok(running, "the entry disappeared while the next turn was running");
  assert.equal(running.at, 12, "the entry followed the running turn or an earlier turn");
  assert.equal(running.context.fileDetails[0].path, "src/prev.ts");

  // The running turn completes without usage: it becomes the latest ended turn.
  agent.state.activeTurn = null;
  agent.state.recent = [...agent.state.recent, entry("assistant_message", one, 50, "t2")];
  agent.handle.emit({ type: "turn_completed", provider: "mock", turnId: "t2" });
  await settle();
  assert.equal(contexts.latestTurnTps("a"), null);
  const completed = contexts.latestTurnEntry("a");
  assert.ok(completed, "the completed turn with no reading produced no entry");
  assert.equal(completed.at, 50, "the entry stayed on the previous turn after the next one ended");
  assert.equal(completed.context.asked, "Next task");
  assert.equal(completed.context.fileDetails[0].path, "src/next.ts");
});

const latestFeedEdit = (filePath, at, turnId) => ({
  provider: "mock",
  item: { type: "tool_call", detail: { type: "edit", filePath } },
  turnId,
  timestamp: new Date(at).toISOString(),
  seqStart: at, seqEnd: at,
  sourceSeqRanges: [{ startSeq: at, endSeq: at }],
  collapsed: [],
});

test("rewind replaces the latest turn entry with the remaining turn and clears an empty page", async t => {
  const { h, feed, host } = await fixture(t);
  const contexts = h.load("client/answer-context.ts");
  const agent = host.agent("a");
  const earlier = [
    entry("user_message", "Earlier task", 8, "t1"),
    latestFeedEdit("src/old.ts", 9, "t1"),
    entry("assistant_message", one, 10, "t1"),
  ];
  agent.state.recent = [
    ...earlier,
    entry("user_message", "Latest task", 18, "t2"),
    latestFeedEdit("src/new.ts", 19, "t2"),
    entry("assistant_message", one, 20, "t2"),
  ];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;
  await settle();
  const before = contexts.latestTurnEntry("a");
  assert.equal(before.at, 20);
  assert.equal(before.context.fileDetails[0].path, "src/new.ts");
  assert.equal(before.context.asked, "Latest task");

  agent.state.recent = earlier;
  agent.handle.emit({ type: "rewind" });
  await settle();
  const after = contexts.latestTurnEntry("a");
  assert.ok(after, "rewind to the earlier turn left no entry");
  assert.equal(after.at, 10, "the entry kept the rewound-away turn");
  assert.equal(after.context.asked, "Earlier task");
  assert.equal(after.context.fileDetails[0].path, "src/old.ts");

  agent.state.recent = [];
  agent.handle.emit({ type: "rewind" });
  await settle();
  assert.equal(contexts.latestTurnEntry("a"), null, "rewind to an empty timeline kept the entry");
  assert.equal(contexts.latestEndedTurn("a"), null);
});

test("timeline replacement updates the entry to the new page and clears an empty page", async t => {
  const { h, feed, host } = await fixture(t);
  const contexts = h.load("client/answer-context.ts");
  const agent = host.agent("a");
  const earlier = [
    entry("user_message", "Earlier task", 8, "t1"),
    latestFeedEdit("src/old.ts", 9, "t1"),
    entry("assistant_message", one, 10, "t1"),
  ];
  agent.state.recent = [
    ...earlier,
    entry("user_message", "Latest task", 18, "t2"),
    latestFeedEdit("src/new.ts", 19, "t2"),
    entry("assistant_message", one, 20, "t2"),
  ];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;
  await settle();
  assert.equal(contexts.latestTurnEntry("a").at, 20);

  agent.state.recent = earlier;
  agent.handle.emit({ type: "replacement" });
  await settle();
  const replaced = contexts.latestTurnEntry("a");
  assert.ok(replaced, "replacement with the earlier turn left no entry");
  assert.equal(replaced.at, 10, "the entry kept the replaced-away turn");
  assert.equal(replaced.context.asked, "Earlier task");
  assert.equal(replaced.context.fileDetails[0].path, "src/old.ts");

  agent.state.recent = [];
  agent.handle.emit({ type: "replacement" });
  await settle();
  assert.equal(contexts.latestTurnEntry("a"), null, "replacement with an empty page kept the entry");
});

test("a reconnect with the same page keeps the entry object and does not notify", async t => {
  const { h, feed, host } = await fixture(t);
  const contexts = h.load("client/answer-context.ts");
  const agent = host.agent("a");
  agent.state.recent = [
    entry("user_message", "Task", 10, "t1"),
    latestFeedEdit("src/a.ts", 11, "t1"),
    entry("assistant_message", one, 12, "t1"),
  ];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;
  await settle();
  const entryBefore = contexts.latestTurnEntry("a");
  assert.ok(entryBefore);
  let notifications = 0;
  const stop = contexts.subscribeCardContexts(() => { notifications += 1; });
  t.after(stop);
  agent.handle.emit({ type: "subscription_restored" });
  await settle();
  assert.equal(contexts.latestTurnEntry("a"), entryBefore, "a reconnect with the same page changed the entry object");
  assert.equal(notifications, 0, "a reconnect with the same page notified listeners");
});

test("after a reply-less third turn fails, sending and running the fourth keeps the entry on the third", async t => {
  const { h, feed, host } = await fixture(t);
  const contexts = h.load("client/answer-context.ts");
  const agent = host.agent("a");
  agent.state.recent = [
    entry("user_message", "Second", 10, "t2"),
    latestFeedEdit("src/second.ts", 11, "t2"),
    entry("assistant_message", one, 22, "t2"),
    entry("user_message", "Third", 30, "t3"),
  ];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;
  await settle();
  contexts.noteTurnTpsMissing("a", "t3", 30);
  const third = contexts.latestTurnEntry("a");
  assert.ok(third && third.at === 30 && third.context.asked === "Third", "no entry for the failed third turn");

  agent.state.recent = [...agent.state.recent, entry("user_message", "Fourth", 40, "t4")];
  agent.handle.emit({ type: "timeline", provider: "mock", item: { type: "user_message", text: "Fourth" } });
  await settle();
  const sent = contexts.latestTurnEntry("a");
  assert.ok(sent && sent.at === 30, "the page read after sending the fourth message moved the entry");
  assert.equal(sent.context.asked, "Third");

  agent.state.activeTurn = "t4";
  agent.state.recent = [...agent.state.recent, latestFeedEdit("src/fourth.ts", 41, "t4")];
  agent.handle.emit({ type: "turn_started", provider: "mock", turnId: "t4" });
  agent.handle.emit({ type: "timeline", provider: "mock", item: { type: "user_message", text: "Fourth" } });
  await settle();
  const running = contexts.latestTurnEntry("a");
  assert.ok(running && running.at === 30, "the running fourth turn moved the entry off the third turn");
  assert.equal(running.context.asked, "Third");
});

test("a failed turn keeps the entry after the host appends its untagged error row", async t => {
  const { h, feed, host } = await fixture(t);
  const contexts = h.load("client/answer-context.ts");
  const agent = host.agent("a");
  agent.state.recent = [
    entry("user_message", "Fix the build", 10, "t1"),
    latestFeedEdit("src/a.ts", 11, "t1"),
    entry("assistant_message", "Done.", 12, "t1"),
  ];
  const watched = feed.startAnswerFeed({ serverId: "srv", agentId: "a", client: host.client, history: "tail" });
  t.after(() => watched.stop());
  await watched.ready;
  await settle();
  assert.equal(contexts.latestTurnEntry("a")?.at, 12);

  agent.state.recent = [
    ...agent.state.recent,
    entry("assistant_message", "[System Error] ACP agent exited unexpectedly (1)", 20),
  ];
  agent.handle.emit({ type: "turn_failed", provider: "mock", turnId: "t1" });
  await settle();
  const failed = contexts.latestTurnEntry("a");
  assert.ok(failed, "a failed turn with its untagged error row produced no entry");
  assert.equal(failed.at, 20, "the entry did not take the error row's instant");
  assert.equal(failed.context.asked, "Fix the build");
  assert.equal(failed.context.fileDetails[0].path, "src/a.ts");

  agent.state.activeTurn = "t2";
  agent.state.recent = [
    ...agent.state.recent,
    entry("user_message", "Next", 30, "t2"),
    latestFeedEdit("src/b.ts", 31, "t2"),
  ];
  agent.handle.emit({ type: "turn_started", provider: "mock", turnId: "t2" });
  agent.handle.emit({ type: "timeline", provider: "mock", item: { type: "user_message", text: "Next" } });
  await settle();
  const running = contexts.latestTurnEntry("a");
  assert.ok(running && running.at === 20, "the running next turn moved the entry off the failed turn");
  assert.equal(running.context.asked, "Fix the build");
});
