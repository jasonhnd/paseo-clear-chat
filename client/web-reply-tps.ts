/**
 * Web-only prototype: one small grey speed line under each completed assistant reply.
 *
 * The plugin client API has no per-reply slot in the chat timeline, so this file mounts
 * only on the web (`Platform.OS === "web"`) and follows each conversation's DOM with a
 * MutationObserver. Every reply that has its own reading draws a read-only line:
 * "本轮 1,800 token · 约 478 token/秒". The host groups the replies between two user
 * messages, and its `turn-footer` plus better-paseo's `footer-toolbar` sit only under the
 * group's last reply. The last reply of a group behaves as described below. An earlier
 * reply of the group never gets that footer: after the same 600ms wait it goes in flow
 * under its own body, and a line that was in the footer is pulled out and moved there at
 * once when a later reply takes the footer.
 *
 * With better-paseo installed (its `footer-toolbar` row is present) the line goes on the
 * host's own `turn-footer` row, right after the "Worked for …" timing wording, on the same
 * 24px line. The host timing button is `flex:1` and fills the row (its label is
 * `width:100%`), so the line is absolutely positioned without taking flow space and follows
 * the measured text glyphs: its left edge is the duration wording's real right edge plus one
 * gap, and its width caps at the row's right edge with an ellipsis. When the hover (tap)
 * swaps in the ended wording the line follows the wider of the two texts, and an
 * aria-hidden observer repositions that row at once without the render throttle; nothing of
 * the host's own elements is restyled. The virtual list reuses row nodes and the host
 * redraws its footer, so every pass re-checks the line is still in the right turn-footer
 * after that button and puts it back when it was dropped. When the host footer mounts later
 * than the reply footer the line waits one short stretch (the same 600ms the footerless
 * case uses); a footer still missing after that falls back to the reply footer, left-aligned
 * right after its content, and moves to the host footer as soon as it appears. Without
 * better-paseo the line is an in-flow block inside the reply row, so the virtual list
 * re-measures the row height.
 *
 * Readings come from the same per-turn table the answer card, the "This turn" panel and
 * the composer pill read. That table is keyed by the conversation and the reply instant;
 * the DOM row carries `data-message-id`, the assistant item's message id, and the feed
 * records message id → reply instant (`noteAssistantMessageTimes`). Each row therefore
 * looks up its own reading (`getReplyTps`): a running turn, a failed turn or any reply
 * without a reading shows nothing rather than borrowing another turn's number. Each chat
 * root resolves its own agent from the reply message ids it shows; a root with no known
 * agent shows no line. Nothing is written to the conversation or the timeline; native
 * platforms do nothing at all.
 */
import { Platform } from "react-native";
import { agentIdForAssistantMessage, getReplyTps, subscribeCardContexts, type LatestTurnTps } from "./answer-context";
import { formatTokenCount } from "./turn-tps";

export const WEB_REPLY_TPS_TESTID = "web-reply-tps-line";
const LINE_ATTRIBUTE = "data-web-reply-tps";
const ROW_SELECTOR = "[data-history-row-id]";
const CHAT_SELECTOR = '[data-testid="agent-chat-scroll"]';
/** Suffix the host appends to every later DOM row of a reply split by a queued user message. */
const SEGMENT_MARKER = ":segment:";
const RENDER_THROTTLE_MS = 150;
/** Cap on remembered earlier-reply message ids; the oldest entries are dropped first. */
const LATER_REPLY_MEMORY_LIMIT = 500;

export interface ReplyRowInfo {
  id: string;
  messageId: string;
  user: boolean;
  reply: boolean;
}

/** The line copy in the interface language, matching the card's own "this turn" wording. */
export function replyTpsLineText(reading: { tokens: number; tokensPerSecond: number }, locale?: string | null): string {
  const tokens = formatTokenCount(reading.tokens);
  const tps = String(reading.tokensPerSecond);
  const language = (locale ?? "").toLowerCase();
  if (language.startsWith("zh")) return `本轮 ${tokens} token · 约 ${tps} token/秒`;
  if (language.startsWith("ja")) return `このターン ${tokens} token · 約 ${tps} token/秒`;
  return `${tokens} tokens this turn · ~${tps} tokens/s`;
}

/**
 * Whether one mounted conversation row is a user message or an assistant reply. An
 * assistant reply is the host's own `assistant-message` row, or any row whose
 * `data-message-id` is a known assistant message id (better-paseo turns the item into a
 * plugin row; its tool/reasoning rows keep their own ids and never match).
 */
export function classifyReplyRow(element: Element, id: string): ReplyRowInfo {
  const testid = element.getAttribute("data-testid");
  const messageId = element.getAttribute("data-message-id") ?? "";
  const user = testid === "user-message" || !!element.querySelector('[data-testid="user-message"]');
  if (user) return { id, messageId, user: true, reply: false };
  const hostReply = testid === "assistant-message" || !!element.querySelector('[data-testid="assistant-message"]');
  const knownReply = !!knownReplyMessageId(messageId);
  return { id, messageId, user: false, reply: hostReply || knownReply };
}

/**
 * The assistant message id the reply bridge knows for one DOM row message id. A reply that a
 * queued user message split across two DOM rows keeps its original message id on the first
 * row, while the host suffixes every later row with `:segment:<time>` (plus `:<n>` when the
 * same suffix is taken). The bridge only records the original id, so a segment row resolves
 * through its base id; an unknown id resolves to null.
 */
export function knownReplyMessageId(messageId: string): string | null {
  if (!messageId) return null;
  if (agentIdForAssistantMessage(messageId)) return messageId;
  let cut = messageId.lastIndexOf(SEGMENT_MARKER);
  while (cut > 0) {
    const base = messageId.slice(0, cut);
    if (agentIdForAssistantMessage(base)) return base;
    cut = messageId.lastIndexOf(SEGMENT_MARKER, cut - 1);
  }
  return null;
}

/**
 * The row cache key. The bridge-owned agent is part of the signature: when a reply message
 * id is learned after the row was first classified, the signature changes and the cached
 * `reply: false` is replaced instead of hiding the line for the rest of the row's life.
 */
export function replyRowSignature(input: { messageId: string; testid: string; pluginRow: string; knownAgent: string | null }): string {
  return `${input.messageId}|${input.testid}|${input.pluginRow}|${input.knownAgent ?? ""}`;
}

export interface ReplyLineFallbackInput {
  rowLeft: number;
  rowRight: number;
  rowPaddingLeft: number;
  rowPaddingRight: number;
  bodyLeft: number | null;
  bodyRight: number | null;
}

export interface ReplyLineFallbackLayout {
  /** Left offset inside the row's content box so the line starts at the reply text. */
  marginLeft: number;
  /** Width that keeps the line inside the reply text column; null falls back to 100%. */
  maxWidth: number | null;
}

/**
 * Where the in-flow (no footer) speed line sits inside a reply row. The row can carry its
 * own padding and the reply body can sit further in than the row's content box, so the
 * line aligns to the measured text edge minus the row's own padding instead of a fixed
 * number. The right edge stops at the reply body width. Anything unmeasurable falls back
 * to the old full-width, zero-offset block.
 */
export function replyLineFallbackLayout(input: ReplyLineFallbackInput): ReplyLineFallbackLayout {
  const finite = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);
  const { rowLeft, rowRight, bodyLeft, bodyRight } = input;
  if (!finite(rowLeft) || !finite(rowRight) || !finite(bodyLeft) || !finite(bodyRight)) return { marginLeft: 0, maxWidth: null };
  if (!(rowRight > rowLeft) || !(bodyRight > bodyLeft)) return { marginLeft: 0, maxWidth: null };
  const paddingLeft = finite(input.rowPaddingLeft) ? Math.max(0, input.rowPaddingLeft) : 0;
  const paddingRight = finite(input.rowPaddingRight) ? Math.max(0, input.rowPaddingRight) : 0;
  const marginLeft = Math.max(0, Math.round(bodyLeft - rowLeft - paddingLeft));
  const contentLeft = rowLeft + paddingLeft + marginLeft;
  const rightLimit = Math.min(bodyRight, rowRight - paddingRight);
  const maxWidth = Math.floor(rightLimit - contentLeft);
  if (!(maxWidth > 0)) return { marginLeft: 0, maxWidth: null };
  return { marginLeft, maxWidth };
}

