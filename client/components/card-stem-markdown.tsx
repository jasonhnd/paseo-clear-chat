import React from "react";
import { Text, View, type TextStyle, type ViewStyle } from "react-native";
import type { ExtendedThemeTokens } from "./theme-tokens";
import { cardTextBlocks } from "../../shared/card-blocks";
import { cardMarkdown, InlineCardMarkdown } from "./inline-card-markdown";

const headingSizes: Record<number, number> = { 1: 18, 2: 17, 3: 16, 4: 15, 5: 14, 6: 13 };

/**
 * A question stem's text block: ordinary prose draws exactly as `InlineCardMarkdown` did,
 * while ATX headings and bullet/ordered list items get their own block layout. Nothing
 * here feeds recognition or the copied question text.
 */
export function CardStemMarkdown({ text, style, tokens, linkHint, selectable, interactive = true }: {
  text: string;
  style: TextStyle;
  tokens: ExtendedThemeTokens;
  linkHint: string;
  selectable?: boolean;
  interactive?: boolean;
}) {
  const blocks = cardTextBlocks(text);
  if (!blocks.some(block => block.kind !== "text")) {
    return <InlineCardMarkdown parts={cardMarkdown(text)} style={style} tokens={tokens} linkHint={linkHint}
      selectable={selectable} interactive={interactive} />;
  }
  const { flex, marginBottom, ...innerStyle } = style;
  const container: ViewStyle = {
    gap: 4,
    minWidth: 0,
    ...(typeof flex === "number" ? { flex } : { maxWidth: "100%" }),
    ...(marginBottom !== undefined ? { marginBottom } : {}),
  };
  return <View style={container}>
    {blocks.map((block, index) => {
      if (block.kind === "text") {
        return <InlineCardMarkdown key={index} parts={cardMarkdown(block.text)} style={innerStyle} tokens={tokens}
          linkHint={linkHint} selectable={selectable} interactive={interactive} />;
      }
      if (block.kind === "heading") {
        const size = headingSizes[block.level] ?? 13;
        return <InlineCardMarkdown key={index} accessibilityRole="header" parts={cardMarkdown(block.text)}
          style={{ ...innerStyle, fontSize: tokens.fs(size), lineHeight: tokens.fs(size + 4), fontWeight: "700" }}
          tokens={tokens} linkHint={linkHint} selectable={selectable} interactive={interactive} />;
      }
      const marker = block.ordered ? `${block.number}.` : "•";
      return <View key={index} style={{ flexDirection: "row", alignItems: "flex-start", gap: 6,
        marginLeft: block.depth * 14, minWidth: 0, maxWidth: "100%" }}>
        <Text style={{ ...innerStyle, flexGrow: 0, flexShrink: 0, fontWeight: "400", minWidth: block.ordered ? 22 : 10 }}>{marker}</Text>
        <InlineCardMarkdown parts={cardMarkdown(block.text)} style={{ ...innerStyle, flex: 1, minWidth: 0 }}
          tokens={tokens} linkHint={linkHint} selectable={selectable} interactive={interactive} />
      </View>;
    })}
  </View>;
}
