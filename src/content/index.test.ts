import { afterEach, expect, it, vi } from 'vitest';
import { partitionLiveBatch } from '../shared/live-findings';
import type { LiveBatch } from '../shared/live-findings';

function liveReply(message: { batch?: { findings: unknown[] } }) {
  const batch = message.batch as LiveBatch;
  const { retained, pageOnlyIndices } = partitionLiveBatch(batch);
  return { ok: true, version: 3, requestId: batch.requestId, findingCount: batch.findings.length, savedCount: retained.length, pageOnlyIndices };
}

type TestMessage = { type: string; version?: number; batch?: { findings: unknown[] } };

function legacySubmitReply(message: TestMessage) {
  if (!message.batch) throw new Error('Expected a screened batch');
  return { ok: true, findingCount: message.batch.findings.length };
}

function installChrome(): { addListener: ReturnType<typeof vi.fn>; sendMessage: ReturnType<typeof vi.fn> } {
  const addListener = vi.fn();
  const sendMessage = vi.fn().mockImplementation(async (message: TestMessage) => message.type === 'CLEARCHOICE_DISMISSED_GET' ? { ok: true, dismissed: false } : message.type === 'CLEARCHOICE_DISMISSED_SET' ? { ok: true } : message.type === 'CLEARCHOICE_SUBMIT' ? legacySubmitReply(message) : { ok: true, findingCount: 0 });
  vi.stubGlobal('chrome', {
    runtime: { id: 'extension', onMessage: { addListener }, sendMessage },
    storage: {
      local: {
        get: vi.fn().mockResolvedValue({ dismissed: false }),
        set: vi.fn().mockResolvedValue(undefined),
      },
    },
  });
  return { addListener, sendMessage };
}

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  vi.resetModules();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  document.querySelector('[data-clearchoice-panel]')?.remove();
  delete (window as Window & { __clearchoiceContentListenerInstalled__?: true }).__clearchoiceContentListenerInstalled__;
});

function autoChrome() {
  const installed = installChrome();
  installed.sendMessage.mockImplementation(async (message: TestMessage) => {
    if (message.type === 'CLEARCHOICE_AUTO_DOCUMENT_STATUS') return { ok: true };
    if (message.type === 'CLEARCHOICE_AUTO_STATUS') return { ok: true, generation: 3 };
    if (message.type === 'CLEARCHOICE_AUTO_SUBMIT') return liveReply(message);
    if (message.type === 'CLEARCHOICE_SUBMIT') return message.version === 2 ? liveReply(message) : legacySubmitReply(message);
    if (message.type === 'CLEARCHOICE_DISMISSED_GET') return { ok: true, dismissed: false };
    if (message.type === 'CLEARCHOICE_DISMISSED_SET') return { ok: true };
    return { ok: false, error: 'request-failed' };
  });
  return installed;
}

const betaCheckout = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically for $12 per month until cancelled.</section><button>Place order</button></main>';
const automaticSubmits = (sendMessage: ReturnType<typeof vi.fn>) => sendMessage.mock.calls.filter(([message]) => message.type === 'CLEARCHOICE_AUTO_SUBMIT');
const ownedPanel = () => Array.from(document.querySelectorAll<HTMLElement>('[data-clearchoice-panel]')).find((panel) => panel.shadowRoot?.querySelector('.clearchoice-panel'));

it('mounted automatic transport and dedup work without SubtleCrypto and never render rejected evidence', async () => {
  const secureRandom = crypto.getRandomValues.bind(crypto);
  vi.stubGlobal('crypto', { getRandomValues: secureRandom });
  const { sendMessage } = autoChrome();
  document.body.innerHTML = betaCheckout.replace('</section>', '</section><section>Plan costs $99 per month card •••• 1234</section>');
  await import('./index');
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
  expect(automaticSubmits(sendMessage)).toHaveLength(1);
  const request = automaticSubmits(sendMessage)[0][0];
  expect(request.version).toBe(2);
  expect(request.batch.version).toBe(3);
  expect(request.batch.findings).toHaveLength(1);
  expect(Object.keys(request.batch.findings[0]).sort()).toEqual(['kind', 'reason', 'requestId', 'screenedExcerpt', 'version']);
  expect(JSON.stringify(request)).not.toMatch(/1234|ordinal|opaqueFingerprint|selector|evidence/);
  expect(ownedPanel()?.shadowRoot?.textContent).not.toContain('1234');
  document.querySelector('section')!.textContent += ' ';
  window.dispatchEvent(new PopStateEvent('popstate'));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(automaticSubmits(sendMessage)).toHaveLength(1);
  const main = document.querySelector('main')!;
  main.insertAdjacentHTML('beforeend', '<section>Membership renews automatically for $12 per month until cancelled.</section>');
  await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(2));
  expect(automaticSubmits(sendMessage)[1][0].batch.findings).toHaveLength(2);
});

it('screens punctuated credentials before manual and automatic transport and panel rendering', async () => {
  const { addListener, sendMessage } = autoChrome();
  const retainedText = 'Your subscription renews for $12 per month. Plan(Annual-Plan-Blue)';
  const pageOnlyText = 'Your subscription renews for $9/month. Plan(iPhone15Pro)';
  const sources = [
    'License code: [AB12] renews with this plan at $18 per month',
    'Your subscription renews for $24.00 every month. Ref(CUST-918273)',
    'Your subscription renews for $24.00/month. Ref(CUST-918273)',
    retainedText,
    pageOnlyText,
  ];
  document.body.innerHTML = betaCheckout.replace(/<section>.*?<\/section>/,
    sources.map(text => `<section>${text}</section>`).join(''));
  const submitTypes = ['CLEARCHOICE_AUTO_SUBMIT', 'CLEARCHOICE_SUBMIT'];

  await import('./index');
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
  const reply = vi.fn();
  addListener.mock.calls[0][0]({ type: 'CLEARCHOICE_ANALYZE', version: 2, requestId: 'manual-punctuation', nonce: 'manual-nonce' }, { id: 'extension' }, reply);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith(expect.objectContaining({
    ok: true, findingCount: 2, savedCount: 2, pageOnlyCount: 0,
  })));

  const requests = sendMessage.mock.calls.map(([message]) => message).filter(message => submitTypes.includes(message.type));
  expect(requests.map(message => message.type)).toEqual(submitTypes);
  const expectedSummaries = ['Recurring charge detected ($12 per month).', 'Recurring charge detected ($9 per month).'];
  for (const { batch } of requests) {
    expect(batch.findings.map((item: LiveBatch['findings'][number]) => item.screenedExcerpt)).toEqual(expectedSummaries);
    expect(partitionLiveBatch(batch)).toMatchObject({
      retained: expectedSummaries.map(screenedExcerpt => ({ screenedExcerpt })),
      pageOnlyIndices: [],
    });
  }
  expect(ownedPanel()?.shadowRoot?.textContent).toContain('$12/mo');
  expect(ownedPanel()?.shadowRoot?.textContent).toContain('$9/mo');
  expect(ownedPanel()?.shadowRoot?.textContent).not.toMatch(/AB12|CUST-918273|Annual-Plan-Blue|iPhone15Pro/);
});

it('SPA exit clears a manual replacement of an automatic panel without resubmitting hidden findings', async () => {
  const { addListener, sendMessage } = autoChrome();
  document.body.innerHTML = `<section id="checkout-view">${betaCheckout}</section><section id="information-view" hidden>Mock information</section>`;
  await import('./index');
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
  const automaticPanel = ownedPanel();
  const reply = vi.fn();
  addListener.mock.calls[0][0]({ type: 'CLEARCHOICE_ANALYZE', requestId: 'manual-request', nonce: 'manual-nonce' }, { id: 'extension' }, reply);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith(expect.objectContaining({ ok: true })));
  expect(ownedPanel()).not.toBe(automaticPanel);
  (document.querySelector('#checkout-view') as HTMLElement).hidden = true;
  (document.querySelector('#information-view') as HTMLElement).hidden = false;
  window.dispatchEvent(new PopStateEvent('popstate'));
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'CLEARCHOICE_AUTO_DOCUMENT_STATUS', status: 'unsupported-context' })));
  expect(ownedPanel()).toBeUndefined();
  expect(automaticSubmits(sendMessage)).toHaveLength(1);
});

