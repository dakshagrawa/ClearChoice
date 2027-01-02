import { afterEach, expect, it, vi } from 'vitest';
const addListener = vi.fn(), sendMessage = vi.fn(async (message: { type: string; requestId: string }) => message.type === 'CLEARCHOICE_FILE_ADMIT' ? { ok: true, requestId: message.requestId } : { ok: false });
async function boot() {
 vi.stubGlobal('location', { protocol: 'file:', origin: 'null' });
 vi.stubGlobal('chrome', { runtime: { id: 'extension', onMessage: { addListener }, sendMessage } });
 document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically for $12 per month until cancelled.</section><section>Plan costs $99 per month card •••• 1234</section><button>Place order</button></main>';
 await import('./index');
}
async function dispatch(message: unknown, sender = { id: 'extension' }) { return new Promise(resolve => addListener.mock.calls[0][0](message, sender, resolve)); }
afterEach(() => { window.dispatchEvent(new Event('pagehide')); vi.useRealTimers(); vi.resetModules(); vi.unstubAllGlobals(); vi.clearAllMocks(); document.body.replaceChildren(); delete (window as Window & { __clearchoiceContentListenerInstalled__?: true }).__clearchoiceContentListenerInstalled__; });
it('explicit file extraction returns only screened candidates without observer, panel or storage transport', async () => {
 await boot(); const result = await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'file-scan' });
 expect(result).toMatchObject({ type: 'CLEARCHOICE_FILE_EXTRACT', status: 'supported', batch: { version: 2, findings: [{ screenedExcerpt: 'Recurring charge detected ($12 per month).' }] } });
 expect(JSON.stringify(result)).not.toMatch(/1234|selector|evidence|origin|file:|Membership renews/);
 expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FILE_ADMIT', version: 1, requestId: 'file-scan' }); expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
 expect(await dispatch({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId: 'file-scan', nonce: 'fresh' })).toMatchObject({ nonce: 'fresh' });
 window.dispatchEvent(new PopStateEvent('popstate'));
 expect(await dispatch({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId: 'file-scan', nonce: 'fresh' })).toEqual({ ok: false, error: 'request-failed' });
 expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FILE_INVALIDATE', version: 1, requestId: 'file-scan' });
});
it.each(['pagehide', 'pageshow', 'hashchange', 'popstate'])('file %s invalidates challenge and cannot resume approval', async event => {
 await boot(); await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'file-scan' });
 window.dispatchEvent(new Event(event));
 expect(await dispatch({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId: 'file-scan', nonce: 'fresh' })).toEqual({ ok: false, error: 'request-failed' });
 expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FILE_INVALIDATE', version: 1, requestId: 'file-scan' });
});
it('screens the complete file source before truncation, including Windows paths', async () => {
 await boot(); document.querySelector('section')!.textContent = 'Membership renews automatically for $12 per month until cancelled. ' + 'Ordinary prose '.repeat(20) + String.raw`C:\Users\Private\checkout`;
 const result = await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'file-scan' });
 expect(result).toMatchObject({ status: 'supported', batch: { findings: [] } }); expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FILE_ADMIT', version: 1, requestId: 'file-scan' });
});
it.each(['CLEARCHOICE_ANALYZE', 'CLEARCHOICE_RESTORE', 'CLEARCHOICE_AUTO_START'])('file generic %s never starts persistence or page UI', async type => {
 await boot(); expect(await dispatch(type === 'CLEARCHOICE_AUTO_START' ? { type, version: 1, generation: 1 } : type === 'CLEARCHOICE_ANALYZE' ? { type, requestId: 'file-scan', nonce: 'file-nonce' } : { type })).toEqual({ ok: false, error: 'request-failed' });
 expect(sendMessage).not.toHaveBeenCalled(); expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
});
it('returns explicit unsupported file context with an empty batch', async () => {
 await boot(); document.body.textContent = 'Ordinary information';
 expect(await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'file-scan' })).toMatchObject({ status: 'unsupported-context', batch: { findings: [] } });
});
it('publishes screened text once, retires scan authority, and dismisses without touching host elements', async () => {
 await boot(); const lookalike = document.createElement('div'); lookalike.dataset.clearchoicePanel = ''; document.body.append(lookalike);
 await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'file-scan' });
 expect(await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'wrong-id' })).toEqual({ ok: false, error: 'request-failed' });
 expect(await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'file-scan' })).toEqual({ ok: true, requestId: 'file-scan' });
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 expect(host.shadowRoot!.textContent).toContain('Recurring charge detected ($12 per month).'); expect(host.shadowRoot!.textContent).not.toMatch(/1234|Membership renews/);
 expect(await dispatch({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId: 'file-scan', nonce: 'fresh' })).toEqual({ ok: false, error: 'request-failed' });
 expect(await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'file-scan' })).toEqual({ ok: false, error: 'request-failed' });
 host.shadowRoot!.querySelector('button')!.click(); expect(host.isConnected).toBe(false); expect(lookalike.isConnected).toBe(true);
 expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FILE_INVALIDATE', version: 1, requestId: 'file-scan' });
});
it.each(['pagehide', 'popstate'])('published card is removed on %s without resurrection', async event => {
 await boot(); await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'file-scan' });
 await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'file-scan' });
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 window.dispatchEvent(new Event(event)); expect(host.isConnected).toBe(false);
 expect(await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'file-scan' })).toEqual({ ok: false, error: 'request-failed' });
});
it('only trusted extension clearance removes a passive card after worker recreation', async () => {
 await boot(); await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'file-scan' });
 await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'file-scan' });
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 expect(await dispatch({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch: 1 }, { id: 'other' })).toEqual({ ok: false, error: 'request-failed' });
 expect(host.isConnected).toBe(true);
 expect(await dispatch({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch: 1 })).toEqual({ ok: true }); expect(host.isConnected).toBe(false);
});
it('renders unsupported context without inventing findings', async () => {
 await boot(); document.body.textContent = 'Ordinary information';
 await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'file-scan' });
 expect(await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'file-scan' })).toEqual({ ok: true, requestId: 'file-scan' });
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 expect(host.shadowRoot!.textContent).toContain('not a supported English checkout'); expect(host.shadowRoot!.querySelectorAll('li')).toHaveLength(0);
});

