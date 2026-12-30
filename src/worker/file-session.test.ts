import { afterEach, expect, it, vi } from 'vitest';
// Chrome event fixtures deliberately support independently typed browser events.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const event = () => { const listeners: Array<(...args: any[]) => any> = []; return { listeners, addListener: (fn: (...args: any[]) => any) => listeners.push(fn), fire: (...args: any[]) => listeners.forEach(fn => fn(...args)) }; };
const connect = event(), messages = event(), updated = event(), activated = event(), removed = event(), permissionRemoved = event();
const state: Record<string, unknown> = {}, session: Record<string, unknown> = {};
const acceptedBetaTelemetry = () => ({
 version: 1,
 build: '1.1.1-beta.5',
 accepted: true,
 acceptedAt: '2026-12-30T05:00:00.000Z',
 installId: '123e4567-e89b-42d3-a456-426614174000',
});
const fetchMock = vi.fn<typeof fetch>(async () => new Response('{"ok":true}', { status: 202 }));
const get = vi.fn(async () => ({ ...state }));
const set = vi.fn(async (value: object) => { Object.assign(state, value); });
const allowed = vi.fn(async () => true);
const query = vi.fn(async () => [{ id: 42, windowId: 1 }]);
const tabGet = vi.fn(async () => ({ id: 42, windowId: 1, url: 'file:///owned/synthetic.html' }));
const execute = vi.fn(async () => [{ frameId: 0, documentId: 'doc-A', result: true }]);
let findings: unknown[] = [];
const send = vi.fn(async (_id: number, message: { type: string; requestId: string; nonce: string; version?: number }) => message.type === 'CLEARCHOICE_FILE_EXTRACT'
 ? { type: 'CLEARCHOICE_FILE_EXTRACT', version: message.version === 2 ? 2 : 1, requestId: message.requestId, status: 'supported', batch: { type: 'CLEARCHOICE_FINDINGS_BATCH', version: message.version === 2 ? 3 : 2, requestId: message.requestId, findings: findings.map(f => ({ ...(f as object), version: message.version === 2 ? 3 : 2, requestId: message.requestId })) } }
 : message.type === 'CLEARCHOICE_FINDINGS_CHALLENGE' ? { type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: message.requestId, nonce: message.nonce } : { ok: true, requestId: message.requestId });
