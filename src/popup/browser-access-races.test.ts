import { afterEach, expect, it, vi } from 'vitest';
import { BETA_BUILD_ID } from '../shared/beta-telemetry-config';
import { createDefaultConsentPolicy } from '../shared/consent-policy';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
const snapshot = Object.freeze({ id: 42, url: 'https://a.test/checkout' });
const siteResponse = (enabled: boolean, permitted: boolean) => ({ ok: true, enabled, permitted });
async function settle() { for (let turn = 0; turn < 30; turn++) await Promise.resolve(); }

async function mount(initiallyPermitted = false) {
  vi.resetModules();
  // Static fixture markup only; no external content is interpolated.
  document.body.innerHTML = '<div id="app"></div>';
  const access = deferred<unknown>();
  let statusReply = () => Promise.resolve<unknown>(siteResponse(false, initiallyPermitted));
  let operationReply = () => Promise.resolve<unknown>(siteResponse(true, true));
  let updated!: (id: number, change: { url?: string; status?: string }) => void;
  let activated!: (info: { tabId: number }) => void;
  const get = vi.fn().mockResolvedValue(snapshot);
  const policy = createDefaultConsentPolicy();
  const sendMessage = vi.fn((message: { type: string }) => {
    switch (message.type) {
      case 'CLEARCHOICE_BETA_CONSENT_GET': return Promise.resolve({ ok: true, enabled: true, accepted: true, build: BETA_BUILD_ID });
      case 'CLEARCHOICE_POLICY_GET': return Promise.resolve({ type: message.type, version: 1, policy: structuredClone(policy) });
      case 'CLEARCHOICE_BROWSER_ACCESS_STATUS': return Promise.resolve({ permitted: false });
      case 'CLEARCHOICE_BROWSER_ACCESS_REQUEST': return access.promise;
      case 'CLEARCHOICE_SITE_STATUS': return statusReply();
      case 'CLEARCHOICE_SITE_ENABLE':
      case 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION':
      case 'CLEARCHOICE_SITE_REVOKE': return operationReply().then((value) => {
        if ((value as { ok?: boolean })?.ok) policy.sites['https://a.test'] = { decision: message.type === 'CLEARCHOICE_SITE_REVOKE' ? 'exclude' : 'allow', generation: 1 };
        return value;
      });
      case 'CLEARCHOICE_SUBSCRIPTION_LIST': return Promise.resolve({ type: message.type, version: 1, subscriptions: [] });
      case 'CLEARCHOICE_REVIEW_LIST': return Promise.resolve({ type: message.type, version: 1, offset: 0, total: 0, needsReviewCount: 0, findings: [], retentionPolicy: 30 });
      default: throw new Error(`Unexpected popup RPC: ${message.type}`);
    }
  });
  const remove = vi.fn().mockResolvedValue(true);
  const contains = vi.fn().mockResolvedValue(false);
  vi.stubGlobal('chrome', {
    runtime: { sendMessage },
    tabs: {
      query: vi.fn().mockResolvedValue([snapshot]), get,
      onUpdated: { addListener: (listener: typeof updated) => { updated = listener; } },
      onActivated: { addListener: (listener: typeof activated) => { activated = listener; } },
      onRemoved: { addListener: vi.fn() },
    },
    permissions: { remove, contains },
  });
  await import('./main');
  const button = (action: string) => document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
  const section = document.querySelector<HTMLElement>('[aria-label="Current site detection"]')!;
  const status = document.querySelector<HTMLElement>('[data-site-status]')!;
  await vi.waitFor(() => expect(status.textContent).toContain('Off.'));
  await settle();
  const publication = vi.spyOn(section, 'setAttribute');
  return {
    access, button, section, status, publication, get, sendMessage, remove, contains,
    setStatus: (reply: typeof statusReply) => { statusReply = reply; },
    setOperation: (reply: typeof operationReply) => { operationReply = reply; },
    navigate: (kind: 'updated' | 'activated' | 'loading') => {
      if (kind === 'updated') updated(42, { url: 'https://b.test/checkout' });
      else if (kind === 'loading') updated(42, { status: 'loading' });
      else activated({ tabId: 99 });
    },
    startAccess: () => button('browser-access').click(),
    completeAccess: async () => { access.resolve({ permitted: true }); await settle(); },
  };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('confirms durable Disable when exact removal hides the unchanged tab URL without navigation events', async () => {
  const popup = await mount(true);
  popup.setOperation(() => Promise.resolve(siteResponse(false, true)));
  // Native Chromium capture: no onUpdated event, no navigation, same active ID,
  // complete tab metadata but no URL after permissions.remove.
  popup.remove.mockImplementationOnce(async () => {
    popup.get.mockResolvedValue({ id: 42, status: 'complete' });
    return true;
  });
  popup.button('site-disable').click();
  await settle();
  expect(popup.status.textContent).toContain('Detection disabled and Chrome site access removed');
  expect(document.querySelector('[data-policy-status]')!.textContent).not.toContain('unavailable');
  expect(popup.button('analyze').disabled).toBe(true);
  expect(popup.button('site-enable').disabled).toBe(true);
  expect(popup.remove).toHaveBeenCalledExactlyOnceWith({ origins: ['https://a.test/*'] });
});

it('reports confirmed application revocation and a Chrome-settings remedy when residual access remains but target visibility is lost', async () => {
  const popup = await mount(true);
  popup.setOperation(() => Promise.resolve(siteResponse(false, true)));
  popup.contains.mockResolvedValue(true);
  popup.remove.mockImplementationOnce(async () => { popup.get.mockResolvedValue({ id: 42, status: 'complete' }); return false; });
  popup.button('site-disable').click(); await settle();
  expect(popup.status.textContent).toContain('Detection disabled; Chrome site access remains');
  expect(popup.status.textContent).toContain('Chrome settings');
  expect(popup.status.textContent).not.toContain('Active tab changed');
  popup.button('site-disable').click(); await settle();
  expect(popup.remove).toHaveBeenCalledTimes(1);
  expect(popup.button('analyze').disabled).toBe(true);
});

it.each(['updated', 'activated', 'loading'] as const)('never restores a redacted target after %s invalidates the final metadata lookup', async (event) => {
  const popup = await mount(true);
  const metadata = deferred<{ id: number; status: string }>();
  popup.setOperation(() => Promise.resolve(siteResponse(false, true)));
  popup.remove.mockImplementationOnce(async () => {
    popup.get.mockReturnValueOnce(metadata.promise);
    return true;
  });
  popup.button('site-disable').click();
  await settle();
  expect(popup.get).toHaveBeenCalledTimes(5);
  popup.navigate(event);
  metadata.resolve({ id: 42, status: 'complete' });
  await settle();
  expect(popup.status.textContent).toContain('Active tab changed.');
  expect(popup.button('analyze').disabled).toBe(true);
  expect(popup.button('site-enable').disabled).toBe(true);
});

it.each([
  { id: 42, status: 'loading' },
  { id: 42, status: 'complete', pendingUrl: 'https://b.test/checkout' },
  { id: 42, status: 'complete', url: 'https://b.test/checkout' },
  { id: 42, status: 'complete', url: 'chrome://settings/' },
])('does not treat unsupported or navigating metadata as redacted completion: %j', async (metadata) => {
  const popup = await mount(true);
  popup.setOperation(() => Promise.resolve(siteResponse(false, true)));
  popup.remove.mockImplementationOnce(async () => { popup.get.mockResolvedValue(metadata); return true; });
  popup.button('site-disable').click(); await settle();
  expect(popup.status.textContent).toContain('Active tab changed.');
  expect(popup.button('site-enable').disabled).toBe(true);
});

it('does not turn a rejected revocation acknowledgement into success after visibility loss', async () => {
  const popup = await mount(true);
  popup.setOperation(() => Promise.resolve({ ok: false, error: 'revocation-unsafe' }));
  popup.remove.mockImplementationOnce(async () => { popup.get.mockResolvedValue({ id: 42, status: 'complete' }); return true; });
  popup.button('site-disable').click(); await settle();
  expect(popup.status.textContent).not.toContain('Detection disabled');
  expect(popup.button('analyze').disabled).toBe(true);
});

it.each([
  ['site-disable', 'status'], ['site-disable', 'check'],
  ['site-enable', 'status'], ['site-enable', 'check'],
] as const)('preserves newer %s confirmation when onboarding refresh is held at %s', async (action, boundary) => {
  const disabling = action === 'site-disable';
  const popup = await mount(disabling);
  const response = deferred<unknown>();
  const check = deferred<typeof snapshot>();
  popup.setStatus(() => boundary === 'status' ? response.promise : Promise.resolve(siteResponse(false, disabling)));
  if (boundary === 'check') popup.get.mockReturnValueOnce(check.promise);
  popup.startAccess();
  await popup.completeAccess();
  expect(popup.sendMessage.mock.calls.filter(([message]) => message.type === 'CLEARCHOICE_SITE_STATUS')).toHaveLength(2);
  popup.setOperation(() => Promise.resolve(siteResponse(!disabling, !disabling)));
  popup.button(action).click();
  await settle();
  const confirmed = disabling ? 'Detection disabled and Chrome site access removed' : 'On for supported';
  expect(popup.status.textContent).toContain(confirmed);
  expect(popup.section.getAttribute('aria-busy')).toBe('false');
  expect(popup.button('site-enable').disabled).toBe(!disabling);
  expect(popup.button('site-disable').disabled).toBe(disabling);
  if (disabling) expect(popup.remove).toHaveBeenCalledExactlyOnceWith({ origins: ['https://a.test/*'] });
  else expect(popup.sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin: 'https://a.test', tabId: 42 });
  popup.publication.mockClear();
  if (boundary === 'status') response.resolve(siteResponse(false, disabling));
  else check.resolve(snapshot);
  await settle();
  expect(popup.publication).not.toHaveBeenCalled();
  expect(popup.status.textContent).toContain(confirmed);
  expect(popup.button('site-enable').disabled).toBe(!disabling);
  expect(popup.button('site-disable').disabled).toBe(disabling);
  expect(document.querySelector('[data-browser-access-status]')!.textContent).toContain('is granted');
});

