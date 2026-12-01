import { expect, it } from 'vitest';
import { createDefaultConsentPolicy } from './consent-policy';
import { isPolicyRequest, isPolicyResponse, isWorkerRequest } from './messages';
it('accepts only explicit separate exact-schema trusted policy DTOs', () => {
  for (const request of [{ type: 'CLEARCHOICE_POLICY_GET', version: 1 },
    { type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'on' }, { type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'off' },
    { type: 'CLEARCHOICE_POLICY_SET', version: 1, futureSites: 'ask' }, { type: 'CLEARCHOICE_POLICY_SET', version: 1, futureSites: 'approve' }]) {
    expect(isPolicyRequest(request)).toBe(true); expect(isWorkerRequest(request)).toBe(true);
    expect(isPolicyRequest({ ...request, enabled: true })).toBe(false);
    expect(isPolicyRequest({ ...request, version: 2 })).toBe(false);
  }
  for (const invalid of [null, [], { type: 'CLEARCHOICE_POLICY_SET', version: 1 },
    { type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'unset' },
    { type: 'CLEARCHOICE_POLICY_SET', version: 1, global: 'on', futureSites: 'approve' },
    { type: 'CLEARCHOICE_POLICY_SET', version: 1, futureSites: true }]) expect(isPolicyRequest(invalid)).toBe(false);
});
it('validates the sole envelope response and explicit unconfirmed durability error', () => {
  const response = { type: 'CLEARCHOICE_POLICY_GET', version: 1, policy: createDefaultConsentPolicy() };
  expect(isPolicyResponse(response)).toBe(true);
  expect(isPolicyResponse({ ...response, extra: true })).toBe(false);
  expect(isPolicyResponse({ ...response, policy: { ...response.policy, enabled: false } })).toBe(false);
  expect(isPolicyResponse({ ok: false, error: 'revocation-unsafe' })).toBe(true);
  expect(isPolicyResponse({ ok: false, error: 'request-failed' })).toBe(true);
  expect(isPolicyResponse({ ok: false, error: 'revocation-unsafe', durable: true })).toBe(false);
});
