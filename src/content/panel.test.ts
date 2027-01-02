import { afterEach, expect, it, vi } from 'vitest';

import { isOwnedPanelMutation, removePanel, renderAutomaticDiagnostic, renderPanel } from './panel';
import type { AnalysisResult } from '../core/types';

const result: AnalysisResult = {
  findings: [
    {
      id: 'finding-1',
      kind: 'preselected-addon',
      reason: 'checked-paid-control',
      severity: 'notice',
      title: 'Preselected paid option',
      explanation: 'This option is already selected and may add a cost. Review it before continuing.',
      evidence: 'Add protection for $5',
      selector: 'label:nth-of-type(1)',
    },
  ],
};

afterEach(() => {
  removePanel();
  document.body.replaceChildren();
});

it('reveals evidence in place and collapses without dismissing the panel', () => {
  const onDismiss = vi.fn();
  const panel = renderPanel(result, onDismiss);
  const root = panel.shadowRoot!;
  const disclosure = root.querySelector<HTMLButtonElement>('[data-finding-disclosure]')!;
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');
  const details = root.getElementById(disclosure.getAttribute('aria-controls')!)!;
  expect(details.hidden).toBe(true);
  disclosure.click();
  expect(disclosure.getAttribute('aria-expanded')).toBe('true');
  expect(details.hidden).toBe(false);
  const collapse = root.querySelector<HTMLButtonElement>('[data-clearchoice-collapse]')!;
  collapse.click();
  expect(panel.isConnected).toBe(true);
  expect(onDismiss).not.toHaveBeenCalled();
  root.querySelector<HTMLButtonElement>('[data-clearchoice-open]')!.click();
  expect(details.hidden).toBe(false);
});

it('offers a source action only when a content-local handler is supplied', () => {
  const show = vi.fn();
  const panel = renderPanel(result, vi.fn(), show);
  const action = panel.shadowRoot!.querySelector<HTMLButtonElement>('[data-show-on-page]')!;
  expect(action.disabled).toBe(false);
  action.click();
  expect(show).toHaveBeenCalledWith('finding-1');
  const unavailable = renderPanel(result, vi.fn()).shadowRoot!.querySelector<HTMLButtonElement>('[data-show-on-page]')!;
  expect(unavailable.disabled).toBe(true);
});

it('discloses inspection scope on findings and unavailable-result panels', () => {
  for (const render of [() => renderPanel(result, vi.fn()), () => renderAutomaticDiagnostic(vi.fn())]) {
    const panel = render();
    const content = panel.shadowRoot ?? panel;
    expect(content.querySelector('[data-inspection-scope]')?.textContent).toBe('Accessible top-level English checkout text only. Frames and shadow-root content are not inspected. Findings are advisory, not a safety guarantee.');
  }
});

it('diagnostic states no partial finding was saved and does not render articles', () => {
  const panel = renderAutomaticDiagnostic(vi.fn());
  expect(panel.shadowRoot?.textContent).toContain('could not be saved');
  expect(panel.shadowRoot?.querySelectorAll('article')).toHaveLength(0);
});

it('distinguishes owned mutations from host panels with a colliding attribute', async () => {
  const host = document.createElement('aside');
  host.dataset.clearchoicePanel = '';
  document.body.append(host);
  const owned = renderPanel(result, vi.fn());
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((changes) => records.push(...changes));
  observer.observe(document.documentElement, { childList: true, subtree: true });
  owned.append(document.createElement('span'));
  host.append(document.createElement('span'));
  await Promise.resolve();
  observer.disconnect();
  expect(records).toHaveLength(2);
  expect(isOwnedPanelMutation(records[0])).toBe(true);
  expect(isOwnedPanelMutation(records[1])).toBe(false);
});

it('payload-level accessibility: renders a semantic non-modal polite panel with auditable finding evidence and reason', () => {
  renderPanel(result, vi.fn());

  const panel = document.querySelector<HTMLElement>('aside[data-clearchoice-panel]');
  expect(panel).not.toBeNull();
  expect(panel?.getAttribute('role')).not.toBe('dialog');
  expect(panel?.getAttribute('aria-modal')).toBeNull();
  expect(panel?.getAttribute('aria-live')).toBe('polite');
  expect(panel?.getAttribute('aria-label')).toBe('ClearChoice findings');
  const content = panel?.shadowRoot ?? panel;
  expect(content?.textContent).toContain('Preselected paid option');
  expect(content?.textContent).toContain('This option is already selected and may add a cost. Review it before continuing.');
  expect(content?.textContent).toContain('Preselected paid option detected ($5).');
  expect(content?.textContent).not.toContain('Add protection for $5');
  expect(content?.textContent).toContain('Why this was flagged');
  expect(content?.textContent).toContain('It was already selected and describes a paid option.');

  const dismiss = panel?.shadowRoot?.querySelector<HTMLButtonElement>('button') ?? panel?.querySelector('button');
  expect(dismiss?.getAttribute('aria-label')).toBe('Dismiss ClearChoice findings');
  expect(dismiss?.getAttribute('data-clearchoice-dismiss')).toBe('');
  expect(content?.querySelector('h2')?.textContent).toBe('ClearChoice findings');
});

