import { expect, it } from 'vitest';
import { isCanonicalWebOrigin } from './web-origin';
import { isCanonicalWebOrigin as consentOrigin, createDefaultConsentPolicy, isLegacyGrantState } from './consent-policy';
import { canonicalOrigin } from './models';
import { isGrantOrigin, isGrantState } from './storage';
import { isWorkerRequest } from './messages';

it.each([
  'http://ordinary.test', 'http://ordinary.test:8080', 'https://ordinary.test:8443',
  'http://localhost', 'http://127.0.0.1:8080', 'http://192.168.1.1',
  'http://[::1]:8080', 'https://[2001:db8::1]', 'https://xn--bcher-kva.example',
  'http://intranet',
])('shares canonical eligibility without establishing approval for %s', (origin) => {
  for (const predicate of [isCanonicalWebOrigin, consentOrigin, canonicalOrigin, isGrantOrigin]) expect(predicate(origin)).toBe(true);
  const legacy = { version: 1, sites: { [origin]: { enabled: false, generation: 1 } } };
  expect(isLegacyGrantState(legacy)).toBe(true);
  expect(isGrantState(legacy)).toBe(false);
  expect(isGrantState({ ...createDefaultConsentPolicy(), sites: { [origin]: { decision: 'legacy-blocked', generation: 1 } }, grants: { [origin]: { enabled: false, generation: 1 } } })).toBe(true);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin, tabId: 42 })).toBe(true);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin, tabId: 42, futureSites: 'approve' })).toBe(false);
});

it.each([
  null, undefined, {}, 'null', '', 'file:///checkout', 'chrome://settings',
  'about:blank', 'data:text/html,x', 'blob:http://ordinary.test/id',
  'http://ordinary.test/', 'http://ordinary.test/path', 'http://ordinary.test?x=1',
  'http://ordinary.test#x', 'http://u:p@ordinary.test', 'HTTP://ordinary.test',
  'http://Ordinary.test', ' http://ordinary.test', 'http://ordinary.test\n',
  'http://ordinary.test:80', 'https://ordinary.test:443', 'http://127.1',
  'http://[0:0:0:0:0:0:0:1]', 'https://bücher.example', 'https://*.test',
])('rejects malformed source identity unchanged at all authority seams: %s', (origin) => {
  for (const predicate of [isCanonicalWebOrigin, consentOrigin, canonicalOrigin, isGrantOrigin]) expect(predicate(origin)).toBe(false);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin, tabId: 42 })).toBe(false);
  if (typeof origin === 'string') {
    expect(isLegacyGrantState({ version: 1, sites: { [origin]: { enabled: true, generation: 1 } } })).toBe(false);
    expect(isGrantState({ ...createDefaultConsentPolicy(), sites: { [origin]: { decision: 'allow', generation: 1 } }, grants: { [origin]: { enabled: true, generation: 1 } } })).toBe(false);
  }
});
