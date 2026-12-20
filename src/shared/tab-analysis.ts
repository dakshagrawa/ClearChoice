export async function isCurrentActiveTab(tabId: number): Promise<boolean> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab !== undefined) return tab.id === tabId;
  // In an MV3 service worker (no window), Chrome resolves currentWindow to the
  // OS-focused browser window, which can briefly be empty during modal transitions.
  const [lastFocused] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return lastFocused?.id === tabId;
}

/**
 * Checks that the target tab remains active for an explicit site-enable flow.
 * Allows transient empty window queries immediately after a native Chrome
 * permission prompt closes on ChromeOS/Linux, while failing closed if another
 * tab is active, the tab is inactive, or the tab moved to a different window.
 */
export async function isEnableTargetTabActive(tabId: number, expectedWindowId?: number): Promise<boolean> {
  const current = await chrome.tabs.query({ active: true, currentWindow: true });
  if (current.length > 0) return current[0]?.id === tabId;
  const lastFocused = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (lastFocused.length > 0) return lastFocused[0]?.id === tabId;
  try {
    const tab = await chrome.tabs.get(tabId);
    return tab.id === tabId
      && tab.active === true
      && (expectedWindowId === undefined || tab.windowId === expectedWindowId);
  } catch {
    return false;
  }
}
