import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { BETA_BUILD_ID, BETA_FEEDBACK_URL } from '../shared/beta-telemetry-config';
import { createDefaultConsentPolicy } from '../shared/consent-policy';

// Route read-only policy startup separately from legacy mutation/deferred handlers.
function policyRoute(handler: (message: { type: string }) => unknown) {
  const policy = createDefaultConsentPolicy();
  return (message: { type: string; origin?: string }) => {
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_GET') {
      return Promise.resolve({ ok: true, enabled: true, accepted: true, build: BETA_BUILD_ID });
    }
    if (message.type === 'CLEARCHOICE_POLICY_GET') return Promise.resolve({ type: message.type, version: 1, policy: structuredClone(policy) });
    const result = handler(message);
    return Promise.resolve(result).then((value) => {
      if (message.origin && value && typeof value === 'object' && 'ok' in value && value.ok === true) {
        if (message.type === 'CLEARCHOICE_SITE_REVOKE') policy.sites[message.origin] = { decision: 'exclude', generation: 1 };
        if (message.type.startsWith('CLEARCHOICE_SITE_ENABLE')) policy.sites[message.origin] = { decision: 'allow', generation: 1 };
      }
      return value;
    });
  };
}

it.each([true, false, null])('offers optional website capability on restricted pages and reports readback %s separately from app approval', async (permitted) => {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  const sendMessage = vi.fn(async (message: { type: string }) => {
    if (message.type === 'CLEARCHOICE_BROWSER_ACCESS_STATUS') return { permitted: false };
    if (message.type === 'CLEARCHOICE_BROWSER_ACCESS_REQUEST') return { permitted };
    if (message.type === 'CLEARCHOICE_SUBSCRIPTION_LIST') return { type: message.type, version: 1, subscriptions: [] };
    return { type: message.type, version: 1, offset: 0, total: 0, needsReviewCount: 0, findings: [], retentionPolicy: 30 };
  });
  vi.stubGlobal('chrome', { runtime: { sendMessage: policyRoute(sendMessage) }, tabs: { query: vi.fn().mockResolvedValue([]) } });
  await import('./main');
  const button = document.querySelector<HTMLButtonElement>('[data-action="browser-access"]');
  expect(button).not.toBeNull();
  expect(button!.textContent).toBe('Allow website access once');
  await vi.waitFor(() => expect(button!.disabled).toBe(false));
  expect(document.querySelector('[data-secondary-settings]')?.textContent).toContain('Optional');
  button!.click();
  expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_BROWSER_ACCESS_REQUEST' });
  await vi.waitFor(() => expect(document.querySelector('[data-browser-access-status]')?.textContent).toContain(permitted === true ? 'is granted' : permitted === false ? 'not fully granted' : 'could not be checked'));
  expect(document.querySelector('[data-secondary-settings]')?.textContent).toContain('does not approve any site');
  expect(sendMessage.mock.calls.some(([message]) => message.type.startsWith('CLEARCHOICE_SITE_ENABLE'))).toBe(false);
  expect(document.querySelector('[aria-label="Subscriptions"]')).not.toBeNull();
  expect(document.querySelector('#review-heading')).not.toBeNull();
});

it('reads website capability on each popup reopening without approving sites or requesting again', async () => {
  let permitted = false;
  const sendMessage = vi.fn(async (message: { type: string }) => {
    if (message.type === 'CLEARCHOICE_BROWSER_ACCESS_STATUS') return { permitted };
    if (message.type === 'CLEARCHOICE_SUBSCRIPTION_LIST') return { type: message.type, version: 1, subscriptions: [] };
    return { type: message.type, version: 1, offset: 0, total: 0, needsReviewCount: 0, findings: [], retentionPolicy: 30 };
  });
  vi.stubGlobal('chrome', { runtime: { sendMessage: policyRoute(sendMessage) }, tabs: { query: vi.fn().mockResolvedValue([]) } });
  for (const available of [false, true, false]) {
    permitted = available; vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
    await import('./main');
    await vi.waitFor(() => expect(document.querySelector('[data-browser-access-status]')?.textContent).toContain(available ? 'is granted' : 'not fully granted'));
    expect(document.querySelector<HTMLButtonElement>('[data-action="browser-access"]')!.disabled).toBe(available);
  }
  expect(sendMessage.mock.calls.filter(([message]) => message.type === 'CLEARCHOICE_BROWSER_ACCESS_STATUS')).toHaveLength(3);
  expect(sendMessage.mock.calls.some(([message]) => message.type === 'CLEARCHOICE_BROWSER_ACCESS_REQUEST' || message.type.startsWith('CLEARCHOICE_SITE_ENABLE'))).toBe(false);
});

