import * as messages from './messages';

it('accepts exact browser capability controls without app consent fields', () => {
  for (const type of ['CLEARCHOICE_BROWSER_ACCESS_STATUS', 'CLEARCHOICE_BROWSER_ACCESS_REQUEST']) {
    expect(messages.isWorkerRequest({ type })).toBe(true);
    for (const extra of [{ origin: 'https://a.test' }, { enabled: true }, { permitted: true }, { version: 1 }])
      expect(messages.isWorkerRequest({ type, ...extra })).toBe(false);
    expect(messages.isContentRequest({ type })).toBe(false);
  }
  const guard = (messages as unknown as Record<string, (value: unknown) => boolean>).isBrowserAccessResponse;
  expect(guard).toBeTypeOf('function');
  for (const permitted of [true, false, null]) {
    expect(guard({ permitted })).toBe(true);
    expect(guard({ permitted, enabled: true })).toBe(false);
  }
  expect(guard({ permitted: 'yes' })).toBe(false);
});
import { resolveCancellationGuide } from './guide-catalog';

it('accepts exact id-only help requests and revalidates all help metadata', () => {
  const request = { type: 'CLEARCHOICE_SUBSCRIPTION_HELP', version: 1, id: 's_1' };
  expect(messages.isWorkerRequest(request)).toBe(true);
  for (const change of [{ id: undefined }, { version: 2 }, { origin: 'https://netflix.com' }, { url: 'https://private.test' }]) expect(messages.isWorkerRequest({ ...request, ...change })).toBe(false);
  const guard = (messages as unknown as Record<string, (value: unknown) => boolean>).isSubscriptionHelpResponse;
  expect(guard).toBeTypeOf('function');
  for (const origin of ['https://netflix.com', 'https://spotify.com', 'https://netflix.com.evil.test', undefined]) {
    const help = resolveCancellationGuide(origin);
    const response = { ...request, help };
    expect(guard(response)).toBe(true);
    expect(guard({ ...response, extra: 'raw' })).toBe(false);
    expect(guard({ ...response, help: { ...help, extra: 'raw' } })).toBe(false);
    if (help.kind === 'guide') for (const change of [{ destination: 'https://evil.test' }, { sourceURL: 'https://evil.test' }, { title: '<img>' }, { lastReviewed: '2026-09-30' }, { caveat: 'Canceled' }]) expect(guard({ ...response, help: { ...help, ...change } })).toBe(false);
  }
  for (const originURL of ['https://merchant.test/path', 'https://merchant.test?private', 'http://merchant.test', 'https://Merchant.test', 'https://netflix.com']) expect(guard({ ...request, help: { kind: 'site', label: 'Visit site', originURL } })).toBe(false);
});

