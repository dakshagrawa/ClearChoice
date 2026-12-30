import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  BETA_BUILD_ID,
  BETA_FEEDBACK_URL,
  BETA_SERVICE_ORIGIN,
  BETA_TELEMETRY_ENABLED,
  BETA_TELEMETRY_URL,
} from './beta-telemetry-config';
import {
  BETA_TELEMETRY_STORAGE_KEY,
  acceptBetaTelemetryConsent,
  hasAcceptedCurrentBetaTelemetry,
  isBetaTelemetryConsent,
  loadBetaTelemetryConsent,
  type BetaTelemetryConsent,
} from './beta-telemetry';

const validUuid = '123e4567-e89b-42d3-a456-426614174000';
const validInstant = '2026-12-29T00:00:00.000Z';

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
  const set = vi.fn(async (patch: Record<string, unknown>) => {
    Object.assign(data, structuredClone(patch));
  });
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('chrome', { storage: { local: { get, set } } });
  return { data, get, set };
}

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('exports isolated beta telemetry configuration constants', () => {
  expect(BETA_TELEMETRY_ENABLED).toBe(true);
  expect(BETA_BUILD_ID).toBe('1.1.1-beta.5');
  expect(BETA_SERVICE_ORIGIN).toBe('https://clearchoice-beta-service.daksh07.workers.dev');
  expect(BETA_TELEMETRY_URL).toBe('https://clearchoice-beta-service.daksh07.workers.dev/api/telemetry');
  expect(BETA_FEEDBACK_URL).toBe('https://clearchoice-beta-service.daksh07.workers.dev/feedback');
  expect(BETA_TELEMETRY_STORAGE_KEY).toBe('betaTelemetry');
});

it('accepts valid BetaTelemetryConsent records', () => {
  const accepted: BetaTelemetryConsent = {
    version: 1,
    build: BETA_BUILD_ID,
    accepted: true,
    acceptedAt: validInstant,
    installId: validUuid,
  };
  const declined: BetaTelemetryConsent = {
    version: 1,
    build: BETA_BUILD_ID,
    accepted: false,
    installId: validUuid.toUpperCase(),
  };
  expect(isBetaTelemetryConsent(accepted)).toBe(true);
  expect(isBetaTelemetryConsent(declined)).toBe(true);
  expect(isBetaTelemetryConsent({
    version: 1,
    build: '1.1.1-beta.4',
    accepted: true,
    installId: validUuid,
  })).toBe(true);
});

it.each([
  null,
  undefined,
  'betaTelemetry',
  42,
  [],
  {},
  { version: 2, build: BETA_BUILD_ID, accepted: true, acceptedAt: validInstant, installId: validUuid },
  { version: '1', build: BETA_BUILD_ID, accepted: true, acceptedAt: validInstant, installId: validUuid },
  { version: 1, build: '', accepted: true, acceptedAt: validInstant, installId: validUuid },
  { version: 1, build: '1.1.1 beta.5', accepted: true, acceptedAt: validInstant, installId: validUuid },
  { version: 1, build: 'a'.repeat(65), accepted: true, acceptedAt: validInstant, installId: validUuid },
  { version: 1, build: BETA_BUILD_ID, accepted: 'true', acceptedAt: validInstant, installId: validUuid },
  { version: 1, build: BETA_BUILD_ID, accepted: true, acceptedAt: validInstant },
  { version: 1, build: BETA_BUILD_ID, accepted: true, acceptedAt: validInstant, installId: 'not-a-uuid' },
  { version: 1, build: BETA_BUILD_ID, accepted: true, acceptedAt: validInstant, installId: '123e4567-e89b-42d3-a456-42661417400' },
  { version: 1, build: BETA_BUILD_ID, accepted: true, acceptedAt: '2026-12-29T00:00:00Z', installId: validUuid },
  { version: 1, build: BETA_BUILD_ID, accepted: true, acceptedAt: '2026-02-30T00:00:00.000Z', installId: validUuid },
  { version: 1, build: BETA_BUILD_ID, accepted: true, acceptedAt: '2026-13-01T00:00:00.000Z', installId: validUuid },
  { version: 1, build: BETA_BUILD_ID, accepted: true, acceptedAt: 123456, installId: validUuid },
  { version: 1, build: BETA_BUILD_ID, accepted: false, acceptedAt: validInstant, installId: validUuid },
  { version: 1, build: BETA_BUILD_ID, accepted: false, acceptedAt: undefined, installId: validUuid },
  { version: 1, build: BETA_BUILD_ID, accepted: true, acceptedAt: validInstant, installId: validUuid, extra: 'nope' },
])('rejects invalid BetaTelemetryConsent (%j)', (candidate) => {
  expect(isBetaTelemetryConsent(candidate)).toBe(false);
});

