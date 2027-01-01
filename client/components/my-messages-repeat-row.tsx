import React from "react";
import { Pressable, Text, View } from "react-native";
import { formatClock } from "../../shared/local-day";
import { isEmptyMessageText, messagePreview } from "../../shared/user-message-kind";
import type { MyMessagesScreenRow } from "../my-messages-screen-feed";
import { myMessagesRowKeys, type MyMessagesRepeatedItem } from "../my-messages-repeat-fold";
import type { Translate } from "../translation";
import { MyMessagesRow } from "./my-messages-row";
import { MyMessagesRowActions, MyMessagesRowSurface } from "./my-messages-row-actions";
import type { ExtendedThemeTokens } from "./theme-tokens";

/**
 * One folded line for words sent more than once on a day. The line shows the latest time,
 * the conversation count (the conversation's own name when only one sent it), the words
 * and `×N`. Pressing it expands the group; the first line stays as the collapse control
 * and each occurrence below is a normal row with its own time, conversation, copy and
 * quote. Copy on the folded line copies the words once; quote stays hidden there.
 */
export function MyMessagesRepeatRow({ item, tokens, t, compact, wideWeb, expanded, onToggle, onOpen, onCopy, onQuote }: {
  item: MyMessagesRepeatedItem;
  tokens: ExtendedThemeTokens;
  t: Translate;
  compact: boolean;
  wideWeb: boolean;
  expanded: boolean;
  onToggle: () => void;
  onOpen?: (row: MyMessagesScreenRow) => void;
  onCopy: (row: MyMessagesScreenRow) => void;
  onQuote: (row: MyMessagesScreenRow) => void;
}) {
  const { latest } = item;
  const rowKeys = React.useMemo(() => myMessagesRowKeys(item.rows), [item.rows]);
  const title = latest.title?.trim() ? latest.title : t("myMessages.screenUntitled");
  const conversationLabel = item.conversations === 1
    ? title
    : t("myMessages.repeat.conversations", { count: item.conversations });
  const conversationLabelOne = t("myMessages.repeat.conversationsOne");
  const time = formatClock(latest.at);
  const { preview, truncated } = messagePreview(item.text);
  const label = isEmptyMessageText(item.text) ? t("myMessages.imageOnly") : preview + (truncated ? "…" : "");
  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(14) };
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12) };
  const accessibilityLabel = t("myMessages.repeat.accessibilityLabel", {
    text: item.text,
    count: item.count,
    conversations: item.conversations === 1
      ? conversationLabelOne
      : t("myMessages.repeat.conversations", { count: item.conversations }),
    time,
  });

  return <>
    <MyMessagesRowSurface
      testID="my-message-repeat-surface"
      revealOnInteraction={wideWeb}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: compact ? 8 : 10,
        borderRadius: 8, backgroundColor: tokens.surface1 }}
    >{actionsVisible => <>
      <Pressable
        testID="my-message-repeat-toggle"
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={expanded ? t("myMessages.repeat.collapse") : t("myMessages.repeat.expand")}
        accessibilityState={{ expanded }}
        onPress={onToggle}
        style={{ flex: 1, minWidth: 0, minHeight: 44, justifyContent: "center", gap: 3, paddingVertical: 2 }}
      >
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
          <Text testID="my-message-repeat-title" style={{ ...muted, flex: 1, minWidth: 0 }} numberOfLines={1} ellipsizeMode="tail">{conversationLabel}</Text>
          <Text style={muted}>{time}</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
          <Text testID="my-message-repeat-text" style={{ ...body, flex: 1, minWidth: 0 }} numberOfLines={3}>{label}</Text>
          <Text testID="my-message-repeat-count" style={{ ...body, flexShrink: 0 }} numberOfLines={1}>{`×${item.count}`}</Text>
          <Text testID="my-message-repeat-arrow" style={muted}>{expanded ? "▾" : "▸"}</Text>
        </View>
      </Pressable>
      <MyMessagesRowActions copyLabel={t("myMessages.copy")} onCopy={() => onCopy(latest)}
        labelStyle={muted} visible={actionsVisible} />
    </>}</MyMessagesRowSurface>
    {expanded ? (
      <View style={{ gap: 8 }}>
        {item.rows.map((row, index) => (
          <MyMessagesRow key={rowKeys[index]} row={row} tokens={tokens} t={t}
            compact={compact} wideWeb={wideWeb}
            onOpen={onOpen ? () => onOpen(row) : undefined}
            onCopy={() => onCopy(row)}
            onQuote={() => onQuote(row)} />
        ))}
      </View>
    ) : null}
  </>;
}
