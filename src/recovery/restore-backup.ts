import { BETA_TELEMETRY_STORAGE_KEY, isBetaTelemetryConsent } from '../shared/beta-telemetry';
import { createDefaultConsentPolicy, isConsentPolicy, isLegacyGrantState } from '../shared/consent-policy';
import { DEFAULT_RETENTION_POLICY } from '../shared/models';
import { decodeLocalState } from '../shared/storage';

const backupFormat = 'clearchoice-backup-v1';
const storageKeys = new Set(['version', 'dismissed', 'subscriptions', 'reviewHistory', 'retentionPolicy', 'receipts', 'grantState']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Match the canonical JSON used by prior clearchoice-backup-v1 exports.
function stable(value: unknown): string {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(item => stable(item === undefined ? null : item)).join(',') + ']';
  const record = value as Record<string, unknown>;
  return '{' + Object.keys(record).filter(key => record[key] !== undefined).sort()
    .map(key => JSON.stringify(key) + ':' + stable(record[key])).join(',') + '}';
}

function decodeSnapshot(data: Record<string, unknown>, { allowBetaTelemetry = false } = {}) {
  const unknownKey = Object.keys(data).some(key =>
    !storageKeys.has(key) && !(allowBetaTelemetry && key === BETA_TELEMETRY_STORAGE_KEY));
  if (unknownKey) throw new Error('Unknown ClearChoice storage key.');
  if (allowBetaTelemetry && Object.hasOwn(data, BETA_TELEMETRY_STORAGE_KEY)
    && !isBetaTelemetryConsent(data[BETA_TELEMETRY_STORAGE_KEY])) {
    throw new Error('Corrupt beta telemetry consent.');
  }
  if (Object.hasOwn(data, 'grantState') && !isConsentPolicy(data.grantState) && !isLegacyGrantState(data.grantState)) {
    throw new Error('Corrupt grant state.');
  }
  return decodeLocalState(data);
}

let restoring = false;

/** Standalone DevTools helper for a new, unused ClearChoice installation. */
export async function restore(backupJson: string): Promise<{ subscriptions: number; reviewHistory: number; receipts: number }> {
  if (restoring) throw new Error('A ClearChoice restore is already running.');
  restoring = true;
  try {
    const backup: unknown = JSON.parse(backupJson);
    if (!isRecord(backup) || backup.format !== backupFormat || typeof backup.sha256 !== 'string'
      || !/^[a-f0-9]{64}$/.test(backup.sha256) || !isRecord(backup.data) || !Object.keys(backup.data).length) {
      throw new Error('Invalid or empty ClearChoice backup.');
    }
    const data = backup.data;
    const { state, receipts } = decodeSnapshot(data);
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(stable(data)));
    const checksum = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    if (checksum !== backup.sha256) throw new Error('ClearChoice backup checksum mismatch.');

    const storage = chrome.storage.local;
    const destination: Record<string, unknown> = await storage.get(null);
    const existing = decodeSnapshot(destination, { allowBetaTelemetry: true });
    if (existing.state.subscriptions.length || existing.state.reviewHistory.length || existing.receipts.length
      || existing.state.dismissed || existing.state.retentionPolicy !== DEFAULT_RETENTION_POLICY
      || (Object.hasOwn(destination, 'grantState') && stable(destination.grantState) !== stable(createDefaultConsentPolicy()))) {
      throw new Error('Destination already contains ClearChoice data or settings. Use a fresh disposable profile.');
    }

    // Preserve destination-only bootstrap defaults. Use one write with no clear,
    // delete, or rollback sequence, then verify the whole resulting snapshot.
    const expected = { ...destination, ...data };
    decodeSnapshot(expected, { allowBetaTelemetry: true });
    await storage.set(data);
    if (stable(await storage.get(null)) !== stable(expected)) {
      throw new Error('Restore readback could not be verified. Keep the backup and check the disposable profile.');
    }
    return { subscriptions: state.subscriptions.length, reviewHistory: state.reviewHistory.length, receipts: receipts.length };
  } finally {
    restoring = false;
  }
}
