import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  BETA_BUILD_ID,
  BETA_TELEMETRY_URL,
} from '../shared/beta-telemetry-config';
import {
  BETA_TELEMETRY_STORAGE_KEY,
  type BetaTelemetryConsent,
} from '../shared/beta-telemetry';
import {
  isSafeTelemetryPayload,
  sanitizeErrorMessage,
  sendBetaTelemetry,
  type TelemetryEventType,
  type TelemetryPayload,
} from './telemetry';

const validUuid = '123e4567-e89b-42d3-a456-426614174000';
const validInstant = '2026-12-30T05:00:00.000Z';

function acceptedConsent(overrides: Partial<BetaTelemetryConsent> = {}): BetaTelemetryConsent {
  return {
    version: 1,
    build: BETA_BUILD_ID,
    accepted: true,
    acceptedAt: validInstant,
    installId: validUuid,
    ...overrides,
  };
}

function installStorage(initial: Record<string, unknown> = {}) {
  const data = structuredClone(initial);
  const get = vi.fn(async (key: string | string[] | null) => {
    if (key === null) return structuredClone(data);
    if (Array.isArray(key)) {
      const out: Record<string, unknown> = {};
      for (const k of key) {
        if (Object.hasOwn(data, k)) out[k] = structuredClone(data[k]);
      }
      return out;
    }
    return Object.hasOwn(data, key) ? { [key]: structuredClone(data[key]) } : {};
  });
  vi.stubGlobal('chrome', { storage: { local: { get } } });
  return { data, get };
}