it('does not claim exact-site removal removed surviving broad browser access', async () => {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  const sendMessage = vi.fn(async (message: { type: string }) => ({ ok: true, enabled: message.type === 'CLEARCHOICE_SITE_STATUS', permitted: true }));
  const remove = vi.fn().mockResolvedValue(true);
  vi.stubGlobal('chrome', { runtime: { sendMessage: policyRoute(sendMessage) }, tabs: { query: vi.fn().mockResolvedValue([{ id: 42 }]), get: vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/path' }) }, permissions: { remove, contains: vi.fn().mockResolvedValue(true) } });
  await import('./main');
  const button = document.querySelector<HTMLButtonElement>('[data-action="site-disable"]')!;
  await vi.waitFor(() => expect(button.disabled).toBe(false)); button.click();
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('Broader Chrome site access remains'));
  expect(document.querySelector('[data-site-status]')?.textContent).not.toContain('Chrome site access removed');
  expect(remove).toHaveBeenCalledExactlyOnceWith({ origins: ['https://a.test/*'] });
});

it.each([true, false])('uses existing site capability %s without claiming app consent', async (permitted) => {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  const sendMessage = vi.fn(async (message: { type: string }) => message.type === 'CLEARCHOICE_SITE_STATUS'
    ? { ok: true, enabled: false, permitted } : { ok: true, enabled: true, permitted: true });
  vi.stubGlobal('chrome', { runtime: { sendMessage: policyRoute(sendMessage) }, tabs: { query: vi.fn().mockResolvedValue([{ id: 42 }]), get: vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/path' }) } });
  await import('./main');
  const button = document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')!;
  await vi.waitFor(() => expect(button.disabled).toBe(false)); button.click();
  expect(sendMessage).toHaveBeenCalledWith(permitted ? { type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://a.test', tabId: 42 } : { type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin: 'https://a.test', tabId: 42 });
});

it('mounts manual subscriptions separately from history without an active site and keeps Analyze/Restore first', async () => {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  const request = vi.fn();
  const sendMessage = vi.fn(async (message: { type: string }) => message.type === 'CLEARCHOICE_SUBSCRIPTION_LIST'
    ? { type: message.type, version: 1, subscriptions: [] }
    : { type: message.type, version: 1, offset: 0, total: 0, needsReviewCount: 0, findings: [], retentionPolicy: 30 });
  vi.stubGlobal('chrome', { runtime: { sendMessage: policyRoute(sendMessage) }, tabs: { query: vi.fn().mockResolvedValue([]) }, permissions: { request } });
  await import('./main');
  await vi.waitFor(() => expect(document.querySelector('[aria-label="Subscriptions"]')?.textContent).toContain('No saved subscriptions yet'));
  expect(document.querySelector('#review-heading')).not.toBeNull();
  expect(document.querySelector('#panel-page button[data-action="analyze"]')?.textContent).toBe('Analyze this page');
  expect(document.querySelector('[data-action="restore"]')).not.toBeNull();
  expect(document.querySelector('#tab-page')?.getAttribute('aria-selected')).toBe('true');
  document.querySelector<HTMLButtonElement>('[data-subscription-action="add"]')!.click();
  expect(document.querySelector('[name="merchant"]')).not.toBeNull(); expect(request).not.toHaveBeenCalled();
});

it('reports the cleared dismissal state without claiming a prior dismissal existed', async () => {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  const sendMessage = vi.fn(async (message: { type: string }) => {
    if (message.type === 'CLEARCHOICE_SUBSCRIPTION_LIST') return { type: message.type, version: 1, subscriptions: [] };
    if (message.type === 'CLEARCHOICE_REVIEW_LIST') return { type: message.type, version: 1, offset: 0, total: 0, needsReviewCount: 0, findings: [], retentionPolicy: 30 };
    return { ok: true };
  });
  vi.stubGlobal('chrome', { runtime: { sendMessage: policyRoute(sendMessage) }, tabs: { query: vi.fn().mockResolvedValue([]) } });
  await import('./main');
  document.querySelector<HTMLButtonElement>('[data-action="restore"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('[data-analysis-status]')?.textContent).toBe('Dismissal cleared. Analyze again to show findings.'));
  expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_RESTORE' });
  expect(document.querySelector<HTMLButtonElement>('[data-action="restore"]')!.disabled).toBe(false);
});

it('keeps an explicit analysis live region in the primary page panel', async () => {
  const { app } = await renderPopupBeforeResponse();
  const status = app.querySelector('[data-analysis-status]');
  expect(status).not.toBeNull();
  expect(app.querySelector('#panel-page')?.contains(status)).toBe(true);
  expect(status?.getAttribute('role')).toBe('status');
  expect(status?.getAttribute('aria-live')).toBe('polite');
  expect(status?.textContent).toContain('Analyzing');
});

it('separates page controls, review history, subscriptions, and advanced settings into 4 accessible tabs', async () => {
  const { app } = await renderPopupBeforeResponse();
  const tabs = Array.from(app.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  expect(tabs.map((t) => t.id)).toEqual(['tab-page', 'tab-review', 'tab-subscriptions', 'tab-settings']);
  expect(tabs[0].getAttribute('aria-selected')).toBe('true');
  tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  expect(tabs[1].getAttribute('aria-selected')).toBe('true');
  expect(app.querySelector<HTMLElement>('#panel-review')!.hidden).toBe(false);
  expect(app.querySelector<HTMLElement>('#panel-page')!.hidden).toBe(true);
  tabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  expect(tabs[3].getAttribute('aria-selected')).toBe('true');
  tabs[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  expect(tabs[0].getAttribute('aria-selected')).toBe('true');
  const siteToggle = app.querySelector<HTMLButtonElement>('[data-action="site-toggle"]')!;
  expect(siteToggle.getAttribute('role')).toBe('switch');
  expect(siteToggle.closest('details')).toBeNull();
  expect(app.querySelector('[data-secondary-settings] summary')?.textContent).toContain('Chrome website access');
});

it('opens suggestion confirmation after subscriptions mount and invalidates unsaved suggestion on history refresh', async () => {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  const item = { id: 'f_source', origin: 'https://merchant.test', kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Monthly plan $10.00', firstSeen: '2026-09-29T00:00:00.000Z', latestSeen: '2026-09-29T00:00:00.000Z', status: 'reviewed' };
  const sendMessage = vi.fn(async (message: { type: string }) => message.type === 'CLEARCHOICE_SUBSCRIPTION_LIST'
    ? { type: message.type, version: 1, subscriptions: [] }
    : { type: message.type, version: 1, offset: 0, total: 1, needsReviewCount: 0, findings: [item], retentionPolicy: 'never' });
  vi.stubGlobal('chrome', { runtime: { sendMessage: policyRoute(sendMessage) }, tabs: { query: vi.fn().mockResolvedValue([]) } });
  await import('./main');
  await vi.waitFor(() => expect(document.querySelector('[data-action="review-as-subscription"]')).not.toBeNull());
  document.querySelector<HTMLButtonElement>('[data-action="review-as-subscription"]')!.click();
  const oldForm = document.querySelector('form')!;
  expect(oldForm.querySelector('h3')!.textContent).toContain('Confirm observation');
  expect(document.activeElement).toBe(oldForm.querySelector('[name="merchant"]'));
  document.querySelector<HTMLButtonElement>('[data-action="review-refresh"]')!.click();
  expect(document.querySelector('form')).toBeNull();
  oldForm.dispatchEvent(new Event('submit', { cancelable: true }));
  expect(sendMessage.mock.calls.some(([message]) => message.type === 'CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING')).toBe(false);
});

it.each(['rejected', 'invalid acknowledgement', 'readback failure', 'readback mismatch', 'saved'])('consumes history refresh invalidation after a pending suggestion Save: %s', async (outcome) => {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  const item = { id: 'f_source', origin: 'https://merchant.test', kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Monthly plan $10.00', firstSeen: '2026-09-29T00:00:00.000Z', latestSeen: '2026-09-29T00:00:00.000Z', status: 'reviewed' };
  const subscription = { id: 's_saved', merchant: 'Acme', amount: '10.00', currency: 'USD', cadence: 'monthly', createdAt: item.firstSeen, updatedAt: item.firstSeen, sourceFindingId: item.id };
  let settle!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  let pending = false;
  const sendMessage = vi.fn((message: { type: string }) => {
    if (message.type === 'CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING') {
      pending = true;
      return new Promise((resolve, fail) => { settle = resolve; reject = fail; });
    }
    if (message.type === 'CLEARCHOICE_SUBSCRIPTION_LIST') {
      if (pending && outcome === 'readback failure') return Promise.reject(new Error('read failed'));
      return Promise.resolve({ type: message.type, version: 1, subscriptions: pending && outcome === 'saved' ? [subscription] : [] });
    }
    return Promise.resolve({ type: message.type, version: 1, offset: 0, total: 1, needsReviewCount: 0, findings: [item], retentionPolicy: 'never' });
  });
  vi.stubGlobal('chrome', { runtime: { sendMessage: policyRoute(sendMessage) }, tabs: { query: vi.fn().mockResolvedValue([]) } });
  await import('./main');
  await vi.waitFor(() => expect(document.querySelector('[data-action="review-as-subscription"]')).not.toBeNull());
  document.querySelector<HTMLButtonElement>('[data-action="review-as-subscription"]')!.click();
  const form = document.querySelector('form')!;
  for (const [name, value] of Object.entries({ merchant: 'Acme', amount: '10.00', currency: 'USD', cadence: 'monthly' }))
    (form.elements.namedItem(name) as HTMLInputElement).value = value;
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING', version: 1, id: item.id, fields: { merchant: 'Acme', amount: '10.00', currency: 'USD', cadence: 'monthly' } });
  expect(form.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled).toBe(true);
  const refresh = document.querySelector<HTMLButtonElement>('[data-action="review-refresh"]')!;
  refresh.click();
  await vi.waitFor(() => expect(refresh.disabled).toBe(false));
  if (outcome === 'rejected') reject(new Error('save failed'));
  else settle(outcome === 'invalid acknowledgement' ? null : { type: 'CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING', version: 1, subscription });
  const root = document.querySelector<HTMLElement>('[aria-label="Subscriptions"]')!;
  await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('[data-subscription-action="add"]')!.disabled).toBe(false));
  expect(root.querySelector('form')).toBeNull();
  expect(form.isConnected).toBe(false);
  expect(document.activeElement).toBe(root.querySelector('[data-subscription-action="add"]'));
  if (outcome === 'saved') {
    expect(root.textContent).toContain('Subscription saved locally.');
    expect(root.querySelector('[data-subscription-list]')!.textContent).toContain('Acme');
  } else {
    expect(root.textContent).toContain('Could not save local subscription. Check the list before retrying.');
    expect(root.textContent).toContain('Observation changed or refreshed. Review it again before saving a subscription.');
    expect(root.textContent).not.toContain('Subscription saved locally.');
  }
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  expect(sendMessage.mock.calls.filter(([message]) => message.type === 'CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING')).toHaveLength(1);
  // A fresh observation may be reviewed after settlement; the invalidation is consumed.
  document.querySelector<HTMLButtonElement>('[data-action="review-as-subscription"]')!.click();
  expect(root.querySelector('form')).not.toBeNull();
});

it('packages a popup stylesheet with visible keyboard focus and light/dark surfaces, without nested main landmarks', () => {
  const html = readFileSync('src/popup/index.html', 'utf8');
  expect(html).toContain('href="./popup.css"');
  expect(html).toContain('<div id="app"></div>');
  const css = readFileSync('src/popup/popup.css', 'utf8');
  expect(css).toContain(':focus-visible');
  expect(css).toContain('input:focus-visible');
  expect(css).toContain('textarea:focus-visible');
  expect(css).toContain('prefers-color-scheme: dark');
});

function installChrome(response: unknown): { query: ReturnType<typeof vi.fn>; executeScript: ReturnType<typeof vi.fn>; sendMessage: ReturnType<typeof vi.fn> } {
  const query = vi.fn().mockResolvedValue([{ id: 42, active: true }]);
  const executeScript = vi.fn().mockResolvedValue([]);
  const sendMessage = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('chrome', { tabs: { query, get: vi.fn().mockResolvedValue({ id: 42, url: 'chrome://settings' }), sendMessage: vi.fn() }, scripting: { executeScript }, runtime: { sendMessage: policyRoute(sendMessage) } });
  return { query, executeScript, sendMessage };
}

async function renderPopup(response: unknown): Promise<HTMLElement> {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  installChrome(response);
  await import('./main');
  const button = document.querySelector<HTMLButtonElement>('[data-action="analyze"]');
  await vi.waitFor(() => expect(button?.disabled).toBe(false));
  button?.click();
  await vi.waitFor(() => expect(button?.disabled).toBe(false));
  return document.querySelector<HTMLElement>('#app')!;
}

async function renderPopupBeforeResponse(): Promise<{ app: HTMLElement; resolve: (response: unknown) => void }> {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  let resolveResponse!: (response: unknown) => void;
  installChrome(new Promise((resolve) => { resolveResponse = resolve; }));
  await import('./main');
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-action="analyze"]')!.disabled).toBe(false));
  document.querySelector<HTMLButtonElement>('[data-action="analyze"]')?.click();
  return { app: document.querySelector<HTMLElement>('#app')!, resolve: resolveResponse };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

it('sends the worker-owned exact site request synchronously on click, never on load or Analyze', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const calls: string[] = [];
  const request = vi.fn(() => { calls.push('request'); return Promise.resolve(true); });
  const remove = vi.fn().mockResolvedValue(true);
  const query = vi.fn().mockResolvedValue([{ id: 42, url: 'https://a.test/checkout' }]);
  const get = vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/checkout' });
  const sendMessage = vi.fn(async (message: { type: string }) => {
    calls.push(message.type);
    if (message.type === 'CLEARCHOICE_SITE_STATUS') return { ok: true, enabled: false, permitted: false };
    if (message.type === 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION') return { ok: true, enabled: true, permitted: true };
    return { ok: true, status: 'unsupported-context', findingCount: 0 };
  });
  vi.stubGlobal('chrome', { tabs: { query, get }, permissions: { request, remove }, runtime: { sendMessage: policyRoute(sendMessage) } });
  await import('./main');
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')?.disabled).toBe(false));
  expect(request).not.toHaveBeenCalled();
  document.querySelector<HTMLButtonElement>('[data-action="analyze"]')?.click();
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_ANALYZE', version: 2 }));
  expect(request).not.toHaveBeenCalled();
  const before = calls.length;
  document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')?.click();
  expect(calls[before]).toBe('CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION');
  expect(request).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin: 'https://a.test', tabId: 42 }));
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('On for supported'));
  expect(document.body.textContent).toContain('supported English checkout');
  expect(document.body.textContent).not.toContain('automatic scanning is not available yet');
  expect(document.querySelector('[data-secondary-settings]')?.textContent).toContain('does not confirm a completed scan');
  expect(remove).not.toHaveBeenCalled();
});

it.each(['activated', 'updated', 'loading', 'removed'])('invalidates cached site on tab %s before click without requesting permission', async (event) => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const activated: Array<(info: { tabId: number; windowId: number }) => void> = [];
  const updated: Array<(id: number, change: { url?: string; status?: string }) => void> = [];
  const removed: Array<(id: number) => void> = [];
  const request = vi.fn().mockResolvedValue(true);
  const sendMessage = vi.fn().mockResolvedValue({ ok: true, enabled: false, permitted: false });
  vi.stubGlobal('chrome', { tabs: {
    query: vi.fn().mockResolvedValue([{ id: 42 }]),
    get: vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/path' }),
    onActivated: { addListener: (fn: typeof activated[number]) => activated.push(fn) },
    onUpdated: { addListener: (fn: typeof updated[number]) => updated.push(fn) },
    onRemoved: { addListener: (fn: typeof removed[number]) => removed.push(fn) },
  }, permissions: { request }, runtime: { sendMessage: policyRoute(sendMessage) } });
  await import('./main');
  const button = document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')!;
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  if (event === 'activated') activated[0]({ tabId: 7, windowId: 1 });
  else if (event === 'updated') updated[0](42, { url: 'https://b.test/path' });
  else if (event === 'loading') updated[0](42, { status: 'loading' });
  else removed[0](42);
  expect(button.disabled).toBe(true);
  button.click();
  expect(request).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION' }));
});

it('displays worker denial and rejects a stale worker completion after tab navigation', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  let finish!: (response: unknown) => void;
  const request = vi.fn();
  const query = vi.fn().mockResolvedValue([{ id: 42, url: 'https://a.test/path' }]);
  const get = vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/path' });
  const sendMessage = vi.fn((message: { type: string }) => message.type === 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION'
    ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve({ ok: true, enabled: false, permitted: false }));
  vi.stubGlobal('chrome', { tabs: { query, get }, permissions: { request }, runtime: { sendMessage: policyRoute(sendMessage) } });
  await import('./main');
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')?.disabled).toBe(false));
  const button = document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')!;
  button.click(); button.click();
  expect(sendMessage.mock.calls.filter(([message]) => message.type === 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION')).toHaveLength(1);
  expect(request).not.toHaveBeenCalled();
  finish({ ok: false, error: 'permission-denied' });
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('denied'));
  button.click();
  query.mockResolvedValue([{ id: 42, url: 'https://b.test/path' }]);
  get.mockResolvedValue({ id: 42, url: 'https://b.test/path' });
  finish({ ok: true, enabled: true, permitted: true });
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('changed'));
});

it('does not present a stale enabled status after focus changes while worker enable is pending', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  let finish!: (value: unknown) => void;
  const query = vi.fn().mockResolvedValue([{ id: 42 }]);
  const get = vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/path' });
  const sendMessage = vi.fn((message: { type: string }) => message.type === 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION'
    ? new Promise((resolve) => { finish = resolve; })
    : Promise.resolve({ ok: true, enabled: false, permitted: false }));
  vi.stubGlobal('chrome', { tabs: { query, get }, permissions: { request: vi.fn().mockResolvedValue(true) }, runtime: { sendMessage: policyRoute(sendMessage) } });
  await import('./main');
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')?.disabled).toBe(false));
  document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')?.click();
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin: 'https://a.test', tabId: 42 }));
  query.mockResolvedValue([{ id: 7 }]);
  get.mockResolvedValue({ id: 7, url: 'https://b.test/path' });
  finish({ ok: true, enabled: true, permitted: true });
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('changed'));
  expect(document.querySelector('[data-site-status]')?.textContent).not.toContain('Detection enabled');
});

