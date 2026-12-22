/**
 * Web-only prototype: one small grey speed line under each completed assistant reply.
 *
 * The plugin client API has no per-reply slot in the chat timeline, so this file mounts
 * only on the web (`Platform.OS === "web"`) and follows each conversation's DOM with a
 * MutationObserver. For every turn it finds the turn's last assistant row that has a
 * reading and draws a read-only line on that reply's footer row: "本轮 1,800 token · 约
 * 478 token/秒", inside the reply footer better-paseo already draws when one exists; without
 * that footer it adds one in-flow block inside the reply row so the virtual list re-measures
 * the row height.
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
const RENDER_THROTTLE_MS = 150;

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
  const knownReply = !!agentIdForAssistantMessage(messageId);
  return { id, messageId, user: false, reply: hostReply || knownReply };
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
  hasFooter: boolean;
  now: number;
  firstSeenAt: number;
  rootHasFooter: boolean;
  rootSeenFooter: boolean;
  rootConfirmedAbsent: boolean;
  footerGoneAt: number | null;
}

export interface ReplyLinePlacementDecision {
  placement: "footer" | "inline" | "wait";
  /** For a wait: ms until the next check, or null while the root still shows footers. */
  waitMs: number | null;
}

/**
 * Whether the line can be drawn now, must wait for a footer that may still be mounting, or
 * goes in-flow. A line that first shows up without a footer waits one short stretch: the
 * footer plugin mounts after the row, and an in-flow block inserted in that gap changes
 * the row height the footer measures. A root that has never shown a footer is confirmed
 * footerless after one full wait, so rows scrolled in later go in-flow at once. A root
 * whose footers disappear later waits one stretch again before going in-flow.
 */
