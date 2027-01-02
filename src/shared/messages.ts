import { hasSensitiveEvidence } from '../core/sensitive';
import { isLiveBatch, isLiveCandidate } from './live-findings';
import type { LiveBatch, LiveCandidate } from './live-findings';
import { resolveCancellationGuide } from './guide-catalog';
import type { CancellationGuideResolution } from './guide-catalog';
import { FINDING_WIRE_VERSION, SCREENED_CANDIDATE_VERSION, MAX_FINDING_BATCH, isScreenedCandidate, isFindingDtoBatch, isValidRequestId } from './finding-dto';
import type { FindingDto, ScreenedCandidate } from './finding-dto';
import { isGrantOrigin } from './storage';
import { isFindingRecord, isRecordIdentifier, isRetentionPolicy, MAX_REVIEW_HISTORY } from './models';
import type { FindingRecord, RetentionPolicy } from './models';

import { isSubscriptionFields, isSubscriptionCollection, isSubscription } from './models';

export type SubscriptionMutationResponse =
  | { type: typeof CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING | typeof CLEARCHOICE_SUBSCRIPTION_CREATE | typeof CLEARCHOICE_SUBSCRIPTION_UPDATE; version: 1; subscription: import('./models').Subscription }
  | { type: typeof CLEARCHOICE_SUBSCRIPTION_DELETE; version: 1; id: string };

export function isSubscriptionMutationResponse(value: unknown): value is SubscriptionMutationResponse {
  return isRecord(value) && value.version === 1
    && ((hasExactKeys(value, ['type', 'version', 'subscription'])
      && (value.type === CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING || value.type === CLEARCHOICE_SUBSCRIPTION_CREATE || value.type === CLEARCHOICE_SUBSCRIPTION_UPDATE) && isSubscription(value.subscription)
      && (value.type !== CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING || isRecordIdentifier(value.subscription.sourceFindingId)))
      || (hasExactKeys(value, ['type', 'version', 'id']) && value.type === CLEARCHOICE_SUBSCRIPTION_DELETE && isRecordIdentifier(value.id)));
}

export const CLEARCHOICE_SUBSCRIPTION_HELP = 'CLEARCHOICE_SUBSCRIPTION_HELP' as const;
export type SubscriptionHelpResponse = { type: typeof CLEARCHOICE_SUBSCRIPTION_HELP; version: 1; id: string; help: CancellationGuideResolution };

/** Reconstruct metadata from the local allowlist; never trust an arbitrary destination. */
export function isSubscriptionHelpResponse(value: unknown): value is SubscriptionHelpResponse {
  if (!isRecord(value) || !hasExactKeys(value, ['type', 'version', 'id', 'help'])
    || value.type !== CLEARCHOICE_SUBSCRIPTION_HELP || value.version !== 1 || !isRecordIdentifier(value.id)
    || !isRecord(value.help)) return false;
  const help = value.help;
  const expected = help.kind === 'guide'
    ? [resolveCancellationGuide('https://netflix.com'), resolveCancellationGuide('https://spotify.com')]
    : [resolveCancellationGuide(help.kind === 'site' ? help.originURL : undefined)];
  return expected.some((entry) => entry.kind === help.kind
    && hasExactKeys(help, Object.keys(entry))
    && Object.entries(entry).every(([key, item]) => help[key] === item));
}

export const CLEARCHOICE_SUBSCRIPTION_LIST = 'CLEARCHOICE_SUBSCRIPTION_LIST' as const;
export const CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING = 'CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING' as const;
export const CLEARCHOICE_SUBSCRIPTION_CREATE = 'CLEARCHOICE_SUBSCRIPTION_CREATE' as const;
export const CLEARCHOICE_SUBSCRIPTION_UPDATE = 'CLEARCHOICE_SUBSCRIPTION_UPDATE' as const;
export const CLEARCHOICE_SUBSCRIPTION_DELETE = 'CLEARCHOICE_SUBSCRIPTION_DELETE' as const;

export function isSubscriptionListResponse(value: unknown): value is { type: typeof CLEARCHOICE_SUBSCRIPTION_LIST; version: 1; subscriptions: import('./models').Subscription[] } {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'subscriptions'])
    && value.type === CLEARCHOICE_SUBSCRIPTION_LIST && value.version === 1 && isSubscriptionCollection(value.subscriptions);
}

