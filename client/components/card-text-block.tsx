import React from "react";
import { Platform, ScrollView, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { radius, type ExtendedThemeTokens } from "./theme-tokens";
import { parseCardTable, type CardTable } from "../../shared/card-blocks";
import { cardMarkdown, InlineCardMarkdown } from "./inline-card-markdown";

const padding = 8;
const visibleLines = 8;
const webNoWrap = { whiteSpace: "pre", overflowWrap: "normal", wordBreak: "normal" } as TextStyle;

function CardTableGrid({ table, tokens, label, interactive, linkHint }: {
  table: CardTable;
  tokens: ExtendedThemeTokens;
  label: string;
  interactive: boolean;
  linkHint: string;
}) {
  const web = Platform.OS === "web";
  const lineHeight = tokens.fs(18);
  const rowHeight = lineHeight + 8;
  const maxHeight = visibleLines * rowHeight + 2 * padding;
  const surface = { minWidth: 0, maxWidth: "100%", flexGrow: 0, flexShrink: 0, borderRadius: radius.block,
    backgroundColor: tokens.surfaceCode, maxHeight } satisfies ViewStyle;
  const fontSize = tokens.fs(13);
  const cellText = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize,
    lineHeight, includeFontPadding: false } satisfies TextStyle;
  // CJK, kana, Hangul, full-width forms and emoji occupy one font size (13 units); Latin,
  // digits and half-width punctuation 8/13 of a font size — the 8 px the earlier fixed-width
  // formula gave at 13 px, scaling with the text. Count in thirteenths of a font size so the
  // width does not drift with floating-point sums.
  const charUnits = (value: string) => {
    let units = 0;
    for (const ch of value) units += (ch.codePointAt(0) ?? 0) >= 0x1100 ? 13 : 8;
    return units;
  };
  const widths = table.header.map((_, column) => {
    const longest = Math.max(...[table.header[column] ?? "", ...table.rows.map(row => row[column] ?? "")]
      .map(charUnits));
    return Math.max(56, Math.min(220, Math.ceil((longest * fontSize) / 13) + 16));
  });
  const grid = (
    <View style={{ minWidth: 0 }}>
      {[table.header, ...table.rows].map((cells, rowIndex) => (
        <View key={rowIndex} style={{ flexDirection: "row" }}>
          {cells.map((cell, column) => (
            <View key={column} style={{ width: widths[column], minWidth: widths[column], paddingVertical: 4,
              paddingHorizontal: 6, borderBottomWidth: 1, borderBottomColor: tokens.border,
              ...(rowIndex === 0 ? { backgroundColor: tokens.accentBg } : {}) }}>
              <InlineCardMarkdown parts={cardMarkdown(cell)} tokens={tokens} linkHint={linkHint}
                interactive={interactive} selectable={interactive}
                style={{ ...cellText, textAlign: table.alignments[column] ?? "left",
                  fontWeight: rowIndex === 0 ? "700" : "400" }} />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
  const testID = interactive ? "option-table-block" : undefined;

  if (web) {
    return <View testID={testID} role={interactive ? "region" : undefined} accessibilityLabel={interactive ? label : undefined}
      tabIndex={interactive ? 0 : undefined} {...{ dataSet: { answerCardBlock: true } }}
      style={{ ...surface, overflowX: "auto", overflowY: "auto" } as ViewStyle}>{grid}</View>;
  }

  const tall = 1 + table.rows.length > visibleLines;
  const horizontal = <ScrollView horizontal nestedScrollEnabled testID={tall ? undefined : testID}
    accessibilityLabel={tall ? undefined : (interactive ? label : undefined)}
    style={tall ? { flexGrow: 0, flexShrink: 0 } : surface}>{grid}</ScrollView>;
  return tall
    ? <ScrollView testID={testID} nestedScrollEnabled accessibilityLabel={interactive ? label : undefined}
      style={surface}>{horizontal}</ScrollView>
    : horizontal;
}

export function CardTextBlock({ kind, text, tokens, label, interactive, linkHint = "" }: {
  kind: "code" | "table";
  text: string;
  tokens: ExtendedThemeTokens;
  label: string;
  interactive: boolean;
  linkHint?: string;
}) {
  if (kind === "table") {
    const table = parseCardTable(text);
    if (table) return <CardTableGrid table={table} tokens={tokens} label={label} interactive={interactive} linkHint={linkHint} />;
  }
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