const originalSend = send.getMockImplementation()!;
const openPorts: Array<{ onDisconnect: ReturnType<typeof event> }> = [];
async function boot(options: { seedBetaConsent?: boolean } = {}) {
 if (options.seedBetaConsent !== false && !Object.hasOwn(state, 'betaTelemetry')) state.betaTelemetry = acceptedBetaTelemetry();
 vi.stubGlobal('fetch', fetchMock);
 vi.stubGlobal('chrome', { runtime: { id: 'extension', onMessage: messages, onConnect: connect, sendMessage: vi.fn((message: unknown) => new Promise(resolve => messages.listeners[0](message, { id: 'extension', tab: { id: 42 }, frameId: 0, documentId: 'doc-A', url: 'file:///owned/synthetic.html' }, resolve))) }, extension: { isAllowedFileSchemeAccess: allowed }, tabs: { query, get: tabGet, sendMessage: send, onUpdated: updated, onActivated: activated, onRemoved: removed, onReplaced: event() }, action: { setBadgeText: vi.fn(async () => undefined) }, permissions: { contains: vi.fn(async () => false), onRemoved: permissionRemoved }, scripting: { executeScript: execute, getRegisteredContentScripts: vi.fn(async () => []), unregisterContentScripts: vi.fn(async () => undefined) }, storage: { local: { get, set, setAccessLevel: vi.fn(async () => undefined) }, session: { get: vi.fn(async () => session), set: vi.fn(async (value: object) => { Object.assign(session, value); }), remove: vi.fn(async () => undefined), setAccessLevel: vi.fn(async () => undefined) } } });
 await import('./index');
 await new Promise(resolve => messages.listeners[0]({ type: 'INVALID' }, {}, resolve));
 set.mockClear();
}
function port(sender: object = { id: 'extension', url: 'chrome-extension://extension/popup/index.html' }) {
 const p = { name: 'CLEARCHOICE_FILE_SESSION_V1', sender, onMessage: event(), onDisconnect: event(), postMessage: vi.fn(), disconnect: vi.fn() };
 openPorts.push(p); connect.fire(p); return p;
}
async function prepare(p: ReturnType<typeof port>) { p.onMessage.fire({ type: 'FILE_PREPARE', version: 1 }); await vi.waitFor(() => expect(p.postMessage).toHaveBeenCalled()); return p.postMessage.mock.calls.at(-1)![0].intentId; }
afterEach(async () => { window.dispatchEvent(new Event('pagehide')); document.body.replaceChildren(); vi.useRealTimers(); await new Promise(resolve=>setTimeout(resolve,0)); vi.restoreAllMocks(); delete (window as Window & {__clearchoiceContentListenerInstalled__?:true}).__clearchoiceContentListenerInstalled__; for (const p of openPorts.splice(0)) p.onDisconnect.fire(); vi.useRealTimers(); fetchMock.mockReset().mockImplementation(async () => new Response('{"ok":true}', { status: 202 })); send.mockImplementation(originalSend); tabGet.mockResolvedValue({ id: 42, windowId: 1, url: 'file:///owned/synthetic.html' }); vi.resetModules(); vi.unstubAllGlobals(); vi.clearAllMocks(); for (const e of [connect, messages, updated, activated, removed, permissionRemoved]) e.listeners.length = 0; for (const k of Object.keys(state)) delete state[k]; for (const k of Object.keys(session)) delete session[k]; findings = []; allowed.mockResolvedValue(true); execute.mockResolvedValue([{ frameId: 0, documentId: 'doc-A', result: true }]); query.mockResolvedValue([{ id: 42, windowId: 1 }]); });
it.each([0, 1])('real registered Port accepts %i screened findings without file persistence', async count => {
 await boot(); const before = structuredClone(state); findings = count ? [{ kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Recurring charge detected ($12 per month).' }] : [];
 const p = port(); const intentId = await prepare(p); expect(intentId).toMatch(/^[a-f0-9]{32}$/); expect(send).not.toHaveBeenCalled();
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId });
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'FILE_RESULT', findingCount: count })));
 expect(state).toEqual(before); expect(set).not.toHaveBeenCalled(); expect(JSON.stringify(p.postMessage.mock.calls)).not.toMatch(/owned|synthetic|file:|documentId|requestId/);
 p.onDisconnect.fire();
});
it('disconnect during permission acquisition cancels before injection', async () => {
 await boot(); let finish!: (v: boolean) => void; allowed.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
 const p = port(); p.onMessage.fire({ type: 'FILE_PREPARE', version: 1 }); await vi.waitFor(() => expect(finish).toBeTypeOf('function')); p.onDisconnect.fire(); finish(true);
 await new Promise(resolve => setTimeout(resolve, 30)); expect(execute).not.toHaveBeenCalled(); expect(p.postMessage).not.toHaveBeenCalled();
});
it.each([
 { id: 'other', url: 'chrome-extension://extension/popup/index.html' },
 { id: 'extension', url: 'chrome-extension://extension/popup/index.html', tab: { id: 42 } },
 { id: 'extension', origin: 'null' },
 { id: 'extension', url: 'chrome-extension://extension/popup/index.html?forged' },
])('rejects untrusted Port sender %j', async sender => {
 await boot(); const p = port(sender); p.onMessage.fire({ type: 'FILE_PREPARE', version: 1 }); expect(p.disconnect).toHaveBeenCalledOnce(); expect(execute).not.toHaveBeenCalled();
});
it.each(['permission', 'activeTab', 'non-html', 'http'])('fails closed at %s without file writes', async mode => {
 await boot(); if (mode === 'permission') allowed.mockResolvedValue(false);
 if (mode === 'activeTab') execute.mockRejectedValueOnce(new Error('Cannot access'));
 if (mode === 'non-html') execute.mockResolvedValueOnce([{ frameId: 0, documentId: 'doc-A', result: false }]);
 if (mode === 'http') tabGet.mockResolvedValue({ id: 42, windowId: 1, url: 'https://synthetic.test' });
 const p = port(); await prepare(p); expect(p.postMessage).toHaveBeenLastCalledWith({ type: 'FILE_CLEAR', version: 1, status: mode === 'permission' ? 'file-access-required' : 'unavailable' }); expect(send).not.toHaveBeenCalled(); expect(set).not.toHaveBeenCalled();
});
it.each(['surplus', 'version', 'wrong-intent', 'wrong-document', 'permission-loss', 'replay'])('rejects %s approval', async mode => {
 await boot(); const p = port(); const intentId = await prepare(p);
 if (mode === 'wrong-document') execute.mockResolvedValue([{ frameId: 0, documentId: 'retained-old', result: true }]);
 if (mode === 'permission-loss') allowed.mockResolvedValue(false);
 const message = { type: 'FILE_APPROVE', version: mode === 'version' ? 2 : 1, intentId: mode === 'wrong-intent' ? 'b'.repeat(32) : intentId, ...(mode === 'surplus' ? { path: 'forbidden' } : {}) };
 p.onMessage.fire(message); if (mode === 'replay') p.onMessage.fire(message);
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_CLEAR' })));
 expect(p.postMessage.mock.calls.some(([r]) => r.type === 'FILE_RESULT')).toBe(false); expect(set).not.toHaveBeenCalled();
});
it.each(['disconnect', 'revoke', 'navigation', 'activation', 'off', 'retained-current'])('fences extraction completion after %s', async mode => {
 await boot(); const p = port(); const intentId = await prepare(p); const baseline = structuredClone(state);
 let finish!: () => void;
 send.mockImplementationOnce(async (id, message) => { const response = await originalSend(id, message); await new Promise<void>(resolve => { finish = resolve; }); return response; });
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId }); await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
 if (mode === 'disconnect') p.onDisconnect.fire();
 if (mode === 'revoke') p.onMessage.fire({ type: 'FILE_REVOKE', version: 1, intentId });
 if (mode === 'navigation') updated.fire(42, { url: 'file:///owned/replacement.html' });
 if (mode === 'activation') activated.fire({ tabId: 43 });
 if (mode === 'off') messages.fire({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, { id: 'extension', url: 'chrome-extension://extension/popup/index.html' }, () => undefined);

 if (mode === 'retained-current') { let challenges = 0; send.mockImplementation(async (id, message) => message.type === 'CLEARCHOICE_FINDINGS_CHALLENGE' && ++challenges === 2 ? { ok: true, requestId: message.requestId } : originalSend(id, message)); }

 finish(); await new Promise(resolve => setTimeout(resolve, 30));
 expect(p.postMessage.mock.calls.some(([r]) => r.type === 'FILE_RESULT')).toBe(false);
 if (mode !== 'off') expect(state).toEqual(baseline);
});
it('rejects privacy-unsafe and surplus candidate payloads without persistence', async () => {
 await boot(); findings = [{ kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'card 4111 1111 1111 1111' }];
 const p = port(); const intentId = await prepare(p); p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId });
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_CLEAR' }))); expect(set).not.toHaveBeenCalled();
});
it.each([0, 1])('integrates real worker Port, content listener and popup rendering for %i accepted findings', async count => {
 await boot(); vi.stubGlobal('location', { protocol: 'file:', origin: 'null' });
 // Owned, inert synthetic fixture only. No user file is read or loaded.
 document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section></section><button>Place order</button></main>';
 if (count) document.querySelector('section')!.textContent = 'Membership renews automatically for $12 per month until cancelled.';
 const before = structuredClone(state); const p = port(); const clientMessages = event(), clientDisconnect = event();
 const client = { onMessage: clientMessages, onDisconnect: clientDisconnect, postMessage: (value: unknown) => p.onMessage.fire(value), disconnect: () => { p.onDisconnect.fire(); clientDisconnect.fire(); } };
 Object.assign(chrome.runtime, { connect: () => client, sendMessage: vi.fn((message: unknown) => new Promise(resolve => messages.listeners[0](message, { id: 'extension', tab: { id: 42 }, frameId: 0, documentId: 'doc-A', url: 'file:///owned/synthetic.html' }, resolve))) });
 p.postMessage.mockImplementation(value => clientMessages.fire(value));
 await import('../content/index');
 send.mockImplementation((_id, message) => new Promise(resolve => { messages.listeners[1](message, { id: 'extension' }, resolve); }));
 const root = document.createElement('div'); document.body.append(root);
 const { mountFileAnalysis } = await import('../popup/file-session'); const ui = mountFileAnalysis(root, () => true); ui.setTarget(true); ui.analyze();
 await vi.waitFor(() => expect(root.textContent).toContain(count ? '1 possible signal' : 'No matching signals'));
 const host = Array.from(document.querySelectorAll('div')).find(element => element.shadowRoot?.textContent?.includes('ClearChoice findings') || element.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 expect(host.shadowRoot?.textContent?.includes('Recurring charge detected ($12 per month).')).toBe(count === 1);
 expect(host.shadowRoot?.textContent?.includes('Membership renews automatically')).toBe(false);
 expect(state).toEqual(before); expect(set).not.toHaveBeenCalled(); expect(chrome.storage.session.set).not.toHaveBeenCalled(); expect(chrome.action.setBadgeText).not.toHaveBeenCalled();
 expect(await chrome.storage.local.get(null)).toEqual(before); expect(await chrome.storage.session.get(null)).toEqual({}); expect(JSON.stringify(await chrome.storage.local.get(null))).not.toMatch(/file:|synthetic|Membership|\$12\/mo/);
 client.disconnect(); expect(host.isConnected).toBe(true);
 updated.fire(42, { url: 'file:///owned/replacement.html' }); await vi.waitFor(() => expect(host.isConnected).toBe(false));
 window.dispatchEvent(new Event('pagehide')); delete (window as Window & { __clearchoiceContentListenerInstalled__?: true }).__clearchoiceContentListenerInstalled__; document.body.replaceChildren();
});
it.each(['permission', 'probe', 'injection', 'exact-challenge', 'current-challenge', 'final-probe'])('navigation during deferred %s cannot publish a file result', async boundary => {
 await boot(); const p = port(); const intentId = await prepare(p); let finish!: () => void;
 const pause = () => new Promise<void>(resolve => { finish = resolve; });
 if (boundary === 'permission') allowed.mockImplementationOnce(async () => { await pause(); return true; });
 if (['probe', 'injection', 'final-probe'].includes(boundary)) {
  let calls = 0; const at = boundary === 'probe' ? 1 : boundary === 'injection' ? 2 : 3;
  execute.mockImplementation(async () => { if (++calls === at) await pause(); return [{ frameId: 0, documentId: 'doc-A', result: true }]; });
 }
 if (boundary.endsWith('challenge')) {
  let calls = 0; send.mockImplementation(async (id, message) => { if (message.type === 'CLEARCHOICE_FINDINGS_CHALLENGE' && ++calls === (boundary === 'exact-challenge' ? 1 : 2)) await pause(); return originalSend(id, message); });
 }
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId }); await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
 updated.fire(42, { status: 'loading' }); finish(); await new Promise(resolve => setTimeout(resolve, 30));
 expect(p.postMessage.mock.calls.some(([r]) => r.type === 'FILE_RESULT')).toBe(false); expect(set).not.toHaveBeenCalled();
});
it('stale completion cannot clear a newer owner on the same Port', async () => {
 await boot(); const p = port(); const oldIntent = await prepare(p); let finish!: () => void;
 send.mockImplementationOnce(async (id, message) => { const response = await originalSend(id, message); await new Promise<void>(resolve => { finish = resolve; }); return response; });
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId: oldIntent }); await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
 p.onMessage.fire({ type: 'FILE_PREPARE', version: 1 }); await vi.waitFor(() => expect(p.postMessage.mock.calls.filter(([r]) => r.type === 'FILE_READY')).toHaveLength(2));
 const intentId = p.postMessage.mock.calls.at(-1)![0].intentId; expect(intentId).not.toBe(oldIntent); finish();
 await new Promise(resolve => setTimeout(resolve, 30)); expect(p.postMessage).toHaveBeenLastCalledWith({ type: 'FILE_READY', version: 1, intentId });
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId }); await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_RESULT', intentId })));
});
it.each(['subframe', 'wrong-document', 'wrong-extension', 'null-origin-only', 'current'])('content lifecycle invalidation requires exact file sender binding: %s', async mode => {
 await boot(); const p = port(); const intentId = await prepare(p); p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId });
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_RESULT' })));
 const requestId = send.mock.calls.find(([, m]) => m.type === 'CLEARCHOICE_FILE_EXTRACT')![1].requestId;
 const sender = { id: mode === 'wrong-extension' ? 'other' : 'extension', tab: { id: 42 }, frameId: mode === 'subframe' ? 1 : 0, documentId: mode === 'wrong-document' ? 'old' : 'doc-A', url: 'file:///owned/synthetic.html', origin: 'null' };
 messages.fire({ type: 'CLEARCHOICE_FILE_INVALIDATE', version: 1, requestId }, mode === 'null-origin-only' ? { id: 'extension', origin: 'null' } : sender, () => undefined);
 expect(p.postMessage.mock.calls.at(-1)![0].type).toBe('FILE_RESULT');
 send.mockClear(); updated.fire(42, { status: 'loading' });
 expect(send.mock.calls.some(([, m]) => m.type === 'CLEARCHOICE_FILE_CLEAR')).toBe(mode !== 'current');
});
it('worker recreation cannot use the old intent or reconstruct file approval', async () => {
 await boot(); const old = port(); const intentId = await prepare(old); const baseline = structuredClone(state);
 old.onDisconnect.fire(); connect.listeners.length = 0; messages.listeners.length = 0; vi.resetModules(); await boot();
 const fresh = port(); fresh.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId }); await new Promise(resolve => setTimeout(resolve, 20));
 expect(send).not.toHaveBeenCalled(); expect(fresh.postMessage).not.toHaveBeenCalled(); expect(state).toEqual(baseline); expect(set).not.toHaveBeenCalled();
});
it('pending Global Off veto blocks a newly opened file Port before policy persistence settles', async () => {
 await boot(); let finish!: () => void;
 set.mockImplementationOnce(async value => { await new Promise<void>(resolve => { finish = resolve; }); Object.assign(state, value); });
 const off = new Promise(resolve => messages.fire({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, { id: 'extension', url: 'chrome-extension://extension/popup/index.html' }, resolve));
 await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
 const p = port(); await prepare(p); expect(p.postMessage).toHaveBeenLastCalledWith({ type: 'FILE_CLEAR', version: 1, status: 'unavailable' });
 expect(execute).not.toHaveBeenCalled(); finish(); await off;
});
it('navigation while target acquisition is pending invalidates the unbound owner', async () => {
 await boot(); let finish!: () => void;
 query.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([{ id: 42, windowId: 1 }]); }));
 const p = port(); p.onMessage.fire({ type: 'FILE_PREPARE', version: 1 }); await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
 updated.fire(42, { status: 'loading' }); finish();
 await new Promise(resolve => setTimeout(resolve, 30));
 expect(p.postMessage.mock.calls.some(([r]) => r.type === 'FILE_READY')).toBe(false);
 expect(execute).not.toHaveBeenCalled();
});
it.each(['disconnect', 'navigation', 'off'])('a pending display acknowledgement cannot complete after %s', async mode => {
 await boot(); const p = port(); const intentId = await prepare(p); let finish!: () => void;
 send.mockImplementation(async (id, message) => {
  const response = await originalSend(id, message);
  if (message.type === 'CLEARCHOICE_FILE_PUBLISH') await new Promise<void>(resolve => { finish = resolve; });
  return response;
 });
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId }); await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
 if (mode === 'disconnect') p.onDisconnect.fire();
 if (mode === 'navigation') updated.fire(42, { status: 'loading' });
 if (mode === 'off') messages.fire({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, { id: 'extension', url: 'chrome-extension://extension/popup/index.html' }, () => undefined);
 expect(send.mock.calls.some(([, m]) => m.type === 'CLEARCHOICE_FILE_CLEAR')).toBe(true);
 finish(); await new Promise(resolve => setTimeout(resolve, 30)); expect(p.postMessage.mock.calls.some(([r]) => r.type === 'FILE_RESULT')).toBe(false);
});
it('expires an intent without approval and rejects its later reuse', async () => {
 await boot(); const p = port(); const intentId = await prepare(p); vi.useFakeTimers(); vi.setSystemTime(Date.now() + 31_000);
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId }); await vi.advanceTimersByTimeAsync(0);
 expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_CLEAR' })); expect(send).not.toHaveBeenCalled();
});
it('Global Off reaches existing listeners even with no remembered file owner', async () => {
 await boot();
 messages.fire({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, { id: 'extension', url: 'chrome-extension://extension/popup/index.html' }, () => undefined);
 await vi.waitFor(() => expect(send).toHaveBeenCalledWith(42, expect.objectContaining({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch: expect.any(Number) }), { frameId: 0 }));
});

it.each(['delivered', 'unavailable'])('permission removal after worker restart: %s retained real content card', async delivery => {
 await boot(); vi.stubGlobal('location', { protocol: 'file:', origin: 'null' });
 document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically for $12 per month until cancelled.</section><button>Place order</button></main>';
 await import('../content/index'); const content = messages.listeners[1];
 send.mockImplementation((_id, message) => new Promise(resolve => content(message, { id: 'extension' }, resolve)));
 const p = port(); const intentId = await prepare(p); p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId });
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_RESULT' })));
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 expect(host.isConnected).toBe(true); p.onDisconnect.fire();
 for (const e of [connect, messages, updated, activated, removed, permissionRemoved]) e.listeners.length = 0;
 vi.resetModules(); await boot(); send.mockClear();
 if (delivery === 'unavailable') send.mockRejectedValueOnce(new Error('document unavailable'));
 permissionRemoved.fire({ origins: ['file:///*'] });
 await vi.waitFor(() => expect(send).toHaveBeenCalled());
 if (delivery === 'delivered') await vi.waitFor(() => expect(host.isConnected).toBe(false));
 else { await new Promise(resolve => setTimeout(resolve, 30)); expect(host.isConnected).toBe(true); }
 expect(session).toEqual({});
 window.dispatchEvent(new Event('pagehide')); delete (window as Window & { __clearchoiceContentListenerInstalled__?: true }).__clearchoiceContentListenerInstalled__; document.body.replaceChildren();
});

