/**
 * Web-only prototype: one small grey speed line under each completed assistant reply.
 *
 * The plugin client API has no per-reply slot in the chat timeline, so this file mounts
 * only on the web (`Platform.OS === "web"`) and follows each conversation's DOM with a
 * MutationObserver. For every turn it finds the turn's last assistant row and draws a
 * read-only line on that reply's footer row: "本轮 1,800 token · 约 478 token/秒", inside
 * the reply footer better-paseo already draws when one exists, else as a zero-flow overlay.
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
 * One anchor per turn: the turn's last assistant row. A turn is the rows after a user
 * message up to the next user message (or the end of the mounted rows). Only the anchor
 * carries the line, so a reply split into several blocks gets one line under its last block.
 */
export function turnAnchorRows(rows: readonly ReplyRowInfo[]): ReplyRowInfo[] {
  const anchors: ReplyRowInfo[] = [];
  let lastReply: ReplyRowInfo | null = null;
  for (const row of rows) {
    if (row.user) {
      if (lastReply !== null) anchors.push(lastReply);
      lastReply = null;
    } else if (row.reply) {
      lastReply = row;
    }
  }
  if (lastReply !== null) anchors.push(lastReply);
  return anchors;
}

interface MountedLine {
  element: HTMLElement;
  row: HTMLElement;
  text: string;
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

  const watchRoot = (root: Element): void => {
    if (rootObservers.has(root)) return;
    const observer = new MutationObserverCtor((records) => {
      for (const record of records) {
        if (isOwnNode(record.target)) continue;
        schedule();
        return;
      }
    });
    // Structural changes only: no style attributes and no streaming text characters.
    observer.observe(root, { childList: true, subtree: true });
    rootObservers.set(root, observer);
  };

  function clearLines(): void {
    for (const line of lines.values()) line.element.remove();
    lines.clear();
  }

  function render(): void {
    const roots = [...doc!.querySelectorAll(CHAT_SELECTOR)];
    if (!roots.length) {
      clearLines();
      return;
    }
    for (const root of roots) watchRoot(root);
    const live = new Set<string>();
    const wanted = new Map<string, { row: HTMLElement; footer: Element | null; reading: LatestTurnTps }>();

    for (const root of roots) {
      const rows = [...root.querySelectorAll<HTMLElement>(ROW_SELECTOR)]
        .filter(element => element.parentElement?.closest(ROW_SELECTOR) === null)
        .flatMap(element => {
          const id = element.getAttribute("data-history-row-id") ?? "";
          if (!id) return [];
          const messageId = element.getAttribute("data-message-id") ?? "";
          const signature = `${messageId}|${element.getAttribute("data-testid") ?? ""}|${element.getAttribute("data-plugin-row") ?? ""}`;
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
      for (const anchor of turnAnchorRows(rows.map(row => row.info))) {
        const element = byId.get(anchor.id);
        if (!element) continue;
        if (agentIdForAssistantMessage(anchor.messageId) !== agentId) continue;
        const reading = getReplyTps(agentId, anchor.messageId);
        if (!reading) continue;
        wanted.set(anchor.id, { row: element, footer: element.querySelector('[data-testid="footer-toolbar"]'), reading });
      }
    }
    // Drop cache entries for rows no longer on screen.
    if (rowCache.size > 300) {
      for (const id of rowCache.keys()) if (!live.has(id)) rowCache.delete(id);
    }

    for (const [id, line] of lines) {
      if (!wanted.has(id) || !doc!.contains(line.row)) {
        line.element.remove();
        lines.delete(id);
      }
    }
    for (const [id, { row, footer, reading }] of wanted) {
      const text = replyTpsLineText(reading, options.locale);
      let line = lines.get(id);
      if (!line) {
        const element = doc!.createElement("span");
        element.setAttribute("data-testid", WEB_REPLY_TPS_TESTID);
        element.setAttribute(LINE_ATTRIBUTE, id);
        element.setAttribute("aria-hidden", "true");
        element.setAttribute("data-paseo-markdown-ignore", "true");
        // Out of flow in both mounts: never changes the row or footer height at any width.
        element.style.position = "absolute";
        element.style.top = "0";
        element.style.left = "0";
        element.style.display = "block";
        element.style.pointerEvents = "none";
        element.style.fontSize = "11px";
        element.style.lineHeight = "16px";
        element.style.color = "#8a8a8f";
        element.style.whiteSpace = "nowrap";
        element.style.overflow = "hidden";
        element.style.textOverflow = "ellipsis";
        element.style.userSelect = "none";
        element.style.zIndex = "1";
        line = { element, row, text: "" };
        lines.set(id, line);
      }
      line.row = row;
      if (line.text !== text) {
        line.element.textContent = text;
        line.text = text;
      }
      if (footer) {
        // Preferred mount: the reply footer better-paseo already draws under the reply.
        // The span is absolute inside it, so the footer keeps one line at every width.
        if (line.element.parentElement !== footer) footer.appendChild(line.element);
        const box = footer.getBoundingClientRect();
        const offsetParent = (line.element.offsetParent as HTMLElement | null) ?? footer.parentElement ?? row;
        const origin = offsetParent.getBoundingClientRect();
        const maxWidth = Math.max(60, Math.round(box.width * 0.62));
        line.element.style.maxWidth = `${maxWidth}px`;
        const width = Math.min(line.element.getBoundingClientRect().width || maxWidth, maxWidth);
        const left = Math.round(box.right - origin.left - width - 8);
        const top = Math.round(box.top - origin.top + (box.height - 16) / 2);
        line.element.style.transform = `translate(${left}px, ${top}px)`;
        continue;
      }
      // Fallback without better-paseo: a zero-flow overlay just below the row.
      const parent = row.parentElement;
      if (!parent) continue;
      if (line.element.parentElement !== parent) parent.appendChild(line.element);
      const box = row.getBoundingClientRect();
      const offsetParent = (line.element.offsetParent as HTMLElement | null) ?? parent;
      const origin = offsetParent.getBoundingClientRect();
      line.element.style.maxWidth = `${Math.max(60, Math.round(box.width - 24))}px`;
      const left = Math.round(box.left - origin.left + 12);
      const top = Math.round(box.bottom - origin.top + 2);
      line.element.style.transform = `translate(${left}px, ${top}px)`;
    }
  }

  // A new pane can bring a new chat root; structural mutations on the document find it.
  const discovery = new MutationObserverCtor((records) => {
    for (const record of records) {
      if (isOwnNode(record.target)) continue;
      schedule();
      return;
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
    try { doc.removeEventListener("scroll", onScroll, true); } catch { /* already gone */ }
    try { doc.defaultView?.removeEventListener("resize", onResize); } catch { /* already gone */ }
    stopStore();
    clearLines();
    rowCache.clear();
  };
}