export const REPLY_LINE_FOOTER_WAIT_MS = 600;

export interface ReplyLinePlacementInput {
  /** better-paseo's reply footer toolbar is mounted in this row. */
  hasFooter: boolean;
  /** The host's own turn footer (with its timing button) was found for this row. */
  hasTurnFooter: boolean;
  now: number;
  firstSeenAt: number;
  rootHasFooter: boolean;
  rootSeenFooter: boolean;
  rootConfirmedAbsent: boolean;
  footerGoneAt: number | null;
  /**
   * A later reply row sits in the same user-message group. The host's shared footer and
   * better-paseo's toolbar belong to that last reply, so this row never gets one.
   */
  hasLaterReply?: boolean;
}

export type ReplyLinePlacementKind = "turn-footer" | "toolbar" | "inline" | "wait";

export interface ReplyLinePlacementDecision {
  /**
   * Where the line goes: on the host turn-footer after the timing button, in better-paseo's
   * toolbar row (left-aligned fallback), in-flow inside the row, or not drawn yet.
   */
  placement: ReplyLinePlacementKind;
  /** For a wait: ms until the next check, or null while the root still shows footers. */
  waitMs: number | null;
}

/**
 * Whether the line can be drawn now, where it goes, or whether it must wait for a footer
 * that may still be mounting. With the better-paseo toolbar present the line belongs on the
 * host's turn-footer, right after the timing button; a host footer that mounts after the
 * toolbar gets one short wait, and a toolbar still without one after a full wait takes the
 * line left-aligned after its content. A line that first shows up without the toolbar waits
 * one short stretch too: the footer plugin mounts after the row, and an in-flow block
 * inserted in that gap changes the row height the footer measures. A root that has never
 * shown a footer is confirmed footerless after one full wait, so rows scrolled in later go
 * in-flow at once. A root whose footers disappear later waits one stretch again before
 * going in-flow. An earlier reply of a group never gets the shared footer, so without one
 * of its own it waits the same stretch from when it was seen footerless and then goes
 * in-flow under its own body; the group's last reply keeps every rule above unchanged.
 */
export function replyLinePlacement(input: ReplyLinePlacementInput): ReplyLinePlacementDecision {
  if (input.hasFooter) {
    if (input.hasTurnFooter) return { placement: "turn-footer", waitMs: null };
    const elapsed = input.now - input.firstSeenAt;
    if (elapsed >= REPLY_LINE_FOOTER_WAIT_MS) return { placement: "toolbar", waitMs: null };
    return { placement: "wait", waitMs: Math.max(0, REPLY_LINE_FOOTER_WAIT_MS - elapsed) };
  }
  if (input.hasLaterReply) {
    if (input.rootConfirmedAbsent) return { placement: "inline", waitMs: null };
    const elapsed = input.now - input.firstSeenAt;
    if (elapsed >= REPLY_LINE_FOOTER_WAIT_MS) return { placement: "inline", waitMs: null };
    return { placement: "wait", waitMs: Math.max(0, REPLY_LINE_FOOTER_WAIT_MS - elapsed) };
  }
  if (input.rootConfirmedAbsent) return { placement: "inline", waitMs: null };
  const wait = REPLY_LINE_FOOTER_WAIT_MS;
  if (!input.rootSeenFooter) {
    const elapsed = input.now - input.firstSeenAt;
    if (elapsed >= wait) return { placement: "inline", waitMs: null };
    return { placement: "wait", waitMs: Math.max(0, wait - elapsed) };
  }
  if (input.rootHasFooter) return { placement: "wait", waitMs: null };
  const since = Math.max(input.firstSeenAt, input.footerGoneAt ?? input.firstSeenAt);
  const elapsed = input.now - since;
  if (elapsed >= wait) return { placement: "inline", waitMs: null };
  return { placement: "wait", waitMs: Math.max(0, wait - elapsed) };
}

export const FOOTER_SELECTOR = '[data-testid="footer-toolbar"]';
export const TURN_FOOTER_SELECTOR = '[data-testid="turn-footer"]';
export const TURN_FOOTER_TIMING_LABEL_SELECTOR = '[data-testid="turn-footer-timing-label"]';
const DOCUMENT_POSITION_FOLLOWING = 4;

export interface ReplyLineStyleTarget {
  style: CSSStyleDeclaration;
}

export type ReplyLineMountKind = "turn-footer" | "toolbar" | "inline";

export interface ReplyLineMountStyleValues {
  /** Width cap in px for the turn-footer mount or the toolbar fallback. */
  maxWidthPx?: number | null;
  /** Left and top offsets in px for the absolutely positioned turn-footer mount. */
  turnFooterLeftPx?: number;
  turnFooterTopPx?: number;
  /** Transform offsets in px for the absolutely positioned toolbar fallback. */
  toolbarLeftPx?: number;
  toolbarTopPx?: number;
  /** In-flow fallback offsets measured from the reply text. */
  inlineMarginLeftPx?: number;
  inlineMaxWidthPx?: number | null;
}

/**
 * Mount-position styles that belong to one placement only. Every switch clears all of them
 * first so moving between the host footer, the toolbar row and the in-flow fallback leaves
 * no stale transform, offsets or width cap behind.
 */
export const REPLY_LINE_MOUNT_STYLE_KEYS = [
  "position",
  "top",
  "left",
  "transform",
  "zIndex",
  "maxWidth",
  "marginLeft",
  "marginTop",
  "flex",
  "minWidth",
  "alignSelf",
  "display",
] as const;

const REPLY_LINE_BASE_STYLES: Record<string, string> = {
  display: "block",
  pointerEvents: "none",
  fontSize: "11px",
  lineHeight: "16px",
  color: "#8a8a8f",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  userSelect: "none",
};

export function clearReplyLineMountStyles(target: ReplyLineStyleTarget): void {
  const style = target.style as unknown as Record<string, string>;
  for (const key of REPLY_LINE_MOUNT_STYLE_KEYS) {
    if (style[key]) style[key] = "";
  }
}

function formatPx(value: number): string {
  return `${Math.round(value * 100) / 100}px`;
}

/**
 * Applies one mount placement to the line span, writing only values that changed and
 * clearing styles that belong to other placements. The host turn-footer mount is absolutely
 * positioned so it takes no flow space and never restyles the host's own flex:1 timing
 * button: it sits at the measured left offset (after the duration wording's glyphs), capped
 * at the row's right edge so long text truncates with an ellipsis, and its top centers the
 * 16px line on the timing text. The toolbar fallback stays absolutely positioned at the left
 * edge right after the existing content instead of hugging the right edge. The in-flow
 * fallback keeps the reply-text offset and width.
 */
export function applyReplyLineMountStyles(
  target: ReplyLineStyleTarget,
  placement: ReplyLineMountKind,
  values: ReplyLineMountStyleValues = {},
): void {
  const style = target.style as unknown as Record<string, string>;
  const desired: Record<string, string> = { ...REPLY_LINE_BASE_STYLES };
  if (placement === "turn-footer") {
    desired["position"] = "absolute";
    desired["left"] = formatPx(typeof values.turnFooterLeftPx === "number" && Number.isFinite(values.turnFooterLeftPx) ? values.turnFooterLeftPx : 0);
    desired["top"] = formatPx(typeof values.turnFooterTopPx === "number" && Number.isFinite(values.turnFooterTopPx) ? values.turnFooterTopPx : 0);
    desired["maxWidth"] = formatPx(typeof values.maxWidthPx === "number" && Number.isFinite(values.maxWidthPx) ? Math.max(0, Math.floor(values.maxWidthPx)) : 0);
  } else if (placement === "toolbar") {
    desired["position"] = "absolute";
    desired["top"] = "0";
    desired["left"] = "0";
    desired["zIndex"] = "1";
    const left = typeof values.toolbarLeftPx === "number" && Number.isFinite(values.toolbarLeftPx) ? Math.round(values.toolbarLeftPx) : 0;
    const top = typeof values.toolbarTopPx === "number" && Number.isFinite(values.toolbarTopPx) ? Math.round(values.toolbarTopPx) : 0;
    desired["transform"] = `translate(${left}px, ${top}px)`;
    if (typeof values.maxWidthPx === "number" && Number.isFinite(values.maxWidthPx)) {
      desired["maxWidth"] = formatPx(Math.max(0, Math.floor(values.maxWidthPx)));
    }
  } else {
    desired["position"] = "static";
    desired["marginTop"] = "2px";
    desired["marginLeft"] = `${Math.max(0, Math.round(values.inlineMarginLeftPx ?? 0))}px`;
    desired["maxWidth"] = typeof values.inlineMaxWidthPx === "number" && Number.isFinite(values.inlineMaxWidthPx)
      ? formatPx(Math.max(0, Math.floor(values.inlineMaxWidthPx)))
      : "100%";
  }
  for (const key of REPLY_LINE_MOUNT_STYLE_KEYS) {
    if (key in desired) continue;
    if (style[key]) style[key] = "";
  }
  for (const [key, value] of Object.entries(desired)) {
    if (style[key] !== value) style[key] = value;
  }
}

