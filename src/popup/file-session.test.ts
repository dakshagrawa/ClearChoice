import { afterEach, expect, it, vi } from 'vitest';
import { BETA_BUILD_ID } from '../shared/beta-telemetry-config';
import { mountFileAnalysis } from './file-session';
afterEach(() => { document.body.replaceChildren(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('starts only on Analyze, approves fresh ready once, and accepts only matching screened result', () => {
 const listeners: Array<(v: unknown) => void> = [];
 const port = { postMessage: vi.fn(), disconnect: vi.fn(), onMessage: { addListener: (fn: (v: unknown) => void) => listeners.push(fn) }, onDisconnect: { addListener: vi.fn() } };
 vi.stubGlobal('chrome', { runtime: { connect: vi.fn(() => port) } });
 const root = document.createElement('div'); document.body.append(root);
 const ui = mountFileAnalysis(root, () => true); ui.setTarget(true);
 expect(port.postMessage).not.toHaveBeenCalled(); ui.analyze();
 expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'FILE_PREPARE', version: 2 });
 const intentId = 'a'.repeat(32); listeners[0]({ type: 'FILE_READY', version: 2, intentId });
 expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'FILE_APPROVE', version: 2, intentId });
 listeners[0]({ type: 'FILE_RESULT', version: 2, intentId: 'b'.repeat(32), status: 'supported', findingCount: 0, findings: [] });
 expect(root.textContent).not.toContain('No matching signals');
 listeners[0]({ type: 'FILE_RESULT', version: 2, intentId, status: 'supported', findingCount: 1, findings: [{ kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Recurring charge detected ($12 per month).' }] });
 expect(root.textContent).toContain('1 possible signal'); expect(root.textContent).not.toContain('$12 per month'); expect(port.disconnect).toHaveBeenCalled();
});
it('uses the main Analyze click as the only file analysis approval', async () => {
 vi.resetModules(); document.body.innerHTML = '<div id="app"></div>';
 const port = { postMessage: vi.fn(), disconnect: vi.fn(), onMessage: { addListener: vi.fn() }, onDisconnect: { addListener: vi.fn() } };
 const sendMessage = vi.fn(async (message: { type: string }) => {
  if (message.type === 'CLEARCHOICE_BETA_CONSENT_GET') return { ok: true, enabled: true, accepted: true, build: BETA_BUILD_ID };
  if (message.type === 'CLEARCHOICE_POLICY_GET') return { type: message.type, version: 1, policy: { version: 2, global: 'unset', futureSites: 'ask', generation: 1, sites: {}, grants: {} } };
  if (message.type === 'CLEARCHOICE_SUBSCRIPTION_LIST') return { type: message.type, version: 1, subscriptions: [] };
  if (message.type === 'CLEARCHOICE_REVIEW_LIST') return { type: message.type, version: 1, offset: 0, total: 0, needsReviewCount: 0, retentionPolicy: 30, findings: [] };
  return { permitted: false };
 });
 const sessionPort = { postMessage: vi.fn(), disconnect: vi.fn(), onMessage: { addListener: vi.fn() }, onDisconnect: { addListener: vi.fn() } };
 vi.stubGlobal('chrome', { runtime: { sendMessage, connect: ({ name }: { name?: string } = {}) => name === 'CLEARCHOICE_POPUP_SESSION_V1' ? sessionPort : port }, tabs: { query: vi.fn(async () => [{ id: 42 }]), get: vi.fn(async () => ({ id: 42, url: 'file:///owned/synthetic.html' })) } });
 await import('./main');
 await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.file-analysis')?.hidden).toBe(false));
 const analyze = document.querySelector<HTMLButtonElement>('[data-action="analyze"]')!;
 expect(analyze.disabled).toBe(false); expect(document.querySelector('[data-file-analyze]')).toBeNull(); expect(port.postMessage).not.toHaveBeenCalled();
 analyze.click(); expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'FILE_PREPARE', version: 2 });
 expect(document.querySelector<HTMLButtonElement>('[data-action="restore"]')!.disabled).toBe(true);
 expect(sendMessage.mock.calls.some(([m]) => m.type === 'CLEARCHOICE_SUBSCRIPTION_LIST')).toBe(true);
 expect(sendMessage.mock.calls.some(([m]) => m.type === 'CLEARCHOICE_REVIEW_LIST')).toBe(true);
 expect(sendMessage.mock.calls.some(([m]) => /CREATE|UPDATE|DELETE|SUBMIT/.test(m.type))).toBe(false);
 window.dispatchEvent(new Event('pagehide'));
});
it('cancels pending analysis at the bounded deadline and ignores late ready', async () => {
 vi.useFakeTimers(); const listeners: Array<(v: unknown) => void> = [];
 const port = { postMessage: vi.fn(), disconnect: vi.fn(), onMessage: { addListener: (fn: (v: unknown) => void) => listeners.push(fn) }, onDisconnect: { addListener: vi.fn() } };
 vi.stubGlobal('chrome', { runtime: { connect: () => port } });
 const root = document.createElement('div'); document.body.append(root); const ui = mountFileAnalysis(root, () => true); ui.setTarget(true); ui.analyze();
 await vi.advanceTimersByTimeAsync(30_001); expect(port.disconnect).toHaveBeenCalledOnce(); expect(root.textContent).toContain('Reload');
 listeners[0]({ type: 'FILE_READY', version: 2, intentId: 'b'.repeat(32) }); expect(port.postMessage).toHaveBeenCalledTimes(1);
});

it('a legacy peer cannot become a successful zero result', () => {
 const listeners: Array<(v: unknown) => void> = [];
 const port = { postMessage: vi.fn(), disconnect: vi.fn(), onMessage: { addListener: (fn: (v: unknown) => void) => listeners.push(fn) }, onDisconnect: { addListener: vi.fn() } };
 vi.stubGlobal('chrome', { runtime: { connect: () => port } });
 const root = document.createElement('div'); document.body.append(root); const ui = mountFileAnalysis(root, () => true); ui.setTarget(true); ui.analyze();
 listeners[0]({ type: 'FILE_READY', version: 1, intentId: 'a'.repeat(32) });
 expect(root.textContent).toContain('unavailable'); expect(root.textContent).toContain('Reload'); expect(root.textContent).not.toContain('No matching signals'); expect(port.disconnect).toHaveBeenCalled();
});