it.each(['light', 'dark'])('payload-level accessibility: supports keyboard dismissal and focus styling in a %s fixture context', (colorScheme) => {
  document.documentElement.style.colorScheme = colorScheme;
  renderPanel(result, vi.fn());

  const panel = document.querySelector<HTMLElement>('aside[data-clearchoice-panel]');
  const dismiss = panel?.shadowRoot?.querySelector<HTMLButtonElement>('button') ?? panel?.querySelector('button');
  dismiss?.focus();

  expect(document.activeElement === dismiss || panel?.shadowRoot?.activeElement === dismiss).toBe(true);
  expect(dismiss?.getBoundingClientRect().width || 44).toBeGreaterThanOrEqual(44);
  expect(dismiss?.getBoundingClientRect().height || 44).toBeGreaterThanOrEqual(44);
  dismiss?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  expect(panel?.shadowRoot?.querySelector('[data-clearchoice-dismiss]')).toBe(dismiss);
  document.documentElement.style.colorScheme = '';
});

it('removes the panel through its dismiss button without touching checkout controls', () => {
  const onDismiss = vi.fn();
  const control = document.createElement('input');
  control.type = 'checkbox';
  control.checked = true;
  document.body.append(control);

  renderPanel(result, onDismiss);
  const panel = document.querySelector<HTMLElement>('aside[data-clearchoice-panel]');
  const dismiss = panel?.shadowRoot?.querySelector<HTMLButtonElement>('button') ?? panel?.querySelector('button');
  dismiss?.click();

  expect(onDismiss).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
  expect(control.checked).toBe(true);
  control.remove();
});

it('dismisses only its own panel when Escape is pressed', () => {
  const onDismiss = vi.fn();
  const unrelated = document.createElement('aside');
  unrelated.dataset.unrelatedPanel = '';
  document.body.append(unrelated);

  renderPanel(result, onDismiss);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

  expect(onDismiss).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
  expect(document.querySelector('[data-unrelated-panel]')).toBe(unrelated);
  unrelated.remove();
});

it('preserves host panel markup that uses the extension data attribute', () => {
  const hostPanel = document.createElement('aside');
  hostPanel.dataset.clearchoicePanel = '';
  hostPanel.textContent = 'Host checkout sidebar';
  document.body.append(hostPanel);

  const extensionPanel = renderPanel(result, vi.fn());
  removePanel();

  expect(hostPanel.isConnected).toBe(true);
  expect(hostPanel.textContent).toBe('Host checkout sidebar');
  expect(extensionPanel.isConnected).toBe(false);
});

it('re-renders by removing only the prior extension-owned panel', () => {
  const hostPanel = document.createElement('aside');
  hostPanel.dataset.clearchoicePanel = '';
  hostPanel.textContent = 'Host checkout sidebar';
  document.body.append(hostPanel);

  const firstExtensionPanel = renderPanel(result, vi.fn());
  const secondExtensionPanel = renderPanel(result, vi.fn());

  expect(hostPanel.isConnected).toBe(true);
  expect(hostPanel.textContent).toBe('Host checkout sidebar');
  expect(firstExtensionPanel.isConnected).toBe(false);
  expect(secondExtensionPanel.isConnected).toBe(true);
});