export interface TurnFooterAnchor {
  footer: Element;
  container: Element;
  pressable: Element;
}

function elementHeight(element: Element): number {
  try {
    const box = element.getBoundingClientRect();
    return box && Number.isFinite(box.height) ? box.height : 0;
  } catch {
    return 0;
  }
}

function elementFollows(anchor: Element, other: Element): boolean {
  if (anchor === other) return false;
  if (typeof anchor.contains === "function" && anchor.contains(other)) return false;
  if (typeof anchor.compareDocumentPosition !== "function") return false;
  return ((anchor.compareDocumentPosition(other) ?? 0) & DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/**
 * The host turn-footer belonging to one reply row: the one inside the row, or, as with the
 * newest reply, the first visible turn-footer after the row with no other history row of
 * height between them (the same pairing better-paseo's hostFooterGap uses). A footer that
 * belongs to another row is never borrowed.
 */
export function findTurnFooterForRow(
  row: Element,
  searchRoot: { querySelectorAll(selector: string): ArrayLike<Element> },
): Element | null {
  let inside: Element[] = [];
  try {
    if (typeof row.querySelectorAll === "function") inside = Array.from(row.querySelectorAll(TURN_FOOTER_SELECTOR));
    else if (typeof row.querySelector === "function") {
      const found = row.querySelector(TURN_FOOTER_SELECTOR);
      if (found) inside = [found];
    }
  } catch {
    inside = [];
  }
  for (const candidate of inside) if (elementHeight(candidate) > 0) return candidate;
  let footers: Element[] = [];
  try {
    footers = Array.from(searchRoot.querySelectorAll(TURN_FOOTER_SELECTOR));
  } catch {
    footers = [];
  }
  let footer: Element | null = null;
  for (const candidate of footers) {
    if (!elementFollows(row, candidate)) continue;
    if (elementHeight(candidate) > 0) {
      footer = candidate;
      break;
    }
  }
  if (!footer) return null;
  let rows: Element[] = [];
  try {
    rows = Array.from(searchRoot.querySelectorAll(ROW_SELECTOR));
  } catch {
    rows = [];
  }
  for (const candidate of rows) {
    if (candidate === row) continue;
    if (!elementFollows(row, candidate)) continue;
    if (!elementFollows(candidate, footer)) continue;
    if (elementHeight(candidate) > 1) return null;
  }
  return footer;
}

/**
 * Where to append the line inside one host turn-footer: the horizontal flex container and
 * the timing Pressable that holds the two timing texts. On hover (a tap on touch) the
 * `turn-footer-timing-label` testid moves from the first text to the second, but both keep
 * the same Pressable parent, so the anchor is always that parent, never the label itself.
 */
export function turnFooterAnchor(footer: Element): TurnFooterAnchor | null {
  let label: Element | null = null;
  try {
    label = typeof footer.querySelector === "function" ? footer.querySelector(TURN_FOOTER_TIMING_LABEL_SELECTOR) : null;
  } catch {
    label = null;
  }
  const pressable = label?.parentElement ?? null;
  const container = pressable?.parentElement ?? null;
  if (!pressable || !container || pressable === footer) return null;
  return { footer, container, pressable };
}

export interface TurnFooterTextRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface TurnFooterLineGeometryInput {
  containerLeft: number;
  containerRight: number;
  originLeft: number;
  originTop: number;
  /** Glyph box of the first timing text (the duration wording). */
  duration: TurnFooterTextRect | null;
  /** Glyph box of the second timing text (the hover/ended wording). */
  ended: TurnFooterTextRect | null;
  /** Whether the second (ended) text is the one currently shown. */
  hovered: boolean;
  /** Glyph center minus 16px line-box center of our own line, in px. */
  glyphBias?: number;
}

export interface TurnFooterLineGeometry {
  leftPx: number;
  topPx: number;
  maxWidthPx: number;
}

const TURN_FOOTER_LINE_HEIGHT = 16;
const TURN_FOOTER_TEXT_GAP = 8;

/**
 * Geometry of the absolutely positioned line inside the host turn-footer. The host timing
 * button is `flex:1` and fills the row while its label is `width:100%`, so the line follows
 * the measured text glyphs, never a box: its left edge is the duration wording's real right
 * edge plus one gap. While the hover (a tap on touch) shows the ended wording, the left edge
 * uses the wider of the two texts plus the gap so a longer ended time is not covered; back on
 * the duration wording it returns to the duration width. The width cap runs to the container's
 * right edge (truncating with an ellipsis), and the top centers the 16px line on the visible
 * timing glyphs.
 */
export function turnFooterLineGeometry(input: TurnFooterLineGeometryInput): TurnFooterLineGeometry | null {
  const { containerLeft, containerRight, originLeft, originTop, duration, ended, hovered } = input;
  if (!duration) return null;
  const numbers = [containerLeft, containerRight, originLeft, originTop, duration.left, duration.top, duration.width, duration.height];
  if (!numbers.every(Number.isFinite)) return null;
  if (!(containerRight > containerLeft)) return null;
  let targetLeft: number;
  if (hovered && ended && Number.isFinite(ended.width) && Number.isFinite(ended.left)) {
    const widest = Math.max(duration.width, ended.width);
    targetLeft = duration.left + widest + TURN_FOOTER_TEXT_GAP;
  } else {
    targetLeft = duration.left + duration.width + TURN_FOOTER_TEXT_GAP;
  }
  const visible = hovered && ended ? ended : duration;
  const visibleTop = Number.isFinite(visible.top) ? visible.top : duration.top;
  const visibleHeight = Number.isFinite(visible.height) ? visible.height : duration.height;
  const bias = typeof input.glyphBias === "number" && Number.isFinite(input.glyphBias) ? input.glyphBias : 0;
  const topPx = visibleTop + visibleHeight / 2 - TURN_FOOTER_LINE_HEIGHT / 2 - bias - originTop;
  const maxWidthPx = Math.floor(containerRight - targetLeft);
  return {
    leftPx: targetLeft - originLeft,
    topPx,
    maxWidthPx: maxWidthPx > 0 ? maxWidthPx : 0,
  };
}

interface MeasuredRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width?: number;
  height?: number;
}

function normalizeRect(rect: MeasuredRect | null | undefined): TurnFooterTextRect | null {
  if (!rect) return null;
  const width = typeof rect.width === "number" && Number.isFinite(rect.width) ? rect.width : rect.right - rect.left;
  const height = typeof rect.height === "number" && Number.isFinite(rect.height) ? rect.height : rect.bottom - rect.top;
  if (![rect.left, rect.top, width, height].every(Number.isFinite)) return null;
  if (!(width > 0) || !(height > 0)) return null;
  return { left: rect.left, right: rect.left + width, top: rect.top, bottom: rect.top + height, width, height };
}

function unionRects(rects: ArrayLike<MeasuredRect>): TurnFooterTextRect | null {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const raw of Array.from(rects)) {
    const rect = normalizeRect(raw);
    if (!rect) continue;
    left = Math.min(left, rect.left);
    right = Math.max(right, rect.right);
    top = Math.min(top, rect.top);
    bottom = Math.max(bottom, rect.bottom);
  }
  if (!Number.isFinite(left) || !Number.isFinite(right) || !(right > left) || !(bottom > top)) return null;
  return { left, right, top, bottom, width: right - left, height: bottom - top };
}

/**
 * Glyph box of one text element measured with a Range over its content, not the element's
 * own box: the host's timing texts are `width:100%` of a `flex:1` button, so their boxes span
 * the whole row while the glyphs only reach the text. Falls back to a small text-length
 * estimate anchored at the element's left edge when Range is unavailable.
 */
