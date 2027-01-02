import { expect } from 'playwright/test';
import { isConsentPolicy, type ConsentPolicy } from '../src/shared/consent-policy';

/** Read-only assertion: never migrates, seeds, or repairs application consent. */
export function authority(storage: { grantState?: unknown }): ConsentPolicy {
  expect(isConsentPolicy(storage.grantState)).toBe(true);
  return storage.grantState as ConsentPolicy;
}

export function emptyAuthority(): ConsentPolicy {
  return { version: 2, global: 'unset', futureSites: 'ask', generation: 1, sites: {}, grants: {} };
}

/** Expected state after a real popup Enable/Disable on a fresh isolated profile. */
export function siteAuthority(origin: string, enabled: boolean): ConsentPolicy {
  return { version: 2, global: 'on', futureSites: 'ask', generation: enabled ? 2 : 3,
    sites: { [origin]: { decision: enabled ? 'allow' : 'exclude', generation: enabled ? 2 : 3 } },
    grants: { [origin]: { enabled, generation: enabled ? 1 : 2 } } };
}
