import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';

const listeners: Array<(message: unknown, sender: chrome.runtime.MessageSender, reply: (value: unknown) => void) => boolean | undefined> = [];
const installedListeners: Array<(details: chrome.runtime.InstalledDetails) => void> = [];
const permissionRemoved: Array<(permissions: chrome.permissions.Permissions) => void> = [];
const registeredScripts: chrome.scripting.RegisteredContentScript[] = [];
const grantedOrigins = new Set<string>();
const getRegisteredContentScripts = vi.fn(async (filter?: { ids?: string[] }) => registeredScripts.filter((script) => !filter?.ids || filter.ids.includes(script.id)));
const registerContentScripts = vi.fn(async (scripts: chrome.scripting.RegisteredContentScript[]) => { registeredScripts.push(...scripts); });
const unregisterContentScripts = vi.fn(async ({ ids }: { ids: string[] }) => { for (const id of ids) { const index = registeredScripts.findIndex((script) => script.id === id); if (index >= 0) registeredScripts.splice(index, 1); } });
const permissionRequest = vi.fn<() => Promise<boolean>>();
const activated: Array<(info: chrome.tabs.TabActiveInfo) => void> = [];
const tabCreate = vi.fn(async (props: chrome.tabs.CreateProperties) => ({ id: 99, url: props.url }));
const getURL = vi.fn((path: string) => `chrome-extension://extension/${path}`);
const fetchMock = vi.fn<typeof fetch>(async () => new Response('{"ok":true}', { status: 202 }));
const contains = vi.fn(async ({ origins }: { origins: string[] }) => origins.every((origin) => grantedOrigins.has(origin)));
const state: Record<string, unknown> = {};
const sessionState: Record<string, unknown> = {};
const acceptedBetaTelemetry = () => ({
  version: 1,
  build: '1.1.1-beta.6',
  accepted: true,
  acceptedAt: '2026-12-30T05:00:00.000Z',
  installId: '123e4567-e89b-42d3-a456-426614174000',
});
const setAccessLevel = vi.fn().mockResolvedValue(undefined);
const sessionAccessLevel = vi.fn().mockResolvedValue(undefined);
const sessionGet = vi.fn().mockImplementation(async (key: string | null) => key === null ? { ...sessionState } : ({ [key]: sessionState[key] }));
const sessionSet = vi.fn().mockImplementation(async (value: Record<string, unknown>) => { Object.assign(sessionState, value); });
const sessionRemove = vi.fn().mockImplementation(async (key: string) => { delete sessionState[key]; });
const updated: Array<(tabId: number, change: chrome.tabs.TabChangeInfo) => void> = [];
const removedTabs: Array<(tabId: number) => void> = [];
const badgeText = vi.fn<(details: { tabId: number; text: string }) => Promise<void>>().mockResolvedValue(undefined);
const query = vi.fn().mockResolvedValue([{ id: 42 }]);
const tabGet = vi.fn().mockResolvedValue({ id: 42, url: 'https://merchant.test/checkout' });
const executeScript = vi.fn().mockResolvedValue([{ frameId: 0, documentId: 'doc-A', result: undefined }]);
const sendMessage = vi.fn().mockImplementation(async (_tab: number, message: { type: string }) => message.type === 'CLEARCHOICE_AUTO_START'
  ? { ok: true } : { ok: true, status: 'unsupported-context', findingCount: 0 });
const get = vi.fn().mockImplementation(async () => ({ ...state }));
const set = vi.fn().mockImplementation(async (value: Record<string, unknown>) => { Object.assign(state, value); });
const popup = { id: 'extension', url: 'chrome-extension://extension/popup/index.html' } as chrome.runtime.MessageSender;
const onboarding = { id: 'extension', tab: { id: 99 }, frameId: 0, url: 'chrome-extension://extension/onboarding/index.html' } as chrome.runtime.MessageSender;
const content = { id: 'extension', tab: { id: 42 }, frameId: 0, documentId: 'doc-A', url: 'https://merchant.test/checkout' } as chrome.runtime.MessageSender;

async function boot(options: { seedBetaConsent?: boolean } = {}) {
  if (options.seedBetaConsent !== false && !Object.hasOwn(state, 'betaTelemetry')) {
    state.betaTelemetry = acceptedBetaTelemetry();
  }
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('chrome', { runtime: { id: 'extension', getURL, onInstalled: { addListener: (fn: typeof installedListeners[number]) => installedListeners.push(fn) }, onConnect: { addListener: vi.fn() }, onMessage: { addListener: (fn: typeof listeners[number]) => listeners.push(fn) } }, tabs: { create: tabCreate, onActivated: { addListener: (fn: typeof activated[number]) => activated.push(fn) }, query, get: tabGet, sendMessage, onUpdated: { addListener: (fn: typeof updated[number]) => updated.push(fn) }, onRemoved: { addListener: (fn: typeof removedTabs[number]) => removedTabs.push(fn) } }, action: { setBadgeText: badgeText }, permissions: { request: permissionRequest, contains, onRemoved: { addListener: (fn: typeof permissionRemoved[number]) => permissionRemoved.push(fn) } }, scripting: { executeScript, getRegisteredContentScripts, registerContentScripts, unregisterContentScripts }, storage: { local: { setAccessLevel, get, set }, session: { setAccessLevel: sessionAccessLevel, get: sessionGet, set: sessionSet, remove: sessionRemove } } });
  await import('./index');
  await vi.waitFor(() => expect(listeners).toHaveLength(1));
  await new Promise<void>((resolve) => { listeners[0]({ type: 'INVALID' }, popup, () => resolve()); });
}
async function dispatch(message: unknown, sender: chrome.runtime.MessageSender): Promise<unknown> {
  return new Promise((resolve) => { const accepted = listeners[0](message, sender, resolve); if (!accepted) resolve(undefined); });
}

const offRequest = { type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' };
const onRequest = { ...offRequest, global: 'on' };
const ownedOffScript = () => ({ id: 'clearchoice-site-' + 'a'.repeat(64), matches: ['https://merchant.test/*'], js: ['content.js'] });

it('Off listener rejects forged senders and malformed requests without cleanup or veto', async () => {
  await boot();
  await dispatch(onRequest, popup);
  registeredScripts.push(ownedOffScript());
  const before = structuredClone(state);
  for (const sender of [content, { ...popup, id: 'other' }, { ...popup, url: `${popup.url}?fake` }, { ...popup, tab: { id: 42 } }])
    expect(await dispatch(offRequest, sender as chrome.runtime.MessageSender)).toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch({ ...offRequest, extra: true }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(registeredScripts).toHaveLength(1);
  expect(state).toEqual(before);
  expect(await dispatch({ type: 'CLEARCHOICE_POLICY_GET', version: 1 }, popup)).toMatchObject({ policy: { global: 'on' } });
});

it.each(['read-rejected', 'corrupt-envelope'])('Off listener cleans tracked documents despite prior policy read failure and preserves unknown data: %s', async (failure) => {
  await boot();
  state.unknown = { keep: ['original'] };
  state.grantState = { unsupported: 'do not replace' };
  const before = structuredClone(state);
  const tracked = { tabId: 42, origin: 'https://merchant.test', documentId: 'doc-tracked' };
  sessionState['clearchoice.automatic.42'] = tracked;
  sessionState['clearchoice.document.42'] = tracked;
  sessionState['clearchoice.automatic.0042'] = tracked;
  sessionState['clearchoice.automatic.43'] = { ...tracked, extra: 'unknown' };
  sessionState.unknown = { keep: true };
  registeredScripts.push(ownedOffScript(), { id: 'clearchoice-site-not-owned', js: ['other.js'] });
  if (failure === 'read-rejected') get.mockRejectedValue(new Error('read unavailable'));
  expect(await dispatch(offRequest, popup)).toEqual({ ok: false, error: 'revocation-unsafe' });
  expect(registeredScripts.map(script => script.id)).toEqual(['clearchoice-site-not-owned']);
  expect(sendMessage).toHaveBeenCalledWith(42, { type: 'CLEARCHOICE_DISABLE' }, { documentId: 'doc-tracked' });
  expect(sessionState['clearchoice.automatic.42']).toBeUndefined();
  expect(sessionState['clearchoice.document.42']).toEqual(tracked);
  expect(sessionState['clearchoice.automatic.0042']).toEqual(tracked);
  expect(sessionState['clearchoice.automatic.43']).toEqual({ ...tracked, extra: 'unknown' });
  expect(sessionState.unknown).toEqual({ keep: true });
  expect(state).toEqual(before);
});

it('Off listener bypasses a stuck mutation queue and immediately vetoes enable', async () => {
  await boot();
  let release!: () => void;
  get.mockImplementationOnce(async () => ({ ...state })) // handle's read-only policy checkpoint
    .mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ ...state }); }));
  const blocked = dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_LIST', version: 1 }, popup);
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  registeredScripts.push(ownedOffScript());
  const off = dispatch(offRequest, popup);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test', tabId: 42 }, popup)).toEqual({ ok: false, error: 'request-failed' });
  await vi.waitFor(() => expect(registeredScripts).toHaveLength(0));
  expect(await off).toEqual({ ok: false, error: 'revocation-unsafe' });
  release(); await blocked;
  await vi.waitFor(() => expect(state.grantState).toMatchObject({ global: 'off' }));
});

it('forward order: a newer Off cancels an older On paused before its storage validation', async () => {
  await boot();
  let release!: () => void;
  get.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ ...state }); }));
  const firstOn = dispatch(onRequest, popup);
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  const before = set.mock.calls.length;
  const off = dispatch(offRequest, popup);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test', tabId: 42 }, popup))
    .toEqual({ ok: false, error: 'request-failed' });
  release();
  expect(await firstOn).toEqual({ ok: false, error: 'request-failed' });
  expect(await off).toMatchObject({ policy: { global: 'off' } });
  expect(set.mock.calls.slice(before).some(([value]) => value.grantState?.global === 'on')).toBe(false);
});

it('forward order: an already dispatched On write cannot acknowledge after a newer Off', async () => {
  await boot();
  let release!: () => void;
  set.mockImplementationOnce(async (value: Record<string, unknown>) => {
    await new Promise<void>(resolve => { release = resolve; });
    Object.assign(state, structuredClone(value));
  });
  const on = dispatch(onRequest, popup);
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  const off = dispatch(offRequest, popup);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test', tabId: 42 }, popup))
    .toEqual({ ok: false, error: 'request-failed' });
  release();
  expect(await on).toEqual({ ok: false, error: 'request-failed' });
  expect(await off).toMatchObject({ policy: { global: 'off' } });
  expect(state.grantState).toMatchObject({ global: 'off' });
});

it('forward order: an Off read fault cannot let an older pending On write or remove the veto', async () => {
  await boot();
  let release!: () => void;
  get.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ ...state }); }));
  const on = dispatch(onRequest, popup);
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  const before = set.mock.calls.length;
  get.mockRejectedValueOnce(new Error('Off read fault'));
  const off = dispatch(offRequest, popup);
  release();
  expect(await on).toEqual({ ok: false, error: 'request-failed' });
  expect(await off).toEqual({ ok: false, error: 'revocation-unsafe' });
  expect(set.mock.calls.slice(before).some(([value]) => value.grantState?.global === 'on')).toBe(false);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test', tabId: 42 }, popup))
    .toEqual({ ok: false, error: 'request-failed' });
});

it('Off listener reserves On before Off before later On and fences delayed cleanup', async () => {
  await boot();
  let release!: () => void;
  let held = false;
  get.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ ...state }); }));
  const firstOn = dispatch(onRequest, popup);
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  let finishCleanup!: () => void;
  unregisterContentScripts.mockImplementationOnce(({ ids }) => new Promise(resolve => {
    finishCleanup = () => {
      for (const id of ids) { const index = registeredScripts.findIndex(script => script.id === id); if (index >= 0) registeredScripts.splice(index, 1); }
      resolve();
    };
  }));
  registeredScripts.push(ownedOffScript());
  const off = dispatch(offRequest, popup);
  const laterOn = dispatch(onRequest, popup).then(value => { held = true; return value; });
  release(); await firstOn;
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test', tabId: 42 }, popup))
    .toEqual({ ok: false, error: 'request-failed' });
  await vi.waitFor(() => expect(finishCleanup).toBeTypeOf('function'));
  expect(held).toBe(false);
  expect(await off).toEqual({ ok: false, error: 'revocation-unsafe' });
  expect(held).toBe(false);
  finishCleanup();
  expect(await laterOn).toMatchObject({ policy: { global: 'on' } });
  grantedOrigins.add('https://merchant.test/*');
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test', tabId: 42 }, popup))
    .toEqual({ ok: true, enabled: true, permitted: true });
  const confirmed = structuredClone(state.grantState);
  const scripts = structuredClone(registeredScripts);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(registeredScripts).toEqual(scripts);
  expect(registeredScripts).toHaveLength(1);
  expect(state.grantState).toEqual(confirmed);
});

it('Off listener fences On and re-enable until every record cleanup settles after a failure', async () => {
  await boot();
  grantedOrigins.add('https://merchant.test/*');
  sessionState['clearchoice.automatic.42'] = { tabId: 42, origin: 'https://merchant.test', documentId: 'auto-old' };
  sessionState['clearchoice.document.43'] = { tabId: 43, origin: 'https://other.test', documentId: 'manual-old' };
  let release!: () => void;
  let failed = false;
  sessionRemove.mockImplementationOnce(async () => { failed = true; throw new Error('automatic removal failed'); });
  sendMessage.mockImplementation(async (_tab: number, message: { type: string }, options?: { documentId: string }) => {
    if (message.type === 'CLEARCHOICE_DISABLE' && options?.documentId === 'manual-old') {
      await new Promise<void>(resolve => { release = resolve; });
    }
    return message.type === 'CLEARCHOICE_AUTO_START' ? { ok: true } : { ok: true, status: 'unsupported-context', findingCount: 0 };
  });
  const off = dispatch(offRequest, popup);
  await vi.waitFor(() => { expect(failed).toBe(true); expect(release).toBeTypeOf('function'); });
  let onConfirmed = false;
  const on = dispatch(onRequest, popup).then(result => { onConfirmed = true; return result; });
  try {
    await new Promise(resolve => setTimeout(resolve, 150));
    const enable = await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test', tabId: 42 }, popup);
    expect(enable).not.toEqual({ ok: true, enabled: true, permitted: true });
    expect(onConfirmed).toBe(false);
  } finally {
    release();
  }
  expect(await off).toEqual({ ok: false, error: 'revocation-unsafe' });
  expect(await on).toMatchObject({ policy: { global: 'on' } });
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test', tabId: 42 }, popup))
    .toEqual({ ok: true, enabled: true, permitted: true });
});

it('Off listener warns during suspended startup without waiting for readiness', async () => {
  setAccessLevel.mockImplementation(() => new Promise(() => undefined));
  // Import registers the real listener even though startup never settles.
  vi.stubGlobal('chrome', { runtime: { id: 'extension', onConnect: { addListener: vi.fn() }, onMessage: { addListener: (fn: typeof listeners[number]) => listeners.push(fn) } }, tabs: { onActivated: { addListener: vi.fn() }, onUpdated: { addListener: vi.fn() }, onRemoved: { addListener: vi.fn() }, query, sendMessage }, action: { setBadgeText: badgeText }, permissions: { onRemoved: { addListener: vi.fn() } }, scripting: { getRegisteredContentScripts, unregisterContentScripts }, storage: { local: { setAccessLevel, get, set }, session: { setAccessLevel: sessionAccessLevel, get: sessionGet, remove: sessionRemove } } });
  registeredScripts.push(ownedOffScript());
  await import('./index');
  const before = structuredClone(state);
  expect(await dispatch(offRequest, popup)).toEqual({ ok: false, error: 'revocation-unsafe' });
  expect(registeredScripts).toHaveLength(0);
  expect(state).toEqual(before);
});

it('Off listener attempts document cleanup independently of registration cleanup failure', async () => {
  await boot();
  const tracked = { tabId: 42, origin: 'https://merchant.test', documentId: 'doc-tracked' };
  sessionState['clearchoice.automatic.42'] = tracked;
  registeredScripts.push(ownedOffScript());
  getRegisteredContentScripts.mockRejectedValueOnce(new Error('scripting unavailable'));
  get.mockRejectedValue(new Error('policy unavailable'));
  expect(await dispatch(offRequest, popup)).toEqual({ ok: false, error: 'revocation-unsafe' });
  expect(sendMessage).toHaveBeenCalledWith(42, { type: 'CLEARCHOICE_DISABLE' }, { documentId: 'doc-tracked' });
  expect(sessionState['clearchoice.automatic.42']).toBeUndefined();
});

it('Off listener confirms successful persistence while preserving unrelated local data', async () => {
  await boot();
  state.unknown = { original: true };
  registeredScripts.push(ownedOffScript(), { id: 'unrelated', js: ['other.js'] });
  expect(await dispatch(offRequest, popup)).toMatchObject({ type: 'CLEARCHOICE_POLICY_GET', version: 1, policy: { global: 'off' } });
  expect(state.grantState).toMatchObject({ global: 'off' });
  expect(state.unknown).toEqual({ original: true });
  expect(registeredScripts.map(script => script.id)).toEqual(['unrelated']);
});

it('cleans owned registrations and warns on Off when readiness fails', async () => {
  setAccessLevel.mockRejectedValue(new Error('storage unavailable'));
  registeredScripts.push({ id: 'clearchoice-site-' + 'a'.repeat(64), matches: ['https://merchant.test/*'], js: ['content.js'] });
  registeredScripts.push({ id: 'unrelated', matches: ['https://other.test/*'], js: ['other.js'] });
  await boot();
  const before = structuredClone(state);
  const response = await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, popup);
  expect(response).toEqual({ ok: false, error: 'revocation-unsafe' });
  expect(registeredScripts.map(script => script.id)).toEqual(['unrelated']);
  expect(state).toEqual(before);
});

it.each(['CLEARCHOICE_ANALYZE', 'CLEARCHOICE_RESTORE'])('rejects unsupported local documents before injection without retaining paths: %s', async (type) => {
  await boot();
  tabGet.mockResolvedValue({ id: 42, url: 'file:///private/mock-checkout.html' });
  const before = structuredClone(state);
  set.mockClear();
  expect(await dispatch({ type }, popup)).toEqual({ ok: false, error: type === 'CLEARCHOICE_ANALYZE' ? 'local-file-unavailable' : 'request-failed' });
  expect(executeScript).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
  expect(state).toEqual(before);
  expect(set).not.toHaveBeenCalled();
});

it.each(['current', 'absent', 'stale-tab', 'navigation', 'revoke'])('enables with existing capability and target fences: %s', async (mode) => {
  await boot();
  if (mode !== 'absent') grantedOrigins.add('https://merchant.test/*');
  const before = structuredClone(state);
  let release!: () => void;
  if (mode === 'navigation' || mode === 'revoke') contains.mockImplementationOnce(() => new Promise<boolean>((resolve) => { release = () => resolve(true); }));
  if (mode === 'stale-tab') query.mockResolvedValue([{ id: 99 }]);
  const completion = dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test', tabId: 42 }, popup);
  if (mode === 'navigation' || mode === 'revoke') {
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    if (mode === 'navigation') updated[0](42, { status: 'loading' });
    else { permissionRemoved[0]({ origins: ['https://merchant.test/*'] }); grantedOrigins.clear(); }
    release();
  }
  const result = await completion;
  expect(result).toEqual(mode === 'current' ? { ok: true, enabled: true, permitted: true } : { ok: false, error: 'operation-expired' });
  expect(permissionRequest).not.toHaveBeenCalled();
  if (mode !== 'current') { expect(state).toEqual(before); expect(executeScript).not.toHaveBeenCalled(); }
});

it.each(['allow', 'deny', 'partial', 'reject', 'unknown'])('reads actual browser capability after %s without app mutations', async (outcome) => {
  await boot();
  const before = structuredClone(state);
  set.mockClear(); registerContentScripts.mockClear();
  permissionRequest.mockImplementationOnce(async () => {
    if (outcome === 'allow') { grantedOrigins.add('http://*/*'); grantedOrigins.add('https://*/*'); }
    if (outcome === 'partial') grantedOrigins.add('https://*/*');
    if (outcome === 'reject') throw new Error('Native request rejected');
    return outcome === 'allow' || outcome === 'partial';
  });
  if (outcome === 'unknown') contains.mockRejectedValue(new Error('Read unavailable'));
  const result = await dispatch({ type: 'CLEARCHOICE_BROWSER_ACCESS_REQUEST' }, popup);
  expect(permissionRequest).toHaveBeenCalledExactlyOnceWith({ origins: ['http://*/*', 'https://*/*'] });
  expect(result).toEqual({ permitted: outcome === 'unknown' ? null : outcome === 'allow' });
  expect(await dispatch({ type: 'CLEARCHOICE_BROWSER_ACCESS_STATUS' }, popup)).toEqual(result);
  expect(state).toEqual(before); expect(set).not.toHaveBeenCalled();
  expect(registerContentScripts).not.toHaveBeenCalled(); expect(executeScript).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
});

it('starts native browser request synchronously despite suspended readiness and survives popup disappearance', async () => {
  setAccessLevel.mockImplementation(() => new Promise(() => undefined));
  vi.stubGlobal('chrome', { runtime: { id: 'extension', onConnect: { addListener: vi.fn() }, onMessage: { addListener: (fn: typeof listeners[number]) => listeners.push(fn) } }, tabs: { onActivated: { addListener: (fn: typeof activated[number]) => activated.push(fn) }, onUpdated: { addListener: (fn: typeof updated[number]) => updated.push(fn) }, onRemoved: { addListener: (fn: typeof removedTabs[number]) => removedTabs.push(fn) } }, action: { setBadgeText: badgeText }, permissions: { request: permissionRequest, contains, onRemoved: { addListener: (fn: typeof permissionRemoved[number]) => permissionRemoved.push(fn) } }, storage: { local: { setAccessLevel }, session: { setAccessLevel: sessionAccessLevel } } });
  await import('./index');
  let finish!: (value: boolean) => void;
  permissionRequest.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const reply = vi.fn(() => { throw new Error('Popup closed'); });
  listeners[0]({ type: 'CLEARCHOICE_BROWSER_ACCESS_REQUEST' }, popup, reply);
  expect(permissionRequest).toHaveBeenCalledExactlyOnceWith({ origins: ['http://*/*', 'https://*/*'] });
  grantedOrigins.add('http://*/*'); grantedOrigins.add('https://*/*'); finish(true);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ permitted: true }));
  expect(await dispatch({ type: 'CLEARCHOICE_BROWSER_ACCESS_STATUS' }, popup)).toEqual({ permitted: true });
});

