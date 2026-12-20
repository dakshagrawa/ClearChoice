import { FILE_SESSION_PORT, isFilePortResponseV2 } from '../shared/messages';

/** One click owns a single transient file session. */
export function mountFileAnalysis(root: HTMLElement, allowed: () => boolean): { setTarget: (file: boolean) => void; update: () => void; clear: () => void; analyze: () => void } {
  const section = document.createElement('section');
  section.className = 'cc-card cc-file-card file-analysis';
  section.hidden = true;
  section.setAttribute('aria-label', 'Downloaded HTML analysis');
  const title = document.createElement('h2');
  title.textContent = 'Downloaded HTML file';
  const disclosure = document.createElement('p');
  disclosure.textContent = 'Analyzes this document only. Findings are advisory and never saved to history.';
  const status = document.createElement('p');
  status.className = 'cc-status-line';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  section.append(title, disclosure, status);
  root.append(section);
  let port: chrome.runtime.Port | undefined;
  let intentId: string | undefined;
  let target = false;
  let approved = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    const old = port;
    port = undefined;
    if (timer) clearTimeout(timer);
    timer = undefined;
    intentId = undefined;
    approved = false;
    old?.disconnect();
  };
  const update = () => { if (!allowed() && port) close(); };
  const analyze = () => {
    if (!target || !allowed()) return;
    close();
    try {
      const connected = chrome.runtime.connect({ name: FILE_SESSION_PORT });
      port = connected;
      connected.onDisconnect.addListener(() => {
        if (port === connected) {
          close();
          status.textContent = 'Analysis ended. Select Analyze to retry.';
        }
      });
      connected.onMessage.addListener((value: unknown) => {
        if (port !== connected || !section.isConnected || !target) return;
        if (!isFilePortResponseV2(value)) {
          close();
          status.textContent = 'Analysis unavailable. Reload the page and reopen the popup.';
          return;
        }
        if (value.type === 'FILE_CLEAR') {
          close();
          status.textContent = value.status === 'file-access-required'
            ? 'Turn on “Allow access to file URLs” in Chrome extension details, then open ClearChoice again.'
            : 'Could not verify this document. Select Analyze to retry.';
        } else if (value.type === 'FILE_READY') {
          if (!allowed() || approved) { close(); return; }
          intentId = value.intentId;
          approved = true;
          status.textContent = 'Analyzing this document…';
          connected.postMessage({ type: 'FILE_APPROVE', version: 2, intentId });
        } else if (approved && allowed() && value.intentId === intentId) {
          status.textContent = value.status === 'unsupported-context'
            ? 'Not a supported English checkout context.'
            : value.findingCount
              ? `${value.findingCount} possible ${value.findingCount === 1 ? 'signal' : 'signals'} found. See the page card. Not saved.`
              : 'No matching signals found. Not a safety guarantee.';
          close();
        }
      });
      status.textContent = 'Checking document access…';
      timer = setTimeout(() => {
        close();
        status.textContent = 'Analysis timed out. Reload the page and try again.';
      }, 30_000);
      connected.postMessage({ type: 'FILE_PREPARE', version: 2 });
    } catch {
      close();
      status.textContent = 'File analysis unavailable. Reopen ClearChoice to retry.';
    }
  };
  window.addEventListener('pagehide', close);
  return { setTarget(file) { target = file; section.hidden = !file; if (!file) close(); }, update, clear: close, analyze };
}