it('requires exact confirmation request keys and provenance in its acknowledgement', () => {
  const fields = { merchant: 'Acme', amount: '10.00', currency: 'USD', cadence: 'monthly' };
  const request = { type: messages.CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING, version: 1, id: 'f_source', fields };
  expect(messages.isWorkerRequest(request)).toBe(true);
  for (const changed of [{ id: undefined }, { fields: { ...fields, sourceFindingId: 'f_source' } }, { version: 2 }, { url: 'https://private.test' }, { type: 'CLEARCHOICE_SUBSCRIPTION_CREATE' }]) expect(messages.isWorkerRequest({ ...request, ...changed })).toBe(false);
  const subscription = { ...fields, id: 's_1', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
  const response = { type: request.type, version: 1, subscription };
  expect(messages.isSubscriptionMutationResponse(response)).toBe(false);
  expect(messages.isSubscriptionMutationResponse({ ...response, subscription: { ...subscription, sourceFindingId: request.id } })).toBe(true);
});

it('validates exact subscription mutation acknowledgements', () => {
  const guard = (messages as unknown as Record<string, (value: unknown) => boolean>).isSubscriptionMutationResponse;
  expect(guard).toBeTypeOf('function');
  const subscription = { id: 's_1', merchant: 'Acme', amount: '10.00', currency: 'USD', cadence: 'monthly', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
  for (const type of ['CLEARCHOICE_SUBSCRIPTION_CREATE', 'CLEARCHOICE_SUBSCRIPTION_UPDATE']) {
    const response = { type, version: 1, subscription };
    expect(guard(response)).toBe(true);
    expect(guard({ ...response, version: 2 })).toBe(false);
    expect(guard({ ...response, extra: 'private' })).toBe(false);
    expect(guard({ ...response, subscription: { ...subscription, amount: '0.00' } })).toBe(false);
  }
  expect(guard({ type: 'CLEARCHOICE_SUBSCRIPTION_DELETE', version: 1, id: 's_1' })).toBe(true);
  expect(guard({ type: 'CLEARCHOICE_SUBSCRIPTION_DELETE', version: 1, id: 's_1', extra: 1 })).toBe(false);
  expect(guard({ ok: true })).toBe(false);
});

import { expect, it } from 'vitest';

import { CLEARCHOICE_ANALYZE, CLEARCHOICE_RESTORE, isAnalyzeResponse, isContentRequest, isRestoreResponse, isFindingsBatchRequest, isFindingsChallenge, isReviewListResponse, isWorkerRequest, isSiteResponse } from './messages';
import { toFindingDto } from './finding-dto';
import type { Finding } from '../core/types';

it('accepts a data-free local-file unavailable status but rejects path-bearing response fields', () => {
  expect(isAnalyzeResponse({ ok: false, error: 'local-file-unavailable' })).toBe(true);
  expect(isAnalyzeResponse({ ok: false, error: 'local-file-unavailable', url: 'file:///private/mock-checkout.html' })).toBe(false);
});
import type { AnalyzeResponse, RestoreResponse } from './messages';
import { isFindingsChallengeResponse } from './messages';

it.each(['supported-zero', 'unsupported-context', 'unavailable-overflow'])('accepts privacy-minimal versioned document status %s only', (value) => {
  const status = { type: 'CLEARCHOICE_AUTO_DOCUMENT_STATUS', version: 1, generation: 3, requestId: 'status-1', status: value };
  expect(isWorkerRequest(status)).toBe(true);
  expect(isWorkerRequest({ ...status, status: 'unsupported-context' })).toBe(true);
  expect(isWorkerRequest({ ...status, status: 'unavailable-overflow' })).toBe(true);
  for (const extra of [{ url: '/checkout' }, { findingCount: 1 }, { evidence: 'private' }]) expect(isWorkerRequest({ ...status, ...extra })).toBe(false);
  for (const changed of [{ version: 2 }, { generation: 0 }, { status: 'supported' }, { requestId: '' }]) expect(isWorkerRequest({ ...status, ...changed })).toBe(false);
});

it('accepts only the exact generation-bootstrap request shape', () => {
  expect(isWorkerRequest({ type: 'CLEARCHOICE_AUTO_STATUS' })).toBe(true);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_AUTO_STATUS', origin: 'https://merchant.test' })).toBe(false);
});

it('accepts only exact automatic observation and challenge response shapes', () => {
  const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: 'scan-1', findings: [] };
  const observation = { type: 'CLEARCHOICE_AUTO_SUBMIT', version: 1, generation: 1, batch };
  const reply = { type: 'CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE', version: 1, requestId: 'scan-1', nonce: 'opaque-1' };
  expect(isWorkerRequest(observation)).toBe(true);
  expect(isWorkerRequest({ ...observation, url: '/checkout' })).toBe(false);
  expect(isWorkerRequest({ ...observation, generation: 0 })).toBe(false);
  expect(isWorkerRequest({ ...observation, batch: { ...batch, findings: [{ evidence: 'raw' }] } })).toBe(false);
  expect(isFindingsChallengeResponse(reply)).toBe(true);
  expect(isFindingsChallengeResponse({ ...reply, selector: '#private' })).toBe(false);
  expect(isContentRequest({ type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId: 'scan-1', nonce: 'opaque-1' })).toBe(true);
});

it('requires exact worker control, dismissal, and challenged batch shapes', () => {
  expect(isWorkerRequest({ type: 'CLEARCHOICE_ANALYZE' })).toBe(true);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_DISMISSED_GET' })).toBe(true);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_DISMISSED_SET', dismissed: true })).toBe(true);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_DISMISSED_SET', dismissed: 'true' })).toBe(false);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_DISMISSED_SET', dismissed: true, evidence: 'private' })).toBe(false);
  expect(isContentRequest({ type: 'CLEARCHOICE_ANALYZE', requestId: 'req1', nonce: 'nonce1' })).toBe(true);
  expect(isContentRequest({ type: 'CLEARCHOICE_ANALYZE', requestId: 'req1', nonce: 'nonce1', url: 'private' })).toBe(false);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_SUBMIT', nonce: 'nonce1', batch: { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: 'req1', findings: [] } })).toBe(true);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_SUBMIT', nonce: 'nonce1', batch: { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: 'req1', findings: [] }, selector: '#private' })).toBe(false);
});