function elementTextRect(element: Element): TurnFooterTextRect | null {
  const doc = element.ownerDocument ?? null;
  if (doc && typeof doc.createRange === "function") {
    try {
      const range = doc.createRange();
      range.selectNodeContents(element);
      if (typeof range.getClientRects === "function") {
        const union = unionRects(range.getClientRects());
        if (union) return union;
      }
      if (typeof range.getBoundingClientRect === "function") {
        const single = normalizeRect(range.getBoundingClientRect());
        if (single) return single;
      }
    } catch {
      /* fall through to the text-length estimate */
    }
  }
  let box: ReturnType<Element["getBoundingClientRect"]>;
  try {
    box = element.getBoundingClientRect();
  } catch {
    return null;
  }
  const text = (element.textContent ?? "").trim();
  if (!text || !box || !Number.isFinite(box.left) || !Number.isFinite(box.top)) return null;
  const estimatedWidth = Math.max(1, text.length * 7);
  const height = Number.isFinite(box.height) && box.height > 0 ? box.height : 16;
  return { left: box.left, right: box.left + estimatedWidth, top: box.top, bottom: box.top + height, width: estimatedWidth, height };
}

/**
 * Measures the host turn-footer geometry around one line span: the two timing texts' glyph
 * boxes (duration first, ended second), which one is currently shown (the timing testid
 * moves to the second text on hover/tap), the containing block offset (the span must already
 * be positioned absolute), and how far our own line's glyphs sit from its 16px box center.
 */
export function measureTurnFooterGeometry(anchor: TurnFooterAnchor, line: HTMLElement): TurnFooterLineGeometry | null {
  let containerBox: ReturnType<Element["getBoundingClientRect"]>;
  try {
    containerBox = anchor.container.getBoundingClientRect();
  } catch {
    return null;
  }
  if (!containerBox || !Number.isFinite(containerBox.left) || !Number.isFinite(containerBox.right)) return null;
  const children = anchor.pressable.children ? Array.from(anchor.pressable.children) : [];
  let label: Element | null = null;
  try {
    label = typeof anchor.pressable.querySelector === "function" ? anchor.pressable.querySelector(TURN_FOOTER_TIMING_LABEL_SELECTOR) : null;
  } catch {
    label = null;
  }
  const durationElement = children[0] ?? label;
  if (!durationElement) return null;
  const endedElement = children.length > 1 ? children[1] ?? null : null;
  const duration = elementTextRect(durationElement);
  const ended = endedElement ? elementTextRect(endedElement) : null;
  const hovered = !!ended && !!label && children.length > 1 && label === children[1];
  const offsetParent = line.offsetParent as HTMLElement | null;
  if (!offsetParent || typeof offsetParent.getBoundingClientRect !== "function") return null;
  let originBox: ReturnType<Element["getBoundingClientRect"]>;
  try {
    originBox = offsetParent.getBoundingClientRect();
  } catch {
    return null;
  }
  let glyphBias = 0;
  const lineGlyph = elementTextRect(line);
  if (lineGlyph) {
    try {
      const lineBox = line.getBoundingClientRect();
      if (lineBox && Number.isFinite(lineBox.top) && Number.isFinite(lineBox.height) && lineBox.height > 0) {
        glyphBias = lineGlyph.top + lineGlyph.height / 2 - (lineBox.top + lineBox.height / 2);
      }
    } catch {
      /* keep 0 */
    }
  }
  return turnFooterLineGeometry({
    containerLeft: containerBox.left,
    containerRight: containerBox.right,
    originLeft: originBox.left,
    originTop: originBox.top,
    duration,
    ended,
    hovered,
    glyphBias,
  });
}

export interface ReplyLineToolbarLayoutInput {
  footerLeft: number;
  footerRight: number;
  contentRight: number;
}

export interface ReplyLineToolbarLayout {
  /** Offset from the footer's left edge to the line's left edge. */
  offsetLeft: number;
  maxWidth: number;
}

/**
 * Geometry of the toolbar fallback once the turn-footer is missing for a full wait: the
 * line starts just after the existing content (left-aligned, no longer hugging the right
 * edge) and gets the remaining width, truncating itself when narrow. Null when the row
 * has no usable room at all.
 */
export function replyLineToolbarLayout(input: ReplyLineToolbarLayoutInput): ReplyLineToolbarLayout | null {
  const { footerLeft, footerRight, contentRight } = input;
  if (![footerLeft, footerRight, contentRight].every(Number.isFinite) || !(footerRight > footerLeft)) return null;
  const start = Math.round(Math.max(footerLeft + 8, contentRight + 8));
  const maxWidth = Math.round(footerRight - start - 8);
  if (!(maxWidth >= 30)) return null;
  return { offsetLeft: Math.round(start - footerLeft), maxWidth };
}

/** Whether one added node is, or contains, a reply footer toolbar. */
export function nodeAddsFooter(node: {
  nodeType?: number;
  matches?: (selector: string) => boolean;
  querySelector?: (selector: string) => unknown;
} | null | undefined): boolean {
  if (!node || node.nodeType !== 1) return false;
  try {
    if (typeof node.matches === "function" && node.matches(FOOTER_SELECTOR)) return true;
    if (typeof node.querySelector === "function" && !!node.querySelector(FOOTER_SELECTOR)) return true;
  } catch {
    return false;
  }
  return false;
}

export interface FooterArrivalInput {
  addedFooter: boolean;
  rootSeenFooter: boolean;
  rootConfirmedAbsent: boolean;
}

export interface FooterArrivalDecision {
  /** Take the in-flow lines out at once, before the next paint, without the render throttle. */
  removeInFlow: boolean;
  seenFooter: boolean;
  confirmedAbsent: boolean;
  /** Queue the regular render that mounts the lines in the new footer. */
  schedule: boolean;
}

/**
 * What the chat root's observer does when an added node turns out to be a footer toolbar.
 * A footer that arrives after the wait (or after the plugin was switched on with the page
 * open) flips the root back to "has footer" and pulls any in-flow line out of the document
 * in the same callback, so the footer measures its gap without our block in it.
 */
export function decideFooterArrival(input: FooterArrivalInput): FooterArrivalDecision {
  if (!input.addedFooter) {
    return {
      removeInFlow: false,
      seenFooter: input.rootSeenFooter,
      confirmedAbsent: input.rootConfirmedAbsent,
      schedule: false,
    };
  }
  return { removeInFlow: true, seenFooter: true, confirmedAbsent: false, schedule: true };
}

const TABLE_PART_TAGS = new Set(["TD", "TH", "TR", "TBODY", "THEAD", "TFOOT", "COLGROUP", "COL", "CAPTION"]);

/** A table cell, row, or column box is narrower than the reply column. */
export function isReplyTablePart(tagName: string, display: string): boolean {
  return TABLE_PART_TAGS.has((tagName ?? "").toUpperCase()) || (display ?? "").toLowerCase().startsWith("table-");
}

/** Whether the walk keeps climbing past this element's box when looking for the reply column. */
export function replyBodyBoxClimbs(tagName: string, display: string): boolean {
  const value = (display ?? "").toLowerCase();
  return value === "inline" || value === "contents" || isReplyTablePart(tagName, value);
}

function visibleElementBox(element: Element, view: Window | null): { left: number; right: number } | null {
  const box = element.getBoundingClientRect();
  if (!(box.width > 0 && box.height > 0 && box.right > box.left)) return null;
  if (view && typeof view.getComputedStyle === "function") {
    const style = view.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") return null;
  }
  return { left: box.left, right: box.right };
}

/**
 * Whether an image is drawn with CSS `contain`. react-native-web's Image renders an outer
 * view with a background layer (its background-size carries the resizeMode) and a
 * full-size, invisible <img> that reports the natural size; a plain <img> may carry
 * object-fit instead. Only a confirmed `contain` gets the centred drawn-picture box;
 * every other mode keeps the element's own box.
 */