it('rejects browser capability requests from non-popup senders and extra keys', async () => {
  await boot();
  for (const type of ['CLEARCHOICE_BROWSER_ACCESS_REQUEST', 'CLEARCHOICE_BROWSER_ACCESS_STATUS']) {
    for (const sender of [content, { ...popup, id: 'other' }, { ...popup, url: `${popup.url}?fake` }, { ...popup, tab: { id: 42 } }])
      expect(await dispatch({ type }, sender as chrome.runtime.MessageSender)).toEqual({ ok: false, error: 'request-failed' });
    expect(await dispatch({ type, permitted: true }, popup)).toEqual({ ok: false, error: 'request-failed' });
  }
  expect(permissionRequest).not.toHaveBeenCalled();
});

it('resolves help only from the exact retained source across all 500 records', async () => {
  seedHistory(500);
  const history = state.reviewHistory as Array<{ id: string; origin: string }>;
  history[499].origin = 'https://netflix.com';
  await boot();
  const fields = { merchant: 'Unrelated label', amount: '10.00', currency: 'USD', cadence: 'monthly' };
  const created = await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING', version: 1, id: history[499].id, fields }, popup) as { subscription: { id: string } };
  const request = { type: 'CLEARCHOICE_SUBSCRIPTION_HELP', version: 1, id: created.subscription.id };
  expect(await dispatch(request, popup)).toMatchObject({ ...request, help: { kind: 'guide', destination: 'https://help.netflix.com/en/node/407', lastReviewed: '2026-09-29' } });
  expect(executeScript).not.toHaveBeenCalled(); expect(sendMessage).not.toHaveBeenCalled();
});

it.each(['deleted', 'expired', 'manual', 'missing-subscription', 'wrong-sender'])('help fails closed for %s provenance without borrowing another finding', async (mode) => {
  seedHistory(2);
  const history = state.reviewHistory as Array<{ id: string; origin: string; latestSeen: string; firstSeen: string }>;
  history[0].origin = 'https://spotify.com'; history[1].origin = 'https://netflix.com';
  await boot();
  const fields = { merchant: 'Netflix', amount: '10.00', currency: 'USD', cadence: 'monthly' };
  const created = await dispatch({ type: mode === 'manual' ? 'CLEARCHOICE_SUBSCRIPTION_CREATE' : 'CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING', version: 1, ...(mode === 'manual' ? {} : { id: history[0].id }), fields }, popup) as { subscription: { id: string } };
  if (mode === 'deleted') state.reviewHistory = [history[1]];
  if (mode === 'expired') { history[0].firstSeen = history[0].latestSeen = '2020-01-01T00:00:00.000Z'; state.retentionPolicy = 30; }
  if (mode === 'missing-subscription') state.subscriptions = [];
  const request = { type: 'CLEARCHOICE_SUBSCRIPTION_HELP', version: 1, id: created.subscription.id };
  expect(await dispatch(request, mode === 'wrong-sender' ? content : popup)).toEqual(mode === 'missing-subscription' || mode === 'wrong-sender' ? { ok: false, error: 'request-failed' } : { ...request, help: { kind: 'none' } });
  expect(executeScript).not.toHaveBeenCalled(); expect(sendMessage).not.toHaveBeenCalled();
  for (const change of [{ id: undefined }, { id: 'not found' }, { version: 2 }, { origin: 'https://netflix.com' }]) expect(await dispatch({ ...request, ...change }, popup)).toEqual({ ok: false, error: 'request-failed' });
});

it('creates a manual subscription with worker identity and lists it after worker recreation', async () => {
  seedHistory(1);
  await boot();
  const fields = { merchant: 'Acme', amount: '10.00', currency: 'USD', cadence: 'monthly', notes: 'Family plan', nextBillingDate: '2026-10-01' };
  const response = await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_CREATE', version: 1, fields }, popup) as { type: string; version: number; subscription: { id: string; createdAt: string; updatedAt: string } };
  expect(response).toMatchObject({ type: 'CLEARCHOICE_SUBSCRIPTION_CREATE', version: 1, subscription: fields });
  expect(response.subscription.id).toMatch(/^s_[a-f0-9]{32}$/);
  expect(response.subscription.createdAt).toBe(response.subscription.updatedAt);
  expect(response.subscription).not.toHaveProperty('sourceFindingId');
  expect(state.reviewHistory).toHaveLength(1);
  listeners.length = 0;
  vi.resetModules();
  await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_LIST', version: 1 }, popup)).toEqual({ type: 'CLEARCHOICE_SUBSCRIPTION_LIST', version: 1, subscriptions: [response.subscription] });
  expect(executeScript).not.toHaveBeenCalled();
});

it('updates manual fields without replacing identity, creation time or other local state', async () => {
  seedHistory(1);
  await boot();
  const fields = { merchant: 'Acme', amount: '10.00', currency: 'USD', cadence: 'monthly', notes: 'Old note' };
  const created = await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_CREATE', version: 1, fields }, popup) as { subscription: import('../shared/models').Subscription };
  const before = structuredClone(state);
  const updatedFields = { merchant: 'New merchant', amount: '20.00', currency: 'EUR', cadence: 'custom', customDescription: 'Every six weeks' };
  const result = await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_UPDATE', version: 1, id: created.subscription.id, fields: updatedFields }, popup);
  expect(result).toMatchObject({ type: 'CLEARCHOICE_SUBSCRIPTION_UPDATE', version: 1, subscription: { ...updatedFields, id: created.subscription.id, createdAt: created.subscription.createdAt } });
  expect((state.subscriptions as object[])[0]).not.toHaveProperty('notes');
  expect(state.reviewHistory).toEqual(before.reviewHistory);
  expect(state.receipts).toEqual(before.receipts);
  expect(state.retentionPolicy).toBe(before.retentionPolicy);
});

it('deletes only the explicitly selected subscription and rejects a second deletion', async () => {
  seedHistory(1);
  await boot();
  const fields = { merchant: 'Acme', amount: '10.00', currency: 'USD', cadence: 'monthly' };
  const created = await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_CREATE', version: 1, fields }, popup) as { subscription: { id: string } };
  const other = await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_CREATE', version: 1, fields }, popup) as { subscription: object };
  expect(await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_DELETE', version: 1, id: created.subscription.id }, popup)).toEqual({ type: 'CLEARCHOICE_SUBSCRIPTION_DELETE', version: 1, id: created.subscription.id });
  expect(state.subscriptions).toEqual([other.subscription]);
  expect(state.reviewHistory).toHaveLength(1);
  expect(await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_DELETE', version: 1, id: created.subscription.id }, popup)).toEqual({ ok: false, error: 'request-failed' });
});

it('rejects forged manual fields and non-popup requests without changing local records', async () => {
  seedHistory(1);
  await boot();
  const fields = { merchant: 'Acme', amount: '10.00', currency: 'USD', cadence: 'monthly' };
  const created = await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_CREATE', version: 1, fields }, popup) as { subscription: { id: string } };
  const snapshot = structuredClone(state);
  for (const changed of [{ amount: '10' }, { amount: '0.00' }, { nextBillingDate: '2026-02-30' }, { currency: 'usd' }, { notes: 'account number 123456789' }, { notes: 'https://private.test' }, { createdAt: '2026-01-01T00:00:00.000Z' }, { sourceFindingId: 'f_1' }, { notes: undefined }, { cadence: 'custom' }]) {
    for (const type of ['CLEARCHOICE_SUBSCRIPTION_CREATE', 'CLEARCHOICE_SUBSCRIPTION_UPDATE']) {
      const request = { type, version: 1, fields: { ...fields, ...changed }, ...(type.endsWith('UPDATE') ? { id: created.subscription.id } : {}) };
      expect(await dispatch(request, popup)).toEqual({ ok: false, error: 'request-failed' });
    }
  }
  for (const request of [
    { type: 'CLEARCHOICE_SUBSCRIPTION_LIST', version: 1 },
    { type: 'CLEARCHOICE_SUBSCRIPTION_CREATE', version: 1, fields },
    { type: 'CLEARCHOICE_SUBSCRIPTION_UPDATE', version: 1, id: created.subscription.id, fields },
    { type: 'CLEARCHOICE_SUBSCRIPTION_DELETE', version: 1, id: created.subscription.id },
  ]) {
    for (const sender of [content, { ...popup, url: `${popup.url}?fake=1` }, { ...popup, id: 'other' }])
      expect(await dispatch(request, sender)).toEqual({ ok: false, error: 'request-failed' });
    expect(await dispatch({ ...request, version: 2 }, popup)).toEqual({ ok: false, error: 'request-failed' });
    expect(await dispatch({ ...request, extra: 'private' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  }
  expect(state).toEqual(snapshot);
});

it('confirms a retained reviewed observation only through explicit Save and preserves provenance after restart and edit', async () => {
  seedHistory(2); await boot();
  const history = structuredClone(state.reviewHistory);
  expect(state.subscriptions).toEqual([]);
  const id = (state.reviewHistory as Array<{ id: string }>)[1].id;
  const fields = { merchant: 'User named merchant', amount: '12.00', currency: 'EUR', cadence: 'yearly' };
  const result = await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING', version: 1, id, fields }, popup) as { subscription: import('../shared/models').Subscription };
  expect(result).toMatchObject({ type: 'CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING', subscription: { ...fields, sourceFindingId: id } });
  expect(state.reviewHistory).toEqual(history);
  listeners.length = 0; vi.resetModules(); await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_LIST', version: 1 }, popup)).toMatchObject({ subscriptions: [result.subscription] });
  expect(await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_UPDATE', version: 1, id: result.subscription.id, fields: { ...fields, merchant: 'Edited' } }, popup)).toMatchObject({ subscription: { sourceFindingId: id, merchant: 'Edited' } });
});

it('does not double-write when confirmation is retried for the same finding', async () => {
  seedHistory(1); await boot();
  const id = (state.reviewHistory as Array<{ id: string }>)[0].id;
  const request = { type: 'CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING', version: 1, id, fields: { merchant: 'Acme', amount: '10.00', currency: 'USD', cadence: 'monthly' } };
  await dispatch(request, popup);
  const snapshot = structuredClone(state); const writes = set.mock.calls.length;
  expect(await dispatch(request, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(state).toEqual(snapshot); expect(set).toHaveBeenCalledTimes(writes);
});

it('rejects missing, expired, deleted, forged, surplus, unsafe and non-popup confirmation without mutation', async () => {
  seedHistory(1); await boot();
  const id = (state.reviewHistory as Array<{ id: string }>)[0].id;
  const fields = { merchant: 'Acme', amount: '10.00', currency: 'USD', cadence: 'monthly' };
  const request = { type: 'CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING', version: 1, id, fields };
  const snapshot = structuredClone(state); const writes = set.mock.calls.length;
  for (const invalid of [{ ...request, id: 'f_missing' }, { ...request, id: undefined }, { ...request, version: 2 }, { ...request, extra: true }, { ...request, fields: { ...fields, sourceFindingId: id } }, { ...request, fields: { ...fields, notes: 'https://private.test' } }, { ...request, fields: { ...fields, amount: '0.00' } }])
    expect(await dispatch(invalid, popup)).toEqual({ ok: false, error: 'request-failed' });
  for (const sender of [content, { ...popup, id: 'other' }, { ...popup, url: `${popup.url}?fake` }]) expect(await dispatch(request, sender)).toEqual({ ok: false, error: 'request-failed' });
  expect(state).toEqual(snapshot); expect(set).toHaveBeenCalledTimes(writes);
  state.retentionPolicy = 7;
  (state.reviewHistory as Array<{ latestSeen: string; firstSeen: string }>)[0].latestSeen = '2020-01-01T00:00:00.000Z';
  (state.reviewHistory as Array<{ latestSeen: string; firstSeen: string }>)[0].firstSeen = '2020-01-01T00:00:00.000Z';
  const expired = structuredClone(state);
  expect(await dispatch(request, popup)).toEqual({ ok: false, error: 'request-failed' }); expect(state).toEqual(expired);
  state.reviewHistory = []; const deleted = structuredClone(state);
  expect(await dispatch(request, popup)).toEqual({ ok: false, error: 'request-failed' }); expect(state).toEqual(deleted);
  state.reviewHistory = snapshot.reviewHistory; state.retentionPolicy = 'never';
  set.mockRejectedValueOnce(new Error('quota'));
  expect(await dispatch(request, popup)).toEqual({ ok: false, error: 'request-failed' }); expect(state).toEqual(snapshot);
});

function seedHistory(count: number) {
  const instant = new Date().toISOString();
  state.version = 1;
  state.subscriptions = [];
  state.retentionPolicy = 'never';
  state.reviewHistory = Array.from({ length: count }, (_, index) => {
    const screenedExcerpt = `Monthly plan $10.00 item ${index}`;
    return { id: `f_${index.toString(16).padStart(64, '0')}`, origin: 'https://merchant.test',
      kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt,
      opaqueFingerprint: createHash('sha256').update(`recurring-charge\0price-cadence\0${screenedExcerpt}`).digest('hex'),
      ordinal: 1, firstSeen: instant, latestSeen: instant,
      status: index % 2 ? 'reviewed' : 'needs-review' };
  });
}

it.each([101, 500])('pages all %i retained records with stable identities and global count', async (count) => {
  seedHistory(count);
  await boot();
  const collected: Array<{ id: string; status: string }> = [];
  for (let offset = 0; offset < count; offset += 100) {
    const response = await dispatch({ type: 'CLEARCHOICE_REVIEW_LIST', version: 1, offset, limit: 100 }, popup) as {
      type: string; version: number; offset: number; total: number; needsReviewCount: number;
      retentionPolicy: string; findings: Array<{ id: string; status: string }>;
    };
    expect(response).toMatchObject({ type: 'CLEARCHOICE_REVIEW_LIST', version: 1,
      offset, total: count, needsReviewCount: Math.ceil(count / 2), retentionPolicy: 'never' });
    expect(response.findings.length).toBe(Math.min(100, count - offset));
    expect(JSON.stringify(response)).not.toContain('opaqueFingerprint');
    collected.push(...response.findings);
  }
  expect(collected).toHaveLength(count);
  expect(new Set(collected.map((item) => item.id)).size).toBe(count);
  expect(collected[0].id).toBe(`f_${'0'.repeat(64)}`);
  expect(collected[0].status).toBe('needs-review');
  expect(await dispatch({ type: 'CLEARCHOICE_REVIEW_LIST', version: 1, offset: count, limit: 100 }, popup))
    .toMatchObject({ findings: [], total: count });
});

it('normalizes legacy non-structured and sensitive stored excerpts on CLEARCHOICE_REVIEW_LIST (#533)', async () => {
  const instant = new Date().toISOString();
  state.version = 1;
  state.subscriptions = [];
  state.retentionPolicy = 'never';
  const legacyText = 'Your order for Jane Doe (code K9X4M / purple-tiger-42 / AB12) renews at $19.99 per month.';
  const sensitiveText = 'Add protection $5. Password: violet-token.';
  const structuredText = 'Recurring charge detected ($19.99 per month).';
  const mismatchedText = 'Preselected paid option detected ($5).';
  state.reviewHistory = [
    {
      id: `f_${'1'.repeat(64)}`, origin: 'https://merchant.test',
      kind: 'recurring-charge', reason: 'renewal-language', screenedExcerpt: legacyText,
      opaqueFingerprint: createHash('sha256').update(`recurring-charge\0renewal-language\0${legacyText}`).digest('hex'),
      ordinal: 1, firstSeen: instant, latestSeen: instant, status: 'needs-review',
    },
    {
      id: `f_${'2'.repeat(64)}`, origin: 'https://merchant.test',
      kind: 'preselected-addon', reason: 'checked-paid-control', screenedExcerpt: sensitiveText,
      opaqueFingerprint: createHash('sha256').update(`preselected-addon\0checked-paid-control\0${sensitiveText}`).digest('hex'),
      ordinal: 1, firstSeen: instant, latestSeen: instant, status: 'needs-review',
    },
    {
      id: `f_${'3'.repeat(64)}`, origin: 'https://merchant.test',
      kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: structuredText,
      opaqueFingerprint: createHash('sha256').update(`recurring-charge\0price-cadence\0${structuredText}`).digest('hex'),
      ordinal: 1, firstSeen: instant, latestSeen: instant, status: 'needs-review',
    },
    {
      id: `f_${'4'.repeat(64)}`, origin: 'https://merchant.test',
      kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: mismatchedText,
      opaqueFingerprint: createHash('sha256').update(`recurring-charge\0price-cadence\0${mismatchedText}`).digest('hex'),
      ordinal: 1, firstSeen: instant, latestSeen: instant, status: 'needs-review',
    },
  ];
  await boot();
  const response = await dispatch({ type: 'CLEARCHOICE_REVIEW_LIST', version: 1, offset: 0, limit: 10 }, popup) as {
    findings: Array<{ id: string; screenedExcerpt: string }>;
  };
  expect(response.findings).toEqual([
    expect.objectContaining({ id: `f_${'1'.repeat(64)}`, screenedExcerpt: 'Automatic renewal language detected.' }),
    expect.objectContaining({ id: `f_${'2'.repeat(64)}`, screenedExcerpt: 'Preselected paid option detected.' }),
    expect.objectContaining({ id: `f_${'3'.repeat(64)}`, screenedExcerpt: 'Recurring charge detected ($19.99 per month).' }),
    expect.objectContaining({ id: `f_${'4'.repeat(64)}`, screenedExcerpt: 'Recurring charge detected.' }),
  ]);
  expect(JSON.stringify(response)).not.toMatch(/Jane|Doe|K9X4M|purple-tiger-42|AB12|violet-token|Preselected paid option detected \(\$5\)/i);
});

it('limits history reads and mutations to exact popup sender and request shapes', async () => {
  seedHistory(1);
  await boot();
  const id = (state.reviewHistory as Array<{ id: string }>)[0].id;
  for (const request of [
    { type: 'CLEARCHOICE_REVIEW_LIST', version: 1, offset: 0, limit: 100 },
    { type: 'CLEARCHOICE_REVIEW_MARK', version: 1, id },
    { type: 'CLEARCHOICE_REVIEW_DELETE', version: 1, id },
    { type: 'CLEARCHOICE_REVIEW_RETENTION', version: 1, policy: 7 },
  ]) {
    expect(await dispatch(request, content)).toEqual({ ok: false, error: 'request-failed' });
    expect(await dispatch(request, { ...popup, url: 'chrome-extension://extension/options.html' }))
      .toEqual({ ok: false, error: 'request-failed' });
    expect(await dispatch({ ...request, url: '/checkout' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  }
  expect(set.mock.calls.filter(([value]) => 'reviewHistory' in value)).toHaveLength(0);
});

it('marks, deletes and changes retention only after queued storage commits', async () => {
  seedHistory(2);
  await boot();
  const id = (state.reviewHistory as Array<{ id: string }>)[0].id;
  let release!: () => void;
  set.mockImplementationOnce(async (value: Record<string, unknown>) => {
    await new Promise<void>((resolve) => { release = resolve; });
    Object.assign(state, value);
  });
  const pending = dispatch({ type: 'CLEARCHOICE_REVIEW_MARK', version: 1, id }, popup);
  await vi.waitFor(() => expect(release).toBeDefined());
  const queued = dispatch({ type: 'CLEARCHOICE_REVIEW_LIST', version: 1, offset: 0, limit: 10 }, popup);
  release();
  expect(await pending).toEqual({ ok: true });
  expect(await queued).toMatchObject({ needsReviewCount: 0, findings: [expect.objectContaining({ id, status: 'reviewed' }), expect.anything()] });
  expect(await dispatch({ type: 'CLEARCHOICE_REVIEW_DELETE', version: 1, id }, popup)).toEqual({ ok: true });
  expect(await dispatch({ type: 'CLEARCHOICE_REVIEW_RETENTION', version: 1, policy: 7 }, popup)).toEqual({ ok: true });
  expect(await dispatch({ type: 'CLEARCHOICE_REVIEW_LIST', version: 1, offset: 0, limit: 10 }, popup))
    .toMatchObject({ total: 1, needsReviewCount: 0, retentionPolicy: 7 });
  expect(await dispatch({ type: 'CLEARCHOICE_REVIEW_MARK', version: 1, id }, popup))
    .toEqual({ ok: false, error: 'request-failed' });
  set.mockRejectedValueOnce(new Error('quota'));
  expect(await dispatch({ type: 'CLEARCHOICE_REVIEW_RETENTION', version: 1, policy: 90 }, popup))
    .toEqual({ ok: false, error: 'request-failed' });
  expect(state.retentionPolicy).toBe(7);
});

it('orders by latestSeen then ID and excludes expired records from count and pages', async () => {
  seedHistory(3);
  const history = state.reviewHistory as Array<{ id: string; latestSeen: string; status: string }>;
  history[2].latestSeen = new Date(Date.now() - 31 * 86_400_000).toISOString();
  history[0].latestSeen = new Date(Date.now() - 60_000).toISOString();
  history[1].latestSeen = new Date(Date.now() - 60_000).toISOString();
  // firstSeen may not exceed latestSeen in persisted records.
  for (const entry of history) (entry as typeof entry & { firstSeen: string }).firstSeen = entry.latestSeen;
  state.retentionPolicy = 30;
  await boot();
  const page = await dispatch({ type: 'CLEARCHOICE_REVIEW_LIST', version: 1, offset: 0, limit: 2 }, popup) as {
    total: number; needsReviewCount: number; findings: Array<{ id: string }>;
  };
  expect(page).toMatchObject({ total: 2, needsReviewCount: 1 });
  expect(page.findings.map((item) => item.id)).toEqual([history[0].id, history[1].id]);
  expect(state.reviewHistory).toHaveLength(2);
});

it('does not acknowledge failed mark or deletion and leaves stored history unchanged', async () => {
  seedHistory(1);
  await boot();
  const id = (state.reviewHistory as Array<{ id: string }>)[0].id;
  set.mockRejectedValueOnce(new Error('quota'));
  expect(await dispatch({ type: 'CLEARCHOICE_REVIEW_MARK', version: 1, id }, popup))
    .toEqual({ ok: false, error: 'request-failed' });
  expect((state.reviewHistory as Array<{ status: string }>)[0].status).toBe('needs-review');
  set.mockRejectedValueOnce(new Error('quota'));
  expect(await dispatch({ type: 'CLEARCHOICE_REVIEW_DELETE', version: 1, id }, popup))
    .toEqual({ ok: false, error: 'request-failed' });
  expect(state.reviewHistory).toHaveLength(1);
});
afterEach(async () => { window.dispatchEvent(new Event('pagehide')); document.body.replaceChildren(); vi.useRealTimers(); await new Promise(resolve=>setTimeout(resolve,0)); vi.restoreAllMocks(); contains.mockReset().mockImplementation(async ({ origins }: { origins: string[] }) => origins.every((origin) => grantedOrigins.has(origin))); setAccessLevel.mockReset().mockResolvedValue(undefined); permissionRequest.mockReset(); tabCreate.mockReset().mockImplementation(async (props: chrome.tabs.CreateProperties) => ({ id: 99, url: props.url })); getURL.mockReset().mockImplementation((path: string) => `chrome-extension://extension/${path}`); fetchMock.mockReset().mockImplementation(async () => new Response('{"ok":true}', { status: 202 })); installedListeners.length = 0; activated.length = 0; updated.length = 0; removedTabs.length = 0; listeners.length = 0; permissionRemoved.length = 0; registeredScripts.length = 0; grantedOrigins.clear(); for (const key of Object.keys(state)) delete state[key]; for (const key of Object.keys(sessionState)) delete sessionState[key]; vi.clearAllMocks(); executeScript.mockReset().mockResolvedValue([{ frameId: 0, documentId: 'doc-A', result: undefined }]); set.mockReset().mockImplementation(async (value: Record<string, unknown>) => { Object.assign(state, value); }); unregisterContentScripts.mockReset().mockImplementation(async ({ ids }: { ids: string[] }) => { for (const id of ids) { const index = registeredScripts.findIndex((script) => script.id === id); if (index >= 0) registeredScripts.splice(index, 1); } }); get.mockReset().mockImplementation(async () => ({ ...state })); sendMessage.mockReset().mockImplementation(async (_tab: number, message: { type: string }) => message.type === 'CLEARCHOICE_AUTO_START' ? { ok: true } : { ok: true, status: 'unsupported-context', findingCount: 0 }); query.mockReset().mockResolvedValue([{ id: 42 }]); tabGet.mockReset().mockResolvedValue({ id: 42, url: 'https://merchant.test/checkout' }); vi.resetModules(); vi.unstubAllGlobals(); });

const autoBatch = (requestId = 'auto-1') => {
  const screenedExcerpt = 'Monthly plan $10.00';
  const opaqueFingerprint = createHash('sha256').update(`recurring-charge\0price-cadence\0${screenedExcerpt}`).digest('hex');
  return { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId,
    findings: [{ version: 1, requestId, kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt, opaqueFingerprint, ordinal: 1 }] };
};
const autoRequest = (generation = 1) => ({ type: 'CLEARCHOICE_AUTO_SUBMIT', version: 1, generation, batch: autoBatch() });
const screenedAutoRequest = (generation = 1) => ({
  type: 'CLEARCHOICE_AUTO_SUBMIT', version: 1, generation,
  batch: { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 2, requestId: 'auto-1',
    findings: [{ version: 2, requestId: 'auto-1', kind: 'recurring-charge',
      reason: 'price-cadence', screenedExcerpt: 'Recurring charge detected ($10.00 per month).' }] },
});
const liveAutoRequest = (generation = 1) => ({
  type: 'CLEARCHOICE_AUTO_SUBMIT', version: 2, generation,
  batch: { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 3, requestId: 'auto-1', findings: [
    { version: 3, requestId: 'auto-1', kind: 'disclosed-fee', reason: 'stated-additional-fee', screenedExcerpt: 'Additional fee disclosed ($5).' },
    { version: 3, requestId: 'auto-1', kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Recurring charge detected ($10.00 per month).' },
  ] },
});
const pageOnlyAutoRequest = (generation = 1) => {
  const request = liveAutoRequest(generation);
  return { ...request, batch: { ...request.batch, findings: request.batch.findings.slice(0, 1) } };
};
it.each(['http://ordinary.test:8080', 'http://localhost:8080', 'http://127.0.0.1:8080', 'http://[::1]:8080', 'https://xn--bcher-kva.example', 'https://intranet'])('persists challenged automatic findings only after exact popup approval for %s', async (origin) => {
  tabGet.mockResolvedValue({ id: 42, url: `${origin}/checkout` });
  const sender = { ...content, url: `${origin}/checkout` };
  await boot();
  // Permission alone, including a browser capability broader than this origin, is not app consent.
  contains.mockResolvedValue(true);
  const before = structuredClone(state);
  expect(await dispatch(screenedAutoRequest(), sender)).toEqual({ ok: false, error: 'request-failed' });
  expect(state).toEqual(before);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin }, sender)).toEqual({ ok: false, error: 'request-failed' });
  permissionRequest.mockResolvedValue(true);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin, tabId: 42 }, popup)).toEqual({ ok: true, enabled: true, permitted: true });
  expect(permissionRequest).toHaveBeenCalledExactlyOnceWith({ origins: [`${origin}/*`] });
  expect(registeredScripts).toEqual([expect.objectContaining({ matches: [`${origin}/*`], allFrames: false })]);
  sendMessage.mockImplementation(async (_tab: number, challenge: { requestId: string; nonce: string }) => ({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: challenge.requestId, nonce: challenge.nonce }));
  expect(await dispatch(screenedAutoRequest(), sender)).toEqual({ ok: true, findingCount: 1 });
  expect(state.reviewHistory).toEqual([expect.objectContaining({ origin })]);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin }, popup)).toMatchObject({ ok: true, enabled: false });
  const revoked = structuredClone(state);
  expect(await dispatch(screenedAutoRequest(), sender)).toEqual({ ok: false, error: 'request-failed' });
  expect(state).toEqual(revoked);
  contains.mockImplementation(async ({ origins }: { origins: string[] }) => origins.every((item) => grantedOrigins.has(item)));
});

it.each(['http://ordinary.test:8081', 'https://ordinary.test:8080', 'http://sub.ordinary.test:8080'])('denies automatic effect on %s despite broad Chrome capability', async (other) => {
  const origin = 'http://ordinary.test:8080';
  tabGet.mockResolvedValue({ id: 42, url: `${origin}/checkout` });
  await boot(); contains.mockResolvedValue(true);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin }, popup)).toMatchObject({ ok: true, enabled: true });
  sendMessage.mockClear();
  tabGet.mockResolvedValue({ id: 42, url: `${other}/checkout` });
  const before = structuredClone(state);
  expect(await dispatch(screenedAutoRequest(), { ...content, url: `${other}/checkout` })).toEqual({ ok: false, error: 'request-failed' });
  expect(state).toEqual(before);
  expect(sendMessage).not.toHaveBeenCalled();
  contains.mockImplementation(async ({ origins }: { origins: string[] }) => origins.every((item) => grantedOrigins.has(item)));
});

