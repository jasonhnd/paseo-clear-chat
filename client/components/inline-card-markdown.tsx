import React from "react";
import { Platform, Text, type TextStyle } from "react-native";
import type { ExtendedThemeTokens } from "./theme-tokens";
import { hostFontEscape } from "./host-font-escape";
import { isOpenableLink, openLink } from "./open-link";

type Part = string | { code: string } | { children: Part[]; emphasis?: string; url?: string };

// Only inline syntax. Image syntax stays literal, and URLs never become visible text.
const INLINE = new RegExp([
  "\\\\(?<escaped>[\\\\`*_!\\[\\]()])",
  "(?<!`)(?<ticks>`+)(?!`)(?<code>[\\s\\S]+?)(?<!`)\\k<ticks>(?!`)",
  String.raw`(?<image>!?)\[(?<label>[^\]\n]+)\]\((?<url><[^<>\s]+>|(?:[^()<>\s]|\([^()<>\s]*\))+)\)`,
  String.raw`(?<!\*)(?<stars>\*{1,3})(?![\s*])(?<starText>.+?)(?<![\s*])\k<stars>(?!\*)`,
  String.raw`(?<![\p{L}\p{N}_])(?<underscores>_{1,3})(?![\s_])(?<underText>.+?)(?<![\s_])\k<underscores>(?![\p{L}\p{N}_])`,
].join("|"), "gu");

function inline(text: string, depth = 0, allowLinks = true): Part[] {
  if (depth >= 4) return [text];
  const parts: Part[] = [];
  let offset = 0;
  for (const match of text.matchAll(INLINE)) {
    const { escaped, code, image, label, url, stars, starText, underscores, underText } = match.groups!;
    if (match.index > offset) parts.push(text.slice(offset, match.index));
    offset = match.index + match[0].length;
    if (escaped) parts.push(escaped);
    else if (code !== undefined) {
      const value = code.replace(/\n/g, " ");
      parts.push({ code: /^ .* $/.test(value) && /[^ ]/.test(value) ? value.slice(1, -1) : value });
    } else if (label !== undefined && url !== undefined) {
      if (image || !allowLinks) parts.push(match[0]);
      else parts.push({ children: inline(label, depth + 1, false), url: url.replace(/^<|>$/g, "") });
    } else {
      parts.push({ children: inline(starText ?? underText!, depth + 1, allowLinks), emphasis: stars ?? underscores });
    }
  }
  if (offset < text.length) parts.push(text.slice(offset));
  return parts;
}

export function cardMarkdown(text: string): Part[] {
  const lines = text.split("\n");
  const parts: Part[] = [];
  let start = 0;
  for (let i = 0; i < lines.length; i++) {
    const opening = /^( *)(`{3,}(?!`)[^`]*|~{3,}.*)$/.exec(lines[i]!);
    if (!opening) continue;
    const marker = /^(`+|~+)/.exec(opening[2]!)![0];
    let end = i + 1;
    for (; end < lines.length; end++) {
      const closing = /^(`+|~+)$/.exec(lines[end]!.trim())?.[0];
      if (closing?.startsWith(marker)) break;
    }
    if (end === lines.length) break;
    if (i > start) parts.push(...inline(`${lines.slice(start, i).join("\n")}\n`));
    const indent = opening[1]!.length;
    const body = lines.slice(i + 1, end).map(line => line.slice(Math.min(indent, /^ */.exec(line)![0].length)));
    if (body.length) parts.push({ code: body.join("\n") });
    if (end + 1 < lines.length) parts.push("\n");
    start = end + 1;
    i = end;
  }
  if (start < lines.length) parts.push(...inline(lines.slice(start).join("\n")));
  return parts;
}

export function plainCardMarkdown(parts: Part[]): string {
  return parts.map(part => typeof part === "string" ? part : "code" in part ? part.code : plainCardMarkdown(part.children)).join("");
}

export function plainCardText(text: string): string {
  return plainCardMarkdown(cardMarkdown(text));
}

function hasCode(parts: Part[]): boolean {
  return parts.some(part => typeof part !== "string" && ("code" in part || hasCode(part.children)));
}

const webWrap = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as TextStyle;

export function InlineCardMarkdown({ parts, style, tokens, linkHint, selectable, interactive = true }: {
  parts: Part[];
  style: TextStyle;
  tokens: ExtendedThemeTokens;
  linkHint: string;
  selectable?: boolean;
  interactive?: boolean;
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
  return <Text selectable={selectable || hasCode(parts) || undefined} style={web ? { ...style, ...webWrap } : style}>{render(parts)}</Text>;
}