it('accepts only canonical HTTP(S) origin site controls and exact site responses', () => {
  for (const type of ['CLEARCHOICE_SITE_STATUS', 'CLEARCHOICE_SITE_ENABLE', 'CLEARCHOICE_SITE_REVOKE']) {
    for (const origin of ['https://a.test', 'http://ordinary.test:8080', 'http://localhost:8080', 'http://127.0.0.1:8080', 'http://[::1]:8080', 'https://xn--bcher-kva.example', 'https://intranet']) {
      expect(isWorkerRequest({ type, origin })).toBe(true);
      expect(isWorkerRequest({ type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin, tabId: 42 })).toBe(true);
    }
    for (const origin of ['file:///checkout', 'https://a.test/path', 'https://a.test/', 'https://a.test?x=1'])
      expect(isWorkerRequest({ type, origin })).toBe(false);
    expect(isWorkerRequest({ type, origin: 'https://a.test', pageTitle: 'private' })).toBe(false);
  }
  expect(isWorkerRequest({ type: 'CLEARCHOICE_SITE_ENABLE' })).toBe(false);
  expect(isSiteResponse({ ok: true, enabled: true, permitted: true })).toBe(true);
  expect(isSiteResponse({ ok: true, enabled: false, permitted: false, url: '/checkout' })).toBe(false);
  expect(isSiteResponse({ ok: false, error: 'revocation-unsafe' })).toBe(true);
});

it('accepts only the exact disable control shape in content, not worker requests', () => {
  expect(isContentRequest({ type: 'CLEARCHOICE_AUTO_START', version: 1, generation: 5 })).toBe(true);
  expect(isContentRequest({ type: 'CLEARCHOICE_AUTO_START' })).toBe(false);
  expect(isContentRequest({ type: 'CLEARCHOICE_AUTO_START', version: 1, generation: 5, extra: true })).toBe(false);
  expect(isContentRequest({ type: 'CLEARCHOICE_AUTO_START', version: 1, generation: 0 })).toBe(false);
  expect(isContentRequest({ type: 'CLEARCHOICE_DISABLE' })).toBe(true);
  expect(isContentRequest({ type: 'CLEARCHOICE_DISABLE', origin: 'https://a.test' })).toBe(false);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_DISABLE' })).toBe(false);
});

it('defines popup-safe successful analysis messages with status and count only', () => {
  const request = { type: CLEARCHOICE_ANALYZE } as const;
  const response: AnalyzeResponse = { ok: true, status: 'supported', findingCount: 1 };

  expect(request.type).toBe('CLEARCHOICE_ANALYZE');
  expect(isWorkerRequest(request)).toBe(true);
  expect(isAnalyzeResponse(response)).toBe(true);
  expect(Object.keys(response)).toEqual(['ok', 'status', 'findingCount']);
});

it('accepts the zero-count unsupported context response and rejects page data', () => {
  expect(isAnalyzeResponse({ ok: true, status: 'unsupported-context', findingCount: 0 })).toBe(true);
  expect(isAnalyzeResponse({ ok: true, status: 'unsupported-context', findingCount: 1 })).toBe(false);
  expect(isAnalyzeResponse({ ok: true, status: 'supported', findingCount: 1, pageTitle: 'private' })).toBe(false);
});

it('accepts only exact inbound Analyze and Restore requests', () => {
  expect(isContentRequest({ type: CLEARCHOICE_ANALYZE })).toBe(false);
  expect(isContentRequest({ type: CLEARCHOICE_ANALYZE, requestId: 'req1', nonce: 'nonce1' })).toBe(true);
  expect(isContentRequest({ type: CLEARCHOICE_RESTORE })).toBe(true);
  expect(isContentRequest({ type: CLEARCHOICE_ANALYZE, pageTitle: 'private' })).toBe(false);
  expect(isContentRequest({ type: CLEARCHOICE_RESTORE, checkoutHtml: '<form>' })).toBe(false);
  expect(isContentRequest({ type: 'OTHER_MESSAGE' })).toBe(false);
  expect(isContentRequest(null)).toBe(false);
});

it('defines a closed typed failure union', () => {
  const response: AnalyzeResponse = { ok: false, error: 'injection-failed' };
  expect(isAnalyzeResponse(response)).toBe(true);
  expect(isAnalyzeResponse({ ok: false, error: 'unexpected-error' })).toBe(false);
});

it('accepts only exact restore response shapes and rejects page data', () => {
  const success: RestoreResponse = { ok: true };
  const failure: RestoreResponse = { ok: false, error: 'request-failed' };

  expect(isRestoreResponse(success)).toBe(true);
  expect(isRestoreResponse(failure)).toBe(true);
  expect(isRestoreResponse({ ok: true, pageTitle: 'private' })).toBe(false);
  expect(isRestoreResponse({ ok: false, error: 'request-failed', checkoutHtml: '<form>' })).toBe(false);
});

