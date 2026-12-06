export function isTextEditor(node: Element | null | undefined): boolean {
  return !!((node as HTMLElement | null | undefined)?.isContentEditable
    || node?.closest?.('input, textarea, select, [role="textbox"], [data-testid="option-custom-input"]'));
}

// Plugin screens have no active flag. Ignore views the host has hidden or detached.
export function isVisibleFocusSurface(node: HTMLElement): boolean {
  return node.isConnected !== false && node.ownerDocument?.visibilityState !== "hidden"
    && !node.closest?.('[hidden], [inert], [aria-hidden="true"]')
    && (node.checkVisibility?.({ visibilityProperty: true }) ?? node.getClientRects?.().length !== 0);
}