it.each(['http://ordinary.test:8080', 'http://localhost:8080', 'http://[::1]:8080', 'http://127.0.0.1:8080', 'https://xn--bcher-kva.example', 'https://intranet'])('offers only explicit worker-owned enable for %s', async (origin) => {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  const sendMessage = vi.fn(async (message: { type: string }) => ({ ok: true, enabled: message.type === 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', permitted: message.type === 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION' }));
  const request = vi.fn();
  vi.stubGlobal('chrome', { tabs: { query: vi.fn().mockResolvedValue([{ id: 42 }]), get: vi.fn().mockResolvedValue({ id: 42, url: `${origin}/checkout` }) }, runtime: { sendMessage: policyRoute(sendMessage) }, permissions: { request } });
  await import('./main');
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')!.disabled).toBe(false));
  expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION' }));
  document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')!.textContent).toContain('On for supported'));
  expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin, tabId: 42 });
  expect(request).not.toHaveBeenCalled();
});

it('never requests access on a restricted active tab', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const request = vi.fn();
  const sendMessage = vi.fn();
  vi.stubGlobal('chrome', { tabs: { query: vi.fn().mockResolvedValue([{ id: 42 }]), get: vi.fn().mockResolvedValue({ id: 42, url: 'file:///checkout' }) }, permissions: { request }, runtime: { sendMessage: policyRoute(sendMessage) } });
  await import('./main');
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('local files'));
  document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')?.click();
  expect(request).not.toHaveBeenCalled();
  expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_REVIEW_LIST', version: 1, offset: 0, limit: 100 });
  expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'CLEARCHOICE_SITE_STATUS' }));
});