function imageDrawsContained(element: Element, view: Window | null): boolean {
  const styleOf = (target: Element): { objectFit?: string; opacity?: string; backgroundSize?: string; backgroundImage?: string } | null => {
    if (!view || typeof view.getComputedStyle !== "function") return null;
    try {
      return view.getComputedStyle(target) as unknown as {
        objectFit?: string;
        opacity?: string;
        backgroundSize?: string;
        backgroundImage?: string;
      };
    } catch {
      return null;
    }
  };
  const normalize = (value: unknown): string => (typeof value === "string" ? value.trim().toLowerCase() : "");
  const own = styleOf(element);
  const objectFit = normalize(own?.objectFit);
  const opacity = normalize(own?.opacity);
  const hidden = opacity !== "" && Number(opacity) === 0;
  // In a browser computed object-fit always has a value (the default is "fill"), so only a
  // visible image that itself draws with contain counts here; a hidden helper image
  // (react-native-web sets opacity 0) falls through to the layer that paints the picture.
  if (objectFit === "contain" && !hidden) return true;
  let layer: Element | null = null;
  try {
    layer = element.previousElementSibling ?? null;
  } catch {
    layer = null;
  }
  if (!layer) return false;
  const layerStyle = styleOf(layer);
  const backgroundSize = normalize(layerStyle?.backgroundSize);
  const backgroundImage = normalize(layerStyle?.backgroundImage);
  // Computed background-size defaults to "auto" and background-image to "none"; only a
  // real background picture sized with contain means the picture is drawn by this layer.
  if (backgroundSize === "contain" && backgroundImage !== "" && backgroundImage !== "none") return true;
  const inlineStyle = (layer as HTMLElement).style;
  const inlineSize = normalize(inlineStyle?.backgroundSize);
  const inlineImage = normalize(inlineStyle?.backgroundImage);
  return inlineSize === "contain" && inlineImage !== "" && inlineImage !== "none";
}

/**
 * The horizontal box of the picture actually drawn inside an image element. For a
 * confirmed `contain` image whose natural size is loaded, the picture is scaled to fit
 * (the smaller of both ratios) and centred in the element's box. The reply line aligns
 * its left edge to the drawn left edge while its right limit stays the reply column's
 * right edge, so a narrow picture never truncates the line. Unloaded, zero-size or
 * unmeasurable images keep the element's own box.
 */
function drawnImageBox(element: Element, box: { left: number; right: number }, view: Window | null): { left: number; right: number } {
  if (!imageDrawsContained(element, view)) return box;
  const image = element as HTMLImageElement;
  const naturalWidth = Number(image.naturalWidth);
  const naturalHeight = Number(image.naturalHeight);
  if (!Number.isFinite(naturalWidth) || !Number.isFinite(naturalHeight) || !(naturalWidth > 0) || !(naturalHeight > 0)) return box;
  let rect: ReturnType<Element["getBoundingClientRect"]>;
  try {
    rect = element.getBoundingClientRect();
  } catch {
    return box;
  }
  const width = rect && Number.isFinite(rect.width) ? rect.width : box.right - box.left;
  const height = rect && Number.isFinite(rect.height) ? rect.height : 0;
  if (!(width > 0) || !(height > 0)) return box;
  const scale = Math.min(width / naturalWidth, height / naturalHeight);
  if (!(scale > 0) || !Number.isFinite(scale)) return box;
  const drawnWidth = naturalWidth * scale;
  const inset = (width - drawnWidth) / 2;
  if (!Number.isFinite(inset)) return box;
  return { left: box.left + Math.max(0, inset), right: box.right };
}

/**
 * The bounding box of the reply body inside one row: the first visible block-level element
 * that owns reply text (a table cell uses the whole table), or, when the reply has no text,
 * the first visible image aligned to the picture actually drawn inside its box. Our own
 * line is ignored. Returns null when nothing is measurable.
 */
export function replyBodyBox(row: HTMLElement, lineElement: HTMLElement): { left: number; right: number } | null {
  const doc = row.ownerDocument;
  const view = doc?.defaultView ?? null;
  if (!doc || typeof doc.createTreeWalker !== "function") return null;
  const displayOf = (element: Element): string => (
    view && typeof view.getComputedStyle === "function" ? view.getComputedStyle(element).display || "" : ""
  );
  let textWalker: TreeWalker | null = null;
  try {
    textWalker = doc.createTreeWalker(row, 4);
  } catch {
    textWalker = null;
  }
  if (textWalker) {
    for (let node = textWalker.nextNode(); node; node = textWalker.nextNode()) {
      if (!(node.textContent ?? "").trim()) continue;
      if (lineElement.contains(node)) continue;
      const chain: HTMLElement[] = [];
      let element = (node as Text).parentElement;
      while (element && element !== row) {
        if (element.closest(`[${LINE_ATTRIBUTE}]`)) break;
        chain.push(element);
        element = element.parentElement;
      }
      if (!chain.length) continue;
      // Text inside a table cell or row climbs to the enclosing table: the cell is only
      // the first column, while the reply column is the table's width.
      const tablePartIndex = chain.findIndex(item => isReplyTablePart(item.tagName, displayOf(item)));
      if (tablePartIndex >= 0) {
        for (let index = tablePartIndex + 1; index < chain.length; index += 1) {
          const ancestor = chain[index]!;
          const display = displayOf(ancestor).toLowerCase();
          if (ancestor.tagName.toUpperCase() === "TABLE" || display === "table") {
            const box = visibleElementBox(ancestor, view);
            if (box) return box;
            break;
          }
        }
      }
      let inlineFallback: { left: number; right: number } | null = null;
      for (const item of chain) {
        const box = visibleElementBox(item, view);
        if (!box) continue;
        if (replyBodyBoxClimbs(item.tagName, displayOf(item))) {
          if (!inlineFallback) inlineFallback = box;
          continue;
        }
        return box;
      }
      if (inlineFallback) return inlineFallback;
    }
  }
  // No measurable text: fall back to the first visible image in the row.
  let elementWalker: TreeWalker;
  try {
    elementWalker = doc.createTreeWalker(row, 1);
  } catch {
    return null;
  }
  for (let node = elementWalker.nextNode(); node; node = elementWalker.nextNode()) {
    const element = node as Element;
    if ((element.tagName ?? "").toUpperCase() !== "IMG") continue;
    if (lineElement.contains(element)) continue;
    const box = visibleElementBox(element, view);
    if (box) return drawnImageBox(element, box, view);
  }
  return null;
}

/**
 * Whether a DOM mutation record should be ignored as our own edit. Our own appends (added
 * nodes all ours) and edits inside our span are ignored; a record that only removed nodes is
 * never ignored, because the host may have removed our span and it must be re-added.
 */
export function shouldSkipOwnMutation(check: { targetOwn: boolean; addedOwn: readonly boolean[] }): boolean {
  if (check.targetOwn) return true;
  return check.addedOwn.length > 0 && check.addedOwn.every(Boolean);
}

/** All reply rows of each turn, in order. A turn is the rows after a user message up to
 * the next user message (or the end of the mounted rows). */
export function turnReplyRows(rows: readonly ReplyRowInfo[]): ReplyRowInfo[][] {
  const turns: ReplyRowInfo[][] = [];
  let current: ReplyRowInfo[] = [];
  for (const row of rows) {
    if (row.user) {
      if (current.length) turns.push(current);
      current = [];
    } else if (row.reply) {
      current.push(row);
    }
  }
  if (current.length) turns.push(current);
  return turns;
}

/**
 * Every reply row of one turn that carries its own reading, in row order. A reply that has
 * no reading of its own draws nothing; the rows after it do not inherit its number. Rows
 * before the turn's last reply are marked `hasLaterReply`: the host's shared footer belongs
 * to the last reply, so they will never get one of their own.
 */
export function chooseTurnAnchors(
  turn: readonly ReplyRowInfo[],
  resolve: (row: ReplyRowInfo) => LatestTurnTps | null,
): { row: ReplyRowInfo; reading: LatestTurnTps; hasLaterReply: boolean }[] {
  const anchors: { row: ReplyRowInfo; reading: LatestTurnTps; hasLaterReply: boolean }[] = [];
  for (let index = 0; index < turn.length; index += 1) {
    const row = turn[index];
    if (!row) continue;
    const reading = resolve(row);
    if (!reading) continue;
    anchors.push({ row, reading, hasLaterReply: index < turn.length - 1 });
  }
  return anchors;
}

/**
 * The last reply row of one turn that carries a reading, so a trailing notice or empty row
 * without a reading does not take the turn's reading away from the reply above it. Renders
 * use `chooseTurnAnchors` to draw every reply with its own reading.
 */
