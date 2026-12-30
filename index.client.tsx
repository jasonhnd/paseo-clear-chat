import { useEffect } from "react";
import { publishAnswerMetadata } from "./client/answer-state-events";
import { answerQueueKeywords, messages } from "./client/messages";
import { initializeClientTranslations, translate as t } from "./client/translation";
import * as PluginClient from "@getpaseo/plugin/client";
import type { PluginClientContext, PluginSubscriptionHandle } from "@getpaseo/plugin/client";
import type { PaseoAgentUpdate } from "@getpaseo/client";
import { requireHostMethods, STARTUP_MESSAGES } from "./shared/startup-diagnostics";
import { isAccessDeniedError } from "./shared/access-denied";
import { noteAccessDenied, noteAccessRestored, subscribeAccessDeniedRetry } from "./client/access-denied-state";
import { ClearChatSettingsPage } from "./client/settings-page";
import { setOptionSender, setAnswerDraftStore, setAnswerStatePublisher, abortSendHolds, receiveAnswerOutcome, composerQueueAgent, noteComposerAnswerStatus } from "./client/option-session";
import { canQueueAnswer, checkAnswerQueueSupport, subscribeAnswerQueueSupport } from "./client/host-answer-queue";
import { startAnswerFeed, setTurnLedgerRpc } from "./client/answer-feed";
import { registerMyMessagesScreen } from "./client/my-messages-screen-registration";
import { registerUnansweredBadges } from "./client/components/unanswered-badges";
import { activeUnansweredBadgeSnapshot, activeUnansweredBadgeStore, subscribeUnansweredBadgeStore } from "./client/unanswered-badges";
import { createAnswerPill, type AnswerPillFocus, type FocusedWorkspaceStore } from "./client/answer-pill";
import type { AnswerCardSummary } from "./client/answer-feed";
import { waitAge, waitBucket } from "./client/answer-wait";
import { AnswerPillContent } from "./client/components/answer-pill-content";
import { registerAnswerDock } from "./client/components/answer-dock";
import {
  initializeEnhancerPreferences,
  areEnhancerPreferencesReady,
  getEnhancerPreferences,
  getEnhancerPreferencesError,
  getStoredAnswerDraft,
  storeAnswerDraft,
  clearStoredAnswerDraft,
  rememberNotificationLanguage,
  discardPendingNotificationLanguage,
  subscribeEnhancerPreferences,
} from "./client/preferences";
import { subscribeOptionSession } from "./client/option-session";
import { formatReceiptTime, lastActivityTime, type AnswerReceipt } from "./client/answer-receipt";
import { answerOutcomeCopy } from "./client/answer-outcome-copy";
import { answerOutcomes, answerSentRpc } from "./shared/answer-outcome";
import { setLastDecisionReader } from "./client/last-decision";
import { decisionRecallRpc } from "./shared/decision-recall";
import { setDecisionsForAgentReader } from "./client/decisions-for-agent";
import { decisionsForAgentRpc } from "./shared/decisions-for-agent";
import { ANSWER_QUEUE_SCREEN_ID, ANSWER_QUEUE_SCOPE, NEXT_CARD_ACTION, OPEN_ANSWER_QUEUE_ACTION, OPEN_ANSWER_QUEUE_COMBO, PREVIOUS_CARD_ACTION } from "./shared/answer-queue";
import { isAnswerQueueScreenMounted } from "./client/answer-queue-presence";
import { PRESENTATION_SETTINGS_SCREEN_ID } from "./shared/settings";
import { AnswerQueueScreen } from "./client/components/answer-queue-screen";
import { TurnTpsLine } from "./client/components/turn-tps-line";
import { TurnTpsPill } from "./client/components/turn-tps-pill";
import { startWebReplyTps } from "./client/web-reply-tps";
import { TURN_TPS_KIND, TURN_TPS_VERSION, turnTpsDataSchema } from "./shared/turn-tps";

/**
 * How often the plugin looks for the conversation in front of the user.
 *
 * The host has no focused-agent hook for plugins: `composers({ focused: true })` resolves the
 * focused composer, but a plugin can only observe it from a component it mounts, and a card
 * keeps its pin across layouts (a composer item never mounts on compact layouts). A timer is
 * therefore the only layout-independent trigger. Each tick is a synchronous resolve; the agent
 * list is read only when the resolved composer is not the one cached.
 */
const FOCUS_POLL_MS = 750;
const LIST_RETRY_MS = 3000;
const DISCOVERY_RETRY_MS = 60_000;
const ANSWER_REGISTRATION_TIMEOUT_MS = 750;

/** One line per distinct reason: the pin is the card's only mount, so silence hides a bug. */
function warnOnce(key: string, message: string, detail?: unknown): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message, detail);
}
const warned = new Set<string>();