it.each(['clear', 'pagehide'])('pending admission cannot pass after %s', async mode => {
 await boot(); let release!: () => void;
 sendMessage.mockImplementationOnce(async message => { await new Promise<void>(resolve => { release = resolve; }); return { ok: true, requestId: message.requestId }; });
 const pending = dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'file-scan' });
 await vi.waitFor(() => expect(release).toBeTypeOf('function'));
 if (mode === 'clear') await dispatch({ type: 'CLEARCHOICE_FILE_CLEAR', version: 1, requestId: 'file-scan' });
 else window.dispatchEvent(new Event('pagehide'));
 release(); expect(await pending).toEqual({ ok: false, error: 'request-failed' });
 expect(await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'file-scan' })).toEqual({ ok: false, error: 'request-failed' });
});
it('clear-all cancels a pending admission without trusting its epoch', async () => {
 await boot(); let release!: () => void;
 sendMessage.mockImplementationOnce(async message => { await new Promise<void>(resolve => { release = resolve; }); return { ok: true, requestId: message.requestId }; });
 const pending = dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 2, requestId: 'file-scan' });
 await vi.waitFor(() => expect(release).toBeTypeOf('function'));
 await dispatch({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch: 1 });
 release(); expect(await pending).toEqual({ ok: false, error: 'request-failed' });
});
it('deferred cleanup cannot remove a replacement card', async () => {
 await boot();
 await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'first' });
 await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'first' });
 let release!: () => void;
 sendMessage.mockImplementationOnce(async () => { await new Promise<void>(resolve => { release = resolve; }); return { ok: false }; });
 const pending = dispatch({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch: 1 });
 await vi.waitFor(() => expect(release).toBeTypeOf('function'));
 await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'second' });
 await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'second' });
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 release(); await pending; expect(host.isConnected).toBe(true);
});
it('failed validation transport clears the captured card', async () => {
 await boot(); await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'first' });
 await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'first' });
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 sendMessage.mockRejectedValueOnce(new Error('transport'));
 await dispatch({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch: 1 }); expect(host.isConnected).toBe(false);
});