export const CLEARCHOICE_FINDINGS_BATCH = 'CLEARCHOICE_FINDINGS_BATCH' as const;
export const CLEARCHOICE_FINDINGS_CHALLENGE = 'CLEARCHOICE_FINDINGS_CHALLENGE' as const;
export const CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE = 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE' as const;
export const CLEARCHOICE_AUTO_STATUS = 'CLEARCHOICE_AUTO_STATUS' as const;
export const CLEARCHOICE_AUTO_START = 'CLEARCHOICE_AUTO_START' as const;
export const CLEARCHOICE_AUTO_SUBMIT = 'CLEARCHOICE_AUTO_SUBMIT' as const;
export const CLEARCHOICE_REVIEW_LIST = 'CLEARCHOICE_REVIEW_LIST' as const;
export const CLEARCHOICE_REVIEW_MARK = 'CLEARCHOICE_REVIEW_MARK' as const;
export const CLEARCHOICE_REVIEW_DELETE = 'CLEARCHOICE_REVIEW_DELETE' as const;
export const CLEARCHOICE_REVIEW_RETENTION = 'CLEARCHOICE_REVIEW_RETENTION' as const;
export const MAX_REVIEW_PAGE = 100;
export const CLEARCHOICE_SUBMIT = 'CLEARCHOICE_SUBMIT' as const;
export const CLEARCHOICE_DISMISSED_GET = 'CLEARCHOICE_DISMISSED_GET' as const;
export const CLEARCHOICE_DISMISSED_SET = 'CLEARCHOICE_DISMISSED_SET' as const;

export interface LegacyFindingsBatchRequest {
  type: typeof CLEARCHOICE_FINDINGS_BATCH;
  version: typeof FINDING_WIRE_VERSION;
  requestId: string;
  findings: FindingDto[];
}

export interface ScreenedFindingsBatchRequest {
  type: typeof CLEARCHOICE_FINDINGS_BATCH;
  version: typeof SCREENED_CANDIDATE_VERSION;
  requestId: string;
  findings: ScreenedCandidate[];
}
export type FindingsBatchRequest = LegacyFindingsBatchRequest | ScreenedFindingsBatchRequest;

export interface FindingsChallenge {
  type: typeof CLEARCHOICE_FINDINGS_CHALLENGE;
  version: typeof FINDING_WIRE_VERSION;
  requestId: string;
  nonce: string;
}

export const CLEARCHOICE_AUTO_DOCUMENT_STATUS = 'CLEARCHOICE_AUTO_DOCUMENT_STATUS' as const;
export interface AutomaticDocumentStatus {
  type: typeof CLEARCHOICE_AUTO_DOCUMENT_STATUS;
  version: 1;
  generation: number;
  requestId: string;
  status: 'supported-zero' | 'unsupported-context' | 'unavailable-overflow';
}
export function isAutomaticDocumentStatus(value: unknown): value is AutomaticDocumentStatus {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'generation', 'requestId', 'status'])
    && value.type === CLEARCHOICE_AUTO_DOCUMENT_STATUS && value.version === 1
    && Number.isSafeInteger(value.generation) && (value.generation as number) > 0
    && isValidRequestId(value.requestId)
    && (value.status === 'supported-zero' || value.status === 'unsupported-context' || value.status === 'unavailable-overflow');
}

export interface AutomaticObservation {
  type: typeof CLEARCHOICE_AUTO_SUBMIT;
  version: typeof FINDING_WIRE_VERSION;
  generation: number;
  batch: FindingsBatchRequest;
}

export interface AutomaticLiveObservation {
  type: typeof CLEARCHOICE_AUTO_SUBMIT;
  version: 2;
  generation: number;
  batch: LiveBatch;
}

export function isAutomaticObservation(value: unknown): value is AutomaticObservation | AutomaticLiveObservation {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'generation', 'batch'])
    && value.type === CLEARCHOICE_AUTO_SUBMIT
    && Number.isSafeInteger(value.generation) && (value.generation as number) > 0
    && ((value.version === FINDING_WIRE_VERSION && isFindingsBatchRequest(value.batch))
      || (value.version === 2 && isLiveBatch(value.batch)));
}

export function isFindingsChallengeResponse(value: unknown): value is { type: typeof CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE; version: 1; requestId: string; nonce: string } {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'requestId', 'nonce'])
    && value.type === CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE && value.version === 1
    && isValidRequestId(value.requestId) && isValidRequestId(value.nonce);
}

export interface ReviewListResponse {
  type: typeof CLEARCHOICE_REVIEW_LIST;
  version: typeof FINDING_WIRE_VERSION;
  offset: number;
  total: number;
  needsReviewCount: number;
  retentionPolicy: RetentionPolicy;
  findings: ReviewItem[];
}