export function chooseTurnAnchor(
  turn: readonly ReplyRowInfo[],
  resolve: (row: ReplyRowInfo) => LatestTurnTps | null,
): { row: ReplyRowInfo; reading: LatestTurnTps } | null {
  const anchors = chooseTurnAnchors(turn, resolve);
  const anchor = anchors[anchors.length - 1];
  return anchor ? { row: anchor.row, reading: anchor.reading } : null;
}

interface MountedLine {
  element: HTMLElement;
  row: HTMLElement;
  root: Element;
  text: string;
  /** The row element the footer wait started on; a rebuilt row resets the wait. */
  waitRow: HTMLElement | null;
  waitSince: number | null;
  waitTimer: ReturnType<typeof setTimeout> | null;
  /** The host turn-footer anchor this line is currently mounted in, if any. */
  turnFooter: TurnFooterAnchor | null;
}

interface RootState {
  seenFooter: boolean;
  confirmedAbsent: boolean;
  footerGoneAt: number | null;
}

interface CachedRow {
  signature: string;
  info: ReplyRowInfo;
}

/** A chat root that is display:none (a background tab) has a zero box; leave it alone. */
function elementHasBox(element: Element): boolean {
  try {
    const box = element.getBoundingClientRect();
    return !!box && Number.isFinite(box.width) && Number.isFinite(box.height) && box.width > 0 && box.height > 0;
  } catch {
    return false;
  }
}

function turnFooterAncestor(element: Element | null): Element | null {
  let node: Element | null = element;
  while (node) {
    if (typeof node.getAttribute === "function" && node.getAttribute("data-testid") === "turn-footer") return node;
    node = node.parentElement;
  }
  return null;
}

/**
 * Mounts the web reply speed lines and returns the cleanup function. Every platform other
 * than web, and a document without MutationObserver, gets a no-op cleanup.
 */
