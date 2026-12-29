import { BETA_BUILD_ID } from './beta-telemetry-config';

export const BETA_TELEMETRY_STORAGE_KEY = 'betaTelemetry';

export interface BetaTelemetryConsent {
  version: 1;
  build: string;
  accepted: boolean;
  acceptedAt?: string;
  installId: string;
}

const REQUIRED_KEYS = ['version', 'build', 'accepted', 'installId'] as const;
const OPTIONAL_KEYS = ['acceptedAt'] as const;
const BUILD_ID_RE = /^[0-9A-Za-z._-]{1,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUtcMillisInstant(value: unknown): value is string {
  return typeof value === 'string'
    && INSTANT_RE.test(value)
    && !Number.isNaN(Date.parse(value))
    && new Date(value).toISOString() === value;
}

/** Validate isolated beta telemetry consent records strictly; reject unknown keys or contradictory fields. */
export function isBetaTelemetryConsent(value: unknown): value is BetaTelemetryConsent {
  if (!isPlainRecord(value)) return false;
  const keys = Object.keys(value);
  if (!REQUIRED_KEYS.every((key) => Object.hasOwn(value, key))) return false;
  if (!keys.every((key) =>
    (REQUIRED_KEYS as readonly string[]).includes(key) || (OPTIONAL_KEYS as readonly string[]).includes(key))) {
    return false;
  }
  if (value.version !== 1) return false;
  if (typeof value.build !== 'string' || !BUILD_ID_RE.test(value.build)) return false;
  if (typeof value.accepted !== 'boolean') return false;
  if (typeof value.installId !== 'string' || !UUID_RE.test(value.installId)) return false;

  if (Object.hasOwn(value, 'acceptedAt')) {
    if (!value.accepted || !isUtcMillisInstant(value.acceptedAt)) return false;
  }
  return true;
}

/** Read isolated beta telemetry consent from chrome.storage.local; throw fail-closed on corrupt records. */
export async function loadBetaTelemetryConsent(): Promise<BetaTelemetryConsent | null> {
  const stored = await chrome.storage.local.get(BETA_TELEMETRY_STORAGE_KEY);
  if (!Object.hasOwn(stored, BETA_TELEMETRY_STORAGE_KEY)) return null;
  const raw = stored[BETA_TELEMETRY_STORAGE_KEY];
  if (!isBetaTelemetryConsent(raw)) throw new Error('Corrupt beta telemetry consent');
  return raw;
}

function sameBetaTelemetryConsent(left: BetaTelemetryConsent, right: BetaTelemetryConsent): boolean {
  return left.version === right.version
    && left.build === right.build
    && left.accepted === right.accepted
    && left.acceptedAt === right.acceptedAt
    && left.installId === right.installId;
}

/** Persist accepted consent for the current beta build, reusing a valid existing installId when present. */
export async function acceptBetaTelemetryConsent(): Promise<BetaTelemetryConsent> {
  const stored = await chrome.storage.local.get(BETA_TELEMETRY_STORAGE_KEY);
  const existing = Object.hasOwn(stored, BETA_TELEMETRY_STORAGE_KEY)
    ? stored[BETA_TELEMETRY_STORAGE_KEY]
    : undefined;
  const installId = isBetaTelemetryConsent(existing) ? existing.installId : crypto.randomUUID();
  const record: BetaTelemetryConsent = {
    version: 1,
    build: BETA_BUILD_ID,
    accepted: true,
    acceptedAt: new Date().toISOString(),
    installId,
  };
  if (!isBetaTelemetryConsent(record)) throw new Error('Invalid beta telemetry consent');
  await chrome.storage.local.set({ [BETA_TELEMETRY_STORAGE_KEY]: record });
  const readback = await loadBetaTelemetryConsent();
  if (!readback || !sameBetaTelemetryConsent(readback, record)) {
    throw new Error('Unconfirmed beta telemetry consent write');
  }
  return readback;
}

/** Return true only when consent is valid, accepted, stamped, and matches BETA_BUILD_ID. */
export function hasAcceptedCurrentBetaTelemetry(consent: BetaTelemetryConsent | null): boolean {
  return consent !== null
    && isBetaTelemetryConsent(consent)
    && consent.accepted === true
    && consent.build === BETA_BUILD_ID
    && typeof consent.acceptedAt === 'string';
}