it('a manual Analyze receipt arriving after unsupported SPA exit cannot resurrect findings', async () => {
  const { addListener, sendMessage } = autoChrome();
  let finish!: (value: unknown) => void;
  let manualCount: number | undefined;
  sendMessage.mockImplementation((message: TestMessage) => {
    if (message.type === 'CLEARCHOICE_SUBMIT') { manualCount = legacySubmitReply(message).findingCount; return new Promise((resolve) => { finish = resolve; }); }
    if (message.type === 'CLEARCHOICE_AUTO_STATUS') return Promise.resolve({ ok: true, generation: 3 });
    if (message.type === 'CLEARCHOICE_AUTO_SUBMIT') return Promise.resolve(liveReply(message));
    if (message.type === 'CLEARCHOICE_AUTO_DOCUMENT_STATUS') return Promise.resolve({ ok: true });
    return Promise.resolve({ ok: true, dismissed: false });
  });
  document.body.innerHTML = `<section id="checkout-view">${betaCheckout}</section><section id="information-view" hidden>Mock information</section>`;
  await import('./index');
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
  const reply = vi.fn();
  addListener.mock.calls[0][0]({ type: 'CLEARCHOICE_ANALYZE', requestId: 'manual-spa-request', nonce: 'manual-spa-nonce' }, { id: 'extension' }, reply);
  await vi.waitFor(() => expect(finish).toBeDefined());
  expect(manualCount).toBe(1);
  (document.querySelector('#checkout-view') as HTMLElement).hidden = true;
  (document.querySelector('#information-view') as HTMLElement).hidden = false;
  window.dispatchEvent(new PopStateEvent('popstate'));
  await vi.waitFor(() => expect(ownedPanel()).toBeUndefined());
  finish({ ok: true, findingCount: 1 });
  await vi.waitFor(() => expect(reply).toHaveBeenCalled());
  expect(ownedPanel()).toBeUndefined();
  expect(reply).toHaveBeenCalledWith({ ok: false, error: 'request-failed' });
  expect(automaticSubmits(sendMessage)).toHaveLength(1);
});

it('reports mutation zero and SPA exit without transporting page evidence', async () => {
  const { sendMessage } = autoChrome();
  sendMessage.mockImplementation(async (message: { type: string; batch?: { findings: unknown[] } }) => {
    if (message.type === 'CLEARCHOICE_AUTO_STATUS') return { ok: true, generation: 3 };
    if (message.type === 'CLEARCHOICE_AUTO_SUBMIT') return liveReply(message);
    if (message.type === 'CLEARCHOICE_AUTO_DOCUMENT_STATUS') return { ok: true };
    return { ok: true, dismissed: false };
  });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
  document.querySelector('section')!.textContent = 'No recurring charges.';
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'CLEARCHOICE_AUTO_DOCUMENT_STATUS', generation: 3, version: 1, status: 'supported-zero' })));
  document.body.innerHTML = '<main>Ordinary article</main>';
  window.dispatchEvent(new PopStateEvent('popstate'));
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'CLEARCHOICE_AUTO_DOCUMENT_STATUS', status: 'unsupported-context' })));
  for (const [message] of sendMessage.mock.calls.filter(([value]) => value.type === 'CLEARCHOICE_AUTO_DOCUMENT_STATUS')) {
    expect(Object.keys(message).sort()).toEqual(['generation', 'requestId', 'status', 'type', 'version']);
  }
  expect(ownedPanel()).toBeUndefined();
});

it('ignores retired status denial after a newer DOM revision and keeps scanning', async () => {
  const { sendMessage } = autoChrome();
  let deny!: (reply: unknown) => void;
  sendMessage.mockImplementation((message: { type: string; batch?: { findings: unknown[] } }) => {
    if (message.type === 'CLEARCHOICE_AUTO_DOCUMENT_STATUS') return new Promise((resolve) => { deny = resolve; });
    if (message.type === 'CLEARCHOICE_AUTO_STATUS') return Promise.resolve({ ok: true, generation: 3 });
    if (message.type === 'CLEARCHOICE_AUTO_SUBMIT') return Promise.resolve(liveReply(message));
    return Promise.resolve({ ok: true, dismissed: false });
  });
  document.body.innerHTML = '<main>Ordinary article</main>'; // Fixed fake fixture, not untrusted HTML.
  await import('./index');
  await vi.waitFor(() => expect(deny).toBeDefined());
  document.body.innerHTML = betaCheckout;
  await new Promise((resolve) => setTimeout(resolve, 20));
  deny({ ok: false, error: 'request-failed' });
  await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(1));
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
});

it.each(['retryable-failure', 'request-failed'])('classifies an exact status %s receipt', async (error) => {
  const { sendMessage } = installChrome();
  const module = await import('./index');
  sendMessage.mockResolvedValueOnce({ ok: false, error });
  await expect(module.submitAutomaticStatus(3, 'supported-zero')).rejects.toMatchObject({ retryable: error === 'retryable-failure' });
});

it('attests status only while its exact live ID is pending and retires on abort', async () => {
  const { addListener, sendMessage } = installChrome();
  const module = await import('./index');
  let finish!: (value: unknown) => void;
  sendMessage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const abort = new AbortController();
  const promise = module.submitAutomaticStatus(3, 'supported-zero', abort.signal);
  const request = sendMessage.mock.calls.at(-1)![0];
  const listener = addListener.mock.calls[0][0];
  const challenge = (requestId: string, id = 'extension') => {
    const response = vi.fn();
    listener({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId, nonce: 'status-nonce' }, { id }, response);
    return response;
  };
  expect(challenge(request.requestId)).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: request.requestId, nonce: 'status-nonce' });
  expect(challenge('other')).toHaveBeenCalledWith({ ok: false, error: 'request-failed' });
  expect(challenge(request.requestId, 'spoof')).toHaveBeenCalledWith({ ok: false, error: 'request-failed' });
  abort.abort();
  expect(challenge(request.requestId)).toHaveBeenCalledWith({ ok: false, error: 'request-failed' });
  finish({ ok: true });
  await promise;
  expect(challenge(request.requestId)).toHaveBeenCalledWith({ ok: false, error: 'request-failed' });
});

it('restarts an active observer after failed exact-document disable and scans at the new generation', async () => {
  const { addListener, sendMessage } = autoChrome();
  let generation = 3;
  sendMessage.mockImplementation(async (message: { type: string; batch?: { findings: unknown[] } }) => {
    if (message.type === 'CLEARCHOICE_AUTO_STATUS') return { ok: true, generation };
    if (message.type === 'CLEARCHOICE_AUTO_SUBMIT') return liveReply(message);
    return { ok: true, dismissed: false };
  });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(1));
  generation = 5; // The exact-document DISABLE message failed; no content message was received.
  const listener = addListener.mock.calls[0][0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean | undefined;
  const reply = vi.fn();
  expect(listener({ type: 'CLEARCHOICE_AUTO_START', version: 1, generation: 5 }, { id: 'extension' }, reply)).toBe(true);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true }));
  await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(2));
  expect(automaticSubmits(sendMessage)[1][0].generation).toBe(5);
  expect(addListener).toHaveBeenCalledTimes(1);
});

it('restarts during an old in-flight submit and keeps each challenge scoped to its pending request', async () => {
  const { addListener, sendMessage } = autoChrome();
  let generation = 3;
  const finish = new Map<number, (value: unknown) => void>();
  sendMessage.mockImplementation((message: { type: string; generation?: number; batch?: { findings: unknown[] } }) => {
    if (message.type === 'CLEARCHOICE_AUTO_STATUS') return Promise.resolve({ ok: true, generation });
    if (message.type === 'CLEARCHOICE_AUTO_SUBMIT') return new Promise((resolve) => { finish.set(message.generation!, resolve); });
    return Promise.resolve({ ok: true, dismissed: false });
  });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(1));
  const listener = addListener.mock.calls[0][0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean;
  const oldId = automaticSubmits(sendMessage)[0][0].batch.requestId as string;
  generation = 5; // DISABLE was lost; the old worker receipt remains pending.
  const started = vi.fn();
  listener({ type: 'CLEARCHOICE_AUTO_START', version: 1, generation: 5 }, { id: 'extension' }, started);
  await vi.waitFor(() => expect(started).toHaveBeenCalledWith({ ok: true }));
  await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(2));
  const next = automaticSubmits(sendMessage)[1][0];
  expect(next.generation).toBe(5);
  expect(next.batch.requestId).not.toBe(oldId);
  const challenge = (requestId: string, nonce: string, senderId = 'extension') => {
    const reply = vi.fn();
    listener({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId, nonce }, { id: senderId }, reply);
    return reply;
  };
  expect(challenge(oldId, 'old-nonce')).toHaveBeenCalledWith({ ok: false, error: 'request-failed' });
  expect(challenge(next.batch.requestId, 'new-nonce')).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: next.batch.requestId, nonce: 'new-nonce' });
  expect(challenge('unrelated', 'wrong-nonce')).toHaveBeenCalledWith({ ok: false, error: 'request-failed' });
  expect(challenge(next.batch.requestId, 'wrong-sender', 'other')).toHaveBeenCalledWith({ ok: false, error: 'request-failed' });
  finish.get(3)!({ ok: true, findingCount: 1 });
  await vi.waitFor(() => expect(challenge(oldId, 'late')).toHaveBeenCalledWith({ ok: false, error: 'request-failed' }));
  expect(challenge(next.batch.requestId, 'still-pending')).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: next.batch.requestId, nonce: 'still-pending' });
  expect(ownedPanel()).toBeUndefined();
  finish.get(5)!(liveReply(next));
  await vi.waitFor(() => expect(ownedPanel()?.shadowRoot?.querySelectorAll('article')).toHaveLength(1));
  expect(challenge(next.batch.requestId, 'late')).toHaveBeenCalledWith({ ok: false, error: 'request-failed' });
  expect(addListener).toHaveBeenCalledTimes(1);
});

