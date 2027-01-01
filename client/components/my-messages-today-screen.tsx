import React from "react";
import { FlatList, Pressable, Text, View } from "react-native";
import { usePaseo, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { localDateKey } from "../../shared/local-day";
import { messages } from "../messages";
import { useMyMessageActions, type MyMessagesComposerHost } from "../my-messages-actions";
import { nowMs } from "../my-messages-clock";
import {
  emptyMessagesScreen,
  type createMyMessagesScreenFeed,
  type MyMessagesScreenRow,
} from "../my-messages-screen-feed";
import { useEnhancerPreferences } from "../preferences";
import { isEmptyMessageText } from "../../shared/user-message-kind";
import { foldRepeatedMessages, myMessagesDisplayKeys, type MyMessagesDisplayItem } from "../my-messages-repeat-fold";
import { MyMessagesRow } from "./my-messages-row";
import { MyMessagesRepeatRow } from "./my-messages-repeat-row";
import { buildThemeTokens } from "./theme-tokens";
import { AnswerQueueEntry } from "./answer-queue-entry";
import { MyMessagesStatusStrip } from "./my-messages-status-strip";
import type { MyMessagesUnansweredProps } from "./my-messages-unanswered";
import { installShownRefresh, isPageShown } from "../page-shown-refresh";
import { createActivityRefresh } from "../my-messages-activity-refresh";

type Feed = ReturnType<typeof createMyMessagesScreenFeed>;

interface ScreenCapabilities {
  navigation?: {
    openAgent?: (input: { agentId: string; serverId?: string; focusHost?: boolean }) => void;
  };
  composerHost?: MyMessagesComposerHost;
  openAnswerQueue?: () => void;
  openApprovalSettings?: () => void;
  unansweredFeed?: MyMessagesUnansweredProps["feed"];
  focusedWorkspace?: MyMessagesUnansweredProps["focusedWorkspace"];
}

export function MyMessagesTodayScreen({ theme, layout, host, navigation, composerHost, feed, openAnswerQueue, openApprovalSettings, unansweredFeed, focusedWorkspace }: PluginScreenProps & ScreenCapabilities & { feed: Feed }) {
  const { t } = useTranslation(messages);
  const { agents } = usePaseo();
  const agentsRef = React.useRef(agents);
  agentsRef.current = agents;
  const { copy, quote } = useMyMessageActions(t, composerHost);
  const openAgent = typeof navigation?.openAgent === "function" ? navigation.openAgent.bind(navigation) : undefined;
  const preferences = useEnhancerPreferences();
  const tokens = React.useMemo(() => buildThemeTokens(theme.colors, preferences), [theme, preferences]);
  const [state, setState] = React.useState(emptyMessagesScreen);
  const [, observeDay] = React.useState(() => localDateKey(nowMs()));
  const session = React.useRef<ReturnType<Feed["mount"]> | null>(null);
  const foldRepeats = preferences.foldRepeatedMessages !== false;
  const [expandedRepeats, setExpandedRepeats] = React.useState<ReadonlySet<string>>(() => new Set());
  const repeatDay = state.day;
  const repeatKey = (text: string) => `${repeatDay}\u0000${text}`;
  // An expanded group stays open while its day and words stay the same, so a new
  // occurrence only raises the count. Another day starts with every group folded.
  React.useEffect(() => { setExpandedRepeats(new Set()); }, [repeatDay]);
  const displayItems: MyMessagesDisplayItem[] = React.useMemo(() => foldRepeats
    ? foldRepeatedMessages(state.rows)
    : state.rows.map(row => ({ kind: "single" as const, key: `${row.agentId}:${row.at}:${row.seq}`, row })),
  [foldRepeats, state.rows]);
  const displayKeys = React.useMemo(() => myMessagesDisplayKeys(displayItems), [displayItems]);
  function toggleRepeat(text: string) {
    const key = repeatKey(text);
    setExpandedRepeats(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const rootRef = React.useRef<HTMLElement | null>(null);
  const activityRef = React.useRef<ReturnType<typeof createActivityRefresh> | null>(null);
  const stateRef = React.useRef(state);
  stateRef.current = state;
  // Quiet refresh when a conversation sends or finishes a turn; only while the page is
  // shown and the list is ready. The subscription is released on unmount or host change.
  React.useEffect(() => {
    const activity = createActivityRefresh({
      isShown: () => isPageShown(rootRef.current as unknown as Element | null),
      isReady: () => stateRef.current.status !== "error",
      isReading: () => session.current?.isReading() ?? false,
      lastRead: () => session.current?.lastRead() ?? { finishedAt: Number.NEGATIVE_INFINITY, durationMs: 0 },
      quietRead: () => session.current?.quietRefreshNow() ?? Promise.resolve(),
    });
    activityRef.current = activity;
    // The status strip stays mounted on the today-only page and already holds the directory
    // subscription; this effect only listens to the same update stream.
    let stopUpdates: (() => void) | null = null;
    if (typeof agents?.subscribe === "function") {
      try {
        stopUpdates = agents.subscribe(update => activity.handleUpdate(update));
      } catch {
        // The update stream is unavailable (a disposed API or an older host): the activity
        // refresh quietly does nothing and the rest of the page works as before.
        stopUpdates = null;
      }
    }
    return () => {
      activityRef.current = null;
      activity.dispose();
      stopUpdates?.();
    };
  }, [agents, feed, host.id]);
  // The readiness picture changed (ready, error): the activity module re-checks once.
  React.useEffect(() => {
    activityRef.current?.notifyState();
  }, [state.status]);
  React.useEffect(() => {
    const mounted = feed.mount({ hostId: host.id, agents: agentsRef.current, publish: setState });
    session.current = mounted;
    return () => {
      session.current = null;
      mounted.stop();
    };
  }, [feed, host.id]);
  // A page shown again (visibility, window focus or returning from another page) reads
  // quietly once the last read is old enough; a hidden page listens but never reads.
  React.useEffect(() => installShownRefresh({
    onShown: reason => {
      // A pending activity read owns the shown refresh, so the two never read twice.
      if (!activityRef.current?.notifyShown()) session.current?.refreshIfStale(reason);
    },
    getRoot: () => (rootRef.current as unknown as Element | null) ?? null,
  }), []);

  // With no clock timer, check on render and on interactions that need not otherwise render.
  const checkDay = () => observeDay(localDateKey(nowMs()));
  const directoryKnown = state.status !== "error" && state.progress !== null;
  const stale = directoryKnown && state.day !== localDateKey(nowMs());
  const unavailableCount = state.unavailable.length;
  const incomplete = state.directoryPartial || state.partial.length > 0 || state.failed.length > 0 || unavailableCount > 0;
  const reading = state.status === "reading";
  const showRetry = !stale && (incomplete || state.status === "error");
  const padding = layout.compact ? 12 : 16;
  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(14) };
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12) };
  const warning = { ...muted, color: tokens.warning };
  const button = { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.border };

  function copyRow(row: MyMessagesScreenRow) {
    checkDay();
    return copy(row.text, isEmptyMessageText(row.text));
  }

  const statusStrip = (
    <MyMessagesStatusStrip hostId={host.id} feed={unansweredFeed} approvalAgents={agents}
      t={t} tokens={tokens} compact={layout.compact} wideInset={padding} openApprovalSettings={openApprovalSettings}
      focusedWorkspace={focusedWorkspace}
      openAgent={openAgent ? agentId => openAgent({ agentId, serverId: host.id }) : undefined}
      onCopyFallback={text => { void copy(text, isEmptyMessageText(text)); }} />
  );
  const controls = (
    <View style={{ paddingTop: padding, paddingHorizontal: layout.compact ? 0 : padding,
      paddingBottom: layout.compact ? 0 : padding, gap: 8 }}>
      {layout.compact ? statusStrip : null}
      <AnswerQueueEntry open={openAnswerQueue} tokens={tokens} />
      {directoryKnown ? (
        <Text testID="my-messages-screen-summary" style={body}>
          {stale
            ? t("myMessages.screenStale")
            : t("myMessages.screenSummary", { messages: state.rows.length, conversations: state.conversations })}
        </Text>
      ) : null}
      {!stale && reading ? (
        <Text testID="my-messages-screen-progress" style={muted}>
          {state.progress ? t("myMessages.screenProgress", {
            done: Math.min(state.progress.done + 1, state.progress.total), total: state.progress.total,
          }) : t("myMessages.screenLoading")}
        </Text>
      ) : null}
      {showRetry ? (
        <Text testID="my-messages-screen-incomplete" accessibilityRole="alert"
          style={state.status === "error" ? { ...muted, color: tokens.danger } : warning}>
          {state.status === "error" ? t("myMessages.directory") : t("myMessages.screenIncomplete")}
        </Text>
      ) : null}
      {!stale && unavailableCount > 0 ? (
        <Text testID="my-messages-screen-unavailable" accessibilityRole="alert" style={warning}>
          {t("myMessages.screenUnavailable", { count: unavailableCount })}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Pressable testID="my-messages-screen-refresh" accessibilityRole="button" style={button}
          onPress={() => { checkDay(); void session.current?.refresh(); }}>
          <Text style={body}>{t("myMessages.screenRefresh")}</Text>
        </Pressable>
        {showRetry ? (
          <Pressable testID="my-messages-screen-retry" accessibilityRole="button" style={button}
            onPress={() => { checkDay(); void session.current?.retry(); }}>
            <Text style={body}>{t("myMessages.retry")}</Text>
          </Pressable>
        ) : null}
      </View>
      {!stale && !incomplete && state.status === "ready" && !state.rows.length ? (
        <Text style={muted}>{t("myMessages.empty")}</Text>
      ) : null}
    </View>
  );
  return (
    <View ref={rootRef as unknown as React.Ref<View>} style={{ flex: 1, backgroundColor: tokens.surface0 }}>
      {layout.compact ? null : <>
        {statusStrip}
        {controls}
      </>}
      <FlatList
        testID="my-messages-screen-list"
        style={{ flex: 1 }}
        ListHeaderComponent={layout.compact ? controls : undefined}
        contentContainerStyle={{ paddingHorizontal: padding, paddingBottom: padding, gap: 8 }}
        data={displayItems}
        keyExtractor={(_, index) => displayKeys[index] ?? ""}
        onScroll={checkDay}
        scrollEventThrottle={250}
        renderItem={({ item }) => {
          if (item.kind === "repeat") {
            return <MyMessagesRepeatRow item={item} tokens={tokens} t={t} compact={layout.compact}
              wideWeb={layout.platform === "web" && !layout.compact}
              expanded={expandedRepeats.has(repeatKey(item.text))}
              onToggle={() => { checkDay(); toggleRepeat(item.text); }}
              onOpen={openAgent ? row => {
                checkDay();
                openAgent({ agentId: row.agentId, serverId: host.id });
              } : undefined}
              onCopy={row => { void copyRow(row); }}
              onQuote={row => {
                const openConversation = openAgent && (() => openAgent({ agentId: row.agentId, serverId: host.id }));
                checkDay();
                void quote(row.text, row.agentId, openConversation);
              }}
            />;
          }
          const row = item.row;
          const openConversation = openAgent && (() => openAgent({ agentId: row.agentId, serverId: host.id }));
          return <MyMessagesRow row={row} tokens={tokens} t={t} compact={layout.compact}
            wideWeb={layout.platform === "web" && !layout.compact}
            onOpen={openConversation && (() => { checkDay(); openConversation(); })}
            onCopy={() => { void copyRow(row); }}
            onQuote={() => {
              checkDay();
              void quote(row.text, row.agentId, openConversation);
            }}
          />;
        }}
      />
    </View>
  );
}
