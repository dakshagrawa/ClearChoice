import { describe, expect, it } from 'vitest';
import { authority, emptyAuthority, siteAuthority } from './consent-authority';

describe('read-only sole-v2 E2E authority assertions', () => {
  it('rejects missing, v1 and surplus-key authority without changing storage', () => {
    for (const storage of [{}, { grantState: { version: 1, sites: {} } },
      { grantState: { ...emptyAuthority(), surplus: true } }]) {
      const before = JSON.stringify(storage);
      expect(() => authority(storage)).toThrow();
      expect(JSON.stringify(storage)).toBe(before);
    }
  });
  it('keeps policy and completed activation separate with exact origin and port', () => {
    for (const enabled of [true, false]) {
      const origin = 'http://checkout-a.test:43123';
      const expected = siteAuthority(origin, enabled);
      expect(authority({ grantState: expected })).toBe(expected);
      expect(expected.sites).toEqual({ [origin]: { decision: enabled ? 'allow' : 'exclude', generation: enabled ? 2 : 3 } });
      expect(expected.grants).toEqual({ [origin]: { enabled, generation: enabled ? 1 : 2 } });
      expect(expected.grants['http://checkout-a.test']).toBeUndefined();
      expect(expected.grants[origin]).not.toHaveProperty('provisional');
    }
  });
  it('returns independent empty expectations, not reusable mutable authority', () => {
    const first = emptyAuthority();
    first.global = 'off';
    expect(authority({ grantState: emptyAuthority() }).global).toBe('unset');
  });
});
