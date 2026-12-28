import React, { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import type { PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { useCardContext, useLatestTurnEntry, useLatestTurnTps, useTurnTps, type CardTurnContext } from "../answer-context";
import { messages } from "../messages";
import { useEnhancerPreferences } from "../preferences";
import { formatTokenCount } from "../turn-tps";
import { buildThemeTokens } from "./theme-tokens";
import { TurnDetailsPanel } from "./turn-details-panel";

/**
 * One small grey line above the composer: the last completed turn's output tokens and
 * whole-turn average speed, e.g. "Last turn 1,600 tokens · ~425 tokens/s".
 *
 * It is mounted as a composer pill item for every visible agent tab, so an ordinary
 * conversation without an answer card shows it too. The host puts this slot above the
 * composer, outside the chat timeline row stack. The reading is the same one the answer
 * card and the "This turn" panel show, restored across a reload from the plugin's own
 * saved copy. With no reading and no turn details the line is not drawn; a panel already
 * open stays on screen for the turn it was opened on until the reader closes it or
 * switches conversation.
 *
 * When the most recently ended turn has no reading but kept the person's last message, a
 * changed file or a command, the same line stays as a plain "This turn" entry with no
 * number. A turn with no reply row can be opened, and a provisional missing-reading marker
 * (an offline page that only saw user messages) keeps the entry hidden.
 *
 * The line is a button: a mouse click, a touch, or Tab then Enter or Space opens the
 * same read-only turn panel the answer card uses, with "Your last message" on top when
 * the turn has one. The panel keeps the turn it was opened on when a newer turn arrives
 * and closes when the conversation changes; a reading that arrives for that same turn can
 * still add its speed line. Closing it returns focus to this line on the web; native keeps
 * the host's own focus. Nothing here calls a model, writes to the conversation, or reads
 * or clears the composer draft.
 */
export function TurnTpsPill({ agentId, theme }: PluginComposerPillItemProps) {
  const { t } = useTranslation(messages);
  const reading = useLatestTurnTps(agentId);
  const entry = useLatestTurnEntry(agentId);
  const preferences = useEnhancerPreferences();
  const [opened, setOpened] = useState<{
    agentId: string;
    at: number;
    tpsAt: number | null;
    /** Set when opened from the entry, so the panel keeps that turn's context. */
    pinnedContext?: CardTurnContext | null;
  } | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const container = useRef<HTMLElement | null>(null);
  const focusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedAgent = useRef(agentId);
  mountedAgent.current = agentId;
  // A conversation switch closes the panel before the new conversation can draw it.
  const openedForAgent = opened !== null && opened.agentId === agentId ? opened : null;
  const openedAt = openedForAgent !== null ? openedForAgent.at : null;
  const panelOpen = openedAt !== null;
  const panelTps = useTurnTps(agentId, openedForAgent !== null ? openedForAgent.tpsAt : null);
  const storedContext = useCardContext(agentId, openedForAgent !== null && openedForAgent.pinnedContext === undefined ? openedForAgent.at : null);
  const panelContext = openedForAgent !== null && openedForAgent.pinnedContext !== undefined
    ? openedForAgent.pinnedContext
    : storedContext;
  useEffect(() => {
    setOpened(current => current === null || current.agentId === agentId ? current : null);
    setHovered(false);
    setFocused(false);
    if (focusTimer.current !== null) { clearTimeout(focusTimer.current); focusTimer.current = null; }
  }, [agentId]);
  useEffect(() => () => {
    if (focusTimer.current !== null) { clearTimeout(focusTimer.current); focusTimer.current = null; }
  }, []);
  if (!reading && !entry && !panelOpen) return null;
  const fontSize = theme.fontSize?.sm ?? 12;
  const pillLabel = reading
    ? t("answerCard.turnDetails.lastTurnTps", {
        tokens: formatTokenCount(reading.tokens),
        tps: reading.tokensPerSecond,
      })
    : entry ? t("answerCard.turnDetails.title") : "";
  const openPanel = () => {
    if (focusTimer.current !== null) { clearTimeout(focusTimer.current); focusTimer.current = null; }
    if (reading) {
      setOpened({ agentId, at: reading.at, tpsAt: reading.at });
      return;
    }
    if (entry) setOpened({ agentId, at: entry.at, tpsAt: entry.replyAt, pinnedContext: entry.context });
  };
  // Closing returns focus to this line, like the answer card's "This turn" line does.
  const closePanel = () => {
    const closedAgent = agentId;
    if (focusTimer.current !== null) { clearTimeout(focusTimer.current); focusTimer.current = null; }
    setOpened(null);
    if (Platform.OS !== "web") return;
    focusTimer.current = setTimeout(() => {
      focusTimer.current = null;
      if (mountedAgent.current !== closedAgent) return;
      const node = container.current;
      if (!node || node.isConnected === false || typeof node.focus !== "function") return;
      if (node.hidden === true) return;
      if (typeof node.getClientRects === "function" && node.getClientRects().length === 0) return;
      node.focus({ preventScroll: true });
    }, 0);
  };
  // Keyboard activation stays here: Pressable's own key handler has no composing check,
  // so Enter and Space must stay ignored while an input method is composing.
  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (event.nativeEvent?.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if ((event as unknown as { repeat?: boolean }).repeat) return;
    openPanel();
  };
  const colors = theme.colors;
  const panelTokens = buildThemeTokens({
    ...colors,
    surface0: colors.surface0 ?? "#000000",
    surface1: colors.surface1 ?? colors.surface0 ?? "#000000",
    surface2: colors.surface2 ?? colors.surface0 ?? "#000000",
    border: colors.border ?? colors.foregroundMuted,
    accent: colors.accent ?? colors.foregroundMuted,
    accentForeground: colors.accentForeground ?? colors.foreground,
    statusSuccess: colors.statusSuccess ?? colors.foregroundMuted,
    statusWarning: colors.statusWarning ?? colors.foregroundMuted,
    statusDanger: colors.statusDanger ?? colors.foregroundMuted,
  }, preferences);
  return <>
    {reading || entry ? <Pressable
      ref={(node: View | null) => { container.current = node as unknown as HTMLElement | null; }}
      testID="turn-tps-pill"
      accessibilityRole="button"
      accessibilityLabel={pillLabel}
      accessibilityHint={t("answerCard.turnDetails.open")}
      accessibilityState={{ expanded: panelOpen }}
      onPress={openPanel}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      {...(Platform.OS === "web" ? {
        tabIndex: 0,
        onKeyDown,
        onFocus: () => setFocused(true),
        onBlur: () => setFocused(false),
      } : {})}
      style={[
        { paddingHorizontal: 6, paddingVertical: 2 },
        ...(Platform.OS === "web" && focused
          ? [{ outlineStyle: "solid", outlineWidth: 2, outlineOffset: -2, outlineColor: theme.colors.accent ?? theme.colors.foregroundMuted } as ViewStyle]
          : []),
      ]}
    >
      <Text
        testID="turn-tps-pill-line"
        numberOfLines={1}
        style={{
          color: theme.colors.foregroundMuted,
          fontSize,
          lineHeight: Math.round(fontSize * 1.4),
          ...(hovered ? { textDecorationLine: "underline" as const } : {}),
        }}
      >
        {pillLabel}
      </Text>
    </Pressable> : null}
    {panelOpen ? <TurnDetailsPanel
      open
      onOpenChange={open => { if (!open) closePanel(); }}
      context={panelContext}
      tps={panelTps}
      asked={panelContext?.asked ?? null}
      tokens={panelTokens}
    /> : null}
  </>;
}