it.each(['http://ordinary.test:8080', 'http://localhost:8080', 'http://[::1]:8080', 'https://xn--bcher-kva.example'])('keeps manual activeTab submission independent of automatic consent for %s', async (origin) => {
  tabGet.mockResolvedValue({ id: 42, url: `${origin}/checkout` });
  await boot();
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { requestId: string; nonce: string }) => {
    expect(await dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch: autoBatch(challenge.requestId) }, { ...content, url: `${origin}/checkout` })).toEqual({ ok: true, findingCount: 1 });
    return { ok: true, status: 'supported', findingCount: 1 };
  });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: true, status: 'supported', findingCount: 1 });
  expect(state.reviewHistory).toEqual([expect.objectContaining({ origin })]);
  expect(grantedOrigins.size).toBe(0); expect(registeredScripts).toEqual([]);
  expect(permissionRequest).not.toHaveBeenCalled();
});

async function enabledAuto() {
  grantedOrigins.add('https://merchant.test/*');
  await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test' }, popup)).toEqual({ ok: true, enabled: true, permitted: true });
  sendMessage.mockImplementation(async (_tab: number, challenge: { requestId: string; nonce: string }) => ({
    type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: challenge.requestId, nonce: challenge.nonce,
  }));
}

it('allows dismissal state for an opted-in automatic document even when its tab is backgrounded, but not after revoke', async () => {
  await enabledAuto();
  query.mockResolvedValue([{ id: 7 }]);
  expect(await dispatch({ type: 'CLEARCHOICE_DISMISSED_GET' }, content))
    .toEqual({ ok: true, dismissed: false });
  expect(await dispatch({ type: 'CLEARCHOICE_DISMISSED_SET', dismissed: true }, content))
    .toEqual({ ok: true });
  expect(await dispatch({ type: 'CLEARCHOICE_DISMISSED_GET' }, content))
    .toEqual({ ok: true, dismissed: true });
  grantedOrigins.clear();
  expect(await dispatch({ type: 'CLEARCHOICE_DISMISSED_GET' }, content))
    .toEqual({ ok: false, error: 'request-failed' });
});

it('returns a generation only to a live top-frame document on a permitted registered site', async () => {
  await enabledAuto();
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: true, generation: 1 });
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, { ...content, frameId: 1 }))
    .toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, { ...content, url: 'https://other.test/checkout' }))
    .toEqual({ ok: false, error: 'request-failed' });
  tabGet.mockResolvedValueOnce({ id: 42, url: 'https://other.test/checkout' });
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content))
    .toEqual({ ok: false, error: 'request-failed' });
  grantedOrigins.clear();
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content))
    .toEqual({ ok: false, error: 'request-failed' });
});

const emptyStatus = (status = 'supported-zero', generation = 1) => ({ type: 'CLEARCHOICE_AUTO_DOCUMENT_STATUS', version: 1, generation, requestId: 'status-1', status });

it.each(['supported-zero', 'unsupported-context', 'unavailable-overflow'])('clears %s only with a current-frame and exact-document live challenge', async (status) => {
  await enabledAuto();
  await dispatch(autoRequest(), content);
  badgeText.mockClear();
  // Bootstrap must not enqueue behind this challenge, even during beforeCommit.
  sendMessage.mockImplementation(async (_tab: number, challenge: { nonce: string; requestId: string }) => {
    expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: true, generation: 1 });
    return { type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: challenge.requestId, nonce: challenge.nonce };
  });
  expect(await dispatch(emptyStatus(status), content)).toEqual({ ok: true });
  expect(badgeText).toHaveBeenLastCalledWith({ tabId: 42, text: '' });
  expect(sendMessage).toHaveBeenCalledWith(42, expect.objectContaining({ requestId: 'status-1' }), { frameId: 0 });
  expect(sendMessage).toHaveBeenCalledWith(42, expect.objectContaining({ requestId: 'status-1' }), { documentId: 'doc-A' });
});

it.each(['status', 'overflow', 'submit'])('rejects an old same-origin document %s even if its exact target still replies', async (kind) => {
  await enabledAuto();
  await dispatch(autoRequest(), content);
  badgeText.mockClear();
  sendMessage.mockImplementation(async (_tab: number, challenge: { nonce: string; requestId: string }, target: { frameId?: number }) => target.frameId === 0
    ? { ok: false, error: 'request-failed' }
    : { type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: challenge.requestId, nonce: challenge.nonce });
  expect(await dispatch(kind === 'overflow' ? emptyStatus('unavailable-overflow') : kind === 'status' ? emptyStatus() : autoRequest(), content)).toEqual({ ok: false, error: 'request-failed' });
  expect(badgeText).not.toHaveBeenCalled();
});

it.each([
  { ...content, tab: { id: 7 } }, { ...content, frameId: 1 }, { ...content, id: 'spoof' }, { ...content, documentId: undefined }, { ...content, url: 'https://b.test/path' },
])('rejects an unauthorized status sender %#', async (sender) => {
  await enabledAuto();
  expect(await dispatch(emptyStatus(), sender as chrome.runtime.MessageSender)).toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch(emptyStatus('unavailable-overflow'), sender as chrome.runtime.MessageSender)).toEqual({ ok: false, error: 'request-failed' });
  expect(badgeText).not.toHaveBeenCalled();
});

it.each([{ version: 2 }, { generation: 2 }, { findingCount: 0 }, { evidence: 'private' }, { requestId: '' }])('rejects malformed or stale overflow status %# without clearing an accepted badge', async (changed) => {
  await enabledAuto();
  expect(await dispatch(autoRequest(), content)).toEqual({ ok: true, findingCount: 1 });
  badgeText.mockClear();
  expect(await dispatch({ ...emptyStatus('unavailable-overflow'), ...changed }, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(badgeText).not.toHaveBeenCalled();
});

it('rejects overflow status with a spoofed challenge nonce without clearing an accepted badge', async () => {
  await enabledAuto();
  await dispatch(autoRequest(), content);
  badgeText.mockClear();
  sendMessage.mockImplementation(async (_tab: number, challenge: { requestId: string }) => ({
    type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: challenge.requestId, nonce: 'spoofed-nonce',
  }));
  expect(await dispatch(emptyStatus('unavailable-overflow'), content)).toEqual({ ok: false, error: 'request-failed' });
  expect(badgeText).not.toHaveBeenCalled();
});

it.each(['overflow', 'revoke', 'permission'])('keeps a concurrent site B badge intact when A clears by %s', async (operation) => {
  await enabledAuto();
  const bOrigin = 'https://b.test';
  const bContent = { ...content, tab: { id: 7 }, documentId: 'doc-B', url: `${bOrigin}/checkout` } as chrome.runtime.MessageSender;
  grantedOrigins.add(`${bOrigin}/*`);
  query.mockResolvedValue([{ id: 7, url: `${bOrigin}/checkout` }]);
  tabGet.mockImplementation(async (tabId: number) => ({ id: tabId, url: tabId === 7 ? `${bOrigin}/checkout` : 'https://merchant.test/checkout' }));
  sendMessage.mockImplementation(async (_tab: number, challenge: { type: string; requestId: string; nonce: string }) => challenge.type === 'CLEARCHOICE_AUTO_START'
    ? { ok: true } : { type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: challenge.requestId, nonce: challenge.nonce });
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: bOrigin }, popup)).toMatchObject({ ok: true });
  expect(await dispatch(autoRequest(), content)).toMatchObject({ ok: true });
  expect(await dispatch({ ...autoRequest(), batch: autoBatch('b-scan') }, bContent)).toMatchObject({ ok: true });
  badgeText.mockClear();
  const historyBefore = structuredClone(state);
  if (operation === 'overflow') {
    expect(await dispatch(emptyStatus('unavailable-overflow'), content)).toEqual({ ok: true });
    expect(state).toEqual(historyBefore);
  } else if (operation === 'permission') {
    grantedOrigins.delete('https://merchant.test/*');
    permissionRemoved[0]({ origins: ['https://merchant.test/*'] });
  } else {
    query.mockResolvedValue([{ id: 42, url: 'https://merchant.test/checkout' }]);
    expect(await dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup)).toMatchObject({ ok: true, enabled: false });
  }
  await vi.waitFor(() => expect(badgeText).toHaveBeenCalledWith({ tabId: 42, text: '' }));
  expect(badgeText.mock.calls.some(([value]) => value.tabId === 7)).toBe(false);
  expect(sessionState['clearchoice.badge.7']).toMatchObject({ documentId: 'doc-B', generation: 1 });
});

it('navigation clears immediately even while an automatic challenge is blocked', async () => {
  await enabledAuto();
  await dispatch(autoRequest(), content);
  let finish!: (reply: unknown) => void;
  sendMessage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const delayed = dispatch({ ...autoRequest(), batch: autoBatch('delayed') }, content);
  await vi.waitFor(() => expect(finish).toBeDefined());
  expect(updated).toHaveLength(1);
  updated[0](42, { status: 'loading' });
  await vi.waitFor(() => expect(badgeText).toHaveBeenLastCalledWith({ tabId: 42, text: '' }));
  expect(sessionState['clearchoice.badge.42']).toBeUndefined();
  const challenge = sendMessage.mock.calls.at(-1)![1];
  finish({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: challenge.requestId, nonce: challenge.nonce });
  expect(await delayed).toEqual({ ok: false, error: 'request-failed' });
  expect(badgeText).toHaveBeenLastCalledWith({ tabId: 42, text: '' });
  expect(removedTabs).toHaveLength(1);
  removedTabs[0](42);
  await vi.waitFor(() => expect(sessionRemove).toHaveBeenCalledWith('clearchoice.document.42'));
});

it.each(['status', 'overflow', 'submit'])('revocation rejects delayed old-generation %s and cannot restore its badge', async (kind) => {
  await enabledAuto();
  await dispatch(autoRequest(), content);
  let finish!: (reply: unknown) => void;
  sendMessage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const delayed = dispatch(kind === 'overflow' ? emptyStatus('unavailable-overflow') : kind === 'status' ? emptyStatus() : { ...autoRequest(), batch: autoBatch('delayed') }, content);
  await vi.waitFor(() => expect(finish).toBeDefined());
  const challenge = sendMessage.mock.calls.at(-1)![1];
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup)).toMatchObject({ ok: true, enabled: false });
  finish({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: challenge.requestId, nonce: challenge.nonce });
  expect(await delayed).toEqual({ ok: false, error: 'request-failed' });
  expect(badgeText).toHaveBeenLastCalledWith({ tabId: 42, text: '' });
  badgeText.mockClear();
  expect(await dispatch(emptyStatus(), content)).toEqual({ ok: false, error: 'request-failed' });
  expect(badgeText).not.toHaveBeenCalled();
});

it('manual activeTab analysis sets accepted count without a host grant and clears unsupported', async () => {
  await boot();
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { requestId: string; nonce: string }) => {
    expect(await dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch: autoBatch(challenge.requestId) }, content)).toEqual({ ok: true, findingCount: 1 });
    return { ok: true, status: 'supported', findingCount: 1 };
  });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: true, status: 'supported', findingCount: 1 });
  expect(badgeText).toHaveBeenLastCalledWith({ tabId: 42, text: '1' });
  expect(grantedOrigins.size).toBe(0);
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: true, status: 'unsupported-context', findingCount: 0 });
  expect(badgeText).toHaveBeenLastCalledWith({ tabId: 42, text: '' });
});

it('places revoke clearing after a concurrently delayed browser badge set', async () => {
  await enabledAuto();
  let finish!: () => void;
  badgeText.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
  const submitting = dispatch(autoRequest(), content);
  await vi.waitFor(() => expect(finish).toBeDefined());
  const revoked = dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup);
  // Allow the popup's focus/origin checkpoints to retire the badge capture.
  await new Promise((resolve) => setTimeout(resolve, 20));
  finish();
  expect(await submitting).toEqual({ ok: false, error: 'request-failed' });
  expect(await revoked).toMatchObject({ ok: true, enabled: false });
  expect(badgeText).toHaveBeenLastCalledWith({ tabId: 42, text: '' });
  expect(sessionState['clearchoice.badge.42']).toBeUndefined();
});

it('classifies status operational failures as retryable without a success badge', async () => {
  await enabledAuto();
  sessionSet.mockRejectedValueOnce(new Error('temporary session failure'));
  expect(await dispatch(emptyStatus(), content)).toEqual({ ok: false, error: 'retryable-failure' });
  expect(badgeText).not.toHaveBeenCalled();
  expect(await dispatch(emptyStatus(), content)).toEqual({ ok: true });
});

it.each([autoRequest, screenedAutoRequest])('automatic pre-write challenges can reenter generation bootstrap without queue deadlock (%#)', async (makeRequest) => {
  await enabledAuto();
  sendMessage.mockImplementation(async (_tab: number, challenge: { requestId: string; nonce: string }) => {
    expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: true, generation: 1 });
    return { type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: challenge.requestId, nonce: challenge.nonce };
  });
  expect(await dispatch(makeRequest(), content)).toEqual({ ok: true, findingCount: 1 });
});

it('sets a badge only from accepted persisted automatic findings', async () => {
  await enabledAuto();
  expect(await dispatch(autoRequest(), content)).toEqual({ ok: true, findingCount: 1 });
  expect(badgeText).toHaveBeenLastCalledWith({ tabId: 42, text: '1' });
  expect(sessionState['clearchoice.badge.42']).toEqual({ documentId: 'doc-A', generation: 1, origin: 'https://merchant.test' });
  badgeText.mockClear();
  set.mockRejectedValueOnce(new Error('quota'));
  expect(await dispatch({ ...autoRequest(), batch: autoBatch('new-request') }, content)).toEqual({ ok: false, error: 'retryable-failure' });
  expect(badgeText).not.toHaveBeenCalled();
});

it.each([autoRequest, screenedAutoRequest])('challenges the exact automatic top document and persists only a count acknowledgement (%#)', async (makeRequest) => {
  await enabledAuto();
  expect(await dispatch(makeRequest(), content)).toEqual({ ok: true, findingCount: 1 });
  expect(sendMessage).toHaveBeenCalledWith(42, expect.objectContaining({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId: 'auto-1' }), { documentId: 'doc-A' });
  expect(state.reviewHistory).toEqual([expect.objectContaining({
    origin: 'https://merchant.test',
    screenedExcerpt: makeRequest === autoRequest ? 'Monthly plan $10.00' : 'Recurring charge detected ($10.00 per month).',
  })]);
  expect(await dispatch(makeRequest(), content)).toEqual({ ok: true, findingCount: 1 });
  expect(state.reviewHistory).toHaveLength(1);
  expect(JSON.stringify(sendMessage.mock.calls)).not.toContain('/checkout');
});

it.each([
  ['other document', { ...content, documentId: 'doc-B' }],
  ['subframe', { ...content, frameId: 1 }],
  ['other tab', { ...content, tab: { id: 7 } }],
  ['other origin', { ...content, url: 'https://other.test/checkout' }],
  ['missing document', { ...content, documentId: undefined }],
  ['untrusted extension', { ...content, id: 'other' }],
])('rejects automatic sender %s without a receipt', async (_label, forged) => {
  await enabledAuto();
  if (_label === 'other document') sendMessage.mockRejectedValueOnce(new Error('No receiving document'));
  expect(await dispatch(autoRequest(), forged as chrome.runtime.MessageSender)).toEqual({ ok: false, error: 'request-failed' });
  expect(set.mock.calls.filter(([value]) => 'receipts' in value)).toHaveLength(0);
});

it.each(['wrong nonce', 'wrong request', 'surplus', 'failed target'])('rejects %s challenge without history', async (failure) => {
  await enabledAuto();
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { nonce: string; requestId: string }) => {
    if (failure === 'failed target') throw new Error('No receiving document');
    return { type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1,
      requestId: failure === 'wrong request' ? 'other' : challenge.requestId,
      nonce: failure === 'wrong nonce' ? 'other' : challenge.nonce,
      ...(failure === 'surplus' ? { evidence: 'private' } : {}) };
  });
  expect(await dispatch(autoRequest(), content)).toEqual({ ok: false, error: 'request-failed' });
  expect(set.mock.calls.filter(([value]) => 'receipts' in value)).toHaveLength(0);
});

