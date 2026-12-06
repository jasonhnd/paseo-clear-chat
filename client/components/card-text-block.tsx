import React from "react";
import { Platform, ScrollView, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { radius, type ExtendedThemeTokens } from "./theme-tokens";

const padding = 8;
const visibleLines = 8;
const webNoWrap = { whiteSpace: "pre", overflowWrap: "normal", wordBreak: "normal" } as TextStyle;

export function CardTextBlock({ kind, text, tokens, label, interactive }: {
  kind: "code" | "table";
  text: string;
  tokens: ExtendedThemeTokens;
  label: string;
  interactive: boolean;
}) {
  const web = Platform.OS === "web";
  const lines = text.split("\n");
  const lineHeight = tokens.fs(18);
  const maxHeight = visibleLines * lineHeight + 2 * padding;
  const surface = { minWidth: 0, maxWidth: "100%", flexGrow: 0, flexShrink: 0, borderRadius: radius.block,
    backgroundColor: tokens.surfaceCode, maxHeight } satisfies ViewStyle;
  const testID = interactive ? `option-${kind}-block` : undefined;
  const textStyle = { color: tokens.foreground, fontFamily: tokens.fontMono, fontWeight: "400", fontSize: tokens.fs(13), lineHeight,
    includeFontPadding: false } satisfies TextStyle;
  const content = <Text selectable={interactive} style={web ? { ...textStyle, ...webNoWrap, padding, flexShrink: 0 } : textStyle}
    accessibilityLabel={web || !interactive ? undefined : `${label}\n${text}`}>
    {kind === "table" ? text : lines.map((line, i) => {
      const separator = i ? "\n" : "";
      const add = line.startsWith("+");
      if (!add && !line.startsWith("-")) return separator + line;
      return <React.Fragment key={i}>{separator}<Text style={{
        color: add ? tokens.syntax.diffAddMarker : tokens.syntax.diffRemoveMarker,
        backgroundColor: add ? tokens.syntax.diffAddBg : tokens.syntax.diffRemoveBg,
      }}>{line}</Text></React.Fragment>;
    })}
  </Text>;

  if (web) {
    // Web can scroll both axes in one viewport. The content must not shrink vertically.
    return <View testID={testID} role={interactive ? "region" : undefined} accessibilityLabel={interactive ? label : undefined}
      tabIndex={interactive ? 0 : undefined} {...{ dataSet: { pmono: true, answerCardBlock: true } }}
      style={{ ...surface, overflowX: "auto", overflowY: "auto" } as ViewStyle}>{content}</View>;
  }

  // Native scroll views take one axis. Keep the horizontal content at its full height.
  const tall = lines.length > visibleLines;
  const horizontal = <ScrollView horizontal nestedScrollEnabled testID={tall ? undefined : testID}
    style={tall ? { flexGrow: 0, flexShrink: 0 } : surface} contentContainerStyle={{ padding }}>{content}</ScrollView>;
  return tall ? <ScrollView testID={testID} nestedScrollEnabled style={surface}>{horizontal}</ScrollView> : horizontal;
}