function basePayload(overrides: Partial<TelemetryPayload> = {}): TelemetryPayload {
  return {
    version: 1,
    build: BETA_BUILD_ID,
    installId: validUuid,
    eventType: 'manual_scan',
    timestamp: validInstant,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('sanitizeErrorMessage strips URLs, schemes, paths, emails, quotes, PAN, SSN, tokens, and control/bidi chars', () => {
  const cases: Array<[unknown, RegExp[]]> = [
    [new Error('Failed to fetch https://secret.example/checkout?token=abc123'), [/https?:\/\//i, /secret\.example/i, /abc123/]],
    [new Error('Cannot read file:///Users/alice/receipt.html'), [/file:/i, /alice/i, /receipt\.html/i]],
    [new Error('Blocked file:private.html and www.merchant.test/pay'), [/file:/i, /www\./i, /merchant\.test/i]],
    [new Error('Bad link mailto:alice@example.com or data:text/html,hi or javascript:alert(1)'), [/mailto:/i, /data:/i, /javascript:/i, /alice@example\.com/i, /,hi/i]],
    [new Error('Payload data:text/html,secret rejected'), [/data:/i, /secret/i]],
    [new Error('Fetch https://example.test/p;sid=abc failed'), [/https?:\/\//i, /example\.test/i, /sid=abc/i]],
    [new Error('Read failed at /home/alice/private/doc.html'), [/\/home\/alice/i, /doc\.html/i]],
    [new Error('Read failed at /Users/alice/a,b.html'), [/Users/i, /alice/i, /b\.html/i]],
    [new Error('Read failed at users/alice/doc.html'), [/users/i, /alice/i, /doc\.html/i]],
    [new Error('Read failed at C:\\Users\\alice\\doc.html'), [/Users/i, /doc\.html/i, /\\/]],
    [new Error('Read failed at C:\\Users\\alice\\a,b;c.html'), [/Users/i, /alice/i, /b;c\.html/i, /\\/]],
    [new Error('Contact alice@example.com immediately'), [/alice@example\.com/i, /@/]],
    [new Error('Unexpected value "super secret" or \'other\' or \u201cquoted\u201d'), [/super secret/i, /other/i, /["'`\u2018\u2019\u201c\u201d]/]],
    [new Error("Can't read 'secret_file.html'"), [/secret_file\.html/i, /'/]],
    [new Error("It's 'bob's file'"), [/bob/i, /file/i, /'/]],
    [new Error('Can\u2019t read \u2018secret_curly.html\u2019'), [/secret_curly\.html/i, /\u2018|\u2019/]],
    [new Error('Card 4111-1111-1111-1111 declined'), [/4111/, /1111/]],
    [new Error('Card 4111111111111111 declined'), [/4111/]],
    [new Error('SSN 123-45-6789 invalid'), [/123-45-6789/]],
    [new Error('Bearer sk_live_1234567890abcdef failed'), [/sk_live_/]],
    [new Error('UUID 123e4567-e89b-42d3-a456-426614174000 leaked'), [/123e4567/]],
    [new Error('password: mySecretPassword123'), [/mySecretPassword123/i]],
    [new Error('Line1\x00\nLine2\u202eHidden'), [/[\n\r\t]/, /\u202e/]],
    [new Error('a'.repeat(250)), [/.{121,}/]],
  ];

  for (const [input, forbiddenPatterns] of cases) {
    const clean = sanitizeErrorMessage(input);
    expect(clean.length).toBeGreaterThanOrEqual(1);
    expect(clean.length).toBeLessThanOrEqual(120);
    for (const pattern of forbiddenPatterns) {
      expect(clean).not.toMatch(pattern);
    }
    expect(isSafeTelemetryPayload(basePayload({ eventType: 'worker_error', errorCode: 'handle_error', errorSummary: clean }))).toBe(true);
  }

  expect(sanitizeErrorMessage('HTTP/1.1 read/write failed')).toBe('HTTP/1.1 read/write failed');
  expect(sanitizeErrorMessage(new Error('   '))).toBe('Error details withheld');
  expect(sanitizeErrorMessage(null)).toBe('Error details withheld');
  expect(sanitizeErrorMessage({ secret: 'value' })).toBe('Error details withheld');
  expect(sanitizeErrorMessage('x'.repeat(200))).toBe('[redacted]');
});

it('isSafeTelemetryPayload accepts valid minimal and full payloads for all 8 event types', () => {
  const events: TelemetryEventType[] = [
    'install_consent_accepted',
    'manual_scan',
    'auto_scan',
    'file_scan',
    'site_enabled',
    'site_denied',
    'worker_error',
    'feedback_opened',
  ];
  for (const eventType of events) {
    expect(isSafeTelemetryPayload(basePayload({ eventType }))).toBe(true);
  }
  expect(isSafeTelemetryPayload(basePayload({
    eventType: 'worker_error',
    findingCount: 0,
    errorCode: 'handle_error.1-a',
    errorSummary: 'Unexpected storage failure',
    osFamily: 'Linux',
    chromeMajor: 135,
  }))).toBe(true);
  expect(isSafeTelemetryPayload(basePayload({ findingCount: 100, chromeMajor: 80 }))).toBe(true);
  expect(isSafeTelemetryPayload(basePayload({ findingCount: 0, chromeMajor: 300 }))).toBe(true);
});

it.each([
  null,
  undefined,
  'payload',
  [],
  new Date(),
  basePayload({ version: 2 as 1 }),
  basePayload({ build: '' }),
  basePayload({ build: '1.1.1 beta.5' }),
  basePayload({ installId: 'not-a-uuid' }),
  basePayload({ eventType: 'unknown_event' as TelemetryEventType }),
  basePayload({ timestamp: '2026-12-30T05:00:00Z' }),
  basePayload({ timestamp: '2026-02-30T05:00:00.000Z' }),
  { ...basePayload(), extra: true },
  { ...basePayload(), findingCount: null },
  { ...basePayload(), findingCount: undefined },
  { ...basePayload(), findingCount: -1 },
  { ...basePayload(), findingCount: 101 },
  { ...basePayload(), findingCount: 1.5 },
  { ...basePayload(), errorCode: 'bad code!' },
  { ...basePayload(), errorSummary: '' },
  { ...basePayload(), errorSummary: 'a'.repeat(121) },
  { ...basePayload(), errorSummary: 'Failed at https://example.com' },
  { ...basePayload(), errorSummary: 'Read file:doc.html' },
  { ...basePayload(), errorSummary: 'Visit www.example.com' },
  { ...basePayload(), errorSummary: 'Contact alice@example.com' },
  { ...basePayload(), errorSummary: 'Path /Users/alice/doc.html' },
  { ...basePayload(), errorSummary: 'Path users/alice/doc.html' },
  { ...basePayload(), errorSummary: 'Path C:\\Users\\alice\\doc.html' },
  { ...basePayload(), errorSummary: 'Quoted "text"' },
  { ...basePayload(), errorSummary: 'PAN 4111-1111-1111-1111' },
  { ...basePayload(), errorSummary: 'SSN 123-45-6789' },
  { ...basePayload(), errorSummary: 'Bad\u202ebidi' },
  { ...basePayload(), errorSummary: 'Bad\nnewline' },
  { ...basePayload(), errorSummary: 'Token sk_live_1234567890abcdef' },
  { ...basePayload(), errorSummary: 'password: hunter2' },
  { ...basePayload(), osFamily: 'Linux/Ubuntu' },
  { ...basePayload(), chromeMajor: 79 },
  { ...basePayload(), chromeMajor: 301 },
  { ...basePayload(), chromeMajor: 120.5 },
])('isSafeTelemetryPayload rejects unsafe payload (%j)', (candidate) => {
  expect(isSafeTelemetryPayload(candidate)).toBe(false);
});

it('makes zero fetch calls when consent is missing, declined, wrong build, or corrupt', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);

  const states: Array<Record<string, unknown>> = [
    {},
    { [BETA_TELEMETRY_STORAGE_KEY]: acceptedConsent({ accepted: false, acceptedAt: undefined }) },
    { [BETA_TELEMETRY_STORAGE_KEY]: acceptedConsent({ build: '1.1.1-beta.4' }) },
    { [BETA_TELEMETRY_STORAGE_KEY]: { version: 1, build: BETA_BUILD_ID, accepted: true, installId: 'bad' } },
  ];

  for (const state of states) {
    installStorage(state);
    await expect(sendBetaTelemetry('manual_scan', { findingCount: 2 })).resolves.toBe(false);
  }
  expect(fetchMock).not.toHaveBeenCalled();
});

it('makes zero fetch calls when BETA_TELEMETRY_ENABLED is false', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  installStorage({ [BETA_TELEMETRY_STORAGE_KEY]: acceptedConsent() });
  vi.doMock('../shared/beta-telemetry-config', () => ({
    BETA_TELEMETRY_ENABLED: false,
    BETA_BUILD_ID: '1.1.1-beta.5',
    BETA_SERVICE_ORIGIN: 'https://clearchoice-beta-service.daksh07.workers.dev',
    BETA_TELEMETRY_URL: 'https://clearchoice-beta-service.daksh07.workers.dev/api/telemetry',
    BETA_FEEDBACK_URL: 'https://clearchoice-beta-service.daksh07.workers.dev/feedback',
  }));
  const mod = await import('./telemetry');
  await expect(mod.sendBetaTelemetry('manual_scan', { findingCount: 1 })).resolves.toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('sends strictly allowlisted JSON with credentials omit to BETA_TELEMETRY_URL after consent', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(validInstant));
  installStorage({ [BETA_TELEMETRY_STORAGE_KEY]: acceptedConsent() });
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.7049.42 Safari/537.36',
  });
  const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 202 }));
  vi.stubGlobal('fetch', fetchMock);

  const ok = await sendBetaTelemetry('manual_scan', { findingCount: 3 });
  expect(ok).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe(BETA_TELEMETRY_URL);
  expect(url).toBe('https://clearchoice-beta-service.daksh07.workers.dev/api/telemetry');
  expect(init.method).toBe('POST');
  expect(init.credentials).toBe('omit');
  expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
  expect(init.signal).toBeInstanceOf(AbortSignal);
  const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
  expect(sent).toEqual({
    version: 1,
    build: BETA_BUILD_ID,
    installId: validUuid,
    eventType: 'manual_scan',
    timestamp: validInstant,
    findingCount: 3,
    osFamily: 'Linux',
    chromeMajor: 135,
  });
  expect(isSafeTelemetryPayload(sent)).toBe(true);
});

it('sanitizes error details and refuses invalid errorCode before sending', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(validInstant));
  installStorage({ [BETA_TELEMETRY_STORAGE_KEY]: acceptedConsent() });
  vi.stubGlobal('navigator', { userAgent: '' });
  const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 202 }));
  vi.stubGlobal('fetch', fetchMock);

  await expect(sendBetaTelemetry('worker_error', { errorCode: 'bad code!' })).resolves.toBe(false);
  await expect(sendBetaTelemetry('manual_scan', { findingCount: 101 })).resolves.toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();

  const ok = await sendBetaTelemetry('worker_error', {
    errorCode: 'handle_error',
    error: new Error('Fetch https://private.test/a failed for alice@example.com card 4111-1111-1111-1111'),
  });
  expect(ok).toBe(true);
  const sent = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as Record<string, unknown>;
  expect(Object.keys(sent).sort()).toEqual(['build', 'errorCode', 'errorSummary', 'eventType', 'installId', 'timestamp', 'version']);
  expect(String(sent.errorSummary)).not.toMatch(/private\.test|alice@example\.com|4111/);
  expect(isSafeTelemetryPayload(sent)).toBe(true);
});

it('returns false silently on HTTP 500, network rejection, and 5s AbortController timeout', async () => {
  installStorage({ [BETA_TELEMETRY_STORAGE_KEY]: acceptedConsent() });

  vi.stubGlobal('fetch', vi.fn(async () => new Response('error', { status: 500 })));
  await expect(sendBetaTelemetry('manual_scan', { findingCount: 0 })).resolves.toBe(false);

  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
  await expect(sendBetaTelemetry('manual_scan', { findingCount: 0 })).resolves.toBe(false);

  vi.useFakeTimers();
  let aborted = false;
  vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => {
      aborted = true;
      reject(new DOMException('Aborted', 'AbortError'));
    });
  })));
  const pending = sendBetaTelemetry('manual_scan', { findingCount: 0 });
  await vi.advanceTimersByTimeAsync(4999);
  expect(aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(aborted).toBe(true);
  await expect(pending).resolves.toBe(false);
});