it.each(['extension', 'subframe', 'missing-document', 'origin', 'nonce', 'current-frame'])('v2 denies %s without history or receipt', async (failure) => {
  await enabledAuto();
  const sender = { ...content };
  if (failure === 'extension') sender.id = 'other';
  if (failure === 'subframe') sender.frameId = 1;
  if (failure === 'missing-document') sender.documentId = undefined;
  if (failure === 'origin') sender.url = 'https://other.test/checkout';
  if (failure === 'nonce') sendMessage.mockImplementationOnce(async () => ({
    type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: 'auto-1', nonce: 'forged',
  }));
  if (failure === 'current-frame') sendMessage.mockImplementation(async (_tab: number, challenge: { nonce: string; requestId: string }, target: { frameId?: number }) => ({
    type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: challenge.requestId,
    nonce: target.frameId === 0 ? 'forged' : challenge.nonce,
  }));
  expect(await dispatch(screenedAutoRequest(), sender)).toEqual({ ok: false, error: 'request-failed' });
  expect(state.reviewHistory).toEqual([]);
  expect(set.mock.calls.filter(([value]) => 'receipts' in value)).toHaveLength(0);
});

it('recovers initialization in the same worker after transient trusted-storage setup errors', async () => {
  setAccessLevel.mockRejectedValueOnce(new Error('temporary setup error'));
  await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: 'https://merchant.test' }, popup))
    .toEqual({ ok: true, enabled: false, permitted: false });
  expect(setAccessLevel).toHaveBeenCalledTimes(2);
});

it('classifies a false semantic fingerprint as nonretryable without persisting it', async () => {
  await enabledAuto();
  const altered = autoRequest();
  altered.batch.findings[0].opaqueFingerprint = 'a'.repeat(64);
  expect(await dispatch(altered, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(set.mock.calls.filter(([value]) => 'receipts' in value)).toHaveLength(0);
});

it('classifies a request ID collision as nonretryable without rewriting history', async () => {
  await enabledAuto();
  expect(await dispatch(autoRequest(), content)).toEqual({ ok: true, findingCount: 1 });
  const prior = structuredClone(state);
  const collision = autoRequest();
  collision.batch.findings[0].ordinal = 2;
  expect(await dispatch(collision, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(state).toEqual(prior);
});

it('reports exhausted review capacity as nonretryable without a partial 501st record', async () => {
  await enabledAuto();
  const requestFor = (group: number) => {
    const requestId = `auto-cap-${group}`;
    const findings = Array.from({ length: 100 }, (_, index) => {
      const screenedExcerpt = `Monthly plan $10.00 item ${group}-${index}`;
      return { version: 1, requestId, kind: 'recurring-charge', reason: 'price-cadence',
        screenedExcerpt, opaqueFingerprint: createHash('sha256').update(`recurring-charge\0price-cadence\0${screenedExcerpt}`).digest('hex'), ordinal: 1 };
    });
    return { type: 'CLEARCHOICE_AUTO_SUBMIT', version: 1, generation: 1,
      batch: { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId, findings } };
  };
  for (let group = 0; group < 5; group++) {
    expect(await dispatch(requestFor(group), content)).toEqual({ ok: true, findingCount: 100 });
  }
  const prior = structuredClone(state);
  expect(await dispatch(requestFor(5), content)).toEqual({ ok: false, error: 'request-failed' });
  expect(state).toEqual(prior);
  expect(state.reviewHistory).toHaveLength(500);
});

it('reports a transient initial grant checkpoint read failure as retryable without writing', async () => {
  await enabledAuto();
  get.mockRejectedValueOnce(new Error('temporary grant storage failure'));
  expect(await dispatch(autoRequest(), content)).toEqual({ ok: false, error: 'retryable-failure' });
  expect(sendMessage.mock.calls.filter(([, message]) => message.type === 'CLEARCHOICE_FINDINGS_CHALLENGE')).toHaveLength(0);
  expect(set.mock.calls.filter(([value]) => 'receipts' in value)).toHaveLength(0);
  expect(await dispatch(autoRequest(), content)).toEqual({ ok: true, findingCount: 1 });
});

it('identifies an unavailable worker initialization as retryable only for a valid automatic sender', async () => {
  grantedOrigins.add('https://merchant.test/*');
  setAccessLevel.mockRejectedValueOnce(new Error('temporary storage setup error'))
    .mockRejectedValueOnce(new Error('temporary storage setup error'))
    .mockRejectedValueOnce(new Error('temporary storage setup error'));
  await boot();
  expect(await dispatch(autoRequest(), content)).toEqual({ ok: false, error: 'retryable-failure' });
  expect(await dispatch(autoRequest(), { ...content, id: 'other' })).toEqual({ ok: false, error: 'request-failed' });
  expect(set.mock.calls.filter(([value]) => 'receipts' in value)).toHaveLength(0);
});

it.each([autoRequest, screenedAutoRequest, liveAutoRequest, pageOnlyAutoRequest])('rejects an in-flight automatic submission after an explicit popup revoke (%#)', async (makeRequest) => {
  await enabledAuto();
  let finishChallenge!: (reply: unknown) => void;
  sendMessage.mockImplementationOnce(() => new Promise((resolve) => { finishChallenge = resolve; }));
  const pending = dispatch(makeRequest(), content);
  await vi.waitFor(() => expect(finishChallenge).toBeDefined());
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup))
    .toMatchObject({ ok: true, enabled: false });
  const first = sendMessage.mock.calls.find(([, message]) => message.type === 'CLEARCHOICE_FINDINGS_CHALLENGE')![1];
  finishChallenge({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: first.requestId, nonce: first.nonce });
  expect(await pending).toEqual({ ok: false, error: 'request-failed' });
  expect(set.mock.calls.filter(([value]) => 'receipts' in value)).toHaveLength(0);
  expect(state.reviewHistory).toEqual([]);
});

it.each([autoRequest, screenedAutoRequest])('reports an interrupted history write as retryable without partial receipt or acknowledgement (%#)', async (makeRequest) => {
  await enabledAuto();
  const prior = structuredClone(state);
  set.mockRejectedValueOnce(new Error('temporary storage failure'));
  expect(await dispatch(makeRequest(), content)).toEqual({ ok: false, error: 'retryable-failure' });
  expect(state).toEqual(prior);
  expect(state.reviewHistory).toEqual([]);
  expect(state.receipts).toBeUndefined();
  expect(await dispatch(makeRequest(), content)).toEqual({ ok: true, findingCount: 1 });
});

it.each([autoRequest, screenedAutoRequest, liveAutoRequest, pageOnlyAutoRequest])('rejects a stale automatic generation and revoked permission (%#)', async (makeRequest) => {
  await enabledAuto();
  expect(await dispatch(makeRequest(2), content)).toEqual({ ok: false, error: 'request-failed' });
  grantedOrigins.clear();
  expect(await dispatch(makeRequest(), content)).toEqual({ ok: false, error: 'request-failed' });
  expect(set.mock.calls.filter(([value]) => 'receipts' in value)).toHaveLength(0);
});

it.each([autoRequest, screenedAutoRequest])('refuses a receipt replay when permission disappears during the second challenge (%#)', async (makeRequest) => {
  await enabledAuto();
  expect(await dispatch(makeRequest(), content)).toEqual({ ok: true, findingCount: 1 });
  const writes = set.mock.calls.filter(([value]) => 'receipts' in value).length;
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { nonce: string; requestId: string }) => {
    grantedOrigins.clear();
    return { type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: challenge.requestId, nonce: challenge.nonce };
  });
  expect(await dispatch(makeRequest(), content)).toEqual({ ok: false, error: 'request-failed' });
  expect(set.mock.calls.filter(([value]) => 'receipts' in value)).toHaveLength(writes);
});

it.each([autoRequest, screenedAutoRequest, liveAutoRequest, pageOnlyAutoRequest])('vetoes automatic commit when permission disappears during challenge (%#)', async (makeRequest) => {
  await enabledAuto();
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { nonce: string; requestId: string }) => {
    grantedOrigins.clear();
    return { type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: challenge.requestId, nonce: challenge.nonce };
  });
  expect(await dispatch(makeRequest(), content)).toEqual({ ok: false, error: 'request-failed' });
  expect(set.mock.calls.filter(([value]) => 'receipts' in value)).toHaveLength(0);
});

it.each([autoRequest, screenedAutoRequest])('vetoes automatic receipt replay when permission disappears during the queued storage read (%#)', async (makeRequest) => {
  await enabledAuto();
  expect(await dispatch(makeRequest(), content)).toEqual({ ok: true, findingCount: 1 });
  let release!: () => void;
  get.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { release = resolve; }); return { ...state }; });
  const result = dispatch(makeRequest(), content);
  await vi.waitFor(() => expect(release).toBeDefined());
  grantedOrigins.clear();
  release();
  expect(await result).toEqual({ ok: false, error: 'request-failed' });
});

it.each([autoRequest, screenedAutoRequest, liveAutoRequest])('rejects a same-origin document replacement at the queued checkpoint (%#)', async (makeRequest) => {
  await enabledAuto();
  let release!: () => void;
  get.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { release = resolve; }); return { ...state }; });
  const result = dispatch(makeRequest(), content);
  await vi.waitFor(() => expect(release).toBeDefined());
  sendMessage.mockRejectedValueOnce(new Error('No receiving document'));
  release();
  expect(await result).toEqual({ ok: false, error: 'request-failed' });
  expect(set.mock.calls.filter(([value]) => 'receipts' in value)).toHaveLength(0);
});

it.each([autoRequest, screenedAutoRequest, liveAutoRequest])('vetoes automatic commit after a document navigation during the queued storage read (%#)', async (makeRequest) => {
  await enabledAuto();
  let release!: () => void;
  get.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { release = resolve; }); return { ...state }; });
  const result = dispatch(makeRequest(), content);
  await vi.waitFor(() => expect(release).toBeDefined());
  tabGet.mockResolvedValue({ id: 42, url: 'https://other.test/checkout' });
  release();
  expect(await result).toEqual({ ok: false, error: 'request-failed' });
  expect(set.mock.calls.filter(([value]) => 'receipts' in value)).toHaveLength(0);
});

it('fails closed before enable-now injection when focus changes during top-document probe', async () => {
  grantedOrigins.add('https://merchant.test/*');
  await boot();
  let release!: (value: chrome.scripting.InjectionResult[]) => void;
  executeScript.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
  const pending = dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test' }, popup);
  await vi.waitFor(() => expect(executeScript).toHaveBeenCalledTimes(1));
  query.mockResolvedValue([{ id: 7 }]);
  release([{ frameId: 0, documentId: 'doc-A' }]);
  expect(await pending).toEqual({ ok: false, error: 'request-failed' });
  expect(executeScript).toHaveBeenCalledTimes(1);
  expect(sendMessage).not.toHaveBeenCalled();
  expect(registeredScripts).toHaveLength(0);
  expect((state.grantState as { grants: Record<string, { enabled: boolean }> }).grants['https://merchant.test'].enabled).toBe(false);
});

it('never widens a missing document target to tab-wide injection', async () => {
  grantedOrigins.add('https://merchant.test/*');
  await boot();
  executeScript.mockResolvedValueOnce([{ frameId: 1, documentId: 'other' }]);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test' }, popup))
    .toEqual({ ok: false, error: 'request-failed' });
  expect(executeScript).toHaveBeenCalledTimes(1);
  expect(sendMessage).not.toHaveBeenCalled();
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(registeredScripts).toHaveLength(0);
  expect((state.grantState as { grants: Record<string, { enabled: boolean }> }).grants['https://merchant.test'].enabled).toBe(false);
  expect(grantedOrigins.has('https://merchant.test/*')).toBe(true);
});

it('preserves a previously enabled grant when its immediate bootstrap fails', async () => {
  await enabledAuto();
  executeScript.mockRejectedValueOnce(new Error('probe unavailable'));
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test' }, popup))
    .toEqual({ ok: true, enabled: true, permitted: true });
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: true, generation: 1 });
});

it('reports unsafe rollback if both persistence and registration cleanup fail', async () => {
  grantedOrigins.add('https://merchant.test/*');
  await boot();
  executeScript.mockRejectedValueOnce(new Error('probe unavailable'));
  set.mockImplementationOnce(async (value: Record<string, unknown>) => { Object.assign(state, value); });
  set.mockRejectedValueOnce(new Error('disk failure'));
  unregisterContentScripts.mockRejectedValueOnce(new Error('unregister failure'));
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test' }, popup))
    .toEqual({ ok: false, error: 'revocation-unsafe' });
  expect(registeredScripts).toHaveLength(1);
});

it('re-enables the same document at a new generation after a missed disable', async () => {
  await enabledAuto();
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: true, generation: 1 });
  sendMessage.mockRejectedValueOnce(new Error('exact document did not receive disable'));
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup))
    .toEqual({ ok: true, enabled: false, permitted: true });
  sendMessage.mockResolvedValue({ ok: true });
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test' }, popup))
    .toEqual({ ok: true, enabled: true, permitted: true });
  expect(sendMessage).toHaveBeenCalledWith(42, { type: 'CLEARCHOICE_AUTO_START', version: 1, generation: 3 }, { documentId: 'doc-A' });
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: true, generation: 3 });
  expect(await dispatch(autoRequest(1), content)).toEqual({ ok: false, error: 'request-failed' });
});

it('revokes a recorded automatic document even when tab URL is unavailable, without touching B', async () => {
  await enabledAuto();
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: true, generation: 1 });
  expect(sessionState['clearchoice.automatic.42']).toEqual({ tabId: 42, documentId: 'doc-A', origin: 'https://merchant.test' });
  sessionState['clearchoice.automatic.7'] = { tabId: 7, documentId: 'doc-B', origin: 'https://b.test' };
  tabGet.mockResolvedValue({ id: 42 });
  // Restore a visible active A only for the popup request, then lose the URL during cleanup.
  tabGet.mockResolvedValueOnce({ id: 42, url: 'https://merchant.test/checkout' })
    .mockResolvedValueOnce({ id: 42, url: 'https://merchant.test/checkout' });
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup))
    .toMatchObject({ ok: false });
  expect(sendMessage).toHaveBeenCalledWith(42, { type: 'CLEARCHOICE_DISABLE' }, { documentId: 'doc-A' });
  expect(sendMessage).not.toHaveBeenCalledWith(7, expect.anything(), expect.anything());
  expect(sessionState['clearchoice.automatic.42']).toBeUndefined();
  expect(sessionState['clearchoice.automatic.7']).toEqual({ tabId: 7, documentId: 'doc-B', origin: 'https://b.test' });
});

it('authorizes exact active popup site before enabling; never registers on spoof or missing permission', async () => {
  await boot();
  const enable = { type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test' };
  expect(await dispatch(enable, { ...popup, url: 'chrome-extension://extension/other.html' })).toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch(enable, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(registeredScripts).toHaveLength(0);
  grantedOrigins.add('https://merchant.test/*');
  expect(await dispatch(enable, popup)).toEqual({ ok: true, enabled: true, permitted: true });
  expect(registeredScripts).toEqual([expect.objectContaining({ matches: ['https://merchant.test/*'], allFrames: false })]);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: 'https://merchant.test' }, popup)).toEqual({ ok: true, enabled: true, permitted: true });
  expect(executeScript).toHaveBeenCalledWith({ target: { tabId: 42 }, func: expect.any(Function) });
  expect(executeScript).toHaveBeenCalledWith({ target: { tabId: 42, documentIds: ['doc-A'] }, files: ['content.js'] });
  expect(sendMessage).toHaveBeenCalledWith(42, { type: 'CLEARCHOICE_AUTO_START', version: 1, generation: 1 }, { documentId: 'doc-A' });
  tabGet.mockResolvedValue({ id: 42, url: 'https://b.test/path' });
  expect(await dispatch(enable, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup)).toEqual({ ok: false, error: 'request-failed' });
});

it.each(['focus', 'navigation'])('rejects %s change during registration without saving a grant or leaving a script', async (change) => {
  grantedOrigins.add('https://merchant.test/*');
  await boot();
  let release!: () => void;
  registerContentScripts.mockImplementationOnce(async (scripts) => {
    registeredScripts.push(...scripts);
    await new Promise<void>((resolve) => { release = resolve; });
  });
  const pending = dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test' }, popup);
  await vi.waitFor(() => expect(registerContentScripts).toHaveBeenCalledTimes(1));
  if (change === 'focus') query.mockResolvedValue([{ id: 7 }]);
  else tabGet.mockResolvedValue({ id: 42, url: 'https://other.test/path' });
  release();
  expect(await pending).toEqual({ ok: false, error: 'request-failed' });
  expect(registeredScripts).toHaveLength(0);
  expect((state.grantState as { grants?: Record<string, unknown> } | undefined)?.grants?.['https://merchant.test']).toBeUndefined();
  expect((state.grantState as { sites?: Record<string, unknown> } | undefined)?.sites?.['https://merchant.test']).toBeUndefined();
  expect(set.mock.calls.filter(([value]) => 'grantState' in value).every(([value]) => !(value.grantState as { grants: Record<string, unknown> }).grants['https://merchant.test'])).toBe(true);
  expect(set.mock.calls.filter(([value]) => 'receipts' in value)).toHaveLength(0);
});

it('revokes only the active site even when another site remains registered', async () => {
  grantedOrigins.add('https://merchant.test/*');
  grantedOrigins.add('https://b.test/*');
  state.grantState = { version: 1, sites: { 'https://b.test': { enabled: true, generation: 1 } } };
  registeredScripts.push({ id: `clearchoice-site-${createHash('sha256').update('https://b.test').digest('hex')}`, matches: ['https://b.test/*'], js: ['content.js'], allFrames: false, persistAcrossSessions: true, world: 'ISOLATED' });
  await boot();
  await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test' }, popup);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup)).toEqual({ ok: true, enabled: false, permitted: true });
  expect(registeredScripts).toEqual([expect.objectContaining({ matches: ['https://b.test/*'] })]);
  expect((state.grantState as { grants: Record<string, { enabled: boolean }> }).grants['https://b.test'].enabled).toBe(true);
});

it('reports disabled status when registration is absent despite a stored enabled grant', async () => {
  grantedOrigins.add('https://merchant.test/*');
  await boot();
  await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test' }, popup);
  registeredScripts.length = 0;
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: 'https://merchant.test' }, popup)).toEqual({ ok: true, enabled: false, permitted: true });
});

it('surfaces dual storage and unregister failures as unsafe revocation, without hiding B', async () => {
  grantedOrigins.add('https://merchant.test/*');
  await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test' }, popup)).toEqual({ ok: true, enabled: true, permitted: true });
  set.mockRejectedValueOnce(new Error('quota'));
  unregisterContentScripts.mockRejectedValueOnce(new Error('script failure'));
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup)).toEqual({ ok: false, error: 'revocation-unsafe' });
  expect(registeredScripts).toHaveLength(1);
});

it('reconciles stale enabled grants on startup and listens for permission removal without changing manual Analyze', async () => {
  state.grantState = { version: 1, sites: { 'https://a.test': { enabled: true, generation: 1 } } };
  await boot();
  await vi.waitFor(() => expect((state.grantState as { sites: Record<string, { generation: number }> }).sites['https://a.test'].generation).toBe(2));
  expect(permissionRemoved).toHaveLength(1);
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: true, status: 'unsupported-context', findingCount: 0 });
});

it('handles an external permission removal event for one enabled origin', async () => {
  const origin = 'https://a.test';
  const id = `clearchoice-site-${createHash('sha256').update(origin).digest('hex')}`;
  state.grantState = { version: 1, sites: { [origin]: { enabled: true, generation: 1 } } };
  registeredScripts.push({ id, matches: [`${origin}/*`], js: ['content.js'], allFrames: false, persistAcrossSessions: true, world: 'ISOLATED' });
  grantedOrigins.add(`${origin}/*`);
  await boot();
  expect(permissionRemoved).toHaveLength(1);
  grantedOrigins.delete(`${origin}/*`);
  permissionRemoved[0]({ origins: [`${origin}/*`] });
  await vi.waitFor(() => expect((state.grantState as { sites: Record<string, { generation: number }> }).sites[origin].generation).toBe(2));
  expect(registeredScripts).toHaveLength(0);
});

it('coordinates a popup Analyze only after trusted-only storage initialization and targets the injected top document', async () => {
  await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: true, status: 'unsupported-context', findingCount: 0 });
  expect(setAccessLevel).toHaveBeenCalledWith({ accessLevel: 'TRUSTED_CONTEXTS' });
  expect(executeScript).toHaveBeenCalledWith({ target: { tabId: 42 }, files: ['content.js'] });
  expect(sendMessage).toHaveBeenCalledWith(42, expect.objectContaining({ type: 'CLEARCHOICE_ANALYZE' }), { documentId: 'doc-A' });
});

it('fails closed on storage access-level rejection without injecting or writing', async () => {
  setAccessLevel.mockRejectedValueOnce(new Error('denied')).mockRejectedValueOnce(new Error('denied'))
    .mockRejectedValueOnce(new Error('denied'));
  await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(executeScript).not.toHaveBeenCalled();
  expect(set).not.toHaveBeenCalled();
});

it('accepts only a challenged top-frame batch from the same document and returns count only', async () => {
  await boot();
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { requestId: string; nonce: string }) => {
    const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: challenge.requestId, findings: [] };
    for (const forged of [
      { ...content, documentId: 'doc-B' }, { ...content, frameId: 1 }, { ...content, tab: { id: 7 } },
    ]) {
      expect(await dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch }, forged as chrome.runtime.MessageSender)).toEqual({ ok: false, error: 'request-failed' });
    }
    expect(await dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch: { ...batch, findings: [{ evidence: 'raw' }] } }, content)).toEqual({ ok: false, error: 'request-failed' });
    expect(await dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch: { ...batch, findings: Array.from({ length: 101 }, () => ({ evidence: 'raw' })) } }, content)).toEqual({ ok: false, error: 'request-failed' });
    expect(set.mock.calls.filter(([payload]) => 'receipts' in payload)).toHaveLength(0);
    expect(await dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch }, content)).toEqual({ ok: true, findingCount: 0 });
    return { ok: true, status: 'supported', findingCount: 0 };
  });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: true, status: 'supported', findingCount: 0 });
  expect(state.reviewHistory).toEqual([]);
  expect(await dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: 'late', batch: { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: 'late', findings: [] } }, content)).toEqual({ ok: false, error: 'request-failed' });
});

it('rejects a content count that disagrees with the persisted screened batch', async () => {
  await boot();
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { requestId: string; nonce: string }) => {
    const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: challenge.requestId, findings: [] };
    expect(await dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch }, content)).toEqual({ ok: true, findingCount: 0 });
    return { ok: true, status: 'supported', findingCount: 1 };
  });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(state.reviewHistory).toEqual([]);
});