it('retires revoked pending submissions so a third generation can submit and render', async () => {
  const { addListener, sendMessage } = autoChrome();
  let generation = 3;
  const finish = new Map<number, (value: unknown) => void>();
  sendMessage.mockImplementation((message: { type: string; generation?: number; batch?: { findings: unknown[] } }) => {
    if (message.type === 'CLEARCHOICE_AUTO_STATUS') return Promise.resolve({ ok: true, generation });
    if (message.type === 'CLEARCHOICE_AUTO_SUBMIT') return new Promise((resolve) => { finish.set(message.generation!, resolve); });
    return Promise.resolve({ ok: true, dismissed: false });
  });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  const listener = addListener.mock.calls[0][0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean;
  const challenge = (requestId: string) => {
    const reply = vi.fn();
    listener({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId, nonce: 'nonce' }, { id: 'extension' }, reply);
    return reply;
  };
  await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(1));
  for (const nextGeneration of [5, 7]) {
    generation = nextGeneration; // Both exact-document DISABLE messages were lost.
    const started = vi.fn();
    listener({ type: 'CLEARCHOICE_AUTO_START', version: 1, generation }, { id: 'extension' }, started);
    await vi.waitFor(() => expect(started).toHaveBeenCalledWith({ ok: true }));
    await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(nextGeneration === 5 ? 2 : 3));
  }
  const [first, second, third] = automaticSubmits(sendMessage).map(([message]) => message);
  expect(third.generation).toBe(7);
  for (const old of [first, second]) {
    expect(challenge(old.batch.requestId)).toHaveBeenCalledWith({ ok: false, error: 'request-failed' });
  }
  const attested = { type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: third.batch.requestId, nonce: 'nonce' };
  expect(challenge(third.batch.requestId)).toHaveBeenCalledWith(attested);
  finish.get(3)!(liveReply(first));
  finish.get(5)!(liveReply(second));
  await vi.waitFor(() => expect(challenge(third.batch.requestId)).toHaveBeenCalledWith(attested));
  expect(ownedPanel()).toBeUndefined();
  finish.get(7)!(liveReply(third));
  await vi.waitFor(() => expect(ownedPanel()?.shadowRoot?.querySelectorAll('article')).toHaveLength(1));
  expect(challenge(third.batch.requestId)).toHaveBeenCalledWith({ ok: false, error: 'request-failed' });
  expect(addListener).toHaveBeenCalledTimes(1);
});

it('enable-now supersedes a pending denied bootstrap instead of losing the restart', async () => {
  const { addListener, sendMessage } = autoChrome();
  let deny!: (response: unknown) => void;
  sendMessage.mockImplementationOnce(() => new Promise((resolve) => { deny = resolve; }));
  document.body.innerHTML = betaCheckout;
  await import('./index');
  const listener = addListener.mock.calls[0][0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean;
  const reply = vi.fn();
  listener({ type: 'CLEARCHOICE_AUTO_START', version: 1, generation: 3 }, { id: 'extension' }, reply);
  deny({ ok: false, error: 'request-failed' });
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
  expect(automaticSubmits(sendMessage)).toHaveLength(1);
  expect(addListener).toHaveBeenCalledTimes(1);
});

it('a denied initial status can be restarted by a worker-targeted enable without duplicate listeners', async () => {
  const { addListener, sendMessage } = autoChrome();
  sendMessage.mockResolvedValueOnce({ ok: false, error: 'request-failed' });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_AUTO_STATUS' }));
  const listener = addListener.mock.calls[0][0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean | undefined;
  const rejected = vi.fn();
  expect(listener({ type: 'CLEARCHOICE_AUTO_START', extra: 'unsafe' }, { id: 'extension' }, rejected)).toBeUndefined();
  const reply = vi.fn();
  expect(listener({ type: 'CLEARCHOICE_AUTO_START', version: 1, generation: 3 }, { id: 'extension' }, reply)).toBe(true);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true }));
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
  expect(addListener).toHaveBeenCalledTimes(1);
  listener({ type: 'CLEARCHOICE_AUTO_START', version: 1, generation: 3 }, { id: 'extension' }, vi.fn());
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(automaticSubmits(sendMessage)).toHaveLength(1);
});

it('BFCache pageshow reauthorizes and resumes once, but a revoked restore leaves no panel', async () => {
  const { addListener, sendMessage } = autoChrome();
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
  expect(ownedPanel()).toBeUndefined();
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
  expect(addListener).toHaveBeenCalledTimes(1);
  const submissions = automaticSubmits(sendMessage).length;
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  await new Promise((resolve) => setTimeout(resolve, 180));
  expect(automaticSubmits(sendMessage)).toHaveLength(submissions);
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
  sendMessage.mockImplementation(async (message: { type: string }) => message.type === 'CLEARCHOICE_AUTO_STATUS'
    ? { ok: false, error: 'request-failed' } : { ok: true, dismissed: false });
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  await new Promise((resolve) => setTimeout(resolve, 180));
  expect(ownedPanel()).toBeUndefined();
  expect(automaticSubmits(sendMessage)).toHaveLength(submissions);
});

it('denied or ambiguous status never installs an automatic scan or panel', async () => {
  const { sendMessage } = autoChrome();
  sendMessage.mockResolvedValueOnce({ ok: false, error: 'request-failed' });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_AUTO_STATUS' }));
  document.body.append(document.createElement('p'));
  await new Promise((resolve) => setTimeout(resolve, 180));
  expect(automaticSubmits(sendMessage)).toHaveLength(0);
  expect(ownedPanel()).toBeUndefined();
});

it('a delayed denied status does not erase a manually requested Analyze panel', async () => {
  const { addListener, sendMessage } = installChrome();
  let deny!: (response: unknown) => void;
  sendMessage.mockImplementation((message: TestMessage) => message.type === 'CLEARCHOICE_AUTO_STATUS'
    ? new Promise((resolve) => { deny = resolve; })
    : Promise.resolve(message.type === 'CLEARCHOICE_DISMISSED_GET' ? { ok: true, dismissed: false } : message.type === 'CLEARCHOICE_SUBMIT' ? legacySubmitReply(message) : { ok: true }));
  document.body.innerHTML = betaCheckout;
  await import('./index');
  const listener = addListener.mock.calls[0][0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean;
  const reply = vi.fn();
  listener({ type: 'CLEARCHOICE_ANALYZE', requestId: 'manual-request', nonce: 'manual-nonce' }, { id: 'extension' }, reply);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith(expect.objectContaining({ ok: true })));
  deny({ ok: false, error: 'request-failed' });
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(ownedPanel()).toBeDefined();
});

it('a transient submit refusal gets at most one fresh scan and then displays persisted findings', async () => {
  const { sendMessage } = autoChrome();
  let attempts = 0;
  sendMessage.mockImplementation(async (message: { type: string; batch?: { findings: unknown[] } }) => {
    if (message.type === 'CLEARCHOICE_AUTO_STATUS') return { ok: true, generation: 3 };
    if (message.type === 'CLEARCHOICE_AUTO_SUBMIT') return ++attempts === 1
      ? { ok: false, error: 'retryable-failure' } : liveReply(message);
    return { ok: true, dismissed: false };
  });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(ownedPanel()?.shadowRoot?.querySelectorAll('article')).toHaveLength(1));
  expect(automaticSubmits(sendMessage)).toHaveLength(2);
  expect(automaticSubmits(sendMessage)[0][0].batch.requestId).not.toBe(automaticSubmits(sendMessage)[1][0].batch.requestId);
});

it('a deterministic submit refusal never retries or displays findings', async () => {
  const { sendMessage } = autoChrome();
  sendMessage.mockImplementation(async (message: { type: string }) => message.type === 'CLEARCHOICE_AUTO_STATUS'
    ? { ok: true, generation: 3 } : { ok: false, error: 'request-failed' });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(1));
  document.body.append(document.createElement('span'));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(automaticSubmits(sendMessage)).toHaveLength(1);
  expect(ownedPanel()).toBeUndefined();
});

it('status with a positive generation plus extra fields fails closed', async () => {
  const { sendMessage } = autoChrome();
  sendMessage.mockResolvedValueOnce({ ok: true, generation: 3, origin: 'https://unexpected.example' });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await new Promise((resolve) => setTimeout(resolve, 140));
  expect(sendMessage.mock.calls.map(([message]) => message.type)).toEqual(['CLEARCHOICE_AUTO_STATUS']);
  expect(ownedPanel()).toBeUndefined();
});

it('valid opt-in initially scans, but unsupported and supported zero-finding pages show no panel', async () => {
  const { sendMessage } = autoChrome();
  document.body.innerHTML = '<main>Account settings</main>';
  await import('./index');
  await new Promise((resolve) => setTimeout(resolve, 140));
  expect(automaticSubmits(sendMessage)).toHaveLength(0);
  document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><button>Place order</button></main>';
  await new Promise((resolve) => setTimeout(resolve, 180));
  expect(automaticSubmits(sendMessage)).toHaveLength(0);
  expect(ownedPanel()).toBeUndefined();
});