it('late keep reply cannot revive a dismissed card', async () => {
 await boot(); await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'first' });
 await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'first' });
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 let release!: () => void;
 sendMessage.mockImplementationOnce(async message => { await new Promise<void>(resolve => { release = resolve; }); return { ok: true, requestId: message.requestId }; });
 const pending = dispatch({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch: 1 });
 await vi.waitFor(() => expect(release).toBeTypeOf('function'));
 host.shadowRoot!.querySelector('button')!.click(); release(); await pending;
 expect(host.isConnected).toBe(false);
});


it('bounded cleanup times out a never-settling validation', async () => {
 await boot(); await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'first' });
 await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'first' });
 const host = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 vi.useFakeTimers(); sendMessage.mockImplementationOnce(() => new Promise(() => {}));
 let reply: unknown; void dispatch({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch: 1 }).then(value => { reply = value; });
 await vi.advanceTimersByTimeAsync(1001);
 expect(host.isConnected).toBe(false); expect(reply).toEqual({ ok: true });
});

it('clear-all fences pending admission even with a card and delayed validation', async () => {
 await boot(); await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'first' });
 await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'first' });
 let releaseAdmission!: (value: { ok: boolean; requestId: string }) => void;
 let releaseValidation!: (value: { ok: boolean }) => void;
 sendMessage.mockImplementationOnce(() => new Promise(resolve => { releaseAdmission = resolve; }));
 const admission = dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'second' });
 sendMessage.mockImplementationOnce(() => new Promise(resolve => { releaseValidation = resolve; }));
 const cleanup = dispatch({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch: 1 });
 releaseAdmission({ ok: true, requestId: 'second' });
 expect(await admission).toEqual({ ok: false, error: 'request-failed' });
 releaseValidation({ ok: false }); await cleanup;
 expect(await dispatch({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId: 'second', nonce: 'fresh' })).toEqual({ ok: false, error: 'request-failed' });
});


it.each([true, false])('late validation %s after timeout cannot affect a fresh card', async keep => {
 await boot(); await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'first' });
 await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'first' });
 const first = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 vi.useFakeTimers(); let release!: (value: { ok: boolean; requestId: string }) => void;
 sendMessage.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
 const cleanup = dispatch({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch: 1 });
 await vi.advanceTimersByTimeAsync(1001); expect(await cleanup).toEqual({ ok: true }); expect(first.isConnected).toBe(false);
 await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'fresh' });
 await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'fresh' });
 const fresh = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 release({ ok: keep, requestId: 'first' }); await Promise.resolve();
 expect(first.isConnected).toBe(false); expect(fresh.isConnected).toBe(true); expect(vi.getTimerCount()).toBe(0);
});

it.each(['replacement', 'dismissal', 'pagehide'])('cleanup timer is cancelled on %s before validation settles', async action => {
 await boot(); await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'first' });
 await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'first' });
 const first = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 vi.useFakeTimers(); let reject!: (reason: Error) => void;
 sendMessage.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
 const cleanup = dispatch({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch: 1 });
 if (action === 'replacement') {
  await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'fresh' });
  await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'fresh' });
 } else if (action === 'dismissal') first.shadowRoot!.querySelector('button')!.click();
 else window.dispatchEvent(new Event('pagehide'));
 expect(await cleanup).toEqual({ ok: true }); expect(vi.getTimerCount()).toBe(0);
 reject(new Error('late transport failure')); await vi.advanceTimersByTimeAsync(1001);
 expect(first.isConnected).toBe(false);
 if (action === 'replacement') expect(Array.from(document.querySelectorAll('div')).some(el => !!el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))).toBe(true);
});