it('persists a challenged screened finding while returning only count and status to popup', async () => {
  await boot();
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { requestId: string; nonce: string }) => {
    const screenedExcerpt = 'Monthly plan $10.00';
    const opaqueFingerprint = createHash('sha256').update(`recurring-charge\0price-cadence\0${screenedExcerpt}`).digest('hex');
    const finding = { version: 1, requestId: challenge.requestId, kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt, opaqueFingerprint, ordinal: 1 };
    const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: challenge.requestId, findings: [finding] };
    const receipt = await dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch }, content);
    expect(receipt).toEqual({ ok: true, findingCount: 1 });
    return { ok: true, status: 'supported', findingCount: 1 };
  });
  const response = await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup);
  expect(response).toEqual({ ok: true, status: 'supported', findingCount: 1 });
  expect(JSON.stringify(response)).not.toContain('Monthly plan');
  expect(state.reviewHistory).toEqual([expect.objectContaining({ origin: 'https://merchant.test', screenedExcerpt: 'Monthly plan $10.00', status: 'needs-review' })]);
});

it('fails closed on corrupt dismissed storage during a challenged scan', async () => {
  await boot();
  state.dismissed = 'corrupt';
  let dismissal: unknown;
  sendMessage.mockImplementationOnce(async () => {
    dismissal = await dispatch({ type: 'CLEARCHOICE_DISMISSED_GET' }, content);
    return { ok: false, error: 'request-failed' };
  });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(dismissal).toEqual({ ok: false, error: 'request-failed' });
});

it('allows a later dismissal only from the authenticated active document', async () => {
  await boot();
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { requestId: string; nonce: string }) => {
    const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: challenge.requestId, findings: [] };
    expect(await dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch }, content)).toEqual({ ok: true, findingCount: 0 });
    expect(await dispatch({ type: 'CLEARCHOICE_DISMISSED_GET' }, content)).toEqual({ ok: true, dismissed: false });
    return { ok: true, status: 'supported', findingCount: 0 };
  });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: true, status: 'supported', findingCount: 0 });
  expect(await dispatch({ type: 'CLEARCHOICE_DISMISSED_SET', dismissed: true }, content)).toEqual({ ok: true });
  expect(state.dismissed).toBe(true);
  expect(await dispatch({ type: 'CLEARCHOICE_DISMISSED_SET', dismissed: false }, { ...content, documentId: 'doc-B' })).toEqual({ ok: false, error: 'request-failed' });
});

it('keeps an authenticated document dismissal after an MV3 worker restart', async () => {
  await boot();
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { requestId: string; nonce: string }) => {
    const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: challenge.requestId, findings: [] };
    expect(await dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch }, content)).toEqual({ ok: true, findingCount: 0 });
    return { ok: true, status: 'supported', findingCount: 0 };
  });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: true, status: 'supported', findingCount: 0 });
  listeners.length = 0;
  vi.resetModules();
  await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_DISMISSED_SET', dismissed: true }, content)).toEqual({ ok: true });
  expect(state.dismissed).toBe(true);
  for (const forged of [{ ...content, documentId: 'doc-B' }, { ...content, frameId: 1 }, { ...content, url: 'https://other.test/checkout' }]) {
    expect(await dispatch({ type: 'CLEARCHOICE_DISMISSED_SET', dismissed: false }, forged as chrome.runtime.MessageSender)).toEqual({ ok: false, error: 'request-failed' });
  }
  expect(state.dismissed).toBe(true);
  tabGet.mockResolvedValueOnce({ id: 42, url: 'https://other.test/checkout' });
  expect(await dispatch({ type: 'CLEARCHOICE_DISMISSED_SET', dismissed: false }, content)).toEqual({ ok: false, error: 'request-failed' });
  query.mockResolvedValueOnce([{ id: 7 }]);
  expect(await dispatch({ type: 'CLEARCHOICE_DISMISSED_SET', dismissed: false }, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(state.dismissed).toBe(true);
});

it('fails closed if session access cannot be restricted before injection', async () => {
  sessionAccessLevel.mockRejectedValueOnce(new Error('denied')).mockRejectedValueOnce(new Error('denied'))
    .mockRejectedValueOnce(new Error('denied'));
  await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(executeScript).not.toHaveBeenCalled();
  expect(sessionSet).not.toHaveBeenCalled();
});

it('rejects a corrupted session grant after worker restart', async () => {
  sessionState['clearchoice.document.42'] = { tabId: 42, documentId: 'doc-A', origin: 'https://merchant.test', extra: 'unsafe' };
  await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_DISMISSED_SET', dismissed: true }, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(state.dismissed).toBeUndefined();
});

it('does not let a superseded Analyze response delete or borrow the newer challenge', async () => {
  await boot();
  let releaseA!: (value: unknown) => void;
  let releaseB!: () => void;
  const submit = (challenge: { requestId: string; nonce: string }) => dispatch({
    type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce,
    batch: { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: challenge.requestId, findings: [] },
  }, content);
  sendMessage.mockImplementationOnce(() => new Promise((resolve) => { releaseA = resolve; }));
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { requestId: string; nonce: string }) => {
    await new Promise<void>((resolve) => { releaseB = resolve; });
    expect(await submit(challenge)).toEqual({ ok: true, findingCount: 0 });
    return { ok: true, status: 'supported', findingCount: 0 };
  });
  const a = dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup);
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  const b = dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup);
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
  releaseA({ ok: true, status: 'supported', findingCount: 0 });
  expect(await a).toEqual({ ok: false, error: 'request-failed' });
  releaseB();
  expect(await b).toEqual({ ok: true, status: 'supported', findingCount: 0 });
  expect(state.reviewHistory).toEqual([]);
});

it('rejects a navigation-origin change while the challenged document submits', async () => {
  await boot();
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { requestId: string; nonce: string }) => {
    const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: challenge.requestId, findings: [] };
    expect(await dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch }, { ...content, url: 'https://other.test/checkout' })).toEqual({ ok: false, error: 'request-failed' });
    query.mockResolvedValueOnce([{ id: 7 }]);
    expect(await dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch }, content)).toEqual({ ok: false, error: 'request-failed' });
    return { ok: true, status: 'supported', findingCount: 0 };
  });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(set.mock.calls.filter(([payload]) => 'receipts' in payload)).toHaveLength(0);
});

it('does not commit a challenged finding when focus switches during the queued storage read', async () => {
  await boot();
  const snapshot = structuredClone(state);
  const writes = set.mock.calls.length;
  let releaseRead!: (value: Record<string, unknown>) => void;
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { requestId: string; nonce: string }) => {
    // Defer the actual queued review snapshot, not a preceding policy checkpoint.
    get.mockImplementation(async (key: string | null) => key === null
      ? new Promise((resolve) => { releaseRead = resolve; }) : ({ ...state }));
    const screenedExcerpt = 'Monthly plan $10.00';
    const opaqueFingerprint = createHash('sha256').update(`recurring-charge\0price-cadence\0${screenedExcerpt}`).digest('hex');
    const finding = { version: 1, requestId: challenge.requestId, kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt, opaqueFingerprint, ordinal: 1 };
    const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: challenge.requestId, findings: [finding] };
    const submission = dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch }, content);
    await vi.waitFor(() => expect(releaseRead).toBeTypeOf('function'));
    query.mockResolvedValue([{ id: 7 }]);
    releaseRead({ ...state });
    expect(await submission).toEqual({ ok: false, error: 'request-failed' });
    return { ok: true, status: 'supported', findingCount: 1 };
  });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(set).toHaveBeenCalledTimes(writes);
  expect(state).toEqual(snapshot);
});

it('does not commit a challenged finding when navigation changes during the queued storage read', async () => {
  await boot();
  const writes = set.mock.calls.length;
  let releaseRead!: (value: Record<string, unknown>) => void;
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { requestId: string; nonce: string }) => {
    // Defer the actual queued review snapshot, not a preceding policy checkpoint.
    get.mockImplementation(async (key: string | null) => key === null
      ? new Promise((resolve) => { releaseRead = resolve; }) : ({ ...state }));
    const screenedExcerpt = 'Monthly plan $10.00';
    const opaqueFingerprint = createHash('sha256').update(`recurring-charge\0price-cadence\0${screenedExcerpt}`).digest('hex');
    const finding = { version: 1, requestId: challenge.requestId, kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt, opaqueFingerprint, ordinal: 1 };
    const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: challenge.requestId, findings: [finding] };
    const submission = dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch }, content);
    await vi.waitFor(() => expect(releaseRead).toBeTypeOf('function'));
    tabGet.mockResolvedValue({ id: 42, url: 'https://other.test/checkout' });
    releaseRead({ ...state });
    expect(await submission).toEqual({ ok: false, error: 'request-failed' });
    return { ok: true, status: 'supported', findingCount: 1 };
  });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(set).toHaveBeenCalledTimes(writes);
});

it.each(['Cannot access a PDF document.', 'The extensions gallery cannot be scripted.', 'script failed'])('reports restricted and generic injection failures without messaging: %s', async (reason) => {
  await boot();
  executeScript.mockRejectedValueOnce(new Error(reason));
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: reason === 'script failed' ? 'injection-failed' : 'restricted-page' });
  expect(sendMessage).not.toHaveBeenCalled();
});

it('does not inject when focus switches after the initial active-tab lookup', async () => {
  await boot();
  query.mockResolvedValueOnce([{ id: 42 }]).mockResolvedValueOnce([{ id: 7 }]);
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(executeScript).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
});

it('does not message an injected document when focus switches while injection is unresolved', async () => {
  await boot();
  let releaseInjection!: (value: chrome.scripting.InjectionResult[]) => void;
  executeScript.mockImplementationOnce(() => new Promise((resolve) => { releaseInjection = resolve; }));
  const analysis = dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup);
  await vi.waitFor(() => expect(executeScript).toHaveBeenCalledTimes(1));
  query.mockResolvedValue([{ id: 7 }]);
  releaseInjection([{ frameId: 0, documentId: 'doc-A', result: undefined }]);
  expect(await analysis).toEqual({ ok: false, error: 'request-failed' });
  expect(sendMessage).not.toHaveBeenCalled();
});

it('rejects a switched tab and absent top-document injection result', async () => {
  await boot();
  executeScript.mockResolvedValueOnce([{ frameId: 1, documentId: 'other' }]);
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(sendMessage).not.toHaveBeenCalled();
  query.mockResolvedValueOnce([{ id: 42 }]).mockResolvedValueOnce([{ id: 42 }]).mockResolvedValueOnce([{ id: 7 }]);
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(sendMessage).not.toHaveBeenCalled();
});

const ownedEnable = { type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin: 'https://merchant.test', tabId: 42 };
it('requests synchronously and completes durable enable after the popup response channel closes (mocked lifecycle)', async () => {
  await boot();
  let allow!: (allowed: boolean) => void;
  permissionRequest.mockImplementation(() => new Promise((resolve) => { allow = resolve; }));
  const reply = vi.fn(() => { throw new Error('Popup closed'); });
  listeners[0](ownedEnable, popup, reply);
  expect(permissionRequest).toHaveBeenCalledExactlyOnceWith({ origins: ['https://merchant.test/*'] });
  expect(registerContentScripts).not.toHaveBeenCalled();
  grantedOrigins.add('https://merchant.test/*');
  allow(true);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true, enabled: true, permitted: true }));
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: ownedEnable.origin }, popup)).toEqual({ ok: true, enabled: true, permitted: true });
  expect(registerContentScripts).toHaveBeenCalledTimes(1);
});

it.each(['false', 'reject', 'throw'])('owned permission %s enables nothing even when contains is true', async (mode) => {
  await boot();
  grantedOrigins.add('https://merchant.test/*');
  permissionRequest.mockImplementation(() => {
    if (mode === 'throw') throw new Error('gesture refused');
    return mode === 'false' ? Promise.resolve(false) : Promise.reject(new Error('request refused'));
  });
  expect(await dispatch(ownedEnable, popup)).toEqual({ ok: false, error: mode === 'false' ? 'permission-denied' : 'request-failed' });
  expect(registerContentScripts).not.toHaveBeenCalled();
  expect(executeScript).not.toHaveBeenCalled();
});

it('accepts already-approved permission without needing an onAdded event', async () => {
  await boot();
  grantedOrigins.add('https://merchant.test/*');
  permissionRequest.mockResolvedValue(true);
  expect(await dispatch(ownedEnable, popup)).toEqual({ ok: true, enabled: true, permitted: true });
  expect(sendMessage).toHaveBeenCalledWith(42, { type: 'CLEARCHOICE_AUTO_START', version: 1, generation: 1 }, { documentId: 'doc-A' });
});

it('rejects spoofed popup senders and malformed owned requests before requesting permission', async () => {
  await boot();
  for (const sender of [content, { ...popup, id: 'other' }, { ...popup, url: popup.url + '?fake' }, { ...popup, tab: { id: 42 } }])
    expect(await dispatch(ownedEnable, sender as chrome.runtime.MessageSender)).toEqual({ ok: false, error: 'request-failed' });
  for (const change of [{ tabId: -1 }, { tabId: 1.5 }, { tabId: '42' }, { tabId: undefined }, { origin: 'https://Merchant.test' }, { origin: 'https://merchant.test/' }, { origin: 'file:///checkout' }, { origin: 'https://merchant.test/path' }, { extra: true }])
    expect(await dispatch({ ...ownedEnable, ...change }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(permissionRequest).not.toHaveBeenCalled();
});

it.each(['reload', 'away-back', 'activation', 'close', 'revoke', 'permission-removal', 'expiry'])('invalidates owned prompt synchronously on %s', async (event) => {
  await boot();
  let allow!: (allowed: boolean) => void;
  permissionRequest.mockImplementation(() => new Promise((resolve) => { allow = resolve; }));
  const result = dispatch(ownedEnable, popup);
  let revoke: Promise<unknown> | undefined;
  if (event === 'reload') updated[0](42, { status: 'loading' });
  if (event === 'away-back') { updated[0](42, { url: 'https://other.test' }); updated[0](42, { url: 'https://merchant.test' }); }
  if (event === 'activation') { activated[0]({ tabId: 7, windowId: 1 }); activated[0]({ tabId: 42, windowId: 1 }); }
  if (event === 'close') removedTabs[0](42);
  if (event === 'revoke') revoke = dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: ownedEnable.origin }, popup);
  if (event === 'permission-removal') permissionRemoved[0]({ origins: ['https://merchant.test/*'] });
  const now = Date.now();
  const clock = event === 'expiry' ? vi.spyOn(Date, 'now').mockReturnValue(now + 120_001) : undefined;
  grantedOrigins.add('https://merchant.test/*');
  allow(true);
  expect(await result).toEqual({ ok: false, error: 'operation-expired' });
  clock?.mockRestore();
  await revoke;
  expect(registerContentScripts).not.toHaveBeenCalled();
  expect(executeScript).not.toHaveBeenCalled();
});

it('supersedes an old prompt by operation identity and registers only the latest attempt', async () => {
  await boot();
  const allow: Array<(value: boolean) => void> = [];
  permissionRequest.mockImplementation(() => new Promise((resolve) => { allow.push(resolve); }));
  const old = dispatch(ownedEnable, popup);
  const latest = dispatch(ownedEnable, popup);
  grantedOrigins.add('https://merchant.test/*');
  allow[1](true);
  expect(await latest).toMatchObject({ ok: true });
  allow[0](true);
  expect(await old).toEqual({ ok: false, error: 'operation-expired' });
  expect(registerContentScripts).toHaveBeenCalledTimes(1);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: ownedEnable.origin }, popup)).toMatchObject({ enabled: true });
});

it.each(['registration', 'probe', 'injection', 'start'])('cancels owned enable on revoke during %s and rolls back its generation', async (stage) => {
  await boot();
  grantedOrigins.add('https://merchant.test/*'); permissionRequest.mockResolvedValue(true);
  let release!: () => void;
  const pause = () => new Promise<void>((resolve) => { release = resolve; });
  if (stage === 'registration') registerContentScripts.mockImplementationOnce(async (scripts) => { await pause(); registeredScripts.push(...scripts); });
  if (stage === 'probe') executeScript.mockImplementationOnce(async () => { await pause(); return [{ frameId: 0, documentId: 'doc-A' }]; });
  if (stage === 'injection') executeScript.mockResolvedValueOnce([{ frameId: 0, documentId: 'doc-A' }]).mockImplementationOnce(async () => { await pause(); return []; });
  if (stage === 'start') sendMessage.mockImplementationOnce(async () => { await pause(); return { ok: true }; });
  const result = dispatch(ownedEnable, popup);
  await vi.waitFor(() => expect(release).toBeDefined());
  const revoked = dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: ownedEnable.origin }, popup);
  release();
  expect(await result).toMatchObject({ ok: false });
  await revoked;
  expect(registeredScripts).toHaveLength(0);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: ownedEnable.origin }, popup)).toMatchObject({ enabled: false });
});

it('does not infer consent from unrelated events or an approved permission at worker startup', async () => {
  grantedOrigins.add('https://merchant.test/*');
  await boot();
  permissionRemoved[0]({ origins: ['https://unrelated.test/*'] });
  updated[0](42, { status: 'complete' });
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: ownedEnable.origin }, popup)).toMatchObject({ enabled: false, permitted: true });
  expect(registerContentScripts).not.toHaveBeenCalled();
  expect(permissionRequest).not.toHaveBeenCalled();
});

it('keeps a newer enable durable when a superseded bootstrap rolls back the same origin', async () => {
  await boot(); grantedOrigins.add('https://merchant.test/*'); permissionRequest.mockResolvedValue(true);
  let release!: () => void;
  executeScript.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { release = resolve; }); return [{ frameId: 0, documentId: 'doc-A' }]; });
  const old = dispatch(ownedEnable, popup);
  await vi.waitFor(() => expect(release).toBeDefined());
  const latest = dispatch(ownedEnable, popup);
  // Give the newer operation a chance to encounter the old in-flight grant.
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  expect(await old).toMatchObject({ ok: false });
  expect(await latest).toEqual({ ok: true, enabled: true, permitted: true });
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: ownedEnable.origin }, popup)).toMatchObject({ enabled: true });
});

it.each(['registration', 'storage', 'rollback'])('owned enable reports %s failure without claiming success', async (stage) => {
  await boot(); grantedOrigins.add('https://merchant.test/*'); permissionRequest.mockResolvedValue(true);
  if (stage === 'registration') registerContentScripts.mockRejectedValueOnce(new Error('registration failed'));
  if (stage === 'storage') set.mockRejectedValueOnce(new Error('write failed'));
  if (stage === 'rollback') {
    executeScript.mockRejectedValueOnce(new Error('probe failed'));
    set.mockImplementationOnce(async (value) => { Object.assign(state, value); }).mockRejectedValueOnce(new Error('rollback write failed'));
    unregisterContentScripts.mockRejectedValueOnce(new Error('rollback unregister failed'));
  }
  expect(await dispatch(ownedEnable, popup)).toEqual({ ok: false, error: stage === 'rollback' ? 'revocation-unsafe' : 'request-failed' });
  if (stage !== 'rollback') expect(registeredScripts).toHaveLength(0);
  expect(grantedOrigins.has('https://merchant.test/*')).toBe(true);
});

it.each(['probe', 'injection', 'start'])('rolls back owned enable on same-origin reload during %s', async (stage) => {
  await boot(); grantedOrigins.add('https://merchant.test/*'); permissionRequest.mockResolvedValue(true);
  let release!: () => void;
  const pause = () => new Promise<void>((resolve) => { release = resolve; });
  if (stage === 'probe') executeScript.mockImplementationOnce(async () => { await pause(); return [{ frameId: 0, documentId: 'doc-A' }]; });
  if (stage === 'injection') executeScript.mockResolvedValueOnce([{ frameId: 0, documentId: 'doc-A' }]).mockImplementationOnce(async () => { await pause(); return []; });
  if (stage === 'start') sendMessage.mockImplementationOnce(async () => { await pause(); return { ok: true }; });
  const result = dispatch(ownedEnable, popup);
  await vi.waitFor(() => expect(release).toBeDefined());
  updated[0](42, { status: 'loading' }); release();
  expect(await result).toEqual({ ok: false, error: 'request-failed' });
  expect(registeredScripts).toHaveLength(0);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: ownedEnable.origin }, popup)).toMatchObject({ enabled: false });
});

it('bounds pending consent and evicts the oldest attempt without enabling it', async () => {
  await boot();
  const allow: Array<(value: boolean) => void> = [];
  permissionRequest.mockImplementation(() => new Promise((resolve) => { allow.push(resolve); }));
  const results = Array.from({ length: 33 }, (_, index) => dispatch({ ...ownedEnable, tabId: index + 1 }, popup));
  allow[0](true);
  expect(await results[0]).toEqual({ ok: false, error: 'operation-expired' });
  allow.slice(1).forEach((resolve) => resolve(false)); await Promise.all(results);
  expect(registerContentScripts).not.toHaveBeenCalled();
});

it('recreated worker does not replay abandoned consent even if browser permission remains (mocked termination)', async () => {
  await boot();
  permissionRequest.mockImplementation(() => new Promise(() => { /* Old worker is discarded, not resumed. */ }));
  listeners[0](ownedEnable, popup, vi.fn());
  expect(permissionRequest).toHaveBeenCalledTimes(1);
  grantedOrigins.add('https://merchant.test/*');
  listeners.length = 0; vi.resetModules(); await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: ownedEnable.origin }, popup)).toMatchObject({ enabled: false, permitted: true });
  expect(registerContentScripts).not.toHaveBeenCalled();
  expect(state).not.toHaveProperty('pendingIntent');
  expect(sessionState).toEqual({});
});

it('independently checks exact permission and original active tab after a true result', async () => {
  await boot(); permissionRequest.mockResolvedValue(true);
  expect(await dispatch(ownedEnable, popup)).toEqual({ ok: false, error: 'operation-expired' });
  grantedOrigins.add('https://merchant.test/*');
  query.mockResolvedValue([{ id: 7 }]);
  expect(await dispatch(ownedEnable, popup)).toEqual({ ok: false, error: 'operation-expired' });
  query.mockResolvedValue([{ id: 42 }]); tabGet.mockResolvedValue({ id: 42, url: 'https://other.test' });
  expect(await dispatch(ownedEnable, popup)).toEqual({ ok: false, error: 'operation-expired' });
  expect(registerContentScripts).not.toHaveBeenCalled(); expect(executeScript).not.toHaveBeenCalled();
});

