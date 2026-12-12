import React from "react";
import { useRpc, useTranslation, type PluginClientContext, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { ANSWER_QUEUE_SCREEN_ID } from "../shared/answer-queue";
import { historyDayRpc, historyDaysRpc } from "../shared/history-rpc";
import { historySearchRpc } from "../shared/history-search";
import { decisionExclusionsSetRpc } from "../shared/decision-exclusions";
import { PRESENTATION_SETTINGS_SCREEN_ID } from "../shared/settings";
import { historyUnansweredRpc } from "../shared/unanswered-questions";
import { createHistorySource } from "./history-source";
import { UnansweredSidebarCount } from "./components/unanswered-badges";
import { MyMessagesScreen } from "./components/my-messages-screen";
import { messages } from "./messages";
import type { MyMessagesComposerHost } from "./my-messages-actions";
import { createMyMessagesCalendarFeed } from "./my-messages-calendar-feed";
import { createMyMessagesScreenFeed } from "./my-messages-screen-feed";
import type { FocusedWorkspaceStore } from "./answer-pill";

const SCREEN_ID = "my-messages-today";
let warnedMissingApis = false;

export function MyMessagesSidebarItem({ openScreen, currentScreen, theme }: PluginSidebarItemProps) {
  const { t } = useTranslation(messages);
  return (
    <SidebarRow icon="MessageSquare" label={t("myMessages.title")}
      active={currentScreen?.screenId === SCREEN_ID}
      onPress={() => openScreen({ screenId: SCREEN_ID })}
      trailing={<UnansweredSidebarCount theme={theme} />}
    />
  );
}

export function registerMyMessagesScreen(
  client: Partial<Pick<PluginClientContext, "addScreen" | "addSidebarHeaderItem" | "openScreen" | "openSettings">> & MyMessagesComposerHost,
  focusedWorkspace?: FocusedWorkspaceStore,
) {
  if (typeof client.addScreen !== "function" || typeof client.addSidebarHeaderItem !== "function") {
    if (!warnedMissingApis) {
      warnedMissingApis = true;
      console.warn("Clear Chat What I said screen is unavailable: this host has no screen or sidebar header API");
    }
    return () => {};
  }

  const feed = createMyMessagesScreenFeed();
  const calendarFeed = createMyMessagesCalendarFeed();
  const title = messages.message("myMessages.title");
  const openAnswerQueue = typeof client.openScreen === "function"
    ? () => client.openScreen!({ screenId: ANSWER_QUEUE_SCREEN_ID })
    : undefined;
  const openApprovalSettings = typeof client.openSettings === "function"
    ? () => client.openSettings!(PRESENTATION_SETTINGS_SCREEN_ID)
    : undefined;

  function Screen(props: PluginScreenProps) {
    const days = useRpc(historyDaysRpc);
    const day = useRpc(historyDayRpc);
    const search = useRpc(historySearchRpc);
    const unanswered = useRpc(historyUnansweredRpc);
    // The one write of the day view: "not a decision". A host without it keeps every read.
    const exclusions = useRpc(decisionExclusionsSetRpc);
    const history = React.useMemo(
      () => createHistorySource({ days, day, search, unanswered, exclusions }),
      [days, day, search, unanswered, exclusions],
    );
    return <MyMessagesScreen {...props} feed={feed} calendarFeed={calendarFeed} history={history}
      composerHost={client} openAnswerQueue={openAnswerQueue} openApprovalSettings={openApprovalSettings} focusedWorkspace={focusedWorkspace} />;
  }

  const removeScreen = client.addScreen({
    id: SCREEN_ID,
    title,
    Component: props => <Screen key={props.host.id} {...props} />,
  });
  const removeSidebar = client.addSidebarHeaderItem({ id: SCREEN_ID, title, Component: MyMessagesSidebarItem });
  return async () => {
    calendarFeed.stop();
    feed.stop();
    try {
      await removeSidebar();
    } finally {
      await removeScreen();
    }
  };
}