it('automatically persists inserted screened findings once and renders only the persisted excerpt despite DOM churn', async () => {
  const { sendMessage } = autoChrome();
  document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><button>Place order</button></main>';
  await import('./index');
  document.querySelector('main')?.insertAdjacentHTML('beforeend', '<section>Membership renews automatically for $12 per month until cancelled.</section>');
  await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(1));
  await vi.waitFor(() => expect(ownedPanel()?.shadowRoot?.querySelectorAll('article')).toHaveLength(1));
  const excerpt = automaticSubmits(sendMessage)[0][0].batch.findings[0].screenedExcerpt;
  expect(ownedPanel()?.shadowRoot?.querySelector('.evidence')?.textContent).toBe(excerpt);
  for (let i = 0; i < 12; i++) document.querySelector('main')?.append(document.createElement('span'));
  await new Promise((resolve) => setTimeout(resolve, 240));
  expect(automaticSubmits(sendMessage)).toHaveLength(1);
  expect(document.querySelectorAll('[data-clearchoice-panel]')).toHaveLength(1);
});

it('rejects sensitive candidates, then removes the panel on SPA exit and does not resubmit after exit', async () => {
  const { sendMessage } = autoChrome();
  document.body.innerHTML = betaCheckout.replace('</main>', '<section>Membership renews automatically for $12 per month. example.com/private?token=secret</section></main>');
  await import('./index');
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
  expect(ownedPanel()?.shadowRoot?.textContent).not.toContain('example.com/private');
  document.body.innerHTML = '<main>Account settings</main>';
  await vi.waitFor(() => expect(ownedPanel()).toBeUndefined());
  const count = automaticSubmits(sendMessage).length;
  document.body.append(document.createElement('span'));
  await new Promise((resolve) => setTimeout(resolve, 180));
  expect(automaticSubmits(sendMessage)).toHaveLength(count);
});

it('revocation while submit is pending cannot paint a stale panel', async () => {
  const { addListener, sendMessage } = autoChrome();
  let finish!: (reply: unknown) => void;
  sendMessage.mockImplementation(async (message: { type: string }) => {
    if (message.type === 'CLEARCHOICE_AUTO_STATUS') return { ok: true, generation: 3 };
    if (message.type === 'CLEARCHOICE_AUTO_SUBMIT') return new Promise((resolve) => { finish = resolve; });
    return { ok: true, dismissed: false };
  });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(1));
  const listener = addListener.mock.calls[0][0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean;
  const reply = vi.fn();
  listener({ type: 'CLEARCHOICE_DISABLE' }, {}, reply);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true }));
  finish({ ok: true, findingCount: 1 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(ownedPanel()).toBeUndefined();
});

it('a worker status revoked after a successful submit prevents stale rendering', async () => {
  const { sendMessage } = autoChrome();
  let checks = 0;
  sendMessage.mockImplementation(async (message: { type: string; batch?: { findings: unknown[] } }) => {
    if (message.type === 'CLEARCHOICE_AUTO_STATUS') return ++checks < 3 ? { ok: true, generation: 3 } : { ok: false, error: 'request-failed' };
    if (message.type === 'CLEARCHOICE_AUTO_SUBMIT') return liveReply(message);
    return { ok: true, dismissed: false };
  });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 140));
  expect(ownedPanel()).toBeUndefined();
  expect(sendMessage.mock.calls.filter(([message]) => message.type === 'CLEARCHOICE_DISMISSED_GET')).toHaveLength(0);
});

it('revocation during dismissal lookup still prevents a stale panel', async () => {
  const { sendMessage } = autoChrome();
  let approved = true;
  sendMessage.mockImplementation(async (message: { type: string; batch?: { findings: unknown[] } }) => {
    if (message.type === 'CLEARCHOICE_AUTO_STATUS') return approved ? { ok: true, generation: 3 } : { ok: false, error: 'request-failed' };
    if (message.type === 'CLEARCHOICE_AUTO_SUBMIT') return liveReply(message);
    if (message.type === 'CLEARCHOICE_DISMISSED_GET') { approved = false; return { ok: true, dismissed: false }; }
    return { ok: false, error: 'request-failed' };
  });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(sendMessage.mock.calls.some(([message]) => message.type === 'CLEARCHOICE_DISMISSED_GET')).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 130));
  expect(ownedPanel()).toBeUndefined();
});

it('automatic scanning uses worker messages only, never page network or direct storage', async () => {
  const { sendMessage } = autoChrome();
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  const xhrSpy = vi.spyOn(XMLHttpRequest.prototype, 'send');
  try {
    document.body.innerHTML = betaCheckout;
    await import('./index');
    await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
    expect(automaticSubmits(sendMessage)).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(xhrSpy).not.toHaveBeenCalled();
    expect(chrome.storage.local.get).not.toHaveBeenCalled();
    expect(chrome.storage.local.set).not.toHaveBeenCalled();
    const message = automaticSubmits(sendMessage)[0][0];
    expect(Object.keys(message).sort()).toEqual(['batch', 'generation', 'type', 'version']);
    expect(JSON.stringify(message)).not.toContain(location.href);
  } finally {
    fetchSpy.mockRestore();
    xhrSpy.mockRestore();
  }
});

it('dismissed overflow diagnostic stays hidden during subsequent DOM churn', async () => {
  const { sendMessage } = autoChrome();
  document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><button>Place order</button></main>';
  for (let i = 0; i < 101; i++) document.querySelector('main')?.insertAdjacentHTML('beforeend', '<label><input type="checkbox" checked> Add protection for $5 per month</label>');
  await import('./index');
  await vi.waitFor(() => expect(ownedPanel()?.shadowRoot?.textContent).toContain('could not be saved'));
  ownedPanel()?.shadowRoot?.querySelector<HTMLButtonElement>('[data-clearchoice-dismiss]')?.click();
  await vi.waitFor(() => expect(sendMessage.mock.calls.some(([message]) => message.type === 'CLEARCHOICE_DISMISSED_SET')).toBe(true));
  sendMessage.mockImplementation(async (message: { type: string }) => message.type === 'CLEARCHOICE_AUTO_STATUS'
    ? { ok: true, generation: 3 } : message.type === 'CLEARCHOICE_DISMISSED_GET'
      ? { ok: true, dismissed: true } : { ok: false, error: 'request-failed' });
  document.querySelector('main')?.append(document.createElement('span'));
  await new Promise((resolve) => setTimeout(resolve, 170));
  expect(ownedPanel()).toBeUndefined();
  expect(automaticSubmits(sendMessage)).toHaveLength(0);
});

it('accepted count to overflow sends unavailable without claiming zero or a partial count', async () => {
  const { addListener, sendMessage } = autoChrome();
  const original = sendMessage.getMockImplementation() as (message: { type: string }) => Promise<unknown>;
  sendMessage.mockImplementation(async (message) => {
    if (message.type === 'CLEARCHOICE_AUTO_DOCUMENT_STATUS') {
      const reply = vi.fn();
      addListener.mock.calls[0][0]({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1,
        requestId: message.requestId, nonce: 'overflow-nonce' }, { id: 'extension' }, reply);
      await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE',
        version: 1, requestId: message.requestId, nonce: 'overflow-nonce' }));
      return { ok: true };
    }
    return original(message);
  });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
  expect(automaticSubmits(sendMessage)[0][0].batch.findings).toHaveLength(1);
  for (let i = 0; i < 100; i++) document.querySelector('main')!.insertAdjacentHTML('beforeend',
    `<label><input type="checkbox" checked> Add protection for $${i + 1} per month</label>`);
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_AUTO_DOCUMENT_STATUS',
    version: 1, generation: 3, requestId: expect.any(String), status: 'unavailable-overflow' }));
  await vi.waitFor(() => expect(ownedPanel()?.shadowRoot?.textContent).toContain('could not be saved'));
  expect(automaticSubmits(sendMessage)).toHaveLength(1);
  expect(ownedPanel()?.shadowRoot?.querySelectorAll('article')).toHaveLength(0);
  // Returning to the previously accepted findings must republish that count.
  document.querySelectorAll('label').forEach((label) => label.remove());
  await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(2));
});