// Deliberately never resolve the discarded worker's probe: only durable state survives.
it.each([true, false])('retires unfinished persisted enable on worker recreation (reload=%s)', async (reload) => {
  await boot(); grantedOrigins.add('https://merchant.test/*'); permissionRequest.mockResolvedValue(true);
  let probing = false;
  executeScript.mockImplementationOnce(() => { probing = true; return new Promise(() => {}); });
  listeners[0](ownedEnable, popup, vi.fn());
  await vi.waitFor(() => expect(probing).toBe(true));
  expect(state.grantState).toMatchObject({ grants: { [ownedEnable.origin]: { enabled: true } } });
  if (reload) {
    updated[0](42, { status: 'loading' });
    // The paused probe cannot perform rollback; cancellation alone must veto scans.
    expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
  }
  listeners.length = 0; activated.length = 0; updated.length = 0; removedTabs.length = 0; permissionRemoved.length = 0;
  for (const key of Object.keys(sessionState)) delete sessionState[key];
  vi.resetModules(); await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: ownedEnable.origin }, popup)).toMatchObject({ enabled: false, permitted: true });
  expect(registeredScripts).toHaveLength(0);
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
});

it('preserves a completed owned enable across worker recreation and failed redundant bootstrap', async () => {
  await boot(); grantedOrigins.add('https://merchant.test/*'); permissionRequest.mockResolvedValue(true);
  expect(await dispatch(ownedEnable, popup)).toMatchObject({ ok: true, enabled: true });
  const completed = structuredClone(state.grantState);
  listeners.length = 0; activated.length = 0; updated.length = 0; removedTabs.length = 0; permissionRemoved.length = 0;
  vi.resetModules(); await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: ownedEnable.origin }, popup)).toMatchObject({ enabled: true });
  executeScript.mockRejectedValueOnce(new Error('probe failed'));
  expect(await dispatch(ownedEnable, popup)).toMatchObject({ ok: true, enabled: true });
  expect(state.grantState).toEqual(completed);
});

it('preserves prior completed consent when a redundant bootstrap worker is terminated', async () => {
  await boot(); grantedOrigins.add('https://merchant.test/*'); permissionRequest.mockResolvedValue(true);
  expect(await dispatch(ownedEnable, popup)).toMatchObject({ enabled: true });
  const completed = structuredClone(state.grantState);
  let probing = false;
  executeScript.mockImplementationOnce(() => { probing = true; return new Promise(() => {}); });
  listeners[0](ownedEnable, popup, vi.fn());
  await vi.waitFor(() => expect(probing).toBe(true));
  updated[0](42, { status: 'loading' });
  listeners.length = 0; activated.length = 0; updated.length = 0; removedTabs.length = 0; permissionRemoved.length = 0;
  vi.resetModules(); await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: ownedEnable.origin }, popup)).toMatchObject({ enabled: true });
  expect(state.grantState).toEqual(completed);
  expect(registeredScripts).toHaveLength(1);
});

it.each(['off', 'exclude'] as const)('policy runtime: manual pending scans cannot commit after %s during their queued snapshot', async (denial) => {
  await boot();
  let release!: () => void;
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { requestId: string; nonce: string }) => {
    get.mockImplementation(async (key: string | null) => {
      if (key === null) await new Promise<void>((resolve) => { release = resolve; });
      return structuredClone(state);
    });
    const submission = dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch: autoBatch(challenge.requestId) }, content);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const denied = dispatch(denial === 'off' ? { type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }
      : { type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup);
    release();
    expect(await submission).toEqual({ ok: false, error: 'request-failed' });
    await denied;
    return { ok: true, status: 'supported', findingCount: 1 };
  });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(state.reviewHistory).toEqual([]); expect(state.receipts).toBeUndefined();
  expect(sendMessage).toHaveBeenCalledWith(42, { type: 'CLEARCHOICE_DISABLE' }, { documentId: 'doc-A' });
});

it.each(['off', 'exclude'] as const)('policy runtime: deferred fresh and replay writes lose authority immediately on %s', async (denial) => {
  await enabledAuto();
  const request = autoRequest();
  expect(await dispatch(request, content)).toEqual({ ok: true, findingCount: 1 });
  const retained = structuredClone({ reviewHistory: state.reviewHistory, receipts: state.receipts });
  for (const replay of [true, false]) {
    // Re-enable deliberately for the independent fresh/replay boundary.
    if (!replay) {
      if (denial === 'off') expect(await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'on' }, popup)).toMatchObject({ policy: { global: 'on' } });
      sendMessage.mockImplementation(async (_tab: number, message: { type: string; requestId: string; nonce: string }) => message.type === 'CLEARCHOICE_AUTO_START' ? { ok: true }
        : { type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: message.requestId, nonce: message.nonce });
      expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test' }, popup)).toMatchObject({ enabled: true });
    }
    const generation = (await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content) as { generation: number }).generation;
    let release!: () => void;
    get.mockImplementation(async (key: string | null) => {
      if (key === null) await new Promise<void>((resolve) => { release = resolve; });
      return structuredClone(state);
    });
    const incoming = replay ? { ...request, generation } : { ...autoRequest(generation), batch: autoBatch('policy-new') };
    const pendingScan = dispatch(incoming, content);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const denied = dispatch(denial === 'off' ? { type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }
      : { type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup);
    // Authority is already vetoed even though its queued durable write cannot run yet.
    expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
    release();
    expect(await pendingScan).toEqual({ ok: false, error: 'request-failed' });
    await denied;
    expect({ reviewHistory: state.reviewHistory, receipts: state.receipts }).toEqual(retained);
    get.mockImplementation(async () => ({ ...state }));
  }
});

it('policy runtime: Off also refuses restricted-page injection and manual work with no canonical origin', async () => {
  await boot();
  await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, popup);
  tabGet.mockResolvedValue({ id: 42, url: 'chrome://settings' });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(executeScript).not.toHaveBeenCalled();
});

it('policy runtime: a manual badge cannot publish old-generation work after an awaited session write', async () => {
  await boot();
  let release!: () => void;
  sessionSet.mockImplementationOnce(async (value: Record<string, unknown>) => {
    await new Promise<void>((resolve) => { release = resolve; }); Object.assign(sessionState, value);
  });
  sendMessage.mockImplementationOnce(async (_tab: number, challenge: { requestId: string; nonce: string }) => {
    expect(await dispatch({ type: 'CLEARCHOICE_SUBMIT', nonce: challenge.nonce, batch: autoBatch(challenge.requestId) }, content)).toEqual({ ok: true, findingCount: 1 });
    return { ok: true, status: 'supported', findingCount: 1 };
  });
  const scan = dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup);
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  expect(await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, futureSites: 'approve' }, popup)).toMatchObject({ policy: { futureSites: 'approve' } });
  release(); expect(await scan).toEqual({ ok: false, error: 'request-failed' });
  expect(badgeText.mock.calls.some(([value]) => value.text === '1')).toBe(false);
});

it('policy runtime: failed Off persistence discloses unconfirmed durability and keeps memory veto', async () => {
  await enabledAuto();
  set.mockRejectedValueOnce(new Error('disk failure'));
  unregisterContentScripts.mockRejectedValueOnce(new Error('cleanup failure'));
  expect(await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, popup)).toEqual({ ok: false, error: 'revocation-unsafe' });
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
});

it('policy runtime: Off blocks manual and site Enable without requesting browser capability', async () => {
  await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, popup)).toMatchObject({ type: 'CLEARCHOICE_POLICY_GET', version: 1, policy: { global: 'off' } });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin: 'https://merchant.test', tabId: 42 }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, futureSites: 'approve' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(permissionRequest).not.toHaveBeenCalled(); expect(executeScript).not.toHaveBeenCalled();
  expect(state.grantState).toMatchObject({ global: 'off', futureSites: 'ask' });
  expect(await dispatch({ type: 'CLEARCHOICE_REVIEW_LIST', version: 1, offset: 0, limit: 10 }, popup)).toMatchObject({ total: 0 });
});

it.each(['complete', 'activation'] as const)('policy runtime: unattended %s enrolls an exact port and saves an authorized observation', async (event) => {
  await boot();
  await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'on' }, popup);
  await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, futureSites: 'approve' }, popup);
  const origin = 'http://merchant.test:8080';
  tabGet.mockResolvedValue({ id: 42, url: `${origin}/checkout` });
  grantedOrigins.add(`${origin}/*`);
  if (event === 'complete') { query.mockResolvedValue([{ id: 7 }]); updated[0](42, { status: 'complete' }); }
  else activated[0]({ tabId: 42, windowId: 1 });
  await vi.waitFor(() => expect((state.grantState as { grants: Record<string, object> }).grants[origin]).toEqual({ enabled: true, generation: 1 }));
  sendMessage.mockImplementation(async (_tab: number, message: { requestId: string; nonce: string }) => ({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: message.requestId, nonce: message.nonce }));
  expect(await dispatch(screenedAutoRequest(), { ...content, url: `${origin}/checkout` })).toEqual({ ok: true, findingCount: 1 });
  expect(state.reviewHistory).toEqual([expect.objectContaining({ origin })]);
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, { ...content, url: 'http://merchant.test:8081/checkout' })).toEqual({ ok: false, error: 'request-failed' });
  expect(permissionRequest).not.toHaveBeenCalled();
});

it.each(['navigation', 'off'] as const)('policy runtime: unattended owner is cancelled during bootstrap by %s', async (denial) => {
  await boot(); grantedOrigins.add('https://merchant.test/*');
  await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'on' }, popup);
  await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, futureSites: 'approve' }, popup);
  let release!: () => void;
  executeScript.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => { release = resolve; });
    return [{ frameId: 0, documentId: 'doc-A' }];
  });
  updated[0](42, { status: 'complete' });
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  expect(state.grantState).toMatchObject({ grants: { 'https://merchant.test': { enabled: true, provisional: true } } });
  if (denial === 'navigation') updated[0](42, { status: 'loading' });
  else await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, popup);
  release();
  await vi.waitFor(() => expect(state.grantState).toMatchObject({ grants: { 'https://merchant.test': { enabled: false } }, sites: { 'https://merchant.test': { decision: 'legacy-blocked' } } }));
  expect(registeredScripts).toHaveLength(0);
  expect(executeScript).toHaveBeenCalledTimes(1);
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
  listeners.length = 0; activated.length = 0; updated.length = 0; removedTabs.length = 0; permissionRemoved.length = 0;
  vi.resetModules(); await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
});

it('policy runtime: future opt-in with absent Chrome capability never injects or grants', async () => {
  await boot();
  await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'on' }, popup);
  await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, futureSites: 'approve' }, popup);
  contains.mockClear(); updated[0](42, { status: 'complete' });
  await vi.waitFor(() => expect(contains).toHaveBeenCalled());
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(executeScript).not.toHaveBeenCalled(); expect(permissionRequest).not.toHaveBeenCalled();
  expect(state.grantState).toMatchObject({ grants: {}, sites: {} });
});

it('policy runtime: worker navigation enrolls future sites only after opt-in and preserves exact exclusions after restart', async () => {
  await boot(); grantedOrigins.add('https://merchant.test/*');
  updated[0](42, { status: 'complete' });
  await dispatch({ type: 'INVALID' }, popup);
  expect(executeScript).not.toHaveBeenCalled();
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'on' }, popup)).toMatchObject({ policy: { global: 'on' } });
  expect(await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, futureSites: 'approve' }, popup)).toMatchObject({ policy: { futureSites: 'approve' } });
  updated[0](42, { status: 'complete' });
  await vi.waitFor(() => expect(state.grantState).toMatchObject({ grants: { 'https://merchant.test': { enabled: true, generation: 1 } } }));
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith(42, { type: 'CLEARCHOICE_AUTO_START', version: 1, generation: 1 }, { documentId: 'doc-A' }));
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toMatchObject({ ok: true, generation: 1 });
  expect(permissionRequest).not.toHaveBeenCalled();
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup)).toMatchObject({ enabled: false });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  listeners.length = 0; activated.length = 0; updated.length = 0; removedTabs.length = 0; permissionRemoved.length = 0;
  vi.resetModules(); await boot(); executeScript.mockClear();
  updated[0](42, { status: 'complete' }); await dispatch({ type: 'INVALID' }, popup);
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(executeScript).not.toHaveBeenCalled();
  expect(state.grantState).toMatchObject({ sites: { 'https://merchant.test': { decision: 'exclude' } } });
});

it('policy runtime: content cannot change policy or enroll a new origin despite browser capability', async () => {
  await boot(); contains.mockResolvedValue(true);
  const before = structuredClone(state);
  for (const request of [{ type: 'CLEARCHOICE_POLICY_GET', version: 1 }, { type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'on' }, { type: 'CLEARCHOICE_POLICY_SET', version: 1, futureSites: 'approve' }, { type: 'CLEARCHOICE_AUTO_STATUS' }]) {
    expect(await dispatch(request, content)).toEqual({ ok: false, error: 'request-failed' });
  }
  expect(state).toEqual(before); expect(executeScript).not.toHaveBeenCalled();
});

it.each(['loading', 'activation'])('rejects cancellation during the exact completion write (%s)', async (event) => {
  await boot(); grantedOrigins.add('https://merchant.test/*'); permissionRequest.mockResolvedValue(true);
  let release!: () => void;
  set.mockImplementation(async (value: Record<string, unknown>) => {
    const next = value.grantState as { grants?: Record<string, object> } | undefined;
    const previous = state.grantState as { grants?: Record<string, { provisional?: boolean }> } | undefined;
    const grant = next?.grants?.[ownedEnable.origin];
    if (previous?.grants?.[ownedEnable.origin]?.provisional === true && grant
      && Object.keys(grant).length === 2 && 'enabled' in grant && grant.enabled === true) {
      await new Promise<void>((resolve) => { release = resolve; });
    }
    Object.assign(state, structuredClone(value));
  });
  const result = dispatch(ownedEnable, popup);
  await vi.waitFor(() => expect(release).toBeDefined());
  if (event === 'loading') updated[0](42, { status: 'loading' });
  else activated[0]({ tabId: 7, windowId: 1 });
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
  release();
  expect(await result).toEqual({ ok: false, error: 'request-failed' });
  expect(state.grantState).toMatchObject({ grants: { [ownedEnable.origin]: { enabled: false, generation: 2 } } });
  expect(registeredScripts).toHaveLength(0);
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
  listeners.length = 0; activated.length = 0; updated.length = 0; removedTabs.length = 0; permissionRemoved.length = 0;
  vi.resetModules(); await boot();
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: ownedEnable.origin }, popup)).toMatchObject({ enabled: false });
});

it('REVIEW failed exclusion write without prior grant must disclose restart unsafety', async () => {
  await boot(); grantedOrigins.add('https://merchant.test/*');
  await dispatch({type:'CLEARCHOICE_POLICY_SET',version:1,global:'on'},popup);
  await dispatch({type:'CLEARCHOICE_POLICY_SET',version:1,futureSites:'approve'},popup);
  set.mockRejectedValueOnce(new Error('disk failure'));
  const revoked = await dispatch({type:'CLEARCHOICE_SITE_REVOKE',origin:'https://merchant.test'},popup);
  console.log('REVIEW revoke response', JSON.stringify(revoked));
  expect(await dispatch({type:'CLEARCHOICE_AUTO_STATUS'},content)).toEqual({ok:false,error:'request-failed'});
  listeners.length=0; activated.length=0; updated.length=0; removedTabs.length=0; permissionRemoved.length=0;
  vi.resetModules(); await boot();
  updated[0](42,{status:'complete'});
  await vi.waitFor(() => expect((state.grantState as { grants: Record<string, unknown> }).grants['https://merchant.test']).toEqual({ enabled: true, generation: 1 }));
  console.log('REVIEW automatic reenrollment after recreation', JSON.stringify(state.grantState));
  expect(revoked).toEqual({ok:false,error:'revocation-unsafe'});
});

it('REVIEW pending On must not clear a later synchronous Off veto', async () => {
  await enabledAuto();
  let releaseOn!:()=>void;
  set.mockImplementationOnce(async (value:Record<string,unknown>)=>{
    await new Promise<void>(resolve=>{releaseOn=resolve;}); Object.assign(state,structuredClone(value));
  });
  const on=dispatch({type:'CLEARCHOICE_POLICY_SET',version:1,global:'on'},popup);
  await vi.waitFor(()=>expect(releaseOn).toBeTypeOf('function'));
  let releaseOffRead!:()=>void; let block=false; let reads=0;
  get.mockImplementation(async ()=>{
    if(block && ++reads === 3) await new Promise<void>(resolve=>{releaseOffRead=resolve; block=false;});
    return structuredClone(state);
  });
  const off=dispatch({type:'CLEARCHOICE_POLICY_SET',version:1,global:'off'},popup);
  // Let Off reach its queued mutation behind the pending On write.
  await new Promise(resolve=>setTimeout(resolve,5));
  executeScript.mockClear();
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(executeScript).not.toHaveBeenCalled();
  block=true; releaseOn(); await on;
  await vi.waitFor(()=>expect(releaseOffRead).toBeTypeOf('function'));
  const response=await dispatch({type:'CLEARCHOICE_AUTO_STATUS'},content);
  console.log('REVIEW status after newer Off veto',JSON.stringify(response));
  releaseOffRead(); await off;
  expect(response).toEqual({ok:false,error:'request-failed'});
});


it.each([false, true])('policy repair: newer Off veto covers manual injection and write failure (%s)', async (failOff) => {
  await enabledAuto();
  let releaseOn!:()=>void;
  set.mockImplementationOnce(async (value:Record<string,unknown>)=>{
    await new Promise<void>(resolve=>{releaseOn=resolve;}); Object.assign(state,structuredClone(value));
  });
  const on=dispatch({type:'CLEARCHOICE_POLICY_SET',version:1,global:'on'},popup);
  await vi.waitFor(()=>expect(releaseOn).toBeTypeOf('function'));
  let releaseOffRead!:()=>void; let block=false; let reads=0;
  get.mockImplementation(async ()=>{
    if(block && ++reads === 3) await new Promise<void>(resolve=>{releaseOffRead=resolve; block=false;});
    return structuredClone(state);
  });
  const off=dispatch({type:'CLEARCHOICE_POLICY_SET',version:1,global:'off'},popup);
  // Let Off reach its queued mutation behind the pending On write.
  await new Promise(resolve=>setTimeout(resolve,5));
  executeScript.mockClear();
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(executeScript).not.toHaveBeenCalled();
  block=true; releaseOn(); await on;
  await vi.waitFor(()=>expect(releaseOffRead).toBeTypeOf('function'));
  executeScript.mockClear();
  const manual = await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup);
  const injections = executeScript.mock.calls.length;
  if (failOff) set.mockRejectedValueOnce(new Error('Off write failed'));
  const response=await dispatch({type:'CLEARCHOICE_AUTO_STATUS'},content);
  console.log('REVIEW status after newer Off veto',JSON.stringify(response));
  releaseOffRead(); const result = await off;
  expect(manual).toEqual({ ok: false, error: 'request-failed' });
  expect(injections).toBe(0);
  if (failOff) expect(result).toEqual({ ok: false, error: 'revocation-unsafe' });
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(response).toEqual({ok:false,error:'request-failed'});
});


it.each(['absent', 'existing', 'policy-exhaustion', 'grant-exhaustion', 'capacity', 'readback', 'readback-failure', 'durable'])('policy repair: exclusion durability classification (%s)', async (mode) => {
  if (mode === 'existing' || mode === 'grant-exhaustion') await enabledAuto();
  else { await boot(); grantedOrigins.add('https://merchant.test/*'); }
  await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'on' }, popup);
  await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, futureSites: 'approve' }, popup);
  const policy = state.grantState as { generation: number; sites: Record<string, unknown>; grants: Record<string, { enabled: boolean; generation: number }> };
  if (mode === 'policy-exhaustion') policy.generation = Number.MAX_SAFE_INTEGER;
  if (mode === 'grant-exhaustion') policy.grants['https://merchant.test'].generation = Number.MAX_SAFE_INTEGER;
  if (mode === 'capacity') policy.sites = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`https://s${i}.test`, { decision: 'exclude', generation: 1 }]));
  const before = structuredClone(state);
  if (mode === 'absent' || mode === 'existing') set.mockRejectedValueOnce(new Error('disk failure'));
  if (mode === 'readback') set.mockImplementationOnce(async () => { /* Acknowledged but not persisted. */ });
  if (mode === 'readback-failure') set.mockImplementationOnce(async (value: Record<string, unknown>) => {
    Object.assign(state, structuredClone(value));
    get.mockRejectedValueOnce(new Error('Readback unavailable'));
  });
  const result = await dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup);
  expect(result).toEqual(mode === 'durable' ? { ok: true, enabled: false, permitted: true } : { ok: false, error: 'revocation-unsafe' });
  expect(registeredScripts).toHaveLength(0);
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
  executeScript.mockClear();
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(executeScript).not.toHaveBeenCalled();
  if (mode !== 'durable' && mode !== 'readback-failure') expect(state).toEqual(before);
  else expect(state.grantState).toMatchObject({ sites: { 'https://merchant.test': { decision: 'exclude' } } });
  listeners.length = 0; activated.length = 0; updated.length = 0; removedTabs.length = 0; permissionRemoved.length = 0;
  vi.resetModules(); await boot();
  if (mode === 'absent' || mode === 'readback') {
    updated[0](42, { status: 'complete' });
    await vi.waitFor(() => expect((state.grantState as { grants: Record<string, unknown> }).grants['https://merchant.test']).toEqual({ enabled: true, generation: 1 }));
  }
  if (mode === 'existing') expect(state.grantState).toMatchObject({ sites: { 'https://merchant.test': { decision: 'legacy-blocked' } }, grants: { 'https://merchant.test': { enabled: false } } });
  if (mode === 'durable' || mode === 'readback-failure') {
    updated[0](42, { status: 'complete' });
    expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
    expect(registeredScripts).toHaveLength(0);
  }
});


it('policy resume: Off then On enrolls unseen A after B exclusion with Chrome-ordered storage', async () => {
  await boot(); grantedOrigins.add('https://merchant.test/*');
  await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'on' }, popup);
  await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, futureSites: 'approve' }, popup);
  updated[0](42, { status: 'complete' });
  await vi.waitFor(() => expect(state.grantState).toMatchObject({ grants: { 'https://merchant.test': { enabled: true, generation: 1 } } }));
  await dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup);
  await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, popup);
  tabGet.mockResolvedValue({ id: 42, url: 'https://a.test/checkout' });
  grantedOrigins.add('https://a.test/*');
  await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'on' }, popup);
  const ordered = (value: unknown): unknown => Array.isArray(value) ? value.map(ordered)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, ordered(item)])) : value;
  get.mockImplementation(async () => ordered(structuredClone(state)) as Record<string, unknown>);
  updated[0](42, { status: 'loading' }); updated[0](42, { status: 'complete' });
  await vi.waitFor(() => expect(state.grantState).toMatchObject({ grants: { 'https://a.test': { enabled: true, generation: 1 } } }));
  await vi.waitFor(() => expect((state.grantState as {grants: Record<string, unknown>}).grants['https://a.test']).toEqual({ enabled: true, generation: 1 }));
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, { ...content, url: 'https://a.test/checkout' })).toMatchObject({ ok: true, generation: 1 });
  expect(state.grantState).toMatchObject({ sites: { 'https://merchant.test': { decision: 'exclude' } } });
});


