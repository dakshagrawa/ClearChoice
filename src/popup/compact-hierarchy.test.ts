import { expect, it, vi } from 'vitest';
import { BETA_BUILD_ID } from '../shared/beta-telemetry-config';
import { createDefaultConsentPolicy } from '../shared/consent-policy';

it('puts primary page controls in the first tab and exposes critical paused state', async () => {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  const policy = createDefaultConsentPolicy(); policy.global = 'off';
  vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn(async (m: {type: string}) => {
    if (m.type === 'CLEARCHOICE_BETA_CONSENT_GET') return { ok: true, enabled: true, accepted: true, build: BETA_BUILD_ID };
    if (m.type === 'CLEARCHOICE_POLICY_GET') return { type: m.type, version: 1, policy };
    if (m.type === 'CLEARCHOICE_BROWSER_ACCESS_STATUS') return { permitted: false };
    if (m.type === 'CLEARCHOICE_SUBSCRIPTION_LIST') return { type: m.type, version: 1, subscriptions: [] };
    return { type: m.type, version: 1, offset: 0, total: 0, needsReviewCount: 0, findings: [], retentionPolicy: 30 };
  }) }, tabs: { query: vi.fn().mockResolvedValue([]) } });
  await import('./main');
  const settings = document.querySelector<HTMLDetailsElement>('[data-secondary-settings]')!;
  expect(settings).not.toBeNull(); expect(settings.open).toBe(false);
  const pageTab = document.querySelector<HTMLButtonElement>('#tab-page')!;
  const reviewTab = document.querySelector<HTMLButtonElement>('#tab-review')!;
  const savedTab = document.querySelector<HTMLButtonElement>('#tab-subscriptions')!;
  const settingsTab = document.querySelector<HTMLButtonElement>('#tab-settings')!;
  expect(pageTab.getAttribute('aria-selected')).toBe('true');
  expect(reviewTab.compareDocumentPosition(savedTab) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(savedTab.compareDocumentPosition(settingsTab) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await vi.waitFor(() => expect(document.querySelector('[data-critical-status]')?.textContent).toContain('paused'));
  expect(document.querySelector('[data-critical-status]')?.closest('details:not([open])')).toBeNull();
  const analysisStatus = document.querySelector<HTMLElement>('[data-analysis-status]')!;
  expect(analysisStatus.hidden).toBe(true);
  expect(document.querySelector('[data-critical-status]')!.textContent!.length).toBeLessThan(100);
  settingsTab.click();
  expect(document.querySelector<HTMLElement>('#panel-settings')!.hidden).toBe(false);
  expect(document.querySelector<HTMLButtonElement>('[data-action="policy-on"]')?.disabled).toBe(false);
});


it('exposes unknown policy and lets the user open the access remedy in Settings', async () => {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  const sendMessage = vi.fn(async (m: {type: string}) => {
    if (m.type === 'CLEARCHOICE_BETA_CONSENT_GET') return { ok: true, enabled: true, accepted: true, build: BETA_BUILD_ID };
    if (m.type === 'CLEARCHOICE_POLICY_GET') return { ok: false, error: 'request-failed' };
    if (m.type === 'CLEARCHOICE_BROWSER_ACCESS_STATUS') return { permitted: null };
    if (m.type === 'CLEARCHOICE_BROWSER_ACCESS_REQUEST') return { permitted: false };
    if (m.type === 'CLEARCHOICE_SUBSCRIPTION_LIST') return { type: m.type, version: 1, subscriptions: [] };
    return { type: m.type, version: 1, offset: 0, total: 0, needsReviewCount: 0, findings: [], retentionPolicy: 30 };
  });
  vi.stubGlobal('chrome', { runtime: { sendMessage }, tabs: { query: vi.fn().mockResolvedValue([]) } });
  await import('./main');
  await vi.waitFor(() => expect(document.querySelector('[data-critical-status]')?.textContent).toContain('Analysis settings unavailable'));
  const settings = document.querySelector<HTMLDetailsElement>('[data-secondary-settings]')!;
  expect(settings.open).toBe(false);
  expect(document.querySelector('[data-critical-status]')?.closest('details:not([open])')).toBeNull();
  await vi.waitFor(() => expect(document.querySelector('[data-browser-error]')?.textContent).toContain('Chrome website access could not be checked'));
  expect(document.querySelector('[data-browser-error]')?.closest('details')).toBeNull();
  expect(document.querySelector<HTMLButtonElement>('[data-action="analyze"]')!.disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')!.disabled).toBe(true);
  document.querySelector<HTMLButtonElement>('#tab-settings')!.click();
  settings.open = true;
  const remedy = document.querySelector<HTMLButtonElement>('[data-action="browser-access"]')!;
  await vi.waitFor(() => expect(remedy.disabled).toBe(false));
  remedy.click();
  expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_BROWSER_ACCESS_REQUEST' });
});

it('reports successful Analyze exactly and preserves a mounted manual editor', async () => {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  let resolveAnalyze!: (value: unknown) => void;
  const pending = new Promise(resolve => { resolveAnalyze = resolve; });
  const policy = createDefaultConsentPolicy(); policy.global = 'on';
  vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn((m: {type: string}) => {
    if (m.type === 'CLEARCHOICE_BETA_CONSENT_GET') return Promise.resolve({ ok: true, enabled: true, accepted: true, build: BETA_BUILD_ID });
    if (m.type === 'CLEARCHOICE_POLICY_GET') return Promise.resolve({ type: m.type, version: 1, policy });
    if (m.type === 'CLEARCHOICE_BROWSER_ACCESS_STATUS') return Promise.resolve({ permitted: false });
    if (m.type === 'CLEARCHOICE_SITE_STATUS') return Promise.resolve({ ok: true, enabled: false, permitted: false });
    if (m.type === 'CLEARCHOICE_SUBSCRIPTION_LIST') return Promise.resolve({ type: m.type, version: 1, subscriptions: [] });
    if (m.type === 'CLEARCHOICE_ANALYZE') return pending;
    return Promise.resolve({ type: m.type, version: 1, offset: 0, total: 0, needsReviewCount: 0, findings: [], retentionPolicy: 30 });
  }) }, tabs: { query: vi.fn().mockResolvedValue([{ id: 1 }]), get: vi.fn().mockResolvedValue({ id: 1, url: 'https://example.test/' }) } });
  await import('./main');
  const analyze = document.querySelector<HTMLButtonElement>('[data-action="analyze"]')!;
  await vi.waitFor(() => expect(analyze.disabled).toBe(false));
  document.querySelector<HTMLButtonElement>('[data-subscription-action="add"]')!.click();
  const merchant = document.querySelector<HTMLInputElement>('[name="merchant"]')!;
  merchant.value = 'Draft';
  analyze.click();
  expect(document.querySelector('[data-analysis-status]')?.textContent).toBe('Analyzing this tab locally…');
  resolveAnalyze({ ok: true, version: 2, status: 'supported', findingCount: 0, savedCount: 0, pageOnlyCount: 0 });
  await vi.waitFor(() => expect(document.querySelector('[data-analysis-status]')?.textContent).toBe('No matching signals found. Not a safety guarantee. 0 saved · 0 page-only.'));
  expect(document.querySelector('[name="merchant"]')).toBe(merchant);
  expect(merchant.value).toBe('Draft');
});
