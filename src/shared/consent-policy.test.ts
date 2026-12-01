import { expect, it, vi } from 'vitest';

import { consentDecision, createDefaultConsentPolicy, isCanonicalWebOrigin, isConsentPolicy, prepareLegacyConsentMigration } from './consent-policy';
import type { ConsentPolicy } from './consent-policy';

it('prepares completed enabled grants as allow and disabled or provisional grants as legacy-blocked without mutation', () => {
  const sites = Object.freeze({
    'https://allow.test': Object.freeze({ enabled: true, generation: 4 }),
    'https://disabled.test': Object.freeze({ enabled: false, generation: 8 }),
    'https://provisional.test': Object.freeze({ enabled: true, generation: 12, provisional: true }),
  });
  const legacy = Object.freeze({ version: 1, sites });
  const snapshot = JSON.stringify(legacy);
  const result = prepareLegacyConsentMigration(legacy);
  expect(result).toEqual({ version: 2, global: 'on', futureSites: 'ask', generation: 1, sites: {
    'https://allow.test': { decision: 'allow', generation: 4 },
    'https://disabled.test': { decision: 'legacy-blocked', generation: 8 },
    'https://provisional.test': { decision: 'legacy-blocked', generation: 12 },
  }, grants: { 'https://allow.test': { enabled: true, generation: 4 }, 'https://disabled.test': { enabled: false, generation: 8 }, 'https://provisional.test': { enabled: false, generation: 12 } } });
  expect(isConsentPolicy(result)).toBe(true);
  expect(consentDecision(result, 'https://new.test')).toBe('ask');
  expect(JSON.stringify(legacy)).toBe(snapshot);
  expect(result.sites).not.toBe(sites);
  result.sites['https://allow.test'].generation = 99;
  expect(sites['https://allow.test'].generation).toBe(4);
});

it('purely prepares explicit HTTP legacy grants without mutating or migrating storage', () => {
  const legacy = Object.freeze({ version: 1, sites: Object.freeze({
    'http://ordinary.test:8080': Object.freeze({ enabled: true, generation: 3 }),
    'http://localhost:8080': Object.freeze({ enabled: false, generation: 4 }),
    'http://[::1]:8080': Object.freeze({ enabled: true, generation: 5, provisional: true }),
  }) });
  const before = JSON.stringify(legacy);
  expect(prepareLegacyConsentMigration(legacy).sites).toEqual({
    'http://ordinary.test:8080': { decision: 'allow', generation: 3 },
    'http://localhost:8080': { decision: 'legacy-blocked', generation: 4 },
    'http://[::1]:8080': { decision: 'legacy-blocked', generation: 5 },
  });
  expect(JSON.stringify(legacy)).toBe(before);
});

it('keeps migration preparation globally disabled without a completed allow', () => {
  for (const sites of [{}, { 'https://a.test': { enabled: false, generation: 1 } },
    { 'https://a.test': { enabled: true, generation: 2, provisional: true } },
  ]) expect(prepareLegacyConsentMigration({ version: 1, sites }).global).toBe('unset');
});

it('rejects corrupt and unknown legacy inputs rather than normalizing or rewriting them', () => {
  for (const invalid of [null, [], {}, { version: 2, sites: {} }, { version: 1, sites: {}, extra: true },
    { version: 1, sites: { 'file:///checkout': { enabled: true, generation: 1 } } },
    { version: 1, sites: { 'https://a.test/': { enabled: true, generation: 1 } } },
    { version: 1, sites: { 'https://a.test': { enabled: true, generation: 0 } } },
    { version: 1, sites: { 'https://a.test': { enabled: true, generation: 1, provisional: false } } },
    { version: 1, sites: { 'https://a.test': { enabled: false, generation: 1, provisional: true } } },
  ]) {
    const snapshot = JSON.stringify(invalid);
    expect(() => prepareLegacyConsentMigration(invalid)).toThrow('Invalid legacy grant state');
    expect(JSON.stringify(invalid)).toBe(snapshot);
  }
});

it('imports and prepares migration without accessing Chrome runtime or storage', async () => {
  const access = vi.fn(() => { throw new Error('Unexpected Chrome access'); });
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  Object.defineProperty(globalThis, 'chrome', { configurable: true, get: access });
  try {
    vi.resetModules();
    const module = await import('./consent-policy');
    expect(module.prepareLegacyConsentMigration({ version: 1, sites: {} })).toEqual(module.createDefaultConsentPolicy());
    expect(access).not.toHaveBeenCalled();
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'chrome', descriptor);
    else Reflect.deleteProperty(globalThis, 'chrome');
  }
});

it('applies global-off, exact-site decisions, then explicit future-site approval in order', () => {
  const policy = createDefaultConsentPolicy();
  policy.sites = {
    'https://allow.test': { decision: 'allow', generation: 1 },
    'https://exclude.test': { decision: 'exclude', generation: 2 },
    'https://blocked.test': { decision: 'legacy-blocked', generation: 3 },
  };
  policy.global = 'off';
  for (const origin of [...Object.keys(policy.sites), 'http://localhost']) {
    expect(consentDecision(policy, origin)).toBe('off');
  }
  policy.global = 'on';
  expect(consentDecision(policy, 'https://allow.test')).toBe('allow');
  for (const origin of ['https://allow.test:8443', 'https://sub.allow.test', 'http://allow.test', 'https://new.test']) {
    expect(consentDecision(policy, origin)).toBe('ask');
  }
  policy.futureSites = 'approve';
  expect(consentDecision(policy, 'https://new.test')).toBe('allow');
  expect(consentDecision(policy, 'https://exclude.test')).toBe('exclude');
  expect(consentDecision(policy, 'https://blocked.test')).toBe('legacy-blocked');
  policy.global = 'off';
  expect(consentDecision(policy, 'https://exclude.test')).toBe('off');
});