/** The waited-time copy for the pin; null keeps the count-only label. */
function pillWaitCopy(card: AnswerCardSummary): { label: unknown; title: unknown } | null {
  if (card.hostQueue) {
    const key = card.hostQueue === "confirmed" ? "answerCard.queued"
      : card.hostQueue === "checking" ? "answerCard.queueChecking" : "answerCard.queueUnconfirmedShort";
    const label = messages.message(key);
    const title = card.hostQueue === "unconfirmed" ? messages.message("answerCard.queueUnconfirmed") : label;
    return { label, title };
  }
  const age = waitAge(card.at);
  if (!age) return null;
  const counts = { chosen: card.answeredCount, total: card.questionCount };
  if (age.unit === "lessThanMinute") return {
    label: messages.message("answerCard.pillLabelWaitUnderMinute", counts),
    title: messages.message("answerCard.pillTitleWaitUnderMinute", counts),
  };
  if (age.unit === "minutes") return {
    label: messages.message("answerCard.pillLabelWaitMinutes", { ...counts, minutes: age.value }),
    title: messages.message("answerCard.pillTitleWaitMinutes", { ...counts, minutes: age.value }),
  };
  if (age.unit === "hours") return {
    label: messages.message("answerCard.pillLabelWaitHours", { ...counts, hours: age.value }),
    title: messages.message("answerCard.pillTitleWaitHours", { ...counts, hours: age.value }),
  };
  return {
    label: messages.message("answerCard.pillLabelWaitDays", { ...counts, days: age.value }),
    title: messages.message("answerCard.pillTitleWaitDays", { ...counts, days: age.value }),
  };
}

/** The strip that replaces the answer button after the send. */
function pillReceiptCopy(receipt: AnswerReceipt): { label: unknown; title: unknown } {
  if (receipt.outcome) {
    const [label, labelArgs] = answerOutcomeCopy(receipt.outcome, true);
    const [title, titleArgs] = answerOutcomeCopy(receipt.outcome);
    return { label: messages.message(label, labelArgs), title: messages.message(title, titleArgs) };
  }
  if (receipt.phase === "picked-up") {
    const text = messages.message("answerCard.receiptPickedUp", { time: formatReceiptTime(receipt.pickedUpAt ?? Date.now()) });
    return { label: text, title: text };
  }
  if (receipt.phase === "quiet") {
    const text = messages.message("answerCard.receiptQuiet");
    return { label: text, title: text };
  }
  if (receipt.phase === "error") {
    const text = messages.message("answerCard.receiptError");
    return { label: text, title: text };
  }
  if (receipt.phase === "closed") {
    const text = messages.message("answerCard.receiptClosed");
    return { label: text, title: text };
  }
  const text = messages.message("answerCard.receiptSent");
  return { label: text, title: text };
}

export default function contribute(client: PluginClientContext) {
  initializeClientTranslations(client);
  try {
    requireHostMethods(client, ["rpc", "addSettingsScreen"]);
    return registerClient(client);
  } catch (error) {
    if (error instanceof Error && error.message === STARTUP_MESSAGES.incompatibleHost) throw new Error(t("startup.incompatibleHost"));
    throw new Error(t("startup.startupFailed"));
  }
}

