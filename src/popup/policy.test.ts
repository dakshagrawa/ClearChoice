import { afterEach, expect, it, vi } from 'vitest';
import { BETA_BUILD_ID } from '../shared/beta-telemetry-config';
import { createDefaultConsentPolicy } from '../shared/consent-policy';
import type { ConsentPolicy } from '../shared/consent-policy';
const reply = (policy: ConsentPolicy) => ({ type: 'CLEARCHOICE_POLICY_GET', version: 1, policy: structuredClone(policy) });
async function settle() { for (let i = 0; i < 40; i++) await Promise.resolve(); }
async function mount(global: ConsentPolicy['global'] = 'unset', decision?: 'exclude' | 'legacy-blocked', initial?: Promise<unknown>) {
  // Fixed fixture markup only; no user or page content is interpolated.
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  const policy = createDefaultConsentPolicy(); policy.global = global;
  if (decision) policy.sites['https://a.test'] = { decision, generation: 1 };
  let handler: ((message: Record<string, unknown>) => unknown) | undefined;
  let first = true;
  let analysis: Promise<unknown> | undefined;
  let navigate!: (id: number, change: { url: string }) => void;
  const sendMessage = vi.fn(async (message: Record<string, unknown>) => {
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_GET') return { ok: true, enabled: true, accepted: true, build: BETA_BUILD_ID };
    if (message.type === 'CLEARCHOICE_POLICY_GET') {
      if (first) { first = false; if (initial) return initial; }
      return handler ? handler(message) : reply(policy);
    }
    if (message.type === 'CLEARCHOICE_ANALYZE' && analysis) return analysis;
    if (message.type === 'CLEARCHOICE_POLICY_SET') {
      if (handler) return handler(message);
      if (message.global) policy.global = message.global as 'on' | 'off';
      if (message.futureSites) policy.futureSites = message.futureSites as 'ask' | 'approve';
      policy.generation++; return reply(policy);
    }
    if (message.type === 'CLEARCHOICE_BROWSER_ACCESS_STATUS' || message.type === 'CLEARCHOICE_BROWSER_ACCESS_REQUEST') return { permitted: false };
    if (message.type === 'CLEARCHOICE_SITE_STATUS') return { ok: true, enabled: false, permitted: false };
    if (String(message.type).startsWith('CLEARCHOICE_SITE_ENABLE')) { delete policy.sites['https://a.test']; return { ok: true, enabled: true, permitted: true }; }
    if (message.type === 'CLEARCHOICE_SITE_REVOKE') { policy.sites['https://a.test'] = { decision: 'exclude', generation: 2 }; return { ok: true, enabled: false, permitted: false }; }
    if (message.type === 'CLEARCHOICE_SUBSCRIPTION_LIST') return { type: message.type, version: 1, subscriptions: [] };
    return { type: message.type, version: 1, offset: 0, total: 0, needsReviewCount: 0, findings: [], retentionPolicy: 30 };
  });
  vi.stubGlobal('chrome', { runtime: { sendMessage }, tabs: { query: vi.fn().mockResolvedValue([{ id: 42 }]), get: vi.fn().mockResolvedValue({ id: 42, url: 'https://a.test/path' }), onUpdated: { addListener: (fn: typeof navigate) => { navigate = fn; } } }, permissions: { contains: vi.fn().mockResolvedValue(false), remove: vi.fn().mockResolvedValue(true) } });
  await import('./main'); await settle();
  const button = (action: string) => document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
  return { policy, button, sendMessage, setAnalysis: (value: Promise<unknown>) => { analysis = value; }, setHandler: (fn: typeof handler) => { handler = fn; }, navigate: () => navigate(42, { url: 'https://b.test' }) };
}
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
it.each(['on', 'off'] as const)('ignores an old startup policy read after newer explicit Global %s', async (global) => {
  let resolve!: (value: unknown) => void;
  const p = await mount('unset', undefined, new Promise((done) => { resolve = done; }));
  expect(p.button('analyze').disabled).toBe(true);
  p.button(`policy-${global}`).click(); await settle();
  expect(document.querySelector('[data-policy-status]')?.textContent).toContain(global === 'off' ? 'paused' : 'Global On');
  resolve(reply(createDefaultConsentPolicy())); await settle();
  expect(document.querySelector('[data-policy-status]')?.textContent).toContain(global === 'off' ? 'paused' : 'Global On');
  expect(p.button('analyze').disabled).toBe(global === 'off');
});
it('never re-enables Analyze or publishes stale findings after confirmed Off during analysis', async () => {
  const p = await mount('on'); let resolve!: (value: unknown) => void;
  p.setAnalysis(new Promise((done) => { resolve = done; }));
  p.button('analyze').click(); p.button('policy-off').click(); await settle();
  resolve({ ok: true, status: 'supported', findingCount: 2 }); await settle();
  expect(p.button('analyze').disabled).toBe(true); expect(p.button('restore').disabled).toBe(true);
  expect(document.querySelector('[data-analysis-status]')?.textContent).not.toContain('2 possible');
});
it('retains future opt-in and exclusions across Off and explicit On without granting this site', async () => {
  const p = await mount('on', 'exclude');
  document.querySelector<HTMLInputElement>('[data-policy-future]')!.click(); await settle();
  p.button('policy-off').click(); await settle();
  expect(document.querySelector<HTMLInputElement>('[data-policy-future]')!.disabled).toBe(true);
  expect(p.button('site-enable').disabled).toBe(true);
  p.button('policy-on').click(); await settle();
  expect(p.policy.futureSites).toBe('approve'); expect(p.policy.sites['https://a.test'].decision).toBe('exclude');
  expect(p.button('analyze').disabled).toBe(true);
  expect(p.sendMessage.mock.calls.some(([m]) => String(m.type).startsWith('CLEARCHOICE_SITE_ENABLE'))).toBe(false);
});
it.each(['unset', 'on', 'off'] as const)('renders explicit %s policy and preserves saved local controls', async (global) => {
  const p = await mount(global);
  expect(document.querySelector('[data-policy-status]')?.textContent).toContain(global === 'unset' ? 'Ask per site' : global === 'off' ? 'paused' : 'Global On');
  expect(p.button('analyze').disabled).toBe(global === 'off');
  expect(p.button('restore').disabled).toBe(global === 'off');
  expect(p.button('site-enable').disabled).toBe(global === 'off');
  if (global === 'off') expect(document.querySelector('[data-analysis-status]')?.textContent).toContain('paused');
  p.button('site-enable').click();
  if (global === 'off') expect(p.sendMessage.mock.calls.some(([m]) => String(m.type).startsWith('CLEARCHOICE_SITE_ENABLE'))).toBe(false);
  document.querySelector<HTMLButtonElement>('[data-subscription-action="add"]')!.click();
  expect(document.querySelector('form')).not.toBeNull();
});
it('requires separate Global On before exact one-field future approval, and never writes on browser setup', async () => {
  const p = await mount();
  const future = document.querySelector<HTMLInputElement>('[data-policy-future]')!;
  expect(future.checked).toBe(false); expect(future.disabled).toBe(true);
  p.button('browser-access').click(); await settle();
  expect(p.sendMessage.mock.calls.filter(([m]) => m.type === 'CLEARCHOICE_POLICY_SET')).toHaveLength(0);
  p.button('policy-on').click(); await settle();
  expect(p.sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'on' });
  future.click(); await settle();
  expect(p.sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_POLICY_SET', version: 1, futureSites: 'approve' });
  expect(future.checked).toBe(true);
  future.click(); await settle(); expect(p.policy.futureSites).toBe('ask');
  expect(document.body.textContent).toContain('does not remove already approved sites');
});
it.each(['exclude', 'legacy-blocked'] as const)('shows %s and allows deliberate fresh Enable', async (decision) => {
  const p = await mount('on', decision);
  expect(document.querySelector('[data-policy-site]')?.textContent).toContain(decision === 'exclude' ? 'excluded' : 'incomplete');
  expect(p.button('analyze').disabled).toBe(true);
  p.button('site-enable').click(); await settle();
  expect(p.button('analyze').disabled).toBe(false);
});
it('Disable writes an exclusion even without a grant or permission', async () => {
  const p = await mount('on'); expect(p.button('site-disable').disabled).toBe(false);
  p.button('site-disable').click(); await settle();
  expect(p.sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://a.test' });
  expect(document.querySelector('[data-policy-site]')?.textContent).toContain('excluded');
});
it.each(['lost acknowledgement', 'malformed', 'revocation-unsafe', 'readback failure', 'readback mismatch'])('fails closed with truthful unavailable policy after %s', async (failure) => {
  const p = await mount('on');
  p.setHandler((m) => {
    if (failure === 'readback mismatch') { const changed = structuredClone(p.policy); if (m.type === 'CLEARCHOICE_POLICY_SET') changed.global = 'off'; return reply(changed); }
    if (failure === 'revocation-unsafe') return { ok: false, error: 'revocation-unsafe' };
    if (failure === 'readback failure' && m.type === 'CLEARCHOICE_POLICY_SET') { p.policy.global = 'off'; return reply(p.policy); }
    if (failure === 'lost acknowledgement' || failure === 'readback failure') throw new Error('lost');
    return { ...reply(p.policy), surplus: true };
  });
  p.button('policy-off').click(); await settle();
  expect(p.button('analyze').disabled).toBe(true); expect(p.button('site-enable').disabled).toBe(true);
  expect(document.querySelector('[data-policy-status]')?.textContent).toContain(failure === 'revocation-unsafe' ? 'Could not confirm Global Off' : 'unavailable');
  expect(document.querySelector('[data-policy-status]')?.textContent).not.toContain('Global Off —');
});
it('does not keep claiming Off after an unconfirmed On completion', async () => {
  const p = await mount('off');
  p.setHandler(() => { throw new Error('ack lost'); });
  p.button('policy-on').click(); await settle();
  expect(document.querySelector('[data-analysis-status]')?.textContent).toContain('settings unavailable');
  expect(p.button('analyze').disabled).toBe(true);
});
it('serializes double clicks and ignores a late policy completion after navigation', async () => {
  const p = await mount('on'); let resolve!: (value: unknown) => void;
  p.setHandler(() => new Promise((done) => { resolve = done; }));
  p.button('policy-off').click(); p.button('policy-off').click();
  expect(p.sendMessage.mock.calls.filter(([m]) => m.type === 'CLEARCHOICE_POLICY_SET')).toHaveLength(1);
  p.navigate(); p.policy.global = 'off'; resolve(reply(p.policy)); await settle();
  expect(p.button('analyze').disabled).toBe(true);
  expect(document.querySelector('[data-policy-status]')?.textContent).toContain('unavailable');
});


function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
async function mountIdentityProbe(options: { outage?: boolean; access?: boolean | null; query?: Promise<unknown>; get?: Promise<unknown>; url?: string } = {}) {
  vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
  const policy = createDefaultConsentPolicy(); policy.global = 'on';
  policy.sites['https://a.test'] = { decision: 'exclude', generation: 1 };
  let updated!: (id: number, change: { url: string }) => void;
  let activated!: (info: { tabId: number }) => void;
  const query = vi.fn().mockResolvedValue([{ id: 42 }]);
  const get = vi.fn().mockResolvedValue({ id: 42, url: options.url ?? 'https://a.test/checkout' });
  if (options.query) query.mockReturnValueOnce(options.query);
  if (options.get) get.mockReturnValueOnce(options.get);
  const sendMessage = vi.fn(async (m: Record<string, unknown>) => {
    if (m.type === 'CLEARCHOICE_BETA_CONSENT_GET') return { ok: true, enabled: true, accepted: true, build: BETA_BUILD_ID };
    if (m.type === 'CLEARCHOICE_POLICY_GET') return options.outage ? { ok: false, error: 'request-failed' } : reply(policy);
    if (m.type === 'CLEARCHOICE_POLICY_SET') { policy.global = m.global as 'off'; return reply(policy); }
    if (m.type === 'CLEARCHOICE_BROWSER_ACCESS_STATUS') return { permitted: true };
    if (m.type === 'CLEARCHOICE_SUBSCRIPTION_LIST') return { type: m.type, version: 1, subscriptions: [] };
    if (m.type === 'CLEARCHOICE_REVIEW_LIST') return { type: m.type, version: 1, offset: 0, total: 0, needsReviewCount: 0, findings: [], retentionPolicy: 30 };
    return { ok: false, error: m.type === 'CLEARCHOICE_ANALYZE' ? (options.url?.startsWith('file:') ? 'local-file-unavailable' : 'restricted-page') : 'request-failed' };
  });
  const contains = vi.fn().mockImplementation(async () => { if (options.access === null) throw new Error('unknown'); return options.access ?? true; });
  const remove = vi.fn().mockResolvedValue(true);
  vi.stubGlobal('chrome', { runtime: { sendMessage }, tabs: { query, get,
    onUpdated: { addListener: (fn: typeof updated) => { updated = fn; } },
    onActivated: { addListener: (fn: typeof activated) => { activated = fn; } },
  }, permissions: { contains, remove } });
  await import('./main'); await settle();
  const button = (action: string) => document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
  return { button, sendMessage, contains, remove, get, query, updated, activated };
}
it.each([true, false, null])('combined policy/site outage offers only confirmed residual Chrome access recovery: %s', async (access) => {
  const p = await mountIdentityProbe({ outage: true, access });
  expect(p.button('site-disable').disabled).toBe(access !== true);
  for (const action of ['analyze', 'restore', 'site-enable']) { expect(p.button(action).disabled).toBe(true); p.button(action).click(); }
  expect(p.sendMessage.mock.calls.some(([m]) => ['CLEARCHOICE_ANALYZE', 'CLEARCHOICE_RESTORE', 'CLEARCHOICE_SITE_ENABLE'].includes(String(m.type)))).toBe(false);
  if (access === true) {
    expect(document.querySelector('[data-site-status]')?.textContent).toContain('Use Remove access');
    p.contains.mockResolvedValue(false); p.button('site-disable').click(); await settle();
    expect(p.remove).toHaveBeenCalledExactlyOnceWith({ origins: ['https://a.test/*'] });
    expect(p.sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_SITE_REVOKE', origin: 'https://a.test' });
    expect(document.querySelector('[data-site-status]')?.textContent).toContain('Chrome access is removed');
    expect(document.querySelector('[data-site-status]')?.textContent).toContain('could not be confirmed');
    expect(document.querySelector('[data-site-status]')?.textContent).not.toContain('Detection disabled');
    expect(p.button('site-disable').disabled).toBe(true);
  } else { p.button('site-disable').click(); expect(p.remove).not.toHaveBeenCalled(); }
});
it.each(['query', 'get'] as const)('blocks actual manual dispatch until initial %s identifies an excluded site', async (boundary) => {
  const pending = deferred<never>();
  const p = await mountIdentityProbe({ [boundary]: pending.promise });
  for (const action of ['analyze', 'restore']) { expect(p.button(action).disabled).toBe(true); p.button(action).click(); }
  expect(p.sendMessage.mock.calls.some(([m]) => ['CLEARCHOICE_ANALYZE', 'CLEARCHOICE_RESTORE'].includes(String(m.type)))).toBe(false);
  pending.resolve((boundary === 'query' ? [{ id: 42 }] : { id: 42, url: 'https://a.test' }) as never); await settle();
  expect(p.button('analyze').disabled).toBe(true); expect(p.button('restore').disabled).toBe(true);
  expect(document.querySelector('[data-policy-site]')?.textContent).toContain('excluded');
});
it.each(['query', 'get'] as const)('invalidates initial %s on tab activation and ignores stale original-tab navigation', async (boundary) => {
  const pending = deferred<never>(); const p = await mountIdentityProbe({ [boundary]: pending.promise });
  p.activated({ tabId: 99 }); p.updated(42, { url: 'https://old.test' });
  pending.resolve((boundary === 'query' ? [{ id: 42 }] : { id: 42, url: 'https://a.test' }) as never); await settle();
  expect(document.querySelector('[data-site-status]')?.textContent).toContain('Active tab changed');
  expect(p.button('analyze').disabled).toBe(true); expect(p.button('site-disable').disabled).toBe(true);
});
it('invalidates navigation while initial get is pending', async () => {
  const pending = deferred<unknown>(); const p = await mountIdentityProbe({ get: pending.promise });
  p.updated(42, { url: 'https://b.test' }); pending.resolve({ id: 42, url: 'https://a.test' }); await settle();
  expect(document.querySelector('[data-site-status]')?.textContent).toContain('Active tab changed');
  expect(p.button('analyze').disabled).toBe(true);
});
it.each(['chrome://settings', 'file:///checkout.html'])('preserves deliberate unsupported target denial after resolution: %s', async (url) => {
  const pending = deferred<unknown>(); const p = await mountIdentityProbe({ get: pending.promise, url });
  expect(p.button('analyze').disabled).toBe(true); pending.resolve({ id: 42, url }); await settle();
  expect(p.button('analyze').disabled).toBe(false); p.button('analyze').click(); await settle();
  expect(document.querySelector('[data-analysis-status]')?.textContent).toContain(url.startsWith('file:') ? 'Select Analyze this page to check this document locally.' : 'Chrome does not allow');
  if (url.startsWith('file:')) expect(document.querySelector('[data-file-analyze]')).toBeNull();
});
it('does not reopen manual actions after Off while lookup is pending', async () => {
  const pending = deferred<unknown>(); const p = await mountIdentityProbe({ query: pending.promise });
  p.button('policy-off').click(); await settle(); pending.resolve([{ id: 42 }]); await settle();
  expect(p.button('analyze').disabled).toBe(true); expect(p.button('restore').disabled).toBe(true);
});
it('settles a rejected identity lookup and preserves the worker-owned denial flow', async () => {
  const pending = deferred<unknown>(); const p = await mountIdentityProbe({ get: pending.promise });
  p.get.mockRejectedValue(new Error('closed')); pending.resolve(Promise.reject(new Error('closed'))); await settle();
  expect(document.querySelector('[data-site-status]')?.textContent).toContain('Could not check this site');
  expect(p.button('analyze').disabled).toBe(false);
  p.button('analyze').click(); await settle();
  expect(document.querySelector('[data-analysis-status]')?.textContent).toContain('Chrome does not allow');
});
it.each(['lookup', 'removal'] as const)('does not publish stale outage recovery after navigation during %s', async (boundary) => {
  const p = await mountIdentityProbe({ outage: true }); const pending = deferred<unknown>();
  if (boundary === 'lookup') p.get.mockReturnValueOnce(pending.promise);
  else p.remove.mockReturnValueOnce(pending.promise);
  p.button('site-disable').click(); await settle(); p.updated(42, { url: 'https://b.test' });
  pending.resolve(boundary === 'lookup' ? { id: 42, url: 'https://a.test' } : true); await settle();
  expect(document.querySelector('[data-site-status]')?.textContent).toContain('Active tab changed');
  expect(p.button('site-disable').disabled).toBe(true);
  if (boundary === 'lookup') expect(p.remove).not.toHaveBeenCalled();
});

it.each([true, false, null])('reports unconfirmed application revocation separately from Chrome removal readback %s', async (access) => {
  const p = await mountIdentityProbe({ outage: true });
  if (access === null) p.contains.mockRejectedValue(new Error('unknown'));
  else p.contains.mockResolvedValue(access);
  p.button('site-disable').focus(); p.button('site-disable').click(); p.button('site-disable').click();
  expect(p.button('site-disable').disabled).toBe(true);
  expect(document.activeElement).toBe(p.button('site-disable'));
  await settle();
  expect(p.remove).toHaveBeenCalledExactlyOnceWith({ origins: ['https://a.test/*'] });
  expect(p.sendMessage.mock.calls.filter(([m]) => m.type === 'CLEARCHOICE_SITE_REVOKE')).toHaveLength(1);
  expect(document.querySelector('[data-site-status]')?.textContent).not.toContain('Detection disabled');
  expect(document.querySelector('[data-site-status]')?.textContent).toContain(access === false ? 'Chrome access is removed' : access === true ? 'Revocation incomplete' : 'Revocation could not be confirmed');
  for (const action of ['analyze', 'restore', 'site-enable']) expect(p.button(action).disabled).toBe(true);
});
it('ignores stale original-tab updates once a different initial target has resolved', async () => {
  const p = await mountIdentityProbe({ url: 'https://b.test' });
  p.updated(99, { url: 'https://old.test' });
  expect(p.button('analyze').disabled).toBe(false);
  expect(document.querySelector('[data-site-status]')?.textContent).not.toContain('Active tab changed');
});
it('keeps Off closed after a rejected initial query settles', async () => {
  const pending = deferred<unknown>(); const p = await mountIdentityProbe({ query: pending.promise });
  p.button('policy-off').click(); await settle();
  pending.resolve(Promise.reject(new Error('restricted'))); await settle();
  expect(p.button('analyze').disabled).toBe(true); expect(p.button('restore').disabled).toBe(true);
});