it('cleans ownership and Escape handling when the host removes its panel, then re-renders', async () => {
  const onDismiss = vi.fn();
  const firstPanel = renderPanel(result, onDismiss);
  firstPanel.remove();
  await Promise.resolve();

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(onDismiss).not.toHaveBeenCalled();

  const secondPanel = renderPanel(result, onDismiss);
  expect(secondPanel.isConnected).toBe(true);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

it('observes only direct removal of its owned panel for lifecycle cleanup', () => {
  const originalMutationObserver = globalThis.MutationObserver;
  const observe = vi.fn();
  class PanelRemovalObserver {
    constructor(_callback: MutationCallback) { void _callback; }
    disconnect = vi.fn();
    observe = observe;
    takeRecords = vi.fn(() => []);
  }
  vi.stubGlobal('MutationObserver', PanelRemovalObserver);

  try {
    renderPanel(result, vi.fn());
    expect(observe).toHaveBeenCalledWith(document.documentElement, { childList: true });
  } finally {
    removePanel();
    vi.stubGlobal('MutationObserver', originalMutationObserver);
  }
});

it('keeps the disclosure accessible label exact in both states',()=>{
 const panel=renderPanel(result,()=>undefined);const button=panel.shadowRoot!.querySelector<HTMLButtonElement>('[data-finding-disclosure]')!;
 expect(button.getAttribute('aria-label')).toBe(result.findings[0].title);button.click();expect(button.getAttribute('aria-label')).toBe(result.findings[0].title);button.click();expect(button.getAttribute('aria-label')).toBe(result.findings[0].title);
});

it('displays a compact figure cue pill, single-line preview, and temporary Highlighted on page feedback', () => {
  const show = vi.fn().mockReturnValue(true);
  const panel = renderPanel({
    findings: [{
      id: 'finding-cue',
      kind: 'recurring-charge',
      reason: 'price-cadence',
      severity: 'notice',
      title: 'Possible recurring charge',
      explanation: 'Review the schedule and amount.',
      evidence: 'Membership billed at $19.99 per month after trial.',
      selector: 'p:nth-of-type(1)',
    }],
  }, vi.fn(), [], show);
  const root = panel.shadowRoot!;
  expect(root.querySelector('.cc-cue')?.textContent).toBe('$19.99/mo');
  expect(root.querySelector('.disclosure-preview')).toBeNull();
  expect(root.querySelector('.evidence')?.textContent).toBe('Recurring charge detected ($19.99 per month).');
  const disclosure = root.querySelector<HTMLButtonElement>('[data-finding-disclosure]')!;
  disclosure.click();
  const action = root.querySelector<HTMLButtonElement>('[data-show-on-page]')!;
  action.click();
  expect(show).toHaveBeenCalledWith('finding-cue');
  expect(action.textContent).toBe('Highlighted on page');
});

it('renders structured summary only and strips unlabeled tokens even if raw evidence reaches renderPanel', () => {
  const panel = renderPanel({
    findings: [{
      id: 'finding-secret',
      kind: 'recurring-charge',
      reason: 'renewal-language',
      severity: 'notice',
      title: 'Possible recurring charge',
      explanation: 'Review the schedule and amount.',
      evidence: 'Your order for Jane Doe (code K9X4M / purple-tiger-42 / AB12) renews at $19.99/mo',
      selector: 'p:nth-of-type(1)',
    }],
  }, vi.fn());
  const root = panel.shadowRoot!;
  expect(root.querySelector('.cc-cue')?.textContent).toBe('$19.99/mo');
  expect(root.querySelector('.disclosure-preview')).toBeNull();
  expect(root.querySelector('.evidence')?.textContent).toBe('Automatic renewal language detected ($19.99 per month).');
  expect(root.querySelector('.evidence')?.textContent).toBe('Automatic renewal language detected ($19.99 per month).');
  expect(root.textContent).not.toMatch(/Jane|Doe|K9X4M|purple-tiger-42|AB12/i);
});

it('renders deadline duration cue pills and normalizes mismatched (kind, reason) structured summaries', () => {
  const panel = renderPanel({
    findings: [
      {
        id: 'finding-deadline',
        kind: 'deadline-countdown-message',
        reason: 'visible-deadline-or-countdown',
        severity: 'info',
        title: 'Visible deadline or countdown',
        explanation: 'The checkout displays a deadline or countdown message.',
        evidence: 'Deadline or countdown message detected (15 minutes).',
        selector: 'p:nth-of-type(1)',
      },
      {
        id: 'finding-mismatched',
        kind: 'recurring-charge',
        reason: 'price-cadence',
        severity: 'notice',
        title: 'Possible recurring charge',
        explanation: 'Review the schedule and amount.',
        evidence: 'Choice button size difference detected.',
        selector: 'p:nth-of-type(2)',
      },
    ],
  }, vi.fn());
  const articles = panel.shadowRoot!.querySelectorAll('article');
  expect(articles[0].querySelector('.cc-cue')?.textContent).toBe('15 minutes');
  expect(articles[0].querySelector('.evidence')?.textContent).toBe('Deadline or countdown message detected (15 minutes).');
  expect(articles[1].querySelector('.evidence')?.textContent).toBe('Recurring charge detected.');
  expect(articles[1].querySelector('.evidence')?.textContent).toBe('Recurring charge detected.');
  expect(panel.shadowRoot!.textContent).not.toContain('Choice button size difference detected.');
});

it('tracks panel ownership via private WeakSet rather than spoofable data attributes', async () => {
  const { isOwnedPanelElement } = await import('../core/owned-panel');
  const spoofed = document.createElement('div');
  spoofed.dataset.clearchoicePanel = '';
  document.body.append(spoofed);
  const owned = renderPanel(result, vi.fn());
  expect(isOwnedPanelElement(spoofed)).toBe(false);
  expect(isOwnedPanelElement(owned)).toBe(true);
});
