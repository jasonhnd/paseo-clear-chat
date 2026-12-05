import React from "react";
import { usePaseo, type PluginScreenProps } from "@getpaseo/plugin/client";
import { localDateKey } from "../../shared/local-day";
import type { HistorySource } from "../history-source";
import { nowMs } from "../my-messages-clock";
import {
  createMyMessagesCalendarFeed,
  emptyCalendarSnapshot,
  type MyMessagesCalendarSnapshot,
} from "../my-messages-calendar-feed";
import type { createMyMessagesScreenFeed } from "../my-messages-screen-feed";
import { createMyMessagesUnansweredFeed } from "../my-messages-unanswered-feed";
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
  const { agents } = usePaseo();
  const agentsRef = React.useRef(agents);
  agentsRef.current = agents;
  const [snapshot, setSnapshot] = React.useState<MyMessagesCalendarSnapshot>(
    () => emptyCalendarSnapshot(localDateKey(nowMs()), history.timeZone),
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

  React.useEffect(() => {
    if (!history.available) return;
    const mounted = calendarFeed.mount({
      hostId: host.id,
      agents: agentsRef.current,
      history,
      publish: setSnapshot,
    });
    session.current = mounted;
    return () => {
      session.current = null;
      mounted.stop();
    };
  }, [calendarFeed, history, host.id]);

  const actions = React.useMemo(() => ({
    select: (day: string) => session.current?.select(day),
    refresh: () => session.current?.refresh(),
    retry: () => session.current?.retry(),
  }), []);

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