const raw: Finding = {
  id: 'private-id', kind: 'recurring-charge', reason: 'price-cadence', severity: 'notice',
  title: 'Page title', explanation: 'explanation', evidence: '$10 per month', selector: '#private',
};
const dto = toFindingDto(raw, 'req-1', 1, 'a'.repeat(64))!;

it('routes only exact bounded v2 screened batches through existing manual/automatic envelopes', () => {
  const candidate = { version: 2, requestId: 'req-1', kind: dto.kind,
    reason: dto.reason, screenedExcerpt: 'Recurring charge detected ($10 per month).' };
  const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 2, requestId: 'req-1', findings: [candidate] };
  expect(isFindingsBatchRequest(batch)).toBe(true);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_SUBMIT', nonce: 'nonce-1', batch })).toBe(true);
  const auto = { type: 'CLEARCHOICE_AUTO_SUBMIT', version: 1, generation: 1, batch };
  expect(isWorkerRequest(auto)).toBe(true);
  expect(isWorkerRequest({ ...auto, version: 2 })).toBe(false);
  expect(isWorkerRequest(batch)).toBe(false); // No unauthenticated hashing/persistence endpoint.
  expect(isFindingsBatchRequest({ ...batch, findings: Array.from({ length: 100 }, () => candidate) })).toBe(true);
  for (const changed of [{ version: 0 }, { version: 3 }, { version: '2' }, { url: '/checkout' },
    { requestId: 'different' }, { findings: [candidate, dto] },
    { findings: [{ ...candidate, version: 1 }] }, { findings: [{ ...candidate, ordinal: 1 }] },
    { findings: [{ ...candidate, opaqueFingerprint: 'a'.repeat(64) }] },
    { findings: [{ ...candidate, screenedExcerpt: '/checkout' }] },
    { findings: Array.from({ length: 101 }, () => candidate) }]) {
    expect(isFindingsBatchRequest({ ...batch, ...changed })).toBe(false);
    expect(isWorkerRequest({ ...auto, batch: { ...batch, ...changed } })).toBe(false);
  }
});

it('validates a versioned exact-key batch without allowing page data in serialized transport', () => {
  const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 1, requestId: 'req-1', findings: [dto] };
  expect(isFindingsBatchRequest(batch)).toBe(true);
  expect(isContentRequest(batch)).toBe(false);
  for (const forbidden of ['selector', 'evidence', 'url', 'pageTitle', 'formValue', '#private', 'private-id']) {
    expect(JSON.stringify(batch)).not.toContain(forbidden);
  }
  for (const extra of [{ selector: '#x' }, { url: 'https://example.test/path' }, { evidence: 'raw' }, { pageTitle: 'private' }, { formValue: 'private' }, { version: 2 }, { requestId: 'req-2' }]) {
    expect(isFindingsBatchRequest({ ...batch, ...extra })).toBe(false);
  }
  expect(isFindingsBatchRequest({ ...batch, findings: [{ ...dto, evidence: 'raw' }] })).toBe(false);
  expect(isFindingsBatchRequest({ ...batch, findings: [{ ...dto, requestId: 'req-2' }] })).toBe(false);
  expect(isFindingsBatchRequest({ ...batch, findings: Array.from({ length: 101 }, () => dto) })).toBe(false);
});

it('validates challenge independently of history responses', () => {
  const challenge = { type: 'CLEARCHOICE_FINDINGS_CHALLENGE', version: 1, requestId: 'req-1', nonce: 'opaque-1' };
  expect(isFindingsChallenge(challenge)).toBe(true);
  expect(isFindingsChallenge({ ...challenge, nonce: 'https://example.test/path' })).toBe(false);
  expect(isFindingsChallenge({ ...challenge, selector: '#private' })).toBe(false);
});

