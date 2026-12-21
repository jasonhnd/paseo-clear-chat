/**
 * Web-only prototype: one small grey speed line under each completed assistant reply.
 *
 * The plugin client API has no per-reply slot in the chat timeline, so this file mounts
 * only on the web (`Platform.OS === "web"`) and follows the conversation DOM with a
 * MutationObserver. For every turn it finds the turn's last assistant row and draws a
 * read-only line below that row: "本轮 1,800 token · 约 478 token/秒", inside the reply
 * footer better-paseo already draws when one exists, else as a zero-flow overlay.
 *
 * Readings come from the same per-turn table the answer card, the "This turn" panel and
 * the composer pill read. That table is keyed by the conversation and the reply instant;
 * the DOM row carries `data-message-id`, the assistant item's message id, and the feed
 * records message id → reply instant (`noteAssistantMessageTimes`). Each row therefore
 * looks up its own reading (`getReplyTps`): a running turn, a failed turn or any reply
 * without a reading shows nothing rather than borrowing another turn's number. Nothing is
 * written to the conversation, the timeline or the host; native platforms do nothing.
 */
import { Platform } from "react-native";
import { getReplyTps, subscribeCardContexts, type LatestTurnTps } from "./answer-context";
import { formatTokenCount } from "./turn-tps";

export const WEB_REPLY_TPS_TESTID = "web-reply-tps-line";
const LINE_ATTRIBUTE = "data-web-reply-tps";
const ROW_SELECTOR = "[data-history-row-id]";
const CHAT_SELECTOR = '[data-testid="agent-chat-scroll"]';
const TAB_PREFIX = "workspace-tab-agent_";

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