it('deferred Off broadcast cannot erase a newly authorized real card', async () => {
 await boot(); vi.stubGlobal('location', { protocol: 'file:', origin: 'null' });
 document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically for $12 per month until cancelled.</section><button>Place order</button></main>';
 await import('../content/index'); const content = messages.listeners[1];
 send.mockImplementation((_id, message) => new Promise(resolve => content(message, { id: 'extension' }, resolve)));
 let release!: () => void;
 query.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve([{ id: 42, windowId: 1 }]); }));
 const policy = (global: string) => new Promise(resolve => messages.listeners[0]({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global }, { id: 'extension', url: 'chrome-extension://extension/popup/index.html' }, resolve));
 await policy('off'); await policy('on');
 const p = port(); const intentId = await prepare(p); p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId });
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_RESULT' })));
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 expect(host.isConnected).toBe(true); release(); await new Promise(resolve => setTimeout(resolve, 30)); expect(host.isConnected).toBe(true);
 window.dispatchEvent(new Event('pagehide')); delete (window as Window & { __clearchoiceContentListenerInstalled__?: true }).__clearchoiceContentListenerInstalled__; document.body.replaceChildren();
});

it('permission removal tolerates failed best-effort delivery without injection', async () => {
 await boot(); send.mockRejectedValue(new Error('document unavailable'));
 permissionRemoved.fire({ origins: ['file:///*'] });
 await vi.waitFor(() => expect(send).toHaveBeenCalledWith(42, expect.objectContaining({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', epoch: expect.any(Number) }), { frameId: 0 }));
 expect(execute).not.toHaveBeenCalled();
});
it('non-global policy invalidation also attempts passive cleanup', async () => {
 await boot();
 messages.fire({ type: 'CLEARCHOICE_POLICY_SET', version: 1, futureSites: 'approve' }, { id: 'extension', url: 'chrome-extension://extension/popup/index.html' }, () => undefined);
 await vi.waitFor(() => expect(send).toHaveBeenCalledWith(42, expect.objectContaining({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', epoch: expect.any(Number) }), { frameId: 0 }));
 expect(execute).not.toHaveBeenCalled();
});

it.each(['same worker', 'recreated worker'])('an already dispatched but delayed Off message preserves a later real card with %s', async lifecycle => {
 await boot(); vi.stubGlobal('location', { protocol: 'file:', origin: 'null' });
 document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically for $12 per month until cancelled.</section><button>Place order</button></main>';
 await import('../content/index'); const content = messages.listeners[1]; let release!: () => void;
 send.mockImplementation((_id, message) => new Promise(resolve => {
  if (message.type === 'CLEARCHOICE_FILE_CLEAR_ALL' && !release) release = () => content(message, { id: 'extension' }, resolve);
  else if (message.type === 'CLEARCHOICE_FILE_CLEAR_ALL') content(message, { id: 'extension' }, resolve);
  else content(message, { id: 'extension' }, resolve);
 }));
 const policy = (global: string) => new Promise(resolve => messages.listeners[0]({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global }, { id: 'extension', url: 'chrome-extension://extension/popup/index.html' }, resolve));
 await policy('off'); await vi.waitFor(() => expect(release).toBeTypeOf('function'));
 if (lifecycle === 'recreated worker') { for (const e of [connect, messages, updated, activated, removed, permissionRemoved]) e.listeners.length = 0; vi.resetModules(); await boot(); }
 await policy('on');
 const p = port(); const intentId = await prepare(p); p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId });
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_RESULT' })));
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 release(); await new Promise(resolve => setTimeout(resolve, 30)); expect(host.isConnected).toBe(true);
 window.dispatchEvent(new Event('pagehide')); delete (window as Window & { __clearchoiceContentListenerInstalled__?: true }).__clearchoiceContentListenerInstalled__; document.body.replaceChildren();
});

it('permission event synchronously vetoes old work without session writes', async () => {
 await boot(); const old = port(); const oldIntent = await prepare(old);
 permissionRemoved.fire({ origins: ['file:///*'] });
 old.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId: oldIntent });
 expect(old.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_CLEAR' }));
 await vi.waitFor(() => expect(send).toHaveBeenCalledWith(42, expect.objectContaining({ type: 'CLEARCHOICE_FILE_CLEAR_ALL' }), { frameId: 0 }));
 expect(chrome.storage.session.set).not.toHaveBeenCalled();
});
it('session failure does not prevent best-effort cleanup', async () => {
 await boot(); vi.mocked(chrome.storage.session.get).mockRejectedValue(new Error('session unavailable'));
 permissionRemoved.fire({ origins: ['file:///*'] });
 await vi.waitFor(() => expect(send).toHaveBeenCalledWith(42, expect.objectContaining({ type: 'CLEARCHOICE_FILE_CLEAR_ALL' }), { frameId: 0 }));
 const p = port(); await prepare(p); expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_CLEAR', status: 'unavailable' }));
 expect(execute).not.toHaveBeenCalled();
});

it.each(['off-on', 'same-epoch'])('late old extraction cannot erase a fresh real card: %s', async mode => {
 await boot(); vi.stubGlobal('location', { protocol: 'file:', origin: 'null' });
 document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically for $12 per month until cancelled.</section><button>Place order</button></main>';
 await import('../content/index'); const content = messages.listeners[1]; let release!: () => void;
 Object.assign(chrome.runtime, { sendMessage: vi.fn((message: unknown) => new Promise(resolve => messages.listeners[0](message, { id: 'extension', tab: { id: 42 }, frameId: 0, documentId: 'doc-A', url: 'file:///owned/synthetic.html' }, resolve))) });
 send.mockImplementation((_id, message) => new Promise(resolve => {
  if (message.type === 'CLEARCHOICE_FILE_EXTRACT' && !release) release = () => content(message, { id: 'extension' }, resolve);
  else content(message, { id: 'extension' }, resolve);
 }));
 const old = port(); const first = await prepare(old); old.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId: first });
 await vi.waitFor(() => expect(release).toBeTypeOf('function'));
 if (mode === 'off-on') {
  const policy = (global: string) => new Promise(resolve => messages.listeners[0]({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global }, { id: 'extension', url: 'chrome-extension://extension/popup/index.html' }, resolve));
  await policy('off'); await policy('on');
 }
 const fresh = port(); const next = await prepare(fresh); fresh.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId: next });
 await vi.waitFor(() => expect(fresh.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_RESULT' })));
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 expect(host.isConnected).toBe(true); release(); await new Promise(resolve => setTimeout(resolve, 30)); expect(host.isConnected).toBe(true);
 window.dispatchEvent(new Event('pagehide')); delete (window as Window & { __clearchoiceContentListenerInstalled__?: true }).__clearchoiceContentListenerInstalled__; document.body.replaceChildren();
});

it('dismissal cannot be undone by replay while worker invalidation is delayed', async () => {
 await boot(); vi.stubGlobal('location', { protocol: 'file:', origin: 'null' });
 document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically for $12 per month until cancelled.</section><button>Place order</button></main>';
 await import('../content/index'); const content = messages.listeners[1];
 let extract: { type: string; requestId: string; nonce: string } | undefined; let releasePublish!: () => void;
 Object.assign(chrome.runtime, { sendMessage: vi.fn((message: { type: string }) => message.type === 'CLEARCHOICE_FILE_INVALIDATE' ? new Promise(() => undefined) : new Promise(resolve => messages.listeners[0](message, { id: 'extension', tab: { id: 42 }, frameId: 0, documentId: 'doc-A', url: 'file:///owned/synthetic.html' }, resolve))) });
 send.mockImplementation((_id, message) => new Promise(resolve => {
  if (message.type === 'CLEARCHOICE_FILE_EXTRACT') extract = message;
  if (message.type === 'CLEARCHOICE_FILE_PUBLISH') content(message, { id: 'extension' }, (reply: Awaited<ReturnType<typeof originalSend>>) => { releasePublish = () => resolve(reply); });
  else content(message, { id: 'extension' }, resolve);
 }));
 const p = port(); const intent = await prepare(p); p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId: intent });
 await vi.waitFor(() => expect(releasePublish).toBeTypeOf('function'));
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 host.shadowRoot!.querySelector('button')!.click(); expect(host.isConnected).toBe(false);
 const replay = await new Promise(resolve => content(extract, { id: 'extension' }, resolve));
 expect(replay).toEqual({ ok: false, error: 'request-failed' });
 releasePublish(); window.dispatchEvent(new Event('pagehide')); delete (window as Window & { __clearchoiceContentListenerInstalled__?: true }).__clearchoiceContentListenerInstalled__; document.body.replaceChildren();
});

it.each(['wrong-extension', 'subframe', 'wrong-document', 'popup'])('admission rejects %s sender without consuming owner', async mode => {
 await boot(); const p = port(); const intent = await prepare(p); let deliver!: () => void; let captured!: { requestId: string };
 send.mockImplementation((id, message) => message.type === 'CLEARCHOICE_FILE_EXTRACT' ? new Promise(resolve => { captured = message; deliver = () => { void originalSend(id, message).then(resolve); }; }) : originalSend(id, message));
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId: intent }); await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
 const sender = mode === 'popup' ? { id: 'extension', url: 'chrome-extension://extension/popup/index.html' } : { id: mode === 'wrong-extension' ? 'other' : 'extension', tab: { id: 42 }, frameId: mode === 'subframe' ? 1 : 0, documentId: mode === 'wrong-document' ? 'other' : 'doc-A', url: 'file:///owned/synthetic.html' };
 expect(await new Promise(resolve => messages.listeners[0]({ type: 'CLEARCHOICE_FILE_ADMIT', version: 1, requestId: captured.requestId }, sender, resolve))).toEqual({ ok: false, error: 'request-failed' });
 deliver(); await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_RESULT' })));
});

