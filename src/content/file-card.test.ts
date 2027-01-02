import { afterEach, expect, it, vi } from 'vitest';
import { removeFileCard, renderFileCard } from './file-card';

afterEach(() => { removeFileCard(); });
it('reveals a file finding in place and collapses without dismissing', () => {
  const dismiss = vi.fn();
  renderFileCard([{ kind: 'recurring-charge', reason: 'renewal-language', screenedExcerpt: 'Renews automatically.' }], 'supported', dismiss);
  const root = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!.shadowRoot!;
  const disclosure = root.querySelector<HTMLButtonElement>('[data-finding-disclosure]')!;
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');
  disclosure.click();
  expect(disclosure.getAttribute('aria-expanded')).toBe('true');
  root.querySelector<HTMLButtonElement>('[data-clearchoice-collapse]')!.click();
  expect(dismiss).not.toHaveBeenCalled();
  root.querySelector<HTMLButtonElement>('[data-clearchoice-open]')!.click();
  expect(disclosure.getAttribute('aria-expanded')).toBe('true');
});

it('keeps the file disclosure accessible label exact in both states',()=>{
 renderFileCard([{kind:'disclosed-fee',reason:'stated-additional-fee',screenedExcerpt:'A service fee applies to this order.'}],'supported',()=>undefined);
 const host=Array.from(document.querySelectorAll('div')).find(el=>el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;const button=host.shadowRoot!.querySelector<HTMLButtonElement>('[data-finding-disclosure]')!;
 expect(button.getAttribute('aria-label')).toBe('Disclosed fee');button.click();expect(button.getAttribute('aria-label')).toBe('Disclosed fee');button.click();expect(button.getAttribute('aria-label')).toBe('Disclosed fee');
});

it('renders structured summary only and strips unlabeled tokens in the file card DOM', () => {
  renderFileCard([{
    kind: 'recurring-charge',
    reason: 'renewal-language',
    screenedExcerpt: 'Your order for Jane Doe (code K9X4M / purple-tiger-42 / AB12) renews at $19.99/mo',
  }], 'supported', () => undefined);
  const root = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!.shadowRoot!;
  expect(root.querySelector('.cc-cue')?.textContent).toBe('$19.99/mo');
  expect(root.querySelector('.disclosure-preview')).toBeNull();
  expect(root.querySelector('.evidence')?.textContent).toBe('Automatic renewal language detected ($19.99 per month).');
  expect(root.textContent).not.toMatch(/Jane|Doe|K9X4M|purple-tiger-42|AB12/i);
});

it('renders deadline duration cue pills and normalizes mismatched (kind, reason) structured summaries in the file card', () => {
  renderFileCard([
    {
      kind: 'deadline-countdown-message',
      reason: 'visible-deadline-or-countdown',
      screenedExcerpt: 'Deadline or countdown message detected (15 minutes).',
    },
    {
      kind: 'recurring-charge',
      reason: 'price-cadence',
      screenedExcerpt: 'Preselected paid option detected ($5).',
    },
  ], 'supported', () => undefined);
  const root = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!.shadowRoot!;
  const articles = root.querySelectorAll('article');
  expect(articles[0].querySelector('.cc-cue')?.textContent).toBe('15 minutes');
  expect(articles[0].querySelector('.evidence')?.textContent).toBe('Deadline or countdown message detected (15 minutes).');
  expect(articles[1].querySelector('.evidence')?.textContent).toBe('Recurring charge detected.');
  expect(root.textContent).not.toContain('Preselected paid option detected ($5).');
});

it('removes the local file card when extension context invalidates and keeps it on benign worker idle', () => {
  const listeners: (() => void)[] = [];
  const disconnect = vi.fn();
  const connect = vi.fn((info?: { name?: string }) => ({
    name: info?.name,
    onDisconnect: {
      addListener: (fn: () => void) => { listeners.push(fn); },
      removeListener: (fn: () => void) => {
        const idx = listeners.indexOf(fn);
        if (idx >= 0) listeners.splice(idx, 1);
      },
    },
    disconnect,
  }));
  const runtime: { id?: string; connect: typeof connect } = { id: 'extension-id', connect };
  const previousChrome = (globalThis as { chrome?: unknown }).chrome;
  (globalThis as { chrome?: unknown }).chrome = { runtime };
  const onCleanup = vi.fn();
  try {
    renderFileCard(
      [{ kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Recurring charge detected ($12 per month).' }],
      'supported',
      () => undefined,
      undefined,
      onCleanup,
    );
    expect(connect).toHaveBeenCalledWith({ name: 'CLEARCHOICE_FILE_CARD_ALIVE_V1' });
    expect(document.querySelector('[data-clearchoice-panel]')).not.toBeNull();
    expect(listeners).toHaveLength(1);
    // Benign worker idle disconnect while runtime.id is still valid must preserve the card.
    listeners[0]();
    expect(document.querySelector('[data-clearchoice-panel]')).not.toBeNull();
    expect(onCleanup).not.toHaveBeenCalled();
    // Extension reload / file URL access revocation clears runtime.id and removes the card.
    runtime.id = undefined;
    listeners[0]();
    expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
    expect(onCleanup).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
  } finally {
    if (previousChrome === undefined) delete (globalThis as { chrome?: unknown }).chrome;
    else (globalThis as { chrome?: unknown }).chrome = previousChrome;
  }
});
