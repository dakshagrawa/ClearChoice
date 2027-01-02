import { createHash, webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';

import { createDefaultConsentPolicy } from '../shared/consent-policy';
import { BETA_BUILD_ID } from '../shared/beta-telemetry-config';
import { loadGrantState, loadReviewStoreState, migrateGrantState } from '../shared/storage';
import { restore } from './restore-backup';

const validBetaTelemetry = {
  version: 1 as const,
  build: BETA_BUILD_ID,
  accepted: true,
  acceptedAt: '2026-12-29T00:00:00.000Z',
  installId: '123e4567-e89b-42d3-a456-426614174000',
};

const origin = 'https://checkout.example.test';
const timestamp = '2026-12-17T00:00:00.000Z';
const findingId = 'f_' + 'a'.repeat(64);
const policy = {
  version: 2, global: 'on', futureSites: 'ask', generation: 3,
  sites: { [origin]: { decision: 'exclude', generation: 3 } },
  grants: { [origin]: { enabled: false, generation: 2 } },
};
const snapshot = {
  version: 1, dismissed: true, retentionPolicy: 90, grantState: policy,
  subscriptions: [{
    id: 'subscription-1', merchant: 'Example Stream', amount: '8.00', currency: 'USD', cadence: 'monthly',
    createdAt: timestamp, updatedAt: timestamp, sourceFindingId: findingId,
  }],
  reviewHistory: [{
    id: findingId, origin, kind: 'recurring-charge', reason: 'price-cadence',
    screenedExcerpt: 'Example Stream charges $8 per month.', opaqueFingerprint: 'a'.repeat(64), ordinal: 1,
    firstSeen: timestamp, latestSeen: timestamp, status: 'needs-review',
  }],
  receipts: [{ requestId: 'request-1', digest: 'b'.repeat(64), outcome: { ids: [findingId] } }],
};
const bootstrap = { version: 1, subscriptions: [], reviewHistory: [], retentionPolicy: 30, grantState: createDefaultConsentPolicy() };

// Independently reproduce the export's sorted-key, array-order-preserving JSON.
function jsonWithSortedKeys(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (typeof entry !== 'object' || !entry || Array.isArray(entry)) return entry;
    return Object.fromEntries(Object.entries(entry).sort(([left], [right]) => left < right ? -1 : left === right ? 0 : 1));
  });
}

function backup(data: unknown): string {
  const sha256 = createHash('sha256').update(jsonWithSortedKeys(data)).digest('hex');
  return JSON.stringify({ format: 'clearchoice-backup-v1', sha256, data });
}

function installStorage(initial: Record<string, unknown>) {
  const data = structuredClone(initial);
  const get = vi.fn(async (key: string | null) => key === null ? structuredClone(data)
    : Object.hasOwn(data, key) ? { [key]: structuredClone(data[key]) } : {});
  const set = vi.fn(async (patch: Record<string, unknown>) => { Object.assign(data, structuredClone(patch)); });
  const clear = vi.fn();
  const remove = vi.fn();
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('chrome', { storage: { local: { get, set, clear, remove } } });
  return { data, get, set, clear, remove };
}

afterEach(() => vi.unstubAllGlobals());

it('restores a verified snapshot with one write, readable by the app decoders', async () => {
  const storage = installStorage(bootstrap);
  expect(await restore(backup(snapshot))).toEqual({ subscriptions: 1, reviewHistory: 1, receipts: 1 });
  expect(storage.data).toEqual(snapshot);
  expect(storage.set).toHaveBeenCalledExactlyOnceWith(snapshot);
  expect(storage.clear).not.toHaveBeenCalled();
  expect(storage.remove).not.toHaveBeenCalled();
  expect(await loadReviewStoreState()).toEqual({
    state: {
      version: 1, dismissed: true, subscriptions: snapshot.subscriptions,
      reviewHistory: snapshot.reviewHistory, retentionPolicy: 90,
    },
    receipts: snapshot.receipts,
  });
  expect(await loadGrantState()).toEqual(policy);
});