function registerClient(client: PluginClientContext) {
  let stopped = false;
  // Web-only prototype: a small per-reply speed line under each assistant reply. Native
  // platforms get a no-op cleanup; see client/web-reply-tps.ts.
  const stopWebReplyTps = startWebReplyTps({ locale: client.i18n?.locale });
  const outcomeStream = subscribeAnswerOutcomes(client);
  const releaseSender = setOptionSender((agentId, text, messageId) => {
    const agent = client.paseo.agents.ref(agentId);
    // The host already defaults human sends to interrupt rather than steer.
    // Make that contract explicit for a send whose ID can claim a turn outcome.
    return messageId ? agent.send(text, { messageId, activeTurnBehavior: "interrupt" }) : agent.send(text);
  }, {
    ready: () => !stopped && outcomeStream.ready(),
    register: (agentId, messageId) => registerAnswerSend(client, agentId, messageId),
  }, agentId => client.paseo.agents.ref(agentId));
  // The "last time" hint asks the daemon once per card open. A host without the RPC reports it
  // as unavailable on the first call; the card then draws without the line.
  setLastDecisionReader(input => client.rpc(decisionRecallRpc, input));
  setDecisionsForAgentReader(input => client.rpc(decisionsForAgentRpc, input));
  // Hermes per-turn readings are read from the server's session-ledger store; every feed
  // shares this one RPC caller so a page opened after a turn can still backfill it.
  setTurnLedgerRpc((contract, input) => client.rpc(contract, input));
  // A connected client seeds a missing notification language with its own interface
  // language; a stored value is never overwritten here (rule 6). The seed waits for the
  // first settings read so it sees the stored value it must not replace, and a failed read
  // seeds nothing: without the stored value it cannot know whether it would overwrite one.
  void initializeEnhancerPreferences((contract, input) => client.rpc(contract, input))
    .then(() => {
      if (!areEnhancerPreferencesReady()) return;
      return rememberNotificationLanguage(client.i18n?.locale);
    })
    .catch(() => { /* The settings error is shown on the settings page. */ });
  // The notification language is stored when the interface language really changes, not on
  // every connect: two clients with different languages must not flip the value on load.
  const stopNotificationLanguage = watchNotificationLanguage(client);
  // Drafts of an unfinished answer card live in host settings, one entry per card.
  setAnswerDraftStore({ read: getStoredAnswerDraft, write: storeAnswerDraft, clear: clearStoredAnswerDraft, mergeOnWrite: true });
  // Open-question counts are stored on the agent so a later surface can list them.
  setAnswerStatePublisher({
    initialize(agentId, pending, total) {
      try {
        const composer = (client as unknown as { composers?: (selector: { agentId: string }) => readonly { agent?: { metadata?: Record<string, unknown> }; setMetadata?: (patch: Record<string, unknown>) => Promise<void> }[] }).composers?.({ agentId })?.[0];
        if (!composer?.setMetadata || composer.agent?.metadata?.clearChat !== undefined) return;
        void publishAnswerMetadata(agentId, () => composer.setMetadata!({ clearChat: { pending, total, updatedAt: new Date().toISOString() } }))
          .catch(error => console.warn("Clear Chat answer metadata write failed", error));
      } catch (error) { console.warn("Clear Chat answer metadata write failed", error); }
    },
    publish(agentId, pending, total) {
      try {
        const composers = (client as unknown as { composers?: (selector: { agentId: string }) => readonly { setMetadata?: (patch: Record<string, unknown>) => Promise<void> }[] }).composers;
        const composer = composers?.({ agentId })?.[0];
        if (!composer?.setMetadata) return;
        void publishAnswerMetadata(agentId, () => composer.setMetadata!({ clearChat: { pending, total, updatedAt: new Date().toISOString() } }))
          .catch(error => console.warn("Clear Chat answer metadata write failed", error));
      } catch (error) { console.warn("Clear Chat answer metadata write failed", error); }
    },
  });

  client.addSettingsScreen({
    id: PRESENTATION_SETTINGS_SCREEN_ID,
    title: messages.message("settings.title"),
    icon: "Blocks",
    Component: ClearChatSettingsPage,
  });

  // Keep the old `turn-tps/1` renderer registered, drawing nothing: rows the previous release wrote stay
  // in conversations, and removing the renderer would show "Plugin timeline item unavailable."
  // on each of them.
  const stopTurnTpsRenderer = typeof client.addTimelineRenderer === "function"
    ? client.addTimelineRenderer({
      kind: TURN_TPS_KIND,
      version: TURN_TPS_VERSION,
      schema: turnTpsDataSchema,
      Component: TurnTpsLine,
    })
    : undefined;

  const stopUnansweredBadges = registerUnansweredBadges(client);
  const answerPill = registerAnswerPill(client);
  // A small read-only composer pill item above the input with the last turn's speed. This
  // slot mounts for every visible agent tab and stays outside the chat timeline row stack,
  // so an ordinary conversation without an answer card shows it too. Mounting it also
  // retains the shared tail feed for that visible agent, so the reading exists even when
  // no answer card ever started the feed. Hosts without the slot keep every other surface.
  const TurnTpsPillWithFeed = (props: Parameters<typeof TurnTpsPill>[0]) => {
    const { agentId } = props;
    useEffect(() => {
      if (!agentId) return;
      return answerPill.retainFeed(agentId);
    }, [agentId]);
    return <TurnTpsPill {...props} />;
  };
  const stopTurnTpsPill = typeof client.addComposerPillItem === "function"
    ? client.addComposerPillItem({
      id: "turn-tps",
      title: messages.message("answerCard.turnDetails.lastTurnTpsTitle"),
      Component: TurnTpsPillWithFeed,
    })
    : undefined;
  const stopMyMessagesScreen = registerMyMessagesScreen(client, answerPill.focusedWorkspace);
  const stopAnswerQueue = client.addScreen?.({
    id: ANSWER_QUEUE_SCREEN_ID,
    title: messages.message("answerQueue.title"),
    Component: props => <AnswerQueueScreen key={props.host.id} {...props} />,
  });
  const stopAnswerQueueCommand = typeof client.addScreen === "function" && typeof client.addCommandCenterItem === "function"
    ? client.addCommandCenterItem({
      id: ANSWER_QUEUE_SCREEN_ID,
      title: messages.message("answerQueue.title"),
      icon: "ListChecks",
      context: "global",
      keywords: answerQueueKeywords,
      onSelect: context => {
        // An action's run and this row get no current-screen information either; the mounted
        // queue screen records itself, so both entries refuse to stack a second copy.
        if (isAnswerQueueScreenMounted()) return;
        context.openScreen({ screenId: ANSWER_QUEUE_SCREEN_ID });
      },
    }) : undefined;
  // The shortcut host (0.20.0) adds actions and key bindings. Every call is guarded: a host
  // without them must keep loading, and the command center row above stays the only entry.
  const shortcutHost = typeof client.addAction === "function" && typeof client.addKeybinding === "function";
  const cardKeysHost = shortcutHost && typeof PluginClient.useActionScope === "function"
    && typeof PluginClient.useActionHandler === "function";
  const stopAnswerQueueActions: Array<() => unknown> = shortcutHost ? [
    client.addAction({
      id: OPEN_ANSWER_QUEUE_ACTION,
      title: messages.message("answerQueue.actionOpen"),
      icon: "ListChecks",
      context: "global",
      run: context => {
        // 0.20.0 gives an action's run no current-screen information, so the mounted queue
        // screen records itself; the host would stack a second copy of the same surface.
        if (isAnswerQueueScreenMounted()) return;
        context.openScreen({ screenId: ANSWER_QUEUE_SCREEN_ID });
      },
    }),
    client.addKeybinding({ action: OPEN_ANSWER_QUEUE_ACTION, combo: OPEN_ANSWER_QUEUE_COMBO }),
  ] : [];
  if (cardKeysHost) {
    stopAnswerQueueActions.push(
      client.addAction({ id: NEXT_CARD_ACTION, title: messages.message("answerQueue.actionNext"), icon: "ArrowDown", context: "global" }),
      client.addKeybinding({ action: NEXT_CARD_ACTION, combo: "J", when: { scope: ANSWER_QUEUE_SCOPE } }),
      client.addAction({ id: PREVIOUS_CARD_ACTION, title: messages.message("answerQueue.actionPrevious"), icon: "ArrowUp", context: "global" }),
      client.addKeybinding({ action: PREVIOUS_CARD_ACTION, combo: "K", when: { scope: ANSWER_QUEUE_SCOPE } }),
    );
  }

  return async () => {
    stopped = true;
    try { stopWebReplyTps(); } catch { /* The web timeline may already be gone. */ }
    try { stopTurnTpsRenderer?.(); } catch { /* A host that already dropped the renderer has nothing to remove. */ }
    try { stopTurnTpsPill?.(); } catch { /* A host that already dropped the pill item has nothing to remove. */ }
    outcomeStream.stop();
    stopNotificationLanguage();
    discardPendingNotificationLanguage();
    answerPill.stop();
    stopUnansweredBadges();
    if (releaseSender()) {
      abortSendHolds();
      setLastDecisionReader(null);
    }
    setDecisionsForAgentReader(null);
    setTurnLedgerRpc(null);
    try {
      await stopMyMessagesScreen();
    } finally {
      try {
        for (const stopAction of stopAnswerQueueActions) stopAction();
      } finally {
        try {
          await stopAnswerQueueCommand?.();
        } finally {
          await stopAnswerQueue?.();
        }
      }
    }
  };
}