it('late obsolete session write cannot keep a real card after a later worker revokes', async () => {
 await boot(); let release!: () => void;
 vi.mocked(chrome.storage.session.set).mockImplementationOnce(async value => { await new Promise<void>(resolve => { release = resolve; }); Object.assign(session, value); });
 const legacyWrite = chrome.storage.session.set({ 'clearchoice.invalidationEpoch': 1 }); await vi.waitFor(() => expect(release).toBeTypeOf('function'));
 for (const e of [connect, messages, updated, activated, removed, permissionRemoved]) e.listeners.length = 0;
 vi.resetModules(); await boot();
 await chrome.storage.session.set({ 'clearchoice.invalidationEpoch': 1 });
 await chrome.storage.session.set({ 'clearchoice.invalidationEpoch': 2 });
 vi.stubGlobal('location', { protocol: 'file:', origin: 'null' });
 document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically for $12 per month until cancelled.</section><button>Place order</button></main>';
 await import('../content/index'); const content = messages.listeners[1];
 send.mockImplementation((_id, message) => new Promise(resolve => content(message, { id: 'extension' }, resolve)));
 const p = port(); const intent = await prepare(p); p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId: intent });
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_RESULT' })));
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 expect(host.isConnected).toBe(true); release(); await legacyWrite; expect(session['clearchoice.invalidationEpoch']).toBe(1);
 for (const e of [connect, messages, updated, activated, removed, permissionRemoved]) e.listeners.length = 0;
 vi.resetModules(); await boot(); permissionRemoved.fire({ origins: ['file:///*'] });
 await vi.waitFor(() => expect(host.isConnected).toBe(false));
 window.dispatchEvent(new Event('pagehide')); delete (window as Window & { __clearchoiceContentListenerInstalled__?: true }).__clearchoiceContentListenerInstalled__; document.body.replaceChildren();
});