it('successful cleanup validation cancels its timer and retains its captured card', async () => {
 await boot(); await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, epoch: 0, requestId: 'first' });
 await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'first' });
 const first = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;
 vi.useFakeTimers(); sendMessage.mockResolvedValueOnce({ ok: true, requestId: 'first' });
 expect(await dispatch({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch: 1 })).toEqual({ ok: true });
 expect(first.isConnected).toBe(true); expect(vi.getTimerCount()).toBe(0);
});

it.each([
 ['backslash', String.raw`C:\private\secret`], ['url', 'https://private.example/path'], ['format-control', '\u200b'], ['sensitive', 'card 4111 1111 1111 1111'], ['overlength', 'ordinary '.repeat(240)],
])('v2 rejects %s anywhere in original full source', async (_label, tail) => {
 await boot(); document.querySelector('section')!.textContent = 'Membership renews automatically for $12/mo until cancelled. ' + 'Ordinary prose '.repeat(12) + tail;
 const result = await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 2, epoch: 0, requestId: 'file-scan' });
 expect(result).toMatchObject({ version: 2, batch: { version: 3, findings: [] } });
});
it('v2 delivers slash evidence and leaves form values untouched', async () => {
 await boot(); document.querySelector('section')!.textContent = 'Membership renews automatically for $12/mo until cancelled.';
 const input = document.createElement('input'); input.value = 'private value'; document.querySelector('main')!.append(input);
 const getter = vi.spyOn(input, 'value', 'get');
 const before = document.querySelector('main')!.innerHTML;
 const result = await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 2, epoch: 0, requestId: 'file-scan' });
 expect(result).toMatchObject({ version: 2, batch: { version: 3, findings: [{ screenedExcerpt: 'Recurring charge detected ($12 per month).' }] } });
 expect(JSON.stringify(result)).not.toMatch(/Membership renews|\$12\/mo/);
 expect(getter).not.toHaveBeenCalled(); expect(document.querySelector('main')!.innerHTML).toBe(before);
});

it('screens punctuated private values before v3 file extraction and transient publication', async () => {
  await boot();
  const sections = document.querySelectorAll('section');
  sections[0].textContent = 'License code: [AB12] renews with this plan at $18 per month';
  sections[1].textContent = 'Your subscription renews for $24.00/month. Ref(CUST-918273)';
  const allowed = 'Your subscription renews for $12/month. Plan(Annual-Plan-Blue)';
  sections[1].insertAdjacentHTML('afterend', `<section>${allowed}</section>`);
  const result = await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 2, epoch: 0, requestId: 'file-scan' });
  expect(result).toMatchObject({ status: 'supported', batch: { version: 3, findings: [{ screenedExcerpt: 'Recurring charge detected ($12 per month).' }] } });
  expect(await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'file-scan' }))
    .toEqual({ ok: true, requestId: 'file-scan' });
  const text = Array.from(document.querySelectorAll('div')).map(el => el.shadowRoot?.textContent).join(' ');
  expect(text).toContain('Recurring charge detected ($12 per month).');
  expect(text).not.toMatch(/AB12|CUST-918273|Annual-Plan-Blue/);
  expect(sendMessage.mock.calls.map(([message]) => message.type)).toEqual(['CLEARCHOICE_FILE_ADMIT']);
});

