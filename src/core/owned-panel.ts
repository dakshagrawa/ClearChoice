/**
 * Private WeakSet tracking extension-owned overlay roots so hit-testing never
 * trusts a page-spoofable DOM attribute such as [data-clearchoice-panel].
 */
const ownedPanels = new WeakSet<Element>();

export function registerOwnedPanel(element: Element): void {
  ownedPanels.add(element);
}

export function isOwnedPanelElement(element: Element | null | undefined): boolean {
  for (let current: Element | null | undefined = element; current; current = current.parentElement) {
    if (ownedPanels.has(current)) return true;
  }
  return false;
}
