import React, { useCallback, useEffect, useSyncExternalStore } from "react";
import { View } from "react-native";
import { useAgent } from "@getpaseo/plugin/client";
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

// Wide native layouts can show Explorer, but only wide web layouts support workspace splits.
const supportsDocking = (layout: PluginButtonContentProps["layout"]) => layout?.compact === false && layout.platform === "web";

/** Presentation only. The answer session and its draft, hold and sender do not belong to a tab. */
export function registerAnswerDock(client: PluginClientContext, deps: {
  enabled(): boolean;
  isFocused(agentId: string): boolean;
  retainFeed(agentId: string): () => void;
}) {
  if (typeof client.addAgentPanel !== "function" || typeof client.workspaceLayout !== "function") return null;

  const active = new Map<string, DockedCard>();
  // An entry is written only after opt-in. Its timestamp prevents the same reply from
  // reopening on close or resize. The next reply may dock on this client until reload.
  const handled = new Map<string, number>();
  const popovers = new Map<string, Set<OpenPopover>>();
  const listeners = new Set<() => void>();
  const restoredTabRetries = new Set<() => void>();
  let stopped = false;
  const key = ({ workspaceId, agentId }: AnswerPillFocus) => JSON.stringify([workspaceId, agentId]);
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
    if (close) closeTab(dock.layout, dock.tabId);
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

  function open(focus: AnswerPillFocus, at: number, status: string | null, closePopover?: () => void): "unavailable" | void {
    if (!deps.enabled() || active.get(focus.workspaceId)?.agentId === focus.agentId
      || currentPillCard(focus.agentId, status)?.at !== at) return;
    const session = getOptionSessionAt(focus.agentId, at);
    const layout = lookup(focus.workspaceId);
    if (!session) return;
    if (!layout) return "unavailable";
    let dock: DockedCard | undefined;
    try {
      const state = layout.get();
      const chat = chatPane(state, focus.agentId);
      if (!chat) return "unavailable";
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
      // in the chat's own pane. Undo that open and leave the composer card available.
      if (!isTogether(layout.get(), dock)) {
        closeTab(layout, tabId);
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
      notify();
    } catch {
      if (dock) {
        dock.stopWatching();
        dock.releaseFeed?.();
        closeTab(layout, dock.tabId);
      }
      return "unavailable";
    }
  }

  function DockPillIcon(props: PluginButtonIconProps) {
    const agentId = props.context === "agent" ? props.agentId : "";
    const { workspaceId } = props;
    const canSplit = supportsDocking(props.layout);
    const card = useCurrentPillCard(agentId);
    const status = useAgent(agentId, agent => agent.status) ?? null;
    useEffect(() => {
      if (!agentId || !card || !deps.isFocused(agentId) || !deps.enabled() || currentPillCard(agentId, status)?.at !== card.at) return;
      const focus = { workspaceId, agentId };
      const id = key(focus);
      const previous = handled.get(id);
      if (previous === undefined || card.at <= previous) return;
      // Observing the pill gives us the current host breakpoint without opening any UI.
      // Leave the reply in the pill if the layout is narrow or an open popover is keeping a card.
      handled.set(id, card.at);
      if (canSplit && !Array.from(popovers.get(id) ?? []).some(popover => popover.keepingCard)) open(focus, card.at, status);
    }, [agentId, workspaceId, card?.at, canSplit, status]);
    return <Icon name="ListChecks" size={props.size} color={props.color} />;
  }

  function DockablePillContent(props: PluginButtonContentProps) {
    const { workspaceId, close } = props;
    const agentId = props.context === "agent" ? props.agentId : "";
    const id = key({ workspaceId, agentId });
    const closeRef = React.useRef(close);
    closeRef.current = close;
    const popover = React.useMemo<OpenPopover>(() => ({ close: () => closeRef.current(), keepingCard: false }), [id]);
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
      if (open({ workspaceId, agentId }, at, status, popover.close) === "unavailable") setFailed(true);
    } : undefined;
    return <AnswerPillContent {...props} onDock={onDock} onKeepingCardChange={onKeepingCardChange} />;
  }

  function DockPanel(props: PluginAgentPanelProps) {
    const { workspaceId, params: { agentId }, tab: { id } } = props;
    const read = useCallback(() => active.get(workspaceId), [workspaceId]);
    const dock = useSyncExternalStore(subscribe, read, read);
    const preferences = useEnhancerPreferences();
    const tokens = React.useMemo(() => buildThemeTokens(props.theme.colors, preferences), [props.theme, preferences]);
    const status = useAgent(agentId, agent => agent.status) ?? null;
    const ownsTab = dock?.tabId === id && dock.agentId === agentId;
    const queueAgent = ownsTab && status === "running" ? composerQueueAgent(agentId) : null;
    const queueSupported = useAnswerQueueSupport(queueAgent, status === "running");
    const visible = ownsTab && supportsDocking(props.layout) && currentPillCard(agentId, status)?.at === dock.at;
    useEffect(() => {
      if (visible) return;
      const current = active.get(workspaceId);
      if (current?.tabId === id && current.agentId === agentId) {
        if (ownsTab && queueAgent && !queueSupported && supportsDocking(props.layout) && currentPillCard(agentId)?.at === current.at) {
          let cancelled = false;
          void checkAnswerQueueSupport(queueAgent).then(supported => { if (!cancelled && !supported) release(current, true); });
          return () => { cancelled = true; };
        }
        if (ownsTab) release(current, true);
        return;
      }
      // A restored tab is not an opt-in. Its component can mount before the workspace layout is ready.
      const deadline = Date.now() + RESTORE_RETRY_WINDOW_MS;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cancelRetry = () => {
        clearTimeout(timer);
        restoredTabRetries.delete(cancelRetry);
      };
      const closeRestored = () => {
        if (stopped || Date.now() > deadline || active.get(workspaceId)?.tabId === id) return;
        const layout = lookup(workspaceId);
        try {
          if (layout?.get().tabs.some(tab => tab.id === id) && closeTab(layout, id)) return;
        } catch { /* The layout can still be loading. */ }
        if (Date.now() + RESTORE_RETRY_MS > deadline) return;
        timer = setTimeout(() => {
          restoredTabRetries.delete(cancelRetry);
          closeRestored();
        }, RESTORE_RETRY_MS);
        restoredTabRetries.add(cancelRetry);
      };
      closeRestored();
      return cancelRetry;
    }, [workspaceId, agentId, id, ownsTab, visible, queueAgent, queueSupported]);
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
    return <View testID="answer-dock" style={{ flex: 1, minHeight: 0, width: "100%", maxWidth: 420, alignSelf: "center", padding: 8 }}>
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
      stopSessions();
      stopPreferences();
      for (const dock of active.values()) release(dock, true);
      popovers.clear();
      listeners.clear();
      remove();
    },
  };
}