export type ReviewItem = Pick<FindingRecord, 'id' | 'origin' | 'kind' | 'reason' | 'screenedExcerpt' | 'firstSeen' | 'latestSeen' | 'status'>;

const boundedOffset = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= MAX_REVIEW_HISTORY;
const pageLimit = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= MAX_REVIEW_PAGE;

function isReviewItem(value: unknown): value is ReviewItem {
  if (!isRecord(value) || !hasExactKeys(value, ['id', 'origin', 'kind', 'reason', 'screenedExcerpt', 'firstSeen', 'latestSeen', 'status'])) return false;
  return isFindingRecord({ ...value, opaqueFingerprint: 'a'.repeat(64), ordinal: 1 });
}

function hasExactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function isFindingsBatchRequest(value: unknown): value is FindingsBatchRequest {
  if (!isRecord(value) || !hasExactKeys(value, ['type', 'version', 'requestId', 'findings'])) return false;
  if (value.type !== CLEARCHOICE_FINDINGS_BATCH || !isValidRequestId(value.requestId)) return false;
  if (value.version === FINDING_WIRE_VERSION) return isFindingDtoBatch(value.findings)
    && value.findings.every((finding) => finding.requestId === value.requestId && !hasSensitiveEvidence(finding.screenedExcerpt));
  return value.version === SCREENED_CANDIDATE_VERSION && Array.isArray(value.findings)
    && value.findings.length <= MAX_FINDING_BATCH && value.findings.every(isScreenedCandidate)
    && value.findings.every((finding) => finding.requestId === value.requestId);
}

export function isFindingsChallenge(value: unknown): value is FindingsChallenge {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'requestId', 'nonce'])
    && value.type === CLEARCHOICE_FINDINGS_CHALLENGE && value.version === FINDING_WIRE_VERSION
    && isValidRequestId(value.requestId) && isValidRequestId(value.nonce);
}

export function isReviewListResponse(value: unknown): value is ReviewListResponse {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'offset', 'total', 'needsReviewCount', 'retentionPolicy', 'findings'])
    && value.type === CLEARCHOICE_REVIEW_LIST && value.version === FINDING_WIRE_VERSION
    && boundedOffset(value.offset) && boundedOffset(value.total) && boundedOffset(value.needsReviewCount)
    && (value.needsReviewCount as number) <= (value.total as number) && isRetentionPolicy(value.retentionPolicy)
    && Array.isArray(value.findings) && value.findings.length <= MAX_REVIEW_PAGE
    && value.findings.length <= Math.max(0, (value.total as number) - (value.offset as number))
    && value.findings.every(isReviewItem)
    && new Set(value.findings.map((item: ReviewItem) => item.id)).size === value.findings.length;
}

export const CLEARCHOICE_ANALYZE = 'CLEARCHOICE_ANALYZE' as const;
export const CLEARCHOICE_RESTORE = 'CLEARCHOICE_RESTORE' as const;
export const CLEARCHOICE_DISABLE = 'CLEARCHOICE_DISABLE' as const;
export const CLEARCHOICE_BROWSER_ACCESS_STATUS = 'CLEARCHOICE_BROWSER_ACCESS_STATUS' as const;
export const CLEARCHOICE_BROWSER_ACCESS_REQUEST = 'CLEARCHOICE_BROWSER_ACCESS_REQUEST' as const;
// Browser capability only; null means Chrome's current access could not be read.
export type BrowserAccessResponse = { permitted: boolean | null };
export function isBrowserAccessResponse(value: unknown): value is BrowserAccessResponse {
  return isRecord(value) && hasExactKeys(value, ['permitted'])
    && (typeof value.permitted === 'boolean' || value.permitted === null);
}
export const CLEARCHOICE_SITE_STATUS = 'CLEARCHOICE_SITE_STATUS' as const;
export const CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION = 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION' as const;
export const CLEARCHOICE_SITE_ENABLE = 'CLEARCHOICE_SITE_ENABLE' as const;
export const CLEARCHOICE_SITE_REVOKE = 'CLEARCHOICE_SITE_REVOKE' as const;
export type SiteResponse = { ok: true; enabled: boolean; permitted: boolean }
  | { ok: false; error: 'request-failed' | 'revocation-unsafe' | 'permission-denied' | 'operation-expired' | 'beta-consent-required' };

export function isSiteResponse(value: unknown): value is SiteResponse {
  if (!isRecord(value)) return false;
  return (hasExactKeys(value, ['ok', 'enabled', 'permitted']) && value.ok === true
    && typeof value.enabled === 'boolean' && typeof value.permitted === 'boolean')
    || (hasExactKeys(value, ['ok', 'error']) && value.ok === false
      && (value.error === 'request-failed' || value.error === 'revocation-unsafe' || value.error === 'permission-denied' || value.error === 'operation-expired' || value.error === 'beta-consent-required'));
}