async function expectSupersededStatusRecovery(status: 'unavailable-overflow' | 'supported-zero' | 'unsupported-context', retryable = false): Promise<void> {
  const { addListener, sendMessage } = autoChrome();
  const original = sendMessage.getMockImplementation() as (message: { type: string }) => Promise<unknown>;
  const statuses: string[] = [];
  let acceptedCount: number | undefined;
  let finishStatus!: (reply: unknown) => void;
  let finishRecovery!: (reply: unknown) => void;
  sendMessage.mockImplementation(async (message) => {
    if (message.type === 'CLEARCHOICE_AUTO_SUBMIT') {
      if (automaticSubmits(sendMessage).length === 2) {
        return new Promise((resolve) => { finishRecovery = (reply) => { acceptedCount = message.batch.findings.length; resolve(reply); }; });
      }
      acceptedCount = message.batch.findings.length;
    }
    if (message.type === 'CLEARCHOICE_AUTO_DOCUMENT_STATUS') {
      expect(message.status).toBe(status);
      statuses.push(message.requestId);
      if (retryable && statuses.length === 1) return { ok: false, error: 'retryable-failure' };
      // Model a live worker acceptance clearing the badge before IPC returns.
      acceptedCount = undefined;
      return new Promise((resolve) => { finishStatus = resolve; });
    }
    return original(message);
  });
  // Fixed local fixtures only; no page-supplied HTML enters this scenario.
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(ownedPanel()?.shadowRoot?.querySelectorAll('article')).toHaveLength(1));
  expect(acceptedCount).toBe(1);
  if (status === 'unavailable-overflow') {
    for (let i = 0; i < 100; i++) document.querySelector('main')!.insertAdjacentHTML('beforeend',
      `<label><input type="checkbox" checked> Add protection for $${i + 1} per month</label>`);
  } else if (status === 'supported-zero') {
    document.querySelector('section')!.textContent = 'No recurring charges.';
  } else {
    document.body.innerHTML = '<main>Ordinary article</main>';
  }
  // Measured 101-finding scans take ~1.5s; a retry needs two full scans.
  await vi.waitFor(() => expect(finishStatus).toBeDefined(), { timeout: 5000 });
  expect(statuses).toHaveLength(retryable ? 2 : 1);
  expect(new Set(statuses).size).toBe(statuses.length);
  expect(acceptedCount).toBeUndefined();
  expect(ownedPanel()).toBeUndefined();
  if (status === 'unavailable-overflow') document.querySelectorAll('label').forEach((label) => label.remove());
  else document.body.innerHTML = betaCheckout;
  // Flush MutationObserver so the accepted status is obsolete before its receipt.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const challenge = vi.fn();
  addListener.mock.calls[0][0]({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1,
    requestId: statuses.at(-1), nonce: 'superseded' }, { id: 'extension' }, challenge);
  expect(challenge).toHaveBeenCalledWith({ ok: false, error: 'request-failed' });
  finishStatus({ ok: true });
  await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(2), { timeout: 5000 });
  expect(acceptedCount).toBeUndefined();
  expect(ownedPanel()).toBeUndefined(); // No stale diagnostic or findings before acceptance.
  const [first, recovered] = automaticSubmits(sendMessage).map(([message]) => message.batch);
  const signatureFields = (batch: typeof first) => batch.findings.map(({ kind, reason, screenedExcerpt, opaqueFingerprint, ordinal }: {
    kind: string; reason: string; screenedExcerpt: string; opaqueFingerprint: string; ordinal: number;
  }) => [kind, reason, screenedExcerpt, opaqueFingerprint, ordinal]);
  expect(signatureFields(recovered)).toEqual(signatureFields(first));
  expect(recovered.requestId).not.toBe(first.requestId);
  finishRecovery(liveReply({ batch: recovered }));
  await vi.waitFor(() => expect(ownedPanel()?.shadowRoot?.querySelectorAll('article')).toHaveLength(1));
  expect(acceptedCount).toBe(1);
  expect(ownedPanel()?.shadowRoot?.textContent).not.toContain('could not be saved');
  document.querySelector('main')!.append(document.createElement('span'));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(automaticSubmits(sendMessage)).toHaveLength(2);
  expect(statuses).toHaveLength(retryable ? 2 : 1);
}

it('republishes identical findings after a superseded accepted overflow status', async () => {
  await expectSupersededStatusRecovery('unavailable-overflow');
}, 15000);

it('republishes identical findings after a superseded accepted overflow retry', async () => {
  await expectSupersededStatusRecovery('unavailable-overflow', true);
}, 15000);

it.each(['supported-zero', 'unsupported-context'] as const)('republishes identical findings after a superseded accepted %s status', async (status) => {
  await expectSupersededStatusRecovery(status);
}, 10000);

it('retryable overflow status clears the accepted count on a fresh retry and republishes recovery', async () => {
  const { sendMessage } = autoChrome();
  const original = sendMessage.getMockImplementation() as (message: { type: string }) => Promise<unknown>;
  const statuses: string[] = [];
  let acceptedCount: number | undefined;
  let finish!: (reply: unknown) => void;
  sendMessage.mockImplementation(async (message) => {
    if (message.type === 'CLEARCHOICE_AUTO_SUBMIT') acceptedCount = message.batch.findings.length;
    if (message.type === 'CLEARCHOICE_AUTO_DOCUMENT_STATUS') {
      statuses.push(message.requestId);
      if (statuses.length === 1) return { ok: false, error: 'retryable-failure' };
      const reply = await new Promise((resolve) => { finish = resolve; });
      acceptedCount = undefined;
      return reply;
    }
    return original(message);
  });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
  expect(acceptedCount).toBe(1);
  for (let i = 0; i < 100; i++) document.querySelector('main')!.insertAdjacentHTML('beforeend',
    `<label><input type="checkbox" checked> Add protection for $${i + 1} per month</label>`);
  // Two complete 101-finding JSDOM scans can exceed waitFor's 1s default.
  await vi.waitFor(() => expect(statuses).toHaveLength(2), { timeout: 5000 });
  expect(statuses[0]).not.toBe(statuses[1]);
  expect(acceptedCount).toBe(1);
  expect(ownedPanel()).toBeUndefined();
  finish({ ok: true });
  await vi.waitFor(() => expect(ownedPanel()?.shadowRoot?.textContent).toContain('could not be saved'));
  expect(acceptedCount).toBeUndefined();
  expect(automaticSubmits(sendMessage)).toHaveLength(1);
  expect(ownedPanel()?.shadowRoot?.querySelectorAll('article')).toHaveLength(0);
  document.querySelectorAll('label').forEach((label) => label.remove());
  await vi.waitFor(() => expect(automaticSubmits(sendMessage)).toHaveLength(2));
  await vi.waitFor(() => expect(ownedPanel()?.shadowRoot?.querySelectorAll('article')).toHaveLength(1));
  expect(acceptedCount).toBe(1);
});

it.each([
  [{ ok: false, error: 'retryable-failure' }, 2],
  [{ ok: false, error: 'request-failed' }, 1],
  [{ ok: true, extra: 'ambiguous' }, 1],
])('overflow status %j fails closed after at most %i attempts', async (receipt, expectedAttempts) => {
  const { sendMessage } = autoChrome();
  const original = sendMessage.getMockImplementation() as (message: { type: string }) => Promise<unknown>;
  let attempts = 0;
  sendMessage.mockImplementation(async (message) => {
    if (message.type === 'CLEARCHOICE_AUTO_DOCUMENT_STATUS') { attempts++; return receipt; }
    return original(message);
  });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
  // Fixed local fixtures only; no page-supplied HTML enters these tests.
  for (let i = 0; i < 100; i++) document.querySelector('main')!.insertAdjacentHTML('beforeend',
    `<label><input type="checkbox" checked> Add protection for $${i + 1} per month</label>`);
  // Retryable receipts require two complete 101-finding JSDOM scans.
  await vi.waitFor(() => expect(attempts).toBe(expectedAttempts), { timeout: 5000 });
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(attempts).toBe(expectedAttempts);
  expect(ownedPanel()).toBeUndefined();
  document.querySelectorAll('label').forEach((label) => label.remove());
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(automaticSubmits(sendMessage)).toHaveLength(1);
  expect(ownedPanel()).toBeUndefined();
});

it.each(['disable', 'pagehide', 'generation revoked'])('pending retryable overflow status cannot retry after %s', async (lifecycle) => {
  const { addListener, sendMessage } = autoChrome();
  const original = sendMessage.getMockImplementation() as (message: { type: string }) => Promise<unknown>;
  let attempts = 0;
  let revoked = false;
  let finish!: (reply: unknown) => void;
  sendMessage.mockImplementation(async (message) => {
    if (message.type === 'CLEARCHOICE_AUTO_DOCUMENT_STATUS') {
      attempts++;
      return new Promise((resolve) => { finish = resolve; });
    }
    if (message.type === 'CLEARCHOICE_AUTO_STATUS' && revoked) return { ok: false, error: 'request-failed' };
    return original(message);
  });
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(ownedPanel()).toBeDefined());
  for (let i = 0; i < 100; i++) document.querySelector('main')!.insertAdjacentHTML('beforeend',
    `<label><input type="checkbox" checked> Add protection for $${i + 1} per month</label>`);
  await vi.waitFor(() => expect(attempts).toBe(1));
  if (lifecycle === 'disable') addListener.mock.calls[0][0]({ type: 'CLEARCHOICE_DISABLE' }, { id: 'extension' }, vi.fn());
  else if (lifecycle === 'pagehide') window.dispatchEvent(new Event('pagehide'));
  else revoked = true;
  finish({ ok: false, error: 'retryable-failure' });
  document.querySelectorAll('label').forEach((label) => label.remove());
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(attempts).toBe(1);
  expect(automaticSubmits(sendMessage)).toHaveLength(1);
  expect(ownedPanel()).toBeUndefined();
});

it('overflow reports a non-success diagnostic without submitting or showing a partial panel', async () => {
  const { sendMessage } = autoChrome();
  document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><button>Place order</button></main>';
  for (let i = 0; i < 101; i++) document.querySelector('main')?.insertAdjacentHTML('beforeend', `<label><input type="checkbox" checked> Add protection for $${i + 1} per month</label>`);
  await import('./index');
  await new Promise((resolve) => setTimeout(resolve, 260));
  expect(automaticSubmits(sendMessage)).toHaveLength(0);
  expect(ownedPanel()?.shadowRoot?.textContent).toContain('could not be saved');
  expect(ownedPanel()?.shadowRoot?.querySelectorAll('article')).toHaveLength(0);
});

