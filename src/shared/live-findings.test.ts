import { describe, expect, it } from 'vitest';
import type { Finding } from '../core/types';
import { isLiveBatch, isLiveCandidate, isLiveReceipt, partitionLiveBatch, toLiveCandidate } from './live-findings';
import { isScreenedCandidate } from './finding-dto';
import { isAnalyzeResponse, isContentRequest, isFindingsBatchRequest, isLiveAnalyzeResponse, isWorkerRequest } from './messages';
const finding = (evidence: string) => ({ kind: 'recurring-charge', reason: 'renewal-language', evidence } as Finding);
const candidate = toLiveCandidate(finding('Renews for $12/mo until cancelled.'), 'request')!;
const legacy = toLiveCandidate(finding('Renews every month for $12.'), 'request')!;
const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH' as const, version: 3 as const, requestId: 'request', findings: [candidate, legacy] };
describe('separate manual live boundary', () => {
  it('emits slash-free structured summaries and partitions live-only kinds as page-only', () => {
    expect(candidate.screenedExcerpt).toBe('Automatic renewal language detected ($12 per month).');
    expect(legacy.screenedExcerpt).toBe('Automatic renewal language detected ($12).');
    expect(isLiveCandidate(candidate)).toBe(true);
    expect(isScreenedCandidate({ ...candidate, version: 2 })).toBe(true);
    expect(isFindingsBatchRequest(batch)).toBe(false);
    expect(isLiveBatch(batch)).toBe(true);
    const liveOnly = toLiveCandidate({ kind: 'disclosed-fee', reason: 'stated-additional-fee', evidence: 'A $5 processing fee applies.' }, 'request')!;
    expect(liveOnly.screenedExcerpt).toBe('Additional fee disclosed ($5).');
    const mixedBatch = { type: 'CLEARCHOICE_FINDINGS_BATCH' as const, version: 3 as const, requestId: 'request', findings: [candidate, liveOnly] };
    expect(partitionLiveBatch(mixedBatch)).toEqual({ retained: [{ ...candidate, version: 2 }], pageOnlyIndices: [1] });
  });
  it('strips unlabeled tokens from v3 structured summaries while rejecting opaque/labeled sources', () => {
    const unlabeled = toLiveCandidate(
      finding('Your order for Jane Doe (code K9X4M / purple-tiger-42 / AB12) renews at $19.99/mo'),
      'request',
    );
    expect(unlabeled?.screenedExcerpt).toBe('Automatic renewal language detected ($19.99 per month).');
    expect(unlabeled?.screenedExcerpt).not.toMatch(/Jane|Doe|K9X4M|purple-tiger-42|AB12/i);
    expect(toLiveCandidate(finding('Renews at $19.99/mo. CUST-918273'), 'request')).toBeNull();
    expect(toLiveCandidate(finding('License code: QzxA7ff3 renews at $18/mo'), 'request')).toBeNull();
  });
  it.each(['x'.repeat(2049), 'Renews for $12/mo. ' + 'safe '.repeat(40) + 'example.com/private', 'Renews for $12/mo.\u200b', 'Renews for $12/mo.\u0000', 'Renews for $12/mo. user@example.com', 'Renews for $12/mo. /private', 'Renews for $12/mo. ?token=private'])('screens the entire raw source: %s', source => {
    expect(toLiveCandidate(finding(source), 'request')).toBeNull();
  });
  it('rejects malformed leaves and batches', () => {
    for (const bad of [
      { ...candidate, extra: true },
      { ...candidate, version: 2 },
      { ...candidate, reason: 'unknown' },
      { ...candidate, screenedExcerpt: 'unsafe /private' },
      { ...candidate, screenedExcerpt: 'Renews every month for $12.' },
      { ...candidate, screenedExcerpt: 'Automatic renewal language detected ($12/mo).' },
      { ...candidate, screenedExcerpt: 'Preselected paid option detected ($5).' },
      { ...candidate, screenedExcerpt: 'Choice button size difference detected.' },
      { ...candidate, screenedExcerpt: 'Recurring charge detected ($12 per month).' },
    ]) expect(isLiveCandidate(bad)).toBe(false);
    expect(isLiveBatch({ ...batch, findings: Array(1) })).toBe(false);
    for (const bad of [{ ...batch, extra: true }, { ...batch, requestId: 'other' }, { ...batch, findings: Array(101).fill(candidate) }]) expect(isLiveBatch(bad)).toBe(false);
  });
  it('checks exact correlated receipts including independently derived positions', () => {
    const liveOnly = toLiveCandidate({ kind: 'disclosed-fee', reason: 'stated-additional-fee', evidence: 'A $5 processing fee applies.' }, 'request')!;
    const mixedBatch = { type: 'CLEARCHOICE_FINDINGS_BATCH' as const, version: 3 as const, requestId: 'request', findings: [liveOnly, candidate] };
    const receipt = { ok: true, version: 3, requestId: 'request', findingCount: 2, savedCount: 1, pageOnlyIndices: [0] };
    expect(isLiveReceipt({ ...receipt, pageOnlyIndices: Array(1) }, mixedBatch)).toBe(false);
    expect(isLiveReceipt(receipt, mixedBatch)).toBe(true);
    for (const change of [{ extra: true }, { requestId: 'other' }, { findingCount: 1 }, { savedCount: 2 }, { pageOnlyIndices: [1] }, { pageOnlyIndices: [0, 0] }, { pageOnlyIndices: [-1] }, { pageOnlyIndices: [] }]) expect(isLiveReceipt({ ...receipt, ...change }, mixedBatch)).toBe(false);
  });
  it('negotiates exact requests and counts, without admitting v3 through old branches', () => {
    expect(isWorkerRequest({ type: 'CLEARCHOICE_ANALYZE', version: 2 })).toBe(true);
    expect(isContentRequest({ type: 'CLEARCHOICE_ANALYZE', version: 2, requestId: 'request', nonce: 'nonce' })).toBe(true);
    expect(isContentRequest({ type: 'CLEARCHOICE_ANALYZE', version: 2 })).toBe(false);
    expect(isWorkerRequest({ type: 'CLEARCHOICE_SUBMIT', version: 2, nonce: 'nonce', batch })).toBe(true);
    expect(isWorkerRequest({ type: 'CLEARCHOICE_SUBMIT', nonce: 'nonce', batch })).toBe(false);
    const response = { ok: true, version: 2, status: 'supported', findingCount: 2, savedCount: 1, pageOnlyCount: 1 };
    expect(isLiveAnalyzeResponse(response)).toBe(true);
    expect(isAnalyzeResponse(response)).toBe(false);
    expect(isLiveAnalyzeResponse({ ...response, savedCount: 0 })).toBe(false);
    expect(isLiveAnalyzeResponse({ ...response, status: 'unsupported-context' })).toBe(false);
  });
});