export interface AnalyzeRequest {
  type: typeof CLEARCHOICE_ANALYZE;
  version?: 2;
  requestId: string;
  nonce: string;
}

export interface RestoreRequest {
  type: typeof CLEARCHOICE_RESTORE;
}

export type ContentRequest = FileExtractRequest | FileExtractRequestV2 | FileDisplayRequest | { type: typeof CLEARCHOICE_FILE_CLEAR_ALL; version: 1; epoch: number } | AnalyzeRequest | RestoreRequest | FindingsChallenge | { type: typeof CLEARCHOICE_DISABLE } | { type: typeof CLEARCHOICE_AUTO_START; version: 1; generation: number };
export type AnalyzeResponse =
  | { ok: true; version: 2; status: 'supported' | 'unsupported-context'; findingCount: number; savedCount: number; pageOnlyCount: number }
  | { ok: true; status: 'supported'; findingCount: number }
  | { ok: true; status: 'unsupported-context'; findingCount: 0 }
  | { ok: false; error: 'restricted-page' | 'injection-failed' | 'request-failed' | 'local-file-unavailable' | 'beta-consent-required' };
export type RestoreResponse = { ok: true } | { ok: false; error: 'request-failed' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isContentRequest(value: unknown): value is ContentRequest {
  if (isRecord(value) && hasExactKeys(value, ['type', 'version', 'requestId', 'nonce'])
    && value.type === CLEARCHOICE_ANALYZE && value.version === 2
    && isValidRequestId(value.requestId) && isValidRequestId(value.nonce)) return true;
  return isFileExtractRequest(value) || isFileExtractRequestV2(value) || isFileDisplayRequest(value) || isFileClearAll(value) || isFindingsChallenge(value) || (isRecord(value)
    && ((hasExactKeys(value, ['type']) && (value.type === CLEARCHOICE_RESTORE || value.type === CLEARCHOICE_DISABLE))
      || (hasExactKeys(value, ['type', 'version', 'generation']) && value.type === CLEARCHOICE_AUTO_START
        && value.version === 1 && Number.isSafeInteger(value.generation) && (value.generation as number) > 0)
      || (hasExactKeys(value, ['type', 'requestId', 'nonce']) && value.type === CLEARCHOICE_ANALYZE
        && isValidRequestId(value.requestId) && isValidRequestId(value.nonce))));
}

import { isConsentPolicy } from './consent-policy';
import type { ConsentPolicy } from './consent-policy';
export const CLEARCHOICE_POLICY_GET = 'CLEARCHOICE_POLICY_GET' as const;
export const CLEARCHOICE_POLICY_SET = 'CLEARCHOICE_POLICY_SET' as const;
export type PolicyRequest = { type: typeof CLEARCHOICE_POLICY_GET; version: 1 }
  | { type: typeof CLEARCHOICE_POLICY_SET; version: 1; global: 'on' | 'off' }
  | { type: typeof CLEARCHOICE_POLICY_SET; version: 1; futureSites: 'ask' | 'approve' };
export type PolicyResponse = { type: typeof CLEARCHOICE_POLICY_GET; version: 1; policy: ConsentPolicy }
  | { ok: false; error: 'request-failed' | 'revocation-unsafe' };
export function isPolicyRequest(value: unknown): value is PolicyRequest {
  return isRecord(value) && value.version === 1
    && ((hasExactKeys(value, ['type', 'version']) && value.type === CLEARCHOICE_POLICY_GET)
      || (value.type === CLEARCHOICE_POLICY_SET
        && ((hasExactKeys(value, ['type', 'version', 'global']) && (value.global === 'on' || value.global === 'off'))
          || (hasExactKeys(value, ['type', 'version', 'futureSites']) && (value.futureSites === 'ask' || value.futureSites === 'approve')))));
}
export function isPolicyResponse(value: unknown): value is PolicyResponse {
  if (isRecord(value) && hasExactKeys(value, ['ok', 'error']) && value.ok === false
    && (value.error === 'request-failed' || value.error === 'revocation-unsafe')) return true;
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'policy'])
    && value.type === CLEARCHOICE_POLICY_GET && value.version === 1 && isConsentPolicy(value.policy);
}