it('live producer rejects a provenance source longer than 2048 even when the visible excerpt is safe', async () => {
 const { recordSources } = await import('../core/source-provenance'); const { buildLiveFindingBatchWithSources } = await import('./candidates');
 const finding = recordSources({ id: 'test', kind: 'recurring-charge', reason: 'price-cadence', severity: 'notice', title: 'test', explanation: 'test', selector: 'test', evidence: 'Membership renews for $12/mo' }, ['Membership renews for $12/mo ' + 'ordinary '.repeat(240)]);
 expect((await buildLiveFindingBatchWithSources([finding], 'file-scan')).batch.findings).toEqual([]);
});

it('T04 regression: file ignores unbound Analyze without persistence or page UI', async () => {
 await boot(); const reply = vi.fn();
 expect(addListener.mock.calls[0][0]({ type: 'CLEARCHOICE_ANALYZE' }, { id: 'extension' }, reply)).toBeUndefined();
 await Promise.resolve(); expect(reply).not.toHaveBeenCalled();
 expect(sendMessage).not.toHaveBeenCalled(); expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
});

// Exercise the registered file content listener rather than calling a builder directly.
it.each([1, 2] as const)('cross-source credential is withheld from file extract v%s', async version => {
 await boot();
 document.body.innerHTML = '<main><h1>Checkout</h1><p>Order summary — Subtotal: $24</p><div><input type="checkbox" checked aria-labelledby="warning-name" aria-describedby="warning-price"><span id="warning-name">Access token:</span><span id="warning-price">SyntheticMqxZt $8 per month</span></div><div><input type="checkbox" checked aria-labelledby="safe-name" aria-describedby="safe-price"><span id="safe-name">VIP offer</span><span id="safe-price">Monthly cost $11 per month</span></div><button>Place order</button></main>';
 const input = [...document.querySelectorAll('input')];
 const guarded = input.map(el => vi.spyOn(el, 'value', 'get').mockImplementation(() => { throw new Error('form read'); }));
 const before = document.querySelector('main')!.innerHTML;
 const result = await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version, epoch: 0, requestId: 'file-source-privacy' });
 expect(result).toMatchObject({ type: 'CLEARCHOICE_FILE_EXTRACT', status: 'supported', batch: { version: version + 1, findings: [{ screenedExcerpt: 'Preselected paid option detected ($11).' }, { screenedExcerpt: 'Recurring charge detected ($11 per month).' }] } });
 const serialized = JSON.stringify(result);
 expect(serialized).not.toMatch(/SyntheticMqxZt|Monthly cost|\$8/);
 expect({ markerPresent: serialized.includes('SyntheticMqxZt') }).toEqual({ markerPresent: false });
 expect(guarded.every(spy => spy.mock.calls.length === 0)).toBe(true);
 expect(document.querySelector('main')!.innerHTML).toBe(before);
 expect(sendMessage).toHaveBeenCalledTimes(1);
 expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FILE_ADMIT', version: 1, requestId: 'file-source-privacy' });
 expect(Array.from(document.querySelectorAll('div')).some(el => !!el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))).toBe(false);
});