it.each(['request-failed', 'revocation-unsafe'] as const)('does not claim detection is disabled after a %s revoke with residual browser access', async (error) => {
  // Fixed test fixture markup, never page or user-provided content.
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  const sendMessage = vi.fn(async (message: { type: string }) => message.type === 'CLEARCHOICE_SITE_STATUS'
    ? { ok: true, enabled: true, permitted: true } : { ok: false, error });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: policyRoute(sendMessage) },
    tabs: { query: vi.fn().mockResolvedValue([{ id: 42 }]), get: vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/path' }) },
    permissions: { remove: vi.fn().mockResolvedValue(false), contains: vi.fn().mockResolvedValue(true) },
  });
  await import('./main');
  const disable = document.querySelector<HTMLButtonElement>('[data-action="site-disable"]')!;
  await vi.waitFor(() => expect(disable.disabled).toBe(false));
  disable.click();
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('Revocation incomplete'));
  expect(document.querySelector('[data-site-status]')?.textContent).not.toContain('Detection disabled;');
  expect(document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')!.disabled).toBe(true);
});

it('removes only the current site after worker revocation and reports removal failure honestly', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const query = vi.fn().mockResolvedValue([{ id: 42, url: 'https://a.test/path' }]);
  const get = vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/path' });
  const remove = vi.fn().mockResolvedValue(false);
  const contains = vi.fn().mockResolvedValue(true);
  const sendMessage = vi.fn(async (message: { type: string }) => ({ ok: true, enabled: message.type === 'CLEARCHOICE_SITE_STATUS', permitted: true }));
  vi.stubGlobal('chrome', { tabs: { query, get }, permissions: { remove, contains, request: vi.fn() }, runtime: { sendMessage: policyRoute(sendMessage) } });
  await import('./main');
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-action="site-disable"]')?.disabled).toBe(false));
  document.querySelector<HTMLButtonElement>('[data-action="site-disable"]')?.click();
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('Broader Chrome site access remains'));
  expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://a.test' });
  expect(remove).toHaveBeenCalledWith({ origins: ['https://a.test/*'] });
  expect(document.querySelector('[data-site-status]')?.textContent).toContain('Chrome settings');
});

it('confirms successful exact-site browser access removal without touching another site', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const permissions = new Set(['https://a.test/*', 'https://b.test/*']);
  const remove = vi.fn(async ({ origins }: { origins: string[] }) => permissions.delete(origins[0]));
  const contains = vi.fn(async ({ origins }: { origins: string[] }) => origins.every((origin) => permissions.has(origin)));
  const sendMessage = vi.fn(async (message: { type: string }) => ({ ok: true, enabled: message.type === 'CLEARCHOICE_SITE_STATUS', permitted: true }));
  vi.stubGlobal('chrome', { tabs: { query: vi.fn().mockResolvedValue([{ id: 42 }]), get: vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/path' }) }, permissions: { remove, contains }, runtime: { sendMessage: policyRoute(sendMessage) } });
  await import('./main');
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-action="site-disable"]')?.disabled).toBe(false));
  document.querySelector<HTMLButtonElement>('[data-action="site-disable"]')?.click();
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('Chrome site access removed'));
  expect(permissions.has('https://b.test/*')).toBe(true);
  expect(remove).toHaveBeenCalledTimes(1);
});

