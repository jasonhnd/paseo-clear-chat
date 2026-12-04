import React from "react";
import { Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { usePaseo } from "@getpaseo/plugin/client";
import { useMyMessagesStatus } from "../my-messages-status";
import type { MyMessagesUnansweredProps } from "./my-messages-unanswered";
import { MyMessagesUnanswered } from "./my-messages-unanswered";
import { ConversationProviderIcon } from "./conversation-provider-icon";

type Props = Omit<MyMessagesUnansweredProps, "feed"> & {
  hostId: string;
  feed?: MyMessagesUnansweredProps["feed"];
  wideInset?: number;
};

export function MyMessagesStatusStrip({ hostId, feed, tokens, t, compact, openAgent, wideInset, ...waiting }: Props) {
  const { agents } = usePaseo();
  const { read, working, holding } = useMyMessagesStatus(agents, hostId);
  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(12) };
  const muted = { ...body, color: tokens.foregroundMuted };
  const panel: ViewStyle = {
    minWidth: 0, gap: 4, paddingVertical: 6, paddingHorizontal: 8,
    borderRadius: 8, borderWidth: 1, borderColor: tokens.borderSubtle, backgroundColor: tokens.surface1,
    ...(compact ? {} : { flexBasis: 0, flexGrow: 1 }),
  };
  const heading = (label: string) =>
    <Text accessibilityRole="header" style={{ ...body, fontWeight: "600" }}>{label}</Text>;
  const statusGroup = (key: "working" | "holding", rows: typeof working) => (
    <View testID={`my-messages-status-${key}`} style={panel}>
      {heading(t(`myMessages.status.${key}`))}
      {rows.length === 0 ? (
        <Text style={muted}>{t(read === "ready" ? "myMessages.status.none" : `myMessages.status.${read}`)}</Text>
      ) : rows.map(agent => {
        const title = agent.title?.trim() || t("myMessages.screenUntitled");
        return (
          <Pressable key={agent.id} testID="my-messages-status-row" disabled={!openAgent}
            accessibilityRole="button" accessibilityLabel={title}
            accessibilityHint={openAgent ? t("myMessages.screenOpenHint") : undefined} onPress={() => openAgent?.(agent.id)}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0, minHeight: compact ? 44 : 26,
              paddingHorizontal: 8, borderRadius: 8, backgroundColor: tokens.surface0 }}>
            <ConversationProviderIcon provider={agent.provider} />
            <Text numberOfLines={1} style={{ ...body, flex: 1, minWidth: 0 }}>{title}</Text>
          </Pressable>
        );
      })}
    </View>
  );

  const groups = (
    <View testID="my-messages-status-strip" style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "flex-start", gap: 8, minWidth: 0 }}>
      <View testID="my-messages-status-waiting" style={compact ? panel : { ...panel, flexGrow: 2 }}>
        {heading(t("myMessages.status.waiting"))}
        {feed
          ? <MyMessagesUnanswered {...waiting} feed={feed} tokens={tokens} t={t} compact={compact} openAgent={openAgent} />
          : <Text style={muted}>{t("myMessages.status.unavailable")}</Text>}
      </View>
      {statusGroup("working", working)}
      {holding === null ? null : statusGroup("holding", holding)}
    </View>
  );
  // Compact screens already scroll as a page. Bound the wide strip so it cannot crowd out the calendar.
  return compact ? groups : (
    <ScrollView style={{ flexGrow: 0, flexShrink: 1, maxHeight: "40%", marginHorizontal: wideInset, marginTop: wideInset }}>
      {groups}
    </ScrollView>
  );
}