function setSupportedCheckoutContext(): void {
  document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><button>Place order</button></main>';
}

it('does not scan or answer an unsolicited automatic document challenge', async () => {
  const { addListener, sendMessage } = installChrome();
  setSupportedCheckoutContext();
  await import('./index');
  const listener = addListener.mock.calls[0]?.[0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean;
  const reply = vi.fn();
  expect(listener({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId: 'auto-1', nonce: 'nonce-1' }, {}, reply)).toBe(true);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: false, error: 'request-failed' }));
  expect(sendMessage.mock.calls.map(([message]) => message.type)).toEqual(['CLEARCHOICE_AUTO_STATUS']);
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
});

it('attests only the matching in-flight automatic observation without scanning', async () => {
  const { addListener, sendMessage } = installChrome();
  setSupportedCheckoutContext();
  const { submitAutomaticObservation } = await import('./index');
  const listener = addListener.mock.calls[0]?.[0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean;
  let complete!: (value: unknown) => void;
  sendMessage.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH' as const, version: 1 as const, requestId: 'auto-1', findings: [] };
  const submission = submitAutomaticObservation(1, batch);
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_AUTO_SUBMIT', version: 1, generation: 1, batch }));
  const request = { type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId: 'auto-1', nonce: 'nonce-1' };
  const reply = vi.fn();
  listener(request, { id: 'other' }, reply);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: false, error: 'request-failed' }));
  const valid = vi.fn();
  listener({ ...request, requestId: 'other' }, { id: 'extension' }, valid);
  await vi.waitFor(() => expect(valid).toHaveBeenCalledWith({ ok: false, error: 'request-failed' }));
  const attested = vi.fn();
  listener(request, { id: 'extension' }, attested);
  await vi.waitFor(() => expect(attested).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: 'auto-1', nonce: 'nonce-1' }));
  expect(sendMessage.mock.calls.filter(([message]) => message.type === 'CLEARCHOICE_AUTO_SUBMIT')).toHaveLength(1);
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
  complete({ ok: true, findingCount: 0 });
  await expect(submission).resolves.toEqual({ ok: true, findingCount: 0 });
  const late = vi.fn();
  listener(request, { id: 'extension' }, late);
  await vi.waitFor(() => expect(late).toHaveBeenCalledWith({ ok: false, error: 'request-failed' }));
});

it('rejects duplicate request IDs and bounds simultaneous automatic challenges', async () => {
  const { addListener, sendMessage } = installChrome();
  const { submitAutomaticObservation } = await import('./index');
  const listener = addListener.mock.calls[0][0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean;
  const pending = new Map<string, (value: unknown) => void>();
  sendMessage.mockImplementation((message: { type: string; batch?: { requestId: string } }) => message.type === 'CLEARCHOICE_AUTO_SUBMIT'
    ? new Promise((resolve) => { pending.set(message.batch!.requestId, resolve); }) : Promise.resolve({ ok: false, error: 'request-failed' }));
  const batch = (requestId: string) => ({ type: 'CLEARCHOICE_FINDINGS_BATCH' as const, version: 1 as const, requestId, findings: [] });
  const first = submitAutomaticObservation(3, batch('auto-first'));
  await expect(submitAutomaticObservation(3, batch('auto-first'))).rejects.toThrow('Automatic observation unavailable');
  const second = submitAutomaticObservation(5, batch('auto-second'));
  await expect(submitAutomaticObservation(7, batch('auto-third'))).rejects.toThrow('Automatic observation unavailable');
  expect(automaticSubmits(sendMessage)).toHaveLength(2);
  const challenge = vi.fn();
  listener({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId: 'auto-third', nonce: 'nonce' }, { id: 'extension' }, challenge);
  expect(challenge).toHaveBeenCalledWith({ ok: false, error: 'request-failed' });
  pending.get('auto-first')!({ ok: true, findingCount: 0 });
  await expect(first).resolves.toEqual({ ok: true, findingCount: 0 });
  const third = submitAutomaticObservation(7, batch('auto-third'));
  expect(automaticSubmits(sendMessage)).toHaveLength(3);
  pending.get('auto-second')!({ ok: true, findingCount: 0 });
  pending.get('auto-third')!({ ok: true, findingCount: 0 });
  await expect(second).resolves.toEqual({ ok: true, findingCount: 0 });
  await expect(third).resolves.toEqual({ ok: true, findingCount: 0 });
});

it('late completion of an aborted request cannot retire a reused request ID', async () => {
  const { addListener, sendMessage } = installChrome();
  const { submitAutomaticObservation } = await import('./index');
  const listener = addListener.mock.calls[0][0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean;
  const completions: Array<(value: unknown) => void> = [];
  sendMessage.mockImplementation(() => new Promise(resolve => { completions.push(resolve); }));
  const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH' as const, version: 1 as const, requestId: 'auto-reused', findings: [] };
  const controller = new AbortController();
  const old = submitAutomaticObservation(1, batch, controller.signal);
  controller.abort();
  const current = submitAutomaticObservation(2, batch);
  completions[0]({ ok: true, findingCount: 0 });
  await expect(old).rejects.toThrow('Automatic observation superseded');
  const reply = vi.fn();
  listener({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId: batch.requestId, nonce: 'nonce' }, { id: 'extension' }, reply);
  expect(reply).toHaveBeenCalledWith({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: batch.requestId, nonce: 'nonce' });
  await expect(submitAutomaticObservation(3, batch)).rejects.toThrow('Automatic observation unavailable');
  completions[1]({ ok: true, findingCount: 0 });
  await expect(current).resolves.toEqual({ ok: true, findingCount: 0 });
});

it('exposes a structured retryable signal to the future automatic observer', async () => {
  const { sendMessage } = installChrome();
  const { submitAutomaticObservation } = await import('./index');
  const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH' as const, version: 1 as const, requestId: 'auto-retry', findings: [] };
  sendMessage.mockResolvedValueOnce({ ok: false, error: 'retryable-failure' });
  await expect(submitAutomaticObservation(1, batch)).rejects.toMatchObject({ retryable: true });
  sendMessage.mockResolvedValueOnce({ ok: false, error: 'request-failed' });
  await expect(submitAutomaticObservation(1, batch)).rejects.toMatchObject({ retryable: false });
});

it('marks a worker messaging interruption as retryable', async () => {
  const { sendMessage } = installChrome();
  const { submitAutomaticObservation } = await import('./index');
  sendMessage.mockRejectedValueOnce(new Error('worker restarted'));
  const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH' as const, version: 1 as const, requestId: 'auto-restart', findings: [] };
  await expect(submitAutomaticObservation(1, batch)).rejects.toMatchObject({ retryable: true });
});

it('disable removes the current owned panel without scanning or changing dismissal and rejects extra fields', async () => {
  const { addListener, sendMessage } = installChrome();
  document.body.innerHTML = betaCheckout;
  await import('./index');
  const listener = addListener.mock.calls[0]?.[0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean | undefined;
  const reply = vi.fn();
  listener({ type: 'CLEARCHOICE_ANALYZE', requestId: 'manual-request', nonce: 'manual-nonce' }, { id: 'extension' }, reply);
  await vi.waitFor(() => expect(document.querySelector('[data-clearchoice-panel]')).not.toBeNull());
  sendMessage.mockClear();
  expect(listener({ type: 'CLEARCHOICE_DISABLE', extra: 'private' }, {}, reply)).toBeUndefined();
  expect(document.querySelector('[data-clearchoice-panel]')).not.toBeNull();
  const disabled = vi.fn();
  expect(listener({ type: 'CLEARCHOICE_DISABLE' }, {}, disabled)).toBe(true);
  await vi.waitFor(() => expect(disabled).toHaveBeenCalledWith({ ok: true }));
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
  expect(sendMessage).not.toHaveBeenCalled();
});

it('routes dismissed state through worker and never calls content storage', async () => {
  const { addListener, sendMessage } = installChrome();
  setSupportedCheckoutContext();
  await import('./index');
  const listener = addListener.mock.calls[0]?.[0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean;
  const reply = vi.fn();
  listener({ type: 'CLEARCHOICE_ANALYZE', requestId: 'req1', nonce: 'nonce1' }, { id: 'extension' }, reply);
  await vi.waitFor(() => expect(reply).toHaveBeenCalled());
  expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_DISMISSED_GET' });
  expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'CLEARCHOICE_SUBMIT', nonce: 'nonce1' }));
  expect(chrome.storage.local.get).not.toHaveBeenCalled();
  expect(chrome.storage.local.set).not.toHaveBeenCalled();
});

it('rejects a malformed batch receipt and does not render or report success', async () => {
  const { addListener, sendMessage } = installChrome();
  sendMessage.mockImplementation(async (message: { type: string }) => message.type === 'CLEARCHOICE_SUBMIT'
    ? { ok: true, findingCount: 1 }
    : message.type === 'CLEARCHOICE_DISMISSED_GET' ? { ok: true, dismissed: false }
      : { ok: false, error: 'request-failed' });
  setSupportedCheckoutContext();
  await import('./index');
  const listener = addListener.mock.calls[0]?.[0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean;
  const reply = vi.fn();
  listener({ type: 'CLEARCHOICE_ANALYZE', requestId: 'req1', nonce: 'nonce1' }, { id: 'extension' }, reply);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: false, error: 'request-failed' }));
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
});