it('returns null when betaTelemetry is absent and throws fail-closed when corrupt', async () => {
  const emptyStorage = installStorage({});
  await expect(loadBetaTelemetryConsent()).resolves.toBeNull();
  expect(emptyStorage.get).toHaveBeenCalledWith(BETA_TELEMETRY_STORAGE_KEY);

  const corruptStorage = installStorage({
    [BETA_TELEMETRY_STORAGE_KEY]: { version: 1, build: BETA_BUILD_ID, accepted: true, installId: 'bad' },
  });
  await expect(loadBetaTelemetryConsent()).rejects.toThrow('Corrupt beta telemetry consent');
  expect(corruptStorage.set).not.toHaveBeenCalled();
});

it('acceptBetaTelemetryConsent writes exact record using crypto.randomUUID and verifies readback', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(validInstant));
  const storage = installStorage({});
  const randomUuidSpy = vi.spyOn(webcrypto, 'randomUUID').mockReturnValue(validUuid);

  try {
    const saved = await acceptBetaTelemetryConsent();
    const expected: BetaTelemetryConsent = {
      version: 1,
      build: BETA_BUILD_ID,
      accepted: true,
      acceptedAt: validInstant,
      installId: validUuid,
    };
    expect(randomUuidSpy).toHaveBeenCalledTimes(1);
    expect(saved).toEqual(expected);
    expect(storage.data[BETA_TELEMETRY_STORAGE_KEY]).toEqual(expected);
    expect(storage.set).toHaveBeenCalledExactlyOnceWith({ [BETA_TELEMETRY_STORAGE_KEY]: expected });
    await expect(loadBetaTelemetryConsent()).resolves.toEqual(expected);
  } finally {
    randomUuidSpy.mockRestore();
  }
});

it('acceptBetaTelemetryConsent reuses valid existing installId across builds', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(validInstant));
  const priorUuid = '99999999-8888-4777-8666-555555555555';
  const storage = installStorage({
    [BETA_TELEMETRY_STORAGE_KEY]: {
      version: 1,
      build: '1.1.1-beta.4',
      accepted: true,
      acceptedAt: '2026-12-20T00:00:00.000Z',
      installId: priorUuid,
    },
  });
  const randomUuidSpy = vi.spyOn(webcrypto, 'randomUUID');

  try {
    const saved = await acceptBetaTelemetryConsent();
    expect(randomUuidSpy).not.toHaveBeenCalled();
    expect(saved).toEqual({
      version: 1,
      build: BETA_BUILD_ID,
      accepted: true,
      acceptedAt: validInstant,
      installId: priorUuid,
    });
    expect(storage.data[BETA_TELEMETRY_STORAGE_KEY]).toEqual(saved);
  } finally {
    randomUuidSpy.mockRestore();
  }
});

it('acceptBetaTelemetryConsent throws if storage readback cannot be confirmed', async () => {
  const storage = installStorage({});
  storage.set.mockResolvedValue(undefined);
  await expect(acceptBetaTelemetryConsent()).rejects.toThrow('Unconfirmed beta telemetry consent write');
});

it('hasAcceptedCurrentBetaTelemetry accepts only current accepted records with acceptedAt', () => {
  expect(hasAcceptedCurrentBetaTelemetry({
    version: 1,
    build: BETA_BUILD_ID,
    accepted: true,
    acceptedAt: validInstant,
    installId: validUuid,
  })).toBe(true);

  expect(hasAcceptedCurrentBetaTelemetry(null)).toBe(false);
  expect(hasAcceptedCurrentBetaTelemetry({
    version: 1,
    build: '1.1.1-beta.4',
    accepted: true,
    acceptedAt: validInstant,
    installId: validUuid,
  })).toBe(false);
  expect(hasAcceptedCurrentBetaTelemetry({
    version: 1,
    build: BETA_BUILD_ID,
    accepted: false,
    installId: validUuid,
  })).toBe(false);
  expect(hasAcceptedCurrentBetaTelemetry({
    version: 1,
    build: BETA_BUILD_ID,
    accepted: true,
    installId: validUuid,
  })).toBe(false);
  expect(hasAcceptedCurrentBetaTelemetry({
    version: 1,
    build: BETA_BUILD_ID,
    accepted: true,
    acceptedAt: validInstant,
    installId: 'bad',
  } as BetaTelemetryConsent)).toBe(false);
});