// Registered content owns document-global state; release it between these integration cases.
afterEach(() => {
  delete (globalThis as Record<string, unknown>).__clearchoiceContentListenerInstalled__;
  document.querySelectorAll('[data-clearchoice-panel]').forEach(panel => panel.remove());
});

it('transient protocol tracer: manual slash cadence emits slash-free structured summary with zero raw text stored', async () => {
  await boot();
  document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically for $12/mo until cancelled.</section><button>Place order</button></main>';
  const runtime = chrome.runtime as typeof chrome.runtime & { sendMessage: (message: unknown) => Promise<unknown> };
  runtime.sendMessage = async (message: unknown) => dispatch(message, content);
  await import('../content/index');
  expect(listeners).toHaveLength(2);
  sendMessage.mockImplementation(async (_tab: number, message: { type: string }) => new Promise((resolve) => {
    const handled = listeners[1](message, { id: 'extension' } as chrome.runtime.MessageSender, resolve);
    if (!handled) resolve(undefined);
  }));
  const response = await dispatch({ type: 'CLEARCHOICE_ANALYZE', version: 2 }, popup);
  expect(response).toEqual({ ok: true, version: 2, status: 'supported', findingCount: 1, savedCount: 1, pageOnlyCount: 0 });
  const panel = document.querySelector<HTMLElement>('[data-clearchoice-panel]');
  expect(panel?.shadowRoot?.querySelector('.cc-cue')?.textContent).toBe('$12/mo');
  const row = panel!.shadowRoot!.querySelector('article')!;
  const disclosure = row.querySelector<HTMLButtonElement>('[data-finding-disclosure]')!;
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');
  expect(row.querySelector<HTMLButtonElement>('[data-show-on-page]')!.disabled).toBe(false);
  disclosure.click();
  expect(disclosure.getAttribute('aria-expanded')).toBe('true');
  expect(row.querySelector('.evidence')?.textContent).toBe('Recurring charge detected ($12 per month).');
  expect(JSON.stringify(state)).toContain('Recurring charge detected ($12 per month).');
  expect(JSON.stringify(state)).not.toContain('$12/mo');
  expect(JSON.stringify(state)).not.toContain('Membership renews');
  window.dispatchEvent(new Event('pagehide'));
});

it.each([
  { name: 'legacy', text: 'Membership renews automatically every month for $12.', accepted: 1, saved: 1, pageOnly: 0 },
  { name: 'mixed', text: 'Membership renews automatically for $12/mo until cancelled.</section><section>Delivery subscription renews automatically every month for $4.', accepted: 2, saved: 2, pageOnly: 0 },
  { name: 'selected-raw-separator', text: '<label><input type="checkbox" checked>Membership $12/mo\u2028details</label>', accepted: 0, saved: 0, pageOnly: 0 },
  { name: 'raw-line-separator', text: 'Membership renews automatically for $12/mo until cancelled.\u2028Additional information.', accepted: 0, saved: 0, pageOnly: 0 },
  { name: 'raw-paragraph-separator', text: 'Membership renews automatically for $12/mo until cancelled.\u2029Additional information.', accepted: 0, saved: 0, pageOnly: 0 },
  { name: 'raw-nbsp', text: 'Membership renews automatically for $12/mo until cancelled.\u00a0Additional information.', accepted: 0, saved: 0, pageOnly: 0 },
  { name: 'raw-overlong', text: 'Membership renews automatically for $12/mo until cancelled.' + ' '.repeat(2100), accepted: 0, saved: 0, pageOnly: 0 },
  { name: 'unsafe-tail', text: 'Membership renews automatically for $12/mo. ' + 'safe '.repeat(40) + 'example.com/private', accepted: 0, saved: 0, pageOnly: 0 },
  { name: 'unsupported', text: '', accepted: 0, saved: 0, pageOnly: 0 },
])('registered manual v2 producer/storage partition: $name', async ({ name, text, accepted, saved, pageOnly }) => {
  await boot();
  document.body.innerHTML = name === 'unsupported' ? '<main>A news article</main>' : `<main><aside>Order summary — Subtotal: $24</aside><section>${text}</section><button>Place order</button></main>`;
  const runtime = chrome.runtime as typeof chrome.runtime & { sendMessage: (message: unknown) => Promise<unknown> };
  runtime.sendMessage = async (message: unknown) => dispatch(message, content);
  await import('../content/index');
  sendMessage.mockImplementation(async (_tab: number, message: { type: string }) => new Promise(resolve => {
    const handled = listeners[1](message, { id: 'extension' } as chrome.runtime.MessageSender, resolve);
    if (!handled) resolve(undefined);
  }));
  set.mockClear();
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE', version: 2 }, popup)).toEqual({ ok: true, version: 2, status: name === 'unsupported' || name === 'raw-overlong' ? 'unsupported-context' : 'supported', findingCount: accepted, savedCount: saved, pageOnlyCount: pageOnly });
  const history = (state.reviewHistory ?? []) as Array<{ screenedExcerpt: string }>;
  expect(history).toHaveLength(saved);
  expect(JSON.stringify(state)).not.toContain('$12/mo');
  if (saved) {
    const { isFindingRecord } = await import('../shared/models');
    expect(history.every(isFindingRecord)).toBe(true);
    const recap = await dispatch({ type: 'CLEARCHOICE_REVIEW_LIST', version: 1, offset: 0, limit: 100 }, popup) as { findings: unknown[] };
    expect(recap.findings).toHaveLength(saved);
  } else expect(set).not.toHaveBeenCalled();
  const panel = document.querySelector<HTMLElement>('[data-clearchoice-panel]');
  expect(panel?.shadowRoot?.querySelectorAll('article').length ?? 0).toBe(accepted);
  expect((panel?.shadowRoot?.textContent?.match(/not saved/gi) ?? []).length).toBe(pageOnly);
  window.dispatchEvent(new Event('pagehide'));
});

it.each(['forged', 'focus-lost', 'revoke', 'wrong-nonce', 'extra-field', 'receipt-count', 'receipt-index', 'receipt-extra', 'mixed-store-failure'])('manual v2 fails closed without storage/render: %s', async mode => {
  await boot();
  const { renderedFixture, categoryDom } = await import('../../qa/category-source-integration/dom-fixture');
  renderedFixture(); categoryDom('A service fee applies to this order.');
  const runtime = chrome.runtime as typeof chrome.runtime & { sendMessage: (message: unknown) => Promise<unknown> };
  if (mode === 'mixed-store-failure') document.querySelector('form')!.insertAdjacentHTML('beforeend', '<section>Delivery subscription renews automatically every month for $4.</section>');
  runtime.sendMessage = async (message: unknown) => {
    const submission = message as { type: string; nonce?: string };
    if (submission.type === 'CLEARCHOICE_SUBMIT') {
      if (mode === 'focus-lost') query.mockResolvedValue([{ id: 99 }]);
      if (mode === 'revoke') await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, popup);
      if (mode === 'wrong-nonce') return dispatch({ ...submission, nonce: 'forged' }, content);
      if (mode === 'extra-field') return dispatch({ ...submission, pageOnly: true }, content);
      if (mode === 'mixed-store-failure') set.mockRejectedValueOnce(new Error('Storage unavailable'));
      const receipt = await dispatch(message, content) as Record<string, unknown>;
      if (mode === 'receipt-count') return { ...receipt, savedCount: 1 };
      if (mode === 'receipt-index') return { ...receipt, pageOnlyIndices: [1] };
      if (mode === 'receipt-extra') return { ...receipt, extra: true };
      return receipt;
    }
    return dispatch(message, content);
  };
  await import('../content/index');
  sendMessage.mockImplementation(async (_tab: number, message: { type: string }) => new Promise(resolve => {
    const handled = listeners[1](message, { id: 'extension' } as chrome.runtime.MessageSender, resolve);
    if (!handled) resolve(undefined);
  }));
  if (mode === 'forged') {
    const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 3, requestId: 'forged', findings: [{ version: 3, requestId: 'forged', kind: 'recurring-charge', reason: 'renewal-language', screenedExcerpt: 'Renews for $12/mo.' }] };
    expect(await dispatch({ type: 'CLEARCHOICE_SUBMIT', version: 2, nonce: 'forged', batch }, content)).toEqual({ ok: false, error: 'request-failed' });
  } else expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE', version: 2 }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(state.reviewHistory ?? []).toEqual([]);
  expect(JSON.stringify(state)).not.toContain('$12/mo');
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
  window.dispatchEvent(new Event('pagehide'));
});


it.each(['before-submit', 'after-receipt', 'pagehide', 'popstate'])('registered manual lifetime refuses stale work: %s', async mode => {
  await boot();
  const { renderedFixture, categoryDom } = await import('../../qa/category-source-integration/dom-fixture');
  renderedFixture(); categoryDom('A service fee applies to this order.');
  const runtime = chrome.runtime as typeof chrome.runtime & { sendMessage: (message: unknown) => Promise<unknown> };
  runtime.sendMessage = async (message: unknown) => {
    if ((message as { type: string }).type === 'CLEARCHOICE_SUBMIT') {
      if (mode === 'before-submit') document.querySelectorAll('p')[1]!.textContent = 'No subscription is offered.';
      if (mode === 'pagehide' || mode === 'popstate') window.dispatchEvent(new Event(mode));
      const result = await dispatch(message, content);
      if (mode === 'after-receipt') document.querySelectorAll('p')[1]!.textContent = 'No subscription is offered.';
      return result;
    }
    return dispatch(message, content);
  };
  await import('../content/index');
  sendMessage.mockImplementation(async (_tab: number, message: { type: string }) => new Promise(resolve => {
    if (!listeners[1](message, { id: 'extension' } as chrome.runtime.MessageSender, resolve)) resolve(undefined);
  }));
  set.mockClear();
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE', version: 2 }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(set).not.toHaveBeenCalled();
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
  expect(registerContentScripts).not.toHaveBeenCalled();
});

it.each(['before-submit', 'after-receipt'])('registered retained manual source mutation %s prevents stale display', async mode => {
  await boot();
  document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically every month for $12.</section><button>Place order</button></main>';
  const runtime = chrome.runtime as typeof chrome.runtime & { sendMessage: (message: unknown) => Promise<unknown> };
  runtime.sendMessage = async (message: unknown) => {
    if ((message as { type: string }).type === 'CLEARCHOICE_SUBMIT') {
      if (mode === 'before-submit') document.querySelector('section')!.textContent = 'No subscription is offered.';
      const result = await dispatch(message, content);
      if (mode === 'after-receipt') document.querySelector('section')!.textContent = 'No subscription is offered.';
      return result;
    }
    return dispatch(message, content);
  };
  await import('../content/index');
  sendMessage.mockImplementation(async (_tab: number, message: { type: string }) => new Promise(resolve => {
    if (!listeners[1](message, { id: 'extension' } as chrome.runtime.MessageSender, resolve)) resolve(undefined);
  }));
  set.mockClear();
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE', version: 2 }, popup)).toEqual({ ok: false, error: 'request-failed' });
  if (mode === 'before-submit') expect(set).not.toHaveBeenCalled();
  else expect((state.reviewHistory as unknown[]).length).toBe(1); // Earlier write cannot be rolled back atomically.
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
  expect(registerContentScripts).not.toHaveBeenCalled();
});

it.each([
  { retained: false, challenge: 1 }, { retained: false, challenge: 2 },
  { retained: true, challenge: 1 }, { retained: true, challenge: 2 },
])('registered manual challenge $challenge invalidates changed source retained=$retained', async ({ retained, challenge }) => {
  await boot();
  const evidence = retained ? 'Membership renews automatically every month for $12.' : 'Membership renews automatically for $12/mo until cancelled.';
  document.body.innerHTML = `<main><aside>Order summary — Subtotal: $24</aside><section>${evidence}</section><button>Place order</button></main>`;
  const runtime = chrome.runtime as typeof chrome.runtime & { sendMessage: (message: unknown) => Promise<unknown> };
  runtime.sendMessage = async (message: unknown) => dispatch(message, content);
  await import('../content/index');
  let seen = 0;
  sendMessage.mockImplementation(async (_tab: number, message: { type: string }) => new Promise(resolve => {
    if (message.type === 'CLEARCHOICE_FINDINGS_CHALLENGE' && ++seen === challenge) document.querySelector('section')!.textContent = 'No subscription is offered.';
    if (!listeners[1](message, { id: 'extension' } as chrome.runtime.MessageSender, resolve)) resolve(undefined);
  }));
  set.mockClear();
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE', version: 2 }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(seen).toBe(challenge);
  expect(set).not.toHaveBeenCalled();
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
  expect(registerContentScripts).not.toHaveBeenCalled();
});

it.each([false, true])('manual pending worker storage read rejects changed source retained=%s', async retained => {
  await boot();
  const evidence = retained ? 'Membership renews automatically every month for $12.' : 'Membership renews automatically for $12/mo until cancelled.';
  document.body.innerHTML = `<main><aside>Order summary — Subtotal: $24</aside><section>${evidence}</section><button>Place order</button></main>`;
  let submitting = false; let changed = false;
  get.mockImplementation(async () => {
    if (submitting && !changed) { changed = true; document.querySelector('section')!.textContent = 'No subscription is offered.'; }
    return { ...state };
  });
  const runtime = chrome.runtime as typeof chrome.runtime & { sendMessage: (message: unknown) => Promise<unknown> };
  runtime.sendMessage = async (message: unknown) => {
    if ((message as { type: string }).type === 'CLEARCHOICE_SUBMIT') submitting = true;
    return dispatch(message, content);
  };
  await import('../content/index');
  sendMessage.mockImplementation(async (_tab: number, message: { type: string }) => new Promise(resolve => {
    if (!listeners[1](message, { id: 'extension' } as chrome.runtime.MessageSender, resolve)) resolve(undefined);
  }));
  set.mockClear();
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE', version: 2 }, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(changed).toBe(true);
  expect(set).not.toHaveBeenCalled();
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
  expect(registerContentScripts).not.toHaveBeenCalled();
});

it.each(['owned', 'forged'])('manual challenge distinguishes %s panel mutation by private identity', async mode => {
  await boot();
  const { renderedFixture, categoryDom } = await import('../../qa/category-source-integration/dom-fixture');
  renderedFixture(); categoryDom('A service fee applies to this order.');
  const runtime = chrome.runtime as typeof chrome.runtime & { sendMessage: (message: unknown) => Promise<unknown> };
  runtime.sendMessage = async (message: unknown) => dispatch(message, content);
  await import('../content/index');
  const { renderPanel } = await import('../content/panel');
  const panel = renderPanel({ findings: [] }, () => undefined);
  const forged = document.createElement('div'); forged.setAttribute('data-clearchoice-panel', ''); document.body.append(forged);
  let changed = false;
  sendMessage.mockImplementation(async (_tab: number, message: { type: string }) => new Promise(resolve => {
    if (message.type === 'CLEARCHOICE_FINDINGS_CHALLENGE' && !changed) {
      changed = true; (mode === 'owned' ? panel : forged).setAttribute('title', 'changed');
    }
    if (!listeners[1](message, { id: 'extension' } as chrome.runtime.MessageSender, resolve)) resolve(undefined);
  }));
  const response = await dispatch({ type: 'CLEARCHOICE_ANALYZE', version: 2 }, popup);
  expect(changed).toBe(true);
  if (mode === 'owned') expect(response).toMatchObject({ ok: true, findingCount: 1, savedCount: 0, pageOnlyCount: 1 });
  else expect(response).toEqual({ ok: false, error: 'request-failed' });
  expect(registerContentScripts).not.toHaveBeenCalled();
});

it.each([
  { text: 'Membership renews automatically for $12/mo until cancelled.', accepted: 1, saved: 1, indices: [] },
  { text: 'Membership renews automatically every month for $12.', accepted: 1, saved: 1, indices: [] },
  { text: 'Membership renews automatically for $12/mo until cancelled.</section><section>Delivery subscription renews automatically every month for $4.', accepted: 2, saved: 2, indices: [] },
])('registered automatic live producer projects and renders $accepted/$saved', async ({ text, accepted, saved, indices }) => {
  await enabledAuto();
  document.body.innerHTML = `<main><aside>Order summary — Subtotal: $24</aside><section>${text}</section><button>Place order</button></main>`;
  const receipts: unknown[] = [];
  const runtime = chrome.runtime as typeof chrome.runtime & { sendMessage: (message: unknown) => Promise<unknown> };
  runtime.sendMessage = async (message: unknown) => {
    const response = await dispatch(message, content);
    if ((message as { type: string }).type === 'CLEARCHOICE_AUTO_SUBMIT') receipts.push(response);
    return response;
  };
  sendMessage.mockImplementation(async (_tab: number, message: { type: string }) => new Promise(resolve => {
    const handled = listeners[1](message, { id: 'extension' } as chrome.runtime.MessageSender, resolve);
    if (!handled) resolve(undefined);
  }));
  const before = structuredClone(state);
  await import('../content/index');
  await vi.waitFor(() => expect(receipts).toHaveLength(1));
  expect(receipts[0]).toEqual({ ok: true, version: 3, requestId: expect.any(String), findingCount: accepted, savedCount: saved, pageOnlyIndices: indices });
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('[data-clearchoice-panel]')?.shadowRoot?.querySelectorAll('article')).toHaveLength(accepted));
  expect(badgeText).toHaveBeenLastCalledWith({ tabId: 42, text: String(accepted) });
  const { loadReviewStoreState } = await import('../shared/storage');
  const readback = await loadReviewStoreState();
  expect(readback.state.reviewHistory).toHaveLength(saved);
  expect(readback.receipts).toHaveLength(saved ? 1 : 0);
  if (saved) {
    expect(readback.receipts[0]).toEqual({ requestId: (receipts[0] as { requestId: string }).requestId, digest: expect.any(String), outcome: { ids: expect.any(Array) } });
    expect(readback.receipts[0].outcome.ids).toHaveLength(saved);
    const { isFindingRecord } = await import('../shared/models');
    expect(readback.state.reviewHistory.every(isFindingRecord)).toBe(true);
  }
  expect(JSON.stringify(state)).not.toContain('$12/mo');
  if (!saved) expect(state).toEqual(before);
  const panel = document.querySelector<HTMLElement>('[data-clearchoice-panel]')!;
  expect((panel.shadowRoot!.textContent!.match(/not saved/gi) ?? []).length).toBe(indices.length);
  if (!saved) {
    const beforeSession = structuredClone(sessionState);
    panel.shadowRoot!.querySelector<HTMLButtonElement>('[data-clearchoice-dismiss]')!.click();
    expect(sessionState).toEqual(beforeSession);
    document.querySelector('section')!.textContent = 'Membership renews automatically for $13/mo until cancelled.';
    await vi.waitFor(() => expect(receipts).toHaveLength(2));
    expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
    expect(state).toEqual(before); expect(sessionState).toEqual(beforeSession);
    expect(await dispatch({ type: 'CLEARCHOICE_RESTORE' }, popup)).toEqual({ ok: true });
    expect(sessionState).toEqual(beforeSession);
    document.querySelector('section')!.textContent = 'Membership renews automatically for $14/mo until cancelled.';
    await vi.waitFor(() => expect(document.querySelector<HTMLElement>('[data-clearchoice-panel]')?.shadowRoot?.querySelectorAll('article')).toHaveLength(1));
    expect(JSON.stringify(state)).not.toContain('$12/mo');
  }
  window.dispatchEvent(new Event('pagehide'));
});

it('manual page-only dismissal and restore remain document-local', async () => {
  await boot();
  const { renderedFixture, categoryDom } = await import('../../qa/category-source-integration/dom-fixture');
  renderedFixture(); categoryDom('A service fee applies to this order.');
  const runtime = chrome.runtime as typeof chrome.runtime & { sendMessage: (message: unknown) => Promise<unknown> };
  runtime.sendMessage = async (message: unknown) => dispatch(message, content);
  await import('../content/index');
  sendMessage.mockImplementation(async (_tab: number, message: { type: string }) => new Promise(resolve => {
    if (!listeners[1](message, { id: 'extension' } as chrome.runtime.MessageSender, resolve)) resolve(undefined);
  }));
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE', version: 2 }, popup)).toMatchObject({ ok: true, findingCount: 1, savedCount: 0, pageOnlyCount: 1 });
  const before = structuredClone(state), beforeSession = structuredClone(sessionState);
  document.querySelector<HTMLElement>('[data-clearchoice-panel]')!.shadowRoot!.querySelector<HTMLButtonElement>('[data-clearchoice-dismiss]')!.click();
  expect(state).toEqual(before); expect(sessionState).toEqual(beforeSession);
  expect(await dispatch({ type: 'CLEARCHOICE_RESTORE' }, popup)).toEqual({ ok: true });
  expect(state).toEqual(before); expect(sessionState).toEqual(beforeSession);
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE', version: 2 }, popup)).toMatchObject({ ok: true, findingCount: 1, savedCount: 0 });
  expect(document.querySelector<HTMLElement>('[data-clearchoice-panel]')?.shadowRoot?.textContent).toContain('Additional fee disclosed.');
  expect(state).toEqual(before); expect(sessionState).toEqual(beforeSession);
  window.dispatchEvent(new Event('pagehide'));
});