it('reports only persisted eligible findings when checkout evidence is screened out', async () => {
  const { addListener, sendMessage } = installChrome();
  document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically every month for $12. example.com/checkout?token=private</section><button>Place order</button></main>';
  await import('./index');
  const listener = addListener.mock.calls[0]?.[0] as (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean;
  const reply = vi.fn();
  listener({ type: 'CLEARCHOICE_ANALYZE', requestId: 'req1', nonce: 'nonce1' }, { id: 'extension' }, reply);
  await vi.waitFor(() => expect(reply).toHaveBeenCalled());
  const submission = sendMessage.mock.calls.find(([message]) => message.type === 'CLEARCHOICE_SUBMIT')?.[0];
  expect(submission?.batch.findings).toHaveLength(0);
  expect(reply).toHaveBeenCalledWith({ ok: true, status: 'supported', findingCount: 0 });
  const panel = document.querySelector<HTMLElement>('[data-clearchoice-panel]');
  expect(panel).toBeNull();
});

it('registers one listener and renders one panel when the payload is injected repeatedly', async () => {
  const { addListener } = installChrome();
  document.body.innerHTML = betaCheckout;

  await import('./index');
  await import('./index');

  expect(addListener).toHaveBeenCalledTimes(1);
  const listener = addListener.mock.calls[0]?.[0] as (
    message: unknown,
    sender: unknown,
    sendResponse: (response: unknown) => void,
  ) => boolean;
  const sendResponse = vi.fn();
  expect(listener({ type: 'CLEARCHOICE_ANALYZE', requestId: 'manual-request', nonce: 'manual-nonce' }, { id: 'extension' }, sendResponse)).toBe(true);
  await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ ok: true, status: 'supported', findingCount: 1 }));
  expect(document.querySelectorAll('[data-clearchoice-panel]')).toHaveLength(1);
});

it('preserves host panel markup through Analyze and Restore', async () => {
  const { addListener } = installChrome();
  setSupportedCheckoutContext();
  const hostPanel = document.createElement('aside');
  hostPanel.dataset.clearchoicePanel = '';
  hostPanel.textContent = 'Host checkout sidebar';
  document.body.append(hostPanel);

  await import('./index');
  const listener = addListener.mock.calls[0]?.[0] as (
    message: unknown,
    sender: unknown,
    sendResponse: (response: unknown) => void,
  ) => boolean;
  const analyzeResponse = vi.fn();
  const restoreResponse = vi.fn();

  expect(listener({ type: 'CLEARCHOICE_ANALYZE', requestId: 'manual-request', nonce: 'manual-nonce' }, { id: 'extension' }, analyzeResponse)).toBe(true);
  await vi.waitFor(() => expect(analyzeResponse).toHaveBeenCalledWith({ ok: true, status: 'supported', findingCount: 0 }));
  expect(listener({ type: 'CLEARCHOICE_RESTORE' }, {}, restoreResponse)).toBe(true);
  await vi.waitFor(() => expect(restoreResponse).toHaveBeenCalledWith({ ok: true }));

  expect(hostPanel.isConnected).toBe(true);
  expect(hostPanel.textContent).toBe('Host checkout sidebar');
});

it('removes only its own panel and returns a count-only unsupported response without reading private form values', async () => {
  const { addListener } = installChrome();
  document.body.innerHTML = betaCheckout;
  await import('./index');
  const listener = addListener.mock.calls[0]?.[0] as (
    message: unknown,
    sender: unknown,
    sendResponse: (response: unknown) => void,
  ) => boolean;
  const initialResponse = vi.fn();
  listener({ type: 'CLEARCHOICE_ANALYZE', requestId: 'manual-request', nonce: 'manual-nonce' }, { id: 'extension' }, initialResponse);
  await vi.waitFor(() => expect(document.querySelector('[data-clearchoice-panel]')).not.toBeNull());

  document.body.innerHTML = `
    <main><h1>Account settings</h1><p>Manage payment preferences.</p></main>
    <input value="private@example.test" placeholder="Checkout Order summary Pay now" autocomplete="cc-number">
    <textarea>4111111111111111 Checkout Order summary Place order</textarea>
    <select><option>confidential Order total</option></select>
    <div contenteditable="true">secret Checkout Subtotal</div>
  `;
  const sendResponse = vi.fn();

  expect(listener({ type: 'CLEARCHOICE_ANALYZE', requestId: 'manual-request', nonce: 'manual-nonce' }, { id: 'extension' }, sendResponse)).toBe(true);
  await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ ok: true, status: 'unsupported-context', findingCount: 0 }));

  const serialized = JSON.stringify({ response: sendResponse.mock.calls[0]?.[0], panel: document.querySelector('[data-clearchoice-panel]')?.textContent });
  expect(serialized).not.toContain('private@example.test');
  expect(serialized).not.toContain('4111111111111111');
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
});

it('ignores malformed inbound requests without analyzing or restoring', async () => {
  const { addListener } = installChrome();
  await import('./index');
  const listener = addListener.mock.calls[0]?.[0] as (
    message: unknown,
    sender: unknown,
    sendResponse: (response: unknown) => void,
  ) => boolean | undefined;
  const sendResponse = vi.fn();

  expect(listener({ type: 'CLEARCHOICE_ANALYZE', pageTitle: 'private' }, {}, sendResponse)).toBeUndefined();
  expect(listener({ type: 'CLEARCHOICE_RESTORE', checkoutHtml: '<form>' }, {}, sendResponse)).toBeUndefined();
  await Promise.resolve();

  expect(sendResponse).not.toHaveBeenCalled();
  expect(document.querySelector('[data-clearchoice-panel]')).toBeNull();
});

it('content-payload/JSDOM integration: a sensitive static candidate never reaches a rendered evidence element', async () => {
  const { addListener } = installChrome();
  const maskedCard = 'Card (**** 4242)';
  document.body.innerHTML = `
    <main>
      <aside>Order summary — Subtotal: $24</aside>
      <section>Membership renews automatically every month for $12. ${maskedCard}</section>
      <button>Place order</button>
    </main>`;
  await import('./index');
  const listener = addListener.mock.calls[0]?.[0] as (
    message: unknown,
    sender: unknown,
    sendResponse: (response: unknown) => void,
  ) => boolean;
  const sendResponse = vi.fn();

  expect(listener({ type: 'CLEARCHOICE_ANALYZE', requestId: 'manual-request', nonce: 'manual-nonce' }, { id: 'extension' }, sendResponse)).toBe(true);
  await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ ok: true, status: 'supported', findingCount: 0 }));

  const panel = document.querySelector<HTMLElement>('[data-clearchoice-panel]');
  const content = panel?.shadowRoot ?? panel;
  expect(panel).toBeNull();
  expect(content?.textContent ?? '').not.toContain(maskedCard);
});

it.each([
  'Payment xxxx 4242',
  'Payment:xxxx 4242',
  'Payment (xxxx 4242)',
  'Payment method: XXXX 4242',
])('content-payload/JSDOM integration: payment-context x-masked card text never reaches evidence or a rendered evidence element: %s', async (maskedCard) => {
  const { addListener } = installChrome();
  document.body.innerHTML = `
    <main>
      <aside>Order summary — Subtotal: $24</aside>
      <section>Membership renews automatically every month for $12. ${maskedCard}</section>
      <button>Place order</button>
    </main>`;
  await import('./index');
  const listener = addListener.mock.calls[0]?.[0] as (
    message: unknown,
    sender: unknown,
    sendResponse: (response: unknown) => void,
  ) => boolean;
  const sendResponse = vi.fn();

  expect(listener({ type: 'CLEARCHOICE_ANALYZE', requestId: 'manual-request', nonce: 'manual-nonce' }, { id: 'extension' }, sendResponse)).toBe(true);
  await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ ok: true, status: 'supported', findingCount: 0 }));

  const panel = document.querySelector<HTMLElement>('[data-clearchoice-panel]');
  const content = panel?.shadowRoot ?? panel;
  expect(panel).toBeNull();
  expect(content?.textContent ?? '').not.toContain(maskedCard);
});