it('lets a user remove residual site permission when detection is off after registration fails', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const permissions = new Set(['https://a.test/*']);
  const remove = vi.fn(async ({ origins }: { origins: string[] }) => permissions.delete(origins[0]));
  const contains = vi.fn(async ({ origins }: { origins: string[] }) => origins.every((origin) => permissions.has(origin)));
  const sendMessage = vi.fn(async (message: { type: string }) => ({ ok: true, enabled: false, permitted: message.type !== 'CLEARCHOICE_SITE_REVOKE' }));
  vi.stubGlobal('chrome', {
    tabs: { query: vi.fn().mockResolvedValue([{ id: 42 }]), get: vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/checkout' }) },
    permissions: { remove, contains, request: vi.fn() }, runtime: { sendMessage: policyRoute(sendMessage) },
  });
  await import('./main');
  const disable = document.querySelector<HTMLButtonElement>('[data-action="site-disable"]')!;
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('Off. Chrome access remains'));
  expect(disable.disabled).toBe(false);
  disable.click();
  await vi.waitFor(() => expect(remove).toHaveBeenCalledWith({ origins: ['https://a.test/*'] }));
  expect(permissions.size).toBe(0);
});

it('keeps Disable available immediately when permission succeeds but worker registration fails', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const sendMessage = vi.fn(async (message: { type: string }) =>
    message.type === 'CLEARCHOICE_SITE_STATUS' ? { ok: true, enabled: false, permitted: false }
      : { ok: false, error: 'request-failed' });
  const request = vi.fn().mockResolvedValue(true);
  vi.stubGlobal('chrome', {
    tabs: { query: vi.fn().mockResolvedValue([{ id: 42 }]), get: vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/checkout' }) },
    permissions: { request, contains: vi.fn().mockResolvedValue(true) }, runtime: { sendMessage: policyRoute(sendMessage) },
  });
  await import('./main');
  const enable = document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')!;
  const disable = document.querySelector<HTMLButtonElement>('[data-action="site-disable"]')!;
  await vi.waitFor(() => expect(enable.disabled).toBe(false));
  enable.click();
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('Could not confirm activation'));
  expect(request).not.toHaveBeenCalled();
  expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin: 'https://a.test', tabId: 42 });
  expect(disable.disabled).toBe(false);
});

it('offers browser-access removal when the worker cannot answer site status', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const permissions = new Set(['https://a.test/*']);
  const contains = vi.fn(async ({ origins }: { origins: string[] }) => origins.every((origin) => permissions.has(origin)));
  const remove = vi.fn(async ({ origins }: { origins: string[] }) => permissions.delete(origins[0]));
  const sendMessage = vi.fn().mockResolvedValue({ ok: false, error: 'request-failed' });
  vi.stubGlobal('chrome', {
    tabs: { query: vi.fn().mockResolvedValue([{ id: 42 }]), get: vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/checkout' }) },
    permissions: { contains, remove, request: vi.fn() }, runtime: { sendMessage: policyRoute(sendMessage) },
  });
  await import('./main');
  const disable = document.querySelector<HTMLButtonElement>('[data-action="site-disable"]')!;
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('Chrome settings'));
  expect(disable.disabled).toBe(false);
  disable.click();
  await vi.waitFor(() => expect(remove).toHaveBeenCalledWith({ origins: ['https://a.test/*'] }));
  expect(permissions.size).toBe(0);
  expect(document.querySelector('[data-site-status]')?.textContent).not.toContain('Detection disabled and browser site access removed');
});

it('does not offer stale-site removal after a tab event while permission lookup is pending', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const activated: Array<(info: { tabId: number; windowId: number }) => void> = [];
  let finishContains!: (permitted: boolean) => void;
  const contains = vi.fn(() => new Promise<boolean>((resolve) => { finishContains = resolve; }));
  const remove = vi.fn();
  vi.stubGlobal('chrome', {
    tabs: {
      query: vi.fn().mockResolvedValue([{ id: 42 }]),
      get: vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/checkout' }),
      onActivated: { addListener: (fn: typeof activated[number]) => activated.push(fn) },
    },
    permissions: { contains, remove },
    runtime: { sendMessage: policyRoute(vi.fn().mockResolvedValue({ ok: false, error: 'request-failed' })) },
  });
  await import('./main');
  await vi.waitFor(() => expect(contains).toHaveBeenCalledWith({ origins: ['https://a.test/*'] }));
  activated[0]({ tabId: 7, windowId: 1 });
  finishContains(true);
  const disable = document.querySelector<HTMLButtonElement>('[data-action="site-disable"]')!;
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('Active tab changed'));
  expect(disable.disabled).toBe(true);
  disable.click();
  expect(remove).not.toHaveBeenCalled();
});

it('reports revocation-unsafe enable errors with a Chrome settings before restart remedy', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const sendMessage = vi.fn(async (message: { type: string }) => message.type === 'CLEARCHOICE_SITE_STATUS'
    ? { ok: true, enabled: false, permitted: false } : { ok: false, error: 'revocation-unsafe' });
  vi.stubGlobal('chrome', { tabs: { query: vi.fn().mockResolvedValue([{ id: 42 }]), get: vi.fn().mockResolvedValue({ url: 'https://a.test' }) }, permissions: { request: vi.fn().mockResolvedValue(true) }, runtime: { sendMessage: policyRoute(sendMessage) } });
  await import('./main');
  const enable = document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')!;
  await vi.waitFor(() => expect(enable.disabled).toBe(false));
  enable.click();
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('Chrome settings before restarting'));
});

it('directs unsafe initial site state to Chrome settings before restart without blocking history', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  vi.stubGlobal('chrome', { tabs: { query: vi.fn().mockResolvedValue([{ id: 42 }]), get: vi.fn().mockResolvedValue({ url: 'https://a.test' }) }, permissions: { contains: vi.fn().mockResolvedValue(true) }, runtime: { sendMessage: policyRoute(vi.fn().mockResolvedValue({ ok: false, error: 'revocation-unsafe' })) } });
  await import('./main');
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).toContain('Chrome settings before restarting'));
  expect(document.querySelector<HTMLButtonElement>('[data-action="site-disable"]')?.disabled).toBe(false);
  expect(document.querySelector('[data-review-status]')).not.toBeNull();
});

it('negotiates v2 manual Analyze and distinguishes page-only from saved findings', async () => {
  const app = await renderPopup({ ok: true, version: 2, status: 'supported', findingCount: 2, savedCount: 1, pageOnlyCount: 1 });
  expect(app.querySelector('[data-analysis-status]')?.textContent).toBe('2 possible signals found. 1 saved · 1 page-only.');
});

it('refuses an old peer success instead of claiming empty or saved findings', async () => {
  const app = await renderPopup({ ok: true, status: 'supported', findingCount: 1 });
  expect(app.querySelector('[data-analysis-status]')?.textContent).toContain('Reload');
});