export const CLEARCHOICE_BETA_CONSENT_GET = 'CLEARCHOICE_BETA_CONSENT_GET' as const;
export const CLEARCHOICE_BETA_CONSENT_ACCEPT = 'CLEARCHOICE_BETA_CONSENT_ACCEPT' as const;
export const CLEARCHOICE_TELEMETRY_FEEDBACK_OPENED = 'CLEARCHOICE_TELEMETRY_FEEDBACK_OPENED' as const;
export type BetaConsentGetRequest = { type: typeof CLEARCHOICE_BETA_CONSENT_GET; version: 1 };
export type BetaConsentAcceptRequest = { type: typeof CLEARCHOICE_BETA_CONSENT_ACCEPT; version: 1 };
export type TelemetryFeedbackOpenedRequest = { type: typeof CLEARCHOICE_TELEMETRY_FEEDBACK_OPENED; version: 1 };
export type BetaConsentGetResponse = { ok: true; enabled: boolean; accepted: boolean; build: string };
export type BetaConsentAcceptResponse =
  | { ok: true; accepted: true; build: string }
  | { ok: false; error: 'request-failed' };
export type TelemetryFeedbackOpenedResponse = { ok: true };
export function isBetaConsentGetRequest(value: unknown): value is BetaConsentGetRequest {
  return isRecord(value) && hasExactKeys(value, ['type', 'version'])
    && value.type === CLEARCHOICE_BETA_CONSENT_GET && value.version === 1;
}
export function isBetaConsentAcceptRequest(value: unknown): value is BetaConsentAcceptRequest {
  return isRecord(value) && hasExactKeys(value, ['type', 'version'])
    && value.type === CLEARCHOICE_BETA_CONSENT_ACCEPT && value.version === 1;
}
export function isTelemetryFeedbackOpenedRequest(value: unknown): value is TelemetryFeedbackOpenedRequest {
  return isRecord(value) && hasExactKeys(value, ['type', 'version'])
    && value.type === CLEARCHOICE_TELEMETRY_FEEDBACK_OPENED && value.version === 1;
}

export function isWorkerRequest(value: unknown): boolean {
  if (isBetaConsentGetRequest(value) || isBetaConsentAcceptRequest(value) || isTelemetryFeedbackOpenedRequest(value)) return true;
  if (isRecord(value) && value.version === 2) {
    if (hasExactKeys(value, ['type', 'version']) && value.type === CLEARCHOICE_ANALYZE) return true;
    if (hasExactKeys(value, ['type', 'version', 'nonce', 'batch']) && value.type === CLEARCHOICE_SUBMIT
      && isValidRequestId(value.nonce) && isLiveBatch(value.batch)) return true;
  }
  if (isPolicyRequest(value)) return true;
  if (!isRecord(value)) return false;
  if (hasExactKeys(value, ['type']) && (value.type === CLEARCHOICE_BROWSER_ACCESS_STATUS || value.type === CLEARCHOICE_BROWSER_ACCESS_REQUEST)) return true;
  if (hasExactKeys(value, ['type', 'origin', 'tabId']) && (value.type === CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION || value.type === CLEARCHOICE_SITE_ENABLE))
    return isGrantOrigin(value.origin) && Number.isSafeInteger(value.tabId) && (value.tabId as number) >= 0;
  if (hasExactKeys(value, ['type', 'version']) && value.type === CLEARCHOICE_SUBSCRIPTION_LIST) return value.version === 1;
  if (hasExactKeys(value, ['type', 'version', 'fields']) && value.type === CLEARCHOICE_SUBSCRIPTION_CREATE)
    return value.version === 1 && isSubscriptionFields(value.fields);
  if (hasExactKeys(value, ['type', 'version', 'id', 'fields']) && (value.type === CLEARCHOICE_SUBSCRIPTION_UPDATE || value.type === CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING))
    return value.version === 1 && isRecordIdentifier(value.id) && isSubscriptionFields(value.fields);
  if (hasExactKeys(value, ['type', 'version', 'id']) && (value.type === CLEARCHOICE_SUBSCRIPTION_DELETE || value.type === CLEARCHOICE_SUBSCRIPTION_HELP))
    return value.version === 1 && isRecordIdentifier(value.id);
  if (isAutomaticObservation(value) || isAutomaticDocumentStatus(value)) return true;
  if (hasExactKeys(value, ['type', 'version', 'offset', 'limit']) && value.type === CLEARCHOICE_REVIEW_LIST)
    return value.version === 1 && boundedOffset(value.offset) && pageLimit(value.limit);
  if (hasExactKeys(value, ['type', 'version', 'id']) && (value.type === CLEARCHOICE_REVIEW_MARK || value.type === CLEARCHOICE_REVIEW_DELETE))
    return value.version === 1 && isRecordIdentifier(value.id);
  if (hasExactKeys(value, ['type', 'version', 'policy']) && value.type === CLEARCHOICE_REVIEW_RETENTION)
    return value.version === 1 && isRetentionPolicy(value.policy);
  return (hasExactKeys(value, ['type']) && (value.type === CLEARCHOICE_AUTO_STATUS || value.type === CLEARCHOICE_ANALYZE || value.type === CLEARCHOICE_RESTORE || value.type === CLEARCHOICE_DISMISSED_GET))
    || (hasExactKeys(value, ['type', 'origin']) && isGrantOrigin(value.origin)
      && (value.type === CLEARCHOICE_SITE_STATUS || value.type === CLEARCHOICE_SITE_ENABLE || value.type === CLEARCHOICE_SITE_REVOKE))
    || (hasExactKeys(value, ['type', 'dismissed']) && value.type === CLEARCHOICE_DISMISSED_SET && typeof value.dismissed === 'boolean')
    || (hasExactKeys(value, ['type', 'nonce', 'batch']) && value.type === CLEARCHOICE_SUBMIT
      && isValidRequestId(value.nonce) && isFindingsBatchRequest(value.batch));
}

