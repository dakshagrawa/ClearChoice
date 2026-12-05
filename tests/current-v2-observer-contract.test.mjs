// @vitest-environment node
import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';
import { runInNewContext } from 'node:vm';
import { expect, test } from 'vitest';
import { consentDecision, createDefaultConsentPolicy } from '../src/shared/consent-policy';
import { storageValidatorSource, observeSiteState, observeFinalState } from '../scripts/manual-qa-stages.mjs';

const schemaSource = await storageValidatorSource();
const vmEnv = { crypto: webcrypto, Intl, TextEncoder, URL };
const serialized = (fn) => runInNewContext(`(api, ...args) => (${fn.toString()})(api, ...args, ${schemaSource})`, vmEnv);
const observe = serialized(observeSiteState);
const final = serialized(observeFinalState);
const origin = 'https://checkout-a.test:123';
const pattern = `${origin}/*`;
const worker = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/worker.js';
const siteId = 'clearchoice-site-b93005a526dc3134fdd360798aad3e73fbb20a3d50c16ebe605a4d4947098925';

function fixture() {
  let state = { version: 1, subscriptions: [], reviewHistory: [], grantState: createDefaultConsentPolicy() };
  let permission = false;
  let scripts = [];
  const host = {};
  const api = {
    storage: { local: { get: async () => structuredClone(state) } },
    runtime: { id: new URL(worker).hostname, getURL: () => worker },
    permissions: { getAll: async () => ({ origins: permission ? [pattern] : [] }), contains: async () => permission },
    scripting: { getRegisteredContentScripts: async () => structuredClone(scripts) },
    tabs: { query: async () => [{ id: 7, url: `${origin}/checkout/clean` }] },
    action: { getBadgeText: async () => '' },
  };
  const set = (next, permitted, registration) => {
    state = { ...state, grantState: next };
    permission = permitted;
    scripts = registration ? [{ id: siteId, matches: [pattern], js: ['content.js'], allFrames: false, persistAcrossSessions: true, world: 'ISOLATED' }] : [];
  };
  const policy = (decision, enabled) => ({ ...createDefaultConsentPolicy(), global: 'on', generation: 6,
    sites: { [origin]: { decision, generation: 6 } }, grants: { [origin]: { enabled, generation: enabled ? 2 : 3 } } });
  return { api, host, set, policy };
}

test('control: valid v2 baseline reaches capability readback while malformed v2 fails at schema', async () => {
  const f = fixture();
  expect((await observe(f.api, 'baseline', origin, f.host)).passed).toBe(true);
  expect((await observe(f.api, 'quiet', origin, f.host)).passed).toBe(true);
  f.set({ ...f.policy('allow', true), extra: true }, true, true);
  await expect(observe(f.api, 'enabled', origin, f.host)).rejects.toThrow('readback storage schema invalid');
});

test('current completed consent and exact Chrome resources reach enabled observer', async () => {
  const f = fixture();
  await observe(f.api, 'baseline', origin, f.host);
  const enabled = f.policy('allow', true);
  expect(consentDecision(enabled, origin)).toBe('allow');
  f.set(enabled, true, true);
  expect((await observe(f.api, 'enabled', origin, f.host)).passed).toBe(true);
});

test('current explicit exclusion with incremented disabled grant reaches revoked observer', async () => {
  const f = fixture();
  await observe(f.api, 'baseline', origin, f.host);
  f.host.__qaRevokeGeneration = 2;
  f.host.__qaRevokeHistoryDigest = f.host.__qaHistoryDigest;
  const revoked = f.policy('exclude', false);
  expect(consentDecision(revoked, origin)).toBe('exclude');
  f.set(revoked, false, false);
  expect((await observe(f.api, 'revoked', origin, f.host)).passed).toBe(true);
});

test('current revoked policy reaches final data proof instead of failing worker-resource readback', async () => {
  const f = fixture();
  f.set(f.policy('exclude', false), false, false);
  // No retained synthetic records supplied: prove progression to the original downstream guard, not final acceptance.
  await expect(final(f.api, 'baseline', origin, worker, undefined)).rejects.toThrow('final baseline requires fresh retained source and one confirmed subscription');
});

test('Chrome capability cannot substitute for an explicit completed app grant', async () => {
  const f = fixture();
  await observe(f.api, 'baseline', origin, f.host);
  const allowed = f.policy('allow', true);
  for (const policy of [{ ...allowed, global: 'off' }, { ...allowed, global: 'unset' },
    f.policy('exclude', true), f.policy('legacy-blocked', true),
    { ...allowed, futureSites: 'approve', sites: {} }, { ...allowed, grants: {} },
    { ...allowed, grants: { [origin]: { ...allowed.grants[origin], provisional: true } } }]) {
    f.set(policy, true, true);
    expect((await observe(f.api, 'enabled', origin, f.host)).passed).toBe(false);
  }
  f.set(allowed, true, true);
  expect((await observe(f.api, 'enabled', origin, f.host)).passed).toBe(true);
});

test('Chrome Settings removal and explicit ClearChoice exclusion are not interchangeable', async () => {
  const f = fixture();
  await observe(f.api, 'baseline', origin, f.host);
  f.host.__qaRevokeGeneration = 2;
  f.host.__qaRevokeHistoryDigest = f.host.__qaHistoryDigest;
  f.set(f.policy('legacy-blocked', false), false, false);
  expect((await observe(f.api, 'revoked', origin, f.host)).passed).toBe(false);
  expect((await observe(f.api, 'settings-revoked', origin, f.host)).passed).toBe(true);
  f.set(f.policy('exclude', false), false, false);
  expect((await observe(f.api, 'settings-revoked', origin, f.host)).passed).toBe(false);
});
