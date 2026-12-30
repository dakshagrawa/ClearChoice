import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { BETA_BUILD_ID } from '../shared/beta-telemetry-config';

const consentGet = (accepted: boolean, enabled = true, build = BETA_BUILD_ID) => ({
  ok: true,
  enabled,
  accepted,
  build,
});

function installChrome(
  handler: (message: { type: string; version?: number }) => unknown,
) {
  const sendMessage = vi.fn((message: { type: string; version?: number }) => {
    try {
      return Promise.resolve(handler(message));
    } catch (error) {
      return Promise.reject(error);
    }
  });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage },
  });
  return { sendMessage };
}

async function mountOnboarding(
  handler: (message: { type: string; version?: number }) => unknown = (message) => {
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_GET') return consentGet(false);
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_ACCEPT') {
      return { ok: true, accepted: true, build: BETA_BUILD_ID };
    }
    throw new Error(`Unexpected onboarding RPC: ${message.type}`);
  },
) {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  const mocks = installChrome(handler);
  await import('./main');
  return mocks;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

it('contains zero network APIs or external URL sinks across onboarding source files', () => {
  const files = [
    'src/onboarding/index.html',
    'src/onboarding/main.ts',
    'src/onboarding/onboarding.css',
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
  const html = readFileSync('src/onboarding/index.html', 'utf8');
  expect(html).toContain('href="./onboarding.css"');
  expect(html).toContain('src="./main.ts"');
  expect(html).toContain('<div id="app"></div>');
});

it('renders clear beta-only mandatory disclosure, accepts once on click, and transitions to ready state', async () => {
  let resolveAccept!: (value: unknown) => void;
  const { sendMessage } = await mountOnboarding((message) => {
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_GET') return consentGet(false);
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_ACCEPT') {
      return new Promise((resolve) => { resolveAccept = resolve; });
    }
    throw new Error(`Unexpected RPC: ${message.type}`);
  });

  const text = document.body.textContent ?? '';
  expect(text).toContain(BETA_BUILD_ID);
  expect(text).toMatch(/beta.*only/i);
  expect(text).toMatch(/Chrome Web Store/i);
  expect(text).toMatch(/anonymous crash/i);
  expect(text).toMatch(/event type/i);
  expect(text).toMatch(/event timestamp/i);
  expect(text).toMatch(/coarse OS/i);
  expect(text).toMatch(/Chrome major version/i);
  expect(text).toMatch(/install ID/i);
  expect(text).toMatch(/finding count/i);
  expect(text).toMatch(/error code/i);
  expect(text).toMatch(/sanitized error summary.*120 char/i);
  expect(text).toMatch(/URLs, paths, emails, quotes, and sensitive tokens stripped/i);
  expect(text).toMatch(/never/i);
  expect(text).toMatch(/URLs/i);
  expect(text).toMatch(/page text/i);
  expect(text).toMatch(/prices/i);
  expect(text).toMatch(/saved subscriptions/i);
  expect(text).toMatch(/payment/i);

  const acceptBtn = document.querySelector<HTMLButtonElement>('[data-action="accept-beta-consent"]')!;
  await vi.waitFor(() => expect(acceptBtn.disabled).toBe(false));
  expect(acceptBtn.textContent).toBe('Enable Beta Telemetry & Continue');

  acceptBtn.click();
  acceptBtn.click();
  expect(sendMessage.mock.calls.filter(([m]) => m.type === 'CLEARCHOICE_BETA_CONSENT_ACCEPT')).toEqual([
    [{ type: 'CLEARCHOICE_BETA_CONSENT_ACCEPT', version: 1 }],
  ]);
  expect(acceptBtn.disabled).toBe(true);

  resolveAccept({ ok: true, accepted: true, build: BETA_BUILD_ID });
  const ready = document.querySelector<HTMLElement>('[data-onboarding-ready]')!;
  await vi.waitFor(() => expect(ready.hidden).toBe(false));
  expect(document.querySelector<HTMLElement>('[data-onboarding-consent]')!.hidden).toBe(true);
  expect(ready.textContent).toContain('Ctrl+Shift+Y');
  expect(ready.textContent).toMatch(/pin ClearChoice/i);
  expect(document.activeElement).toBe(ready.querySelector('h2'));
});

it('shows already-enabled ready state when reopened after accepting', async () => {
  await mountOnboarding((message) => {
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_GET') return consentGet(true);
    throw new Error(`Unexpected RPC: ${message.type}`);
  });

  const ready = document.querySelector<HTMLElement>('[data-onboarding-ready]')!;
  await vi.waitFor(() => expect(ready.hidden).toBe(false));
  expect(document.querySelector<HTMLElement>('[data-onboarding-consent]')!.hidden).toBe(true);
  expect(ready.textContent).toContain('Ctrl+Shift+Y');
});

it('shows disabled-telemetry ready state when telemetry is disabled in build', async () => {
  await mountOnboarding((message) => {
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_GET') return consentGet(false, false);
    throw new Error(`Unexpected RPC: ${message.type}`);
  });

  const ready = document.querySelector<HTMLElement>('[data-onboarding-ready]')!;
  await vi.waitFor(() => expect(ready.hidden).toBe(false));
  expect(ready.textContent).toMatch(/disabled/i);
  expect(ready.textContent).toContain('Ctrl+Shift+Y');
});

it.each([
  ['refusal', () => ({ ok: false, error: 'request-failed' })],
  ['wrong build', () => ({ ok: true, accepted: true, build: '1.1.1-beta.4' })],
  ['thrown error', () => { throw new Error('worker offline'); }],
] as const)('fails closed and stays retryable after accept %s', async (_label, response) => {
  let attempt = 0;
  await mountOnboarding((message) => {
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_GET') return consentGet(false);
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_ACCEPT') {
      attempt++;
      if (attempt === 1) return response();
      return { ok: true, accepted: true, build: BETA_BUILD_ID };
    }
    throw new Error(`Unexpected RPC: ${message.type}`);
  });

  const acceptBtn = document.querySelector<HTMLButtonElement>('[data-action="accept-beta-consent"]')!;
  await vi.waitFor(() => expect(acceptBtn.disabled).toBe(false));
  acceptBtn.click();

  const errorEl = document.querySelector<HTMLElement>('[data-onboarding-error]')!;
  await vi.waitFor(() => expect(errorEl.hidden).toBe(false));
  expect(errorEl.getAttribute('role')).toBe('alert');
  expect(document.querySelector<HTMLElement>('[data-onboarding-ready]')!.hidden).toBe(true);
  expect(acceptBtn.disabled).toBe(false);

  acceptBtn.click();
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('[data-onboarding-ready]')!.hidden).toBe(false));
  expect(errorEl.hidden).toBe(true);
});

it('fails closed with an accessible error on initial GET failure while keeping accept retryable', async () => {
  await mountOnboarding((message) => {
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_GET') throw new Error('worker asleep');
    if (message.type === 'CLEARCHOICE_BETA_CONSENT_ACCEPT') {
      return { ok: true, accepted: true, build: BETA_BUILD_ID };
    }
    throw new Error(`Unexpected RPC: ${message.type}`);
  });

  const errorEl = document.querySelector<HTMLElement>('[data-onboarding-error]')!;
  const acceptBtn = document.querySelector<HTMLButtonElement>('[data-action="accept-beta-consent"]')!;
  await vi.waitFor(() => expect(errorEl.hidden).toBe(false));
  expect(document.querySelector<HTMLElement>('[data-onboarding-ready]')!.hidden).toBe(true);
  expect(acceptBtn.disabled).toBe(false);

  acceptBtn.click();
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('[data-onboarding-ready]')!.hidden).toBe(false));
});