export function replyLinePlacement(input: ReplyLinePlacementInput): ReplyLinePlacementDecision {
  if (input.hasFooter) return { placement: "footer", waitMs: null };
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

function setInlineStyle(
  element: HTMLElement,
  property: "position" | "top" | "left" | "display" | "marginTop" | "marginLeft" | "maxWidth" | "transform" | "zIndex",
  value: string,
): void {
  if (element.style[property] !== value) element.style[property] = value;
}

export const FOOTER_SELECTOR = '[data-testid="footer-toolbar"]';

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
 * The bounding box of the reply body inside one row: the first visible block-level element
 * that owns reply text (a table cell uses the whole table), or, when the reply has no text,
 * the first visible image. Our own line is ignored. Returns null when nothing is measurable.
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
    if (box) return box;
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
 * The reply row of one turn that carries the line: the last reply row with a reading, so a
 * trailing notice or empty row without a reading does not take the turn's reading away
 * from the reply above it.
 */
export function chooseTurnAnchor(
  turn: readonly ReplyRowInfo[],
  resolve: (row: ReplyRowInfo) => LatestTurnTps | null,
): { row: ReplyRowInfo; reading: LatestTurnTps } | null {
  for (let index = turn.length - 1; index >= 0; index -= 1) {
    const row = turn[index];
    if (!row) continue;
    const reading = resolve(row);
    if (reading) return { row, reading };
  }
  return null;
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

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastRenderAt = 0;
  const lines = new Map<string, MountedLine>();
  const rowCache = new Map<string, CachedRow>();
  const rootObservers = new Map<Element, MutationObserver>();
  const rootStates = new Map<Element, RootState>();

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

  const watchRoot = (root: Element): void => {
    if (rootObservers.has(root)) return;
    const observer = new MutationObserverCtor((records) => {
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
        if (isOwnMutation(record)) continue;
        schedule();
        return;
      }
    });
    // Structural changes only: no style attributes and no streaming text characters.
    observer.observe(root, { childList: true, subtree: true });
    rootObservers.set(root, observer);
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

  function render(): void {
    const roots = [...doc!.querySelectorAll(CHAT_SELECTOR)];
    for (const [root, observer] of [...rootObservers]) {
      if (roots.includes(root)) continue;
      try { observer.disconnect(); } catch { /* already gone */ }
      rootObservers.delete(root);
      rootStates.delete(root);
    }
    if (!roots.length) {
      clearLines();
      return;
    }
    for (const root of roots) watchRoot(root);
    const live = new Set<string>();
    const wanted = new Map<string, { row: HTMLElement; root: Element; footer: Element | null; reading: LatestTurnTps; rootState: RootState; rootHasFooter: boolean }>();
    const now = Date.now();

    for (const root of roots) {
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
          const knownAgent = agentIdForAssistantMessage(messageId);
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
        agentId = agentIdForAssistantMessage(row.info.messageId);
        if (agentId) break;
      }
      if (!agentId) continue;
      const byId = new Map(rows.map(row => [row.info.id, row.element]));
      for (const turn of turnReplyRows(rows.map(row => row.info))) {
        const picked = chooseTurnAnchor(turn, row => (
          agentIdForAssistantMessage(row.messageId) === agentId ? getReplyTps(agentId, row.messageId) : null
        ));
        if (!picked) continue;
        const element = byId.get(picked.row.id);
        if (!element) continue;
        wanted.set(picked.row.id, {
          row: element,
          root,
          footer: element.querySelector(FOOTER_SELECTOR),
          reading: picked.reading,
          rootState,
          rootHasFooter,
        });
      }
    }
    // Drop cache entries for rows no longer on screen.
    if (rowCache.size > 300) {
      for (const id of rowCache.keys()) if (!live.has(id)) rowCache.delete(id);
    }

    for (const [id, line] of lines) {
      if (!wanted.has(id) || !doc!.contains(line.row)) {
        clearWaitTimer(line);
        line.element.remove();
        lines.delete(id);
      }
    }
    for (const [id, { row, root, footer, reading, rootState, rootHasFooter }] of wanted) {
      const text = replyTpsLineText(reading, options.locale);
      let line = lines.get(id);
      if (!line) {
        const element = doc!.createElement("span");
        element.setAttribute("data-testid", WEB_REPLY_TPS_TESTID);
        element.setAttribute(LINE_ATTRIBUTE, id);
        element.setAttribute("aria-hidden", "true");
        element.setAttribute("data-paseo-markdown-ignore", "true");
        element.style.pointerEvents = "none";
        element.style.fontSize = "11px";
        element.style.lineHeight = "16px";
        element.style.color = "#8a8a8f";
        element.style.whiteSpace = "nowrap";
        element.style.overflow = "hidden";
        element.style.textOverflow = "ellipsis";
        element.style.userSelect = "none";
        line = { element, row, root, text: "", waitRow: null, waitSince: null, waitTimer: null };
        lines.set(id, line);
      }
      line.row = row;
      line.root = root;
      if (line.text !== text) {
        line.element.textContent = text;
        line.text = text;
      }
      if (footer) {
        // Preferred mount: the reply footer better-paseo already draws under the reply.
        // The span stays out of the footer's flex flow so the footer keeps one 24px line at
        // every width; it is placed after the existing content and given only the space
        // that is left, so it never covers a clock or a button.
        line.waitRow = null;
        line.waitSince = null;
        clearWaitTimer(line);
        if (line.element.parentElement !== footer) footer.appendChild(line.element);
        line.element.style.position = "absolute";
        line.element.style.top = "0";
        line.element.style.left = "0";
        line.element.style.display = "block";
        setInlineStyle(line.element, "marginTop", "");
        setInlineStyle(line.element, "marginLeft", "");
        line.element.style.zIndex = "1";
        const box = footer.getBoundingClientRect();
        let contentRight = box.left;
        for (const child of [...footer.children]) {
          if (child === line.element) continue;
          const childBox = child.getBoundingClientRect();
          if (childBox.width > 0 && childBox.height > 0 && childBox.right > contentRight) contentRight = childBox.right;
        }
        const available = Math.round(box.right - Math.max(box.left + 8, contentRight + 8) - 8);
        if (available < 30) {
          line.element.style.display = "none";
          continue;
        }
        line.element.style.maxWidth = `${available}px`;
        const offsetParent = (line.element.offsetParent as HTMLElement | null) ?? footer.parentElement ?? row;
        const origin = offsetParent.getBoundingClientRect();
        const width = Math.min(line.element.getBoundingClientRect().width || available, available);
        const left = Math.round(box.right - origin.left - width - 8);
        const top = Math.round(box.top - origin.top + (box.height - 16) / 2);
        line.element.style.transform = `translate(${left}px, ${top}px)`;
        continue;
      }
      // No footer yet: wait one stretch before going in-flow. A footer plugin can mount
      // after the row; drawing an in-flow block in that gap changes the row height it
      // measures. During the wait a late footer is filled directly, and a row rebuilt by
      // the virtual list starts the wait over on its new element.
      if (line.waitRow !== row) {
        line.waitRow = row;
        line.waitSince = now;
      }
      const gate = replyLinePlacement({
        hasFooter: false,
        now,
        firstSeenAt: line.waitSince ?? now,
        rootHasFooter,
        rootSeenFooter: rootState.seenFooter,
        rootConfirmedAbsent: rootState.confirmedAbsent,
        footerGoneAt: rootState.footerGoneAt,
      });
      if (gate.placement === "wait") {
        if (line.element.parentElement !== null) line.element.remove();
        setWaitTimer(line, gate.waitMs);
        continue;
      }
      rootState.confirmedAbsent = true;
      setWaitTimer(line, null);
      // Fallback without better-paseo: a normal block inside the reply row, so the host's
      // virtual list re-measures the row height and the next message moves down instead of
      // being covered. Its left edge and width follow the reply text measured inside the
      // row (the host pads the reply body; a fixed 0 would stick out left of the text).
      if (line.element.parentElement !== row) row.appendChild(line.element);
      setInlineStyle(line.element, "position", "static");
      setInlineStyle(line.element, "top", "");
      setInlineStyle(line.element, "left", "");
      setInlineStyle(line.element, "display", "block");
      setInlineStyle(line.element, "marginTop", "2px");
      setInlineStyle(line.element, "transform", "");
      setInlineStyle(line.element, "zIndex", "");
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
      setInlineStyle(line.element, "marginLeft", `${layout.marginLeft}px`);
      setInlineStyle(line.element, "maxWidth", layout.maxWidth === null ? "100%" : `${layout.maxWidth}px`);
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
  doc.addEventListener("scroll", onScroll, true);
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
    rootStates.clear();
    try { doc.removeEventListener("scroll", onScroll, true); } catch { /* already gone */ }
    try { doc.defaultView?.removeEventListener("resize", onResize); } catch { /* already gone */ }
    stopStore();
    clearLines();
    rowCache.clear();
  };
}
