const installed = new WeakSet<HTMLDetailsElement>();

export function revealPopupFocus(target: EventTarget | null): void {
  if (!(target instanceof HTMLElement)) return;
  requestAnimationFrame(() => {
    if (!target.isConnected || target.ownerDocument.activeElement !== target) return;
    const box = target.getBoundingClientRect();
    const margin = 8; // Complete 3px outline + 3px offset, with breathing room.
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (box.width <= 0 || box.height <= 0 || box.width + margin * 2 > width || box.height + margin * 2 > height) return;
    if (box.top < margin || box.left < margin || box.bottom > height - margin || box.right > width - margin)
      target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  });
}

// Opening a flex-row disclosure can move its focused summary after Chromium's
// focus scroll. Observe native layout without replacing or refocusing any node.
export function installPopupFocusReveal(document: Document): void {
  for (const details of document.querySelectorAll('details')) {
    if (installed.has(details)) continue;
    installed.add(details);
    const summary = details.querySelector(':scope > summary');
    summary?.addEventListener('focus', () => revealPopupFocus(summary));
    details.addEventListener('toggle', () => {
      if (summary === document.activeElement) revealPopupFocus(summary);
    });
  }
}