export function isAnalyzeResponse(value: unknown): value is AnalyzeResponse {
  if (!isRecord(value)) return false;
  if (value.ok === false) {
    return Object.keys(value).length === 2
      && (value.error === 'restricted-page' || value.error === 'injection-failed' || value.error === 'request-failed' || value.error === 'local-file-unavailable' || value.error === 'beta-consent-required');
  }
  if (value.ok !== true || Object.keys(value).length !== 3) return false;
  return (value.status === 'supported' && typeof value.findingCount === 'number' && Number.isInteger(value.findingCount) && value.findingCount >= 0)
    || (value.status === 'unsupported-context' && value.findingCount === 0);
}

/** Separate negotiation; the legacy response validator remains exact. */
export function isLiveAnalyzeResponse(value: unknown): value is AnalyzeResponse {
  if (!isRecord(value)) return false;
  if (value.ok === false) return isAnalyzeResponse(value);
  return hasExactKeys(value, ['ok', 'version', 'status', 'findingCount', 'savedCount', 'pageOnlyCount'])
    && value.ok === true && value.version === 2
    && [value.findingCount, value.savedCount, value.pageOnlyCount].every(count => Number.isInteger(count) && (count as number) >= 0 && (count as number) <= MAX_FINDING_BATCH)
    && (value.savedCount as number) + (value.pageOnlyCount as number) === value.findingCount
    && (value.status === 'supported' || (value.status === 'unsupported-context' && value.findingCount === 0));
}

export function isRestoreResponse(value: unknown): value is RestoreResponse {
  return isRecord(value)
    && ((value.ok === true && Object.keys(value).length === 1)
      || (value.ok === false && value.error === 'request-failed' && Object.keys(value).length === 2));
}


// File sessions never enter the persistent finding protocol or the generic worker route.
export const FILE_SESSION_PORT = 'CLEARCHOICE_FILE_SESSION_V1';
// Read-only passive keepalive port so an open popup keeps the MV3 worker warm.
export const POPUP_SESSION_PORT = 'CLEARCHOICE_POPUP_SESSION_V1';
// Read-only lifetime port so a local file card removes itself when access is revoked or extension reloads.
export const FILE_CARD_ALIVE_PORT = 'CLEARCHOICE_FILE_CARD_ALIVE_V1';
export const CLEARCHOICE_FILE_EXTRACT = 'CLEARCHOICE_FILE_EXTRACT' as const;
export const CLEARCHOICE_FILE_ADMIT = 'CLEARCHOICE_FILE_ADMIT' as const;
export function isFileAdmission(value: unknown): value is { type: typeof CLEARCHOICE_FILE_ADMIT; version: 1; requestId: string } {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'requestId'])
    && value.type === CLEARCHOICE_FILE_ADMIT && value.version === 1 && isValidRequestId(value.requestId);
}
export const CLEARCHOICE_FILE_VALIDATE = 'CLEARCHOICE_FILE_VALIDATE' as const;
export function isFileValidation(value: unknown): value is { type: typeof CLEARCHOICE_FILE_VALIDATE; version: 1; requestId: string } {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'requestId'])
    && value.type === CLEARCHOICE_FILE_VALIDATE && value.version === 1 && isValidRequestId(value.requestId);
}
export const CLEARCHOICE_FILE_INVALIDATE = 'CLEARCHOICE_FILE_INVALIDATE' as const;
export const CLEARCHOICE_FILE_PUBLISH = 'CLEARCHOICE_FILE_PUBLISH' as const;
export const CLEARCHOICE_FILE_CLEAR = 'CLEARCHOICE_FILE_CLEAR' as const;
export const CLEARCHOICE_FILE_CLEAR_ALL = 'CLEARCHOICE_FILE_CLEAR_ALL' as const;
export function isFileClearAll(value: unknown): value is { type: typeof CLEARCHOICE_FILE_CLEAR_ALL; version: 1; epoch: number } {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'epoch']) && value.type === CLEARCHOICE_FILE_CLEAR_ALL && value.version === 1
    && typeof value.epoch === 'number' && Number.isSafeInteger(value.epoch) && value.epoch > 0;
}
export type FileDisplayRequest = { type: typeof CLEARCHOICE_FILE_PUBLISH; version: 1; requestId: string } | { type: typeof CLEARCHOICE_FILE_CLEAR; version: 1; requestId: string };
export function isFileDisplayRequest(value: unknown): value is FileDisplayRequest {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'requestId']) && value.version === 1
    && (value.type === CLEARCHOICE_FILE_PUBLISH || value.type === CLEARCHOICE_FILE_CLEAR) && isValidRequestId(value.requestId);
}
export type FilePortRequest = { type: 'FILE_PREPARE'; version: 1 }
  | { type: 'FILE_APPROVE' | 'FILE_REVOKE'; version: 1; intentId: string };
