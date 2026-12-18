import { isCanonicalWebOrigin } from './web-origin';
import { DEFAULT_RETENTION_POLICY, isFindingHistory, isRetentionPolicy, isSubscriptionCollection, MAX_REVIEW_HISTORY } from './models';
import { isValidRequestId, MAX_FINDING_BATCH } from './finding-dto';
import type { FindingRecord, RetentionPolicy, Subscription } from './models';

export const LOCAL_STATE_VERSION = 1 as const;
export const GRANT_STATE_VERSION = 2 as const;
export { type SiteGrant } from './consent-policy';
import { createDefaultConsentPolicy, isConsentPolicy, isLegacyGrantState, prepareLegacyConsentMigration } from './consent-policy';
import type { ConsentPolicy } from './consent-policy';
export type GrantState = ConsentPolicy;

/** The permission-grant schema is separate from review data; unknown/corrupt grants fail closed. */
export function isGrantOrigin(value: unknown): value is string {
  return isCanonicalWebOrigin(value);
}

export const isGrantState = isConsentPolicy;

/** Only initialization's existing authority/history queue may invoke migration. */
export async function migrateGrantState(): Promise<GrantState> {
  const stored = await chrome.storage.local.get('grantState');
  if (Object.hasOwn(stored, 'grantState') && isGrantState(stored.grantState)) return stored.grantState;
  const prepared = !Object.hasOwn(stored, 'grantState') ? createDefaultConsentPolicy()
    : isLegacyGrantState(stored.grantState) ? prepareLegacyConsentMigration(stored.grantState) : undefined;
  if (!prepared) throw new Error('Corrupt grant state');
  await saveGrantState(prepared);
  return prepared;
}

/** Read-only: content/bootstrap paths cannot migrate or invent authority. */
export async function loadGrantState(): Promise<GrantState> {
  const stored = await chrome.storage.local.get('grantState');
  if (!isGrantState(stored.grantState)) throw new Error('Corrupt grant state');
  return stored.grantState;
}

/** Compare validated policy values, not the insertion order returned by storage. */
function sameGrantState(a: GrantState, b: GrantState): boolean {
  const sameKeys = (left: object, right: object): boolean =>
    Object.keys(left).length === Object.keys(right).length
    && Object.keys(left).every((key) => Object.hasOwn(right, key));
  return a.version === b.version && a.global === b.global && a.futureSites === b.futureSites
    && a.generation === b.generation && sameKeys(a.sites, b.sites) && sameKeys(a.grants, b.grants)
    && Object.keys(a.sites).every((origin) => a.sites[origin].decision === b.sites[origin].decision
      && a.sites[origin].generation === b.sites[origin].generation)
    && Object.keys(a.grants).every((origin) => a.grants[origin].enabled === b.grants[origin].enabled
      && a.grants[origin].generation === b.grants[origin].generation
      && Object.hasOwn(a.grants[origin], 'provisional') === Object.hasOwn(b.grants[origin], 'provisional')
      && a.grants[origin].provisional === b.grants[origin].provisional);
}

export async function saveGrantState(state: GrantState, beforeWrite?: () => boolean): Promise<void> {
  if (!isGrantState(state)) throw new Error('Invalid grant state');
  if (beforeWrite && !beforeWrite()) throw new Error('Consent changed');
  await chrome.storage.local.set({ grantState: state });
  const readback = await loadGrantState();
  if (!sameGrantState(readback, state)) throw new Error('Unconfirmed grant state write');
}

export interface LocalState {
  version: typeof LOCAL_STATE_VERSION;
  dismissed: boolean;
  subscriptions: Subscription[];
  reviewHistory: FindingRecord[];
  retentionPolicy: RetentionPolicy;
}

export interface BatchReceipt {
  requestId: string;
  digest: string;
  outcome: { ids: string[] };
}

const digest = /^[a-f0-9]{64}$/;
const findingId = /^f_[a-f0-9]{64}$/;