it('stale cleanup validates a live pending publication before its acknowledgement', async () => {
 await boot(); vi.stubGlobal('location', { protocol: 'file:', origin: 'null' });
 document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically for $12 per month until cancelled.</section><button>Place order</button></main>';
 await import('../content/index'); const content = messages.listeners[1]; let release!: () => void;
 send.mockImplementation((_id, message) => new Promise(resolve => {
  if (message.type === 'CLEARCHOICE_FILE_PUBLISH') content(message, { id: 'extension' }, (reply: Awaited<ReturnType<typeof originalSend>>) => { release = () => resolve(reply); });
  else content(message, { id: 'extension' }, resolve);
 }));
 const p = port(); const intent = await prepare(p); p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId: intent });
 await vi.waitFor(() => expect(release).toBeTypeOf('function'));
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 await new Promise(resolve => content({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch: 1 }, { id: 'extension' }, resolve));
 expect(host.isConnected).toBe(true); release();
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_RESULT' })));
 window.dispatchEvent(new Event('pagehide')); delete (window as Window & { __clearchoiceContentListenerInstalled__?: true }).__clearchoiceContentListenerInstalled__; document.body.replaceChildren();
});
it.each(['wrong-extension', 'subframe', 'wrong-document', 'popup'])('cleanup validation denies %s', async mode => {
 await boot(); const p = port(); const intent = await prepare(p); p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId: intent });
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_RESULT' })));
 const requestId = send.mock.calls.find(([, m]) => m.type === 'CLEARCHOICE_FILE_EXTRACT')![1].requestId;
 const sender = mode === 'popup' ? { id: 'extension', url: 'chrome-extension://extension/popup/index.html' } : { id: mode === 'wrong-extension' ? 'other' : 'extension', tab: { id: 42 }, frameId: mode === 'subframe' ? 1 : 0, documentId: mode === 'wrong-document' ? 'other' : 'doc-A', url: 'file:///owned/synthetic.html' };
 expect(await new Promise(resolve => messages.listeners[0]({ type: 'CLEARCHOICE_FILE_VALIDATE', version: 1, requestId }, sender, resolve))).toEqual({ ok: false, error: 'request-failed' });
});

