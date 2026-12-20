export async function queryActiveBrowserTab(): Promise<chrome.tabs.Tab | undefined> {
  const current = await chrome.tabs.query({ active: true, currentWindow: true });
  if (current.length > 0) return current[0];
  // In an MV3 service worker (no window), Chrome resolves currentWindow to the
  // OS-focused browser window, which can briefly be empty during popup or modal
  // permission transitions. Only fall back to an unambiguous single normal window.
  const lastFocused = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (lastFocused.length > 0) return lastFocused[0];
  const normal = await chrome.tabs.query({ active: true, windowType: 'normal' });
  return normal.length === 1 ? normal[0] : undefined;
}

export async function isCurrentActiveTab(tabId: number): Promise<boolean> {
  const tab = await queryActiveBrowserTab();
  return tab?.id === tabId;
}

/**
 * Checks that the target tab remains active for an explicit site-enable flow.
 * Allows transient empty window queries immediately after a native Chrome
 * permission prompt closes on ChromeOS/Linux, while failing closed if another
 * tab is active, the tab is inactive, or the tab moved to a different window.
 */
export async function isEnableTargetTabActive(tabId: number, expectedWindowId?: number): Promise<boolean> {
  const matchesWindow = (tab: { windowId?: number } | undefined) =>
    expectedWindowId === undefined || tab?.windowId === expectedWindowId;
  const current = await chrome.tabs.query({ active: true, currentWindow: true });
  if (current.length > 0) return current[0]?.id === tabId && matchesWindow(current[0]);
  const lastFocused = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (lastFocused.length > 0) return lastFocused[0]?.id === tabId && matchesWindow(lastFocused[0]);
  const normal = await chrome.tabs.query({ active: true, windowType: 'normal' });
  if (normal.length > 1) return false;
  if (normal.length === 1) return normal[0]?.id === tabId && matchesWindow(normal[0]);
  try {
    const tab = await chrome.tabs.get(tabId);
    return tab.id === tabId
      && tab.active === true
      && matchesWindow(tab);
  } catch {
    return false;
  }
}
