/**
 * The card's Markdown reader: the exact tokenizer `InlineCardMarkdown` draws with, kept in
 * a pure module so callers that need to reason about what the card shows use the same rules
 * instead of a second, drifting copy.
 *
 * Only inline syntax. Image syntax stays literal, and URLs never become visible text.
 */
export type Part = string | { code: string } | { children: Part[]; emphasis?: string; url?: string };

const INLINE = new RegExp([
  "\\\\(?<escaped>[\\\\`*_!\\[\\]()])",
  "(?<!`)(?<ticks>`+)(?!`)(?<code>[\\s\\S]+?)(?<!`)\\k<ticks>(?!`)",
  String.raw`(?<image>!?)\[(?<label>[^\]\n]+)\]\((?<url><[^<>\s]+>|(?:[^()<>\s]|\([^()<>\s]*\))+)\)`,
  String.raw`(?<!\*)(?<stars>\*{1,3})(?![\s*])(?<starText>.+?)(?<![\s*])\k<stars>(?!\*)`,
  String.raw`(?<![\p{L}\p{N}_])(?<underscores>_{1,3})(?![\s_])(?<underText>.+?)(?<![\s_])\k<underscores>(?![\p{L}\p{N}_])`,
].join("|"), "gu");

/** One image literal the drawing itself matched, and where its string part sits in the tree. */
export type DrawnImage = { path: readonly number[]; label: string };

/**
 * One block's drawing, plus the image literals the tokenizer itself recognized. The image
 * report is a side channel for `question-identity` only: a string part on one of these
 * paths came from the image branch and may fold to its label. A string that merely looks
 * like an image — prose, an escaped sequence, or the raw text `inline` returns once it
 * stops at depth 4 — is on no path and stays the literal the card draws.
 */
export type CardMarkdownDrawing = { parts: Part[]; images: readonly DrawnImage[] };

function inline(
  text: string,
  depth = 0,
  allowLinks = true,
  images?: DrawnImage[],
  base: readonly number[] = [],
  start = 0,
): Part[] {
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
      const at = images ? [...base, start + parts.length] : base;
      if (image) {
        images?.push({ path: at, label });
        parts.push(match[0]);
      } else if (!allowLinks) parts.push(match[0]);
      else parts.push({
        children: inline(label, depth + 1, false, images, at),
        url: url.replace(/^<|>$/g, ""),
      });
    } else {
      parts.push({
        children: inline(starText ?? underText!, depth + 1, allowLinks, images,
          images ? [...base, start + parts.length] : base),
        emphasis: stars ?? underscores,
      });
    }
  }
  if (offset < text.length) parts.push(text.slice(offset));
  return parts;
}

function readCardMarkdown(text: string, images?: DrawnImage[]): Part[] {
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
    if (i > start) parts.push(...inline(`${lines.slice(start, i).join("\n")}\n`, 0, true, images, [], parts.length));
    const indent = opening[1]!.length;
    const body = lines.slice(i + 1, end).map(line => line.slice(Math.min(indent, /^ */.exec(line)![0].length)));
    if (body.length) parts.push({ code: body.join("\n") });
    if (end + 1 < lines.length) parts.push("\n");
    start = end + 1;
    i = end;
  }
  if (start < lines.length) parts.push(...inline(lines.slice(start).join("\n"), 0, true, images, [], parts.length));
  return parts;
}

export function cardMarkdown(text: string): Part[] {
  return readCardMarkdown(text);
}

/**
 * The same drawing `cardMarkdown` returns, with the image literals the tokenizer matched
 * and their positions in the Part[] tree. Read only by `question-identity`; renderers and
 * `cardMarkdown` keep using the plain drawing, so the image report never reaches the card.
 */
export function cardMarkdownWithImageSites(text: string): CardMarkdownDrawing {
  const images: DrawnImage[] = [];
  return { parts: readCardMarkdown(text, images), images };
}

export function plainCardMarkdown(parts: Part[]): string {
  return parts.map(part => typeof part === "string" ? part : "code" in part ? part.code : plainCardMarkdown(part.children)).join("");
}

export function plainCardText(text: string): string {
  return plainCardMarkdown(cardMarkdown(text));
}

// ---------------------------------------------------------------------------------------
// Source annotations for `question-identity` qualification only.
//
// This pass is not part of the drawing above. `cardMarkdown` never reads it, it keeps its
// own patterns, and it never rewrites the scanner's parts; it only names what each source
// is and which interval it covers. `question-identity` reads it to decide whether a body
// has words of its own: an empty-label image is named a picture here, so its filename is
// not prose, while the drawing above keeps scanning that literal text exactly as it always
// has (an emphasis or code pair may open inside it and close after its `)`).