it('completed display validation rechecks file permission', async () => {
 await boot(); const p = port(); const intent = await prepare(p); p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId: intent });
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_RESULT' })));
 const requestId = send.mock.calls.find(([, m]) => m.type === 'CLEARCHOICE_FILE_EXTRACT')![1].requestId;
 const sender = { id: 'extension', tab: { id: 42 }, frameId: 0, documentId: 'doc-A', url: 'file:///owned/synthetic.html' };
 const validate = () => new Promise(resolve => messages.listeners[0]({ type: 'CLEARCHOICE_FILE_VALIDATE', version: 1, requestId }, sender, resolve));
 expect(await validate()).toEqual({ ok: true, requestId }); allowed.mockResolvedValue(false);
 expect(await validate()).toEqual({ ok: false, error: 'request-failed' });
});

it.each([0, 1])('v2 integrates real worker Port, content listener and popup with slash finding count %i', async count => {
 await boot(); vi.stubGlobal('location', { protocol: 'file:', origin: 'null' });
 // Owned, inert synthetic fixture only. No user file is read or loaded.
 document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section></section><button>Place order</button></main>';
 if (count) document.querySelector('section')!.textContent = 'Membership renews automatically for $12/mo until cancelled.';
 const before = structuredClone(state); const p = port(); const clientMessages = event(), clientDisconnect = event();
 const client = { onMessage: clientMessages, onDisconnect: clientDisconnect, postMessage: (value: unknown) => p.onMessage.fire(value), disconnect: () => { p.onDisconnect.fire(); clientDisconnect.fire(); } };
 Object.assign(chrome.runtime, { connect: () => client, sendMessage: vi.fn((message: unknown) => new Promise(resolve => messages.listeners[0](message, { id: 'extension', tab: { id: 42 }, frameId: 0, documentId: 'doc-A', url: 'file:///owned/synthetic.html' }, resolve))) });
 p.postMessage.mockImplementation(value => clientMessages.fire(value));
 await import('../content/index');
 send.mockImplementation((_id, message) => new Promise(resolve => { messages.listeners[1](message, { id: 'extension' }, resolve); }));
 const root = document.createElement('div'); document.body.append(root);
 const { mountFileAnalysis } = await import('../popup/file-session'); const ui = mountFileAnalysis(root, () => true); ui.setTarget(true); ui.analyze();
 await vi.waitFor(() => expect(root.textContent).toContain(count ? '1 possible signal' : 'No matching signals'));
 const host = Array.from(document.querySelectorAll('div')).find(element => element.shadowRoot?.textContent?.includes('ClearChoice findings') || element.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 expect(host.shadowRoot?.textContent?.includes('Recurring charge detected ($12 per month).')).toBe(count === 1);
 expect(host.shadowRoot?.textContent?.includes('Membership renews automatically')).toBe(false);
 expect(state).toEqual(before); expect(set).not.toHaveBeenCalled(); expect(chrome.storage.session.set).not.toHaveBeenCalled(); expect(chrome.action.setBadgeText).not.toHaveBeenCalled();
 expect(await chrome.storage.local.get(null)).toEqual(before); expect(await chrome.storage.session.get(null)).toEqual({}); expect(JSON.stringify(await chrome.storage.local.get(null))).not.toMatch(/file:|synthetic|Membership|\$12\/mo/);
 client.disconnect(); expect(host.isConnected).toBe(true);
 updated.fire(42, { url: 'file:///owned/replacement.html' }); await vi.waitFor(() => expect(host.isConnected).toBe(false));
 window.dispatchEvent(new Event('pagehide')); delete (window as Window & { __clearchoiceContentListenerInstalled__?: true }).__clearchoiceContentListenerInstalled__; document.body.replaceChildren();
});

it.each(['disconnect', 'revoke', 'navigation', 'activation', 'off', 'retained-current'])('v2 fences extraction completion after %s', async mode => {
 await boot(); const p = port(); const intentId = await prepareV2(p); const baseline = structuredClone(state);
 let finish!: () => void;
 send.mockImplementationOnce(async (id, message) => { const response = await originalSend(id, message); await new Promise<void>(resolve => { finish = resolve; }); return response; });
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 2, intentId }); await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
 if (mode === 'disconnect') p.onDisconnect.fire();
 if (mode === 'revoke') p.onMessage.fire({ type: 'FILE_REVOKE', version: 2, intentId });
 if (mode === 'navigation') updated.fire(42, { url: 'file:///owned/replacement.html' });
 if (mode === 'activation') activated.fire({ tabId: 43 });
 if (mode === 'off') messages.fire({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, { id: 'extension', url: 'chrome-extension://extension/popup/index.html' }, () => undefined);

 if (mode === 'retained-current') { let challenges = 0; send.mockImplementation(async (id, message) => message.type === 'CLEARCHOICE_FINDINGS_CHALLENGE' && ++challenges === 2 ? { ok: true, requestId: message.requestId } : originalSend(id, message)); }

 finish(); await new Promise(resolve => setTimeout(resolve, 30));
 expect(p.postMessage.mock.calls.some(([r]) => r.type === 'FILE_RESULT')).toBe(false);
 if (mode !== 'off') expect(state).toEqual(baseline);
});