it.each(['site-enable', 'site-disable'] as const)('skips onboarding site status refresh while %s is already busy', async (action) => {
  const disabling = action === 'site-disable';
  const popup = await mount(disabling);
  const operation = deferred<unknown>();
  popup.setOperation(() => operation.promise);
  popup.startAccess();
  popup.button(action).click();
  await settle();
  expect(popup.section.getAttribute('aria-busy')).toBe('true');
  popup.publication.mockClear();
  await popup.completeAccess();
  expect(popup.sendMessage.mock.calls.filter(([message]) => message.type === 'CLEARCHOICE_SITE_STATUS')).toHaveLength(1);
  expect(popup.publication).not.toHaveBeenCalled();
  expect(popup.button('site-enable').disabled).toBe(true);
  expect(popup.button('site-disable').disabled).toBe(true);
  expect(document.querySelector('[data-browser-access-status]')!.textContent).toContain('is granted');
  operation.resolve(siteResponse(!disabling, !disabling));
  await settle();
  expect(popup.status.textContent).toContain(disabling ? 'Detection disabled and Chrome site access removed' : 'On for supported');
});

it.each(['updated', 'activated'] as const)('does not publish a matching stale tab snapshot after on%s invalidates the mounted popup', async (event) => {
  const popup = await mount();
  const check = deferred<typeof snapshot>();
  popup.get.mockReturnValueOnce(check.promise);
  popup.setStatus(() => Promise.resolve(siteResponse(false, true)));
  popup.startAccess();
  await popup.completeAccess();
  expect(popup.get).toHaveBeenCalledTimes(3);
  popup.navigate(event);
  expect(popup.status.textContent).toContain('Active tab changed.');
  expect(popup.button('site-enable').disabled).toBe(true);
  expect(popup.button('site-disable').disabled).toBe(true);
  popup.publication.mockClear();
  check.resolve(snapshot);
  await settle();
  expect(popup.publication).not.toHaveBeenCalled();
  expect(popup.status.textContent).toContain('Active tab changed.');
  expect(popup.button('site-enable').disabled).toBe(true);
  expect(popup.button('site-disable').disabled).toBe(true);
  expect(document.querySelector('[data-browser-access-status]')!.textContent).toContain('is granted');
});