/** One recognized source: what it is and the interval it covers. */
export type TokenPart =
  | { origin: "text"; text: string; start: number; end: number }
  | { origin: "escaped"; text: string; start: number; end: number }
  | { origin: "code"; code: string; start: number; end: number }
  | { origin: "link"; url: string; start: number; end: number; label: TokenPart[] }
  | { origin: "image"; label: string; literal: string; start: number; end: number }
  | { origin: "emphasis"; marker: string; start: number; end: number; children: TokenPart[] };

const SOURCE_PREFIX = [
  "\\\\(?<escaped>[\\\\`*_!\\[\\]()])",
  "(?<!`)(?<ticks>`+)(?!`)(?<code>[\\s\\S]+?)(?<!`)\\k<ticks>(?!`)",
  String.raw`(?<image>!?)\[(?<label>[^\]\n]+)\]\((?<url><[^<>\s]+>|(?:[^()<>\s]|\([^()<>\s]*\))+)\)`,
];
const SOURCE_EMPTY_IMAGE = String.raw`(?<emptyImage>!)\[\]\((?<emptyUrl><[^<>\s]+>|(?:[^()<>\s]|\([^()<>\s]*\))+)\)`;
const SOURCE_REST = [
  String.raw`(?<!\*)(?<stars>\*{1,3})(?![\s*])(?<starText>.+?)(?<![\s*])\k<stars>(?!\*)`,
  String.raw`(?<![\p{L}\p{N}_])(?<underscores>_{1,3})(?![\s_])(?<underText>.+?)(?<![\s_])\k<underscores>(?![\p{L}\p{N}_])`,
];
const SOURCE_INLINE = new RegExp([...SOURCE_PREFIX, SOURCE_EMPTY_IMAGE, ...SOURCE_REST].join("|"), "gu");

function sourceParts(text: string, base = 0, depth = 0, allowLinks = true): TokenPart[] {
  if (depth >= 4) return [{ origin: "text", text, start: base, end: base + text.length }];
  const parts: TokenPart[] = [];
  let offset = 0;
  for (const match of text.matchAll(SOURCE_INLINE)) {
    const { escaped, code, image, label, url, emptyImage, stars, starText, underscores, underText } = match.groups!;
    if (match.index > offset) {
      parts.push({ origin: "text", text: text.slice(offset, match.index), start: base + offset, end: base + match.index });
    }
    const at = base + match.index;
    const end = at + match[0].length;
    offset = match.index + match[0].length;
    if (escaped) parts.push({ origin: "escaped", text: escaped, start: at, end });
    else if (code !== undefined) {
      const value = code.replace(/\n/g, " ");
      parts.push({ origin: "code", code: /^ .* $/.test(value) && /[^ ]/.test(value) ? value.slice(1, -1) : value, start: at, end });
    } else if (emptyImage) {
      parts.push({ origin: "image", label: "", literal: match[0], start: at, end });
    } else if (label !== undefined && url !== undefined) {
      if (image) parts.push({ origin: "image", label, literal: match[0], start: at, end });
      else if (!allowLinks) parts.push({ origin: "text", text: match[0], start: at, end });
      else parts.push({ origin: "link", url: url.replace(/^<|>$/g, ""), start: at, end,
        label: sourceParts(label, at + 1, depth + 1, false) });
    } else {
      const marker = stars ?? underscores!;
      const inner = starText ?? underText!;
      parts.push({ origin: "emphasis", marker, start: at, end,
        children: sourceParts(inner, at + marker.length, depth + 1, allowLinks) });
    }
  }
  if (offset < text.length) parts.push({ origin: "text", text: text.slice(offset), start: base + offset, end: base + text.length });
  return parts;
}

/**
 * The source report for one block: the same fence boundaries the drawing uses, with each
 * inline source named and given its interval. Read only by `question-identity`; nothing in
 * the drawing above depends on it, and no drawing code reads its parts.
 */
export function cardMarkdownWithOrigins(text: string): TokenPart[] {
  const lines = text.split("\n");
  const lineStarts: number[] = [];
  let at = 0;
  for (const line of lines) {
    lineStarts.push(at);
    at += line.length + 1;
  }
  const parts: TokenPart[] = [];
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
    if (i > start) {
      const chunk = `${lines.slice(start, i).join("\n")}\n`;
      parts.push(...sourceParts(chunk, lineStarts[start]!));
    }
    const indent = opening[1]!.length;
    const body = lines.slice(i + 1, end).map(line => line.slice(Math.min(indent, /^ */.exec(line)![0].length)));
    if (body.length) {
      parts.push({ origin: "code", code: body.join("\n"),
        start: lineStarts[i + 1] ?? lineStarts[i]!, end: lineStarts[end] ?? text.length });
    }
    if (end + 1 < lines.length) {
      parts.push({ origin: "text", text: "\n", start: lineStarts[end]!, end: lineStarts[end]! + 1 });
    }
    start = end + 1;
    i = end;
  }
  if (start < lines.length) parts.push(...sourceParts(lines.slice(start).join("\n"), lineStarts[start]!));
  return parts;
}
