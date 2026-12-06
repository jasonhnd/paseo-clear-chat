import React from "react";
import { Pressable, Text, View } from "react-native";
import { formatClock } from "../../shared/local-day";
import { isEmptyMessageText, messagePreview } from "../../shared/user-message-kind";
import type { MyMessagesScreenRow } from "../my-messages-screen-feed";
import type { Translate } from "../translation";
import { MyMessagesRowActions, MyMessagesRowSurface } from "./my-messages-row-actions";
import type { ExtendedThemeTokens } from "./theme-tokens";

export function MyMessagesRow({ row, tokens, t, compact, wideWeb, answerCount, onOpen, onCopy, onQuote }: {
  row: MyMessagesScreenRow;
  tokens: ExtendedThemeTokens;
  t: Translate;
  compact: boolean;
  wideWeb: boolean;
  answerCount?: number;
  onOpen?: () => void;
  onCopy: () => void;
  onQuote: () => void;
}) {
  const [expanded, setExpanded] = React.useState(false);
  React.useEffect(() => setExpanded(false), [answerCount, row.agentId, row.at, row.seq, row.text]);
  const folded = answerCount !== undefined && !expanded;
  const title = row.title?.trim() ? row.title : t("myMessages.screenUntitled");
  const { preview, truncated } = messagePreview(row.text);
  const label = isEmptyMessageText(row.text) ? t("myMessages.imageOnly") : preview + (truncated ? "…" : "");
  const time = formatClock(row.at);
  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(14) };
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12) };
  const summary = folded ? `${time} · ${answerCount === 1 ? t("myMessages.fold.answeredOne")
    : t("myMessages.fold.answered", { count: answerCount })} · ${row.text.trim()}` : "";

  return <MyMessagesRowSurface
    testID="my-message-row-surface"
    revealOnInteraction={wideWeb}
    style={{ flexDirection: "row", alignItems: folded ? "center" : "flex-end", gap: 4,
      paddingVertical: folded ? 0 : 4, paddingHorizontal: compact ? 8 : 10,
      borderRadius: 8, backgroundColor: tokens.surface1 }}
  >{actionsVisible => <>
    {!folded ? <Pressable
      testID="my-messages-screen-row"
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${time}, ${label}`}
      accessibilityHint={onOpen ? t("myMessages.screenOpenHint") : undefined}
      onPress={onOpen ?? onCopy}
      style={{ flex: 1, minWidth: 0, gap: 3, paddingVertical: 2, alignSelf: "center" }}
    >
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
        <Text testID="my-message-title" style={{ ...muted, flex: 1, minWidth: 0 }} numberOfLines={1} ellipsizeMode="tail">{title}</Text>
        <Text style={muted}>{time}</Text>
      </View>
      <Text style={body} numberOfLines={3}>{answerCount === undefined ? label : row.text}</Text>
    </Pressable> : null}
    {answerCount !== undefined ? <Pressable
      testID="my-message-fold-toggle"
      accessibilityRole="button"
      accessibilityLabel={folded ? `${title} · ${summary}` : t("myMessages.fold.collapse")}
      accessibilityHint={folded ? t("myMessages.fold.expand") : undefined}
      accessibilityState={{ expanded: !folded }}
      onPress={() => setExpanded(current => !current)}
      style={{ minHeight: 44, minWidth: 44, flex: folded ? 1 : undefined,
        flexDirection: "row", alignItems: "center", justifyContent: folded ? "flex-start" : "center", gap: 4 }}
    >
      {folded ? <Text style={{ ...muted, flexShrink: 1 }} numberOfLines={1}>{summary}</Text> : null}
      <Text style={muted}>{folded ? "▸" : "▾"}</Text>
    </Pressable> : null}
    <MyMessagesRowActions copyLabel={t("myMessages.copy")} onCopy={onCopy}
      quoteLabel={folded ? undefined : t("myMessages.quote")} onQuote={folded ? undefined : onQuote}
      labelStyle={muted} visible={actionsVisible} />
  </>}</MyMessagesRowSurface>;
}