it('validates versioned paginated history independently of scan DTOs', () => {
  const entry = { id: `f_${'a'.repeat(64)}`, origin: 'https://example.test', kind: dto.kind,
    reason: dto.reason, screenedExcerpt: dto.screenedExcerpt,
    firstSeen: '2026-09-28T12:00:00.000Z', latestSeen: '2026-09-29T12:00:00.000Z', status: 'needs-review' };
  const list = { type: 'CLEARCHOICE_REVIEW_LIST', version: 1, offset: 0, total: 101,
    needsReviewCount: 101, retentionPolicy: 30, findings: Array.from({ length: 100 }, (_, index) => ({ ...entry, id: `f_${index.toString(16).padStart(64, '0')}` })) };
  expect(isReviewListResponse(list)).toBe(true);
  expect(isReviewListResponse({ ...list, findings: [...list.findings, entry] })).toBe(false);
  expect(isReviewListResponse({ ...list, findings: [{ ...entry, url: '/checkout' }] })).toBe(false);
  expect(isReviewListResponse({ ...list, findings: [{ ...entry, screenedExcerpt: '/checkout' }] })).toBe(false);
  expect(isReviewListResponse({ ...list, needsReviewCount: 102 })).toBe(false);
  expect(isReviewListResponse({ ...list, selector: '#private' })).toBe(false);
  expect(isAnalyzeResponse(list)).toBe(false);
  expect(isAnalyzeResponse({ ok: true, status: 'supported', findingCount: 1, findings: [dto] })).toBe(false);
  const page = { type: 'CLEARCHOICE_REVIEW_LIST', version: 1, offset: 0, limit: 100 };
  expect(isWorkerRequest(page)).toBe(true);
  for (const invalid of [{ ...page, limit: 101 }, { ...page, offset: -1 }, { ...page, offset: 501 },
    { ...page, version: 2 }, { ...page, url: '/checkout' }]) expect(isWorkerRequest(invalid)).toBe(false);
  const control = { type: 'CLEARCHOICE_REVIEW_MARK', version: 1, id: entry.id };
  expect(isWorkerRequest(control)).toBe(true);
  expect(isWorkerRequest({ ...control, id: 'private-id' })).toBe(true);
  // Every ID admitted by the persisted record schema must be actionable.
  expect(isReviewListResponse({ ...list, findings: [{ ...entry, id: 'legacy' }] })).toBe(true);
  expect(isWorkerRequest({ ...control, id: 'legacy' })).toBe(true);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_REVIEW_DELETE', version: 1, id: 'legacy' })).toBe(true);
  expect(isWorkerRequest({ ...control, id: '../private' })).toBe(false);
  expect(isWorkerRequest({ ...control, evidence: 'private' })).toBe(false);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_REVIEW_DELETE', version: 1, id: entry.id })).toBe(true);
  for (const policy of [7, 30, 90, 'never'])
    expect(isWorkerRequest({ type: 'CLEARCHOICE_REVIEW_RETENTION', version: 1, policy })).toBe(true);
  expect(isWorkerRequest({ type: 'CLEARCHOICE_REVIEW_RETENTION', version: 1, policy: 31 })).toBe(false);
});

it('validates the exact worker-owned permission schema and honest operation errors', () => {
  const request = { type: 'CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION', origin: 'https://merchant.test', tabId: 42 };
  expect(messages.isWorkerRequest(request)).toBe(true);
  for (const change of [{ tabId: undefined }, { tabId: -1 }, { tabId: Infinity }, { tabId: 1.5 }, { tabId: '42' }, { origin: 'https://merchant.test/path' }, { origin: 'https://Merchant.test' }, { windowId: 1 }])
    expect(messages.isWorkerRequest({ ...request, ...change })).toBe(false);
  for (const error of ['permission-denied', 'operation-expired', 'beta-consent-required']) {
    expect(messages.isSiteResponse({ ok: false, error })).toBe(true);
    expect(messages.isSiteResponse({ ok: false, error, enabled: true })).toBe(false);
  }
});

it('accepts exact beta telemetry consent and feedback-opened worker messages', () => {
  for (const type of ['CLEARCHOICE_BETA_CONSENT_GET', 'CLEARCHOICE_BETA_CONSENT_ACCEPT', 'CLEARCHOICE_TELEMETRY_FEEDBACK_OPENED']) {
    expect(messages.isWorkerRequest({ type, version: 1 })).toBe(true);
    for (const invalid of [
      { type },
      { type, version: 2 },
      { type, version: 1, extra: true },
      { type, version: 1, accepted: true },
      { type, version: 1, url: 'https://example.test' },
    ]) {
      expect(messages.isWorkerRequest(invalid)).toBe(false);
    }
    expect(messages.isContentRequest({ type, version: 1 })).toBe(false);
  }
  expect(isAnalyzeResponse({ ok: false, error: 'beta-consent-required' })).toBe(true);
  expect(isAnalyzeResponse({ ok: false, error: 'beta-consent-required', extra: true })).toBe(false);
  expect(messages.isLiveAnalyzeResponse({ ok: false, error: 'beta-consent-required' })).toBe(true);
});