export type FileExtractRequest = { type: typeof CLEARCHOICE_FILE_EXTRACT; version: 1; requestId: string; epoch: number };
export function isFilePortRequest(value: unknown): value is FilePortRequest {
  return isRecord(value) && value.version === 1
    && ((hasExactKeys(value, ['type', 'version']) && value.type === 'FILE_PREPARE')
      || (hasExactKeys(value, ['type', 'version', 'intentId'])
        && (value.type === 'FILE_APPROVE' || value.type === 'FILE_REVOKE')
        && typeof value.intentId === 'string' && /^[a-f0-9]{32}$/.test(value.intentId)));
}
export function isFileExtractRequest(value: unknown): value is FileExtractRequest {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'requestId', 'epoch'])
    && value.type === CLEARCHOICE_FILE_EXTRACT && value.version === 1 && isValidRequestId(value.requestId)
    && typeof value.epoch === 'number' && Number.isSafeInteger(value.epoch) && value.epoch >= 0;
}
export function isFileInvalidation(value: unknown): value is { type: typeof CLEARCHOICE_FILE_INVALIDATE; version: 1; requestId: string } {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'requestId'])
    && value.type === CLEARCHOICE_FILE_INVALIDATE && value.version === 1 && isValidRequestId(value.requestId);
}
export type FileExtraction = { type: typeof CLEARCHOICE_FILE_EXTRACT; version: 1; requestId: string;
  status: 'supported' | 'unsupported-context'; batch: ScreenedFindingsBatchRequest };
// Existing screened-v2 predicates reject URLs/slash paths. File mode additionally
// rejects complete sources containing backslashes (including Windows/UNC paths).
export function isFileEvidenceSafe(text: string): boolean { return !text.includes('\\'); }
export function isFileExtraction(value: unknown): value is FileExtraction {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'requestId', 'status', 'batch'])
    && value.type === CLEARCHOICE_FILE_EXTRACT && value.version === 1 && isValidRequestId(value.requestId)
    && (value.status === 'supported' || value.status === 'unsupported-context')
    && isFindingsBatchRequest(value.batch) && value.batch.version === 2 && value.batch.requestId === value.requestId
    && value.batch.findings.every(item => isFileEvidenceSafe(item.screenedExcerpt))
    && (value.status === 'supported' || value.batch.findings.length === 0);
}
export type FileFinding = Pick<LiveCandidate, 'kind' | 'reason' | 'screenedExcerpt'>;
export type FilePortResponse = { type: 'FILE_READY'; version: 1; intentId: string }
  | { type: 'FILE_CLEAR'; version: 1; status: 'approval-required' | 'file-access-required' | 'unavailable' }
  | { type: 'FILE_RESULT'; version: 1; intentId: string; status: 'supported' | 'unsupported-context'; findingCount: number; findings: FileFinding[] };