it.each([
  ['updated', 'before-worker'], ['activated', 'before-worker'],
  ['updated', 'before-remove'], ['activated', 'before-remove'],
  ['updated', 'permission-readback'], ['activated', 'permission-readback'],
] as const)('does not continue stale Disable after %s invalidation at %s', async (event, boundary) => {
  const popup = await mount(true);
  const check = deferred<typeof snapshot>();
  const permission = deferred<boolean>();
  popup.setOperation(() => Promise.resolve(siteResponse(false, true)));
  if (boundary === 'before-worker') popup.get.mockReturnValueOnce(check.promise);
  else if (boundary === 'before-remove') popup.get.mockResolvedValueOnce(snapshot).mockReturnValueOnce(check.promise);
  else popup.contains.mockReturnValueOnce(permission.promise);
  popup.button('site-disable').click();
  await settle();
  if (boundary === 'permission-readback') expect(popup.contains).toHaveBeenCalledExactlyOnceWith({ origins: ['https://a.test/*'] });
  else expect(popup.get).toHaveBeenCalledTimes(boundary === 'before-worker' ? 3 : 4);
  popup.navigate(event);
  expect(popup.status.textContent).toContain('Active tab changed.');
  check.resolve(snapshot);
  permission.resolve(true);
  await settle();
  expect(popup.status.textContent).toContain('Active tab changed.');
  expect(popup.button('site-enable').disabled).toBe(true);
  expect(popup.button('site-disable').disabled).toBe(true);
  if (boundary !== 'permission-readback') expect(popup.remove).not.toHaveBeenCalled();
  if (boundary === 'before-worker') expect(popup.sendMessage).not.toHaveBeenCalledWith({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://a.test' });
});
