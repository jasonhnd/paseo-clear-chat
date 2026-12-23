import React, { useCallback, useEffect, useSyncExternalStore } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { ViewStyle } from "react-native";
import { useAgent, useTranslation } from "@getpaseo/plugin/client";
import type {
  PluginAgentPanelProps, PluginButtonContentProps, PluginButtonIconProps,
  PluginClientContext, PluginWorkspaceLayout, PluginWorkspaceLayoutState,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { currentPillCard, useCurrentPillCard, type AnswerPillFocus } from "../answer-pill";
import { composerQueueAgent, getOptionSessionAt, subscribeOptionSession } from "../option-session";
import { checkAnswerQueueSupport, useAnswerQueueSupport } from "../host-answer-queue";
import { subscribeEnhancerPreferences, useEnhancerPreferences } from "../preferences";
import { messages } from "../messages";
import { AnswerPillContent } from "./answer-pill-content";
import { OptionCard } from "./option-card";
import { buildThemeTokens } from "./theme-tokens";
import { isTextEditor } from "./web-focus";

const PANEL_ID = "answer-card";
const RESTORE_RETRY_MS = 250;
const RESTORE_RETRY_WINDOW_MS = 10_000;
const RESTORE_CARD_WAIT_MS = 3_000;
const DOCK_CHOICE_STORAGE_KEY = "paseo/clear-chat/answer-dock/v1";
const DOCK_CHOICE_LIMIT = 200;
const PENDING_CLOSE_MS = 2_000;
const MANUAL_DOCK_RETRY_MS = 50;

interface DockedCard extends AnswerPillFocus {
  at: number;
  replyText: string;
  layout: PluginWorkspaceLayout;
  tabId: string;
  takeOpenFocus(): boolean;
  stopWatching(): void;
  releaseFeed?: () => void;
}

interface OpenPopover {
  close(): void;
  keepingCard: boolean;
}

function chatPane(state: PluginWorkspaceLayoutState, agentId: string): string | undefined {
  return state.panes.find(pane => state.tabs.some(tab => tab.id === pane.activeTabId && (
    (tab.panelId === "paseo/agent" && tab.params.agentId === agentId)
    || (tab.panelId === "paseo/subagent" && tab.params.subagentId === agentId)
  )))?.id;
}

// True when another main pane is currently showing a conversation other than this one.
function showsOtherConversation(state: PluginWorkspaceLayoutState, chat: string, agentId: string): boolean {
  return state.panes.some(pane => {
    if (pane.kind !== "main" || pane.id === chat) return false;
    const tab = state.tabs.find(item => item.id === pane.activeTabId);
    if (!tab) return false;
    const owner = tab.panelId === "paseo/agent" ? tab.params.agentId
      : tab.panelId === "paseo/subagent" ? tab.params.subagentId : undefined;
    return typeof owner === "string" && owner !== agentId;
  });
}

// Wide native layouts can show Explorer, but only wide web layouts support workspace splits.
const supportsDocking = (layout: PluginButtonContentProps["layout"]) => layout?.compact === false && layout.platform === "web";

type FocusablePillButton = { focus?(options?: { preventScroll?: boolean }): void };

type PillDomNode = {
  closest?: (selector: string) => unknown;
  parentElement?: unknown;
  getAttribute?: (name: string) => string | null;
  querySelector?: (selector: string) => unknown;
  tagName?: string;
  tabIndex?: number;
  isContentEditable?: boolean;
  focus?: (options?: { preventScroll?: boolean }) => void;
};

const EDITABLE_SELECTOR = 'input, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';

function isEditableElement(node: PillDomNode): boolean {
  const tagName = typeof node.tagName === "string" ? node.tagName.toUpperCase() : "";
  if (tagName === "INPUT" || tagName === "TEXTAREA") return true;
  if (node.isContentEditable === true) return true;
  if (node.getAttribute?.("role") === "textbox") return true;
  const editable = node.getAttribute?.("contenteditable");
  return editable !== undefined && editable !== null && editable !== "false";
}

function isFocusablePillButton(node: unknown): node is PillDomNode & FocusablePillButton {
  if (!node || typeof node !== "object") return false;
  const candidate = node as PillDomNode;
  if (typeof candidate.focus !== "function") return false;
  if (isEditableElement(candidate)) return false;
  if (typeof candidate.querySelector === "function" && candidate.querySelector(EDITABLE_SELECTOR)) return false;
  return true;
}

// The host wraps a composer pill's plugin icon in its own button, and the plugin has no
// handle to that button. After Undock the icon mounts again inside the pill: follow the DOM
// from the icon's node to the enclosing button so focus returns to the answer button.
function pillButtonFrom(node: unknown): FocusablePillButton | null {
  let current = node as PillDomNode | null;
  const fromClosest = current?.closest?.('[role="button"],button');
  if (isFocusablePillButton(fromClosest)) return fromClosest;
  while (current) {
    const role = current.getAttribute?.("role");
    if (role === "button" || current.tagName === "BUTTON" || (typeof current.tabIndex === "number" && current.tabIndex >= 0)) {
      if (isFocusablePillButton(current)) return current;
    }
    current = current.parentElement as PillDomNode | null;
  }
  return null;
}

/** Presentation only. The answer session and its draft, hold and sender do not belong to a tab. */
export function registerAnswerDock(client: PluginClientContext, deps: {
  enabled(): boolean;
  isFocused(agentId: string): boolean;
  retainFeed(agentId: string): () => void;
}) {
  if (typeof client.addAgentPanel !== "function" || typeof client.workspaceLayout !== "function") return null;

  const active = new Map<string, DockedCard>();
  // An entry is written only after opt-in. Its timestamp prevents the same reply from
  // reopening on close or resize. A stored opt-in lets later cards dock on this client.
  const handled = new Map<string, number>();
  const popovers = new Map<string, Set<OpenPopover>>();
  const listeners = new Set<() => void>();
  const restoredTabRetries = new Set<() => void>();
  const autoDockRetries = new Set<() => void>();
  // One ten second retry window per conversation and card, kept across effect reruns.
  const autoDockDeadlines = new Map<string, { at: number; deadline: number }>();
  // A close is applied by the host after the call returns. Opening the same panel and conversation
  // again before that lands reuses the tab id and the late close removes the new tab.
  const pendingCloses = new Map<string, { tabId: string; at: number }>();
  // A manual Dock press waits for a pending close at a short interval until the old tab
  // is gone, the reader cancels, or the two second wait runs out.
  const manualDockRetries = new Map<string, () => void>();
  const pendingPillFocus = new Set<string>();
  let stopped = false;
  const key = ({ workspaceId, agentId }: AnswerPillFocus) => JSON.stringify([workspaceId, agentId]);
  const cancelManualDock = (id: string) => manualDockRetries.get(id)?.();
  // Opt-in dock choices live in this browser's storage, one per conversation (the same
  // workspace and conversation pair as the in-memory table). A missing, unreadable or
  // broken record means no conversation is remembered, and no failure here reaches the page.
  const remembered = new Map<string, { workspaceId: string; agentId: string; at: number }>();
  let choicesLoaded = false;
  let choicesRaw: string | null = null;
  const dockStorage = (): Storage | undefined => {
    try {
      const candidate = globalThis as typeof globalThis & { localStorage?: Storage };
      return candidate.localStorage ?? undefined;
    } catch { return undefined; }
  };
  const pruneChoices = () => {
    if (remembered.size <= DOCK_CHOICE_LIMIT) return;
    const entries = [...remembered.entries()].sort((left, right) => left[1].at - right[1].at);
    for (const [id] of entries.slice(0, remembered.size - DOCK_CHOICE_LIMIT)) remembered.delete(id);
  };
  const writeChoices = () => {
    const storage = dockStorage();
    if (!storage) return;
    const raw = JSON.stringify({ version: 1, choices: [...remembered.values()].map(entry => ({ ...entry })) });
    try {
      storage.setItem(DOCK_CHOICE_STORAGE_KEY, raw);
      choicesRaw = raw;
      choicesLoaded = true;
    } catch { /* Storage full or unavailable: this page keeps its choice in memory. */ }
  };
  const syncChoices = () => {
    const storage = dockStorage();
    if (!storage) return;
    let raw: string | null;
    try { raw = storage.getItem(DOCK_CHOICE_STORAGE_KEY); } catch { return; }
    if (typeof raw !== "string") raw = null;
    if (choicesLoaded && raw === choicesRaw) return;
    choicesLoaded = true;
    choicesRaw = raw;
    remembered.clear();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as { choices?: unknown } | null;
      if (!parsed || !Array.isArray(parsed.choices)) return;
      for (const entry of parsed.choices) {
        if (!entry || typeof entry !== "object") continue;
        const record = entry as Record<string, unknown>;
        const { workspaceId, agentId, at } = record;
        if (typeof workspaceId !== "string" || !workspaceId) continue;
        if (typeof agentId !== "string" || !agentId) continue;
        if (typeof at !== "number" || !Number.isFinite(at)) continue;
        const id = key({ workspaceId, agentId });
        const previous = remembered.get(id);
        if (!previous || at > previous.at) remembered.set(id, { workspaceId, agentId, at });
      }
      pruneChoices();
    } catch { /* A corrupt record is treated as no remembered choice. */ }
  };
  const isRemembered = (focus: AnswerPillFocus) => {
    syncChoices();
    return remembered.has(key(focus));
  };
  const remember = (focus: AnswerPillFocus) => {
    syncChoices();
    remembered.set(key(focus), { workspaceId: focus.workspaceId, agentId: focus.agentId, at: Date.now() });
    pruneChoices();
    writeChoices();
  };
  const forget = (focus: AnswerPillFocus) => {
    syncChoices();
    cancelManualDock(key(focus));
    if (remembered.delete(key(focus))) writeChoices();
  };
  const notify = () => listeners.forEach(listener => listener());
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const lookup = (workspaceId: string) => {
    if (stopped) return null;
    try {
      const layout = client.workspaceLayout(workspaceId);
      return layout && typeof layout.open === "function" && typeof layout.close === "function"
        && typeof layout.get === "function" && typeof layout.subscribe === "function" ? layout : null;
    } catch { return null; }
  };
  const closeTab = (layout: PluginWorkspaceLayout | null, tabId: string) => {
    if (!layout) return false;
    try { layout.close(tabId); return true; } catch { return false; }
  };
  const release = (dock: DockedCard, close: boolean) => {
    if (active.get(dock.workspaceId) !== dock) return;
    active.delete(dock.workspaceId);
    dock.stopWatching();
    cancelManualDock(key(dock));
    if (close) {
      if (closeTab(dock.layout, dock.tabId)) {
        pendingCloses.set(dock.workspaceId, { tabId: dock.tabId, at: Date.now() });
      }
    }
    dock.releaseFeed?.();
    notify();
  };
  const isTogether = (state: PluginWorkspaceLayoutState, dock: DockedCard): boolean => {
    const chat = chatPane(state, dock.agentId);
    return !!chat && state.panes.some(pane => pane.kind === "main" && pane.id !== chat && pane.activeTabId === dock.tabId);
  };
  const checkLayout = (dock: DockedCard) => {
    try {
      const state = dock.layout.get();
      if (!state.tabs.some(tab => tab.id === dock.tabId)) release(dock, false);
      else if (!isTogether(state, dock)) release(dock, true);
    } catch { release(dock, true); }
  };
  const checkCards = () => {
    for (const dock of active.values()) {
      if (!deps.enabled() || currentPillCard(dock.agentId)?.at !== dock.at
        || getOptionSessionAt(dock.agentId, dock.at)?.replyText !== dock.replyText) release(dock, true);
    }
  };

  function open(focus: AnswerPillFocus, at: number, status: string | null, closePopover?: () => void, auto = false): "opened" | "blocked" | "unavailable" | "skipped" | "waiting" {
    if (!deps.enabled() || active.get(focus.workspaceId)?.agentId === focus.agentId
      || currentPillCard(focus.agentId, status)?.at !== at) return "skipped";
    // A retry can outlive the stored choice: read it again before opening and leave it cleared.
    if (auto && !isRemembered(focus)) return "skipped";
    const session = getOptionSessionAt(focus.agentId, at);
    const layout = lookup(focus.workspaceId);
    if (!session) return "skipped";
    if (!layout) return "unavailable";
    let dock: DockedCard | undefined;
    try {
      const state = layout.get();
      const chat = chatPane(state, focus.agentId);
      if (!chat) return "unavailable";
      const pending = pendingCloses.get(focus.workspaceId);
      if (pending) {
        if (Date.now() - pending.at > PENDING_CLOSE_MS || !state.tabs.some(tab => tab.id === pending.tabId)) {
          pendingCloses.delete(focus.workspaceId);
        } else {
          return "waiting";
        }
      }
      // An automatic open must not cover another conversation already shown in the other pane.
      // The card stays in the composer pill, the remembered choice is kept, and the next card
      // is judged again. A manual Dock press keeps its original placement.
      if (auto && showsOtherConversation(state, chat, focus.agentId)) {
        handled.set(key(focus), at);
        return "blocked";
      }
      // The host's remembered side pane may already be showing this conversation.
      const other = state.panes.find(pane => pane.kind === "main" && pane.id !== chat);
      // The layout open or popover close can move DOM focus before the dock commits.
      let focusPending = !isTextEditor(globalThis.document?.activeElement);
      const { tabId } = layout.open({ panelId: PANEL_ID, params: { agentId: focus.agentId } }, {
        placement: other ? { type: "pane", paneId: other.id } : { type: "beside" },
      });
      const next: DockedCard = {
        ...focus, at, replyText: session.replyText, layout, tabId, stopWatching: () => {},
        takeOpenFocus() {
          if (!focusPending || active.get(focus.workspaceId) !== next) return false;
          focusPending = false;
          return true;
        },
      };
      dock = next;
      // A touch tablet or a workspace with no room for another split may accept the request
      // in the chat's own pane. Undo that open and leave the composer card available. An
      // automatic attempt stops here for this card; a manual press keeps its failure state.
      if (!isTogether(layout.get(), dock)) {
        closeTab(layout, tabId);
        if (auto) {
          handled.set(key(focus), at);
          return "skipped";
        }
        return "unavailable";
      }
      dock.stopWatching = layout.subscribe(() => checkLayout(next));
      dock.releaseFeed = deps.retainFeed(focus.agentId);
      const close = new Set(Array.from(popovers.get(key(focus)) ?? [], popover => popover.close));
      if (closePopover) close.add(closePopover);
      for (const fn of close) fn();
      const previous = active.get(focus.workspaceId);
      if (previous) release(previous, true);
      active.set(focus.workspaceId, dock);
      handled.set(key(focus), at);
      remember(focus);
      notify();
      return "opened";
    } catch {
      if (dock) {
        dock.stopWatching();
        dock.releaseFeed?.();
        closeTab(layout, dock.tabId);
        if (auto) {
          handled.set(key(focus), at);
          return "skipped";
        }
      }
      return "unavailable";
    }
  }

  // A manual press that met a tab still closing keeps its control on the card and asks
  // again at a short interval. The retry stops once the old tab is gone and the open
  // lands, gives up after two seconds, and stops when the card, the conversation, the
  // plugin or the reader cancels it. The host's rejection is still reported as a failure.
  const scheduleManualDock = (
    focus: AnswerPillFocus,
    at: number,
    readStatus: () => string | null,
    closePopover: () => void,
    onUnavailable: () => void,
  ) => {
    const id = key(focus);
    cancelManualDock(id);
    const deadline = Date.now() + PENDING_CLOSE_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
      if (manualDockRetries.get(id) === finish) manualDockRetries.delete(id);
    };
    const tick = () => {
      timer = undefined;
      if (done) return;
      if (stopped || !deps.enabled() || !deps.isFocused(focus.agentId)) { finish(); return; }
      const status = readStatus();
      if (currentPillCard(focus.agentId, status)?.at !== at) { finish(); return; }
      const result = open(focus, at, status, closePopover);
      if (result === "waiting") {
        if (Date.now() + MANUAL_DOCK_RETRY_MS <= deadline) {
          timer = setTimeout(tick, MANUAL_DOCK_RETRY_MS);
          return;
        }
        finish();
        return;
      }
      finish();
      if (result === "unavailable") onUnavailable();
    };
    manualDockRetries.set(id, finish);
    timer = setTimeout(tick, MANUAL_DOCK_RETRY_MS);
    return finish;
  };

  function DockPillIcon(props: PluginButtonIconProps) {
    const agentId = props.context === "agent" ? props.agentId : "";
    const { workspaceId } = props;
    const canSplit = supportsDocking(props.layout);
    const card = useCurrentPillCard(agentId);
    const status = useAgent(agentId, agent => agent.status) ?? null;
    useEffect(() => {
      const id = key({ workspaceId, agentId });
      const clearDeadline = () => {
        const stored = autoDockDeadlines.get(id);
        if (stored && (!card || stored.at === card.at)) autoDockDeadlines.delete(id);
      };
      if (!agentId || !card || !deps.isFocused(agentId) || !deps.enabled() || currentPillCard(agentId, status)?.at !== card.at) {
        if (!card) clearDeadline();
        return;
      }
      const focus = { workspaceId, agentId };
      const previous = handled.get(id);
      if (previous !== undefined && card.at <= previous) { clearDeadline(); return; }
      // A conversation that opted in docks its later cards. On a fresh page load the
      // stored choice also docks the card that is current at that load, once.
      if (!isRemembered(focus)) {
        if (previous !== undefined) handled.set(id, card.at);
        clearDeadline();
        return;
      }
      // Observing the pill gives us the current host breakpoint without opening any UI.
      // Leave the reply in the pill if the layout is narrow or an open popover is keeping a card.
      if (!canSplit || Array.from(popovers.get(id) ?? []).some(popover => popover.keepingCard)) {
        handled.set(id, card.at);
        clearDeadline();
        return;
      }
      // One ten second window per card, even when the agent status re-runs this effect.
      let record = autoDockDeadlines.get(id);
      if (!record || record.at !== card.at) {
        autoDockDeadlines.delete(id);
        record = { at: card.at, deadline: Date.now() + RESTORE_RETRY_WINDOW_MS };
        autoDockDeadlines.set(id, record);
        while (autoDockDeadlines.size > DOCK_CHOICE_LIMIT) {
          const oldest = autoDockDeadlines.keys().next().value;
          if (oldest === undefined || oldest === id) break;
          autoDockDeadlines.delete(oldest);
        }
      }
      const deadline = record.deadline;
      const attempt = () => {
        const result = open(focus, card.at, status, undefined, true);
        return result !== "unavailable" && result !== "waiting";
      };
      if (attempt()) { clearDeadline(); return; }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cancel = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        autoDockRetries.delete(cancel);
      };
      const retry = () => {
        if (stopped || Date.now() + RESTORE_RETRY_MS > deadline) {
          handled.set(id, card.at);
          clearDeadline();
          cancel();
          return;
        }
        timer = setTimeout(() => {
          timer = undefined;
          if (stopped || attempt()) { clearDeadline(); cancel(); return; }
          retry();
        }, RESTORE_RETRY_MS);
        autoDockRetries.add(cancel);
      };
      retry();
      return cancel;
    }, [agentId, workspaceId, card?.at, canSplit, status]);
    const returnFocusToPill = useCallback((node: View | null) => {
      if (!node || !agentId) return;
      const id = key({ workspaceId, agentId });
      if (!pendingPillFocus.has(id)) return;
      pendingPillFocus.delete(id);
      const button = pillButtonFrom(node);
      try { button?.focus?.({ preventScroll: true }); } catch { /* The host may have detached the pill. */ }
    }, [agentId, workspaceId]);
    return <View ref={returnFocusToPill}><Icon name="ListChecks" size={props.size} color={props.color} /></View>;
  }

  function DockablePillContent(props: PluginButtonContentProps) {
    const { workspaceId, close } = props;
    const agentId = props.context === "agent" ? props.agentId : "";
    const id = key({ workspaceId, agentId });
    const closeRef = React.useRef(close);
    closeRef.current = close;
    const popover = React.useMemo<OpenPopover>(() => ({
      close: () => { cancelManualDock(id); closeRef.current(); }, keepingCard: false,
    }), [id]);
    const onKeepingCardChange = useCallback((keeping: boolean) => { popover.keepingCard = keeping; }, [popover]);
    const read = useCallback(() => active.get(workspaceId)?.agentId === agentId, [workspaceId, agentId]);
    const docked = useSyncExternalStore(subscribe, read, read);
    const [failed, setFailed] = React.useState(false);
    const layout = agentId && !docked && !failed && supportsDocking(props.layout) ? lookup(workspaceId) : null;
    const watchLayout = useCallback((listener: () => void) => layout?.subscribe(listener) ?? (() => {}), [layout]);
    const readChat = useCallback(() => {
      try { return layout ? chatPane(layout.get(), agentId) : undefined; } catch { return undefined; }
    }, [layout, agentId]);
    const chat = useSyncExternalStore(watchLayout, readChat, readChat);
    const status = useAgent(agentId, agent => agent.status) ?? null;
    const statusRef = React.useRef(status);
    statusRef.current = status;
    const manualDockCancel = React.useRef<(() => void) | null>(null);
    useEffect(() => () => {
      manualDockCancel.current?.();
      manualDockCancel.current = null;
    }, [agentId, workspaceId]);
    useEffect(() => {
      if (!agentId || docked) return;
      const openPopovers = popovers.get(id) ?? new Set();
      openPopovers.add(popover);
      popovers.set(id, openPopovers);
      return () => {
        openPopovers.delete(popover);
        if (openPopovers.size === 0) popovers.delete(id);
      };
    }, [agentId, id, popover, docked]);
    if (docked) return null;
    const onDock = chat ? (at: number) => {
      const result = open({ workspaceId, agentId }, at, status, popover.close);
      if (result === "unavailable") setFailed(true);
      else if (result === "waiting") {
        manualDockCancel.current = scheduleManualDock(
          { workspaceId, agentId }, at, () => statusRef.current, popover.close, () => setFailed(true),
        );
      }
    } : undefined;
    return <AnswerPillContent {...props} onDock={onDock} onKeepingCardChange={onKeepingCardChange} />;
  }

  function DockPanel(props: PluginAgentPanelProps) {
    const { workspaceId, params: { agentId }, tab: { id } } = props;
    const { t } = useTranslation(messages);
    const read = useCallback(() => active.get(workspaceId), [workspaceId]);
    const dock = useSyncExternalStore(subscribe, read, read);
    const preferences = useEnhancerPreferences();
    const tokens = React.useMemo(() => buildThemeTokens(props.theme.colors, preferences), [props.theme, preferences]);
    const status = useAgent(agentId, agent => agent.status) ?? null;
    const card = useCurrentPillCard(agentId);
    const canSplit = supportsDocking(props.layout);
    const currentAt = card && currentPillCard(agentId, status)?.at === card.at ? card.at : null;
    const ownsTab = dock?.tabId === id && dock.agentId === agentId;
    const queueAgent = ownsTab && status === "running" ? composerQueueAgent(agentId) : null;
    const queueSupported = useAnswerQueueSupport(queueAgent, status === "running");
    const visible = ownsTab && canSplit && currentAt === dock.at;
    const [focusRing, setFocusRing] = React.useState(false);
    const restoredSince = React.useRef<{ id: string; at: number } | null>(null);
    if (!restoredSince.current || restoredSince.current.id !== id) restoredSince.current = { id, at: Date.now() };
    const mountedAt = restoredSince.current.at;
    useEffect(() => {
      if (visible) return;
      const current = active.get(workspaceId);
      if (current?.tabId === id && current.agentId === agentId) {
        if (ownsTab && queueAgent && !queueSupported && canSplit && currentPillCard(agentId)?.at === current.at) {
          let cancelled = false;
          void checkAnswerQueueSupport(queueAgent).then(supported => { if (!cancelled && !supported) release(current, true); });
          return () => { cancelled = true; };
        }
        if (ownsTab) release(current, true);
        return;
      }
      // A restored tab is not an opt-in. Without a remembered dock choice it closes as soon
      // as the layout shows it, as before. A remembered conversation waits for its card for
      // at most three seconds and then closes; a later card docks again through the stored
      // choice. The layout retry window stays at ten seconds, and the host reuses an open
      // tab for the same panel and conversation, so keeping it opens no second tab.
      const deadline = mountedAt + RESTORE_RETRY_WINDOW_MS;
      const cardDeadline = mountedAt + RESTORE_CARD_WAIT_MS;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cancelRetry = () => {
        clearTimeout(timer);
        restoredTabRetries.delete(cancelRetry);
      };
      const retry = () => {
        if (stopped || Date.now() + RESTORE_RETRY_MS > deadline) return;
        timer = setTimeout(() => {
          restoredTabRetries.delete(cancelRetry);
          checkRestored();
        }, RESTORE_RETRY_MS);
        restoredTabRetries.add(cancelRetry);
      };
      const closeRestored = (layout: PluginWorkspaceLayout | null) => {
        try {
          if (layout?.get().tabs.some(tab => tab.id === id) && closeTab(layout, id)) return;
        } catch { /* The layout can still be loading. */ }
        retry();
      };
      const checkRestored = () => {
        if (stopped || Date.now() > deadline) return;
        if (active.get(workspaceId)?.tabId === id) return;
        const other = active.get(workspaceId);
        const layout = lookup(workspaceId);
        if (!layout) { retry(); return; }
        let present = false;
        try { present = layout.get().tabs.some(tab => tab.id === id); } catch { present = false; }
        if (!present) { retry(); return; }
        if (other) { closeRestored(layout); return; }
        if (!deps.enabled() || !isRemembered({ workspaceId, agentId })) { closeRestored(layout); return; }
        if (currentAt !== null) {
          if (!canSplit) { closeRestored(layout); return; }
          const result = open({ workspaceId, agentId }, currentAt, status, undefined, true);
          if (active.get(workspaceId)?.tabId === id) return;
          if (result === "waiting") { retry(); return; }
          closeRestored(layout);
          return;
        }
        if (Date.now() >= cardDeadline) { closeRestored(layout); return; }
        retry();
      };
      checkRestored();
      return cancelRetry;
    }, [workspaceId, agentId, id, ownsTab, visible, queueAgent, queueSupported, canSplit, currentAt, status]);
    if (!visible) return null;
    const openAgent = () => {
      if (props.navigation?.openAgent) {
        props.navigation.openAgent({ agentId, serverId: props.host.id });
        return;
      }
      // The conversation is already open beside this dock on hosts without navigation.
      const state = dock.layout.get();
      const paneId = chatPane(state, agentId);
      const chatTab = state.panes.find(pane => pane.id === paneId)?.activeTabId;
      if (chatTab) dock.layout.focus?.(chatTab);
    };
    // The panel's Undock control cancels the conversation's remembered dock choice; the
    // card returns to the composer pill with its draft, and focus returns to that pill.
    const undock = () => {
      cancelManualDock(key({ workspaceId, agentId }));
      const current = active.get(workspaceId);
      if (current?.tabId !== id || current.agentId !== agentId) return;
      if (Platform.OS === "web") pendingPillFocus.add(key({ workspaceId, agentId }));
      forget({ workspaceId, agentId });
      release(current, true);
    };
    const undockStyle = (Platform.OS === "web" ? {
      minHeight: 28, justifyContent: "center" as const, paddingHorizontal: 8,
      outlineStyle: focusRing ? "solid" as const : "none" as const, outlineWidth: 2, outlineOffset: -2, outlineColor: tokens.accent,
    } : { minHeight: 28, justifyContent: "center" as const, paddingHorizontal: 8 }) as unknown as ViewStyle;
    return <View testID="answer-dock" style={{ flex: 1, minHeight: 0, width: "100%", maxWidth: 420, alignSelf: "center", padding: 8 }}>
      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <Pressable testID="answer-dock-undock" accessibilityRole="button" accessibilityLabel={t("answerCard.dockCancel")} onPress={undock}
          onFocus={() => setFocusRing(true)} onBlur={() => setFocusRing(false)} style={undockStyle}>
          <Text style={{ color: tokens.accent, fontFamily: tokens.fontUi, fontSize: tokens.fs(13) }}>{t("answerCard.dockCancel")}</Text>
        </Pressable>
      </View>
      <OptionCard key={dock.at} agentId={agentId} serverId={props.host.id} at={dock.at} tokens={tokens} surface="dock" takeDockOpenFocus={dock.takeOpenFocus} openAgent={openAgent} />
    </View>;
  }

  let remove: () => void;
  try {
    remove = client.addAgentPanel({ id: PANEL_ID, title: messages.message("answerCard.dockTitle"), icon: "ListChecks", locations: ["workspace"], Component: DockPanel });
  } catch { return null; }
  const stopSessions = subscribeOptionSession(checkCards);
  const stopPreferences = subscribeEnhancerPreferences(checkCards);
  return {
    Content: DockablePillContent,
    Icon: DockPillIcon,
    isDocked: ({ workspaceId, agentId }: AnswerPillFocus) => active.get(workspaceId)?.agentId === agentId,
    subscribe,
    stop() {
      if (stopped) return;
      stopped = true;
      for (const cancelRetry of restoredTabRetries) cancelRetry();
      for (const cancelRetry of autoDockRetries) cancelRetry();
      autoDockDeadlines.clear();
      for (const cancelRetry of [...manualDockRetries.values()]) cancelRetry();
      manualDockRetries.clear();
      stopSessions();
      stopPreferences();
      for (const dock of active.values()) release(dock, true);
      pendingCloses.clear();
      popovers.clear();
      listeners.clear();
      remove();
    },
  };
}