export function isFilePortResponse(value: unknown): value is FilePortResponse {
  if (!isRecord(value) || value.version !== 1) return false;
  if (value.type === 'FILE_CLEAR') return hasExactKeys(value, ['type', 'version', 'status'])
    && ['approval-required', 'file-access-required', 'unavailable'].includes(value.status as string);
  if (typeof value.intentId !== 'string' || !/^[a-f0-9]{32}$/.test(value.intentId)) return false;
  if (value.type === 'FILE_READY') return hasExactKeys(value, ['type', 'version', 'intentId']);
  return value.type === 'FILE_RESULT' && hasExactKeys(value, ['type', 'version', 'intentId', 'status', 'findingCount', 'findings'])
    && (value.status === 'supported' || value.status === 'unsupported-context')
    && Array.isArray(value.findings) && value.findings.length <= MAX_FINDING_BATCH && value.findingCount === value.findings.length
    && (value.status === 'supported' || value.findingCount === 0)
    && value.findings.every(item => isRecord(item) && hasExactKeys(item, ['kind', 'reason', 'screenedExcerpt'])
      && isScreenedCandidate({ ...item, version: 2, requestId: 'file' }) && isFileEvidenceSafe(item.screenedExcerpt as string));
}

// Separately negotiated file protocol; legacy predicates above remain exact v1.
export type FilePortRequestV2 = { type: 'FILE_PREPARE'; version: 2 }
  | { type: 'FILE_APPROVE' | 'FILE_REVOKE'; version: 2; intentId: string };
export type FileExtractRequestV2 = { type: typeof CLEARCHOICE_FILE_EXTRACT; version: 2; requestId: string; epoch: number };
export type FileExtractionV2 = { type: typeof CLEARCHOICE_FILE_EXTRACT; version: 2; requestId: string; status: 'supported' | 'unsupported-context'; batch: LiveBatch };
export type FilePortResponseV2 = { type: 'FILE_READY'; version: 2; intentId: string }
  | { type: 'FILE_CLEAR'; version: 2; status: 'approval-required' | 'file-access-required' | 'unavailable' }
  | { type: 'FILE_RESULT'; version: 2; intentId: string; status: 'supported' | 'unsupported-context'; findingCount: number; findings: FileFinding[] };
export function isFilePortRequestV2(value: unknown): value is FilePortRequestV2 {
  return isRecord(value) && value.version === 2 && ((hasExactKeys(value, ['type', 'version']) && value.type === 'FILE_PREPARE')
    || (hasExactKeys(value, ['type', 'version', 'intentId']) && (value.type === 'FILE_APPROVE' || value.type === 'FILE_REVOKE')
      && typeof value.intentId === 'string' && /^[a-f0-9]{32}$/.test(value.intentId)));
}
export function isFileExtractRequestV2(value: unknown): value is FileExtractRequestV2 {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'requestId', 'epoch']) && value.type === CLEARCHOICE_FILE_EXTRACT
    && value.version === 2 && isValidRequestId(value.requestId) && typeof value.epoch === 'number' && Number.isSafeInteger(value.epoch) && value.epoch >= 0;
}
export function isFileExtractionV2(value: unknown): value is FileExtractionV2 {
  return isRecord(value) && hasExactKeys(value, ['type', 'version', 'requestId', 'status', 'batch']) && value.type === CLEARCHOICE_FILE_EXTRACT
    && value.version === 2 && isValidRequestId(value.requestId) && (value.status === 'supported' || value.status === 'unsupported-context')
    && isLiveBatch(value.batch) && value.batch.requestId === value.requestId
    && value.batch.findings.every(item => isFileEvidenceSafe(item.screenedExcerpt))
    && (value.status === 'supported' || value.batch.findings.length === 0);
}
export function isFilePortResponseV2(value: unknown): value is FilePortResponseV2 {
  if (!isRecord(value) || value.version !== 2) return false;
  if (value.type === 'FILE_CLEAR') return hasExactKeys(value, ['type', 'version', 'status']) && ['approval-required', 'file-access-required', 'unavailable'].includes(value.status as string);
  if (typeof value.intentId !== 'string' || !/^[a-f0-9]{32}$/.test(value.intentId)) return false;
  if (value.type === 'FILE_READY') return hasExactKeys(value, ['type', 'version', 'intentId']);
  return value.type === 'FILE_RESULT' && hasExactKeys(value, ['type', 'version', 'intentId', 'status', 'findingCount', 'findings'])
    && (value.status === 'supported' || value.status === 'unsupported-context') && Array.isArray(value.findings)
    && value.findings.length <= MAX_FINDING_BATCH && value.findingCount === value.findings.length
    && (value.status === 'supported' || value.findingCount === 0)
    && Array.from(value.findings).every(item => isRecord(item) && hasExactKeys(item, ['kind', 'reason', 'screenedExcerpt'])
      && isLiveCandidate({ ...item, version: 3, requestId: 'file' }) && isFileEvidenceSafe(item.screenedExcerpt as string));
}