it.each(['disconnect', 'navigation', 'off'])('v2 a pending display acknowledgement cannot complete after %s', async mode => {
 await boot(); const p = port(); const intentId = await prepareV2(p); let finish!: () => void;
 send.mockImplementation(async (id, message) => {
  const response = await originalSend(id, message);
  if (message.type === 'CLEARCHOICE_FILE_PUBLISH') await new Promise<void>(resolve => { finish = resolve; });
  return response;
 });
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 2, intentId }); await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
 if (mode === 'disconnect') p.onDisconnect.fire();
 if (mode === 'navigation') updated.fire(42, { status: 'loading' });
 if (mode === 'off') messages.fire({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, { id: 'extension', url: 'chrome-extension://extension/popup/index.html' }, () => undefined);
 expect(send.mock.calls.some(([, m]) => m.type === 'CLEARCHOICE_FILE_CLEAR')).toBe(true);
 finish(); await new Promise(resolve => setTimeout(resolve, 30)); expect(p.postMessage.mock.calls.some(([r]) => r.type === 'FILE_RESULT')).toBe(false);
});

it('v2 expires an intent without approval and rejects its later reuse', async () => {
 await boot(); const p = port(); const intentId = await prepareV2(p); vi.useFakeTimers(); vi.setSystemTime(Date.now() + 31_000);
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 2, intentId }); await vi.advanceTimersByTimeAsync(0);
 expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_CLEAR' })); expect(send).not.toHaveBeenCalled();
});

async function prepareV2(p: ReturnType<typeof port>) { p.onMessage.fire({ type: 'FILE_PREPARE', version: 2 }); await vi.waitFor(() => expect(p.postMessage).toHaveBeenCalled()); return p.postMessage.mock.calls.at(-1)![0].intentId; }
it('v2 refuses a legacy extraction rather than a false zero', async () => {
 await boot(); const p = port(); const intentId = await prepareV2(p);
 send.mockImplementation((id, message) => originalSend(id, { ...message, version: 1 }));
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 2, intentId });
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith({ type: 'FILE_CLEAR', version: 2, status: 'unavailable' }));
 expect(p.postMessage.mock.calls.some(([r]) => r.type === 'FILE_RESULT')).toBe(false); expect(set).not.toHaveBeenCalled();
});
it('v2 refuses cross-version approval', async () => {
 await boot(); const p = port(); const intentId = await prepareV2(p);
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId });
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith({ type: 'FILE_CLEAR', version: 2, status: 'approval-required' }));
 expect(send).not.toHaveBeenCalled();
});

it.each(['permission', 'activeTab', 'non-html', 'http'])('v2 fails closed at %s without file writes', async mode => {
 await boot(); if (mode === 'permission') allowed.mockResolvedValue(false);
 if (mode === 'activeTab') execute.mockRejectedValueOnce(new Error('Cannot access'));
 if (mode === 'non-html') execute.mockResolvedValueOnce([{ frameId: 0, documentId: 'doc-A', result: false }]);
 if (mode === 'http') tabGet.mockResolvedValue({ id: 42, windowId: 1, url: 'https://synthetic.test' });
 const p = port(); await prepareV2(p); expect(p.postMessage).toHaveBeenLastCalledWith({ type: 'FILE_CLEAR', version: 2, status: mode === 'permission' ? 'file-access-required' : 'unavailable' }); expect(send).not.toHaveBeenCalled(); expect(set).not.toHaveBeenCalled();
});

it.each(['wrong-extension', 'subframe', 'wrong-document', 'popup'])('v2 admission rejects %s sender without consuming owner', async mode => {
 await boot(); const p = port(); const intent = await prepareV2(p); let deliver!: () => void; let captured!: { requestId: string };
 send.mockImplementation((id, message) => message.type === 'CLEARCHOICE_FILE_EXTRACT' ? new Promise(resolve => { captured = message; deliver = () => { void originalSend(id, message).then(resolve); }; }) : originalSend(id, message));
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 2, intentId: intent }); await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
 const sender = mode === 'popup' ? { id: 'extension', url: 'chrome-extension://extension/popup/index.html' } : { id: mode === 'wrong-extension' ? 'other' : 'extension', tab: { id: 42 }, frameId: mode === 'subframe' ? 1 : 0, documentId: mode === 'wrong-document' ? 'other' : 'doc-A', url: 'file:///owned/synthetic.html' };
 expect(await new Promise(resolve => messages.listeners[0]({ type: 'CLEARCHOICE_FILE_ADMIT', version: 1, requestId: captured.requestId }, sender, resolve))).toEqual({ ok: false, error: 'request-failed' });
 deliver(); await vi.waitFor(() => expect(p.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'FILE_RESULT' })));
});