it('content-payload/JSDOM integration preserves every host checkout integrity predicate through Analyze, Dismiss, Restore, repeated Analyze, and summary replacement', async () => {
  const { addListener } = installChrome();
  document.body.innerHTML = `
    <main><h1>Local beta checkout</h1>
      <form id="checkout" action="#fake-order-confirmation">
        <input id="email" name="fake-email" type="email" value="beta-customer@example.test">
        <input id="paid" name="fake-protection" type="checkbox" checked>
        <input id="gift" name="fake-gift" type="checkbox">
        <input id="disabled" name="fake-card" type="text" value="fake-card-4242" disabled>
        <select id="delivery" name="fake-delivery"><option value="standard" selected>Standard</option><option value="express">Express</option></select>
        <aside>Order summary</aside>
        <button id="submit" type="submit">Place order (fake)</button>
      </form>
      <aside id="order-summary">Order summary — Beta membership renews automatically for $12 per month until cancelled.</aside>
      <button id="replace-summary" type="button">Replace fake order summary</button>
      <a id="fragment" href="#delivery-details">Delivery details</a><section id="delivery-details"></section>
    </main>`;
  history.replaceState(null, '', '#checkout');
  await import('./index');

  const hostSnapshot = () => {
    const owned = (node: Element) => node.closest('[data-clearchoice-panel]') !== null;
    return {
      href: location.href,
      forms: Array.from(document.forms, (form) => ({ action: form.action })),
      controls: Array.from(document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')).filter((node) => !owned(node)).map((node) => ({
        tag: node.tagName, name: node.name, type: node instanceof HTMLInputElement ? node.type : 'select-one', value: node.value,
        checked: node instanceof HTMLInputElement ? node.checked : undefined, disabled: node.disabled,
      })),
      nodes: Array.from(document.querySelectorAll<HTMLElement>('input, button, a')).filter((node) => !owned(node)),
    };
  };
  const listener = addListener.mock.calls[0]?.[0] as (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean;
  const request = async (type: 'CLEARCHOICE_ANALYZE' | 'CLEARCHOICE_RESTORE') => {
    const sendResponse = vi.fn();
    expect(listener(type === 'CLEARCHOICE_ANALYZE' ? { type, requestId: 'manual-request', nonce: 'manual-nonce' } : { type }, { id: 'extension' }, sendResponse)).toBe(true);
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    if (type === 'CLEARCHOICE_ANALYZE') expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({ ok: true, status: 'supported', findingCount: 1 }));
  };
  const assertUnchanged = () => {
    const after = hostSnapshot();
    expect(after.href).toBe(before.href);
    expect(after.forms).toEqual(before.forms);
    expect(after.controls).toEqual(before.controls);
    expect(after.nodes).toEqual(before.nodes);
  };

  const received: string[] = [];
  for (const eventName of ['pointerdown', 'pointerup', 'keydown', 'submit', 'click']) {
    document.addEventListener(eventName, () => received.push(eventName));
  }
  expect(document.querySelector<HTMLInputElement>('#email')?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'A' }))).toBe(true);
  expect(document.querySelector('#paid')?.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }))).toBe(true);
  expect(document.querySelector('#paid')?.dispatchEvent(new Event('pointerup', { bubbles: true, cancelable: true }))).toBe(true);
  expect(document.querySelector('#checkout')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))).toBe(true);
  expect(document.querySelector('#fragment')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(true);
  expect(received).toEqual(expect.arrayContaining(['keydown', 'pointerdown', 'pointerup', 'submit', 'click']));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const before = hostSnapshot();

  await request('CLEARCHOICE_ANALYZE');
  expect(document.querySelectorAll('[data-clearchoice-panel]')).toHaveLength(1);
  expect(document.querySelector('[data-clearchoice-panel]')?.closest('form')).toBeNull();
  assertUnchanged();

  const panel = document.querySelector<HTMLElement>('[data-clearchoice-panel]');
  const dismiss = panel?.shadowRoot?.querySelector<HTMLButtonElement>('button') ?? panel?.querySelector<HTMLButtonElement>('button');
  dismiss?.click();
  expect(document.querySelectorAll('[data-clearchoice-panel]')).toHaveLength(0);
  assertUnchanged();

  await request('CLEARCHOICE_RESTORE');
  expect(document.querySelectorAll('[data-clearchoice-panel]')).toHaveLength(0);
  assertUnchanged();

  await request('CLEARCHOICE_ANALYZE');
  await request('CLEARCHOICE_ANALYZE');
  expect(document.querySelectorAll('[data-clearchoice-panel]')).toHaveLength(1);
  assertUnchanged();

  const summary = document.querySelector('#order-summary');
  const replacement = document.createElement('aside');
  replacement.id = 'order-summary';
  replacement.textContent = 'Updated local order summary';
  summary?.replaceWith(replacement);
  await Promise.resolve();
  expect(document.querySelectorAll('[data-clearchoice-panel]')).toHaveLength(1);
  assertUnchanged();
});

it.each([
  { ok: true, findingCount: 1 },
  { ok: true, version: 3, requestId: 'live-1', findingCount: 0, savedCount: 0, pageOnlyIndices: [0] },
  { ok: true, version: 3, requestId: 'live-1', findingCount: 1, savedCount: 0, pageOnlyIndices: Array(1) },
  { ok: true, version: 3, requestId: 'live-1', findingCount: 1, savedCount: 0, pageOnlyIndices: [1] },
  { ok: true, version: 3, requestId: 'other', findingCount: 1, savedCount: 0, pageOnlyIndices: [0] },
])('refuses old or malformed automatic live receipts %#', async reply => {
  const { sendMessage } = installChrome();
  const { submitAutomaticObservation } = await import('./index');
  const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH' as const, version: 3 as const, requestId: 'live-1', findings: [{ version: 3 as const, requestId: 'live-1', kind: 'recurring-charge' as const, reason: 'price-cadence' as const, screenedExcerpt: 'Recurring charge detected ($12 per month).' }] };
  sendMessage.mockResolvedValueOnce(reply);
  await expect(submitAutomaticObservation(1, batch)).rejects.toThrow('Automatic observation refused');
});

it.each(['manual','automatic','file'].flatMap(mode=>[1,2].map(offers=>({mode,offers}))))('registered accepted offer grouping in $mode/$offers preserves all excerpts/counts',async ({mode,offers})=>{
 const {addListener,sendMessage}=autoChrome();
 if(mode==='file')vi.stubGlobal('location',{protocol:'file:',origin:'null'});
 const prior=sendMessage.getMockImplementation()! as (message:{type:string;requestId?:string;batch?:{findings:unknown[]}})=>Promise<unknown>;sendMessage.mockImplementation(async(message:{type:string;requestId?:string;batch?:{findings:unknown[]}})=>{
  if(message.type==='CLEARCHOICE_AUTO_STATUS'&&mode!=='automatic')return {ok:false};
  if(message.type==='CLEARCHOICE_SUBMIT')return liveReply(message);
  if(message.type==='CLEARCHOICE_FILE_ADMIT')return {ok:true,requestId:message.requestId};
  return prior(message);
 });
 document.body.innerHTML='<main><aside>Order summary — Subtotal: $24</aside><div><input id="group-a" type="checkbox" checked aria-describedby="price-a"><div><label for="group-a">VIP A</label><p id="price-a">$5/month</p></div></div><button>Place order</button></main>';
 if(offers===2)document.querySelector('main')!.insertAdjacentHTML('beforeend','<div><input id="group-b" type="checkbox" checked aria-describedby="price-b"><div><label for="group-b">VIP B</label><p id="price-b">$9 per month</p></div></div>');
 await import('./index');const listener=addListener.mock.calls[0][0];const call=(request:unknown)=>new Promise(resolve=>listener(request,{id:'extension'},resolve));
 if(mode==='manual')expect(await call({type:'CLEARCHOICE_ANALYZE',version:2,requestId:'group-scan',nonce:'group-nonce'})).toMatchObject({ok:true,findingCount:2*offers,savedCount:2*offers,pageOnlyCount:0});
 if(mode==='file'){expect(await call({type:'CLEARCHOICE_FILE_EXTRACT',version:2,epoch:0,requestId:'group-file'})).toMatchObject({batch:{findings:expect.any(Array)}});expect(await call({type:'CLEARCHOICE_FILE_PUBLISH',version:1,requestId:'group-file'})).toMatchObject({ok:true});}
 await vi.waitFor(()=>expect(Array.from(document.querySelectorAll<HTMLElement>('aside,div')).find(el=>el.shadowRoot?.querySelector('[data-offer-group]'))).toBeDefined());
 const host=Array.from(document.querySelectorAll<HTMLElement>('aside,div')).find(el=>el.shadowRoot?.querySelector('[data-offer-group]'))!;expect(host.shadowRoot!.querySelectorAll('[data-offer-group]')).toHaveLength(offers);expect(host.shadowRoot!.textContent).toContain('2 related signals');expect(host.shadowRoot!.querySelectorAll('.evidence,.excerpt')).toHaveLength(2*offers);
 expect(chrome.storage.local.set).not.toHaveBeenCalled();
});

it('T04 regression: registered unbound Analyze is ignored before scan or side effects', async () => {
  const { addListener, sendMessage } = installChrome();
  document.body.innerHTML = betaCheckout;
  await import('./index');
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEARCHOICE_AUTO_STATUS' }));
  sendMessage.mockClear();
  const scan = vi.spyOn(document.body, 'childNodes', 'get');
  const reply = vi.fn();
  expect(addListener.mock.calls[0][0]({ type: 'CLEARCHOICE_ANALYZE' }, { id: 'extension' }, reply)).toBeUndefined();
  await Promise.resolve();
  expect(scan).not.toHaveBeenCalled();
  expect(reply).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
  expect(chrome.storage.local.set).not.toHaveBeenCalled();
  expect(ownedPanel()).toBeUndefined();
  scan.mockRestore();
});
