import React from "react";
import { Platform, Text, type TextStyle } from "react-native";
import type { ExtendedThemeTokens } from "./theme-tokens";
import { hostFontEscape } from "./host-font-escape";
import { isOpenableLink, openLink } from "./open-link";
// The reader lives in shared/ so that identity code can compare what the card draws with
// the card's own rules. This component keeps drawing the parts it returns, unchanged.
import { cardMarkdown, plainCardMarkdown, plainCardText, type Part } from "../../shared/card-markdown";

export { cardMarkdown, plainCardMarkdown, plainCardText };

function hasCode(parts: Part[]): boolean {
  return parts.some(part => typeof part !== "string" && ("code" in part || hasCode(part.children)));
}

const webWrap = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as TextStyle;

export function InlineCardMarkdown({ parts, style, tokens, linkHint, selectable, interactive = true, accessibilityRole }: {
  parts: Part[];
  style: TextStyle;
  tokens: ExtendedThemeTokens;
  linkHint: string;
  selectable?: boolean;
  interactive?: boolean;
  accessibilityRole?: "header";
}) {
  const web = Platform.OS === "web";
  function render(spans: Part[]): React.ReactNode[] {
    return spans.map((part, i) => {
      if (typeof part === "string") return part;
      if ("code" in part) return <Text key={i} {...(web ? hostFontEscape : {})} selectable style={{ fontFamily: tokens.fontMono }}>{part.code}</Text>;
      const { url, emphasis } = part;
      if (url && isOpenableLink(url)) {
        const activate = (event: { stopPropagation(): void; preventDefault(): void }) => {
          event.stopPropagation();
          event.preventDefault();
          void openLink(url);
        };
        return <Text key={i} style={{ color: tokens.accent, textDecorationLine: "underline" }}
          {...(interactive ? { accessibilityRole: "link", accessibilityHint: linkHint, onPress: activate,
            ...(web ? { tabIndex: 0, onKeyDown: (event: React.KeyboardEvent) => { if (event.key === "Enter") activate(event); } } : {})
          } : {})}>{render(part.children)}</Text>;
      }
      if (!emphasis) return <React.Fragment key={i}>{render(part.children)}</React.Fragment>;
      return <Text key={i} style={{ fontWeight: emphasis.length > 1 ? "700" : undefined, fontStyle: emphasis.length % 2 ? "italic" : undefined }}>{render(part.children)}</Text>;
    });
  }
  return <Text selectable={selectable || hasCode(parts) || undefined} accessibilityRole={accessibilityRole} style={web ? { ...style, ...webWrap } : style}>{render(parts)}</Text>;
}