export function startWebReplyTps(options: { locale?: string | null } = {}): () => void {
  if (Platform.OS !== "web") return () => {};
  const doc = (globalThis as { document?: Document }).document;
  if (!doc || typeof doc.querySelector !== "function") return () => {};
  const MutationObserverCtor = (globalThis as { MutationObserver?: typeof MutationObserver }).MutationObserver;
  if (typeof MutationObserverCtor !== "function") return () => {};
  const ResizeObserverCtor = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastRenderAt = 0;
  const lines = new Map<string, MountedLine>();
  const rowCache = new Map<string, CachedRow>();
  const rootObservers = new Map<Element, MutationObserver>();
  const rootResizeObservers = new Map<Element, ResizeObserver>();
  const rootSizes = new Map<Element, { width: number; height: number }>();
  const rootStates = new Map<Element, RootState>();
  // Message ids of earlier replies seen with a later reply in the same turn. The virtual
  // list only mounts the visible slice of the history, so a later reply scrolling out must
  // not turn an earlier reply back into the group's last one. Keyed by message id so the
  // mark survives the earlier reply's own row being unmounted and rebuilt; the value is the
  // chat root it was seen in. Entries go away with that root, on stop, and past the cap.
  const laterReplyMessages = new Map<string, Element>();

  const clearWaitTimer = (line: MountedLine): void => {
    if (line.waitTimer !== null) {
      clearTimeout(line.waitTimer);
      line.waitTimer = null;
    }
  };

  const setWaitTimer = (line: MountedLine, waitMs: number | null): void => {
    if (waitMs === null) {
      clearWaitTimer(line);
      return;
    }
    clearWaitTimer(line);
    line.waitTimer = setTimeout(() => {
      line.waitTimer = null;
      if (!stopped) schedule();
    }, Math.max(0, waitMs));
  };

  const schedule = (): void => {
    if (stopped || timer !== null) return;
    const wait = Math.max(0, RENDER_THROTTLE_MS - (Date.now() - lastRenderAt));
    timer = setTimeout(() => {
      timer = null;
      lastRenderAt = Date.now();
      if (!stopped) render();
    }, wait);
  };

  const isOwnNode = (node: Node | null): boolean => {
    if (!node) return false;
    const element = node.nodeType === 1 ? node as Element : (node as { parentElement?: Element | null }).parentElement ?? null;
    return !!element && typeof element.closest === "function" && !!element.closest(`[${LINE_ATTRIBUTE}]`);
  };

  // Our own appends must not schedule another pass. A removal is different: the host may
  // have dropped our span while redrawing a row, and the line then has to be put back, so
  // removals (ours or the host's) always schedule one pass.
  const isOwnMutation = (record: MutationRecord): boolean => {
    if (record.type !== "childList") return isOwnNode(record.target);
    return shouldSkipOwnMutation({
      targetOwn: isOwnNode(record.target),
      addedOwn: [...record.addedNodes].map(node => isOwnNode(node)),
    });
  };

  const touchesChatRoot = (node: Node): boolean => {
    if (node.nodeType !== 1) return false;
    const element = node as Element;
    if (typeof element.matches !== "function") return false;
    return element.matches(CHAT_SELECTOR) || !!element.querySelector(CHAT_SELECTOR);
  };

  const repositionTurnFooterLine = (line: MountedLine): void => {
    const anchor = line.turnFooter;
    if (!anchor || line.element.parentElement !== anchor.container) return;
    const geometry = measureTurnFooterGeometry(anchor, line.element);
    if (!geometry) return;
    applyReplyLineMountStyles(line.element, "turn-footer", {
      turnFooterLeftPx: geometry.leftPx,
      turnFooterTopPx: geometry.topPx,
      maxWidthPx: geometry.maxWidthPx,
    });
  };

  const watchRoot = (root: Element): void => {
    if (rootObservers.has(root)) return;
    const observer = new MutationObserverCtor((records) => {
      if (!elementHasBox(root)) return;
      // Hover/tap flips the two timing texts' aria-hidden and moves the timing testid:
      // reposition that footer's line right in this callback, without the render throttle.
      for (const record of records) {
        if (record.type !== "attributes") continue;
        if (isOwnNode(record.target)) continue;
        const target = record.target.nodeType === 1 ? record.target as Element : (record.target as { parentElement?: Element | null }).parentElement ?? null;
        if (!target) continue;
        const footer = turnFooterAncestor(target);
        if (!footer) continue;
        const parent = target.parentElement;
        if (!parent || parent === footer) continue;
        let timingParent = false;
        try {
          timingParent = typeof parent.querySelector === "function" && !!parent.querySelector(TURN_FOOTER_TIMING_LABEL_SELECTOR);
        } catch {
          timingParent = false;
        }
        if (!timingParent) continue;
        for (const line of lines.values()) {
          if (line.turnFooter?.footer !== footer) continue;
          repositionTurnFooterLine(line);
        }
      }
      let addedFooter = false;
      for (const record of records) {
        if (record.type !== "childList" || isOwnMutation(record)) continue;
        for (const node of record.addedNodes) {
          if (nodeAddsFooter(node)) {
            addedFooter = true;
            break;
          }
        }
        if (addedFooter) break;
      }
      const state = rootStates.get(root);
      const decision = decideFooterArrival({
        addedFooter,
        rootSeenFooter: state?.seenFooter ?? false,
        rootConfirmedAbsent: state?.confirmedAbsent ?? false,
      });
      if (decision.removeInFlow) {
        if (state) {
          state.seenFooter = decision.seenFooter;
          state.confirmedAbsent = decision.confirmedAbsent;
          state.footerGoneAt = null;
        } else {
          rootStates.set(root, { seenFooter: decision.seenFooter, confirmedAbsent: decision.confirmedAbsent, footerGoneAt: null });
        }
        removeInFlowLines(root);
      }
      for (const record of records) {
        if (record.type === "attributes") continue;
        if (isOwnMutation(record)) continue;
        schedule();
        return;
      }
    });
    // Structural changes plus the timing texts' aria-hidden flips (hover/tap): no style
    // attributes and no streaming text characters.
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-hidden"] });
    rootObservers.set(root, observer);
    if (typeof ResizeObserverCtor === "function") {
      const resizeObserver = new ResizeObserverCtor((entries) => {
        for (const entry of entries) {
          const target = entry.target as Element;
          const content = entry.contentRect as { width?: number; height?: number } | null | undefined;
          let width = content && typeof content.width === "number" && Number.isFinite(content.width) ? content.width : 0;
          let height = content && typeof content.height === "number" && Number.isFinite(content.height) ? content.height : 0;
          if (!(width > 0) && !(height > 0)) {
            try {
              const rect = target.getBoundingClientRect();
              width = rect && Number.isFinite(rect.width) ? rect.width : 0;
              height = rect && Number.isFinite(rect.height) ? rect.height : 0;
            } catch {
              /* keep zeros */
            }
          }
          const previous = rootSizes.get(target);
          rootSizes.set(target, { width, height });
          const wasVisible = !!previous && previous.width > 0 && previous.height > 0;
          const nowVisible = width > 0 && height > 0;
          // Coming back from hidden (zero box) or a width change can move every line.
          if ((!wasVisible && nowVisible) || (previous && previous.width !== width)) schedule();
        }
      });
      try {
        resizeObserver.observe(root);
        rootResizeObservers.set(root, resizeObserver);
      } catch {
        /* ResizeObserver cannot observe this root; the other triggers still apply */
      }
    }
  };

  function clearLines(): void {
    for (const line of lines.values()) {
      clearWaitTimer(line);
      line.element.remove();
    }
    lines.clear();
  }

  /** Take every in-flow line of one root out of the document at once. */
  function removeInFlowLines(root: Element): void {
    for (const line of lines.values()) {
      if (line.root !== root || line.element.parentElement !== line.row) continue;
      clearWaitTimer(line);
      line.element.remove();
    }
  }

  /**
   * A hidden chat root (background tab: display:none, zero box) keeps its lines exactly as
   * they are: no wait timer runs and hidden time does not count toward the footer wait. A
   * waiting line starts its wait over when the root is visible again.
   */
  function pauseRootLines(root: Element): void {
    for (const line of lines.values()) {
      if (line.root !== root) continue;
      clearWaitTimer(line);
      if (line.waitRow !== null) {
        line.waitRow = null;
        line.waitSince = null;
      }
    }
  }

  function render(): void {
    const roots = [...doc!.querySelectorAll(CHAT_SELECTOR)];
    for (const [root, observer] of [...rootObservers]) {
      if (roots.includes(root)) continue;
      try { observer.disconnect(); } catch { /* already gone */ }
      rootObservers.delete(root);
      rootStates.delete(root);
      for (const [messageId, ownerRoot] of [...laterReplyMessages]) {
        if (ownerRoot === root) laterReplyMessages.delete(messageId);
      }
      const resizeObserver = rootResizeObservers.get(root);
      if (resizeObserver) {
        try { resizeObserver.disconnect(); } catch { /* already gone */ }
        rootResizeObservers.delete(root);
      }
      rootSizes.delete(root);
    }
    if (!roots.length) {
      clearLines();
      return;
    }
    for (const root of roots) watchRoot(root);
    const hiddenRoots = new Set<Element>();
    const live = new Set<string>();
    const wanted = new Map<string, { row: HTMLElement; root: Element; footer: Element | null; turnFooter: TurnFooterAnchor | null; reading: LatestTurnTps; rootState: RootState; rootHasFooter: boolean; hasLaterReply: boolean }>();
    const now = Date.now();

    for (const root of roots) {
      if (!elementHasBox(root)) {
        hiddenRoots.add(root);
        pauseRootLines(root);
        continue;
      }
      let rootState = rootStates.get(root);
      if (!rootState) {
        rootState = { seenFooter: false, confirmedAbsent: false, footerGoneAt: null };
        rootStates.set(root, rootState);
      }
      const rootHasFooter = !!root.querySelector('[data-testid="footer-toolbar"]');
      if (rootHasFooter) {
        rootState.seenFooter = true;
        rootState.confirmedAbsent = false;
        rootState.footerGoneAt = null;
      } else if (rootState.seenFooter && rootState.footerGoneAt === null) {
        rootState.footerGoneAt = now;
      }
      const rows = [...root.querySelectorAll<HTMLElement>(ROW_SELECTOR)]
        .filter(element => element.parentElement?.closest(ROW_SELECTOR) === null)
        .flatMap(element => {
          const id = element.getAttribute("data-history-row-id") ?? "";
          if (!id) return [];
          const messageId = element.getAttribute("data-message-id") ?? "";
          const replyMessageId = knownReplyMessageId(messageId);
          const knownAgent = replyMessageId ? agentIdForAssistantMessage(replyMessageId) : null;
          const signature = replyRowSignature({
            messageId,
            testid: element.getAttribute("data-testid") ?? "",
            pluginRow: element.getAttribute("data-plugin-row") ?? "",
            knownAgent,
          });
          let cached = rowCache.get(id);
          if (!cached || cached.signature !== signature) {
            cached = { signature, info: classifyReplyRow(element, id) };
            rowCache.set(id, cached);
          }
          live.add(id);
          return [{ element, info: cached.info }];
        });
      // The root's own agent: the owner of the first assistant reply it shows. A root with
      // no known agent, or a row owned by another agent, never gets a line.
      let agentId: string | null = null;
      for (const row of rows) {
        if (!row.info.reply) continue;
        const replyMessageId = knownReplyMessageId(row.info.messageId);
        agentId = replyMessageId ? agentIdForAssistantMessage(replyMessageId) : null;
        if (agentId) break;
      }
      if (!agentId) continue;
      const byId = new Map(rows.map(row => [row.info.id, row.element]));
      // One logical reply can span several DOM rows when a queued user message splits it: the
      // host keeps the original message id on the first row and suffixes every later row with
      // `:segment:`. Only the last row of such a reply carries the line, so the split reply
      // still draws once, under its last piece.
      const lastRowByReply = new Map<string, string>();
      for (const row of rows) {
        if (!row.info.reply) continue;
        const replyMessageId = knownReplyMessageId(row.info.messageId);
        if (replyMessageId) lastRowByReply.set(replyMessageId, row.info.id);
      }
      const lastPieceRowIds = new Set(lastRowByReply.values());
      for (const turn of turnReplyRows(rows.map(row => row.info))) {
        for (const picked of chooseTurnAnchors(turn, row => {
          if (!lastPieceRowIds.has(row.id)) return null;
          const replyMessageId = knownReplyMessageId(row.messageId);
          if (!replyMessageId) return null;
          return agentIdForAssistantMessage(replyMessageId) === agentId ? getReplyTps(agentId, replyMessageId) : null;
        })) {
          const element = byId.get(picked.row.id);
          if (!element) continue;
          if (picked.hasLaterReply && picked.row.messageId) {
            laterReplyMessages.set(picked.row.messageId, root);
            if (laterReplyMessages.size > LATER_REPLY_MEMORY_LIMIT) {
              const oldest: string | undefined = laterReplyMessages.keys().next().value;
              if (oldest !== undefined) laterReplyMessages.delete(oldest);
            }
          }
          const footer = element.querySelector(FOOTER_SELECTOR);
          const foundTurnFooter = footer ? findTurnFooterForRow(element, root) : null;
          wanted.set(picked.row.id, {
            row: element,
            root,
            footer,
            turnFooter: foundTurnFooter ? turnFooterAnchor(foundTurnFooter) : null,
            reading: picked.reading,
            rootState,
            rootHasFooter,
            hasLaterReply: picked.hasLaterReply || (!!picked.row.messageId && laterReplyMessages.has(picked.row.messageId)),
          });
        }
      }
    }
    // Drop cache entries for rows no longer on screen.
    if (rowCache.size > 300) {
      for (const id of rowCache.keys()) if (!live.has(id)) rowCache.delete(id);
    }

    for (const [id, line] of lines) {
      if (hiddenRoots.has(line.root)) continue;
      if (!wanted.has(id) || !doc!.contains(line.row)) {
        clearWaitTimer(line);
        line.element.remove();
        lines.delete(id);
      }
    }
    for (const [id, { row, root, footer, turnFooter, reading, rootState, rootHasFooter, hasLaterReply }] of wanted) {
      const text = replyTpsLineText(reading, options.locale);
      let line = lines.get(id);
      if (!line) {
        const element = doc!.createElement("span");
        element.setAttribute("data-testid", WEB_REPLY_TPS_TESTID);
        element.setAttribute(LINE_ATTRIBUTE, id);
        element.setAttribute("aria-hidden", "true");
        element.setAttribute("data-paseo-markdown-ignore", "true");
        applyReplyLineMountStyles(element, "inline", { inlineMarginLeftPx: 0, inlineMaxWidthPx: null });
        line = { element, row, root, text: "", waitRow: null, waitSince: null, waitTimer: null, turnFooter: null };
        lines.set(id, line);
      }
      line.row = row;
      line.root = root;
      if (line.text !== text) {
        line.element.textContent = text;
        line.text = text;
      }
      // A rebuilt row starts its footer wait over; the wait covers both the toolbar plugin
      // mounting after the row and the host turn-footer mounting after the toolbar.
      if (line.waitRow !== row) {
        line.waitRow = row;
        line.waitSince = now;
      }
      const gate = replyLinePlacement({
        hasFooter: !!footer,
        hasTurnFooter: !!turnFooter,
        hasLaterReply,
        now,
        firstSeenAt: line.waitSince ?? now,
        rootHasFooter,
        rootSeenFooter: rootState.seenFooter,
        rootConfirmedAbsent: rootState.confirmedAbsent,
        footerGoneAt: rootState.footerGoneAt,
      });
      if (gate.placement === "wait") {
        line.turnFooter = null;
        if (line.element.parentElement !== null) line.element.remove();
        setWaitTimer(line, gate.waitMs);
        continue;
      }
      if (gate.placement === "turn-footer" && turnFooter) {
        // Preferred mount with better-paseo installed: absolutely positioned inside the host
        // turn-footer's row, immediately after the timing wording, taking no flow space and
        // never restyling the host's flex:1 timing button. The left edge follows the timing
        // text's real glyph right edge plus one gap (wider of the two texts during hover/tap);
        // the width caps at the row's right edge and truncates with an ellipsis. The virtual
        // list reuses rows and the host redraws its footer, so every pass re-checks the span
        // is still in this turn-footer after that button and puts it back when dropped.
        line.waitRow = null;
        line.waitSince = null;
        clearWaitTimer(line);
        line.turnFooter = turnFooter;
        if (line.element.parentElement !== turnFooter.container || turnFooter.pressable.nextElementSibling !== line.element) {
          if (typeof (turnFooter.pressable as HTMLElement).insertAdjacentElement === "function") {
            (turnFooter.pressable as HTMLElement).insertAdjacentElement("afterend", line.element);
          } else {
            turnFooter.container.insertBefore(line.element, turnFooter.pressable.nextSibling);
          }
        }
        // Positioned absolute first so offsetParent (and the measurement below) are those of
        // the final mount; unchanged styles are not written again.
        if (line.element.style.position !== "absolute") line.element.style.position = "absolute";
        if (line.element.style.display === "none" || !line.element.style.display) line.element.style.display = "block";
        const geometry = measureTurnFooterGeometry(turnFooter, line.element);
        applyReplyLineMountStyles(line.element, "turn-footer", geometry
          ? { turnFooterLeftPx: geometry.leftPx, turnFooterTopPx: geometry.topPx, maxWidthPx: geometry.maxWidthPx }
          : { turnFooterLeftPx: 0, turnFooterTopPx: 0, maxWidthPx: 0 });
        continue;
      }
      if (gate.placement === "toolbar" && footer) {
        // Fallback after the host turn-footer stayed missing for a full wait: left-aligned
        // right after the toolbar's existing content (not hugging its right edge). Still out
        // of the flex flow so the toolbar keeps its single 24px line. The wait start stays
        // on the line so later passes keep landing here instead of restarting the wait.
        line.turnFooter = null;
        clearWaitTimer(line);
        if (line.element.parentElement !== footer) footer.appendChild(line.element);
        const box = footer.getBoundingClientRect();
        let contentRight = box.left;
        for (const child of [...footer.children]) {
          if (child === line.element) continue;
          const childBox = child.getBoundingClientRect();
          if (childBox.width > 0 && childBox.height > 0 && childBox.right > contentRight) contentRight = childBox.right;
        }
        const layout = replyLineToolbarLayout({ footerLeft: box.left, footerRight: box.right, contentRight });
        if (!layout) {
          applyReplyLineMountStyles(line.element, "toolbar", { toolbarLeftPx: 0, toolbarTopPx: 0, maxWidthPx: null });
          line.element.style.display = "none";
          continue;
        }
        const offsetParent = (line.element.offsetParent as HTMLElement | null) ?? footer.parentElement ?? row;
        const origin = offsetParent.getBoundingClientRect();
        const left = Math.round(box.left - origin.left + layout.offsetLeft);
        const top = Math.round(box.top - origin.top + (box.height - 16) / 2);
        applyReplyLineMountStyles(line.element, "toolbar", { toolbarLeftPx: left, toolbarTopPx: top, maxWidthPx: layout.maxWidth });
        continue;
      }
      // Only the group's last reply can confirm the root footerless: an earlier reply's
      // inline fallback says nothing about whether the root shows a footer.
      if (!hasLaterReply) rootState.confirmedAbsent = true;
      line.turnFooter = null;
      setWaitTimer(line, null);
      // Fallback without better-paseo: a normal block inside the reply row, so the host's
      // virtual list re-measures the row height and the next message moves down instead of
      // being covered. Its left edge and width follow the reply text measured inside the
      // row (the host pads the reply body; a fixed 0 would stick out left of the text).
      // An earlier reply of a group lands here after its wait without confirming the root
      // footerless: the group's shared footer still belongs to the last reply.
      if (line.element.parentElement !== row) row.appendChild(line.element);
      const rowBox = row.getBoundingClientRect();
      const view = row.ownerDocument?.defaultView ?? null;
      const rowStyle = view && typeof view.getComputedStyle === "function" ? view.getComputedStyle(row) : null;
      const body = replyBodyBox(row, line.element);
      const layout = replyLineFallbackLayout({
        rowLeft: rowBox.left,
        rowRight: rowBox.right,
        rowPaddingLeft: parseFloat(rowStyle?.paddingLeft ?? "") || 0,
        rowPaddingRight: parseFloat(rowStyle?.paddingRight ?? "") || 0,
        bodyLeft: body ? body.left : null,
        bodyRight: body ? body.right : null,
      });
      applyReplyLineMountStyles(line.element, "inline", {
        inlineMarginLeftPx: layout.marginLeft,
        inlineMaxWidthPx: layout.maxWidth,
      });
    }
  }

  // A new pane can bring a new chat root; only a structural change that touches a chat
  // root schedules a pass.
  const discovery = new MutationObserverCtor((records) => {
    for (const record of records) {
      if (isOwnMutation(record) || record.type !== "childList") continue;
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (!touchesChatRoot(node)) continue;
        schedule();
        return;
      }
    }
  });
  discovery.observe(doc.documentElement ?? doc.body, { childList: true, subtree: true });
  const onScroll = (): void => { schedule(); };
  const onResize = (): void => { schedule(); };
  // An image-only reply falls back to the column until its picture reports a natural
  // size; the load event does not bubble, so a capture listener on the document catches
  // every image load and schedules one more (throttled) pass to align to the drawn picture.
  const onImageLoad = (event?: Event): void => {
    const target = event?.target as Element | null | undefined;
    const tagName = target && typeof target.tagName === "string" ? target.tagName.toUpperCase() : "";
    if (tagName && tagName !== "IMG") return;
    if (target && typeof target.closest === "function" && !target.closest(CHAT_SELECTOR)) return;
    schedule();
  };
  doc.addEventListener("scroll", onScroll, true);
  doc.addEventListener("load", onImageLoad, true);
  doc.defaultView?.addEventListener("resize", onResize);
  const stopStore = subscribeCardContexts(schedule);
  schedule();

  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    try { discovery.disconnect(); } catch { /* already gone */ }
    for (const observer of rootObservers.values()) {
      try { observer.disconnect(); } catch { /* already gone */ }
    }
    rootObservers.clear();
    for (const observer of rootResizeObservers.values()) {
      try { observer.disconnect(); } catch { /* already gone */ }
    }
    rootResizeObservers.clear();
    rootSizes.clear();
    rootStates.clear();
    try { doc.removeEventListener("scroll", onScroll, true); } catch { /* already gone */ }
    try { doc.removeEventListener("load", onImageLoad, true); } catch { /* already gone */ }
    try { doc.defaultView?.removeEventListener("resize", onResize); } catch { /* already gone */ }
    stopStore();
    clearLines();
    rowCache.clear();
    laterReplyMessages.clear();
  };
}
