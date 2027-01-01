import { subscribeDocumentVisibility } from "./unanswered-badges";
import { isVisibleFocusSurface } from "./components/web-focus";

/**
 * Tells a page when it is shown again so it can read its data quietly.
 *
 * The page listens on two signals: the document becoming visible (a tab or window came
 * back), and the window regaining focus (a desktop app switch, where the page may have
 * stayed visible the whole time). A screen that stays mounted under another route in the
 * same window fires neither: the host keeps an inactive route mounted and hides it with
 * `hidden` and `display: none`. Watching the page's ancestors for that state to clear is
 * the third signal, so returning from another page inside the app reads again as well.
 *
 * No timer runs here: a hidden page never reads.
 */

export type ShownRefreshReason = "visible" | "focus";

export interface ShownRefreshOptions {
  onShown(reason: ShownRefreshReason): void;
  /** The page's outermost element; null on hosts without a DOM. */
  getRoot?: () => Element | null;
}

function documentVisible(): boolean {
  const document = (globalThis as { document?: { visibilityState?: string } }).document;
  return document === undefined || document.visibilityState !== "hidden";
}

/** Whether a page root is on screen: the document visible and not covered by another page. */
export function isPageShown(root?: Element | null): boolean {
  if (!documentVisible()) return false;
  if (!root) return true;
  return isVisibleFocusSurface(root as HTMLElement);
}

interface WindowLike {
  addEventListener?: (type: string, handler: () => void) => void;
  removeEventListener?: (type: string, handler: () => void) => void;
}

export function installShownRefresh(options: ShownRefreshOptions): () => void {
  // 1. Document visibility: only the hidden -> visible transition counts.
  let hidden = !documentVisible();
  const stopVisibility = subscribeDocumentVisibility(() => {
    const next = !documentVisible();
    if (next === hidden) return;
    hidden = next;
    if (!hidden) options.onShown("visible");
  });

  // 2. Window focus: the page may have been visible all along (desktop app switch).
  const win = (globalThis as { window?: WindowLike }).window;
  const onFocus = (): void => {
    if (!documentVisible()) return;
    const root = options.getRoot?.();
    if (root && !isVisibleFocusSurface(root as HTMLElement)) return;
    options.onShown("focus");
  };
  win?.addEventListener?.("focus", onFocus);

  // 3. Same-window navigation: an inactive route stays mounted with its container hidden.
  // Watching the ancestor attributes fires when that container is shown again.
  let stopObserver: (() => void) | null = null;
  const root = options.getRoot?.();
  const Observer = (globalThis as { MutationObserver?: typeof MutationObserver }).MutationObserver;
  if (root && typeof Observer === "function" && typeof root.closest === "function") {
    let visible = isVisibleFocusSurface(root as HTMLElement);
    const observer = new Observer(() => {
      const next = isVisibleFocusSurface(root as HTMLElement);
      const was = visible;
      visible = next;
      if (next && !was && documentVisible()) options.onShown("visible");
    });
    let node: Element | null = root;
    for (let depth = 0; node && depth < 64; depth += 1) {
      observer.observe(node, { attributes: true, attributeFilter: ["hidden", "style", "aria-hidden", "inert", "class"] });
      node = node.parentElement ?? null;
    }
    stopObserver = () => observer.disconnect();
  }

  return () => {
    stopVisibility();
    win?.removeEventListener?.("focus", onFocus);
    stopObserver?.();
  };
}