it('uses the exact local-only initial, working, and singular successful statuses', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  installChrome({ ok: true, status: 'supported', findingCount: 1 });
  await import('./main');
  expect(document.querySelector('[data-analysis-status]')?.textContent).toBe('Analyze this tab locally.');

  const pending = await renderPopupBeforeResponse();
  expect(pending.app.querySelector('[data-analysis-status]')?.textContent).toBe('Analyzing this tab locally…');
  pending.resolve({ ok: true, version: 2, status: 'supported', findingCount: 1, savedCount: 1, pageOnlyCount: 0 });
  await vi.waitFor(() => expect(pending.app.querySelector('[data-analysis-status]')?.textContent).toBe('1 possible signal found. 1 saved · 0 page-only.'));
});

it('explains unsupported local HTML without generic reload advice or claiming Chrome access is enough', async () => {
  const popup = await renderPopup({ ok: false, error: 'local-file-unavailable' });
  expect(popup.querySelector('[data-analysis-status]')?.textContent).toBe('Downloaded HTML requires the local-file Analyze flow. Chrome file access alone is not approval.');
  expect(popup.querySelector('[data-analysis-status]')?.textContent).not.toMatch(/reload|try again/i);
});

it('uses the exact zero and plural successful finding statuses', async () => {
  const zero = await renderPopup({ ok: true, version: 2, status: 'supported', findingCount: 0, savedCount: 0, pageOnlyCount: 0 });
  expect(zero.querySelector('[data-analysis-status]')?.textContent).toBe('No matching signals found. Not a safety guarantee. 0 saved · 0 page-only.');
  expect(zero.querySelector('footer')?.textContent).toContain('Beta build · Anonymous crash/usage telemetry · No page data sent');

  const plural = await renderPopup({ ok: true, version: 2, status: 'supported', findingCount: 2, savedCount: 2, pageOnlyCount: 0 });
  expect(plural.querySelector('[data-analysis-status]')?.textContent).toBe('2 possible signals found. 2 saved · 0 page-only.');
});

it('uses a neutral unsupported checkout message without implying a language failure', async () => {
  const app = await renderPopup({ ok: true, version: 2, status: 'unsupported-context', findingCount: 0, savedCount: 0, pageOnlyCount: 0 });
  expect(app.querySelector('[data-analysis-status]')?.textContent).toBe('Not a supported checkout page. Open a checkout page to analyze.');
});

it('uses the exact restricted-page status', async () => {
  const app = await renderPopup({ ok: false, error: 'restricted-page' });
  expect(app.querySelector('[data-analysis-status]')?.textContent).toBe('Chrome does not allow ClearChoice to analyze this page. For local HTML files, turn on “Allow access to file URLs” in Chrome extension details.');
});

it('uses the exact generic injection failure status', async () => {
  const app = await renderPopup({ ok: false, error: 'injection-failed' });
  expect(app.querySelector('[data-analysis-status]')?.textContent).toBe('Could not analyze this tab. Reload it and try again.');
});

it('uses active current-tab injection for Restore without analyzing again', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const { query, executeScript, sendMessage } = installChrome({ ok: true });
  await import('./main');

  document.querySelector<HTMLButtonElement>('[data-action="restore"]')?.click();
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-action="restore"]')?.disabled).toBe(false));

  expect(query).toHaveBeenCalledWith({ active: true, currentWindow: true });
  expect(executeScript).not.toHaveBeenCalled();
  expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_RESTORE' });
});