// Exercise the registered file content listener rather than calling a builder directly.
it.each([1, 2] as const)('punctuated credential context is withheld from file extract v%s', async version => {
 await boot();
 document.body.innerHTML = '<main><h1>Checkout</h1><p>Order summary — Subtotal: $24</p><div><input type="checkbox" checked aria-labelledby="warning-name" aria-describedby="warning-price"><span id="warning-name">Access token:</span><span id="warning-price">SyntheticMqxZt. Billing costs $8 per month</span></div><div><input type="checkbox" checked aria-labelledby="safe-name" aria-describedby="safe-price"><span id="safe-name">VIP offer</span><span id="safe-price">Monthly cost $11 per month</span></div><button>Place order</button></main>';
 const input = [...document.querySelectorAll('input')];
 const guarded = input.map(el => vi.spyOn(el, 'value', 'get').mockImplementation(() => { throw new Error('form read'); }));
 const before = document.querySelector('main')!.innerHTML;
 const result = await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version, epoch: 0, requestId: 'file-source-privacy' });
 expect(result).toMatchObject({ type: 'CLEARCHOICE_FILE_EXTRACT', status: 'supported', batch: { version: version + 1, findings: [{ screenedExcerpt: 'Preselected paid option detected ($11).' }, { screenedExcerpt: 'Recurring charge detected ($11 per month).' }] } });
 const serialized = JSON.stringify(result);
 expect(serialized).not.toMatch(/SyntheticMqxZt|Monthly cost|\$8/);
 expect({ markerPresent: serialized.includes('SyntheticMqxZt') }).toEqual({ markerPresent: false });
 expect(guarded.every(spy => spy.mock.calls.length === 0)).toBe(true);
 expect(document.querySelector('main')!.innerHTML).toBe(before);
 expect(sendMessage).toHaveBeenCalledTimes(1);
 expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FILE_ADMIT', version: 1, requestId: 'file-source-privacy' });
 expect(Array.from(document.querySelectorAll('div')).some(el => !!el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))).toBe(false);
});
// Exercise the registered file content listener rather than calling a builder directly.
it.each([1, 2] as const)('over-budget linked credentials are withheld from file extract v%s', async version => {
 await boot();
 const eligiblePadding = 'ordinary '.repeat(229);
 expect(eligiblePadding.length).toBe(2061);
 document.body.innerHTML = `<main><h1>Checkout</h1><p>Order summary — Subtotal: $24</p><div><input type="checkbox" checked aria-labelledby="warning-name" aria-describedby="warning-price pad-a pad-b"><span id="warning-name">Access token:</span><span id="warning-price">SyntheticMqxZt. Billing costs $8 per month</span></div><p id="pad-a">${eligiblePadding.slice(0, 1030)}</p><p id="pad-b">${eligiblePadding.slice(1030)}</p><div><input type="checkbox" checked aria-labelledby="safe-name" aria-describedby="safe-price"><span id="safe-name">VIP offer</span><span id="safe-price">Monthly cost $11 per month</span></div><button>Place order</button></main>`;
 const input = [...document.querySelectorAll('input')];
 const guarded = input.map(el => vi.spyOn(el, 'value', 'get').mockImplementation(() => { throw new Error('form read'); }));
 const before = document.querySelector('main')!.innerHTML;
 const result = await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version, epoch: 0, requestId: 'file-source-privacy' });
 expect(result).toMatchObject({ type: 'CLEARCHOICE_FILE_EXTRACT', status: 'supported', batch: { version: version + 1, findings: [{ screenedExcerpt: 'Preselected paid option detected ($11).' }, { screenedExcerpt: 'Recurring charge detected ($11 per month).' }] } });
 const serialized = JSON.stringify(result);
 expect(serialized).not.toMatch(/SyntheticMqxZt|Monthly cost|\$8/);
 expect({ markerPresent: serialized.includes('SyntheticMqxZt') }).toEqual({ markerPresent: false });
 expect(guarded.every(spy => spy.mock.calls.length === 0)).toBe(true);
 expect(document.querySelector('main')!.innerHTML).toBe(before);
 expect(sendMessage).toHaveBeenCalledTimes(1);
 expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FILE_ADMIT', version: 1, requestId: 'file-source-privacy' });
 expect(Array.from(document.querySelectorAll('div')).some(el => !!el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))).toBe(false);
});