/** Whether one mounted conversation row is a user message or an assistant reply. */
export function classifyReplyRow(element: Element, id: string): ReplyRowInfo {
  const testid = element.getAttribute("data-testid");
  const messageId = element.getAttribute("data-message-id") ?? "";
  const user = testid === "user-message" || !!element.querySelector('[data-testid="user-message"]');
  if (user) return { id, messageId, user: true, reply: false };
  const reply = testid === "assistant-message" || !!element.querySelector('[data-testid="assistant-message"]');
  if (reply) return { id, messageId, user: false, reply: true };
  // better-paseo transforms assistant_message into plugin rows; those lose the host testid.
  if (element.getAttribute("data-plugin-row") === "true") {
    const text = (element as HTMLElement).innerText?.trim() ?? "";
    // Its tool / reasoning / todo rows carry their own testids; the reply footer
    // (footer-toolbar) is part of the reply row and must not count as a tool row.
    const toolish = element.querySelector('[data-testid^="tool-call"], [data-testid^="tool-"], [data-testid*="reasoning"], [data-testid^="todo"], [data-testid*="notice"], [data-testid*="permission"]');
    if (text && !toolish) return { id, messageId, user: false, reply: true };
  }
  return { id, messageId, user: false, reply: false };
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

/** The agent whose tab is in front, read from the workspace tab strip. */
function activeAgentId(doc: Document): string | null {
  const tabs = [...doc.querySelectorAll<HTMLElement>(`[data-testid^="${TAB_PREFIX}"]`)];
  if (!tabs.length) return null;
  const selected = tabs.find(tab => {
    const flag = tab.getAttribute("aria-selected") ?? tab.getAttribute("data-selected") ?? tab.getAttribute("data-state");
    if (flag === "true" || flag === "active") return true;
    return tab.getAttribute("data-active") === "true" || tab.getAttribute("aria-current") === "page";
  });
  const chosen = selected ?? tabs[0];
  const id = chosen?.getAttribute("data-testid")?.slice(TAB_PREFIX.length);
  return id || null;
}

interface MountedLine {
  element: HTMLElement;
  row: HTMLElement;
  text: string;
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
  let scheduled = false;
  let writing = false;
  const lines = new Map<string, MountedLine>();

  const schedule = (): void => {
    if (stopped || scheduled) return;
    scheduled = true;
    const run = (): void => {
      scheduled = false;
      if (!stopped) render();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 32);
  };

  function render(): void {
    const root = doc!.querySelector(CHAT_SELECTOR) ?? doc!.body;
    if (!root) return;
    const agentId = activeAgentId(doc!);
    const elements = [...root.querySelectorAll<HTMLElement>(ROW_SELECTOR)]
      .filter(element => element.parentElement?.closest(ROW_SELECTOR) === null);
    const rows = elements.flatMap(element => {
      const id = element.getAttribute("data-history-row-id") ?? "";
      if (!id) return [];
      return [{ element, info: classifyReplyRow(element, id) }];
    });
    const byId = new Map(rows.map(row => [row.info.id, row.element]));
    const wanted = new Map<string, { row: HTMLElement; reading: LatestTurnTps }>();
    for (const anchor of turnAnchorRows(rows.map(row => row.info))) {
      const reading = agentId ? getReplyTps(agentId, anchor.messageId) : null;
      const element = byId.get(anchor.id);
      if (reading && element) wanted.set(anchor.id, { row: element, reading });
    }
    writing = true;
    try {
      for (const [id, line] of lines) {
        if (!wanted.has(id) || !doc!.contains(line.row)) {
          line.element.remove();
          lines.delete(id);
        }
      }
      for (const [id, { row, reading }] of wanted) {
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
          element.style.userSelect = "none";
          line = { element, row, text: "" };
          lines.set(id, line);
        }
        line.row = row;
        if (line.text !== text) {
          line.element.textContent = text;
          line.text = text;
        }
        // Preferred mount: the reply footer better-paseo already draws under the reply
        // (footer-toolbar). One inline span on the same line adds no row and no height.
        const footer = row.querySelector('[data-testid="footer-toolbar"]');
        if (footer) {
          if (line.element.parentElement !== footer) footer.appendChild(line.element);
          line.element.style.position = "static";
          line.element.style.display = "inline";
          line.element.style.marginLeft = "8px";
          line.element.style.transform = "";
          line.element.style.zIndex = "";
          continue;
        }
        // Fallback without better-paseo: a zero-flow absolute overlay just below the row.
        const parent = row.parentElement;
        if (!parent) continue;
        if (line.element.parentElement !== parent) parent.appendChild(line.element);
        line.element.style.position = "absolute";
        line.element.style.display = "block";
        line.element.style.marginLeft = "";
        line.element.style.top = "0";
        line.element.style.left = "0";
        line.element.style.zIndex = "1";
        const offsetParent = (line.element.offsetParent as HTMLElement | null) ?? parent;
        const box = row.getBoundingClientRect();
        const origin = offsetParent.getBoundingClientRect();
        const left = Math.round(box.left - origin.left + 12);
        const top = Math.round(box.bottom - origin.top + 2);
        line.element.style.transform = `translate(${left}px, ${top}px)`;
      }
    } finally {
      writing = false;
    }
  }

  const observer = new MutationObserverCtor(() => {
    if (writing) return;
    schedule();
  });
  observer.observe(doc.documentElement ?? doc.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["style", "data-history-row-id"],
  });
  const onScroll = (): void => { schedule(); };
  const onResize = (): void => { schedule(); };
  doc.addEventListener("scroll", onScroll, true);
  doc.defaultView?.addEventListener("resize", onResize);
  const stopStore = subscribeCardContexts(schedule);
  schedule();

  return () => {
    stopped = true;
    try { observer.disconnect(); } catch { /* already gone */ }
    try { doc.removeEventListener("scroll", onScroll, true); } catch { /* already gone */ }
    try { doc.defaultView?.removeEventListener("resize", onResize); } catch { /* already gone */ }
    stopStore();
    for (const line of lines.values()) line.element.remove();
    lines.clear();
  };
}
