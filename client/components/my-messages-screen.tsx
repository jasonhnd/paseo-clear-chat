import React from "react";
import { Pressable, Text, View } from "react-native";
import { usePaseo, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { localDateKey } from "../../shared/local-day";
import type { HistorySource } from "../history-source";
import { nowMs } from "../my-messages-clock";
import {
  createMyMessagesCalendarFeed,
  emptyCalendarSnapshot,
  historyRefusedForHost,
  refusedCalendarSnapshot,
  type MyMessagesCalendarSnapshot,
} from "../my-messages-calendar-feed";
import type { createMyMessagesScreenFeed } from "../my-messages-screen-feed";
import { createMyMessagesUnansweredFeed } from "../my-messages-unanswered-feed";
import { messages } from "../messages";
import { useAccessDeniedReconnect, subscribeAccessDeniedRetry, ACCESS_DENIED_SHOWN_RETRY_MS } from "../access-denied-state";
import { installShownRefresh } from "../page-shown-refresh";
import type { MyMessagesComposerHost } from "../my-messages-actions";
import { createMyMessagesSearch } from "../my-messages-search";
import { MyMessagesCalendarScreen } from "./my-messages-calendar-screen";
import { MyMessagesTodayScreen } from "./my-messages-today-screen";
import { ConversationProviderCatalog } from "./conversation-provider-icon";
import type { FocusedWorkspaceStore } from "../answer-pill";

type TodayFeed = ReturnType<typeof createMyMessagesScreenFeed>;
type CalendarFeed = ReturnType<typeof createMyMessagesCalendarFeed>;

interface ScreenCapabilities {
  navigation?: {
    openAgent?: (input: { agentId: string; serverId?: string; focusHost?: boolean }) => void;
  };
  composerHost?: MyMessagesComposerHost;
  openAnswerQueue?: () => void;
  openApprovalSettings?: () => void;
}

type Props = PluginScreenProps & ScreenCapabilities & {
  feed: TodayFeed;
  calendarFeed: CalendarFeed;
  history: HistorySource;
  focusedWorkspace?: FocusedWorkspaceStore;
};

/**
 * The "What I said" screen.
 *
 * The calendar is the normal shape. When the host cannot answer the daily-count RPC at all,
 * the feed reports `fallback` and the previous today-only page takes over, so an older host
 * keeps a working screen instead of an empty grid.
 */
export function MyMessagesScreen(props: Props) {
  const { calendarFeed, history, host } = props;
  const { t } = useTranslation(messages);
  useAccessDeniedReconnect(host.id);
  const [attempt, setAttempt] = React.useState(0);
  // A refused page asking again keeps the permission sentence until the answer arrives:
  // the new mount first reports a reading snapshot, which must not replace it.
  const retryPending = React.useRef(false);
  // When the last ask finished on the feed's clock, and whether one is still running.
  const lastAskFinishedAt = React.useRef<number>(Number.NEGATIVE_INFINITY);
  const askInFlight = React.useRef(true);
  const deniedRootRef = React.useRef<unknown>(null);
  const { agents } = usePaseo();
  const agentsRef = React.useRef(agents);
  agentsRef.current = agents;
  const [snapshot, setSnapshot] = React.useState<MyMessagesCalendarSnapshot>(
    () => (historyRefusedForHost(host.id)
      ? refusedCalendarSnapshot(localDateKey(nowMs()), history.timeZone)
      : emptyCalendarSnapshot(localDateKey(nowMs()), history.timeZone)),
  );
  const session = React.useRef<ReturnType<CalendarFeed["mount"]> | null>(null);

  // One search controller per source. It exists even when the host has no search method, so
  // the hook order never changes; the screen hides the box when `searchAvailable` is false.
  const search = React.useMemo(
    () => createMyMessagesSearch(history.searchAvailable ? (query: string) => history.search(query) : null),
    [history],
  );
  React.useEffect(() => () => search.stop(), [search]);
  // The unanswered block asks once when the page opens and every minute while it stays open;
  // a host without the method gets a feed that publishes `unsupported` and schedules nothing.
  const unansweredFeed = React.useMemo(
    () => createMyMessagesUnansweredFeed(history.unansweredAvailable ? input => history.unanswered(input) : null),
    [history],
  );
  React.useEffect(() => () => unansweredFeed.stop(), [unansweredFeed]);

  const publish = (next: MyMessagesCalendarSnapshot): void => {
    if (retryPending.current && next.mode === "calendar" && next.daysStatus === "reading") return;
    retryPending.current = false;
    if (next.daysStatus !== "reading") {
      lastAskFinishedAt.current = nowMs();
      askInFlight.current = false;
    }
    setSnapshot(next);
  };

  React.useEffect(() => {
    if (!history.available) return;
    askInFlight.current = true;
    const mounted = calendarFeed.mount({
      hostId: host.id,
      agents: agentsRef.current,
      history,
      publish,
    });
    session.current = mounted;
    return () => {
      session.current = null;
      mounted.stop();
    };
  }, [calendarFeed, history, host.id, attempt]);

  const actions = React.useMemo(() => ({
    select: (day: string) => session.current?.select(day),
    refresh: () => session.current?.refresh(),
    retry: () => session.current?.retry(),
    refreshIfStale: (reason: "visible" | "focus") => session.current?.refreshIfStale(reason) ?? false,
    quietRefreshNow: () => session.current?.quietRefreshNow() ?? Promise.resolve(),
    quietDaysSettled: () => session.current?.quietDaysSettled() ?? Promise.resolve(),
    refreshDaysSettled: () => session.current?.refreshDaysSettled() ?? null,
    isReading: () => session.current?.isReading() ?? false,
    lastRead: () => session.current?.lastRead() ?? { finishedAt: Number.NEGATIVE_INFINITY, durationMs: 0 },
  }), []);

  /** One retry of a refused page: the same as pressing Refresh, never two in flight. */
  const retryDenied = React.useCallback(() => {
    if (retryPending.current) return;
    retryPending.current = true;
    setAttempt(value => value + 1);
  }, []);
  // A host that refused history in this page keeps the permission sentence: a refused
  // snapshot, or the remembered refusal before a remounted snapshot catches up, must never
  // fall through to the older today-only page or an empty calendar shell.
  const deniedMode = snapshot.mode === "denied" || historyRefusedForHost(host.id);
  React.useEffect(() => {
    if (!deniedMode) return;
    return subscribeAccessDeniedRetry(retryDenied);
  }, [deniedMode, retryDenied]);
  // Showing the permission page again asks once more when the last ask is at least ten
  // seconds old. A retry in flight or a fresh answer keeps it quiet; the Refresh button,
  // the five-minute timer and the reconnect trigger do not come through here.
  React.useEffect(() => {
    if (!deniedMode) return;
    return installShownRefresh({
      onShown: () => {
        if (retryPending.current || askInFlight.current) return;
        if (nowMs() - lastAskFinishedAt.current < ACCESS_DENIED_SHOWN_RETRY_MS) return;
        retryDenied();
      },
      getRoot: () => (deniedRootRef.current as unknown as Element | null) ?? null,
    });
  }, [deniedMode, retryDenied]);

  if (deniedMode) {
    return (
      <ConversationProviderCatalog hostId={host.id}>
        <View ref={deniedRootRef as unknown as React.Ref<View>} testID="my-messages-access-denied" style={{ flex: 1, padding: 16, gap: 10 }}>
          <Text testID="my-messages-access-denied-text" accessibilityRole="alert" style={{ color: props.theme?.colors?.foreground ?? "#e6edf3", fontSize: 14 }}>
            {t("accessDenied.full")}
          </Text>
          <Pressable testID="my-messages-access-denied-refresh" accessibilityRole="button" onPress={retryDenied}
            style={{ alignSelf: "flex-start", paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: props.theme?.colors?.border ?? "#30363d" }}>
            <Text style={{ color: props.theme?.colors?.foreground ?? "#e6edf3", fontSize: 14 }}>{t("myMessages.screenRefresh")}</Text>
          </Pressable>
        </View>
      </ConversationProviderCatalog>
    );
  }

  return (
    <ConversationProviderCatalog hostId={host.id}>
      {!history.available || snapshot.mode === "fallback"
        ? <MyMessagesTodayScreen {...props} feed={props.feed}
            unansweredFeed={history.unansweredAvailable ? unansweredFeed : undefined} />
        : <MyMessagesCalendarScreen
            {...props}
            snapshot={snapshot}
            actions={actions}
            search={search}
            searchAvailable={history.searchAvailable}
            unansweredFeed={unansweredFeed}
            approvalAgents={agents}
          />}
    </ConversationProviderCatalog>
  );
}
