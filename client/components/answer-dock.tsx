import React, { useCallback, useEffect, useSyncExternalStore } from "react";
import { View } from "react-native";
import { useAgent } from "@getpaseo/plugin/client";
import type {
  PluginAgentPanelProps, PluginButtonContentProps, PluginButtonIconProps,
  PluginClientContext, PluginWorkspaceLayout, PluginWorkspaceLayoutState,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { currentPillCard, useCurrentPillCard, type AnswerPillFocus } from "../answer-pill";
import { getOptionSessionAt, subscribeOptionSession } from "../option-session";
import { subscribeEnhancerPreferences, useEnhancerPreferences } from "../preferences";
import { messages } from "../messages";
import { AnswerPillContent } from "./answer-pill-content";
import { OptionCard } from "./option-card";
import { buildThemeTokens } from "./theme-tokens";

const PANEL_ID = "answer-card";

interface DockedCard extends AnswerPillFocus {
  at: number;
  replyText: string;
  layout: PluginWorkspaceLayout;
  tabId: string;
  stopWatching(): void;
  releaseFeed?: () => void;
}

function chatPane(state: PluginWorkspaceLayoutState, agentId: string): string | undefined {
  return state.panes.find(pane => pane.kind === "main" && state.tabs.some(tab =>
    tab.id === pane.activeTabId && tab.panelId === "paseo/agent" && tab.params.agentId === agentId))?.id;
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
  // reopening on close or resize. The next reply may dock on this client until reload.
  const handled = new Map<string, number>();
  const popovers = new Map<string, Set<() => void>>();
  const listeners = new Set<() => void>();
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
    try { layout?.close(tabId); } catch { /* The workspace may already be gone. */ }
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

  function open(focus: AnswerPillFocus, at: number, status: string | null, closePopover?: () => void): void {
    if (!deps.enabled() || active.get(focus.workspaceId)?.agentId === focus.agentId
      || currentPillCard(focus.agentId, status)?.at !== at) return;
    const session = getOptionSessionAt(focus.agentId, at);
    const layout = lookup(focus.workspaceId);
    if (!session || !layout) return;
    let dock: DockedCard | undefined;
    try {
      if (!chatPane(layout.get(), focus.agentId)) return;
      const { tabId } = layout.open({ panelId: PANEL_ID, params: { agentId: focus.agentId } }, { placement: { type: "beside" } });
      const next: DockedCard = { ...focus, at, replyText: session.replyText, layout, tabId, stopWatching: () => {} };
      dock = next;
      // A touch tablet or a workspace with no room for another split may accept the request
      // in the chat's own pane. Undo that open and leave the composer card available.
      if (!isTogether(layout.get(), dock)) {
        closeTab(layout, tabId);
        return;
      }
      dock.stopWatching = layout.subscribe(() => checkLayout(next));
      dock.releaseFeed = deps.retainFeed(focus.agentId);
      const close = new Set(popovers.get(key(focus)));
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
    }
  }

  function DockPillIcon(props: PluginButtonIconProps) {
    const agentId = props.context === "agent" ? props.agentId : "";
    const { workspaceId } = props;
    const compact = props.layout?.compact !== false;
    const card = useCurrentPillCard(agentId);
    const status = useAgent(agentId, agent => agent.status) ?? null;
    useEffect(() => {
      if (!agentId || !card || !deps.isFocused(agentId) || !deps.enabled() || currentPillCard(agentId, status)?.at !== card.at) return;
      const focus = { workspaceId, agentId };
      const previous = handled.get(key(focus));
      if (previous === undefined || card.at <= previous) return;
      // Observing the pill gives us the current host breakpoint without opening any UI.
      // Do not move a reply already offered on a narrow screen when it later grows wide.
      handled.set(key(focus), card.at);
      if (!compact) open(focus, card.at, status);
    }, [agentId, workspaceId, card?.at, compact, status]);
    return <Icon name="ListChecks" size={props.size} color={props.color} />;
  }

  function DockablePillContent(props: PluginButtonContentProps) {
    const { workspaceId, close } = props;
    const agentId = props.context === "agent" ? props.agentId : "";
    const id = key({ workspaceId, agentId });
    const read = useCallback(() => active.get(workspaceId)?.agentId === agentId, [workspaceId, agentId]);
    const docked = useSyncExternalStore(subscribe, read, read);
    const status = useAgent(agentId, agent => agent.status) ?? null;
    useEffect(() => {
      if (!agentId || docked) return;
      const closers = popovers.get(id) ?? new Set();
      closers.add(close);
      popovers.set(id, closers);
      return () => {
        closers.delete(close);
        if (closers.size === 0) popovers.delete(id);
      };
    }, [agentId, id, close, docked]);
    if (docked) return null;
    const onDock = agentId && props.layout?.compact === false && lookup(workspaceId)
      ? (at: number) => open({ workspaceId, agentId }, at, status, close) : undefined;
    return <AnswerPillContent {...props} onDock={onDock} />;
  }

  function DockPanel(props: PluginAgentPanelProps) {
    const { workspaceId, params: { agentId }, tab: { id } } = props;
    const read = useCallback(() => active.get(workspaceId), [workspaceId]);
    const dock = useSyncExternalStore(subscribe, read, read);
    const preferences = useEnhancerPreferences();
    const tokens = React.useMemo(() => buildThemeTokens(props.theme.colors, preferences), [props.theme, preferences]);
    const status = useAgent(agentId, agent => agent.status) ?? null;
    const ownsTab = dock?.tabId === id && dock.agentId === agentId;
    const visible = ownsTab && props.layout?.compact === false && currentPillCard(agentId, status)?.at === dock.at;
    useEffect(() => {
      if (visible) return;
      const current = active.get(workspaceId);
      if (current?.tabId === id && current.agentId === agentId) {
        if (ownsTab) release(current, true);
      } else {
        // A tab restored by the host (or opened outside the card) is not an opt-in.
        closeTab(lookup(workspaceId), id);
      }
    }, [workspaceId, agentId, id, ownsTab, visible]);
    if (!visible) return null;
    return <View testID="answer-dock" style={{ flex: 1, minHeight: 0, width: "100%", maxWidth: 420, alignSelf: "center", padding: 8 }}>
      <OptionCard key={dock.at} agentId={agentId} at={dock.at} tokens={tokens} surface="dock" />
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
      stopSessions();
      stopPreferences();
      for (const dock of active.values()) release(dock, true);
      popovers.clear();
      listeners.clear();
      remove();
    },
  };
}
