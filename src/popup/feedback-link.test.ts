import { expect, it } from 'vitest';
import { BETA_FEEDBACK_URL } from '../shared/beta-telemetry-config';
import { buildFeedbackUrl, parseFeedbackClientInfo } from './feedback-link';

it('builds a feedback URL containing only allowlisted non-sensitive params', () => {
  const built = buildFeedbackUrl({
    version: '1.1.1-beta.5',
    os: 'Linux',
    chrome: '136',
    reviewCount: 4,
    savedCount: 2,
    globalPolicy: 'on',
  });
  const parsed = new URL(built);
  const expectedBase = new URL(BETA_FEEDBACK_URL);
  expect(parsed.origin).toBe(expectedBase.origin);
  expect(parsed.pathname).toBe(expectedBase.pathname);
  expect(Array.from(parsed.searchParams.keys()).sort()).toEqual([
    'chrome',
    'globalPolicy',
    'os',
    'reviewCount',
    'savedCount',
    'v',
  ]);
  expect(Object.fromEntries(parsed.searchParams.entries())).toEqual({
    v: '1.1.1-beta.5',
    os: 'Linux',
    chrome: '136',
    reviewCount: '4',
    savedCount: '2',
    globalPolicy: 'on',
  });
});

it('sanitizes untrusted strings, URLs, negative/NaN counts, and unknown policy values', () => {
  const built = buildFeedbackUrl({
    version: 'https://checkout.evil.test/secret?card=4111',
    os: 'Mozilla/5.0 https://evil.test',
    chrome: 'Chrome/136.0.0.0 Safari/537.36 https://evil.test',
    reviewCount: -5,
    savedCount: Number.NaN,
    globalPolicy: 'https://evil.test/origin',
  });
  expect(built).not.toContain('evil.test');
  expect(built).not.toContain('checkout');
  expect(built).not.toContain('Mozilla');
  const parsed = new URL(built);
  expect(Object.fromEntries(parsed.searchParams.entries())).toEqual({
    v: 'unknown',
    os: 'unknown',
    chrome: 'unknown',
    reviewCount: '0',
    savedCount: '0',
    globalPolicy: 'unknown',
  });
});

it('extracts coarse OS family and numeric Chrome major version without returning raw user agent', () => {
  expect(parseFeedbackClientInfo('Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/135.0.7049.52 Safari/537.36'))
    .toEqual({ os: 'ChromeOS', chrome: '135' });
  expect(parseFeedbackClientInfo('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/136.0.7103.92 Safari/537.36'))
    .toEqual({ os: 'Linux', chrome: '136' });
  expect(parseFeedbackClientInfo('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36'))
    .toEqual({ os: 'Windows', chrome: '134' });
  expect(parseFeedbackClientInfo('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/133.0.0.0 Safari/537.36'))
    .toEqual({ os: 'macOS', chrome: '133' });
  expect(parseFeedbackClientInfo('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/136.0.0.0 Mobile Safari/537.36'))
    .toEqual({ os: 'Android', chrome: '136' });
  expect(parseFeedbackClientInfo('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'))
    .toEqual({ os: 'iOS', chrome: 'unknown' });
  expect(parseFeedbackClientInfo('CustomBot/1.0 https://secret.test'))
    .toEqual({ os: 'unknown', chrome: 'unknown' });
});