// Conservative refusal also applies to clean over-budget associations.
it.each([1, 2] as const)('over-budget clean links retain unrelated file output v%s', async version => {
 await boot();
 const padding = 'ordinary '.repeat(229);
 document.body.innerHTML = `<main><h1>Checkout</h1><p>Order summary — Subtotal: $24</p><div><input type="checkbox" checked aria-labelledby="long-name" aria-describedby="long-price pad-a pad-b"><span id="long-name">VIP offer</span><span id="long-price">Monthly cost $8 per month</span></div><p id="pad-a">${padding.slice(0, 1030)}</p><p id="pad-b">${padding.slice(1030)}</p><div><input type="checkbox" checked aria-labelledby="safe-name" aria-describedby="safe-price"><span id="safe-name">VIP offer</span><span id="safe-price">Monthly cost $11 per month</span></div><button>Place order</button></main>`;
 const guarded = [...document.querySelectorAll('input')].map(el => vi.spyOn(el, 'value', 'get').mockImplementation(() => { throw new Error('form read'); }));
 const before = document.querySelector('main')!.innerHTML;
 const result = await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version, epoch: 0, requestId: 'file-budget-control' });
 expect(result).toMatchObject({ type: 'CLEARCHOICE_FILE_EXTRACT', status: 'supported', batch: { version: version + 1, findings: [{ screenedExcerpt: 'Preselected paid option detected ($11).' }, { screenedExcerpt: 'Recurring charge detected ($11 per month).' }] } });
 const serialized = JSON.stringify(result);
 expect(serialized).not.toContain('Monthly cost');
 expect(serialized).not.toContain('$8');
 expect(guarded.every(spy => spy.mock.calls.length === 0)).toBe(true);
 expect(document.querySelector('main')!.innerHTML).toBe(before);
 expect(sendMessage).toHaveBeenCalledTimes(1);
 expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FILE_ADMIT', version: 1, requestId: 'file-budget-control' });
 expect(Array.from(document.querySelectorAll('div')).some(el => !!el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))).toBe(false);
});

// The per-source completeness check is independent of the combined-source cap.
it.each([[1, true], [2, true], [1, false], [2, false]] as const)(
 'file extract v%s handles incomplete associated source (incomplete=%s)', async (version, incomplete) => {
  await boot();
  const padding = 'ordinary '.repeat(incomplete ? 120 : 100).trim();
  const linkedPrice = 'Monthly cost $8 per month';
  const separatePrice = 'Monthly cost $11 per month';
  document.body.innerHTML = `<main><h1>Checkout</h1><p>Order summary — Subtotal: $24</p><input type="checkbox" checked aria-labelledby="linked-name" aria-describedby="linked-price linked-notes"><span id="linked-name">VIP offer</span><p id="linked-price">${linkedPrice}</p><p id="linked-notes"><button type="button">${padding}</button><span>${padding}</span></p><p>${separatePrice}</p><button>Place order</button></main>`;
  const guarded = [...document.querySelectorAll('input')].map(el => vi.spyOn(el, 'value', 'get').mockImplementation(() => { throw new Error('form read'); }));
  const before = document.querySelector('main')!.innerHTML;
  const { indexCheckout } = await import('../core/checkout-selection-index');
  const index = indexCheckout(document.documentElement);
  const source = (id: string) => index.nodes[index.byElement.get(document.getElementById(id)!)!].raw;
  expect(index.valid).toBe(true);
  expect(source('linked-notes') === null).toBe(incomplete);
  expect([source('linked-name'), source('linked-price'), source('linked-notes')].reduce<number>((n, part) => n + (part?.length ?? 0), 0)).toBeLessThanOrEqual(2048);
  const requestId = 'incomplete-file-check';
  const result = await dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version, epoch: 0, requestId });
  expect(result).toMatchObject({ type: 'CLEARCHOICE_FILE_EXTRACT', status: 'supported', batch: { version: version + 1 } });
  const serialized = JSON.stringify(result);
  expect(serialized).toContain('Recurring charge detected ($11 per month).');
  expect(serialized).not.toContain('Monthly cost');
  expect({ linkedFindingPresent: serialized.includes('Recurring charge detected ($8 per month).') }).toEqual({ linkedFindingPresent: !incomplete });
  expect(guarded.every(spy => spy.mock.calls.length === 0)).toBe(true);
  expect(document.querySelector('main')!.innerHTML).toBe(before);
  expect(sendMessage.mock.calls).toEqual([[{ type: 'CLEARCHOICE_FILE_ADMIT', version: 1, requestId }]]);
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
 });