it('throws explicit validation errors even when disabled rather than allowing invalid state or origins', () => {
  for (const invalid of [null, {}, { ...createDefaultConsentPolicy(), version: 99 },
    { ...createDefaultConsentPolicy(), sites: { 'https://a.test': { decision: 'allow', generation: 0 } } },
  ]) expect(() => consentDecision(invalid as ConsentPolicy, 'https://a.test')).toThrow('Invalid consent policy');
  for (const origin of ['https://a.test/', '__proto__', 'constructor', 'https://a.test:443', null]) {
    expect(() => consentDecision(createDefaultConsentPolicy(), origin as string)).toThrow('Invalid web origin');
  }
});

it('never treats inherited site entries as approval', () => {
  const policy = createDefaultConsentPolicy();
  policy.global = 'on';
  policy.sites = Object.create({ 'https://inherited.test': { decision: 'allow', generation: 1 } });
  expect(consentDecision(policy, 'https://inherited.test')).toBe('ask');
  policy.sites['https://inherited.test'] = { decision: 'exclude', generation: 1 };
  policy.futureSites = 'approve';
  expect(consentDecision(policy, 'https://inherited.test')).toBe('exclude');
});

it.each([
  'https://example.com', 'http://example.com:8080', 'https://127.0.0.1',
  'http://[::1]:8080', 'https://localhost', 'https://xn--bcher-kva.example',
])('accepts canonical origin identity %s without implying permission', (origin) => {
  expect(isCanonicalWebOrigin(origin)).toBe(true);
});

it.each([
  null, undefined, 42, {}, [], new String('https://example.com'), '',
  'https://example.com/', 'https://example.com/path', 'https://u:p@example.com',
  'https://example.com?q=x', 'https://example.com#x', ' https://example.com',
  'https://example.com\n', 'HTTPS://EXAMPLE.COM', 'https://example.com:443',
  'http://example.com:80', 'https://bücher.example', 'http://127.1',
  'http://[0:0:0:0:0:0:0:1]', 'null', 'file:///test', 'data:text/plain,x',
  'blob:https://example.com/id', 'chrome://settings', 'about:blank',
  `https://${'a'.repeat(248)}`,
])('rejects invalid or noncanonical origin %s without normalizing', (origin) => {
  expect(isCanonicalWebOrigin(origin)).toBe(false);
});

it('creates fresh disabled v2 defaults with no implicit approvals', () => {
  const first = createDefaultConsentPolicy();
  const second = createDefaultConsentPolicy();
  expect(first).toEqual({ version: 2, global: 'unset', futureSites: 'ask', generation: 1, sites: {}, grants: {} });
  expect(first).not.toBe(second);
  expect(first.sites).not.toBe(second.sites);
  expect(isConsentPolicy(first)).toBe(true);
});

it('validates strict own-key policy and site-entry shapes', () => {
  const base = { version: 2, global: 'on', futureSites: 'ask', generation: 1, sites: {}, grants: {} };
  for (const decision of ['allow', 'exclude', 'legacy-blocked']) {
    expect(isConsentPolicy({ ...base, sites: { 'http://localhost:8080': { decision, generation: 2 } } })).toBe(true);
  }
  for (const invalid of [
    null, [], {}, { ...base, version: 1 }, { ...base, version: 3 }, { ...base, extra: true },
    { ...base, enabled: 1 }, { ...base, futureSites: 'all' }, { ...base, sites: null },
    { ...base, sites: [] }, Object.assign(Object.create({ version: 2 }), { enabled: true, futureSites: 'ask', generation: 1, sites: {} }),
    { ...base, [Symbol('extra')]: true },
  ]) expect(isConsentPolicy(invalid)).toBe(false);
  for (const generation of [0, -1, 1.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1', undefined]) {
    expect(isConsentPolicy({ ...base, generation })).toBe(false);
    expect(isConsentPolicy({ ...base, sites: { 'https://a.test': { decision: 'allow', generation } } })).toBe(false);
  }
  for (const entry of [null, [], {}, { decision: 'approve', generation: 1 },
    { decision: 'allow', generation: 1, extra: true },
    Object.assign(Object.create({ decision: 'allow' }), { generation: 1 }),
    { decision: 'allow', generation: 1, [Symbol('extra')]: true },
  ]) expect(isConsentPolicy({ ...base, sites: { 'https://a.test': entry } })).toBe(false);
  for (const origin of ['https://a.test/', '__proto__', 'constructor', 'file:///test']) {
    expect(isConsentPolicy({ ...base, sites: { [origin]: { decision: 'allow', generation: 1 } } })).toBe(false);
  }
  const sites = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`https://s${i}.test`, { decision: 'allow', generation: 1 }]));
  expect(isConsentPolicy({ ...base, generation: Number.MAX_SAFE_INTEGER, sites })).toBe(true);
  expect(isConsentPolicy({ ...base, sites: { ...sites, 'https://overflow.test': { decision: 'allow', generation: 1 } } })).toBe(false);
  expect(isConsentPolicy({ ...base, sites: { [Symbol('site')]: { decision: 'allow', generation: 1 } } })).toBe(false);
});

it('recognizes supported canonical HTTP origins without HTTPS-only permission restrictions', () => {
  expect(isCanonicalWebOrigin('http://localhost:8080')).toBe(true);
});