function subscribeAnswerOutcomes(client: PluginClientContext) {
  let handle: PluginSubscriptionHandle | undefined;
  let ready = false;
  let stopped = false;
  let denied = false;
  let attemptId = 0;
  let stopRetry: (() => void) | null = null;

  const setDenied = (value: boolean): void => {
    denied = value;
    if (value) {
      if (stopRetry === null) {
        stopRetry = subscribeAccessDeniedRetry(() => { if (!stopped && denied) connect(); });
      }
    } else if (stopRetry !== null) {
      stopRetry();
      stopRetry = null;
    }
  };

  const release = (): void => {
    attemptId += 1;
    const current = handle;
    handle = undefined;
    ready = false;
    if (typeof current === "function") {
      try { current(); } catch { /* The host may already have released it. */ }
    }
  };

  const markDenied = (): void => {
    setDenied(true);
    noteAccessDenied("outcomes");
  };

  const connect = (): void => {
    if (stopped) return;
    release();
    const attempt = ++attemptId;
    const live = () => attempt === attemptId && !stopped;
    let next: PluginSubscriptionHandle | undefined;
    try {
      next = client.subscribe?.(answerOutcomes, {}, event => {
        if (live()) receiveAnswerOutcome(event);
      }, { onClosed: ({ error }) => {
        if (!live()) return;
        if (handle === next) handle = undefined;
        ready = false;
        if (error && isAccessDeniedError(error)) markDenied();
      } });
      handle = next;
      const acknowledgement = next?.ready;
      if (typeof next === "function" && typeof acknowledgement?.then === "function") {
        void Promise.resolve(acknowledgement).then(() => {
          if (!live()) return;
          ready = true;
          setDenied(false);
          noteAccessRestored("outcomes");
        }, error => {
          if (!live()) return;
          if (handle === next) handle = undefined;
          ready = false;
          if (isAccessDeniedError(error)) markDenied();
        });
      }
    } catch (error) {
      if (handle === next) handle = undefined;
      ready = false;
      if (isAccessDeniedError(error)) markDenied();
    }
  };

  connect();
  return {
    ready: () => ready,
    stop() {
      stopped = true;
      attemptId += 1;
      if (stopRetry !== null) { stopRetry(); stopRetry = null; }
      release();
    },
  };
}