it('retains a destination-only default grant state when the backup has no grant key', async () => {
  const storage = installStorage(bootstrap);
  const data = { version: 1, subscriptions: snapshot.subscriptions, reviewHistory: [] };
  await restore(backup(data));
  expect(storage.data).toEqual({ ...bootstrap, ...data });
  expect(storage.set).toHaveBeenCalledExactlyOnceWith(data);
  expect(storage.remove).not.toHaveBeenCalled();
});

it('restores an accepted legacy grant envelope for the app to migrate on reload', async () => {
  const storage = installStorage({});
  const grantState = { version: 1, sites: { [origin]: { enabled: false, generation: 2 } } };
  await restore(backup({ ...snapshot, grantState }));
  expect(storage.data.grantState).toEqual(grantState);
  expect((await migrateGrantState()).sites[origin]).toMatchObject({ decision: 'legacy-blocked' });
});

it.each([
  [{ ...snapshot, retentionPolicy: '90' }, 'Corrupt local retention policy'],
  [{ ...snapshot, grantState: { version: 2 } }, 'Corrupt grant state'],
  [{ ...snapshot, reviewHistory: [{}] }, 'Corrupt local review history'],
  [{ ...snapshot, subscriptions: [{ ...snapshot.subscriptions[0], amount: 'invalid' }] }, 'Corrupt local subscriptions'],
  [{ ...snapshot, receipts: [{ ...snapshot.receipts[0], digest: 'invalid' }] }, 'Corrupt local receipts'],
  [{ ...snapshot, dismissed: 1 }, 'Corrupt local dismissed preference'],
  [{ version: 1 }, 'Incomplete local state'],
  [{ ...snapshot, unfamiliar: [] }, 'Unknown ClearChoice storage key'],
])('rejects a checksummed but invalid application snapshot (%j)', async (data, error) => {
  const storage = installStorage(bootstrap);
  await expect(restore(backup(data))).rejects.toThrow(error);
  expect(storage.set).not.toHaveBeenCalled();
  expect(storage.clear).not.toHaveBeenCalled();
  expect(storage.data).toEqual(bootstrap);
});

it('rejects truncated JSON, an empty snapshot and a tampered checksum before writing', async () => {
  const storage = installStorage(bootstrap);
  const valid = backup(snapshot);
  await expect(restore(valid.slice(0, -8))).rejects.toThrow(SyntaxError);
  await expect(restore(backup({}))).rejects.toThrow('Invalid or empty ClearChoice backup');
  await expect(restore(valid.replace('Example Stream', 'Another Stream'))).rejects.toThrow('checksum mismatch');
  expect(storage.set).not.toHaveBeenCalled();
  expect(storage.data).toEqual(bootstrap);
});

it.each([
  [{ ...bootstrap, subscriptions: snapshot.subscriptions }, 'Destination already contains'],
  [{ ...bootstrap, dismissed: true }, 'Destination already contains'],
  [{ ...bootstrap, retentionPolicy: 90 }, 'Destination already contains'],
  [{ ...bootstrap, grantState: policy }, 'Destination already contains'],
  [{ ...bootstrap, receipts: snapshot.receipts }, 'Destination already contains'],
  [{ ...bootstrap, destinationOnly: 'keep' }, 'Unknown ClearChoice storage key'],
])('refuses to overwrite a destination with existing data, settings or unknown keys (%j)', async (destination, error) => {
  const storage = installStorage(destination);
  await expect(restore(backup(snapshot))).rejects.toThrow(error);
  expect(storage.set).not.toHaveBeenCalled();
  expect(storage.clear).not.toHaveBeenCalled();
  expect(storage.remove).not.toHaveBeenCalled();
  expect(storage.data).toEqual(destination);
});