it.each(['enabled', 'unavailable', 'navigation', 'permission failure'])('recovers a lost enable acknowledgement: %s', async (outcome) => {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  let enabling = false;
  let finishContains!: (value: boolean) => void;
  const get = vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/checkout' });
  const contains = vi.fn(() => outcome === 'navigation'
    ? new Promise<boolean>((resolve) => { finishContains = resolve; })
    : outcome === 'permission failure' ? Promise.reject(new Error('permission unavailable')) : Promise.resolve(true));
  const remove = vi.fn().mockResolvedValue(true);
  const sendMessage = vi.fn((message: { type: string }) => {
    if (message.type === 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION') {
      enabling = true;
      return Promise.reject(new Error('acknowledgement lost'));
    }
    if (message.type === 'CLEARCHOICE_SITE_STATUS' && enabling) return outcome === 'unavailable'
      ? Promise.reject(new Error('worker unavailable')) : Promise.resolve({ ok: true, enabled: true, permitted: true });
    return Promise.resolve({ ok: true, enabled: false, permitted: false });
  });
  vi.stubGlobal('chrome', { tabs: { query: vi.fn().mockResolvedValue([{ id: 42 }]), get }, permissions: { contains, remove }, runtime: { sendMessage: policyRoute(sendMessage) } });
  await import('./main');
  const enable = document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')!;
  const disable = document.querySelector<HTMLButtonElement>('[data-action="site-disable"]')!;
  const status = document.querySelector('[data-site-status]')!;
  await vi.waitFor(() => expect(enable.disabled).toBe(false));
  enable.click();
  if (outcome === 'navigation') {
    await vi.waitFor(() => expect(contains).toHaveBeenCalled());
    get.mockResolvedValue({ id: 42, url: 'https://b.test/checkout' });
    finishContains(true);
    await vi.waitFor(() => expect(status.textContent).toContain('Active tab changed'));
    expect(enable.disabled).toBe(true); expect(disable.disabled).toBe(true);
    enable.click(); disable.click();
    expect(remove).not.toHaveBeenCalled();
    expect(sendMessage.mock.calls.filter(([message]) => message.type === 'CLEARCHOICE_SITE_STATUS')).toHaveLength(1);
  } else {
    await vi.waitFor(() => expect(status.textContent).toContain(outcome === 'enabled' ? 'On for supported' : 'Could not confirm activation'));
    expect(status.textContent).not.toContain('remains off');
    expect(enable.disabled).toBe(true);
    if (outcome === 'permission failure') expect(status.textContent).toContain('Chrome settings');
    else expect(disable.disabled).toBe(false);
    if (outcome === 'unavailable') expect(status.textContent).toContain('Chrome access remains');
  }
  expect(sendMessage.mock.calls.filter(([message]) => message.type === 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION')).toHaveLength(1);
});


it('keeps navigation invalidation when the enable caller receives an old tab snapshot', async () => {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  let activate!: (event: { tabId: number }) => void;
  let finishEnable!: (value: unknown) => void;
  let finishLookup!: (value: { id: number; url: string }) => void;
  const query = vi.fn().mockResolvedValue([{ id: 42 }]);
  const get = vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/checkout' });
  const request = vi.fn();
  const remove = vi.fn();
  const contains = vi.fn();
  const sendMessage = vi.fn((message: { type: string }) => message.type === 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION'
    ? new Promise((resolve) => { finishEnable = resolve; })
    : Promise.resolve({ ok: true, enabled: false, permitted: false }));
  vi.stubGlobal('chrome', {
    tabs: { query, get, onActivated: { addListener: (listener: typeof activate) => { activate = listener; } } },
    permissions: { request, remove, contains }, runtime: { sendMessage: policyRoute(sendMessage) },
  });
  await import('./main');
  const enable = document.querySelector<HTMLButtonElement>('[data-action="site-enable"]')!;
  const disable = document.querySelector<HTMLButtonElement>('[data-action="site-disable"]')!;
  const status = document.querySelector('[data-site-status]')!;
  // The final initialization status is rendered only after its sameSite lookup completes.
  await vi.waitFor(() => expect(status.textContent).toBe('Off. Turn On to allow ClearChoice on this site.'));
  expect(enable.disabled).toBe(false);
  get.mockImplementationOnce(() => new Promise((resolve) => { finishLookup = resolve; }));
  enable.click();
  finishEnable({ ok: true, enabled: true, permitted: true });
  await vi.waitFor(() => expect(finishLookup).toBeTypeOf('function'));
  activate({ tabId: 7 });
  expect(status.textContent).toContain('Active tab changed');
  finishLookup({ id: 42, url: 'https://a.test/checkout' });
  // Drain the caller continuation, including its finally block, before checking the UI.
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(status.textContent).toContain('Active tab changed');
  expect(status.textContent).not.toContain('On for supported');
  expect(enable.disabled).toBe(true); expect(disable.disabled).toBe(true);
  enable.click(); disable.click();
  expect(sendMessage.mock.calls.filter(([message]) => message.type.startsWith('CLEARCHOICE_SITE_')).map(([message]) => message)).toEqual([
    { type: 'CLEARCHOICE_SITE_STATUS', origin: 'https://a.test' },
    { type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin: 'https://a.test', tabId: 42 },
  ]);
  expect(request).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled(); expect(contains).not.toHaveBeenCalled();
});

it('distinguishes an enabled preference from missing browser permission', async () => {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  vi.stubGlobal('chrome', {
    tabs: { query: vi.fn().mockResolvedValue([{ id: 42 }]), get: vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/checkout' }) },
    runtime: { sendMessage: policyRoute(vi.fn().mockResolvedValue({ ok: true, enabled: true, permitted: false })) },
  });
  await import('./main');
  await vi.waitFor(() => expect(document.querySelector('[data-site-status]')?.textContent).not.toContain('Checking'));
  expect(document.querySelector('[data-site-origin]')?.textContent).toBe('https://a.test');
  expect(document.querySelector('[data-site-status]')?.textContent).toContain('Chrome access was removed');
  expect(document.querySelector('[data-site-status]')?.textContent).not.toContain('access granted');
});

it('keeps Restore disabled during Analyze and exposes pending status without moving focus', async () => {
  const { app, resolve } = await renderPopupBeforeResponse();
  const restore = app.querySelector<HTMLButtonElement>('[data-action="restore"]')!;
  expect(restore.disabled).toBe(true);
  expect(app.querySelector('[data-analysis-status]')?.getAttribute('aria-busy')).toBe('true');
  const summary = app.querySelector<HTMLElement>('summary')!; summary.focus();
  resolve({ ok: true, status: 'supported', findingCount: 0 });
  await vi.waitFor(() => expect(restore.disabled).toBe(false));
  expect(document.activeElement).toBe(summary);
  expect(app.querySelector('[data-analysis-status]')?.getAttribute('aria-busy')).toBe('false');
});

it('locks the popup behind the consent gate until accepted and unlocks on inline accept', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  let accepted = false;
  const create = vi.fn().mockResolvedValue({});
  const getURL = vi.fn((path: string) => `chrome-extension://extension/${path}`);
  const sendMessage = vi.fn(async (message: { type: string }) => {
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_GET') {
      return { ok: true, enabled: true, accepted, build: BETA_BUILD_ID };
    }
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_ACCEPT') {
      accepted = true;
      return { ok: true, accepted: true, build: BETA_BUILD_ID };
    }
    if (message.type === 'CLEARCHOICE_POLICY_GET') {
      return { type: message.type, version: 1, policy: createDefaultConsentPolicy() };
    }
    if (message.type === 'CLEARCHOICE_BROWSER_ACCESS_STATUS') return { permitted: false };
    if (message.type === 'CLEARCHOICE_SUBSCRIPTION_LIST') return { type: message.type, version: 1, subscriptions: [] };
    if (message.type === 'CLEARCHOICE_REVIEW_LIST') {
      return { type: message.type, version: 1, offset: 0, total: 0, needsReviewCount: 0, findings: [], retentionPolicy: 30 };
    }
    return { ok: false, error: 'request-failed' };
  });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, getURL },
    tabs: { query: vi.fn().mockResolvedValue([]), create },
  });
  await import('./main');

  const gate = document.querySelector<HTMLElement>('[data-beta-consent-gate]')!;
  const workspace = document.querySelector<HTMLElement>('[data-popup-workspace]')!;
  expect(gate).not.toBeNull();
  expect(workspace).not.toBeNull();
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-action="accept-beta-consent"]')!.disabled).toBe(false));
  expect(gate.hidden).toBe(false);
  expect(workspace.hidden).toBe(true);
  expect(gate.textContent).toMatch(/beta/i);
  expect(gate.textContent).toMatch(/no page data|never/i);

  const analyze = document.querySelector<HTMLButtonElement>('[data-action="analyze"]')!;
  expect(analyze.disabled).toBe(true);
  analyze.click();
  expect(sendMessage.mock.calls.some(([m]) => m.type === 'CLEARCHOICE_ANALYZE')).toBe(false);

  document.querySelector<HTMLButtonElement>('[data-action="open-onboarding"]')!.click();
  expect(getURL).toHaveBeenCalledWith('onboarding/index.html');
  expect(create).toHaveBeenCalledWith({ url: 'chrome-extension://extension/onboarding/index.html' });

  document.querySelector<HTMLButtonElement>('[data-action="accept-beta-consent"]')!.click();
  await vi.waitFor(() => expect(gate.hidden).toBe(true));
  expect(workspace.hidden).toBe(false);
  expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_BETA_CONSENT_ACCEPT', version: 1 });
  await vi.waitFor(() => expect(analyze.disabled).toBe(false));
});

