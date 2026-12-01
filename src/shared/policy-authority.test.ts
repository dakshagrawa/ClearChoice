import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultConsentPolicy, consentDecision } from './consent-policy';
import { loadGrantState, migrateGrantState } from './storage';
afterEach(() => vi.unstubAllGlobals());
function fixture(grantState?: unknown) {
  const data: Record<string, unknown> = { version: 1, subscriptions: [], reviewHistory: [], receipts: [], dismissed: true, ...(grantState === undefined ? {} : { grantState }) };
  const set = vi.fn(async (value: Record<string, unknown>) => { Object.assign(data, structuredClone(value)); });
  vi.stubGlobal('chrome', { storage: { local: { get: async () => structuredClone(data), set } } });
  return { data, set };
}
it('migrates one authority envelope while preserving every nonauthority byte', async () => {
  const f = fixture({ version: 1, sites: { 'https://a.test': { enabled: true, generation: 3 }, 'https://b.test': { enabled: false, generation: 2 }, 'https://c.test': { enabled: true, generation: 4, provisional: true } } });
  f.data.subscriptions = [{ id: 'saved-subscription', merchant: 'Saved merchant', amount: '10.00', currency: 'USD', cadence: 'monthly', createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z' }];
  f.data.reviewHistory = [{ id: 'retained-finding', origin: 'https://a.test', kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Monthly plan $10.00', opaqueFingerprint: 'a'.repeat(64), ordinal: 1, firstSeen: '2026-10-01T00:00:00.000Z', latestSeen: '2026-10-01T00:00:00.000Z', status: 'reviewed' }];
  f.data.receipts = [{ requestId: 'retained-receipt', digest: 'a'.repeat(64), outcome: { ids: [`f_${'b'.repeat(64)}`] } }];
  const retained = structuredClone(f.data);
  delete retained.grantState;
  const migrated = await migrateGrantState();
  expect(migrated).toMatchObject({ version: 2, global: 'on', futureSites: 'ask', generation: 1, sites: { 'https://a.test': { decision: 'allow', generation: 3 }, 'https://b.test': { decision: 'legacy-blocked', generation: 2 }, 'https://c.test': { decision: 'legacy-blocked', generation: 4 } }, grants: { 'https://a.test': { enabled: true, generation: 3 }, 'https://b.test': { enabled: false, generation: 2 }, 'https://c.test': { enabled: false, generation: 4 } } });
  expect(f.data).toEqual({ ...retained, grantState: migrated });
  expect(f.set).toHaveBeenCalledExactlyOnceWith({ grantState: migrated });
  expect(await loadGrantState()).toEqual(migrated);
  await migrateGrantState(); expect(f.set).toHaveBeenCalledTimes(1);
});
it('fresh unset is not explicit off and future preference alone never grants consent', async () => {
  fixture(); const state = await migrateGrantState();
  expect(state).toEqual(createDefaultConsentPolicy());
  expect(state.global).toBe('unset');
  state.futureSites = 'approve'; expect(consentDecision(state, 'https://new.test')).toBe('ask');
});
it.each([null, { version: 99, sites: {} }, { version: 2, sites: {} }, { version: 1, sites: {}, extra: true }])('never overwrites malformed/unknown authority %j', async (value) => {
  const f = fixture(value); const before = structuredClone(f.data);
  await expect(migrateGrantState()).rejects.toThrow('Corrupt grant state');
  expect(f.data).toEqual(before); expect(f.set).not.toHaveBeenCalled();
});
it('requires matching validated readback before migration readiness', async () => {
  const f = fixture(); f.set.mockImplementationOnce(async () => undefined);
  await expect(migrateGrantState()).rejects.toThrow();
});