it.each(['disconnect', 'navigation', 'off'])('v2 duplicate pending display acknowledgement cannot complete after %s', async mode => {
 await boot(); const p = port(); const intentId = await prepareV2(p); let finish!: () => void;
 send.mockImplementation(async (id, message) => {
  const response = await originalSend(id, message);
  if (message.type === 'CLEARCHOICE_FILE_PUBLISH') await new Promise<void>(resolve => { finish = resolve; });
  return response;
 });
 p.onMessage.fire({ type: 'FILE_APPROVE', version: 2, intentId }); await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
 if (mode === 'disconnect') p.onDisconnect.fire();
 if (mode === 'navigation') updated.fire(42, { status: 'loading' });
 if (mode === 'off') messages.fire({ type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' }, { id: 'extension', url: 'chrome-extension://extension/popup/index.html' }, () => undefined);
 expect(send.mock.calls.some(([, m]) => m.type === 'CLEARCHOICE_FILE_CLEAR')).toBe(true);
 finish(); await new Promise(resolve => setTimeout(resolve, 30)); expect(p.postMessage.mock.calls.some(([r]) => r.type === 'FILE_RESULT')).toBe(false);
});

it('v2 real producer accepts mixed legacy and slash findings without storage or host mutation', async () => {
 await boot(); vi.stubGlobal('location', { protocol: 'file:', origin: 'null' });
 document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically for $12/mo until cancelled.</section><section>Service renews automatically for $19 per month until cancelled.</section><button>Place order</button></main>';
 const beforeDOM = document.body.innerHTML, before = structuredClone(state), beforeSession = structuredClone(session);
 const p = port(), clientMessages = event(), clientDisconnect = event();
 const client = { onMessage: clientMessages, onDisconnect: clientDisconnect, postMessage: (value: unknown) => p.onMessage.fire(value), disconnect: () => { p.onDisconnect.fire(); clientDisconnect.fire(); } };
 Object.assign(chrome.runtime, { connect: () => client, sendMessage: vi.fn((message: unknown) => new Promise(resolve => messages.listeners[0](message, { id: 'extension', tab: { id: 42 }, frameId: 0, documentId: 'doc-A', url: 'file:///owned/synthetic.html' }, resolve))) });
 p.postMessage.mockImplementation(value => clientMessages.fire(value)); await import('../content/index');
 send.mockImplementation((_id, message) => new Promise(resolve => messages.listeners[1](message, { id: 'extension' }, resolve)));
 const root = document.createElement('div'); document.body.append(root); const { mountFileAnalysis } = await import('../popup/file-session'); const ui = mountFileAnalysis(root, () => true); ui.setTarget(true); ui.analyze();
 await vi.waitFor(() => expect(root.textContent).toContain('2 possible signals'));
 const result = p.postMessage.mock.calls.map(([value]) => value).find(value => value.type === 'FILE_RESULT');
 expect(result).toMatchObject({ version: 2, findingCount: 2 }); expect(result.findings.map((f: { screenedExcerpt: string }) => f.screenedExcerpt)).toEqual(['Recurring charge detected ($12 per month).', 'Recurring charge detected ($19 per month).']);
 expect(document.querySelector('main')!.outerHTML).toBe(new DOMParser().parseFromString(beforeDOM, 'text/html').querySelector('main')!.outerHTML);
 expect(await chrome.storage.local.get(null)).toEqual(before); expect(await chrome.storage.session.get(null)).toEqual(beforeSession); expect(set).not.toHaveBeenCalled(); expect(chrome.storage.session.set).not.toHaveBeenCalled();
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!; expect(host.isConnected).toBe(true); client.disconnect(); expect(host.isConnected).toBe(true);
 host.shadowRoot!.querySelector('button')!.click(); expect(host.isConnected).toBe(false);
 window.dispatchEvent(new Event('pagehide')); delete (window as Window & { __clearchoiceContentListenerInstalled__?: true }).__clearchoiceContentListenerInstalled__; document.body.replaceChildren();
});

it.each([0,1,2,3])('v2 category real producer and source action file/%i', async index => {
 await boot(); vi.stubGlobal('location', { protocol: 'file:', origin: 'null' });
 const { categoryDom, categoryCases, renderedFixture } = await import('../../qa/category-source-integration/dom-fixture');
 renderedFixture(); categoryDom(categoryCases[index].text, index === 3);
 const before = structuredClone(state), beforeSession = structuredClone(session), form = document.querySelector('form')!.outerHTML;
 const p = port(); await import('../content/index');
 send.mockImplementation((_id, message) => new Promise(resolve => messages.listeners[1](message, {id:'extension'}, resolve)));
 const intentId = await prepareV2(p); p.onMessage.fire({type:'FILE_APPROVE', version:2, intentId});
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenCalledWith(expect.objectContaining({type:'FILE_RESULT',version:2,findingCount:1, findings:[expect.objectContaining({kind:categoryCases[index].kind})]})));
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 host.shadowRoot!.querySelector<HTMLButtonElement>('[data-finding-disclosure]')!.click();
 host.shadowRoot!.querySelector<HTMLButtonElement>('[data-show-on-page]')!.click();
 expect(document.querySelectorAll('[data-clearchoice-source-outline]')).toHaveLength(index === 3 ? 2 : 1);
 p.onDisconnect.fire(); expect(host.isConnected).toBe(true);
 expect(document.querySelector('form')!.outerHTML).toBe(form);
 expect(state).toEqual(before); expect(session).toEqual(beforeSession); expect(set).not.toHaveBeenCalled();
 host.shadowRoot!.querySelector<HTMLButtonElement>('button')!.click(); expect(document.querySelectorAll('[data-clearchoice-source-outline]')).toHaveLength(0);
 window.dispatchEvent(new Event('pagehide')); delete (window as Window & {__clearchoiceContentListenerInstalled__?:true}).__clearchoiceContentListenerInstalled__; document.body.replaceChildren(); vi.restoreAllMocks();
});

it.each([
 ['missing', undefined],
 ['declined', { version: 1, build: '1.1.1-beta.5', accepted: false, installId: '123e4567-e89b-42d3-a456-426614174000' }],
 ['wrong-build', { version: 1, build: '1.1.1-beta.4', accepted: true, acceptedAt: '2026-12-20T00:00:00.000Z', installId: '123e4567-e89b-42d3-a456-426614174000' }],
 ['corrupt', { bad: true }],
])('beta.5: FILE_PREPARE fails closed with zero fetch when consent is %s', async (_label, consent) => {
 if (consent !== undefined) state.betaTelemetry = consent;
 await boot({ seedBetaConsent: false });
 const p = port();
 p.onMessage.fire({ type: 'FILE_PREPARE', version: 1 });
 await vi.waitFor(() => expect(p.postMessage).toHaveBeenCalledWith({ type: 'FILE_CLEAR', version: 1, status: 'unavailable' }));
 expect(execute).not.toHaveBeenCalled();
 expect(send).not.toHaveBeenCalled();
 expect(fetchMock).not.toHaveBeenCalled();
});

it('beta.5: FILE_APPROVE fails closed if beta consent is revoked after prepare, and emits file_scan non-blockingly when accepted', async () => {
 await boot();
 const p1 = port();
 const intent1 = await prepare(p1);
 delete state.betaTelemetry;
 p1.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId: intent1 });
 await vi.waitFor(() => expect(p1.postMessage).toHaveBeenLastCalledWith({ type: 'FILE_CLEAR', version: 1, status: 'unavailable' }));
 expect(send).not.toHaveBeenCalled();
 expect(fetchMock).not.toHaveBeenCalled();

 state.betaTelemetry = acceptedBetaTelemetry();
 findings = [{ kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Recurring charge detected ($12 per month).' }];
 fetchMock.mockImplementationOnce(() => new Promise(() => undefined));
 const p2 = port();
 const intent2 = await prepare(p2);
 p2.onMessage.fire({ type: 'FILE_APPROVE', version: 1, intentId: intent2 });
 await vi.waitFor(() => expect(p2.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'FILE_RESULT', findingCount: 1 })));
 await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
 const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
 expect(url).toBe('https://clearchoice-beta-service.daksh07.workers.dev/api/telemetry');
 expect(init.credentials).toBe('omit');
 expect(JSON.parse(String(init.body))).toMatchObject({ eventType: 'file_scan', findingCount: 1 });
});