it('automatic live rejects forged senders and a mixed storage failure', async () => {
  await enabledAuto();
  const requestId = 'live-mixed';
  const request = { type: 'CLEARCHOICE_AUTO_SUBMIT', version: 2, generation: 1, batch: { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 3, requestId, findings: [
    { version: 3, requestId, kind: 'disclosed-fee', reason: 'stated-additional-fee', screenedExcerpt: 'Additional fee disclosed ($5).' },
    { version: 3, requestId, kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Recurring charge detected ($4 per month).' },
  ] } };
  for (const sender of [{ ...content, frameId: 1 }, { ...content, id: 'forged' }, { ...content, documentId: 'old-doc' }]) {
    if (sender.documentId === 'old-doc') sendMessage.mockResolvedValueOnce({ ok: false });
    expect(await dispatch(request, sender)).toEqual({ ok: false, error: 'request-failed' });
  }
  const before = structuredClone(state);
  set.mockRejectedValueOnce(new Error('quota'));
  expect(await dispatch(request, content)).toEqual({ ok: false, error: 'retryable-failure' });
  expect(state).toEqual(before);
});

it('automatic live challenge refuses a source changed while the worker is waiting', async () => {
  await enabledAuto();
  document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically every month for $12.</section><button>Place order</button></main>';
  const runtime = chrome.runtime as typeof chrome.runtime & { sendMessage: (message: unknown) => Promise<unknown> };
  const responses: unknown[] = [];
  runtime.sendMessage = async (message: unknown) => {
    const result = await dispatch(message, content);
    if ((message as { type: string }).type === 'CLEARCHOICE_AUTO_SUBMIT') responses.push(result);
    return result;
  };
  let release!: () => void;
  let entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const reached = new Promise<void>(resolve => { entered = resolve; });
  let first = true;
  sendMessage.mockImplementation(async (_tab: number, message: { type: string }) => {
    if (message.type === 'CLEARCHOICE_FINDINGS_CHALLENGE' && first) { first = false; entered(); await blocked; }
    return new Promise(resolve => { if (!listeners[1](message, { id: 'extension' } as chrome.runtime.MessageSender, resolve)) resolve(undefined); });
  });
  const before = structuredClone(state);
  await import('../content/index');
  await reached;
  document.querySelector('section')!.textContent = 'No renewal is displayed.';
  release();
  await vi.waitFor(() => expect(responses).toEqual([{ ok: false, error: 'request-failed' }]));
  expect(state).toEqual(before);
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
  window.dispatchEvent(new Event('pagehide'));
});

it.each(['manual', 'automatic'].flatMap(mode => [0,1,2,3].map(index => ({mode,index}))))('category integration real producer $mode/$index', async ({mode,index}) => {
  const { categoryDom, renderedFixture, categoryCases } = await import('../../qa/category-source-integration/dom-fixture');
  if (mode === 'automatic') await enabledAuto(); else await boot();
  renderedFixture(); categoryDom(categoryCases[index].text, index === 3);
  const runtime = chrome.runtime as typeof chrome.runtime & { sendMessage: (message: unknown) => Promise<unknown> };
  const receipts: unknown[] = [];
  runtime.sendMessage = async (message: unknown) => { const response = await dispatch(message, content); if ((message as {type: string}).type === 'CLEARCHOICE_AUTO_SUBMIT') receipts.push(response); return response; };
  sendMessage.mockImplementation(async (_tab: number, message: {type: string}) => new Promise(resolve => { if (!listeners[1](message, { id: 'extension' } as chrome.runtime.MessageSender, resolve)) resolve(undefined); }));
  const before = structuredClone(state);
  await import('../content/index');
  if (mode === 'manual') expect(await dispatch({type: 'CLEARCHOICE_ANALYZE', version: 2}, popup)).toMatchObject({ok: true, findingCount: 1, savedCount: 0, pageOnlyCount: 1});
  else await vi.waitFor(() => expect(receipts).toEqual([expect.objectContaining({findingCount: 1, savedCount: 0, pageOnlyIndices: [0]})]));
  await vi.waitFor(() => expect(document.querySelector('[data-clearchoice-panel]')).not.toBeNull());
  const { liveTitles } = await import('../content/observations');
  const panel = document.querySelector<HTMLElement>('[data-clearchoice-panel]')!;
  expect(panel.shadowRoot?.textContent).toContain(liveTitles[categoryCases[index].kind as keyof typeof liveTitles]);
  panel.shadowRoot!.querySelector<HTMLButtonElement>('[data-finding-disclosure]')!.click();
  panel.shadowRoot!.querySelector<HTMLButtonElement>('[data-show-on-page]')!.click();
  expect(document.querySelectorAll('[data-clearchoice-source-outline]')).toHaveLength(index === 3 ? 2 : 1);
  expect(state).toEqual(before);
  if (mode === 'automatic') {
    expect(await dispatch({type:'CLEARCHOICE_SITE_REVOKE',origin:'https://merchant.test'},popup)).toMatchObject({ok:true,enabled:false});
    expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
  } else {
    panel.shadowRoot!.querySelector<HTMLButtonElement>('[data-clearchoice-dismiss]')!.click();
    expect(state).toEqual(before);
  }
  expect(document.querySelectorAll('[data-clearchoice-source-outline]')).toHaveLength(0);
  window.dispatchEvent(new Event('pagehide')); vi.restoreAllMocks();
});

it('registered mixed legacy and new category saves only the strict legacy subset', async () => {
 await boot();
 const {categoryDom,renderedFixture}=await import('../../qa/category-source-integration/dom-fixture');renderedFixture();categoryDom('A service fee applies to this order.');
 document.querySelector('form')!.insertAdjacentHTML('beforeend','<p>Membership renews automatically every month for $12.</p>');
 const runtime=chrome.runtime as typeof chrome.runtime & {sendMessage:(message:unknown)=>Promise<unknown>};runtime.sendMessage=async(message:unknown)=>dispatch(message,content);
 sendMessage.mockImplementation(async(_tab:number,message:{type:string})=>new Promise(resolve=>{if(!listeners[1](message,{id:'extension'} as chrome.runtime.MessageSender,resolve))resolve(undefined);}));
 await import('../content/index');
 expect(await dispatch({type:'CLEARCHOICE_ANALYZE',version:2},popup)).toMatchObject({ok:true,findingCount:2,savedCount:1,pageOnlyCount:1});
 const {loadReviewStoreState}=await import('../shared/storage');const readback=await loadReviewStoreState();expect(readback.state.reviewHistory).toHaveLength(1);expect(readback.receipts).toHaveLength(1);
 expect(readback.state.reviewHistory[0].kind).toBe('recurring-charge');expect(JSON.stringify(readback)).not.toContain('A service fee');
 expect(document.querySelector<HTMLElement>('[data-clearchoice-panel]')?.shadowRoot?.querySelectorAll('article')).toHaveLength(2);
 window.dispatchEvent(new Event('pagehide'));vi.restoreAllMocks();
});

it('forward final read: unacknowledged On does not allow browser access', async () => {
  await boot();
  expect(await dispatch(offRequest, popup)).toMatchObject({ policy: { global: 'off' } });
  permissionRequest.mockResolvedValueOnce(false);
  set.mockImplementationOnce(async (value: Record<string, unknown>) => {
    Object.assign(state, structuredClone(value));
    get.mockImplementationOnce(async () => ({ ...state }))
      .mockRejectedValueOnce(new Error('final policy confirmation unavailable'));
  });
  expect(await dispatch(onRequest, popup)).toEqual({ ok: false, error: 'request-failed' });
  expect(state.grantState).toMatchObject({ global: 'on' }); // the earlier write did persist
  const reply = await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin: 'https://merchant.test', tabId: 42 }, popup);
  expect(permissionRequest, 'failed On readback must not allow a browser permission request').not.toHaveBeenCalled();
  expect(reply).toEqual({ ok: false, error: 'request-failed' });
  expect(registeredScripts).toHaveLength(0);
});

it('beta.4: completes first-time enable despite transient empty currentWindow query after native Allow', async () => {
  await boot();
  let allow!: (value: boolean) => void;
  permissionRequest.mockImplementationOnce(() => new Promise((resolve) => { allow = resolve; }));
  const pending = dispatch(ownedEnable, popup);
  grantedOrigins.add('https://merchant.test/*');
  // Simulate ChromeOS/Linux modal dismissal where currentWindow and lastFocusedWindow briefly return [].
  query.mockResolvedValue([]);
  tabGet.mockResolvedValue({ id: 42, active: true, windowId: 10, url: 'https://merchant.test/checkout' });
  allow(true);
  expect(await pending).toEqual({ ok: true, enabled: true, permitted: true });
  expect(registeredScripts).toHaveLength(1);
  // Once OS window focus returns, status reports enabled accurately.
  query.mockResolvedValue([{ id: 42 }]);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_STATUS', origin: ownedEnable.origin }, popup)).toEqual({ ok: true, enabled: true, permitted: true });
});

it('beta.4: preserves pending enable on same-origin URL reveal during prompt but cancels on cross-origin change', async () => {
  await boot();
  let allowSame!: (value: boolean) => void;
  permissionRequest.mockImplementationOnce(() => new Promise((resolve) => { allowSame = resolve; }));
  const sameOrigin = dispatch(ownedEnable, popup);
  updated[0](42, { url: 'https://merchant.test/checkout?step=2' });
  grantedOrigins.add('https://merchant.test/*');
  allowSame(true);
  expect(await sameOrigin).toEqual({ ok: true, enabled: true, permitted: true });
  expect(registeredScripts).toHaveLength(1);

  let allowCross!: (value: boolean) => void;
  permissionRequest.mockImplementationOnce(() => new Promise((resolve) => { allowCross = resolve; }));
  const crossOrigin = dispatch({ ...ownedEnable, origin: 'https://other.test' }, popup);
  updated[0](42, { url: 'https://third.test/checkout' });
  grantedOrigins.add('https://other.test/*');
  allowCross(true);
  expect(await crossOrigin).toEqual({ ok: false, error: 'operation-expired' });
});

it('beta.4: completes existing-permission CLEARCHOICE_SITE_ENABLE even before cold worker readiness finishes', async () => {
  state.betaTelemetry = acceptedBetaTelemetry();
  grantedOrigins.add('https://merchant.test/*');
  let releaseReady!: () => void;
  get.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => { releaseReady = resolve; });
    return structuredClone(state);
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('chrome', { runtime: { id: 'extension', getURL, onInstalled: { addListener: (fn: typeof installedListeners[number]) => installedListeners.push(fn) }, onConnect: { addListener: vi.fn() }, onMessage: { addListener: (fn: typeof listeners[number]) => listeners.push(fn) } }, tabs: { create: tabCreate, onActivated: { addListener: (fn: typeof activated[number]) => activated.push(fn) }, query, get: tabGet, sendMessage, onUpdated: { addListener: (fn: typeof updated[number]) => updated.push(fn) }, onRemoved: { addListener: (fn: typeof removedTabs[number]) => removedTabs.push(fn) } }, action: { setBadgeText: badgeText }, permissions: { request: permissionRequest, contains, onRemoved: { addListener: (fn: typeof permissionRemoved[number]) => permissionRemoved.push(fn) } }, scripting: { executeScript, getRegisteredContentScripts, registerContentScripts, unregisterContentScripts }, storage: { local: { setAccessLevel, get, set }, session: { setAccessLevel: sessionAccessLevel, get: sessionGet, set: sessionSet, remove: sessionRemove } } });
  await import('./index');
  await vi.waitFor(() => expect(listeners).toHaveLength(1));
  await vi.waitFor(() => expect(releaseReady).toBeTypeOf('function'));
  // Send CLEARCHOICE_SITE_ENABLE while readinessKnown is still false (cold SW wake-up).
  const pending = dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test', tabId: 42 }, popup);
  releaseReady();
  expect(await pending).toEqual({ ok: true, enabled: true, permitted: true });
  expect(registeredScripts).toHaveLength(1);
});

it('beta.4: passive popup keepalive port rejects spoofed senders and makes zero consent mutations', async () => {
  await boot();
  const connectListener = (chrome.runtime.onConnect.addListener as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as ((port: unknown) => void) | undefined;
  expect(connectListener).toBeTypeOf('function');
  const before = structuredClone(state);
  const badDisconnect = vi.fn();
  connectListener!({ name: 'CLEARCHOICE_POPUP_SESSION_V1', sender: content, disconnect: badDisconnect });
  expect(badDisconnect).toHaveBeenCalledTimes(1);
  const goodDisconnect = vi.fn();
  connectListener!({ name: 'CLEARCHOICE_POPUP_SESSION_V1', sender: popup, disconnect: goodDisconnect });
  expect(goodDisconnect).not.toHaveBeenCalled();
  expect(state).toEqual(before);
  expect(registerContentScripts).not.toHaveBeenCalled();
});

it.each([
  ['missing', undefined],
  ['declined', { version: 1, build: '1.1.1-beta.6', accepted: false, installId: '123e4567-e89b-42d3-a456-426614174000' }],
  ['wrong-build', { version: 1, build: '1.1.1-beta.4', accepted: true, acceptedAt: '2026-12-20T00:00:00.000Z', installId: '123e4567-e89b-42d3-a456-426614174000' }],
  ['corrupt', { version: 1, build: '1.1.1-beta.6', accepted: true, installId: 'not-a-uuid' }],
])('beta.5: fails closed on manual, auto, and site-enable scans with zero fetch when consent is %s', async (_label, consent) => {
  if (consent !== undefined) state.betaTelemetry = consent;
  state.grantState = {
    version: 2,
    global: 'on',
    futureSites: 'approve',
    generation: 1,
    sites: { 'https://merchant.test': { decision: 'allow', generation: 1 } },
    grants: { 'https://merchant.test': { enabled: true, generation: 1 } },
  };
  grantedOrigins.add('https://merchant.test/*');
  await boot({ seedBetaConsent: false });

  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: false, error: 'beta-consent-required' });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE', version: 2 }, popup)).toEqual({ ok: false, error: 'beta-consent-required' });
  expect(await dispatch({
    type: 'CLEARCHOICE_SUBMIT',
    nonce: 'nonce-1',
    batch: { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: 'req-1', findings: [] },
  }, content)).toEqual({ ok: false, error: 'beta-consent-required' });
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch({
    type: 'CLEARCHOICE_AUTO_DOCUMENT_STATUS',
    version: 1,
    generation: 1,
    requestId: 'status-1',
    status: 'supported-zero',
  }, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch({
    type: 'CLEARCHOICE_AUTO_SUBMIT',
    version: 1,
    generation: 1,
    batch: { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: 'auto-1', findings: [] },
  }, content)).toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test' }, popup))
    .toEqual({ ok: false, error: 'beta-consent-required' });
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test', tabId: 42 }, popup))
    .toEqual({ ok: false, error: 'beta-consent-required' });
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin: 'https://merchant.test', tabId: 42 }, popup))
    .toEqual({ ok: false, error: 'beta-consent-required' });

  updated[0](42, { status: 'complete' });
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(executeScript).not.toHaveBeenCalled();
  expect(permissionRequest).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();

  // Read/pause/revoke/existing-data controls remain accessible before beta consent.
  expect(await dispatch({ type: 'CLEARCHOICE_POLICY_GET', version: 1 }, popup)).toMatchObject({ type: 'CLEARCHOICE_POLICY_GET', version: 1 });
  expect(await dispatch({ type: 'CLEARCHOICE_REVIEW_LIST', version: 1, offset: 0, limit: 10 }, popup)).toMatchObject({ type: 'CLEARCHOICE_REVIEW_LIST', version: 1 });
  expect(await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_LIST', version: 1 }, popup)).toMatchObject({ type: 'CLEARCHOICE_SUBSCRIPTION_LIST', version: 1 });
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://merchant.test' }, popup)).toMatchObject({ ok: true, enabled: false });
  expect(await dispatch({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, popup)).toMatchObject({ policy: { global: 'off' } });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('beta.5: restricts onboardingSender strictly to CONSENT_GET and CONSENT_ACCEPT', async () => {
  await boot({ seedBetaConsent: false });
  const onboardingNoTab = { id: 'extension', url: 'chrome-extension://extension/onboarding/index.html' } as chrome.runtime.MessageSender;

  for (const sender of [onboarding, onboardingNoTab, popup]) {
    expect(await dispatch({ type: 'CLEARCHOICE_BETA_CONSENT_GET', version: 1 }, sender)).toEqual({
      ok: true,
      enabled: true,
      accepted: false,
      build: '1.1.1-beta.6',
    });
  }

  for (const sender of [
    content,
    { ...onboarding, id: 'other' },
    { ...onboarding, frameId: 1 },
    { ...onboarding, origin: 'https://evil.test' },
    { ...onboarding, url: `${onboarding.url}?fake` },
  ]) {
    expect(await dispatch({ type: 'CLEARCHOICE_BETA_CONSENT_GET', version: 1 }, sender as chrome.runtime.MessageSender))
      .toEqual({ ok: false, error: 'request-failed' });
    expect(await dispatch({ type: 'CLEARCHOICE_BETA_CONSENT_ACCEPT', version: 1 }, sender as chrome.runtime.MessageSender))
      .toEqual({ ok: false, error: 'request-failed' });
  }

  for (const forbidden of [
    { type: 'CLEARCHOICE_ANALYZE' },
    { type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test', tabId: 42 },
    { type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' },
    { type: 'CLEARCHOICE_REVIEW_LIST', version: 1, offset: 0, limit: 10 },
    { type: 'CLEARCHOICE_TELEMETRY_FEEDBACK_OPENED', version: 1 },
  ]) {
    expect(await dispatch(forbidden, onboarding)).toEqual({ ok: false, error: 'request-failed' });
    expect(await dispatch(forbidden, onboardingNoTab)).toEqual({ ok: false, error: 'request-failed' });
  }

  expect(fetchMock).not.toHaveBeenCalled();

  // Accept from onboarding tab fires install_consent_accepted without blocking on hanging fetch.
  fetchMock.mockImplementationOnce(() => new Promise(() => undefined));
  expect(await dispatch({ type: 'CLEARCHOICE_BETA_CONSENT_ACCEPT', version: 1 }, onboarding)).toEqual({
    ok: true,
    accepted: true,
    build: '1.1.1-beta.6',
  });
  expect(await dispatch({ type: 'CLEARCHOICE_BETA_CONSENT_GET', version: 1 }, onboarding)).toEqual({
    ok: true,
    enabled: true,
    accepted: true,
    build: '1.1.1-beta.6',
  });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('https://clearchoice-beta-service.daksh07.workers.dev/api/telemetry');
  expect(init.credentials).toBe('omit');
  expect(JSON.parse(String(init.body))).toMatchObject({
    version: 1,
    build: '1.1.1-beta.6',
    eventType: 'install_consent_accepted',
  });

  // feedback_opened is accepted from popupSender only.
  expect(await dispatch({ type: 'CLEARCHOICE_TELEMETRY_FEEDBACK_OPENED', version: 1 }, content))
    .toEqual({ ok: false, error: 'request-failed' });
  expect(await dispatch({ type: 'CLEARCHOICE_TELEMETRY_FEEDBACK_OPENED', version: 1 }, popup))
    .toEqual({ ok: true });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(JSON.parse(String(fetchMock.mock.calls[1]![1]!.body))).toMatchObject({ eventType: 'feedback_opened' });
});

it('beta.5: CONSENT_ACCEPT fails closed when storage write cannot be confirmed', async () => {
  await boot({ seedBetaConsent: false });
  set.mockRejectedValueOnce(new Error('quota exceeded'));
  expect(await dispatch({ type: 'CLEARCHOICE_BETA_CONSENT_ACCEPT', version: 1 }, onboarding))
    .toEqual({ ok: false, error: 'request-failed' });
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each(['missing', 'wrong-build', 'corrupt', 'accepted'])('beta.5: onInstalled opens onboarding only when consent is not accepted (%s)', async (mode) => {
  if (mode === 'wrong-build') state.betaTelemetry = { ...acceptedBetaTelemetry(), build: '1.1.1-beta.4' };
  if (mode === 'corrupt') state.betaTelemetry = { bad: true };
  if (mode === 'accepted') state.betaTelemetry = acceptedBetaTelemetry();
  await boot({ seedBetaConsent: false });
  expect(installedListeners).toHaveLength(1);
  installedListeners[0]({ reason: 'install' } as chrome.runtime.InstalledDetails);
  if (mode === 'accepted') {
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(tabCreate).not.toHaveBeenCalled();
  } else {
    await vi.waitFor(() => expect(tabCreate).toHaveBeenCalledExactlyOnceWith({ url: 'chrome-extension://extension/onboarding/index.html' }));
  }
});

it('beta.5: fires site_enabled (only once on new enable), site_denied, manual_scan, auto_scan, and sanitized worker_error non-blockingly', async () => {
  await boot();
  fetchMock.mockImplementation(() => Promise.reject(new TypeError('offline')));

  // site_denied
  permissionRequest.mockResolvedValueOnce(false);
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin: 'https://merchant.test', tabId: 42 }, popup))
    .toEqual({ ok: false, error: 'permission-denied' });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toMatchObject({ eventType: 'site_denied' });

  // site_enabled (first time only)
  grantedOrigins.add('https://merchant.test/*');
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test', tabId: 42 }, popup))
    .toEqual({ ok: true, enabled: true, permitted: true });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(JSON.parse(String(fetchMock.mock.calls[1]![1]!.body))).toMatchObject({ eventType: 'site_enabled' });
  expect(await dispatch({ type: 'CLEARCHOICE_SITE_ENABLE', origin: 'https://merchant.test', tabId: 42 }, popup))
    .toEqual({ ok: true, enabled: true, permitted: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(fetchMock).toHaveBeenCalledTimes(2);

  // manual_scan (non-blocking even if fetch rejects)
  sendMessage.mockImplementationOnce(async (_tab: number, message: { requestId: string; nonce: string }) => {
    await dispatch({
      type: 'CLEARCHOICE_SUBMIT',
      nonce: message.nonce,
      batch: { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: message.requestId, findings: [] },
    }, content);
    return { ok: true, status: 'supported', findingCount: 0 };
  });
  expect(await dispatch({ type: 'CLEARCHOICE_ANALYZE' }, popup)).toEqual({ ok: true, status: 'supported', findingCount: 0 });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  expect(JSON.parse(String(fetchMock.mock.calls[2]![1]!.body))).toMatchObject({ eventType: 'manual_scan', findingCount: 0 });

  // auto_scan
  const grantState = state.grantState as { grants: Record<string, { generation: number }> };
  const generation = grantState.grants['https://merchant.test'].generation;
  expect(await dispatch({ type: 'CLEARCHOICE_AUTO_STATUS' }, content)).toEqual({ ok: true, generation });
  sendMessage.mockImplementation(async (_tab: number, message: { type: string; requestId: string; nonce: string }) => (
    message.type === 'CLEARCHOICE_FINDINGS_CHALLENGE'
      ? { type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: message.requestId, nonce: message.nonce }
      : { ok: true }
  ));
  expect(await dispatch({
    type: 'CLEARCHOICE_AUTO_SUBMIT',
    version: 1,
    generation,
    batch: { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: 'auto-scan-1', findings: [] },
  }, content)).toEqual({ ok: true, findingCount: 0 });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
  expect(JSON.parse(String(fetchMock.mock.calls[3]![1]!.body))).toMatchObject({ eventType: 'auto_scan', findingCount: 0 });

  // worker_error with sanitized message
  get.mockRejectedValueOnce(new Error('Storage failed for https://secret.test/x alice@example.com 4111-1111-1111-1111'));
  expect(await dispatch({ type: 'CLEARCHOICE_SUBSCRIPTION_LIST', version: 1 }, popup)).toEqual({ ok: false, error: 'request-failed' });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(5));
  const errorBody = JSON.parse(String(fetchMock.mock.calls[4]![1]!.body)) as Record<string, unknown>;
  expect(errorBody).toMatchObject({ eventType: 'worker_error', errorCode: 'handle_error' });
  expect(String(errorBody.errorSummary)).not.toMatch(/secret\.test|alice@example\.com|4111/);
});