it('leaves the destination intact when storage rejects the only write', async () => {
  const storage = installStorage(bootstrap);
  storage.set.mockRejectedValue(new Error('Persistent storage write failure'));
  await expect(restore(backup(snapshot))).rejects.toThrow('Persistent storage write failure');
  expect(storage.set).toHaveBeenCalledTimes(1);
  expect(storage.clear).not.toHaveBeenCalled();
  expect(storage.remove).not.toHaveBeenCalled();
  expect(storage.data).toEqual(bootstrap);
});

it('does not acknowledge an unverified readback or attempt a destructive retry', async () => {
  const storage = installStorage(bootstrap);
  storage.set.mockResolvedValue(undefined);
  await expect(restore(backup(snapshot))).rejects.toThrow('readback could not be verified');
  expect(storage.set).toHaveBeenCalledTimes(1);
  expect(storage.clear).not.toHaveBeenCalled();
  expect(storage.remove).not.toHaveBeenCalled();
  expect(storage.data).toEqual(bootstrap);
});

it('restores a backup into a fresh beta.5 profile holding betaTelemetry and preserves betaTelemetry', async () => {
  const destination = { ...bootstrap, betaTelemetry: validBetaTelemetry };
  const storage = installStorage(destination);
  expect(await restore(backup(snapshot))).toEqual({ subscriptions: 1, reviewHistory: 1, receipts: 1 });
  expect(storage.data).toEqual({ ...snapshot, betaTelemetry: validBetaTelemetry });
  expect(storage.set).toHaveBeenCalledExactlyOnceWith(snapshot);
  expect(storage.clear).not.toHaveBeenCalled();
  expect(storage.remove).not.toHaveBeenCalled();

  // A second restore into the now-populated profile with betaTelemetry present must be refused.
  await expect(restore(backup(snapshot))).rejects.toThrow('Destination already contains');
});

it('rejects a backup whose data contains betaTelemetry', async () => {
  const destination = { ...bootstrap, betaTelemetry: validBetaTelemetry };
  const storage = installStorage(destination);
  await expect(restore(backup({ ...snapshot, betaTelemetry: validBetaTelemetry }))).rejects.toThrow('Unknown ClearChoice storage key');
  expect(storage.set).not.toHaveBeenCalled();
  expect(storage.data).toEqual(destination);
});

it.each([
  [{ ...bootstrap, betaTelemetry: { version: 1, build: BETA_BUILD_ID, accepted: true, installId: 'bad' } }, 'Corrupt beta telemetry consent'],
  [{ ...bootstrap, betaTelemetry: { ...validBetaTelemetry, extra: true } }, 'Corrupt beta telemetry consent'],
  [{ ...bootstrap, subscriptions: snapshot.subscriptions, betaTelemetry: validBetaTelemetry }, 'Destination already contains'],
  [{ ...bootstrap, reviewHistory: snapshot.reviewHistory, betaTelemetry: validBetaTelemetry }, 'Destination already contains'],
  [{ ...bootstrap, receipts: snapshot.receipts, betaTelemetry: validBetaTelemetry }, 'Destination already contains'],
  [{ ...bootstrap, dismissed: true, betaTelemetry: validBetaTelemetry }, 'Destination already contains'],
  [{ ...bootstrap, retentionPolicy: 90, betaTelemetry: validBetaTelemetry }, 'Destination already contains'],
  [{ ...bootstrap, grantState: policy, betaTelemetry: validBetaTelemetry }, 'Destination already contains'],
])('rejects corrupt destination betaTelemetry or populated profiles holding betaTelemetry (%j)', async (destination, error) => {
  const storage = installStorage(destination);
  await expect(restore(backup(snapshot))).rejects.toThrow(error);
  expect(storage.set).not.toHaveBeenCalled();
  expect(storage.clear).not.toHaveBeenCalled();
  expect(storage.remove).not.toHaveBeenCalled();
  expect(storage.data).toEqual(destination);
});