function isReceipts(value: unknown): value is BatchReceipt[] {
  return Array.isArray(value) && value.length <= MAX_REVIEW_HISTORY
    && value.every((entry: unknown) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false;
      const item = entry as Record<string, unknown>;
      if (Object.keys(item).length !== 3 || !['requestId', 'digest', 'outcome'].every((key) => Object.hasOwn(item, key))
        || !isValidRequestId(item.requestId) || typeof item.digest !== 'string' || !digest.test(item.digest)) return false;
      const outcome = item.outcome;
      return typeof outcome === 'object' && outcome !== null && !Array.isArray(outcome)
        && Object.keys(outcome).length === 1 && Object.hasOwn(outcome, 'ids')
        && Array.isArray((outcome as { ids: unknown }).ids)
        && (outcome as { ids: unknown[] }).ids.length <= MAX_FINDING_BATCH
        && (outcome as { ids: unknown[] }).ids.every((id) => typeof id === 'string' && findingId.test(id));
    }) && new Set(value.map((entry: BatchReceipt) => entry.requestId)).size === value.length;
}

/** Reject corrupt records before exposing them to UI; never overwrite them with defaults. */
export function decodeLocalState(stored: Record<string, unknown>): { state: LocalState; receipts: BatchReceipt[] } {
  const has = (key: string) => Object.hasOwn(stored, key);
  if (has('dismissed') && typeof stored.dismissed !== 'boolean') throw new Error('Corrupt local dismissed preference');
  if (has('version') && stored.version !== LOCAL_STATE_VERSION) throw new Error('Unsupported local state version');
  if (has('subscriptions') && !isSubscriptionCollection(stored.subscriptions)) throw new Error('Corrupt local subscriptions');
  if (has('reviewHistory') && !isFindingHistory(stored.reviewHistory)) throw new Error('Corrupt local review history');
  if (has('retentionPolicy') && !isRetentionPolicy(stored.retentionPolicy)) throw new Error('Corrupt local retention policy');
  if (has('retentionPolicy') && !has('version')) throw new Error('Unversioned local retention policy');
  if (has('receipts') && !isReceipts(stored.receipts)) throw new Error('Corrupt local receipts');
  if (has('receipts') && !has('version')) throw new Error('Unversioned local receipts');
  if (!has('version') && (has('subscriptions') || has('reviewHistory'))) throw new Error('Unversioned local records');
  if (has('version') && (!has('subscriptions') || !has('reviewHistory'))) throw new Error('Incomplete local state');
  const state: LocalState = {
    version: LOCAL_STATE_VERSION,
    dismissed: stored.dismissed === true,
    subscriptions: has('subscriptions') ? stored.subscriptions as Subscription[] : [],
    reviewHistory: has('reviewHistory') ? stored.reviewHistory as FindingRecord[] : [],
    retentionPolicy: has('retentionPolicy') ? stored.retentionPolicy as RetentionPolicy : DEFAULT_RETENTION_POLICY,
  };
  return { state, receipts: has('receipts') ? stored.receipts as BatchReceipt[] : [] };
}

async function readLocalState(): Promise<{ state: LocalState; receipts: BatchReceipt[] }> {
  const stored: Record<string, unknown> = await chrome.storage.local.get(null);
  const decoded = decodeLocalState(stored);
  if (!Object.hasOwn(stored, 'version')) {
    const { version, subscriptions, reviewHistory, retentionPolicy } = decoded.state;
    await chrome.storage.local.set({ version, subscriptions, reviewHistory, retentionPolicy });
  }
  return decoded;
}

export async function loadLocalState(): Promise<LocalState> {
  return (await readLocalState()).state;
}

/** One storage read supplies both history and receipt snapshot for a queued mutation. */
export async function loadReviewStoreState(): Promise<{ state: LocalState; receipts: BatchReceipt[] }> {
  return readLocalState();
}

/** Only an explicit confirmed/manual Save call should invoke this; scans write review history separately. */
export async function saveConfirmedSubscriptions(subscriptions: Subscription[]): Promise<void> {
  if (!isSubscriptionCollection(subscriptions)) throw new Error('Invalid confirmed subscriptions');
  await loadLocalState();
  await chrome.storage.local.set({ subscriptions });
}

export interface Preferences {
  dismissed: boolean;
}

export async function getDismissed(): Promise<boolean> {
  const stored = await chrome.storage.local.get('dismissed');
  if (Object.hasOwn(stored, 'dismissed') && typeof stored.dismissed !== 'boolean')
    throw new Error('Corrupt local dismissed preference');
  return stored.dismissed === true;
}

export async function setDismissed(dismissed: boolean): Promise<void> {
  const preferences: Preferences = { dismissed };
  await chrome.storage.local.set(preferences);
}