async function registerAnswerSend(client: PluginClientContext, agentId: string, messageId: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const accepted = await Promise.race([
      new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), ANSWER_REGISTRATION_TIMEOUT_MS); }),
      Promise.resolve(client.rpc(answerSentRpc, { agentId, messageId })).then(result => result?.accepted === true),
    ]);
    // Only a real success clears the refusal; a timeout or another failure leaves it alone.
    if (accepted === true) noteAccessRestored("outcomes");
    return accepted;
  } catch (error) {
    if (isAccessDeniedError(error)) noteAccessDenied("outcomes");
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Store the notification language when the host's app language changes. The public i18n
 * type only exposes `locale`; the runtime behind it is a translation runtime with a
 * subscribe method, so the method is feature-detected instead of assumed.
 */
function watchNotificationLanguage(client: PluginClientContext): () => void {
  const i18n = client.i18n as unknown as {
    locale?: string;
    subscribe?: (listener: () => void) => () => void;
  } | undefined;
  if (!i18n || typeof i18n.subscribe !== "function") return () => {};
  let last = i18n.locale;
  const stop = i18n.subscribe(() => {
    const next = i18n.locale;
    if (next === last) return;
    last = next;
    void rememberNotificationLanguage(next, { explicit: true });
  });
  return typeof stop === "function" ? stop : () => {};
}

/**
 * The answer card as a composer pill above the input.
 *
 * The host matches a pin to a composer by agent id, so a pin registered for one conversation
 * never draws in another. Hosts without `addComposerPill` (and hosts whose composer surface is
 * not readable) keep every other screen: the pin is the only thing that goes away.
 */
function registerAnswerPill(client: PluginClientContext): {
  stop(): void;
  focusedWorkspace?: FocusedWorkspaceStore;
  retainFeed(agentId: string): () => void;
} {
  // Both calls go through the client object. Today the host closes over its own install record
  // and never reads `this`, so this is only a cheap guard against a host that does.
  const host = client as unknown as {
    addComposerPill?: (input: unknown) => { update(patch: Record<string, unknown>): void; remove(): void };
    composers?: (selector: { focused: true } | { agentId: string }) => readonly unknown[];
  };
  if (typeof host.addComposerPill !== "function" || typeof host.composers !== "function") {
    warnOnce("missing-api", "Clear Chat answer pin is unavailable: this host has no composer pill API");
  }
  // Taking focus in the side tab can unset the focused composer. The dock, the pill and the
  // turn-speed composer item keep the same tail feed alive without a duplicate subscription.
  const feeds = new Map<string, { refs: number; stop(): void }>();
  const retainFeed = (agentId: string) => {
    let feed = feeds.get(agentId);
    if (!feed) {
      feed = { refs: 0, stop: startAnswerFeed({
        serverId: "", agentId, client: client.paseo, history: "tail",
      }).stop };
      feeds.set(agentId, feed);
    }
    feed.refs += 1;
    const retained = feed;
    return () => {
      if (--retained.refs !== 0) return;
      feeds.delete(agentId);
      retained.stop();
    };
  };
  if (typeof host.composers !== "function") return { stop() {}, retainFeed };
  const composers = (selector: { focused: true } | { agentId: string }) => host.composers!(selector);
  const addComposerPill = typeof host.addComposerPill === "function"
    ? (input: unknown) => host.addComposerPill!(input)
    : null;
  const focusListeners = new Set<() => void>();
  let focusedWorkspaceId: string | null = null;
  const publishFocusedWorkspace = (workspaceId: string | null) => {
    if (stopped || !focusListeners.size || focusedWorkspaceId === workspaceId) return;
    focusedWorkspaceId = workspaceId;
    for (const listener of focusListeners) listener();
  };

  /**
   * The card switch, in all three states the preferences can be in: still reading (wait, ask the
   * host for nothing), the read failed (the default is on: keep working and say so once), and
   * read (use the stored value). One predicate: the pill registration and the agent-list guard
   * must never disagree.
   */
  const showAnswerCard = () => {
    if (areEnhancerPreferencesReady()) return getEnhancerPreferences().showAnswerCard !== false;
    if (getEnhancerPreferencesError() === null) return false;
    warnOnce("preferences-failed", "Clear Chat answer pin keeps the default because the settings read failed");
    return getEnhancerPreferences().showAnswerCard !== false;
  };
  /** The receipt switch. While the settings are loading the pin asks for no receipt. */
  const showAnswerReceipt = () => {
    if (areEnhancerPreferencesReady()) return getEnhancerPreferences().showAnswerReceipt !== false;
    if (getEnhancerPreferencesError() === null) return false;
    return getEnhancerPreferences().showAnswerReceipt !== false;
  };
  const focusedComposer = (): unknown | null => {
    try { return composers({ focused: true })[0] ?? null; } catch { return null; }
  };
  // The agent list is only read when the composer in front is not the cached one, so typing
  // (which rebuilds the composer handle) costs no round trip. The first read also opens
  // `list({ subscribe })`: `handle.subscribe` only hears `agent_update` while that stream
  // is held on this same API object, and the host's own list does not feed the plugin's listeners.
  let agentStream: { release?: () => Promise<void> } | null = null;
  let agentStreamOpened = false;
  let streamEpoch = 0;
  let stopAgentEvents: (() => void) | null = null;
  const streamSeen = new Set<string>();
  // Filled once the maps below exist. Turning the card off drops listeners and
  // the cached status, so turning it on does not keep showing the old one.
  let stopAgentListeners: () => void = () => {};
  let clearCachedStatus: () => void = () => {};
  let statusNeedsRefresh = false;
  function releaseAgentStream(): void {
    streamEpoch += 1;
    agentStreamOpened = false;
    streamSeen.clear();
    statusNeedsRefresh = true;
    clearCachedStatus();
    stopAgentListeners();
    const stopEvents = stopAgentEvents;
    stopAgentEvents = null;
    if (stopEvents) stopEvents();
    const stream = agentStream;
    agentStream = null;
    if (stream?.release) void stream.release().catch(() => {});
  }
  const agentList = async (observeStatus: boolean): Promise<{ id: string; workspaceId: string }[]> => {
    const epoch = streamEpoch;
    const opening = observeStatus && !agentStreamOpened;
    try {
      const list = (client.paseo.agents as unknown as {
        list?: (options?: { subscribe: Record<string, never> }) => Promise<{
          entries?: readonly { agent?: { id?: string; workspaceId?: string; status?: string } }[];
          subscription?: { release?: () => Promise<void> };
        }>;
      }).list;
      const result = await list?.(opening ? { subscribe: {} } : undefined);
      if (stopped || epoch !== streamEpoch) {
        if (opening) void result?.subscription?.release?.().catch(() => {});
        return [];
      }
      if (opening) {
        agentStreamOpened = true;
        agentStream = result?.subscription ?? null;
        attachAgentEvents();
      }
      const entries = result?.entries ?? [];
      const found: { id: string; workspaceId: string }[] = [];
      for (const entry of entries) {
        const agent = entry.agent;
        if (agent?.id && agent.workspaceId) found.push({ id: agent.id, workspaceId: agent.workspaceId });
        if (observeStatus && agent?.id && typeof agent.status === "string") noteFromStream(agent.id, agent.status);
      }
      return found;
    } catch (error) {
      console.warn("Clear Chat answer pin could not list agents", error);
      return [];
    }
  };

  let cachedComposer: unknown = null;
  let cachedAgent: AnswerPillFocus | null = null;
  let cachedPillEpoch = -1;
  // A host that lists no agents must not be asked on every tick.
  let listRetryAt = 0;
  // A missed discovery can retry, but not on every normal directory lookup.
  let discoveryComposer: unknown = null;
  let discoveryRetryAt = 0;

  const rememberFocus = (composer: unknown, focus: AnswerPillFocus, forPill: boolean): AnswerPillFocus => {
    cachedComposer = composer;
    cachedAgent = focus;
    cachedPillEpoch = forPill ? streamEpoch : -1;
    listRetryAt = 0;
    discoveryComposer = null;
    return focus;
  };

  const matchUnansweredComposer = (composer: unknown): AnswerPillFocus | null => {
    // A child from a hidden workspace is absent from the normal directory. Its unanswered
    // row carries its own workspace separately while grouped, or directly once detached.
    for (const row of activeUnansweredBadgeSnapshot().rows) {
      const workspaceId = row.parent ? row.conversationWorkspaceId : row.workspaceId;
      if (!workspaceId) continue;
      try {
        if (composers({ agentId: row.agentId })[0] === composer) {
          return { workspaceId, agentId: row.agentId };
        }
      } catch { /* One unresolvable agent must not hide the others. */ }
    }
    return null;
  };

  const resolveFocusedAgent = async (forPill: boolean): Promise<AnswerPillFocus | null> => {
    let composer = focusedComposer();
    if (!composer) {
      cachedComposer = null;
      cachedAgent = null;
      discoveryComposer = null;
      return null;
    }
    // A screen-only match did not try to open the pill's status stream.
    if (cachedAgent && (!forPill || cachedPillEpoch === streamEpoch)) {
      if (composer === cachedComposer) return cachedAgent;
      try {
        if (composers({ agentId: cachedAgent.agentId })[0] === composer) {
          cachedComposer = composer;
          return cachedAgent;
        }
      } catch { /* Fall through to the agent list. */ }
    }
    if (Date.now() < listRetryAt) return null;
    if (composer !== cachedComposer) publishFocusedWorkspace(null);
    const agents = await agentList(forPill);
    if (stopped) return null;
    // The directory may arrive after focus changed. Match only the composer now in front.
    composer = focusedComposer();
    if (!composer) return null;
    for (const agent of agents) {
      try {
        if (composers({ agentId: agent.id })[0] === composer) {
          return rememberFocus(composer, { workspaceId: agent.workspaceId, agentId: agent.id }, forPill);
        }
      } catch { /* One unresolvable agent must not hide the others. */ }
    }
    const unanswered = matchUnansweredComposer(composer);
    if (unanswered) return rememberFocus(composer, unanswered, forPill);
    // The unanswered store is normally already scanning because the counts are on or the
    // "What I said" list is mounted. With the counts off and no list open it is paused, so a
    // child in a hidden workspace has no row above. Ask the shared store now, then at most
    // once a minute for the same unmatched composer in case a question arrives later.
    const store = forPill ? activeUnansweredBadgeStore() : null;
    if (store && (discoveryComposer !== composer || Date.now() >= discoveryRetryAt)) {
      discoveryComposer = composer;
      discoveryRetryAt = Date.now() + DISCOVERY_RETRY_MS;
      await store.discoverChildren();
      if (stopped || !showAnswerCard() || focusedComposer() !== composer) return null;
      const discovered = matchUnansweredComposer(composer);
      if (discovered) return rememberFocus(composer, discovered, forPill);
    }
    // The composer belongs to an agent the list does not carry (background or archived): the
    // pin stays away and the list is not read again on every tick.
    listRetryAt = Date.now() + LIST_RETRY_MS;
    if (forPill && agents.length) {
      warnOnce("no-match", "Clear Chat answer pin cannot match the focused composer to a listed agent");
    } else if (forPill) {
      warnOnce("empty-list", "Clear Chat answer pin found no agents on this host; retrying in the background");
    }
    cachedComposer = null;
    cachedAgent = null;
    return null;
  };

  const refreshFocusedAgent = async (): Promise<AnswerPillFocus | null> => {
    const forPill = addComposerPill !== null && showAnswerCard();
    if (!forPill) {
      releaseAgentStream();
      // A disabled pill does not read agents. An open waiting list can still use the
      // same lookup without opening the pill's stream or asking for a discovery scan.
      if (!focusListeners.size) {
        cachedComposer = null;
        cachedAgent = null;
        discoveryComposer = null;
        return null;
      }
    }
    const focus = await resolveFocusedAgent(forPill);
    publishFocusedWorkspace(focus?.workspaceId ?? null);
    return forPill ? focus : null;
  };

  const dock = addComposerPill ? registerAnswerDock(client, {
    enabled: showAnswerCard,
    isFocused: agentId => {
      const focused = focusedComposer();
      if (!focused) return false;
      try { return composers({ agentId })[0] === focused; } catch { return false; }
    },
    retainFeed,
  }) : null;
  const pill = addComposerPill ? createAnswerPill({
    focusedAgent: refreshFocusedAgent,
    register: addComposerPill,
    showAnswerCard,
    // The pin only needs the newest reply, so the feed reads the tail page first; `serverId`
    // only names the default client.
    startFeed: retainFeed,
    // Plugin messages, not resolved strings: the host re-resolves them on a language switch.
    // The button is at most 160 px wide with one line: a short label keeps the count and the
    // waited time visible, and the full name goes to the tooltip and screen readers.
    title: card => pillWaitCopy(card)?.title ?? messages.message("answerCard.pillTitle", { chosen: card.answeredCount, total: card.questionCount }),
    label: card => pillWaitCopy(card)?.label ?? messages.message("answerCard.pillLabel", { chosen: card.answeredCount, total: card.questionCount }),
    waitBucket: card => card.hostQueue ? null : waitBucket(card.at),
    content: dock?.Content ?? AnswerPillContent,
    cardIcon: dock?.Icon,
    isDocked: dock?.isDocked,
    showAnswerReceipt,
    receiptLabel: receipt => pillReceiptCopy(receipt).label,
    receiptTitle: receipt => pillReceiptCopy(receipt).title,
    answeredLabel: () => messages.message("answerCard.followupAnswered"),
    subscribe: listener => {
      const stopSessions = subscribeOptionSession(listener);
      const stopQueueSupport = subscribeAnswerQueueSupport(listener);
      const stopPreferences = subscribeEnhancerPreferences(listener);
      const stopDock = dock?.subscribe(listener);
      const stopUnanswered = subscribeUnansweredBadgeStore(() => {
        if (cachedAgent) return;
        const composer = focusedComposer();
        if (!composer || !matchUnansweredComposer(composer)) return;
        // A matching row is new information even if the last attempt backed off.
        listRetryAt = 0;
        listener();
      });
      return () => { stopSessions(); stopQueueSupport(); stopPreferences(); stopUnanswered(); stopDock?.(); };
    },
    agentStatus: watchAgentStatus,
    queueSupported: agentId => {
      const agent = composerQueueAgent(agentId);
      void checkAnswerQueueSupport(agent);
      return canQueueAnswer(agent);
    },
    agentActivity: watchAgentActivity,
  }) : null;

  // `useAgent` is React-only. The pin reads the same status from the agent handle, and
  // only after `list({ subscribe })` is open do those listeners see idle become running.
  // A focus change drops the cached string and always refreshes; an unknown status
  // leaves the button visible until that refresh answers.
  const agentStatuses = new Map<string, string>();
  const agentActivities = new Map<string, string>();
  const agentHandles = new Map<string, AgentStatusHandle>();
  const agentListeners = new Map<string, () => void>();
  stopAgentListeners = () => {
    for (const stop of agentListeners.values()) stop();
    agentListeners.clear();
    agentHandles.clear();
  };
  clearCachedStatus = () => { agentStatuses.clear(); agentActivities.clear(); };
  let watchedAgentId: string | null = null;
  let refreshGeneration = 0;
  interface AgentStatusSnapshot {
    readonly status?: string | null;
    readonly lastActivityAt?: string | null;
    readonly archivedAt?: string | null;
  }
  type AgentStatusUpdate = Extract<PaseoAgentUpdate, { kind: "remove" }>
    | { kind: "upsert"; agent: AgentStatusSnapshot & { id: string } };
  interface AgentStatusHandle {
    readonly status?: string | null;
    readonly lastActivityAt?: string | null;
    current?: () => AgentStatusSnapshot | null;
    refresh?: () => Promise<{ agent?: AgentStatusSnapshot } | null>;
    subscribe?: (handler: (update: AgentStatusUpdate) => void) => () => void;
  }
  function handleFor(agentId: string): AgentStatusHandle | null {
    if (agentHandles.has(agentId)) return agentHandles.get(agentId)!;
    let handle: AgentStatusHandle | null = null;
    try { handle = client.paseo.agents.ref(agentId) as AgentStatusHandle; } catch { handle = null; }
    if (handle) agentHandles.set(agentId, handle);
    return handle;
  }
  function rememberStatus(agentId: string, status: string, lastActivityAt?: string | null, archivedAt?: string | null): void {
    // The SDK's plugin snapshot does not carry archive state. Use the bound handle and raw stream.
    noteComposerAnswerStatus(agentId, status, archivedAt === undefined ? undefined : archivedAt !== null);
    let changed = false;
    if (agentStatuses.get(agentId) !== status) {
      agentStatuses.set(agentId, status);
      changed = true;
    }
    if (typeof lastActivityAt === "string" && agentActivities.get(agentId) !== lastActivityAt) {
      agentActivities.set(agentId, lastActivityAt);
      changed = true;
    }
    if (changed && agentId === watchedAgentId) void pill?.refresh();
  }
  function noteFromStream(agentId: string, status: string, lastActivityAt?: string | null, archivedAt?: string | null): void {
    streamSeen.add(agentId);
    rememberStatus(agentId, status, lastActivityAt, archivedAt);
  }
  function attachAgentEvents(): void {
    if (stopAgentEvents) return;
    const subscribe = (client.paseo.agents as unknown as {
      subscribe?: (handler: (update: AgentStatusUpdate) => void) => () => void;
    }).subscribe;
    if (!subscribe) return;
    try {
      const stop = subscribe(update => {
        if (update?.kind === "upsert" && update.agent?.id && typeof update.agent.status === "string") {
          noteFromStream(update.agent.id, update.agent.status, update.agent.lastActivityAt, update.agent.archivedAt);
        } else if (update?.kind === "remove") {
          noteFromStream(update.agentId, "closed");
        }
      });
      if (typeof stop === "function") stopAgentEvents = stop;
    } catch { /* The handle subscription still hears the focused agent. */ }
  }
  function watchAgentStatus(agentId: string): string | null {
    const switched = watchedAgentId !== agentId || statusNeedsRefresh;
    statusNeedsRefresh = false;
    watchedAgentId = agentId;
    const handle = handleFor(agentId);
    if (handle && !agentListeners.has(agentId)) {
      try {
        const stop = handle.subscribe?.(update => {
          // Keep this listener after the reader leaves, so a running update in the
          // background is already stored when they come back.
          if (update?.kind === "remove") noteFromStream(agentId, "closed");
          else if (typeof update?.agent?.status === "string") noteFromStream(agentId, update.agent.status, update.agent.lastActivityAt, update.agent.archivedAt);
        });
        if (typeof stop === "function") agentListeners.set(agentId, stop);
      } catch { /* refresh below still answers when the stream has not. */ }
    }
    // The receipt needs the host's activity time as well as the status; a handle that is
    // already open answers both without a round trip.
    let current: AgentStatusSnapshot | null = null;
    try { current = handle?.current?.() ?? null; } catch { current = null; }
    if (typeof current?.status === "string") rememberStatus(agentId, current.status, current.lastActivityAt, current.archivedAt);
    if (switched && !streamSeen.has(agentId)) {
      refreshGeneration += 1;
      const generation = refreshGeneration;
      if (handle?.refresh) {
        void handle.refresh().then(result => {
          if (watchedAgentId !== agentId || refreshGeneration !== generation || streamSeen.has(agentId)) return;
          let snapshot: AgentStatusSnapshot | null = null;
          try { snapshot = result?.agent ?? handle?.current?.() ?? null; } catch { snapshot = null; }
          if (typeof snapshot?.status === "string") rememberStatus(agentId, snapshot.status, snapshot.lastActivityAt, snapshot.archivedAt);
        }).catch(() => {});
      }
    }
    return agentStatuses.get(agentId) ?? null;
  }
  /** The same snapshot the receipt follows: host status plus its last activity. */
  function watchAgentActivity(agentId: string): { status: string | null; lastActivityAt: number | null } {
    return {
      status: agentStatuses.get(agentId) ?? null,
      lastActivityAt: lastActivityTime(agentActivities.get(agentId)),
    };
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let ticking = false;
  const tick = async () => {
    if (stopped || ticking) return;
    ticking = true;
    try {
      await (pill?.refresh() ?? refreshFocusedAgent());
    } finally {
      ticking = false;
    }
    if (stopped || (!pill && !focusListeners.size)) return;
    timer = setTimeout(() => {
      timer = null;
      void tick();
    }, FOCUS_POLL_MS);
    // A pending timer must not keep a test process (or a quitting app) alive.
    (timer as unknown as { unref?: () => void }).unref?.();
  };
  if (pill) void tick();

  return {
    retainFeed,
    focusedWorkspace: {
      getSnapshot: () => focusedWorkspaceId,
      subscribe(listener) {
        focusListeners.add(listener);
        if (pill) void pill.refresh();
        else if (timer === null) void tick();
        return () => {
          focusListeners.delete(listener);
          if (focusListeners.size) return;
          focusedWorkspaceId = null;
          if (!pill && timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
        };
      },
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      focusListeners.clear();
      focusedWorkspaceId = null;
      for (const stop of agentListeners.values()) stop();
      agentListeners.clear();
      agentStatuses.clear();
      watchedAgentId = null;
      releaseAgentStream();
      pill?.stop();
      dock?.stop();
    },
  };
}