it('fails closed behind the consent gate when consent GET or ACCEPT fails', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const sendMessage = vi.fn(async (message: { type: string }) => {
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_GET') throw new Error('worker unavailable');
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_ACCEPT') return { ok: false, error: 'request-failed' };
    if (message.type === 'CLEARCHOICE_POLICY_GET') {
      return { type: message.type, version: 1, policy: createDefaultConsentPolicy() };
    }
    if (message.type === 'CLEARCHOICE_BROWSER_ACCESS_STATUS') return { permitted: false };
    if (message.type === 'CLEARCHOICE_SUBSCRIPTION_LIST') return { type: message.type, version: 1, subscriptions: [] };
    return { type: message.type, version: 1, offset: 0, total: 0, needsReviewCount: 0, findings: [], retentionPolicy: 30 };
  });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, getURL: vi.fn((path: string) => `chrome-extension://extension/${path}`) },
    tabs: { query: vi.fn().mockResolvedValue([]), create: vi.fn() },
  });
  await import('./main');

  const gate = document.querySelector<HTMLElement>('[data-beta-consent-gate]')!;
  const workspace = document.querySelector<HTMLElement>('[data-popup-workspace]')!;
  const errorEl = document.querySelector<HTMLElement>('[data-beta-consent-error]')!;
  await vi.waitFor(() => expect(errorEl.hidden).toBe(false));
  expect(gate.hidden).toBe(false);
  expect(workspace.hidden).toBe(true);

  const acceptBtn = document.querySelector<HTMLButtonElement>('[data-action="accept-beta-consent"]')!;
  expect(acceptBtn.disabled).toBe(false);
  acceptBtn.click();
  await vi.waitFor(() => expect(errorEl.textContent).toMatch(/could not save/i));
  expect(gate.hidden).toBe(false);
  expect(workspace.hidden).toBe(true);
  expect(acceptBtn.disabled).toBe(false);
});

it('unlocks the popup immediately when beta telemetry is disabled in the build', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const sendMessage = vi.fn(async (message: { type: string }) => {
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_GET') {
      return { ok: true, enabled: false, accepted: false, build: BETA_BUILD_ID };
    }
    if (message.type === 'CLEARCHOICE_POLICY_GET') {
      return { type: message.type, version: 1, policy: createDefaultConsentPolicy() };
    }
    if (message.type === 'CLEARCHOICE_BROWSER_ACCESS_STATUS') return { permitted: false };
    if (message.type === 'CLEARCHOICE_SUBSCRIPTION_LIST') return { type: message.type, version: 1, subscriptions: [] };
    return { type: message.type, version: 1, offset: 0, total: 0, needsReviewCount: 0, findings: [], retentionPolicy: 30 };
  });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, getURL: vi.fn((path: string) => `chrome-extension://extension/${path}`) },
    tabs: { query: vi.fn().mockResolvedValue([]), create: vi.fn() },
  });
  await import('./main');

  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('[data-beta-consent-gate]')!.hidden).toBe(true));
  expect(document.querySelector<HTMLElement>('[data-popup-workspace]')!.hidden).toBe(false);
});

it('opens a sanitized feedback URL without tab origin or page text and records feedback opened', async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const create = vi.fn().mockResolvedValue({});
  const policy = createDefaultConsentPolicy();
  policy.global = 'on';
  const sendMessage = vi.fn(async (message: { type: string }) => {
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_GET') {
      return { ok: true, enabled: true, accepted: true, build: BETA_BUILD_ID };
    }
    if (message.type === 'CLEARCHOICE_POLICY_GET') {
      return { type: message.type, version: 1, policy };
    }
    if (message.type === 'CLEARCHOICE_BROWSER_ACCESS_STATUS') return { permitted: false };
    if (message.type === 'CLEARCHOICE_SITE_STATUS') return { ok: true, enabled: false, permitted: false };
    if (message.type === 'CLEARCHOICE_SUBSCRIPTION_LIST') {
      return {
        type: message.type,
        version: 1,
        subscriptions: [{
          id: 's_1',
          merchant: 'PrivateMerchant',
          amount: '19.99',
          currency: 'USD',
          cadence: 'monthly',
          createdAt: '2026-09-29T00:00:00.000Z',
          updatedAt: '2026-09-29T00:00:00.000Z',
        }],
      };
    }
    if (message.type === 'CLEARCHOICE_REVIEW_LIST') {
      return {
        type: message.type,
        version: 1,
        offset: 0,
        total: 3,
        needsReviewCount: 1,
        findings: [1, 2, 3].map((n) => ({
          id: `f_${n}`,
          origin: 'https://secret-shop.test',
          kind: 'recurring-charge',
          reason: 'price-cadence',
          screenedExcerpt: 'Recurring charge detected ($19.99 per month).',
          firstSeen: '2026-09-29T00:00:00.000Z',
          latestSeen: '2026-09-29T00:00:00.000Z',
          status: n === 1 ? 'needs-review' : 'reviewed',
        })),
        retentionPolicy: 30,
      };
    }
    return { ok: true };
  });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, getURL: vi.fn((path: string) => `chrome-extension://extension/${path}`) },
    tabs: {
      query: vi.fn().mockResolvedValue([{ id: 42 }]),
      get: vi.fn().mockResolvedValue({ id: 42, url: 'https://secret-checkout.test/cart?token=abc' }),
      create,
    },
  });
  await import('./main');

  await vi.waitFor(() => {
    expect(document.querySelectorAll('[data-subscription-list] > article.cc-item-card')).toHaveLength(1);
    expect(document.querySelector('[data-review-status]')?.textContent).toContain('of 3 retained observations');
  });
  await vi.waitFor(() => expect(document.querySelector('[data-global-pill]')?.textContent).toBe('Active'));

  const feedbackButtons = document.querySelectorAll<HTMLButtonElement>('[data-action="open-feedback"]');
  expect(feedbackButtons.length).toBeGreaterThanOrEqual(2);
  feedbackButtons[0].click();

  expect(create).toHaveBeenCalledTimes(1);
  const url = new URL(create.mock.calls[0][0].url as string);
  expect(url.origin + url.pathname).toBe(BETA_FEEDBACK_URL);
  expect(Array.from(url.searchParams.keys()).sort()).toEqual([
    'chrome',
    'globalPolicy',
    'os',
    'reviewCount',
    'savedCount',
    'v',
  ]);
  expect(url.searchParams.get('v')).toBe(BETA_BUILD_ID);
  expect(url.searchParams.get('reviewCount')).toBe('3');
  expect(url.searchParams.get('savedCount')).toBe('1');
  expect(url.searchParams.get('globalPolicy')).toBe('on');
  expect(url.toString()).not.toContain('secret-checkout');
  expect(url.toString()).not.toContain('secret-shop');
  expect(url.toString()).not.toContain('PrivateMerchant');
  expect(url.toString()).not.toContain('19.99');
  expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_TELEMETRY_FEEDBACK_OPENED', version: 1 });
});

it('contains zero network APIs or external URL sinks across popup source files', () => {
  const files = [
    'src/popup/index.html',
    'src/popup/main.ts',
    'src/popup/popup.css',
    'src/popup/feedback-link.ts',
  ];
  const forbidden = [
    /\b(?:fetch|XMLHttpRequest|WebSocket)\b/,
    /\bsendBeacon\s*\(/,
    /\bnew\s+EventSource\s*\(/,
    /\bnew\s+(?:Shared)?Worker\s*\(/,
    /\bimport\s*\(/,
    /(?:src|href|action|formaction|poster)\s*=\s*["']?\s*(?:https?:)?\/\//i,
    /\burl\s*\(\s*["']?\s*(?:https?:)?\/\//i,
    /location(?:\.href)?\s*=/i,
  ];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const pattern of forbidden) {
      expect(source, `${file} matched ${pattern}`).not.toMatch(pattern);
    }
  }
});
